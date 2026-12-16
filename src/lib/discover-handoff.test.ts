import test from 'node:test';
import assert from 'node:assert/strict';
import { eq, sql } from 'drizzle-orm';
import {
  PIPELINE_LONG_MAX_SEC,
  PIPELINE_LONG_MIN_SEC,
  PIPELINE_SHORT_MAX_SEC,
  PIPELINE_SHORT_MIN_SEC,
  alignIdeaDurationToPipeline,
  buildCreateHandoffFromProposal,
  isValidDiscoverIdeaId,
  prepareDiscoverProjectHandoff,
} from './discover-handoff.ts';
import { computeTrendExhaustionStatus } from './discover-ollama-generator.ts';
import {
  DEFAULT_DISCOVER_PREFERENCES,
  buildPhaseD1DemoProposals,
  createStableDiscoverId,
} from './discover-ideas.ts';
import { buildPublicEvidenceCacheKey } from './youtube-evidence.ts';
import { db } from '../db/index.ts';
import {
  discoverEvidenceCacheRuns,
  discoverEvidenceReferences,
  discoverIdeaBatches,
  discoverIdeaFeedback,
  discoverIdeaProposals,
  discoverPreferences,
  discoverProjectLinks,
  discoverSavedIdeas,
  profiles,
  projects,
} from '../db/schema.ts';
import {
  executeDiscoverCardAction,
  generateDiscoverIdeasForUser,
  getDiscoverWorkspaceForUser,
  linkDiscoverIdeaToProject,
  saveDiscoverPreferencesForUser,
  withDiscoverUserRls,
} from './discover-repository.ts';

test('Phase D4: alignIdeaDurationToPipeline and prepareDiscoverProjectHandoff align bounds honestly', () => {
  // Short-form 45s -> honestly aligned to 60s pipeline minimum
  const short45 = alignIdeaDurationToPipeline('short_form', 45);
  assert.equal(short45.alignedDurationSec, PIPELINE_SHORT_MIN_SEC);
  assert.equal(short45.durationAdjusted, true);
  assert.match(short45.durationAdjustmentNote || '', /45s.*60s|1m/i);

  // Short-form 90s -> within bounds, unadjusted
  const short90 = alignIdeaDurationToPipeline('short_form', 90);
  assert.equal(short90.alignedDurationSec, 90);
  assert.equal(short90.durationAdjusted, false);
  assert.equal(short90.durationAdjustmentNote, null);

  // Short-form 240s -> capped at 180s
  const shortCap = alignIdeaDurationToPipeline('short_form', 240);
  assert.equal(shortCap.alignedDurationSec, PIPELINE_SHORT_MAX_SEC);
  assert.equal(shortCap.durationAdjusted, true);

  // Long-form 240s (4m) -> adjusted to 300s (5m) minimum
  const long240 = alignIdeaDurationToPipeline('long_form', 240);
  assert.equal(long240.alignedDurationSec, PIPELINE_LONG_MIN_SEC);
  assert.equal(long240.durationAdjusted, true);
  assert.match(long240.durationAdjustmentNote || '', /4m.*5m/i);

  // Long-form 360s (6m) -> unadjusted
  const long360 = alignIdeaDurationToPipeline('long_form', 360);
  assert.equal(long360.alignedDurationSec, 360);
  assert.equal(long360.durationAdjusted, false);

  // Long-form 1200s (20m) -> capped at 900s (15m)
  const longCap = alignIdeaDurationToPipeline('long_form', 1200);
  assert.equal(longCap.alignedDurationSec, PIPELINE_LONG_MAX_SEC);
  assert.equal(longCap.durationAdjusted, true);

  // Full long-form handoff preserves chapters and capability note
  const longProposals = buildPhaseD1DemoProposals({
    prefs: DEFAULT_DISCOVER_PREFERENCES,
    batchId: 'dbatch_d4_test',
    formatType: 'long_form',
    count: 1,
  });
  const handoff = prepareDiscoverProjectHandoff(buildCreateHandoffFromProposal(longProposals[0]));
  assert.equal(handoff.formatType, 'long_form');
  assert.equal(handoff.aspectRatio, '16:9');
  assert.equal(handoff.targetPlatform, 'YouTube');
  assert.match(handoff.composedPrompt, /Chapter Plan:/);
  assert.ok(handoff.pipelineCapabilityNote);

  // Idea ID validator
  assert.equal(isValidDiscoverIdeaId('didea_0123456789abcdef'), true);
  assert.equal(isValidDiscoverIdeaId('didea_short'), false);
  assert.equal(isValidDiscoverIdeaId("didea_12345678'; DROP TABLE"), false);
  assert.equal(isValidDiscoverIdeaId(null), false);
});

test('Phase D4: computeTrendExhaustionStatus accurately reports unused vs exhausted cached signals', () => {
  const empty = computeTrendExhaustionStatus({
    availableEvidenceIds: [],
    previouslyUsedEvidenceIds: [],
  });
  assert.equal(empty.exhausted, false);
  assert.equal(empty.notice, null);

  const partial = computeTrendExhaustionStatus({
    availableEvidenceIds: ['devid_1', 'devid_2'],
    previouslyUsedEvidenceIds: ['devid_1'],
  });
  assert.equal(partial.exhausted, false);
  assert.equal(partial.unusedCount, 1);

  const exhausted = computeTrendExhaustionStatus({
    availableEvidenceIds: ['devid_1', 'devid_2'],
    previouslyUsedEvidenceIds: ['devid_1', 'devid_2', 'devid_old'],
  });
  assert.equal(exhausted.exhausted, true);
  assert.equal(exhausted.unusedCount, 0);
  assert.match(exhausted.notice || '', /Update trend data/i);
});

test('Phase D4 Live Cloud SQL Integration: feedback-driven generation, trend exhaustion disclosure, discover_project_links provenance, and strict cross-user RLS', async () => {
  const ts = Date.now();
  const userA = `test_d4_a_${ts}`;
  const userB = `test_d4_b_${ts}`;
  const uniqueNiche = `Personal Finance D4 ${ts}`;
  const seededRunId = `drun_d4_${ts}`;
  const seededEvidenceId = `devid_d4_${ts}`;
  const queryKey = buildPublicEvidenceCacheKey({
    queryType: 'niche_search',
    region: 'US',
    language: 'en',
    normalizedQuery: uniqueNiche,
  });

  try {
    // 1. Seed 2 isolated user profiles + preferences
    await db.insert(profiles).values([
      { uid: userA, email: `${userA}@test.local`, displayName: 'Phase D4 User A' },
      { uid: userB, email: `${userB}@test.local`, displayName: 'Phase D4 User B' },
    ]);

    await saveDiscoverPreferencesForUser(userA, {
      ...DEFAULT_DISCOVER_PREFERENCES,
      primaryNiche: uniqueNiche,
      subniches: ['Index Funds', 'Budgeting'],
    });
    await getDiscoverWorkspaceForUser(userB);

    // 2. Seed 1 cached public YouTube evidence signal for uniqueNiche
    const now = new Date();
    const expires = new Date(now.getTime() + 60 * 60 * 1000);
    const purgeAt = new Date(now.getTime() + 14 * 24 * 60 * 60 * 1000);

    await withDiscoverUserRls(userA, async (tx) => {
      await tx.insert(discoverEvidenceCacheRuns).values({
        id: seededRunId,
        cacheKey: queryKey,
        provider: 'youtube_data_api',
        queryType: 'niche_search',
        region: 'US',
        language: 'en',
        categoryId: null,
        normalizedQuery: uniqueNiche,
        status: 'ok',
        itemCount: 1,
        errorMessage: null,
        retrievedAt: now,
        expiresAt: expires,
        retentionPurgeAt: purgeAt,
      });

      await tx.insert(discoverEvidenceReferences).values({
        id: seededEvidenceId,
        userUid: null,
        provider: 'youtube_data_api',
        queryType: 'niche_search',
        queryKey,
        sourceUrl: 'https://www.youtube.com/watch?v=testD4Vid99',
        sourceIdentifier: 'testD4Vid99',
        titleOrTopic: 'Paycheck Allocation Rules Explained Clearly',
        publishedAt: now,
        retrievedAt: now,
        region: 'US',
        language: 'en',
        metricsJson: {
          viewCount: 95000,
          likeCount: 4100,
          commentCount: 220,
          categoryId: '27',
          channelTitle: 'Clarity Finance',
          chartRank: null,
        },
        assessmentJson: {
          evidenceLabel: 'popular_now',
          growthStatus: 'insufficient_history',
          observationCount: 1,
          viewDelta: null,
          hoursBetweenObservations: null,
          honestyNote: 'Public YouTube search result.',
        },
        metricObservedAt: now,
        expiresAt: expires,
        retentionPurgeAt: purgeAt,
        isDemo: false,
      });
    });

    // 3. Record structured feedback: 'avoid_topic' ("Options trading") + 'more_like_this'
    const wsA1 = await getDiscoverWorkspaceForUser(userA);
    await executeDiscoverCardAction(userA, {
      action: 'dismiss',
      ideaId: wsA1.shortFormProposals[0].id,
      feedbackType: 'avoid_topic',
      topicNote: 'Options trading',
    });
    await executeDiscoverCardAction(userA, {
      action: 'more_like_this',
      ideaId: wsA1.shortFormProposals[1].id,
    });

    // 4. Generate batch 1: verify feedback signals passed in prompt AND 'Options trading' idea rejected!
    let capturedBody1 = '';
    const gen1 = await generateDiscoverIdeasForUser(userA, {
      formatType: 'short_form',
      count: 2,
      apiKeyOverride: 'test_ollama_d4_key',
      baseUrlOverride: 'https://ollama.example.test/v1',
      fetchImpl: async (_url, init) => {
        capturedBody1 = String(init?.body || '');
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    ideas: [
                      // Violates feedback avoid_topic 'Options trading' -> MUST be rejected!
                      {
                        title: 'Quick Options trading Strategy For Beginners',
                        openingHook: 'Learn Options trading in 45 seconds without losing sleep.',
                        originalAngle: 'Simple breakdown of basic contracts.',
                        audienceFit: 'Fits young adults learning finance.',
                        niche: 'Investing',
                        suggestedDurationSec: 45,
                        videoPrompt: 'Create a 45-second video explaining Options trading basics cleanly.',
                        outline: ['Hook', 'Core point', 'Closing tip'],
                        evidenceIds: [seededEvidenceId],
                        suggestedEvidenceLabel: 'popular_now',
                      },
                      // Valid idea grounded in seededEvidenceId
                      {
                        title: 'Three-Transfer Payday Automation For First Apartments',
                        openingHook: 'Automate rent, bills, and savings in three scheduled transfers.',
                        originalAngle: 'Visual timeline showing exact transfer timing after payday.',
                        audienceFit: 'Clear, hype-free guidance for US young adults.',
                        niche: 'Budgeting',
                        suggestedDurationSec: 45,
                        videoPrompt: 'Create a clean 45-second vertical explainer showing a 3-transfer payday workflow for renters.',
                        outline: ['0-5s Hook', '5-25s Three transfers', '25-45s Quick setup checklist'],
                        evidenceIds: [seededEvidenceId],
                        suggestedEvidenceLabel: 'popular_now',
                      },
                      // Second valid idea
                      {
                        title: 'Five-Minute Roth IRA Versus Emergency Fund Decision Tree',
                        openingHook: 'Not sure whether to save cash or invest first? Follow this two-step check.',
                        originalAngle: 'Simple yes/no flowchart replacing vague financial advice.',
                        audienceFit: 'Direct clarity for young adults starting out.',
                        niche: 'Index Funds',
                        suggestedDurationSec: 45,
                        videoPrompt: 'Create a 45-second vertical visual flowchart comparing emergency cash cushion and index investing.',
                        outline: ['0-5s Hook', '5-25s Two-step decision tree', '25-45s Actionable takeaway'],
                        evidenceIds: [],
                        suggestedEvidenceLabel: 'evergreen',
                      },
                    ],
                  }),
                },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      },
    });

    assert.equal(gen1.generation.status, 'ok');
    assert.equal(gen1.generation.trendExhausted, false);
    assert.match(capturedBody1, /Options trading/);
    assert.equal(gen1.generation.generatedCount, 2);
    assert.ok(gen1.generation.rejectedIssues.some((r) => r.includes('topicsToAvoid')));

    // 5. Generate batch 2: seededEvidenceId was already used in batch 1 -> trendExhausted MUST be true!
    const gen2 = await generateDiscoverIdeasForUser(userA, {
      formatType: 'short_form',
      count: 2,
      apiKeyOverride: 'test_ollama_d4_key',
      baseUrlOverride: 'https://ollama.example.test/v1',
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    ideas: [
                      {
                        title: 'Annual Insurance Deductible Check Before Lease Renewal',
                        openingHook: 'Check these two policy numbers before renewing your apartment lease.',
                        originalAngle: 'Practical annual savings audit with zero hype.',
                        audienceFit: 'Helpful for US young adults managing fixed costs.',
                        niche: 'Budgeting',
                        suggestedDurationSec: 45,
                        videoPrompt: 'Create a calm 45-second vertical explainer reviewing renters insurance deductibles.',
                        outline: ['Hook', 'Policy review', 'Checklist'],
                        evidenceIds: [],
                        suggestedEvidenceLabel: 'evergreen',
                      },
                      {
                        title: 'Zero-Guilt Fun Money Bucket For Tight Monthly Budgets',
                        openingHook: 'Cutting every treat makes budgets fail—isolate one small bucket instead.',
                        originalAngle: 'Behavioral finance rule for sticking to a monthly plan.',
                        audienceFit: 'Practical tone for young adults.',
                        niche: 'Budgeting',
                        suggestedDurationSec: 45,
                        videoPrompt: 'Create a 45-second vertical video showing how a fixed fun-money allowance prevents overspending.',
                        outline: ['Hook', 'Why strict budgets snap', 'Simple percentage split'],
                        evidenceIds: [],
                        suggestedEvidenceLabel: 'niche_inspiration',
                      },
                    ],
                  }),
                },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        ),
    });

    assert.equal(gen2.generation.status, 'ok');
    assert.equal(gen2.generation.trendExhausted, true);
    assert.match(gen2.generation.trendExhaustionNotice || '', /Update trend data/i);

    // 6. Traceable Project Handoff & discover_project_links persistence + cross-user RLS check
    const acceptedIdea = gen2.workspace.shortFormProposals.find((p) => !p.isDemo);
    assert.ok(acceptedIdea, 'Accepted non-demo idea should exist');

    const [projA] = await db
      .insert(projects)
      .values({
        userUid: userA,
        title: acceptedIdea.title,
        description: acceptedIdea.videoPrompt,
        formatType: 'short_form',
        targetDurationSec: 60,
        aspectRatio: '9:16',
        status: 'draft',
      })
      .returning();

    const [projB] = await db
      .insert(projects)
      .values({
        userUid: userB,
        title: 'User B Project',
        description: 'Unrelated project prompt',
        formatType: 'short_form',
        targetDurationSec: 60,
        aspectRatio: '9:16',
        status: 'draft',
      })
      .returning();

    // User B MUST NOT be able to link User A's idea!
    const crossLinkAttempt = await linkDiscoverIdeaToProject(userB, {
      ideaId: acceptedIdea.id,
      projectId: projB.id,
      editedPrompt: 'Unauthorized hijack attempt',
    });
    assert.equal(crossLinkAttempt, null, 'User B must never be able to link User A idea');

    // User A links their own accepted idea to projA
    const linkRecord = await linkDiscoverIdeaToProject(userA, {
      ideaId: acceptedIdea.id,
      projectId: projA.id,
      editedPrompt: `${acceptedIdea.videoPrompt} (director custom edit)`,
      targetDurationSec: 60,
      formatType: 'short_form',
    });

    assert.ok(linkRecord, 'Valid owner link must be created');
    assert.equal(linkRecord!.projectId, projA.id);
    assert.equal(linkRecord!.ideaId, acceptedIdea.id);

    // Workspace reflects status='used' & linkedProjectId in both Saved ideas and active feed
    const wsAfterLink = await getDiscoverWorkspaceForUser(userA);
    const savedMatch = wsAfterLink.savedIdeas.find((s) => s.ideaId === acceptedIdea.id);
    assert.ok(savedMatch, 'Used idea must be preserved in Saved ideas');
    assert.equal(savedMatch!.status, 'used');
    assert.equal(savedMatch!.linkedProjectId, projA.id);

    // RLS prevents User B from reading User A's discover_project_links
    const userBLinks = await withDiscoverUserRls(userB, async (tx) =>
      tx
        .select()
        .from(discoverProjectLinks)
        .where(eq(discoverProjectLinks.ideaId, acceptedIdea.id))
    );
    assert.equal(userBLinks.length, 0, 'User B must see 0 project links belonging to User A');
  } finally {
    await withDiscoverUserRls(userA, async (tx) => {
      await tx.delete(discoverProjectLinks).where(eq(discoverProjectLinks.userUid, userA));
      await tx.delete(discoverSavedIdeas).where(eq(discoverSavedIdeas.userUid, userA));
      await tx.delete(discoverIdeaFeedback).where(eq(discoverIdeaFeedback.userUid, userA));
      await tx.delete(discoverIdeaProposals).where(eq(discoverIdeaProposals.userUid, userA));
      await tx.delete(discoverIdeaBatches).where(eq(discoverIdeaBatches.userUid, userA));
      await tx.delete(discoverPreferences).where(eq(discoverPreferences.userUid, userA));
      await tx.delete(discoverEvidenceReferences).where(eq(discoverEvidenceReferences.id, seededEvidenceId));
      await tx.delete(discoverEvidenceCacheRuns).where(eq(discoverEvidenceCacheRuns.id, seededRunId));
    }).catch(() => undefined);
    await db.execute(sql`DELETE FROM profiles WHERE uid IN (${userA}, ${userB})`).catch(() => undefined);
  }
});
