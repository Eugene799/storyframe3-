import { NextRequest, NextResponse } from 'next/server';
import { verifyBearerToken, toApiErrorResponse } from '@/src/lib/firebase-admin.ts';
import { createSignedOAuthState } from '@/src/lib/crypto-and-storage.ts';
import { getServerEnvConfig } from '@/src/lib/env-config.ts';

function normalizeOrigin(raw: string | null | undefined): string | null {
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    return `${parsed.protocol}//${parsed.host}`;
  } catch {
    return null;
  }
}

function resolveRequestOrigin(req: NextRequest): string | null {
  const forwardedHost = (req.headers.get('x-forwarded-host') || '')
    .split(',')[0]
    ?.trim();
  const forwardedProto = (req.headers.get('x-forwarded-proto') || 'https')
    .split(',')[0]
    ?.trim();
  if (forwardedHost) {
    const candidate = normalizeOrigin(`${forwardedProto}://${forwardedHost}`);
    if (candidate) return candidate;
  }
  return normalizeOrigin(req.url);
}

function resolveAllowedOrigin(rawOrigin: string | null, req?: NextRequest): string {
  const configuredAppUrl = getServerEnvConfig().appUrl.replace(/\/+$/, '');
  const rawAppOrigin = configuredAppUrl === 'MY_APP_URL' ? null : normalizeOrigin(configuredAppUrl);
  const requestOrigin = req ? resolveRequestOrigin(req) : null;
  const fallback = rawAppOrigin || requestOrigin || 'http://localhost:3000';
  const candidate = normalizeOrigin(rawOrigin);
  if (!candidate) return fallback;

  const { protocol, hostname } = new URL(candidate);
  const allowed =
    (protocol === 'https:' &&
      (hostname.endsWith('.run.app') || hostname.endsWith('.ai.studio'))) ||
    hostname === 'localhost' ||
    hostname === '127.0.0.1' ||
    candidate === rawAppOrigin ||
    candidate === requestOrigin;
  return allowed ? candidate : fallback;
}

export async function GET(req: NextRequest) {
  try {
    const decoded = await verifyBearerToken(req.headers.get('authorization'));
    const { searchParams } = new URL(req.url);
    const originParam = searchParams.get('origin');
    const safeOrigin = resolveAllowedOrigin(originParam, req);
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
      publishedCallbackUrl: 'https://untitled-369.ai.studio/auth/youtube/callback',
      devCallbackUrl:
        'https://ais-dev-sckzbej2flajsqe4omjjpn-351199338473.us-east1.run.app/auth/youtube/callback',
      sharedCallbackUrl:
        'https://ais-pre-sckzbej2flajsqe4omjjpn-351199338473.us-east1.run.app/auth/youtube/callback',
    });
  } catch (error: unknown) {
    return toApiErrorResponse(error, 'Failed to generate YouTube OAuth URL');
  }
}
