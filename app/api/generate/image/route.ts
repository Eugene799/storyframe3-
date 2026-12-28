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
import { generateSceneImageAsset } from '@/src/lib/provider-registry.ts';
import { persistSceneImageToR2 } from '@/src/lib/crypto-and-storage.ts';
import { db } from '@/src/db/index.ts';
import { assets, providerUsage } from '@/src/db/schema.ts';
import { and, desc, eq } from 'drizzle-orm';

export async function POST(req: NextRequest) {
  try {
    const decoded = await verifyBearerToken(req.headers.get('authorization'));
    enforceRateLimit({
      userUid: decoded.uid,
      bucket: 'generate_image',
      maxRequests: 15,
      windowMs: 60_000,
      label: 'AI image generation',
    });

    await ensureDirectorProfileAndSeed(
      decoded.uid,
      decoded.email || `${decoded.uid}@users.storyframe.studio`,
      decoded.name
    );

    const body = await req.json();
    const prompt = String(body.prompt || '').trim();
    const title = String(body.title || prompt.slice(0, 48) || 'Generated Studio Visual').trim();
    const aspectRatio = String(body.aspectRatio || '16:9');
    const projectId = body.projectId ? Number(body.projectId) : null;

    if (!prompt) {
      return NextResponse.json({ error: 'Visual prompt is required to synthesize an image.' }, { status: 400 });
    }

    if (projectId && !(await verifyProjectOwnership(projectId, decoded.uid))) {
      throw new ForbiddenError('You do not have permission to attach assets to this project.');
    }

    const ledger = await checkAndDeductCredits({
      userUid: decoded.uid,
      creditsRequired: estimateOperationCreditCost({ operation: 'generate_image' }),
      operationType: 'generate_image',
      operationLabel: 'AI Image Synthesis',
      projectId,
      metadata: { aspectRatio },
    });

    try {
      const recentImages = await db
        .select({ mediaUrl: assets.mediaUrl })
        .from(assets)
        .where(and(eq(assets.userUid, decoded.uid), eq(assets.assetType, 'image')))
        .orderBy(desc(assets.createdAt))
        .limit(10);

      const result = await generateSceneImageAsset({
        prompt,
        aspectRatio,
        fallbackIndex: Math.floor(Math.random() * 24),
        seed: Math.floor(Math.random() * 2147483640) + 1,
        excludeUrls: recentImages.map((r) => r.mediaUrl).filter(Boolean),
      });

      if (result.isFallback) {
        await refundCreditsOnFailure({
          userUid: decoded.uid,
          creditsToRefund: ledger.creditsDeducted,
          operationType: 'generate_image',
          projectId,
          reason: 'No live image provider returned a generated image; static fallback was rejected.',
        });
        return NextResponse.json(
          {
            error: 'No live image provider succeeded. No placeholder image was saved and your credits were refunded.',
            providerUsed: result.providerUsed,
            modelUsed: result.modelUsed,
            isFallback: true,
            creditsRefunded: ledger.creditsDeducted,
          },
          { status: 503 }
        );
      }

      const persisted = await persistSceneImageToR2({
        imageUrl: result.imageUrl,
        objectKeyPrefix: `vault/${decoded.uid}/images/img_${Date.now()}`,
      });

      const [savedAsset] = await db
        .insert(assets)
        .values({
          userUid: decoded.uid,
          projectId,
          title,
          assetType: 'image',
          storageProvider: persisted.storageProvider,
          objectKey: persisted.objectKey,
          mediaUrl: persisted.mediaUrl,
          mimeType: persisted.mimeType,
          aspectRatio,
          sizeBytes: persisted.sizeBytes,
          promptUsed: prompt,
          providerName: result.providerUsed,
        })
        .returning();

      await db.insert(providerUsage).values({
        userUid: decoded.uid,
        providerName: result.providerUsed,
        taskType: 'image',
        modelName: result.modelUsed,
        unitsConsumed: 1,
        costUsd: result.providerUsed === 'cloudflare_workers_ai' || result.isFallback ? 0 : 0.03,
        latencyMs: result.latencyMs,
        success: !result.isFallback,
        errorMessage: result.isFallback ? 'All image providers fell back to static reference' : null,
      });

      return NextResponse.json({
        asset: savedAsset,
        providerUsed: result.providerUsed,
        modelUsed: result.modelUsed,
        isFallback: Boolean(result.isFallback),
        storageProvider: persisted.storageProvider,
        creditsDeducted: ledger.creditsDeducted,
        creditsRemaining: ledger.balanceAfter,
      });
    } catch (genError) {
      await refundCreditsOnFailure({
        userUid: decoded.uid,
        creditsToRefund: ledger.creditsDeducted,
        operationType: 'generate_image',
        projectId,
        reason: genError instanceof Error ? genError.message : 'Image synthesis failed',
      });
      throw genError;
    }
  } catch (error: unknown) {
    return toApiErrorResponse(error, 'Image synthesis failed');
  }
}
