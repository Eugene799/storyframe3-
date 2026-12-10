import { NextRequest } from 'next/server';
import { isAllowedStoryFrameComposioApp } from '@/src/lib/composio-studio.ts';
import { verifySignedOAuthState } from '@/src/lib/crypto-and-storage.ts';

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export async function GET(req: NextRequest) {
  const { searchParams } = new URL(req.url);
  const rawAppId = searchParams.get('appId') || '';
  const stateParam = searchParams.get('state');

  const stateCheck = verifySignedOAuthState(stateParam, 'composio');
  if (!stateCheck.valid) {
    const errorHtml = `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>StoryFrame AI — Composio OAuth Verification Failed</title>
  </head>
  <body style="background:#090A0F;color:#F8FAFC;font-family:system-ui,sans-serif;display:flex;align-items:center;justify-content:center;height:100vh;margin:0;">
    <div style="text-align:center;padding:24px;border:1px solid rgba(244,63,94,0.35);border-radius:12px;background:#11131C;max-width:440px;">
      <p style="font-size:15px;font-weight:600;color:#fda4af;margin:0 0 8px;">Composio Connection Rejected</p>
      <p style="font-size:12px;color:#cbd5e1;margin:0;">${escapeHtml(stateCheck.reason)}</p>
    </div>
  </body>
</html>`;
    return new Response(errorHtml, {
      status: 400,
      headers: { 'Content-Type': 'text/html; charset=utf-8' },
    });
  }

  const verifiedOrigin = stateCheck.payload.origin;
  const candidateApp = stateCheck.payload.appId || rawAppId;
  const appId = isAllowedStoryFrameComposioApp(candidateApp) ? candidateApp : 'youtube';

  const html = `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>StoryFrame AI — Composio Creator Toolkit Connected</title>
  </head>
  <body style="background:#090A0F;color:#F8FAFC;font-family:system-ui,sans-serif;display:flex;align-items:center;justify-content:center;height:100vh;margin:0;">
    <div style="text-align:center;padding:24px;border:1px solid rgba(255,255,255,0.12);border-radius:12px;background:#11131C;">
      <p style="font-size:15px;font-weight:600;margin:0 0 8px;">Composio Creator Toolkit Connected (${escapeHtml(appId.toUpperCase())})</p>
      <p style="font-size:12px;color:#94A3B8;margin:0;">Returning to StoryFrame AI Studio...</p>
    </div>
    <script>
      if (window.opener) {
        window.opener.postMessage({ type: 'COMPOSIO_AUTH_SUCCESS', appId: ${JSON.stringify(appId)} }, ${JSON.stringify(verifiedOrigin)});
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
