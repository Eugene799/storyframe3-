import { NextRequest, NextResponse } from 'next/server';
import {
  toApiErrorResponse,
  verifyBearerToken,
} from '@/src/lib/firebase-admin.ts';
import { verifyProjectOwnership } from '@/src/lib/studio-repository.ts';
import {
  ExportPresetError,
  buildExportPackage,
  listExportPresets,
  saveCustomExportPreset,
} from '@/src/lib/export-presets.ts';
import { ForbiddenError } from '@/src/lib/firebase-admin.ts';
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
 * Actions:
 * - build_package: build platform format, captions, thumbnail, metadata, and compliance checklist.
 * - save_custom_preset: save a reusable custom preset for the signed-in user.
 */
export async function POST(req: NextRequest) {
  return withRouteObservability(req, 'api.export_presets.action', async ({ setScope }) => {
    try {
      const decoded = await verifyBearerToken(req.headers.get('authorization'));
      setScope({ userUid: decoded.uid });
      const body = await req.json();
      const action = String(body.action || 'build_package').trim().toLowerCase();

      if (action === 'save_custom_preset') {
        const preset = await saveCustomExportPreset({
          userUid: decoded.uid,
          name: String(body.name || ''),
          platform: String(body.platform || ''),
          aspectRatio: body.aspectRatio ? String(body.aspectRatio) : undefined,
          resolution: body.resolution ? String(body.resolution) : undefined,
          captionsEnabled: body.captionsEnabled !== undefined ? Boolean(body.captionsEnabled) : undefined,
          captionStyle: body.captionStyle ? String(body.captionStyle) : undefined,
          thumbnailStrategy: body.thumbnailStrategy ? String(body.thumbnailStrategy) : undefined,
          metadataTemplate:
            body.metadataTemplate && typeof body.metadataTemplate === 'object'
              ? body.metadataTemplate
              : undefined,
          complianceChecklist: Array.isArray(body.complianceChecklist)
            ? body.complianceChecklist.map((item: unknown) => String(item))
            : undefined,
        });
        return NextResponse.json({ preset });
      }

      if (action === 'build_package') {
        const projectId = Number(body.projectId || 0);
        setScope({ projectId: projectId || null });
        if (!projectId) {
          return NextResponse.json({ error: 'projectId is required.' }, { status: 400 });
        }
        if (!(await verifyProjectOwnership(projectId, decoded.uid))) {
          throw new ForbiddenError('You do not have permission to export this project.');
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
