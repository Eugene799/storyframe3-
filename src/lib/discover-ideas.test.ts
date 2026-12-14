import test from 'node:test';
import assert from 'node:assert/strict';
import { eq, sql } from 'drizzle-orm';
import {
  DEFAULT_DISCOVER_PREFERENCES,
  validateAndNormalizePreferences,
  computePreferenceFingerprint,
  buildPhaseD1DemoProposals,
  filterDiscoverProposals,
  createStableDiscoverId,
  sanitizeDiscoverText,
} from './discover-ideas.ts';
import {
  getDiscoverWorkspaceForUser,
  saveDiscoverPreferencesForUser,
  executeDiscoverCardAction,
  withDiscoverUserRls,
} from './discover-repository.ts';
import { db } from '../db/index.ts';
import {
  profiles,
  discoverPreferences,
  discoverIdeaProposals,
  discoverSavedIdeas,
} from '../db/schema.ts';

// ============================================================================
// 1. PURE LOGIC UNIT TESTS (Validation, Fingerprinting, Demo Labeling, Filters)
// ============================================================================

test('validateAndNormalizePreferences enforces required fields, max 5 subniches, and bounds', () => {
  const invalid = validateAndNormalizePreferences({
    ...DEFAULT_DISCOVER_PREFERENCES,
    primaryNiche: ' ',
  });
  assert.equal(invalid.valid, false);

  const invalidPlatform = validateAndNormalizePreferences({
    ...DEFAULT_DISCOVER_PREFERENCES,
    preferredPlatforms: [],
  });
  assert.equal(invalidPlatform.valid, false);

  const valid = validateAndNormalizePreferences({
    primaryNiche: '  Personal Finance  ',
    subniches: ['Index Funds', 'index funds', 'Budgeting', 'Taxes', '401k', 'Credit', 'Overflow6'],
    audience: 'Young adults',
    region: 'us',
    language: 'EN',
    preferredPlatforms: ['YouTube Shorts', 'YouTube', 'InvalidPlatform'],
    contentGoal: 'educate',
    tone: 'Clear explanations without hype',
    shortFormDurationSec: 45,
    longFormDurationSec: 360,
    topicsToAvoid: ['Crypto scams', 'Day trading'],
  });

  assert.equal(valid.valid, true);
  if (valid.valid) {
    assert.equal(valid.data.primaryNiche, 'Personal Finance');
    assert.equal(valid.data.subniches.length, 5);
    assert.deepEqual(valid.data.subniches, ['Index Funds', 'Budgeting', 'Taxes', '401k', 'Credit']);
    assert.equal(valid.data.region, 'US');
    assert.equal(valid.data.language, 'en');
    assert.deepEqual(valid.data.preferredPlatforms, ['YouTube Shorts', 'YouTube']);
  }
});

test('computePreferenceFingerprint is stable across list ordering and changes on preference edits', () => {
  const fp1 = computePreferenceFingerprint({
    ...DEFAULT_DISCOVER_PREFERENCES,
    subniches: ['Budgeting Systems', 'Index Investing'],
  });
  const fp2 = computePreferenceFingerprint({
    ...DEFAULT_DISCOVER_PREFERENCES,
    subniches: ['Index Investing', 'Budgeting Systems'],
  });
  const fpChanged = computePreferenceFingerprint({
    ...DEFAULT_DISCOVER_PREFERENCES,
    primaryNiche: 'Home Espresso',
  });

  assert.equal(fp1, fp2);
  assert.notEqual(fp1, fpChanged);
});

test('buildPhaseD1DemoProposals strictly labels cards as demo content with no fabricated live trends', () => {
  const shortCards = buildPhaseD1DemoProposals({
    prefs: DEFAULT_DISCOVER_PREFERENCES,
    batchId: createStableDiscoverId('dbatch'),
    formatType: 'short_form',
    count: 4,
  });

  assert.equal(shortCards.length, 4);
  for (const card of shortCards) {
    assert.equal(card.isDemo, true);
    assert.equal(card.evidenceStatus, 'demo_content');
    assert.equal(card.evidenceCheckedAt, null);
    assert.match(card.id, /^didea_[a-f0-9]{16}$/);
    assert.match(card.evidenceNote, /Demo content/i);
    assert.ok(card.outline.length >= 3);
    assert.equal(card.suggestedDurationSec, DEFAULT_DISCOVER_PREFERENCES.shortFormDurationSec);
  }

  const longCards = buildPhaseD1DemoProposals({
    prefs: DEFAULT_DISCOVER_PREFERENCES,
    batchId: createStableDiscoverId('dbatch'),
    formatType: 'long_form',
    count: 3,
  });

  assert.equal(longCards.length, 3);
  for (const card of longCards) {
    assert.equal(card.isDemo, true);
    assert.equal(card.evidenceStatus, 'demo_content');
    assert.ok(card.longFormMeta, 'Long-form cards must include chapter & clip metadata');
    assert.ok(card.longFormMeta!.chapters.length >= 3);
    assert.ok(card.longFormMeta!.extractableShortClips.length >= 1);
    assert.match(card.longFormMeta!.pipelineCapabilityNote, /long-form/i);
  }
});

test('buildPhaseD1DemoProposals respects topicsToAvoid exclusions', () => {
  const prefsWithAvoid = {
    ...DEFAULT_DISCOVER_PREFERENCES,
    subniches: ['Day Trading', 'Index Investing', 'Budgeting'],
    topicsToAvoid: ['Day Trading'],
  };
  const cards = buildPhaseD1DemoProposals({
    prefs: prefsWithAvoid,
    batchId: createStableDiscoverId('dbatch'),
    formatType: 'short_form',
    count: 4,
  });
  assert.ok(cards.length > 0);
  for (const card of cards) {
    assert.equal(card.title.toLowerCase().includes('day trading'), false);
    assert.equal(card.niche.toLowerCase().includes('day trading'), false);
  }
});

test('filterDiscoverProposals filters cleanly across niche, duration, region/language, goal, and evidence type', () => {
  const batchId = createStableDiscoverId('dbatch');
  const shortCards = buildPhaseD1DemoProposals({
    prefs: DEFAULT_DISCOVER_PREFERENCES,
    batchId,
    formatType: 'short_form',
    count: 4,
  });
  const longCards = buildPhaseD1DemoProposals({
    prefs: DEFAULT_DISCOVER_PREFERENCES,
    batchId,
    formatType: 'long_form',
    count: 2,
  });
  const combined = [...shortCards, ...longCards];

  const under60 = filterDiscoverProposals(combined, {
    niche: 'all',
    duration: 'under_60',
    regionLanguage: 'all',
    contentGoal: 'all',
    evidenceType: 'all',
  });
  assert.equal(under60.length, 4);

  const over180 = filterDiscoverProposals(combined, {
    niche: 'all',
    duration: 'over_180',
    regionLanguage: 'all',
    contentGoal: 'all',
    evidenceType: 'all',
  });
  assert.equal(over180.length, 2);

  const nonMatchingEvidence = filterDiscoverProposals(combined, {
    niche: 'all',
    duration: 'all',
    regionLanguage: 'all',
    contentGoal: 'all',
    evidenceType: 'popular_now',
  });
  assert.equal(nonMatchingEvidence.length, 0);

  const sanitized = sanitizeDiscoverText('Hello\u0000\u0007   World', 50);
  assert.equal(sanitized, 'Hello World');
});

// ============================================================================
// 2. POSTGRESQL PERSISTENCE, INVALIDATION & ROW-LEVEL SECURITY ISOLATION TESTS
// ============================================================================

test('Cloud SQL persistence: preferences, saved/dismissed states, invalidation preserves saved ideas, and RLS user isolation', async () => {
  const ts = Date.now();
  const userA = `d1_rls_user_a_${ts}`;
  const userB = `d1_rls_user_b_${ts}`;

  try {
    // Seed 2 isolated profile accounts
    await db.insert(profiles).values([
      {
        uid: userA,
        email: `${userA}@storyframe.test`,
        displayName: 'Discover Test User A',
      },
      {
        uid: userB,
        email: `${userB}@storyframe.test`,
        displayName: 'Discover Test User B',
      },
    ]);

    // 1. User A initializes workspace & saves custom Personal Finance preferences
    const savedPrefA = await saveDiscoverPreferencesForUser(userA, {
      primaryNiche: 'Personal Finance',
      subniches: ['Index Funds', 'Budgeting'],
      audience: 'Young adults',
      region: 'US',
      language: 'en',
      preferredPlatforms: ['YouTube Shorts', 'YouTube'],
      contentGoal: 'educate',
      tone: 'Clear explanations without hype',
      shortFormDurationSec: 45,
      longFormDurationSec: 360,
      topicsToAvoid: ['Crypto scams'],
    });

    assert.equal(savedPrefA.workspace.preferences.primaryNiche, 'Personal Finance');
    assert.equal(savedPrefA.workspace.shortFormProposals.length, 4);
    assert.equal(savedPrefA.workspace.longFormProposals.length, 3);

    // 2. User A saves one idea, edits its prompt, dismisses another, replaces another
    const ideaToSave = savedPrefA.workspace.shortFormProposals[0];
    const ideaToDismiss = savedPrefA.workspace.shortFormProposals[1];
    const ideaToReplace = savedPrefA.workspace.shortFormProposals[2];

    await executeDiscoverCardAction(userA, { action: 'save', ideaId: ideaToSave.id });
    await executeDiscoverCardAction(userA, {
      action: 'edit_prompt',
      ideaId: ideaToSave.id,
      videoPrompt: 'Custom director prompt: film calm desk workspace with clear index fund math.',
    });
    await executeDiscoverCardAction(userA, { action: 'dismiss', ideaId: ideaToDismiss.id });
    const replaceRes = await executeDiscoverCardAction(userA, {
      action: 'replace',
      ideaId: ideaToReplace.id,
    });

    assert.equal(replaceRes.workspace.savedIdeas.length, 1);
    assert.equal(
      replaceRes.workspace.savedIdeas[0].editedPrompt,
      'Custom director prompt: film calm desk workspace with clear index fund math.'
    );
    assert.equal(replaceRes.workspace.dismissedCount, 1);
    assert.ok(
      !replaceRes.workspace.shortFormProposals.some((p) => p.id === ideaToDismiss.id),
      'Dismissed idea must not appear in active feed'
    );
    assert.ok(
      !replaceRes.workspace.shortFormProposals.some((p) => p.id === ideaToReplace.id),
      'Replaced idea must be removed from active feed'
    );

    // 3. Changing User A preferences invalidates incompatible pending suggestions WITHOUT deleting saved ideas!
    const changedPrefA = await saveDiscoverPreferencesForUser(userA, {
      primaryNiche: 'Specialty Coffee Brewing',
      subniches: ['Pour Over', 'Espresso Dial-In'],
      audience: 'Home baristas',
      region: 'GB',
      language: 'en',
      preferredPlatforms: ['YouTube'],
      contentGoal: 'entertain',
      tone: 'Warm craft storytelling',
      shortFormDurationSec: 60,
      longFormDurationSec: 480,
      topicsToAvoid: ['Instant coffee'],
    });

    assert.equal(changedPrefA.preferencesChanged, true);
    assert.ok(
      changedPrefA.invalidatedProposalCount > 0,
      'Pending incompatible proposals must be invalidated when preferences change'
    );
    assert.equal(
      changedPrefA.preservedSavedCount,
      1,
      'Saved ideas must NEVER be deleted when preferences change'
    );
    assert.equal(changedPrefA.workspace.savedIdeas.length, 1);
    assert.equal(changedPrefA.workspace.savedIdeas[0].ideaId, ideaToSave.id);
    assert.equal(changedPrefA.workspace.preferences.primaryNiche, 'Specialty Coffee Brewing');

    // 4. STRICT POSTGRESQL ROW-LEVEL SECURITY (RLS) CROSS-USER ISOLATION CHECKS
    // 4a. Without setting app.current_user_uid, PostgreSQL RLS must return 0 rows!
    const unscopedPrefs = await db
      .select()
      .from(discoverPreferences)
      .where(eq(discoverPreferences.userUid, userA));
    assert.equal(
      unscopedPrefs.length,
      0,
      'RLS must block reads when app.current_user_uid session variable is not set'
    );

    // 4b. User B under RLS context cannot read User A's preferences, proposals, or saved ideas
    await getDiscoverWorkspaceForUser(userB);
    const crossReadCheck = await withDiscoverUserRls(userB, async (tx) => {
      const aPrefs = await tx
        .select()
        .from(discoverPreferences)
        .where(eq(discoverPreferences.userUid, userA));
      const aProposals = await tx
        .select()
        .from(discoverIdeaProposals)
        .where(eq(discoverIdeaProposals.userUid, userA));
      const aSaved = await tx
        .select()
        .from(discoverSavedIdeas)
        .where(eq(discoverSavedIdeas.userUid, userA));
      return { aPrefs: aPrefs.length, aProposals: aProposals.length, aSaved: aSaved.length };
    });

    assert.equal(crossReadCheck.aPrefs, 0, 'User B must see 0 preferences belonging to User A');
    assert.equal(crossReadCheck.aProposals, 0, 'User B must see 0 proposals belonging to User A');
    assert.equal(crossReadCheck.aSaved, 0, 'User B must see 0 saved ideas belonging to User A');

    // 4c. User B cannot mutate User A's idea via executeDiscoverCardAction
    await assert.rejects(
      () => executeDiscoverCardAction(userB, { action: 'dismiss', ideaId: ideaToSave.id }),
      /not found/i
    );
  } finally {
    // Clean up test profiles (cascades to all discover_* tables)
    await db.execute(sql`DELETE FROM profiles WHERE uid IN (${userA}, ${userB})`);
  }
});
