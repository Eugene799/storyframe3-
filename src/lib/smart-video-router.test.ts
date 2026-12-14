import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  WATERCOLOR_UNCLUTTERED_AI_STYLE,
  buildVideoGenWorkflowRequest,
  mapStudioQualityToVideoGen,
  normalizeVideoRoutingMode,
  planSmartMixedVideoScenes,
} from './smart-video-router';
import { sanitizeVideoGenBaseUrl } from './env-config';

describe('sanitizeVideoGenBaseUrl', () => {
  it('defaults to https://api.videogen.io for empty or unsafe URLs', () => {
    assert.equal(sanitizeVideoGenBaseUrl(undefined), 'https://api.videogen.io');
    assert.equal(sanitizeVideoGenBaseUrl(''), 'https://api.videogen.io');
    assert.equal(sanitizeVideoGenBaseUrl('http://api.videogen.io'), 'https://api.videogen.io');
    assert.equal(sanitizeVideoGenBaseUrl('https://evil.example.com'), 'https://api.videogen.io');
    assert.equal(sanitizeVideoGenBaseUrl('https://169.254.169.254'), 'https://api.videogen.io');
    assert.equal(sanitizeVideoGenBaseUrl('not-a-url'), 'https://api.videogen.io');
  });

  it('accepts HTTPS videogen.io origins and strips trailing slashes', () => {
    assert.equal(sanitizeVideoGenBaseUrl('https://api.videogen.io/'), 'https://api.videogen.io');
    assert.equal(sanitizeVideoGenBaseUrl('https://staging.videogen.io/v1'), 'https://staging.videogen.io');
  });
});

describe('buildVideoGenWorkflowRequest', () => {
  it('matches the CLI script-to-video contract with watercolor AI_IMAGE style, captions, and image-to-video conversion', () => {
    const payload = buildVideoGenWorkflowRequest({
      script: 'Staying hydrated keeps your body and mind running at their best.',
      aiStyle: WATERCOLOR_UNCLUTTERED_AI_STYLE,
      visualPacing: 'MEDIUM',
      explicitQuality: 'HIGH',
      aspectRatio: '16:9',
      autoExport: true,
      enableCaptions: true,
      convertImagesToVideos: true,
    });

    assert.equal(payload.script, 'Staying hydrated keeps your body and mind running at their best.');
    assert.deepEqual(payload.visualStyle, {
      type: 'AI_IMAGE',
      aiStyle: WATERCOLOR_UNCLUTTERED_AI_STYLE,
    });
    assert.equal(payload.visualPacing, 'MEDIUM');
    assert.equal(payload.quality, 'HIGH');
    assert.deepEqual(payload.aspectRatio, { width: 16, height: 9 });
    assert.equal(payload.autoExport, true);
    assert.equal(payload.videoEdits.some((e) => e.type === 'ENABLE_CAPTIONS'), true);
    assert.equal(payload.videoEdits.some((e) => e.type === 'CONVERT_IMAGES_TO_VIDEOS'), true);
  });

  it('omits aiStyle when STOCK is requested and respects toggled videoEdits', () => {
    const payload = buildVideoGenWorkflowRequest({
      script: 'Clean minimal stock cut.',
      visualStyleType: 'STOCK',
      visualPacing: 'FAST',
      qualityTier: 'high_quality',
      aspectRatio: '9:16',
      enableCaptions: false,
      convertImagesToVideos: false,
    });

    assert.deepEqual(payload.visualStyle, { type: 'STOCK' });
    assert.equal(payload.visualPacing, 'FAST');
    assert.equal(payload.quality, 'MAX');
    assert.deepEqual(payload.aspectRatio, { width: 9, height: 16 });
    assert.equal(payload.videoEdits.length, 0);
  });
});

describe('Smart Workflow Provider Rotation & Budget Allocation', () => {
  it('normalizes legacy and explicit routing modes cleanly', () => {
    assert.equal(normalizeVideoRoutingMode(undefined), 'smart_mix');
    assert.equal(normalizeVideoRoutingMode('auto'), 'smart_mix');
    assert.equal(normalizeVideoRoutingMode('videogen'), 'videogen_first');
    assert.equal(normalizeVideoRoutingMode('everypixel'), 'everypixel_first');
    assert.equal(normalizeVideoRoutingMode('pexels'), 'stock_and_ai_stretch');
    assert.equal(mapStudioQualityToVideoGen('high_quality'), 'MAX');
    assert.equal(mapStudioQualityToVideoGen('standard'), 'HIGH');
  });

  it('rotates across VideoGen, Everypixel, Pexels, FFmpeg motion, Cloudflare FLUX, and Leonardo across a multi-scene production', () => {
    const plan = planSmartMixedVideoScenes({
      sceneCount: 10,
      budgetCapUsd: 3.5,
      qualityTier: 'standard',
      routingMode: 'smart_mix',
      available: {
        videogen: true,
        everypixel: true,
        cloudflareAi: true,
        leonardo: true,
        pexels: true,
      },
    });

    assert.equal(plan.slots.length, 10);
    assert.equal(plan.withinBudgetCap, true);
    assert.ok(plan.totalEstimatedProjectCostUsd <= 3.5);
    assert.ok(plan.providerCounts.videogen >= 1, 'Expected VideoGen on a hero beat');
    assert.ok(plan.providerCounts.everypixel_video >= 1, 'Expected Everypixel rotation');
    assert.ok(plan.providerCounts.pexels_video >= 1, 'Expected Pexels HD B-Roll');
    assert.ok(plan.providerCounts.ffmpeg_motion >= 1, 'Expected FFmpeg kinetic contrast');
    assert.ok(plan.imageProviderCounts.cloudflare_workers_ai >= 1, 'Expected Cloudflare FLUX keyframes');
    assert.ok(plan.imageProviderCounts.leonardo_ai >= 1, 'Expected Leonardo hero keyframes');

    // Hook beat (scene 0) should receive paid AI video motion
    assert.equal(
      plan.slots[0].videoChoice === 'videogen' || plan.slots[0].videoChoice === 'everypixel_video',
      true
    );
  });

  it('activates budget stretch on tight budget caps and preserves total cost within cap', () => {
    const plan = planSmartMixedVideoScenes({
      sceneCount: 12,
      budgetCapUsd: 0.75,
      qualityTier: 'standard',
      routingMode: 'smart_mix',
      available: {
        videogen: true,
        everypixel: true,
        cloudflareAi: true,
        leonardo: true,
        pexels: true,
      },
    });

    assert.equal(plan.budgetStretchActivated, true);
    assert.equal(plan.withinBudgetCap, true);
    assert.ok(plan.totalEstimatedProjectCostUsd <= 0.75);
    // Low/zero-cost providers should carry the bulk of scenes while keeping hero beats rich
    const freeMotionCount =
      plan.providerCounts.pexels_video +
      plan.providerCounts.ffmpeg_motion;
    assert.ok(freeMotionCount >= 8, 'Expected budget stretch to allocate most scenes to zero-cost stock/motion');
  });

  it('routes all paid AI video beats through videogen_first or everypixel_first when preferred', () => {
    const vgPlan = planSmartMixedVideoScenes({
      sceneCount: 6,
      budgetCapUsd: 5.0,
      routingMode: 'videogen_first',
      available: {
        videogen: true,
        everypixel: true,
        cloudflareAi: true,
        leonardo: false,
        pexels: true,
      },
    });
    assert.equal(vgPlan.slots[0].videoChoice, 'videogen');

    const epPlan = planSmartMixedVideoScenes({
      sceneCount: 6,
      budgetCapUsd: 5.0,
      routingMode: 'everypixel_first',
      available: {
        videogen: true,
        everypixel: true,
        cloudflareAi: true,
        leonardo: false,
        pexels: true,
      },
    });
    assert.equal(epPlan.slots[0].videoChoice, 'everypixel_video');

    const stretchPlan = planSmartMixedVideoScenes({
      sceneCount: 8,
      budgetCapUsd: 2.0,
      routingMode: 'stock_and_ai_stretch',
      available: {
        videogen: true,
        everypixel: true,
        cloudflareAi: true,
        leonardo: true,
        pexels: true,
      },
    });
    assert.equal(stretchPlan.budgetStretchActivated, true);
    assert.equal(stretchPlan.providerCounts.videogen, 0);
    assert.equal(stretchPlan.providerCounts.everypixel_video, 0);
  });
});
