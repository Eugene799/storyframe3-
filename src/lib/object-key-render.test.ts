import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { readFileSync, rmSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import {
  buildAssSubtitles,
  compileRealMp4MasterFromScenes,
  type CompilerSceneCache,
} from './media-compiler.ts';
import {
  resolvePublicMediaUrl,
  verifyLocalSignedUrl,
  writeLocalVaultObject,
} from './crypto-and-storage.ts';

const execFileAsync = promisify(execFile);

async function makeSolidBackdrop(dir: string, width: number, height: number): Promise<string> {
  const file = path.join(dir, 'backdrop.png');
  await execFileAsync('ffmpeg', [
    '-y',
    '-hide_banner',
    '-loglevel',
    'error',
    '-f',
    'lavfi',
    '-i',
    `color=c=0x0b0f14:s=${width}x${height}:d=1`,
    '-frames:v',
    '1',
    file,
  ]);
  return file;
}

async function extractFrameRgb(mp4Path: string, atSec: number): Promise<Buffer> {
  const { stdout } = await execFileAsync(
    'ffmpeg',
    [
      '-v',
      'error',
      '-ss',
      String(atSec),
      '-i',
      mp4Path,
      '-frames:v',
      '1',
      '-f',
      'rawvideo',
      '-pix_fmt',
      'rgb24',
      '-',
    ],
    { encoding: 'buffer', maxBuffer: 64 * 1024 * 1024 }
  );
  return Buffer.isBuffer(stdout) ? stdout : Buffer.from(stdout as unknown as string);
}

function nearColor(r: number, g: number, b: number, hex: string, tolerance: number): boolean {
  const value = Number.parseInt(hex.slice(1), 16);
  return (
    Math.abs(r - ((value >> 16) & 0xff)) <= tolerance &&
    Math.abs(g - ((value >> 8) & 0xff)) <= tolerance &&
    Math.abs(b - (value & 0xff)) <= tolerance
  );
}

function scanFrameRows(
  frame: Buffer,
  width: number,
  rowStart: number,
  rowEnd: number,
  hex: string,
  tolerance: number
): { count: number; minY: number; maxY: number } {
  let count = 0;
  let minY = Number.POSITIVE_INFINITY;
  let maxY = -1;
  for (let y = rowStart; y < rowEnd; y++) {
    const rowOffset = y * width * 3;
    for (let x = 0; x < width; x++) {
      const offset = rowOffset + x * 3;
      if (nearColor(frame[offset], frame[offset + 1], frame[offset + 2], hex, tolerance)) {
        count += 1;
        minY = Math.min(minY, y);
        maxY = Math.max(maxY, y);
      }
    }
  }
  return { count, minY, maxY };
}

test('brand-kit ASS subtitles include the scene hook and timed captions', () => {
  const ass = buildAssSubtitles({
    textOverlay: 'burned overlay',
    captionCues: [
      { text: 'first caption', startSec: 0.2, endSec: 1.2 },
      { text: 'second caption', startSec: 1.2, endSec: 2 },
    ],
    durationSec: 2,
    width: 1280,
    height: 720,
    brandStyle: { captionPreset: 'hormozi_pop', primaryAccentHex: '#f59e0b' },
  });

  assert.match(ass, /Style: Hook,Noto Sans/);
  assert.match(ass, /BURNED OVERLAY/);
  assert.match(ass, /FIRST CAPTION/);
  assert.match(ass, /Dialogue: 0,0:00:00\.20,0:00:01\.20,Caption/);
});

test('missing stored scene image or audio keys fail the render with a clear error', async () => {
  const runId = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const dirKey = `tests/object-key-render/${runId}`;
  const imageKey = `${dirKey}/scene.jpg`;

  try {
    await writeLocalVaultObject(
      imageKey,
      readFileSync(path.resolve('public/assets/images/scene_cyberpunk_laboratory_1796698003884.jpg'))
    );

    await assert.rejects(
      compileRealMp4MasterFromScenes({
        scenes: [
          {
            sceneNumber: 7,
            title: 'Missing image object',
            durationSec: 1,
            cameraMovement: 'Slow Dolly In',
            imageObjectKey: `${dirKey}/missing.jpg`,
          },
        ],
      }),
      /Scene 7: stored image key .* could not be read/
    );

    await assert.rejects(
      compileRealMp4MasterFromScenes({
        scenes: [
          {
            sceneNumber: 2,
            title: 'Missing audio object',
            durationSec: 1,
            cameraMovement: 'Slow Dolly In',
            imageObjectKey: imageKey,
            audioObjectKey: `${dirKey}/missing.wav`,
          },
        ],
      }),
      /Scene 2: stored audio key .* could not be read/
    );
  } finally {
    rmSync(path.join(tmpdir(), 'storyframe-media-vault', dirKey), {
      recursive: true,
      force: true,
    });
  }
});

test('object-key scene images sign fresh URLs and render an MP4 without imageUrl', async () => {
  const runId = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const dirKey = `tests/object-key-render/${runId}`;
  const imageKey = `${dirKey}/scene.jpg`;

  try {
    const buffer = readFileSync(
      path.resolve('public/assets/images/scene_cyberpunk_laboratory_1796698003884.jpg')
    );
    await writeLocalVaultObject(imageKey, buffer);

    const publicUrl = await resolvePublicMediaUrl({
      objectKey: imageKey,
      fallbackUrl: '',
      contentType: 'image/jpeg',
    });
    assert.ok(publicUrl && publicUrl.startsWith('http'), 'a key must produce an absolute signed URL');

    const parsed = new URL(publicUrl);
    if (parsed.pathname === '/api/storage/signed') {
      assert.equal(
        verifyLocalSignedUrl(
          parsed.searchParams.get('key') || '',
          parsed.searchParams.get('op') || '',
          parsed.searchParams.get('exp') || '',
          parsed.searchParams.get('sig') || ''
        ),
        true,
        'the freshly signed local URL must verify'
      );
    }

    const compiled = await compileRealMp4MasterFromScenes({
      scenes: [
        {
          sceneNumber: 1,
          title: 'Keyed scene one',
          durationSec: 2,
          cameraMovement: 'Slow Dolly In',
          textOverlay: 'KEYED TEST OVERLAY',
          captionCues: [{ text: 'keyed caption one', startSec: 0.2, endSec: 1.2 }],
          imageUrl: null,
          imageObjectKey: imageKey,
        },
        {
          sceneNumber: 2,
          title: 'Keyed scene two',
          durationSec: 2,
          cameraMovement: 'Slow Dolly Out',
          imageUrl: '',
          imageObjectKey: imageKey,
        },
      ],
      aspectRatio: '16:9',
      resolution: '720p',
      fps: 24,
      brandStyle: { captionPreset: 'hormozi_pop', primaryAccentHex: '#f59e0b' },
    });

    assert.equal(compiled.sceneCount, 2);
    assert.ok(compiled.durationSec >= 3, 'the compiled MP4 must contain both scenes');
    assert.equal(compiled.videoCodec, 'h264');
    assert.equal(compiled.audioCodec, 'aac');
    assert.ok(compiled.fileSizeBytes > 10_000, 'the compiled MP4 must contain real bytes');
  } finally {
    rmSync(path.join(tmpdir(), 'storyframe-media-vault', dirKey), {
      recursive: true,
      force: true,
    });
  }
});

test('per-scene cache reuses unchanged segments and misses after an edit', async () => {
  const runId = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const dirKey = `tests/scene-cache/${runId}`;
  const imageKey = `${dirKey}/scene.jpg`;
  const storedSegments = new Map<string, Buffer>();
  const sceneCache: CompilerSceneCache = {
    async lookup(cacheKey, destPath) {
      const cached = storedSegments.get(cacheKey);
      if (!cached) return false;
      await writeFile(destPath, cached);
      return true;
    },
    async store(cacheKey, segmentPath) {
      storedSegments.set(cacheKey, await readFile(segmentPath));
    },
  };

  try {
    await writeLocalVaultObject(
      imageKey,
      readFileSync(path.resolve('public/assets/images/scene_cyberpunk_laboratory_1796698003884.jpg'))
    );

    const scene = {
      sceneNumber: 1,
      title: 'Cached scene',
      durationSec: 2,
      cameraMovement: 'Slow Dolly In',
      textOverlay: 'CACHE CUT ONE',
      captionCues: [{ text: 'cached caption', startSec: 0.2, endSec: 1.2 }],
      imageObjectKey: imageKey,
    };
    const compile = (textOverlay: string) =>
      compileRealMp4MasterFromScenes({
        scenes: [{ ...scene, textOverlay }],
        aspectRatio: '16:9',
        resolution: '720p',
        fps: 24,
        sceneCache,
      });

    const first = await compile('CACHE CUT ONE');
    assert.equal(first.sceneCacheMisses, 1);
    assert.equal(first.sceneCacheHits, 0);

    const second = await compile('CACHE CUT ONE');
    assert.equal(second.sceneCacheHits, 1);
    assert.equal(second.sceneCacheMisses, 0);
    assert.equal(second.durationSec, first.durationSec);

    const edited = await compile('CACHE CUT TWO');
    assert.equal(edited.sceneCacheHits, 0);
    assert.equal(edited.sceneCacheMisses, 1);
    assert.equal(storedSegments.size, 2, 'the edited scene must get its own cache entry');
  } finally {
    rmSync(path.join(tmpdir(), 'storyframe-media-vault', dirKey), {
      recursive: true,
      force: true,
    });
  }
});

test('compiled master MP4 burns the brand hook and timed captions into real frames', async () => {
  const runId = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const dirKey = `tests/frame-burn-in/${runId}`;
  const workDir = await mkdtemp(path.join(tmpdir(), 'sf-frame-burn-in-'));

  try {
    const backdrop = await makeSolidBackdrop(workDir, 1280, 720);
    await writeLocalVaultObject(`${dirKey}/backdrop.png`, readFileSync(backdrop));

    const compiled = await compileRealMp4MasterFromScenes({
      scenes: [
        {
          sceneNumber: 1,
          title: 'Frame burn-in check',
          durationSec: 2,
          cameraMovement: 'Slow Dolly In',
          textOverlay: 'BRAND HOOK',
          captionCues: [{ text: 'timed caption', startSec: 0.3, endSec: 1 }],
          imageObjectKey: `${dirKey}/backdrop.png`,
        },
      ],
      aspectRatio: '16:9',
      resolution: '720p',
      fps: 24,
      brandStyle: {
        captionPreset: 'cyber_kinetic',
        primaryAccentHex: '#22c55e',
        secondaryAccentHex: '#ff2d95',
      },
    });

    const masterPath = path.join(workDir, 'master.mp4');
    await writeFile(masterPath, compiled.mp4Buffer);
    const { width, height } = compiled;

    const withOverlay = await extractFrameRgb(masterPath, 0.6);
    assert.equal(
      withOverlay.length,
      width * height * 3,
      'frame extraction must return one full RGB frame'
    );

    const hookPixels = scanFrameRows(withOverlay, width, 0, Math.round(height * 0.35), '#22c55e', 70);
    const captionPixels = scanFrameRows(
      withOverlay,
      width,
      Math.round(height * 0.6),
      height,
      '#ff2d95',
      70
    );

    assert.ok(hookPixels.count > 250, 'the hook text must burn into the top of the frame');
    assert.ok(
      hookPixels.maxY < height * 0.35,
      'the hook must stay in the top area, not drift into the scene'
    );
    assert.ok(captionPixels.count > 150, 'the caption cue must burn into the bottom of the frame');
    assert.ok(
      captionPixels.minY > height * 0.6,
      'the caption must stay in the bottom area, not drift into the scene'
    );

    const afterCue = await extractFrameRgb(masterPath, 1.6);
    const hookAfterCue = scanFrameRows(
      afterCue,
      width,
      0,
      Math.round(height * 0.35),
      '#22c55e',
      70
    );
    const captionAfterCue = scanFrameRows(
      afterCue,
      width,
      Math.round(height * 0.6),
      height,
      '#ff2d95',
      70
    );

    assert.ok(hookAfterCue.count > 250, 'the hook must stay visible for the scene duration');
    assert.ok(
      captionAfterCue.count < Math.max(50, captionPixels.count * 0.15),
      'the caption must leave the frame when its cue ends'
    );
  } finally {
    await rm(workDir, { recursive: true, force: true });
    rmSync(path.join(tmpdir(), 'storyframe-media-vault', dirKey), {
      recursive: true,
      force: true,
    });
  }
});
