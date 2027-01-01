import { NextRequest, NextResponse } from 'next/server';
import { readJsonRequestBodyWithLimit } from '@/src/lib/crypto-and-storage.ts';
import { toApiErrorResponse, verifyBearerToken } from '@/src/lib/firebase-admin.ts';
import {
  VersionControlError,
  compareProjectVersions,
  createProjectVersionSnapshot,
  listProjectVersions,
  restoreProjectVersion,
} from '@/src/lib/project-versions.ts';
import { withRouteObservability } from '@/src/lib/observability.ts';

/**
 * GET /api/projects/versions?projectId=123
 * Lists saved snapshots with scene/script/storyboard summaries.
 */
export async function GET(req: NextRequest) {
  return withRouteObservability(req, 'api.project_versions.list', async ({ setScope }) => {
    try {
      const decoded = await verifyBearerToken(req.headers.get('authorization'));
      const projectId = Number(new URL(req.url).searchParams.get('projectId') || 0);
      setScope({ userUid: decoded.uid, projectId: projectId || null });
      if (!projectId) {
        return NextResponse.json({ error: 'projectId query parameter is required.' }, { status: 400 });
      }
      const versions = await listProjectVersions(projectId, decoded.uid);
      return NextResponse.json({ projectId, versions });
    } catch (error: unknown) {
      if (error instanceof VersionControlError) {
        return NextResponse.json({ error: error.message }, { status: error.statusCode });
      }
      return toApiErrorResponse(error, 'Failed to load project versions');
    }
  });
}

/**
 * POST /api/projects/versions
 * Actions: create snapshot, restore a snapshot (with safety snapshot), compare two snapshots.
 */
export async function POST(req: NextRequest) {
  return withRouteObservability(req, 'api.project_versions.action', async ({ setScope }) => {
    try {
      const decoded = await verifyBearerToken(req.headers.get('authorization'));
      const parsedBody = await readJsonRequestBodyWithLimit(req, 131072);
      if (!parsedBody.ok) {
        return NextResponse.json({ error: parsedBody.error }, { status: parsedBody.status });
      }
      const body = parsedBody.body;
      const action = String(body.action || 'create').trim().toLowerCase();
      const projectId = Number(body.projectId || 0);
      setScope({ userUid: decoded.uid, projectId: projectId || null });
      if (!projectId) {
        return NextResponse.json({ error: 'projectId is required.' }, { status: 400 });
      }

      if (action === 'create') {
        const version = await createProjectVersionSnapshot({
          projectId,
          userUid: decoded.uid,
          label: body.label ? String(body.label) : undefined,
        });
        return NextResponse.json({ version });
      }

      if (action === 'restore') {
        const versionId = Number(body.versionId || 0);
        if (!versionId) {
          return NextResponse.json({ error: 'versionId is required.' }, { status: 400 });
        }
        const result = await restoreProjectVersion({
          projectId,
          userUid: decoded.uid,
          versionId,
        });
        return NextResponse.json({
          restored: true,
          versionId: result.restoredVersionId,
          versionNumber: result.versionNumber,
          safetySnapshotId: result.safetySnapshotId,
          restoredCounts: result.restored,
        });
      }

      if (action === 'compare') {
        const baseVersionId = Number(body.baseVersionId || 0);
        const targetVersionId = Number(body.targetVersionId || 0);
        if (!baseVersionId || !targetVersionId) {
          return NextResponse.json(
            { error: 'baseVersionId and targetVersionId are required.' },
            { status: 400 }
          );
        }
        const result = await compareProjectVersions({
          projectId,
          userUid: decoded.uid,
          baseVersionId,
          targetVersionId,
        });
        return NextResponse.json(result);
      }

      return NextResponse.json({ error: `Unsupported action: ${action}` }, { status: 400 });
    } catch (error: unknown) {
      if (error instanceof VersionControlError) {
        return NextResponse.json({ error: error.message }, { status: error.statusCode });
      }
      return toApiErrorResponse(error, 'Project version action failed');
    }
  });
}
