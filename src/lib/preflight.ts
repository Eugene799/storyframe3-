import { and, asc, desc, eq } from 'drizzle-orm';
import { db } from '../db/index.ts';
import {
  generationJobs,
  projects,
  publishingJobs,
  scenes,
  userSettings,
} from '../db/schema.ts';
import {
  analyzePngDataUri,
  analyzeWavDataUri,
  evaluateQualityGate,
} from './production-quality-gate.ts';

export class PreflightError extends Error {
  public readonly statusCode: number;

  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = 'PreflightError';
    this.statusCode = statusCode;
  }
}

export type PreflightStatus = 'pass' | 'warn' | 'fail';

export interface PreflightCheck {
  id: string;
  label: string;
  status: PreflightStatus;
  detail: string;
  sceneNumber?: number | null;
}

export interface PreflightReport {
  projectId: number;
  passed: boolean;
  readyForRender: boolean;
  readyForExport: boolean;
  blockers: PreflightCheck[];
  warnings: PreflightCheck[];
  checks: PreflightCheck[];
  summary: {
    checks: number;
    pass: number;
    warn: number;
    fail: number;
    totalDurationSec: number;
    targetDurationSec: number;
    sceneCount: number;
  };
  checkedAt: string;
}

const SUPPORTED_ASPECT_RATIOS = new Set(['9:16', '1:1', '16:9']);
const VERTICAL_PLATFORMS = new Set(['YouTube Shorts', 'TikTok', 'Instagram Reels']);
const SUPPORTED_PLATFORMS = new Set([
  'YouTube',
  'YouTube Shorts',
  'TikTok',
  'Instagram Reels',
  'X',
  'Farcaster',
]);

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function memoizeByUrl<T>(analyze: (url: string) => T): (url: string) => T {
  const cache = new Map<string, T>();
  return (url) => {
    let value = cache.get(url);
    if (value === undefined) {
      value = analyze(url);
      cache.set(url, value);
    }
    return value;
  };
}

function usableMediaUrl(value: unknown, prefix: string): boolean {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  return (
    trimmed.startsWith('/') ||
    trimmed.startsWith('https://') ||
    trimmed.startsWith('http://') ||
    trimmed.startsWith(prefix)
  );
}

/**
 * Runs pre-render and pre-export validation for missing assets, audio levels,
 * aspect ratio, duration, captions, and publishing requirements.
 */
export async function runProjectPreflight(params: {
  projectId: number;
  userUid: string;
}): Promise<PreflightReport> {
  const [project] = await db
    .select()
    .from(projects)
    .where(and(eq(projects.id, params.projectId), eq(projects.userUid, params.userUid)))
    .limit(1);
  if (!project) {
    throw new PreflightError('Project not found or access denied.', 403);
  }

  const [projectScenes, latestPublishJob, qaJob, settings] = await Promise.all([
    db
      .select()
      .from(scenes)
      .where(eq(scenes.projectId, params.projectId))
      .orderBy(asc(scenes.sceneNumber)),
    db
      .select()
      .from(publishingJobs)
      .where(eq(publishingJobs.projectId, params.projectId))
      .orderBy(desc(publishingJobs.id))
      .limit(1)
      .then((rows) => rows[0] || null),
    db
      .select({ status: generationJobs.status })
      .from(generationJobs)
      .where(
        and(
          eq(generationJobs.projectId, params.projectId),
          eq(generationJobs.stage, 'quality_assurance')
        )
      )
      .orderBy(desc(generationJobs.id))
      .limit(1)
      .then((rows) => rows[0] || null),
    db
      .select()
      .from(userSettings)
      .where(eq(userSettings.userUid, project.userUid))
      .limit(1)
      .then((rows) => rows[0] || null),
  ]);

  const checks: PreflightCheck[] = [];
  const add = (
    id: string,
    label: string,
    status: PreflightStatus,
    detail: string,
    sceneNumber?: number | null
  ) => {
    checks.push({ id, label, status, detail, sceneNumber: sceneNumber ?? null });
  };

  const sortedScenes = [...projectScenes].sort((a, b) => a.sceneNumber - b.sceneNumber);
  add(
    'scenes_exist',
    'Scene plan present',
    sortedScenes.length > 0 ? 'pass' : 'fail',
    sortedScenes.length > 0
      ? `${sortedScenes.length} scene(s) available.`
      : 'No scenes exist yet. Run the pipeline before rendering.'
  );

  const pipelineInput = asRecord(asRecord(project.creativeBriefJson).pipelineInput);
  const liveAssets = pipelineInput.generateLiveAssets !== false;

  let missingVisualScenes: number[] = [];
  let missingAudioScenes: number[] = [];
  let missingCaptionScenes: number[] = [];
  let silentScenes: number[] = [];
  let clippedScenes: number[] = [];
  let blackFrameScenes: number[] = [];
  let mediaSizeWarnings: string[] = [];

  const getAudioAnalysis = memoizeByUrl(analyzeWavDataUri);
  const getPngAnalysis = memoizeByUrl(analyzePngDataUri);

  const preparedScenes = sortedScenes.map((scene) => {
    const hasVisual =
      usableMediaUrl(scene.videoClipUrl, 'data:video/') ||
      usableMediaUrl(scene.imageUrl, 'data:image/');
    const hasAudio = liveAssets
      ? usableMediaUrl(scene.audioClipUrl, 'data:audio/')
      : !scene.audioClipUrl || usableMediaUrl(scene.audioClipUrl, 'data:audio/');

    if (!hasVisual) missingVisualScenes.push(scene.sceneNumber);
    if (!hasAudio) missingAudioScenes.push(scene.sceneNumber);

    const cues = Array.isArray(scene.captionCuesJson) ? scene.captionCuesJson : [];
    if (cues.length === 0) missingCaptionScenes.push(scene.sceneNumber);

    const audioUrl = usableMediaUrl(scene.audioClipUrl, 'data:audio/')
      ? String(scene.audioClipUrl)
      : null;
    const audioAnalysis = audioUrl ? getAudioAnalysis(audioUrl) : undefined;
    if (audioAnalysis?.analyzed) {
      if (audioAnalysis.peak < 0.01 || audioAnalysis.rms < 0.0015) {
        silentScenes.push(scene.sceneNumber);
      }
      if (audioAnalysis.clippedRatio > 0.02 || audioAnalysis.peak > 1.05) {
        clippedScenes.push(scene.sceneNumber);
      }
    }

    let frameAnalysis: { averageLuminance: number; darkPixelRatio: number } | null = null;
    if (typeof scene.imageUrl === 'string' && scene.imageUrl.startsWith('data:image/png')) {
      const png = getPngAnalysis(scene.imageUrl);
      if (png.analyzed) {
        frameAnalysis = {
          averageLuminance: png.averageLuminance,
          darkPixelRatio: png.darkPixelRatio,
        };
      }
    }
    if (frameAnalysis) {
      if (
        (Number.isFinite(Number(frameAnalysis.averageLuminance)) &&
          Number(frameAnalysis.averageLuminance) <= 8) ||
        (Number.isFinite(Number(frameAnalysis.darkPixelRatio)) &&
          Number(frameAnalysis.darkPixelRatio) >= 0.98)
      ) {
        blackFrameScenes.push(scene.sceneNumber);
      }
    }

    if (typeof scene.audioClipUrl === 'string' && scene.audioClipUrl.startsWith('data:audio/')) {
      mediaSizeWarnings.push(`Scene #${scene.sceneNumber} stores inline audio data.`);
    }

    return { ...scene, frameAnalysis, audioAnalysis };
  });

  add(
    'assets_visual',
    'Visual assets present',
    missingVisualScenes.length === 0 ? 'pass' : 'fail',
    missingVisualScenes.length === 0
      ? 'Every scene has an image or video clip.'
      : `Missing visual assets in scene(s): ${missingVisualScenes.join(', ')}.`
  );
  add(
    'assets_audio',
    'Audio tracks present',
    missingAudioScenes.length === 0 ? 'pass' : 'fail',
    missingAudioScenes.length === 0
      ? 'Every scene has a narration audio track.'
      : `Missing audio in scene(s): ${missingAudioScenes.join(', ')}.`
  );
  add(
    'audio_levels',
    'Audio levels are not silent or clipped',
    silentScenes.length > 0 || clippedScenes.length > 0 ? 'fail' : 'pass',
    silentScenes.length > 0 || clippedScenes.length > 0
      ? `Silent scene(s): ${silentScenes.join(', ') || 'none'}. Clipped scene(s): ${clippedScenes.join(', ') || 'none'}.`
      : 'No silent or clipped WAV narration detected.'
  );
  add(
    'black_frames',
    'No black frames detected',
    blackFrameScenes.length > 0 ? 'fail' : 'pass',
    blackFrameScenes.length > 0
      ? `Nearly black visuals in scene(s): ${blackFrameScenes.join(', ')}.`
      : 'No black frames detected.'
  );

  const missingCueOverlaps = evaluateQualityGate({
    scenes: preparedScenes,
    liveAssets,
  }).issues.filter(
    (issue) => issue.code === 'subtitle_overlap' || issue.code === 'caption_problem'
  );
  add(
    'captions',
    'Captions complete and valid',
    missingCaptionScenes.length > 0 || missingCueOverlaps.length > 0 ? 'fail' : 'pass',
    missingCaptionScenes.length > 0
      ? `Missing captions in scene(s): ${missingCaptionScenes.join(', ')}.`
      : missingCueOverlaps.length > 0
      ? missingCueOverlaps.slice(0, 3).map((issue) => issue.message).join(' ')
      : 'All scene captions are present, ordered, and non-overlapping.'
  );

  const aspectValid = SUPPORTED_ASPECT_RATIOS.has(project.aspectRatio);
  add(
    'aspect_ratio',
    'Aspect ratio supported',
    aspectValid ? 'pass' : 'fail',
    aspectValid
      ? `Project renders at ${project.aspectRatio}.`
      : `Unsupported aspect ratio "${project.aspectRatio}". Use 9:16, 1:1, or 16:9.`
  );
  if (VERTICAL_PLATFORMS.has(project.targetPlatform) && project.aspectRatio !== '9:16') {
    add(
      'aspect_ratio_platform',
      'Aspect ratio matches vertical platform',
      'warn',
      `${project.targetPlatform} usually expects 9:16, but this project is ${project.aspectRatio}.`
    );
  }

  const totalDurationSec = Math.round(
    sortedScenes.reduce((sum, scene) => sum + Number(scene.durationSec || 0), 0)
  );
  const targetDurationSec = Number(project.targetDurationSec || 0);
  const durationTolerance = Math.max(2, Math.round(targetDurationSec * 0.1));
  const formatRangeValid =
    project.formatType === 'long_form'
      ? targetDurationSec >= 300 && targetDurationSec <= 900
      : targetDurationSec >= 60 && targetDurationSec <= 180;
  const durationMatches =
    sortedScenes.length > 0 && Math.abs(totalDurationSec - targetDurationSec) <= durationTolerance;
  add(
    'duration_format',
    'Target duration matches format limits',
    formatRangeValid ? 'pass' : 'fail',
    formatRangeValid
      ? `Target ${targetDurationSec}s is valid for ${project.formatType}.`
      : `Target ${targetDurationSec}s is outside the allowed ${project.formatType} range.`
  );
  add(
    'duration_total',
    'Total scene duration matches target',
    durationMatches ? 'pass' : 'warn',
    durationMatches
      ? `Scene total ${totalDurationSec}s matches target ${targetDurationSec}s.`
      : `Scene total ${totalDurationSec}s differs from target ${targetDurationSec}s.`
  );

  const targetPlatformSupported = SUPPORTED_PLATFORMS.has(project.targetPlatform);
  add(
    'platform',
    'Publishing platform supported',
    targetPlatformSupported ? 'pass' : 'warn',
    targetPlatformSupported
      ? `${project.targetPlatform} is supported for publishing.`
      : `Target platform "${project.targetPlatform}" does not have a publishing preset.`
  );

  if (latestPublishJob) {
    const title = (latestPublishJob.title || '').trim();
    const description = (latestPublishJob.description || '').trim();
    const tags = asRecord(latestPublishJob.tagsJson);
    const aiLabel = tags.ai_label_applied !== false;
    add(
      'publish_metadata',
      'Publishing metadata ready',
      title && description ? 'pass' : 'fail',
      title && description
        ? `Title (${title.length} chars) and description are ready.`
        : 'Publishing job is missing a title or description.'
    );
    add(
      'publish_title_length',
      'Publishing title length',
      title.length > 0 && title.length <= 100 ? 'pass' : 'fail',
      title.length === 0
        ? 'Publishing title is empty.'
        : title.length > 100
        ? `Title is ${title.length} chars; maximum is 100.`
        : `Title is ${title.length} chars.`
    );
    add(
      'publish_disclosure',
      'AI disclosure enabled',
      aiLabel ? 'pass' : 'warn',
      aiLabel
        ? 'AI-generated content disclosure is marked active.'
        : 'AI disclosure is off for this publishing job. Check platform rules.'
    );
  } else {
    add(
      'publish_metadata',
      'Publishing job exists',
      'warn',
      'No publishing job exists yet. Export will create metadata when you publish.'
    );
  }

  const youtubeReady = Boolean(settings?.encryptedYoutubeToken);
  if (project.targetPlatform === 'YouTube' || project.targetPlatform === 'YouTube Shorts') {
    add(
      'youtube_connection',
      'YouTube channel connected',
      youtubeReady ? 'pass' : 'warn',
      youtubeReady
        ? 'YouTube OAuth token is saved for direct upload.'
        : 'Connect YouTube via Google OAuth before scheduled publishing.'
    );
  }

  if (qaJob) {
    add(
      'quality_stage',
      'Quality assurance stage completed',
      qaJob.status === 'completed' ? 'pass' : 'fail',
      qaJob.status === 'completed'
        ? 'Quality assurance stage is completed.'
        : `Quality assurance stage is "${qaJob.status}". Retry the failed stage before export.`
    );
  } else {
    add(
      'quality_stage',
      'Quality assurance stage completed',
      'warn',
      'No quality assurance job exists yet.'
    );
  }

  if (mediaSizeWarnings.length > 0) {
    add(
      'inline_media_storage',
      'Media uses durable storage',
      'warn',
      `${mediaSizeWarnings.length} scene(s) store large inline data URLs; R2 signed URLs are easier to export.`
    );
  }

  const blockers = checks.filter((check) => check.status === 'fail');
  const warnings = checks.filter((check) => check.status === 'warn');
  const passed = blockers.length === 0;

  return {
    projectId: params.projectId,
    passed,
    readyForRender: passed,
    readyForExport: passed,
    blockers,
    warnings,
    checks,
    summary: {
      checks: checks.length,
      pass: checks.filter((check) => check.status === 'pass').length,
      warn: warnings.length,
      fail: blockers.length,
      totalDurationSec,
      targetDurationSec,
      sceneCount: sortedScenes.length,
    },
    checkedAt: new Date().toISOString(),
  };
}
