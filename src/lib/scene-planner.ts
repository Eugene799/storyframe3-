export interface ScenePlanAllocation {
  formatType: 'short_form' | 'long_form';
  targetDurationSec: number;
  validatedDurationSec: number;
  sceneCount: number;
  averageSceneDurationSec: number;
  chaptersCount: number;
  estimatedCostUsd: number;
  scenes: Array<{
    sceneNumber: number;
    chapterTitle: string;
    durationSec: number;
    startTimeSec: number;
    endTimeSec: number;
  }>;
}

/**
 * Maximum number of interactive scenes persisted to PostgreSQL per project.
 * Long-form durations are distributed across this many scenes so the stored
 * timeline always matches the requested video length.
 */
export const MAX_PERSISTED_SCENES = 25;

/**
 * Splits a total duration across a fixed number of scenes so the sum is exact.
 */
export function allocatePersistedSceneDurations(
  totalDurationSec: number,
  sceneCount: number
): number[] {
  const count = Math.max(1, Math.round(sceneCount));
  const total = Math.max(1, Math.round(totalDurationSec));
  const base = Math.floor(total / count);
  let remainder = total - base * count;
  return Array.from({ length: count }, () => {
    const extra = remainder > 0 ? 1 : 0;
    if (remainder > 0) remainder -= 1;
    return base + extra;
  });
}

export interface WordCaptionCue {
  index: number;
  text: string;
  startSec: number;
  endSec: number;
}

/**
 * Validates and clamps video duration according to StoryFrame AI product specifications:
 * - Short-form: 60s minimum to 180s (3 minutes) maximum.
 * - Long-form: 300s (5 minutes) minimum to 900s (15 minutes) maximum.
 */
export function normalizeTargetDuration(
  requestedSec: number,
  formatType: 'short_form' | 'long_form'
): number {
  if (formatType === 'short_form') {
    return Math.max(60, Math.min(180, Math.round(requestedSec)));
  }
  return Math.max(300, Math.min(900, Math.round(requestedSec)));
}

/**
 * Calculates scene counts, chapter groupings, and per-scene durations adapted to model clip limits.
 */
export function calculateScenePlan(params: {
  targetDurationSec: number;
  formatType: 'short_form' | 'long_form';
  qualityTier: 'fast_preview' | 'standard' | 'high_quality';
  modelMaxClipSec?: number;
}): ScenePlanAllocation {
  const validatedDurationSec = normalizeTargetDuration(params.targetDurationSec, params.formatType);
  const clipUnit = Math.min(params.modelMaxClipSec ?? 10, 6); // Base 6-second cinematic pacing
  const rawSceneCount = Math.max(4, Math.round(validatedDurationSec / clipUnit));

  const chaptersCount =
    params.formatType === 'long_form'
      ? Math.max(3, Math.min(8, Math.round(validatedDurationSec / 120)))
      : 1;

  const baseDuration = Math.floor(validatedDurationSec / rawSceneCount);
  let remainder = validatedDurationSec - baseDuration * rawSceneCount;

  const scenes: ScenePlanAllocation['scenes'] = [];
  let cursorSec = 0;

  for (let i = 0; i < rawSceneCount; i++) {
    const extra = remainder > 0 ? 1 : 0;
    if (remainder > 0) remainder--;
    const durationSec = baseDuration + extra;
    const chapterIndex = Math.min(
      chaptersCount,
      Math.floor((i / rawSceneCount) * chaptersCount) + 1
    );
    const chapterTitle =
      params.formatType === 'long_form'
        ? `Chapter ${chapterIndex}: Narrative Sequence ${chapterIndex}`
        : 'Main Sequence';

    scenes.push({
      sceneNumber: i + 1,
      chapterTitle,
      durationSec,
      startTimeSec: cursorSec,
      endTimeSec: cursorSec + durationSec,
    });
    cursorSec += durationSec;
  }

  const tierMultiplier =
    params.qualityTier === 'fast_preview' ? 0.03 : params.qualityTier === 'standard' ? 0.07 : 0.14;
  const estimatedCostUsd = Number((rawSceneCount * tierMultiplier).toFixed(2));

  return {
    formatType: params.formatType,
    targetDurationSec: params.targetDurationSec,
    validatedDurationSec,
    sceneCount: rawSceneCount,
    averageSceneDurationSec: Number((validatedDurationSec / rawSceneCount).toFixed(1)),
    chaptersCount,
    estimatedCostUsd,
    scenes,
  };
}

/**
 * Generates deterministic word-level and phrase-level caption timing cues aligned to a scene's duration.
 */
export function buildCaptionCues(narrationText: string, sceneDurationSec: number): WordCaptionCue[] {
  const words = narrationText
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (words.length === 0) return [];

  const chunkSize = 5;
  const chunks: string[] = [];
  for (let i = 0; i < words.length; i += chunkSize) {
    chunks.push(words.slice(i, i + chunkSize).join(' '));
  }

  const slotDuration = sceneDurationSec / chunks.length;
  return chunks.map((text, idx) => ({
    index: idx + 1,
    text,
    startSec: Number((idx * slotDuration).toFixed(2)),
    endSec: Number(((idx + 1) * slotDuration).toFixed(2)),
  }));
}
