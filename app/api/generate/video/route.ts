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
import { generateSceneVideoClip } from '@/src/lib/provider-registry.ts';
import { db } from '@/src/db/index.ts';
import { assets, providerUsage, scenes } from '@/src/db/schema.ts';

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
    if (sceneId) {
      const [existingScene] = await db.select().from(scenes).where(eq(scenes.id, sceneId));
      if (!existingScene || !(await verifyProjectOwnership(existingScene.projectId, decoded.uid))) {
        throw new ForbiddenError('You do not have permission to modify this scene.');
      }
      verifiedProjectId = existingScene.projectId;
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
      });

      if (sceneId && result.videoUrl) {
        await db
          .update(scenes)
          .set({
            videoClipUrl: result.videoUrl,
            cameraMovement,
          })
          .where(eq(scenes.id, sceneId));

        await db.insert(assets).values({
          userUid: decoded.uid,
          projectId: verifiedProjectId,
          sceneId,
          title: `Scene Clip #${sceneId} (${cameraMovement})`,
          assetType: 'video',
          storageProvider: 'cloudflare_r2',
          objectKey: `vault/${decoded.uid}/videos/clip_${sceneId}_${Date.now()}.mp4`,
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
