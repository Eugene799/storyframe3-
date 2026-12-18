export interface GlobalStyleBible {
  time_of_day: string;
  palette: string;
  setting_world: string;
  camera_style: string;
  negative_rules: string;
  is_dark_night_mood: boolean;
}

export interface StructuredSceneSpec {
  sceneNumber: number;
  chapterTitle: string;
  title: string;
  narration: string;
  audio_cue: string;
  visual_prompt: string;
  stock_query: string;
  must_match_lighting: string;
  video_prompt: string;
  cameraMovement: string;
  transitionType: string;
  textOverlay: string;
}

export interface NarrationValidationResult {
  valid: boolean;
  sanitized: string;
  wordCount: number;
  reasons: string[];
}

const STAGE_DIRECTION_PHRASES = [
  'soft wind',
  'lo-fi piano',
  'lofi piano',
  'instrumental build',
  'ambient pad',
  'ambient synth',
  'sub-bass drop',
  'sub bass drop',
  'bass drop',
  'cinematic swell',
  'gentle rain',
  'rain sounds',
  'silence',
  'pause',
  'beat drops',
  'music swells',
  'music fades',
  'music builds',
  'fade in',
  'fade out',
  'cut to',
  'smash cut',
  'whip pan',
  'camera pans',
  'camera zooms',
  'slow dolly',
  'dramatic music',
  'upbeat music',
  'tension builds',
  'heartbeat sound',
  'footsteps',
  'keyboard typing',
  'typing sounds',
  'sfx',
  'sound effect',
  'sound effects',
  'background music',
  'bgm',
  'narration',
  'voiceover',
  'narrator',
  'scene',
];

const HANGING_END_WORDS = new Set([
  'a',
  'an',
  'the',
  'and',
  'or',
  'but',
  'so',
  'yet',
  'for',
  'nor',
  'of',
  'in',
  'on',
  'at',
  'to',
  'from',
  'by',
  'with',
  'without',
  'into',
  'onto',
  'through',
  'during',
  'while',
  'because',
  'since',
  'if',
  'when',
  'where',
  'that',
  'which',
  'who',
  'whom',
  'whose',
  'as',
  'than',
  'is',
  'are',
  'was',
  'were',
]);

const STOCK_STOP_WORDS = new Set([
  'a',
  'an',
  'the',
  'and',
  'or',
  'but',
  'with',
  'from',
  'into',
  'onto',
  'over',
  'under',
  'through',
  'during',
  'for',
  'this',
  'that',
  'these',
  'those',
  'very',
  'really',
  'just',
  'subtle',
  'cinematic',
  'editorial',
  'filmable',
  'framing',
  'frame',
  'shot',
  'shots',
  'angle',
  'camera',
  'movement',
  'dolly',
  'orbital',
  'tracking',
  'crane',
  'ascending',
  'zoom',
  'macro',
  'rack',
  'focus',
  'lighting',
  'light',
  'shadows',
  'highlights',
  'aspect',
  'ratio',
  'vertical',
  'portrait',
  'landscape',
  'scene',
  'beat',
  'style',
  'visual',
  'composition',
  'palette',
  'negative',
  'avoid',
  'no',
  'not',
  'never',
  'leica',
  '35mm',
  'anamorphic',
  'shallow',
  'depth',
  'field',
  'high',
  'contrast',
  'detail',
]);

/**
 * Deterministic sanitizer run immediately before TTS (and during script validation).
 * Strips brackets, parentheses, asterisks, ellipses-only cues, prefixed labels,
 * and music/SFX stage directions so ZERO cues are ever spoken aloud.
 */
export function sanitizeNarrationForTts(rawText: string): string {
  if (!rawText) return '';

  let cleaned = String(rawText)
    // Remove bracketed/parenthesized/braced/angle stage directions
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/\([^)]*\)/g, ' ')
    .replace(/\{[^}]*\}/g, ' ')
    .replace(/<[^>]*>/g, ' ')
    // Remove markdown asterisk actions e.g. *soft wind* or *sighs*
    .replace(/\*[^*]{1,80}\*/g, ' ')
    // Remove speaker/cue prefixes like "Narrator:" / "SFX:" / "Music:" / "Audio Cue:"
    .replace(/^(?:narrator|voiceover|vo|audio(?:\s+cue)?|music|sfx|sound|camera|visual)\s*:\s*/gim, '')
    // Remove inline labeled cues like "SFX: soft wind;" or "Music: lo-fi piano."
    .replace(/\b(?:sfx|music|audio\s*cue|sound\s*effect|bgm|camera\s*note)\s*:\s*[^.!?\n]+[.!?]?/gi, ' ');

  // Remove known stage/music/SFX phrases when isolated or separated by commas/dashes
  const escapedPhrases = STAGE_DIRECTION_PHRASES.map((p) =>
    p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  );
  const isolatedCueRegex = new RegExp(
    `(?:^|[,;—–-]\\s*|\\b)(?:${escapedPhrases.join('|')})(?=\\s*(?:[,;—–.!?]|$))`,
    'gi'
  );
  cleaned = cleaned.replace(isolatedCueRegex, ' ');

  // Remove ellipses (standalone or trailing truncation markers)
  cleaned = cleaned
    .replace(/\.{3,}|…/g, ' ')
    .replace(/^[\s,;—–:-]+/, '')
    .replace(/[\s,;—–:-]+$/, '')
    .replace(/\s+/g, ' ')
    .trim();

  // Fix awkward double punctuation left behind by stripping
  cleaned = cleaned
    .replace(/\s+([.,!?])/g, '$1')
    .replace(/([.,!?]){2,}/g, '$1')
    .trim();

  return cleaned;
}

/**
 * Checks whether a sanitized narration string is a complete, grammatical spoken sentence
 * (non-empty, not cue-only, no dangling clause/fragment at the end).
 */
export function validateCompleteNarrationSentence(rawText: string): NarrationValidationResult {
  const sanitized = sanitizeNarrationForTts(rawText);
  const reasons: string[] = [];

  if (!sanitized) {
    return {
      valid: false,
      sanitized: '',
      wordCount: 0,
      reasons: ['Narration is empty or contained only stage/audio cues.'],
    };
  }

  const words = sanitized.split(/\s+/).filter(Boolean);
  if (words.length < 4) {
    reasons.push(`Narration too short (${words.length} words; minimum 4 spoken words).`);
  }

  if (!/[.!?]["'”’]?$/.test(sanitized)) {
    reasons.push('Narration does not end with complete sentence punctuation (. ! ?).');
  }

  const lastWord = words[words.length - 1]
    ?.replace(/[^a-zA-Z']/g, '')
    .toLowerCase();
  if (lastWord && HANGING_END_WORDS.has(lastWord)) {
    reasons.push(`Narration ends on an incomplete dangling word ("${lastWord}").`);
  }

  // Ensure no leftover stage cue vocabulary slipped through
  const lower = sanitized.toLowerCase();
  if (
    /\b(lo-?fi piano|instrumental build|soft wind|ambient pad|sub-bass drop|sound effect|fade in|cut to)\b/i.test(
      lower
    )
  ) {
    reasons.push('Narration still contains an audio/music stage direction.');
  }

  return {
    valid: reasons.length === 0,
    sanitized,
    wordCount: words.length,
    reasons,
  };
}

/**
 * Repairs or deterministically regenerates an incomplete/cue-polluted scene narration
 * so every scene speaks cleanly as a grammatical sentence without truncated fragments.
 */
export function repairOrRegenerateSceneNarration(params: {
  rawNarration: string;
  sceneNumber: number;
  totalScenes: number;
  topicTitle: string;
  visualContext: string;
  previousFallbackText?: string;
}): { narration: string; wasRepaired: boolean; reasons: string[] } {
  const firstCheck = validateCompleteNarrationSentence(params.rawNarration);
  if (firstCheck.valid) {
    return { narration: firstCheck.sanitized, wasRepaired: false, reasons: [] };
  }

  let candidate = firstCheck.sanitized;

  // Attempt surgical sentence-boundary repair if candidate has enough substance
  if (candidate) {
    // Strip any dangling trailing clause after the last complete sentence if >= 5 words survive
    const lastPeriodIdx = Math.max(
      candidate.lastIndexOf('.'),
      candidate.lastIndexOf('!'),
      candidate.lastIndexOf('?')
    );
    if (lastPeriodIdx > 12) {
      const prefix = candidate.slice(0, lastPeriodIdx + 1).trim();
      const prefixCheck = validateCompleteNarrationSentence(prefix);
      if (prefixCheck.valid) {
        return {
          narration: prefixCheck.sanitized,
          wasRepaired: true,
          reasons: [...firstCheck.reasons, 'Trimmed trailing fragment to last complete sentence.'],
        };
      }
    }

    // If candidate is a clean phrase ending only without punctuation and not on a dangling word
    const words = candidate.split(/\s+/).filter(Boolean);
    const lastWord = words[words.length - 1]?.replace(/[^a-zA-Z']/g, '').toLowerCase();
    if (words.length >= 5 && lastWord && !HANGING_END_WORDS.has(lastWord)) {
      const punctuated = `${candidate.replace(/[,;:\-]+$/, '').trim()}.`;
      const pCheck = validateCompleteNarrationSentence(punctuated);
      if (pCheck.valid) {
        return {
          narration: pCheck.sanitized,
          wasRepaired: true,
          reasons: [...firstCheck.reasons, 'Closed sentence punctuation cleanly.'],
        };
      }
    }
  }

  // Deterministic full-sentence regeneration grounded in the scene subject
  const cleanTopic = sanitizeNarrationForTts(params.topicTitle) || 'this breakthrough';
  const cleanVisual = sanitizeNarrationForTts(params.visualContext)
    .split(/[.!?]/)[0]
    ?.trim();

  const regenerated =
    params.sceneNumber === 1
      ? `${cleanTopic} starts with one quiet moment where discipline outperforms motivation.`
      : params.sceneNumber >= params.totalScenes
      ? `When the final details lock together, ${cleanTopic.toLowerCase()} delivers steady results you can repeat every single day.`
      : cleanVisual && cleanVisual.split(/\s+/).length >= 4
      ? `Here, ${cleanVisual.charAt(0).toLowerCase() + cleanVisual.slice(1)} reveals the practical shift behind ${cleanTopic.toLowerCase()}.`
      : `Each focused step inside ${cleanTopic.toLowerCase()} compounds small improvements into measurable momentum.`;

  const finalCheck = validateCompleteNarrationSentence(regenerated);
  return {
    narration: finalCheck.valid
      ? finalCheck.sanitized
      : `Focused execution turns ${cleanTopic.toLowerCase()} into lasting real-world progress.`,
    wasRepaired: true,
    reasons: [...firstCheck.reasons, 'Regenerated complete grammatical sentence for scene.'],
  };
}

/**
 * Builds the locked Global Visual Bible (`global_style`) before generating any scene visuals.
 * Inherits explicit dark/night or daytime mood from the prompt and visual style, enforcing
 * lighting, setting, camera, and negative continuity rules across every scene.
 */
export function buildGlobalStyleBible(params: {
  prompt: string;
  title?: string;
  visualStyle: string;
  aspectRatio: string;
  llmGlobalStyle?: Partial<GlobalStyleBible> | null;
}): GlobalStyleBible {
  const combined = `${params.prompt} ${params.title || ''} ${params.visualStyle}`.toLowerCase();

  const explicitNight =
    /\b(night|late night|midnight|1\s*am|2\s*am|3\s*am|after dark|nocturnal|noir|neon|lamp|glowing monitor|moonlight|rain-streaked|dark room|candlelight)\b/i.test(
      combined
    );
  const explicitDay =
    /\b(morning|sunrise|golden hour|sunny|daylight|sunlit|noon|outdoor park|beach|bright studio|afternoon)\b/i.test(
      combined
    );

  const isDarkNightMood = explicitNight || (!explicitDay && /\b(dark|deep|shadow|cyberpunk|sci-fi|focus|coding|solo)\b/i.test(combined));

  const defaultTimeOfDay = isDarkNightMood
    ? /\b1\s*am\b/i.test(combined)
      ? 'late night 1:00 AM'
      : 'late night after dark, warm practical lamp light'
    : explicitDay && /\bmorning\b/i.test(combined)
    ? 'crisp early morning daylight'
    : 'balanced moody indoor editorial lighting';

  const defaultPalette = isDarkNightMood
    ? 'deep navy shadows, warm amber tungsten desk lamp highlights, restrained slate midtones'
    : 'natural editorial daylight neutrals, clean contrast shadows, warm skin-tone highlights';

  const defaultSettingWorld =
    sanitizeNarrationForTts(params.prompt).slice(0, 120) ||
    `${params.visualStyle} real-world studio environment`;

  const frameLabel =
    params.aspectRatio === '9:16'
      ? 'vertical 9:16 framing'
      : params.aspectRatio === '1:1'
      ? 'square 1:1 framing'
      : 'widescreen 16:9 framing';

  const defaultCameraStyle = `steady cinematic 35mm lens, shallow depth of field, controlled micro-motion, ${frameLabel}`;

  const defaultNegativeRules = isDarkNightMood
    ? 'no bright daylight, no sunny blue skies, no beach or harsh midday sun, no shaky handheld crowd shots, no heavy black borders, no unrelated sci-fi/cyberpunk shifts, no on-image text or watermarks'
    : 'no heavy black borders, no washed-out overexposure, no shaky handheld crowd shots, no unrelated sci-fi/cyberpunk shifts, no blurry smeared textures, no on-image text or watermarks';

  const llm = params.llmGlobalStyle || {};
  const timeOfDay = (llm.time_of_day || '').trim() || defaultTimeOfDay;
  const resolvedDark =
    typeof llm.is_dark_night_mood === 'boolean'
      ? llm.is_dark_night_mood
      : /\b(night|midnight|1\s*am|2\s*am|dark|noir|moonlight|dusk|twilight|evening)\b/i.test(
          `${timeOfDay} ${defaultTimeOfDay}`
        ) || isDarkNightMood;

  return {
    time_of_day: timeOfDay,
    palette: (llm.palette || '').trim() || defaultPalette,
    setting_world: (llm.setting_world || '').trim() || defaultSettingWorld,
    camera_style: (llm.camera_style || '').trim() || defaultCameraStyle,
    negative_rules: (llm.negative_rules || '').trim() || defaultNegativeRules,
    is_dark_night_mood: resolvedDark,
  };
}

/**
 * Prepends/injects the Global Visual Bible into any image or video generation prompt
 * so lighting, world, palette, and negative constraints stay unified across all scenes.
 */
export function injectGlobalStyleIntoVisualPrompt(
  rawPrompt: string,
  globalStyle: GlobalStyleBible,
  mustMatchLighting?: string
): string {
  const base = rawPrompt.replace(/\s+/g, ' ').trim();
  const lightingLock = (mustMatchLighting || '').trim() || globalStyle.palette;
  const prefix = `[Global Style Lock: ${globalStyle.time_of_day}; Palette: ${lightingLock}; World: ${globalStyle.setting_world}; Camera: ${globalStyle.camera_style}]`;
  const avoid = `[Avoid: ${globalStyle.negative_rules}]`;

  if (base.includes('[Global Style Lock:')) {
    return base;
  }
  return `${prefix} ${base}. ${avoid}`.slice(0, 960);
}

/**
 * Extracts 3–5 concrete, filmable keywords for stock search (never abstract filler phrases),
 * injecting dark/night qualifiers automatically when `globalStyle.is_dark_night_mood` is active.
 */
export function extractCleanStockQuery(
  rawInput: string,
  globalStyle?: GlobalStyleBible | null
): string {
  const cleaned = rawInput
    .replace(/\[Global Style Lock:[^\]]*\]/gi, ' ')
    .replace(/\[Avoid:[^\]]*\]/gi, ' ')
    .replace(/Camera movement:.*$/i, ' ')
    .replace(/[^a-zA-Z0-9\s]/g, ' ')
    .trim();

  const keywords: string[] = [];
  const seen = new Set<string>();
  for (const token of cleaned.split(/\s+/)) {
    const low = token.toLowerCase();
    if (low.length < 3 || STOCK_STOP_WORDS.has(low) || seen.has(low)) continue;
    seen.add(low);
    keywords.push(low);
    if (keywords.length >= 4) break;
  }

  if (globalStyle?.is_dark_night_mood && !seen.has('night') && !seen.has('dark')) {
    if (keywords.length >= 5) keywords.pop();
    keywords.push('night');
  }

  return keywords.slice(0, 5).join(' ') || (globalStyle?.is_dark_night_mood ? 'person desk night lamp' : 'person studio workspace');
}

/**
 * Checks stock video/photo metadata text/URL against global_style lighting and negative rules
 * so bright sunny daytime or off-tone stock results are rejected before downloading.
 */
export function evaluateStockMetadataRelevance(
  metadataText: string,
  globalStyle?: GlobalStyleBible | null
): { accepted: boolean; reason?: string } {
  if (!globalStyle) return { accepted: true };
  const text = (metadataText || '').toLowerCase();

  if (globalStyle.is_dark_night_mood) {
    const daytimeClash = /\b(sunny|bright-daylight|midday-sun|sunny-beach|blue-sky|sunlit-meadow|summer-day|bright-day|sunshine)\b/i;
    if (daytimeClash.test(text)) {
      return {
        accepted: false,
        reason: `Stock metadata ("${text.slice(0, 80)}") clashes with night lighting lock (${globalStyle.time_of_day}).`,
      };
    }
  }

  if (/no shaky handheld crowd/i.test(globalStyle.negative_rules) && /\b(crowd|festival-crowd|concert-crowd|packed-street)\b/i.test(text)) {
    return {
      accepted: false,
      reason: 'Stock metadata mentions crowd shot banned by negative_rules.',
    };
  }

  if (!/\b(cyberpunk|sci-fi|futuristic)\b/i.test(globalStyle.setting_world) && /\b(cyberpunk|spaceship|alien-planet)\b/i.test(text)) {
    return {
      accepted: false,
      reason: 'Stock metadata introduces unrelated sci-fi/cyberpunk shift.',
    };
  }

  return { accepted: true };
}

/**
 * Computes speaking-rate-calibrated word count bounds and duration tolerance for a production.
 * For 60s across ~9-10 scenes with 0.35s breathing room per scene:
 * ~56.5s speaking * ~2.55 words/sec ≈ 144 words (range 130–160 words).
 */
export function calculateTargetWordRange(
  targetDurationSec: number,
  sceneCount: number
): {
  targetTotalWords: number;
  minTotalWords: number;
  maxTotalWords: number;
  wordsPerScene: number;
  minDurationSec: number;
  maxDurationSec: number;
} {
  const safeDur = Math.max(15, targetDurationSec);
  const safeScenes = Math.max(1, sceneCount);
  const breathingTotal = safeScenes * 0.35;
  const activeSpeechSec = Math.max(8, safeDur - breathingTotal);
  const wordsPerSec = 2.55; // Natural documentary cadence (~153 wpm)

  const targetTotalWords = Math.round(activeSpeechSec * wordsPerSec);
  const minTotalWords = Math.round(targetTotalWords * 0.88);
  const maxTotalWords = Math.round(targetTotalWords * 1.12);

  return {
    targetTotalWords,
    minTotalWords,
    maxTotalWords,
    wordsPerScene: Math.max(8, Math.round(targetTotalWords / safeScenes)),
    minDurationSec: Math.round(safeDur * 0.916), // 55s for 60s
    maxDurationSec: Math.round(safeDur * 1.084), // 65s for 60s
  };
}
