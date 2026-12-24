import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';

import {
  type ShotType,
  classifyPromptGenreAndMediaStrategy,
  extractCanonicalStoryBible,
  buildGlobalStyleBible,
  buildSingleShotVisualPrompt,
  enforceShotPlanDiversity,
  validateStoryContinuityAndRepair,
} from './script-sanitizer-and-bible.ts';
import { planSmartMixedVideoScenes } from './smart-video-router.ts';
import {
  LEONARDO_PHOENIX_MODEL_ID,
  LEONARDO_KINO_XL_MODEL_ID,
  resolveImageDimensionsForAspectRatio,
  runOrchestrationReasoning,
  runUniversalScriptCriticPass,
  runUniversalVisionQaGate,
  generateSceneImageAsset,
} from './provider-registry.ts';
import { buildCameraMotionFilter } from './media-compiler.ts';

const SAMPLE_IMAGE_PATH = path.join(
  process.cwd(),
  'public',
  'assets',
  'images',
  'scene_cyberpunk_laboratory_1796698003884.jpg'
);

const HARDCODED_LEAK_REGEX =
  /\b(mara|ochre-yellow spacesuit|the developer smiles|white fluffy rabbit|yellow raincoat|red convertible)\b/i;

describe('Universal 3-Stage Media Pipeline (3 Unrelated Genres + Engine Lock + Model Params + Vision QA + 1.12x Motion)', () => {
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
      pureEnvShots >= 2,
      `Expected >=2 pure establishing/detail_insert shots with entities_in_shot=[], got ${pureEnvShots}`
    );

    // Single locked visual engine with zero Pexels stock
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
    assert.equal(mixPlan.providerCounts.pexels_video, 0);
    assert.equal(mixPlan.imageProviderCounts.pexels_photo, 0);
    assert.equal(new Set(mixPlan.slots.map((s) => s.imageChoice)).size, 1);
    assert.equal(new Set(mixPlan.slots.map((s) => s.videoChoice)).size, 1);
  });

  it('2. Genre B (Documentary Explainer): Roman marine concrete — stock_plus_ai, zero fiction/hero injection, zero hardcoded defaults', async () => {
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

  it('3. Genre C (Narrative Fiction): maritime lighthouse mystery — custom entity bible, shot diversity, and Stage 3 critic cleanup', async () => {
    const prompt =
      'A gripping cinematic thriller story about Henrik, a weathered coastal lighthouse keeper wearing a salt-stained navy wool coat and brass oil lamp, who spots a drifting ghost freighter approaching the fogbound rocky headland.';

    const stage1 = classifyPromptGenreAndMediaStrategy({ prompt });
    assert.equal(stage1.mode, 'narrative_fiction');
    assert.equal(stage1.media_strategy, 'ai_only');

    const style = buildGlobalStyleBible({
      title: 'The Fogbound Headland',
      prompt,
      visualStyle: 'cinematic thriller',
      aspectRatio: '9:16',
    });
    const bible = extractCanonicalStoryBible({
      title: 'The Fogbound Headland',
      prompt,
      visualStyle: 'cinematic thriller',
      globalStyle: style,
    });

    assert.equal(bible.mode, 'narrative_fiction');
    assert.equal(bible.media_strategy, 'ai_only');
    assert.equal(bible.protagonistName, 'Henrik');
    assert.equal(HARDCODED_LEAK_REGEX.test(JSON.stringify(bible)), false);

    // Verify shot plan diversity helper breaks >2 consecutive identical shot types and guarantees >=20-30% pure environment shots
    const monotoneDraft = Array.from({ length: 8 }, (_, idx) => ({
      sceneNumber: idx + 1,
      chapterTitle: `Scene ${idx + 1}`,
      title: `Scene ${idx + 1}`,
      narration:
        idx === 0
          ? '[fog horn] Narrator: Henrik watches the dark headland silently.'
          : idx === 1
          ? 'One deliberate hour of calm execution beats a full day of scattered effort.'
          : `The mist rolls over the dark stone breakwater in scene ${idx + 1}.`,
      narrationText:
        idx === 0
          ? '[fog horn] Narrator: Henrik watches the dark headland silently.'
          : idx === 1
          ? 'One deliberate hour of calm execution beats a full day of scattered effort.'
          : `The mist rolls over the dark stone breakwater in scene ${idx + 1}.`,
      audio_cue: 'distant foghorn',
      visual_prompt:
        idx === 2
          ? 'Mirror reflection inside a glass window beside a neon sign reading "DANGER"'
          : `Lighthouse beam cutting across stormy surf in beat ${idx + 1}`,
      negative_prompt: '',
      imagePrompt: `Lighthouse beam cutting across stormy surf in beat ${idx + 1}`,
      videoPrompt: `Lighthouse beam cutting across stormy surf in beat ${idx + 1}`,
      visualDescription: `Beat ${idx + 1}`,
      lightingNotes: 'stormy midnight blue and warm brass glow',
      textOverlay: '',
      shot_type: 'subject_medium' as ShotType,
      entities_in_shot: ['protagonist'],
      cameraMovement: 'Slow Dolly In',
      transitionType: 'Crossfade',
      durationSec: 6,
      stock_query: 'stormy lighthouse coast',
      must_match_lighting: 'stormy midnight blue and warm brass glow',
    }));

    const diversifiedRes = enforceShotPlanDiversity(monotoneDraft, bible.entities);
    const diversified = diversifiedRes.scenes;
    const pureEnvCount = diversified.filter(
      (s) =>
        (s.shot_type === 'establishing' || s.shot_type === 'detail_insert') &&
        (s.entities_in_shot || []).length === 0
    ).length;
    assert.ok(pureEnvCount >= 2, `Expected >=2 pure environment shots, got ${pureEnvCount}`);
    for (let i = 2; i < diversified.length; i++) {
      assert.equal(
        diversified[i].shot_type === diversified[i - 1].shot_type &&
          diversified[i].shot_type === diversified[i - 2].shot_type,
        false,
        `Found 3 consecutive identical shot types at index ${i}`
      );
    }

    // Run Stage 3 universal critic (deterministic + offline) and continuity repair
    const criticized = await runUniversalScriptCriticPass({
      scenes: diversified,
      storyBible: bible,
      globalStyle: style,
      prompt,
      skipLiveApis: true,
    });
    const repaired = validateStoryContinuityAndRepair({
      scenes: criticized.scenes,
      storyBible: bible,
      globalStyle: style,
    });

    assert.equal(/\[fog horn\]|Narrator:/i.test(repaired.scenes[0].narration), false);
    assert.equal(/\bsilently\.$/.test(repaired.scenes[0].narration), false);
    assert.equal(/deliberate hour|scattered effort/i.test(repaired.scenes[1].narration), false);
    assert.equal(/mirror reflection|DANGER/i.test(repaired.scenes[2].visual_prompt), false);
    assert.equal(HARDCODED_LEAK_REGEX.test(JSON.stringify(repaired.scenes)), false);

    // Pure establishing scene with entities_in_shot=[] must NOT contain Henrik's coat lock
    const pureScene = repaired.scenes.find(
      (s) => (s.entities_in_shot || []).length === 0 && s.shot_type === 'establishing'
    );
    assert.ok(pureScene, 'Expected at least one pure establishing scene');
    assert.equal(
      pureScene.visual_prompt.toLowerCase().includes('navy wool coat'),
      false,
      `Pure establishing scene leaked entity lock: "${pureScene.visual_prompt}"`
    );
  });

  it('4. Safe aspect-ratio dimension matrix + exact FLUX (steps:8), SDXL (num_steps:20, guidance:7.5), and Leonardo Phoenix (alchemy:true) 768x1024 portrait params + Vision QA retry', async () => {
    // Dimension matrix checks
    assert.deepEqual(resolveImageDimensionsForAspectRatio('9:16', 'flux'), {
      width: 768,
      height: 1024,
    });
    assert.deepEqual(resolveImageDimensionsForAspectRatio('9:16', 'sdxl'), {
      width: 768,
      height: 1024,
    });
    assert.deepEqual(resolveImageDimensionsForAspectRatio('9:16', 'leonardo'), {
      width: 768,
      height: 1024,
    });
    assert.deepEqual(resolveImageDimensionsForAspectRatio('16:9', 'flux'), {
      width: 1280,
      height: 768,
    });
    assert.deepEqual(resolveImageDimensionsForAspectRatio('16:9', 'sdxl'), {
      width: 1024,
      height: 768,
    });
    assert.deepEqual(resolveImageDimensionsForAspectRatio('16:9', 'leonardo'), {
      width: 1024,
      height: 768,
    });
    assert.deepEqual(resolveImageDimensionsForAspectRatio('1:1', 'flux'), {
      width: 1024,
      height: 1024,
    });
    assert.equal(LEONARDO_PHOENIX_MODEL_ID, 'de7d3faf-762f-48e0-b3b7-9d0ac3a3fcf3');
    assert.equal(LEONARDO_KINO_XL_MODEL_ID, 'aa77f04e-3eec-4034-9c07-d0f619684628');

    const sampleJpg = await fs.readFile(SAMPLE_IMAGE_PATH);
    const sampleB64 = sampleJpg.toString('base64');

    const envKeys = [
      'CLOUDFLARE_ACCOUNT_ID',
      'CLOUDFLARE_API_TOKEN',
      'LEONARDO_API_KEY',
      'GEMINI_API_KEY',
      'GOOGLE_API_KEY',
      'PEXELS_API_KEY',
    ] as const;
    const savedEnv: Record<string, string | undefined> = {};
    for (const k of envKeys) savedEnv[k] = process.env[k];
    const origFetch = globalThis.fetch;

    try {
      for (const k of envKeys) delete process.env[k];
      process.env.CLOUDFLARE_ACCOUNT_ID = 'test_cf_acct';
      process.env.CLOUDFLARE_API_TOKEN = 'test_cf_token';
      process.env.LEONARDO_API_KEY = 'test_leo_key';

      const capturedCalls: Array<{ url: string; body: Record<string, unknown> }> = [];
      let fluxCallCount = 0;
      let visionCallCount = 0;

      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const body =
          typeof init?.body === 'string' && init.body.trim().startsWith('{')
            ? (JSON.parse(init.body) as Record<string, unknown>)
            : {};
        capturedCalls.push({ url, body });

        // Vision QA endpoint (@cf/meta/llama-3.2-11b-vision-instruct)
        if (url.includes('@cf/meta/llama-3.2-11b-vision-instruct')) {
          visionCallCount += 1;
          // Reject attempt 1 with deformed_anatomy, pass attempt 2 to prove retry loop works!
          const verdict =
            visionCallCount === 1
              ? { pass: false, defect: 'deformed_anatomy' }
              : { pass: true, defect: 'none' };
          return new Response(
            JSON.stringify({
              success: true,
              result: { response: JSON.stringify(verdict) },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }

        // Cloudflare FLUX endpoint
        if (url.includes('@cf/black-forest-labs/flux-1-schnell')) {
          fluxCallCount += 1;
          return new Response(
            JSON.stringify({ success: true, result: { image: sampleB64 } }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }

        // Cloudflare SDXL endpoint
        if (url.includes('@cf/stabilityai/stable-diffusion-xl-base-1.0')) {
          return new Response(sampleJpg, {
            status: 200,
            headers: { 'Content-Type': 'image/png' },
          });
        }

        // Leonardo AI create + poll + image download
        if (url.includes('cloud.leonardo.ai/api/rest/v1/generations') && init?.method === 'POST') {
          return new Response(
            JSON.stringify({ sdGenerationJob: { generationId: 'leo_gen_123' } }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        if (url.includes('cloud.leonardo.ai/api/rest/v1/generations/leo_gen_123')) {
          return new Response(
            JSON.stringify({
              generations_by_pk: {
                status: 'COMPLETE',
                generated_images: [{ url: 'https://cdn.leonardo.ai/test_frame.jpg' }],
              },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        if (url === 'https://cdn.leonardo.ai/test_frame.jpg') {
          return new Response(sampleJpg, {
            status: 200,
            headers: { 'Content-Type': 'image/jpeg' },
          });
        }

        throw new Error(`Unexpected fetch URL in test: ${url}`);
      }) as typeof globalThis.fetch;

      // A) Cloudflare FLUX 9:16 + Vision QA reject-then-retry verification
      const fluxResult = await generateSceneImageAsset({
        prompt: 'Wide establishing view of a basalt volcanic sea arch at golden dawn',
        aspectRatio: '9:16',
        fallbackIndex: 0,
        preferredImageProvider: 'cloudflare_workers_ai',
        mediaStrategy: 'ai_only',
        shotType: 'establishing',
        entitiesInShot: [],
      });

      assert.equal(fluxResult.providerUsed, 'cloudflare_workers_ai');
      assert.equal(fluxCallCount, 2, 'Expected Vision QA rejection on attempt 1 to trigger FLUX retry attempt 2');
      assert.equal(visionCallCount, 2, 'Expected Vision QA gate to inspect both attempt 1 and retry attempt 2');

      const fluxRequests = capturedCalls.filter((c) =>
        c.url.includes('@cf/black-forest-labs/flux-1-schnell')
      );
      assert.equal(fluxRequests.length, 2);
      for (const req of fluxRequests) {
        assert.equal(req.body.steps, 8);
        assert.equal(req.body.width, 768);
        assert.equal(req.body.height, 1024);
      }
      assert.notEqual(
        fluxRequests[0].body.seed,
        fluxRequests[1].body.seed,
        'Retry must use a fresh seed'
      );

      // Verify Vision QA used Llama 3.2 11B Vision with compact base64 image_url (NOT llava-1.5-7b-hf, NOT Array.from Buffer)
      const visionRequests = capturedCalls.filter((c) =>
        c.url.includes('@cf/meta/llama-3.2-11b-vision-instruct')
      );
      assert.equal(visionRequests.length, 2);
      assert.equal(
        capturedCalls.some((c) => c.url.includes('llava-1.5-7b-hf')),
        false,
        'Deprecated llava-1.5-7b-hf endpoint must not be called'
      );
      const firstVisionMsgs = visionRequests[0].body.messages as Array<{
        content: Array<{ type: string; image_url?: { url: string } }>;
      }>;
      const imagePart = firstVisionMsgs?.[0]?.content?.find((p) => p.type === 'image_url');
      assert.ok(
        imagePart?.image_url?.url.startsWith('data:image/jpeg;base64,'),
        'Vision QA must pass compact base64 JPEG data URL'
      );

      // B) Leonardo Phoenix 9:16 verification (explicit modelId, alchemy: true, width: 768, height: 1024 + Vision QA)
      const leoResult = await generateSceneImageAsset({
        prompt: 'Medium shot of an origami paper crane gliding over glowing river lanterns',
        aspectRatio: '9:16',
        fallbackIndex: 1,
        preferredImageProvider: 'leonardo_ai',
        mediaStrategy: 'ai_only',
        shotType: 'subject_medium',
        entitiesInShot: ['protagonist'],
      });
      assert.equal(leoResult.providerUsed, 'leonardo_ai');
      const leoPost = capturedCalls.find(
        (c) => c.url.includes('cloud.leonardo.ai/api/rest/v1/generations') && Object.keys(c.body).length > 0
      );
      assert.ok(leoPost, 'Expected Leonardo POST request');
      assert.equal(leoPost.body.modelId, LEONARDO_PHOENIX_MODEL_ID);
      assert.equal(leoPost.body.alchemy, true);
      assert.equal(leoPost.body.width, 768);
      assert.equal(leoPost.body.height, 1024);

      // C) Cloudflare SDXL fallback 9:16 verification (num_steps: 20, guidance: 7.5, width: 768, height: 1024, negative_prompt)
      const prevFetch = globalThis.fetch;
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('@cf/black-forest-labs/flux-1-schnell')) {
          return new Response('flux unavailable', { status: 503 });
        }
        return prevFetch(input, init);
      }) as typeof globalThis.fetch;

      const sdxlResult = await generateSceneImageAsset({
        prompt: 'Ancient Roman harbor breakwater waves splashing limestone arches at sunset',
        aspectRatio: '9:16',
        fallbackIndex: 2,
        preferredImageProvider: 'cloudflare_workers_ai',
        mediaStrategy: 'ai_only',
      });
      assert.equal(sdxlResult.providerUsed, 'cloudflare_workers_ai');
      const sdxlReq = capturedCalls.find((c) =>
        c.url.includes('@cf/stabilityai/stable-diffusion-xl-base-1.0')
      );
      assert.ok(sdxlReq, 'Expected SDXL fallback request when FLUX returns 503');
      assert.equal(sdxlReq.body.num_steps, 20);
      assert.equal(sdxlReq.body.guidance, 7.5);
      assert.equal(sdxlReq.body.width, 768);
      assert.equal(sdxlReq.body.height, 1024);
      assert.ok(typeof sdxlReq.body.negative_prompt === 'string' && sdxlReq.body.negative_prompt.length > 20);

      // D) Direct runUniversalVisionQaGate verdict check
      const osMod = await import('node:os');
      const tmpQaDir = await fs.mkdtemp(path.join(osMod.tmpdir(), 'sf-vision-qa-test-'));
      try {
        const directQa = await runUniversalVisionQaGate({
          imageFilePath: SAMPLE_IMAGE_PATH,
          tmpDir: tmpQaDir,
          scenePrompt: 'test prompt',
        });
        assert.equal(directQa.pass, true);
        assert.equal(directQa.defect, 'none');
        assert.ok((directQa.modelUsed || '').includes('llama-3.2-11b-vision-instruct'));
      } finally {
        await fs.rm(tmpQaDir, { recursive: true, force: true }).catch(() => {});
      }
    } finally {
      globalThis.fetch = origFetch;
      for (const k of envKeys) {
        if (savedEnv[k] === undefined) delete process.env[k];
        else process.env[k] = savedEnv[k];
      }
    }
  });

  it('5. Ken Burns camera motion filter produces visibly smooth 1.00->1.12 zoom-in, 1.12->1.00 pull-out, and 1.12 pan/tilt', () => {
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
  });

  it('6. Upper-frame overlay detector ignores natural sky/detail textures while still catching crisp binary sticker/logo badges', async () => {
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
