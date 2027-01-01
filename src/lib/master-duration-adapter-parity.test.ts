import assert from 'node:assert/strict';
import test from 'node:test';
import { compileRealMp4MasterFromScenes as compileRender } from './media-compiler.ts';
import { compileRealMp4MasterFromScenes as compileCloudflare } from '../../cloudflare/renderer-poc/container/compiler/media-compiler.ts';
import { toCompilerMasterParams as containerAdapter } from '../../cloudflare/renderer-poc/container/compiler/master-render-adapter.js';
import { toCompilerMasterParams as workerAdapter } from '../../cloudflare/renderer-poc/src/master-render-adapter.js';

test('production-shaped Render and Cloudflare inputs reject the same unreachable target', async () => {
  const scenes = [1, 2].map((sceneNumber) => ({
    sceneNumber,
    title: `Scene ${sceneNumber}`,
    durationSec: 2,
    cameraMovement: 'Slow Dolly In',
  }));
  // Render's compiler call uses its default scene cap; the manifest is adapted independently.
  const renderInput = {
    scenes: scenes.map((scene) => ({ ...scene, exactDurationSec: scene.durationSec })),
    aspectRatio: '16:9',
    resolution: '720p',
    fps: 30,
    targetDurationSec: 60,
    enableMusicBed: true,
    outputMode: 'file' as const,
  };
  const manifest = {
    schemaVersion: 1,
    globalStyle: {
      time_of_day: 'day', palette: 'warm', setting_world: 'city',
      camera_style: 'cinematic', negative_rules: 'no logos', is_dark_night_mood: false,
    },
    output: { aspectRatio: '16:9', resolution: '720p', fps: 30, targetDurationSec: 60 },
    preferences: { enableMusicBed: true },
    scenes: scenes.map((scene) => ({ ...scene, media: {} })),
  };
  await assert.rejects(
    compileRender(renderInput),
    /Cannot reach the requested minimum duration|Requested target cannot reach its minimum duration/
  );
  for (const adapt of [containerAdapter, workerAdapter]) {
    const cloudflareInput = adapt(manifest);
    assert.equal(cloudflareInput.maxDurationPerSceneSec, 25);
    await assert.rejects(
      compileCloudflare({ ...cloudflareInput, outputMode: 'file' }),
      /Cannot reach the requested minimum duration|Requested target cannot reach its minimum duration/
    );
  }
});
