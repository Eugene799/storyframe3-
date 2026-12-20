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
import { validateSafeExternalUrl } from './crypto-and-storage.ts';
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
  buildGlobalStyleBible,
  calculateTargetWordRange,
  detectVisualMetaphorRequirement,
  evaluateStockMetadataRelevance,
  extractCleanStockQuery,
  injectGlobalStyleIntoVisualPrompt,
  repairOrRegenerateSceneNarration,
  rewriteAndValidateNarrationNaturalness,
  sanitizeNarrationForTts,
  splitTextIntoSubtitlePhrases,
  validateCompleteNarrationSentence,
} from './script-sanitizer-and-bible.ts';
import { inspectVisualAssetQuality } from './visual-qa-gate.ts';
import {
  unifiedProviderRegistry,
  ProviderInvocationError,
} from './unified-provider-registry.ts';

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
    narration: string;
    narrationText: string;
    audio_cue: string;
    visual_prompt: string;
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

  const normalizeAndRepairLlmPayload = (
    raw: Record<string, unknown>
  ): { payload: GeneratedStoryboardPayload; invalidCount: number } => {
    const rawGlobal = (raw.global_style || {}) as Partial<GlobalStyleBible>;
    const globalStyle = buildGlobalStyleBible({
      prompt: params.prompt,
      title: params.title,
      visualStyle: params.visualStyle,
      aspectRatio: params.aspectRatio,
      llmGlobalStyle: rawGlobal,
    });

    const rawScenes = Array.isArray(raw.scenes) ? (raw.scenes as Array<Record<string, unknown>>) : [];
    let invalidCount = 0;

    const normalizedScenes: GeneratedStoryboardPayload['scenes'] = rawScenes.map((sc, idx) => {
      const sceneNum = Number(sc.sceneNumber || idx + 1);
      const rawSpoken = String(sc.narration ?? sc.narrationText ?? '').trim();
      const preCheck = rewriteAndValidateNarrationNaturalness(rawSpoken);
      if (!preCheck.valid) invalidCount += 1;

      const repaired = repairOrRegenerateSceneNarration({
        rawNarration: preCheck.text || rawSpoken,
        sceneNumber: sceneNum,
        totalScenes: Math.max(rawScenes.length, params.sceneCountToGenerate),
        topicTitle: String(sc.title || params.title),
      });

      const audioCue =
        String(sc.audio_cue || '').trim() ||
        'subtle lo-fi ambient pad, soft room tone, instrumental underscore';
      const mustMatchLighting =
        String(sc.must_match_lighting || '').trim() ||
        `${globalStyle.time_of_day}, ${globalStyle.palette}`;
      const rawVisualPrompt = String(
        sc.visual_prompt || sc.imagePrompt || sc.visualDescription || params.prompt
      ).trim();
      const lockedVisualPrompt = injectGlobalStyleIntoVisualPrompt(
        rawVisualPrompt,
        globalStyle,
        mustMatchLighting
      );
      const rawStockQuery = String(sc.stock_query || rawVisualPrompt).trim();
      const stockQuery = extractCleanStockQuery(rawStockQuery, globalStyle);
      const cameraMovement = String(sc.cameraMovement || 'Slow Dolly In').trim();
      const videoPrompt = injectGlobalStyleIntoVisualPrompt(
        String(sc.video_prompt || sc.videoPrompt || `${rawVisualPrompt}. ${cameraMovement}`),
        globalStyle,
        mustMatchLighting
      );
      const requiresAiVisualMetaphor =
        Boolean(sc.requires_ai_visual || sc.requiresAiVisualMetaphor) ||
        detectVisualMetaphorRequirement(rawVisualPrompt, repaired.narration);

      return {
        sceneNumber: sceneNum,
        chapterTitle: String(sc.chapterTitle || 'Main Sequence'),
        title: String(sc.title || `Scene ${String(sceneNum).padStart(2, '0')}`),
        narration: repaired.narration,
        narrationText: repaired.narration,
        audio_cue: audioCue,
        visual_prompt: lockedVisualPrompt,
        stock_query: stockQuery,
        must_match_lighting: mustMatchLighting,
        visualDescription: String(sc.visualDescription || rawVisualPrompt),
        imagePrompt: lockedVisualPrompt,
        videoPrompt,
        cameraMovement,
        lightingNotes: mustMatchLighting,
        transitionType: String(sc.transitionType || 'Cross Dissolve'),
        textOverlay: String(sc.textOverlay || '')
          .split(/\s+/)
          .filter(Boolean)
          .slice(0, 4)
          .join(' ')
          .toUpperCase(),
        requiresAiVisualMetaphor,
      };
    });

    const rawScript = (raw.script || {}) as Record<string, unknown>;
    const cleanHook =
      sanitizeNarrationForTts(String(rawScript.hookText || '')) ||
      normalizedScenes[0]?.narration ||
      params.title;
    const cleanCta =
      sanitizeNarrationForTts(String(rawScript.callToAction || '')) ||
      'Save this breakdown and follow for the next chapter.';

    const creativeBrief = (raw.creativeBrief || {}) as GeneratedStoryboardPayload['creativeBrief'];
    const storyboard = (raw.storyboard || {}) as GeneratedStoryboardPayload['storyboard'];

    return {
      invalidCount,
      payload: {
        global_style: globalStyle,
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
          visualMotif: creativeBrief.visualMotif || globalStyle.setting_world,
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
            `${globalStyle.time_of_day} · ${globalStyle.palette} · ${globalStyle.camera_style}`,
          continuityRules:
            storyboard.continuityRules ||
            `${globalStyle.setting_world}. ${globalStyle.negative_rules}`,
          characterBible: Array.isArray(storyboard.characterBible)
            ? storyboard.characterBible
            : [],
        },
        scenes: normalizedScenes,
      },
    };
  };

  const deterministicBuild = (): GeneratedStoryboardPayload => {
    const cleanSubject = sanitizeNarrationForTts(params.title) || 'This craft';
    const shortSubject = cleanSubject.split(/\s+/).slice(0, 4).join(' ');
    const shotAngles = [
      'close-up perspective over workspace',
      'medium three-quarter subject shot',
      'wide room framing showing environment',
      'detail macro shot of hands and tools',
      'low-angle atmospheric framing',
      'over-the-shoulder view of focused work',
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

    const scenes: GeneratedStoryboardPayload['scenes'] = Array.from(
      { length: params.sceneCountToGenerate },
      (_, idx) => {
        const num = idx + 1;
        const angleCue = shotAngles[idx % shotAngles.length];
        const lightCue = baseGlobalStyle.palette;
        const narrationTemplates = [
          `${shortSubject} starts when every distraction fades, and your real work begins.`,
          `Most people chase busy habits all week, yet miss what steady execution truly demands.`,
          `One focused hour without noise beats a long, scattered afternoon of half-finished effort.`,
          `Clear the clutter in front of you before small distractions derail the evening.`,
          `A steady working rhythm turns intimidating problems into small, clear steps you can finish.`,
          `Nobody sees the quiet preparation, yet every worthwhile result depends on those calm hours.`,
          `Once outside noise drops away, stubborn challenges start making honest, practical sense to you.`,
          `Calm persistence always outlasts loud bursts of urgency whenever the real pressure arrives.`,
          `Carry that simple standard into tomorrow, and let honest craft guide your next step.`,
          `Real progress belongs to the builders who stay patient long after everyone else quits.`,
        ];
        const rawNarration = narrationTemplates[idx % narrationTemplates.length];
        const repaired = repairOrRegenerateSceneNarration({
          rawNarration,
          sceneNumber: num,
          totalScenes: params.sceneCountToGenerate,
          topicTitle: cleanSubject,
        });

        const concreteVisual = `${angleCue} showing ${cleanSubject} in ${baseGlobalStyle.setting_world}, beat ${num}, ${params.visualStyle}`;
        const lockedVisual = injectGlobalStyleIntoVisualPrompt(
          concreteVisual,
          baseGlobalStyle,
          `${baseGlobalStyle.time_of_day}, ${lightCue}`
        );
        const videoPrompt = injectGlobalStyleIntoVisualPrompt(
          `${cameras[idx % cameras.length]} across ${angleCue} in ${baseGlobalStyle.setting_world}`,
          baseGlobalStyle,
          `${baseGlobalStyle.time_of_day}, ${lightCue}`
        );
        const stockQuery = extractCleanStockQuery(
          `${cleanSubject} ${angleCue} ${baseGlobalStyle.setting_world}`,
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
          visual_prompt: lockedVisual,
          stock_query: stockQuery,
          must_match_lighting: `${baseGlobalStyle.time_of_day}, ${lightCue}`,
          visualDescription: `${concreteVisual} (${baseGlobalStyle.time_of_day})`,
          imagePrompt: lockedVisual,
          videoPrompt,
          cameraMovement: cameras[idx % cameras.length],
          lightingNotes: `${baseGlobalStyle.time_of_day}, ${lightCue}`,
          transitionType: transitions[idx % transitions.length],
          textOverlay:
            num === 1
              ? cleanSubject.split(/\s+/).slice(0, 4).join(' ').toUpperCase()
              : `STEP ${String(num).padStart(2, '0')}`,
          requiresAiVisualMetaphor: detectVisualMetaphorRequirement(
            concreteVisual,
            repaired.narration
          ),
        };
      }
    );

    return {
      global_style: baseGlobalStyle,
      creativeBrief: {
        objective: `Produce an audio-driven ${params.targetDurationSec}s ${params.formatType.replace('_', '-')} production for ${params.targetPlatform}.`,
        targetAudience: 'Creators and viewers seeking cohesive, focused visual storytelling.',
        toneAndPacing: `Natural spoken cadence (${wordBudget.minTotalWords}-${wordBudget.maxTotalWords} words) with 0.35s breathing room per scene.`,
        visualMotif: baseGlobalStyle.setting_world,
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
        styleGuide: `${baseGlobalStyle.time_of_day} · ${baseGlobalStyle.palette} · ${baseGlobalStyle.camera_style}`,
        continuityRules: `${baseGlobalStyle.setting_world}. ${baseGlobalStyle.negative_rules}`,
        characterBible: [],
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
                    '- creativeBrief: {objective, targetAudience, toneAndPacing, visualMotif, colorGrading}\n' +
                    '- script: {hookText, fullNarration, callToAction, alternativeHooks: string[]}\n' +
                    '- storyboard: {styleGuide, continuityRules, characterBible: [{name, role, visualTraits}]}\n' +
                    '- scenes: [{sceneNumber, chapterTitle, title, narration, audio_cue, visual_prompt, stock_query, must_match_lighting, video_prompt, cameraMovement, transitionType, textOverlay, requires_ai_visual}]\n\n' +
                    'STRICT RULES FOR EVERY SCENE:\n' +
                    '1) "narration" MUST read like natural spoken human storytelling — NOT literal visual descriptions or padded filler. Keep short punchy lines short; NEVER end any sentence with forced filler adverbs ("deeply", "silently", "brightly", "softly", "still", "above", "tonight").\n' +
                    '2) ZERO meta/camera/style words inside "narration": NEVER mention "the camera", "pulls away", "morphs into", "warm amber", "navy", "final loop", "frame", "scene", or "visual". Keep ALL camera, lighting, color-palette, and transition terms strictly inside visual_prompt and video_prompt.\n' +
                    '3) ZERO brackets [...], ZERO parentheses (...), ZERO stage/music/SFX directions inside narration (put sound/music strictly in "audio_cue").\n' +
                    '4) Ground "narration" in what real B-roll shows cleanly: NEVER promise unfilmable micro-actions ("the developer smiles", "pulses with hope", "rocket launches from tallest tower", "the empty street"). If a literal visual metaphor (e.g. code dissolving into a skyline) is required, set "requires_ai_visual": true.\n' +
                    '5) "stock_query" MUST be 3-5 concrete filmable keywords matching time_of_day (never street signage, mall signs, storefront logos, or bright beige daytime offices for night scenes).\n' +
                    `6) Total spoken words across ALL scenes MUST stay strictly between ${wordBudget.minTotalWords} and ${wordBudget.maxTotalWords} words (~${wordBudget.wordsPerScene} words/scene) so final duration lands tightly between ${wordBudget.minDurationSec}s and ${wordBudget.maxDurationSec}s.\n` +
                    '7) Keep every textOverlay to max 4 uppercase words.',
                },
                {
                  role: 'user',
                  content: `Create a ${params.targetDurationSec}s ${params.formatType} (${params.aspectRatio}) video production plan for "${params.title}" targeting ${params.targetPlatform} in ${params.visualStyle} style. Brief: ${params.prompt}. Recommended baseline visual bible: ${JSON.stringify(baseGlobalStyle)}. Generate exactly ${params.sceneCountToGenerate} distinct scenes.${correctionHint}`,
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

          const data = await res.json();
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
            if (
              attempt === 0 &&
              (normalized.invalidCount > Math.ceil(normalized.payload.scenes.length * 0.25) ||
                totalWords > wordBudget.maxTotalWords + 8)
            ) {
              correctionHint = ` REJECTED PREVIOUS DRAFT: Keep total spoken narration strictly within ${wordBudget.minTotalWords}-${wordBudget.maxTotalWords} words (got ${totalWords}), zero trailing filler adverbs (deeply/silently/brightly/softly/still/above/tonight), zero camera/palette meta words, and complete natural sentences.`;
              continue;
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

async function runQaGateOnRemoteOrDataVisual(params: {
  sourceUrl: string;
  targetAspectRatio: string;
  globalStyle?: GlobalStyleBible | null;
}): Promise<{ passed: boolean; reasons: string[]; autoCropFilter?: string }> {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sf-visqa-'));
  try {
    let targetFile: string | null = null;
    if (params.sourceUrl.startsWith('data:')) {
      const m = /^data:([a-zA-Z0-9/+.-]+);base64,([A-Za-z0-9+/=\s]+)$/.exec(params.sourceUrl);
      if (!m) return { passed: false, reasons: ['Invalid data URI visual payload.'] };
      const ext = m[1].includes('png') ? 'png' : m[1].includes('mp4') ? 'mp4' : 'jpg';
      targetFile = path.join(tmpDir, `candidate.${ext}`);
      await fs.writeFile(targetFile, Buffer.from(m[2].replace(/\s+/g, ''), 'base64'));
    } else if (params.sourceUrl.startsWith('http')) {
      const safe = validateSafeExternalUrl(params.sourceUrl);
      if (!safe.valid) return { passed: false, reasons: ['Blocked unsafe external URL.'] };
      const res = await fetch(params.sourceUrl, {
        headers: { 'User-Agent': 'StoryFrame-VisualQAGate/1.0' },
        signal: AbortSignal.timeout(8000),
      }).catch(() => null);
      if (!res?.ok) return { passed: false, reasons: ['Candidate fetch failed.'] };
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.byteLength < 512 || buf.byteLength > 25 * 1024 * 1024) {
        return { passed: false, reasons: ['Candidate file size out of safe bounds.'] };
      }
      const ct = (res.headers.get('content-type') || '').toLowerCase();
      const ext = ct.includes('mp4') || params.sourceUrl.includes('.mp4') ? 'mp4' : ct.includes('png') ? 'png' : 'jpg';
      targetFile = path.join(tmpDir, `candidate.${ext}`);
      await fs.writeFile(targetFile, buf);
    }

    if (!targetFile) return { passed: false, reasons: ['Unsupported visual URL format.'] };
    const decision = await inspectVisualAssetQuality({
      filePath: targetFile,
      targetAspectRatio: params.targetAspectRatio,
      globalStyle: params.globalStyle,
    });
    return {
      passed: decision.passed,
      reasons: decision.reasons,
      autoCropFilter: decision.autoCropFilter,
    };
  } catch {
    return { passed: true, reasons: [] };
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
    ).catch(() => null);
    if (!res?.ok) continue;

    const data = await res.json().catch(() => null);
    const photos: Array<{ alt?: string; url?: string; width?: number; height?: number; src?: { large2x?: string; large?: string } }> =
      Array.isArray(data?.photos) ? data.photos : [];
    if (photos.length === 0) continue;

    for (let i = 0; i < Math.min(photos.length, 10); i++) {
      const candidate = photos[(params.sceneIdx + i) % photos.length];
      const url = candidate?.src?.large2x || candidate?.src?.large;
      if (!url || params.excludeSet.has(url)) continue;

      const relevance = evaluateStockMetadataRelevance(
        `${candidate?.alt || ''} ${candidate?.url || ''}`,
        params.globalStyle
      );
      if (!relevance.accepted) continue;

      const qa = await runQaGateOnRemoteOrDataVisual({
        sourceUrl: url,
        targetAspectRatio: params.aspectRatio,
        globalStyle: params.globalStyle,
      });
      if (qa.passed) {
        return url;
      }
    }
  }
  return null;
}

async function tryLeonardoImageCandidate(params: {
  apiKey: string;
  prompt: string;
  aspectRatio: string;
  excludeSet: Set<string>;
}): Promise<string | null> {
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
      prompt: params.prompt.slice(0, 900),
      width: dims.width,
      height: dims.height,
      num_images: 1,
      alchemy: false,
    }),
  }).catch(() => null);

  if (!createRes?.ok) return null;
  const createData = await createRes.json().catch(() => null);
  const generationId = createData?.sdGenerationJob?.generationId;
  if (!generationId) return null;

  for (let attempt = 0; attempt < 6; attempt++) {
    await new Promise((r) => setTimeout(r, 1800));
    const pollRes = await fetch(
      `https://cloud.leonardo.ai/api/rest/v1/generations/${encodeURIComponent(generationId)}`,
      {
        headers: {
          Accept: 'application/json',
          Authorization: `Bearer ${params.apiKey.trim()}`,
        },
        signal: AbortSignal.timeout(4500),
      }
    ).catch(() => null);
    if (pollRes?.ok) {
      const pollData = await pollRes.json().catch(() => null);
      const generatedUrl = pollData?.generations_by_pk?.generated_images?.[0]?.url;
      if (generatedUrl && !params.excludeSet.has(generatedUrl)) {
        return generatedUrl;
      }
      if (pollData?.generations_by_pk?.status === 'FAILED') {
        break;
      }
    }
  }
  return null;
}

/**
 * Agent 5 — Real Image Generation via:
 * 1. Cloudflare Workers AI FREE tier (`@cf/black-forest-labs/flux-1-schnell` + SDXL fallback with unique per-call seeds)
 * 2. Leonardo AI (`LEONARDO_API_KEY`) & Pexels Editorial Photography (`PEXELS_API_KEY`) with deduplication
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
  stockQuery?: string;
}): Promise<{ imageUrl: string; providerUsed: string; modelUsed: string; latencyMs: number; isFallback?: boolean; qaNotes?: string }> {
  const start = Date.now();
  const cfg = getServerEnvConfig();
  const validRatio = ['1:1', '3:4', '4:3', '9:16', '16:9'].includes(params.aspectRatio)
    ? params.aspectRatio
    : '16:9';
  const sceneIdx = Math.max(0, params.fallbackIndex ?? 0);
  const excludeSet = new Set((params.excludeUrls || []).filter(Boolean));
  const randomSeed =
    typeof params.seed === 'number' && Number.isFinite(params.seed)
      ? Math.max(1, Math.round(params.seed))
      : Math.floor(Math.random() * 2147483640) + 1 + sceneIdx * 97;
  const framingCue = SCENE_CAMERA_VARIATIONS[sceneIdx % SCENE_CAMERA_VARIATIONS.length];
  const basePrompt = params.globalStyle
    ? injectGlobalStyleIntoVisualPrompt(params.prompt, params.globalStyle)
    : params.prompt;
  const enrichedPrompt = `${basePrompt.slice(0, 780)}, ${framingCue}, aspect ratio ${validRatio}, distinct clean single composition, no garbled text, no multi-monitor yellow collage, no foreign street signs or storefront logos`;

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
      preferFast: params.forceAiGeneration ? false : params.preferFastStock,
      preferredProvider: params.forceAiGeneration ? 'cloudflare_workers_ai' : undefined,
    },
    async (ctx) => {
      if (ctx.provider.id === 'cloudflare_workers_ai') {
        if (!cfg.cloudflare.workersAiConfigured || !cfg.cloudflare.apiToken || !cfg.cloudflare.accountId) {
          return null;
        }
        const accountId = cfg.cloudflare.accountId.trim();
        const apiToken = cfg.cloudflare.apiToken.trim();
        const primaryModel = ctx.modelId || cfg.cloudflare.imageModel || '@cf/black-forest-labs/flux-1-schnell';

        for (let attempt = 0; attempt < 2; attempt++) {
          const cfRes = await fetch(
            `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/ai/run/${primaryModel}`,
            {
              method: 'POST',
              headers: {
                Authorization: `Bearer ${apiToken}`,
                'Content-Type': 'application/json',
              },
              signal: AbortSignal.timeout(Math.min(ctx.timeoutMs, 25000)),
              body: JSON.stringify({
                prompt: enrichedPrompt,
                steps: 4,
                seed: randomSeed + attempt * 17,
              }),
            }
          );

          if (cfRes.ok) {
            const contentType = (cfRes.headers.get('content-type') || '').toLowerCase();
            let candidateUri: string | null = null;
            if (contentType.includes('application/json')) {
              const cfData = await cfRes.json();
              const b64Image = cfData?.result?.image;
              if (typeof b64Image === 'string' && b64Image.length > 64) {
                candidateUri = `data:image/jpeg;base64,${b64Image}`;
              }
            } else if (contentType.includes('image/')) {
              const arrBuf = await cfRes.arrayBuffer();
              if (arrBuf.byteLength > 256) {
                const mime = contentType.split(';')[0].trim() || 'image/png';
                candidateUri = `data:${mime};base64,${Buffer.from(arrBuf).toString('base64')}`;
              }
            }
            if (candidateUri) {
              const qa = await runQaGateOnRemoteOrDataVisual({
                sourceUrl: candidateUri,
                targetAspectRatio: validRatio,
                globalStyle: params.globalStyle,
              });
              if (qa.passed) {
                return {
                  imageUrl: candidateUri,
                  providerUsed: 'cloudflare_workers_ai',
                  modelUsed: primaryModel,
                  qaNotes: 'Passed visual QA gate (sharpness, lighting, aspect).',
                };
              }
              if (attempt === 0) continue;
            }
          } else if (cfRes.status === 429 || cfRes.status >= 500) {
            if (attempt === 0) {
              await new Promise((r) => setTimeout(r, 850));
              continue;
            }
            throw new ProviderInvocationError(`Cloudflare Workers AI HTTP ${cfRes.status}`, {
              statusCode: cfRes.status,
              retryAfterMs: parseRetryAfterMs(cfRes.headers.get('retry-after')),
              retryable: true,
            });
          }
          break;
        }

        // Secondary free Cloudflare Workers AI model: SDXL
        const sdxlModel = '@cf/stabilityai/stable-diffusion-xl-base-1.0';
        const sdxlRes = await fetch(
          `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/ai/run/${sdxlModel}`,
          {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${apiToken}`,
              'Content-Type': 'application/json',
            },
            signal: AbortSignal.timeout(Math.min(ctx.timeoutMs, 25000)),
            body: JSON.stringify({
              prompt: enrichedPrompt,
              num_steps: 16,
              seed: randomSeed + 31,
            }),
          }
        );
        if (sdxlRes.ok) {
          const arrBuf = await sdxlRes.arrayBuffer();
          if (arrBuf.byteLength > 256) {
            const candidateUri = `data:image/png;base64,${Buffer.from(arrBuf).toString('base64')}`;
            const qa = await runQaGateOnRemoteOrDataVisual({
              sourceUrl: candidateUri,
              targetAspectRatio: validRatio,
              globalStyle: params.globalStyle,
            });
            if (qa.passed) {
              return {
                imageUrl: candidateUri,
                providerUsed: 'cloudflare_workers_ai',
                modelUsed: sdxlModel,
                qaNotes: 'Passed visual QA gate (SDXL fallback).',
              };
            }
          }
        } else if (sdxlRes.status === 429 || sdxlRes.status >= 500) {
          throw new ProviderInvocationError(`Cloudflare SDXL HTTP ${sdxlRes.status}`, {
            statusCode: sdxlRes.status,
            retryAfterMs: parseRetryAfterMs(sdxlRes.headers.get('retry-after')),
            retryable: true,
          });
        }
        return null;
      }

      if (ctx.provider.id === 'pexels_photo') {
        if (!cfg.pexels.configured || !cfg.pexels.apiKey) return null;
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
        const leoUrl = await tryLeonardoImageCandidate({
          apiKey: cfg.leonardo.apiKey,
          prompt: enrichedPrompt,
          aspectRatio: validRatio,
          excludeSet,
        });
        if (!leoUrl) return null;
        const qa = await runQaGateOnRemoteOrDataVisual({
          sourceUrl: leoUrl,
          targetAspectRatio: validRatio,
          globalStyle: params.globalStyle,
        });
        if (!qa.passed) return null;
        return {
          imageUrl: leoUrl,
          providerUsed: 'leonardo_ai',
          modelUsed: 'leonardo-rest-v1',
          qaNotes: 'Passed visual QA gate.',
        };
      }

      return {
        imageUrl: getStudioReferenceImage(sceneIdx, validRatio),
        providerUsed: 'studio_vault_fallback',
        modelUsed: 'curated-reference-frame',
        isFallback: true,
        qaNotes: 'Curated studio vault still selected for clean Ken Burns motion.',
      };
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
      const data = await res.json();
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
    const data = await res.json().catch(() => ({}));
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

    const data = await res.json().catch(() => ({}));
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
        const expData = await expRes.json().catch(() => ({}));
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

    const submitData = await submitRes.json().catch(() => ({}));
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
  preferredVideoProvider?: string;
  forceAiGeneration?: boolean;
  aiStyle?: string;
  visualPacing?: VideoGenVisualPacing;
  convertImagesToVideos?: boolean;
  globalStyle?: GlobalStyleBible | null;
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
  const validAspect = params.aspectRatio === '9:16' ? '9:16' : params.aspectRatio === '1:1' ? '1:1' : '16:9';
  const clampedSec = Math.max(4, Math.min(10, Math.round(params.durationSec || 5)));
  const sceneIdx = Math.max(0, params.sceneIndex ?? 0);
  const cleanQuery = buildVisualSearchQuery(params.stockQuery || params.prompt, params.globalStyle);
  const lockedPrompt = params.globalStyle
    ? injectGlobalStyleIntoVisualPrompt(params.prompt, params.globalStyle)
    : params.prompt;
  let pendingEverypixelTaskId: string | null = null;
  let pendingVideoGenRunId: string | null = null;

  // Explicit FFmpeg motion slot (used by Smart Budget Router or literal AI metaphor scenes to animate bespoke AI keyframes cleanly)
  if (params.preferredVideoProvider === 'ffmpeg_motion') {
    return {
      videoUrl: null,
      providerUsed: 'ffmpeg_motion_compiler',
      modelUsed: 'h264-zoompan-motion',
      latencyMs: Date.now() - start,
      note: 'Smart Rotation assigned stylized AI keyframe + FFmpeg Ken Burns camera motion.',
    };
  }

  const shouldTryVideoGen =
    params.enableVideoGen === true ||
    params.forceAiGeneration === true ||
    (params.preferredVideoProvider === 'videogen' && params.enableVideoGen !== false);
  const excludeVideoProviders: string[] = [];
  if (!shouldTryVideoGen) excludeVideoProviders.push('videogen');
  if (params.enableEverypixelVideo === false && !params.forceAiGeneration) {
    excludeVideoProviders.push('everypixel_video');
  }
  if (params.forceAiGeneration) {
    // Do not fall back to unrelated B-roll when scene explicitly depicts a scripted visual metaphor
    excludeVideoProviders.push('pexels_video');
  }

  const tryPexelsVideo = async (queryText: string) => {
    if (!cfg.pexels.configured || !cfg.pexels.apiKey) return null;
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
        const data = await res.json();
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
          const clipData = await clipRes.json().catch(() => ({}));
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
              const pollData = await pollRes.json().catch(() => ({}));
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
            const submitData = await submitRes.json();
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

      if (ctx.provider.id === 'pexels_video') {
        const primary = await tryPexelsVideo(cleanQuery);
        if (primary) return primary;
        const fallbackQuery = params.globalStyle?.is_dark_night_mood
          ? 'dark room minimal desk lamp night'
          : 'minimal studio work portrait';
        if (fallbackQuery !== cleanQuery) {
          return tryPexelsVideo(fallbackQuery);
        }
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
 * Generates a real playable 24kHz mono 16-bit WAV audio data URL if ElevenLabs is not configured or unreachable,
 * sized dynamically to spoken word count so audio-driven scene timing never truncates speech.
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
 * Agent 7 — Voiceover and Narration Generation via ElevenLabs (`ELEVENLABS_API_KEY`, `eleven_multilingual_v2`),
 * protected by deterministic pre-TTS sanitization so ZERO stage directions or audio cues ever enter TTS.
 */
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
  const sanitizedText = naturalPass.text;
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
            const arrBuf = await res.arrayBuffer();
            const b64 = Buffer.from(arrBuf).toString('base64');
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

      return {
        audioDataUrl: synthesizeHarmonicVoiceWavDataUrl(fallbackDurationSec),
        sanitizedText,
        estimatedSpokenDurationSec: fallbackDurationSec,
        modelUsed: 'synthetic-harmonic-wav',
        isSyntheticFallback: true,
      };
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
          const data = (await res.json().catch(() => ({}))) as {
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
    const data = (await res.json().catch(() => ({}))) as { id?: string };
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
        const data = await res.json();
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
        const data = await res.json();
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
