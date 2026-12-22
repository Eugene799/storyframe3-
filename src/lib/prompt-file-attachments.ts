import type { VideoGenVisualPacing, VideoRoutingMode } from './smart-video-router.ts';

export type PromptFileFormat =
  | 'json'
  | 'markdown'
  | 'text'
  | 'csv'
  | 'srt'
  | 'yaml'
  | 'xml';

export const SUPPORTED_PROMPT_FILE_EXTENSIONS = [
  '.json',
  '.txt',
  '.md',
  '.markdown',
  '.csv',
  '.srt',
  '.vtt',
  '.yaml',
  '.yml',
  '.xml',
] as const;

export const PROMPT_FILE_ACCEPT_ATTR = SUPPORTED_PROMPT_FILE_EXTENSIONS.join(',');

export const MAX_PROMPT_ATTACHMENT_BYTES = 256 * 1024; // 256 KB per file
export const MAX_PROMPT_ATTACHMENTS = 5;
export const MAX_SINGLE_ATTACHMENT_CHARS = 3500;
export const MAX_COMPOSED_PROMPT_CHARS = 10000;

export interface ExtractedJsonProjectOverrides {
  title?: string;
  prompt?: string;
  formatType?: 'short_form' | 'long_form';
  targetDurationSec?: number;
  aspectRatio?: '9:16' | '16:9' | '1:1';
  visualStyle?: string;
  customAiStyle?: string;
  targetPlatform?: string;
  voiceName?: string;
  visualPacing?: VideoGenVisualPacing;
  videoRoutingMode?: VideoRoutingMode;
  budgetCapUsd?: number;
}

export interface PromptFileAttachment {
  id: string;
  name: string;
  format: PromptFileFormat;
  sizeBytes: number;
  wordCount: number;
  summary: string;
  extractedText: string;
  previewText: string;
  truncated: boolean;
  sceneCount?: number;
  hasStoryBible?: boolean;
  overrides?: ExtractedJsonProjectOverrides;
}

export interface ParsePromptFileInput {
  name: string;
  content: string;
  sizeBytes?: number;
  mimeType?: string;
}

export interface ParsePromptFileResult {
  ok: true;
  attachment: PromptFileAttachment;
}

export interface ParsePromptFileError {
  ok: false;
  error: string;
}

const VALID_VOICES = ['Kore', 'Charon', 'Puck', 'Fenrir', 'Zephyr'] as const;

const VALID_ROUTING_MODES: readonly VideoRoutingMode[] = [
  'smart_mix',
  'videogen_first',
  'everypixel_first',
  'leonardo_first',
  'cloudflare_flux_first',
  'pexels_first',
  'json2video_first',
  'stock_and_ai_stretch',
];

export function formatAttachmentBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb < 10 ? kb.toFixed(1) : Math.round(kb)} KB`;
  return `${(kb / 1024).toFixed(1)} MB`;
}

export function countAttachmentWords(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  return trimmed.split(/\s+/).filter(Boolean).length;
}

export function detectPromptFileFormat(
  fileName: string,
  mimeType?: string
): PromptFileFormat | null {
  const lower = fileName.trim().toLowerCase();
  if (lower.endsWith('.json')) return 'json';
  if (lower.endsWith('.md') || lower.endsWith('.markdown')) return 'markdown';
  if (lower.endsWith('.txt')) return 'text';
  if (lower.endsWith('.csv')) return 'csv';
  if (lower.endsWith('.srt') || lower.endsWith('.vtt')) return 'srt';
  if (lower.endsWith('.yaml') || lower.endsWith('.yml')) return 'yaml';
  if (lower.endsWith('.xml')) return 'xml';

  const mime = (mimeType || '').toLowerCase();
  if (mime === 'application/json' || mime.endsWith('+json')) return 'json';
  if (mime === 'text/markdown') return 'markdown';
  if (mime === 'text/csv') return 'csv';
  if (mime === 'text/vtt' || mime === 'application/x-subrip') return 'srt';
  if (mime === 'application/x-yaml' || mime === 'text/yaml') return 'yaml';
  if (mime === 'application/xml' || mime === 'text/xml') return 'xml';
  if (mime === 'text/plain') return 'text';

  return null;
}

function sanitizeTextContent(raw: string): string {
  // Remove UTF-8 BOM, null bytes, and non-printable control chars (keeping tabs & newlines)
  return raw
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .trim();
}

function truncateText(text: string, maxChars: number): { text: string; truncated: boolean } {
  if (text.length <= maxChars) {
    return { text, truncated: false };
  }
  const sliced = text.slice(0, maxChars).trimEnd();
  return {
    text: `${sliced}\n... [truncated for prompt length]`,
    truncated: true,
  };
}

function pickFirstString(
  obj: Record<string, unknown>,
  keys: string[]
): string | undefined {
  for (const key of keys) {
    const val = obj[key];
    if (typeof val === 'string' && val.trim().length > 0) {
      return val.trim();
    }
  }
  return undefined;
}

function pickFirstNumber(
  obj: Record<string, unknown>,
  keys: string[]
): number | undefined {
  for (const key of keys) {
    const val = obj[key];
    if (typeof val === 'number' && Number.isFinite(val)) {
      return val;
    }
    if (typeof val === 'string' && val.trim().length > 0) {
      const parsed = Number(val.trim());
      if (Number.isFinite(parsed)) return parsed;
    }
  }
  return undefined;
}

function normalizeAspectRatio(raw?: string): '9:16' | '16:9' | '1:1' | undefined {
  if (!raw) return undefined;
  const cleaned = raw.trim().toLowerCase();
  if (cleaned === '9:16' || cleaned === 'vertical' || cleaned === 'portrait') return '9:16';
  if (cleaned === '16:9' || cleaned === 'horizontal' || cleaned === 'landscape') return '16:9';
  if (cleaned === '1:1' || cleaned === 'square') return '1:1';
  return undefined;
}

function normalizeFormatType(raw?: string): 'short_form' | 'long_form' | undefined {
  if (!raw) return undefined;
  const cleaned = raw.trim().toLowerCase();
  if (
    cleaned === 'short_form' ||
    cleaned === 'short' ||
    cleaned === 'shorts' ||
    cleaned === 'reel' ||
    cleaned === 'reels' ||
    cleaned === 'tiktok'
  ) {
    return 'short_form';
  }
  if (
    cleaned === 'long_form' ||
    cleaned === 'long' ||
    cleaned === 'documentary' ||
    cleaned === 'youtube' ||
    cleaned === 'explainer'
  ) {
    return 'long_form';
  }
  return undefined;
}

function normalizeVisualPacing(raw?: string): VideoGenVisualPacing | undefined {
  if (!raw) return undefined;
  const upper = raw.trim().toUpperCase();
  if (upper === 'FAST' || upper === 'MEDIUM' || upper === 'SLOW') {
    return upper;
  }
  return undefined;
}

function normalizeVoiceName(raw?: string): string | undefined {
  if (!raw) return undefined;
  const lower = raw.trim().toLowerCase();
  return VALID_VOICES.find((v) => v.toLowerCase() === lower);
}

function normalizeRoutingMode(raw?: string): VideoRoutingMode | undefined {
  if (!raw) return undefined;
  const lower = raw.trim().toLowerCase();
  return VALID_ROUTING_MODES.find((m) => m === lower);
}

function formatRecordAsLines(record: Record<string, unknown>): string[] {
  const lines: string[] = [];
  for (const [k, v] of Object.entries(record)) {
    if (v === null || v === undefined) continue;
    if (typeof v === 'string' && v.trim()) {
      lines.push(`- ${k}: ${v.trim()}`);
    } else if (typeof v === 'number' || typeof v === 'boolean') {
      lines.push(`- ${k}: ${String(v)}`);
    } else if (Array.isArray(v) && v.length > 0) {
      const primitiveItems = v
        .filter((item) => typeof item === 'string' || typeof item === 'number')
        .map(String);
      if (primitiveItems.length === v.length) {
        lines.push(`- ${k}: ${primitiveItems.join(', ')}`);
      }
    }
  }
  return lines;
}

function parseJsonBrief(
  rawText: string
): {
  extractedText: string;
  previewText: string;
  overrides?: ExtractedJsonProjectOverrides;
  sceneCount?: number;
  hasStoryBible?: boolean;
  summaryParts: string[];
} {
  const parsed: unknown = JSON.parse(rawText);
  const prettyJson = JSON.stringify(parsed, null, 2);

  if (!parsed || typeof parsed !== 'object') {
    const scalar = String(parsed ?? '');
    return {
      extractedText: scalar,
      previewText: prettyJson,
      summaryParts: ['JSON value'],
    };
  }

  // Handle top-level array (e.g., an array of scenes or beats)
  if (Array.isArray(parsed)) {
    const lines: string[] = [];
    parsed.forEach((item, idx) => {
      if (typeof item === 'string') {
        lines.push(`${idx + 1}. ${item.trim()}`);
      } else if (item && typeof item === 'object') {
        const rec = item as Record<string, unknown>;
        const narration = pickFirstString(rec, [
          'narration',
          'voiceover',
          'script',
          'text',
          'dialogue',
        ]);
        const visual = pickFirstString(rec, [
          'visual_prompt',
          'visualPrompt',
          'visual',
          'shot',
          'prompt',
          'description',
        ]);
        const title = pickFirstString(rec, ['title', 'name', 'beat', 'label']);
        const parts = [
          title ? `[${title}]` : null,
          narration ? `Narration: ${narration}` : null,
          visual ? `Visual: ${visual}` : null,
        ].filter(Boolean);
        if (parts.length > 0) {
          lines.push(`Scene ${idx + 1}: ${parts.join(' | ')}`);
        } else {
          lines.push(`Item ${idx + 1}: ${JSON.stringify(rec)}`);
        }
      }
    });
    return {
      extractedText: lines.join('\n'),
      previewText: prettyJson,
      sceneCount: parsed.length,
      summaryParts: [`${parsed.length} items`],
    };
  }

  const obj = parsed as Record<string, unknown>;
  const overrides: ExtractedJsonProjectOverrides = {};
  const summaryParts: string[] = [];

  const title = pickFirstString(obj, [
    'title',
    'projectTitle',
    'project_title',
    'videoTitle',
    'video_title',
    'name',
  ]);
  if (title) overrides.title = title;

  const prompt = pickFirstString(obj, [
    'prompt',
    'brief',
    'creativeBrief',
    'creative_brief',
    'description',
    'script',
    'story',
    'concept',
    'topic',
  ]);
  if (prompt) overrides.prompt = prompt;

  const formatType = normalizeFormatType(
    pickFirstString(obj, ['formatType', 'format_type', 'format'])
  );
  if (formatType) overrides.formatType = formatType;

  const rawDuration = pickFirstNumber(obj, [
    'targetDurationSec',
    'target_duration_sec',
    'durationSec',
    'duration_sec',
    'duration',
    'lengthSec',
  ]);
  if (rawDuration !== undefined && rawDuration >= 15 && rawDuration <= 1800) {
    overrides.targetDurationSec = Math.round(rawDuration);
  }

  const aspectRatio = normalizeAspectRatio(
    pickFirstString(obj, ['aspectRatio', 'aspect_ratio', 'ratio'])
  );
  if (aspectRatio) overrides.aspectRatio = aspectRatio;

  const rawVisualStyle = obj.visualStyle ?? obj.visual_style ?? obj.style;
  if (typeof rawVisualStyle === 'string' && rawVisualStyle.trim()) {
    overrides.visualStyle = rawVisualStyle.trim();
  } else if (rawVisualStyle && typeof rawVisualStyle === 'object' && !Array.isArray(rawVisualStyle)) {
    const styleObj = rawVisualStyle as Record<string, unknown>;
    const aiStyle = pickFirstString(styleObj, ['aiStyle', 'ai_style', 'customAiStyle', 'prompt']);
    const label = pickFirstString(styleObj, ['label', 'name', 'style']);
    if (aiStyle) overrides.customAiStyle = aiStyle;
    if (label) overrides.visualStyle = label;
  }

  const customAiStyle = pickFirstString(obj, [
    'customAiStyle',
    'custom_ai_style',
    'aiStyle',
    'ai_style',
    'artStyle',
    'art_style',
  ]);
  if (customAiStyle) overrides.customAiStyle = customAiStyle;

  const targetPlatform = pickFirstString(obj, [
    'targetPlatform',
    'target_platform',
    'platform',
    'channel',
  ]);
  if (targetPlatform) overrides.targetPlatform = targetPlatform;

  const voiceName = normalizeVoiceName(
    pickFirstString(obj, ['voiceName', 'voice_name', 'voice', 'narrator'])
  );
  if (voiceName) overrides.voiceName = voiceName;

  const visualPacing = normalizeVisualPacing(
    pickFirstString(obj, ['visualPacing', 'visual_pacing', 'pacing'])
  );
  if (visualPacing) overrides.visualPacing = visualPacing;

  const videoRoutingMode = normalizeRoutingMode(
    pickFirstString(obj, ['videoRoutingMode', 'video_routing_mode', 'routingMode'])
  );
  if (videoRoutingMode) overrides.videoRoutingMode = videoRoutingMode;

  const budgetCapUsd = pickFirstNumber(obj, ['budgetCapUsd', 'budget_cap_usd', 'budget']);
  if (budgetCapUsd !== undefined && budgetCapUsd >= 0.5 && budgetCapUsd <= 250) {
    overrides.budgetCapUsd = Math.round(budgetCapUsd * 100) / 100;
  }

  const sections: string[] = [];
  if (title) sections.push(`Title: ${title}`);
  if (prompt) sections.push(`Brief: ${prompt}`);

  const metaBits: string[] = [];
  if (overrides.aspectRatio) metaBits.push(`Aspect Ratio: ${overrides.aspectRatio}`);
  if (overrides.targetDurationSec) metaBits.push(`Duration: ${overrides.targetDurationSec}s`);
  if (overrides.visualStyle) metaBits.push(`Style: ${overrides.visualStyle}`);
  if (overrides.customAiStyle) metaBits.push(`Art Direction: ${overrides.customAiStyle}`);
  if (overrides.targetPlatform) metaBits.push(`Platform: ${overrides.targetPlatform}`);
  if (metaBits.length > 0) sections.push(metaBits.join(' · '));

  const storyBibleRaw = obj.story_bible ?? obj.storyBible ?? obj.characters;
  let hasStoryBible = false;
  if (storyBibleRaw && typeof storyBibleRaw === 'object' && !Array.isArray(storyBibleRaw)) {
    const bibleLines = formatRecordAsLines(storyBibleRaw as Record<string, unknown>);
    if (bibleLines.length > 0) {
      hasStoryBible = true;
      sections.push(`Story Bible:\n${bibleLines.join('\n')}`);
      summaryParts.push('story bible');
    }
  }

  const scenesRaw = obj.scenes ?? obj.beats ?? obj.shots ?? obj.chapters;
  let sceneCount: number | undefined;
  if (Array.isArray(scenesRaw) && scenesRaw.length > 0) {
    sceneCount = scenesRaw.length;
    summaryParts.push(`${sceneCount} ${sceneCount === 1 ? 'scene' : 'scenes'}`);
    const sceneLines: string[] = [];
    scenesRaw.forEach((scene, idx) => {
      if (typeof scene === 'string' && scene.trim()) {
        sceneLines.push(`Scene ${idx + 1}: ${scene.trim()}`);
      } else if (scene && typeof scene === 'object') {
        const s = scene as Record<string, unknown>;
        const sTitle = pickFirstString(s, ['title', 'name', 'beat', 'chapter']);
        const narration = pickFirstString(s, [
          'narration',
          'voiceover',
          'script',
          'text',
          'dialogue',
        ]);
        const visual = pickFirstString(s, [
          'visual_prompt',
          'visualPrompt',
          'visual',
          'shot',
          'prompt',
          'description',
        ]);
        const parts = [
          sTitle ? `[${sTitle}]` : null,
          narration ? `Narration: ${narration}` : null,
          visual ? `Visual: ${visual}` : null,
        ].filter(Boolean);
        sceneLines.push(
          parts.length > 0 ? `Scene ${idx + 1}: ${parts.join(' | ')}` : `Scene ${idx + 1}: ${JSON.stringify(s)}`
        );
      }
    });
    sections.push(`Scenes:\n${sceneLines.join('\n')}`);
  }

  // If the JSON object used custom keys we didn't specifically unpack, keep compact structured text
  const extractedText = sections.length > 0 ? sections.join('\n\n') : prettyJson;

  const hasOverrides = Object.keys(overrides).length > 0;
  if (hasOverrides && summaryParts.length === 0) {
    const labels = summarizeJsonOverrides(overrides);
    if (labels.length > 0) {
      summaryParts.push(labels.slice(0, 3).join(', '));
    }
  }
  if (summaryParts.length === 0) {
    const keyCount = Object.keys(obj).length;
    summaryParts.push(`${keyCount} ${keyCount === 1 ? 'field' : 'fields'}`);
  }

  return {
    extractedText,
    previewText: prettyJson,
    overrides: hasOverrides ? overrides : undefined,
    sceneCount,
    hasStoryBible,
    summaryParts,
  };
}

function parseSrtOrVtt(rawText: string): { extractedText: string; cueCount: number } {
  const lines = rawText.split('\n');
  const textLines: string[] = [];
  let cueCount = 0;
  const timestampPattern =
    /^\d{1,2}:\d{2}:\d{2}[,.]\d{3}\s*-->\s*\d{1,2}:\d{2}:\d{2}[,.]\d{3}|^\d{1,2}:\d{2}[,.]\d{3}\s*-->\s*\d{1,2}:\d{2}[,.]\d{3}/;

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (/^WEBVTT/i.test(trimmed) || /^NOTE\b/i.test(trimmed)) continue;
    if (/^\d+$/.test(trimmed)) continue;
    if (timestampPattern.test(trimmed)) {
      cueCount += 1;
      continue;
    }
    // Strip basic caption HTML tags like <i>, <b>
    const cleanLine = trimmed.replace(/<\/?[^>]+>/g, '').trim();
    if (cleanLine) textLines.push(cleanLine);
  }

  return {
    extractedText: textLines.join(' '),
    cueCount,
  };
}

function splitCsvLine(line: string): string[] {
  const result: string[] = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      result.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  result.push(current.trim());
  return result;
}

function parseCsvContent(rawText: string): { extractedText: string; rowCount: number } {
  const rawLines = rawText
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  if (rawLines.length === 0) {
    return { extractedText: '', rowCount: 0 };
  }

  const headers = splitCsvLine(rawLines[0]);
  if (rawLines.length === 1) {
    return { extractedText: headers.join(' | '), rowCount: 1 };
  }

  const formattedRows: string[] = [];
  for (let r = 1; r < rawLines.length; r += 1) {
    const cols = splitCsvLine(rawLines[r]);
    const pairs = headers
      .map((h, idx) => {
        const val = cols[idx] ?? '';
        return val ? `${h || `Col ${idx + 1}`}: ${val}` : null;
      })
      .filter(Boolean);
    if (pairs.length > 0) {
      formattedRows.push(`Row ${r}: ${pairs.join(' | ')}`);
    }
  }

  return {
    extractedText: formattedRows.join('\n'),
    rowCount: formattedRows.length,
  };
}

export function summarizeJsonOverrides(overrides?: ExtractedJsonProjectOverrides): string[] {
  if (!overrides) return [];
  const labels: string[] = [];
  if (overrides.title) labels.push('title');
  if (overrides.aspectRatio) labels.push(overrides.aspectRatio);
  if (overrides.targetDurationSec) labels.push(`${overrides.targetDurationSec}s`);
  if (overrides.formatType) {
    labels.push(overrides.formatType === 'short_form' ? 'short-form' : 'long-form');
  }
  if (overrides.visualStyle || overrides.customAiStyle) labels.push('style');
  if (overrides.voiceName) labels.push(`voice: ${overrides.voiceName}`);
  if (overrides.targetPlatform) labels.push(overrides.targetPlatform);
  return labels;
}

export function hasApplicableFormOverrides(overrides?: ExtractedJsonProjectOverrides): boolean {
  if (!overrides) return false;
  return Boolean(
    overrides.title ||
      overrides.formatType ||
      overrides.targetDurationSec ||
      overrides.aspectRatio ||
      overrides.visualStyle ||
      overrides.customAiStyle ||
      overrides.targetPlatform ||
      overrides.voiceName ||
      overrides.visualPacing ||
      overrides.videoRoutingMode ||
      overrides.budgetCapUsd !== undefined
  );
}

export function parsePromptFileContent(
  input: ParsePromptFileInput
): ParsePromptFileResult | ParsePromptFileError {
  const name = input.name.trim() || 'attached-file.txt';
  const format = detectPromptFileFormat(name, input.mimeType);
  if (!format) {
    return {
      ok: false,
      error: `"${name}" is not a supported prompt file. Upload JSON, TXT, MD, CSV, SRT, VTT, YAML, or XML.`,
    };
  }

  const sizeBytes =
    typeof input.sizeBytes === 'number'
      ? input.sizeBytes
      : new TextEncoder().encode(input.content).length;

  if (sizeBytes > MAX_PROMPT_ATTACHMENT_BYTES) {
    return {
      ok: false,
      error: `"${name}" (${formatAttachmentBytes(sizeBytes)}) exceeds the ${formatAttachmentBytes(
        MAX_PROMPT_ATTACHMENT_BYTES
      )} file limit.`,
    };
  }

  const sanitized = sanitizeTextContent(input.content);
  if (!sanitized) {
    return {
      ok: false,
      error: `"${name}" is empty and cannot be attached.`,
    };
  }

  let extractedText = sanitized;
  let previewText = sanitized;
  let overrides: ExtractedJsonProjectOverrides | undefined;
  let sceneCount: number | undefined;
  let hasStoryBible: boolean | undefined;
  let summary = '';

  if (format === 'json') {
    try {
      const parsed = parseJsonBrief(sanitized);
      extractedText = parsed.extractedText;
      previewText = parsed.previewText;
      overrides = parsed.overrides;
      sceneCount = parsed.sceneCount;
      hasStoryBible = parsed.hasStoryBible;
      summary = parsed.summaryParts.join(' · ');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Invalid JSON syntax';
      return {
        ok: false,
        error: `Could not parse "${name}" as JSON: ${msg}`,
      };
    }
  } else if (format === 'srt') {
    const parsed = parseSrtOrVtt(sanitized);
    extractedText = parsed.extractedText || sanitized;
    summary = parsed.cueCount > 0 ? `${parsed.cueCount} caption cues` : 'caption transcript';
  } else if (format === 'csv') {
    const parsed = parseCsvContent(sanitized);
    extractedText = parsed.extractedText || sanitized;
    summary = `${parsed.rowCount} ${parsed.rowCount === 1 ? 'row' : 'rows'}`;
  } else {
    const lineCount = sanitized.split('\n').length;
    summary = `${lineCount} ${lineCount === 1 ? 'line' : 'lines'}`;
  }

  const bounded = truncateText(extractedText, MAX_SINGLE_ATTACHMENT_CHARS);
  const wordCount = countAttachmentWords(bounded.text);

  return {
    ok: true,
    attachment: {
      id: `${name}-${sizeBytes}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      name,
      format,
      sizeBytes,
      wordCount,
      summary,
      extractedText: bounded.text,
      previewText: truncateText(previewText, 4000).text,
      truncated: bounded.truncated,
      sceneCount,
      hasStoryBible,
      overrides,
    },
  };
}

export function composePromptWithAttachments(
  userPrompt: string,
  attachments: PromptFileAttachment[]
): string {
  const cleanUserPrompt = userPrompt.trim();
  if (!attachments || attachments.length === 0) {
    return cleanUserPrompt;
  }

  const fileBlocks = attachments.map((file) => {
    const formatTag = file.format.toUpperCase();
    return `[Attached ${formatTag} File: ${file.name}]\n${file.extractedText}`;
  });

  const combined = cleanUserPrompt
    ? `${cleanUserPrompt}\n\n---\nAttached Reference Files:\n\n${fileBlocks.join('\n\n')}`
    : fileBlocks.join('\n\n');

  if (combined.length <= MAX_COMPOSED_PROMPT_CHARS) {
    return combined;
  }
  return `${combined.slice(0, MAX_COMPOSED_PROMPT_CHARS).trimEnd()}\n... [attached context trimmed to fit prompt limit]`;
}

export function getFirstAttachmentTitle(attachments: PromptFileAttachment[]): string | undefined {
  for (const file of attachments) {
    if (file.overrides?.title) return file.overrides.title;
  }
  return undefined;
}
