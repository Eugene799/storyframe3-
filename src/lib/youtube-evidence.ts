import { readJsonResponseWithLimit } from './safe-json-response.ts';
import { createStableDiscoverId } from './discover-ideas.ts';

/**
 * Phase D2 — YouTube Data API v3 Real Trend-Evidence Ingestion Engine
 *
 * Official API compliance notes (verified against YouTube Data API v3 docs & Developer Policies):
 * - Auth: Public `videos.list(chart=mostPopular)` and `search.list` work with a server-side API key (`YOUTUBE_API_KEY` or `GOOGLE_YOUTUBE_API_KEY`). No user OAuth required.
 * - Endpoints: Strictly hardcoded to `https://youtube.googleapis.com/youtube/v3/videos` and `/search`. Never follows arbitrary user-supplied URLs.
 * - Quotas: Do not hard-code remembered quota balances; detect real HTTP 403 `quotaExceeded` / `dailyLimitExceeded` / `rateLimitExceeded` responses and degrade gracefully.
 * - Retention: Non-Authorized public YouTube data MUST NOT be stored longer than 30 calendar days. We expire cached evidence after 13 days and run a daily purge, guaranteeing removal within 14 days.
 * - Derived metrics separation: Raw provider-supplied statistics live exclusively in `providerMetrics`; any application-computed assessment (such as growth across two timestamped observations) lives in `applicationAssessment` and is explicitly marked as application-derived, not an official YouTube metric.
 */

export const YOUTUBE_API_ORIGIN = 'https://youtube.googleapis.com/youtube/v3';
export const YOUTUBE_WATCH_BASE = 'https://www.youtube.com/watch?v=';

// Revalidation windows (cache freshness) vs. retention purge ceiling (strictly < 30 days per YouTube Developer Policies)
export const CHART_CACHE_TTL_MS = 6 * 60 * 60 * 1000; // 6 hours
export const SEARCH_CACHE_TTL_MS = 12 * 60 * 60 * 1000; // 12 hours
export const YOUTUBE_RETENTION_MAX_MS = 13 * 24 * 60 * 60 * 1000; // 13-day TTL + daily purge = <=14-day maximum retention
export const MIN_GROWTH_COMPARISON_WINDOW_MS = 60 * 60 * 1000; // 60 minutes minimum between comparable observations
export const RECENT_PUBLICATION_WINDOW_MS = 14 * 24 * 60 * 60 * 1000; // 14 days

export const MAX_CHART_RESULTS = 12;
export const MAX_SEARCH_RESULTS = 10;

export type YouTubeQueryType = 'most_popular_chart' | 'niche_search';

export type EvidenceAssessmentLabel =
  | 'popular_now'
  | 'emerging_topic'
  | 'recent'
  | 'niche_inspiration';

export type EvidenceGrowthStatus =
  | 'insufficient_history'
  | 'observed_growth'
  | 'stable_or_flat';

export interface YouTubeCategoryOption {
  id: string;
  label: string;
  keywords: string[];
}

/**
 * Standard YouTube Data API v3 videoCategoryId values for region charts.
 * Category "0" means all categories in the selected region.
 */
export const YOUTUBE_VIDEO_CATEGORIES: YouTubeCategoryOption[] = [
  { id: '0', label: 'All Categories (Region Chart)', keywords: [] },
  {
    id: '27',
    label: 'Education',
    keywords: ['finance', 'invest', 'budget', 'tax', 'learn', 'study', 'history', 'language', 'tutorial', 'course', 'career', 'math', 'economics', 'business'],
  },
  {
    id: '28',
    label: 'Science & Technology',
    keywords: ['tech', 'ai', 'software', 'coding', 'developer', 'saas', 'science', 'hardware', 'gadget', 'cyber', 'engineering', 'space', 'robot', 'startup'],
  },
  {
    id: '26',
    label: 'Howto & Style',
    keywords: ['coffee', 'espresso', 'cook', 'recipe', 'fashion', 'design', 'diy', 'home', 'fitness', 'workout', 'skincare', 'beauty', 'craft', 'woodwork', 'interior'],
  },
  {
    id: '22',
    label: 'People & Blogs',
    keywords: ['lifestyle', 'vlog', 'parenting', 'minimalism', 'productivity', 'travel', 'journal', 'creator', 'personal'],
  },
  {
    id: '20',
    label: 'Gaming',
    keywords: ['gaming', 'game', 'esports', 'minecraft', 'rpg', 'console', 'indie game', 'streamer'],
  },
  {
    id: '24',
    label: 'Entertainment',
    keywords: ['movie', 'film', 'tv', 'comedy', 'pop culture', 'cinema', 'anime', 'storytelling'],
  },
  {
    id: '17',
    label: 'Sports',
    keywords: ['sport', 'football', 'basketball', 'soccer', 'running', 'marathon', 'tennis', 'cycling', 'golf', 'mma'],
  },
  {
    id: '10',
    label: 'Music',
    keywords: ['music', 'guitar', 'piano', 'audio', 'songwriting', 'producer', 'beat', 'synth'],
  },
  {
    id: '25',
    label: 'News & Politics',
    keywords: ['news', 'policy', 'market', 'macro', 'world', 'geopolitics', 'current events'],
  },
];

const CATEGORY_MAP = new Map(YOUTUBE_VIDEO_CATEGORIES.map((c) => [c.id, c.label]));

export interface ProviderSuppliedMetrics {
  source: 'youtube_data_api';
  queryType: YouTubeQueryType;
  viewCount: number | null;
  likeCount: number | null;
  commentCount: number | null;
  categoryId: string | null;
  categoryLabel: string | null;
  channelTitle: string | null;
  durationIso: string | null;
  durationSec: number | null;
  chartRank: number | null;
}

export interface ApplicationDerivedAssessment {
  source: 'application_derived';
  notOfficialYouTubeMetric: true;
  evidenceLabel: EvidenceAssessmentLabel;
  growthStatus: EvidenceGrowthStatus;
  priorObservedAt: string | null;
  latestObservedAt: string;
  elapsedMinutes: number | null;
  viewDelta: number | null;
  viewsPerHour: number | null;
  honestyNote: string;
}

export interface NormalizedTrendEvidenceItem {
  id: string;
  provider: 'youtube_data_api';
  queryType: YouTubeQueryType;
  queryKey: string;
  sourceUrl: string;
  sourceIdentifier: string;
  titleOrTopic: string;
  publishedAt: string | null;
  retrievedAt: string;
  region: string;
  language: string;
  providerMetrics: ProviderSuppliedMetrics;
  applicationAssessment: ApplicationDerivedAssessment;
  metricObservedAt: string;
  expiresAt: string;
  retentionPurgeAt: string;
  isDemo: false;
}

export interface EvidenceObservationPoint {
  sourceIdentifier: string;
  viewCount: number | null;
  likeCount: number | null;
  commentCount: number | null;
  observedAt: Date;
}

export interface YouTubeFetchOutcome {
  queryType: YouTubeQueryType;
  cacheKey: string;
  status: 'ok' | 'not_modified' | 'quota_exhausted' | 'unconfigured' | 'error';
  items: NormalizedTrendEvidenceItem[];
  etag: string | null;
  retrievedAt: string;
  expiresAt: string;
  retentionPurgeAt: string;
  errorCode: string | null;
  errorMessage: string | null;
  httpStatus: number | null;
}

/**
 * Validates YouTube's canonical 11-character video ID format.
 */
export function isValidYouTubeVideoId(videoId: unknown): videoId is string {
  return typeof videoId === 'string' && /^[A-Za-z0-9_-]{11}$/.test(videoId.trim());
}

/**
 * Constructs a canonical safe YouTube watch URL strictly from a validated 11-char video ID.
 * Never accepts or echoes arbitrary external URLs.
 */
export function buildSafeYouTubeWatchUrl(videoId: string): string | null {
  if (!isValidYouTubeVideoId(videoId)) return null;
  return `${YOUTUBE_WATCH_BASE}${videoId.trim()}`;
}

/**
 * Sanitizes untrusted external text (e.g., YouTube titles or channel names):
 * - Decodes basic HTML entities returned by YouTube snippets
 * - Strips HTML tags & control/bidi override characters
 * - Collapses whitespace and bounds length
 */
export function sanitizeExternalEvidenceText(raw: unknown, maxLen = 160): string {
  if (typeof raw !== 'string') return '';
  const decoded = raw
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>');

  const stripped = decoded
    .replace(/<[^>]*>/g, ' ')
    .replace(/[\u0000-\u001F\u007F\u200B-\u200F\u202A-\u202E\u2066-\u2069]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  return stripped.slice(0, maxLen);
}

/**
 * Validates and sanitizes a controlled niche search query before sending to YouTube `search.list`.
 * Explicitly blocks arbitrary URLs or protocol schemes so user input cannot trigger unintended fetches.
 */
export function validateAndSanitizeNicheQuery(
  rawQuery: unknown
): { valid: true; query: string } | { valid: false; error: string } {
  if (typeof rawQuery !== 'string') {
    return { valid: false, error: 'A niche search query is required.' };
  }
  const trimmed = rawQuery
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (/(?:https?:\/\/|javascript:|data:|file:\/\/|ftp:\/\/)/i.test(trimmed)) {
    return {
      valid: false,
      error: 'Search queries must be topic keywords, not URLs.',
    };
  }

  // Allow alphanumeric, spaces, hyphens, ampersands, plus, quotes, and basic international letters
  const cleaned = trimmed
    .replace(/[<>{}\[\]\\|`~^$]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80);

  if (cleaned.length < 2) {
    return {
      valid: false,
      error: 'Search query must contain at least 2 characters.',
    };
  }

  return { valid: true, query: cleaned };
}

export function normalizeRegionCode(region: unknown): string {
  const cleaned = typeof region === 'string' ? region.trim().toUpperCase() : '';
  return /^[A-Z]{2}$/.test(cleaned) ? cleaned : 'US';
}

export function normalizeLanguageCode(language: unknown): string {
  const cleaned = typeof language === 'string' ? language.trim().toLowerCase() : '';
  const primary = cleaned.split('-')[0];
  return /^[a-z]{2}$/.test(primary) ? primary : 'en';
}

export function normalizeCategoryId(categoryId: unknown): string {
  const cleaned = typeof categoryId === 'string' ? categoryId.trim() : '';
  if (CATEGORY_MAP.has(cleaned)) return cleaned;
  return '0';
}

/**
 * Maps a creator's niche string to the closest standard YouTube chart category ID,
 * defaulting to "0" (All Categories) when no clean match exists.
 */
export function inferYouTubeCategoryForNiche(niche: string): string {
  const hay = niche.toLowerCase();
  for (const cat of YOUTUBE_VIDEO_CATEGORIES) {
    if (cat.id === '0') continue;
    if (cat.keywords.some((kw) => hay.includes(kw))) {
      return cat.id;
    }
  }
  return '0';
}

export function getYouTubeCategoryLabel(categoryId: string | null | undefined): string {
  if (!categoryId) return 'All Categories (Region Chart)';
  return CATEGORY_MAP.get(categoryId) || `Category ${categoryId}`;
}

/**
 * Parses an ISO 8601 YouTube duration string (e.g., PT4M13S, PT58S, PT1H2M10S) into seconds.
 */
export function parseIso8601DurationToSeconds(iso: unknown): number | null {
  if (typeof iso !== 'string') return null;
  const match = iso.trim().match(/^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/i);
  if (!match) return null;
  const hours = Number(match[1] || 0);
  const minutes = Number(match[2] || 0);
  const seconds = Number(match[3] || 0);
  const total = hours * 3600 + minutes * 60 + seconds;
  return Number.isFinite(total) && total > 0 ? total : null;
}

/**
 * Builds a strictly public shared cache key containing ONLY public query parameters.
 * Private user attributes (userUid, audience, tone, avoid-topics, saved ideas) are NEVER included.
 */
export function buildPublicEvidenceCacheKey(params: {
  queryType: YouTubeQueryType;
  region: string;
  language?: string;
  categoryId?: string;
  normalizedQuery?: string;
}): string {
  const region = normalizeRegionCode(params.region);
  if (params.queryType === 'most_popular_chart') {
    const cat = normalizeCategoryId(params.categoryId);
    return `yt:v3:chart:${region}:cat_${cat}`;
  }
  const lang = normalizeLanguageCode(params.language);
  const q = (params.normalizedQuery || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, ' ')
    .replace(/\s+/g, '+')
    .trim()
    .slice(0, 80);
  return `yt:v3:search:${region}:${lang}:${q || 'general'}`;
}

function parseOptionalInt(val: unknown): number | null {
  if (val === null || val === undefined || val === '') return null;
  const num = Number(val);
  if (!Number.isFinite(num) || num < 0) return null;
  return Math.min(2_147_483_647, Math.round(num));
}

/**
 * Evaluates whether comparable observations establish measured growth.
 *
 * Non-negotiable rule:
 * - A single observation CANNOT establish acceleration or growth.
 * - Requires a prior comparable observation at least 60 minutes earlier within retention bounds.
 * - Clearly separates provider metrics from this application-derived assessment.
 */
export function evaluateEvidenceGrowth(params: {
  queryType: YouTubeQueryType;
  region: string;
  categoryId: string | null;
  publishedAt: string | null;
  latestViewCount: number | null;
  latestObservedAt: Date;
  priorObservations: EvidenceObservationPoint[];
}): ApplicationDerivedAssessment {
  const nowMs = params.latestObservedAt.getTime();
  const latestIso = params.latestObservedAt.toISOString();

  // Filter prior observations to comparable points >= 60 minutes older and within retention window
  const comparablePrior = params.priorObservations
    .filter((obs) => {
      if (obs.viewCount === null || !Number.isFinite(obs.viewCount)) return false;
      const elapsed = nowMs - obs.observedAt.getTime();
      return elapsed >= MIN_GROWTH_COMPARISON_WINDOW_MS && elapsed <= YOUTUBE_RETENTION_MAX_MS;
    })
    .sort((a, b) => a.observedAt.getTime() - b.observedAt.getTime());

  const baseline = comparablePrior[0] || null;

  if (baseline && baseline.viewCount !== null && params.latestViewCount !== null) {
    const elapsedMs = nowMs - baseline.observedAt.getTime();
    const elapsedMinutes = Math.round(elapsedMs / 60_000);
    const elapsedHours = Math.max(1, elapsedMs / 3_600_000);
    const viewDelta = params.latestViewCount - baseline.viewCount;
    const viewsPerHour = Math.round(viewDelta / elapsedHours);
    const pctGain = baseline.viewCount > 0 ? (viewDelta / baseline.viewCount) * 100 : 0;

    if (viewDelta >= 250 && (pctGain >= 5 || viewsPerHour >= 100)) {
      return {
        source: 'application_derived',
        notOfficialYouTubeMetric: true,
        evidenceLabel: 'emerging_topic',
        growthStatus: 'observed_growth',
        priorObservedAt: baseline.observedAt.toISOString(),
        latestObservedAt: latestIso,
        elapsedMinutes,
        viewDelta,
        viewsPerHour,
        honestyNote: `Application-derived comparison across 2 timestamped observations (${elapsedMinutes}m apart, +${viewDelta.toLocaleString()} views). Independent app assessment—not an official YouTube growth metric.`,
      };
    }

    return {
      source: 'application_derived',
      notOfficialYouTubeMetric: true,
      evidenceLabel:
        params.queryType === 'most_popular_chart'
          ? 'popular_now'
          : isRecentPublication(params.publishedAt, nowMs)
          ? 'recent'
          : 'niche_inspiration',
      growthStatus: 'stable_or_flat',
      priorObservedAt: baseline.observedAt.toISOString(),
      latestObservedAt: latestIso,
      elapsedMinutes,
      viewDelta,
      viewsPerHour,
      honestyNote:
        params.queryType === 'most_popular_chart'
          ? `Listed on YouTube's ${params.region} ${getYouTubeCategoryLabel(params.categoryId)} mostPopular chart; two observations did not show rapid acceleration. Does not represent every niche or other social platforms.`
          : `Observed twice (${elapsedMinutes}m apart) without measurable acceleration; labeled conservatively based on recency.`,
    };
  }

  // Single observation — NEVER claim growth or acceleration
  if (params.queryType === 'most_popular_chart') {
    return {
      source: 'application_derived',
      notOfficialYouTubeMetric: true,
      evidenceLabel: 'popular_now',
      growthStatus: 'insufficient_history',
      priorObservedAt: null,
      latestObservedAt: latestIso,
      elapsedMinutes: null,
      viewDelta: null,
      viewsPerHour: null,
      honestyNote: `Single observation from YouTube's ${params.region} ${getYouTubeCategoryLabel(params.categoryId)} mostPopular chart. Popularity on a regional YouTube chart does not prove niche acceleration or activity on other platforms.`,
    };
  }

  if (isRecentPublication(params.publishedAt, nowMs)) {
    return {
      source: 'application_derived',
      notOfficialYouTubeMetric: true,
      evidenceLabel: 'recent',
      growthStatus: 'insufficient_history',
      priorObservedAt: null,
      latestObservedAt: latestIso,
      elapsedMinutes: null,
      viewDelta: null,
      viewsPerHour: null,
      honestyNote:
        'Single observation from a recent YouTube niche search. One snapshot cannot measure growth—a second comparable observation at least 60 minutes later is required.',
    };
  }

  return {
    source: 'application_derived',
    notOfficialYouTubeMetric: true,
    evidenceLabel: 'niche_inspiration',
    growthStatus: 'insufficient_history',
    priorObservedAt: null,
    latestObservedAt: latestIso,
    elapsedMinutes: null,
    viewDelta: null,
    viewsPerHour: null,
    honestyNote:
      'Single observation from a YouTube niche search with older publication date and no multi-point growth history. Useful as niche inspiration rather than proof of current acceleration.',
  };
}

function isRecentPublication(publishedAt: string | null, nowMs: number): boolean {
  if (!publishedAt) return false;
  const pubMs = Date.parse(publishedAt);
  if (!Number.isFinite(pubMs)) return false;
  return nowMs - pubMs <= RECENT_PUBLICATION_WINDOW_MS && pubMs <= nowMs + 86_400_000;
}

interface RawYouTubeVideoItem {
  id?: string | { videoId?: string };
  snippet?: {
    title?: string;
    publishedAt?: string;
    channelTitle?: string;
    categoryId?: string;
    defaultAudioLanguage?: string;
    defaultLanguage?: string;
  };
  statistics?: {
    viewCount?: string;
    likeCount?: string;
    commentCount?: string;
  };
  contentDetails?: {
    duration?: string;
  };
}

/**
 * Normalizes raw YouTube Data API v3 `videos.list` items into strictly permitted, sanitized evidence records.
 */
export function normalizeYouTubeVideoItems(params: {
  rawItems: RawYouTubeVideoItem[];
  queryType: YouTubeQueryType;
  queryKey: string;
  region: string;
  language: string;
  retrievedAt: Date;
  cacheTtlMs: number;
  priorObservationsByVideoId?: Map<string, EvidenceObservationPoint[]>;
}): NormalizedTrendEvidenceItem[] {
  const retrievedIso = params.retrievedAt.toISOString();
  const expiresIso = new Date(params.retrievedAt.getTime() + params.cacheTtlMs).toISOString();
  const retentionPurgeIso = new Date(
    params.retrievedAt.getTime() + YOUTUBE_RETENTION_MAX_MS
  ).toISOString();

  const seen = new Set<string>();
  const normalized: NormalizedTrendEvidenceItem[] = [];

  params.rawItems.forEach((raw, idx) => {
    const rawId = typeof raw.id === 'string' ? raw.id : raw.id?.videoId;
    if (!isValidYouTubeVideoId(rawId)) return;
    const videoId = rawId.trim();
    if (seen.has(videoId)) return;
    seen.add(videoId);

    const sourceUrl = buildSafeYouTubeWatchUrl(videoId);
    if (!sourceUrl) return;

    const titleOrTopic = sanitizeExternalEvidenceText(raw.snippet?.title, 160);
    if (!titleOrTopic) return;

    const channelTitle = sanitizeExternalEvidenceText(raw.snippet?.channelTitle, 80) || null;
    const publishedAt =
      raw.snippet?.publishedAt && Number.isFinite(Date.parse(raw.snippet.publishedAt))
        ? new Date(raw.snippet.publishedAt).toISOString()
        : null;

    const categoryId = raw.snippet?.categoryId ? String(raw.snippet.categoryId).trim() : null;
    const viewCount = parseOptionalInt(raw.statistics?.viewCount);
    const likeCount = parseOptionalInt(raw.statistics?.likeCount);
    const commentCount = parseOptionalInt(raw.statistics?.commentCount);
    const durationIso =
      typeof raw.contentDetails?.duration === 'string'
        ? raw.contentDetails.duration.slice(0, 24)
        : null;
    const durationSec = parseIso8601DurationToSeconds(durationIso);

    const providerMetrics: ProviderSuppliedMetrics = {
      source: 'youtube_data_api',
      queryType: params.queryType,
      viewCount,
      likeCount,
      commentCount,
      categoryId,
      categoryLabel: categoryId ? getYouTubeCategoryLabel(categoryId) : null,
      channelTitle,
      durationIso,
      durationSec,
      chartRank: params.queryType === 'most_popular_chart' ? idx + 1 : null,
    };

    const priorObs = params.priorObservationsByVideoId?.get(videoId) || [];
    const applicationAssessment = evaluateEvidenceGrowth({
      queryType: params.queryType,
      region: params.region,
      categoryId,
      publishedAt,
      latestViewCount: viewCount,
      latestObservedAt: params.retrievedAt,
      priorObservations: priorObs,
    });

    normalized.push({
      id: createStableDiscoverId('devid'),
      provider: 'youtube_data_api',
      queryType: params.queryType,
      queryKey: params.queryKey,
      sourceUrl,
      sourceIdentifier: videoId,
      titleOrTopic,
      publishedAt,
      retrievedAt: retrievedIso,
      region: params.region,
      language: params.language,
      providerMetrics,
      applicationAssessment,
      metricObservedAt: retrievedIso,
      expiresAt: expiresIso,
      retentionPurgeAt: retentionPurgeIso,
      isDemo: false,
    });
  });

  return normalized;
}

function classifyYouTubeError(
  httpStatus: number,
  body: unknown
): { status: 'quota_exhausted' | 'error'; code: string; message: string } {
  const errObj = (body as { error?: { message?: string; errors?: Array<{ reason?: string }> } })
    ?.error;
  const reasons = (errObj?.errors || []).map((e) => e.reason || '').filter(Boolean);
  const primaryReason = reasons[0] || `http_${httpStatus}`;

  if (
    httpStatus === 403 &&
    reasons.some((r) =>
      ['quotaExceeded', 'dailyLimitExceeded', 'rateLimitExceeded', 'userRateLimitExceeded'].includes(r)
    )
  ) {
    return {
      status: 'quota_exhausted',
      code: primaryReason,
      message:
        'YouTube Data API daily quota or rate limit was reached. Existing valid cached evidence (if any) will be shown until quota resets.',
    };
  }

  if (httpStatus === 400 || httpStatus === 403) {
    return {
      status: 'error',
      code: primaryReason,
      message: sanitizeExternalEvidenceText(
        errObj?.message || `YouTube Data API rejected the request (HTTP ${httpStatus}).`,
        180
      ),
    };
  }

  return {
    status: 'error',
    code: primaryReason,
    message: `YouTube Data API returned HTTP ${httpStatus}.`,
  };
}

/**
 * Fetches YouTube `videos.list?chart=mostPopular` for a region + optional category.
 * Strictly bounded to 1 page and <= MAX_CHART_RESULTS items.
 */
export async function fetchYouTubeMostPopularChart(params: {
  apiKey?: string | null;
  region: string;
  language: string;
  categoryId?: string;
  maxResults?: number;
  etag?: string | null;
  priorObservationsByVideoId?: Map<string, EvidenceObservationPoint[]>;
  fetchImpl?: typeof fetch;
}): Promise<YouTubeFetchOutcome> {
  const region = normalizeRegionCode(params.region);
  const language = normalizeLanguageCode(params.language);
  const categoryId = normalizeCategoryId(params.categoryId);
  const maxResults = Math.min(MAX_CHART_RESULTS, Math.max(1, Math.round(params.maxResults || 8)));
  const cacheKey = buildPublicEvidenceCacheKey({
    queryType: 'most_popular_chart',
    region,
    categoryId,
  });

  const now = new Date();
  const retrievedAt = now.toISOString();
  const expiresAt = new Date(now.getTime() + CHART_CACHE_TTL_MS).toISOString();
  const retentionPurgeAt = new Date(now.getTime() + YOUTUBE_RETENTION_MAX_MS).toISOString();

  if (!params.apiKey || !params.apiKey.trim()) {
    return {
      queryType: 'most_popular_chart',
      cacheKey,
      status: 'unconfigured',
      items: [],
      etag: null,
      retrievedAt,
      expiresAt,
      retentionPurgeAt,
      errorCode: 'missing_youtube_api_key',
      errorMessage:
        'Server-side YOUTUBE_API_KEY (or GOOGLE_YOUTUBE_API_KEY) is not configured. Live YouTube popularity charts are unavailable.',
      httpStatus: null,
    };
  }

  const url = new URL(`${YOUTUBE_API_ORIGIN}/videos`);
  url.searchParams.set('part', 'snippet,statistics,contentDetails');
  url.searchParams.set('chart', 'mostPopular');
  url.searchParams.set('regionCode', region);
  url.searchParams.set('maxResults', String(maxResults));
  if (categoryId !== '0') {
    url.searchParams.set('videoCategoryId', categoryId);
  }
  url.searchParams.set('key', params.apiKey.trim());

  const headers: Record<string, string> = { Accept: 'application/json' };
  if (params.etag) {
    headers['If-None-Match'] = params.etag;
  }

  const fetchFn = params.fetchImpl || fetch;

  try {
    const res = await fetchFn(url.toString(), {
      method: 'GET',
      headers,
      signal: AbortSignal.timeout(10_000),
    });

    if (res.status === 304) {
      return {
        queryType: 'most_popular_chart',
        cacheKey,
        status: 'not_modified',
        items: [],
        etag: res.headers.get('etag') || params.etag || null,
        retrievedAt,
        expiresAt,
        retentionPurgeAt,
        errorCode: null,
        errorMessage: null,
        httpStatus: 304,
      };
    }

    const body = await readJsonResponseWithLimit<any>(res, 2 * 1024 * 1024) ?? {};
    if (!res.ok) {
      const classified = classifyYouTubeError(res.status, body);
      return {
        queryType: 'most_popular_chart',
        cacheKey,
        status: classified.status,
        items: [],
        etag: null,
        retrievedAt,
        expiresAt,
        retentionPurgeAt,
        errorCode: classified.code,
        errorMessage: classified.message,
        httpStatus: res.status,
      };
    }

    const payload = body as { etag?: string; items?: RawYouTubeVideoItem[] };
    const items = normalizeYouTubeVideoItems({
      rawItems: Array.isArray(payload.items) ? payload.items : [],
      queryType: 'most_popular_chart',
      queryKey: cacheKey,
      region,
      language,
      retrievedAt: now,
      cacheTtlMs: CHART_CACHE_TTL_MS,
      priorObservationsByVideoId: params.priorObservationsByVideoId,
    });

    return {
      queryType: 'most_popular_chart',
      cacheKey,
      status: 'ok',
      items,
      etag: payload.etag || res.headers.get('etag') || null,
      retrievedAt,
      expiresAt,
      retentionPurgeAt,
      errorCode: null,
      errorMessage: null,
      httpStatus: res.status,
    };
  } catch (error) {
    return {
      queryType: 'most_popular_chart',
      cacheKey,
      status: 'error',
      items: [],
      etag: null,
      retrievedAt,
      expiresAt,
      retentionPurgeAt,
      errorCode: 'network_error',
      errorMessage:
        error instanceof Error
          ? `Could not reach YouTube Data API: ${sanitizeExternalEvidenceText(error.message, 120)}`
          : 'Network error contacting YouTube Data API.',
      httpStatus: null,
    };
  }
}

/**
 * Performs a controlled, single-page niche search (`search.list?type=video`)
 * followed by a single batched `videos.list?id=...` call for real statistics & durations.
 */
export async function fetchYouTubeNicheSearch(params: {
  apiKey?: string | null;
  query: string;
  region: string;
  language: string;
  maxResults?: number;
  order?: 'relevance' | 'date' | 'viewCount';
  publishedWithinDays?: number;
  priorObservationsByVideoId?: Map<string, EvidenceObservationPoint[]>;
  fetchImpl?: typeof fetch;
}): Promise<YouTubeFetchOutcome> {
  const region = normalizeRegionCode(params.region);
  const language = normalizeLanguageCode(params.language);
  const validatedQuery = validateAndSanitizeNicheQuery(params.query);

  const now = new Date();
  const retrievedAt = now.toISOString();
  const expiresAt = new Date(now.getTime() + SEARCH_CACHE_TTL_MS).toISOString();
  const retentionPurgeAt = new Date(now.getTime() + YOUTUBE_RETENTION_MAX_MS).toISOString();

  if (!validatedQuery.valid) {
    return {
      queryType: 'niche_search',
      cacheKey: buildPublicEvidenceCacheKey({
        queryType: 'niche_search',
        region,
        language,
        normalizedQuery: 'invalid',
      }),
      status: 'error',
      items: [],
      etag: null,
      retrievedAt,
      expiresAt,
      retentionPurgeAt,
      errorCode: 'invalid_query',
      errorMessage: validatedQuery.error,
      httpStatus: 400,
    };
  }

  const cacheKey = buildPublicEvidenceCacheKey({
    queryType: 'niche_search',
    region,
    language,
    normalizedQuery: validatedQuery.query,
  });

  if (!params.apiKey || !params.apiKey.trim()) {
    return {
      queryType: 'niche_search',
      cacheKey,
      status: 'unconfigured',
      items: [],
      etag: null,
      retrievedAt,
      expiresAt,
      retentionPurgeAt,
      errorCode: 'missing_youtube_api_key',
      errorMessage:
        'Server-side YOUTUBE_API_KEY (or GOOGLE_YOUTUBE_API_KEY) is not configured. Live YouTube niche search is unavailable.',
      httpStatus: null,
    };
  }

  const maxResults = Math.min(MAX_SEARCH_RESULTS, Math.max(1, Math.round(params.maxResults || 8)));
  const allowedOrders = new Set(['relevance', 'date', 'viewCount']);
  const order = allowedOrders.has(params.order || '') ? (params.order as string) : 'relevance';
  const daysBack = Math.min(90, Math.max(7, Math.round(params.publishedWithinDays || 30)));
  const publishedAfter = new Date(now.getTime() - daysBack * 24 * 60 * 60 * 1000).toISOString();

  const searchUrl = new URL(`${YOUTUBE_API_ORIGIN}/search`);
  searchUrl.searchParams.set('part', 'snippet');
  searchUrl.searchParams.set('type', 'video');
  searchUrl.searchParams.set('q', validatedQuery.query);
  searchUrl.searchParams.set('regionCode', region);
  searchUrl.searchParams.set('relevanceLanguage', language);
  searchUrl.searchParams.set('order', order);
  searchUrl.searchParams.set('publishedAfter', publishedAfter);
  searchUrl.searchParams.set('safeSearch', 'moderate');
  searchUrl.searchParams.set('maxResults', String(maxResults));
  searchUrl.searchParams.set('key', params.apiKey.trim());

  const fetchFn = params.fetchImpl || fetch;

  try {
    const searchRes = await fetchFn(searchUrl.toString(), {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(10_000),
    });

    const searchBody = await readJsonResponseWithLimit<any>(searchRes, 2 * 1024 * 1024) ?? {};
    if (!searchRes.ok) {
      const classified = classifyYouTubeError(searchRes.status, searchBody);
      return {
        queryType: 'niche_search',
        cacheKey,
        status: classified.status,
        items: [],
        etag: null,
        retrievedAt,
        expiresAt,
        retentionPurgeAt,
        errorCode: classified.code,
        errorMessage: classified.message,
        httpStatus: searchRes.status,
      };
    }

    const rawSearchItems = Array.isArray((searchBody as { items?: RawYouTubeVideoItem[] }).items)
      ? ((searchBody as { items: RawYouTubeVideoItem[] }).items)
      : [];

    const validVideoIds = Array.from(
      new Set(
        rawSearchItems
          .map((item) => (typeof item.id === 'string' ? item.id : item.id?.videoId))
          .filter(isValidYouTubeVideoId)
      )
    ).slice(0, MAX_SEARCH_RESULTS);

    if (validVideoIds.length === 0) {
      return {
        queryType: 'niche_search',
        cacheKey,
        status: 'ok',
        items: [],
        etag: (searchBody as { etag?: string }).etag || null,
        retrievedAt,
        expiresAt,
        retentionPurgeAt,
        errorCode: null,
        errorMessage: null,
        httpStatus: searchRes.status,
      };
    }

    // Batched `videos.list` enrichment (1 request for all validated IDs)
    const videosUrl = new URL(`${YOUTUBE_API_ORIGIN}/videos`);
    videosUrl.searchParams.set('part', 'snippet,statistics,contentDetails');
    videosUrl.searchParams.set('id', validVideoIds.join(','));
    videosUrl.searchParams.set('maxResults', String(validVideoIds.length));
    videosUrl.searchParams.set('key', params.apiKey.trim());

    const videosRes = await fetchFn(videosUrl.toString(), {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(10_000),
    });

    const videosBody = await readJsonResponseWithLimit<any>(videosRes, 2 * 1024 * 1024) ?? {};
    const itemsToNormalize: RawYouTubeVideoItem[] =
      videosRes.ok && Array.isArray((videosBody as { items?: RawYouTubeVideoItem[] }).items)
        ? (videosBody as { items: RawYouTubeVideoItem[] }).items
        : rawSearchItems;

    const normalized = normalizeYouTubeVideoItems({
      rawItems: itemsToNormalize,
      queryType: 'niche_search',
      queryKey: cacheKey,
      region,
      language,
      retrievedAt: now,
      cacheTtlMs: SEARCH_CACHE_TTL_MS,
      priorObservationsByVideoId: params.priorObservationsByVideoId,
    });

    return {
      queryType: 'niche_search',
      cacheKey,
      status: 'ok',
      items: normalized,
      etag: (searchBody as { etag?: string }).etag || null,
      retrievedAt,
      expiresAt,
      retentionPurgeAt,
      errorCode: null,
      errorMessage: null,
      httpStatus: searchRes.status,
    };
  } catch (error) {
    return {
      queryType: 'niche_search',
      cacheKey,
      status: 'error',
      items: [],
      etag: null,
      retrievedAt,
      expiresAt,
      retentionPurgeAt,
      errorCode: 'network_error',
      errorMessage:
        error instanceof Error
          ? `Could not reach YouTube Data API: ${sanitizeExternalEvidenceText(error.message, 120)}`
          : 'Network error contacting YouTube Data API.',
      httpStatus: null,
    };
  }
}
