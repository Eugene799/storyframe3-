import test from 'node:test';
import assert from 'node:assert/strict';
import { refreshYouTubeAccessToken } from './youtube-oauth.ts';

function jsonResponse(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

async function withRefreshFetch(
  respond: () => Response | Promise<Response>,
  run: (getFetchCalls: () => number) => Promise<void>,
  options: { omitCredentials?: boolean } = {}
) {
  const previousClientId = process.env.GOOGLE_OAUTH_CLIENT_ID;
  const previousClientSecret = process.env.GOOGLE_OAUTH_CLIENT_SECRET;
  if (options.omitCredentials) {
    delete process.env.GOOGLE_OAUTH_CLIENT_ID;
    delete process.env.GOOGLE_OAUTH_CLIENT_SECRET;
  } else {
    process.env.GOOGLE_OAUTH_CLIENT_ID = 'test-client-id';
    process.env.GOOGLE_OAUTH_CLIENT_SECRET = 'test-client-secret';
  }

  const originalFetch = globalThis.fetch;
  let fetchCalls = 0;
  globalThis.fetch = (async () => {
    fetchCalls++;
    return respond();
  }) as typeof fetch;

  try {
    await run(() => fetchCalls);
  } finally {
    globalThis.fetch = originalFetch;
    if (previousClientId === undefined) delete process.env.GOOGLE_OAUTH_CLIENT_ID;
    else process.env.GOOGLE_OAUTH_CLIENT_ID = previousClientId;
    if (previousClientSecret === undefined) delete process.env.GOOGLE_OAUTH_CLIENT_SECRET;
    else process.env.GOOGLE_OAUTH_CLIENT_SECRET = previousClientSecret;
  }
}

test('invalid_grant refresh failure requires reconnect', async () => {
  await withRefreshFetch(
    () => jsonResponse({ error: 'invalid_grant' }, 400),
    async () => {
      const result = await refreshYouTubeAccessToken('revoked-refresh-token');
      assert.deepEqual(result, { ok: false, reconnectRequired: true });
    }
  );
});

test('temporary 503 refresh failure stays retryable', async () => {
  await withRefreshFetch(
    () => jsonResponse({ error: 'temporarily_unavailable' }, 503),
    async () => {
      const result = await refreshYouTubeAccessToken('valid-refresh-token');
      assert.deepEqual(result, { ok: false, reconnectRequired: false });
    }
  );
});

test('network refresh failure stays retryable', async () => {
  await withRefreshFetch(
    () => {
      throw new Error('network down');
    },
    async () => {
      const result = await refreshYouTubeAccessToken('valid-refresh-token');
      assert.deepEqual(result, { ok: false, reconnectRequired: false });
    }
  );
});

test('missing OAuth credentials stay retryable without a network call', async () => {
  await withRefreshFetch(
    () => {
      throw new Error('unexpected fetch');
    },
    async (getFetchCalls) => {
      const result = await refreshYouTubeAccessToken('valid-refresh-token');
      assert.deepEqual(result, { ok: false, reconnectRequired: false });
      assert.equal(getFetchCalls(), 0);
    },
    { omitCredentials: true }
  );
});

test('successful refresh returns a new access token and expiry', async () => {
  await withRefreshFetch(
    () => jsonResponse({ access_token: 'fresh-access-token', expires_in: 3600 }, 200),
    async () => {
      const before = Date.now();
      const result = await refreshYouTubeAccessToken('valid-refresh-token');
      assert.equal(result.ok, true);
      if (!result.ok) return;
      assert.equal(result.accessToken, 'fresh-access-token');
      assert.ok(result.expiresAt >= before + 3_600_000);
      assert.ok(result.expiresAt <= Date.now() + 3_600_000);
    }
  );
});
