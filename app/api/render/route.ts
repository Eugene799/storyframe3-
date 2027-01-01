import { NextRequest, NextResponse } from 'next/server';
import { randomUUID } from 'node:crypto';
import {
  verifyBearerToken,
  toApiErrorResponse,
  ForbiddenError,
} from '@/src/lib/firebase-admin.ts';
import {
  refreshStoredSceneVideoClipUrls,
  verifyProjectOwnership,
} from '@/src/lib/studio-repository.ts';
import {
  checkAndDeductCredits,
  estimateOperationCreditCost,
  processVerifiedStripeWebhookEvent,
  refundCreditsOnFailure,
} from '@/src/lib/credit-ledger.ts';
import { enforceRateLimit, withUserConcurrencyLock } from '@/src/lib/rate-limit.ts';
import { db } from '@/src/db/index.ts';
import {
  renderJobs,
  publishingJobs,
  userSettings,
  projects,
  assets,
  scenes,
  providerUsage,
} from '@/src/db/schema.ts';
import { and, eq } from 'drizzle-orm';
import { getServerEnvConfig } from '@/src/lib/env-config.ts';
import {
  encryptOAuthToken,
  downloadAndStoreExternalVideoToR2,
  validateSafeExternalUrl,
  readResponseBodyWithLimit,
  readJsonRequestBodyWithLimit,
  readJsonResponseWithLimit,
  uploadMediaBufferToR2,
  uploadMediaFileToR2,
  generateSignedMediaUrl,
  verifyStripeWebhookSignature,
} from '@/src/lib/crypto-and-storage.ts';
import { compileRealMp4MasterFromScenes } from '@/src/lib/media-compiler.ts';
import {
  enqueueCloudflareMasterRender,
  isCloudflareMasterRenderEnabled,
  syncCloudflareMasterRender,
} from '@/src/lib/cloudflare-master-render.ts';
import { pollJson2VideoRenderStatus } from '@/src/lib/invideo-upgrade-suite.ts';
import { getPlanById } from '@/src/lib/pricing-plans.ts';
import { getCachedStripePriceIdForPlan } from '@/src/lib/stripe-catalog.ts';
import { sendStudioEmailAlert } from '@/src/lib/provider-registry.ts';
import { assertProjectQualityGate, QualityGateError } from '@/src/lib/production-quality-gate.ts';
import {
  normalizeAudioBedPreset,
  normalizeCaptionStylePreset,
  normalizeSceneAudioControl,
  normalizeSceneMotionMode,
} from '@/src/lib/production-presets.ts';

/**
 * GET /api/render?jobId=123
 * Authenticated owner-verified render status endpoint:
 * - Refreshes signed download URL for completed renders
 * - Polls JSON2Video Cloud Render Farm when an externalRenderId is present and ingests finished MP4 into R2
 */
export async function GET(req: NextRequest) {
  try {
    const decoded = await verifyBearerToken(req.headers.get('authorization'));
    const { searchParams } = new URL(req.url);
    const jobId = Number(searchParams.get('jobId') || 0);
    if (!jobId) {
      return NextResponse.json({ error: 'jobId query parameter is required.' }, { status: 400 });
    }

    const [jobRecord] = await db
      .select()
      .from(renderJobs)
      .where(and(eq(renderJobs.id, jobId), eq(renderJobs.userUid, decoded.uid)));
    let job = jobRecord;

    if (!job) {
      return NextResponse.json({ error: 'Render job not found.' }, { status: 404 });
    }

    let cloudStatus: { status: string; videoUrl: string | null; message?: string } | null = null;
    if (
      job.externalRenderId &&
      !job.externalRenderId.startsWith('mp4_h264_') &&
      !job.externalRenderId.startsWith('mp4_worker_') &&
      !job.externalRenderId.startsWith('cloudflare_master_v1_')
    ) {
      cloudStatus = await pollJson2VideoRenderStatus(job.externalRenderId);
      if (cloudStatus.status === 'done' && cloudStatus.videoUrl) {
        const safeCheck = validateSafeExternalUrl(cloudStatus.videoUrl);
        if (safeCheck.valid) {
          const cloudKey = `renders/${decoded.uid}/project_${job.projectId}_json2video_${job.id}.mp4`;
          const uploaded = await downloadAndStoreExternalVideoToR2({
            sourceUrl: cloudStatus.videoUrl,
            objectKey: cloudKey,
            maxBytes: 512 * 1024 * 1024,
            timeoutMs: 120_000,
          });
          if (uploaded.sizeBytes > 1024) {
            const [updated] = await db
              .update(renderJobs)
              .set({
                status: 'completed',
                progress: 100,
                outputUrl: uploaded.signedUrl,
                r2ObjectKey: cloudKey,
                fileSizeBytes: uploaded.sizeBytes,
                videoCodec: 'h264/aac (json2video)',
                updatedAt: new Date(),
              })
              .where(eq(renderJobs.id, job.id))
              .returning();
            return NextResponse.json({
              renderJob: updated,
              signedDownloadUrl: uploaded.signedUrl,
              cloudStatus,
            });
          }
        }
      }
    }

    if (job.externalRenderId?.startsWith('cloudflare_master_v1_')) {
      job = await syncCloudflareMasterRender(job);
    }

    let freshSignedUrl = job.outputUrl;
    if (job.r2ObjectKey && job.status === 'completed') {
      const signed = await generateSignedMediaUrl({
        objectKey: job.r2ObjectKey,
        operation: 'get',
        contentType: 'video/mp4',
        expiresInSec: 3600,
      });
      freshSignedUrl = signed.signedUrl;
    }

    return NextResponse.json({
      renderJob: job,
      signedDownloadUrl: freshSignedUrl,
      cloudStatus,
    });
  } catch (error: unknown) {
    return toApiErrorResponse(error, 'Failed to inspect render job');
  }
}

export async function POST(req: NextRequest) {
  try {
    const cfg = getServerEnvConfig();
    const stripeSigHeader = req.headers.get('stripe-signature');

    // 1. Live Stripe Webhook Endpoint (POST /api/render with verified stripe-signature header)
    if (stripeSigHeader) {
      // Stripe webhook delivery is unauthenticated until its signature is checked.
      // Bound the raw body before buffering/parsing it to prevent oversized requests
      // from exhausting the web process.
      const webhookBody = await readResponseBodyWithLimit(
        new Response(req.body, { headers: req.headers }),
        1024 * 1024
      );
      if (!webhookBody) {
        return NextResponse.json(
          { error: 'Stripe webhook payload must be between 1 byte and 1 MB.' },
          { status: 413 }
        );
      }
      const rawBody = webhookBody.toString('utf8');
      const verification = verifyStripeWebhookSignature(
        rawBody,
        stripeSigHeader,
        cfg.stripe.webhookSecret
      );
      if (!verification.valid) {
        return NextResponse.json(
          { error: verification.reason || 'Invalid Stripe signature' },
          { status: 400 }
        );
      }

      const event = JSON.parse(rawBody);
      const eventId = String(event.id || '').trim();
      const eventType = String(event.type || '').trim();
      if (!eventId || !eventType) {
        return NextResponse.json(
          { error: 'Malformed Stripe webhook event payload (missing id or type).' },
          { status: 400 }
        );
      }

      const obj = event.data?.object || {};
      const targetUid = String(
        obj.client_reference_id ||
          obj.metadata?.userUid ||
          obj.subscription_details?.metadata?.userUid ||
          ''
      ).trim();

      if (!targetUid) {
        return NextResponse.json(
          { error: 'Stripe event is missing user identity (client_reference_id or metadata.userUid).' },
          { status: 400 }
        );
      }

      const targetPlanId = String(
        obj.metadata?.planId ||
          obj.metadata?.storyframe_plan_id ||
          obj.subscription_details?.metadata?.planId ||
          'draft_starter'
      );

      if (eventType === 'invoice.payment_failed') {
        await processVerifiedStripeWebhookEvent({
          eventId,
          eventType,
          targetUid,
          targetPlanId,
        });
        return NextResponse.json({
          received: true,
          verifiedWithStripeWebhookSecret: true,
          eventId,
          eventType,
          delinquencyGuardActive: true,
          note: 'Payment failure recorded; existing Cloud SQL scene checkpoints preserved.',
        });
      }

      const result = await processVerifiedStripeWebhookEvent({
        eventId,
        eventType,
        targetUid,
        targetPlanId,
      });

      if (!result.userFound) {
        return NextResponse.json(
          { error: `Unknown user profile for Stripe webhook UID "${targetUid}".` },
          { status: 404 }
        );
      }

      return NextResponse.json({
        received: true,
        duplicate: result.duplicate,
        verifiedWithStripeWebhookSecret: true,
        eventId,
        eventType,
        planActivated: result.planActivated,
        trackActivated: result.trackActivated,
        creditsAdded: result.creditsAdded,
        profile: result.profile,
      });
    }

    // All non-webhook actions require a verified Firebase Auth ID token
    const decoded = await verifyBearerToken(req.headers.get('authorization'));
    const parsedBody = await readJsonRequestBodyWithLimit(req, 1048576);
    if (!parsedBody.ok) {
      return NextResponse.json({ error: parsedBody.error }, { status: parsedBody.status });
    }
    const body = parsedBody.body;
    const action = String(body.action || 'create_render');

    if (action === 'simulate_stripe_webhook') {
      return NextResponse.json(
        {
          error:
            'Simulated Stripe webhooks are disabled in production. Credits and plans can only be updated by verified Stripe webhook deliveries.',
        },
        { status: 403 }
      );
    }

    if (action === 'create_render' || action === 'render_master') {
      enforceRateLimit({
        userUid: decoded.uid,
        bucket: 'render_master',
        maxRequests: 6,
        windowMs: 60_000,
        label: 'master MP4 render',
      });

      const projectId = Number(body.projectId);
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
          const cloudflareMasterEnabled = isCloudflareMasterRenderEnabled();
          const rendererRequestId = cloudflareMasterEnabled
            ? randomUUID().replace(/-/g, '')
            : null;
          const creditsRequired = estimateOperationCreditCost({ operation: 'render_master' });
          const ledger = await checkAndDeductCredits({
            userUid: decoded.uid,
            creditsRequired,
            operationType: 'render_master',
            operationLabel: 'Master MP4 Render Export',
            projectId,
            metadata: {
              resolution: body.resolution || '720p',
              aspectRatio: body.aspectRatio || '9:16',
              ...(rendererRequestId ? { rendererRequestId } : {}),
            },
          });

          try {
            const [projectRow] = await db
              .select({
                creativeBriefJson: projects.creativeBriefJson,
                timelineStateJson: projects.timelineStateJson,
                aspectRatio: projects.aspectRatio,
                targetDurationSec: projects.targetDurationSec,
              })
              .from(projects)
              .where(eq(projects.id, projectId))
              .limit(1);
            const brief = (projectRow?.creativeBriefJson || {}) as {
              globalStyle?: import('@/src/lib/script-sanitizer-and-bible.ts').GlobalStyleBible;
              sceneAudioCues?: Array<{ sceneNumber: number; audioCue: string }>;
            };
            const timelineState = (projectRow?.timelineStateJson || {}) as {
              renderPreferences?: {
                captionStyle?: string;
                audioBedPreset?: string;
                sceneMotionMode?: string;
              };
              sceneAudioControls?: Record<string, unknown>;
            };
            const sceneAudioControls = timelineState.sceneAudioControls || {};
            const resolvedCaptionStyle = normalizeCaptionStylePreset(
              body.captionStyle ?? timelineState.renderPreferences?.captionStyle
            );
            const resolvedAudioBedPreset = normalizeAudioBedPreset(
              body.audioBedPreset ?? timelineState.renderPreferences?.audioBedPreset
            );
            const resolvedMotionMode = normalizeSceneMotionMode(
              body.sceneMotionMode ?? timelineState.renderPreferences?.sceneMotionMode
            );
            const cueMap = new Map<number, string>(
              (brief.sceneAudioCues || []).map((c) => [c.sceneNumber, c.audioCue])
            );

            const projectScenes = await db
              .select()
              .from(scenes)
              .where(eq(scenes.projectId, projectId));
            const renewedProjectScenes = await refreshStoredSceneVideoClipUrls(
              decoded.uid,
              projectScenes
            );
            const sortedScenes = [...renewedProjectScenes].sort(
              (a, b) => a.sceneNumber - b.sceneNumber
            );

            const targetAspect = String(body.aspectRatio || projectRow?.aspectRatio || '16:9');

            // Cloudflare is an opt-in renderer. The existing Render compiler remains the
            // default and automatic fallback when the project's media is not in story-frames.
            if (rendererRequestId) {
              const normalizedControls = Object.fromEntries(
                sortedScenes.map((scene) => [
                  String(scene.id),
                  normalizeSceneAudioControl(sceneAudioControls[String(scene.id)]),
                ])
              );
              const queuedJobValues = {
                userUid: decoded.uid,
                projectId,
                renderProvider: 'cloudflare_h264_master_compiler',
                externalRenderId: `cloudflare_master_v1_${rendererRequestId}_${sortedScenes.length}`,
                resolution: String(body.resolution || '720p'),
                aspectRatio: targetAspect,
                format: 'mp4',
                status: 'queued',
                progress: 5,
                durationSec: sortedScenes.reduce(
                  (sum, scene) => sum + Number(scene.durationSec || 0),
                  0
                ),
              };
              const [queuedJob] = await db
                .insert(renderJobs)
                .values(queuedJobValues)
                .returning();

              try {
                const cloudflareResult = await enqueueCloudflareMasterRender({
                  requestId: rendererRequestId,
                  projectId,
                  scenes: sortedScenes,
                  globalStyle: brief.globalStyle || null,
                  aspectRatio: targetAspect,
                  resolution: String(body.resolution || '720p'),
                  targetDurationSec: Number(body.targetDurationSec || projectRow?.targetDurationSec || 60),
                  captionStyle: resolvedCaptionStyle,
                  audioBedPreset: resolvedAudioBedPreset,
                  sceneMotionMode: resolvedMotionMode,
                  enableMusicBed: body.enableMusicBed !== false,
                  burnSubtitles: body.burnSubtitles !== false,
                  sceneAudioCues: brief.sceneAudioCues || [],
                  sceneAudioControls: normalizedControls,
                });

                if (cloudflareResult) {
                  await db
                    .update(projects)
                    .set({
                      timelineStateJson: {
                        ...timelineState,
                        renderPreferences: {
                          captionStyle: resolvedCaptionStyle,
                          audioBedPreset: resolvedAudioBedPreset,
                          sceneMotionMode: resolvedMotionMode,
                        },
                        sceneAudioControls,
                      },
                      status: 'rendering',
                      progress: 95,
                      updatedAt: new Date(),
                    })
                    .where(eq(projects.id, projectId))
                    .catch((error) => {
                      // Finalization will also set project status; dispatch acceptance must
                      // not be converted into a credit-refunded failure by this write.
                      console.error(
                        '[render] Cloudflare job accepted; project status update deferred:',
                        error instanceof Error ? error.message : String(error)
                      );
                    });

                  return NextResponse.json({
                    renderJob: queuedJob,
                    renderer: 'cloudflare',
                    queued: true,
                    rendererStatus: cloudflareResult.response.status || 'pending',
                    creditsDeducted: ledger.creditsDeducted,
                    creditsRemaining: ledger.balanceAfter,
                    message: 'Master render accepted. Poll the render job for completion.',
                  }, { status: 202 });
                }

                // The manifest could not safely use the Cloudflare R2 input contract.
                // Remove the unused placeholder and continue through the established Render compiler.
                await db.delete(renderJobs).where(eq(renderJobs.id, queuedJob.id));
              } catch (dispatchError) {
                await db
                  .update(renderJobs)
                  .set({
                    status: 'failed',
                    progress: 100,
                    errorInfo: dispatchError instanceof Error
                      ? dispatchError.message.slice(0, 1000)
                      : 'Cloudflare renderer dispatch failed',
                    updatedAt: new Date(),
                  })
                  .where(eq(renderJobs.id, queuedJob.id));
                throw dispatchError;
              }
            }

            // Compile a genuine, ffprobe-verified H.264 High Profile (30fps) / 48kHz AAC MP4 master binary
            const compiled = await compileRealMp4MasterFromScenes({
              outputMode: 'file',
              scenes: sortedScenes.map((s) => {
                const audioCtrl = normalizeSceneAudioControl(sceneAudioControls[String(s.id)]);
                return {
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
                  audioCue: cueMap.get(s.sceneNumber) || '',
                  captionCues: Array.isArray(s.captionCuesJson)
                    ? (s.captionCuesJson as Array<{ startSec: number; endSec: number; text: string }>)
                    : null,
                  cameraMovement: s.cameraMovement,
                  transitionType: s.transitionType,
                  textOverlay: s.textOverlay,
                  imageUrl: s.imageUrl,
                  videoClipUrl: s.videoClipUrl,
                  audioClipUrl: s.audioClipUrl,
                  voicePace: audioCtrl.voicePace,
                  pauseAfterSec: audioCtrl.pauseAfterSec,
                  voiceEnergy: audioCtrl.voiceEnergy,
                };
              }),
              aspectRatio: targetAspect,
              resolution: String(body.resolution || '720p'),
              fps: 30,
              targetDurationSec: Number(body.targetDurationSec || projectRow?.targetDurationSec || 60),
              globalStyle: brief.globalStyle || null,
              enableMusicBed: body.enableMusicBed !== false,
              burnSubtitles: body.burnSubtitles !== false,
              captionStyle: resolvedCaptionStyle,
              audioBedPreset: resolvedAudioBedPreset,
            });

            const renderProvider = 'ffmpeg_h264_master_compiler';
            const r2ObjectKey = `projects/${projectId}/exports/render_${Date.now()}.mp4`;

            const r2Upload = await uploadMediaFileToR2({
              objectKey: r2ObjectKey,
              filePath: compiled.mp4FilePath,
              sizeBytes: compiled.fileSizeBytes,
              contentType: 'video/mp4',
            }).finally(() => compiled.cleanup());

            const [job] = await db
              .insert(renderJobs)
              .values({
                userUid: decoded.uid,
                projectId,
                renderProvider,
                resolution: `${compiled.width}x${compiled.height}`,
                aspectRatio: targetAspect,
                format: 'mp4',
                status: 'completed',
                progress: 100,
                outputUrl: r2Upload.signedUrl,
                r2ObjectKey,
                durationSec: compiled.durationSec,
                fileSizeBytes: compiled.fileSizeBytes,
                videoCodec: `${compiled.videoCodec}/${compiled.audioCodec}`,
              })
              .returning();

            await db.insert(assets).values({
              userUid: decoded.uid,
              projectId,
              title: `Compiled Master MP4 #RND-${job.id} (${compiled.width}x${compiled.height} · ${compiled.videoCodec.toUpperCase()})`,
              assetType: 'video',
              storageProvider: r2Upload.storageProvider,
              objectKey: r2ObjectKey,
              mediaUrl: r2Upload.signedUrl,
              mimeType: 'video/mp4',
              aspectRatio: String(body.aspectRatio || '16:9'),
              durationSec: compiled.durationSec,
              sizeBytes: compiled.fileSizeBytes,
              promptUsed: `FFmpeg H.264/AAC Master Render (${compiled.sceneCount} scenes, ${compiled.durationSec}s)`,
              providerName: renderProvider,
            });

            await db
              .update(projects)
              .set({
                finalVideoUrl: r2Upload.signedUrl,
                timelineStateJson: {
                  ...timelineState,
                  renderPreferences: {
                    captionStyle: resolvedCaptionStyle,
                    audioBedPreset: resolvedAudioBedPreset,
                    sceneMotionMode: resolvedMotionMode,
                  },
                  sceneAudioControls,
                },
                status: 'completed',
                progress: 100,
                updatedAt: new Date(),
              })
              .where(eq(projects.id, projectId));

            // Dispatch live Resend completion alert when user has email notifications enabled
            let emailAlertSent = false;
            if (decoded.email) {
              const [prefs] = await db
                .select({ emailNotifications: userSettings.emailNotifications })
                .from(userSettings)
                .where(eq(userSettings.userUid, decoded.uid))
                .limit(1);
              if (prefs?.emailNotifications !== false) {
                const emailRes = await sendStudioEmailAlert({
                  toEmail: decoded.email,
                  subject: `StoryFrame Render #RND-${job.id} Ready (${compiled.width}x${compiled.height} MP4)`,
                  html: `<p>Your H.264/AAC Master MP4 (<strong>#RND-${job.id}</strong>) finished compiling (${compiled.sceneCount} scenes, ${compiled.durationSec}s, ${(compiled.fileSizeBytes / (1024 * 1024)).toFixed(2)} MB) and is stored in <code>${r2Upload.bucketName}</code>.</p><p>Open StoryFrame AI Rendering Queue to download or publish your master.</p>`,
                });
                emailAlertSent = emailRes.sent;
                if (emailRes.sent) {
                  await db.insert(providerUsage).values({
                    userUid: decoded.uid,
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

            return NextResponse.json({
              renderJob: job,
              signedDownloadUrl: r2Upload.signedUrl,
              uploadedToR2: r2Upload.uploadedToR2,
              storageProvider: r2Upload.storageProvider,
              r2BucketName: r2Upload.bucketName,
              fileSizeBytes: compiled.fileSizeBytes,
              videoCodec: `${compiled.videoCodec}/${compiled.audioCodec}`,
              durationSec: compiled.durationSec,
              exactDurationSec: compiled.exactDurationSec,
              qaReport: compiled.qaReport,
              emailAlertSent,
              creditsDeducted: ledger.creditsDeducted,
              creditsRemaining: ledger.balanceAfter,
            });
          } catch (renderError) {
            await refundCreditsOnFailure({
              userUid: decoded.uid,
              creditsToRefund: ledger.creditsDeducted,
              operationType: 'render_master',
              projectId,
              reason: renderError instanceof Error ? renderError.message : 'Master MP4 render failed',
            });
            throw renderError;
          }
        },
      });
    }

    if (action === 'create_publish_job') {
      const projectId = Number(body.projectId);
      if (!projectId || !(await verifyProjectOwnership(projectId, decoded.uid))) {
        throw new ForbiddenError('You do not have permission to publish this project.');
      }
      await assertProjectQualityGate(projectId);

      const [currentSettings] = await db
        .select()
        .from(userSettings)
        .where(eq(userSettings.userUid, decoded.uid));

      const hasSavedOAuthToken = Boolean(currentSettings?.encryptedYoutubeToken);
      const isYoutubeReady = cfg.youtube.configured && hasSavedOAuthToken;
      const platform = String(body.platform || 'YouTube');
      const status = isYoutubeReady ? 'ready_for_upload' : 'blocked_oauth';
      const errorMessage = isYoutubeReady
        ? null
        : 'Connect your YouTube Channel via Google OAuth before publishing.';

      const [pubJob] = await db
        .insert(publishingJobs)
        .values({
          userUid: decoded.uid,
          projectId,
          platform,
          title: String(body.title || 'StoryFrame Production Export'),
          description: String(body.description || ''),
          tagsJson: body.tags || ['StoryFrameAI', 'AutonomousStudio'],
          privacyStatus: body.privacyStatus || 'private',
          status,
          publishedUrl: null,
          errorMessage,
        })
        .returning();

      return NextResponse.json({
        publishingJob: pubJob,
        youtubeConfigured: isYoutubeReady,
        oauthTokenStored: hasSavedOAuthToken,
        blockerNote: errorMessage || undefined,
      });
    }

    if (action === 'update_settings') {
      if (body.externalWebhookUrl) {
        const check = validateSafeExternalUrl(String(body.externalWebhookUrl));
        if (!check.valid) {
          return NextResponse.json({ error: check.reason }, { status: 400 });
        }
      }

      const encryptedToken = body.youtubeOAuthToken
        ? encryptOAuthToken(String(body.youtubeOAuthToken))
        : undefined;

      const [updated] = await db
        .update(userSettings)
        .set({
          defaultQualityTier: body.defaultQualityTier || 'fast_preview',
          defaultAspectRatio: body.defaultAspectRatio || '16:9',
          maxBudgetPerProjectUsd: Number(body.maxBudgetPerProjectUsd ?? 15.0),
          maxConcurrency: Number(body.maxConcurrency ?? 4),
          preferredTextProvider: body.preferredTextProvider || 'auto',
          preferredImageProvider: body.preferredImageProvider || 'auto',
          preferredVideoProvider: body.preferredVideoProvider || 'auto',
          preferredVoiceProvider: body.preferredVoiceProvider || 'auto',
          emailNotifications: Boolean(body.emailNotifications ?? true),
          ...(encryptedToken ? { encryptedYoutubeToken: encryptedToken } : {}),
          updatedAt: new Date(),
        })
        .where(eq(userSettings.userUid, decoded.uid))
        .returning();

      return NextResponse.json({ settings: updated, youtubeTokenEncrypted: Boolean(encryptedToken) });
    }

    // Create a Stripe Checkout Session ONLY — never grant plan tier or credits before payment completes!
    if (action === 'switch_plan_tier' || action === 'create_checkout_session') {
      enforceRateLimit({
        userUid: decoded.uid,
        bucket: 'stripe_checkout',
        maxRequests: 10,
        windowMs: 60_000,
        label: 'billing checkout',
      });
      const targetPlanId = String(body.planId || 'draft_pro');
      const selectedPlan = getPlanById(targetPlanId);

      if (!cfg.stripe.configured || !cfg.stripe.secretKey) {
        return NextResponse.json(
          {
            error:
              'Stripe billing is not configured on the server. Set STRIPE_SECRET_KEY and STRIPE_PUBLISHABLE_KEY to accept upgrades.',
          },
          { status: 503 }
        );
      }

      const syncedPriceId = getCachedStripePriceIdForPlan(selectedPlan.id);
      const params = new URLSearchParams();
      params.append('mode', 'subscription');
      params.append('client_reference_id', decoded.uid);
      if (decoded.email) {
        params.append('customer_email', decoded.email);
      }
      params.append('success_url', `${cfg.appUrl}?billing_upgrade=success&plan=${selectedPlan.id}`);
      params.append('cancel_url', `${cfg.appUrl}?billing_upgrade=cancelled`);
      params.append('metadata[userUid]', decoded.uid);
      params.append('metadata[planId]', selectedPlan.id);
      params.append('metadata[trackId]', selectedPlan.trackId);
      params.append('metadata[credits]', String(selectedPlan.credits));
      params.append('metadata[scenesIncluded]', String(selectedPlan.scenesIncluded));
      params.append('metadata[costPerSceneUsd]', selectedPlan.costPerSceneUsd.toFixed(2));
      params.append('subscription_data[metadata][userUid]', decoded.uid);
      params.append('subscription_data[metadata][planId]', selectedPlan.id);
      params.append('subscription_data[metadata][trackId]', selectedPlan.trackId);
      params.append('subscription_data[metadata][credits]', String(selectedPlan.credits));

      if (syncedPriceId) {
        params.append('line_items[0][price]', syncedPriceId);
        params.append('line_items[0][quantity]', '1');
      } else {
        params.append('line_items[0][price_data][currency]', 'usd');
        params.append(
          'line_items[0][price_data][product_data][name]',
          `StoryFrame AI — ${selectedPlan.name}`
        );
        params.append(
          'line_items[0][price_data][product_data][description]',
          `${selectedPlan.credits.toLocaleString()} monthly credits (${selectedPlan.scenesIncluded} scenes @ $${selectedPlan.costPerSceneUsd.toFixed(2)}/scene · ${selectedPlan.profitMarginPct}% margin)`
        );
        params.append(
          'line_items[0][price_data][unit_amount]',
          String(selectedPlan.priceMonthlyUsd * 100)
        );
        params.append('line_items[0][price_data][recurring][interval]', 'month');
        params.append('line_items[0][quantity]', '1');
      }

      const stripeRes = await fetch('https://api.stripe.com/v1/checkout/sessions', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${cfg.stripe.secretKey}`,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: params.toString(),
      });

      const sessionData = await readJsonResponseWithLimit<any>(stripeRes, 256 * 1024) ?? {};
      if (!stripeRes.ok || !sessionData.url) {
        return NextResponse.json(
          {
            error:
              sessionData.error?.message ||
              'Failed to create Stripe Checkout session. Please verify your Stripe account configuration.',
          },
          { status: 502 }
        );
      }

      return NextResponse.json({
        checkoutSessionId: sessionData.id,
        stripeCheckoutUrl: sessionData.url,
        selectedPlan,
        paymentRequired: true,
        note: 'Complete payment in Stripe Checkout. Your plan and credits will activate automatically once Stripe confirms payment via webhook.',
      });
    }

    if (action === 'create_billing_portal_session') {
      enforceRateLimit({
        userUid: decoded.uid,
        bucket: 'stripe_billing_portal',
        maxRequests: 10,
        windowMs: 60_000,
        label: 'billing portal',
      });

      if (!cfg.stripe.configured || !cfg.stripe.secretKey) {
        return NextResponse.json(
          { error: 'Stripe billing portal is not configured on the server.' },
          { status: 503 }
        );
      }

      const email = (decoded.email || '').trim();
      if (!email) {
        return NextResponse.json(
          { error: 'A verified email address is required to open the Stripe Billing Portal.' },
          { status: 400 }
        );
      }

      const customerLookupRes = await fetch(
        `https://api.stripe.com/v1/customers?email=${encodeURIComponent(email)}&limit=1`,
        {
          headers: { Authorization: `Bearer ${cfg.stripe.secretKey}` },
          signal: AbortSignal.timeout(10000),
        }
      );
      const customerData = await readJsonResponseWithLimit<any>(customerLookupRes, 256 * 1024) ?? {};
      const customerId = customerData?.data?.[0]?.id;

      if (!customerLookupRes.ok || !customerId) {
        return NextResponse.json(
          {
            error:
              'No active Stripe billing profile was found for your account yet. Start a subscription below first to manage invoices and payment methods.',
          },
          { status: 404 }
        );
      }

      const portalParams = new URLSearchParams();
      portalParams.append('customer', customerId);
      portalParams.append('return_url', `${cfg.appUrl}?billing_portal=returned`);

      const portalRes = await fetch('https://api.stripe.com/v1/billing_portal/sessions', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${cfg.stripe.secretKey}`,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: portalParams.toString(),
        signal: AbortSignal.timeout(10000),
      });
      const portalData = await readJsonResponseWithLimit<any>(portalRes, 256 * 1024) ?? {};

      if (!portalRes.ok || !portalData.url) {
        return NextResponse.json(
          {
            error:
              portalData.error?.message ||
              'Unable to open Stripe Billing Portal. Verify that the Stripe Customer Portal is enabled in your Stripe Dashboard.',
          },
          { status: 502 }
        );
      }

      return NextResponse.json({
        billingPortalUrl: portalData.url,
      });
    }

    return NextResponse.json({ error: 'Unknown action' }, { status: 400 });
  } catch (error: unknown) {
    if (error instanceof QualityGateError) {
      return NextResponse.json(
        { error: error.message, code: 'QUALITY_GATE_FAILED', qualityGate: error.report },
        { status: 409 }
      );
    }
    return toApiErrorResponse(error, 'Render/billing operation failed');
  }
}
