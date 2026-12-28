import { NextRequest, NextResponse } from 'next/server';
import { eq } from 'drizzle-orm';
import {
  verifyBearerToken,
  toApiErrorResponse,
  ForbiddenError,
} from '@/src/lib/firebase-admin.ts';
import { ensureDirectorProfileAndSeed, verifyProjectOwnership } from '@/src/lib/studio-repository.ts';
import {
  checkAndDeductCredits,
  estimateOperationCreditCost,
  refundCreditsOnFailure,
} from '@/src/lib/credit-ledger.ts';
import { enforceRateLimit } from '@/src/lib/rate-limit.ts';
import {
  generateSceneVideoClip,
  pollEverypixelVideoStatus,
  executeVideoGenScriptToVideo,
  pollVideoGenWorkflowRun,
} from '@/src/lib/provider-registry.ts';
import { uploadMediaBufferToR2, validateSafeExternalUrl } from '@/src/lib/crypto-and-storage.ts';
import { db } from '@/src/db/index.ts';
import { assets, providerUsage, renderJobs, scenes } from '@/src/db/schema.ts';

async function downloadAndStoreGeneratedVideo(params: {
  sourceUrl: string;
  objectKey: string;
}): Promise<{
  signedUrl: string;
  objectKey: string;
  storageProvider: string;
  sizeBytes: number;
}> {
  const safe = validateSafeExternalUrl(params.sourceUrl);
  if (!safe.valid) throw new Error('Generated video URL failed external URL safety validation.');
  const response = await fetch(params.sourceUrl, {
    signal: AbortSignal.timeout(30000),
    redirect: 'error',
  });
  if (!response.ok) throw new Error(`Generated video download failed with HTTP ${response.status}.`);
  const contentLength = Number(response.headers.get('content-length') || 0);
  if (contentLength > 512 * 1024 * 1024) throw new Error('Generated video exceeds the 512 MB asset limit.');
  const body = Buffer.from(await response.arrayBuffer());
  if (body.byteLength <= 1024) throw new Error('Generated video download was empty or incomplete.');
  if (body.byteLength > 512 * 1024 * 1024) throw new Error('Generated video exceeds the 512 MB asset limit.');
  const uploaded = await uploadMediaBufferToR2({
    objectKey: params.objectKey,
    body,
    contentType: 'video/mp4',
  });
  return {
    signedUrl: uploaded.signedUrl,
    objectKey: uploaded.objectKey,
    storageProvider: uploaded.storageProvider,
    sizeBytes: uploaded.sizeBytes,
  };
}

export async function GET(req: NextRequest) {
  try {
    const decoded = await verifyBearerToken(req.headers.get('authorization'));
    const videoGenRunId = req.nextUrl.searchParams.get('videoGenRunId')?.trim() || '';
    const taskId = req.nextUrl.searchParams.get('taskId')?.trim() || '';
    const sceneIdRaw = req.nextUrl.searchParams.get('sceneId');
    const sceneId = sceneIdRaw ? Number(sceneIdRaw) : null;

    if (videoGenRunId) {
      const vgPoll = await pollVideoGenWorkflowRun(videoGenRunId);
      let persistedUrl = vgPoll.downloadUrl;
      if (vgPoll.status === 'succeeded' && vgPoll.downloadUrl) {
        const safe = validateSafeExternalUrl(vgPoll.downloadUrl);
        if (safe.valid) {
          const dl = await fetch(vgPoll.downloadUrl, { signal: AbortSignal.timeout(15000) }).catch(() => null);
          if (dl?.ok) {
            const buf = Buffer.from(await dl.arrayBuffer());
            if (buf.byteLength > 1024) {
              const r2Upload = await uploadMediaBufferToR2({
                objectKey: `vault/${decoded.uid}/videos/videogen_${videoGenRunId}_${Date.now()}.mp4`,
                body: buf,
                contentType: 'video/mp4',
              });
              persistedUrl = r2Upload.signedUrl;
            }
          }
        }
      }
      return NextResponse.json({
        videoGenRunId,
        status: vgPoll.status,
        downloadUrl: persistedUrl,
        note: vgPoll.note,
        error: vgPoll.error,
      });
    }

    if (!taskId) {
      return NextResponse.json(
        { error: 'taskId or videoGenRunId query parameter is required.' },
        { status: 400 }
      );
    }

    let verifiedProjectId: number | null = null;
    if (sceneId) {
      const [existingScene] = await db.select().from(scenes).where(eq(scenes.id, sceneId));
      if (!existingScene || !(await verifyProjectOwnership(existingScene.projectId, decoded.uid))) {
        throw new ForbiddenError('You do not have permission to access this scene.');
      }
      verifiedProjectId = existingScene.projectId;
    }

    const poll = await pollEverypixelVideoStatus(taskId);
    let persistedVideoUrl = poll.videoUrl;
    if (poll.status === 'succeeded' && poll.videoUrl && sceneId) {
      const stored = await downloadAndStoreGeneratedVideo({
        sourceUrl: poll.videoUrl,
        objectKey: `vault/${decoded.uid}/videos/everypixel_${sceneId}_${Date.now()}.mp4`,
      });
      persistedVideoUrl = stored.signedUrl;
      await db
        .update(scenes)
        .set({ videoClipUrl: stored.signedUrl })
        .where(eq(scenes.id, sceneId));

      await db.insert(assets).values({
        userUid: decoded.uid,
        projectId: verifiedProjectId,
        sceneId,
        title: `Everypixel AI Video Clip #${sceneId}`,
        assetType: 'video',
        storageProvider: stored.storageProvider,
        objectKey: stored.objectKey,
        mediaUrl: stored.signedUrl,
        mimeType: 'video/mp4',
        aspectRatio: '16:9',
        sizeBytes: stored.sizeBytes,
        promptUsed: `Everypixel task ${taskId}`,
        providerName: 'everypixel_video',
      });
    }

    return NextResponse.json({
      taskId,
      status: poll.status,
      videoUrl: persistedVideoUrl,
      error: poll.error,
    });
  } catch (error: unknown) {
    return toApiErrorResponse(error, 'Failed to poll AI video status');
  }
}

export async function POST(req: NextRequest) {
  try {
    const decoded = await verifyBearerToken(req.headers.get('authorization'));
    enforceRateLimit({
      userUid: decoded.uid,
      bucket: 'generate_video',
      maxRequests: 10,
      windowMs: 60_000,
      label: 'AI video motion',
    });

    await ensureDirectorProfileAndSeed(
      decoded.uid,
      decoded.email || `${decoded.uid}@users.storyframe.studio`,
      decoded.name
    );

    const body = await req.json();
    const action = String(body.action || body.mode || 'generate_scene_clip');
    const sceneId = body.sceneId ? Number(body.sceneId) : null;
    const projectId = body.projectId ? Number(body.projectId) : null;
    const prompt = String(body.prompt || body.script || '').trim();
    const aspectRatio = String(body.aspectRatio || '16:9');
    const durationSec = Number(body.durationSec || 6);
    const cameraMovement = String(body.cameraMovement || 'Slow Dolly In');

    if (action === 'videogen_script_to_video' || action === 'videogen_workflow') {
      if (!prompt) {
        return NextResponse.json(
          { error: 'A narration script is required to launch a VideoGen script-to-video workflow.' },
          { status: 400 }
        );
      }
      if (projectId && !(await verifyProjectOwnership(projectId, decoded.uid))) {
        throw new ForbiddenError('You do not have permission to access this project.');
      }

      const ledger = await checkAndDeductCredits({
        userUid: decoded.uid,
        creditsRequired: estimateOperationCreditCost({ operation: 'generate_video' }),
        operationType: 'videogen_workflow',
        operationLabel: 'VideoGen Script-to-Video Workflow',
        projectId,
        metadata: { aspectRatio, visualPacing: body.visualPacing || 'MEDIUM' },
      });

      try {
        const vg = await executeVideoGenScriptToVideo({
          script: prompt,
          aiStyle: body.aiStyle || body.visualStyle?.aiStyle,
          visualStyleLabel: body.visualStyleLabel,
          visualStyleType: body.visualStyle?.type || 'AI_IMAGE',
          visualPacing: body.visualPacing || 'MEDIUM',
          explicitQuality: body.quality || 'HIGH',
          aspectRatio,
          enableCaptions: body.enableCaptions !== false,
          convertImagesToVideos: body.convertImagesToVideos !== false,
          motionPrompt: body.motionPrompt,
          autoExport: body.autoExport !== false,
          maxPolls: 4,
          pollIntervalMs: 2500,
        });

        if (vg.status === 'unconfigured' || vg.status === 'failed') {
          await refundCreditsOnFailure({
            userUid: decoded.uid,
            creditsToRefund: ledger.creditsDeducted,
            operationType: 'videogen_workflow',
            projectId,
            reason: vg.error || vg.note,
          });
          return NextResponse.json(
            {
              error: vg.error || vg.note,
              status: vg.status,
              creditsRefunded: ledger.creditsDeducted,
            },
            { status: vg.status === 'unconfigured' ? 503 : 502 }
          );
        }

        let r2SignedUrl = vg.downloadUrl;
        let r2ObjectKey: string | null = null;
        let fileSizeBytes: number | null = null;

        if (vg.status === 'succeeded' && vg.downloadUrl && validateSafeExternalUrl(vg.downloadUrl).valid) {
          const dlRes = await fetch(vg.downloadUrl, { signal: AbortSignal.timeout(15000) }).catch(() => null);
          if (dlRes?.ok) {
            const buf = Buffer.from(await dlRes.arrayBuffer());
            if (buf.byteLength > 1024) {
              fileSizeBytes = buf.byteLength;
              r2ObjectKey = `renders/${decoded.uid}/videogen_${vg.workflowRunId || Date.now()}.mp4`;
              const uploaded = await uploadMediaBufferToR2({
                objectKey: r2ObjectKey,
                body: buf,
                contentType: 'video/mp4',
              });
              r2SignedUrl = uploaded.signedUrl;
            }
          }
        }

        let createdRenderJob = null;
        if (projectId) {
          const [rj] = await db
            .insert(renderJobs)
            .values({
              userUid: decoded.uid,
              projectId,
              renderProvider: 'videogen',
              externalRenderId: vg.workflowRunId ? `vg_run_${vg.workflowRunId}` : null,
              resolution: aspectRatio === '9:16' ? '1080x1920' : '1920x1080',
              aspectRatio,
              format: 'mp4',
              status: vg.status === 'succeeded' ? 'completed' : 'rendering',
              progress: vg.status === 'succeeded' ? 100 : 45,
              outputUrl: r2SignedUrl,
              r2ObjectKey,
              durationSec: Math.max(15, Math.round(durationSec || 30)),
              fileSizeBytes,
              videoCodec: 'h264/aac (videogen)',
            })
            .returning();
          createdRenderJob = rj;

          if (vg.status === 'succeeded' && r2SignedUrl) {
            await db.insert(assets).values({
              userUid: decoded.uid,
              projectId,
              title: `VideoGen Script-to-Video (${body.visualPacing || 'MEDIUM'})`,
              assetType: 'video',
              storageProvider: r2ObjectKey ? 'cloudflare_r2' : 'external',
              objectKey: r2ObjectKey || `videogen/${vg.workflowRunId || Date.now()}.mp4`,
              mediaUrl: r2SignedUrl,
              mimeType: 'video/mp4',
              aspectRatio,
              durationSec: Math.max(15, Math.round(durationSec || 30)),
              sizeBytes: fileSizeBytes || 2450000,
              promptUsed: prompt.slice(0, 500),
              providerName: 'videogen',
            });
          }
        }

        await db.insert(providerUsage).values({
          userUid: decoded.uid,
          providerName: 'videogen',
          taskType: 'video_workflow',
          modelName: `videogen-${String(body.quality || 'HIGH').toLowerCase()}`,
          unitsConsumed: 1,
          costUsd: 0.14,
          latencyMs: vg.latencyMs,
          success: true,
        });

        return NextResponse.json({
          status: vg.status,
          workflowRunId: vg.workflowRunId,
          projectId: vg.projectId,
          downloadUrl: r2SignedUrl,
          rawDownloadUrl: vg.downloadUrl,
          r2ObjectKey,
          renderJob: createdRenderJob,
          note: vg.note,
          creditsDeducted: ledger.creditsDeducted,
          creditsRemaining: ledger.balanceAfter,
        });
      } catch (err) {
        await refundCreditsOnFailure({
          userUid: decoded.uid,
          creditsToRefund: ledger.creditsDeducted,
          operationType: 'videogen_workflow',
          projectId,
          reason: err instanceof Error ? err.message : 'VideoGen workflow failed',
        });
        throw err;
      }
    }

    if (!prompt) {
      return NextResponse.json(
        { error: 'Video motion prompt is required to synthesize a scene clip.' },
        { status: 400 }
      );
    }

    let verifiedProjectId = projectId;
    let sceneReferenceImageUrl: string | null = null;
    if (sceneId) {
      const [existingScene] = await db.select().from(scenes).where(eq(scenes.id, sceneId));
      if (!existingScene || !(await verifyProjectOwnership(existingScene.projectId, decoded.uid))) {
        throw new ForbiddenError('You do not have permission to modify this scene.');
      }
      verifiedProjectId = existingScene.projectId;
      sceneReferenceImageUrl = existingScene.imageUrl;
    } else if (projectId && !(await verifyProjectOwnership(projectId, decoded.uid))) {
      throw new ForbiddenError('You do not have permission to modify this project.');
    }

    const ledger = await checkAndDeductCredits({
      userUid: decoded.uid,
      creditsRequired: estimateOperationCreditCost({ operation: 'generate_video' }),
      operationType: 'generate_video',
      operationLabel: 'AI Motion Clip Synthesis',
      projectId: verifiedProjectId,
      metadata: { sceneId, cameraMovement, durationSec },
    });

    try {
      const preferredProvider = body.preferredVideoProvider
        ? String(body.preferredVideoProvider)
        : undefined;
      const result = await generateSceneVideoClip({
        prompt: `${prompt}. Camera movement: ${cameraMovement}. Cinematic 60fps optical motion.`,
        aspectRatio,
        durationSec,
        referenceImageUrl: sceneReferenceImageUrl,
        enableVideoGen: preferredProvider === 'videogen' || body.enableVideoGen === true,
        maxVideoGenPolls: 3,
        enableEverypixelVideo: preferredProvider !== 'pexels' && preferredProvider !== 'ffmpeg_motion',
        maxEverypixelPolls: 6,
        preferredVideoProvider: preferredProvider,
        aiStyle: body.aiStyle ? String(body.aiStyle) : undefined,
        visualPacing: body.visualPacing || 'MEDIUM',
        convertImagesToVideos: body.convertImagesToVideos !== false,
      });

      let persistedVideoUrl = result.videoUrl;
      if (sceneId && result.videoUrl) {
        const stored = await downloadAndStoreGeneratedVideo({
          sourceUrl: result.videoUrl,
          objectKey: `vault/${decoded.uid}/videos/clip_${sceneId}_${Date.now()}.mp4`,
        });
        persistedVideoUrl = stored.signedUrl;
        await db
          .update(scenes)
          .set({
            videoClipUrl: stored.signedUrl,
            cameraMovement,
          })
          .where(eq(scenes.id, sceneId));

        await db.insert(assets).values({
          userUid: decoded.uid,
          projectId: verifiedProjectId,
          sceneId,
          title: `Scene Clip #${sceneId} (${cameraMovement})`,
          assetType: 'video',
          storageProvider: stored.storageProvider,
          objectKey: stored.objectKey,
          mediaUrl: stored.signedUrl,
          mimeType: 'video/mp4',
          aspectRatio,
          sizeBytes: stored.sizeBytes,
          promptUsed: prompt,
          providerName: result.providerUsed,
        });
      }

      await db.insert(providerUsage).values({
        userUid: decoded.uid,
        providerName: result.providerUsed,
        taskType: 'video',
        modelName: result.modelUsed,
        unitsConsumed: 1,
        costUsd: result.providerUsed === 'videogen' ? 0.14 : 0.03,
        latencyMs: result.latencyMs,
        success: true,
      });

      return NextResponse.json({
        videoUrl: persistedVideoUrl,
        everypixelTaskId: result.everypixelTaskId || null,
        videoGenRunId: result.videoGenRunId || null,
        providerUsed: result.providerUsed,
        modelUsed: result.modelUsed,
        note: result.note,
        motionEngineActive: true,
        creditsDeducted: ledger.creditsDeducted,
        creditsRemaining: ledger.balanceAfter,
      });
    } catch (videoError) {
      await refundCreditsOnFailure({
        userUid: decoded.uid,
        creditsToRefund: ledger.creditsDeducted,
        operationType: 'generate_video',
        projectId: verifiedProjectId,
        reason: videoError instanceof Error ? videoError.message : 'Video motion synthesis failed',
      });
      throw videoError;
    }
  } catch (error: unknown) {
    return toApiErrorResponse(error, 'Video motion synthesis failed');
  }
}
