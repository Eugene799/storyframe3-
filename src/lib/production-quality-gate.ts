import { and, asc, desc, eq } from 'drizzle-orm';
import { db } from '../db/index.ts';
import { generationJobs, projects, scenes } from '../db/schema.ts';

export type QualityGateIssueCode =
  | 'no_scenes'
  | 'missing_visual'
  | 'bad_audio'
  | 'caption_problem'
  | 'invalid_duration'
  | 'scene_failed'
  | 'qa_failed';

export interface QualityGateIssue {
  code: QualityGateIssueCode;
  sceneNumber: number | null;
  message: string;
}

export interface QualityGateSceneInput {
  sceneNumber: number;
  status?: string | null;
  imageUrl?: string | null;
  videoClipUrl?: string | null;
  audioClipUrl?: string | null;
  captionCuesJson?: unknown;
  durationSec?: number | null;
  errorMessage?: string | null;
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
  issues: QualityGateIssue[];
  scenes: QualityGateSceneResult[];
  checkedAt: string;
}

export class QualityGateError extends Error {
  public readonly statusCode = 409;
  public readonly report: QualityGateReport;

  constructor(report: QualityGateReport, message?: string) {
    super(message || qualityGateErrorMessage(report));
    this.name = 'QualityGateError';
    this.report = report;
  }
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function isUsableVisual(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed) return false;
  return (
    trimmed.startsWith('/') ||
    trimmed.startsWith('https://') ||
    trimmed.startsWith('http://') ||
    trimmed.startsWith('data:image/')
  );
}

function isUsableAudio(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed) return false;
  return (
    trimmed.startsWith('/') ||
    trimmed.startsWith('https://') ||
    trimmed.startsWith('http://') ||
    trimmed.startsWith('data:audio/')
  );
}

function checkCaptionCues(
  raw: unknown,
  durationSec: number
): { cueCount: number; problem: string | null } {
  if (!Array.isArray(raw) || raw.length === 0) {
    return { cueCount: 0, problem: 'captions are missing.' };
  }

  let previousStart = -1;
  for (let index = 0; index < raw.length; index += 1) {
    const cue = raw[index];
    if (!cue || typeof cue !== 'object' || Array.isArray(cue)) {
      return { cueCount: raw.length, problem: `caption cue ${index + 1} is malformed.` };
    }
    const record = cue as Record<string, unknown>;
    const text = typeof record.text === 'string' ? record.text.trim() : '';
    const startSec = Number(record.startSec);
    const endSec = Number(record.endSec);

    if (!text) {
      return { cueCount: raw.length, problem: `caption cue ${index + 1} has no text.` };
    }
    if (
      !Number.isFinite(startSec) ||
      !Number.isFinite(endSec) ||
      startSec < 0 ||
      endSec <= startSec
    ) {
      return { cueCount: raw.length, problem: `caption cue ${index + 1} has invalid timing.` };
    }
    if (startSec < previousStart) {
      return { cueCount: raw.length, problem: 'captions are out of order.' };
    }
    if (durationSec > 0 && endSec > durationSec + 1) {
      return {
        cueCount: raw.length,
        problem: `caption cue ${index + 1} runs past the scene duration.`,
      };
    }
    previousStart = startSec;
  }

  return { cueCount: raw.length, problem: null };
}

export function evaluateSceneQuality(
  scene: QualityGateSceneInput,
  liveAssets: boolean,
  options: { checkSceneStatus?: boolean } = {}
): QualityGateSceneResult {
  const sceneNumber = scene.sceneNumber;
  const issues: QualityGateIssue[] = [];
  const durationSec = Number(scene.durationSec);
  const durationValid = Number.isFinite(durationSec) && durationSec > 0;
  const hasVisual = isUsableVisual(scene.imageUrl);
  const hasAudioReference = isUsableAudio(scene.audioClipUrl);
  const hasAudio = liveAssets
    ? hasAudioReference
    : scene.audioClipUrl == null || scene.audioClipUrl === '' || hasAudioReference;
  const captions = checkCaptionCues(scene.captionCuesJson, durationValid ? durationSec : 0);
  const hasCaptions = captions.problem === null;
  const hasMotion = Boolean(scene.videoClipUrl) || hasVisual;

  if (options.checkSceneStatus !== false && scene.status === 'failed') {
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
  if (!hasCaptions) {
    issues.push({
      code: 'caption_problem',
      sceneNumber,
      message: `Scene #${sceneNumber}: ${captions.problem}`,
    });
  }
  if (!durationValid) {
    issues.push({
      code: 'invalid_duration',
      sceneNumber,
      message: `Scene #${sceneNumber}: duration is invalid.`,
    });
  }

  const score =
    (hasVisual ? 40 : 0) +
    (hasAudio ? 25 : 0) +
    (hasCaptions ? 20 : 0) +
    (durationValid ? 10 : 0) +
    (hasMotion ? 5 : 0);

  const notes = [
    `Visual ${hasVisual ? 'OK' : 'missing'}`,
    `Audio ${hasAudio ? (hasAudioReference ? 'OK' : 'fallback') : 'missing'}`,
    `Captions ${captions.cueCount} cues${hasCaptions ? '' : ' (invalid)'}`,
    `Duration ${durationValid ? 'OK' : 'invalid'}`,
    `Motion ${scene.videoClipUrl ? 'live clip' : 'FFmpeg camera motion'}`,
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
  const sceneResults = sortedScenes.map((scene) =>
    evaluateSceneQuality(scene, liveAssets, { checkSceneStatus: params.checkSceneStatus })
  );
  const issues = sceneResults.flatMap((result) => result.issues);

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
    .select()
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
  } else {
    const storedGate = asRecord(asRecord(qaJob.outputMetaJson).qualityGate);
    if (storedGate.passed === false) {
      issues.push({
        code: 'qa_failed',
        sceneNumber: null,
        message: 'Stored quality check result did not pass.',
      });
    }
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
