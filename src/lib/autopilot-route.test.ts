import test, { after, afterEach, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { eq } from 'drizzle-orm';
import { startPostgresTestHarness, type PostgresTestHarness } from './postgres-test-harness.ts';
import { apiRequest } from './api-routes-test-helpers.ts';

let harness: PostgresTestHarness;
let db: typeof import('../db/index.ts')['db'];
let createPool: typeof import('../db/index.ts')['createPool'];
let schema: typeof import('../db/schema.ts');
let pipeline: typeof import('./production-pipeline.ts');
let route: typeof import('../../app/api/studio/autopilot/route.ts');
let services: typeof import('./autopilot-route-services.ts')['autopilotRouteServices'];
let serviceDefaults: typeof services;
let adminAuth: { verifyIdToken: (token: string) => Promise<unknown> };
let originalVerifyIdToken: typeof adminAuth.verifyIdToken;

const TEST_CREDITS = 2500;
const PROMPT =
  'Create a 60-second vertical explainer about hydrothermal vents with cinematic macro visuals and a strong viewer hook.';

let testNumber = 0;
let userUid = '';
let token = '';
let compileFailure: Error | null = null;
let requestedMotionMode: string | undefined;
let compiledSceneCues: Array<{ sceneNumber: number; audioCue: string }> = [];
let compilerReceivedGlobalStyle = false;
let completedPipelineResult: Awaited<
  ReturnType<typeof import('./production-pipeline.ts')['executeMultiAgentProductionPipeline']>
> | null = null;

before(async () => {
  harness = await startPostgresTestHarness();
  process.env.SQL_POOL_ALLOW_EXIT_ON_IDLE = 'true';
  ({ db, createPool } = await import('../db/index.ts'));
  schema = await import('../db/schema.ts');
  pipeline = await import('./production-pipeline.ts');
  ({ autopilotRouteServices: services } = await import('./autopilot-route-services.ts'));
  serviceDefaults = { ...services };
  adminAuth = (await import('./firebase-admin.ts')).adminAuth as unknown as typeof adminAuth;
  originalVerifyIdToken = adminAuth.verifyIdToken;
  adminAuth.verifyIdToken = async (rawToken: string) => {
    if (!rawToken.startsWith('uid:')) throw new Error('Invalid test token');
    return { uid: rawToken.slice(4), name: 'Autopilot Test Director' };
  };
  route = await import('../../app/api/studio/autopilot/route.ts');
});

beforeEach(async () => {
  await harness.reset();
  testNumber += 1;
  userUid = `autopilot-route-user-${testNumber}`;
  token = `uid:${userUid}`;
  compileFailure = null;
  requestedMotionMode = undefined;
  compiledSceneCues = [];
  compilerReceivedGlobalStyle = false;
  completedPipelineResult = null;

  await db.insert(schema.profiles).values({
    uid: userUid,
    email: `${userUid}@example.com`,
    displayName: 'Autopilot Test Director',
    role: 'director',
    planTier: 'studio_pro',
    creditsRemaining: TEST_CREDITS,
  });
  await db.insert(schema.userSettings).values({
    userUid,
    emailNotifications: false,
  });

  services.runProductionPipeline = async (input) => {
    requestedMotionMode = input.sceneMotionMode;
    completedPipelineResult = await pipeline.executeMultiAgentProductionPipeline({
      ...input,
      generateLiveAssets: false,
    });
    return completedPipelineResult;
  };
  services.compileMaster = async (input) => {
    compiledSceneCues = input.scenes.map((scene) => ({
      sceneNumber: scene.sceneNumber,
      audioCue: scene.audioCue || '',
    }));
    compilerReceivedGlobalStyle = Boolean(input.globalStyle);
    if (compileFailure) throw compileFailure;
    return {
      mp4FilePath: 'mock-autopilot-master.mp4',
      fileSizeBytes: 123456,
      durationSec: 60,
      exactDurationSec: 60,
      videoCodec: 'h264',
      audioCodec: 'aac',
      width: 720,
      height: 1280,
      sceneCount: input.scenes.length,
      hasRealAudioTracks: true,
      cleanup: async () => undefined,
      qaReport: {
        passed: true,
        resolution: '720x1280',
        width: 720,
        height: 1280,
        fps: 30,
        videoCodec: 'h264',
        codecProfile: 'High',
        codecLevel: '4.1',
        videoBitrateKbps: 1000,
        audioCodec: 'aac',
        audioSampleRate: 48000,
        audioChannels: 2,
        audioBitrateKbps: 160,
        videoStartTimeSec: 0,
        audioStartTimeSec: 0,
        avStartOffsetSec: 0,
        exactDurationSec: 60,
        maxVolumeDb: -1,
        meanVolumeDb: -20,
        clippedAudio: false,
        silentSegmentsCount: 0,
        nearStaticScenesCount: 0,
        flags: [],
      },
    };
  };
  services.uploadMaster = async (input) => ({
    uploadedToR2: true,
    bucketName: 'autopilot-test-bucket',
    objectKey: input.objectKey,
    signedUrl: `https://media.example.test/${input.objectKey}`,
    publicUrl: null,
    storageProvider: 'local_signed',
    sizeBytes: input.sizeBytes,
  });
  services.publish = async (input) => {
    if (!input.existingMetadata) throw new Error('Expected pipeline metadata.');
    return {
      dbRecordsCreated: 0,
      job: {
        job_id: `test-publish-${input.projectId}`,
        user_id: input.userUid,
        project_id: input.projectId,
        video_url: input.videoUrl,
        thumbnail_url: input.thumbnailUrl,
        platforms: input.platforms,
        status: 'needs_review',
        manual_review_mode: true,
        ai_disclosure_enabled: true,
        metadata: input.existingMetadata,
        subtitles_srt: '1\n00:00:00,000 --> 00:00:01,000\nTest captions\n',
        results: [],
        attempts: 0,
      },
    };
  };
});

afterEach(() => {
  services.runProductionPipeline = serviceDefaults.runProductionPipeline;
  services.compileMaster = serviceDefaults.compileMaster;
  services.uploadMaster = serviceDefaults.uploadMaster;
  services.publish = serviceDefaults.publish;
});

after(async () => {
  adminAuth.verifyIdToken = originalVerifyIdToken;
  await createPool().end().catch(() => undefined);
  await harness.stop();
});

function createRequest() {
  return apiRequest('/api/studio/autopilot', {
    method: 'POST',
    token,
    body: {
      prompt: PROMPT,
      targetDurationSec: 60,
      aspectRatio: '9:16',
      qualityTier: 'fast_preview',
      sceneMotionMode: 'ken_burns_2x',
    },
  });
}

test('Autopilot persists all pipeline stages and updates the queued render job', async () => {
  const response = await route.POST(createRequest());
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(requestedMotionMode, 'ken_burns_2x');
  assert.ok(completedPipelineResult);
  assert.ok(compilerReceivedGlobalStyle);
  assert.equal(compiledSceneCues.length, completedPipelineResult.scenes.length);
  const cueByScene = new Map(
    completedPipelineResult.sceneAudioCues.map((cue) => [cue.sceneNumber, cue.audioCue])
  );
  assert.ok(
    compiledSceneCues.every((cue) => cue.audioCue === cueByScene.get(cue.sceneNumber))
  );

  const jobs = await db
    .select()
    .from(schema.generationJobs)
    .where(eq(schema.generationJobs.projectId, result.project.id));
  assert.equal(jobs.length, 12);
  assert.ok(jobs.every((job) => job.status === 'completed'));

  const agentRuns = await db
    .select()
    .from(schema.agentRuns)
    .where(eq(schema.agentRuns.projectId, result.project.id));
  assert.deepEqual(
    [...new Set(agentRuns.map((run) => run.agentNumber))].sort((a, b) => a - b),
    Array.from({ length: 12 }, (_, index) => index + 1)
  );
  assert.ok(agentRuns.every((run) => run.status === 'completed'));

  const renderJobs = await db
    .select()
    .from(schema.renderJobs)
    .where(eq(schema.renderJobs.projectId, result.project.id));
  assert.equal(renderJobs.length, 1);
  assert.equal(renderJobs[0].status, 'completed');
  assert.equal(renderJobs[0].outputUrl, result.signedVideoUrl);
  assert.ok(result.creditsDeducted > 0);

  const [profile] = await db
    .select()
    .from(schema.profiles)
    .where(eq(schema.profiles.uid, userUid));
  assert.equal(profile.creditsRemaining, result.creditsRemaining);
  assert.equal(profile.creditsRemaining, TEST_CREDITS - result.creditsDeducted);
});

test('Autopilot refunds deducted credits when final MP4 compilation fails', async () => {
  compileFailure = new Error('Mock MP4 compile failure');
  const response = await route.POST(createRequest());
  assert.equal(response.status, 500);

  const [profile] = await db
    .select()
    .from(schema.profiles)
    .where(eq(schema.profiles.uid, userUid));
  assert.equal(profile.creditsRemaining, TEST_CREDITS);

  const transactions = await db
    .select()
    .from(schema.creditTransactions)
    .where(eq(schema.creditTransactions.userUid, userUid));
  assert.ok(transactions.some((transaction) => transaction.creditsDelta < 0));
  assert.ok(transactions.some((transaction) => transaction.creditsDelta > 0));
});
