import { NextRequest } from 'next/server';
import { and, eq, inArray, lte } from 'drizzle-orm';
import { verifyBearerToken, toApiErrorResponse } from '@/src/lib/firebase-admin.ts';
import { enforceRateLimit } from '@/src/lib/rate-limit.ts';
import { db } from '@/src/db/index.ts';
import { profiles, renderJobs, publishingJobs } from '@/src/db/schema.ts';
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
        if (vgStatus.status === 'succeeded' && vgStatus.downloadUrl) {
          const safeCheck = validateSafeExternalUrl(vgStatus.downloadUrl);
          if (safeCheck.valid) {
            const dlRes = await fetch(vgStatus.downloadUrl, {
              signal: AbortSignal.timeout(30000),
              redirect: 'error',
            });
            if (!dlRes.ok) {
              throw new Error(`VideoGen background download failed with HTTP ${dlRes.status}.`);
            }
            const contentType = (dlRes.headers.get('content-type') || '')
              .split(';')[0]
              .trim()
              .toLowerCase();
            if (
              contentType &&
              !['video/mp4', 'application/octet-stream', 'binary/octet-stream'].includes(contentType)
            ) {
              throw new Error(`VideoGen background download returned unexpected content type: ${contentType}.`);
            }
            const declaredSize = Number(dlRes.headers.get('content-length') || 0);
            const maxVideoBytes = 512 * 1024 * 1024;
            if (declaredSize > maxVideoBytes) {
              throw new Error('VideoGen background MP4 exceeds the 512 MB asset limit.');
            }
            const arrBuf = await dlRes.arrayBuffer();
            if (
              arrBuf.byteLength <= 1024 ||
              arrBuf.byteLength > maxVideoBytes ||
              (declaredSize > 0 && arrBuf.byteLength !== declaredSize)
            ) {
              throw new Error('VideoGen background MP4 is empty, oversized, or truncated.');
            }
            const cloudKey = `renders/${userUid}/project_${job.projectId}_videogen_${job.id}.mp4`;
            const uploaded = await uploadMediaBufferToR2({
              objectKey: cloudKey,
              body: Buffer.from(arrBuf),
              contentType: 'video/mp4',
            });
            if (!uploaded.uploadedToR2 || uploaded.storageProvider !== 'cloudflare_r2') {
              throw new Error('VideoGen background MP4 was not durably persisted to Cloudflare R2.');
            }
            await db
              .update(renderJobs)
              .set({
                status: 'completed',
                progress: 100,
                outputUrl: uploaded.signedUrl,
                r2ObjectKey: cloudKey,
                fileSizeBytes: uploaded.sizeBytes,
                videoCodec: 'h264/aac (videogen)',
                updatedAt: new Date(),
              })
              .where(eq(renderJobs.id, job.id));
          }
        } else if (vgStatus.status === 'failed') {
          await db
            .update(renderJobs)
            .set({
              status: 'failed',
              updatedAt: new Date(),
            })
            .where(eq(renderJobs.id, job.id));
        }
        continue;
      }

      const cloudStatus = await pollJson2VideoRenderStatus(job.externalRenderId);
      if (cloudStatus.status === 'done' && cloudStatus.videoUrl) {
        const safeCheck = validateSafeExternalUrl(cloudStatus.videoUrl);
        if (safeCheck.valid) {
          const dlRes = await fetch(cloudStatus.videoUrl, { signal: AbortSignal.timeout(12000) });
          if (dlRes.ok) {
            const arrBuf = await dlRes.arrayBuffer();
            if (arrBuf.byteLength > 1024) {
              const cloudKey = `renders/${userUid}/project_${job.projectId}_json2video_${job.id}.mp4`;
              const uploaded = await uploadMediaBufferToR2({
                objectKey: cloudKey,
                body: Buffer.from(arrBuf),
                contentType: 'video/mp4',
              });
              await db
                .update(renderJobs)
                .set({
                  status: 'completed',
                  progress: 100,
                  outputUrl: uploaded.signedUrl,
                  r2ObjectKey: cloudKey,
                  fileSizeBytes: arrBuf.byteLength,
                  videoCodec: 'h264/aac (json2video)',
                  updatedAt: new Date(),
                })
                .where(eq(renderJobs.id, job.id));
            }
          }
        }
      } else if (cloudStatus.status === 'error') {
        await db
          .update(renderJobs)
          .set({
            status: 'failed',
            updatedAt: new Date(),
          })
          .where(eq(renderJobs.id, job.id));
      }
    } catch {
      // Non-fatal: retry on next stream cycle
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
