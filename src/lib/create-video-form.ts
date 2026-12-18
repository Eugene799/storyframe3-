import type { VideoGenVisualPacing, VideoRoutingMode } from './smart-video-router.ts';

export const CREATE_VIDEO_BUDGET = {
  min: 0.3,
  max: 100,
  step: 0.1,
  defaultValue: 3.0,
} as const;

export interface CreateVideoFormDefaults {
  formatType: 'short_form' | 'long_form';
  generationMode: 'text_to_video' | 'script_to_video' | 'image_to_video';
  targetDurationSec: number;
  aspectRatio: '9:16' | '1:1' | '16:9';
  visualStyle: string;
  qualityTier: 'fast_preview' | 'standard' | 'high_quality';
  targetPlatform: string;
  voiceName: string;
  generateLiveAssets: boolean;
  videoRoutingMode: VideoRoutingMode;
  budgetCapUsd: number;
  visualPacing: VideoGenVisualPacing;
  convertImagesToVideos: boolean;
}

export const CREATE_VIDEO_FORM_DEFAULTS: CreateVideoFormDefaults = {
  formatType: 'short_form',
  generationMode: 'text_to_video',
  targetDurationSec: 60,
  aspectRatio: '9:16',
  visualStyle: 'Leica 35mm Editorial Documentary',
  qualityTier: 'fast_preview',
  targetPlatform: 'YouTube Shorts',
  voiceName: 'Kore',
  generateLiveAssets: true,
  videoRoutingMode: 'smart_mix',
  budgetCapUsd: CREATE_VIDEO_BUDGET.defaultValue,
  visualPacing: 'MEDIUM',
  convertImagesToVideos: true,
};

export function isValidCreateVideoBudget(value: number): boolean {
  if (!Number.isFinite(value)) return false;
  if (value < CREATE_VIDEO_BUDGET.min || value > CREATE_VIDEO_BUDGET.max) return false;
  const stepCount = (value - CREATE_VIDEO_BUDGET.min) / CREATE_VIDEO_BUDGET.step;
  return Math.abs(stepCount - Math.round(stepCount)) < 1e-9;
}
