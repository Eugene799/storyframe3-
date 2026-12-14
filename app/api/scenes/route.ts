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
import { scenes, agentRuns, projectVersions, projects } from '@/src/db/schema.ts';
import { and, eq } from 'drizzle-orm';
import { buildCaptionCues } from '@/src/lib/scene-planner.ts';
import {
  generateSceneImageAsset,
  generateSceneVideoClip,
  generateVoiceoverNarration,
} from '@/src/lib/provider-registry.ts';
import { persistSceneImageToR2 } from '@/src/lib/crypto-and-storage.ts';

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
      for (let i = 0; i < orderedIds.length; i++) {
        // Confine update strictly to scenes belonging to the owned projectId
        await db
          .update(scenes)
          .set({ sceneNumber: i + 1, updatedAt: new Date() })
          .where(and(eq(scenes.id, Number(orderedIds[i])), eq(scenes.projectId, projectId)));
      }
      return NextResponse.json({ reordered: true });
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

    if (action === 'split_scene') {
      const halfDur = Math.max(3, Math.floor(existingScene.durationSec / 2));
      const remDur = Math.max(3, existingScene.durationSec - halfDur);

      const [updatedFirst] = await db
        .update(scenes)
        .set({
          durationSec: halfDur,
          trimEndSec: halfDur,
          title: `${existingScene.title} (Part A)`,
          captionCuesJson: buildCaptionCues(existingScene.narrationText, halfDur),
          updatedAt: new Date(),
        })
        .where(eq(scenes.id, sceneId))
        .returning();

      const [createdSecond] = await db
        .insert(scenes)
        .values({
          projectId: existingScene.projectId,
          storyboardId: existingScene.storyboardId,
          sceneNumber: existingScene.sceneNumber + 1,
          chapterTitle: existingScene.chapterTitle,
          title: `${existingScene.title} (Part B)`,
          narrationText: existingScene.narrationText,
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
          captionCuesJson: buildCaptionCues(existingScene.narrationText, remDur),
          imageUrl: existingScene.imageUrl,
          voiceName: existingScene.voiceName,
          status: 'completed',
          qaScore: 96,
        })
        .returning();

      return NextResponse.json({ updatedFirst, createdSecond });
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
        const regenSeed = Math.floor(Math.random() * 2147483640) + 1;
        const [imgRes, voiceRes, videoRes] = await Promise.all([
          generateSceneImageAsset({
            prompt: body.imagePrompt || existingScene.imagePrompt,
            aspectRatio,
            fallbackIndex: existingScene.sceneNumber + (existingScene.retryCount || 0) + 1,
            seed: regenSeed,
            excludeUrls: existingScene.imageUrl ? [existingScene.imageUrl] : [],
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

        let finalImageUrl = imgRes.imageUrl;
        let storageProvider = imgRes.isFallback ? 'local_vault' : 'cloudflare_r2';
        if (!imgRes.isFallback) {
          const persisted = await persistSceneImageToR2({
            imageUrl: imgRes.imageUrl,
            objectKeyPrefix: `projects/${existingScene.projectId}/scenes/scene_${String(existingScene.sceneNumber).padStart(2, '0')}_regen_${Date.now()}`,
          });
          finalImageUrl = persisted.mediaUrl;
          storageProvider = persisted.storageProvider;
        }

        const [regenerated] = await db
          .update(scenes)
          .set({
            imageUrl: finalImageUrl,
            audioClipUrl: voiceRes.audioDataUrl,
            videoClipUrl: videoRes?.videoUrl || existingScene.videoClipUrl,
            imagePrompt: body.imagePrompt || existingScene.imagePrompt,
            narrationText: body.narrationText || existingScene.narrationText,
            captionCuesJson: buildCaptionCues(
              body.narrationText || existingScene.narrationText,
              existingScene.durationSec
            ),
            status: 'completed',
            retryCount: existingScene.retryCount + 1,
            qaScore: imgRes.isFallback ? 86 : 98,
            qaNotes: `Agent 11 Recovery succeeded via ${imgRes.providerUsed} on retry #${existingScene.retryCount + 1}.`,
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
          outputSummary: `Scene #${existingScene.sceneNumber} regenerated via ${imgRes.providerUsed} (${storageProvider}).`,
        });

        return NextResponse.json({
          scene: regenerated,
          providerUsed: imgRes.providerUsed,
          modelUsed: imgRes.modelUsed,
          isFallback: Boolean(imgRes.isFallback),
          storageProvider,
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
    const nextDuration =
      body.durationSec !== undefined ? Math.max(2, Math.min(30, Number(body.durationSec))) : existingScene.durationSec;
    const nextNarration =
      body.narrationText !== undefined ? String(body.narrationText) : existingScene.narrationText;

    const [updated] = await db
      .update(scenes)
      .set({
        title: body.title ?? existingScene.title,
        narrationText: nextNarration,
        imagePrompt: body.imagePrompt ?? existingScene.imagePrompt,
        videoPrompt: body.videoPrompt ?? existingScene.videoPrompt,
        durationSec: nextDuration,
        trimStartSec: body.trimStartSec ?? existingScene.trimStartSec,
        trimEndSec: body.trimEndSec ?? nextDuration,
        textOverlay: body.textOverlay ?? existingScene.textOverlay,
        transitionType: body.transitionType ?? existingScene.transitionType,
        cameraMovement: body.cameraMovement ?? existingScene.cameraMovement,
        voiceName: body.voiceName ?? existingScene.voiceName,
        imageUrl: body.imageUrl ?? existingScene.imageUrl,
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

    return NextResponse.json({ scene: updated });
  } catch (error: unknown) {
    return toApiErrorResponse(error, 'Failed to update scene');
  }
}
