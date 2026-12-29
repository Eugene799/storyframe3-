import { NextRequest } from 'next/server';
import { and, eq, inArray, lte } from 'drizzle-orm';
import { verifyBearerToken, toApiErrorResponse } from '@/src/lib/firebase-admin.ts';
import { enforceRateLimit } from '@/src/lib/rate-limit.ts';
import { db } from '@/src/db/index.ts';
import { assets, profiles, renderJobs, publishingJobs } from '@/src/db/schema.ts';
import { getStudioBootstrapData } from '@/src/lib/studio-repository.ts';
import { getProviderAuditReport } from '@/src/lib/env-config.ts';
import { pollJson2VideoRenderStatus } from '@/src/lib/invideo-upgrade-suite.ts';
import { pollVideoGenWorkflowRun } from '@/src/lib/provider-registry.ts';
import { dispatchDueScheduledPublishingJobs } from '@/src/lib/auto-publisher.ts';
import { uploadMediaBufferToR2, validateSafeExternalUrl } from '@/src/lib/crypto-and-storage.ts';
import { computeStudioStateFingerprint } from '@/src/lib/studio-realtime.ts';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const STREAM_POLL_INTERVAL_MS = 4000;
const STREAM_MAX_DURATION_MS = 55_000;

const MAX_BACKGROUND_VIDEO_BYTES = 512 * 1024 * 1024;

async function downloadVerifiedMp4(sourceUrl: string, timeoutMs = 30000): Promise<Buffer> {
  const safe = validateSafeExternalUrl(sourceUrl);
  if (!safe.valid) throw new Error('Background video URL failed external URL safety validation.');
  const response = await fetch(sourceUrl, {
    signal: AbortSignal.timeout(timeoutMs),
    redirect: 'error',
  });
  if (!response.ok || !response.body) {
    throw new Error(`Background video download failed with HTTP ${response.status}.`);
  }
  const contentType = (response.headers.get('content-type') || '')
    .split(';')[0].trim().toLowerCase();
  if (contentType && !['video/mp4', 'application/octet-stream', 'binary/octet-stream'].includes(contentType)) {
    throw new Error(`Background video download returned unexpected content type: ${contentType}.`);
  }
  const declaredSizeHeader = response.headers.get('content-length');
  const declaredSize = declaredSizeHeader ? Number(declaredSizeHeader) : 0;
  if (declaredSizeHeader && (!Number.isSafeInteger(declaredSize) || declaredSize < 0)) {
    throw new Error('Background video returned an invalid Content-Length.');
  }
  if (declaredSize > MAX_BACKGROUND_VIDEO_BYTES) {
    throw new Error('Background MP4 exceeds the 512 MB asset limit.');
  }

  const reader = response.body.getReader();
  const chunks: Buffer[] = [];
  let received = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      received += value.byteLength;
      if (received > MAX_BACKGROUND_VIDEO_BYTES) {
        await reader.cancel();
        throw new Error('Background MP4 exceeds the 512 MB asset limit.');
      }
      chunks.push(Buffer.from(value));
    }
  } finally {
    reader.releaseLock();
  }
  if (received <= 1024 || (declaredSize > 0 && received !== declaredSize)) {
    throw new Error('Background MP4 is empty, incomplete, or truncated.');
  }
  return Buffer.concat(chunks, received);
}

async function finalizeBackgroundRenderJob(params: {
  job: typeof renderJobs.$inferSelect;
  userUid: string;
  objectKey: string;
  signedUrl: string;
  sizeBytes: number;
  provider: 'videogen' | 'json2video';
  promptUsed: string;
}): Promise<void> {
  await db.transaction(async (tx) => {
    const [completed] = await tx
      .update(renderJobs)
      .set({
        status: 'completed',
        progress: 100,
        outputUrl: params.signedUrl,
        r2ObjectKey: params.objectKey,
        fileSizeBytes: params.sizeBytes,
        videoCodec: params.provider === 'videogen' ? 'h264/aac (videogen)' : 'h264/aac (json2video)',
        updatedAt: new Date(),
      })
      .where(and(
        eq(renderJobs.id, params.job.id),
        inArray(renderJobs.status, ['queued', 'processing', 'rendering'])
      ))
      .returning({ id: renderJobs.id });
    if (!completed) return;

    const [existingAsset] = await tx
      .select({ id: assets.id })
      .from(assets)
      .where(and(eq(assets.userUid, params.userUid), eq(assets.objectKey, params.objectKey)))
      .limit(1);
    if (!existingAsset) {
      await tx.insert(assets).values({
        userUid: params.userUid,
        projectId: params.job.projectId,
        title: params.provider === 'videogen' ? 'VideoGen Background Render' : 'JSON2Video Background Render',
        assetType: 'video',
        storageProvider: 'cloudflare_r2',
        objectKey: params.objectKey,
        mediaUrl: params.signedUrl,
        mimeType: 'video/mp4',
        aspectRatio: params.job.aspectRatio || '16:9',
        durationSec: params.job.durationSec,
        sizeBytes: params.sizeBytes,
        promptUsed: params.promptUsed,
        providerName: params.provider,
      });
    }
  });
}


async function syncPendingRealtimeJobsForUser(userUid: string): Promise<void> {
  // 1. Poll any in-flight JSON2Video cloud render jobs and ingest completed MP4 into R2
  const pendingRenders = await db
    .select()
    .from(renderJobs)
    .where(
      and(
        eq(renderJobs.userUid, userUid),
        inArray(renderJobs.status, ['queued', 'processing', 'rendering'])
      )
    )
    .limit(5);

  for (const job of pendingRenders) {
    if (
      !job.externalRenderId ||
      job.externalRenderId.startsWith('mp4_h264_') ||
      job.externalRenderId.startsWith('mp4_worker_')
    ) {
      continue;
    }
    try {
      if (job.externalRenderId.startsWith('vg_run_')) {
        const vgStatus = await pollVideoGenWorkflowRun(job.externalRenderId);
        if (vgStatus.status === 'succeeded') {
          if (!vgStatus.downloadUrl) {
            await db.update(renderJobs)
              .set({ status: 'failed', errorInfo: 'VideoGen completed without a downloadable MP4.', updatedAt: new Date() })
              .where(and(eq(renderJobs.id, job.id), inArray(renderJobs.status, ['queued', 'processing', 'rendering'])));
            continue;
          }
          const safeCheck = validateSafeExternalUrl(vgStatus.downloadUrl);
          if (!safeCheck.valid) {
            await db.update(renderJobs)
              .set({ status: 'failed', errorInfo: 'VideoGen download URL failed external URL safety validation.', updatedAt: new Date() })
              .where(and(eq(renderJobs.id, job.id), inArray(renderJobs.status, ['queued', 'processing', 'rendering'])));
            continue;
          }
          const body = await downloadVerifiedMp4(vgStatus.downloadUrl);
          const cloudKey = `renders/${userUid}/project_${job.projectId}_videogen_${job.id}.mp4`;
          const uploaded = await uploadMediaBufferToR2({
            objectKey: cloudKey,
            body,
            contentType: 'video/mp4',
          });
          if (!uploaded.uploadedToR2 || uploaded.storageProvider !== 'cloudflare_r2' || uploaded.sizeBytes !== body.byteLength) {
            throw new Error('VideoGen background MP4 was not durably persisted and verified in Cloudflare R2.');
          }
          await finalizeBackgroundRenderJob({
            job,
            userUid,
            objectKey: cloudKey,
            signedUrl: uploaded.signedUrl,
            sizeBytes: uploaded.sizeBytes,
            provider: 'videogen',
            promptUsed: `VideoGen workflow ${job.externalRenderId}`,
          });
        } else if (vgStatus.status === 'failed') {
          await db.update(renderJobs)
            .set({ status: 'failed', errorInfo: vgStatus.error || 'VideoGen workflow failed.', updatedAt: new Date() })
            .where(and(eq(renderJobs.id, job.id), inArray(renderJobs.status, ['queued', 'processing', 'rendering'])));
        }
        continue;
      }

      const cloudStatus = await pollJson2VideoRenderStatus(job.externalRenderId);
      if (cloudStatus.status === 'done') {
        if (!cloudStatus.videoUrl) {
          await db.update(renderJobs)
            .set({ status: 'failed', errorInfo: 'JSON2Video completed without a downloadable MP4.', updatedAt: new Date() })
            .where(and(eq(renderJobs.id, job.id), inArray(renderJobs.status, ['queued', 'processing', 'rendering'])));
          continue;
        }
        const safeCheck = validateSafeExternalUrl(cloudStatus.videoUrl);
        if (!safeCheck.valid) {
          await db.update(renderJobs)
            .set({ status: 'failed', errorInfo: 'JSON2Video download URL failed external URL safety validation.', updatedAt: new Date() })
            .where(and(eq(renderJobs.id, job.id), inArray(renderJobs.status, ['queued', 'processing', 'rendering'])));
          continue;
        }
        const body = await downloadVerifiedMp4(cloudStatus.videoUrl, 12000);
        const cloudKey = `renders/${userUid}/project_${job.projectId}_json2video_${job.id}.mp4`;
        const uploaded = await uploadMediaBufferToR2({
          objectKey: cloudKey,
          body,
          contentType: 'video/mp4',
        });
        if (!uploaded.uploadedToR2 || uploaded.storageProvider !== 'cloudflare_r2' || uploaded.sizeBytes !== body.byteLength) {
          throw new Error('JSON2Video background MP4 was not durably persisted and verified in Cloudflare R2.');
        }
        await finalizeBackgroundRenderJob({
          job,
          userUid,
          objectKey: cloudKey,
          signedUrl: uploaded.signedUrl,
          sizeBytes: uploaded.sizeBytes,
          provider: 'json2video',
          promptUsed: `JSON2Video render ${job.externalRenderId}`,
        });
      } else if (cloudStatus.status === 'error') {
        await db.update(renderJobs)
          .set({ status: 'failed', errorInfo: 'JSON2Video render failed.', updatedAt: new Date() })
          .where(and(eq(renderJobs.id, job.id), inArray(renderJobs.status, ['queued', 'processing', 'rendering'])));
      }
    } catch (error) {
      // Preserve retryability, but surface a safe diagnostic instead of silently
      // leaving a background render pending with no explanation.
      const rawMessage = error instanceof Error ? error.message : String(error ?? 'Unknown error');
      const safeMessage = rawMessage
        .replace(/https?:\\/\\/[^\\s"'<>]+/gi, '[redacted URL]')
        .replace(/(?:Bearer|Token)\\s+[^\\s,;]+/gi, '[redacted credential]')
        .slice(0, 500);
      await db.update(renderJobs)
        .set({
          errorInfo: `Background render sync will retry: ${safeMessage}`,
          updatedAt: new Date(),
        })
        .where(and(
          eq(renderJobs.id, job.id),
          inArray(renderJobs.status, ['queued', 'processing', 'rendering'])
        ))
        .catch(() => {
          // Preserve the original non-fatal behavior if the diagnostic update fails.
        });
    }
  }

  // 2. Dispatch any due scheduled social publishing jobs cleanly
  const dueScheduled = await db
    .select({ id: publishingJobs.id })
    .from(publishingJobs)
    .where(
      and(
        eq(publishingJobs.userUid, userUid),
        eq(publishingJobs.status, 'scheduled'),
        lte(publishingJobs.scheduledAt, new Date())
      )
    )
    .limit(1);

  if (dueScheduled.length > 0) {
    await dispatchDueScheduledPublishingJobs(userUid).catch(() => {});
  }
}

async function loadRealtimeWorkspaceSnapshot(userUid: string) {
  const [[profile], workspace] = await Promise.all([
    db.select().from(profiles).where(eq(profiles.uid, userUid)).limit(1),
    getStudioBootstrapData(userUid),
  ]);

  const providers = getProviderAuditReport();
  const latestProjectUpdatedAtDate = workspace.projects.reduce<Date | null>((latest, project) => {
    if (!project.updatedAt) return latest;
    const candidate = new Date(project.updatedAt);
    return !latest || candidate.getTime() > latest.getTime() ? candidate : latest;
  }, null);
  const latestProjectUpdatedAt = latestProjectUpdatedAtDate
    ? latestProjectUpdatedAtDate.toISOString()
    : null;

  const generationJobsSignature = workspace.generationJobs
    .slice(0, 24)
    .map(
      (j) =>
        `${j.id}:${j.status}:${j.progress}:${j.actualCostUsd}:${j.durationMs}:${j.updatedAt || ''}`
    )
    .join(',');

  const renderJobsSignature = workspace.renderJobs
    .slice(0, 12)
    .map((r) => `${r.id}:${r.status}:${r.progress}:${r.r2ObjectKey || ''}`)
    .join(',');

  const publishingJobsSignature = workspace.publishingJobs
    .slice(0, 12)
    .map((p) => `${p.id}:${p.status}:${p.publishedUrl || ''}`)
    .join(',');

  const fingerprint = computeStudioStateFingerprint({
    creditsRemaining: profile?.creditsRemaining ?? null,
    planTier: profile?.planTier ?? null,
    projectsCount: workspace.projects.length,
    latestProjectUpdatedAt,
    renderJobsSignature,
    publishingJobsSignature,
    generationJobsCount: workspace.generationJobs.length,
    generationJobsSignature,
    assetsCount: workspace.assets.length,
    providerUsageCount: workspace.providerUsage.length,
    creditTransactionsCount: workspace.creditTransactions.length,
  });

  return {
    fingerprint,
    payload: {
      syncedAt: new Date().toISOString(),
      profile: profile || null,
      ...workspace,
      providers,
    },
  };
}

/**
 * GET /api/studio/stream
 * Authenticated Server-Sent Events (SSE) real-time studio stream.
 * Pushes live Cloud SQL updates (credits, Stripe plan activations, render completions,
 * scheduled publishing dispatches, and provider telemetry) without page refresh.
 */
export async function GET(req: NextRequest) {
  try {
    const decoded = await verifyBearerToken(req.headers.get('authorization'));
    enforceRateLimit({
      userUid: decoded.uid,
      bucket: 'studio_realtime_stream',
      maxRequests: 30,
      windowMs: 60_000,
      label: 'studio real-time stream',
    });

    const encoder = new TextEncoder();
    const userUid = decoded.uid;

    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        let closed = false;
        let lastFingerprint = '';
        const startedAt = Date.now();

        const safeEnqueue = (chunk: string) => {
          if (closed || req.signal.aborted) return;
          try {
            controller.enqueue(encoder.encode(chunk));
          } catch {
            closed = true;
          }
        };

        const closeStream = () => {
          if (closed) return;
          closed = true;
          try {
            controller.close();
          } catch {
            // Already closed
          }
        };

        req.signal.addEventListener('abort', closeStream, { once: true });

        try {
          safeEnqueue(
            `event: connected\ndata: ${JSON.stringify({
              ok: true,
              mode: 'realtime_sse',
              connectedAt: new Date().toISOString(),
            })}\n\n`
          );

          await syncPendingRealtimeJobsForUser(userUid);
          const initial = await loadRealtimeWorkspaceSnapshot(userUid);
          lastFingerprint = initial.fingerprint;
          safeEnqueue(`event: workspace_update\ndata: ${JSON.stringify(initial.payload)}\n\n`);

          while (!closed && !req.signal.aborted && Date.now() - startedAt < STREAM_MAX_DURATION_MS) {
            await new Promise<void>((resolve) => {
              const timer = setTimeout(resolve, STREAM_POLL_INTERVAL_MS);
              req.signal.addEventListener(
                'abort',
                () => {
                  clearTimeout(timer);
                  resolve();
                },
                { once: true }
              );
            });

            if (closed || req.signal.aborted) break;

            await syncPendingRealtimeJobsForUser(userUid);
            const current = await loadRealtimeWorkspaceSnapshot(userUid);
            if (current.fingerprint !== lastFingerprint) {
              lastFingerprint = current.fingerprint;
              safeEnqueue(`event: workspace_update\ndata: ${JSON.stringify(current.payload)}\n\n`);
            } else {
              safeEnqueue(`: keepalive ${Date.now()}\n\n`);
            }
          }
        } catch {
          safeEnqueue(
            `event: stream_error\ndata: ${JSON.stringify({
              error: 'Real-time studio stream interrupted; reconnecting.',
            })}\n\n`
          );
        } finally {
          closeStream();
        }
      },
    });

    return new Response(stream, {
      status: 200,
      headers: {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-store, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      },
    });
  } catch (error: unknown) {
    return toApiErrorResponse(error, 'Failed to establish real-time studio stream.');
  }
}
