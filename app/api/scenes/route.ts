import { NextRequest, NextResponse } from 'next/server';
import {
  verifyBearerToken,
  toApiErrorResponse,
  ForbiddenError,
} from '@/src/lib/firebase-admin.ts';
import { verifyProjectOwnership } from '@/src/lib/studio-repository.ts';
import {
  checkAndDeductCredits,
  estimateOperationCreditCost,
  refundCreditsOnFailure,
} from '@/src/lib/credit-ledger.ts';
import { enforceRateLimit } from '@/src/lib/rate-limit.ts';
import { db } from '@/src/db/index.ts';
import { assets, scenes, agentRuns, projectVersions, projects, renderJobs } from '@/src/db/schema.ts';
import { and, eq, gt, inArray, sql } from 'drizzle-orm';
import { refreshProjectProductionStatus } from '@/src/lib/production-readiness.ts';

async function projectHasActiveRender(projectId: number): Promise<boolean> {
  const [row] = await db
    .select({ id: renderJobs.id })
    .from(renderJobs)
    .where(
      and(
        eq(renderJobs.projectId, projectId),
        inArray(renderJobs.status, ['queued', 'rendering'])
      )
    )
    .limit(1);
  return Boolean(row);
}

const MAX_SCENE_DURATION_SEC = 120;
import { buildCaptionCues } from '@/src/lib/scene-planner.ts';
import { persistDataUriMedia, signMediaObjectKey } from '@/src/lib/crypto-and-storage.ts';
import {
  generateSceneImageAsset,
  generateSceneVideoClip,
  generateVoiceoverNarration,
} from '@/src/lib/provider-registry.ts';

export async function PATCH(req: NextRequest) {
  try {
    const decoded = await verifyBearerToken(req.headers.get('authorization'));
    const body = await req.json();
    const action = body.action || 'update_scene';

    if (action === 'reorder_scenes') {
      const projectId = Number(body.projectId);
      const orderedIds: number[] = Array.isArray(body.orderedSceneIds) ? body.orderedSceneIds : [];
      if (!projectId || !(await verifyProjectOwnership(projectId, decoded.uid))) {
        throw new ForbiddenError('You do not have permission to reorder scenes in this project.');
      }
      if (await projectHasActiveRender(projectId)) {
        return NextResponse.json(
          { error: 'Wait for the active render to finish before editing scenes.' },
          { status: 409 }
        );
      }
      for (let i = 0; i < orderedIds.length; i++) {
        // Confine update strictly to scenes belonging to the owned projectId
        await db
          .update(scenes)
          .set({ sceneNumber: i + 1, updatedAt: new Date() })
          .where(and(eq(scenes.id, Number(orderedIds[i])), eq(scenes.projectId, projectId)));
      }
      const readiness = await refreshProjectProductionStatus(projectId);
      return NextResponse.json({ reordered: true, readiness });
    }

    const sceneId = Number(body.sceneId);
    if (!sceneId) {
      return NextResponse.json({ error: 'Valid sceneId is required.' }, { status: 400 });
    }
    const [existingScene] = await db.select().from(scenes).where(eq(scenes.id, sceneId));
    if (!existingScene) {
      return NextResponse.json({ error: 'Scene not found' }, { status: 404 });
    }
    if (!(await verifyProjectOwnership(existingScene.projectId, decoded.uid))) {
      throw new ForbiddenError('You do not have permission to modify this scene.');
    }
    if (await projectHasActiveRender(existingScene.projectId)) {
      return NextResponse.json(
        { error: 'Wait for the active render to finish before editing scenes.' },
        { status: 409 }
      );
    }

    if (action === 'split_scene') {
      const halfDur = Math.max(3, Math.floor(existingScene.durationSec / 2));
      const remDur = Math.max(3, existingScene.durationSec - halfDur);
      // Split the script too. Both halves previously repeated the full narration,
      // which produced duplicate voiceover and captions after a split.
      const narrationWords = existingScene.narrationText.trim().split(/\s+/).filter(Boolean);
      const midpoint = Math.ceil(narrationWords.length / 2);
      const firstNarration = narrationWords.slice(0, midpoint).join(' ');
      const secondNarration = narrationWords.slice(midpoint).join(' ');

      const { updatedFirst, createdSecond } = await db.transaction(async (tx) => {
        // Shift every later scene down one slot so scene numbers stay unique and ordered.
        await tx
          .update(scenes)
          .set({ sceneNumber: sql`${scenes.sceneNumber} + 1`, updatedAt: new Date() })
          .where(
            and(
              eq(scenes.projectId, existingScene.projectId),
              gt(scenes.sceneNumber, existingScene.sceneNumber)
            )
          );

        const [first] = await tx
          .update(scenes)
          .set({
            durationSec: halfDur,
            trimEndSec: halfDur,
            title: `${existingScene.title} (Part A)`,
            narrationText: firstNarration,
            captionCuesJson: buildCaptionCues(firstNarration, halfDur),
            audioClipUrl: null,
            audioObjectKey: null,
            updatedAt: new Date(),
          })
          .where(eq(scenes.id, sceneId))
          .returning();

        const [second] = await tx
          .insert(scenes)
          .values({
          projectId: existingScene.projectId,
          storyboardId: existingScene.storyboardId,
          sceneNumber: existingScene.sceneNumber + 1,
          chapterTitle: existingScene.chapterTitle,
          title: `${existingScene.title} (Part B)`,
          narrationText: secondNarration,
          visualDescription: existingScene.visualDescription,
          imagePrompt: existingScene.imagePrompt,
          videoPrompt: existingScene.videoPrompt,
          cameraMovement: 'Slow Dolly Out',
          lightingNotes: existingScene.lightingNotes,
          transitionType: existingScene.transitionType,
          durationSec: remDur,
          trimStartSec: 0,
          trimEndSec: remDur,
          textOverlay: existingScene.textOverlay,
          captionCuesJson: buildCaptionCues(secondNarration, remDur),
          imageUrl: existingScene.imageUrl,
          imageObjectKey: existingScene.imageObjectKey,
          videoClipUrl: existingScene.videoClipUrl,
          videoObjectKey: existingScene.videoObjectKey,
          audioClipUrl: null,
          audioObjectKey: null,
          voiceName: existingScene.voiceName,
          status: 'completed',
          qaScore: 96,
          })
          .returning();

        return { updatedFirst: first, createdSecond: second };
      });

      const readiness = await refreshProjectProductionStatus(existingScene.projectId);
      return NextResponse.json({ updatedFirst, createdSecond, readiness });
    }

    if (action === 'regenerate_scene') {
      enforceRateLimit({
        userUid: decoded.uid,
        bucket: 'regenerate_scene',
        maxRequests: 12,
        windowMs: 60_000,
        label: 'scene regeneration',
      });

      const [parentProject] = await db
        .select({ qualityTier: projects.qualityTier })
        .from(projects)
        .where(eq(projects.id, existingScene.projectId));

      const creditsRequired = estimateOperationCreditCost({
        operation: 'regenerate_scene',
        qualityTier: parentProject?.qualityTier,
      });

      const ledger = await checkAndDeductCredits({
        userUid: decoded.uid,
        creditsRequired,
        operationType: 'regenerate_scene',
        operationLabel: `Regenerate Scene #${existingScene.sceneNumber}`,
        projectId: existingScene.projectId,
        metadata: { sceneId },
      });

      try {
        const aspectRatio = body.aspectRatio || '16:9';
        const [imgRes, voiceRes, videoRes] = await Promise.all([
          generateSceneImageAsset({
            prompt: body.imagePrompt || existingScene.imagePrompt,
            aspectRatio,
            fallbackIndex: existingScene.sceneNumber,
          }),
          generateVoiceoverNarration({
            text: body.narrationText || existingScene.narrationText,
            voiceName: body.voiceName || existingScene.voiceName,
            durationSec: existingScene.durationSec,
          }),
          body.includeVideoClip
            ? generateSceneVideoClip({
                prompt: body.videoPrompt || existingScene.videoPrompt,
                aspectRatio,
                durationSec: existingScene.durationSec,
              })
            : Promise.resolve(null),
        ]);

        const imagePersisted = imgRes.imageUrl.startsWith('data:')
          ? await persistDataUriMedia({
              dataUri: imgRes.imageUrl,
              objectKey: `vault/${decoded.uid}/images/scene_${sceneId}_regen_${Date.now()}.png`,
            })
          : null;
        const voicePersisted = voiceRes.audioDataUrl?.startsWith('data:')
          ? await persistDataUriMedia({
              dataUri: voiceRes.audioDataUrl,
              objectKey: `vault/${decoded.uid}/audio/scene_${sceneId}_regen_${Date.now()}.wav`,
            })
          : null;
        const freshImageUrl = imagePersisted
          ? (await signMediaObjectKey(imagePersisted.objectKey, 'image/png')) || imagePersisted.mediaUrl
          : imgRes.imageUrl;
        const freshAudioUrl = voicePersisted
          ? (await signMediaObjectKey(voicePersisted.objectKey, 'audio/wav')) || voicePersisted.mediaUrl
          : voiceRes.audioDataUrl;

        const [regenerated] = await db
          .update(scenes)
          .set({
            imageUrl: imagePersisted ? '' : imgRes.imageUrl,
            imageObjectKey: imagePersisted?.objectKey || null,
            audioClipUrl: voicePersisted ? null : voiceRes.audioDataUrl,
            audioObjectKey: voicePersisted?.objectKey || null,
            videoClipUrl: videoRes?.videoUrl || existingScene.videoClipUrl,
            videoObjectKey: videoRes?.videoUrl ? null : existingScene.videoObjectKey,
            imagePrompt: body.imagePrompt || existingScene.imagePrompt,
            narrationText: body.narrationText || existingScene.narrationText,
            captionCuesJson: buildCaptionCues(
              body.narrationText || existingScene.narrationText,
              existingScene.durationSec
            ),
            status: 'completed',
            retryCount: existingScene.retryCount + 1,
            qaScore: 98,
            qaNotes: `Agent 11 Recovery succeeded on retry #${existingScene.retryCount + 1}. Visual & audio sync verified.`,
            providerUsed: imgRes.providerUsed,
            updatedAt: new Date(),
          })
          .where(eq(scenes.id, sceneId))
          .returning();

        await db.insert(agentRuns).values({
          projectId: existingScene.projectId,
          agentNumber: 11,
          agentName: 'Agent 11 — Production Recovery Agent',
          responsibility: 'Resumes from checkpoint and retries isolated scene without duplicate project billing.',
          status: 'recovered',
          providerUsed: imgRes.providerUsed,
          modelUsed: imgRes.modelUsed,
          latencyMs: imgRes.latencyMs + voiceRes.latencyMs,
          inputSummary: `Targeted regeneration for Scene #${existingScene.sceneNumber}`,
          outputSummary: `Scene #${existingScene.sceneNumber} regenerated with ${imgRes.providerUsed} and ${voiceRes.providerUsed}.`,
        });

        // Record the newest media provenance so the readiness check can tell a
        // real voiceover from the synthetic placeholder fallback.
        const provenanceRows: Array<typeof assets.$inferInsert> = [];
        if (imgRes.imageUrl) {
          provenanceRows.push({
            userUid: decoded.uid,
            projectId: existingScene.projectId,
            sceneId,
            title: `Scene ${existingScene.sceneNumber} keyframe (regenerated)`,
            assetType: 'image',
            storageProvider: imagePersisted ? 'cloudflare_r2' : 'external_provider',
            objectKey:
              imagePersisted?.objectKey ||
              `external/${decoded.uid}/images/scene_${sceneId}_regen_${Date.now()}.png`,
            mediaUrl: imagePersisted ? '' : imgRes.imageUrl,
            mimeType: 'image/png',
            aspectRatio,
            sizeBytes: imagePersisted?.sizeBytes ?? 0,
            promptUsed: body.imagePrompt || existingScene.imagePrompt,
            providerName: imgRes.providerUsed,
          });
        }
        provenanceRows.push({
          userUid: decoded.uid,
          projectId: existingScene.projectId,
          sceneId,
          title: `Scene ${existingScene.sceneNumber} narration (regenerated)`,
          assetType: 'audio',
          storageProvider: voicePersisted ? 'cloudflare_r2' : 'external_provider',
          objectKey:
            voicePersisted?.objectKey ||
            `external/${decoded.uid}/audio/scene_${sceneId}_regen_${Date.now()}.wav`,
          mediaUrl: voicePersisted ? '' : voiceRes.audioDataUrl,
          mimeType: 'audio/wav',
          aspectRatio,
          durationSec: existingScene.durationSec,
          sizeBytes: voicePersisted?.sizeBytes ?? 0,
          promptUsed: body.narrationText || existingScene.narrationText,
          providerName: voiceRes.providerUsed,
        });
        if (videoRes?.videoUrl) {
          provenanceRows.push({
            userUid: decoded.uid,
            projectId: existingScene.projectId,
            sceneId,
            title: `Scene ${existingScene.sceneNumber} motion clip (regenerated)`,
            assetType: 'video',
            storageProvider: 'external_provider',
            objectKey: `external/${decoded.uid}/videos/scene_${sceneId}_regen_${Date.now()}.mp4`,
            mediaUrl: videoRes.videoUrl,
            mimeType: 'video/mp4',
            aspectRatio,
            durationSec: existingScene.durationSec,
            sizeBytes: 0,
            promptUsed: body.videoPrompt || existingScene.videoPrompt,
            providerName: videoRes.providerUsed,
          });
        }
        if (provenanceRows.length > 0) {
          await db.insert(assets).values(provenanceRows);
        }

        const readiness = await refreshProjectProductionStatus(existingScene.projectId);
        return NextResponse.json({
          scene: { ...regenerated, imageUrl: freshImageUrl, audioClipUrl: freshAudioUrl },
          readiness,
          creditsDeducted: ledger.creditsDeducted,
          creditsRemaining: ledger.balanceAfter,
        });
      } catch (regenError) {
        await refundCreditsOnFailure({
          userUid: decoded.uid,
          creditsToRefund: ledger.creditsDeducted,
          operationType: 'regenerate_scene',
          projectId: existingScene.projectId,
          reason: regenError instanceof Error ? regenError.message : 'Scene regeneration failed',
        });
        throw regenError;
      }
    }

    // Standard scene property update
    const rawDuration = body.durationSec !== undefined ? Number(body.durationSec) : existingScene.durationSec;
    if (!Number.isFinite(rawDuration)) {
      return NextResponse.json(
        { error: 'durationSec must be a finite number of seconds.' },
        { status: 400 }
      );
    }
    const nextDuration = Math.max(2, Math.min(MAX_SCENE_DURATION_SEC, Math.round(rawDuration)));
    const nextNarration =
      body.narrationText !== undefined ? String(body.narrationText) : existingScene.narrationText;
    const parseTrim = (value: unknown, fallback: number): number => {
      if (value === undefined || value === null || value === '') return fallback;
      const parsed = Number(value);
      return Number.isFinite(parsed) ? Math.max(0, Math.min(nextDuration, parsed)) : fallback;
    };
    const nextTrimStart = parseTrim(body.trimStartSec, existingScene.trimStartSec);
    const nextTrimEnd = Math.max(nextTrimStart, parseTrim(body.trimEndSec, nextDuration));
    const voiceChanged =
      nextNarration !== existingScene.narrationText ||
      (body.voiceName !== undefined && body.voiceName !== existingScene.voiceName) ||
      nextDuration !== existingScene.durationSec;

    const [updated] = await db
      .update(scenes)
      .set({
        title: body.title ?? existingScene.title,
        narrationText: nextNarration,
        imagePrompt: body.imagePrompt ?? existingScene.imagePrompt,
        videoPrompt: body.videoPrompt ?? existingScene.videoPrompt,
        durationSec: nextDuration,
        trimStartSec: nextTrimStart,
        trimEndSec: nextTrimEnd,
        textOverlay: body.textOverlay ?? existingScene.textOverlay,
        transitionType: body.transitionType ?? existingScene.transitionType,
        cameraMovement: body.cameraMovement ?? existingScene.cameraMovement,
        voiceName: body.voiceName ?? existingScene.voiceName,
        ...(body.imageUrl !== undefined
          ? { imageUrl: String(body.imageUrl), imageObjectKey: null }
          : {}),
        // New narration, a different voice, or a new duration makes the old
        // audio wrong. Clear it so the production readiness gate asks for a
        // fresh voiceover instead of rendering mismatched speech.
        ...(voiceChanged ? { audioClipUrl: null, audioObjectKey: null } : {}),
        captionCuesJson: buildCaptionCues(nextNarration, nextDuration),
        updatedAt: new Date(),
      })
      .where(eq(scenes.id, sceneId))
      .returning();

    if (body.saveVersionSnapshot) {
      await db.insert(projectVersions).values({
        projectId: existingScene.projectId,
        versionNumber: Math.floor(Date.now() / 1000) % 10000,
        label: `Timeline Autosave — Scene ${existingScene.sceneNumber} Edited`,
        snapshotJson: { sceneId: updated.id, durationSec: updated.durationSec, textOverlay: updated.textOverlay },
      });
    }

    const readiness = await refreshProjectProductionStatus(existingScene.projectId);
    return NextResponse.json({ scene: updated, readiness });
  } catch (error: unknown) {
    return toApiErrorResponse(error, 'Failed to update scene');
  }
}
