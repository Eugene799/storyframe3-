import { NextRequest, NextResponse } from 'next/server';
import { verifyBearerToken, toApiErrorResponse } from '@/src/lib/firebase-admin.ts';
import { createSignedOAuthState } from '@/src/lib/crypto-and-storage.ts';
import { getServerEnvConfig } from '@/src/lib/env-config.ts';

function resolveAllowedOrigin(rawOrigin: string | null): string {
  const fallback = getServerEnvConfig().appUrl.replace(/\/+$/, '');
  if (!rawOrigin) return fallback;
  try {
    const parsed = new URL(rawOrigin);
    if (
      (parsed.protocol === 'https:' && parsed.hostname.endsWith('.run.app')) ||
      parsed.hostname === 'localhost' ||
      parsed.hostname === '127.0.0.1'
    ) {
      return `${parsed.protocol}//${parsed.host}`;
    }
  } catch {
    // Fallback to configured appUrl
  }
  return fallback;
}

export async function GET(req: NextRequest) {
  try {
    const decoded = await verifyBearerToken(req.headers.get('authorization'));
    const { searchParams } = new URL(req.url);
    const originParam = searchParams.get('origin');
    const safeOrigin = resolveAllowedOrigin(originParam);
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
      devCallbackUrl:
        'https://ais-dev-sckzbej2flajsqe4omjjpn-351199338473.us-east1.run.app/auth/youtube/callback',
      sharedCallbackUrl:
        'https://ais-pre-sckzbej2flajsqe4omjjpn-351199338473.us-east1.run.app/auth/youtube/callback',
    });
  } catch (error: unknown) {
    return toApiErrorResponse(error, 'Failed to generate YouTube OAuth URL');
  }
}
