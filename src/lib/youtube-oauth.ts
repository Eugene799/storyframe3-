import { getServerEnvConfig } from './env-config.ts';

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

/**
 * Refreshes a YouTube access token with the stored refresh token.
 * Returns null when OAuth credentials are not configured or Google rejects the refresh.
 */
export async function refreshYouTubeAccessToken(
  refreshToken: string
): Promise<{ accessToken: string; expiresAt: number } | null> {
  const cfg = getServerEnvConfig();
  const clientId = cfg.youtube.clientId || '';
  const clientSecret = cfg.youtube.clientSecret || '';
  if (!clientId || !clientSecret || !refreshToken) {
    return null;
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
    const data = (await res.json().catch(() => ({}))) as {
      access_token?: string;
      expires_in?: number;
    };
    if (!res.ok || !data.access_token) {
      return null;
    }
    const expiresIn = Number(data.expires_in) || 3600;
    return {
      accessToken: data.access_token,
      expiresAt: Date.now() + expiresIn * 1000,
    };
  } catch {
    return null;
  }
}

/**
 * Reads the connected channel title and ID from the YouTube Data API.
 */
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
    const data = (await res.json().catch(() => ({}))) as {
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
