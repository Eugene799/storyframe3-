import { randomUUID } from 'node:crypto';
import { and, asc, desc, eq, inArray, ne, sql } from 'drizzle-orm';
import { db } from '../db/index.ts';
import {
  projects,
  scripts,
  storyboards,
  scenes,
  assets,
  generationJobs,
  agentRuns,
  providerUsage,
  renderJobs,
  publishingJobs,
  projectVersions,
  userSettings,
  profiles,
  creditTransactions,
} from '../db/schema.ts';
import {
  calculateScenePlan,
  buildCaptionCues,
  normalizeTargetDuration,
  type ScenePlanAllocation,
} from './scene-planner.ts';
import { getServerEnvConfig } from './env-config.ts';
import {
  planSmartMixedVideoScenes,
  type SmartMixedVideoPlan,
  type VideoGenVisualPacing,
  type VideoRoutingMode,
} from './smart-video-router.ts';
import {
  runBatchedOrchestration,
  generateSceneImageAsset,
  generateSceneVideoClip,
  generateVoiceoverNarration,
  getStudioReferenceImage,
  generateViralProductionPlan,
  type GeneratedStoryboardPayload,
} from './provider-registry.ts';
import { MAX_SCENES } from './scene-planner.ts';
import { buildDeterministicViralMetadata, cuesToSrt, type ViralMetadata } from './viral-metadata.ts';
import { type ViralPlan } from './viral-planner.ts';
import { STORYFRAME_60S_SCENES } from './storyframe-showcase.ts';
import {
  downloadAndStoreExternalVideoToR2,
  persistSceneImageToR2,
} from './crypto-and-storage.ts';
import type { CreditOperationType } from './credit-ledger.ts';
import {
  assertProjectQualityGate,
  evaluateQualityGate,
  qualityGateErrorMessage,
} from './production-quality-gate.ts';
import { createProjectVersionSnapshot } from './project-versions.ts';
import { recordObservabilityEvent } from './observability.ts';
import {
  buildGlobalStyleBible,
  buildSingleShotVisualPrompt,
  detectVisualMetaphorRequirement,
  extractCanonicalStoryBible,
  extractCleanStockQuery,
  injectGlobalStyleIntoVisualPrompt,
  repairOrRegenerateSceneNarration,
  type GlobalStyleBible,
  type StoryBible,
} from './script-sanitizer-and-bible.ts';
import {
  isHybridHeroSceneIndex,
  normalizeSceneMotionMode,
  type SceneMotionMode,
} from './production-presets.ts';

export interface ProductionRunInput {
  userUid: string;
  title: string;
  prompt: string;
  formatType: 'short_form' | 'long_form';
  generationMode: 'text_to_video' | 'script_to_video' | 'image_to_video';
  targetDurationSec: number;
  aspectRatio: '9:16' | '1:1' | '16:9';
  visualStyle: string;
  qualityTier: 'fast_preview' | 'standard' | 'high_quality';
  targetPlatform: string;
  voiceName?: string;
  generateLiveAssets?: boolean;
  videoRoutingMode?: VideoRoutingMode;
  budgetCapUsd?: number;
  visualPacing?: VideoGenVisualPacing;
  convertImagesToVideos?: boolean;
  customAiStyle?: string;
  sceneMotionMode?: SceneMotionMode;
  sourceUrl?: string;
}

export function normalizeProductionRunInput(input: ProductionRunInput): ProductionRunInput {
  const title = String(input.title || '').trim();
  const prompt = String(input.prompt || '').trim();
  if (!input.userUid?.trim()) throw new Error('Authenticated user UID is required.');
  if (!title) throw new Error('A project title is required.');
  if (!prompt) throw new Error('A creative prompt or script is required.');

  const formatType: ProductionRunInput['formatType'] =
    input.formatType === 'long_form' ? 'long_form' : 'short_form';
  const generationMode: ProductionRunInput['generationMode'] =
    input.generationMode === 'script_to_video'
      ? 'script_to_video'
      : input.generationMode === 'image_to_video'
      ? 'image_to_video'
      : 'text_to_video';
  const aspectRatio: ProductionRunInput['aspectRatio'] =
    input.aspectRatio === '9:16' || input.aspectRatio === '1:1'
      ? input.aspectRatio
      : '16:9';
  const qualityTier: ProductionRunInput['qualityTier'] =
    input.qualityTier === 'high_quality'
      ? 'high_quality'
      : input.qualityTier === 'standard'
      ? 'standard'
      : 'fast_preview';
  const visualPacing: VideoGenVisualPacing =
    input.visualPacing === 'FAST' || input.visualPacing === 'SLOW'
      ? input.visualPacing
      : 'MEDIUM';

  const requestedDuration = Number(input.targetDurationSec);
  const targetDurationSec = Number.isFinite(requestedDuration)
    ? normalizeTargetDuration(requestedDuration, formatType)
    : formatType === 'long_form'
    ? 300
    : 60;

  return {
    ...input,
    userUid: input.userUid.trim(),
    title,
    prompt,
    formatType,
    generationMode,
    targetDurationSec,
    aspectRatio,
    visualStyle: String(input.visualStyle || '').trim() || 'Cinematic Documentary',
    qualityTier,
    targetPlatform:
      String(input.targetPlatform || '').trim() ||
      (formatType === 'short_form' ? 'YouTube Shorts' : 'YouTube'),
    voiceName: String(input.voiceName || '').trim() || 'Kore',
    generateLiveAssets: input.generateLiveAssets !== false,
    visualPacing,
    sceneMotionMode: normalizeSceneMotionMode(input.sceneMotionMode),
  };
}

export const PIPELINE_STAGE_ORDER = [
  'creative_brief',
  'script',
  'storyboard',
  'scene_plan',
  'asset_generation',
  'voiceover_generation',
  'clip_generation',
  'timeline_assembly',
  'captions_audio',
  'quality_assurance',
  'final_rendering',
  'export',
] as const;

export type PipelineStageName = (typeof PIPELINE_STAGE_ORDER)[number];

export const PIPELINE_STAGE_COUNT = PIPELINE_STAGE_ORDER.length;

export const PIPELINE_LEASE_MS = 3 * 60 * 1000;
const PIPELINE_LEASE_HEARTBEAT_MS = Math.max(1_000, Math.floor(PIPELINE_LEASE_MS / 3));

/**
 * Per-provider cost table used for the live cost ledger.
 * A compound provider string such as "videogen_queued + pexels_video" is
 * split on "+" and each provider token is counted once.
 */
export const PROVIDER_COST_TABLE_USD: Record<string, number> = {
  ollama_cloud: 0.001,
  cloudflare_workers_ai: 0.002,
  leonardo_ai: 0.025,
  studio_vault: 0,
  studio_vault_fallback: 0,
  videogen: 0.14,
  videogen_queued: 0.14,
  everypixel_video: 0.09,
  everypixel_queued: 0.09,
  pexels_video: 0,
  ffmpeg_motion: 0,
  ffmpeg_motion_compiler: 0,
  elevenlabs: 0.012,
  storyframe_dsp_fallback: 0,
  storyframe_orchestrator: 0,
  storyframe_viral_planner: 0,
  storyframe_metadata_engine: 0,
  storyframe_timeline_engine: 0,
  storyframe_caption_engine: 0,
  storyframe_qa_engine: 0,
  render_queue: 0,
  ffmpeg_h264_master_compiler: 0,
};

export const PIPELINE_AGENT_SPECS: Record<
  PipelineStageName,
  Array<{ agentNumber: number; agentName: string; responsibility: string }>
> = {
  creative_brief: [
    {
      agentNumber: 1,
      agentName: 'Agent 1 — Creative Director & Viral Planner',
      responsibility:
        'Executes 6-stage Viral Planner: Intent Lock, Amplifier Angle, Beat Map, Anti-Sameness & Self-Critic.',
    },
  ],
  script: [
    {
      agentNumber: 2,
      agentName: 'Agent 2 — Scriptwriter',
      responsibility: 'Authors hook, time-calibrated narration, chapters, and call-to-action.',
    },
  ],
  storyboard: [
    {
      agentNumber: 3,
      agentName: 'Agent 3 — Storyboard Architect',
      responsibility: 'Converts script into timed scene sequences, camera paths, and transitions.',
    },
  ],
  scene_plan: [
    {
      agentNumber: 4,
      agentName: 'Agent 4 — Visual Prompt Engineer',
      responsibility: 'Synthesizes character-consistent image and motion prompts per scene.',
    },
  ],
  asset_generation: [
    {
      agentNumber: 5,
      agentName: 'Agent 5 — Image Generation Agent',
      responsibility:
        'Generates custom AI keyframes via Cloudflare Workers AI (FLUX.1-schnell) with Leonardo AI / Pexels fallback.',
    },
  ],
  voiceover_generation: [
    {
      agentNumber: 7,
      agentName: 'Agent 7 — Voice and Audio Agent',
      responsibility:
        'Synthesizes ElevenLabs Multilingual v2 voiceovers across all scenes with word-level caption timing.',
    },
  ],
  clip_generation: [
    {
      agentNumber: 6,
      agentName: 'Agent 6 — Video Motion & B-Roll Agent',
      responsibility:
        'Smart Workflow rotates VideoGen, Everypixel Labs, Pexels HD MP4 B-Roll, and FFmpeg motion within budget.',
    },
  ],
  timeline_assembly: [
    {
      agentNumber: 8,
      agentName: 'Agent 8 — Editing and Assembly Agent',
      responsibility:
        'Builds multi-track timeline, transitions, captions, and prepares FFmpeg H.264/AAC render graph.',
    },
  ],
  captions_audio: [],
  quality_assurance: [
    {
      agentNumber: 9,
      agentName: 'Agent 9 — Quality Assurance Agent',
      responsibility: 'Audits visual continuity, narration sync, captions, and target duration.',
    },
  ],
  final_rendering: [
    {
      agentNumber: 11,
      agentName: 'Agent 11 — Production Recovery Agent',
      responsibility:
        'Verifies durable stage checkpoints, manages idempotency, and queues the master render job.',
    },
  ],
  export: [
    {
      agentNumber: 10,
      agentName: 'Agent 10 — Optimization Agent',
      responsibility: 'Generates A/B hooks, platform titles, descriptions, and hashtags.',
    },
    {
      agentNumber: 12,
      agentName: 'Agent 12 — Viral Metadata Writer & Auto-Publisher',
      responsibility:
        'Generates 8-pattern A/B titles, 6-platform descriptions, SRT cues, and publish-ready records.',
    },
  ],
};

export interface PipelineStageDefinition {
  stage: PipelineStageName;
  index: number;
  sceneStage: boolean;
}

const SCENE_STAGES = new Set<PipelineStageName>([
  'scene_plan',
  'asset_generation',
  'voiceover_generation',
  'clip_generation',
  'timeline_assembly',
  'captions_audio',
  'quality_assurance',
]);

export const PIPELINE_STAGES: PipelineStageDefinition[] = PIPELINE_STAGE_ORDER.map((stage, index) => ({
  stage,
  index,
  sceneStage: SCENE_STAGES.has(stage),
}));

export interface LeaseInfo {
  workerId: string;
  attempt: number;
  startedAt: string;
  expiresAt: string;
}

export interface SceneCheckpoint {
  sceneNumber: number;
  status: 'planned' | 'queued' | 'generating' | 'completed' | 'failed' | 'skipped';
  title?: string;
  imageUrl?: string | null;
  imageObjectKey?: string | null;
  imageStorageProvider?: string | null;
  imageMimeType?: string | null;
  imageSizeBytes?: number;
  videoClipUrl?: string | null;
  audioStored?: boolean;
  cueCount?: number;
  providerUsed?: string | null;
  modelUsed?: string | null;
  latencyMs?: number;
  costUsd?: number;
  completedAt?: string;
  error?: string | null;
  [key: string]: unknown;
}

export interface StageCheckpoint {
  version: number;
  stage: PipelineStageName;
  lease: LeaseInfo | null;
  attempt: number;
  accumulatedDurationMs: number;
  costUsd: number;
  progress: number;
  scenes: Record<string, SceneCheckpoint>;
  stageCompletedAt: string | null;
  error: string | null;
  [key: string]: unknown;
}

export interface ProductionPipelineResult {
  project: typeof projects.$inferSelect;
  scenes: Array<typeof scenes.$inferSelect>;
  plan: ScenePlanAllocation;
  viralPlan: ViralPlan;
  viralMetadata: ViralMetadata;
  smartMixPlan: SmartMixedVideoPlan;
  globalStyle: GlobalStyleBible;
  sceneAudioCues: Array<{ sceneNumber: number; audioCue: string }>;
}

export interface QueueProductionPipelineOptions {
  billing?: {
    creditsDeducted: number;
    operationType?: CreditOperationType;
  };
}

export interface QueuedProductionPipeline {
  project: typeof projects.$inferSelect;
  plan: ScenePlanAllocation;
  smartMixPlan: SmartMixedVideoPlan;
  jobs: Array<typeof generationJobs.$inferSelect>;
}

export interface DrainStageResult {
  processed: boolean;
  projectId?: number;
  stage?: PipelineStageName;
  status?: 'completed' | 'failed' | 'cancelled';
  error?: string;
  recoveredLeaseCount: number;
}

export interface ProductionPipelineState {
  project: typeof projects.$inferSelect;
  jobs: Array<typeof generationJobs.$inferSelect>;
  stages: Array<{
    stage: PipelineStageName;
    jobId: number;
    status: string;
    progress: number;
    attempt: number;
    retryCount: number;
    durationMs: number;
    elapsedMs: number;
    actualCostUsd: number;
    estimatedCostUsd: number;
    providerName: string;
    modelName: string;
    errorInfo: string | null;
    actionableError: string | null;
    completedScenes: number;
    totalScenes: number;
    sceneCheckpoints: SceneCheckpoint[];
    leaseExpiresAt: string | null;
  }>;
  failedStage: PipelineStageName | null;
  totalProgress: number;
  totalDurationMs: number;
  totalCostUsd: number;
  totalEstimatedCostUsd: number;
}

export class PipelineControlError extends Error {
  public readonly statusCode: number;
  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = 'PipelineControlError';
    this.statusCode = statusCode;
  }
}

export class PipelineBusyError extends PipelineControlError {
  constructor(message = 'This production pipeline is already running.') {
    super(message, 409);
    this.name = 'PipelineBusyError';
  }
}

export class PipelineCancelledError extends PipelineControlError {
  constructor(message = 'The production pipeline was cancelled.') {
    super(message, 409);
    this.name = 'PipelineCancelledError';
  }
}

export class PipelineStageExecutionError extends Error {
  public readonly statusCode = 500;
  public readonly stage: PipelineStageName;
  public readonly projectId: number;
  constructor(stage: PipelineStageName, projectId: number, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'PipelineStageExecutionError';
    this.stage = stage;
    this.projectId = projectId;
  }
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function resolveProductionRunInput(
  project: typeof projects.$inferSelect,
  userUid: string = project.userUid
): ProductionRunInput {
  const saved = asRecord(asRecord(project.creativeBriefJson).pipelineInput);
  const fallback: ProductionRunInput = {
    userUid,
    title: project.title,
    prompt: project.description.trim() ? project.description : project.title,
    formatType: project.formatType as ProductionRunInput['formatType'],
    generationMode: project.generationMode as ProductionRunInput['generationMode'],
    targetDurationSec: project.targetDurationSec,
    aspectRatio: project.aspectRatio as ProductionRunInput['aspectRatio'],
    visualStyle: project.visualStyle,
    qualityTier: project.qualityTier as ProductionRunInput['qualityTier'],
    targetPlatform: project.targetPlatform,
    voiceName: 'Kore',
    generateLiveAssets: true,
  };
  if (Object.keys(saved).length === 0) return normalizeProductionRunInput(fallback);
  return normalizeProductionRunInput({ ...fallback, ...saved, userUid } as ProductionRunInput);
}

export function roundUsd(value: number): number {
  return Math.round((Number.isFinite(value) ? value : 0) * 1_000_000) / 1_000_000;
}

export function clampProgress(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, value));
}

export function costForProvider(providerUsed: string | null | undefined): number {
  if (!providerUsed) return 0;
  const tokens = Array.from(
    new Set(
      providerUsed
        .toLowerCase()
        .split('+')
        .map((token) => token.trim())
        .filter(Boolean)
    )
  );
  return roundUsd(tokens.reduce((sum, token) => sum + (PROVIDER_COST_TABLE_USD[token] || 0), 0));
}

export function computeProjectProgress(stage: PipelineStageName, stageProgress: number): number {
  const stageIndex = PIPELINE_STAGE_ORDER.indexOf(stage);
  if (stageIndex < 0) return 0;
  const safeStageProgress = clampProgress(stageProgress);
  return Math.round(((stageIndex + safeStageProgress / 100) / PIPELINE_STAGE_COUNT) * 100);
}

export function projectStatusForStage(stage: PipelineStageName, complete = false): string {
  if (stage === 'export') return complete ? 'completed' : 'assembling';
  switch (stage) {
    case 'creative_brief':
    case 'script':
    case 'storyboard':
    case 'scene_plan':
      return 'planning';
    case 'asset_generation':
      return 'generating_assets';
    case 'voiceover_generation':
      return 'generating_audio';
    case 'clip_generation':
      return 'generating_video';
    case 'timeline_assembly':
    case 'captions_audio':
      return 'assembling';
    case 'quality_assurance':
      return 'quality_check';
    case 'final_rendering':
      return 'rendering';
    default:
      return 'planning';
  }
}

export function normalizeStageCheckpoint(raw: unknown, stage: PipelineStageName): StageCheckpoint {
  const obj = asRecord(raw);
  const rawScenes = asRecord(obj.scenes);
  const normalizedScenes: Record<string, SceneCheckpoint> = {};
  for (const [key, value] of Object.entries(rawScenes)) {
    const sceneObj = asRecord(value);
    const sceneNumber = Number(sceneObj.sceneNumber ?? key);
    if (!Number.isFinite(sceneNumber)) continue;
    normalizedScenes[String(sceneNumber)] = {
      ...sceneObj,
      sceneNumber,
      status: (sceneObj.status as SceneCheckpoint['status']) || 'planned',
    };
  }

  const rawLease = asRecord(obj.lease);
  const lease =
    rawLease.workerId && rawLease.expiresAt
      ? {
          workerId: String(rawLease.workerId),
          attempt: Number(rawLease.attempt) || 1,
          startedAt: String(rawLease.startedAt || new Date().toISOString()),
          expiresAt: String(rawLease.expiresAt),
        }
      : null;

  return {
    ...obj,
    version: 1,
    stage,
    lease,
    attempt: Number(obj.attempt) || 0,
    accumulatedDurationMs: Math.max(0, Number(obj.accumulatedDurationMs) || 0),
    costUsd: Math.max(0, Number(obj.costUsd) || 0),
    progress: clampProgress(Number(obj.progress) || 0),
    scenes: normalizedScenes,
    stageCompletedAt: typeof obj.stageCompletedAt === 'string' ? obj.stageCompletedAt : null,
    error: typeof obj.error === 'string' ? obj.error : null,
  };
}

export function countCompletedSceneCheckpoints(checkpoint: StageCheckpoint): number {
  return Object.values(checkpoint.scenes || {}).filter((scene) => scene.status === 'completed').length;
}

function summarizeSceneField(
  checkpoint: StageCheckpoint,
  field: 'providerUsed' | 'modelUsed'
): string {
  return Array.from(
    new Set(
      Object.values(checkpoint.scenes)
        .map((scene) => scene[field])
        .filter((value): value is string => Boolean(value))
    )
  ).join(' + ');
}

function isLeaseActive(checkpoint: StageCheckpoint): boolean {
  return Boolean(
    checkpoint.lease && new Date(checkpoint.lease.expiresAt).getTime() > Date.now()
  );
}

function matchesStageAttempt(attempt: number) {
  return sql<boolean>`(${generationJobs.checkpointJson} ->> 'attempt') = ${String(attempt)}`;
}

export function computeSceneStageProgress(checkpoint: StageCheckpoint, totalScenes: number): number {
  if (totalScenes <= 0) return 0;
  return clampProgress((countCompletedSceneCheckpoints(checkpoint) / totalScenes) * 100);
}

export function computeStageCostEstimates(params: {
  sceneCount: number;
  smartMixPlan: Pick<SmartMixedVideoPlan, 'slots'>;
  textProviderConfigured: boolean;
  voiceProviderConfigured: boolean;
  liveAssetsEnabled?: boolean;
}): Record<PipelineStageName, number> {
  if (params.liveAssetsEnabled === false) {
    return {
      creative_brief: 0,
      script: 0,
      storyboard: 0,
      scene_plan: 0,
      asset_generation: 0,
      voiceover_generation: 0,
      clip_generation: 0,
      timeline_assembly: 0,
      captions_audio: 0,
      quality_assurance: 0,
      final_rendering: 0,
      export: 0,
    };
  }
  const imageUnitCosts: Record<string, number> = {
    cloudflare_workers_ai: 0.002,
    leonardo_ai: 0.025,
      studio_vault: 0,
  };
  const videoUnitCosts: Record<string, number> = {
    videogen: 0.14,
    everypixel_video: 0.09,
    leonardo_motion: 0.06,
    pexels_video: 0,
    ffmpeg_motion: 0,
  };
  const slots = params.smartMixPlan.slots || [];
  const imageEstimate = slots.reduce(
    (sum, slot) => sum + (imageUnitCosts[slot.imageChoice] ?? 0),
    0
  );
  const videoEstimate = slots.reduce(
    (sum, slot) => sum + (videoUnitCosts[slot.videoChoice] ?? 0),
    0
  );
  const textEstimate = params.textProviderConfigured ? 0.001 : 0;
  const voiceEstimate = params.voiceProviderConfigured ? 0.012 * Math.max(0, params.sceneCount) : 0;

  return {
    creative_brief: roundUsd(textEstimate * 2),
    script: 0,
    storyboard: 0,
    scene_plan: 0,
    asset_generation: roundUsd(imageEstimate),
    voiceover_generation: roundUsd(voiceEstimate),
    clip_generation: roundUsd(videoEstimate),
    timeline_assembly: 0,
    captions_audio: 0,
    quality_assurance: 0,
    final_rendering: 0,
    export: 0,
  };
}

function stageIndexOf(stage: string): number {
  const index = PIPELINE_STAGE_ORDER.indexOf(stage as PipelineStageName);
  return index < 0 ? Number.MAX_SAFE_INTEGER : index;
}

function plannedSceneCount(plan: ScenePlanAllocation): number {
  return Math.min(plan.sceneCount, MAX_SCENES);
}

async function loadProjectJobs(projectId: number): Promise<Array<typeof generationJobs.$inferSelect>> {
  const rows = await db
    .select()
    .from(generationJobs)
    .where(eq(generationJobs.projectId, projectId))
    .orderBy(asc(generationJobs.id));
  return rows.sort((a, b) => stageIndexOf(a.stage) - stageIndexOf(b.stage) || a.id - b.id);
}

async function getJobStatus(jobId: number): Promise<string | undefined> {
  const [job] = await db
    .select({ status: generationJobs.status })
    .from(generationJobs)
    .where(eq(generationJobs.id, jobId))
    .limit(1);
  return job?.status;
}

async function requeueStageJob(
  job: typeof generationJobs.$inferSelect,
  checkpoint: StageCheckpoint,
  options: {
    retryIncrement: boolean;
    errorInfo: string | null;
    requireExpiredLease?: boolean;
  }
): Promise<boolean> {
  const nowIso = new Date().toISOString();
  const expiredLeaseGuard = options.requireExpiredLease
    ? sql<boolean>`(
        ${generationJobs.checkpointJson} -> 'lease' ->> 'expiresAt' IS NULL
        OR (${generationJobs.checkpointJson} -> 'lease' ->> 'expiresAt') <= ${nowIso}
      )`
    : undefined;
  const [requeued] = await db
    .update(generationJobs)
    .set({
      status: 'queued',
      retryCount: job.retryCount + (options.retryIncrement ? 1 : 0),
      errorInfo: options.errorInfo,
      checkpointJson: { ...checkpoint, lease: null, error: null },
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(generationJobs.id, job.id),
        eq(generationJobs.status, job.status),
        ...(expiredLeaseGuard ? [expiredLeaseGuard] : [])
      )
    )
    .returning({ id: generationJobs.id });
  return Boolean(requeued);
}

async function setProjectStatusForStage(
  projectId: number,
  stage: PipelineStageName,
  options: { allowCancelled?: boolean } = {}
): Promise<void> {
  const statusGuard = options.allowCancelled
    ? ne(projects.status, 'completed')
    : and(ne(projects.status, 'completed'), ne(projects.status, 'cancelled'));
  await db
    .update(projects)
    .set({ status: projectStatusForStage(stage, false), updatedAt: new Date() })
    .where(and(eq(projects.id, projectId), statusGuard));
}

async function loadProjectScenes(projectId: number): Promise<Array<typeof scenes.$inferSelect>> {
  return db
    .select()
    .from(scenes)
    .where(eq(scenes.projectId, projectId))
    .orderBy(asc(scenes.sceneNumber));
}

async function requireOwnedProject(
  projectId: number,
  userUid: string
): Promise<typeof projects.$inferSelect> {
  const [project] = await db
    .select()
    .from(projects)
    .where(and(eq(projects.id, projectId), eq(projects.userUid, userUid)))
    .limit(1);
  if (!project) {
    throw new PipelineControlError('Project not found or access denied.', 403);
  }
  return project;
}

async function loadProjectById(projectId: number): Promise<typeof projects.$inferSelect> {
  const [project] = await db.select().from(projects).where(eq(projects.id, projectId)).limit(1);
  if (!project) {
    throw new PipelineControlError('Project not found or access denied.', 403);
  }
  return project;
}

async function resolveSmartMixPlan(params: {
  input: ProductionRunInput;
  projectId: number;
  mediaStrategy?: StoryBible['media_strategy'];
  savedPlan?: SmartMixedVideoPlan | null;
  settingsRow?: {
    maxBudgetPerProjectUsd: number;
    preferredVideoProvider: string;
  } | null;
}): Promise<SmartMixedVideoPlan> {
  if (params.savedPlan && Array.isArray(params.savedPlan.slots)) {
    return params.savedPlan;
  }

  let settingsRow = params.settingsRow;
  if (settingsRow === undefined) {
    const [loaded] = await db
      .select({
        maxBudgetPerProjectUsd: userSettings.maxBudgetPerProjectUsd,
        preferredVideoProvider: userSettings.preferredVideoProvider,
      })
      .from(userSettings)
      .where(eq(userSettings.userUid, params.input.userUid))
      .limit(1);
    settingsRow = loaded ?? null;
  }
  const cfg = getServerEnvConfig();
  const budgetCapUsd =
    Number(params.input.budgetCapUsd) > 0
      ? Number(params.input.budgetCapUsd)
      : Number(settingsRow?.maxBudgetPerProjectUsd || 15.0);
  const routingMode =
    params.input.videoRoutingMode || settingsRow?.preferredVideoProvider || 'smart_mix';
  const sceneCount = plannedSceneCount(
    calculateScenePlan({
      targetDurationSec: params.input.targetDurationSec,
      formatType: params.input.formatType,
      qualityTier: params.input.qualityTier,
    })
  );

  return planSmartMixedVideoScenes({
    sceneCount,
    budgetCapUsd,
    qualityTier: params.input.qualityTier,
    routingMode,
    mediaStrategy: params.mediaStrategy,
    prompt: params.input.prompt,
    title: params.input.title,
    visualStyle: params.input.visualStyle,
    available: {
      videogen: cfg.videogen.configured,
      everypixel: cfg.everypixel.configured,
      cloudflareAi: cfg.cloudflare.workersAiConfigured,
      leonardo: cfg.leonardo.configured,
      pexels: cfg.pexels.configured,
      json2video: cfg.json2video.configured,
    },
    rotationSeed: params.projectId,
  });
}

type AgentRunPatch = {
  status?: 'running' | 'completed' | 'failed' | 'recovered';
  providerUsed?: string;
  modelUsed?: string;
  latencyMs?: number;
  inputSummary?: string;
  outputSummary?: string;
  structuredOutputJson?: unknown;
};

interface StageHandlerResult {
  providerName?: string;
  modelName?: string;
  outputMetaJson: Record<string, unknown>;
  summary: string;
}

interface StageContext {
  projectId: number;
  userUid: string;
  input: ProductionRunInput;
  project: typeof projects.$inferSelect;
  plan: ScenePlanAllocation;
  stage: PipelineStageName;
  stageIndex: number;
  jobId: number;
  attempt: number;
  checkpoint: StageCheckpoint;
  stageOutputs: Partial<Record<PipelineStageName, unknown>>;
  totalScenes: number;
  attemptStartedAt: number;
  setProvider: (provider: string, model: string) => void;
  addCost: (costUsd: number) => void;
  getAttemptElapsedMs: () => number;
  saveProgress: (progress?: number) => Promise<void>;
  markScene: (
    sceneNumber: number,
    patch: Partial<SceneCheckpoint>,
    progressOverride?: number
  ) => Promise<void>;
  completeAgentRun: (agentNumber: number, patch: AgentRunPatch) => Promise<void>;
}

function makeLease(workerId: string, attempt: number, startedAtMs: number): LeaseInfo {
  return {
    workerId,
    attempt,
    startedAt: new Date(startedAtMs).toISOString(),
    expiresAt: new Date(Date.now() + PIPELINE_LEASE_MS).toISOString(),
  };
}

export function createNonOverlappingLeaseHeartbeat(task: () => Promise<void>): () => Promise<void> {
  let inFlight = false;
  return async () => {
    if (inFlight) return;
    inFlight = true;
    try {
      await task();
    } finally {
      inFlight = false;
    }
  };
}

export function createStageLeaseGuard(stage: PipelineStageName): {
  markLost: () => void;
  assertOwned: () => void;
} {
  let leaseLost = false;
  return {
    markLost: () => {
      leaseLost = true;
    },
    assertOwned: () => {
      if (leaseLost) {
        throw new PipelineBusyError(
          `Stage "${stage}" lost its worker lease; stopping stale work.`
        );
      }
    },
  };
}

export async function renewStageLease(params: {
  jobId: number;
  workerId: string;
  attempt: number;
  attemptStartedAt: number;
  checkpoint: StageCheckpoint;
}): Promise<boolean> {
  const lease = makeLease(
    params.workerId,
    params.attempt,
    params.attemptStartedAt
  );
  params.checkpoint.lease = lease;
  const [renewed] = await db
    .update(generationJobs)
    // Heartbeats and progress checkpoints may run concurrently. Patch only the
    // lease key so a renewal cannot overwrite progress, cost, or scene state.
    .set({
      checkpointJson: sql`jsonb_set(
        coalesce(${generationJobs.checkpointJson}, '{}'::jsonb),
        '{lease}',
        ${JSON.stringify(lease)}::jsonb,
        true
      )`,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(generationJobs.id, params.jobId),
        eq(generationJobs.status, 'running'),
        matchesStageAttempt(params.attempt)
      )
    )
    .returning({ id: generationJobs.id });
  return Boolean(renewed);
}

async function upsertAgentRun(params: {
  projectId: number;
  agentNumber: number;
  agentName: string;
  responsibility: string;
  patch: AgentRunPatch;
}): Promise<void> {
  const [existing] = await db
    .select({ id: agentRuns.id })
    .from(agentRuns)
    .where(
      and(eq(agentRuns.projectId, params.projectId), eq(agentRuns.agentNumber, params.agentNumber))
    )
    .orderBy(desc(agentRuns.id))
    .limit(1);

  const values = {
    projectId: params.projectId,
    agentNumber: params.agentNumber,
    agentName: params.agentName,
    responsibility: params.responsibility,
    status: params.patch.status || 'running',
    providerUsed: params.patch.providerUsed || 'storyframe_runner',
    modelUsed: params.patch.modelUsed || 'pipeline-stage',
    latencyMs: Math.max(0, Math.round(params.patch.latencyMs || 0)),
    inputSummary: params.patch.inputSummary || 'Pipeline stage queued.',
    outputSummary: params.patch.outputSummary || 'Stage in progress.',
    structuredOutputJson: params.patch.structuredOutputJson ?? null,
  };

  if (existing) {
    await db.update(agentRuns).set(values).where(eq(agentRuns.id, existing.id));
  } else {
    await db.insert(agentRuns).values(values);
  }
}

async function startStageAgents(ctx: StageContext): Promise<void> {
  const specs = PIPELINE_AGENT_SPECS[ctx.stage] || [];
  for (const spec of specs) {
    await upsertAgentRun({
      projectId: ctx.projectId,
      agentNumber: spec.agentNumber,
      agentName: spec.agentName,
      responsibility: spec.responsibility,
      patch: {
        status: 'running',
        latencyMs: 0,
        inputSummary: `Stage ${ctx.stageIndex + 1}/${PIPELINE_STAGE_COUNT} · attempt ${ctx.attempt}`,
        outputSummary: 'Stage running.',
        structuredOutputJson: { stage: ctx.stage, jobId: ctx.jobId, attempt: ctx.attempt },
      },
    });
  }
}

async function failStageAgents(ctx: StageContext, elapsedMs: number, message: string): Promise<void> {
  const specs = PIPELINE_AGENT_SPECS[ctx.stage] || [];
  for (const spec of specs) {
    await upsertAgentRun({
      projectId: ctx.projectId,
      agentNumber: spec.agentNumber,
      agentName: spec.agentName,
      responsibility: spec.responsibility,
      patch: {
        status: 'failed',
        providerUsed: ctx.checkpoint.providerName ? String(ctx.checkpoint.providerName) : 'storyframe_runner',
        modelUsed: ctx.checkpoint.modelName ? String(ctx.checkpoint.modelName) : 'pipeline-stage',
        latencyMs: elapsedMs,
        inputSummary: `Stage ${ctx.stage} (attempt ${ctx.attempt})`,
        outputSummary: `Stage failed: ${message}`.slice(0, 900),
        structuredOutputJson: {
          stage: ctx.stage,
          jobId: ctx.jobId,
          attempt: ctx.attempt,
          error: message,
        },
      },
    });
  }
}

async function recordProviderUsage(params: {
  userUid: string;
  stage: PipelineStageName;
  providerName: string;
  modelName: string;
  unitsConsumed: number;
  costUsd: number;
  latencyMs: number;
  success: boolean;
  errorMessage?: string | null;
}): Promise<void> {
  try {
    await db.insert(providerUsage).values({
      userUid: params.userUid,
      providerName: params.providerName || 'storyframe_runner',
      taskType: `pipeline_${params.stage}`,
      modelName: params.modelName || 'pipeline-stage',
      unitsConsumed: Math.max(1, params.unitsConsumed),
      costUsd: roundUsd(params.costUsd),
      latencyMs: Math.max(0, Math.round(params.latencyMs)),
      success: params.success,
      errorMessage: params.errorMessage ? params.errorMessage.slice(0, 240) : null,
    });
  } catch (error) {
    console.error('Failed to write pipeline provider usage row:', error);
  }
}

async function upsertSceneAsset(params: {
  userUid: string;
  projectId: number;
  sceneId: number;
  title: string;
  assetType: 'image' | 'video' | 'audio';
  storageProvider: string;
  objectKey: string;
  mediaUrl: string;
  mimeType: string;
  aspectRatio: string;
  durationSec?: number | null;
  sizeBytes: number;
  promptUsed: string;
  providerName: string;
}): Promise<void> {
  const [existing] = await db
    .select({ id: assets.id })
    .from(assets)
    .where(
      and(
        eq(assets.projectId, params.projectId),
        eq(assets.sceneId, params.sceneId),
        eq(assets.assetType, params.assetType)
      )
    )
    .limit(1);

  const values = {
    userUid: params.userUid,
    projectId: params.projectId,
    sceneId: params.sceneId,
    title: params.title,
    assetType: params.assetType,
    storageProvider: params.storageProvider,
    objectKey: params.objectKey,
    mediaUrl: params.mediaUrl,
    mimeType: params.mimeType,
    aspectRatio: params.aspectRatio,
    durationSec: params.durationSec ?? null,
    sizeBytes: params.sizeBytes,
    promptUsed: params.promptUsed,
    providerName: params.providerName,
  };

  if (existing) {
    await db.update(assets).set(values).where(eq(assets.id, existing.id));
  } else {
    await db.insert(assets).values(values);
  }
}

async function getStageOutput<T>(
  ctx: StageContext,
  stage: PipelineStageName
): Promise<T> {
  const output = ctx.stageOutputs[stage];
  if (!output) {
    throw new Error(`Required output from stage "${stage}" is missing.`);
  }
  return output as T;
}

interface Stage1Output {
  payload: GeneratedStoryboardPayload;
  viralPlan: ViralPlan;
  orchestration: { providerUsed: string; modelUsed: string; latencyMs: number };
  viralPlanMeta: { providerUsed: string; modelUsed: string; latencyMs: number };
}

interface Stage5Output {
  smartMixPlan: SmartMixedVideoPlan;
  imagesGenerated: number;
  fallbackCount: number;
}

interface Stage12Output {
  viralMetadata: ViralMetadata;
  subtitlesSrt: string;
}

interface SceneDraft {
  idx: number;
  sceneNumber: number;
  chapterTitle: string;
  title: string;
  narrationText: string;
  visualDescription: string;
  imagePrompt: string;
  videoPrompt: string;
  cameraMovement: string;
  lightingNotes: string;
  transitionType: string;
  durationSec: number;
  textOverlay: string;
  audioCue: string;
  defaultImageUrl: string;
  qaScore: number;
  qaNotes: string;
}

function buildSceneDrafts(params: {
  input: ProductionRunInput;
  plan: ScenePlanAllocation;
  stage1: Stage1Output;
}): SceneDraft[] {
  const { input, plan } = params;
  const payload = params.stage1.payload;
  const viralPlan = params.stage1.viralPlan;
  const isStoryFrameShowcase =
    input.title.toLowerCase().includes('storyframe') && plan.sceneCount === 10;
  const maxDbScenes = plannedSceneCount(plan);
  const templateCount = Math.max(1, payload.scenes.length);
  const beatCount = Math.max(1, viralPlan.beats.length);

  const globalStyle =
    payload.global_style ||
    buildGlobalStyleBible({
      prompt: input.prompt,
      title: input.title,
      visualStyle: input.visualStyle,
      aspectRatio: input.aspectRatio,
    });
  const storyBible: StoryBible =
    payload.story_bible ||
    extractCanonicalStoryBible({
      prompt: input.prompt,
      title: input.title,
      visualStyle: input.visualStyle,
      globalStyle,
    });

  return Array.from({ length: maxDbScenes }, (_, idx) => {
    const planSlot = plan.scenes[idx];
    const templateScene = payload.scenes[idx % templateCount];
    const viralBeat = viralPlan.beats[idx % beatCount];
    const showcaseSpec = isStoryFrameShowcase ? STORYFRAME_60S_SCENES[idx] : null;
    const durationSec = showcaseSpec ? showcaseSpec.durationSec : planSlot.durationSec;
    const rawNarration = showcaseSpec
      ? showcaseSpec.narrationText
      : idx < payload.scenes.length
      ? templateScene.narrationText
      : `${viralBeat.open_question} ${viralBeat.purpose}`;
    const narrationText = showcaseSpec
      ? rawNarration
      : repairOrRegenerateSceneNarration({
          rawNarration,
          sceneNumber: idx + 1,
          totalScenes: maxDbScenes,
          topicTitle: input.title,
        }).narration;
    const roleBadge = viralBeat.role.toUpperCase();
    const toolLabel = viralBeat.rehook_tool
      ? ` [${viralBeat.rehook_tool}]`
      : viralBeat.hook_type
      ? ` [${viralBeat.hook_type}]`
      : '';
    const title = showcaseSpec
      ? showcaseSpec.title
      : idx < payload.scenes.length
      ? `${templateScene.title} · ${roleBadge}${toolLabel}`
      : `Beat ${String(idx + 1).padStart(2, '0')} (${roleBadge}${toolLabel}) — ${planSlot.chapterTitle}`;

    const mustMatchLighting =
      templateScene.must_match_lighting ||
      (globalStyle.is_dark_night_mood ? 'warm practical night lighting' : globalStyle.time_of_day);
    const lockedImagePrompt = showcaseSpec
      ? showcaseSpec.imagePrompt
      : injectGlobalStyleIntoVisualPrompt(
          templateScene.visual_prompt || templateScene.imagePrompt || templateScene.visualDescription,
          globalStyle,
          mustMatchLighting,
          storyBible
        );
    const lockedVideoPrompt = showcaseSpec
      ? showcaseSpec.videoPrompt
      : injectGlobalStyleIntoVisualPrompt(
          templateScene.videoPrompt || lockedImagePrompt || viralBeat.motion,
          globalStyle,
          mustMatchLighting,
          storyBible
        );

    return {
      idx,
      sceneNumber: idx + 1,
      chapterTitle: showcaseSpec ? showcaseSpec.chapterTitle : planSlot.chapterTitle,
      title,
      narrationText,
      visualDescription: showcaseSpec
        ? showcaseSpec.visualDescription
        : templateScene.visualDescription || viralBeat.visual,
      imagePrompt: lockedImagePrompt,
      videoPrompt: lockedVideoPrompt,
      cameraMovement: showcaseSpec ? showcaseSpec.cameraMovement : templateScene.cameraMovement,
      lightingNotes: showcaseSpec
        ? showcaseSpec.lightingNotes
        : mustMatchLighting,
      transitionType: showcaseSpec
        ? showcaseSpec.transitionType
        : templateScene.transitionType || viralBeat.transition_out || 'Cross Dissolve',
      durationSec,
      textOverlay: showcaseSpec
        ? showcaseSpec.textOverlay
        : viralBeat.on_screen_text ||
          (idx === 0
            ? input.title.split(/\s+/).slice(0, 4).join(' ').toUpperCase()
            : `BEAT ${String(idx + 1).padStart(2, '0')}`),
      audioCue: showcaseSpec ? '' : templateScene.audio_cue || '',
      defaultImageUrl: showcaseSpec
        ? showcaseSpec.imageUrl
        : getStudioReferenceImage(idx, input.aspectRatio),
      qaScore: showcaseSpec
        ? showcaseSpec.qaScore
        : Math.round(
            (viralPlan.critic.scores.relevance + viralPlan.critic.scores.hook_strength) * 4.9
          ),
      qaNotes: showcaseSpec
        ? `Agent 9 QA verified 100% frame continuity, 4-word overlay ("${showcaseSpec.textOverlay}"), and word-level caption sync.`
        : `Viral Critic Relevance ${viralPlan.critic.scores.relevance}/10 · Open Question: "${viralBeat.open_question}"`,
    };
  });
}

async function handleCreativeBrief(ctx: StageContext): Promise<StageHandlerResult> {
  const sceneCountToGenerate = Math.min(ctx.plan.sceneCount, MAX_SCENES);
  const [orchestration, viralPlanResult] = await Promise.all([
    runBatchedOrchestration({
      title: ctx.input.title,
      prompt: ctx.input.prompt,
      formatType: ctx.input.formatType,
      targetDurationSec: ctx.plan.validatedDurationSec,
      aspectRatio: ctx.input.aspectRatio,
      visualStyle: ctx.input.visualStyle,
      targetPlatform: ctx.input.targetPlatform,
      sceneCountToGenerate,
      skipLiveApis: ctx.input.generateLiveAssets === false,
    }),
    generateViralProductionPlan({
      title: ctx.input.title,
      prompt: ctx.input.prompt,
      formatType: ctx.input.formatType,
      targetDurationSec: ctx.plan.validatedDurationSec,
      aspectRatio: ctx.input.aspectRatio,
      visualStyle: ctx.input.visualStyle,
      targetPlatform: ctx.input.targetPlatform,
      skipLiveApis: ctx.input.generateLiveAssets === false,
    }),
  ]);

  const payload = orchestration.payload;
  const viralPlan = viralPlanResult.viralPlan;
  ctx.setProvider(orchestration.providerUsed, orchestration.modelUsed);
  ctx.setProvider(viralPlanResult.providerUsed, viralPlanResult.modelUsed);
  ctx.addCost(costForProvider(orchestration.providerUsed) + costForProvider(viralPlanResult.providerUsed));

  const existingBrief = asRecord(ctx.project.creativeBriefJson);
  const globalStyle: GlobalStyleBible =
    payload.global_style ||
    buildGlobalStyleBible({
      prompt: ctx.input.prompt,
      title: ctx.input.title,
      visualStyle: ctx.input.visualStyle,
      aspectRatio: ctx.input.aspectRatio,
    });
  const storyBible: StoryBible =
    payload.story_bible ||
    extractCanonicalStoryBible({
      prompt: ctx.input.prompt,
      title: ctx.input.title,
      visualStyle: ctx.input.visualStyle,
      globalStyle,
    });
  await db
    .update(projects)
    .set({
      creativeBriefJson: {
        ...existingBrief,
        ...payload.creativeBrief,
        globalStyle,
        storyBible,
        viralPlan,
      },
      updatedAt: new Date(),
    })
    .where(eq(projects.id, ctx.projectId));

  const output: Stage1Output = {
    payload,
    viralPlan,
    orchestration: {
      providerUsed: orchestration.providerUsed,
      modelUsed: orchestration.modelUsed,
      latencyMs: orchestration.latencyMs,
    },
    viralPlanMeta: {
      providerUsed: viralPlanResult.providerUsed,
      modelUsed: viralPlanResult.modelUsed,
      latencyMs: viralPlanResult.latencyMs,
    },
  };

  await ctx.completeAgentRun(1, {
    status: 'completed',
    providerUsed: `${orchestration.providerUsed} + ${viralPlanResult.providerUsed}`,
    modelUsed: `${orchestration.modelUsed} + ${viralPlanResult.modelUsed}`,
    latencyMs: ctx.getAttemptElapsedMs(),
    inputSummary: `Intent Lock: "${viralPlan.intent_lock.subject}" | Angle: ${viralPlan.amplifier.angle}`,
    outputSummary: `${viralPlan.amplifier.core_truth} (Critic Relevance: ${viralPlan.critic.scores.relevance}/10, Hook: ${viralPlan.critic.scores.hook_strength}/10)`,
    structuredOutputJson: { ...payload.creativeBrief, viralPlan },
  });

  return {
    providerName: `${orchestration.providerUsed} + ${viralPlanResult.providerUsed}`,
    modelName: `${orchestration.modelUsed} + ${viralPlanResult.modelUsed}`,
    outputMetaJson: output as unknown as Record<string, unknown>,
    summary: 'Creative brief, script core, storyboard core, and viral beat map generated.',
  };
}

async function handleScript(ctx: StageContext): Promise<StageHandlerResult> {
  const stage1 = await getStageOutput<Stage1Output>(ctx, 'creative_brief');
  const script = stage1.payload.script;
  ctx.setProvider(stage1.orchestration.providerUsed, stage1.orchestration.modelUsed);

  const chaptersJson = ctx.plan.scenes.reduce((acc: Record<string, number>, scene) => {
    acc[scene.chapterTitle] = (acc[scene.chapterTitle] || 0) + scene.durationSec;
    return acc;
  }, {});
  const values = {
    projectId: ctx.projectId,
    hookText: script.hookText,
    fullNarration: script.fullNarration,
    callToAction: script.callToAction,
    estimatedDurationSec: ctx.plan.validatedDurationSec,
    chaptersJson,
    alternativeHooksJson: script.alternativeHooks,
  };
  const [existing] = await db
    .select({ id: scripts.id })
    .from(scripts)
    .where(eq(scripts.projectId, ctx.projectId))
    .limit(1);
  if (existing) {
    await db.update(scripts).set(values).where(eq(scripts.id, existing.id));
  } else {
    await db.insert(scripts).values(values);
  }

  await ctx.completeAgentRun(2, {
    status: 'completed',
    providerUsed: stage1.orchestration.providerUsed,
    modelUsed: stage1.orchestration.modelUsed,
    latencyMs: ctx.getAttemptElapsedMs(),
    inputSummary: `Target duration: ${ctx.plan.validatedDurationSec}s across ${ctx.plan.chaptersCount} chapter(s)`,
    outputSummary: `Hook: "${script.hookText}"`,
    structuredOutputJson: script,
  });

  return {
    outputMetaJson: { script },
    summary: `Script persisted with hook and ${script.alternativeHooks.length} alternative hooks.`,
  };
}

async function handleStoryboard(ctx: StageContext): Promise<StageHandlerResult> {
  const stage1 = await getStageOutput<Stage1Output>(ctx, 'creative_brief');
  const storyboard = stage1.payload.storyboard;
  ctx.setProvider(stage1.orchestration.providerUsed, stage1.orchestration.modelUsed);

  const [existing] = await db
    .select()
    .from(storyboards)
    .where(eq(storyboards.projectId, ctx.projectId))
    .orderBy(desc(storyboards.id))
    .limit(1);

  let storyboardId: number;
  if (existing) {
    await db
      .update(storyboards)
      .set({
        styleGuide: storyboard.styleGuide,
        characterBibleJson: storyboard.characterBible,
        continuityRules: storyboard.continuityRules,
        totalScenes: ctx.plan.sceneCount,
      })
      .where(eq(storyboards.id, existing.id));
    storyboardId = existing.id;
  } else {
    const [saved] = await db
      .insert(storyboards)
      .values({
        projectId: ctx.projectId,
        styleGuide: storyboard.styleGuide,
        characterBibleJson: storyboard.characterBible,
        continuityRules: storyboard.continuityRules,
        totalScenes: ctx.plan.sceneCount,
      })
      .returning();
    storyboardId = saved.id;
  }

  await ctx.completeAgentRun(3, {
    status: 'completed',
    providerUsed: stage1.orchestration.providerUsed,
    modelUsed: stage1.orchestration.modelUsed,
    latencyMs: ctx.getAttemptElapsedMs(),
    inputSummary: `${ctx.plan.sceneCount} scenes averaging ${ctx.plan.averageSceneDurationSec}s each`,
    outputSummary: storyboard.styleGuide,
    structuredOutputJson: storyboard,
  });

  return {
    outputMetaJson: { storyboardId, styleGuide: storyboard.styleGuide, totalScenes: ctx.plan.sceneCount },
    summary: 'Storyboard style guide, character bible, and continuity rules persisted.',
  };
}

async function handleScenePlan(ctx: StageContext): Promise<StageHandlerResult> {
  const stage1 = await getStageOutput<Stage1Output>(ctx, 'creative_brief');
  const drafts = buildSceneDrafts({ input: ctx.input, plan: ctx.plan, stage1 });
  const existingBrief = asRecord(ctx.project.creativeBriefJson);
  await db
    .update(projects)
    .set({
      creativeBriefJson: {
        ...existingBrief,
        sceneAudioCues: drafts.map(({ sceneNumber, audioCue }) => ({
          sceneNumber,
          audioCue,
        })),
      },
      updatedAt: new Date(),
    })
    .where(eq(projects.id, ctx.projectId));
  const existingScenes = await loadProjectScenes(ctx.projectId);
  const existingByNumber = new Map(existingScenes.map((scene) => [scene.sceneNumber, scene]));
  const [storyboardRow] = await db
    .select({ id: storyboards.id })
    .from(storyboards)
    .where(eq(storyboards.projectId, ctx.projectId))
    .orderBy(desc(storyboards.id))
    .limit(1);

  ctx.setProvider(stage1.orchestration.providerUsed, stage1.orchestration.modelUsed);

  for (const draft of drafts) {
    const existing = existingByNumber.get(draft.sceneNumber);
    const shared = {
      projectId: ctx.projectId,
      storyboardId: storyboardRow?.id ?? null,
      sceneNumber: draft.sceneNumber,
      chapterTitle: draft.chapterTitle,
      title: draft.title,
      narrationText: draft.narrationText,
      visualDescription: draft.visualDescription,
      imagePrompt: draft.imagePrompt,
      videoPrompt: draft.videoPrompt,
      cameraMovement: draft.cameraMovement,
      lightingNotes: draft.lightingNotes,
      transitionType: draft.transitionType,
      durationSec: draft.durationSec,
      trimStartSec: existing?.trimStartSec ?? 0,
      trimEndSec: draft.durationSec,
      textOverlay: draft.textOverlay,
      captionCuesJson: buildCaptionCues(draft.narrationText, draft.durationSec),
      qaScore: draft.qaScore,
      qaNotes: draft.qaNotes,
      updatedAt: new Date(),
    };

    let saved: typeof scenes.$inferSelect;
    if (existing) {
      const [updated] = await db
        .update(scenes)
        .set({
          ...shared,
          imageUrl: existing.imageUrl || draft.defaultImageUrl,
        })
        .where(eq(scenes.id, existing.id))
        .returning();
      saved = updated;
    } else {
      const [inserted] = await db
        .insert(scenes)
        .values({
          ...shared,
          imageUrl: draft.defaultImageUrl,
          videoClipUrl: null,
          audioClipUrl: null,
          voiceName: ctx.input.voiceName || 'Rachel',
          status: 'queued',
          retryCount: 0,
          providerUsed: stage1.orchestration.providerUsed,
        })
        .returning();
      saved = inserted;
    }

    await ctx.markScene(draft.sceneNumber, {
      status: 'planned',
      title: saved.title,
      imageUrl: saved.imageUrl,
      latencyMs: 0,
      costUsd: 0,
      completedAt: new Date().toISOString(),
    });
  }

  await ctx.completeAgentRun(4, {
    status: 'completed',
    providerUsed: stage1.orchestration.providerUsed,
    modelUsed: stage1.orchestration.modelUsed,
    latencyMs: ctx.getAttemptElapsedMs(),
    inputSummary: `Style: ${ctx.input.visualStyle} | Continuity: ${stage1.payload.storyboard.continuityRules.slice(0, 60)}`,
    outputSummary: `Engineered ${drafts.length} scene visual and camera motion plans.`,
    structuredOutputJson: { sceneCount: drafts.length },
  });

  return {
    outputMetaJson: {
      sceneCount: drafts.length,
      sceneNumbers: drafts.map((draft) => draft.sceneNumber),
    },
    summary: `${drafts.length} scene blueprints saved with prompts, overlays, and captions.`,
  };
}

async function handleAssetGeneration(ctx: StageContext): Promise<StageHandlerResult> {
  const briefForPlan = asRecord(ctx.project.creativeBriefJson);
  const savedSmartMix = briefForPlan.smartMixPlan as SmartMixedVideoPlan | undefined;
  const savedStoryBible = briefForPlan.storyBible as StoryBible | undefined;
  const smartMixPlan = await resolveSmartMixPlan({
    input: ctx.input,
    projectId: ctx.projectId,
    mediaStrategy: savedStoryBible?.media_strategy,
    savedPlan: savedSmartMix || null,
  });
  const scenesList = await loadProjectScenes(ctx.projectId);
  const pendingScenes = scenesList.filter(
    (scene) => ctx.checkpoint.scenes[String(scene.sceneNumber)]?.status !== 'completed'
  );
  const live = ctx.input.generateLiveAssets !== false;
  let imagesGenerated = 0;
  let fallbackCount = 0;

  const batchSize = 2;
  for (let offset = 0; offset < pendingScenes.length; offset += batchSize) {
    const batch = pendingScenes.slice(offset, offset + batchSize);
    const usedImageUrls = new Set<string>();
    for (const scene of scenesList) {
      if (scene.imageUrl && !scene.imageUrl.startsWith('data:') && scene.imageUrl.length < 600) {
        usedImageUrls.add(scene.imageUrl);
      }
    }
    for (const scene of pendingScenes.slice(0, offset)) {
      const savedImage = ctx.checkpoint.scenes[String(scene.sceneNumber)]?.imageUrl;
      if (typeof savedImage === 'string' && savedImage.length < 600) usedImageUrls.add(savedImage);
    }
    const excludeSnapshot = Array.from(usedImageUrls);

    const results = await Promise.all(
      batch.map(async (scene) => {
        const slot = smartMixPlan.slots[scene.sceneNumber - 1];
        try {
          if (!live) {
            const finalImageUrl = getStudioReferenceImage(scene.sceneNumber - 1, ctx.input.aspectRatio);
            return {
              ok: true as const,
              scene,
              imageUrl: finalImageUrl,
              imageObjectKey: `vault/scenes/scene_${String(scene.sceneNumber).padStart(2, '0')}_fallback.jpg`,
              imageStorageProvider: 'local_vault',
              imageMimeType: 'image/jpeg',
              imageSizeBytes: 0,
              providerUsed: 'studio_vault_fallback',
              modelUsed: 'studio-reference-vault',
              latencyMs: 0,
              costUsd: 0,
              isFallback: true,
              styledPrompt: scene.imagePrompt,
            };
          }

          const briefRecord = asRecord(ctx.project.creativeBriefJson);
          const globalStyle =
            (briefRecord.globalStyle as GlobalStyleBible | undefined) ||
            buildGlobalStyleBible({
              prompt: ctx.input.prompt,
              title: ctx.input.title,
              visualStyle: ctx.input.visualStyle,
              aspectRatio: ctx.input.aspectRatio,
            });
          const storyBible =
            (briefRecord.storyBible as StoryBible | undefined) ||
            extractCanonicalStoryBible({
              prompt: ctx.input.prompt,
              title: ctx.input.title,
              visualStyle: ctx.input.visualStyle,
              globalStyle,
            });
          const styledPrompt = ctx.input.customAiStyle
            ? buildSingleShotVisualPrompt({
                rawDescription: scene.imagePrompt || `${ctx.input.visualStyle} ${ctx.input.title}`,
                artStyle: ctx.input.customAiStyle,
                storyBible,
                globalStyle,
                maxWords: 85,
              })
            : scene.imagePrompt ||
              buildSingleShotVisualPrompt({
                rawDescription: ctx.input.title,
                storyBible,
                globalStyle,
                maxWords: 85,
              });
          const requiresAiMetaphor = detectVisualMetaphorRequirement(
            styledPrompt,
            scene.narrationText
          );
          const forceAiScene = Boolean(
            requiresAiMetaphor ||
              storyBible.media_strategy === 'ai_only' ||
              storyBible.is_stylized_fiction
          );
          const stockQuery = extractCleanStockQuery(
            scene.visualDescription || scene.title || ctx.input.title,
            globalStyle
          );
          const seed =
            ((ctx.projectId * 9973 + scene.sceneNumber * 7919 + Date.now()) % 2147483000) + 1;
          const imgRes = await generateSceneImageAsset({
            prompt: styledPrompt,
            stockQuery,
            globalStyle,
            storyBible,
            mediaStrategy: storyBible.media_strategy,
            preferredImageProvider: smartMixPlan.lockedImageEngine,
            aspectRatio: ctx.input.aspectRatio,
            fallbackIndex: scene.sceneNumber - 1,
            preferFastStock: forceAiScene
              ? false
              : slot
              ? slot.preferFastStock
              : false,
            forceAiGeneration: forceAiScene,
            seed,
            excludeUrls: excludeSnapshot,
          });
          const imageCost = costForProvider(imgRes.providerUsed);

          let finalImageUrl = imgRes.imageUrl;
          let finalObjectKey = `projects/${ctx.projectId}/scenes/scene_${String(scene.sceneNumber).padStart(2, '0')}_keyframe.jpg`;
          let finalStorageProvider: string = imgRes.isFallback ? 'local_vault' : 'cloudflare_r2';
          let finalMimeType = 'image/jpeg';
          let finalSizeBytes = 0;

          if (!imgRes.isFallback) {
            try {
              const persisted = await persistSceneImageToR2({
                imageUrl: imgRes.imageUrl,
                objectKeyPrefix: `projects/${ctx.projectId}/scenes/scene_${String(scene.sceneNumber).padStart(2, '0')}_${Date.now()}`,
              });
              finalImageUrl = persisted.mediaUrl;
              finalObjectKey = persisted.objectKey;
              finalStorageProvider = persisted.storageProvider;
              finalMimeType = persisted.mimeType;
              finalSizeBytes = persisted.sizeBytes;
            } catch (persistError) {
              return {
                ok: false as const,
                scene,
                providerUsed: imgRes.providerUsed,
                modelUsed: imgRes.modelUsed,
                latencyMs: imgRes.latencyMs,
                costUsd: imageCost,
                error:
                  persistError instanceof Error
                    ? persistError.message
                    : 'Failed to persist generated image.',
              };
            }
          }

          return {
            ok: true as const,
            scene,
            imageUrl: finalImageUrl,
            imageObjectKey: finalObjectKey,
            imageStorageProvider: finalStorageProvider,
            imageMimeType: finalMimeType,
            imageSizeBytes: finalSizeBytes,
            providerUsed: imgRes.providerUsed,
            modelUsed: imgRes.modelUsed,
            latencyMs: imgRes.latencyMs,
            costUsd: imageCost,
            isFallback: Boolean(imgRes.isFallback),
            styledPrompt,
          };
        } catch (error) {
          return {
            ok: false as const,
            scene,
            providerUsed: 'unknown',
            modelUsed: 'unknown',
            latencyMs: 0,
            costUsd: 0,
            error: error instanceof Error ? error.message : 'Image generation failed.',
          };
        }
      })
    );

    const errors: string[] = [];
    for (const result of results) {
      ctx.setProvider(result.providerUsed, result.modelUsed);
      ctx.addCost(result.costUsd);
      if (!result.ok) {
        await ctx.markScene(result.scene.sceneNumber, {
          status: 'failed',
          providerUsed: result.providerUsed,
          modelUsed: result.modelUsed,
          latencyMs: result.latencyMs,
          costUsd: result.costUsd,
          error: result.error,
        });
        errors.push(`Scene #${result.scene.sceneNumber}: ${result.error}`);
        continue;
      }

      await db
        .update(scenes)
        .set({
          imageUrl: result.imageUrl,
          status: 'generating',
          providerUsed: result.providerUsed,
          updatedAt: new Date(),
        })
        .where(eq(scenes.id, result.scene.id));

      await upsertSceneAsset({
        userUid: ctx.userUid,
        projectId: ctx.projectId,
        sceneId: result.scene.id,
        title: `${ctx.input.title} — Keyframe ${String(result.scene.sceneNumber).padStart(2, '0')}`,
        assetType: 'image',
        storageProvider: result.imageStorageProvider,
        objectKey: result.imageObjectKey,
        mediaUrl: result.imageUrl,
        mimeType: result.imageMimeType,
        aspectRatio: ctx.input.aspectRatio,
        sizeBytes: result.imageSizeBytes,
        promptUsed: result.styledPrompt,
        providerName: result.providerUsed,
      });

      if (result.isFallback) fallbackCount += 1;
      else imagesGenerated += 1;

      await ctx.markScene(result.scene.sceneNumber, {
        status: 'completed',
        imageUrl: result.imageUrl,
        imageObjectKey: result.imageObjectKey,
        imageStorageProvider: result.imageStorageProvider,
        imageMimeType: result.imageMimeType,
        imageSizeBytes: result.imageSizeBytes,
        providerUsed: result.providerUsed,
        modelUsed: result.modelUsed,
        latencyMs: result.latencyMs,
        costUsd: result.costUsd,
        completedAt: new Date().toISOString(),
        error: null,
      });
    }

    if (errors.length > 0) {
      throw new Error(`Image generation failed for ${errors.join('; ')}`);
    }
  }

  const output: Stage5Output = {
    smartMixPlan,
    imagesGenerated,
    fallbackCount,
  };
  const providerSummary = summarizeSceneField(ctx.checkpoint, 'providerUsed');
  const modelSummary = summarizeSceneField(ctx.checkpoint, 'modelUsed');

  await ctx.completeAgentRun(5, {
    status: 'completed',
    providerUsed: providerSummary || 'studio_vault_fallback',
    modelUsed: modelSummary || 'studio-reference-vault',
    latencyMs: ctx.getAttemptElapsedMs(),
    inputSummary: `${scenesList.length} scene prompts in ${ctx.input.aspectRatio}`,
    outputSummary: `Synthesized ${imagesGenerated} custom keyframes and ${fallbackCount} fallback keyframes.`,
    structuredOutputJson: {
      keyframeCount: scenesList.length,
      imagesGenerated,
      fallbackCount,
      providers: providerSummary,
    },
  });

  return {
    providerName: providerSummary || 'studio_vault_fallback',
    modelName: modelSummary || 'studio-reference-vault',
    outputMetaJson: output as unknown as Record<string, unknown>,
    summary: 'Smart mixed scene plan and keyframe checkpoints saved.',
  };
}

async function handleVoiceoverGeneration(ctx: StageContext): Promise<StageHandlerResult> {
  const scenesList = await loadProjectScenes(ctx.projectId);
  const pendingScenes = scenesList.filter((scene) => {
    if (ctx.checkpoint.scenes[String(scene.sceneNumber)]?.status === 'completed') return false;
    return !scene.audioClipUrl;
  });
  const live = ctx.input.generateLiveAssets !== false;
  const batchSize = 2;

  // Reconcile scenes that already have audio in the database from an earlier interrupted attempt.
  for (const scene of scenesList) {
    const cp = ctx.checkpoint.scenes[String(scene.sceneNumber)];
    if ((!cp || cp.status !== 'completed') && scene.audioClipUrl) {
      await ctx.markScene(scene.sceneNumber, {
        status: 'completed',
        audioStored: true,
        providerUsed: cp?.providerUsed || 'recovered_audio_asset',
        modelUsed: cp?.modelUsed || 'recovered_audio_asset',
        latencyMs: 0,
        costUsd: 0,
        completedAt: new Date().toISOString(),
        error: null,
      });
    }
  }

  for (let offset = 0; offset < pendingScenes.length; offset += batchSize) {
    const batch = pendingScenes.slice(offset, offset + batchSize);
    const results = await Promise.all(
      batch.map(async (scene) => {
        try {
          if (!live) {
            await db
              .update(scenes)
              .set({ audioClipUrl: null, updatedAt: new Date() })
              .where(eq(scenes.id, scene.id));
            return {
              ok: true as const,
              scene,
              audioDataUrl: null as string | null,
              providerUsed: 'storyframe_dsp_fallback',
              modelUsed: 'live-assets-disabled',
              latencyMs: 0,
              costUsd: 0,
              isSyntheticFallback: true,
            };
          }

          const voiceRes = await generateVoiceoverNarration({
            text: scene.narrationText,
            voiceName: ctx.input.voiceName || 'Rachel',
            durationSec: scene.durationSec,
          });
          const voiceCost = costForProvider(voiceRes.providerUsed);
          await db
            .update(scenes)
            .set({
              audioClipUrl: voiceRes.audioDataUrl,
              status: 'generating',
              updatedAt: new Date(),
            })
            .where(eq(scenes.id, scene.id));

          await upsertSceneAsset({
            userUid: ctx.userUid,
            projectId: ctx.projectId,
            sceneId: scene.id,
            title: `${ctx.input.title} — Scene ${String(scene.sceneNumber).padStart(2, '0')} Voiceover (${ctx.input.voiceName || 'Rachel'})`,
            assetType: 'audio',
            storageProvider: 'cloudflare_r2',
            objectKey: `projects/${ctx.projectId}/audio/scene_${String(scene.sceneNumber).padStart(2, '0')}_narration.mp3`,
            mediaUrl: voiceRes.audioDataUrl,
            mimeType: voiceRes.audioDataUrl.startsWith('data:audio/mpeg') ? 'audio/mpeg' : 'audio/wav',
            aspectRatio: ctx.input.aspectRatio,
            durationSec: scene.durationSec,
            sizeBytes: 192000,
            promptUsed: scene.narrationText,
            providerName: voiceRes.providerUsed,
          });

          return {
            ok: true as const,
            scene,
            audioDataUrl: voiceRes.audioDataUrl,
            providerUsed: voiceRes.providerUsed,
            modelUsed: voiceRes.modelUsed,
            latencyMs: voiceRes.latencyMs,
            costUsd: voiceCost,
            isSyntheticFallback: Boolean(voiceRes.isSyntheticFallback),
          };
        } catch (error) {
          return {
            ok: false as const,
            scene,
            providerUsed: 'unknown',
            modelUsed: 'unknown',
            latencyMs: 0,
            costUsd: 0,
            error: error instanceof Error ? error.message : 'Voiceover generation failed.',
          };
        }
      })
    );

    const errors: string[] = [];
    for (const result of results) {
      ctx.setProvider(result.providerUsed, result.modelUsed);
      ctx.addCost(result.costUsd);
      if (!result.ok) {
        await ctx.markScene(result.scene.sceneNumber, {
          status: 'failed',
          providerUsed: result.providerUsed,
          modelUsed: result.modelUsed,
          latencyMs: result.latencyMs,
          costUsd: result.costUsd,
          error: result.error,
        });
        errors.push(`Scene #${result.scene.sceneNumber}: ${result.error}`);
        continue;
      }

      await ctx.markScene(result.scene.sceneNumber, {
        status: 'completed',
        audioStored: Boolean(result.audioDataUrl),
        providerUsed: result.providerUsed,
        modelUsed: result.modelUsed,
        latencyMs: result.latencyMs,
        costUsd: result.costUsd,
        completedAt: new Date().toISOString(),
        error: null,
      });
    }

    if (errors.length > 0) {
      throw new Error(`Voiceover generation failed for ${errors.join('; ')}`);
    }
  }

  const providerSummary = summarizeSceneField(ctx.checkpoint, 'providerUsed');
  const modelSummary = summarizeSceneField(ctx.checkpoint, 'modelUsed');
  const liveClipCount = Object.values(ctx.checkpoint.scenes).filter(
    (scene) => scene.audioStored
  ).length;

  await ctx.completeAgentRun(7, {
    status: 'completed',
    providerUsed: providerSummary || 'storyframe_dsp_fallback',
    modelUsed: modelSummary || 'live-assets-disabled',
    latencyMs: ctx.getAttemptElapsedMs(),
    inputSummary: `Voice: ${ctx.input.voiceName || 'Rachel'} | ${scenesList.length} scenes (${ctx.plan.validatedDurationSec}s)`,
    outputSummary: `Generated voiceover checkpoints across ${scenesList.length} scenes (${liveClipCount} stored audio tracks).`,
    structuredOutputJson: { voice: ctx.input.voiceName || 'Rachel', liveClipCount },
  });

  return {
    providerName: providerSummary || 'storyframe_dsp_fallback',
    modelName: modelSummary || 'live-assets-disabled',
    outputMetaJson: { voiceName: ctx.input.voiceName || 'Rachel', sceneCount: scenesList.length, liveClipCount },
    summary: 'Voiceover tracks saved per scene.',
  };
}

async function handleClipGeneration(ctx: StageContext): Promise<StageHandlerResult> {
  const stage5 = await getStageOutput<Stage5Output>(ctx, 'asset_generation');
  const smartMixPlan = stage5.smartMixPlan;
  const scenesList = await loadProjectScenes(ctx.projectId);
  const pendingScenes = scenesList.filter((scene) => {
    if (ctx.checkpoint.scenes[String(scene.sceneNumber)]?.status === 'completed') return false;
    return !scene.videoClipUrl;
  });
  const live = ctx.input.generateLiveAssets !== false;
  const batchSize = 2;

  for (const scene of scenesList) {
    const cp = ctx.checkpoint.scenes[String(scene.sceneNumber)];
    if ((!cp || cp.status !== 'completed') && scene.videoClipUrl) {
      await ctx.markScene(scene.sceneNumber, {
        status: 'completed',
        videoClipUrl: scene.videoClipUrl,
        providerUsed: cp?.providerUsed || 'recovered_video_asset',
        modelUsed: cp?.modelUsed || 'recovered_video_asset',
        latencyMs: 0,
        costUsd: 0,
        completedAt: new Date().toISOString(),
        error: null,
      });
    }
  }

  for (let offset = 0; offset < pendingScenes.length; offset += batchSize) {
    const batch = pendingScenes.slice(offset, offset + batchSize);
    const results = await Promise.all(
      batch.map(async (scene) => {
        const slot = smartMixPlan.slots[scene.sceneNumber - 1];
        try {
          if (!live) {
            await db
              .update(scenes)
              .set({ videoClipUrl: null, updatedAt: new Date() })
              .where(eq(scenes.id, scene.id));
            return {
              ok: true as const,
              scene,
              videoUrl: null as string | null,
              providerUsed: 'ffmpeg_motion_compiler',
              modelUsed: 'h264-zoompan-motion',
              latencyMs: 0,
              costUsd: 0,
            };
          }

          const briefRecord = asRecord(ctx.project.creativeBriefJson);
          const globalStyle =
            (briefRecord.globalStyle as GlobalStyleBible | undefined) ||
            buildGlobalStyleBible({
              prompt: ctx.input.prompt,
              title: ctx.input.title,
              visualStyle: ctx.input.visualStyle,
              aspectRatio: ctx.input.aspectRatio,
            });
          const storyBible =
            (briefRecord.storyBible as StoryBible | undefined) ||
            extractCanonicalStoryBible({
              prompt: ctx.input.prompt,
              title: ctx.input.title,
              visualStyle: ctx.input.visualStyle,
              globalStyle,
            });
          const styledPrompt = ctx.input.customAiStyle
            ? buildSingleShotVisualPrompt({
                rawDescription: scene.imagePrompt || `${ctx.input.visualStyle} ${ctx.input.title}`,
                artStyle: ctx.input.customAiStyle,
                storyBible,
                globalStyle,
                maxWords: 85,
              })
            : scene.imagePrompt ||
              buildSingleShotVisualPrompt({
                rawDescription: ctx.input.title,
                storyBible,
                globalStyle,
                maxWords: 85,
              });
          const requiresAiMetaphor = detectVisualMetaphorRequirement(
            styledPrompt,
            scene.narrationText
          );
          const forceAiScene = Boolean(
            requiresAiMetaphor ||
              storyBible.media_strategy === 'ai_only' ||
              storyBible.is_stylized_fiction
          );
          const stockQuery = extractCleanStockQuery(
            scene.visualDescription || scene.title || ctx.input.title,
            globalStyle
          );
          const sceneMotionMode = ctx.input.sceneMotionMode || 'hybrid_hero';
          const isHeroMotionSlot = isHybridHeroSceneIndex(
            scene.sceneNumber - 1,
            scenesList.length
          );
          const wantsLiveVideoForScene =
            !forceAiScene && slot?.videoChoice === 'pexels_video'
              ? true
              : sceneMotionMode === 'ken_burns_2x'
              ? false
              : sceneMotionMode === 'full_ai_video'
              ? true
              : isHeroMotionSlot;
          const vidRes = await generateSceneVideoClip({
            prompt: scene.videoPrompt || styledPrompt,
            stockQuery,
            globalStyle,
            storyBible,
            aspectRatio: ctx.input.aspectRatio,
            durationSec: scene.durationSec,
            sceneIndex: scene.sceneNumber - 1,
            enableVideoGen: wantsLiveVideoForScene && (slot ? slot.enableVideoGen : false),
            maxVideoGenPolls: 4,
            enableEverypixelVideo:
              wantsLiveVideoForScene && (slot ? slot.enableEverypixel : scene.sceneNumber <= 2),
            maxEverypixelPolls: 3,
            enableLeonardoMotion:
              wantsLiveVideoForScene &&
              (slot ? slot.enableLeonardoMotion : sceneMotionMode === 'full_ai_video'),
            preferredVideoProvider: !wantsLiveVideoForScene
              ? 'ffmpeg_motion'
              : forceAiScene && sceneMotionMode !== 'full_ai_video' && !isHeroMotionSlot
              ? 'ffmpeg_motion'
              : slot
              ? slot.videoChoice
              : undefined,
            forceAiGeneration: forceAiScene,
            aiStyle: ctx.input.customAiStyle,
            visualPacing: ctx.input.visualPacing || 'MEDIUM',
            convertImagesToVideos: ctx.input.convertImagesToVideos !== false,
          });
          const clipCost = costForProvider(vidRes.providerUsed);
          const clipObjectKey = `projects/${ctx.projectId}/clips/scene_${String(scene.sceneNumber).padStart(2, '0')}_clip.mp4`;
          const storedClip = vidRes.videoUrl
            ? await downloadAndStoreExternalVideoToR2({
                sourceUrl: vidRes.videoUrl,
                objectKey: clipObjectKey,
              })
            : null;
          const durableVideoUrl = storedClip?.signedUrl ?? null;

          await db
            .update(scenes)
            .set({
              videoClipUrl: durableVideoUrl,
              status: 'generating',
              updatedAt: new Date(),
            })
            .where(eq(scenes.id, scene.id));

          if (storedClip) {
            await upsertSceneAsset({
              userUid: ctx.userUid,
              projectId: ctx.projectId,
              sceneId: scene.id,
              title: `${ctx.input.title} — HD Motion Clip ${String(scene.sceneNumber).padStart(2, '0')}`,
              assetType: 'video',
              storageProvider: storedClip.storageProvider,
              objectKey: storedClip.objectKey,
              mediaUrl: storedClip.signedUrl,
              mimeType: 'video/mp4',
              aspectRatio: ctx.input.aspectRatio,
              durationSec: scene.durationSec,
              sizeBytes: storedClip.sizeBytes,
              promptUsed: scene.videoPrompt,
              providerName: vidRes.providerUsed,
            });
          }

          return {
            ok: true as const,
            scene,
            videoUrl: durableVideoUrl,
            providerUsed: vidRes.providerUsed,
            modelUsed: vidRes.modelUsed,
            latencyMs: vidRes.latencyMs,
            costUsd: clipCost,
          };
        } catch (error) {
          return {
            ok: false as const,
            scene,
            providerUsed: 'unknown',
            modelUsed: 'unknown',
            latencyMs: 0,
            costUsd: 0,
            error: error instanceof Error ? error.message : 'Video clip generation failed.',
          };
        }
      })
    );

    const errors: string[] = [];
    for (const result of results) {
      ctx.setProvider(result.providerUsed, result.modelUsed);
      ctx.addCost(result.costUsd);
      if (!result.ok) {
        await ctx.markScene(result.scene.sceneNumber, {
          status: 'failed',
          providerUsed: result.providerUsed,
          modelUsed: result.modelUsed,
          latencyMs: result.latencyMs,
          costUsd: result.costUsd,
          error: result.error,
        });
        errors.push(`Scene #${result.scene.sceneNumber}: ${result.error}`);
        continue;
      }

      await ctx.markScene(result.scene.sceneNumber, {
        status: 'completed',
        videoClipUrl: result.videoUrl,
        providerUsed: result.providerUsed,
        modelUsed: result.modelUsed,
        latencyMs: result.latencyMs,
        costUsd: result.costUsd,
        completedAt: new Date().toISOString(),
        error: null,
      });
    }

    if (errors.length > 0) {
      throw new Error(`Video clip generation failed for ${errors.join('; ')}`);
    }
  }

  const liveVideoClipCount = Object.values(ctx.checkpoint.scenes).filter((scene) =>
    Boolean(scene.videoClipUrl)
  ).length;
  const providerSummary = summarizeSceneField(ctx.checkpoint, 'providerUsed');
  const modelSummary = summarizeSceneField(ctx.checkpoint, 'modelUsed');

  await ctx.completeAgentRun(6, {
    status: 'completed',
    providerUsed: providerSummary || 'ffmpeg_motion_compiler',
    modelUsed: modelSummary || 'h264-zoompan-motion',
    latencyMs: ctx.getAttemptElapsedMs(),
    inputSummary: `Smart mix (${smartMixPlan.routingMode}, $${smartMixPlan.budgetCapUsd.toFixed(2)} cap) for ${scenesList.length} scenes`,
    outputSummary: `Executed rotation (${smartMixPlan.rotationSummary}): ${liveVideoClipCount}/${scenesList.length} live moving clips.`,
    structuredOutputJson: {
      clipCount: scenesList.length,
      liveMp4Clips: liveVideoClipCount,
      smartMixPlan: {
        routingMode: smartMixPlan.routingMode,
        budgetCapUsd: smartMixPlan.budgetCapUsd,
        totalEstimatedProjectCostUsd: smartMixPlan.totalEstimatedProjectCostUsd,
        providerCounts: smartMixPlan.providerCounts,
        budgetStretchActivated: smartMixPlan.budgetStretchActivated,
      },
    },
  });

  return {
    providerName: providerSummary || 'ffmpeg_motion_compiler',
    modelName: modelSummary || 'h264-zoompan-motion',
    outputMetaJson: {
      liveMp4Clips: liveVideoClipCount,
      totalScenes: scenesList.length,
      routingMode: smartMixPlan.routingMode,
    },
    summary: `Motion clips and B-roll checkpoints saved (${liveVideoClipCount}/${scenesList.length} live MP4 clips).`,
  };
}

async function handleTimelineAssembly(ctx: StageContext): Promise<StageHandlerResult> {
  const scenesList = await loadProjectScenes(ctx.projectId);
  ctx.setProvider('storyframe_timeline_engine', 'timeline-assembly-v1');

  const entries: Array<Record<string, unknown>> = [];
  let cursorSec = 0;
  for (const scene of scenesList) {
    if (!scene.imageUrl) {
      throw new Error(`Scene #${scene.sceneNumber} has no visual asset for timeline assembly.`);
    }
    const durationSec = Math.max(1, scene.durationSec);
    const startSec = cursorSec;
    const endSec = cursorSec + durationSec;
    cursorSec = endSec;

    await db
      .update(scenes)
      .set({ status: 'completed', updatedAt: new Date() })
      .where(eq(scenes.id, scene.id));

    entries.push({
      sceneId: scene.id,
      sceneNumber: scene.sceneNumber,
      startSec,
      endSec,
      durationSec,
      title: scene.title,
      transitionType: scene.transitionType,
      textOverlay: scene.textOverlay,
      imageUrl: scene.imageUrl,
      videoClipUrl: scene.videoClipUrl,
      audioClipUrl: scene.audioClipUrl ? '(stored in scenes)' : null,
    });

    await ctx.markScene(scene.sceneNumber, {
      status: 'completed',
      timelineStartSec: startSec,
      timelineEndSec: endSec,
      providerUsed: 'storyframe_timeline_engine',
      modelUsed: 'timeline-assembly-v1',
      latencyMs: 0,
      costUsd: 0,
      completedAt: new Date().toISOString(),
      error: null,
    });
  }

  const timelineStateJson = {
    version: 1,
    aspectRatio: ctx.input.aspectRatio,
    totalDurationSec: cursorSec,
    sceneCount: scenesList.length,
    assembledAt: new Date().toISOString(),
    entries,
  };
  await db
    .update(projects)
    .set({ timelineStateJson, updatedAt: new Date() })
    .where(eq(projects.id, ctx.projectId));

  await ctx.completeAgentRun(8, {
    status: 'completed',
    providerUsed: 'storyframe_timeline_engine',
    modelUsed: 'timeline-assembly-v1',
    latencyMs: ctx.getAttemptElapsedMs(),
    inputSummary: `${scenesList.length} scenes with transitions, overlays, and captions`,
    outputSummary: `Assembled ${cursorSec}s timeline across ${scenesList.length} scenes.`,
    structuredOutputJson: { sceneCount: scenesList.length, totalDurationSec: cursorSec },
  });

  return {
    outputMetaJson: { sceneCount: scenesList.length, totalDurationSec: cursorSec },
    summary: `Timeline assembled for ${scenesList.length} scenes (${cursorSec}s).`,
  };
}

async function handleCaptionsAudio(ctx: StageContext): Promise<StageHandlerResult> {
  const scenesList = await loadProjectScenes(ctx.projectId);
  ctx.setProvider('storyframe_caption_engine', 'caption-sync-v1');
  let totalCues = 0;

  for (const scene of scenesList) {
    const cues = buildCaptionCues(scene.narrationText, scene.durationSec);
    totalCues += cues.length;
    await db
      .update(scenes)
      .set({ captionCuesJson: cues, updatedAt: new Date() })
      .where(eq(scenes.id, scene.id));

    await ctx.markScene(scene.sceneNumber, {
      status: 'completed',
      cueCount: cues.length,
      providerUsed: 'storyframe_caption_engine',
      modelUsed: 'caption-sync-v1',
      latencyMs: 0,
      costUsd: 0,
      completedAt: new Date().toISOString(),
      error: null,
    });
  }

  return {
    providerName: 'storyframe_caption_engine',
    modelName: 'caption-sync-v1',
    outputMetaJson: { sceneCount: scenesList.length, totalCues },
    summary: `Synced ${totalCues} caption cues across ${scenesList.length} scenes.`,
  };
}

async function handleQualityAssurance(ctx: StageContext): Promise<StageHandlerResult> {
  const scenesList = await loadProjectScenes(ctx.projectId);
  ctx.setProvider('storyframe_qa_engine', 'qa-rules-v1');
  const report = evaluateQualityGate({
    scenes: scenesList,
    liveAssets: ctx.input.generateLiveAssets !== false,
    checkSceneStatus: false,
  });
  const resultByScene = new Map(report.scenes.map((item) => [item.sceneNumber, item]));

  for (const scene of scenesList) {
    const sceneResult = resultByScene.get(scene.sceneNumber);
    const score = sceneResult?.score ?? 0;
    const notes = sceneResult?.notes || 'Quality check failed.';
    const passed = sceneResult?.passed ?? false;
    await db
      .update(scenes)
      .set({
        qaScore: score,
        qaNotes: notes,
        status: passed ? 'completed' : 'failed',
        updatedAt: new Date(),
      })
      .where(eq(scenes.id, scene.id));

    await ctx.markScene(scene.sceneNumber, {
      status: passed ? 'completed' : 'failed',
      qaScore: score,
      qaNotes: notes,
      providerUsed: 'storyframe_qa_engine',
      modelUsed: 'qa-rules-v1',
      latencyMs: 0,
      costUsd: 0,
      completedAt: new Date().toISOString(),
      error: passed ? null : sceneResult?.issues[0]?.message || 'Quality check failed.',
    });
  }

  const issueMessages = report.issues.map((issue) => issue.message);
  await ctx.completeAgentRun(9, {
    status: report.passed ? 'completed' : 'failed',
    providerUsed: 'storyframe_qa_engine',
    modelUsed: 'qa-rules-v1',
    latencyMs: ctx.getAttemptElapsedMs(),
    inputSummary: `Auditing ${scenesList.length} scenes against visual, audio, caption, and duration checks`,
    outputSummary: report.passed
      ? `QA Score ${report.score}/100. All checks passed.`
      : `QA Score ${report.score}/100. Blocked: ${issueMessages.slice(0, 3).join(' ')}`,
    structuredOutputJson: { qualityGate: report },
  });

  if (!report.passed) {
    throw new Error(qualityGateErrorMessage(report));
  }

  return {
    providerName: 'storyframe_qa_engine',
    modelName: 'qa-rules-v1',
    outputMetaJson: {
      qaScore: report.score,
      issuesFound: issueMessages.length,
      issues: issueMessages,
      qualityGate: report,
    },
    summary: `QA checked ${scenesList.length} scenes (score ${report.score}/100). Quality gate passed.`,
  };
}

async function handleFinalRendering(ctx: StageContext): Promise<StageHandlerResult> {
  await assertProjectQualityGate(ctx.projectId);
  ctx.setProvider('render_queue', 'render-job-scheduler-v1');
  const [existing] = await db
    .select()
    .from(renderJobs)
    .where(and(eq(renderJobs.projectId, ctx.projectId), eq(renderJobs.userUid, ctx.userUid)))
    .orderBy(desc(renderJobs.id))
    .limit(1);

  let renderJob = existing;
  if (!renderJob) {
    const [inserted] = await db
      .insert(renderJobs)
      .values({
        userUid: ctx.userUid,
        projectId: ctx.projectId,
        renderProvider: 'ffmpeg_h264_master_compiler',
        resolution: ctx.input.qualityTier === 'high_quality' ? '1080p' : '720p',
        aspectRatio: ctx.input.aspectRatio,
        format: 'mp4',
        status: 'ready_to_render',
        progress: 0,
        outputUrl: null,
        r2ObjectKey: null,
        durationSec: ctx.plan.validatedDurationSec,
      })
      .returning();
    renderJob = inserted;
  }

  await ctx.completeAgentRun(11, {
    status: 'completed',
    providerUsed: 'render_queue',
    modelUsed: 'render-job-scheduler-v1',
    latencyMs: ctx.getAttemptElapsedMs(),
    inputSummary: `Project #${ctx.projectId} checkpoint verification`,
    outputSummary: `All prior stage checkpoints verified. Render job #RND-${renderJob.id} ready (${renderJob.status}).`,
    structuredOutputJson: {
      renderJobId: renderJob.id,
      renderStatus: renderJob.status,
      resolution: renderJob.resolution,
    },
  });

  return {
    providerName: 'render_queue',
    modelName: 'render-job-scheduler-v1',
    outputMetaJson: {
      renderJobId: renderJob.id,
      renderStatus: renderJob.status,
      resolution: renderJob.resolution,
    },
    summary: `Render job #RND-${renderJob.id} queued with status ${renderJob.status}.`,
  };
}

async function handleExport(ctx: StageContext): Promise<StageHandlerResult> {
  await assertProjectQualityGate(ctx.projectId);
  const stage1 = await getStageOutput<Stage1Output>(ctx, 'creative_brief');
  const stage5 = await getStageOutput<Stage5Output>(ctx, 'asset_generation');
  const viralPlan = stage1.viralPlan;
  const viralMetadata = buildDeterministicViralMetadata({ plan: viralPlan });
  const subtitlesSrt = viralMetadata.subtitles?.cues ? cuesToSrt(viralMetadata.subtitles.cues) : '';

  ctx.setProvider('storyframe_metadata_engine', 'viral-metadata-v1');

  const [existingPublishJob] = await db
    .select()
    .from(publishingJobs)
    .where(eq(publishingJobs.projectId, ctx.projectId))
    .orderBy(desc(publishingJobs.id))
    .limit(1);

  const publishJobDetails = {
    userUid: ctx.userUid,
    projectId: ctx.projectId,
    platform: ctx.input.targetPlatform,
    title: viralMetadata.titles.primary,
    description:
      viralMetadata.platforms[0]?.description ||
      `${stage1.payload.script.hookText}\n\n${stage1.payload.script.callToAction}`,
    tagsJson: {
      ab_test_title: viralMetadata.titles.ab_test_title,
      thumbnail_text: viralMetadata.titles.thumbnail_text,
      title_pattern_used: viralMetadata.titles.candidates[0]?.pattern || 'result_first',
      ai_label_applied: true,
      check_scores: viralMetadata.check.scores,
      tags: viralMetadata.platforms[0]?.tags || ['StoryFrameAI'],
      subtitles_srt_preview: subtitlesSrt.slice(0, 500),
    },
    privacyStatus: 'private',
  };

  let publishJob = existingPublishJob;
  if (!publishJob) {
    const [inserted] = await db
      .insert(publishingJobs)
      .values({
        ...publishJobDetails,
        status: 'ready_for_export',
      })
      .returning();
    publishJob = inserted;
  } else if (publishJob.status === 'failed') {
    const [reset] = await db
      .update(publishingJobs)
      .set({
        ...publishJobDetails,
        status: 'ready_for_export',
        scheduledAt: null,
        publishedUrl: null,
        idempotencyKey: null,
        errorMessage: null,
      })
      .where(and(eq(publishingJobs.id, publishJob.id), eq(publishingJobs.status, 'failed')))
      .returning();
    if (!reset) {
      throw new Error(`Could not reset failed publishing job #${publishJob.id}.`);
    }
    publishJob = reset;
  }

  const [existingVersion] = await db
    .select({ id: projectVersions.id })
    .from(projectVersions)
    .where(
      and(eq(projectVersions.projectId, ctx.projectId), eq(projectVersions.versionNumber, 1))
    )
    .limit(1);
  if (!existingVersion) {
    try {
      await createProjectVersionSnapshot({
        projectId: ctx.projectId,
        userUid: ctx.userUid,
        label: 'Initial 12-Agent Production Master',
      });
    } catch (versionError) {
      console.error(
        `Failed to capture full project snapshot during export for project ${ctx.projectId}:`,
        versionError
      );
    }
  }

  const scenesList = await loadProjectScenes(ctx.projectId);
  const leadSceneImageUrl =
    scenesList[0]?.imageUrl || getStudioReferenceImage(0, ctx.input.aspectRatio);
  const existingBrief = asRecord(ctx.project.creativeBriefJson);
  await db
    .update(projects)
    .set({
      creativeBriefJson: {
        ...existingBrief,
        viralPlan,
        viralMetadata,
        smartVideoMix: {
          routingMode: stage5.smartMixPlan.routingMode,
          budgetCapUsd: stage5.smartMixPlan.budgetCapUsd,
          totalEstimatedProjectCostUsd: stage5.smartMixPlan.totalEstimatedProjectCostUsd,
          withinBudgetCap: stage5.smartMixPlan.withinBudgetCap,
          budgetStretchActivated: stage5.smartMixPlan.budgetStretchActivated,
          providerCounts: stage5.smartMixPlan.providerCounts,
          rotationSummary: stage5.smartMixPlan.rotationSummary,
        },
      },
      thumbnailUrl: leadSceneImageUrl,
      updatedAt: new Date(),
    })
    .where(eq(projects.id, ctx.projectId));

  await ctx.completeAgentRun(10, {
    status: 'completed',
    providerUsed: stage1.orchestration.providerUsed,
    modelUsed: stage1.orchestration.modelUsed,
    latencyMs: ctx.getAttemptElapsedMs(),
    inputSummary: `Target platform: ${ctx.input.targetPlatform}`,
    outputSummary: `Generated ${stage1.payload.script.alternativeHooks.length} alternative retention hooks and SEO metadata.`,
    structuredOutputJson: { alternativeHooks: stage1.payload.script.alternativeHooks },
  });

  await ctx.completeAgentRun(12, {
    status: 'completed',
    providerUsed: 'storyframe_metadata_engine',
    modelUsed: 'viral-metadata-v1',
    latencyMs: ctx.getAttemptElapsedMs(),
    inputSummary: `Format: ${ctx.input.aspectRatio} MP4/WebM across 6 platforms (${ctx.input.targetPlatform} primary)`,
    outputSummary: `Generated 8 title patterns, A/B title, thumbnail text, and SRT cues (publish job #${publishJob.id}).`,
    structuredOutputJson: {
      publishJobId: publishJob.id,
      targetPlatform: ctx.input.targetPlatform,
      viralMetadata,
    },
  });

  const output: Stage12Output = { viralMetadata, subtitlesSrt };
  return {
    providerName: 'storyframe_metadata_engine',
    modelName: 'viral-metadata-v1',
    outputMetaJson: output as unknown as Record<string, unknown>,
    summary: `Export records ready (publish job #${publishJob.id}, ${viralMetadata.titles.candidates.length} title candidates).`,
  };
}

const STAGE_HANDLERS: Record<
  PipelineStageName,
  (ctx: StageContext) => Promise<StageHandlerResult>
> = {
  creative_brief: handleCreativeBrief,
  script: handleScript,
  storyboard: handleStoryboard,
  scene_plan: handleScenePlan,
  asset_generation: handleAssetGeneration,
  voiceover_generation: handleVoiceoverGeneration,
  clip_generation: handleClipGeneration,
  timeline_assembly: handleTimelineAssembly,
  captions_audio: handleCaptionsAudio,
  quality_assurance: handleQualityAssurance,
  final_rendering: handleFinalRendering,
  export: handleExport,
};

async function updateProjectProgress(params: {
  projectId: number;
  stage: PipelineStageName;
  stageProgress: number;
  actualCostUsd: number;
  status?: string;
  completed?: boolean;
}): Promise<void> {
  const progress = params.completed
    ? 100
    : computeProjectProgress(params.stage, params.stageProgress);
  const status = params.completed
    ? 'completed'
    : params.status || projectStatusForStage(params.stage, params.stageProgress >= 100);
  await db
    .update(projects)
    .set({
      progress,
      status,
      actualCostUsd: roundUsd(params.actualCostUsd),
      updatedAt: new Date(),
    })
    .where(and(eq(projects.id, params.projectId), ne(projects.status, 'cancelled')));
}

export async function refundPipelineBillingOnce(
  projectId: number,
  userUid: string,
  stage: PipelineStageName,
  message: string
): Promise<void> {
  try {
    await db.transaction(async (tx) => {
      const [fresh] = await tx
        .select({ creativeBriefJson: projects.creativeBriefJson })
        .from(projects)
        .where(eq(projects.id, projectId))
        .for('update');
      if (!fresh) return;

      const brief = asRecord(fresh.creativeBriefJson);
      const billing = asRecord(brief.pipelineBilling);
      const creditsToRefund = Math.max(0, Math.round(Number(billing.creditsDeducted || 0)));
      if (creditsToRefund === 0 || billing.refunded === true) {
        return;
      }

      const operationType = (
        typeof billing.operationType === 'string' ? billing.operationType : 'create_project'
      ) as CreditOperationType;
      const [updatedProfile] = await tx
        .update(profiles)
        .set({
          creditsRemaining: sql`${profiles.creditsRemaining} + ${creditsToRefund}`,
          updatedAt: new Date(),
        })
        .where(eq(profiles.uid, userUid))
        .returning({ creditsRemaining: profiles.creditsRemaining });
      if (!updatedProfile) return;

      await tx.insert(creditTransactions).values({
        userUid,
        operationType: `refund_${operationType}`,
        creditsDelta: creditsToRefund,
        balanceAfter: updatedProfile.creditsRemaining,
        projectId,
        metadataJson: {
          reason: `Pipeline failed at stage "${stage}": ${message}`.slice(0, 240),
        },
      });
      await tx
        .update(projects)
        .set({
          creativeBriefJson: {
            ...brief,
            pipelineBilling: {
              ...billing,
              refunded: true,
              refundedAt: new Date().toISOString(),
              refundedCredits: creditsToRefund,
            },
          },
          updatedAt: new Date(),
        })
        .where(eq(projects.id, projectId));
    });
  } catch (error) {
    console.error(
      `Failed to refund credits for project ${projectId} after stage ${stage} failed:`,
      error
    );
  }
}

async function executeStageJob(
  project: typeof projects.$inferSelect,
  job: typeof generationJobs.$inferSelect,
  userUid: string
): Promise<void> {
  const stage = job.stage as PipelineStageName;
  if (!PIPELINE_STAGE_ORDER.includes(stage)) {
    throw new PipelineControlError(`Unknown pipeline stage "${job.stage}".`, 400);
  }
  const savedBrief = asRecord(project.creativeBriefJson);
  const savedInput = asRecord(savedBrief.pipelineInput);
  const input = resolveProductionRunInput(project, userUid);
  let activeProject = project;
  if (!savedInput.title) {
    const backfilledBrief = { ...savedBrief, pipelineInput: input };
    await db
      .update(projects)
      .set({ creativeBriefJson: backfilledBrief, updatedAt: new Date() })
      .where(eq(projects.id, project.id));
    activeProject = { ...project, creativeBriefJson: backfilledBrief };
  }
  const plan = calculateScenePlan({
    targetDurationSec: project.targetDurationSec,
    formatType: project.formatType as 'short_form' | 'long_form',
    qualityTier: project.qualityTier as ProductionRunInput['qualityTier'],
  });
  const totalScenes = Math.min(plan.sceneCount, MAX_SCENES);
  const stageIndex = PIPELINE_STAGE_ORDER.indexOf(stage);
  const sceneStage = SCENE_STAGES.has(stage);

  const jobsBefore = await loadProjectJobs(project.id);
  const stageOutputs: Partial<Record<PipelineStageName, unknown>> = {};
  for (const previousJob of jobsBefore) {
    if (previousJob.stage !== stage && previousJob.status === 'completed' && previousJob.outputMetaJson) {
      stageOutputs[previousJob.stage as PipelineStageName] = previousJob.outputMetaJson;
    }
  }
  const [otherCostRow] = await db
    .select({ total: sql<string>`coalesce(sum(${generationJobs.actualCostUsd}), 0)` })
    .from(generationJobs)
    .where(and(eq(generationJobs.projectId, project.id), ne(generationJobs.id, job.id)));
  const otherJobsCostUsd = Number(otherCostRow?.total || 0);

  const checkpoint = normalizeStageCheckpoint(job.checkpointJson, stage);
  const previousDurationMs = Math.max(0, Number(checkpoint.accumulatedDurationMs || job.durationMs || 0));
  const previousCostUsd = Math.max(0, Number(checkpoint.costUsd ?? job.actualCostUsd ?? 0));
  const attempt = checkpoint.attempt + 1;
  const attemptStartedAt = Date.now();
  const workerId = `${process.pid}-${randomUUID().slice(0, 8)}`;

  checkpoint.attempt = attempt;
  checkpoint.accumulatedDurationMs = previousDurationMs;
  checkpoint.costUsd = previousCostUsd;
  checkpoint.error = null;
  checkpoint.lease = makeLease(workerId, attempt, attemptStartedAt);
  const initialProgress = sceneStage
    ? computeSceneStageProgress(checkpoint, totalScenes)
    : 0;
  checkpoint.progress = initialProgress;

  const [claimed] = await db
    .update(generationJobs)
    .set({
      status: 'running',
      progress: Math.round(initialProgress),
      providerName: 'pending',
      modelName: 'pending',
      errorInfo: null,
      checkpointJson: checkpoint,
      updatedAt: new Date(),
    })
    .where(and(eq(generationJobs.id, job.id), eq(generationJobs.status, 'queued')))
    .returning();

  if (!claimed) {
    if ((await getJobStatus(job.id)) === 'cancelled') {
      throw new PipelineCancelledError(`Pipeline cancelled before stage "${stage}" started.`);
    }
    throw new PipelineBusyError(`Stage "${stage}" is already claimed by another worker.`);
  }

  await db
    .update(projects)
    .set({
      status: projectStatusForStage(stage, false),
      actualCostUsd: roundUsd(otherJobsCostUsd + checkpoint.costUsd),
      updatedAt: new Date(),
    })
    .where(and(eq(projects.id, project.id), ne(projects.status, 'cancelled')));

  const providerNames: string[] = [];
  const modelNames: string[] = [];
  let latestProviderName = 'storyframe_runner';
  let latestModelName = 'pipeline-stage';
  const completedAgents = new Set<number>();
  const leaseGuard = createStageLeaseGuard(stage);

  const saveProgress = async (progressOverride?: number): Promise<void> => {
    leaseGuard.assertOwned();
    const progress =
      progressOverride !== undefined
        ? clampProgress(progressOverride)
        : sceneStage
        ? computeSceneStageProgress(checkpoint, totalScenes)
        : clampProgress(checkpoint.progress);
    checkpoint.progress = progress;
    checkpoint.lease = makeLease(workerId, attempt, attemptStartedAt);
    checkpoint.providerName = latestProviderName;
    checkpoint.modelName = latestModelName;
    const durationMs = previousDurationMs + (Date.now() - attemptStartedAt);

    const [savedJob] = await db
      .update(generationJobs)
      .set({
        progress: Math.round(progress),
        checkpointJson: checkpoint,
        actualCostUsd: roundUsd(checkpoint.costUsd),
        durationMs,
        providerName: latestProviderName,
        modelName: latestModelName,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(generationJobs.id, job.id),
          eq(generationJobs.status, 'running'),
          matchesStageAttempt(attempt)
        )
      )
      .returning({ id: generationJobs.id });

    if (!savedJob) {
      const latestStatus = await getJobStatus(job.id);
      if (latestStatus === 'cancelled') {
        throw new PipelineCancelledError(`Pipeline cancelled during stage "${stage}".`);
      }
      if (latestStatus === 'running') {
        throw new PipelineBusyError(`Stage "${stage}" is now owned by another worker.`);
      }
      throw new PipelineControlError(
        `Stage "${stage}" stopped because its job status changed to "${latestStatus || 'unknown'}".`,
        409
      );
    }

    await updateProjectProgress({
      projectId: project.id,
      stage,
      stageProgress: progress,
      actualCostUsd: otherJobsCostUsd + checkpoint.costUsd,
    });
  };

  const ctx: StageContext = {
    projectId: project.id,
    userUid,
    input,
    project: activeProject,
    plan,
    stage,
    stageIndex,
    jobId: job.id,
    attempt,
    checkpoint,
    stageOutputs,
    totalScenes,
    attemptStartedAt,
    setProvider: (provider: string, model: string) => {
      latestProviderName = provider;
      latestModelName = model;
      if (provider && !providerNames.includes(provider)) providerNames.push(provider);
      if (model && !modelNames.includes(model)) modelNames.push(model);
      checkpoint.providerName = providerNames.join(' + ') || provider;
      checkpoint.modelName = modelNames.join(' + ') || model;
    },
    addCost: (costUsd: number) => {
      checkpoint.costUsd = roundUsd(checkpoint.costUsd + Math.max(0, costUsd || 0));
    },
    getAttemptElapsedMs: () => Math.max(0, Date.now() - attemptStartedAt),
    saveProgress,
    markScene: async (sceneNumber, patch, progressOverride) => {
      const key = String(sceneNumber);
      const existing = checkpoint.scenes[key] || { sceneNumber, status: 'planned' };
      checkpoint.scenes[key] = { ...existing, ...patch, sceneNumber };
      await saveProgress(progressOverride);
    },
    completeAgentRun: async (agentNumber, patch) => {
      const spec = (PIPELINE_AGENT_SPECS[stage] || []).find(
        (item) => item.agentNumber === agentNumber
      );
      if (!spec) return;
      const providerUsed = patch.providerUsed || providerNames.join(' + ') || latestProviderName;
      const modelUsed = patch.modelUsed || modelNames.join(' + ') || latestModelName;
      await upsertAgentRun({
        projectId: project.id,
        agentNumber: spec.agentNumber,
        agentName: spec.agentName,
        responsibility: spec.responsibility,
        patch: { ...patch, providerUsed, modelUsed },
      });
      completedAgents.add(agentNumber);
    },
  };

  let heartbeat: ReturnType<typeof setInterval> | undefined;
  let result: StageHandlerResult;
  try {
    await startStageAgents(ctx);
    const renewLease = async (): Promise<void> => {
      const renewed = await renewStageLease({
        jobId: job.id,
        workerId,
        attempt,
        attemptStartedAt,
        checkpoint,
      });
      if (!renewed) {
        leaseGuard.markLost();
        console.error(
          `Lost lease for project ${project.id} stage ${stage}; stopping stale work.`
        );
      }
    };
    const renewLeaseWithoutOverlap = createNonOverlappingLeaseHeartbeat(renewLease);
    heartbeat = setInterval(() => {
      void renewLeaseWithoutOverlap().catch((heartbeatError) => {
        console.error(
          `Failed to renew lease for project ${project.id} stage ${stage}:`,
          heartbeatError
        );
      });
    }, PIPELINE_LEASE_HEARTBEAT_MS);
    heartbeat.unref();
    result = await STAGE_HANDLERS[stage](ctx);
    leaseGuard.assertOwned();
  } catch (error) {
    if (error instanceof PipelineCancelledError) {
      const elapsedMs = previousDurationMs + (Date.now() - attemptStartedAt);
      await failStageAgents(ctx, elapsedMs, 'Cancelled by user before stage completion.').catch(
        () => undefined
      );
      await recordProviderUsage({
        userUid,
        stage,
        providerName: providerNames.join(' + ') || latestProviderName,
        modelName: modelNames.join(' + ') || latestModelName,
        unitsConsumed: Math.max(1, countCompletedSceneCheckpoints(checkpoint)),
        costUsd: roundUsd(checkpoint.costUsd - previousCostUsd),
        latencyMs: elapsedMs,
        success: false,
        errorMessage: 'Cancelled by user before stage completion.',
      });
      await recordObservabilityEvent({
        level: 'warn',
        category: 'pipeline.stage',
        message: `Stage "${stage}" cancelled by user.`,
        jobId: job.id,
        projectId: project.id,
        userUid,
        latencyMs: elapsedMs,
        success: false,
        errorCode: 'PIPELINE_CANCELLED',
        metadata: { stage, attempt },
      }).catch(() => undefined);
      throw error;
    }
    const elapsedMs = previousDurationMs + (Date.now() - attemptStartedAt);
    const message = error instanceof Error ? error.message : `Stage "${stage}" failed.`;
    checkpoint.lease = null;
    checkpoint.error = message.slice(0, 1000);
    checkpoint.accumulatedDurationMs = elapsedMs;

    const [failedJob] = await db
      .update(generationJobs)
      .set({
        status: 'failed',
        errorInfo: checkpoint.error,
        checkpointJson: checkpoint,
        durationMs: elapsedMs,
        actualCostUsd: roundUsd(checkpoint.costUsd),
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(generationJobs.id, job.id),
          eq(generationJobs.status, 'running'),
          matchesStageAttempt(attempt)
        )
      )
      .returning({ id: generationJobs.id });

    if (!failedJob) {
      const latestStatus = await getJobStatus(job.id);
      if (latestStatus === 'cancelled') {
        throw new PipelineCancelledError(`Pipeline cancelled during stage "${stage}".`);
      }
      if (latestStatus === 'running') {
        throw new PipelineBusyError(`Stage "${stage}" is now owned by another worker.`);
      }
      throw new PipelineBusyError(
        `Stage "${stage}" stopped because its job status changed to "${latestStatus || 'unknown'}".`
      );
    }

    await updateProjectProgress({
      projectId: project.id,
      stage,
      stageProgress: checkpoint.progress,
      actualCostUsd: otherJobsCostUsd + checkpoint.costUsd,
      status: 'failed',
    }).catch((progressError) => {
      console.error(
        `Failed to mark project ${project.id} failed after stage ${stage} failed:`,
        progressError
      );
    });
    await refundPipelineBillingOnce(project.id, userUid, stage, message);
    await failStageAgents(ctx, elapsedMs, message).catch((agentError) => {
      console.error(`Failed to mark agents failed for project ${project.id} stage ${stage}:`, agentError);
    });
    await recordProviderUsage({
      userUid,
      stage,
      providerName: providerNames.join(' + ') || latestProviderName,
      modelName: modelNames.join(' + ') || latestModelName,
      unitsConsumed: Math.max(1, countCompletedSceneCheckpoints(checkpoint)),
      costUsd: roundUsd(checkpoint.costUsd - previousCostUsd),
      latencyMs: elapsedMs,
      success: false,
      errorMessage: message,
    });
    await recordObservabilityEvent({
      level: 'error',
      category: 'pipeline.stage',
      message: `Stage "${stage}" failed: ${message}`,
      jobId: job.id,
      projectId: project.id,
      userUid,
      latencyMs: elapsedMs,
      success: false,
      errorCode: 'PIPELINE_STAGE_FAILED',
      metadata: {
        stage,
        attempt,
        providerName: providerNames.join(' + ') || latestProviderName,
        retryCount: job.retryCount,
      },
    }).catch(() => undefined);
    throw new PipelineStageExecutionError(stage, project.id, message, { cause: error });
  } finally {
    if (heartbeat) clearInterval(heartbeat);
  }

  // The handler completed. Persist completion state and agent output.
  const finalDurationMs = previousDurationMs + (Date.now() - attemptStartedAt);
  const providerName =
    result.providerName || providerNames.join(' + ') || latestProviderName || 'storyframe_runner';
  const modelName =
    result.modelName || modelNames.join(' + ') || latestModelName || 'pipeline-stage';
  checkpoint.lease = null;
  checkpoint.stageCompletedAt = new Date().toISOString();
  checkpoint.progress = 100;
  checkpoint.accumulatedDurationMs = finalDurationMs;
  checkpoint.error = null;
  checkpoint.costUsd = roundUsd(checkpoint.costUsd);

  const specs = PIPELINE_AGENT_SPECS[stage] || [];
  for (const spec of specs) {
    if (completedAgents.has(spec.agentNumber)) continue;
    await ctx.completeAgentRun(spec.agentNumber, {
      status: 'completed',
      providerUsed: providerName,
      modelUsed: modelName,
      latencyMs: finalDurationMs,
      inputSummary: `Stage ${stage} (${stageIndex + 1}/${PIPELINE_STAGE_COUNT})`,
      outputSummary: result.summary,
      structuredOutputJson: result.outputMetaJson,
    });
  }

  await recordProviderUsage({
    userUid,
    stage,
    providerName,
    modelName,
    unitsConsumed: Math.max(
      1,
      sceneStage ? Math.min(totalScenes, Object.keys(checkpoint.scenes).length) : 1
    ),
    costUsd: roundUsd(checkpoint.costUsd - previousCostUsd),
    latencyMs: finalDurationMs - previousDurationMs,
    success: true,
  });

  const [completedJob] = await db
    .update(generationJobs)
    .set({
      status: 'completed',
      progress: 100,
      providerName,
      modelName,
      actualCostUsd: checkpoint.costUsd,
      durationMs: finalDurationMs,
      checkpointJson: checkpoint,
      outputMetaJson: result.outputMetaJson,
      errorInfo: null,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(generationJobs.id, job.id),
        eq(generationJobs.status, 'running'),
        matchesStageAttempt(attempt)
      )
    )
    .returning({ id: generationJobs.id });

  if (!completedJob) {
    const latestStatus = await getJobStatus(job.id);
    if (latestStatus === 'cancelled') {
      throw new PipelineCancelledError(`Pipeline cancelled during stage "${stage}".`);
    }
    if (latestStatus === 'running') {
      throw new PipelineBusyError(`Stage "${stage}" is now owned by another worker.`);
    }
    throw new PipelineControlError(
      `Stage "${stage}" could not be marked completed because its job status changed to "${latestStatus || 'unknown'}".`,
      409
    );
  }

  const allJobsCompleted =
    jobsBefore.length >= PIPELINE_STAGE_COUNT &&
    jobsBefore.every((otherJob) => otherJob.id === job.id || otherJob.status === 'completed');
  await updateProjectProgress({
    projectId: project.id,
    stage,
    stageProgress: 100,
    actualCostUsd: otherJobsCostUsd + checkpoint.costUsd,
    completed: allJobsCompleted,
  });
  await recordObservabilityEvent({
    level: 'info',
    category: 'pipeline.stage',
    message: `Stage "${stage}" completed via ${providerName}.`,
    jobId: job.id,
    projectId: project.id,
    userUid,
    latencyMs: finalDurationMs,
    success: true,
    metadata: {
      stage,
      attempt,
      providerName,
      modelName,
      costUsd: checkpoint.costUsd,
      retryCount: job.retryCount,
      allJobsCompleted,
    },
  }).catch(() => undefined);
}

async function buildPipelineResult(
  projectId: number,
  userUid: string
): Promise<ProductionPipelineResult> {
  const project = await requireOwnedProject(projectId, userUid);
  const jobs = await loadProjectJobs(projectId);
  const stageOutputs: Partial<Record<PipelineStageName, unknown>> = {};
  for (const job of jobs) {
    if (job.status === 'completed' && job.outputMetaJson) {
      stageOutputs[job.stage as PipelineStageName] = job.outputMetaJson;
    }
  }
  const stage1 = stageOutputs.creative_brief as Stage1Output | undefined;
  const stage5 = stageOutputs.asset_generation as Stage5Output | undefined;
  const stage12 = stageOutputs.export as Stage12Output | undefined;
  const brief = asRecord(project.creativeBriefJson);
  const viralPlan = stage1?.viralPlan || (brief.viralPlan as ViralPlan | undefined);
  if (!viralPlan) {
    throw new PipelineControlError('Pipeline has not produced a viral plan yet.', 409);
  }
  const smartMixPlan =
    stage5?.smartMixPlan ||
    (brief.smartMixPlan as SmartMixedVideoPlan | undefined) ||
    (await resolveSmartMixPlan({ input: resolveProductionRunInput(project, userUid), projectId }));
  const viralMetadata =
    stage12?.viralMetadata || buildDeterministicViralMetadata({ plan: viralPlan });
  const globalStyle =
    (brief.globalStyle as GlobalStyleBible | undefined) ||
    buildGlobalStyleBible({
      prompt: resolveProductionRunInput(project, userUid).prompt,
      title: project.title,
      visualStyle: project.visualStyle,
      aspectRatio: project.aspectRatio,
    });
  const sceneAudioCues = Array.isArray(brief.sceneAudioCues)
    ? brief.sceneAudioCues.flatMap((cue) => {
        const record = asRecord(cue);
        const sceneNumber = Number(record.sceneNumber);
        if (!Number.isInteger(sceneNumber) || typeof record.audioCue !== 'string') return [];
        return [{ sceneNumber, audioCue: record.audioCue }];
      })
    : [];
  const plan = calculateScenePlan({
    targetDurationSec: project.targetDurationSec,
    formatType: project.formatType as 'short_form' | 'long_form',
    qualityTier: project.qualityTier as ProductionRunInput['qualityTier'],
  });
  const projectScenes = await loadProjectScenes(projectId);

  return {
    project,
    scenes: projectScenes,
    plan,
    viralPlan,
    viralMetadata,
    smartMixPlan,
    globalStyle,
    sceneAudioCues,
  };
}

export async function queueProductionPipeline(
  input: ProductionRunInput,
  options: QueueProductionPipelineOptions = {}
): Promise<QueuedProductionPipeline> {
  input = normalizeProductionRunInput(input);
  const plan = calculateScenePlan({
    targetDurationSec: input.targetDurationSec,
    formatType: input.formatType,
    qualityTier: input.qualityTier,
  });
  const pipelineBilling = options.billing
    ? {
        creditsDeducted: options.billing.creditsDeducted,
        operationType: options.billing.operationType || 'create_project',
        refunded: false,
      }
    : undefined;

  const [userSettingsRow] = await db
    .select({
      maxBudgetPerProjectUsd: userSettings.maxBudgetPerProjectUsd,
      preferredVideoProvider: userSettings.preferredVideoProvider,
    })
    .from(userSettings)
    .where(eq(userSettings.userUid, input.userUid))
    .limit(1);

  return db.transaction(async (tx) => {
    const [project] = await tx
      .insert(projects)
      .values({
        userUid: input.userUid,
        title: input.title,
        description: input.prompt,
        formatType: input.formatType,
        generationMode: input.generationMode,
        targetDurationSec: plan.validatedDurationSec,
        aspectRatio: input.aspectRatio,
        visualStyle: input.visualStyle,
        qualityTier: input.qualityTier,
        targetPlatform: input.targetPlatform,
        status: 'queued',
        progress: 0,
        estimatedCostUsd: plan.estimatedCostUsd,
        actualCostUsd: 0,
        thumbnailUrl: getStudioReferenceImage(0, input.aspectRatio),
        creativeBriefJson: {
          pipelineInput: input,
          ...(input.sourceUrl ? { sourceUrl: input.sourceUrl } : {}),
          ...(pipelineBilling ? { pipelineBilling } : {}),
        },
      })
      .returning();

    const smartMixPlan = await resolveSmartMixPlan({
      input,
      projectId: project.id,
      settingsRow: userSettingsRow ?? null,
    });
    const [updatedProject] = await tx
      .update(projects)
      .set({
        creativeBriefJson: {
          pipelineInput: input,
          ...(input.sourceUrl ? { sourceUrl: input.sourceUrl } : {}),
          smartMixPlan,
          ...(pipelineBilling ? { pipelineBilling } : {}),
        },
        updatedAt: new Date(),
      })
      .where(eq(projects.id, project.id))
      .returning();

    const cfg = getServerEnvConfig();
    const costEstimates = computeStageCostEstimates({
      sceneCount: plannedSceneCount(plan),
      smartMixPlan,
      textProviderConfigured: cfg.ollama.configured,
      voiceProviderConfigured: cfg.elevenlabs.configured,
      liveAssetsEnabled: input.generateLiveAssets !== false,
    });

    const jobs = await tx
      .insert(generationJobs)
      .values(
        PIPELINE_STAGE_ORDER.map((stage) => ({
          userUid: input.userUid,
          projectId: project.id,
          stage,
          status: 'queued',
          progress: 0,
          providerName: 'pending',
          modelName: 'pending',
          retryCount: 0,
          estimatedCostUsd: costEstimates[stage],
          actualCostUsd: 0,
          durationMs: 0,
          checkpointJson: {
            version: 1,
            stage,
            lease: null,
            attempt: 0,
            accumulatedDurationMs: 0,
            costUsd: 0,
            progress: 0,
            scenes: {},
            stageCompletedAt: null,
            error: null,
          },
          inputMetaJson: {
            stage,
            input: {
              title: input.title,
              formatType: input.formatType,
              targetDurationSec: plan.validatedDurationSec,
              aspectRatio: input.aspectRatio,
              qualityTier: input.qualityTier,
              targetPlatform: input.targetPlatform,
              generateLiveAssets: input.generateLiveAssets !== false,
            },
          },
          outputMetaJson: null,
        }))
      )
      .returning();

    return {
      project: updatedProject ?? project,
      plan,
      smartMixPlan,
      jobs: jobs.sort((a, b) => a.id - b.id),
    };
  });
}

async function waitForBackgroundWorkerCompletion(
  projectId: number,
  timeoutMs = 30 * 60 * 1000
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const jobs = await loadProjectJobs(projectId);
    const failed = jobs.find((job) => job.status === 'failed');
    if (failed) {
      throw new PipelineStageExecutionError(
        failed.stage as PipelineStageName,
        projectId,
        failed.errorInfo || `Background worker failed stage "${failed.stage}".`
      );
    }
    const cancelled = jobs.find((job) => job.status === 'cancelled');
    if (cancelled) {
      throw new PipelineCancelledError(
        `Background worker cancelled stage "${cancelled.stage}".`
      );
    }
    if (jobs.length === PIPELINE_STAGE_COUNT && jobs.every((job) => job.status === 'completed')) {
      return;
    }
    if (!jobs.some((job) => job.status === 'queued' || job.status === 'running')) {
      throw new PipelineControlError(
        `Background worker stopped before completing project ${projectId}.`,
        409
      );
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new PipelineBusyError(
    `Background worker did not finish project ${projectId} within ${Math.round(timeoutMs / 60000)} minutes.`
  );
}

export async function executeMultiAgentProductionPipeline(
  input: ProductionRunInput,
  options: { executionMode?: 'inline' | 'background_worker' } = {}
): Promise<ProductionPipelineResult> {
  const queued = await queueProductionPipeline(input);
  if (options.executionMode === 'background_worker') {
    // Render runs a durable background worker alongside the web process. In that
    // deployment mode the request must observe the worker's persisted results,
    // not compete with it to claim the same queued stage.
    await waitForBackgroundWorkerCompletion(queued.project.id);
    return buildPipelineResult(queued.project.id, input.userUid);
  }
  for (let step = 0; step < PIPELINE_STAGE_COUNT; step += 1) {
    const result = await drainNextProductionStage({
      projectId: queued.project.id,
      userUid: input.userUid,
    });
    if (!result.processed) {
      if (result.error) throw new PipelineBusyError(result.error);
      break;
    }
    if (result.status === 'failed') {
      throw new PipelineStageExecutionError(
        result.stage as PipelineStageName,
        queued.project.id,
        result.error || `Stage "${result.stage}" failed.`
      );
    }
    if (result.status === 'cancelled') {
      throw new PipelineCancelledError(
        result.error || `Pipeline was cancelled at stage "${result.stage}".`
      );
    }
  }
  return buildPipelineResult(queued.project.id, input.userUid);
}

export async function resumeProductionPipeline(params: {
  projectId: number;
  userUid: string;
}): Promise<ProductionPipelineState> {
  const project = await requireOwnedProject(params.projectId, params.userUid);
  const jobs = await loadProjectJobs(params.projectId);
  for (const job of jobs) {
    if (job.status !== 'running') continue;
    const checkpoint = normalizeStageCheckpoint(job.checkpointJson, job.stage as PipelineStageName);
    if (isLeaseActive(checkpoint)) {
      throw new PipelineBusyError(
        `Stage "${job.stage}" is already running under worker ${checkpoint.lease?.workerId}.`
      );
    }
  }

  for (const job of jobs) {
    if (job.status === 'completed') continue;
    const checkpoint = normalizeStageCheckpoint(job.checkpointJson, job.stage as PipelineStageName);

    if (job.status === 'running') {
      const requeued = await requeueStageJob(job, checkpoint, {
        retryIncrement: true,
        errorInfo: 'Recovered after worker lease expired.',
        requireExpiredLease: true,
      });
      if (!requeued) {
        throw new PipelineBusyError(`Stage "${job.stage}" changed state while resuming.`);
      }
      continue;
    }

    if (job.status === 'failed' || job.status === 'cancelled') {
      const requeued = await requeueStageJob(job, checkpoint, {
        retryIncrement: job.status === 'failed' || checkpoint.attempt > 0,
        errorInfo: null,
      });
      if (!requeued && (await getJobStatus(job.id)) === job.status) {
        throw new PipelineControlError(
          `Stage "${job.stage}" could not be resumed because its state changed.`,
          409
        );
      }
    }
  }

  const refreshedJobs = await loadProjectJobs(params.projectId);
  const nextStage = refreshedJobs.find((job) => job.status !== 'completed');
  if (!nextStage) {
    await finalizeCompletedProject(params.projectId, refreshedJobs);
  } else {
    await setProjectStatusForStage(params.projectId, nextStage.stage as PipelineStageName, {
      allowCancelled: true,
    });
  }

  return buildProductionPipelineState(await loadProjectById(project.id));
}

export async function retryProductionStage(params: {
  projectId: number;
  userUid: string;
  stage?: PipelineStageName;
}): Promise<ProductionPipelineState> {
  const project = await requireOwnedProject(params.projectId, params.userUid);
  const jobs = await loadProjectJobs(params.projectId);
  const target = params.stage
    ? jobs.find((job) => job.stage === params.stage)
    : jobs.find((job) => job.status === 'failed');
  if (!target) {
    throw new PipelineControlError('There is no failed pipeline stage to retry.', 409);
  }
  if (target.status !== 'failed') {
    throw new PipelineControlError(
      `Stage "${target.stage}" is "${target.status}". Only failed stages can be retried.`,
      409
    );
  }

  const checkpoint = normalizeStageCheckpoint(target.checkpointJson, target.stage as PipelineStageName);
  const requeued = await requeueStageJob(target, checkpoint, {
    retryIncrement: true,
    errorInfo: null,
  });
  if (!requeued) {
    throw new PipelineControlError(
      `Stage "${target.stage}" could not be retried because its state changed.`,
      409
    );
  }

  await setProjectStatusForStage(params.projectId, target.stage as PipelineStageName);
  return buildProductionPipelineState(await loadProjectById(project.id));
}

export async function cancelProductionPipeline(params: {
  projectId: number;
  userUid: string;
}): Promise<ProductionPipelineState> {
  const project = await requireOwnedProject(params.projectId, params.userUid);
  if (project.status === 'completed') {
    throw new PipelineControlError('Cannot cancel a completed production pipeline.', 409);
  }
  if (project.status !== 'cancelled') {
    await db
      .update(generationJobs)
      .set({
        status: 'cancelled',
        errorInfo: 'Cancelled by user.',
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(generationJobs.projectId, params.projectId),
          inArray(generationJobs.status, ['queued', 'running', 'failed'])
        )
      );
    await db
      .update(projects)
      .set({ status: 'cancelled', updatedAt: new Date() })
      .where(and(eq(projects.id, params.projectId), ne(projects.status, 'completed')));
  }
  return buildProductionPipelineState(await loadProjectById(project.id));
}

async function buildProductionPipelineState(
  project: typeof projects.$inferSelect
): Promise<ProductionPipelineState> {
  const projectId = project.id;
  const jobs = await loadProjectJobs(projectId);
  const projectScenes = await loadProjectScenes(projectId);
  const plan = calculateScenePlan({
    targetDurationSec: project.targetDurationSec,
    formatType: project.formatType as 'short_form' | 'long_form',
    qualityTier: project.qualityTier as ProductionRunInput['qualityTier'],
  });
  const totalSceneCount = projectScenes.length || plannedSceneCount(plan);

  const stages = PIPELINE_STAGE_ORDER.map((stage) => {
    const job = jobs.find((item) => item.stage === stage);
    if (!job) {
      return null;
    }
    const checkpoint = normalizeStageCheckpoint(job.checkpointJson, stage);
    const sceneCheckpoints = Object.values(checkpoint.scenes).sort(
      (a, b) => a.sceneNumber - b.sceneNumber
    );
    const elapsedMs =
      job.status === 'running' && checkpoint.lease
        ? Math.max(0, Number(checkpoint.accumulatedDurationMs || 0)) +
          Math.max(0, Date.now() - new Date(checkpoint.lease.startedAt).getTime())
        : Number(job.durationMs || 0);
    return {
      stage,
      jobId: job.id,
      status: job.status,
      progress: job.progress,
      attempt: checkpoint.attempt,
      retryCount: job.retryCount,
      durationMs: job.durationMs,
      elapsedMs,
      actualCostUsd: Number(job.actualCostUsd || 0),
      estimatedCostUsd: Number(job.estimatedCostUsd || 0),
      providerName: job.providerName,
      modelName: job.modelName,
      errorInfo: job.errorInfo,
      actionableError: job.errorInfo
        ? job.status === 'cancelled'
          ? `${job.errorInfo} Resume the pipeline to continue from this stage without restarting completed stages.`
          : `${job.errorInfo} Retry this stage without restarting completed stages.`
        : null,
      completedScenes: sceneCheckpoints.filter((scene) => scene.status === 'completed').length,
      totalScenes: SCENE_STAGES.has(stage) ? totalSceneCount : 0,
      sceneCheckpoints,
      leaseExpiresAt: checkpoint.lease?.expiresAt || null,
    };
  }).filter((item): item is NonNullable<typeof item> => Boolean(item));

  const failedStage = (jobs.find((job) => job.status === 'failed')?.stage || null) as
    | PipelineStageName
    | null;

  return {
    project,
    jobs,
    stages,
    failedStage,
    totalProgress: project.progress,
    totalDurationMs: jobs.reduce((sum, job) => sum + Number(job.durationMs || 0), 0),
    totalCostUsd: roundUsd(jobs.reduce((sum, job) => sum + Number(job.actualCostUsd || 0), 0)),
    totalEstimatedCostUsd: roundUsd(
      jobs.reduce((sum, job) => sum + Number(job.estimatedCostUsd || 0), 0)
    ),
  };
}

export async function getProductionPipelineState(params: {
  projectId: number;
  userUid: string;
}): Promise<ProductionPipelineState> {
  const project = await requireOwnedProject(params.projectId, params.userUid);
  return buildProductionPipelineState(project);
}

async function finalizeCompletedProject(
  projectId: number,
  jobs: Array<typeof generationJobs.$inferSelect>
): Promise<void> {
  if (jobs.length < PIPELINE_STAGE_COUNT || jobs.some((job) => job.status !== 'completed')) {
    return;
  }
  const totalCost = roundUsd(jobs.reduce((sum, job) => sum + Number(job.actualCostUsd || 0), 0));
  await db
    .update(projects)
    .set({
      status: 'completed',
      progress: 100,
      actualCostUsd: totalCost,
      updatedAt: new Date(),
    })
    .where(and(eq(projects.id, projectId), ne(projects.status, 'cancelled')));
}

export interface RecoveredLease {
  jobId: number;
  projectId: number;
  stage: PipelineStageName;
}

export async function recoverExpiredPipelineLeases(
  projectId?: number
): Promise<RecoveredLease[]> {
  const staleJobs = await db
    .select()
    .from(generationJobs)
    .where(
      projectId
        ? and(eq(generationJobs.projectId, projectId), eq(generationJobs.status, 'running'))
        : eq(generationJobs.status, 'running')
    )
    .limit(100);

  const recovered: RecoveredLease[] = [];
  for (const job of staleJobs) {
    const checkpoint = normalizeStageCheckpoint(
      job.checkpointJson,
      job.stage as PipelineStageName
    );
    if (isLeaseActive(checkpoint)) continue;
    const requeued = await requeueStageJob(job, checkpoint, {
      retryIncrement: true,
      errorInfo: 'Recovered after worker lease expired.',
      requireExpiredLease: true,
    });
    if (requeued) {
      recovered.push({
        jobId: job.id,
        projectId: job.projectId,
        stage: job.stage as PipelineStageName,
      });
    }
  }
  return recovered;
}

async function findNextRunnableProjectJob(options: {
  projectId?: number;
  userUid?: string;
}): Promise<{
  project: typeof projects.$inferSelect;
  job: typeof generationJobs.$inferSelect;
} | null> {
  if (options.projectId) {
    const project = options.userUid
      ? await requireOwnedProject(options.projectId, options.userUid)
      : (
          await db
            .select()
            .from(projects)
            .where(eq(projects.id, options.projectId))
            .limit(1)
        )[0];
    if (!project) {
      return null;
    }
    const jobs = await loadProjectJobs(project.id);
    const next = jobs.find((job) => job.status !== 'completed');
    if (!next) {
      await finalizeCompletedProject(project.id, jobs);
      return null;
    }
    return next.status === 'queued' ? { project, job: next } : null;
  }

  const queuedRows = await db
    .select({ projectId: generationJobs.projectId })
    .from(generationJobs)
    .where(eq(generationJobs.status, 'queued'))
    .orderBy(asc(generationJobs.id))
    .limit(250);
  const projectIds = Array.from(new Set(queuedRows.map((row) => row.projectId)));
  for (const projectId of projectIds) {
    const [project] = await db
      .select()
      .from(projects)
      .where(eq(projects.id, projectId))
      .limit(1);
    if (!project || project.status === 'cancelled') {
      continue;
    }
    const jobs = await loadProjectJobs(projectId);
    const next = jobs.find((job) => job.status !== 'completed');
    if (!next) {
      await finalizeCompletedProject(projectId, jobs);
      continue;
    }
    if (next.status === 'queued') {
      return { project, job: next };
    }
  }
  return null;
}

export async function drainNextProductionStage(
  options: { projectId?: number; userUid?: string } = {}
): Promise<DrainStageResult> {
  const recovered = await recoverExpiredPipelineLeases(options.projectId);
  const target = await findNextRunnableProjectJob(options);
  if (!target) {
    return { processed: false, recoveredLeaseCount: recovered.length };
  }
  const { project, job } = target;
  const stage = job.stage as PipelineStageName;
  try {
    await executeStageJob(project, job, project.userUid);
    return {
      processed: true,
      projectId: project.id,
      stage,
      status: 'completed',
      recoveredLeaseCount: recovered.length,
    };
  } catch (error) {
    if (error instanceof PipelineStageExecutionError) {
      return {
        processed: true,
        projectId: project.id,
        stage: error.stage,
        status: 'failed',
        error: error.message,
        recoveredLeaseCount: recovered.length,
      };
    }
    if (error instanceof PipelineCancelledError) {
      return {
        processed: true,
        projectId: project.id,
        stage,
        status: 'cancelled',
        error: error.message,
        recoveredLeaseCount: recovered.length,
      };
    }
    if (error instanceof PipelineBusyError) {
      return {
        processed: false,
        projectId: project.id,
        stage,
        error: error.message,
        recoveredLeaseCount: recovered.length,
      };
    }
    throw error;
  }
}
