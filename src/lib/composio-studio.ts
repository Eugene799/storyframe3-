import { readJsonResponseWithLimit } from './safe-json-response.ts';
import { getServerEnvConfig } from './env-config.ts';

/**
 * Curated Composio Toolkits strictly relevant to StoryFrame AI creators & video production teams.
 * Non-creator enterprise apps (CRM, HR, DevOps, ticketing like Salesforce, Jira, Zendesk, GitHub)
 * are intentionally excluded and rejected by the allowlist guard.
 */
export type StoryFrameComposioAppId =
  | 'youtube'
  | 'tiktok'
  | 'instagram'
  | 'twitter'
  | 'googledrive'
  | 'notion_sheets';

export type StoryFrameComposioActionName =
  | 'YOUTUBE_UPLOAD_VIDEO'
  | 'YOUTUBE_UPDATE_VIDEO_METADATA'
  | 'TIKTOK_PUBLISH_VIDEO'
  | 'INSTAGRAM_PUBLISH_REEL'
  | 'TWITTER_CREATION_OF_A_POST'
  | 'GOOGLEDRIVE_UPLOAD_FILE'
  | 'NOTION_CREATE_PAGE'
  | 'GOOGLESHEETS_APPEND_ROW';

export interface ComposioCreatorToolkitSpec {
  appId: StoryFrameComposioAppId;
  composioAppSlug: string;
  name: string;
  category: 'social_publishing' | 'cloud_asset_vault' | 'production_tracker';
  studioUseCase: string;
  actions: StoryFrameComposioActionName[];
  defaultScopes: string[];
}

export const STORYFRAME_COMPOSIO_TOOLKITS: ComposioCreatorToolkitSpec[] = [
  {
    appId: 'youtube',
    composioAppSlug: 'youtube',
    name: 'YouTube & YouTube Shorts',
    category: 'social_publishing',
    studioUseCase:
      'Direct upload of 9:16 Shorts & 16:9 5m–15m documentaries with 8-pattern Viral Metadata, chapters, and SRT captions.',
    actions: ['YOUTUBE_UPLOAD_VIDEO', 'YOUTUBE_UPDATE_VIDEO_METADATA'],
    defaultScopes: ['youtube.upload', 'youtube.readonly'],
  },
  {
    appId: 'tiktok',
    composioAppSlug: 'tiktok',
    name: 'TikTok Creator Posting',
    category: 'social_publishing',
    studioUseCase:
      'Managed OAuth vertical video distribution (60s–3m) with automated AI synthetic media disclosure (is_aigc: true).',
    actions: ['TIKTOK_PUBLISH_VIDEO'],
    defaultScopes: ['video.upload', 'video.publish'],
  },
  {
    appId: 'instagram',
    composioAppSlug: 'instagram',
    name: 'Instagram Reels Graph',
    category: 'social_publishing',
    studioUseCase:
      'Automated Reels container creation, 4-word second-layer cover text, and staggered cross-posting.',
    actions: ['INSTAGRAM_PUBLISH_REEL'],
    defaultScopes: ['instagram_content_publish', 'pages_read_engagement'],
  },
  {
    appId: 'twitter',
    composioAppSlug: 'twitter',
    name: 'X (Twitter) Teaser Broadcast',
    category: 'social_publishing',
    studioUseCase:
      'Publish high-curiosity teaser clips, A/B title hooks, and documentary launch links via X API v2.',
    actions: ['TWITTER_CREATION_OF_A_POST'],
    defaultScopes: ['tweet.read', 'tweet.write'],
  },
  {
    appId: 'googledrive',
    composioAppSlug: 'googledrive',
    name: 'Google Drive Master & SRT Vault',
    category: 'cloud_asset_vault',
    studioUseCase:
      'Archive compiled WebM/MP4 masters from Cloudflare R2 along with .SRT subtitle files and 12-agent storyboards into Google Drive.',
    actions: ['GOOGLEDRIVE_UPLOAD_FILE'],
    defaultScopes: ['drive.file'],
  },
  {
    appId: 'notion_sheets',
    composioAppSlug: 'notion',
    name: 'Notion & Google Sheets Content Calendar',
    category: 'production_tracker',
    studioUseCase:
      'Sync the 6-Stage Viral Beat Map, 8-pattern title scores, staggered publish schedule, and $0.03/scene cost ledger to your team tracker.',
    actions: ['NOTION_CREATE_PAGE', 'GOOGLESHEETS_APPEND_ROW'],
    defaultScopes: ['notion.page.write', 'spreadsheets'],
  },
];

const ALLOWED_APPS_SET = new Set<string>(
  STORYFRAME_COMPOSIO_TOOLKITS.map((t) => t.appId)
);

const ALLOWED_ACTIONS_SET = new Set<string>(
  STORYFRAME_COMPOSIO_TOOLKITS.flatMap((t) => t.actions)
);

/**
 * Resolves both the Composio REST API base URL (`https://backend.composio.dev/api`)
 * and the optional Composio MCP server URL (`https://connect.composio.dev/mcp` if configured in COMPOSIO_BASE_URL).
 */
export function resolveComposioEndpoints(rawBaseUrl?: string): {
  restBaseUrl: string;
  mcpUrl: string | null;
} {
  const cleaned = (rawBaseUrl || '').trim().replace(/\/+$/, '');
  if (!cleaned) {
    return {
      restBaseUrl: 'https://backend.composio.dev/api',
      mcpUrl: null,
    };
  }
  if (cleaned.includes('connect.composio.dev') || cleaned.endsWith('/mcp')) {
    return {
      restBaseUrl: 'https://backend.composio.dev/api',
      mcpUrl: cleaned,
    };
  }
  return {
    restBaseUrl: cleaned,
    mcpUrl: null,
  };
}

/**
 * Guard verifying that only video-creator & studio-relevant Composio apps are permitted.
 */
export function isAllowedStoryFrameComposioApp(
  appId: string
): appId is StoryFrameComposioAppId {
  return ALLOWED_APPS_SET.has(appId);
}

/**
 * Guard verifying that only video-creator & studio-relevant Composio actions can be executed.
 */
export function isAllowedStoryFrameComposioAction(
  actionName: string
): actionName is StoryFrameComposioActionName {
  return ALLOWED_ACTIONS_SET.has(actionName);
}

export interface ComposioActionExecutionResult {
  executionId: string;
  actionName: StoryFrameComposioActionName;
  appId: StoryFrameComposioAppId;
  mode: 'live_composio_api' | 'unconnected';
  status: 'success' | 'requires_connection' | 'failed';
  requiresConnection?: boolean;
  externalUrl: string | null;
  summary: string;
  errorDetail?: string;
  executedAt: string;
  payloadEcho: Record<string, unknown>;
}

/**
 * Initiates a managed OAuth connection via Composio v3 Connected Accounts API.
 * Never claims a live connection when Composio fails to issue an OAuth redirect URL.
 */
export async function initiateComposioCreatorConnection(params: {
  appId: string;
  userUid: string;
  callbackOrigin: string;
  stateToken?: string;
}): Promise<{
  appId: StoryFrameComposioAppId;
  authUrl: string | null;
  connectionId: string | null;
  mode: 'live_composio_api' | 'unconnected';
  error?: string;
}> {
  if (!isAllowedStoryFrameComposioApp(params.appId)) {
    throw new Error(
      `Composio toolkit "${params.appId}" is not relevant to StoryFrame AI. Only creator publishing, cloud media vault, and production calendar toolkits are enabled.`
    );
  }

  const toolkit = STORYFRAME_COMPOSIO_TOOLKITS.find((t) => t.appId === params.appId)!;
  const cfg = getServerEnvConfig();
  const { restBaseUrl } = resolveComposioEndpoints(cfg.composio.baseUrl);
  const stateQuery = params.stateToken ? `&state=${encodeURIComponent(params.stateToken)}` : '';
  const redirectUri = `${params.callbackOrigin.replace(/\/+$/, '')}/api/composio/callback?appId=${encodeURIComponent(
    params.appId
  )}${stateQuery}`;

  if (!cfg.composio.configured || !cfg.composio.apiKey) {
    return {
      appId: params.appId,
      authUrl: null,
      connectionId: null,
      mode: 'unconnected',
      error: 'COMPOSIO_API_KEY is not configured in server secrets.',
    };
  }

  try {
    const res = await fetch(`${restBaseUrl}/v3/connected_accounts`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': cfg.composio.apiKey.trim(),
      },
      signal: AbortSignal.timeout(7000),
      body: JSON.stringify({
        toolkit: { slug: toolkit.composioAppSlug },
        user_id: params.userUid,
        redirect_uri: redirectUri,
      }),
    });
    const data = await readJsonResponseWithLimit<any>(res, 1024 * 1024) ?? {};
    if (res.ok) {
      const redirectUrl = data.redirect_url || data.redirectUrl;
      if (redirectUrl) {
        return {
          appId: params.appId,
          authUrl: redirectUrl,
          connectionId: data.id || data.connectedAccountId || `conn_${params.appId}_${Date.now()}`,
          mode: 'live_composio_api',
        };
      }
    }
    return {
      appId: params.appId,
      authUrl: null,
      connectionId: null,
      mode: 'unconnected',
      error:
        data.message ||
        data.error?.message ||
        `Composio OAuth initiation returned HTTP ${res.status}. Verify the "${toolkit.composioAppSlug}" auth config in your Composio dashboard.`,
    };
  } catch (err) {
    return {
      appId: params.appId,
      authUrl: null,
      connectionId: null,
      mode: 'unconnected',
      error: err instanceof Error ? err.message : 'Unable to reach Composio API.',
    };
  }
}

/**
 * Executes an allowlisted creator action through Composio REST API v3 (`/v3/tools/execute/{action}`)
 * or Composio MCP JSON-RPC (`tools/call`). Never fabricates fake external URLs when execution fails
 * or when the user has not connected the required toolkit account.
 */
export async function executeComposioCreatorAction(params: {
  actionName: string;
  userUid: string;
  projectId: number;
  projectTitle: string;
  input: Record<string, unknown>;
  skipLiveApis?: boolean;
}): Promise<ComposioActionExecutionResult> {
  if (!isAllowedStoryFrameComposioAction(params.actionName)) {
    throw new Error(
      `Disallowed Composio action "${params.actionName}". StoryFrame AI only permits curated creator publishing, Google Drive archival, and Notion/Sheets production sync actions.`
    );
  }

  const toolkit = STORYFRAME_COMPOSIO_TOOLKITS.find((t) =>
    t.actions.includes(params.actionName as StoryFrameComposioActionName)
  )!;
  const cfg = getServerEnvConfig();
  const { restBaseUrl, mcpUrl } = resolveComposioEndpoints(cfg.composio.baseUrl);
  const executionId = `cmp_exec_${params.projectId}_${Date.now().toString(36)}`;

  if (!cfg.composio.configured || !cfg.composio.apiKey || params.skipLiveApis) {
    const reason = params.skipLiveApis
      ? `Live execution skipped for ${toolkit.name}; connect your ${toolkit.name} account to publish live.`
      : `COMPOSIO_API_KEY is not configured or ${toolkit.name} is not connected.`;
    return {
      executionId,
      actionName: params.actionName,
      appId: toolkit.appId,
      mode: 'unconnected',
      status: 'requires_connection',
      requiresConnection: true,
      externalUrl: null,
      summary: reason,
      errorDetail: reason,
      executedAt: new Date().toISOString(),
      payloadEcho: params.input,
    };
  }

  const cleanKey = cfg.composio.apiKey.trim();
  const isMediaUploadAction =
    params.actionName === 'YOUTUBE_UPLOAD_VIDEO' ||
    params.actionName === 'TIKTOK_PUBLISH_VIDEO' ||
    params.actionName === 'INSTAGRAM_PUBLISH_REEL' ||
    params.actionName === 'GOOGLEDRIVE_UPLOAD_FILE';
  const requestTimeoutMs = isMediaUploadAction ? 60_000 : 20_000;
  let lastErrorMessage = '';
  let likelyNeedsAuth = false;

  // 1. Try Composio REST v3 tool execution
  try {
    const res = await fetch(`${restBaseUrl}/v3/tools/execute/${params.actionName}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': cleanKey,
      },
      signal: AbortSignal.timeout(requestTimeoutMs),
      body: JSON.stringify({
        user_id: params.userUid,
        arguments: params.input,
      }),
    });

    const data = await readJsonResponseWithLimit<any>(res, 1024 * 1024) ?? {};
    if (res.ok && data?.successful !== false && !data?.error) {
      const liveUrl =
        data.data?.url ||
        data.data?.webViewLink ||
        data.data?.permalink ||
        data.result?.url ||
        null;
      return {
        executionId: data.log_id || data.executionId || executionId,
        actionName: params.actionName,
        appId: toolkit.appId,
        mode: 'live_composio_api',
        status: 'success',
        externalUrl: typeof liveUrl === 'string' ? liveUrl : null,
        summary: `Executed ${params.actionName} via Live Composio API for "${params.projectTitle}".`,
        executedAt: new Date().toISOString(),
        payloadEcho: params.input,
      };
    }

    const rawErr = String(
      data?.error?.message || data?.error || data?.message || `Composio REST returned HTTP ${res.status}`
    );
    lastErrorMessage = rawErr;
    if (
      res.status === 401 ||
      res.status === 403 ||
      res.status === 404 ||
      /connect|account|auth|token|entity/i.test(rawErr)
    ) {
      likelyNeedsAuth = true;
    }
  } catch (err) {
    lastErrorMessage = err instanceof Error ? err.message : 'Composio REST API request failed.';
  }

  // 2. If an MCP URL is configured (e.g. https://connect.composio.dev/mcp), try JSON-RPC tools/call
  if (mcpUrl) {
    try {
      const mcpRes = await fetch(mcpUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
          'x-api-key': cleanKey,
        },
        signal: AbortSignal.timeout(requestTimeoutMs),
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: executionId,
          method: 'tools/call',
          params: {
            name: params.actionName,
            arguments: params.input,
          },
        }),
      });
      const mcpData = await readJsonResponseWithLimit<any>(mcpRes, 1024 * 1024) ?? {};
      if (mcpRes.ok && !mcpData?.error && mcpData?.result?.isError !== true) {
        const mcpUrlOut = mcpData?.result?.url || mcpData?.result?.data?.url || null;
        return {
          executionId,
          actionName: params.actionName,
          appId: toolkit.appId,
          mode: 'live_composio_api',
          status: 'success',
          externalUrl: typeof mcpUrlOut === 'string' ? mcpUrlOut : null,
          summary: `Executed ${params.actionName} via Live Composio MCP for "${params.projectTitle}".`,
          executedAt: new Date().toISOString(),
          payloadEcho: params.input,
        };
      }
      if (mcpData?.error?.message) {
        lastErrorMessage = String(mcpData.error.message);
      }
    } catch (err) {
      lastErrorMessage = lastErrorMessage || (err instanceof Error ? err.message : 'Composio MCP request failed.');
    }
  }

  return {
    executionId,
    actionName: params.actionName,
    appId: toolkit.appId,
    mode: 'live_composio_api',
    status: likelyNeedsAuth ? 'requires_connection' : 'failed',
    requiresConnection: likelyNeedsAuth,
    externalUrl: null,
    summary: likelyNeedsAuth
      ? `Connect your ${toolkit.name} account in Composio before running ${params.actionName}.`
      : `Composio execution for ${params.actionName} did not complete: ${lastErrorMessage}`,
    errorDetail: lastErrorMessage || `No active ${toolkit.name} connection found for this user.`,
    executedAt: new Date().toISOString(),
    payloadEcho: params.input,
  };
}
