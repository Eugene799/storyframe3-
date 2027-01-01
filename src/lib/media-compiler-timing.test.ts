import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import path from 'node:path';
import { compileRealMp4MasterFromScenes as compileLocal } from './media-compiler.ts';
import { compileRealMp4MasterFromScenes as compileContainer } from '../../cloudflare/renderer-poc/container/compiler/media-compiler.ts';
import { inspectVisualAssetQuality } from './visual-qa-gate.ts';

const execFileAsync = promisify(execFile);

test('static hold extension depends on the accepted visual, not the clip URL', {
  timeout: 240_000,
}, async () => {
  const dir = await fs.mkdtemp(path.join(process.cwd(), 'media-timing-test-'));
  try {
    const clip = path.join(dir, 'clip.mp4');
    const staticClip = path.join(dir, 'static-clip.mp4');
    const rejectedClip = path.join(dir, 'rejected.mp4');
    const audio = path.join(dir, 'audio.wav');
    const imagePath = path.join(process.cwd(), 'public', 'assets', 'images', 'scene_alpine_expedition_1796698005532.jpg');
    await execFileAsync('ffmpeg', ['-y', '-loglevel', 'error', '-loop', '1', '-i',
      imagePath,
      '-vf', "scale=400:400:force_original_aspect_ratio=increase,crop=320:320:x='40+20*sin(t)':y=40",
      '-t', '1', '-r', '5', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', clip]);
    await execFileAsync('ffmpeg', ['-y', '-loglevel', 'error', '-loop', '1', '-i',
      imagePath,
      '-vf', 'scale=320:320:force_original_aspect_ratio=increase,crop=320:320',
      '-t', '1', '-r', '5', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', staticClip]);
    await execFileAsync('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i',
      'testsrc2=size=160x160:rate=5:duration=1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', rejectedClip]);
    await execFileAsync('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i',
      'sine=frequency=440:duration=2', audio]);

    const qa = await inspectVisualAssetQuality({ filePath: clip, targetAspectRatio: '1:1' });
    assert.equal(qa.passed, true, qa.reasons.join('; '));
    const staticQa = await inspectVisualAssetQuality({ filePath: staticClip, targetAspectRatio: '1:1' });
    assert.equal(staticQa.passed, true, staticQa.reasons.join('; '));
    assert.equal(staticQa.hasTemporalMotion, false);
    const videoClipUrl = `data:video/mp4;base64,${(await fs.readFile(clip)).toString('base64')}`;
    const staticVideoClipUrl = `data:video/mp4;base64,${(await fs.readFile(staticClip)).toString('base64')}`;
    const rejectedUrl = `data:video/mp4;base64,${(await fs.readFile(rejectedClip)).toString('base64')}`;
    const audioClipUrl = `data:audio/wav;base64,${(await fs.readFile(audio)).toString('base64')}`;
    const scene = {
      sceneNumber: 1, title: 'Moving clip', durationSec: 2, cameraMovement: 'Static Hold',
      audioClipUrl, videoClipUrl,
    };
    const options = { aspectRatio: '1:1', fps: 5, targetDurationSec: 14, enableMusicBed: true, burnSubtitles: false };

    for (const compile of [compileLocal, compileContainer]) {
      const result = await compile({ ...options, scenes: [scene] });
      assert.equal(result.hasRealAudioTracks, true);
      assert.ok(result.exactDurationSec >= 12.18, `duration=${result.exactDurationSec}`);

      await assert.rejects(
        compile({ ...options, scenes: [{ ...scene, videoClipUrl: staticVideoClipUrl }] }),
        /Cannot reach the requested minimum duration/
      );

      for (const url of [undefined, rejectedUrl]) {
        await assert.rejects(
          compile({ ...options, scenes: [{ ...scene, videoClipUrl: url }] }),
          /Cannot reach the requested minimum duration/
        );
      }
      await assert.rejects(
        compile({ ...options, enableMusicBed: false, scenes: [scene] }),
        /Cannot reach the requested minimum duration/
      );
      await assert.rejects(
        compile({ ...options, maxDurationPerSceneSec: 7, scenes: [scene] }),
        /Cannot reach the requested minimum duration|optimistic scene bound/
      );
    }
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
