export type VideoRoutingMode =
  | 'smart_mix'
  | 'videogen_first'
  | 'everypixel_first'
  | 'stock_and_ai_stretch';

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
}

export type SceneVideoChoice =
  | 'videogen'
  | 'everypixel_video'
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
  providerCounts: Record<SceneVideoChoice, number>;
  imageProviderCounts: Record<SceneImageChoice, number>;
  rotationSummary: string;
  slots: SmartScenePlanSlot[];
}

export const PROVIDER_ESTIMATED_UNIT_COST_USD = {
  videogen: 0.14,
  everypixel_video: 0.09,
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
  if (raw === 'videogen' || raw === 'videogen_first') return 'videogen_first';
  if (raw === 'everypixel' || raw === 'everypixel_first') return 'everypixel_first';
  if (raw === 'pexels' || raw === 'stock_and_ai_stretch') {
    return 'stock_and_ai_stretch';
  }
  return 'smart_mix';
}

export function toVideoGenAspectRatio(ratio?: string): VideoGenAspectRatio {
  if (ratio === '9:16') return { width: 9, height: 16 };
  if (ratio === '1:1') return { width: 1, height: 1 };
  return { width: 16, height: 9 };
}

/**
 * Builds an API payload compatible with `POST https://api.videogen.io/v1/workflows/script-to-video`
 * matching `@videogen/cli workflows script-to-video --wait --body '...'` and the live OpenAPI schema.
 */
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

/**
 * Smart Workflow + Budget-Aware Provider Rotation Engine.
 *
 * Balances visual diversity and budget efficiency across multi-scene productions:
 * - Reserving base voiceover/alignment/render overhead first so projects stay inside `budgetCapUsd`
 * - Assigning high-impact AI Video (`videogen` rotating with `everypixel_video`) to Hook & Peak beats
 * - Alternating middle scenes across HD B-Roll (`pexels_video`) and custom AI keyframes (`cloudflare_workers_ai` FLUX <-> `leonardo_ai`) + 60fps FFmpeg motion so consecutive scenes never look monotonous
 * - Automatically shifting to Budget Stretch Mode when scene counts are high or budgets are tight
 */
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
    pexels_video: 0,
    ffmpeg_motion: 0,
  };
  const imageProviderCounts: Record<SceneImageChoice, number> = {
    cloudflare_workers_ai: 0,
    leonardo_ai: 0,
    pexels_photo: 0,
    studio_vault: 0,
  };

  // Determine AI image candidate order (with Cloudflare FLUX as primary free/near-zero anchor)
  const pickImageProvider = (idx: number, usePaidLeonardoBudget: boolean): SceneImageChoice => {
    if (
      usePaidLeonardoBudget &&
      params.available.leonardo &&
      remainingVisualBudget >= PROVIDER_ESTIMATED_UNIT_COST_USD.leonardo_ai &&
      (idx % 3 === 1 || !params.available.cloudflareAi)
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
  } else {
    if (params.available.videogen) aiVideoCycle.push('videogen');
    if (params.available.everypixel) aiVideoCycle.push('everypixel_video');
  }

  // Decide how aggressively to stretch budget across scenes
  const estimatedAllAiCost =
    count *
    (aiVideoCycle[0] === 'videogen'
      ? PROVIDER_ESTIMATED_UNIT_COST_USD.videogen
      : PROVIDER_ESTIMATED_UNIT_COST_USD.everypixel_video);
  const budgetStretchActivated =
    routingMode === 'stock_and_ai_stretch' || estimatedAllAiCost > visualBudgetUsd;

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

    const allowAiVideoSlot =
      routingMode !== 'stock_and_ai_stretch' &&
      aiVideoCycle.length > 0 &&
      (routingMode === 'videogen_first' || routingMode === 'everypixel_first'
        ? role === 'hook' || role === 'climax' || idx % 2 === 0
        : role === 'hook' || role === 'climax' || (idx % 3 === 0 && !budgetStretchActivated));

    if (allowAiVideoSlot) {
      // Pick next affordable AI video provider avoiding consecutive duplicates when both exist
      const preferredAi = aiVideoCycle[aiRotationIdx % aiVideoCycle.length];
      const candidates: SceneVideoChoice[] =
        aiVideoCycle.length > 1 && preferredAi === lastVideoChoice
          ? [aiVideoCycle[(aiRotationIdx + 1) % aiVideoCycle.length], preferredAi]
          : [preferredAi, ...aiVideoCycle.filter((c) => c !== preferredAi)];

      let chosenAi: SceneVideoChoice | null = null;
      for (const cand of candidates) {
        const cost =
          cand === 'videogen'
            ? PROVIDER_ESTIMATED_UNIT_COST_USD.videogen
            : PROVIDER_ESTIMATED_UNIT_COST_USD.everypixel_video;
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
        // Out of paid AI video budget -> seamless stretch into free stock B-Roll + AI FLUX rotation
        videoChoice = stockCycle[stockRotationIdx % stockCycle.length];
        stockRotationIdx += 1;
        rationale = `Budget-stretch fallback to ${videoChoice} (paid AI video budget preserved for earlier beats)`;
      }
    } else if (idx % 4 === 2 && params.available.cloudflareAi) {
      // Dedicated stylized AI Ken Burns scene (no stock clutter, near-zero cost, visual contrast)
      videoChoice = 'ffmpeg_motion';
      rationale = 'Stylized AI keyframe + 60fps FFmpeg camera vector rhythm contrast';
    } else {
      videoChoice = stockCycle[stockRotationIdx % stockCycle.length];
      stockRotationIdx += 1;
      rationale = `Mixed HD B-Roll rotation via ${videoChoice} ($0.00 media cost)`;
    }

    const usePaidLeonardo =
      params.qualityTier !== 'fast_preview' &&
      (role === 'hook' || role === 'climax' || idx % 4 === 1);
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
      preferFastStock: idx >= 3 && videoChoice !== 'videogen' && videoChoice !== 'everypixel_video',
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

  return {
    routingMode,
    budgetCapUsd,
    reservedOverheadUsd,
    visualBudgetUsd,
    totalEstimatedVisualCostUsd,
    totalEstimatedProjectCostUsd,
    withinBudgetCap: totalEstimatedProjectCostUsd <= budgetCapUsd,
    budgetStretchActivated,
    providerCounts,
    imageProviderCounts,
    rotationSummary: `${activeLabels.join(' + ')} · Est. $${totalEstimatedProjectCostUsd.toFixed(
      2
    )} / $${budgetCapUsd.toFixed(2)} cap`,
    slots,
  };
}
