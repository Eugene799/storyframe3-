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
import {
  generateVoiceoverNarration,
  alignAudioWithDeepgramNova2,
} from '@/src/lib/provider-registry.ts';
import {
  sanitizeNarrationForTts,
  validateCompleteNarrationSentence,
} from '@/src/lib/script-sanitizer-and-bible.ts';
import { measureAudioDataUriDurationSec } from '@/src/lib/visual-qa-gate.ts';
import { uploadMediaBufferToR2   readJsonRequestBodyWithLimit,
} from '@/src/lib/crypto-and-storage.ts';
import { buildCaptionCues } from '@/src/lib/scene-planner.ts';
import { db } from '@/src/db/index.ts';
import { assets, scenes, providerUsage } from '@/src/db/schema.ts';
import { eq } from 'drizzle-orm';

function decodeDataUriAudio(dataUri: string): { buffer: Buffer; mimeType: string; ext: string } | null {
  const match = /^data:(audio\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/=]+)$/i.exec(dataUri.trim());
  if (!match) return null;
  const mimeType = match[1].toLowerCase();
  const ext = mimeType.includes('mpeg') || mimeType.includes('mp3') ? 'mp3' : 'wav';
  return { buffer: Buffer.from(match[2], 'base64'), mimeType, ext };
}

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

    const parsedBody = await readJsonRequestBodyWithLimit(req, 524288);
    if (!parsedBody.ok) {
      return NextResponse.json({ error: parsedBody.error }, { status: parsedBody.status });
    }
    const body = parsedBody.body;
    const rawText = String(body.text || '').trim();
    const voiceName = String(body.voiceName || 'Kore');
    const stylePrompt = String(body.stylePrompt || 'Clear, authoritative documentary narrator');
    const sceneId = body.sceneId ? Number(body.sceneId) : null;
    const projectId = body.projectId ? Number(body.projectId) : null;

    if (!rawText) {
      return NextResponse.json(
        { error: 'Narration script text is required to synthesize voiceover.' },
        { status: 400 }
      );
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

    const text = sanitizeNarrationForTts(rawText);
    const sentenceCheck = validateCompleteNarrationSentence(text);

    if (!text || sentenceCheck.wordCount === 0) {
      return NextResponse.json(
        {
          error:
            'Narration script text must contain spoken dialogue (music/SFX stage directions alone were stripped).',
        },
        { status: 400 }
      );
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
      const requestedDurationSec = Number(body.durationSec) || 5;
      const result = await generateVoiceoverNarration({
        text,
        voiceName,
        stylePrompt,
        durationSec: requestedDurationSec,
      });

      // A harmonic placeholder is playable audio, but it is not spoken narration.
      // Never attach it to a scene or report it as a successful voice generation.
      if (result.isSyntheticFallback) {
        await refundCreditsOnFailure({
          userUid: decoded.uid,
          creditsToRefund: ledger.creditsDeducted,
          operationType: 'generate_voice',
          projectId: verifiedProjectId,
          reason: 'No speech synthesis provider returned spoken audio; synthetic tone fallback was rejected.',
        });
        return NextResponse.json(
          {
            error: 'No speech synthesis provider succeeded. No placeholder audio was saved and your credits were refunded.',
            providerUsed: result.providerUsed,
            modelUsed: result.modelUsed,
            isSyntheticFallback: true,
            creditsRefunded: ledger.creditsDeducted,
          },
          { status: 503 }
        );
      }

      const measuredDurationSec = await measureAudioDataUriDurationSec(
        result.audioDataUrl,
        result.estimatedSpokenDurationSec || requestedDurationSec
      );
      const sceneDurationWithBreathing = Number((measuredDurationSec + 0.35).toFixed(3));
      const roundedSceneDurationSec = Math.max(2, Math.round(sceneDurationWithBreathing));

      const decodedAudio = decodeDataUriAudio(result.audioDataUrl);
      const mimeType = decodedAudio?.mimeType || 'audio/mpeg';
      const ext = decodedAudio?.ext || 'mp3';
      const safeVoiceSlug = voiceName.toLowerCase().replace(/[^a-z0-9_-]/g, '') || 'voice';
      const objectKey = `vault/${decoded.uid}/audio/voice_${safeVoiceSlug}_${Date.now()}.${ext}`;

      let mediaUrl = result.audioDataUrl;
      let storageProvider: string = 'cloudflare_r2';
      let sizeBytes = decodedAudio?.buffer.byteLength || 0;

      // Upload real MP3/WAV buffer directly to Cloudflare R2 + run live Deepgram Nova-2 word alignment in parallel
      const [uploadedR2, alignment] = await Promise.all([
        decodedAudio && decodedAudio.buffer.byteLength > 0
          ? uploadMediaBufferToR2({
              objectKey,
              body: decodedAudio.buffer,
              contentType: mimeType,
            })
          : Promise.resolve(null),
        decodedAudio && decodedAudio.buffer.byteLength > 256
          ? alignAudioWithDeepgramNova2({
              audioBuffer: decodedAudio.buffer,
              contentType: mimeType,
              fallbackText: result.sanitizedText || text,
              fallbackDurationSec: measuredDurationSec,
            })
          : Promise.resolve(null),
      ]);

      if (uploadedR2) {
        mediaUrl = uploadedR2.signedUrl;
        storageProvider = uploadedR2.storageProvider;
      }

      const [savedAsset] = await db
        .insert(assets)
        .values({
          userUid: decoded.uid,
          projectId: verifiedProjectId,
          sceneId,
          title: `Voiceover (${voiceName}): "${text.slice(0, 36)}..."`,
          assetType: 'audio',
          storageProvider,
          objectKey,
          mediaUrl,
          mimeType,
          aspectRatio: '16:9',
          durationSec: roundedSceneDurationSec,
          sizeBytes,
          promptUsed: result.sanitizedText || text,
          providerName: result.providerUsed,
        })
        .returning();

      if (sceneId) {
        await db
          .update(scenes)
          .set({
            narrationText: result.sanitizedText || text,
            audioClipUrl: mediaUrl,
            voiceName,
            durationSec: roundedSceneDurationSec,
            trimStartSec: 0,
            trimEndSec: sceneDurationWithBreathing,
            captionCuesJson: alignment?.cues?.length
              ? alignment.cues
              : buildCaptionCues(text, sceneDurationWithBreathing),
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
        costUsd: result.providerUsed === 'deepgram_tts' ? 0.008 : 0.015,
        latencyMs: result.latencyMs,
        success: true,
      });

      if (alignment && alignment.providerUsed === 'deepgram') {
        await db.insert(providerUsage).values({
          userUid: decoded.uid,
          providerName: 'deepgram',
          taskType: 'transcription',
          modelName: alignment.modelUsed,
          unitsConsumed: alignment.wordCount,
          costUsd: 0.002,
          latencyMs: alignment.latencyMs,
          success: true,
        });
      }

      return NextResponse.json({
        asset: savedAsset,
        audioDataUrl: mediaUrl,
        sanitizedText: result.sanitizedText || text,
        measuredDurationSec,
        sceneDurationSec: sceneDurationWithBreathing,
        providerUsed: result.providerUsed,
        modelUsed: result.modelUsed,
        storageProvider,
        alignmentProvider: alignment?.providerUsed || null,
        captionCues: alignment?.cues || [],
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
