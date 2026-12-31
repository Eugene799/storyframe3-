import { inflateSync } from 'node:zlib';
import { and, asc, desc, eq } from 'drizzle-orm';
import { sanitizeNarrationForTts } from './script-sanitizer-and-bible.ts';
import { db } from '../db/index.ts';
import { generationJobs, projects, scenes } from '../db/schema.ts';

export type QualityGateIssueCode =
  | 'no_scenes'
  | 'missing_visual'
  | 'missing_media'
  | 'bad_audio'
  | 'silent_audio'
  | 'clipped_audio'
  | 'black_frame'
  | 'caption_problem'
  | 'subtitle_overlap'
  | 'invalid_duration'
  | 'scene_failed'
  | 'qa_failed'
  | 'inconsistent_scene_details';

export interface QualityGateIssue {
  code: QualityGateIssueCode;
  sceneNumber: number | null;
  message: string;
}

export interface QualityGateSceneInput {
  sceneNumber: number;
  status?: string | null;
  title?: string | null;
  narrationText?: string | null;
  visualDescription?: string | null;
  imageUrl?: string | null;
  videoClipUrl?: string | null;
  audioClipUrl?: string | null;
  captionCuesJson?: unknown;
  durationSec?: number | null;
  errorMessage?: string | null;
  frameAnalysis?: {
    averageLuminance?: number | null;
    darkPixelRatio?: number | null;
  } | null;
  audioAnalysis?: WavAudioAnalysis;
}

export interface QualityGateSceneResult {
  sceneNumber: number;
  score: number;
  passed: boolean;
  issues: QualityGateIssue[];
  notes: string;
}

export interface QualityGateReport {
  passed: boolean;
  score: number;
  sceneCount: number;
  visualSceneCount: number;
  voiceSceneCount: number;
  issues: QualityGateIssue[];
  scenes: QualityGateSceneResult[];
  checkedAt: string;
}

export class QualityGateError extends Error {
  public readonly report: QualityGateReport;

  constructor(report: QualityGateReport) {
    super(qualityGateErrorMessage(report));
    this.name = 'QualityGateError';
    this.report = report;
  }
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function isUsableMediaUrl(value: unknown, dataPrefix: string): boolean {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed) return false;
  return (
    trimmed.startsWith('/') ||
    trimmed.startsWith('https://') ||
    trimmed.startsWith('http://') ||
    trimmed.startsWith(dataPrefix)
  );
}

export interface WavAudioAnalysis {
  analyzed: boolean;
  sampleCount: number;
  peak: number;
  rms: number;
  clippedRatio: number;
}

/**
 * Decodes a WAV data URI and measures peak/RMS levels so automated QA can
 * flag silent or clipped narration. Returns analyzed=false for non-WAV URLs.
 */
export function analyzeWavDataUri(audioUrl: string | null | undefined): WavAudioAnalysis {
  const empty: WavAudioAnalysis = {
    analyzed: false,
    sampleCount: 0,
    peak: 0,
    rms: 0,
    clippedRatio: 0,
  };
  if (typeof audioUrl !== 'string') return empty;
  const trimmed = audioUrl.trim();
  if (!/^data:audio\/(wav|x-wav|wave);base64,/i.test(trimmed)) return empty;

  let buffer: Buffer;
  try {
    buffer = Buffer.from(trimmed.slice(trimmed.indexOf(',') + 1), 'base64');
  } catch {
    return empty;
  }
  if (
    buffer.length < 44 ||
    buffer.toString('ascii', 0, 4) !== 'RIFF' ||
    buffer.toString('ascii', 8, 12) !== 'WAVE'
  ) {
    return empty;
  }

  let format = 1;
  let channels = 1;
  let bitsPerSample = 16;
  let dataStart = -1;
  let dataLength = 0;

  let offset = 12;
  while (offset + 8 <= buffer.length) {
    const chunkId = buffer.toString('ascii', offset, offset + 4);
    const chunkSize = buffer.readUInt32LE(offset + 4);
    const chunkDataStart = offset + 8;
    if (chunkId === 'fmt ' && chunkSize >= 16 && chunkDataStart + 16 <= buffer.length) {
      format = buffer.readUInt16LE(chunkDataStart);
      channels = buffer.readUInt16LE(chunkDataStart + 2) || 1;
      bitsPerSample = buffer.readUInt16LE(chunkDataStart + 14) || 16;
    } else if (chunkId === 'data') {
      dataStart = chunkDataStart;
      dataLength = Math.min(chunkSize, buffer.length - chunkDataStart);
    }
    offset = chunkDataStart + chunkSize + (chunkSize % 2);
  }

  if (dataStart < 0 || dataLength <= 0) return empty;
  const bytesPerSample = Math.max(1, Math.floor(bitsPerSample / 8));
  const frameBytes = bytesPerSample * channels;
  if (frameBytes <= 0) return empty;

  const sampleCount = Math.floor(dataLength / bytesPerSample);
  if (sampleCount <= 0) return empty;

  let peak = 0;
  let sumSquares = 0;
  let clipped = 0;
  const maxSamplesToRead = 1_500_000;
  const readSamples = Math.min(sampleCount, maxSamplesToRead);

  for (let sampleIndex = 0; sampleIndex < readSamples; sampleIndex += 1) {
    const byteOffset = dataStart + sampleIndex * bytesPerSample;
    if (byteOffset + bytesPerSample > buffer.length) break;
    let value = 0;
    if (format === 3 && bitsPerSample === 32) {
      value = buffer.readFloatLE(byteOffset);
    } else if (bitsPerSample === 8) {
      value = (buffer.readUInt8(byteOffset) - 128) / 128;
    } else if (bitsPerSample === 16) {
      value = buffer.readInt16LE(byteOffset) / 32768;
    } else if (bitsPerSample === 24) {
      const b0 = buffer.readUInt8(byteOffset);
      const b1 = buffer.readUInt8(byteOffset + 1);
      const b2 = buffer.readInt8(byteOffset + 2);
      value = ((b2 << 16) | (b1 << 8) | b0) / 8388608;
    } else if (bitsPerSample === 32) {
      value = buffer.readInt32LE(byteOffset) / 2147483648;
    } else {
      return empty;
    }
    if (!Number.isFinite(value)) continue;
    const abs = Math.abs(value);
    if (abs > peak) peak = abs;
    if (abs >= 0.999) clipped += 1;
    sumSquares += value * value;
  }

  if (readSamples <= 0) return empty;
  return {
    analyzed: true,
    sampleCount: readSamples,
    peak,
    rms: Math.sqrt(sumSquares / readSamples),
    clippedRatio: clipped / readSamples,
  };
}

export interface PngFrameAnalysis {
  analyzed: boolean;
  averageLuminance: number;
  darkPixelRatio: number;
}

const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

function paethPredictor(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

/**
 * Decodes an 8-bit non-interlaced PNG data URI and measures luminance so
 * automated QA can flag black frames. Returns analyzed=false when unsupported.
 */
export function analyzePngDataUri(imageUrl: string | null | undefined): PngFrameAnalysis {
  const empty: PngFrameAnalysis = { analyzed: false, averageLuminance: 0, darkPixelRatio: 0 };
  if (typeof imageUrl !== 'string') return empty;
  const trimmed = imageUrl.trim();
  if (!/^data:image\/png;base64,/i.test(trimmed)) return empty;

  let buffer: Buffer;
  try {
    buffer = Buffer.from(trimmed.slice(trimmed.indexOf(',') + 1), 'base64');
  } catch {
    return empty;
  }
  if (buffer.length < 33 || !buffer.subarray(0, 8).equals(PNG_SIGNATURE)) return empty;

  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = -1;
  let interlace = 0;
  const idatChunks: Buffer[] = [];

  let offset = 8;
  while (offset + 8 <= buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.toString('ascii', offset + 4, offset + 8);
    const dataStart = offset + 8;
    if (dataStart + length > buffer.length) break;
    if (type === 'IHDR' && length >= 13) {
      width = buffer.readUInt32BE(dataStart);
      height = buffer.readUInt32BE(dataStart + 4);
      bitDepth = buffer.readUInt8(dataStart + 8);
      colorType = buffer.readUInt8(dataStart + 9);
      interlace = buffer.readUInt8(dataStart + 12);
    } else if (type === 'IDAT') {
      idatChunks.push(buffer.subarray(dataStart, dataStart + length));
    } else if (type === 'IEND') {
      break;
    }
    offset = dataStart + length + 4;
  }

  const bytesPerPixelMap: Record<number, number> = { 0: 1, 2: 3, 4: 2, 6: 4 };
  const bytesPerPixel = bytesPerPixelMap[colorType];
  if (
    !width ||
    !height ||
    bitDepth !== 8 ||
    interlace !== 0 ||
    !bytesPerPixel ||
    idatChunks.length === 0 ||
    width > 20_000 ||
    height > 20_000
  ) {
    return empty;
  }

  const rowBytes = width * bytesPerPixel;
  const expectedInflatedBytes = height * (rowBytes + 1);
  if (expectedInflatedBytes > 64_000_000) return empty;
  let inflated: Buffer;
  try {
    inflated = inflateSync(Buffer.concat(idatChunks), {
      maxOutputLength: expectedInflatedBytes,
    });
  } catch {
    return empty;
  }
  if (inflated.length < expectedInflatedBytes) return empty;

  let previous = Buffer.alloc(rowBytes);
  let current = Buffer.alloc(rowBytes);
  let luminanceSum = 0;
  let darkPixels = 0;
  let sampledPixels = 0;
  let inputOffset = 0;

  for (let y = 0; y < height; y += 1) {
    const filterType = inflated[inputOffset];
    inputOffset += 1;
    const rawRow = inflated.subarray(inputOffset, inputOffset + rowBytes);
    inputOffset += rowBytes;

    for (let x = 0; x < rowBytes; x += 1) {
      const raw = rawRow[x];
      const left = x >= bytesPerPixel ? current[x - bytesPerPixel] : 0;
      const up = previous[x];
      const upLeft = x >= bytesPerPixel ? previous[x - bytesPerPixel] : 0;
      let value = raw;
      if (filterType === 1) value = (raw + left) & 0xff;
      else if (filterType === 2) value = (raw + up) & 0xff;
      else if (filterType === 3) value = (raw + ((left + up) >> 1)) & 0xff;
      else if (filterType === 4) value = (raw + paethPredictor(left, up, upLeft)) & 0xff;
      current[x] = value;
    }

    for (let x = 0; x < width; x += 1) {
      const base = x * bytesPerPixel;
      let luminance = 0;
      if (colorType === 0 || colorType === 4) {
        luminance = current[base];
      } else {
        const r = current[base];
        const g = current[base + 1];
        const b = current[base + 2];
        luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      }
      luminanceSum += luminance;
      sampledPixels += 1;
      if (luminance < 10) darkPixels += 1;
    }

    const swap = previous;
    previous = current;
    current = swap;
  }

  if (sampledPixels === 0) return empty;
  return {
    analyzed: true,
    averageLuminance: luminanceSum / sampledPixels,
    darkPixelRatio: darkPixels / sampledPixels,
  };
}

function normalizeCaptionWords(value: string): string[] {
  return value
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
}

export function checkCaptionCues(
  raw: unknown,
  durationSec: number,
  narrationText?: string | null
): {
  cueCount: number;
  problems: Array<{ code: QualityGateIssueCode; message: string }>;
} {
  if (!Array.isArray(raw) || raw.length === 0) {
    return {
      cueCount: 0,
      problems: [{ code: 'caption_problem', message: 'captions are missing.' }],
    };
  }

  let previousStart = -1;
  let previousEnd = -1;
  const problems: Array<{ code: QualityGateIssueCode; message: string }> = [];

  for (let index = 0; index < raw.length; index += 1) {
    const cue = raw[index];
    if (!cue || typeof cue !== 'object' || Array.isArray(cue)) {
      problems.push({
        code: 'caption_problem',
        message: `caption cue ${index + 1} is malformed.`,
      });
      continue;
    }
    const record = cue as Record<string, unknown>;
    const text = typeof record.text === 'string' ? record.text.trim() : '';
    const startSec = Number(record.startSec);
    const endSec = Number(record.endSec);

    if (!text) {
      problems.push({
        code: 'caption_problem',
        message: `caption cue ${index + 1} has no text.`,
      });
      continue;
    }
    if (
      !Number.isFinite(startSec) ||
      !Number.isFinite(endSec) ||
      startSec < 0 ||
      endSec <= startSec
    ) {
      problems.push({
        code: 'caption_problem',
        message: `caption cue ${index + 1} has invalid timing.`,
      });
      continue;
    }
    if (startSec < previousStart) {
      problems.push({
        code: 'caption_problem',
        message: 'captions are out of order.',
      });
    } else if (previousEnd >= 0 && startSec < previousEnd - 0.01) {
      problems.push({
        code: 'subtitle_overlap',
        message: `caption cue ${index + 1} overlaps the previous cue.`,
      });
    }
    if (durationSec > 0 && endSec > durationSec + 1) {
      problems.push({
        code: 'caption_problem',
        message: `caption cue ${index + 1} runs past the scene duration.`,
      });
    }
    previousStart = startSec;
    previousEnd = Math.max(previousEnd, endSec);
  }

  const spokenWords = normalizeCaptionWords(sanitizeNarrationForTts(String(narrationText || '')));
  const captionWords = normalizeCaptionWords(
    raw
      .map((cue) =>
        cue && typeof cue === 'object' && !Array.isArray(cue)
          ? String((cue as Record<string, unknown>).text || '')
          : ''
      )
      .join(' ')
  );
  if (
    spokenWords.length > 0 &&
    spokenWords.join(' ') !== captionWords.join(' ')
  ) {
    problems.push({
      code: 'caption_problem',
      message: 'caption text does not match the scene narration.',
    });
  }

  return { cueCount: raw.length, problems };
}

function evaluateSceneQuality(
  scene: QualityGateSceneInput,
  liveAssets: boolean,
  checkSceneStatus = true
): QualityGateSceneResult {
  const sceneNumber = scene.sceneNumber;
  const issues: QualityGateIssue[] = [];
  const durationSec = Number(scene.durationSec);
  const durationValid = Number.isFinite(durationSec) && durationSec > 0;
  const hasVideoClip = isUsableMediaUrl(scene.videoClipUrl, 'data:video/');
  const hasVisual = hasVideoClip || isUsableMediaUrl(scene.imageUrl, 'data:image/');
  const hasAudioReference = isUsableMediaUrl(scene.audioClipUrl, 'data:audio/');
  const hasAudio = liveAssets
    ? hasAudioReference
    : !scene.audioClipUrl || hasAudioReference;
  const captions = checkCaptionCues(scene.captionCuesJson, durationValid ? durationSec : 0, scene.narrationText);
  const hasCaptions = captions.problems.length === 0;

  if (checkSceneStatus && scene.status === 'failed') {
    issues.push({
      code: 'scene_failed',
      sceneNumber,
      message: `Scene #${sceneNumber}: ${scene.errorMessage || 'scene is marked as failed.'}`,
    });
  }
  if (!hasVisual) {
    issues.push({
      code: 'missing_visual',
      sceneNumber,
      message: `Scene #${sceneNumber}: visual is missing or invalid.`,
    });
  }
  if (!hasAudio) {
    issues.push({
      code: 'bad_audio',
      sceneNumber,
      message: `Scene #${sceneNumber}: audio is missing or invalid.`,
    });
  }

  // Automated audio review: detect silent or clipped PCM narration.
  if (hasAudioReference) {
    const audio =
      scene.audioAnalysis !== undefined
        ? scene.audioAnalysis
        : analyzeWavDataUri(scene.audioClipUrl);
    if (audio.analyzed) {
      if (audio.peak < 0.01 || audio.rms < 0.0015) {
        issues.push({
          code: 'silent_audio',
          sceneNumber,
          message: `Scene #${sceneNumber}: audio is silent (peak ${audio.peak.toFixed(3)}).`,
        });
      } else if (audio.clippedRatio > 0.02 || audio.peak > 1.05) {
        issues.push({
          code: 'clipped_audio',
          sceneNumber,
          message: `Scene #${sceneNumber}: audio is clipped (${(audio.clippedRatio * 100).toFixed(1)}% samples at peak).`,
        });
      }
    }
  }

  // Automated visual review: detect black frames from PNG data or metadata.
  let frameAnalysis = scene.frameAnalysis || null;
  if (
    scene.frameAnalysis === undefined &&
    typeof scene.imageUrl === 'string' &&
    scene.imageUrl.startsWith('data:image/png')
  ) {
    const png = analyzePngDataUri(scene.imageUrl);
    if (png.analyzed) {
      frameAnalysis = {
        averageLuminance: png.averageLuminance,
        darkPixelRatio: png.darkPixelRatio,
      };
    }
  }
  if (frameAnalysis) {
    const avgLum = Number(frameAnalysis.averageLuminance);
    const darkRatio = Number(frameAnalysis.darkPixelRatio);
    if (
      (Number.isFinite(avgLum) && avgLum <= 8) ||
      (Number.isFinite(darkRatio) && darkRatio >= 0.98)
    ) {
      issues.push({
        code: 'black_frame',
        sceneNumber,
        message: `Scene #${sceneNumber}: visual is almost entirely black.`,
      });
    }
  }

  for (const problem of captions.problems) {
    issues.push({
      code: problem.code,
      sceneNumber,
      message: `Scene #${sceneNumber}: ${problem.message}`,
    });
  }
  if (!durationValid) {
    issues.push({
      code: 'invalid_duration',
      sceneNumber,
      message: `Scene #${sceneNumber}: duration is invalid.`,
    });
  }

  if (typeof scene.title === 'string' && !scene.title.trim()) {
    issues.push({
      code: 'inconsistent_scene_details',
      sceneNumber,
      message: `Scene #${sceneNumber}: scene title is missing.`,
    });
  }
  if (typeof scene.visualDescription === 'string' && !scene.visualDescription.trim()) {
    issues.push({
      code: 'inconsistent_scene_details',
      sceneNumber,
      message: `Scene #${sceneNumber}: visual description is missing.`,
    });
  }

  const score =
    (hasVisual ? 45 : 0) +
    (hasAudio && !issues.some((issue) => issue.code === 'silent_audio' || issue.code === 'clipped_audio')
      ? 25
      : 0) +
    (hasCaptions ? 20 : 0) +
    (durationValid ? 10 : 0);

  const notes = [
    `Visual ${hasVisual ? 'OK' : 'missing'}`,
    `Audio ${hasAudio ? (hasAudioReference ? 'OK' : 'fallback') : 'missing'}`,
    `Captions ${captions.cueCount} cues${hasCaptions ? '' : ' (invalid)'}`,
    `Duration ${durationValid ? 'OK' : 'invalid'}`,
    `Motion ${hasVideoClip ? 'live clip' : 'FFmpeg camera motion'}`,
  ].join(' · ');

  return {
    sceneNumber,
    score,
    passed: issues.length === 0,
    issues,
    notes,
  };
}

export function evaluateQualityGate(params: {
  scenes: QualityGateSceneInput[];
  liveAssets?: boolean;
  checkSceneStatus?: boolean;
}): QualityGateReport {
  const liveAssets = params.liveAssets !== false;
  const sortedScenes = [...params.scenes].sort((a, b) => a.sceneNumber - b.sceneNumber);

  const duplicateNumbers = new Set<number>();
  const seenNumbers = new Set<number>();
  for (const scene of sortedScenes) {
    if (seenNumbers.has(scene.sceneNumber)) duplicateNumbers.add(scene.sceneNumber);
    seenNumbers.add(scene.sceneNumber);
  }

  const sceneResults = sortedScenes.map((scene) =>
    evaluateSceneQuality(scene, liveAssets, params.checkSceneStatus !== false)
  );
  const issues = sceneResults.flatMap((result) => result.issues);

  for (const sceneNumber of duplicateNumbers) {
    issues.push({
      code: 'inconsistent_scene_details',
      sceneNumber,
      message: `Scene #${sceneNumber}: duplicate scene number detected.`,
    });
  }

  if (sceneResults.length === 0) {
    issues.unshift({
      code: 'no_scenes',
      sceneNumber: null,
      message: 'No scenes exist for this production.',
    });
  }

  const score =
    sceneResults.length > 0
      ? Math.round(
          sceneResults.reduce((sum, result) => sum + result.score, 0) / sceneResults.length
        )
      : 0;

  return {
    passed: issues.length === 0,
    score,
    sceneCount: sceneResults.length,
    visualSceneCount: sortedScenes.filter((scene) =>
      Boolean(scene.imageUrl?.trim() || scene.videoClipUrl?.trim())
    ).length,
    voiceSceneCount: sortedScenes.filter((scene) => Boolean(scene.audioClipUrl?.trim())).length,
    issues,
    scenes: sceneResults,
    checkedAt: new Date().toISOString(),
  };
}

export function qualityGateErrorMessage(report: QualityGateReport): string {
  if (report.passed) return 'Quality gate passed.';
  const shown = report.issues.slice(0, 4).map((issue) => issue.message);
  const more =
    report.issues.length > shown.length
      ? ` (+${report.issues.length - shown.length} more issue(s))`
      : '';
  return `Quality gate failed: ${shown.join(' ')}${more}`;
}

export async function evaluateProjectQualityGate(projectId: number): Promise<QualityGateReport> {
  const [project] = await db.select().from(projects).where(eq(projects.id, projectId)).limit(1);
  if (!project) {
    throw new Error(`Project ${projectId} was not found.`);
  }

  const projectScenes = await db
    .select()
    .from(scenes)
    .where(eq(scenes.projectId, projectId))
    .orderBy(asc(scenes.sceneNumber));

  const [qaJob] = await db
    .select({ status: generationJobs.status })
    .from(generationJobs)
    .where(
      and(
        eq(generationJobs.projectId, projectId),
        eq(generationJobs.stage, 'quality_assurance')
      )
    )
    .orderBy(desc(generationJobs.id))
    .limit(1);

  const pipelineInput = asRecord(asRecord(project.creativeBriefJson).pipelineInput);
  const base = evaluateQualityGate({
    scenes: projectScenes,
    liveAssets: pipelineInput.generateLiveAssets !== false,
  });

  const issues = [...base.issues];
  if (!qaJob) {
    issues.push({
      code: 'qa_failed',
      sceneNumber: null,
      message: 'Quality check stage has not run for this project.',
    });
  } else if (qaJob.status !== 'completed') {
    issues.push({
      code: 'qa_failed',
      sceneNumber: null,
      message: `Quality check stage is "${qaJob.status}".`,
    });
  }

  return {
    ...base,
    issues,
    passed: issues.length === 0,
  };
}

export async function assertProjectQualityGate(projectId: number): Promise<QualityGateReport> {
  const report = await evaluateProjectQualityGate(projectId);
  if (!report.passed) {
    throw new QualityGateError(report);
  }
  return report;
}
