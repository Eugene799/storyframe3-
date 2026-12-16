import { NextResponse } from 'next/server';
import { and, eq, inArray } from 'drizzle-orm';
import { ForbiddenError } from './firebase-admin.ts';
import { verifyProjectOwnership } from './studio-repository.ts';
import {
  checkAndDeductCredits,
  estimateOperationCreditCost,
  refundCreditsOnFailure,
} from './credit-ledger.ts';
import { db } from '../db/index.ts';
import { projects, publishingJobs, renderJobs, userSettings } from '../db/schema.ts';
import { getServerEnvConfig } from './env-config.ts';
import { enforceRateLimit } from './rate-limit.ts';
import { enqueueRenderJob } from './render-worker.ts';
import type { RenderJobInput } from './render-job-input.ts';
import {
  findCompletedProductionRender,
  inspectProjectProductionReadiness,
  type ProjectProductionReadiness,
} from './production-readiness.ts';

const ALLOWED_PUBLISH_PLATFORMS = [
  'YouTube',
  'YouTube Shorts',
  'TikTok',
  'Instagram Reels',
  'X',
  'Farcaster',
];

export interface AuthenticatedRouteUser {
  uid: string;
  email?: string;
}

export function toPublicRenderJob<T extends { inputJson?: unknown }>(job: T): Omit<T, 'inputJson'> {
  const { inputJson, ...publicJob } = job;
  void inputJson;
  return publicJob;
}

function blockedByReadiness(message: string, readiness: ProjectProductionReadiness) {
  return NextResponse.json(
    {
      error: `${message} ${readiness.blockers.join(' ')}`,
      blockers: readiness.blockers,
      readiness,
    },
    { status: 409 }
  );
}

/**
 * Creates a master render after the production media gate. The HTTP route and
 * the PostgreSQL CI job call this same ownership, readiness, credit, and queue
 * code.
 */
export async function createRenderJobForUser(params: {
  decoded: AuthenticatedRouteUser;
  body: Record<string, unknown>;
}): Promise<NextResponse> {
  const { decoded, body } = params;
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
      return blockedByReadiness('Production render blocked.', readiness);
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
      projectTitle: String(body.projectTitle || projectRows[0]?.title || `Project #${projectId}`),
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

/**
 * Creates a publishing job after the production gate and a current completed
 * render. The HTTP route and the PostgreSQL CI job call this same code.
 */
export async function createPublishJobForUser(params: {
  decoded: AuthenticatedRouteUser;
  body: Record<string, unknown>;
}): Promise<NextResponse> {
  const { decoded, body } = params;
  const projectId = Number(body.projectId);
  if (!projectId || !(await verifyProjectOwnership(projectId, decoded.uid))) {
    throw new ForbiddenError('You do not have permission to publish this project.');
  }

  const [readiness, completedRender] = await Promise.all([
    inspectProjectProductionReadiness(projectId),
    findCompletedProductionRender(projectId),
  ]);
  if (!readiness.ready) {
    return blockedByReadiness('Publishing blocked.', readiness);
  }
  if (!completedRender) {
    return NextResponse.json(
      {
        error:
          'Publishing blocked. Render the current master MP4 first. A scene edit makes the old render stale.',
      },
      { status: 409 }
    );
  }

  const cfg = getServerEnvConfig();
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
      tagsJson: Array.isArray(body.tags) ? body.tags : ['StoryFrameAI', 'AutonomousStudio'],
      subtitlesSrt: String(body.subtitlesSrt || ''),
      privacyStatus: String(body.privacyStatus || 'private'),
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
