import { NextRequest, NextResponse } from 'next/server';
import {
  ForbiddenError,
  isStudioAdmin,
  toApiErrorResponse,
  verifyBearerToken,
} from '@/src/lib/firebase-admin.ts';
import {
  getObservabilityOverview,
  getUserScopeForObservability,
  recordObservabilityEvent,
  withRouteObservability,
} from '@/src/lib/observability.ts';

/**
 * GET /api/observability?projectId=123&limit=50&scope=user|global
 * Returns structured logs, latency and failure metrics, and alerts.
 * Admins can request global scope; regular users see only their own records.
 */
export async function GET(req: NextRequest) {
  return withRouteObservability(req, 'api.observability.overview', async ({ setScope }) => {
    try {
      const decoded = await verifyBearerToken(req.headers.get('authorization'));
      const search = new URL(req.url).searchParams;
      const projectId = Number(search.get('projectId') || 0) || null;
      const limit = Number(search.get('limit') || 50) || 50;
      const requestedScope = (search.get('scope') || 'user').toLowerCase();
      setScope({ userUid: decoded.uid, projectId });

      const scope = await getUserScopeForObservability({
        userUid: decoded.uid,
        projectId,
      });
      if (!scope.allowed) {
        throw new ForbiddenError('You do not have permission to inspect this project.');
      }
      const useGlobal = requestedScope === 'global' && isStudioAdmin(decoded, scope.role) && !projectId;

      const overview = await getObservabilityOverview({
        userUid: useGlobal ? null : decoded.uid,
        projectId: useGlobal ? null : projectId,
        limit,
      });
      return NextResponse.json({ observability: overview });
    } catch (error: unknown) {
      return toApiErrorResponse(error, 'Failed to load observability overview');
    }
  });
}

/**
 * POST /api/observability
 * Client error reporting endpoint: logs a structured event with request/job context.
 */
export async function POST(req: NextRequest) {
  return withRouteObservability(req, 'api.observability.log', async ({ requestId, setScope }) => {
    try {
      const decoded = await verifyBearerToken(req.headers.get('authorization'));
      const body = await req.json().catch(() => ({}));
      const projectId = body.projectId ? Number(body.projectId) : null;
      setScope({ userUid: decoded.uid, projectId });
      if (projectId) {
        const scope = await getUserScopeForObservability({ userUid: decoded.uid, projectId });
        if (!scope.allowed) {
          throw new ForbiddenError('You do not have permission to log events for this project.');
        }
      }
      const level = body.level === 'error' ? 'error' : body.level === 'warn' ? 'warn' : 'info';
      const message = String(body.message || '').trim();
      if (!message) {
        return NextResponse.json({ error: 'message is required.' }, { status: 400 });
      }
      await recordObservabilityEvent({
        level,
        category: String(body.category || 'client').slice(0, 120),
        message: message.slice(0, 2000),
        requestId,
        jobId: body.jobId ? String(body.jobId) : null,
        projectId,
        userUid: decoded.uid,
        latencyMs: typeof body.latencyMs === 'number' ? body.latencyMs : null,
        success: body.success !== false,
        errorCode: body.errorCode ? String(body.errorCode) : null,
        metadata:
          body.metadata && typeof body.metadata === 'object' ? body.metadata : undefined,
      });
      return NextResponse.json({ logged: true, requestId });
    } catch (error: unknown) {
      return toApiErrorResponse(error, 'Failed to log observability event');
    }
  });
}
