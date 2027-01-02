import { createHash } from 'node:crypto';
import { and, desc, eq, inArray, lte, or, sql } from 'drizzle-orm';
import { db } from '../db/index.ts';
import { projects, publishingJobs, publishSubmissionClaims, userSettings, renderJobs } from '../db/schema.ts';
import { getServerEnvConfig } from './env-config.ts';
import {
  decryptOAuthToken,
  encryptOAuthToken,
  generateSignedMediaUrl,
  readObjectFromR2OrLocalVault,
  fetchSafeExternalUrl,
  readResponseBodyWithLimit,
  readJsonResponseWithLimit,
  validateSafeExternalUrl,
} from './crypto-and-storage.ts';
import {
  isStoredYouTubeTokenExpired,
  parseStoredYouTubeOAuthToken,
  refreshYouTubeAccessToken,
  type StoredYouTubeOAuthToken,
} from './youtube-oauth.ts';
import { type ViralPlan } from './viral-planner.ts';
import {
  type ViralMetadata,
  type ViralPlatformId,
  type TitlePattern,
  type AutoPublishJob,
  type AutoPublishPlatformResult,
  cuesToSrt,
  validateAndRepairViralMetadata,
} from './viral-metadata.ts';
import { generateViralMetadataPackage } from './provider-registry.ts';
import { executeComposioCreatorAction } from './composio-studio.ts';
import {
  assertProjectQualityGate,
  evaluateProjectQualityGate,
  qualityGateErrorMessage,
} from './production-quality-gate.ts';

export function isTrustedYouTubeUploadUrl(rawUrl: string): boolean {
  try {
    const url = new URL(rawUrl);
    return (
      url.protocol === 'https:' &&
      url.hostname === 'www.googleapis.com' &&
      !url.username &&
      !url.password &&
      !url.port &&
      url.pathname === '/upload/youtube/v3/videos'
    );
  } catch {
    return false;
  }
}

export interface PlatformAdapterPublishInput {
  user_uid: string;
  project_id: number;
  video_url: string;
  r2_object_key?: string | null;
  thumbnail_url: string;
  title: string;
  description: string;
  tags?: string[];
  hashtags?: string[];
  subtitles_srt: string;
  ai_disclosure: boolean;
  idempotency_key: string;
  scheduled_delay_min: number;
  skip_live_apis?: boolean;
  privacy_status?: 'public' | 'unlisted' | 'private';
}

export interface PlatformAdapterPublishOutput {
  post_id: string;
  url: string;
  status: 'published' | 'scheduled_staggered' | 'blocked_oauth' | 'failed';
  ai_label_applied: boolean;
  error?: string;
  warnings?: string[];
  /** Set to false when retrying the same request cannot succeed. */
  retryable?: boolean;
}

export interface PlatformAdapter {
  platform: ViralPlatformId;
  publish(input: PlatformAdapterPublishInput): Promise<PlatformAdapterPublishOutput>;
}

// Exponential backoff schedule: 1m, 5m, 20m
export const RETRY_BACKOFF_MINUTES = [1, 5, 20] as const;

// Permanent failure messages that will not be fixed by retrying.
const PERMANENT_FAILURE_PATTERNS = [
  /compile a master mp4 render first/i,
  /url rejected/i,
  /must be an image/i,
  /data url is malformed/i,
  /exceeds the .* limit/i,
  /unsupported platform/i,
  /missing video/i,
];

/**
 * Returns false for permanent failures such as missing video, rejected URLs,
 * or client errors. Unknown failures stay retryable to avoid losing posts.
 */
export function isRetryablePublishFailure(output: PlatformAdapterPublishOutput): boolean {
  if (output.status !== 'failed') return false;
  if (typeof output.retryable === 'boolean') return output.retryable;
  const message = output.error || '';
  const httpMatch = /\bHTTP\s+(\d{3})\b/i.exec(message);
  if (httpMatch) {
    const code = Number(httpMatch[1]);
    if (code >= 400 && code < 500 && code !== 408 && code !== 429) return false;
  }
  if (PERMANENT_FAILURE_PATTERNS.some((pattern) => pattern.test(message))) return false;
  return true;
}

// Initial scheduled publish attempt plus up to 3 backoff retries.
const MAX_SCHEDULED_DISPATCH_ATTEMPTS = RETRY_BACKOFF_MINUTES.length + 1;

// A claimed job left in `uploading` longer than this is treated as interrupted.
const STALE_UPLOADING_CLAIM_MS = 10 * 60 * 1000;

/**
 * Generates staggered post delays (5 to 45 minutes between each platform).
 */
export function calculateStaggeredPlatformDelays(
  platforms: ViralPlatformId[],
  seed = 17
): Record<ViralPlatformId, number> {
  const result = {} as Record<ViralPlatformId, number>;
  let cumulativeMinutes = 0;

  platforms.forEach((platform, idx) => {
    if (idx === 0) {
      result[platform] = 0;
    } else {
      const interval = 5 + ((seed * (idx + 3) * 11) % 41); // 5..45 min
      cumulativeMinutes += interval;
      result[platform] = cumulativeMinutes;
    }
  });

  return result;
}

/**
 * A full SHA-256 title digest avoids collisions caused by truncating the title
 * to its first four bytes. The database claim is scoped to the owner as well.
 */
export function createImmediatePublishIdempotencyKey(
  projectId: number,
  platform: ViralPlatformId,
  title: string
): string {
  const titleDigest = createHash('sha256').update(title, 'utf8').digest('hex');
  return `sf_immediate_p${projectId}_${platform}_t${titleDigest}`;
}

function normalizePrivacyStatus(raw: unknown): 'public' | 'unlisted' | 'private' {
  return raw === 'private' || raw === 'unlisted' ? raw : 'public';
}

function buildYouTubeCaptionMultipart(
  boundary: string,
  videoId: string,
  srt: string
): Buffer {
  const metadata = JSON.stringify({
    snippet: { videoId, language: 'en', name: 'English', isDraft: false },
  });
  return Buffer.concat([
    Buffer.from(
      `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${metadata}\r\n`,
      'utf8'
    ),
    Buffer.from(
      `--${boundary}\r\nContent-Type: application/octet-stream\r\n\r\n`,
      'utf8'
    ),
    Buffer.from(srt, 'utf8'),
    Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8'),
  ]);
}

async function uploadYouTubeCaptions(
  accessToken: string,
  videoId: string,
  srt: string
): Promise<{ ok: boolean; error?: string }> {
  if (!srt.trim()) return { ok: true };
  const boundary = `storyframe_${Date.now().toString(36)}_${Math.random()
    .toString(36)
    .slice(2)}`;
  try {
    const body = buildYouTubeCaptionMultipart(boundary, videoId, srt);
    const res = await fetch(
      'https://www.googleapis.com/upload/youtube/v3/captions?uploadType=multipart&part=snippet',
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': `multipart/related; boundary=${boundary}`,
          'Content-Length': String(body.byteLength),
        },
        body: new Uint8Array(body),
        signal: AbortSignal.timeout(20_000),
      }
    );
    if (!res.ok) {
      const errBody = await readJsonResponseWithLimit<any>(res, 512 * 1024) ?? {};
      return {
        ok: false,
        error:
          (errBody as { error?: { message?: string } })?.error?.message ||
          `YouTube caption upload returned HTTP ${res.status}`,
      };
    }
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'YouTube caption upload failed.',
    };
  }
}

async function uploadYouTubeThumbnail(
  accessToken: string,
  videoId: string,
  thumbnailUrl: string
): Promise<{ ok: boolean; error?: string }> {
  if (!thumbnailUrl) return { ok: true };
  try {
    let bytes: Buffer | null = null;
    let contentType = 'image/jpeg';

    if (thumbnailUrl.startsWith('data:')) {
      const match = /^data:([^;]+);base64,(.+)$/i.exec(thumbnailUrl);
      if (!match) return { ok: false, error: 'Thumbnail data URL is malformed.' };
      contentType = (match[1] || '').toLowerCase();
      if (!contentType.startsWith('image/')) {
        return { ok: false, error: 'Thumbnail data URL must be an image.' };
      }
      bytes = Buffer.from(match[2], 'base64');
    } else {
      let fetchUrl = thumbnailUrl;
      if (fetchUrl.startsWith('/')) {
        const appUrl = getServerEnvConfig().appUrl.replace(/\/+$/, '');
        fetchUrl = `${appUrl}${fetchUrl}`;
      }
      const safeCheck = validateSafeExternalUrl(fetchUrl);
      if (!safeCheck.valid) {
        return { ok: false, error: `Thumbnail URL rejected: ${safeCheck.reason}` };
      }
      const dl = await fetchSafeExternalUrl(fetchUrl, { signal: AbortSignal.timeout(12_000), redirect: 'error' });
      if (!dl.ok) {
        return { ok: false, error: `Thumbnail download returned HTTP ${dl.status}` };
      }
      const headerType = (dl.headers.get('content-type') || 'image/jpeg')
        .split(';')[0]
        .trim();
      contentType = headerType.startsWith('image/') ? headerType : 'image/jpeg';
      bytes = (await readResponseBodyWithLimit(dl, 2 * 1024 * 1024)) || Buffer.alloc(0);
    }

    if (!bytes || bytes.byteLength === 0) {
      return { ok: false, error: 'Thumbnail image is empty.' };
    }
    if (bytes.byteLength > 2 * 1024 * 1024) {
      return { ok: false, error: 'Thumbnail exceeds the YouTube 2MB limit.' };
    }

    const res = await fetch(
      `https://www.googleapis.com/upload/youtube/v3/thumbnails/set?videoId=${encodeURIComponent(
        videoId
      )}&uploadType=media`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': contentType,
          'Content-Length': String(bytes.byteLength),
        },
        body: new Uint8Array(bytes),
        signal: AbortSignal.timeout(20_000),
      }
    );
    if (!res.ok) {
      const errBody = await readJsonResponseWithLimit<any>(res, 512 * 1024) ?? {};
      return {
        ok: false,
        error:
          (errBody as { error?: { message?: string } })?.error?.message ||
          `YouTube thumbnail upload returned HTTP ${res.status}`,
      };
    }
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'YouTube thumbnail upload failed.',
    };
  }
}

/**
 * Attempts a real YouTube Data API v3 upload using the user's decrypted Google OAuth token.
 */
async function tryDirectYouTubeOAuthUpload(
  input: PlatformAdapterPublishInput
): Promise<PlatformAdapterPublishOutput | null> {
  if (input.skip_live_apis) return null;
  const [settingsRow] = await db
    .select()
    .from(userSettings)
    .where(eq(userSettings.userUid, input.user_uid));

  if (!settingsRow?.encryptedYoutubeToken) {
    return null;
  }

  let storedToken: StoredYouTubeOAuthToken;
  try {
    storedToken = parseStoredYouTubeOAuthToken(
      decryptOAuthToken(settingsRow.encryptedYoutubeToken)
    );
  } catch {
    return {
      post_id: '',
      url: '',
      status: 'blocked_oauth',
      ai_label_applied: input.ai_disclosure,
      error: 'Saved YouTube OAuth token could not be decrypted. Reconnect your YouTube channel.',
    };
  }

  let accessToken = storedToken.access_token || '';
  const refreshToken = storedToken.refresh_token || '';

  const refreshAndPersist = async (): Promise<
    { ok: true } | { ok: false; reconnectRequired: boolean }
  > => {
    if (!refreshToken) return { ok: false, reconnectRequired: true };
    const refreshed = await refreshYouTubeAccessToken(refreshToken);
    if (!refreshed.ok) return refreshed;
    accessToken = refreshed.accessToken;
    storedToken = {
      ...storedToken,
      access_token: accessToken,
      expiresAt: refreshed.expiresAt,
    };
    try {
      await db
        .update(userSettings)
        .set({
          encryptedYoutubeToken: encryptOAuthToken(JSON.stringify(storedToken)),
          updatedAt: new Date(),
        })
        .where(eq(userSettings.userUid, input.user_uid));
    } catch (error) {
      console.error(
        'Failed to persist refreshed YouTube OAuth token:',
        error instanceof Error ? error.message : String(error)
      );
    }
    return { ok: true };
  };

  const refreshFailureOutput = (reconnectRequired: boolean): PlatformAdapterPublishOutput => ({
    post_id: '',
    url: '',
    status: reconnectRequired ? 'blocked_oauth' : 'failed',
    ai_label_applied: input.ai_disclosure,
    ...(reconnectRequired ? {} : { retryable: true }),
    error: reconnectRequired
      ? 'YouTube authorization is no longer valid. Reconnect your YouTube channel.'
      : 'YouTube OAuth token refresh failed. Retry later or reconnect your YouTube channel.',
  });

  if ((!accessToken || isStoredYouTubeTokenExpired(storedToken)) && refreshToken) {
    const refreshed = await refreshAndPersist();
    if (!refreshed.ok) return refreshFailureOutput(refreshed.reconnectRequired);
  }

  if (!accessToken) {
    return null;
  }

  // Resolve real compiled MP4 buffer from R2 / local vault (or safe video URL)
  let videoBuffer: Buffer | null = null;
  if (input.r2_object_key) {
    const stored = await readObjectFromR2OrLocalVault(input.r2_object_key, 512 * 1024 * 1024);
    if (stored) videoBuffer = stored.buffer;
  }
  if (!videoBuffer && input.video_url.startsWith('http')) {
    const safeCheck = validateSafeExternalUrl(input.video_url);
    if (safeCheck.valid) {
      const dl = await fetchSafeExternalUrl(input.video_url, { signal: AbortSignal.timeout(45_000), redirect: 'error' }).catch(() => null);
      if (dl?.ok) {
        const bytes = await readResponseBodyWithLimit(dl, 512 * 1024 * 1024);
        if (bytes && bytes.byteLength > 1024) videoBuffer = bytes;
      }
    }
  }

  if (!videoBuffer) {
    return {
      post_id: '',
      url: '',
      status: 'failed',
      ai_label_applied: input.ai_disclosure,
      retryable: false,
      error: 'Compile a Master MP4 render first before uploading directly to YouTube.',
    };
  }

  try {
    const privacyStatus = normalizePrivacyStatus(input.privacy_status);
    const initiateResumableUpload = () =>
      fetch(
        'https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status',
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${accessToken}`,
            'Content-Type': 'application/json; charset=UTF-8',
            'X-Upload-Content-Length': String(videoBuffer.byteLength),
            'X-Upload-Content-Type': 'video/mp4',
          },
          signal: AbortSignal.timeout(30_000),
          body: JSON.stringify({
            snippet: {
              title: input.title.slice(0, 100),
              description: input.description.slice(0, 4900),
              tags: (input.tags || []).slice(0, 15),
              categoryId: '28',
            },
            status: {
              privacyStatus,
              selfDeclaredMadeForKids: false,
              containsSyntheticMedia: input.ai_disclosure,
            },
          }),
        }
      );

    // Step 1: Initiate YouTube Resumable Upload session (refresh once on auth failure)
    let initRes = await initiateResumableUpload();
    if (initRes.status === 401 || initRes.status === 403) {
      const refreshed = await refreshAndPersist();
      if (!refreshed.ok) return refreshFailureOutput(refreshed.reconnectRequired);
      initRes = await initiateResumableUpload();
    }

    const uploadLocation = initRes.headers.get('location');
    if (!initRes.ok || !uploadLocation) {
      const errBody = await readJsonResponseWithLimit<any>(initRes, 512 * 1024) ?? {};
      const msg = errBody?.error?.message || `YouTube upload init returned HTTP ${initRes.status}`;
      return {
        post_id: '',
        url: '',
        status: initRes.status === 401 || initRes.status === 403 ? 'blocked_oauth' : 'failed',
        ai_label_applied: input.ai_disclosure,
        error: msg,
      };
    }
    if (!isTrustedYouTubeUploadUrl(uploadLocation)) {
      return {
        post_id: '',
        url: '',
        status: 'failed',
        ai_label_applied: input.ai_disclosure,
        error: 'YouTube returned an untrusted upload destination; the video upload was aborted.',
      };
    }

    // Step 2: Upload real MP4 binary bytes only to Google's official upload endpoint.
    const putRes = await fetch(uploadLocation, {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'video/mp4',
        'Content-Length': String(videoBuffer.byteLength),
      },
      signal: AbortSignal.timeout(300_000),
      redirect: 'error',
      // Buffer is already a Uint8Array; avoid copying up to 512 MB for the fetch body.
      body: videoBuffer as unknown as BodyInit,
    });

    const videoData = await readJsonResponseWithLimit<any>(putRes, 512 * 1024) ?? {};
    if (!putRes.ok || !videoData.id) {
      return {
        post_id: '',
        url: '',
        status: 'failed',
        ai_label_applied: input.ai_disclosure,
        error: videoData?.error?.message || `YouTube video binary upload returned HTTP ${putRes.status}`,
      };
    }

    const videoId = String(videoData.id);
    const warnings: string[] = [];

    // Step 3: Upload SRT captions and custom thumbnail (non-fatal warnings on failure)
    const captionResult = await uploadYouTubeCaptions(
      accessToken,
      videoId,
      input.subtitles_srt || ''
    );
    if (!captionResult.ok) {
      warnings.push(`Captions not uploaded: ${captionResult.error || 'unknown error'}`);
    }
    const thumbnailResult = await uploadYouTubeThumbnail(
      accessToken,
      videoId,
      input.thumbnail_url || ''
    );
    if (!thumbnailResult.ok) {
      warnings.push(`Thumbnail not uploaded: ${thumbnailResult.error || 'unknown error'}`);
    }

    return {
      post_id: videoId,
      url: `https://www.youtube.com/watch?v=${videoId}`,
      status: 'published',
      ai_label_applied: input.ai_disclosure,
      ...(warnings.length > 0 ? { warnings } : {}),
    };
  } catch (err) {
    return {
      post_id: '',
      url: '',
      status: 'failed',
      ai_label_applied: input.ai_disclosure,
      error: err instanceof Error ? err.message : 'Direct YouTube Data API v3 upload failed.',
    };
  }
}

/**
 * Acquires a unique durable claim before calling an external platform. A crash
 * or thrown transport error is recorded as uncertain and is never auto-replayed:
 * the provider may have accepted the request before the connection failed.
 */
export async function executeAdapterWithRetryAndIdempotency(
  adapter: PlatformAdapter,
  input: PlatformAdapterPublishInput,
  maxAttempts = 3
): Promise<{ output: PlatformAdapterPublishOutput; attempts: number }> {
  const [claim] = await db
    .insert(publishSubmissionClaims)
    .values({
      userUid: input.user_uid,
      projectId: input.project_id,
      platform: adapter.platform,
      idempotencyKey: input.idempotency_key,
      status: 'submitting',
    })
    .onConflictDoNothing({
      target: [publishSubmissionClaims.userUid, publishSubmissionClaims.idempotencyKey],
    })
    .returning();

  if (!claim) {
    const [existing] = await db
      .select()
      .from(publishSubmissionClaims)
      .where(
        and(
          eq(publishSubmissionClaims.userUid, input.user_uid),
          eq(publishSubmissionClaims.idempotencyKey, input.idempotency_key)
        )
      )
      .limit(1);
    if (existing?.status === 'published' || existing?.status === 'scheduled') {
      return {
        output: {
          post_id: existing.postId || `claim_${existing.id}`,
          url: existing.publishedUrl || '',
          status: existing.status === 'scheduled' ? 'scheduled_staggered' : 'published',
          ai_label_applied: input.ai_disclosure,
        },
        attempts: 0,
      };
    }
    if (existing?.status === 'blocked_oauth') {
      return {
        output: {
          post_id: '',
          url: '',
          status: 'blocked_oauth',
          ai_label_applied: input.ai_disclosure,
          error: existing.errorMessage || 'Platform authorization is required.',
          retryable: false,
        },
        attempts: 0,
      };
    }
    return {
      output: {
        post_id: '',
        url: '',
        status: 'failed',
        ai_label_applied: input.ai_disclosure,
        error: existing?.status === 'failed'
          ? existing.errorMessage || 'This submission previously failed; use the scheduled retry workflow.'
          : 'A submission with this key is already in progress or has an uncertain outcome. Reconcile the platform post before retrying.',
        retryable: false,
      },
      attempts: 0,
    };
  }

  // Preserve idempotency for posts recorded by the previous short-key implementation.
  // Match the complete stored title and platform metadata as well as the legacy key,
  // so an old four-byte prefix collision cannot suppress a different title.
  const legacyTitlePrefix = Buffer.from(input.title).toString('hex').slice(0, 8);
  const legacyKey = `sf_idem_u${input.user_uid.slice(0, 8)}_p${input.project_id}_${adapter.platform}_${legacyTitlePrefix}`;
  const legacyRows = await db
    .select()
    .from(publishingJobs)
    .where(
      and(
        eq(publishingJobs.userUid, input.user_uid),
        eq(publishingJobs.projectId, input.project_id),
        eq(publishingJobs.idempotencyKey, legacyKey),
        inArray(publishingJobs.status, ['published', 'scheduled'])
      )
    )
    .orderBy(desc(publishingJobs.createdAt))
    .limit(10);
  const legacyRow = legacyRows.find((row) => {
    const meta = (row.tagsJson || {}) as { platform_id?: string };
    return row.title === input.title && meta.platform_id === adapter.platform;
  });
  if (legacyRow) {
    const meta = (legacyRow.tagsJson || {}) as { post_id?: string; ai_label_applied?: boolean };
    const legacyOutput: PlatformAdapterPublishOutput = {
      post_id: meta.post_id || `job_${legacyRow.id}`,
      url: legacyRow.publishedUrl || '',
      status: legacyRow.status === 'scheduled' ? 'scheduled_staggered' : 'published',
      ai_label_applied: Boolean(meta.ai_label_applied ?? input.ai_disclosure),
    };
    await db
      .update(publishSubmissionClaims)
      .set({
        status: legacyRow.status === 'scheduled' ? 'scheduled' : 'published',
        postId: legacyOutput.post_id,
        publishedUrl: legacyOutput.url || null,
        updatedAt: new Date(),
      })
      .where(eq(publishSubmissionClaims.id, claim.id));
    return { output: legacyOutput, attempts: 0 };
  }

  const finishClaim = async (
    status: 'published' | 'scheduled' | 'blocked_oauth' | 'failed' | 'uncertain',
    output: PlatformAdapterPublishOutput
  ) => {
    await db
      .update(publishSubmissionClaims)
      .set({
        status,
        postId: output.post_id || null,
        publishedUrl: output.url || null,
        errorMessage: output.error || null,
        updatedAt: new Date(),
      })
      .where(eq(publishSubmissionClaims.id, claim.id));
  };

  let lastOutput: PlatformAdapterPublishOutput | null = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    let output: PlatformAdapterPublishOutput;
    try {
      output = await adapter.publish(input);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'External platform request failed unexpectedly.';
      const uncertainOutput: PlatformAdapterPublishOutput = {
        post_id: '',
        url: '',
        status: 'failed',
        ai_label_applied: input.ai_disclosure,
        error: `Publish outcome is uncertain; automatic retry suppressed: ${message}`,
        retryable: false,
      };
      await finishClaim('uncertain', uncertainOutput);
      return { output: uncertainOutput, attempts: attempt };
    }

    if (output.status === 'published' || output.status === 'scheduled_staggered') {
      await finishClaim(output.status === 'published' ? 'published' : 'scheduled', output);
      return { output, attempts: attempt };
    }
    if (output.status === 'blocked_oauth') {
      await finishClaim('blocked_oauth', output);
      return { output, attempts: attempt };
    }
    // Immediate submissions retry only when an adapter explicitly certifies the
    // failure as safe to replay. Unknown/ambiguous failures remain terminal.
    if (output.retryable !== true) {
      await finishClaim('failed', output);
      return { output, attempts: attempt };
    }
    lastOutput = output;
  }

  if (lastOutput) {
    await finishClaim('failed', lastOutput);
    return { output: lastOutput, attempts: maxAttempts };
  }
  const fallback: PlatformAdapterPublishOutput = {
    post_id: '',
    url: '',
    status: 'failed',
    ai_label_applied: input.ai_disclosure,
    error: 'Publish failed without a provider result.',
    retryable: false,
  };
  await finishClaim('uncertain', fallback);
  return { output: fallback, attempts: maxAttempts };
}

function mapComposioResultToPublishOutput(
  exec: Awaited<ReturnType<typeof executeComposioCreatorAction>>,
  input: PlatformAdapterPublishInput
): PlatformAdapterPublishOutput {
  if (exec.status === 'success') {
    return {
      post_id: exec.executionId,
      url: exec.externalUrl || '',
      status: 'published',
      ai_label_applied: input.ai_disclosure,
    };
  }
  return {
    post_id: '',
    url: '',
    status: exec.status === 'requires_connection' ? 'blocked_oauth' : 'failed',
    ai_label_applied: input.ai_disclosure,
    error: exec.errorDetail || exec.summary,
  };
}

/**
 * 1. YouTube Adapter (Direct Google OAuth YouTube Data API v3 OR Live Composio YOUTUBE_UPLOAD_VIDEO)
 */
export const youtubeAdapter: PlatformAdapter = {
  platform: 'youtube',
  async publish(input: PlatformAdapterPublishInput): Promise<PlatformAdapterPublishOutput> {
    const directResult = await tryDirectYouTubeOAuthUpload(input);
    if (directResult) {
      return directResult;
    }

    const cfg = getServerEnvConfig();
    if (cfg.composio.configured) {
      const exec = await executeComposioCreatorAction({
        actionName: 'YOUTUBE_UPLOAD_VIDEO',
        userUid: input.user_uid,
        projectId: input.project_id,
        projectTitle: input.title,
        skipLiveApis: input.skip_live_apis,
        input: {
          video_url: input.video_url,
          title: input.title,
          description: input.description,
          tags: input.tags,
          containsSyntheticMedia: input.ai_disclosure,
        },
      });
      return mapComposioResultToPublishOutput(exec, input);
    }

    return {
      post_id: '',
      url: '',
      status: 'blocked_oauth',
      ai_label_applied: input.ai_disclosure,
      error: 'Connect your YouTube Channel via Google OAuth or Composio before publishing.',
    };
  },
};

export const youtubeShortsAdapter: PlatformAdapter = {
  platform: 'youtube_shorts',
  async publish(input: PlatformAdapterPublishInput): Promise<PlatformAdapterPublishOutput> {
    const shortsTitle = input.title.includes('#Shorts') ? input.title : `${input.title} #Shorts`;
    return youtubeAdapter.publish({ ...input, title: shortsTitle });
  },
};

/**
 * 2. TikTok Content Posting API Adapter (Live Composio TIKTOK_PUBLISH_VIDEO)
 */
export const tiktokAdapter: PlatformAdapter = {
  platform: 'tiktok',
  async publish(input: PlatformAdapterPublishInput): Promise<PlatformAdapterPublishOutput> {
    const exec = await executeComposioCreatorAction({
      actionName: 'TIKTOK_PUBLISH_VIDEO',
      userUid: input.user_uid,
      projectId: input.project_id,
      projectTitle: input.title,
      skipLiveApis: input.skip_live_apis,
      input: {
        video_url: input.video_url,
        caption: `${input.title} ${(input.hashtags || []).join(' ')}`.trim(),
        is_aigc: input.ai_disclosure,
      },
    });
    return mapComposioResultToPublishOutput(exec, input);
  },
};

/**
 * 3. Instagram Reels Graph API Adapter (Live Composio INSTAGRAM_PUBLISH_REEL)
 */
export const instagramReelsAdapter: PlatformAdapter = {
  platform: 'instagram_reels',
  async publish(input: PlatformAdapterPublishInput): Promise<PlatformAdapterPublishOutput> {
    const exec = await executeComposioCreatorAction({
      actionName: 'INSTAGRAM_PUBLISH_REEL',
      userUid: input.user_uid,
      projectId: input.project_id,
      projectTitle: input.title,
      skipLiveApis: input.skip_live_apis,
      input: {
        video_url: input.video_url,
        caption: input.description,
        cover_url: input.thumbnail_url,
      },
    });
    return mapComposioResultToPublishOutput(exec, input);
  },
};

/**
 * 4. X (Twitter) API v2 Adapter (Live Composio TWITTER_CREATION_OF_A_POST)
 */
export const xAdapter: PlatformAdapter = {
  platform: 'x',
  async publish(input: PlatformAdapterPublishInput): Promise<PlatformAdapterPublishOutput> {
    const exec = await executeComposioCreatorAction({
      actionName: 'TWITTER_CREATION_OF_A_POST',
      userUid: input.user_uid,
      projectId: input.project_id,
      projectTitle: input.title,
      skipLiveApis: input.skip_live_apis,
      input: {
        text: `${input.title} ${input.video_url}`.trim(),
      },
    });
    return mapComposioResultToPublishOutput(exec, input);
  },
};

/**
 * 5. Farcaster Adapter (Requires configured Neynar signer — never fabricates cast hashes)
 */
export const farcasterAdapter: PlatformAdapter = {
  platform: 'farcaster',
  async publish(input: PlatformAdapterPublishInput): Promise<PlatformAdapterPublishOutput> {
    if (input.skip_live_apis) {
      return {
        post_id: '',
        url: '',
        status: 'blocked_oauth',
        ai_label_applied: false,
        error: 'Live publishing skipped for Farcaster.',
      };
    }

    const cfg = getServerEnvConfig();
    const neynarApiKey = (cfg.neynar.apiKey || '').trim();
    const neynarSignerUuid = (cfg.neynar.signerUuid || '').trim();
    if (!cfg.neynar.configured || !neynarApiKey || !neynarSignerUuid) {
      return {
        post_id: '',
        url: '',
        status: 'blocked_oauth',
        ai_label_applied: false,
        error:
          'Farcaster publishing is not configured. Set NEYNAR_API_KEY and NEYNAR_SIGNER_UUID to publish casts.',
      };
    }
    if (!input.video_url) {
      return {
        post_id: '',
        url: '',
        status: 'failed',
        ai_label_applied: false,
        retryable: false,
        error: 'Compile a Master MP4 render first before publishing to Farcaster.',
      };
    }
    const safeVideoUrl = validateSafeExternalUrl(input.video_url);
    if (!safeVideoUrl.valid) {
      return {
        post_id: '',
        url: '',
        status: 'failed',
        ai_label_applied: false,
        retryable: false,
        error: `Farcaster video URL rejected: ${safeVideoUrl.reason || 'invalid URL'}`,
      };
    }

    const disclosure = input.ai_disclosure ? '\n\nAI-generated with StoryFrame AI.' : '';
    const bodyText = [input.title, input.description, (input.hashtags || []).join(' ')]
      .filter(Boolean)
      .join('\n\n')
      .trim();
    // Always keep the AI disclosure inside the cast length limit.
    const text = `${bodyText.slice(0, Math.max(0, 1000 - disclosure.length)).trimEnd()}${disclosure}`;

    try {
      const res = await fetch('https://api.neynar.com/v2/farcaster/cast', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': neynarApiKey,
        },
        signal: AbortSignal.timeout(15_000),
        body: JSON.stringify({
          signer_uuid: neynarSignerUuid,
          text,
          embeds: [{ url: input.video_url }],
        }),
      });
      const data = (await readJsonResponseWithLimit<any>(res, 512 * 1024) ?? {}) as {
        cast?: { hash?: string; author?: { username?: string } };
        message?: string;
      };
      if (!res.ok || !data.cast?.hash) {
        const credentialsRejected = res.status === 401 || res.status === 403;
        return {
          post_id: '',
          url: '',
          status: credentialsRejected ? 'blocked_oauth' : 'failed',
          ai_label_applied: false,
          error:
            data.message ||
            (credentialsRejected
              ? `Neynar rejected the Farcaster credentials (HTTP ${res.status}). Check NEYNAR_API_KEY and NEYNAR_SIGNER_UUID.`
              : res.ok
              ? 'Neynar returned a response without a cast hash.'
              : `Neynar cast API returned HTTP ${res.status}`),
        };
      }
      const hash = String(data.cast.hash);
      const username = data.cast.author?.username;
      const url = username
        ? `https://warpcast.com/${username}/${hash.slice(0, 10)}`
        : `https://warpcast.com/~/conversations/${hash}`;
      return {
        post_id: hash,
        url,
        status: 'published',
        ai_label_applied: false,
      };
    } catch (err) {
      return {
        post_id: '',
        url: '',
        status: 'failed',
        ai_label_applied: false,
        error:
          err instanceof Error
            ? `Farcaster cast publishing failed: ${err.message}`
            : 'Farcaster cast publishing failed.',
      };
    }
  },
};

export const PLATFORM_ADAPTER_REGISTRY: Record<ViralPlatformId, PlatformAdapter> = {
  youtube: youtubeAdapter,
  youtube_shorts: youtubeShortsAdapter,
  tiktok: tiktokAdapter,
  instagram_reels: instagramReelsAdapter,
  x: xAdapter,
  farcaster: farcasterAdapter,
};

const PLATFORM_DISPLAY_NAMES: Record<ViralPlatformId, string> = {
  youtube: 'YouTube',
  youtube_shorts: 'YouTube Shorts',
  tiktok: 'TikTok',
  instagram_reels: 'Instagram Reels',
  x: 'X (Twitter)',
  farcaster: 'Farcaster',
};

/**
 * Runs the 7-step Auto-Publisher workflow with durable PostgreSQL idempotency and honest OAuth/API reporting.
 */
export async function executeAutoPublishPipeline(params: {
  projectId: number;
  userUid: string;
  videoUrl: string;
  thumbnailUrl: string;
  plan: ViralPlan;
  platforms: ViralPlatformId[];
  manualReviewMode?: boolean;
  aiDisclosureEnabled?: boolean;
  existingMetadata?: ViralMetadata;
  selectedTitlePattern?: TitlePattern;
  recentPatterns?: TitlePattern[];
  skipLiveApis?: boolean;
  privacyStatus?: 'public' | 'unlisted' | 'private';
}): Promise<{ job: AutoPublishJob; dbRecordsCreated: number }> {
  await assertProjectQualityGate(params.projectId);
  const jobId = `pubjob_${params.projectId}_${Date.now()}`;
  const platforms: ViralPlatformId[] =
    params.platforms && params.platforms.length > 0
      ? params.platforms
      : ['youtube', 'youtube_shorts', 'tiktok', 'instagram_reels', 'x', 'farcaster'];
  const manualReviewMode = Boolean(params.manualReviewMode);
  const aiDisclosureEnabled = params.aiDisclosureEnabled !== false;
  const privacyStatus = normalizePrivacyStatus(params.privacyStatus);

  // Resolve latest compiled MP4 object key for this project (if rendered)
  const [latestRenderRow] = await db
    .select()
    .from(renderJobs)
    .where(and(eq(renderJobs.projectId, params.projectId), eq(renderJobs.status, 'completed')))
    .orderBy(desc(renderJobs.createdAt))
    .limit(1);
  const latestRender = latestRenderRow || null;
  const resolvedVideoUrl = params.videoUrl || latestRender?.outputUrl || '';

  // Step 2: Run Viral Metadata Writer (or validate provided metadata)
  let metadata: ViralMetadata;
  if (params.existingMetadata) {
    metadata = validateAndRepairViralMetadata(params.existingMetadata, params.plan, params.recentPatterns);
  } else {
    const generated = await generateViralMetadataPackage({
      plan: params.plan,
      platforms,
      subtitlesEnabled: true,
      recentPatterns: params.recentPatterns,
      skipLiveApis: params.skipLiveApis,
    });
    metadata = generated.metadata;
  }

  // Step 3: Quality Gate (honesty >= 8 && relevance >= 8)
  if (metadata.check.scores.honesty < 8 || metadata.check.scores.relevance < 8) {
    metadata = validateAndRepairViralMetadata(metadata, params.plan, params.recentPatterns);
  }

  const subtitlesSrt = metadata.subtitles?.cues ? cuesToSrt(metadata.subtitles.cues) : '';
  const staggerMap = calculateStaggeredPlatformDelays(platforms, params.projectId + platforms.length);

  const chosenCandidate =
    metadata.titles.candidates.find((c) => c.pattern === params.selectedTitlePattern) ||
    metadata.titles.candidates.find((c) => c.text === metadata.titles.primary) ||
    metadata.titles.candidates[0];
  const winningPattern: TitlePattern = chosenCandidate?.pattern || 'result_first';

  // If quality gate still fails OR manual review mode is enabled, stop at `needs_review`
  const qualityGateFailed = metadata.check.scores.honesty < 8 || metadata.check.scores.relevance < 8;
  if (qualityGateFailed || manualReviewMode) {
    const heldResults: AutoPublishPlatformResult[] = platforms.map((platform) => ({
      platform,
      status: 'needs_review',
      post_id: '',
      url: '',
      published_at: new Date(Date.now() + staggerMap[platform] * 60000).toISOString(),
      scheduled_delay_min: staggerMap[platform],
      title_pattern_used: winningPattern,
      ai_label_applied: aiDisclosureEnabled,
      idempotency_key: `${jobId}:${platform}`,
      attempts: 0,
    }));

    const [createdRecord] = await db
      .insert(publishingJobs)
      .values({
        userUid: params.userUid,
        projectId: params.projectId,
        platform: platforms.map((p) => PLATFORM_DISPLAY_NAMES[p]).join(', '),
        title: metadata.titles.primary,
        description: metadata.platforms[0]?.description || '',
        tagsJson: {
          job_id: jobId,
          status: 'needs_review',
          manual_review_mode: manualReviewMode,
          ai_disclosure_enabled: aiDisclosureEnabled,
          title_pattern_used: winningPattern,
          ab_test_title: metadata.titles.ab_test_title,
          thumbnail_text: metadata.titles.thumbnail_text,
          subtitles_srt_preview: subtitlesSrt.slice(0, 600),
          check_scores: metadata.check.scores,
          results: heldResults,
        },
        privacyStatus: 'private',
        status: 'needs_review',
        idempotencyKey: `${jobId}:review`,
      })
      .returning();

    return {
      job: {
        job_id: jobId,
        user_id: params.userUid,
        project_id: params.projectId,
        video_url: resolvedVideoUrl,
        thumbnail_url: params.thumbnailUrl,
        platforms,
        status: 'needs_review',
        manual_review_mode: manualReviewMode,
        ai_disclosure_enabled: aiDisclosureEnabled,
        metadata,
        subtitles_srt: subtitlesSrt,
        results: heldResults,
        attempts: 1,
      },
      dbRecordsCreated: createdRecord ? 1 : 0,
    };
  }

  // Step 5 & 6: Publish immediate platform (delay = 0) and schedule or attempt staggered platforms
  const settled = await Promise.allSettled(
    platforms.map(async (platformId): Promise<AutoPublishPlatformResult> => {
      const adapter = PLATFORM_ADAPTER_REGISTRY[platformId];
      const platformMeta =
        metadata.platforms.find((p) => p.platform === platformId) || {
          platform: platformId,
          title: metadata.titles.primary,
          description: metadata.platforms[0]?.description || metadata.titles.primary,
          tags: [],
          hashtags: ['#StoryFrameAI'],
        };

      const delayMin = staggerMap[platformId] ?? 0;
      const scheduledTimestamp = new Date(Date.now() + delayMin * 60000);
      const idempotencyKey = createImmediatePublishIdempotencyKey(params.projectId, platformId, platformMeta.title);

      // Stagger later platforms instead of posting everything at once.
      if (delayMin > 0) {
        return {
          platform: platformId,
          status: 'scheduled_staggered',
          post_id: '',
          url: '',
          published_at: scheduledTimestamp.toISOString(),
          scheduled_delay_min: delayMin,
          title_pattern_used: winningPattern,
          ai_label_applied: aiDisclosureEnabled,
          idempotency_key: idempotencyKey,
          attempts: 0,
        };
      }

      const { output, attempts } = await executeAdapterWithRetryAndIdempotency(adapter, {
        user_uid: params.userUid,
        project_id: params.projectId,
        video_url: resolvedVideoUrl,
        r2_object_key: latestRender?.r2ObjectKey || null,
        thumbnail_url: params.thumbnailUrl,
        title: platformMeta.title,
        description: platformMeta.description,
        tags: platformMeta.tags,
        hashtags: platformMeta.hashtags,
        subtitles_srt: subtitlesSrt,
        ai_disclosure: aiDisclosureEnabled,
        idempotency_key: idempotencyKey,
        scheduled_delay_min: delayMin,
        skip_live_apis: params.skipLiveApis,
        privacy_status: privacyStatus,
      });

      return {
        platform: platformId,
        status: output.status,
        post_id: output.post_id,
        url: output.url,
        published_at: scheduledTimestamp.toISOString(),
        scheduled_delay_min: delayMin,
        title_pattern_used: winningPattern,
        ai_label_applied: output.ai_label_applied,
        idempotency_key: idempotencyKey,
        attempts,
        error: output.error,
        warnings: output.warnings,
      };
    })
  );

  const results: AutoPublishPlatformResult[] = settled.map((res, idx) => {
    const platformId = platforms[idx];
    if (res.status === 'fulfilled') {
      return res.value;
    }
    return {
      platform: platformId,
      status: 'failed',
      post_id: '',
      url: '',
      published_at: new Date().toISOString(),
      scheduled_delay_min: staggerMap[platformId] ?? 0,
      title_pattern_used: winningPattern,
      ai_label_applied: aiDisclosureEnabled,
      idempotency_key: createImmediatePublishIdempotencyKey(
        params.projectId,
        platformId,
        metadata.platforms.find((item) => item.platform === platformId)?.title || metadata.titles.primary
      ),
      attempts: 0,
      error: res.reason instanceof Error ? res.reason.message : 'Platform submission failed before a result was recorded.',
    };
  });

  // Step 7: Persist every platform publish record to PostgreSQL `publishing_jobs` with durable idempotencyKey
  let dbRecordsCreated = 0;
  for (const r of results) {
    const platformMeta = metadata.platforms.find((p) => p.platform === r.platform);
    const dbStatus =
      r.status === 'published'
        ? 'published'
        : r.status === 'scheduled_staggered'
        ? 'scheduled'
        : r.status === 'blocked_oauth'
        ? 'blocked_oauth'
        : 'failed';

    await db.insert(publishingJobs).values({
      userUid: params.userUid,
      projectId: params.projectId,
      platform: PLATFORM_DISPLAY_NAMES[r.platform],
      title: platformMeta?.title || metadata.titles.primary,
      description: platformMeta?.description || '',
      tagsJson: {
        job_id: jobId,
        platform_id: r.platform,
        post_id: r.post_id,
        title_pattern_used: r.title_pattern_used,
        ab_test_title: metadata.titles.ab_test_title,
        thumbnail_text: metadata.titles.thumbnail_text,
        scheduled_delay_min: r.scheduled_delay_min,
        ai_label_applied: r.ai_label_applied,
        idempotency_key: r.idempotency_key,
        attempts: r.attempts,
        backoff_policy: '1m -> 5m -> 20m (3 retries max)',
        tags: platformMeta?.tags || [],
        hashtags: platformMeta?.hashtags || [],
        chapters: platformMeta?.chapters || [],
        check_scores: metadata.check.scores,
        warnings: r.warnings || [],
        // Payload needed when a scheduled job is dispatched later by the worker.
        video_url: resolvedVideoUrl,
        r2_object_key: latestRender?.r2ObjectKey || null,
        thumbnail_url: params.thumbnailUrl,
        subtitles_srt: subtitlesSrt,
        privacy_status: privacyStatus,
        skip_live_apis: Boolean(params.skipLiveApis),
      },
      privacyStatus,
      scheduledAt: dbStatus === 'scheduled' ? new Date(r.published_at) : null,
      publishedUrl: r.url || null,
      status: dbStatus,
      idempotencyKey: r.idempotency_key,
      errorMessage: r.error || null,
      viewsCount: 0,
      likesCount: 0,
      retentionPct: 0,
    });
    dbRecordsCreated++;
  }

  const anyPublished = results.some((r) => r.status === 'published' || r.status === 'scheduled_staggered');
  const allBlockedOAuth = results.every((r) => r.status === 'blocked_oauth');

  return {
    job: {
      job_id: jobId,
      user_id: params.userUid,
      project_id: params.projectId,
      video_url: resolvedVideoUrl,
      thumbnail_url: params.thumbnailUrl,
      platforms,
      status: anyPublished ? 'done' : allBlockedOAuth ? 'blocked_oauth' : 'failed',
      manual_review_mode: manualReviewMode,
      ai_disclosure_enabled: aiDisclosureEnabled,
      metadata,
      subtitles_srt: subtitlesSrt,
      results,
      attempts: 1,
    },
    dbRecordsCreated,
  };
}

type ScheduledPublishMeta = {
  platform_id?: ViralPlatformId;
  tags?: string[];
  hashtags?: string[];
  ai_label_applied?: boolean;
  r2_object_key?: string | null;
  video_url?: string;
  thumbnail_url?: string;
  subtitles_srt?: string;
  privacy_status?: 'public' | 'unlisted' | 'private';
  skip_live_apis?: boolean;
  dispatch_attempts?: number;
  dispatch_claimed_at?: string;
  dispatch_last_error?: string;
  dispatch_next_retry_at?: string;
  dispatch_submission_token?: string;
  dispatch_submission_started_at?: string;
  post_id?: string;
  warnings?: string[];
} & Record<string, unknown>;

const PLATFORM_ID_BY_DISPLAY_NAME: Record<string, ViralPlatformId> = {
  youtube: 'youtube',
  'youtube shorts': 'youtube_shorts',
  tiktok: 'tiktok',
  instagram: 'instagram_reels',
  'instagram reels': 'instagram_reels',
  x: 'x',
  'x (twitter)': 'x',
  twitter: 'x',
  farcaster: 'farcaster',
};

function normalizeScheduledMeta(raw: unknown): ScheduledPublishMeta {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    return { ...(raw as Record<string, unknown>) } as ScheduledPublishMeta;
  }
  return {};
}

function resolveScheduledPlatformId(
  meta: ScheduledPublishMeta,
  platformLabel: string
): ViralPlatformId | null {
  const raw = meta.platform_id;
  if (
    typeof raw === 'string' &&
    Object.prototype.hasOwnProperty.call(PLATFORM_ADAPTER_REGISTRY, raw)
  ) {
    return raw as ViralPlatformId;
  }
  const composioApp = typeof meta.composio_app === 'string' ? meta.composio_app.trim().toLowerCase() : '';
  if (composioApp && PLATFORM_ID_BY_DISPLAY_NAME[composioApp]) {
    return PLATFORM_ID_BY_DISPLAY_NAME[composioApp];
  }
  const normalizedLabel = platformLabel.trim().toLowerCase();
  if (PLATFORM_ID_BY_DISPLAY_NAME[normalizedLabel]) {
    return PLATFORM_ID_BY_DISPLAY_NAME[normalizedLabel];
  }
  const composioPrefixMatch = /^composio\s*·\s*([a-z0-9_]+)/i.exec(normalizedLabel);
  if (composioPrefixMatch?.[1]) {
    const matched = PLATFORM_ID_BY_DISPLAY_NAME[composioPrefixMatch[1].toLowerCase()];
    if (matched) return matched;
  }
  return null;
}

async function resolveScheduledVideoUrl(meta: ScheduledPublishMeta): Promise<string> {
  if (meta.r2_object_key) {
    try {
      const signed = await generateSignedMediaUrl({
        objectKey: meta.r2_object_key,
        operation: 'get',
        contentType: 'video/mp4',
        expiresInSec: 3600,
      });
      const appUrl = getServerEnvConfig().appUrl.replace(/\/+$/, '');
      return signed.signedUrl.startsWith('/') ? `${appUrl}${signed.signedUrl}` : signed.signedUrl;
    } catch {
      // Fall through to the stored video URL when fresh signing is unavailable.
    }
  }
  return typeof meta.video_url === 'string' ? meta.video_url : '';
}

function buildDispatchTags(
  meta: ScheduledPublishMeta,
  attempts: number,
  errorMessage: string,
  nextRetryAt: Date | null
): ScheduledPublishMeta {
  const nextMeta: ScheduledPublishMeta = {
    ...meta,
    dispatch_attempts: attempts,
    dispatch_last_error: errorMessage,
  };
  delete nextMeta.dispatch_claimed_at;
  delete nextMeta.dispatch_submission_token;
  delete nextMeta.dispatch_submission_started_at;
  if (nextRetryAt) {
    nextMeta.dispatch_next_retry_at = nextRetryAt.toISOString();
  } else {
    delete nextMeta.dispatch_next_retry_at;
  }
  return nextMeta;
}

/**
 * Stops a job whose last attempt never recorded a result. The platform may
 * already have accepted the post, so this job must not post again on its own.
 */
async function markScheduledDispatchUncertain(
  jobId: number,
  meta: ScheduledPublishMeta,
  expectedClaimedAt: string | null
): Promise<boolean> {
  const nextMeta: ScheduledPublishMeta = { ...meta };
  delete nextMeta.dispatch_claimed_at;
  delete nextMeta.dispatch_last_error;
  delete nextMeta.dispatch_next_retry_at;
  const updatedRows = await db
    .update(publishingJobs)
    .set({
      status: 'failed',
      scheduledAt: null,
      errorMessage:
        'The previous publish attempt did not confirm a result. The post may already be live. Check the platform before requeuing this job.',
      tagsJson: nextMeta,
    })
    .where(and(eq(publishingJobs.id, jobId), matchesUploadClaim(expectedClaimedAt)))
    .returning({ id: publishingJobs.id });
  return updatedRows.length > 0;
}

/**
 * Matches the exact `uploading` claim token in `tagsJson.dispatch_claimed_at`.
 * Old workers can only write back while their own claim is still current.
 */
function matchesUploadClaim(expectedClaimedAt: string | null) {
  return and(
    eq(publishingJobs.status, 'uploading'),
    sql`${publishingJobs.tagsJson}->>'dispatch_claimed_at' is not distinct from ${expectedClaimedAt}`
  );
}

async function markScheduledDispatchFailure(
  jobId: number,
  meta: ScheduledPublishMeta,
  attempts: number,
  errorMessage: string,
  expectedClaimedAt?: string | null,
  permanent = false
): Promise<'retry_scheduled' | 'failed' | 'skipped'> {
  const shouldRetry = !permanent && attempts < MAX_SCHEDULED_DISPATCH_ATTEMPTS;
  const retryDelayMinutes = shouldRetry
    ? RETRY_BACKOFF_MINUTES[Math.min(attempts - 1, RETRY_BACKOFF_MINUTES.length - 1)]
    : 0;
  const nextRetryAt = shouldRetry ? new Date(Date.now() + retryDelayMinutes * 60_000) : null;
  const nextMeta = buildDispatchTags(meta, attempts, errorMessage, nextRetryAt);
  const guard =
    expectedClaimedAt === undefined
      ? inArray(publishingJobs.status, ['scheduled', 'uploading'])
      : matchesUploadClaim(expectedClaimedAt);

  const updatedRows = await db
    .update(publishingJobs)
    .set({
      status: shouldRetry ? 'scheduled' : 'failed',
      scheduledAt: nextRetryAt,
      errorMessage: shouldRetry
        ? `Attempt ${attempts}/${MAX_SCHEDULED_DISPATCH_ATTEMPTS} failed. Retry in ${retryDelayMinutes} minute(s): ${errorMessage}`
        : errorMessage,
      tagsJson: nextMeta,
    })
    .where(and(eq(publishingJobs.id, jobId), guard))
    .returning({ id: publishingJobs.id });

  if (updatedRows.length === 0) return 'skipped';
  return shouldRetry ? 'retry_scheduled' : 'failed';
}

async function markScheduledDispatchBlocked(
  jobId: number,
  meta: ScheduledPublishMeta,
  attempts: number,
  errorMessage: string,
  expectedClaimedAt: string | null
): Promise<boolean> {
  const nextMeta = buildDispatchTags(meta, attempts, errorMessage, null);
  const updatedRows = await db
    .update(publishingJobs)
    .set({
      status: 'blocked_oauth',
      scheduledAt: null,
      errorMessage,
      tagsJson: nextMeta,
    })
    .where(and(eq(publishingJobs.id, jobId), matchesUploadClaim(expectedClaimedAt)))
    .returning({ id: publishingJobs.id });
  return updatedRows.length > 0;
}

/**
 * Recovers scheduled jobs stuck in `uploading` after a worker crash or restart.
 */
async function recoverStaleUploadingPublishingJobs(
  userUid: string
): Promise<{ retriedCount: number; failedCount: number }> {
  const uploadingJobs = await db
    .select()
    .from(publishingJobs)
    .where(and(eq(publishingJobs.userUid, userUid), eq(publishingJobs.status, 'uploading')));

  let retriedCount = 0;
  let failedCount = 0;
  const now = Date.now();

  for (const row of uploadingJobs) {
    const meta = normalizeScheduledMeta(row.tagsJson);
    const claimedAtMs =
      typeof meta.dispatch_claimed_at === 'string'
        ? Date.parse(meta.dispatch_claimed_at)
        : Number.NaN;
    if (Number.isFinite(claimedAtMs) && now - claimedAtMs < STALE_UPLOADING_CLAIM_MS) {
      continue;
    }

    const expectedClaimedAt =
      typeof meta.dispatch_claimed_at === 'string' ? meta.dispatch_claimed_at : null;

    // The worker died after it started the platform call. The post may be live,
    // so stop here instead of risking a duplicate post.
    if (typeof meta.dispatch_submission_token === 'string' && meta.dispatch_submission_token.trim()) {
      if (await markScheduledDispatchUncertain(row.id, meta, expectedClaimedAt)) {
        failedCount++;
      }
      continue;
    }

    const attempts = Math.max(1, Number(meta.dispatch_attempts) || 1);
    const outcome = await markScheduledDispatchFailure(
      row.id,
      meta,
      attempts,
      'The previous publish attempt did not finish. The job was recovered.',
      expectedClaimedAt
    );
    if (outcome === 'retry_scheduled') retriedCount++;
    else if (outcome === 'failed') failedCount++;
  }

  return { retriedCount, failedCount };
}

export type RequeueScheduledJobResult =
  | { status: 'requeued'; job: typeof publishingJobs.$inferSelect }
  | { status: 'not_found' }
  | { status: 'invalid_status'; currentStatus: string }
  | { status: 'quality_gate_failed'; error: string }
  | { status: 'unsupported_platform'; platform: string };

/**
 * Requeues a failed or OAuth-blocked publishing job owned by the given user.
 * Resets the dispatch retry count so the job gets a fresh set of attempts.
 */
export async function requeueScheduledPublishingJob(params: {
  jobId: number;
  userUid: string;
}): Promise<RequeueScheduledJobResult> {
  if (!Number.isInteger(params.jobId) || params.jobId <= 0 || !params.userUid) {
    return { status: 'not_found' };
  }

  const [ownedRow] = await db
    .select({ job: publishingJobs })
    .from(publishingJobs)
    .innerJoin(projects, eq(projects.id, publishingJobs.projectId))
    .where(
      and(
        eq(publishingJobs.id, params.jobId),
        eq(publishingJobs.userUid, params.userUid),
        eq(projects.userUid, params.userUid)
      )
    )
    .limit(1);

  if (!ownedRow) {
    return { status: 'not_found' };
  }

  const current = ownedRow.job;
  if (current.status !== 'failed' && current.status !== 'blocked_oauth') {
    return { status: 'invalid_status', currentStatus: current.status };
  }

  const meta = normalizeScheduledMeta(current.tagsJson);
  const resolvedPlatformId = resolveScheduledPlatformId(meta, current.platform);
  if (!resolvedPlatformId) {
    return { status: 'unsupported_platform', platform: current.platform };
  }

  // If the job previously failed the quality gate, verify the blockers are resolved
  // before putting it back into the background worker queue.
  if (typeof current.errorMessage === 'string' && current.errorMessage.startsWith('Quality gate failed:')) {
    const qualityGate = await evaluateProjectQualityGate(current.projectId);
    if (!qualityGate.passed) {
      return { status: 'quality_gate_failed', error: qualityGateErrorMessage(qualityGate) };
    }
  }

  const requeuedMeta: ScheduledPublishMeta = {
    ...meta,
    platform_id: resolvedPlatformId,
    dispatch_attempts: 0,
  };
  delete requeuedMeta.dispatch_claimed_at;
  delete requeuedMeta.dispatch_last_error;
  delete requeuedMeta.dispatch_next_retry_at;
  delete requeuedMeta.dispatch_submission_token;
  delete requeuedMeta.dispatch_submission_started_at;

  const [requeued] = await db
    .update(publishingJobs)
    .set({
      status: 'scheduled',
      scheduledAt: new Date(),
      errorMessage: null,
      tagsJson: requeuedMeta,
    })
    .where(
      and(
        eq(publishingJobs.id, params.jobId),
        eq(publishingJobs.userUid, params.userUid),
        inArray(publishingJobs.status, ['failed', 'blocked_oauth'])
      )
    )
    .returning();

  if (!requeued) {
    const [latest] = await db
      .select({ status: publishingJobs.status })
      .from(publishingJobs)
      .where(
        and(
          eq(publishingJobs.id, params.jobId),
          eq(publishingJobs.userUid, params.userUid)
        )
      )
      .limit(1);
    return latest
      ? { status: 'invalid_status', currentStatus: latest.status }
      : { status: 'not_found' };
  }

  return { status: 'requeued', job: requeued };
}

/**
 * Dispatches any scheduled publishing jobs whose `scheduledAt <= NOW()` for a given user.
 * Claims each job atomically, isolates job errors, and retries transient failures with backoff.
 */
export async function dispatchDueScheduledPublishingJobs(userUid: string): Promise<{
  checkedCount: number;
  dispatchedCount: number;
  failedCount: number;
  retriedCount: number;
  blockedCount: number;
  qualityGateFailedCount: number;
}> {
  const recovered = await recoverStaleUploadingPublishingJobs(userUid);
  let failedCount = recovered.failedCount;
  let retriedCount = recovered.retriedCount;
  let blockedCount = 0;
  let qualityGateFailedCount = 0;

  const dueJobs = await db
    .select()
    .from(publishingJobs)
    .where(
      and(
        eq(publishingJobs.userUid, userUid),
        eq(publishingJobs.status, 'scheduled'),
        lte(publishingJobs.scheduledAt, new Date())
      )
    );

  let dispatchedCount = 0;

  for (const row of dueJobs) {
    const meta = normalizeScheduledMeta(row.tagsJson);
    try {
      const qualityGate = await evaluateProjectQualityGate(row.projectId);
      if (!qualityGate.passed) {
        const updatedRows = await db
          .update(publishingJobs)
          .set({
            status: 'failed',
            scheduledAt: null,
            errorMessage: qualityGateErrorMessage(qualityGate),
          })
          .where(
            and(eq(publishingJobs.id, row.id), eq(publishingJobs.status, 'scheduled'))
          )
          .returning({ id: publishingJobs.id });
        if (updatedRows.length > 0) {
          failedCount++;
          qualityGateFailedCount++;
        }
        continue;
      }

      const platformId = resolveScheduledPlatformId(meta, row.platform);
      if (!platformId) {
        const updatedRows = await db
          .update(publishingJobs)
          .set({
            status: 'failed',
            scheduledAt: null,
            errorMessage: `Scheduled publish failed: unsupported platform "${row.platform}".`,
          })
          .where(
            and(eq(publishingJobs.id, row.id), eq(publishingJobs.status, 'scheduled'))
          )
          .returning({ id: publishingJobs.id });
        if (updatedRows.length > 0) failedCount++;
        continue;
      }

      const adapter = PLATFORM_ADAPTER_REGISTRY[platformId];
      const previousAttempts = Number(meta.dispatch_attempts) || 0;
      const attempt = previousAttempts + 1;
      const claimedMeta: ScheduledPublishMeta = {
        ...meta,
        platform_id: platformId,
        dispatch_attempts: attempt,
        dispatch_claimed_at: new Date().toISOString(),
      };

      const claimedRows = await db
        .update(publishingJobs)
        .set({ status: 'uploading', tagsJson: claimedMeta })
        .where(
          and(eq(publishingJobs.id, row.id), eq(publishingJobs.status, 'scheduled'))
        )
        .returning({ id: publishingJobs.id });
      if (claimedRows.length === 0) continue;
      const claimToken = claimedMeta.dispatch_claimed_at as string;
      const submissionToken = row.idempotencyKey || `due_${row.id}`;
      const submittedMeta: ScheduledPublishMeta = {
        ...claimedMeta,
        dispatch_submission_token: submissionToken,
        dispatch_submission_started_at: new Date().toISOString(),
      };

      // Persist the submission marker before calling the platform. If this
      // worker crashes, the marker stops the next worker from posting again.
      const submittedRows = await db
        .update(publishingJobs)
        .set({ tagsJson: submittedMeta })
        .where(and(eq(publishingJobs.id, row.id), matchesUploadClaim(claimToken)))
        .returning({ id: publishingJobs.id });
      if (submittedRows.length === 0) continue;

      let output: PlatformAdapterPublishOutput;
      try {
        const videoUrl = await resolveScheduledVideoUrl(submittedMeta);
        output = await adapter.publish({
          user_uid: userUid,
          project_id: row.projectId,
          video_url: videoUrl,
          r2_object_key: meta.r2_object_key || null,
          thumbnail_url: typeof meta.thumbnail_url === 'string' ? meta.thumbnail_url : '',
          title: row.title,
          description: row.description,
          tags: Array.isArray(meta.tags) ? meta.tags : undefined,
          hashtags: Array.isArray(meta.hashtags) ? meta.hashtags : undefined,
          subtitles_srt: typeof meta.subtitles_srt === 'string' ? meta.subtitles_srt : '',
          ai_disclosure: meta.ai_label_applied !== false,
          idempotency_key: row.idempotencyKey || `due_${row.id}`,
          scheduled_delay_min: 0,
          privacy_status: normalizePrivacyStatus(meta.privacy_status ?? row.privacyStatus),
          skip_live_apis: meta.skip_live_apis === true,
        });
      } catch (err) {
        const message =
          err instanceof Error ? err.message : 'Scheduled publish failed with an unknown error.';
        const outcome = await markScheduledDispatchFailure(
          row.id,
          submittedMeta,
          attempt,
          message,
          claimToken
        );
        if (outcome === 'retry_scheduled') retriedCount++;
        else if (outcome === 'failed') failedCount++;
        continue;
      }

      if (output.status === 'published') {
        const publishedMeta: ScheduledPublishMeta = {
          ...submittedMeta,
          post_id: output.post_id || '',
          warnings: output.warnings || [],
        };
        delete publishedMeta.dispatch_claimed_at;
        delete publishedMeta.dispatch_last_error;
        delete publishedMeta.dispatch_next_retry_at;
        delete publishedMeta.dispatch_submission_token;
        delete publishedMeta.dispatch_submission_started_at;
        const updatedRows = await db
          .update(publishingJobs)
          .set({
            status: 'published',
            publishedUrl: output.url || null,
            errorMessage: null,
            tagsJson: publishedMeta,
          })
          .where(and(eq(publishingJobs.id, row.id), matchesUploadClaim(claimToken)))
          .returning({ id: publishingJobs.id });
        if (updatedRows.length > 0) dispatchedCount++;
      } else if (output.status === 'blocked_oauth') {
        const blocked = await markScheduledDispatchBlocked(
          row.id,
          submittedMeta,
          attempt,
          output.error || 'Platform authorization is required before publishing.',
          claimToken
        );
        if (blocked) {
          failedCount++;
          blockedCount++;
        }
      } else {
        const permanent = !isRetryablePublishFailure(output);
        const outcome = await markScheduledDispatchFailure(
          row.id,
          submittedMeta,
          attempt,
          output.error || 'Scheduled publish failed.',
          claimToken,
          permanent
        );
        if (outcome === 'retry_scheduled') retriedCount++;
        else if (outcome === 'failed') failedCount++;
      }
    } catch (err) {
      // Keep one bad job from blocking other due jobs or users.
      const message =
        err instanceof Error ? err.message : 'Scheduled publish failed with an unknown error.';
      try {
        const [current] = await db
          .select()
          .from(publishingJobs)
          .where(eq(publishingJobs.id, row.id))
          .limit(1);
        if (!current || (current.status !== 'scheduled' && current.status !== 'uploading')) {
          continue;
        }
        const currentMeta = normalizeScheduledMeta(current.tagsJson);
        const recordedAttempts = Number(currentMeta.dispatch_attempts) || 0;
        const attempt =
          current.status === 'uploading'
            ? Math.max(1, recordedAttempts)
            : recordedAttempts + 1;
        const outcome = await markScheduledDispatchFailure(
          row.id,
          currentMeta,
          attempt,
          message,
          current.status === 'uploading'
            ? typeof currentMeta.dispatch_claimed_at === 'string'
              ? currentMeta.dispatch_claimed_at
              : null
            : undefined
        );
        if (outcome === 'retry_scheduled') retriedCount++;
        else if (outcome === 'failed') failedCount++;
      } catch {
        failedCount++;
      }
    }
  }

  return {
    checkedCount: dueJobs.length,
    dispatchedCount,
    failedCount,
    retriedCount,
    blockedCount,
    qualityGateFailedCount,
  };
}

/**
 * Dispatches due scheduled publishing jobs for every user. Used by the background worker.
 */
export async function dispatchAllDueScheduledPublishingJobs(): Promise<{
  usersChecked: number;
  dispatchedCount: number;
  failedCount: number;
  retriedCount: number;
  blockedCount: number;
  qualityGateFailedCount: number;
}> {
  const dueUsers = await db
    .selectDistinct({ userUid: publishingJobs.userUid })
    .from(publishingJobs)
    .where(
      or(
        and(
          eq(publishingJobs.status, 'scheduled'),
          lte(publishingJobs.scheduledAt, new Date())
        ),
        eq(publishingJobs.status, 'uploading')
      )
    )
    .limit(100);

  let dispatchedCount = 0;
  let failedCount = 0;
  let retriedCount = 0;
  let blockedCount = 0;
  let qualityGateFailedCount = 0;
  for (const row of dueUsers) {
    try {
      const summary = await dispatchDueScheduledPublishingJobs(row.userUid);
      dispatchedCount += summary.dispatchedCount;
      failedCount += summary.failedCount;
      retriedCount += summary.retriedCount;
      blockedCount += summary.blockedCount;
      qualityGateFailedCount += summary.qualityGateFailedCount;
    } catch (error) {
      // Continue dispatching other users even if one user's queue fails.
      console.error(
        `[auto-publisher] Scheduled dispatch failed for user ${row.userUid}:`,
        error instanceof Error ? error.message : String(error)
      );
    }
  }

  return {
    usersChecked: dueUsers.length,
    dispatchedCount,
    failedCount,
    retriedCount,
    blockedCount,
    qualityGateFailedCount,
  };
}
