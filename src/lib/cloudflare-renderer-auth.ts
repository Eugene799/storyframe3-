import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

export interface CloudflareRendererRequestAuth {
  method: string;
  url: string | URL;
  secret: string;
  body?: string | Buffer | Uint8Array;
  nowMs?: number;
}

/**
 * Signs a renderer API request. The Worker verifies the same canonical form:
 * METHOD + path/query + Unix timestamp + SHA-256(body), joined with newlines.
 */
export function buildCloudflareRendererAuthHeaders({
  method,
  url,
  secret,
  body = '',
  nowMs = Date.now(),
}: CloudflareRendererRequestAuth): Record<string, string> {
  if (!secret || Buffer.byteLength(secret, 'utf8') < 32) {
    throw new Error('CLOUDFLARE_RENDERER_HMAC_SECRET must contain at least 32 bytes.');
  }
  const parsed = new URL(url);
  const timestamp = String(Math.floor(nowMs / 1000));
  const bodyBytes = typeof body === 'string' ? Buffer.from(body, 'utf8') : Buffer.from(body);
  const bodyHash = createHash('sha256').update(bodyBytes).digest('hex');
  const canonical = [method.toUpperCase(), parsed.pathname + parsed.search, timestamp, bodyHash].join('\n');
  const signature = createHmac('sha256', secret).update(canonical, 'utf8').digest('hex');
  return {
    'x-storyframe-timestamp': timestamp,
    'x-storyframe-signature': signature,
  };
}

/** Constant-time helper used by unit tests and future server-side verification. */
export function verifyCloudflareRendererSignature(input: {
  method: string;
  url: string | URL;
  secret: string;
  timestamp: string;
  signature: string;
  body?: string | Buffer | Uint8Array;
  nowMs?: number;
}): boolean {
  const { method, url, secret, timestamp, signature, body = '', nowMs = Date.now() } = input;
  if (!secret || Buffer.byteLength(secret, 'utf8') < 32 || !/^\d{10}$/.test(timestamp) ||
      !/^[a-f0-9]{64}$/i.test(signature) || Math.abs(Math.floor(nowMs / 1000) - Number(timestamp)) > 300) {
    return false;
  }
  const headers = buildCloudflareRendererAuthHeaders({
    method, url, secret, body, nowMs: Number(timestamp) * 1000,
  });
  const expected = Buffer.from(headers['x-storyframe-signature'], 'hex');
  const supplied = Buffer.from(signature, 'hex');
  return expected.length === supplied.length && timingSafeEqual(expected, supplied);
}
