import { NextRequest, NextResponse } from 'next/server';
import { readJsonRequestBodyWithLimit } from '@/src/lib/crypto-and-storage.ts';
import { toApiErrorResponse, verifyBearerToken } from '@/src/lib/firebase-admin.ts';
import {
  ExportPresetError,
  buildExportPackage,
  listExportPresets,
} from '@/src/lib/export-presets.ts';
import { withRouteObservability } from '@/src/lib/observability.ts';

/**
 * GET /api/studio/export-presets
 * Returns built-in platform presets plus the user's custom presets.
 */
export async function GET(req: NextRequest) {
  return withRouteObservability(req, 'api.export_presets.list', async ({ setScope }) => {
    try {
      const decoded = await verifyBearerToken(req.headers.get('authorization'));
      setScope({ userUid: decoded.uid });
      const presets = await listExportPresets(decoded.uid);
      return NextResponse.json({ presets });
    } catch (error: unknown) {
      if (error instanceof ExportPresetError) {
        return NextResponse.json({ error: error.message }, { status: error.statusCode });
      }
      return toApiErrorResponse(error, 'Failed to load export presets');
    }
  });
}

/**
 * POST /api/studio/export-presets
 * Builds a platform format package with captions, thumbnail, metadata,
 * and a compliance checklist.
 */
export async function POST(req: NextRequest) {
  return withRouteObservability(req, 'api.export_presets.action', async ({ setScope }) => {
    try {
      const decoded = await verifyBearerToken(req.headers.get('authorization'));
      setScope({ userUid: decoded.uid });
      const parsedBody = await readJsonRequestBodyWithLimit(req, 131072);
    if (!parsedBody.ok) {
      return NextResponse.json({ error: parsedBody.error }, { status: parsedBody.status });
    }
    const body = parsedBody.body;
      const action = String(body.action || 'build_package').trim().toLowerCase();

      if (action === 'build_package') {
        const projectId = Number(body.projectId || 0);
        setScope({ projectId: projectId || null });
        if (!projectId) {
          return NextResponse.json({ error: 'projectId is required.' }, { status: 400 });
        }
        const pkg = await buildExportPackage({
          projectId,
          userUid: decoded.uid,
          presetId: body.presetId ? String(body.presetId) : null,
          platform: body.platform ? String(body.platform) : null,
          publishingJobId: body.publishingJobId ? Number(body.publishingJobId) : null,
          saveToPublishingJob: Boolean(body.saveToPublishingJob),
        });
        return NextResponse.json({ exportPackage: pkg });
      }

      return NextResponse.json({ error: `Unsupported action: ${action || '(none)'}` }, { status: 400 });
    } catch (error: unknown) {
      if (error instanceof ExportPresetError) {
        return NextResponse.json({ error: error.message }, { status: error.statusCode });
      }
      return toApiErrorResponse(error, 'Export preset action failed');
    }
  });
}
