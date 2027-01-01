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
  darkPixelRatio?: number;
  brightPixelRatio?: number;
  edgeDensityScore: number;
  blackBorderRatio: number;
  recommendedCropFilter?: string;
  horizontalSeamCount?: number;
  verticalSeamCount?: number;
  fragmentedCellCount?: number;
  cellMeanVariance?: number;
  upperOverlayContrastScore?: number;
}

export interface VisualQaPolicy {
  targetAspectRatio: string;
  isDarkNightMood: boolean;
  nightBrightnessTolerance?: number;
}

export const DEFAULT_NIGHT_BRIGHTNESS_TOLERANCE = 12;
const MAX_NIGHT_BRIGHTNESS_TOLERANCE = 24;
const NIGHT_BRIGHTNESS_THRESHOLD = 118;

export interface VisualQaDecision {
  passed: boolean;
  reasons: string[];
  metrics: VisualFrameMetrics;
  autoCropFilter?: string;
  hasTemporalMotion?: boolean;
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

  // Use luminance distribution to distinguish localized night highlights from broad daylight.
  const darkPixelRatio = metrics.darkPixelRatio;
  const brightPixelRatio = metrics.brightPixelRatio;
  const hasLuminanceDistribution =
    Number.isFinite(darkPixelRatio) && Number.isFinite(brightPixelRatio);
  const neonLikeNightDistribution =
    hasLuminanceDistribution && (darkPixelRatio ?? 0) >= 0.35 && (brightPixelRatio ?? 1) <= 0.35;
  const broadlyDaylitDistribution =
    hasLuminanceDistribution && (brightPixelRatio ?? 0) >= 0.35 && (darkPixelRatio ?? 1) < 0.2;
  const configuredTolerance = policy.nightBrightnessTolerance;
  const brightnessTolerance =
    typeof configuredTolerance === 'number' && Number.isFinite(configuredTolerance)
      ? Math.min(MAX_NIGHT_BRIGHTNESS_TOLERANCE, Math.max(0, configuredTolerance))
      : DEFAULT_NIGHT_BRIGHTNESS_TOLERANCE;
  const toleratedNightCeiling = NIGHT_BRIGHTNESS_THRESHOLD + brightnessTolerance;
  if (
    policy.isDarkNightMood &&
    metrics.avgLuminanceY > NIGHT_BRIGHTNESS_THRESHOLD &&
    (broadlyDaylitDistribution ||
      (metrics.avgLuminanceY > toleratedNightCeiling && !neonLikeNightDistribution))
  ) {
    reasons.push(
      `Brightness mismatch: night/dark story rejected broad daytime illumination (YAVG=${metrics.avgLuminanceY.toFixed(
        1
      )}, darkPixels=${((darkPixelRatio ?? 0) * 100).toFixed(1)}%, brightPixels=${(
        (brightPixelRatio ?? 0) * 100
      ).toFixed(1)}%, toleratedCeiling=${toleratedNightCeiling}).`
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

  // Multi-panel grid / collage / moodboard / floating upper-frame overlay checks
  const hSeams = metrics.horizontalSeamCount ?? 0;
  const vSeams = metrics.verticalSeamCount ?? 0;
  if (hSeams >= 1 && vSeams >= 1) {
    reasons.push(
      `Multi-panel collage/grid detected (${hSeams} horizontal x ${vSeams} vertical grid seams).`
    );
  } else if (hSeams >= 2 || vSeams >= 2) {
    reasons.push(
      `Multi-panel split-screen collage seams detected (h=${hSeams}, v=${vSeams}).`
    );
  }

  if (
    (metrics.fragmentedCellCount ?? 0) >= 14 &&
    (metrics.cellMeanVariance ?? 0) >= 1400
  ) {
    reasons.push(
      `Moodboard/poster mosaic fragmentation detected across 4x4 scan (${metrics.fragmentedCellCount}/16 fragmented cells, var=${Math.round(
        metrics.cellMeanVariance ?? 0
      )}).`
    );
  }

  if ((metrics.upperOverlayContrastScore ?? 0) >= 1.0) {
    reasons.push(
      `Floating logo/sticker or text banner overlay detected in upper frame (score=${(
        metrics.upperOverlayContrastScore ?? 0
      ).toFixed(2)}).`
    );
  }

  return {
    passed: reasons.length === 0,
    reasons,
    metrics,
    autoCropFilter,
  };
}

/**
 * Pure 256x256 grayscale pixel scanner that detects:
 * 1) Strong continuous horizontal/vertical collage & grid seams
 * 2) 4x4 high-entropy moodboard/mosaic block fragmentation
 * 3) Isolated high-contrast floating sticker/logo/text badges in the upper frame
 */
export function detectCollageGridAndOverlayMetrics(
  pixels: Buffer,
  width = 256,
  height = 256
): {
  horizontalSeamCount: number;
  verticalSeamCount: number;
  fragmentedCellCount: number;
  cellMeanVariance: number;
  upperOverlayContrastScore: number;
} {
  if (!pixels || pixels.byteLength < width * height) {
    return {
      horizontalSeamCount: 0,
      verticalSeamCount: 0,
      fragmentedCellCount: 0,
      cellMeanVariance: 0,
      upperOverlayContrastScore: 0,
    };
  }

  const at = (x: number, y: number) => pixels[y * width + x];

  // 1. Scan interior horizontal & vertical rows/cols for straight full-span panel boundaries
  const rowMean = new Float32Array(height);
  const rowStd = new Float32Array(height);
  const rowStep = new Float32Array(height);
  const rowEdgeFrac = new Float32Array(height);
  const rowStartFrac = new Float32Array(height);
  const rowEndFrac = new Float32Array(height);

  const rowStartLimit = Math.floor(width * 0.18);
  const rowEndLimit = Math.floor(width * 0.82);

  for (let y = 1; y < height; y++) {
    let sum = 0;
    let sumSq = 0;
    let stepSum = 0;
    let edgeHits = 0;
    let startHits = 0;
    let startTotal = 0;
    let endHits = 0;
    let endTotal = 0;
    for (let x = 8; x < width - 8; x++) {
      const v = at(x, y);
      const prev = at(x, y - 1);
      const d = Math.abs(v - prev);
      sum += v;
      sumSq += v * v;
      stepSum += d;
      if (d >= 18) edgeHits++;
      if (x < rowStartLimit) {
        startTotal++;
        if (d >= 16) startHits++;
      } else if (x >= rowEndLimit) {
        endTotal++;
        if (d >= 16) endHits++;
      }
    }
    const span = width - 16;
    const mean = sum / span;
    rowMean[y] = mean;
    rowStd[y] = Math.sqrt(Math.max(0, sumSq / span - mean * mean));
    rowStep[y] = stepSum / span;
    rowEdgeFrac[y] = edgeHits / span;
    rowStartFrac[y] = startHits / Math.max(1, startTotal);
    rowEndFrac[y] = endHits / Math.max(1, endTotal);
  }

  const colMean = new Float32Array(width);
  const colStd = new Float32Array(width);
  const colStep = new Float32Array(width);
  const colEdgeFrac = new Float32Array(width);
  const colStartFrac = new Float32Array(width);
  const colEndFrac = new Float32Array(width);

  const colStartLimit = Math.floor(height * 0.18);
  const colEndLimit = Math.floor(height * 0.82);

  for (let x = 1; x < width; x++) {
    let sum = 0;
    let sumSq = 0;
    let stepSum = 0;
    let edgeHits = 0;
    let startHits = 0;
    let startTotal = 0;
    let endHits = 0;
    let endTotal = 0;
    for (let y = 8; y < height - 8; y++) {
      const v = at(x, y);
      const prev = at(x - 1, y);
      const d = Math.abs(v - prev);
      sum += v;
      sumSq += v * v;
      stepSum += d;
      if (d >= 18) edgeHits++;
      if (y < colStartLimit) {
        startTotal++;
        if (d >= 16) startHits++;
      } else if (y >= colEndLimit) {
        endTotal++;
        if (d >= 16) endHits++;
      }
    }
    const span = height - 16;
    const mean = sum / span;
    colMean[x] = mean;
    colStd[x] = Math.sqrt(Math.max(0, sumSq / span - mean * mean));
    colStep[x] = stepSum / span;
    colEdgeFrac[x] = edgeHits / span;
    colStartFrac[x] = startHits / Math.max(1, startTotal);
    colEndFrac[x] = endHits / Math.max(1, endTotal);
  }

  const countDedupedSeams = (
    len: number,
    stepArr: Float32Array,
    fracArr: Float32Array,
    startFracArr: Float32Array,
    endFracArr: Float32Array,
    stdArr: Float32Array,
    meanArr: Float32Array
  ): number => {
    const minMargin = Math.round(len * 0.08);
    const maxMargin = len - minMargin;
    const hits: number[] = [];

    for (let i = minMargin; i <= maxMargin; i++) {
      const crossesBothHalves = startFracArr[i] >= 0.42 && endFracArr[i] >= 0.42;
      if (!crossesBothHalves) continue;

      // Local median background gradient over [i-6..i+6] excluding [i-1..i+1]
      const neighbors: number[] = [];
      for (let d = -6; d <= 6; d++) {
        if (Math.abs(d) <= 1) continue;
        const idx = i + d;
        if (idx >= 1 && idx < len) neighbors.push(stepArr[idx]);
      }
      neighbors.sort((a, b) => a - b);
      const localMed = neighbors[Math.floor(neighbors.length / 2)] || 1;

      const isSharpStepSeam =
        stepArr[i] >= 20 &&
        fracArr[i] >= 0.66 &&
        stepArr[i] >= Math.max(16, localMed * 2.35);

      const isSolidGutterLine =
        i >= 3 &&
        stdArr[i] <= 6.5 &&
        Math.abs(meanArr[i] - meanArr[i - 3]) >= 26 &&
        fracArr[i] >= 0.84;

      if (isSharpStepSeam || isSolidGutterLine) {
        if (hits.length === 0 || i - hits[hits.length - 1] > 10) {
          hits.push(i);
        }
      }
    }
    return hits.length;
  };

  const horizontalSeamCount = countDedupedSeams(
    height,
    rowStep,
    rowEdgeFrac,
    rowStartFrac,
    rowEndFrac,
    rowStd,
    rowMean
  );
  const verticalSeamCount = countDedupedSeams(
    width,
    colStep,
    colEdgeFrac,
    colStartFrac,
    colEndFrac,
    colStd,
    colMean
  );

  // 2. 4x4 grid cell scan for fragmented mosaic/moodboards
  const cols = 4;
  const rows = 4;
  const cellW = Math.floor(width / cols);
  const cellH = Math.floor(height / rows);
  const cellMeans: number[] = [];
  let fragmentedCellCount = 0;

  for (let cy = 0; cy < rows; cy++) {
    for (let cx = 0; cx < cols; cx++) {
      let sum = 0;
      let sumSq = 0;
      let gradSum = 0;
      let n = 0;
      const x0 = cx * cellW;
      const y0 = cy * cellH;
      for (let y = y0; y < y0 + cellH - 1; y++) {
        for (let x = x0; x < x0 + cellW - 1; x++) {
          const v = at(x, y);
          sum += v;
          sumSq += v * v;
          gradSum += (Math.abs(at(x + 1, y) - v) + Math.abs(at(x, y + 1) - v)) * 0.5;
          n++;
        }
      }
      const mean = sum / Math.max(1, n);
      const std = Math.sqrt(Math.max(0, sumSq / Math.max(1, n) - mean * mean));
      const edgeDensity = gradSum / Math.max(1, n);
      cellMeans.push(mean);
      if (edgeDensity >= 18 && std >= 28) {
        fragmentedCellCount++;
      }
    }
  }

  const grandMean = cellMeans.reduce((a, b) => a + b, 0) / Math.max(1, cellMeans.length);
  const cellMeanVariance =
    cellMeans.reduce((acc, m) => acc + (m - grandMean) * (m - grandMean), 0) /
    Math.max(1, cellMeans.length);

  // 3. Upper-frame floating sticker / logo / text banner detector (top 22% excluding outer edges)
  // Tuned specifically for crisp binary graphic overlays/text badges so natural high-detail
  // photography/AI art (trees, clouds, stars, buildings, portraits) does not false-positive.
  let upperOverlayContrastScore = 0;
  const topY0 = 8;
  const topY1 = Math.floor(height * 0.22);
  const tileW = 36;
  for (let tx = 12; tx <= width - 12 - tileW; tx += 18) {
    let highStrokeRows = 0;
    let totalBoxPixels = 0;
    let boxSum = 0;
    let boxSumSq = 0;
    for (let y = topY0; y < topY1; y++) {
      let rowTransitions = 0;
      for (let x = tx + 1; x < tx + tileW; x++) {
        const v = at(x, y);
        const prev = at(x - 1, y);
        boxSum += v;
        boxSumSq += v * v;
        totalBoxPixels++;
        if (Math.abs(v - prev) >= 65) rowTransitions++;
      }
      if (rowTransitions >= 12) highStrokeRows++;
    }

    // Compare box perimeter contrast vs surrounding smooth padding
    if (highStrokeRows >= 12) {
      let surroundStep = 0;
      let surroundCount = 0;
      const sx0 = Math.max(4, tx - 8);
      const sx1 = Math.min(width - 5, tx + tileW + 8);
      for (let x = sx0; x < sx1; x++) {
        surroundStep += Math.abs(at(x, topY0 - 3) - at(x, topY0 - 2));
        surroundStep += Math.abs(at(x, topY1 + 2) - at(x, topY1 + 3));
        surroundCount += 2;
      }
      const avgSurroundStep = surroundStep / Math.max(1, surroundCount);
      const boxMean = boxSum / Math.max(1, totalBoxPixels);
      const boxStd = Math.sqrt(Math.max(0, boxSumSq / Math.max(1, totalBoxPixels) - boxMean * boxMean));
      if (avgSurroundStep <= 4.5 && boxStd >= 65) {
        upperOverlayContrastScore = Math.max(upperOverlayContrastScore, highStrokeRows / 12);
      }
    }
  }

  return {
    horizontalSeamCount,
    verticalSeamCount,
    fragmentedCellCount,
    cellMeanVariance,
    upperOverlayContrastScore,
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
  nightBrightnessTolerance?: number;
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
        nightBrightnessTolerance: params.nightBrightnessTolerance,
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

  let hasTemporalMotion = false;
  if (['.mp4', '.mov', '.m4v', '.webm', '.mkv', '.avi'].includes(path.extname(params.filePath).toLowerCase())) {
    try {
      const { stdout: motionFrames } = await execFileAsync(
        'ffmpeg',
        [
          '-hide_banner',
          '-loglevel',
          'error',
          '-i',
          params.filePath,
          '-vf',
          'fps=2,scale=64:64:flags=area,format=gray',
          '-frames:v',
          '3',
          '-f',
          'rawvideo',
          'pipe:1',
        ],
        { timeout: 10000, encoding: 'buffer', maxBuffer: 32 * 1024 }
      );
      if (Buffer.isBuffer(motionFrames) && motionFrames.byteLength >= 64 * 64 * 2) {
        const frameSize = 64 * 64;
        let changedPixels = 0;
        for (let offset = frameSize; offset + frameSize <= motionFrames.byteLength; offset += frameSize) {
          for (let pixel = 0; pixel < frameSize; pixel++) {
            if (Math.abs(motionFrames[offset + pixel] - motionFrames[offset - frameSize + pixel]) > 12) {
              changedPixels++;
            }
          }
        }
        const comparedPixels = frameSize * Math.floor(motionFrames.byteLength / frameSize - 1);
        hasTemporalMotion = comparedPixels > 0 && changedPixels / comparedPixels > 0.015;
      }
    } catch {
      // Unknown temporal motion is not evidence of motion.
    }
  }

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

  // Run fast 256x256 raw grayscale collage/grid seam + 4x4 fragmentation + upper overlay scan
  let collageMetrics = {
    horizontalSeamCount: 0,
    verticalSeamCount: 0,
    fragmentedCellCount: 0,
    cellMeanVariance: 0,
    upperOverlayContrastScore: 0,
    darkPixelRatio: 0,
    brightPixelRatio: 0,
  };
  try {
    const { stdout: rawGray } = await execFileAsync(
      'ffmpeg',
      [
        '-hide_banner',
        '-loglevel',
        'error',
        '-i',
        params.filePath,
        '-vframes',
        '1',
        '-vf',
        'scale=256:256:flags=area,format=gray',
        '-f',
        'rawvideo',
        'pipe:1',
      ],
      { timeout: 8000, encoding: 'buffer', maxBuffer: 512 * 1024 }
    );
    if (Buffer.isBuffer(rawGray) && rawGray.byteLength >= 256 * 256) {
      collageMetrics = {
        ...detectCollageGridAndOverlayMetrics(rawGray, 256, 256),
        ...measureLuminanceDistribution(rawGray, 256, 256),
      };
    }

    function measureLuminanceDistribution(
      pixels: Buffer,
      width: number,
      height: number
    ): { darkPixelRatio: number; brightPixelRatio: number } {
      const pixelCount = width * height;
      if (pixels.byteLength < pixelCount || pixelCount === 0) {
        return { darkPixelRatio: 0, brightPixelRatio: 0 };
      }

      let darkPixels = 0;
      let brightPixels = 0;
      for (let i = 0; i < pixelCount; i++) {
        if (pixels[i] <= 80) darkPixels++;
        if (pixels[i] >= 180) brightPixels++;
      }
      return {
        darkPixelRatio: darkPixels / pixelCount,
        brightPixelRatio: brightPixels / pixelCount,
      };
    }
  } catch {
    // Non-fatal fallback
  }

  const decision = evaluateVisualMetricsAgainstPolicy(
    {
      width,
      height,
      avgLuminanceY,
      luminanceSpread,
      edgeDensityScore,
      blackBorderRatio,
      recommendedCropFilter,
      ...collageMetrics,
    },
    {
      targetAspectRatio: params.targetAspectRatio,
      isDarkNightMood: Boolean(params.globalStyle?.is_dark_night_mood),
      nightBrightnessTolerance: params.nightBrightnessTolerance,
    }
  );
  return { ...decision, hasTemporalMotion };
}
