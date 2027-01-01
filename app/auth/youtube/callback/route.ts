import { readJsonResponseWithLimit } from '@/src/lib/crypto-and-storage.ts';
import { NextRequest } from 'next/server';
import { db } from '@/src/db/index.ts';
import { oauthStateNonces, userSettings } from '@/src/db/schema.ts';
import { eq, lt } from 'drizzle-orm';
import {
  decryptOAuthToken,
  encryptOAuthToken,
  verifySignedOAuthState,
} from '@/src/lib/crypto-and-storage.ts';
import {
  fetchYouTubeChannelProfile,
  parseStoredYouTubeOAuthToken,
} from '@/src/lib/youtube-oauth.ts';

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function serializeForInlineScript(value: string): string {
  return (JSON.stringify(value) ?? '""')
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

function renderOAuthErrorResponse(
  message: string,
  targetOrigin: string | null,
  status = 400
): Response {
  const safeMsg = escapeHtml(message);
  const postMsgScript = targetOrigin
    ? `if (window.opener) { window.opener.postMessage({ type: 'OAUTH_AUTH_ERROR', provider: 'youtube', error: ${serializeForInlineScript(
        message
      )} }, ${serializeForInlineScript(targetOrigin)}); }`
    : '';

  const html = `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>StoryFrame AI — YouTube OAuth Error</title>
  </head>
  <body style="background:#090A0F;color:#F8FAFC;font-family:system-ui,sans-serif;display:flex;align-items:center;justify-content:center;height:100vh;margin:0;">
    <div style="text-align:center;padding:24px;border:1px solid rgba(244,63,94,0.35);border-radius:12px;background:#11131C;max-width:440px;">
      <p style="font-size:15px;font-weight:600;color:#fda4af;margin:0 0 8px;">YouTube OAuth Verification Failed</p>
      <p style="font-size:12px;color:#cbd5e1;margin:0;">${safeMsg}</p>
    </div>
    <script>${postMsgScript}</script>
  </body>
</html>`;

  return new Response(html, {
    status,
    headers: { 'Content-Type': 'text/html; charset=utf-8' },
  });
}

export async function GET(req: NextRequest) {
  const { searchParams } = new URL(req.url);
  const code = (searchParams.get('code') || '').trim();
  const stateParam = searchParams.get('state');
  const oauthError = searchParams.get('error');

  // 1. Verify HMAC-signed OAuth state token (prevents forged callbacks and binds exact targetOrigin)
  const stateCheck = verifySignedOAuthState(stateParam, 'youtube');
  if (!stateCheck.valid) {
    return renderOAuthErrorResponse(stateCheck.reason, null, 400);
  }

  const { uid, origin: verifiedOrigin, nonce, exp } = stateCheck.payload;

  // Remove expired nonces so the replay table stays bounded.
  await db
    .delete(oauthStateNonces)
    .where(lt(oauthStateNonces.expiresAt, new Date()));

  // Consume the nonce atomically so a signed state token can be used only once.
  const [consumedState] = await db
    .insert(oauthStateNonces)
    .values({
      nonce,
      provider: 'youtube',
      expiresAt: new Date(exp * 1000),
    })
    .onConflictDoNothing({ target: oauthStateNonces.nonce })
    .returning({ nonce: oauthStateNonces.nonce });
  if (!consumedState) {
    return renderOAuthErrorResponse(
      'OAuth state token was already used. Please restart connection.',
      verifiedOrigin,
      400
    );
  }

  if (oauthError) {
    return renderOAuthErrorResponse(`Google OAuth declined: ${oauthError}`, verifiedOrigin, 400);
  }

  if (!code) {
    return renderOAuthErrorResponse('Missing authorization code from Google OAuth.', verifiedOrigin, 400);
  }

  const clientId = process.env.GOOGLE_OAUTH_CLIENT_ID || '';
  const clientSecret = process.env.GOOGLE_OAUTH_CLIENT_SECRET || '';
  if (!clientId || !clientSecret) {
    return renderOAuthErrorResponse(
      'Server Google OAuth credentials are not configured.',
      verifiedOrigin,
      503
    );
  }

  // Use the origin bound into the signed OAuth state so the token exchange
  // redirect_uri matches the authorization request behind any proxy.
  const redirectUri = `${verifiedOrigin}/auth/youtube/callback`;

  // 2. Strictly require Google OAuth token exchange to succeed before marking channel connected
  let tokenData: {
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
    scope?: string;
    error_description?: string;
    error?: string;
  };
  try {
    const tokenResponse = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code,
        client_id: clientId,
        client_secret: clientSecret,
        redirect_uri: redirectUri,
        grant_type: 'authorization_code',
      }),
      signal: AbortSignal.timeout(15_000),
    });
    tokenData = (await readJsonResponseWithLimit<Record<string, any>>(tokenResponse, 256 * 1024)) ?? {};
    if (!tokenResponse.ok || !tokenData.access_token) {
      return renderOAuthErrorResponse(
        tokenData.error_description ||
          tokenData.error ||
          'Google OAuth token exchange failed. Please retry.',
        verifiedOrigin,
        400
      );
    }
  } catch {
    return renderOAuthErrorResponse(
      'Unable to reach Google OAuth token endpoint. Please try again.',
      verifiedOrigin,
      502
    );
  }

  const expiresIn = Number(tokenData.expires_in) || 3600;
  const channelProfile = await fetchYouTubeChannelProfile(tokenData.access_token).catch(
    () => null
  );
  const channelTitle = channelProfile?.title || 'Connected YouTube Channel';

  const [existing] = await db
    .select()
    .from(userSettings)
    .where(eq(userSettings.userUid, uid));

  // Reconnect responses can omit a refresh token. Keep the saved one so
  // later uploads can still refresh their access token.
  let refreshToken = (tokenData.refresh_token || '').trim();
  if (!refreshToken && existing?.encryptedYoutubeToken) {
    try {
      const savedToken = parseStoredYouTubeOAuthToken(
        decryptOAuthToken(existing.encryptedYoutubeToken)
      );
      refreshToken = (savedToken.refresh_token || '').trim();
    } catch {
      // Ignore an unreadable saved token and continue without a refresh token.
    }
  }

  const encryptedToken = encryptOAuthToken(
    JSON.stringify({
      access_token: tokenData.access_token,
      refresh_token: refreshToken || null,
      expires_in: expiresIn,
      expiresAt: Date.now() + expiresIn * 1000,
      scope: tokenData.scope || 'youtube.upload youtube.readonly',
      connectedAt: new Date().toISOString(),
      channelId: channelProfile?.channelId || null,
    })
  );

  if (existing) {
    await db
      .update(userSettings)
      .set({
        encryptedYoutubeToken: encryptedToken,
        youtubeChannelTitle: channelTitle,
        updatedAt: new Date(),
      })
      .where(eq(userSettings.userUid, uid));
  } else {
    await db.insert(userSettings).values({
      userUid: uid,
      defaultQualityTier: 'fast_preview',
      defaultAspectRatio: '9:16',
      encryptedYoutubeToken: encryptedToken,
      youtubeChannelTitle: channelTitle,
    });
  }

  const html = `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>StoryFrame AI — YouTube OAuth Connected</title>
  </head>
  <body style="background:#090A0F;color:#F8FAFC;font-family:system-ui,sans-serif;display:flex;align-items:center;justify-content:center;height:100vh;margin:0;">
    <div style="text-align:center;padding:24px;border:1px solid rgba(255,255,255,0.1);border-radius:12px;background:#11131C;">
      <p style="font-size:15px;font-weight:600;margin:0 0 8px;">YouTube Channel Connected</p>
      <p style="font-size:12px;color:#94A3B8;margin:0;">This window will close automatically...</p>
    </div>
    <script>
      if (window.opener) {
        window.opener.postMessage({ type: 'OAUTH_AUTH_SUCCESS', provider: 'youtube' }, ${serializeForInlineScript(
          verifiedOrigin
        )});
        window.close();
      } else {
        window.location.href = '/';
      }
    </script>
  </body>
</html>`;

  return new Response(html, {
    status: 200,
    headers: { 'Content-Type': 'text/html; charset=utf-8' },
  });
}
