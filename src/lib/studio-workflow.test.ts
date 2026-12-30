import test, { after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { deflateSync } from 'node:zlib';
import { eq } from 'drizzle-orm';
import { startPostgresTestHarness, type PostgresTestHarness } from './postgres-test-harness.ts';

let harness: PostgresTestHarness;
let db: typeof import('../db/index.ts')['db'];
let createPool: typeof import('../db/index.ts')['createPool'];
let schema: typeof import('../db/schema.ts');
let qualityGate: typeof import('./production-quality-gate.ts');
let versions: typeof import('./project-versions.ts');
let preflight: typeof import('./preflight.ts');
let reviews: typeof import('./review-workflow.ts');
let creative: typeof import('./creative-controls.ts');
let transparency: typeof import('./provider-transparency.ts');
let exportPresets: typeof import('./export-presets.ts');
let observability: typeof import('./observability.ts');
let pipeline: typeof import('./production-pipeline.ts');

const USER_UID = 'workflow-test-user';
const OTHER_UID = 'workflow-other-user';

function createWavDataUri(amplitude: number, clipped = false): string {
  const sampleRate = 8000;
  const sampleCount = 800;
  const dataSize = sampleCount * 2;
  const buffer = Buffer.alloc(44 + dataSize);
  buffer.write('RIFF', 0, 'ascii');
  buffer.writeUInt32LE(36 + dataSize, 4);
  buffer.write('WAVE', 8, 'ascii');
  buffer.write('fmt ', 12, 'ascii');
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * 2, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write('data', 36, 'ascii');
  buffer.writeUInt32LE(dataSize, 40);
  for (let i = 0; i < sampleCount; i += 1) {
    const wave = clipped
      ? i % 2 === 0
        ? 1
        : -1
      : Math.sin((2 * Math.PI * 440 * i) / sampleRate) * amplitude;
    buffer.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(wave * 32767))), 44 + i * 2);
  }
  return `data:audio/wav;base64,${buffer.toString('base64')}`;
}

function createPngDataUri(luminance: number): string {
  const width = 2;
  const height = 2;
  const raw = Buffer.alloc(height * (1 + width * 3));
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * (1 + width * 3);
    raw[rowStart] = 0;
    for (let x = 0; x < width; x += 1) {
      const offset = rowStart + 1 + x * 3;
      raw[offset] = luminance;
      raw[offset + 1] = luminance;
      raw[offset + 2] = luminance;
    }
  }
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const chunk = (type: string, data: Buffer) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length, 0);
    const typeBuf = Buffer.from(type, 'ascii');
    const crc = Buffer.alloc(4);
    return Buffer.concat([length, typeBuf, data, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  const png = Buffer.concat([
    signature,
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
  return `data:image/png;base64,${png.toString('base64')}`;
}

async function seedProject(overrides: Partial<typeof schema.projects.$inferInsert> = {}) {
  const [project] = await db
    .insert(schema.projects)
    .values({
      userUid: USER_UID,
      title: 'Workflow Test Production',
      description: 'A test production for workflow features.',
      formatType: 'short_form',
      targetDurationSec: 60,
      aspectRatio: '9:16',
      targetPlatform: 'YouTube Shorts',
      qualityTier: 'fast_preview',
      status: 'completed',
      progress: 100,
      ...overrides,
    })
    .returning();
  return project;
}

async function seedCleanScene(projectId: number, sceneNumber = 1) {
  const [scene] = await db
    .insert(schema.scenes)
    .values({
      projectId,
      sceneNumber,
      chapterTitle: 'Act I',
      title: `Scene ${sceneNumber}`,
      narrationText: `Narration for scene ${sceneNumber}.`,
      visualDescription: 'A clean studio timeline.',
      imagePrompt: `Studio timeline scene ${sceneNumber}`,
      videoPrompt: 'Slow dolly in',
      durationSec: 60,
      captionCuesJson: [{ index: 1, text: `Narration for scene ${sceneNumber}.`, startSec: 0, endSec: 3 }],
      imageUrl: '/assets/images/scene_cyberpunk_laboratory_1796698003884.jpg',
      audioClipUrl: createWavDataUri(0.4),
      status: 'completed',
      voiceName: 'Kore',
    })
    .returning();
  return scene;
}

before(async () => {
  harness = await startPostgresTestHarness();
  process.env.SQL_POOL_ALLOW_EXIT_ON_IDLE = 'true';
  ({ db, createPool } = await import('../db/index.ts'));
  schema = await import('../db/schema.ts');
  qualityGate = await import('./production-quality-gate.ts');
  versions = await import('./project-versions.ts');
  preflight = await import('./preflight.ts');
  reviews = await import('./review-workflow.ts');
  creative = await import('./creative-controls.ts');
  transparency = await import('./provider-transparency.ts');
  exportPresets = await import('./export-presets.ts');
  observability = await import('./observability.ts');
  pipeline = await import('./production-pipeline.ts');
});

beforeEach(async () => {
  await harness.reset();
  await db.insert(schema.profiles).values([
    { uid: USER_UID, email: 'workflow@example.com', role: 'director' },
    { uid: OTHER_UID, email: 'other@example.com', role: 'director' },
  ]);
  await db.insert(schema.userSettings).values({ userUid: USER_UID });
});

after(async () => {
  await createPool()
    .end()
    .catch(() => undefined);
  await harness.stop();
});

test('project versions snapshot, compare, and restore with safety snapshot', async () => {
  const project = await seedProject({ title: 'Version One Title' });
  const scene = await seedCleanScene(project.id, 1);
  await db.insert(schema.scripts).values({
    projectId: project.id,
    hookText: 'Original hook',
    fullNarration: 'Original narration',
    callToAction: 'Follow',
    estimatedDurationSec: 60,
  });

  const v1 = await versions.createProjectVersionSnapshot({
    projectId: project.id,
    userUid: USER_UID,
    label: 'Initial cut',
  });
  assert.equal(v1.versionNumber, 1);

  await db
    .update(schema.projects)
    .set({ title: 'Version Two Title' })
    .where(eq(schema.projects.id, project.id));
  await db
    .update(schema.scenes)
    .set({ title: 'Changed Scene Title', durationSec: 45 })
    .where(eq(schema.scenes.id, scene.id));
  const v2 = await versions.createProjectVersionSnapshot({
    projectId: project.id,
    userUid: USER_UID,
    label: 'Edited cut',
  });
  assert.equal(v2.versionNumber, 2);

  const listed = await versions.listProjectVersions(project.id, USER_UID);
  assert.equal(listed.length, 2);
  assert.equal(listed[0].summary.restorable, true);
  assert.equal(listed[0].summary.sceneCount, 1);

  const comparison = await versions.compareProjectVersions({
    projectId: project.id,
    userUid: USER_UID,
    baseVersionId: v1.id,
    targetVersionId: v2.id,
  });
  assert.ok(comparison.diff.projectChanges.some((change) => change.field === 'title'));
  assert.equal(comparison.diff.scenes.changed[0]?.sceneNumber, 1);
  assert.ok(comparison.diff.scenes.changed[0]?.fields.includes('title'));

  const restored = await versions.restoreProjectVersion({
    projectId: project.id,
    userUid: USER_UID,
    versionId: v1.id,
  });
  assert.equal(restored.versionNumber, 1);
  assert.equal(restored.restored.sceneCount, 1);
  const [projectAfter] = await db
    .select()
    .from(schema.projects)
    .where(eq(schema.projects.id, project.id));
  const [sceneAfter] = await db
    .select()
    .from(schema.scenes)
    .where(eq(schema.scenes.projectId, project.id));
  assert.equal(projectAfter.title, 'Version One Title');
  assert.equal(sceneAfter.title, 'Scene 1');
  const allVersions = await versions.listProjectVersions(project.id, USER_UID);
  assert.equal(allVersions.length, 3, 'restore creates a safety snapshot');
});

test('preflight validates assets, levels, captions, ratio, duration, and publishing metadata', async () => {
  const project = await seedProject({ finalVideoUrl: 'https://cdn.example.com/master.mp4' });
  await seedCleanScene(project.id, 1);
  await db.insert(schema.generationJobs).values({
    userUid: USER_UID,
    projectId: project.id,
    stage: 'quality_assurance',
    status: 'completed',
    progress: 100,
  });
  await db.insert(schema.publishingJobs).values({
    userUid: USER_UID,
    projectId: project.id,
    platform: 'YouTube Shorts',
    title: 'A valid short title',
    description: 'A valid description.',
    tagsJson: { ai_label_applied: true },
    status: 'ready_for_export',
  });

  const clean = await preflight.runProjectPreflight({ projectId: project.id, userUid: USER_UID });
  assert.equal(clean.passed, true);
  assert.equal(clean.readyForExport, true);
  assert.equal(clean.blockers.length, 0);

  await db
    .update(schema.scenes)
    .set({
      imageUrl: '',
      audioClipUrl: createWavDataUri(0),
      captionCuesJson: [],
      durationSec: 10,
    })
    .where(eq(schema.scenes.projectId, project.id));
  const broken = await preflight.runProjectPreflight({ projectId: project.id, userUid: USER_UID });
  assert.equal(broken.passed, false);
  assert.ok(broken.checks.some((check) => check.id === 'assets_visual' && check.status === 'fail'));
  assert.ok(broken.checks.some((check) => check.id === 'assets_audio' && check.status === 'pass'));
  assert.ok(broken.checks.some((check) => check.id === 'audio_levels' && check.status === 'fail'));
  assert.ok(broken.checks.some((check) => check.id === 'captions' && check.status === 'fail'));
  assert.ok(broken.checks.some((check) => check.id === 'duration_total' && check.status === 'warn'));
});

test('review workflow supports submit, decisions, comments, and audit trail', async () => {
  const project = await seedProject();
  const scene = await seedCleanScene(project.id, 1);

  const submitted = await reviews.submitForReview({
    projectId: project.id,
    userUid: USER_UID,
    targetType: 'scene',
    targetId: scene.id,
    note: 'Ready for review',
  });
  assert.equal(submitted.status, 'pending_review');
  const approved = await reviews.decideReview({
    projectId: project.id,
    userUid: USER_UID,
    reviewItemId: submitted.id,
    action: 'approve',
    note: 'Looks good',
  });
  assert.equal(approved.status, 'approved');
  const comment = await reviews.addReviewComment({
    projectId: project.id,
    userUid: USER_UID,
    reviewItemId: submitted.id,
    body: 'Tighten the opening beat.',
  });
  assert.equal(comment.body, 'Tighten the opening beat.');

  await assert.rejects(
    () =>
      reviews.decideReview({
        projectId: project.id,
        userUid: USER_UID,
        reviewItemId: submitted.id,
        action: 'request_changes',
        note: '',
      }),
    /note is required/i
  );

  const listed = await reviews.listProjectReviews(project.id, USER_UID);
  assert.equal(listed.reviewItems.length, 1);
  assert.equal(listed.comments.length, 1);
  assert.ok(listed.auditTrail.some((event) => event.action === 'submitted'));
  assert.ok(listed.auditTrail.some((event) => event.action === 'approve'));
  assert.ok(listed.auditTrail.some((event) => event.action === 'commented'));
});

test('creative controls save reusable presets and run continuity checks', async () => {
  const project = await seedProject();
  await seedCleanScene(project.id, 1);

  const brandKit = await creative.saveBrandKit({
    userUid: USER_UID,
    name: 'Brand A',
    brandKit: { brandName: 'Studio A', watermarkText: 'STUDIO A' },
    isDefault: true,
  });
  assert.equal(brandKit.isDefault, true);
  const style = await creative.saveStyleReference({
    userUid: USER_UID,
    name: 'Film Look',
    visualStylePrompt: 'Warm 35mm documentary lighting',
    isDefault: true,
  });
  assert.equal(style.name, 'Film Look');
  const voice = await creative.saveVoicePreset({
    userUid: USER_UID,
    name: 'Narrator',
    voiceName: 'Kore',
    stylePrompt: 'Warm documentary narration',
    isDefault: true,
  });
  assert.equal(voice.voiceName, 'Kore');

  const listed = await creative.listCreativeControls(USER_UID);
  assert.equal(listed.brandKits.length, 1);
  assert.equal(listed.styleReferences.length, 1);
  assert.equal(listed.voicePresets.length, 1);
  assert.equal((listed.defaults.brandKit as { brandName?: string }).brandName, 'Studio A');

  const continuityReport = await creative.runSceneContinuityCheck({
    projectId: project.id,
    userUid: USER_UID,
  });
  assert.equal(continuityReport.passed, true);
  assert.ok(continuityReport.score >= 80);
});

test('provider transparency reports selection reasons, fallbacks, costs, and tradeoffs', async () => {
  const project = await seedProject({
    creativeBriefJson: {
      smartVideoMix: {
        routingMode: 'smart_mix',
        budgetCapUsd: 15,
        rotationSummary: 'Balanced rotation',
      },
    },
  });
  await db.insert(schema.generationJobs).values([
    {
      userUid: USER_UID,
      projectId: project.id,
      stage: 'asset_generation',
      status: 'completed',
      progress: 100,
      providerName: 'studio_vault_fallback',
      modelName: 'fallback-visual',
      estimatedCostUsd: 0.01,
      actualCostUsd: 0,
      durationMs: 1200,
      checkpointJson: { attempt: 1, scenes: {} },
    },
    {
      userUid: USER_UID,
      projectId: project.id,
      stage: 'clip_generation',
      status: 'completed',
      progress: 100,
      providerName: 'ffmpeg_motion',
      modelName: 'ffmpeg-motion',
      estimatedCostUsd: 0.02,
      actualCostUsd: 0.01,
      durationMs: 800,
      checkpointJson: { attempt: 1, scenes: {} },
    },
  ]);

  const report = await transparency.getProjectProviderTransparency({
    projectId: project.id,
    userUid: USER_UID,
  });
  assert.equal(report.routingMode, 'smart_mix');
  assert.equal(report.stages.length, 2);
  assert.equal(report.totals.fallbackStageCount, 1);
  assert.equal(report.stages[0].fallbackUsed, true);
  assert.match(report.stages[0].selectedReason, /fallback/i);
  assert.ok(report.stages.every((stage) => stage.qualityTradeoff.length > 0));
  assert.ok(report.stages.every((stage) => stage.providerDetails.length > 0));
  assert.ok(report.configuredProviders.length > 0);
});

test('export presets build a compliance-checked publishing package', async () => {
  const project = await seedProject({
    finalVideoUrl: 'https://cdn.example.com/master.mp4',
    thumbnailUrl: '/assets/images/scene.jpg',
  });
  await seedCleanScene(project.id, 1);
  await db.insert(schema.generationJobs).values({
    userUid: USER_UID,
    projectId: project.id,
    stage: 'quality_assurance',
    status: 'completed',
    progress: 100,
  });
  const presets = await exportPresets.listExportPresets(USER_UID);
  assert.ok(presets.some((preset) => preset.platform === 'YouTube Shorts'));
  assert.ok(presets.some((preset) => preset.platform === 'TikTok'));

  const pkg = await exportPresets.buildExportPackage({
    projectId: project.id,
    userUid: USER_UID,
    presetId: 'youtube_shorts',
    saveToPublishingJob: true,
  });
  assert.equal(pkg.preset.platform, 'YouTube Shorts');
  assert.equal(pkg.format.aspectRatio, '9:16');
  assert.equal(pkg.captions.cueCount, 1);
  assert.ok(pkg.metadata.title.length > 0);
  assert.ok(pkg.compliance.checks.length >= 8);
  assert.equal(pkg.compliance.passed, true);
  assert.ok(pkg.savedPublishingJobId);
  const [savedJob] = await db
    .select()
    .from(schema.publishingJobs)
    .where(eq(schema.publishingJobs.id, pkg.savedPublishingJobId!));
  assert.equal(savedJob.platform, 'YouTube Shorts');
  assert.equal((savedJob.tagsJson as { export_ready?: boolean }).export_ready, true);
});

test('observability records structured events and raises repeated-error alerts', async () => {
  const project = await seedProject();
  for (let i = 0; i < 4; i += 1) {
    await observability.recordObservabilityEvent({
      level: 'error',
      category: 'render.test',
      message: `Synthetic failure ${i}`,
      requestId: 'req_test_123',
      projectId: project.id,
      userUid: USER_UID,
      latencyMs: 250,
      success: false,
      errorCode: 'TEST_FAIL',
    });
  }
  const overview = await observability.getObservabilityOverview({
    userUid: USER_UID,
    projectId: project.id,
  });
  assert.ok(overview.logs.length >= 4);
  assert.ok(
    overview.alerts.some(
      (alert) => alert.code === 'repeated_errors' && alert.count >= 4
    )
  );
  assert.equal(overview.metrics.averageRequestLatencyMs, 250);
  assert.equal(overview.logs[0].requestId, 'req_test_123');
});

test('automated quality review flags silent audio, clipping, black frames, subtitle overlap, and inconsistent details', async () => {
  const baseScene = {
    sceneNumber: 1,
    status: 'completed',
    title: 'Scene',
    visualDescription: 'Clean scene',
    imageUrl: '/assets/images/scene.jpg',
    videoClipUrl: null,
    audioClipUrl: createWavDataUri(0.4),
    captionCuesJson: [{ index: 1, text: 'Hello', startSec: 0, endSec: 2 }],
    durationSec: 6,
    errorMessage: null,
  };
  const report = qualityGate.evaluateQualityGate({
    liveAssets: true,
    scenes: [
      { ...baseScene, sceneNumber: 1, audioClipUrl: createWavDataUri(0) },
      { ...baseScene, sceneNumber: 2, audioClipUrl: createWavDataUri(1, true) },
      { ...baseScene, sceneNumber: 3, imageUrl: createPngDataUri(0) },
      {
        ...baseScene,
        sceneNumber: 4,
        captionCuesJson: [
          { index: 1, text: 'First', startSec: 0, endSec: 3 },
          { index: 2, text: 'Second', startSec: 2, endSec: 4 },
        ],
      },
      { ...baseScene, sceneNumber: 5, title: '   ' },
      { ...baseScene, sceneNumber: 5 },
    ],
  });
  const codes = report.issues.map((issue) => issue.code);
  assert.ok(codes.includes('silent_audio'));
  assert.ok(codes.includes('clipped_audio'));
  assert.ok(codes.includes('black_frame'));
  assert.ok(codes.includes('subtitle_overlap'));
  assert.ok(codes.includes('inconsistent_scene_details'));
  assert.equal(report.passed, false);
});

test('pipeline dashboard state includes job IDs and actionable errors for failed stages', async () => {
  const project = await seedProject({ status: 'failed', progress: 25 });
  await db.insert(schema.generationJobs).values([
    {
      userUid: USER_UID,
      projectId: project.id,
      stage: 'creative_brief',
      status: 'completed',
      progress: 100,
      providerName: 'storyframe_orchestrator',
      modelName: 'deterministic',
      durationMs: 1200,
    },
    {
      userUid: USER_UID,
      projectId: project.id,
      stage: 'script',
      status: 'failed',
      progress: 40,
      providerName: 'ollama_cloud',
      modelName: 'gpt-oss',
      durationMs: 3500,
      errorInfo: 'Provider timeout',
    },
  ]);
  const state = await pipeline.getProductionPipelineState({
    projectId: project.id,
    userUid: USER_UID,
  });
  assert.equal(state.failedStage, 'script');
  const scriptStage = state.stages.find((stage) => stage.stage === 'script');
  assert.ok(scriptStage);
  assert.ok(typeof scriptStage.jobId === 'number');
  assert.match(scriptStage.actionableError || '', /Retry this stage/i);
  assert.equal(scriptStage.providerName, 'ollama_cloud');
  assert.equal(scriptStage.elapsedMs, 3500);
});
