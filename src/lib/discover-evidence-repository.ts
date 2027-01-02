import { and, desc, eq, gt, inArray, isNull, lte, or, sql } from 'drizzle-orm';
import { db } from '@/src/db/index.ts';
import {
  discoverEvidenceCacheRuns,
  discoverEvidenceObservations,
  discoverEvidenceReferences,
  providerUsage,
} from '@/src/db/schema.ts';
import { createStableDiscoverId } from './discover-ideas.ts';
import { getServerEnvConfig } from './env-config.ts';
import {
  type ApplicationDerivedAssessment,
  type EvidenceObservationPoint,
  type NormalizedTrendEvidenceItem,
  type ProviderSuppliedMetrics,
  type YouTubeQueryType,
  YOUTUBE_RETENTION_MAX_MS,
  buildPublicEvidenceCacheKey,
  evaluateEvidenceGrowth,
  fetchYouTubeMostPopularChart,
  fetchYouTubeNicheSearch,
  getYouTubeCategoryLabel,
  inferYouTubeCategoryForNiche,
  normalizeCategoryId,
  normalizeLanguageCode,
  normalizeRegionCode,
  validateAndSanitizeNicheQuery,
} from './youtube-evidence.ts';

export type EvidenceSourceRunStatus =
  | 'ok'
  | 'cached'
  | 'stale_cache'
  | 'empty'
  | 'quota_exhausted'
  | 'unconfigured'
  | 'error'
  | 'not_checked';

export interface EvidenceQuerySummary {
  queryType: YouTubeQueryType;
  cacheKey: string;
  label: string;
  status: EvidenceSourceRunStatus;
  fromCache: boolean;
  isStale: boolean;
  itemCount: number;
  retrievedAt: string | null;
  expiresAt: string | null;
  retentionPurgeAt: string | null;
  errorCode: string | null;
  errorMessage: string | null;
}

export interface DiscoverTrendEvidencePayload {
  provider: 'youtube_data_api';
  configured: boolean;
  overallStatus:
    | 'ok'
    | 'cached'
    | 'stale_cache'
    | 'partial'
    | 'insufficient_data'
    | 'quota_exhausted'
    | 'unconfigured'
    | 'error'
    | 'not_checked';
  region: string;
  language: string;
  categoryId: string;
  categoryLabel: string;
  nicheQuery: string;
  lastCheckedAt: string | null;
  cacheExpiresAt: string | null;
  fromCache: boolean;
  isStale: boolean;
  items: NormalizedTrendEvidenceItem[];
  sources: {
    mostPopularChart: EvidenceQuerySummary;
    nicheSearch: EvidenceQuerySummary;
  };
  providerAttribution: {
    sourceName: string;
    attributionText: string;
    scopeDisclaimer: string;
    derivedMetricsDisclaimer: string;
    retentionPolicyNote: string;
  };
  notice: string;
}

export const YOUTUBE_ATTRIBUTION_METADATA = {
  sourceName: 'YouTube Data API v3',
  attributionText: 'Public video metadata and popularity charts sourced via YouTube Data API v3.',
  scopeDisclaimer:
    'YouTube regional popularity charts and search results reflect public YouTube activity only—they do not represent every niche or other social platforms.',
  derivedMetricsDisclaimer:
    'Any growth or emerging-topic label is an independent application-derived comparison of timestamped observations, not an official YouTube metric.',
  retentionPolicyNote:
    'Non-authorized public YouTube evidence is cached for fast reuse across users without private profile fields and automatically purged within 14 days (strictly under YouTube’s 30-day retention cap).',
};

type TxType = Parameters<Parameters<typeof db.transaction>[0]>[0];

async function withEvidenceSessionRls<T>(
  userUid: string,
  fn: (tx: TxType) => Promise<T>
): Promise<T> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT set_config('app.current_user_uid', ${userUid}, true)`);
    return fn(tx);
  });
}

function mapEvidenceRow(
  row: typeof discoverEvidenceReferences.$inferSelect
): NormalizedTrendEvidenceItem {
  const rawMetrics = (row.metricsJson || {}) as Partial<ProviderSuppliedMetrics>;
  const rawAssessment = (row.assessmentJson || {}) as Partial<ApplicationDerivedAssessment>;
  const queryType: YouTubeQueryType =
    row.queryType === 'niche_search' ? 'niche_search' : 'most_popular_chart';

  const providerMetrics: ProviderSuppliedMetrics = {
    source: 'youtube_data_api',
    queryType,
    viewCount: typeof rawMetrics.viewCount === 'number' ? rawMetrics.viewCount : null,
    likeCount: typeof rawMetrics.likeCount === 'number' ? rawMetrics.likeCount : null,
    commentCount: typeof rawMetrics.commentCount === 'number' ? rawMetrics.commentCount : null,
    categoryId: typeof rawMetrics.categoryId === 'string' ? rawMetrics.categoryId : null,
    categoryLabel: typeof rawMetrics.categoryLabel === 'string' ? rawMetrics.categoryLabel : null,
    channelTitle: typeof rawMetrics.channelTitle === 'string' ? rawMetrics.channelTitle : null,
    durationIso: typeof rawMetrics.durationIso === 'string' ? rawMetrics.durationIso : null,
    durationSec: typeof rawMetrics.durationSec === 'number' ? rawMetrics.durationSec : null,
    chartRank: typeof rawMetrics.chartRank === 'number' ? rawMetrics.chartRank : null,
  };

  const fallbackObserved = (row.metricObservedAt || row.retrievedAt).toISOString();
  const applicationAssessment: ApplicationDerivedAssessment = {
    source: 'application_derived',
    notOfficialYouTubeMetric: true,
    evidenceLabel:
      rawAssessment.evidenceLabel === 'popular_now' ||
      rawAssessment.evidenceLabel === 'emerging_topic' ||
      rawAssessment.evidenceLabel === 'recent' ||
      rawAssessment.evidenceLabel === 'niche_inspiration'
        ? rawAssessment.evidenceLabel
        : queryType === 'most_popular_chart'
        ? 'popular_now'
        : 'niche_inspiration',
    growthStatus:
      rawAssessment.growthStatus === 'observed_growth' ||
      rawAssessment.growthStatus === 'stable_or_flat'
        ? rawAssessment.growthStatus
        : 'insufficient_history',
    priorObservedAt:
      typeof rawAssessment.priorObservedAt === 'string' ? rawAssessment.priorObservedAt : null,
    latestObservedAt:
      typeof rawAssessment.latestObservedAt === 'string'
        ? rawAssessment.latestObservedAt
        : fallbackObserved,
    elapsedMinutes:
      typeof rawAssessment.elapsedMinutes === 'number' ? rawAssessment.elapsedMinutes : null,
    viewDelta: typeof rawAssessment.viewDelta === 'number' ? rawAssessment.viewDelta : null,
    viewsPerHour:
      typeof rawAssessment.viewsPerHour === 'number' ? rawAssessment.viewsPerHour : null,
    honestyNote:
      typeof rawAssessment.honestyNote === 'string' && rawAssessment.honestyNote
        ? rawAssessment.honestyNote
        : 'Cached public YouTube Data API observation.',
  };

  return {
    id: row.id,
    provider: 'youtube_data_api',
    queryType,
    queryKey: row.queryKey,
    sourceUrl: row.sourceUrl || `https://www.youtube.com/watch?v=${row.sourceIdentifier}`,
    sourceIdentifier: row.sourceIdentifier,
    titleOrTopic: row.titleOrTopic,
    publishedAt: row.publishedAt ? row.publishedAt.toISOString() : null,
    retrievedAt: row.retrievedAt.toISOString(),
    region: row.region,
    language: row.language,
    providerMetrics,
    applicationAssessment,
    metricObservedAt: fallbackObserved,
    expiresAt: (row.expiresAt || row.retrievedAt).toISOString(),
    retentionPurgeAt: (
      row.retentionPurgeAt || new Date(row.retrievedAt.getTime() + YOUTUBE_RETENTION_MAX_MS)
    ).toISOString(),
    isDemo: false,
  };
}

export interface PublicYouTubeRetentionPurgeResult {
  purgedReferences: number;
  purgedCacheRuns: number;
  purgedObservations: number;
  retentionWindowDays: number;
  executedAt: string;
}

/**
 * Physically purges public YouTube data after its 13-day TTL (normally on the daily worker cycle).
 * Read paths exclude records after retentionPurgeAt even if physical cleanup is delayed by an outage.
 * Enforces the configured retention target and remains below YouTube API Services' 30-day cap
 * and never touches private user rows.
 */
export async function purgeExpiredPublicYouTubeEvidenceDetailed(
  actorUid = 'system:retention_cleanup',
  now = new Date()
): Promise<PublicYouTubeRetentionPurgeResult> {
  const safeActor = actorUid.trim() || 'system:retention_cleanup';
  const hardRetentionCutoff = new Date(now.getTime() - YOUTUBE_RETENTION_MAX_MS);
  return withEvidenceSessionRls(safeActor, async (tx) => {
    const deletedRefs = await tx
      .delete(discoverEvidenceReferences)
      .where(
        and(
          eq(discoverEvidenceReferences.provider, 'youtube_data_api'),
          isNull(discoverEvidenceReferences.userUid),
          or(
            lte(discoverEvidenceReferences.retentionPurgeAt, now),
            lte(discoverEvidenceReferences.retrievedAt, hardRetentionCutoff)
          )
        )
      )
      .returning({ id: discoverEvidenceReferences.id });

    const deletedRuns = await tx
      .delete(discoverEvidenceCacheRuns)
      .where(
        and(
          eq(discoverEvidenceCacheRuns.provider, 'youtube_data_api'),
          or(
            lte(discoverEvidenceCacheRuns.retentionPurgeAt, now),
            lte(discoverEvidenceCacheRuns.retrievedAt, hardRetentionCutoff)
          )
        )
      )
      .returning({ id: discoverEvidenceCacheRuns.id });

    const deletedObservations = await tx
      .delete(discoverEvidenceObservations)
      .where(
        and(
          eq(discoverEvidenceObservations.provider, 'youtube_data_api'),
          or(
            lte(discoverEvidenceObservations.retentionPurgeAt, now),
            lte(discoverEvidenceObservations.observedAt, hardRetentionCutoff)
          )
        )
      )
      .returning({ id: discoverEvidenceObservations.id });

    return {
      purgedReferences: deletedRefs.length,
      purgedCacheRuns: deletedRuns.length,
      purgedObservations: deletedObservations.length,
      retentionWindowDays: Math.round(YOUTUBE_RETENTION_MAX_MS / (24 * 60 * 60 * 1000)),
      executedAt: now.toISOString(),
    };
  });
}

/**
 * Purges any expired Non-Authorized public YouTube data whose retention ceiling has elapsed.
 * Enforces strict compliance with YouTube API Services Developer Policies (< 30 days).
 */
export async function purgeExpiredPublicYouTubeEvidence(userUid: string, now = new Date()): Promise<number> {
  const result = await purgeExpiredPublicYouTubeEvidenceDetailed(userUid, now);
  return result.purgedReferences;
}

async function readCachedBundleTx(
  tx: TxType,
  cacheKey: string,
  now: Date
): Promise<{
  run: typeof discoverEvidenceCacheRuns.$inferSelect | null;
  items: NormalizedTrendEvidenceItem[];
  isFresh: boolean;
  isWithinRetention: boolean;
}> {
  const runs = await tx
    .select()
    .from(discoverEvidenceCacheRuns)
    .where(eq(discoverEvidenceCacheRuns.cacheKey, cacheKey))
    .limit(1);

  const run = runs[0] || null;
  if (!run) {
    return { run: null, items: [], isFresh: false, isWithinRetention: false };
  }

  const isWithinRetention = run.retentionPurgeAt.getTime() > now.getTime();
  if (!isWithinRetention) {
    return { run: null, items: [], isFresh: false, isWithinRetention: false };
  }

  const rows = await tx
    .select()
    .from(discoverEvidenceReferences)
    .where(
      and(
        eq(discoverEvidenceReferences.provider, 'youtube_data_api'),
        isNull(discoverEvidenceReferences.userUid),
        eq(discoverEvidenceReferences.queryKey, cacheKey),
        gt(discoverEvidenceReferences.retentionPurgeAt, now)
      )
    )
    .orderBy(desc(discoverEvidenceReferences.retrievedAt))
    .limit(24);

  const items = rows.map(mapEvidenceRow).sort((a, b) => {
    const rankA = a.providerMetrics.chartRank ?? 999;
    const rankB = b.providerMetrics.chartRank ?? 999;
    if (rankA !== rankB) return rankA - rankB;
    return (b.providerMetrics.viewCount ?? 0) - (a.providerMetrics.viewCount ?? 0);
  });

  const isFresh = run.status === 'ok' && run.expiresAt.getTime() > now.getTime();
  return { run, items, isFresh, isWithinRetention };
}

async function loadPriorObservationsMapTx(
  tx: TxType,
  videoIds: string[],
  now: Date
): Promise<Map<string, EvidenceObservationPoint[]>> {
  const map = new Map<string, EvidenceObservationPoint[]>();
  if (videoIds.length === 0) return map;

  const rows = await tx
    .select()
    .from(discoverEvidenceObservations)
    .where(
      and(
        eq(discoverEvidenceObservations.provider, 'youtube_data_api'),
        inArray(discoverEvidenceObservations.sourceIdentifier, videoIds),
        gt(discoverEvidenceObservations.retentionPurgeAt, now)
      )
    )
    .orderBy(discoverEvidenceObservations.observedAt);

  for (const row of rows) {
    const list = map.get(row.sourceIdentifier) || [];
    list.push({
      sourceIdentifier: row.sourceIdentifier,
      viewCount: row.viewCount,
      likeCount: row.likeCount,
      commentCount: row.commentCount,
      observedAt: row.observedAt,
    });
    map.set(row.sourceIdentifier, list);
  }
  return map;
}

async function persistFreshPublicCacheTx(
  tx: TxType,
  params: {
    cacheKey: string;
    queryType: YouTubeQueryType;
    region: string;
    language: string;
    categoryId: string | null;
    normalizedQuery: string | null;
    status: 'ok' | 'quota_exhausted' | 'unconfigured' | 'error';
    etag: string | null;
    errorCode: string | null;
    errorMessage: string | null;
    retrievedAt: Date;
    expiresAt: Date;
    retentionPurgeAt: Date;
    items: NormalizedTrendEvidenceItem[];
  }
): Promise<NormalizedTrendEvidenceItem[]> {
  // Re-evaluate growth against persisted historical observations for exact honesty
  const videoIds = params.items.map((i) => i.sourceIdentifier);
  const priorMap = await loadPriorObservationsMapTx(tx, videoIds, params.retrievedAt);

  const enrichedItems = params.items.map((item) => {
    const priorObs = priorMap.get(item.sourceIdentifier) || [];
    const assessment = evaluateEvidenceGrowth({
      queryType: item.queryType,
      region: item.region,
      categoryId: item.providerMetrics.categoryId,
      publishedAt: item.publishedAt,
      latestViewCount: item.providerMetrics.viewCount,
      latestObservedAt: params.retrievedAt,
      priorObservations: priorObs,
    });
    return {
      ...item,
      applicationAssessment: assessment,
    };
  });

  // Replace public cache items for this exact public cacheKey (userUid = NULL)
  if (params.status === 'ok') {
    await tx
      .delete(discoverEvidenceReferences)
      .where(
        and(
          eq(discoverEvidenceReferences.provider, 'youtube_data_api'),
          isNull(discoverEvidenceReferences.userUid),
          eq(discoverEvidenceReferences.queryKey, params.cacheKey)
        )
      );

    if (enrichedItems.length > 0) {
      await tx.insert(discoverEvidenceReferences).values(
        enrichedItems.map((item) => ({
          id: item.id,
          userUid: null, // Strictly shared public evidence — zero private user fields
          provider: 'youtube_data_api',
          queryType: item.queryType,
          queryKey: params.cacheKey,
          sourceUrl: item.sourceUrl,
          sourceIdentifier: item.sourceIdentifier,
          titleOrTopic: item.titleOrTopic,
          publishedAt: item.publishedAt ? new Date(item.publishedAt) : null,
          retrievedAt: params.retrievedAt,
          region: item.region,
          language: item.language,
          metricsJson: item.providerMetrics,
          assessmentJson: item.applicationAssessment,
          metricObservedAt: params.retrievedAt,
          expiresAt: params.expiresAt,
          retentionPurgeAt: params.retentionPurgeAt,
          isDemo: false,
        }))
      );

      // Append comparable metric observations with the same 13-day expiry; physical deletion is best-effort.
      await tx.insert(discoverEvidenceObservations).values(
        enrichedItems.map((item) => ({
          id: createStableDiscoverId('dobs'),
          provider: 'youtube_data_api',
          sourceIdentifier: item.sourceIdentifier,
          region: item.region,
          viewCount: item.providerMetrics.viewCount,
          likeCount: item.providerMetrics.likeCount,
          commentCount: item.providerMetrics.commentCount,
          observedAt: params.retrievedAt,
          retentionPurgeAt: params.retentionPurgeAt,
        }))
      );
    }
  }

  // Upsert shared cache run metadata (zero user_uid!)
  const existingRun = await tx
    .select({ id: discoverEvidenceCacheRuns.id })
    .from(discoverEvidenceCacheRuns)
    .where(eq(discoverEvidenceCacheRuns.cacheKey, params.cacheKey))
    .limit(1);

  if (existingRun[0]) {
    await tx
      .update(discoverEvidenceCacheRuns)
      .set({
        status: params.status,
        itemCount: params.status === 'ok' ? enrichedItems.length : 0,
        etag: params.etag,
        errorCode: params.errorCode,
        errorMessage: params.errorMessage,
        retrievedAt: params.retrievedAt,
        expiresAt: params.expiresAt,
        retentionPurgeAt: params.retentionPurgeAt,
        updatedAt: params.retrievedAt,
      })
      .where(eq(discoverEvidenceCacheRuns.id, existingRun[0].id));
  } else {
    await tx.insert(discoverEvidenceCacheRuns).values({
      id: createStableDiscoverId('dcache'),
      cacheKey: params.cacheKey,
      provider: 'youtube_data_api',
      queryType: params.queryType,
      region: params.region,
      language: params.language,
      categoryId: params.categoryId,
      normalizedQuery: params.normalizedQuery,
      status: params.status,
      itemCount: params.status === 'ok' ? enrichedItems.length : 0,
      etag: params.etag,
      errorCode: params.errorCode,
      errorMessage: params.errorMessage,
      retrievedAt: params.retrievedAt,
      expiresAt: params.expiresAt,
      retentionPurgeAt: params.retentionPurgeAt,
    });
  }

  return enrichedItems;
}

function summarizeOverallBundle(params: {
  configured: boolean;
  region: string;
  language: string;
  categoryId: string;
  nicheQuery: string;
  chartSummary: EvidenceQuerySummary;
  searchSummary: EvidenceQuerySummary;
  chartItems: NormalizedTrendEvidenceItem[];
  searchItems: NormalizedTrendEvidenceItem[];
}): DiscoverTrendEvidencePayload {
  // Deduplicate by videoId while keeping niche_search + mostPopular cleanly ordered
  const seen = new Set<string>();
  const combined: NormalizedTrendEvidenceItem[] = [];
  for (const item of [...params.searchItems, ...params.chartItems]) {
    if (seen.has(item.sourceIdentifier)) continue;
    seen.add(item.sourceIdentifier);
    combined.push(item);
  }

  const statuses = [params.chartSummary.status, params.searchSummary.status];
  const activeStatuses = statuses.filter((s) => s !== 'not_checked');
  const hasAnyItems = combined.length > 0;
  const anyFromCache =
    (params.chartItems.length > 0 && params.chartSummary.fromCache) ||
    (params.searchItems.length > 0 && params.searchSummary.fromCache);
  const anyStale = params.chartSummary.isStale || params.searchSummary.isStale;
  const anySucceeded = activeStatuses.some((s) => s === 'ok' || s === 'cached' || s === 'stale_cache');
  const anyFailed = activeStatuses.some((s) => s === 'quota_exhausted' || s === 'error');

  let overallStatus: DiscoverTrendEvidencePayload['overallStatus'] = 'not_checked';
  let notice = '';

  if (!params.configured && !hasAnyItems) {
    overallStatus = 'unconfigured';
    notice =
      'YouTube Data API v3 is not connected yet because server-side YOUTUBE_API_KEY (or GOOGLE_YOUTUBE_API_KEY) is not configured. No live trend data is being fabricated.';
  } else if (activeStatuses.length === 0) {
    overallStatus = 'not_checked';
    notice =
      'Trend evidence has not been checked for this niche and region yet. Click "Update trend data" to retrieve timestamped public YouTube evidence.';
  } else if (anySucceeded && anyFailed) {
    overallStatus = 'partial';
    notice =
      'Partial trend evidence retrieved: one YouTube query succeeded while the other encountered a quota or provider limit. See per-source details below.';
  } else if (activeStatuses.every((s) => s === 'quota_exhausted')) {
    overallStatus = anyStale && hasAnyItems ? 'stale_cache' : 'quota_exhausted';
    notice =
      anyStale && hasAnyItems
        ? 'YouTube Data API quota is temporarily exhausted. Showing previously cached public evidence (clearly marked stale) until quota resets.'
        : 'YouTube Data API daily quota is currently exhausted and no cached public evidence is available for this query.';
  } else if (activeStatuses.every((s) => s === 'error')) {
    overallStatus = anyStale && hasAnyItems ? 'stale_cache' : 'error';
    notice =
      params.searchSummary.errorMessage ||
      params.chartSummary.errorMessage ||
      'Unable to retrieve live YouTube evidence right now.';
  } else if (!hasAnyItems) {
    overallStatus = 'insufficient_data';
    notice =
      'YouTube Data API responded cleanly, but no matching public videos were returned for this niche, region, and language combination.';
  } else if (anyStale) {
    overallStatus = 'stale_cache';
    notice =
      'Showing cached public YouTube evidence that is past its revalidation window because a live refresh could not complete.';
  } else if (statuses.every((s) => s === 'cached' || s === 'not_checked')) {
    overallStatus = 'cached';
    notice =
      'Showing reusable cached public YouTube evidence within its freshness window. Click "Update trend data" to revalidate against YouTube Data API v3.';
  } else {
    overallStatus = 'ok';
    notice = `Retrieved ${combined.length} timestamped public YouTube evidence record${combined.length === 1 ? '' : 's'} (${params.searchItems.length} niche search, ${params.chartItems.length} regional chart).`;
  }

  const timestamps = [params.chartSummary.retrievedAt, params.searchSummary.retrievedAt].filter(
    (t): t is string => Boolean(t)
  );
  const lastCheckedAt =
    timestamps.length > 0 ? timestamps.sort().at(-1) || null : null;

  const expiries = [params.chartSummary.expiresAt, params.searchSummary.expiresAt].filter(
    (t): t is string => Boolean(t)
  );
  const cacheExpiresAt = expiries.length > 0 ? expiries.sort()[0] || null : null;

  return {
    provider: 'youtube_data_api',
    configured: params.configured,
    overallStatus,
    region: params.region,
    language: params.language,
    categoryId: params.categoryId,
    categoryLabel: getYouTubeCategoryLabel(params.categoryId),
    nicheQuery: params.nicheQuery,
    lastCheckedAt,
    cacheExpiresAt,
    fromCache: anyFromCache,
    isStale: anyStale,
    items: combined,
    sources: {
      mostPopularChart: params.chartSummary,
      nicheSearch: params.searchSummary,
    },
    providerAttribution: YOUTUBE_ATTRIBUTION_METADATA,
    notice,
  };
}

/**
 * Reads currently cached public trend evidence WITHOUT spending external YouTube API quota.
 * Automatically purges expired rows strictly below YouTube's 30-day retention cap.
 */
export async function getCachedTrendEvidenceForUser(params: {
  userUid: string;
  nicheQuery: string;
  region: string;
  language: string;
  categoryId?: string;
  apiKeyOverride?: string | null;
}): Promise<DiscoverTrendEvidencePayload> {
  const cfg = getServerEnvConfig();
  const apiKey =
    params.apiKeyOverride !== undefined ? params.apiKeyOverride : cfg.youtube.apiKey;
  const configured = Boolean(apiKey && apiKey.trim() && !apiKey.startsWith('example_'));

  const region = normalizeRegionCode(params.region);
  const language = normalizeLanguageCode(params.language);
  const validated = validateAndSanitizeNicheQuery(params.nicheQuery);
  const nicheQuery = validated.valid ? validated.query : 'Personal Finance';
  const categoryId =
    params.categoryId !== undefined
      ? normalizeCategoryId(params.categoryId)
      : inferYouTubeCategoryForNiche(nicheQuery);

  const chartKey = buildPublicEvidenceCacheKey({
    queryType: 'most_popular_chart',
    region,
    categoryId,
  });
  const searchKey = buildPublicEvidenceCacheKey({
    queryType: 'niche_search',
    region,
    language,
    normalizedQuery: nicheQuery,
  });

  const now = new Date();
  await purgeExpiredPublicYouTubeEvidence(params.userUid, now);

  const { chartCached, searchCached } = await withEvidenceSessionRls(
    params.userUid,
    async (tx) => {
      const chart = await readCachedBundleTx(tx, chartKey, now);
      const search = await readCachedBundleTx(tx, searchKey, now);
      return { chartCached: chart, searchCached: search };
    }
  );

  const toSummary = (
    queryType: YouTubeQueryType,
    cacheKey: string,
    label: string,
    bundle: typeof chartCached
  ): EvidenceQuerySummary => {
    if (!bundle.run) {
      return {
        queryType,
        cacheKey,
        label,
        status: configured ? 'not_checked' : 'unconfigured',
        fromCache: false,
        isStale: false,
        itemCount: 0,
        retrievedAt: null,
        expiresAt: null,
        retentionPurgeAt: null,
        errorCode: configured ? null : 'missing_youtube_api_key',
        errorMessage: configured
          ? null
          : 'Server-side YOUTUBE_API_KEY (or GOOGLE_YOUTUBE_API_KEY) is not configured.',
      };
    }

    const isStale = !bundle.isFresh;
    return {
      queryType,
      cacheKey,
      label,
      status: bundle.items.length === 0 ? 'empty' : isStale ? 'stale_cache' : 'cached',
      fromCache: true,
      isStale,
      itemCount: bundle.items.length,
      retrievedAt: bundle.run.retrievedAt.toISOString(),
      expiresAt: bundle.run.expiresAt.toISOString(),
      retentionPurgeAt: bundle.run.retentionPurgeAt.toISOString(),
      errorCode: bundle.run.errorCode,
      errorMessage: bundle.run.errorMessage,
    };
  };

  return summarizeOverallBundle({
    configured,
    region,
    language,
    categoryId,
    nicheQuery,
    chartSummary: toSummary(
      'most_popular_chart',
      chartKey,
      `${region} · ${getYouTubeCategoryLabel(categoryId)} Popular Chart`,
      chartCached
    ),
    searchSummary: toSummary(
      'niche_search',
      searchKey,
      `Niche Search: "${nicheQuery}" (${region}/${language})`,
      searchCached
    ),
    chartItems: chartCached.items,
    searchItems: searchCached.items,
  });
}

/**
 * Fetches or revalidates real YouTube Data API v3 evidence (region/category `mostPopular` chart +
 * controlled niche `search.list` enriched with batched `videos.list`), using shared public cache
 * and handling stale fallback, quota exhaustion, and partial failures honestly.
 */
export async function refreshPublicTrendEvidenceForUser(params: {
  userUid: string;
  nicheQuery: string;
  region: string;
  language: string;
  categoryId?: string;
  mode?: 'both' | 'chart' | 'niche_search';
  forceRefresh?: boolean;
  apiKeyOverride?: string | null;
  fetchImpl?: typeof fetch;
}): Promise<DiscoverTrendEvidencePayload> {
  const cfg = getServerEnvConfig();
  const apiKey =
    params.apiKeyOverride !== undefined ? params.apiKeyOverride : cfg.youtube.apiKey;
  const configured = Boolean(apiKey && apiKey.trim() && !apiKey.startsWith('example_'));

  const region = normalizeRegionCode(params.region);
  const language = normalizeLanguageCode(params.language);
  const validated = validateAndSanitizeNicheQuery(params.nicheQuery);
  if (!validated.valid) {
    throw new Error(validated.error);
  }
  const nicheQuery = validated.query;
  const categoryId =
    params.categoryId !== undefined
      ? normalizeCategoryId(params.categoryId)
      : inferYouTubeCategoryForNiche(nicheQuery);
  const mode = params.mode || 'both';
  const forceRefresh = Boolean(params.forceRefresh);

  const chartKey = buildPublicEvidenceCacheKey({
    queryType: 'most_popular_chart',
    region,
    categoryId,
  });
  const searchKey = buildPublicEvidenceCacheKey({
    queryType: 'niche_search',
    region,
    language,
    normalizedQuery: nicheQuery,
  });

  const now = new Date();
  await purgeExpiredPublicYouTubeEvidence(params.userUid, now);

  // Read any existing public cache entries first (reusable across users, zero private user fields)
  const { chartCached, searchCached } = await withEvidenceSessionRls(
    params.userUid,
    async (tx) => {
      const chart = await readCachedBundleTx(tx, chartKey, now);
      const search = await readCachedBundleTx(tx, searchKey, now);
      return { chartCached: chart, searchCached: search };
    }
  );

  // Resolve Region/Category mostPopular chart
  let chartItems: NormalizedTrendEvidenceItem[] = chartCached.items;
  let chartSummary: EvidenceQuerySummary = {
    queryType: 'most_popular_chart',
    cacheKey: chartKey,
    label: `${region} · ${getYouTubeCategoryLabel(categoryId)} Popular Chart`,
    status: chartCached.isFresh ? 'cached' : 'not_checked',
    fromCache: chartCached.items.length > 0,
    isStale: chartCached.items.length > 0 && !chartCached.isFresh,
    itemCount: chartCached.items.length,
    retrievedAt: chartCached.run ? chartCached.run.retrievedAt.toISOString() : null,
    expiresAt: chartCached.run ? chartCached.run.expiresAt.toISOString() : null,
    retentionPurgeAt: chartCached.run ? chartCached.run.retentionPurgeAt.toISOString() : null,
    errorCode: null,
    errorMessage: null,
  };

  if (mode === 'both' || mode === 'chart') {
    if (!forceRefresh && chartCached.isFresh) {
      chartSummary.status = chartCached.items.length > 0 ? 'cached' : 'empty';
      chartSummary.fromCache = true;
      chartSummary.isStale = false;
    } else {
      const chartStart = Date.now();
      const outcome = await fetchYouTubeMostPopularChart({
        apiKey,
        region,
        language,
        categoryId,
        maxResults: 8,
        etag: chartCached.run?.etag || null,
        fetchImpl: params.fetchImpl,
      });

      if (outcome.status !== 'unconfigured') {
        try {
          await db.insert(providerUsage).values({
            userUid: params.userUid,
            providerName: 'youtube_data_api',
            taskType: 'discover_trend_evidence',
            modelName: 'youtube-v3-videos-list',
            unitsConsumed: 1,
            costUsd: 0,
            latencyMs: Date.now() - chartStart,
            success: outcome.status === 'ok' || outcome.status === 'not_modified',
            errorMessage: outcome.errorMessage,
          });
        } catch {
          // Non-fatal telemetry ledger failure must never interrupt trend retrieval
        }
      }

      if (outcome.status === 'not_modified' && chartCached.items.length > 0) {
        // Revalidated via HTTP 304 — extend cache TTL without duplicating items
        await withEvidenceSessionRls(params.userUid, async (tx) => {
          await tx
            .update(discoverEvidenceCacheRuns)
            .set({
              expiresAt: new Date(outcome.expiresAt),
              updatedAt: new Date(outcome.retrievedAt),
            })
            .where(eq(discoverEvidenceCacheRuns.cacheKey, chartKey));
        });
        chartItems = chartCached.items;
        chartSummary = {
          ...chartSummary,
          status: 'cached',
          fromCache: true,
          isStale: false,
          itemCount: chartItems.length,
          retrievedAt: outcome.retrievedAt,
          expiresAt: outcome.expiresAt,
          errorCode: null,
          errorMessage: null,
        };
      } else if (outcome.status === 'ok') {
        const stored = await withEvidenceSessionRls(params.userUid, async (tx) =>
          persistFreshPublicCacheTx(tx, {
            cacheKey: chartKey,
            queryType: 'most_popular_chart',
            region,
            language,
            categoryId,
            normalizedQuery: null,
            status: 'ok',
            etag: outcome.etag,
            errorCode: null,
            errorMessage: null,
            retrievedAt: new Date(outcome.retrievedAt),
            expiresAt: new Date(outcome.expiresAt),
            retentionPurgeAt: new Date(outcome.retentionPurgeAt),
            items: outcome.items,
          })
        );
        chartItems = stored;
        chartSummary = {
          ...chartSummary,
          status: stored.length > 0 ? 'ok' : 'empty',
          fromCache: false,
          isStale: false,
          itemCount: stored.length,
          retrievedAt: outcome.retrievedAt,
          expiresAt: outcome.expiresAt,
          retentionPurgeAt: outcome.retentionPurgeAt,
          errorCode: null,
          errorMessage: null,
        };
      } else {
        // Failure (unconfigured / quota_exhausted / error): fallback honestly to valid stale cache if available
        const hasStale = chartCached.isWithinRetention && chartCached.items.length > 0;
        chartItems = hasStale ? chartCached.items : [];
        chartSummary = {
          ...chartSummary,
          status: hasStale
            ? 'stale_cache'
            : outcome.status === 'not_modified'
            ? 'empty'
            : outcome.status,
          fromCache: hasStale,
          isStale: hasStale,
          itemCount: chartItems.length,
          retrievedAt: hasStale && chartCached.run ? chartCached.run.retrievedAt.toISOString() : null,
          expiresAt: hasStale && chartCached.run ? chartCached.run.expiresAt.toISOString() : null,
          errorCode: outcome.errorCode,
          errorMessage: outcome.errorMessage,
        };
      }
    }
  }

  // Resolve Controlled Niche Search (`search.list` + batched `videos.list`)
  let searchItems: NormalizedTrendEvidenceItem[] = searchCached.items;
  let searchSummary: EvidenceQuerySummary = {
    queryType: 'niche_search',
    cacheKey: searchKey,
    label: `Niche Search: "${nicheQuery}" (${region}/${language})`,
    status: searchCached.isFresh ? 'cached' : 'not_checked',
    fromCache: searchCached.items.length > 0,
    isStale: searchCached.items.length > 0 && !searchCached.isFresh,
    itemCount: searchCached.items.length,
    retrievedAt: searchCached.run ? searchCached.run.retrievedAt.toISOString() : null,
    expiresAt: searchCached.run ? searchCached.run.expiresAt.toISOString() : null,
    retentionPurgeAt: searchCached.run ? searchCached.run.retentionPurgeAt.toISOString() : null,
    errorCode: null,
    errorMessage: null,
  };

  if (mode === 'both' || mode === 'niche_search') {
    if (!forceRefresh && searchCached.isFresh) {
      searchSummary.status = searchCached.items.length > 0 ? 'cached' : 'empty';
      searchSummary.fromCache = true;
      searchSummary.isStale = false;
    } else {
      const searchStart = Date.now();
      const outcome = await fetchYouTubeNicheSearch({
        apiKey,
        query: nicheQuery,
        region,
        language,
        maxResults: 8,
        order: 'relevance',
        publishedWithinDays: 30,
        fetchImpl: params.fetchImpl,
      });

      if (outcome.status !== 'unconfigured') {
        try {
          await db.insert(providerUsage).values({
            userUid: params.userUid,
            providerName: 'youtube_data_api',
            taskType: 'discover_trend_evidence',
            modelName: 'youtube-v3-search-and-videos',
            unitsConsumed: outcome.status === 'ok' ? 101 : 100,
            costUsd: 0,
            latencyMs: Date.now() - searchStart,
            success: outcome.status === 'ok',
            errorMessage: outcome.errorMessage,
          });
        } catch {
          // Non-fatal telemetry ledger failure must never interrupt trend retrieval
        }
      }

      if (outcome.status === 'ok') {
        const stored = await withEvidenceSessionRls(params.userUid, async (tx) =>
          persistFreshPublicCacheTx(tx, {
            cacheKey: searchKey,
            queryType: 'niche_search',
            region,
            language,
            categoryId: null,
            normalizedQuery: nicheQuery,
            status: 'ok',
            etag: outcome.etag,
            errorCode: null,
            errorMessage: null,
            retrievedAt: new Date(outcome.retrievedAt),
            expiresAt: new Date(outcome.expiresAt),
            retentionPurgeAt: new Date(outcome.retentionPurgeAt),
            items: outcome.items,
          })
        );
        searchItems = stored;
        searchSummary = {
          ...searchSummary,
          status: stored.length > 0 ? 'ok' : 'empty',
          fromCache: false,
          isStale: false,
          itemCount: stored.length,
          retrievedAt: outcome.retrievedAt,
          expiresAt: outcome.expiresAt,
          retentionPurgeAt: outcome.retentionPurgeAt,
          errorCode: null,
          errorMessage: null,
        };
      } else {
        const hasStale = searchCached.isWithinRetention && searchCached.items.length > 0;
        searchItems = hasStale ? searchCached.items : [];
        searchSummary = {
          ...searchSummary,
          status: hasStale
            ? 'stale_cache'
            : outcome.status === 'not_modified'
            ? 'empty'
            : outcome.status,
          fromCache: hasStale,
          isStale: hasStale,
          itemCount: searchItems.length,
          retrievedAt:
            hasStale && searchCached.run ? searchCached.run.retrievedAt.toISOString() : null,
          expiresAt: hasStale && searchCached.run ? searchCached.run.expiresAt.toISOString() : null,
          errorCode: outcome.errorCode,
          errorMessage: outcome.errorMessage,
        };
      }
    }
  }

  return summarizeOverallBundle({
    configured,
    region,
    language,
    categoryId,
    nicheQuery,
    chartSummary,
    searchSummary,
    chartItems,
    searchItems,
  });
}
