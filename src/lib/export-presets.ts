import { and, asc, desc, eq } from 'drizzle-orm';
import { db } from '../db/index.ts';
import {
  projects,
  publishingJobs,
  publishingPresets,
  renderJobs,
  scenes,
  userSettings,
} from '../db/schema.ts';
import { evaluateProjectQualityGate } from './production-quality-gate.ts';
import { cuesToSrt } from './viral-metadata.ts';

export class ExportPresetError extends Error {
  public readonly statusCode: number;

  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = 'ExportPresetError';
    this.statusCode = statusCode;
  }
}

export interface ExportPresetSpec {
  id: string;
  name: string;
  platform: string;
  description: string;
  aspectRatio: string;
  resolution: string;
  minDurationSec: number;
  maxDurationSec: number;
  captions: {
    enabled: boolean;
    style: string;
    burnedIn: boolean;
    format: 'srt';
  };
  thumbnail: {
    width: number;
    height: number;
    strategy: string;
  };
  metadata: {
    titleMaxChars: number;
    descriptionMaxChars: number;
    tagsMaxCount: number;
    requiresTitle: boolean;
    requiresDescription: boolean;
    defaultTags: string[];
    defaultPrivacy: 'public' | 'unlisted' | 'private';
  };
  aiDisclosureRequired: boolean;
  checklist: string[];
  isBuiltIn: boolean;
}

const BUILT_IN_PRESETS: ExportPresetSpec[] = [
  {
    id: 'youtube_landscape',
    name: 'YouTube Long-Form 16:9',
    platform: 'YouTube',
    description: 'Full 16:9 HD master with SRT captions and a 1280x720 thumbnail.',
    aspectRatio: '16:9',
    resolution: '1920x1080',
    minDurationSec: 60,
    maxDurationSec: 900,
    captions: { enabled: true, style: 'clean_cinematic', burnedIn: false, format: 'srt' },
    thumbnail: { width: 1280, height: 720, strategy: 'lead_frame_with_title' },
    metadata: {
      titleMaxChars: 100,
      descriptionMaxChars: 5000,
      tagsMaxCount: 15,
      requiresTitle: true,
      requiresDescription: true,
      defaultTags: ['StoryFrameAI', 'Documentary'],
      defaultPrivacy: 'private',
    },
    aiDisclosureRequired: true,
    checklist: [
      'Title is under 100 characters',
      'Description is present',
      'SRT captions are included',
      '1280x720 thumbnail selected',
      'AI disclosure is present',
    ],
    isBuiltIn: true,
  },
  {
    id: 'youtube_shorts',
    name: 'YouTube Shorts 9:16',
    platform: 'YouTube Shorts',
    description: 'Vertical 9:16 short with burned-in captions and a bold hook title.',
    aspectRatio: '9:16',
    resolution: '1080x1920',
    minDurationSec: 15,
    maxDurationSec: 180,
    captions: { enabled: true, style: 'kinetic_bold', burnedIn: true, format: 'srt' },
    thumbnail: { width: 1080, height: 1920, strategy: 'first_frame' },
    metadata: {
      titleMaxChars: 100,
      descriptionMaxChars: 5000,
      tagsMaxCount: 15,
      requiresTitle: true,
      requiresDescription: false,
      defaultTags: ['Shorts', 'StoryFrameAI'],
      defaultPrivacy: 'private',
    },
    aiDisclosureRequired: true,
    checklist: [
      'Vertical 9:16 master is used',
      'Duration is 180 seconds or less',
      'Kinetic captions are available',
      'AI disclosure is present',
    ],
    isBuiltIn: true,
  },
  {
    id: 'tiktok_vertical',
    name: 'TikTok 9:16',
    platform: 'TikTok',
    description: 'Vertical short with burned-in captions and a cover frame.',
    aspectRatio: '9:16',
    resolution: '1080x1920',
    minDurationSec: 15,
    maxDurationSec: 600,
    captions: { enabled: true, style: 'kinetic_bold', burnedIn: true, format: 'srt' },
    thumbnail: { width: 1080, height: 1920, strategy: 'hook_frame_cover' },
    metadata: {
      titleMaxChars: 150,
      descriptionMaxChars: 2200,
      tagsMaxCount: 20,
      requiresTitle: true,
      requiresDescription: false,
      defaultTags: ['fyp', 'StoryFrameAI'],
      defaultPrivacy: 'private',
    },
    aiDisclosureRequired: true,
    checklist: [
      'Vertical 9:16 master is used',
      'Cover frame is selected',
      'Captions are available',
      'AI-generated content is labeled',
    ],
    isBuiltIn: true,
  },
  {
    id: 'instagram_reels',
    name: 'Instagram Reels 9:16',
    platform: 'Instagram Reels',
    description: 'Vertical reel with burned-in captions, cover image, and caption text.',
    aspectRatio: '9:16',
    resolution: '1080x1920',
    minDurationSec: 15,
    maxDurationSec: 180,
    captions: { enabled: true, style: 'kinetic_bold', burnedIn: true, format: 'srt' },
    thumbnail: { width: 1080, height: 1920, strategy: 'cover_frame' },
    metadata: {
      titleMaxChars: 125,
      descriptionMaxChars: 2200,
      tagsMaxCount: 30,
      requiresTitle: false,
      requiresDescription: true,
      defaultTags: ['Reels', 'StoryFrameAI'],
      defaultPrivacy: 'private',
    },
    aiDisclosureRequired: true,
    checklist: [
      'Vertical 9:16 master is used',
      'Duration is 180 seconds or less',
      'Caption text is present',
      'Cover frame is selected',
      'AI disclosure is present',
    ],
    isBuiltIn: true,
  },
  {
    id: 'x_video',
    name: 'X Video 16:9',
    platform: 'X',
    description: '16:9 video with concise post text and SRT captions.',
    aspectRatio: '16:9',
    resolution: '1280x720',
    minDurationSec: 15,
    maxDurationSec: 900,
    captions: { enabled: true, style: 'clean_cinematic', burnedIn: false, format: 'srt' },
    thumbnail: { width: 1280, height: 720, strategy: 'lead_frame' },
    metadata: {
      titleMaxChars: 280,
      descriptionMaxChars: 280,
      tagsMaxCount: 5,
      requiresTitle: true,
      requiresDescription: false,
      defaultTags: ['StoryFrameAI'],
      defaultPrivacy: 'private',
    },
    aiDisclosureRequired: true,
    checklist: [
      'Post text fits within 280 characters',
      'Video is horizontal 16:9 or square',
      'Captions are available',
      'AI disclosure is present',
    ],
    isBuiltIn: true,
  },
  {
    id: 'farcaster_cast',
    name: 'Farcaster Cast Video',
    platform: 'Farcaster',
    description: 'Compact cast text with an embedded video and AI disclosure.',
    aspectRatio: '16:9',
    resolution: '1280x720',
    minDurationSec: 15,
    maxDurationSec: 900,
    captions: { enabled: true, style: 'clean_cinematic', burnedIn: false, format: 'srt' },
    thumbnail: { width: 1280, height: 720, strategy: 'lead_frame' },
    metadata: {
      titleMaxChars: 320,
      descriptionMaxChars: 1000,
      tagsMaxCount: 5,
      requiresTitle: true,
      requiresDescription: false,
      defaultTags: ['StoryFrameAI'],
      defaultPrivacy: 'public',
    },
    aiDisclosureRequired: true,
    checklist: [
      'Cast text fits within 1000 characters',
      'Video embed URL is ready',
      'AI disclosure is present',
    ],
    isBuiltIn: true,
  },
];

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function normalizePlatformKey(value: string): string {
  return value.trim().toLowerCase().replace(/[^a-z0-9]+/g, '');
}

export function getBuiltInExportPresets(): ExportPresetSpec[] {
  return BUILT_IN_PRESETS.map((preset) => ({ ...preset }));
}

export function findBuiltInPresetByIdOrPlatform(value: string): ExportPresetSpec | null {
  const key = normalizePlatformKey(value);
  return (
    BUILT_IN_PRESETS.find(
      (preset) =>
        normalizePlatformKey(preset.id) === key || normalizePlatformKey(preset.platform) === key
    ) || null
  );
}

export async function listExportPresets(userUid?: string) {
  const builtIns = getBuiltInExportPresets();
  if (!userUid) return builtIns;
  const customRows = await db
    .select()
    .from(publishingPresets)
    .where(eq(publishingPresets.userUid, userUid))
    .orderBy(desc(publishingPresets.updatedAt))
    .limit(100);
  const custom = customRows.map((row) => mapCustomPresetRow(row));
  return [...builtIns, ...custom];
}

function mapCustomPresetRow(row: typeof publishingPresets.$inferSelect): ExportPresetSpec {
  const template = findBuiltInPresetByIdOrPlatform(row.platform) || BUILT_IN_PRESETS[0];
  const metadata = asRecord(row.metadataTemplateJson);
  const checklist = Array.isArray(row.complianceChecklistJson)
    ? (row.complianceChecklistJson as unknown[]).map((item) => String(item))
    : template.checklist;
  return {
    ...template,
    id: `custom_${row.id}`,
    name: row.name,
    platform: row.platform,
    aspectRatio: row.aspectRatio || template.aspectRatio,
    resolution: row.resolution || template.resolution,
    captions: {
      ...template.captions,
      enabled: row.captionsEnabled,
      style: row.captionStyle || template.captions.style,
    },
    thumbnail: {
      ...template.thumbnail,
      strategy: row.thumbnailStrategy || template.thumbnail.strategy,
    },
    metadata: {
      ...template.metadata,
      ...(typeof metadata.titleMaxChars === 'number'
        ? { titleMaxChars: metadata.titleMaxChars }
        : {}),
      ...(typeof metadata.descriptionMaxChars === 'number'
        ? { descriptionMaxChars: metadata.descriptionMaxChars }
        : {}),
      ...(typeof metadata.tagsMaxCount === 'number'
        ? { tagsMaxCount: metadata.tagsMaxCount }
        : {}),
      ...(Array.isArray(metadata.defaultTags)
        ? { defaultTags: metadata.defaultTags.map((tag) => String(tag)) }
        : {}),
    },
    checklist,
    isBuiltIn: false,
  };
}

export async function saveCustomExportPreset(params: {
  userUid: string;
  name: string;
  platform: string;
  aspectRatio?: string;
  resolution?: string;
  captionsEnabled?: boolean;
  captionStyle?: string;
  thumbnailStrategy?: string;
  metadataTemplate?: Record<string, unknown>;
  complianceChecklist?: string[];
}) {
  const base = findBuiltInPresetByIdOrPlatform(params.platform);
  if (!base) {
    throw new ExportPresetError(
      'Choose a supported platform: YouTube, YouTube Shorts, TikTok, Instagram Reels, X, or Farcaster.',
      400
    );
  }
  const name = (params.name || '').trim();
  if (!name) throw new ExportPresetError('Preset name is required.', 400);
  const [inserted] = await db
    .insert(publishingPresets)
    .values({
      userUid: params.userUid,
      name: name.slice(0, 120),
      platform: base.platform,
      aspectRatio: (params.aspectRatio || base.aspectRatio).slice(0, 20),
      resolution: (params.resolution || base.resolution).slice(0, 40),
      captionsEnabled: params.captionsEnabled !== false,
      captionStyle: (params.captionStyle || base.captions.style).slice(0, 80),
      thumbnailStrategy: (params.thumbnailStrategy || base.thumbnail.strategy).slice(0, 80),
      metadataTemplateJson: (params.metadataTemplate || base.metadata) as never,
      complianceChecklistJson: (params.complianceChecklist || base.checklist) as never,
    })
    .returning();
  return mapCustomPresetRow(inserted);
}

async function resolvePreset(params: {
  userUid: string;
  presetId?: string | null;
  platform?: string | null;
}): Promise<ExportPresetSpec> {
  const requested = (params.presetId || params.platform || '').trim();
  if (!requested) return BUILT_IN_PRESETS[0];

  if (requested.startsWith('custom_')) {
    const customId = Number(requested.replace('custom_', ''));
    if (Number.isInteger(customId) && customId > 0) {
      const [row] = await db
        .select()
        .from(publishingPresets)
        .where(
          and(eq(publishingPresets.id, customId), eq(publishingPresets.userUid, params.userUid))
        )
        .limit(1);
      if (row) return mapCustomPresetRow(row);
    }
  }

  const builtIn = findBuiltInPresetByIdOrPlatform(requested);
  if (builtIn) return builtIn;
  throw new ExportPresetError(`Unknown export preset "${requested}".`, 404);
}

function buildCombinedSrt(
  projectScenes: Array<typeof scenes.$inferSelect>
): { srt: string; cueCount: number } {
  const cues: Array<{ start: number; end: number; text: string }> = [];
  let offsetSec = 0;
  for (const scene of projectScenes) {
    const sceneCues = Array.isArray(scene.captionCuesJson) ? scene.captionCuesJson : [];
    for (const rawCue of sceneCues) {
      const cue = asRecord(rawCue);
      const text = typeof cue.text === 'string' ? cue.text.trim() : '';
      const startSec = Number(cue.startSec) + offsetSec;
      const endSec = Number(cue.endSec) + offsetSec;
      if (text && Number.isFinite(startSec) && Number.isFinite(endSec) && endSec > startSec) {
        cues.push({ start: startSec, end: endSec, text });
      }
    }
    offsetSec += Number(scene.durationSec || 0);
  }
  return { srt: cuesToSrt(cues), cueCount: cues.length };
}

export interface ComplianceCheck {
  id: string;
  label: string;
  status: 'pass' | 'warn' | 'fail';
  detail: string;
}

export async function buildExportPackage(params: {
  projectId: number;
  userUid: string;
  presetId?: string | null;
  platform?: string | null;
  publishingJobId?: number | null;
  saveToPublishingJob?: boolean;
}) {
  const [project] = await db
    .select()
    .from(projects)
    .where(and(eq(projects.id, params.projectId), eq(projects.userUid, params.userUid)))
    .limit(1);
  if (!project) throw new ExportPresetError('Project not found or access denied.', 404);

  const preset = await resolvePreset({
    userUid: params.userUid,
    presetId: params.presetId,
    platform: params.platform || project.targetPlatform,
  });

  const [projectScenes, latestRender, latestPublishJobRow, qualityGate, settingsRows] =
    await Promise.all([
      db
        .select()
        .from(scenes)
        .where(eq(scenes.projectId, params.projectId))
        .orderBy(asc(scenes.sceneNumber)),
      db
        .select()
        .from(renderJobs)
        .where(
          and(eq(renderJobs.projectId, params.projectId), eq(renderJobs.status, 'completed'))
        )
        .orderBy(desc(renderJobs.id))
        .limit(1)
        .then((rows) => rows[0] || null),
      params.publishingJobId
        ? db
            .select()
            .from(publishingJobs)
            .where(
              and(
                eq(publishingJobs.id, params.publishingJobId),
                eq(publishingJobs.projectId, params.projectId)
              )
            )
            .limit(1)
            .then((rows) => rows[0] || null)
        : db
            .select()
            .from(publishingJobs)
            .where(eq(publishingJobs.projectId, params.projectId))
            .orderBy(desc(publishingJobs.id))
            .limit(1)
            .then((rows) => rows[0] || null),
      evaluateProjectQualityGate(params.projectId),
      db.select().from(userSettings).where(eq(userSettings.userUid, params.userUid)).limit(1),
    ]);

  const publishJob = latestPublishJobRow;
  const publishMeta = asRecord(publishJob?.tagsJson);
  const totalDurationSec = projectScenes.reduce(
    (sum, scene) => sum + Number(scene.durationSec || 0),
    0
  );
  const { srt, cueCount } = buildCombinedSrt(projectScenes);
  const title = String(publishJob?.title || project.title || '').trim();
  const description = String(publishJob?.description || project.description || '').trim();
  const rawTags = Array.isArray(publishMeta.tags)
    ? publishMeta.tags.map((tag) => String(tag))
    : Array.isArray(publishMeta.hashtags)
    ? publishMeta.hashtags.map((tag) => String(tag))
    : preset.metadata.defaultTags;
  const allTags = rawTags.map((tag) => tag.replace(/^#/, '').trim()).filter(Boolean);
  const tags = allTags.slice(0, preset.metadata.tagsMaxCount);
  const thumbnailUrl = project.thumbnailUrl || projectScenes[0]?.imageUrl || null;
  const videoUrl = project.finalVideoUrl || latestRender?.outputUrl || null;
  const aiDisclosure =
    publishMeta.ai_label_applied === undefined ? true : publishMeta.ai_label_applied !== false;
  const hasYoutubeToken = Boolean(settingsRows[0]?.encryptedYoutubeToken);
  const checks: ComplianceCheck[] = [];
  const addCheck = (
    id: string,
    label: string,
    status: ComplianceCheck['status'],
    detail: string
  ) => checks.push({ id, label, status, detail });

  addCheck(
    'scenes_ready',
    'Scene plan is ready',
    projectScenes.length > 0 ? 'pass' : 'fail',
    projectScenes.length > 0 ? `${projectScenes.length} scene(s) ready.` : 'No scenes exist.'
  );
  addCheck(
    'video_master',
    'Rendered video master available',
    videoUrl ? 'pass' : 'warn',
    videoUrl
      ? `Master available (${latestRender ? 'completed render job' : 'project final URL'}).`
      : 'No final render URL yet. Render a master before publishing.'
  );
  addCheck(
    'aspect_ratio',
    `Format matches ${preset.aspectRatio}`,
    project.aspectRatio === preset.aspectRatio ? 'pass' : 'fail',
    project.aspectRatio === preset.aspectRatio
      ? `Project aspect ratio is ${project.aspectRatio}.`
      : `Project is ${project.aspectRatio}; preset expects ${preset.aspectRatio}.`
  );
  const durationOk =
    totalDurationSec >= preset.minDurationSec && totalDurationSec <= preset.maxDurationSec;
  addCheck(
    'duration',
    `Duration fits ${preset.minDurationSec}–${preset.maxDurationSec}s`,
    durationOk ? 'pass' : 'fail',
    `Total scene duration is ${Math.round(totalDurationSec)}s.`
  );
  addCheck(
    'captions',
    'Captions meet preset requirements',
    preset.captions.enabled
      ? cueCount > 0
        ? 'pass'
        : 'fail'
      : 'pass',
    cueCount > 0
      ? `${cueCount} caption cue(s) available (${preset.captions.style}).`
      : preset.captions.enabled
      ? 'No caption cues were found.'
      : 'Captions are disabled for this preset.'
  );
  addCheck(
    'thumbnail',
    'Thumbnail strategy ready',
    thumbnailUrl ? 'pass' : 'warn',
    thumbnailUrl
      ? `Thumbnail source uses ${preset.thumbnail.width}x${preset.thumbnail.height} ${preset.thumbnail.strategy}.`
      : 'No thumbnail image is available yet.'
  );
  addCheck(
    'title',
    'Publishing title fits platform limit',
    title.length > 0 && title.length <= preset.metadata.titleMaxChars
      ? 'pass'
      : preset.metadata.requiresTitle
      ? 'fail'
      : 'warn',
    title.length === 0
      ? 'Title is empty.'
      : `Title is ${title.length}/${preset.metadata.titleMaxChars} characters.`
  );
  addCheck(
    'description',
    'Publishing description fits platform limit',
    description.length > 0 && description.length <= preset.metadata.descriptionMaxChars
      ? 'pass'
      : preset.metadata.requiresDescription
      ? 'fail'
      : 'warn',
    description.length === 0
      ? 'Description is empty.'
      : `Description is ${description.length}/${preset.metadata.descriptionMaxChars} characters.`
  );
  addCheck(
    'tags',
    'Tags fit platform limit',
    allTags.length <= preset.metadata.tagsMaxCount ? 'pass' : 'fail',
    `${allTags.length}/${preset.metadata.tagsMaxCount} tags provided; ${tags.length} selected.`
  );
  addCheck(
    'ai_disclosure',
    'AI disclosure requirement',
    preset.aiDisclosureRequired
      ? aiDisclosure || /ai-generated/i.test(`${title} ${description}`)
        ? 'pass'
        : 'fail'
      : 'pass',
    aiDisclosure
      ? 'AI-generated content label is enabled.'
      : 'AI disclosure is off and not found in the copy.'
  );
  addCheck(
    'quality_gate',
    'Automated quality review passes',
    qualityGate.passed ? 'pass' : 'fail',
    qualityGate.passed
      ? 'Quality gate passed with no blockers.'
      : `${qualityGate.issues.length} quality issue(s) must be fixed.`
  );
  if (preset.platform === 'YouTube' || preset.platform === 'YouTube Shorts') {
    addCheck(
      'youtube_oauth',
      'YouTube channel is connected',
      hasYoutubeToken ? 'pass' : 'warn',
      hasYoutubeToken
        ? 'Saved YouTube OAuth token found.'
        : 'Connect YouTube before scheduled publishing.'
    );
  }

  const failedChecks = checks.filter((check) => check.status === 'fail');
  const warningChecks = checks.filter((check) => check.status === 'warn');
  const privacyStatus =
    publishJob?.privacyStatus && ['public', 'unlisted', 'private'].includes(publishJob.privacyStatus)
      ? publishJob.privacyStatus
      : preset.metadata.defaultPrivacy;
  const disclosureLine = aiDisclosure ? '\n\nAI-generated with StoryFrame AI.' : '';
  const metadata = {
    platform: preset.platform,
    title: title.slice(0, preset.metadata.titleMaxChars),
    description: `${description.slice(
      0,
      Math.max(0, preset.metadata.descriptionMaxChars - disclosureLine.length)
    ).trimEnd()}${disclosureLine}`.trim(),
    tags,
    hashtags: tags.map((tag) => `#${tag}`),
    privacyStatus,
    aiDisclosure,
    subtitlesSrt: srt,
    captionCueCount: cueCount,
  };
  const packageResult = {
    projectId: params.projectId,
    preset,
    format: {
      aspectRatio: preset.aspectRatio,
      resolution: preset.resolution,
      totalDurationSec: Math.round(totalDurationSec),
      thumbnailUrl,
      thumbnail: preset.thumbnail,
      videoUrl,
    },
    captions: {
      enabled: preset.captions.enabled,
      style: preset.captions.style,
      burnedIn: preset.captions.burnedIn,
      format: preset.captions.format,
      cueCount,
      subtitlesSrt: srt,
    },
    metadata,
    compliance: {
      passed: failedChecks.length === 0,
      readyToPublish: failedChecks.length === 0,
      failedCount: failedChecks.length,
      warningCount: warningChecks.length,
      checks,
    },
    generatedAt: new Date().toISOString(),
  };

  let savedPublishingJobId: number | null = publishJob?.id ?? null;
  if (params.saveToPublishingJob) {
    const tagsJson = {
      ...publishMeta,
      tags,
      hashtags: metadata.hashtags,
      ai_label_applied: aiDisclosure,
      export_preset_id: preset.id,
      export_preset_name: preset.name,
      export_checklist: checks,
      export_ready: failedChecks.length === 0,
      thumbnail_strategy: preset.thumbnail.strategy,
      subtitles_srt_preview: srt.slice(0, 500),
    };
    if (publishJob) {
      await db
        .update(publishingJobs)
        .set({
          platform: preset.platform,
          title: metadata.title,
          description: metadata.description,
          tagsJson: tagsJson as never,
          privacyStatus,
        })
        .where(eq(publishingJobs.id, publishJob.id));
      savedPublishingJobId = publishJob.id;
    } else {
      const [created] = await db
        .insert(publishingJobs)
        .values({
          userUid: params.userUid,
          projectId: params.projectId,
          platform: preset.platform,
          title: metadata.title || project.title,
          description: metadata.description || project.description,
          tagsJson: tagsJson as never,
          privacyStatus,
          status: 'ready_for_export',
        })
        .returning({ id: publishingJobs.id });
      savedPublishingJobId = created.id;
    }
  }

  return { ...packageResult, savedPublishingJobId };
}
