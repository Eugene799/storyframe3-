import { NextRequest, NextResponse } from 'next/server';
import { eq } from 'drizzle-orm';
import {
  verifyBearerToken,
  toApiErrorResponse,
  ForbiddenError,
} from '@/src/lib/firebase-admin.ts';
import { verifyProjectOwnership } from '@/src/lib/studio-repository.ts';
import { createSignedOAuthState } from '@/src/lib/crypto-and-storage.ts';
import { getServerEnvConfig } from '@/src/lib/env-config.ts';
import {
  STORYFRAME_COMPOSIO_TOOLKITS,
  isAllowedStoryFrameComposioApp,
  isAllowedStoryFrameComposioAction,
  initiateComposioCreatorConnection,
  executeComposioCreatorAction,
} from '@/src/lib/composio-studio.ts';
import { db } from '@/src/db/index.ts';
import { publishingJobs, userSettings } from '@/src/db/schema.ts';

function resolveSafeCallbackOrigin(rawOrigin: string | undefined): string {
  const fallback = getServerEnvConfig().appUrl.replace(/\/+$/, '');
  if (!rawOrigin) return fallback;
  try {
    const parsed = new URL(rawOrigin);
    if (
      (parsed.protocol === 'https:' && parsed.hostname.endsWith('.run.app')) ||
      parsed.hostname === 'localhost' ||
      parsed.hostname === '127.0.0.1'
    ) {
      return `${parsed.protocol}//${parsed.host}`;
    }
  } catch {
    // Fallback to configured appUrl
  }
  return fallback;
}

export async function GET(req: NextRequest) {
  const cfg = getServerEnvConfig();

  // Toolkits are public metadata; per-user connection state is returned only for a valid token.
  let connections: Record<string, boolean> = {};
  const authHeader = req.headers.get('authorization');
  if (authHeader) {
    try {
      const decoded = await verifyBearerToken(authHeader);
      const [row] = await db
        .select({ connections: userSettings.composioConnectionsJson })
        .from(userSettings)
        .where(eq(userSettings.userUid, decoded.uid));
      if (row?.connections && typeof row.connections === 'object') {
        connections = row.connections as Record<string, boolean>;
      }
    } catch {
      connections = {};
    }
  }

  return NextResponse.json({
    configured: cfg.composio.configured,
    toolkits: STORYFRAME_COMPOSIO_TOOLKITS,
    connections,
  });
}

export async function POST(req: NextRequest) {
  try {
    const decoded = await verifyBearerToken(req.headers.get('authorization'));
    const body = await req.json();
    const requestType = String(body.requestType || 'execute_creator_action');

    if (requestType === 'connect_toolkit') {
      const appId = String(body.appId || '').trim();
      if (!isAllowedStoryFrameComposioApp(appId)) {
        return NextResponse.json(
          {
            error: `Toolkit "${appId}" is excluded. Only StoryFrame video-creator toolkits (youtube, tiktok, instagram, twitter, googledrive, notion_sheets) are allowed.`,
          },
          { status: 400 }
        );
      }

      const safeOrigin = resolveSafeCallbackOrigin(body.origin);
      const stateToken = createSignedOAuthState({
        uid: decoded.uid,
        provider: 'composio',
        origin: safeOrigin,
        appId,
      });

      const connection = await initiateComposioCreatorConnection({
        appId,
        userUid: decoded.uid,
        callbackOrigin: safeOrigin,
        stateToken,
      });

      return NextResponse.json({
        connection,
      });
    }

    if (requestType === 'execute_creator_action') {
      const actionName = String(body.actionName || '').trim();
      if (!isAllowedStoryFrameComposioAction(actionName)) {
        return NextResponse.json(
          {
            error: `Action "${actionName}" is not permitted for StoryFrame AI creators.`,
          },
          { status: 400 }
        );
      }

      const projectId = Number(body.projectId || 0);
      if (!projectId || !(await verifyProjectOwnership(projectId, decoded.uid))) {
        throw new ForbiddenError('You do not have permission to execute creator actions on this project.');
      }

      const projectTitle = String(body.projectTitle || 'StoryFrame Production Master').trim();
      const inputPayload =
        body.input && typeof body.input === 'object'
          ? (body.input as Record<string, unknown>)
          : {};

      const execution = await executeComposioCreatorAction({
        actionName,
        userUid: decoded.uid,
        projectId,
        projectTitle,
        input: inputPayload,
        skipLiveApis: Boolean(body.skipLiveApis),
      });

      const isSocialPlatform = ['youtube', 'tiktok', 'instagram', 'twitter'].includes(
        execution.appId
      );
      const dbStatus =
        execution.status === 'success'
          ? isSocialPlatform
            ? 'published'
            : 'synced'
          : execution.status === 'requires_connection'
          ? 'blocked_oauth'
          : 'failed';

      await db.insert(publishingJobs).values({
        userUid: decoded.uid,
        projectId,
        platform: `Composio · ${execution.appId.toUpperCase()} (${execution.actionName})`,
        title: projectTitle,
        description: execution.summary,
        tagsJson: {
          composio_execution_id: execution.executionId,
          composio_action: execution.actionName,
          composio_app: execution.appId,
          mode: execution.mode,
          requiresConnection: Boolean(execution.requiresConnection),
          payload: execution.payloadEcho,
        },
        privacyStatus: 'public',
        publishedUrl: execution.externalUrl,
        status: dbStatus,
        errorMessage: execution.errorDetail || null,
      });

      return NextResponse.json({
        execution,
      });
    }

    return NextResponse.json(
      { error: `Unsupported Composio requestType: ${requestType}` },
      { status: 400 }
    );
  } catch (err: unknown) {
    return toApiErrorResponse(err, 'Composio execution error');
  }
}
