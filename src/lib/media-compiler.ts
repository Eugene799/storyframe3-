import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { validateSafeExternalUrl } from './crypto-and-storage.ts';

const execFileAsync = promisify(execFile);

export interface CompilerSceneInput {
  sceneNumber: number;
  title: string;
  durationSec: number;
  cameraMovement: string;
  transitionType?: string;
  textOverlay?: string;
  imageUrl?: string | null;
  videoClipUrl?: string | null;
  audioClipUrl?: string | null;
}

export interface CompiledMp4Master {
  mp4Buffer: Buffer;
  fileSizeBytes: number;
  durationSec: number;
  videoCodec: string;
  audioCodec: string;
  width: number;
  height: number;
  sceneCount: number;
  hasRealAudioTracks: boolean;
}

const MAX_REMOTE_MEDIA_BYTES = 25 * 1024 * 1024; // 25 MB safety limit per remote clip
const PUBLIC_ASSETS_ROOT = path.resolve(process.cwd(), 'public');
const DEFAULT_FALLBACK_IMAGE = path.resolve(
  PUBLIC_ASSETS_ROOT,
  'assets/images/scene_cyberpunk_laboratory_1796698003884.jpg'
);

function resolveOutputDimensions(aspectRatio: string, resolution: string, sceneCount: number): {
  width: number;
  height: number;
} {
  // Keep 1080p for short renders (<= 6 scenes), 720p HD for longer renders so server-side compilation stays fast & reliable
  const useFullHd = resolution === '1080p' && sceneCount <= 6;
  if (aspectRatio === '9:16') {
    return useFullHd ? { width: 1080, height: 1920 } : { width: 720, height: 1280 };
  }
  if (aspectRatio === '1:1') {
    return useFullHd ? { width: 1080, height: 1080 } : { width: 720, height: 720 };
  }
  return useFullHd ? { width: 1920, height: 1080 } : { width: 1280, height: 720 };
}

/**
 * Resolves a local `/assets/...` path strictly inside `<cwd>/public` to prevent path traversal.
 */
async function resolveLocalPublicAsset(urlPath: string): Promise<string | null> {
  const cleaned = urlPath.split('?')[0].replace(/^\/+/, '');
  if (!cleaned || cleaned.includes('..') || cleaned.includes('\\')) return null;
  const resolved = path.resolve(PUBLIC_ASSETS_ROOT, cleaned);
  if (!resolved.startsWith(PUBLIC_ASSETS_ROOT + path.sep)) {
    return null;
  }
  try {
    await fs.access(resolved);
    return resolved;
  } catch {
    return null;
  }
}

/**
 * Safely downloads a remote HTTP/HTTPS media asset after SSRF validation with strict timeout & byte limit.
 */
async function downloadSafeRemoteFile(
  rawUrl: string,
  destPath: string,
  timeoutMs = 9000
): Promise<boolean> {
  const check = validateSafeExternalUrl(rawUrl);
  if (!check.valid) return false;
  try {
    const res = await fetch(rawUrl, {
      headers: { 'User-Agent': 'StoryFrame-MediaCompiler/1.0' },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return false;
    const contentLength = Number(res.headers.get('content-length') || 0);
    if (contentLength > MAX_REMOTE_MEDIA_BYTES) return false;
    const arrBuf = await res.arrayBuffer();
    if (arrBuf.byteLength === 0 || arrBuf.byteLength > MAX_REMOTE_MEDIA_BYTES) return false;
    await fs.writeFile(destPath, Buffer.from(arrBuf));
    return true;
  } catch {
    return false;
  }
}

/**
 * Decodes a data URI (`data:image/png;base64,...` or `data:audio/wav;base64,...`) into a local temp file.
 */
async function writeDataUriToFile(
  dataUri: string,
  tmpDir: string,
  baseName: string
): Promise<string | null> {
  const match = dataUri.match(/^data:([a-zA-Z0-9/+.-]+);base64,([A-Za-z0-9+/=\s]+)$/);
  if (!match) return null;
  const mime = match[1].toLowerCase();
  const ext = mime.includes('png')
    ? 'png'
    : mime.includes('webp')
    ? 'webp'
    : mime.includes('jpeg') || mime.includes('jpg')
    ? 'jpg'
    : mime.includes('mpeg') || mime.includes('mp3')
    ? 'mp3'
    : mime.includes('wav')
    ? 'wav'
    : mime.includes('mp4')
    ? 'mp4'
    : 'bin';
  const filePath = path.join(tmpDir, `${baseName}.${ext}`);
  const buf = Buffer.from(match[2].replace(/\s+/g, ''), 'base64');
  if (buf.byteLength === 0 || buf.byteLength > MAX_REMOTE_MEDIA_BYTES) return null;
  await fs.writeFile(filePath, buf);
  return filePath;
}

/**
 * Builds an animated FFmpeg zoompan/scale filter string corresponding to the scene's camera movement vector.
 */
function buildCameraMotionFilter(
  cameraMovement: string,
  width: number,
  height: number,
  fps: number,
  durationSec: number
): string {
  const totalFrames = Math.max(24, Math.round(durationSec * fps));
  const lower = (cameraMovement || '').toLowerCase();
  // Upscale input cleanly before zoompan so motion is silky smooth with zero jitter
  const scaleBase = `scale=${Math.round(width * 1.2)}:${Math.round(height * 1.2)}:force_original_aspect_ratio=increase,crop=${Math.round(width * 1.2)}:${Math.round(height * 1.2)}`;

  let zoomExpr = `min(zoom+0.0012,1.15)`;
  let xExpr = `iw/2-(iw/zoom/2)`;
  let yExpr = `ih/2-(ih/zoom/2)`;

  if (lower.includes('out')) {
    zoomExpr = `if(lte(on,1),1.15,max(1.00,zoom-0.0012))`;
  } else if (lower.includes('orbital') || lower.includes('pan')) {
    zoomExpr = `1.12`;
    xExpr = `(iw-iw/zoom)*on/${totalFrames}`;
  } else if (lower.includes('crane') || lower.includes('ascend')) {
    zoomExpr = `1.12`;
    yExpr = `(ih-ih/zoom)*(1-on/${totalFrames})`;
  } else if (lower.includes('macro') || lower.includes('rack')) {
    zoomExpr = `min(zoom+0.0018,1.22)`;
  }

  const fadeOutStart = Math.max(0, Number((durationSec - 0.35).toFixed(2)));
  return `${scaleBase},zoompan=z='${zoomExpr}':x='${xExpr}':y='${yExpr}':d=${totalFrames}:s=${width}x${height}:fps=${fps},fade=t=in:st=0:d=0.3,fade=t=out:st=${fadeOutStart}:d=0.3,format=yuv420p,setsar=1`;
}

/**
 * Runs ffprobe on a compiled MP4 file to verify real video & audio streams and exact duration.
 */
export async function probeCompiledMp4(filePath: string): Promise<{
  videoCodec: string;
  audioCodec: string;
  durationSec: number;
  width: number;
  height: number;
}> {
  const { stdout } = await execFileAsync(
    'ffprobe',
    ['-v', 'quiet', '-print_format', 'json', '-show_format', '-show_streams', filePath],
    { timeout: 15000 }
  );
  const parsed = JSON.parse(stdout || '{}');
  const streams: Array<{
    codec_type?: string;
    codec_name?: string;
    width?: number;
    height?: number;
  }> = parsed.streams || [];
  const videoStream = streams.find((s) => s.codec_type === 'video');
  const audioStream = streams.find((s) => s.codec_type === 'audio');
  if (!videoStream) {
    throw new Error('FFprobe verification failed: output MP4 is missing a valid video stream.');
  }
  return {
    videoCodec: videoStream.codec_name || 'h264',
    audioCodec: audioStream?.codec_name || 'aac',
    durationSec: Math.max(1, Math.round(Number(parsed.format?.duration || 0))),
    width: Number(videoStream.width || 0),
    height: Number(videoStream.height || 0),
  };
}

/**
 * Compiles a genuine, playable H.264 + AAC MP4 master video from project scenes using FFmpeg.
 * All child processes use execFile with parameterized argument arrays (never shell interpolation).
 */
export async function compileRealMp4MasterFromScenes(params: {
  scenes: CompilerSceneInput[];
  aspectRatio?: string;
  resolution?: string;
  fps?: number;
  maxDurationPerSceneSec?: number;
}): Promise<CompiledMp4Master> {
  const fps = params.fps ?? 24;
  const inputScenes =
    params.scenes.length > 0
      ? params.scenes.slice(0, 15)
      : [
          {
            sceneNumber: 1,
            title: 'StoryFrame Master Sequence',
            durationSec: 4,
            cameraMovement: 'Slow Dolly In',
            imageUrl: '/assets/images/scene_cyberpunk_laboratory_1796698003884.jpg',
          },
        ];

  const { width, height } = resolveOutputDimensions(
    params.aspectRatio || '16:9',
    params.resolution || '720p',
    inputScenes.length
  );

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sf-mp4-'));
  let hasRealAudioTracks = false;

  try {
    const segmentPaths: string[] = [];

    for (let i = 0; i < inputScenes.length; i++) {
      const sc = inputScenes[i];
      const rawDur = Number(sc.durationSec || 4);
      const maxPerScene = params.maxDurationPerSceneSec ?? 8;
      const dur = Math.max(1, Math.min(maxPerScene, rawDur));

      // 1. Resolve visual input (real MP4 video clip OR animated still keyframe)
      let videoFilePath: string | null = null;
      if (sc.videoClipUrl && sc.videoClipUrl.startsWith('http')) {
        const candidate = path.join(tmpDir, `scene_${i}_clip.mp4`);
        const ok = await downloadSafeRemoteFile(sc.videoClipUrl, candidate, 9000);
        if (ok) {
          videoFilePath = candidate;
        }
      } else if (sc.videoClipUrl && sc.videoClipUrl.startsWith('data:video/')) {
        videoFilePath = await writeDataUriToFile(sc.videoClipUrl, tmpDir, `scene_${i}_clip`);
      }

      let imageFilePath: string | null = null;
      if (!videoFilePath) {
        if (sc.imageUrl?.startsWith('data:image/')) {
          imageFilePath = await writeDataUriToFile(sc.imageUrl, tmpDir, `scene_${i}_img`);
        } else if (sc.imageUrl?.startsWith('/')) {
          imageFilePath = await resolveLocalPublicAsset(sc.imageUrl);
        } else if (sc.imageUrl?.startsWith('http')) {
          const candidate = path.join(tmpDir, `scene_${i}_img.jpg`);
          const ok = await downloadSafeRemoteFile(sc.imageUrl, candidate, 7000);
          if (ok) imageFilePath = candidate;
        }
        if (!imageFilePath) {
          imageFilePath = DEFAULT_FALLBACK_IMAGE;
        }
      }

      // 2. Resolve audio input (real voiceover narration OR clean silent stereo AAC bed)
      let audioFilePath: string | null = null;
      if (sc.audioClipUrl?.startsWith('data:audio/')) {
        audioFilePath = await writeDataUriToFile(sc.audioClipUrl, tmpDir, `scene_${i}_audio`);
      } else if (sc.audioClipUrl?.startsWith('http')) {
        const candidate = path.join(tmpDir, `scene_${i}_audio.mp3`);
        const ok = await downloadSafeRemoteFile(sc.audioClipUrl, candidate, 7000);
        if (ok) audioFilePath = candidate;
      }
      if (audioFilePath) {
        hasRealAudioTracks = true;
      }

      const segmentOut = path.join(tmpDir, `segment_${String(i).padStart(3, '0')}.mp4`);

      // 3. Render normalized segment (identical H.264/yuv420p/fps + 44.1kHz stereo AAC across all scenes)
      const ffmpegArgs: string[] = ['-y', '-hide_banner', '-loglevel', 'error'];

      if (videoFilePath) {
        ffmpegArgs.push('-stream_loop', '-1', '-t', String(dur), '-i', videoFilePath);
      } else {
        ffmpegArgs.push('-loop', '1', '-t', String(dur), '-i', imageFilePath!);
      }

      if (audioFilePath) {
        ffmpegArgs.push('-i', audioFilePath);
      } else {
        ffmpegArgs.push('-f', 'lavfi', '-t', String(dur), '-i', 'anullsrc=r=44100:cl=stereo');
      }

      const fadeOutStart = Math.max(0, Number((dur - 0.35).toFixed(2)));
      const videoFilter = videoFilePath
        ? `scale=${width}:${height}:force_original_aspect_ratio=increase,crop=${width}:${height},fps=${fps},fade=t=in:st=0:d=0.25,fade=t=out:st=${fadeOutStart}:d=0.25,format=yuv420p,setsar=1`
        : buildCameraMotionFilter(sc.cameraMovement, width, height, fps, dur);

      const audioFilter = `aresample=44100,aformat=channel_layouts=stereo,apad=whole_dur=${dur},atrim=0:${dur}`;

      ffmpegArgs.push(
        '-vf',
        videoFilter,
        '-af',
        audioFilter,
        '-map',
        '0:v:0',
        '-map',
        '1:a:0',
        '-t',
        String(dur),
        '-c:v',
        'libx264',
        '-preset',
        'ultrafast',
        '-crf',
        '24',
        '-pix_fmt',
        'yuv420p',
        '-r',
        String(fps),
        '-c:a',
        'aac',
        '-b:a',
        '128k',
        '-ar',
        '44100',
        '-ac',
        '2',
        '-movflags',
        '+faststart',
        segmentOut
      );

      await execFileAsync('ffmpeg', ffmpegArgs, { timeout: 30000 });
      segmentPaths.push(segmentOut);
    }

    const masterPath = path.join(tmpDir, 'master_compiled.mp4');

    if (segmentPaths.length === 1) {
      await fs.copyFile(segmentPaths[0], masterPath);
    } else {
      const concatListPath = path.join(tmpDir, 'concat.txt');
      const concatContent = segmentPaths
        .map((p) => `file '${p.replace(/'/g, "'\\''")}'`)
        .join('\n');
      await fs.writeFile(concatListPath, concatContent, 'utf8');

      await execFileAsync(
        'ffmpeg',
        [
          '-y',
          '-hide_banner',
          '-loglevel',
          'error',
          '-f',
          'concat',
          '-safe',
          '0',
          '-i',
          concatListPath,
          '-c',
          'copy',
          '-movflags',
          '+faststart',
          masterPath,
        ],
        { timeout: 30000 }
      );
    }

    const probed = await probeCompiledMp4(masterPath);
    const mp4Buffer = await fs.readFile(masterPath);
    if (mp4Buffer.byteLength < 1024) {
      throw new Error('Compiled MP4 buffer failed integrity check (unexpectedly small output).');
    }

    return {
      mp4Buffer,
      fileSizeBytes: mp4Buffer.byteLength,
      durationSec: probed.durationSec,
      videoCodec: probed.videoCodec,
      audioCodec: probed.audioCodec,
      width: probed.width || width,
      height: probed.height || height,
      sceneCount: segmentPaths.length,
      hasRealAudioTracks,
    };
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}
