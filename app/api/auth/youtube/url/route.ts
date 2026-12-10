import { NextRequest, NextResponse } from 'next/server';
import { verifyBearerToken, toApiErrorResponse } from '@/src/lib/firebase-admin.ts';
import { createSignedOAuthState } from '@/src/lib/crypto-and-storage.ts';
import { getServerEnvConfig } from '@/src/lib/env-config.ts';

function resolveRequestOrigin(req: NextRequest): string {
  // The callback route derives its redirect_uri from the same forwarded headers,
  // so both sides always agree and Google never reports redirect_uri_mismatch.
  const forwardedHost = req.headers.get('x-forwarded-host') || req.headers.get('host');
  const isLocal =
    forwardedHost?.startsWith('localhost') || forwardedHost?.startsWith('127.0.0.1');
  const forwardedProto =
    req.headers.get('x-forwarded-proto') || (isLocal ? 'http' : 'https');
  if (forwardedHost) {
    return `${forwardedProto}://${forwardedHost}`;
  }
  return getServerEnvConfig().appUrl.replace(/\/+$/, '');
}

export async function GET(req: NextRequest) {
  try {
    const decoded = await verifyBearerToken(req.headers.get('authorization'));
    const safeOrigin = resolveRequestOrigin(req);
    const redirectUri = `${safeOrigin}/auth/youtube/callback`;

    const clientId = process.env.GOOGLE_OAUTH_CLIENT_ID || '';
    if (!clientId) {
      return NextResponse.json(
        { error: 'GOOGLE_OAUTH_CLIENT_ID is not configured on the server.' },
        { status: 503 }
      );
    }

    const signedState = createSignedOAuthState({
      uid: decoded.uid,
      provider: 'youtube',
      origin: safeOrigin,
    });

    const params = new URLSearchParams({
      client_id: clientId,
      redirect_uri: redirectUri,
      response_type: 'code',
      scope:
        'https://www.googleapis.com/auth/youtube.upload https://www.googleapis.com/auth/youtube.readonly',
      access_type: 'offline',
      prompt: 'consent',
      include_granted_scopes: 'true',
      state: signedState,
    });

    return NextResponse.json({
      url: `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`,
      redirectUri,
      clientIdConfigured: true,
    });
  } catch (error: unknown) {
    return toApiErrorResponse(error, 'Failed to generate YouTube OAuth URL');
  }
}
