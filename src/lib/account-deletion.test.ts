import test, { after, before, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { NextRequest } from 'next/server';
import { eq } from 'drizzle-orm';
import { startPostgresTestHarness, type PostgresTestHarness } from './postgres-test-harness.ts';

let harness: PostgresTestHarness;
let db: typeof import('../db/index.ts')['db'];
let createPool: typeof import('../db/index.ts')['createPool'];
let schema: typeof import('../db/schema.ts');
let cryptoStorage: typeof import('./crypto-and-storage.ts');
let accountRoute: typeof import('../../app/api/account/route.ts');
let adminAuthModule: typeof import('./firebase-admin.ts');

const TEST_EMAIL = 'delete-me@example.com';
let testCounter = 0;

type AuthStub = {
  verifyIdToken: (token: string) => Promise<unknown>;
  deleteUser: (uid: string) => Promise<void>;
};

let authStub: AuthStub;
let originalVerifyIdToken: AuthStub['verifyIdToken'];
let originalDeleteUser: AuthStub['deleteUser'];
let originalFetch: typeof fetch;

function mockResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

async function seedAccount(uid: string) {
  await db.insert(schema.profiles).values({ uid, email: TEST_EMAIL });
  await db.insert(schema.userSettings).values({
    userUid: uid,
    encryptedYoutubeToken: cryptoStorage.encryptOAuthToken(
      JSON.stringify({
        access_token: 'ya29.access-token',
        refresh_token: '1//refresh-token',
        expiresAt: Date.now() + 3600_000,
      })
    ),
  });
}

function deleteRequest(uid: string) {
  return new NextRequest('http://localhost/api/account', {
    method: 'DELETE',
    headers: { authorization: `Bearer ${uid}` },
  });
}

before(async () => {
  harness = await startPostgresTestHarness();
  process.env.SQL_POOL_ALLOW_EXIT_ON_IDLE = 'true';
  ({ db, createPool } = await import('../db/index.ts'));
  schema = await import('../db/schema.ts');
  cryptoStorage = await import('./crypto-and-storage.ts');
  accountRoute = await import('../../app/api/account/route.ts');
  adminAuthModule = await import('./firebase-admin.ts');

  authStub = adminAuthModule.adminAuth as unknown as AuthStub;
  originalVerifyIdToken = authStub.verifyIdToken;
  originalDeleteUser = authStub.deleteUser;
  originalFetch = globalThis.fetch;
});

beforeEach(async () => {
  await harness.reset();
  process.env.STRIPE_SECRET_KEY = 'sk_test_account_deletion';
  delete process.env.STRIPE_PUBLISHABLE_KEY;
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  authStub.verifyIdToken = originalVerifyIdToken;
  authStub.deleteUser = originalDeleteUser;
  delete process.env.STRIPE_SECRET_KEY;
});

after(async () => {
  await createPool()
    .end()
    .catch(() => undefined);
  await harness.stop();
});

test('account deletion cancels active Stripe subscriptions and revokes the YouTube token before deleting', async () => {
  const uid = `delete-user-${++testCounter}`;
  await seedAccount(uid);

  const events: string[] = [];
  authStub.verifyIdToken = async () => ({ uid, email: TEST_EMAIL });
  authStub.deleteUser = async (deletedUid) => {
    events.push(`firebase:${deletedUid}`);
  };

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method || 'GET').toUpperCase();

    if (url.startsWith('https://api.stripe.com/v1/customers?')) {
      assert.equal(method, 'GET');
      assert.ok(url.includes(`email=${encodeURIComponent(TEST_EMAIL)}`));
      events.push('stripe:list-customers');
      return mockResponse(200, { data: [{ id: 'cus_delete_1' }], has_more: false });
    }
    if (url.startsWith('https://api.stripe.com/v1/subscriptions?')) {
      assert.equal(method, 'GET');
      assert.ok(url.includes('customer=cus_delete_1'));
      events.push('stripe:list-subscriptions');
      return mockResponse(200, {
        data: [
          { id: 'sub_active', status: 'active' },
          { id: 'sub_past_due', status: 'past_due' },
          { id: 'sub_canceled', status: 'canceled' },
        ],
        has_more: false,
      });
    }
    if (url === 'https://api.stripe.com/v1/subscriptions/sub_active') {
      assert.equal(method, 'DELETE');
      events.push('stripe:cancel-sub_active');
      return mockResponse(200, { id: 'sub_active', status: 'canceled' });
    }
    if (url === 'https://api.stripe.com/v1/subscriptions/sub_past_due') {
      assert.equal(method, 'DELETE');
      events.push('stripe:cancel-sub_past_due');
      return mockResponse(200, { id: 'sub_past_due', status: 'canceled' });
    }
    if (url === 'https://oauth2.googleapis.com/revoke') {
      assert.equal(method, 'POST');
      const body = init?.body as URLSearchParams;
      assert.equal(body.get('token'), '1//refresh-token');
      events.push('google:revoke');
      return mockResponse(200, {});
    }
    throw new Error(`Unexpected fetch: ${method} ${url}`);
  }) as typeof fetch;

  const res = await accountRoute.DELETE(deleteRequest(uid));
  const body = await res.json();

  assert.equal(res.status, 200);
  assert.equal(body.deleted, true);
  assert.ok(events.includes('stripe:cancel-sub_active'));
  assert.ok(events.includes('stripe:cancel-sub_past_due'));
  assert.ok(events.includes('google:revoke'));
  assert.ok(!events.some((event) => event.includes('sub_canceled')));
  assert.ok(
    events.indexOf('google:revoke') < events.indexOf(`firebase:${uid}`),
    'YouTube token must be revoked before the Firebase user is deleted'
  );
  assert.ok(
    events.indexOf('stripe:cancel-sub_active') < events.indexOf(`firebase:${uid}`),
    'Stripe subscriptions must be canceled before the Firebase user is deleted'
  );

  const remainingProfiles = await db
    .select()
    .from(schema.profiles)
    .where(eq(schema.profiles.uid, uid));
  const remainingSettings = await db
    .select()
    .from(schema.userSettings)
    .where(eq(schema.userSettings.userUid, uid));
  assert.equal(remainingProfiles.length, 0);
  assert.equal(remainingSettings.length, 0);
});

test('account deletion stops when Stripe cancellation fails', async () => {
  const uid = `delete-fail-stripe-${++testCounter}`;
  await seedAccount(uid);

  let firebaseDeleted = false;
  authStub.verifyIdToken = async () => ({ uid, email: TEST_EMAIL });
  authStub.deleteUser = async () => {
    firebaseDeleted = true;
  };

  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.startsWith('https://api.stripe.com/v1/customers?')) {
      return mockResponse(502, { error: { message: 'Stripe is unavailable' } });
    }
    throw new Error(`Unexpected fetch: ${url}`);
  }) as typeof fetch;

  const res = await accountRoute.DELETE(deleteRequest(uid));
  const body = await res.json();

  assert.equal(res.status, 500);
  assert.equal(body.code, 'ACCOUNT_DELETION_FAILED');
  assert.equal(firebaseDeleted, false);

  const remainingProfiles = await db
    .select()
    .from(schema.profiles)
    .where(eq(schema.profiles.uid, uid));
  assert.equal(remainingProfiles.length, 1);
});

test('account deletion stops when YouTube token revocation fails', async () => {
  const uid = `delete-fail-youtube-${++testCounter}`;
  await seedAccount(uid);

  let firebaseDeleted = false;
  authStub.verifyIdToken = async () => ({ uid, email: TEST_EMAIL });
  authStub.deleteUser = async () => {
    firebaseDeleted = true;
  };

  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.startsWith('https://api.stripe.com/v1/customers?')) {
      return mockResponse(200, { data: [], has_more: false });
    }
    if (url === 'https://oauth2.googleapis.com/revoke') {
      return mockResponse(500, { error: 'server_error' });
    }
    throw new Error(`Unexpected fetch: ${url}`);
  }) as typeof fetch;

  const res = await accountRoute.DELETE(deleteRequest(uid));
  const body = await res.json();

  assert.equal(res.status, 500);
  assert.equal(body.code, 'ACCOUNT_DELETION_FAILED');
  assert.equal(firebaseDeleted, false);

  const remainingProfiles = await db
    .select()
    .from(schema.profiles)
    .where(eq(schema.profiles.uid, uid));
  assert.equal(remainingProfiles.length, 1);
});

test('account deletion treats an already revoked YouTube token as success', async () => {
  const uid = `delete-already-revoked-${++testCounter}`;
  await seedAccount(uid);

  authStub.verifyIdToken = async () => ({ uid, email: TEST_EMAIL });
  authStub.deleteUser = async () => undefined;

  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.startsWith('https://api.stripe.com/v1/customers?')) {
      return mockResponse(200, { data: [], has_more: false });
    }
    if (url === 'https://oauth2.googleapis.com/revoke') {
      return mockResponse(400, { error: 'invalid_token' });
    }
    throw new Error(`Unexpected fetch: ${url}`);
  }) as typeof fetch;

  const res = await accountRoute.DELETE(deleteRequest(uid));
  assert.equal(res.status, 200);

  const remainingProfiles = await db
    .select()
    .from(schema.profiles)
    .where(eq(schema.profiles.uid, uid));
  assert.equal(remainingProfiles.length, 0);
});
