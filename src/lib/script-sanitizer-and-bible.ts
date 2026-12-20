export interface GlobalStyleBible {
  time_of_day: string;
  palette: string;
  setting_world: string;
  camera_style: string;
  negative_rules: string;
  is_dark_night_mood: boolean;
  is_stylized_fiction?: boolean;
  canonical_visual_style?: string;
}

export type VehicleFamily =
  | 'car'
  | 'bike'
  | 'motorcycle'
  | 'train'
  | 'boat'
  | 'aircraft'
  | 'none';

export interface StoryBible {
  protagonist: string;
  protagonistKeyNoun: string;
  primary_vehicle: string;
  vehicleFamily: VehicleFamily;
  setting: string;
  canonical_visual_style: string;
  is_stylized_fiction: boolean;
  medium_noun: 'photograph' | 'illustration' | '3D animated film still';
}

export interface StructuredSceneSpec {
  sceneNumber: number;
  chapterTitle: string;
  title: string;
  narration: string;
  audio_cue: string;
  visual_prompt: string;
  negative_prompt?: string;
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

export const ANTI_COLLAGE_NEGATIVE_PROMPT =
  'collage, grid, split screen, tiled panels, moodboard, poster mosaic, sticker overlay, floating logo, duplicate characters, extra character, multiple views, text, signage, letters, words, watermark, newspaper, billboard, banners, blurry, deformed';

const STYLIZED_FICTION_REGEX =
  /\b(rabbit|bunny|fox|bear|squirrel|mouse|hedgehog|owl|duck|frog|turtle|cat|dog|wolf|raccoon|deer|dragon|fairy|gnome|elf|pixar|3d animated|cartoon|storybook|fable|talking animal|wearing a|yellow raincoat|illustrated|illustration|watercolor|gouache|whimsical|mascot|plush)\b/i;

const CAR_VEHICLE_REGEX =
  /\b(?:vintage\s+|classic\s+|tiny\s+|small\s+|shiny\s+|old\s+|red\s+|blue\s+|yellow\s+|green\s+|white\s+|black\s+){0,4}(?:open[\s-]?top\s+)?(?:two[\s-]?seat\s+)?(?:convertible(?:\s+car)?|sports\s+car|vintage\s+car|red\s+car|sedan|coupe|roadster|truck|jeep|taxi|van|car)\b/i;

const BIKE_VEHICLE_REGEX =
  /\b(?:vintage\s+|small\s+|red\s+|blue\s+|yellow\s+){0,3}(?:bicycle|tricycle|unicycle|bike)\b/i;

const MOTO_VEHICLE_REGEX =
  /\b(?:vintage\s+|small\s+|red\s+|blue\s+){0,3}(?:motorcycle|motorbike|vespa|scooter|moped)\b/i;

const VEHICLE_CONFLICT_LEXICON: Record<VehicleFamily, RegExp> = {
  car: /\b(bike|bikes|bicycle|bicycles|tricycle|unicycle|handlebars|kickstand|bicycle bell|bike lane|motorcycle|motorbike|scooter|pedaling)\b/i,
  bike: /\b(convertible|sedan|coupe|roadster|steering wheel|car door|car hood|windshield|glovebox|dashboard)\b/i,
  motorcycle: /\b(convertible|sedan|bicycle|tricycle|steering wheel|car door)\b/i,
  train: /\b(convertible|bicycle|handlebars|motorcycle|sailboat)\b/i,
  boat: /\b(convertible|bicycle|handlebars|steering wheel|asphalt|highway)\b/i,
  aircraft: /\b(convertible|bicycle|handlebars|subway|train track)\b/i,
  none: /$^/,
};

/**
 * Resolves ONE cohesive art style across all scenes depending on whether the prompt describes
 * stylized fiction (e.g. a rabbit in a yellow raincoat) or grounded documentary/realism.
 */
export function resolveCohesiveStoryVisualStyle(params: {
  prompt: string;
  title?: string;
  visualStyle?: string;
}): {
  is_stylized_fiction: boolean;
  canonical_visual_style: string;
  medium_noun: 'photograph' | 'illustration' | '3D animated film still';
} {
  const combined = `${params.prompt} ${params.title || ''} ${params.visualStyle || ''}`;
  const lower = combined.toLowerCase();
  const isStylized = STYLIZED_FICTION_REGEX.test(combined);

  if (!isStylized) {
    const cleanStyle = stripCollageAndTextTriggers(params.visualStyle || '')
      .split(/\s+/)
      .slice(0, 7)
      .join(' ');
    return {
      is_stylized_fiction: false,
      canonical_visual_style:
        cleanStyle || 'clean 35mm documentary photograph, natural depth of field',
      medium_noun: 'photograph',
    };
  }

  if (/\b(watercolor|gouache|storybook|2d|sketch|pencil|illustrated|illustration|picture book)\b/i.test(lower)) {
    return {
      is_stylized_fiction: true,
      canonical_visual_style:
        'clean cinematic storybook illustration, warm cohesive lighting, shallow depth of field',
      medium_noun: 'illustration',
    };
  }

  return {
    is_stylized_fiction: true,
    canonical_visual_style:
      'stylized 3D animated film still, Pixar-inspired lighting, clean depth of field',
    medium_noun: '3D animated film still',
  };
}

/**
 * Extracts and locks the canonical Story Bible (`protagonist`, `primary_vehicle`, `setting`,
 * `canonical_visual_style`) before any scenes are finalized or rendered.
 */
export function extractCanonicalStoryBible(params: {
  prompt: string;
  title?: string;
  visualStyle?: string;
  globalStyle: GlobalStyleBible;
  llmStoryBible?: Partial<StoryBible> | null;
}): StoryBible {
  const styleResolved = resolveCohesiveStoryVisualStyle({
    prompt: params.prompt,
    title: params.title,
    visualStyle: params.visualStyle,
  });

  const combined = `${params.prompt} ${params.title || ''}`.replace(/\s+/g, ' ').trim();
  const llm = params.llmStoryBible || {};

  // 1. Canonical protagonist
  let protagonist = stripCollageAndTextTriggers(String(llm.protagonist || '').trim());
  let protagonistKeyNoun = String(llm.protagonistKeyNoun || '').trim().toLowerCase();

  if (!protagonist) {
    const animalMatch = combined.match(
      /\b(?:one\s+|a\s+|an\s+|the\s+)?((?:[a-z]+\s+){0,3}(?:rabbit|bunny|fox|bear|squirrel|mouse|owl|duck|cat|dog|frog|turtle|hedgehog|raccoon)(?:\s+(?:wearing|in|with)\s+(?:a\s+|an\s+|the\s+)?[a-z]+(?:\s+[a-z]+){0,3})?)/i
    );
    const humanMatch = combined.match(
      /\b(?:one\s+|a\s+|an\s+|the\s+)?((?:[a-z]+\s+){0,2}(?:developer|engineer|founder|architect|chef|traveler|pilot|cyclist|runner|artist|driver|child|girl|boy)(?:\s+(?:wearing|in)\s+(?:a\s+|an\s+)?[a-z]+(?:\s+[a-z]+){0,2})?)/i
    );
    const picked = (animalMatch?.[1] || humanMatch?.[1] || '').trim();
    if (picked) {
      protagonist = picked.replace(/^(?:a|an|the)\s+/i, '');
    }
  }

  if (protagonist) {
    protagonist = protagonist
      .replace(/^(?:exactly\s+one|only\s+one|one|a|an|the)\s+/i, '')
      .trim();
    if (protagonist) {
      protagonist = `one ${protagonist}`;
    }
    if (!protagonistKeyNoun) {
      const nounMatch = protagonist.match(
        /\b(rabbit|bunny|fox|bear|squirrel|mouse|owl|duck|cat|dog|frog|turtle|hedgehog|raccoon|developer|engineer|founder|architect|chef|traveler|pilot|cyclist|runner|artist|driver|child|girl|boy)\b/i
      );
      protagonistKeyNoun = nounMatch?.[1]?.toLowerCase() || '';
    }
  }

  // 2. Canonical primary_vehicle + strict vehicleFamily lock
  let rawVehicle = stripCollageAndTextTriggers(String(llm.primary_vehicle || '').trim());
  if (!rawVehicle || /^none$/i.test(rawVehicle)) {
    const carMatch = combined.match(CAR_VEHICLE_REGEX);
    const motoMatch = combined.match(MOTO_VEHICLE_REGEX);
    const bikeMatch = combined.match(BIKE_VEHICLE_REGEX);
    rawVehicle = (carMatch?.[0] || motoMatch?.[0] || bikeMatch?.[0] || '').trim();
  }

  let vehicleFamily: VehicleFamily = 'none';
  if (rawVehicle && !/^none$/i.test(rawVehicle)) {
    const vLower = rawVehicle.toLowerCase();
    if (/\b(convertible|car|sedan|coupe|roadster|truck|jeep|taxi|van)\b/.test(vLower)) {
      vehicleFamily = 'car';
    } else if (/\b(motorcycle|motorbike|vespa|scooter|moped)\b/.test(vLower)) {
      vehicleFamily = 'motorcycle';
    } else if (/\b(bicycle|tricycle|unicycle|bike)\b/.test(vLower)) {
      vehicleFamily = 'bike';
    } else if (/\b(train|locomotive|tram)\b/.test(vLower)) {
      vehicleFamily = 'train';
    } else if (/\b(boat|ship|sailboat|yacht)\b/.test(vLower)) {
      vehicleFamily = 'boat';
    } else if (/\b(airplane|plane|jet|helicopter|rocket)\b/.test(vLower)) {
      vehicleFamily = 'aircraft';
    }
    rawVehicle = rawVehicle.replace(/^(?:exactly\s+one|only\s+one|one|a|an|the)\s+/i, '').trim();
  } else {
    rawVehicle = 'none';
  }

  const setting =
    stripCollageAndTextTriggers(String(llm.setting || '').trim()) ||
    stripCollageAndTextTriggers(params.globalStyle.setting_world)
      .split(/\s+/)
      .slice(0, 12)
      .join(' ') ||
    'clean outdoor coastal road';

  const canonicalStyle =
    styleResolved.is_stylized_fiction
      ? styleResolved.canonical_visual_style
      : stripCollageAndTextTriggers(String(llm.canonical_visual_style || '').trim()) ||
        styleResolved.canonical_visual_style;

  return {
    protagonist,
    protagonistKeyNoun,
    primary_vehicle: rawVehicle,
    vehicleFamily,
    setting,
    canonical_visual_style: canonicalStyle,
    is_stylized_fiction: styleResolved.is_stylized_fiction,
    medium_noun: styleResolved.medium_noun,
  };
}

/**
 * Strips collage/grid/multi-panel/text-banner triggers AND quoted sign strings before
 * building any prompt sent to image generators so diffusion models never render
 * comic panels, moodboards, newspapers, posters, or garbled signage.
 */
export function stripCollageAndTextTriggers(rawText: string): string {
  if (!rawText) return '';
  return String(rawText)
    .replace(/\[Global Style Lock:[^\]]*\]/gi, ' ')
    .replace(/\[Avoid:[^\]]*\]/gi, ' ')
    .replace(/\[[^\]]*\]/g, ' ')
    // Strip quoted words like "SLOW DOWN" or 'STOP' that trigger text gibberish
    .replace(/["“”][^"“”]{1,48}["“”]/g, ' ')
    .replace(/'[A-Z0-9][A-Z0-9\s!?.,-]{1,36}'/g, ' ')
    // Strip explicit anti-pattern trigger words (even when preceded by "no")
    .replace(
      /\b(?:no\s+)?(?:collage|collages|montage|storyboard|storyboards|sequence|multiple\s+(?:panels|frames|shots|views|characters)|multiple|newspaper|newspapers|posters|poster|signs|signage|billboard|billboards|split[\s-]?screen|tiled\s+panels|grid|moodboard|mosaic|sticker\s+overlay|stickers|floating\s+logo|logos|watermark|watermarks|comic\s+strip|comic\s+panels|garbled\s+text|words|letters)\b/gi,
      ' '
    )
    .replace(/\b(?:beat|stage)\s*\d+\b/gi, ' ')
    .replace(/\s*[,;]+\s*[,;]+/g, ',')
    .replace(/\s+/g, ' ')
    .replace(/^[\s,;.:-]+|[\s,;.:-]+$/g, '')
    .trim();
}

/**
 * Rewrites ANY visual description into ONE concise, clean continuous camera shot (<= 60 words)
 * matching `[shot framing + single subject + single concrete action + setting + lighting + one art style]`
 * plus explicit full-frame anti-collage phrasing.
 */
export function buildSingleShotVisualPrompt(params: {
  shotFraming?: string;
  subject?: string;
  action?: string;
  setting?: string;
  lighting?: string;
  artStyle?: string;
  rawDescription?: string;
  storyBible?: StoryBible | null;
  globalStyle?: GlobalStyleBible | null;
  maxWords?: number;
}): string {
  const bible = params.storyBible;
  const maxWords = Math.max(24, Math.min(60, params.maxWords ?? 58));
  const framing =
    stripCollageAndTextTriggers(params.shotFraming || '') || 'Medium wide eye-level shot';

  let subjectPart = stripCollageAndTextTriggers(params.subject || '');
  if (!subjectPart && bible?.protagonist) {
    subjectPart = `exactly ${bible.protagonist}`;
  } else if (
    subjectPart &&
    bible?.protagonist &&
    !subjectPart.toLowerCase().includes(bible.protagonistKeyNoun || '___')
  ) {
    subjectPart = `exactly ${bible.protagonist}, ${subjectPart}`;
  }
  if (
    bible?.primary_vehicle &&
    bible.primary_vehicle !== 'none' &&
    !/\b(no car|portrait only|inside café)\b/i.test(params.rawDescription || '')
  ) {
    const cleanVehicle = bible.primary_vehicle.replace(/^(?:one|only one)\s+/i, '');
    const vehicleTail = cleanVehicle.split(/\s+/).slice(-1)[0]?.toLowerCase() || '';
    if (vehicleTail && !subjectPart.toLowerCase().includes(vehicleTail)) {
      subjectPart = subjectPart
        ? `${subjectPart} with only one ${cleanVehicle}`
        : `only one ${cleanVehicle}`;
    }
  }

  let actionPart = stripCollageAndTextTriggers(params.action || '')
    .replace(/^(?:medium|wide|close-up|low-angle|high-angle|over-the-shoulder)\s+(?:wide\s+)?(?:shot|view|angle|framing)\s+(?:of\s+)?/i, '')
    .trim();
  if (!actionPart && params.rawDescription) {
    actionPart = stripCollageAndTextTriggers(params.rawDescription)
      .replace(/^(?:medium|wide|close-up|low-angle|high-angle|over-the-shoulder)\s+(?:wide\s+)?(?:shot|view|angle|framing)\s+(?:of\s+)?/i, '')
      .split(/\s+/)
      .slice(0, 12)
      .join(' ');
  }
  if (bible?.protagonistKeyNoun && actionPart.toLowerCase().includes(bible.protagonistKeyNoun)) {
    actionPart = actionPart
      .replace(new RegExp(`\\b(?:exactly\\s+)?(?:one|a|the)?\\s*(?:[a-z]+\\s+){0,3}${bible.protagonistKeyNoun}\\b`, 'gi'), '')
      .replace(/\s+/g, ' ')
      .trim();
  }
  if (!actionPart) {
    actionPart = 'moving steadily along an open path';
  }

  const settingPart = (
    stripCollageAndTextTriggers(params.setting || '') ||
    bible?.setting ||
    stripCollageAndTextTriggers(params.globalStyle?.setting_world || '') ||
    'scenic environment'
  )
    .split(/\s+/)
    .slice(0, 8)
    .join(' ');

  const lightingPart = (
    stripCollageAndTextTriggers(params.lighting || '') ||
    (params.globalStyle?.is_dark_night_mood
      ? 'warm tungsten night light'
      : 'soft natural golden light')
  )
    .split(/\s+/)
    .slice(0, 6)
    .join(' ');

  const artStylePart = (
    stripCollageAndTextTriggers(params.artStyle || '') ||
    bible?.canonical_visual_style ||
    resolveCohesiveStoryVisualStyle({
      prompt: settingPart,
      visualStyle: params.globalStyle?.camera_style,
    }).canonical_visual_style
  )
    .split(/\s+/)
    .slice(0, 11)
    .join(' ');

  const medium =
    bible?.medium_noun ||
    (bible?.is_stylized_fiction ? '3D animated film still' : 'photograph');
  const suffix = `single unified full-frame ${medium}, one coherent scene, clean negative space`;

  const lead = subjectPart ? `${framing} of ${subjectPart}` : framing;
  const fixedTailWords = [lightingPart, artStylePart, suffix]
    .filter(Boolean)
    .join(', ')
    .split(/\s+/)
    .filter(Boolean);
  const leadWords = lead.split(/\s+/).filter(Boolean);

  // Allocate remaining word budget cleanly to action & setting so style + suffix are never clipped
  const remainingBudget = Math.max(6, maxWords - leadWords.length - fixedTailWords.length);
  const actionBudget = Math.max(4, Math.min(12, Math.floor(remainingBudget * 0.6)));
  const settingBudget = Math.max(2, remainingBudget - actionBudget);

  const trimmedAction = actionPart.split(/\s+/).filter(Boolean).slice(0, actionBudget).join(' ');
  const trimmedSetting = settingPart.split(/\s+/).filter(Boolean).slice(0, settingBudget).join(' ');

  const assembled = [
    `${lead} ${trimmedAction}`.replace(/\s+/g, ' ').trim(),
    trimmedSetting,
    lightingPart,
    artStylePart,
    suffix,
  ]
    .map((p) => p.replace(/[,;.\s]+$/, '').trim())
    .filter(Boolean)
    .join(', ');

  return assembled.split(/\s+/).slice(0, maxWords).join(' ').replace(/[,;:\s]+$/, '').trim();
}

/**
 * Strips extra adjectives/clutter when a visual failed the collage/overlay QA gate,
 * leaving only `[framing + core subject + simple action + background + style]` for retry.
 */
export function simplifyVisualPromptForRetry(params: {
  rawPrompt: string;
  storyBible?: StoryBible | null;
  globalStyle?: GlobalStyleBible | null;
}): string {
  const cleaned = stripCollageAndTextTriggers(params.rawPrompt);
  const bible = params.storyBible;
  const medium =
    bible?.medium_noun ||
    (bible?.is_stylized_fiction ? '3D animated film still' : 'photograph');

  if (bible?.protagonist) {
    const vehicleClause =
      bible.primary_vehicle && bible.primary_vehicle !== 'none'
        ? ` in only one ${bible.primary_vehicle.replace(/^(?:one|only one)\s+/i, '')}`
        : '';
    return `Medium shot of exactly ${bible.protagonist}${vehicleClause} in a simple uncluttered ${bible.setting.split(/\s+/).slice(0, 5).join(' ')}, ${bible.canonical_visual_style}, single unified full-frame ${medium}, one coherent scene, clean negative space`
      .replace(/\s+/g, ' ')
      .split(/\s+/)
      .slice(0, 48)
      .join(' ');
  }

  const coreWords = cleaned.split(/\s+/).filter(Boolean).slice(0, 20).join(' ');
  const styleShort =
    bible?.canonical_visual_style ||
    (params.globalStyle?.is_dark_night_mood
      ? 'moody dark night film still'
      : 'clean natural film still');
  return `Medium shot of ${coreWords || 'clean landscape view'}, ${styleShort}, single unified full-frame ${medium}, one coherent scene, clean negative space`
    .replace(/\s+/g, ' ')
    .split(/\s+/)
    .slice(0, 46)
    .join(' ');
}

function extractCoreActionSignature(text: string): {
  verb: string | null;
  tokens: Set<string>;
} {
  const low = text.toLowerCase();
  const verbMatch = low.match(
    /\b(salut\w*|wav\w*|park\w*|steer\w*|driv\w*|cruis\w*|accelerat\w*|brak\w*|stop\w*|turn\w*|look\w*|check\w*|open\w*|adjust\w*|step\w*|climb\w*|celebrat\w*|laugh\w*|typ\w*|build\w*|run\w*|walk\w*|gaze\w*)\b/
  );
  const stopWords = new Set([
    'the', 'a', 'an', 'one', 'only', 'and', 'or', 'in', 'on', 'at', 'to', 'of', 'with', 'from', 'by', 'as', 'it', 'its', 'his', 'her', 'into', 'onto', 'over', 'under', 'across', 'down', 'up', 'shot', 'wide', 'close', 'medium', 'frame', 'scene',
  ]);
  const tokens = new Set(
    low
      .replace(/[^a-z\s]/g, ' ')
      .split(/\s+/)
      .filter((w) => w.length >= 4 && !stopWords.has(w))
  );
  return {
    verb: verbMatch?.[1]?.slice(0, 5) || null,
    tokens,
  };
}

function replaceConflictingVehicleText(text: string, storyBible: StoryBible): string {
  if (!text || storyBible.vehicleFamily === 'none') return text;
  if (storyBible.vehicleFamily === 'car') {
    const vehicleShort =
      storyBible.primary_vehicle.replace(/^(?:one|only one)\s+/i, '') || 'red convertible car';
    return text
      .replace(/\b(?:his|her|the|a|red|shiny)?\s*(?:bicycle|bike|tricycle|unicycle|scooter|motorbike|motorcycle)\b/gi, `the ${vehicleShort}`)
      .replace(/\bhandlebars\b/gi, 'steering wheel')
      .replace(/\bkickstand\b/gi, 'parking brake')
      .replace(/\bbicycle bell\b/gi, 'brass car horn')
      .replace(/\bbike lane\b/gi, 'sunlit road')
      .replace(/\bpedaling\b/gi, 'steering steadily');
  }
  if (storyBible.vehicleFamily === 'bike') {
    const vehicleShort =
      storyBible.primary_vehicle.replace(/^(?:one|only one)\s+/i, '') || 'bicycle';
    return text
      .replace(/\b(?:the|a)?\s*(?:convertible|sedan|coupe|roadster|car)\b/gi, `the ${vehicleShort}`)
      .replace(/\bsteering wheel\b/gi, 'handlebars')
      .replace(/\bcar door\b/gi, 'frame');
  }
  return text;
}

const DISTINCT_STORY_PROGRESSION_BEATS = [
  {
    action: 'gripping the wheel and checking mirrors at the open road ahead',
    narration: 'Hands steady on the wheel, the journey opens onto an unfamiliar bend.',
  },
  {
    action: 'leaning forward while navigating around a gentle curve along tall trees',
    narration: 'Each curve ahead demands calm balance instead of rushed speed.',
  },
  {
    action: 'pausing beside an open overlook to study the sunlit horizon',
    narration: 'A brief pause at the ridge turns uncertainty into clear direction.',
  },
  {
    action: 'glancing down at a brass pocket compass before pulling smoothly forward',
    narration: 'One small check keeps the whole route pointed in the right direction.',
  },
  {
    action: 'cruising smoothly down a quiet sunlit lane past golden meadow grass',
    narration: 'Momentum settles into an easy rhythm once the early nerves fade away.',
  },
  {
    action: 'navigating past a weathered wooden bridge with focused eyes',
    narration: 'Tricky crossings reward patience far more than sudden impulse.',
  },
  {
    action: 'stopping cleanly at a scenic overlook bathed in warm late-day light',
    narration: 'At the summit, every careful turn along the way finally pays off.',
  },
];

/**
 * Continuity validator run right after script generation:
 * 1) Rejects & repairs contradicting vehicle nouns (e.g., bike/handlebars when primary_vehicle is convertible car).
 * 2) Rejects & repairs duplicate consecutive scene actions/verbs (e.g., saluting twice in a row).
 * 3) Injects exact canonical protagonist & primary_vehicle (`exactly one ...` / `only one ...`) into visual prompts
 *    and enforces cohesive single-shot framing <= 60 words with zero collage/text trigger tokens.
 */
export function validateStoryContinuityAndRepair<
  T extends {
    sceneNumber: number;
    narration: string;
    visual_prompt: string;
    visualDescription?: string;
    cameraMovement?: string;
    must_match_lighting?: string;
  },
>(params: {
  scenes: T[];
  storyBible: StoryBible;
  globalStyle: GlobalStyleBible;
}): {
  scenes: T[];
  repairsMade: string[];
} {
  const { storyBible, globalStyle } = params;
  const repairsMade: string[] = [];
  const conflictRegex = VEHICLE_CONFLICT_LEXICON[storyBible.vehicleFamily];

  const shotAngles = [
    'Medium wide eye-level shot',
    'Over-the-shoulder close tracking shot',
    'Low-angle three-quarter front shot',
    'Wide scenic establishing shot',
    'Close-up tactile detail shot',
    'Medium side profile tracking shot',
  ];

  let prevActionSig: { verb: string | null; tokens: Set<string> } | null = null;

  const repairedScenes = params.scenes.map((scene, idx) => {
    let narration = scene.narration;
    let visualDesc = scene.visualDescription || scene.visual_prompt;

    // 1. Vehicle noun contradiction check
    if (
      storyBible.vehicleFamily !== 'none' &&
      (conflictRegex.test(narration) || conflictRegex.test(visualDesc) || conflictRegex.test(scene.visual_prompt))
    ) {
      narration = replaceConflictingVehicleText(narration, storyBible);
      visualDesc = replaceConflictingVehicleText(visualDesc, storyBible);
      repairsMade.push(
        `Scene ${scene.sceneNumber}: replaced contradicting vehicle noun to stay locked to "${storyBible.primary_vehicle}".`
      );
    }

    // 2. Duplicate consecutive action / verb check
    const curSig = extractCoreActionSignature(`${narration} ${visualDesc}`);
    let isDuplicateBeat = false;
    if (prevActionSig) {
      const sameVerb =
        curSig.verb !== null &&
        prevActionSig.verb !== null &&
        curSig.verb === prevActionSig.verb;
      let sharedTokens = 0;
      for (const tok of curSig.tokens) {
        if (prevActionSig.tokens.has(tok)) sharedTokens++;
      }
      const overlapRatio =
        curSig.tokens.size > 0 ? sharedTokens / Math.min(curSig.tokens.size, prevActionSig.tokens.size || 1) : 0;
      if (sameVerb || overlapRatio >= 0.65) {
        isDuplicateBeat = true;
      }
    }

    if (isDuplicateBeat) {
      const freshBeat =
        DISTINCT_STORY_PROGRESSION_BEATS[idx % DISTINCT_STORY_PROGRESSION_BEATS.length];
      visualDesc = freshBeat.action;
      if (storyBible.vehicleFamily === 'bike') {
        visualDesc = visualDesc
          .replace(/gripping the wheel/gi, 'gripping the handlebars')
          .replace(/wheel/gi, 'handlebars');
      }
      if (extractCoreActionSignature(narration).verb === prevActionSig?.verb) {
        narration = freshBeat.narration;
      }
      repairsMade.push(
        `Scene ${scene.sceneNumber}: replaced duplicate consecutive beat action ("${curSig.verb || 'repeated action'}").`
      );
    }

    prevActionSig = extractCoreActionSignature(`${narration} ${visualDesc}`);

    // 3. Build crisp single-shot <=60-word prompt with locked protagonist, vehicle & art style
    const singleShotPrompt = buildSingleShotVisualPrompt({
      shotFraming: shotAngles[idx % shotAngles.length],
      subject: storyBible.protagonist
        ? `exactly ${storyBible.protagonist}`
        : undefined,
      action: stripCollageAndTextTriggers(visualDesc)
        .split(/\s+/)
        .slice(0, 14)
        .join(' '),
      setting: storyBible.setting,
      lighting: scene.must_match_lighting || (globalStyle.is_dark_night_mood ? 'warm practical night light' : 'soft natural daylight'),
      artStyle: storyBible.canonical_visual_style,
      rawDescription: visualDesc,
      storyBible,
      globalStyle,
    });

    return {
      ...scene,
      narration,
      visual_prompt: singleShotPrompt,
      negative_prompt: ANTI_COLLAGE_NEGATIVE_PROMPT,
      visualDescription: stripCollageAndTextTriggers(visualDesc) || singleShotPrompt,
    };
  });

  return { scenes: repairedScenes, repairsMade };
}

/**
 * Builds the locked Global Visual Bible (`global_style`) before generating any scene visuals.
 * Inherits explicit dark/night or daytime mood and detects stylized fiction vs realism so all
 * scenes share one cohesive lighting, setting, camera, and art style.
 */
export function buildGlobalStyleBible(params: {
  prompt: string;
  title?: string;
  visualStyle: string;
  aspectRatio: string;
  llmGlobalStyle?: Partial<GlobalStyleBible> | null;
}): GlobalStyleBible {
  const combined = `${params.prompt} ${params.title || ''} ${params.visualStyle}`.toLowerCase();
  const styleLock = resolveCohesiveStoryVisualStyle({
    prompt: params.prompt,
    title: params.title,
    visualStyle: params.visualStyle,
  });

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
    (!explicitDay && !styleLock.is_stylized_fiction && /\b(dark|deep|shadow|cyberpunk|sci-fi|focus|coding|solo)\b/i.test(combined));

  const defaultTimeOfDay = isDarkNightMood
    ? /\b1\s*am\b/i.test(combined)
      ? 'late night 1:00 AM'
      : 'late night after dark, warm practical lamp light'
    : explicitDay && /\bmorning\b/i.test(combined)
    ? 'crisp early morning daylight'
    : 'soft natural daylight';

  const defaultPalette = isDarkNightMood
    ? 'deep navy shadows, warm amber tungsten highlights, restrained slate midtones'
    : 'clean natural color harmony, soft warm highlights, balanced midtones';

  const defaultSettingWorld =
    stripCollageAndTextTriggers(sanitizeNarrationForTts(params.prompt)).slice(0, 100) ||
    `${params.visualStyle} cohesive world`;

  const defaultCameraStyle = styleLock.is_stylized_fiction
    ? styleLock.canonical_visual_style
    : `clean 35mm ${params.aspectRatio === '9:16' ? 'vertical' : 'cinematic'} lens, shallow depth of field`;

  const defaultNegativeRules = isDarkNightMood
    ? `${ANTI_COLLAGE_NEGATIVE_PROMPT}, bright beige daytime office lighting, sunny blue skies, watermarks`
    : `${ANTI_COLLAGE_NEGATIVE_PROMPT}, washed-out overexposure, watermarks`;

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
    camera_style: styleLock.is_stylized_fiction
      ? styleLock.canonical_visual_style
      : (llm.camera_style || '').trim() || defaultCameraStyle,
    negative_rules: (llm.negative_rules || '').trim() || defaultNegativeRules,
    is_dark_night_mood: resolvedDark,
    is_stylized_fiction: styleLock.is_stylized_fiction,
    canonical_visual_style: styleLock.canonical_visual_style,
  };
}

/**
 * Formats a clean, compact single-shot visual prompt (never bloated bracketed tags or collage words)
 * anchored to Global Visual Bible lighting & style rules.
 */
export function injectGlobalStyleIntoVisualPrompt(
  rawPrompt: string,
  globalStyle: GlobalStyleBible,
  mustMatchLighting?: string,
  storyBible?: StoryBible | null
): string {
  const cleaned = stripCollageAndTextTriggers(rawPrompt);
  if (
    cleaned.toLowerCase().includes('single unified full-frame') &&
    cleaned.split(/\s+/).length <= 60
  ) {
    return cleaned;
  }

  return buildSingleShotVisualPrompt({
    rawDescription: cleaned,
    lighting: mustMatchLighting || (globalStyle.is_dark_night_mood ? 'warm practical night lighting' : globalStyle.time_of_day),
    artStyle: storyBible?.canonical_visual_style || globalStyle.canonical_visual_style || globalStyle.camera_style,
    storyBible,
    globalStyle,
    maxWords: 56,
  });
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
