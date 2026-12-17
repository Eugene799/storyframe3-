import { NextRequest, NextResponse } from 'next/server';
import { toApiErrorResponse, verifyBearerToken } from '@/src/lib/firebase-admin.ts';
import { PreflightError, runProjectPreflight } from '@/src/lib/preflight.ts';
import { withRouteObservability } from '@/src/lib/observability.ts';

/**
 * GET /api/projects/preflight?projectId=123
 * Validates assets, audio levels, aspect ratio, duration, captions, and publishing
 * requirements before rendering or export.
 */
export async function GET(req: NextRequest) {
  return withRouteObservability(req, 'api.preflight.run', async ({ setScope }) => {
    try {
      const decoded = await verifyBearerToken(req.headers.get('authorization'));
      const projectId = Number(new URL(req.url).searchParams.get('projectId') || 0);
      setScope({ userUid: decoded.uid, projectId: projectId || null });
      if (!projectId) {
        return NextResponse.json({ error: 'projectId is required.' }, { status: 400 });
      }
      const report = await runProjectPreflight({ projectId, userUid: decoded.uid });
      return NextResponse.json({ preflight: report });
    } catch (error: unknown) {
      if (error instanceof PreflightError) {
        return NextResponse.json({ error: error.message }, { status: error.statusCode });
      }
      return toApiErrorResponse(error, 'Failed to run preflight checks');
    }
  });
}
