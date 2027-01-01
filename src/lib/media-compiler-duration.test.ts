import assert from 'node:assert/strict';
import test from 'node:test';
import {
  compileRealMp4MasterFromScenes as compileRender,
  extendSceneDurations as extendRender,
  fitSceneDurationsToBudget as fitRender,
  resolveOutputDimensions,
} from './media-compiler.ts';
import {
  compileRealMp4MasterFromScenes as compileCloudflare,
  extendSceneDurations as extendCloudflare,
  fitSceneDurationsToBudget as fitCloudflare,
} from '../../cloudflare/renderer-poc/container/compiler/media-compiler.ts';

test('resolves exact 4:5 output dimensions instead of falling back to landscape', () => {
  assert.deepEqual(resolveOutputDimensions('4:5', '1080p', 4), { width: 1080, height: 1350 });
  assert.deepEqual(resolveOutputDimensions('4:5', '720p', 12), { width: 720, height: 900 });
  assert.deepEqual(resolveOutputDimensions('9:16', '720p', 12), { width: 720, height: 1280 });
  assert.deepEqual(resolveOutputDimensions('16:9', '720p', 12), { width: 1280, height: 720 });
});

function wavDataUrl(seconds: number): string {
  const sampleRate = 8000;
  const samples = sampleRate * seconds;
  const wav = Buffer.alloc(44 + samples * 2);
  wav.write('RIFF', 0);
  wav.writeUInt32LE(36 + samples * 2, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(sampleRate, 24);
  wav.writeUInt32LE(sampleRate * 2, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(samples * 2, 40);
  return `data:audio/wav;base64,${wav.toString('base64')}`;
}

test('rejects an oversized narrated timeline when post-voice padding cannot fit', {
  timeout: 240_000,
}, async () => {
  const audioClipUrl = wavDataUrl(6);
  const scenes = Array.from({ length: 10 }, (_, i) => ({
    sceneNumber: i + 1,
    title: `Scene ${i + 1}`,
    durationSec: 6,
    cameraMovement: 'Slow Dolly In',
    audioClipUrl,
  }));
  for (const compile of [compileRender, compileCloudflare]) {
    await assert.rejects(
      compile({ scenes, targetDurationSec: 60, outputMode: 'file' }),
      /Cannot fit the requested duration while preserving voiced narration/
    );
  }
});

test('fits a production duration cap by trimming only post-voice padding', () => {
  for (const fit of [fitRender, fitCloudflare]) {
    const segments = [
      { dur: 6.35, voiceDurationSec: 6, hasProbedAudio: true },
      { dur: 6.35, voiceDurationSec: 6, hasProbedAudio: true },
    ];
    fit({ segments, crossfadeSec: 0, voiceDelaySec: 0.08, maximumOutputDurationSec: 12.5 });
    assert.equal(segments.reduce((sum, segment) => sum + segment.dur, 0), 12.5);
    assert.ok(segments.every((segment) => segment.dur >= 0.08 + segment.voiceDurationSec + 0.12));
  }
});

test('silent intervening scenes reduce the preceding voice extension budget', () => {
  for (const extend of [extendRender, extendCloudflare]) {
    for (const crossfadeSec of [0, 0.25]) {
      const voiced = () => ({
        dur: 2.35, voiceDurationSec: 2, hasProbedAudio: true,
        maxPerScene: 25, videoFilePath: null,
      });
      const segments = [
        voiced(),
        { ...voiced(), dur: 2, voiceDurationSec: 0, hasProbedAudio: false },
        voiced(),
      ];
      const minimumOutputDurationSec = 8 * 0.87;
      extend({ segments, crossfadeSec, voiceDelaySec: 0.08, minimumOutputDurationSec, enableMusicBed: false });
      const gap = segments[0].dur - 0.08 - 2 + segments[1].dur + 0.08 - 2 * crossfadeSec;
      const originalGap = 2.35 - 0.08 - 2 + 2 + 0.08 - 2 * crossfadeSec;
      assert.ok(gap <= Math.max(2.2, originalGap), `gap=${gap}`);
      assert.ok(segments[2].dur > 2.35, 'extension should move to a later scene');
    }
  }
});

test('exactly reachable static scene limits retain every millisecond', () => {
  for (const extend of [extendRender, extendCloudflare]) {
    const segments = Array.from({ length: 9 }, () => ({
      dur: 1.81, voiceDurationSec: 0, hasProbedAudio: false, maxPerScene: 25,
      cameraMovement: 'Static Hold', videoFilePath: null,
    }));
    extend({ segments, crossfadeSec: 0, voiceDelaySec: 0.08, minimumOutputDurationSec: 63, enableMusicBed: true });
    assert.deepEqual(segments.map((segment) => segment.dur), Array(9).fill(7));
  }
});

test('crossfade fitting reserves voiced scene tail and rejects insufficient budget', () => {
  for (const fit of [fitRender, fitCloudflare]) {
    const segments = [
      { dur: 6.35, voiceDurationSec: 6, hasProbedAudio: true },
      { dur: 6.35, voiceDurationSec: 6, hasProbedAudio: true },
    ];
    assert.throws(
      () => fit({ segments, crossfadeSec: 0.25, voiceDelaySec: 0.08, maximumOutputDurationSec: 12.15 }),
      /preserving voiced narration/
    );
  }

  for (const fit of [fitRender, fitCloudflare]) {
    const segments = [{ dur: 2, voiceDurationSec: 1.8, hasProbedAudio: true }];
    assert.throws(
      () => fit({ segments, crossfadeSec: 0.25, voiceDelaySec: 0.08, maximumOutputDurationSec: 1 }),
      /preserving voiced narration/
    );
    assert.equal(segments[0].dur, 2);
  }
});

test('trimming unvoiced scenes reduces synthetic voice span but preserves pause', () => {
  for (const fit of [fitRender, fitCloudflare]) {
    const segments = [{ dur: 8, voiceDurationSec: 5.07, hasProbedAudio: false }];
    fit({ segments, crossfadeSec: 0.25, voiceDelaySec: 0.08, maximumOutputDurationSec: 6 });
    assert.equal(segments[0].dur, 6);
    assert.equal(segments[0].voiceDurationSec, 3.07);
  }
});

test('rejects oversized pace-adjusted narration before clamping', {
  timeout: 240_000,
}, async () => {
  const scenes = [{
    sceneNumber: 1,
    title: 'Too long',
    durationSec: 30,
    cameraMovement: 'Slow',
    audioClipUrl: wavDataUrl(30),
  }];
  for (const compile of [compileRender, compileCloudflare]) {
    await assert.rejects(
      compile({ scenes, outputMode: 'file' }),
      /Narration cannot fit scene 1 within the 25s cap/
    );
  }
});

test('rejects supplied audio whose duration is unknown', {
  timeout: 240_000,
}, async () => {
  const scene = {
    sceneNumber: 1,
    title: 'Unknown audio',
    durationSec: 4,
    cameraMovement: 'Slow',
    audioClipUrl: 'data:audio/wav;base64,SGVsbG8=',
  };
  for (const compile of [compileRender, compileCloudflare]) {
    await assert.rejects(
      compile({ scenes: [scene], outputMode: 'file' }),
      /Supplied audio duration could not be probed/
    );
  }
});

test('rejects optimistic duration infeasibility before visual preparation', {
  timeout: 240_000,
}, async () => {
  const scenes = Array.from({ length: 32 }, (_, i) => ({
    sceneNumber: i + 1,
    title: `Scene ${i + 1}`,
    durationSec: 25,
    cameraMovement: 'Slow',
  }));
  for (const compile of [compileRender, compileCloudflare]) {
    await assert.rejects(
      compile({ scenes, targetDurationSec: 900, outputMode: 'file' }),
      /optimistic scene bound/
    );
  }
});
