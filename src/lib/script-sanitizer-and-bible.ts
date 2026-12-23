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
  protagonistName?: string;
  protagonistKeyNoun: string;
  outfit_lock?: string;
  canonical_character_token?: string;
  primary_vehicle: string;
  vehicleFamily: VehicleFamily;
  setting: string;
  color_grade_lock?: string;
  canonical_visual_style: string;
  is_stylized_fiction: boolean;
  is_narrative_fiction?: boolean;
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

const BANNED_PRODUCTIVITY_QUOTE_REGEX =
  /\b(?:one deliberate hour|calm execution beats|scattered effort|every notification goes silent|most distractions pull your focus|simple habits hold together|bursts of urgency|working craft that speaks for itself|quiet discipline turns|busy habits all week|long,\s*scattered afternoon|when everyone else quits|deliberate habits into steady|patient line by patient line|hustle culture|morning routine hack)\b/i;

const AWKWARD_PHRASING_REGEX =
  /\b(?:alone\s+silhouette|very\s+unique|more\s+better|a\s+lone\s+alone|the\s+the|in\s+in|of\s+of|to\s+to)\b/i;

const SAME_LINE_ROOT_CONFLICTS: Array<{ regex: RegExp; label: string }> = [
  { regex: /\balone\b[\s\S]*\blone\b|\blone\b[\s\S]*\balone\b/i, label: 'alone / lone' },
  { regex: /\bsilent\b[\s\S]*\bsilence\b|\bsilence\b[\s\S]*\bsilent\b/i, label: 'silent / silence' },
  { regex: /\bdark\b[\s\S]*\bdarkness\b|\bdarkness\b[\s\S]*\bdark\b/i, label: 'dark / darkness' },
];

const REPETITION_IGNORE_WORDS = new Set([
  'that', 'this', 'with', 'from', 'into', 'onto', 'over', 'under', 'then', 'than',
  'when', 'what', 'where', 'which', 'while', 'they', 'them', 'their', 'there', 'here',
  'have', 'been', 'will', 'would', 'could', 'should', 'does', 'just', 'only', 'even',
  'more', 'most', 'some', 'such', 'each', 'very', 'much', 'still', 'back', 'down',
  'your', 'ours', 'hers', 'about', 'after', 'before', 'between', 'through',
]);

const CAPPED_MOTIF_SPECS: Array<{
  key: 'heartbeat' | 'breath';
  regex: RegExp;
  replacements: string[];
}> = [
  {
    key: 'heartbeat',
    regex: /\bheartbeats?\b/gi,
    replacements: ['steady pulse', 'measured rhythm', 'distant hum'],
  },
  {
    key: 'breath',
    regex: /\b(?:breaths?|breathing)\b/gi,
    replacements: ['quiet pause', 'steady cadence', 'calm beat'],
  },
];

/**
 * Fixes awkward phrasing ("alone silhouette" -> "lone silhouette", duplicate adjacent words)
 * and detects/repairs repeated words or root pairs ("alone ... lone") within a single line.
 */
export function detectAndFixNarrationRepetitionAndGrammar(rawText: string): {
  text: string;
  hadIssues: boolean;
  issues: string[];
} {
  let text = String(rawText || '');
  const issues: string[] = [];

  if (/\ban\s+alone\s+silhouette\b/i.test(text)) {
    text = text.replace(/\b(a)n\s+alone\s+silhouette\b/gi, '$1 lone silhouette');
    issues.push('Repaired awkward phrase "an alone silhouette" -> "a lone silhouette".');
  } else if (/\balone\s+silhouette\b/i.test(text)) {
    text = text.replace(/\balone\s+silhouette\b/gi, 'lone silhouette');
    issues.push('Repaired awkward phrase "alone silhouette" -> "lone silhouette".');
  }
  if (/\b(the|a|an|in|of|to|on|at)\s+\1\b/i.test(text)) {
    text = text.replace(/\b(the|a|an|in|of|to|on|at)\s+\1\b/gi, '$1');
    issues.push('Removed duplicate adjacent function word.');
  }

  // Repair ALL extra same-line "alone / lone / lonely" root repetitions so <= 1 remains per line
  const aloneRootMatches = text.match(/\b(?:alone|lone|lonely)\b/gi);
  if (aloneRootMatches && aloneRootMatches.length > 1) {
    let seenAloneRoot = 0;
    text = text.replace(/\b(alone|lone|lonely)\b/gi, (match) => {
      seenAloneRoot += 1;
      if (seenAloneRoot === 1) return match;
      const low = match.toLowerCase();
      if (low === 'alone') return 'apart';
      return seenAloneRoot === 2 ? 'solitary' : 'quiet';
    });
    issues.push('Eliminated same-line "alone / lone" root word repetition.');
  }

  // Fix article "An" before non-silent consonant sounds introduced by edits (e.g. "An solitary" -> "A solitary")
  text = text.replace(/\b([Aa])n\s+(?!(?:[aeiouAEIOU]|hour|honest|honor|heir)\b)([bcdfghjklmnpqrstvwxyzBCDFGHJKLMNPQRSTVWXYZ])/g, '$1 $2');

  // Repair same-line repeated content word (4+ letters, excluding proper names/stop words)
  const wordTokens = text.match(/\b[a-zA-Z]{4,}\b/g) || [];
  const seen = new Map<string, number>();
  for (const tok of wordTokens) {
    const low = tok.toLowerCase();
    if (REPETITION_IGNORE_WORDS.has(low)) continue;
    const count = (seen.get(low) || 0) + 1;
    seen.set(low, count);
    if (count === 2) {
      issues.push(`Repeated word "${low}" inside one narration line.`);
    }
  }

  return {
    text: text.replace(/\s+/g, ' ').trim(),
    hadIssues: issues.length > 0,
    issues,
  };
}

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
 * zero telegraphic broken phrasing, zero unfilmable micro-action promises, and (in fiction mode)
 * zero productivity/self-help quote bleed or awkward repetition.
 */
export function validateCompleteNarrationSentence(
  rawText: string,
  options?: { isFictionMode?: boolean }
): NarrationValidationResult {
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

  if (options?.isFictionMode && BANNED_PRODUCTIVITY_QUOTE_REGEX.test(sanitized)) {
    const match = sanitized.match(BANNED_PRODUCTIVITY_QUOTE_REGEX);
    reasons.push(
      `Fiction narration leaked generic productivity/self-help quote ("${match?.[0] || 'quote bleed'}").`
    );
  }

  if (AWKWARD_PHRASING_REGEX.test(sanitized)) {
    const match = sanitized.match(AWKWARD_PHRASING_REGEX);
    reasons.push(`Narration contains awkward phrasing ("${match?.[0] || 'grammar error'}").`);
  }

  for (const pair of SAME_LINE_ROOT_CONFLICTS) {
    if (pair.regex.test(sanitized)) {
      reasons.push(`Narration repeats overlapping root words in one line ("${pair.label}").`);
    }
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
 * Rewrites fixable padding adverbs and awkward phrasing/repetition cleanly and validates grammar, cadence, and grounding.
 */
export function rewriteAndValidateNarrationNaturalness(
  rawText: string,
  options?: { isFictionMode?: boolean }
): {
  valid: boolean;
  text: string;
  wasRewritten: boolean;
  wordCount: number;
  reasons: string[];
} {
  const { text: depadded, strippedWords } = stripTrailingPaddingAdverbs(rawText);
  const repFix = detectAndFixNarrationRepetitionAndGrammar(depadded);
  const cleaned = repFix.text
    // Repair double spaces / stray commas from stripping
    .replace(/,\s*,+/g, ',')
    .replace(/\s+([.,!?])/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();

  const check = validateCompleteNarrationSentence(cleaned, options);
  return {
    valid: check.valid,
    text: check.sanitized,
    wasRewritten:
      strippedWords.length > 0 ||
      repFix.hadIssues ||
      check.sanitized !== sanitizeNarrationForTts(rawText),
    wordCount: check.wordCount,
    reasons: check.reasons,
  };
}

const NATURAL_FALLBACK_LINES = [
  (subject: string) =>
    `${subject} begins in the quiet hour when outside noise finally fades.`,
  () =>
    'Everything slows down until only the work right in front of you remains.',
  () =>
    'Small details surface quickly once the clutter clears from view.',
  () =>
    'Each careful choice builds momentum without rushing the next move.',
  () =>
    'Steady progress takes shape step by step when attention stays anchored.',
  () =>
    'Keep the rhythm measured and solve the single obstacle directly ahead.',
  () =>
    'Under pressure, clear observation holds steady when quick instincts fail.',
  () =>
    'Piece by piece, rough fragments lock into something durable and clear.',
  () =>
    'The decisive turn happens long before anyone else notices the shift.',
  (subject: string) =>
    `That quiet turning point defines ${subject.toLowerCase()} from start to finish.`,
];

const FICTION_STORY_FALLBACK_LINES: Array<(hero: string, setting: string) => string> = [
  (hero, setting) =>
    `${hero} steps out across ${setting}, tracking a faint signal through the haze.`,
  (hero) =>
    `${hero} pauses at the ridge and watches a distant beacon flicker against dark stone.`,
  (hero) =>
    `The terrain drops steeply ahead, yet ${hero} keeps moving toward the source.`,
  (hero) =>
    `A low blue pulse cuts across the ridge, pulling ${hero} closer to the buried relay.`,
  (hero) =>
    `Every marker along the path looks older than any map ${hero} has ever carried.`,
  (hero) =>
    `${hero} checks the wrist transponder as the frequency climbs stronger ahead.`,
  (hero) =>
    `Wind scrapes across the canyon wall while ${hero} crosses the last dark stretch.`,
  (hero) =>
    `At the base of the tower, ${hero} uncovers a glowing conduit humming beneath dust.`,
  (hero) =>
    `The signal answers at close range, confirming ${hero} did not travel this far in vain.`,
  (hero) =>
    `Standing under the open sky, ${hero} locks the beacon in and begins the long climb back.`,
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
    return 'this focused journey';
  }
  return stripped.split(/\s+/).slice(0, 6).join(' ');
}

/**
 * Repairs or deterministically regenerates an incomplete/cue-polluted/meta-leaked scene narration
 * so every scene speaks as natural human storytelling. Never splices raw visual_prompt fragments,
 * and NEVER injects productivity/self-help quotes in fiction/story mode.
 */
export function repairOrRegenerateSceneNarration(params: {
  rawNarration: string;
  sceneNumber: number;
  totalScenes: number;
  topicTitle: string;
  visualContext?: string;
  previousFallbackText?: string;
  storyBible?: StoryBible | null;
}): { narration: string; wasRepaired: boolean; reasons: string[] } {
  const isFictionMode = Boolean(
    params.storyBible?.is_narrative_fiction || params.storyBible?.is_stylized_fiction
  );
  const naturalPass = rewriteAndValidateNarrationNaturalness(params.rawNarration, {
    isFictionMode,
  });
  if (naturalPass.valid) {
    return {
      narration: naturalPass.text,
      wasRepaired: naturalPass.wasRewritten,
      reasons: naturalPass.wasRewritten
        ? ['Cleaned narration cadence and repetition before TTS.']
        : [],
    };
  }

  const candidate = naturalPass.text;

  // Attempt surgical sentence-boundary repair if candidate has clean narrative substance
  if (
    candidate &&
    !BANNED_NARRATION_META_REGEX.test(candidate) &&
    !BROKEN_TELEGRAPHIC_REGEX.test(candidate) &&
    !BANNED_MICRO_ACTION_REGEX.test(candidate) &&
    !(isFictionMode && BANNED_PRODUCTIVITY_QUOTE_REGEX.test(candidate))
  ) {
    const lastPeriodIdx = Math.max(
      candidate.lastIndexOf('.'),
      candidate.lastIndexOf('!'),
      candidate.lastIndexOf('?')
    );
    if (lastPeriodIdx > 12) {
      const prefix = candidate.slice(0, lastPeriodIdx + 1).trim();
      const prefixPass = rewriteAndValidateNarrationNaturalness(prefix, { isFictionMode });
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
      const pPass = rewriteAndValidateNarrationNaturalness(punctuated, { isFictionMode });
      if (pPass.valid) {
        return {
          narration: pPass.text,
          wasRepaired: true,
          reasons: [...naturalPass.reasons, 'Closed sentence punctuation cleanly.'],
        };
      }
    }
  }

  // Deterministic storytelling fallback: story-grounded in fiction mode, NEVER productivity quotes
  if (isFictionMode) {
    const heroLabel =
      params.storyBible?.protagonistName ||
      (params.storyBible?.protagonistKeyNoun
        ? `The ${params.storyBible.protagonistKeyNoun}`
        : 'The traveler');
    const shortSetting =
      (params.storyBible?.setting || 'the quiet frontier')
        .split(/\s+/)
        .slice(0, 5)
        .join(' ') || 'the quiet frontier';
    const storyFn =
      params.sceneNumber >= params.totalScenes
        ? FICTION_STORY_FALLBACK_LINES[FICTION_STORY_FALLBACK_LINES.length - 1]
        : FICTION_STORY_FALLBACK_LINES[
            Math.max(0, params.sceneNumber - 1) % FICTION_STORY_FALLBACK_LINES.length
          ];
    const storyLine = storyFn(heroLabel, shortSetting);
    const finalStoryCheck = validateCompleteNarrationSentence(storyLine, { isFictionMode: true });
    return {
      narration: finalStoryCheck.valid
        ? finalStoryCheck.sanitized
        : `${heroLabel} pushes forward toward the distant signal across the ridge.`,
      wasRepaired: true,
      reasons: [...naturalPass.reasons, 'Rewrote narration into seamless story-grounded dialogue.'],
    };
  }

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
      : 'Each careful step builds clear momentum without rushing the next move.',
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
  'collage, grid, split screen, tiled panels, moodboard, poster mosaic, sticker overlay, floating logo, duplicate characters, extra character, multiple views, text, signage, letters, words, watermark, newspaper, billboard, banners, blurry, deformed, cropped face, floating torso, missing legs, amputated, duplicate person, double helmet, detached floating helmet, deformed hands, fused fingers, claw hands, extra limbs, black and white, monochrome, unrelated text';

const STYLIZED_FICTION_REGEX =
  /\b(rabbit|bunny|fox|bear|squirrel|mouse|hedgehog|owl|duck|frog|turtle|cat|dog|wolf|raccoon|deer|dragon|fairy|gnome|elf|pixar|3d animated|cartoon|storybook|fable|talking animal|wearing a|yellow raincoat|illustrated|illustration|watercolor|gouache|whimsical|mascot|plush)\b/i;

const NARRATIVE_FICTION_REGEX =
  /\b(spacesuit|visor helmet|astronaut|explorer|salvage pilot|starship|exoplanet|alien|sci-?fi|20\d\d|21\d\d|beacon|monolith|wasteland|colony|expedition|detective|survivor|wanderer|nomad|odyssey|short film|story about|follows a|discovers a|quest)\b/i;

const COMMON_NON_NAME_CAPS = new Set([
  'The', 'In', 'On', 'At', 'An', 'As', 'By', 'To', 'For', 'Of', 'And', 'But', 'Or',
  'Create', 'Make', 'Generate', 'Write', 'Build', 'Scene', 'City', 'Time', 'Night',
  'Late', 'One', 'Two', 'Three', 'Short', 'Vertical', 'Film', 'Story', 'Chapter',
  'Blue', 'Red', 'Yellow', 'Green', 'Dark', 'Light', 'Moody', 'Cinematic', 'Sci',
  'Fi', 'Style', 'Focus', 'Deep', 'Sunny', 'Coast', 'Road', 'Street', 'Block',
]);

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

function extractProtagonistNameFromText(text: string): string {
  if (!text) return '';
  // Pattern 1: "salvage pilot Mara", "explorer Mara", "astronaut Elena", "detective Kael"
  const roleNameMatch = text.match(
    /\b(?:salvage\s+pilot|pilot|explorer|astronaut|scout|traveler|wanderer|detective|survivor|engineer|scientist|captain|commander|named|called)\s+([A-Z][a-z]{2,14})\b/
  );
  if (roleNameMatch?.[1] && !COMMON_NON_NAME_CAPS.has(roleNameMatch[1])) {
    return roleNameMatch[1];
  }
  // Pattern 2: "Mara, lone female explorer" or "Mara, a lone female explorer"
  const leadCommaMatch = text.match(
    /\b([A-Z][a-z]{2,14}),\s+(?:a\s+|an\s+|the\s+)?(?:(?:lone|female|male|young|old|weathered|veteran|salvage|solo|stranded|brave|quiet)\s+){0,3}(?:explorer|pilot|astronaut|scout|traveler|survivor|engineer|scientist|rabbit|fox)\b/
  );
  if (leadCommaMatch?.[1] && !COMMON_NON_NAME_CAPS.has(leadCommaMatch[1])) {
    return leadCommaMatch[1];
  }
  return '';
}

function extractOutfitLockFromText(text: string): string {
  if (!text) return '';
  const outfitMatch = text.match(
    /\b(?:in|wearing)\s+((?:a\s+|an\s+)?[^.,;]{6,95}?(?:spacesuit|suit|raincoat|jacket|coat|cloak|armor|uniform|harness|helmet|visor)(?:\s+(?:with|and)\s+[^.,;]{3,65})?)/i
  );
  if (outfitMatch?.[1]) {
    return stripCollageAndTextTriggers(outfitMatch[1])
      .replace(/^(?:a|an)\s+/i, '')
      .split(/\s+/)
      .slice(0, 16)
      .join(' ')
      .trim();
  }
  return '';
}

/**
 * Extracts and locks the canonical Story Bible (`protagonist`, `protagonistName`, `outfit_lock`,
 * `canonical_character_token`, `primary_vehicle`, `setting`, `color_grade_lock`,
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
  const isNarrativeFiction =
    Boolean(llm.is_narrative_fiction) ||
    styleResolved.is_stylized_fiction ||
    NARRATIVE_FICTION_REGEX.test(combined);

  // 1. Protagonist name + strict unchanging outfit/helmet token
  const rawLlmProtagonist = stripCollageAndTextTriggers(String(llm.protagonist || '').trim());
  const rawLlmOutfit = stripCollageAndTextTriggers(String(llm.outfit_lock || '').trim());
  const protagonistName =
    String(llm.protagonistName || '').trim() ||
    extractProtagonistNameFromText(rawLlmProtagonist) ||
    extractProtagonistNameFromText(combined);

  let protagonist = rawLlmProtagonist;
  let protagonistKeyNoun = String(llm.protagonistKeyNoun || '').trim().toLowerCase();

  if (!protagonist) {
    const animalMatch = combined.match(
      /\b(?:one\s+|a\s+|an\s+|the\s+)?((?:[a-z]+\s+){0,3}(?:rabbit|bunny|fox|bear|squirrel|mouse|owl|duck|cat|dog|frog|turtle|hedgehog|raccoon)(?:\s+(?:wearing|in|with)\s+(?:a\s+|an\s+|the\s+)?[a-z]+(?:\s+[a-z]+){0,3})?)/i
    );
    const humanMatch = combined.match(
      /\b(?:one\s+|a\s+|an\s+|the\s+)?((?:[a-z-]+\s+){0,3}(?:explorer|astronaut|salvage\s+pilot|pilot|scout|survivor|wanderer|developer|engineer|founder|architect|chef|traveler|cyclist|runner|artist|driver|child|girl|boy)(?:\s+(?:wearing|in)\s+[^.,;]{3,75})?)/i
    );
    const picked = (animalMatch?.[1] || humanMatch?.[1] || '').trim();
    if (picked) {
      protagonist = picked.replace(/^(?:a|an|the)\s+/i, '');
    }
  }

  let outfitLock =
    rawLlmOutfit ||
    extractOutfitLockFromText(rawLlmProtagonist) ||
    extractOutfitLockFromText(combined);

  // If sci-fi explorer/astronaut/pilot has no explicit outfit specified, lock one cohesive spacesuit token
  if (
    !outfitLock &&
    /\b(explorer|astronaut|salvage\s+pilot|spacesuit|exoplanet|alien\s+world)\b/i.test(
      `${protagonist} ${combined}`
    )
  ) {
    outfitLock =
      'weathered ochre-yellow spacesuit with black chest harness and round matte-dark visor helmet';
  }

  if (protagonist) {
    protagonist = protagonist
      .replace(/^(?:exactly\s+one|only\s+one|one|a|an|the)\s+/i, '')
      .trim();
    if (protagonist && !protagonistName) {
      protagonist = `one ${protagonist}`;
    } else if (protagonist && protagonistName && !protagonist.toLowerCase().includes(protagonistName.toLowerCase())) {
      protagonist = `${protagonistName}, ${protagonist}`;
    }
    if (!protagonistKeyNoun) {
      const nounMatch = protagonist.match(
        /\b(rabbit|bunny|fox|bear|squirrel|mouse|owl|duck|cat|dog|frog|turtle|hedgehog|raccoon|explorer|astronaut|pilot|scout|survivor|wanderer|developer|engineer|founder|architect|chef|traveler|cyclist|runner|artist|driver|child|girl|boy)\b/i
      );
      protagonistKeyNoun = nounMatch?.[1]?.toLowerCase() || (protagonistName ? protagonistName.toLowerCase() : '');
    }
  } else if (protagonistName) {
    protagonist = outfitLock
      ? `${protagonistName}, lone explorer in a ${outfitLock}`
      : `${protagonistName}, lone explorer`;
    protagonistKeyNoun = 'explorer';
  }

  // Build strict verbatim canonical character + outfit token
  let canonicalCharacterToken = stripCollageAndTextTriggers(
    String(llm.canonical_character_token || '').trim()
  );
  if (!canonicalCharacterToken && protagonist) {
    if (outfitLock && !protagonist.toLowerCase().includes(outfitLock.toLowerCase().slice(0, 14))) {
      canonicalCharacterToken = `${protagonist} in a ${outfitLock}`;
    } else {
      canonicalCharacterToken = protagonist;
    }
  }
  if (canonicalCharacterToken) {
    canonicalCharacterToken = canonicalCharacterToken
      .replace(/\s+/g, ' ')
      .split(/\s+/)
      .slice(0, 20)
      .join(' ')
      .trim();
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

  const colorGradeLock =
    stripCollageAndTextTriggers(String(llm.color_grade_lock || '').trim()) ||
    (params.globalStyle.is_dark_night_mood
      ? 'consistent deep slate and warm ochre color grade'
      : 'consistent warm natural full color grade');

  return {
    protagonist,
    protagonistName: protagonistName || undefined,
    protagonistKeyNoun,
    outfit_lock: outfitLock || undefined,
    canonical_character_token: canonicalCharacterToken || undefined,
    primary_vehicle: rawVehicle,
    vehicleFamily,
    setting,
    color_grade_lock: colorGradeLock,
    canonical_visual_style: canonicalStyle,
    is_stylized_fiction: styleResolved.is_stylized_fiction,
    is_narrative_fiction: isNarrativeFiction,
    medium_noun: styleResolved.medium_noun,
  };
}

/**
 * Strips collage/grid/multi-panel/text-banner triggers, accidental monochrome switches,
 * AND quoted sign strings before building any prompt sent to image generators so diffusion
 * models never render comic panels, moodboards, newspapers, posters, B&W drift, or garbled signage.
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
      /\b(?:no\s+)?(?:collage|collages|montage|storyboard|storyboards|sequence|multiple\s+(?:panels|frames|shots|views|characters)|multiple|newspaper|newspapers|posters|poster|signs|signage|billboard|billboards|split[\s-]?screen|tiled\s+panels|grid|moodboard|mosaic|sticker\s+overlay|stickers|floating\s+logo|logos|watermark|watermarks|comic\s+strip|comic\s+panels|garbled\s+text|words|letters|black[\s-]?and[\s-]?white|b&w|monochrome|grayscale|greyscale)\b/gi,
      ' '
    )
    .replace(/\b(?:beat|stage)\s*\d+\b/gi, ' ')
    .replace(/\s*[,;]+\s*[,;]+/g, ',')
    .replace(/\s+/g, ' ')
    .replace(/^[\s,;.:-]+|[\s,;.:-]+$/g, '')
    .trim();
}

/**
 * Rewrites known AI image-breaker visual phrases (visor mirror reflections that cause double-helmet
 * ghosts, extreme macro gloved hands gripping rock that cause deformed/fused fingers) into clean,
 * readable cinematic alternatives.
 */
export function rewriteAiBreakerVisualPhrases(rawText: string): {
  text: string;
  wasRewritten: boolean;
} {
  if (!rawText) return { text: '', wasRewritten: false };
  let out = String(rawText);
  let wasRewritten = false;

  const visorReflectionRegex =
    /\b(?:(?:extreme\s+)?close[\s-]?up\s+of\s+)?(?:a\s+|her\s+|his\s+|the\s+)?(?:mirror\s+|mirrored\s+)?(?:reflections?\s+(?:in|inside|on|across)\s+(?:her\s+|his\s+|the\s+|a\s+)?(?:helmet\s+|dark\s+)?(?:visor|glass|helmet|faceplate)|(?:helmet\s+)?visor\s+(?:reflecting|mirroring)\s+[^,.]*)/gi;
  if (visorReflectionRegex.test(out)) {
    out = out.replace(
      visorReflectionRegex,
      'over-the-shoulder view looking toward a softly glowing beacon ahead'
    );
    wasRewritten = true;
  }

  const macroHandGripRegex =
    /\b(?:(?:extreme\s+)?(?:macro|close[\s-]?up)\s+(?:shot\s+)?(?:of\s+|on\s+)?)?(?:a\s+|her\s+|his\s+|the\s+)?(?:gloved\s+)?(?:hands?|fingers?)\s+(?:gripping|clutching|grabbing|clawing|scraping|pressing\s+against)\s+(?:dark\s+|jagged\s+|rough\s+|wet\s+)?(?:rock|stone|cliff|ledge|metal|ridge|ground)[^,.]*/gi;
  if (macroHandGripRegex.test(out)) {
    out = out.replace(
      macroHandGripRegex,
      'medium shot checking a softly glowing wrist light beside dark rocky terrain'
    );
    wasRewritten = true;
  }

  return {
    text: out.replace(/\s+/g, ' ').replace(/\s+,/g, ',').trim(),
    wasRewritten,
  };
}

/**
 * Ensures literal color/light cues mentioned in narration (e.g. "blue pulse", "amber glow",
 * "red beacon") appear explicitly in the matching scene visual prompt.
 */
export function syncNarrationColorCuesToVisualPrompt(
  narration: string,
  visualText: string
): string {
  const nLow = (narration || '').toLowerCase();
  const vLow = (visualText || '').toLowerCase();
  if (!nLow) return visualText;

  if (
    /\b(?:blue|cyan|azure)\s+(?:pulse|glow|beacon|light|flash|beam|signal)\b/.test(nLow) &&
    !/\b(?:cyan|blue)\b/.test(vLow)
  ) {
    return `${visualText}, soft glowing cyan-blue light pulsing against dark rock`.replace(/^,\s*/, '');
  }
  if (
    /\b(?:amber|gold|golden|orange)\s+(?:pulse|glow|beacon|light|flash|beam|signal)\b/.test(nLow) &&
    !/\b(?:amber|gold|golden|orange)\b/.test(vLow)
  ) {
    return `${visualText}, soft glowing warm amber light`.replace(/^,\s*/, '');
  }
  if (
    /\b(?:red|crimson|scarlet)\s+(?:pulse|glow|beacon|light|flash|warning|signal)\b/.test(nLow) &&
    !/\b(?:red|crimson|scarlet)\b/.test(vLow)
  ) {
    return `${visualText}, soft pulsing crimson-red beacon light`.replace(/^,\s*/, '');
  }
  if (
    /\b(?:green|emerald)\s+(?:pulse|glow|beacon|light|flash|signal)\b/.test(nLow) &&
    !/\b(?:green|emerald)\b/.test(vLow)
  ) {
    return `${visualText}, soft glowing emerald-green light`.replace(/^,\s*/, '');
  }
  return visualText;
}

/**
 * Rewrites ANY visual description into ONE concise, clean continuous camera shot (<= 60 words)
 * matching `[shot framing + verbatim character/outfit token + composition safeguard + single concrete action + setting + locked color grade + one art style]`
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
  narration?: string;
  storyBible?: StoryBible | null;
  globalStyle?: GlobalStyleBible | null;
  maxWords?: number;
}): string {
  const bible = params.storyBible;
  const maxWords = Math.max(24, Math.min(60, params.maxWords ?? 58));
  const framing =
    stripCollageAndTextTriggers(params.shotFraming || '') || 'Medium wide eye-level shot';

  const canonicalHeroToken = (
    bible?.canonical_character_token ||
    bible?.protagonist ||
    ''
  ).trim();
  let subjectPart = stripCollageAndTextTriggers(params.subject || '');
  if (canonicalHeroToken) {
    const heroPrefix =
      /^one\s+/i.test(canonicalHeroToken) ? `exactly ${canonicalHeroToken}` : canonicalHeroToken;
    const keyToken = (bible?.protagonistName || bible?.protagonistKeyNoun || '').toLowerCase();
    if (!subjectPart) {
      subjectPart = heroPrefix;
    } else if (
      !subjectPart.toLowerCase().includes(canonicalHeroToken.toLowerCase().slice(0, 16)) &&
      (!keyToken || !subjectPart.toLowerCase().includes(keyToken) || Boolean(bible?.outfit_lock))
    ) {
      subjectPart = heroPrefix;
    } else if (/^one\s+/i.test(subjectPart)) {
      subjectPart = `exactly ${subjectPart}`;
    }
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

  // Composition & anatomy safeguards matched to shot framing
  const isCloseUp = /\b(close[\s-]?up|portrait|tight)\b/i.test(framing);
  const hasHelmet = /\b(helmet|visor|spacesuit|astronaut)\b/i.test(
    `${subjectPart} ${bible?.outfit_lock || ''}`
  );
  const hasHumanHero = Boolean(
    canonicalHeroToken &&
      !bible?.is_stylized_fiction &&
      bible?.vehicleFamily === 'none'
  );
  const compositionSafeguard = isCloseUp
    ? hasHelmet
      ? 'centered portrait, full helmet and face inside frame with generous headroom'
      : hasHumanHero
      ? 'centered portrait, full head and face inside frame with generous headroom'
      : ''
    : hasHumanHero
    ? 'standing firmly on ground, full body visible, realistic human proportions'
    : '';

  const rawActionSource = rewriteAiBreakerVisualPhrases(
    params.action || params.rawDescription || ''
  ).text;
  let actionPart = stripCollageAndTextTriggers(rawActionSource)
    .replace(/^(?:medium|wide|close-up|low-angle|high-angle|over-the-shoulder)\s+(?:wide\s+)?(?:shot|view|angle|framing)\s+(?:of\s+)?/i, '')
    .trim();
  if (bible?.protagonistKeyNoun && actionPart.toLowerCase().includes(bible.protagonistKeyNoun)) {
    actionPart = actionPart
      .replace(new RegExp(`\\b(?:exactly\\s+)?(?:one|a|the)?\\s*(?:[a-z]+\\s+){0,3}${bible.protagonistKeyNoun}\\b`, 'gi'), '')
      .replace(/\s+/g, ' ')
      .trim();
  }
  if (params.narration) {
    actionPart = syncNarrationColorCuesToVisualPrompt(params.narration, actionPart);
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
    .slice(0, 7)
    .join(' ');

  const lightingPart = (
    stripCollageAndTextTriggers(params.lighting || '') ||
    bible?.color_grade_lock ||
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
    .slice(0, 9)
    .join(' ');

  const medium =
    bible?.medium_noun ||
    (bible?.is_stylized_fiction ? '3D animated film still' : 'photograph');
  const suffix = `single unified full-frame ${medium}, one coherent scene, clean negative space`;

  const lead = subjectPart ? `${framing} of ${subjectPart}` : framing;
  const requiredParts = [lead, compositionSafeguard, suffix].filter(Boolean);
  const requiredWords = requiredParts.join(', ').split(/\s+/).filter(Boolean).length;
  const remainingBudget = Math.max(4, maxWords - requiredWords);

  // Allocate remaining word budget cleanly across action, lighting/color, setting, and art style
  // so verbatim hero outfit + composition safeguard + single-frame suffix are NEVER clipped
  const actionBudget = Math.max(4, Math.min(12, Math.floor(remainingBudget * 0.45)));
  const lightBudget = Math.max(2, Math.min(6, Math.floor(remainingBudget * 0.2)));
  const styleBudget = Math.max(2, Math.min(7, Math.floor(remainingBudget * 0.2)));
  const settingBudget = Math.max(0, remainingBudget - actionBudget - lightBudget - styleBudget);

  const trimmedAction = actionPart.split(/\s+/).filter(Boolean).slice(0, actionBudget).join(' ');
  const trimmedSetting =
    settingBudget >= 2
      ? settingPart.split(/\s+/).filter(Boolean).slice(0, settingBudget).join(' ')
      : '';
  const trimmedLighting = lightingPart.split(/\s+/).filter(Boolean).slice(0, lightBudget).join(' ');
  const trimmedArtStyle = artStylePart.split(/\s+/).filter(Boolean).slice(0, styleBudget).join(' ');

  const assembled = [
    `${lead} ${trimmedAction}`.replace(/\s+/g, ' ').trim(),
    compositionSafeguard,
    trimmedSetting,
    trimmedLighting,
    trimmedArtStyle,
    suffix,
  ]
    .map((p) => p.replace(/[,;.\s]+$/, '').trim())
    .filter(Boolean)
    .join(', ');

  return assembled.split(/\s+/).slice(0, maxWords).join(' ').replace(/[,;:\s]+$/, '').trim();
}

/**
 * Strips extra adjectives/clutter when a visual failed the collage/overlay QA gate,
 * leaving only `[framing + locked core subject/outfit + simple action + background + style]` for retry.
 */
export function simplifyVisualPromptForRetry(params: {
  rawPrompt: string;
  storyBible?: StoryBible | null;
  globalStyle?: GlobalStyleBible | null;
}): string {
  const cleaned = stripCollageAndTextTriggers(rewriteAiBreakerVisualPhrases(params.rawPrompt).text);
  const bible = params.storyBible;
  const medium =
    bible?.medium_noun ||
    (bible?.is_stylized_fiction ? '3D animated film still' : 'photograph');

  const heroToken = bible?.canonical_character_token || bible?.protagonist;
  if (heroToken) {
    const heroLead = /^one\s+/i.test(heroToken) ? `exactly ${heroToken}` : heroToken;
    const vehicleClause =
      bible?.primary_vehicle && bible.primary_vehicle !== 'none'
        ? ` in only one ${bible.primary_vehicle.replace(/^(?:one|only one)\s+/i, '')}`
        : '';
    const standingClause =
      !bible?.is_stylized_fiction && bible?.vehicleFamily === 'none'
        ? ', standing firmly on ground, full body visible'
        : '';
    return `Medium shot of ${heroLead}${vehicleClause}${standingClause} in uncluttered ${(bible?.setting || 'open setting').split(/\s+/).slice(0, 4).join(' ')}, ${(bible?.canonical_visual_style || 'clean film still').split(/\s+/).slice(0, 5).join(' ')}, single unified full-frame ${medium}, one coherent scene`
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
 * 1) Kills productivity/self-help quote bleed in fiction mode, introduces protagonist's name in Scene 1,
 *    fixes awkward phrasing ("alone silhouette", "alone ... lone"), and caps recurring motifs ("heartbeat", "breath") to <= 1 per video.
 * 2) Rejects & repairs contradicting vehicle nouns (e.g., bike/handlebars when primary_vehicle is convertible car).
 * 3) Rejects & repairs duplicate consecutive scene actions/verbs (e.g., saluting twice in a row).
 * 4) Rewrites AI-breaker visual phrases (visor mirror reflection, macro gripping hands), syncs literal color cues
 *    from narration ("blue pulse" -> glowing cyan-blue light), injects the verbatim hero outfit token + anatomy safeguards,
 *    and enforces cohesive full-color single-shot framing <= 60 words.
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
  const isFictionMode = Boolean(
    storyBible.is_narrative_fiction || storyBible.is_stylized_fiction
  );

  // Detect protagonist name from storyBible OR later scenes (in case LLM introduced it late in Scene 7)
  let resolvedHeroName = storyBible.protagonistName || '';
  if (!resolvedHeroName) {
    for (const sc of params.scenes) {
      const found = extractProtagonistNameFromText(sc.narration);
      if (found) {
        resolvedHeroName = found;
        break;
      }
    }
  }

  const shotAngles = [
    'Medium wide eye-level shot',
    'Over-the-shoulder tracking shot',
    'Low-angle three-quarter shot',
    'Wide scenic establishing shot',
    'Close-up centered portrait',
    'Medium side profile shot',
  ];

  let prevActionSig: { verb: string | null; tokens: Set<string> } | null = null;
  const motifCounts: Record<'heartbeat' | 'breath', number> = {
    heartbeat: 0,
    breath: 0,
  };

  const repairedScenes = params.scenes.map((scene, idx) => {
    let narration = scene.narration;
    let visualDesc = scene.visualDescription || scene.visual_prompt;

    // 0a. Kill productivity/self-help quote bleed in fiction mode + fix grammar/repetition
    const repFix = detectAndFixNarrationRepetitionAndGrammar(narration);
    if (repFix.hadIssues) {
      narration = repFix.text;
      repairsMade.push(`Scene ${scene.sceneNumber}: ${repFix.issues.join(' ')}`);
    }
    if (isFictionMode && BANNED_PRODUCTIVITY_QUOTE_REGEX.test(narration)) {
      const fixedStory = repairOrRegenerateSceneNarration({
        rawNarration: narration,
        sceneNumber: scene.sceneNumber,
        totalScenes: params.scenes.length,
        topicTitle: storyBible.setting,
        storyBible: {
          ...storyBible,
          protagonistName: resolvedHeroName || storyBible.protagonistName,
        },
      });
      narration = fixedStory.narration;
      repairsMade.push(
        `Scene ${scene.sceneNumber}: replaced productivity/self-help quote bleed with story-grounded narration.`
      );
    }

    // 0b. Introduce protagonist's name in Scene 1 if known from storyBible or later scenes
    if (
      idx === 0 &&
      resolvedHeroName &&
      !new RegExp(`\\b${resolvedHeroName}\\b`, 'i').test(narration)
    ) {
      const genericHeroRegex =
        /\b(?:the\s+(?:lone\s+)?(?:explorer|pilot|salvage\s+pilot|astronaut|traveler|wanderer|survivor|figure)|a\s+lone\s+(?:explorer|pilot|figure|silhouette)|she|he)\b/i;
      if (genericHeroRegex.test(narration)) {
        narration = narration.replace(genericHeroRegex, resolvedHeroName);
      } else {
        narration = `${resolvedHeroName} moves ahead. ${narration}`
          .replace(/\s+/g, ' ')
          .trim();
      }
      repairsMade.push(
        `Scene 1: introduced protagonist "${resolvedHeroName}" in the opening beat.`
      );
    }

    // 0c. Cap recurring poetic motifs ("heartbeat", "breath") to at most once per video
    for (const motif of CAPPED_MOTIF_SPECS) {
      if (motif.regex.test(narration)) {
        motif.regex.lastIndex = 0;
        if (motifCounts[motif.key] >= 1) {
          const replacement =
            motif.replacements[(motifCounts[motif.key] - 1) % motif.replacements.length];
          narration = narration.replace(motif.regex, replacement);
          repairsMade.push(
            `Scene ${scene.sceneNumber}: capped repeated motif "${motif.key}" (replaced with "${replacement}").`
          );
        }
        motifCounts[motif.key] += 1;
      }
      motif.regex.lastIndex = 0;
    }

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
        narration = isFictionMode
          ? repairOrRegenerateSceneNarration({
              rawNarration: '',
              sceneNumber: scene.sceneNumber,
              totalScenes: params.scenes.length,
              topicTitle: storyBible.setting,
              storyBible,
            }).narration
          : freshBeat.narration;
      }
      repairsMade.push(
        `Scene ${scene.sceneNumber}: replaced duplicate consecutive beat action ("${curSig.verb || 'repeated action'}").`
      );
    }

    prevActionSig = extractCoreActionSignature(`${narration} ${visualDesc}`);

    // 3. Rewrite AI-breaker visual phrases (visor mirror reflection, macro gripping hands)
    //    and sync literal color cues from narration ("blue pulse" -> cyan-blue pulsing light)
    const aiBreakerFix = rewriteAiBreakerVisualPhrases(visualDesc);
    if (aiBreakerFix.wasRewritten) {
      visualDesc = aiBreakerFix.text;
      repairsMade.push(
        `Scene ${scene.sceneNumber}: replaced AI-breaker visual phrase (visor reflection / macro hand grip) with readable cinematic alternative.`
      );
    }
    const colorSyncedDesc = syncNarrationColorCuesToVisualPrompt(narration, visualDesc);

    // 4. Build crisp single-shot <=60-word prompt with locked verbatim character/outfit token,
    //    composition safeguards, consistent color grade, and zero collage/text/B&W triggers
    const heroSubject =
      storyBible.canonical_character_token ||
      (storyBible.protagonist ? `exactly ${storyBible.protagonist}` : undefined);
    const singleShotPrompt = buildSingleShotVisualPrompt({
      shotFraming: shotAngles[idx % shotAngles.length],
      subject: heroSubject,
      action: stripCollageAndTextTriggers(colorSyncedDesc)
        .split(/\s+/)
        .slice(0, 14)
        .join(' '),
      setting: storyBible.setting,
      lighting:
        scene.must_match_lighting ||
        storyBible.color_grade_lock ||
        (globalStyle.is_dark_night_mood ? 'warm practical night light' : 'soft natural daylight'),
      artStyle: storyBible.canonical_visual_style,
      rawDescription: colorSyncedDesc,
      narration,
      storyBible,
      globalStyle,
    });

    return {
      ...scene,
      narration,
      visual_prompt: singleShotPrompt,
      negative_prompt: ANTI_COLLAGE_NEGATIVE_PROMPT,
      visualDescription: stripCollageAndTextTriggers(colorSyncedDesc) || singleShotPrompt,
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
