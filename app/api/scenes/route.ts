import { NextRequest, NextResponse } from 'next/server';
import {
  verifyBearerToken,
  toApiErrorResponse,
  ForbiddenError,
} from '@/src/lib/firebase-admin.ts';
import { getProjectScenePage, verifyProjectOwnership } from '@/src/lib/studio-repository.ts';
import {
  checkAndDeductCredits,
  estimateOperationCreditCost,
  refundCreditsOnFailure,
} from '@/src/lib/credit-ledger.ts';
import { enforceRateLimit } from '@/src/lib/rate-limit.ts';
import { db } from '@/src/db/index.ts';
import { scenes, agentRuns, projects, assets } from '@/src/db/schema.ts';
import { createProjectVersionSnapshot } from '@/src/lib/project-versions.ts';
import { and, asc, eq, sql } from 'drizzle-orm';
import { buildCaptionCues } from '@/src/lib/scene-planner.ts';
import {
  classifyPromptGenreAndMediaStrategy,
  sanitizeNarrationForTts,
  type GlobalStyleBible,
  type StoryBible,
} from '@/src/lib/script-sanitizer-and-bible.ts';
import {
  generateSceneImageAsset,
  generateSceneVideoClip,
  generateVoiceoverNarration,
} from '@/src/lib/provider-registry.ts';
import { persistSceneImageToR2   readJsonRequestBodyWithLimit,
} from '@/src/lib/crypto-and-storage.ts';
import { measureAudioDataUriDurationSec } from '@/src/lib/visual-qa-gate.ts';
import { normalizeSceneAudioControl } from '@/src/lib/production-presets.ts';

export async function GET(req: NextRequest) {
  try {
    const decoded = await verifyBearerToken(req.headers.get('authorization'));
    const projectValue = req.nextUrl.searchParams.get('projectId') || '';
    const cursorValue = req.nextUrl.searchParams.get('afterId') ?? '0';
    const projectId = Number(projectValue);
    const afterId = Number(cursorValue);
    if (!/^[1-9]\d*$/.test(projectValue) || !Number.isSafeInteger(projectId) || projectId > 2147483647 ||
        !/^(0|[1-9]\d*)$/.test(cursorValue) || !Number.isSafeInteger(afterId) || afterId > 2147483647) {
      return NextResponse.json({ error: 'Valid projectId and afterId are required.' }, { status: 400 });
    }
    if (!(await verifyProjectOwnership(projectId, decoded.uid))) {
      throw new ForbiddenError('You do not have permission to view scenes in this project.');
    }
    return NextResponse.json(await getProjectScenePage(decoded.uid, projectId, afterId), {
      headers: { 'Cache-Control': 'private, no-store' },
    });
  } catch (error: unknown) {
    return toApiErrorResponse(error, 'Failed to load project scenes.');
  }
}

export async function PATCH(req: NextRequest) {
  try {
    const decoded = await verifyBearerToken(req.headers.get('authorization'));
    const parsedBody = await readJsonRequestBodyWithLimit(req, 5242880);
    if (!parsedBody.ok) {
      return NextResponse.json({ error: parsedBody.error }, { status: parsedBody.status });
    }
    const body = parsedBody.body;
    const action = body.action || 'update_scene';

    if (action === 'reorder_scenes') {
      const projectId = Number(body.projectId);
      const orderedIds: unknown[] = Array.isArray(body.orderedSceneIds) ? body.orderedSceneIds : [];
      if (!projectId || !(await verifyProjectOwnership(projectId, decoded.uid))) {
        throw new ForbiddenError('You do not have permission to reorder scenes in this project.');
      }
      if (orderedIds.some((id) => !Number.isSafeInteger(id) || Number(id) <= 0) ||
          new Set(orderedIds).size !== orderedIds.length) {
        return NextResponse.json({ error: 'Scene order must contain unique scene IDs.' }, { status: 400 });
      }
      const reordered = await db.transaction(async (tx) => {
        const current = await tx.select({ id: scenes.id }).from(scenes)
          .where(eq(scenes.projectId, projectId)).for('update');
        const ids = new Set(orderedIds);
        if (current.length !== orderedIds.length || current.some((scene) => !ids.has(scene.id))) {
          return false;
        }
        if (orderedIds.length === 0) return true;
        await tx
          .update(scenes)
          .set({ sceneNumber: sql<number>`array_position(${sql.param(orderedIds)}::integer[], ${scenes.id})`, updatedAt: new Date() })
          .where(eq(scenes.projectId, projectId));
        return true;
      });
      if (!reordered) {
        return NextResponse.json({ error: 'The scene list changed. Refresh the project before reordering.' }, { status: 409 });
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

    const [parentProject] = await db
      .select({
        qualityTier: projects.qualityTier,
        title: projects.title,
        description: projects.description,
        visualStyle: projects.visualStyle,
        aspectRatio: projects.aspectRatio,
        creativeBriefJson: projects.creativeBriefJson,
      })
      .from(projects)
      .where(eq(projects.id, existingScene.projectId))
      .limit(1);
    const [firstProjectImage] = await db
      .select({ providerName: assets.providerName })
      .from(assets)
      .where(and(eq(assets.projectId, existingScene.projectId), eq(assets.assetType, 'image')))
      .orderBy(asc(assets.createdAt))
      .limit(1);
    const classifiedMediaStrategy = classifyPromptGenreAndMediaStrategy({
      prompt: parentProject?.description || existingScene.imagePrompt || '',
      title: parentProject?.title || existingScene.title,
      visualStyle: parentProject?.visualStyle,
    }).media_strategy;
    const savedBrief = parentProject?.creativeBriefJson as Record<string, unknown> | null;
    const savedStoryBible = savedBrief?.storyBible as StoryBible | undefined;
    const projectMediaStrategy = savedStoryBible?.media_strategy === 'ai_only' || savedStoryBible?.media_strategy === 'stock_only' || savedStoryBible?.media_strategy === 'stock_plus_ai'
      ? savedStoryBible.media_strategy
      : classifiedMediaStrategy;
    const savedGlobalStyle = savedBrief?.globalStyle as GlobalStyleBible | undefined;
    const isSavedEnvironmentShot = /no people|no human figures|unoccupied (?:landscape|architecture|environment)/i.test(
      existingScene.imagePrompt || existingScene.visualDescription || ''
    );
    const lockedImageProvider =
      projectMediaStrategy === 'stock_only'
        ? 'studio_vault'
        : firstProjectImage?.providerName === 'leonardo_ai'
          ? 'leonardo_ai'
          : firstProjectImage?.providerName === 'cloudflare_workers_ai'
            ? 'cloudflare_workers_ai'
            : undefined;

    if (action === 'split_scene') {
      const halfDur = Math.max(3, Math.floor(existingScene.durationSec / 2));
      const remDur = Math.max(3, existingScene.durationSec - halfDur);

      const [updatedFirst] = await db
        .update(scenes)
        .set({
          durationSec: halfDur,
          trimEndSec: halfDur,
          title: `${existingScene.title} (Part A)`,
          captionCuesJson: buildCaptionCues(sanitizeNarrationForTts(existingScene.narrationText), halfDur),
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
          captionCuesJson: buildCaptionCues(sanitizeNarrationForTts(existingScene.narrationText), remDur),
          imageUrl: existingScene.imageUrl,
          voiceName: existingScene.voiceName,
          status: 'completed',
          qaScore: 96,
        })
        .returning();

      return NextResponse.json({ updatedFirst, createdSecond });
    }

    if (action === 'generate_variants') {
      enforceRateLimit({
        userUid: decoded.uid,
        bucket: 'scene_variants',
        maxRequests: 10,
        windowMs: 60_000,
        label: 'scene visual variant picker',
      });

      const [parentProject] = await db
        .select({ aspectRatio: projects.aspectRatio })
        .from(projects)
        .where(eq(projects.id, existingScene.projectId))
        .limit(1);

      const aspectRatio = String(body.aspectRatio || parentProject?.aspectRatio || '9:16');
      const basePrompt = String(body.imagePrompt || existingScene.imagePrompt || existingScene.visualDescription).trim();
      const variantAngles = [
        'cinematic primary framing, balanced depth of field',
        'dramatic low-angle cinematic framing, heightened atmosphere',
        'intimate medium-wide framing with crisp rim lighting',
      ];
      const baseSeed = Math.floor(Math.random() * 2000000000) + 101;
      const excludeList = existingScene.imageUrl ? [existingScene.imageUrl] : [];

      const generated = await Promise.all(
        variantAngles.map(async (angleHint, idx) => {
          const seed = baseSeed + idx * 7919;
          const imgRes = await generateSceneImageAsset({
            prompt: `${basePrompt}, ${angleHint}`,
            aspectRatio,
            mediaStrategy: projectMediaStrategy,
            preferredImageProvider: lockedImageProvider,
            storyBible: savedStoryBible,
            globalStyle: savedGlobalStyle,
            shotType: isSavedEnvironmentShot ? 'establishing' : undefined,
            entitiesInShot: isSavedEnvironmentShot ? [] : undefined,
            forceAiGeneration: projectMediaStrategy === 'ai_only',
            fallbackIndex: existingScene.sceneNumber + idx + 1,
            seed,
            excludeUrls: excludeList,
          });
          let mediaUrl = imgRes.imageUrl;
          if (!imgRes.isFallback) {
            try {
              const persisted = await persistSceneImageToR2({
                imageUrl: imgRes.imageUrl,
                objectKeyPrefix: `projects/${existingScene.projectId}/scenes/scene_${String(existingScene.sceneNumber).padStart(2, '0')}_var${idx + 1}_${Date.now()}`,
              });
              mediaUrl = persisted.mediaUrl;
            } catch {
              // keep generated URL
            }
          }
          return {
            id: `var_${idx + 1}_${seed}`,
            label: idx === 0 ? 'Variant A · Balanced' : idx === 1 ? 'Variant B · Dramatic' : 'Variant C · Rim Lit',
            imageUrl: mediaUrl,
            providerUsed: imgRes.providerUsed,
            isFallback: Boolean(imgRes.isFallback),
            seed,
          };
        })
      );

      return NextResponse.json({
        sceneId: existingScene.id,
        sceneNumber: existingScene.sceneNumber,
        variants: generated,
      });
    }

    if (action === 'regenerate_scene') {
      enforceRateLimit({
        userUid: decoded.uid,
        bucket: 'regenerate_scene',
        maxRequests: 12,
        windowMs: 60_000,
        label: 'scene regeneration',
      });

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
        const regenerateMode: 'image_only' | 'voice_only' | 'both' =
          body.regenerateMode === 'image_only' || body.regenerateMode === 'voice_only'
            ? body.regenerateMode
            : 'both';

        const shouldRegenVoice = regenerateMode === 'both' || regenerateMode === 'voice_only';
        const shouldRegenImage = regenerateMode === 'both' || regenerateMode === 'image_only';

        let cleanNarration = body.narrationText || existingScene.narrationText;
        let finalAudioUrl = existingScene.audioClipUrl;
        let exactSceneDur =
          existingScene.trimEndSec && existingScene.trimEndSec > 0.4
            ? existingScene.trimEndSec
            : existingScene.durationSec;
        let roundedSceneDur = existingScene.durationSec;
        let voiceLatencyMs = 0;
        let voiceProviderNote = '';

        if (shouldRegenVoice) {
          const voiceRes = await generateVoiceoverNarration({
            text: cleanNarration,
            voiceName: body.voiceName || existingScene.voiceName,
            durationSec: existingScene.durationSec,
          });
          voiceLatencyMs = voiceRes.latencyMs;
          const measuredAudioSec = await measureAudioDataUriDurationSec(
            voiceRes.audioDataUrl,
            voiceRes.estimatedSpokenDurationSec || existingScene.durationSec
          );
          exactSceneDur = Number(Math.max(2.35, measuredAudioSec + 0.35).toFixed(3));
          roundedSceneDur = Math.max(2, Math.round(exactSceneDur));
          cleanNarration = voiceRes.sanitizedText || cleanNarration;
          finalAudioUrl = voiceRes.audioDataUrl;
          voiceProviderNote = `audio ${measuredAudioSec.toFixed(2)}s + 0.35s`;
        }

        let finalImageUrl = existingScene.imageUrl;
        let finalVideoUrl = existingScene.videoClipUrl;
        let storageProvider = 'cloudflare_r2';
        let imageProviderUsed = existingScene.providerUsed || 'existing_keyframe';
        let imageModelUsed = 'preserved';
        let imageLatencyMs = 0;
        let imageIsFallback = false;

        if (shouldRegenImage) {
          const [imgRes, videoRes] = await Promise.all([
            generateSceneImageAsset({
              prompt: body.imagePrompt || existingScene.imagePrompt,
              aspectRatio,
              mediaStrategy: projectMediaStrategy,
              preferredImageProvider: lockedImageProvider,
              storyBible: savedStoryBible,
              globalStyle: savedGlobalStyle,
              shotType: isSavedEnvironmentShot ? 'establishing' : undefined,
              entitiesInShot: isSavedEnvironmentShot ? [] : undefined,
              forceAiGeneration: projectMediaStrategy === 'ai_only',
              fallbackIndex: existingScene.sceneNumber + (existingScene.retryCount || 0) + 1,
              seed: regenSeed,
              excludeUrls: existingScene.imageUrl ? [existingScene.imageUrl] : [],
            }),
            body.includeVideoClip
              ? generateSceneVideoClip({
                  prompt: body.videoPrompt || existingScene.videoPrompt,
                  aspectRatio,
                  durationSec: roundedSceneDur,
                  mediaStrategy: projectMediaStrategy,
                  storyBible: savedStoryBible,
                  globalStyle: savedGlobalStyle,
                  preferredVideoProvider: projectMediaStrategy === 'ai_only' ? 'ffmpeg_motion' : 'pexels_video',
                })
              : Promise.resolve(null),
          ]);
          if (imgRes.isFallback) {
            throw new Error(
              'Scene regeneration stopped: no live image provider returned a scene-verified image. The existing scene image was preserved and credits will be refunded.'
            );
          }
          imageProviderUsed = imgRes.providerUsed;
          imageModelUsed = imgRes.modelUsed;
          imageLatencyMs = imgRes.latencyMs;
          imageIsFallback = false;
          finalImageUrl = imgRes.imageUrl;
          finalVideoUrl = videoRes?.videoUrl || existingScene.videoClipUrl;
          storageProvider = imgRes.isFallback ? 'local_vault' : 'cloudflare_r2';
          if (!imgRes.isFallback) {
            const persisted = await persistSceneImageToR2({
              imageUrl: imgRes.imageUrl,
              objectKeyPrefix: `projects/${existingScene.projectId}/scenes/scene_${String(existingScene.sceneNumber).padStart(2, '0')}_regen_${Date.now()}`,
            });
            finalImageUrl = persisted.mediaUrl;
            storageProvider = persisted.storageProvider;
          }
        }

        const [regenerated] = await db
          .update(scenes)
          .set({
            imageUrl: finalImageUrl,
            audioClipUrl: finalAudioUrl,
            videoClipUrl: finalVideoUrl,
            imagePrompt: body.imagePrompt || existingScene.imagePrompt,
            cameraMovement: body.cameraMovement || existingScene.cameraMovement,
            narrationText: cleanNarration,
            durationSec: roundedSceneDur,
            trimStartSec: 0,
            trimEndSec: exactSceneDur,
            captionCuesJson: buildCaptionCues(sanitizeNarrationForTts(cleanNarration), exactSceneDur),
            status: 'completed',
            retryCount: existingScene.retryCount + 1,
            qaScore: imageIsFallback ? 86 : 98,
            qaNotes: `Agent 11 Recovery (${regenerateMode}) succeeded via ${imageProviderUsed} on retry #${existingScene.retryCount + 1}${voiceProviderNote ? ` (${voiceProviderNote})` : ''}.`,
            providerUsed: imageProviderUsed,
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
          providerUsed: imageProviderUsed,
          modelUsed: imageModelUsed,
          latencyMs: imageLatencyMs + voiceLatencyMs,
          inputSummary: `Targeted ${regenerateMode} regeneration for Scene #${existingScene.sceneNumber}`,
          outputSummary: `Scene #${existingScene.sceneNumber} regenerated (${regenerateMode}) via ${imageProviderUsed} (${storageProvider}).`,
        });

        return NextResponse.json({
          scene: regenerated,
          regenerateMode,
          providerUsed: imageProviderUsed,
          modelUsed: imageModelUsed,
          isFallback: imageIsFallback,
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
        visualDescription: body.visualDescription ?? existingScene.visualDescription,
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
        captionCuesJson: buildCaptionCues(sanitizeNarrationForTts(nextNarration), nextDuration),
        updatedAt: new Date(),
      })
      .where(eq(scenes.id, sceneId))
      .returning();

    // Persist optional per-scene voice pacing, pause, and energy settings inside projects.timelineStateJson
    let savedAudioControl: ReturnType<typeof normalizeSceneAudioControl> | undefined;
    if (
      body.voicePace !== undefined ||
      body.pauseAfterSec !== undefined ||
      body.voiceEnergy !== undefined
    ) {
      const [projRow] = await db
        .select({ timelineStateJson: projects.timelineStateJson })
        .from(projects)
        .where(eq(projects.id, existingScene.projectId))
        .limit(1);
      const existingTimeline = (projRow?.timelineStateJson || {}) as Record<string, unknown>;
      const existingControls = (
        (existingTimeline.sceneAudioControls as Record<string, unknown>) || {}
      );
      savedAudioControl = normalizeSceneAudioControl({
        ...(typeof existingControls[String(sceneId)] === 'object' &&
        existingControls[String(sceneId)] !== null
          ? (existingControls[String(sceneId)] as Record<string, unknown>)
          : {}),
        ...(body.voicePace !== undefined ? { voicePace: body.voicePace } : {}),
        ...(body.pauseAfterSec !== undefined ? { pauseAfterSec: body.pauseAfterSec } : {}),
        ...(body.voiceEnergy !== undefined ? { voiceEnergy: body.voiceEnergy } : {}),
      });

      await db
        .update(projects)
        .set({
          timelineStateJson: {
            ...existingTimeline,
            sceneAudioControls: {
              ...existingControls,
              [String(sceneId)]: savedAudioControl,
            },
          },
          updatedAt: new Date(),
        })
        .where(eq(projects.id, existingScene.projectId));
    }

    if (body.saveVersionSnapshot) {
      await createProjectVersionSnapshot({
        projectId: existingScene.projectId,
        userUid: decoded.uid,
        label: `Timeline Autosave — Scene ${existingScene.sceneNumber} Edited`,
      });
    }

    return NextResponse.json({
      scene: updated,
      ...(savedAudioControl ? { sceneAudioControl: savedAudioControl } : {}),
    });
  } catch (error: unknown) {
    return toApiErrorResponse(error, 'Failed to update scene');
  }
}
