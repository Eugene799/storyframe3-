import { NextRequest, NextResponse } from 'next/server';
import {
  verifyBearerToken,
  toApiErrorResponse,
  ForbiddenError,
} from '@/src/lib/firebase-admin.ts';
import { ensureDirectorProfileAndSeed, verifyProjectOwnership } from '@/src/lib/studio-repository.ts';
import { queueProductionPipeline } from '@/src/lib/production-pipeline.ts';
import { calculateScenePlan } from '@/src/lib/scene-planner.ts';
import {
  checkAndDeductCredits,
  estimateOperationCreditCost,
  refundCreditsOnFailure,
} from '@/src/lib/credit-ledger.ts';
import { enforceRateLimit, withUserConcurrencyLock } from '@/src/lib/rate-limit.ts';
import { db } from '@/src/db/index.ts';
import { projects } from '@/src/db/schema.ts';
import { eq, and } from 'drizzle-orm';
import { linkDiscoverIdeaToProject } from '@/src/lib/discover-repository.ts';
import { isValidDiscoverIdeaId } from '@/src/lib/discover-handoff.ts';
import { validateSafeExternalUrl   readJsonRequestBodyWithLimit,
} from '@/src/lib/crypto-and-storage.ts';

export async function POST(req: NextRequest) {
  try {
    const decoded = await verifyBearerToken(req.headers.get('authorization'));
    enforceRateLimit({
      userUid: decoded.uid,
      bucket: 'create_project',
      maxRequests: 6,
      windowMs: 60_000,
      label: 'project creation',
    });

    await ensureDirectorProfileAndSeed(
      decoded.uid,
      decoded.email || `${decoded.uid}@users.storyframe.studio`,
      decoded.name
    );

    const parsedBody = await readJsonRequestBodyWithLimit(req, 524288);
    if (!parsedBody.ok) {
      return NextResponse.json({ error: parsedBody.error }, { status: parsedBody.status });
    }
    const body = parsedBody.body;
    const title = String(body.title || '').trim();
    const prompt = String(body.prompt || '').trim();

    if (!title || !prompt) {
      return NextResponse.json(
        { error: 'Both a Project Title and Creative Prompt or Script are required.' },
        { status: 400 }
      );
    }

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

    const formatType = body.formatType === 'long_form' ? 'long_form' : 'short_form';
    const targetDurationSec = Number(body.targetDurationSec) || (formatType === 'long_form' ? 300 : 60);

    if (formatType === 'short_form' && (targetDurationSec < 60 || targetDurationSec > 180)) {
      return NextResponse.json(
        { error: 'Short-form videos must be between 60 seconds and 180 seconds (3 minutes).' },
        { status: 400 }
      );
    }
    if (formatType === 'long_form' && (targetDurationSec < 300 || targetDurationSec > 900)) {
      return NextResponse.json(
        { error: 'Long-form videos must be between 300 seconds (5 minutes) and 900 seconds (15 minutes).' },
        { status: 400 }
      );
    }

    const qualityTier =
      body.qualityTier === 'high_quality'
        ? 'high_quality'
        : body.qualityTier === 'standard'
        ? 'standard'
        : 'fast_preview';
    const generationMode =
      body.generationMode === 'script_to_video' ||
      body.generationMode === 'image_to_video'
        ? body.generationMode
        : 'text_to_video';
    const aspectRatio =
      body.aspectRatio === '9:16' ||
      body.aspectRatio === '1:1' ||
      body.aspectRatio === '16:9'
        ? body.aspectRatio
        : '16:9';
    const generateLiveAssets =
      typeof body.generateLiveAssets === 'boolean'
        ? body.generateLiveAssets
        : body.generateLiveAssets !== 'false';

    const previewPlan = calculateScenePlan({
      targetDurationSec,
      formatType,
      qualityTier,
    });

    const creditsRequired = estimateOperationCreditCost({
      operation: 'create_project',
      qualityTier,
      sceneCount: previewPlan.sceneCount,
    });

    return await withUserConcurrencyLock({
      userUid: decoded.uid,
      bucket: 'create_project',
      maxConcurrent: 2,
      label: 'video production',
      task: async () => {
        const ledger = await checkAndDeductCredits({
          userUid: decoded.uid,
          creditsRequired,
          operationType: 'create_project',
          operationLabel: `New ${formatType.replace('_', '-')} Production (${previewPlan.sceneCount} scenes)`,
          metadata: { title: title.slice(0, 80), qualityTier, sceneCount: previewPlan.sceneCount },
        });

        try {
          const result = await queueProductionPipeline(
            {
              userUid: decoded.uid,
            title,
            prompt,
            formatType,
            generationMode,
            targetDurationSec,
            aspectRatio,
            visualStyle: body.visualStyle || 'Cinematic Documentary',
            qualityTier,
            targetPlatform: body.targetPlatform || (formatType === 'short_form' ? 'YouTube Shorts' : 'YouTube'),
            voiceName: body.voiceName || 'Kore',
            generateLiveAssets,
            videoRoutingMode: body.videoRoutingMode,
            budgetCapUsd:
              body.budgetCapUsd !== undefined ? Number(body.budgetCapUsd) : undefined,
            visualPacing: body.visualPacing,
            convertImagesToVideos:
              body.convertImagesToVideos !== undefined
                ? Boolean(body.convertImagesToVideos)
                : undefined,
              customAiStyle: body.customAiStyle ? String(body.customAiStyle) : undefined,
              sourceUrl,
            },
            {
              billing: {
                creditsDeducted: ledger.creditsDeducted,
                operationType: 'create_project',
              },
            }
          );

          let discoverProjectLink = null;
          if (isValidDiscoverIdeaId(body.discoverIdeaId)) {
            try {
              discoverProjectLink = await linkDiscoverIdeaToProject(decoded.uid, {
                ideaId: body.discoverIdeaId,
                projectId: result.project.id,
                editedPrompt: prompt,
                targetDurationSec,
                formatType,
                projectStatus: result.project.status,
              });
            } catch {
              // Non-fatal: never abort a completed project creation if provenance linking fails
              discoverProjectLink = null;
            }
          }

          return NextResponse.json({
            queued: true,
            ...result,
            discoverProjectLink,
            creditsDeducted: ledger.creditsDeducted,
            creditsRemaining: ledger.balanceAfter,
          });
        } catch (pipelineError) {
          await refundCreditsOnFailure({
            userUid: decoded.uid,
            creditsToRefund: ledger.creditsDeducted,
            operationType: 'create_project',
            reason: pipelineError instanceof Error ? pipelineError.message : 'Multi-agent pipeline failed',
          });
          throw pipelineError;
        }
      },
    });
  } catch (error: unknown) {
    return toApiErrorResponse(error, 'Failed to execute multi-agent pipeline');
  }
}

export async function DELETE(req: NextRequest) {
  try {
    const decoded = await verifyBearerToken(req.headers.get('authorization'));
    const { searchParams } = new URL(req.url);
    const projectId = Number(searchParams.get('id'));
    if (!projectId) {
      return NextResponse.json({ error: 'Project ID required' }, { status: 400 });
    }
    const isOwner = await verifyProjectOwnership(projectId, decoded.uid);
    if (!isOwner) {
      throw new ForbiddenError('You do not have permission to delete this project.');
    }

    await db.delete(projects).where(and(eq(projects.id, projectId), eq(projects.userUid, decoded.uid)));
    return NextResponse.json({ deleted: true, projectId });
  } catch (error: unknown) {
    return toApiErrorResponse(error, 'Failed to delete project');
  }
}
