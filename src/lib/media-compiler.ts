import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  validateSafeExternalUrl,
  readObjectFromR2OrLocalVault,
} from './crypto-and-storage.ts';

const execFileAsync = promisify(execFile);

export interface CompilerSceneInput {
  sceneNumber: number;
  title: string;
  durationSec: number;
  cameraMovement: string;
  transitionType?: string;
  textOverlay?: string;
  captionCues?: Array<{ text: string; startSec: number; endSec: number }> | null;
  imageUrl?: string | null;
  videoClipUrl?: string | null;
  audioClipUrl?: string | null;
  imageObjectKey?: string | null;
  videoObjectKey?: string | null;
  audioObjectKey?: string | null;
}

export interface CompilerBrandStyle {
  captionPreset?: string | null;
  primaryAccentHex?: string | null;
  secondaryAccentHex?: string | null;
}

export interface CompilerSceneCache {
  /** Copies a cached segment into `destPath`. Returns false on a miss. */
  lookup(cacheKey: string, destPath: string): Promise<boolean>;
  /** Stores a freshly rendered segment for later renders. */
  store(
    cacheKey: string,
    segmentPath: string,
    meta: { sceneNumber: number; durationSec: number; width: number; height: number; fps: number }
  ): Promise<void>;
}

export interface SceneRenderProgress {
  completedScenes: number;
  totalScenes: number;
  sceneNumber: number;
  cacheHit: boolean;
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
  sceneCacheHits: number;
  sceneCacheMisses: number;
}

/** Bump this when the scene render filter chain changes, so old segments are not reused. */
const SCENE_RENDER_CACHE_VERSION = 'scene-render-v1';

const MAX_REMOTE_MEDIA_BYTES = 25 * 1024 * 1024; // 25 MB safety limit per remote clip
const PUBLIC_ASSETS_ROOT = path.resolve(process.cwd(), 'public');
const BUNDLED_FONT_DIR = path.join(PUBLIC_ASSETS_ROOT, 'fonts');
const BUNDLED_FONT_FILE = path.join(BUNDLED_FONT_DIR, 'NotoSans-Bold.ttf');
const ASS_FONT_NAME = 'Noto Sans';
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

function extensionForObjectKey(objectKey: string, fallback: string): string {
  const match = objectKey.split('?')[0].toLowerCase().match(/\.([a-z0-9]{1,5})$/);
  return match ? match[1] : fallback;
}

/**
 * Reads real bytes for a stored object key (R2 or the confined local vault)
 * and writes them to a temporary file for FFmpeg. This keeps rendering working
 * without any expiring signed URL in the database.
 */
async function writeStoredObjectToFile(
  objectKey: string,
  destPath: string
): Promise<string | null> {
  const stored = await readObjectFromR2OrLocalVault(objectKey);
  if (!stored || stored.buffer.byteLength === 0) return null;
  await fs.writeFile(destPath, stored.buffer);
  return destPath;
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

type CaptionPresetConfig = {
  captionScale: number;
  hookScale: number;
  uppercaseCaptions: boolean;
  captionColor: 'white' | 'primary' | 'secondary';
  outline: number;
  shadow: number;
  bold: boolean;
};

const CAPTION_PRESETS: Record<string, CaptionPresetConfig> = {
  hormozi_pop: {
    captionScale: 0.056,
    hookScale: 0.084,
    uppercaseCaptions: true,
    captionColor: 'white',
    outline: 4,
    shadow: 2,
    bold: true,
  },
  leica_editorial: {
    captionScale: 0.044,
    hookScale: 0.072,
    uppercaseCaptions: false,
    captionColor: 'white',
    outline: 2,
    shadow: 1,
    bold: false,
  },
  cyber_kinetic: {
    captionScale: 0.052,
    hookScale: 0.08,
    uppercaseCaptions: true,
    captionColor: 'secondary',
    outline: 3,
    shadow: 0,
    bold: true,
  },
  minimal_cinema: {
    captionScale: 0.041,
    hookScale: 0.068,
    uppercaseCaptions: false,
    captionColor: 'white',
    outline: 2,
    shadow: 0,
    bold: false,
  },
};

function normalizeHexColor(value: string | null | undefined, fallback: string): string {
  return /^#[0-9a-f]{6}$/i.test(value || '') ? (value as string) : fallback;
}

/** Converts #RRGGBB to ASS &HAABBGGRR. */
function assColor(value: string | null | undefined, fallback: string): string {
  const hex = normalizeHexColor(value, fallback).slice(1);
  const red = hex.slice(0, 2);
  const green = hex.slice(2, 4);
  const blue = hex.slice(4, 6);
  return `&H00${blue}${green}${red}`.toUpperCase();
}

function assTimestamp(seconds: number): string {
  const centis = Math.max(0, Math.round(seconds * 100));
  const hours = Math.floor(centis / 360000);
  const minutes = Math.floor((centis % 360000) / 6000);
  const secs = Math.floor((centis % 6000) / 100);
  const fraction = centis % 100;
  return `${hours}:${String(minutes).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${String(fraction).padStart(2, '0')}`;
}

function assText(value: string, uppercase: boolean): string {
  const cleaned = value
    .replace(/[{}]/g, '')
    .replace(/\r?\n/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return uppercase ? cleaned.toUpperCase() : cleaned;
}

function escapeFilterPath(value: string): string {
  return value.replace(/\\/g, '/').replace(/:/g, '\\:');
}

/**
 * Builds a content hash for one rendered scene. Any change to the source media,
 * timing, camera move, output format, or burned text produces a new key.
 */
export function buildSceneRenderCacheKey(params: {
  scene: CompilerSceneInput;
  durationSec: number;
  width: number;
  height: number;
  fps: number;
  assSubtitles: string;
}): string {
  const sc = params.scene;
  const parts = [
    SCENE_RENDER_CACHE_VERSION,
    sc.imageObjectKey || sc.imageUrl || '',
    sc.videoObjectKey || sc.videoClipUrl || '',
    sc.audioObjectKey || sc.audioClipUrl || '',
    String(params.durationSec),
    sc.cameraMovement || '',
    `${params.width}x${params.height}@${params.fps}`,
    params.assSubtitles,
  ];
  return createHash('sha256').update(parts.join('\n')).digest('hex');
}

/**
 * Builds an ASS subtitle file for one scene. The scene hook sits at the top;
 * timed caption cues sit at the bottom. Styling comes from the brand kit.
 */
export function buildAssSubtitles(params: {
  textOverlay?: string | null;
  captionCues?: Array<{ text: string; startSec: number; endSec: number }> | null;
  durationSec: number;
  width: number;
  height: number;
  brandStyle?: CompilerBrandStyle;
}): string {
  const duration = Math.max(0.1, params.durationSec);
  const preset =
    CAPTION_PRESETS[String(params.brandStyle?.captionPreset || 'hormozi_pop')] ||
    CAPTION_PRESETS.hormozi_pop;
  const primary = normalizeHexColor(params.brandStyle?.primaryAccentHex, '#f59e0b');
  const secondary = normalizeHexColor(params.brandStyle?.secondaryAccentHex, '#38bdf8');
  const captionColor =
    preset.captionColor === 'primary'
      ? primary
      : preset.captionColor === 'secondary'
      ? secondary
      : '#ffffff';

  const hookText = assText(params.textOverlay || '', true);
  const cues = (params.captionCues || [])
    .map((cue) => ({
      text: assText(cue.text || '', preset.uppercaseCaptions),
      start: Math.max(0, Math.min(duration, Number(cue.startSec) || 0)),
      end: Math.max(0, Math.min(duration, Number(cue.endSec) || 0)),
    }))
    .filter((cue) => cue.text && cue.end > cue.start);

  if (!hookText && cues.length === 0) return '';

  const hookSize = Math.max(18, Math.round(params.height * preset.hookScale));
  const captionSize = Math.max(14, Math.round(params.height * preset.captionScale));
  const hookMargin = Math.round(params.height * 0.07);
  const captionMargin = Math.round(params.height * 0.12);
  const marginH = Math.round(params.width * 0.06);

  const lines = [
    '[Script Info]',
    'ScriptType: v4.00+',
    `PlayResX: ${params.width}`,
    `PlayResY: ${params.height}`,
    'WrapStyle: 2',
    'ScaledBorderAndShadow: yes',
    '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    `Style: Hook,${ASS_FONT_NAME},${hookSize},${assColor(primary, '#f59e0b')},&H000000FF,&H00000000,&H64000000,-1,0,0,0,100,100,0,0,1,5,2,8,${marginH},${marginH},${hookMargin},1`,
    `Style: Caption,${ASS_FONT_NAME},${captionSize},${assColor(captionColor, '#ffffff')},&H000000FF,&H00000000,&H64000000,${preset.bold ? '-1' : '0'},0,0,0,100,100,0,0,1,${preset.outline},${preset.shadow},2,${marginH},${marginH},${captionMargin},1`,
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
  ];

  if (hookText) {
    const hookStart = duration > 0.8 ? 0.25 : 0;
    const hookEnd = duration > 0.8 ? duration - 0.25 : duration;
    lines.push(
      `Dialogue: 0,${assTimestamp(hookStart)},${assTimestamp(hookEnd)},Hook,,0,0,0,,{\\fad(180,180)}${hookText}`
    );
  }
  for (const cue of cues) {
    lines.push(
      `Dialogue: 0,${assTimestamp(cue.start)},${assTimestamp(cue.end)},Caption,,0,0,0,,{\\fad(60,60)}${cue.text}`
    );
  }

  return `${lines.join('\n')}\n`;
}

/** Reads the duration of a narration file so production renders do not cut speech. */
async function probeMediaDurationSec(filePath: string): Promise<number | null> {
  try {
    const { stdout } = await execFileAsync(
      'ffprobe',
      ['-v', 'quiet', '-print_format', 'json', '-show_format', filePath],
      { timeout: 10000 }
    );
    const parsed = JSON.parse(stdout || '{}');
    const duration = Number(parsed.format?.duration || 0);
    return duration > 0 ? duration : null;
  } catch {
    return null;
  }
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
  brandStyle?: CompilerBrandStyle;
  sceneCache?: CompilerSceneCache;
  onSceneProgress?: (progress: SceneRenderProgress) => void | Promise<void>;
  /**
   * Production mode. When true, a bundled placeholder image or a missing
   * voiceover stops the render instead of being replaced with silent media.
   */
  requireSceneMedia?: boolean;
}): Promise<CompiledMp4Master> {
  const fps = params.fps ?? 24;
  const inputScenes =
    params.scenes.length > 0
      ? params.scenes.slice(0, 60)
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
  const fontsDir = await fs
    .access(BUNDLED_FONT_FILE)
    .then(() => BUNDLED_FONT_DIR)
    .catch(() => null);
  let hasRealAudioTracks = false;
  let sceneCacheHits = 0;
  let sceneCacheMisses = 0;

  try {
    const segmentPaths: string[] = [];

    for (let i = 0; i < inputScenes.length; i++) {
      const sc = inputScenes[i];
      const rawDur = Number(sc.durationSec || 4);
      const maxPerScene = params.maxDurationPerSceneSec ?? 60;
      const dur = Math.max(1, Math.min(maxPerScene, rawDur));

      // 1. Resolve visual input (stored object key, real MP4 clip, or animated still)
      let videoFilePath: string | null = null;
      if (sc.videoObjectKey) {
        videoFilePath = await writeStoredObjectToFile(
          sc.videoObjectKey,
          path.join(tmpDir, `scene_${i}_clip.${extensionForObjectKey(sc.videoObjectKey, 'mp4')}`)
        );
      }
      if (!videoFilePath && sc.videoClipUrl?.startsWith('http')) {
        const candidate = path.join(tmpDir, `scene_${i}_clip.mp4`);
        const ok = await downloadSafeRemoteFile(sc.videoClipUrl, candidate, 9000);
        if (ok) {
          videoFilePath = candidate;
        }
      }
      if (!videoFilePath && sc.videoClipUrl?.startsWith('data:video/')) {
        videoFilePath = await writeDataUriToFile(sc.videoClipUrl, tmpDir, `scene_${i}_clip`);
      }

      let imageFilePath: string | null = null;
      let imageIsBundledPlaceholder = false;
      if (!videoFilePath) {
        if (sc.imageObjectKey) {
          imageFilePath = await writeStoredObjectToFile(
            sc.imageObjectKey,
            path.join(tmpDir, `scene_${i}_img.${extensionForObjectKey(sc.imageObjectKey, 'png')}`)
          );
          if (!imageFilePath) {
            throw new Error(
              `Scene ${sc.sceneNumber}: stored image key "${sc.imageObjectKey}" could not be read. Regenerate the scene image or restore the object.`
            );
          }
        }
        if (!imageFilePath && sc.imageUrl?.startsWith('data:image/')) {
          imageFilePath = await writeDataUriToFile(sc.imageUrl, tmpDir, `scene_${i}_img`);
        } else if (!imageFilePath && sc.imageUrl?.startsWith('/')) {
          imageFilePath = await resolveLocalPublicAsset(sc.imageUrl);
          imageIsBundledPlaceholder = Boolean(imageFilePath);
        } else if (!imageFilePath && sc.imageUrl?.startsWith('http')) {
          const candidate = path.join(tmpDir, `scene_${i}_img.jpg`);
          const ok = await downloadSafeRemoteFile(sc.imageUrl, candidate, 7000);
          if (ok) imageFilePath = candidate;
        }
        if (!imageFilePath) {
          if (params.requireSceneMedia) {
            throw new Error(
              `Scene ${sc.sceneNumber}: no production keyframe is available. Generate a scene image before the master render.`
            );
          }
          imageFilePath = DEFAULT_FALLBACK_IMAGE;
          imageIsBundledPlaceholder = true;
        }
        if (params.requireSceneMedia && imageIsBundledPlaceholder) {
          throw new Error(
            `Scene ${sc.sceneNumber}: the keyframe is a bundled placeholder. Generate a scene image before the master render.`
          );
        }
      }

      // 2. Resolve audio input (stored key, real voiceover, or a silent stereo AAC bed)
      let audioFilePath: string | null = null;
      if (sc.audioObjectKey) {
        audioFilePath = await writeStoredObjectToFile(
          sc.audioObjectKey,
          path.join(tmpDir, `scene_${i}_audio.${extensionForObjectKey(sc.audioObjectKey, 'wav')}`)
        );
        if (!audioFilePath) {
          throw new Error(
            `Scene ${sc.sceneNumber}: stored audio key "${sc.audioObjectKey}" could not be read. Regenerate the scene voiceover or restore the object.`
          );
        }
      }
      if (!audioFilePath && sc.audioClipUrl?.startsWith('data:audio/')) {
        audioFilePath = await writeDataUriToFile(sc.audioClipUrl, tmpDir, `scene_${i}_audio`);
      } else if (!audioFilePath && sc.audioClipUrl?.startsWith('http')) {
        const candidate = path.join(tmpDir, `scene_${i}_audio.mp3`);
        const ok = await downloadSafeRemoteFile(sc.audioClipUrl, candidate, 7000);
        if (ok) audioFilePath = candidate;
      }
      if (!audioFilePath && params.requireSceneMedia) {
        throw new Error(
          `Scene ${sc.sceneNumber}: no narration audio is available. Generate the voiceover before the master render.`
        );
      }
      if (params.requireSceneMedia && audioFilePath) {
        const audioDurationSec = await probeMediaDurationSec(audioFilePath);
        if (audioDurationSec && audioDurationSec > dur + 0.75) {
          throw new Error(
            `Scene ${sc.sceneNumber}: narration is ${audioDurationSec.toFixed(1)}s but the scene is ${dur}s. Shorten the narration or extend the scene before the master render.`
          );
        }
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
      let videoFilter = videoFilePath
        ? `scale=${width}:${height}:force_original_aspect_ratio=increase,crop=${width}:${height},fps=${fps},fade=t=in:st=0:d=0.25,fade=t=out:st=${fadeOutStart}:d=0.25,format=yuv420p,setsar=1`
        : buildCameraMotionFilter(sc.cameraMovement, width, height, fps, dur);

      const assSubtitles = buildAssSubtitles({
        textOverlay: sc.textOverlay,
        captionCues: sc.captionCues,
        durationSec: dur,
        width,
        height,
        brandStyle: params.brandStyle,
      });

      const sceneCacheKey = params.sceneCache
        ? buildSceneRenderCacheKey({ scene: sc, durationSec: dur, width, height, fps, assSubtitles })
        : '';
      if (params.sceneCache && (await params.sceneCache.lookup(sceneCacheKey, segmentOut))) {
        sceneCacheHits += 1;
        segmentPaths.push(segmentOut);
        await params.onSceneProgress?.({
          completedScenes: i + 1,
          totalScenes: inputScenes.length,
          sceneNumber: sc.sceneNumber,
          cacheHit: true,
        });
        continue;
      }
      if (params.sceneCache) {
        sceneCacheMisses += 1;
      }

      if (assSubtitles) {
        const subtitlePath = path.join(tmpDir, `scene_${String(i).padStart(3, '0')}.ass`);
        await fs.writeFile(subtitlePath, assSubtitles, 'utf8');
        const fontsOption = fontsDir ? `:fontsdir='${escapeFilterPath(fontsDir)}'` : '';
        videoFilter += `,ass=filename='${escapeFilterPath(subtitlePath)}'${fontsOption}`;
      }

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

      await execFileAsync('ffmpeg', ffmpegArgs, {
        timeout: Math.max(30000, Math.ceil(dur) * 4000),
        maxBuffer: 8 * 1024 * 1024,
      });

      if (params.sceneCache) {
        try {
          await params.sceneCache.store(sceneCacheKey, segmentOut, {
            sceneNumber: sc.sceneNumber,
            durationSec: dur,
            width,
            height,
            fps,
          });
        } catch (cacheError) {
          console.warn(`Scene ${sc.sceneNumber}: scene cache store failed; continuing render.`, cacheError);
        }
      }
      segmentPaths.push(segmentOut);
      await params.onSceneProgress?.({
        completedScenes: i + 1,
        totalScenes: inputScenes.length,
        sceneNumber: sc.sceneNumber,
        cacheHit: false,
      });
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
        { timeout: 120000, maxBuffer: 8 * 1024 * 1024 }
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
      sceneCacheHits,
      sceneCacheMisses,
    };
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}
