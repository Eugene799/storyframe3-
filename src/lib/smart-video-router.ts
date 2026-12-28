import { classifyPromptGenreAndMediaStrategy, type MediaStrategy } from './script-sanitizer-and-bible.ts';

export type VideoRoutingMode =
  | 'smart_mix'
  | 'videogen_first'
  | 'everypixel_first'
  | 'leonardo_first'
  | 'cloudflare_flux_first'
  | 'pexels_first'
  | 'json2video_first'
  | 'stock_and_ai_stretch';

export interface VideoRoutingModeOption {
  value: VideoRoutingMode;
  label: string;
  shortLabel: string;
  description: string;
  providerIds: string[];
}

export const VIDEO_ROUTING_MODE_OPTIONS: readonly VideoRoutingModeOption[] = [
  {
    value: 'smart_mix',
    label: 'Cohesive Engine Lock (Auto-Select Best Active Provider)',
    shortLabel: 'Cohesive Engine Lock',
    description:
      'Selects ONE cohesive primary visual engine per video based on genre media strategy and active credentials, using secondary providers strictly as failover.',
    providerIds: [
      'cloudflare_workers_ai',
      'leonardo_ai',
      'videogen',
      'everypixel_video',
      'leonardo_motion',
      'stock_media_providers',
      'json2video',
    ],
  },
  {
    value: 'videogen_first',
    label: 'VideoGen Locked Engine + Failover',
    shortLabel: 'VideoGen Priority',
    description: 'Locks VideoGen AI motion clips consistently across the video with ordered failover.',
    providerIds: ['videogen'],
  },
  {
    value: 'everypixel_first',
    label: 'Everypixel Labs (Kling) Locked Engine',
    shortLabel: 'Everypixel Priority',
    description: 'Locks Everypixel Labs AI video generation consistently across the video with ordered failover.',
    providerIds: ['everypixel_video'],
  },
  {
    value: 'leonardo_first',
    label: 'Leonardo AI Phoenix / Motion Locked Engine',
    shortLabel: 'Leonardo AI Priority',
    description: 'Locks Leonardo Phoenix keyframes (and Motion SVD when within budget) consistently across every scene.',
    providerIds: ['leonardo_motion', 'leonardo_ai'],
  },
  {
    value: 'cloudflare_flux_first',
    label: 'Cloudflare Workers AI (FLUX) + Ken Burns Motion',
    shortLabel: 'Cloudflare FLUX + Motion',
    description: 'Locks cohesive FLUX AI keyframes across every scene animated with smooth FFmpeg Ken Burns motion.',
    providerIds: ['cloudflare_workers_ai'],
  },
  {
    value: 'pexels_first',
    label: 'Pexels HD Stock Video Priority',
    shortLabel: 'Pexels HD Stock Priority',
    description: 'Uses licensed Pexels HD footage consistently for real-world explainers/essays at zero media cost.',
    providerIds: ['stock_media_providers'],
  },
  {
    value: 'json2video_first',
    label: 'JSON2Video Cloud Render + Cohesive Engine Lock',
    shortLabel: 'JSON2Video Cloud Render',
    description: 'Locks one cohesive visual engine across all scenes and prioritizes JSON2Video Cloud Render Farm assembly.',
    providerIds: ['json2video'],
  },
  {
    value: 'stock_and_ai_stretch',
    label: 'Budget Stretch (Zero-Cost Cohesive Lock)',
    shortLabel: 'Budget Stretch',
    description: 'Stretches tight budgets by locking one low/zero-cost visual engine across all scenes.',
    providerIds: ['cloudflare_workers_ai', 'stock_media_providers'],
  },
] as const;

export type VideoGenVisualPacing = 'FAST' | 'MEDIUM' | 'SLOW';
export type VideoGenQuality = 'LOW' | 'STANDARD' | 'HIGH' | 'MAX';
export type VideoGenVisualStyleType = 'AI_IMAGE' | 'STOCK';

export interface VideoGenAspectRatio {
  width: number;
  height: number;
}

export interface VideoGenWorkflowRequest {
  script: string;
  visualStyle: {
    type: VideoGenVisualStyleType;
    aiStyle?: string;
  };
  visualPacing: VideoGenVisualPacing;
  quality: VideoGenQuality;
  aspectRatio: VideoGenAspectRatio;
  autoExport: boolean;
  videoEdits: Array<{
    type: 'ENABLE_CAPTIONS' | 'CONVERT_IMAGES_TO_VIDEOS';
    motionPrompt?: string;
    muteOutputVideos?: boolean;
    quality?: VideoGenQuality;
  }>;
}

export interface AvailableVideoProviders {
  videogen: boolean;
  everypixel: boolean;
  cloudflareAi: boolean;
  leonardo: boolean;
  pexels: boolean;
  json2video?: boolean;
}

export type SceneVideoChoice =
  | 'videogen'
  | 'everypixel_video'
  | 'leonardo_motion'
  | 'pexels_video'
  | 'ffmpeg_motion';

export type SceneImageChoice =
  | 'cloudflare_workers_ai'
  | 'leonardo_ai'
  | 'pexels_photo'
  | 'studio_vault';

export interface SmartScenePlanSlot {
  sceneIndex: number;
  role: 'hook' | 'climax' | 'rehook' | 'story' | 'outro';
  videoChoice: SceneVideoChoice;
  imageChoice: SceneImageChoice;
  enableEverypixel: boolean;
  enableVideoGen: boolean;
  enableLeonardoMotion: boolean;
  preferFastStock: boolean;
  estimatedVisualCostUsd: number;
  rationale: string;
}

export interface SmartMixedVideoPlan {
  routingMode: VideoRoutingMode;
  mediaStrategy: MediaStrategy;
  lockedImageEngine: SceneImageChoice;
  failoverImageEngines: SceneImageChoice[];
  lockedVideoEngine: SceneVideoChoice;
  failoverVideoEngines: SceneVideoChoice[];
  budgetCapUsd: number;
  reservedOverheadUsd: number;
  visualBudgetUsd: number;
  totalEstimatedVisualCostUsd: number;
  totalEstimatedProjectCostUsd: number;
  withinBudgetCap: boolean;
  budgetStretchActivated: boolean;
  preferCloudRender: boolean;
  providerCounts: Record<SceneVideoChoice, number>;
  imageProviderCounts: Record<SceneImageChoice, number>;
  rotationSummary: string;
  slots: SmartScenePlanSlot[];
}

export const PROVIDER_ESTIMATED_UNIT_COST_USD = {
  videogen: 0.14,
  everypixel_video: 0.09,
  leonardo_motion: 0.06,
  leonardo_ai: 0.025,
  cloudflare_workers_ai: 0.002,
  pexels_video: 0.0,
  pexels_photo: 0.0,
  ffmpeg_motion: 0.0,
  studio_vault: 0.0,
  voiceAndRenderPerScene: 0.022,
} as const;

export const WATERCOLOR_UNCLUTTERED_AI_STYLE =
  'Loose watercolor illustration, visible brushstrokes, soft color bleeds, paper texture, muted palette. A clear uncluttered subject centered in the frame, occupying only the middle half of the image, with generous empty margins on all four sides, no background clutter.';

export function mapStudioQualityToVideoGen(
  qualityTier: string | undefined
): VideoGenQuality {
  if (qualityTier === 'high_quality') return 'MAX';
  if (qualityTier === 'standard') return 'HIGH';
  return 'HIGH';
}

export function normalizeVideoRoutingMode(raw: string | undefined): VideoRoutingMode {
  const value = (raw || '').trim().toLowerCase();
  if (value === 'videogen' || value === 'videogen_first') return 'videogen_first';
  if (value === 'everypixel' || value === 'everypixel_first') return 'everypixel_first';
  if (value === 'leonardo' || value === 'leonardo_first' || value === 'leonardo_motion') {
    return 'leonardo_first';
  }
  if (
    value === 'cloudflare' ||
    value === 'cloudflare_flux' ||
    value === 'cloudflare_flux_first' ||
    value === 'flux'
  ) {
    return 'cloudflare_flux_first';
  }
  if (value === 'pexels_first' || value === 'stock_only') return 'pexels_first';
  if (value === 'json2video' || value === 'json2video_first') return 'json2video_first';
  if (value === 'pexels' || value === 'stock_and_ai_stretch') {
    return 'stock_and_ai_stretch';
  }
  return 'smart_mix';
}

export function toVideoGenAspectRatio(ratio?: string): VideoGenAspectRatio {
  if (ratio === '9:16') return { width: 9, height: 16 };
  if (ratio === '1:1') return { width: 1, height: 1 };
  return { width: 16, height: 9 };
}

export function buildVideoGenWorkflowRequest(params: {
  script: string;
  visualStyleLabel?: string;
  aiStyle?: string;
  visualStyleType?: VideoGenVisualStyleType | 'STOCK_VIDEO';
  visualPacing?: VideoGenVisualPacing;
  qualityTier?: string;
  explicitQuality?: VideoGenQuality;
  aspectRatio?: string;
  enableCaptions?: boolean;
  convertImagesToVideos?: boolean;
  motionPrompt?: string;
  autoExport?: boolean;
}): VideoGenWorkflowRequest {
  const aiStyleText = (params.aiStyle || '').trim();
  const styleLabel = (params.visualStyleLabel || '').trim();
  const resolvedAiStyle =
    aiStyleText ||
    (styleLabel
      ? `${styleLabel}, cinematic editorial framing, clean uncluttered focal composition, rich natural texture. No on-image text, letters, labels, charts, or infographic clutter.`
      : WATERCOLOR_UNCLUTTERED_AI_STYLE);

  const normalizedStyleType: VideoGenVisualStyleType =
    params.visualStyleType === 'STOCK' || params.visualStyleType === 'STOCK_VIDEO'
      ? 'STOCK'
      : 'AI_IMAGE';

  const edits: VideoGenWorkflowRequest['videoEdits'] = [];
  if (params.enableCaptions !== false) {
    edits.push({ type: 'ENABLE_CAPTIONS' });
  }
  if (params.convertImagesToVideos !== false) {
    edits.push({
      type: 'CONVERT_IMAGES_TO_VIDEOS',
      ...(params.motionPrompt ? { motionPrompt: params.motionPrompt } : {}),
      muteOutputVideos: true,
      quality: params.explicitQuality || mapStudioQualityToVideoGen(params.qualityTier),
    });
  }

  return {
    script: params.script.trim().slice(0, 8000),
    visualStyle: {
      type: normalizedStyleType,
      ...(normalizedStyleType === 'STOCK' ? {} : { aiStyle: resolvedAiStyle }),
    },
    visualPacing: params.visualPacing || 'MEDIUM',
    quality: params.explicitQuality || mapStudioQualityToVideoGen(params.qualityTier),
    aspectRatio: toVideoGenAspectRatio(params.aspectRatio),
    autoExport: params.autoExport !== false,
    videoEdits: edits,
  };
}

function getVideoUnitCost(choice: SceneVideoChoice): number {
  if (choice === 'videogen') return PROVIDER_ESTIMATED_UNIT_COST_USD.videogen;
  if (choice === 'everypixel_video') return PROVIDER_ESTIMATED_UNIT_COST_USD.everypixel_video;
  if (choice === 'leonardo_motion') return PROVIDER_ESTIMATED_UNIT_COST_USD.leonardo_motion;
  return 0;
}

function getImageUnitCost(choice: SceneImageChoice): number {
  if (choice === 'leonardo_ai') return PROVIDER_ESTIMATED_UNIT_COST_USD.leonardo_ai;
  if (choice === 'cloudflare_workers_ai') return PROVIDER_ESTIMATED_UNIT_COST_USD.cloudflare_workers_ai;
  return 0;
}

/**
 * Selects ONE locked primary visual engine (image + video) for the ENTIRE video based on
 * `mediaStrategy` (`ai_only` | `stock_plus_ai` | `stock_only`), configured providers, routing mode,
 * and budget cap. Secondary configured providers are ordered strictly as failover when the primary
 * engine errors or fails Vision QA — NEVER rotating visually incompatible engines mid-video.
 */
export function planSmartMixedVideoScenes(params: {
  sceneCount: number;
  budgetCapUsd?: number;
  qualityTier?: 'fast_preview' | 'standard' | 'high_quality';
  routingMode?: string;
  mediaStrategy?: MediaStrategy;
  prompt?: string;
  title?: string;
  visualStyle?: string;
  available: AvailableVideoProviders;
  rotationSeed?: number;
}): SmartMixedVideoPlan {
  const count = Math.max(1, Math.min(200, Math.round(params.sceneCount || 1)));
  const routingMode = normalizeVideoRoutingMode(params.routingMode);
  const promptStrategy = classifyPromptGenreAndMediaStrategy({
    prompt: params.prompt || '',
    title: params.title,
    visualStyle: params.visualStyle,
  }).media_strategy;
  const mediaStrategy: MediaStrategy =
    params.mediaStrategy === 'ai_only' || promptStrategy === 'ai_only' ? 'ai_only' : 'stock_only';

  const rawCap = Number(params.budgetCapUsd);
  const budgetCapUsd =
    Number.isFinite(rawCap) && rawCap > 0 ? Number(rawCap.toFixed(2)) : 15.0;

  const reservedOverheadUsd = Number(
    (count * PROVIDER_ESTIMATED_UNIT_COST_USD.voiceAndRenderPerScene).toFixed(3)
  );
  const visualBudgetUsd = Number(Math.max(0.05, budgetCapUsd - reservedOverheadUsd).toFixed(3));
  const allowStock = mediaStrategy !== 'ai_only';
  const stockOnly = mediaStrategy === 'stock_only';

  // 1. Build ordered candidate image engine chain respecting mediaStrategy & routingMode
  const imageCandidates: SceneImageChoice[] = [];
  const pushImage = (engine: SceneImageChoice) => {
    if (!imageCandidates.includes(engine)) imageCandidates.push(engine);
  };

  if (stockOnly) {
    // Pexels is mandatory; missing credentials must fail the scene, never switch media types.
    pushImage('pexels_photo');
  } else if (routingMode === 'leonardo_first') {
    if (params.available.leonardo) pushImage('leonardo_ai');
    else if (params.available.cloudflareAi) pushImage('cloudflare_workers_ai');
  } else if (routingMode === 'pexels_first' && allowStock) {
    if (params.available.pexels) pushImage('pexels_photo');
    if (params.available.cloudflareAi) pushImage('cloudflare_workers_ai');
    if (params.available.leonardo) pushImage('leonardo_ai');
    pushImage('studio_vault');
  } else {
    // One provider is locked for the entire AI project. Never switch art engines scene-to-scene.
    if (params.available.cloudflareAi) pushImage('cloudflare_workers_ai');
    else if (params.available.leonardo) pushImage('leonardo_ai');
  }

  // Pick ONE locked image engine that fits the full-video visual budget
  let lockedImageEngine: SceneImageChoice = stockOnly
    ? 'pexels_photo'
    : imageCandidates[0] || (params.available.leonardo ? 'leonardo_ai' : 'cloudflare_workers_ai');
  let budgetStretchActivated =
    routingMode === 'stock_and_ai_stretch' ||
    routingMode === 'cloudflare_flux_first' ||
    routingMode === 'pexels_first';

  if (count * getImageUnitCost(lockedImageEngine) > visualBudgetUsd) {
    const affordableImage = imageCandidates.find(
      (cand) => count * getImageUnitCost(cand) <= visualBudgetUsd
    );
    if (affordableImage && affordableImage !== lockedImageEngine) {
      lockedImageEngine = affordableImage;
      budgetStretchActivated = true;
    }
  }
  // Provider changes can alter medium/style; retry the locked provider internally instead.
  const failoverImageEngines: SceneImageChoice[] = [];

  // 2. Build ordered candidate video engine chain respecting mediaStrategy & routingMode
  const videoCandidates: SceneVideoChoice[] = [];
  const pushVideo = (engine: SceneVideoChoice) => {
    if (!videoCandidates.includes(engine)) videoCandidates.push(engine);
  };

  if (mediaStrategy === 'ai_only') {
    // AI-only projects animate their locked AI stills with FFmpeg; never introduce a second visual engine.
    pushVideo('ffmpeg_motion');
  } else if (stockOnly) {
    if (params.available.pexels) pushVideo('pexels_video');
    pushVideo('ffmpeg_motion');
  } else if (routingMode === 'cloudflare_flux_first' || routingMode === 'stock_and_ai_stretch') {
    if (routingMode === 'stock_and_ai_stretch' && allowStock && params.available.pexels) {
      pushVideo('pexels_video');
    }
    pushVideo('ffmpeg_motion');
  } else if (routingMode === 'pexels_first' && allowStock) {
    if (params.available.pexels) pushVideo('pexels_video');
    pushVideo('ffmpeg_motion');
  } else if (routingMode === 'videogen_first') {
    if (params.available.videogen) pushVideo('videogen');
    if (params.available.everypixel) pushVideo('everypixel_video');
    if (params.available.leonardo) pushVideo('leonardo_motion');
    pushVideo('ffmpeg_motion');
    if (allowStock && params.available.pexels) pushVideo('pexels_video');
  } else if (routingMode === 'everypixel_first') {
    if (params.available.everypixel) pushVideo('everypixel_video');
    if (params.available.videogen) pushVideo('videogen');
    if (params.available.leonardo) pushVideo('leonardo_motion');
    pushVideo('ffmpeg_motion');
    if (allowStock && params.available.pexels) pushVideo('pexels_video');
  } else if (routingMode === 'leonardo_first') {
    if (params.available.leonardo) pushVideo('leonardo_motion');
    pushVideo('ffmpeg_motion');
    if (params.available.videogen) pushVideo('videogen');
    if (params.available.everypixel) pushVideo('everypixel_video');
  } else {
    // smart_mix & json2video_first:
    // Lock ONE cohesive engine across every scene so the video never shifts look mid-story.
    if (mediaStrategy === 'ai_only') {
      // AI-only scenes keep their one locked still-image provider; FFmpeg animates those keyframes.
      pushVideo('ffmpeg_motion');
    } else {
      // stock_plus_ai: if lockedImageEngine is AI (FLUX/Leonardo), animate those cohesive keyframes;
      // if lockedImageEngine is Pexels stock, use Pexels HD video consistently.
      if (lockedImageEngine === 'pexels_photo' && params.available.pexels) {
        pushVideo('pexels_video');
        pushVideo('ffmpeg_motion');
      } else {
        pushVideo('ffmpeg_motion');
        if (params.available.pexels) pushVideo('pexels_video');
      }
      if (params.available.videogen) pushVideo('videogen');
      if (params.available.everypixel) pushVideo('everypixel_video');
      if (params.available.leonardo) pushVideo('leonardo_motion');
    }
  }

  const remainingForVideo = Math.max(
    0,
    visualBudgetUsd - count * getImageUnitCost(lockedImageEngine)
  );
  let lockedVideoEngine: SceneVideoChoice = videoCandidates[0] || 'ffmpeg_motion';
  if (count * getVideoUnitCost(lockedVideoEngine) > remainingForVideo) {
    const affordableVideo = videoCandidates.find(
      (cand) => count * getVideoUnitCost(cand) <= remainingForVideo
    );
    if (affordableVideo && affordableVideo !== lockedVideoEngine) {
      lockedVideoEngine = affordableVideo;
      budgetStretchActivated = true;
    }
  }
  const failoverVideoEngines = mediaStrategy === 'ai_only'
    ? []
    : videoCandidates.filter((e) => e !== lockedVideoEngine);

  const preferCloudRender =
    routingMode === 'json2video_first' || Boolean(params.available.json2video);

  const providerCounts: Record<SceneVideoChoice, number> = {
    videogen: 0,
    everypixel_video: 0,
    leonardo_motion: 0,
    pexels_video: 0,
    ffmpeg_motion: 0,
  };
  const imageProviderCounts: Record<SceneImageChoice, number> = {
    cloudflare_workers_ai: 0,
    leonardo_ai: 0,
    pexels_photo: 0,
    studio_vault: 0,
  };

  const sceneImgCost = getImageUnitCost(lockedImageEngine);
  const sceneVideoCost = getVideoUnitCost(lockedVideoEngine);
  const slotCost = Number((sceneImgCost + sceneVideoCost).toFixed(4));
  const preferFastStock = lockedImageEngine === 'pexels_photo' && allowStock;

  const slots: SmartScenePlanSlot[] = [];
  for (let idx = 0; idx < count; idx++) {
    const role: SmartScenePlanSlot['role'] =
      idx === 0
        ? 'hook'
        : idx === count - 1
        ? 'outro'
        : idx === Math.floor(count / 2)
        ? 'climax'
        : idx % 3 === 0
        ? 'rehook'
        : 'story';

    providerCounts[lockedVideoEngine] += 1;
    imageProviderCounts[lockedImageEngine] += 1;

    slots.push({
      sceneIndex: idx,
      role,
      videoChoice: lockedVideoEngine,
      imageChoice: lockedImageEngine,
      enableEverypixel: lockedVideoEngine === 'everypixel_video',
      enableVideoGen: lockedVideoEngine === 'videogen',
      enableLeonardoMotion: lockedVideoEngine === 'leonardo_motion',
      preferFastStock,
      estimatedVisualCostUsd: slotCost,
      rationale: `Locked visual engine (${lockedImageEngine} + ${lockedVideoEngine}) for cohesive ${mediaStrategy} look; failover: ${failoverImageEngines.join(' -> ') || 'none'}`,
    });
  }

  const totalEstimatedVisualCostUsd = Number((slotCost * count).toFixed(3));
  const totalEstimatedProjectCostUsd = Number(
    (reservedOverheadUsd + totalEstimatedVisualCostUsd).toFixed(2)
  );

  const summaryParts = [
    `Locked Image: ${lockedImageEngine} (${count}x)`,
    `Motion: ${lockedVideoEngine} (${count}x)`,
    `Strategy: ${mediaStrategy}`,
  ];
  if (routingMode === 'json2video_first' && params.available.json2video) {
    summaryParts.push('JSON2Video cloud render');
  }

  return {
    routingMode,
    mediaStrategy,
    lockedImageEngine,
    failoverImageEngines,
    lockedVideoEngine,
    failoverVideoEngines,
    budgetCapUsd,
    reservedOverheadUsd,
    visualBudgetUsd,
    totalEstimatedVisualCostUsd,
    totalEstimatedProjectCostUsd,
    withinBudgetCap: totalEstimatedProjectCostUsd <= budgetCapUsd,
    budgetStretchActivated,
    preferCloudRender,
    providerCounts,
    imageProviderCounts,
    rotationSummary: `${summaryParts.join(' · ')} · Est. $${totalEstimatedProjectCostUsd.toFixed(
      2
    )} / $${budgetCapUsd.toFixed(2)} cap`,
    slots,
  };
}
