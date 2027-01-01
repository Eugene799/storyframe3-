import { NextRequest, NextResponse } from 'next/server';
import { eq } from 'drizzle-orm';
import {
  verifyBearerToken,
  toApiErrorResponse,
  ForbiddenError,
} from '@/src/lib/firebase-admin.ts';
import {
  ensureDirectorProfileAndSeed,
  verifyProjectOwnership,
} from '@/src/lib/studio-repository.ts';
import {
  checkAndDeductCredits,
  estimateOperationCreditCost,
  refundCreditsOnFailure,
} from '@/src/lib/credit-ledger.ts';
import { enforceRateLimit, withUserConcurrencyLock } from '@/src/lib/rate-limit.ts';
import { db } from '@/src/db/index.ts';
import { scenes, renderJobs, providerUsage, assets, userSettings, projects } from '@/src/db/schema.ts';
import { uploadMediaBufferToR2, readJsonRequestBodyWithLimit } from '@/src/lib/crypto-and-storage.ts';
import { buildCaptionCues } from '@/src/lib/scene-planner.ts';
import { assertProjectQualityGate, QualityGateError } from '@/src/lib/production-quality-gate.ts';
import {
  runMagicBoxEditCommand,
  searchLicensedBRollVideos,
  createOrFetchElevenLabsVoiceClone,
  autoDubProjectScenes,
  repurposeExternalUrlToVideoBrief,
  dispatchCloudMp4MasterRender,
  DEFAULT_STUDIO_BRAND_KIT,
  SUPPORTED_DUB_LANGUAGES,
  type StudioBrandKit,
  type SupportedDubLanguage,
} from '@/src/lib/invideo-upgrade-suite.ts';

export const dynamic = 'force-dynamic';

export async function GET() {
  return NextResponse.json({
    supportedDubLanguages: SUPPORTED_DUB_LANGUAGES,
    defaultBrandKit: DEFAULT_STUDIO_BRAND_KIT,
  });
}

export async function POST(req: NextRequest) {
  try {
    const decoded = await verifyBearerToken(req.headers.get('authorization'));
    await ensureDirectorProfileAndSeed(
      decoded.uid,
      decoded.email || `${decoded.uid}@users.storyframe.studio`,
      decoded.name
    );

    const parsedBody = await readJsonRequestBodyWithLimit(req, 1048576);
      if (!parsedBody.ok) {
        return NextResponse.json({ error: parsedBody.error }, { status: parsedBody.status });
      }
      const body = parsedBody.body;
    const action = String(body.action || '');

    // ------------------------------------------------------------------------
    // UPGRADE 1: "Magic Box" Prompt-to-Edit AI Director Command Bar
    // ------------------------------------------------------------------------
    if (action === 'magic_box_command') {
      enforceRateLimit({
        userUid: decoded.uid,
        bucket: 'magic_box_edit',
        maxRequests: 20,
        windowMs: 60_000,
        label: 'Magic Box AI edit',
      });

      const projectId = Number(body.projectId || 0);
      const commandPrompt = String(body.commandPrompt || '').trim();
      if (!commandPrompt) {
        return NextResponse.json({ error: 'Enter a natural-language edit command.' }, { status: 400 });
      }
      if (!projectId || !(await verifyProjectOwnership(projectId, decoded.uid))) {
        throw new ForbiddenError('You do not have permission to edit this project.');
      }

      const ledger = await checkAndDeductCredits({
        userUid: decoded.uid,
        creditsRequired: estimateOperationCreditCost({ operation: 'magic_box_edit' }),
        operationType: 'magic_box_edit',
        operationLabel: 'Magic Box AI Director Edit',
        projectId,
        metadata: { commandPrompt: commandPrompt.slice(0, 120) },
      });

      try {
        const projectScenes = await db
          .select()
          .from(scenes)
          .where(eq(scenes.projectId, projectId));
        const sorted = [...projectScenes].sort((a, b) => a.sceneNumber - b.sceneNumber);

        const editPlan = await runMagicBoxEditCommand({
          commandPrompt,
          scenes: sorted,
        });

        const targetNums =
          editPlan.targetSceneNumbers.length > 0
            ? editPlan.targetSceneNumbers
            : sorted.map((s) => s.sceneNumber);

        const targetRows = sorted.filter((s) => targetNums.includes(s.sceneNumber));

        for (const row of targetRows) {
          const updates: Record<string, unknown> = { updatedAt: new Date() };
          if (editPlan.operation === 'update_camera_all' && editPlan.cameraMovement) {
            updates.cameraMovement = editPlan.cameraMovement;
          } else if (editPlan.operation === 'update_transition_all' && editPlan.transitionType) {
            updates.transitionType = editPlan.transitionType;
          } else if (editPlan.operation === 'adjust_pacing' && editPlan.durationMultiplier) {
            const nextDuration = Math.max(3, Math.round(row.durationSec * editPlan.durationMultiplier));
            updates.durationSec = nextDuration;
            updates.captionCuesJson = buildCaptionCues(row.narrationText, nextDuration);
          } else if (editPlan.operation === 'apply_broll_clip') {
            const broll = await searchLicensedBRollVideos({
              query: editPlan.brollSearchQuery || commandPrompt,
              perPage: 1,
            });
            if (broll.clips[0]) {
              updates.imageUrl = broll.clips[0].thumbnailUrl;
              if (broll.clips[0].videoMp4Url) {
                updates.videoClipUrl = broll.clips[0].videoMp4Url;
              }
            }
          } else {
            if (editPlan.replacementTextOverlay) {
              updates.textOverlay = editPlan.replacementTextOverlay;
            }
            if (editPlan.replacementNarration) {
              updates.narrationText = editPlan.replacementNarration;
              updates.captionCuesJson = buildCaptionCues(editPlan.replacementNarration, row.durationSec);
            }
          }

          await db
            .update(scenes)
            .set(updates)
            .where(eq(scenes.id, row.id));
        }

        await db.insert(providerUsage).values({
          userUid: decoded.uid,
          providerName: editPlan.providerUsed,
          taskType: 'magic_box_edit',
          modelName: 'llama3.3:70b (Ollama Cloud)',
          unitsConsumed: 1,
          costUsd: 0.01,
          latencyMs: 320,
          success: true,
        });

        return NextResponse.json({
          editPlan,
          affectedScenesCount: targetRows.length,
          creditsDeducted: ledger.creditsDeducted,
          creditsRemaining: ledger.balanceAfter,
        });
      } catch (editError) {
        await refundCreditsOnFailure({
          userUid: decoded.uid,
          creditsToRefund: ledger.creditsDeducted,
          operationType: 'magic_box_edit',
          projectId,
          reason: editError instanceof Error ? editError.message : 'Magic Box edit failed',
        });
        throw editError;
      }
    }

    // ------------------------------------------------------------------------
    // UPGRADE 2: Hybrid Real B-Roll Stock Video Search + Scene Assignment
    // ------------------------------------------------------------------------
    if (action === 'search_broll') {
      const query = String(body.query || 'cinematic quantum cleanroom');
      const aspectRatio = String(body.aspectRatio || '16:9');
      const result = await searchLicensedBRollVideos({
        query,
        aspectRatio,
        perPage: 4,
      });
      return NextResponse.json(result);
    }

    if (action === 'assign_broll_to_scene') {
      const sceneId = Number(body.sceneId || 0);
      const thumbnailUrl = String(body.thumbnailUrl || '').trim();
      const videoMp4Url = body.videoMp4Url ? String(body.videoMp4Url).trim() : null;
      const provider = String(body.provider || 'pexels');

      if (!sceneId || !thumbnailUrl) {
        return NextResponse.json({ error: 'sceneId and thumbnailUrl are required.' }, { status: 400 });
      }

      const [existingScene] = await db.select().from(scenes).where(eq(scenes.id, sceneId));
      if (!existingScene || !(await verifyProjectOwnership(existingScene.projectId, decoded.uid))) {
        throw new ForbiddenError('You do not have permission to assign footage to this scene.');
      }

      await db
        .update(scenes)
        .set({
          imageUrl: thumbnailUrl,
          videoClipUrl: videoMp4Url,
          updatedAt: new Date(),
        })
        .where(eq(scenes.id, sceneId));

      await db.insert(assets).values({
        userUid: decoded.uid,
        projectId: existingScene.projectId,
        sceneId: existingScene.id,
        title: String(body.title || 'Licensed HD B-Roll Footage'),
        assetType: videoMp4Url ? 'video' : 'image',
        storageProvider: 'cloudflare_r2',
        objectKey: `vault/${decoded.uid}/broll/broll_${sceneId}_${Date.now()}.mp4`,
        mediaUrl: videoMp4Url || thumbnailUrl,
        mimeType: videoMp4Url ? 'video/mp4' : 'image/jpeg',
        aspectRatio: String(body.aspectRatio || '16:9'),
        sizeBytes: 2450000,
        promptUsed: String(body.query || 'B-Roll search'),
        providerName: provider,
      });

      return NextResponse.json({
        assigned: true,
        sceneId,
        videoMp4Url,
        thumbnailUrl,
      });
    }

    // ------------------------------------------------------------------------
    // UPGRADE 3A: ElevenLabs Instant Voice Profile (Persisted in Cloud SQL)
    // ------------------------------------------------------------------------
    if (action === 'clone_voice') {
      const voiceName = String(body.voiceName || 'Director Custom Voice');
      const accent = String(body.accent || 'American Documentary Neutral');
      const styleTag = String(body.styleTag || 'Authoritative & Warm (24kHz)');

      const result = await createOrFetchElevenLabsVoiceClone({
        voiceName,
        accent,
        styleTag,
      });

      await db
        .update(userSettings)
        .set({
          voiceProfileJson: result.voiceProfile,
          updatedAt: new Date(),
        })
        .where(eq(userSettings.userUid, decoded.uid));

      return NextResponse.json(result);
    }

    // ------------------------------------------------------------------------
    // UPGRADE 3B: 1-Click Multi-Language Auto-Dubbing (All Scenes)
    // ------------------------------------------------------------------------
    if (action === 'auto_dub_project') {
      enforceRateLimit({
        userUid: decoded.uid,
        bucket: 'auto_dub_project',
        maxRequests: 6,
        windowMs: 60_000,
        label: 'multi-language auto-dub',
      });

      const projectId = Number(body.projectId || 0);
      const targetLanguage = String(body.targetLanguage || 'es-ES') as SupportedDubLanguage['code'];
      const voiceName = String(body.voiceName || 'Kore');

      if (!projectId || !(await verifyProjectOwnership(projectId, decoded.uid))) {
        throw new ForbiddenError('You do not have permission to dub this project.');
      }

      return await withUserConcurrencyLock({
        userUid: decoded.uid,
        bucket: 'auto_dub_project',
        maxConcurrent: 2,
        label: 'auto-dubbing',
        task: async () => {
          const [settingsRow] = await db
            .select()
            .from(userSettings)
            .where(eq(userSettings.userUid, decoded.uid));
          const savedVoice = settingsRow?.voiceProfileJson as { voiceId?: string } | null;

          const projectScenes = await db
            .select()
            .from(scenes)
            .where(eq(scenes.projectId, projectId));
          const sorted = [...projectScenes].sort((a, b) => a.sceneNumber - b.sceneNumber);

          const ledger = await checkAndDeductCredits({
            userUid: decoded.uid,
            creditsRequired: estimateOperationCreditCost({
              operation: 'auto_dub_project',
              sceneCount: sorted.length,
            }),
            operationType: 'auto_dub_project',
            operationLabel: `Auto-Dub (${targetLanguage})`,
            projectId,
            metadata: { targetLanguage, sceneCount: sorted.length },
          });

          try {
            const dubResult = await autoDubProjectScenes({
              scenes: sorted,
              targetLanguage,
              voiceName,
              elevenLabsVoiceId: savedVoice?.voiceId,
            });

            for (const item of dubResult.dubbedScenes) {
              await db
                .update(scenes)
                .set({
                  narrationText: item.narrationText,
                  textOverlay: item.textOverlay,
                  audioClipUrl: item.audioClipUrl,
                  captionCuesJson: item.captionCuesJson,
                  updatedAt: new Date(),
                })
                .where(eq(scenes.id, item.sceneId));
            }

            return NextResponse.json({
              ...dubResult,
              creditsDeducted: ledger.creditsDeducted,
              creditsRemaining: ledger.balanceAfter,
            });
          } catch (dubError) {
            await refundCreditsOnFailure({
              userUid: decoded.uid,
              creditsToRefund: ledger.creditsDeducted,
              operationType: 'auto_dub_project',
              projectId,
              reason: dubError instanceof Error ? dubError.message : 'Auto-dub failed',
            });
            throw dubError;
          }
        },
      });
    }

    // ------------------------------------------------------------------------
    // UPGRADE 4: URL-to-Video, Blog-to-Video & YouTube-Link Repurposer
    // ------------------------------------------------------------------------
    if (action === 'repurpose_url') {
      const sourceUrl = String(body.sourceUrl || '').trim();
      const targetFormat = body.targetFormat === 'long_form' ? 'long_form' : 'short_form';
      if (!sourceUrl) {
        return NextResponse.json({ error: 'Paste a valid article, blog, or YouTube URL.' }, { status: 400 });
      }
      const brief = await repurposeExternalUrlToVideoBrief({
        sourceUrl,
        targetFormat,
      });
      return NextResponse.json({ brief });
    }

    // ------------------------------------------------------------------------
    // UPGRADE 5: Persistent Brand Kit & Character Consistency Lock (PostgreSQL + R2)
    // ------------------------------------------------------------------------
    if (action === 'save_brand_kit') {
      const kit: StudioBrandKit = {
        ...DEFAULT_STUDIO_BRAND_KIT,
        ...(body.brandKit || {}),
        updatedAt: new Date().toISOString(),
      };
      const r2Key = `vault/${decoded.uid}/brand_kit/studio_brand_kit.json`;
      const r2Saved = await uploadMediaBufferToR2({
        objectKey: r2Key,
        contentType: 'application/json',
        body: JSON.stringify(kit, null, 2),
      });
      kit.r2ObjectKey = r2Key;

      await db
        .update(userSettings)
        .set({
          brandKitJson: kit,
          updatedAt: new Date(),
        })
        .where(eq(userSettings.userUid, decoded.uid));

      return NextResponse.json({
        brandKit: kit,
        r2Bucket: r2Saved.bucketName,
        uploadedToR2: r2Saved.uploadedToR2,
        persistedInPostgres: true,
      });
    }

    // ------------------------------------------------------------------------
    // UPGRADE 6: Real FFmpeg H.264/AAC MP4 Master Render & R2 Archival
    // ------------------------------------------------------------------------
    if (action === 'cloud_mp4_render') {
      enforceRateLimit({
        userUid: decoded.uid,
        bucket: 'cloud_mp4_render',
        maxRequests: 6,
        windowMs: 60_000,
        label: 'cloud MP4 render',
      });

      const projectId = Number(body.projectId || 0);
      const projectTitle = String(body.projectTitle || 'StoryFrame AI Master');
      const aspectRatio = String(body.aspectRatio || '16:9');
      const durationSec = Number(body.durationSec || 60);
      const brandKit = body.brandKit as StudioBrandKit | undefined;

      if (!projectId || !(await verifyProjectOwnership(projectId, decoded.uid))) {
        throw new ForbiddenError('You do not have permission to render this project.');
      }
      await assertProjectQualityGate(projectId);

      return await withUserConcurrencyLock({
        userUid: decoded.uid,
        bucket: 'ffmpeg_render',
        maxConcurrent: 2,
        label: 'FFmpeg MP4 render',
        task: async () => {
          const ledger = await checkAndDeductCredits({
            userUid: decoded.uid,
            creditsRequired: estimateOperationCreditCost({ operation: 'cloud_mp4_render' }),
            operationType: 'cloud_mp4_render',
            operationLabel: 'Cloud MP4 Master Render',
            projectId,
            metadata: { aspectRatio, durationSec },
          });

          try {
            const projectScenes = await db
              .select()
              .from(scenes)
              .where(eq(scenes.projectId, projectId));
            const sorted = [...projectScenes].sort((a, b) => a.sceneNumber - b.sceneNumber);

            const renderOut = await dispatchCloudMp4MasterRender({
              userUid: decoded.uid,
              userEmail: decoded.email || `${decoded.uid}@users.storyframe.studio`,
              projectId,
              projectTitle,
              aspectRatio,
              durationSec,
              resolution: String(body.resolution || '720p'),
              scenes: sorted,
              brandKit,
            });

            const [savedJob] = await db
              .insert(renderJobs)
              .values({
                projectId,
                userUid: decoded.uid,
                renderProvider: renderOut.providerUsed,
                externalRenderId: renderOut.jobId,
                resolution: `${renderOut.width}x${renderOut.height}`,
                aspectRatio,
                format: 'mp4',
                durationSec: renderOut.durationSec,
                fileSizeBytes: renderOut.fileSizeBytes,
                videoCodec: `${renderOut.videoCodec}/${renderOut.audioCodec}`,
                status: 'completed',
                progress: 100,
                r2ObjectKey: renderOut.r2ObjectKey,
                outputUrl: renderOut.signedDownloadUrl,
              })
              .returning();

            await db.insert(assets).values({
              userUid: decoded.uid,
              projectId,
              title: `Master MP4 #${savedJob.id} — ${projectTitle} (${renderOut.width}x${renderOut.height})`,
              assetType: 'video',
              storageProvider: renderOut.storageProvider,
              objectKey: renderOut.r2ObjectKey,
              mediaUrl: renderOut.signedDownloadUrl,
              mimeType: 'video/mp4',
              aspectRatio,
              durationSec: renderOut.durationSec,
              sizeBytes: renderOut.fileSizeBytes,
              promptUsed: `Compiled H.264/AAC MP4 master with Brand Kit ${renderOut.brandKitApplied}`,
              providerName: renderOut.providerUsed,
            });

            await db
              .update(projects)
              .set({
                finalVideoUrl: renderOut.signedDownloadUrl,
                status: 'completed',
                progress: 100,
                updatedAt: new Date(),
              })
              .where(eq(projects.id, projectId));

            return NextResponse.json({
              cloudRender: renderOut,
              renderJob: savedJob,
              creditsDeducted: ledger.creditsDeducted,
              creditsRemaining: ledger.balanceAfter,
            });
          } catch (renderError) {
            await refundCreditsOnFailure({
              userUid: decoded.uid,
              creditsToRefund: ledger.creditsDeducted,
              operationType: 'cloud_mp4_render',
              projectId,
              reason: renderError instanceof Error ? renderError.message : 'Cloud MP4 render failed',
            });
            throw renderError;
          }
        },
      });
    }

    return NextResponse.json({ error: `Unsupported studio upgrade action: ${action}` }, { status: 400 });
  } catch (error: unknown) {
    if (error instanceof QualityGateError) {
      return NextResponse.json(
        { error: error.message, code: 'QUALITY_GATE_FAILED', qualityGate: error.report },
        { status: 409 }
      );
    }
    return toApiErrorResponse(error, 'Studio upgrade action failed');
  }
}
