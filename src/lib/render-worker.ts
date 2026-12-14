import fs from 'node:fs/promises';
import { and, asc, eq, inArray, isNull, lt, or, sql } from 'drizzle-orm';
import { db } from '../db/index.ts';
import {
  agentRuns,
  assets,
  generationJobs,
  projects,
  publishingJobs,
  renderJobs,
  sceneRenderCache,
  scenes,
} from '../db/schema.ts';
import { refundCreditsOnFailure } from './credit-ledger.ts';
import { readObjectFromR2OrLocalVault, uploadMediaBufferToR2 } from './crypto-and-storage.ts';
import {
  compileRealMp4MasterFromScenes,
  type CompilerSceneCache,
  type CompilerSceneInput,
  type SceneRenderProgress,
} from './media-compiler.ts';
import {
  dispatchCloudMp4MasterRender,
  type StudioBrandKit,
} from './invideo-upgrade-suite.ts';
import type { RenderJobInput } from './render-job-input.ts';

const LEASE_MS = 2 * 60 * 1000;
const HEARTBEAT_MS = 30 * 1000;
const POLL_MS = 3000;
const MAX_ATTEMPTS = 3;

declare global {
  var _storyframeRenderWorkerTimer: ReturnType<typeof setInterval> | undefined;
  var _storyframeRenderWorkerActive: boolean | undefined;
  var _storyframeRenderWorkerLastErrorAt: number | undefined;
}

function logWorkerError(error: unknown): void {
  const now = Date.now();
  if (
    !globalThis._storyframeRenderWorkerLastErrorAt ||
    now - globalThis._storyframeRenderWorkerLastErrorAt > 60_000
  ) {
    globalThis._storyframeRenderWorkerLastErrorAt = now;
    console.error('[render-worker]', error);
  }
}

function toCompilerScene(scene: typeof scenes.$inferSelect): CompilerSceneInput {
  return {
    sceneNumber: scene.sceneNumber,
    title: scene.title,
    durationSec: scene.durationSec,
    cameraMovement: scene.cameraMovement,
    transitionType: scene.transitionType,
    textOverlay: scene.textOverlay,
    captionCues: scene.captionCuesJson,
    imageUrl: scene.imageUrl,
    videoClipUrl: scene.videoClipUrl,
    audioClipUrl: scene.audioClipUrl,
    imageObjectKey: scene.imageObjectKey,
    videoObjectKey: scene.videoObjectKey,
    audioObjectKey: scene.audioObjectKey,
  };
}

/**
 * Renders each scene once and stores the normalized MP4 segment by content hash.
 * A later render of an unchanged scene reads these bytes instead of running FFmpeg.
 */
function createSceneCache(projectId: number): CompilerSceneCache {
  return {
    async lookup(cacheKey, destPath) {
      try {
        const [row] = await db
          .select()
          .from(sceneRenderCache)
          .where(eq(sceneRenderCache.cacheKey, cacheKey))
          .limit(1);
        if (!row) return false;

        const stored = await readObjectFromR2OrLocalVault(row.objectKey);
        if (!stored || stored.buffer.byteLength < 1024) {
          await db.delete(sceneRenderCache).where(eq(sceneRenderCache.cacheKey, cacheKey));
          return false;
        }

        await fs.writeFile(destPath, stored.buffer);
        await db
          .update(sceneRenderCache)
          .set({ lastUsedAt: new Date() })
          .where(eq(sceneRenderCache.cacheKey, cacheKey));
        return true;
      } catch (error) {
        console.warn('Scene cache lookup failed; rendering the scene again.', error);
        return false;
      }
    },

    async store(cacheKey, segmentPath, meta) {
      const buffer = await fs.readFile(segmentPath);
      if (buffer.byteLength < 1024) return;

      const objectKey = `scene-cache/${cacheKey}.mp4`;
      await uploadMediaBufferToR2({
        objectKey,
        body: buffer,
        contentType: 'video/mp4',
      });

      await db
        .insert(sceneRenderCache)
        .values({
          cacheKey,
          projectId,
          sceneNumber: meta.sceneNumber,
          objectKey,
          durationSec: Math.max(1, Math.round(meta.durationSec)),
          width: meta.width,
          height: meta.height,
          fps: meta.fps,
          fileSizeBytes: buffer.byteLength,
        })
        .onConflictDoUpdate({
          target: sceneRenderCache.cacheKey,
          set: {
            objectKey,
            fileSizeBytes: buffer.byteLength,
            lastUsedAt: new Date(),
          },
        });
    },
  };
}

export async function claimNextRenderJob(): Promise<typeof renderJobs.$inferSelect | null> {
  return db.transaction(async (tx) => {
    const candidates = await tx
      .select({ id: renderJobs.id })
      .from(renderJobs)
      .where(
        or(
          eq(renderJobs.status, 'queued'),
          and(
            eq(renderJobs.status, 'rendering'),
            or(
              isNull(renderJobs.leaseExpiresAt),
              lt(renderJobs.leaseExpiresAt, new Date())
            )
          )
        )
      )
      .orderBy(asc(renderJobs.createdAt))
      .limit(1)
      .for('update', { skipLocked: true });

    const candidate = candidates[0];
    if (!candidate) return null;

    const [claimed] = await tx
      .update(renderJobs)
      .set({
        status: 'rendering',
        attempts: sql`${renderJobs.attempts} + 1`,
        startedAt: sql`COALESCE(${renderJobs.startedAt}, now())`,
        leaseExpiresAt: new Date(Date.now() + LEASE_MS),
        errorInfo: null,
        updatedAt: new Date(),
      })
      .where(eq(renderJobs.id, candidate.id))
      .returning();

    return claimed ?? null;
  });
}

async function refundJobCredits(
  job: typeof renderJobs.$inferSelect,
  input: RenderJobInput,
  reason: string
): Promise<void> {
  if (input.creditsDeducted <= 0) return;

  const [marker] = await db
    .update(renderJobs)
    .set({ creditsRefunded: true, updatedAt: new Date() })
    .where(and(eq(renderJobs.id, job.id), eq(renderJobs.creditsRefunded, false)))
    .returning({ id: renderJobs.id });

  if (!marker) return;

  try {
    await refundCreditsOnFailure({
      userUid: input.userUid,
      creditsToRefund: input.creditsDeducted,
      operationType: input.operationType,
      projectId: input.projectId,
      reason,
    });
  } catch (error) {
    logWorkerError(error);
  }
}

async function failRenderJob(
  job: typeof renderJobs.$inferSelect,
  input: RenderJobInput | null,
  error: unknown
): Promise<void> {
  const message = error instanceof Error ? error.message : 'Master render failed.';
  const terminal = !input || job.attempts >= job.maxAttempts;

  if (!terminal) {
    await db
      .update(renderJobs)
      .set({
        status: 'queued',
        errorInfo: message,
        leaseExpiresAt: null,
        updatedAt: new Date(),
      })
      .where(eq(renderJobs.id, job.id));
    return;
  }

  await db
    .update(renderJobs)
    .set({
      status: 'failed',
      errorInfo: message,
      leaseExpiresAt: null,
      completedAt: new Date(),
      updatedAt: new Date(),
    })
    .where(eq(renderJobs.id, job.id));

  if (!input) return;

  await db
    .update(projects)
    .set({ status: 'failed', updatedAt: new Date() })
    .where(eq(projects.id, input.projectId))
    .catch(logWorkerError);

  await refundJobCredits(job, input, message);
  await syncPipelineAfterRender(input, false, message).catch(logWorkerError);
}

/**
 * Keeps the 12-agent pipeline stages honest after the master render. QA and
 * export are only complete when a verified MP4 exists. A production render
 * also unlocks the publishing job that was waiting for the video.
 */
export async function syncPipelineAfterRender(
  input: RenderJobInput,
  success: boolean,
  detail: string
): Promise<void> {
  await db
    .update(generationJobs)
    .set({
      status: success ? 'completed' : 'failed',
      progress: success ? 100 : 0,
      outputMetaJson: success ? { verifiedAt: new Date().toISOString(), detail } : null,
      errorInfo: success ? null : detail,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(generationJobs.projectId, input.projectId),
        inArray(generationJobs.stage, ['quality_assurance', 'final_rendering', 'export'])
      )
    );

  await db
    .update(agentRuns)
    .set({
      status: success ? 'completed' : 'failed',
      outputSummary: success
        ? `Master MP4 verified: ${detail}`
        : `Master MP4 verification failed: ${detail}`,
    })
    .where(and(eq(agentRuns.projectId, input.projectId), eq(agentRuns.agentNumber, 9)));

  if (success && !input.allowPlaceholderMedia) {
    await db
      .update(publishingJobs)
      .set({ status: 'ready_for_export', errorMessage: null, updatedAt: new Date() })
      .where(
        and(eq(publishingJobs.projectId, input.projectId), eq(publishingJobs.status, 'blocked_render'))
      );
  }
}

async function processRenderJob(job: typeof renderJobs.$inferSelect): Promise<void> {
  const input = job.inputJson;
  const heartbeat = setInterval(() => {
    void db
      .update(renderJobs)
      .set({ leaseExpiresAt: new Date(Date.now() + LEASE_MS), updatedAt: new Date() })
      .where(and(eq(renderJobs.id, job.id), eq(renderJobs.status, 'rendering')))
      .catch(logWorkerError);
  }, HEARTBEAT_MS);
  heartbeat.unref?.();

  try {
    if (!input || input.version !== 1) {
      throw new Error('Render job payload is missing or unsupported. Queue the render again.');
    }
    if (job.attempts > job.maxAttempts) {
      throw new Error(`Master render failed after ${job.maxAttempts} attempts.`);
    }

    const sceneRows = await db
      .select()
      .from(scenes)
      .where(eq(scenes.projectId, input.projectId));
    if (sceneRows.length === 0) {
      throw new Error('This project has no scenes to render.');
    }
    const sortedScenes = [...sceneRows].sort((a, b) => a.sceneNumber - b.sceneNumber);

    await db
      .update(projects)
      .set({ status: 'rendering', progress: 5, updatedAt: new Date() })
      .where(eq(projects.id, input.projectId));

    const sceneCache = createSceneCache(input.projectId);
    const onSceneProgress = async (progress: SceneRenderProgress) => {
      const pct = Math.min(95, 5 + Math.round((progress.completedScenes / progress.totalScenes) * 90));
      await db
        .update(renderJobs)
        .set({ progress: pct, updatedAt: new Date() })
        .where(eq(renderJobs.id, job.id));
      await db
        .update(projects)
        .set({ progress: pct, updatedAt: new Date() })
        .where(eq(projects.id, input.projectId));
    };

    let outcome: {
      provider: string;
      externalId: string | null;
      width: number;
      height: number;
      durationSec: number;
      fileSizeBytes: number;
      videoCodec: string;
      audioCodec: string;
      outputUrl: string;
      objectKey: string;
      storageProvider: 'cloudflare_r2' | 'local_signed';
      resultJson: unknown;
      cacheHits: number;
      cacheMisses: number;
      assetPrompt: string;
    };

    if (input.kind === 'cloud_mp4') {
      const cloud = await dispatchCloudMp4MasterRender({
        userUid: input.userUid,
        userEmail: input.userEmail,
        projectId: input.projectId,
        projectTitle: input.projectTitle,
        aspectRatio: input.aspectRatio,
        durationSec: input.durationSec,
        resolution: input.resolution,
        scenes: sortedScenes,
        brandKit: input.brandStyle as StudioBrandKit,
        skipLiveApis: input.skipLiveApis,
        requireSceneMedia: !input.allowPlaceholderMedia,
        sceneCache,
        onSceneProgress,
      });

      outcome = {
        provider: cloud.providerUsed,
        externalId: cloud.jobId,
        width: cloud.width,
        height: cloud.height,
        durationSec: cloud.durationSec,
        fileSizeBytes: cloud.fileSizeBytes,
        videoCodec: cloud.videoCodec,
        audioCodec: cloud.audioCodec,
        outputUrl: cloud.signedDownloadUrl,
        objectKey: cloud.r2ObjectKey,
        storageProvider: cloud.storageProvider,
        resultJson: cloud,
        cacheHits: cloud.sceneCacheHits,
        cacheMisses: cloud.sceneCacheMisses,
        assetPrompt: `Compiled H.264/AAC MP4 master with Brand Kit ${cloud.brandKitApplied}`,
      };
    } else {
      const compiled = await compileRealMp4MasterFromScenes({
        scenes: sortedScenes.map(toCompilerScene),
        aspectRatio: input.aspectRatio,
        resolution: input.resolution,
        fps: input.fps,
        brandStyle: input.brandStyle,
        requireSceneMedia: !input.allowPlaceholderMedia,
        sceneCache,
        onSceneProgress,
      });

      const objectKey = `projects/${input.projectId}/exports/render_${job.id}_${Date.now()}.mp4`;
      const upload = await uploadMediaBufferToR2({
        objectKey,
        body: compiled.mp4Buffer,
        contentType: 'video/mp4',
      });

      outcome = {
        provider: 'ffmpeg_h264_master_compiler',
        externalId: null,
        width: compiled.width,
        height: compiled.height,
        durationSec: compiled.durationSec,
        fileSizeBytes: compiled.fileSizeBytes,
        videoCodec: compiled.videoCodec,
        audioCodec: compiled.audioCodec,
        outputUrl: upload.signedUrl,
        objectKey,
        storageProvider: upload.storageProvider,
        resultJson: {
          r2BucketName: upload.bucketName,
          uploadedToR2: upload.uploadedToR2,
          storageProvider: upload.storageProvider,
        },
        cacheHits: compiled.sceneCacheHits,
        cacheMisses: compiled.sceneCacheMisses,
        assetPrompt: `FFmpeg H.264/AAC Master Render (${compiled.sceneCount} scenes, ${compiled.durationSec}s)`,
      };
    }

    const [savedJob] = await db
      .update(renderJobs)
      .set({
        status: 'completed',
        progress: 100,
        renderProvider: outcome.provider,
        externalRenderId: outcome.externalId,
        resolution: `${outcome.width}x${outcome.height}`,
        durationSec: outcome.durationSec,
        fileSizeBytes: outcome.fileSizeBytes,
        videoCodec: `${outcome.videoCodec}/${outcome.audioCodec}`,
        outputUrl: outcome.outputUrl,
        r2ObjectKey: outcome.objectKey,
        resultJson: outcome.resultJson,
        sceneCacheHits: outcome.cacheHits,
        sceneCacheMisses: outcome.cacheMisses,
        leaseExpiresAt: null,
        completedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(renderJobs.id, job.id))
      .returning();

    if (input.kind === 'cloud_mp4') {
      await db.insert(assets).values({
        userUid: input.userUid,
        projectId: input.projectId,
        title: `Master MP4 #${savedJob?.id ?? job.id} — ${input.projectTitle} (${outcome.width}x${outcome.height})`,
        assetType: 'video',
        storageProvider: outcome.storageProvider,
        objectKey: outcome.objectKey,
        mediaUrl: outcome.outputUrl,
        mimeType: 'video/mp4',
        aspectRatio: input.aspectRatio,
        durationSec: outcome.durationSec,
        sizeBytes: outcome.fileSizeBytes,
        promptUsed: outcome.assetPrompt,
        providerName: outcome.provider,
      });
    } else {
      await db.insert(assets).values({
        userUid: input.userUid,
        projectId: input.projectId,
        title: `Compiled Master MP4 #RND-${savedJob?.id ?? job.id} (${outcome.width}x${outcome.height} · ${outcome.videoCodec.toUpperCase()})`,
        assetType: 'video',
        storageProvider: outcome.storageProvider,
        objectKey: outcome.objectKey,
        mediaUrl: outcome.outputUrl,
        mimeType: 'video/mp4',
        aspectRatio: input.aspectRatio,
        durationSec: outcome.durationSec,
        sizeBytes: outcome.fileSizeBytes,
        promptUsed: outcome.assetPrompt,
        providerName: outcome.provider,
      });
    }

    await db
      .update(projects)
      .set({
        finalVideoUrl: outcome.outputUrl,
        status: 'completed',
        progress: 100,
        updatedAt: new Date(),
      })
      .where(eq(projects.id, input.projectId));

    await syncPipelineAfterRender(
      input,
      true,
      `${outcome.width}x${outcome.height}, ${outcome.durationSec}s, ${outcome.videoCodec}/${outcome.audioCodec}`
    ).catch(logWorkerError);
  } catch (error) {
    await failRenderJob(job, input, error);
  } finally {
    clearInterval(heartbeat);
  }
}

async function pumpRenderQueue(): Promise<void> {
  if (globalThis._storyframeRenderWorkerActive) return;
  globalThis._storyframeRenderWorkerActive = true;

  try {
    for (;;) {
      const job = await claimNextRenderJob();
      if (!job) break;
      await processRenderJob(job);
    }
  } catch (error) {
    logWorkerError(error);
  } finally {
    globalThis._storyframeRenderWorkerActive = false;
  }
}

/**
 * Starts the durable render worker once per server process. Queued jobs and
 * expired leases are picked up after a restart, so no render is lost.
 */
export function startRenderWorker(): void {
  if (!globalThis._storyframeRenderWorkerTimer) {
    const timer = setInterval(() => {
      void pumpRenderQueue();
    }, POLL_MS);
    timer.unref?.();
    globalThis._storyframeRenderWorkerTimer = timer;
    console.log('[render-worker] durable render queue worker started');
  }

  void pumpRenderQueue();
}

export async function enqueueRenderJob(
  input: RenderJobInput
): Promise<typeof renderJobs.$inferSelect> {
  const [job] = await db
    .insert(renderJobs)
    .values({
      userUid: input.userUid,
      projectId: input.projectId,
      renderProvider:
        input.kind === 'cloud_mp4' ? 'storyframe_render_queue' : 'ffmpeg_h264_master_compiler',
      resolution: input.resolution,
      aspectRatio: input.aspectRatio,
      format: 'mp4',
      status: 'queued',
      progress: 0,
      durationSec: Math.max(1, Math.round(input.durationSec)),
      inputJson: input,
      maxAttempts: MAX_ATTEMPTS,
    })
    .returning();

  startRenderWorker();
  return job;
}
