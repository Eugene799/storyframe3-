import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PIPELINE_AGENT_SPECS,
  PIPELINE_STAGE_COUNT,
  PIPELINE_STAGE_ORDER,
  clampProgress,
  computeProjectProgress,
  computeSceneStageProgress,
  computeStageCostEstimates,
  costForProvider,
  normalizeStageCheckpoint,
  roundUsd,
  normalizeProductionRunInput,
} from './production-pipeline.ts';
import type { SmartMixedVideoPlan } from './smart-video-router.ts';
import { evaluateQualityGate, qualityGateErrorMessage } from './production-quality-gate.ts';

test('pipeline defines 12 ordered stages and 12 unique agent specs', () => {
  assert.equal(PIPELINE_STAGE_COUNT, 12);
  assert.equal(PIPELINE_STAGE_ORDER[0], 'creative_brief');
  assert.equal(PIPELINE_STAGE_ORDER[11], 'export');
  const agentNumbers = Object.values(PIPELINE_AGENT_SPECS)
    .flat()
    .map((spec) => spec.agentNumber)
    .sort((a, b) => a - b);
  assert.deepEqual(agentNumbers, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
});

test('production pipeline normalizes invalid runtime enum and asset settings', () => {
  const normalized = normalizeProductionRunInput({
    userUid: '  user-1  ',
    title: '  Test Project  ',
    prompt: '  Create a grounded documentary.  ',
    formatType: 'short_form',
    generationMode: 'unexpected_mode' as 'text_to_video',
    targetDurationSec: 600,
    aspectRatio: '4:5' as '16:9',
    visualStyle: '',
    qualityTier: 'unexpected_tier' as 'standard',
    targetPlatform: '',
    generateLiveAssets: false,
    sceneMotionMode: 'invalid_mode' as 'full_ai_video',
  });

  assert.equal(normalized.userUid, 'user-1');
  assert.equal(normalized.title, 'Test Project');
  assert.equal(normalized.prompt, 'Create a grounded documentary.');
  assert.equal(normalized.generationMode, 'text_to_video');
  assert.equal(normalized.targetDurationSec, 180);
  assert.equal(normalized.aspectRatio, '16:9');
  assert.equal(normalized.qualityTier, 'fast_preview');
  assert.equal(normalized.generateLiveAssets, false);
  assert.equal(normalized.targetPlatform, 'YouTube Shorts');
  assert.equal(normalized.sceneMotionMode, 'hybrid_hero');
});

test('normalizeStageCheckpoint restores durable lease, cost, duration, and scene checkpoints', () => {
  const checkpoint = normalizeStageCheckpoint(
    {
      stage: 'asset_generation',
      attempt: 2,
      accumulatedDurationMs: 4200,
      costUsd: 0.026,
      progress: 50,
      lease: {
        workerId: 'worker-a',
        attempt: 2,
        startedAt: '2026-12-15T10:00:00.000Z',
        expiresAt: '2026-12-15T10:03:00.000Z',
      },
      scenes: {
        '1': { sceneNumber: 1, status: 'completed', costUsd: 0.002 },
        '2': { sceneNumber: 2, status: 'planned' },
      },
      stageCompletedAt: null,
      error: null,
    },
    'asset_generation'
  );

  assert.equal(checkpoint.stage, 'asset_generation');
  assert.equal(checkpoint.attempt, 2);
  assert.equal(checkpoint.accumulatedDurationMs, 4200);
  assert.equal(checkpoint.costUsd, 0.026);
  assert.equal(checkpoint.lease?.workerId, 'worker-a');
  assert.equal(checkpoint.scenes['1'].status, 'completed');
  assert.equal(checkpoint.scenes['2'].status, 'planned');
});

test('scene stage progress uses the real count of completed scene checkpoints', () => {
  const checkpoint = normalizeStageCheckpoint(
    {
      scenes: {
        '1': { sceneNumber: 1, status: 'completed' },
        '2': { sceneNumber: 2, status: 'completed' },
        '3': { sceneNumber: 3, status: 'planned' },
        '4': { sceneNumber: 4, status: 'planned' },
      },
    },
    'asset_generation'
  );
  assert.equal(computeSceneStageProgress(checkpoint, 4), 50);
  assert.equal(computeSceneStageProgress(checkpoint, 0), 0);
});

test('project progress combines completed stages with current stage progress', () => {
  assert.equal(computeProjectProgress('creative_brief', 0), 0);
  assert.equal(computeProjectProgress('creative_brief', 100), 8);
  assert.equal(computeProjectProgress('clip_generation', 50), 54);
  assert.equal(computeProjectProgress('export', 100), 100);
  assert.equal(clampProgress(-10), 0);
  assert.equal(clampProgress(160), 100);
});

test('cost accounting sums compound provider strings and ignores zero-cost fallbacks', () => {
  assert.equal(costForProvider('cloudflare_workers_ai'), 0.002);
  assert.equal(costForProvider('videogen_queued + pexels_video'), 0.14);
  assert.equal(costForProvider('everypixel_queued + ffmpeg_motion_compiler'), 0.09);
  assert.equal(costForProvider('storyframe_dsp_fallback'), 0);
  assert.equal(costForProvider('unknown_provider'), 0);
  assert.equal(roundUsd(0.1 + 0.2), 0.3);
});

test('stage cost estimates follow the smart mixed video plan', () => {
  const fakeSmartMix = {
    slots: [
      { imageChoice: 'cloudflare_workers_ai', videoChoice: 'videogen' },
      { imageChoice: 'pexels_photo', videoChoice: 'pexels_video' },
      { imageChoice: 'leonardo_ai', videoChoice: 'ffmpeg_motion' },
    ],
  } as unknown as Pick<SmartMixedVideoPlan, 'slots'>;

  const estimates = computeStageCostEstimates({
    sceneCount: 3,
    smartMixPlan: fakeSmartMix,
    textProviderConfigured: true,
    voiceProviderConfigured: true,
  });

  assert.equal(estimates.creative_brief, 0.002);
  assert.equal(estimates.asset_generation, 0.027);
  assert.equal(estimates.clip_generation, 0.14);
  assert.equal(estimates.voiceover_generation, 0.036);
  assert.equal(estimates.export, 0);

  const fallbackEstimates = computeStageCostEstimates({
    sceneCount: 3,
    smartMixPlan: fakeSmartMix,
    textProviderConfigured: true,
    voiceProviderConfigured: true,
    liveAssetsEnabled: false,
  });
  assert.equal(Object.values(fallbackEstimates).reduce((sum, value) => sum + value, 0), 0);
});

function cleanGateScene(overrides: Record<string, unknown> = {}) {
  return {
    sceneNumber: 1,
    status: 'completed',
    imageUrl: '/assets/images/scene.jpg',
    videoClipUrl: null,
    audioClipUrl: 'data:audio/wav;base64,AAAA',
    captionCuesJson: [{ index: 1, text: 'Hello world', startSec: 0, endSec: 2 }],
    durationSec: 6,
    errorMessage: null,
    ...overrides,
  };
}

test('quality gate passes clean scenes and accepts fallback audio when live assets are off', () => {
  const live = evaluateQualityGate({ scenes: [cleanGateScene()], liveAssets: true });
  assert.equal(live.passed, true);
  assert.equal(live.score, 100);

  const fallback = evaluateQualityGate({
    scenes: [cleanGateScene({ audioClipUrl: null })],
    liveAssets: false,
  });
  assert.equal(fallback.passed, true);
});

test('quality gate blocks missing visuals, bad audio, caption problems, and failed scenes', () => {
  const report = evaluateQualityGate({
    scenes: [
      cleanGateScene({ sceneNumber: 1, imageUrl: '' }),
      cleanGateScene({ sceneNumber: 2, audioClipUrl: 'not-a-media-url' }),
      cleanGateScene({
        sceneNumber: 3,
        captionCuesJson: [{ text: '', startSec: 3, endSec: 1 }],
      }),
      cleanGateScene({ sceneNumber: 4, status: 'failed', errorMessage: 'render failed' }),
      cleanGateScene({ sceneNumber: 5, durationSec: 0 }),
    ],
    liveAssets: true,
  });

  assert.equal(report.passed, false);
  const codes = report.issues.map((issue) => issue.code);
  assert.ok(codes.includes('missing_visual'));
  assert.ok(codes.includes('bad_audio'));
  assert.ok(codes.includes('caption_problem'));
  assert.ok(codes.includes('scene_failed'));
  assert.ok(codes.includes('invalid_duration'));
  assert.match(qualityGateErrorMessage(report), /Quality gate failed/);
});

test('quality gate blocks an empty production', () => {
  const report = evaluateQualityGate({ scenes: [], liveAssets: true });
  assert.equal(report.passed, false);
  assert.equal(report.issues[0].code, 'no_scenes');
});

test('quality gate reports saved visual and voice counts across all scenes', () => {
  const report = evaluateQualityGate({
    scenes: [
      cleanGateScene(),
      cleanGateScene({ sceneNumber: 2, imageUrl: '  ', videoClipUrl: '/clip.mp4', audioClipUrl: null }),
      cleanGateScene({ sceneNumber: 3, imageUrl: null, audioClipUrl: ' ' }),
    ],
  });
  assert.equal(report.sceneCount, 3);
  assert.equal(report.visualSceneCount, 2);
  assert.equal(report.voiceSceneCount, 1);
});
