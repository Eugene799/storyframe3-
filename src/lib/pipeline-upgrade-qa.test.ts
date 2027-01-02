import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import {
  sanitizeNarrationForTts,
  finalizeNarrationForTts,
  stripTrailingPaddingAdverbs,
  validateCompleteNarrationSentence,
  rewriteAndValidateNarrationNaturalness,
  repairOrRegenerateSceneNarration,
  splitTextIntoSubtitlePhrases,
  detectVisualMetaphorRequirement,
  buildGlobalStyleBible,
  injectGlobalStyleIntoVisualPrompt,
  extractCleanStockQuery,
  evaluateStockMetadataRelevance,
  calculateTargetWordRange,
  classifyPromptGenreAndMediaStrategy,
  ANTI_COLLAGE_NEGATIVE_PROMPT,
  resolveCohesiveStoryVisualStyle,
  extractCanonicalStoryBible,
  stripCollageAndTextTriggers,
  buildSingleShotVisualPrompt,
  enhanceNighttimeVisualPromptForRetry,
  simplifyVisualPromptForRetry,
  validateStoryContinuityAndRepair,
  detectAndFixNarrationRepetitionAndGrammar,
  rewriteAiBreakerVisualPhrases,
  syncNarrationColorCuesToVisualPrompt,
} from './script-sanitizer-and-bible.ts';
import {
  evaluateVisualMetricsAgainstPolicy,
  inspectVisualAssetQuality,
  measureAudioDataUriDurationSec,
  detectCollageGridAndOverlayMetrics,
} from './visual-qa-gate.ts';
import {
  runOrchestrationReasoning,
  generateVoiceoverNarration,
  alignAudioWithDeepgramNova2,
  getSafeAiImageDimensions,
  evaluateVisionQaDescription,
  extractFirstVisionQaJsonObject,
  buildCloudflareVisionQaRequest,
  extractCloudflareVisionQaAnswer,
  CLOUDFLARE_VISION_QA_MODEL_ID,
} from './provider-registry.ts';
import {
  compileRealMp4MasterFromScenes,
  buildAssSubtitlesDocument,
  buildCameraMotionFilter,
  buildHookOverlayEvents,
  runPostRenderQaCheck,
} from './media-compiler.ts';
import {
  isHybridHeroSceneIndex,
  normalizeSceneAudioControl,
} from './production-presets.ts';
import { buildAutopilotProductionSpec } from './autopilot-engine.ts';
import {
  buildNextEpisodeDraft,
  extractStudioLibraryFromBrandKit,
  injectCastLockIntoPrompt,
  normalizeChannelPresetBundle,
  normalizeCharacterCastCard,
} from './studio-cast-and-presets.ts';
import {
  analyzeScriptRetention,
  diagnosePublishingJobFailure,
} from './retention-and-publish-diagnostics.ts';
import {
  buildSrtFromScenes,
  buildZipArchive,
  burnThumbnailCoverJpg,
} from './zip-and-thumbnail-kit.ts';
import { planSmartMixedVideoScenes } from './smart-video-router.ts';

const execFileAsync = promisify(execFile);

test('1. Pre-TTS sanitizer strips stage directions, music cues, and repairs fragments', () => {
  const polluted =
    '[soft wind] Narrator: (lo-fi piano, instrumental build) Late night focus starts when distractions vanish...';
  const sanitized = sanitizeNarrationForTts(polluted);

  assert.equal(sanitized.toLowerCase().includes('soft wind'), false);
  assert.equal(sanitized.toLowerCase().includes('lo-fi piano'), false);
  assert.equal(sanitized.toLowerCase().includes('instrumental build'), false);
  assert.equal(sanitized.includes('['), false);
  assert.equal(sanitized.includes('('), false);
  assert.equal(sanitized.includes('...'), false);
  assert.ok(sanitized.includes('Late night focus starts when distractions vanish'));

  // Cue-only strings validate false and are rejected before TTS
  const cueOnly = validateCompleteNarrationSentence('[soft wind] (lo-fi piano, instrumental build)...');
  assert.equal(cueOnly.valid, false);
  assert.equal(cueOnly.sanitized, '');

  // Truncated fragment ending on preposition/article is repaired to a full grammatical sentence
  // and NEVER leaks raw visualContext fragments into spoken lines
  const repaired = repairOrRegenerateSceneNarration({
    rawNarration: 'When you ship code at one in the morning under the',
    sceneNumber: 2,
    totalScenes: 10,
    topicTitle: 'Late Night Coding Flow',
    visualContext: 'warm amber against navy back to monitor macro',
  });
  const check = validateCompleteNarrationSentence(repaired.narration);
  assert.equal(check.valid, true, `Expected repaired sentence to be valid, got: ${repaired.narration}`);
  assert.equal(repaired.narration.toLowerCase().includes('warm amber'), false);
  assert.equal(repaired.narration.toLowerCase().includes('navy'), false);

  // Forced trailing filler adverbs are stripped or rejected, never left as padding
  const stripped = stripTrailingPaddingAdverbs('The quiet room holds focus tonight.');
  assert.equal(stripped.text, 'The quiet room holds focus.');
  const bannedAdverbCheck = validateCompleteNarrationSentence('You finish the work silently.');
  assert.equal(bannedAdverbCheck.valid, false);

  // Broken telegraphic / camera / palette leakage & unfilmable stage phrasing are caught & rewritten
  for (const badLine of [
    'Here, single bright star morphs into monitor glow, warm amber against navy reveals the practical shift behind back to monitor.',
    'The camera pulls away across the glowing frame in this scene.',
    'Cut to wide angle as warm amber light pans across the frame.',
  ]) {
    const naturalCheck = rewriteAndValidateNarrationNaturalness(badLine);
    assert.equal(naturalCheck.valid, false, `Expected "${badLine}" to fail naturalness validation`);
    const fixed = repairOrRegenerateSceneNarration({
      rawNarration: badLine,
      sceneNumber: 5,
      totalScenes: 10,
      topicTitle: 'Scene 05 — Midnight Build',
    });
    assert.equal(validateCompleteNarrationSentence(fixed.narration).valid, true);
    assert.equal(fixed.narration.toLowerCase().includes('morphs into'), false);
    assert.equal(fixed.narration.toLowerCase().includes('the camera'), false);
  }
});

test('1a. Final narration critic cleanup repairs fragments and removes trailing filler', () => {
  assert.equal(finalizeNarrationForTts('The lesson stays with them in their daily.'), 'The lesson stays with them in daily life.');
  assert.equal(finalizeNarrationForTts('Good habits grow through small actions today.'), 'Good habits grow through small actions.');
  const clipped = finalizeNarrationForTts(Array.from({ length: 150 }, (_, i) => `word${i}`).join(' '), 135);
  assert.ok(clipped.split(/\s+/).length <= 135);
  assert.ok(/[.!?]$/.test(clipped));
});

test('1b. generateVoiceoverNarration rejects cue-only input and strips audio_cue tokens from TTS input', async () => {
  const prevKey = process.env.ELEVENLABS_API_KEY;
  delete process.env.ELEVENLABS_API_KEY; // Force fast offline WAV synthesis for deterministic test
  try {
    await assert.rejects(
      () =>
        generateVoiceoverNarration({
          text: '[soft wind] (lo-fi piano) Instrumental build...',
        }),
      /rejected/i
    );

    const voice = await generateVoiceoverNarration({
      text: '[soft wind] Deep focus happens when only your desk lamp stays lit. (lo-fi piano)',
    });
    assert.equal(voice.sanitizedText.toLowerCase().includes('soft wind'), false);
    assert.equal(voice.sanitizedText.toLowerCase().includes('lo-fi piano'), false);
    assert.equal(
      voice.sanitizedText,
      'Deep focus happens when only your desk lamp stays lit.'
    );
    assert.equal(voice.isSyntheticFallback, true, 'Offline tone output must never masquerade as spoken narration.');
    const measured = await measureAudioDataUriDurationSec(voice.audioDataUrl, 3);
    assert.ok(measured >= 1.5, `Expected valid WAV audio duration >= 1.5s, got ${measured}`);
  } finally {
    if (prevKey !== undefined) process.env.ELEVENLABS_API_KEY = prevKey;
  }
});

test('Keyword overlays remain disabled while subtitle rendering remains available', () => {
  assert.deepEqual(buildHookOverlayEvents(720, 1280, [{
    sceneStartSec: 0,
    voiceDelaySec: 0,
    voiceDurationSec: 4,
    sceneDurationSec: 5,
    narrationText: 'A clean subtitle line remains burned in at the bottom.',
    textOverlay: 'AWAKENED',
  }]), []);
});

test('1c. Deepgram Aura-2 provides spoken narration as ElevenLabs failover and chunks long scripts safely', async () => {
  const previousElevenLabsKey = process.env.ELEVENLABS_API_KEY;
  const previousDeepgramKey = process.env.DEEPGRAM_API_KEY;
  const previousFetch = globalThis.fetch;
  process.env.ELEVENLABS_API_KEY = '';
  process.env.DEEPGRAM_API_KEY = 'test-deepgram-key';
  const requests: Array<{ url: string; text: string }> = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const payload = JSON.parse(String(init?.body || '{}')) as { text?: string };
    requests.push({ url, text: payload.text || '' });
    return new Response(new Uint8Array([0xff, 0xfb, 0x90, 0x64, ...new Array(256).fill(0)]), {
      status: 200,
      headers: { 'content-type': 'audio/mpeg' },
    });
  }) as typeof fetch;

  try {
    const longScript = Array.from(
      { length: 30 },
      (_, index) => `The narrator explains how careful planning turns challenge ${index + 1} into a clear path forward.`
    ).join(' ');
    const voice = await generateVoiceoverNarration({
      text: longScript,
      voiceName: 'Kore',
    });

    assert.equal(voice.providerUsed, 'deepgram_tts');
    assert.equal(voice.modelUsed, 'aura-2-thalia-en');
    assert.ok(voice.audioDataUrl.startsWith('data:audio/mpeg;base64,'));
    assert.ok(requests.length > 1, 'Long scripts should be split into multiple Deepgram requests.');
    assert.ok(requests.every((request) => request.url.includes('/v1/speak?')));
    assert.ok(requests.every((request) => request.text.length <= 2000));
    assert.ok(requests.every((request) => request.text.length > 0));
  } finally {
    globalThis.fetch = previousFetch;
    if (previousElevenLabsKey === undefined) delete process.env.ELEVENLABS_API_KEY;
    else process.env.ELEVENLABS_API_KEY = previousElevenLabsKey;
    if (previousDeepgramKey === undefined) delete process.env.DEEPGRAM_API_KEY;
    else process.env.DEEPGRAM_API_KEY = previousDeepgramKey;
  }
});

test('2 & 3. Orchestration enforces Global Visual Bible, complete sentences, zero audio_cue leaks, and target word range', async () => {
  const orchestration = await runOrchestrationReasoning({
    title: 'Late Night 1 AM Deep Focus',
    prompt:
      'Create a 60-second vertical 9:16 story set at late night 1:00 AM inside a quiet minimalist home studio with a rain-streaked window and glowing code monitor.',
    formatType: 'short_form',
    targetDurationSec: 60,
    aspectRatio: '9:16',
    visualStyle: 'Moody Cinematic Documentary',
    targetPlatform: 'YouTube Shorts',
    sceneCountToGenerate: 9,
    skipLiveApis: true,
  });

  const { global_style, scenes } = orchestration.payload;
  assert.equal(global_style.is_dark_night_mood, true);
  assert.ok(/night|1:00|dark/i.test(global_style.time_of_day));
  assert.ok(scenes.length === 9);

  const wordBudget = calculateTargetWordRange(60, 10);
  assert.ok(
    wordBudget.minTotalWords === 115 && wordBudget.maxTotalWords >= 115 && wordBudget.maxTotalWords <= 135,
    `Expected strict 115-135 word budget adjusted for cut padding, got ${wordBudget.minTotalWords}-${wordBudget.maxTotalWords}`
  );
  assert.equal(wordBudget.minDurationSec, 52.2);
  assert.equal(wordBudget.maxDurationSec, 59);
  assert.ok(calculateTargetWordRange(300, 50).maxTotalWords > 135, 'Long-form scripts must retain duration-scaled word budgets.');

  const totalSpokenWords = scenes.reduce(
    (sum, s) => sum + s.narration.split(/\s+/).filter(Boolean).length,
    0
  );
  assert.ok(
    totalSpokenWords >= 115 && totalSpokenWords <= 135,
    `Expected 9-scene 60s narration words within 115-135 budget, got ${totalSpokenWords}`
  );

  // Also check exact 10-scene 60s orchestration stays within 125-140 spoken words
  const tenSceneOrch = await runOrchestrationReasoning({
    title: 'Late Night Focus Flow',
    prompt: 'Create a 60-second vertical 9:16 late night studio documentary.',
    formatType: 'short_form',
    targetDurationSec: 60,
    aspectRatio: '9:16',
    visualStyle: 'Moody Cinematic Documentary',
    targetPlatform: 'YouTube Shorts',
    sceneCountToGenerate: 10,
    skipLiveApis: true,
  });
  const tenSceneWords = tenSceneOrch.payload.scenes.reduce(
    (sum, s) => sum + s.narration.split(/\s+/).filter(Boolean).length,
    0
  );
  assert.ok(
    tenSceneWords >= 115 && tenSceneWords <= 135,
    `Expected 10-scene 60s narration words within 115-135 range, got ${tenSceneWords}`
  );

  for (const scene of scenes) {
    // Complete sentence validation (no banned adverbs, no meta/camera leakage, no unfilmable micro-actions)
    const check = validateCompleteNarrationSentence(scene.narration);
    assert.equal(
      check.valid,
      true,
      `Scene ${scene.sceneNumber} failed sentence check: ${check.reasons.join('; ')} | "${scene.narration}"`
    );

    // Zero audio_cue words leaked into narration
    for (const cuePhrase of ['lo-fi piano', 'soft wind', 'instrumental build', 'ambient pad', 'room tone']) {
      assert.equal(
        scene.narration.toLowerCase().includes(cuePhrase),
        false,
        `Audio cue "${cuePhrase}" leaked into scene ${scene.sceneNumber} narration`
      );
    }

    // Separate non-empty audio_cue & crisp single-shot visual prompt (<= 85 words, zero bracketed bloat/collage words)
    assert.ok(scene.audio_cue.length > 3);
    assert.equal(scene.visual_prompt.includes('[Global Style Lock:'), false);
    assert.equal(scene.videoPrompt.includes('[Global Style Lock:'), false);
    assert.ok(scene.visual_prompt.split(/\s+/).filter(Boolean).length <= 85);
    assert.ok(scene.visual_prompt.toLowerCase().includes('single continuous full-frame'));
    assert.equal(/\b(collage|montage|storyboard|newspaper|posters|billboard)\b/i.test(scene.visual_prompt), false);
    assert.ok(scene.stock_query.split(/\s+/).length <= 5);
    assert.ok(scene.must_match_lighting.length > 5);
  }

  // Metaphorical prompts trigger AI visual generation instead of generic stock
  assert.equal(
    detectVisualMetaphorRequirement('Code dissolves into a glowing city skyline above dark water'),
    true
  );
  assert.equal(
    detectVisualMetaphorRequirement('Developer hands typing on mechanical keyboard under desk lamp'),
    false
  );
});

test('3b. Subtitle phrase chunking breaks cleanly at punctuation/clauses and never strands articles/prepositions', async () => {
  const sample = 'It is one in the morning, the street lies calm.';
  const chunks = splitTextIntoSubtitlePhrases(sample, {
    maxWordsPerLine: 4,
    maxCharsPerLine: 28,
  });

  assert.ok(chunks.length >= 2);
  assert.equal(
    chunks.some((line) => /\bin the$/i.test(line.trim())),
    false,
    `Subtitles must never break awkwardly at "in the": ${JSON.stringify(chunks)}`
  );
  assert.ok(chunks.some((line) => line.includes('morning,')));

  const aligned = await alignAudioWithDeepgramNova2({
    audioBuffer: Buffer.alloc(600),
    contentType: 'audio/wav',
    fallbackText: sample,
    fallbackDurationSec: 4.5,
  });
  assert.equal(
    aligned.cues.some((c) => /\bin the$/i.test(c.text.trim())),
    false,
    `Deepgram fallback alignment stranded dangling words: ${JSON.stringify(aligned.cues)}`
  );
});

test('4. Visual QA gate rejects bright daytime stock, low-detail smears, heavy letterbox, and checks real FFmpeg frames', async () => {
  const nightBible = buildGlobalStyleBible({
    prompt: 'Late night 1:00 AM coding session in dark studio',
    visualStyle: 'Moody Film',
    aspectRatio: '9:16',
  });
  assert.equal(nightBible.is_dark_night_mood, true);

  // Stock metadata relevance rejects sunny beach daytime tags, foreign signage/store logos, yellow monitor collages, and bright beige offices
  const badStock = evaluateStockMetadataRelevance('sunny beach blue sky bright daylight', nightBible);
  assert.equal(badStock.accepted, false);
  assert.equal(
    evaluateStockMetadataRelevance('german richtung street-sign outside storefront mall-sign', nightBible).accepted,
    false
  );
  assert.equal(
    evaluateStockMetadataRelevance('cluttered yellow-screen multi-monitor trading collage', nightBible).accepted,
    false
  );
  assert.equal(
    evaluateStockMetadataRelevance('bright-office beige-office daytime-typing laptop', nightBible).accepted,
    false
  );
  const goodStock = evaluateStockMetadataRelevance('developer typing desk lamp dark night room', nightBible);
  assert.equal(goodStock.accepted, true);

  // Nighttime accepts localized highlights and small average shifts, but rejects broad daylight.
  const brightReject = evaluateVisualMetricsAgainstPolicy(
    {
      width: 1080,
      height: 1920,
      avgLuminanceY: 132,
      luminanceSpread: 90,
      edgeDensityScore: 14,
      blackBorderRatio: 0,
    },
    { targetAspectRatio: '9:16', isDarkNightMood: true }
  );
  assert.equal(brightReject.passed, false);

  const darkNightPass = evaluateVisualMetricsAgainstPolicy(
    {
      width: 1080,
      height: 1920,
      avgLuminanceY: 54,
      luminanceSpread: 170,
      darkPixelRatio: 0.78,
      brightPixelRatio: 0.04,
      edgeDensityScore: 14,
      blackBorderRatio: 0,
    },
    { targetAspectRatio: '9:16', isDarkNightMood: true }
  );
  assert.equal(darkNightPass.passed, true);

  const neonNightPass = evaluateVisualMetricsAgainstPolicy(
    {
      width: 1080,
      height: 1920,
      avgLuminanceY: 122.5,
      luminanceSpread: 205,
      darkPixelRatio: 0.42,
      brightPixelRatio: 0.24,
      edgeDensityScore: 14,
      blackBorderRatio: 0,
    },
    { targetAspectRatio: '9:16', isDarkNightMood: true }
  );
  assert.equal(neonNightPass.passed, true, 'Localized neon highlights should not imply daytime.');

  const brightNeonNightPass = evaluateVisualMetricsAgainstPolicy(
    {
      width: 1080,
      height: 1920,
      avgLuminanceY: 138,
      luminanceSpread: 230,
      darkPixelRatio: 0.43,
      brightPixelRatio: 0.28,
      edgeDensityScore: 18,
      blackBorderRatio: 0,
    },
    { targetAspectRatio: '9:16', isDarkNightMood: true }
  );
  assert.equal(
    brightNeonNightPass.passed,
    true,
    'A strongly luminous scene can pass when most of the frame remains dark.'
  );

  const brightDayPassReject = evaluateVisualMetricsAgainstPolicy(
    {
      width: 1080,
      height: 1920,
      avgLuminanceY: 122.5,
      luminanceSpread: 160,
      darkPixelRatio: 0.08,
      brightPixelRatio: 0.56,
      edgeDensityScore: 14,
      blackBorderRatio: 0,
    },
    { targetAspectRatio: '9:16', isDarkNightMood: true }
  );
  assert.equal(brightDayPassReject.passed, false, 'Broad daylight must fail even inside the tolerance.');

  const borderlinePass = evaluateVisualMetricsAgainstPolicy(
    {
      width: 1080,
      height: 1920,
      avgLuminanceY: 122.5,
      luminanceSpread: 90,
      edgeDensityScore: 14,
      blackBorderRatio: 0,
    },
    { targetAspectRatio: '9:16', isDarkNightMood: true }
  );
  assert.equal(borderlinePass.passed, true, 'Default tolerance should accept a minor brightness mismatch.');
  const strictBorderlineReject = evaluateVisualMetricsAgainstPolicy(
    {
      width: 1080,
      height: 1920,
      avgLuminanceY: 122.5,
      luminanceSpread: 90,
      edgeDensityScore: 14,
      blackBorderRatio: 0,
    },
    { targetAspectRatio: '9:16', isDarkNightMood: true, nightBrightnessTolerance: 0 }
  );
  assert.equal(strictBorderlineReject.passed, false, 'Callers can configure stricter borderline tolerance.');

  const nightRetryPrompt = enhanceNighttimeVisualPromptForRetry('A neon city street at midnight.');
  assert.match(nightRetryPrompt, /low-key exposure and deep shadows/i);
  assert.match(nightRetryPrompt, /localized as highlights against a dark environment/i);

  const blankReject = evaluateVisualMetricsAgainstPolicy(
    {
      width: 1080,
      height: 1920,
      avgLuminanceY: 50,
      luminanceSpread: 4,
      edgeDensityScore: 0.6,
      blackBorderRatio: 0,
    },
    { targetAspectRatio: '9:16', isDarkNightMood: true }
  );
  assert.equal(blankReject.passed, false);

  // Real FFmpeg image inspection: bright white frame vs textured dark frame
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sf-visqa-test-'));
  try {
    const brightImg = path.join(tmpDir, 'bright_sunny.png');
    await execFileAsync('ffmpeg', [
      '-y',
      '-hide_banner',
      '-loglevel',
      'error',
      '-f',
      'lavfi',
      '-i',
      'color=c=0xF5F5F0:s=720x1280:d=1',
      '-frames:v',
      '1',
      brightImg,
    ]);
    const brightDecision = await inspectVisualAssetQuality({
      filePath: brightImg,
      targetAspectRatio: '9:16',
      globalStyle: nightBible,
    });
    assert.equal(brightDecision.passed, false, 'Bright flat image must fail night + detail gate');

    const beigeOfficeImg = path.join(tmpDir, 'beige_day_office.png');
    await execFileAsync('ffmpeg', [
      '-y',
      '-hide_banner',
      '-loglevel',
      'error',
      '-f',
      'lavfi',
      '-i',
      'testsrc2=s=720x1280:d=1,eq=brightness=0.22:contrast=0.75:saturation=0.45',
      '-frames:v',
      '1',
      beigeOfficeImg,
    ]);
    const beigeDecision = await inspectVisualAssetQuality({
      filePath: beigeOfficeImg,
      targetAspectRatio: '9:16',
      globalStyle: nightBible,
    });
    assert.equal(beigeDecision.passed, false, 'Bright beige daytime indoor frame must fail night QA gate');

    const texturedDarkImg = path.join(tmpDir, 'dark_studio.png');
    await execFileAsync('ffmpeg', [
      '-y',
      '-hide_banner',
      '-loglevel',
      'error',
      '-f',
      'lavfi',
      '-i',
      "color=c=0x161E2E:s=720x1280:d=1,geq=lum='clip(22+56*exp(-((X-360)*(X-360)+(Y-520)*(Y-520))/90000),0,255)':cb=128:cr=128,drawbox=x=120:y=320:w=480:h=300:color=0x4A78B8:t=4,drawbox=x=160:y=360:w=220:h=16:color=0xE8A850:t=fill,drawbox=x=160:y=400:w=360:h=12:color=0x88B8E8:t=fill,drawbox=x=160:y=440:w=290:h=12:color=0x88B8E8:t=fill,noise=alls=14:allf=t",
      '-frames:v',
      '1',
      texturedDarkImg,
    ]);
    const darkDecision = await inspectVisualAssetQuality({
      filePath: texturedDarkImg,
      targetAspectRatio: '9:16',
      globalStyle: nightBible,
    });
    assert.equal(
      darkDecision.passed,
      true,
      `Textured dark 9:16 single-scene image should pass QA, reasons=${darkDecision.reasons.join('; ')}`
    );

    // Also verify a real studio vault image passes collage & quality QA cleanly
    const studioImgPath = path.join(
      process.cwd(),
      'public',
      'assets',
      'images',
      'scene_oceanic_observatory_1796698006023.jpg'
    );
    const studioDecision = await inspectVisualAssetQuality({
      filePath: studioImgPath,
      targetAspectRatio: '9:16',
    });
    assert.equal(
      studioDecision.passed,
      true,
      `Cohesive studio still should pass QA, reasons=${studioDecision.reasons.join('; ')}`
    );

    // Test 4b: Synthesized 2x2 collage grid MUST be rejected by inspectVisualAssetQuality
    const collageGridImg = path.join(tmpDir, 'collage_2x2.jpg');
    const s1 = path.join(process.cwd(), 'public', 'assets', 'images', 'scene_cyberpunk_laboratory_1796698003884.jpg');
    const s2 = path.join(process.cwd(), 'public', 'assets', 'images', 'scene_oceanic_observatory_1796698006023.jpg');
    const s3 = path.join(process.cwd(), 'public', 'assets', 'images', 'scene_vertical_kinetic_architecture_1796698007282.jpg');
    const s4 = path.join(process.cwd(), 'public', 'assets', 'images', 'scene_alpine_expedition_1796698005532.jpg');
    await execFileAsync('ffmpeg', [
      '-y',
      '-hide_banner',
      '-loglevel',
      'error',
      '-i', s1, '-i', s2, '-i', s3, '-i', s4,
      '-filter_complex',
      '[0:v]scale=360:640[a];[1:v]scale=360:640[b];[2:v]scale=360:640[c];[3:v]scale=360:640[d];[a][b]hstack=inputs=2[top];[c][d]hstack=inputs=2[bot];[top][bot]vstack=inputs=2[out]',
      '-map', '[out]',
      '-frames:v', '1',
      collageGridImg,
    ]);
    const collageDecision = await inspectVisualAssetQuality({
      filePath: collageGridImg,
      targetAspectRatio: '9:16',
    });
    assert.equal(collageDecision.passed, false, '2x2 multi-panel collage image MUST fail Visual QA gate');
    assert.ok(
      collageDecision.reasons.some((r) => /collage|grid/i.test(r)),
      `Expected collage/grid rejection reason, got: ${collageDecision.reasons.join('; ')}`
    );
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }

  // Test upper-frame floating sticker/logo island detector + 4x4 mosaic check
  const overlayPixels = Buffer.alloc(256 * 256, 130);
  // Draw an isolated high-contrast high-stroke badge in upper frame [y=12..46, x=80..120]
  for (let y = 14; y <= 46; y++) {
    for (let x = 84; x <= 118; x++) {
      overlayPixels[y * 256 + x] = (x + y) % 2 === 0 ? 245 : 25;
    }
  }
  const overlayMetrics = detectCollageGridAndOverlayMetrics(overlayPixels, 256, 256);
  assert.ok(
    overlayMetrics.upperOverlayContrastScore >= 1.0,
    `Expected upperOverlayContrastScore >= 1.0, got ${overlayMetrics.upperOverlayContrastScore}`
  );
  const overlayDecision = evaluateVisualMetricsAgainstPolicy(
    {
      width: 1080,
      height: 1920,
      avgLuminanceY: 110,
      luminanceSpread: 90,
      edgeDensityScore: 10,
      blackBorderRatio: 0,
      ...overlayMetrics,
    },
    { targetAspectRatio: '9:16', isDarkNightMood: false }
  );
  assert.equal(overlayDecision.passed, false);
  assert.ok(overlayDecision.reasons.some((r) => /logo|sticker|overlay/i.test(r)));

  const mosaicReject = evaluateVisualMetricsAgainstPolicy(
    {
      width: 1080,
      height: 1920,
      avgLuminanceY: 110,
      luminanceSpread: 120,
      edgeDensityScore: 18,
      blackBorderRatio: 0,
      fragmentedCellCount: 15,
      cellMeanVariance: 1850,
    },
    { targetAspectRatio: '9:16', isDarkNightMood: false }
  );
  assert.equal(mosaicReject.passed, false);
  assert.ok(mosaicReject.reasons.some((r) => /mosaic|moodboard/i.test(r)));
});

test('5 & 6. End-to-End 60s 9:16 Dry-Run MP4 passes FFprobe (High profile, 30fps, 48kHz/160k AAC, start_time 0.000s, 54-60s duration, B-roll dark grade)', async () => {
  const prevEleven = process.env.ELEVENLABS_API_KEY;
  delete process.env.ELEVENLABS_API_KEY;

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sf-dryrun-60s-'));
  try {
    const orchestration = await runOrchestrationReasoning({
      title: 'Late Night 1 AM Focus Protocol',
      prompt:
        'Create a 60-second 9:16 vertical short set at late night 1:00 AM inside a dark home studio with warm amber desk lamp highlights.',
      formatType: 'short_form',
      targetDurationSec: 60,
      aspectRatio: '9:16',
      visualStyle: 'Moody Cinematic Documentary',
      targetPlatform: 'YouTube Shorts',
      sceneCountToGenerate: 9,
      skipLiveApis: true,
    });

    const globalStyle = orchestration.payload.global_style;
    const rawScenes = orchestration.payload.scenes;

    // Synthesize a local dark-graded B-roll keyboard-like MP4 clip for Scene 8 to exercise real video clip grading
    const brollClipPath = path.join(tmpDir, 'scene8_broll.mp4');
    await execFileAsync('ffmpeg', [
      '-y',
      '-hide_banner',
      '-loglevel',
      'error',
      '-f',
      'lavfi',
      '-i',
      'testsrc2=s=720x1280:d=7:r=30,eq=brightness=-0.12:contrast=0.95',
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      brollClipPath,
    ]);

    // Varying target voice durations (sums cleanly inside 54s-60s after xfade overlap)
    const variedVoiceSecs = [5.8, 6.4, 6.1, 6.6, 6.2, 6.3, 6.7, 5.9, 6.5];
    const compilerScenes = [];

    for (let i = 0; i < rawScenes.length; i++) {
      const sc = rawScenes[i];
      const voice = await generateVoiceoverNarration({
        text: sc.narration,
        durationSec: variedVoiceSecs[i] + 0.35,
      });

      // Verify zero audio_cue words reached TTS
      assert.equal(voice.sanitizedText.toLowerCase().includes('lo-fi piano'), false);
      assert.equal(voice.sanitizedText.toLowerCase().includes('soft wind'), false);

      const measuredVoice = await measureAudioDataUriDurationSec(
        voice.audioDataUrl,
        variedVoiceSecs[i]
      );
      const exactDur = Number((measuredVoice + 0.35).toFixed(3));

      const stillImages = [
        '/assets/images/scene_cyberpunk_laboratory_1796698003884.jpg',
        '/assets/images/scene_oceanic_observatory_1796698006023.jpg',
        '/assets/images/scene_vertical_kinetic_architecture_1796698007282.jpg',
      ];

      compilerScenes.push({
        sceneNumber: sc.sceneNumber,
        title: sc.title,
        durationSec: Math.round(exactDur),
        exactDurationSec: exactDur,
        trimStartSec: 0,
        trimEndSec: exactDur,
        narrationText: voice.sanitizedText,
        audioCue: sc.audio_cue,
        cameraMovement: sc.cameraMovement,
        transitionType: sc.transitionType,
        textOverlay: sc.textOverlay,
        imageUrl: stillImages[i % stillImages.length],
        videoUrl: i === 7 ? brollClipPath : undefined,
        audioClipUrl: voice.audioDataUrl,
      });
    }

    // Verify ASS subtitle document places captions in 9:16 lower-middle safe zone cleanly
    const assCheck = buildAssSubtitlesDocument({
      width: 720,
      height: 1280,
      aspectRatio: '9:16',
      segments: compilerScenes.map((cs, idx) => ({
        sceneStartSec: idx * 6.0,
        voiceDelaySec: 0.08,
        voiceDurationSec: cs.exactDurationSec - 0.43,
        sceneDurationSec: cs.exactDurationSec,
        narrationText: cs.narrationText,
      })),
    });
    assert.ok(assCheck.dialogueCount >= 18);
    assert.equal(assCheck.assContent.toLowerCase().includes('lo-fi piano'), false);

    // Compile real 60-second 9:16 MP4 master
    const compiled = await compileRealMp4MasterFromScenes({
      scenes: compilerScenes,
      aspectRatio: '9:16',
      resolution: '720p',
      fps: 30,
      targetDurationSec: 60,
      globalStyle,
      enableMusicBed: true,
      burnSubtitles: true,
    });

    assert.equal(compiled.width, 720);
    assert.equal(compiled.height, 1280);
    assert.equal(compiled.sceneCount, 9);
    assert.equal(compiled.hasRealAudioTracks, true);

    // Write output and run raw ffprobe + post-render QA directly on file
    const outMp4 = path.join(tmpDir, 'dryrun_60s_9x16.mp4');
    await fs.writeFile(outMp4, compiled.mp4Buffer);

    const { stdout } = await execFileAsync('ffprobe', [
      '-v',
      'quiet',
      '-print_format',
      'json',
      '-show_format',
      '-show_streams',
      outMp4,
    ]);
    const probed = JSON.parse(stdout);
    const vStream = probed.streams.find((s: { codec_type?: string }) => s.codec_type === 'video');
    const aStream = probed.streams.find((s: { codec_type?: string }) => s.codec_type === 'audio');

    assert.equal(vStream.codec_name, 'h264');
    assert.equal(vStream.profile, 'High');
    assert.equal(vStream.r_frame_rate, '30/1');
    assert.equal(vStream.pix_fmt, 'yuv420p');
    assert.equal(aStream.codec_name, 'aac');
    assert.equal(aStream.sample_rate, '48000');
    assert.equal(aStream.channels, 2);
    assert.ok(
      Math.abs(Number(vStream.start_time || 0)) <= 0.005,
      `Expected video start_time ~0.000s, got ${vStream.start_time}`
    );
    assert.ok(
      Math.abs(Number(aStream.start_time || 0)) <= 0.005,
      `Expected audio start_time ~0.000s, got ${aStream.start_time}`
    );

    const qa = compiled.qaReport;
    assert.equal(qa.passed, true, `Post-render QA flagged: ${qa.flags.join('; ')}`);
    const measuredFormatDurationSec = Number(probed.format.duration);
    console.info(`[Duration QA Test] qa=${qa.exactDurationSec}s format=${measuredFormatDurationSec}s`);
    assert.ok(
      qa.exactDurationSec >= 52 && qa.exactDurationSec <= 59.2,
      `Expected a 52-59s hard-capped delivery, got QA=${qa.exactDurationSec}s / format=${measuredFormatDurationSec}s`
    );
    assert.ok(measuredFormatDurationSec <= 59.2, `FFprobe format duration exceeded 59s: ${measuredFormatDurationSec}s`);
    assert.ok(qa.audioBitrateKbps >= 80 && qa.audioBitrateKbps <= 200);
    assert.equal(qa.clippedAudio, false);
    assert.equal(qa.nearStaticScenesCount, 0);

    // Also test injectGlobalStyleIntoVisualPrompt idempotency & stock query hygiene
    const query = extractCleanStockQuery('cinematic shallow depth of field coding monitor desk lamp', globalStyle);
    assert.ok(query.split(/\s+/).length <= 5);
    assert.ok(query.includes('night'));
    const injectedOnce = injectGlobalStyleIntoVisualPrompt('developer desk', globalStyle);
    const injectedTwice = injectGlobalStyleIntoVisualPrompt(injectedOnce, globalStyle);
    assert.equal(injectedOnce, injectedTwice);
    assert.ok(injectedOnce.split(/\s+/).filter(Boolean).length <= 60);
    assert.equal(injectedOnce.includes('[Global Style Lock:'), false);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    if (prevEleven !== undefined) process.env.ELEVENLABS_API_KEY = prevEleven;
  }
});

test('7. v4 Story Bible locks character, vehicle, cohesive stylized art direction, and strips collage/text triggers', async () => {
  const rabbitPrompt =
    'Create a 60-second 9:16 3D animated story about one small white fluffy rabbit wearing a yellow raincoat driving a vintage shiny red open-top convertible car down a sunlit coastal road.';

  const styleCheck = resolveCohesiveStoryVisualStyle({ prompt: rabbitPrompt });
  assert.equal(styleCheck.is_stylized_fiction, true);
  assert.equal(
    styleCheck.canonical_visual_style,
    'stylized 3D animated film still, consistent character design, cohesive materials, soft cinematic lighting'
  );

  const orchestration = await runOrchestrationReasoning({
    title: 'Sunny Coast Rabbit Roadtrip',
    prompt: rabbitPrompt,
    formatType: 'short_form',
    targetDurationSec: 60,
    aspectRatio: '9:16',
    visualStyle: styleCheck.canonical_visual_style,
    targetPlatform: 'YouTube Shorts',
    sceneCountToGenerate: 9,
    skipLiveApis: true,
  });

  const { story_bible, global_style, scenes } = orchestration.payload;
  const styleDriftProbe = buildSingleShotVisualPrompt({
    rawDescription: 'A watercolor claymation photorealistic rabbit beside a glossy oil painting landscape.',
    storyBible: story_bible,
    globalStyle: global_style,
  });
  assert.equal(/watercolor|claymation|photorealistic|oil painting/i.test(styleDriftProbe), false, styleDriftProbe);
  assert.ok(styleDriftProbe.includes('stylized 3D animated film still'));
  assert.equal(story_bible.is_stylized_fiction, true);
  assert.equal(story_bible.mode, 'stylized_animation');
  assert.equal(story_bible.media_strategy, 'ai_only');
  assert.equal(story_bible.vehicleFamily, 'car');
  assert.ok(story_bible.entities.length >= 1, 'Expected generic entities array populated from prompt');
  assert.ok(story_bible.protagonist.toLowerCase().includes('rabbit'));
  assert.ok(story_bible.protagonist.toLowerCase().includes('yellow raincoat'));
  assert.ok(story_bible.primary_vehicle.toLowerCase().includes('convertible'));
  assert.equal(global_style.is_stylized_fiction, true);
  assert.ok(ANTI_COLLAGE_NEGATIVE_PROMPT.includes('collage'));
  assert.ok(ANTI_COLLAGE_NEGATIVE_PROMPT.includes('watermark'));

  let pureEnvCount = 0;
  for (const scene of scenes) {
    const words = scene.visual_prompt.split(/\s+/).filter(Boolean);
    assert.ok(
      words.length <= 85,
      `Scene ${scene.sceneNumber} visual_prompt exceeded 85 words (${words.length}): "${scene.visual_prompt}"`
    );
    const entitiesInShot = Array.isArray(scene.entities_in_shot) ? scene.entities_in_shot : [];
    if (entitiesInShot.length === 0) {
      pureEnvCount += 1;
    } else if (entitiesInShot.includes('protagonist')) {
      assert.ok(
        scene.visual_prompt.toLowerCase().includes('rabbit'),
        `Scene ${scene.sceneNumber} lost active protagonist lock: "${scene.visual_prompt}"`
      );
    }
    assert.equal(
      /\b(bike|bicycle|handlebars|collage|montage|storyboard|newspaper|posters|billboard)\b/i.test(
        scene.visual_prompt
      ),
      false,
      `Forbidden trigger/conflict word leaked into scene ${scene.sceneNumber}: "${scene.visual_prompt}"`
    );
  }
  assert.ok(pureEnvCount >= 2, `Expected >=2 pure establishing/detail_insert shots without forced hero injection, got ${pureEnvCount}`);

  // Test post-generation continuity validator directly on a buggy draft with bike drift, duplicated saluting, and quoted signs
  const brokenScenes = [
    {
      sceneNumber: 1,
      narration: 'The traveler salutes a tall sign at the corner.',
      visual_prompt:
        'A collage storyboard of a rabbit saluting a bright billboard reading "SLOW DOWN" next to newspaper posters',
      visualDescription:
        'saluting a tall street sign reading "SLOW DOWN" in front of collage of posters',
      cameraMovement: 'Slow Dolly In',
      must_match_lighting: 'warm morning sunlight',
      shot_type: 'subject_medium' as const,
      entities_in_shot: ['protagonist', 'vehicle'],
    },
    {
      sceneNumber: 2,
      narration: 'The traveler salutes again while holding the bicycle handlebars tightly.',
      visual_prompt:
        'Multiple frames of the rabbit saluting while gripping his red bicycle handlebars on the road',
      visualDescription: 'saluting while pedaling the red bike with gleaming handlebars',
      cameraMovement: 'Smooth Tracking Shot',
      must_match_lighting: 'warm morning sunlight',
      shot_type: 'action_wide' as const,
      entities_in_shot: ['protagonist', 'vehicle'],
    },
  ];

  const repaired = validateStoryContinuityAndRepair({
    scenes: brokenScenes,
    storyBible: story_bible,
    globalStyle: global_style,
  });

  assert.ok(repaired.repairsMade.length >= 2, `Expected vehicle + duplicate-beat repairs, got ${JSON.stringify(repaired.repairsMade)}`);
  assert.equal(/\b(bike|bicycle|handlebars|pedaling)\b/i.test(repaired.scenes[1].narration), false);
  assert.equal(/\b(bike|bicycle|handlebars|collage|newspaper|posters)\b/i.test(repaired.scenes[1].visual_prompt), false);
  assert.equal(/SLOW DOWN|collage|storyboard|multiple/i.test(repaired.scenes[0].visual_prompt), false);
  assert.equal(/\bsalut/i.test(repaired.scenes[1].visualDescription || ''), false);
  assert.ok(repaired.scenes[0].visual_prompt.toLowerCase().includes('rabbit'));

  const strippedTriggerText = stripCollageAndTextTriggers(
    'Storyboard collage of posters and "SLOW DOWN" signs in multiple newspaper panels'
  );
  assert.equal(/\b(collage|storyboard|posters|signs|multiple|newspaper)\b/i.test(strippedTriggerText), false);
  assert.equal(strippedTriggerText.includes('SLOW DOWN'), false);

  const builtSingleShot = buildSingleShotVisualPrompt({
    shotType: 'subject_medium',
    entitiesInShot: ['protagonist', 'vehicle'],
    shotFraming: 'Low-angle three-quarter shot',
    action: 'steering smoothly along cliffside road past wildflowers',
    storyBible: story_bible,
    globalStyle: global_style,
  });
  assert.ok(builtSingleShot.split(/\s+/).filter(Boolean).length <= 85);

  const retryPrompt = simplifyVisualPromptForRetry({
    rawPrompt: repaired.scenes[0].visual_prompt,
    storyBible: story_bible,
    globalStyle: global_style,
    shotType: 'subject_medium',
    entitiesInShot: ['protagonist'],
  });
  assert.ok(retryPrompt.split(/\s+/).filter(Boolean).length <= 60);
  assert.ok(retryPrompt.toLowerCase().includes('single continuous full-frame'));
});

test('8. Sci-fi fiction coherence, Scene 1 protagonist name, verbatim outfit/anatomy lock, AI-breaker rewrites, color cue sync, and 2x Ken Burns', async () => {
  const sciFiPrompt =
    'A cinematic sci-fi survival short about Mara, a lone female explorer in a weathered ochre-yellow spacesuit with black chest harness and a round matte-dark visor helmet crossing a basalt alien crater toward a glowing blue signal tower.';

  const orchestrated = await runOrchestrationReasoning({
    title: 'Signal Across the Basalt Crater',
    prompt: sciFiPrompt,
    formatType: 'short_form',
    targetPlatform: 'youtube_shorts',
    visualStyle: 'cinematic',
    aspectRatio: '9:16',
    sceneCountToGenerate: 8,
    targetDurationSec: 55,
    skipLiveApis: true,
  });

  const { story_bible, global_style, scenes } = orchestrated.payload;
  assert.equal(story_bible.is_narrative_fiction, true);
  assert.equal(story_bible.protagonistName, 'Mara');
  assert.ok(
    (story_bible.outfit_lock || '').toLowerCase().includes('ochre-yellow spacesuit'),
    `Expected outfit_lock to preserve spacesuit token, got: "${story_bible.outfit_lock}"`
  );

  // 1) Protagonist name introduced in Scene 1, ZERO productivity quote bleed across all scenes
  assert.ok(
    scenes[0].narration.includes('Mara'),
    `Expected Scene 1 narration to introduce Mara, got: "${scenes[0].narration}"`
  );
  for (const sc of scenes) {
    assert.equal(
      /one\s+(?:deliberate|focused)\s+hour|scattered\s+effort|busy\s+habits|real\s+work\s+begins/i.test(
        sc.narration
      ),
      false,
      `Productivity quote bled into fiction scene ${sc.sceneNumber}: "${sc.narration}"`
    );
    const activeEntities = Array.isArray(sc.entities_in_shot) ? sc.entities_in_shot : [];
    if (activeEntities.includes('protagonist')) {
      assert.ok(
        sc.visual_prompt.toLowerCase().includes('ochre-yellow spacesuit') ||
          sc.visual_prompt.toLowerCase().includes('mara'),
        `Scene ${sc.sceneNumber} dropped active protagonist lock: "${sc.visual_prompt}"`
      );
    }
    assert.equal(
      /\b(black[\s-]and[\s-]white|monochrome|grayscale|greyscale)\b/i.test(sc.visual_prompt),
      false,
      `Monochrome leaked into scene ${sc.sceneNumber}: "${sc.visual_prompt}"`
    );
  }

  // 2) Negative prompt includes universal anatomy, collage & monochrome anti-artifact guardrails
  for (const requiredTerm of [
    'collage',
    'cropped face',
    'floating torso',
    'missing legs',
    'amputated',
    'duplicate person',
    'deformed hands',
    'fused fingers',
    'extra limbs',
    'black and white',
    'monochrome',
    'unrelated text',
  ]) {
    assert.ok(
      ANTI_COLLAGE_NEGATIVE_PROMPT.includes(requiredTerm),
      `Missing anti-artifact term "${requiredTerm}" in ANTI_COLLAGE_NEGATIVE_PROMPT`
    );
  }

  // 3) Continuity validator fixes quote bleed, late Scene 7 name drop, awkward grammar, motif repetition, AI-breaker phrases, and color cue sync
  const defectiveDraft = [
    {
      sceneNumber: 1,
      narration: 'An alone silhouette stands near the dark ridge while she stays alone under the lone sky.',
      visual_prompt:
        'Black and white extreme close-up of a mirror reflection inside her dark helmet visor on a crater ridge',
      visualDescription: 'mirror reflection inside visor in black and white',
      cameraMovement: 'Slow Dolly In',
      must_match_lighting: 'cinematic teal and ochre dusk',
    },
    {
      sceneNumber: 2,
      narration: 'One deliberate hour of calm execution beats a full day of scattered effort.',
      visual_prompt:
        'Extreme macro gloved hand gripping dark jagged rock beside the cliff ledge in monochrome',
      visualDescription: 'extreme macro gloved hand gripping dark rock',
      cameraMovement: 'Slow Dolly Out',
      must_match_lighting: 'cinematic teal and ochre dusk',
    },
    {
      sceneNumber: 3,
      narration: 'Her heartbeat echoes inside the helmet as a faint blue pulse answers from the ridge.',
      visual_prompt: 'Wide shot facing the dark basalt cliff under dim dusk clouds',
      visualDescription: 'wide shot facing basalt cliff',
      cameraMovement: 'Orbital Pan',
      must_match_lighting: 'cinematic teal and ochre dusk',
    },
    {
      sceneNumber: 4,
      narration: 'Her heartbeat pounds again while she catches her breath along the stone floor.',
      visual_prompt: 'Medium shot walking across basalt dust toward the distant tower',
      visualDescription: 'walking across basalt dust',
      cameraMovement: 'Crane Ascending',
      must_match_lighting: 'cinematic teal and ochre dusk',
    },
    {
      sceneNumber: 5,
      narration: 'Mara steadies her breath before crossing the crater rim.',
      visual_prompt: 'Close-up portrait looking toward the glowing horizon',
      visualDescription: 'close-up portrait looking ahead',
      cameraMovement: 'Slow Dolly In',
      must_match_lighting: 'cinematic teal and ochre dusk',
    },
  ];

  const repaired = validateStoryContinuityAndRepair({
    scenes: defectiveDraft,
    storyBible: story_bible,
    globalStyle: global_style,
  });

  // Scene 1 introduces Mara & fixes awkward "alone silhouette" / "alone ... lone"
  assert.ok(
    repaired.scenes[0].narration.includes('Mara'),
    `Scene 1 must introduce Mara when name was dropped late; got: "${repaired.scenes[0].narration}"`
  );
  assert.equal(/\balone\s+silhouette\b/i.test(repaired.scenes[0].narration), false);
  const s1AloneMatches = repaired.scenes[0].narration.match(/\b(alone|lone|lonely)\b/gi) || [];
  assert.ok(s1AloneMatches.length <= 1, `Expected <=1 alone/lone root in Scene 1: "${repaired.scenes[0].narration}"`);

  // Scene 2 kills productivity quote bleed completely
  assert.equal(
    /deliberate\s+hour|scattered\s+effort/i.test(repaired.scenes[1].narration),
    false,
    `Productivity quote was not killed in Scene 2: "${repaired.scenes[1].narration}"`
  );

  // Motifs "heartbeat" and "breath" capped to at most 1 occurrence across the entire video
  const allNarrationJoined = repaired.scenes.map((s) => s.narration).join(' ');
  const heartbeatCount = (allNarrationJoined.match(/\bheartbeats?\b/gi) || []).length;
  const breathCount = (allNarrationJoined.match(/\bbreaths?\b/gi) || []).length;
  assert.ok(heartbeatCount <= 1, `Expected <=1 "heartbeat" across video, got ${heartbeatCount}: "${allNarrationJoined}"`);
  assert.ok(breathCount <= 1, `Expected <=1 "breath" across video, got ${breathCount}: "${allNarrationJoined}"`);

  // AI-breaker visual phrases rewritten & monochrome stripped
  assert.equal(/mirror\s+reflection|reflection\s+inside/i.test(repaired.scenes[0].visual_prompt), false);
  assert.equal(/gloved\s+hand\s+gripping|gripping\s+dark/i.test(repaired.scenes[1].visual_prompt), false);
  assert.equal(/black\s+and\s+white|monochrome/i.test(repaired.scenes[0].visual_prompt), false);
  assert.equal(/black\s+and\s+white|monochrome/i.test(repaired.scenes[1].visual_prompt), false);

  // Narration "blue pulse" in Scene 3 injects explicit cyan-blue light cue in visual_prompt
  assert.ok(
    /cyan-blue\s+light/i.test(repaired.scenes[2].visual_prompt),
    `Expected synced cyan-blue light cue in Scene 3 visual_prompt, got: "${repaired.scenes[2].visual_prompt}"`
  );

  // Composition safeguards: close-up headroom & clean establishing shots without stiff "standing firmly on ground" boilerplate
  const closeUpPrompt = buildSingleShotVisualPrompt({
    shotType: 'subject_closeup',
    entitiesInShot: ['protagonist'],
    shotFraming: 'Close-up portrait',
    action: 'looking toward the distant beacon',
    storyBible: story_bible,
    globalStyle: global_style,
  });
  assert.ok(
    closeUpPrompt.toLowerCase().includes('generous headroom'),
    `Close-up prompt must include headroom safeguard: "${closeUpPrompt}"`
  );
  const wideEstablishingPrompt = buildSingleShotVisualPrompt({
    shotType: 'establishing',
    entitiesInShot: [],
    shotFraming: 'Wide establishing shot',
    action: 'basalt crater valley stretching toward a glowing blue signal tower',
    storyBible: story_bible,
    globalStyle: global_style,
  });
  assert.equal(
    wideEstablishingPrompt.toLowerCase().includes('standing firmly on ground'),
    false,
    `Stiff "standing firmly on ground" boilerplate must be removed: "${wideEstablishingPrompt}"`
  );
  assert.equal(
    wideEstablishingPrompt.toLowerCase().includes('ochre-yellow spacesuit'),
    false,
    `Pure establishing shot with entitiesInShot=[] must NOT inject hero visual_lock: "${wideEstablishingPrompt}"`
  );

  // Direct helper unit checks
  const grammarFix = detectAndFixNarrationRepetitionAndGrammar(
    'An alone silhouette walks alone down a lone ridge.'
  );
  assert.equal(grammarFix.hadIssues, true);
  assert.equal(/\balone\s+silhouette\b/i.test(grammarFix.text), false);

  const breakerVisor = rewriteAiBreakerVisualPhrases(
    'Close-up of a mirror reflection inside her dark helmet visor'
  );
  assert.equal(breakerVisor.wasRewritten, true);
  assert.ok(breakerVisor.text.toLowerCase().includes('over-the-shoulder'));

  const breakerHand = rewriteAiBreakerVisualPhrases(
    'Extreme macro gloved hand gripping dark rock on the ledge'
  );
  assert.equal(breakerHand.wasRewritten, true);
  assert.ok(breakerHand.text.toLowerCase().includes('medium shot'));

  const syncedBlue = syncNarrationColorCuesToVisualPrompt(
    'A soft blue pulse wakes beneath the canyon floor.',
    'Wide shot facing dark crater rock'
  );
  assert.ok(syncedBlue.toLowerCase().includes('soft glowing cyan-blue light'));

  // 4) Ken Burns 2x supersampled motion filter alternates zoom-in, zoom-out, and pans with 1.12x motion range and Lanczos downscale
  const kb0 = buildCameraMotionFilter({
    cameraMovement: 'Slow Dolly In',
    width: 720,
    height: 1280,
    fps: 30,
    durationSec: 6,
    sceneIndex: 0,
    colorGradeFilter: 'eq=contrast=1.05',
    hasTransitions: true,
  });
  const kb1 = buildCameraMotionFilter({
    cameraMovement: 'Slow Dolly In',
    width: 720,
    height: 1280,
    fps: 30,
    durationSec: 6,
    sceneIndex: 1,
    colorGradeFilter: 'eq=contrast=1.05',
    hasTransitions: true,
  });
  const kb2 = buildCameraMotionFilter({
    cameraMovement: 'Slow Dolly In',
    width: 720,
    height: 1280,
    fps: 30,
    durationSec: 6,
    sceneIndex: 2,
    colorGradeFilter: 'eq=contrast=1.05',
    hasTransitions: true,
  });
  assert.ok(kb0.includes('scale=1440:2560:force_original_aspect_ratio=increase:flags=lanczos'), `Expected 2x Lanczos supersampling in Ken Burns filter: ${kb0}`);
  assert.ok(kb0.includes('s=720x1280:fps=30'), `Expected zoompan at output size 720x1280 and 30fps: ${kb0}`);
  assert.equal(kb0.includes('scale=720:1280:flags=lanczos'), false, `Expected no extra downscale pass: ${kb0}`);
  assert.ok(kb0.includes("z='1.00+0.12*"), `Scene 0 should zoom in 1.00->1.12: ${kb0}`);
  assert.ok(kb1.includes("z='1.12-0.12*"), `Scene 1 should alternate zoom out 1.12->1.00: ${kb1}`);
  assert.ok(kb2.includes("z='1.12'") && kb2.includes('0.15+0.70*'), `Scene 2 should alternate horizontal pan at 1.12 base zoom: ${kb2}`);
});

test('9. Production presets: caption styles, explicit Ken Burns directions, hybrid hero routing, per-scene voice controls, and SFX bed compile', async () => {
  const prevEleven = process.env.ELEVENLABS_API_KEY;
  delete process.env.ELEVENLABS_API_KEY;

  try {
    // 1) Caption presets: classic_clean preserved, kinetic highlights active word in amber, bold_creator uppercases, minimal_cinema uses BorderStyle 3 plate
    const sampleSegments = [
      {
        sceneStartSec: 0,
        voiceDelaySec: 0.08,
        voiceDurationSec: 3.2,
        sceneDurationSec: 3.8,
        narrationText: 'Mara crosses the silent ridge toward the glowing beacon.',
      },
    ];
    const classicAss = buildAssSubtitlesDocument({
      width: 720,
      height: 1280,
      aspectRatio: '9:16',
      segments: sampleSegments,
      captionStyle: 'classic_clean',
    });
    assert.ok(classicAss.assContent.includes('BorderStyle') && classicAss.assContent.includes(',1,3.2,1.2,2,'));
    assert.equal(classicAss.assContent.includes('\\c&H0024BFFF&'), false);

    const kineticAss = buildAssSubtitlesDocument({
      width: 720,
      height: 1280,
      aspectRatio: '9:16',
      segments: sampleSegments,
      captionStyle: 'kinetic_word_highlight',
    });
    assert.ok(kineticAss.dialogueCount > classicAss.dialogueCount, 'Kinetic preset should emit per-word highlight events');
    assert.ok(kineticAss.assContent.includes('\\c&H0024BFFF&\\fscx108\\fscy108'));

    const boldAss = buildAssSubtitlesDocument({
      width: 720,
      height: 1280,
      aspectRatio: '9:16',
      segments: sampleSegments,
      captionStyle: 'bold_creator',
    });
    assert.ok(boldAss.assContent.includes('MARA CROSSES'));

    const minimalAss = buildAssSubtitlesDocument({
      width: 720,
      height: 1280,
      aspectRatio: '9:16',
      segments: sampleSegments,
      captionStyle: 'minimal_cinema',
    });
    assert.ok(minimalAss.assContent.includes(',3,8,0,2,'), 'Minimal cinema should use BorderStyle 3 translucent box');

    // 2) Explicit per-scene Ken Burns directions in Video Editor
    const baseFilterArgs = {
      width: 720,
      height: 1280,
      fps: 30,
      durationSec: 5,
      sceneIndex: 0,
      colorGradeFilter: 'eq=contrast=1.04',
      hasTransitions: false,
    };
    const staticFilter = buildCameraMotionFilter({ ...baseFilterArgs, cameraMovement: 'Static Hold' });
    const panLR = buildCameraMotionFilter({ ...baseFilterArgs, cameraMovement: 'Pan Left to Right' });
    const panRL = buildCameraMotionFilter({ ...baseFilterArgs, cameraMovement: 'Pan Right to Left' });
    const tiltUp = buildCameraMotionFilter({ ...baseFilterArgs, cameraMovement: 'Tilt Up' });
    const tiltDown = buildCameraMotionFilter({ ...baseFilterArgs, cameraMovement: 'Tilt Down' });
    const zoomIn = buildCameraMotionFilter({ ...baseFilterArgs, cameraMovement: 'Slow Zoom In' });

    assert.ok(staticFilter.includes("z='1.00'"), `Static Hold must lock zoom to 1.00: ${staticFilter}`);
    assert.ok(panLR.includes('0.15+0.70*'), `Pan Left to Right must pan L->R: ${panLR}`);
    assert.ok(panRL.includes('0.85-0.70*'), `Pan Right to Left must pan R->L: ${panRL}`);
    assert.ok(tiltUp.includes('0.78-0.56*'), `Tilt Up must pan upward: ${tiltUp}`);
    assert.ok(tiltDown.includes('0.22+0.56*'), `Tilt Down must pan downward: ${tiltDown}`);
    assert.ok(zoomIn.includes("z='1.00+0.12*"), `Slow Zoom In must zoom 1.00->1.12: ${zoomIn}`);

    // 3) Hybrid Hero routing marks hook (0), climax (~72%), and final reveal while leaving middle scenes on 2x Ken Burns
    assert.equal(isHybridHeroSceneIndex(0, 8), true);
    assert.equal(isHybridHeroSceneIndex(2, 8), false);
    assert.equal(isHybridHeroSceneIndex(3, 8), false);
    assert.equal(isHybridHeroSceneIndex(5, 8), true);
    assert.equal(isHybridHeroSceneIndex(7, 8), true);

    // 4) Per-scene audio control clamping & Autopilot spec normalization
    const clampedCtrl = normalizeSceneAudioControl({ voicePace: 2.5, pauseAfterSec: 0.01, voiceEnergy: 'energetic' });
    assert.equal(clampedCtrl.voicePace, 1.0);
    assert.equal(clampedCtrl.pauseAfterSec, 0.35);
    assert.equal(clampedCtrl.voiceEnergy, 'energetic');

    const validCtrl = normalizeSceneAudioControl({ voicePace: 1.12, pauseAfterSec: 0.65, voiceEnergy: 'calm' });
    assert.equal(validCtrl.voicePace, 1.12);
    assert.equal(validCtrl.pauseAfterSec, 0.65);
    assert.equal(validCtrl.voiceEnergy, 'calm');

    const spec = buildAutopilotProductionSpec(
      'Sci-fi survival short about Mara crossing a basalt crater toward a glowing blue signal tower',
      {
        captionStyle: 'kinetic_word_highlight',
        audioBedPreset: 'sci_fi_tension',
        sceneMotionMode: 'ken_burns_2x',
      }
    );
    assert.equal(spec.captionStyle, 'kinetic_word_highlight');
    assert.equal(spec.audioBedPreset, 'sci_fi_tension');
    assert.equal(spec.sceneMotionMode, 'ken_burns_2x');

    // 5) Real 2-scene FFmpeg compile with kinetic captions + cinematic pulse/whoosh bed + per-scene pace/pause/energy + Pan Right to Left
    const v1 = await generateVoiceoverNarration({
      text: 'Mara checks the glowing beacon pulsing across the dark basalt crater.',
      durationSec: 4.0,
    });
    const v2 = await generateVoiceoverNarration({
      text: 'One steady step forward brings the silent tower into clear focus.',
      durationSec: 4.0,
    });

    const compiled = await compileRealMp4MasterFromScenes({
      scenes: [
        {
          sceneNumber: 1,
          title: 'Crater Signal',
          durationSec: 5,
          exactDurationSec: 4.5,
          narrationText: v1.sanitizedText,
          cameraMovement: 'Pan Right to Left',
          transitionType: 'Crossfade',
          imageUrl: '/assets/images/scene_cyberpunk_laboratory_1796698003884.jpg',
          audioClipUrl: v1.audioDataUrl,
          voicePace: 1.1,
          pauseAfterSec: 0.5,
          voiceEnergy: 'energetic',
        },
        {
          sceneNumber: 2,
          title: 'Tower Reveal',
          durationSec: 5,
          exactDurationSec: 4.5,
          narrationText: v2.sanitizedText,
          cameraMovement: 'Tilt Up',
          transitionType: 'Crossfade',
          imageUrl: '/assets/images/scene_oceanic_observatory_1796698006023.jpg',
          audioClipUrl: v2.audioDataUrl,
          voicePace: 0.92,
          pauseAfterSec: 0.6,
          voiceEnergy: 'calm',
        },
      ],
      aspectRatio: '9:16',
      resolution: '720p',
      fps: 30,
      enableMusicBed: true,
      burnSubtitles: true,
      captionStyle: 'kinetic_word_highlight',
      audioBedPreset: 'cinematic_pulse',
    });

    assert.equal(compiled.qaReport.passed, true, `Preset render QA flagged: ${compiled.qaReport.flags.join('; ')}`);
    assert.equal(compiled.videoCodec, 'h264');
    assert.equal(compiled.audioCodec, 'aac');
    assert.ok(compiled.subtitlesAssContent?.includes('\\c&H0024BFFF&'));
  } finally {
    if (prevEleven !== undefined) process.env.ELEVENLABS_API_KEY = prevEleven;
  }
});

test('10. Character Cast Cards, Next Episode chaining, Channel Presets, Retention/Hook swaps, Publishing Diagnostics, Burned Cover JPG, and ZIP Kit', async () => {
  // 1) Character Cast Card normalization, prompt lock injection, and Episode N+1 chaining
  const card = normalizeCharacterCastCard({
    name: 'Mara',
    role: 'Deep-Space Explorer',
    outfitLock: 'weathered ochre-yellow spacesuit with black chest harness and round matte-dark visor helmet',
    worldSetting: 'misty basalt crater with glowing cyan beacon towers',
    colorGrade: 'cinematic teal dusk and warm amber rim lighting',
  });
  assert.ok(card);
  assert.equal(card.name, 'Mara');

  const lockedPrompt = injectCastLockIntoPrompt('She approaches the pulsing beacon ridge.', card, 2);
  assert.ok(lockedPrompt.includes('Episode 2 continuation featuring Mara'));
  assert.ok(lockedPrompt.includes('weathered ochre-yellow spacesuit'));
  assert.equal(injectCastLockIntoPrompt('Standalone scene prompt.', null), 'Standalone scene prompt.');

  const nextEp = buildNextEpisodeDraft({
    previousProjectId: 42,
    previousTitle: 'Signal Across the Basalt Crater',
    previousPrompt: 'Mara discovers the buried cyan signal tower.',
    previousLastNarration: 'The tower gate slides open into an endless glowing cavern.',
    existingCard: card,
  });
  assert.equal(nextEp.episodeNumber, 2);
  assert.ok(nextEp.nextTitle.includes('Episode 2'));
  assert.ok(nextEp.nextPrompt.includes('Mara'));
  assert.ok(nextEp.nextPrompt.includes('weathered ochre-yellow spacesuit'));

  // 2) Channel Preset normalization & brandKit extraction
  const preset = normalizeChannelPresetBundle({
    name: 'Sci-Fi Shorts Master',
    formatMode: 'short_form',
    aspectOverride: '9:16',
    sceneMotionMode: 'hybrid_hero',
    captionStyle: 'kinetic_word_highlight',
    audioBedPreset: 'sci_fi_tension',
    characterCardId: card.id,
  });
  assert.ok(preset);
  const extracted = extractStudioLibraryFromBrandKit({
    characterCastLibrary: [card],
    channelPresets: [preset],
  });
  assert.equal(extracted.characterCastLibrary.length, 1);
  assert.equal(extracted.channelPresets.length, 1);
  assert.equal(extracted.channelPresets[0].captionStyle, 'kinetic_word_highlight');

  // 3) Retention Scorecard + 3 Alternate Hook Swaps
  const retention = analyzeScriptRetention({
    title: 'Signal Across the Basalt Crater',
    targetDurationSec: 30,
    aspectRatio: '9:16',
    scenes: [
      {
        sceneNumber: 1,
        narrationText: 'Mara hears an impossible warning pulse beneath the dark crater floor.',
        durationSec: 5,
        imageUrl: '/assets/images/scene_cyberpunk_laboratory_1796698003884.jpg',
        cameraMovement: 'Slow Dolly In',
      },
      {
        sceneNumber: 2,
        narrationText: 'Every step forward shakes loose silver dust from the ancient ridge.',
        durationSec: 5,
        imageUrl: '/assets/images/scene_oceanic_observatory_1796698006023.jpg',
        cameraMovement: 'Pan Left to Right',
      },
    ],
  });
  assert.ok(retention.overallScore >= 75 && retention.overallScore <= 100);
  assert.equal(retention.alternateHooks.length, 3);
  assert.ok(retention.alternateHooks[0].text.includes('Mara'));

  // 4) Publishing failure auto-diagnostics
  const oauthDiag = diagnosePublishingJobFailure({
    platform: 'YouTube Shorts',
    status: 'blocked_oauth',
    errorMessage: '401 invalid_grant token expired',
  });
  assert.equal(oauthDiag?.category, 'oauth_expired');
  assert.equal(oauthDiag?.fixAction, 'reconnect_youtube');

  const gateDiag = diagnosePublishingJobFailure({
    platform: 'TikTok',
    status: 'failed',
    errorMessage: 'Blocked by quality gate: Scene #2 missing image',
  });
  assert.equal(gateDiag?.category, 'quality_gate');
  assert.equal(gateDiag?.fixAction, 'open_editor');

  // 5) Real FFmpeg burned click-ready thumbnail cover JPG + SRT + standard ZIP archive verification
  const heroSrc = path.join(
    process.cwd(),
    'public',
    'assets',
    'images',
    'scene_cyberpunk_laboratory_1796698003884.jpg'
  );
  const coverJpg = await burnThumbnailCoverJpg({
    sourceImagePath: heroSrc,
    titleText: 'THE SIGNAL AWOKE',
    badgeText: 'EPISODE 1',
    aspectRatio: '16:9',
  });
  assert.ok(coverJpg.byteLength > 8000, `Expected real JPEG cover > 8KB, got ${coverJpg.byteLength}`);
  assert.equal(coverJpg[0], 0xff);
  assert.equal(coverJpg[1], 0xd8);

  const srt = buildSrtFromScenes([
    { sceneNumber: 1, narrationText: 'Mara crosses the crater ridge.', durationSec: 4 },
    { sceneNumber: 2, narrationText: 'A cyan beacon answers from the mist.', durationSec: 5 },
  ]);
  assert.ok(srt.includes('00:00:00,080 -->'));
  assert.ok(srt.includes('Mara crosses the crater ridge.'));

  const zipBuf = buildZipArchive([
    { name: 'thumbnail_cover.jpg', data: coverJpg },
    { name: 'captions.srt', data: Buffer.from(srt, 'utf8') },
    { name: 'publishing_metadata.txt', data: Buffer.from('Title A: The Signal Awoke\n', 'utf8') },
  ]);
  // Verify ZIP local header signature PK\x03\x04 and EOCD signature PK\x05\x06
  assert.equal(zipBuf.readUInt32LE(0), 0x04034b50);
  assert.equal(zipBuf.readUInt32LE(zipBuf.length - 22), 0x06054b50);
  assert.ok(zipBuf.includes(Buffer.from('thumbnail_cover.jpg')));
  assert.ok(zipBuf.includes(Buffer.from('captions.srt')));
  assert.ok(zipBuf.includes(Buffer.from('publishing_metadata.txt')));
});




test('E2E A. Devotional essay uses stock video with AI stills and no invented lead or top keyword banners', async () => {
  const devotionalClassification = classifyPromptGenreAndMediaStrategy({
    title: 'A Devotional Reflection on Patience',
    prompt: 'Create a grounded real-world devotional essay about patience, prayer, and finding steadiness during ordinary daily life. Use authentic live-action nature, community, and everyday-life footage; do not invent a fictional protagonist.',
    visualStyle: 'cinematic live-action film photography',
  });
  assert.equal(devotionalClassification.mode, 'cinematic_essay');
  assert.equal(devotionalClassification.media_strategy, 'stock_plus_ai');
  const result = await runOrchestrationReasoning({
    title: 'A Devotional Reflection on Patience',
    prompt: 'Create a grounded real-world devotional essay about patience, prayer, and finding steadiness during ordinary daily life. Use authentic live-action nature, community, and everyday-life footage; do not invent a fictional protagonist.',
    formatType: 'short_form',
    targetDurationSec: 60,
    aspectRatio: '9:16',
    visualStyle: 'cinematic live-action film photography',
    targetPlatform: 'YouTube Shorts',
    sceneCountToGenerate: 9,
    skipLiveApis: true,
  });
  const bible = result.payload.story_bible;
  const scenes = result.payload.scenes;
  assert.equal(bible.media_strategy, 'stock_plus_ai');
  assert.equal(bible.mode, 'cinematic_essay');
  assert.equal(bible.protagonistName, null);
  assert.equal(bible.protagonist, '');
  assert.equal(bible.is_stylized_fiction, false);
  assert.ok(scenes.filter((scene) => scene.shot_type === 'establishing' || scene.shot_type === 'detail_insert').length >= 3);
  assert.ok(scenes.every((scene) => !scene.textOverlay), 'No forehead-covering keyword overlays should be generated.');
  assert.ok(scenes.every((scene) => !scene.entities_in_shot?.length || scene.entities_in_shot.every((name) => bible.entities.some((entity) => entity.name === name))));
  const routing = planSmartMixedVideoScenes({
    sceneCount: scenes.length,
    prompt: 'Create a grounded real-world devotional essay about patience, prayer, and ordinary daily life; do not invent a fictional protagonist.',
    title: 'A Devotional Reflection on Patience',
    visualStyle: 'cinematic live-action film photography',
    available: { cloudflareAi: true, leonardo: true, pexels: true, videogen: true, everypixel: true },
  });
  assert.equal(routing.mediaStrategy, 'stock_plus_ai');
  assert.equal(routing.lockedImageEngine, 'cloudflare_workers_ai');
  assert.equal(routing.failoverImageEngines.length, 0);
  assert.equal(Object.hasOwn(routing.imageProviderCounts, 'pexels_photo'), false);
  assert.equal(routing.imageProviderCounts.cloudflare_workers_ai, scenes.length);
});




test('E2E B. Narrative fiction stays AI-only with one locked style, safe portrait dimensions, and no stock fallbacks', async () => {
  const prompt = 'Create a 60-second science-fiction story about a stranded pilot discovering a signal beneath the ice on Europa.';
  const classification = classifyPromptGenreAndMediaStrategy({
    title: 'Signal Beneath Europa',
    prompt,
    visualStyle: 'cinematic 3D animated film',
  });
  assert.equal(classification.mode, 'narrative_fiction');
  assert.equal(classification.media_strategy, 'ai_only');

  const result = await runOrchestrationReasoning({
    title: 'Signal Beneath Europa',
    prompt,
    formatType: 'short_form',
    targetDurationSec: 60,
    aspectRatio: '9:16',
    visualStyle: 'cinematic 3D animated film',
    targetPlatform: 'YouTube Shorts',
    sceneCountToGenerate: 10,
    skipLiveApis: true,
  });
  const bible = result.payload.story_bible;
  const scenes = result.payload.scenes;
  assert.equal(bible.media_strategy, 'ai_only');
  assert.ok(bible.protagonistName, 'Fiction requires a named lead.');
  assert.equal(bible.is_stylized_fiction, true);
  assert.match(bible.canonical_visual_style, /3D animated film still/);
  assert.deepEqual(getSafeAiImageDimensions('9:16'), { width: 576, height: 1024 });
  assert.ok(scenes.every((scene) => scene.visual_prompt.includes('3D animated film still')));
  assert.ok(scenes.every((scene) => !/full body visible/i.test(scene.visual_prompt)));
  assert.ok(scenes.every((scene) => !scene.textOverlay));

  const routing = planSmartMixedVideoScenes({
    sceneCount: scenes.length,
    mediaStrategy: bible.media_strategy,
    prompt,
    title: 'Signal Beneath Europa',
    visualStyle: 'cinematic 3D animated film',
    available: { cloudflareAi: true, leonardo: true, pexels: true, videogen: true, everypixel: true },
  });
  assert.equal(routing.lockedImageEngine, 'cloudflare_workers_ai');
  assert.equal(routing.lockedVideoEngine, 'ffmpeg_motion');
  assert.equal(routing.failoverImageEngines.length, 0);
  assert.equal(routing.failoverVideoEngines.length, 0);
  assert.equal(routing.imageProviderCounts.cloudflare_workers_ai, scenes.length);
  assert.equal(Object.hasOwn(routing.imageProviderCounts, 'pexels_photo'), false);
  assert.equal(routing.providerCounts.ffmpeg_motion, scenes.length);
  assert.ok(calculateTargetWordRange(60, scenes.length).maxTotalWords <= 135);
  assert.ok(ANTI_COLLAGE_NEGATIVE_PROMPT.includes('stacked bodies'));
  assert.ok(ANTI_COLLAGE_NEGATIVE_PROMPT.includes('double head'));
});



test('AI image QA safety: portrait generation dimensions and vision verdicts fail closed', () => {
  assert.deepEqual(getSafeAiImageDimensions('9:16'), { width: 576, height: 1024 });
  assert.equal(getSafeAiImageDimensions('9:16').height, 1024);
  assert.deepEqual(getSafeAiImageDimensions('4:5'), { width: 768, height: 960 });
  assert.deepEqual(getSafeAiImageDimensions('16:9'), { width: 1024, height: 576 });
  const sceneAndStyleMatch =
    '{"isCollageOrGrid":false,"hasFloatingLogoOrText":false,"hasDuplicateHero":false,"isSceneRelevant":true,"isStyleConsistent":true}';
  assert.equal(evaluateVisionQaDescription('not json').passed, false);
  assert.equal(evaluateVisionQaDescription(sceneAndStyleMatch, { requireStyle: true }).passed, true);
  assert.equal(
    evaluateVisionQaDescription(
      '{"isCollageOrGrid":false,"hasFloatingLogoOrText":false,"hasDuplicateHero":false,"isSceneRelevant":true}',
      { requireStyle: true }
    ).passed,
    false
  );
  assert.equal(
    evaluateVisionQaDescription(
      '{"isCollageOrGrid":false,"hasFloatingLogoOrText":false,"hasDuplicateHero":false,"isSceneRelevant":true,"isStyleConsistent":false}',
      { requireStyle: true }
    ).passed,
    false
  );
});

test('Cloudflare vision QA uses the supported Moondream query schema', () => {
  const dataUri = 'data:image/png;base64,aGVsbG8=';
  const request = buildCloudflareVisionQaRequest({
    dataUri,
    protagonistHint: 'the lighthouse keeper',
    expectedScenePrompt: 'A lighthouse keeper stands on a stormy cliff.',
    narrationText: 'The keeper watches the storm.',
    expectedStyle: 'cinematic 35mm film photography',
  });

  assert.equal(CLOUDFLARE_VISION_QA_MODEL_ID, '@cf/moondream/moondream3.1-9B-A2B');
  assert.equal(request.task, 'query');
  assert.equal(request.image, dataUri);
  assert.equal(request.reasoning, false);
  assert.equal(request.max_tokens, 512);
  assert.equal(request.stream, false);
  assert.match(request.question, /A lighthouse keeper stands on a stormy cliff/);
  assert.match(request.question, /The keeper watches the storm/);
  assert.match(request.question, /duplicate the lighthouse keeper/);
  assert.match(request.question, /cinematic 35mm film photography/);
  assert.equal(
    extractCloudflareVisionQaAnswer({ result: { answer: '  {"isSceneRelevant":true}  ' } }),
    '{"isSceneRelevant":true}'
  );
  assert.equal(extractCloudflareVisionQaAnswer({ result: { response: 'fallback answer' } }), 'fallback answer');
  const strictRetry = buildCloudflareVisionQaRequest({
    dataUri,
    expectedScenePrompt: 'A lighthouse keeper stands on a stormy cliff.',
  }, { strictFormat: true });
  assert.equal(strictRetry.max_tokens, 512);
  assert.match(strictRetry.question, /Output exactly one JSON object/);
  assert.equal(
    extractFirstVisionQaJsonObject('Here is the result: ```json\n{"isSceneRelevant":true,"reason":"brace } inside string"}\n```'),
    '{"isSceneRelevant":true,"reason":"brace } inside string"}'
  );
  assert.equal(extractFirstVisionQaJsonObject('No machine-readable verdict was returned.'), null);
  assert.equal(extractFirstVisionQaJsonObject('{"partial":true'), null);
});

test('Vision QA fails closed unless the model explicitly confirms scene relevance', () => {
  const accepted = evaluateVisionQaDescription(
    '{"isCollageOrGrid":false,"hasFloatingLogoOrText":false,"hasDuplicateHero":false,"isSceneRelevant":true,"isStyleConsistent":true,"detectedSubjects":"a climber on a ridge"}'
  );
  assert.equal(accepted.passed, true);

  for (const invalid of [
    '',
    'not json',
    '{"isCollageOrGrid":false,"hasFloatingLogoOrText":false,"hasDuplicateHero":false}',
    '{"isCollageOrGrid":false,"hasFloatingLogoOrText":false,"isSceneRelevant":true}',
    '{"isCollageOrGrid":false,"hasFloatingLogoOrText":false,"hasDuplicateHero":false,"isSceneRelevant":false,"reason":"unrelated football match"}',
    '{"isCollageOrGrid":true,"hasFloatingLogoOrText":false,"hasDuplicateHero":false,"isSceneRelevant":true}',
    '{"isCollageOrGrid":false,"hasFloatingLogoOrText":true,"hasDuplicateHero":false,"isSceneRelevant":true}',
    '{"isCollageOrGrid":false,"hasFloatingLogoOrText":false,"hasDuplicateHero":true,"isSceneRelevant":true}',
  ]) {
    assert.equal(evaluateVisionQaDescription(invalid).passed, false, `Expected rejection for: ${invalid}`);
  }
});
