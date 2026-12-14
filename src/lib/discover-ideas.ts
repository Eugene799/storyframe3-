export type DiscoverFormatType = 'short_form' | 'long_form';

export type DiscoverContentGoal = 'educate' | 'entertain' | 'promote' | 'grow_audience';

export type DiscoverEvidenceStatus =
  | 'demo_content'
  | 'popular_now'
  | 'emerging_topic'
  | 'recent'
  | 'niche_inspiration'
  | 'evergreen';

export type DiscoverProposalStatus =
  | 'active'
  | 'saved'
  | 'dismissed'
  | 'replaced'
  | 'used'
  | 'invalidated';

export type DiscoverFeedbackType =
  | 'more_like_this'
  | 'not_interested'
  | 'already_covered'
  | 'too_similar'
  | 'avoid_topic';

export interface DiscoverPreferencesInput {
  primaryNiche: string;
  subniches: string[];
  audience: string;
  region: string;
  language: string;
  preferredPlatforms: string[];
  contentGoal: DiscoverContentGoal;
  tone: string;
  shortFormDurationSec: number;
  longFormDurationSec: number;
  topicsToAvoid: string[];
}

export interface DiscoverPreferencesRecord extends DiscoverPreferencesInput {
  id: string;
  userUid: string;
  preferenceFingerprint: string;
  createdAt: string;
  updatedAt: string;
}

export interface DiscoverLongFormMeta {
  centralQuestion: string;
  viewerTakeaway: string;
  chapters: Array<{ title: string; summary: string; estimatedSec: number }>;
  researchGaps: string[];
  visualOpportunities: string[];
  extractableShortClips: Array<{ title: string; hook: string; durationSec: number }>;
  pipelineCapabilityNote: string;
}

export interface DiscoverEvidenceRefRecord {
  id: string;
  provider: string;
  sourceUrl: string | null;
  sourceIdentifier: string;
  titleOrTopic: string;
  publishedAt: string | null;
  retrievedAt: string;
  region: string;
  language: string;
  metricsJson: Record<string, unknown> | null;
  metricObservedAt: string | null;
  expiresAt: string | null;
  isDemo: boolean;
}

export interface DiscoverIdeaProposalRecord {
  id: string;
  batchId: string;
  formatType: DiscoverFormatType;
  status: DiscoverProposalStatus;
  isDemo: boolean;
  title: string;
  openingHook: string;
  originalAngle: string;
  audienceFit: string;
  suggestedDurationSec: number;
  contentGoal: DiscoverContentGoal;
  niche: string;
  region: string;
  language: string;
  videoPrompt: string;
  outline: string[];
  longFormMeta: DiscoverLongFormMeta | null;
  evidenceIds: string[];
  evidenceStatus: DiscoverEvidenceStatus;
  evidenceNote: string;
  evidenceCheckedAt: string | null;
  preferenceFingerprint: string;
  isSaved?: boolean;
  savedIdeaId?: string | null;
  linkedProjectId?: number | null;
  createdAt: string;
  updatedAt: string;
}

export interface DiscoverSavedIdeaRecord {
  id: string;
  ideaId: string;
  status: 'saved' | 'used';
  editedPrompt: string | null;
  notes: string | null;
  savedAt: string;
  updatedAt: string;
  linkedProjectId?: number | null;
  snapshot: DiscoverIdeaProposalRecord;
}

export interface DiscoverFiltersState {
  niche: string;
  duration: 'all' | 'under_60' | '60_to_180' | 'over_180';
  regionLanguage: string;
  contentGoal: 'all' | DiscoverContentGoal;
  evidenceType: 'all' | DiscoverEvidenceStatus;
}

export const DISCOVER_PLATFORM_OPTIONS = [
  'YouTube Shorts',
  'YouTube',
  'TikTok',
  'Instagram Reels',
  'LinkedIn',
] as const;

export const DISCOVER_CONTENT_GOALS: Array<{
  value: DiscoverContentGoal;
  label: string;
  description: string;
}> = [
  { value: 'educate', label: 'Educate', description: 'Teach concepts clearly with actionable takeaways' },
  { value: 'entertain', label: 'Entertain', description: 'Story-led pacing and memorable curiosity hooks' },
  { value: 'promote', label: 'Promote', description: 'Showcase products, case studies, or solutions' },
  { value: 'grow_audience', label: 'Grow audience', description: 'Broad-appeal angles designed for repeat viewers' },
];

export const DISCOVER_REGION_OPTIONS = [
  { code: 'US', label: 'United States' },
  { code: 'GB', label: 'United Kingdom' },
  { code: 'CA', label: 'Canada' },
  { code: 'AU', label: 'Australia' },
  { code: 'DE', label: 'Germany' },
  { code: 'FR', label: 'France' },
  { code: 'ES', label: 'Spain' },
  { code: 'BR', label: 'Brazil' },
  { code: 'IN', label: 'India' },
  { code: 'JP', label: 'Japan' },
] as const;

export const DISCOVER_LANGUAGE_OPTIONS = [
  { code: 'en', label: 'English' },
  { code: 'es', label: 'Spanish' },
  { code: 'fr', label: 'French' },
  { code: 'de', label: 'German' },
  { code: 'pt', label: 'Portuguese' },
  { code: 'hi', label: 'Hindi' },
  { code: 'ja', label: 'Japanese' },
] as const;

export const DISCOVER_SHORT_DURATIONS = [30, 45, 60, 90, 120, 180] as const;
export const DISCOVER_LONG_DURATIONS = [180, 300, 360, 480, 600, 900] as const;

export const DISCOVER_EVIDENCE_LABELS: Record<
  DiscoverEvidenceStatus,
  { label: string; description: string }
> = {
  demo_content: {
    label: 'Demo content',
    description: 'Phase D1 sample idea tailored to your niche profile. Live trend sources are not connected yet.',
  },
  popular_now: {
    label: 'Popular now',
    description: 'Supported by a current popularity chart or search observation.',
  },
  emerging_topic: {
    label: 'Emerging topic',
    description: 'Application-derived assessment supported by comparable observations showing measured growth (not an official YouTube metric).',
  },
  recent: {
    label: 'Recent',
    description: 'Recently published topic observed in a niche query without multi-point growth history yet.',
  },
  niche_inspiration: {
    label: 'Niche inspiration',
    description: 'Relevant creative suggestion without current trend acceleration evidence.',
  },
  evergreen: {
    label: 'Evergreen',
    description: 'Designed to stay useful well beyond a short-lived news cycle.',
  },
};

export const DEFAULT_DISCOVER_PREFERENCES: DiscoverPreferencesInput = {
  primaryNiche: 'Personal Finance',
  subniches: ['Index Investing', 'Budgeting Systems', 'Tax Efficiency'],
  audience: 'Young adults building long-term financial habits',
  region: 'US',
  language: 'en',
  preferredPlatforms: ['YouTube Shorts', 'YouTube'],
  contentGoal: 'educate',
  tone: 'Clear explanations without hype',
  shortFormDurationSec: 45,
  longFormDurationSec: 360,
  topicsToAvoid: ['Get-rich-quick claims', 'Unverified crypto tips'],
};

/**
 * Generates stable application-level IDs with entity prefixes (e.g. didea_..., dbatch_...).
 */
export function createStableDiscoverId(
  prefix:
    | 'dpref'
    | 'dbatch'
    | 'didea'
    | 'devid'
    | 'dcache'
    | 'dobs'
    | 'dfb'
    | 'dsave'
    | 'dlink'
    | 'devent'
): string {
  const bytes = new Uint8Array(8);
  if (typeof globalThis.crypto !== 'undefined' && typeof globalThis.crypto.getRandomValues === 'function') {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  const rand = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${prefix}_${rand}`;
}

/**
 * Sanitizes freeform text by removing control characters and normalizing whitespace.
 */
export function sanitizeDiscoverText(value: unknown, maxLen: number): string {
  if (typeof value !== 'string') return '';
  return value
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

/**
 * Sanitizes string lists (subniches, platforms, topics to avoid) with deduplication and max item limits.
 */
export function sanitizeDiscoverList(
  value: unknown,
  maxItems: number,
  maxItemLen: number
): string[] {
  const rawList = Array.isArray(value)
    ? value
    : typeof value === 'string'
    ? value.split(',')
    : [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of rawList) {
    const cleaned = sanitizeDiscoverText(item, maxItemLen);
    if (!cleaned) continue;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(cleaned);
    if (out.length >= maxItems) break;
  }
  return out;
}

export function validateAndNormalizePreferences(
  input: Partial<DiscoverPreferencesInput>
): { valid: true; data: DiscoverPreferencesInput } | { valid: false; error: string } {
  const primaryNiche = sanitizeDiscoverText(input.primaryNiche, 80);
  if (primaryNiche.length < 2) {
    return { valid: false, error: 'Primary niche is required (at least 2 characters).' };
  }

  const audience = sanitizeDiscoverText(input.audience, 140);
  if (audience.length < 2) {
    return { valid: false, error: 'Intended audience is required (at least 2 characters).' };
  }

  const subniches = sanitizeDiscoverList(input.subniches, 5, 48);
  const topicsToAvoid = sanitizeDiscoverList(input.topicsToAvoid, 15, 60);

  const allowedPlatforms = new Set<string>(DISCOVER_PLATFORM_OPTIONS);
  const preferredPlatforms = sanitizeDiscoverList(input.preferredPlatforms, 5, 40).filter((p) =>
    allowedPlatforms.has(p)
  );
  if (preferredPlatforms.length === 0) {
    return { valid: false, error: 'Select at least one preferred platform.' };
  }

  const allowedGoals = new Set<DiscoverContentGoal>([
    'educate',
    'entertain',
    'promote',
    'grow_audience',
  ]);
  const contentGoal: DiscoverContentGoal = allowedGoals.has(
    input.contentGoal as DiscoverContentGoal
  )
    ? (input.contentGoal as DiscoverContentGoal)
    : 'educate';

  const regionRaw = sanitizeDiscoverText(input.region || 'US', 8).toUpperCase();
  const region = /^[A-Z]{2}$/.test(regionRaw) ? regionRaw : 'US';

  const langRaw = sanitizeDiscoverText(input.language || 'en', 8).toLowerCase();
  const language = /^[a-z]{2}(-[a-z]{2})?$/.test(langRaw) ? langRaw : 'en';

  const tone = sanitizeDiscoverText(input.tone, 100) || 'Clear explanations without hype';

  const rawShort = Number(input.shortFormDurationSec);
  const shortFormDurationSec = Number.isFinite(rawShort)
    ? Math.min(180, Math.max(15, Math.round(rawShort)))
    : 45;

  const rawLong = Number(input.longFormDurationSec);
  const longFormDurationSec = Number.isFinite(rawLong)
    ? Math.min(900, Math.max(180, Math.round(rawLong)))
    : 360;

  return {
    valid: true,
    data: {
      primaryNiche,
      subniches,
      audience,
      region,
      language,
      preferredPlatforms,
      contentGoal,
      tone,
      shortFormDurationSec,
      longFormDurationSec,
      topicsToAvoid,
    },
  };
}

function fnv1a32Hex(input: string, seed: number): string {
  let h = seed >>> 0;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

/**
 * Deterministic 96-bit fingerprint of a user's discovery preferences (isomorphic Node + Browser).
 * When preferences change, this fingerprint changes so incompatible pending suggestions
 * are invalidated without affecting saved ideas.
 */
export function computePreferenceFingerprint(prefs: DiscoverPreferencesInput): string {
  const canonical = JSON.stringify({
    primaryNiche: prefs.primaryNiche.trim().toLowerCase(),
    subniches: [...prefs.subniches].map((s) => s.trim().toLowerCase()).sort(),
    audience: prefs.audience.trim().toLowerCase(),
    region: prefs.region.trim().toUpperCase(),
    language: prefs.language.trim().toLowerCase(),
    preferredPlatforms: [...prefs.preferredPlatforms].sort(),
    contentGoal: prefs.contentGoal,
    tone: prefs.tone.trim().toLowerCase(),
    shortFormDurationSec: prefs.shortFormDurationSec,
    longFormDurationSec: prefs.longFormDurationSec,
    topicsToAvoid: [...prefs.topicsToAvoid].map((s) => s.trim().toLowerCase()).sort(),
  });
  return (
    fnv1a32Hex(canonical, 0x811c9dc5) +
    fnv1a32Hex(`b:${canonical}`, 0x9e3779b1) +
    fnv1a32Hex(`c:${canonical}`, 0x85ebca6b)
  );
}

export function formatDurationLabel(seconds: number): string {
  if (seconds < 120) return `${seconds}s`;
  const mins = Math.floor(seconds / 60);
  const rem = seconds % 60;
  return rem > 0 ? `${mins}m ${rem}s` : `${mins}m`;
}

export function getRegionLabel(code: string): string {
  return DISCOVER_REGION_OPTIONS.find((r) => r.code === code)?.label || code;
}

export function getLanguageLabel(code: string): string {
  return DISCOVER_LANGUAGE_OPTIONS.find((l) => l.code === code)?.label || code;
}

export function getContentGoalLabel(goal: DiscoverContentGoal): string {
  return DISCOVER_CONTENT_GOALS.find((g) => g.value === goal)?.label || goal;
}

/**
 * Checks if a text conflicts with any topic the user explicitly chose to avoid.
 */
export function violatesTopicsToAvoid(text: string, topicsToAvoid: string[]): boolean {
  const lower = text.toLowerCase();
  return topicsToAvoid.some((topic) => {
    const cleaned = topic.trim().toLowerCase();
    return cleaned.length >= 3 && lower.includes(cleaned);
  });
}

interface DemoTemplate {
  angleKey: string;
  makeTitle: (niche: string, focus: string) => string;
  makeHook: (niche: string, focus: string, audience: string) => string;
  makeAngle: (niche: string, focus: string, tone: string) => string;
  makeOutline: (niche: string, focus: string) => string[];
  makePrompt: (prefs: DiscoverPreferencesInput, focus: string, durationSec: number) => string;
  makeLongFormMeta?: (
    prefs: DiscoverPreferencesInput,
    focus: string,
    durationSec: number
  ) => DiscoverLongFormMeta;
}

const SHORT_FORM_DEMO_TEMPLATES: DemoTemplate[] = [
  {
    angleKey: 'myth_breakdown',
    makeTitle: (niche, focus) => `The ${focus} mistake costing beginners in ${niche}`,
    makeHook: (_niche, focus, audience) => {
      const normalizedAudience = /^[A-Z][a-z]/.test(audience)
        ? audience.charAt(0).toLowerCase() + audience.slice(1)
        : audience;
      return `Most ${normalizedAudience} lose months on ${focus} because they follow one outdated rule—here is the cleaner fix.`;
    },
    makeAngle: (_niche, focus, tone) =>
      `Side-by-side comparison of the common default vs. a practical step-by-step system in ${focus}, delivered with ${tone.toLowerCase()}.`,
    makeOutline: (_niche, focus) => [
      `0–5s Hook: Name the exact friction point in ${focus} without clickbait.`,
      `5–22s Mechanism: Show the 2-variable rule that explains why the old advice breaks down.`,
      `22–38s Walkthrough: Walk through one concrete, real-world number or example.`,
      `38s–End Takeaway: One checklist item the viewer can apply today.`,
    ],
    makePrompt: (prefs, focus, durationSec) =>
      `Create a ${durationSec}-second vertical explainer about ${focus} in ${prefs.primaryNiche} for ${prefs.audience} (${getRegionLabel(prefs.region)}). Tone: ${prefs.tone}. Goal: ${getContentGoalLabel(prefs.contentGoal)}. Open with a concrete visual comparison, show clean on-screen numbers, and end with a single practical takeaway. Avoid: ${prefs.topicsToAvoid.join(', ') || 'hype or unverified claims'}.`,
  },
  {
    angleKey: 'three_step_framework',
    makeTitle: (_niche, focus) => `A 3-step checklist for ${focus} you can run in 10 minutes`,
    makeHook: (_niche, focus) =>
      `If ${focus} feels complicated, you only need three checkpoints—not a 20-tab spreadsheet.`,
    makeAngle: (niche, focus, tone) =>
      `Distills ${focus} inside ${niche} into a visual 3-step loop with ${tone.toLowerCase()}.`,
    makeOutline: (_niche, focus) => [
      `0–4s Hook: Contrast clutter vs. a 3-checkpoint frame for ${focus}.`,
      `4–20s Step 1 & 2: Define the baseline metric and the threshold trigger.`,
      `20–36s Step 3: Show how to automate or repeat the review monthly.`,
      `36s–End Closing: Prompt viewers to save the checklist for their next review.`,
    ],
    makePrompt: (prefs, focus, durationSec) =>
      `Produce a ${durationSec}-second ${prefs.preferredPlatforms[0] || 'short-form'} video teaching a 3-step checklist for ${focus} within ${prefs.primaryNiche}. Audience: ${prefs.audience}. Tone: ${prefs.tone}. Use crisp typographic cards for Steps 1, 2, and 3 with clean pacing.`,
  },
  {
    angleKey: 'before_after_case',
    makeTitle: (niche, focus) => `What changes when you simplify ${focus} in ${niche}`,
    makeHook: (_niche, focus) =>
      `Watch what happens to your weekly routine when you remove two hidden bottlenecks in ${focus}.`,
    makeAngle: (_niche, focus, tone) =>
      `Concrete before-and-after workflow teardown focused on ${focus}, keeping ${tone.toLowerCase()}.`,
    makeOutline: (_niche, focus) => [
      `0–5s Before State: Show the messy baseline workflow in ${focus}.`,
      `5–20s Bottleneck Reveal: Isolate the exact step causing friction.`,
      `20–35s After State: Demonstrate the simplified replacement structure.`,
      `35s–End Recap: Summarize the measurable time or clarity gained.`,
    ],
    makePrompt: (prefs, focus, durationSec) =>
      `Create a ${durationSec}-second before-and-after breakdown of ${focus} for ${prefs.audience}. Niche: ${prefs.primaryNiche}. Style: ${prefs.tone}. Contrast the cluttered default setup against a calm, simplified workflow with clear chapter callouts.`,
  },
  {
    angleKey: 'decision_tree',
    makeTitle: (_niche, focus) => `How to decide between the two main paths in ${focus}`,
    makeHook: (_niche, focus, audience) =>
      `Every ${audience} eventually hits this fork in ${focus}—use this 2-question test to pick cleanly.`,
    makeAngle: (niche, focus, tone) =>
      `Neutral trade-off matrix comparing Option A vs. Option B in ${focus} (${niche}) using ${tone.toLowerCase()}.`,
    makeOutline: (_niche, focus) => [
      `0–5s Hook: Present the two competing choices in ${focus}.`,
      `5–18s Option A: Who it works best for and its honest trade-off.`,
      `18–32s Option B: When to switch and what to watch out for.`,
      `32s–End Rule of Thumb: A single decision sentence viewers can remember.`,
    ],
    makePrompt: (prefs, focus, durationSec) =>
      `Generate a ${durationSec}-second comparison video for ${prefs.audience} weighing two practical paths in ${focus} (${prefs.primaryNiche}). Tone: ${prefs.tone}. Present balanced pros, trade-offs, and a clear decision rule without hype.`,
  },
  {
    angleKey: 'hidden_cost',
    makeTitle: (niche, focus) => `The quiet cost nobody measures in ${focus} (${niche})`,
    makeHook: (_niche, focus) =>
      `Most guides talk about the headline number in ${focus}, but the real drag happens one layer deeper.`,
    makeAngle: (_niche, focus, tone) =>
      `Visual diagram uncovering second-order trade-offs in ${focus}, framed with ${tone.toLowerCase()}.`,
    makeOutline: (_niche, focus) => [
      `0–4s Hook: Call out the overlooked variable in ${focus}.`,
      `4–22s Breakdown: Illustrate how small recurring friction compounds over 12 months.`,
      `22–36s Countermeasure: Show the low-effort adjustment that plugs the leak.`,
      `36s–End Action: Invite viewers to audit their own setup this week.`,
    ],
    makePrompt: (prefs, focus, durationSec) =>
      `Produce a ${durationSec}-second visual explainer uncovering an overlooked trade-off in ${focus} for ${prefs.audience} in ${getRegionLabel(prefs.region)}. Tone: ${prefs.tone}. Keep visual frames grounded, editorial, and clear.`,
  },
  {
    angleKey: 'first_30_days',
    makeTitle: (niche, focus) => `Your first 30 days getting ${focus} right in ${niche}`,
    makeHook: (_niche, focus) =>
      `If you were starting ${focus} from scratch this Monday, here is the exact 4-week order of operations.`,
    makeAngle: (_niche, focus, tone) =>
      `Week-by-week ramp plan tailored to ${focus}, paced with ${tone.toLowerCase()}.`,
    makeOutline: (_niche, focus) => [
      `0–5s Hook: Promise a calm 4-week sequence for ${focus}.`,
      `5–18s Weeks 1–2: Foundation setup and baseline tracking.`,
      `18–33s Weeks 3–4: First calibration pass and common traps to skip.`,
      `33s–End Next Step: Suggest the single habit to lock in by Day 30.`,
    ],
    makePrompt: (prefs, focus, durationSec) =>
      `Build a ${durationSec}-second 4-week starter roadmap for ${focus} in ${prefs.primaryNiche}, tailored to ${prefs.audience}. Tone: ${prefs.tone}. Highlight Week 1 through Week 4 on a clean visual timeline.`,
  },
  {
    angleKey: 'faq_rapid_fire',
    makeTitle: (_niche, focus) => `Three honest answers to the most common ${focus} questions`,
    makeHook: (_niche, focus) =>
      `Three questions beginners ask about ${focus}—answered plainly without filler.`,
    makeAngle: (niche, focus, tone) =>
      `Rapid, structured Q&A covering essential friction points in ${focus} (${niche}) with ${tone.toLowerCase()}.`,
    makeOutline: (_niche, focus) => [
      `0–4s Intro: Frame the 3 questions on ${focus}.`,
      `4–28s Q1–Q3: Tight 8-second answers paired with visual callouts.`,
      `28s–End Close: Ask which follow-up question deserves a dedicated deep dive.`,
    ],
    makePrompt: (prefs, focus, durationSec) =>
      `Create a ${durationSec}-second structured Q&A answering three foundational questions about ${focus} in ${prefs.primaryNiche} for ${prefs.audience}. Tone: ${prefs.tone}. Use clean numbered question overlays.`,
  },
];

const LONG_FORM_DEMO_TEMPLATES: DemoTemplate[] = [
  {
    angleKey: 'complete_system_guide',
    makeTitle: (niche, focus) => `The practical ${focus} playbook for ${niche} (step-by-step)`,
    makeHook: (_niche, focus, audience) =>
      `Instead of piecing together conflicting clips on ${focus}, this walkthrough builds one durable system from start to finish for ${audience}.`,
    makeAngle: (_niche, focus, tone) =>
      `Chapter-by-chapter deep dive that connects foundational principles to a working ${focus} blueprint, presented with ${tone.toLowerCase()}.`,
    makeOutline: (_niche, focus) => [
      `Chapter 1: Why most ${focus} setups break under real-world pressure`,
      `Chapter 2: The core 3-part architecture and key trade-offs`,
      `Chapter 3: Live worked example with realistic assumptions`,
      `Chapter 4: Quarterly maintenance checklist and error recovery`,
    ],
    makePrompt: (prefs, focus, durationSec) =>
      `Create a ${formatDurationLabel(durationSec)} widescreen chapter-based explainer on ${focus} within ${prefs.primaryNiche} for ${prefs.audience} (${getRegionLabel(prefs.region)}). Tone: ${prefs.tone}. Goal: ${getContentGoalLabel(prefs.contentGoal)}. Include clear chapter dividers, grounded examples, and explicit verification notes where numbers depend on individual circumstances.`,
    makeLongFormMeta: (prefs, focus, durationSec) => {
      const chSec = Math.round(durationSec / 4);
      return {
        centralQuestion: `How can ${prefs.audience} build a dependable ${focus} system without unnecessary complexity?`,
        viewerTakeaway: `A reusable 4-chapter framework and quarterly review checklist for ${focus}.`,
        chapters: [
          { title: '1. The Baseline Problem', summary: `Map the common failure modes in ${focus}.`, estimatedSec: chSec },
          { title: '2. Core Architecture', summary: `Explain the three levers that drive 80% of outcomes.`, estimatedSec: chSec },
          { title: '3. Worked Scenario', summary: `Walk through an illustrative case study step by step.`, estimatedSec: chSec },
          { title: '4. Maintenance & Edge Cases', summary: `Show how to review, adjust, and avoid common pitfalls.`, estimatedSec: durationSec - chSec * 3 },
        ],
        researchGaps: [
          `Verify current ${getRegionLabel(prefs.region)} rules, thresholds, or benchmark figures before recording.`,
          `Confirm all worked-example numbers are labeled as illustrative unless backed by primary citations.`,
        ],
        visualOpportunities: [
          `Clean chapter title cards with timeline progress indicator`,
          `Side-by-side diagram comparing reactive vs. structured ${focus} workflow`,
          `Annotated summary checklist card at the final chapter`,
        ],
        extractableShortClips: [
          {
            title: `Why most ${focus} plans stall in Week 3`,
            hook: `Here is the exact bottleneck from Chapter 1 that trips up beginners.`,
            durationSec: prefs.shortFormDurationSec,
          },
          {
            title: `The 2-minute quarterly ${focus} checkup`,
            hook: `Skip daily micromanagement—run this quarterly check instead.`,
            durationSec: prefs.shortFormDurationSec,
          },
        ],
        pipelineCapabilityNote:
          'Long-form planning, chapter outlines, and multi-scene storyboards are supported up to 15 minutes; full multi-scene video rendering scales per scene and should be reviewed by chapter before export.',
      };
    },
  },
  {
    angleKey: 'head_to_head_comparison',
    makeTitle: (niche, focus) => `Comparing the 3 main approaches to ${focus} in ${niche}`,
    makeHook: (_niche, focus) =>
      `Every strategy in ${focus} optimizes for a different constraint—here is an honest side-by-side test so you pick the right one first.`,
    makeAngle: (_niche, focus, tone) =>
      `Criteria-based comparison evaluating Beginner, Balanced, and Advanced paths in ${focus} using ${tone.toLowerCase()}.`,
    makeOutline: (_niche, focus) => [
      `Chapter 1: Defining the 4 evaluation criteria for ${focus}`,
      `Chapter 2: Approach A (Low-maintenance default) — strengths & limits`,
      `Chapter 3: Approach B vs. C (Active optimization vs. hybrid)`,
      `Chapter 4: Decision matrix by life stage and risk tolerance`,
    ],
    makePrompt: (prefs, focus, durationSec) =>
      `Develop a ${formatDurationLabel(durationSec)} comparison documentary examining three distinct approaches to ${focus} in ${prefs.primaryNiche} for ${prefs.audience}. Tone: ${prefs.tone}. Use transparent evaluation criteria and neutral trade-off tables.`,
    makeLongFormMeta: (prefs, focus, durationSec) => {
      const chSec = Math.round(durationSec / 4);
      return {
        centralQuestion: `Which ${focus} approach best fits different constraints for ${prefs.audience}?`,
        viewerTakeaway: `A 4-criterion comparison table to choose a sustainable approach without second-guessing.`,
        chapters: [
          { title: '1. Evaluation Criteria', summary: `Set clear metrics: effort, cost, flexibility, and downside risk.`, estimatedSec: chSec },
          { title: '2. The Simple Default', summary: `Deep dive into the lowest-friction option.`, estimatedSec: chSec },
          { title: '3. Hybrid & Advanced Paths', summary: `Where extra control helps and where it backfires.`, estimatedSec: chSec },
          { title: '4. Choosing Your Track', summary: `Match each viewer profile to a clear starting move.`, estimatedSec: durationSec - chSec * 3 },
        ],
        researchGaps: [
          `Gather primary fee/time comparisons for ${getRegionLabel(prefs.region)} before finalizing narration.`,
          `Review disclaimers required for ${prefs.primaryNiche} educational content.`,
        ],
        visualOpportunities: [
          `4-row comparison matrix revealed progressively across Chapters 2–4`,
          `Editorial B-roll transitions separating each approach`,
        ],
        extractableShortClips: [
          {
            title: `When the simple ${focus} option beats the advanced one`,
            hook: `More complexity rarely pays off in ${focus} until you cross this threshold.`,
            durationSec: prefs.shortFormDurationSec,
          },
          {
            title: `The 4-point scorecard for choosing your ${focus} setup`,
            hook: `Score any ${focus} method against these four questions before committing.`,
            durationSec: prefs.shortFormDurationSec,
          },
        ],
        pipelineCapabilityNote:
          'Long-form planning, chapter outlines, and multi-scene storyboards are supported up to 15 minutes; full multi-scene video rendering scales per scene and should be reviewed by chapter before export.',
      };
    },
  },
  {
    angleKey: 'case_study_deconstruction',
    makeTitle: (niche, focus) => `Inside a realistic ${focus} turnaround: what actually mattered`,
    makeHook: (_niche, focus, audience) =>
      `Most stories about ${focus} skip the boring middle—let us trace a realistic 12-month progression built for ${audience}.`,
    makeAngle: (niche, focus, tone) =>
      `Documentary-style timeline dissecting realistic milestones and setbacks in ${focus} (${niche}) with ${tone.toLowerCase()}.`,
    makeOutline: (_niche, focus) => [
      `Chapter 1: Month 1 audit — uncovering the real baseline in ${focus}`,
      `Chapter 2: Months 2–4 — the first structural changes that stuck`,
      `Chapter 3: Months 5–9 — handling a realistic setback without quitting`,
      `Chapter 4: Month 12 review — lessons transferable to any viewer`,
    ],
    makePrompt: (prefs, focus, durationSec) =>
      `Write a ${formatDurationLabel(durationSec)} narrative case-study walkthrough tracing a realistic 12-month ${focus} progression in ${prefs.primaryNiche} for ${prefs.audience}. Tone: ${prefs.tone}. Clearly mark illustrative scenarios and highlight practical decision checkpoints.`,
    makeLongFormMeta: (prefs, focus, durationSec) => {
      const chSec = Math.round(durationSec / 4);
      return {
        centralQuestion: `What realistic sequence of decisions actually moves the needle in ${focus} over 12 months?`,
        viewerTakeaway: `Realistic pacing expectations and a concrete milestone cadence viewers can adapt.`,
        chapters: [
          { title: '1. The Honest Audit', summary: `Establish starting constraints and remove guesswork.`, estimatedSec: chSec },
          { title: '2. Early Wins That Stick', summary: `Focus on high-leverage habits first.`, estimatedSec: chSec },
          { title: '3. Navigating Friction', summary: `How to recover cleanly when plans slip mid-year.`, estimatedSec: chSec },
          { title: '4. One-Year Debrief', summary: `Extract the repeatable rules from the case study.`, estimatedSec: durationSec - chSec * 3 },
        ],
        researchGaps: [
          `Clearly disclose whether the case study is composite/illustrative or sourced from a verified interview.`,
        ],
        visualOpportunities: [
          `12-month horizontal progress bar anchored across chapters`,
          `Minimalist milestone cards with subtle camera push-in`,
        ],
        extractableShortClips: [
          {
            title: `What to audit first in ${focus} (Month 1)`,
            hook: `Before changing anything in ${focus}, map these three baseline numbers.`,
            durationSec: prefs.shortFormDurationSec,
          },
          {
            title: `How to recover when your ${focus} plan slips`,
            hook: `Missing one month does not ruin your ${focus} system—here is the reset protocol.`,
            durationSec: prefs.shortFormDurationSec,
          },
        ],
        pipelineCapabilityNote:
          'Long-form planning, chapter outlines, and multi-scene storyboards are supported up to 15 minutes; full multi-scene video rendering scales per scene and should be reviewed by chapter before export.',
      };
    },
  },
  {
    angleKey: 'myths_vs_evidence',
    makeTitle: (niche, focus) => `5 widely repeated ${focus} rules tested against real-world math`,
    makeHook: (_niche, focus) =>
      `Five rules of thumb in ${focus} get repeated everywhere—let us check where each one holds up and where it falls short.`,
    makeAngle: (niche, focus, tone) =>
      `Calm, evidence-minded audit of conventional wisdom in ${niche} (${focus}) delivered with ${tone.toLowerCase()}.`,
    makeOutline: (_niche, focus) => [
      `Chapter 1: Why rules of thumb in ${focus} age out over time`,
      `Chapter 2: Rules 1 & 2 — where the math still works`,
      `Chapter 3: Rules 3 & 4 — hidden edge cases to watch`,
      `Chapter 4: Rule 5 & a modernized replacement checklist`,
    ],
    makePrompt: (prefs, focus, durationSec) =>
      `Create a ${formatDurationLabel(durationSec)} analytical video testing five conventional rules in ${focus} (${prefs.primaryNiche}) for ${prefs.audience}. Tone: ${prefs.tone}. Present balanced nuance rather than clickbait outrage.`,
    makeLongFormMeta: (prefs, focus, durationSec) => {
      const chSec = Math.round(durationSec / 4);
      return {
        centralQuestion: `Which popular ${focus} rules still hold up for ${prefs.audience} today, and which need updating?`,
        viewerTakeaway: `Clarity on when classic advice applies and when to adjust for modern constraints.`,
        chapters: [
          { title: '1. Why Rules Drift', summary: `Context behind classic ${focus} shortcuts.`, estimatedSec: chSec },
          { title: '2. Rules That Hold Up', summary: `Break down two principles backed by durable math.`, estimatedSec: chSec },
          { title: '3. Rules With Edge Cases', summary: `Identify where generic advice misleads.`, estimatedSec: chSec },
          { title: '4. Updated Framework', summary: `Provide a cleaner modern heuristic.`, estimatedSec: durationSec - chSec * 3 },
        ],
        researchGaps: [
          `Cite authoritative primary sources for every historical benchmark mentioned in Chapters 2–3.`,
        ],
        visualOpportunities: [
          `Split-screen rule statement vs. boundary condition diagram`,
          `Clean verdict cards (Holds up / Depends / Needs update)`,
        ],
        extractableShortClips: [
          {
            title: `One classic ${focus} rule that needs a modern update`,
            hook: `This famous ${focus} rule was written for a different era—here is the updated threshold.`,
            durationSec: prefs.shortFormDurationSec,
          },
        ],
        pipelineCapabilityNote:
          'Long-form planning, chapter outlines, and multi-scene storyboards are supported up to 15 minutes; full multi-scene video rendering scales per scene and should be reviewed by chapter before export.',
      };
    },
  },
];

/**
 * Generates clearly labeled Phase D1 demo proposals tailored to the user's preferences.
 * Never fabricates live trend claims, rankings, view counts, or external timestamps.
 */
export function buildPhaseD1DemoProposals(params: {
  prefs: DiscoverPreferencesInput;
  batchId: string;
  formatType: DiscoverFormatType;
  count?: number;
  offset?: number;
  excludeTitles?: string[];
  focusSubniche?: string;
}): DiscoverIdeaProposalRecord[] {
  const { prefs, batchId, formatType } = params;
  const count = params.count ?? (formatType === 'short_form' ? 4 : 3);
  const offset = params.offset ?? 0;
  const excluded = new Set((params.excludeTitles || []).map((t) => t.trim().toLowerCase()));
  const fingerprint = computePreferenceFingerprint(prefs);
  const templates =
    formatType === 'short_form' ? SHORT_FORM_DEMO_TEMPLATES : LONG_FORM_DEMO_TEMPLATES;
  const durationSec =
    formatType === 'short_form' ? prefs.shortFormDurationSec : prefs.longFormDurationSec;
  const focusPool =
    params.focusSubniche && params.focusSubniche.trim()
      ? [params.focusSubniche.trim(), ...prefs.subniches, prefs.primaryNiche]
      : prefs.subniches.length > 0
      ? [...prefs.subniches, prefs.primaryNiche]
      : [prefs.primaryNiche];

  const nowIso = new Date().toISOString();
  const results: DiscoverIdeaProposalRecord[] = [];

  for (let i = 0; i < templates.length * 2 && results.length < count; i++) {
    const template = templates[(i + offset) % templates.length];
    const focus = focusPool[(i + offset) % focusPool.length];
    const title = template.makeTitle(prefs.primaryNiche, focus);

    if (excluded.has(title.toLowerCase())) continue;
    if (violatesTopicsToAvoid(`${title} ${focus}`, prefs.topicsToAvoid)) continue;

    excluded.add(title.toLowerCase());

    results.push({
      id: createStableDiscoverId('didea'),
      batchId,
      formatType,
      status: 'active',
      isDemo: true,
      title,
      openingHook: template.makeHook(prefs.primaryNiche, focus, prefs.audience),
      originalAngle: template.makeAngle(prefs.primaryNiche, focus, prefs.tone),
      audienceFit: `Built for ${prefs.audience} in ${getRegionLabel(prefs.region)} (${getLanguageLabel(prefs.language)}) with a "${prefs.tone}" voice.`,
      suggestedDurationSec: durationSec,
      contentGoal: prefs.contentGoal,
      niche: focus,
      region: prefs.region,
      language: prefs.language,
      videoPrompt: template.makePrompt(prefs, focus, durationSec),
      outline: template.makeOutline(prefs.primaryNiche, focus),
      longFormMeta: template.makeLongFormMeta
        ? template.makeLongFormMeta(prefs, focus, durationSec)
        : null,
      evidenceIds: [],
      evidenceStatus: 'demo_content',
      evidenceNote:
        'Demo content (Phase D1) — customized from your niche profile. Live trend sources are not connected yet.',
      evidenceCheckedAt: null,
      preferenceFingerprint: fingerprint,
      isSaved: false,
      savedIdeaId: null,
      linkedProjectId: null,
      createdAt: nowIso,
      updatedAt: nowIso,
    });
  }

  return results;
}

/**
 * Filters discovery proposals by Niche, Duration, Region/Language, Content Goal, and Evidence Type.
 */
export function filterDiscoverProposals(
  proposals: DiscoverIdeaProposalRecord[],
  filters: DiscoverFiltersState
): DiscoverIdeaProposalRecord[] {
  return proposals.filter((item) => {
    if (filters.niche && filters.niche !== 'all') {
      if (item.niche.toLowerCase() !== filters.niche.toLowerCase()) return false;
    }
    if (filters.duration !== 'all') {
      if (filters.duration === 'under_60' && item.suggestedDurationSec >= 60) return false;
      if (
        filters.duration === '60_to_180' &&
        (item.suggestedDurationSec < 60 || item.suggestedDurationSec > 180)
      ) {
        return false;
      }
      if (filters.duration === 'over_180' && item.suggestedDurationSec <= 180) return false;
    }
    if (filters.regionLanguage && filters.regionLanguage !== 'all') {
      const key = `${item.region}/${item.language}`;
      if (key !== filters.regionLanguage) return false;
    }
    if (filters.contentGoal !== 'all' && item.contentGoal !== filters.contentGoal) {
      return false;
    }
    if (filters.evidenceType !== 'all' && item.evidenceStatus !== filters.evidenceType) {
      return false;
    }
    return true;
  });
}

// ============================================================================
// PHASE D6 — TRANSPARENT IDEA-MATCH SCORE & PRODUCT EVENT TYPES
// ============================================================================

export type DiscoverProductEventType =
  | 'idea_viewed'
  | 'idea_saved'
  | 'idea_dismissed'
  | 'idea_used'
  | 'project_completed';

export const DISCOVER_PRODUCT_EVENT_TYPES: readonly DiscoverProductEventType[] = [
  'idea_viewed',
  'idea_saved',
  'idea_dismissed',
  'idea_used',
  'project_completed',
] as const;

export interface DiscoverIdeaMatchComponent {
  key: 'niche_alignment' | 'goal_and_duration' | 'evidence_grounding' | 'prompt_clarity';
  label: string;
  points: number;
  maxPoints: number;
  explanation: string;
}

export interface DiscoverIdeaMatchBreakdown {
  score: number; // 0..100
  label: 'Strong profile fit' | 'Good profile fit' | 'Exploratory fit';
  components: DiscoverIdeaMatchComponent[];
  limitationNote: string;
}

/**
 * Computes a transparent, deterministic Idea-Match Score (0–100) from the user's saved niche
 * profile and available evidence state.
 *
 * Strictly NOT a "viral score": explains every component and explicitly discloses that this
 * internal heuristic cannot predict views, virality, watch time, or revenue.
 */
export function computeDiscoverIdeaMatchScore(
  idea: Pick<
    DiscoverIdeaProposalRecord,
    | 'title'
    | 'openingHook'
    | 'originalAngle'
    | 'audienceFit'
    | 'niche'
    | 'contentGoal'
    | 'suggestedDurationSec'
    | 'formatType'
    | 'videoPrompt'
    | 'outline'
    | 'evidenceStatus'
    | 'evidenceIds'
    | 'isDemo'
    | 'region'
    | 'language'
  >,
  prefs: Pick<
    DiscoverPreferencesInput,
    | 'primaryNiche'
    | 'subniches'
    | 'contentGoal'
    | 'shortFormDurationSec'
    | 'longFormDurationSec'
    | 'region'
    | 'language'
    | 'topicsToAvoid'
  >
): DiscoverIdeaMatchBreakdown {
  const combinedText = `${idea.title} ${idea.openingHook} ${idea.originalAngle} ${idea.niche} ${idea.audienceFit}`.toLowerCase();

  // 1. Niche & subniche alignment (0–30 pts)
  const primaryTokens = prefs.primaryNiche
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length >= 3);
  const subnicheMatches = prefs.subniches.filter((sub) =>
    combinedText.includes(sub.toLowerCase())
  );
  const primaryMatchRatio =
    primaryTokens.length > 0
      ? primaryTokens.filter((t) => combinedText.includes(t)).length / primaryTokens.length
      : 0;
  let nichePoints = Math.round(primaryMatchRatio * 20);
  if (subnicheMatches.length > 0) nichePoints += 10;
  else if (idea.niche.toLowerCase() === prefs.primaryNiche.toLowerCase()) nichePoints += 6;
  if (violatesTopicsToAvoid(combinedText, prefs.topicsToAvoid)) {
    nichePoints = 0;
  }
  nichePoints = Math.max(0, Math.min(30, nichePoints));

  // 2. Goal, duration & locale fit (0–25 pts)
  let goalDurPoints = 0;
  if (idea.contentGoal === prefs.contentGoal) goalDurPoints += 10;
  else goalDurPoints += 4;
  const targetDur =
    idea.formatType === 'long_form' ? prefs.longFormDurationSec : prefs.shortFormDurationSec;
  const durDeltaRatio = targetDur > 0 ? Math.abs(idea.suggestedDurationSec - targetDur) / targetDur : 1;
  if (durDeltaRatio <= 0.2) goalDurPoints += 10;
  else if (durDeltaRatio <= 0.5) goalDurPoints += 6;
  else goalDurPoints += 2;
  if (idea.region === prefs.region && idea.language === prefs.language) goalDurPoints += 5;
  goalDurPoints = Math.max(0, Math.min(25, goalDurPoints));

  // 3. Evidence grounding (0–25 pts) — strictly honest about demo vs niche inspiration vs live YouTube evidence
  let evidencePoints = 8;
  let evidenceExplanation = 'Starter demo template — no live YouTube evidence linked yet.';
  if (!idea.isDemo) {
    if (idea.evidenceStatus === 'emerging_topic' && idea.evidenceIds.length > 0) {
      evidencePoints = 25;
      evidenceExplanation = `Grounded in ${idea.evidenceIds.length} public YouTube record(s) with multi-observation growth history.`;
    } else if (idea.evidenceStatus === 'popular_now' && idea.evidenceIds.length > 0) {
      evidencePoints = 22;
      evidenceExplanation = `Grounded in ${idea.evidenceIds.length} current public YouTube record(s) (popularity signal, not guaranteed growth).`;
    } else if (idea.evidenceStatus === 'evergreen') {
      evidencePoints = 15;
      evidenceExplanation = 'Evergreen concept designed to remain useful without depending on a current trend spike.';
    } else {
      evidencePoints = 14;
      evidenceExplanation = 'Niche inspiration generated from your profile without current live trend evidence.';
    }
  }

  // 4. Prompt & outline completeness (0–20 pts)
  let clarityPoints = 0;
  if (idea.openingHook.trim().length >= 20) clarityPoints += 6;
  if (idea.videoPrompt.trim().length >= 60) clarityPoints += 7;
  if (idea.outline.length >= 3) clarityPoints += 7;
  else if (idea.outline.length >= 1) clarityPoints += 3;
  clarityPoints = Math.max(0, Math.min(20, clarityPoints));

  const score = Math.max(0, Math.min(100, nichePoints + goalDurPoints + evidencePoints + clarityPoints));
  const label: DiscoverIdeaMatchBreakdown['label'] =
    score >= 80 ? 'Strong profile fit' : score >= 60 ? 'Good profile fit' : 'Exploratory fit';

  return {
    score,
    label,
    components: [
      {
        key: 'niche_alignment',
        label: 'Niche & subniche alignment',
        points: nichePoints,
        maxPoints: 30,
        explanation:
          subnicheMatches.length > 0
            ? `Matches "${prefs.primaryNiche}" and subniche(s): ${subnicheMatches.slice(0, 2).join(', ')}.`
            : `Aligned to primary niche "${prefs.primaryNiche}" with exclusions respected.`,
      },
      {
        key: 'goal_and_duration',
        label: 'Goal, length & locale fit',
        points: goalDurPoints,
        maxPoints: 25,
        explanation: `Compared against ${getContentGoalLabel(prefs.contentGoal)} goal, ${formatDurationLabel(targetDur)} target, and ${prefs.region}/${prefs.language}.`,
      },
      {
        key: 'evidence_grounding',
        label: 'Evidence grounding',
        points: evidencePoints,
        maxPoints: 25,
        explanation: evidenceExplanation,
      },
      {
        key: 'prompt_clarity',
        label: 'Hook, outline & prompt readiness',
        points: clarityPoints,
        maxPoints: 20,
        explanation: `${idea.outline.length} outline beat${idea.outline.length === 1 ? '' : 's'} and editable production prompt ready for handoff.`,
      },
    ],
    limitationNote:
      'Internal idea-match score only: it measures alignment with your saved profile and available YouTube signals. It is NOT a viral score and does NOT predict views, watch time, or revenue.',
  };
}

