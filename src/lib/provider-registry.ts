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

export interface GeneratedStoryboardPayload {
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
    narrationText: string;
    visualDescription: string;
    imagePrompt: string;
    videoPrompt: string;
    cameraMovement: string;
    lightingNotes: string;
    transitionType: string;
    textOverlay: string;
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

function buildVisualSearchQuery(rawPrompt: string): string {
  const stopWords = new Set([
    'camera',
    'movement',
    'slow',
    'dolly',
    'orbital',
    'tracking',
    'shot',
    'crane',
    'ascending',
    'macro',
    'rack',
    'focus',
    'cinematic',
    'scene',
    'with',
    'and',
    'the',
    'for',
    'from',
    'that',
    'into',
    'this',
    'subtle',
    'natural',
    'dramatic',
    'lighting',
    'lens',
    '35mm',
    'editorial',
    'high',
    'contrast',
  ]);
  const tokens = rawPrompt
    .replace(/Camera movement:.*$/i, '')
    .replace(/[^a-zA-Z0-9\s]/g, ' ')
    .trim()
    .split(/\s+/)
    .filter((w) => w.length > 2 && !stopWords.has(w.toLowerCase()));

  return tokens.slice(0, 4).join(' ') || 'modern studio technology';
}

/**
 * Generates the multi-agent script, creative brief, storyboard, and scene prompts.
 * Uses Ollama Cloud (`OLLAMA_API_KEY`) when configured, with deterministic structured synthesizer fallback.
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

  // Primary: Ollama Cloud (OLLAMA_API_KEY)
  if (!params.skipLiveApis && cfg.ollama.configured && cfg.ollama.apiKey) {
    try {
      const res = await fetch(`${cfg.ollama.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${cfg.ollama.apiKey}`,
        },
        signal: AbortSignal.timeout(12000),
        body: JSON.stringify({
          model: 'llama3.3:70b',
          response_format: { type: 'json_object' },
          messages: [
            {
              role: 'system',
              content:
                'You are StoryFrame AI Multi-Agent Orchestrator. Output strict JSON with keys: creativeBrief ({objective, targetAudience, toneAndPacing, visualMotif, colorGrading}), script ({hookText, fullNarration, callToAction, alternativeHooks: string[]}), storyboard ({styleGuide, continuityRules, characterBible: [{name, role, visualTraits}]}), and scenes ([{sceneNumber, chapterTitle, title, narrationText, visualDescription, imagePrompt, videoPrompt, cameraMovement, lightingNotes, transitionType, textOverlay}]). Keep every textOverlay to max 4 uppercase words.',
            },
            {
              role: 'user',
              content: `Create a ${params.targetDurationSec}s ${params.formatType} (${params.aspectRatio}) video production plan for "${params.title}" targeting ${params.targetPlatform} in ${params.visualStyle} style. Brief: ${params.prompt}. Generate exactly ${params.sceneCountToGenerate} distinct scenes with specific visual and motion prompts.`,
            },
          ],
        }),
      });
      if (res.ok) {
        const data = await res.json();
        const parsed = JSON.parse(data.choices?.[0]?.message?.content || '{}') as GeneratedStoryboardPayload;
        if (parsed.scenes?.length && parsed.script?.hookText && parsed.creativeBrief?.objective) {
          return {
            payload: parsed,
            providerUsed: 'ollama_cloud',
            modelUsed: 'llama3.3:70b',
            latencyMs: Date.now() - start,
          };
        }
      }
    } catch {
      // Fallback to deterministic orchestrator cleanly
    }
  }

  // Deterministic production synthesizer fallback so journeys always succeed
  const scenes: GeneratedStoryboardPayload['scenes'] = Array.from({ length: params.sceneCountToGenerate }, (_, idx) => {
    const num = idx + 1;
    const cameras = ['Slow Dolly In', 'Orbital Tracking Shot', 'Crane Ascending', 'Low-Angle Gimbal Push', 'Macro Rack Focus'];
    const transitions = ['Cross Dissolve', 'Match Cut', 'Whip Pan', 'Dip to Black', 'L-Cut Audio Bridge'];
    return {
      sceneNumber: num,
      chapterTitle: params.formatType === 'long_form' ? `Chapter ${Math.ceil(num / 3)}: Deep Dive` : 'Main Sequence',
      title: `Scene ${String(num).padStart(2, '0')} — ${params.title} Sequence`,
      narrationText:
        num === 1
          ? `Every breakthrough in ${params.title} begins at the threshold of precision engineering and human curiosity.`
          : `As the sequence unfolds in stage ${num}, ${params.prompt.slice(0, 90)} reveals deeper structural complexity.`,
      visualDescription: `${params.visualStyle} composition framing key subject in ${params.aspectRatio} format with volumetric depth.`,
      imagePrompt: `${params.visualStyle}, ${params.prompt}, scene ${num}, dramatic natural rim lighting, 35mm editorial cinema lens, high contrast texture`,
      videoPrompt: `Subtle cinematic camera movement (${cameras[idx % cameras.length]}) across ${params.title} environment with natural atmospheric motion`,
      cameraMovement: cameras[idx % cameras.length],
      lightingNotes: 'Golden-blue volumetric key light with soft shadow roll-off',
      transitionType: transitions[idx % transitions.length],
      textOverlay: num === 1 ? params.title.split(/\s+/).slice(0, 4).join(' ').toUpperCase() : `0${num} · SEQUENCE`,
    };
  });

  return {
    payload: {
      creativeBrief: {
        objective: `Produce a high-retention ${params.targetDurationSec}s ${params.formatType.replace('_', '-')} production for ${params.targetPlatform}.`,
        targetAudience: 'Technical leaders, creators, and documentary viewers seeking high-density visual storytelling.',
        toneAndPacing: 'Authoritative, rhythmic 6-second scene cadence with dynamic visual hooks.',
        visualMotif: `${params.visualStyle} with disciplined negative space and tactile surface contrast.`,
        colorGrading: 'Leica 35mm documentary LUT — deep slate shadows with warm amber highlights.',
      },
      script: {
        hookText: `What happens when ${params.title} pushes past conventional limits?`,
        fullNarration: scenes.map((s) => s.narrationText).join(' '),
        callToAction: 'Explore the complete blueprint and subscribe for the next production chapter.',
        alternativeHooks: [
          `Inside the architecture that powers ${params.title}.`,
          `In the next ${params.targetDurationSec} seconds, see how ${params.title} transforms from concept to reality.`,
          `Three critical engineering decisions behind ${params.title}.`,
        ],
      },
      storyboard: {
        styleGuide: `${params.visualStyle} (${params.aspectRatio}) engineered for ${params.targetPlatform}.`,
        continuityRules: 'Maintain consistent subject wardrobe, directional key lighting from 45° left, and matched focal lengths.',
        characterBible: [
          {
            name: 'Dr. Elena Vance',
            role: 'Lead Research Architect',
            visualTraits: 'Dark tailored studio coat, silver-rimmed optical glasses, calm analytical presence.',
          },
        ],
      },
      scenes,
    },
    providerUsed: 'storyframe_orchestrator',
    modelUsed: 'deterministic-storyboard-v2',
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

/**
 * Agent 5 — Real Image Generation via:
 * 1. Cloudflare Workers AI FREE tier (`@cf/black-forest-labs/flux-1-schnell` + SDXL fallback)
 * 2. Leonardo AI (`LEONARDO_API_KEY`)
 * 3. Pexels Editorial Photography (`PEXELS_API_KEY`)
 * 4. Pixabay Editorial Photography (`PIXABAY_API_KEY`)
 * 5. Curated studio reference fallback
 */
export async function generateSceneImageAsset(params: {
  prompt: string;
  aspectRatio: string;
  fallbackIndex?: number;
  preferFastStock?: boolean;
}): Promise<{ imageUrl: string; providerUsed: string; modelUsed: string; latencyMs: number; isFallback?: boolean }> {
  const start = Date.now();
  const cfg = getServerEnvConfig();
  const validRatio = ['1:1', '3:4', '4:3', '9:16', '16:9'].includes(params.aspectRatio)
    ? params.aspectRatio
    : '16:9';
  const sceneIdx = Math.max(0, params.fallbackIndex ?? 0);

  // 1. FREE AI Image Generation via Cloudflare Workers AI (CLOUDFLARE_API_TOKEN + CLOUDFLARE_ACCOUNT_ID)
  if (cfg.cloudflare.workersAiConfigured && cfg.cloudflare.apiToken && cfg.cloudflare.accountId) {
    const accountId = cfg.cloudflare.accountId.trim();
    const apiToken = cfg.cloudflare.apiToken.trim();
    const primaryModel = cfg.cloudflare.imageModel || '@cf/black-forest-labs/flux-1-schnell';

    // 1a. Primary fast free model: FLUX.1-schnell (returns JSON { result: { image: base64 } })
    try {
      const cfRes = await fetch(
        `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/ai/run/${primaryModel}`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${apiToken}`,
            'Content-Type': 'application/json',
          },
          signal: AbortSignal.timeout(15000),
          body: JSON.stringify({
            prompt: `${params.prompt.slice(0, 850)}, aspect ratio ${validRatio}, high detail`,
            steps: 4,
          }),
        }
      );

      if (cfRes.ok) {
        const contentType = (cfRes.headers.get('content-type') || '').toLowerCase();
        if (contentType.includes('application/json')) {
          const cfData = await cfRes.json();
          const b64Image = cfData?.result?.image;
          if (typeof b64Image === 'string' && b64Image.length > 64) {
            return {
              imageUrl: `data:image/jpeg;base64,${b64Image}`,
              providerUsed: 'cloudflare_workers_ai',
              modelUsed: primaryModel,
              latencyMs: Date.now() - start,
            };
          }
        } else if (contentType.includes('image/')) {
          const arrBuf = await cfRes.arrayBuffer();
          if (arrBuf.byteLength > 256) {
            const mime = contentType.split(';')[0].trim() || 'image/png';
            return {
              imageUrl: `data:${mime};base64,${Buffer.from(arrBuf).toString('base64')}`,
              providerUsed: 'cloudflare_workers_ai',
              modelUsed: primaryModel,
              latencyMs: Date.now() - start,
            };
          }
        }
      }
    } catch {
      // Try SDXL Workers AI fallback next
    }

    // 1b. Secondary free Cloudflare Workers AI model: Stable Diffusion XL Base 1.0 (returns binary PNG)
    try {
      const sdxlModel = '@cf/stabilityai/stable-diffusion-xl-base-1.0';
      const sdxlRes = await fetch(
        `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/ai/run/${sdxlModel}`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${apiToken}`,
            'Content-Type': 'application/json',
          },
          signal: AbortSignal.timeout(15000),
          body: JSON.stringify({
            prompt: params.prompt.slice(0, 850),
            num_steps: 16,
          }),
        }
      );
      if (sdxlRes.ok) {
        const arrBuf = await sdxlRes.arrayBuffer();
        if (arrBuf.byteLength > 256) {
          return {
            imageUrl: `data:image/png;base64,${Buffer.from(arrBuf).toString('base64')}`,
            providerUsed: 'cloudflare_workers_ai',
            modelUsed: sdxlModel,
            latencyMs: Date.now() - start,
          };
        }
      }
    } catch {
      // Fall through to Leonardo AI / Pexels / Pixabay
    }
  }

  // 2. Live Leonardo AI REST API v1 when LEONARDO_API_KEY is configured
  if (!params.preferFastStock && cfg.leonardo.configured && cfg.leonardo.apiKey) {
    try {
      const dims =
        validRatio === '9:16'
          ? { width: 576, height: 1024 }
          : validRatio === '1:1'
          ? { width: 768, height: 768 }
          : { width: 1024, height: 576 };

      const createRes = await fetch('https://cloud.leonardo.ai/api/rest/v1/generations', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          Authorization: `Bearer ${cfg.leonardo.apiKey.trim()}`,
        },
        signal: AbortSignal.timeout(8000),
        body: JSON.stringify({
          prompt: params.prompt.slice(0, 900),
          width: dims.width,
          height: dims.height,
          num_images: 1,
          alchemy: false,
        }),
      });

      if (createRes.ok) {
        const createData = await createRes.json();
        const generationId = createData?.sdGenerationJob?.generationId;
        if (generationId) {
          // Bounded poll (max 5 attempts x 1.8s = 9s)
          for (let attempt = 0; attempt < 5; attempt++) {
            await new Promise((r) => setTimeout(r, 1800));
            const pollRes = await fetch(
              `https://cloud.leonardo.ai/api/rest/v1/generations/${encodeURIComponent(generationId)}`,
              {
                headers: {
                  Accept: 'application/json',
                  Authorization: `Bearer ${cfg.leonardo.apiKey.trim()}`,
                },
                signal: AbortSignal.timeout(4500),
              }
            );
            if (pollRes.ok) {
              const pollData = await pollRes.json();
              const generatedUrl =
                pollData?.generations_by_pk?.generated_images?.[0]?.url;
              if (generatedUrl) {
                return {
                  imageUrl: generatedUrl,
                  providerUsed: 'leonardo_ai',
                  modelUsed: 'leonardo-rest-v1',
                  latencyMs: Date.now() - start,
                };
              }
              if (pollData?.generations_by_pk?.status === 'FAILED') {
                break;
              }
            }
          }
        }
      }
    } catch {
      // Fall through to Pexels / Pixabay
    }
  }

  const cleanQuery = buildVisualSearchQuery(params.prompt);

  // 2. Live Pexels Editorial Photography (PEXELS_API_KEY) — unique photo per scene index
  if (cfg.pexels.configured && cfg.pexels.apiKey) {
    try {
      const orientation = validRatio === '9:16' ? 'portrait' : validRatio === '1:1' ? 'square' : 'landscape';
      const res = await fetch(
        `https://api.pexels.com/v1/search?query=${encodeURIComponent(cleanQuery)}&orientation=${orientation}&per_page=8`,
        {
          headers: { Authorization: cfg.pexels.apiKey },
          signal: AbortSignal.timeout(4500),
        }
      );
      if (res.ok) {
        const data = await res.json();
        const photos: Array<{ src?: { large2x?: string; large?: string } }> = Array.isArray(data.photos)
          ? data.photos
          : [];
        const picked = photos[sceneIdx % Math.max(1, photos.length)];
        const photoUrl = picked?.src?.large2x || picked?.src?.large;
        if (photoUrl) {
          return {
            imageUrl: photoUrl,
            providerUsed: 'pexels',
            modelUsed: 'pexels-v1-editorial',
            latencyMs: Date.now() - start,
          };
        }
      }
    } catch {
      // Fall through to Pixabay
    }
  }

  // 3. Live Pixabay Editorial Photography (PIXABAY_API_KEY) — unique photo per scene index
  if (cfg.pixabay.configured && cfg.pixabay.apiKey) {
    try {
      const orientation = validRatio === '9:16' ? 'vertical' : 'horizontal';
      const res = await fetch(
        `https://pixabay.com/api/?key=${encodeURIComponent(cfg.pixabay.apiKey)}&q=${encodeURIComponent(cleanQuery)}&image_type=photo&orientation=${orientation}&per_page=8`,
        { signal: AbortSignal.timeout(4500) }
      );
      if (res.ok) {
        const data = await res.json();
        const hits: Array<{ largeImageURL?: string; webformatURL?: string }> = Array.isArray(data.hits)
          ? data.hits
          : [];
        const picked = hits[sceneIdx % Math.max(1, hits.length)];
        const photoUrl = picked?.largeImageURL || picked?.webformatURL;
        if (photoUrl) {
          return {
            imageUrl: photoUrl,
            providerUsed: 'pixabay',
            modelUsed: 'pixabay-photo-v1',
            latencyMs: Date.now() - start,
          };
        }
      }
    } catch {
      // Fall through to studio reference vault
    }
  }

  return {
    imageUrl: getStudioReferenceImage(sceneIdx, validRatio),
    providerUsed: 'studio_vault_fallback',
    modelUsed: 'curated-reference-frame',
    latencyMs: Date.now() - start,
    isFallback: true,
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

/**
 * Agent 6 — Real Moving Video Clip Generation & Retrieval via:
 * 1. Everypixel Labs AI Video Generation (`POST /v1/video_generate` + `GET /v1/status`)
 * 2. Pexels Video API (`PEXELS_API_KEY`) — live HD MP4 B-Roll
 * 3. Pixabay Video API (`PIXABAY_API_KEY`) — live HD MP4 B-Roll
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
}): Promise<{
  videoUrl: string | null;
  providerUsed: string;
  modelUsed: string;
  latencyMs: number;
  note: string;
  everypixelTaskId?: string | null;
}> {
  const start = Date.now();
  const cfg = getServerEnvConfig();
  const validAspect = params.aspectRatio === '9:16' ? '9:16' : '16:9';
  const clampedSec = Math.max(4, Math.min(10, Math.round(params.durationSec || 5)));
  const sceneIdx = Math.max(0, params.sceneIndex ?? 0);
  const cleanQuery = buildVisualSearchQuery(params.prompt);
  let pendingEverypixelTaskId: string | null = null;

  // 1. Live AI Video Generation: Everypixel Labs API (`EVERYPIXEL_API_KEY`)
  if (params.enableEverypixelVideo !== false && cfg.everypixel.configured) {
    const authHeaders = buildEverypixelAuthHeaders(cfg);
    const videoModel = cfg.everypixel.videoModel || 'kling-3';
    const maxPolls = Math.max(1, Math.min(8, params.maxEverypixelPolls ?? 4));
    const publicRefImg =
      params.referenceImageUrl && params.referenceImageUrl.startsWith('https://')
        ? params.referenceImageUrl
        : undefined;

    for (const authHeader of authHeaders) {
      try {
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
            prompt: params.prompt.slice(0, 600),
            aspect_ratio: validAspect,
            resolution: '720p',
            duration: clampedSec,
            ...(publicRefImg ? { image_url: publicRefImg } : {}),
          }),
        });

        if (submitRes.status === 401 || submitRes.status === 403) {
          continue; // Try alternate auth header format
        }

        if (submitRes.ok) {
          const submitData = await submitRes.json();
          const immediateUrl =
            submitData.video_url ||
            submitData.result?.video_url ||
            submitData.output?.video_url ||
            null;
          if (immediateUrl) {
            return {
              videoUrl: String(immediateUrl),
              providerUsed: 'everypixel_video',
              modelUsed: videoModel,
              latencyMs: Date.now() - start,
              note: `Generated live AI video clip via Everypixel Labs (${videoModel}).`,
              everypixelTaskId: submitData.task_id ? String(submitData.task_id) : null,
            };
          }

          const taskId = submitData.task_id || submitData.id;
          if (taskId) {
            pendingEverypixelTaskId = String(taskId);
            // Bounded interactive poll so API stays responsive
            for (let attempt = 0; attempt < maxPolls; attempt++) {
              await new Promise((r) => setTimeout(r, 2500));
              const poll = await pollEverypixelVideoStatus(pendingEverypixelTaskId);
              if (poll.status === 'succeeded' && poll.videoUrl) {
                return {
                  videoUrl: poll.videoUrl,
                  providerUsed: 'everypixel_video',
                  modelUsed: videoModel,
                  latencyMs: Date.now() - start,
                  note: `Generated live AI video clip via Everypixel Labs (${videoModel}).`,
                  everypixelTaskId: pendingEverypixelTaskId,
                };
              }
              if (poll.status === 'failed') {
                pendingEverypixelTaskId = null;
                break;
              }
            }
          }
          break; // Auth succeeded; if still rendering, fall back to instant Pexels/Pixabay clip while returning taskId
        }
      } catch {
        // Fall through cleanly to Pexels / Pixabay Video API
      }
    }
  }

  // 2. Live HD MP4 Video Footage: Pexels Video API v1 (PEXELS_API_KEY)
  if (cfg.pexels.configured && cfg.pexels.apiKey) {
    try {
      const orientation = validAspect === '9:16' ? 'portrait' : 'landscape';
      const res = await fetch(
        `https://api.pexels.com/videos/search?query=${encodeURIComponent(cleanQuery)}&orientation=${orientation}&per_page=10`,
        {
          headers: { Authorization: cfg.pexels.apiKey },
          signal: AbortSignal.timeout(5000),
        }
      );
      if (res.ok) {
        const data = await res.json();
        const videos: Array<{
          video_files?: Array<{ file_type?: string; quality?: string; width?: number; link?: string }>;
        }> = Array.isArray(data.videos) ? data.videos : [];
        const pickedVideo = videos[sceneIdx % Math.max(1, videos.length)];
        const hdFile =
          (pickedVideo?.video_files || []).find(
            (f) => f.file_type === 'video/mp4' && f.quality === 'hd' && (f.width ?? 1280) <= 1920
          ) ||
          (pickedVideo?.video_files || []).find(
            (f) => f.file_type === 'video/mp4' && (f.quality === 'hd' || f.quality === 'sd')
          ) ||
          pickedVideo?.video_files?.[0];
        if (hdFile?.link) {
          return {
            videoUrl: hdFile.link,
            providerUsed: pendingEverypixelTaskId ? 'everypixel_queued + pexels_video' : 'pexels_video',
            modelUsed: 'pexels-hd-mp4',
            latencyMs: Date.now() - start,
            note: pendingEverypixelTaskId
              ? `Everypixel AI render queued (task ${pendingEverypixelTaskId}); attached Pexels HD MP4 preview immediately.`
              : `Matched live HD MP4 B-Roll clip for "${cleanQuery}" via Pexels Video API.`,
            everypixelTaskId: pendingEverypixelTaskId,
          };
        }
      }
    } catch {
      // Try Pixabay next
    }
  }

  // 3. Live HD MP4 Video Footage: Pixabay Video API (PIXABAY_API_KEY)
  if (cfg.pixabay.configured && cfg.pixabay.apiKey) {
    try {
      const res = await fetch(
        `https://pixabay.com/api/videos/?key=${encodeURIComponent(cfg.pixabay.apiKey)}&q=${encodeURIComponent(cleanQuery)}&per_page=10`,
        { signal: AbortSignal.timeout(5000) }
      );
      if (res.ok) {
        const data = await res.json();
        const hits: Array<{
          videos?: { medium?: { url?: string }; small?: { url?: string }; large?: { url?: string } };
        }> = Array.isArray(data.hits) ? data.hits : [];
        const pickedHit = hits[sceneIdx % Math.max(1, hits.length)];
        const mp4Url = pickedHit?.videos?.medium?.url || pickedHit?.videos?.small?.url || pickedHit?.videos?.large?.url;
        if (mp4Url) {
          return {
            videoUrl: mp4Url,
            providerUsed: pendingEverypixelTaskId ? 'everypixel_queued + pixabay_video' : 'pixabay_video',
            modelUsed: 'pixabay-hd-mp4',
            latencyMs: Date.now() - start,
            note: pendingEverypixelTaskId
              ? `Everypixel AI render queued (task ${pendingEverypixelTaskId}); attached Pixabay HD MP4 preview immediately.`
              : `Matched live HD MP4 B-Roll clip for "${cleanQuery}" via Pixabay Video API.`,
            everypixelTaskId: pendingEverypixelTaskId,
          };
        }
      }
    } catch {
      // Fall through to FFmpeg Ken Burns motion compiler
    }
  }

  return {
    videoUrl: null,
    providerUsed: pendingEverypixelTaskId ? 'everypixel_queued + ffmpeg_motion' : 'ffmpeg_motion_compiler',
    modelUsed: 'h264-zoompan-motion',
    latencyMs: Date.now() - start,
    note: pendingEverypixelTaskId
      ? `Everypixel AI video generation queued (task ${pendingEverypixelTaskId}); FFmpeg camera-vector motion active until ready.`
      : 'Scene renders with smooth server-side FFmpeg camera-vector motion during MP4 compilation.',
    everypixelTaskId: pendingEverypixelTaskId,
  };
}

/**
 * Generates a real playable 24kHz mono 16-bit WAV audio data URL if ElevenLabs is not configured or unreachable,
 * ensuring <audio> tags, timeline narration playback, and FFmpeg AAC multiplexing always have valid audio.
 */
function synthesizeHarmonicVoiceWavDataUrl(durationSec: number): string {
  const sampleRate = 24000;
  const clampedDur = Math.max(1, Math.min(8, durationSec));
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
    const sample = Math.max(-1, Math.min(1, wave * envelope * 0.35));
    buffer.writeInt16LE(Math.floor(sample * 32767), 44 + i * 2);
  }

  return `data:audio/wav;base64,${buffer.toString('base64')}`;
}

/**
 * Agent 7 — Voiceover and Narration Generation via ElevenLabs (`ELEVENLABS_API_KEY`, `eleven_multilingual_v2`),
 * with 24kHz harmonic WAV fallback if ElevenLabs is not configured or unreachable.
 */
export async function generateVoiceoverNarration(params: {
  text: string;
  voiceName?: string;
  elevenLabsVoiceId?: string;
  stylePrompt?: string;
  durationSec?: number;
}): Promise<{
  audioDataUrl: string;
  providerUsed: string;
  modelUsed: string;
  latencyMs: number;
  isSyntheticFallback?: boolean;
}> {
  const start = Date.now();
  const cfg = getServerEnvConfig();

  // Primary: ElevenLabs Multilingual v2 (ELEVENLABS_API_KEY)
  if (cfg.elevenlabs.configured && cfg.elevenlabs.apiKey) {
    try {
      const voiceId =
        params.elevenLabsVoiceId && /^[a-zA-Z0-9_-]{8,64}$/.test(params.elevenLabsVoiceId)
          ? params.elevenLabsVoiceId
          : (params.voiceName && ELEVENLABS_VOICE_MAP[params.voiceName]) ||
            '21m00Tcm4TlvDq8ikWAM'; // Rachel default
      const res = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${voiceId}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'xi-api-key': cfg.elevenlabs.apiKey,
        },
        signal: AbortSignal.timeout(12000),
        body: JSON.stringify({
          text: params.text,
          model_id: 'eleven_multilingual_v2',
        }),
      });
      if (res.ok) {
        const arrBuf = await res.arrayBuffer();
        const b64 = Buffer.from(arrBuf).toString('base64');
        return {
          audioDataUrl: `data:audio/mpeg;base64,${b64}`,
          providerUsed: 'elevenlabs',
          modelUsed: 'eleven_multilingual_v2',
          latencyMs: Date.now() - start,
        };
      }
    } catch {
      // Fallback cleanly to deterministic harmonic WAV
    }
  }

  return {
    audioDataUrl: synthesizeHarmonicVoiceWavDataUrl(params.durationSec ?? 4),
    providerUsed: 'storyframe_dsp_fallback',
    modelUsed: 'synthetic-harmonic-wav',
    latencyMs: Date.now() - start,
    isSyntheticFallback: true,
  };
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
      const res = await fetch(`${cfg.ollama.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${cfg.ollama.apiKey}`,
        },
        signal: AbortSignal.timeout(8000),
        body: JSON.stringify({
          model: 'llama3.3:70b',
          response_format: { type: 'json_object' },
          messages: [
            { role: 'system', content: VIRAL_PLANNER_SYSTEM_PROMPT },
            { role: 'user', content: userDirective },
          ],
        }),
      });
      if (res.ok) {
        const data = await res.json();
        const parsed = JSON.parse(data.choices?.[0]?.message?.content || '{}') as ViralPlan;
        if (parsed.intent_lock?.subject && Array.isArray(parsed.beats) && parsed.beats.length >= 3) {
          return {
            viralPlan: validateAndRepairViralPlan(parsed),
            providerUsed: 'ollama_cloud',
            modelUsed: 'llama3.3:70b',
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
      const res = await fetch(`${cfg.ollama.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${cfg.ollama.apiKey}`,
        },
        signal: AbortSignal.timeout(8000),
        body: JSON.stringify({
          model: 'llama3.3:70b',
          response_format: { type: 'json_object' },
          messages: [
            { role: 'system', content: VIRAL_METADATA_WRITER_SYSTEM_PROMPT },
            { role: 'user', content: userPayload },
          ],
        }),
      });
      if (res.ok) {
        const data = await res.json();
        const parsed = JSON.parse(data.choices?.[0]?.message?.content || '{}') as ViralMetadata;
        if (parsed.titles?.primary && Array.isArray(parsed.platforms)) {
          return {
            metadata: validateAndRepairViralMetadata(parsed, params.plan, params.recentPatterns),
            providerUsed: 'ollama_cloud',
            modelUsed: 'llama3.3:70b',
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
