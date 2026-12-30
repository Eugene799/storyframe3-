import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  classifyPromptGenreAndMediaStrategy,
  extractCanonicalStoryBible,
  buildSingleShotVisualPrompt,
} from './script-sanitizer-and-bible.ts';
import { planSmartMixedVideoScenes } from './smart-video-router.ts';
import { runOrchestrationReasoning } from './provider-registry.ts';
import { buildCameraMotionFilter } from './media-compiler.ts';

const HARDCODED_LEAK_REGEX =
  /\b(mara|ochre-yellow spacesuit|the developer smiles|white fluffy rabbit|yellow raincoat|red convertible)\b/i;

describe('Universal 3-Stage Media Pipeline (3 Unrelated Genres + Engine Lock + 1.12x Motion)', () => {
  it('1. Genre A (Stylized Animation): origami crane & lantern festival — zero hardcoded leaks, ai_only lock, pure environment shots', async () => {
    const prompt =
      'A 60-second watercolor animated fable about a folded indigo paper crane flying through a misty riverside lantern festival to return a brass bell to an old wooden footbridge.';

    const stage1 = classifyPromptGenreAndMediaStrategy({ prompt });
    assert.equal(stage1.mode, 'stylized_animation');
    assert.equal(stage1.media_strategy, 'ai_only');

    const orchestrated = await runOrchestrationReasoning({
      title: 'The Indigo Crane and the Brass Bell',
      prompt,
      formatType: 'short_form',
      targetDurationSec: 60,
      aspectRatio: '9:16',
      visualStyle: 'watercolor animation',
      targetPlatform: 'YouTube Shorts',
      sceneCountToGenerate: 9,
      skipLiveApis: true,
    });

    const { story_bible, scenes } = orchestrated.payload;
    assert.equal(story_bible.mode, 'stylized_animation');
    assert.equal(story_bible.media_strategy, 'ai_only');
    assert.ok(Array.isArray(story_bible.entities));
    for (const entity of story_bible.entities) {
      assert.ok(
        entity.visual_lock.split(/\s+/).filter(Boolean).length <= 12,
        `Entity "${entity.name}" visual_lock exceeded 12 words: "${entity.visual_lock}"`
      );
      assert.equal(HARDCODED_LEAK_REGEX.test(entity.visual_lock), false);
    }

    // Check shot diversity, pure establishing/detail_insert shots with entities_in_shot: [], and zero hardcoded leaks
    let pureEnvShots = 0;
    let consecutiveSameShot = 1;
    for (let i = 0; i < scenes.length; i++) {
      const sc = scenes[i];
      assert.equal(
        HARDCODED_LEAK_REGEX.test(`${sc.narration} ${sc.visual_prompt}`),
        false,
        `Hardcoded prompt leak in scene ${sc.sceneNumber}: "${sc.narration}" | "${sc.visual_prompt}"`
      );
      assert.equal(
        sc.visual_prompt.toLowerCase().includes('standing firmly on ground'),
        false,
        `Stiff boilerplate leaked into scene ${sc.sceneNumber}`
      );
      assert.ok(
        sc.visual_prompt.split(/\s+/).filter(Boolean).length <= 85,
        `Scene ${sc.sceneNumber} exceeded 85 words`
      );
      if (
        (sc.shot_type === 'establishing' || sc.shot_type === 'detail_insert') &&
        Array.isArray(sc.entities_in_shot) &&
        sc.entities_in_shot.length === 0
      ) {
        pureEnvShots += 1;
      }
      if (i > 0 && scenes[i].shot_type === scenes[i - 1].shot_type) {
        consecutiveSameShot += 1;
        assert.ok(
          consecutiveSameShot <= 2,
          `Exceeded 2 consecutive identical shot_type (${sc.shot_type}) at scene ${sc.sceneNumber}`
        );
      } else {
        consecutiveSameShot = 1;
      }
    }
    assert.ok(
      pureEnvShots >= 3,
      `Expected >=30% pure establishing/detail_insert shots with entities_in_shot=[], got ${pureEnvShots}`
    );

    // Animation uses one AI still-image provider and FFmpeg-only motion on those keyframes.
    const mixPlan = planSmartMixedVideoScenes({
      sceneCount: scenes.length,
      mediaStrategy: story_bible.media_strategy,
      routingMode: 'smart_mix',
      available: {
        cloudflareAi: true,
        leonardo: true,
        pexels: true,
        videogen: true,
        everypixel: true,
      },
    });
    assert.equal(mixPlan.providerCounts.ffmpeg_motion, scenes.length);
    assert.equal(mixPlan.imageProviderCounts.cloudflare_workers_ai, scenes.length);
    assert.equal(Object.hasOwn(mixPlan.imageProviderCounts, 'pexels_photo'), false);
    assert.equal(mixPlan.lockedVideoEngine, 'ffmpeg_motion');
    assert.equal(mixPlan.failoverVideoEngines.length, 0);
    assert.equal(mixPlan.failoverImageEngines.length, 0);
    assert.equal(new Set(mixPlan.slots.map((s) => s.imageChoice)).size, 1);
    assert.equal(new Set(mixPlan.slots.map((s) => s.videoChoice)).size, 1);
  });

  it('2. Genre B (Documentary Explainer): Roman marine concrete — stock video plus AI stills, zero fiction/hero injection, zero hardcoded defaults', async () => {
    const prompt =
      'A 60-second documentary explainer on how ancient Roman marine concrete heals its own cracks when seawater reacts with volcanic ash and lime clasts inside harbor breakwaters.';

    const stage1 = classifyPromptGenreAndMediaStrategy({ prompt });
    assert.equal(stage1.mode, 'documentary_explainer');
    assert.equal(stage1.media_strategy, 'stock_plus_ai');

    const orchestrated = await runOrchestrationReasoning({
      title: 'Why Roman Harbor Concrete Lasts 2000 Years',
      prompt,
      formatType: 'short_form',
      targetDurationSec: 60,
      aspectRatio: '16:9',
      visualStyle: 'cinematic documentary',
      targetPlatform: 'YouTube',
      sceneCountToGenerate: 8,
      skipLiveApis: true,
    });

    const { story_bible, global_style, scenes } = orchestrated.payload;
    assert.equal(story_bible.mode, 'documentary_explainer');
    assert.equal(story_bible.media_strategy, 'stock_plus_ai');
    assert.equal(story_bible.protagonist, '');
    assert.equal(story_bible.protagonistName, null);
    assert.equal(story_bible.is_narrative_fiction, false);

    for (const sc of scenes) {
      assert.equal(
        HARDCODED_LEAK_REGEX.test(`${sc.narration} ${sc.visual_prompt}`),
        false,
        `Hardcoded leak in documentary scene ${sc.sceneNumber}: "${sc.narration}" | "${sc.visual_prompt}"`
      );
      assert.ok(sc.visual_prompt.split(/\s+/).filter(Boolean).length <= 85);
    }

    // Pure detail_insert with entitiesInShot=[] must NEVER inject any protagonist/entity lock
    const pureDetail = buildSingleShotVisualPrompt({
      shotType: 'detail_insert',
      entitiesInShot: [],
      action: 'seawater seeping into microscopic volcanic ash pores inside weathered harbor stone',
      storyBible: story_bible,
      globalStyle: global_style,
    });
    assert.equal(HARDCODED_LEAK_REGEX.test(pureDetail), false);
    assert.equal(pureDetail.toLowerCase().includes('standing firmly on ground'), false);
    assert.ok(pureDetail.toLowerCase().includes('volcanic ash'));
  });


  it('2b. Essay/devotional prompts use stock video plus AI stills and never invent a protagonist', async () => {
    const prompt = 'A 60-second devotional essay about practicing gratitude during ordinary family life, with real-world nature, home, and community footage.';
    const classification = classifyPromptGenreAndMediaStrategy({ prompt });
    assert.equal(classification.mode, 'cinematic_essay');
    assert.equal(classification.media_strategy, 'stock_plus_ai');
    const animationHistory = classifyPromptGenreAndMediaStrategy({ prompt: 'A documentary explainer about the history of cartoons and animation studios.' });
    assert.equal(animationHistory.mode, 'documentary_explainer');
    assert.equal(animationHistory.media_strategy, 'stock_plus_ai');
    const result = await runOrchestrationReasoning({
      title: 'A Quiet Practice of Gratitude',
      prompt,
      formatType: 'short_form',
      targetDurationSec: 60,
      aspectRatio: '9:16',
      visualStyle: 'cinematic documentary',
      targetPlatform: 'YouTube Shorts',
      sceneCountToGenerate: 10,
      skipLiveApis: true,
    });
    assert.equal(result.payload.story_bible.protagonist, '');
    assert.equal(result.payload.story_bible.protagonistName, null);
    assert.equal(result.payload.storyboard.characterBible.length, 0);
    assert.equal(result.payload.story_bible.media_strategy, 'stock_plus_ai');
    for (const scene of result.payload.scenes) {
      assert.equal(/\b[A-Z][a-z]{2,14}(?:'s)?\s+(?:steps?|walks?|moves?|turns?|looks?|stands?|enters?|leads?|travels?|explores?|speaks?|says?|smiles?|reaches?|follows?|discovers?|pauses?)\b/.test(scene.narration), false, `Invented character action in non-fiction narration: ${scene.narration}`);
    }
    const routing = planSmartMixedVideoScenes({
      sceneCount: 10,
      mediaStrategy: result.payload.story_bible.media_strategy,
      available: { cloudflareAi: true, leonardo: true, pexels: true, videogen: true, everypixel: true },
    });
    assert.equal(routing.lockedImageEngine, 'cloudflare_workers_ai');
    assert.equal(routing.failoverImageEngines.length, 0);
    assert.equal(routing.imageProviderCounts.cloudflare_workers_ai, 10);
    assert.equal(Object.hasOwn(routing.imageProviderCounts, 'pexels_photo'), false);
  });

  it('2c. Narrative fiction stays AI-only with one locked image provider and named lead', async () => {
    const prompt = 'A 60-second science-fiction short story about a stranded pilot discovering a signal beneath the ice on Europa.';
    const classification = classifyPromptGenreAndMediaStrategy({ prompt });
    assert.equal(classification.mode, 'narrative_fiction');
    assert.equal(classification.media_strategy, 'ai_only');
    const result = await runOrchestrationReasoning({
      title: 'Signal Beneath Europa',
      prompt,
      formatType: 'short_form',
      targetDurationSec: 60,
      aspectRatio: '9:16',
      visualStyle: 'cinematic science-fiction film',
      targetPlatform: 'YouTube Shorts',
      sceneCountToGenerate: 10,
      skipLiveApis: true,
    });
    assert.equal(result.payload.story_bible.media_strategy, 'ai_only');
    assert.ok(result.payload.story_bible.protagonistName);
    const routing = planSmartMixedVideoScenes({
      sceneCount: 10,
      mediaStrategy: 'ai_only',
      available: { cloudflareAi: true, leonardo: true, pexels: true, videogen: true, everypixel: true },
    });
    assert.equal(routing.lockedImageEngine, 'cloudflare_workers_ai');
    assert.equal(routing.failoverImageEngines.length, 0);
    assert.equal(routing.imageProviderCounts.cloudflare_workers_ai, 10);
    assert.equal(Object.hasOwn(routing.imageProviderCounts, 'pexels_photo'), false);
    assert.equal(routing.lockedVideoEngine, 'ffmpeg_motion');
    assert.equal(routing.failoverVideoEngines.length, 0);
  });

  it('keeps an explicit saved media strategy authoritative over a conflicting prompt classification', () => {
    const stockLocked = planSmartMixedVideoScenes({
      sceneCount: 6,
      prompt: 'A fictional science-fiction story about a stranded pilot.',
      mediaStrategy: 'stock_only',
      available: { cloudflareAi: true, leonardo: true, pexels: true, videogen: true, everypixel: true },
    });
    assert.equal(stockLocked.lockedImageEngine, 'studio_vault');
    assert.equal(stockLocked.imageProviderCounts.cloudflare_workers_ai, 0);
    assert.equal(Object.hasOwn(stockLocked.imageProviderCounts, 'pexels_photo'), false);
  });

  it('3. Ken Burns camera motion filter produces visibly smooth 1.00->1.12 zoom-in, 1.12->1.00 pull-out, and 1.12 pan/tilt', () => {
    const base = {
      width: 720,
      height: 1280,
      fps: 30,
      durationSec: 5,
      colorGradeFilter: 'eq=contrast=1.04',
      hasTransitions: true,
    };
    const zoomIn = buildCameraMotionFilter({ ...base, cameraMovement: 'Slow Zoom In', sceneIndex: 0 });
    const zoomOut = buildCameraMotionFilter({ ...base, cameraMovement: 'Slow Zoom Out', sceneIndex: 1 });
    const pan = buildCameraMotionFilter({ ...base, cameraMovement: 'Pan Left to Right', sceneIndex: 2 });
    const tilt = buildCameraMotionFilter({ ...base, cameraMovement: 'Tilt Up', sceneIndex: 3 });

    assert.ok(zoomIn.includes("z='1.00+0.12*"), `Expected 1.00->1.12 zoom-in: ${zoomIn}`);
    assert.ok(zoomOut.includes("z='1.12-0.12*"), `Expected 1.12->1.00 pull-out: ${zoomOut}`);
    assert.ok(pan.includes("z='1.12'"), `Expected 1.12 base zoom on pan: ${pan}`);
    assert.ok(tilt.includes("z='1.12'"), `Expected 1.12 base zoom on tilt: ${tilt}`);
    assert.ok(zoomIn.includes('scale=1440:2560:force_original_aspect_ratio=increase:flags=lanczos'), 'Expected 2x Lanczos supersampling before zoompan');
  });

  it('4. Upper-frame overlay detector ignores natural sky/detail textures while still catching crisp binary sticker/logo badges', async () => {
    const { detectCollageGridAndOverlayMetrics } = await import('./visual-qa-gate.ts');
    // Natural upper-frame foliage/cloud contrast (~40 luminance ripple against smooth sky) must NOT false-positive
    const naturalSky = Buffer.alloc(256 * 256, 150);
    for (let y = 14; y <= 44; y++) {
      for (let x = 84; x <= 118; x++) {
        naturalSky[y * 256 + x] = (x + y) % 2 === 0 ? 170 : 128;
      }
    }
    const naturalMetrics = detectCollageGridAndOverlayMetrics(naturalSky, 256, 256);
    assert.equal(
      naturalMetrics.upperOverlayContrastScore,
      0,
      `Expected natural upper-frame texture to score 0, got ${naturalMetrics.upperOverlayContrastScore}`
    );

    // Sharp binary text/logo sticker badge (~220 luminance contrast) MUST still be detected
    const stickerBadge = Buffer.alloc(256 * 256, 130);
    for (let y = 14; y <= 46; y++) {
      for (let x = 84; x <= 118; x++) {
        stickerBadge[y * 256 + x] = (x + y) % 2 === 0 ? 245 : 25;
      }
    }
    const badgeMetrics = detectCollageGridAndOverlayMetrics(stickerBadge, 256, 256);
    assert.ok(
      badgeMetrics.upperOverlayContrastScore >= 1.0,
      `Expected crisp binary badge to score >= 1.0, got ${badgeMetrics.upperOverlayContrastScore}`
    );
  });
});
