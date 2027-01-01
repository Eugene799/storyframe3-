import test, { after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { and, eq } from 'drizzle-orm';
import { startPostgresTestHarness, type PostgresTestHarness } from './postgres-test-harness.ts';

let harness: PostgresTestHarness;
let db: typeof import('../db/index.ts')['db'];
let createPool: typeof import('../db/index.ts')['createPool'];
let schema: typeof import('../db/schema.ts');
let pipeline: typeof import('./production-pipeline.ts');
let worker: typeof import('./production-worker.ts');
let qualityGate: typeof import('./production-quality-gate.ts');
let autoPublisher: typeof import('./auto-publisher.ts');
let creditLedger: typeof import('./credit-ledger.ts');

before(async () => {
  harness = await startPostgresTestHarness();
  ({ db, createPool } = await import('../db/index.ts'));
  schema = await import('../db/schema.ts');
  pipeline = await import('./production-pipeline.ts');
  worker = await import('./production-worker.ts');
  qualityGate = await import('./production-quality-gate.ts');
  autoPublisher = await import('./auto-publisher.ts');
  creditLedger = await import('./credit-ledger.ts');
});

const TEST_UID = 'test-director-pg';

function baseInput(overrides: Record<string, unknown> = {}) {
  return {
    userUid: TEST_UID,
    title: 'Durable Pipeline Test Production',
    prompt: 'A short documentary about durable stage checkpoints and background workers.',
    formatType: 'short_form' as const,
    generationMode: 'text_to_video' as const,
    targetDurationSec: 60,
    aspectRatio: '16:9' as const,
    visualStyle: 'Cinematic Documentary',
    qualityTier: 'fast_preview' as const,
    targetPlatform: 'YouTube',
    voiceName: 'Kore',
    generateLiveAssets: false,
    ...overrides,
  };
}

async function getStageJob(projectId: number, stage: string) {
  const [job] = await db
    .select()
    .from(schema.generationJobs)
    .where(
      and(
        eq(schema.generationJobs.projectId, projectId),
        eq(schema.generationJobs.stage, stage)
      )
    )
    .limit(1);
  assert.ok(job, `Expected generation job for stage ${stage}`);
  return job;
}

async function drainCompletedStages(projectId: number, count: number) {
  const stages: string[] = [];
  for (let index = 0; index < count; index += 1) {
    const result = await pipeline.drainNextProductionStage({
      projectId,
      userUid: TEST_UID,
    });
    assert.equal(result.processed, true, `Expected stage ${index + 1} to run`);
    assert.equal(result.status, 'completed', `Expected stage ${index + 1} to complete`);
    stages.push(result.stage!);
  }
  return stages;
}

async function finishProject(projectId: number) {
  const stages: string[] = [];
  for (let index = 0; index < 20; index += 1) {
    const result = await pipeline.drainNextProductionStage({
      projectId,
      userUid: TEST_UID,
    });
    if (!result.processed) break;
    if (result.status !== 'completed') break;
    stages.push(result.stage!);
  }
  return stages;
}

async function runWorkerForQueuedStages(expectedStages: number) {
  const logs: string[] = [];
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 30_000);
  try {
    const summary = await worker.runProductionWorker({
      pollIntervalMs: 25,
      maxStages: expectedStages,
      signal: controller.signal,
      onLog: (event) => {
        logs.push(event.message);
        if (event.message.includes(' -> failed') || event.message.startsWith('Worker iteration failed:')) {
          controller.abort();
        }
      },
    });
    return { summary, logs };
  } finally {
    clearTimeout(timeout);
  }
}

beforeEach(async () => {
  await harness.reset();
  await db.insert(schema.profiles).values({
    uid: TEST_UID,
    email: 'test-director@example.com',
    displayName: 'Test Director',
    planTier: 'studio_pro',
    creditsRemaining: 2500,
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

test('queueProductionPipeline queues 12 stages without draining and worker saves per-scene checkpoints', async () => {
  const queued = await pipeline.queueProductionPipeline(baseInput());

  assert.equal(queued.jobs.length, 12);
  assert.equal(queued.project.status, 'queued');
  assert.ok(queued.jobs.every((job) => job.status === 'queued'));
  const scenesBefore = await db.select().from(schema.scenes);
  assert.equal(scenesBefore.length, 0);

  const first = await worker.runProductionWorkerOnce();
  assert.equal(first.processed, true);
  assert.equal(first.stage, 'creative_brief');
  assert.equal(first.status, 'completed');

  const remaining = await finishProject(queued.project.id);
  assert.equal(remaining.length, 11);
  assert.equal(remaining[remaining.length - 1], 'export');

  const state = await pipeline.getProductionPipelineState({
    projectId: queued.project.id,
    userUid: TEST_UID,
  });
  assert.equal(state.project.status, 'completed');
  assert.equal(state.project.progress, 100);
  assert.equal(state.failedStage, null);
  assert.ok(state.stages.every((stage) => stage.status === 'completed'));
  assert.equal(state.totalProgress, 100);

  const sceneRows = await db.select().from(schema.scenes);
  const sceneCount = sceneRows.length;
  assert.ok(sceneCount > 0);
  assert.equal(state.project.actualCostUsd, state.totalCostUsd);
  assert.equal(
    state.totalDurationMs,
    state.jobs.reduce((sum, job) => sum + Number(job.durationMs || 0), 0)
  );

  const scenePlanStage = state.stages.find((item) => item.stage === 'scene_plan');
  assert.ok(scenePlanStage);
  assert.equal(scenePlanStage.totalScenes, sceneCount);
  assert.equal(scenePlanStage.sceneCheckpoints.length, sceneCount);
  assert.ok(scenePlanStage.sceneCheckpoints.every((scene) => scene.status === 'planned'));

  for (const stageName of [
    'asset_generation',
    'voiceover_generation',
    'clip_generation',
    'quality_assurance',
  ]) {
    const stage = state.stages.find((item) => item.stage === stageName);
    assert.ok(stage, `Expected stage ${stageName}`);
    assert.equal(stage.totalScenes, sceneCount);
    assert.equal(stage.completedScenes, sceneCount);
    assert.equal(stage.sceneCheckpoints.length, sceneCount);
    assert.ok(stage.sceneCheckpoints.every((scene) => scene.status === 'completed'));
  }

  const assetJob = await getStageJob(queued.project.id, 'asset_generation');
  const assetCheckpoint = assetJob.checkpointJson as {
    attempt: number;
    progress: number;
    accumulatedDurationMs: number;
    scenes: Record<
      string,
      { sceneNumber: number; status: string; imageUrl?: string; providerUsed?: string }
    >;
  };
  assert.equal(assetCheckpoint.attempt, 1);
  assert.equal(assetCheckpoint.progress, 100);
  assert.equal(assetJob.progress, 100);
  assert.equal(assetJob.durationMs, assetCheckpoint.accumulatedDurationMs);
  assert.equal(Object.keys(assetCheckpoint.scenes).length, sceneCount);
  assert.ok(
    Object.values(assetCheckpoint.scenes).every(
      (scene) =>
        scene.status === 'completed' &&
        typeof scene.imageUrl === 'string' &&
        scene.imageUrl.length > 0 &&
        scene.providerUsed === 'studio_vault_fallback'
    )
  );
});

test('background worker drains a queued pipeline to completion', async () => {
  const queued = await pipeline.queueProductionPipeline(baseInput());
  assert.equal(queued.project.status, 'queued');
  assert.ok(queued.jobs.every((job) => job.status === 'queued'));

  const { summary, logs } = await runWorkerForQueuedStages(pipeline.PIPELINE_STAGE_ORDER.length);
  assert.equal(summary.processedStages, pipeline.PIPELINE_STAGE_ORDER.length, logs.join('\n'));
  assert.equal(
    logs.filter((message) => message.startsWith('Public YouTube retention cleanup:')).length,
    1
  );
  assert.equal(
    logs.filter((message) => message.endsWith('-> completed')).length,
    pipeline.PIPELINE_STAGE_ORDER.length
  );

  const state = await pipeline.getProductionPipelineState({
    projectId: queued.project.id,
    userUid: TEST_UID,
  });
  assert.equal(state.project.status, 'completed');
  assert.equal(state.project.progress, 100);
  assert.equal(state.failedStage, null);
  const completedBrief = state.project.creativeBriefJson as {
    globalStyle?: unknown;
    sceneAudioCues?: Array<{ sceneNumber: number; audioCue: string }>;
  };
  assert.ok(completedBrief.globalStyle);
  assert.ok(Array.isArray(completedBrief.sceneAudioCues));
  assert.ok(
    completedBrief.sceneAudioCues.every(
      (cue) => Number.isInteger(cue.sceneNumber) && typeof cue.audioCue === 'string'
    )
  );
  assert.deepEqual(
    state.stages.map((stage) => stage.stage),
    [...pipeline.PIPELINE_STAGE_ORDER]
  );
  assert.ok(state.stages.every((stage) => stage.status === 'completed'));
});

test('Autopilot pipeline waits for the background worker instead of competing for stage claims', async () => {
  const controller = new AbortController();
  const workerPromise = worker.runProductionWorker({
    pollIntervalMs: 25,
    maxStages: pipeline.PIPELINE_STAGE_ORDER.length,
    signal: controller.signal,
  });

  const result = await pipeline.executeMultiAgentProductionPipeline(
    baseInput(),
    { executionMode: 'background_worker' }
  );
  const summary = await workerPromise;

  assert.equal(summary.processedStages, pipeline.PIPELINE_STAGE_ORDER.length);
  assert.equal(result.project.status, 'completed');
  const state = await pipeline.getProductionPipelineState({
    projectId: result.project.id,
    userUid: TEST_UID,
  });
  assert.equal(state.failedStage, null);
  assert.ok(state.stages.every((stage) => stage.status === 'completed'));
});

test('background worker backfills legacy input and fails closed when no live visual provider is configured', async () => {
  const queued = await pipeline.queueProductionPipeline(
    baseInput({ title: 'Legacy Project Without Pipeline Input' })
  );
  await db
    .update(schema.projects)
    .set({
      creativeBriefJson: { legacyNote: 'created before pipeline input was saved' },
    })
    .where(eq(schema.projects.id, queued.project.id));

  const { summary, logs } = await runWorkerForQueuedStages(pipeline.PIPELINE_STAGE_ORDER.length);
  const assetGenerationIndex = pipeline.PIPELINE_STAGE_ORDER.indexOf('asset_generation');
  assert.equal(summary.processedStages, assetGenerationIndex + 1, logs.join('\n'));
  assert.equal(
    logs.filter((line) => line.endsWith(' -> completed')).length,
    assetGenerationIndex,
    logs.join('\n')
  );
  assert.ok(
    logs.some((line) => line.includes('No scene-relevant image provider succeeded')),
    logs.join('\n')
  );

  const state = await pipeline.getProductionPipelineState({
    projectId: queued.project.id,
    userUid: TEST_UID,
  });
  assert.equal(state.project.status, 'failed');
  assert.equal(state.failedStage, 'asset_generation');
  assert.ok(
    state.stages.some(
      (stage) => stage.stage === 'asset_generation' && stage.status === 'failed'
    )
  );

  const [projectRow] = await db
    .select()
    .from(schema.projects)
    .where(eq(schema.projects.id, queued.project.id));
  const brief = projectRow.creativeBriefJson as {
    legacyNote?: string;
    pipelineInput?: Record<string, unknown>;
  };
  assert.equal(brief.legacyNote, 'created before pipeline input was saved');
  assert.deepEqual(brief.pipelineInput, {
    userUid: TEST_UID,
    title: 'Legacy Project Without Pipeline Input',
    prompt: baseInput().prompt,
    formatType: 'short_form',
    generationMode: 'text_to_video',
    targetDurationSec: 60,
    aspectRatio: '16:9',
    visualStyle: 'Cinematic Documentary',
    qualityTier: 'fast_preview',
    targetPlatform: 'YouTube',
    voiceName: 'Kore',
    visualPacing: 'MEDIUM',
    sceneMotionMode: 'hybrid_hero',
    generateLiveAssets: true,
  });
});

test('retryProductionStage requeues a failed stage and resumes from its partial scene checkpoint', async () => {
  const queued = await pipeline.queueProductionPipeline(baseInput());
  const firstFour = await drainCompletedStages(queued.project.id, 4);
  assert.deepEqual(firstFour, [
    'creative_brief',
    'script',
    'storyboard',
    'scene_plan',
  ]);

  const stateBefore = await pipeline.getProductionPipelineState({
    projectId: queued.project.id,
    userUid: TEST_UID,
  });
  const firstStageBefore = stateBefore.stages.find(
    (stage) => stage.stage === 'creative_brief'
  )!;
  const sceneCount = (await db.select().from(schema.scenes)).length;
  assert.ok(sceneCount > 0);

  const assetJob = await getStageJob(queued.project.id, 'asset_generation');
  const baseCheckpoint = assetJob.checkpointJson as Record<string, unknown>;
  const failedCheckpoint = {
    ...baseCheckpoint,
    attempt: 1,
    accumulatedDurationMs: 1234,
    costUsd: 0.5,
    progress: 10,
    lease: null,
    error: 'Simulated provider outage',
    scenes: {
      '1': {
        sceneNumber: 1,
        status: 'completed',
        providerUsed: 'simulated_provider',
        modelUsed: 'simulated-model',
        imageUrl: '/simulated-scene-1.jpg',
        costUsd: 0.5,
      },
    },
  };
  await db
    .update(schema.generationJobs)
    .set({
      status: 'failed',
      errorInfo: 'Simulated provider outage',
      checkpointJson: failedCheckpoint,
      durationMs: 1234,
      actualCostUsd: 0.5,
      updatedAt: new Date(),
    })
    .where(eq(schema.generationJobs.id, assetJob.id));
  await db
    .update(schema.projects)
    .set({ status: 'failed', updatedAt: new Date() })
    .where(eq(schema.projects.id, queued.project.id));

  const retried = await pipeline.retryProductionStage({
    projectId: queued.project.id,
    userUid: TEST_UID,
  });
  const retriedAsset = retried.stages.find(
    (stage) => stage.stage === 'asset_generation'
  )!;
  assert.equal(retriedAsset.status, 'queued');
  assert.equal(retriedAsset.retryCount, 1);
  assert.equal(retriedAsset.completedScenes, 1);
  assert.equal(retried.project.status, 'generating_assets');
  assert.equal(retried.failedStage, null);

  const firstStageAfter = retried.stages.find(
    (stage) => stage.stage === 'creative_brief'
  )!;
  assert.equal(firstStageAfter.status, 'completed');
  assert.equal(firstStageAfter.durationMs, firstStageBefore.durationMs);
  assert.equal(firstStageAfter.attempt, firstStageBefore.attempt);

  const retriedResult = await pipeline.drainNextProductionStage({
    projectId: queued.project.id,
    userUid: TEST_UID,
  });
  assert.equal(retriedResult.processed, true);
  assert.equal(retriedResult.stage, 'asset_generation');
  assert.equal(retriedResult.status, 'completed');

  const assetDone = await getStageJob(queued.project.id, 'asset_generation');
  const doneCheckpoint = assetDone.checkpointJson as {
    attempt: number;
    accumulatedDurationMs: number;
    costUsd: number;
    scenes: Record<
      string,
      { status: string; providerUsed?: string; imageUrl?: string }
    >;
  };
  assert.equal(assetDone.status, 'completed');
  assert.equal(assetDone.retryCount, 1);
  assert.equal(doneCheckpoint.attempt, 2);
  assert.ok(doneCheckpoint.accumulatedDurationMs >= 1234);
  assert.ok(assetDone.durationMs >= 1234);
  assert.ok(doneCheckpoint.costUsd >= 0.5);
  assert.equal(Object.keys(doneCheckpoint.scenes).length, sceneCount);
  assert.ok(
    Object.values(doneCheckpoint.scenes).every((scene) => scene.status === 'completed')
  );
  assert.equal(doneCheckpoint.scenes['1'].providerUsed, 'simulated_provider');
  assert.equal(doneCheckpoint.scenes['1'].imageUrl, '/simulated-scene-1.jpg');

  const remainingStages = await finishProject(queued.project.id);
  assert.equal(remainingStages[0], 'voiceover_generation');
  assert.equal(remainingStages[remainingStages.length - 1], 'export');

  const finalState = await pipeline.getProductionPipelineState({
    projectId: queued.project.id,
    userUid: TEST_UID,
  });
  assert.equal(finalState.project.status, 'completed');
  assert.ok(finalState.stages.every((stage) => stage.status === 'completed'));
});

test('retrying an earlier failed stage after later stages completed finalizes the project at 100%', async () => {
  const queued = await pipeline.queueProductionPipeline(baseInput());
  const completedStages = await finishProject(queued.project.id);
  assert.equal(completedStages.length, pipeline.PIPELINE_STAGE_ORDER.length);
  assert.equal(completedStages[completedStages.length - 1], 'export');

  const qaJobBefore = await getStageJob(queued.project.id, 'quality_assurance');
  const qaCheckpoint = qaJobBefore.checkpointJson as Record<string, unknown>;
  const failureMessage = 'Simulated earlier stage failure after later stages completed.';
  await db
    .update(schema.generationJobs)
    .set({
      status: 'failed',
      errorInfo: failureMessage,
      checkpointJson: {
        ...qaCheckpoint,
        lease: null,
        progress: 50,
        error: failureMessage,
      },
      updatedAt: new Date(),
    })
    .where(eq(schema.generationJobs.id, qaJobBefore.id));
  await db
    .update(schema.projects)
    .set({ status: 'failed', progress: 80, updatedAt: new Date() })
    .where(eq(schema.projects.id, queued.project.id));

  const laterJobsBeforeRetry = await db
    .select()
    .from(schema.generationJobs)
    .where(eq(schema.generationJobs.projectId, queued.project.id));
  assert.ok(
    laterJobsBeforeRetry
      .filter((job) => job.stage === 'final_rendering' || job.stage === 'export')
      .every((job) => job.status === 'completed')
  );

  const retried = await pipeline.retryProductionStage({
    projectId: queued.project.id,
    userUid: TEST_UID,
  });
  assert.equal(retried.failedStage, null);
  assert.equal(
    retried.stages.find((stage) => stage.stage === 'quality_assurance')!.status,
    'queued'
  );

  const retryResult = await pipeline.drainNextProductionStage({
    projectId: queued.project.id,
    userUid: TEST_UID,
  });
  assert.equal(retryResult.processed, true);
  assert.equal(retryResult.stage, 'quality_assurance');
  assert.equal(retryResult.status, 'completed');

  const finalState = await pipeline.getProductionPipelineState({
    projectId: queued.project.id,
    userUid: TEST_UID,
  });
  assert.equal(finalState.project.status, 'completed');
  assert.equal(finalState.project.progress, 100);
  assert.equal(finalState.totalProgress, 100);
  assert.equal(finalState.failedStage, null);
  assert.equal(finalState.stages.length, pipeline.PIPELINE_STAGE_ORDER.length);
  assert.ok(finalState.stages.every((stage) => stage.status === 'completed'));

  const finalJobs = await db
    .select()
    .from(schema.generationJobs)
    .where(eq(schema.generationJobs.projectId, queued.project.id));
  assert.equal(finalJobs.length, pipeline.PIPELINE_STAGE_ORDER.length);
  assert.ok(finalJobs.every((job) => job.status === 'completed'));
  const finalQa = finalJobs.find((job) => job.stage === 'quality_assurance')!;
  assert.equal(finalQa.retryCount, 1);
});

test('cancelProductionPipeline keeps completed stages and blocks further worker draining', async () => {
  const queued = await pipeline.queueProductionPipeline(baseInput());
  await drainCompletedStages(queued.project.id, 3);

  const cancelled = await pipeline.cancelProductionPipeline({
    projectId: queued.project.id,
    userUid: TEST_UID,
  });
  assert.equal(cancelled.project.status, 'cancelled');
  const statusByStage = Object.fromEntries(
    cancelled.stages.map((stage) => [stage.stage, stage.status])
  );
  assert.equal(statusByStage.creative_brief, 'completed');
  assert.equal(statusByStage.script, 'completed');
  assert.equal(statusByStage.storyboard, 'completed');
  for (const stage of pipeline.PIPELINE_STAGE_ORDER.slice(3)) {
    assert.equal(statusByStage[stage], 'cancelled', `Stage ${stage} should be cancelled`);
  }

  const afterCancel = await pipeline.drainNextProductionStage({
    projectId: queued.project.id,
    userUid: TEST_UID,
  });
  assert.equal(afterCancel.processed, false);

  const workerResult = await worker.runProductionWorkerOnce();
  assert.equal(workerResult.processed, false);

  const state = await pipeline.getProductionPipelineState({
    projectId: queued.project.id,
    userUid: TEST_UID,
  });
  assert.equal(state.project.status, 'cancelled');
  assert.equal(
    state.stages.find((stage) => stage.stage === 'scene_plan')!.status,
    'cancelled'
  );
  assert.equal(
    state.stages.find((stage) => stage.stage === 'creative_brief')!.status,
    'completed'
  );
});

test('resumeProductionPipeline requeues cancelled stages and returns before the worker drains', async () => {
  const queued = await pipeline.queueProductionPipeline(baseInput());
  await drainCompletedStages(queued.project.id, 4);
  const cancelled = await pipeline.cancelProductionPipeline({
    projectId: queued.project.id,
    userUid: TEST_UID,
  });
  assert.equal(cancelled.project.status, 'cancelled');

  const resumed = await pipeline.resumeProductionPipeline({
    projectId: queued.project.id,
    userUid: TEST_UID,
  });
  assert.equal(resumed.project.status, 'generating_assets');
  assert.equal(resumed.failedStage, null);
  const statusByStage = Object.fromEntries(
    resumed.stages.map((stage) => [stage.stage, stage.status])
  );
  assert.equal(statusByStage.creative_brief, 'completed');
  assert.equal(statusByStage.scene_plan, 'completed');
  assert.equal(statusByStage.asset_generation, 'queued');
  assert.equal(statusByStage.voiceover_generation, 'queued');
  assert.equal(statusByStage.export, 'queued');

  const nextResult = await pipeline.drainNextProductionStage({
    projectId: queued.project.id,
    userUid: TEST_UID,
  });
  assert.equal(nextResult.processed, true);
  assert.equal(nextResult.stage, 'asset_generation');
  assert.equal(nextResult.status, 'completed');

  await finishProject(queued.project.id);
  const finalState = await pipeline.getProductionPipelineState({
    projectId: queued.project.id,
    userUid: TEST_UID,
  });
  assert.equal(finalState.project.status, 'completed');
  assert.ok(finalState.stages.every((stage) => stage.status === 'completed'));
});

test('recoverExpiredPipelineLeases ignores active leases and requeues stale running stages', async () => {
  const queued = await pipeline.queueProductionPipeline(baseInput());
  await drainCompletedStages(queued.project.id, 4);
  const sceneCount = (await db.select().from(schema.scenes)).length;
  assert.ok(sceneCount > 0);

  const assetJob = await getStageJob(queued.project.id, 'asset_generation');
  const baseCheckpoint = assetJob.checkpointJson as Record<string, unknown>;
  const now = Date.now();
  const activeCheckpoint = {
    ...baseCheckpoint,
    attempt: 1,
    accumulatedDurationMs: 777,
    costUsd: 0.25,
    progress: 10,
    lease: {
      workerId: 'crashed-worker',
      attempt: 1,
      startedAt: new Date(now - 120_000).toISOString(),
      expiresAt: new Date(now + 60_000).toISOString(),
    },
    error: null,
    scenes: {
      '1': {
        sceneNumber: 1,
        status: 'completed',
        providerUsed: 'simulated_provider',
        modelUsed: 'simulated-model',
        imageUrl: '/simulated-scene-1.jpg',
        costUsd: 0.25,
      },
    },
  };
  await db
    .update(schema.generationJobs)
    .set({
      status: 'running',
      checkpointJson: activeCheckpoint,
      durationMs: 777,
      actualCostUsd: 0.25,
      updatedAt: new Date(),
    })
    .where(eq(schema.generationJobs.id, assetJob.id));
  await db
    .update(schema.projects)
    .set({ status: 'generating_assets', updatedAt: new Date() })
    .where(eq(schema.projects.id, queued.project.id));

  const activeRecovered = await pipeline.recoverExpiredPipelineLeases(queued.project.id);
  assert.equal(activeRecovered.length, 0);
  const stillRunning = await getStageJob(queued.project.id, 'asset_generation');
  assert.equal(stillRunning.status, 'running');

  const staleCheckpoint = {
    ...activeCheckpoint,
    lease: {
      ...activeCheckpoint.lease,
      expiresAt: new Date(now - 30_000).toISOString(),
    },
  };
  await db
    .update(schema.generationJobs)
    .set({ checkpointJson: staleCheckpoint, updatedAt: new Date() })
    .where(eq(schema.generationJobs.id, assetJob.id));

  const recovered = await pipeline.recoverExpiredPipelineLeases(queued.project.id);
  assert.equal(recovered.length, 1);
  assert.equal(recovered[0].jobId, assetJob.id);
  assert.equal(recovered[0].stage, 'asset_generation');

  const requeued = await getStageJob(queued.project.id, 'asset_generation');
  const requeuedCheckpoint = requeued.checkpointJson as {
    lease: unknown;
    accumulatedDurationMs: number;
    costUsd: number;
    scenes: Record<string, { status: string; providerUsed?: string }>;
  };
  assert.equal(requeued.status, 'queued');
  assert.equal(requeued.retryCount, 1);
  assert.equal(requeued.errorInfo, 'Recovered after worker lease expired.');
  assert.equal(requeuedCheckpoint.lease, null);
  assert.equal(requeuedCheckpoint.accumulatedDurationMs, 777);
  assert.equal(requeuedCheckpoint.costUsd, 0.25);
  assert.equal(requeuedCheckpoint.scenes['1'].status, 'completed');
  assert.equal(requeuedCheckpoint.scenes['1'].providerUsed, 'simulated_provider');

  const recoveredResult = await pipeline.drainNextProductionStage({
    projectId: queued.project.id,
    userUid: TEST_UID,
  });
  assert.equal(recoveredResult.processed, true);
  assert.equal(recoveredResult.recoveredLeaseCount, 0);
  assert.equal(recoveredResult.stage, 'asset_generation');
  assert.equal(recoveredResult.status, 'completed');

  const completed = await getStageJob(queued.project.id, 'asset_generation');
  const completedCheckpoint = completed.checkpointJson as {
    attempt: number;
    accumulatedDurationMs: number;
    scenes: Record<string, { status: string; providerUsed?: string }>;
  };
  assert.equal(completed.status, 'completed');
  assert.equal(completed.retryCount, 1);
  assert.equal(completedCheckpoint.attempt, 2);
  assert.ok(completedCheckpoint.accumulatedDurationMs >= 777);
  assert.equal(completedCheckpoint.scenes['1'].providerUsed, 'simulated_provider');
  assert.equal(Object.keys(completedCheckpoint.scenes).length, sceneCount);

  await finishProject(queued.project.id);
  const finalState = await pipeline.getProductionPipelineState({
    projectId: queued.project.id,
    userUid: TEST_UID,
  });
  assert.equal(finalState.project.status, 'completed');
  assert.ok(finalState.stages.every((stage) => stage.status === 'completed'));
});

test('worker recovers an expired lease and takes over the stale stage', async () => {
  const queued = await pipeline.queueProductionPipeline(baseInput());
  await drainCompletedStages(queued.project.id, 4);
  const assetJob = await getStageJob(queued.project.id, 'asset_generation');
  const now = Date.now();
  const staleCheckpoint = {
    ...(assetJob.checkpointJson as Record<string, unknown>),
    attempt: 1,
    accumulatedDurationMs: 333,
    costUsd: 0.12,
    progress: 10,
    lease: {
      workerId: 'stale-worker',
      attempt: 1,
      startedAt: new Date(now - 300_000).toISOString(),
      expiresAt: new Date(now - 60_000).toISOString(),
    },
    error: null,
    scenes: {
      '1': {
        sceneNumber: 1,
        status: 'completed',
        providerUsed: 'simulated_provider',
        modelUsed: 'simulated-model',
        imageUrl: '/simulated-scene-1.jpg',
        costUsd: 0.12,
      },
    },
  };
  await db
    .update(schema.generationJobs)
    .set({
      status: 'running',
      checkpointJson: staleCheckpoint,
      durationMs: 333,
      actualCostUsd: 0.12,
      updatedAt: new Date(),
    })
    .where(eq(schema.generationJobs.id, assetJob.id));
  await db
    .update(schema.projects)
    .set({ status: 'generating_assets', updatedAt: new Date() })
    .where(eq(schema.projects.id, queued.project.id));

  const takeover = await worker.runProductionWorkerOnce();
  assert.equal(takeover.processed, true);
  assert.equal(takeover.recoveredLeaseCount, 1);
  assert.equal(takeover.stage, 'asset_generation');
  assert.equal(takeover.status, 'completed');

  const finished = await getStageJob(queued.project.id, 'asset_generation');
  assert.equal(finished.status, 'completed');
  assert.equal(finished.retryCount, 1);
  const finishedCheckpoint = finished.checkpointJson as {
    attempt: number;
    lease: unknown;
    scenes: Record<string, { status: string; providerUsed?: string }>;
  };
  assert.equal(finishedCheckpoint.attempt, 2);
  assert.equal(finishedCheckpoint.lease, null);
  assert.equal(finishedCheckpoint.scenes['1'].providerUsed, 'simulated_provider');
  assert.ok(Object.keys(finishedCheckpoint.scenes).length > 1);
  assert.ok(Object.values(finishedCheckpoint.scenes).every((scene) => scene.status === 'completed'));
});

test('stage lease guard prevents stale work after lease ownership is lost', () => {
  const guard = pipeline.createStageLeaseGuard('asset_generation');
  assert.doesNotThrow(() => guard.assertOwned());
  guard.markLost();
  assert.throws(() => guard.assertOwned(), /lost its worker lease; stopping stale work/);
});

test('lease heartbeat skips a tick while the previous renewal is still in flight', async () => {
  let calls = 0;
  let release: (() => void) | undefined;
  const heartbeat = pipeline.createNonOverlappingLeaseHeartbeat(
    () => new Promise<void>((resolve) => {
      calls += 1;
      release = resolve;
    })
  );

  const first = heartbeat();
  await Promise.resolve();
  await heartbeat();
  assert.equal(calls, 1);

  release?.();
  await first;
  const second = heartbeat();
  assert.equal(calls, 2);
  release?.();
  await second;
});

test('lease heartbeat renewal extends a running stage lease in PostgreSQL', async () => {
  const queued = await pipeline.queueProductionPipeline(baseInput());
  const scriptJob = await getStageJob(queued.project.id, 'script');
  const { renewStageLease, PIPELINE_LEASE_MS } = await import('./production-pipeline.ts');
  const startedAtMs = Date.now() - 120_000;
  const initialCheckpoint = {
    ...(scriptJob.checkpointJson as Record<string, unknown>),
    attempt: 1,
    progress: 42,
    costUsd: 1.23,
    sceneCheckpoints: [{ sceneIndex: 2, status: 'completed', assetId: 'preserve-me' }],
    lease: {
      workerId: 'heartbeat-worker',
      attempt: 1,
      startedAt: new Date(startedAtMs).toISOString(),
      expiresAt: new Date(startedAtMs + PIPELINE_LEASE_MS).toISOString(),
    },
        error: null,
  };
  const initialLeaseExpiresAt = initialCheckpoint.lease.expiresAt;
  await db
    .update(schema.generationJobs)
    .set({ status: 'running', checkpointJson: initialCheckpoint, updatedAt: new Date() })
    .where(eq(schema.generationJobs.id, scriptJob.id));

  const checkpoint = initialCheckpoint as unknown as Parameters<typeof renewStageLease>[0]['checkpoint'];
  const renewalStartedAt = Date.now();
  const renewed = await renewStageLease({
    jobId: scriptJob.id,
    workerId: 'heartbeat-worker',
    attempt: 1,
    attemptStartedAt: startedAtMs,
    checkpoint,
  });
  const renewalFinishedAt = Date.now();
  assert.equal(renewed, true);

  const refreshedJob = await getStageJob(queued.project.id, 'script');
  const refreshedCheckpoint = refreshedJob.checkpointJson as {
    attempt: number;
    progress: number;
    costUsd: number;
    sceneCheckpoints: Array<{ sceneIndex: number; status: string; assetId: string }>;
    lease: { workerId: string; attempt: number; expiresAt: string };
  };
  assert.equal(refreshedJob.status, 'running');
  assert.equal(refreshedCheckpoint.attempt, 1);
  assert.equal(refreshedCheckpoint.progress, 42);
  assert.equal(refreshedCheckpoint.costUsd, 1.23);
  assert.deepEqual(refreshedCheckpoint.sceneCheckpoints, [
    { sceneIndex: 2, status: 'completed', assetId: 'preserve-me' },
  ]);
  assert.equal(refreshedCheckpoint.lease.workerId, 'heartbeat-worker');
  assert.equal(refreshedCheckpoint.lease.attempt, 1);
  const renewedExpiresAt = Date.parse(refreshedCheckpoint.lease.expiresAt);
  assert.ok(
    renewedExpiresAt > Date.parse(initialLeaseExpiresAt) + PIPELINE_LEASE_MS - 120_000
  );
  assert.ok(renewedExpiresAt >= renewalStartedAt + PIPELINE_LEASE_MS - 1000);
  assert.ok(renewedExpiresAt <= renewalFinishedAt + PIPELINE_LEASE_MS + 1000);

  const checkpointBeforeStale = structuredClone(refreshedJob.checkpointJson);
  const staleCheckpoint = structuredClone(
    refreshedCheckpoint
  ) as unknown as Parameters<typeof renewStageLease>[0]['checkpoint'];
  const staleRenewed = await renewStageLease({
    jobId: scriptJob.id,
    workerId: 'heartbeat-worker',
    attempt: 2,
    attemptStartedAt: startedAtMs,
    checkpoint: staleCheckpoint,
  });
  assert.equal(staleRenewed, false);
  const afterStale = await getStageJob(queued.project.id, 'script');
  assert.deepEqual(afterStale.checkpointJson, checkpointBeforeStale);
});

test('stage failure marks job and project failed, refunds queued credits once, and retries stay free', async () => {
  const initialCredits = 2500;
  const creditsRequired = creditLedger.estimateOperationCreditCost({
    operation: 'create_project',
    qualityTier: 'fast_preview',
    sceneCount: 10,
  });
  const ledger = await creditLedger.checkAndDeductCredits({
    userUid: TEST_UID,
    creditsRequired,
    operationType: 'create_project',
  });
  assert.equal(ledger.creditsDeducted, creditsRequired);
  assert.equal(ledger.balanceAfter, initialCredits - creditsRequired);

  const queued = await pipeline.queueProductionPipeline(
    baseInput({ title: 'Credits failure test' }),
    {
      billing: {
        creditsDeducted: ledger.creditsDeducted,
        operationType: 'create_project',
      },
    }
  );
  assert.equal(queued.project.status, 'queued');
  const queuedBilling = (
    queued.project.creativeBriefJson as {
      pipelineBilling?: { creditsDeducted: number; refunded: boolean };
    }
  ).pipelineBilling!;
  assert.equal(queuedBilling.creditsDeducted, creditsRequired);
  assert.equal(queuedBilling.refunded, false);

  await drainCompletedStages(queued.project.id, 9);
  const sceneRows = await db
    .select()
    .from(schema.scenes)
    .orderBy(schema.scenes.sceneNumber);
  assert.ok(sceneRows.length > 0);
  const firstScene = sceneRows[0];
  await db
    .update(schema.scenes)
    .set({ imageUrl: null, captionCuesJson: [] })
    .where(eq(schema.scenes.id, firstScene.id));

  async function getCreditState() {
    const [profile] = await db
      .select({ creditsRemaining: schema.profiles.creditsRemaining })
      .from(schema.profiles)
      .where(eq(schema.profiles.uid, TEST_UID));
    const rows = (await db
      .select()
      .from(schema.creditTransactions)
      .where(eq(schema.creditTransactions.userUid, TEST_UID))).sort(
      (a, b) => a.id - b.id
    );
    return {
      creditsRemaining: profile.creditsRemaining,
      rows,
      refunds: rows.filter((row) => row.operationType === 'refund_create_project'),
    };
  }

  const failed = await pipeline.drainNextProductionStage({
    projectId: queued.project.id,
    userUid: TEST_UID,
  });
  assert.equal(failed.processed, true);
  assert.equal(failed.stage, 'quality_assurance');
  assert.equal(failed.status, 'failed');

  const failedJob = await getStageJob(queued.project.id, 'quality_assurance');
  assert.equal(failedJob.status, 'failed');
  assert.match(failedJob.errorInfo || '', /Quality gate failed/);
  const [failedProject] = await db
    .select()
    .from(schema.projects)
    .where(eq(schema.projects.id, queued.project.id));
  assert.equal(failedProject.status, 'failed');
  const failedBilling = (
    failedProject.creativeBriefJson as {
      pipelineBilling?: { refunded?: boolean; refundedCredits?: number };
    }
  ).pipelineBilling!;
  assert.equal(failedBilling.refunded, true);
  assert.equal(failedBilling.refundedCredits, creditsRequired);

  const afterFirstFailure = await getCreditState();
  assert.equal(afterFirstFailure.creditsRemaining, initialCredits);
  assert.equal(afterFirstFailure.rows.length, 2);
  assert.equal(afterFirstFailure.refunds.length, 1);
  assert.equal(afterFirstFailure.refunds[0].creditsDelta, creditsRequired);
  assert.equal(afterFirstFailure.refunds[0].balanceAfter, initialCredits);
  assert.equal(afterFirstFailure.refunds[0].projectId, queued.project.id);

  const retriedFailed = await pipeline.retryProductionStage({
    projectId: queued.project.id,
    userUid: TEST_UID,
  });
  assert.equal(retriedFailed.failedStage, null);
  assert.equal(
    retriedFailed.stages.find((stage) => stage.stage === 'quality_assurance')!.status,
    'queued'
  );
  const failedAgain = await pipeline.drainNextProductionStage({
    projectId: queued.project.id,
    userUid: TEST_UID,
  });
  assert.equal(failedAgain.processed, true);
  assert.equal(failedAgain.stage, 'quality_assurance');
  assert.equal(failedAgain.status, 'failed');

  const afterSecondFailure = await getCreditState();
  assert.equal(afterSecondFailure.creditsRemaining, initialCredits);
  assert.equal(afterSecondFailure.rows.length, 2);
  assert.equal(afterSecondFailure.refunds.length, 1);

  await db
    .update(schema.scenes)
    .set({
      imageUrl: '/assets/images/scene_fixed.jpg',
      captionCuesJson: [{ index: 1, text: firstScene.narrationText, startSec: 0, endSec: 1 }],
    })
    .where(eq(schema.scenes.id, firstScene.id));
  const retriedSuccess = await pipeline.retryProductionStage({
    projectId: queued.project.id,
    userUid: TEST_UID,
  });
  assert.equal(retriedSuccess.failedStage, null);
  const qaCompleted = await pipeline.drainNextProductionStage({
    projectId: queued.project.id,
    userUid: TEST_UID,
  });
  assert.equal(qaCompleted.processed, true);
  assert.equal(qaCompleted.stage, 'quality_assurance');
  assert.equal(qaCompleted.status, 'completed');

  const remainingStages = await finishProject(queued.project.id);
  assert.deepEqual(remainingStages, ['final_rendering', 'export']);
  const finalState = await pipeline.getProductionPipelineState({
    projectId: queued.project.id,
    userUid: TEST_UID,
  });
  assert.equal(finalState.project.status, 'completed');

  const afterRetrySuccess = await getCreditState();
  assert.equal(afterRetrySuccess.creditsRemaining, initialCredits);
  assert.equal(afterRetrySuccess.rows.length, 2);
  assert.equal(afterRetrySuccess.refunds.length, 1);
});

test('concurrent pipeline failure refunds deduct once even when failures race', async () => {
  const initialCredits = 2500;
  const creditsRequired = creditLedger.estimateOperationCreditCost({
    operation: 'create_project',
    qualityTier: 'fast_preview',
    sceneCount: 10,
  });
  const ledger = await creditLedger.checkAndDeductCredits({
    userUid: TEST_UID,
    creditsRequired,
    operationType: 'create_project',
  });
  const queued = await pipeline.queueProductionPipeline(
    baseInput({ title: 'Concurrent refund test' }),
    {
      billing: {
        creditsDeducted: ledger.creditsDeducted,
        operationType: 'create_project',
      },
    }
  );
  await db
    .update(schema.projects)
    .set({ status: 'failed', updatedAt: new Date() })
    .where(eq(schema.projects.id, queued.project.id));

  const { refundPipelineBillingOnce } = await import('./production-pipeline.ts');
  await Promise.all([
    refundPipelineBillingOnce(queued.project.id, TEST_UID, 'quality_assurance', 'Concurrent failure A'),
    refundPipelineBillingOnce(queued.project.id, TEST_UID, 'final_rendering', 'Concurrent failure B'),
  ]);

  const [profile] = await db
    .select({ creditsRemaining: schema.profiles.creditsRemaining })
    .from(schema.profiles)
    .where(eq(schema.profiles.uid, TEST_UID));
  assert.equal(profile.creditsRemaining, initialCredits);

  const transactions = await db
    .select()
    .from(schema.creditTransactions)
    .where(eq(schema.creditTransactions.userUid, TEST_UID));
  assert.equal(transactions.length, 2);
  const refunds = transactions.filter((row) => row.operationType === 'refund_create_project');
  assert.equal(refunds.length, 1);
  assert.equal(refunds[0].creditsDelta, creditsRequired);
  assert.equal(refunds[0].balanceAfter, initialCredits);
  assert.equal(refunds[0].projectId, queued.project.id);

  const [failedProject] = await db
    .select()
    .from(schema.projects)
    .where(eq(schema.projects.id, queued.project.id));
  const billing = (
    failedProject.creativeBriefJson as {
      pipelineBilling?: { refunded?: boolean; refundedCredits?: number };
    }
  ).pipelineBilling!;
  assert.equal(billing.refunded, true);
  assert.equal(billing.refundedCredits, creditsRequired);
});

test('queueProductionPipeline rolls back project and jobs when job insertion fails', async () => {
  await harness.pglite.exec(
    "ALTER TABLE generation_jobs ADD CONSTRAINT fail_queue_insert CHECK (stage <> 'script')"
  );
  try {
    await assert.rejects(
      () => pipeline.queueProductionPipeline(baseInput({ title: 'Queue rollback test' })),
      (error: unknown) => {
        const cause = error && typeof error === 'object' ? (error as { cause?: unknown }).cause : null;
        return /fail_queue_insert|check constraint/i.test(`${String(error)} ${String(cause)}`);
      }
    );
  } finally {
    await harness.pglite.exec(
      'ALTER TABLE generation_jobs DROP CONSTRAINT IF EXISTS fail_queue_insert'
    );
  }

  assert.equal((await db.select().from(schema.projects)).length, 0);
  assert.equal((await db.select().from(schema.generationJobs)).length, 0);

  const queued = await pipeline.queueProductionPipeline(baseInput({ title: 'Queue retry test' }));
  assert.equal(queued.jobs.length, pipeline.PIPELINE_STAGE_ORDER.length);
  assert.equal((await db.select().from(schema.projects)).length, 1);
});

test('quality gate fails quality_assurance and blocks rendering and publishing until issues are fixed', async () => {
  const queued = await pipeline.queueProductionPipeline(baseInput());
  await drainCompletedStages(queued.project.id, 9);

  const sceneRows = await db
    .select()
    .from(schema.scenes)
    .orderBy(schema.scenes.sceneNumber);
  assert.ok(sceneRows.length > 0);
  const firstScene = sceneRows[0];
  await db
    .update(schema.scenes)
    .set({ imageUrl: null, captionCuesJson: [] })
    .where(eq(schema.scenes.id, firstScene.id));

  const qaResult = await pipeline.drainNextProductionStage({
    projectId: queued.project.id,
    userUid: TEST_UID,
  });
  assert.equal(qaResult.processed, true);
  assert.equal(qaResult.stage, 'quality_assurance');
  assert.equal(qaResult.status, 'failed');
  assert.match(qaResult.error || '', /Quality gate failed/);

  const failedGate = await qualityGate.evaluateProjectQualityGate(queued.project.id);
  assert.equal(failedGate.passed, false);
  const issueCodes = failedGate.issues.map((issue) => issue.code);
  assert.ok(issueCodes.includes('missing_visual'));
  assert.ok(issueCodes.includes('caption_problem'));
  assert.ok(issueCodes.includes('qa_failed'));

  const blockedResult = await pipeline.drainNextProductionStage({
    projectId: queued.project.id,
    userUid: TEST_UID,
  });
  assert.equal(blockedResult.processed, false);
  assert.equal((await db.select().from(schema.renderJobs)).length, 0);
  assert.equal((await db.select().from(schema.publishingJobs)).length, 0);

  let autoPublishBlocked = false;
  try {
    await autoPublisher.executeAutoPublishPipeline({
      projectId: queued.project.id,
      userUid: TEST_UID,
      videoUrl: '',
      thumbnailUrl: '',
      plan: {} as Parameters<typeof autoPublisher.executeAutoPublishPipeline>[0]['plan'],
      platforms: ['youtube'],
      skipLiveApis: true,
    });
  } catch (error) {
    autoPublishBlocked = error instanceof qualityGate.QualityGateError;
  }
  assert.equal(autoPublishBlocked, true);

  await db.insert(schema.publishingJobs).values({
    userUid: TEST_UID,
    projectId: queued.project.id,
    platform: 'YouTube',
    title: 'Scheduled retry',
    description: 'Blocked by the quality gate.',
    status: 'scheduled',
    scheduledAt: new Date(Date.now() - 60_000),
    idempotencyKey: 'quality-gate-due-job',
  });
  const dispatchSummary = await autoPublisher.dispatchDueScheduledPublishingJobs(TEST_UID);
  assert.equal(dispatchSummary.dispatchedCount, 0);
  assert.equal(dispatchSummary.failedCount, 1);
  const [scheduledJob] = await db
    .select()
    .from(schema.publishingJobs)
    .where(eq(schema.publishingJobs.idempotencyKey, 'quality-gate-due-job'));
  assert.equal(scheduledJob.status, 'failed');
  assert.match(scheduledJob.errorMessage || '', /Quality gate failed/);

  await db
    .update(schema.scenes)
    .set({
      imageUrl: '/assets/images/scene_fixed.jpg',
      captionCuesJson: [{ index: 1, text: firstScene.narrationText, startSec: 0, endSec: 1 }],
    })
    .where(eq(schema.scenes.id, firstScene.id));

  const retried = await pipeline.retryProductionStage({
    projectId: queued.project.id,
    userUid: TEST_UID,
  });
  assert.equal(retried.failedStage, null);

  const qaDone = await pipeline.drainNextProductionStage({
    projectId: queued.project.id,
    userUid: TEST_UID,
  });
  assert.equal(qaDone.stage, 'quality_assurance');
  assert.equal(qaDone.status, 'completed');

  const remainingStages = await finishProject(queued.project.id);
  assert.deepEqual(remainingStages, ['final_rendering', 'export']);
  assert.equal((await db.select().from(schema.renderJobs)).length, 1);
  const publishingRows = await db.select().from(schema.publishingJobs);
  assert.equal(publishingRows.length, 1);
  const recoveredJob = publishingRows.find((job) => job.id === scheduledJob.id);
  assert.ok(recoveredJob);
  assert.equal(recoveredJob.status, 'ready_for_export');
  assert.equal(recoveredJob.errorMessage, null);
  assert.equal(recoveredJob.scheduledAt, null);
  assert.equal(recoveredJob.idempotencyKey, null);
  assert.equal(recoveredJob.publishedUrl, null);

  const finalGate = await qualityGate.assertProjectQualityGate(queued.project.id);
  assert.equal(finalGate.passed, true);
});
