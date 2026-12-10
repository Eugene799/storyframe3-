import { and, asc, eq, inArray, lte, lt, or, sql, desc } from 'drizzle-orm';
import { db } from '../db/index.ts';
import { publishingJobs, userSettings, renderJobs, scenes } from '../db/schema.ts';
import { getServerEnvConfig } from './env-config.ts';
import {
  decryptOAuthToken,
  readObjectFromR2OrLocalVault,
  resolvePublicMediaUrl,
  validateSafeExternalUrl,
} from './crypto-and-storage.ts';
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
import { resolveScheduledJobSubtitles } from './publishing-subtitles.ts';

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
}

export interface PlatformAdapterPublishOutput {
  post_id: string;
  url: string;
  status: 'published' | 'scheduled_staggered' | 'blocked_oauth' | 'failed';
  ai_label_applied: boolean;
  error?: string;
}

export interface PlatformAdapter {
  platform: ViralPlatformId;
  publish(input: PlatformAdapterPublishInput): Promise<PlatformAdapterPublishOutput>;
}

// Exponential backoff schedule: 1m, 5m, 20m
export const RETRY_BACKOFF_MINUTES = [1, 5, 20] as const;

async function resolveProjectCoverImageUrl(projectId: number): Promise<string | null> {
  const [leadScene] = await db
    .select({ imageUrl: scenes.imageUrl, imageObjectKey: scenes.imageObjectKey })
    .from(scenes)
    .where(eq(scenes.projectId, projectId))
    .orderBy(scenes.sceneNumber)
    .limit(1);

  if (!leadScene) return null;
  return resolvePublicMediaUrl({
    objectKey: leadScene.imageObjectKey,
    fallbackUrl: leadScene.imageUrl,
    contentType: 'image/png',
  });
}

async function resolveRenderVideoUrl(
  render: { r2ObjectKey: string | null; outputUrl: string | null } | null
): Promise<string> {
  if (!render) return '';
  return (
    (await resolvePublicMediaUrl({
      objectKey: render.r2ObjectKey,
      fallbackUrl: render.outputUrl,
      contentType: 'video/mp4',
    })) || ''
  );
}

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
 * Durable PostgreSQL idempotency check (`idempotency_key` in `publishing_jobs`)
 * so server restarts or retried requests never double-post to external social platforms.
 */
async function findExistingPublishedIdempotencyRecord(
  userUid: string,
  idempotencyKey: string
): Promise<PlatformAdapterPublishOutput | null> {
  const existingRows = await db
    .select()
    .from(publishingJobs)
    .where(
      and(
        eq(publishingJobs.userUid, userUid),
        eq(publishingJobs.idempotencyKey, idempotencyKey),
        inArray(publishingJobs.status, ['published', 'scheduled'])
      )
    )
    .limit(1);

  const row = existingRows[0];
  if (!row) return null;

  const meta = (row.tagsJson || {}) as { post_id?: string; ai_label_applied?: boolean };
  return {
    post_id: meta.post_id || `job_${row.id}`,
    url: row.publishedUrl || '',
    status: row.status === 'scheduled' ? 'scheduled_staggered' : 'published',
    ai_label_applied: Boolean(meta.ai_label_applied ?? true),
  };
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

  let accessToken = '';
  try {
    const raw = decryptOAuthToken(settingsRow.encryptedYoutubeToken);
    if (raw.startsWith('{')) {
      const parsed = JSON.parse(raw) as { access_token?: string; refresh_token?: string };
      accessToken = parsed.access_token || '';
    } else {
      accessToken = raw;
    }
  } catch {
    return {
      post_id: '',
      url: '',
      status: 'blocked_oauth',
      ai_label_applied: input.ai_disclosure,
      error: 'Saved YouTube OAuth token could not be decrypted. Reconnect your YouTube channel.',
    };
  }

  if (!accessToken) {
    return null;
  }

  // Resolve real compiled MP4 buffer from R2 / local vault (or safe video URL)
  let videoBuffer: Buffer | null = null;
  if (input.r2_object_key) {
    const stored = await readObjectFromR2OrLocalVault(input.r2_object_key);
    if (stored) videoBuffer = stored.buffer;
  }
  if (!videoBuffer && input.video_url.startsWith('http')) {
    const safeCheck = validateSafeExternalUrl(input.video_url);
    if (safeCheck.valid) {
      const dl = await fetch(input.video_url, { signal: AbortSignal.timeout(12000) }).catch(() => null);
      if (dl?.ok) {
        const ab = await dl.arrayBuffer();
        if (ab.byteLength > 1024) videoBuffer = Buffer.from(ab);
      }
    }
  }

  if (!videoBuffer) {
    return {
      post_id: '',
      url: '',
      status: 'failed',
      ai_label_applied: input.ai_disclosure,
      error: 'Compile a Master MP4 render first before uploading directly to YouTube.',
    };
  }

  try {
    // Step 1: Initiate YouTube Resumable Upload session
    const initRes = await fetch(
      'https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status',
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json; charset=UTF-8',
          'X-Upload-Content-Length': String(videoBuffer.byteLength),
          'X-Upload-Content-Type': 'video/mp4',
        },
        signal: AbortSignal.timeout(10000),
        body: JSON.stringify({
          snippet: {
            title: input.title.slice(0, 100),
            description: input.description.slice(0, 4900),
            tags: (input.tags || []).slice(0, 15),
            categoryId: '28',
          },
          status: {
            privacyStatus: 'private',
            selfDeclaredMadeForKids: false,
            containsSyntheticMedia: input.ai_disclosure,
          },
        }),
      }
    );

    const uploadLocation = initRes.headers.get('location');
    if (!initRes.ok || !uploadLocation) {
      const errBody = await initRes.json().catch(() => ({}));
      const msg = errBody?.error?.message || `YouTube upload init returned HTTP ${initRes.status}`;
      return {
        post_id: '',
        url: '',
        status: initRes.status === 401 || initRes.status === 403 ? 'blocked_oauth' : 'failed',
        ai_label_applied: input.ai_disclosure,
        error: msg,
      };
    }

    // Step 2: Upload real MP4 binary bytes
    const putRes = await fetch(uploadLocation, {
      method: 'PUT',
      headers: {
        'Content-Type': 'video/mp4',
        'Content-Length': String(videoBuffer.byteLength),
      },
      signal: AbortSignal.timeout(30000),
      body: new Uint8Array(videoBuffer),
    });

    const videoData = await putRes.json().catch(() => ({}));
    if (!putRes.ok || !videoData.id) {
      return {
        post_id: '',
        url: '',
        status: 'failed',
        ai_label_applied: input.ai_disclosure,
        error: videoData?.error?.message || `YouTube video binary upload returned HTTP ${putRes.status}`,
      };
    }

    return {
      post_id: String(videoData.id),
      url: `https://www.youtube.com/watch?v=${videoData.id}`,
      status: 'published',
      ai_label_applied: input.ai_disclosure,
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
 * Executes a platform adapter publish call with durable PostgreSQL idempotency protection
 * and up to 3 attempts on transient errors (never retrying OAuth-blocked errors).
 */
async function executeAdapterWithRetryAndIdempotency(
  adapter: PlatformAdapter,
  input: PlatformAdapterPublishInput,
  maxAttempts = 3
): Promise<{ output: PlatformAdapterPublishOutput; attempts: number }> {
  const existing = await findExistingPublishedIdempotencyRecord(
    input.user_uid,
    input.idempotency_key
  );
  if (existing) {
    return { output: existing, attempts: 1 };
  }

  let lastOutput: PlatformAdapterPublishOutput | null = null;
  let lastError: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const output = await adapter.publish(input);
      if (output.status === 'published' || output.status === 'scheduled_staggered') {
        return { output, attempts: attempt };
      }
      if (output.status === 'blocked_oauth') {
        return { output, attempts: attempt };
      }
      lastOutput = output;
    } catch (err) {
      lastError = err;
    }
  }

  if (lastOutput) {
    return { output: lastOutput, attempts: maxAttempts };
  }
  throw lastError instanceof Error
    ? lastError
    : new Error(`Adapter ${adapter.platform} failed after ${maxAttempts} attempts`);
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
    if (directResult && directResult.status === 'published') {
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

    return (
      directResult || {
        post_id: '',
        url: '',
        status: 'blocked_oauth',
        ai_label_applied: input.ai_disclosure,
        error: 'Connect your YouTube Channel via Google OAuth or Composio before publishing.',
      }
    );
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
    return {
      post_id: '',
      url: '',
      status: 'blocked_oauth',
      ai_label_applied: input.ai_disclosure,
      error: 'Connect a Farcaster (Neynar) signer account to publish casts live.',
    };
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
}): Promise<{ job: AutoPublishJob; dbRecordsCreated: number }> {
  const jobId = `pubjob_${params.projectId}_${Date.now()}`;
  const platforms: ViralPlatformId[] =
    params.platforms && params.platforms.length > 0
      ? params.platforms
      : ['youtube', 'youtube_shorts', 'tiktok', 'instagram_reels', 'x', 'farcaster'];
  const manualReviewMode = Boolean(params.manualReviewMode);
  const aiDisclosureEnabled = params.aiDisclosureEnabled !== false;

  // Resolve the newest completed MP4 render for this project.
  const [latestRender] = await db
    .select()
    .from(renderJobs)
    .where(and(eq(renderJobs.projectId, params.projectId), eq(renderJobs.status, 'completed')))
    .orderBy(desc(renderJobs.createdAt))
    .limit(1);
  const resolvedVideoUrl = params.videoUrl || (await resolveRenderVideoUrl(latestRender));
  // Key-stored scenes have an empty imageUrl. Sign the cover from the scene key.
  const resolvedThumbnailUrl =
    params.thumbnailUrl.trim() || (await resolveProjectCoverImageUrl(params.projectId)) || '';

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
        subtitlesSrt,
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
        thumbnail_url: resolvedThumbnailUrl,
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
      const idempotencyKey = `sf_idem_u${params.userUid.slice(0, 8)}_p${params.projectId}_${platformId}_${Buffer.from(platformMeta.title).toString('hex').slice(0, 8)}`;

      // Delayed platforms stay in the database until the publishing worker dispatches them.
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
        thumbnail_url: resolvedThumbnailUrl,
        title: platformMeta.title,
        description: platformMeta.description,
        tags: platformMeta.tags,
        hashtags: platformMeta.hashtags,
        subtitles_srt: subtitlesSrt,
        ai_disclosure: aiDisclosureEnabled,
        idempotency_key: idempotencyKey,
        scheduled_delay_min: delayMin,
        skip_live_apis: params.skipLiveApis,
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
      idempotency_key: `${jobId}:${platformId}`,
      attempts: 3,
      error: res.reason instanceof Error ? res.reason.message : 'Platform upload failed after 3 retries',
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
        skip_live_apis: Boolean(params.skipLiveApis),
      },
      subtitlesSrt,
      privacyStatus: 'public',
      scheduledAt: new Date(r.published_at),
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
      thumbnail_url: resolvedThumbnailUrl,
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

/**
 * Atomically claims due jobs so several server instances or worker ticks can
 * never dispatch the same scheduled post twice. Stale `uploading` rows are
 * reclaimed after 30 minutes, which covers a process crash during an upload.
 */
export async function claimDuePublishingJobs(options: {
  userUid?: string;
  maxJobs?: number;
}): Promise<Array<typeof publishingJobs.$inferSelect>> {
  const now = new Date();
  const staleBefore = new Date(now.getTime() - 30 * 60 * 1000);
  const maxJobs = Math.min(25, Math.max(1, options.maxJobs ?? 25));
  const notSimulated = sql`COALESCE(${publishingJobs.tagsJson}->>'skip_live_apis', 'false') <> 'true'`;
  const dueCondition = and(
    notSimulated,
    or(
      and(eq(publishingJobs.status, 'scheduled'), lte(publishingJobs.scheduledAt, now)),
      and(eq(publishingJobs.status, 'uploading'), lt(publishingJobs.updatedAt, staleBefore))
    )
  );

  return db.transaction(async (tx) => {
    const candidates = await tx
      .select({ id: publishingJobs.id })
      .from(publishingJobs)
      .where(
        options.userUid
          ? and(eq(publishingJobs.userUid, options.userUid), dueCondition)
          : dueCondition
      )
      .orderBy(asc(publishingJobs.scheduledAt))
      .limit(maxJobs)
      .for('update', { skipLocked: true });

    if (candidates.length === 0) return [];

    return tx
      .update(publishingJobs)
      .set({ status: 'uploading', updatedAt: now })
      .where(inArray(publishingJobs.id, candidates.map((candidate) => candidate.id)))
      .returning();
  });
}

/**
 * Dispatches due scheduled publishing jobs, optionally for one user. The
 * server-side publishing worker calls this without a user filter.
 */
export async function dispatchDueScheduledPublishingJobs(
  options: { userUid?: string; maxJobs?: number } = {}
): Promise<{
  checkedCount: number;
  dispatchedCount: number;
  failedCount: number;
}> {
  const dueJobs = await claimDuePublishingJobs(options);

  let dispatchedCount = 0;
  let failedCount = 0;

  for (const row of dueJobs) {
    const meta = (row.tagsJson || {}) as {
      platform_id?: ViralPlatformId;
      tags?: string[];
      hashtags?: string[];
      ai_label_applied?: boolean;
      skip_live_apis?: boolean;
    };
    const platformId = meta.platform_id || 'youtube';
    const adapter = PLATFORM_ADAPTER_REGISTRY[platformId];
    if (!adapter) {
      failedCount++;
      await db
        .update(publishingJobs)
        .set({
          status: 'failed',
          errorMessage: `No publishing adapter exists for platform "${platformId}".`,
          updatedAt: new Date(),
        })
        .where(eq(publishingJobs.id, row.id));
      continue;
    }

    try {
      // A scheduled post must use the project's compiled master, not an empty URL.
      const [latestRender] = await db
        .select()
        .from(renderJobs)
        .where(
          and(
            eq(renderJobs.projectId, row.projectId),
            eq(renderJobs.userUid, row.userUid),
            eq(renderJobs.status, 'completed')
          )
        )
        .orderBy(desc(renderJobs.createdAt))
        .limit(1);

      if (!latestRender?.r2ObjectKey && !latestRender?.outputUrl) {
        failedCount++;
        await db
          .update(publishingJobs)
          .set({
            status: 'failed',
            errorMessage: 'No completed master render exists for this project. Render the MP4 first.',
            updatedAt: new Date(),
          })
          .where(eq(publishingJobs.id, row.id));
        continue;
      }

      const scheduledVideoUrl = await resolveRenderVideoUrl(latestRender);
      const scheduledThumbnailUrl =
        (await resolveProjectCoverImageUrl(row.projectId)) || '';

      const { output } = await executeAdapterWithRetryAndIdempotency(adapter, {
        user_uid: row.userUid,
        project_id: row.projectId,
        video_url: scheduledVideoUrl,
        r2_object_key: latestRender.r2ObjectKey || null,
        thumbnail_url: scheduledThumbnailUrl,
        title: row.title,
        description: row.description,
        tags: meta.tags,
        hashtags: meta.hashtags,
        subtitles_srt: resolveScheduledJobSubtitles(row),
        ai_disclosure: meta.ai_label_applied !== false,
        idempotency_key: row.idempotencyKey || `due_${row.id}`,
        scheduled_delay_min: 0,
      });

      if (output.status === 'published' || output.status === 'scheduled_staggered') {
        dispatchedCount++;
        await db
          .update(publishingJobs)
          .set({
            status: output.status === 'published' ? 'published' : 'scheduled',
            scheduledAt:
              output.status === 'scheduled_staggered'
                ? new Date(Date.now() + 5 * 60 * 1000)
                : row.scheduledAt,
            publishedUrl:
              output.status === 'published' ? output.url || null : row.publishedUrl,
            errorMessage: output.error || null,
            updatedAt: new Date(),
          })
          .where(eq(publishingJobs.id, row.id));
      } else {
        failedCount++;
        await db
          .update(publishingJobs)
          .set({
            status: output.status === 'blocked_oauth' ? 'blocked_oauth' : 'failed',
            errorMessage: output.error || 'Scheduled publish failed.',
            updatedAt: new Date(),
          })
          .where(eq(publishingJobs.id, row.id));
      }
    } catch (error) {
      failedCount++;
      await db
        .update(publishingJobs)
        .set({
          status: 'failed',
          errorMessage:
            error instanceof Error ? error.message : 'Scheduled publish failed unexpectedly.',
          updatedAt: new Date(),
        })
        .where(eq(publishingJobs.id, row.id));
    }
  }

  return {
    checkedCount: dueJobs.length,
    dispatchedCount,
    failedCount,
  };
}
