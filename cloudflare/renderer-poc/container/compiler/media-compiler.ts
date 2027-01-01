import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { readResponseBodyWithLimit, validateSafeExternalUrl } from './safe-url.ts';
import {
  sanitizeNarrationForTts,
  splitTextIntoSubtitlePhrases,
  type GlobalStyleBible,
} from './script-sanitizer-and-bible.ts';
import {
  inspectVisualAssetQuality,
  probeMediaDurationSec,
} from './visual-qa-gate.ts';
import {
  type AudioBedPreset,
  type CaptionStylePreset,
  type VoiceEnergyLevel,
  normalizeAudioBedPreset,
  normalizeCaptionStylePreset,
} from './production-presets.ts';

const execFileAsync = promisify(execFile);

export interface CompilerCaptionCue {
  startSec: number;
  endSec: number;
  text: string;
}

import { MAX_SCENES } from './scene-planner.ts';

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
  voicePace?: number;
  pauseAfterSec?: number;
  voiceEnergy?: VoiceEnergyLevel;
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

export interface CompiledMp4MasterFile extends Omit<CompiledMp4Master, 'mp4Buffer'> {
  mp4FilePath: string;
  cleanup: () => Promise<void>;
}

export interface CompileRealMp4MasterParams {
  scenes: CompilerSceneInput[];
  aspectRatio?: string;
  resolution?: string;
  fps?: number;
  maxDurationPerSceneSec?: number;
  targetDurationSec?: number;
  globalStyle?: GlobalStyleBible | null;
  enableMusicBed?: boolean;
  burnSubtitles?: boolean;
  captionStyle?: CaptionStylePreset;
  audioBedPreset?: AudioBedPreset;
  outputMode?: 'buffer' | 'file';
}

const MAX_REMOTE_MEDIA_BYTES = 25 * 1024 * 1024; // 25 MB safety limit per remote clip
const PUBLIC_ASSETS_ROOT = path.resolve(process.cwd(), 'public');
const DEFAULT_FALLBACK_IMAGE = path.resolve(
  PUBLIC_ASSETS_ROOT,
  'assets/images/scene_cyberpunk_laboratory_1796698003884.jpg'
);

export function resolveOutputDimensions(
  aspectRatio: string,
  resolution: string,
  sceneCount: number
): {
  width: number;
  height: number;
} {
  // Keep 1080p to compact projects; larger scene graphs stay at 720p to bound FFmpeg memory.
  const useFullHd = resolution === '1080p' && sceneCount <= 8;
  if (aspectRatio === '9:16') {
    return useFullHd ? { width: 1080, height: 1920 } : { width: 720, height: 1280 };
  }
  if (aspectRatio === '1:1') {
    return useFullHd ? { width: 1080, height: 1080 } : { width: 720, height: 720 };
  }
  if (aspectRatio === '4:5') {
    return useFullHd ? { width: 1080, height: 1350 } : { width: 720, height: 900 };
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
      redirect: 'error',
    });
    if (!res.ok || !res.body) return false;
    const declaredLength = res.headers.get('content-length');
    if (declaredLength !== null && Number(declaredLength) > MAX_REMOTE_MEDIA_BYTES) return false;
    const reader = res.body.getReader();
    const chunks: Buffer[] = [];
    let totalBytes = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      totalBytes += value.byteLength;
      if (totalBytes > MAX_REMOTE_MEDIA_BYTES) {
        await reader.cancel().catch(() => undefined);
        return false;
      }
      chunks.push(Buffer.from(value));
    }
    if (totalBytes === 0) return false;
    await fs.writeFile(destPath, Buffer.concat(chunks, totalBytes));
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
 * Builds a light Ken Burns zoompan filter string (mild supersample, zoompan at output size)
 * plus a subtle color-grade so static image scenes never sit frozen or shimmer.
 */
export function buildCameraMotionFilter(params: {
  cameraMovement: string;
  width: number;
  height: number;
  fps: number;
  durationSec: number;
  sceneIndex?: number;
  preCropFilter?: string;
  colorGradeFilter: string;
  hasTransitions: boolean;
}): string {
  const totalFrames = Math.max(24, Math.round(params.durationSec * params.fps));
  const denom = Math.max(1, totalFrames - 1);
  const lower = (params.cameraMovement || '').toLowerCase();
  const idx = Math.max(0, params.sceneIndex ?? 0);

  // Render source stills at 2x with Lanczos before zoompan, then downsample to delivery size.
  // This materially improves detail retention and reduces shimmer during visible camera motion.
  const longSide = Math.max(params.width, params.height);
  const shortSide = Math.min(params.width, params.height);
  const supersample = 2;
  const workLong = Math.round(longSide * supersample);
  const workShort = Math.round(shortSide * supersample);
  const workW = params.width >= params.height ? workLong : workShort;
  const workH = params.width >= params.height ? workShort : workLong;
  const preCrop = params.preCropFilter ? `${params.preCropFilter},` : '';
  const scaleBase = `${preCrop}scale=${workW}:${workH}:force_original_aspect_ratio=increase:flags=lanczos,crop=${workW}:${workH}`;

  const progress = `min(1,on/${denom})`;
  let zoomExpr = `1.00+0.12*${progress}`;
  let xExpr = `iw/2-(iw/zoom/2)`;
  let yExpr = `ih/2-(ih/zoom/2)`;

  if (lower.includes('static') || lower.includes('hold')) {
    // Explicit Static Hold: crisp locked frame with zero zoom/pan drift
    zoomExpr = `1.00`;
  } else if (lower.includes('pan left to right') || lower.includes('l->r')) {
    zoomExpr = `1.12`;
    xExpr = `(iw-iw/zoom)*(0.15+0.70*${progress})`;
  } else if (lower.includes('pan right to left') || lower.includes('r->l')) {
    zoomExpr = `1.12`;
    xExpr = `(iw-iw/zoom)*(0.85-0.70*${progress})`;
  } else if (lower.includes('tilt down')) {
    zoomExpr = `1.12`;
    yExpr = `(ih-ih/zoom)*(0.22+0.56*${progress})`;
  } else if (lower.includes('tilt up')) {
    zoomExpr = `1.12`;
    yExpr = `(ih-ih/zoom)*(0.78-0.56*${progress})`;
  } else if (lower.includes('zoom in')) {
    zoomExpr = `1.00+0.12*${progress}`;
  } else if (lower.includes('out') || lower.includes('pull')) {
    // Visibly smooth slow zoom-out: 1.12 -> 1.00
    zoomExpr = `1.12-0.12*${progress}`;
  } else if (lower.includes('orbital') || lower.includes('pan') || lower.includes('track')) {
    // Smooth horizontal pan at 1.12 base zoom (alternates L->R / R->L by sceneIndex)
    zoomExpr = `1.12`;
    xExpr =
      idx % 2 === 0
        ? `(iw-iw/zoom)*(0.15+0.70*${progress})`
        : `(iw-iw/zoom)*(0.85-0.70*${progress})`;
  } else if (lower.includes('crane') || lower.includes('ascend') || lower.includes('tilt')) {
    // Smooth vertical pan at 1.12 base zoom
    zoomExpr = `1.12`;
    yExpr =
      idx % 2 === 0
        ? `(ih-ih/zoom)*(0.78-0.56*${progress})`
        : `(ih-ih/zoom)*(0.22+0.56*${progress})`;
  } else {
    // Alternate motion patterns across scenes so consecutive stills never feel repetitive
    const pattern = idx % 4;
    if (pattern === 0) {
      // Smooth zoom-in: 1.00 -> 1.12
      zoomExpr = `1.00+0.12*${progress}`;
    } else if (pattern === 1) {
      // Smooth zoom-out: 1.12 -> 1.00
      zoomExpr = `1.12-0.12*${progress}`;
    } else if (pattern === 2) {
      // Smooth horizontal pan L -> R at 1.12 base zoom
      zoomExpr = `1.12`;
      xExpr = `(iw-iw/zoom)*(0.15+0.70*${progress})`;
    } else {
      // Smooth vertical pan bottom -> top at 1.12 base zoom
      zoomExpr = `1.12`;
      yExpr = `(ih-ih/zoom)*(0.78-0.56*${progress})`;
    }
  }

  // Only fade outermost boundaries when xfade handles inner transitions
  const fadeClause = params.hasTransitions
    ? ''
    : `fade=t=in:st=0:d=0.25,fade=t=out:st=${Math.max(
        0,
        Number((params.durationSec - 0.25).toFixed(2))
      )}:d=0.25,`;

  // Convert full-range JPEG stills to limited range; FFmpeg 8+ keeps them as yuvj420p otherwise.
  // zoompan renders directly at output size, so no extra downscale pass is needed.
  return `${scaleBase},zoompan=z='${zoomExpr}':x='${xExpr}':y='${yExpr}':d=${totalFrames + 2}:s=${params.width}x${params.height}:fps=${params.fps},${fadeClause}${params.colorGradeFilter},scale=out_range=tv,format=yuv420p,setsar=1`;
}

/**
 * Generates a stereo 48kHz music & optional scene-transition SFX bed WAV matched to the video's
 * mood (`audioCueSummary`) and selected `audioBedPreset` (`ambient_subtle` preserves the exact
 * default warm stereo pad unchanged).
 */
async function synthesizeAmbientMusicBedWav(params: {
  destPath: string;
  durationSec: number;
  audioCueSummary: string;
  isDarkMood: boolean;
  audioBedPreset?: AudioBedPreset;
  transitionTimestampsSec?: number[];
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

  const preset = normalizeAudioBedPreset(params.audioBedPreset);
  const isLoFi =
    preset === 'lofi_warm' ||
    (preset === 'ambient_subtle' &&
      (params.isDarkMood || /lo-fi|lofi|piano|night|ambient|rain/i.test(params.audioCueSummary)));

  // Fundamental chord intervals tuned per preset
  let f1 = isLoFi ? 110.0 : 130.81; // A2 or C3
  let f2 = isLoFi ? 164.81 : 196.0; // E3 or G3
  let f3 = isLoFi ? 261.63 : 329.63; // C4 or E4
  let f4 = 0;

  if (preset === 'cinematic_pulse') {
    f1 = 73.42; // D2 deep cello root
    f2 = 146.83; // D3
    f3 = 220.0; // A3 fifth
    f4 = 329.63; // E4 open sus2 color
  } else if (preset === 'lofi_warm') {
    f1 = 110.0; // A2
    f2 = 164.81; // E3
    f3 = 246.94; // B3 maj9 warmth
    f4 = 329.63; // E4
  } else if (preset === 'sci_fi_tension') {
    f1 = 65.41; // C2 sub drone
    f2 = 98.0; // G2 fifth
    f3 = 196.0; // G3
    f4 = 311.13; // Eb4 atmospheric minor third
  }

  const transitions =
    preset === 'ambient_subtle'
      ? []
      : (params.transitionTimestampsSec || []).filter((ts) => ts > 0.3 && ts < params.durationSec - 0.3);

  const fadeInSamples = Math.floor(0.75 * sampleRate);
  const fadeOutSamples = Math.floor(1.0 * sampleRate);

  // Deterministic lightweight noise state for clean soft air-whoosh SFX (no Math.random jitter)
  let lfsr = 0x13579bdf;
  let smoothNoise = 0;

  for (let i = 0; i < totalSamples; i++) {
    const t = i / sampleRate;
    const inEnv = i < fadeInSamples ? i / fadeInSamples : 1;
    const rem = totalSamples - 1 - i;
    const outEnv = rem < fadeOutSamples ? rem / fadeOutSamples : 1;

    const pulseRate =
      preset === 'cinematic_pulse' ? 0.5 : preset === 'sci_fi_tension' ? 0.33 : 0.22;
    const pulse = 0.8 + 0.2 * Math.sin(2 * Math.PI * pulseRate * t);
    const baseGain = preset === 'ambient_subtle' ? 0.24 : 0.28;
    const env = Math.min(inEnv, outEnv) * pulse * baseGain;

    let lWave =
      0.5 * Math.sin(2 * Math.PI * f1 * t) +
      0.32 * Math.sin(2 * Math.PI * f2 * t + 0.4) +
      0.18 * Math.sin(2 * Math.PI * f3 * t + 0.9);
    let rWave =
      0.5 * Math.sin(2 * Math.PI * f1 * t + 0.15) +
      0.32 * Math.sin(2 * Math.PI * (f2 * 1.002) * t + 0.7) +
      0.18 * Math.sin(2 * Math.PI * f3 * t + 1.3);

    if (f4 > 0) {
      const shimmer = 0.5 + 0.5 * Math.sin(2 * Math.PI * 0.16 * t);
      lWave = lWave * 0.86 + 0.14 * shimmer * Math.sin(2 * Math.PI * f4 * t);
      rWave = rWave * 0.86 + 0.14 * shimmer * Math.sin(2 * Math.PI * (f4 * 1.003) * t + 0.6);
    }

    // Subtle scene-matched transition SFX accents for enriched presets
    let sfxL = 0;
    let sfxR = 0;
    if (transitions.length > 0) {
      for (let ti = 0; ti < transitions.length; ti++) {
        const dt = t - transitions[ti];
        if (dt >= -0.18 && dt <= 0.28) {
          const norm = (dt + 0.18) / 0.46; // 0..1 across 0.46s window
          const sfxEnv = Math.sin(Math.PI * norm);
          if (preset === 'cinematic_pulse') {
            // Soft filtered air-whoosh + warm sub swell
            lfsr ^= lfsr << 13;
            lfsr ^= lfsr >>> 17;
            lfsr ^= lfsr << 5;
            const rawN = ((lfsr & 0xffff) / 32768 - 1);
            smoothNoise = smoothNoise * 0.92 + rawN * 0.08;
            const sweep = Math.sin(2 * Math.PI * (90 + 180 * norm) * t);
            const val = sfxEnv * (smoothNoise * 0.18 + sweep * 0.08);
            sfxL += val * (0.7 + 0.3 * norm);
            sfxR += val * (1.0 - 0.3 * norm);
          } else if (preset === 'lofi_warm') {
            // Soft Rhodes bell chime cue
            const chime = Math.sin(2 * Math.PI * 523.25 * t) * Math.exp(-Math.max(0, dt + 0.18) * 7);
            sfxL += chime * 0.09;
            sfxR += chime * 0.07;
          } else if (preset === 'sci_fi_tension') {
            // Deep sub-pulse + crisp high sonar glint
            const subPulse = Math.sin(2 * Math.PI * (55 + 25 * (1 - norm)) * t);
            const sonar = Math.sin(2 * Math.PI * 880 * t) * Math.exp(-Math.max(0, dt + 0.1) * 11);
            sfxL += sfxEnv * subPulse * 0.12 + sonar * 0.04;
            sfxR += sfxEnv * subPulse * 0.12 + sonar * 0.05;
          }
          break;
        }
      }
    }

    const lMixed = lWave * env + sfxL * Math.min(inEnv, outEnv);
    const rMixed = rWave * env + sfxR * Math.min(inEnv, outEnv);
    const lSample = Math.max(-32767, Math.min(32767, Math.floor(lMixed * 32767)));
    const rSample = Math.max(-32767, Math.min(32767, Math.floor(rMixed * 32767)));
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
  textOverlay?: string;
}

function emitAssPhraseEvents(params: {
  events: string[];
  text: string;
  startSec: number;
  endSec: number;
  captionStyle: CaptionStylePreset;
}): void {
  const cleanPhrase = params.text.replace(/\r?\n/g, ' ').replace(/\s+/g, ' ').trim();
  if (!cleanPhrase) return;
  const safeEnd = Math.max(params.startSec + 0.2, params.endSec);

  if (params.captionStyle === 'kinetic_word_highlight') {
    const words = cleanPhrase.split(/\s+/).filter(Boolean);
    if (words.length <= 1) {
      params.events.push(
        `Dialogue: 0,${formatAssTimestamp(params.startSec)},${formatAssTimestamp(safeEnd)},Default,,0,0,0,,{\\c&H0024BFFF&}${cleanPhrase}{\\c&H00FFFFFF&}`
      );
      return;
    }
    const totalChars = words.reduce((acc, w) => acc + Math.max(2, w.length), 0);
    const span = safeEnd - params.startSec;
    let wordCursor = params.startSec;
    for (let wi = 0; wi < words.length; wi++) {
      const share = Math.max(2, words[wi].length) / Math.max(1, totalChars);
      const wStart = wordCursor;
      const wEnd = wi === words.length - 1 ? safeEnd : Math.min(safeEnd, wordCursor + span * share);
      const highlightedLine = words
        .map((w, idx) =>
          idx === wi ? `{\\c&H0024BFFF&\\fscx108\\fscy108}${w}{\\c&H00FFFFFF&\\fscx100\\fscy100}` : w
        )
        .join(' ');
      params.events.push(
        `Dialogue: 0,${formatAssTimestamp(wStart)},${formatAssTimestamp(Math.max(wStart + 0.08, wEnd))},Default,,0,0,0,,${highlightedLine}`
      );
      wordCursor = wEnd;
    }
    return;
  }

  const displayText =
    params.captionStyle === 'bold_creator' ? cleanPhrase.toUpperCase() : cleanPhrase;
  params.events.push(
    `Dialogue: 0,${formatAssTimestamp(params.startSec)},${formatAssTimestamp(safeEnd)},Default,,0,0,0,,${displayText}`
  );
}

/**
 * Generates an `.ass` subtitle document positioned cleanly in the lower-middle safe zone
 * for 9:16 vertical shorts (or bottom-center for 16:9 / 1:1), synced strictly to sanitized narration
 * with selectable caption style presets (`classic_clean` preserves exact default subtitles unchanged).
 */
export function buildAssSubtitlesDocument(params: {
  width: number;
  height: number;
  aspectRatio: string;
  segments: TimelineSubtitleSegment[];
  captionStyle?: CaptionStylePreset;
}): { assContent: string; dialogueCount: number } {
  const captionStyle = normalizeCaptionStylePreset(params.captionStyle);
  const isVertical = params.aspectRatio === '9:16';
  const baseFontSize = isVertical
    ? Math.max(36, Math.round(params.width * 0.056))
    : Math.max(34, Math.round(params.height * 0.05));
  const fontSize =
    captionStyle === 'bold_creator'
      ? Math.round(baseFontSize * 1.12)
      : captionStyle === 'minimal_cinema'
      ? Math.round(baseFontSize * 0.88)
      : baseFontSize;
  const marginV = isVertical
    ? Math.round(params.height * (captionStyle === 'minimal_cinema' ? 0.18 : 0.21))
    : Math.round(params.height * 0.085);

  let styleLine = `Style: Default,Liberation Sans,${fontSize},&H00FFFFFF,&H0000FFFF,&H000A0F18,&H88000000,-1,0,0,0,100,100,0.4,0,1,3.2,1.2,2,48,48,${marginV},1`;
  if (captionStyle === 'kinetic_word_highlight') {
    styleLine = `Style: Default,Liberation Sans,${fontSize},&H00FFFFFF,&H0024BFFF,&H000A0F18,&H90000000,-1,0,0,0,100,100,0.5,0,1,3.6,1.6,2,44,44,${marginV},1`;
  } else if (captionStyle === 'bold_creator') {
    styleLine = `Style: Default,Liberation Sans,${fontSize},&H00FFFFFF,&H0000D4FF,&H0005070D,&HA0000000,-1,0,0,0,100,100,0.8,0,1,4.2,2.2,2,42,42,${marginV},1`;
  } else if (captionStyle === 'minimal_cinema') {
    styleLine = `Style: Default,Liberation Sans,${fontSize},&H00F8FAFC,&H00FFFFFF,&H00000000,&H99080C14,0,0,0,0,100,100,0.6,0,3,8,0,2,54,54,${marginV},1`;
  }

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
    styleLine,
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
        emitAssPhraseEvents({
          events,
          text: cleanCue,
          startSec: st,
          endSec: en,
          captionStyle,
        });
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
      emitAssPhraseEvents({
        events,
        text: line,
        startSec: st,
        endSec: en,
        captionStyle,
      });
      cursor = en;
    }
  }

  return {
    assContent: [...header, ...events].join('\n') + '\n',
    dialogueCount: events.length,
  };
}

function assTime(sec: number): string {
  const cs = Math.round(sec * 100);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${Math.floor(cs / 360000)}:${p(Math.floor(cs / 6000) % 60)}:${p(Math.floor(cs / 100) % 60)}.${p(cs % 100)}`;
}

export function buildHookOverlayEvents(
  _width: number,
  _height: number,
  _segments: TimelineSubtitleSegment[]
): string[] {
  // Editorial keyword banners are disabled by default. Keep only bottom-safe subtitles.
  return [];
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
    { timeout: Math.round(Math.max(15000, expectedMinDurationSec * 500)) }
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
    { timeout: Math.round(Math.max(15000, expectedMinDurationSec * 500)) }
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
    { timeout: Math.round(Math.max(20000, expectedMinDurationSec * 500)) }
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

export function extendSceneDurations(params: {
  segments: Array<{
    dur: number;
    voiceDurationSec: number;
    hasProbedAudio: boolean;
    maxPerScene: number;
    cameraMovement?: string | null;
    videoFilePath: string | null;
    temporalMotion?: boolean;
  }>;
  crossfadeSec: number;
  voiceDelaySec: number;
  minimumOutputDurationSec: number;
  enableMusicBed: boolean;
}): void {
  const { segments, crossfadeSec, voiceDelaySec, minimumOutputDurationSec, enableMusicBed } = params;
  const initialDurationSec = segments.reduce((sum, seg) => sum + seg.dur, 0)
    - crossfadeSec * (segments.length - 1);
  let remainingExtensionMs = Math.max(0, Math.round((minimumOutputDurationSec - initialDurationSec) * 1000));
  for (let i = 0; i < segments.length && remainingExtensionMs > 0; i++) {
    const seg = segments[i];
    const isStaticHold = /static|hold/i.test(seg.cameraMovement || '')
      && (!seg.videoFilePath || !seg.temporalMotion);
    let maxDuration = isStaticHold ? Math.min(seg.maxPerScene, 7) : seg.maxPerScene;
    if (!enableMusicBed) {
      if (!seg.hasProbedAudio) {
        maxDuration = seg.dur;
      } else {
        let gapSec = seg.dur - voiceDelaySec - seg.voiceDurationSec;
        let next = i + 1;
        while (next < segments.length && !segments[next].hasProbedAudio) {
          gapSec += segments[next].dur - crossfadeSec;
          next++;
        }
        if (next < segments.length) gapSec += voiceDelaySec - crossfadeSec;
        maxDuration = Math.min(maxDuration, seg.dur + Math.max(0, 1.8 - gapSec));
      }
    }
    const availableMs = Math.max(0, Math.round((maxDuration - seg.dur) * 1000));
    const extensionMs = Math.min(remainingExtensionMs, availableMs);
    seg.dur = Number((seg.dur + extensionMs / 1000).toFixed(3));
    remainingExtensionMs -= extensionMs;
  }
  if (remainingExtensionMs > 0) {
    throw new Error('Cannot reach the requested minimum duration within scene timing and audio limits; add scenes or enable music.');
  }
}

export function fitSceneDurationsToBudget(params: {
  segments: Array<{ dur: number; voiceDurationSec: number; hasProbedAudio: boolean }>;
  crossfadeSec: number;
  voiceDelaySec: number;
  maximumOutputDurationSec: number;
}): void {
  const { segments, crossfadeSec, voiceDelaySec, maximumOutputDurationSec } = params;
  const plannedDurationSec = segments.reduce((sum, seg) => sum + seg.dur, 0)
    - crossfadeSec * (segments.length - 1);
  let remainingTrimMs = Math.max(0, Math.round((plannedDurationSec - maximumOutputDurationSec) * 1000));
  for (let i = segments.length - 1; i >= 0 && remainingTrimMs > 0; i--) {
    const seg = segments[i];
    const originalPauseSec = seg.hasProbedAudio
      ? 0
      : Math.max(0, seg.dur - voiceDelaySec - seg.voiceDurationSec);
    const minimumDurationSec = seg.hasProbedAudio
      ? i === segments.length - 1
        ? voiceDelaySec + seg.voiceDurationSec + 0.12
        : voiceDelaySec + seg.voiceDurationSec + Math.max(0.12, crossfadeSec)
      : 1.8;
    const availableTrimMs = Math.max(0, Math.round((seg.dur - minimumDurationSec) * 1000));
    const trimMs = Math.min(remainingTrimMs, availableTrimMs);
    seg.dur = Number((seg.dur - trimMs / 1000).toFixed(3));
    if (!seg.hasProbedAudio && trimMs > 0) {
      seg.voiceDurationSec = Number(
        Math.max(0.8, seg.dur - voiceDelaySec - originalPauseSec).toFixed(3)
      );
    }
    remainingTrimMs -= trimMs;
  }
  if (remainingTrimMs > 0) {
    throw new Error('Cannot fit the requested duration while preserving voiced narration and crossfade tail margins.');
  }
}

/**
 * Compiles a broadcast-grade H.264 High Profile (30 fps, CRF 18, +faststart) + 48kHz/160k AAC MP4 master
 * with audio-driven scene durations (+0.35s breathing room), 0.05s voice fades, visual QA gating,
 * 0.25s crossfades, ducked ambient music bed, consistent color grading, and burned-in 9:16 subtitles.
 */
export function compileRealMp4MasterFromScenes(
  params: CompileRealMp4MasterParams & { outputMode: 'file' }
): Promise<CompiledMp4MasterFile>;
export function compileRealMp4MasterFromScenes(
  params: CompileRealMp4MasterParams & { outputMode?: 'buffer' }
): Promise<CompiledMp4Master>;
export async function compileRealMp4MasterFromScenes(
  params: CompileRealMp4MasterParams
): Promise<CompiledMp4Master | CompiledMp4MasterFile> {
  const fps = params.fps ?? 30;
  const aspectRatio = params.aspectRatio || '9:16';
  const inputScenes =
    params.scenes.length > 0
      ? params.scenes.slice(0, MAX_SCENES)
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

  let hasRealAudioTracks = false;
  let preserveTempDir = false;
  let tmpDir = '';

  try {
    const hasTransitions = inputScenes.length > 1;
    // Use concat for 9+ scenes: even a 10-input xfade graph can exceed memory on Render Free.
    const useHardCuts = inputScenes.length > 8;
    const crossfadeSec = useHardCuts ? 0 : 0.25;
    const voiceDelaySec = 0.08; // Guarantees crossfade tail overlaps pure silence & aligns clean fade-in
    const enableMusicBed = params.enableMusicBed !== false;
    const targetDurationSec = Number(params.targetDurationSec) > 0 ? Number(params.targetDurationSec) : null;
    const minimumOutputDurationSec = targetDurationSec
      ? Number((targetDurationSec * (targetDurationSec <= 60 ? 0.87 : 0.9)).toFixed(3))
      : 0;
    if (targetDurationSec && minimumOutputDurationSec > 0) {
      const maxPerScene = params.maxDurationPerSceneSec ?? 25;
      const optimisticMaximumSec = Number(
        (inputScenes.length * maxPerScene - crossfadeSec * (inputScenes.length - 1)).toFixed(3)
      );
      if (optimisticMaximumSec + 0.001 < minimumOutputDurationSec) {
        throw new Error(
          `Requested target cannot reach its minimum duration (${minimumOutputDurationSec}s): optimistic scene bound is ${optimisticMaximumSec}s for ${inputScenes.length} scenes.`
        );
      }
    }

    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sf-mp4-'));

    console.info(`[StoryFrame MP4] compile start: scenes=${inputScenes.length}, output=${width}x${height}, fps=${fps}, mode=${useHardCuts ? 'concat-hard-cuts' : 'crossfade'}, resolution=${params.resolution || '720p'}`);

    const segmentSpecs: Array<{
      path: string;
      dur: number;
      voiceDelaySec: number;
      voiceDurationSec: number;
      narrationText: string;
      audioCue: string;
      captionCues?: CompilerCaptionCue[] | null;
      textOverlay?: string;
    }> = new Array(inputScenes.length);

    const prepareSingleSegment = async (i: number) => {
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
        if (!Number.isFinite(probedAudioSec) || probedAudioSec <= 0.05) {
          throw new Error(`Supplied audio duration could not be probed for scene ${i + 1}.`);
        }
      }

      const explicitExact =
        sc.trimEndSec && sc.trimEndSec > (sc.trimStartSec ?? 0) + 0.4
          ? Number(sc.trimEndSec) - Number(sc.trimStartSec ?? 0)
          : sc.exactDurationSec && sc.exactDurationSec > 0.4
          ? Number(sc.exactDurationSec)
          : Number(sc.durationSec || 4);

      // Per-scene voice pacing (0.85x-1.15x), post-narration pause (0.15s-1.20s), and energy shaping
      const safeVoicePace =
        typeof sc.voicePace === 'number' && sc.voicePace >= 0.85 && sc.voicePace <= 1.15
          ? Number(sc.voicePace.toFixed(2))
          : 1.0;
      const safePauseAfterSec =
        typeof sc.pauseAfterSec === 'number' && sc.pauseAfterSec >= 0.15 && sc.pauseAfterSec <= 1.2
          ? Number(sc.pauseAfterSec.toFixed(2))
          : 0.35;
      const effectiveAudioSec =
        probedAudioSec > 0.2 ? Number((probedAudioSec / safeVoicePace).toFixed(3)) : 0;
      if (effectiveAudioSec > 0.2) {
        const trailingMarginSec = i === inputScenes.length - 1
          ? 0.12
          : Math.max(0.12, crossfadeSec);
        const narrationRequiredSec = voiceDelaySec + effectiveAudioSec + trailingMarginSec;
        if (narrationRequiredSec > maxPerScene) {
          throw new Error(
            `Narration cannot fit scene ${i + 1} within the ${maxPerScene}s cap: pace-adjusted narration requires ${narrationRequiredSec.toFixed(3)}s including voice delay and timing margins.`
          );
        }
      }

      // Total scene duration = audio_duration + pauseAfterSec breathing room (default 0.35s)
      const audioDrivenDur =
        effectiveAudioSec > 0.2
          ? Number((effectiveAudioSec + safePauseAfterSec).toFixed(3))
          : explicitExact;

      const dur = Number(Math.max(1.8, Math.min(maxPerScene, audioDrivenDur)).toFixed(3));
      const voiceDurationSec =
        effectiveAudioSec > 0.2
          ? Math.min(effectiveAudioSec, Math.max(0.4, dur - voiceDelaySec - 0.12))
          : Math.max(0.8, dur - voiceDelaySec - safePauseAfterSec);

      // Resolve and QA-gate visual input before allocating scene extensions (remote MP4 clip OR animated still keyframe)
      let videoFilePath: string | null = null;
      let autoCropFilter: string | undefined;
      let temporalMotion = false;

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
            temporalMotion = qa.hasTemporalMotion === true;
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
            temporalMotion = qa.hasTemporalMotion === true;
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

      return { audioFilePath, hasProbedAudio: effectiveAudioSec > 0.2, dur, voiceDurationSec, safeVoicePace, maxPerScene, videoFilePath, imageFilePath, autoCropFilter, cameraMovement: sc.cameraMovement, temporalMotion };
    };

    const preparedSegments: Array<Awaited<ReturnType<typeof prepareSingleSegment>>> = [];
    for (let i = 0; i < inputScenes.length; i++) {
      preparedSegments.push(await prepareSingleSegment(i));
    }

    extendSceneDurations({ segments: preparedSegments, crossfadeSec, voiceDelaySec, minimumOutputDurationSec, enableMusicBed });
    const maximumOutputDurationSec = targetDurationSec
      ? targetDurationSec <= 60
        ? Math.min(58.5, Number((targetDurationSec * 0.975).toFixed(3)))
        : Number((targetDurationSec * 1.05).toFixed(3))
      : Number((preparedSegments.reduce((sum, seg) => sum + seg.dur, 0)
        - crossfadeSec * (preparedSegments.length - 1) + 0.5).toFixed(3));
    fitSceneDurationsToBudget({
      segments: preparedSegments,
      crossfadeSec,
      voiceDelaySec,
      maximumOutputDurationSec,
    });
    const plannedDurationSec = Number((preparedSegments.reduce((sum, seg) => sum + seg.dur, 0)
      - crossfadeSec * (preparedSegments.length - 1)).toFixed(3));
    if (plannedDurationSec > maximumOutputDurationSec) {
      throw new Error(`Assembled timeline exceeds production duration cap (${maximumOutputDurationSec}s): ${plannedDurationSec}s.`);
    }

    const renderSingleSegment = async (i: number) => {
      const sc = inputScenes[i];
      const { audioFilePath, dur, voiceDurationSec, safeVoicePace, videoFilePath, imageFilePath, autoCropFilter } = preparedSegments[i];

      const segmentOut = path.join(tmpDir, `segment_${String(i).padStart(3, '0')}.mp4`);

      // 3. Render intermediate normalized segment (exact duration, 48kHz stereo with 0.05s voice fades)
      const ffmpegArgs: string[] = ['-y', '-hide_banner', '-loglevel', 'error', '-filter_threads', '1'];

      if (videoFilePath) {
        ffmpegArgs.push('-stream_loop', '-1', '-t', String(dur), '-i', videoFilePath);
      } else {
        // Feed a single still frame directly into zoompan so `on` advances cleanly at 30fps without freeze/stutter
        ffmpegArgs.push('-i', imageFilePath!);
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
            sceneIndex: i,
            preCropFilter: autoCropFilter,
            colorGradeFilter,
            hasTransitions,
          });

      const voiceFadeOutStart = Math.max(0.05, Number((voiceDurationSec - 0.05).toFixed(3)));
      const delayMs = Math.round(voiceDelaySec * 1000);
      const tempoClause = safeVoicePace !== 1.0 ? `atempo=${safeVoicePace},` : '';
      const energyClause =
        sc.voiceEnergy === 'energetic'
          ? 'equalizer=f=2800:width_type=o:width=1.4:g=2.0,volume=1.12,'
          : sc.voiceEnergy === 'calm'
          ? 'treble=g=-2.0,volume=0.92,'
          : '';
      const audioFilter = audioFilePath
        ? `${tempoClause}${energyClause}aresample=48000,aformat=channel_layouts=stereo,afade=t=in:st=0:d=0.05,afade=t=out:st=${voiceFadeOutStart}:d=0.05,adelay=${delayMs}|${delayMs},apad=whole_dur=${dur},atrim=0:${dur},asetpts=PTS-STARTPTS`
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
        '-threads',
        '1',
        segmentOut
      );

      // Scale the timeout with scene length so a slow shared CPU can finish.
      // A 5.7s scene needs far more than 85s on a free 0.1-CPU instance.
      await execFileAsync('ffmpeg', ffmpegArgs, {
        timeout: Math.round(Math.max(180000, dur * 45000)),
      });
      segmentSpecs[i] = {
        path: segmentOut,
        dur,
        voiceDelaySec,
        voiceDurationSec,
        narrationText: sanitizeNarrationForTts(sc.narrationText || ''),
        audioCue: sc.audioCue || '',
        captionCues: sc.captionCues || null,
        textOverlay: sc.textOverlay,
      };
    };

    // Render one segment at a time: two simultaneous FFmpeg children can exceed
    // Render Free's 512 MiB memory limit even when each encode is individually light.
    for (let offset = 0; offset < inputScenes.length; offset += 1) {
      await renderSingleSegment(offset);
      console.info(`[StoryFrame MP4] segment complete: ${offset + 1}/${inputScenes.length}`);
    }

    // Compute exact crossfaded timeline timestamps per scene for tight subtitle sync
    const timelineSegments: TimelineSubtitleSegment[] = [];
    let timelineCursor = 0;
    for (let i = 0; i < segmentSpecs.length; i++) {
      const seg = segmentSpecs[i];
      const sceneStartSec = i === 0 ? 0 : useHardCuts ? timelineCursor : Math.max(0, timelineCursor - crossfadeSec);
      timelineSegments.push({
        sceneStartSec,
        voiceDelaySec: seg.voiceDelaySec,
        voiceDurationSec: seg.voiceDurationSec,
        sceneDurationSec: seg.dur,
        narrationText: seg.narrationText,
        captionCues: seg.captionCues,
        textOverlay: seg.textOverlay,
      });
      timelineCursor = sceneStartSec + seg.dur;
    }
    const masterDurationSec = Number(Math.max(1, timelineCursor).toFixed(3));
    const outputDurationSec = masterDurationSec;

    // 4. Optional Burned-In Subtitles (.ass) synced to sanitized spoken timestamps
    const shouldBurnSubtitles = params.burnSubtitles !== false;
    const captionStyle = normalizeCaptionStylePreset(params.captionStyle);
    const { assContent, dialogueCount } = buildAssSubtitlesDocument({
      width,
      height,
      aspectRatio,
      segments: timelineSegments,
      captionStyle,
    });
    const assPath = path.join(tmpDir, 'subtitles.ass');
    // Hook / re-hook text is burned in even when spoken-word subtitles are off.
    const hooks = buildHookOverlayEvents(width, height, timelineSegments);
    const captioned = shouldBurnSubtitles && dialogueCount > 0;
    const burnAss = captioned || hooks.length > 0;
    if (burnAss) {
      const base = captioned ? assContent : assContent.split('\n').filter((l) => !l.startsWith('Dialogue:')).join('\n');
      const hookStyle = `Style: Hook,Liberation Sans,${Math.round(Math.min(width, height) * 0.09)},&H00FFFFFF,&H00FFFFFF,&H00000000,&H88000000,-1,0,0,0,100,100,0,0,1,5,2,8,60,60,${Math.round(height * 0.13)},1`;
      const withStyle = base.replace('\n\n[Events]', `\n${hookStyle}\n\n[Events]`);
      await fs.writeFile(assPath, `${withStyle.trimEnd()}\n${hooks.join('\n')}\n`, 'utf8');
    }

    // 5. Optional Ambient / Cinematic / Lo-Fi / Sci-Fi Music & Transition SFX Bed ducked -20dB under narration
    const audioBedPreset = normalizeAudioBedPreset(params.audioBedPreset);
    const transitionTimestampsSec = timelineSegments
      .slice(1)
      .map((seg) => seg.sceneStartSec);
    const musicBedPath = path.join(tmpDir, 'music_bed.wav');
    if (enableMusicBed) {
      await synthesizeAmbientMusicBedWav({
        destPath: musicBedPath,
        durationSec: outputDurationSec,
        audioCueSummary: segmentSpecs.map((s) => s.audioCue).filter(Boolean).join(' '),
        isDarkMood,
        audioBedPreset,
        transitionTimestampsSec,
      });
    }

    // 6. Final Master Finishing Graph:
    //    - 0.25s video xfade transitions + dip-to-black tail
    //    - Audio crossfade matching video overlap + ducked ambient music bed + alimiter
    //    - Burned-in 9:16 .ass subtitles
    //    - Broadcast H.264 High Profile L4.1 30fps CRF21 +faststart & AAC 48kHz 160k stereo @ start_time 0.000s
    const masterPath = path.join(tmpDir, 'master_compiled.mp4');
    const finalArgs: string[] = ['-y', '-hide_banner', '-loglevel', 'error', '-filter_complex_threads', '1'];

    if (useHardCuts) {
      const listPath = path.join(tmpDir, 'segments.txt');
      await fs.writeFile(listPath, segmentSpecs.map((s) => `file '${s.path}'`).join('\n'), 'utf8');
      finalArgs.push('-f', 'concat', '-safe', '0', '-i', listPath);
    } else {
      for (const seg of segmentSpecs) finalArgs.push('-i', seg.path);
    }
    const musicInputIdx = useHardCuts ? 1 : segmentSpecs.length;
    if (enableMusicBed) {
      finalArgs.push('-i', musicBedPath);
    }

    const filterParts: string[] = [];
    for (let i = 0; i < (useHardCuts ? 1 : segmentSpecs.length); i++) {
      // Keep a constant frame rate after setpts so xfade accepts the stream on FFmpeg 7.0.2+.
      filterParts.push(`[${i}:v]setpts=PTS-STARTPTS,fps=${fps}[v${i}]`);
      filterParts.push(`[${i}:a]asetpts=PTS-STARTPTS[a${i}]`);
    }

    let currentVLabel = '[v0]';
    let currentALabel = '[a0]';

    if (!useHardCuts && segmentSpecs.length > 1) {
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
    const tailFadeOutStart = Math.max(0, Number((outputDurationSec - 0.3).toFixed(3)));
    const assClause =
      burnAss
        ? `,ass='${escapeFFmpegFilterPath(assPath)}'`
        : '';
    filterParts.push(
      `${currentVLabel}trim=duration=${maximumOutputDurationSec},fade=t=in:st=0:d=0.2,fade=t=out:st=${tailFadeOutStart}:d=0.28${assClause},scale=out_range=tv,format=yuv420p,setsar=1,setpts=PTS-STARTPTS[v_final]`
    );

    if (enableMusicBed) {
      filterParts.push(
        `[${musicInputIdx}:a]aresample=48000,aformat=channel_layouts=stereo,atrim=0:${outputDurationSec},asetpts=PTS-STARTPTS,volume=0.10[bg_quiet]`
      );
      filterParts.push(`${currentALabel}asplit=2[vo_sc][vo_mix]`);
      filterParts.push(
        `[bg_quiet][vo_sc]sidechaincompress=threshold=0.015:ratio=5:attack=30:release=350[bg_ducked]`
      );
      filterParts.push(
        `[vo_mix][bg_ducked]amix=inputs=2:duration=first:normalize=0,alimiter=limit=0.94,aresample=async=1:first_pts=0,atrim=0:${maximumOutputDurationSec},asetpts=PTS-STARTPTS[a_final]`
      );
    } else {
      filterParts.push(
        `${currentALabel}alimiter=limit=0.94,atrim=0:${maximumOutputDurationSec},aresample=async=1:first_pts=0,asetpts=PTS-STARTPTS[a_final]`
      );
    }

    // The final graph decodes every scene at once, so it uses a fast x264 preset,
    // a capped thread count, and a generous timeout to fit small shared-CPU instances.
    const masterTimeoutMs = Math.round(Math.max(240000, masterDurationSec * 6000));
    console.info(`[StoryFrame MP4] master encode start: duration=${masterDurationSec}s, scenes=${segmentSpecs.length}, mode=${useHardCuts ? 'concat' : 'xfade'}, timeoutMs=${masterTimeoutMs}`);
    const runFinalMaster = async (preset: 'veryfast' | 'ultrafast') => {
      const args = [
        ...finalArgs,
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
        '18',
        '-preset',
        preset,
        '-threads',
        '1',
        '-t',
        String(maximumOutputDurationSec),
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
        masterPath,
      ];
      await execFileAsync('ffmpeg', args, { timeout: masterTimeoutMs });
    };

    try {
      await runFinalMaster('veryfast');
    } catch (firstError) {
      const err = firstError as {
        code?: string | number;
        signal?: string | null;
        killed?: boolean;
        stderr?: string | Buffer;
      };
      const stderr =
        typeof err?.stderr === 'string'
          ? err.stderr
          : err?.stderr
          ? err.stderr.toString()
          : '';
      console.warn(
        `[StoryFrame MP4] veryfast master compile failed (code=${err?.code ?? 'n/a'}, signal=${
          err?.signal ?? 'n/a'
        }, killed=${Boolean(err?.killed)}); retrying with ultrafast.${
          stderr ? ` stderr=${stderr.trim().slice(-1000)}` : ''
        }`
      );
      // Retry once with the lightest encoder settings to survive a memory spike or slow CPU.
      await runFinalMaster('ultrafast');
    }

    console.info(`[StoryFrame MP4] master encode complete; starting QA: ${masterPath}`);
    const expectedMinimumDurationSec = minimumOutputDurationSec || masterDurationSec * 0.85;
    const qaReport = await runPostRenderQaCheck(masterPath, Math.min(maximumOutputDurationSec, expectedMinimumDurationSec));
    if (qaReport.exactDurationSec > maximumOutputDurationSec + 0.05) {
      throw new Error(`Compiled runtime exceeded production duration cap (${maximumOutputDurationSec}s): ${qaReport.exactDurationSec}s.`);
    }
    if (minimumOutputDurationSec > 0 && qaReport.exactDurationSec + 0.05 < minimumOutputDurationSec) {
      throw new Error(`Compiled runtime fell below production minimum (${minimumOutputDurationSec}s): ${qaReport.exactDurationSec}s.`);
    }

    const fileStat = await fs.stat(masterPath);
    if (fileStat.size < 1024) {
      throw new Error('Compiled MP4 file failed integrity check (unexpectedly small output).');
    }

    const metadata = {
      fileSizeBytes: fileStat.size,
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

    if (params.outputMode === 'file') {
      preserveTempDir = true;
      let cleaned = false;
      return {
        ...metadata,
        mp4FilePath: masterPath,
        cleanup: async () => {
          if (cleaned) return;
          cleaned = true;
          if (tmpDir) await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
        },
      };
    }

    const mp4Buffer = await fs.readFile(masterPath);
    return { ...metadata, mp4Buffer };
  } finally {
    if (!preserveTempDir && tmpDir) {
      await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    }
  }
}
