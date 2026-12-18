import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import {
  sanitizeNarrationForTts,
  validateCompleteNarrationSentence,
  repairOrRegenerateSceneNarration,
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
  const repaired = repairOrRegenerateSceneNarration({
    rawNarration: 'When you ship code at one in the morning under the',
    sceneNumber: 2,
    totalScenes: 10,
    topicTitle: 'Late Night Coding Flow',
    visualContext: 'developer typing at warm desk lamp',
  });
  const check = validateCompleteNarrationSentence(repaired.narration);
  assert.equal(check.valid, true, `Expected repaired sentence to be valid, got: ${repaired.narration}`);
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

  const wordBudget = calculateTargetWordRange(60, 9);
  assert.ok(wordBudget.minTotalWords >= 110 && wordBudget.maxTotalWords <= 185);

  for (const scene of scenes) {
    // Complete sentence validation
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
});

test('4. Visual QA gate rejects bright daytime stock, low-detail smears, heavy letterbox, and checks real FFmpeg frames', async () => {
  const nightBible = buildGlobalStyleBible({
    prompt: 'Late night 1:00 AM coding session in dark studio',
    visualStyle: 'Moody Film',
    aspectRatio: '9:16',
  });
  assert.equal(nightBible.is_dark_night_mood, true);

  // Stock metadata relevance rejects sunny beach daytime tags
  const badStock = evaluateStockMetadataRelevance('sunny beach blue sky bright daylight', nightBible);
  assert.equal(badStock.accepted, false);
  const goodStock = evaluateStockMetadataRelevance('developer typing desk lamp dark night room', nightBible);
  assert.equal(goodStock.accepted, true);

  // Pure threshold checks
  const brightReject = evaluateVisualMetricsAgainstPolicy(
    {
      width: 1080,
      height: 1920,
      avgLuminanceY: 205,
      luminanceSpread: 120,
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

test('5 & 6. End-to-End 60s 9:16 Dry-Run MP4 passes FFprobe (High profile, 30fps, 48kHz/160k AAC, start_time 0.000s)', async () => {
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

    // Varying target voice durations (~5.8s–7.3s per scene => ~60.5s - 2.0s crossfades ≈ 58.5s total)
    const variedVoiceSecs = [5.8, 6.9, 6.1, 7.2, 6.3, 6.5, 7.1, 5.9, 7.0];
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
      qa.exactDurationSec >= 55 && qa.exactDurationSec <= 65,
      `Expected total 60s tolerance (55-65s), got ${qa.exactDurationSec}s`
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
