import { and, desc, eq, sql } from 'drizzle-orm';
import { db } from '@/src/db/index.ts';
import {
  assets,
  creditTransactions,
  profiles,
  projects,
  renderJobs,
} from '@/src/db/schema.ts';
import { buildCloudflareRendererAuthHeaders } from '@/src/lib/cloudflare-renderer-auth.ts';
import { generateSignedMediaUrl, readJsonResponseWithLimit } from '@/src/lib/crypto-and-storage.ts';

const DEFAULT_RENDERER_URL =
  'https://storyframe-renderer-poc.eugenemcmillian26.workers.dev';
const EXTERNAL_ID_PREFIX = 'cloudflare_master_v1_';
const R2_BUCKET = 'story-frames';

type RendererManifestScene = {
  sceneNumber: number;
  title: string;
  durationSec: number;
  trimStartSec?: number;
  trimEndSec?: number;
  narrationText?: string;
  audioCue?: string;
  captionCues?: Array<{ startSec: number; endSec: number; text: string }>;
  cameraMovement?: string;
  transitionType?: string;
  textOverlay?: string;
  voicePace?: number;
  pauseAfterSec?: number;
  voiceEnergy?: string;
  media: Record<string, string>;
};

function rendererConfig() {
  const secret = process.env.CLOUDFLARE_RENDERER_HMAC_SECRET || '';
  const accountId =
    process.env.CLOUDFLARE_ACCOUNT_ID || process.env.R2_ACCOUNT_ID || '';
  const bucket =
    process.env.CLOUDFLARE_R2_BUCKET_NAME || process.env.R2_BUCKET_NAME || '';
  const baseUrl = (
    process.env.CLOUDFLARE_RENDERER_URL || DEFAULT_RENDERER_URL
  ).replace(/\/+$/, '');
  if (
    Buffer.byteLength(secret, 'utf8') < 32 ||
    !accountId ||
    bucket !== R2_BUCKET
  ) {
    return null;
  }
  return { secret, accountId, baseUrl };
}

export function isCloudflareMasterRenderEnabled(): boolean {
  return process.env.CLOUDFLARE_MASTER_RENDER_ENABLED === 'true' &&
    rendererConfig() !== null;
}

function cameraPreset(value: unknown): string {
  const allowed = new Set([
    'Auto Alternate', 'Slow Dolly In', 'Slow Dolly Out', 'Pan Left to Right',
    'Pan Right to Left', 'Tilt Up', 'Tilt Down', 'Static Hold',
    'Orbital Tracking Shot', 'Crane Ascending', 'Macro Rack Focus',
  ]);
  const raw = String(value || '').trim();
  if (allowed.has(raw)) return raw;
  const normalized = raw.toLowerCase();
  if (normalized.includes('dolly out')) return 'Slow Dolly Out';
  if (normalized.includes('dolly')) return 'Slow Dolly In';
  if (normalized.includes('pan left')) return 'Pan Left to Right';
  if (normalized.includes('pan right')) return 'Pan Right to Left';
  if (normalized.includes('tilt up')) return 'Tilt Up';
  if (normalized.includes('tilt down')) return 'Tilt Down';
  if (normalized.includes('static') || normalized.includes('hold')) return 'Static Hold';
  if (normalized.includes('orbit')) return 'Orbital Tracking Shot';
  if (normalized.includes('crane')) return 'Crane Ascending';
  if (normalized.includes('macro') || normalized.includes('rack focus')) return 'Macro Rack Focus';
  return 'Auto Alternate';
}

function transitionPreset(value: unknown): string {
  const normalized = String(value || '').trim().toLowerCase();
  if (normalized.includes('dissolve') || normalized.includes('cross')) return 'dissolve';
  if (normalized.includes('fade')) return 'fade';
  if (normalized.includes('wipe')) return 'wipe';
  if (normalized.includes('slide')) return 'slide';
  if (normalized.includes('zoom')) return 'zoom';
  return 'cut';
}

function r2ObjectKeyFromUrl(raw: string, accountId: string): string | null {
  try {
    const url = new URL(raw);
    const expectedHost = accountId.toLowerCase() + '.r2.cloudflarestorage.com';
    if (
      url.protocol !== 'https:' ||
      url.hostname.toLowerCase() !== expectedHost ||
      url.username ||
      url.password ||
      url.port ||
      url.hash
    ) {
      return null;
    }
    const parts = url.pathname.split('/').filter(Boolean).map(decodeURIComponent);
    if (parts.shift() !== R2_BUCKET || parts.length === 0) return null;
    const key = parts.join('/');
    if (key.includes('..') || key.startsWith('/')) return null;
    return key;
  } catch {
    return null;
  }
}

async function signedSourceUrl(
  raw: string | null | undefined,
  accountId: string,
  contentType: string
): Promise<string | null> {
  if (!raw) return null;
  const objectKey = r2ObjectKeyFromUrl(raw, accountId);
  if (!objectKey) return null;
  const signed = await generateSignedMediaUrl({
    objectKey,
    operation: 'get',
    contentType,
    expiresInSec: 45 * 60,
  });
  return r2ObjectKeyFromUrl(signed.signedUrl, accountId) === objectKey
    ? signed.signedUrl
    : null;
}

function contentTypeForUrl(raw: string): string {
  const path = new URL(raw).pathname.toLowerCase();
  if (/\.(mp4|m4v|mov|webm)$/.test(path)) return 'video/mp4';
  if (/\.(mp3|wav|m4a|aac|ogg)$/.test(path)) return 'audio/mpeg';
  if (/\.png$/.test(path)) return 'image/png';
  if (/\.webp$/.test(path)) return 'image/webp';
  return 'image/jpeg';
}

function safeGlobalStyle(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const style = value as Record<string, unknown>;
  const required = ['time_of_day', 'palette', 'setting_world', 'camera_style', 'negative_rules'];
  if (
    required.some((key) => typeof style[key] !== 'string') ||
    typeof style.is_dark_night_mood !== 'boolean'
  ) {
    return null;
  }
  return style;
}

export async function enqueueCloudflareMasterRender(input: {
  requestId: string;
  projectId: number;
  scenes: Array<Record<string, any>>;
  globalStyle: unknown;
  aspectRatio: string;
  resolution: string;
  targetDurationSec: number;
  captionStyle: string;
  audioBedPreset: string;
  sceneMotionMode: string;
  enableMusicBed: boolean;
  burnSubtitles: boolean;
  sceneAudioCues: Array<{ sceneNumber: number; audioCue: string }>;
  sceneAudioControls: Record<string, any>;
}): Promise<{ accepted: true; response: Record<string, unknown> } | null> {
  const config = rendererConfig();
  const globalStyle = safeGlobalStyle(input.globalStyle);
  if (!config || !globalStyle) return null;
  if (!/^[a-zA-Z0-9_-]{1,80}$/.test(input.requestId)) return null;
  if (!['16:9', '9:16', '1:1'].includes(input.aspectRatio)) return null;
  if (!['720p', '1080p'].includes(input.resolution)) return null;
  if (
    !Number.isFinite(input.targetDurationSec) ||
    input.targetDurationSec < 1 ||
    input.targetDurationSec > 900
  ) return null;

  const cueMap = new Map(
    input.sceneAudioCues.map((cue) => [cue.sceneNumber, cue.audioCue])
  );
  const ordered = [...input.scenes].sort(
    (a, b) => Number(a.sceneNumber) - Number(b.sceneNumber)
  );
  if (ordered.length < 1 || ordered.length > 150) return null;

  const manifestScenes: RendererManifestScene[] = [];
  for (let index = 0; index < ordered.length; index += 1) {
    const scene = ordered[index];
    const controls = input.sceneAudioControls[String(scene.id)] || {};
    const media: Record<string, string> = {};
    for (const [field, key] of [
      ['imageUrl', 'imageUrl'],
      ['videoClipUrl', 'videoClipUrl'],
      ['audioClipUrl', 'audioClipUrl'],
    ] as const) {
      const raw = typeof scene[key] === 'string' ? scene[key].trim() : '';
      if (!raw) continue;
      const signed = await signedSourceUrl(
        raw,
        config.accountId,
        contentTypeForUrl(raw)
      );
      // External URLs and local-vault URLs stay on the established Render path.
      if (!signed) return null;
      media[field] = signed;
    }
    const captionCues = Array.isArray(scene.captionCuesJson)
      ? scene.captionCuesJson
          .filter(
            (cue: any) =>
              cue &&
              typeof cue.text === 'string' &&
              Number.isFinite(Number(cue.startSec)) &&
              Number.isFinite(Number(cue.endSec))
          )
          .map((cue: any) => ({
            startSec: Number(cue.startSec),
            endSec: Number(cue.endSec),
            text: cue.text,
          }))
      : undefined;
    const audioControl = controls as {
      voicePace?: number;
      pauseAfterSec?: number;
      voiceEnergy?: string;
    };
    manifestScenes.push({
      sceneNumber: index + 1,
      title: String(scene.title || `Scene ${index + 1}`).slice(0, 300),
      durationSec: Number(scene.durationSec),
      ...(Number(scene.trimStartSec) > 0
        ? { trimStartSec: Number(scene.trimStartSec) }
        : {}),
      ...(Number(scene.trimEndSec) > Number(scene.trimStartSec || 0)
        ? { trimEndSec: Number(scene.trimEndSec) }
        : {}),
      narrationText: String(scene.narrationText || ''),
      audioCue: cueMap.get(Number(scene.sceneNumber)) || '',
      ...(captionCues?.length ? { captionCues } : {}),
      cameraMovement: cameraPreset(scene.cameraMovement),
      transitionType: transitionPreset(scene.transitionType),
      textOverlay: String(scene.textOverlay || ''),
      ...(Number.isFinite(audioControl.voicePace)
        ? { voicePace: audioControl.voicePace }
        : {}),
      ...(Number.isFinite(audioControl.pauseAfterSec)
        ? { pauseAfterSec: audioControl.pauseAfterSec }
        : {}),
      ...(audioControl.voiceEnergy
        ? { voiceEnergy: audioControl.voiceEnergy }
        : {}),
      media,
    });
  }

  const now = new Date();
  const projectKey = String(input.projectId);
  const manifest = {
    schemaVersion: 1,
    projectId: projectKey,
    jobId: input.requestId,
    createdAt: now.toISOString(),
    expiresAt: new Date(now.getTime() + 45 * 60 * 1000).toISOString(),
    output: {
      aspectRatio: input.aspectRatio,
      resolution: input.resolution,
      targetDurationSec: input.targetDurationSec,
      fps: 30,
      videoCodec: 'h264',
      videoProfile: 'high',
      videoLevel: '4.1',
      pixelFormat: 'yuv420p',
      audioCodec: 'aac',
      audioSampleRate: 48000,
      audioChannels: 2,
      keyPrefix: `master-renders/${projectKey}/${input.requestId}`,
    },
    globalStyle,
    preferences: {
      captionStyle: input.captionStyle,
      audioBedPreset: input.audioBedPreset,
      sceneMotionMode: input.sceneMotionMode,
      enableMusicBed: input.enableMusicBed,
      burnSubtitles: input.burnSubtitles,
    },
    scenes: manifestScenes,
  };
  const body = JSON.stringify(manifest);
  const url = new URL('/enqueue', config.baseUrl);
  const headers = buildCloudflareRendererAuthHeaders({
    method: 'POST',
    url,
    secret: config.secret,
    body,
  });
  const response = await fetch(url, {
    method: 'POST',
    headers: { ...headers, 'content-type': 'application/json' },
    body,
    signal: AbortSignal.timeout(12_000),
  });
  const result = (await readJsonResponseWithLimit<any>(response, 1024 * 1024) ?? {}) as Record<string, unknown>;
  if (!response.ok || result.accepted !== true) {
    throw new Error(
      `Cloudflare renderer enqueue failed (HTTP ${response.status}): ${String(result.error || 'unexpected response').slice(0, 240)}`
    );
  }
  return { accepted: true, response: result };
}

async function getCloudflareStatus(projectId: string, jobId: string) {
  const config = rendererConfig();
  if (!config) throw new Error('Cloudflare master renderer is not configured.');
  const url = new URL('/status', config.baseUrl);
  url.searchParams.set('projectId', projectId);
  url.searchParams.set('jobId', jobId);
  const headers = buildCloudflareRendererAuthHeaders({
    method: 'GET',
    url,
    secret: config.secret,
    body: '',
  });
  const response = await fetch(url, {
    method: 'GET',
    headers,
    signal: AbortSignal.timeout(10_000),
  });
  if (response.status === 404) return null;
  const result = (await readJsonResponseWithLimit<any>(response, 1024 * 1024) ?? {}) as Record<string, any>;
  if (!response.ok) {
    throw new Error(
      `Cloudflare renderer status failed (HTTP ${response.status}): ${String(result.error || 'unknown error').slice(0, 200)}`
    );
  }
  return result;
}

async function refundFailedCloudflareJob(
  tx: any,
  job: typeof renderJobs.$inferSelect,
  requestId: string,
  reason: string
) {
  const [locked] = await tx
    .select()
    .from(renderJobs)
    .where(eq(renderJobs.id, job.id))
    .for('update');
  if (!locked || locked.status === 'completed' || locked.status === 'failed') return;
  const deductions = await tx
    .select()
    .from(creditTransactions)
    .where(
      and(
        eq(creditTransactions.userUid, job.userUid),
        eq(creditTransactions.projectId, job.projectId)
      )
    )
    .orderBy(desc(creditTransactions.createdAt))
    .limit(30);
  const deduction = deductions.find((entry: any) => {
    const metadata = entry.metadataJson as Record<string, unknown> | null;
    return (
      entry.creditsDelta < 0 &&
      metadata?.rendererRequestId === requestId
    );
  });
  const amount = deduction ? Math.abs(deduction.creditsDelta) : 0;
  if (amount > 0) {
    const [profile] = await tx
      .update(profiles)
      .set({
        creditsRemaining: sql`${profiles.creditsRemaining} + ${amount}`,
        updatedAt: new Date(),
      })
      .where(eq(profiles.uid, job.userUid))
      .returning({ creditsRemaining: profiles.creditsRemaining });
    if (profile) {
      await tx.insert(creditTransactions).values({
        userUid: job.userUid,
        operationType: 'refund_render_master',
        creditsDelta: amount,
        balanceAfter: profile.creditsRemaining,
        projectId: job.projectId,
        metadataJson: {
          rendererRequestId: requestId,
          reason: reason.slice(0, 240),
        },
      });
    }
  }
  await tx
    .update(renderJobs)
    .set({
      status: 'failed',
      progress: 100,
      errorInfo: reason.slice(0, 1000),
      updatedAt: new Date(),
    })
    .where(eq(renderJobs.id, job.id));
  await tx
    .update(projects)
    .set({ status: 'failed', progress: 100, updatedAt: new Date() })
    .where(eq(projects.id, job.projectId));
}

export async function syncCloudflareMasterRender(
  job: typeof renderJobs.$inferSelect
) {
  if (
    !job.externalRenderId?.startsWith(EXTERNAL_ID_PREFIX) ||
    job.status === 'completed' ||
    job.status === 'failed'
  ) return job;
  const [requestId, expectedSceneCountRaw] = job.externalRenderId
    .slice(EXTERNAL_ID_PREFIX.length)
    .split('_');
  const expectedSceneCount = Number(expectedSceneCountRaw);
  if (!/^[a-f0-9]{32}$/i.test(requestId || '') ||
      !Number.isInteger(expectedSceneCount) || expectedSceneCount < 1 || expectedSceneCount > 150) {
    throw new Error('Cloudflare render job reference is malformed.');
  }
  const status = await getCloudflareStatus(String(job.projectId), requestId);
  if (!status) return job;

  if (status.status === 'pending' || status.status === 'running') {
    const [updated] = await db
      .update(renderJobs)
      .set({
        status: 'rendering',
        progress: status.status === 'running' ? 75 : 15,
        updatedAt: new Date(),
      })
      .where(eq(renderJobs.id, job.id))
      .returning();
    return updated || job;
  }

  if (status.status === 'failed') {
    await db.transaction(async (tx) => {
      await refundFailedCloudflareJob(
        tx,
        job,
        requestId,
        String(status.error || 'Cloudflare master render failed')
      );
    });
    const [updated] = await db
      .select()
      .from(renderJobs)
      .where(eq(renderJobs.id, job.id));
    return updated || job;
  }

  const expectedKey = `master-renders/${job.projectId}/${requestId}/master.mp4`;
  const sceneCount = expectedSceneCount;
  if (
    status.status !== 'completed' ||
    status.objectKey !== expectedKey ||
    status.qaPassed !== true ||
    status.videoCodec !== 'h264' ||
    status.audioCodec !== 'aac' ||
    Number(status.sceneCount) !== sceneCount ||
    !Number.isFinite(Number(status.durationSec)) ||
    Number(status.durationSec) <= 0 ||
    !Number.isSafeInteger(Number(status.sizeBytes)) ||
    Number(status.sizeBytes) <= 1024
  ) {
    throw new Error('Cloudflare master output did not pass StoryFrame finalization checks.');
  }

  const storageConfig = rendererConfig();
  if (!storageConfig) throw new Error('Cloudflare master renderer configuration is unavailable.');
  const signed = await generateSignedMediaUrl({
    objectKey: expectedKey,
    operation: 'get',
    contentType: 'video/mp4',
    expiresInSec: 3600,
  });
  if (r2ObjectKeyFromUrl(signed.signedUrl, storageConfig.accountId) !== expectedKey) {
    throw new Error('StoryFrame storage client did not produce a signed URL for the expected R2 object.');
  }
  const verification = await fetch(signed.signedUrl, {
    method: 'GET',
    headers: { Range: 'bytes=0-0' },
    signal: AbortSignal.timeout(10_000),
  });
  const contentRange = verification.headers.get('content-range') || '';
  const verifiedSize = Number(contentRange.split('/').at(-1));
  await verification.body?.cancel();
  if (
    verification.status !== 206 ||
    !Number.isSafeInteger(verifiedSize) ||
    verifiedSize !== Number(status.sizeBytes)
  ) {
    throw new Error('Cloudflare R2 master output could not be verified by the StoryFrame storage client.');
  }

  await db.transaction(async (tx) => {
    const [locked] = await tx
      .select()
      .from(renderJobs)
      .where(eq(renderJobs.id, job.id))
      .for('update');
    if (!locked || locked.status === 'completed' || locked.status === 'failed') return;

    await tx.insert(assets).values({
      userUid: job.userUid,
      projectId: job.projectId,
      title: `Cloudflare Master MP4 #RND-${job.id} (${job.resolution})`,
      assetType: 'video',
      storageProvider: 'cloudflare_r2',
      objectKey: expectedKey,
      mediaUrl: signed.signedUrl,
      mimeType: 'video/mp4',
      aspectRatio: job.aspectRatio,
      durationSec: Number(status.durationSec),
      sizeBytes: Number(status.sizeBytes),
      promptUsed: `Cloudflare FFmpeg H.264/AAC master render (${sceneCount} scenes)`,
      providerName: 'cloudflare_h264_master_compiler',
    });
    await tx
      .update(renderJobs)
      .set({
        renderProvider: 'cloudflare_h264_master_compiler',
        status: 'completed',
        progress: 100,
        outputUrl: signed.signedUrl,
        r2ObjectKey: expectedKey,
        durationSec: Math.round(Number(status.durationSec)),
        fileSizeBytes: Number(status.sizeBytes),
        videoCodec: 'h264/aac (cloudflare)',
        errorInfo: null,
        updatedAt: new Date(),
      })
      .where(eq(renderJobs.id, job.id));
    const [latestJob] = await tx
      .select({ id: renderJobs.id })
      .from(renderJobs)
      .where(eq(renderJobs.projectId, job.projectId))
      .orderBy(desc(renderJobs.createdAt))
      .limit(1);
    if (latestJob?.id === job.id) {
      await tx
        .update(projects)
        .set({
          finalVideoUrl: signed.signedUrl,
          status: 'completed',
          progress: 100,
          updatedAt: new Date(),
        })
        .where(eq(projects.id, job.projectId));
    }
  });

  const [updated] = await db
    .select()
    .from(renderJobs)
    .where(eq(renderJobs.id, job.id));
  return updated || job;
}
