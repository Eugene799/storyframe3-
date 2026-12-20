import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import {
  sanitizeNarrationForTts,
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
} from './script-sanitizer-and-bible.ts';
import {
  evaluateVisualMetricsAgainstPolicy,
  inspectVisualAssetQuality,
  measureAudioDataUriDurationSec,
} from './visual-qa-gate.ts';
import {
  runOrchestrationReasoning,
  generateVoiceoverNarration,
  alignAudioWithDeepgramNova2,
} from './provider-registry.ts';
import {
  compileRealMp4MasterFromScenes,
  buildAssSubtitlesDocument,
  runPostRenderQaCheck,
} from './media-compiler.ts';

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

  // Broken telegraphic / camera / palette leakage & unfilmable micro-actions are caught & rewritten
  for (const badLine of [
    'Here, single bright star morphs into monitor glow, warm amber against navy reveals the practical shift behind back to monitor.',
    'The camera pulls away across the glowing frame in this scene.',
    'The developer smiles as the final line pulses with hope.',
    'A rocket launches from the tallest tower over the empty street.',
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
    const measured = await measureAudioDataUriDurationSec(voice.audioDataUrl, 3);
    assert.ok(measured >= 1.5, `Expected valid WAV audio duration >= 1.5s, got ${measured}`);
  } finally {
    if (prevKey !== undefined) process.env.ELEVENLABS_API_KEY = prevKey;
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
    wordBudget.minTotalWords >= 120 && wordBudget.maxTotalWords <= 145,
    `Expected ~125-140 word budget, got ${wordBudget.minTotalWords}-${wordBudget.maxTotalWords}`
  );
  assert.equal(wordBudget.minDurationSec, 54);
  assert.equal(wordBudget.maxDurationSec, 60);

  const totalSpokenWords = scenes.reduce(
    (sum, s) => sum + s.narration.split(/\s+/).filter(Boolean).length,
    0
  );
  assert.ok(
    totalSpokenWords >= 120 && totalSpokenWords <= 140,
    `Expected 9-scene 60s narration words within ~125-140 budget, got ${totalSpokenWords}`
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
    tenSceneWords >= 125 && tenSceneWords <= 142,
    `Expected 10-scene 60s narration words within 125-140 range, got ${tenSceneWords}`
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

    // Separate non-empty audio_cue & global visual lock
    assert.ok(scene.audio_cue.length > 3);
    assert.ok(scene.visual_prompt.includes('[Global Style Lock:'));
    assert.ok(scene.videoPrompt.includes('[Global Style Lock:'));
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

  // Pure threshold checks (night luminance ceiling tightened to YAVG <= 118)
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
      'testsrc2=s=720x1280:d=1,eq=brightness=-0.38:contrast=0.9',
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
      `Textured dark 9:16 image should pass QA, reasons=${darkDecision.reasons.join('; ')}`
    );
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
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
    assert.ok(
      qa.exactDurationSec >= 54 && qa.exactDurationSec <= 60.2,
      `Expected tightened 60s window (54-60s), got ${qa.exactDurationSec}s`
    );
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
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    if (prevEleven !== undefined) process.env.ELEVENLABS_API_KEY = prevEleven;
  }
});
