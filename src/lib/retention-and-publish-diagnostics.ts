export interface RetentionHookVariant {
  id: string;
  style: 'curiosity_gap' | 'pattern_interrupt' | 'high_stakes';
  label: string;
  text: string;
}

export interface ScriptRetentionReport {
  overallScore: number;
  hookScore: number;
  pacingScore: number;
  visualScore: number;
  totalWords: number;
  wordsPerSecond: number;
  recommendations: string[];
  alternateHooks: RetentionHookVariant[];
}

export interface RetentionSceneInput {
  sceneNumber: number;
  title?: string;
  narrationText: string;
  durationSec: number;
  imageUrl?: string | null;
  videoClipUrl?: string | null;
  cameraMovement?: string | null;
}

const SLOW_INTRO_REGEX =
  /^(?:in this video|today we(?:'re| are) going to|welcome back|hello everyone|hey guys|let's talk about)/i;

const HIGH_ENERGY_HOOK_WORDS =
  /\b(signal|warning|secret|never|stopped|suddenly|vanished|impossible|discovered|first|last|alive|hidden|broken|countdown|midnight|seconds|truth|mistake|nobody|why|what if)\b/i;

export function analyzeScriptRetention(params: {
  title: string;
  scenes: RetentionSceneInput[];
  targetDurationSec?: number;
  aspectRatio?: string;
}): ScriptRetentionReport {
  const ordered = [...params.scenes].sort((a, b) => a.sceneNumber - b.sceneNumber);
  const firstScene = ordered[0];
  const firstText = (firstScene?.narrationText || '').trim();
  const firstWords = firstText.split(/\s+/).filter(Boolean);

  // 1) Hook Impact Score (first 3 seconds / Scene 1)
  let hookScore = 76;
  const recommendations: string[] = [];

  if (!firstText) {
    hookScore = 40;
    recommendations.push('Scene 1 has no spoken hook — add a crisp 8–16 word opening line.');
  } else {
    if (SLOW_INTRO_REGEX.test(firstText)) {
      hookScore -= 22;
      recommendations.push('Cut generic intro phrases ("Today we are going to...") and start right inside the action.');
    }
    if (firstWords.length >= 7 && firstWords.length <= 18) {
      hookScore += 12;
    } else if (firstWords.length > 24) {
      hookScore -= 10;
      recommendations.push('Tighten Scene 1 narration under 18 words so the hook lands inside the first 3 seconds.');
    } else if (firstWords.length < 5) {
      hookScore -= 6;
    }
    if (HIGH_ENERGY_HOOK_WORDS.test(firstText) || firstText.includes('?')) {
      hookScore += 10;
    } else {
      recommendations.push('Add a stronger curiosity gap or immediate visual stake in Scene 1.');
    }
  }
  hookScore = Math.max(35, Math.min(99, Math.round(hookScore)));

  // 2) Pacing & Word-Density Score
  const totalWords = ordered.reduce(
    (sum, s) => sum + (s.narrationText || '').trim().split(/\s+/).filter(Boolean).length,
    0
  );
  const totalDurationSec = Math.max(
    1,
    ordered.reduce((sum, s) => sum + Math.max(1, Number(s.durationSec) || 5), 0)
  );
  const wordsPerSecond = Number((totalWords / totalDurationSec).toFixed(2));
  let pacingScore = 82;

  if (wordsPerSecond >= 2.0 && wordsPerSecond <= 2.75) {
    pacingScore += 13;
  } else if (wordsPerSecond < 1.55) {
    pacingScore -= 14;
    recommendations.push(`Pacing is slow (${wordsPerSecond} words/sec) — increase voice pace to 1.05x–1.10x or trim pauses.`);
  } else if (wordsPerSecond > 3.15) {
    pacingScore -= 12;
    recommendations.push(`Narration is dense (${wordsPerSecond} words/sec) — add 0.45s pauses after key reveals.`);
  }

  const targetDur = Number(params.targetDurationSec || 0);
  if (targetDur > 0) {
    const driftRatio = Math.abs(totalDurationSec - targetDur) / targetDur;
    if (driftRatio > 0.22) {
      pacingScore -= 8;
      recommendations.push(
        `Runtime (${Math.round(totalDurationSec)}s) drifts from your ${targetDur}s target — adjust scene pauses or trims.`
      );
    }
  }
  pacingScore = Math.max(40, Math.min(99, Math.round(pacingScore)));

  // 3) Visual Momentum Score
  const scenesWithVisuals = ordered.filter((s) => Boolean(s.imageUrl || s.videoClipUrl)).length;
  const distinctCameras = new Set(
    ordered.map((s) => (s.cameraMovement || 'Auto Alternate').toLowerCase())
  ).size;
  let visualScore = ordered.length > 0 ? Math.round((scenesWithVisuals / ordered.length) * 86) : 50;
  if (distinctCameras >= 2 || ordered.some((s) => (s.cameraMovement || '').toLowerCase().includes('auto'))) {
    visualScore += 11;
  } else if (ordered.length >= 4) {
    recommendations.push('Vary camera motion across consecutive scenes (Zoom In, Pan L→R, Tilt Up) to keep eyes engaged.');
  }
  visualScore = Math.max(35, Math.min(99, visualScore));

  const overallScore = Math.round(hookScore * 0.42 + pacingScore * 0.33 + visualScore * 0.25);
  if (recommendations.length === 0) {
    recommendations.push('Strong 3-second hook, tight speaking cadence, and full visual coverage — ready to publish.');
  }

  const alternateHooks = generateAlternateHookVariants({
    title: params.title,
    currentHook: firstText,
    secondSceneNarration: ordered[1]?.narrationText || '',
  });

  return {
    overallScore,
    hookScore,
    pacingScore,
    visualScore,
    totalWords,
    wordsPerSecond,
    recommendations,
    alternateHooks,
  };
}

export function generateAlternateHookVariants(params: {
  title: string;
  currentHook: string;
  secondSceneNarration?: string;
}): RetentionHookVariant[] {
  const cleanTitle = params.title.replace(/\s*[-—:]\s*Ep(?:isode)?\.?\s*\d+.*$/i, '').trim() || 'this moment';
  const subjectMatch = params.currentHook.match(/\b([A-Z][a-z]{2,14})\b/);
  const subject =
    subjectMatch && !['The', 'This', 'When', 'Every', 'One', 'Here', 'There', 'Inside'].includes(subjectMatch[1])
      ? subjectMatch[1]
      : null;

  const curiosityText = subject
    ? `${subject} heard one impossible sound in the dark, and everything changed in three seconds.`
    : `Nobody expected what happened the moment ${cleanTitle.toLowerCase()} began.`;

  const patternInterruptText = subject
    ? `Stop scrolling — ${subject} has less than sixty seconds before the signal disappears forever.`
    : `Most people miss the hidden turning point inside ${cleanTitle.toLowerCase()} on the first watch.`;

  const highStakesText = subject
    ? `One wrong step now leaves ${subject} stranded with no way back across the ridge.`
    : `Everything comes down to a single split-second choice inside ${cleanTitle.toLowerCase()}.`;

  return [
    {
      id: 'hook_curiosity',
      style: 'curiosity_gap',
      label: 'Curiosity Gap',
      text: curiosityText,
    },
    {
      id: 'hook_pattern',
      style: 'pattern_interrupt',
      label: 'Pattern Interrupt',
      text: patternInterruptText,
    },
    {
      id: 'hook_stakes',
      style: 'high_stakes',
      label: 'High-Stakes Reveal',
      text: highStakesText,
    },
  ];
}

export type PublishDiagnosisCategory =
  | 'oauth_expired'
  | 'missing_media'
  | 'quality_gate'
  | 'rate_limit'
  | 'platform_config'
  | 'unknown';

export type PublishRecommendedAction =
  | 'reconnect_youtube'
  | 'requeue'
  | 're_render_mp4'
  | 'open_editor'
  | 'open_providers';

export interface PublishingFailureDiagnosis {
  category: PublishDiagnosisCategory;
  headline: string;
  explanation: string;
  fixAction: PublishRecommendedAction;
  fixButtonLabel: string;
}

export function diagnosePublishingJobFailure(job: {
  platform: string;
  status: string;
  errorMessage?: string | null;
}): PublishingFailureDiagnosis | null {
  if (job.status !== 'failed' && job.status !== 'blocked_oauth') {
    return null;
  }

  const msg = (job.errorMessage || '').toLowerCase();
  const isYoutube = job.platform.toLowerCase().includes('youtube');

  if (
    job.status === 'blocked_oauth' ||
    /oauth|token|expired|unauthorized|invalid_grant|credential|not connected|reconnect|401|403/.test(msg)
  ) {
    return {
      category: 'oauth_expired',
      headline: isYoutube ? 'YouTube OAuth session needs refresh' : `${job.platform} account needs reconnection`,
      explanation:
        'Your channel token expired or is missing upload scope. Reconnect the account, then click Requeue to publish immediately.',
      fixAction: isYoutube ? 'reconnect_youtube' : 'open_providers',
      fixButtonLabel: isYoutube ? 'Reconnect YouTube & Refresh Token' : `Connect ${job.platform} Credentials`,
    };
  }

  if (/quality|gate|scene|blocker|placeholder|missing audio|missing image/.test(msg)) {
    return {
      category: 'quality_gate',
      headline: 'Blocked by Pre-Publish Quality Gate',
      explanation:
        'One or more scenes still have a missing frame, voice track, or QA warning. Fix the flagged scene in the Editor and re-compile.',
      fixAction: 'open_editor',
      fixButtonLabel: 'Open Timeline Editor to Fix Scene',
    };
  }

  if (/video|mp4|media|file|url|enotfound|404|empty buffer|download/.test(msg)) {
    return {
      category: 'missing_media',
      headline: 'Compiled MP4 master URL expired or missing',
      explanation:
        'The signed MP4 link was unavailable during upload. Fast re-compile the project MP4, then click Requeue.',
      fixAction: 're_render_mp4',
      fixButtonLabel: 'Re-Compile MP4 Master',
    };
  }

  if (/quota|rate|limit|429|timeout|temporar|network|econnreset/.test(msg)) {
    return {
      category: 'rate_limit',
      headline: 'Transient platform quota or network timeout',
      explanation:
        'The destination API temporarily throttled or timed out. Requeue now to retry cleanly with exponential backoff.',
      fixAction: 'requeue',
      fixButtonLabel: 'Retry Publish Job Now',
    };
  }

  return {
    category: 'unknown',
    headline: `${job.platform} dispatch did not complete`,
    explanation:
      job.errorMessage?.trim() ||
      'Verify your channel connection and compiled MP4 master, then requeue the job.',
    fixAction: isYoutube ? 'reconnect_youtube' : 'requeue',
    fixButtonLabel: isYoutube ? 'Check YouTube Connection' : 'Retry Publish Job',
  };
}
