import { NextRequest, NextResponse } from 'next/server';
import {
  verifyBearerToken,
  toApiErrorResponse,
  ForbiddenError,
} from '@/src/lib/firebase-admin.ts';
import { verifyProjectOwnership } from '@/src/lib/studio-repository.ts';
import { enforceRateLimit, withUserConcurrencyLock } from '@/src/lib/rate-limit.ts';
import {
  PIPELINE_STAGE_ORDER,
  PipelineControlError,
  PipelineStageExecutionError,
  cancelProductionPipeline,
  getProductionPipelineState,
  resumeProductionPipeline,
  retryProductionStage,
  type PipelineStageName,
} from '@/src/lib/production-pipeline.ts';
import { evaluateProjectQualityGate } from '@/src/lib/production-quality-gate.ts';
import { getRequestId, recordObservabilityEvent } from '@/src/lib/observability.ts';

function isPipelineStage(value: unknown): value is PipelineStageName {
  return (
    typeof value === 'string' &&
    (PIPELINE_STAGE_ORDER as readonly string[]).includes(value)
  );
}

/**
 * GET /api/projects/pipeline?projectId=123
 * Authenticated owner-scoped view of every stage job, progress, duration, cost,
 * scene checkpoint, failed stage, and active worker lease.
 */
export async function GET(req: NextRequest) {
  try {
    const decoded = await verifyBearerToken(req.headers.get('authorization'));
    const { searchParams } = new URL(req.url);
    const projectId = Number(searchParams.get('projectId') || 0);
    if (!projectId) {
      return NextResponse.json({ error: 'projectId query parameter is required.' }, { status: 400 });
    }
    if (!(await verifyProjectOwnership(projectId, decoded.uid))) {
      throw new ForbiddenError('You do not have permission to inspect this project pipeline.');
    }
    const [pipeline, qualityGate] = await Promise.all([
      getProductionPipelineState({ projectId, userUid: decoded.uid }),
      evaluateProjectQualityGate(projectId),
    ]);
    return NextResponse.json({ pipeline, qualityGate });
  } catch (error: unknown) {
    if (error instanceof PipelineControlError) {
      return NextResponse.json({ error: error.message }, { status: error.statusCode });
    }
    return toApiErrorResponse(error, 'Failed to load production pipeline state');
  }
}

/**
 * POST /api/projects/pipeline
 * Actions:
 * - resume: recover stale leases or failed/cancelled stages and continue from the first incomplete stage.
 * - retry: reset the failed stage (or a specified failed stage) and continue from it.
 * - cancel: mark queued/running stages cancelled; completed stage checkpoints are kept.
 */
export async function POST(req: NextRequest) {
  try {
    const decoded = await verifyBearerToken(req.headers.get('authorization'));
    enforceRateLimit({
      userUid: decoded.uid,
      bucket: 'pipeline_control',
      maxRequests: 30,
      windowMs: 60_000,
      label: 'pipeline control',
    });

    const body = await req.json();
    const action = String(body.action || '').trim().toLowerCase();
    const projectId = Number(body.projectId || 0);
    if (!projectId) {
      return NextResponse.json({ error: 'projectId is required.' }, { status: 400 });
    }
    if (!(await verifyProjectOwnership(projectId, decoded.uid))) {
      throw new ForbiddenError('You do not have permission to control this project pipeline.');
    }

    if (action === 'cancel') {
      const pipeline = await cancelProductionPipeline({ projectId, userUid: decoded.uid });
      await recordObservabilityEvent({
        level: 'warn',
        category: 'api.pipeline_control',
        message: `Pipeline cancelled for project ${projectId}.`,
        requestId: getRequestId(req),
        projectId,
        userUid: decoded.uid,
        success: true,
        metadata: { action },
      }).catch(() => undefined);
      return NextResponse.json({ pipeline });
    }

    if (action === 'resume') {
      const pipeline = await withUserConcurrencyLock({
        userUid: decoded.uid,
        bucket: 'pipeline_control',
        maxConcurrent: 2,
        label: 'pipeline resume',
        task: () =>
          resumeProductionPipeline({
            projectId,
            userUid: decoded.uid,
          }),
      });
      await recordObservabilityEvent({
        level: 'info',
        category: 'api.pipeline_control',
        message: `Pipeline resumed for project ${projectId}.`,
        requestId: getRequestId(req),
        projectId,
        userUid: decoded.uid,
        success: true,
        metadata: { action },
      }).catch(() => undefined);
      return NextResponse.json({ pipeline });
    }

    if (action === 'retry') {
      const stage = body.stage !== undefined ? body.stage : undefined;
      if (stage !== undefined && !isPipelineStage(stage)) {
        return NextResponse.json({ error: 'Invalid pipeline stage.' }, { status: 400 });
      }
      const pipeline = await withUserConcurrencyLock({
        userUid: decoded.uid,
        bucket: 'pipeline_control',
        maxConcurrent: 2,
        label: 'pipeline retry',
        task: () =>
          retryProductionStage({
            projectId,
            userUid: decoded.uid,
            ...(stage ? { stage } : {}),
          }),
      });
      await recordObservabilityEvent({
        level: 'info',
        category: 'api.pipeline_control',
        message: `Pipeline retry queued for project ${projectId}${stage ? ` stage ${stage}` : ''}.`,
        requestId: getRequestId(req),
        projectId,
        userUid: decoded.uid,
        success: true,
        metadata: { action, stage: stage || null },
      }).catch(() => undefined);
      return NextResponse.json({ pipeline });
    }

    return NextResponse.json({ error: `Unsupported action: ${action || '(none)'}` }, { status: 400 });
  } catch (error: unknown) {
    if (error instanceof PipelineStageExecutionError) {
      let pipeline = null;
      try {
        const decoded = await verifyBearerToken(req.headers.get('authorization'));
        pipeline = await getProductionPipelineState({
          projectId: error.projectId,
          userUid: decoded.uid,
        });
      } catch {
        pipeline = null;
      }
      return NextResponse.json(
        { error: error.message, stage: error.stage, pipeline },
        { status: 500 }
      );
    }
    if (error instanceof PipelineControlError) {
      return NextResponse.json({ error: error.message }, { status: error.statusCode });
    }
    return toApiErrorResponse(error, 'Pipeline control action failed');
  }
}
