import {
  type DiscoverEvidenceStatus,
  type DiscoverFormatType,
  type DiscoverIdeaProposalRecord,
  DISCOVER_EVIDENCE_LABELS,
  formatDurationLabel,
  sanitizeDiscoverText,
} from './discover-ideas.ts';

/**
 * Verified production pipeline duration bounds (matching src/lib/scene-planner.ts and POST /api/projects).
 */
export const PIPELINE_SHORT_MIN_SEC = 60;
export const PIPELINE_SHORT_MAX_SEC = 180;
export const PIPELINE_LONG_MIN_SEC = 300;
export const PIPELINE_LONG_MAX_SEC = 900;

export interface DiscoverIdeaCreateHandoff {
  ideaId: string;
  batchId: string;
  title: string;
  openingHook: string;
  formatType: DiscoverFormatType;
  targetDurationSec: number;
  aspectRatio: '9:16' | '16:9';
  videoPrompt: string;
  outline: string[];
  chapters?: Array<{ title: string; summary: string; estimatedSec: number }>;
  pipelineCapabilityNote?: string | null;
  niche: string;
  evidenceStatus: DiscoverEvidenceStatus;
  evidenceIds: string[];
  evidenceCheckedAt: string | null;
  isDemo: boolean;
}

export interface PreparedDiscoverProjectHandoff {
  ideaId: string;
  batchId: string;
  title: string;
  formatType: DiscoverFormatType;
  originalSuggestedDurationSec: number;
  alignedDurationSec: number;
  durationAdjusted: boolean;
  durationAdjustmentNote: string | null;
  aspectRatio: '9:16' | '16:9';
  targetPlatform: string;
  composedPrompt: string;
  niche: string;
  evidenceStatus: DiscoverEvidenceStatus;
  evidenceLabel: string;
  evidenceIds: string[];
  evidenceCheckedAt: string | null;
  pipelineCapabilityNote: string | null;
  isDemo: boolean;
}

/**
 * Aligns a discovery idea's suggested duration to the verified StoryFrame production pipeline
 * bounds (60–180s for short-form, 300–900s for long-form) and returns an honest disclosure note
 * whenever adjustment was required.
 */
export function alignIdeaDurationToPipeline(
  formatType: DiscoverFormatType,
  suggestedDurationSec: number
): {
  alignedDurationSec: number;
  durationAdjusted: boolean;
  durationAdjustmentNote: string | null;
} {
  const safeInput =
    Number.isFinite(suggestedDurationSec) && suggestedDurationSec > 0
      ? Math.round(suggestedDurationSec)
      : formatType === 'long_form'
      ? PIPELINE_LONG_MIN_SEC
      : PIPELINE_SHORT_MIN_SEC;

  if (formatType === 'short_form') {
    if (safeInput < PIPELINE_SHORT_MIN_SEC) {
      return {
        alignedDurationSec: PIPELINE_SHORT_MIN_SEC,
        durationAdjusted: true,
        durationAdjustmentNote: `Idea suggested ${formatDurationLabel(safeInput)}; adjusted to ${formatDurationLabel(PIPELINE_SHORT_MIN_SEC)} minimum currently supported by the multi-scene short-form pipeline.`,
      };
    }
    if (safeInput > PIPELINE_SHORT_MAX_SEC) {
      return {
        alignedDurationSec: PIPELINE_SHORT_MAX_SEC,
        durationAdjusted: true,
        durationAdjustmentNote: `Idea suggested ${formatDurationLabel(safeInput)}; capped at ${formatDurationLabel(PIPELINE_SHORT_MAX_SEC)} maximum for short-form productions.`,
      };
    }
    return {
      alignedDurationSec: safeInput,
      durationAdjusted: false,
      durationAdjustmentNote: null,
    };
  }

  if (safeInput < PIPELINE_LONG_MIN_SEC) {
    return {
      alignedDurationSec: PIPELINE_LONG_MIN_SEC,
      durationAdjusted: true,
      durationAdjustmentNote: `Idea suggested ${formatDurationLabel(safeInput)}; adjusted to ${formatDurationLabel(PIPELINE_LONG_MIN_SEC)} minimum currently supported by the long-form chapter pipeline.`,
    };
  }
  if (safeInput > PIPELINE_LONG_MAX_SEC) {
    return {
      alignedDurationSec: PIPELINE_LONG_MAX_SEC,
      durationAdjusted: true,
      durationAdjustmentNote: `Idea suggested ${formatDurationLabel(safeInput)}; capped at ${formatDurationLabel(PIPELINE_LONG_MAX_SEC)} maximum currently supported by the long-form production pipeline.`,
    };
  }
  return {
    alignedDurationSec: safeInput,
    durationAdjusted: false,
    durationAdjustmentNote: null,
  };
}

/**
 * Prepares a clean, traceable Create Video handoff payload from a Discover Ideas card.
 * Never fabricates claims and transparently discloses any duration alignment.
 */
export function prepareDiscoverProjectHandoff(
  handoff: DiscoverIdeaCreateHandoff
): PreparedDiscoverProjectHandoff {
  const { alignedDurationSec, durationAdjusted, durationAdjustmentNote } =
    alignIdeaDurationToPipeline(handoff.formatType, handoff.targetDurationSec);

  const sections: string[] = [sanitizeDiscoverText(handoff.videoPrompt, 1500)];

  if (handoff.openingHook && handoff.openingHook.trim()) {
    sections.push(`Opening Hook: "${sanitizeDiscoverText(handoff.openingHook, 260)}"`);
  }

  if (handoff.chapters && handoff.chapters.length > 0) {
    const chapterLines = handoff.chapters.map(
      (ch) => `- ${ch.title} (${formatDurationLabel(ch.estimatedSec)}): ${ch.summary}`
    );
    sections.push(`Chapter Plan:\n${chapterLines.join('\n')}`);
  } else if (handoff.outline.length > 0) {
    const outlineLines = handoff.outline.map((beat, idx) => `${idx + 1}. ${beat}`);
    sections.push(`Outline:\n${outlineLines.join('\n')}`);
  }

  const evidenceMeta =
    DISCOVER_EVIDENCE_LABELS[handoff.evidenceStatus] || DISCOVER_EVIDENCE_LABELS.demo_content;

  return {
    ideaId: handoff.ideaId,
    batchId: handoff.batchId,
    title: sanitizeDiscoverText(handoff.title, 120),
    formatType: handoff.formatType,
    originalSuggestedDurationSec: handoff.targetDurationSec,
    alignedDurationSec,
    durationAdjusted,
    durationAdjustmentNote,
    aspectRatio: handoff.formatType === 'short_form' ? '9:16' : '16:9',
    targetPlatform: handoff.formatType === 'short_form' ? 'YouTube Shorts' : 'YouTube',
    composedPrompt: sections.filter(Boolean).join('\n\n'),
    niche: sanitizeDiscoverText(handoff.niche, 80),
    evidenceStatus: handoff.evidenceStatus,
    evidenceLabel: handoff.isDemo ? 'Demo content' : evidenceMeta.label,
    evidenceIds: Array.isArray(handoff.evidenceIds) ? handoff.evidenceIds.slice(0, 10) : [],
    evidenceCheckedAt: handoff.evidenceCheckedAt,
    pipelineCapabilityNote: handoff.pipelineCapabilityNote || null,
    isDemo: handoff.isDemo,
  };
}

/**
 * Helper to build a DiscoverIdeaCreateHandoff directly from a DiscoverIdeaProposalRecord.
 */
export function buildCreateHandoffFromProposal(
  idea: DiscoverIdeaProposalRecord
): DiscoverIdeaCreateHandoff {
  return {
    ideaId: idea.id,
    batchId: idea.batchId,
    title: idea.title,
    openingHook: idea.openingHook,
    formatType: idea.formatType,
    targetDurationSec: idea.suggestedDurationSec,
    aspectRatio: idea.formatType === 'short_form' ? '9:16' : '16:9',
    videoPrompt: idea.videoPrompt,
    outline: idea.outline,
    chapters: idea.longFormMeta?.chapters,
    pipelineCapabilityNote: idea.longFormMeta?.pipelineCapabilityNote || null,
    niche: idea.niche,
    evidenceStatus: idea.evidenceStatus,
    evidenceIds: idea.evidenceIds,
    evidenceCheckedAt: idea.evidenceCheckedAt,
    isDemo: idea.isDemo,
  };
}

/**
 * Helper to build a DiscoverIdeaCreateHandoff for one of a long-form idea's extractable short clips,
 * routing it cleanly into the 9:16 short-form video pipeline with full provenance back to the parent idea.
 */
export function buildShortClipHandoffFromLongFormProposal(
  idea: DiscoverIdeaProposalRecord,
  clipIndex: number
): DiscoverIdeaCreateHandoff | null {
  const clips = idea.longFormMeta?.extractableShortClips;
  if (!clips || !clips[clipIndex]) return null;
  const clip = clips[clipIndex];

  const clipPrompt = sanitizeDiscoverText(
    `Create a focused vertical short-form clip titled "${clip.title}" extracted from the long-form concept "${idea.title}". Opening hook: "${clip.hook}". Niche: ${idea.niche}. Deliver one crisp insight with clear pacing, zero hype, and strong visual clarity.`,
    1200
  );

  return {
    ideaId: idea.id,
    batchId: idea.batchId,
    title: sanitizeDiscoverText(clip.title, 120),
    openingHook: sanitizeDiscoverText(clip.hook, 240),
    formatType: 'short_form',
    targetDurationSec: clip.durationSec,
    aspectRatio: '9:16',
    videoPrompt: clipPrompt,
    outline: [
      `Hook: ${clip.hook}`,
      `Core insight extracted from "${idea.title}"`,
      `Concrete example tailored for ${idea.niche} viewers`,
      'Clear closing takeaway or bridge to the full-length video',
    ],
    pipelineCapabilityNote: `Extracted short clip from long-form idea "${idea.title}".`,
    niche: idea.niche,
    evidenceStatus: idea.evidenceStatus,
    evidenceIds: idea.evidenceIds,
    evidenceCheckedAt: idea.evidenceCheckedAt,
    isDemo: idea.isDemo,
  };
}

/**
 * Validates that a candidate discoverIdeaId matches the stable `didea_<hex>` identifier format.
 */
export function isValidDiscoverIdeaId(value: unknown): value is string {
  return typeof value === 'string' && /^didea_[a-f0-9]{8,32}$/.test(value.trim());
}
