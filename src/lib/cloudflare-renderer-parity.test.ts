import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { compileRealMp4MasterFromScenes as compileRenderMaster } from './media-compiler.ts';
import {
  compileRealMp4MasterFromScenes as compileCloudflareMaster,
  type CompiledMp4MasterFile,
} from '../../cloudflare/renderer-poc/container/compiler/media-compiler.ts';
import { toCompilerMasterParams } from '../../cloudflare/renderer-poc/container/compiler/master-render-adapter.js';

const execFileAsync = promisify(execFile);
const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

function makeWavDataUrl(): string {
  const sampleRate = 48_000;
  const sampleCount = sampleRate * 2;
  const wav = Buffer.alloc(44 + sampleCount * 2);
  wav.write('RIFF', 0);
  wav.writeUInt32LE(36 + sampleCount * 2, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(sampleRate, 24);
  wav.writeUInt32LE(sampleRate * 2, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(sampleCount * 2, 40);
  for (let i = 0; i < sampleCount; i += 1) {
    wav.writeInt16LE(
      Math.round(Math.sin((2 * Math.PI * 440 * i) / sampleRate) * 3500),
      44 + i * 2
    );
  }
  return `data:audio/wav;base64,${wav.toString('base64')}`;
}

test('Render and Cloudflare compilers preserve output parity for the same project', {
  timeout: 240_000,
}, async () => {
  const renderCompilerSource = (
    await readFile(path.join(projectRoot, 'src/lib/media-compiler.ts'), 'utf8')
  ).replace(/\r\n/g, '\n');
  const cloudflareCompilerSource = (
    await readFile(
      path.join(projectRoot, 'cloudflare/renderer-poc/container/compiler/media-compiler.ts'),
      'utf8'
    )
  ).replace(/\r\n/g, '\n');
  assert.equal(
    cloudflareCompilerSource,
    renderCompilerSource.replace(
      "from './crypto-and-storage.ts'",
      "from './safe-url.ts'"
    ),
    'The isolated Cloudflare compiler must stay synced with Render except for its URL validator import.'
  );

  const [oceanImage, alpineImage] = await Promise.all([
    readFile(path.join(projectRoot, 'public/assets/images/scene_oceanic_observatory_1796698006023.jpg')),
    readFile(path.join(projectRoot, 'public/assets/images/scene_alpine_expedition_1796698005532.jpg')),
  ]);
  const oceanImageUrl = `data:image/jpeg;base64,${oceanImage.toString('base64')}`;
  const alpineImageUrl = `data:image/jpeg;base64,${alpineImage.toString('base64')}`;
  const audioUrl = makeWavDataUrl();
  const params = toCompilerMasterParams({
    schemaVersion: 1,
    globalStyle: {
      time_of_day: 'golden hour',
      palette: 'warm amber and deep blue',
      setting_world: 'coastal observatory',
      camera_style: 'slow cinematic movement',
      negative_rules: 'no logos or watermarks',
      is_dark_night_mood: false,
      is_stylized_fiction: true,
      canonical_visual_style: 'cinematic documentary',
    },
    output: {
      aspectRatio: '16:9',
      resolution: '720p',
      fps: 30,
      targetDurationSec: 6,
    },
    preferences: {
      enableMusicBed: false,
      burnSubtitles: true,
      captionStyle: 'classic_clean',
      audioBedPreset: 'ambient_subtle',
    },
    scenes: [
      {
        sceneNumber: 1,
        title: 'Observatory at dawn',
        durationSec: 2,
        narrationText: 'A new day begins at the coastal observatory.',
        captionCues: [{ startSec: 0, endSec: 1.8, text: 'A new day begins.' }],
        cameraMovement: 'Slow Dolly In',
        transitionType: 'fade',
        textOverlay: 'DAWN AT THE OBSERVATORY',
        media: {
          imageUrl: oceanImageUrl,
          audioClipUrl: audioUrl,
        },
      },
      {
        sceneNumber: 2,
        title: 'A wider view',
        durationSec: 2,
        narrationText: 'The story continues beyond the horizon.',
        captionCues: [{ startSec: 0, endSec: 1.8, text: 'Beyond the horizon.' }],
        cameraMovement: 'Pan Left to Right',
        transitionType: 'dissolve',
        media: {
          imageUrl: alpineImageUrl,
          audioClipUrl: audioUrl,
        },
      },
    ],
  });

  assert.equal(params.targetDurationSec, 6);
  assert.deepEqual(params.scenes.map((scene: { title: string }) => scene.title), [
    'Observatory at dawn',
    'A wider view',
  ]);

  const render = await compileRenderMaster({ ...params, outputMode: 'file' });
  let cloudflare: CompiledMp4MasterFile | undefined;
  try {
    cloudflare = await compileCloudflareMaster({ ...params, outputMode: 'file' });
    const [renderAudioResult, cloudflareAudioResult, videoResult] = await Promise.all([
      execFileAsync('ffmpeg', [
        '-v', 'error', '-i', render.mp4FilePath, '-map', '0:a:0', '-ac', '1', '-ar', '48000',
        '-f', 's16le', 'pipe:1',
      ], { encoding: 'buffer', maxBuffer: 8 * 1024 * 1024 }),
      execFileAsync('ffmpeg', [
        '-v', 'error', '-i', cloudflare.mp4FilePath, '-map', '0:a:0', '-ac', '1', '-ar', '48000',
        '-f', 's16le', 'pipe:1',
      ], { encoding: 'buffer', maxBuffer: 8 * 1024 * 1024 }),
      execFileAsync('ffmpeg', [
        '-hide_banner',
        '-i', render.mp4FilePath,
        '-i', cloudflare.mp4FilePath,
        '-filter_complex', '[0:v][1:v]ssim',
        '-an',
        '-f', 'null',
        process.platform === 'win32' ? 'NUL' : '/dev/null',
      ], { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 }),
    ]);

    const renderAudio = Buffer.isBuffer(renderAudioResult.stdout)
      ? renderAudioResult.stdout
      : Buffer.from(renderAudioResult.stdout);
    const cloudflareAudio = Buffer.isBuffer(cloudflareAudioResult.stdout)
      ? cloudflareAudioResult.stdout
      : Buffer.from(cloudflareAudioResult.stdout);
    const audioBytes = Math.min(renderAudio.length, cloudflareAudio.length) & ~1;
    assert.ok(audioBytes > 0, 'Both compiler outputs must contain decodable audio.');
    let cross = 0;
    let renderEnergy = 0;
    let cloudflareEnergy = 0;
    for (let offset = 0; offset < audioBytes; offset += 2) {
      const renderSample = renderAudio.readInt16LE(offset);
      const cloudflareSample = cloudflareAudio.readInt16LE(offset);
      cross += renderSample * cloudflareSample;
      renderEnergy += renderSample * renderSample;
      cloudflareEnergy += cloudflareSample * cloudflareSample;
    }
    const audioCorrelation = cross / Math.sqrt(renderEnergy * cloudflareEnergy);
    const ssimValues = [...videoResult.stderr.matchAll(/All:([0-9.]+)/g)];
    const videoSsim = ssimValues.length
      ? Number(ssimValues[ssimValues.length - 1]?.[1])
      : Number.NaN;
    const renderCaptions = (render.subtitlesAssContent || '')
      .split(/\r?\n/)
      .filter((line) => line.startsWith('Dialogue:'));
    const cloudflareCaptions = (cloudflare.subtitlesAssContent || '')
      .split(/\r?\n/)
      .filter((line) => line.startsWith('Dialogue:'));

    assert.equal(render.sceneCount, 2);
    assert.equal(cloudflare.sceneCount, 2);
    assert.equal(render.videoCodec, 'h264');
    assert.equal(cloudflare.videoCodec, 'h264');
    assert.equal(render.audioCodec, 'aac');
    assert.equal(cloudflare.audioCodec, 'aac');
    assert.equal(render.qaReport.passed, true);
    assert.equal(cloudflare.qaReport.passed, true);
    assert.equal(render.width, cloudflare.width);
    assert.equal(render.height, cloudflare.height);
    assert.ok(render.exactDurationSec >= 5.22 && render.exactDurationSec <= 5.85);
    assert.ok(Math.abs(render.exactDurationSec - cloudflare.exactDurationSec) <= 0.05);
    assert.ok(audioCorrelation >= 0.9999);
    assert.ok(videoSsim >= 0.99, `Expected SSIM >= 0.99; got ${videoSsim}`);
    assert.deepEqual(cloudflareCaptions, renderCaptions);
  } finally {
    await render.cleanup();
    await cloudflare?.cleanup();
  }
});

test('long target extensions retain motion and music until the final fade', {
  timeout: 240_000,
}, async () => {
  const image = await readFile(path.join(projectRoot, 'public/assets/images/scene_oceanic_observatory_1796698006023.jpg'));
  const result = await compileRenderMaster({
    scenes: [{
      sceneNumber: 1,
      title: 'Moving scene',
      durationSec: 2,
      narrationText: 'A new day begins.',
      cameraMovement: 'Slow Dolly In',
      imageUrl: `data:image/jpeg;base64,${image.toString('base64')}`,
      audioClipUrl: makeWavDataUrl(),
    }],
    aspectRatio: '16:9',
    targetDurationSec: 14,
    enableMusicBed: true,
    burnSubtitles: false,
    outputMode: 'file',
  });
  try {
    assert.ok(result.exactDurationSec >= 12.13 && result.exactDurationSec <= 13.65);
    assert.equal(result.qaReport.silentSegmentsCount, 0);
    assert.equal(result.qaReport.nearStaticScenesCount, 0);
    const frame = await execFileAsync('ffmpeg', [
      '-v', 'error', '-ss', '10', '-i', result.mp4FilePath,
      '-frames:v', '1', '-vf', 'scale=1:1,format=gray',
      '-f', 'rawvideo', 'pipe:1',
    ], { encoding: 'buffer' });
    assert.ok(frame.stdout[0] > 18, 'The extended scene must not fade to black early.');
  } finally {
    await result.cleanup();
  }
});

test('long extensions without music are rejected before scene encoding', async () => {
  const params = {
    scenes: [{
      sceneNumber: 1,
      title: 'Short narration',
      durationSec: 2,
      cameraMovement: 'Slow Dolly In',
      audioClipUrl: makeWavDataUrl(),
    }],
    targetDurationSec: 14,
    enableMusicBed: false,
    outputMode: 'file' as const,
  };
  for (const compile of [compileRenderMaster, compileCloudflareMaster]) {
    await assert.rejects(compile(params), /Cannot reach the requested minimum duration/);
  }
});

test('the final fade follows the full runtime within the cap', { timeout: 240_000 }, async () => {
  const image = await readFile(path.join(projectRoot, 'public/assets/images/scene_oceanic_observatory_1796698006023.jpg'));
  const result = await compileRenderMaster({
    scenes: [{
      sceneNumber: 1,
      title: 'Capped scene',
      durationSec: 2,
      cameraMovement: 'Slow Dolly In',
      imageUrl: `data:image/jpeg;base64,${image.toString('base64')}`,
      audioClipUrl: makeWavDataUrl(),
    }],
    aspectRatio: '16:9',
    targetDurationSec: 2.5,
    burnSubtitles: false,
    outputMode: 'file',
  });
  try {
    const readLuma = async (time: string) => {
      const frame = await execFileAsync('ffmpeg', [
        '-v', 'error', '-ss', time, '-i', result.mp4FilePath,
        '-frames:v', '1', '-vf', 'scale=1:1,format=gray',
        '-f', 'rawvideo', 'pipe:1',
      ], { encoding: 'buffer' });
      assert.equal(frame.stdout.length, 1);
      return frame.stdout[0];
    };
    assert.ok(result.exactDurationSec <= 2.5);
    assert.ok(await readLuma('2.25') < (await readLuma('1.60')) / 2);
  } finally {
    await result.cleanup();
  }
});
