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
  processVerifiedStripeWebhookEvent,
  refundCreditsOnFailure,
} from '@/src/lib/credit-ledger.ts';
import { enforceRateLimit } from '@/src/lib/rate-limit.ts';
import { db } from '@/src/db/index.ts';
import { renderJobs, publishingJobs, userSettings, projects } from '@/src/db/schema.ts';
import { and, eq, inArray } from 'drizzle-orm';
import { getServerEnvConfig } from '@/src/lib/env-config.ts';
import {
  encryptOAuthToken,
  validateSafeExternalUrl,
  uploadMediaBufferToR2,
  generateSignedMediaUrl,
  verifyStripeWebhookSignature,
} from '@/src/lib/crypto-and-storage.ts';
import { pollJson2VideoRenderStatus } from '@/src/lib/invideo-upgrade-suite.ts';
import { enqueueRenderJob } from '@/src/lib/render-worker.ts';
import type { RenderJobInput } from '@/src/lib/render-job-input.ts';
import { getPlanById } from '@/src/lib/pricing-plans.ts';
import { resolveStripePriceIdForPlan } from '@/src/lib/stripe-catalog.ts';
import {
  findCompletedProductionRender,
  inspectProjectProductionReadiness,
} from '@/src/lib/production-readiness.ts';

export const maxDuration = 3600;

const ALLOWED_PUBLISH_PLATFORMS = [
  'YouTube',
  'YouTube Shorts',
  'TikTok',
  'Instagram Reels',
  'X',
  'Farcaster',
];

/** Removes internal queue data (email, credit amount) from API responses. */
function toPublicRenderJob<T extends { inputJson?: unknown }>(job: T): Omit<T, 'inputJson'> {
  const { inputJson, ...publicJob } = job;
  void inputJson;
  return publicJob;
}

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

    const [job] = await db
      .select()
      .from(renderJobs)
      .where(and(eq(renderJobs.id, jobId), eq(renderJobs.userUid, decoded.uid)));

    if (!job) {
      return NextResponse.json({ error: 'Render job not found.' }, { status: 404 });
    }

    let cloudStatus: { status: string; videoUrl: string | null; message?: string } | null = null;
    if (
      job.externalRenderId &&
      !job.inputJson &&
      !job.externalRenderId.startsWith('mp4_h264_') &&
      !job.externalRenderId.startsWith('mp4_worker_')
    ) {
      cloudStatus = await pollJson2VideoRenderStatus(job.externalRenderId);
      if (cloudStatus.status === 'done' && cloudStatus.videoUrl) {
        const safeCheck = validateSafeExternalUrl(cloudStatus.videoUrl);
        if (safeCheck.valid) {
          const dlRes = await fetch(cloudStatus.videoUrl, { signal: AbortSignal.timeout(15000) });
          if (dlRes.ok) {
            const arrBuf = await dlRes.arrayBuffer();
            if (arrBuf.byteLength > 1024) {
              const cloudKey = `renders/${decoded.uid}/project_${job.projectId}_json2video_${job.id}.mp4`;
              const uploaded = await uploadMediaBufferToR2({
                objectKey: cloudKey,
                body: Buffer.from(arrBuf),
                contentType: 'video/mp4',
              });
              const [updated] = await db
                .update(renderJobs)
                .set({
                  status: 'completed',
                  progress: 100,
                  outputUrl: uploaded.signedUrl,
                  r2ObjectKey: cloudKey,
                  fileSizeBytes: arrBuf.byteLength,
                  videoCodec: 'h264/aac (json2video)',
                  updatedAt: new Date(),
                })
                .where(eq(renderJobs.id, job.id))
                .returning();
              return NextResponse.json({
                renderJob: toPublicRenderJob(updated),
                signedDownloadUrl: uploaded.signedUrl,
                cloudStatus,
              });
            }
          }
        }
      }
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
      renderJob: toPublicRenderJob(job),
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
      const rawBody = await req.text();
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
        // Acknowledge unknown profiles so Stripe stops retrying the same event forever.
        return NextResponse.json({
          received: true,
          ignored: true,
          reason: `No user profile matches Stripe webhook UID "${targetUid}".`,
        });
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
    const body = await req.json();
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

      const preview = body.preview === true;
      if (!preview) {
        const readiness = await inspectProjectProductionReadiness(projectId);
        if (!readiness.ready) {
          const firstBlockers = readiness.blockers.slice(0, 4).join(' ');
          const extra =
            readiness.blockers.length > 4
              ? ` ${readiness.blockers.length - 4} more scene(s) need attention.`
              : '';
          return NextResponse.json(
            {
              error: `Production render blocked. ${firstBlockers}${extra}`,
              readiness,
            },
            { status: 409 }
          );
        }
      }

      const [activeRender] = await db
        .select({ id: renderJobs.id })
        .from(renderJobs)
        .where(
          and(
            eq(renderJobs.projectId, projectId),
            inArray(renderJobs.status, ['queued', 'rendering'])
          )
        )
        .limit(1);
      if (activeRender) {
        return NextResponse.json(
          {
            error: `Render #RND-${activeRender.id} is already queued or running for this project.`,
          },
          { status: 409 }
        );
      }

      const aspectRatio = String(body.aspectRatio || '16:9');
      const resolution = String(body.resolution || '720p');
      const [projectRows, brandSettings] = await Promise.all([
        db
          .select({ title: projects.title, targetDurationSec: projects.targetDurationSec })
          .from(projects)
          .where(eq(projects.id, projectId))
          .limit(1),
        db
          .select({ brandKitJson: userSettings.brandKitJson })
          .from(userSettings)
          .where(eq(userSettings.userUid, decoded.uid))
          .limit(1),
      ]);
      const savedBrand = (brandSettings[0]?.brandKitJson || {}) as {
        captionPreset?: string;
        primaryAccentHex?: string;
        secondaryAccentHex?: string;
      };

      const creditsRequired = estimateOperationCreditCost({ operation: 'render_master' });
      const ledger = await checkAndDeductCredits({
        userUid: decoded.uid,
        creditsRequired,
        operationType: 'render_master',
        operationLabel: 'Master MP4 Render Export',
        projectId,
        metadata: { resolution, aspectRatio },
      });

      try {
        const jobInput: RenderJobInput = {
          version: 1,
          kind: 'master',
          userUid: decoded.uid,
          userEmail: decoded.email || `${decoded.uid}@users.storyframe.studio`,
          projectId,
          projectTitle: String(
            body.projectTitle || projectRows[0]?.title || `Project #${projectId}`
          ),
          aspectRatio,
          resolution,
          fps: 24,
          durationSec: Number(body.durationSec || projectRows[0]?.targetDurationSec || 60),
          brandStyle: savedBrand,
          creditsDeducted: ledger.creditsDeducted,
          operationType: 'render_master',
          skipLiveApis: true,
          allowPlaceholderMedia: preview,
        };

        const job = await enqueueRenderJob(jobInput);

        return NextResponse.json(
          {
            queued: true,
            renderJob: toPublicRenderJob(job),
            statusUrl: `/api/render?jobId=${job.id}`,
            creditsDeducted: ledger.creditsDeducted,
            creditsRemaining: ledger.balanceAfter,
          },
          { status: 202 }
        );
      } catch (queueError) {
        await refundCreditsOnFailure({
          userUid: decoded.uid,
          creditsToRefund: ledger.creditsDeducted,
          operationType: 'render_master',
          projectId,
          reason:
            queueError instanceof Error ? queueError.message : 'Master render could not be queued',
        });
        throw queueError;
      }
    }

    if (action === 'create_publish_job') {
      const projectId = Number(body.projectId);
      if (!projectId || !(await verifyProjectOwnership(projectId, decoded.uid))) {
        throw new ForbiddenError('You do not have permission to publish this project.');
      }

      const [readiness, completedRender] = await Promise.all([
        inspectProjectProductionReadiness(projectId),
        findCompletedProductionRender(projectId),
      ]);
      if (!readiness.ready) {
        return NextResponse.json(
          {
            error: `Publishing blocked. ${readiness.blockers.slice(0, 4).join(' ')}`,
            readiness,
          },
          { status: 409 }
        );
      }
      if (!completedRender) {
        return NextResponse.json(
          { error: 'Publishing blocked. Render the master MP4 first.' },
          { status: 409 }
        );
      }
      const [currentProject] = await db
        .select({ status: projects.status })
        .from(projects)
        .where(eq(projects.id, projectId))
        .limit(1);
      if (currentProject?.status !== 'completed') {
        return NextResponse.json(
          {
            error:
              'Publishing blocked. The scenes changed after the last render. Render the current master MP4 first.',
          },
          { status: 409 }
        );
      }

      const [currentSettings] = await db
        .select()
        .from(userSettings)
        .where(eq(userSettings.userUid, decoded.uid));

      const hasSavedOAuthToken = Boolean(currentSettings?.encryptedYoutubeToken);
      // Upload only needs the OAuth client + a saved token; GOOGLE_YOUTUBE_API_KEY is for read/analytics.
      const isYoutubeReady = Boolean(
        cfg.youtube.clientId && cfg.youtube.clientSecret && hasSavedOAuthToken
      );
      const requestedPlatform = String(body.platform || 'YouTube');
      const platform = ALLOWED_PUBLISH_PLATFORMS.includes(requestedPlatform)
        ? requestedPlatform
        : 'YouTube';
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
          subtitlesSrt: String(body.subtitlesSrt || ''),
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

      const patch: Partial<typeof userSettings.$inferInsert> = { updatedAt: new Date() };
      if (typeof body.defaultQualityTier === 'string') {
        if (!['fast_preview', 'standard', 'high_quality'].includes(body.defaultQualityTier)) {
          return NextResponse.json({ error: 'Invalid defaultQualityTier.' }, { status: 400 });
        }
        patch.defaultQualityTier = body.defaultQualityTier;
      }
      if (typeof body.defaultAspectRatio === 'string') {
        if (!['9:16', '1:1', '16:9'].includes(body.defaultAspectRatio)) {
          return NextResponse.json({ error: 'Invalid defaultAspectRatio.' }, { status: 400 });
        }
        patch.defaultAspectRatio = body.defaultAspectRatio;
      }
      if (body.maxBudgetPerProjectUsd !== undefined) {
        const budget = Number(body.maxBudgetPerProjectUsd);
        if (!Number.isFinite(budget) || budget < 0 || budget > 10000) {
          return NextResponse.json({ error: 'Invalid maxBudgetPerProjectUsd.' }, { status: 400 });
        }
        patch.maxBudgetPerProjectUsd = budget;
      }
      if (body.maxConcurrency !== undefined) {
        const concurrency = Number(body.maxConcurrency);
        if (!Number.isFinite(concurrency) || concurrency < 1 || concurrency > 16) {
          return NextResponse.json({ error: 'maxConcurrency must be between 1 and 16.' }, { status: 400 });
        }
        patch.maxConcurrency = Math.round(concurrency);
      }
      for (const key of [
        'preferredTextProvider',
        'preferredImageProvider',
        'preferredVideoProvider',
        'preferredVoiceProvider',
      ] as const) {
        if (typeof body[key] === 'string') patch[key] = body[key];
      }
      if (typeof body.emailNotifications === 'boolean') {
        patch.emailNotifications = body.emailNotifications;
      }
      if (encryptedToken) patch.encryptedYoutubeToken = encryptedToken;

      const [updated] = await db
        .update(userSettings)
        .set(patch)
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

      const syncedPriceId = await resolveStripePriceIdForPlan(selectedPlan.id);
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

      const sessionData = await stripeRes.json().catch(() => ({}));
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
      const customerData = await customerLookupRes.json().catch(() => ({}));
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
      const portalData = await portalRes.json().catch(() => ({}));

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
    return toApiErrorResponse(error, 'Render/billing operation failed');
  }
}
