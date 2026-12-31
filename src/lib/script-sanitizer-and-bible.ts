export type PlannerGenreMode =
  | 'narrative_fiction'
  | 'stylized_animation'
  | 'documentary_explainer'
  | 'cinematic_essay';

export type MediaStrategy = 'ai_only' | 'stock_plus_ai' | 'stock_only';

export type ShotType =
  | 'establishing'
  | 'subject_closeup'
  | 'subject_medium'
  | 'detail_insert'
  | 'action_wide';

export const VALID_SHOT_TYPES: readonly ShotType[] = [
  'establishing',
  'subject_closeup',
  'subject_medium',
  'detail_insert',
  'action_wide',
] as const;

export interface EntityBibleEntry {
  id: string;
  name: string;
  /** Strictly capped at <= 12 concrete visual words */
  visual_lock: string;
}

export interface GenreAndMediaStrategy {
  mode: PlannerGenreMode;
  media_strategy: MediaStrategy;
  isFictionMode: boolean;
  reason: string;
}

export interface GlobalStyleBible {
  time_of_day: string;
  palette: string;
  setting_world: string;
  camera_style: string;
  negative_rules: string;
  is_dark_night_mood: boolean;
  is_stylized_fiction?: boolean;
  canonical_visual_style?: string;
  mode?: PlannerGenreMode;
  media_strategy?: MediaStrategy;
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
  mode: PlannerGenreMode;
  media_strategy: MediaStrategy;
  entities: EntityBibleEntry[];
  protagonist: string;
  protagonistName?: string | null;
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
  shot_type: ShotType;
  entities_in_shot: string[];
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
  'a', 'an', 'the', 'and', 'or', 'but', 'so', 'yet', 'for', 'nor', 'of', 'in', 'on', 'at', 'to',
  'from', 'by', 'with', 'without', 'into', 'onto', 'through', 'during', 'while', 'because',
  'since', 'if', 'when', 'where', 'that', 'which', 'who', 'whom', 'whose', 'as', 'than', 'is',
  'are', 'was', 'were', 'my', 'your', 'our', 'their', 'his', 'her', 'its', 'this', 'these',
  'those',
]);

const SUBTITLE_CLAUSE_START_WORDS = new Set([
  'and', 'but', 'or', 'so', 'yet', 'when', 'while', 'where', 'until', 'before', 'after',
  'because', 'since', 'if', 'that', 'which', 'in', 'on', 'at', 'to', 'for', 'from', 'with',
  'without', 'into', 'onto', 'through', 'across', 'under', 'over', 'around', 'against',
  'inside', 'behind', 'beneath',
]);

const BANNED_TRAILING_FILLER_ADVERBS = new Set([
  'deeply',
  'silently',
  'brightly',
  'softly',
  'still',
  'above',
  'tonight',
  'today',
  'daily',
  'steadily',
]);

const TRAILING_ADVERB_UNSAFE_PREDECESSORS = new Set([
  ...Array.from(HANGING_END_WORDS),
  'be', 'been', 'being', 'become', 'becomes', 'became', 'stay', 'stays', 'stayed', 'feel',
  'feels', 'felt', 'seem', 'seems', 'seemed', 'appear', 'appears', 'rise', 'rises', 'look',
  'looks', 'wait',
]);

const BANNED_NARRATION_META_REGEX =
  /\b(?:the camera|camera pulls|camera pans|camera zooms|pulls away|morphs into|warm amber|deep navy|navy|final loop|frame|scene|visual|visuals|dolly in|rack focus|zoompan|lighting lock|global style|stock footage|shot type|close-up shot|wide shot|cut to|fade in|fade out)\b/i;

const BANNED_MICRO_ACTION_REGEX =
  /\b(?:smiles warmly|pulses with hope|tears of joy|frowns at the screen|nods approvingly|winks knowingly)\b/i;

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
  'your', 'ours', 'hers', 'about', 'after', 'before', 'between', 'through', 'every',
  'across', 'around', 'against', 'without', 'within', 'during', 'behind', 'beneath',
  'above', 'below', 'until', 'since', 'because', 'other', 'first', 'never', 'always',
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

const STOCK_STOP_WORDS = new Set([
  'a', 'an', 'the', 'and', 'or', 'but', 'with', 'from', 'into', 'onto', 'over', 'under',
  'through', 'during', 'for', 'this', 'that', 'these', 'those', 'very', 'really', 'just',
  'subtle', 'cinematic', 'editorial', 'filmable', 'framing', 'frame', 'shot', 'shots',
  'angle', 'camera', 'movement', 'dolly', 'orbital', 'tracking', 'crane', 'ascending',
  'zoom', 'macro', 'rack', 'focus', 'lighting', 'light', 'shadows', 'highlights', 'aspect',
  'ratio', 'vertical', 'portrait', 'landscape', 'scene', 'beat', 'style', 'visual',
  'composition', 'palette', 'negative', 'avoid', 'no', 'not', 'never', 'leica', '35mm',
  'anamorphic', 'shallow', 'depth', 'field', 'high', 'contrast', 'detail', 'morphs',
  'pulls', 'amber', 'navy', 'loop', 'bright', 'daylight', 'beige', 'single', 'unified',
  'continuous', 'full', 'clean',
]);

export const ANTI_COLLAGE_NEGATIVE_PROMPT =
  'stacked bodies, two people stacked vertically, floating person, double head, headless, claymation, low-poly 3D, Sims, plastic skin, blurry, out of focus, deformed hands, collage, grid, text, unrelated text, watermark, split screen, tiled panels, duplicate characters, duplicate person, extra limbs, cropped face, floating torso, missing legs, amputated, fused fingers, black and white, monochrome, style drift';

// Generic medium/genre classification patterns (zero hardcoded character or story specifics)
const STYLIZED_ANIMATION_MEDIUM_REGEX =
  /\b(3d\s+animat\w*|2d\s+animat\w*|animat(?:ed|ion)|anime|manga|cartoon|storybook|fable|pixar|ghibli|disney|claymation|stop[\s-]?motion|paper[\s-]?cut|papercraft|cel[\s-]?shaded|watercolor|gouache|illustrated|illustration|picture\s+book|hand[\s-]?drawn|painterly|low[\s-]?poly|comic\s+art|whimsical|talking\s+animal|mascot|plush|fantasy\s+creature|dragon|fairy|gnome|elf)\b/i;

const NARRATIVE_FICTION_GENRE_REGEX =
  /\b(short\s+film|story\s+about|follows\s+a|discovers\s+a|sci[\s-]?fi|science\s+fiction|fantasy|cyberpunk|steampunk|dystopian|post[\s-]?apocalyptic|exoplanet|starship|alien|spacesuit|astronaut|magic|wizard|sorcerer|kingdom|quest|mystery|detective|thriller|horror|ghost|haunted|noir\s+story|survivor|odyssey|fictional|novel|tale\s+of|legend\s+of|time\s+travel|parallel\s+world|myth|protagonist)\b/i;

const DOCUMENTARY_EXPLAINER_GENRE_REGEX =
  /\b(how\s+(?:does|do|did|to|it|they)|why\s+(?:does|do|did|is|are)|explained|explainer|documentary|science\s+of|history\s+of|engineering|architecture|technology|biology|physics|chemistry|economics|finance|anatomy|geology|marine|wildlife|nature|renewable|energy|turbine|bridge|concrete|infrastructure|tutorial|breakdown|step[\s-]?by[\s-]?step|facts?\s+about|deep\s+dive|case\s+study|mini[\s-]?doc|behind\s+the\s+scenes)\b/i;

const COMMON_NON_NAME_CAPS = new Set([
  'The', 'In', 'On', 'At', 'An', 'As', 'By', 'To', 'For', 'Of', 'And', 'But', 'Or', 'How', 'Why',
  'What', 'When', 'Where', 'Who', 'Create', 'Make', 'Generate', 'Write', 'Build', 'Scene', 'City',
  'Time', 'Night', 'Late', 'One', 'Two', 'Three', 'Short', 'Vertical', 'Film', 'Story', 'Chapter',
  'Blue', 'Red', 'Yellow', 'Green', 'Dark', 'Light', 'Moody', 'Cinematic', 'Sci', 'Fi', 'Style',
  'Focus', 'Deep', 'Sunny', 'Modern', 'Ancient', 'Secret', 'Inside', 'Behind', 'Documentary',
  'Explainer', 'Animated', 'Animation', 'Cartoon', 'Watercolor', 'Essay', 'Portrait', 'Journey',
]);

const VEHICLE_CONFLICT_LEXICON: Record<VehicleFamily, RegExp> = {
  car: /\b(bike|bikes|bicycle|bicycles|tricycle|unicycle|handlebars|kickstand|bicycle bell|bike lane|motorcycle|motorbike|scooter|pedaling)\b/i,
  bike: /\b(sedan|coupe|roadster|steering wheel|car door|car hood|windshield|glovebox|dashboard)\b/i,
  motorcycle: /\b(sedan|bicycle|tricycle|steering wheel|car door)\b/i,
  train: /\b(bicycle|handlebars|motorcycle|sailboat)\b/i,
  boat: /\b(bicycle|handlebars|steering wheel|asphalt|highway)\b/i,
  aircraft: /\b(bicycle|handlebars|subway|train track)\b/i,
  none: /$^/,
};

const CAR_VEHICLE_REGEX =
  /\b(?:(?:vintage|classic|shiny|tiny|small|old|open[\s-]?top|red|blue|yellow|green|white|black|silver|electric|compact|sports)\s+){0,3}(?:[a-z]{4,14}\s+)?(?:sedan|coupe|roadster|hatchback|truck|jeep|taxi|van|car)\b/i;

const BIKE_VEHICLE_REGEX =
  /\b(?:vintage\s+|small\s+|red\s+|blue\s+|yellow\s+){0,2}(?:bicycle|tricycle|unicycle|bike)\b/i;

const MOTO_VEHICLE_REGEX =
  /\b(?:vintage\s+|small\s+|red\s+|blue\s+){0,2}(?:motorcycle|motorbike|vespa|scooter|moped)\b/i;

const BOAT_VEHICLE_REGEX =
  /\b(?:wooden\s+|small\s+|old\s+|fishing\s+|sailing\s+|steam\s+){0,2}(?:sailboat|trawler|schooner|ferry|boat|ship|vessel|yacht|kayak|canoe)\b/i;

const TRAIN_VEHICLE_REGEX =
  /\b(?:steam\s+|freight\s+|commuter\s+|high[\s-]?speed\s+|vintage\s+){0,2}(?:locomotive|train|tram|streetcar)\b/i;

const AIRCRAFT_VEHICLE_REGEX =
  /\b(?:biplane|glider|airship|zeppelin|helicopter|seaplane|aircraft|airplane|jet|starship|spacecraft)\b/i;

/**
 * Stage 1 — Universal Genre & Media Strategy Classifier.
 * Classifies ANY user prompt into one of 4 production modes and locks the corresponding
 * `media_strategy` (`ai_only` for fiction/animation/sci-fi/fantasy — NEVER mixing stock footage).
 */
export function classifyPromptGenreAndMediaStrategy(params: {
  prompt: string;
  title?: string;
  visualStyle?: string;
  llmMode?: string | null;
  llmMediaStrategy?: string | null;
}): GenreAndMediaStrategy {
  const combined = `${params.prompt || ''} ${params.title || ''} ${params.visualStyle || ''}`.trim();
  // Negated "fictional protagonist/character" clauses describe what to avoid, not a fiction genre.
  const classificationText = combined.replace(
    /\b(?:do not|don't|never|no)\s+(?:(?:invent|include|use|create|add)\s+)?(?:a\s+)?fictional\s+(?:protagonist|character|narrator|person)\b/gi,
    ' '
  );
  const genreText = `${params.prompt || ''} ${params.title || ''}`;
  const isStylizedAnim = STYLIZED_ANIMATION_MEDIUM_REGEX.test(genreText);
  const isNarrativeFiction = NARRATIVE_FICTION_GENRE_REGEX.test(classificationText);
  const isDocExplainer = DOCUMENTARY_EXPLAINER_GENRE_REGEX.test(classificationText);
  const hasExplicitDocumentaryIntent = /\b(documentary|explainer|history of|science of|case study|deep dive|mini[\s-]?doc)\b/i.test(classificationText);
  const hasExplicitFictionIntent = /\b(science[\s-]?fiction|sci[\s-]?fi|fiction(?:al)?|fantasy|novel|short story|tale of|time travel|parallel world)\b/i.test(classificationText);
  const hasExplicitNonFictionIntent = /\b(devotional|motivation(?:al)?|lifestyle|business|news|essay|real[\s-]?world|non[\s-]?fiction|biography|memoir|sermon|reflection)\b/i.test(classificationText);

  let mode: PlannerGenreMode;
  if (hasExplicitDocumentaryIntent && isDocExplainer) {
    mode = 'documentary_explainer';
  } else if (hasExplicitNonFictionIntent && !hasExplicitFictionIntent) {
    mode = 'cinematic_essay';
  } else if (isStylizedAnim) {
    mode = 'stylized_animation';
  } else if (hasExplicitFictionIntent) {
    mode = 'narrative_fiction';
  } else if (hasExplicitNonFictionIntent) {
    mode = 'cinematic_essay';
  } else if (isDocExplainer) {
    mode = 'documentary_explainer';
  } else if (isNarrativeFiction) {
    mode = 'narrative_fiction';
  } else {
    mode = 'cinematic_essay';
  }

  let mediaStrategy: MediaStrategy;
  if (mode === 'stylized_animation' || mode === 'narrative_fiction') {
    // Hard platform invariant: fiction/animation/sci-fi/fantasy NEVER mix stock footage
    mediaStrategy = 'ai_only';
  } else {
    // Stock video can complement a locked photographic still style; stock photos are disabled.
    mediaStrategy = 'stock_plus_ai';
  }

  const reason =
    mode === 'stylized_animation'
      ? 'Stylized/animated art medium detected -> locked to ai_only cohesive generation.'
      : mode === 'narrative_fiction'
      ? 'Narrative fiction/world-building prompt detected -> locked to ai_only continuity.'
      : mode === 'documentary_explainer'
      ? `Real-world documentary/explainer prompt detected -> ${mediaStrategy}.`
      : `Cinematic essay/editorial prompt detected -> ${mediaStrategy}.`;

  return {
    mode,
    media_strategy: mediaStrategy,
    isFictionMode: mode === 'narrative_fiction' || mode === 'stylized_animation',
    reason,
  };
}

/**
 * Normalizes any entity `visual_lock` string to <= 12 concrete, clean visual words.
 */
export function normalizeEntityVisualLock(rawLock: string, maxWords = 12): string {
  const cleaned = stripCollageAndTextTriggers(String(rawLock || ''))
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return '';
  return cleaned
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, Math.max(1, Math.min(12, maxWords)))
    .join(' ')
    .replace(/[,;:\s]+$/, '')
    .trim();
}

export function normalizeShotType(raw: unknown, fallback: ShotType = 'subject_medium'): ShotType {
  const s = String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_');
  if (s === 'establishing' || s === 'wide_establishing' || s === 'environment') return 'establishing';
  if (s === 'subject_closeup' || s === 'closeup' || s === 'close_up' || s === 'portrait') {
    return 'subject_closeup';
  }
  if (s === 'subject_medium' || s === 'medium' || s === 'medium_shot') return 'subject_medium';
  if (s === 'detail_insert' || s === 'insert' || s === 'detail' || s === 'macro_detail') {
    return 'detail_insert';
  }
  if (s === 'action_wide' || s === 'wide' || s === 'action') return 'action_wide';
  return fallback;
}

export function shotTypeToFramingLabel(shotType: ShotType): string {
  switch (shotType) {
    case 'establishing':
      return 'Wide atmospheric establishing shot';
    case 'subject_closeup':
      return 'Centered close-up portrait with generous headroom';
    case 'subject_medium':
      return 'Medium eye-level shot';
    case 'detail_insert':
      return 'Focused tactile detail insert shot';
    case 'action_wide':
      return 'Dynamic wide action shot';
  }
}

/**
 * Stage 2 Shot Plan Diversity Enforcer:
 * - Guarantees every scene has a valid `shot_type` and `entities_in_shot: string[]`.
 * - Guarantees at least 20-30% of scenes are pure environment/object shots (`establishing` or
 *   `detail_insert` with `entities_in_shot: []`).
 * - Guarantees no `shot_type` repeats more than twice consecutively.
 */
export function enforceShotPlanDiversity<
  T extends {
    sceneNumber: number;
    shot_type?: ShotType | string;
    entities_in_shot?: string[];
  },
>(
  scenes: T[],
  entities: EntityBibleEntry[] = []
): {
  scenes: Array<T & { shot_type: ShotType; entities_in_shot: string[] }>;
  adjustments: string[];
} {
  const adjustments: string[] = [];
  if (scenes.length === 0) return { scenes: [], adjustments };

  const validEntityIds = new Set(entities.map((e) => e.id));
  const entityNameToId = new Map<string, string>();
  for (const e of entities) {
    entityNameToId.set(e.id.toLowerCase(), e.id);
    entityNameToId.set(e.name.toLowerCase(), e.id);
  }
  const primaryEntityId = entities[0]?.id || null;

  const defaultPattern: ShotType[] = [
    'establishing',
    'subject_medium',
    'detail_insert',
    'action_wide',
    'subject_closeup',
    'subject_medium',
    'detail_insert',
    'action_wide',
    'establishing',
    'subject_closeup',
  ];

  // Step 1: Normalize shot_type and entities_in_shot
  const normalized = scenes.map((sc, idx) => {
    const fallbackShot = defaultPattern[idx % defaultPattern.length];
    const shot_type = sc.shot_type ? normalizeShotType(sc.shot_type, fallbackShot) : fallbackShot;

    let entities_in_shot: string[] = [];
    if (Array.isArray(sc.entities_in_shot)) {
      entities_in_shot = sc.entities_in_shot
        .map((ref) => {
          const cleanRef = String(ref || '').trim();
          if (!cleanRef) return '';
          if (validEntityIds.has(cleanRef)) return cleanRef;
          return entityNameToId.get(cleanRef.toLowerCase()) || cleanRef;
        })
        .filter(Boolean);
    } else if (
      primaryEntityId &&
      shot_type !== 'establishing' &&
      shot_type !== 'detail_insert'
    ) {
      entities_in_shot = [primaryEntityId];
    }

    return {
      ...sc,
      shot_type,
      entities_in_shot: Array.from(new Set(entities_in_shot)),
    };
  });

  // Step 2: Ensure >= 20-30% pure environment/object shots (establishing or detail_insert with entities_in_shot: [])
  const minPureEnvShots =
    normalized.length >= 3 ? Math.max(1, Math.ceil(normalized.length * 0.30)) : 0;

  const isPureEnvOrDetail = (s: { shot_type: ShotType; entities_in_shot: string[] }) =>
    (s.shot_type === 'establishing' || s.shot_type === 'detail_insert') &&
    s.entities_in_shot.length === 0;

  let pureCount = normalized.filter(isPureEnvOrDetail).length;

  // First clear entities from existing establishing/detail_insert shots if needed
  if (pureCount < minPureEnvShots) {
    for (let i = 0; i < normalized.length && pureCount < minPureEnvShots; i++) {
      if (
        (normalized[i].shot_type === 'establishing' ||
          normalized[i].shot_type === 'detail_insert') &&
        normalized[i].entities_in_shot.length > 0
      ) {
        normalized[i].entities_in_shot = [];
        pureCount += 1;
        adjustments.push(
          `Scene ${normalized[i].sceneNumber}: cleared entities_in_shot on ${normalized[i].shot_type} shot for clean world/object breathing room.`
        );
      }
    }
  }

  // Next convert well-spaced slots (Scene 1 establishing, middle/late detail_insert) until >= 25% pure shots
  if (pureCount < minPureEnvShots) {
    const candidateIndices: number[] = [];
    if (normalized.length > 0) candidateIndices.push(0);
    const step = Math.max(2, Math.floor(normalized.length / Math.max(1, minPureEnvShots)));
    for (let i = step; i < normalized.length; i += step) {
      if (!candidateIndices.includes(i)) candidateIndices.push(i);
    }
    for (let i = 1; i < normalized.length; i++) {
      if (!candidateIndices.includes(i)) candidateIndices.push(i);
    }

    let toggleDetail = false;
    for (const idx of candidateIndices) {
      if (pureCount >= minPureEnvShots) break;
      if (isPureEnvOrDetail(normalized[idx])) continue;
      const targetShot: ShotType = idx === 0 ? 'establishing' : toggleDetail ? 'establishing' : 'detail_insert';
      toggleDetail = !toggleDetail;
      normalized[idx].shot_type = targetShot;
      normalized[idx].entities_in_shot = [];
      pureCount += 1;
      adjustments.push(
        `Scene ${normalized[idx].sceneNumber}: assigned pure ${targetShot} shot (entities_in_shot: []) to maintain natural shot diversity.`
      );
    }
  }

  // Step 3: Never repeat the same shot_type more than twice in a row
  const subjectShots: ShotType[] = ['subject_medium', 'action_wide', 'subject_closeup'];
  const envShots: ShotType[] = ['establishing', 'detail_insert'];

  for (let i = 2; i < normalized.length; i++) {
    if (
      normalized[i].shot_type === normalized[i - 1].shot_type &&
      normalized[i].shot_type === normalized[i - 2].shot_type
    ) {
      const current = normalized[i].shot_type;
      const wasPure = isPureEnvOrDetail(normalized[i]);
      const nextPool = wasPure ? envShots : subjectShots;
      const replacement =
        nextPool.find((candidate) => candidate !== current) ||
        (current === 'establishing' ? 'detail_insert' : 'action_wide');
      normalized[i].shot_type = replacement;
      if (replacement === 'establishing' || replacement === 'detail_insert') {
        normalized[i].entities_in_shot = [];
      } else if (normalized[i].entities_in_shot.length === 0 && primaryEntityId) {
        normalized[i].entities_in_shot = [primaryEntityId];
      }
      adjustments.push(
        `Scene ${normalized[i].sceneNumber}: diversified 3x repeated shot_type "${current}" -> "${replacement}".`
      );
    }
  }

  return { scenes: normalized, adjustments };
}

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

  text = text.replace(
    /\b([Aa])n\s+(?!(?:[aeiouAEIOU]|hour|honest|honor|heir)\b)([bcdfghjklmnpqrstvwxyzBCDFGHJKLMNPQRSTVWXYZ])/g,
    '$1 $2'
  );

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

/**
 * Deterministic sanitizer run immediately before TTS (and during script validation).
 * Strips brackets, parentheses, asterisks, ellipses-only cues, prefixed labels,
 * and music/SFX stage directions so ZERO cues are ever spoken aloud.
 */
export function sanitizeNarrationForTts(rawText: string): string {
  if (!rawText) return '';

  let cleaned = String(rawText)
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/\([^)]*\)/g, ' ')
    .replace(/\{[^}]*\}/g, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/\*[^*]{1,80}\*/g, ' ')
    .replace(/^(?:narrator|voiceover|vo|audio(?:\s+cue)?|music|sfx|sound|camera|visual)\s*:\s*/gim, '')
    .replace(/\b(?:sfx|music|audio\s*cue|sound\s*effect|bgm|camera\s*note)\s*:\s*[^.!?\n]+[.!?]?/gi, ' ');

  const escapedPhrases = STAGE_DIRECTION_PHRASES.map((p) =>
    p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  );
  const isolatedCueRegex = new RegExp(
    `(?:^|[,;—–-]\\s*|\\b)(?:${escapedPhrases.join('|')})(?=\\s*(?:[,;—–.!?]|$))`,
    'gi'
  );
  cleaned = cleaned.replace(isolatedCueRegex, ' ');

  cleaned = cleaned
    .replace(/\.{3,}|…/g, ' ')
    .replace(/^[\s,;—–:-]+/, '')
    .replace(/[\s,;—–:-]+$/, '')
    .replace(/\s+/g, ' ')
    .trim();

  cleaned = cleaned
    .replace(/\s+([.,!?])/g, '$1')
    .replace(/([.,!?]){2,}/g, '$1')
    .trim();

  return cleaned;
}

/**
 * Final deterministic speech pass used after the script critic and immediately before TTS.
 * Repairs known truncations, removes padding, and enforces a caller-supplied word ceiling.
 */
export function finalizeNarrationForTts(rawText: string, maxWords = 135): string {
  let text = sanitizeNarrationForTts(rawText)
    .replace(/\bin their daily\b/gi, 'in daily life')
    .replace(/\bin the daily\b/gi, 'in daily life')
    .replace(/\bin their everyday\b/gi, 'in everyday life')
    .replace(/\bin order to\b/gi, 'to')
    .replace(/\b(today|daily|steadily|for all)\s*[.!?]*$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
  text = text.replace(/[,;:—–-]+$/g, '').trim();
  const words = text.split(/\s+/).filter(Boolean);
  if (words.length > maxWords) {
    const clipped = words.slice(0, Math.max(1, maxWords)).join(' ');
    const lastSentenceEnd = Math.max(clipped.lastIndexOf('.'), clipped.lastIndexOf('!'), clipped.lastIndexOf('?'));
    text = lastSentenceEnd > clipped.length * 0.55
      ? clipped.slice(0, lastSentenceEnd + 1)
      : `${clipped.replace(/[,:;—–-]+$/, '')}.`;
  } else if (text && !/[.!?]$/.test(text)) {
    text = `${text}.`;
  }
  return text;
}

/**
 * Strips forced padded trailing adverbs ("deeply", "silently", "brightly", "softly",
 * "still", "above", "tonight") when a sentence already stands cleanly without padding.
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
 * Validates that a narration string is complete, grammatical, free of stage cues, camera/style
 * leaks, padded trailing adverbs, and (in fiction mode) productivity/self-help quote bleed.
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

// Genre-neutral deterministic fallback builders (zero hardcoded sci-fi/productivity/animal clichés)
const EXPLAINER_FALLBACK_LINES: Array<(subject: string) => string> = [
  (subject) => `${subject} works because a few quiet design choices solve the hardest constraint first.`,
  (subject) => `Look closer at ${subject.toLowerCase()}, and the underlying structure becomes clear right away.`,
  () => 'Every visible layer depends on hidden mechanics balancing pressure, timing, and overall scale.',
  () => 'Small, repeatable measurements make the real difference between fragile results and lasting reliability.',
  () => 'When surrounding conditions shift abruptly, the core system adapts instead of breaking apart.',
  () => 'Notice how each separate component connects straight to the next without wasted motion.',
  () => 'Most observers overlook that quiet middle step, yet it carries the entire weight of the process.',
  () => 'Under demanding real-world stress, simple geometry consistently outperforms complicated workarounds.',
  () => 'Once those interlocking pieces align together, the whole system operates with surprising efficiency.',
  (subject) => `That practical elegance makes ${subject.toLowerCase()} stand the test of time.`,
];

const NARRATIVE_FALLBACK_LINES: Array<(lead: string, world: string) => string> = [
  (lead, world) => `${lead} arrives in ${world} just as an unexpected detail changes everything ahead.`,
  (lead) => `${lead} studies the narrow path forward, weighing what might lie beyond the first turn.`,
  () => 'Faint clues scattered along the route hint that someone else passed through not long ago.',
  (lead) => `${lead} follows the quiet trail onward as the surrounding atmosphere begins to shift.`,
  () => 'A sudden obstacle blocks the easy way through, forcing a much more deliberate choice.',
  (lead) => `${lead} pauses beside a subtle mark, reading its meaning before taking the next step.`,
  () => 'With every measured stride forward, the true stakes of the journey come into sharper view.',
  (lead) => `${lead} commits fully to the crossing just as the decisive turning point finally arrives.`,
  () => 'Everything that once seemed uncertain now clicks together in a single unmistakable realization.',
  (lead) => `${lead} steps out into the open ahead, carrying the hard-won answer forward.`,
];

function cleanTopicSubject(rawTitle: string): string {
  const stripped = sanitizeNarrationForTts(rawTitle)
    .replace(/^(?:scene|beat|step|chapter)\s*\d+\s*[:—–-]\s*/i, '')
    .replace(/^(?:back to monitor|title card|hook|bridge|payoff)\s*$/i, '')
    .trim();
  if (!stripped || stripped.split(/\s+/).length < 2) {
    return 'this subject';
  }
  return stripped.split(/\s+/).slice(0, 6).join(' ');
}

/**
 * Repairs or deterministically regenerates an incomplete/cue-polluted/meta-leaked scene narration
 * using genre-matched, topic-grounded phrasing without injecting unrelated clichés.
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
    params.storyBible?.mode === 'narrative_fiction' ||
      params.storyBible?.mode === 'stylized_animation' ||
      params.storyBible?.is_narrative_fiction ||
      params.storyBible?.is_stylized_fiction
  );
  const naturalPass = rewriteAndValidateNarrationNaturalness(params.rawNarration, {
    isFictionMode,
  });
  if (naturalPass.valid) {
    return {
      narration: naturalPass.text,
      wasRepaired: naturalPass.wasRewritten,
      reasons: [],
    };
  }

  let candidate = naturalPass.text;
  const hasFatalCorruption =
    !candidate ||
    BANNED_NARRATION_META_REGEX.test(candidate) ||
    BROKEN_TELEGRAPHIC_REGEX.test(candidate) ||
    BANNED_MICRO_ACTION_REGEX.test(candidate) ||
    (isFictionMode && BANNED_PRODUCTIVITY_QUOTE_REGEX.test(candidate));

  if (!hasFatalCorruption && candidate) {
    const words = candidate.split(/\s+/).filter(Boolean);
    while (
      words.length > 0 &&
      HANGING_END_WORDS.has(words[words.length - 1].replace(/[^a-zA-Z']/g, '').toLowerCase())
    ) {
      words.pop();
    }
    while (
      words.length > 3 &&
      BANNED_TRAILING_FILLER_ADVERBS.has(
        words[words.length - 1].replace(/[^a-zA-Z']/g, '').toLowerCase()
      )
    ) {
      words.pop();
    }
    candidate = words.join(' ').replace(/[,;:\-]+$/, '').trim();
    if (candidate && !/[.!?]$/.test(candidate)) {
      candidate = `${candidate}.`;
    }
    const recheck = rewriteAndValidateNarrationNaturalness(candidate, { isFictionMode });
    if (recheck.valid) {
      return {
        narration: recheck.text,
        wasRepaired: true,
        reasons: naturalPass.reasons,
      };
    }
  }

  const subject = cleanTopicSubject(params.topicTitle);
  const idx = Math.max(0, params.sceneNumber - 1);
  if (isFictionMode) {
    const firstEntity = params.storyBible?.entities?.[0];
    const leadLabel =
      params.storyBible?.protagonistName ||
      firstEntity?.name ||
      (params.storyBible?.protagonistKeyNoun ? `The ${params.storyBible.protagonistKeyNoun}` : 'The lead');
    const settingText =
      (params.storyBible?.setting || '').split(/\s+/).slice(0, 5).join(' ') || 'the scene';
    let fallbackLine = NARRATIVE_FALLBACK_LINES[idx % NARRATIVE_FALLBACK_LINES.length](
      leadLabel,
      settingText
    );
    if (params.previousFallbackText && fallbackLine === params.previousFallbackText) {
      fallbackLine = NARRATIVE_FALLBACK_LINES[(idx + 1) % NARRATIVE_FALLBACK_LINES.length](
        leadLabel,
        settingText
      );
    }
    return {
      narration: fallbackLine,
      wasRepaired: true,
      reasons: naturalPass.reasons,
    };
  }

  let fallbackLine = EXPLAINER_FALLBACK_LINES[idx % EXPLAINER_FALLBACK_LINES.length](subject);
  if (params.previousFallbackText && fallbackLine === params.previousFallbackText) {
    fallbackLine = EXPLAINER_FALLBACK_LINES[(idx + 1) % EXPLAINER_FALLBACK_LINES.length](subject);
  }
  return {
    narration: fallbackLine,
    wasRepaired: true,
    reasons: naturalPass.reasons,
  };
}

/**
 * Splits spoken narration cleanly into natural, grammatically complete subtitle chunks
 * (3-5 words max, max ~28 chars), NEVER stranding trailing articles/prepositions.
 */
export function splitTextIntoSubtitlePhrases(
  rawText: string,
  maxWordsOrOptions:
    | number
    | { maxWordsPerLine?: number; maxCharsPerLine?: number } = 5,
  maxCharsArg = 28
): string[] {
  const maxWords =
    typeof maxWordsOrOptions === 'number'
      ? maxWordsOrOptions
      : maxWordsOrOptions?.maxWordsPerLine ?? 5;
  const maxChars =
    typeof maxWordsOrOptions === 'number'
      ? maxCharsArg
      : maxWordsOrOptions?.maxCharsPerLine ?? maxCharsArg;
  const sanitized = sanitizeNarrationForTts(rawText);
  if (!sanitized) return [];

  const clauses = sanitized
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

    let bestIdx = -1;
    let bestScore = -1e9;
    const minLeft = words.length >= 4 ? 2 : 1;
    const maxLeft = Math.min(words.length - 1, maxWords);

    for (let k = minLeft; k <= maxLeft; k++) {
      const leftWords = words.slice(0, k);
      const rightWords = words.slice(k);
      const leftStr = leftWords.join(' ');
      if (leftStr.length > maxChars + 4 && k > minLeft) continue;

      let score = 0;
      const balanceDiff = Math.abs(leftWords.length - Math.min(rightWords.length, maxWords));
      score -= balanceDiff * 6;
      if (leftWords.length >= 3 && leftWords.length <= 5) score += 20;
      if (rightWords.length === 1) score -= 45;
      if (leftStr.length <= maxChars) score += 15;
      else score -= (leftStr.length - maxChars) * 4;

      const leftEnd = leftWords[leftWords.length - 1]
        .replace(/[^a-zA-Z']/g, '')
        .toLowerCase();
      const rightStart = rightWords[0]
        .replace(/[^a-zA-Z']/g, '')
        .toLowerCase();

      if (HANGING_END_WORDS.has(leftEnd)) {
        score -= 120;
      }
      if (SUBTITLE_CLAUSE_START_WORDS.has(rightStart)) {
        score += 55;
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
 * Detects when a scene explicitly requires an AI-generated visual rather than stock B-roll.
 */
export function detectVisualMetaphorRequirement(
  visualPrompt: string,
  narration?: string
): boolean {
  const combined = `${visualPrompt || ''} ${narration || ''}`.toLowerCase();
  return /\b(dissolv\w*|morph\w*|transform\w*|constellation|floating|surreal|metaphor|hologram|particles|glowing lines rising|impossible|split-diopter|cross[\s-]?section|cutaway\s+diagram|microscopic\s+view)\b/i.test(
    combined
  );
}

/**
 * Resolves ONE cohesive art style across all scenes based on Stage 1 genre mode and visual style.
 */
export function resolveCohesiveStoryVisualStyle(params: {
  prompt: string;
  title?: string;
  visualStyle?: string;
  mode?: PlannerGenreMode;
}): {
  is_stylized_fiction: boolean;
  canonical_visual_style: string;
  medium_noun: 'photograph' | 'illustration' | '3D animated film still';
} {
  const combined = `${params.prompt} ${params.title || ''} ${params.visualStyle || ''}`;
  const lower = combined.toLowerCase();
  const isNonFictionMode = params.mode === 'documentary_explainer' || params.mode === 'cinematic_essay';
  const isStylized = !isNonFictionMode && (
    params.mode === 'stylized_animation' || STYLIZED_ANIMATION_MEDIUM_REGEX.test(combined)
  );

  if (!isStylized) {
    return {
      is_stylized_fiction: false,
      canonical_visual_style:
        'cinematic 35mm live-action film photography, natural skin texture, realistic light and color, documentary-grade lensing',
      medium_noun: 'photograph',
    };
  }

  if (/\b(3d|pixar|cgi|computer[\s-]?generated)\b/i.test(lower)) {
    return {
      is_stylized_fiction: true,
      canonical_visual_style:
        'stylized 3D animated film still, consistent character design, cohesive materials, soft cinematic lighting',
      medium_noun: '3D animated film still',
    };
  }

  // One stable 2D medium is the default for cartoons, watercolor, anime, and other stylized animation.
  return {
    is_stylized_fiction: true,
    canonical_visual_style:
      '2D hand-drawn illustration, consistent ink linework, cohesive color palette, soft atmospheric lighting',
    medium_noun: 'illustration',
  };
}

function extractProtagonistNameFromText(text: string): string {
  if (!text) return '';
  const roleNameMatch = text.match(
    /\b(?:named|called|protagonist|character|detective|captain|doctor|professor|pilot|explorer|chef|artist|inventor|guard|keeper|scout|traveler|wanderer|survivor|engineer|scientist|sailor|merchant|apprentice)\s+([A-Z][a-z]{2,14})\b/
  );
  if (roleNameMatch?.[1] && !COMMON_NON_NAME_CAPS.has(roleNameMatch[1])) {
    return roleNameMatch[1];
  }
  const leadCommaMatch = text.match(
    /\b([A-Z][a-z]{2,14}),\s+(?:a\s+|an\s+|the\s+)?(?:(?:lone|young|old|retired|veteran|quiet|curious|clever|brave|small|tall)\s+){0,2}[a-z]{3,16}\b/
  );
  if (leadCommaMatch?.[1] && !COMMON_NON_NAME_CAPS.has(leadCommaMatch[1])) {
    return leadCommaMatch[1];
  }
  return '';
}

function extractOutfitLockFromText(text: string): string {
  if (!text) return '';
  const outfitMatch = text.match(
    /\b(?:in|wearing)\s+((?:a\s+|an\s+)?[^.,;]{4,80}?(?:suit|spacesuit|coat|raincoat|jacket|cloak|robe|armor|uniform|apron|sweater|scarf|hat|helmet|vest|overalls|boots|glasses)(?:\s+(?:with|and)\s+[^.,;]{3,50})?)/i
  );
  if (outfitMatch?.[1]) {
    return normalizeEntityVisualLock(
      outfitMatch[1].replace(/^(?:a|an)\s+/i, ''),
      12
    );
  }
  return '';
}

function slugifyEntityId(name: string, index: number): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 24);
  return slug || `entity_${index + 1}`;
}

/**
 * Extracts and locks the generic Stage 2 Entity Bible + Story Bible (`mode`, `media_strategy`,
 * `entities`, setting, vehicle, color grade, and cohesive visual style) with ZERO hardcoded
 * character or topic defaults.
 */
export function extractCanonicalStoryBible(params: {
  prompt: string;
  title?: string;
  visualStyle?: string;
  globalStyle: GlobalStyleBible;
  llmStoryBible?: Partial<StoryBible> | null;
}): StoryBible {
  const llm = params.llmStoryBible || {};
  const classification = classifyPromptGenreAndMediaStrategy({
    prompt: params.prompt,
    title: params.title,
    visualStyle: params.visualStyle,
    llmMode: llm.mode || params.globalStyle.mode,
    llmMediaStrategy: llm.media_strategy || params.globalStyle.media_strategy,
  });

  const styleResolved = resolveCohesiveStoryVisualStyle({
    prompt: params.prompt,
    title: params.title,
    visualStyle: params.visualStyle,
    mode: classification.mode,
  });

  const combined = `${params.prompt} ${params.title || ''}`.replace(/\s+/g, ' ').trim();
  const isNarrativeFiction = classification.mode === 'narrative_fiction';
  const genericLeadMatch = combined.match(
    /\b(?:about|featuring|following|follows|starring)\s+(?:a|an|one|the)\s+([a-z0-9\-\s]{3,85}?)(?=\s+(?:driving|riding|flying|crossing|walking|searching|sailing|exploring|traveling|travelling|wandering|running|trying|who|that|down|through|across|toward|towards|into)\b|[.;!?]|$)/i
  );
  const genericLeadSubject = genericLeadMatch?.[1]
    ? stripCollageAndTextTriggers(genericLeadMatch[1]).trim()
    : '';

  // 1. Generic entities array (each visual_lock <= 12 words)
  const entities: EntityBibleEntry[] = [];
  const seenEntityIds = new Set<string>();
  if (Array.isArray(llm.entities)) {
    llm.entities.forEach((rawEnt, idx) => {
      if (!rawEnt || typeof rawEnt !== 'object') return;
      const name = stripCollageAndTextTriggers(String(rawEnt.name || '')).trim();
      if (!classification.isFictionMode && name && !combined.toLowerCase().includes(name.toLowerCase())) return;
      const visual_lock = normalizeEntityVisualLock(String(rawEnt.visual_lock || ''), 12);
      if (!name || !visual_lock) return;
      const id = slugifyEntityId(String(rawEnt.id || name), idx);
      if (seenEntityIds.has(id)) return;
      seenEntityIds.add(id);
      entities.push({ id, name, visual_lock });
    });
  }

  // 2. Protagonist / lead subject extraction purely from prompt or LLM output (NO hardcoded defaults)
  const rawLlmProtagonist = stripCollageAndTextTriggers(String(llm.protagonist || '').trim());
  const rawLlmOutfit = classification.isFictionMode
    ? normalizeEntityVisualLock(String(llm.outfit_lock || ''), 12)
    : '';
  const protagonistName = classification.isFictionMode
    ? String(llm.protagonistName || '').trim() ||
      extractProtagonistNameFromText(rawLlmProtagonist) ||
      extractProtagonistNameFromText(combined) || 'Ari'
    : null;

  let protagonist = classification.isFictionMode ? rawLlmProtagonist : '';
  if (
    classification.isFictionMode &&
    genericLeadSubject &&
    !protagonist.toLowerCase().includes(genericLeadSubject.toLowerCase())
  ) {
    protagonist = [protagonistName, genericLeadSubject].filter(Boolean).join(', ');
  }
  let protagonistKeyNoun = classification.isFictionMode
    ? String(llm.protagonistKeyNoun || '').trim().toLowerCase()
    : '';

  if (!protagonist && entities.length > 0 && classification.isFictionMode) {
    protagonist = `${entities[0].name}, ${entities[0].visual_lock}`;
  }

  const outfitLock = classification.isFictionMode
    ? rawLlmOutfit || extractOutfitLockFromText(rawLlmProtagonist) || extractOutfitLockFromText(combined)
    : '';
  const leadEntity = protagonistName
    ? entities.find((entity) => entity.name.toLowerCase() === protagonistName.toLowerCase())
    : undefined;
  if (
    leadEntity &&
    genericLeadSubject &&
    !leadEntity.visual_lock.toLowerCase().includes(genericLeadSubject.toLowerCase())
  ) {
    leadEntity.visual_lock = normalizeEntityVisualLock(
      `${leadEntity.name}, ${genericLeadSubject}`,
      12
    );
  }

  if (!protagonist && protagonistName) {
    protagonist = outfitLock ? `${protagonistName} in ${outfitLock}` : protagonistName;
  }

  // Generic unnamed lead-entity extractor for prompts like "story about one/a <subject> wearing/in <trait>"
  if (!protagonist && classification.isFictionMode && genericLeadSubject.length >= 3) {
    protagonist = genericLeadSubject;
  }

  if (protagonist && !protagonistKeyNoun) {
    protagonistKeyNoun = protagonistName
      ? protagonistName.toLowerCase()
      : protagonist.split(/\s+/).filter(Boolean)[0]?.toLowerCase() || '';
  }

  // Ensure primary entity exists in entities[] when protagonist is explicitly described
  if (entities.length === 0 && (protagonist || outfitLock)) {
    const leadName = protagonistName || protagonist.split(',')[0].split(/\s+/).slice(0, 3).join(' ').trim();
    const leadLock = normalizeEntityVisualLock(
      outfitLock && protagonist && !protagonist.toLowerCase().includes(outfitLock.toLowerCase().slice(0, 12))
        ? `${protagonist}, ${outfitLock}`
        : protagonist || outfitLock,
      12
    );
    if (leadName && leadLock) {
      const id = slugifyEntityId(leadName, 0);
      seenEntityIds.add(id);
      entities.push({ id, name: leadName, visual_lock: leadLock });
    }
  }

  let canonicalCharacterToken = classification.isFictionMode
    ? normalizeEntityVisualLock(String(llm.canonical_character_token || '').trim(), 12)
    : '';
  if (
    leadEntity &&
    genericLeadSubject &&
    !canonicalCharacterToken.toLowerCase().includes(genericLeadSubject.toLowerCase())
  ) {
    canonicalCharacterToken = leadEntity.visual_lock;
  }
  if (!canonicalCharacterToken && entities.length > 0) {
    canonicalCharacterToken = entities[0].visual_lock;
  } else if (!canonicalCharacterToken && protagonist) {
    canonicalCharacterToken = normalizeEntityVisualLock(protagonist, 12);
  }

  // 3. Generic vehicle lock (only if mentioned in prompt or LLM story_bible)
  let rawVehicle = stripCollageAndTextTriggers(String(llm.primary_vehicle || '').trim());
  if (!rawVehicle || /^none$/i.test(rawVehicle)) {
    const matched =
      combined.match(CAR_VEHICLE_REGEX)?.[0] ||
      combined.match(MOTO_VEHICLE_REGEX)?.[0] ||
      combined.match(BIKE_VEHICLE_REGEX)?.[0] ||
      combined.match(BOAT_VEHICLE_REGEX)?.[0] ||
      combined.match(TRAIN_VEHICLE_REGEX)?.[0] ||
      combined.match(AIRCRAFT_VEHICLE_REGEX)?.[0] ||
      '';
    rawVehicle = matched.trim();
  }

  let vehicleFamily: VehicleFamily = 'none';
  if (rawVehicle && !/^none$/i.test(rawVehicle)) {
    const vLower = rawVehicle.toLowerCase();
    if (/\b(car|sedan|coupe|roadster|hatchback|truck|jeep|taxi|van)\b/.test(vLower)) {
      vehicleFamily = 'car';
    } else if (/\b(motorcycle|motorbike|vespa|scooter|moped)\b/.test(vLower)) {
      vehicleFamily = 'motorcycle';
    } else if (/\b(bicycle|tricycle|unicycle|bike)\b/.test(vLower)) {
      vehicleFamily = 'bike';
    } else if (/\b(train|locomotive|tram|streetcar)\b/.test(vLower)) {
      vehicleFamily = 'train';
    } else if (/\b(boat|ship|sailboat|trawler|schooner|ferry|vessel|yacht|kayak|canoe)\b/.test(vLower)) {
      vehicleFamily = 'boat';
    } else if (/\b(airplane|plane|jet|helicopter|biplane|glider|airship|zeppelin|seaplane|aircraft|starship|spacecraft)\b/.test(vLower)) {
      vehicleFamily = 'aircraft';
    }
    rawVehicle = rawVehicle.replace(/^(?:exactly\s+one|only\s+one|one|a|an|the)\s+/i, '').trim();

    if (rawVehicle && !entities.some((e) => e.name.toLowerCase().includes(rawVehicle.toLowerCase()))) {
      const vid = slugifyEntityId(rawVehicle, entities.length);
      if (!seenEntityIds.has(vid)) {
        seenEntityIds.add(vid);
        entities.push({
          id: vid,
          name: rawVehicle,
          visual_lock: normalizeEntityVisualLock(rawVehicle, 12),
        });
      }
    }
  } else {
    rawVehicle = 'none';
  }

  const setting =
    stripCollageAndTextTriggers(String(llm.setting || '').trim()) ||
    stripCollageAndTextTriggers(params.globalStyle.setting_world)
      .split(/\s+/)
      .slice(0, 12)
      .join(' ') ||
    'grounded natural environment';

  const canonicalStyle = styleResolved.canonical_visual_style;

  const colorGradeLock =
    stripCollageAndTextTriggers(String(llm.color_grade_lock || '').trim()) ||
    (params.globalStyle.is_dark_night_mood
      ? 'consistent low-key moody color grade'
      : 'consistent natural full-color film grade');

  return {
    mode: classification.mode,
    media_strategy: classification.media_strategy,
    entities,
    protagonist,
    protagonistName,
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
 * and quoted sign strings before sending prompts to image generators.
 */
export function stripCollageAndTextTriggers(rawText: string): string {
  if (!rawText) return '';
  return String(rawText)
    .replace(/\[Global Style Lock:[^\]]*\]/gi, ' ')
    .replace(/\[Avoid:[^\]]*\]/gi, ' ')
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/["“”][^"“”]{1,48}["“”]/g, ' ')
    .replace(/'[A-Z0-9][A-Z0-9\s!?.,-]{1,36}'/g, ' ')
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
 * Rewrites universal AI-hostile visual tropes (mirrors/reflections that cause duplicate bodies,
 * dense text signs/screens, extreme deformed-hand close-ups) into clean, single-frame imagery.
 */
export function rewriteAiBreakerVisualPhrases(rawText: string): {
  text: string;
  wasRewritten: boolean;
} {
  if (!rawText) return { text: '', wasRewritten: false };
  let out = String(rawText);
  let wasRewritten = false;

  const mirrorReflectionRegex =
    /\b(?:(?:extreme\s+)?close[\s-]?up\s+of\s+)?(?:a\s+|her\s+|his\s+|their\s+|the\s+)?(?:mirror\s+|mirrored\s+)?(?:reflections?\s+(?:in|inside|on|across)\s+(?:(?:a|an|her|his|their|the|dark|shiny|curved|tinted|glass|helmet)\s+){0,3}(?:mirror|visor|glass|window|helmet|faceplate|screen)|(?:mirror|visor|glass)\s+(?:reflecting|mirroring)\s+[^,.]*)/gi;
  if (mirrorReflectionRegex.test(out)) {
    out = out.replace(
      mirrorReflectionRegex,
      'over-the-shoulder view looking toward the focal point ahead'
    );
    wasRewritten = true;
  }

  const macroHandGripRegex =
    /\b(?:(?:extreme\s+)?(?:macro|close[\s-]?up)\s+(?:shot\s+)?(?:of\s+|on\s+)?)?(?:a\s+|her\s+|his\s+|their\s+|the\s+)?(?:gloved\s+)?(?:hands?|fingers?)\s+(?:gripping|clutching|grabbing|clawing|scraping|pressing\s+against)\s+[^,.]*/gi;
  if (macroHandGripRegex.test(out)) {
    out = out.replace(
      macroHandGripRegex,
      'clean medium shot framing the subject interacting with the environment'
    );
    wasRewritten = true;
  }

  const textSignRegex =
    /\b(?:dense\s+text|printed\s+text|neon\s+sign\s+reading|sign\s+that\s+says|banner\s+reading|headline\s+reading|page\s+of\s+text|wall\s+of\s+text|infographic\s+labels?)\b[^,.]*/gi;
  if (textSignRegex.test(out)) {
    out = out.replace(textSignRegex, 'clean atmospheric architectural surfaces');
    wasRewritten = true;
  }

  return {
    text: out.replace(/\s+/g, ' ').replace(/\s+,/g, ',').trim(),
    wasRewritten,
  };
}

/**
 * Ensures literal color/light cues mentioned in narration appear explicitly in the scene visual prompt.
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
    return `${visualText}, soft glowing cyan-blue light`.replace(/^,\s*/, '');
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
    return `${visualText}, soft pulsing crimson-red light`.replace(/^,\s*/, '');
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
 * Universal single-shot visual prompt builder (<= 85 words).
 *
 * Clean priority order so concrete scene action is NEVER truncated by boilerplate:
 * `[shot_type framing + concrete scene action + lighting/color mood + active entity visual_locks + global art style]`
 *
 * Strict Entity Isolation:
 * - Only injects `visual_lock` for entities listed in `entitiesInShot`.
 * - Pure `establishing` and `detail_insert` shots with `entitiesInShot: []` have ZERO forced hero injection.
 */
function stripUncontrolledArtMediumTerms(raw: string): string {
  return String(raw || '')
    .replace(/\b(?:photorealistic|photoreal|live[\s-]?action|film[\s-]?photography|35mm|2d|3d|cgi|computer[\s-]?generated|cartoon(?:ish)?|anime|manga|illustrat(?:ed|ion)|hand[\s-]?drawn|watercolor|gouache|oil[\s-]?paint(?:ing)?|painterly|claymation|stop[\s-]?motion|low[\s-]?poly|sims|plastic[\s-]?skin)\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .replace(/\s+([,.;])/g, '$1')
    .replace(/[,;\s]+/g, ' ')
    .trim();
}

export function buildSingleShotVisualPrompt(params: {
  shotType?: ShotType;
  shotFraming?: string;
  entitiesInShot?: string[];
  entities?: EntityBibleEntry[];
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
  const maxWords = Math.max(24, Math.min(85, params.maxWords ?? 85));

  const shotType = params.shotType
    ? normalizeShotType(params.shotType)
    : undefined;
  const rawFraming =
    stripCollageAndTextTriggers(params.shotFraming || '') ||
    (shotType ? shotTypeToFramingLabel(shotType) : 'Medium eye-level shot');
  const framing =
    shotType === 'subject_closeup' && !/headroom/i.test(rawFraming)
      ? `${rawFraming} with generous headroom`
      : rawFraming;

  const allEntities = params.entities ?? bible?.entities ?? [];
  const entityMap = new Map<string, EntityBibleEntry>();
  for (const ent of allEntities) {
    entityMap.set(ent.id.toLowerCase(), ent);
    entityMap.set(ent.name.toLowerCase(), ent);
  }
  if (allEntities.length > 0 && !entityMap.has('protagonist')) {
    entityMap.set('protagonist', allEntities[0]);
  }

  // Determine active entity locks strictly from entitiesInShot (ZERO injection on empty [])
  const activeEntityLocks: string[] = [];
  if (Array.isArray(params.entitiesInShot)) {
    for (const ref of params.entitiesInShot) {
      const cleanRef = String(ref || '').trim();
      if (!cleanRef) continue;
      const found = entityMap.get(cleanRef.toLowerCase());
      if (found) {
        const lock = normalizeEntityVisualLock(found.visual_lock, 12);
        if (lock && !activeEntityLocks.includes(lock)) {
          activeEntityLocks.push(lock);
        }
      }
    }
  } else {
    // Legacy caller path (no explicit entitiesInShot passed):
    // Never force hero into establishing / detail_insert shots
    const isPureEnvShot = shotType === 'establishing' || shotType === 'detail_insert';
    if (!isPureEnvShot) {
      const explicitSubject = stripCollageAndTextTriggers(params.subject || '');
      if (explicitSubject) {
        activeEntityLocks.push(normalizeEntityVisualLock(explicitSubject, 12));
      } else if (allEntities.length > 0 && (bible?.is_narrative_fiction || bible?.is_stylized_fiction)) {
        const lock = normalizeEntityVisualLock(allEntities[0].visual_lock, 12);
        if (lock) activeEntityLocks.push(lock);
      }
    }
  }

  // 1. Concrete scene action (first-class, never buried behind boilerplate)
  const rawActionSource = rewriteAiBreakerVisualPhrases(
    params.action || params.rawDescription || ''
  ).text;
  let actionPart = stripUncontrolledArtMediumTerms(stripCollageAndTextTriggers(rawActionSource))
    .replace(
      /^(?:wide\s+atmospheric\s+establishing|centered\s+close[\s-]?up\s+portrait|medium\s+eye[\s-]?level|focused\s+tactile\s+detail\s+insert|dynamic\s+wide\s+action|medium|wide|close[\s-]?up|low[\s-]?angle|high[\s-]?angle|over[\s-]?the[\s-]?shoulder)\s+(?:wide\s+)?(?:shot|view|angle|framing|portrait)\s*(?:of\s+)?/i,
      ''
    )
    .trim();

  if (params.narration) {
    actionPart = syncNarrationColorCuesToVisualPrompt(params.narration, actionPart);
  }

  const isEnvironmentOnlyShot =
    (shotType === 'establishing' || shotType === 'detail_insert') &&
    Array.isArray(params.entitiesInShot) &&
    params.entitiesInShot.length === 0;
  const settingPart = (
    stripUncontrolledArtMediumTerms(stripCollageAndTextTriggers(params.setting || '')) ||
    stripUncontrolledArtMediumTerms(bible?.setting || '') ||
    stripUncontrolledArtMediumTerms(stripCollageAndTextTriggers(params.globalStyle?.setting_world || '')) ||
    ''
  )
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 10)
    .join(' ');

  if (!actionPart) {
    actionPart = settingPart || 'uncluttered atmospheric view';
  } else if (
    settingPart &&
    !actionPart.toLowerCase().includes(settingPart.toLowerCase().split(/\s+/)[0] || '') &&
    actionPart.split(/\s+/).length < 18
  ) {
    actionPart = `${actionPart}, set in ${settingPart}`;
  }

  if (isEnvironmentOnlyShot) {
    const humanFigureTerms = /\b(?:person|people|man|woman|child|children|worker|workers|crowd|human|figure|figures|silhouette|portrait|face|faces|body|bodies|character|characters)\b/i;
    if (humanFigureTerms.test(actionPart)) {
      actionPart = settingPart || 'unoccupied landscape, architecture, natural light, and environmental details';
    }
    actionPart = `${actionPart}, no people, no human figures, no silhouettes`;
  }

  // 2. Lighting / color mood
  const lightingPart = (
    stripUncontrolledArtMediumTerms(stripCollageAndTextTriggers(params.lighting || '')) ||
    bible?.color_grade_lock ||
    (params.globalStyle?.is_dark_night_mood
      ? 'low-key moody practical lighting'
      : 'natural cinematic lighting')
  )
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 10)
    .join(' ');

  // 3. Active entity visual_locks (deduplicated against actionPart)
  const actionLow = actionPart.toLowerCase();
  const dedupedEntityLocks = activeEntityLocks.filter((lock) => {
    const snippet = lock.toLowerCase().split(/\s+/).slice(0, 3).join(' ');
    return snippet ? !actionLow.includes(snippet) : false;
  });
  const entityClause =
    dedupedEntityLocks.length > 0 ? `featuring ${dedupedEntityLocks.join('; ')}` : '';

  // 4. Global art style + clean single-frame closing
  const artStylePart = (
    stripCollageAndTextTriggers(params.artStyle || '') ||
    bible?.canonical_visual_style ||
    resolveCohesiveStoryVisualStyle({
      prompt: settingPart,
      visualStyle: params.globalStyle?.camera_style,
      mode: bible?.mode,
    }).canonical_visual_style
  )
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 12)
    .join(' ');

  const medium =
    bible?.medium_noun ||
    (bible?.is_stylized_fiction ? '3D animated film still' : 'photograph');
  const suffix = `single continuous full-frame ${medium}`;

  // Assemble in strict priority order:
  // [shot_type framing + concrete scene action + lighting/color mood + active entity visual_locks + global art style]
  const orderedParts = [
    `${framing}, ${actionPart}`.replace(/\s+/g, ' ').trim(),
    lightingPart,
    entityClause,
    artStylePart,
    suffix,
  ]
    .map((p) => p.replace(/[,;.\s]+$/, '').trim())
    .filter(Boolean);

  const combined = orderedParts.join(', ');
  const words = combined.split(/\s+/).filter(Boolean);
  if (words.length <= maxWords) {
    return combined;
  }

  // If over 85 words, trim action gracefully while keeping framing, active locks, style, and suffix intact
  const tailParts = [lightingPart, entityClause, artStylePart, suffix].filter(Boolean);
  const tailText = tailParts.join(', ');
  const tailWords = tailText.split(/\s+/).filter(Boolean).length;
  const framingWords = framing.split(/\s+/).filter(Boolean).length;
  const actionBudget = Math.max(10, maxWords - tailWords - framingWords);
  const trimmedAction = actionPart.split(/\s+/).filter(Boolean).slice(0, actionBudget).join(' ');

  return [`${framing}, ${trimmedAction}`, ...tailParts]
    .map((p) => p.replace(/[,;.\s]+$/, '').trim())
    .filter(Boolean)
    .join(', ')
    .split(/\s+/)
    .slice(0, maxWords)
    .join(' ')
    .replace(/[,;:\s]+$/, '')
    .trim();
}

/**
 * Strips clutter when a visual fails Vision QA, keeping `[framing + core scene + active entity locks + style]`.
 */
export function simplifyVisualPromptForRetry(params: {
  rawPrompt: string;
  shotType?: ShotType;
  entitiesInShot?: string[];
  storyBible?: StoryBible | null;
  globalStyle?: GlobalStyleBible | null;
}): string {
  const cleaned = stripCollageAndTextTriggers(rewriteAiBreakerVisualPhrases(params.rawPrompt).text);
  const bible = params.storyBible;
  const shotType = params.shotType ? normalizeShotType(params.shotType) : undefined;
  const framing = shotType ? shotTypeToFramingLabel(shotType) : 'Clean medium shot';
  const medium =
    bible?.medium_noun ||
    (bible?.is_stylized_fiction ? '3D animated film still' : 'photograph');

  const activeLocks: string[] = [];
  if (Array.isArray(params.entitiesInShot) && bible?.entities?.length) {
    for (const ref of params.entitiesInShot) {
      const found = bible.entities.find(
        (e) => e.id.toLowerCase() === ref.toLowerCase() || e.name.toLowerCase() === ref.toLowerCase()
      );
      if (found) activeLocks.push(normalizeEntityVisualLock(found.visual_lock, 10));
    }
  }

  const coreWords = cleaned.split(/\s+/).filter(Boolean).slice(0, 22).join(' ');
  const styleShort =
    bible?.canonical_visual_style ||
    (params.globalStyle?.is_dark_night_mood
      ? 'moody low-key film still'
      : 'clean natural film still');

  return [
    `${framing}, ${coreWords || 'uncluttered subject in open setting'}`,
    activeLocks.length > 0 ? `featuring ${activeLocks.join('; ')}` : '',
    styleShort,
    `single continuous full-frame ${medium}`,
  ]
    .filter(Boolean)
    .join(', ')
    .replace(/\s+/g, ' ')
    .split(/\s+/)
    .slice(0, 56)
    .join(' ')
    .replace(/[,;:\s]+$/, '')
    .trim();
}

export function enhanceNighttimeVisualPromptForRetry(prompt: string): string {
  const basePrompt = prompt.trim().replace(/[.!?]+$/, '');
  return `${basePrompt}. Clearly nighttime with low-key exposure and deep shadows; keep neon, screens, and practical lights localized as highlights against a dark environment, with no daylight or broad bright illumination.`;
}

function extractCoreActionSignature(text: string): {
  verb: string | null;
  tokens: Set<string>;
} {
  const low = text.toLowerCase();
  const verbMatch = low.match(
    /\b(salut\w*|wav\w*|park\w*|steer\w*|driv\w*|cruis\w*|accelerat\w*|brak\w*|stop\w*|turn\w*|look\w*|check\w*|open\w*|adjust\w*|step\w*|climb\w*|celebrat\w*|laugh\w*|typ\w*|build\w*|run\w*|walk\w*|gaze\w*|inspect\w*|sketch\w*|pour\w*|spin\w*|flow\w*)\b/
  );
  const stopWords = new Set([
    'the', 'a', 'an', 'one', 'only', 'and', 'or', 'in', 'on', 'at', 'to', 'of', 'with', 'from',
    'by', 'as', 'it', 'its', 'his', 'her', 'into', 'onto', 'over', 'under', 'across', 'down',
    'up', 'shot', 'wide', 'close', 'medium', 'frame', 'scene',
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
  const vehicleShort =
    storyBible.primary_vehicle.replace(/^(?:one|only one)\s+/i, '') || 'vehicle';
  if (storyBible.vehicleFamily === 'car') {
    return text
      .replace(
        /\b(?:his|her|their|the|a)?\s*(?:bicycle|bike|tricycle|unicycle|scooter|motorbike|motorcycle)\b/gi,
        `the ${vehicleShort}`
      )
      .replace(/\bhandlebars\b/gi, 'steering wheel')
      .replace(/\bkickstand\b/gi, 'parking brake')
      .replace(/\bpedaling\b/gi, 'steering steadily');
  }
  if (storyBible.vehicleFamily === 'bike') {
    return text
      .replace(/\b(?:the|a)?\s*(?:sedan|coupe|roadster|hatchback|car)\b/gi, `the ${vehicleShort}`)
      .replace(/\bsteering wheel\b/gi, 'handlebars')
      .replace(/\bcar door\b/gi, 'frame');
  }
  return text;
}

const GENERIC_PROGRESSION_VISUAL_BEATS: Array<{ shot_type: ShotType; action: string }> = [
  { shot_type: 'establishing', action: 'wide atmospheric view revealing the full scale of the environment' },
  { shot_type: 'detail_insert', action: 'focused close detail highlighting key texture and light' },
  { shot_type: 'subject_medium', action: 'observing the immediate surroundings with focused poise' },
  { shot_type: 'action_wide', action: 'moving forward through the central space as light shifts' },
  { shot_type: 'subject_closeup', action: 'pausing thoughtfully as a new realization takes hold' },
  { shot_type: 'detail_insert', action: 'tactile close view of a defining object in natural light' },
  { shot_type: 'action_wide', action: 'advancing toward the far horizon in balanced composition' },
];

const OVERUSED_WORD_SYNONYMS: Record<string, string[]> = {
  quiet: ['calm', 'hushed', 'still', 'muted'],
  silent: ['hushed', 'still', 'muted', 'unbroken'],
  steady: ['measured', 'even', 'constant', 'firm'],
  distant: ['far', 'remote', 'faraway', 'outer'],
  ancient: ['weathered', 'aged', 'timeless', 'enduring'],
  glowing: ['luminous', 'radiant', 'lit', 'bright'],
  shadow: ['shade', 'gloom', 'dimness', 'silhouette'],
  shadows: ['dimness', 'dark corners', 'silhouettes', 'shade'],
  hidden: ['concealed', 'unseen', 'buried', 'tucked'],
  broken: ['fractured', 'worn', 'cracked', 'weathered'],
  moment: ['instant', 'beat', 'second', 'turn'],
  journey: ['path', 'crossing', 'passage', 'voyage'],
  horizon: ['skyline', 'ridgeline', 'far edge', 'distance'],
};

/**
 * Stage 3 Deterministic Script & Storyboard Critic Companion.
 * Enforces universal quality across ALL genres:
 * 1) Kills productivity/self-help quote bleed in fiction mode, introduces named lead in Scene 1,
 *    fixes awkward phrasing/repetition, caps poetic motifs (<=1x) and overused non-entity words (<=2x).
 * 2) Enforces shot_type diversity (>=20-30% pure establishing/detail_insert with entities_in_shot: [],
 *    never >2 consecutive same shot_type).
 * 3) Repairs entity/vehicle contradictions and duplicate consecutive beats.
 * 4) Rewrites AI-hostile visual tropes (mirrors/reflections, dense text signs, collages) and builds
 *    clean <=85-word single-shot prompts injecting visual_lock ONLY for entities_in_shot.
 */
export function validateStoryContinuityAndRepair<
  T extends {
    sceneNumber: number;
    shot_type?: ShotType;
    entities_in_shot?: string[];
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
  promptKeywords?: string[];
}): {
  scenes: Array<T & { shot_type: ShotType; entities_in_shot: string[] }>;
  repairsMade: string[];
} {
  const { storyBible, globalStyle } = params;
  const repairsMade: string[] = [];
  const conflictRegex = VEHICLE_CONFLICT_LEXICON[storyBible.vehicleFamily];
  const isFictionMode = Boolean(
    storyBible.mode === 'narrative_fiction' ||
      storyBible.mode === 'stylized_animation' ||
      storyBible.is_narrative_fiction ||
      storyBible.is_stylized_fiction
  );

  // Enforce Stage 2 shot_type & entities_in_shot diversity first
  const shotPlan = enforceShotPlanDiversity(params.scenes, storyBible.entities);
  repairsMade.push(...shotPlan.adjustments);

  // Detect protagonist name from storyBible OR later scenes (to introduce in Scene 1)
  let resolvedHeroName = storyBible.protagonistName || '';
  if (!resolvedHeroName && isFictionMode) {
    for (const sc of shotPlan.scenes) {
      const found = extractProtagonistNameFromText(sc.narration);
      if (found) {
        resolvedHeroName = found;
        break;
      }
    }
  }

  // Build protected vocabulary (entity names + prompt keywords) excluded from >2x overused word capping
  const protectedWords = new Set<string>();
  for (const ent of storyBible.entities) {
    for (const w of ent.name.toLowerCase().split(/[^a-z]+/)) {
      if (w.length >= 3) protectedWords.add(w);
    }
  }
  if (resolvedHeroName) protectedWords.add(resolvedHeroName.toLowerCase());
  for (const kw of params.promptKeywords || []) {
    for (const w of kw.toLowerCase().split(/[^a-z]+/)) {
      if (w.length >= 3) protectedWords.add(w);
    }
  }

  let prevActionSig: { verb: string | null; tokens: Set<string> } | null = null;
  const motifCounts: Record<'heartbeat' | 'breath', number> = {
    heartbeat: 0,
    breath: 0,
  };
  const globalWordCounts = new Map<string, number>();

  const repairedScenes = shotPlan.scenes.map((scene, idx) => {
    let narration = scene.narration;
    let visualDesc = scene.visualDescription || scene.visual_prompt;

    // 1. Grammar, stage-cue, trailing adverb & repetition repair
    const naturalFix = rewriteAndValidateNarrationNaturalness(narration, { isFictionMode });
    if (naturalFix.wasRewritten) {
      narration = naturalFix.text;
    }
    const repFix = detectAndFixNarrationRepetitionAndGrammar(narration);
    if (repFix.hadIssues) {
      narration = repFix.text;
      repairsMade.push(`Scene ${scene.sceneNumber}: ${repFix.issues.join(' ')}`);
    }

    if (
      (isFictionMode && BANNED_PRODUCTIVITY_QUOTE_REGEX.test(narration)) ||
      BANNED_NARRATION_META_REGEX.test(narration)
    ) {
      const fixedStory = repairOrRegenerateSceneNarration({
        rawNarration: narration,
        sceneNumber: scene.sceneNumber,
        totalScenes: shotPlan.scenes.length,
        topicTitle: storyBible.setting,
        storyBible: {
          ...storyBible,
          protagonistName: resolvedHeroName || storyBible.protagonistName,
        },
      });
      narration = fixedStory.narration;
      repairsMade.push(
        `Scene ${scene.sceneNumber}: repaired meta-leaked or off-genre narration.`
      );
    }

    // 2. Introduce named protagonist in Scene 1 if known in fiction mode
    if (
      idx === 0 &&
      isFictionMode &&
      resolvedHeroName &&
      !new RegExp(`\\b${resolvedHeroName}\\b`, 'i').test(narration)
    ) {
      const genericHeroRegex =
        /\b(?:the\s+(?:lone\s+)?(?:explorer|pilot|astronaut|traveler|wanderer|survivor|detective|captain|figure|lead)|a\s+lone\s+(?:explorer|pilot|figure|silhouette)|she|he)\b/i;
      if (genericHeroRegex.test(narration)) {
        narration = narration.replace(genericHeroRegex, resolvedHeroName);
      } else {
        narration = `${resolvedHeroName} steps forward. ${narration}`.replace(/\s+/g, ' ').trim();
      }
      repairsMade.push(
        `Scene 1: introduced protagonist "${resolvedHeroName}" in the opening beat.`
      );
    }

    // 3. Cap recurring poetic motifs ("heartbeat", "breath") to <= 1 per video
    for (const motif of CAPPED_MOTIF_SPECS) {
      if (motif.regex.test(narration)) {
        motif.regex.lastIndex = 0;
        if (motifCounts[motif.key] >= 1) {
          const replacement =
            motif.replacements[(motifCounts[motif.key] - 1) % motif.replacements.length];
          narration = narration.replace(motif.regex, replacement);
          repairsMade.push(
            `Scene ${scene.sceneNumber}: capped repeated motif "${motif.key}" -> "${replacement}".`
          );
        }
        motifCounts[motif.key] += 1;
      }
      motif.regex.lastIndex = 0;
    }

    // 4. Cap overused adjectives/nouns (>2x across the short) using clean synonyms
    const tokensInLine = narration.match(/\b[a-zA-Z]{5,}\b/g) || [];
    for (const tok of tokensInLine) {
      const low = tok.toLowerCase();
      if (REPETITION_IGNORE_WORDS.has(low) || protectedWords.has(low)) continue;
      const nextCount = (globalWordCounts.get(low) || 0) + 1;
      globalWordCounts.set(low, nextCount);
      if (nextCount > 2 && OVERUSED_WORD_SYNONYMS[low]) {
        const synonyms = OVERUSED_WORD_SYNONYMS[low];
        const syn = synonyms[(nextCount - 3) % synonyms.length];
        const replacement = /^[A-Z]/.test(tok)
          ? syn.charAt(0).toUpperCase() + syn.slice(1)
          : syn;
        narration = narration.replace(new RegExp(`\\b${tok}\\b`), replacement);
        repairsMade.push(
          `Scene ${scene.sceneNumber}: replaced overused word "${low}" (>2x) with "${replacement}".`
        );
      }
    }

    // 5. Vehicle / prop contradiction repair
    if (
      storyBible.vehicleFamily !== 'none' &&
      (conflictRegex.test(narration) ||
        conflictRegex.test(visualDesc) ||
        conflictRegex.test(scene.visual_prompt))
    ) {
      narration = replaceConflictingVehicleText(narration, storyBible);
      visualDesc = replaceConflictingVehicleText(visualDesc, storyBible);
      repairsMade.push(
        `Scene ${scene.sceneNumber}: repaired contradicting vehicle reference to match "${storyBible.primary_vehicle}".`
      );
    }

    // 6. Duplicate consecutive beat repair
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
        curSig.tokens.size > 0
          ? sharedTokens / Math.min(curSig.tokens.size, prevActionSig.tokens.size || 1)
          : 0;
      if (sameVerb || overlapRatio >= 0.65) {
        isDuplicateBeat = true;
      }
    }

    if (isDuplicateBeat) {
      const fresh =
        GENERIC_PROGRESSION_VISUAL_BEATS[idx % GENERIC_PROGRESSION_VISUAL_BEATS.length];
      visualDesc = fresh.action;
      if (extractCoreActionSignature(narration).verb === prevActionSig?.verb) {
        narration = repairOrRegenerateSceneNarration({
          rawNarration: '',
          sceneNumber: scene.sceneNumber,
          totalScenes: shotPlan.scenes.length,
          topicTitle: storyBible.setting,
          storyBible,
        }).narration;
      }
      repairsMade.push(
        `Scene ${scene.sceneNumber}: diversified duplicate consecutive beat ("${curSig.verb || 'repeated action'}").`
      );
    }

    prevActionSig = extractCoreActionSignature(`${narration} ${visualDesc}`);

    // 7. Rewrite AI-hostile visual tropes & sync literal color cues
    const aiBreakerFix = rewriteAiBreakerVisualPhrases(visualDesc);
    if (aiBreakerFix.wasRewritten) {
      visualDesc = aiBreakerFix.text;
      repairsMade.push(
        `Scene ${scene.sceneNumber}: rewrote AI-hostile visual trope into a clean single-frame composition.`
      );
    }
    const colorSyncedDesc = syncNarrationColorCuesToVisualPrompt(narration, visualDesc);

    // 8. Build clean <=85-word single-shot prompt injecting ONLY entities_in_shot
    const singleShotPrompt = buildSingleShotVisualPrompt({
      shotType: scene.shot_type,
      entitiesInShot: scene.entities_in_shot,
      entities: storyBible.entities,
      action: stripCollageAndTextTriggers(colorSyncedDesc)
        .split(/\s+/)
        .slice(0, 24)
        .join(' '),
      setting: storyBible.setting,
      lighting:
        scene.must_match_lighting ||
        storyBible.color_grade_lock ||
        (globalStyle.is_dark_night_mood ? 'low-key moody practical light' : 'natural daylight'),
      artStyle: storyBible.canonical_visual_style,
      rawDescription: colorSyncedDesc,
      narration,
      storyBible,
      globalStyle,
      maxWords: 85,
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
 */
export function buildGlobalStyleBible(params: {
  prompt: string;
  title?: string;
  visualStyle: string;
  aspectRatio: string;
  llmGlobalStyle?: Partial<GlobalStyleBible> | null;
}): GlobalStyleBible {
  const combined = `${params.prompt} ${params.title || ''} ${params.visualStyle}`.toLowerCase();
  const classification = classifyPromptGenreAndMediaStrategy({
    prompt: params.prompt,
    title: params.title,
    visualStyle: params.visualStyle,
    llmMode: params.llmGlobalStyle?.mode,
    llmMediaStrategy: params.llmGlobalStyle?.media_strategy,
  });
  const styleLock = resolveCohesiveStoryVisualStyle({
    prompt: params.prompt,
    title: params.title,
    visualStyle: params.visualStyle,
    mode: classification.mode,
  });

  const explicitNight =
    /\b(night|late night|midnight|1\s*am|2\s*am|3\s*am|after dark|nocturnal|noir|neon|lamp|moonlight|rain-streaked|dark room|candlelight|dusk|twilight)\b/i.test(
      combined
    );
  const explicitDay =
    /\b(morning|sunrise|golden hour|sunny|daylight|sunlit|noon|outdoor park|beach|bright studio|afternoon)\b/i.test(
      combined
    );

  const isDarkNightMood =
    explicitNight ||
    (!explicitDay &&
      !styleLock.is_stylized_fiction &&
      /\b(dark|shadow|cyberpunk|mystery|thriller|deep sea)\b/i.test(combined));

  const defaultTimeOfDay = isDarkNightMood
    ? 'late night dark low-light atmosphere'
    : explicitDay && /\bmorning\b/i.test(combined)
    ? 'crisp early morning daylight'
    : 'soft natural daylight';

  const defaultPalette = isDarkNightMood
    ? 'deep slate shadows, warm practical highlights, restrained midtones'
    : 'balanced natural color harmony, soft highlights, rich midtones';

  const defaultSettingWorld =
    stripCollageAndTextTriggers(sanitizeNarrationForTts(params.prompt)).slice(0, 100) ||
    `${params.visualStyle} cohesive world`;

  const defaultNegativeRules = isDarkNightMood
    ? `${ANTI_COLLAGE_NEGATIVE_PROMPT}, harsh fluorescent office lighting, watermarks`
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
    // The canonical style is immutable across scenes; LLM-proposed per-project style drift is ignored.
    camera_style: styleLock.canonical_visual_style,
    negative_rules: (llm.negative_rules || '').trim() || defaultNegativeRules,
    is_dark_night_mood: resolvedDark,
    is_stylized_fiction: styleLock.is_stylized_fiction,
    canonical_visual_style: styleLock.canonical_visual_style,
    mode: classification.mode,
    media_strategy: classification.media_strategy,
  };
}

/**
 * Formats a clean single-shot visual prompt anchored to Global Visual Bible lighting & style rules,
 * preserving pure `establishing`/`detail_insert` shots without forcing entity injection.
 */
export function injectGlobalStyleIntoVisualPrompt(
  rawPrompt: string,
  globalStyle: GlobalStyleBible,
  mustMatchLighting?: string,
  storyBible?: StoryBible | null,
  options?: { shotType?: ShotType; entitiesInShot?: string[] }
): string {
  const cleaned = stripCollageAndTextTriggers(rawPrompt);
  if (
    (cleaned.toLowerCase().includes('single continuous full-frame') ||
      cleaned.toLowerCase().includes('single unified full-frame')) &&
    cleaned.split(/\s+/).length <= 85
  ) {
    return cleaned;
  }

  return buildSingleShotVisualPrompt({
    shotType: options?.shotType,
    entitiesInShot: options?.entitiesInShot,
    entities: storyBible?.entities,
    rawDescription: cleaned,
    lighting:
      mustMatchLighting ||
      (globalStyle.is_dark_night_mood ? 'low-key moody practical lighting' : globalStyle.time_of_day),
    artStyle:
      storyBible?.canonical_visual_style ||
      globalStyle.canonical_visual_style ||
      globalStyle.camera_style,
    storyBible,
    globalStyle,
    maxWords: 85,
  });
}

/**
 * Extracts 3–5 concrete, filmable keywords for stock search.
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
    (globalStyle?.is_dark_night_mood ? 'cinematic night atmosphere' : 'cinematic natural landscape')
  );
}

/**
 * Checks stock video/photo metadata text/URL against global_style lighting and negative rules.
 */
export function evaluateStockMetadataRelevance(
  metadataText: string,
  globalStyle?: GlobalStyleBible | null
): { accepted: boolean; reason?: string } {
  const text = (metadataText || '').toLowerCase();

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
      reason: 'Stock metadata mentions cluttered multi-monitor or screen collage.',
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
  // Projects above eight scenes use hard cuts (no overlap), so account for every scene pause.
  const netPaddingSec = safeScenes > 8
    ? safeScenes * 0.35
    : safeScenes * 0.35 - Math.max(0, safeScenes - 1) * 0.25;

  if (safeDur <= 60) {
    const scale = safeDur / 60;
    const maxDeliverySec = Math.min(58.5, safeDur * 0.975);
    const maxSpeechSec = Math.max(1, maxDeliverySec - netPaddingSec);
    const minTotalWords = Math.round(115 * scale);
    const maxTotalWords = Math.max(
      minTotalWords,
      Math.min(Math.round(135 * scale), Math.floor(maxSpeechSec * 2.34))
    );
    const targetTotalWords = Math.round((minTotalWords + maxTotalWords) / 2);
    return {
      targetTotalWords,
      minTotalWords,
      maxTotalWords,
      wordsPerScene: Math.max(6, Math.round(targetTotalWords / safeScenes)),
      minDurationSec: Number((safeDur * 0.87).toFixed(1)),
      maxDurationSec: Math.min(59, Number((safeDur * 0.99).toFixed(1))),
    };
  }

  const activeSpeechSec = Math.max(8, safeDur * 0.96 - netPaddingSec);
  const targetTotalWords = Math.max(24, Math.round(activeSpeechSec * 2.38));
  const minTotalWords = Math.max(20, Math.round(targetTotalWords * 0.92));
  const maxTotalWords = Math.round(targetTotalWords * 1.05);
  return {
    targetTotalWords,
    minTotalWords,
    maxTotalWords,
    wordsPerScene: Math.max(6, Math.round(targetTotalWords / safeScenes)),
    minDurationSec: Number((safeDur * 0.9).toFixed(1)),
    maxDurationSec: Number((safeDur * 1.05).toFixed(1)),
  };
}
