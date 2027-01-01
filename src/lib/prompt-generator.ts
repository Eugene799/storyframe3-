import { getServerEnvConfig } from './env-config.ts';
import { fetchSafeExternalUrl, readResponseBodyWithLimit, readJsonResponseWithLimit, validateSafeExternalUrl } from './crypto-and-storage.ts';
import { CREATE_VIDEO_BUDGET, CREATE_VIDEO_FORM_DEFAULTS } from './create-video-form.ts';
import type { VideoGenVisualPacing, VideoRoutingMode } from './smart-video-router.ts';

export const PROMPT_GENERATOR_MAX_INPUT_CHARS = 4000;
export const PROMPT_GENERATOR_MAX_PROMPT_CHARS = 6000;
const URL_SOURCE_MAX_CHARS = 6000;
const URL_FETCH_MAX_BYTES = 2_500 * 1024;
const URL_FETCH_TIMEOUT_MS = 12_000;
const BROWSER_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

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

export type PromptGeneratorPageKind = 'article' | 'video' | 'app' | 'other';

export interface PromptGeneratorSource {
  kind: 'text' | 'url';
  url?: string;
  pageTitle?: string;
  pageKind?: PromptGeneratorPageKind;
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

function htmlToLines(fragment: string): string {
  return fragment
    .replace(/<(script|style|noscript|svg|template)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<\/(p|div|section|article|h[1-6]|li|br|tr|blockquote)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .split('\n')
    .map((line) => collapseWhitespace(decodeHtmlEntities(line)))
    .filter((line) => line.length > 0)
    .join('\n');
}

function extractJsonLdBodies(html: string): string[] {
  const out: string[] = [];
  const regex = /<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(html)) !== null) {
    const raw = match[1].trim();
    if (!raw) continue;
    try {
      const parsed = JSON.parse(raw) as unknown;
      const nodes: unknown[] = Array.isArray(parsed)
        ? parsed
        : parsed && typeof parsed === 'object' && Array.isArray((parsed as Record<string, unknown>)['@graph'])
        ? ((parsed as Record<string, unknown>)['@graph'] as unknown[])
        : [parsed];
      for (const node of nodes) {
        if (!node || typeof node !== 'object') continue;
        const obj = node as Record<string, unknown>;
        for (const key of ['articleBody', 'description', 'text']) {
          const value = obj[key];
          if (typeof value === 'string' && value.trim().length > 60) {
            out.push(collapseWhitespace(value));
          }
        }
      }
    } catch {
      // Skip malformed JSON-LD blocks.
    }
  }
  return out;
}

export function extractReadableHtml(html: string): {
  pageTitle: string;
  description: string;
  text: string;
  headings: string[];
  ogType: string;
} {
  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const ogTitleMatch = html.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i);
  const pageTitle = collapseWhitespace(
    decodeHtmlEntities(ogTitleMatch?.[1] || titleMatch?.[1] || '')
  ).slice(0, 180);

  const metaMatch =
    html.match(/<meta[^>]+(?:property|name)=["']og:description["'][^>]+content=["']([^"']+)["']/i) ||
    html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["']og:description["']/i) ||
    html.match(/<meta[^>]+(?:property|name)=["']description["'][^>]+content=["']([^"']+)["']/i) ||
    html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["']description["'][^>]*>/i);
  const description = collapseWhitespace(decodeHtmlEntities(metaMatch?.[1] || '')).slice(0, 400);

  const ogTypeMatch = html.match(/<meta[^>]+property=["']og:type["'][^>]+content=["']([^"']+)["']/i);
  const ogType = (ogTypeMatch?.[1] || '').trim().toLowerCase();

  const headings: string[] = [];
  const headingRegex = /<h[1-3][^>]*>([\s\S]*?)<\/h[1-3]>/gi;
  let headingMatch: RegExpExecArray | null;
  while ((headingMatch = headingRegex.exec(html)) !== null && headings.length < 10) {
    const clean = collapseWhitespace(
      decodeHtmlEntities(headingMatch[1].replace(/<[^>]+>/g, ' '))
    );
    if (clean.length >= 3 && clean.length <= 140 && !headings.some((h) => h.toLowerCase() === clean.toLowerCase())) {
      headings.push(clean);
    }
  }

  const cleanedFull = html.replace(/<(nav|header|footer|aside)\b[\s\S]*?<\/\1>/gi, ' ');
  let bodyText = htmlToLines(cleanedFull);
  const articleFragment =
    html.match(/<article\b[\s\S]*?<\/article>/i)?.[0] ||
    html.match(/<main\b[\s\S]*?<\/main>/i)?.[0] ||
    '';
  if (articleFragment) {
    const articleText = htmlToLines(articleFragment);
    if (articleText.length >= 200) bodyText = articleText;
  }

  const jsonLdText = extractJsonLdBodies(html).join('\n\n');
  if (jsonLdText.length > bodyText.length) bodyText = jsonLdText;

  return { pageTitle, description, text: bodyText, headings, ogType };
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
  fetchImpl: FetchLike = fetchSafeExternalUrl as FetchLike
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
        'Accept-Language': 'en-US,en;q=0.9',
        'User-Agent': BROWSER_USER_AGENT,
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
      const blocked = res.status === 401 || res.status === 403 || res.status === 429;
      throw new Error(
        blocked
          ? `The URL returned HTTP ${res.status}. The site may block automatic readers. Try another public URL or paste the text instead.`
          : `The URL returned HTTP ${res.status}.`
      );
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

    const bodyBytes = await readResponseBodyWithLimit(res, URL_FETCH_MAX_BYTES);
    if (!bodyBytes) {
      throw new Error('The page is empty or exceeds the maximum size allowed for URL extraction.');
    }
    return { finalUrl: currentUrl, html: bodyBytes.toString('utf8'), contentType };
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
    const data = (await readJsonResponseWithLimit<any>(res, 1024 * 1024) ?? {}) as {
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

function urlHost(rawUrl: string): string {
  try {
    return new URL(rawUrl).hostname.toLowerCase().replace(/^www\./, '').replace(/^m\./, '');
  } catch {
    return '';
  }
}

const VIDEO_HOST_FRAGMENTS = [
  'youtube.com',
  'youtu.be',
  'vimeo.com',
  'dailymotion.com',
  'dai.ly',
  'tiktok.com',
  'twitch.tv',
  'rumble.com',
  'facebook.com',
  'fb.watch',
  'instagram.com',
  'x.com',
  'twitter.com',
  'soundcloud.com',
];

function isVideoHost(host: string): boolean {
  return VIDEO_HOST_FRAGMENTS.some((fragment) => host === fragment || host.endsWith(`.${fragment}`));
}

async function fetchJsonWithTimeout(
  url: string,
  fetchImpl: FetchLike,
  timeoutMs = URL_FETCH_TIMEOUT_MS
): Promise<{ ok: boolean; data: Record<string, unknown> | null }> {
  try {
    const res = await fetchImpl(url, {
      headers: {
        Accept: 'application/json',
        'User-Agent': 'StoryFrameBot/1.0 (+https://storyframe-ai.onrender.com)',
      },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return { ok: false, data: null };
    const data = (await readJsonResponseWithLimit<any>(res, 1024 * 1024)) as unknown;
    return {
      ok: true,
      data: data && typeof data === 'object' && !Array.isArray(data) ? (data as Record<string, unknown>) : null,
    };
  } catch {
    return { ok: false, data: null };
  }
}

async function fetchOEmbedSource(
  oembedUrl: string,
  fetchImpl: FetchLike
): Promise<{ pageTitle: string; text: string } | null> {
  const r = await fetchJsonWithTimeout(oembedUrl, fetchImpl);
  if (!r.ok || !r.data) return null;
  const d = r.data;
  const title = collapseWhitespace(typeof d.title === 'string' ? d.title : '');
  const desc = collapseWhitespace(typeof d.description === 'string' ? d.description : '');
  const author = collapseWhitespace(typeof d.author_name === 'string' ? d.author_name : '');
  const provider = collapseWhitespace(typeof d.provider_name === 'string' ? d.provider_name : '');
  if (!title && !desc) return null;
  const lines = [
    title,
    author ? `Creator: ${author}` : '',
    provider ? `Platform: ${provider}` : '',
    desc,
  ].filter(Boolean);
  return { pageTitle: title.slice(0, 180), text: lines.join('\n').slice(0, URL_SOURCE_MAX_CHARS) };
}

function parseAppleAppId(rawUrl: string): { id: string; country: string } | null {
  const host = urlHost(rawUrl);
  if (host !== 'apps.apple.com' && host !== 'itunes.apple.com') return null;
  const match = rawUrl.match(/\/id(\d+)/);
  if (!match) return null;
  let country = 'us';
  try {
    const parts = new URL(rawUrl).pathname.split('/').filter(Boolean);
    if (parts[0] && /^[a-z]{2}$/i.test(parts[0])) country = parts[0].toLowerCase();
  } catch {
    // Keep default country.
  }
  return { id: match[1], country };
}

async function fetchAppleAppSource(
  appId: string,
  country: string,
  fetchImpl: FetchLike
): Promise<{ pageTitle: string; text: string } | null> {
  const r = await fetchJsonWithTimeout(
    `https://itunes.apple.com/lookup?id=${encodeURIComponent(appId)}&country=${encodeURIComponent(country)}`,
    fetchImpl
  );
  if (!r.ok || !r.data) return null;
  const results = Array.isArray(r.data.results) ? (r.data.results as unknown[]) : [];
  const first = results[0];
  if (!first || typeof first !== 'object') return null;
  const app = first as Record<string, unknown>;
  const name = collapseWhitespace(String(app.trackName || ''));
  if (!name) return null;
  const desc = collapseWhitespace(String(app.description || ''));
  const genres = Array.isArray(app.genres)
    ? app.genres.filter((g): g is string => typeof g === 'string').slice(0, 5).join(', ')
    : '';
  const lines = [
    name,
    app.sellerName ? `Developer: ${String(app.sellerName)}` : '',
    genres ? `Categories: ${genres}` : '',
    app.formattedPrice ? `Price: ${String(app.formattedPrice)}` : '',
    typeof app.averageUserRating === 'number'
      ? `Rating: ${app.averageUserRating.toFixed(1)} / 5`
      : '',
    desc,
  ].filter(Boolean);
  return { pageTitle: name.slice(0, 180), text: lines.join('\n').slice(0, URL_SOURCE_MAX_CHARS) };
}

function parseGooglePlayPackage(rawUrl: string): string | null {
  if (urlHost(rawUrl) !== 'play.google.com') return null;
  try {
    const u = new URL(rawUrl);
    if (!u.pathname.startsWith('/store/apps')) return null;
    return u.searchParams.get('id');
  } catch {
    return null;
  }
}

async function fetchGooglePlaySource(
  rawUrl: string,
  fetchImpl: FetchLike
): Promise<{ url: string; pageTitle: string; text: string } | null> {
  const { finalUrl, html } = await fetchSafeText(rawUrl, fetchImpl);
  const extracted = extractReadableHtml(html);
  const titleClean = extracted.pageTitle.replace(/\s*[-–]\s*Apps on Google Play.*$/i, '').trim();
  const descBlock =
    html.match(/<div[^>]+data-g-id=["']description["'][^>]*>([\s\S]*?)<\/div>/i)?.[1] || '';
  const descText = collapseWhitespace(decodeHtmlEntities(descBlock.replace(/<[^>]+>/g, ' ')));
  const lines = [
    titleClean || extracted.pageTitle,
    extracted.description,
    descText.length > 60 ? descText : '',
    descText.length <= 60 ? extracted.text : '',
  ].filter(Boolean);
  const text = lines.join('\n').trim().slice(0, URL_SOURCE_MAX_CHARS);
  if (text.length < 40) return null;
  return { url: finalUrl, pageTitle: (titleClean || extracted.pageTitle).slice(0, 180), text };
}

function parseGitHubRepo(rawUrl: string): { owner: string; repo: string } | null {
  if (urlHost(rawUrl) !== 'github.com') return null;
  try {
    const parts = new URL(rawUrl).pathname.split('/').filter(Boolean);
    if (parts.length < 2) return null;
    const reserved = new Set([
      'topics', 'explore', 'features', 'marketplace', 'sponsors', 'settings', 'notifications',
      'pulls', 'issues', 'login', 'join', 'about', 'pricing', 'search', 'orgs', 'enterprise',
      'collections', 'events', 'trending', 'new', 'codespaces', 'copilot',
    ]);
    if (reserved.has(parts[0].toLowerCase())) return null;
    const repo = parts[1].replace(/\.git$/i, '');
    if (!/^[A-Za-z0-9_.-]+$/.test(parts[0]) || !/^[A-Za-z0-9_.-]+$/.test(repo)) return null;
    return { owner: parts[0], repo };
  } catch {
    return null;
  }
}

async function fetchGitHubSource(
  repo: { owner: string; repo: string },
  fetchImpl: FetchLike
): Promise<{ pageTitle: string; text: string } | null> {
  const owner = encodeURIComponent(repo.owner);
  const name = encodeURIComponent(repo.repo);
  const r = await fetchJsonWithTimeout(`https://api.github.com/repos/${owner}/${name}`, fetchImpl);
  if (!r.ok || !r.data) return null;
  const d = r.data;
  const fullName = String(d.full_name || `${repo.owner}/${repo.repo}`);
  const desc = typeof d.description === 'string' ? d.description : '';
  const language = typeof d.language === 'string' ? d.language : '';
  const topics = Array.isArray(d.topics)
    ? d.topics.filter((t): t is string => typeof t === 'string').slice(0, 10).join(', ')
    : '';
  const lines = [
    fullName,
    desc,
    language ? `Language: ${language}` : '',
    topics ? `Topics: ${topics}` : '',
    typeof d.stargazers_count === 'number' ? `Stars: ${d.stargazers_count}` : '',
  ].filter(Boolean);

  try {
    const readmeRes = await fetchImpl(
      `https://raw.githubusercontent.com/${owner}/${name}/HEAD/README.md`,
      {
        headers: { 'User-Agent': 'StoryFrameBot/1.0' },
        signal: AbortSignal.timeout(URL_FETCH_TIMEOUT_MS),
      }
    );
    if (readmeRes.ok) {
      const readmeBytes = await readResponseBodyWithLimit(readmeRes, 64 * 1024);
      const readme = readmeBytes ? collapseWhitespace(readmeBytes.toString('utf8').slice(0, 8000)).slice(0, 2500) : '';
      if (readme) lines.push('README excerpt:', readme);
    }
  } catch {
    // README is optional.
  }

  const text = lines.join('\n').trim().slice(0, URL_SOURCE_MAX_CHARS);
  if (text.length < 25) return null;
  return { pageTitle: fullName.slice(0, 180), text };
}

interface IngestedUrl {
  url: string;
  pageTitle: string;
  text: string;
  pageKind: PromptGeneratorPageKind;
}

async function fetchYouTubePageSource(
  rawUrl: string,
  fetchImpl: FetchLike
): Promise<{ url: string; pageTitle: string; text: string } | null> {
  try {
    const { finalUrl, html } = await fetchSafeText(rawUrl, fetchImpl);
    const extracted = extractReadableHtml(html);
    const descMatch = html.match(/"shortDescription":"((?:[^"\\]|\\.)*)"/);
    let description = '';
    if (descMatch) {
      try {
        description = String(JSON.parse(`"${descMatch[1]}"`));
      } catch {
        description = descMatch[1].replace(/\\n/g, ' ').replace(/\\"/g, '"');
      }
    }
    const rawTitleMatch = html.match(/"title":"((?:[^"\\]|\\.)*)"/);
    let rawTitle = '';
    if (rawTitleMatch) {
      try {
        rawTitle = String(JSON.parse(`"${rawTitleMatch[1]}"`));
      } catch {
        rawTitle = rawTitleMatch[1];
      }
    }
    const title = collapseWhitespace(extracted.pageTitle || rawTitle).slice(0, 180);
    const keywordsMatch = html.match(/"keywords":\[([^\]]*)\]/);
    const keywords = keywordsMatch
      ? keywordsMatch[1].replace(/"/g, '').replace(/\s+/g, ' ').trim().slice(0, 300)
      : '';
    const text = [
      title,
      collapseWhitespace(description),
      keywords ? `Keywords: ${keywords}` : '',
    ]
      .filter(Boolean)
      .join('\n')
      .trim()
      .slice(0, URL_SOURCE_MAX_CHARS);
    if (text.length < 20) return null;
    return { url: finalUrl, pageTitle: title, text };
  } catch {
    return null;
  }
}

async function ingestUrl(
  rawUrl: string,
  fetchImpl: FetchLike,
  notes: string[]
): Promise<IngestedUrl> {
  const host = urlHost(rawUrl);

  // Video platforms
  const videoId = parseYouTubeVideoId(rawUrl);
  if (videoId) {
    const yt = await fetchYouTubeSource(videoId, fetchImpl);
    if (yt && yt.text.length > 20) {
      return { url: rawUrl, pageTitle: yt.pageTitle, text: yt.text, pageKind: 'video' };
    }
    const ytPage = await fetchYouTubePageSource(rawUrl, fetchImpl);
    if (ytPage) {
      return { url: ytPage.url, pageTitle: ytPage.pageTitle, text: ytPage.text, pageKind: 'video' };
    }
    notes.push('YouTube video details were not available. Reading the public page instead.');
  }

  if (host === 'vimeo.com' || host.endsWith('.vimeo.com')) {
    const v = await fetchOEmbedSource(
      `https://vimeo.com/api/oembed.json?url=${encodeURIComponent(rawUrl)}`,
      fetchImpl
    );
    if (v && v.text.length > 60) {
      return { url: rawUrl, pageTitle: v.pageTitle, text: v.text, pageKind: 'video' };
    }
    notes.push('Vimeo page details were limited. Reading the public page instead.');
  }

  if (host === 'dailymotion.com' || host === 'dai.ly') {
    const v = await fetchOEmbedSource(
      `https://www.dailymotion.com/services/oembed?url=${encodeURIComponent(rawUrl)}&format=json`,
      fetchImpl
    );
    if (v && v.text.length > 40) {
      return { url: rawUrl, pageTitle: v.pageTitle, text: v.text, pageKind: 'video' };
    }
    notes.push('Dailymotion page details were limited. Reading the public page instead.');
  }

  if (host === 'tiktok.com' || host.endsWith('.tiktok.com')) {
    const v = await fetchOEmbedSource(
      `https://www.tiktok.com/oembed?url=${encodeURIComponent(rawUrl)}`,
      fetchImpl
    );
    if (v && v.text.length > 20) {
      return { url: rawUrl, pageTitle: v.pageTitle, text: v.text, pageKind: 'video' };
    }
    notes.push('TikTok caption details were not available. Reading the public page instead.');
  }

  // App store pages
  const apple = parseAppleAppId(rawUrl);
  if (apple) {
    const app = await fetchAppleAppSource(apple.id, apple.country, fetchImpl);
    if (app) {
      return { url: rawUrl, pageTitle: app.pageTitle, text: app.text, pageKind: 'app' };
    }
    notes.push('Apple App Store lookup did not return details. Reading the public page instead.');
  }

  const playPackage = parseGooglePlayPackage(rawUrl);
  if (playPackage) {
    try {
      const play = await fetchGooglePlaySource(rawUrl, fetchImpl);
      if (play) {
        return { url: play.url, pageTitle: play.pageTitle, text: play.text, pageKind: 'app' };
      }
    } catch (err) {
      notes.push(
        `Google Play page could not be read directly (${err instanceof Error ? err.message : 'unknown error'}).`
      );
    }
  }

  // GitHub repositories
  const ghRepo = parseGitHubRepo(rawUrl);
  if (ghRepo) {
    const repo = await fetchGitHubSource(ghRepo, fetchImpl);
    if (repo) {
      return { url: rawUrl, pageTitle: repo.pageTitle, text: repo.text, pageKind: 'other' };
    }
  }

  // Generic public page reader (blogs, articles, docs, landing pages, other URLs)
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
    return { url: finalUrl, pageTitle: '', text, pageKind: 'other' };
  }

  if (contentType.includes('text/plain') || contentType.includes('text/markdown')) {
    const text = collapseWhitespace(html).slice(0, URL_SOURCE_MAX_CHARS);
    if (text.length < 20) throw new Error('The URL did not contain enough text to build a prompt.');
    return { url: finalUrl, pageTitle: '', text, pageKind: 'article' };
  }

  const extracted = extractReadableHtml(html);
  const headingList = extracted.headings
    .filter((h) => h.toLowerCase() !== extracted.pageTitle.toLowerCase())
    .slice(0, 8);
  const combined = [
    extracted.pageTitle,
    extracted.description,
    headingList.length > 0 ? `Key headings: ${headingList.join(' | ')}` : '',
    extracted.text,
  ]
    .filter(Boolean)
    .join('\n')
    .trim()
    .slice(0, URL_SOURCE_MAX_CHARS);
  if (combined.length < 40) {
    throw new Error('Could not read enough text from this URL. Try a different public page or paste the text instead.');
  }
  const finalHost = urlHost(finalUrl);
  const loginWallHosts = ['x.com', 'twitter.com', 'instagram.com', 'facebook.com', 'fb.watch'];
  const isLoginWallHost = loginWallHosts.some((h) => finalHost === h || finalHost.endsWith(`.${h}`));
  if (
    isLoginWallHost &&
    (combined.length < 800 || /^(x|twitter|instagram|facebook)$/i.test(extracted.pageTitle.trim()))
  ) {
    throw new Error(
      'This site needs login to read posts or reels. Paste the caption or text instead, or use a public article URL.'
    );
  }
  if (isVideoHost(finalHost) && combined.length < 120) {
    throw new Error(
      'Could not read enough details from this video page. The site may need login. Paste the video title and description, or use a public article URL.'
    );
  }
  const looksLikeArticle =
    extracted.ogType === 'article' ||
    /(medium\.com|substack\.com|dev\.to|wordpress\.com|blogspot\.com|ghost\.io|hashnode\.dev|notion\.site)/i.test(finalHost) ||
    /\/(blog|article|articles|post|posts|news|story|stories)\b/i.test(finalUrl);
  const pageKind: PromptGeneratorPageKind = isVideoHost(finalHost)
    ? 'video'
    : looksLikeArticle
    ? 'article'
    : 'other';
  return { url: finalUrl, pageTitle: extracted.pageTitle, text: combined, pageKind };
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
    const data = (await readJsonResponseWithLimit<any>(res, 1024 * 1024) ?? {}) as {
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
      pageKind: ingested.pageKind,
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
