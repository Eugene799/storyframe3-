import { and, desc, eq } from 'drizzle-orm';
import { db } from '../db/index.ts';
import {
  generationJobs,
  projects,
  providerUsage,
} from '../db/schema.ts';
import { getProviderAuditReport } from './env-config.ts';
import { PIPELINE_STAGE_ORDER, type PipelineStageName } from './production-pipeline.ts';

export class ProviderTransparencyError extends Error {
  public readonly statusCode: number;

  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = 'ProviderTransparencyError';
    this.statusCode = statusCode;
  }
}

interface ProviderProfile {
  category: string;
  quality: string;
  estimatedCostPerUnitUsd: number;
  tradeoff: string;
}

const PROVIDER_PROFILES: Record<string, ProviderProfile> = {
  ollama_cloud: {
    category: 'text',
    quality: 'High reasoning quality',
    estimatedCostPerUnitUsd: 0.001,
    tradeoff: 'Low cost cloud LLM; depends on external availability.',
  },
  storyframe_orchestrator: {
    category: 'text',
    quality: 'Deterministic fallback',
    estimatedCostPerUnitUsd: 0,
    tradeoff: 'Zero cost and always available; less flexible language than a hosted LLM.',
  },
  cloudflare_workers_ai: {
    category: 'image',
    quality: 'Fast preview quality',
    estimatedCostPerUnitUsd: 0.002,
    tradeoff: 'Very low cost and fast; less photorealistic than premium image models.',
  },
  leonardo_ai: {
    category: 'image',
    quality: 'Premium cinematic quality',
    estimatedCostPerUnitUsd: 0.025,
    tradeoff: 'Higher fidelity and character reference control at a higher per-image cost.',
  },
  pexels_photo: {
    category: 'image',
    quality: 'Licensed stock photography',
    estimatedCostPerUnitUsd: 0,
    tradeoff: 'Zero cost real photography; less custom to the exact script.',
  },
  studio_vault: {
    category: 'image',
    quality: 'Curated fallback library',
    estimatedCostPerUnitUsd: 0,
    tradeoff: 'Zero cost and reliable; limited variation.',
  },
  videogen: {
    category: 'video',
    quality: 'AI motion video',
    estimatedCostPerUnitUsd: 0.14,
    tradeoff: 'Generated motion clips at premium cost.',
  },
  everypixel_video: {
    category: 'video',
    quality: 'AI motion video',
    estimatedCostPerUnitUsd: 0.09,
    tradeoff: 'Mid-cost AI motion clips.',
  },
  pexels_video: {
    category: 'video',
    quality: 'Licensed stock video',
    estimatedCostPerUnitUsd: 0,
    tradeoff: 'Zero cost real footage; less script-specific.',
  },
  ffmpeg_motion: {
    category: 'video',
    quality: 'Camera motion over still frame',
    estimatedCostPerUnitUsd: 0,
    tradeoff: 'Zero cost reliable motion; no generated movement inside the frame.',
  },
  elevenlabs: {
    category: 'voice',
    quality: 'Neural voiceover',
    estimatedCostPerUnitUsd: 0.012,
    tradeoff: 'Natural multilingual voice at a per-scene cost.',
  },
  storyframe_dsp_fallback: {
    category: 'voice',
    quality: 'Local synthetic fallback',
    estimatedCostPerUnitUsd: 0,
    tradeoff: 'Zero cost fallback; clearly synthetic voice.',
  },
  json2video: {
    category: 'rendering',
    quality: 'Cloud render farm',
    estimatedCostPerUnitUsd: 0,
    tradeoff: 'Managed cloud render; depends on external service.',
  },
  ffmpeg_h264_master_compiler: {
    category: 'rendering',
    quality: 'Local H.264 master',
    estimatedCostPerUnitUsd: 0,
    tradeoff: 'Zero cost local render; uses server CPU during render.',
  },
};

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function providerTokens(providerName: string | null | undefined): string[] {
  return Array.from(
    new Set(
      String(providerName || '')
        .toLowerCase()
        .split('+')
        .map((token) => token.trim())
        .filter(Boolean)
    )
  );
}

function containsFallbackFlag(value: unknown, depth = 0): boolean {
  if (depth > 4 || value === null || value === undefined) return false;
  if (typeof value === 'string') return /fallback/i.test(value);
  if (typeof value !== 'object') return false;
  if (Array.isArray(value)) return value.some((item) => containsFallbackFlag(item, depth + 1));
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    if (/fallback/i.test(key) && item === true) return true;
    if (containsFallbackFlag(item, depth + 1)) return true;
  }
  return false;
}

export async function getProjectProviderTransparency(params: {
  projectId: number;
  userUid: string;
}) {
  const [project] = await db
    .select()
    .from(projects)
    .where(and(eq(projects.id, params.projectId), eq(projects.userUid, params.userUid)))
    .limit(1);
  if (!project) {
    throw new ProviderTransparencyError('Project not found or access denied.', 404);
  }

  const [jobs, usageRows] = await Promise.all([
    db
      .select()
      .from(generationJobs)
      .where(eq(generationJobs.projectId, params.projectId))
      .orderBy(desc(generationJobs.id))
      .limit(100),
    db
      .select()
      .from(providerUsage)
      .where(eq(providerUsage.userUid, params.userUid))
      .orderBy(desc(providerUsage.createdAt))
      .limit(300),
  ]);

  const creativeBrief = asRecord(project.creativeBriefJson);
  const pipelineInput = asRecord(creativeBrief.pipelineInput);
  const smartMix = asRecord(creativeBrief.smartVideoMix);
  const routingMode = String(
    smartMix.routingMode || pipelineInput.videoRoutingMode || 'smart_mix'
  );
  const budgetCapUsd =
    typeof smartMix.budgetCapUsd === 'number' ? smartMix.budgetCapUsd : pipelineInput.budgetCapUsd ?? null;

  const orderedJobs = [...jobs].sort((a, b) => {
    const ai = PIPELINE_STAGE_ORDER.indexOf(a.stage as PipelineStageName);
    const bi = PIPELINE_STAGE_ORDER.indexOf(b.stage as PipelineStageName);
    return (ai < 0 ? 999 : ai) - (bi < 0 ? 999 : bi) || a.id - b.id;
  });

  const fallbackEvents: Array<{ stage: string; sceneNumber?: number; provider: string; reason: string }> = [];
  const stages = orderedJobs.map((job) => {
    const providerName = job.providerName || 'storyframe_runner';
    const modelName = job.modelName || 'pipeline-stage';
    const tokens = providerTokens(providerName);
    const checkpoint = asRecord(job.checkpointJson);
    const sceneCheckpointMap = asRecord(checkpoint.scenes);
    let fallbackUsed =
      containsFallbackFlag(providerName) ||
      containsFallbackFlag(modelName) ||
      containsFallbackFlag(job.outputMetaJson) ||
      containsFallbackFlag(checkpoint);

    if (fallbackUsed) {
      fallbackEvents.push({
        stage: job.stage,
        provider: providerName,
        reason: 'Fallback provider marker found in stage output or checkpoint.',
      });
    }
    for (const [sceneKey, sceneValue] of Object.entries(sceneCheckpointMap)) {
      const sceneRow = asRecord(sceneValue);
      const sceneProvider = String(sceneRow.providerUsed || '');
      if (/fallback/i.test(sceneProvider) || containsFallbackFlag(sceneRow)) {
        fallbackUsed = true;
        fallbackEvents.push({
          stage: job.stage,
          sceneNumber: Number(sceneKey) || undefined,
          provider: sceneProvider || providerName,
          reason: 'Scene checkpoint used a fallback provider.',
        });
      }
    }

    const stageUsage = usageRows.filter(
      (row) => row.taskType === job.stage || row.taskType === `pipeline_${job.stage}`
    );
    const usageCost = stageUsage.reduce((sum, row) => sum + Number(row.costUsd || 0), 0);
    const usageLatency =
      stageUsage.length > 0
        ? Math.round(
            stageUsage.reduce((sum, row) => sum + Number(row.latencyMs || 0), 0) /
              stageUsage.length
          )
        : Number(job.durationMs || 0);

    const providerDetails = tokens.map((token) => {
      const profile = PROVIDER_PROFILES[token];
      return {
        token,
        category: profile?.category || 'other',
        quality: profile?.quality || 'Provider managed',
        estimatedCostPerUnitUsd: profile?.estimatedCostPerUnitUsd ?? null,
        tradeoff: profile?.tradeoff || 'No public cost profile is stored for this provider.',
      };
    });

    let selectedReason = 'Stage default provider matched the requested workflow.';
    if (fallbackUsed) {
      selectedReason =
        'Primary provider was unavailable or returned a fallback; an alternate provider completed the stage.';
    } else if (smartMix.rotationSummary || routingMode === 'smart_mix') {
      selectedReason =
        `Smart routing (${routingMode}) selected this provider to balance ` +
        `cost, availability, and visual variety${budgetCapUsd !== null ? ` within the $${budgetCapUsd} budget cap` : ''}.`;
    } else if (tokens.some((token) => (PROVIDER_PROFILES[token]?.estimatedCostPerUnitUsd || 0) === 0)) {
      selectedReason = 'Zero-cost or licensed stock provider selected to reduce spend.';
    }

    const qualityBase =
      project.qualityTier === 'high_quality'
        ? 'High quality tier: maximum fidelity, highest cost.'
        : project.qualityTier === 'standard'
        ? 'Standard tier: balanced fidelity and cost.'
        : 'Fast preview tier: lowest cost and fastest iteration.';
    const qualityTradeoff = fallbackUsed
      ? `${qualityBase} Fallback may reduce visual consistency compared with the primary provider.`
      : qualityBase;

    const estimatedCostUsd = Number(job.estimatedCostUsd || 0);
    const actualCostUsd =
      Number(job.actualCostUsd || 0) > 0 ? Number(job.actualCostUsd) : usageCost;

    return {
      stage: job.stage as PipelineStageName,
      status: job.status,
      attempt: Number(asRecord(checkpoint).attempt || 0),
      retryCount: job.retryCount,
      providerName,
      modelName,
      fallbackUsed,
      selectedReason,
      qualityTradeoff,
      estimatedCostUsd,
      actualCostUsd,
      costDeltaUsd: Math.round((actualCostUsd - estimatedCostUsd) * 1_000_000) / 1_000_000,
      latencyMs: usageLatency,
      usageSampleCount: stageUsage.length,
      usageFailures: stageUsage.filter((row) => !row.success).length,
      providerDetails,
    };
  });

  const configuredProviders = getProviderAuditReport().map((provider) => ({
    id: provider.id,
    name: provider.name,
    category: provider.category,
    configured: provider.configured,
    status: provider.status,
    capabilities: provider.capabilities,
    activeModelOrEndpoint: provider.activeModelOrEndpoint,
    blockerReason: provider.blockerReason || null,
  }));

  const totalEstimatedCostUsd = stages.reduce((sum, stage) => sum + stage.estimatedCostUsd, 0);
  const totalActualCostUsd = stages.reduce((sum, stage) => sum + stage.actualCostUsd, 0);

  return {
    projectId: params.projectId,
    qualityTier: project.qualityTier,
    routingMode,
    budgetCapUsd,
    stages,
    fallbackEvents,
    totals: {
      stageCount: stages.length,
      estimatedCostUsd: Math.round(totalEstimatedCostUsd * 1_000_000) / 1_000_000,
      actualCostUsd: Math.round(totalActualCostUsd * 1_000_000) / 1_000_000,
      costDeltaUsd:
        Math.round((totalActualCostUsd - totalEstimatedCostUsd) * 1_000_000) / 1_000_000,
      latencyMs: stages.reduce((sum, stage) => sum + stage.latencyMs, 0),
      fallbackStageCount: stages.filter((stage) => stage.fallbackUsed).length,
    },
    providerProfiles: PROVIDER_PROFILES,
    configuredProviders,
    generatedAt: new Date().toISOString(),
  };
}
