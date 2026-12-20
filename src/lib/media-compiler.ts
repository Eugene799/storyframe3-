import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { validateSafeExternalUrl } from './crypto-and-storage.ts';
import {
  sanitizeNarrationForTts,
  splitTextIntoSubtitlePhrases,
  type GlobalStyleBible,
} from './script-sanitizer-and-bible.ts';
import {
  inspectVisualAssetQuality,
  probeMediaDurationSec,
} from './visual-qa-gate.ts';

const execFileAsync = promisify(execFile);

export interface CompilerCaptionCue {
  startSec: number;
  endSec: number;
  text: string;
}

export interface CompilerSceneInput {
  sceneNumber: number;
  title: string;
  durationSec: number;
  exactDurationSec?: number;
  trimStartSec?: number | null;
  trimEndSec?: number | null;
  narrationText?: string | null;
  audioCue?: string | null;
  captionCues?: CompilerCaptionCue[] | null;
  cameraMovement: string;
  transitionType?: string;
  textOverlay?: string;
  imageUrl?: string | null;
  videoClipUrl?: string | null;
  audioClipUrl?: string | null;
}

export interface PostRenderQaReport {
  passed: boolean;
  resolution: string;
  width: number;
  height: number;
  fps: number;
  videoCodec: string;
  codecProfile: string;
  codecLevel: string;
  videoBitrateKbps: number;
  audioCodec: string;
  audioSampleRate: number;
  audioChannels: number;
  audioBitrateKbps: number;
  videoStartTimeSec: number;
  audioStartTimeSec: number;
  avStartOffsetSec: number;
  exactDurationSec: number;
  maxVolumeDb: number | null;
  meanVolumeDb: number | null;
  clippedAudio: boolean;
  silentSegmentsCount: number;
  nearStaticScenesCount: number;
  flags: string[];
}

export interface CompiledMp4Master {
  mp4Buffer: Buffer;
  fileSizeBytes: number;
  durationSec: number;
  exactDurationSec: number;
  videoCodec: string;
  audioCodec: string;
  width: number;
  height: number;
  sceneCount: number;
  hasRealAudioTracks: boolean;
  subtitlesAssContent?: string;
  qaReport: PostRenderQaReport;
}

const MAX_REMOTE_MEDIA_BYTES = 25 * 1024 * 1024; // 25 MB safety limit per remote clip
const PUBLIC_ASSETS_ROOT = path.resolve(process.cwd(), 'public');
const DEFAULT_FALLBACK_IMAGE = path.resolve(
  PUBLIC_ASSETS_ROOT,
  'assets/images/scene_cyberpunk_laboratory_1796698003884.jpg'
);

function resolveOutputDimensions(
  aspectRatio: string,
  resolution: string,
  sceneCount: number
): {
  width: number;
  height: number;
} {
  // Use 1080p for short/medium projects (<= 10 scenes when requested), 720p HD otherwise for fast reliable compilation
  const useFullHd = resolution === '1080p' && sceneCount <= 10;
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
      headers: { 'User-Agent': 'StoryFrame-MediaCompiler/2.0' },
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
 * Builds an animated FFmpeg Ken Burns zoompan/scale + subtle color-grade filter string.
 */
function buildCameraMotionFilter(params: {
  cameraMovement: string;
  width: number;
  height: number;
  fps: number;
  durationSec: number;
  preCropFilter?: string;
  colorGradeFilter: string;
  hasTransitions: boolean;
}): string {
  const totalFrames = Math.max(24, Math.round(params.durationSec * params.fps));
  const lower = (params.cameraMovement || '').toLowerCase();
  const baseW = Math.round(params.width * 1.18);
  const baseH = Math.round(params.height * 1.18);
  const preCrop = params.preCropFilter ? `${params.preCropFilter},` : '';
  const scaleBase = `${preCrop}scale=${baseW}:${baseH}:force_original_aspect_ratio=increase,crop=${baseW}:${baseH}`;

  let zoomExpr = `min(zoom+0.0009,1.14)`;
  let xExpr = `iw/2-(iw/zoom/2)`;
  let yExpr = `ih/2-(ih/zoom/2)`;

  if (lower.includes('out')) {
    zoomExpr = `if(lte(on,1),1.14,max(1.00,zoom-0.0009))`;
  } else if (lower.includes('orbital') || lower.includes('pan')) {
    zoomExpr = `1.10`;
    xExpr = `(iw-iw/zoom)*on/${totalFrames}`;
  } else if (lower.includes('crane') || lower.includes('ascend')) {
    zoomExpr = `1.10`;
    yExpr = `(ih-ih/zoom)*(1-on/${totalFrames})`;
  } else if (lower.includes('macro') || lower.includes('rack')) {
    zoomExpr = `min(zoom+0.0014,1.18)`;
  }

  // Only fade outermost boundaries when xfade handles inner transitions
  const fadeClause = params.hasTransitions
    ? ''
    : `fade=t=in:st=0:d=0.25,fade=t=out:st=${Math.max(
        0,
        Number((params.durationSec - 0.25).toFixed(2))
      )}:d=0.25,`;

  // Convert full-range JPEG stills to limited range; FFmpeg 8+ keeps them as yuvj420p otherwise.
  return `${scaleBase},zoompan=z='${zoomExpr}':x='${xExpr}':y='${yExpr}':d=${totalFrames}:s=${params.width}x${params.height}:fps=${params.fps},${fadeClause}${params.colorGradeFilter},scale=out_range=tv,format=yuv420p,setsar=1`;
}

/**
 * Generates a subtle warm stereo ambient music bed WAV matched to the video's mood (`audioCue`).
 */
async function synthesizeAmbientMusicBedWav(params: {
  destPath: string;
  durationSec: number;
  audioCueSummary: string;
  isDarkMood: boolean;
}): Promise<void> {
  const sampleRate = 48000;
  const totalSamples = Math.max(sampleRate, Math.ceil(params.durationSec * sampleRate));
  const numChannels = 2;
  const dataBytes = totalSamples * numChannels * 2;
  const buffer = Buffer.alloc(44 + dataBytes);

  buffer.write('RIFF', 0);
  buffer.writeUInt32LE(36 + dataBytes, 4);
  buffer.write('WAVE', 8);
  buffer.write('fmt ', 12);
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(numChannels, 22);
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * numChannels * 2, 28);
  buffer.writeUInt16LE(numChannels * 2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write('data', 36);
  buffer.writeUInt32LE(dataBytes, 40);

  // Choose warm minor pad for lo-fi/night moods, airy major fifth for daylight/documentary
  const isLoFi =
    params.isDarkMood || /lo-fi|lofi|piano|night|ambient|rain/i.test(params.audioCueSummary);
  const f1 = isLoFi ? 110.0 : 130.81; // A2 or C3
  const f2 = isLoFi ? 164.81 : 196.0; // E3 or G3
  const f3 = isLoFi ? 261.63 : 329.63; // C4 or E4

  const fadeInSamples = Math.floor(0.75 * sampleRate);
  const fadeOutSamples = Math.floor(1.0 * sampleRate);

  for (let i = 0; i < totalSamples; i++) {
    const t = i / sampleRate;
    const inEnv = i < fadeInSamples ? i / fadeInSamples : 1;
    const rem = totalSamples - 1 - i;
    const outEnv = rem < fadeOutSamples ? rem / fadeOutSamples : 1;
    const pulse = 0.8 + 0.2 * Math.sin(2 * Math.PI * 0.22 * t);
    const env = Math.min(inEnv, outEnv) * pulse * 0.24;

    const lWave =
      0.5 * Math.sin(2 * Math.PI * f1 * t) +
      0.32 * Math.sin(2 * Math.PI * f2 * t + 0.4) +
      0.18 * Math.sin(2 * Math.PI * f3 * t + 0.9);
    const rWave =
      0.5 * Math.sin(2 * Math.PI * f1 * t + 0.15) +
      0.32 * Math.sin(2 * Math.PI * (f2 * 1.002) * t + 0.7) +
      0.18 * Math.sin(2 * Math.PI * f3 * t + 1.3);

    const lSample = Math.max(-32767, Math.min(32767, Math.floor(lWave * env * 32767)));
    const rSample = Math.max(-32767, Math.min(32767, Math.floor(rWave * env * 32767)));
    const offset = 44 + i * 4;
    buffer.writeInt16LE(lSample, offset);
    buffer.writeInt16LE(rSample, offset + 2);
  }

  await fs.writeFile(params.destPath, buffer);
}

function formatAssTimestamp(seconds: number): string {
  const safe = Math.max(0, seconds);
  const hrs = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = Math.floor(safe % 60);
  const centis = Math.min(99, Math.floor((safe - Math.floor(safe)) * 100));
  return `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(
    2,
    '0'
  )}.${String(centis).padStart(2, '0')}`;
}

export interface TimelineSubtitleSegment {
  sceneStartSec: number;
  voiceDelaySec: number;
  voiceDurationSec: number;
  sceneDurationSec: number;
  narrationText: string;
  captionCues?: CompilerCaptionCue[] | null;
}

/**
 * Generates an `.ass` subtitle document positioned cleanly in the lower-middle safe zone
 * for 9:16 vertical shorts (or bottom-center for 16:9 / 1:1), synced strictly to sanitized narration.
 */
export function buildAssSubtitlesDocument(params: {
  width: number;
  height: number;
  aspectRatio: string;
  segments: TimelineSubtitleSegment[];
}): { assContent: string; dialogueCount: number } {
  const isVertical = params.aspectRatio === '9:16';
  const fontSize = isVertical
    ? Math.max(36, Math.round(params.width * 0.056))
    : Math.max(34, Math.round(params.height * 0.05));
  const marginV = isVertical
    ? Math.round(params.height * 0.21) // Safe lower-middle zone above TikTok/Reels/Shorts UI
    : Math.round(params.height * 0.085);

  const header = [
    '[Script Info]',
    'ScriptType: v4.00+',
    `PlayResX: ${params.width}`,
    `PlayResY: ${params.height}`,
    'WrapStyle: 1',
    'ScaledBorderAndShadow: yes',
    '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    `Style: Default,Liberation Sans,${fontSize},&H00FFFFFF,&H0000FFFF,&H000A0F18,&H88000000,-1,0,0,0,100,100,0.4,0,1,3.2,1.2,2,48,48,${marginV},1`,
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
  ];

  const events: string[] = [];

  for (const seg of params.segments) {
    const cleanText = sanitizeNarrationForTts(seg.narrationText || '');
    if (!cleanText) continue;

    const voiceStart = seg.sceneStartSec + seg.voiceDelaySec;
    const voiceSpan = Math.max(0.6, seg.voiceDurationSec);

    if (seg.captionCues && seg.captionCues.length > 0) {
      const lastCueEnd = Math.max(...seg.captionCues.map((c) => c.endSec), 0.1);
      const scale = lastCueEnd > 0 ? voiceSpan / Math.max(voiceSpan, lastCueEnd) : 1;

      for (const cue of seg.captionCues) {
        const cleanCue = sanitizeNarrationForTts(cue.text);
        if (!cleanCue) continue;
        const st = voiceStart + Math.max(0, cue.startSec * scale);
        const en = Math.min(
          seg.sceneStartSec + seg.sceneDurationSec - 0.05,
          Math.max(st + 0.25, voiceStart + cue.endSec * scale)
        );
        events.push(
          `Dialogue: 0,${formatAssTimestamp(st)},${formatAssTimestamp(en)},Default,,0,0,0,,${cleanCue.replace(/\r?\n/g, ' ')}`
        );
      }
      continue;
    }

    // Group words cleanly along natural punctuation and clause boundaries
    const lines = splitTextIntoSubtitlePhrases(cleanText, {
      maxWordsPerLine: isVertical ? 4 : 5,
      maxCharsPerLine: isVertical ? 28 : 38,
    });
    if (lines.length === 0) continue;

    const totalWeight = lines.reduce((acc, l) => acc + Math.max(4, l.length), 0);
    let cursor = voiceStart;

    for (const line of lines) {
      const share = Math.max(4, line.length) / Math.max(1, totalWeight);
      const lineDur = share * voiceSpan;
      const st = cursor;
      const en = Math.min(
        seg.sceneStartSec + seg.sceneDurationSec - 0.04,
        st + Math.max(0.28, lineDur)
      );
      events.push(
        `Dialogue: 0,${formatAssTimestamp(st)},${formatAssTimestamp(en)},Default,,0,0,0,,${line}`
      );
      cursor = en;
    }
  }

  return {
    assContent: [...header, ...events].join('\n') + '\n',
    dialogueCount: events.length,
  };
}

function escapeFFmpegFilterPath(filePath: string): string {
  return filePath.replace(/\\/g, '/').replace(/:/g, '\\:').replace(/'/g, "\\'");
}

function parseFpsFraction(rawRate: string | undefined): number {
  if (!rawRate) return 0;
  const parts = rawRate.split('/').map(Number);
  if (parts.length === 2 && parts[1] > 0) {
    return Number((parts[0] / parts[1]).toFixed(2));
  }
  return Number(Number(rawRate).toFixed(2)) || 0;
}

/**
 * Runs a strict post-render QA inspection via `ffprobe`, `volumedetect`, `silencedetect`,
 * and `freezedetect` and logs structured broadcast metrics.
 */
export async function runPostRenderQaCheck(
  filePath: string,
  expectedMinDurationSec = 1
): Promise<PostRenderQaReport> {
  const { stdout } = await execFileAsync(
    'ffprobe',
    ['-v', 'quiet', '-print_format', 'json', '-show_format', '-show_streams', filePath],
    { timeout: 15000 }
  );
  const parsed = JSON.parse(stdout || '{}');
  const streams: Array<{
    codec_type?: string;
    codec_name?: string;
    profile?: string;
    level?: number;
    width?: number;
    height?: number;
    r_frame_rate?: string;
    avg_frame_rate?: string;
    bit_rate?: string;
    sample_rate?: string;
    channels?: number;
    start_time?: string;
  }> = parsed.streams || [];

  const videoStream = streams.find((s) => s.codec_type === 'video');
  const audioStream = streams.find((s) => s.codec_type === 'audio');
  if (!videoStream) {
    throw new Error('Post-render QA failed: output MP4 is missing a valid video stream.');
  }

  const width = Number(videoStream.width || 0);
  const height = Number(videoStream.height || 0);
  const fps = parseFpsFraction(videoStream.r_frame_rate || videoStream.avg_frame_rate);
  const codecProfile = String(videoStream.profile || 'unknown');
  const rawLevel = Number(videoStream.level || 0);
  const codecLevel = rawLevel > 0 ? (rawLevel / 10).toFixed(1) : 'unknown';
  const videoBitrateKbps = Math.round(
    Number(videoStream.bit_rate || parsed.format?.bit_rate || 0) / 1000
  );
  const audioCodec = String(audioStream?.codec_name || 'none');
  const audioSampleRate = Number(audioStream?.sample_rate || 0);
  const audioChannels = Number(audioStream?.channels || 0);
  const audioBitrateKbps = Math.round(Number(audioStream?.bit_rate || 0) / 1000);
  const videoStartTimeSec = Number(Number(videoStream.start_time || 0).toFixed(4));
  const audioStartTimeSec = Number(Number(audioStream?.start_time || 0).toFixed(4));
  const avStartOffsetSec = Number(Math.abs(videoStartTimeSec - audioStartTimeSec).toFixed(4));
  const exactDurationSec = Number(Number(parsed.format?.duration || 0).toFixed(3));

  // Audio volume + silence check
  const { stderr: audioAuditOut } = await execFileAsync(
    'ffmpeg',
    [
      '-hide_banner',
      '-i',
      filePath,
      '-vn',
      '-af',
      'volumedetect,silencedetect=noise=-48dB:d=2.2',
      '-f',
      'null',
      '-',
    ],
    { timeout: 15000 }
  ).catch(() => ({ stderr: '', stdout: '' }));

  const maxVolMatch = audioAuditOut.match(/max_volume:\s*([-\d.]+)\s*dB/i);
  const meanVolMatch = audioAuditOut.match(/mean_volume:\s*([-\d.]+)\s*dB/i);
  const maxVolumeDb = maxVolMatch ? Number(maxVolMatch[1]) : null;
  const meanVolumeDb = meanVolMatch ? Number(meanVolMatch[1]) : null;
  const silentSegmentsCount = (audioAuditOut.match(/silence_start:/g) || []).length;
  const clippedAudio = maxVolumeDb !== null && maxVolumeDb >= 0.0;

  // Video near-static/frozen segment check (only flags prolonged >= 7.5s freezes)
  const { stderr: freezeAuditOut } = await execFileAsync(
    'ffmpeg',
    [
      '-hide_banner',
      '-i',
      filePath,
      '-an',
      '-vf',
      'freezedetect=n=0.002:d=7.5',
      '-f',
      'null',
      '-',
    ],
    { timeout: 20000 }
  ).catch(() => ({ stderr: '', stdout: '' }));
  const nearStaticScenesCount = (freezeAuditOut.match(/lavfi\.freezedetect\.freeze_start/g) || []).length;

  const flags: string[] = [];
  if (!/high/i.test(codecProfile)) {
    flags.push(`Unexpected H.264 profile "${codecProfile}" (expected High).`);
  }
  if (Math.abs(fps - 30) > 0.5) {
    flags.push(`Unexpected FPS ${fps} (expected 30).`);
  }
  if (audioSampleRate !== 48000 || audioCodec !== 'aac') {
    flags.push(`Audio format mismatch (${audioCodec} ${audioSampleRate}Hz; expected aac 48000Hz).`);
  }
  if (avStartOffsetSec > 0.015 || Math.abs(videoStartTimeSec) > 0.015 || Math.abs(audioStartTimeSec) > 0.015) {
    flags.push(
      `Non-zero A/V start timestamp (video=${videoStartTimeSec}s, audio=${audioStartTimeSec}s).`
    );
  }
  if (clippedAudio) {
    flags.push(`Audio clipping detected (max_volume=${maxVolumeDb} dB).`);
  }
  if (silentSegmentsCount > 0 && exactDurationSec >= 4) {
    flags.push(`${silentSegmentsCount} prolonged silent audio gap(s) (>2.2s) detected.`);
  }
  if (nearStaticScenesCount > 0) {
    flags.push(`${nearStaticScenesCount} near-static video segment(s) detected.`);
  }
  if (exactDurationSec < expectedMinDurationSec * 0.8) {
    flags.push(`Output shorter than expected (${exactDurationSec}s).`);
  }

  const report: PostRenderQaReport = {
    passed: flags.length === 0,
    resolution: `${width}x${height}`,
    width,
    height,
    fps,
    videoCodec: videoStream.codec_name || 'h264',
    codecProfile,
    codecLevel,
    videoBitrateKbps,
    audioCodec,
    audioSampleRate,
    audioChannels,
    audioBitrateKbps,
    videoStartTimeSec,
    audioStartTimeSec,
    avStartOffsetSec,
    exactDurationSec,
    maxVolumeDb,
    meanVolumeDb,
    clippedAudio,
    silentSegmentsCount,
    nearStaticScenesCount,
    flags,
  };

  console.info(
    `[StoryFrame Post-Render QA] ${report.resolution} @ ${report.fps}fps | ${report.videoCodec} (${report.codecProfile} L${report.codecLevel}) ${report.videoBitrateKbps}kbps | ${report.audioCodec} ${report.audioSampleRate}Hz ${report.audioChannels}ch ${report.audioBitrateKbps}kbps | start V=${report.videoStartTimeSec.toFixed(
      3
    )}s A=${report.audioStartTimeSec.toFixed(3)}s | dur=${report.exactDurationSec.toFixed(
      2
    )}s | flags=${flags.length === 0 ? 'NONE' : flags.join('; ')}`
  );

  return report;
}

/**
 * Legacy helper preserved for compatibility; now delegates to `runPostRenderQaCheck`.
 */
export async function probeCompiledMp4(filePath: string): Promise<{
  videoCodec: string;
  audioCodec: string;
  durationSec: number;
  width: number;
  height: number;
}> {
  const qa = await runPostRenderQaCheck(filePath, 0.5);
  return {
    videoCodec: qa.videoCodec,
    audioCodec: qa.audioCodec,
    durationSec: Math.max(1, Math.round(qa.exactDurationSec)),
    width: qa.width,
    height: qa.height,
  };
}

/**
 * Compiles a broadcast-grade H.264 High Profile (30 fps, CRF 21, +faststart) + 48kHz/160k AAC MP4 master
 * with audio-driven scene durations (+0.35s breathing room), 0.05s voice fades, visual QA gating,
 * 0.25s crossfades, ducked ambient music bed, consistent color grading, and burned-in 9:16 subtitles.
 */
export async function compileRealMp4MasterFromScenes(params: {
  scenes: CompilerSceneInput[];
  aspectRatio?: string;
  resolution?: string;
  fps?: number;
  maxDurationPerSceneSec?: number;
  globalStyle?: GlobalStyleBible | null;
  enableMusicBed?: boolean;
  burnSubtitles?: boolean;
}): Promise<CompiledMp4Master> {
  const fps = params.fps ?? 30;
  const aspectRatio = params.aspectRatio || '9:16';
  const inputScenes =
    params.scenes.length > 0
      ? params.scenes.slice(0, 20)
      : [
          {
            sceneNumber: 1,
            title: 'StoryFrame Master Sequence',
            durationSec: 4,
            narrationText: 'Focused execution turns creative momentum into measurable real-world progress.',
            cameraMovement: 'Slow Dolly In',
            imageUrl: '/assets/images/scene_cyberpunk_laboratory_1796698003884.jpg',
          },
        ];

  const { width, height } = resolveOutputDimensions(
    aspectRatio,
    params.resolution || '720p',
    inputScenes.length
  );

  const isDarkMood = Boolean(params.globalStyle?.is_dark_night_mood);
  const colorGradeFilter = isDarkMood
    ? 'eq=contrast=1.06:saturation=0.98:brightness=-0.025,colorbalance=rs=-0.025:gs=-0.015:bs=0.03:rh=-0.03:gh=-0.02:bh=0.02'
    : 'eq=contrast=1.05:saturation=1.06:brightness=0.0';
  // Indoor stock B-roll receives deeper highlight compression & warmth pull-down so bright typing clips match surrounding night scenes
  const stockBrollColorGradeFilter = isDarkMood
    ? "eq=contrast=1.08:saturation=0.88:brightness=-0.075:gamma=0.90,curves=all='0/0 0.5/0.43 1/0.84',colorbalance=rs=-0.03:gs=-0.02:bs=0.04:rh=-0.06:gh=-0.04:bh=0.04"
    : colorGradeFilter;

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sf-mp4-'));
  let hasRealAudioTracks = false;

  try {
    const hasTransitions = inputScenes.length > 1;
    const crossfadeSec = 0.25;
    const voiceDelaySec = 0.08; // Guarantees crossfade tail overlaps pure silence & aligns clean fade-in

    const segmentSpecs: Array<{
      path: string;
      dur: number;
      voiceDelaySec: number;
      voiceDurationSec: number;
      narrationText: string;
      audioCue: string;
      captionCues?: CompilerCaptionCue[] | null;
    }> = new Array(inputScenes.length);

    const renderSingleSegment = async (i: number) => {
      const sc = inputScenes[i];
      const maxPerScene = params.maxDurationPerSceneSec ?? 25;

      // 1. Resolve audio FIRST so scene duration is strictly audio-driven
      let audioFilePath: string | null = null;
      if (sc.audioClipUrl?.startsWith('data:audio/')) {
        audioFilePath = await writeDataUriToFile(sc.audioClipUrl, tmpDir, `scene_${i}_audio`);
      } else if (sc.audioClipUrl?.startsWith('http')) {
        const candidate = path.join(tmpDir, `scene_${i}_audio.mp3`);
        const ok = await downloadSafeRemoteFile(sc.audioClipUrl, candidate, 7000);
        if (ok) audioFilePath = candidate;
      }

      let probedAudioSec = 0;
      if (audioFilePath) {
        hasRealAudioTracks = true;
        probedAudioSec = await probeMediaDurationSec(audioFilePath);
      }

      const explicitExact =
        sc.trimEndSec && sc.trimEndSec > (sc.trimStartSec ?? 0) + 0.4
          ? Number(sc.trimEndSec) - Number(sc.trimStartSec ?? 0)
          : sc.exactDurationSec && sc.exactDurationSec > 0.4
          ? Number(sc.exactDurationSec)
          : Number(sc.durationSec || 4);

      // Total scene duration = audio_duration + 0.35s breathing room (no double counting)
      const audioDrivenDur =
        probedAudioSec > 0.2
          ? Number((probedAudioSec + 0.35).toFixed(3))
          : explicitExact;

      const dur = Number(Math.max(1.8, Math.min(maxPerScene, audioDrivenDur)).toFixed(3));
      const voiceDurationSec =
        probedAudioSec > 0.2
          ? Math.min(probedAudioSec, Math.max(0.4, dur - voiceDelaySec - 0.15))
          : Math.max(0.8, dur - voiceDelaySec - 0.35);

      // 2. Resolve & QA-gate visual input (remote MP4 clip OR animated still keyframe)
      let videoFilePath: string | null = null;
      let autoCropFilter: string | undefined;

      if (sc.videoClipUrl && sc.videoClipUrl.startsWith('http')) {
        const candidate = path.join(tmpDir, `scene_${i}_clip.mp4`);
        const ok = await downloadSafeRemoteFile(sc.videoClipUrl, candidate, 9000);
        if (ok) {
          const qa = await inspectVisualAssetQuality({
            filePath: candidate,
            targetAspectRatio: aspectRatio,
            globalStyle: params.globalStyle,
          });
          if (qa.passed) {
            videoFilePath = candidate;
            autoCropFilter = qa.autoCropFilter;
          }
        }
      } else if (sc.videoClipUrl && sc.videoClipUrl.startsWith('data:video/')) {
        const candidate = await writeDataUriToFile(sc.videoClipUrl, tmpDir, `scene_${i}_clip`);
        if (candidate) {
          const qa = await inspectVisualAssetQuality({
            filePath: candidate,
            targetAspectRatio: aspectRatio,
            globalStyle: params.globalStyle,
          });
          if (qa.passed) {
            videoFilePath = candidate;
            autoCropFilter = qa.autoCropFilter;
          }
        }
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
          if (ok) {
            const qa = await inspectVisualAssetQuality({
              filePath: candidate,
              targetAspectRatio: aspectRatio,
              globalStyle: params.globalStyle,
            });
            if (qa.passed) {
              imageFilePath = candidate;
              autoCropFilter = qa.autoCropFilter;
            }
          }
        }
        if (!imageFilePath) {
          imageFilePath = DEFAULT_FALLBACK_IMAGE;
        }
      }

      const segmentOut = path.join(tmpDir, `segment_${String(i).padStart(3, '0')}.mp4`);

      // 3. Render intermediate normalized segment (exact duration, 48kHz stereo with 0.05s voice fades)
      const ffmpegArgs: string[] = ['-y', '-hide_banner', '-loglevel', 'error'];

      if (videoFilePath) {
        ffmpegArgs.push('-stream_loop', '-1', '-t', String(dur), '-i', videoFilePath);
      } else {
        ffmpegArgs.push('-loop', '1', '-t', String(dur), '-i', imageFilePath!);
      }

      if (audioFilePath) {
        ffmpegArgs.push('-i', audioFilePath);
      } else {
        ffmpegArgs.push('-f', 'lavfi', '-t', String(dur), '-i', 'anullsrc=r=48000:cl=stereo');
      }

      const preCrop = autoCropFilter ? `${autoCropFilter},` : '';
      const videoFilter = videoFilePath
        ? `${preCrop}scale=${width}:${height}:force_original_aspect_ratio=increase,crop=${width}:${height},fps=${fps},${stockBrollColorGradeFilter},scale=out_range=tv,format=yuv420p,setsar=1`
        : buildCameraMotionFilter({
            cameraMovement: sc.cameraMovement,
            width,
            height,
            fps,
            durationSec: dur,
            preCropFilter: autoCropFilter,
            colorGradeFilter,
            hasTransitions,
          });

      const voiceFadeOutStart = Math.max(0.05, Number((voiceDurationSec - 0.05).toFixed(3)));
      const delayMs = Math.round(voiceDelaySec * 1000);
      const audioFilter = audioFilePath
        ? `aresample=48000,aformat=channel_layouts=stereo,afade=t=in:st=0:d=0.05,afade=t=out:st=${voiceFadeOutStart}:d=0.05,adelay=${delayMs}|${delayMs},apad=whole_dur=${dur},atrim=0:${dur},asetpts=PTS-STARTPTS`
        : `aresample=48000,aformat=channel_layouts=stereo,apad=whole_dur=${dur},atrim=0:${dur},asetpts=PTS-STARTPTS`;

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
        '-profile:v',
        'high',
        '-bf',
        '0',
        '-preset',
        'ultrafast',
        '-crf',
        '15',
        '-pix_fmt',
        'yuv420p',
        '-r',
        String(fps),
        '-c:a',
        'aac',
        '-b:a',
        '192k',
        '-ar',
        '48000',
        '-ac',
        '2',
        segmentOut
      );

      await execFileAsync('ffmpeg', ffmpegArgs, { timeout: 35000 });
      segmentSpecs[i] = {
        path: segmentOut,
        dur,
        voiceDelaySec,
        voiceDurationSec,
        narrationText: sanitizeNarrationForTts(sc.narrationText || ''),
        audioCue: sc.audioCue || '',
        captionCues: sc.captionCues || null,
      };
    };

    // Process segments in parallel batches of 3 for fast server compilation
    for (let offset = 0; offset < inputScenes.length; offset += 3) {
      const batchIndices = [offset, offset + 1, offset + 2].filter(
        (idx) => idx < inputScenes.length
      );
      await Promise.all(batchIndices.map((idx) => renderSingleSegment(idx)));
    }

    // Compute exact crossfaded timeline timestamps per scene for tight subtitle sync
    const timelineSegments: TimelineSubtitleSegment[] = [];
    let timelineCursor = 0;
    for (let i = 0; i < segmentSpecs.length; i++) {
      const seg = segmentSpecs[i];
      const sceneStartSec = i === 0 ? 0 : Math.max(0, timelineCursor - crossfadeSec);
      timelineSegments.push({
        sceneStartSec,
        voiceDelaySec: seg.voiceDelaySec,
        voiceDurationSec: seg.voiceDurationSec,
        sceneDurationSec: seg.dur,
        narrationText: seg.narrationText,
        captionCues: seg.captionCues,
      });
      timelineCursor = sceneStartSec + seg.dur;
    }
    const masterDurationSec = Number(Math.max(1, timelineCursor).toFixed(3));

    // 4. Optional Burned-In Subtitles (.ass) synced to sanitized spoken timestamps
    const shouldBurnSubtitles = params.burnSubtitles !== false;
    const { assContent, dialogueCount } = buildAssSubtitlesDocument({
      width,
      height,
      aspectRatio,
      segments: timelineSegments,
    });
    const assPath = path.join(tmpDir, 'subtitles.ass');
    if (shouldBurnSubtitles && dialogueCount > 0) {
      await fs.writeFile(assPath, assContent, 'utf8');
    }

    // 5. Optional Ambient Music Bed ducked -20dB under narration via sidechaincompress + alimiter
    const enableMusicBed = params.enableMusicBed !== false;
    const musicBedPath = path.join(tmpDir, 'music_bed.wav');
    if (enableMusicBed) {
      await synthesizeAmbientMusicBedWav({
        destPath: musicBedPath,
        durationSec: masterDurationSec + 0.5,
        audioCueSummary: segmentSpecs.map((s) => s.audioCue).filter(Boolean).join(' '),
        isDarkMood,
      });
    }

    // 6. Final Master Finishing Graph:
    //    - 0.25s video xfade transitions + dip-to-black tail
    //    - Audio crossfade matching video overlap + ducked ambient music bed + alimiter
    //    - Burned-in 9:16 .ass subtitles
    //    - Broadcast H.264 High Profile L4.1 30fps CRF21 +faststart & AAC 48kHz 160k stereo @ start_time 0.000s
    const masterPath = path.join(tmpDir, 'master_compiled.mp4');
    const finalArgs: string[] = ['-y', '-hide_banner', '-loglevel', 'error'];

    for (const seg of segmentSpecs) {
      finalArgs.push('-i', seg.path);
    }
    const musicInputIdx = segmentSpecs.length;
    if (enableMusicBed) {
      finalArgs.push('-i', musicBedPath);
    }

    const filterParts: string[] = [];
    for (let i = 0; i < segmentSpecs.length; i++) {
      // Keep a constant frame rate after setpts so xfade accepts the stream on FFmpeg 7.0.2+.
      filterParts.push(`[${i}:v]setpts=PTS-STARTPTS,fps=${fps}[v${i}]`);
      filterParts.push(`[${i}:a]asetpts=PTS-STARTPTS[a${i}]`);
    }

    let currentVLabel = '[v0]';
    let currentALabel = '[a0]';

    if (segmentSpecs.length > 1) {
      let runningDuration = segmentSpecs[0].dur;
      for (let i = 1; i < segmentSpecs.length; i++) {
        const offset = Number(Math.max(0.1, runningDuration - crossfadeSec).toFixed(3));
        const nextV = i === segmentSpecs.length - 1 ? '[vx]' : `[vx${i}]`;
        const nextA = i === segmentSpecs.length - 1 ? '[ax]' : `[ax${i}]`;
        filterParts.push(
          `${currentVLabel}[v${i}]xfade=transition=fade:duration=${crossfadeSec}:offset=${offset}${nextV}`
        );
        filterParts.push(
          `${currentALabel}[a${i}]acrossfade=d=${crossfadeSec}:c1=tri:c2=tri${nextA}`
        );
        currentVLabel = nextV;
        currentALabel = nextA;
        runningDuration = offset + segmentSpecs[i].dur;
      }
    }

    // Subtle dip-to-black tail + optional burned-in ASS subtitles on master video stream
    const tailFadeOutStart = Math.max(0.2, Number((masterDurationSec - 0.3).toFixed(3)));
    const assClause =
      shouldBurnSubtitles && dialogueCount > 0
        ? `,ass='${escapeFFmpegFilterPath(assPath)}'`
        : '';
    filterParts.push(
      `${currentVLabel}fade=t=in:st=0:d=0.2,fade=t=out:st=${tailFadeOutStart}:d=0.28${assClause},scale=out_range=tv,format=yuv420p,setsar=1,setpts=PTS-STARTPTS[v_final]`
    );

    if (enableMusicBed) {
      filterParts.push(
        `[${musicInputIdx}:a]aresample=48000,aformat=channel_layouts=stereo,atrim=0:${masterDurationSec},asetpts=PTS-STARTPTS,volume=0.10[bg_quiet]`
      );
      filterParts.push(`${currentALabel}asplit=2[vo_sc][vo_mix]`);
      filterParts.push(
        `[bg_quiet][vo_sc]sidechaincompress=threshold=0.015:ratio=5:attack=30:release=350[bg_ducked]`
      );
      filterParts.push(
        `[vo_mix][bg_ducked]amix=inputs=2:duration=first:normalize=0,alimiter=limit=0.94,aresample=async=1:first_pts=0,asetpts=PTS-STARTPTS[a_final]`
      );
    } else {
      filterParts.push(
        `${currentALabel}alimiter=limit=0.94,aresample=async=1:first_pts=0,asetpts=PTS-STARTPTS[a_final]`
      );
    }

    finalArgs.push(
      '-filter_complex',
      filterParts.join(';'),
      '-map',
      '[v_final]',
      '-map',
      '[a_final]',
      '-c:v',
      'libx264',
      '-profile:v',
      'high',
      '-level:v',
      '4.1',
      '-bf',
      '0',
      '-pix_fmt',
      'yuv420p',
      '-r',
      String(fps),
      '-crf',
      '21',
      '-preset',
      'medium',
      '-use_editlist',
      '0',
      '-movflags',
      '+faststart',
      '-c:a',
      'aac',
      '-b:a',
      '160k',
      '-ar',
      '48000',
      '-ac',
      '2',
      '-start_at_zero',
      '-avoid_negative_ts',
      'make_zero',
      masterPath
    );

    await execFileAsync('ffmpeg', finalArgs, { timeout: 90000 });

    const qaReport = await runPostRenderQaCheck(masterPath, masterDurationSec * 0.85);
    const mp4Buffer = await fs.readFile(masterPath);
    if (mp4Buffer.byteLength < 1024) {
      throw new Error('Compiled MP4 buffer failed integrity check (unexpectedly small output).');
    }

    return {
      mp4Buffer,
      fileSizeBytes: mp4Buffer.byteLength,
      durationSec: Math.max(1, Math.round(qaReport.exactDurationSec)),
      exactDurationSec: qaReport.exactDurationSec,
      videoCodec: qaReport.videoCodec,
      audioCodec: qaReport.audioCodec,
      width: qaReport.width || width,
      height: qaReport.height || height,
      sceneCount: segmentSpecs.length,
      hasRealAudioTracks,
      subtitlesAssContent: dialogueCount > 0 ? assContent : undefined,
      qaReport,
    };
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}
