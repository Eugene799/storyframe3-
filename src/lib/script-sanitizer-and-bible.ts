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
  requiresAiVisualMetaphor?: boolean;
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
  'my',
  'your',
  'our',
  'their',
  'his',
  'her',
  'its',
  'this',
  'these',
  'those',
]);

const SUBTITLE_CLAUSE_START_WORDS = new Set([
  'and',
  'but',
  'or',
  'so',
  'yet',
  'when',
  'while',
  'where',
  'until',
  'before',
  'after',
  'because',
  'since',
  'if',
  'that',
  'which',
  'in',
  'on',
  'at',
  'to',
  'for',
  'from',
  'with',
  'without',
  'into',
  'onto',
  'through',
  'across',
  'under',
  'over',
  'around',
  'against',
  'inside',
  'behind',
  'beneath',
]);

const BANNED_TRAILING_FILLER_ADVERBS = new Set([
  'deeply',
  'silently',
  'brightly',
  'softly',
  'still',
  'above',
  'tonight',
]);

const TRAILING_ADVERB_UNSAFE_PREDECESSORS = new Set([
  ...Array.from(HANGING_END_WORDS),
  'be',
  'been',
  'being',
  'become',
  'becomes',
  'became',
  'stay',
  'stays',
  'stayed',
  'feel',
  'feels',
  'felt',
  'seem',
  'seems',
  'seemed',
  'appear',
  'appears',
  'rise',
  'rises',
  'look',
  'looks',
  'Wait',
  'wait',
]);

const BANNED_NARRATION_META_REGEX =
  /\b(?:the camera|camera pulls|pulls away|morphs into|warm amber|deep navy|navy|final loop|frame|scene|visual|visuals|dolly in|rack focus|zoompan|lighting lock|global style|stock footage)\b/i;

const BANNED_MICRO_ACTION_REGEX =
  /\b(?:the developer smiles|developer smiles|smiles warmly|pulses with hope|rocket launches from (?:the )?tallest tower|tallest tower|the empty street|tears of joy|frowns at the screen|nods approvingly)\b/i;

const BROKEN_TELEGRAPHIC_REGEX =
  /(?:^here,\s+(?:[a-z]+\s+){1,5}(?:morphs|dissolves|fades|cuts|reveals|glows)\b|\breveals the practical shift behind\b|\bbehind back to\b|\bto back to\b|^here,\s+(?:single|dark|warm|cold|bright)\s+[a-z]+\s+[a-z]+)/i;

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
  'morphs',
  'pulls',
  'amber',
  'navy',
  'loop',
  'bright',
  'daylight',
  'beige',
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
 * Strips forced padded trailing adverbs ("deeply", "silently", "brightly", "softly",
 * "still", "above", "tonight") when a sentence already stands cleanly without padding,
 * leaving crisp punchy spoken cadence before TTS.
 */
export function stripTrailingPaddingAdverbs(rawText: string): {
  text: string;
  strippedWords: string[];
} {
  const sanitized = sanitizeNarrationForTts(rawText);
  if (!sanitized) return { text: '', strippedWords: [] };

  const sentences = sanitized.match(/[^.!?]+[.!?]*["'”’]?/g) || [sanitized];
  const strippedWords: string[] = [];

  const cleanedSentences = sentences
    .map((sentence) => {
      const trimmed = sentence.trim();
      if (!trimmed) return '';

      const punctMatch = trimmed.match(/([.!?]["'”’]?)$/);
      const endPunct = punctMatch ? punctMatch[1] : '';
      const body = endPunct ? trimmed.slice(0, -endPunct.length).trim() : trimmed;
      const words = body.split(/\s+/).filter(Boolean);
      if (words.length < 4) return trimmed;

      const lastRaw = words[words.length - 1];
      const lastLower = lastRaw.replace(/[^a-zA-Z']/g, '').toLowerCase();
      if (!BANNED_TRAILING_FILLER_ADVERBS.has(lastLower)) {
        return trimmed;
      }

      const prevWords = words.slice(0, -1);
      const prevLast = prevWords[prevWords.length - 1]
        ?.replace(/[^a-zA-Z']/g, '')
        .toLowerCase();
      if (
        prevWords.length >= 3 &&
        prevLast &&
        !TRAILING_ADVERB_UNSAFE_PREDECESSORS.has(prevLast)
      ) {
        strippedWords.push(lastLower);
        const rebuiltBody = prevWords.join(' ').replace(/[,;:\-]+$/, '').trim();
        return `${rebuiltBody}${endPunct || '.'}`;
      }

      return trimmed;
    })
    .filter(Boolean);

  return {
    text: cleanedSentences.join(' ').replace(/\s+/g, ' ').trim(),
    strippedWords,
  };
}

/**
 * Checks whether a sanitized narration string is a natural, complete, grammatical spoken sentence
 * with zero stage cues, zero meta/camera/style leakage, zero padded trailing filler adverbs,
 * zero telegraphic broken phrasing, and zero unfilmable micro-action promises.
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

  const sentences = sanitized.match(/[^.!?]+[.!?]+|[^.!?]+$/g) || [sanitized];
  for (const s of sentences) {
    const sWords = s
      .trim()
      .replace(/[.!?]["'”’]?$/, '')
      .split(/\s+/)
      .filter(Boolean);
    const tail = sWords[sWords.length - 1]
      ?.replace(/[^a-zA-Z']/g, '')
      .toLowerCase();
    if (tail && BANNED_TRAILING_FILLER_ADVERBS.has(tail)) {
      reasons.push(`Sentence ends with banned padded filler adverb ("${tail}").`);
    }
  }

  if (BANNED_NARRATION_META_REGEX.test(sanitized)) {
    const match = sanitized.match(BANNED_NARRATION_META_REGEX);
    reasons.push(
      `Narration leaked visual/camera/style meta vocabulary ("${match?.[0] || 'meta term'}").`
    );
  }

  if (BROKEN_TELEGRAPHIC_REGEX.test(sanitized)) {
    reasons.push('Narration contains broken or telegraphic visual-prompt phrasing.');
  }

  if (BANNED_MICRO_ACTION_REGEX.test(sanitized)) {
    const match = sanitized.match(BANNED_MICRO_ACTION_REGEX);
    reasons.push(
      `Narration promises an unfilmable stock micro-action ("${match?.[0] || 'micro-action'}").`
    );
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
 * Pre-TTS grammar & naturalness rewrite/validation pass.
 * Rewrites fixable padding adverbs cleanly and validates grammar, cadence, and grounding.
 */
export function rewriteAndValidateNarrationNaturalness(rawText: string): {
  valid: boolean;
  text: string;
  wasRewritten: boolean;
  wordCount: number;
  reasons: string[];
} {
  const { text: depadded, strippedWords } = stripTrailingPaddingAdverbs(rawText);
  const cleaned = depadded
    // Repair double spaces / stray commas from stripping
    .replace(/,\s*,+/g, ',')
    .replace(/\s+([.,!?])/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();

  const check = validateCompleteNarrationSentence(cleaned);
  return {
    valid: check.valid,
    text: check.sanitized,
    wasRewritten: strippedWords.length > 0 || check.sanitized !== sanitizeNarrationForTts(rawText),
    wordCount: check.wordCount,
    reasons: check.reasons,
  };
}

const NATURAL_FALLBACK_LINES = [
  (subject: string) =>
    `${subject} starts in the quiet hour when every notification goes silent.`,
  () =>
    'You sit down without fanfare, clear the noise, and open what actually matters.',
  () =>
    'Most distractions pull your focus apart before real momentum can ever build.',
  () =>
    'One deliberate hour of calm execution beats a full day of scattered effort.',
  () =>
    'Progress rarely feels dramatic in the moment; it compounds line by patient line.',
  () =>
    'Slow down, keep the rhythm steady, and solve only the next problem in front of you.',
  () =>
    'Under pressure, simple habits hold together far better than bursts of urgency.',
  () =>
    'Step by step, loose ideas harden into working craft that speaks for itself.',
  () =>
    'The hardest work finishes quietly long before anyone else wakes up to see it.',
  (subject: string) =>
    `Trust that quiet standard inside ${subject.toLowerCase()}, and carry it into tomorrow.`,
];

/**
 * Cleans structural labels ("Scene 08 — Back to monitor") into a natural conversational subject.
 */
function cleanTopicSubject(rawTitle: string): string {
  const stripped = sanitizeNarrationForTts(rawTitle)
    .replace(/^(?:scene|beat|step|chapter)\s*\d+\s*[:—–-]\s*/i, '')
    .replace(/^(?:back to monitor|title card|hook|bridge|payoff)\s*$/i, '')
    .trim();
  if (!stripped || stripped.split(/\s+/).length < 2) {
    return 'this focused routine';
  }
  return stripped.split(/\s+/).slice(0, 6).join(' ');
}

/**
 * Repairs or deterministically regenerates an incomplete/cue-polluted/meta-leaked scene narration
 * so every scene speaks as natural human storytelling. Never splices raw visual_prompt fragments.
 */
export function repairOrRegenerateSceneNarration(params: {
  rawNarration: string;
  sceneNumber: number;
  totalScenes: number;
  topicTitle: string;
  visualContext?: string;
  previousFallbackText?: string;
}): { narration: string; wasRepaired: boolean; reasons: string[] } {
  const naturalPass = rewriteAndValidateNarrationNaturalness(params.rawNarration);
  if (naturalPass.valid) {
    return {
      narration: naturalPass.text,
      wasRepaired: naturalPass.wasRewritten,
      reasons: naturalPass.wasRewritten ? ['Trimmed trailing filler adverb for crisp spoken cadence.'] : [],
    };
  }

  let candidate = naturalPass.text;

  // Attempt surgical sentence-boundary repair if candidate has clean narrative substance
  if (
    candidate &&
    !BANNED_NARRATION_META_REGEX.test(candidate) &&
    !BROKEN_TELEGRAPHIC_REGEX.test(candidate) &&
    !BANNED_MICRO_ACTION_REGEX.test(candidate)
  ) {
    const lastPeriodIdx = Math.max(
      candidate.lastIndexOf('.'),
      candidate.lastIndexOf('!'),
      candidate.lastIndexOf('?')
    );
    if (lastPeriodIdx > 12) {
      const prefix = candidate.slice(0, lastPeriodIdx + 1).trim();
      const prefixPass = rewriteAndValidateNarrationNaturalness(prefix);
      if (prefixPass.valid) {
        return {
          narration: prefixPass.text,
          wasRepaired: true,
          reasons: [...naturalPass.reasons, 'Trimmed trailing fragment to last complete sentence.'],
        };
      }
    }

    const words = candidate.split(/\s+/).filter(Boolean);
    const lastWord = words[words.length - 1]?.replace(/[^a-zA-Z']/g, '').toLowerCase();
    if (words.length >= 4 && lastWord && !HANGING_END_WORDS.has(lastWord)) {
      const punctuated = `${candidate.replace(/[,;:\-]+$/, '').trim()}.`;
      const pPass = rewriteAndValidateNarrationNaturalness(punctuated);
      if (pPass.valid) {
        return {
          narration: pPass.text,
          wasRepaired: true,
          reasons: [...naturalPass.reasons, 'Closed sentence punctuation cleanly.'],
        };
      }
    }
  }

  // Deterministic natural storytelling fallback (NEVER splices visualContext / visual_prompt)
  const cleanSubject = cleanTopicSubject(params.topicTitle);
  const templateFn =
    NATURAL_FALLBACK_LINES[
      Math.max(0, params.sceneNumber - 1) % NATURAL_FALLBACK_LINES.length
    ];
  const candidateFallback =
    params.sceneNumber >= params.totalScenes
      ? NATURAL_FALLBACK_LINES[NATURAL_FALLBACK_LINES.length - 1](cleanSubject)
      : templateFn(cleanSubject);

  const finalCheck = validateCompleteNarrationSentence(candidateFallback);
  return {
    narration: finalCheck.valid
      ? finalCheck.sanitized
      : 'Quiet discipline turns small deliberate habits into steady, visible results.',
    wasRepaired: true,
    reasons: [...naturalPass.reasons, 'Rewrote broken narration into natural spoken storytelling.'],
  };
}

/**
 * Splits spoken text on natural phrase & punctuation boundaries (never blindly mid-phrase)
 * so subtitles never break like "It is one in the" / "morning, the street lies silent".
 */
export function splitTextIntoSubtitlePhrases(
  rawText: string,
  options?: { maxWordsPerLine?: number; maxCharsPerLine?: number }
): string[] {
  const clean = sanitizeNarrationForTts(rawText);
  if (!clean) return [];

  const maxWords = Math.max(3, options?.maxWordsPerLine ?? 5);
  const maxChars = Math.max(18, options?.maxCharsPerLine ?? 30);

  // Step 1: Split strictly on major & minor punctuation boundaries while keeping closing marks
  const clauses = clean
    .split(/(?<=[.!?,;:—–])\s+/)
    .map((c) => c.trim())
    .filter(Boolean);

  const splitClauseNaturally = (words: string[]): string[] => {
    if (words.length === 0) return [];
    const joined = words.join(' ');
    if (words.length <= maxWords && joined.length <= maxChars) {
      return [joined];
    }
    if (words.length <= 2) {
      return [joined];
    }

    // Search for the highest-scoring split point k (left = [0..k), right = [k..n))
    let bestIdx = -1;
    let bestScore = -Infinity;
    const mid = words.length / 2;

    for (let k = 1; k < words.length; k++) {
      const leftWords = words.slice(0, k);
      const rightWords = words.slice(k);
      const leftStr = leftWords.join(' ');
      const rightStr = rightWords.join(' ');

      let score = -Math.abs(k - mid) * 2.5; // Favor balanced splits

      if (leftWords.length > maxWords) score -= (leftWords.length - maxWords) * 35;
      if (leftStr.length > maxChars) score -= (leftStr.length - maxChars) * 2.5;
      if (rightWords.length === 1 && words.length >= 4) score -= 45; // Avoid single-word orphan

      const leftEnd = leftWords[leftWords.length - 1]
        .replace(/[^a-zA-Z']/g, '')
        .toLowerCase();
      const rightStart = rightWords[0]
        .replace(/[^a-zA-Z']/g, '')
        .toLowerCase();

      if (HANGING_END_WORDS.has(leftEnd)) {
        score -= 120; // Strongly forbid stranding articles/prepositions like "in the"
      }
      if (SUBTITLE_CLAUSE_START_WORDS.has(rightStart)) {
        score += 55; // Strongly reward breaking cleanly before "in", "when", "and", "under", etc.
      }
      if (/[,;:—–.!?]$/.test(leftWords[leftWords.length - 1])) {
        score += 90;
      }

      if (score > bestScore) {
        bestScore = score;
        bestIdx = k;
      }
    }

    if (bestIdx <= 0 || bestIdx >= words.length) {
      bestIdx = Math.max(1, Math.min(words.length - 1, maxWords));
    }

    const leftPart = words.slice(0, bestIdx);
    const rightPart = words.slice(bestIdx);
    return [...splitClauseNaturally(leftPart), ...splitClauseNaturally(rightPart)];
  };

  const result: string[] = [];
  for (const clause of clauses) {
    const cWords = clause.split(/\s+/).filter(Boolean);
    result.push(...splitClauseNaturally(cWords));
  }
  return result.filter(Boolean);
}

/**
 * Detects when a scene explicitly requires an AI-generated keyframe/motion clip rather than generic B-roll
 * (e.g. surreal visual metaphors like code dissolving into a skyline).
 */
export function detectVisualMetaphorRequirement(
  visualPrompt: string,
  narration?: string
): boolean {
  const combined = `${visualPrompt || ''} ${narration || ''}`.toLowerCase();
  return /\b(dissolv\w*|morph\w*|transform\w*|code into|skyline made of|constellation|floating|surreal|metaphor|hologram|particles|glowing lines rising|impossible|split-diopter)\b/i.test(
    combined
  );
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

  const isDarkNightMood =
    explicitNight ||
    (!explicitDay && /\b(dark|deep|shadow|cyberpunk|sci-fi|focus|coding|solo)\b/i.test(combined));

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
    ? 'no bright beige daytime office lighting, no sunny blue skies, no foreign street signs or storefront logos, no mall or hotel signage, no garbled text or cluttered yellow multi-monitor collages, no shaky handheld crowd shots, no heavy black borders, no unrelated sci-fi shifts, no watermarks'
    : 'no heavy black borders, no washed-out overexposure, no foreign street signs or storefront logos, no garbled text or cluttered screen collages, no shaky handheld crowd shots, no blurry smeared textures, no watermarks';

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

  return (
    keywords.slice(0, 5).join(' ') ||
    (globalStyle?.is_dark_night_mood ? 'person desk night lamp' : 'person studio workspace')
  );
}

/**
 * Checks stock video/photo metadata text/URL against global_style lighting and negative rules
 * so bright daytime offices, foreign street signs, store logos, and cluttered yellow monitor
 * collages are rejected before downloading.
 */
export function evaluateStockMetadataRelevance(
  metadataText: string,
  globalStyle?: GlobalStyleBible | null
): { accepted: boolean; reason?: string } {
  const text = (metadataText || '').toLowerCase();

  // Always block commercial storefront/street-sign clutter & garbled multi-screen collages
  const clutterSignageClash =
    /\b(?:richtung|ausfahrt|eingang|strasse|straße|shopping-mall|mall-sign|hotel-sign|storefront|billboard|street-sign|traffic-sign|direction-sign|shop-window|retail-sign|brand-logo|cafe-logo|commercial-sign)\b/i;
  if (clutterSignageClash.test(text)) {
    return {
      accepted: false,
      reason: `Stock metadata mentions street/store signage or commercial logos ("${text.slice(0, 80)}").`,
    };
  }

  const monitorCollageClash =
    /\b(?:multi-monitor|multiple-monitors|multiple-screens|screen-collage|monitor-collage|yellow-screen|dashboard-collage|wall-of-screens)\b/i;
  if (monitorCollageClash.test(text)) {
    return {
      accepted: false,
      reason: 'Stock metadata mentions cluttered multi-monitor or yellow screen collage.',
    };
  }

  if (!globalStyle) return { accepted: true };

  if (globalStyle.is_dark_night_mood) {
    const daytimeClash =
      /\b(?:sunny|bright-daylight|midday-sun|sunny-beach|blue-sky|sunlit-meadow|summer-day|bright-day|sunshine|bright-office|daylight-office|beige-office|sunny-office|morning-office|sunlit-desk|fluorescent-office|white-desk-daylight|daytime-typing|bright-indoor)\b/i;
    if (daytimeClash.test(text)) {
      return {
        accepted: false,
        reason: `Stock metadata ("${text.slice(0, 80)}") clashes with night lighting lock (${globalStyle.time_of_day}).`,
      };
    }
  }

  if (
    /no shaky handheld crowd/i.test(globalStyle.negative_rules) &&
    /\b(?:crowd|festival-crowd|concert-crowd|packed-street)\b/i.test(text)
  ) {
    return {
      accepted: false,
      reason: 'Stock metadata mentions crowd shot banned by negative_rules.',
    };
  }

  if (
    !/\b(?:cyberpunk|sci-fi|futuristic)\b/i.test(globalStyle.setting_world) &&
    /\b(?:cyberpunk|spaceship|alien-planet)\b/i.test(text)
  ) {
    return {
      accepted: false,
      reason: 'Stock metadata introduces unrelated sci-fi/cyberpunk shift.',
    };
  }

  return { accepted: true };
}

/**
 * Computes speaking-rate-calibrated word count bounds and duration tolerance for a production.
 * Accounts for 0.35s per-scene breathing room minus 0.25s xfade overlaps (`~1.25s` overhead on 10 scenes)
 * and ElevenLabs spoken pace (~2.34 words/sec), targeting ~125–140 words for 60s -> 54s–60s final MP4.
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
  const netPaddingSec = safeScenes * 0.35 - Math.max(0, safeScenes - 1) * 0.25;
  const activeSpeechSec = Math.max(8, safeDur * 0.96 - netPaddingSec);
  const wordsPerSec = 2.34; // Measured ElevenLabs natural storytelling cadence (~140 wpm)

  const targetTotalWords = Math.round(activeSpeechSec * wordsPerSec); // ~132 words for 60s
  const minTotalWords = Math.round(targetTotalWords * 0.945); // ~125 words for 60s
  const maxTotalWords = Math.round(targetTotalWords * 1.06); // ~140 words for 60s

  return {
    targetTotalWords,
    minTotalWords,
    maxTotalWords,
    wordsPerScene: Math.max(8, Math.round(targetTotalWords / safeScenes)),
    minDurationSec: Math.round(safeDur * 0.9), // 54s for 60s
    maxDurationSec: Math.round(safeDur), // 60s for 60s
  };
}
