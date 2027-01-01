import { and, desc, eq, gt, inArray, isNull, lt, ne, notInArray, sql } from 'drizzle-orm';
import { db } from '../db/index.ts';
import {
  discoverPreferences,
  discoverIdeaBatches,
  discoverIdeaProposals,
  discoverIdeaFeedback,
  discoverSavedIdeas,
  discoverProjectLinks,
  discoverEvidenceReferences,
  discoverProductEvents,
  providerUsage,
} from '../db/schema.ts';
import {
  type DiscoverPreferencesInput,
  type DiscoverPreferencesRecord,
  type DiscoverIdeaProposalRecord,
  type DiscoverSavedIdeaRecord,
  type DiscoverFormatType,
  type DiscoverContentGoal,
  type DiscoverEvidenceStatus,
  type DiscoverProposalStatus,
  type DiscoverFeedbackType,
  type DiscoverLongFormMeta,
  type DiscoverProductEventType,
  DEFAULT_DISCOVER_PREFERENCES,
  createStableDiscoverId,
  computePreferenceFingerprint,
  validateAndNormalizePreferences,
  buildPhaseD1DemoProposals,
  sanitizeDiscoverText,
} from './discover-ideas.ts';
import {
  getCachedTrendEvidenceForUser,
  purgeExpiredPublicYouTubeEvidence,
  type DiscoverTrendEvidencePayload,
} from './discover-evidence-repository.ts';
import { auditYouTubeRetentionCompliance } from './discover-security.ts';
import { getServerEnvConfig } from './env-config.ts';
import {
  computeTrendExhaustionStatus,
  generateDiscoverIdeasWithOllama,
  type EvidenceBasisMode,
  type GenerateDiscoverIdeasResult,
} from './discover-ollama-generator.ts';
import { isValidDiscoverIdeaId } from './discover-handoff.ts';

type DbTransaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

/**
 * Runs a PostgreSQL transaction scoped to the authenticated user's UID via
 * `set_config('app.current_user_uid', userUid, true)`, activating Row-Level Security
 * policies at the database engine level for every query in the transaction.
 */
export async function withDiscoverUserRls<T>(
  userUid: string,
  fn: (tx: DbTransaction) => Promise<T>
): Promise<T> {
  if (!userUid || userUid.trim().length < 2) {
    throw new Error('Authenticated user UID is required for discovery database access.');
  }
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT set_config('app.current_user_uid', ${userUid}, true)`);
    return fn(tx);
  });
}

function mapPrefRow(row: typeof discoverPreferences.$inferSelect): DiscoverPreferencesRecord {
  return {
    id: row.id,
    userUid: row.userUid,
    primaryNiche: row.primaryNiche,
    subniches: Array.isArray(row.subnichesJson) ? row.subnichesJson : [],
    audience: row.audience,
    region: row.region,
    language: row.language,
    preferredPlatforms: Array.isArray(row.preferredPlatformsJson)
      ? row.preferredPlatformsJson
      : ['YouTube Shorts', 'YouTube'],
    contentGoal: (row.contentGoal as DiscoverContentGoal) || 'educate',
    tone: row.tone,
    shortFormDurationSec: row.shortFormDurationSec,
    longFormDurationSec: row.longFormDurationSec,
    topicsToAvoid: Array.isArray(row.topicsToAvoidJson) ? row.topicsToAvoidJson : [],
    preferenceFingerprint: row.preferenceFingerprint,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function mapProposalRow(
  row: typeof discoverIdeaProposals.$inferSelect,
  savedMap?: Map<string, typeof discoverSavedIdeas.$inferSelect>,
  projectLinkMap?: Map<string, number | null>
): DiscoverIdeaProposalRecord {
  const saved = savedMap?.get(row.id);
  return {
    id: row.id,
    batchId: row.batchId,
    formatType: (row.formatType as DiscoverFormatType) || 'short_form',
    status: (row.status as DiscoverProposalStatus) || 'active',
    isDemo: row.isDemo,
    title: row.title,
    openingHook: row.openingHook,
    originalAngle: row.originalAngle,
    audienceFit: row.audienceFit,
    suggestedDurationSec: row.suggestedDurationSec,
    contentGoal: (row.contentGoal as DiscoverContentGoal) || 'educate',
    niche: row.niche,
    region: row.region,
    language: row.language,
    videoPrompt: saved?.editedPrompt || row.videoPrompt,
    outline: Array.isArray(row.outlineJson) ? row.outlineJson : [],
    longFormMeta: (row.longFormMetaJson as DiscoverLongFormMeta | null) || null,
    evidenceIds: Array.isArray(row.evidenceIdsJson) ? row.evidenceIdsJson : [],
    evidenceStatus: (row.evidenceStatus as DiscoverEvidenceStatus) || 'demo_content',
    evidenceNote: row.evidenceNote,
    evidenceCheckedAt: row.evidenceCheckedAt ? row.evidenceCheckedAt.toISOString() : null,
    preferenceFingerprint: row.preferenceFingerprint,
    isSaved: Boolean(saved),
    savedIdeaId: saved?.id || null,
    linkedProjectId: projectLinkMap?.get(row.id) ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

async function seedDemoBatchesForFormat(
  tx: DbTransaction,
  userUid: string,
  prefs: DiscoverPreferencesRecord,
  formatType: DiscoverFormatType,
  options?: { count?: number; offset?: number; excludeTitles?: string[]; focusSubniche?: string }
) {
  const batchId = createStableDiscoverId('dbatch');
  await tx.insert(discoverIdeaBatches).values({
    id: batchId,
    userUid,
    formatType,
    preferenceFingerprint: prefs.preferenceFingerprint,
    status: 'active',
    isDemo: true,
    evidenceFreshnessLabel: 'demo_content',
    evidenceCheckedAt: null,
  });

  const demoProposals = buildPhaseD1DemoProposals({
    prefs,
    batchId,
    formatType,
    count: options?.count ?? (formatType === 'short_form' ? 4 : 3),
    offset: options?.offset ?? 0,
    excludeTitles: options?.excludeTitles,
    focusSubniche: options?.focusSubniche,
  });

  if (demoProposals.length > 0) {
    await tx.insert(discoverIdeaProposals).values(
      demoProposals.map((p) => ({
        id: p.id,
        batchId: p.batchId,
        userUid,
        formatType: p.formatType,
        status: 'active',
        isDemo: true,
        title: p.title,
        openingHook: p.openingHook,
        originalAngle: p.originalAngle,
        audienceFit: p.audienceFit,
        suggestedDurationSec: p.suggestedDurationSec,
        contentGoal: p.contentGoal,
        niche: p.niche,
        region: p.region,
        language: p.language,
        videoPrompt: p.videoPrompt,
        outlineJson: p.outline,
        longFormMetaJson: p.longFormMeta,
        evidenceIdsJson: [],
        evidenceStatus: 'demo_content',
        evidenceNote: p.evidenceNote,
        evidenceCheckedAt: null,
        preferenceFingerprint: p.preferenceFingerprint,
      }))
    );
  }

  return demoProposals;
}

export interface DiscoverBatchProvenance {
  batchId: string;
  formatType: DiscoverFormatType;
  isDemo: boolean;
  evidenceFreshnessLabel: string;
  evidenceCheckedAt: string | null;
  createdAt: string;
}

export interface DiscoverWorkspacePayload {
  preferences: DiscoverPreferencesRecord;
  hasCustomPreferences: boolean;
  shortFormProposals: DiscoverIdeaProposalRecord[];
  longFormProposals: DiscoverIdeaProposalRecord[];
  savedIdeas: DiscoverSavedIdeaRecord[];
  latestBatches: {
    shortForm: DiscoverBatchProvenance | null;
    longForm: DiscoverBatchProvenance | null;
  };
  dismissedCount: number;
  invalidatedCount: number;
  phaseNotice: string;
}

/**
 * Loads the complete Discover Ideas workspace for a user under strict PostgreSQL RLS.
 * On first visit, initializes default preferences and clearly labeled Phase D1 demo cards.
 */
export async function getDiscoverWorkspaceForUser(
  userUid: string
): Promise<DiscoverWorkspacePayload> {
  return withDiscoverUserRls(userUid, async (tx) => {
    const existingPrefs = await tx
      .select()
      .from(discoverPreferences)
      .where(eq(discoverPreferences.userUid, userUid))
      .limit(1);

    let prefRow = existingPrefs[0];
    let hasCustomPreferences = Boolean(prefRow);

    if (!prefRow) {
      const fp = computePreferenceFingerprint(DEFAULT_DISCOVER_PREFERENCES);
      const [inserted] = await tx
        .insert(discoverPreferences)
        .values({
          id: createStableDiscoverId('dpref'),
          userUid,
          primaryNiche: DEFAULT_DISCOVER_PREFERENCES.primaryNiche,
          subnichesJson: DEFAULT_DISCOVER_PREFERENCES.subniches,
          audience: DEFAULT_DISCOVER_PREFERENCES.audience,
          region: DEFAULT_DISCOVER_PREFERENCES.region,
          language: DEFAULT_DISCOVER_PREFERENCES.language,
          preferredPlatformsJson: DEFAULT_DISCOVER_PREFERENCES.preferredPlatforms,
          contentGoal: DEFAULT_DISCOVER_PREFERENCES.contentGoal,
          tone: DEFAULT_DISCOVER_PREFERENCES.tone,
          shortFormDurationSec: DEFAULT_DISCOVER_PREFERENCES.shortFormDurationSec,
          longFormDurationSec: DEFAULT_DISCOVER_PREFERENCES.longFormDurationSec,
          topicsToAvoidJson: DEFAULT_DISCOVER_PREFERENCES.topicsToAvoid,
          preferenceFingerprint: fp,
        })
        .returning();
      prefRow = inserted;
      hasCustomPreferences = false;
    }

    const prefs = mapPrefRow(prefRow);

    // Check if the user has any batches for the current preference fingerprint
    const currentBatches = await tx
      .select()
      .from(discoverIdeaBatches)
      .where(
        and(
          eq(discoverIdeaBatches.userUid, userUid),
          eq(discoverIdeaBatches.preferenceFingerprint, prefs.preferenceFingerprint),
          eq(discoverIdeaBatches.status, 'active')
        )
      );

    const hasShortBatch = currentBatches.some((b) => b.formatType === 'short_form');
    const hasLongBatch = currentBatches.some((b) => b.formatType === 'long_form');

    if (!hasShortBatch) {
      await seedDemoBatchesForFormat(tx, userUid, prefs, 'short_form', { count: 4, offset: 0 });
    }
    if (!hasLongBatch) {
      await seedDemoBatchesForFormat(tx, userUid, prefs, 'long_form', { count: 3, offset: 0 });
    }

    const allProposals = await tx
      .select()
      .from(discoverIdeaProposals)
      .where(eq(discoverIdeaProposals.userUid, userUid))
      .orderBy(desc(discoverIdeaProposals.createdAt))
      .limit(120);

    const savedRows = await tx
      .select()
      .from(discoverSavedIdeas)
      .where(eq(discoverSavedIdeas.userUid, userUid))
      .orderBy(desc(discoverSavedIdeas.savedAt))
      .limit(100);

    const linkRows = await tx
      .select()
      .from(discoverProjectLinks)
      .where(eq(discoverProjectLinks.userUid, userUid))
      .orderBy(desc(discoverProjectLinks.createdAt))
      .limit(100);

    const savedMap = new Map<string, typeof discoverSavedIdeas.$inferSelect>();
    for (const s of savedRows) {
      savedMap.set(s.ideaId, s);
    }

    const projectLinkMap = new Map<string, number | null>();
    for (const l of linkRows) {
      if (!projectLinkMap.has(l.ideaId)) {
        projectLinkMap.set(l.ideaId, l.projectId);
      }
    }

    const activeVisibleStatuses = new Set(['active', 'saved', 'used']);
    const shortFormProposals: DiscoverIdeaProposalRecord[] = [];
    const longFormProposals: DiscoverIdeaProposalRecord[] = [];
    let dismissedCount = 0;
    let invalidatedCount = 0;

    for (const row of allProposals) {
      if (row.status === 'dismissed') {
        dismissedCount += 1;
        continue;
      }
      if (row.status === 'invalidated') {
        invalidatedCount += 1;
        continue;
      }
      if (
        row.preferenceFingerprint !== prefs.preferenceFingerprint ||
        !activeVisibleStatuses.has(row.status)
      ) {
        continue;
      }
      const mapped = mapProposalRow(row, savedMap, projectLinkMap);
      if (mapped.formatType === 'short_form') {
        shortFormProposals.push(mapped);
      } else {
        longFormProposals.push(mapped);
      }
    }

    const savedIdeas: DiscoverSavedIdeaRecord[] = savedRows.map((s) => {
      const snap = (s.snapshotJson || {}) as DiscoverIdeaProposalRecord;
      return {
        id: s.id,
        ideaId: s.ideaId,
        status: s.status === 'used' ? 'used' : 'saved',
        editedPrompt: s.editedPrompt,
        notes: s.notes,
        savedAt: s.savedAt.toISOString(),
        updatedAt: s.updatedAt.toISOString(),
        linkedProjectId: projectLinkMap.get(s.ideaId) ?? snap.linkedProjectId ?? null,
        snapshot: {
          ...snap,
          videoPrompt: s.editedPrompt || snap.videoPrompt,
          isSaved: true,
          savedIdeaId: s.id,
        },
      };
    });

    const activeBatchesAfterSeed = await tx
      .select()
      .from(discoverIdeaBatches)
      .where(
        and(
          eq(discoverIdeaBatches.userUid, userUid),
          eq(discoverIdeaBatches.preferenceFingerprint, prefs.preferenceFingerprint),
          eq(discoverIdeaBatches.status, 'active')
        )
      )
      .orderBy(desc(discoverIdeaBatches.createdAt))
      .limit(10);

    const latestShortBatchRow = activeBatchesAfterSeed.find((b) => b.formatType === 'short_form');
    const latestLongBatchRow = activeBatchesAfterSeed.find((b) => b.formatType === 'long_form');

    const mapBatchProvenance = (
      row: typeof discoverIdeaBatches.$inferSelect | undefined
    ): DiscoverBatchProvenance | null =>
      row
        ? {
            batchId: row.id,
            formatType: (row.formatType as DiscoverFormatType) || 'short_form',
            isDemo: row.isDemo,
            evidenceFreshnessLabel: row.evidenceFreshnessLabel,
            evidenceCheckedAt: row.evidenceCheckedAt ? row.evidenceCheckedAt.toISOString() : null,
            createdAt: row.createdAt.toISOString(),
          }
        : null;

    const hasAiGeneratedCards =
      shortFormProposals.some((p) => !p.isDemo) || longFormProposals.some((p) => !p.isDemo);

    return {
      preferences: prefs,
      hasCustomPreferences,
      shortFormProposals,
      longFormProposals,
      savedIdeas,
      latestBatches: {
        shortForm: mapBatchProvenance(latestShortBatchRow),
        longForm: mapBatchProvenance(latestLongBatchRow),
      },
      dismissedCount,
      invalidatedCount,
      phaseNotice: hasAiGeneratedCards
        ? 'Ollama Cloud ideation is active: use "New ideas" to synthesize fresh original angles from currently available evidence, or "Update trend data" to re-check YouTube Data API v3.'
        : 'Click "New ideas" to synthesize personalized short-form or long-form concepts through Ollama Cloud using your niche profile and currently available YouTube evidence. Starter cards remain clearly labeled as Demo content until replaced.',
    };
  });
}

export class StaleDiscoverRequestError extends Error {
  status = 409;
  staleRequest = true;
  currentPreferenceFingerprint: string;

  constructor(message: string, currentPreferenceFingerprint: string) {
    super(message);
    this.name = 'StaleDiscoverRequestError';
    this.currentPreferenceFingerprint = currentPreferenceFingerprint;
  }
}

export interface GenerateDiscoverIdeasForUserOptions {
  formatType: DiscoverFormatType;
  requestedDurationSec?: number;
  count?: number;
  focusTopic?: string | null;
  categoryId?: string;
  expectedPreferenceFingerprint?: string;
  apiKeyOverride?: string | null;
  baseUrlOverride?: string | null;
  fetchImpl?: typeof fetch;
}

export interface GenerateDiscoverIdeasForUserResponse {
  workspace: DiscoverWorkspacePayload;
  trendEvidence: DiscoverTrendEvidencePayload;
  generation: Omit<GenerateDiscoverIdeasResult, 'proposals'> & {
    batchId: string | null;
    generatedCount: number;
    preservedSavedCount: number;
    trendExhausted: boolean;
    trendExhaustionNotice: string | null;
  };
}

/**
 * Phase D3/D4: Generates a new personalized short-form or long-form idea batch via ONE Ollama Cloud model
 * using currently available cached public YouTube evidence (never silently fetching external YouTube
 * quota during "New ideas"). Incorporates user feedback signals, honestly discloses trend exhaustion,
 * preserves all saved ideas, and passes recently shown/saved/dismissed titles to avoid duplicates.
 */
export async function generateDiscoverIdeasForUser(
  userUid: string,
  options: GenerateDiscoverIdeasForUserOptions
): Promise<GenerateDiscoverIdeasForUserResponse> {
  // 1. Ensure preferences exist and collect exclusion/history/feedback signals under strict user RLS
  const currentWorkspace = await getDiscoverWorkspaceForUser(userUid);
  const prefs = currentWorkspace.preferences;

  // Phase D6 Stale Request Guard: reject requests targeting an outdated niche profile before spending Ollama tokens
  if (
    options.expectedPreferenceFingerprint &&
    options.expectedPreferenceFingerprint !== prefs.preferenceFingerprint
  ) {
    throw new StaleDiscoverRequestError(
      'Your niche preferences were updated while this request was queued. Ignored the stale idea refresh so your updated profile stays clean.',
      prefs.preferenceFingerprint
    );
  }

  const historyContext = await withDiscoverUserRls(userUid, async (tx) => {
    const priorProposals = await tx
      .select({
        title: discoverIdeaProposals.title,
        status: discoverIdeaProposals.status,
        evidenceIdsJson: discoverIdeaProposals.evidenceIdsJson,
      })
      .from(discoverIdeaProposals)
      .where(
        and(
          eq(discoverIdeaProposals.userUid, userUid),
          eq(discoverIdeaProposals.formatType, options.formatType)
        )
      )
      .orderBy(desc(discoverIdeaProposals.createdAt))
      .limit(50);

    const savedRows = await tx
      .select({
        snapshotJson: discoverSavedIdeas.snapshotJson,
      })
      .from(discoverSavedIdeas)
      .where(eq(discoverSavedIdeas.userUid, userUid))
      .limit(50);

    const feedbackRows = await tx
      .select({
        feedbackType: discoverIdeaFeedback.feedbackType,
        topicNote: discoverIdeaFeedback.topicNote,
      })
      .from(discoverIdeaFeedback)
      .where(eq(discoverIdeaFeedback.userUid, userUid))
      .orderBy(desc(discoverIdeaFeedback.createdAt))
      .limit(40);

    const recentlyShownTitles: string[] = [];
    const dismissedTitles: string[] = [];
    const previouslyUsedEvidenceIds: string[] = [];

    for (const row of priorProposals) {
      if (row.status === 'dismissed') {
        dismissedTitles.push(row.title);
      } else {
        recentlyShownTitles.push(row.title);
      }
      if (Array.isArray(row.evidenceIdsJson)) {
        for (const eid of row.evidenceIdsJson) {
          if (typeof eid === 'string' && eid) previouslyUsedEvidenceIds.push(eid);
        }
      }
    }

    const savedTitles = savedRows
      .map((s) => ((s.snapshotJson as { title?: string } | null)?.title || '').trim())
      .filter(Boolean);

    const preferredTopicSignals: string[] = [];
    const avoidFeedbackTopics: string[] = [];
    for (const fb of feedbackRows) {
      const note = (fb.topicNote || '').trim();
      if (!note) continue;
      if (fb.feedbackType === 'more_like_this') {
        preferredTopicSignals.push(note);
      } else if (fb.feedbackType === 'avoid_topic') {
        avoidFeedbackTopics.push(note);
      }
    }

    return {
      recentlyShownTitles,
      dismissedTitles,
      savedTitles,
      savedCount: savedRows.length,
      previouslyUsedEvidenceIds,
      preferredTopicSignals: Array.from(new Set(preferredTopicSignals)),
      avoidFeedbackTopics: Array.from(new Set(avoidFeedbackTopics)),
    };
  });

  // 2. Read currently available cached public YouTube evidence (NO external YouTube API call here!)
  const cachedEvidence = await getCachedTrendEvidenceForUser({
    userUid,
    nicheQuery: prefs.primaryNiche,
    region: prefs.region,
    language: prefs.language,
    categoryId: options.categoryId,
  });

  const exhaustion = computeTrendExhaustionStatus({
    availableEvidenceIds: cachedEvidence.items.map((i) => i.id),
    previouslyUsedEvidenceIds: historyContext.previouslyUsedEvidenceIds,
  });

  let evidenceBasisMode: EvidenceBasisMode = 'no_evidence_niche_inspiration';
  if (cachedEvidence.items.length > 0) {
    if (cachedEvidence.isStale) {
      evidenceBasisMode = 'stale_evidence';
    } else if (cachedEvidence.lastCheckedAt) {
      const ageMs = Date.now() - new Date(cachedEvidence.lastCheckedAt).getTime();
      evidenceBasisMode = ageMs <= 15 * 60 * 1000 ? 'fresh_evidence' : 'cached_evidence';
    } else {
      evidenceBasisMode = 'cached_evidence';
    }
  }

  const batchId = createStableDiscoverId('dbatch');
  const defaultCount = options.formatType === 'long_form' ? 4 : 6;
  const boundedCount = Math.min(6, Math.max(1, Math.round(options.count ?? defaultCount)));

  const minDur = options.formatType === 'long_form' ? 180 : 15;
  const maxDur = options.formatType === 'long_form' ? 900 : 180;
  const requestedDurationSec =
    typeof options.requestedDurationSec === 'number' && Number.isFinite(options.requestedDurationSec)
      ? Math.min(maxDur, Math.max(minDur, Math.round(options.requestedDurationSec)))
      : options.formatType === 'long_form'
      ? prefs.longFormDurationSec
      : prefs.shortFormDurationSec;

  // 3. Call single-model Ollama Cloud synthesis + independent validation + bounded repair (max 1)
  const ollamaStart = Date.now();
  const genResult = await generateDiscoverIdeasWithOllama({
    prefs,
    preferenceFingerprint: prefs.preferenceFingerprint,
    batchId,
    formatType: options.formatType,
    requestedDurationSec,
    count: boundedCount,
    evidenceItems: cachedEvidence.items,
    evidenceBasisMode,
    evidenceCheckedAt: cachedEvidence.lastCheckedAt,
    recentlyShownTitles: historyContext.recentlyShownTitles,
    savedTitles: historyContext.savedTitles,
    dismissedTitles: historyContext.dismissedTitles,
    preferredTopicSignals: historyContext.preferredTopicSignals,
    avoidFeedbackTopics: historyContext.avoidFeedbackTopics,
    focusTopic: options.focusTopic,
    apiKeyOverride: options.apiKeyOverride,
    baseUrlOverride: options.baseUrlOverride,
    fetchImpl: options.fetchImpl,
  });

  // Phase D6 Cost Ledger: record text-only Ollama ideation usage (strictly $0 media spend)
  if (genResult.status !== 'ollama_unconfigured') {
    try {
      await db.insert(providerUsage).values({
        userUid,
        providerName: 'ollama_cloud',
        taskType: 'discover_ideas_generation',
        modelName: genResult.modelUsed,
        unitsConsumed: 1 + genResult.repairAttemptsUsed,
        costUsd: 0,
        latencyMs: Date.now() - ollamaStart,
        success: genResult.status === 'ok',
        errorMessage: genResult.error || null,
      });
    } catch {
      // Non-fatal ledger failure must never discard valid ideas
    }
  }

  // 4. Persist ONLY when Ollama returned validated ideas (never wipe existing feed or saved ideas on error/unconfigured)
  if (genResult.status !== 'ok' || genResult.proposals.length === 0) {
    return {
      workspace: currentWorkspace,
      trendEvidence: cachedEvidence,
      generation: {
        status: genResult.status,
        modelUsed: genResult.modelUsed,
        providerUsed: genResult.providerUsed,
        repairAttemptsUsed: genResult.repairAttemptsUsed,
        evidenceBasisMode: genResult.evidenceBasisMode,
        evidenceUsedCount: genResult.evidenceUsedCount,
        rejectedIssues: genResult.rejectedIssues,
        notice: genResult.notice,
        error: genResult.error,
        batchId: null,
        generatedCount: 0,
        preservedSavedCount: historyContext.savedCount,
        trendExhausted: exhaustion.exhausted,
        trendExhaustionNotice: exhaustion.notice,
      },
    };
  }

  const persistedSavedCount = await withDiscoverUserRls(userUid, async (tx) => {
    // Re-verify preferences did not change while Ollama was running (prevents stale in-flight overwrite)
    const latestPrefRow = await tx
      .select({ preferenceFingerprint: discoverPreferences.preferenceFingerprint })
      .from(discoverPreferences)
      .where(eq(discoverPreferences.userUid, userUid))
      .limit(1);

    if (
      latestPrefRow[0] &&
      latestPrefRow[0].preferenceFingerprint !== prefs.preferenceFingerprint
    ) {
      throw new StaleDiscoverRequestError(
        'Your niche preferences changed while ideas were generating. Discarded the outdated batch so your new profile is preserved.',
        latestPrefRow[0].preferenceFingerprint
      );
    }

    // Archive previous active batches for this formatType
    await tx
      .update(discoverIdeaBatches)
      .set({ status: 'archived' })
      .where(
        and(
          eq(discoverIdeaBatches.userUid, userUid),
          eq(discoverIdeaBatches.formatType, options.formatType),
          eq(discoverIdeaBatches.status, 'active')
        )
      );

    // Archive only pending 'active' proposals for this formatType — NEVER touch 'saved' / 'used' or discover_saved_ideas
    await tx
      .update(discoverIdeaProposals)
      .set({ status: 'archived', updatedAt: new Date() })
      .where(
        and(
          eq(discoverIdeaProposals.userUid, userUid),
          eq(discoverIdeaProposals.formatType, options.formatType),
          eq(discoverIdeaProposals.status, 'active')
        )
      );

    // Insert new AI-generated batch record
    await tx.insert(discoverIdeaBatches).values({
      id: batchId,
      userUid,
      formatType: options.formatType,
      preferenceFingerprint: prefs.preferenceFingerprint,
      status: 'active',
      isDemo: false,
      evidenceFreshnessLabel: genResult.evidenceBasisMode,
      evidenceCheckedAt: cachedEvidence.lastCheckedAt
        ? new Date(cachedEvidence.lastCheckedAt)
        : null,
    });

    // Insert validated Ollama proposals
    await tx.insert(discoverIdeaProposals).values(
      genResult.proposals.map((p) => ({
        id: p.id,
        batchId: p.batchId,
        userUid,
        formatType: p.formatType,
        status: 'active',
        isDemo: false,
        title: p.title,
        openingHook: p.openingHook,
        originalAngle: p.originalAngle,
        audienceFit: p.audienceFit,
        suggestedDurationSec: p.suggestedDurationSec,
        contentGoal: p.contentGoal,
        niche: p.niche,
        region: p.region,
        language: p.language,
        videoPrompt: p.videoPrompt,
        outlineJson: p.outline,
        longFormMetaJson: p.longFormMeta,
        evidenceIdsJson: p.evidenceIds,
        evidenceStatus: p.evidenceStatus,
        evidenceNote: p.evidenceNote,
        evidenceCheckedAt: p.evidenceCheckedAt ? new Date(p.evidenceCheckedAt) : null,
        preferenceFingerprint: p.preferenceFingerprint,
      }))
    );

    const remainingSaved = await tx
      .select({ id: discoverSavedIdeas.id })
      .from(discoverSavedIdeas)
      .where(eq(discoverSavedIdeas.userUid, userUid));
    return remainingSaved.length;
  });

  const updatedWorkspace = await getDiscoverWorkspaceForUser(userUid);

  return {
    workspace: updatedWorkspace,
    trendEvidence: cachedEvidence,
    generation: {
      status: genResult.status,
      modelUsed: genResult.modelUsed,
      providerUsed: genResult.providerUsed,
      repairAttemptsUsed: genResult.repairAttemptsUsed,
      evidenceBasisMode: genResult.evidenceBasisMode,
      evidenceUsedCount: genResult.evidenceUsedCount,
      rejectedIssues: genResult.rejectedIssues,
      notice: exhaustion.notice
        ? `${genResult.notice} ${exhaustion.notice}`
        : genResult.notice,
      batchId,
      generatedCount: genResult.proposals.length,
      preservedSavedCount: persistedSavedCount,
      trendExhausted: exhaustion.exhausted,
      trendExhaustionNotice: exhaustion.notice,
    },
  };
}

/**
 * Updates user Discovery preferences.
 * Changing preferences invalidates incompatible pending suggestions WITHOUT deleting saved ideas.
 */
export async function saveDiscoverPreferencesForUser(
  userUid: string,
  input: Partial<DiscoverPreferencesInput>
): Promise<{
  workspace: DiscoverWorkspacePayload;
  preferencesChanged: boolean;
  invalidatedProposalCount: number;
  preservedSavedCount: number;
}> {
  const validated = validateAndNormalizePreferences(input);
  if (!validated.valid) {
    throw new Error(validated.error);
  }
  const normalized = validated.data;
  const newFingerprint = computePreferenceFingerprint(normalized);

  const mutationResult = await withDiscoverUserRls(userUid, async (tx) => {
    const existing = await tx
      .select()
      .from(discoverPreferences)
      .where(eq(discoverPreferences.userUid, userUid))
      .limit(1);

    const prevFingerprint = existing[0]?.preferenceFingerprint || null;
    const preferencesChanged = prevFingerprint !== newFingerprint;

    let savedPrefRow: typeof discoverPreferences.$inferSelect;
    if (existing[0]) {
      const [updated] = await tx
        .update(discoverPreferences)
        .set({
          primaryNiche: normalized.primaryNiche,
          subnichesJson: normalized.subniches,
          audience: normalized.audience,
          region: normalized.region,
          language: normalized.language,
          preferredPlatformsJson: normalized.preferredPlatforms,
          contentGoal: normalized.contentGoal,
          tone: normalized.tone,
          shortFormDurationSec: normalized.shortFormDurationSec,
          longFormDurationSec: normalized.longFormDurationSec,
          topicsToAvoidJson: normalized.topicsToAvoid,
          preferenceFingerprint: newFingerprint,
          updatedAt: new Date(),
        })
        .where(eq(discoverPreferences.userUid, userUid))
        .returning();
      savedPrefRow = updated;
    } else {
      const [inserted] = await tx
        .insert(discoverPreferences)
        .values({
          id: createStableDiscoverId('dpref'),
          userUid,
          primaryNiche: normalized.primaryNiche,
          subnichesJson: normalized.subniches,
          audience: normalized.audience,
          region: normalized.region,
          language: normalized.language,
          preferredPlatformsJson: normalized.preferredPlatforms,
          contentGoal: normalized.contentGoal,
          tone: normalized.tone,
          shortFormDurationSec: normalized.shortFormDurationSec,
          longFormDurationSec: normalized.longFormDurationSec,
          topicsToAvoidJson: normalized.topicsToAvoid,
          preferenceFingerprint: newFingerprint,
        })
        .returning();
      savedPrefRow = inserted;
    }

    let invalidatedProposalCount = 0;

    if (preferencesChanged) {
      // 1. Invalidate incompatible active batches
      await tx
        .update(discoverIdeaBatches)
        .set({ status: 'invalidated' })
        .where(
          and(
            eq(discoverIdeaBatches.userUid, userUid),
            ne(discoverIdeaBatches.preferenceFingerprint, newFingerprint),
            eq(discoverIdeaBatches.status, 'active')
          )
        );

      // 2. Invalidate incompatible pending proposals (status = 'active') WITHOUT touching discover_saved_ideas!
      const invalidatedRows = await tx
        .update(discoverIdeaProposals)
        .set({ status: 'invalidated', updatedAt: new Date() })
        .where(
          and(
            eq(discoverIdeaProposals.userUid, userUid),
            ne(discoverIdeaProposals.preferenceFingerprint, newFingerprint),
            inArray(discoverIdeaProposals.status, ['active'])
          )
        )
        .returning({ id: discoverIdeaProposals.id });

      invalidatedProposalCount = invalidatedRows.length;

      // 3. Seed fresh D1 demo proposals for the new preference fingerprint
      const mappedPref = mapPrefRow(savedPrefRow);
      await seedDemoBatchesForFormat(tx, userUid, mappedPref, 'short_form', { count: 4, offset: 0 });
      await seedDemoBatchesForFormat(tx, userUid, mappedPref, 'long_form', { count: 3, offset: 0 });
    }

    const savedRows = await tx
      .select({ id: discoverSavedIdeas.id })
      .from(discoverSavedIdeas)
      .where(eq(discoverSavedIdeas.userUid, userUid));

    return {
      preferencesChanged,
      invalidatedProposalCount,
      preservedSavedCount: savedRows.length,
    };
  });

  const workspace = await getDiscoverWorkspaceForUser(userUid);
  return {
    workspace,
    ...mutationResult,
  };
}

export type DiscoverCardActionInput =
  | { action: 'save'; ideaId: string }
  | { action: 'unsave'; ideaId: string }
  | { action: 'dismiss'; ideaId: string; feedbackType?: DiscoverFeedbackType; topicNote?: string }
  | { action: 'replace'; ideaId: string }
  | { action: 'more_like_this'; ideaId: string }
  | { action: 'edit_prompt'; ideaId: string; videoPrompt: string }
  | { action: 'restore_demo_batch'; formatType: DiscoverFormatType };

/**
 * Executes a single user action on a Discover Ideas card inside an RLS-scoped transaction.
 */
export async function executeDiscoverCardAction(
  userUid: string,
  payload: DiscoverCardActionInput
): Promise<{
  workspace: DiscoverWorkspacePayload;
  message: string;
  affectedIdeaId?: string;
  createdIdeaId?: string;
}> {
  const outcome = await withDiscoverUserRls(userUid, async (tx) => {
    const prefRows = await tx
      .select()
      .from(discoverPreferences)
      .where(eq(discoverPreferences.userUid, userUid))
      .limit(1);

    if (!prefRows[0]) {
      throw new Error('Discovery preferences not initialized.');
    }
    const prefs = mapPrefRow(prefRows[0]);

    if (payload.action === 'restore_demo_batch') {
      const existingTitlesRows = await tx
        .select({ title: discoverIdeaProposals.title })
        .from(discoverIdeaProposals)
        .where(
          and(
            eq(discoverIdeaProposals.userUid, userUid),
            eq(discoverIdeaProposals.formatType, payload.formatType),
            eq(discoverIdeaProposals.status, 'active')
          )
        );

      const created = await seedDemoBatchesForFormat(tx, userUid, prefs, payload.formatType, {
        count: payload.formatType === 'short_form' ? 4 : 3,
        offset: Math.floor(Math.random() * 4),
        excludeTitles: existingTitlesRows.map((r) => r.title),
      });
      return {
        message: `Loaded ${created.length} demo ${payload.formatType === 'short_form' ? 'short-form' : 'long-form'} ideas for "${prefs.primaryNiche}".`,
      };
    }

    const targetRows = await tx
      .select()
      .from(discoverIdeaProposals)
      .where(
        and(
          eq(discoverIdeaProposals.id, payload.ideaId),
          eq(discoverIdeaProposals.userUid, userUid)
        )
      )
      .limit(1);

    const target = targetRows[0];
    if (!target) {
      throw new Error('Idea not found or not accessible in your workspace.');
    }

    if (payload.action === 'save') {
      const existingSaved = await tx
        .select()
        .from(discoverSavedIdeas)
        .where(
          and(
            eq(discoverSavedIdeas.userUid, userUid),
            eq(discoverSavedIdeas.ideaId, target.id)
          )
        )
        .limit(1);

      if (!existingSaved[0]) {
        const snapshot = mapProposalRow(target);
        await tx.insert(discoverSavedIdeas).values({
          id: createStableDiscoverId('dsave'),
          userUid,
          ideaId: target.id,
          snapshotJson: snapshot,
          editedPrompt: target.videoPrompt,
          status: 'saved',
        });
      }

      if (target.status === 'active') {
        await tx
          .update(discoverIdeaProposals)
          .set({ status: 'saved', updatedAt: new Date() })
          .where(
            and(
              eq(discoverIdeaProposals.id, target.id),
              eq(discoverIdeaProposals.userUid, userUid)
            )
          );
      }

      // Phase D6 Product Event: idea_saved (internal workflow activity only)
      await tx.insert(discoverProductEvents).values({
        id: createStableDiscoverId('devent'),
        userUid,
        eventType: 'idea_saved',
        ideaId: target.id,
        formatType: target.formatType,
        evidenceStatus: target.evidenceStatus,
        metadataJson: { isDemo: target.isDemo, niche: target.niche },
      });

      return {
        message: `Saved "${target.title}" to your Saved ideas.`,
        affectedIdeaId: target.id,
      };
    }

    if (payload.action === 'unsave') {
      await tx
        .delete(discoverSavedIdeas)
        .where(
          and(
            eq(discoverSavedIdeas.userUid, userUid),
            eq(discoverSavedIdeas.ideaId, target.id)
          )
        );

      if (target.status === 'saved') {
        await tx
          .update(discoverIdeaProposals)
          .set({ status: 'active', updatedAt: new Date() })
          .where(
            and(
              eq(discoverIdeaProposals.id, target.id),
              eq(discoverIdeaProposals.userUid, userUid)
            )
          );
      }

      return {
        message: `Removed "${target.title}" from Saved ideas.`,
        affectedIdeaId: target.id,
      };
    }

    if (payload.action === 'dismiss') {
      await tx
        .update(discoverIdeaProposals)
        .set({ status: 'dismissed', updatedAt: new Date() })
        .where(
          and(
            eq(discoverIdeaProposals.id, target.id),
            eq(discoverIdeaProposals.userUid, userUid)
          )
        );

      await tx.insert(discoverIdeaFeedback).values({
        id: createStableDiscoverId('dfb'),
        userUid,
        ideaId: target.id,
        feedbackType: payload.feedbackType || 'not_interested',
        topicNote: payload.topicNote ? sanitizeDiscoverText(payload.topicNote, 120) : target.niche,
      });

      // Phase D6 Product Event: idea_dismissed (internal workflow activity only)
      await tx.insert(discoverProductEvents).values({
        id: createStableDiscoverId('devent'),
        userUid,
        eventType: 'idea_dismissed',
        ideaId: target.id,
        formatType: target.formatType,
        evidenceStatus: target.evidenceStatus,
        metadataJson: {
          feedbackType: payload.feedbackType || 'not_interested',
          isDemo: target.isDemo,
        },
      });

      return {
        message: `Dismissed "${target.title}" and logged your preference feedback.`,
        affectedIdeaId: target.id,
      };
    }

    if (payload.action === 'edit_prompt') {
      const cleanedPrompt = sanitizeDiscoverText(payload.videoPrompt, 1500);
      if (cleanedPrompt.length < 10) {
        throw new Error('Prompt must be at least 10 characters long.');
      }

      await tx
        .update(discoverIdeaProposals)
        .set({ videoPrompt: cleanedPrompt, updatedAt: new Date() })
        .where(
          and(
            eq(discoverIdeaProposals.id, target.id),
            eq(discoverIdeaProposals.userUid, userUid)
          )
        );

      await tx
        .update(discoverSavedIdeas)
        .set({ editedPrompt: cleanedPrompt, updatedAt: new Date() })
        .where(
          and(
            eq(discoverSavedIdeas.userUid, userUid),
            eq(discoverSavedIdeas.ideaId, target.id)
          )
        );

      return {
        message: `Updated production prompt for "${target.title}".`,
        affectedIdeaId: target.id,
      };
    }

    if (payload.action === 'replace' || payload.action === 'more_like_this') {
      const allUserTitles = await tx
        .select({ title: discoverIdeaProposals.title, status: discoverIdeaProposals.status })
        .from(discoverIdeaProposals)
        .where(
          and(
            eq(discoverIdeaProposals.userUid, userUid),
            eq(discoverIdeaProposals.formatType, target.formatType)
          )
        );

      const formatType = (target.formatType as DiscoverFormatType) || 'short_form';

      const cfg = getServerEnvConfig();

      // Use live single-card Ollama synthesis for non-demo cards AND whenever Ollama Cloud is configured
      // (so clicking "Replace this idea" or "More like this" upgrades starter cards into real AI angles).
      if (!target.isDemo || cfg.ollama.configured) {
        if (payload.action === 'more_like_this') {
          await tx.insert(discoverIdeaFeedback).values({
            id: createStableDiscoverId('dfb'),
            userUid,
            ideaId: target.id,
            feedbackType: 'more_like_this',
            topicNote: target.niche,
          });
        }

        return {
          needsOllamaSingleCard: true as const,
          target,
          prefs,
          formatType,
          allUserTitles,
        };
      }

      if (payload.action === 'replace') {
        await tx
          .update(discoverIdeaProposals)
          .set({ status: 'replaced', updatedAt: new Date() })
          .where(
            and(
              eq(discoverIdeaProposals.id, target.id),
              eq(discoverIdeaProposals.userUid, userUid)
            )
          );
      } else {
        await tx.insert(discoverIdeaFeedback).values({
          id: createStableDiscoverId('dfb'),
          userUid,
          ideaId: target.id,
          feedbackType: 'more_like_this',
          topicNote: target.niche,
        });
      }

      const replacementList = buildPhaseD1DemoProposals({
        prefs,
        batchId: target.batchId,
        formatType,
        count: 1,
        offset: allUserTitles.length,
        excludeTitles: allUserTitles.map((r) => r.title),
        focusSubniche: payload.action === 'more_like_this' ? target.niche : undefined,
      });

      let createdIdeaId: string | undefined;
      if (replacementList[0]) {
        const p = replacementList[0];
        createdIdeaId = p.id;
        await tx.insert(discoverIdeaProposals).values({
          id: p.id,
          batchId: target.batchId,
          userUid,
          formatType: p.formatType,
          status: 'active',
          isDemo: true,
          title: p.title,
          openingHook: p.openingHook,
          originalAngle: p.originalAngle,
          audienceFit: p.audienceFit,
          suggestedDurationSec: p.suggestedDurationSec,
          contentGoal: p.contentGoal,
          niche: p.niche,
          region: p.region,
          language: p.language,
          videoPrompt: p.videoPrompt,
          outlineJson: p.outline,
          longFormMetaJson: p.longFormMeta,
          evidenceIdsJson: [],
          evidenceStatus: 'demo_content',
          evidenceNote: p.evidenceNote,
          evidenceCheckedAt: null,
          preferenceFingerprint: p.preferenceFingerprint,
        });
      }

      return {
        message:
          payload.action === 'replace'
            ? createdIdeaId
              ? `Replaced "${target.title}" with a fresh demo angle.`
              : `Removed "${target.title}". All demo templates for this niche have been shown — adjust subniches or restore demo batch.`
            : createdIdeaId
            ? `Added a new demo angle focused on "${target.niche}".`
            : `Logged "More like this" for "${target.niche}". All current demo templates have already been shown.`,
        affectedIdeaId: target.id,
        createdIdeaId,
      };
    }

    throw new Error('Unsupported discovery action.');
  });

  // Handle Phase D4 single-card Ollama synthesis outside the initial read transaction
  if ('needsOllamaSingleCard' in outcome && outcome.needsOllamaSingleCard) {
    const { target, prefs, formatType, allUserTitles } = outcome;
    const cachedEvidence = await getCachedTrendEvidenceForUser({
      userUid,
      nicheQuery: prefs.primaryNiche,
      region: prefs.region,
      language: prefs.language,
    });
    const evidenceBasisMode: EvidenceBasisMode =
      cachedEvidence.items.length === 0
        ? 'no_evidence_niche_inspiration'
        : cachedEvidence.isStale
        ? 'stale_evidence'
        : 'cached_evidence';

    const singleStart = Date.now();
    const singleResult = await generateDiscoverIdeasWithOllama({
      prefs,
      preferenceFingerprint: prefs.preferenceFingerprint,
      batchId: target.batchId,
      formatType,
      requestedDurationSec: target.suggestedDurationSec,
      count: 1,
      evidenceItems: cachedEvidence.items,
      evidenceBasisMode,
      evidenceCheckedAt: cachedEvidence.lastCheckedAt,
      recentlyShownTitles: allUserTitles.filter((r) => r.status !== 'dismissed').map((r) => r.title),
      savedTitles: [],
      dismissedTitles: allUserTitles.filter((r) => r.status === 'dismissed').map((r) => r.title),
      focusTopic: payload.action === 'more_like_this' ? target.niche : undefined,
    });

    if (singleResult.status !== 'ok' || !singleResult.proposals[0]) {
      if (singleResult.status !== 'ollama_unconfigured') {
        try {
          await db.insert(providerUsage).values({
            userUid,
            providerName: 'ollama_cloud',
            taskType: 'discover_idea_replace',
            modelName: singleResult.modelUsed,
            unitsConsumed: 1 + singleResult.repairAttemptsUsed,
            costUsd: 0,
            latencyMs: Date.now() - singleStart,
            success: false,
            errorMessage: singleResult.error || null,
          });
        } catch {
          // Non-fatal
        }
      }

      if (target.isDemo) {
        const replacementList = buildPhaseD1DemoProposals({
          prefs,
          batchId: target.batchId,
          formatType,
          count: 1,
          offset: allUserTitles.length,
          excludeTitles: allUserTitles.map((r) => r.title),
          focusSubniche: payload.action === 'more_like_this' ? target.niche : undefined,
        });
        let createdIdeaId: string | undefined;
        await withDiscoverUserRls(userUid, async (tx) => {
          if (payload.action === 'replace') {
            await tx
              .update(discoverIdeaProposals)
              .set({ status: 'replaced', updatedAt: new Date() })
              .where(
                and(
                  eq(discoverIdeaProposals.id, target.id),
                  eq(discoverIdeaProposals.userUid, userUid)
                )
              );
          }
          if (replacementList[0]) {
            const p = replacementList[0];
            createdIdeaId = p.id;
            await tx.insert(discoverIdeaProposals).values({
              id: p.id,
              batchId: target.batchId,
              userUid,
              formatType: p.formatType,
              status: 'active',
              isDemo: true,
              title: p.title,
              openingHook: p.openingHook,
              originalAngle: p.originalAngle,
              audienceFit: p.audienceFit,
              suggestedDurationSec: p.suggestedDurationSec,
              contentGoal: p.contentGoal,
              niche: p.niche,
              region: p.region,
              language: p.language,
              videoPrompt: p.videoPrompt,
              outlineJson: p.outline,
              longFormMetaJson: p.longFormMeta,
              evidenceIdsJson: [],
              evidenceStatus: 'demo_content',
              evidenceNote: p.evidenceNote,
              evidenceCheckedAt: null,
              preferenceFingerprint: p.preferenceFingerprint,
            });
          }
        });
        const workspace = await getDiscoverWorkspaceForUser(userUid);
        return {
          workspace,
          message:
            payload.action === 'replace'
              ? `Replaced "${target.title}". Ollama Cloud returned: ${singleResult.error || singleResult.notice}`
              : `Logged "More like this" for "${target.niche}".`,
          affectedIdeaId: target.id,
          createdIdeaId,
        };
      }

      const workspace = await getDiscoverWorkspaceForUser(userUid);
      return {
        workspace,
        message: singleResult.notice,
        affectedIdeaId: target.id,
      };
    }

    try {
      await db.insert(providerUsage).values({
        userUid,
        providerName: 'ollama_cloud',
        taskType: 'discover_idea_replace',
        modelName: singleResult.modelUsed,
        unitsConsumed: 1 + singleResult.repairAttemptsUsed,
        costUsd: 0,
        latencyMs: Date.now() - singleStart,
        success: true,
        errorMessage: null,
      });
    } catch {
      // Non-fatal
    }

    const fresh = singleResult.proposals[0];
    await withDiscoverUserRls(userUid, async (tx) => {
      if (payload.action === 'replace') {
        await tx
          .update(discoverIdeaProposals)
          .set({ status: 'replaced', updatedAt: new Date() })
          .where(
            and(
              eq(discoverIdeaProposals.id, target.id),
              eq(discoverIdeaProposals.userUid, userUid)
            )
          );
      }

      await tx.insert(discoverIdeaProposals).values({
        id: fresh.id,
        batchId: target.batchId,
        userUid,
        formatType: fresh.formatType,
        status: 'active',
        isDemo: false,
        title: fresh.title,
        openingHook: fresh.openingHook,
        originalAngle: fresh.originalAngle,
        audienceFit: fresh.audienceFit,
        suggestedDurationSec: fresh.suggestedDurationSec,
        contentGoal: fresh.contentGoal,
        niche: fresh.niche,
        region: fresh.region,
        language: fresh.language,
        videoPrompt: fresh.videoPrompt,
        outlineJson: fresh.outline,
        longFormMetaJson: fresh.longFormMeta,
        evidenceIdsJson: fresh.evidenceIds,
        evidenceStatus: fresh.evidenceStatus,
        evidenceNote: fresh.evidenceNote,
        evidenceCheckedAt: fresh.evidenceCheckedAt ? new Date(fresh.evidenceCheckedAt) : null,
        preferenceFingerprint: fresh.preferenceFingerprint,
      });
    });

    const workspace = await getDiscoverWorkspaceForUser(userUid);
    return {
      workspace,
      message:
        payload.action === 'replace'
          ? `Replaced "${target.title}" with a fresh Ollama angle: "${fresh.title}".`
          : `Added a fresh Ollama angle focused on "${target.niche}": "${fresh.title}".`,
      affectedIdeaId: target.id,
      createdIdeaId: fresh.id,
    };
  }

  const workspace = await getDiscoverWorkspaceForUser(userUid);
  return {
    workspace,
    ...outcome,
  };
}

export interface DiscoverProjectLinkRecord {
  id: string;
  ideaId: string;
  savedIdeaId: string | null;
  projectId: number;
  editedPrompt: string;
  createdAt: string;
}

/**
 * Phase D4: Persists a traceable link in `discover_project_links` when an accepted Discover Ideas
 * card creates a Studio project, marks the proposal & saved bookmark as `used`, and strictly
 * enforces PostgreSQL RLS so cross-user idea IDs are rejected safely.
 */
export async function linkDiscoverIdeaToProject(
  userUid: string,
  params: {
    ideaId: string;
    projectId: number;
    editedPrompt: string;
    targetDurationSec?: number;
    formatType?: string;
    projectStatus?: string;
  }
): Promise<DiscoverProjectLinkRecord | null> {
  if (!isValidDiscoverIdeaId(params.ideaId) || !Number.isInteger(params.projectId) || params.projectId <= 0) {
    return null;
  }

  return withDiscoverUserRls(userUid, async (tx) => {
    const proposalRows = await tx
      .select()
      .from(discoverIdeaProposals)
      .where(
        and(
          eq(discoverIdeaProposals.id, params.ideaId),
          eq(discoverIdeaProposals.userUid, userUid)
        )
      )
      .limit(1);

    const proposal = proposalRows[0];
    if (!proposal) {
      return null;
    }

    const cleanedPrompt = sanitizeDiscoverText(params.editedPrompt, 4000) || proposal.videoPrompt;

    // Mark proposal as used
    await tx
      .update(discoverIdeaProposals)
      .set({
        status: 'used',
        videoPrompt: cleanedPrompt.slice(0, 1500),
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(discoverIdeaProposals.id, proposal.id),
          eq(discoverIdeaProposals.userUid, userUid)
        )
      );

    // Ensure the accepted idea is preserved in discover_saved_ideas with status = 'used'
    const existingSaved = await tx
      .select()
      .from(discoverSavedIdeas)
      .where(
        and(
          eq(discoverSavedIdeas.userUid, userUid),
          eq(discoverSavedIdeas.ideaId, proposal.id)
        )
      )
      .limit(1);

    let savedIdeaId: string;
    if (existingSaved[0]) {
      savedIdeaId = existingSaved[0].id;
      await tx
        .update(discoverSavedIdeas)
        .set({
          status: 'used',
          editedPrompt: cleanedPrompt.slice(0, 1500),
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(discoverSavedIdeas.id, savedIdeaId),
            eq(discoverSavedIdeas.userUid, userUid)
          )
        );
    } else {
      savedIdeaId = createStableDiscoverId('dsave');
      const snapshot = mapProposalRow(proposal);
      await tx.insert(discoverSavedIdeas).values({
        id: savedIdeaId,
        userUid,
        ideaId: proposal.id,
        snapshotJson: {
          ...snapshot,
          status: 'used',
          isSaved: true,
          savedIdeaId,
          linkedProjectId: params.projectId,
        },
        editedPrompt: cleanedPrompt.slice(0, 1500),
        status: 'used',
      });
    }

    const linkId = createStableDiscoverId('dlink');
    const [insertedLink] = await tx
      .insert(discoverProjectLinks)
      .values({
        id: linkId,
        userUid,
        ideaId: proposal.id,
        savedIdeaId,
        projectId: params.projectId,
        editedPrompt: cleanedPrompt,
        evidenceSnapshotJson: {
          evidenceStatus: proposal.evidenceStatus,
          evidenceIds: proposal.evidenceIdsJson,
          evidenceNote: proposal.evidenceNote,
          evidenceCheckedAt: proposal.evidenceCheckedAt
            ? proposal.evidenceCheckedAt.toISOString()
            : null,
          isDemo: proposal.isDemo,
        },
        provenanceJson: {
          batchId: proposal.batchId,
          niche: proposal.niche,
          originalTitle: proposal.title,
          originalSuggestedDurationSec: proposal.suggestedDurationSec,
          projectDurationSec: params.targetDurationSec ?? proposal.suggestedDurationSec,
          formatType: params.formatType ?? proposal.formatType,
          linkedAt: new Date().toISOString(),
        },
      })
      .returning();

    // Phase D6 Product Event: idea_used (internal workflow tracking only)
    await tx.insert(discoverProductEvents).values({
      id: createStableDiscoverId('devent'),
      userUid,
      eventType: 'idea_used',
      ideaId: proposal.id,
      projectId: params.projectId,
      formatType: params.formatType ?? proposal.formatType,
      evidenceStatus: proposal.evidenceStatus,
      metadataJson: {
        linkId,
        targetDurationSec: params.targetDurationSec ?? proposal.suggestedDurationSec,
      },
    });

    // Phase D6 Product Event: project_completed (when pipeline finishes synchronously)
    if (params.projectStatus === 'completed') {
      await tx.insert(discoverProductEvents).values({
        id: createStableDiscoverId('devent'),
        userUid,
        eventType: 'project_completed',
        ideaId: proposal.id,
        projectId: params.projectId,
        formatType: params.formatType ?? proposal.formatType,
        evidenceStatus: proposal.evidenceStatus,
        metadataJson: {
          linkId,
          workflowOnly: true,
        },
      });
    }

    return {
      id: insertedLink.id,
      ideaId: insertedLink.ideaId,
      savedIdeaId: insertedLink.savedIdeaId,
      projectId: insertedLink.projectId!,
      editedPrompt: insertedLink.editedPrompt,
      createdAt: insertedLink.createdAt.toISOString(),
    };
  });
}

/**
 * Phase D6: Records batched `idea_viewed` events strictly under PostgreSQL owner RLS.
 * Only logs IDs actually owned by `userUid` and deduplicates repeated views within 30 minutes.
 */
export async function recordDiscoverIdeaViews(
  userUid: string,
  ideaIds: string[],
  sourceTab: 'short_form' | 'long_form' | 'saved' = 'short_form'
): Promise<number> {
  const validIds = Array.from(new Set(ideaIds.filter((id) => isValidDiscoverIdeaId(id)))).slice(
    0,
    12
  );
  if (validIds.length === 0) return 0;

  const dedupeWindowStart = new Date(Date.now() - 30 * 60 * 1000);

  return withDiscoverUserRls(userUid, async (tx) => {
    const ownedProposals = await tx
      .select({
        id: discoverIdeaProposals.id,
        formatType: discoverIdeaProposals.formatType,
        evidenceStatus: discoverIdeaProposals.evidenceStatus,
      })
      .from(discoverIdeaProposals)
      .where(
        and(
          eq(discoverIdeaProposals.userUid, userUid),
          inArray(discoverIdeaProposals.id, validIds)
        )
      );

    if (ownedProposals.length === 0) return 0;

    const recentViews = await tx
      .select({ ideaId: discoverProductEvents.ideaId })
      .from(discoverProductEvents)
      .where(
        and(
          eq(discoverProductEvents.userUid, userUid),
          eq(discoverProductEvents.eventType, 'idea_viewed'),
          inArray(
            discoverProductEvents.ideaId,
            ownedProposals.map((p) => p.id)
          ),
          gt(discoverProductEvents.createdAt, dedupeWindowStart)
        )
      );

    const alreadyViewed = new Set(recentViews.map((r) => r.ideaId).filter(Boolean));
    const toInsert = ownedProposals.filter((p) => !alreadyViewed.has(p.id));
    if (toInsert.length === 0) return 0;

    await tx.insert(discoverProductEvents).values(
      toInsert.map((p) => ({
        id: createStableDiscoverId('devent'),
        userUid,
        eventType: 'idea_viewed' as DiscoverProductEventType,
        ideaId: p.id,
        formatType: p.formatType,
        evidenceStatus: p.evidenceStatus,
        metadataJson: { sourceTab, workflowOnly: true },
      }))
    );

    return toInsert.length;
  });
}

export interface DiscoverProductEventCounts {
  ideaViewed: number;
  ideaSaved: number;
  ideaDismissed: number;
  ideaUsed: number;
  projectCompleted: number;
  workflowOnlyDisclaimer: string;
}

export interface DiscoverComplianceSummary {
  savedIdeasCount: number;
  linkedProjectsCount: number;
  feedbackSignalsCount: number;
  dismissedProposalsCount: number;
  publicYouTubeEvidenceCount: number;
  retentionCompliant: boolean;
  maxRetentionDays: number;
  nextRetentionPurgeAt: string | null;
  productEvents: DiscoverProductEventCounts;
}

export interface DiscoverRetentionCleanupResult {
  purgedExpiredYouTubeEvidenceCount: number;
  prunedStaleProposalsCount: number;
  clearedFeedbackCount: number;
  preservedSavedIdeasCount: number;
  preservedProjectLinksCount: number;
  message: string;
}

/**
 * Phase D5/D6: Returns the authenticated user's private Discover data counts alongside
 * public YouTube evidence retention compliance status and internal workflow event totals
 * (strictly RLS-scoped; explicitly NOT proof of public video performance).
 */
export async function getDiscoverComplianceSummaryForUser(
  userUid: string
): Promise<DiscoverComplianceSummary> {
  return withDiscoverUserRls(userUid, async (tx) => {
    const savedRows = await tx
      .select({ id: discoverSavedIdeas.id })
      .from(discoverSavedIdeas)
      .where(eq(discoverSavedIdeas.userUid, userUid));
    const linkRows = await tx
      .select({ id: discoverProjectLinks.id })
      .from(discoverProjectLinks)
      .where(eq(discoverProjectLinks.userUid, userUid));
    const feedbackRows = await tx
      .select({ id: discoverIdeaFeedback.id })
      .from(discoverIdeaFeedback)
      .where(eq(discoverIdeaFeedback.userUid, userUid));
    const dismissedRows = await tx
      .select({ id: discoverIdeaProposals.id })
      .from(discoverIdeaProposals)
      .where(
        and(
          eq(discoverIdeaProposals.userUid, userUid),
          eq(discoverIdeaProposals.status, 'dismissed')
        )
      );
    const eventRows = await tx
      .select({ eventType: discoverProductEvents.eventType })
      .from(discoverProductEvents)
      .where(eq(discoverProductEvents.userUid, userUid));
    const publicEvidenceRows = await tx
      .select({
        id: discoverEvidenceReferences.id,
        retrievedAt: discoverEvidenceReferences.retrievedAt,
        retentionPurgeAt: discoverEvidenceReferences.retentionPurgeAt,
      })
      .from(discoverEvidenceReferences)
      .where(
        and(
          eq(discoverEvidenceReferences.provider, 'youtube_data_api'),
          isNull(discoverEvidenceReferences.userUid)
        )
      );

    const eventCounts: DiscoverProductEventCounts = {
      ideaViewed: 0,
      ideaSaved: 0,
      ideaDismissed: 0,
      ideaUsed: 0,
      projectCompleted: 0,
      workflowOnlyDisclaimer:
        'Internal StoryFrame workflow actions only — these counts are NOT proof of public views, audience retention, or video performance.',
    };
    for (const row of eventRows) {
      if (row.eventType === 'idea_viewed') eventCounts.ideaViewed += 1;
      else if (row.eventType === 'idea_saved') eventCounts.ideaSaved += 1;
      else if (row.eventType === 'idea_dismissed') eventCounts.ideaDismissed += 1;
      else if (row.eventType === 'idea_used') eventCounts.ideaUsed += 1;
      else if (row.eventType === 'project_completed') eventCounts.projectCompleted += 1;
    }

    const audit = auditYouTubeRetentionCompliance(publicEvidenceRows);
    const purgeDates = publicEvidenceRows
      .map((r) => (r.retentionPurgeAt ? r.retentionPurgeAt.toISOString() : null))
      .filter((d): d is string => Boolean(d))
      .sort();

    return {
      savedIdeasCount: savedRows.length,
      linkedProjectsCount: linkRows.length,
      feedbackSignalsCount: feedbackRows.length,
      dismissedProposalsCount: dismissedRows.length,
      publicYouTubeEvidenceCount: publicEvidenceRows.length,
      retentionCompliant: audit.compliant,
      maxRetentionDays: audit.maxRetentionDays,
      nextRetentionPurgeAt: purgeDates[0] || null,
      productEvents: eventCounts,
    };
  });
}

/**
 * Phase D5: Executes provider-compliant retention cleanup and optional user-initiated
 * feedback history reset while STRICTLY preserving all saved ideas and project links.
 */
export async function runDiscoverRetentionCleanupForUser(
  userUid: string,
  options: {
    resetFeedbackHistory?: boolean;
    pruneStaleInactiveProposals?: boolean;
    staleDays?: number;
    now?: Date;
  } = {}
): Promise<DiscoverRetentionCleanupResult> {
  const now = options.now || new Date();
  const staleDays = Math.max(1, Math.min(365, Math.round(options.staleDays ?? 30)));
  const staleCutoff = new Date(now.getTime() - staleDays * 24 * 60 * 60 * 1000);

  // 1. Always enforce YouTube's <30-day retention cap (our 13-day TTL and daily purge (14-day maximum)) on public cache
  const purgedExpiredYouTubeEvidenceCount = await purgeExpiredPublicYouTubeEvidence(userUid, now);

  // 2. Run private user cleanup strictly inside RLS transaction, NEVER deleting saved/linked ideas
  return withDiscoverUserRls(userUid, async (tx) => {
    const savedRows = await tx
      .select({ id: discoverSavedIdeas.id, ideaId: discoverSavedIdeas.ideaId })
      .from(discoverSavedIdeas)
      .where(eq(discoverSavedIdeas.userUid, userUid));

    const linkRows = await tx
      .select({ id: discoverProjectLinks.id, ideaId: discoverProjectLinks.ideaId })
      .from(discoverProjectLinks)
      .where(eq(discoverProjectLinks.userUid, userUid));

    const protectedIdeaIds = Array.from(
      new Set([...savedRows.map((r) => r.ideaId), ...linkRows.map((r) => r.ideaId)])
    );

    let clearedFeedbackCount = 0;
    if (options.resetFeedbackHistory) {
      const deletedFeedback = await tx
        .delete(discoverIdeaFeedback)
        .where(eq(discoverIdeaFeedback.userUid, userUid))
        .returning({ id: discoverIdeaFeedback.id });
      clearedFeedbackCount = deletedFeedback.length;
    }

    let prunedStaleProposalsCount = 0;
    if (options.pruneStaleInactiveProposals !== false) {
      const staleConditions = [
        eq(discoverIdeaProposals.userUid, userUid),
        inArray(discoverIdeaProposals.status, ['invalidated', 'replaced', 'dismissed']),
        lt(discoverIdeaProposals.updatedAt, staleCutoff),
      ];
      if (protectedIdeaIds.length > 0) {
        staleConditions.push(notInArray(discoverIdeaProposals.id, protectedIdeaIds));
      }

      const deletedProposals = await tx
        .delete(discoverIdeaProposals)
        .where(and(...staleConditions))
        .returning({ id: discoverIdeaProposals.id });
      prunedStaleProposalsCount = deletedProposals.length;
    }

    const parts: string[] = [];
    if (options.resetFeedbackHistory) {
      parts.push(
        clearedFeedbackCount > 0
          ? `Reset ${clearedFeedbackCount} personalization feedback signal${clearedFeedbackCount === 1 ? '' : 's'}`
          : 'No feedback signals to reset'
      );
    }
    if (purgedExpiredYouTubeEvidenceCount > 0) {
      parts.push(`purged ${purgedExpiredYouTubeEvidenceCount} expired public evidence record${purgedExpiredYouTubeEvidenceCount === 1 ? '' : 's'}`);
    }
    if (prunedStaleProposalsCount > 0) {
      parts.push(`pruned ${prunedStaleProposalsCount} stale inactive proposal${prunedStaleProposalsCount === 1 ? '' : 's'}`);
    }
    parts.push(
      `preserved all ${savedRows.length} saved idea${savedRows.length === 1 ? '' : 's'} and ${linkRows.length} project link${linkRows.length === 1 ? '' : 's'}`
    );

    return {
      purgedExpiredYouTubeEvidenceCount,
      prunedStaleProposalsCount,
      clearedFeedbackCount,
      preservedSavedIdeasCount: savedRows.length,
      preservedProjectLinksCount: linkRows.length,
      message: `${parts.join('; ')}.`,
    };
  });
}

