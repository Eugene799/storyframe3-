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
import { uploadMediaBufferToR2, validateSafeExternalUrl } from '@/src/lib/crypto-and-storage.ts';
import { db } from '@/src/db/index.ts';
import { assets, providerUsage } from '@/src/db/schema.ts';

function decodeDataUriImage(dataUri: string): { buffer: Buffer; mimeType: string; ext: string } | null {
  const match = /^data:(image\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/=]+)$/i.exec(dataUri.trim());
  if (!match) return null;
  const mimeType = match[1].toLowerCase();
  const ext = mimeType.includes('jpeg') || mimeType.includes('jpg') ? 'jpg' : mimeType.includes('webp') ? 'webp' : 'png';
  return { buffer: Buffer.from(match[2], 'base64'), mimeType, ext };
}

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

      let mediaUrl = result.imageUrl;
      let mimeType = 'image/png';
      let sizeBytes = 0;
      let storageProvider: string = 'cloudflare_r2';
      let ext = 'png';
      let imageBuffer: Buffer | null = null;

      const decodedData = decodeDataUriImage(result.imageUrl);
      if (decodedData) {
        imageBuffer = decodedData.buffer;
        mimeType = decodedData.mimeType;
        ext = decodedData.ext;
      } else if (result.imageUrl.startsWith('https://')) {
        const safeCheck = validateSafeExternalUrl(result.imageUrl);
        if (safeCheck.valid) {
          const dlRes = await fetch(result.imageUrl, { signal: AbortSignal.timeout(10000) }).catch(() => null);
          if (dlRes?.ok) {
            const ct = (dlRes.headers.get('content-type') || 'image/jpeg').split(';')[0].trim().toLowerCase();
            if (ct.startsWith('image/')) {
              const ab = await dlRes.arrayBuffer();
              if (ab.byteLength > 256) {
                imageBuffer = Buffer.from(ab);
                mimeType = ct;
                ext = ct.includes('png') ? 'png' : ct.includes('webp') ? 'webp' : 'jpg';
              }
            }
          }
        }
      }

      const objectKey = `vault/${decoded.uid}/images/img_${Date.now()}.${ext}`;
      if (imageBuffer && imageBuffer.byteLength > 0) {
        sizeBytes = imageBuffer.byteLength;
        const uploaded = await uploadMediaBufferToR2({
          objectKey,
          body: imageBuffer,
          contentType: mimeType,
        });
        mediaUrl = uploaded.signedUrl;
        storageProvider = uploaded.storageProvider;
      }

      const [savedAsset] = await db
        .insert(assets)
        .values({
          userUid: decoded.uid,
          projectId,
          title,
          assetType: 'image',
          storageProvider,
          objectKey,
          mediaUrl,
          mimeType,
          aspectRatio,
          sizeBytes,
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
        costUsd: result.providerUsed === 'cloudflare_workers_ai' ? 0 : 0.03,
        latencyMs: result.latencyMs,
        success: true,
      });

      return NextResponse.json({
        asset: savedAsset,
        providerUsed: result.providerUsed,
        modelUsed: result.modelUsed,
        storageProvider,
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
