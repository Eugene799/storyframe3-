import crypto from 'node:crypto';

export interface CronAuthCheckResult {
  ok: boolean;
  status: 200 | 401 | 503;
  reason: 'authorized' | 'unconfigured' | 'missing_token' | 'invalid_token';
}

function sha256Digest(value: string): Buffer {
  return crypto.createHash('sha256').update(value, 'utf8').digest();
}

/**
 * Extracts a cron secret from either `Authorization: Bearer <secret>` or `x-cron-secret`.
 */
export function extractCronSecretFromHeaders(headers: {
  authorization?: string | null;
  cronSecretHeader?: string | null;
}): string | null {
  const authHeader = headers.authorization?.trim() || '';
  if (authHeader.toLowerCase().startsWith('bearer ')) {
    const token = authHeader.slice(7).trim();
    if (token) return token;
  }
  const direct = headers.cronSecretHeader?.trim() || '';
  return direct || null;
}

/**
 * Constant-time verification for scheduled retention-cleanup endpoints.
 * Fails closed (503) when DISCOVER_CRON_SECRET is unset or still a placeholder.
 */
export function verifyDiscoverCronAuthorization(params: {
  configuredSecret?: string | null;
  authorization?: string | null;
  cronSecretHeader?: string | null;
}): CronAuthCheckResult {
  const expected = params.configuredSecret?.trim() || '';
  if (!expected || expected.startsWith('example_') || expected.length < 16) {
    return { ok: false, status: 503, reason: 'unconfigured' };
  }

  const provided = extractCronSecretFromHeaders({
    authorization: params.authorization,
    cronSecretHeader: params.cronSecretHeader,
  });

  if (!provided) {
    return { ok: false, status: 401, reason: 'missing_token' };
  }

  const expectedHash = sha256Digest(expected);
  const providedHash = sha256Digest(provided);
  const matches = crypto.timingSafeEqual(expectedHash, providedHash);

  if (!matches) {
    return { ok: false, status: 401, reason: 'invalid_token' };
  }

  return { ok: true, status: 200, reason: 'authorized' };
}
