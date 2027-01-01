import { getServerEnvConfig } from './env-config.ts';
import {
  type ViralPlan,
  VIRAL_PLANNER_SYSTEM_PROMPT,
  generateAntiSamenessSeedConstraints,
  validateAndRepairViralPlan,
  buildDeterministicViralPlan,
} from './viral-planner.ts';
import {
  type ViralMetadata,
  type ViralPlatformId,
  type TitlePattern,
  VIRAL_METADATA_WRITER_SYSTEM_PROMPT,
  validateAndRepairViralMetadata,
  buildDeterministicViralMetadata,
} from './viral-metadata.ts';
import { fetchSafeExternalUrl, readResponseBodyWithLimit, readJsonResponseWithLimit, validateSafeExternalUrl } from './crypto-and-storage.ts';
import {
  buildVideoGenWorkflowRequest,
  toVideoGenAspectRatio,
  type VideoGenQuality,
  type VideoGenVisualPacing,
  type VideoGenVisualStyleType,
} from './smart-video-router.ts';

import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  type GlobalStyleBible,
  type StoryBible,
  type ShotType,
  VALID_SHOT_TYPES,
  ANTI_COLLAGE_NEGATIVE_PROMPT,
  buildGlobalStyleBible,
  buildSingleShotVisualPrompt,
  calculateTargetWordRange,
  classifyPromptGenreAndMediaStrategy,
  detectAndFixNarrationRepetitionAndGrammar,
  finalizeNarrationForTts,
  detectVisualMetaphorRequirement,
  enhanceNighttimeVisualPromptForRetry,
  evaluateStockMetadataRelevance,
  extractCanonicalStoryBible,
  extractCleanStockQuery,
  injectGlobalStyleIntoVisualPrompt,
  repairOrRegenerateSceneNarration,
  rewriteAiBreakerVisualPhrases,
  rewriteAndValidateNarrationNaturalness,
  sanitizeNarrationForTts,
  simplifyVisualPromptForRetry,
  splitTextIntoSubtitlePhrases,
  stripCollageAndTextTriggers,
  syncNarrationColorCuesToVisualPrompt,
  validateCompleteNarrationSentence,
  validateStoryContinuityAndRepair,
} from './script-sanitizer-and-bible.ts';
import { inspectVisualAssetQuality } from './visual-qa-gate.ts';
import {
  unifiedProviderRegistry,
  ProviderInvocationError,
} from './unified-provider-registry.ts';

export const MAX_VISUAL_ASSET_BYTES = 25 * 1024 * 1024;

export function decodeVisualDataUri(dataUri: string): { mime: string; bytes: Buffer } | null {
  if (typeof dataUri !== 'string' || dataUri.length > Math.ceil(MAX_VISUAL_ASSET_BYTES * 4 / 3) + 1024) return null;
  const match = /^data:(image\/[a-zA-Z0-9.+-]+);base64,([A-Za-z0-9+/=\s]+)$/.exec(dataUri);
  if (!match) return null;
  const encoded = match[2].replace(/\s+/g, '');
  if (!encoded || encoded.length > Math.ceil(MAX_VISUAL_ASSET_BYTES * 4 / 3) || encoded.length % 4 !== 0) return null;
  if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(encoded)) return null;
  const bytes = Buffer.from(encoded, 'base64');
  if (bytes.byteLength < 512 || bytes.byteLength > MAX_VISUAL_ASSET_BYTES) return null;
  return { mime: match[1].toLowerCase(), bytes };
}

export function getSafeAiImageDimensions(aspectRatio: string): { width: number; height: number } {
  if (aspectRatio === '9:16') return { width: 576, height: 1024 };
  if (aspectRatio === '4:5') return { width: 768, height: 960 };
  if (aspectRatio === '1:1') return { width: 768, height: 768 };
  return { width: 1024, height: 576 };
}

function removeInventedCharacterSentences(text: string, sourcePrompt: string): string {
  const allowedSource = sourcePrompt.toLowerCase();
  const sentences = String(text || '').match(/[^.!?]+[.!?]*/g) || [String(text || '')];
  const characterAction = /\b([A-Z][a-z]{2,14})(?:'s)?\s+(?:steps?|walks?|moves?|turns?|looks?|stands?|enters?|leads?|travels?|explores?|speaks?|says?|smiles?|reaches?|follows?|discovers?|pauses?|stares?|runs?|rides?|sails?|climbs?)\b/;
  const narratorLabel = /\b(?:narrator|host|protagonist|explorer|traveler|traveller)\s+(?:named|called)\s+([A-Z][a-z]{2,14})\b/;
  const kept = sentences.filter((sentence) => {
    const match = sentence.match(characterAction) || sentence.match(narratorLabel);
    if (!match?.[1] || allowedSource.includes(match[1].toLowerCase())) return true;
    console.warn(`[StoryFrame Script] removed invented non-fiction character reference: ${match[1]}`);
    return false;
  });
  return kept.join(' ').replace(/\s+/g, ' ').trim();
}

function parseRetryAfterMs(headerVal: string | null): number | undefined {
  if (!headerVal) return undefined;
  const sec = Number(headerVal.trim());
  if (Number.isFinite(sec) && sec > 0) return Math.round(sec * 1000);
  const targetMs = Date.parse(headerVal);
  if (Number.isFinite(targetMs) && targetMs > Date.now()) return targetMs - Date.now();
  return undefined;
}

export { unifiedProviderRegistry };

export interface GeneratedStoryboardPayload {
  global_style: GlobalStyleBible;
  story_bible: StoryBible;
  creativeBrief: {
    objective: string;
    targetAudience: string;
    toneAndPacing: string;
    visualMotif: string;
    colorGrading: string;
  };
  script: {
    hookText: string;
    fullNarration: string;
    callToAction: string;
    alternativeHooks: string[];
  };
  storyboard: {
    styleGuide: string;
    continuityRules: string;
    characterBible: Array<{ name: string; role: string; visualTraits: string }>;
  };
  scenes: Array<{
    sceneNumber: number;
    chapterTitle: string;
    title: string;
    shot_type?: ShotType;
    entities_in_shot?: string[];
    narration: string;
    narrationText: string;
    audio_cue: string;
    visual_prompt: string;
    negative_prompt: string;
    stock_query: string;
    must_match_lighting: string;
    visualDescription: string;
    imagePrompt: string;
    videoPrompt: string;
    cameraMovement: string;
    lightingNotes: string;
    transitionType: string;
    textOverlay: string;
    requiresAiVisualMetaphor?: boolean;
  }>;
}

const STUDIO_FALLBACK_IMAGES = [
  '/assets/images/scene_cyberpunk_laboratory_1796698003884.jpg',
  '/assets/images/scene_alpine_expedition_1796698005532.jpg',
  '/assets/images/scene_oceanic_observatory_1796698006023.jpg',
  '/assets/images/scene_vertical_kinetic_architecture_1796698007282.jpg',
];

/**
 * Maps Studio voice persona labels to real ElevenLabs prebuilt voice IDs
 * so both named personas and raw ElevenLabs voice IDs work out of the box.
 */
const ELEVENLABS_VOICE_MAP: Record<string, string> = {
  Rachel: '21m00Tcm4TlvDq8ikWAM',
  Domi: 'AZnzlk1XvdvUeBnXmlld',
  Bella: 'EXAVITQu4vr4xnSDxMaL',
  Antoni: 'ErXwobaYiN019PkySvjV',
  Elli: 'MF3mGyEYCl7XYWbV9V6O',
  Josh: 'TxGEqnHWrfWFTfGW9XjX',
  Arnold: 'VR6AewLTigWG4xSOukaG',
  Adam: 'pNInz6obpgDQGcFmaJgB',
  Sam: 'yoZ06aMxZJJ28mfd3POQ',
  // Legacy Studio persona names mapped to matching ElevenLabs voices
  Kore: '21m00Tcm4TlvDq8ikWAM', // Rachel (warm editorial narrator)
  Puck: 'TxGEqnHWrfWFTfGW9XjX', // Josh (energetic creator)
  Charon: 'pNInz6obpgDQGcFmaJgB', // Adam (deep documentary)
  Fenrir: 'VR6AewLTigWG4xSOukaG', // Arnold (bold cinematic)
  Zephyr: 'EXAVITQu4vr4xnSDxMaL', // Bella (smooth modern)
};

export function getStudioReferenceImage(index: number, aspectRatio?: string): string {
  if (aspectRatio === '9:16' && index % 3 === 0) {
    return '/assets/images/scene_vertical_kinetic_architecture_1796698007282.jpg';
  }
  return STUDIO_FALLBACK_IMAGES[index % STUDIO_FALLBACK_IMAGES.length];
}

function buildVisualSearchQuery(rawPrompt: string, globalStyle?: GlobalStyleBible | null): string {
  return extractCleanStockQuery(rawPrompt, globalStyle);
}

/**
 * Generates the multi-agent script, locked global_style visual bible, storyboard, and strict per-scene JSON.
 * Uses Ollama Cloud (`OLLAMA_API_KEY`) when configured, with deterministic structured synthesizer fallback.
 * Validates every narration sentence and rejects/repairs any stage-cue pollution or truncated fragments.
 */
/**
 * Scripts long videos in parts of 12 scenes. Part 1 sets the story bible; later parts run 3 at a time.
 */
export async function runBatchedOrchestration(
  params: Parameters<typeof runOrchestrationReasoning>[0]
): ReturnType<typeof runOrchestrationReasoning> {
  const SIZE = 12;
  const total = params.sceneCountToGenerate;
  if (total <= SIZE) return runOrchestrationReasoning(params);
  const parts = Math.ceil(total / SIZE);
  const run = (part: number, bible?: unknown) => {
    const count = Math.min(SIZE, total - part * SIZE);
    return runOrchestrationReasoning({
      ...params,
      sceneCountToGenerate: count,
      targetDurationSec: Math.round((params.targetDurationSec * count) / total),
      partNote:
        ` This is part ${part + 1} of ${parts} of one continuous ${params.targetDurationSec}s video.` +
        ` Cover only this part of the arc${part > 0 ? ', with no new introduction' : ''}${part < parts - 1 ? ' and no ending' : ''}.` +
        (bible ? ` Keep this story bible: ${JSON.stringify(bible)}.` : ''),
    });
  };
  const first = await run(0);
  const scenes = [...first.payload.scenes];
  const providerNames = new Set([first.providerUsed].filter(Boolean));
  const modelNames = new Set([first.modelUsed].filter(Boolean));
  let latencyMs = first.latencyMs;
  for (let start = 1; start < parts; start += 3) {
    const group = Array.from({ length: Math.min(3, parts - start) }, (_, i) => start + i);
    const results = await Promise.all(group.map((p) => run(p, first.payload.story_bible)));
    for (const r of results) {
      scenes.push(...r.payload.scenes);
      providerNames.add(r.providerUsed);
      modelNames.add(r.modelUsed);
      latencyMs += r.latencyMs;
    }
  }
  if (scenes.length !== total) {
    throw new Error(
      `Batched orchestration returned ${scenes.length} scenes for a ${total}-scene production.`
    );
  }
  return {
    ...first,
    payload: { ...first.payload, scenes: scenes.map((s, i) => ({ ...s, sceneNumber: i + 1 })) },
    providerUsed: Array.from(providerNames).join(' + '),
    modelUsed: Array.from(modelNames).join(' + '),
    latencyMs,
  };
}

export async function runOrchestrationReasoning(params: {
  title: string;
  prompt: string;
  formatType: 'short_form' | 'long_form';
  targetDurationSec: number;
  aspectRatio: string;
  visualStyle: string;
  targetPlatform: string;
  sceneCountToGenerate: number;
  skipLiveApis?: boolean;
  partNote?: string;
}): Promise<{ payload: GeneratedStoryboardPayload; providerUsed: string; modelUsed: string; latencyMs: number }> {
  const start = Date.now();
  const cfg = getServerEnvConfig();
  const wordBudget = calculateTargetWordRange(params.targetDurationSec, params.sceneCountToGenerate);
  const baseGlobalStyle = buildGlobalStyleBible({
    prompt: params.prompt,
    title: params.title,
    visualStyle: params.visualStyle,
    aspectRatio: params.aspectRatio,
  });

  const baseStoryBible = extractCanonicalStoryBible({
    prompt: params.prompt,
    title: params.title,
    visualStyle: params.visualStyle,
    globalStyle: baseGlobalStyle,
  });

  const normalizeAndRepairLlmPayload = (
    raw: Record<string, unknown>
  ): {
    payload: GeneratedStoryboardPayload;
    invalidCount: number;
    continuityRepairCount: number;
  } => {
    const rawGlobal = (raw.global_style || {}) as Partial<GlobalStyleBible>;
    const globalStyle = buildGlobalStyleBible({
      prompt: params.prompt,
      title: params.title,
      visualStyle: params.visualStyle,
      aspectRatio: params.aspectRatio,
      llmGlobalStyle: rawGlobal,
    });
    const rawBible = (raw.story_bible || {}) as Partial<StoryBible>;
    const storyBible = extractCanonicalStoryBible({
      prompt: params.prompt,
      title: params.title,
      visualStyle: params.visualStyle,
      globalStyle,
      llmStoryBible: rawBible,
    });

    const rawScenes = Array.isArray(raw.scenes) ? (raw.scenes as Array<Record<string, unknown>>) : [];
    let invalidCount = 0;

    const isFictionMode = Boolean(
      storyBible.is_narrative_fiction || storyBible.is_stylized_fiction
    );

    const draftScenes: GeneratedStoryboardPayload['scenes'] = rawScenes.map((sc, idx) => {
      const sceneNum = Number(sc.sceneNumber || idx + 1);
      const rawSpoken = String(sc.narration ?? sc.narrationText ?? '').trim();
      const narrationCandidate = isFictionMode
        ? rawSpoken
        : removeInventedCharacterSentences(rawSpoken, `${params.prompt} ${params.title}`);
      const preCheck = rewriteAndValidateNarrationNaturalness(narrationCandidate, { isFictionMode });
      if (!preCheck.valid) invalidCount += 1;

      const repaired = repairOrRegenerateSceneNarration({
        rawNarration: preCheck.text || rawSpoken,
        sceneNumber: sceneNum,
        totalScenes: Math.max(rawScenes.length, params.sceneCountToGenerate),
        topicTitle: String(sc.title || params.title),
        storyBible,
      });

      const audioCue =
        String(sc.audio_cue || '').trim() ||
        'subtle lo-fi ambient pad, soft room tone, instrumental underscore';
      const mustMatchLighting =
        String(sc.must_match_lighting || '').trim() ||
        `${globalStyle.time_of_day}, ${globalStyle.palette}`;
      const cleanedVisualBase = stripCollageAndTextTriggers(
        String(sc.visual_prompt || sc.imagePrompt || sc.visualDescription || params.prompt).trim()
      );
      const rewrittenVisual = rewriteAiBreakerVisualPhrases(cleanedVisualBase).text;
      const rawVisualPrompt = syncNarrationColorCuesToVisualPrompt(
        repaired.narration,
        rewrittenVisual
      );
      const cameraMovement = String(sc.cameraMovement || 'Slow Dolly In').trim();
      const requiresAiVisualMetaphor =
        storyBible.is_stylized_fiction ||
        Boolean(storyBible.is_narrative_fiction) ||
        Boolean(sc.requires_ai_visual || sc.requiresAiVisualMetaphor) ||
        detectVisualMetaphorRequirement(rawVisualPrompt, repaired.narration);

      // Enforce at least one third environment/detail-only shots regardless of LLM compliance.
      const isEnvironmentOnlyScene = idx % 3 === 0;
      const requestedShotType = String(sc.shot_type || '').trim() as ShotType;
      const shotType: ShotType = isEnvironmentOnlyScene
        ? (idx % 2 === 0 ? 'establishing' : 'detail_insert')
        : VALID_SHOT_TYPES.includes(requestedShotType)
          ? requestedShotType
          : 'subject_medium';
      const entitiesInShot: string[] = isEnvironmentOnlyScene
        ? []
        : Array.isArray(sc.entities_in_shot)
          ? sc.entities_in_shot.map((entity) => String(entity || '').trim()).filter(Boolean)
          : isFictionMode
            ? ['protagonist']
            : [];

      const singleShotPrompt = buildSingleShotVisualPrompt({
        shotType,
        entitiesInShot,
        rawDescription: rawVisualPrompt,
        narration: repaired.narration,
        lighting: mustMatchLighting,
        artStyle: storyBible.canonical_visual_style,
        storyBible,
        globalStyle,
      });
      const stockQuery = extractCleanStockQuery(
        String(sc.stock_query || rawVisualPrompt).trim(),
        globalStyle
      );

      return {
        sceneNumber: sceneNum,
        chapterTitle: String(sc.chapterTitle || 'Main Sequence'),
        title: String(sc.title || `Scene ${String(sceneNum).padStart(2, '0')}`),
        narration: repaired.narration,
        narrationText: repaired.narration,
        audio_cue: audioCue,
        visual_prompt: singleShotPrompt,
        negative_prompt: ANTI_COLLAGE_NEGATIVE_PROMPT,
        stock_query: stockQuery,
        must_match_lighting: mustMatchLighting,
        shot_type: shotType,
        entities_in_shot: entitiesInShot,
        visualDescription: isEnvironmentOnlyScene ? singleShotPrompt : String(sc.visualDescription || rawVisualPrompt),
        imagePrompt: singleShotPrompt,
        videoPrompt: `${singleShotPrompt}. ${cameraMovement}`,
        cameraMovement,
        lightingNotes: mustMatchLighting,
        transitionType: String(sc.transitionType || 'Cross Dissolve'),
        // Keyword banners are disabled by default; bottom-safe burned subtitles remain authoritative.
        textOverlay: '',
        requiresAiVisualMetaphor,
      };
    });

    const continuityChecked = validateStoryContinuityAndRepair({
      scenes: draftScenes,
      storyBible,
      globalStyle,
    });
    const normalizedScenes = continuityChecked.scenes.map((sc) => ({
      ...sc,
      narrationText: sc.narration,
      imagePrompt: sc.visual_prompt,
      videoPrompt: `${sc.visual_prompt}. ${sc.cameraMovement}`,
    }));

    const rawScript = (raw.script || {}) as Record<string, unknown>;
    const cleanHook =
      sanitizeNarrationForTts(String(rawScript.hookText || '')) ||
      normalizedScenes[0]?.narration ||
      params.title;
    const cleanCta =
      sanitizeNarrationForTts(String(rawScript.callToAction || '')) ||
      'Let the final insight settle, then carry it into what comes next.';

    const creativeBrief = (raw.creativeBrief || {}) as GeneratedStoryboardPayload['creativeBrief'];
    const storyboard = (raw.storyboard || {}) as GeneratedStoryboardPayload['storyboard'];
    const derivedCharacterBible = [
      ...(storyBible.protagonist
        ? [
            {
              name: storyBible.protagonistName || storyBible.protagonistKeyNoun || 'Lead Protagonist',
              role: 'Protagonist (Locked Across All Scenes)',
              visualTraits: `${storyBible.canonical_character_token || storyBible.protagonist} · Color Grade: ${storyBible.color_grade_lock || globalStyle.palette} · Style: ${storyBible.canonical_visual_style}`,
            },
          ]
        : []),
      ...(storyBible.primary_vehicle && storyBible.primary_vehicle !== 'none'
        ? [
            {
              name: storyBible.primary_vehicle,
              role: 'Canonical Primary Vehicle',
              visualTraits: `Strictly locked to ${storyBible.primary_vehicle} (${storyBible.vehicleFamily})`,
            },
          ]
        : []),
    ];

    return {
      invalidCount,
      continuityRepairCount: continuityChecked.repairsMade.length,
      payload: {
        global_style: globalStyle,
        story_bible: storyBible,
        creativeBrief: {
          objective:
            creativeBrief.objective ||
            `Produce a ${params.targetDurationSec}s ${params.aspectRatio} story for ${params.targetPlatform}.`,
          targetAudience:
            creativeBrief.targetAudience ||
            'Focused creators and curious viewers looking for grounded visual stories.',
          toneAndPacing:
            creativeBrief.toneAndPacing ||
            `Audio-driven pacing (${wordBudget.minTotalWords}-${wordBudget.maxTotalWords} spoken words total) with 0.35s breathing room per cut.`,
          visualMotif: storyBible.setting || creativeBrief.visualMotif || globalStyle.setting_world,
          colorGrading: creativeBrief.colorGrading || globalStyle.palette,
        },
        script: {
          hookText: cleanHook,
          fullNarration: normalizedScenes.map((s) => s.narration).join(' '),
          callToAction: cleanCta,
          alternativeHooks: Array.isArray(rawScript.alternativeHooks)
            ? rawScript.alternativeHooks.map((h) => sanitizeNarrationForTts(String(h))).filter(Boolean)
            : [],
        },
        storyboard: {
          styleGuide:
            storyboard.styleGuide ||
            `${storyBible.canonical_visual_style} · ${globalStyle.time_of_day} · ${globalStyle.palette}`,
          continuityRules:
            storyboard.continuityRules ||
            `Protagonist: ${storyBible.protagonist || 'Subject'}. Vehicle: ${storyBible.primary_vehicle}. Setting: ${storyBible.setting}. ${globalStyle.negative_rules}`,
          characterBible:
            Array.isArray(storyboard.characterBible) && storyboard.characterBible.length > 0
              ? (storyBible.is_narrative_fiction || storyBible.is_stylized_fiction ? storyboard.characterBible : [])
              : derivedCharacterBible,
        },
        scenes: normalizedScenes,
      },
    };
  };

  const deterministicBuild = (): GeneratedStoryboardPayload => {
    const cleanSubject = sanitizeNarrationForTts(params.title) || 'This craft';
    const shortSubject = cleanSubject.split(/\s+/).slice(0, 4).join(' ');
    const shotAngles = [
      'Medium wide eye-level shot',
      'Over-the-shoulder close tracking shot',
      'Low-angle three-quarter front shot',
      'Wide scenic establishing shot',
      'Close-up tactile detail shot',
      'Medium side profile tracking shot',
    ];
    const cameras = [
      'Slow Dolly In',
      'Orbital Tracking Shot',
      'Crane Ascending',
      'Low-Angle Gimbal Push',
      'Macro Rack Focus',
    ];
    const transitions = ['Cross Dissolve', 'Match Cut', 'Dip to Black'];
    const audioCues = [
      'soft lo-fi piano, quiet room tone',
      'warm ambient synth pad, subtle texture',
      'minimal muted acoustic pulse, soft room air',
      'gentle lo-fi keys, light instrumental swell',
    ];

    const isFictionMode = baseStoryBible.mode === 'narrative_fiction' || baseStoryBible.mode === 'stylized_animation';
    const environmentActions = ['an unoccupied mountain landscape with wind moving through tall grass','weathered architecture and sunlight moving across empty stone surfaces','a close detail of leaves, water, and natural light with no people present','an empty coastal horizon with waves breaking against dark rock','quiet objects arranged naturally on a wooden work surface, no people'];
    const heroName = baseStoryBible.protagonistName || '';
    const heroSubject = heroName || 'the protagonist';
    const heroPossessive = heroName ? `${heroName}'s` : 'their';

    const fictionActions = [
      'standing on open terrain facing the distant horizon ahead',
      'checking a softly glowing wrist indicator while scanning the ridge',
      'moving steadily along the winding outer path toward the signal',
      'pausing beside an ancient ridge as a faint blue beacon glows ahead',
      'looking over their shoulder toward the distant silhouette of a tower',
      'crossing an open flat expanse beneath high drifting dust clouds',
      'raising a handheld scanner toward a pulsing signal in the distance',
      'stepping closer to the illuminated threshold along the rocky pass',
      'halting at the ridge overlook as the distant spire answers brightly',
      'standing firmly against the open expanse as the new chapter begins',
    ];
    const docActions = [
      'an authentic wide view of the real-world setting connected to the topic',
      'a close detail of relevant tools and materials in natural working light',
      'people collaborating naturally in an everyday environment related to the subject',
      'an unoccupied landscape that reflects the central theme',
      'a close detail of meaningful objects, textures, and surrounding architecture',
      'an editorial view of ordinary real-world activity connected to the subject',
      'natural light moving across a familiar public space',
      'a grounded view of the places and objects that shape everyday experience',
      'a quiet wide shot that gives the subject room and context',
      'a final environmental view with natural light and no staged hero figure',
    ];
    const sceneActions = isFictionMode ? fictionActions : docActions;

    const fictionNarrationTemplates = [
      `${heroName ? `${heroName} steps` : `${shortSubject} begins as ${heroSubject} steps`} into the open expanse before the horizon fades.`,
      `Ahead, a faint marker flickers once against the dark ridge.`,
      `${heroName || 'The explorer'} checks the narrow track and follows the quiet signal forward.`,
      `A steady blue pulse answers from a distant spire above the crater rim.`,
      `Wind drags fine dust across the stone floor while the distant beacon holds steady.`,
      `Every step reveals another weathered landmark left behind by whoever crossed here first.`,
      `Near the ridge pass, the faint transmission sharpens into a clear, repeating pattern.`,
      `${heroPossessive.charAt(0).toUpperCase() + heroPossessive.slice(1)} boots crunch over loose shale as the glowing tower draws closer.`,
      `At the threshold of the summit, the pale light widens across the silent basin.`,
      `${heroName || 'The traveler'} faces the open beacon ahead, finally ready to cross the ridge.`,
    ];
    const documentaryNarrationTemplates = [
      `${shortSubject} offers a useful lens on everyday choices and their effects.`,
      'Its meaning becomes clearer when we look carefully beyond the familiar first impression.',
      'Small details reveal how this idea shapes ordinary moments and larger personal decisions.',
      'The surrounding context matters as much as the central question itself in practice.',
      'Different experiences can help people understand the same lesson in new ways together.',
      'A thoughtful pause makes room for perspective rather than quick assumptions or reactions.',
      'The strongest insight often appears where evidence and lived experience meet clearly.',
      'That perspective connects the subject to the world beyond this single important moment.',
      'It leaves a practical question worth carrying into the next day with care.',
      'Consider what this means, and decide which lesson deserves your attention.',
    ];
    const narrationTemplates = isFictionMode
      ? fictionNarrationTemplates
      : documentaryNarrationTemplates;

    const rawDraftScenes: GeneratedStoryboardPayload['scenes'] = Array.from(
      { length: params.sceneCountToGenerate },
      (_, idx) => {
        const num = idx + 1;
        const angleCue = shotAngles[idx % shotAngles.length];
        const lightCue = baseGlobalStyle.is_dark_night_mood
          ? 'warm tungsten night light'
          : 'soft natural golden light';
        const rawNarration = narrationTemplates[idx % narrationTemplates.length];
        const repaired = repairOrRegenerateSceneNarration({
          rawNarration,
          sceneNumber: num,
          totalScenes: params.sceneCountToGenerate,
          topicTitle: cleanSubject,
          storyBible: baseStoryBible,
        });

        const isEnvironmentScene = idx % 3 === 0;
        const actionText = isEnvironmentScene ? environmentActions[Math.floor(idx / 3) % environmentActions.length] : sceneActions[idx % sceneActions.length];
        const shotType = isEnvironmentScene ? (idx % 2 === 0 ? 'establishing' : 'detail_insert') : 'subject_medium';
        const singleShot = buildSingleShotVisualPrompt({
          shotFraming: isEnvironmentScene ? 'Wide unoccupied establishing shot' : angleCue,
          subject: (isEnvironmentScene || !isFictionMode) ? '' : (baseStoryBible.canonical_character_token
            ? baseStoryBible.canonical_character_token
            : baseStoryBible.protagonist
            ? `exactly ${baseStoryBible.protagonist}`
            : cleanSubject),
          action: actionText,
          setting: baseStoryBible.setting,
          lighting: lightCue,
          artStyle: baseStoryBible.canonical_visual_style,
          narration: repaired.narration,
          storyBible: baseStoryBible,
          globalStyle: baseGlobalStyle,
          shotType,
          entitiesInShot: isEnvironmentScene ? [] : (baseStoryBible.entities || []).map((entity) => entity.name),
        });
        const stockQuery = extractCleanStockQuery(
          `${cleanSubject} ${actionText} ${baseStoryBible.setting}`,
          baseGlobalStyle
        );

        return {
          sceneNumber: num,
          chapterTitle:
            params.formatType === 'long_form' ? `Chapter ${Math.ceil(num / 3)}: Sequence` : 'Main Sequence',
          title: `Scene ${String(num).padStart(2, '0')} — ${cleanSubject}`,
          narration: repaired.narration,
          narrationText: repaired.narration,
          audio_cue: audioCues[idx % audioCues.length],
          visual_prompt: singleShot,
          negative_prompt: ANTI_COLLAGE_NEGATIVE_PROMPT,
          stock_query: stockQuery,
          must_match_lighting: `${baseGlobalStyle.time_of_day}, ${lightCue}`,
          shot_type: shotType,
          entities_in_shot: isEnvironmentScene ? [] : (baseStoryBible.entities || []).map((entity) => entity.name),
          visualDescription: (isEnvironmentScene || !isFictionMode) ? actionText : `${angleCue} showing ${baseStoryBible.canonical_character_token || baseStoryBible.protagonist || cleanSubject} ${actionText}`,
          imagePrompt: singleShot,
          videoPrompt: `${singleShot}. ${cameras[idx % cameras.length]}`,
          cameraMovement: cameras[idx % cameras.length],
          lightingNotes: `${baseGlobalStyle.time_of_day}, ${lightCue}`,
          transitionType: transitions[idx % transitions.length],
          textOverlay: '',
          requiresAiVisualMetaphor:
            baseStoryBible.is_stylized_fiction ||
            Boolean(baseStoryBible.is_narrative_fiction) ||
            detectVisualMetaphorRequirement(singleShot, repaired.narration),
        };
      }
    );

    const validated = validateStoryContinuityAndRepair({
      scenes: rawDraftScenes,
      storyBible: baseStoryBible,
      globalStyle: baseGlobalStyle,
    });
    const scenes = validated.scenes.map((sc) => ({
      ...sc,
      narrationText: sc.narration,
      imagePrompt: sc.visual_prompt,
      videoPrompt: `${sc.visual_prompt}. ${sc.cameraMovement}`,
    }));

    return {
      global_style: baseGlobalStyle,
      story_bible: baseStoryBible,
      creativeBrief: {
        objective: `Produce an audio-driven ${params.targetDurationSec}s ${params.formatType.replace('_', '-')} production for ${params.targetPlatform}.`,
        targetAudience: 'Creators and viewers seeking cohesive, focused visual storytelling.',
        toneAndPacing: `Natural spoken cadence (${wordBudget.minTotalWords}-${wordBudget.maxTotalWords} words) with 0.35s breathing room per scene.`,
        visualMotif: baseStoryBible.setting || baseGlobalStyle.setting_world,
        colorGrading: baseGlobalStyle.palette,
      },
      script: {
        hookText: scenes[0]?.narration || `${cleanSubject} changes when everything slows down.`,
        fullNarration: scenes.map((s) => s.narration).join(' '),
        callToAction: 'Save this routine and follow for the next visual breakdown.',
        alternativeHooks: [
          `What happens when ${cleanSubject} runs with total focus?`,
          `In the next ${params.targetDurationSec} seconds, see how ${cleanSubject} locks into place.`,
        ],
      },
      storyboard: {
        styleGuide: `${baseStoryBible.canonical_visual_style} · ${baseGlobalStyle.time_of_day} · ${baseGlobalStyle.palette}`,
        continuityRules: `Protagonist: ${baseStoryBible.protagonist || 'Subject'}. Vehicle: ${baseStoryBible.primary_vehicle}. ${baseGlobalStyle.negative_rules}`,
        characterBible: baseStoryBible.protagonist
          ? [
              {
                name: baseStoryBible.protagonistKeyNoun || 'Lead Protagonist',
                role: 'Protagonist (Locked Across All Scenes)',
                visualTraits: `${baseStoryBible.protagonist} · ${baseStoryBible.canonical_visual_style}`,
              },
            ]
          : [],
      },
      scenes,
    };
  };

  const failoverRun = await unifiedProviderRegistry.executeWithFailover<{
    payload: GeneratedStoryboardPayload;
    modelUsed: string;
  }>(
    {
      capability: 'text',
      skipLiveApis: params.skipLiveApis,
      aspectRatio: params.aspectRatio,
    },
    async (ctx) => {
      if (ctx.provider.id === 'ollama_cloud') {
        if (!cfg.ollama.configured || !cfg.ollama.apiKey) return null;
        let correctionHint = '';
        for (let attempt = 0; attempt < 2; attempt++) {
          const modelId = ctx.modelId || cfg.ollama.defaultModel;
          const res = await fetch(`${cfg.ollama.baseUrl}/chat/completions`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${cfg.ollama.apiKey}`,
            },
            signal: AbortSignal.timeout(Math.min(ctx.timeoutMs, 24000)),
            body: JSON.stringify({
              model: modelId,
              response_format: { type: 'json_object' },
              messages: [
                {
                  role: 'system',
                  content:
                    'You are StoryFrame AI Multi-Agent Orchestrator. Output ONLY strict valid JSON with keys:\n' +
                    '- global_style: {time_of_day, palette, setting_world, camera_style, negative_rules}\n' +
                    '- story_bible: {protagonist, protagonistName, outfit_lock, canonical_character_token, primary_vehicle, setting, color_grade_lock, canonical_visual_style}\n' +
                    '- creativeBrief: {objective, targetAudience, toneAndPacing, visualMotif, colorGrading}\n' +
                    '- script: {hookText, fullNarration, callToAction, alternativeHooks: string[]}\n' +
                    '- storyboard: {styleGuide, continuityRules, characterBible: [{name, role, visualTraits}]}\n' +
                    '- scenes: [{sceneNumber, chapterTitle, title, narration, audio_cue, visual_prompt, stock_query, must_match_lighting, video_prompt, cameraMovement, transitionType, textOverlay, requires_ai_visual}]\n\n' +
                    'STRICT RULES FOR EVERY SCENE:\n' +
                    '1) Lock media_strategy and canonical style FIRST. Only narrative_fiction/stylized_animation may create a named protagonist; documentary_explainer/cinematic_essay MUST set protagonistName=null, protagonist=null, characterBible=[], and must never invent a narrator or fictional person. Preserve only real people explicitly named in the user prompt. Use one locked visual medium/style across all scenes.\n' +
                    '2) Every visual_prompt MUST be under 55 words describing ONE single continuous camera shot. Avoid rigid full-figure staging boilerplate. Keep faces naturally framed with headroom. At least 30% of scenes must be environment_only/detail_insert shots with no people at all (landscapes, architecture, objects, light, nature). Match literal color cues from narration. NEVER include collage/grid/montage/storyboard/multiple/newspaper/posters/signs/billboard/quoted text or black-and-white.\n' +
                    '3) NEVER contradict primary_vehicle and NEVER repeat the same core action/verb across consecutive scenes.\n' +
                    '4) In fiction/story mode, NEVER inject generic productivity, hustle, or self-help quotes (e.g. "One deliberate hour of calm execution..."). Every single narration line must advance the story seamlessly, introducing the protagonist name in Scene 1. Ban awkward phrasing ("alone silhouette"), avoid repeating the same word/root in one line ("alone ... lone"), and limit recurring motifs ("heartbeat", "breath") to at most once per video.\n' +
                    '5) "narration" MUST read like natural spoken human storytelling — NEVER end any sentence with forced filler adverbs ("deeply", "silently", "brightly", "softly", "still", "above", "tonight") and include ZERO meta/camera/style words ("the camera", "pulls away", "morphs into", "warm amber", "navy", "final loop", "frame", "scene", "visual").\n' +
                    '6) ZERO brackets [...], ZERO parentheses (...), ZERO stage/music/SFX directions inside narration (put sound/music strictly in "audio_cue").\n' +
                    `7) Total spoken words across ALL scenes MUST stay strictly between ${wordBudget.minTotalWords} and ${wordBudget.maxTotalWords} words (~${wordBudget.wordsPerScene} words/scene) so final duration lands between ${wordBudget.minDurationSec}s and ${wordBudget.maxDurationSec}s.\n` +
                    '8) Keep every textOverlay to max 4 uppercase words.',
                },
                {
                  role: 'user',
                  content: `Create a ${params.targetDurationSec}s ${params.formatType} (${params.aspectRatio}) video production plan for "${params.title}" targeting ${params.targetPlatform} in "${baseStoryBible.canonical_visual_style}" style. Brief: ${params.prompt}. Canonical Story Bible baseline: ${JSON.stringify(baseStoryBible)}. Global Visual Bible baseline: ${JSON.stringify(baseGlobalStyle)}. Generate exactly ${params.sceneCountToGenerate} distinct non-repeating scenes.${params.partNote || ''}${correctionHint}`,
                },
              ],
            }),
          });
          if (res.status === 429 || res.status >= 500) {
            throw new ProviderInvocationError(`Ollama Cloud HTTP ${res.status}`, {
              statusCode: res.status,
              retryAfterMs: parseRetryAfterMs(res.headers.get('retry-after')),
              retryable: true,
            });
          }
          if (!res.ok) return null;

          const data = await readJsonResponseWithLimit<any>(res, 2 * 1024 * 1024) ?? {};
          const rawContent = String(data.choices?.[0]?.message?.content || '{}')
            .replace(/^```(?:json)?\s*/i, '')
            .replace(/\s*```$/i, '')
            .trim();
          const parsed = JSON.parse(rawContent) as Record<string, unknown>;
          if (Array.isArray(parsed.scenes) && parsed.scenes.length > 0) {
            const normalized = normalizeAndRepairLlmPayload(parsed);
            const totalWords = normalized.payload.scenes.reduce(
              (sum, s) => sum + s.narration.split(/\s+/).filter(Boolean).length,
              0
            );
            const narrationOutOfBudget =
              totalWords < wordBudget.minTotalWords || totalWords > wordBudget.maxTotalWords;
            const draftNeedsRepair =
              normalized.invalidCount > Math.ceil(normalized.payload.scenes.length * 0.25) ||
              normalized.continuityRepairCount > 2 ||
              narrationOutOfBudget;
            if (draftNeedsRepair) {
              if (attempt === 0) {
                correctionHint = ` REJECTED PREVIOUS DRAFT: Keep total spoken narration strictly within ${wordBudget.minTotalWords}-${wordBudget.maxTotalWords} words (got ${totalWords}), zero contradicting vehicles, zero duplicate consecutive actions, zero trailing filler adverbs, zero camera/palette meta words, and short single-shot visual_prompts without collage/text triggers.`;
                continue;
              }
              console.warn(`[StoryFrame Script QA] rejected second draft; narrationWords=${totalWords} target=${wordBudget.minTotalWords}-${wordBudget.maxTotalWords}; using deterministic fallback.`);
              return null;
            }
            return { payload: normalized.payload, modelUsed: modelId };
          }
          break;
        }
        return null;
      }

      return {
        payload: deterministicBuild(),
        modelUsed: 'deterministic-storyboard-v3',
      };
    }
  );

  return {
    payload: failoverRun.result.payload,
    providerUsed: failoverRun.providerUsed,
    modelUsed: failoverRun.result.modelUsed,
    latencyMs: Date.now() - start,
  };
}

/**
 * Helper to construct Everypixel Labs Authorization headers supporting:
 * 1) EVERYPIXEL_CLIENT_ID + EVERYPIXEL_CLIENT_SECRET (HTTP Basic)
 * 2) EVERYPIXEL_API_KEY formatted as "client_id:client_secret" (HTTP Basic)
 * 3) Standalone EVERYPIXEL_API_KEY token (Bearer, with Basic fallback)
 */
export function buildEverypixelAuthHeaders(cfg: ReturnType<typeof getServerEnvConfig>): string[] {
  const headers: string[] = [];
  if (cfg.everypixel.clientId && cfg.everypixel.clientSecret) {
    headers.push(
      `Basic ${Buffer.from(`${cfg.everypixel.clientId.trim()}:${cfg.everypixel.clientSecret.trim()}`).toString('base64')}`
    );
  }
  const rawKey = cfg.everypixel.apiKey?.trim() || '';
  if (rawKey) {
    if (rawKey.includes(':')) {
      headers.push(`Basic ${Buffer.from(rawKey).toString('base64')}`);
    } else {
      headers.push(`Bearer ${rawKey}`);
      headers.push(`Basic ${Buffer.from(`${rawKey}:`).toString('base64')}`);
    }
  }
  return Array.from(new Set(headers));
}

const SCENE_CAMERA_VARIATIONS = [
  'wide establishing composition',
  'close-up tactile framing',
  'low-angle dramatic perspective',
  'atmospheric overhead depth',
  'clean editorial three-quarter angle',
  'shallow depth-of-field subject focus',
];

/**
 * Required Cloudflare Vision QA check on generated still images.
 * Missing credentials, transport failures, and malformed model responses fail closed:
 * an image is never accepted as scene-relevant without an explicit positive verdict.
 */
function logImageProviderDiagnostic(event: string, details: Record<string, unknown> = {}): void {
  console.warn(JSON.stringify({
    ts: new Date().toISOString(),
    level: 'warn',
    category: 'image_provider_diagnostic',
    event,
    ...details,
  }));
}

function summarizeCloudflareEnvelopeMessages(value: unknown): Array<{ code?: number | string; message: string }> {
  if (!Array.isArray(value)) return [];
  return value.slice(0, 3).flatMap((item) => {
    if (!item || typeof item !== 'object') return [];
    const record = item as Record<string, unknown>;
    const rawMessage = typeof record.message === 'string' ? record.message : '';
    const message = rawMessage
      .replace(/Bearer\s+[^\s"']+/gi, 'Bearer [redacted]')
      .replace(/(?:api[_ -]?key|token|secret)\s*[:=]\s*[^,\s"']+/gi, '[credential redacted]')
      .replace(/https?:\/\/[^\s"']+/gi, '[url]')
      .slice(0, 160);
    const code = typeof record.code === 'number' || typeof record.code === 'string'
      ? record.code
      : undefined;
    return [{ ...(code !== undefined ? { code } : {}), message }];
  });
}

async function safeProviderErrorDetail(res: Response): Promise<string> {
  const bytes = await readResponseBodyWithLimit(res, 4096);
  return (bytes?.toString('utf8') || '')
    .replace(/Bearer\s+[^\s"']+/gi, 'Bearer [redacted]')
    .replace(/(?:api[_ -]?key|token|secret)\s*[:=]\s*[^,\s"']+/gi, '[credential redacted]')
    .replace(/https?:\/\/[^\s"']+/gi, '[url]')
    .slice(0, 220);
}

function describeCloudflareFetchFailure(
  error: unknown,
  signal: AbortSignal
): { kind: 'network' | 'timeout' | 'aborted'; errorType: string; detail: string } {
  const getField = (value: unknown, field: string): unknown =>
    value && typeof value === 'object' ? (value as Record<string, unknown>)[field] : undefined;
  const signalReason = signal.aborted ? signal.reason : undefined;
  const names = [getField(error, 'name'), getField(signalReason, 'name')];
  const kind = names.includes('TimeoutError')
    ? 'timeout'
    : signal.aborted || names.includes('AbortError')
      ? 'aborted'
      : 'network';

  const parts: string[] = [];
  const seen = new Set<unknown>();
  let current = error;
  for (let depth = 0; current !== undefined && depth < 3 && !seen.has(current); depth += 1) {
    seen.add(current);
    const name = getField(current, 'name');
    const message = current instanceof Error
      ? current.message
      : typeof current === 'string'
        ? current
        : '';
    const code = getField(current, 'code');
    const label = typeof name === 'string' && name ? name : depth === 0 ? 'Error' : 'Cause';
    const safeMessage = message
      .replace(/Bearer\s+[^\s"']+/gi, 'Bearer [redacted]')
      .replace(/(?:api[_ -]?key|token|secret)\s*[:=]\s*[^,\s"']+/gi, '[credential redacted]')
      .replace(/https?:\/\/[^\s"']+/gi, '[url]')
      .slice(0, 180);
    const safeCode = typeof code === 'string' && /^[A-Z0-9_-]{1,40}$/i.test(code)
      ? ` [${code}]`
      : '';
    parts.push(`${label}${safeCode}${safeMessage ? `: ${safeMessage}` : ''}`);
    current = getField(current, 'cause');
  }

  return {
    kind,
    errorType: typeof names[0] === 'string' ? names[0].slice(0, 60) : 'Error',
    detail: parts.length ? parts.join(' | cause: ').slice(0, 360) : 'Unknown fetch error',
  };
}

export function extractFirstVisionQaJsonObject(rawDescription: string): string | null {
  const start = rawDescription.indexOf('{');
  if (start < 0) return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let index = start; index < rawDescription.length; index += 1) {
    const char = rawDescription[index];
    if (inString) {
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') inString = true;
    else if (char === '{') depth += 1;
    else if (char === '}') {
      depth -= 1;
      if (depth === 0) return rawDescription.slice(start, index + 1);
    }
  }
  return null;
}

export function evaluateVisionQaDescription(
  rawDescription: string,
  options: { requireStyle?: boolean } = {}
): { passed: boolean; reason?: string } {
  const jsonObject = extractFirstVisionQaJsonObject(rawDescription);
  if (!jsonObject) return { passed: false, reason: 'Vision QA returned no structured verdict.' };

  let verdict: {
    isCollageOrGrid?: boolean;
    hasFloatingLogoOrText?: boolean;
    hasDuplicateHero?: boolean;
    isSceneRelevant?: boolean;
    isStyleConsistent?: boolean;
    detectedSubjects?: string;
    reason?: string;
  };
  try {
    verdict = JSON.parse(jsonObject);
  } catch {
    return { passed: false, reason: 'Vision QA returned malformed JSON.' };
  }

  const requiredFlags = ['isCollageOrGrid', 'hasFloatingLogoOrText', 'hasDuplicateHero', 'isSceneRelevant'];
  if (!requiredFlags.every((key) => typeof verdict[key as keyof typeof verdict] === 'boolean')) {
    return { passed: false, reason: 'Vision QA returned an incomplete safety verdict.' };
  }
  if (options.requireStyle && typeof verdict.isStyleConsistent !== 'boolean') {
    return { passed: false, reason: 'Vision QA returned no locked-style verdict.' };
  }
  if (verdict.isCollageOrGrid) return { passed: false, reason: 'Vision QA flagged multi-panel collage/grid.' };
  if (verdict.hasFloatingLogoOrText) return { passed: false, reason: 'Vision QA flagged floating logo, sticker overlay, or garbled text.' };
  if (verdict.hasDuplicateHero) return { passed: false, reason: 'Vision QA flagged duplicate hero characters in frame.' };
  if (verdict.isSceneRelevant !== true) {
    return {
      passed: false,
      reason: `Vision QA did not confirm scene relevance: ${String(verdict.reason || verdict.detectedSubjects || 'no positive scene match verdict').slice(0, 220)}`,
    };
  }
  if (options.requireStyle && verdict.isStyleConsistent !== true) {
    return { passed: false, reason: 'Vision QA did not confirm consistency with the locked visual style.' };
  }
  return { passed: true };
}

export const CLOUDFLARE_VISION_QA_MODEL_ID = '@cf/moondream/moondream3.1-9B-A2B';

export function buildCloudflareVisionQaRequest(
  params: {
    dataUri: string;
    protagonistHint?: string;
    expectedScenePrompt?: string;
    narrationText?: string;
    expectedStyle?: string;
  },
  options: { strictFormat?: boolean } = {}
): {
  task: 'query';
  image: string;
  question: string;
  reasoning: false;
  max_tokens: number;
  stream: false;
} {
  const scene = (params.expectedScenePrompt || '').slice(0, options.strictFormat ? 420 : 700);
  const narration = (params.narrationText || '').slice(0, options.strictFormat ? 220 : 350);
  const style = (params.expectedStyle || '').slice(0, options.strictFormat ? 180 : 300);
  const schema = '{"isCollageOrGrid":false,"hasFloatingLogoOrText":false,"hasDuplicateHero":false,"isSceneRelevant":true,"isStyleConsistent":true,"detectedSubjects":"short list","reason":"short explanation"}';
  const question = options.strictFormat
    ? `Inspect this image for the requested scene. Scene: "${scene}". Narration: "${narration}". Style: "${style}". Check for collage/grid, floating text/logo, duplicate ${params.protagonistHint || 'main hero'}, scene mismatch, and style mismatch. Output exactly one JSON object with boolean fields isCollageOrGrid, hasFloatingLogoOrText, hasDuplicateHero, isSceneRelevant, isStyleConsistent, plus detectedSubjects and reason. No markdown or other text. Example shape: ${schema}. Never guess: set isSceneRelevant=false if the image does not clearly match.`
    : `Compare the image to this exact intended scene. SCENE PROMPT: "${scene}". NARRATION: "${narration}". LOCKED VISUAL STYLE: "${style}". Reply ONLY valid JSON: {"isCollageOrGrid":boolean,"hasFloatingLogoOrText":boolean,"hasDuplicateHero":boolean,"isSceneRelevant":boolean,"isStyleConsistent":boolean,"detectedSubjects":"short list","reason":"short explanation"}. Set isSceneRelevant=false when the main visible subject/action does not clearly match the scene prompt and narration, including unrelated sports, football players, vehicles, professions, settings, or random stock imagery not requested. Set isStyleConsistent=false when the image visibly changes the locked medium or art direction; when no locked style is provided, set it true. Do not reject merely for a different camera angle or reasonable visual metaphor. Also check for collage/grid, floating sticker/logo/garbled text, and duplicate ${params.protagonistHint || 'main hero'}.`;
  return {
    task: 'query',
    image: params.dataUri,
    question,
    reasoning: false,
    // Leave room for a complete structured verdict; truncated JSON cannot pass QA.
    max_tokens: 512,
    // Workers AI defaults Moondream query responses to streaming; QA needs a complete JSON envelope.
    stream: false,
  };
}

export function extractCloudflareVisionQaAnswer(payload: unknown): string {
  if (!payload || typeof payload !== 'object') return '';
  const result = (payload as {
    result?: { answer?: unknown; description?: unknown; response?: unknown };
  }).result;
  return String(result?.answer ?? result?.description ?? result?.response ?? '').trim();
}

async function checkImageWithVisionModel(params: {
  dataUri: string;
  protagonistHint?: string;
  expectedStyle?: string;
  expectedScenePrompt?: string;
  narrationText?: string;
}): Promise<{ passed: boolean; reason?: string }> {
  const cfg = getServerEnvConfig();
  if (
    !cfg.cloudflare.workersAiConfigured ||
    !cfg.cloudflare.apiToken ||
    !cfg.cloudflare.accountId
  ) {
    return { passed: false, reason: 'Vision QA is unavailable because Cloudflare Workers AI is not configured.' };
  }
  if (!params.dataUri.startsWith('data:image/')) {
    return { passed: false, reason: 'Vision QA received an unsupported image payload.' };
  }
  if (!/^data:image\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=\s]+$/i.test(params.dataUri)) {
    return { passed: false, reason: 'Vision QA received a malformed image payload.' };
  }
  try {
    const accountId = cfg.cloudflare.accountId.trim();
    const apiToken = cfg.cloudflare.apiToken.trim();
    const endpoint = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/ai/run/${CLOUDFLARE_VISION_QA_MODEL_ID}`;
    const invokeVision = async (strictFormat: boolean): Promise<{ ok: boolean; status: number; answer: string; detail?: string }> => {
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiToken}`,
          'Content-Type': 'application/json',
        },
        signal: AbortSignal.timeout(4500),
        body: JSON.stringify(buildCloudflareVisionQaRequest(params, { strictFormat })),
      });
      if (!response.ok) {
        return { ok: false, status: response.status, answer: '', detail: await safeProviderErrorDetail(response) };
      }
      const payload: unknown = await readJsonResponseWithLimit<any>(response, 2 * 1024 * 1024);
      const answer = extractCloudflareVisionQaAnswer(payload);
      const envelope = payload && typeof payload === 'object' ? payload as Record<string, unknown> : null;
      const resultValue = envelope?.result;
      const result = resultValue && typeof resultValue === 'object' && !Array.isArray(resultValue)
        ? resultValue as Record<string, unknown>
        : null;
      const rawAnswer = result?.answer ?? result?.description ?? result?.response;
      const errors = summarizeCloudflareEnvelopeMessages(envelope?.errors);
      const messages = summarizeCloudflareEnvelopeMessages(envelope?.messages);
      logImageProviderDiagnostic('vision_response_received', {
        strictFormat,
        httpStatus: response.status,
        contentType: response.headers.get('content-type') || 'unknown',
        success: typeof envelope?.success === 'boolean' ? envelope.success : 'unknown',
        envelopeKeys: envelope ? Object.keys(envelope).slice(0, 12) : [],
        resultType: resultValue === null ? 'null' : Array.isArray(resultValue) ? 'array' : typeof resultValue,
        resultKeys: result ? Object.keys(result).slice(0, 12) : [],
        errorCount: Array.isArray(envelope?.errors) ? envelope.errors.length : 0,
        errors,
        messageCount: Array.isArray(envelope?.messages) ? envelope.messages.length : 0,
        messages,
        answerType: rawAnswer === null ? 'null' : Array.isArray(rawAnswer) ? 'array' : typeof rawAnswer,
        answerLength: answer.length,
        finishReason: typeof result?.finish_reason === 'string' ? result.finish_reason.slice(0, 40) : undefined,
      });
      return { ok: true, status: response.status, answer };
    };

    const first = await invokeVision(false);
    if (!first.ok) {
      logImageProviderDiagnostic('vision_http_error', { statusCode: first.status, detail: first.detail });
      return { passed: false, reason: `Vision QA request failed with HTTP ${first.status}.` };
    }
    let decision = evaluateVisionQaDescription(first.answer, { requireStyle: Boolean(params.expectedStyle) });

    // Moondream sometimes answers the first query in prose despite the JSON instruction.
    // Retry once with a shorter, schema-explicit prompt; never infer approval from prose.
    if (!decision.passed && (
      decision.reason === 'Vision QA returned no structured verdict.' ||
      decision.reason === 'Vision QA returned malformed JSON.'
    )) {
      const retry = await invokeVision(true);
      if (retry.ok) {
        decision = evaluateVisionQaDescription(retry.answer, { requireStyle: Boolean(params.expectedStyle) });
      } else {
        logImageProviderDiagnostic('vision_retry_http_error', { statusCode: retry.status, detail: retry.detail });
      }
    }
    if (!decision.passed) {
      logImageProviderDiagnostic('vision_invalid_or_rejected_verdict', { reason: decision.reason });
    }
    return decision;
  } catch (error) {
    logImageProviderDiagnostic('vision_request_failed', { error: error instanceof Error ? error.message.slice(0, 160) : 'unknown' });
    return { passed: false, reason: 'Vision QA request failed; candidate rejected rather than bypassing semantic checks.' };
  }
}

async function runQaGateOnRemoteOrDataVisual(params: {
  sourceUrl: string;
  targetAspectRatio: string;
  globalStyle?: GlobalStyleBible | null;
  storyBible?: StoryBible | null;
  runVisionCheck?: boolean;
  expectedScenePrompt?: string;
  narrationText?: string;
}): Promise<{ passed: boolean; reasons: string[]; autoCropFilter?: string }> {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sf-visqa-'));
  const reject = (stage: string, reason: string) => {
    logImageProviderDiagnostic('visual_qa_rejected', {
      sourceKind: params.sourceUrl.startsWith('data:') ? 'data-uri' : 'remote',
      stage,
      reasons: [reason],
    });
    return { passed: false, reasons: [reason] };
  };
  try {
    let targetFile: string | null = null;
    if (params.sourceUrl.startsWith('data:')) {
      const decoded = decodeVisualDataUri(params.sourceUrl);
      if (!decoded) return reject('candidate_size', 'Data URI visual payload is invalid or exceeds the 25 MB safe limit.');
      const ext = decoded.mime.includes('png') ? 'png' : decoded.mime.includes('webp') ? 'webp' : 'jpg';
      targetFile = path.join(tmpDir, `candidate.${ext}`);
      await fs.writeFile(targetFile, decoded.bytes);
    } else if (params.sourceUrl.startsWith('http')) {
      const safe = validateSafeExternalUrl(params.sourceUrl);
      if (!safe.valid) return reject('input_validation', 'Blocked unsafe external URL.');
      const res = await fetchSafeExternalUrl(params.sourceUrl, {
        headers: { 'User-Agent': 'StoryFrame-VisualQAGate/1.0' },
        signal: AbortSignal.timeout(8000),
        redirect: 'error',
      }).catch(() => null);
      if (!res?.ok) return reject('candidate_fetch', 'Candidate fetch failed.');
      const buf = await readResponseBodyWithLimit(res, 25 * 1024 * 1024);
      if (!buf || buf.byteLength < 512) {
        return reject('candidate_size', 'Candidate file size out of safe bounds.');
      }
      const ct = (res.headers.get('content-type') || '').toLowerCase();
      const ext = ct.includes('mp4') || params.sourceUrl.includes('.mp4') ? 'mp4' : ct.includes('png') ? 'png' : 'jpg';
      targetFile = path.join(tmpDir, `candidate.${ext}`);
      await fs.writeFile(targetFile, buf);
    }

    if (!targetFile) return reject('input_validation', 'Unsupported visual URL format.');
    const decision = await inspectVisualAssetQuality({
      filePath: targetFile,
      targetAspectRatio: params.targetAspectRatio,
      globalStyle: params.globalStyle,
    });
    if (!decision.passed) {
      logImageProviderDiagnostic('visual_qa_rejected', {
        sourceKind: params.sourceUrl.startsWith('data:') ? 'data-uri' : 'remote',
        stage: 'frame_metrics',
        reasons: decision.reasons.slice(0, 8),
        luminance: {
          average: Number(decision.metrics.avgLuminanceY.toFixed(1)),
          darkPixelRatio: Number((decision.metrics.darkPixelRatio ?? 0).toFixed(3)),
          brightPixelRatio: Number((decision.metrics.brightPixelRatio ?? 0).toFixed(3)),
        },
      });
      return {
        passed: false,
        reasons: decision.reasons,
        autoCropFilter: decision.autoCropFilter,
      };
    }

    if (params.runVisionCheck && !targetFile.toLowerCase().endsWith('.mp4')) {
      const imageBytes = await fs.readFile(targetFile);
      const lowerTargetFile = targetFile.toLowerCase();
      const imageMime = lowerTargetFile.endsWith('.png') ? 'image/png'
        : lowerTargetFile.endsWith('.webp') ? 'image/webp' : 'image/jpeg';
      const vision = await checkImageWithVisionModel({
        dataUri: `data:${imageMime};base64,${imageBytes.toString('base64')}`,
        protagonistHint: params.storyBible?.protagonist,
        expectedStyle: params.storyBible?.canonical_visual_style || params.globalStyle?.camera_style,
        expectedScenePrompt: params.expectedScenePrompt,
        narrationText: params.narrationText,
      });
      if (!vision.passed) {
        logImageProviderDiagnostic('visual_qa_rejected', {
          sourceKind: params.sourceUrl.startsWith('data:') ? 'data-uri' : 'remote',
          stage: 'vision',
          reasons: [vision.reason || 'Vision QA flagged scene relevance, collage, or overlay defect.'],
        });
        return {
          passed: false,
          reasons: [vision.reason || 'Vision QA flagged scene relevance, collage, or overlay defect.'],
          autoCropFilter: decision.autoCropFilter,
        };
      }
    }

    return {
      passed: true,
      reasons: [],
      autoCropFilter: decision.autoCropFilter,
    };
  } catch (error) {
    logImageProviderDiagnostic('visual_qa_internal_error', { error: error instanceof Error ? error.message.slice(0, 160) : 'unknown' });
    return { passed: false, reasons: ['Visual QA could not complete; candidate rejected fail-closed.'] };
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

async function tryPexelsImageCandidate(params: {
  apiKey: string;
  query: string;
  aspectRatio: string;
  sceneIdx: number;
  excludeSet: Set<string>;
  globalStyle?: GlobalStyleBible | null;
}): Promise<string | null> {
  const orientation =
    params.aspectRatio === '9:16'
      ? 'portrait'
      : params.aspectRatio === '1:1'
      ? 'square'
      : 'landscape';

  const basePage = 1 + Math.floor(params.sceneIdx / 6);
  for (const pageOffset of [0, 1]) {
    const page = basePage + pageOffset;
    const res = await fetch(
      `https://api.pexels.com/v1/search?query=${encodeURIComponent(params.query)}&orientation=${orientation}&per_page=15&page=${page}`,
      {
        headers: { Authorization: params.apiKey },
        signal: AbortSignal.timeout(6500),
      }
    ).catch((error) => {
      logImageProviderDiagnostic('pexels_network_error', { page, error: error instanceof Error ? error.message.slice(0, 160) : 'unknown' });
      return null;
    });
    if (!res?.ok) {
      logImageProviderDiagnostic('pexels_http_error', { page, statusCode: res?.status ?? null, detail: res ? await safeProviderErrorDetail(res) : 'No HTTP response' });
      continue;
    }

    const data = await readJsonResponseWithLimit<any>(res, 2 * 1024 * 1024);
    const photos: Array<{ alt?: string; url?: string; width?: number; height?: number; src?: { large2x?: string; large?: string } }> =
      Array.isArray(data?.photos) ? data.photos : [];
    if (photos.length === 0) {
      logImageProviderDiagnostic('pexels_empty_results', { page });
      continue;
    }

    for (let i = 0; i < Math.min(photos.length, 10); i++) {
      const candidate = photos[(params.sceneIdx + i) % photos.length];
      const url = candidate?.src?.large2x || candidate?.src?.large;
      if (!url || params.excludeSet.has(url)) continue;

      const relevance = evaluateStockMetadataRelevance(
        `${candidate?.alt || ''} ${candidate?.url || ''}`,
        params.globalStyle
      );
      if (!relevance.accepted) {
        logImageProviderDiagnostic('pexels_metadata_rejected', { page, candidateIndex: i, reason: String((relevance as any).reason || 'metadata relevance rejected').slice(0, 140) });
        continue;
      }

      const qa = await runQaGateOnRemoteOrDataVisual({
        sourceUrl: url,
        targetAspectRatio: params.aspectRatio,
        globalStyle: params.globalStyle,
        expectedScenePrompt: params.query,
        narrationText: params.query,
        runVisionCheck: true,
      });
      if (qa.passed) {
        logImageProviderDiagnostic('pexels_candidate_accepted', { page, candidateIndex: i });
        return url;
      }
      logImageProviderDiagnostic('pexels_qa_rejected', { page, candidateIndex: i, reasons: qa.reasons.slice(0, 3) });
    }
  }
  logImageProviderDiagnostic('pexels_exhausted', { sceneIndex: params.sceneIdx });
  return null;
}

async function tryLeonardoImageCandidate(params: {
  apiKey: string;
  prompt: string;
  negativePrompt?: string;
  aspectRatio: string;
  excludeSet: Set<string>;
  seed?: number;
}): Promise<{ imageUrl: string | null; failureReason: string }> {
  const dims =
    params.aspectRatio === '9:16'
      ? { width: 576, height: 1024 }
      : params.aspectRatio === '1:1'
      ? { width: 768, height: 768 }
      : { width: 1024, height: 576 };

  const createRes = await fetch('https://cloud.leonardo.ai/api/rest/v1/generations', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      Authorization: `Bearer ${params.apiKey.trim()}`,
    },
    signal: AbortSignal.timeout(9000),
    body: JSON.stringify({
      prompt: params.prompt.slice(0, 480),
      negative_prompt: params.negativePrompt || ANTI_COLLAGE_NEGATIVE_PROMPT,
      width: dims.width,
      height: dims.height,
      num_images: 1,
      alchemy: true,
      modelId: 'de7d3faf-762f-48e0-b3b7-9d0ac3a3fcf3',
      ...(params.seed ? { seed: params.seed } : {}),
    }),
  }).catch((error) => {
    logImageProviderDiagnostic('leonardo_create_network_error', { error: error instanceof Error ? error.message.slice(0, 160) : 'unknown' });
    return null;
  });

  if (!createRes?.ok) {
    const detail = createRes ? await safeProviderErrorDetail(createRes) : 'No HTTP response';
    logImageProviderDiagnostic('leonardo_create_http_error', { statusCode: createRes?.status ?? null, detail });
    return {
      imageUrl: null,
      failureReason: `Leonardo image request failed${createRes ? ` with HTTP ${createRes.status}` : ''}: ${detail}`,
    };
  }
  const createData = await readJsonResponseWithLimit<any>(createRes, 2 * 1024 * 1024);
  const generationId = createData?.sdGenerationJob?.generationId;
  if (!generationId) {
    return { imageUrl: null, failureReason: 'Leonardo returned no generation ID.' };
  }

  let failureReason = 'Leonardo generation produced no usable image URL.';
  // Leonardo jobs are asynchronous; allow roughly 30 seconds for completion.
  for (let attempt = 0; attempt < 15; attempt++) {
    await new Promise((r) => setTimeout(r, 2000));
    const pollRes = await fetch(
      `https://cloud.leonardo.ai/api/rest/v1/generations/${encodeURIComponent(generationId)}`,
      {
        headers: {
          Accept: 'application/json',
          Authorization: `Bearer ${params.apiKey.trim()}`,
        },
        signal: AbortSignal.timeout(4500),
      }
    ).catch((error) => {
      logImageProviderDiagnostic('leonardo_poll_network_error', { attempt: attempt + 1, error: error instanceof Error ? error.message.slice(0, 160) : 'unknown' });
      return null;
    });
    if (!pollRes?.ok && pollRes) {
      const detail = await safeProviderErrorDetail(pollRes);
      failureReason = `Leonardo status request failed with HTTP ${pollRes.status}: ${detail}`;
      logImageProviderDiagnostic('leonardo_poll_http_error', { attempt: attempt + 1, statusCode: pollRes.status, detail });
    }
    if (pollRes?.ok) {
      const pollData = await readJsonResponseWithLimit<any>(pollRes, 2 * 1024 * 1024);
      const generatedUrl = pollData?.generations_by_pk?.generated_images?.[0]?.url;
      if (generatedUrl && !params.excludeSet.has(generatedUrl)) {
        return { imageUrl: generatedUrl, failureReason: '' };
      }
      if (pollData?.generations_by_pk?.status === 'FAILED') {
        logImageProviderDiagnostic('leonardo_generation_failed', { attempt: attempt + 1 });
        failureReason = 'Leonardo marked the image generation as failed.';
        break;
      }
    }
  }
  return { imageUrl: null, failureReason };
}

/**
 * Agent 5 — Real Image Generation via:
 * 1. Cloudflare Workers AI FREE tier (`@cf/black-forest-labs/flux-1-schnell` + SDXL with negative_prompt + simplified retry)
 * 2. Leonardo AI (`LEONARDO_API_KEY` with negative_prompt) & Pexels Editorial Photography (skipped for stylized fiction)
 * 3. Honest curated studio reference fallback (marked `isFallback: true`)
 */
export async function generateSceneImageAsset(params: {
  prompt: string;
  aspectRatio: string;
  fallbackIndex?: number;
  preferFastStock?: boolean;
  forceAiGeneration?: boolean;
  seed?: number;
  excludeUrls?: string[];
  globalStyle?: GlobalStyleBible | null;
  storyBible?: StoryBible | null;
  stockQuery?: string;
  mediaStrategy?: StoryBible['media_strategy'];
  preferredImageProvider?: string;
  shotType?: ShotType;
  entitiesInShot?: string[];
}): Promise<{ imageUrl: string; providerUsed: string; modelUsed: string; latencyMs: number; isFallback?: boolean; qaNotes?: string }> {
  const start = Date.now();
  const cfg = getServerEnvConfig();
  const requestedMediaStrategy = params.storyBible?.media_strategy || params.mediaStrategy;
  const resolvedMediaStrategy = requestedMediaStrategy === 'ai_only' || requestedMediaStrategy === 'stock_only'
    ? requestedMediaStrategy
    : requestedMediaStrategy === 'stock_plus_ai'
    ? 'stock_plus_ai'
    : classifyPromptGenreAndMediaStrategy({
        prompt: params.prompt,
        visualStyle: params.globalStyle?.camera_style,
      }).media_strategy;
  const validRatio = ['1:1', '3:4', '4:3', '9:16', '16:9'].includes(params.aspectRatio)
    ? params.aspectRatio
    : '16:9';
  const aiDims = getSafeAiImageDimensions(validRatio);
  const sceneIdx = Math.max(0, params.fallbackIndex ?? 0);
  const excludeSet = new Set((params.excludeUrls || []).filter(Boolean));
  const randomSeed =
    typeof params.seed === 'number' && Number.isFinite(params.seed)
      ? Math.max(1, Math.round(params.seed))
      : Math.floor(Math.random() * 2147483640) + 1 + sceneIdx * 97;

  const framingCue = SCENE_CAMERA_VARIATIONS[sceneIdx % SCENE_CAMERA_VARIATIONS.length];
  const shotContext = {
    shotType: params.shotType,
    entitiesInShot: params.entitiesInShot,
  };
  const concisePrompt = params.globalStyle
    ? injectGlobalStyleIntoVisualPrompt(
        params.prompt,
        params.globalStyle,
        framingCue,
        params.storyBible,
        shotContext
      )
    : buildSingleShotVisualPrompt({
        shotFraming: framingCue,
        rawDescription: params.prompt,
        storyBible: params.storyBible,
        ...shotContext,
      });

  const simplifiedRetryPrompt = simplifyVisualPromptForRetry({
    rawPrompt: params.prompt,
    storyBible: params.storyBible,
    globalStyle: params.globalStyle,
  });
  const nightEnhancedRetryPrompt = params.globalStyle?.is_dark_night_mood
    ? enhanceNighttimeVisualPromptForRetry(simplifiedRetryPrompt)
    : simplifiedRetryPrompt;

  const isStylizedStory = resolvedMediaStrategy === 'ai_only' || (
    resolvedMediaStrategy !== 'stock_only' && Boolean(
      params.forceAiGeneration ||
      params.storyBible?.is_stylized_fiction ||
      params.globalStyle?.is_stylized_fiction
    )
  );
  // Stylized stories only generate images, so stock and vault engines fall back to Cloudflare.
  const preferredProvider = isStylizedStory
    ? params.preferredImageProvider === 'leonardo_ai'
      ? 'leonardo_ai'
      : params.preferredImageProvider === 'cloudflare_workers_ai'
      ? 'cloudflare_workers_ai'
      : cfg.cloudflare.workersAiConfigured
      ? 'cloudflare_workers_ai'
      : 'leonardo_ai'
    : params.preferredImageProvider;
  const excludedImageProviders = isStylizedStory
    ? preferredProvider === 'leonardo_ai'
      ? ['pexels_photo', 'cloudflare_workers_ai', 'studio_vault_fallback']
      : ['pexels_photo', 'leonardo_ai', 'studio_vault_fallback']
    : resolvedMediaStrategy === 'stock_only'
      ? ['pexels_photo', 'cloudflare_workers_ai', 'leonardo_ai']
      : ['pexels_photo'];
  const cleanQuery = buildVisualSearchQuery(params.stockQuery || params.prompt, params.globalStyle);

  const imageRun = await unifiedProviderRegistry.executeWithFailover<{
    imageUrl: string;
    providerUsed: string;
    modelUsed: string;
    isFallback?: boolean;
    qaNotes?: string;
  }>(
    {
      capability: 'image',
      aspectRatio: validRatio,
      preferFast: isStylizedStory ? false : params.preferFastStock,
      preferredProvider,
      excludeProviders: excludedImageProviders,
    },
    async (ctx) => {
      if (ctx.provider.id === 'cloudflare_workers_ai') {
        if (!cfg.cloudflare.workersAiConfigured || !cfg.cloudflare.apiToken || !cfg.cloudflare.accountId) {
          return null;
        }
        const accountId = cfg.cloudflare.accountId.trim();
        const apiToken = cfg.cloudflare.apiToken.trim();
        const primaryModel = ctx.modelId || cfg.cloudflare.imageModel || '@cf/black-forest-labs/flux-1-schnell';
        let failureReason = 'Cloudflare returned no image.';
        let reinforceNightBrightness = false;

        for (let attempt = 0; attempt < 3; attempt++) {
          const promptForAttempt =
            attempt === 0
              ? concisePrompt
              : reinforceNightBrightness
                ? nightEnhancedRetryPrompt
                : simplifiedRetryPrompt;
          const cfSignal = AbortSignal.timeout(Math.min(ctx.timeoutMs, 25000));
          let cfFetchError: unknown;
          const cfRes = await fetch(
            `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/ai/run/${primaryModel}`,
            {
              method: 'POST',
              headers: {
                Authorization: `Bearer ${apiToken}`,
                'Content-Type': 'application/json',
              },
              signal: cfSignal,
              body: JSON.stringify({
                prompt: promptForAttempt,
                steps: 8,
                ...(primaryModel === '@cf/black-forest-labs/flux-1-schnell'
                  ? {}
                  : {
                      width: aiDims.width,
                      height: aiDims.height,
                      seed: randomSeed + attempt,
                    }),
              }),
            }
          ).catch((error: unknown) => {
            cfFetchError = error;
            return null;
          });

          if (!cfRes?.ok && cfRes) {
            const detail = await safeProviderErrorDetail(cfRes);
            failureReason = `Cloudflare image request failed with HTTP ${cfRes.status}: ${detail}`;
            logImageProviderDiagnostic('cloudflare_http_error', { statusCode: cfRes.status, model: primaryModel, detail });
          } else if (!cfRes) {
            const fetchFailure = describeCloudflareFetchFailure(cfFetchError, cfSignal);
            const failureLabel = fetchFailure.kind === 'timeout'
              ? 'timed out'
              : fetchFailure.kind === 'aborted'
                ? 'was aborted'
                : 'failed without an HTTP response';
            failureReason = `Cloudflare image request ${failureLabel} (${fetchFailure.detail}).`;
            logImageProviderDiagnostic('cloudflare_network_error', {
              model: primaryModel,
              failureKind: fetchFailure.kind,
              errorType: fetchFailure.errorType,
              detail: fetchFailure.detail,
            });
          }
          if (cfRes?.ok) {
            const contentType = (cfRes.headers.get('content-type') || '').toLowerCase();
            let candidateUri: string | null = null;
            const responseBytes = await readResponseBodyWithLimit(cfRes, 25 * 1024 * 1024);
            if (responseBytes && contentType.includes('application/json')) {
              const cfData = JSON.parse(responseBytes.toString('utf8')) as {
                result?: { image?: unknown };
              };
              const b64Image = cfData?.result?.image;
              if (typeof b64Image === 'string' && b64Image.length > 64) {
                candidateUri = `data:image/jpeg;base64,${b64Image}`;
              }
            } else if (responseBytes && contentType.includes('image/') && responseBytes.byteLength > 256) {
              const mime = contentType.split(';')[0].trim() || 'image/png';
              candidateUri = `data:${mime};base64,${responseBytes.toString('base64')}`;
            }
            if (candidateUri) {
              const qa = await runQaGateOnRemoteOrDataVisual({
                sourceUrl: candidateUri,
                targetAspectRatio: validRatio,
                globalStyle: params.globalStyle,
                storyBible: params.storyBible,
                expectedScenePrompt: params.prompt,
                narrationText: params.stockQuery || params.prompt,
                runVisionCheck: true,
              });
              if (qa.passed) {
                logImageProviderDiagnostic('cloudflare_candidate_accepted', { model: primaryModel, attempt: attempt + 1 });
                return {
                  imageUrl: candidateUri,
                  providerUsed: 'cloudflare_workers_ai',
                  modelUsed: primaryModel,
                  qaNotes:
                    attempt === 0
                      ? 'Passed visual + anti-collage QA gate on first pass.'
                      : 'Passed visual + anti-collage QA gate after simplified prompt retry.',
                };
              }
              logImageProviderDiagnostic('cloudflare_candidate_qa_rejected', { model: primaryModel, attempt: attempt + 1, reasons: qa.reasons.slice(0, 3) });
              reinforceNightBrightness ||= qa.reasons.some((reason) => /brightness mismatch/i.test(reason));
              failureReason = `Cloudflare image rejected by visual QA: ${qa.reasons
                .slice(0, 3)
                .map((reason) => reason.replace(/\s+/g, ' ').slice(0, 180))
                .join('; ')}`;
              if (attempt < 2) continue;
            } else {
              failureReason = `Cloudflare returned an empty image response (${contentType || 'unknown content type'}).`;
              logImageProviderDiagnostic('cloudflare_empty_image_response', { model: primaryModel, attempt: attempt + 1 });
              if (attempt < 2) continue;
            }
          } else if (attempt < 2) {
            await new Promise((r) => setTimeout(r, 850));
            continue;
          } else if (attempt === 2) {
            // SDXL is a last-resort fallback only after FLUX has failed all fresh-seed attempts.
            // It receives the same two fresh-seed retries as the primary AI image provider.
            for (let fallbackAttempt = 0; fallbackAttempt < 3; fallbackAttempt++) {
              const fallbackSignal = AbortSignal.timeout(Math.min(ctx.timeoutMs, 25000));
              let fallbackFetchError: unknown;
              const fallbackRes = await fetch(
                `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/ai/run/@cf/stabilityai/stable-diffusion-xl-base-1.0`,
                {
                  method: 'POST',
                  headers: { Authorization: `Bearer ${apiToken}`, 'Content-Type': 'application/json' },
                  signal: fallbackSignal,
                  body: JSON.stringify({
                    prompt: promptForAttempt,
                    negative_prompt: ANTI_COLLAGE_NEGATIVE_PROMPT,
                    num_steps: 24,
                    guidance: 7.5,
                    width: aiDims.width,
                    height: aiDims.height,
                    seed: randomSeed + 100 + fallbackAttempt,
                  }),
                }
              ).catch((error: unknown) => {
                fallbackFetchError = error;
                return null;
              });
              if (!fallbackRes) {
                const fetchFailure = describeCloudflareFetchFailure(fallbackFetchError, fallbackSignal);
                logImageProviderDiagnostic('cloudflare_fallback_network_error', {
                  model: '@cf/stabilityai/stable-diffusion-xl-base-1.0',
                  failureKind: fetchFailure.kind,
                  errorType: fetchFailure.errorType,
                  detail: fetchFailure.detail,
                });
                failureReason = `${failureReason} SDXL fallback ${fetchFailure.kind === 'timeout'
                  ? 'timed out'
                  : fetchFailure.kind === 'aborted'
                    ? 'was aborted'
                    : 'failed without an HTTP response'} (${fetchFailure.detail}).`;
                continue;
              }
              if (!fallbackRes?.ok) continue;
              const fallbackType = (fallbackRes.headers.get('content-type') || '').toLowerCase();
              let fallbackUri: string | null = null;
              const fallbackBytes = await readResponseBodyWithLimit(fallbackRes, MAX_VISUAL_ASSET_BYTES);
              if (fallbackBytes && fallbackType.includes('application/json')) {
                let data: { result?: { image?: unknown } } | null = null;
                try {
                  data = JSON.parse(fallbackBytes.toString('utf8')) as { result?: { image?: unknown } };
                } catch {
                  // Malformed provider JSON is a rejected fallback, not a pipeline crash.
                }
                const image = data?.result?.image;
                if (typeof image === 'string' && image.length > 64) {
                  const candidate = `data:image/jpeg;base64,${image}`;
                  if (decodeVisualDataUri(candidate)) fallbackUri = candidate;
                }
              } else if (fallbackBytes && fallbackType.includes('image/') && fallbackBytes.byteLength > 256) {
                const mime = fallbackType.split(';')[0].trim();
                const candidate = `data:${mime};base64,${fallbackBytes.toString('base64')}`;
                if (decodeVisualDataUri(candidate)) fallbackUri = candidate;
              }
              if (!fallbackUri) continue;
              const qa = await runQaGateOnRemoteOrDataVisual({
                sourceUrl: fallbackUri,
                targetAspectRatio: validRatio,
                globalStyle: params.globalStyle,
                storyBible: params.storyBible,
                expectedScenePrompt: params.prompt,
                narrationText: params.stockQuery || params.prompt,
                runVisionCheck: true,
              });
              if (qa.passed) {
                console.info(`[StoryFrame Visual QA] verdict=PASS provider=cloudflare-sdxl attempt=${fallbackAttempt + 1}`);
                return {
                  imageUrl: fallbackUri,
                  providerUsed: 'cloudflare_workers_ai',
                  modelUsed: '@cf/stabilityai/stable-diffusion-xl-base-1.0',
                  qaNotes: 'Passed visual and vision QA on SDXL fallback after FLUX errors.',
                };
              }
              console.warn(`[StoryFrame Visual QA] verdict=REJECT provider=cloudflare-sdxl attempt=${fallbackAttempt + 1} reasons=${qa.reasons.join('; ')}`);
            }
          }
          break;
        }

        throw new ProviderInvocationError(failureReason, { retryable: false });
      }

      if (ctx.provider.id === 'pexels_photo') {
        if (isStylizedStory || !cfg.pexels.configured || !cfg.pexels.apiKey) return null;
        const photoUrl = await tryPexelsImageCandidate({
          apiKey: cfg.pexels.apiKey,
          query: cleanQuery,
          aspectRatio: validRatio,
          sceneIdx,
          excludeSet,
          globalStyle: params.globalStyle,
        });
        if (!photoUrl) return null;
        return {
          imageUrl: photoUrl,
          providerUsed: 'pexels',
          modelUsed: 'pexels-v1-editorial',
          qaNotes: `Matched stock photo for "${cleanQuery}" passing visual QA gate.`,
        };
      }

      if (ctx.provider.id === 'leonardo_ai') {
        if (!cfg.leonardo.configured || !cfg.leonardo.apiKey) return null;
        let failureReason = 'Leonardo returned no image.';
        let reinforceNightBrightness = false;
        for (let leoAttempt = 0; leoAttempt < 2; leoAttempt++) {
          const candidate = await tryLeonardoImageCandidate({
            apiKey: cfg.leonardo.apiKey,
            prompt:
              leoAttempt === 0
                ? concisePrompt
                : reinforceNightBrightness
                  ? nightEnhancedRetryPrompt
                  : simplifiedRetryPrompt,
            negativePrompt: ANTI_COLLAGE_NEGATIVE_PROMPT,
            aspectRatio: validRatio,
            excludeSet,
            seed: randomSeed + leoAttempt,
          });
          const leoUrl = candidate.imageUrl;
          if (!leoUrl) {
            failureReason = candidate.failureReason;
            continue;
          }
          const qa = await runQaGateOnRemoteOrDataVisual({
            sourceUrl: leoUrl,
            targetAspectRatio: validRatio,
            globalStyle: params.globalStyle,
            storyBible: params.storyBible,
            expectedScenePrompt: params.prompt,
            narrationText: params.stockQuery || params.prompt,
            runVisionCheck: true,
          });
          if (qa.passed) {
            return {
              imageUrl: leoUrl,
              providerUsed: 'leonardo_ai',
              modelUsed: 'leonardo-rest-v1',
              qaNotes: 'Passed visual + anti-collage QA gate.',
            };
          }
          failureReason = `Leonardo image rejected by visual QA: ${qa.reasons
            .slice(0, 3)
            .map((reason) => reason.replace(/\s+/g, ' ').slice(0, 180))
            .join('; ')}`;
          reinforceNightBrightness ||= qa.reasons.some((reason) => /brightness mismatch/i.test(reason));
        }
        throw new ProviderInvocationError(failureReason, { retryable: false });
      }

      // Never silently substitute an unrelated studio reference for a requested scene.
      // A missing scene-specific visual is a production blocker, not a successful fallback.
      throw new ProviderInvocationError(
        'No scene-relevant image provider succeeded; refusing to render an unrelated generic fallback image.',
        { retryable: false }
      );
    }
  );

  return {
    ...imageRun.result,
    latencyMs: Date.now() - start,
  };
}

/**
 * Polls Everypixel Labs universal async status endpoint (`GET /v1/status?task_id=...`)
 * for a previously submitted AI video generation job.
 */
export async function pollEverypixelVideoStatus(taskId: string): Promise<{
  status: 'queued' | 'in_progress' | 'succeeded' | 'failed';
  videoUrl: string | null;
  error?: string;
}> {
  const cfg = getServerEnvConfig();
  const authHeaders = buildEverypixelAuthHeaders(cfg);
  if (authHeaders.length === 0) {
    return { status: 'failed', videoUrl: null, error: 'EVERYPIXEL_API_KEY is not configured.' };
  }

  for (const authHeader of authHeaders) {
    try {
      const res = await fetch(
        `https://api.everypixel.com/v1/status?task_id=${encodeURIComponent(taskId)}`,
        {
          headers: {
            Accept: 'application/json',
            Authorization: authHeader,
          },
          signal: AbortSignal.timeout(6000),
        }
      );
      if (res.status === 401 || res.status === 403) continue;
      if (!res.ok) {
        return { status: 'failed', videoUrl: null, error: `Everypixel status HTTP ${res.status}` };
      }
      const data = await readJsonResponseWithLimit<any>(res, 2 * 1024 * 1024) ?? {};
      const rawStatus = String(data.status || '').toLowerCase();
      const extractedUrl =
        data.video_url ||
        data.result?.video_url ||
        data.output?.video_url ||
        data.url ||
        null;

      if ((rawStatus === 'succeeded' || rawStatus === 'completed' || rawStatus === 'done') && extractedUrl) {
        return { status: 'succeeded', videoUrl: String(extractedUrl) };
      }
      if (rawStatus === 'failed' || rawStatus === 'error') {
        return {
          status: 'failed',
          videoUrl: null,
          error: String(data.error || data.message || 'Everypixel video generation failed'),
        };
      }
      return {
        status: rawStatus === 'queued' ? 'queued' : 'in_progress',
        videoUrl: null,
      };
    } catch {
      // Try next auth header or report error
    }
  }

  return { status: 'failed', videoUrl: null, error: 'Unable to authenticate with Everypixel status API.' };
}

export interface VideoGenWorkflowResult {
  status: 'succeeded' | 'running' | 'queued' | 'failed' | 'unconfigured';
  workflowRunId: string | null;
  projectId: string | null;
  downloadUrl: string | null;
  latencyMs: number;
  note: string;
  error?: string;
}

/**
 * Verifies VideoGen API key via `GET /v1/me` (equivalent of `videogen account get-me`).
 */
export async function verifyVideoGenAccount(): Promise<{
  configured: boolean;
  connected: boolean;
  httpStatus?: number;
  accountSummary?: string;
  error?: string;
}> {
  const cfg = getServerEnvConfig();
  if (!cfg.videogen.configured || !cfg.videogen.apiKey) {
    return { configured: false, connected: false, error: 'VIDEOGEN_API_KEY not configured' };
  }
  try {
    const res = await fetch(`${cfg.videogen.baseUrl}/v1/me`, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${cfg.videogen.apiKey.trim()}`,
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(6000),
    });
    const data = await readJsonResponseWithLimit<any>(res, 2 * 1024 * 1024) ?? {};
    if (!res.ok) {
      return {
        configured: true,
        connected: false,
        httpStatus: res.status,
        error: data?.message || data?.error || `VideoGen /v1/me returned HTTP ${res.status}`,
      };
    }
    const label = data?.email || data?.name || data?.teamId || data?.id || 'Authenticated';
    return {
      configured: true,
      connected: true,
      httpStatus: res.status,
      accountSummary: String(label),
    };
  } catch (err: unknown) {
    return {
      configured: true,
      connected: false,
      error: err instanceof Error ? err.message : 'VideoGen account check failed',
    };
  }
}

/**
 * Polls `GET /v1/workflows/runs/{workflowRunId}` (and export status when returned)
 * and SSRF-validates any resulting `downloadUrl`.
 */
export async function pollVideoGenWorkflowRun(
  workflowRunId: string
): Promise<VideoGenWorkflowResult> {
  const start = Date.now();
  const cfg = getServerEnvConfig();
  if (!cfg.videogen.configured || !cfg.videogen.apiKey) {
    return {
      status: 'unconfigured',
      workflowRunId,
      projectId: null,
      downloadUrl: null,
      latencyMs: Date.now() - start,
      note: 'VIDEOGEN_API_KEY not configured.',
    };
  }

  try {
    const cleanId = workflowRunId.replace(/^vg_run_/, '');
    const res = await fetch(
      `${cfg.videogen.baseUrl}/v1/workflows/runs/${encodeURIComponent(cleanId)}`,
      {
        headers: {
          Authorization: `Bearer ${cfg.videogen.apiKey.trim()}`,
          Accept: 'application/json',
        },
        signal: AbortSignal.timeout(8000),
      }
    );

    const data = await readJsonResponseWithLimit<any>(res, 2 * 1024 * 1024) ?? {};
    if (!res.ok) {
      return {
        status: res.status === 404 ? 'running' : 'failed',
        workflowRunId: cleanId,
        projectId: data?.projectId ? String(data.projectId) : null,
        downloadUrl: null,
        latencyMs: Date.now() - start,
        note: `VideoGen workflow poll returned HTTP ${res.status}.`,
        error: data?.message || data?.error,
      };
    }

    const rawUrl =
      data?.downloadUrl ||
      data?.output?.downloadUrl ||
      data?.result?.downloadUrl ||
      data?.export?.downloadUrl ||
      null;

    if (typeof rawUrl === 'string' && rawUrl.startsWith('http')) {
      const safe = validateSafeExternalUrl(rawUrl);
      if (safe.valid) {
        return {
          status: 'succeeded',
          workflowRunId: cleanId,
          projectId: data?.projectId ? String(data.projectId) : null,
          downloadUrl: rawUrl,
          latencyMs: Date.now() - start,
          note: 'VideoGen script-to-video export completed with signed downloadUrl.',
        };
      }
    }

    // Check explicit exportId if projectId + exportId exist without top-level downloadUrl
    const projectId = data?.projectId ? String(data.projectId) : null;
    const exportId = data?.exportId ? String(data.exportId) : null;
    if (projectId && exportId) {
      const expRes = await fetch(
        `${cfg.videogen.baseUrl}/v1/projects/${encodeURIComponent(projectId)}/exports/${encodeURIComponent(exportId)}`,
        {
          headers: {
            Authorization: `Bearer ${cfg.videogen.apiKey.trim()}`,
            Accept: 'application/json',
          },
          signal: AbortSignal.timeout(6000),
        }
      ).catch(() => null);
      if (expRes?.ok) {
        const expData = await readJsonResponseWithLimit<any>(expRes, 2 * 1024 * 1024) ?? {};
        const expUrl = expData?.downloadUrl || expData?.url || null;
        if (typeof expUrl === 'string' && validateSafeExternalUrl(expUrl).valid) {
          return {
            status: 'succeeded',
            workflowRunId: cleanId,
            projectId,
            downloadUrl: expUrl,
            latencyMs: Date.now() - start,
            note: 'VideoGen project export completed with signed downloadUrl.',
          };
        }
      }
    }

    const rawStatus = String(data?.status || '').toLowerCase();
    if (rawStatus === 'failed' || rawStatus === 'cancelled' || rawStatus === 'error') {
      return {
        status: 'failed',
        workflowRunId: cleanId,
        projectId,
        downloadUrl: null,
        latencyMs: Date.now() - start,
        note: `VideoGen workflow ${rawStatus}.`,
        error: String(data?.error || data?.message || `Workflow ${rawStatus}`),
      };
    }

    return {
      status: rawStatus === 'queued' || rawStatus === 'pending' ? 'queued' : 'running',
      workflowRunId: cleanId,
      projectId,
      downloadUrl: null,
      latencyMs: Date.now() - start,
      note: `VideoGen workflow run ${cleanId} is ${rawStatus || 'running'}.`,
    };
  } catch (err: unknown) {
    return {
      status: 'failed',
      workflowRunId,
      projectId: null,
      downloadUrl: null,
      latencyMs: Date.now() - start,
      note: 'VideoGen polling error.',
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

/**
 * Executes `POST /v1/workflows/script-to-video` with bounded polling so interactive API
 * routes stay responsive while returning either a completed `downloadUrl` or a trackable `workflowRunId`.
 */
export async function executeVideoGenScriptToVideo(params: {
  script: string;
  visualStyleLabel?: string;
  aiStyle?: string;
  visualStyleType?: VideoGenVisualStyleType;
  visualPacing?: VideoGenVisualPacing;
  qualityTier?: string;
  explicitQuality?: VideoGenQuality;
  aspectRatio?: string;
  enableCaptions?: boolean;
  convertImagesToVideos?: boolean;
  motionPrompt?: string;
  autoExport?: boolean;
  maxPolls?: number;
  pollIntervalMs?: number;
}): Promise<VideoGenWorkflowResult> {
  const start = Date.now();
  const cfg = getServerEnvConfig();
  if (!cfg.videogen.configured || !cfg.videogen.apiKey) {
    return {
      status: 'unconfigured',
      workflowRunId: null,
      projectId: null,
      downloadUrl: null,
      latencyMs: Date.now() - start,
      note: 'VIDEOGEN_API_KEY is not configured in server secrets.',
    };
  }

  const payload = buildVideoGenWorkflowRequest({
    script: params.script,
    visualStyleLabel: params.visualStyleLabel,
    aiStyle: params.aiStyle,
    visualStyleType: params.visualStyleType,
    visualPacing: params.visualPacing,
    qualityTier: params.qualityTier,
    explicitQuality: params.explicitQuality,
    aspectRatio: params.aspectRatio,
    enableCaptions: params.enableCaptions,
    convertImagesToVideos: params.convertImagesToVideos,
    motionPrompt: params.motionPrompt,
    autoExport: params.autoExport,
  });

  try {
    const submitRes = await fetch(`${cfg.videogen.baseUrl}/v1/workflows/script-to-video`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${cfg.videogen.apiKey.trim()}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(15000),
      body: JSON.stringify(payload),
    });

    const submitData = await readJsonResponseWithLimit<any>(submitRes, 2 * 1024 * 1024) ?? {};
    if (!submitRes.ok) {
      return {
        status: 'failed',
        workflowRunId: null,
        projectId: null,
        downloadUrl: null,
        latencyMs: Date.now() - start,
        note: `VideoGen API returned HTTP ${submitRes.status}.`,
        error: submitData?.message || submitData?.error || submitRes.statusText,
      };
    }

    const immediateUrl =
      submitData?.downloadUrl ||
      submitData?.output?.downloadUrl ||
      submitData?.result?.downloadUrl ||
      null;
    const workflowRunId = submitData?.workflowRunId || submitData?.runId || submitData?.id || null;
    const projectId = submitData?.projectId ? String(submitData.projectId) : null;

    if (typeof immediateUrl === 'string' && validateSafeExternalUrl(immediateUrl).valid) {
      return {
        status: 'succeeded',
        workflowRunId: workflowRunId ? String(workflowRunId) : null,
        projectId,
        downloadUrl: immediateUrl,
        latencyMs: Date.now() - start,
        note: 'Generated video via VideoGen script-to-video workflow.',
      };
    }

    const maxPolls = Math.max(0, Math.min(12, params.maxPolls ?? 3));
    const pollMs = Math.max(1000, Math.min(5000, params.pollIntervalMs ?? 2500));

    if (workflowRunId && maxPolls > 0) {
      for (let i = 0; i < maxPolls; i++) {
        await new Promise((r) => setTimeout(r, pollMs));
        const poll = await pollVideoGenWorkflowRun(String(workflowRunId));
        if (poll.status === 'succeeded' || poll.status === 'failed') {
          return {
            ...poll,
            latencyMs: Date.now() - start,
          };
        }
      }
    }

    return {
      status: 'running',
      workflowRunId: workflowRunId ? String(workflowRunId) : null,
      projectId,
      downloadUrl: null,
      latencyMs: Date.now() - start,
      note: workflowRunId
        ? `VideoGen script-to-video workflow queued (${workflowRunId}); live SSE stream will ingest downloadUrl automatically.`
        : 'VideoGen workflow submitted.',
    };
  } catch (err: unknown) {
    return {
      status: 'failed',
      workflowRunId: null,
      projectId: null,
      downloadUrl: null,
      latencyMs: Date.now() - start,
      note: 'VideoGen workflow request error.',
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

/**
 * Agent 6 — Real Moving Video Clip Generation & Smart Rotation Retrieval via:
 * 1. VideoGen Script-to-Video / AI Image-to-Video (`VIDEOGEN_API_KEY`)
 * 2. Everypixel Labs AI Video Generation (`POST /v1/video_generate` + `GET /v1/status`)
 * 3. Pexels HD MP4 B-Roll
 * 4. Server-side FFmpeg camera-vector motion compiler fallback
 */
export async function generateSceneVideoClip(params: {
  prompt: string;
  aspectRatio: string;
  durationSec: number;
  sceneIndex?: number;
  referenceImageUrl?: string | null;
  enableEverypixelVideo?: boolean;
  maxEverypixelPolls?: number;
  enableVideoGen?: boolean;
  maxVideoGenPolls?: number;
  enableLeonardoMotion?: boolean;
  preferredVideoProvider?: string;
  forceAiGeneration?: boolean;
  aiStyle?: string;
  visualPacing?: VideoGenVisualPacing;
  convertImagesToVideos?: boolean;
  globalStyle?: GlobalStyleBible | null;
  storyBible?: StoryBible | null;
  mediaStrategy?: StoryBible['media_strategy'];
  stockQuery?: string;
}): Promise<{
  videoUrl: string | null;
  providerUsed: string;
  modelUsed: string;
  latencyMs: number;
  note: string;
  everypixelTaskId?: string | null;
  videoGenRunId?: string | null;
}> {
  const start = Date.now();
  const cfg = getServerEnvConfig();
  const requestedMediaStrategy = params.storyBible?.media_strategy || params.mediaStrategy;
  const resolvedMediaStrategy = requestedMediaStrategy === 'ai_only' || requestedMediaStrategy === 'stock_only'
    ? requestedMediaStrategy
    : requestedMediaStrategy === 'stock_plus_ai'
    ? 'stock_plus_ai'
    : classifyPromptGenreAndMediaStrategy({
        prompt: params.prompt,
        visualStyle: params.globalStyle?.camera_style,
      }).media_strategy;
  const validAspect = params.aspectRatio === '9:16' ? '9:16' : params.aspectRatio === '1:1' ? '1:1' : '16:9';
  const clampedSec = Math.max(4, Math.min(10, Math.round(params.durationSec || 5)));
  const sceneIdx = Math.max(0, params.sceneIndex ?? 0);
  const cleanQuery = buildVisualSearchQuery(params.stockQuery || params.prompt, params.globalStyle);
  const lockedPrompt = params.globalStyle
    ? injectGlobalStyleIntoVisualPrompt(params.prompt, params.globalStyle, undefined, params.storyBible)
    : buildSingleShotVisualPrompt({
        rawDescription: params.prompt,
        storyBible: params.storyBible,
      });
  let pendingEverypixelTaskId: string | null = null;
  let pendingVideoGenRunId: string | null = null;

  const isStylizedStory = resolvedMediaStrategy === 'ai_only' || params.storyBible?.media_strategy === 'ai_only' || (
    params.storyBible?.media_strategy !== 'stock_only' && Boolean(
      params.forceAiGeneration ||
      params.storyBible?.is_stylized_fiction ||
      params.globalStyle?.is_stylized_fiction
    )
  );

  // Explicit FFmpeg motion slot (used by Smart Budget Router, stylized fiction, or visual metaphor scenes to animate bespoke AI keyframes cleanly)
  if (isStylizedStory || params.preferredVideoProvider === 'ffmpeg_motion') {
    // AI-only projects animate the already-locked still provider's keyframes with FFmpeg.
    // Never invoke a second generative video provider that could introduce a new visual medium.
    return {
      videoUrl: null,
      providerUsed: 'ffmpeg_motion_compiler',
      modelUsed: 'h264-zoompan-motion',
      latencyMs: Date.now() - start,
      note: 'AI-only project locked to its single still-image provider plus FFmpeg Ken Burns motion.',
    };
  }

  const stockOnlyVideo = resolvedMediaStrategy === 'stock_only' || params.storyBible?.media_strategy === 'stock_only';
  const shouldTryVideoGen = !stockOnlyVideo && (
    params.enableVideoGen === true || params.forceAiGeneration === true ||
    (params.preferredVideoProvider === 'videogen' && params.enableVideoGen !== false)
  );
  const shouldTryLeonardoMotion = !stockOnlyVideo && (
    params.enableLeonardoMotion === true || params.forceAiGeneration === true ||
    (params.preferredVideoProvider === 'leonardo_motion' && params.enableLeonardoMotion !== false)
  );
  const excludeVideoProviders: string[] = [];
  if (!shouldTryVideoGen) excludeVideoProviders.push('videogen');
  if (!shouldTryLeonardoMotion) excludeVideoProviders.push('leonardo_motion');
  if (stockOnlyVideo || (params.enableEverypixelVideo === false && !params.forceAiGeneration)) {
    excludeVideoProviders.push('everypixel_video');
  }
  if (isStylizedStory) {
    // Do not fall back to live-action Pexels B-roll for AI-only projects.
    excludeVideoProviders.push('pexels_video');
  }
  const tryPexelsVideo = async (queryText: string) => {
    if (isStylizedStory || !cfg.pexels.configured || !cfg.pexels.apiKey) return null;
    try {
      const orientation = validAspect === '9:16' ? 'portrait' : 'landscape';
      const res = await fetch(
        `https://api.pexels.com/videos/search?query=${encodeURIComponent(queryText)}&orientation=${orientation}&per_page=15`,
        {
          headers: { Authorization: cfg.pexels.apiKey },
          signal: AbortSignal.timeout(5500),
        }
      );
      if (res.status === 429 || res.status >= 500) {
        throw new ProviderInvocationError(`Pexels Video HTTP ${res.status}`, {
          statusCode: res.status,
          retryAfterMs: parseRetryAfterMs(res.headers.get('retry-after')),
          retryable: true,
        });
      }
      if (res.ok) {
        const data = await readJsonResponseWithLimit<any>(res, 2 * 1024 * 1024) ?? {};
        const videos: Array<{
          url?: string;
          image?: string;
          tags?: string[];
          user?: { name?: string };
          width?: number;
          height?: number;
          video_files?: Array<{ file_type?: string; quality?: string; width?: number; height?: number; link?: string }>;
        }> = Array.isArray(data.videos) ? data.videos : [];

        for (let i = 0; i < Math.min(videos.length, 10); i++) {
          const pickedVideo = videos[(sceneIdx + i) % Math.max(1, videos.length)];
          const metaText = [
            pickedVideo?.url || '',
            pickedVideo?.image || '',
            pickedVideo?.user?.name || '',
            Array.isArray(pickedVideo?.tags) ? pickedVideo.tags.join(' ') : '',
          ].join(' ');
          const metaRelevance = evaluateStockMetadataRelevance(metaText, params.globalStyle);
          if (!metaRelevance.accepted) continue;

          const hdFile =
            (pickedVideo?.video_files || []).find(
              (f) => f.file_type === 'video/mp4' && f.quality === 'hd' && (f.width ?? 1280) <= 1920
            ) ||
            (pickedVideo?.video_files || []).find(
              (f) => f.file_type === 'video/mp4' && (f.quality === 'hd' || f.quality === 'sd')
            ) ||
            pickedVideo?.video_files?.[0];
          if (!hdFile?.link) continue;

          const qa = await runQaGateOnRemoteOrDataVisual({
            sourceUrl: hdFile.link,
            targetAspectRatio: validAspect,
            globalStyle: params.globalStyle,
            storyBible: params.storyBible,
          });
          if (!qa.passed) continue;

          return {
            videoUrl: hdFile.link,
            providerUsed: pendingVideoGenRunId
              ? 'videogen_queued + pexels_video'
              : pendingEverypixelTaskId
              ? 'everypixel_queued + pexels_video'
              : 'pexels_video',
            modelUsed: 'pexels-hd-mp4',
            note: pendingVideoGenRunId
              ? `VideoGen run queued (${pendingVideoGenRunId}); attached QA-verified Pexels HD MP4.`
              : pendingEverypixelTaskId
              ? `Everypixel AI render queued (task ${pendingEverypixelTaskId}); attached QA-verified Pexels HD MP4.`
              : `Matched QA-verified HD MP4 B-Roll clip for "${queryText}" via Pexels Video API.`,
            everypixelTaskId: pendingEverypixelTaskId,
            videoGenRunId: pendingVideoGenRunId,
          };
        }
      }
    } catch (err) {
      if (err instanceof ProviderInvocationError) throw err;
      return null;
    }
    return null;
  };

  const videoRun = await unifiedProviderRegistry.executeWithFailover<{
    videoUrl: string | null;
    providerUsed: string;
    modelUsed: string;
    note: string;
    everypixelTaskId?: string | null;
    videoGenRunId?: string | null;
  }>(
    {
      capability: 'video',
      aspectRatio: validAspect,
      durationSec: clampedSec,
      preferredProvider:
        params.preferredVideoProvider && params.preferredVideoProvider !== 'ffmpeg_motion'
          ? params.preferredVideoProvider
          : undefined,
      excludeProviders: excludeVideoProviders,
    },
    async (ctx) => {
      if (ctx.provider.id === 'videogen') {
        if (!cfg.videogen.configured || !cfg.videogen.apiKey) return null;
        const clipRes = await fetch(`${cfg.videogen.baseUrl}/v1/tools/generate-video-clip`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${cfg.videogen.apiKey.trim()}`,
            'Content-Type': 'application/json',
            Accept: 'application/json',
          },
          signal: AbortSignal.timeout(12000),
          body: JSON.stringify({
            prompt: params.aiStyle
              ? `${lockedPrompt.slice(0, 480)}. Style: ${params.aiStyle.slice(0, 260)}`
              : lockedPrompt.slice(0, 740),
            durationSeconds: clampedSec,
            aspectRatio: toVideoGenAspectRatio(validAspect),
            quality: 'HIGH',
            generateAudio: false,
            suppressBackgroundMusic: true,
            isOutputTemporary: true,
          }),
        });

        if (clipRes.status === 429 || clipRes.status >= 500) {
          throw new ProviderInvocationError(`VideoGen HTTP ${clipRes.status}`, {
            statusCode: clipRes.status,
            retryAfterMs: parseRetryAfterMs(clipRes.headers.get('retry-after')),
            retryable: true,
          });
        }
        if (clipRes.ok) {
          const clipData = await readJsonResponseWithLimit<any>(clipRes, 2 * 1024 * 1024) ?? {};
          const toolExecutionId = clipData?.toolExecutionId ? String(clipData.toolExecutionId) : null;
          if (toolExecutionId) {
            pendingVideoGenRunId = toolExecutionId;
            const maxPolls = Math.max(1, Math.min(12, params.maxVideoGenPolls ?? 4));
            for (let i = 0; i < maxPolls; i++) {
              await new Promise((r) => setTimeout(r, 3000));
              const pollRes = await fetch(
                `${cfg.videogen.baseUrl}/v1/tools/executions/${encodeURIComponent(toolExecutionId)}`,
                {
                  headers: {
                    Authorization: `Bearer ${cfg.videogen.apiKey.trim()}`,
                    Accept: 'application/json',
                  },
                  signal: AbortSignal.timeout(6000),
                }
              ).catch(() => null);
              if (!pollRes?.ok) continue;
              const pollData = await readJsonResponseWithLimit<any>(pollRes, 2 * 1024 * 1024) ?? {};
              const dlUrl = pollData?.results?.[0]?.downloadUrl || null;
              if (pollData?.status === 'succeeded' && typeof dlUrl === 'string' && validateSafeExternalUrl(dlUrl).valid) {
                const qa = await runQaGateOnRemoteOrDataVisual({
                  sourceUrl: dlUrl,
                  targetAspectRatio: validAspect,
                  globalStyle: params.globalStyle,
                });
                if (qa.passed) {
                  return {
                    videoUrl: dlUrl,
                    providerUsed: 'videogen',
                    modelUsed: 'videogen-generate-video-clip',
                    note: 'Generated standalone AI motion scene clip via VideoGen generate-video-clip (QA passed).',
                    videoGenRunId: toolExecutionId,
                  };
                }
                break;
              }
              if (pollData?.status === 'failed' || pollData?.status === 'cancelled') {
                break;
              }
            }
          }
        }
        return null;
      }

      if (ctx.provider.id === 'everypixel_video') {
        if (!cfg.everypixel.configured) return null;
        const authHeaders = buildEverypixelAuthHeaders(cfg);
        const videoModel = ctx.modelId || cfg.everypixel.videoModel || 'kling-3';
        const maxPolls = Math.max(1, Math.min(8, params.maxEverypixelPolls ?? 4));
        const publicRefImg =
          params.referenceImageUrl && params.referenceImageUrl.startsWith('https://')
            ? params.referenceImageUrl
            : undefined;

        for (const authHeader of authHeaders) {
          const submitRes = await fetch('https://api.everypixel.com/v1/video_generate', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Accept: 'application/json',
              Authorization: authHeader,
            },
            signal: AbortSignal.timeout(10000),
            body: JSON.stringify({
              model: videoModel,
              prompt: lockedPrompt.slice(0, 680),
              aspect_ratio: validAspect === '1:1' ? '16:9' : validAspect,
              resolution: '720p',
              duration: clampedSec,
              ...(publicRefImg ? { image_url: publicRefImg } : {}),
            }),
          });

          if (submitRes.status === 401 || submitRes.status === 403) continue;
          if (submitRes.status === 429 || submitRes.status >= 500) {
            throw new ProviderInvocationError(`Everypixel HTTP ${submitRes.status}`, {
              statusCode: submitRes.status,
              retryAfterMs: parseRetryAfterMs(submitRes.headers.get('retry-after')),
              retryable: true,
            });
          }

          if (submitRes.ok) {
            const submitData = await readJsonResponseWithLimit<any>(submitRes, 2 * 1024 * 1024) ?? {};
            const immediateUrl =
              submitData.video_url ||
              submitData.result?.video_url ||
              submitData.output?.video_url ||
              null;
            if (immediateUrl) {
              const qa = await runQaGateOnRemoteOrDataVisual({
                sourceUrl: String(immediateUrl),
                targetAspectRatio: validAspect,
                globalStyle: params.globalStyle,
              });
              if (qa.passed) {
                return {
                  videoUrl: String(immediateUrl),
                  providerUsed: 'everypixel_video',
                  modelUsed: videoModel,
                  note: `Generated live AI video clip via Everypixel Labs (${videoModel}).`,
                  everypixelTaskId: submitData.task_id ? String(submitData.task_id) : null,
                  videoGenRunId: pendingVideoGenRunId,
                };
              }
            }

            const taskId = submitData.task_id || submitData.id;
            if (taskId) {
              pendingEverypixelTaskId = String(taskId);
              for (let attempt = 0; attempt < maxPolls; attempt++) {
                await new Promise((r) => setTimeout(r, 2500));
                const poll = await pollEverypixelVideoStatus(pendingEverypixelTaskId);
                if (poll.status === 'succeeded' && poll.videoUrl) {
                  const qa = await runQaGateOnRemoteOrDataVisual({
                    sourceUrl: poll.videoUrl,
                    targetAspectRatio: validAspect,
                    globalStyle: params.globalStyle,
                  });
                  if (qa.passed) {
                    return {
                      videoUrl: poll.videoUrl,
                      providerUsed: 'everypixel_video',
                      modelUsed: videoModel,
                      note: `Generated live AI video clip via Everypixel Labs (${videoModel}).`,
                      everypixelTaskId: pendingEverypixelTaskId,
                      videoGenRunId: pendingVideoGenRunId,
                    };
                  }
                  break;
                }
                if (poll.status === 'failed') {
                  pendingEverypixelTaskId = null;
                  break;
                }
              }
            }
            break;
          }
        }
        return null;
      }

      if (ctx.provider.id === 'leonardo_motion') {
        if (!cfg.leonardo.configured || !cfg.leonardo.apiKey) return null;
        const apiKey = cfg.leonardo.apiKey.trim();
        const dims =
          validAspect === '9:16'
            ? { width: 768, height: 1024 }
            : validAspect === '1:1'
            ? { width: 768, height: 768 }
            : { width: 1024, height: 576 };

        const createRes = await fetch('https://cloud.leonardo.ai/api/rest/v1/generations', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json',
            Authorization: `Bearer ${apiKey}`,
          },
          signal: AbortSignal.timeout(9000),
          body: JSON.stringify({
            prompt: lockedPrompt.slice(0, 480),
            negative_prompt: ANTI_COLLAGE_NEGATIVE_PROMPT,
            width: dims.width,
            height: dims.height,
            num_images: 1,
            alchemy: true,
            modelId: 'de7d3faf-762f-48e0-b3b7-9d0ac3a3fcf3',
          }),
        });
        if (createRes.status === 429 || createRes.status >= 500) {
          throw new ProviderInvocationError(`Leonardo Generation HTTP ${createRes.status}`, {
            statusCode: createRes.status,
            retryAfterMs: parseRetryAfterMs(createRes.headers.get('retry-after')),
            retryable: true,
          });
        }
        if (!createRes.ok) return null;
        const createData = await readJsonResponseWithLimit<any>(createRes, 2 * 1024 * 1024);
        const generationId = createData?.sdGenerationJob?.generationId;
        if (!generationId) return null;

        let generatedImageId: string | null = null;
        for (let attempt = 0; attempt < 6; attempt++) {
          await new Promise((r) => setTimeout(r, 1800));
          const pollImgRes = await fetch(
            `https://cloud.leonardo.ai/api/rest/v1/generations/${encodeURIComponent(String(generationId))}`,
            {
              headers: { Accept: 'application/json', Authorization: `Bearer ${apiKey}` },
              signal: AbortSignal.timeout(5000),
            }
          ).catch(() => null);
          if (!pollImgRes?.ok) continue;
          const pollImgData = await readJsonResponseWithLimit<any>(pollImgRes, 2 * 1024 * 1024);
          const firstImg = pollImgData?.generations_by_pk?.generated_images?.[0];
          if (firstImg?.id) {
            generatedImageId = String(firstImg.id);
            break;
          }
          if (pollImgData?.generations_by_pk?.status === 'FAILED') break;
        }
        if (!generatedImageId) return null;

        const motionRes = await fetch(
          'https://cloud.leonardo.ai/api/rest/v1/generations-motion-svd',
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Accept: 'application/json',
              Authorization: `Bearer ${apiKey}`,
            },
            signal: AbortSignal.timeout(9000),
            body: JSON.stringify({
              imageId: generatedImageId,
              motionStrength: 5,
            }),
          }
        );
        if (motionRes.status === 429 || motionRes.status >= 500) {
          throw new ProviderInvocationError(`Leonardo Motion SVD HTTP ${motionRes.status}`, {
            statusCode: motionRes.status,
            retryAfterMs: parseRetryAfterMs(motionRes.headers.get('retry-after')),
            retryable: true,
          });
        }
        if (!motionRes.ok) return null;
        const motionData = await readJsonResponseWithLimit<any>(motionRes, 2 * 1024 * 1024);
        const motionGenId = motionData?.motionSvdGenerationJob?.generationId;
        if (!motionGenId) return null;

        for (let attempt = 0; attempt < 6; attempt++) {
          await new Promise((r) => setTimeout(r, 2500));
          const pollMotionRes = await fetch(
            `https://cloud.leonardo.ai/api/rest/v1/generations/${encodeURIComponent(String(motionGenId))}`,
            {
              headers: { Accept: 'application/json', Authorization: `Bearer ${apiKey}` },
              signal: AbortSignal.timeout(5000),
            }
          ).catch(() => null);
          if (!pollMotionRes?.ok) continue;
          const pollMotionData = await readJsonResponseWithLimit<any>(pollMotionRes, 2 * 1024 * 1024);
          const motionMp4Url =
            pollMotionData?.generations_by_pk?.generated_images?.[0]?.motionMP4URL || null;
          if (typeof motionMp4Url === 'string' && validateSafeExternalUrl(motionMp4Url).valid) {
            const qa = await runQaGateOnRemoteOrDataVisual({
              sourceUrl: motionMp4Url,
              targetAspectRatio: validAspect,
              globalStyle: params.globalStyle,
            });
            if (qa.passed) {
              return {
                videoUrl: motionMp4Url,
                providerUsed: 'leonardo_motion',
                modelUsed: 'leonardo-motion-svd',
                note: 'Generated live AI motion clip via Leonardo AI Motion SVD (QA passed).',
              };
            }
            break;
          }
          if (pollMotionData?.generations_by_pk?.status === 'FAILED') break;
        }
        return null;
      }

      if (ctx.provider.id === 'pexels_video') {
        const primary = await tryPexelsVideo(cleanQuery);
        if (primary) return primary;
        // Do not substitute generic footage when scene-specific search has no acceptable match.
        return null;
      }

      return {
        videoUrl: null,
        providerUsed: pendingVideoGenRunId
          ? 'videogen_queued + ffmpeg_motion'
          : pendingEverypixelTaskId
          ? 'everypixel_queued + ffmpeg_motion'
          : 'ffmpeg_motion_compiler',
        modelUsed: 'h264-zoompan-motion',
        note: pendingVideoGenRunId
          ? `VideoGen workflow queued (${pendingVideoGenRunId}); Ken Burns motion active on locked AI keyframe.`
          : pendingEverypixelTaskId
          ? `Everypixel AI video queued (task ${pendingEverypixelTaskId}); Ken Burns motion active on locked AI keyframe.`
          : 'Scene renders with smooth server-side FFmpeg Ken Burns motion on QA-verified AI keyframe.',
        everypixelTaskId: pendingEverypixelTaskId,
        videoGenRunId: pendingVideoGenRunId,
      };
    }
  );

  return {
    ...videoRun.result,
    latencyMs: Date.now() - start,
  };
}

/**
 * Generates a synthetic non-speech 24kHz WAV tone placeholder for offline diagnostics only.
 * The voice API marks this result as synthetic and refuses to save it as narration.
 */
function synthesizeHarmonicVoiceWavDataUrl(durationSec: number): string {
  const sampleRate = 24000;
  const clampedDur = Math.max(1.5, Math.min(18, durationSec));
  const numSamples = Math.floor(sampleRate * clampedDur);
  const buffer = Buffer.alloc(44 + numSamples * 2);

  // RIFF WAV header
  buffer.write('RIFF', 0);
  buffer.writeUInt32LE(36 + numSamples * 2, 4);
  buffer.write('WAVE', 8);
  buffer.write('fmt ', 12);
  buffer.writeUInt32LE(16, 16); // PCM chunk size
  buffer.writeUInt16LE(1, 20); // AudioFormat 1 = PCM
  buffer.writeUInt16LE(1, 22); // Mono
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * 2, 28); // ByteRate
  buffer.writeUInt16LE(2, 32); // BlockAlign
  buffer.writeUInt16LE(16, 34); // BitsPerSample
  buffer.write('data', 36);
  buffer.writeUInt32LE(numSamples * 2, 40);

  for (let i = 0; i < numSamples; i++) {
    const t = i / sampleRate;
    const envelope = Math.sin(Math.PI * (t / clampedDur)) * (0.65 + 0.35 * Math.sin(2 * Math.PI * 3.2 * t));
    const f0 = 165 + 15 * Math.sin(2 * Math.PI * 0.8 * t);
    const wave =
      0.55 * Math.sin(2 * Math.PI * f0 * t) +
      0.28 * Math.sin(2 * Math.PI * (f0 * 2) * t) +
      0.12 * Math.sin(2 * Math.PI * (f0 * 3) * t);
    const sample = Math.max(-1, Math.min(1, wave * envelope * 0.32));
    buffer.writeInt16LE(Math.floor(sample * 32767), 44 + i * 2);
  }

  return `data:audio/wav;base64,${buffer.toString('base64')}`;
}

/**
 * Deepgram Aura REST limits each request to 2,000 characters. Split at sentence
 * boundaries where possible and preserve exact chunk order for audio concatenation.
 */
function splitDeepgramTtsText(text: string, maxChars = 1900): string[] {
  const remaining = text.trim();
  if (!remaining) return [];
  const chunks: string[] = [];
  let rest = remaining;
  while (rest.length > maxChars) {
    const window = rest.slice(0, maxChars + 1);
    const sentenceBoundary = Math.max(
      window.lastIndexOf('. '),
      window.lastIndexOf('! '),
      window.lastIndexOf('? '),
      window.lastIndexOf('; '),
      window.lastIndexOf(', ')
    );
    let splitAt = sentenceBoundary >= Math.floor(maxChars * 0.55)
      ? sentenceBoundary + 1
      : window.lastIndexOf(' ');
    if (splitAt <= 0) splitAt = maxChars;
    const chunk = rest.slice(0, splitAt).trim();
    if (!chunk) throw new Error('Deepgram TTS could not split narration into safe request sizes.');
    chunks.push(chunk);
    rest = rest.slice(splitAt).trim();
  }
  if (rest) chunks.push(rest);
  return chunks;
}

function deepgramAuraModelForVoice(voiceName?: string): string {
  const map: Record<string, string> = {
    Kore: 'aura-2-thalia-en',
    Rachel: 'aura-2-thalia-en',
    Bella: 'aura-2-asteria-en',
    Zephyr: 'aura-2-luna-en',
    Puck: 'aura-2-orion-en',
    Josh: 'aura-2-orion-en',
    Charon: 'aura-2-hermes-en',
    Adam: 'aura-2-hermes-en',
    Fenrir: 'aura-2-zeus-en',
    Arnold: 'aura-2-zeus-en',
  };
  return map[voiceName || ''] || 'aura-2-thalia-en';
}

/**
 * Agent 7 — Voiceover and Narration Generation via ElevenLabs with Deepgram Aura-2
 * as a real spoken-audio failover. Stage directions are removed before either provider.
 */
export const MAX_TTS_AUDIO_BYTES = 25 * 1024 * 1024;

export async function readTtsAudioResponse(
  response: Response,
  maxBytes = MAX_TTS_AUDIO_BYTES
): Promise<Buffer | null> {
  const contentType = (response.headers.get('content-type') || '').toLowerCase();
  if (!contentType.includes('audio/') || !Number.isSafeInteger(maxBytes) || maxBytes <= 0) {
    await response.body?.cancel().catch(() => undefined);
    return null;
  }
  const audio = await readResponseBodyWithLimit(response, maxBytes);
  return audio && audio.byteLength >= 128 ? audio : null;
}

export async function generateVoiceoverNarration(params: {
  text: string;
  voiceName?: string;
  elevenLabsVoiceId?: string;
  stylePrompt?: string;
  durationSec?: number;
}): Promise<{
  audioDataUrl: string;
  sanitizedText: string;
  estimatedSpokenDurationSec: number;
  providerUsed: string;
  modelUsed: string;
  latencyMs: number;
  isSyntheticFallback?: boolean;
}> {
  const start = Date.now();
  const cfg = getServerEnvConfig();

  const naturalPass = rewriteAndValidateNarrationNaturalness(params.text);
  const grammarPass = detectAndFixNarrationRepetitionAndGrammar(naturalPass.text);
  const narrationWordCount = grammarPass.text.split(/\s+/).filter(Boolean).length;
  const runFinalCritic = narrationWordCount <= 135;
  let criticText = finalizeNarrationForTts(
    grammarPass.text,
    Math.max(135, narrationWordCount)
  );
  let criticApplied = false;

  // Final LLM critic: repair grammar and remove padding without adding facts or changing meaning.
  if (runFinalCritic && cfg.ollama.configured && cfg.ollama.apiKey && criticText) {
    try {
      const critic = await fetch(`${cfg.ollama.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${cfg.ollama.apiKey}` },
        signal: AbortSignal.timeout(10000),
        body: JSON.stringify({
          model: cfg.ollama.defaultModel,
          messages: [
            { role: 'system', content: 'You are a strict spoken-script copy editor. Return only the corrected narration. Fix grammar, fragments, truncation, redundant phrases, and abrupt generic calls to action. Remove trailing filler words such as today, daily, steadily, and for all. Do not add facts, characters, names, or claims. Preserve meaning and keep the result concise.' },
            { role: 'user', content: `Polish this spoken narration, maximum 135 words: ${criticText}` },
          ],
          temperature: 0.1,
          max_tokens: 420,
        }),
      });
      if (critic.ok) {
        const data = await readJsonResponseWithLimit<any>(critic, 2 * 1024 * 1024) ?? {};
        const candidate = String(data?.choices?.[0]?.message?.content || '').trim();
        if (candidate) {
        criticText = finalizeNarrationForTts(candidate, 135);
        criticApplied = true;
      }
      } else {
        console.warn(`[StoryFrame Script Critic] HTTP ${critic.status}; deterministic cleanup retained.`);
      }
    } catch (error) {
      console.warn('[StoryFrame Script Critic] unavailable; deterministic cleanup retained:', error instanceof Error ? error.message : String(error));
    }
  }
  if (runFinalCritic && !criticApplied && cfg.gemini.configured && cfg.gemini.apiKey && criticText) {
    try {
      const critic = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(cfg.gemini.apiKey.trim())}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: AbortSignal.timeout(10000),
          body: JSON.stringify({
            contents: [{ parts: [
              { text: 'You are a strict spoken-script copy editor. Return only corrected narration. Fix grammar, fragments, truncation, redundancy, and abrupt generic calls to action. Remove trailing filler such as today, daily, steadily, and for all. Do not add facts, characters, names, or claims. Preserve meaning and keep the result concise. Maximum 135 words.' },
              { text: criticText },
            ] }],
            generationConfig: { temperature: 0.1, maxOutputTokens: 420 },
          }),
        }
      );
      if (critic.ok) {
        const data = await readJsonResponseWithLimit<any>(critic, 2 * 1024 * 1024) ?? {};
        const candidate = String(data?.candidates?.[0]?.content?.parts?.map((part: { text?: string }) => part.text || '').join(' ') || '').trim();
        if (candidate) {
          criticText = finalizeNarrationForTts(candidate, 135);
          criticApplied = true;
          console.info('[StoryFrame Script Critic] Gemini Flash correction applied.');
        }
      } else {
        console.warn(`[StoryFrame Script Critic] Gemini HTTP ${critic.status}; deterministic cleanup retained.`);
      }
    } catch (error) {
      console.warn('[StoryFrame Script Critic] Gemini unavailable; deterministic cleanup retained:', error instanceof Error ? error.message : String(error));
    }
  }

  const sanitizedText = criticText;
  if (!sanitizedText || naturalPass.wordCount === 0) {
    throw new Error(
      'TTS input rejected: narration contained only stage/music/SFX cues or empty text after sanitization.'
    );
  }

  const spokenWords = sanitizedText.split(/\s+/).filter(Boolean).length;
  const wordDerivedSec = Number(Math.max(2.0, Math.min(18.0, spokenWords / 2.34)).toFixed(2));
  const fallbackDurationSec =
    typeof params.durationSec === 'number' && params.durationSec > 1.5
      ? Number(Math.max(wordDerivedSec, params.durationSec - 0.35).toFixed(2))
      : wordDerivedSec;

  const voiceRun = await unifiedProviderRegistry.executeWithFailover<{
    audioDataUrl: string;
    sanitizedText: string;
    estimatedSpokenDurationSec: number;
    modelUsed: string;
    isSyntheticFallback?: boolean;
  }>(
    {
      capability: 'voice',
      inputChars: sanitizedText.length,
    },
    async (ctx) => {
      if (ctx.provider.id === 'deepgram_tts') {
        if (!cfg.deepgram.configured || !cfg.deepgram.apiKey) return null;
        const model = deepgramAuraModelForVoice(params.voiceName);
        const chunks = splitDeepgramTtsText(sanitizedText);
        if (!chunks.length) return null;
        const audioParts: Buffer[] = [];
        for (const chunk of chunks) {
          const url = new URL('https://api.deepgram.com/v1/speak');
          url.searchParams.set('model', model);
          url.searchParams.set('encoding', 'mp3');
          url.searchParams.set('container', 'none');
          const res = await fetch(url.toString(), {
            method: 'POST',
            headers: {
              Authorization: `Token ${cfg.deepgram.apiKey.trim()}`,
              'Content-Type': 'application/json',
              Accept: 'audio/mpeg',
            },
            body: JSON.stringify({ text: chunk }),
            signal: AbortSignal.timeout(Math.min(ctx.timeoutMs, 20000)),
          });
          if (res.status === 429 || res.status >= 500) {
            throw new ProviderInvocationError(`Deepgram TTS HTTP ${res.status}`, {
              statusCode: res.status,
              retryAfterMs: parseRetryAfterMs(res.headers.get('retry-after')),
              retryable: true,
            });
          }
          if (!res.ok) {
            const errorBody = await safeProviderErrorDetail(res);
            throw new ProviderInvocationError(
              `Deepgram TTS HTTP ${res.status}${errorBody ? `: ${errorBody}` : ''}`,
              {
                statusCode: res.status,
                retryable: res.status >= 500,
              }
            );
          }
          const remainingAudioBytes = MAX_TTS_AUDIO_BYTES - audioParts.reduce((total, part) => total + part.byteLength, 0);
          const audio = await readTtsAudioResponse(res, remainingAudioBytes);
          if (!audio) {
            throw new ProviderInvocationError('Deepgram TTS returned an empty, non-audio, or oversized response.', {
              retryable: true,
            });
          }
          audioParts.push(audio);
        }
        const audioBuffer = Buffer.concat(audioParts);
        return {
          audioDataUrl: `data:audio/mpeg;base64,${audioBuffer.toString('base64')}`,
          sanitizedText,
          estimatedSpokenDurationSec: fallbackDurationSec,
          modelUsed: model,
        };
      }

      if (ctx.provider.id === 'elevenlabs') {
        if (!cfg.elevenlabs.configured || !cfg.elevenlabs.apiKey) return null;
        const voiceId =
          params.elevenLabsVoiceId && /^[a-zA-Z0-9_-]{8,64}$/.test(params.elevenLabsVoiceId)
            ? params.elevenLabsVoiceId
            : (params.voiceName && ELEVENLABS_VOICE_MAP[params.voiceName]) ||
              '21m00Tcm4TlvDq8ikWAM';
        for (let attempt = 0; attempt < 2; attempt++) {
          const res = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${voiceId}`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'xi-api-key': cfg.elevenlabs.apiKey,
            },
            signal: AbortSignal.timeout(Math.min(ctx.timeoutMs, 12000)),
            body: JSON.stringify({
              text: sanitizedText,
              model_id: 'eleven_multilingual_v2',
            }),
          });
          if (res.ok) {
            const audio = await readTtsAudioResponse(res);
            if (!audio) return null;
            const b64 = audio.toString('base64');
            return {
              audioDataUrl: `data:audio/mpeg;base64,${b64}`,
              sanitizedText,
              estimatedSpokenDurationSec: fallbackDurationSec,
              modelUsed: 'eleven_multilingual_v2',
            };
          }
          if (res.status === 429 || res.status >= 500) {
            if (attempt === 0) {
              await new Promise((r) => setTimeout(r, 900));
              continue;
            }
            throw new ProviderInvocationError(`ElevenLabs HTTP ${res.status}`, {
              statusCode: res.status,
              retryAfterMs: parseRetryAfterMs(res.headers.get('retry-after')),
              retryable: true,
            });
          }
          break;
        }
        return null;
      }

      if (ctx.provider.id === 'storyframe_dsp_fallback') {
        return {
          audioDataUrl: synthesizeHarmonicVoiceWavDataUrl(fallbackDurationSec),
        sanitizedText,
        estimatedSpokenDurationSec: fallbackDurationSec,
        modelUsed: 'synthetic-harmonic-wav',
          isSyntheticFallback: true,
        };
      }
      return null;
    }
  );

  return {
    ...voiceRun.result,
    providerUsed: voiceRun.providerUsed,
    latencyMs: Date.now() - start,
  };
}

export interface AlignedCaptionCue {
  startSec: number;
  endSec: number;
  text: string;
}

/**
 * Live Deepgram Nova-2 word-level speech alignment (`DEEPGRAM_API_KEY`).
 * Groups recognized words into crisp 3-5 word caption cues with real millisecond-accurate timestamps.
 */
export async function alignAudioWithDeepgramNova2(params: {
  audioBuffer: Buffer;
  contentType: string;
  fallbackText?: string;
  fallbackDurationSec?: number;
}): Promise<{
  cues: AlignedCaptionCue[];
  transcript: string;
  providerUsed: 'deepgram' | 'deterministic_aligner';
  modelUsed: string;
  latencyMs: number;
  wordCount: number;
}> {
  const start = Date.now();
  const cfg = getServerEnvConfig();

  const alignRun = await unifiedProviderRegistry.executeWithFailover<{
    cues: AlignedCaptionCue[];
    transcript: string;
    providerUsed: 'deepgram' | 'deterministic_aligner';
    modelUsed: string;
    wordCount: number;
  }>(
    { capability: 'transcription' },
    async (ctx) => {
      if (ctx.provider.id === 'deepgram') {
        if (!cfg.deepgram.configured || !cfg.deepgram.apiKey || params.audioBuffer.byteLength <= 256) {
          return null;
        }
        const res = await fetch(
          'https://api.deepgram.com/v1/listen?model=nova-2&smart_format=true&punctuate=true&utterances=true',
          {
            method: 'POST',
            headers: {
              Authorization: `Token ${cfg.deepgram.apiKey.trim()}`,
              'Content-Type': params.contentType || 'audio/mpeg',
            },
            signal: AbortSignal.timeout(Math.min(ctx.timeoutMs, 12000)),
            body: new Uint8Array(params.audioBuffer),
          }
        );

        if (res.status === 429 || res.status >= 500) {
          throw new ProviderInvocationError(`Deepgram HTTP ${res.status}`, {
            statusCode: res.status,
            retryAfterMs: parseRetryAfterMs(res.headers.get('retry-after')),
            retryable: true,
          });
        }
        if (res.ok) {
          const data = (await readJsonResponseWithLimit<any>(res, 2 * 1024 * 1024) ?? {}) as {
            results?: {
              channels?: Array<{
                alternatives?: Array<{
                  transcript?: string;
                  words?: Array<{ word?: string; punctuated_word?: string; start?: number; end?: number }>;
                }>;
              }>;
            };
          };
          const alt = data.results?.channels?.[0]?.alternatives?.[0];
          const words = Array.isArray(alt?.words) ? alt.words : [];
          if (words.length > 0) {
            // Group aligned words on punctuation boundaries, acoustic pauses, and natural phrase boundaries
            const cues: AlignedCaptionCue[] = [];
            let group: typeof words = [];
            const DANGLING = new Set(['a', 'an', 'the', 'in', 'on', 'at', 'to', 'for', 'of', 'with', 'and', 'or', 'but']);

            const flushGroup = (slice: typeof words) => {
              if (slice.length === 0) return;
              const first = slice[0];
              const last = slice[slice.length - 1];
              const phrase = slice
                .map((w) => (w.punctuated_word || w.word || '').trim())
                .filter(Boolean)
                .join(' ');
              if (phrase) {
                cues.push({
                  startSec: Number((first.start ?? 0).toFixed(2)),
                  endSec: Number((last.end ?? (first.start ?? 0) + 0.5).toFixed(2)),
                  text: phrase,
                });
              }
            };

            for (let i = 0; i < words.length; i++) {
              const cur = words[i];
              const next = words[i + 1];
              group.push(cur);

              const curToken = (cur.punctuated_word || cur.word || '').trim();
              const endsPunct = /[.!?,;:—–]$/.test(curToken);
              const pauseGap = next && typeof next.start === 'number' && typeof cur.end === 'number'
                ? next.start - cur.end
                : 0;
              const curCharLen = group.map((w) => (w.punctuated_word || w.word || '').trim()).join(' ').length;
              const nextTokenLower = (next?.word || '').toLowerCase();
              const curTokenLower = curToken.replace(/[^a-zA-Z']/g, '').toLowerCase();

              const shouldBreakAtLimit =
                (group.length >= 5 || curCharLen >= 28) && !DANGLING.has(curTokenLower);
              const shouldBreakBeforeClauseWord =
                group.length >= 3 &&
                !DANGLING.has(curTokenLower) &&
                /^(?:and|but|or|when|while|because|in|on|at|with|from|into)$/.test(nextTokenLower);

              if (endsPunct || pauseGap > 0.24 || shouldBreakAtLimit || shouldBreakBeforeClauseWord) {
                flushGroup(group);
                group = [];
              }
            }
            if (group.length > 0) {
              flushGroup(group);
            }
            if (cues.length > 0) {
              return {
                cues,
                transcript: String(alt?.transcript || params.fallbackText || '').trim(),
                providerUsed: 'deepgram',
                modelUsed: 'nova-2-general',
                wordCount: words.length,
              };
            }
          }
        }
        return null;
      }

      const text = (params.fallbackText || '').trim();
      const phrases = splitTextIntoSubtitlePhrases(text, {
        maxWordsPerLine: 4,
        maxCharsPerLine: 28,
      });
      const tokens = text ? text.split(/\s+/).filter(Boolean) : [];
      const totalDur = Math.max(1, Number(params.fallbackDurationSec) || 5);
      const cues: AlignedCaptionCue[] = [];
      if (phrases.length > 0) {
        const totalWeight = phrases.reduce((acc, p) => acc + Math.max(4, p.length), 0);
        let cursor = 0;
        for (let i = 0; i < phrases.length; i++) {
          const share = Math.max(4, phrases[i].length) / Math.max(1, totalWeight);
          const span = i === phrases.length - 1 ? Math.max(0.2, totalDur - cursor) : share * totalDur;
          cues.push({
            startSec: Number(cursor.toFixed(2)),
            endSec:
              i === phrases.length - 1
                ? Number(totalDur.toFixed(2))
                : Number(Math.min(totalDur, cursor + span).toFixed(2)),
            text: phrases[i],
          });
          cursor += span;
        }
      }

      return {
        cues,
        transcript: text,
        providerUsed: 'deterministic_aligner',
        modelUsed: 'storyframe-srt-aligner-v1',
        wordCount: tokens.length,
      };
    }
  );

  return {
    ...alignRun.result,
    latencyMs: Date.now() - start,
  };
}

/**
 * Live Resend Transactional Email Alert (`RESEND_API_KEY`) for render completion & recovery notices.
 * Non-fatal: never throws or breaks studio mutations if email delivery is rate-limited or sandboxed.
 */
export async function sendStudioEmailAlert(params: {
  toEmail: string;
  subject: string;
  html: string;
}): Promise<{ sent: boolean; messageId: string | null; latencyMs: number; status?: number }> {
  const start = Date.now();
  const cfg = getServerEnvConfig();
  const recipient = (params.toEmail || '').trim();
  if (!cfg.resend.configured || !cfg.resend.apiKey || !recipient || !recipient.includes('@')) {
    return { sent: false, messageId: null, latencyMs: Date.now() - start };
  }

  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${cfg.resend.apiKey.trim()}`,
        'Content-Type': 'application/json',
      },
      signal: AbortSignal.timeout(8000),
      body: JSON.stringify({
        from: 'StoryFrame AI Studio <onboarding@resend.dev>',
        to: [recipient],
        subject: params.subject.slice(0, 140),
        html: params.html,
      }),
    });
    const data = (await readJsonResponseWithLimit<any>(res, 2 * 1024 * 1024) ?? {}) as { id?: string };
    return {
      sent: res.ok,
      messageId: typeof data.id === 'string' ? data.id : null,
      latencyMs: Date.now() - start,
      status: res.status,
    };
  } catch {
    return { sent: false, messageId: null, latencyMs: Date.now() - start };
  }
}

/**
 * Executes the 6-Stage Viral Planner via Ollama Cloud (`OLLAMA_API_KEY`)
 * with strict JSON Schema enforcement and Stage 6 Self-Critic validation. Server-only.
 */
export async function generateViralProductionPlan(params: {
  title: string;
  prompt: string;
  formatType: 'short_form' | 'long_form' | 'image';
  targetDurationSec: number;
  aspectRatio: '9:16' | '16:9' | '1:1' | '4:5';
  visualStyle: string;
  targetPlatform: string;
  recentAngles?: string[];
  skipLiveApis?: boolean;
}): Promise<{ viralPlan: ViralPlan; providerUsed: string; modelUsed: string; latencyMs: number }> {
  const start = Date.now();
  const cfg = getServerEnvConfig();
  const seed = generateAntiSamenessSeedConstraints(params.title.length + params.targetDurationSec);

  const userDirective = JSON.stringify({
    user_prompt: `${params.title}: ${params.prompt}`,
    requested_format: {
      type: params.formatType === 'image' ? 'image' : params.targetDurationSec <= 60 ? 'short' : 'long',
      duration_s: params.targetDurationSec,
      aspect_ratio: params.aspectRatio,
      platform: params.targetPlatform,
      visual_style: params.visualStyle,
    },
    seed_constraints: seed,
    recent_outputs: params.recentAngles || ['countdown', 'pov'],
  });

  if (!params.skipLiveApis && cfg.ollama.configured && cfg.ollama.apiKey) {
    try {
      const modelId = cfg.ollama.defaultModel;
      const res = await fetch(`${cfg.ollama.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${cfg.ollama.apiKey}`,
        },
        signal: AbortSignal.timeout(16000),
        body: JSON.stringify({
          model: modelId,
          response_format: { type: 'json_object' },
          messages: [
            { role: 'system', content: VIRAL_PLANNER_SYSTEM_PROMPT },
            { role: 'user', content: userDirective },
          ],
        }),
      });
      if (res.ok) {
        const data = await readJsonResponseWithLimit<any>(res, 2 * 1024 * 1024) ?? {};
        const rawContent = String(data.choices?.[0]?.message?.content || '{}')
          .replace(/^```(?:json)?\s*/i, '')
          .replace(/\s*```$/i, '')
          .trim();
        const parsed = JSON.parse(rawContent) as ViralPlan;
        if (parsed.intent_lock?.subject && Array.isArray(parsed.beats) && parsed.beats.length >= 3) {
          return {
            viralPlan: validateAndRepairViralPlan(parsed),
            providerUsed: 'ollama_cloud',
            modelUsed: modelId,
            latencyMs: Date.now() - start,
          };
        }
      }
    } catch {
      // Fallback to deterministic Stage 1-6 engine
    }
  }

  return {
    viralPlan: buildDeterministicViralPlan({
      ...params,
      seedIndex: params.title.length + params.targetDurationSec,
    }),
    providerUsed: 'storyframe_viral_planner',
    modelUsed: 'viral-planner-v1',
    latencyMs: Date.now() - start,
  };
}

/**
 * Executes the Viral Metadata Writer via Ollama Cloud (`OLLAMA_API_KEY`)
 * with Self-Check Quality Gate (honesty >= 8, relevance >= 8). Server-only.
 */
export async function generateViralMetadataPackage(params: {
  plan: ViralPlan;
  platforms?: ViralPlatformId[];
  subtitlesEnabled?: boolean;
  brandVoice?: string;
  recentPatterns?: TitlePattern[];
  skipLiveApis?: boolean;
}): Promise<{ metadata: ViralMetadata; providerUsed: string; modelUsed: string; latencyMs: number }> {
  const start = Date.now();
  const cfg = getServerEnvConfig();

  const userPayload = JSON.stringify({
    viral_plan: {
      intent_lock: params.plan.intent_lock,
      amplifier: params.plan.amplifier,
      format: params.plan.format,
      chapters: params.plan.chapters,
      beats: params.plan.beats.slice(0, 12),
    },
    target_platforms: params.platforms || [
      'youtube',
      'youtube_shorts',
      'tiktok',
      'instagram_reels',
      'x',
      'farcaster',
    ],
    subtitles: { enabled: params.subtitlesEnabled !== false },
    brand_voice: params.brandVoice || 'Authoritative, high-curiosity editorial documentary',
    recent_outputs: params.recentPatterns || [],
  });

  if (!params.skipLiveApis && cfg.ollama.configured && cfg.ollama.apiKey) {
    try {
      const modelId = cfg.ollama.defaultModel;
      const res = await fetch(`${cfg.ollama.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${cfg.ollama.apiKey}`,
        },
        signal: AbortSignal.timeout(16000),
        body: JSON.stringify({
          model: modelId,
          response_format: { type: 'json_object' },
          messages: [
            { role: 'system', content: VIRAL_METADATA_WRITER_SYSTEM_PROMPT },
            { role: 'user', content: userPayload },
          ],
        }),
      });
      if (res.ok) {
        const data = await readJsonResponseWithLimit<any>(res, 2 * 1024 * 1024) ?? {};
        const rawContent = String(data.choices?.[0]?.message?.content || '{}')
          .replace(/^```(?:json)?\s*/i, '')
          .replace(/\s*```$/i, '')
          .trim();
        const parsed = JSON.parse(rawContent) as ViralMetadata;
        if (parsed.titles?.primary && Array.isArray(parsed.platforms)) {
          return {
            metadata: validateAndRepairViralMetadata(parsed, params.plan, params.recentPatterns),
            providerUsed: 'ollama_cloud',
            modelUsed: modelId,
            latencyMs: Date.now() - start,
          };
        }
      }
    } catch {
      // Fallback to deterministic metadata engine
    }
  }

  return {
    metadata: buildDeterministicViralMetadata(params),
    providerUsed: 'storyframe_metadata_engine',
    modelUsed: 'viral-metadata-v1',
    latencyMs: Date.now() - start,
  };
}

