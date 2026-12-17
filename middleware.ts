import { NextResponse, type NextRequest } from 'next/server';

/**
 * Attaches a request ID to every API request for structured logs and metrics.
 * Honors an incoming x-request-id from a proxy or client when present.
 */
export function middleware(req: NextRequest) {
  const incoming = req.headers.get('x-request-id')?.trim();
  const requestId =
    incoming && incoming.length <= 128
      ? incoming
      : typeof crypto !== 'undefined' && 'randomUUID' in crypto
      ? crypto.randomUUID()
      : `req_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;

  const requestHeaders = new Headers(req.headers);
  requestHeaders.set('x-request-id', requestId);
  const response = NextResponse.next({ request: { headers: requestHeaders } });
  response.headers.set('x-request-id', requestId);
  return response;
}

export const config = {
  matcher: ['/api/:path*'],
};
