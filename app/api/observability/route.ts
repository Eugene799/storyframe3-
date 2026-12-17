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
