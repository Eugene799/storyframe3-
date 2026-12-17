import { NextRequest, NextResponse } from 'next/server';
import {
  ForbiddenError,
  toApiErrorResponse,
  verifyBearerToken,
} from '@/src/lib/firebase-admin.ts';
import { verifyProjectOwnership } from '@/src/lib/studio-repository.ts';
import {
  ProviderTransparencyError,
  getProjectProviderTransparency,
} from '@/src/lib/provider-transparency.ts';
import { withRouteObservability, type RouteObservabilityContext } from '@/src/lib/observability.ts';

async function buildResponse(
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
    throw new ForbiddenError('You do not have permission to inspect provider decisions.');
  }
  const report = await getProjectProviderTransparency({ projectId, userUid: decoded.uid });
  return NextResponse.json({ transparency: report });
}

/**
 * GET /api/projects/provider-transparency?projectId=123
 * Shows why each provider was selected, fallback use, estimated vs actual cost,
 * latency, and quality tradeoffs.
 */
export async function GET(req: NextRequest) {
  return withRouteObservability(req, 'api.provider_transparency', async ({ setScope }) => {
    try {
      const projectId = Number(new URL(req.url).searchParams.get('projectId') || 0);
      return await buildResponse(req, projectId, setScope);
    } catch (error: unknown) {
      if (error instanceof ProviderTransparencyError) {
        return NextResponse.json({ error: error.message }, { status: error.statusCode });
      }
      return toApiErrorResponse(error, 'Failed to load provider transparency report');
    }
  });
}

export async function POST(req: NextRequest) {
  return withRouteObservability(req, 'api.provider_transparency', async ({ setScope }) => {
    try {
      const body = await req.json().catch(() => ({}));
      return await buildResponse(req, Number(body.projectId || 0), setScope);
    } catch (error: unknown) {
      if (error instanceof ProviderTransparencyError) {
        return NextResponse.json({ error: error.message }, { status: error.statusCode });
      }
      return toApiErrorResponse(error, 'Failed to load provider transparency report');
    }
  });
}
