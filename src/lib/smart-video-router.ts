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
    label: 'Smart Mix (Auto-Rotate All Active Providers)',
    shortLabel: 'Smart Mix (All Active)',
    description:
      'Rotates VideoGen, Everypixel, Leonardo Motion, Cloudflare FLUX, Pexels HD B-Roll, and JSON2Video within your budget cap.',
    providerIds: [
      'videogen',
      'everypixel_video',
      'leonardo_motion',
      'cloudflare_workers_ai',
      'stock_media_providers',
      'json2video',
    ],
  },
  {
    value: 'videogen_first',
    label: 'VideoGen Priority + Mixed Rotation',
    shortLabel: 'VideoGen Priority',
    description: 'Prioritizes VideoGen AI motion clips on hero scenes, mixing Everypixel, Leonardo, and stock B-Roll.',
    providerIds: ['videogen'],
  },
  {
    value: 'everypixel_first',
    label: 'Everypixel Labs (Kling) Priority + Mix',
    shortLabel: 'Everypixel Priority',
    description: 'Prioritizes Everypixel Labs AI video generation (Kling) on key beats with mixed fallback.',
    providerIds: ['everypixel_video'],
  },
  {
    value: 'leonardo_first',
    label: 'Leonardo AI Motion (SVD) + Phoenix Keyframes',
    shortLabel: 'Leonardo AI Priority',
    description: 'Generates high-fidelity Leonardo keyframes and animates them via Leonardo Motion SVD.',
    providerIds: ['leonardo_motion', 'leonardo_ai'],
  },
  {
    value: 'cloudflare_flux_first',
    label: 'Cloudflare Workers AI (FLUX) + Camera Motion',
    shortLabel: 'Cloudflare FLUX + Motion',
    description: 'Renders cohesive FLUX AI keyframes per scene animated with 60fps FFmpeg camera moves.',
    providerIds: ['cloudflare_workers_ai'],
  },
  {
    value: 'pexels_first',
    label: 'Pexels HD B-Roll Stock Video Priority',
    shortLabel: 'Pexels HD Stock Priority',
    description: 'Uses licensed Pexels HD MP4 footage across scenes at zero per-clip media cost.',
    providerIds: ['stock_media_providers'],
  },
  {
    value: 'json2video_first',
    label: 'JSON2Video Cloud Render + Mixed Scene Clips',
    shortLabel: 'JSON2Video Cloud Mix',
    description: 'Balances active AI/stock clips and prioritizes JSON2Video Cloud Render Farm assembly.',
    providerIds: ['json2video'],
  },
  {
    value: 'stock_and_ai_stretch',
    label: 'Budget Stretch (Cloudflare FLUX + Pexels B-Roll)',
    shortLabel: 'Budget Stretch (FLUX + Stock)',
    description: 'Stretches tight budgets using zero/near-zero cost FLUX keyframes and Pexels HD footage.',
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

function getAiVideoUnitCost(choice: SceneVideoChoice): number {
  if (choice === 'videogen') return PROVIDER_ESTIMATED_UNIT_COST_USD.videogen;
  if (choice === 'everypixel_video') return PROVIDER_ESTIMATED_UNIT_COST_USD.everypixel_video;
  if (choice === 'leonardo_motion') return PROVIDER_ESTIMATED_UNIT_COST_USD.leonardo_motion;
  return 0;
}

export function planSmartMixedVideoScenes(params: {
  sceneCount: number;
  budgetCapUsd?: number;
  qualityTier?: 'fast_preview' | 'standard' | 'high_quality';
  routingMode?: string;
  available: AvailableVideoProviders;
  rotationSeed?: number;
}): SmartMixedVideoPlan {
  const count = Math.max(1, Math.min(200, Math.round(params.sceneCount || 1)));
  const routingMode = normalizeVideoRoutingMode(params.routingMode);
  const rawCap = Number(params.budgetCapUsd);
  const budgetCapUsd =
    Number.isFinite(rawCap) && rawCap > 0 ? Number(rawCap.toFixed(2)) : 15.0;

  const reservedOverheadUsd = Number(
    (count * PROVIDER_ESTIMATED_UNIT_COST_USD.voiceAndRenderPerScene).toFixed(3)
  );
  const visualBudgetUsd = Number(Math.max(0.05, budgetCapUsd - reservedOverheadUsd).toFixed(3));
  let remainingVisualBudget = visualBudgetUsd;
  const seed = Math.abs(Math.round(params.rotationSeed ?? 0));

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

  const pickImageProvider = (idx: number, usePaidLeonardoBudget: boolean): SceneImageChoice => {
    if (routingMode === 'cloudflare_flux_first' && params.available.cloudflareAi) {
      remainingVisualBudget = Math.max(
        0,
        remainingVisualBudget - PROVIDER_ESTIMATED_UNIT_COST_USD.cloudflare_workers_ai
      );
      return 'cloudflare_workers_ai';
    }
    if (routingMode === 'pexels_first' && params.available.pexels) {
      return 'pexels_photo';
    }
    if (
      usePaidLeonardoBudget &&
      params.available.leonardo &&
      remainingVisualBudget >= PROVIDER_ESTIMATED_UNIT_COST_USD.leonardo_ai &&
      (routingMode === 'leonardo_first' || idx % 3 === 1 || !params.available.cloudflareAi)
    ) {
      remainingVisualBudget -= PROVIDER_ESTIMATED_UNIT_COST_USD.leonardo_ai;
      return 'leonardo_ai';
    }
    if (params.available.cloudflareAi) {
      remainingVisualBudget = Math.max(
        0,
        remainingVisualBudget - PROVIDER_ESTIMATED_UNIT_COST_USD.cloudflare_workers_ai
      );
      return 'cloudflare_workers_ai';
    }
    if (params.available.leonardo && remainingVisualBudget >= PROVIDER_ESTIMATED_UNIT_COST_USD.leonardo_ai) {
      remainingVisualBudget -= PROVIDER_ESTIMATED_UNIT_COST_USD.leonardo_ai;
      return 'leonardo_ai';
    }
    if (params.available.pexels) {
      return 'pexels_photo';
    }
    return 'studio_vault';
  };

  const stockCycle: SceneVideoChoice[] = [];
  if (params.available.pexels) stockCycle.push('pexels_video');
  if (stockCycle.length === 0) stockCycle.push('ffmpeg_motion');

  const aiVideoCycle: SceneVideoChoice[] = [];
  if (routingMode === 'everypixel_first') {
    if (params.available.everypixel) aiVideoCycle.push('everypixel_video');
    if (params.available.videogen) aiVideoCycle.push('videogen');
    if (params.available.leonardo) aiVideoCycle.push('leonardo_motion');
  } else if (routingMode === 'leonardo_first') {
    if (params.available.leonardo) aiVideoCycle.push('leonardo_motion');
    if (params.available.videogen) aiVideoCycle.push('videogen');
    if (params.available.everypixel) aiVideoCycle.push('everypixel_video');
  } else {
    if (params.available.videogen) aiVideoCycle.push('videogen');
    if (params.available.everypixel) aiVideoCycle.push('everypixel_video');
    if (params.available.leonardo) aiVideoCycle.push('leonardo_motion');
  }

  const estimatedAllAiCost =
    count * (aiVideoCycle.length > 0 ? getAiVideoUnitCost(aiVideoCycle[0]) : 0);
  const budgetStretchActivated =
    routingMode === 'stock_and_ai_stretch' ||
    routingMode === 'cloudflare_flux_first' ||
    routingMode === 'pexels_first' ||
    estimatedAllAiCost > visualBudgetUsd;

  const preferCloudRender =
    routingMode === 'json2video_first' || Boolean(params.available.json2video);

  const slots: SmartScenePlanSlot[] = [];
  let totalVisualCost = 0;
  let lastVideoChoice: SceneVideoChoice | null = null;
  let stockRotationIdx = seed;
  let aiRotationIdx = seed;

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

    let videoChoice: SceneVideoChoice = 'ffmpeg_motion';
    let sceneVideoCost = 0;
    let rationale = 'Mixed motion & keyframe rotation';

    if (routingMode === 'cloudflare_flux_first') {
      videoChoice = 'ffmpeg_motion';
      rationale = 'Cloudflare Workers AI (FLUX) keyframe + 60fps FFmpeg camera motion';
    } else if (routingMode === 'pexels_first') {
      videoChoice = params.available.pexels ? 'pexels_video' : 'ffmpeg_motion';
      rationale = params.available.pexels
        ? 'Pexels HD B-Roll stock video priority ($0.00 media cost)'
        : 'Fallback to FFmpeg motion (Pexels key not active)';
    } else {
      const isPriorityAiMode =
        routingMode === 'videogen_first' ||
        routingMode === 'everypixel_first' ||
        routingMode === 'leonardo_first';

      const allowAiVideoSlot =
        routingMode !== 'stock_and_ai_stretch' &&
        aiVideoCycle.length > 0 &&
        (isPriorityAiMode
          ? role === 'hook' || role === 'climax' || idx % 2 === 0
          : role === 'hook' ||
            role === 'climax' ||
            (idx % 3 === 0 && (!budgetStretchActivated || aiVideoCycle.length >= 3)));

      if (allowAiVideoSlot) {
        const preferredAi = aiVideoCycle[aiRotationIdx % aiVideoCycle.length];
        const candidates: SceneVideoChoice[] =
          aiVideoCycle.length > 1 && preferredAi === lastVideoChoice
            ? [
                aiVideoCycle[(aiRotationIdx + 1) % aiVideoCycle.length],
                ...aiVideoCycle.filter(
                  (c) => c !== aiVideoCycle[(aiRotationIdx + 1) % aiVideoCycle.length]
                ),
              ]
            : [preferredAi, ...aiVideoCycle.filter((c) => c !== preferredAi)];

        let chosenAi: SceneVideoChoice | null = null;
        for (const cand of candidates) {
          const cost = getAiVideoUnitCost(cand);
          if (remainingVisualBudget >= cost) {
            chosenAi = cand;
            sceneVideoCost = cost;
            remainingVisualBudget -= cost;
            aiRotationIdx += 1;
            break;
          }
        }

        if (chosenAi) {
          videoChoice = chosenAi;
          rationale =
            role === 'hook' || role === 'climax'
              ? `Hero ${role} beat allocated ${chosenAi} AI motion within $${budgetCapUsd.toFixed(2)} budget cap`
              : `Pattern-interrupt rotation via ${chosenAi} to elevate visual variety`;
        } else {
          videoChoice = stockCycle[stockRotationIdx % stockCycle.length];
          stockRotationIdx += 1;
          rationale = `Budget-stretch fallback to ${videoChoice} (paid AI video budget preserved for earlier beats)`;
        }
      } else if (idx % 4 === 2 && params.available.cloudflareAi) {
        videoChoice = 'ffmpeg_motion';
        rationale = 'Stylized AI keyframe + 60fps FFmpeg camera vector rhythm contrast';
      } else {
        videoChoice = stockCycle[stockRotationIdx % stockCycle.length];
        stockRotationIdx += 1;
        rationale = `Mixed HD B-Roll rotation via ${videoChoice} ($0.00 media cost)`;
      }
    }

    const usePaidLeonardo =
      routingMode === 'leonardo_first' ||
      (params.qualityTier !== 'fast_preview' &&
        (role === 'hook' || role === 'climax' || idx % 4 === 1));
    const beforeImgBudget = remainingVisualBudget;
    const imageChoice = pickImageProvider(idx, usePaidLeonardo);
    const sceneImgCost = Number(Math.max(0, beforeImgBudget - remainingVisualBudget).toFixed(4));
    const slotCost = Number((sceneVideoCost + sceneImgCost).toFixed(4));

    totalVisualCost += slotCost;
    providerCounts[videoChoice] += 1;
    imageProviderCounts[imageChoice] += 1;
    lastVideoChoice = videoChoice;

    slots.push({
      sceneIndex: idx,
      role,
      videoChoice,
      imageChoice,
      enableEverypixel: videoChoice === 'everypixel_video',
      enableVideoGen: videoChoice === 'videogen',
      enableLeonardoMotion: videoChoice === 'leonardo_motion',
      preferFastStock:
        routingMode === 'pexels_first' ||
        (idx >= 3 &&
          videoChoice !== 'videogen' &&
          videoChoice !== 'everypixel_video' &&
          videoChoice !== 'leonardo_motion' &&
          routingMode !== 'cloudflare_flux_first' &&
          routingMode !== 'leonardo_first'),
      estimatedVisualCostUsd: slotCost,
      rationale,
    });
  }

  const totalEstimatedVisualCostUsd = Number(totalVisualCost.toFixed(3));
  const totalEstimatedProjectCostUsd = Number(
    (reservedOverheadUsd + totalEstimatedVisualCostUsd).toFixed(2)
  );

  const activeLabels = Object.entries(providerCounts)
    .filter(([, n]) => n > 0)
    .map(([name, n]) => `${name} (${n}x)`);
  if (routingMode === 'json2video_first' && params.available.json2video) {
    activeLabels.push('JSON2Video cloud render');
  }

  return {
    routingMode,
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
    rotationSummary: `${activeLabels.join(' + ')} · Est. $${totalEstimatedProjectCostUsd.toFixed(
      2
    )} / $${budgetCapUsd.toFixed(2)} cap`,
    slots,
  };
}
