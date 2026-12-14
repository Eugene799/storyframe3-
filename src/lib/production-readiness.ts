import { and, asc, desc, eq, inArray, isNotNull, or } from 'drizzle-orm';
import { db } from '../db/index.ts';
import { agentRuns, assets, generationJobs, projects, renderJobs, scenes } from '../db/schema.ts';

/**
 * Production media rules:
 * - A keyframe must be stored, generated, or a real remote image. A bundled
 *   `/assets/...` reference is a design placeholder, not a production frame.
 * - A voiceover must be stored or remote, and it must not come from the
 *   deterministic synthetic-tone fallback.
 * - Video clips are optional; a generated keyframe with camera motion is valid.
 */
export type SceneVisualSource = 'stored' | 'remote' | 'bundled_placeholder' | 'missing';
export type SceneVoiceSource =
  | 'stored'
  | 'remote'
  | 'synthetic_placeholder'
  | 'missing';

export interface SceneMediaFields {
  imageUrl?: string | null;
  imageObjectKey?: string | null;
  videoClipUrl?: string | null;
  videoObjectKey?: string | null;
  audioClipUrl?: string | null;
  audioObjectKey?: string | null;
}

export interface SceneMediaProvenance {
  imageProviders?: string[];
  audioProviders?: string[];
}

export interface SceneMediaAssessment {
  sceneNumber: number;
  hasVisual: boolean;
  hasVoice: boolean;
  productionReady: boolean;
  visualSource: SceneVisualSource;
  voiceSource: SceneVoiceSource;
  blockers: string[];
}

export interface ProjectProductionReadiness {
  ready: boolean;
  sceneCount: number;
  missingVisualScenes: number[];
  missingVoiceScenes: number[];
  placeholderVisualScenes: number[];
  syntheticVoiceScenes: number[];
  blockers: string[];
}

const SYNTHETIC_IMAGE_PROVIDERS = new Set(['studio_vault_fallback']);
const SYNTHETIC_VOICE_PROVIDERS = new Set(['storyframe_dsp_fallback']);

function isRemoteOrInline(value: string | null | undefined): boolean {
  if (!value) return false;
  return /^(https?:|data:)/i.test(value);
}

function isBundledPath(value: string | null | undefined): boolean {
  return Boolean(value && value.startsWith('/'));
}

/**
 * Assesses one scene without touching the database. The latest asset provider
 * rows are passed in so a synthetic voiceover is not mistaken for a real one.
 */
export function assessSceneMedia(
  scene: SceneMediaFields & { sceneNumber: number },
  provenance: SceneMediaProvenance = {}
): SceneMediaAssessment {
  const imageProviders = provenance.imageProviders || [];
  const audioProviders = provenance.audioProviders || [];

  let visualSource: SceneVisualSource = 'missing';
  if (scene.videoObjectKey || scene.imageObjectKey) {
    visualSource = 'stored';
  } else if (isRemoteOrInline(scene.videoClipUrl) || isRemoteOrInline(scene.imageUrl)) {
    visualSource = imageProviders.some((provider) => SYNTHETIC_IMAGE_PROVIDERS.has(provider))
      ? 'bundled_placeholder'
      : 'remote';
  } else if (isBundledPath(scene.videoClipUrl) || isBundledPath(scene.imageUrl)) {
    visualSource = 'bundled_placeholder';
  }

  let voiceSource: SceneVoiceSource = 'missing';
  if (audioProviders.some((provider) => SYNTHETIC_VOICE_PROVIDERS.has(provider))) {
    voiceSource = 'synthetic_placeholder';
  } else if (scene.audioObjectKey) {
    voiceSource = 'stored';
  } else if (isRemoteOrInline(scene.audioClipUrl)) {
    voiceSource = 'remote';
  } else if (isBundledPath(scene.audioClipUrl)) {
    voiceSource = 'synthetic_placeholder';
  }

  const hasVisual = visualSource === 'stored' || visualSource === 'remote';
  const hasVoice = voiceSource === 'stored' || voiceSource === 'remote';
  const blockers: string[] = [];

  if (!hasVisual) {
    blockers.push(
      visualSource === 'bundled_placeholder'
        ? `Scene ${scene.sceneNumber} uses a bundled placeholder keyframe. Generate a scene image.`
        : `Scene ${scene.sceneNumber} has no keyframe. Generate a scene image.`
    );
  }
  if (!hasVoice) {
    blockers.push(
      voiceSource === 'synthetic_placeholder'
        ? `Scene ${scene.sceneNumber} uses the synthetic placeholder voice. Generate a real voiceover.`
        : `Scene ${scene.sceneNumber} has no voiceover. Generate narration audio.`
    );
  }

  return {
    sceneNumber: scene.sceneNumber,
    hasVisual,
    hasVoice,
    productionReady: hasVisual && hasVoice,
    visualSource,
    voiceSource,
    blockers,
  };
}

export function summarizeSceneAssessments(
  assessments: SceneMediaAssessment[]
): ProjectProductionReadiness {
  const missingVisualScenes: number[] = [];
  const missingVoiceScenes: number[] = [];
  const placeholderVisualScenes: number[] = [];
  const syntheticVoiceScenes: number[] = [];
  const blockers: string[] = [];

  for (const assessment of assessments) {
    if (!assessment.hasVisual) {
      missingVisualScenes.push(assessment.sceneNumber);
      if (assessment.visualSource === 'bundled_placeholder') {
        placeholderVisualScenes.push(assessment.sceneNumber);
      }
    }
    if (!assessment.hasVoice) {
      missingVoiceScenes.push(assessment.sceneNumber);
      if (assessment.voiceSource === 'synthetic_placeholder') {
        syntheticVoiceScenes.push(assessment.sceneNumber);
      }
    }
    blockers.push(...assessment.blockers);
  }

  if (assessments.length === 0) {
    blockers.push('The project has no scenes. Add scenes before rendering.');
  }

  return {
    ready: assessments.length > 0 && blockers.length === 0,
    sceneCount: assessments.length,
    missingVisualScenes,
    missingVoiceScenes,
    placeholderVisualScenes,
    syntheticVoiceScenes,
    blockers,
  };
}

/**
 * Reads the project scenes and the latest image/audio provenance rows, then
 * returns a production-readiness report for the master render.
 */
export async function inspectProjectProductionReadiness(
  projectId: number
): Promise<ProjectProductionReadiness> {
  const sceneRows = await db
    .select({
      id: scenes.id,
      sceneNumber: scenes.sceneNumber,
      imageUrl: scenes.imageUrl,
      imageObjectKey: scenes.imageObjectKey,
      videoClipUrl: scenes.videoClipUrl,
      videoObjectKey: scenes.videoObjectKey,
      audioClipUrl: scenes.audioClipUrl,
      audioObjectKey: scenes.audioObjectKey,
    })
    .from(scenes)
    .where(eq(scenes.projectId, projectId))
    .orderBy(asc(scenes.sceneNumber));

  if (sceneRows.length === 0) {
    return summarizeSceneAssessments([]);
  }

  const sceneIds = sceneRows.map((scene) => scene.id);
  const assetRows = await db
    .select({
      id: assets.id,
      sceneId: assets.sceneId,
      assetType: assets.assetType,
      providerName: assets.providerName,
      createdAt: assets.createdAt,
    })
    .from(assets)
    .where(inArray(assets.sceneId, sceneIds))
    .orderBy(asc(assets.createdAt), asc(assets.id));

  const latestImageProvider = new Map<number, string>();
  const latestAudioProvider = new Map<number, string>();
  for (const asset of assetRows) {
    if (asset.sceneId === null) continue;
    if (asset.assetType === 'image') latestImageProvider.set(asset.sceneId, asset.providerName);
    if (asset.assetType === 'audio') latestAudioProvider.set(asset.sceneId, asset.providerName);
  }

  const assessments = sceneRows.map((scene) =>
    assessSceneMedia(scene, {
      imageProviders: latestImageProvider.has(scene.id)
        ? [latestImageProvider.get(scene.id) as string]
        : [],
      audioProviders: latestAudioProvider.has(scene.id)
        ? [latestAudioProvider.get(scene.id) as string]
        : [],
    })
  );

  return summarizeSceneAssessments(assessments);
}

/**
 * Returns the newest completed render that has durable output. A row without
 * an object key or URL cannot be published or used as the final video.
 */
export async function findCompletedProductionRender(projectId: number) {
  const [row] = await db
    .select({
      id: renderJobs.id,
      r2ObjectKey: renderJobs.r2ObjectKey,
      outputUrl: renderJobs.outputUrl,
      durationSec: renderJobs.durationSec,
      resolution: renderJobs.resolution,
      createdAt: renderJobs.createdAt,
    })
    .from(renderJobs)
    .innerJoin(projects, eq(projects.id, renderJobs.projectId))
    .where(
      and(
        eq(renderJobs.projectId, projectId),
        eq(renderJobs.status, 'completed'),
        // A scene edit moves the project out of `completed`. The old render is
        // then stale and must not be used for publishing or the final preview.
        eq(projects.status, 'completed'),
        or(isNotNull(renderJobs.r2ObjectKey), isNotNull(renderJobs.outputUrl))
      )
    )
    .orderBy(desc(renderJobs.createdAt))
    .limit(1);

  return row ?? null;
}

/**
 * After a scene edit, the old MP4 is stale. This moves the project back to the
 * pre-render state and clears the published final URL. The render history stays
 * intact, but the workspace will not show the old video as current.
 */
export async function refreshProjectProductionStatus(
  projectId: number
): Promise<ProjectProductionReadiness> {
  const readiness = await inspectProjectProductionReadiness(projectId);

  await db
    .update(projects)
    .set({
      status: readiness.ready ? 'ready_to_render' : 'needs_attention',
      progress: 95,
      finalVideoUrl: null,
      updatedAt: new Date(),
    })
    .where(eq(projects.id, projectId));

  // The previous MP4 is stale. Put QA, final render, and export back in the
  // queue so the pipeline does not show a completed export for old scenes.
  await db
    .update(generationJobs)
    .set({
      status: 'queued',
      progress: 0,
      outputMetaJson: null,
      errorInfo: null,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(generationJobs.projectId, projectId),
        inArray(generationJobs.stage, ['quality_assurance', 'final_rendering', 'export'])
      )
    );

  await db
    .update(agentRuns)
    .set({ status: 'pending', outputSummary: 'QA queued for the next master render.' })
    .where(and(eq(agentRuns.projectId, projectId), eq(agentRuns.agentNumber, 9)));

  return readiness;
}
