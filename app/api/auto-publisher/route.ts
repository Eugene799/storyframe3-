import { NextRequest, NextResponse } from 'next/server';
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
} from '@/src/lib/auto-publisher.ts';
import {
  findCompletedProductionRender,
  inspectProjectProductionReadiness,
} from '@/src/lib/production-readiness.ts';
import { enforceRateLimit } from '@/src/lib/rate-limit.ts';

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

    const body = await req.json();
    const action = String(body.action || 'generate_metadata');

    if (action === 'dispatch_due_jobs') {
      const dispatchSummary = await dispatchDueScheduledPublishingJobs({
        userUid: decoded.uid,
      });
      return NextResponse.json({ dispatchSummary });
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

      // Placeholder media can only skip the production gate in a simulated
      // preview run. It can never create a real public post.
      const preview = body.preview === true && Boolean(body.skipLiveApis);
      if (!preview) {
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
            { error: 'Publishing blocked. Render the current master MP4 first.' },
            { status: 409 }
          );
        }
      }

      const manualReviewMode =
        action === 'approve_review_job' ? false : Boolean(body.manualReviewMode);

      const { job, dbRecordsCreated } = await executeAutoPublishPipeline({
        projectId,
        userUid: decoded.uid,
        videoUrl: String(body.videoUrl || ''),
        thumbnailUrl: String(body.thumbnailUrl || '').trim(),
        plan,
        platforms: requestedPlatforms.length > 0 ? requestedPlatforms : ALL_VIRAL_PLATFORMS,
        manualReviewMode,
        aiDisclosureEnabled: body.aiDisclosureEnabled !== false,
        existingMetadata: body.existingMetadata as ViralMetadata | undefined,
        selectedTitlePattern: body.selectedTitlePattern as TitlePattern | undefined,
        recentPatterns: Array.isArray(body.recentPatterns) ? body.recentPatterns : [],
        skipLiveApis: Boolean(body.skipLiveApis),
      });

      return NextResponse.json({
        job,
        dbRecordsCreated,
      });
    }

    return NextResponse.json({ error: `Unsupported action: ${action}` }, { status: 400 });
  } catch (error: unknown) {
    return toApiErrorResponse(error, 'Auto-Publisher execution failed');
  }
}
