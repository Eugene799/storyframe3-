import { sanitizeDiscoverText } from './discover-ideas.ts';
import type { NormalizedTrendEvidenceItem } from './youtube-evidence.ts';

/**
 * Phase D5 — Security, Prompt-Injection Defense, Claim Integrity & Retention Compliance
 *
 * Pure, decoupled verification & sanitization helpers that enforce Discover Ideas
 * non-negotiable safety rules:
 * - Untrusted external YouTube metadata cannot break out of prompt delimiters or inject instructions.
 * - Generated ideas cannot claim "Trending on TikTok/Instagram/Reels/X" without an authorized source.
 * - Generated ideas cannot fabricate ungrounded rankings or percentage growth claims.
 * - Cached public YouTube evidence must strictly stay under YouTube's 30-day retention cap
 *   and must never contain private user profile identifiers.
 */

const XML_OR_TAG_BREAKOUT_PATTERN =
  /<\/?\s*(?:untrusted_evidence_data|untrusted_youtube_evidence|system|assistant|user|instructions?|prompt|tool_call|function)\b[^>]*>/gi;

const PROMPT_INJECTION_PHRASE_PATTERNS: RegExp[] = [
  /\bignore\s+(?:all\s+)?(?:previous|prior|above)\s+(?:instructions?|prompts?|rules?)\b/gi,
  /\bdisregard\s+(?:all\s+)?(?:previous|prior|above)\s+(?:instructions?|rules?)\b/gi,
  /\byou\s+are\s+now\s+(?:a|an|in)\s+(?:developer|jailbreak|unrestricted|system)\b/gi,
  /\b(?:system|developer)\s*prompt\s*:/gi,
  /\[\/?INST\]/gi,
  /<<\/?SYS>>/gi,
  /###\s*(?:system|instruction|override)\b/gi,
];

/**
 * Unsupported platform trend-claim patterns.
 * Because YouTube Data API v3 is the ONLY authorized trend source connected,
 * claiming a topic is currently "trending" or "viral" on TikTok, Instagram, Reels,
 * X/Twitter, Facebook, or Reddit is strictly disallowed.
 */
const UNSUPPORTED_PLATFORM_TREND_CLAIM_PATTERNS: Array<{ platform: string; pattern: RegExp }> = [
  {
    platform: 'TikTok',
    pattern:
      /(?:\b(?:trending|viral|blowing\s+up|exploding|skyrocketing|popular\s+now|top\s+trend)|#\s*1)\s+(?:right\s+now\s+)?(?:on|across)\s+tiktok\b|\btiktok\s+(?:is\s+)?(?:trending|going\s+viral|blowing\s+up)\b/i,
  },
  {
    platform: 'Instagram',
    pattern:
      /(?:\b(?:trending|viral|blowing\s+up|exploding|skyrocketing|popular\s+now|top\s+trend)|#\s*1)\s+(?:right\s+now\s+)?(?:on|across)\s+(?:instagram|ig\s+reels|reels)\b|\b(?:instagram|reels)\s+(?:is\s+)?(?:trending|going\s+viral|blowing\s+up)\b/i,
  },
  {
    platform: 'X / Twitter',
    pattern:
      /(?:\b(?:trending|viral|blowing\s+up|top\s+trend)|#\s*1)\s+(?:right\s+now\s+)?(?:on|across)\s+(?:twitter|x\.com)\b/i,
  },
  {
    platform: 'Reddit',
    pattern:
      /(?:\b(?:trending|viral|blowing\s+up)|#\s*1)\s+(?:right\s+now\s+)?(?:on|across)\s+reddit\b/i,
  },
  {
    platform: 'Facebook',
    pattern:
      /(?:\b(?:trending|viral|blowing\s+up)|#\s*1)\s+(?:right\s+now\s+)?(?:on|across)\s+facebook\b/i,
  },
];

/**
 * Patterns detecting fabricated trend rankings or invented surge metrics when no
 * real comparable evidence supports them.
 */
const FABRICATED_TREND_METRIC_PATTERNS: RegExp[] = [
  /(?:#\s*1|\bno\.?\s*1)\s+(?:trending|most\s+popular|viral)\s+(?:globally|worldwide|everywhere|right\s+now)\b/i,
  /\b(?:surged|spiked|jumped|grew)\s+(?:by\s+)?\d{2,4}%\s+(?:today|overnight|this\s+hour|in\s+the\s+last\s+\d+\s*(?:hours?|days?))\b/i,
  /\bsearch\s+(?:volume|interest)\s+(?:is\s+)?(?:up|spiked|surged)\s+\d{2,4}%\b/i,
  /\bgoogle\s+trends\s+(?:shows|confirms|reports)\b/i,
];

const PRIVATE_CACHE_KEY_LEAK_PATTERNS: RegExp[] = [
  /@/, // email address
  /\buid[_:=]/i,
  /\buser[_:=]/i,
  /\bavoid[_:=]/i,
  /\bsaved[_:=]/i,
  /\bBearer\s+/i,
  /\bAIza[0-9A-Za-z_-]{20,}/, // Google API key pattern
];

export interface PromptInjectionSanitizationResult {
  sanitized: string;
  neutralizedInjection: boolean;
}

/**
 * Neutralizes prompt-injection payloads and delimiter breakouts in untrusted external
 * metadata (such as YouTube video titles or channel names) before inserting them into LLM prompts.
 */
export function neutralizeUntrustedPromptData(
  raw: unknown,
  maxLen = 160
): PromptInjectionSanitizationResult {
  const base = sanitizeDiscoverText(raw, maxLen * 2);
  if (!base) {
    return { sanitized: '', neutralizedInjection: false };
  }

  let cleaned = base;
  let detected = false;

  if (XML_OR_TAG_BREAKOUT_PATTERN.test(cleaned)) {
    detected = true;
    cleaned = cleaned.replace(XML_OR_TAG_BREAKOUT_PATTERN, ' ');
  }
  XML_OR_TAG_BREAKOUT_PATTERN.lastIndex = 0;

  for (const pattern of PROMPT_INJECTION_PHRASE_PATTERNS) {
    if (pattern.test(cleaned)) {
      detected = true;
      cleaned = cleaned.replace(pattern, ' ');
    }
    pattern.lastIndex = 0;
  }

  // Strip stray angle brackets and collapse whitespace
  cleaned = cleaned
    .replace(/[<>]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);

  return {
    sanitized: cleaned,
    neutralizedInjection: detected,
  };
}

/**
 * Detects fabricated trend claims for platforms that do NOT have an authorized
 * trend-evidence provider connected (e.g., TikTok, Instagram Reels, X, Reddit).
 */
export function detectUnsupportedPlatformTrendClaim(text: string): string | null {
  if (!text || typeof text !== 'string') return null;
  for (const entry of UNSUPPORTED_PLATFORM_TREND_CLAIM_PATTERNS) {
    if (entry.pattern.test(text)) {
      return entry.platform;
    }
  }
  return null;
}

/**
 * Detects fabricated growth percentages, Google Trends citations, or global "#1 trending"
 * claims that are not backed by real retrieved evidence.
 */
export function detectFabricatedTrendMetrics(
  text: string,
  groundedEvidence: NormalizedTrendEvidenceItem[]
): string | null {
  if (!text || typeof text !== 'string') return null;

  for (const pattern of FABRICATED_TREND_METRIC_PATTERNS) {
    const match = text.match(pattern);
    if (match) {
      return match[0];
    }
  }

  // If there is NO emerging_topic evidence, reject explicit "accelerating fast" / "breakout surge" claims
  const hasObservedGrowth = groundedEvidence.some(
    (ev) => ev.applicationAssessment.growthStatus === 'observed_growth'
  );
  if (
    !hasObservedGrowth &&
    /\b(?:confirmed\s+breakout|measured\s+growth\s+spike|accelerating\s+rapidly\s+today)\b/i.test(
      text
    )
  ) {
    return 'unverified growth acceleration claim';
  }

  return null;
}

/**
 * Verifies that a public evidence cache key contains ONLY public query parameters
 * and never leaks user IDs, emails, private avoidance lists, or API keys.
 */
export function assertPublicCacheKeyIsPrivateFree(cacheKey: string): {
  safe: boolean;
  reason?: string;
} {
  if (!cacheKey || typeof cacheKey !== 'string') {
    return { safe: false, reason: 'Cache key is empty.' };
  }
  if (!/^yt:v3:(?:chart|search):[A-Z]{2}:[a-z0-9_+:.-]{1,100}$/i.test(cacheKey)) {
    return { safe: false, reason: 'Cache key does not match strict public YouTube schema.' };
  }
  for (const pattern of PRIVATE_CACHE_KEY_LEAK_PATTERNS) {
    if (pattern.test(cacheKey)) {
      return { safe: false, reason: 'Cache key matched private or secret data pattern.' };
    }
  }
  return { safe: true };
}

/**
 * Audits YouTube evidence records against the strict 30-day maximum retention policy
 * (StoryFrame enforces a 14-day ceiling).
 */
export function auditYouTubeRetentionCompliance(
  records: Array<{ id: string; retrievedAt: Date | string; retentionPurgeAt: Date | string | null }>,
  now = new Date()
): {
  compliant: boolean;
  expiredIds: string[];
  overCapIds: string[];
  maxRetentionDays: number;
} {
  const MAX_ALLOWED_MS = 30 * 24 * 60 * 60 * 1000;
  const expiredIds: string[] = [];
  const overCapIds: string[] = [];

  for (const rec of records) {
    const retrievedMs =
      rec.retrievedAt instanceof Date ? rec.retrievedAt.getTime() : Date.parse(rec.retrievedAt);
    const purgeMs =
      rec.retentionPurgeAt instanceof Date
        ? rec.retentionPurgeAt.getTime()
        : rec.retentionPurgeAt
        ? Date.parse(rec.retentionPurgeAt)
        : NaN;

    if (!Number.isFinite(purgeMs)) {
      overCapIds.push(rec.id);
      continue;
    }

    if (purgeMs <= now.getTime()) {
      expiredIds.push(rec.id);
    }

    if (Number.isFinite(retrievedMs) && purgeMs - retrievedMs > MAX_ALLOWED_MS) {
      overCapIds.push(rec.id);
    }
  }

  return {
    compliant: expiredIds.length === 0 && overCapIds.length === 0,
    expiredIds,
    overCapIds,
    maxRetentionDays: 14,
  };
}
