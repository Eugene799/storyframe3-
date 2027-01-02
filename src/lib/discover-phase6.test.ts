import test from 'node:test';
import assert from 'node:assert/strict';
import 'dotenv/config';
import { and, eq, inArray } from 'drizzle-orm';
import { db } from '../db/index.ts';
import {
  profiles,
  projects,
  providerUsage,
  discoverEvidenceCacheRuns,
  discoverEvidenceReferences,
  discoverEvidenceObservations,
  discoverProductEvents,
} from '../db/schema.ts';
import {
  DEFAULT_DISCOVER_PREFERENCES,
  buildPhaseD1DemoProposals,
  computeDiscoverIdeaMatchScore,
} from './discover-ideas.ts';
import {
  StaleDiscoverRequestError,
  executeDiscoverCardAction,
  generateDiscoverIdeasForUser,
  getDiscoverComplianceSummaryForUser,
  getDiscoverWorkspaceForUser,
  linkDiscoverIdeaToProject,
  recordDiscoverIdeaViews,
  saveDiscoverPreferencesForUser,
  withDiscoverUserRls,
} from './discover-repository.ts';
import {
  getCachedTrendEvidenceForUser,
  purgeExpiredPublicYouTubeEvidenceDetailed,
  refreshPublicTrendEvidenceForUser,
} from './discover-evidence-repository.ts';
import { verifyDiscoverCronAuthorization } from './discover-retention.ts';
import { buildPublicEvidenceCacheKey } from './youtube-evidence.ts';
import { enforceRateLimit, RateLimitError } from './rate-limit.ts';
import {
  buildCreateHandoffFromProposal,
  buildShortClipHandoffFromLongFormProposal,
  prepareDiscoverProjectHandoff,
} from './discover-handoff.ts';

test('Phase D6: Idea-Match Score explains all 4 components transparently and never claims a viral score', () => {
  const demoShort = buildPhaseD1DemoProposals({
    prefs: DEFAULT_DISCOVER_PREFERENCES,
    batchId: 'dbatch_match_test',
    formatType: 'short_form',
    count: 1,
  })[0];

  const demoScore = computeDiscoverIdeaMatchScore(demoShort, DEFAULT_DISCOVER_PREFERENCES);
  assert.ok(demoScore.score >= 0 && demoScore.score <= 100);
  assert.equal(demoScore.components.length, 4);
  const sum = demoScore.components.reduce((acc, c) => acc + c.points, 0);
  assert.equal(sum, demoScore.score, 'Score must equal exact sum of disclosed components');
  assert.match(demoScore.limitationNote, /NOT a viral score/i);
  assert.match(demoScore.limitationNote, /NOT predict views/i);

  // Live YouTube-grounded non-demo card should score higher on evidence_grounding than demo card
  const liveGrounded = {
    ...demoShort,
    isDemo: false,
    evidenceStatus: 'popular_now' as const,
    evidenceIds: ['devid_live_1', 'devid_live_2'],
  };
  const liveScore = computeDiscoverIdeaMatchScore(liveGrounded, DEFAULT_DISCOVER_PREFERENCES);
  const demoEv = demoScore.components.find((c) => c.key === 'evidence_grounding')!;
  const liveEv = liveScore.components.find((c) => c.key === 'evidence_grounding')!;
  assert.ok(liveEv.points > demoEv.points);

  // Topics-to-avoid violation zeroes niche_alignment points
  const avoided = {
    ...liveGrounded,
    title: 'Crypto hype payday loans trick',
  };
  const avoidedScore = computeDiscoverIdeaMatchScore(avoided, {
    ...DEFAULT_DISCOVER_PREFERENCES,
    topicsToAvoid: ['crypto hype', 'payday loans'],
  });
  const avoidedNiche = avoidedScore.components.find((c) => c.key === 'niche_alignment')!;
  assert.equal(avoidedNiche.points, 0);
});

test('Phase D6: Server-side rate limit rejects burst abuse cleanly with HTTP 429', () => {
  const uid = `rate_test_${Date.now()}`;
  for (let i = 0; i < 3; i++) {
    enforceRateLimit({
      bucket: 'phase6_burst_test',
      userUid: uid,
      maxRequests: 3,
      windowMs: 60_000,
      label: 'Discover burst test',
    });
  }
  assert.throws(
    () =>
      enforceRateLimit({
        bucket: 'phase6_burst_test',
        userUid: uid,
        maxRequests: 3,
        windowMs: 60_000,
        label: 'Discover burst test',
      }),
    (err: unknown) => err instanceof RateLimitError && err.statusCode === 429
  );
});

test('Phase D6: Long-form capability disclosure and short-clip extraction remain honest', () => {
  const longIdea = buildPhaseD1DemoProposals({
    prefs: DEFAULT_DISCOVER_PREFERENCES,
    batchId: 'dbatch_long_disc',
    formatType: 'long_form',
    count: 1,
  })[0];

  assert.ok(longIdea.longFormMeta, 'Long-form idea must include chapters and short clips');
  assert.ok(longIdea.longFormMeta.chapters.length >= 3);
  assert.ok(longIdea.longFormMeta.extractableShortClips.length >= 2);
  assert.match(longIdea.longFormMeta.pipelineCapabilityNote, /chapter|scene|storyboard/i);

  const longHandoff = buildCreateHandoffFromProposal(longIdea);
  assert.equal(longHandoff.formatType, 'long_form');
  assert.ok(longHandoff.targetDurationSec >= 300 && longHandoff.targetDurationSec <= 900);

  const clipHandoff = buildShortClipHandoffFromLongFormProposal(longIdea, 0);
  assert.ok(clipHandoff);
  assert.equal(clipHandoff.formatType, 'short_form');
  assert.equal(clipHandoff.aspectRatio, '9:16');
  const preparedClip = prepareDiscoverProjectHandoff(clipHandoff);
  assert.ok(preparedClip.alignedDurationSec >= 60 && preparedClip.alignedDurationSec <= 180);
});

test('Phase D6 Live Cloud SQL Integration: stale requests, quota failure, cache expiry, cost ledger, all 5 product events, and strict user isolation', async () => {
  const suffix = `p6_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const userA = `test_${suffix}_a`;
  const userB = `test_${suffix}_b`;
  const uniqueNiche = `Phase6 Audit Niche ${suffix}`;
  const searchCacheKey = buildPublicEvidenceCacheKey({
    queryType: 'niche_search',
    region: 'US',
    language: 'en',
    normalizedQuery: uniqueNiche,
  });
  let createdProjectId: number | null = null;

  try {
    // 1. Seed two isolated users
    await db.insert(profiles).values([
      { uid: userA, email: `${userA}@test.local`, displayName: 'Phase D6 User A' },
      { uid: userB, email: `${userB}@test.local`, displayName: 'Phase D6 User B' },
    ]);

    // 2. Preference persistence
    const savedPrefs = await saveDiscoverPreferencesForUser(userA, {
      ...DEFAULT_DISCOVER_PREFERENCES,
      primaryNiche: uniqueNiche,
      subniches: ['Cash Flow Audits', 'Index Fund Basics'],
      shortFormDurationSec: 60,
      longFormDurationSec: 360,
    });
    assert.equal(savedPrefs.workspace.preferences.primaryNiche, uniqueNiche);
    const oldFingerprint = savedPrefs.workspace.preferences.preferenceFingerprint;

    // 3. Stale Request Handling: outdated fingerprint rejected BEFORE calling Ollama (0 calls)
    let ollamaCalls = 0;
    await assert.rejects(
      () =>
        generateDiscoverIdeasForUser(userA, {
          formatType: 'short_form',
          expectedPreferenceFingerprint: '0000000000000000000000000000dead',
          apiKeyOverride: 'test_ollama_key',
          fetchImpl: (async () => {
            ollamaCalls += 1;
            return new Response('{}', { status: 200 });
          }) as typeof fetch,
        }),
      (err: unknown) => err instanceof StaleDiscoverRequestError && err.status === 409
    );
    assert.equal(ollamaCalls, 0, 'Stale preference fingerprint must abort before calling Ollama');

    // 4. Provider Quota Failure (HTTP 403 quotaExceeded) on cold cache -> honest quota_exhausted + logged in cost ledger
    const quotaFailFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          error: {
            code: 403,
            message: 'The request cannot be completed because you have exceeded your quota.',
            errors: [{ reason: 'quotaExceeded' }],
          },
        }),
        { status: 403, headers: { 'Content-Type': 'application/json' } }
      );

    const quotaRes = await refreshPublicTrendEvidenceForUser({
      userUid: userA,
      nicheQuery: uniqueNiche,
      region: 'US',
      language: 'en',
      mode: 'niche_search',
      forceRefresh: true,
      apiKeyOverride: 'test_yt_key',
      fetchImpl: quotaFailFetch,
    });
    assert.equal(quotaRes.overallStatus, 'quota_exhausted');
    assert.equal(quotaRes.items.length, 0, 'Must never fabricate items on quota exhaustion');

    // 5. Cache Expiry & Stale Cache Fallback: seed an expired-TTL (within 14d retention) public cache entry,
    // verify passive read marks it stale_cache, and verify quota failure falls back honestly to stale_cache
    const now = new Date();
    const expiredAt = new Date(now.getTime() - 2 * 60 * 60 * 1000);
    const futureRetention = new Date(now.getTime() + 10 * 24 * 60 * 60 * 1000);

    await withDiscoverUserRls(userA, async (tx) => {
      await tx.insert(discoverEvidenceCacheRuns).values({
        id: `dcache_${suffix}`,
        cacheKey: searchCacheKey,
        provider: 'youtube_data_api',
        queryType: 'niche_search',
        region: 'US',
        language: 'en',
        normalizedQuery: uniqueNiche,
        status: 'ok',
        itemCount: 1,
        retrievedAt: new Date(now.getTime() - 4 * 60 * 60 * 1000),
        expiresAt: expiredAt,
        retentionPurgeAt: futureRetention,
      });
      await tx.insert(discoverEvidenceReferences).values({
        id: `devid_${suffix}`,
        userUid: null,
        provider: 'youtube_data_api',
        queryType: 'niche_search',
        queryKey: searchCacheKey,
        sourceUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
        sourceIdentifier: 'dQw4w9WgXcQ',
        titleOrTopic: 'Cash Flow Habits for Young Adults Explained Clearly',
        publishedAt: new Date(now.getTime() - 24 * 60 * 60 * 1000),
        retrievedAt: new Date(now.getTime() - 4 * 60 * 60 * 1000),
        region: 'US',
        language: 'en',
        metricsJson: {
          source: 'youtube_data_api',
          queryType: 'niche_search',
          viewCount: 54000,
          likeCount: 2100,
          commentCount: 140,
          channelTitle: 'Finance Lab',
        },
        assessmentJson: {
          source: 'application_derived',
          notOfficialYouTubeMetric: true,
          evidenceLabel: 'popular_now',
          growthStatus: 'insufficient_history',
          honestyNote: 'Single timestamped observation.',
        },
        metricObservedAt: new Date(now.getTime() - 4 * 60 * 60 * 1000),
        expiresAt: expiredAt,
        retentionPurgeAt: futureRetention,
        isDemo: false,
      });
    });

    const stalePassive = await getCachedTrendEvidenceForUser({
      userUid: userA,
      nicheQuery: uniqueNiche,
      region: 'US',
      language: 'en',
      apiKeyOverride: 'test_yt_key',
    });
    assert.equal(stalePassive.sources.nicheSearch.isStale, true);
    assert.equal(stalePassive.sources.nicheSearch.status, 'stale_cache');

    const staleQuotaFallback = await refreshPublicTrendEvidenceForUser({
      userUid: userA,
      nicheQuery: uniqueNiche,
      region: 'US',
      language: 'en',
      mode: 'niche_search',
      forceRefresh: true,
      apiKeyOverride: 'test_yt_key',
      fetchImpl: quotaFailFetch,
    });
    assert.equal(staleQuotaFallback.sources.nicheSearch.status, 'stale_cache');
    assert.equal(staleQuotaFallback.sources.nicheSearch.isStale, true);
    assert.equal(staleQuotaFallback.items.length, 1);

    // 6. Ollama Idea Generation -> non-repetitive refresh + cost ledger logging ($0 media spend)
    const makeMockOllamaFetch = (title: string, hook: string): typeof fetch =>
      (async () =>
        new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    ideas: [
                      {
                        title,
                        openingHook: hook,
                        originalAngle: 'Walk through one concrete 60-second personal budgeting framework without hype.',
                        audienceFit: 'Clear step-by-step audit for young adults without hype.',
                        suggestedDurationSec: 60,
                        contentGoal: 'educate',
                        niche: 'Cash Flow Audits',
                        videoPrompt:
                          'Create a 60-second 9:16 editorial explainer walking through a clear budgeting breakdown with calm pacing and crisp typography.',
                        outline: [
                          'Open with the single practical question',
                          'Show the 3-bucket 60-second checklist',
                          'End with one concrete action to review today',
                        ],
                        evidenceIds: [`devid_${suffix}`],
                        evidenceStatus: 'popular_now',
                        evidenceNote: 'Grounded in cached public YouTube cash flow explainer signal.',
                      },
                    ],
                  }),
                },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )) as typeof fetch;

    const batch1 = await generateDiscoverIdeasForUser(userA, {
      formatType: 'short_form',
      count: 1,
      expectedPreferenceFingerprint: oldFingerprint,
      apiKeyOverride: 'test_ollama_key',
      fetchImpl: makeMockOllamaFetch(
        '3 Recurring Subscription Leaks Under $20/Month',
        'Why do small recurring charges quietly drain starter savings?'
      ),
    });
    assert.equal(batch1.generation.status, 'ok');
    assert.equal(batch1.generation.generatedCount, 1);
    const idea1 = batch1.workspace.shortFormProposals[0];
    assert.ok(idea1 && idea1.id.startsWith('didea_'));

    // 7. All 5 Product Events + Deduplication + Non-Performance Disclaimer
    // 7a. idea_viewed (plus dedupe check + cross-user rejection)
    const viewedFirst = await recordDiscoverIdeaViews(userA, [idea1.id], 'short_form');
    assert.equal(viewedFirst, 1);
    const viewedDuplicate = await recordDiscoverIdeaViews(userA, [idea1.id], 'short_form');
    assert.equal(viewedDuplicate, 0, 'Duplicate view within 30m window must be deduplicated');
    const crossUserView = await recordDiscoverIdeaViews(userB, [idea1.id], 'short_form');
    assert.equal(crossUserView, 0, 'User B must not be able to log views on User A ideas');

    // 7b. idea_saved
    await executeDiscoverCardAction(userA, { action: 'save', ideaId: idea1.id });

    // 7c. Non-repetitive refresh preserves saved idea & generates a different idea
    const batch2 = await generateDiscoverIdeasForUser(userA, {
      formatType: 'short_form',
      count: 1,
      expectedPreferenceFingerprint: oldFingerprint,
      apiKeyOverride: 'test_ollama_key',
      fetchImpl: makeMockOllamaFetch(
        'Emergency Fund Split: Checking vs High-Yield Account',
        'How much cash should stay in everyday checking versus an emergency bucket?'
      ),
    });
    assert.equal(batch2.generation.status, 'ok');
    assert.equal(batch2.generation.preservedSavedCount, 1);
    const idea2 = batch2.workspace.shortFormProposals[0];
    assert.notEqual(idea2.title, idea1.title, 'Refresh must produce a distinct non-repetitive angle');

    // 7d. idea_dismissed
    await executeDiscoverCardAction(userA, {
      action: 'dismiss',
      ideaId: idea2.id,
      feedbackType: 'not_interested',
    });

    // 7e. idea_used + project_completed via linkDiscoverIdeaToProject
    const [proj] = await db
      .insert(projects)
      .values({
        userUid: userA,
        title: idea1.title,
        description: idea1.videoPrompt,
        formatType: 'short_form',
        targetDurationSec: 60,
        aspectRatio: '9:16',
        status: 'completed',
      })
      .returning();
    createdProjectId = proj.id;

    const link = await linkDiscoverIdeaToProject(userA, {
      ideaId: idea1.id,
      projectId: proj.id,
      editedPrompt: idea1.videoPrompt,
      targetDurationSec: 60,
      formatType: 'short_form',
      projectStatus: 'completed',
    });
    assert.ok(link);

    // 8. Verify Compliance Summary reports all 5 private workflow events + non-performance disclaimer
    const summaryA = await getDiscoverComplianceSummaryForUser(userA);
    assert.equal(summaryA.productEvents.ideaViewed, 1);
    assert.equal(summaryA.productEvents.ideaSaved, 1);
    assert.equal(summaryA.productEvents.ideaDismissed, 1);
    assert.equal(summaryA.productEvents.ideaUsed, 1);
    assert.equal(summaryA.productEvents.projectCompleted, 1);
    assert.match(summaryA.productEvents.workflowOnlyDisclaimer, /NOT proof of public/i);

    // 9. Verify Strict User Isolation (User B sees 0 of User A's events, saved ideas, or project links)
    await getDiscoverWorkspaceForUser(userB);
    const summaryB = await getDiscoverComplianceSummaryForUser(userB);
    assert.equal(summaryB.productEvents.ideaViewed, 0);
    assert.equal(summaryB.productEvents.ideaSaved, 0);
    assert.equal(summaryB.productEvents.ideaDismissed, 0);
    assert.equal(summaryB.productEvents.ideaUsed, 0);
    assert.equal(summaryB.productEvents.projectCompleted, 0);
    assert.equal(summaryB.savedIdeasCount, 0);
    assert.equal(summaryB.linkedProjectsCount, 0);

    // Direct RLS check on discover_product_events table
    const userBEventsRaw = await withDiscoverUserRls(userB, async (tx) =>
      tx.select({ id: discoverProductEvents.id }).from(discoverProductEvents)
    );
    assert.equal(userBEventsRaw.length, 0, 'RLS must hide all of User A product events from User B');

    // 10. Verify Cost Ledger entries for Discover Ideas: YouTube + Ollama logged, $0 cost, ZERO media spend
    const usageRows = await db
      .select()
      .from(providerUsage)
      .where(eq(providerUsage.userUid, userA));
    const ytRows = usageRows.filter((r) => r.providerName === 'youtube_data_api');
    const ollamaRows = usageRows.filter(
      (r) => r.providerName === 'ollama_cloud' && r.taskType === 'discover_ideas_generation'
    );
    const mediaRows = usageRows.filter((r) =>
      ['image', 'video', 'speech', 'rendering'].includes(r.taskType)
    );

    assert.ok(ytRows.length >= 2, 'Live YouTube quota-failure checks must be logged in cost ledger');
    assert.equal(ollamaRows.length, 2, 'Both Ollama ideation batches must be logged in cost ledger');
    assert.equal(
      usageRows.reduce((acc, r) => acc + r.costUsd, 0),
      0,
      'Discover trend checks and idea refreshes must incur $0.00 media charges'
    );
    assert.equal(mediaRows.length, 0, 'Zero media generation usage rows allowed during Discover refresh');
  } finally {
    if (createdProjectId) {
      await db.delete(projects).where(eq(projects.id, createdProjectId));
    }
    await withDiscoverUserRls(userA, async (tx) => {
      await tx
        .delete(discoverEvidenceReferences)
        .where(eq(discoverEvidenceReferences.queryKey, searchCacheKey));
      await tx
        .delete(discoverEvidenceCacheRuns)
        .where(eq(discoverEvidenceCacheRuns.cacheKey, searchCacheKey));
      await tx
        .delete(discoverEvidenceObservations)
        .where(
          and(
            eq(discoverEvidenceObservations.provider, 'youtube_data_api'),
            eq(discoverEvidenceObservations.sourceIdentifier, 'dQw4w9WgXcQ')
          )
        );
    });
    await db.delete(providerUsage).where(inArray(providerUsage.userUid, [userA, userB]));
    await db.delete(profiles).where(inArray(profiles.uid, [userA, userB]));
  }
});

test('Phase D6: Scheduled retention cron authorization fails closed and validates Bearer or x-cron-secret', () => {
  const unconfigured = verifyDiscoverCronAuthorization({
    configuredSecret: '',
    authorization: 'Bearer some-long-secret-token-value',
  });
  assert.equal(unconfigured.ok, false);
  assert.equal(unconfigured.status, 503);

  const placeholder = verifyDiscoverCronAuthorization({
    configuredSecret: 'example_placeholder_cron_secret_1234',
    authorization: 'Bearer example_placeholder_cron_secret_1234',
  });
  assert.equal(placeholder.ok, false);
  assert.equal(placeholder.status, 503);

  const validSecret = 'prod_cron_secret_9f8e7d6c5b4a3210fedcba';
  const missing = verifyDiscoverCronAuthorization({ configuredSecret: validSecret });
  assert.equal(missing.ok, false);
  assert.equal(missing.status, 401);

  const invalid = verifyDiscoverCronAuthorization({
    configuredSecret: validSecret,
    authorization: 'Bearer wrong_secret_value_1234567890',
  });
  assert.equal(invalid.ok, false);
  assert.equal(invalid.status, 401);

  const bearerOk = verifyDiscoverCronAuthorization({
    configuredSecret: validSecret,
    authorization: `Bearer ${validSecret}`,
  });
  assert.equal(bearerOk.ok, true);
  assert.equal(bearerOk.status, 200);

  const headerOk = verifyDiscoverCronAuthorization({
    configuredSecret: validSecret,
    cronSecretHeader: validSecret,
  });
  assert.equal(headerOk.ok, true);
  assert.equal(headerOk.status, 200);
});

test('Phase D6: Scheduled 14-day public trend-cache purge removes expired public rows cleanly', async () => {
  const cacheKey = `yt_search:US:en:retention_test_${Date.now()}`;
  const pastPurge = new Date(Date.now() - 60_000);
  const retrievedAt = new Date(Date.now() - 15 * 24 * 60 * 60 * 1000);
  const runId = `dcache_ret_${Date.now().toString(16)}`;
  const refId = `devid_ret_${Date.now().toString(16)}`;
  const obsId = `dobs_ret_${Date.now().toString(16)}`;

  try {
    await withDiscoverUserRls('system:retention_cleanup', async (tx) => {
      await tx.insert(discoverEvidenceCacheRuns).values({
        id: runId,
        cacheKey,
        provider: 'youtube_data_api',
        queryType: 'niche_search',
        region: 'US',
        language: 'en',
        categoryId: '27',
        normalizedQuery: 'retention test',
        status: 'ok',
        itemCount: 1,
        retrievedAt,
        expiresAt: pastPurge,
        retentionPurgeAt: pastPurge,
      });

      await tx.insert(discoverEvidenceReferences).values({
        id: refId,
        userUid: null,
        provider: 'youtube_data_api',
        queryType: 'niche_search',
        queryKey: cacheKey,
        sourceUrl: 'https://www.youtube.com/watch?v=retTest1234',
        sourceIdentifier: 'retTest1234',
        titleOrTopic: 'Expired public retention test entry',
        region: 'US',
        language: 'en',
        retrievedAt,
        expiresAt: pastPurge,
        retentionPurgeAt: pastPurge,
      });

      await tx.insert(discoverEvidenceObservations).values({
        id: obsId,
        provider: 'youtube_data_api',
        sourceIdentifier: 'retTest1234',
        region: 'US',
        viewCount: 1000,
        observedAt: retrievedAt,
        retentionPurgeAt: pastPurge,
      });
    });

    const purgeResult = await purgeExpiredPublicYouTubeEvidenceDetailed('system:retention_cleanup');
    assert.ok(purgeResult.purgedReferences >= 1);
    assert.ok(purgeResult.purgedCacheRuns >= 1);
    assert.ok(purgeResult.purgedObservations >= 1);
    assert.equal(purgeResult.retentionWindowDays, 13);
  } finally {
    await withDiscoverUserRls('system:retention_cleanup', async (tx) => {
      await tx.delete(discoverEvidenceReferences).where(eq(discoverEvidenceReferences.id, refId));
      await tx.delete(discoverEvidenceCacheRuns).where(eq(discoverEvidenceCacheRuns.id, runId));
      await tx.delete(discoverEvidenceObservations).where(eq(discoverEvidenceObservations.id, obsId));
    });
  }
});

