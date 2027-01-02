import test, { after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { eq } from 'drizzle-orm';
import { startPostgresTestHarness, type PostgresTestHarness } from './postgres-test-harness.ts';
import type { PlatformAdapterPublishInput } from './auto-publisher.ts';

type PublishingMeta = {
  platform_id?: string;
  video_url?: string;
  r2_object_key?: string | null;
  thumbnail_url?: string;
  subtitles_srt?: string;
  privacy_status?: string;
  idempotency_key?: string;
  post_id?: string;
  dispatch_attempts?: number;
  dispatch_claimed_at?: string;
  dispatch_last_error?: string;
  dispatch_next_retry_at?: string;
  dispatch_submission_token?: string;
  dispatch_submission_started_at?: string;
  tags?: string[];
  hashtags?: string[];
};

let harness: PostgresTestHarness;
let db: typeof import('../db/index.ts')['db'];
let createPool: typeof import('../db/index.ts')['createPool'];
let schema: typeof import('../db/schema.ts');
let autoPublisher: typeof import('./auto-publisher.ts');
let worker: typeof import('./production-worker.ts');
let cryptoStorage: typeof import('./crypto-and-storage.ts');
let viralPlanner: typeof import('./viral-planner.ts');

const TEST_UID = 'publish-flow-test-user';
const VIDEO_URL = 'https://cdn.example.com/masters/project-master.mp4';
const THUMBNAIL_URL = '/assets/images/scene_publish_flow_thumb.jpg';

before(async () => {
  harness = await startPostgresTestHarness();
  process.env.SQL_POOL_ALLOW_EXIT_ON_IDLE = 'true';
  ({ db, createPool } = await import('../db/index.ts'));
  schema = await import('../db/schema.ts');
  autoPublisher = await import('./auto-publisher.ts');
  worker = await import('./production-worker.ts');
  cryptoStorage = await import('./crypto-and-storage.ts');
  viralPlanner = await import('./viral-planner.ts');
});

beforeEach(async () => {
  await harness.reset();
  await db.insert(schema.profiles).values({
    uid: TEST_UID,
    email: 'publish-flow@example.com',
  });
  await db.insert(schema.userSettings).values({
    userUid: TEST_UID,
  });
});

after(async () => {
  await createPool()
    .end()
    .catch(() => undefined);
  await harness.stop();
});

function readMeta(tagsJson: unknown): PublishingMeta {
  return (tagsJson || {}) as PublishingMeta;
}

async function seedPublishableProject() {
  const [project] = await db
    .insert(schema.projects)
    .values({
      userUid: TEST_UID,
      title: 'Staggered Publish Flow Test',
      description: 'A short documentary about scheduling staggered platform posts.',
      creativeBriefJson: { pipelineInput: { generateLiveAssets: false } },
    })
    .returning();

  await db.insert(schema.scenes).values({
    projectId: project.id,
    sceneNumber: 1,
    title: 'Staggered publish scene',
    narrationText: 'The worker posts each platform at its scheduled time.',
    visualDescription: 'A clean studio timeline with scheduled platform cards.',
    imagePrompt: 'Studio timeline with platform cards',
    videoPrompt: 'Slow dolly across a schedule dashboard',
    durationSec: 6,
    imageUrl: '/assets/images/scene_publish_flow.jpg',
    captionCuesJson: [
      { index: 1, text: 'The worker posts each platform at its scheduled time.', startSec: 0, endSec: 3 },
    ],
  });

  await db.insert(schema.generationJobs).values({
    userUid: TEST_UID,
    projectId: project.id,
    stage: 'quality_assurance',
    status: 'completed',
  });

  await db.insert(schema.renderJobs).values({
    userUid: TEST_UID,
    projectId: project.id,
    status: 'completed',
    outputUrl: VIDEO_URL,
    r2ObjectKey: null,
  });

  return project;
}

async function insertScheduledJob(params: {
  projectId: number;
  platform: string;
  platformId?: string;
  scheduledAt: Date;
  status?: string;
  idempotencyKey: string;
  meta?: Record<string, unknown>;
}) {
  const [row] = await db
    .insert(schema.publishingJobs)
    .values({
      userUid: TEST_UID,
      projectId: params.projectId,
      platform: params.platform,
      title: 'Scheduled dispatch test',
      description: 'Stored description for scheduled dispatch.',
      privacyStatus: 'unlisted',
      scheduledAt: params.scheduledAt,
      status: params.status ?? 'scheduled',
      idempotencyKey: params.idempotencyKey,
      tagsJson: {
        ...(params.platformId ? { platform_id: params.platformId } : {}),
        video_url: VIDEO_URL,
        thumbnail_url: THUMBNAIL_URL,
        subtitles_srt: '1\n00:00:00,000 --> 00:00:03,000\nScheduled caption.\n',
        ai_label_applied: true,
        tags: ['scheduled-test'],
        hashtags: ['#ScheduledTest'],
        ...params.meta,
      },
    })
    .returning();
  return row;
}

test('staggered platforms schedule and the worker dispatches them with the stored video payload', async () => {
  const originalYoutube = autoPublisher.PLATFORM_ADAPTER_REGISTRY.youtube;
  const originalTiktok = autoPublisher.PLATFORM_ADAPTER_REGISTRY.tiktok;
  const originalFarcaster = autoPublisher.PLATFORM_ADAPTER_REGISTRY.farcaster;

  const youtubeCalls: PlatformAdapterPublishInput[] = [];
  const tiktokCalls: PlatformAdapterPublishInput[] = [];
  const farcasterCalls: PlatformAdapterPublishInput[] = [];

  autoPublisher.PLATFORM_ADAPTER_REGISTRY.youtube = {
    platform: 'youtube',
    async publish(input) {
      youtubeCalls.push(input);
      return {
        post_id: 'yt-immediate',
        url: 'https://www.youtube.com/watch?v=yt-immediate',
        status: 'published',
        ai_label_applied: input.ai_disclosure,
      };
    },
  };
  autoPublisher.PLATFORM_ADAPTER_REGISTRY.tiktok = {
    platform: 'tiktok',
    async publish(input) {
      tiktokCalls.push(input);
      return {
        post_id: 'tt-1',
        url: 'https://www.tiktok.com/@storyframe/video/1',
        status: 'published',
        ai_label_applied: input.ai_disclosure,
      };
    },
  };
  autoPublisher.PLATFORM_ADAPTER_REGISTRY.farcaster = {
    platform: 'farcaster',
    async publish(input) {
      farcasterCalls.push(input);
      return {
        post_id: 'abc1234567890',
        url: 'https://warpcast.com/storyframe/abc1234567',
        status: 'published',
        ai_label_applied: input.ai_disclosure,
      };
    },
  };

  try {
    const project = await seedPublishableProject();
    const plan = viralPlanner.buildDeterministicViralPlan({
      title: project.title,
      prompt: project.description,
      formatType: 'short_form',
      targetDurationSec: 60,
      aspectRatio: '9:16',
      visualStyle: 'Cinematic Documentary',
      targetPlatform: 'YouTube Shorts',
      seedIndex: 7,
    });

    const { job, dbRecordsCreated } = await autoPublisher.executeAutoPublishPipeline({
      projectId: project.id,
      userUid: TEST_UID,
      videoUrl: VIDEO_URL,
      thumbnailUrl: THUMBNAIL_URL,
      plan,
      platforms: ['youtube', 'tiktok', 'farcaster'],
      skipLiveApis: true,
      privacyStatus: 'unlisted',
    });

    assert.equal(dbRecordsCreated, 3);
    assert.equal(job.status, 'done');
    assert.equal(job.results[0].status, 'published');
    assert.equal(job.results[1].status, 'scheduled_staggered');
    assert.equal(job.results[2].status, 'scheduled_staggered');

    assert.equal(youtubeCalls.length, 1);
    assert.equal(youtubeCalls[0].video_url, VIDEO_URL);
    assert.equal(tiktokCalls.length, 0);
    assert.equal(farcasterCalls.length, 0);

    const rows = await db
      .select()
      .from(schema.publishingJobs)
      .where(eq(schema.publishingJobs.userUid, TEST_UID));
    assert.equal(rows.length, 3);

    const scheduledRows = rows.filter((row) => row.status === 'scheduled');
    assert.equal(scheduledRows.length, 2);
    const now = Date.now();
    for (const row of scheduledRows) {
      assert.ok(row.scheduledAt && row.scheduledAt.getTime() > now);
      assert.equal(row.publishedUrl, null);
      const meta = readMeta(row.tagsJson);
      assert.equal(meta.video_url, VIDEO_URL);
      assert.equal(meta.thumbnail_url, THUMBNAIL_URL);
      assert.equal(meta.privacy_status, 'unlisted');
      assert.equal(meta.r2_object_key, null);
      assert.ok(meta.subtitles_srt && meta.subtitles_srt.includes('-->'));
      assert.ok(meta.idempotency_key && row.idempotencyKey === meta.idempotency_key);
    }

    // Make the two staggered rows due and let the real background worker dispatch them.
    await db
      .update(schema.publishingJobs)
      .set({ scheduledAt: new Date(Date.now() - 60_000) })
      .where(eq(schema.publishingJobs.status, 'scheduled'));

    const logs: string[] = [];
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10_000);
    try {
      await worker.runProductionWorker({
        pollIntervalMs: 25,
        signal: controller.signal,
        onLog: (event) => {
          logs.push(event.message);
          if (
            event.message.startsWith('Scheduled publishing:') ||
            event.message.startsWith('Worker iteration failed:')
          ) {
            controller.abort();
          }
        },
      });
    } finally {
      clearTimeout(timeout);
    }

    assert.ok(
      logs.some((message) => message.includes('Scheduled publishing: 2 published')),
      `Expected worker dispatch log, got: ${logs.join(' | ')}`
    );
    assert.equal(youtubeCalls.length, 1);
    assert.equal(tiktokCalls.length, 1);
    assert.equal(farcasterCalls.length, 1);

    const tiktokRow = rows.find((row) => readMeta(row.tagsJson).platform_id === 'tiktok');
    const farcasterRow = rows.find((row) => readMeta(row.tagsJson).platform_id === 'farcaster');
    assert.ok(tiktokRow);
    assert.ok(farcasterRow);
    const tiktokMeta = readMeta(tiktokRow.tagsJson);
    const farcasterMeta = readMeta(farcasterRow.tagsJson);

    assert.equal(tiktokCalls[0].video_url, VIDEO_URL);
    assert.equal(tiktokCalls[0].r2_object_key, null);
    assert.equal(tiktokCalls[0].thumbnail_url, THUMBNAIL_URL);
    assert.equal(tiktokCalls[0].title, tiktokRow.title);
    assert.equal(tiktokCalls[0].description, tiktokRow.description);
    assert.equal(tiktokCalls[0].subtitles_srt, tiktokMeta.subtitles_srt);
    assert.equal(tiktokCalls[0].privacy_status, 'unlisted');
    assert.equal(tiktokCalls[0].idempotency_key, tiktokRow.idempotencyKey);
    assert.equal(tiktokCalls[0].ai_disclosure, true);
    assert.deepEqual(tiktokCalls[0].tags, tiktokMeta.tags);
    assert.deepEqual(tiktokCalls[0].hashtags, tiktokMeta.hashtags);

    assert.equal(farcasterCalls[0].video_url, VIDEO_URL);
    assert.equal(farcasterCalls[0].r2_object_key, null);
    assert.equal(farcasterCalls[0].thumbnail_url, THUMBNAIL_URL);
    assert.equal(farcasterCalls[0].title, farcasterRow.title);
    assert.equal(farcasterCalls[0].description, farcasterRow.description);
    assert.equal(farcasterCalls[0].subtitles_srt, farcasterMeta.subtitles_srt);
    assert.equal(farcasterCalls[0].privacy_status, 'unlisted');
    assert.equal(farcasterCalls[0].idempotency_key, farcasterRow.idempotencyKey);
    assert.equal(farcasterCalls[0].ai_disclosure, true);

    const dispatchedRows = await db
      .select()
      .from(schema.publishingJobs)
      .where(eq(schema.publishingJobs.userUid, TEST_UID));
    const tiktokAfter = dispatchedRows.find((row) => row.id === tiktokRow.id);
    const farcasterAfter = dispatchedRows.find((row) => row.id === farcasterRow.id);
    assert.ok(tiktokAfter);
    assert.ok(farcasterAfter);
    assert.equal(tiktokAfter.status, 'published');
    assert.equal(tiktokAfter.publishedUrl, 'https://www.tiktok.com/@storyframe/video/1');
    assert.equal(tiktokAfter.errorMessage, null);
    assert.equal(readMeta(tiktokAfter.tagsJson).post_id, 'tt-1');
    assert.equal(readMeta(tiktokAfter.tagsJson).dispatch_attempts, 1);
    assert.equal(farcasterAfter.status, 'published');
    assert.equal(farcasterAfter.publishedUrl, 'https://warpcast.com/storyframe/abc1234567');
    assert.equal(farcasterAfter.errorMessage, null);
    assert.equal(readMeta(farcasterAfter.tagsJson).post_id, 'abc1234567890');
  } finally {
    autoPublisher.PLATFORM_ADAPTER_REGISTRY.youtube = originalYoutube;
    autoPublisher.PLATFORM_ADAPTER_REGISTRY.tiktok = originalTiktok;
    autoPublisher.PLATFORM_ADAPTER_REGISTRY.farcaster = originalFarcaster;
  }
});

test('YouTube resumable upload URLs must use the official HTTPS Google endpoint', () => {
  assert.equal(
    autoPublisher.isTrustedYouTubeUploadUrl(
      'https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&upload_id=abc'
    ),
    true
  );
  assert.equal(autoPublisher.isTrustedYouTubeUploadUrl('https://upload.example.com/session/abc'), false);
  assert.equal(autoPublisher.isTrustedYouTubeUploadUrl('http://www.googleapis.com/upload/youtube/v3/videos'), false);
  assert.equal(
    autoPublisher.isTrustedYouTubeUploadUrl('https://www.googleapis.com.evil.example/upload/youtube/v3/videos'),
    false
  );
  assert.equal(
    autoPublisher.isTrustedYouTubeUploadUrl('https://user@www.googleapis.com/upload/youtube/v3/videos'),
    false
  );
  assert.equal(autoPublisher.isTrustedYouTubeUploadUrl('https://www.googleapis.com/other/path'), false);
});

test('expired YouTube token refresh persists the new token before direct upload', async () => {
  const restoreEnv = configureTestGoogleOAuth();

  const expiredToken = {
    access_token: 'expired-access-token',
    refresh_token: 'refresh-token-123',
    expires_in: 3600,
    expiresAt: Date.now() - 60_000,
    scope: 'https://www.googleapis.com/auth/youtube.upload',
    connectedAt: new Date(Date.now() - 7_200_000).toISOString(),
  };
  await db
    .update(schema.userSettings)
    .set({
      encryptedYoutubeToken: cryptoStorage.encryptOAuthToken(JSON.stringify(expiredToken)),
    })
    .where(eq(schema.userSettings.userUid, TEST_UID));

  const fetchCalls: Array<{ url: string; init?: RequestInit }> = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input, init) => {
    const url =
      typeof input === 'string'
        ? input
        : input instanceof URL
        ? input.toString()
        : input.url;
    fetchCalls.push({ url, init });

    if (url === 'https://oauth2.googleapis.com/token') {
      return new Response(
        JSON.stringify({ access_token: 'fresh-access-token', expires_in: 3600 }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }
    if (url === VIDEO_URL) {
      return new Response(new Uint8Array(2048), {
        status: 200,
        headers: { 'content-type': 'video/mp4' },
      });
    }
    if (url.startsWith('https://www.googleapis.com/upload/youtube/v3/videos') && !url.includes('upload_id=')) {
      return new Response(null, {
        status: 200,
        headers: { location: 'https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&upload_id=abc' },
      });
    }
    if (url === 'https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&upload_id=abc') {
      return new Response(JSON.stringify({ id: 'yt-video-123' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    throw new Error(`Unexpected fetch URL in test: ${url}`);
  }) as typeof fetch;

  try {
    const result = await autoPublisher.youtubeAdapter.publish({
      user_uid: TEST_UID,
      project_id: 1,
      video_url: VIDEO_URL,
      thumbnail_url: '',
      title: 'YouTube refresh test',
      description: 'Verify refreshed access tokens are persisted.',
      tags: ['refresh-test'],
      hashtags: ['#RefreshTest'],
      subtitles_srt: '',
      ai_disclosure: true,
      idempotency_key: 'yt-refresh-test',
      scheduled_delay_min: 0,
      privacy_status: 'unlisted',
    });

    assert.equal(result.status, 'published');
    assert.equal(result.post_id, 'yt-video-123');
    assert.equal(result.url, 'https://www.youtube.com/watch?v=yt-video-123');

    const refreshCall = fetchCalls.find((call) => call.url === 'https://oauth2.googleapis.com/token');
    assert.ok(refreshCall, 'Expected a token refresh request');
    assert.equal(refreshCall.init?.method, 'POST');
    const refreshBody = refreshCall.init?.body as URLSearchParams;
    assert.equal(refreshBody.get('grant_type'), 'refresh_token');
    assert.equal(refreshBody.get('refresh_token'), 'refresh-token-123');
    assert.equal(refreshBody.get('client_id'), 'test-google-client-id');
    assert.equal(refreshBody.get('client_secret'), 'test-google-client-secret');

    const uploadInit = fetchCalls.find((call) =>
      call.url.startsWith('https://www.googleapis.com/upload/youtube/v3/videos')
    );
    assert.ok(uploadInit, 'Expected a YouTube upload init request');
    const uploadHeaders = uploadInit.init?.headers as Record<string, string>;
    assert.equal(uploadHeaders.Authorization, 'Bearer fresh-access-token');
    const uploadMedia = fetchCalls.find((call) => call.url.includes('upload_id=abc'));
    assert.ok(uploadMedia, 'Expected the resumable media upload request');
    const mediaHeaders = uploadMedia.init?.headers as Record<string, string>;
    assert.equal(mediaHeaders.Authorization, 'Bearer fresh-access-token');
    assert.ok(Buffer.isBuffer(uploadMedia.init?.body), 'Upload should reuse the existing video buffer without copying');
    const uploadBody = JSON.parse(String(uploadInit.init?.body)) as {
      status?: { privacyStatus?: string; containsSyntheticMedia?: boolean };
    };
    assert.equal(uploadBody.status?.privacyStatus, 'unlisted');
    assert.equal(uploadBody.status?.containsSyntheticMedia, true);

    const [settings] = await db
      .select()
      .from(schema.userSettings)
      .where(eq(schema.userSettings.userUid, TEST_UID));
    assert.ok(settings.encryptedYoutubeToken);
    const persisted = JSON.parse(
      cryptoStorage.decryptOAuthToken(settings.encryptedYoutubeToken)
    ) as {
      access_token?: string;
      refresh_token?: string;
      expiresAt?: number;
      scope?: string;
    };
    assert.equal(persisted.access_token, 'fresh-access-token');
    assert.equal(persisted.refresh_token, 'refresh-token-123');
    assert.equal(persisted.scope, expiredToken.scope);
    assert.ok(typeof persisted.expiresAt === 'number' && persisted.expiresAt > Date.now());
  } finally {
    globalThis.fetch = originalFetch;
    restoreEnv();
  }
});

const YOUTUBE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const YOUTUBE_UPLOAD_URL = 'https://www.googleapis.com/upload/youtube/v3/videos';

function configureTestGoogleOAuth() {
  const previousClientId = process.env.GOOGLE_OAUTH_CLIENT_ID;
  const previousClientSecret = process.env.GOOGLE_OAUTH_CLIENT_SECRET;
  process.env.GOOGLE_OAUTH_CLIENT_ID = 'test-google-client-id';
  process.env.GOOGLE_OAUTH_CLIENT_SECRET = 'test-google-client-secret';
  return () => {
    if (previousClientId === undefined) delete process.env.GOOGLE_OAUTH_CLIENT_ID;
    else process.env.GOOGLE_OAUTH_CLIENT_ID = previousClientId;
    if (previousClientSecret === undefined) delete process.env.GOOGLE_OAUTH_CLIENT_SECRET;
    else process.env.GOOGLE_OAUTH_CLIENT_SECRET = previousClientSecret;
  };
}

async function dispatchYouTubeJobWithRefreshFailure(params: {
  refreshToken: string;
  idempotencyKey: string;
  refreshResponse: () => Response;
  expiresAt?: number;
  uploadInitStatus?: number;
}) {
  const restoreEnv = configureTestGoogleOAuth();
  const originalFetch = globalThis.fetch;

  try {
    await db
      .update(schema.userSettings)
      .set({
        encryptedYoutubeToken: cryptoStorage.encryptOAuthToken(
          JSON.stringify({
            access_token: 'stored-access-token',
            refresh_token: params.refreshToken,
            expiresAt: params.expiresAt ?? Date.now() - 60_000,
          })
        ),
      })
      .where(eq(schema.userSettings.userUid, TEST_UID));

    const project = await seedPublishableProject();
    await insertScheduledJob({
      projectId: project.id,
      platform: 'YouTube',
      platformId: 'youtube',
      scheduledAt: new Date(Date.now() - 60_000),
      idempotencyKey: params.idempotencyKey,
    });

    const fetchUrls: string[] = [];
    globalThis.fetch = (async (input) => {
      const url =
        typeof input === 'string'
          ? input
          : input instanceof URL
          ? input.toString()
          : input.url;
      fetchUrls.push(url);

      if (url === YOUTUBE_TOKEN_URL) return params.refreshResponse();
      if (url === VIDEO_URL) {
        return new Response(new Uint8Array(2048), {
          status: 200,
          headers: { 'content-type': 'video/mp4' },
        });
      }
      if (url.startsWith(YOUTUBE_UPLOAD_URL)) {
        return new Response(JSON.stringify({ error: { message: 'invalid credentials' } }), {
          status: params.uploadInitStatus ?? 401,
          headers: { 'content-type': 'application/json' },
        });
      }
      throw new Error(`Unexpected fetch URL in test: ${url}`);
    }) as typeof fetch;

    const summary = await autoPublisher.dispatchDueScheduledPublishingJobs(TEST_UID);
    const [row] = await db
      .select()
      .from(schema.publishingJobs)
      .where(eq(schema.publishingJobs.idempotencyKey, params.idempotencyKey));
    return { summary, row, fetchUrls };
  } finally {
    globalThis.fetch = originalFetch;
    restoreEnv();
  }
}

function temporaryTokenRefreshFailure(): Response {
  return new Response(JSON.stringify({ error: 'temporarily_unavailable' }), {
    status: 503,
    headers: { 'content-type': 'application/json' },
  });
}

function revokedTokenRefreshFailure(): Response {
  return new Response(JSON.stringify({ error: 'invalid_grant' }), {
    status: 400,
    headers: { 'content-type': 'application/json' },
  });
}

function assertBlockedOAuthUntilReconnect(
  result: Pick<Awaited<ReturnType<typeof dispatchYouTubeJobWithRefreshFailure>>, 'summary' | 'row'>
) {
  const { summary, row } = result;
  assert.equal(summary.failedCount, 1);
  assert.equal(summary.retriedCount, 0);
  assert.equal(summary.dispatchedCount, 0);
  assert.equal(row.status, 'blocked_oauth');
  assert.equal(row.scheduledAt, null);
  assert.match(row.errorMessage || '', /Reconnect your YouTube channel/);
  const meta = readMeta(row.tagsJson);
  assert.equal(meta.dispatch_attempts, 1);
  assert.match(meta.dispatch_last_error || '', /Reconnect your YouTube channel/);
}

test('expired YouTube token refresh failure retries instead of blocking OAuth', async () => {
  const { summary, row, fetchUrls } = await dispatchYouTubeJobWithRefreshFailure({
    refreshToken: 'refresh-token-123',
    idempotencyKey: 'yt-refresh-failure',
    refreshResponse: temporaryTokenRefreshFailure,
  });

  assert.equal(summary.retriedCount, 1);
  assert.equal(summary.failedCount, 0);
  assert.equal(summary.dispatchedCount, 0);
  assert.ok(fetchUrls.includes(YOUTUBE_TOKEN_URL));
  assert.ok(!fetchUrls.some((url) => url.startsWith(YOUTUBE_UPLOAD_URL)));
  assert.equal(row.status, 'scheduled');
  assert.ok(row.scheduledAt && row.scheduledAt.getTime() > Date.now());
  assert.match(row.errorMessage || '', /Attempt 1\/4 failed/);
  assert.match(row.errorMessage || '', /YouTube OAuth token refresh failed/);
  const meta = readMeta(row.tagsJson);
  assert.equal(meta.dispatch_attempts, 1);
  assert.match(meta.dispatch_last_error || '', /YouTube OAuth token refresh failed/);
});

for (const uploadStatus of [401, 403]) {
  test(`YouTube upload ${uploadStatus} with temporary token refresh failure retries instead of blocking OAuth`, async () => {
    const { summary, row, fetchUrls } = await dispatchYouTubeJobWithRefreshFailure({
      refreshToken: 'refresh-token-123',
      idempotencyKey: `yt-upload-${uploadStatus}-refresh-failure`,
      expiresAt: Date.now() + 3_600_000,
      uploadInitStatus: uploadStatus,
      refreshResponse: temporaryTokenRefreshFailure,
    });

    assert.equal(summary.retriedCount, 1);
    assert.equal(summary.failedCount, 0);
    assert.equal(summary.dispatchedCount, 0);
    assert.ok(fetchUrls.some((url) => url.startsWith(YOUTUBE_UPLOAD_URL)));
    assert.ok(fetchUrls.includes(YOUTUBE_TOKEN_URL));
    assert.equal(row.status, 'scheduled');
    assert.ok(row.scheduledAt && row.scheduledAt.getTime() > Date.now());
    assert.match(row.errorMessage || '', /Attempt 1\/4 failed/);
    assert.match(row.errorMessage || '', /YouTube OAuth token refresh failed/);
    const meta = readMeta(row.tagsJson);
    assert.equal(meta.dispatch_attempts, 1);
    assert.match(meta.dispatch_last_error || '', /YouTube OAuth token refresh failed/);
  });

  test(`YouTube upload ${uploadStatus} with invalid_grant token refresh blocks OAuth until reconnect`, async () => {
    const { summary, row, fetchUrls } = await dispatchYouTubeJobWithRefreshFailure({
      refreshToken: 'revoked-refresh-token',
      idempotencyKey: `yt-upload-${uploadStatus}-invalid-grant`,
      expiresAt: Date.now() + 3_600_000,
      uploadInitStatus: uploadStatus,
      refreshResponse: revokedTokenRefreshFailure,
    });

    assertBlockedOAuthUntilReconnect({ summary, row });
    assert.equal(fetchUrls.filter((url) => url.startsWith(YOUTUBE_UPLOAD_URL)).length, 1);
    assert.equal(fetchUrls.filter((url) => url === YOUTUBE_TOKEN_URL).length, 1);
  });
}

test('revoked YouTube refresh token (invalid_grant) blocks OAuth until reconnect', async () => {
  const { summary, row, fetchUrls } = await dispatchYouTubeJobWithRefreshFailure({
    refreshToken: 'revoked-refresh-token',
    idempotencyKey: 'yt-refresh-invalid-grant',
    refreshResponse: revokedTokenRefreshFailure,
  });

  assertBlockedOAuthUntilReconnect({ summary, row });
  assert.equal(fetchUrls.filter((url) => url === YOUTUBE_TOKEN_URL).length, 1);
  assert.ok(!fetchUrls.some((url) => url.startsWith(YOUTUBE_UPLOAD_URL)));
});

test('direct YouTube blocked token and failed upload do not fall through to Composio', async () => {
  const restoreGoogleOAuth = configureTestGoogleOAuth();
  const originalComposioKey = process.env.COMPOSIO_API_KEY;
  const originalFetch = globalThis.fetch;
  process.env.COMPOSIO_API_KEY = 'test-composio-key';
  let composioCalls = 0;

  const publishInput = (overrides: Partial<PlatformAdapterPublishInput> = {}): PlatformAdapterPublishInput => ({
    user_uid: TEST_UID,
    project_id: 1,
    video_url: VIDEO_URL,
    thumbnail_url: '',
    title: 'YouTube direct failure test',
    description: 'Direct failures must keep their reconnect message.',
    tags: [],
    hashtags: [],
    subtitles_srt: '',
    ai_disclosure: true,
    idempotency_key: 'yt-direct-failure-no-composio',
    scheduled_delay_min: 0,
    privacy_status: 'unlisted',
    ...overrides,
  });

  try {
    globalThis.fetch = (async (input) => {
      const url =
        typeof input === 'string'
          ? input
          : input instanceof URL
          ? input.toString()
          : input.url;
      if (url.includes('composio')) {
        composioCalls += 1;
        return new Response(JSON.stringify({ error: 'Composio should not be called' }), {
          status: 500,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (url === YOUTUBE_TOKEN_URL) return revokedTokenRefreshFailure();
      return new Response('', { status: 404 });
    }) as typeof fetch;

    await db
      .update(schema.userSettings)
      .set({
        encryptedYoutubeToken: cryptoStorage.encryptOAuthToken(
          JSON.stringify({
            access_token: 'stored-access-token',
            refresh_token: 'revoked-refresh-token',
            expiresAt: Date.now() - 60_000,
          })
        ),
      })
      .where(eq(schema.userSettings.userUid, TEST_UID));

    const blocked = await autoPublisher.youtubeAdapter.publish(publishInput());
    assert.equal(blocked.status, 'blocked_oauth');
    assert.match(blocked.error || '', /Reconnect your YouTube channel/);
    assert.equal(composioCalls, 0);

    await db
      .update(schema.userSettings)
      .set({
        encryptedYoutubeToken: cryptoStorage.encryptOAuthToken(
          JSON.stringify({
            access_token: 'stored-access-token',
            refresh_token: 'refresh-token-123',
            expiresAt: Date.now() + 3_600_000,
          })
        ),
      })
      .where(eq(schema.userSettings.userUid, TEST_UID));

    const failed = await autoPublisher.youtubeAdapter.publish(
      publishInput({ idempotency_key: 'yt-direct-failed-upload-no-composio' })
    );
    assert.equal(failed.status, 'failed');
    assert.match(failed.error || '', /Compile a Master MP4 render first/);
    assert.equal(composioCalls, 0);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalComposioKey === undefined) delete process.env.COMPOSIO_API_KEY;
    else process.env.COMPOSIO_API_KEY = originalComposioKey;
    restoreGoogleOAuth();
  }
});

test('YouTube upload 401 refreshes the token and completes upload on retry', async () => {
  const restoreEnv = configureTestGoogleOAuth();

  await db
    .update(schema.userSettings)
    .set({
      encryptedYoutubeToken: cryptoStorage.encryptOAuthToken(
        JSON.stringify({
          access_token: 'stored-access-token',
          refresh_token: 'refresh-token-123',
          expiresAt: Date.now() + 3_600_000,
        })
      ),
    })
    .where(eq(schema.userSettings.userUid, TEST_UID));

  let refreshCalls = 0;
  let uploadPutCalls = 0;
  const uploadAuthHeaders: string[] = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input, init) => {
    const url =
      typeof input === 'string'
        ? input
        : input instanceof URL
        ? input.toString()
        : input.url;

    if (url === YOUTUBE_TOKEN_URL) {
      refreshCalls++;
      return new Response(
        JSON.stringify({ access_token: 'fresh-access-token', expires_in: 3600 }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }
    if (url === VIDEO_URL) {
      return new Response(new Uint8Array(2048), {
        status: 200,
        headers: { 'content-type': 'video/mp4' },
      });
    }
    if (url.startsWith(YOUTUBE_UPLOAD_URL) && init?.method === 'POST') {
      const headers = init?.headers as Record<string, string>;
      uploadAuthHeaders.push(headers?.Authorization || '');
      if (uploadAuthHeaders.length === 1) {
        return new Response(JSON.stringify({ error: { message: 'invalid credentials' } }), {
          status: 401,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response(null, {
        status: 200,
        headers: { location: 'https://www.googleapis.com/upload/youtube/v3/videos' },
      });
    }
    if (url === 'https://www.googleapis.com/upload/youtube/v3/videos' && init?.method === 'PUT') {
      uploadPutCalls++;
      return new Response(JSON.stringify({ id: 'yt-upload-retry-123' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    throw new Error(`Unexpected fetch URL in test: ${url}`);
  }) as typeof fetch;

  try {
    const result = await autoPublisher.youtubeAdapter.publish({
      user_uid: TEST_UID,
      project_id: 1,
      video_url: VIDEO_URL,
      thumbnail_url: '',
      title: 'YouTube retry after 401',
      description: 'Verify a refreshed token completes the retried upload.',
      tags: ['retry-test'],
      hashtags: ['#RetryTest'],
      subtitles_srt: '',
      ai_disclosure: true,
      idempotency_key: 'yt-upload-401-retry',
      scheduled_delay_min: 0,
      privacy_status: 'unlisted',
    });

    assert.equal(result.status, 'published');
    assert.equal(result.post_id, 'yt-upload-retry-123');
    assert.equal(result.url, 'https://www.youtube.com/watch?v=yt-upload-retry-123');
    assert.equal(refreshCalls, 1);
    assert.deepEqual(uploadAuthHeaders, [
      'Bearer stored-access-token',
      'Bearer fresh-access-token',
    ]);
    assert.equal(uploadPutCalls, 1);
  } finally {
    globalThis.fetch = originalFetch;
    restoreEnv();
  }
});

test('end-to-end YouTube publish fails, is requeued, and publishes through the scheduled dispatcher', async () => {
  const project = await seedPublishableProject();
  const { generateViralMetadataPackage } = await import('./provider-registry.ts');
  const plan = viralPlanner.buildDeterministicViralPlan({
    title: project.title,
    prompt: project.description,
    formatType: 'short_form',
    targetDurationSec: 60,
    aspectRatio: '9:16',
    visualStyle: 'Cinematic Documentary',
    targetPlatform: 'YouTube Shorts',
    seedIndex: 9,
  });
  const generatedMetadata = await generateViralMetadataPackage({
    plan,
    platforms: ['youtube'],
    subtitlesEnabled: true,
    skipLiveApis: true,
  });

  await db
    .update(schema.userSettings)
    .set({
      encryptedYoutubeToken: cryptoStorage.encryptOAuthToken(
        JSON.stringify({
          access_token: 'yt-e2e-access-token',
          expiresAt: Date.now() + 3_600_000,
        })
      ),
    })
    .where(eq(schema.userSettings.userUid, TEST_UID));

  let uploadHealthy = false;
  let uploadInitCalls = 0;
  let uploadPutCalls = 0;
  const fetchCalls: Array<{ url: string; init?: RequestInit }> = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input, init) => {
    const url =
      typeof input === 'string'
        ? input
        : input instanceof URL
        ? input.toString()
        : input.url;
    fetchCalls.push({ url, init });

    if (url === VIDEO_URL) {
      return new Response(new Uint8Array(4096), {
        status: 200,
        headers: { 'content-type': 'video/mp4' },
      });
    }
    if (url.startsWith('https://www.googleapis.com/upload/youtube/v3/videos') && init?.method === 'POST') {
      uploadInitCalls++;
      if (!uploadHealthy) {
        return new Response(JSON.stringify({ error: { message: 'temporary youtube outage' } }), {
          status: 503,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response(null, {
        status: 200,
        headers: { location: 'https://www.googleapis.com/upload/youtube/v3/videos' },
      });
    }
    if (url === 'https://www.googleapis.com/upload/youtube/v3/videos' && init?.method === 'PUT') {
      uploadPutCalls++;
      return new Response(JSON.stringify({ id: 'yt-e2e-video-123' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (url.startsWith('https://www.googleapis.com/upload/youtube/v3/captions')) {
      return new Response('{}', {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    throw new Error(`Unexpected fetch URL in YouTube publish test: ${url}`);
  }) as typeof fetch;

  try {
    const first = await autoPublisher.executeAutoPublishPipeline({
      projectId: project.id,
      userUid: TEST_UID,
      videoUrl: VIDEO_URL,
      thumbnailUrl: '',
      plan,
      platforms: ['youtube'],
      existingMetadata: generatedMetadata.metadata,
      skipLiveApis: false,
      privacyStatus: 'unlisted',
    });

    assert.equal(first.job.status, 'failed');
    assert.equal(uploadInitCalls, 1);

    const [failedRow] = await db
      .select()
      .from(schema.publishingJobs)
      .where(eq(schema.publishingJobs.projectId, project.id));
    assert.ok(failedRow);
    assert.equal(failedRow.platform, 'YouTube');
    assert.equal(failedRow.status, 'failed');
    assert.match(failedRow.errorMessage || '', /temporary youtube outage/);

    const requeued = await autoPublisher.requeueScheduledPublishingJob({
      jobId: failedRow.id,
      userUid: TEST_UID,
    });
    assert.equal(requeued.status, 'requeued');
    if (requeued.status === 'requeued') {
      assert.equal(requeued.job.status, 'scheduled');
      assert.equal(requeued.job.errorMessage, null);
    }

    uploadHealthy = true;
    const dispatch = await autoPublisher.dispatchDueScheduledPublishingJobs(TEST_UID);
    assert.equal(dispatch.dispatchedCount, 1);
    assert.equal(dispatch.failedCount, 0);
    assert.equal(uploadInitCalls, 2);
    assert.equal(uploadPutCalls, 1);

    const [publishedRow] = await db
      .select()
      .from(schema.publishingJobs)
      .where(eq(schema.publishingJobs.id, failedRow.id));
    assert.equal(publishedRow.status, 'published');
    assert.equal(publishedRow.publishedUrl, 'https://www.youtube.com/watch?v=yt-e2e-video-123');
    assert.equal(publishedRow.errorMessage, null);
    const publishedMeta = readMeta(publishedRow.tagsJson);
    assert.equal(publishedMeta.post_id, 'yt-e2e-video-123');

    const successfulUploadInit = fetchCalls
      .filter((call) => call.url.startsWith('https://www.googleapis.com/upload/youtube/v3/videos') && call.init?.method === 'POST')
      .at(-1);
    assert.ok(successfulUploadInit);
    const uploadHeaders = successfulUploadInit.init?.headers as Record<string, string>;
    assert.equal(uploadHeaders.Authorization, 'Bearer yt-e2e-access-token');
    const uploadBody = JSON.parse(String(successfulUploadInit.init?.body)) as {
      status?: { privacyStatus?: string; containsSyntheticMedia?: boolean };
    };
    assert.equal(uploadBody.status?.privacyStatus, 'unlisted');
    assert.equal(uploadBody.status?.containsSyntheticMedia, true);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('failed scheduled post retries with backoff and publishes on the next attempt', async () => {
  const project = await seedPublishableProject();
  const originalTiktok = autoPublisher.PLATFORM_ADAPTER_REGISTRY.tiktok;
  const calls: PlatformAdapterPublishInput[] = [];
  autoPublisher.PLATFORM_ADAPTER_REGISTRY.tiktok = {
    platform: 'tiktok',
    async publish(input) {
      calls.push(input);
      if (calls.length === 1) {
        return {
          post_id: '',
          url: '',
          status: 'failed',
          ai_label_applied: true,
          error: 'temporary platform outage',
        };
      }
      return {
        post_id: 'tt-retry-1',
        url: 'https://www.tiktok.com/@storyframe/video/2',
        status: 'published',
        ai_label_applied: true,
      };
    },
  };

  try {
    const job = await insertScheduledJob({
      projectId: project.id,
      platform: 'TikTok',
      platformId: 'tiktok',
      scheduledAt: new Date(Date.now() - 60_000),
      idempotencyKey: 'sf_idem_backoff_test',
    });

    const beforeFirstDispatch = Date.now();
    const first = await autoPublisher.dispatchDueScheduledPublishingJobs(TEST_UID);
    assert.equal(first.checkedCount, 1);
    assert.equal(first.dispatchedCount, 0);
    assert.equal(first.retriedCount, 1);
    assert.equal(first.failedCount, 0);
    assert.equal(calls.length, 1);

    const [afterFailure] = await db
      .select()
      .from(schema.publishingJobs)
      .where(eq(schema.publishingJobs.id, job.id));
    assert.equal(afterFailure.status, 'scheduled');
    assert.ok(afterFailure.scheduledAt);
    const retryDelayMs = afterFailure.scheduledAt.getTime() - beforeFirstDispatch;
    assert.ok(
      retryDelayMs >= 59_000 && retryDelayMs <= 61_000,
      `Expected a 1 minute backoff, got ${retryDelayMs}ms`
    );
    assert.match(
      afterFailure.errorMessage || '',
      /Attempt 1\/4 failed\. Retry in 1 minute\(s\): temporary platform outage/
    );
    const failedMeta = readMeta(afterFailure.tagsJson);
    assert.equal(failedMeta.dispatch_attempts, 1);
    assert.equal(failedMeta.dispatch_last_error, 'temporary platform outage');
    assert.ok(failedMeta.dispatch_next_retry_at);
    assert.equal(failedMeta.dispatch_claimed_at, undefined);

    await db
      .update(schema.publishingJobs)
      .set({ scheduledAt: new Date(Date.now() - 60_000) })
      .where(eq(schema.publishingJobs.id, job.id));

    const second = await autoPublisher.dispatchDueScheduledPublishingJobs(TEST_UID);
    assert.equal(second.checkedCount, 1);
    assert.equal(second.dispatchedCount, 1);
    assert.equal(second.retriedCount, 0);
    assert.equal(second.failedCount, 0);
    assert.equal(calls.length, 2);
    assert.equal(calls[1].video_url, VIDEO_URL);
    assert.equal(calls[1].thumbnail_url, THUMBNAIL_URL);
    assert.equal(calls[1].idempotency_key, 'sf_idem_backoff_test');
    assert.equal(calls[1].privacy_status, 'unlisted');

    const [afterSuccess] = await db
      .select()
      .from(schema.publishingJobs)
      .where(eq(schema.publishingJobs.id, job.id));
    assert.equal(afterSuccess.status, 'published');
    assert.equal(afterSuccess.publishedUrl, 'https://www.tiktok.com/@storyframe/video/2');
    assert.equal(afterSuccess.errorMessage, null);
    const successMeta = readMeta(afterSuccess.tagsJson);
    assert.equal(successMeta.dispatch_attempts, 2);
    assert.equal(successMeta.post_id, 'tt-retry-1');
    assert.equal(successMeta.dispatch_claimed_at, undefined);
    assert.equal(successMeta.dispatch_last_error, undefined);
  } finally {
    autoPublisher.PLATFORM_ADAPTER_REGISTRY.tiktok = originalTiktok;
  }
});

test('unsupported scheduled platform fails instead of looping', async () => {
  const project = await seedPublishableProject();
  const job = await insertScheduledJob({
    projectId: project.id,
    platform: 'Myspace',
    scheduledAt: new Date(Date.now() - 60_000),
    idempotencyKey: 'sf_idem_unsupported_test',
  });

  const first = await autoPublisher.dispatchDueScheduledPublishingJobs(TEST_UID);
  assert.equal(first.checkedCount, 1);
  assert.equal(first.dispatchedCount, 0);
  assert.equal(first.retriedCount, 0);
  assert.equal(first.failedCount, 1);

  const [failedRow] = await db
    .select()
    .from(schema.publishingJobs)
    .where(eq(schema.publishingJobs.id, job.id));
  assert.equal(failedRow.status, 'failed');
  assert.equal(failedRow.scheduledAt, null);
  assert.match(failedRow.errorMessage || '', /unsupported platform "Myspace"/);
  assert.equal(readMeta(failedRow.tagsJson).dispatch_attempts, undefined);

  const second = await autoPublisher.dispatchDueScheduledPublishingJobs(TEST_UID);
  assert.equal(second.checkedCount, 0);
  assert.equal(second.dispatchedCount, 0);
  assert.equal(second.retriedCount, 0);
  assert.equal(second.failedCount, 0);

  const [stillFailed] = await db
    .select()
    .from(schema.publishingJobs)
    .where(eq(schema.publishingJobs.id, job.id));
  assert.equal(stillFailed.status, 'failed');
});

test('stale uploading claim is recovered while a fresh claim stays uploading', async () => {
  const project = await seedPublishableProject();
  const staleClaimAt = new Date(Date.now() - 11 * 60_000).toISOString();
  const freshClaimAt = new Date().toISOString();

  const staleJob = await insertScheduledJob({
    projectId: project.id,
    platform: 'TikTok',
    platformId: 'tiktok',
    scheduledAt: new Date(Date.now() - 120_000),
    status: 'uploading',
    idempotencyKey: 'sf_idem_stale_claim',
    meta: { dispatch_attempts: 1, dispatch_claimed_at: staleClaimAt },
  });
  const freshJob = await insertScheduledJob({
    projectId: project.id,
    platform: 'TikTok',
    platformId: 'tiktok',
    scheduledAt: new Date(Date.now() - 120_000),
    status: 'uploading',
    idempotencyKey: 'sf_idem_fresh_claim',
    meta: { dispatch_attempts: 1, dispatch_claimed_at: freshClaimAt },
  });

  const beforeRecovery = Date.now();
  const summary = await autoPublisher.dispatchDueScheduledPublishingJobs(TEST_UID);
  assert.equal(summary.checkedCount, 0);
  assert.equal(summary.dispatchedCount, 0);
  assert.equal(summary.retriedCount, 1);
  assert.equal(summary.failedCount, 0);

  const [recovered] = await db
    .select()
    .from(schema.publishingJobs)
    .where(eq(schema.publishingJobs.id, staleJob.id));
  assert.equal(recovered.status, 'scheduled');
  assert.ok(recovered.scheduledAt);
  const retryDelayMs = recovered.scheduledAt.getTime() - beforeRecovery;
  assert.ok(
    retryDelayMs >= 59_000 && retryDelayMs <= 61_000,
    `Expected a 1 minute backoff, got ${retryDelayMs}ms`
  );
  assert.match(recovered.errorMessage || '', /job was recovered\./i);
  const recoveredMeta = readMeta(recovered.tagsJson);
  assert.equal(recoveredMeta.dispatch_attempts, 1);
  assert.equal(recoveredMeta.dispatch_claimed_at, undefined);
  assert.ok(recoveredMeta.dispatch_next_retry_at);
  assert.match(recoveredMeta.dispatch_last_error || '', /did not finish/);

  const [stillUploading] = await db
    .select()
    .from(schema.publishingJobs)
    .where(eq(schema.publishingJobs.id, freshJob.id));
  assert.equal(stillUploading.status, 'uploading');
  assert.equal(stillUploading.errorMessage, null);
  const freshMeta = readMeta(stillUploading.tagsJson);
  assert.equal(freshMeta.dispatch_claimed_at, freshClaimAt);
});

test('requeue resets retry count for failed and OAuth-blocked jobs after ownership checks', async () => {
  const project = await seedPublishableProject();
  const originalTiktok = autoPublisher.PLATFORM_ADAPTER_REGISTRY.tiktok;
  const callsByKey = new Map<string, number>();
  autoPublisher.PLATFORM_ADAPTER_REGISTRY.tiktok = {
    platform: 'tiktok',
    async publish(input) {
      const count = (callsByKey.get(input.idempotency_key) || 0) + 1;
      callsByKey.set(input.idempotency_key, count);
      if (input.idempotency_key === 'sf_idem_requeue_failed' && count === 1) {
        return {
          post_id: '',
          url: '',
          status: 'failed',
          ai_label_applied: true,
          error: 'still rate limited',
        };
      }
      return {
        post_id: `tt-${input.idempotency_key}`,
        url: `https://www.tiktok.com/@storyframe/video/${count}`,
        status: 'published',
        ai_label_applied: true,
      };
    },
  };

  try {
    const failedJob = await insertScheduledJob({
      projectId: project.id,
      platform: 'TikTok',
      platformId: 'tiktok',
      scheduledAt: new Date(Date.now() - 60_000),
      status: 'failed',
      idempotencyKey: 'sf_idem_requeue_failed',
      meta: {
        dispatch_attempts: 4,
        dispatch_last_error: 'rate limit exceeded',
        dispatch_next_retry_at: new Date(Date.now() - 1_000).toISOString(),
        dispatch_claimed_at: new Date(Date.now() - 30_000).toISOString(),
      },
    });
    await db
      .update(schema.publishingJobs)
      .set({ scheduledAt: null, errorMessage: 'rate limit exceeded' })
      .where(eq(schema.publishingJobs.id, failedJob.id));

    const blockedJob = await insertScheduledJob({
      projectId: project.id,
      platform: 'TikTok',
      platformId: 'tiktok',
      scheduledAt: new Date(Date.now() - 60_000),
      status: 'blocked_oauth',
      idempotencyKey: 'sf_idem_requeue_blocked',
      meta: {
        dispatch_attempts: 2,
        dispatch_last_error: 'OAuth token expired',
      },
    });
    await db
      .update(schema.publishingJobs)
      .set({ scheduledAt: null, errorMessage: 'OAuth token expired' })
      .where(eq(schema.publishingJobs.id, blockedJob.id));

    const publishedJob = await insertScheduledJob({
      projectId: project.id,
      platform: 'TikTok',
      platformId: 'tiktok',
      scheduledAt: new Date(Date.now() - 60_000),
      status: 'published',
      idempotencyKey: 'sf_idem_requeue_published',
      meta: { dispatch_attempts: 1, post_id: 'tt-already-live' },
    });

    // Another user owns this job and its project.
    const otherUid = 'requeue-other-user';
    await db.insert(schema.profiles).values({
      uid: otherUid,
      email: 'requeue-other@example.com',
    });
    const [otherProject] = await db
      .insert(schema.projects)
      .values({ userUid: otherUid, title: 'Other user project' })
      .returning();
    const [otherJob] = await db
      .insert(schema.publishingJobs)
      .values({
        userUid: otherUid,
        projectId: otherProject.id,
        platform: 'TikTok',
        title: 'Other user failed job',
        description: 'Must not be requeued by another user.',
        status: 'failed',
        scheduledAt: null,
        idempotencyKey: 'sf_idem_requeue_other',
        errorMessage: 'failed for other user',
        tagsJson: { platform_id: 'tiktok', video_url: VIDEO_URL },
      })
      .returning();

    // Cannot requeue a job owned by another user.
    const foreign = await autoPublisher.requeueScheduledPublishingJob({
      jobId: otherJob.id,
      userUid: TEST_UID,
    });
    assert.equal(foreign.status, 'not_found');
    const [otherAfter] = await db
      .select()
      .from(schema.publishingJobs)
      .where(eq(schema.publishingJobs.id, otherJob.id));
    assert.equal(otherAfter.status, 'failed');

    // Cannot requeue a job that is already published.
    const published = await autoPublisher.requeueScheduledPublishingJob({
      jobId: publishedJob.id,
      userUid: TEST_UID,
    });
    assert.equal(published.status, 'invalid_status');
    if (published.status === 'invalid_status') {
      assert.equal(published.currentStatus, 'published');
    }

    // Requeue the failed job and the OAuth-blocked job.
    const requeuedFailed = await autoPublisher.requeueScheduledPublishingJob({
      jobId: failedJob.id,
      userUid: TEST_UID,
    });
    assert.equal(requeuedFailed.status, 'requeued');
    const requeuedBlocked = await autoPublisher.requeueScheduledPublishingJob({
      jobId: blockedJob.id,
      userUid: TEST_UID,
    });
    assert.equal(requeuedBlocked.status, 'requeued');

    for (const jobId of [failedJob.id, blockedJob.id]) {
      const [row] = await db
        .select()
        .from(schema.publishingJobs)
        .where(eq(schema.publishingJobs.id, jobId));
      assert.equal(row.status, 'scheduled');
      assert.ok(row.scheduledAt);
      assert.ok(row.scheduledAt.getTime() <= Date.now());
      assert.equal(row.errorMessage, null);
      const meta = readMeta(row.tagsJson);
      assert.equal(meta.dispatch_attempts, 0);
      assert.equal(meta.dispatch_claimed_at, undefined);
      assert.equal(meta.dispatch_last_error, undefined);
      assert.equal(meta.dispatch_next_retry_at, undefined);
      assert.equal(meta.video_url, VIDEO_URL);
    }

    // Dispatch the two requeued jobs. The previously failed job fails once more,
    // but it must get a full new retry budget starting at attempt 1/4.
    const first = await autoPublisher.dispatchDueScheduledPublishingJobs(TEST_UID);
    assert.equal(first.checkedCount, 2);
    assert.equal(first.dispatchedCount, 1);
    assert.equal(first.retriedCount, 1);
    assert.equal(first.failedCount, 0);

    const [retriedRow] = await db
      .select()
      .from(schema.publishingJobs)
      .where(eq(schema.publishingJobs.id, failedJob.id));
    assert.equal(retriedRow.status, 'scheduled');
    assert.ok(retriedRow.scheduledAt);
    assert.match(
      retriedRow.errorMessage || '',
      /Attempt 1\/4 failed\. Retry in 1 minute\(s\): still rate limited/
    );
    assert.equal(readMeta(retriedRow.tagsJson).dispatch_attempts, 1);

    const [blockedRow] = await db
      .select()
      .from(schema.publishingJobs)
      .where(eq(schema.publishingJobs.id, blockedJob.id));
    assert.equal(blockedRow.status, 'published');
    assert.equal(blockedRow.errorMessage, null);

    // After the backoff, the failed job publishes on its retry.
    await db
      .update(schema.publishingJobs)
      .set({ scheduledAt: new Date(Date.now() - 60_000) })
      .where(eq(schema.publishingJobs.id, failedJob.id));

    const second = await autoPublisher.dispatchDueScheduledPublishingJobs(TEST_UID);
    assert.equal(second.checkedCount, 1);
    assert.equal(second.dispatchedCount, 1);
    assert.equal(second.retriedCount, 0);
    assert.equal(second.failedCount, 0);

    const [publishedRow] = await db
      .select()
      .from(schema.publishingJobs)
      .where(eq(schema.publishingJobs.id, failedJob.id));
    assert.equal(publishedRow.status, 'published');
    assert.equal(publishedRow.errorMessage, null);
    assert.equal(readMeta(publishedRow.tagsJson).dispatch_attempts, 2);
    assert.equal(readMeta(publishedRow.tagsJson).post_id, 'tt-sf_idem_requeue_failed');
  } finally {
    autoPublisher.PLATFORM_ADAPTER_REGISTRY.tiktok = originalTiktok;
  }
});

test('a stale worker cannot overwrite a newer upload claim', async () => {
  const project = await seedPublishableProject();
  const originalTiktok = autoPublisher.PLATFORM_ADAPTER_REGISTRY.tiktok;
  const newerClaimAt = new Date().toISOString();

  autoPublisher.PLATFORM_ADAPTER_REGISTRY.tiktok = {
    platform: 'tiktok',
    async publish(input) {
      // Simulate another worker recovering the stale job and reclaiming it
      // while this adapter call is still in flight.
      const [current] = await db
        .select()
        .from(schema.publishingJobs)
        .where(eq(schema.publishingJobs.idempotencyKey, input.idempotency_key));
      await db
        .update(schema.publishingJobs)
        .set({
          status: 'uploading',
          tagsJson: {
            ...readMeta(current.tagsJson),
            dispatch_attempts: 2,
            dispatch_claimed_at: newerClaimAt,
          },
        })
        .where(eq(schema.publishingJobs.id, current.id));

      if (input.idempotency_key === 'sf_idem_stale_failure') {
        return {
          post_id: '',
          url: '',
          status: 'failed',
          ai_label_applied: true,
          error: 'late failure from stale worker',
        };
      }
      return {
        post_id: 'tt-late-success',
        url: 'https://www.tiktok.com/@storyframe/video/9',
        status: 'published',
        ai_label_applied: true,
      };
    },
  };

  try {
    const successJob = await insertScheduledJob({
      projectId: project.id,
      platform: 'TikTok',
      platformId: 'tiktok',
      scheduledAt: new Date(Date.now() - 60_000),
      idempotencyKey: 'sf_idem_stale_success',
      meta: { dispatch_attempts: 0 },
    });
    const failureJob = await insertScheduledJob({
      projectId: project.id,
      platform: 'TikTok',
      platformId: 'tiktok',
      scheduledAt: new Date(Date.now() - 60_000),
      idempotencyKey: 'sf_idem_stale_failure',
      meta: { dispatch_attempts: 0 },
    });

    const summary = await autoPublisher.dispatchDueScheduledPublishingJobs(TEST_UID);
    assert.equal(summary.checkedCount, 2);
    assert.equal(summary.dispatchedCount, 0);
    assert.equal(summary.retriedCount, 0);
    assert.equal(summary.failedCount, 0);

    for (const job of [successJob, failureJob]) {
      const [row] = await db
        .select()
        .from(schema.publishingJobs)
        .where(eq(schema.publishingJobs.id, job.id));
      assert.equal(row.status, 'uploading');
      assert.equal(row.publishedUrl, null);
      assert.equal(row.errorMessage, null);
      const meta = readMeta(row.tagsJson);
      assert.equal(meta.dispatch_attempts, 2);
      assert.equal(meta.dispatch_claimed_at, newerClaimAt);
      assert.equal(meta.dispatch_last_error, undefined);
      assert.equal(meta.post_id, undefined);
    }
  } finally {
    autoPublisher.PLATFORM_ADAPTER_REGISTRY.tiktok = originalTiktok;
  }
});

test('a worker crash after platform acceptance does not post again on recovery', async () => {
  const project = await seedPublishableProject();
  const originalTiktok = autoPublisher.PLATFORM_ADAPTER_REGISTRY.tiktok;
  let publishCalls = 0;
  let markerSeenDuringPublish = '';

  autoPublisher.PLATFORM_ADAPTER_REGISTRY.tiktok = {
    platform: 'tiktok',
    async publish(input) {
      publishCalls++;
      const [during] = await db
        .select()
        .from(schema.publishingJobs)
        .where(eq(schema.publishingJobs.idempotencyKey, input.idempotency_key));
      markerSeenDuringPublish = readMeta(during.tagsJson).dispatch_submission_token || '';
      return {
        post_id: 'tt-crash-guard',
        url: 'https://www.tiktok.com/@storyframe/video/42',
        status: 'published',
        ai_label_applied: true,
      };
    },
  };

  try {
    // A normal dispatch saves the submission marker before the platform call and clears it on success.
    const normalJob = await insertScheduledJob({
      projectId: project.id,
      platform: 'TikTok',
      platformId: 'tiktok',
      scheduledAt: new Date(Date.now() - 60_000),
      idempotencyKey: 'sf_idem_crash_normal',
    });
    const first = await autoPublisher.dispatchDueScheduledPublishingJobs(TEST_UID);
    assert.equal(first.dispatchedCount, 1);
    assert.equal(publishCalls, 1);
    assert.equal(markerSeenDuringPublish, 'sf_idem_crash_normal');
    const [normalAfter] = await db
      .select()
      .from(schema.publishingJobs)
      .where(eq(schema.publishingJobs.id, normalJob.id));
    assert.equal(normalAfter.status, 'published');
    assert.equal(readMeta(normalAfter.tagsJson).dispatch_submission_token, undefined);

    // Simulate a crash after the platform accepted the post but before the result was saved.
    // The row is left in `uploading` with a stale claim and the durable submission marker.
    const staleClaimAt = new Date(Date.now() - 11 * 60_000).toISOString();
    const crashedJob = await insertScheduledJob({
      projectId: project.id,
      platform: 'TikTok',
      platformId: 'tiktok',
      scheduledAt: new Date(Date.now() - 5 * 60_000),
      status: 'uploading',
      idempotencyKey: 'sf_idem_crashed_accepted',
      meta: {
        dispatch_attempts: 1,
        dispatch_claimed_at: staleClaimAt,
        dispatch_submission_token: 'sf_idem_crashed_accepted',
        dispatch_submission_started_at: staleClaimAt,
      },
    });

    const recovery = await autoPublisher.dispatchDueScheduledPublishingJobs(TEST_UID);
    assert.equal(recovery.checkedCount, 0);
    assert.equal(recovery.dispatchedCount, 0);
    assert.equal(recovery.retriedCount, 0);
    assert.equal(recovery.failedCount, 1);
    assert.equal(publishCalls, 1, 'The crashed attempt must not call the platform again');

    const [crashedAfter] = await db
      .select()
      .from(schema.publishingJobs)
      .where(eq(schema.publishingJobs.id, crashedJob.id));
    assert.equal(crashedAfter.status, 'failed');
    assert.equal(crashedAfter.scheduledAt, null);
    assert.match(crashedAfter.errorMessage || '', /may already be live/i);
    const crashedMeta = readMeta(crashedAfter.tagsJson);
    assert.equal(crashedMeta.dispatch_submission_token, 'sf_idem_crashed_accepted');
    assert.equal(crashedMeta.dispatch_claimed_at, undefined);
    assert.equal(crashedMeta.dispatch_next_retry_at, undefined);

    // Later dispatch passes still leave the uncertain job alone.
    await new Promise((resolve) => setTimeout(resolve, 25));
    const later = await autoPublisher.dispatchDueScheduledPublishingJobs(TEST_UID);
    assert.equal(later.checkedCount, 0);
    assert.equal(later.dispatchedCount, 0);
    assert.equal(later.retriedCount, 0);
    assert.equal(publishCalls, 1);
  } finally {
    autoPublisher.PLATFORM_ADAPTER_REGISTRY.tiktok = originalTiktok;
  }
});

test('permanent scheduled publish failures stop while temporary errors retry', async () => {
  const project = await seedPublishableProject();
  const originalTiktok = autoPublisher.PLATFORM_ADAPTER_REGISTRY.tiktok;
  const callsByKey = new Map<string, number>();

  autoPublisher.PLATFORM_ADAPTER_REGISTRY.tiktok = {
    platform: 'tiktok',
    async publish(input) {
      const count = (callsByKey.get(input.idempotency_key) || 0) + 1;
      callsByKey.set(input.idempotency_key, count);
      if (input.idempotency_key === 'sf_idem_perm_missing_video') {
        return {
          post_id: '',
          url: '',
          status: 'failed',
          ai_label_applied: true,
          error: 'Compile a Master MP4 render first before publishing to Farcaster.',
        };
      }
      if (input.idempotency_key === 'sf_idem_perm_rejected_url') {
        return {
          post_id: '',
          url: '',
          status: 'failed',
          ai_label_applied: true,
          error: 'Farcaster video URL rejected: private network host',
        };
      }
      return {
        post_id: '',
        url: '',
        status: 'failed',
        ai_label_applied: true,
        error: 'temporary platform outage',
      };
    },
  };

  try {
    const missingVideoJob = await insertScheduledJob({
      projectId: project.id,
      platform: 'TikTok',
      platformId: 'tiktok',
      scheduledAt: new Date(Date.now() - 60_000),
      idempotencyKey: 'sf_idem_perm_missing_video',
    });
    const rejectedUrlJob = await insertScheduledJob({
      projectId: project.id,
      platform: 'TikTok',
      platformId: 'tiktok',
      scheduledAt: new Date(Date.now() - 60_000),
      idempotencyKey: 'sf_idem_perm_rejected_url',
    });
    const temporaryJob = await insertScheduledJob({
      projectId: project.id,
      platform: 'TikTok',
      platformId: 'tiktok',
      scheduledAt: new Date(Date.now() - 60_000),
      idempotencyKey: 'sf_idem_temp_outage',
    });

    const first = await autoPublisher.dispatchDueScheduledPublishingJobs(TEST_UID);
    assert.equal(first.checkedCount, 3);
    assert.equal(first.dispatchedCount, 0);
    assert.equal(first.failedCount, 2);
    assert.equal(first.retriedCount, 1);
    assert.equal(callsByKey.get('sf_idem_perm_missing_video'), 1);
    assert.equal(callsByKey.get('sf_idem_perm_rejected_url'), 1);
    assert.equal(callsByKey.get('sf_idem_temp_outage'), 1);

    for (const job of [missingVideoJob, rejectedUrlJob]) {
      const [row] = await db
        .select()
        .from(schema.publishingJobs)
        .where(eq(schema.publishingJobs.id, job.id));
      assert.equal(row.status, 'failed');
      assert.equal(row.scheduledAt, null);
      assert.doesNotMatch(row.errorMessage || '', /Retry in/);
      const meta = readMeta(row.tagsJson);
      assert.equal(meta.dispatch_attempts, 1);
      assert.equal(meta.dispatch_next_retry_at, undefined);
      assert.equal(meta.dispatch_claimed_at, undefined);
    }

    const [tempAfterFirst] = await db
      .select()
      .from(schema.publishingJobs)
      .where(eq(schema.publishingJobs.id, temporaryJob.id));
    assert.equal(tempAfterFirst.status, 'scheduled');
    assert.ok(tempAfterFirst.scheduledAt && tempAfterFirst.scheduledAt.getTime() > Date.now());
    assert.match(tempAfterFirst.errorMessage || '', /Attempt 1\/4 failed\. Retry in 1 minute/);

    // Make the temporary job due again and dispatch. Permanent jobs stay untouched.
    await db
      .update(schema.publishingJobs)
      .set({ scheduledAt: new Date(Date.now() - 60_000) })
      .where(eq(schema.publishingJobs.id, temporaryJob.id));

    const second = await autoPublisher.dispatchDueScheduledPublishingJobs(TEST_UID);
    assert.equal(second.checkedCount, 1);
    assert.equal(second.retriedCount, 1);
    assert.equal(second.failedCount, 0);
    assert.equal(callsByKey.get('sf_idem_perm_missing_video'), 1);
    assert.equal(callsByKey.get('sf_idem_perm_rejected_url'), 1);
    assert.equal(callsByKey.get('sf_idem_temp_outage'), 2);
  } finally {
    autoPublisher.PLATFORM_ADAPTER_REGISTRY.tiktok = originalTiktok;
  }
});

test('requeue resolves Composio platform labels and rejects unresolved quality-gate failures before worker dispatch', async () => {
  const project = await seedPublishableProject();
  const [unreadyProject] = await db
    .insert(schema.projects)
    .values({ userUid: TEST_UID, title: 'Missing Captions Project' })
    .returning();

  const [composioJob] = await db
    .insert(schema.publishingJobs)
    .values({
      userUid: TEST_UID,
      projectId: project.id,
      platform: 'Composio · YOUTUBE (YOUTUBE_UPLOAD_VIDEO)',
      title: 'Composio YouTube upload',
      description: 'Should normalize platform_id on requeue.',
      status: 'blocked_oauth',
      scheduledAt: null,
      errorMessage: 'No connected account found for toolkit youtube',
      idempotencyKey: 'sf_idem_composio_youtube_requeue',
      tagsJson: {
        composio_app: 'youtube',
        video_url: VIDEO_URL,
      },
    })
    .returning();

  const [qualityBlockedJob] = await db
    .insert(schema.publishingJobs)
    .values({
      userUid: TEST_UID,
      projectId: unreadyProject.id,
      platform: 'Composio · YOUTUBE (YOUTUBE_UPLOAD_VIDEO)',
      title: 'Unready project upload',
      description: 'Should not enter worker queue while quality gate still fails.',
      status: 'failed',
      scheduledAt: null,
      errorMessage: 'Quality gate failed: Scene #10: captions are missing.',
      idempotencyKey: 'sf_idem_quality_blocked_requeue',
      tagsJson: {
        composio_app: 'youtube',
        video_url: VIDEO_URL,
      },
    })
    .returning();

  const blockedRequeue = await autoPublisher.requeueScheduledPublishingJob({
    jobId: qualityBlockedJob.id,
    userUid: TEST_UID,
  });
  assert.equal(blockedRequeue.status, 'quality_gate_failed');

  const okRequeue = await autoPublisher.requeueScheduledPublishingJob({
    jobId: composioJob.id,
    userUid: TEST_UID,
  });
  assert.equal(okRequeue.status, 'requeued');
  if (okRequeue.status === 'requeued') {
    assert.equal(readMeta(okRequeue.job.tagsJson).platform_id, 'youtube');
  }
});



test('immediate publishing migrates a matching legacy published record into the claim ledger', async () => {
  const project = await seedPublishableProject();
  const title = 'Previously published title';
  const legacyKey = `sf_idem_u${TEST_UID.slice(0, 8)}_p${project.id}_tiktok_${Buffer.from(title).toString('hex').slice(0, 8)}`;
  await db.insert(schema.publishingJobs).values({
    userUid: TEST_UID,
    projectId: project.id,
    platform: 'TikTok',
    title,
    description: 'Legacy published record.',
    status: 'published',
    publishedUrl: 'https://www.tiktok.com/@storyframe/video/legacy-existing',
    idempotencyKey: legacyKey,
    tagsJson: { platform_id: 'tiktok', post_id: 'legacy-existing', ai_label_applied: true },
  });

  const input: PlatformAdapterPublishInput = {
    user_uid: TEST_UID,
    project_id: project.id,
    video_url: VIDEO_URL,
    thumbnail_url: THUMBNAIL_URL,
    title,
    description: 'Legacy published record.',
    subtitles_srt: '',
    ai_disclosure: true,
    idempotency_key: autoPublisher.createImmediatePublishIdempotencyKey(project.id, 'tiktok', title),
    scheduled_delay_min: 0,
  };
  let calls = 0;
  const result = await autoPublisher.executeAdapterWithRetryAndIdempotency({
    platform: 'tiktok',
    async publish() {
      calls++;
      return {
        post_id: 'duplicate-should-not-happen',
        url: 'https://example.com/duplicate',
        status: 'published',
        ai_label_applied: true,
      };
    },
  }, input);
  assert.equal(result.output.status, 'published');
  assert.equal(result.output.post_id, 'legacy-existing');
  assert.equal(result.output.url, 'https://www.tiktok.com/@storyframe/video/legacy-existing');
  assert.equal(calls, 0);

  const [claim] = await db
    .select()
    .from(schema.publishSubmissionClaims)
    .where(eq(schema.publishSubmissionClaims.idempotencyKey, input.idempotency_key));
  assert.equal(claim.status, 'published');
});

// Immediate publishing claims are acquired before any external adapter call.
test('immediate publishing atomically claims a key so concurrent requests submit only once', async () => {
  const project = await seedPublishableProject();
  const input: PlatformAdapterPublishInput = {
    user_uid: TEST_UID,
    project_id: project.id,
    video_url: VIDEO_URL,
    thumbnail_url: THUMBNAIL_URL,
    title: 'Concurrent claim test',
    description: 'One external submission only.',
    subtitles_srt: '',
    ai_disclosure: true,
    idempotency_key: 'immediate-concurrent-claim',
    scheduled_delay_min: 0,
  };
  let calls = 0;
  let signalStarted!: () => void;
  let release!: () => void;
  const started = new Promise<void>((resolve) => { signalStarted = resolve; });
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const adapter = {
    platform: 'tiktok' as const,
    async publish() {
      calls++;
      signalStarted();
      await gate;
      return {
        post_id: 'tt-claim-once',
        url: 'https://www.tiktok.com/@storyframe/video/claim-once',
        status: 'published' as const,
        ai_label_applied: true,
      };
    },
  };

  const firstPromise = autoPublisher.executeAdapterWithRetryAndIdempotency(adapter, input);
  await started;
  const second = await autoPublisher.executeAdapterWithRetryAndIdempotency(adapter, input);
  assert.equal(second.output.status, 'failed');
  assert.match(second.output.error || '', /already in progress|uncertain outcome/i);
  assert.equal(calls, 1);
  release();
  const first = await firstPromise;
  assert.equal(first.output.status, 'published');
  assert.equal(calls, 1);

  const replay = await autoPublisher.executeAdapterWithRetryAndIdempotency(adapter, input);
  assert.equal(replay.output.status, 'published');
  assert.equal(replay.output.post_id, 'tt-claim-once');
  assert.equal(calls, 1);
});

test('immediate publishing records thrown provider errors as uncertain and suppresses replay', async () => {
  const project = await seedPublishableProject();
  const input: PlatformAdapterPublishInput = {
    user_uid: TEST_UID,
    project_id: project.id,
    video_url: VIDEO_URL,
    thumbnail_url: THUMBNAIL_URL,
    title: 'Ambiguous timeout test',
    description: 'Provider may have accepted the request before disconnect.',
    subtitles_srt: '',
    ai_disclosure: true,
    idempotency_key: 'immediate-ambiguous-timeout',
    scheduled_delay_min: 0,
  };
  let calls = 0;
  const adapter = {
    platform: 'tiktok' as const,
    async publish() {
      calls++;
      throw new Error('socket closed after request was sent');
    },
  };
  const first = await autoPublisher.executeAdapterWithRetryAndIdempotency(adapter, input);
  assert.equal(first.output.status, 'failed');
  assert.match(first.output.error || '', /outcome is uncertain/i);
  assert.equal(first.attempts, 1);

  const replay = await autoPublisher.executeAdapterWithRetryAndIdempotency({
    platform: 'tiktok',
    async publish() {
      calls++;
      return {
        post_id: 'should-not-be-created',
        url: 'https://example.com/duplicate',
        status: 'published',
        ai_label_applied: true,
      };
    },
  }, input);
  assert.equal(replay.output.status, 'failed');
  assert.match(replay.output.error || '', /uncertain outcome/i);
  assert.equal(calls, 1);

  const [claim] = await db
    .select()
    .from(schema.publishSubmissionClaims)
    .where(eq(schema.publishSubmissionClaims.idempotencyKey, input.idempotency_key));
  assert.equal(claim.status, 'uncertain');
});

test('immediate idempotency keys use the full title digest rather than a short title prefix', () => {
  const first = autoPublisher.createImmediatePublishIdempotencyKey(42, 'youtube', 'Launch story — first version');
  const second = autoPublisher.createImmediatePublishIdempotencyKey(42, 'youtube', 'Launch story — second version');
  assert.notEqual(first, second);
  assert.match(first, /^sf_immediate_p42_youtube_t[0-9a-f]{64}$/);
});
