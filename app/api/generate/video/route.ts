import { NextRequest, NextResponse } from 'next/server';
import { and, eq } from 'drizzle-orm';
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
import { downloadAndStoreExternalVideoToR2, readJsonRequestBodyWithLimit, renewStoredMediaUrl } from '@/src/lib/crypto-and-storage.ts';
import { db } from '@/src/db/index.ts';
import { assets, providerTasks, providerUsage, renderJobs, scenes } from '@/src/db/schema.ts';
import { getInitialProviderTaskStatus } from '@/src/lib/provider-task-status.ts';

async function downloadAndStoreGeneratedVideo(params: {
  sourceUrl: string;
  objectKey: string;
}): Promise<{
  signedUrl: string;
  objectKey: string;
  storageProvider: string;
  sizeBytes: number;
}> {
  const uploaded = await downloadAndStoreExternalVideoToR2({
    sourceUrl: params.sourceUrl,
    objectKey: params.objectKey,
  });
  if (!uploaded.uploadedToR2 || uploaded.storageProvider !== 'cloudflare_r2') {
    throw new Error('Generated video was not durably persisted to Cloudflare R2.');
  }
  return {
    signedUrl: uploaded.signedUrl,
    objectKey: uploaded.objectKey,
    storageProvider: uploaded.storageProvider,
    sizeBytes: uploaded.sizeBytes,
  };
}

 
async function getPersistedProviderTaskOutputUrl(params: {
  userUid: string;
  providerName: 'videogen' | 'everypixel_video';
  objectKey: string;
}): Promise<string | null> {
  const [asset] = await db
    .select()
    .from(assets)
    .where(and(
      eq(assets.userUid, params.userUid),
      eq(assets.providerName, params.providerName),
      eq(assets.objectKey, params.objectKey)
    ))
    .limit(1);
  if (!asset) return null;
  if (asset.storageProvider !== 'cloudflare_r2' && asset.storageProvider !== 'local_signed') {
    throw new Error('Stored provider-task output has an unsupported storage provider.');
  }
  const signedUrl = await renewStoredMediaUrl({
    objectKey: asset.objectKey,
    storageProvider: asset.storageProvider,
    contentType: asset.mimeType,
  });
  await db.update(assets).set({ mediaUrl: signedUrl }).where(eq(assets.id, asset.id));
  return signedUrl;
}

export async function GET(req: NextRequest) {
  try {
    const decoded = await verifyBearerToken(req.headers.get('authorization'));
    const videoGenRunId = req.nextUrl.searchParams.get('videoGenRunId')?.trim() || '';
    const taskId = req.nextUrl.searchParams.get('taskId')?.trim() || '';
    const sceneIdRaw = req.nextUrl.searchParams.get('sceneId');
    const requestedSceneId = sceneIdRaw === null ? null : Number(sceneIdRaw);

    if (videoGenRunId) {
      const [task] = await db
        .select()
        .from(providerTasks)
        .where(and(
          eq(providerTasks.providerName, 'videogen'),
          eq(providerTasks.externalTaskId, videoGenRunId),
          eq(providerTasks.userUid, decoded.uid)
        ))
        .limit(1);
      if (!task) {
        return NextResponse.json({ error: 'Video generation task was not found.' }, { status: 404 });
      }
      if (sceneIdRaw !== null && (!Number.isSafeInteger(requestedSceneId) || task.sceneId !== requestedSceneId)) {
        return NextResponse.json({ error: 'Video generation task was not found.' }, { status: 404 });
      }

      const videoGenObjectKey = `vault/${decoded.uid}/videos/videogen_task_${task.id}.mp4`;
      const existingVideoGenUrl = await getPersistedProviderTaskOutputUrl({
        userUid: decoded.uid,
        providerName: 'videogen',
        objectKey: videoGenObjectKey,
      });
      if (existingVideoGenUrl) {
        await db.update(providerTasks).set({ status: 'completed', updatedAt: new Date() }).where(eq(providerTasks.id, task.id));
        if (task.sceneId !== null) {
          await db.update(scenes).set({ videoClipUrl: existingVideoGenUrl }).where(eq(scenes.id, task.sceneId));
        }
        return NextResponse.json({
          videoGenRunId,
          status: 'succeeded',
          downloadUrl: existingVideoGenUrl,
          note: 'VideoGen output was already persisted; renewed its signed URL.',
        });
      }

      const vgPoll = await pollVideoGenWorkflowRun(videoGenRunId);
      const taskStatus = vgPoll.status === 'succeeded' ? 'completed' : vgPoll.status === 'failed' ? 'failed' : 'pending';
      await db.update(providerTasks).set({ status: taskStatus, updatedAt: new Date() }).where(eq(providerTasks.id, task.id));
      let persistedUrl: string | null = null;
      if (vgPoll.status === 'succeeded') {
        if (!vgPoll.downloadUrl) {
          return NextResponse.json(
            { videoGenRunId, status: 'failed', error: 'VideoGen completed without a downloadable MP4 asset.' },
            { status: 502 }
          );
        }
        const stored = await downloadAndStoreGeneratedVideo({
          sourceUrl: vgPoll.downloadUrl,
          objectKey: videoGenObjectKey,
        });
        persistedUrl = stored.signedUrl;
        if (task.sceneId !== null) {
          await db.update(scenes).set({ videoClipUrl: stored.signedUrl }).where(eq(scenes.id, task.sceneId));
        }
        await db.insert(assets).values({
          userUid: decoded.uid,
          projectId: task.projectId,
          sceneId: task.sceneId,
          title: 'VideoGen AI Video',
          assetType: 'video',
          storageProvider: stored.storageProvider,
          objectKey: stored.objectKey,
          mediaUrl: stored.signedUrl,
          mimeType: 'video/mp4',
          aspectRatio: '16:9',
          sizeBytes: stored.sizeBytes,
          promptUsed: `VideoGen workflow ${videoGenRunId}`,
          providerName: 'videogen',
        }).onConflictDoNothing();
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

    const [task] = await db
      .select()
      .from(providerTasks)
      .where(and(
        eq(providerTasks.providerName, 'everypixel_video'),
        eq(providerTasks.externalTaskId, taskId),
        eq(providerTasks.userUid, decoded.uid)
      ))
      .limit(1);
    if (!task) {
      return NextResponse.json({ error: 'Video generation task was not found.' }, { status: 404 });
    }
    if (sceneIdRaw !== null && (!Number.isSafeInteger(requestedSceneId) || task.sceneId !== requestedSceneId)) {
      return NextResponse.json({ error: 'Video generation task was not found.' }, { status: 404 });
    }

    const everypixelObjectKey = `vault/${decoded.uid}/videos/everypixel_task_${task.id}.mp4`;
    const existingEverypixelUrl = await getPersistedProviderTaskOutputUrl({
      userUid: decoded.uid,
      providerName: 'everypixel_video',
      objectKey: everypixelObjectKey,
    });
    if (existingEverypixelUrl) {
      await db.update(providerTasks).set({ status: 'completed', updatedAt: new Date() }).where(eq(providerTasks.id, task.id));
      if (task.sceneId !== null) {
        await db.update(scenes).set({ videoClipUrl: existingEverypixelUrl }).where(eq(scenes.id, task.sceneId));
      }
      return NextResponse.json({
        taskId,
        status: 'succeeded',
        videoUrl: existingEverypixelUrl,
        note: 'Everypixel output was already persisted; renewed its signed URL.',
      });
    }

    const poll = await pollEverypixelVideoStatus(taskId);
    const taskStatus = poll.status === 'succeeded' ? 'completed' : poll.status === 'failed' ? 'failed' : 'pending';
    await db.update(providerTasks).set({ status: taskStatus, updatedAt: new Date() }).where(eq(providerTasks.id, task.id));
    let persistedVideoUrl = poll.videoUrl;
    if (poll.status === 'succeeded' && poll.videoUrl) {
      const stored = await downloadAndStoreGeneratedVideo({
        sourceUrl: poll.videoUrl,
        objectKey: everypixelObjectKey,
      });
      persistedVideoUrl = stored.signedUrl;
      if (task.sceneId !== null) {
        await db.update(scenes).set({ videoClipUrl: stored.signedUrl }).where(eq(scenes.id, task.sceneId));
      }
      await db.insert(assets).values({
        userUid: decoded.uid,
        projectId: task.projectId,
        sceneId: task.sceneId,
        title: task.sceneId === null ? 'Everypixel AI Video Clip' : `Everypixel AI Video Clip #${task.sceneId}`,
        assetType: 'video',
        storageProvider: stored.storageProvider,
        objectKey: stored.objectKey,
        mediaUrl: stored.signedUrl,
        mimeType: 'video/mp4',
        aspectRatio: '16:9',
        sizeBytes: stored.sizeBytes,
        promptUsed: `Everypixel task ${taskId}`,
        providerName: 'everypixel_video',
      }).onConflictDoNothing();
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

    const parsedBody = await readJsonRequestBodyWithLimit(req, 1048576);
    if (!parsedBody.ok) {
      return NextResponse.json({ error: parsedBody.error }, { status: parsedBody.status });
    }
    const body = parsedBody.body;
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


        if (vg.workflowRunId) {
          await db.insert(providerTasks).values({
            userUid: decoded.uid,
            providerName: 'videogen',
            externalTaskId: vg.workflowRunId,
            projectId,
            sceneId: null,
            status: vg.status === 'succeeded' ? 'completed' : vg.status === 'failed' ? 'failed' : 'pending',
          }).onConflictDoNothing();
        }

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

        let r2SignedUrl: string | null = null;
        let r2ObjectKey: string | null = null;
        let fileSizeBytes: number | null = null;

        if (vg.status === 'succeeded') {
          if (!vg.downloadUrl) {
            throw new Error('VideoGen reported success without a downloadable MP4 asset.');
          }
          const stored = await downloadAndStoreGeneratedVideo({
            sourceUrl: vg.downloadUrl,
            objectKey: `renders/${decoded.uid}/videogen_${vg.workflowRunId || Date.now()}.mp4`,
          });
          r2SignedUrl = stored.signedUrl;
          r2ObjectKey = stored.objectKey;
          fileSizeBytes = stored.sizeBytes;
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
              status: vg.status === 'succeeded' && r2SignedUrl ? 'completed' : 'rendering',
              progress: vg.status === 'succeeded' && r2SignedUrl ? 100 : 45,
              outputUrl: r2SignedUrl,
              r2ObjectKey,
              durationSec: Math.max(15, Math.round(durationSec || 30)),
              fileSizeBytes,
              videoCodec: 'h264/aac (videogen)',
            })
            .returning();
          createdRenderJob = rj;

          if (vg.status === 'succeeded' && r2SignedUrl && r2ObjectKey && fileSizeBytes !== null) {
            await db.insert(assets).values({
              userUid: decoded.uid,
              projectId,
              title: `VideoGen Script-to-Video (${body.visualPacing || 'MEDIUM'})`,
              assetType: 'video',
              storageProvider: 'cloudflare_r2',
              objectKey: r2ObjectKey,
              mediaUrl: r2SignedUrl,
              mimeType: 'video/mp4',
              aspectRatio,
              durationSec: Math.max(15, Math.round(durationSec || 30)),
              sizeBytes: fileSizeBytes,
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

      if (result.videoGenRunId) {
        await db.insert(providerTasks).values({
          userUid: decoded.uid,
          providerName: 'videogen',
          externalTaskId: result.videoGenRunId,
          projectId: verifiedProjectId,
          sceneId,
          status: getInitialProviderTaskStatus(result.providerUsed, result.videoUrl),
        }).onConflictDoNothing();
      }
      if (result.everypixelTaskId) {
        await db.insert(providerTasks).values({
          userUid: decoded.uid,
          providerName: 'everypixel_video',
          externalTaskId: result.everypixelTaskId,
          projectId: verifiedProjectId,
          sceneId,
          status: getInitialProviderTaskStatus(result.providerUsed, result.videoUrl),
        }).onConflictDoNothing();
      }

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
