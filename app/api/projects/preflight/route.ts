import { NextRequest, NextResponse } from 'next/server';
import {
  ForbiddenError,
  toApiErrorResponse,
  verifyBearerToken,
} from '@/src/lib/firebase-admin.ts';
import { verifyProjectOwnership } from '@/src/lib/studio-repository.ts';
import { runProjectPreflight } from '@/src/lib/preflight.ts';
import { withRouteObservability, type RouteObservabilityContext } from '@/src/lib/observability.ts';

async function handlePreflight(
  req: NextRequest,
  projectId: number,
  setScope: RouteObservabilityContext['setScope']
) {
  const decoded = await verifyBearerToken(req.headers.get('authorization'));
  setScope({ userUid: decoded.uid, projectId: projectId || null });
  if (!projectId) {
    return NextResponse.json({ error: 'projectId is required.' }, { status: 400 });
  }
  if (!(await verifyProjectOwnership(projectId, decoded.uid))) {
    throw new ForbiddenError('You do not have permission to run preflight checks for this project.');
  }
  const report = await runProjectPreflight({ projectId, userUid: decoded.uid });
  return NextResponse.json({ preflight: report });
}

/**
 * GET /api/projects/preflight?projectId=123
 * Validates assets, audio levels, aspect ratio, duration, captions, and publishing
 * requirements before rendering or export.
 */
export async function GET(req: NextRequest) {
  return withRouteObservability(req, 'api.preflight.run', async ({ setScope }) => {
    try {
      const projectId = Number(new URL(req.url).searchParams.get('projectId') || 0);
      return await handlePreflight(req, projectId, setScope);
    } catch (error: unknown) {
      return toApiErrorResponse(error, 'Failed to run preflight checks');
    }
  });
}

export async function POST(req: NextRequest) {
  return withRouteObservability(req, 'api.preflight.run', async ({ setScope }) => {
    try {
      const body = await req.json().catch(() => ({}));
      const projectId = Number(body.projectId || 0);
      return await handlePreflight(req, projectId, setScope);
    } catch (error: unknown) {
      return toApiErrorResponse(error, 'Failed to run preflight checks');
    }
  });
}
