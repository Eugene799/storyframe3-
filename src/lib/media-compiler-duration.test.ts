import assert from 'node:assert/strict';
import test from 'node:test';
import {
  compileRealMp4MasterFromScenes as compileRender,
  extendSceneDurations as extendRender,
  fitSceneDurationsToBudget as fitRender,
} from './media-compiler.ts';
import {
  compileRealMp4MasterFromScenes as compileCloudflare,
  extendSceneDurations as extendCloudflare,
  fitSceneDurationsToBudget as fitCloudflare,
} from '../../cloudflare/renderer-poc/container/compiler/media-compiler.ts';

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

test('rejects an oversized narrated timeline before encoding scenes', {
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
      /Assembled timeline exceeds production duration cap \(58\.5s\): 62s/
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
