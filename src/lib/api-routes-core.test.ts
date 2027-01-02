import test, { after, afterEach, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { eq } from 'drizzle-orm';
import { startPostgresTestHarness, type PostgresTestHarness } from './postgres-test-harness.ts';
import { apiRequest as request, createEnvSandbox } from './api-routes-test-helpers.ts';
import {
  CREATE_VIDEO_BUDGET,
  CREATE_VIDEO_FORM_DEFAULTS,
  isValidCreateVideoBudget,
} from './create-video-form.ts';

let harness: PostgresTestHarness;
let db: typeof import('../db/index.ts')['db'];
let createPool: typeof import('../db/index.ts')['createPool'];
let schema: typeof import('../db/schema.ts');
let cryptoStorage: typeof import('./crypto-and-storage.ts');
let adminAuthModule: typeof import('./firebase-admin.ts');

let studioRoute: typeof import('../../app/api/studio/route.ts');
let projectsRoute: typeof import('../../app/api/projects/route.ts');
let renderRoute: typeof import('../../app/api/render/route.ts');
let autoPublisherRoute: typeof import('../../app/api/auto-publisher/route.ts');
let accountRoute: typeof import('../../app/api/account/route.ts');
let accountExportRoute: typeof import('../../app/api/account/export/route.ts');
let authYoutubeUrlRoute: typeof import('../../app/api/auth/youtube/url/route.ts');
let viralPlannerRoute: typeof import('../../app/api/viral-planner/route.ts');
let generateImageRoute: typeof import('../../app/api/generate/image/route.ts');
let generateVoiceRoute: typeof import('../../app/api/generate/voice/route.ts');
let generateVideoRoute: typeof import('../../app/api/generate/video/route.ts');
let providerTaskStatus: typeof import('./provider-task-status.ts');
let providersRoute: typeof import('../../app/api/providers/route.ts');
let providersTestRoute: typeof import('../../app/api/providers/test/route.ts');
let storageSignedRoute: typeof import('../../app/api/storage/signed/route.ts');
let composioRoute: typeof import('../../app/api/composio/route.ts');
let composioCallbackRoute: typeof import('../../app/api/composio/callback/route.ts');
let studioStreamRoute: typeof import('../../app/api/studio/stream/route.ts');
let studioUpgradesRoute: typeof import('../../app/api/studio/upgrades/route.ts');
let stripeCatalogRoute: typeof import('../../app/api/stripe/catalog/route.ts');
let healthRoute: typeof import('../../app/api/health/route.ts');
let youtubeCallbackRoute: typeof import('../../app/auth/youtube/callback/route.ts');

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
let projectId = 0;
let otherProjectId = 0;

before(async () => {
  harness = await startPostgresTestHarness();
  process.env.SQL_POOL_ALLOW_EXIT_ON_IDLE = 'true';
  ({ db, createPool } = await import('../db/index.ts'));
  schema = await import('../db/schema.ts');
  cryptoStorage = await import('./crypto-and-storage.ts');
  adminAuthModule = await import('./firebase-admin.ts');

  studioRoute = await import('../../app/api/studio/route.ts');
  projectsRoute = await import('../../app/api/projects/route.ts');
  renderRoute = await import('../../app/api/render/route.ts');
  autoPublisherRoute = await import('../../app/api/auto-publisher/route.ts');
  accountRoute = await import('../../app/api/account/route.ts');
  accountExportRoute = await import('../../app/api/account/export/route.ts');
  authYoutubeUrlRoute = await import('../../app/api/auth/youtube/url/route.ts');
  viralPlannerRoute = await import('../../app/api/viral-planner/route.ts');
  generateImageRoute = await import('../../app/api/generate/image/route.ts');
  generateVoiceRoute = await import('../../app/api/generate/voice/route.ts');
  generateVideoRoute = await import('../../app/api/generate/video/route.ts');
  providerTaskStatus = await import('./provider-task-status.ts');
  providersRoute = await import('../../app/api/providers/route.ts');
  providersTestRoute = await import('../../app/api/providers/test/route.ts');
  storageSignedRoute = await import('../../app/api/storage/signed/route.ts');
  composioRoute = await import('../../app/api/composio/route.ts');
  composioCallbackRoute = await import('../../app/api/composio/callback/route.ts');
  studioStreamRoute = await import('../../app/api/studio/stream/route.ts');
  studioUpgradesRoute = await import('../../app/api/studio/upgrades/route.ts');
  stripeCatalogRoute = await import('../../app/api/stripe/catalog/route.ts');
  healthRoute = await import('../../app/api/health/route.ts');
  youtubeCallbackRoute = await import('../../app/auth/youtube/callback/route.ts');

  authStub = adminAuthModule.adminAuth as unknown as AuthStub;
  originalVerifyIdToken = authStub.verifyIdToken;
  originalDeleteUser = authStub.deleteUser;
  authStub.deleteUser = async () => undefined;
  authStub.verifyIdToken = async (rawToken: string) => {
    if (rawToken === 'admin-token') {
      return { uid: 'admin-uid', email: 'eugenemcmillian9@gmail.com', name: 'Studio Admin' };
    }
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
  userUid = `api-core-user-${testCounter}`;
  otherUid = `api-core-other-${testCounter}`;
  token = `uid:${userUid}`;
  otherToken = `uid:${otherUid}`;

  await db.insert(schema.profiles).values([
    { uid: userUid, email: `${userUid}@example.com`, role: 'director' },
    { uid: otherUid, email: `${otherUid}@example.com`, role: 'director' },
  ]);
  await db.insert(schema.userSettings).values([{ userUid }, { userUid: otherUid }]);

  const [owned] = await db
    .insert(schema.projects)
    .values({
      userUid,
      title: 'Owned Core Project',
      description: 'Owned project for core API tests.',
      formatType: 'short_form',
      targetDurationSec: 60,
      aspectRatio: '16:9',
      status: 'completed',
      progress: 100,
    })
    .returning();
  projectId = owned.id;

  const [other] = await db
    .insert(schema.projects)
    .values({
      userUid: otherUid,
      title: 'Other Core Project',
      description: 'Other user project for core API tests.',
      formatType: 'short_form',
      targetDurationSec: 60,
      aspectRatio: '16:9',
      status: 'completed',
      progress: 100,
    })
    .returning();
  otherProjectId = other.id;
});

afterEach(() => {
  restoreEnv();
  authStub.verifyIdToken = async (rawToken: string) => {
    if (rawToken === 'admin-token') {
      return { uid: 'admin-uid', email: 'eugenemcmillian9@gmail.com', name: 'Studio Admin' };
    }
    if (rawToken.startsWith('uid:')) {
      const uid = rawToken.slice(4);
      return { uid, email: `${uid}@example.com`, name: uid };
    }
    throw new Error('Invalid test token');
  };
});

after(async () => {
  authStub.verifyIdToken = originalVerifyIdToken;
  authStub.deleteUser = originalDeleteUser;
  await createPool()
    .end()
    .catch(() => undefined);
  await harness.stop();
});

test('studio bootstrap API requires auth and returns only the signed-in user workspace', async () => {
  assert.equal((await studioRoute.GET(request('/api/studio'))).status, 401);
  const res = await studioRoute.GET(request('/api/studio', { token }));
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.profile.uid, userUid);
  assert.ok(Array.isArray(body.providers));
  const projectTitles = body.projects.map((p: { title: string }) => p.title);
  assert.ok(projectTitles.includes('Owned Core Project'));
  assert.ok(!projectTitles.includes('Other Core Project'));
});

test('projects API enforces auth, validation, ownership, and creates and deletes projects', async () => {
  assert.equal(
    (
      await projectsRoute.POST(
        request('/api/projects', { method: 'POST', body: { title: 'x', prompt: 'y' } })
      )
    ).status,
    401
  );
  assert.equal(
    (
      await projectsRoute.POST(
        request('/api/projects', { method: 'POST', token, body: { title: '', prompt: '' } })
      )
    ).status,
    400
  );
  assert.equal(
    (
      await projectsRoute.POST(
        request('/api/projects', {
          method: 'POST',
          token,
          body: { title: 'Too short', prompt: 'Prompt', formatType: 'short_form', targetDurationSec: 30 },
        })
      )
    ).status,
    400
  );
  assert.equal(
    (
      await projectsRoute.POST(
        request('/api/projects', {
          method: 'POST',
          token,
          body: { title: 'Too short', prompt: 'Prompt', formatType: 'long_form', targetDurationSec: 60 },
        })
      )
    ).status,
    400
  );
  assert.equal(
    (
      await projectsRoute.POST(
        request('/api/projects', {
          method: 'POST',
          token,
          body: {
            title: 'Unsafe Source',
            prompt: 'Prompt with a blocked source URL.',
            formatType: 'short_form',
            targetDurationSec: 60,
            sourceUrl: 'http://localhost/internal',
          },
        })
      )
    ).status,
    400
  );
  const created = await projectsRoute.POST(
    request('/api/projects', {
      method: 'POST',
      token,
      body: {
        title: 'API Created Project',
        prompt: 'A short documentary about API validation.',
        formatType: 'short_form',
        targetDurationSec: 60,
        qualityTier: 'fast_preview',
        generateLiveAssets: false,
        sourceUrl: 'https://example.com/blog/source-story',
      },
    })
  );
  assert.equal(created.status, 200);
  const createdBody = await created.json();
  assert.equal(createdBody.queued, true);
  assert.equal(createdBody.project.title, 'API Created Project');
  assert.equal(
    createdBody.project.creativeBriefJson.sourceUrl,
    'https://example.com/blog/source-story'
  );
  assert.equal(
    createdBody.project.creativeBriefJson.pipelineInput.sourceUrl,
    'https://example.com/blog/source-story'
  );

  assert.equal(
    (await projectsRoute.DELETE(request(`/api/projects?id=${projectId}`, { method: 'DELETE' })))
      .status,
    401
  );
  assert.equal(
    (await projectsRoute.DELETE(request('/api/projects', { method: 'DELETE', token }))).status,
    400
  );
  assert.equal(
    (
      await projectsRoute.DELETE(
        request(`/api/projects?id=${otherProjectId}`, { method: 'DELETE', token })
      )
    ).status,
    403
  );
  const deleted = await projectsRoute.DELETE(
    request(`/api/projects?id=${projectId}`, { method: 'DELETE', token })
  );
  assert.equal(deleted.status, 200);
  assert.equal((await deleted.json()).deleted, true);
});

test('default Create Video form budget passes validation and submits to the queued pipeline', async () => {
  assert.equal(isValidCreateVideoBudget(CREATE_VIDEO_BUDGET.defaultValue), true);
  assert.equal(isValidCreateVideoBudget(CREATE_VIDEO_BUDGET.max + 1), false);

  const submitted = await projectsRoute.POST(
    request('/api/projects', {
      method: 'POST',
      token,
      body: {
        title: 'Default Create Video Form',
        prompt: 'A short documentary about default Create Video form submission.',
        ...CREATE_VIDEO_FORM_DEFAULTS,
      },
    })
  );
  assert.equal(submitted.status, 200);
  const body = await submitted.json();
  assert.equal(body.queued, true);
  assert.equal(body.project.title, 'Default Create Video Form');
  assert.equal(body.project.status, 'queued');
  assert.equal(body.project.progress, 0);
  assert.equal(body.jobs.length, 12);
  assert.ok(
    body.jobs.every((job: { status: string }) => job.status === 'queued'),
    'Expected every default pipeline stage to start queued'
  );
});

test('render API enforces auth, ownership, job validation, and action validation', async () => {
  const [ownJob] = await db
    .insert(schema.renderJobs)
    .values({ userUid, projectId, status: 'completed', progress: 100 })
    .returning();
  const [otherJob] = await db
    .insert(schema.renderJobs)
    .values({ userUid: otherUid, projectId: otherProjectId, status: 'completed', progress: 100 })
    .returning();

  assert.equal((await renderRoute.GET(request(`/api/render?jobId=${ownJob.id}`))).status, 401);
  assert.equal((await renderRoute.GET(request('/api/render', { token }))).status, 400);
  assert.equal(
    (await renderRoute.GET(request(`/api/render?jobId=${otherJob.id}`, { token }))).status,
    404
  );
  const own = await renderRoute.GET(request(`/api/render?jobId=${ownJob.id}`, { token }));
  assert.equal(own.status, 200);
  assert.equal((await own.json()).renderJob.id, ownJob.id);

  assert.equal(
    (await renderRoute.POST(request('/api/render', { method: 'POST', body: { action: 'update_settings' } })))
      .status,
    401
  );
  assert.equal(
    (
      await renderRoute.POST(
        request('/api/render', {
          method: 'POST',
          token,
          body: { action: 'simulate_stripe_webhook' },
        })
      )
    ).status,
    403
  );
  assert.equal(
    (
      await renderRoute.POST(
        request('/api/render', { method: 'POST', token, body: { action: 'unknown' } })
      )
    ).status,
    400
  );
  assert.equal(
    (
      await renderRoute.POST(
        request('/api/render', {
          method: 'POST',
          token,
          body: { action: 'update_settings', externalWebhookUrl: 'http://127.0.0.1/hook' },
        })
      )
    ).status,
    400
  );
  assert.equal(
    (
      await renderRoute.POST(
        request('/api/render', {
          method: 'POST',
          token,
          body: { action: 'create_render', projectId: otherProjectId },
        })
      )
    ).status,
    403
  );
  assert.equal(
    (
      await renderRoute.POST(
        request('/api/render', {
          method: 'POST',
          token,
          body: { action: 'create_publish_job', projectId: otherProjectId },
        })
      )
    ).status,
    403
  );

  setEnv('STRIPE_SECRET_KEY', undefined);
  setEnv('STRIPE_PUBLISHABLE_KEY', undefined);
  assert.equal(
    (
      await renderRoute.POST(
        request('/api/render', {
          method: 'POST',
          token,
          body: { action: 'create_checkout_session', planId: 'draft_pro' },
        })
      )
    ).status,
    503
  );
  assert.equal(
    (
      await renderRoute.POST(
        request('/api/render', {
          method: 'POST',
          token,
          body: { action: 'create_billing_portal_session' },
        })
      )
    ).status,
    503
  );

  const badWebhook = await renderRoute.POST(
    request('/api/render', {
      method: 'POST',
      headers: { 'stripe-signature': 't=1,v1=bad' },
      body: { id: 'evt_1', type: 'checkout.session.completed' },
    })
  );
  assert.equal(badWebhook.status, 400);
});

test('auto-publisher API enforces auth, ownership, and request validation', async () => {
  assert.equal(
    (await autoPublisherRoute.POST(request('/api/auto-publisher', { method: 'POST', body: {} })))
      .status,
    401
  );
  assert.equal(
    (
      await autoPublisherRoute.POST(
        request('/api/auto-publisher', {
          method: 'POST',
          token,
          body: { action: 'requeue_publishing_job' },
        })
      )
    ).status,
    400
  );
  assert.equal(
    (
      await autoPublisherRoute.POST(
        request('/api/auto-publisher', {
          method: 'POST',
          token,
          body: { action: 'requeue_publishing_job', jobId: 999999 },
        })
      )
    ).status,
    404
  );
  assert.equal(
    (
      await autoPublisherRoute.POST(
        request('/api/auto-publisher', { method: 'POST', token, body: { action: 'not_real' } })
      )
    ).status,
    400
  );
  assert.equal(
    (
      await autoPublisherRoute.POST(
        request('/api/auto-publisher', {
          method: 'POST',
          token,
          body: { action: 'run_auto_publisher', projectId: otherProjectId },
        })
      )
    ).status,
    403
  );
  const metadata = await autoPublisherRoute.POST(
    request('/api/auto-publisher', {
      method: 'POST',
      token,
      body: {
        action: 'generate_metadata',
        title: 'API Metadata Test',
        prompt: 'Validate the auto-publisher metadata path.',
        skipLiveApis: true,
      },
    })
  );
  assert.equal(metadata.status, 200);
  assert.ok((await metadata.json()).metadata);
});

test('auto-publisher requeue action reschedules failed YouTube jobs for the owner only', async () => {
  const [failedJob] = await db
    .insert(schema.publishingJobs)
    .values({
      userUid,
      projectId,
      platform: 'YouTube',
      title: 'Failed YouTube publish',
      description: 'Failed once and can be requeued by its owner.',
      status: 'failed',
      scheduledAt: null,
      errorMessage: 'temporary youtube outage',
      idempotencyKey: 'api-core-requeue-youtube',
      tagsJson: {
        platform_id: 'youtube',
        video_url: 'https://cdn.example.com/masters/owned-master.mp4',
        dispatch_attempts: 4,
        dispatch_last_error: 'temporary youtube outage',
        dispatch_next_retry_at: new Date().toISOString(),
      },
    })
    .returning();
  const [otherFailedJob] = await db
    .insert(schema.publishingJobs)
    .values({
      userUid: otherUid,
      projectId: otherProjectId,
      title: 'Other user failed publish',
      description: 'Must not be requeued by another user.',
      status: 'failed',
      scheduledAt: null,
    })
    .returning();

  const foreign = await autoPublisherRoute.POST(
    request('/api/auto-publisher', {
      method: 'POST',
      token,
      body: { action: 'requeue_publishing_job', jobId: otherFailedJob.id },
    })
  );
  assert.equal(foreign.status, 404);

  const requeued = await autoPublisherRoute.POST(
    request('/api/auto-publisher', {
      method: 'POST',
      token,
      body: { action: 'requeue_publishing_job', jobId: failedJob.id },
    })
  );
  assert.equal(requeued.status, 200);
  const body = await requeued.json();
  assert.equal(body.job.status, 'scheduled');
  assert.equal(body.job.errorMessage, null);
  assert.ok(new Date(body.job.scheduledAt).getTime() <= Date.now());
  const tags = body.job.tagsJson as {
    video_url?: string;
    dispatch_attempts?: number;
    dispatch_last_error?: string;
  };
  assert.equal(tags.video_url, 'https://cdn.example.com/masters/owned-master.mp4');
  assert.equal(tags.dispatch_attempts, 0);
  assert.equal(tags.dispatch_last_error, undefined);
});

test('account and account export APIs enforce auth, ownership scoping, and secret stripping', async () => {
  assert.equal((await accountRoute.DELETE(request('/api/account', { method: 'DELETE' }))).status, 401);
  const missing = await accountRoute.DELETE(
    request('/api/account', { method: 'DELETE', token: 'uid:ghost-account-user' })
  );
  assert.equal(missing.status, 404);

  await db
    .update(schema.userSettings)
    .set({
      encryptedYoutubeToken: cryptoStorage.encryptOAuthToken(
        JSON.stringify({ access_token: 'secret-export-token', refresh_token: 'secret-refresh' })
      ),
    })
    .where(eq(schema.userSettings.userUid, userUid));

  assert.equal((await accountExportRoute.GET(request('/api/account/export'))).status, 401);
  const exported = await accountExportRoute.GET(request('/api/account/export', { token }));
  assert.equal(exported.status, 200);
  assert.match(exported.headers.get('content-disposition') || '', /attachment/);
  const exportBody = await exported.json();
  assert.equal(exportBody.account.uid, userUid);
  assert.ok(exportBody.projects.some((p: { title: string }) => p.title === 'Owned Core Project'));
  assert.ok(!exportBody.projects.some((p: { title: string }) => p.title === 'Other Core Project'));
  assert.equal(exportBody.settings.hasYoutubeOAuthToken, true);
  assert.equal('encryptedYoutubeToken' in exportBody.settings, false);
  assert.ok(!JSON.stringify(exportBody).includes('secret-export-token'));
});

test('YouTube OAuth URL API enforces auth, config validation, and safe origin fallback', async () => {
  assert.equal((await authYoutubeUrlRoute.GET(request('/api/auth/youtube/url'))).status, 401);
  setEnv('GOOGLE_OAUTH_CLIENT_ID', undefined);
  assert.equal(
    (await authYoutubeUrlRoute.GET(request('/api/auth/youtube/url', { token }))).status,
    503
  );
  setEnv('GOOGLE_OAUTH_CLIENT_ID', 'test-client-id');
  setEnv('APP_URL', 'https://studio.example.com');
  const res = await authYoutubeUrlRoute.GET(
    request('/api/auth/youtube/url?origin=https://evil.example.com', { token })
  );
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.redirectUri, 'https://studio.example.com/auth/youtube/callback');
  assert.match(body.url, /^https:\/\/accounts\.google\.com\/o\/oauth2\/v2\/auth\?/);
});

test('YouTube OAuth URL API accepts the configured custom domain and callback uses the same redirect URI', async () => {
  const customDomain = 'https://untitled-369.ai.studio';
  setEnv('GOOGLE_OAUTH_CLIENT_ID', 'test-client-id');
  setEnv('GOOGLE_OAUTH_CLIENT_SECRET', 'test-client-secret');
  setEnv('YOUTUBE_TOKEN_ENCRYPTION_KEY', 'ab'.repeat(32));
  setEnv('APP_URL', customDomain);

  const res = await authYoutubeUrlRoute.GET(
    request(`/api/auth/youtube/url?origin=${encodeURIComponent(customDomain)}`, { token })
  );
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.redirectUri, `${customDomain}/auth/youtube/callback`);

  const authUrl = new URL(body.url);
  assert.equal(authUrl.searchParams.get('redirect_uri'), `${customDomain}/auth/youtube/callback`);
  const state = authUrl.searchParams.get('state') || '';
  const stateCheck = cryptoStorage.verifySignedOAuthState(state, 'youtube');
  assert.ok(stateCheck.valid);
  assert.equal(stateCheck.payload.origin, customDomain);
  assert.equal(stateCheck.payload.uid, userUid);

  const originalFetch = globalThis.fetch;
  let tokenExchangeRedirectUri = '';
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === 'https://oauth2.googleapis.com/token') {
      tokenExchangeRedirectUri = String(
        new URLSearchParams(String(init?.body || '')).get('redirect_uri') || ''
      );
      return new Response(
        JSON.stringify({
          access_token: 'custom-domain-access-token',
          refresh_token: 'custom-domain-refresh-token',
          expires_in: 3600,
          scope: 'youtube.upload youtube.readonly',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (url.startsWith('https://www.googleapis.com/youtube/v3/channels')) {
      return new Response(
        JSON.stringify({ items: [{ id: 'UC_CUSTOM', snippet: { title: 'Custom Domain Channel' } }] }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    throw new Error(`Unexpected fetch: ${url}`);
  }) as typeof fetch;

  try {
    const callback = await youtubeCallbackRoute.GET(
      request(
        `/auth/youtube/callback?code=custom-domain-code&state=${encodeURIComponent(state)}`
      )
    );
    assert.equal(callback.status, 200);
    assert.equal(tokenExchangeRedirectUri, `${customDomain}/auth/youtube/callback`);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('YouTube OAuth URL API preserves *.ai.studio origin even when APP_URL is internal *.run.app', async () => {
  setEnv('GOOGLE_OAUTH_CLIENT_ID', 'test-client-id');
  setEnv('APP_URL', 'https://ais-pre-sckzbej2flajsqe4omjjpn-351199338473.us-east1.run.app');

  const res = await authYoutubeUrlRoute.GET(
    request('/api/auth/youtube/url?origin=https%3A%2F%2Funtitled-369.ai.studio', { token })
  );
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.redirectUri, 'https://untitled-369.ai.studio/auth/youtube/callback');
  assert.equal('publishedCallbackUrl' in body, false);
  assert.equal('devCallbackUrl' in body, false);
  assert.equal('sharedCallbackUrl' in body, false);
});

test('viral planner API requires auth and returns a deterministic plan', async () => {
  assert.equal(
    (await viralPlannerRoute.POST(request('/api/viral-planner', { method: 'POST', body: {} })))
      .status,
    401
  );
  const res = await viralPlannerRoute.POST(
    request('/api/viral-planner', {
      method: 'POST',
      token,
      body: { title: 'API Viral Test', prompt: 'A test for the viral planner.', skipLiveApis: true },
    })
  );
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.providerUsed, 'storyframe_viral_planner');
  assert.ok(Array.isArray(body.viralPlan.beats));
  assert.ok(body.viralPlan.beats.length >= 3);
});

test('provider task output asset uniqueness prevents duplicate concurrent persistence rows', async () => {
  const objectKey = `vault/${userUid}/videos/videogen_task_12345.mp4`;
  const values = {
    userUid,
    projectId,
    sceneId: null,
    title: 'VideoGen AI Video',
    assetType: 'video',
    storageProvider: 'cloudflare_r2',
    objectKey,
    mediaUrl: 'https://storage.example/signed-video',
    mimeType: 'video/mp4',
    aspectRatio: '16:9',
    sizeBytes: 1024,
    promptUsed: 'VideoGen workflow test',
    providerName: 'videogen',
  };
  const attempts = await Promise.all(
    Array.from({ length: 4 }, () =>
      db.insert(schema.assets).values(values).onConflictDoNothing().returning({ id: schema.assets.id })
    )
  );
  assert.equal(attempts.flat().length, 1);
  const rows = await db.select({ id: schema.assets.id }).from(schema.assets).where(eq(schema.assets.objectKey, objectKey));
  assert.equal(rows.length, 1);
});


test('successful provider task polls reuse the persisted asset and do not poll the provider again', async () => {
  const [scene] = await db
    .insert(schema.scenes)
    .values({
      projectId,
      sceneNumber: 1,
      title: 'Persisted provider output scene',
      narrationText: 'Persisted output narration.',
      visualDescription: 'A finished video scene.',
      imagePrompt: 'A finished scene.',
      videoPrompt: 'A finished video scene.',
      durationSec: 6,
    })
    .returning();
  const videoGenTaskId = 'vg_persisted_' + testCounter;
  const everypixelTaskId = 'ep_persisted_' + testCounter;
  const [videoGenTask, everypixelTask] = await db
    .insert(schema.providerTasks)
    .values([
      {
        userUid,
        providerName: 'videogen',
        externalTaskId: videoGenTaskId,
        projectId,
        sceneId: scene.id,
        status: 'completed',
      },
      {
        userUid,
        providerName: 'everypixel_video',
        externalTaskId: everypixelTaskId,
        projectId,
        sceneId: scene.id,
        status: 'completed',
      },
    ])
    .returning();
  const videoGenKey = 'vault/' + userUid + '/videos/videogen_task_' + videoGenTask.id + '.mp4';
  const everypixelKey = 'vault/' + userUid + '/videos/everypixel_task_' + everypixelTask.id + '.mp4';
  await db.insert(schema.assets).values([
    {
      userUid,
      projectId,
      sceneId: scene.id,
      title: 'VideoGen AI Video',
      assetType: 'video',
      storageProvider: 'local_signed',
      objectKey: videoGenKey,
      mediaUrl: 'https://expired.example/videogen.mp4',
      mimeType: 'video/mp4',
      providerName: 'videogen',
    },
    {
      userUid,
      projectId,
      sceneId: scene.id,
      title: 'Everypixel AI Video Clip',
      assetType: 'video',
      storageProvider: 'local_signed',
      objectKey: everypixelKey,
      mediaUrl: 'https://expired.example/everypixel.mp4',
      mimeType: 'video/mp4',
      providerName: 'everypixel_video',
    },
  ]);

  const previousFetch = globalThis.fetch;
  let providerFetchCalls = 0;
  globalThis.fetch = async () => {
    providerFetchCalls += 1;
    throw new Error('Provider polling should be skipped when the output asset already exists.');
  };
  try {
    const videoGenResponse = await generateVideoRoute.GET(
      request('/api/generate/video?videoGenRunId=' + videoGenTaskId, { token })
    );
    assert.equal(videoGenResponse.status, 200);
    const videoGenBody = await videoGenResponse.json() as { status?: string; downloadUrl?: string };
    assert.equal(videoGenBody.status, 'succeeded');
    assert.match(videoGenBody.downloadUrl || '', /^\/api\/storage\/signed\?/);

    const everypixelResponse = await generateVideoRoute.GET(
      request('/api/generate/video?taskId=' + everypixelTaskId, { token })
    );
    assert.equal(everypixelResponse.status, 200);
    const everypixelBody = await everypixelResponse.json() as { status?: string; videoUrl?: string };
    assert.equal(everypixelBody.status, 'succeeded');
    assert.match(everypixelBody.videoUrl || '', /^\/api\/storage\/signed\?/);
    assert.equal(providerFetchCalls, 0);
    const [refreshedVideoGenAsset] = await db.select().from(schema.assets).where(eq(schema.assets.objectKey, videoGenKey)).limit(1);
    const [refreshedEverypixelAsset] = await db.select().from(schema.assets).where(eq(schema.assets.objectKey, everypixelKey)).limit(1);
    assert.equal(refreshedVideoGenAsset.mediaUrl, videoGenBody.downloadUrl);
    assert.equal(refreshedEverypixelAsset.mediaUrl, everypixelBody.videoUrl);

    const [updatedScene] = await db.select().from(schema.scenes).where(eq(schema.scenes.id, scene.id)).limit(1);
    assert.equal(updatedScene.videoClipUrl, everypixelBody.videoUrl);
  } finally {
    globalThis.fetch = previousFetch;
  }
});

test('queued provider tasks remain pending when a fallback video URL is returned', () => {
  assert.equal(providerTaskStatus.getInitialProviderTaskStatus('videogen_queued', 'https://fallback.example/video.mp4'), 'pending');
  assert.equal(providerTaskStatus.getInitialProviderTaskStatus('everypixel_queued', 'https://fallback.example/video.mp4'), 'pending');
  assert.equal(providerTaskStatus.getInitialProviderTaskStatus('videogen', 'https://stored.example/video.mp4'), 'completed');
  assert.equal(providerTaskStatus.getInitialProviderTaskStatus('videogen', null), 'pending');
});

test('generate image, voice, and video APIs enforce auth, ownership, and prompt validation', async () => {
  assert.equal(
    (await generateImageRoute.POST(request('/api/generate/image', { method: 'POST', body: { prompt: 'x' } })))
      .status,
    401
  );
  assert.equal(
    (
      await generateImageRoute.POST(
        request('/api/generate/image', { method: 'POST', token, body: { prompt: '  ' } })
      )
    ).status,
    400
  );
  assert.equal(
    (
      await generateImageRoute.POST(
        request('/api/generate/image', {
          method: 'POST',
          token,
          body: { prompt: 'A studio frame', projectId: otherProjectId },
        })
      )
    ).status,
    403
  );

  assert.equal(
    (await generateVoiceRoute.POST(request('/api/generate/voice', { method: 'POST', body: { text: 'x' } })))
      .status,
    401
  );
  assert.equal(
    (
      await generateVoiceRoute.POST(
        request('/api/generate/voice', { method: 'POST', token, body: { text: ' ' } })
      )
    ).status,
    400
  );
  assert.equal(
    (
      await generateVoiceRoute.POST(
        request('/api/generate/voice', {
          method: 'POST',
          token,
          body: { text: 'Narration', projectId: otherProjectId },
        })
      )
    ).status,
    403
  );

  assert.equal(
    (await generateVideoRoute.GET(request('/api/generate/video?taskId=abc'))).status,
    401
  );
  assert.equal(
    (await generateVideoRoute.GET(request('/api/generate/video', { token }))).status,
    400
  );
  const [otherScene] = await db
    .insert(schema.scenes)
    .values({
      projectId: otherProjectId,
      sceneNumber: 1,
      title: 'Other Scene',
      narrationText: 'Other narration.',
      visualDescription: 'Other visual.',
      imagePrompt: 'Other prompt.',
      videoPrompt: 'Other video prompt.',
      durationSec: 6,
    })
    .returning();
  await db.insert(schema.providerTasks).values({
    userUid: otherUid,
    providerName: 'everypixel_video',
    externalTaskId: 'task_123',
    projectId: otherProjectId,
    sceneId: otherScene.id,
  });
  await db.insert(schema.providerTasks).values({
    userUid: otherUid,
    providerName: 'videogen',
    externalTaskId: 'vg_foreign_123',
    projectId: otherProjectId,
  });
  assert.equal(
    (
      await generateVideoRoute.GET(
        request(`/api/generate/video?taskId=task_123&sceneId=${otherScene.id}`, { token })
      )
    ).status,
    404
  );
  assert.equal(
    (await generateVideoRoute.GET(request('/api/generate/video?videoGenRunId=vg_foreign_123', { token }))).status,
    404
  );
  assert.equal(
    (await generateVideoRoute.GET(request('/api/generate/video?taskId=unknown_task', { token }))).status,
    404
  );

  assert.equal(
    (
      await generateVideoRoute.POST(
        request('/api/generate/video', { method: 'POST', body: { prompt: 'clip' } })
      )
    ).status,
    401
  );
  assert.equal(
    (
      await generateVideoRoute.POST(
        request('/api/generate/video', {
          method: 'POST',
          token,
          body: { action: 'videogen_script_to_video', prompt: ' ' },
        })
      )
    ).status,
    400
  );
  assert.equal(
    (
      await generateVideoRoute.POST(
        request('/api/generate/video', {
          method: 'POST',
          token,
          body: { action: 'videogen_script_to_video', prompt: 'Script', projectId: otherProjectId },
        })
      )
    ).status,
    403
  );
  assert.equal(
    (
      await generateVideoRoute.POST(
        request('/api/generate/video', { method: 'POST', token, body: { prompt: ' ' } })
      )
    ).status,
    400
  );
  assert.equal(
    (
      await generateVideoRoute.POST(
        request('/api/generate/video', {
          method: 'POST',
          token,
          body: { prompt: 'Clip', projectId: otherProjectId },
        })
      )
    ).status,
    403
  );
});

test('provider diagnostics API requires auth and Studio Admin access', async () => {
  assert.equal(
    (await providersTestRoute.POST(request('/api/providers/test', { method: 'POST' }))).status,
    401
  );
  assert.equal(
    (
      await providersTestRoute.POST(
        request('/api/providers/test', { method: 'POST', token, body: {} })
      )
    ).status,
    403
  );

  // Unified Provider Registry endpoint (GET /api/providers)
  assert.equal((await providersRoute.GET(request('/api/providers'))).status, 401);
  const provRes = await providersRoute.GET(request('/api/providers?capability=image', { token }));
  assert.equal(provRes.status, 200);
  const provJson = await provRes.json();
  assert.ok(Array.isArray(provJson.providers) && provJson.providers.length >= 12);
  assert.ok(provJson.registry.providers.every((p: { capability: string }) => p.capability === 'image'));
  assert.ok(typeof provJson.storage.bucketName === 'string');
});

test('signed storage API validates signatures, paths, and ownership namespaces', async () => {
  assert.equal((await storageSignedRoute.GET(request('/api/storage/signed'))).status, 403);
  assert.equal(
    (
      await storageSignedRoute.GET(
        request('/api/storage/signed?key=vault%2F..%2Fsecret.mp4&op=get&exp=9999999999&sig=bad')
      )
    ).status,
    403
  );
  assert.equal(
    (
      await storageSignedRoute.GET(
        request('/api/storage/signed?key=vault%2Fx%2Ffile.mp4&op=get&exp=9999999999&sig=bad')
      )
    ).status,
    403
  );
  assert.equal(
    (
      await storageSignedRoute.PUT(
        request('/api/storage/signed?key=vault%2Fx%2Ffile.mp4&op=put', {
          method: 'PUT',
          body: 'data',
        })
      )
    ).status,
    403
  );

  assert.equal(
    (
      await storageSignedRoute.POST(
        request('/api/storage/signed', {
          method: 'POST',
          body: { objectKey: `vault/${userUid}/file.mp4`, operation: 'get' },
        })
      )
    ).status,
    401
  );
  assert.equal(
    (
      await storageSignedRoute.POST(
        request('/api/storage/signed', {
          method: 'POST',
          token,
          body: { objectKey: `vault/${userUid}/../escape.mp4` },
        })
      )
    ).status,
    403
  );
  assert.equal(
    (
      await storageSignedRoute.POST(
        request('/api/storage/signed', {
          method: 'POST',
          token,
          body: { objectKey: `vault/${otherUid}/file.mp4` },
        })
      )
    ).status,
    403
  );
  assert.equal(
    (
      await storageSignedRoute.POST(
        request('/api/storage/signed', {
          method: 'POST',
          token,
          body: { objectKey: `projects/${otherProjectId}/exports/master.mp4` },
        })
      )
    ).status,
    403
  );
  setEnv('CLOUDFLARE_R2_ACCESS_KEY_ID', undefined);
  setEnv('CLOUDFLARE_R2_SECRET_ACCESS_KEY', undefined);
  setEnv('CLOUDFLARE_R2_ENDPOINT', undefined);
  const ownVault = await storageSignedRoute.POST(
    request('/api/storage/signed', {
      method: 'POST',
      token,
      body: { objectKey: `vault/${userUid}/file.mp4`, operation: 'get' },
    })
  );
  assert.equal(ownVault.status, 200);
  assert.ok((await ownVault.json()).signedUrl);

  const ownProjectPut = await storageSignedRoute.POST(
    request('/api/storage/signed', {
      method: 'POST',
      token,
      body: { objectKey: `projects/${projectId}/exports/master.mp4`, operation: 'put', forceLocalSigned: true },
    })
  );
  assert.equal(ownProjectPut.status, 200);
  const putSignedUrl = (await ownProjectPut.json()).signedUrl;

  const putUploadRes = await storageSignedRoute.PUT(
    request(putSignedUrl, {
      method: 'PUT',
      headers: { 'content-type': 'video/mp4' },
      body: 'ftyp-mock-mp4-data',
    })
  );
  assert.equal(putUploadRes.status, 200);
  const putUploadData = await putUploadRes.json();
  assert.equal(putUploadData.uploaded, true);

  const headRes = await storageSignedRoute.HEAD(request(putUploadData.signedDownloadUrl, { method: 'HEAD' }));
  assert.equal(headRes.status, 200);
  assert.equal(headRes.headers.get('content-length'), '18');

  const delUnauthorized = await storageSignedRoute.DELETE(
    request(`/api/storage/signed?key=${encodeURIComponent(`projects/${otherProjectId}/exports/master.mp4`)}`, {
      method: 'DELETE',
      token,
    })
  );
  assert.equal(delUnauthorized.status, 403);

  const delOwn = await storageSignedRoute.DELETE(
    request(`/api/storage/signed?key=${encodeURIComponent(`projects/${projectId}/exports/master.mp4`)}`, {
      method: 'DELETE',
      token,
    })
  );
  assert.equal(delOwn.status, 200);
  assert.equal((await delOwn.json()).deleted, true);

  const headAfterDel = await storageSignedRoute.HEAD(request(putUploadData.signedDownloadUrl, { method: 'HEAD' }));
  assert.equal(headAfterDel.status, 404);
});

test('composio API and callback enforce auth, allowlists, ownership, and signed state', async () => {
  const config = await composioRoute.GET();
  assert.equal(config.status, 200);
  assert.ok(Array.isArray((await config.json()).toolkits));

  assert.equal(
    (await composioRoute.POST(request('/api/composio', { method: 'POST', body: {} }))).status,
    401
  );
  assert.equal(
    (
      await composioRoute.POST(
        request('/api/composio', {
          method: 'POST',
          token,
          body: { requestType: 'connect_toolkit', appId: 'salesforce' },
        })
      )
    ).status,
    400
  );
  assert.equal(
    (
      await composioRoute.POST(
        request('/api/composio', {
          method: 'POST',
          token,
          body: { requestType: 'execute_creator_action', actionName: 'DELETE_DATABASE' },
        })
      )
    ).status,
    400
  );
  assert.equal(
    (
      await composioRoute.POST(
        request('/api/composio', {
          method: 'POST',
          token,
          body: {
            requestType: 'execute_creator_action',
            actionName: 'YOUTUBE_UPLOAD_VIDEO',
            projectId: otherProjectId,
          },
        })
      )
    ).status,
    403
  );
  assert.equal(
    (
      await composioRoute.POST(
        request('/api/composio', {
          method: 'POST',
          token,
          body: { requestType: 'unknown_type' },
        })
      )
    ).status,
    400
  );

  const rejected = await composioCallbackRoute.GET(
    request('/api/composio/callback?state=invalid-state')
  );
  assert.equal(rejected.status, 400);
  assert.match(await rejected.text(), /Composio Connection Rejected/);

  const validState = cryptoStorage.createSignedOAuthState({
    uid: userUid,
    provider: 'composio',
    origin: 'https://studio.example.com',
    appId: 'youtube',
  });
  const accepted = await composioCallbackRoute.GET(
    request(`/api/composio/callback?appId=youtube&state=${encodeURIComponent(validState)}`)
  );
  assert.equal(accepted.status, 200);
  assert.match(await accepted.text(), /Composio Creator Toolkit Connected/);
});

test('studio stream API requires auth and sends an SSE workspace snapshot', async () => {
  assert.equal((await studioStreamRoute.GET(request('/api/studio/stream'))).status, 401);
  const controller = new AbortController();
  const req = request('/api/studio/stream', { token, signal: controller.signal });
  const res = await studioStreamRoute.GET(req);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type') || '', /text\/event-stream/);
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  let text = '';
  for (let i = 0; i < 6 && !text.includes('event: workspace_update'); i += 1) {
    const chunk = await Promise.race([
      reader.read(),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error('Timed out waiting for workspace_update SSE event')), 3000)
      ),
    ]);
    if (chunk.done) break;
    text += decoder.decode(chunk.value);
  }
  assert.match(text, /event: connected/);
  assert.match(text, /event: workspace_update/);
  assert.match(text, /Owned Core Project/);
  assert.ok(!text.includes('Other Core Project'));
  controller.abort();
  await reader.cancel().catch(() => undefined);
});

test('studio upgrades API exposes public metadata and enforces auth, ownership, and validation', async () => {
  const meta = await studioUpgradesRoute.GET();
  assert.equal(meta.status, 200);
  const metaBody = await meta.json();
  assert.ok(Array.isArray(metaBody.supportedDubLanguages));
  assert.ok(metaBody.defaultBrandKit);

  assert.equal(
    (
      await studioUpgradesRoute.POST(
        request('/api/studio/upgrades', { method: 'POST', body: { action: 'search_broll' } })
      )
    ).status,
    401
  );
  assert.equal(
    (
      await studioUpgradesRoute.POST(
        request('/api/studio/upgrades', { method: 'POST', token, body: { action: 'bogus' } })
      )
    ).status,
    400
  );
  assert.equal(
    (
      await studioUpgradesRoute.POST(
        request('/api/studio/upgrades', {
          method: 'POST',
          token,
          body: { action: 'magic_box_command', projectId, commandPrompt: '' },
        })
      )
    ).status,
    400
  );
  assert.equal(
    (
      await studioUpgradesRoute.POST(
        request('/api/studio/upgrades', {
          method: 'POST',
          token,
          body: { action: 'magic_box_command', projectId: otherProjectId, commandPrompt: 'Trim all' },
        })
      )
    ).status,
    403
  );
  assert.equal(
    (
      await studioUpgradesRoute.POST(
        request('/api/studio/upgrades', {
          method: 'POST',
          token,
          body: { action: 'assign_broll_to_scene', sceneId: 1 },
        })
      )
    ).status,
    400
  );
  const [otherScene] = await db
    .insert(schema.scenes)
    .values({
      projectId: otherProjectId,
      sceneNumber: 1,
      title: 'Other Upgrade Scene',
      narrationText: 'Other narration.',
      visualDescription: 'Other visual.',
      imagePrompt: 'Other prompt.',
      videoPrompt: 'Other video prompt.',
      durationSec: 6,
    })
    .returning();
  assert.equal(
    (
      await studioUpgradesRoute.POST(
        request('/api/studio/upgrades', {
          method: 'POST',
          token,
          body: {
            action: 'assign_broll_to_scene',
            sceneId: otherScene.id,
            thumbnailUrl: 'https://cdn.example.com/thumb.jpg',
          },
        })
      )
    ).status,
    403
  );
  assert.equal(
    (
      await studioUpgradesRoute.POST(
        request('/api/studio/upgrades', {
          method: 'POST',
          token,
          body: { action: 'auto_dub_project', projectId: otherProjectId },
        })
      )
    ).status,
    403
  );
  assert.equal(
    (
      await studioUpgradesRoute.POST(
        request('/api/studio/upgrades', {
          method: 'POST',
          token,
          body: { action: 'repurpose_url', sourceUrl: '' },
        })
      )
    ).status,
    400
  );
  assert.equal(
    (
      await studioUpgradesRoute.POST(
        request('/api/studio/upgrades', {
          method: 'POST',
          token,
          body: { action: 'cloud_mp4_render', projectId: otherProjectId },
        })
      )
    ).status,
    403
  );
});

test('JSON request body reader rejects malformed, empty, and oversized payloads', async () => {
  const valid = await cryptoStorage.readJsonRequestBodyWithLimit<{ action: string }>(
    new Request('https://studio.example.com/api/test', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'create' }),
    }),
    128
  );
  assert.equal(valid.ok, true);
  if (valid.ok) assert.equal(valid.body.action, 'create');

  const malformed = await cryptoStorage.readJsonRequestBodyWithLimit(
    new Request('https://studio.example.com/api/test', { method: 'POST', body: '{bad' }),
    128
  );
  assert.equal(malformed.ok, false);
  if (!malformed.ok) assert.equal(malformed.status, 400);

  const empty = await cryptoStorage.readJsonRequestBodyWithLimit(
    new Request('https://studio.example.com/api/test', { method: 'POST' }),
    128
  );
  assert.equal(empty.ok, false);
  if (!empty.ok) assert.equal(empty.status, 400);

  const declaredOversized = await cryptoStorage.readJsonRequestBodyWithLimit(
    new Request('https://studio.example.com/api/test', {
      method: 'POST',
      headers: { 'content-length': '129' },
      body: '{}',
    }),
    128
  );
  assert.equal(declaredOversized.ok, false);
  if (!declaredOversized.ok) assert.equal(declaredOversized.status, 413);

  const streamedOversized = await cryptoStorage.readJsonRequestBodyWithLimit(
    new Request('https://studio.example.com/api/test', {
      method: 'POST',
      body: new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('{"payload":"'));
          controller.enqueue(new Uint8Array(256).fill(120));
          controller.enqueue(new TextEncoder().encode('"}'));
          controller.close();
        },
      }),
      duplex: 'half',
    } as RequestInit & { duplex: 'half' }),
    128
  );
  assert.equal(streamedOversized.ok, false);
  if (!streamedOversized.ok) assert.equal(streamedOversized.status, 413);
});


test('bounded JSON response reader parses valid JSON and rejects malformed or empty bodies', async () => {
  assert.deepEqual(
    await cryptoStorage.readJsonResponseWithLimit(
      new Response('{"success":true}', { headers: { 'content-type': 'application/json' } }),
      128
    ),
    { success: true }
  );
  assert.equal(await cryptoStorage.readJsonResponseWithLimit(new Response('{bad'), 128), null);
  assert.equal(await cryptoStorage.readJsonResponseWithLimit(new Response(null), 128), null);
});

test('bounded JSON response reader rejects declared and streamed oversized bodies', async () => {
  const declaredOversized = new Response('{"ok":true}', {
    headers: { 'content-length': '129' },
  });
  assert.equal(await cryptoStorage.readJsonResponseWithLimit(declaredOversized, 128), null);

  const streamedOversized = new Response(new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode('{"payload":"'));
      controller.enqueue(new Uint8Array(256).fill(120));
      controller.enqueue(new TextEncoder().encode('"}'));
      controller.close();
    },
  }));
  assert.equal(await cryptoStorage.readJsonResponseWithLimit(streamedOversized, 128), null);
});

test('Stripe webhook rejects oversized request bodies before signature verification', async () => {
  const oversizedPayload = 'x'.repeat(1024 * 1024 + 1);
  const response = await renderRoute.POST(
    request('/api/render', {
      method: 'POST',
      body: oversizedPayload,
      headers: { 'stripe-signature': 't=1,v1=invalid' },
    })
  );
  assert.equal(response.status, 413);
});

test('Stripe catalog API is public for reads and admin-only for sync', async () => {
  setEnv('STRIPE_SECRET_KEY', undefined);
  setEnv('STRIPE_PUBLISHABLE_KEY', undefined);
  const catalog = await stripeCatalogRoute.GET();
  assert.equal(catalog.status, 200);
  const catalogBody = await catalog.json();
  assert.ok(catalogBody.catalog.totalPlans >= 12);
  assert.equal(catalogBody.catalog.mode, 'verified_catalog');
  assert.equal(catalogBody.catalog.webhookEndpoint.status, 'configuration_not_checked');

  assert.equal(
    (await stripeCatalogRoute.POST(request('/api/stripe/catalog', { method: 'POST', body: {} })))
      .status,
    401
  );
  assert.equal(
    (
      await stripeCatalogRoute.POST(
        request('/api/stripe/catalog', { method: 'POST', token, body: {} })
      )
    ).status,
    403
  );
  setEnv('STRIPE_SECRET_KEY', undefined);
  setEnv('STRIPE_PUBLISHABLE_KEY', undefined);
  const adminSync = await stripeCatalogRoute.POST(
    request('/api/stripe/catalog', { method: 'POST', token: 'admin-token', body: {} })
  );
  assert.equal(adminSync.status, 200);
});

test('health API reports database and ffmpeg check status without auth', async () => {
  const res = await healthRoute.GET();
  assert.ok([200, 503].includes(res.status));
  const body = await res.json();
  assert.equal(body.checks.database.ok, true);
  assert.equal(typeof body.checks.ffmpeg.ok, 'boolean');
  assert.equal(body.status, body.checks.database.ok && body.checks.ffmpeg.ok ? 'healthy' : 'degraded');
  assert.equal(res.status, body.status === 'healthy' ? 200 : 503);
});

test('YouTube OAuth callback rejects invalid state and missing parameters', async () => {
  const invalid = await youtubeCallbackRoute.GET(
    request('/auth/youtube/callback?code=abc&state=bad-state')
  );
  assert.equal(invalid.status, 400);
  assert.match(await invalid.text(), /YouTube OAuth Verification Failed/);

  const createState = () =>
    cryptoStorage.createSignedOAuthState({
      uid: userUid,
      provider: 'youtube',
      origin: 'https://studio.example.com',
    });
  const missingCode = await youtubeCallbackRoute.GET(
    request(`/auth/youtube/callback?state=${encodeURIComponent(createState())}`)
  );
  assert.equal(missingCode.status, 400);

  const declined = await youtubeCallbackRoute.GET(
    request(
      `/auth/youtube/callback?error=access_denied&state=${encodeURIComponent(createState())}`
    )
  );
  assert.equal(declined.status, 400);

  setEnv('GOOGLE_OAUTH_CLIENT_ID', undefined);
  setEnv('GOOGLE_OAUTH_CLIENT_SECRET', undefined);
  const unconfigured = await youtubeCallbackRoute.GET(
    request(`/auth/youtube/callback?code=abc&state=${encodeURIComponent(createState())}`)
  );
  assert.equal(unconfigured.status, 503);
});

test('YouTube OAuth callback keeps the saved refresh token when Google returns no new one', async () => {
  setEnv('GOOGLE_OAUTH_CLIENT_ID', 'test-client-id');
  setEnv('GOOGLE_OAUTH_CLIENT_SECRET', 'test-client-secret');
  setEnv('YOUTUBE_TOKEN_ENCRYPTION_KEY', 'ab'.repeat(32));

  await db
    .update(schema.userSettings)
    .set({
      encryptedYoutubeToken: cryptoStorage.encryptOAuthToken(
        JSON.stringify({
          access_token: 'old-access-token',
          refresh_token: 'saved-refresh-token',
          expiresAt: Date.now() - 60_000,
          scope: 'youtube.upload youtube.readonly',
        })
      ),
    })
    .where(eq(schema.userSettings.userUid, userUid));

  const state = cryptoStorage.createSignedOAuthState({
    uid: userUid,
    provider: 'youtube',
    origin: 'https://studio.example.com',
  });

  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url === 'https://oauth2.googleapis.com/token') {
      return new Response(
        JSON.stringify({
          access_token: 'new-access-token',
          expires_in: 3600,
          scope: 'youtube.upload youtube.readonly',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (url.startsWith('https://www.googleapis.com/youtube/v3/channels')) {
      return new Response(
        JSON.stringify({ items: [{ id: 'UC_KEEP_REFRESH', snippet: { title: 'Keep Refresh Channel' } }] }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    throw new Error(`Unexpected fetch: ${url}`);
  }) as typeof fetch;

  try {
    const callback = await youtubeCallbackRoute.GET(
      request(`/auth/youtube/callback?code=no-new-refresh-token&state=${encodeURIComponent(state)}`)
    );
    assert.equal(callback.status, 200);

    const [settings] = await db
      .select()
      .from(schema.userSettings)
      .where(eq(schema.userSettings.userUid, userUid));
    assert.ok(settings.encryptedYoutubeToken);
    const saved = JSON.parse(
      cryptoStorage.decryptOAuthToken(settings.encryptedYoutubeToken)
    ) as { access_token?: string; refresh_token?: string };
    assert.equal(saved.access_token, 'new-access-token');
    assert.equal(saved.refresh_token, 'saved-refresh-token');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('YouTube OAuth callback rejects expired state and a reused callback keeps the first token', async () => {
  setEnv('GOOGLE_OAUTH_CLIENT_ID', 'test-client-id');
  setEnv('GOOGLE_OAUTH_CLIENT_SECRET', 'test-client-secret');
  setEnv('YOUTUBE_TOKEN_ENCRYPTION_KEY', 'ab'.repeat(32));

  const originalFetch = globalThis.fetch;
  let tokenExchangeCalls = 0;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url === 'https://oauth2.googleapis.com/token') {
      tokenExchangeCalls += 1;
      return new Response(
        JSON.stringify({
          access_token: `reused-flow-access-token-${tokenExchangeCalls}`,
          refresh_token: `reused-flow-refresh-token-${tokenExchangeCalls}`,
          expires_in: 3600,
          scope: 'youtube.upload youtube.readonly',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (url.startsWith('https://www.googleapis.com/youtube/v3/channels')) {
      return new Response(
        JSON.stringify({ items: [{ id: 'UC_REUSED', snippet: { title: 'Reused Flow Channel' } }] }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    throw new Error(`Unexpected fetch: ${url}`);
  }) as typeof fetch;

  try {
    const expiredState = cryptoStorage.createSignedOAuthState({
      uid: userUid,
      provider: 'youtube',
      origin: 'https://studio.example.com',
      ttlSec: -60,
    });
    const expired = await youtubeCallbackRoute.GET(
      request(`/auth/youtube/callback?code=expired-code&state=${encodeURIComponent(expiredState)}`)
    );
    assert.equal(expired.status, 400);
    assert.match(await expired.text(), /OAuth state token has expired/);
    assert.equal(tokenExchangeCalls, 0);

    const state = cryptoStorage.createSignedOAuthState({
      uid: userUid,
      provider: 'youtube',
      origin: 'https://studio.example.com',
    });
    const first = await youtubeCallbackRoute.GET(
      request(`/auth/youtube/callback?code=one-time-code&state=${encodeURIComponent(state)}`)
    );
    assert.equal(first.status, 200);

    const [afterFirst] = await db
      .select()
      .from(schema.userSettings)
      .where(eq(schema.userSettings.userUid, userUid));
    assert.ok(afterFirst.encryptedYoutubeToken);
    const firstToken = afterFirst.encryptedYoutubeToken;

    const reused = await youtubeCallbackRoute.GET(
      request(`/auth/youtube/callback?code=fresh-code-after-reuse&state=${encodeURIComponent(state)}`)
    );
    assert.equal(reused.status, 400);
    const reusedBody = await reused.text();
    assert.match(reusedBody, /YouTube OAuth Verification Failed/);
    assert.match(reusedBody, /OAuth state token was already used/);
    assert.equal(tokenExchangeCalls, 1);

    const [afterReuse] = await db
      .select()
      .from(schema.userSettings)
      .where(eq(schema.userSettings.userUid, userUid));
    assert.equal(afterReuse.encryptedYoutubeToken, firstToken);
    const saved = JSON.parse(
      cryptoStorage.decryptOAuthToken(afterReuse.encryptedYoutubeToken || '')
    ) as { access_token?: string; refresh_token?: string };
    assert.equal(saved.access_token, 'reused-flow-access-token-1');
    assert.equal(saved.refresh_token, 'reused-flow-refresh-token-1');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('YouTube OAuth callback deletes expired nonces and keeps active ones', async () => {
  setEnv('GOOGLE_OAUTH_CLIENT_ID', 'test-client-id');
  setEnv('GOOGLE_OAUTH_CLIENT_SECRET', 'test-client-secret');
  setEnv('YOUTUBE_TOKEN_ENCRYPTION_KEY', 'ab'.repeat(32));

  await db.insert(schema.oauthStateNonces).values([
    {
      nonce: 'expired-replay-nonce',
      provider: 'youtube',
      expiresAt: new Date(Date.now() - 60_000),
    },
    {
      nonce: 'active-replay-nonce',
      provider: 'youtube',
      expiresAt: new Date(Date.now() + 60_000),
    },
  ]);

  const state = cryptoStorage.createSignedOAuthState({
    uid: userUid,
    provider: 'youtube',
    origin: 'https://studio.example.com',
  });
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url === 'https://oauth2.googleapis.com/token') {
      return new Response(
        JSON.stringify({
          access_token: 'cleanup-access-token',
          refresh_token: 'cleanup-refresh-token',
          expires_in: 3600,
          scope: 'youtube.upload youtube.readonly',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (url.startsWith('https://www.googleapis.com/youtube/v3/channels')) {
      return new Response(
        JSON.stringify({ items: [{ id: 'UC_CLEANUP', snippet: { title: 'Cleanup Channel' } }] }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    throw new Error(`Unexpected fetch: ${url}`);
  }) as typeof fetch;

  try {
    const callback = await youtubeCallbackRoute.GET(
      request(`/auth/youtube/callback?code=cleanup-code&state=${encodeURIComponent(state)}`)
    );
    assert.equal(callback.status, 200);

    const rows = await db.select().from(schema.oauthStateNonces);
    const nonces = rows.map((row) => row.nonce);
    assert.equal(nonces.includes('expired-replay-nonce'), false);
    assert.equal(nonces.includes('active-replay-nonce'), true);
    assert.equal(nonces.length, 2);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('YouTube OAuth callback reports token exchange and network errors without saving a token', async () => {
  setEnv('GOOGLE_OAUTH_CLIENT_ID', 'test-client-id');
  setEnv('GOOGLE_OAUTH_CLIENT_SECRET', 'test-client-secret');
  setEnv('YOUTUBE_TOKEN_ENCRYPTION_KEY', 'ab'.repeat(32));

  const createState = () =>
    cryptoStorage.createSignedOAuthState({
      uid: userUid,
      provider: 'youtube',
      origin: 'https://studio.example.com',
    });
  const originalFetch = globalThis.fetch;

  try {
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          error: 'invalid_grant',
          error_description: 'Bad verification code.',
        }),
        { status: 400, headers: { 'Content-Type': 'application/json' } }
      )) as typeof fetch;

    const tokenError = await youtubeCallbackRoute.GET(
      request(`/auth/youtube/callback?code=bad-code&state=${encodeURIComponent(createState())}`)
    );
    assert.equal(tokenError.status, 400);
    const tokenErrorBody = await tokenError.text();
    assert.match(tokenErrorBody, /YouTube OAuth Verification Failed/);
    assert.match(tokenErrorBody, /Bad verification code\./);

    const [afterTokenError] = await db
      .select()
      .from(schema.userSettings)
      .where(eq(schema.userSettings.userUid, userUid));
    assert.equal(afterTokenError.encryptedYoutubeToken, null);

    globalThis.fetch = (async () => {
      throw new Error('network unavailable');
    }) as typeof fetch;

    const networkError = await youtubeCallbackRoute.GET(
      request(`/auth/youtube/callback?code=network-code&state=${encodeURIComponent(createState())}`)
    );
    assert.equal(networkError.status, 502);
    const networkErrorBody = await networkError.text();
    assert.match(networkErrorBody, /Unable to reach Google OAuth token endpoint/);

    const [afterNetworkError] = await db
      .select()
      .from(schema.userSettings)
      .where(eq(schema.userSettings.userUid, userUid));
    assert.equal(afterNetworkError.encryptedYoutubeToken, null);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('YouTube OAuth callback stores a null refresh token when Google omits one and none is saved', async () => {
  setEnv('GOOGLE_OAUTH_CLIENT_ID', 'test-client-id');
  setEnv('GOOGLE_OAUTH_CLIENT_SECRET', 'test-client-secret');
  setEnv('YOUTUBE_TOKEN_ENCRYPTION_KEY', 'ab'.repeat(32));

  const state = cryptoStorage.createSignedOAuthState({
    uid: userUid,
    provider: 'youtube',
    origin: 'https://studio.example.com',
  });
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url === 'https://oauth2.googleapis.com/token') {
      return new Response(
        JSON.stringify({
          access_token: 'no-refresh-access-token',
          expires_in: 3600,
          scope: 'youtube.upload youtube.readonly',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (url.startsWith('https://www.googleapis.com/youtube/v3/channels')) {
      return new Response(
        JSON.stringify({ items: [{ id: 'UC_NO_REFRESH', snippet: { title: 'No Refresh Channel' } }] }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    throw new Error(`Unexpected fetch: ${url}`);
  }) as typeof fetch;

  try {
    const callback = await youtubeCallbackRoute.GET(
      request(`/auth/youtube/callback?code=no-refresh-code&state=${encodeURIComponent(state)}`)
    );
    assert.equal(callback.status, 200);

    const [settings] = await db
      .select()
      .from(schema.userSettings)
      .where(eq(schema.userSettings.userUid, userUid));
    assert.ok(settings.encryptedYoutubeToken);
    const saved = JSON.parse(
      cryptoStorage.decryptOAuthToken(settings.encryptedYoutubeToken)
    ) as { access_token?: string; refresh_token?: string | null };
    assert.equal(saved.access_token, 'no-refresh-access-token');
    assert.equal(saved.refresh_token, null);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('repeated requeue requests return one schedule and a conflict on the repeat', async () => {
  const [failedJob] = await db
    .insert(schema.publishingJobs)
    .values({
      userUid,
      projectId,
      platform: 'YouTube',
      title: 'Repeated requeue YouTube publish',
      description: 'Must schedule once when requeue is requested twice.',
      status: 'failed',
      scheduledAt: null,
      errorMessage: 'temporary youtube outage',
      idempotencyKey: 'api-core-repeat-requeue-youtube',
      tagsJson: {
        platform_id: 'youtube',
        video_url: 'https://cdn.example.com/masters/repeat-master.mp4',
        dispatch_attempts: 3,
        dispatch_last_error: 'temporary youtube outage',
      },
    })
    .returning();

  const first = await autoPublisherRoute.POST(
    request('/api/auto-publisher', {
      method: 'POST',
      token,
      body: { action: 'requeue_publishing_job', jobId: failedJob.id },
    })
  );
  assert.equal(first.status, 200);
  const firstBody = await first.json();
  assert.equal(firstBody.job.status, 'scheduled');
  const scheduledAt = firstBody.job.scheduledAt;

  const second = await autoPublisherRoute.POST(
    request('/api/auto-publisher', {
      method: 'POST',
      token,
      body: { action: 'requeue_publishing_job', jobId: failedJob.id },
    })
  );
  assert.equal(second.status, 409);
  const secondBody = await second.json();
  assert.equal(
    secondBody.error,
    'Only failed or OAuth-blocked jobs can be requeued. Current status: scheduled.'
  );

  const [row] = await db
    .select()
    .from(schema.publishingJobs)
    .where(eq(schema.publishingJobs.id, failedJob.id));
  assert.equal(row.status, 'scheduled');
  assert.equal(row.scheduledAt?.toISOString(), scheduledAt);
  assert.equal(row.errorMessage, null);
  const meta = row.tagsJson as { dispatch_attempts?: number; dispatch_last_error?: string };
  assert.equal(meta.dispatch_attempts, 0);
  assert.equal(meta.dispatch_last_error, undefined);
});
