import { NextRequest, NextResponse } from 'next/server';
import { toApiErrorResponse, verifyBearerToken } from '@/src/lib/firebase-admin.ts';
import {
  ProviderTransparencyError,
  getProjectProviderTransparency,
} from '@/src/lib/provider-transparency.ts';
import { withRouteObservability } from '@/src/lib/observability.ts';

/**
 * GET /api/projects/provider-transparency?projectId=123
 * Shows why each provider was selected, fallback use, estimated vs actual cost,
 * latency, and quality tradeoffs.
 */
export async function GET(req: NextRequest) {
  return withRouteObservability(req, 'api.provider_transparency', async ({ setScope }) => {
    try {
      const decoded = await verifyBearerToken(req.headers.get('authorization'));
      const projectId = Number(new URL(req.url).searchParams.get('projectId') || 0);
      setScope({ userUid: decoded.uid, projectId: projectId || null });
      if (!projectId) {
        return NextResponse.json({ error: 'projectId is required.' }, { status: 400 });
      }
      const report = await getProjectProviderTransparency({ projectId, userUid: decoded.uid });
      return NextResponse.json({ transparency: report });
    } catch (error: unknown) {
      if (error instanceof ProviderTransparencyError) {
        return NextResponse.json({ error: error.message }, { status: error.statusCode });
      }
      return toApiErrorResponse(error, 'Failed to load provider transparency report');
    }
  });
}
