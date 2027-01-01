import { getServerEnvConfig } from './env-config.ts';
import { decryptOAuthToken, readJsonResponseWithLimit } from './crypto-and-storage.ts';

export interface StoredYouTubeOAuthToken {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  expiresAt?: number;
  scope?: string;
  connectedAt?: string;
}

/**
 * Parses the encrypted YouTube OAuth token payload. Supports both the JSON
 * token bundle and legacy raw access-token strings.
 */
export function parseStoredYouTubeOAuthToken(raw: string): StoredYouTubeOAuthToken {
  const trimmed = raw.trim();
  if (trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as StoredYouTubeOAuthToken;
      }
    } catch {
      // Fall through to legacy raw-token handling
    }
  }
  return { access_token: trimmed };
}

export function isStoredYouTubeTokenExpired(
  token: StoredYouTubeOAuthToken,
  skewMs = 60_000
): boolean {
  if (typeof token.expiresAt === 'number' && Number.isFinite(token.expiresAt)) {
    return Date.now() + skewMs >= token.expiresAt;
  }
  return false;
}

type YouTubeTokenRefreshResult =
  | { ok: true; accessToken: string; expiresAt: number }
  | { ok: false; reconnectRequired: boolean };

/**
 * Refreshes a YouTube access token with the stored refresh token.
 * Marks `invalid_grant` as reconnect-required; other failures stay retryable.
 */
export async function refreshYouTubeAccessToken(
  refreshToken: string
): Promise<YouTubeTokenRefreshResult> {
  const cfg = getServerEnvConfig();
  const clientId = cfg.youtube.clientId || '';
  const clientSecret = cfg.youtube.clientSecret || '';
  if (!clientId || !clientSecret || !refreshToken) {
    return { ok: false, reconnectRequired: false };
  }

  try {
    const res = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: clientId,
        client_secret: clientSecret,
        refresh_token: refreshToken,
        grant_type: 'refresh_token',
      }),
      signal: AbortSignal.timeout(10_000),
    });
    const data = (await readJsonResponseWithLimit<any>(res, 1024 * 1024) ?? {}) as {
      access_token?: string;
      expires_in?: number;
      error?: string;
    };
    if (!res.ok || !data.access_token) {
      return { ok: false, reconnectRequired: data.error === 'invalid_grant' };
    }
    const expiresIn = Number(data.expires_in) || 3600;
    return {
      ok: true,
      accessToken: data.access_token,
      expiresAt: Date.now() + expiresIn * 1000,
    };
  } catch {
    return { ok: false, reconnectRequired: false };
  }
}

/**
 * Reads the connected channel title and ID from the YouTube Data API.
 */
export interface YouTubeTokenRevocationResult {
  revoked: boolean;
  alreadyRevoked?: boolean;
  error?: string;
}

/**
 * Revokes a Google OAuth token so it can no longer publish to YouTube.
 * Revoking a refresh token also revokes its access tokens. Google returns
 * `invalid_token` when a token is already revoked or expired, which is safe
 * to treat as success for account deletion retries.
 */
export async function revokeYouTubeOAuthToken(
  token: string
): Promise<YouTubeTokenRevocationResult> {
  const trimmed = (token || '').trim();
  if (!trimmed) {
    return { revoked: false, error: 'Missing YouTube OAuth token.' };
  }

  try {
    const res = await fetch('https://oauth2.googleapis.com/revoke', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token: trimmed }),
      signal: AbortSignal.timeout(10_000),
    });
    if (res.ok) {
      return { revoked: true };
    }
    const data = (await readJsonResponseWithLimit<any>(res, 1024 * 1024) ?? {}) as {
      error?: string;
      error_description?: string;
    };
    if (res.status === 400 && data.error === 'invalid_token') {
      return { revoked: true, alreadyRevoked: true };
    }
    return {
      revoked: false,
      error:
        data.error_description ||
        data.error ||
        `Google token revocation failed with HTTP ${res.status}.`,
    };
  } catch (error) {
    return {
      revoked: false,
      error:
        error instanceof Error
          ? error.message
          : 'Unable to reach the Google token revocation endpoint.',
    };
  }
}

/**
 * Decrypts the saved YouTube token and revokes the refresh token (or access
 * token when no refresh token exists). Returns `attempted: false` when the
 * account has no usable saved token. Corrupt ciphertext is skipped because it
 * cannot be used to publish.
 */
export async function revokeSavedYouTubeOAuthToken(
  encryptedToken: string | null | undefined
): Promise<YouTubeTokenRevocationResult & { attempted: boolean }> {
  if (!encryptedToken) {
    return { attempted: false, revoked: false };
  }

  let stored: StoredYouTubeOAuthToken;
  try {
    stored = parseStoredYouTubeOAuthToken(decryptOAuthToken(encryptedToken));
  } catch (error) {
    console.warn(
      'Skipping YouTube token revocation because the stored token could not be decrypted:',
      error instanceof Error ? error.message : String(error)
    );
    return { attempted: false, revoked: false };
  }

  const token = (stored.refresh_token || stored.access_token || '').trim();
  if (!token) {
    return { attempted: false, revoked: false };
  }

  const result = await revokeYouTubeOAuthToken(token);
  return { attempted: true, ...result };
}

export async function fetchYouTubeChannelProfile(
  accessToken: string
): Promise<{ channelId: string; title: string } | null> {
  try {
    const res = await fetch(
      'https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true',
      {
        headers: { Authorization: `Bearer ${accessToken}` },
        signal: AbortSignal.timeout(10_000),
      }
    );
    const data = (await readJsonResponseWithLimit<any>(res, 1024 * 1024) ?? {}) as {
      items?: Array<{ id?: string; snippet?: { title?: string } }>;
    };
    const item = data.items?.[0];
    if (!res.ok || !item) {
      return null;
    }
    return {
      channelId: String(item.id || ''),
      title: String(item.snippet?.title || '').trim() || 'Connected YouTube Channel',
    };
  } catch {
    return null;
  }
}
