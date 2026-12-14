import test from 'node:test';
import assert from 'node:assert/strict';
import { eq, sql } from 'drizzle-orm';
import {
  YOUTUBE_RETENTION_MAX_MS,
  buildPublicEvidenceCacheKey,
  buildSafeYouTubeWatchUrl,
  evaluateEvidenceGrowth,
  fetchYouTubeMostPopularChart,
  fetchYouTubeNicheSearch,
  inferYouTubeCategoryForNiche,
  isValidYouTubeVideoId,
  parseIso8601DurationToSeconds,
  sanitizeExternalEvidenceText,
  validateAndSanitizeNicheQuery,
} from './youtube-evidence.ts';
import {
  getCachedTrendEvidenceForUser,
  purgeExpiredPublicYouTubeEvidence,
  refreshPublicTrendEvidenceForUser,
} from './discover-evidence-repository.ts';
import { db } from '../db/index.ts';
import {
  discoverEvidenceCacheRuns,
  discoverEvidenceObservations,
  discoverEvidenceReferences,
  profiles,
} from '../db/schema.ts';

test('Security & sanitization: rejects arbitrary URLs, strips untrusted HTML/control chars, and builds strict YouTube watch URLs', () => {
  // Reject arbitrary URLs in niche search queries
  assert.equal(validateAndSanitizeNicheQuery('https://evil.example.com/feed').valid, false);
  assert.equal(validateAndSanitizeNicheQuery('javascript:alert(1)').valid, false);
  assert.equal(validateAndSanitizeNicheQuery('file:///etc/passwd').valid, false);
  assert.equal(validateAndSanitizeNicheQuery('a').valid, false);

  const ok = validateAndSanitizeNicheQuery('  Personal   Finance & Index Funds  ');
  assert.equal(ok.valid, true);
  if (ok.valid) {
    assert.equal(ok.query, 'Personal Finance & Index Funds');
  }

  // Sanitize untrusted external video titles
  const sanitized = sanitizeExternalEvidenceText(
    '<b>Index &amp; ETF Investing</b> <script>alert("xss")</script>\u0000 in 2026&#39;s Market'
  );
  assert.ok(!sanitized.includes('<script>'));
  assert.ok(!sanitized.includes('<b>'));
  assert.ok(sanitized.includes('Index & ETF Investing'));
  assert.ok(sanitized.includes("2026's Market"));

  // Strict 11-char YouTube ID & canonical URL construction
  assert.equal(isValidYouTubeVideoId('dQw4w9WgXcQ'), true);
  assert.equal(isValidYouTubeVideoId('https://youtube.com/watch?v=dQw4w9WgXcQ'), false);
  assert.equal(isValidYouTubeVideoId('../etc/passwd'), false);
  assert.equal(
    buildSafeYouTubeWatchUrl('dQw4w9WgXcQ'),
    'https://www.youtube.com/watch?v=dQw4w9WgXcQ'
  );
  assert.equal(buildSafeYouTubeWatchUrl('bad'), null);

  // ISO 8601 duration parser
  assert.equal(parseIso8601DurationToSeconds('PT45S'), 45);
  assert.equal(parseIso8601DurationToSeconds('PT6M12S'), 372);
  assert.equal(parseIso8601DurationToSeconds('PT1H2M5S'), 3725);
  assert.equal(parseIso8601DurationToSeconds('invalid'), null);
});

test('Public cache keys contain strictly public parameters and never private user data', () => {
  const chartKey = buildPublicEvidenceCacheKey({
    queryType: 'most_popular_chart',
    region: 'us',
    categoryId: '27',
  });
  assert.equal(chartKey, 'yt:v3:chart:US:cat_27');

  const searchKey = buildPublicEvidenceCacheKey({
    queryType: 'niche_search',
    region: 'gb',
    language: 'en-GB',
    normalizedQuery: 'Personal Finance',
  });
  assert.equal(searchKey, 'yt:v3:search:GB:en:personal+finance');
  assert.equal(inferYouTubeCategoryForNiche('Personal Finance'), '27');
  assert.equal(inferYouTubeCategoryForNiche('Specialty Coffee Espresso'), '26');
  assert.equal(inferYouTubeCategoryForNiche('Obscure Unmapped Hobby'), '0');
});

test('Honest growth evaluation: single observation never claims growth; requires >= 60m comparable observations', () => {
  const now = new Date('2026-12-12T12:00:00.000Z');

  // 1. Single observation from region chart -> popular_now (never emerging_topic)
  const chartSingle = evaluateEvidenceGrowth({
    queryType: 'most_popular_chart',
    region: 'US',
    categoryId: '27',
    publishedAt: '2026-12-11T12:00:00.000Z',
    latestViewCount: 150000,
    latestObservedAt: now,
    priorObservations: [],
  });
  assert.equal(chartSingle.evidenceLabel, 'popular_now');
  assert.equal(chartSingle.growthStatus, 'insufficient_history');
  assert.equal(chartSingle.source, 'application_derived');
  assert.equal(chartSingle.notOfficialYouTubeMetric, true);

  // 2. Single observation from recent niche search -> recent
  const recentSingle = evaluateEvidenceGrowth({
    queryType: 'niche_search',
    region: 'US',
    categoryId: '27',
    publishedAt: '2026-12-10T12:00:00.000Z',
    latestViewCount: 4200,
    latestObservedAt: now,
    priorObservations: [],
  });
  assert.equal(recentSingle.evidenceLabel, 'recent');
  assert.equal(recentSingle.growthStatus, 'insufficient_history');

  // 3. Single observation from older niche search -> niche_inspiration
  const olderSingle = evaluateEvidenceGrowth({
    queryType: 'niche_search',
    region: 'US',
    categoryId: '27',
    publishedAt: '2026-09-01T12:00:00.000Z',
    latestViewCount: 82000,
    latestObservedAt: now,
    priorObservations: [],
  });
  assert.equal(olderSingle.evidenceLabel, 'niche_inspiration');
  assert.equal(olderSingle.growthStatus, 'insufficient_history');

  // 4. Two observations too close together (20 min apart) -> STILL insufficient_history
  const tooClose = evaluateEvidenceGrowth({
    queryType: 'niche_search',
    region: 'US',
    categoryId: '27',
    publishedAt: '2026-12-11T12:00:00.000Z',
    latestViewCount: 9500,
    latestObservedAt: now,
    priorObservations: [
      {
        sourceIdentifier: 'abcDEF12345',
        viewCount: 8000,
        likeCount: 300,
        commentCount: 40,
        observedAt: new Date(now.getTime() - 20 * 60_000),
      },
    ],
  });
  assert.equal(tooClose.growthStatus, 'insufficient_history');
  assert.notEqual(tooClose.evidenceLabel, 'emerging_topic');

  // 5. Comparable observations 2 hours apart with real growth -> emerging_topic (clearly app-derived)
  const measuredGrowth = evaluateEvidenceGrowth({
    queryType: 'niche_search',
    region: 'US',
    categoryId: '27',
    publishedAt: '2026-12-11T12:00:00.000Z',
    latestViewCount: 12500,
    latestObservedAt: now,
    priorObservations: [
      {
        sourceIdentifier: 'abcDEF12345',
        viewCount: 10000,
        likeCount: 400,
        commentCount: 55,
        observedAt: new Date(now.getTime() - 120 * 60_000),
      },
    ],
  });
  assert.equal(measuredGrowth.evidenceLabel, 'emerging_topic');
  assert.equal(measuredGrowth.growthStatus, 'observed_growth');
  assert.equal(measuredGrowth.viewDelta, 2500);
  assert.equal(measuredGrowth.elapsedMinutes, 120);
  assert.equal(measuredGrowth.notOfficialYouTubeMetric, true);
});

test('Unconfigured YouTube API key honestly reports unconfigured with zero fabricated items', async () => {
  const chartOut = await fetchYouTubeMostPopularChart({
    apiKey: '',
    region: 'US',
    language: 'en',
    categoryId: '27',
  });
  assert.equal(chartOut.status, 'unconfigured');
  assert.equal(chartOut.items.length, 0);

  const searchOut = await fetchYouTubeNicheSearch({
    apiKey: '',
    query: 'Personal Finance',
    region: 'US',
    language: 'en',
  });
  assert.equal(searchOut.status, 'unconfigured');
  assert.equal(searchOut.items.length, 0);
});

test('Cloud SQL D2 integration: region chart + niche search ingestion, shared public cache reuse across users, partial failure, stale quota fallback, retention purge, and RLS', async () => {
  const uidA = `test_d2_user_a_${Date.now()}`;
  const uidB = `test_d2_user_b_${Date.now()}`;
  const uniqueNiche = `Index Investing D2Test ${Date.now()}`;
  const region = 'US';
  const language = 'en';
  const categoryId = '27';

  const chartKey = buildPublicEvidenceCacheKey({
    queryType: 'most_popular_chart',
    region,
    categoryId,
  });
  const searchKey = buildPublicEvidenceCacheKey({
    queryType: 'niche_search',
    region,
    language,
    normalizedQuery: uniqueNiche,
  });

  // Ensure both test profiles exist
  await db
    .insert(profiles)
    .values([
      { uid: uidA, email: `${uidA}@example.com`, displayName: 'D2 User A' },
      { uid: uidB, email: `${uidB}@example.com`, displayName: 'D2 User B' },
    ])
    .onConflictDoNothing();

  let fetchCalls = 0;
  const mockYouTubeFetch: typeof fetch = async (input) => {
    fetchCalls += 1;
    const urlStr = String(input);
    assert.ok(
      urlStr.startsWith('https://youtube.googleapis.com/youtube/v3/'),
      `Unexpected external origin: ${urlStr}`
    );

    if (urlStr.includes('/videos') && urlStr.includes('chart=mostPopular')) {
      return new Response(
        JSON.stringify({
          etag: '"etag-chart-v1"',
          items: [
            {
              id: 'VidChart001',
              snippet: {
                title: 'How Compound Interest Works &amp; Why <b>Fees</b> Matter',
                publishedAt: new Date(Date.now() - 2 * 86_400_000).toISOString(),
                channelTitle: 'Plain Finance Lab',
                categoryId: '27',
              },
              statistics: { viewCount: '420500', likeCount: '18900', commentCount: '1240' },
              contentDetails: { duration: 'PT8M14S' },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    if (urlStr.includes('/search')) {
      return new Response(
        JSON.stringify({
          etag: '"etag-search-v1"',
          items: [
            {
              id: { videoId: 'VidNiche001' },
              snippet: {
                title: '3 Index Fund Mistakes Young Adults Make <script>x</script>',
                publishedAt: new Date(Date.now() - 3 * 86_400_000).toISOString(),
                channelTitle: 'Calm Money Guide',
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    if (urlStr.includes('/videos') && urlStr.includes('id=VidNiche001')) {
      return new Response(
        JSON.stringify({
          items: [
            {
              id: 'VidNiche001',
              snippet: {
                title: '3 Index Fund Mistakes Young Adults Make <script>x</script>',
                publishedAt: new Date(Date.now() - 3 * 86_400_000).toISOString(),
                channelTitle: 'Calm Money Guide',
                categoryId: '27',
              },
              statistics: { viewCount: '28400', likeCount: '1420', commentCount: '198' },
              contentDetails: { duration: 'PT48S' },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    return new Response(JSON.stringify({ error: { message: 'Unexpected URL' } }), { status: 404 });
  };

  try {
    // 1. User A runs both region/category chart AND controlled niche search
    const bundleA = await refreshPublicTrendEvidenceForUser({
      userUid: uidA,
      nicheQuery: uniqueNiche,
      region,
      language,
      categoryId,
      mode: 'both',
      forceRefresh: true,
      apiKeyOverride: 'AIzaSyFakeTestKeyForUnitMockOnly',
      fetchImpl: mockYouTubeFetch,
    });

    assert.equal(bundleA.overallStatus, 'ok');
    assert.equal(bundleA.configured, true);
    assert.equal(bundleA.items.length, 2);
    assert.equal(fetchCalls, 3); // 1 chart + 1 search + 1 batched videos.list enrichment

    const nicheItem = bundleA.items.find((i) => i.sourceIdentifier === 'VidNiche001');
    const chartItem = bundleA.items.find((i) => i.sourceIdentifier === 'VidChart001');
    assert.ok(nicheItem);
    assert.ok(chartItem);

    // Verify sanitization & strict canonical URLs
    assert.equal(nicheItem.sourceUrl, 'https://www.youtube.com/watch?v=VidNiche001');
    assert.ok(!nicheItem.titleOrTopic.includes('<script>'));
    assert.equal(chartItem.sourceUrl, 'https://www.youtube.com/watch?v=VidChart001');
    assert.equal(chartItem.titleOrTopic, 'How Compound Interest Works & Why Fees Matter');

    // Verify provider metrics vs. application-derived assessment separation
    assert.equal(chartItem.providerMetrics.viewCount, 420500);
    assert.equal(chartItem.applicationAssessment.source, 'application_derived');
    assert.equal(chartItem.applicationAssessment.notOfficialYouTubeMetric, true);
    assert.equal(chartItem.applicationAssessment.evidenceLabel, 'popular_now');
    assert.equal(nicheItem.applicationAssessment.evidenceLabel, 'recent');

    // Verify retention ceiling strictly < 30 days (14 days max)
    const retentionDeltaMs =
      Date.parse(chartItem.retentionPurgeAt) - Date.parse(chartItem.retrievedAt);
    assert.ok(retentionDeltaMs <= YOUTUBE_RETENTION_MAX_MS + 5000);
    assert.ok(retentionDeltaMs < 30 * 24 * 60 * 60 * 1000);

    // 2. User B reads cached public evidence -> reuses shared cache with ZERO new API calls!
    const callsBeforeB = fetchCalls;
    const bundleB = await getCachedTrendEvidenceForUser({
      userUid: uidB,
      nicheQuery: uniqueNiche,
      region,
      language,
      categoryId,
      apiKeyOverride: 'AIzaSyFakeTestKeyForUnitMockOnly',
    });
    assert.equal(fetchCalls, callsBeforeB);
    assert.equal(bundleB.overallStatus, 'cached');
    assert.equal(bundleB.fromCache, true);
    assert.equal(bundleB.isStale, false);
    assert.equal(bundleB.items.length, 2);

    // 3. Partial failure + Stale cache fallback on YouTube 403 quotaExceeded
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

    const staleFallback = await refreshPublicTrendEvidenceForUser({
      userUid: uidB,
      nicheQuery: uniqueNiche,
      region,
      language,
      categoryId,
      mode: 'both',
      forceRefresh: true,
      apiKeyOverride: 'AIzaSyFakeTestKeyForUnitMockOnly',
      fetchImpl: quotaFailFetch,
    });
    assert.equal(staleFallback.overallStatus, 'stale_cache');
    assert.equal(staleFallback.fromCache, true);
    assert.equal(staleFallback.isStale, true);
    assert.equal(staleFallback.items.length, 2);
    assert.equal(staleFallback.sources.mostPopularChart.errorCode, 'quotaExceeded');

    // 4. RLS check: unscoped queries without set_config see 0 rows on cache_runs & observations
    const unscopedRuns = await db
      .select()
      .from(discoverEvidenceCacheRuns)
      .where(eq(discoverEvidenceCacheRuns.cacheKey, searchKey));
    assert.equal(unscopedRuns.length, 0);

    const unscopedObs = await db
      .select()
      .from(discoverEvidenceObservations)
      .where(eq(discoverEvidenceObservations.sourceIdentifier, 'VidNiche001'));
    assert.equal(unscopedObs.length, 0);

    // 5. Retention auto-purge check: fast-forward 15 days and confirm expired records are purged
    const futureAfterRetention = new Date(Date.now() + 15 * 24 * 60 * 60 * 1000);
    const purgedCount = await purgeExpiredPublicYouTubeEvidence(uidA, futureAfterRetention);
    assert.ok(purgedCount >= 2);
  } finally {
    // Cleanup test data cleanly under RLS session
    await db.transaction(async (tx) => {
      await tx.execute(sql`SELECT set_config('app.current_user_uid', ${uidA}, true)`);
      await tx
        .delete(discoverEvidenceReferences)
        .where(eq(discoverEvidenceReferences.queryKey, searchKey));
      await tx
        .delete(discoverEvidenceReferences)
        .where(eq(discoverEvidenceReferences.queryKey, chartKey));
      await tx
        .delete(discoverEvidenceCacheRuns)
        .where(eq(discoverEvidenceCacheRuns.cacheKey, searchKey));
      await tx
        .delete(discoverEvidenceCacheRuns)
        .where(eq(discoverEvidenceCacheRuns.cacheKey, chartKey));
      await tx
        .delete(discoverEvidenceObservations)
        .where(eq(discoverEvidenceObservations.sourceIdentifier, 'VidNiche001'));
      await tx
        .delete(discoverEvidenceObservations)
        .where(eq(discoverEvidenceObservations.sourceIdentifier, 'VidChart001'));
    });
    await db.delete(profiles).where(eq(profiles.uid, uidA));
    await db.delete(profiles).where(eq(profiles.uid, uidB));
  }
});
