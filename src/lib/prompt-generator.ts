import { getServerEnvConfig } from './env-config.ts';
import { validateSafeExternalUrl } from './crypto-and-storage.ts';
import { CREATE_VIDEO_BUDGET, CREATE_VIDEO_FORM_DEFAULTS } from './create-video-form.ts';
import type { VideoGenVisualPacing, VideoRoutingMode } from './smart-video-router.ts';

export const PROMPT_GENERATOR_MAX_INPUT_CHARS = 4000;
export const PROMPT_GENERATOR_MAX_PROMPT_CHARS = 6000;
const URL_SOURCE_MAX_CHARS = 6000;
const URL_FETCH_MAX_BYTES = 600 * 1024;
const URL_FETCH_TIMEOUT_MS = 12_000;

export const PROMPT_GENERATOR_VISUAL_STYLES = [
  'Leica 35mm Editorial Documentary',
  'Cinematic Architectural Realism',
  'Anamorphic Sci-Fi Noir',
  'Clean Isometric Technical Render',
] as const;

export const PROMPT_GENERATOR_PLATFORMS = [
  'YouTube Shorts',
  'TikTok',
  'Instagram Reels',
  'Facebook Reels',
  'YouTube',
] as const;

export const PROMPT_GENERATOR_VOICES = ['Kore', 'Charon', 'Puck', 'Fenrir', 'Zephyr'] as const;
export const PROMPT_GENERATOR_QUALITY_TIERS = ['fast_preview', 'standard', 'high_quality'] as const;
export const PROMPT_GENERATOR_MODES = ['text_to_video', 'script_to_video', 'image_to_video'] as const;
export const PROMPT_GENERATOR_PACING: readonly VideoGenVisualPacing[] = ['FAST', 'MEDIUM', 'SLOW'];
export const PROMPT_GENERATOR_ROUTING: readonly VideoRoutingMode[] = [
  'smart_mix',
  'videogen_first',
  'everypixel_first',
  'leonardo_first',
  'cloudflare_flux_first',
  'pexels_first',
  'json2video_first',
  'stock_and_ai_stretch',
];

export interface PromptGeneratorFields {
  title: string;
  prompt: string;
  formatType: 'short_form' | 'long_form';
  generationMode: 'text_to_video' | 'script_to_video' | 'image_to_video';
  targetDurationSec: number;
  aspectRatio: '9:16' | '16:9' | '1:1';
  visualStyle: string;
  customAiStyle: string;
  targetPlatform: string;
  voiceName: string;
  qualityTier: 'fast_preview' | 'standard' | 'high_quality';
  visualPacing: VideoGenVisualPacing;
  videoRoutingMode: VideoRoutingMode;
  budgetCapUsd: number;
}

export interface PromptGeneratorSource {
  kind: 'text' | 'url';
  url?: string;
  pageTitle?: string;
  extractedChars: number;
}

export interface PromptGeneratorResult {
  fields: PromptGeneratorFields;
  providerUsed: 'ollama_cloud' | 'deterministic';
  source: PromptGeneratorSource;
  notes: string[];
}

type FetchLike = typeof fetch;

function decodeHtmlEntities(input: string): string {
  const named: Record<string, string> = {
    amp: '&',
    lt: '<',
    gt: '>',
    quot: '"',
    apos: "'",
    nbsp: ' ',
    ndash: '-',
    mdash: '-',
    rsquo: "'",
    lsquo: "'",
    ldquo: '"',
    rdquo: '"',
    hellip: '...',
  };
  return input
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => {
      const code = parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 && code < 0x10ffff ? String.fromCodePoint(code) : '';
    })
    .replace(/&#(\d+);/g, (_, dec: string) => {
      const code = parseInt(dec, 10);
      return Number.isFinite(code) && code > 0 && code < 0x10ffff ? String.fromCodePoint(code) : '';
    })
    .replace(/&([a-z]+);/gi, (match, name: string) => named[name.toLowerCase()] ?? match);
}

function collapseWhitespace(input: string): string {
  return input.replace(/\s+/g, ' ').trim();
}

export function extractReadableHtml(html: string): {
  pageTitle: string;
  description: string;
  text: string;
} {
  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const pageTitle = collapseWhitespace(decodeHtmlEntities(titleMatch?.[1] || '')).slice(0, 180);

  const metaMatch =
    html.match(/<meta[^>]+(?:property|name)=["']og:description["'][^>]+content=["']([^"']+)["']/i) ||
    html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["']og:description["']/i) ||
    html.match(/<meta[^>]+(?:property|name)=["']description["'][^>]+content=["']([^"']+)["']/i) ||
    html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["']description["'][^>]*>/i);
  const description = collapseWhitespace(decodeHtmlEntities(metaMatch?.[1] || '')).slice(0, 400);

  const bodyText = html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<svg[\s\S]*?<\/svg>/gi, ' ')
    .replace(/<template[\s\S]*?<\/template>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<\/(p|div|section|article|h[1-6]|li|br|tr)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .split('\n')
    .map((line) => collapseWhitespace(decodeHtmlEntities(line)))
    .filter((line) => line.length > 0)
    .join('\n');

  return { pageTitle, description, text: bodyText };
}

function parseYouTubeVideoId(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.toLowerCase().replace(/^www\./, '').replace(/^m\./, '');
    if (host === 'youtu.be') {
      const id = parsed.pathname.split('/').filter(Boolean)[0] || '';
      return /^[A-Za-z0-9_-]{11}$/.test(id) ? id : null;
    }
    if (host === 'youtube.com' || host === 'music.youtube.com') {
      const v = parsed.searchParams.get('v');
      if (v && /^[A-Za-z0-9_-]{11}$/.test(v)) return v;
      const parts = parsed.pathname.split('/').filter(Boolean);
      if (['shorts', 'embed', 'live', 'v'].includes(parts[0] || '') && /^[A-Za-z0-9_-]{11}$/.test(parts[1] || '')) {
        return parts[1];
      }
    }
  } catch {
    // Not a valid URL; fall through.
  }
  return null;
}

async function fetchSafeText(
  rawUrl: string,
  fetchImpl: FetchLike
): Promise<{ finalUrl: string; html: string; contentType: string }> {
  let currentUrl = rawUrl;
  for (let hop = 0; hop <= 3; hop++) {
    const check = validateSafeExternalUrl(currentUrl);
    if (!check.valid) {
      throw new Error(`URL is not allowed: ${check.reason || 'unsafe address'}`);
    }
    const res = await fetchImpl(currentUrl, {
      method: 'GET',
      redirect: 'manual',
      headers: {
        Accept: 'text/html,application/xhtml+xml,text/plain,application/json,text/markdown;q=0.9,*/*;q=0.5',
        'User-Agent': 'StoryFrameBot/1.0 (+https://storyframe-ai.onrender.com)',
      },
      signal: AbortSignal.timeout(URL_FETCH_TIMEOUT_MS),
    });

    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get('location');
      if (!location) throw new Error('The URL redirected without a target address.');
      currentUrl = new URL(location, currentUrl).toString();
      continue;
    }
    if (!res.ok) {
      throw new Error(`The URL returned HTTP ${res.status}.`);
    }

    const contentType = (res.headers.get('content-type') || '').toLowerCase();
    const allowed =
      contentType.includes('text/html') ||
      contentType.includes('application/xhtml') ||
      contentType.includes('text/plain') ||
      contentType.includes('application/json') ||
      contentType.includes('text/markdown') ||
      contentType === '';
    if (!allowed) {
      throw new Error('The URL must point to an HTML, text, Markdown, or JSON page.');
    }

    const declaredLength = Number(res.headers.get('content-length') || '0');
    if (Number.isFinite(declaredLength) && declaredLength > URL_FETCH_MAX_BYTES * 4) {
      throw new Error('The page is too large to read.');
    }
    const body = await res.text();
    return { finalUrl: currentUrl, html: body.slice(0, URL_FETCH_MAX_BYTES), contentType };
  }
  throw new Error('The URL redirected too many times.');
}

async function fetchYouTubeSource(
  videoId: string,
  fetchImpl: FetchLike
): Promise<{ pageTitle: string; text: string } | null> {
  const apiKey = (process.env.YOUTUBE_API_KEY || process.env.GOOGLE_YOUTUBE_API_KEY || '').trim();
  if (!apiKey) return null;
  try {
    const res = await fetchImpl(
      `https://www.googleapis.com/youtube/v3/videos?part=snippet&id=${encodeURIComponent(videoId)}&key=${encodeURIComponent(apiKey)}`,
      { signal: AbortSignal.timeout(URL_FETCH_TIMEOUT_MS) }
    );
    if (!res.ok) return null;
    const data = (await res.json().catch(() => ({}))) as {
      items?: Array<{
        snippet?: { title?: string; description?: string; tags?: string[] };
      }>;
    };
    const snippet = data.items?.[0]?.snippet;
    if (!snippet?.title && !snippet?.description) return null;
    const pageTitle = collapseWhitespace(snippet.title || '').slice(0, 180);
    const lines = [
      pageTitle,
      collapseWhitespace(snippet.description || ''),
      Array.isArray(snippet.tags) && snippet.tags.length > 0 ? `Topics: ${snippet.tags.slice(0, 15).join(', ')}` : '',
    ].filter(Boolean);
    return { pageTitle, text: lines.join('\n') };
  } catch {
    return null;
  }
}

async function ingestUrl(
  rawUrl: string,
  fetchImpl: FetchLike,
  notes: string[]
): Promise<{ url: string; pageTitle: string; text: string }> {
  const videoId = parseYouTubeVideoId(rawUrl);
  if (videoId) {
    const yt = await fetchYouTubeSource(videoId, fetchImpl);
    if (yt && yt.text.length > 20) {
      return { url: rawUrl, pageTitle: yt.pageTitle, text: yt.text };
    }
    notes.push('YouTube video details were not available. Reading the public page instead.');
  }

  const { finalUrl, html, contentType } = await fetchSafeText(rawUrl, fetchImpl);
  if (contentType.includes('application/json')) {
    let pretty = html;
    try {
      pretty = JSON.stringify(JSON.parse(html), null, 1);
    } catch {
      // Keep raw text.
    }
    const text = collapseWhitespace(pretty.replace(/\s+/g, ' ')).slice(0, URL_SOURCE_MAX_CHARS);
    if (text.length < 20) throw new Error('The URL did not contain enough text to build a prompt.');
    return { url: finalUrl, pageTitle: '', text };
  }

  if (contentType.includes('text/plain') || contentType.includes('text/markdown')) {
    const text = collapseWhitespace(html).slice(0, URL_SOURCE_MAX_CHARS);
    if (text.length < 20) throw new Error('The URL did not contain enough text to build a prompt.');
    return { url: finalUrl, pageTitle: '', text };
  }

  const extracted = extractReadableHtml(html);
  const combined = [extracted.pageTitle, extracted.description, extracted.text]
    .filter(Boolean)
    .join('\n')
    .trim()
    .slice(0, URL_SOURCE_MAX_CHARS);
  if (combined.length < 40) {
    throw new Error('Could not read enough text from this URL. Try a different public page or paste the text instead.');
  }
  return { url: finalUrl, pageTitle: extracted.pageTitle, text: combined };
}

function clampDuration(formatType: 'short_form' | 'long_form', value: unknown): number {
  const min = formatType === 'short_form' ? 60 : 300;
  const max = formatType === 'short_form' ? 180 : 900;
  const num = typeof value === 'number' ? value : Number(value);
  const safe = Number.isFinite(num) && num > 0 ? num : min;
  const rounded = Math.round(Math.min(max, Math.max(min, safe)) / 15) * 15;
  return Math.min(max, Math.max(min, rounded));
}

function clampBudget(value: unknown): number {
  const num = typeof value === 'number' ? value : Number(value);
  const safe = Number.isFinite(num) && num > 0 ? num : CREATE_VIDEO_FORM_DEFAULTS.budgetCapUsd;
  const clamped = Math.min(CREATE_VIDEO_BUDGET.max, Math.max(CREATE_VIDEO_BUDGET.min, safe));
  return Number(clamped.toFixed(1));
}

function inferFormatFromText(lower: string, rawUrl?: string): 'short_form' | 'long_form' {
  if (rawUrl) {
    if (/(youtube\.com\/watch|youtu\.be\/|youtube\.com\/live)/i.test(rawUrl)) return 'long_form';
    if (/(youtube\.com\/shorts|tiktok\.com|instagram\.com\/reel|facebook\.com\/reel)/i.test(rawUrl)) {
      return 'short_form';
    }
  }
  if (/\b(long[- ]form|longform|full documentary|deep dive|explained in \d+ minutes|10[- ]minute|15[- ]minute|chapter[s]?)\b/.test(lower)) {
    return 'long_form';
  }
  if (/\b(short[- ]form|shortform|reel|reels|shorts|tiktok|60[- ]second|30[- ]second|quick tip)\b/.test(lower)) {
    return 'short_form';
  }
  return CREATE_VIDEO_FORM_DEFAULTS.formatType;
}

function inferPlatformFromText(
  lower: string,
  formatType: 'short_form' | 'long_form',
  rawUrl?: string
): string {
  if (rawUrl && /tiktok\.com/i.test(rawUrl)) return 'TikTok';
  if (rawUrl && /instagram\.com/i.test(rawUrl)) return 'Instagram Reels';
  if (rawUrl && /facebook\.com/i.test(rawUrl)) return 'Facebook Reels';
  if (formatType === 'long_form') return 'YouTube';
  if (/\btiktok\b/.test(lower)) return 'TikTok';
  if (/\b(instagram|reels)\b/.test(lower)) return 'Instagram Reels';
  if (/\bfacebook\b/.test(lower)) return 'Facebook Reels';
  return 'YouTube Shorts';
}

function deriveTitle(sourceText: string, pageTitle: string, rawUrl?: string): string {
  const fromPage = collapseWhitespace(pageTitle).replace(/^[\-–—|:.\s]+|[\-–—|:.\s]+$/g, '');
  if (fromPage.length >= 4) return fromPage.slice(0, 120);

  const firstLine = sourceText
    .split('\n')
    .map((line) => collapseWhitespace(line))
    .find((line) => line.length >= 12 && !/^https?:\/\//i.test(line));
  if (firstLine) {
    const firstSentence = firstLine.split(/(?<=[.!?])\s+/)[0] || firstLine;
    const words = firstSentence.split(/\s+/).slice(0, 12).join(' ');
    const trimmed = words.replace(/[\-–—|:.,;!\s]+$/g, '');
    if (trimmed.length >= 4) return trimmed.slice(0, 120);
  }

  if (rawUrl) {
    try {
      const host = new URL(rawUrl).hostname.replace(/^www\./, '');
      return `Video prompt from ${host}`.slice(0, 120);
    } catch {
      // Ignore.
    }
  }
  return 'Untitled StoryFrame Video';
}

function buildFallbackFields(params: {
  sourceText: string;
  pageTitle: string;
  rawUrl?: string;
}): PromptGeneratorFields {
  const combined = [params.pageTitle, params.sourceText].filter(Boolean).join('\n').trim();
  const lower = combined.toLowerCase();
  const formatType = inferFormatFromText(lower, params.rawUrl);
  const targetPlatform = inferPlatformFromText(lower, formatType, params.rawUrl);
  const aspectRatio: PromptGeneratorFields['aspectRatio'] =
    formatType === 'long_form' ? '16:9' : '9:16';
  const targetDurationSec = formatType === 'long_form' ? 300 : 60;
  const visualStyle =
    formatType === 'long_form'
      ? 'Leica 35mm Editorial Documentary'
      : 'Leica 35mm Editorial Documentary';
  const title = deriveTitle(params.sourceText, params.pageTitle, params.rawUrl);
  const bodyExcerpt = collapseWhitespace(combined).slice(0, 1800);
  const visualPacing: VideoGenVisualPacing =
    formatType === 'short_form' ? 'FAST' : 'MEDIUM';
  const prompt = [
    `Create a ${formatType === 'long_form' ? 'long-form' : 'short-form'} video for ${targetPlatform} titled "${title}".`,
    '',
    'Source material:',
    bodyExcerpt,
    '',
    'Creative direction:',
    '- Open with a strong hook in the first three to five seconds.',
    '- Build clear, factual story beats that lead to a satisfying payoff.',
    '- Keep every scene visually specific, consistent, and tied to the narration.',
    `- Visual style: ${visualStyle}. Pacing: ${visualPacing}. Voice: ${CREATE_VIDEO_FORM_DEFAULTS.voiceName}.`,
  ].join('\n');

  return {
    title,
    prompt: prompt.slice(0, PROMPT_GENERATOR_MAX_PROMPT_CHARS),
    formatType,
    generationMode: formatType === 'long_form' ? 'script_to_video' : 'text_to_video',
    targetDurationSec,
    aspectRatio,
    visualStyle,
    customAiStyle: '',
    targetPlatform,
    voiceName: CREATE_VIDEO_FORM_DEFAULTS.voiceName,
    qualityTier: 'fast_preview',
    visualPacing,
    videoRoutingMode: 'smart_mix',
    budgetCapUsd: CREATE_VIDEO_FORM_DEFAULTS.budgetCapUsd,
  };
}

export function normalizeGeneratedPromptFields(
  raw: Partial<Record<keyof PromptGeneratorFields, unknown>>,
  fallback: PromptGeneratorFields
): PromptGeneratorFields {
  const title = collapseWhitespace(typeof raw.title === 'string' ? raw.title : '').slice(0, 120) || fallback.title;
  const rawPrompt = typeof raw.prompt === 'string' ? raw.prompt.trim() : '';
  const prompt = (rawPrompt || fallback.prompt).slice(0, PROMPT_GENERATOR_MAX_PROMPT_CHARS);

  const formatType =
    raw.formatType === 'short_form' || raw.formatType === 'long_form'
      ? raw.formatType
      : fallback.formatType;

  const requestedAspectRatio: PromptGeneratorFields['aspectRatio'] =
    raw.aspectRatio === '9:16' || raw.aspectRatio === '16:9' || raw.aspectRatio === '1:1'
      ? raw.aspectRatio
      : formatType === 'long_form'
      ? '16:9'
      : '9:16';
  const aspectRatio: PromptGeneratorFields['aspectRatio'] =
    formatType === 'long_form' ? '16:9' : requestedAspectRatio;

  const visualStyle = (PROMPT_GENERATOR_VISUAL_STYLES as readonly string[]).includes(String(raw.visualStyle))
    ? String(raw.visualStyle)
    : fallback.visualStyle;

  const targetPlatform =
    (PROMPT_GENERATOR_PLATFORMS as readonly string[]).includes(String(raw.targetPlatform))
      ? String(raw.targetPlatform)
      : formatType === 'long_form'
      ? 'YouTube'
      : 'YouTube Shorts';
  const normalizedPlatform =
    formatType === 'long_form' && targetPlatform !== 'YouTube'
      ? 'YouTube'
      : formatType === 'short_form' && targetPlatform === 'YouTube'
      ? 'YouTube Shorts'
      : targetPlatform;

  const voiceName = (PROMPT_GENERATOR_VOICES as readonly string[]).includes(String(raw.voiceName))
    ? String(raw.voiceName)
    : fallback.voiceName;

  const qualityTier = (PROMPT_GENERATOR_QUALITY_TIERS as readonly string[]).includes(String(raw.qualityTier))
    ? (String(raw.qualityTier) as PromptGeneratorFields['qualityTier'])
    : fallback.qualityTier;

  const generationMode = (PROMPT_GENERATOR_MODES as readonly string[]).includes(String(raw.generationMode))
    ? (String(raw.generationMode) as PromptGeneratorFields['generationMode'])
    : fallback.generationMode;

  const visualPacing = PROMPT_GENERATOR_PACING.includes(raw.visualPacing as VideoGenVisualPacing)
    ? (raw.visualPacing as VideoGenVisualPacing)
    : fallback.visualPacing;

  const videoRoutingMode = PROMPT_GENERATOR_ROUTING.includes(raw.videoRoutingMode as VideoRoutingMode)
    ? (raw.videoRoutingMode as VideoRoutingMode)
    : fallback.videoRoutingMode;

  const customAiStyle =
    typeof raw.customAiStyle === 'string' ? collapseWhitespace(raw.customAiStyle).slice(0, 300) : fallback.customAiStyle;

  return {
    title,
    prompt,
    formatType,
    generationMode,
    targetDurationSec: clampDuration(formatType, raw.targetDurationSec ?? fallback.targetDurationSec),
    aspectRatio,
    visualStyle,
    customAiStyle,
    targetPlatform: normalizedPlatform,
    voiceName,
    qualityTier,
    visualPacing,
    videoRoutingMode,
    budgetCapUsd: clampBudget(raw.budgetCapUsd ?? fallback.budgetCapUsd),
  };
}

function buildSystemPrompt(): string {
  return [
    'You are the StoryFrame Studio prompt planner.',
    'Turn the supplied idea or source material into one complete video production brief for the StoryFrame 12-stage pipeline.',
    'Return ONLY a strict JSON object. No markdown, no code fences, no comments.',
    'The JSON object must have exactly these keys:',
    '{',
    '  "title": string (max 100 chars, clear and specific, no clickbait),',
    `  "prompt": string (the full creative brief and narration direction, 700 to 2200 chars; include the hook, story beats, visual direction, and tone; ground every fact in the source material; do not invent statistics),`,
    '  "formatType": "short_form" | "long_form",',
    '  "generationMode": "text_to_video" | "script_to_video" | "image_to_video",',
    '  "targetDurationSec": number (short_form 60-180, long_form 300-900, multiple of 15),',
    '  "aspectRatio": "9:16" | "16:9" | "1:1",',
    `  "visualStyle": one of ${JSON.stringify(PROMPT_GENERATOR_VISUAL_STYLES)},`,
    '  "customAiStyle": string (optional short visual style directive; use "" if none),',
    `  "targetPlatform": one of ${JSON.stringify(PROMPT_GENERATOR_PLATFORMS)},`,
    `  "voiceName": one of ${JSON.stringify(PROMPT_GENERATOR_VOICES)},`,
    `  "qualityTier": one of ${JSON.stringify(PROMPT_GENERATOR_QUALITY_TIERS)},`,
    `  "visualPacing": one of ${JSON.stringify(PROMPT_GENERATOR_PACING)},`,
    `  "videoRoutingMode": one of ${JSON.stringify(PROMPT_GENERATOR_ROUTING)},`,
    `  "budgetCapUsd": number between ${CREATE_VIDEO_BUDGET.min} and ${CREATE_VIDEO_BUDGET.max}`,
    '}',
    'Pick format, duration, aspect ratio, and platform that fit the topic and the destination hints in the source. Long-form must use 16:9 and YouTube. Short-form with TikTok, Instagram Reels, or Facebook Reels must use 9:16. Keep budgetCapUsd modest (2.0 to 5.0) unless the source clearly needs more.',
  ].join('\n');
}

function parseJsonObjectFromText(content: string): Record<string, unknown> | null {
  const cleaned = content
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  try {
    const parsed = JSON.parse(cleaned);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // Try to find the first JSON object in the text.
  }
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start >= 0 && end > start) {
    try {
      const parsed = JSON.parse(cleaned.slice(start, end + 1));
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      // Ignore.
    }
  }
  return null;
}

async function callOllamaForPrompt(params: {
  sourceText: string;
  pageTitle: string;
  rawUrl?: string;
  fetchImpl: FetchLike;
}): Promise<{ ok: true; raw: Record<string, unknown> } | { ok: false; error: string }> {
  const cfg = getServerEnvConfig();
  if (!cfg.ollama.configured || !cfg.ollama.apiKey) {
    return { ok: false, error: 'OLLAMA_API_KEY is not configured.' };
  }
  const endpoint = `${cfg.ollama.baseUrl.replace(/\/$/, '')}/chat/completions`;
  const model = cfg.ollama.defaultModel || 'gpt-oss:120b-cloud';
  const content = [
    params.rawUrl ? `Source URL: ${params.rawUrl}` : 'Source type: user idea',
    params.pageTitle ? `Page title: ${params.pageTitle}` : '',
    'Source material:',
    params.sourceText.slice(0, 5000),
  ]
    .filter(Boolean)
    .join('\n');

  const attempt = async (includeResponseFormat: boolean) => {
    const payload: Record<string, unknown> = {
      model,
      temperature: 0.5,
      max_tokens: 1600,
      messages: [
        { role: 'system', content: buildSystemPrompt() },
        { role: 'user', content },
      ],
    };
    if (includeResponseFormat) payload.response_format = { type: 'json_object' };
    return params.fetchImpl(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${cfg.ollama.apiKey}`,
      },
      signal: AbortSignal.timeout(40_000),
      body: JSON.stringify(payload),
    });
  };

  try {
    let res = await attempt(true);
    if (!res.ok && (res.status === 400 || res.status === 422)) {
      res = await attempt(false);
    }
    if (!res.ok) {
      return { ok: false, error: `Ollama Cloud returned HTTP ${res.status}.` };
    }
    const data = (await res.json().catch(() => ({}))) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const rawContent = data.choices?.[0]?.message?.content || '';
    const parsed = parseJsonObjectFromText(rawContent);
    if (!parsed) return { ok: false, error: 'Ollama Cloud did not return valid JSON.' };
    return { ok: true, raw: parsed };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Ollama Cloud request failed.',
    };
  }
}

export function isLikelyUrlInput(input: string): boolean {
  return /^(https?:\/\/|www\.)\S+$/i.test(input.trim());
}

export async function generatePromptFromInput(
  rawInput: string,
  options?: { fetchImpl?: FetchLike }
): Promise<PromptGeneratorResult> {
  const fetchImpl = options?.fetchImpl || fetch;
  const input = String(rawInput || '').trim();
  if (!input) {
    throw new Error('Enter an idea or paste a URL first.');
  }
  if (input.length > PROMPT_GENERATOR_MAX_INPUT_CHARS) {
    throw new Error(`Input is too long. Keep it under ${PROMPT_GENERATOR_MAX_INPUT_CHARS} characters.`);
  }

  const notes: string[] = [];
  let source: PromptGeneratorSource;
  let sourceText: string;
  let pageTitle = '';
  let rawUrl: string | undefined;

  if (isLikelyUrlInput(input)) {
    rawUrl = /^www\./i.test(input) ? `https://${input}` : input;
    let parsed: URL;
    try {
      parsed = new URL(rawUrl);
    } catch {
      throw new Error('That URL is not valid. Use a full address like https://example.com/article.');
    }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      throw new Error('Only http and https URLs are supported.');
    }
    const ingested = await ingestUrl(rawUrl, fetchImpl, notes);
    rawUrl = ingested.url;
    pageTitle = ingested.pageTitle;
    sourceText = ingested.text;
    source = {
      kind: 'url',
      url: rawUrl,
      pageTitle: pageTitle || undefined,
      extractedChars: sourceText.length,
    };
  } else {
    sourceText = input;
    source = { kind: 'text', extractedChars: sourceText.length };
  }

  if (sourceText.trim().length < 3) {
    throw new Error('The source text is too short to build a prompt.');
  }

  const fallback = buildFallbackFields({ sourceText, pageTitle, rawUrl });

  const ai = await callOllamaForPrompt({
    sourceText,
    pageTitle,
    rawUrl,
    fetchImpl,
  });

  if (ai.ok) {
    return {
      fields: normalizeGeneratedPromptFields(ai.raw as Partial<Record<keyof PromptGeneratorFields, unknown>>, fallback),
      providerUsed: 'ollama_cloud',
      source,
      notes,
    };
  }

  notes.push(
    `Used the built-in deterministic prompt builder instead of Ollama Cloud (${ai.error})`
  );
  return {
    fields: fallback,
    providerUsed: 'deterministic',
    source,
    notes,
  };
}
