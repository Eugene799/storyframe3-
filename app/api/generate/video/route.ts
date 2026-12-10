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
import { generateSceneVideoClip, pollEverypixelVideoStatus } from '@/src/lib/provider-registry.ts';
import { db } from '@/src/db/index.ts';
import { assets, providerUsage, scenes } from '@/src/db/schema.ts';
import { resolvePublicMediaUrl } from '@/src/lib/crypto-and-storage.ts';

export async function GET(req: NextRequest) {
  try {
    const decoded = await verifyBearerToken(req.headers.get('authorization'));
    const taskId = req.nextUrl.searchParams.get('taskId')?.trim() || '';
    const sceneIdRaw = req.nextUrl.searchParams.get('sceneId');
    const sceneId = sceneIdRaw ? Number(sceneIdRaw) : null;

    if (!taskId) {
      return NextResponse.json({ error: 'taskId query parameter is required.' }, { status: 400 });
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
    if (poll.status === 'succeeded' && poll.videoUrl && sceneId) {
      await db
        .update(scenes)
        .set({ videoClipUrl: poll.videoUrl })
        .where(eq(scenes.id, sceneId));

      await db.insert(assets).values({
        userUid: decoded.uid,
        projectId: verifiedProjectId,
        sceneId,
        title: `Everypixel AI Video Clip #${sceneId}`,
        assetType: 'video',
        storageProvider: 'cloudflare_r2',
        objectKey: `vault/${decoded.uid}/videos/everypixel_${sceneId}_${Date.now()}.mp4`,
        mediaUrl: poll.videoUrl,
        mimeType: 'video/mp4',
        aspectRatio: '16:9',
        sizeBytes: 2450000,
        promptUsed: `Everypixel task ${taskId}`,
        providerName: 'everypixel_video',
      });
    }

    return NextResponse.json({
      taskId,
      status: poll.status,
      videoUrl: poll.videoUrl,
      error: poll.error,
    });
  } catch (error: unknown) {
    return toApiErrorResponse(error, 'Failed to poll Everypixel video status');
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
    const sceneId = body.sceneId ? Number(body.sceneId) : null;
    const projectId = body.projectId ? Number(body.projectId) : null;
    const prompt = String(body.prompt || '').trim();
    const aspectRatio = String(body.aspectRatio || '16:9');
    const durationSec = Number(body.durationSec || 6);
    const cameraMovement = String(body.cameraMovement || 'Slow Dolly In');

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
      // Key-stored scenes have an empty imageUrl; sign a fresh public URL for the provider.
      sceneReferenceImageUrl = await resolvePublicMediaUrl({
        objectKey: existingScene.imageObjectKey,
        fallbackUrl: existingScene.imageUrl,
        contentType: 'image/png',
      });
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
      const result = await generateSceneVideoClip({
        prompt: `${prompt}. Camera movement: ${cameraMovement}. Cinematic 60fps optical motion.`,
        aspectRatio,
        durationSec,
        referenceImageUrl: sceneReferenceImageUrl,
        enableEverypixelVideo: true,
        maxEverypixelPolls: 6,
      });

      if (sceneId && result.videoUrl) {
        await db
          .update(scenes)
          .set({
            videoClipUrl: result.videoUrl,
            videoObjectKey: null,
            cameraMovement,
          })
          .where(eq(scenes.id, sceneId));

        await db.insert(assets).values({
          userUid: decoded.uid,
          projectId: verifiedProjectId,
          sceneId,
          title: `Scene Clip #${sceneId} (${cameraMovement})`,
          assetType: 'video',
          storageProvider: 'external_provider',
          objectKey: `external/${decoded.uid}/videos/clip_${sceneId}_${Date.now()}.mp4`,
          mediaUrl: result.videoUrl,
          mimeType: 'video/mp4',
          aspectRatio,
          sizeBytes: 1840000,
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
        costUsd: 0.03,
        latencyMs: result.latencyMs,
        success: true,
      });

      return NextResponse.json({
        videoUrl: result.videoUrl,
        everypixelTaskId: result.everypixelTaskId || null,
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
