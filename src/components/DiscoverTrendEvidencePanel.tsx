'use client';

import React, { useState, useEffect, useRef } from 'react';
import {
  RefreshCw,
  ExternalLink,
  AlertCircle,
  Clock,
  Database,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import type { DiscoverPreferencesRecord } from '@/src/lib/discover-ideas.ts';
import type {
  DiscoverTrendEvidencePayload,
  EvidenceQuerySummary,
} from '@/src/lib/discover-evidence-repository.ts';
import {
  YOUTUBE_VIDEO_CATEGORIES,
  inferYouTubeCategoryForNiche,
  type EvidenceAssessmentLabel,
} from '@/src/lib/youtube-evidence.ts';

interface DiscoverTrendEvidencePanelProps {
  preferences: DiscoverPreferencesRecord;
  isAuthenticated: boolean;
  idToken: string | null;
  initialEvidence: DiscoverTrendEvidencePayload | null;
  onEvidenceUpdated?: (evidence: DiscoverTrendEvidencePayload) => void;
  hasOnlyDemoCards?: boolean;
  isSynthesizingIdeas?: boolean;
  onSynthesizeIdeasFromEvidence?: () => void;
}

const ASSESSMENT_LABEL_TEXT: Record<EvidenceAssessmentLabel, string> = {
  popular_now: 'Popular now',
  emerging_topic: 'Emerging topic',
  recent: 'Recent',
  niche_inspiration: 'Niche inspiration',
};

function formatCompactCount(val: number | null): string {
  if (val === null || !Number.isFinite(val)) return 'N/A';
  if (val >= 1_000_000) return `${(val / 1_000_000).toFixed(1)}M`;
  if (val >= 1_000) return `${(val / 1_000).toFixed(1)}K`;
  return val.toLocaleString();
}

function formatUtcTimestamp(iso: string | null): string {
  if (!iso) return 'Not checked';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'Not checked';
  return d.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function getSourceStatusLabel(source: EvidenceQuerySummary): {
  text: string;
  tone: string;
} {
  switch (source.status) {
    case 'ok':
      return { text: 'Newly retrieved', tone: 'text-emerald-400' };
    case 'cached':
      return { text: 'Cached (fresh)', tone: 'text-sky-400' };
    case 'stale_cache':
      return { text: 'Cached (stale)', tone: 'text-amber-400' };
    case 'empty':
      return { text: 'No matching videos', tone: 'text-slate-400' };
    case 'quota_exhausted':
      return { text: 'Quota exhausted', tone: 'text-amber-400' };
    case 'unconfigured':
      return { text: 'API key not set', tone: 'text-slate-400' };
    case 'error':
      return { text: 'Provider error', tone: 'text-rose-400' };
    default:
      return { text: 'Not checked yet', tone: 'text-slate-400' };
  }
}

export default function DiscoverTrendEvidencePanel({
  preferences,
  isAuthenticated,
  idToken,
  initialEvidence,
  onEvidenceUpdated,
  hasOnlyDemoCards = false,
  isSynthesizingIdeas = false,
  onSynthesizeIdeasFromEvidence,
}: DiscoverTrendEvidencePanelProps) {
  const [evidence, setEvidence] = useState<DiscoverTrendEvidencePayload | null>(initialEvidence);
  const [selectedCategoryId, setSelectedCategoryId] = useState<string>(() =>
    initialEvidence?.categoryId || inferYouTubeCategoryForNiche(preferences.primaryNiche)
  );
  const [queryMode, setQueryMode] = useState<'both' | 'chart' | 'niche_search'>('both');
  const [updating, setUpdating] = useState(false);
  const [expanded, setExpanded] = useState(true);
  const [actionError, setActionError] = useState<string | null>(null);
  const requestSeqRef = useRef(0);
  const abortControllerRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      abortControllerRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    if (initialEvidence) {
      const timer = window.setTimeout(() => {
        setEvidence(initialEvidence);
        setSelectedCategoryId(initialEvidence.categoryId);
      }, 0);
      return () => window.clearTimeout(timer);
    }
    return undefined;
  }, [initialEvidence]);

  // Sync default category when primary niche changes and cancel any stale in-flight evidence check
  useEffect(() => {
    abortControllerRef.current?.abort();
    requestSeqRef.current += 1;
    const inferred = inferYouTubeCategoryForNiche(preferences.primaryNiche);
    const timer = window.setTimeout(() => {
      setSelectedCategoryId(inferred);
      setUpdating(false);
    }, 0);
    return () => window.clearTimeout(timer);
  }, [preferences.primaryNiche, preferences.region, preferences.language]);

  const handleUpdateTrendData = async () => {
    setActionError(null);
    if (!isAuthenticated || !idToken) {
      setActionError(
        'Sign in with Google or email to retrieve live YouTube Data API v3 trend evidence from the server.'
      );
      return;
    }

    abortControllerRef.current?.abort();
    const controller = new AbortController();
    abortControllerRef.current = controller;
    const seq = ++requestSeqRef.current;

    setUpdating(true);
    try {
      const res = await fetch('/api/discover/evidence', {
        method: 'POST',
        signal: controller.signal,
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({
          query: preferences.primaryNiche,
          region: preferences.region,
          language: preferences.language,
          categoryId: selectedCategoryId,
          mode: queryMode,
          forceRefresh: true,
        }),
      });
      const data = await res.json();
      if (seq !== requestSeqRef.current) return;
      if (!res.ok) {
        setActionError(data.error || 'Could not update trend data right now.');
      } else if (data.evidence) {
        const nextEvidence = data.evidence as DiscoverTrendEvidencePayload;
        setEvidence(nextEvidence);
        onEvidenceUpdated?.(nextEvidence);
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      if (seq !== requestSeqRef.current) return;
      setActionError('Network error contacting trend-evidence service.');
    } finally {
      if (seq === requestSeqRef.current) {
        setUpdating(false);
      }
    }
  };

  const overallBadge = (() => {
    if (!isAuthenticated) {
      return { text: 'Sign in required for live check', tone: 'text-slate-400' };
    }
    if (!evidence) {
      return { text: 'Not checked yet', tone: 'text-slate-400' };
    }
    switch (evidence.overallStatus) {
      case 'ok':
        return { text: 'Live YouTube evidence', tone: 'text-emerald-400' };
      case 'cached':
        return { text: 'Cached public evidence', tone: 'text-sky-400' };
      case 'stale_cache':
        return { text: 'Stale cache fallback', tone: 'text-amber-400' };
      case 'partial':
        return { text: 'Partial evidence retrieved', tone: 'text-amber-400' };
      case 'insufficient_data':
        return { text: 'Insufficient matching data', tone: 'text-slate-300' };
      case 'quota_exhausted':
        return { text: 'YouTube quota exhausted', tone: 'text-amber-400' };
      case 'unconfigured':
        return { text: 'Server API key not configured', tone: 'text-amber-400' };
      case 'error':
        return { text: 'Provider unavailable', tone: 'text-rose-400' };
      default:
        return { text: 'Not checked yet', tone: 'text-slate-400' };
    }
  })();

  return (
    <section
      aria-label="YouTube Data API v3 trend evidence"
      className="rounded-lg border border-slate-800 bg-slate-900/70 p-4 sm:p-5 space-y-4"
    >
      {/* Top Bar */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs">
            <span className="font-semibold text-white">
              Trend Evidence · YouTube Data API v3
            </span>
            <span aria-hidden="true" className="text-slate-600">
              ·
            </span>
            <span className={`font-medium ${overallBadge.tone}`}>{overallBadge.text}</span>
            <span aria-hidden="true" className="text-slate-600">
              ·
            </span>
            <span className="font-mono tabular-nums text-[11px] text-slate-400 inline-flex items-center gap-1">
              <Clock className="w-3 h-3" />
              Last checked: {formatUtcTimestamp(evidence?.lastCheckedAt || null)}
            </span>
          </div>
          <p className="text-xs text-slate-400 leading-relaxed">
            Retrieves timestamped public YouTube popularity charts and controlled niche searches
            into a reusable public cache before creative generation. Updating trend data never
            spends media or video-rendering credits.
          </p>
        </div>

        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          aria-expanded={expanded}
          className="text-xs font-medium text-slate-300 hover:text-white inline-flex items-center gap-1 self-start lg:self-center whitespace-nowrap shrink-0 cursor-pointer"
        >
          {expanded ? (
            <>
              Hide evidence panel <ChevronUp className="w-3.5 h-3.5" />
            </>
          ) : (
            <>
              Show evidence panel <ChevronDown className="w-3.5 h-3.5" />
            </>
          )}
        </button>
      </div>

      {expanded && (
        <div className="space-y-4 pt-3 border-t border-slate-800">
          {/* Controls Row — Distinct "Update trend data" action */}
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 flex-1">
              <div>
                <label htmlFor="evidence-yt-category" className="sr-only">
                  YouTube chart category
                </label>
                <select
                  id="evidence-yt-category"
                  aria-label="YouTube chart category"
                  value={selectedCategoryId}
                  onChange={(e) => setSelectedCategoryId(e.target.value)}
                  className="w-full px-3 py-2 text-xs rounded-md bg-slate-950 border border-slate-800 text-slate-200 focus:outline-none focus:border-amber-500"
                >
                  {YOUTUBE_VIDEO_CATEGORIES.map((cat) => (
                    <option key={cat.id} value={cat.id}>
                      Chart category: {cat.label}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label htmlFor="evidence-query-mode" className="sr-only">
                  Evidence query scope
                </label>
                <select
                  id="evidence-query-mode"
                  aria-label="Evidence query scope"
                  value={queryMode}
                  onChange={(e) =>
                    setQueryMode(e.target.value as 'both' | 'chart' | 'niche_search')
                  }
                  className="w-full px-3 py-2 text-xs rounded-md bg-slate-950 border border-slate-800 text-slate-200 focus:outline-none focus:border-amber-500"
                >
                  <option value="both">Scope: Region chart + Niche search</option>
                  <option value="chart">Scope: Region/category chart only</option>
                  <option value="niche_search">Scope: Controlled niche search only</option>
                </select>
              </div>
            </div>

            <button
              type="button"
              onClick={() => void handleUpdateTrendData()}
              disabled={updating}
              className="px-4 py-2 text-xs font-semibold rounded-md bg-slate-100 text-slate-950 hover:bg-white disabled:opacity-50 transition-colors inline-flex items-center justify-center gap-2 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${updating ? 'animate-spin' : ''}`} />
              {updating ? 'Checking YouTube...' : 'Update trend data'}
            </button>
          </div>

          {actionError && (
            <div
              role="alert"
              className="flex items-start gap-2 px-3.5 py-2.5 rounded-md border border-rose-800/80 bg-rose-950/40 text-xs text-rose-200"
            >
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-rose-400" />
              <span>{actionError}</span>
            </div>
          )}

          {/* Per-Source Status Breakdown */}
          {evidence && (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
              {[evidence.sources.mostPopularChart, evidence.sources.nicheSearch].map((src) => {
                const statusInfo = getSourceStatusLabel(src);
                return (
                  <div
                    key={src.queryType}
                    className="rounded-md border border-slate-800 bg-slate-950/70 p-3 space-y-1.5"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium text-slate-200 truncate">{src.label}</span>
                      <span className={`text-[11px] font-medium shrink-0 ${statusInfo.tone}`}>
                        {statusInfo.text}
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[11px] font-mono tabular-nums text-slate-400">
                      <span>Items: {src.itemCount}</span>
                      <span aria-hidden="true">·</span>
                      <span>Checked: {formatUtcTimestamp(src.retrievedAt)}</span>
                      {src.expiresAt && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span>Revalidate: {formatUtcTimestamp(src.expiresAt)}</span>
                        </>
                      )}
                    </div>
                    {src.errorMessage && (
                      <p className="text-[11px] text-amber-300/90 leading-snug">
                        {src.errorMessage}
                      </p>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {/* Honest Notice / Empty / Unconfigured State */}
          {(!evidence || evidence.items.length === 0) ? (
            <div className="rounded-md border border-slate-800 bg-slate-950/50 p-4 space-y-2 text-xs">
              <div className="flex items-start gap-2.5">
                <Database className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                <div className="space-y-1">
                  <p className="font-medium text-slate-200">
                    {!isAuthenticated
                      ? 'Sign in to check live YouTube trend evidence'
                      : evidence?.overallStatus === 'unconfigured'
                      ? 'YouTube Data API v3 key is not configured on the server'
                      : evidence?.overallStatus === 'quota_exhausted'
                      ? 'YouTube Data API quota reached — no cached items available'
                      : evidence?.overallStatus === 'insufficient_data'
                      ? 'No matching YouTube videos found for this query'
                      : 'No trend evidence retrieved for this niche and region yet'}
                  </p>
                  <p className="text-slate-400 leading-relaxed">
                    {!isAuthenticated
                      ? 'Live YouTube Data API v3 calls run exclusively through the authenticated server route so API credentials stay private and public cache entries remain isolated from private user preferences.'
                      : evidence?.notice ||
                        'Click "Update trend data" above to query YouTube’s regional popular chart and a controlled niche search.'}
                  </p>
                  {isAuthenticated && evidence?.overallStatus === 'unconfigured' && (
                    <p className="text-[11px] text-slate-400">
                      Administrator setup: add a server-side{' '}
                      <code className="text-amber-300">YOUTUBE_API_KEY</code> (or{' '}
                      <code className="text-amber-300">GOOGLE_YOUTUBE_API_KEY</code>) environment
                      variable with YouTube Data API v3 enabled. No scraping or fabricated metrics
                      are used as a fallback.
                    </p>
                  )}
                </div>
              </div>
            </div>
          ) : (
            /* Sanitized Normalized Evidence Records */
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="text-slate-200 font-medium inline-flex items-center gap-1.5">
                  <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
                  {evidence.notice}
                </span>
                <span className="text-[11px] font-mono tabular-nums text-slate-400">
                  {evidence.fromCache
                    ? evidence.isStale
                      ? 'Source: Stale shared cache'
                      : 'Source: Shared public cache'
                    : 'Source: Fresh YouTube Data API v3 response'}
                </span>
              </div>

              {isAuthenticated && hasOnlyDemoCards && onSynthesizeIdeasFromEvidence && (
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-md border border-amber-500/40 bg-amber-500/10 px-3.5 py-2.5 text-xs">
                  <span className="text-amber-200">
                    Live trend evidence ready ({evidence.items.length} signals) — cards below are
                    still starter examples. Synthesize AI ideas grounded in these signals now.
                  </span>
                  <button
                    type="button"
                    disabled={isSynthesizingIdeas}
                    onClick={onSynthesizeIdeasFromEvidence}
                    className="px-3.5 py-1.5 rounded bg-amber-500 text-slate-950 font-semibold hover:bg-amber-400 disabled:opacity-50 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <Sparkles className="w-3.5 h-3.5" />
                    {isSynthesizingIdeas
                      ? 'Synthesizing...'
                      : 'Synthesize AI ideas from evidence'}
                  </button>
                </div>
              )}

              <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
                {evidence.items.slice(0, 8).map((item) => (
                  <div
                    key={item.id}
                    className="rounded-md border border-slate-800 bg-slate-950/75 p-3.5 space-y-2.5"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="space-y-0.5 min-w-0">
                        <a
                          href={item.sourceUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-xs font-semibold text-white hover:text-amber-300 transition-colors inline-flex items-center gap-1.5 leading-snug"
                        >
                          <span className="line-clamp-2">{item.titleOrTopic}</span>
                          <ExternalLink className="w-3 h-3 shrink-0 text-slate-400" />
                        </a>
                        <div className="text-[11px] text-slate-400">
                          {item.providerMetrics.channelTitle || 'YouTube creator'} ·{' '}
                          {item.queryType === 'most_popular_chart'
                            ? `Region Chart${item.providerMetrics.chartRank ? ` #${item.providerMetrics.chartRank}` : ''}`
                            : 'Niche Search'}{' '}
                          · {item.region}/{item.language}
                        </div>
                      </div>
                      <span className="text-[11px] font-medium text-amber-300 shrink-0">
                        {ASSESSMENT_LABEL_TEXT[item.applicationAssessment.evidenceLabel]}
                      </span>
                    </div>

                    {/* Provider-supplied metrics (strictly separated from app assessments) */}
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-2 border-t border-slate-800/80 text-[11px] font-mono tabular-nums">
                      <div>
                        <span className="block text-[10px] text-slate-500">YT Views</span>
                        <span className="text-slate-200">
                          {formatCompactCount(item.providerMetrics.viewCount)}
                        </span>
                      </div>
                      <div>
                        <span className="block text-[10px] text-slate-500">YT Likes</span>
                        <span className="text-slate-200">
                          {formatCompactCount(item.providerMetrics.likeCount)}
                        </span>
                      </div>
                      <div>
                        <span className="block text-[10px] text-slate-500">Published</span>
                        <span className="text-slate-200">
                          {item.publishedAt
                            ? new Date(item.publishedAt).toLocaleDateString(undefined, {
                                month: 'short',
                                day: 'numeric',
                              })
                            : 'N/A'}
                        </span>
                      </div>
                      <div>
                        <span className="block text-[10px] text-slate-500">Observed</span>
                        <span className="text-slate-200">
                          {formatUtcTimestamp(item.metricObservedAt)}
                        </span>
                      </div>
                    </div>

                    {/* Application-derived assessment (explicitly separated) */}
                    <div className="pt-2 border-t border-slate-800/60 text-[11px] text-slate-400 leading-snug space-y-0.5">
                      <div className="flex items-center justify-between gap-2 text-[10px] uppercase tracking-wider text-slate-500">
                        <span>Application-derived assessment (not official YouTube metric)</span>
                        <span className="font-mono">
                          {item.applicationAssessment.growthStatus === 'observed_growth'
                            ? `+${formatCompactCount(item.applicationAssessment.viewDelta)} views`
                            : 'Single snapshot'}
                        </span>
                      </div>
                      <p>{item.applicationAssessment.honestyNote}</p>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* YouTube Attribution & Compliance Footer */}
          <div className="pt-3 border-t border-slate-800/80 flex flex-col gap-1 text-[11px] text-slate-400">
            <div className="flex items-center gap-1.5 text-slate-300 font-medium">
              <ShieldCheck className="w-3.5 h-3.5 text-amber-400 shrink-0" />
              <span>Source attribution &amp; retention compliance: YouTube Data API v3</span>
            </div>
            <p>
              Regional popularity charts and search results reflect public YouTube activity only
              and do not represent every niche or other social platforms. Public evidence cache
              entries contain zero private user preferences and auto-purge within 14 days.
            </p>
          </div>
        </div>
      )}
    </section>
  );
}
