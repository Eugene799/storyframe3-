import { NextRequest, NextResponse } from 'next/server';
import { and, desc, eq } from 'drizzle-orm';
import { db } from '@/src/db/index.ts';
import {
  assets,
  projects,
  providerUsage,
  renderJobs,
  scenes,
  userSettings,
} from '@/src/db/schema.ts';
import {
  toApiErrorResponse,
  verifyBearerToken,
} from '@/src/lib/firebase-admin.ts';
import {
  ensureDirectorProfileAndSeed,
  refreshStoredSceneVideoClipUrls,
} from '@/src/lib/studio-repository.ts';
import { enforceRateLimit, withUserConcurrencyLock } from '@/src/lib/rate-limit.ts';
import {
  checkAndDeductCredits,
  refundCreditsOnFailure,
} from '@/src/lib/credit-ledger.ts';
import {
  buildAutopilotProductionSpec,
  type AutopilotOverrides,
  type AutopilotStageId,
} from '@/src/lib/autopilot-engine.ts';
import { autopilotRouteServices } from '@/src/lib/autopilot-route-services.ts';
import { validateSafeExternalUrl   readJsonRequestBodyWithLimit,
} from '@/src/lib/crypto-and-storage.ts';
import { ALL_VIRAL_PLATFORMS, cuesToSrt } from '@/src/lib/viral-metadata.ts';
import { sendStudioEmailAlert } from '@/src/lib/provider-registry.ts';
import { linkDiscoverIdeaToProject } from '@/src/lib/discover-repository.ts';
import { isValidDiscoverIdeaId } from '@/src/lib/discover-handoff.ts';
import { logStructured } from '@/src/lib/observability.ts';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

type Stage4FailureReason = 'timeout' | 'memory_kill' | 'ffmpeg_error' | 'upload_error' | 'unknown';

function logStage4Failure(params: {
  kind: 'compile' | 'upload';
  error: unknown;
  userUid: string;
  projectId: number | null;
  sceneCount: number;
}): Stage4FailureReason {
  const raw = params.error as {
    message?: string;
    code?: string | number;
    signal?: string | null;
    killed?: boolean;
    timedOut?: boolean;
    stderr?: string | Buffer;
  } | null;
  const message =
    params.error instanceof Error
      ? params.error.message
      : String(params.error ?? 'Unknown error');
  const code = raw?.code ?? null;
  const signal = raw?.signal ?? null;
  const killed = Boolean(raw?.killed);
  const timedOut = Boolean(raw?.timedOut);
  const stderr =
    typeof raw?.stderr === 'string'
      ? raw.stderr
      : raw?.stderr
      ? raw.stderr.toString()
      : '';
  const stderrTail = stderr ? stderr.trim().slice(-1500) : null;

  let reason: Stage4FailureReason;
  if (params.kind === 'upload') {
    reason = 'upload_error';
  } else if (signal === 'SIGKILL' || code === 'SIGKILL' || code === 137) {
    reason = 'memory_kill';
  } else if (
    code === 'ETIMEDOUT' ||
    timedOut ||
    (killed && (signal === 'SIGTERM' || signal === null))
  ) {
    // execFile sets killed=true when its timeout fires. Some hosts report
    // exit code 255 (or 143) with signal=null instead of SIGTERM.
    reason = 'timeout';
  } else if (params.error instanceof Error) {
    reason = 'ffmpeg_error';
  } else {
    reason = 'unknown';
  }

  logStructured({
    level: 'error',
    category: 'autopilot_stage4',
    message: `Stage 4 MP4 ${params.kind} failed (${reason}): ${message}`,
    userUid: params.userUid,
    projectId: params.projectId,
    success: false,
    errorCode: `stage4_${params.kind}_${reason}`,
    metadata: {
      kind: params.kind,
      reason,
      errorName: params.error instanceof Error ? params.error.name : typeof params.error,
      code,
      signal,
      killed,
      stderrTail,
      sceneCount: params.sceneCount,
    },
  });

  return reason;
}

interface AutopilotStreamEvent {
  type: 'stage_update' | 'autopilot_complete' | 'autopilot_error';
  stageId?: AutopilotStageId;
  status?: 'running' | 'completed' | 'failed';
  detail?: string;
  progressPct?: number;
  data?: Record<string, unknown>;
}

/**
 * POST /api/studio/autopilot
 * Zero-intervention end-to-end automated video creation from a single user prompt.
 * Streams real stage updates (or returns JSON if Accept does not include text/event-stream)
 * covering: Brief/Plan -> Script/Storyboard -> Visuals & Voiceover -> FFmpeg H.264/AAC MP4 Master ->
 * Viral Metadata & .SRT Subtitles -> Publish-Ready Package.
 */
export async function POST(req: NextRequest) {
  let decodedUid = '';
  let decodedEmail: string | undefined;

  try {
    const decoded = await verifyBearerToken(req.headers.get('authorization'));
    decodedUid = decoded.uid;
    decodedEmail = decoded.email;

    enforceRateLimit({
      userUid: decoded.uid,
      bucket: 'autopilot_pipeline',
      maxRequests: 4,
      windowMs: 60_000,
      label: 'automated video production',
    });

    const parsedBody = await readJsonRequestBodyWithLimit(req, 524288);
    if (!parsedBody.ok) {
      return NextResponse.json({ error: parsedBody.error }, { status: parsedBody.status });
    }
    const body = parsedBody.body;
    const rawPrompt = String(body.prompt || '');
    const rawSourceUrl = typeof body.sourceUrl === 'string' ? body.sourceUrl.trim() : '';
    let sourceUrl: string | undefined;
    if (rawSourceUrl) {
      if (rawSourceUrl.length > 2048) {
        return NextResponse.json({ error: 'Source URL is too long.' }, { status: 400 });
      }
      const safeCheck = validateSafeExternalUrl(rawSourceUrl);
      if (!safeCheck.valid) {
        return NextResponse.json(
          { error: `Invalid source URL: ${safeCheck.reason || 'not allowed.'}` },
          { status: 400 }
        );
      }
      sourceUrl = rawSourceUrl;
    }
    const overrides: AutopilotOverrides = {
      title: body.title ? String(body.title) : undefined,
      formatType:
        body.formatType === 'long_form' || body.formatType === 'short_form'
          ? body.formatType
          : 'auto',
      targetDurationSec:
        body.targetDurationSec !== undefined && Number(body.targetDurationSec) > 0
          ? Number(body.targetDurationSec)
          : undefined,
      aspectRatio:
        body.aspectRatio === '9:16' ||
        body.aspectRatio === '16:9' ||
        body.aspectRatio === '1:1'
          ? body.aspectRatio
          : 'auto',
      qualityTier:
        body.qualityTier === 'high_quality'
          ? 'high_quality'
          : body.qualityTier === 'standard'
          ? 'standard'
          : 'fast_preview',
      visualStyle: body.visualStyle ? String(body.visualStyle) : undefined,
      targetPlatform: body.targetPlatform ? String(body.targetPlatform) : undefined,
      voiceName: body.voiceName ? String(body.voiceName) : undefined,
      videoRoutingMode: body.videoRoutingMode,
      visualPacing: body.visualPacing,
      budgetCapUsd:
        body.budgetCapUsd !== undefined && Number(body.budgetCapUsd) > 0
          ? Number(body.budgetCapUsd)
          : undefined,
      convertImagesToVideos:
        body.convertImagesToVideos !== undefined
          ? Boolean(body.convertImagesToVideos)
          : true,
      customAiStyle: body.customAiStyle ? String(body.customAiStyle) : undefined,
      autoPublishConnected: Boolean(body.autoPublishConnected),
      captionStyle: body.captionStyle,
      audioBedPreset: body.audioBedPreset,
      sceneMotionMode: body.sceneMotionMode,
    };

    const spec = buildAutopilotProductionSpec(rawPrompt, overrides);
    const discoverIdeaId = body.discoverIdeaId;
    const wantsStream =
      req.headers.get('accept')?.includes('text/event-stream') ||
      body.stream === true;

    const runFullAutopilot = async (
      emit: (event: AutopilotStreamEvent) => void
    ) => {
      const startedAt = Date.now();
      await ensureDirectorProfileAndSeed(
        decodedUid,
        decodedEmail || `${decodedUid}@users.storyframe.studio`,
        decoded.name
      );

      // Atomic credit check & deduction upfront (Project + MP4 Compile)
      const ledger = await checkAndDeductCredits({
        userUid: decodedUid,
        creditsRequired: spec.estimatedCreditsRequired,
        operationType: 'create_project',
        operationLabel: `Autopilot End-to-End Video (${spec.sceneCount} scenes + MP4)`,
        metadata: {
          title: spec.title,
          qualityTier: spec.qualityTier,
          sceneCount: spec.sceneCount,
          autopilot: true,
        },
      });

      let createdProjectId: number | null = null;

      try {
        // Stage 1: Prompt Analysis & Plan
        emit({
          type: 'stage_update',
          stageId: 'brief_and_plan',
          status: 'running',
          progressPct: 8,
          detail: `Planning ${spec.targetDurationSec}s ${spec.aspectRatio} production ("${spec.title}") · ${spec.sceneCount} scenes`,
        });

        emit({
          type: 'stage_update',
          stageId: 'brief_and_plan',
          status: 'completed',
          progressPct: 16,
          detail: `Locked spec: ${spec.formatType === 'long_form' ? 'Long-Form' : 'Short-Form'} · ${spec.aspectRatio} · ${spec.visualStyle} · Voice ${spec.voiceName}`,
          data: { spec },
        });

        // Stage 2 & 3: Script, Storyboard, Scene Visuals & Neural Voiceover
        emit({
          type: 'stage_update',
          stageId: 'script_and_storyboard',
          status: 'running',
          progressPct: 24,
          detail: 'Drafting timed narration script, retention beats, and visual continuity shots...',
        });

        emit({
          type: 'stage_update',
          stageId: 'visuals_and_voice',
          status: 'running',
          progressPct: 38,
          detail: `Synthesizing ${spec.sceneCount} scenes (keyframes, motion video mix, and 24kHz narration)...`,
        });

        const pipelineResult = await autopilotRouteServices.runProductionPipeline({
          userUid: decodedUid,
          title: spec.title,
          prompt: spec.prompt,
          formatType: spec.formatType,
          generationMode: 'text_to_video',
          targetDurationSec: spec.targetDurationSec,
          aspectRatio: spec.aspectRatio,
          visualStyle: spec.visualStyle,
          qualityTier: spec.qualityTier,
          targetPlatform: spec.targetPlatform,
          voiceName: spec.voiceName,
          generateLiveAssets: true,
          videoRoutingMode: spec.videoRoutingMode,
          budgetCapUsd: spec.budgetCapUsd,
          visualPacing: spec.visualPacing,
          convertImagesToVideos: spec.convertImagesToVideos,
          customAiStyle: spec.customAiStyle,
          sceneMotionMode: spec.sceneMotionMode,
          sourceUrl,
        });

        createdProjectId = pipelineResult.project.id;

        if (isValidDiscoverIdeaId(discoverIdeaId)) {
          try {
            await linkDiscoverIdeaToProject(decodedUid, {
              ideaId: discoverIdeaId,
              projectId: createdProjectId,
              editedPrompt: spec.prompt,
              targetDurationSec: spec.targetDurationSec,
              formatType: spec.formatType,
              projectStatus: pipelineResult.project.status,
            });
          } catch {
            // Non-fatal provenance link
          }
        }

        emit({
          type: 'stage_update',
          stageId: 'script_and_storyboard',
          status: 'completed',
          progressPct: 52,
          detail: `Committed ${pipelineResult.scenes.length} storyboard scenes & script to Cloud SQL (#${createdProjectId}).`,
        });

        emit({
          type: 'stage_update',
          stageId: 'visuals_and_voice',
          status: 'completed',
          progressPct: 68,
          detail: `Scene visuals & narration complete (${pipelineResult.smartMixPlan.rotationSummary}).`,
        });

        // Stage 4: Automatic Server-Side FFmpeg H.264/AAC MP4 Compilation
        emit({
          type: 'stage_update',
          stageId: 'mp4_compile',
          status: 'running',
          progressPct: 74,
          detail: `Compiling ffprobe-verified H.264/AAC MP4 master across ${pipelineResult.scenes.length} scenes...`,
        });

        const projectScenes = await db
          .select()
          .from(scenes)
          .where(eq(scenes.projectId, createdProjectId));
        const renewedProjectScenes = await refreshStoredSceneVideoClipUrls(
          decodedUid,
          projectScenes
        );
        const sortedScenes = [...renewedProjectScenes].sort(
          (a, b) => a.sceneNumber - b.sceneNumber
        );

        const cueByScene = new Map<number, string>(
          pipelineResult.sceneAudioCues.map((cue) => [cue.sceneNumber, cue.audioCue])
        );

        const compiled = await autopilotRouteServices.compileMaster({
          outputMode: 'file',
          scenes: sortedScenes.map((s) => ({
            sceneNumber: s.sceneNumber,
            title: s.title,
            durationSec: s.durationSec,
            exactDurationSec:
              s.trimEndSec && s.trimEndSec > (s.trimStartSec ?? 0) + 0.4
                ? Number((s.trimEndSec - (s.trimStartSec ?? 0)).toFixed(3))
                : s.durationSec,
            trimStartSec: s.trimStartSec,
            trimEndSec: s.trimEndSec,
            narrationText: s.narrationText,
            audioCue: cueByScene.get(s.sceneNumber) || '',
            captionCues: Array.isArray(s.captionCuesJson)
              ? (s.captionCuesJson as Array<{ startSec: number; endSec: number; text: string }>)
              : null,
            cameraMovement: s.cameraMovement,
            transitionType: s.transitionType,
            textOverlay: s.textOverlay,
            imageUrl: s.imageUrl,
            videoClipUrl: s.videoClipUrl,
            audioClipUrl: s.audioClipUrl,
          })),
          aspectRatio: spec.aspectRatio,
          resolution: spec.qualityTier === 'fast_preview' ? '720p' : '1080p',
          fps: 30,
          targetDurationSec: spec.targetDurationSec,
          globalStyle: pipelineResult.globalStyle,
          enableMusicBed: true,
          burnSubtitles: true,
          captionStyle: spec.captionStyle,
          audioBedPreset: spec.audioBedPreset,
        }).catch((compileError: unknown) => {
          logStage4Failure({
            kind: 'compile',
            error: compileError,
            userUid: decodedUid,
            projectId: createdProjectId,
            sceneCount: sortedScenes.length,
          });
          throw compileError;
        });

        const r2ObjectKey = `projects/${createdProjectId}/exports/autopilot_${Date.now()}.mp4`;
        const r2Upload = await (async () => {
          try {
            return await autopilotRouteServices.uploadMaster({
              objectKey: r2ObjectKey,
              filePath: compiled.mp4FilePath,
              sizeBytes: compiled.fileSizeBytes,
              contentType: 'video/mp4',
            }).catch((uploadError: unknown) => {
              logStage4Failure({
                kind: 'upload',
                error: uploadError,
                userUid: decodedUid,
                projectId: createdProjectId,
                sceneCount: sortedScenes.length,
              });
              throw uploadError;
            });
          } finally {
            await compiled.cleanup();
          }
        })();

        const [scheduledRenderJob] = await db
          .select()
          .from(renderJobs)
          .where(
            and(
              eq(renderJobs.projectId, createdProjectId),
              eq(renderJobs.userUid, decodedUid)
            )
          )
          .orderBy(desc(renderJobs.id))
          .limit(1);
        const renderJobValues = {
          renderProvider: 'ffmpeg_h264_master_compiler',
          resolution: `${compiled.width}x${compiled.height}`,
          aspectRatio: spec.aspectRatio,
          format: 'mp4',
          status: 'completed' as const,
          progress: 100,
          outputUrl: r2Upload.signedUrl,
          r2ObjectKey,
          durationSec: compiled.durationSec,
          fileSizeBytes: compiled.fileSizeBytes,
          videoCodec: `${compiled.videoCodec}/${compiled.audioCodec}`,
        };
        const [renderJob] = scheduledRenderJob
          ? await db
              .update(renderJobs)
              .set(renderJobValues)
              .where(
                and(
                  eq(renderJobs.id, scheduledRenderJob.id),
                  eq(renderJobs.userUid, decodedUid)
                )
              )
              .returning()
          : await db
              .insert(renderJobs)
              .values({
                userUid: decodedUid,
                projectId: createdProjectId,
                ...renderJobValues,
              })
              .returning();

        await db.insert(assets).values({
          userUid: decodedUid,
          projectId: createdProjectId,
          title: `Autopilot MP4 Master #RND-${renderJob.id} (${compiled.width}x${compiled.height})`,
          assetType: 'video',
          storageProvider: r2Upload.storageProvider,
          objectKey: r2ObjectKey,
          mediaUrl: r2Upload.signedUrl,
          mimeType: 'video/mp4',
          aspectRatio: spec.aspectRatio,
          durationSec: compiled.durationSec,
          sizeBytes: compiled.fileSizeBytes,
          promptUsed: `Autopilot H.264/AAC MP4 Master (${compiled.sceneCount} scenes, ${compiled.durationSec}s)`,
          providerName: 'ffmpeg_h264_master_compiler',
        });

        const [updatedProject] = await db
          .update(projects)
          .set({
            finalVideoUrl: r2Upload.signedUrl,
            timelineStateJson: {
              renderPreferences: {
                captionStyle: spec.captionStyle,
                audioBedPreset: spec.audioBedPreset,
                sceneMotionMode: spec.sceneMotionMode,
              },
              sceneAudioControls: {},
            },
            status: 'completed',
            progress: 100,
            updatedAt: new Date(),
          })
          .where(eq(projects.id, createdProjectId))
          .returning();

        emit({
          type: 'stage_update',
          stageId: 'mp4_compile',
          status: 'completed',
          progressPct: 86,
          detail: `MP4 ready (${compiled.width}x${compiled.height} @ ${compiled.qaReport.fps}fps ${compiled.qaReport.codecProfile}, ${(
            compiled.fileSizeBytes /
            (1024 * 1024)
          ).toFixed(2)} MB, ${compiled.qaReport.exactDurationSec.toFixed(1)}s, A/V Δ=${compiled.qaReport.avStartOffsetSec.toFixed(3)}s).`,
        });

        // Stage 5 & 6: Viral Metadata, .SRT Subtitles & Publish Staging
        emit({
          type: 'stage_update',
          stageId: 'metadata_and_subtitles',
          status: 'running',
          progressPct: 92,
          detail: 'Synthesizing 8-pattern curiosity titles, platform descriptions, and .SRT subtitles...',
        });

        const autoPub = await autopilotRouteServices.publish({
          projectId: createdProjectId,
          userUid: decodedUid,
          videoUrl: r2Upload.signedUrl,
          thumbnailUrl:
            updatedProject?.thumbnailUrl ||
            pipelineResult.project.thumbnailUrl ||
            '/assets/images/scene_cyberpunk_laboratory_1796698003884.jpg',
          plan: pipelineResult.viralPlan,
          platforms: ALL_VIRAL_PLATFORMS,
          manualReviewMode: !spec.autoPublishConnected,
          aiDisclosureEnabled: true,
          existingMetadata: pipelineResult.viralMetadata,
          skipLiveApis: false,
        });

        const subtitlesSrt =
          autoPub.job.subtitles_srt ||
          (pipelineResult.viralMetadata.subtitles?.cues
            ? cuesToSrt(pipelineResult.viralMetadata.subtitles.cues)
            : '');

        emit({
          type: 'stage_update',
          stageId: 'metadata_and_subtitles',
          status: 'completed',
          progressPct: 96,
          detail: `Generated "${pipelineResult.viralMetadata.titles.primary}" + synced .SRT captions.`,
        });

        if (decodedEmail) {
          const [prefs] = await db
            .select({ emailNotifications: userSettings.emailNotifications })
            .from(userSettings)
            .where(eq(userSettings.userUid, decodedUid))
            .limit(1);
          if (prefs?.emailNotifications !== false) {
            const emailRes = await sendStudioEmailAlert({
              toEmail: decodedEmail,
              subject: `StoryFrame Autopilot Ready: ${spec.title} (${compiled.width}x${compiled.height} MP4)`,
              html: `<p>Your automated end-to-end production <strong>${spec.title}</strong> finished all 6 stages (${compiled.sceneCount} scenes, ${compiled.durationSec}s MP4, ${(
                compiled.fileSizeBytes /
                (1024 * 1024)
              ).toFixed(2)} MB).</p>`,
            });
            if (emailRes.sent) {
              await db.insert(providerUsage).values({
                userUid: decodedUid,
                providerName: 'resend',
                taskType: 'notification',
                modelName: 'resend-transactional',
                unitsConsumed: 1,
                costUsd: 0,
                latencyMs: emailRes.latencyMs,
                success: true,
              });
            }
          }
        }

        const elapsedMs = Date.now() - startedAt;

        emit({
          type: 'stage_update',
          stageId: 'publish_package_ready',
          status: 'completed',
          progressPct: 100,
          detail: spec.autoPublishConnected
            ? 'Published/scheduled across connected channels and saved master package.'
            : 'Master MP4, .SRT captions, and 6-platform publish kit ready for 1-click launch.',
        });

        const completionPayload = {
          spec,
          project: updatedProject || pipelineResult.project,
          globalStyle: pipelineResult.globalStyle,
          scenesCount: sortedScenes.length,
          renderJob,
          signedVideoUrl: r2Upload.signedUrl,
          thumbnailUrl:
            updatedProject?.thumbnailUrl ||
            sortedScenes[0]?.imageUrl ||
            pipelineResult.project.thumbnailUrl ||
            null,
          r2ObjectKey,
          storageProvider: r2Upload.storageProvider,
          fileSizeBytes: compiled.fileSizeBytes,
          videoCodec: `${compiled.videoCodec}/${compiled.audioCodec}`,
          durationSec: compiled.durationSec,
          exactDurationSec: compiled.exactDurationSec,
          qaReport: compiled.qaReport,
          viralMetadata: pipelineResult.viralMetadata,
          subtitlesSrt,
          autoPublishJob: autoPub.job,
          creditsDeducted: ledger.creditsDeducted,
          creditsRemaining: ledger.balanceAfter,
          elapsedMs,
        };

        emit({
          type: 'autopilot_complete',
          progressPct: 100,
          data: completionPayload,
        });

        return completionPayload;
      } catch (err) {
        logStructured({
          level: 'error',
          category: 'autopilot_pipeline',
          message: `Autopilot run failed: ${
            err instanceof Error ? err.message : 'Unknown error'
          }`,
          userUid: decodedUid,
          projectId: createdProjectId,
          success: false,
          errorCode: 'autopilot_run_failed',
        });
        await refundCreditsOnFailure({
          userUid: decodedUid,
          creditsToRefund: ledger.creditsDeducted,
          operationType: 'create_project',
          projectId: createdProjectId,
          reason:
            err instanceof Error
              ? err.message
              : 'Autopilot pipeline encountered an unexpected error',
        });
        throw err;
      }
    };

    if (!wantsStream) {
      const payload = await withUserConcurrencyLock({
        userUid: decodedUid,
        bucket: 'autopilot_pipeline',
        maxConcurrent: 1,
        label: 'autonomous video production',
        task: async () => runFullAutopilot(() => {}),
      });
      return NextResponse.json(payload);
    }

    const encoder = new TextEncoder();
    const stream = new ReadableStream({
      async start(controller) {
        let streamClosed = false;
        const writeChunk = (chunk: string) => {
          if (streamClosed) return;
          try {
            controller.enqueue(encoder.encode(chunk));
          } catch {
            streamClosed = true;
          }
        };
        const sendEvent = (evt: AutopilotStreamEvent) => {
          writeChunk(`event: ${evt.type}\ndata: ${JSON.stringify(evt)}\n\n`);
        };
        // Keep the connection alive while long MP4 compile stages run without updates.
        const heartbeat = setInterval(() => {
          writeChunk(': keep-alive\n\n');
        }, 15000);

        try {
          await withUserConcurrencyLock({
            userUid: decodedUid,
            bucket: 'autopilot_pipeline',
            maxConcurrent: 1,
            label: 'autonomous video production',
            task: async () => runFullAutopilot(sendEvent),
          });
        } catch (err) {
          const message =
            err instanceof Error ? err.message : 'Automated production failed.';
          sendEvent({
            type: 'autopilot_error',
            status: 'failed',
            detail: message,
            data: { error: message },
          });
        } finally {
          clearInterval(heartbeat);
          streamClosed = true;
          try {
            controller.close();
          } catch {
            // Already closed
          }
        }
      },
    });

    return new NextResponse(stream, {
      headers: {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
      },
    });
  } catch (error: unknown) {
    return toApiErrorResponse(error, 'Failed to run autonomous video creation');
  }
}
