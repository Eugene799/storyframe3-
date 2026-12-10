import { NextRequest, NextResponse } from 'next/server';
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
import { generateVoiceoverNarration } from '@/src/lib/provider-registry.ts';
import { db } from '@/src/db/index.ts';
import { assets, scenes, providerUsage } from '@/src/db/schema.ts';
import { eq } from 'drizzle-orm';

export async function POST(req: NextRequest) {
  try {
    const decoded = await verifyBearerToken(req.headers.get('authorization'));
    enforceRateLimit({
      userUid: decoded.uid,
      bucket: 'generate_voice',
      maxRequests: 20,
      windowMs: 60_000,
      label: 'AI voiceover',
    });

    await ensureDirectorProfileAndSeed(
      decoded.uid,
      decoded.email || `${decoded.uid}@users.storyframe.studio`,
      decoded.name
    );

    const body = await req.json();
    const text = String(body.text || '').trim();
    const voiceName = String(body.voiceName || 'Kore');
    const stylePrompt = String(body.stylePrompt || 'Clear, authoritative documentary narrator');
    const sceneId = body.sceneId ? Number(body.sceneId) : null;
    const projectId = body.projectId ? Number(body.projectId) : null;

    if (!text) {
      return NextResponse.json({ error: 'Narration script text is required.' }, { status: 400 });
    }

    let verifiedProjectId = projectId;
    if (sceneId) {
      const [existingScene] = await db.select().from(scenes).where(eq(scenes.id, sceneId));
      if (!existingScene || !(await verifyProjectOwnership(existingScene.projectId, decoded.uid))) {
        throw new ForbiddenError('You do not have permission to attach voiceover to this scene.');
      }
      verifiedProjectId = existingScene.projectId;
    } else if (projectId && !(await verifyProjectOwnership(projectId, decoded.uid))) {
      throw new ForbiddenError('You do not have permission to attach voiceover to this project.');
    }

    const ledger = await checkAndDeductCredits({
      userUid: decoded.uid,
      creditsRequired: estimateOperationCreditCost({ operation: 'generate_voice' }),
      operationType: 'generate_voice',
      operationLabel: `Neural Voiceover (${voiceName})`,
      projectId: verifiedProjectId,
      metadata: { sceneId, voiceName },
    });

    try {
      const result = await generateVoiceoverNarration({
        text,
        voiceName,
        stylePrompt,
        durationSec: Number(body.durationSec) || 5,
      });

      const objectKey = `vault/${decoded.uid}/audio/voice_${voiceName.toLowerCase()}_${Date.now()}.wav`;
      const [savedAsset] = await db
        .insert(assets)
        .values({
          userUid: decoded.uid,
          projectId: verifiedProjectId,
          sceneId,
          title: `Voiceover (${voiceName}): "${text.slice(0, 36)}..."`,
          assetType: 'audio',
          storageProvider: 'cloudflare_r2',
          objectKey,
          mediaUrl: result.audioDataUrl,
          mimeType: 'audio/wav',
          aspectRatio: '16:9',
          durationSec: Number(body.durationSec) || 5,
          sizeBytes: 184000,
          promptUsed: text,
          providerName: result.providerUsed,
        })
        .returning();

      if (sceneId) {
        await db
          .update(scenes)
          .set({
            audioClipUrl: result.audioDataUrl,
            voiceName,
            updatedAt: new Date(),
          })
          .where(eq(scenes.id, sceneId));
      }

      await db.insert(providerUsage).values({
        userUid: decoded.uid,
        providerName: result.providerUsed,
        taskType: 'speech',
        modelName: result.modelUsed,
        unitsConsumed: text.length,
        costUsd: 0.015,
        latencyMs: result.latencyMs,
        success: true,
      });

      return NextResponse.json({
        asset: savedAsset,
        audioDataUrl: result.audioDataUrl,
        providerUsed: result.providerUsed,
        modelUsed: result.modelUsed,
        creditsDeducted: ledger.creditsDeducted,
        creditsRemaining: ledger.balanceAfter,
      });
    } catch (voiceError) {
      await refundCreditsOnFailure({
        userUid: decoded.uid,
        creditsToRefund: ledger.creditsDeducted,
        operationType: 'generate_voice',
        projectId: verifiedProjectId,
        reason: voiceError instanceof Error ? voiceError.message : 'Voice generation failed',
      });
      throw voiceError;
    }
  } catch (error: unknown) {
    return toApiErrorResponse(error, 'Voice generation failed');
  }
}
