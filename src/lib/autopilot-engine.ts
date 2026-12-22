import type { VideoGenVisualPacing, VideoRoutingMode } from './smart-video-router.ts';
import { QUALITY_TRACK_CATALOG, type QualityTrackId } from './pricing-plans.ts';
import { calculateScenePlan } from './scene-planner.ts';
import { resolveCohesiveStoryVisualStyle } from './script-sanitizer-and-bible.ts';
import {
  type AudioBedPreset,
  type CaptionStylePreset,
  type SceneMotionMode,
  normalizeAudioBedPreset,
  normalizeCaptionStylePreset,
  normalizeSceneMotionMode,
} from './production-presets.ts';

export type AutopilotStageId =
  | 'brief_and_plan'
  | 'script_and_storyboard'
  | 'visuals_and_voice'
  | 'mp4_compile'
  | 'metadata_and_subtitles'
  | 'publish_package_ready';

export interface AutopilotStageDefinition {
  id: AutopilotStageId;
  order: number;
  title: string;
  description: string;
}

export const AUTOPILOT_STAGE_DEFINITIONS: readonly AutopilotStageDefinition[] = [
  {
    id: 'brief_and_plan',
    order: 1,
    title: 'Prompt Analysis & Production Plan',
    description:
      'Derives title, duration, aspect ratio, visual direction, narrator voice, and scene budget.',
  },
  {
    id: 'script_and_storyboard',
    order: 2,
    title: 'Script, Retention Beats & Storyboard',
    description:
      'Generates timed narration, open-loop retention hooks, character bible, and shot list.',
  },
  {
    id: 'visuals_and_voice',
    order: 3,
    title: 'Scene Visuals, Motion & Voiceover',
    description:
      'Synthesizes unique per-scene visuals/clips with smart provider rotation and 24kHz voice tracks.',
  },
  {
    id: 'mp4_compile',
    order: 4,
    title: 'H.264/AAC MP4 Master Compilation',
    description:
      'Compiles synchronized scenes, camera motion, and audio into a verified MP4 stored in cloud vault.',
  },
  {
    id: 'metadata_and_subtitles',
    order: 5,
    title: 'Viral Metadata & .SRT Subtitles',
    description:
      'Generates curiosity-gap titles, A/B hooks, platform descriptions, tags, and timed SRT captions.',
  },
  {
    id: 'publish_package_ready',
    order: 6,
    title: 'Publish-Ready Delivery',
    description:
      'Stages multi-platform distribution queue and finalizes downloadable master package.',
  },
] as const;

export interface AutopilotOverrides {
  title?: string;
  formatType?: 'short_form' | 'long_form' | 'auto';
  targetDurationSec?: number;
  aspectRatio?: '9:16' | '16:9' | '1:1' | 'auto';
  qualityTier?: QualityTrackId;
  visualStyle?: string;
  targetPlatform?: string;
  voiceName?: string;
  videoRoutingMode?: VideoRoutingMode;
  visualPacing?: VideoGenVisualPacing;
  budgetCapUsd?: number;
  convertImagesToVideos?: boolean;
  customAiStyle?: string;
  autoPublishConnected?: boolean;
  captionStyle?: CaptionStylePreset;
  audioBedPreset?: AudioBedPreset;
  sceneMotionMode?: SceneMotionMode;
}

export interface AutopilotProductionSpec {
  prompt: string;
  title: string;
  formatType: 'short_form' | 'long_form';
  targetDurationSec: number;
  aspectRatio: '9:16' | '16:9' | '1:1';
  qualityTier: QualityTrackId;
  visualStyle: string;
  targetPlatform: string;
  voiceName: string;
  videoRoutingMode: VideoRoutingMode;
  visualPacing: VideoGenVisualPacing;
  budgetCapUsd: number;
  convertImagesToVideos: boolean;
  customAiStyle?: string;
  sceneCount: number;
  estimatedCreditsRequired: number;
  estimatedApiCostUsd: number;
  autoPublishConnected: boolean;
  captionStyle: CaptionStylePreset;
  audioBedPreset: AudioBedPreset;
  sceneMotionMode: SceneMotionMode;
}

export interface PromptReadinessCheck {
  wordCount: number;
  hasClearSubject: boolean;
  hasVisualCues: boolean;
  hasAudienceOrGoal: boolean;
  hasPacingOrDurationCue: boolean;
  suggestions: string[];
}

const FILLER_PREFIX_REGEX =
  /^(?:please\s+)?(?:create|make|generate|build|produce|write)\s+(?:me\s+)?(?:a|an)?\s*(?:\d+[\s-]*(?:second|sec|s|minute|min|m)\s+)?(?:video|short|reel|tiktok|documentary|explainer|story)\s+(?:about|on|of|showing|explaining)?\s*/i;

const VISUAL_KEYWORDS = [
  'cinematic',
  'close-up',
  'aerial',
  'macro',
  'watercolor',
  'noir',
  'neon',
  'documentary',
  'architectural',
  'isometric',
  'lighting',
  'shot',
  'camera',
  'scene',
  'studio',
  'ocean',
  'city',
  'lab',
  'sunset',
  'animation',
  'illustration',
  'visual',
];

const GOAL_KEYWORDS = [
  'explain',
  'show',
  'teach',
  'breakdown',
  'how',
  'why',
  'secrets',
  'compare',
  'step',
  'guide',
  'founders',
  'beginners',
  'creators',
  'engineers',
  'audience',
  'viewer',
  'story',
  'discover',
];

/**
 * Deterministic prompt-to-title extractor that turns natural prompts into crisp editorial titles.
 */
export function deriveAutopilotTitle(prompt: string): string {
  const normalized = prompt.replace(/\s+/g, ' ').trim();
  if (!normalized) return 'Autonomous Studio Production';

  const stripped = normalized.replace(FILLER_PREFIX_REGEX, '').trim() || normalized;
  const firstSentence = stripped.split(/[.!?\n]/)[0]?.trim() || stripped;
  const cleaned = firstSentence.replace(/^["'“”]+|["'“”]+$/g, '').trim();

  if (cleaned.length <= 68) {
    return cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
  }

  const words = cleaned.split(/\s+/);
  let acc = '';
  for (const word of words) {
    const candidate = acc ? `${acc} ${word}` : word;
    if (candidate.length > 65) break;
    acc = candidate;
  }
  const finalTitle = acc || cleaned.slice(0, 65).trim();
  return finalTitle.charAt(0).toUpperCase() + finalTitle.slice(1);
}

/**
 * Converts any single user prompt (+ optional overrides) into a complete, validated production spec
 * so zero-intervention execution can run straight to MP4 + subtitles + publish assets.
 */
export function buildAutopilotProductionSpec(
  rawPrompt: string,
  overrides: AutopilotOverrides = {}
): AutopilotProductionSpec {
  const prompt = rawPrompt.replace(/\s+/g, ' ').trim();
  if (prompt.length < 8) {
    throw new Error('Please enter a prompt of at least 8 characters to start automated production.');
  }

  const lower = prompt.toLowerCase();

  // 1. Format & Duration inference
  let formatType: 'short_form' | 'long_form';
  if (overrides.formatType === 'long_form' || overrides.formatType === 'short_form') {
    formatType = overrides.formatType;
  } else if (
    /\b(long[\s-]?form|deep dive|documentary|5[\s-]?min|10[\s-]?min|15[\s-]?min|multi[\s-]?chapter)\b/i.test(
      lower
    )
  ) {
    formatType = 'long_form';
  } else {
    formatType = 'short_form';
  }

  let targetDurationSec = overrides.targetDurationSec ?? 0;
  if (!targetDurationSec) {
    const secMatch = lower.match(/\b(\d{2,3})[\s-]*(?:second|seconds|sec|secs|s)\b/);
    const explicitVideoMinMatch =
      lower.match(
        /\b(\d{1,2})[\s-]*(?:minute|minutes|min|mins)\b(?=[\s-]*(?:long[\s-]?form|multi[\s-]?chapter|vertical|landscape|video|short|reel|explainer|documentary|doc|breakdown|story|showcase|film|master|cut))/
      ) ||
      lower.match(
        /(?:\b(?:create|make|produce|generate|build|a|an)\s+)(\d{1,2})[\s-]*(?:minute|minutes|min|mins)\b/
      );

    if (secMatch && !explicitVideoMinMatch) {
      const secs = Number(secMatch[1]);
      if (secs >= 240) {
        formatType = 'long_form';
        targetDurationSec = Math.min(900, Math.max(300, secs));
      } else {
        formatType = 'short_form';
        targetDurationSec = Math.min(180, Math.max(60, secs));
      }
    } else if (explicitVideoMinMatch) {
      const mins = Number(explicitVideoMinMatch[1]);
      if (mins >= 5) {
        formatType = 'long_form';
        targetDurationSec = Math.min(900, Math.max(300, mins * 60));
      } else if (mins >= 1) {
        formatType = 'short_form';
        targetDurationSec = Math.min(180, Math.max(60, mins * 60));
      }
    }
  }

  if (!targetDurationSec) {
    targetDurationSec = formatType === 'long_form' ? 300 : 60;
  }

  // Enforce strict backend bounds matching /api/projects
  if (formatType === 'long_form') {
    targetDurationSec = Math.min(900, Math.max(300, Math.round(targetDurationSec)));
  } else {
    targetDurationSec = Math.min(180, Math.max(60, Math.round(targetDurationSec)));
  }

  // 2. Aspect Ratio & Platform inference
  let aspectRatio: '9:16' | '16:9' | '1:1';
  if (
    overrides.aspectRatio === '9:16' ||
    overrides.aspectRatio === '16:9' ||
    overrides.aspectRatio === '1:1'
  ) {
    aspectRatio = overrides.aspectRatio;
  } else if (/\b(9:16|vertical|shorts|tiktok|reel|reels|portrait)\b/i.test(lower)) {
    aspectRatio = '9:16';
  } else if (/\b(1:1|square|carousel|instagram feed)\b/i.test(lower)) {
    aspectRatio = '1:1';
  } else if (/\b(16:9|landscape|widescreen|youtube|cinema)\b/i.test(lower)) {
    aspectRatio = '16:9';
  } else {
    aspectRatio = formatType === 'long_form' ? '16:9' : '9:16';
  }

  const targetPlatform =
    overrides.targetPlatform?.trim() ||
    (lower.includes('tiktok')
      ? 'TikTok'
      : lower.includes('instagram') || lower.includes('reel')
      ? 'Instagram Reels'
      : aspectRatio === '9:16'
      ? 'YouTube Shorts'
      : 'YouTube');

  // 3. Visual style, Voice, & Pacing inference
  let visualStyle = overrides.visualStyle?.trim() || '';
  if (!visualStyle) {
    const styleLock = resolveCohesiveStoryVisualStyle({
      prompt,
      title: overrides.title,
    });
    if (styleLock.is_stylized_fiction) {
      visualStyle = styleLock.canonical_visual_style;
    } else if (/\b(noir|cyberpunk|neon|sci-fi|futuristic)\b/i.test(lower)) {
      visualStyle = 'Anamorphic Sci-Fi Noir';
    } else if (/\b(isometric|diagram|technical|saas)\b/i.test(lower)) {
      visualStyle = 'Clean Isometric Technical Render';
    } else if (/\b(architecture|architectural|museum|building|interior|editorial)\b/i.test(lower)) {
      visualStyle = 'Cinematic Architectural Realism';
    } else {
      visualStyle = 'Leica 35mm Editorial Documentary';
    }
  }

  const voiceName =
    overrides.voiceName?.trim() ||
    (formatType === 'long_form'
      ? 'Charon'
      : aspectRatio === '9:16'
      ? 'Puck'
      : 'Kore');

  const visualPacing: VideoGenVisualPacing =
    overrides.visualPacing ||
    (aspectRatio === '9:16' && targetDurationSec <= 90 ? 'FAST' : formatType === 'long_form' ? 'SLOW' : 'MEDIUM');

  const qualityTier: QualityTrackId =
    overrides.qualityTier === 'high_quality'
      ? 'high_quality'
      : overrides.qualityTier === 'standard'
      ? 'standard'
      : 'fast_preview';

  const videoRoutingMode: VideoRoutingMode = overrides.videoRoutingMode || 'smart_mix';

  const plan = calculateScenePlan({
    targetDurationSec,
    formatType,
    qualityTier,
  });

  const perSceneCredits = QUALITY_TRACK_CATALOG[qualityTier].creditsPerScene;
  const projectCredits = Math.max(
    perSceneCredits,
    Math.min(150, plan.sceneCount) * perSceneCredits
  );
  const renderCredits = 10;

  const budgetCapUsd =
    typeof overrides.budgetCapUsd === 'number' && overrides.budgetCapUsd >= 0.3
      ? Number(overrides.budgetCapUsd.toFixed(2))
      : Number(Math.max(1.5, plan.estimatedCostUsd * 2).toFixed(2));

  const title = overrides.title?.trim()
    ? overrides.title.trim().slice(0, 90)
    : deriveAutopilotTitle(prompt);

  return {
    prompt,
    title,
    formatType,
    targetDurationSec,
    aspectRatio,
    qualityTier,
    visualStyle,
    targetPlatform,
    voiceName,
    videoRoutingMode,
    visualPacing,
    budgetCapUsd,
    convertImagesToVideos: overrides.convertImagesToVideos ?? true,
    customAiStyle: overrides.customAiStyle?.trim() || undefined,
    sceneCount: plan.sceneCount,
    estimatedCreditsRequired: projectCredits + renderCredits,
    estimatedApiCostUsd: plan.estimatedCostUsd,
    autoPublishConnected: Boolean(overrides.autoPublishConnected),
    captionStyle: normalizeCaptionStylePreset(overrides.captionStyle),
    audioBedPreset: normalizeAudioBedPreset(overrides.audioBedPreset),
    sceneMotionMode: normalizeSceneMotionMode(overrides.sceneMotionMode),
  };
}

/**
 * Pure deterministic prompt diagnostics to power the Interactive Step-by-Step Guide
 * without inventing arbitrary "AI scores".
 */
export function analyzePromptReadiness(rawPrompt: string): PromptReadinessCheck {
  const prompt = rawPrompt.trim();
  const words = prompt ? prompt.split(/\s+/).filter(Boolean) : [];
  const lower = prompt.toLowerCase();

  const hasClearSubject = words.length >= 6;
  const hasVisualCues = VISUAL_KEYWORDS.some((kw) => lower.includes(kw));
  const hasAudienceOrGoal = GOAL_KEYWORDS.some((kw) => lower.includes(kw));
  const hasPacingOrDurationCue =
    /\b(\d{1,3}\s*(?:s|sec|secs|second|seconds|m|min|mins|minute|minutes)|short|reel|tiktok|documentary|9:16|16:9|1:1)\b/i.test(
      lower
    );

  const suggestions: string[] = [];
  if (!hasClearSubject) {
    suggestions.push('Add the core subject and tension or outcome (aim for 12–35 words).');
  }
  if (!hasVisualCues) {
    suggestions.push(
      'Include lighting, setting, or camera style cues (e.g., "macro shots", "editorial lighting", "watercolor").'
    );
  }
  if (!hasAudienceOrGoal) {
    suggestions.push('Clarify the viewer takeaway (e.g., "explain why...", "3-step breakdown").');
  }
  if (!hasPacingOrDurationCue) {
    suggestions.push('Optionally mention duration or format (e.g., "60s vertical reel" or "5-minute breakdown").');
  }

  return {
    wordCount: words.length,
    hasClearSubject,
    hasVisualCues,
    hasAudienceOrGoal,
    hasPacingOrDurationCue,
    suggestions,
  };
}

export interface GuideBlueprintTemplate {
  id: string;
  name: string;
  formatLabel: string;
  durationSec: number;
  aspectRatio: '9:16' | '16:9' | '1:1';
  visualStyle: string;
  prompt: string;
}

export const ADVANCED_GUIDE_BLUEPRINTS: readonly GuideBlueprintTemplate[] = [
  {
    id: 'hydration_watercolor_60s',
    name: 'Health Habit Micro-Essay',
    formatLabel: '60s Vertical Reel (9:16)',
    durationSec: 60,
    aspectRatio: '9:16',
    visualStyle: 'Leica 35mm Editorial Documentary',
    prompt:
      'Create a 60-second vertical explainer showing why morning hydration sharpens focus within 20 minutes, pairing calm cellular analogies with high-contrast studio macro imagery and clear takeaway captions.',
  },
  {
    id: 'engineering_breakdown_60s',
    name: 'Tech & Engineering Breakdown',
    formatLabel: '60s Landscape Master (16:9)',
    durationSec: 60,
    aspectRatio: '16:9',
    visualStyle: 'Clean Isometric Technical Render',
    prompt:
      'Explain how solid-state batteries eliminate dendrite thermal runaway in electric vehicles, moving from an attention-grabbing failure hook to three crisp engineering breakthroughs in 60 seconds.',
  },
  {
    id: 'founder_case_study_120s',
    name: 'Architecture & Design Story',
    formatLabel: '2-Min Vertical Showcase (9:16)',
    durationSec: 120,
    aspectRatio: '9:16',
    visualStyle: 'Cinematic Architectural Realism',
    prompt:
      'A 120-second architectural breakdown of how timber skyscrapers sequester carbon while resisting seismic loads, contrasting forest timber harvesting with precision structural joints.',
  },
  {
    id: 'deep_dive_doc_300s',
    name: 'Multi-Chapter Documentary',
    formatLabel: '5-Min Long-Form (16:9)',
    durationSec: 300,
    aspectRatio: '16:9',
    visualStyle: 'Anamorphic Sci-Fi Noir',
    prompt:
      'Produce a 5-minute multi-chapter documentary exploring autonomous deep-ocean sensor networks mapping hydrothermal vents, covering engineering pressure hulls, acoustic telemetry, and biological discoveries.',
  },
];
