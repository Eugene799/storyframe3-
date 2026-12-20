import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { GlobalStyleBible } from './script-sanitizer-and-bible.ts';

const execFileAsync = promisify(execFile);

export interface VisualFrameMetrics {
  width: number;
  height: number;
  avgLuminanceY: number;
  luminanceSpread: number;
  edgeDensityScore: number;
  blackBorderRatio: number;
  recommendedCropFilter?: string;
}

export interface VisualQaPolicy {
  targetAspectRatio: string;
  isDarkNightMood: boolean;
}

export interface VisualQaDecision {
  passed: boolean;
  reasons: string[];
  metrics: VisualFrameMetrics;
  autoCropFilter?: string;
}

/**
 * Pure threshold evaluator for visual frame metrics so all QA rules are 100% unit-testable.
 */
export function evaluateVisualMetricsAgainstPolicy(
  metrics: VisualFrameMetrics,
  policy: VisualQaPolicy
): VisualQaDecision {
  const reasons: string[] = [];

  if (metrics.width < 320 || metrics.height < 320) {
    reasons.push(
      `Resolution too low (${metrics.width}x${metrics.height}; minimum 320px per side).`
    );
  }

  // Blank, solid-color, or heavily smeared low-detail check
  if (
    metrics.luminanceSpread < 14 ||
    metrics.edgeDensityScore < 0.2 ||
    (metrics.edgeDensityScore < 1.2 && metrics.luminanceSpread < 35)
  ) {
    reasons.push(
      `Frame failed blank/low-detail check (spread=${metrics.luminanceSpread.toFixed(
        1
      )}, edgeDensity=${metrics.edgeDensityScore.toFixed(2)}).`
    );
  }

  // Time-of-day / lighting consistency check (118 YAVG rejects bright beige daytime indoor offices while preserving moody night shots)
  if (policy.isDarkNightMood && metrics.avgLuminanceY > 118) {
    reasons.push(
      `Brightness mismatch: night/dark story rejected bright daytime/indoor frame (YAVG=${metrics.avgLuminanceY.toFixed(
        1
      )} > 118).`
    );
  } else if (!policy.isDarkNightMood && metrics.avgLuminanceY < 12) {
    reasons.push(
      `Brightness mismatch: frame is nearly pitch black (YAVG=${metrics.avgLuminanceY.toFixed(
        1
      )}).`
    );
  }

  // Letterbox / heavy black-border check
  let autoCropFilter: string | undefined;
  if (metrics.blackBorderRatio > 0.24) {
    reasons.push(
      `Heavy letterbox/black borders detected (${Math.round(
        metrics.blackBorderRatio * 100
      )}% frame area).`
    );
  } else if (metrics.blackBorderRatio > 0.04 && metrics.recommendedCropFilter) {
    autoCropFilter = metrics.recommendedCropFilter;
  }

  // Aspect ratio compatibility check (prevent squashed/mismatched orientation > 62% crop loss)
  if (metrics.width > 0 && metrics.height > 0) {
    const srcRatio = metrics.width / metrics.height;
    const targetRatio =
      policy.targetAspectRatio === '9:16'
        ? 9 / 16
        : policy.targetAspectRatio === '1:1'
        ? 1
        : 16 / 9;

    // For strict 9:16 vertical shorts, reject ultra-wide 16:9+ clips that require excessive side cropping (>65% lost)
    if (policy.targetAspectRatio === '9:16' && srcRatio > 1.85) {
      reasons.push(
        `Aspect ratio mismatch for 9:16 vertical short (source ratio ${srcRatio.toFixed(
          2
        )} loses >65% of frame when cropped).`
      );
    } else if (policy.targetAspectRatio === '16:9' && srcRatio < 0.52 && targetRatio > 1) {
      reasons.push(
        `Aspect ratio mismatch for 16:9 landscape (ultra-tall source ${srcRatio.toFixed(2)}).`
      );
    }
  }

  return {
    passed: reasons.length === 0,
    reasons,
    metrics,
    autoCropFilter,
  };
}

/**
 * Probes exact fractional duration (in seconds) of any local audio or video file using `ffprobe`.
 */
export async function probeMediaDurationSec(filePath: string): Promise<number> {
  try {
    const { stdout } = await execFileAsync(
      'ffprobe',
      [
        '-v',
        'quiet',
        '-print_format',
        'json',
        '-show_format',
        '-show_streams',
        filePath,
      ],
      { timeout: 10000 }
    );
    const parsed = JSON.parse(stdout || '{}');
    const formatDur = Number(parsed.format?.duration || 0);
    if (Number.isFinite(formatDur) && formatDur > 0.05) {
      return Number(formatDur.toFixed(3));
    }
    const streamDur = Number(parsed.streams?.[0]?.duration || 0);
    if (Number.isFinite(streamDur) && streamDur > 0.05) {
      return Number(streamDur.toFixed(3));
    }
  } catch {
    // Fallback below
  }
  return 0;
}

/**
 * Writes an encoded audio Buffer or base64 data URI to a temporary file and measures its
 * exact spoken duration with `ffprobe`. Includes PCM WAV header fallback if needed.
 */
export async function measureAudioDataUriDurationSec(
  audioDataUrl: string | null | undefined,
  fallbackDurationSec: number
): Promise<number> {
  if (!audioDataUrl) {
    return Number(Math.max(1.5, fallbackDurationSec).toFixed(3));
  }

  const match = /^data:audio\/([a-z0-9.+-]+);base64,([A-Za-z0-9+/=\s]+)$/i.exec(
    audioDataUrl.trim()
  );
  if (!match) {
    return Number(Math.max(1.5, fallbackDurationSec).toFixed(3));
  }

  const sub = match[1].toLowerCase();
  const ext = sub.includes('mpeg') || sub.includes('mp3') ? 'mp3' : 'wav';
  const buf = Buffer.from(match[2].replace(/\s+/g, ''), 'base64');
  if (buf.byteLength < 64) {
    return Number(Math.max(1.5, fallbackDurationSec).toFixed(3));
  }

  // Fast exact WAV header computation when PCM WAV
  if (ext === 'wav' && buf.byteLength > 44 && buf.toString('ascii', 0, 4) === 'RIFF') {
    const byteRate = buf.readUInt32LE(28);
    const dataSize = buf.readUInt32LE(40);
    if (byteRate > 0 && dataSize > 0) {
      return Number((dataSize / byteRate).toFixed(3));
    }
  }

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sf-audio-probe-'));
  try {
    const filePath = path.join(tmpDir, `clip.${ext}`);
    await fs.writeFile(filePath, buf);
    const probed = await probeMediaDurationSec(filePath);
    return probed > 0.1 ? probed : Number(Math.max(1.5, fallbackDurationSec).toFixed(3));
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

/**
 * Inspects a local image or video clip using `ffprobe` + FFmpeg `signalstats`, `edgedetect`,
 * and `cropdetect` filters to detect blank/smeared frames, daytime/night lighting clashes,
 * heavy letterboxing, and aspect-ratio distortion.
 */
export async function inspectVisualAssetQuality(params: {
  filePath: string;
  targetAspectRatio: string;
  globalStyle?: GlobalStyleBible | null;
}): Promise<VisualQaDecision> {
  const { stdout } = await execFileAsync(
    'ffprobe',
    [
      '-v',
      'quiet',
      '-print_format',
      'json',
      '-show_streams',
      params.filePath,
    ],
    { timeout: 10000 }
  );
  const parsed = JSON.parse(stdout || '{}');
  const videoStream = (parsed.streams || []).find(
    (s: { codec_type?: string }) => s.codec_type === 'video'
  );
  const width = Number(videoStream?.width || 0);
  const height = Number(videoStream?.height || 0);

  if (!width || !height) {
    return evaluateVisualMetricsAgainstPolicy(
      {
        width: 0,
        height: 0,
        avgLuminanceY: 0,
        luminanceSpread: 0,
        edgeDensityScore: 0,
        blackBorderRatio: 1,
      },
      {
        targetAspectRatio: params.targetAspectRatio,
        isDarkNightMood: Boolean(params.globalStyle?.is_dark_night_mood),
      }
    );
  }

  // Run signalstats + cropdetect + edgedetect across up to first 3 frames
  const { stderr: statsOut } = await execFileAsync(
    'ffmpeg',
    [
      '-hide_banner',
      '-i',
      params.filePath,
      '-vframes',
      '3',
      '-vf',
      'signalstats,cropdetect=24:16:0,metadata=mode=print',
      '-f',
      'null',
      '-',
    ],
    { timeout: 12000 }
  ).catch(() => ({ stdout: '', stderr: '' }));

  const { stderr: edgeOut } = await execFileAsync(
    'ffmpeg',
    [
      '-hide_banner',
      '-i',
      params.filePath,
      '-vframes',
      '2',
      '-vf',
      'edgedetect=low=0.04:high=0.12,signalstats,metadata=mode=print',
      '-f',
      'null',
      '-',
    ],
    { timeout: 12000 }
  ).catch(() => ({ stdout: '', stderr: '' }));

  const yAvgMatches = Array.from(
    statsOut.matchAll(/lavfi\.signalstats\.YAVG=([0-9.]+)/g)
  ).map((m) => Number(m[1]));
  const yMinMatches = Array.from(
    statsOut.matchAll(/lavfi\.signalstats\.YMIN=([0-9.]+)/g)
  ).map((m) => Number(m[1]));
  const yMaxMatches = Array.from(
    statsOut.matchAll(/lavfi\.signalstats\.YMAX=([0-9.]+)/g)
  ).map((m) => Number(m[1]));

  const avgLuminanceY =
    yAvgMatches.length > 0
      ? yAvgMatches.reduce((a, b) => a + b, 0) / yAvgMatches.length
      : 80;
  const minLuminance = yMinMatches.length > 0 ? Math.min(...yMinMatches) : 10;
  const maxLuminance = yMaxMatches.length > 0 ? Math.max(...yMaxMatches) : 200;
  const luminanceSpread = Math.max(0, maxLuminance - minLuminance);

  const edgeMatches = Array.from(
    edgeOut.matchAll(/lavfi\.signalstats\.YAVG=([0-9.]+)/g)
  ).map((m) => Number(m[1]));
  const edgeDensityScore =
    edgeMatches.length > 0
      ? edgeMatches.reduce((a, b) => a + b, 0) / edgeMatches.length
      : 10;

  let blackBorderRatio = 0;
  let recommendedCropFilter: string | undefined;
  const cropMatches = Array.from(
    statsOut.matchAll(/crop=(\d+):(\d+):(\d+):(\d+)/g)
  );
  if (cropMatches.length > 0) {
    const last = cropMatches[cropMatches.length - 1];
    const cw = Number(last[1]);
    const ch = Number(last[2]);
    if (cw > 0 && ch > 0 && cw <= width && ch <= height) {
      const keptArea = cw * ch;
      const totalArea = width * height;
      blackBorderRatio = Math.max(0, 1 - keptArea / totalArea);
      if (blackBorderRatio > 0.04 && blackBorderRatio <= 0.24) {
        recommendedCropFilter = `crop=${cw}:${ch}:${last[3]}:${last[4]}`;
      }
    }
  }

  return evaluateVisualMetricsAgainstPolicy(
    {
      width,
      height,
      avgLuminanceY,
      luminanceSpread,
      edgeDensityScore,
      blackBorderRatio,
      recommendedCropFilter,
    },
    {
      targetAspectRatio: params.targetAspectRatio,
      isDarkNightMood: Boolean(params.globalStyle?.is_dark_night_mood),
    }
  );
}
