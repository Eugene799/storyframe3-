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
import { db } from '@/src/db/index.ts';
import { assets, providerUsage } from '@/src/db/schema.ts';
import { persistDataUriMedia, signMediaObjectKey } from '@/src/lib/crypto-and-storage.ts';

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
      const result = await generateSceneImageAsset({
        prompt,
        aspectRatio,
        fallbackIndex: Math.floor(Math.random() * 4),
      });

      const objectKey = `vault/${decoded.uid}/images/img_${Date.now()}.png`;
      // Store real bytes for inline data URIs and keep the DB row small.
      const persisted = result.imageUrl.startsWith('data:')
        ? await persistDataUriMedia({ dataUri: result.imageUrl, objectKey })
        : null;
      const [savedAsset] = await db
        .insert(assets)
        .values({
          userUid: decoded.uid,
          projectId,
          title,
          assetType: 'image',
          storageProvider: persisted ? 'cloudflare_r2' : 'external_provider',
          objectKey: persisted?.objectKey || objectKey,
          mediaUrl: persisted ? '' : result.imageUrl,
          mimeType: 'image/png',
          aspectRatio,
          sizeBytes: persisted?.sizeBytes ?? 342000,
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
        costUsd: 0.03,
        latencyMs: result.latencyMs,
        success: true,
      });

      const freshImageUrl = persisted
        ? (await signMediaObjectKey(persisted.objectKey, 'image/png')) || persisted.mediaUrl
        : result.imageUrl;

      return NextResponse.json({
        asset: { ...savedAsset, mediaUrl: freshImageUrl },
        imageUrl: freshImageUrl,
        providerUsed: result.providerUsed,
        modelUsed: result.modelUsed,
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
