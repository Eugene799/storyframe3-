/**
 * CI check for the production video flow. It runs against the real PostgreSQL
 * service after the release migrations:
 * 1. The readiness gate rejects placeholder visuals and synthetic voice.
 * 2. A render from before a scene edit is rejected as stale.
 * 3. The render worker's stage sync marks QA/export complete or failed, and it
 *    only unlocks publishing after a production render.
 */
import assert from 'node:assert/strict';
import { and, eq } from 'drizzle-orm';
import { createPool, db } from '../../src/db/index.ts';
import {
  agentRuns,
  assets,
  generationJobs,
  profiles,
  projects,
  publishingJobs,
  renderJobs,
  scenes,
} from '../../src/db/schema.ts';
import {
  findCompletedProductionRender,
  inspectProjectProductionReadiness,
  refreshProjectProductionStatus,
} from '../../src/lib/production-readiness.ts';
import { syncPipelineAfterRender } from '../../src/lib/render-worker.ts';
import type { RenderJobInput } from '../../src/lib/render-job-input.ts';

const pool = createPool();
const uid = `ci_flow_${Date.now()}`;
const stageNames = ['quality_assurance', 'final_rendering', 'export'] as const;

async function stageStatuses(projectId: number): Promise<Map<string, string>> {
  const rows = await db
    .select({ stage: generationJobs.stage, status: generationJobs.status })
    .from(generationJobs)
    .where(eq(generationJobs.projectId, projectId));
  return new Map(rows.map((row) => [row.stage, row.status]));
}

async function main() {
  await db.insert(profiles).values({ uid, email: `${uid}@ci.test` });
  const [project] = await db
    .insert(projects)
    .values({
      userUid: uid,
      title: 'CI production flow',
      status: 'planning',
      progress: 10,
    })
    .returning();

  const [readyScene, blockedScene] = await db
    .insert(scenes)
    .values([
      {
        projectId: project.id,
        sceneNumber: 1,
        title: 'Ready scene',
        narrationText: 'This scene has production media.',
        visualDescription: 'Generated keyframe',
        imagePrompt: 'generated keyframe',
        videoPrompt: 'camera motion',
        imageObjectKey: `projects/${project.id}/scene_01.png`,
        audioObjectKey: `projects/${project.id}/scene_01.wav`,
        status: 'completed',
      },
      {
        projectId: project.id,
        sceneNumber: 2,
        title: 'Blocked scene',
        narrationText: 'This scene uses fallback media.',
        visualDescription: 'Bundled placeholder',
        imagePrompt: 'placeholder keyframe',
        videoPrompt: 'camera motion',
        imageUrl: '/assets/images/scene_cyberpunk_laboratory_1796698003884.jpg',
        audioObjectKey: `projects/${project.id}/scene_02.wav`,
        status: 'needs_attention',
      },
    ])
    .returning();

  await db.insert(assets).values([
    {
      userUid: uid,
      projectId: project.id,
      sceneId: readyScene.id,
      title: 'Scene 1 keyframe',
      assetType: 'image',
      objectKey: `projects/${project.id}/scene_01.png`,
      mediaUrl: '',
      mimeType: 'image/png',
      providerName: 'pexels',
    },
    {
      userUid: uid,
      projectId: project.id,
      sceneId: readyScene.id,
      title: 'Scene 1 voice',
      assetType: 'audio',
      objectKey: `projects/${project.id}/scene_01.wav`,
      mediaUrl: '',
      mimeType: 'audio/wav',
      providerName: 'elevenlabs',
    },
    {
      userUid: uid,
      projectId: project.id,
      sceneId: blockedScene.id,
      title: 'Scene 2 fallback voice',
      assetType: 'audio',
      objectKey: `projects/${project.id}/scene_02.wav`,
      mediaUrl: '',
      mimeType: 'audio/wav',
      providerName: 'storyframe_dsp_fallback',
    },
  ]);

  await db.insert(generationJobs).values(
    stageNames.map((stage) => ({
      userUid: uid,
      projectId: project.id,
      stage,
      status: 'queued',
      progress: 0,
    }))
  );
  await db.insert(agentRuns).values({
    projectId: project.id,
    agentNumber: 9,
    agentName: 'Agent 9 — Quality Assurance Agent',
    responsibility: 'Verifies the rendered master.',
    status: 'pending',
    providerUsed: 'ffmpeg_h264_master_compiler',
    modelUsed: 'ffprobe',
    inputSummary: 'CI production flow',
    outputSummary: 'QA queued.',
  });
  const [publishingJob] = await db
    .insert(publishingJobs)
    .values({
      userUid: uid,
      projectId: project.id,
      platform: 'YouTube Shorts',
      title: 'CI production flow',
      description: 'CI publishing gate',
      status: 'blocked_render',
      errorMessage: 'Master MP4 render is required before publishing.',
    })
    .returning();

  const [staleRender] = await db
    .insert(renderJobs)
    .values({
      userUid: uid,
      projectId: project.id,
      status: 'completed',
      outputUrl: 'https://example.com/stale.mp4',
      r2ObjectKey: `renders/${project.id}/stale.mp4`,
      durationSec: 60,
    })
    .returning();

  // 1. Readiness gate: scene 2 is a bundled image with synthetic narration.
  const blocked = await inspectProjectProductionReadiness(project.id);
  assert.equal(blocked.ready, false);
  assert.deepEqual(blocked.missingVisualScenes, [2]);
  assert.deepEqual(blocked.missingVoiceScenes, [2]);
  assert.deepEqual(blocked.placeholderVisualScenes, [2]);
  assert.deepEqual(blocked.syntheticVoiceScenes, [2]);
  assert.ok(
    blocked.blockers.some((blocker) => blocker.startsWith('Scene 2')),
    'The readiness gate must name the blocked scene.'
  );

  // 2. Stale render rejection: the project is not completed, so its old MP4
  // cannot be used for publishing.
  assert.equal(await findCompletedProductionRender(project.id), null);

  await db
    .update(scenes)
    .set({ imageObjectKey: `projects/${project.id}/scene_02_fixed.png`, status: 'completed' })
    .where(eq(scenes.id, blockedScene.id));
  await db.insert(assets).values({
    userUid: uid,
    projectId: project.id,
    sceneId: blockedScene.id,
    title: 'Scene 2 real voice',
    assetType: 'audio',
    objectKey: `projects/${project.id}/scene_02_fixed.wav`,
    mediaUrl: '',
    mimeType: 'audio/wav',
    providerName: 'elevenlabs',
  });

  const ready = await refreshProjectProductionStatus(project.id);
  assert.equal(ready.ready, true);
  const [readyProject] = await db.select().from(projects).where(eq(projects.id, project.id));
  assert.equal(readyProject.status, 'ready_to_render');
  assert.equal(readyProject.finalVideoUrl, null);
  assert.equal(
    await findCompletedProductionRender(project.id),
    null,
    'A render from before the scene edit must stay stale.'
  );

  // A fresh render is only current when the project is completed.
  await db.update(projects).set({ status: 'completed' }).where(eq(projects.id, project.id));
  const currentRender = await findCompletedProductionRender(project.id);
  assert.equal(currentRender?.id, staleRender.id);

  const input: RenderJobInput = {
    version: 1,
    kind: 'master',
    userUid: uid,
    userEmail: `${uid}@ci.test`,
    projectId: project.id,
    projectTitle: project.title,
    aspectRatio: '16:9',
    resolution: '720p',
    fps: 24,
    durationSec: 60,
    brandStyle: {},
    creditsDeducted: 0,
    operationType: 'render_master',
    skipLiveApis: true,
    allowPlaceholderMedia: false,
  };

  // 3. Worker success: QA, final rendering, and export complete; publishing unlocks.
  await syncPipelineAfterRender(input, true, '1280x720, 60s, h264/aac');
  const completedStages = await stageStatuses(project.id);
  for (const stage of stageNames) {
    assert.equal(completedStages.get(stage), 'completed', `Stage ${stage} must be completed.`);
  }
  const [completedAgent] = await db
    .select()
    .from(agentRuns)
    .where(and(eq(agentRuns.projectId, project.id), eq(agentRuns.agentNumber, 9)));
  assert.equal(completedAgent.status, 'completed');
  const [unlockedJob] = await db
    .select()
    .from(publishingJobs)
    .where(eq(publishingJobs.id, publishingJob.id));
  assert.equal(unlockedJob.status, 'ready_for_export');

  // Worker failure: stages and QA fail; publishing stays blocked.
  await db
    .update(generationJobs)
    .set({ status: 'queued', progress: 0 })
    .where(eq(generationJobs.projectId, project.id));
  await db
    .update(publishingJobs)
    .set({ status: 'blocked_render' })
    .where(eq(publishingJobs.id, publishingJob.id));
  await syncPipelineAfterRender(input, false, 'ffmpeg failed');
  const failedStages = await stageStatuses(project.id);
  for (const stage of stageNames) {
    assert.equal(failedStages.get(stage), 'failed', `Stage ${stage} must be failed.`);
  }
  const [failedAgent] = await db
    .select()
    .from(agentRuns)
    .where(and(eq(agentRuns.projectId, project.id), eq(agentRuns.agentNumber, 9)));
  assert.equal(failedAgent.status, 'failed');
  const [stillBlockedJob] = await db
    .select()
    .from(publishingJobs)
    .where(eq(publishingJobs.id, publishingJob.id));
  assert.equal(stillBlockedJob.status, 'blocked_render');

  // A preview render must not unlock publishing.
  await db
    .update(generationJobs)
    .set({ status: 'queued', progress: 0 })
    .where(eq(generationJobs.projectId, project.id));
  await syncPipelineAfterRender(
    { ...input, allowPlaceholderMedia: true },
    true,
    'preview render'
  );
  const [previewJob] = await db
    .select()
    .from(publishingJobs)
    .where(eq(publishingJobs.id, publishingJob.id));
  assert.equal(previewJob.status, 'blocked_render');

  // A later edit resets the pipeline stages and hides the old MP4 again.
  await refreshProjectProductionStatus(project.id);
  const [editedProject] = await db.select().from(projects).where(eq(projects.id, project.id));
  assert.equal(editedProject.status, 'ready_to_render');
  const resetStages = await stageStatuses(project.id);
  for (const stage of stageNames) {
    assert.equal(resetStages.get(stage), 'queued', `Stage ${stage} must be queued after an edit.`);
  }
  const [resetAgent] = await db
    .select()
    .from(agentRuns)
    .where(and(eq(agentRuns.projectId, project.id), eq(agentRuns.agentNumber, 9)));
  assert.equal(resetAgent.status, 'pending');
  assert.equal(await findCompletedProductionRender(project.id), null);

  console.log(
    'Production flow checks passed: readiness gate, stale render rejection, worker stage updates.'
  );
}

try {
  await main();
} catch (error) {
  console.error('Production flow check failed:', error);
  process.exitCode = 1;
} finally {
  await pool.query('DELETE FROM profiles WHERE uid = $1', [uid]).catch(() => {});
  await pool.end().catch(() => {});
}
