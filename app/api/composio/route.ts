import { NextRequest, NextResponse } from 'next/server';
import {
  verifyBearerToken,
  toApiErrorResponse,
  ForbiddenError,
} from '@/src/lib/firebase-admin.ts';
import { verifyProjectOwnership } from '@/src/lib/studio-repository.ts';
import { assertProjectQualityGate, QualityGateError } from '@/src/lib/production-quality-gate.ts';
import { createSignedOAuthState   readJsonRequestBodyWithLimit,
} from '@/src/lib/crypto-and-storage.ts';
import { getServerEnvConfig } from '@/src/lib/env-config.ts';
import {
  STORYFRAME_COMPOSIO_TOOLKITS,
  isAllowedStoryFrameComposioApp,
  isAllowedStoryFrameComposioAction,
  initiateComposioCreatorConnection,
  executeComposioCreatorAction,
} from '@/src/lib/composio-studio.ts';
import { db } from '@/src/db/index.ts';
import { publishingJobs } from '@/src/db/schema.ts';

function normalizeOrigin(raw: string | null | undefined): string | null {
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    return `${parsed.protocol}//${parsed.host}`;
  } catch {
    return null;
  }
}

function resolveRequestOrigin(req: NextRequest): string | null {
  const forwardedHost = (req.headers.get('x-forwarded-host') || '')
    .split(',')[0]
    ?.trim();
  const forwardedProto = (req.headers.get('x-forwarded-proto') || 'https')
    .split(',')[0]
    ?.trim();
  if (forwardedHost) {
    const candidate = normalizeOrigin(`${forwardedProto}://${forwardedHost}`);
    if (candidate) return candidate;
  }
  return normalizeOrigin(req.url);
}

function resolveSafeCallbackOrigin(
  rawOrigin: string | undefined,
  req?: NextRequest
): string {
  const fallback = getServerEnvConfig().appUrl.replace(/\/+$/, '');
  const fallbackOrigin = normalizeOrigin(fallback);
  const requestOrigin = req ? resolveRequestOrigin(req) : null;
  const candidate = normalizeOrigin(rawOrigin);
  if (!candidate) return fallbackOrigin || fallback;
  try {
    const parsed = new URL(candidate);
    if (
      (parsed.protocol === 'https:' &&
        (parsed.hostname.endsWith('.run.app') || parsed.hostname.endsWith('.ai.studio'))) ||
      parsed.hostname === 'localhost' ||
      parsed.hostname === '127.0.0.1' ||
      candidate === fallbackOrigin ||
      candidate === requestOrigin
    ) {
      return candidate;
    }
  } catch {
    // Fallback to configured appUrl
  }
  return fallbackOrigin || fallback;
}

export const dynamic = 'force-dynamic';

export async function GET() {
  const cfg = getServerEnvConfig();
  return NextResponse.json({
    configured: cfg.composio.configured,
    toolkits: STORYFRAME_COMPOSIO_TOOLKITS,
  });
}

export async function POST(req: NextRequest) {
  try {
    const decoded = await verifyBearerToken(req.headers.get('authorization'));
    const parsedBody = await readJsonRequestBodyWithLimit(req, 262144);
    if (!parsedBody.ok) {
      return NextResponse.json({ error: parsedBody.error }, { status: parsedBody.status });
    }
    const body = parsedBody.body;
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

      const safeOrigin = resolveSafeCallbackOrigin(body.origin, req);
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
      await assertProjectQualityGate(projectId);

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

      const dbStatus =
        execution.status === 'success'
          ? 'published'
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
    if (err instanceof QualityGateError) {
      return NextResponse.json(
        { error: err.message, code: 'QUALITY_GATE_FAILED', qualityGate: err.report },
        { status: 409 }
      );
    }
    return toApiErrorResponse(err, 'Composio execution error');
  }
}
