import { NextRequest, NextResponse } from 'next/server';
import { readJsonRequestBodyWithLimit } from '@/src/lib/crypto-and-storage.ts';
import {
  verifyBearerToken,
  toApiErrorResponse,
  ForbiddenError,
} from '@/src/lib/firebase-admin.ts';
import { verifyProjectOwnership } from '@/src/lib/studio-repository.ts';
import { buildDeterministicViralPlan, type ViralPlan } from '@/src/lib/viral-planner.ts';
import {
  cuesToSrt,
  ALL_VIRAL_PLATFORMS,
  type ViralPlatformId,
  type TitlePattern,
  type ViralMetadata,
} from '@/src/lib/viral-metadata.ts';
import { generateViralMetadataPackage } from '@/src/lib/provider-registry.ts';
import {
  executeAutoPublishPipeline,
  dispatchDueScheduledPublishingJobs,
  requeueScheduledPublishingJob,
} from '@/src/lib/auto-publisher.ts';
import { enforceRateLimit } from '@/src/lib/rate-limit.ts';
import { QualityGateError } from '@/src/lib/production-quality-gate.ts';

export async function POST(req: NextRequest) {
  try {
    const decoded = await verifyBearerToken(req.headers.get('authorization'));
    enforceRateLimit({
      userUid: decoded.uid,
      bucket: 'auto_publisher',
      maxRequests: 15,
      windowMs: 60_000,
      label: 'auto-publisher',
    });

    const parsedBody = await readJsonRequestBodyWithLimit(req, 262144);
      if (!parsedBody.ok) {
        return NextResponse.json({ error: parsedBody.error }, { status: parsedBody.status });
      }
      const body = parsedBody.body;
    const action = String(body.action || 'generate_metadata');

    if (action === 'dispatch_due_jobs') {
      const dispatchSummary = await dispatchDueScheduledPublishingJobs(decoded.uid);
      return NextResponse.json({ dispatchSummary });
    }

    if (action === 'requeue_publishing_job') {
      const jobId = Number(body.jobId || 0);
      if (!Number.isInteger(jobId) || jobId <= 0) {
        return NextResponse.json({ error: 'jobId is required.' }, { status: 400 });
      }
      const result = await requeueScheduledPublishingJob({ jobId, userUid: decoded.uid });
      if (result.status === 'not_found') {
        return NextResponse.json(
          { error: 'Publishing job not found.' },
          { status: 404 }
        );
      }
      if (result.status === 'invalid_status') {
        return NextResponse.json(
          {
            error: `Only failed or OAuth-blocked jobs can be requeued. Current status: ${result.currentStatus}.`,
          },
          { status: 409 }
        );
      }
      if (result.status === 'quality_gate_failed') {
        return NextResponse.json(
          {
            error: `${result.error} Fix the scene issue before requeuing this publish job.`,
            code: 'QUALITY_GATE_FAILED',
          },
          { status: 409 }
        );
      }
      if (result.status === 'unsupported_platform') {
        return NextResponse.json(
          {
            error: `Publishing job platform "${result.platform}" cannot be auto-dispatched from the scheduler.`,
          },
          { status: 409 }
        );
      }
      return NextResponse.json({ job: result.job });
    }

    const title = String(body.title || 'Autonomous Studio Master').trim();
    const prompt = String(body.prompt || title).trim();
    const formatType =
      body.formatType === 'long_form'
        ? 'long_form'
        : body.formatType === 'image'
        ? 'image'
        : 'short_form';
    const targetDurationSec = Number(body.targetDurationSec) || (formatType === 'long_form' ? 300 : 60);
    const aspectRatio = ['9:16', '16:9', '1:1', '4:5'].includes(body.aspectRatio)
      ? body.aspectRatio
      : '9:16';

    const plan: ViralPlan =
      body.viralPlan && body.viralPlan.intent_lock?.subject && Array.isArray(body.viralPlan.beats)
        ? (body.viralPlan as ViralPlan)
        : buildDeterministicViralPlan({
            title,
            prompt,
            formatType,
            targetDurationSec,
            aspectRatio,
            visualStyle: body.visualStyle || 'Leica 35mm Editorial Documentary',
            targetPlatform: body.targetPlatform || 'YouTube Shorts',
          });

    const requestedPlatforms: ViralPlatformId[] = Array.isArray(body.platforms)
      ? body.platforms.filter((p: string): p is ViralPlatformId =>
          ALL_VIRAL_PLATFORMS.includes(p as ViralPlatformId)
        )
      : ALL_VIRAL_PLATFORMS;

    if (action === 'generate_metadata') {
      const result = await generateViralMetadataPackage({
        plan,
        platforms: requestedPlatforms.length > 0 ? requestedPlatforms : ALL_VIRAL_PLATFORMS,
        subtitlesEnabled: body.subtitlesEnabled !== false,
        brandVoice: body.brandVoice,
        recentPatterns: Array.isArray(body.recentPatterns) ? body.recentPatterns : [],
        skipLiveApis: Boolean(body.skipLiveApis),
      });

      const subtitlesSrt = result.metadata.subtitles?.cues
        ? cuesToSrt(result.metadata.subtitles.cues)
        : '';

      return NextResponse.json({
        metadata: result.metadata,
        subtitlesSrt,
        providerUsed: result.providerUsed,
        modelUsed: result.modelUsed,
        latencyMs: result.latencyMs,
      });
    }

    if (action === 'run_auto_publisher' || action === 'approve_review_job') {
      const projectId = Number(body.projectId || 0);
      if (!projectId || !(await verifyProjectOwnership(projectId, decoded.uid))) {
        throw new ForbiddenError('You do not have permission to auto-publish this project.');
      }

      const manualReviewMode =
        action === 'approve_review_job' ? false : Boolean(body.manualReviewMode);
      const privacyStatus =
        body.privacyStatus === 'private' || body.privacyStatus === 'unlisted'
          ? body.privacyStatus
          : 'public';

      const { job, dbRecordsCreated } = await executeAutoPublishPipeline({
        projectId,
        userUid: decoded.uid,
        videoUrl: String(body.videoUrl || ''),
        thumbnailUrl: String(body.thumbnailUrl || '/assets/images/scene_cyberpunk_laboratory_1796698003884.jpg'),
        plan,
        platforms: requestedPlatforms.length > 0 ? requestedPlatforms : ALL_VIRAL_PLATFORMS,
        manualReviewMode,
        aiDisclosureEnabled: body.aiDisclosureEnabled !== false,
        existingMetadata: body.existingMetadata as ViralMetadata | undefined,
        selectedTitlePattern: body.selectedTitlePattern as TitlePattern | undefined,
        recentPatterns: Array.isArray(body.recentPatterns) ? body.recentPatterns : [],
        skipLiveApis: Boolean(body.skipLiveApis),
        privacyStatus,
      });

      return NextResponse.json({
        job,
        dbRecordsCreated,
      });
    }

    return NextResponse.json({ error: `Unsupported action: ${action}` }, { status: 400 });
  } catch (error: unknown) {
    if (error instanceof QualityGateError) {
      return NextResponse.json(
        { error: error.message, code: 'QUALITY_GATE_FAILED', qualityGate: error.report },
        { status: 409 }
      );
    }
    return toApiErrorResponse(error, 'Auto-Publisher execution failed');
  }
}
