import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  WATERCOLOR_UNCLUTTERED_AI_STYLE,
  buildVideoGenWorkflowRequest,
  mapStudioQualityToVideoGen,
  normalizeVideoRoutingMode,
  planSmartMixedVideoScenes,
} from './smart-video-router';
import { getServerEnvConfig, sanitizeVideoGenBaseUrl } from './env-config';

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
    assert.equal(stretchPlan.providerCounts.leonardo_motion, 0);
  });

  it('supports leonardo_first, cloudflare_flux_first, pexels_first, and json2video_first routing modes', () => {
    assert.equal(normalizeVideoRoutingMode('leonardo'), 'leonardo_first');
    assert.equal(normalizeVideoRoutingMode('leonardo_first'), 'leonardo_first');
    assert.equal(normalizeVideoRoutingMode('cloudflare_flux_first'), 'cloudflare_flux_first');
    assert.equal(normalizeVideoRoutingMode('pexels_first'), 'pexels_first');
    assert.equal(normalizeVideoRoutingMode('json2video_first'), 'json2video_first');

    const leoPlan = planSmartMixedVideoScenes({
      sceneCount: 6,
      budgetCapUsd: 4.0,
      routingMode: 'leonardo_first',
      available: {
        videogen: true,
        everypixel: true,
        cloudflareAi: true,
        leonardo: true,
        pexels: true,
        json2video: true,
      },
    });
    assert.equal(leoPlan.slots[0].videoChoice, 'leonardo_motion');
    assert.equal(leoPlan.slots[0].enableLeonardoMotion, true);
    assert.ok(leoPlan.providerCounts.leonardo_motion >= 2);

    const fluxPlan = planSmartMixedVideoScenes({
      sceneCount: 6,
      budgetCapUsd: 2.0,
      routingMode: 'cloudflare_flux_first',
      available: {
        videogen: true,
        everypixel: true,
        cloudflareAi: true,
        leonardo: true,
        pexels: true,
      },
    });
    assert.equal(fluxPlan.slots[0].videoChoice, 'ffmpeg_motion');
    assert.equal(fluxPlan.slots[0].imageChoice, 'cloudflare_workers_ai');
    assert.equal(fluxPlan.providerCounts.videogen, 0);

    const pexelsPlan = planSmartMixedVideoScenes({
      sceneCount: 6,
      budgetCapUsd: 2.0,
      routingMode: 'pexels_first',
      available: {
        videogen: true,
        everypixel: true,
        cloudflareAi: true,
        leonardo: true,
        pexels: true,
      },
    });
    assert.equal(pexelsPlan.slots[0].videoChoice, 'pexels_video');
    assert.ok(pexelsPlan.providerCounts.pexels_video >= 4);

    const j2vPlan = planSmartMixedVideoScenes({
      sceneCount: 6,
      budgetCapUsd: 3.5,
      routingMode: 'json2video_first',
      available: {
        videogen: true,
        everypixel: true,
        cloudflareAi: true,
        leonardo: true,
        pexels: true,
        json2video: true,
      },
    });
    assert.equal(j2vPlan.preferCloudRender, true);
    assert.ok(j2vPlan.rotationSummary.includes('JSON2Video'));
  });

  it('detects secret key aliases EVERPIXEL_CLIENT_ID, EVERPIXEL_SECRET_ID, and VIDEO_API_KEY in getServerEnvConfig', () => {
    const keys = [
      'EVERYPIXEL_API_KEY',
      'EVERYPIXEL_CLIENT_ID',
      'EVERYPIXEL_CLIENT_SECRET',
      'EVERPIXEL_CLIENT_ID',
      'EVERPIXEL_SECRET_ID',
      'VIDEOGEN_API_KEY',
      'VIDEO_API_KEY',
      'STRIPE_PUBLISHABLE_KEY',
      'STRIPE_PUBLISHABLE_API_KEY',
    ] as const;
    const prev: Record<string, string | undefined> = {};
    for (const k of keys) prev[k] = process.env[k];
    try {
      for (const k of keys) delete process.env[k];
      process.env.EVERPIXEL_CLIENT_ID = 'alias_ep_id';
      process.env.EVERPIXEL_SECRET_ID = 'alias_ep_secret';
      process.env.VIDEO_API_KEY = 'alias_vg_key';
      process.env.STRIPE_PUBLISHABLE_API_KEY = 'pk_test_alias';

      const cfg = getServerEnvConfig();
      assert.equal(cfg.everypixel.configured, true);
      assert.equal(cfg.everypixel.clientId, 'alias_ep_id');
      assert.equal(cfg.everypixel.clientSecret, 'alias_ep_secret');
      assert.equal(cfg.videogen.configured, true);
      assert.equal(cfg.videogen.apiKey, 'alias_vg_key');
      assert.equal(cfg.stripe.publishableKey, 'pk_test_alias');
    } finally {
      for (const k of keys) {
        if (prev[k] === undefined) delete process.env[k];
        else process.env[k] = prev[k];
      }
    }
  });
});
