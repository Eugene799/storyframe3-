import test, { after, afterEach, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { startPostgresTestHarness, type PostgresTestHarness } from './postgres-test-harness.ts';
import { apiRequest as request, createEnvSandbox } from './api-routes-test-helpers.ts';

let harness: PostgresTestHarness;
let db: typeof import('../db/index.ts')['db'];
let createPool: typeof import('../db/index.ts')['createPool'];
let schema: typeof import('../db/schema.ts');
let adminAuthModule: typeof import('./firebase-admin.ts');

let discoverRoute: typeof import('../../app/api/discover/route.ts');
let preferencesRoute: typeof import('../../app/api/discover/preferences/route.ts');
let eventsRoute: typeof import('../../app/api/discover/events/route.ts');
let actionsRoute: typeof import('../../app/api/discover/actions/route.ts');
let complianceRoute: typeof import('../../app/api/discover/compliance/route.ts');
let evidenceRoute: typeof import('../../app/api/discover/evidence/route.ts');
let generateRoute: typeof import('../../app/api/discover/generate/route.ts');
let retentionCleanupRoute: typeof import('../../app/api/discover/retention-cleanup/route.ts');

type AuthStub = {
  verifyIdToken: (token: string) => Promise<unknown>;
  deleteUser: (uid: string) => Promise<void>;
};
let authStub: AuthStub;
let originalVerifyIdToken: AuthStub['verifyIdToken'];
let originalDeleteUser: AuthStub['deleteUser'];
const envSandbox = createEnvSandbox();
const setEnv = envSandbox.set;
const restoreEnv = envSandbox.restore;

let testCounter = 0;
let userUid = '';
let otherUid = '';
let token = '';
let otherToken = '';

before(async () => {
  harness = await startPostgresTestHarness();
  process.env.SQL_POOL_ALLOW_EXIT_ON_IDLE = 'true';
  ({ db, createPool } = await import('../db/index.ts'));
  schema = await import('../db/schema.ts');
  adminAuthModule = await import('./firebase-admin.ts');

  discoverRoute = await import('../../app/api/discover/route.ts');
  preferencesRoute = await import('../../app/api/discover/preferences/route.ts');
  eventsRoute = await import('../../app/api/discover/events/route.ts');
  actionsRoute = await import('../../app/api/discover/actions/route.ts');
  complianceRoute = await import('../../app/api/discover/compliance/route.ts');
  evidenceRoute = await import('../../app/api/discover/evidence/route.ts');
  generateRoute = await import('../../app/api/discover/generate/route.ts');
  retentionCleanupRoute = await import('../../app/api/discover/retention-cleanup/route.ts');

  authStub = adminAuthModule.adminAuth as unknown as AuthStub;
  originalVerifyIdToken = authStub.verifyIdToken;
  originalDeleteUser = authStub.deleteUser;
  authStub.deleteUser = async () => undefined;
  authStub.verifyIdToken = async (rawToken: string) => {
    if (rawToken.startsWith('uid:')) {
      const uid = rawToken.slice(4);
      return { uid, email: `${uid}@example.com`, name: uid };
    }
    throw new Error('Invalid test token');
  };
});

beforeEach(async () => {
  await harness.reset();
  testCounter += 1;
  userUid = `api-discover-user-${testCounter}`;
  otherUid = `api-discover-other-${testCounter}`;
  token = `uid:${userUid}`;
  otherToken = `uid:${otherUid}`;

  await db.insert(schema.profiles).values([
    { uid: userUid, email: `${userUid}@example.com`, role: 'director' },
    { uid: otherUid, email: `${otherUid}@example.com`, role: 'director' },
  ]);
  await db.insert(schema.userSettings).values([{ userUid }, { userUid: otherUid }]);
  await db.insert(schema.projects).values([
    {
      userUid,
      title: 'Discover Host Project',
      description: 'Anchor project so profile seeding skips demo pipeline.',
      formatType: 'short_form',
      targetDurationSec: 60,
      aspectRatio: '16:9',
      status: 'completed',
      progress: 100,
    },
    {
      userUid: otherUid,
      title: 'Discover Other Host Project',
      description: 'Anchor project for the other user.',
      formatType: 'short_form',
      targetDurationSec: 60,
      aspectRatio: '16:9',
      status: 'completed',
      progress: 100,
    },
  ]);
});

afterEach(() => {
  restoreEnv();
});

after(async () => {
  authStub.verifyIdToken = originalVerifyIdToken;
  authStub.deleteUser = originalDeleteUser;
  await createPool()
    .end()
    .catch(() => undefined);
  await harness.stop();
});

test('discover workspace API requires auth and isolates user preferences and saved ideas', async () => {
  assert.equal((await discoverRoute.GET(request('/api/discover'))).status, 401);
  const own = await discoverRoute.GET(request('/api/discover', { token }));
  assert.equal(own.status, 200);
  const ownBody = await own.json();
  assert.equal(ownBody.preferences.primaryNiche, 'Personal Finance');
  assert.ok(ownBody.shortFormProposals.length > 0);
  assert.ok(ownBody.longFormProposals.length > 0);

  const updated = await preferencesRoute.PUT(
    request('/api/discover/preferences', {
      method: 'PUT',
      token,
      body: {
        primaryNiche: 'API Test Niche',
        audience: 'API Test Audience',
        preferredPlatforms: ['YouTube Shorts'],
      },
    })
  );
  assert.equal(updated.status, 200);
  const updatedBody = await updated.json();
  assert.equal(updatedBody.preferences.primaryNiche, 'API Test Niche');

  const other = await discoverRoute.GET(request('/api/discover', { token: otherToken }));
  assert.equal(other.status, 200);
  const otherBody = await other.json();
  assert.equal(otherBody.preferences.primaryNiche, 'Personal Finance');
  assert.ok(!JSON.stringify(otherBody).includes('API Test Niche'));
});

test('discover preferences API validates required fields, platform selection, and auth', async () => {
  assert.equal(
    (
      await preferencesRoute.PUT(
        request('/api/discover/preferences', {
          method: 'PUT',
          body: { primaryNiche: 'Finance', audience: 'Adults', preferredPlatforms: ['YouTube'] },
        })
      )
    ).status,
    401
  );
  assert.equal(
    (
      await preferencesRoute.PUT(
        request('/api/discover/preferences', {
          method: 'PUT',
          token,
          body: { audience: 'Adults', preferredPlatforms: ['YouTube'] },
        })
      )
    ).status,
    400
  );
  assert.equal(
    (
      await preferencesRoute.PUT(
        request('/api/discover/preferences', {
          method: 'PUT',
          token,
          body: { primaryNiche: 'Finance', audience: 'Adults' },
        })
      )
    ).status,
    400
  );
  assert.equal(
    (
      await preferencesRoute.PUT(
        request('/api/discover/preferences', {
          method: 'PUT',
          token,
          body: {
            primaryNiche: 'Finance',
            audience: 'Adults',
            preferredPlatforms: ['MySpace'],
          },
        })
      )
    ).status,
    400
  );
});

test('discover actions API enforces auth, validation, and per-user ownership', async () => {
  const workspaceRes = await discoverRoute.GET(request('/api/discover', { token }));
  const workspace = await workspaceRes.json();
  const ownIdeaId: string = workspace.shortFormProposals[0].id;

  assert.equal(
    (
      await actionsRoute.POST(
        request('/api/discover/actions', {
          method: 'POST',
          body: { action: 'save', ideaId: ownIdeaId },
        })
      )
    ).status,
    401
  );
  assert.equal(
    (
      await actionsRoute.POST(
        request('/api/discover/actions', {
          method: 'POST',
          token,
          body: { action: 'bogus', ideaId: ownIdeaId },
        })
      )
    ).status,
    400
  );
  assert.equal(
    (
      await actionsRoute.POST(
        request('/api/discover/actions', {
          method: 'POST',
          token,
          body: { action: 'save' },
        })
      )
    ).status,
    400
  );
  assert.equal(
    (
      await actionsRoute.POST(
        request('/api/discover/actions', {
          method: 'POST',
          token,
          body: { action: 'dismiss', ideaId: ownIdeaId, feedbackType: 'not_valid' },
        })
      )
    ).status,
    400
  );
  const saved = await actionsRoute.POST(
    request('/api/discover/actions', {
      method: 'POST',
      token,
      body: { action: 'save', ideaId: ownIdeaId },
    })
  );
  assert.equal(saved.status, 200);
  const savedBody = await saved.json();
  assert.ok(savedBody.savedIdeas.some((s: { ideaId: string }) => s.ideaId === ownIdeaId));

  assert.equal((await complianceRoute.GET(request('/api/discover/compliance'))).status, 401);
  assert.equal(
    (await complianceRoute.GET(request('/api/discover/compliance', { token: otherToken }))).status,
    200
  );
  const ownCompliance = await complianceRoute.GET(
    request('/api/discover/compliance', { token })
  );
  assert.equal(ownCompliance.status, 200);
  assert.equal((await ownCompliance.json()).summary.savedIdeasCount, 1);
  const otherCompliance = await complianceRoute.GET(
    request('/api/discover/compliance', { token: otherToken })
  );
  assert.equal((await otherCompliance.json()).summary.savedIdeasCount, 0);
});

test('discover events API enforces auth and validates event type and idea ids', async () => {
  const workspaceRes = await discoverRoute.GET(request('/api/discover', { token }));
  const workspace = await workspaceRes.json();
  const ownIdeaId: string = workspace.shortFormProposals[0].id;

  assert.equal(
    (
      await eventsRoute.POST(
        request('/api/discover/events', {
          method: 'POST',
          body: { eventType: 'idea_viewed', ideaIds: [ownIdeaId] },
        })
      )
    ).status,
    401
  );
  assert.equal(
    (
      await eventsRoute.POST(
        request('/api/discover/events', {
          method: 'POST',
          token,
          body: { eventType: 'project_completed', ideaIds: [ownIdeaId] },
        })
      )
    ).status,
    400
  );
  const empty = await eventsRoute.POST(
    request('/api/discover/events', {
      method: 'POST',
      token,
      body: { eventType: 'idea_viewed', ideaIds: [] },
    })
  );
  assert.equal(empty.status, 200);
  assert.equal((await empty.json()).recordedCount, 0);

  const invalid = await eventsRoute.POST(
    request('/api/discover/events', {
      method: 'POST',
      token,
      body: { eventType: 'idea_viewed', ideaIds: ['not-an-idea', 'didea_zzzz'] },
    })
  );
  assert.equal(invalid.status, 200);
  assert.equal((await invalid.json()).recordedCount, 0);

  const recorded = await eventsRoute.POST(
    request('/api/discover/events', {
      method: 'POST',
      token,
      body: { eventType: 'idea_viewed', ideaIds: [ownIdeaId], sourceTab: 'short_form' },
    })
  );
  assert.equal(recorded.status, 200);
  assert.equal((await recorded.json()).recordedCount, 1);
});

test('discover compliance cleanup API enforces auth and runs cleanup for own user only', async () => {
  const otherWorkspace = await (
    await discoverRoute.GET(request('/api/discover', { token: otherToken }))
  ).json();
  const otherSaved = await actionsRoute.POST(
    request('/api/discover/actions', {
      method: 'POST',
      token: otherToken,
      body: { action: 'save', ideaId: otherWorkspace.shortFormProposals[0].id },
    })
  );
  assert.equal(otherSaved.status, 200);

  assert.equal(
    (await complianceRoute.POST(request('/api/discover/compliance', { method: 'POST', body: {} })))
      .status,
    401
  );
  const cleaned = await complianceRoute.POST(
    request('/api/discover/compliance', {
      method: 'POST',
      token,
      body: { resetFeedbackHistory: true, pruneStaleInactiveProposals: true },
    })
  );
  assert.equal(cleaned.status, 200);
  const body = await cleaned.json();
  assert.equal(body.ok, true);
  assert.ok(body.cleanup);
  assert.equal(body.summary.savedIdeasCount, 0);

  const otherCompliance = await (
    await complianceRoute.GET(request('/api/discover/compliance', { token: otherToken }))
  ).json();
  assert.equal(otherCompliance.summary.savedIdeasCount, 1);
});

test('discover evidence API enforces auth and rejects unsafe or too-short queries', async () => {
  assert.equal((await evidenceRoute.GET(request('/api/discover/evidence?q=finance'))).status, 401);
  assert.equal(
    (await evidenceRoute.GET(request('/api/discover/evidence?q=a', { token }))).status,
    400
  );
  assert.equal(
    (
      await evidenceRoute.GET(
        request('/api/discover/evidence?q=https://example.com/trends', { token })
      )
    ).status,
    400
  );
  const cached = await evidenceRoute.GET(
    request('/api/discover/evidence?q=personal%20finance', { token })
  );
  assert.equal(cached.status, 200);
  assert.equal((await cached.json()).ok, true);

  assert.equal(
    (
      await evidenceRoute.POST(
        request('/api/discover/evidence', { method: 'POST', body: { query: 'finance' } })
      )
    ).status,
    401
  );
  assert.equal(
    (
      await evidenceRoute.POST(
        request('/api/discover/evidence', {
          method: 'POST',
          token,
          body: { query: 'a' },
        })
      )
    ).status,
    400
  );
  assert.equal(
    (
      await evidenceRoute.POST(
        request('/api/discover/evidence', {
          method: 'POST',
          token,
          body: { query: 'javascript:alert(1)' },
        })
      )
    ).status,
    400
  );
});

test('discover generate API requires auth and rejects URL focus topics', async () => {
  assert.equal(
    (await generateRoute.POST(request('/api/discover/generate', { method: 'POST', body: {} })))
      .status,
    401
  );
  const urlTopic = await generateRoute.POST(
    request('/api/discover/generate', {
      method: 'POST',
      token,
      body: { formatType: 'short_form', focusTopic: 'https://example.com/viral-topic' },
    })
  );
  assert.equal(urlTopic.status, 400);
  assert.match((await urlTopic.json()).error, /URL/);
});

test('discover retention cleanup cron API fails closed and requires configured secret', async () => {
  setEnv('DISCOVER_CRON_SECRET', undefined);
  assert.equal(
    (
      await retentionCleanupRoute.POST(
        request('/api/discover/retention-cleanup', { method: 'POST', body: {} })
      )
    ).status,
    503
  );

  setEnv('DISCOVER_CRON_SECRET', 'discover-cron-secret-123456');
  assert.equal(
    (
      await retentionCleanupRoute.POST(
        request('/api/discover/retention-cleanup', { method: 'POST', body: {} })
      )
    ).status,
    401
  );
  assert.equal(
    (
      await retentionCleanupRoute.POST(
        request('/api/discover/retention-cleanup', {
          method: 'POST',
          headers: { authorization: 'Bearer wrong-secret-123456' },
          body: {},
        })
      )
    ).status,
    401
  );
  const ok = await retentionCleanupRoute.POST(
    request('/api/discover/retention-cleanup', {
      method: 'POST',
      headers: { authorization: 'Bearer discover-cron-secret-123456' },
      body: {},
    })
  );
  assert.equal(ok.status, 200);
  assert.equal((await ok.json()).ok, true);

  const headerAuth = await retentionCleanupRoute.POST(
    request('/api/discover/retention-cleanup', {
      method: 'POST',
      headers: { 'x-cron-secret': 'discover-cron-secret-123456' },
      body: {},
    })
  );
  assert.equal(headerAuth.status, 200);
});
