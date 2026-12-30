import { getServerEnvConfig } from './env-config.ts';

export type ProviderCapability =
  | 'text'
  | 'image'
  | 'video'
  | 'voice'
  | 'transcription'
  | 'rendering'
  | 'storage'
  | 'notifications';

export type CircuitBreakerState = 'closed' | 'open' | 'half_open';

export interface ProviderModelSpec {
  id: string;
  label: string;
  isDefault?: boolean;
  maxPromptChars?: number;
  maxDurationSec?: number;
  resolutions?: string[];
}

export interface ProviderApiLimitSpec {
  rpmLimit: number;
  dailyLimit: number;
  maxConcurrency: number;
  timeoutMs: number;
  cooldownOn429Ms: number;
  circuitFailureThreshold: number;
  circuitCooldownMs: number;
}

export interface UnifiedProviderSpec {
  id: string;
  name: string;
  capability: ProviderCapability;
  priority: number;
  isFallbackProvider: boolean;
  envKeys: string[];
  models: ProviderModelSpec[];
  supportedAspectRatios: string[];
  maxDurationSec: number | null;
  maxInputChars: number | null;
  estimatedCostPerUnitUsd: number;
  qualityRank: number;
  latencyTier: 'fast' | 'medium' | 'slow';
  qualityLabel: string;
  tradeoffNote: string;
  limits: ProviderApiLimitSpec;
  isConfigured: (cfg: ReturnType<typeof getServerEnvConfig>) => boolean;
  resolveDefaultModel?: (cfg: ReturnType<typeof getServerEnvConfig>) => string;
}

export interface ProviderRuntimeMetrics {
  circuitState: CircuitBreakerState;
  consecutiveFailures: number;
  circuitOpenedAt: string | null;
  cooldownUntil: string | null;
  inFlight: number;
  requestsLastMinute: number;
  dailyRequests: number;
  dailyResetAt: string;
  totalSuccesses: number;
  totalFailures: number;
  totalFailoversFromHere: number;
  averageLatencyMs: number;
  lastError: string | null;
  lastStatusCode: number | null;
  lastUsedAt: string | null;
}

interface InternalRuntimeState {
  circuitState: CircuitBreakerState;
  consecutiveFailures: number;
  circuitOpenedAtMs: number | null;
  cooldownUntilMs: number | null;
  inFlight: number;
  requestTimestampsMs: number[];
  dailyRequests: number;
  dailyResetAtMs: number;
  totalSuccesses: number;
  totalFailures: number;
  totalFailoversFromHere: number;
  latencySamplesCount: number;
  averageLatencyMs: number;
  lastError: string | null;
  lastStatusCode: number | null;
  lastUsedAtMs: number | null;
}

export class ProviderInvocationError extends Error {
  public readonly statusCode?: number;
  public readonly retryable: boolean;
  public readonly retryAfterMs?: number;

  constructor(
    message: string,
    options: { statusCode?: number; retryable?: boolean; retryAfterMs?: number } = {}
  ) {
    super(message);
    this.name = 'ProviderInvocationError';
    this.statusCode = options.statusCode;
    this.retryable =
      options.retryable ??
      (options.statusCode === 429 ||
        (typeof options.statusCode === 'number' && options.statusCode >= 500) ||
        options.statusCode === 408);
    this.retryAfterMs = options.retryAfterMs;
  }
}

export class FailoverExhaustedError extends Error {
  public readonly capability: ProviderCapability;
  public readonly attempts: FailoverAttemptTrace[];

  constructor(capability: ProviderCapability, attempts: FailoverAttemptTrace[], message?: string) {
    super(
      message ||
        `All ${capability} provider candidates failed (${attempts
          .map((a) => `${a.providerId}:${a.error || a.outcome}`)
          .join(', ')})`
    );
    this.name = 'FailoverExhaustedError';
    this.capability = capability;
    this.attempts = attempts;
  }
}

export interface FailoverAttemptTrace {
  providerId: string;
  modelId: string;
  outcome: 'succeeded' | 'failed' | 'skipped';
  latencyMs: number;
  statusCode?: number;
  error?: string;
  isFallback: boolean;
}

export interface FailoverResolveOptions {
  capability: ProviderCapability;
  preferredProvider?: string;
  excludeProviders?: string[];
  aspectRatio?: string;
  durationSec?: number;
  inputChars?: number;
  qualityTier?: 'fast_preview' | 'standard' | 'high_quality';
  preferFast?: boolean;
  budgetRemainingUsd?: number;
  skipLiveApis?: boolean;
  allowFallback?: boolean;
}

export interface ResolvedFailoverCandidate {
  spec: UnifiedProviderSpec;
  modelId: string;
  configured: boolean;
  limits: ProviderApiLimitSpec;
}

export interface ExcludedFailoverCandidate {
  providerId: string;
  reason: string;
}

export interface ExecuteFailoverContext {
  provider: UnifiedProviderSpec;
  modelId: string;
  timeoutMs: number;
  isFallback: boolean;
  attemptIndex: number;
}

const DEFAULT_ASPECTS = ['16:9', '9:16', '1:1', '4:3', '3:4'];

export const UNIFIED_PROVIDER_SPECS: UnifiedProviderSpec[] = [
  // TEXT / ORCHESTRATION
  {
    id: 'ollama_cloud',
    name: 'Ollama Cloud Orchestrator',
    capability: 'text',
    priority: 10,
    isFallbackProvider: false,
    envKeys: ['OLLAMA_API_KEY', 'OLLAMA_BASE_URL'],
    models: [
      { id: 'gpt-oss:120b-cloud', label: 'GPT-OSS 120B Cloud', isDefault: true, maxPromptChars: 32000 },
      { id: 'llama3.3:70b', label: 'Llama 3.3 70B', maxPromptChars: 32000 },
    ],
    supportedAspectRatios: DEFAULT_ASPECTS,
    maxDurationSec: null,
    maxInputChars: 32000,
    estimatedCostPerUnitUsd: 0.001,
    qualityRank: 92,
    latencyTier: 'medium',
    qualityLabel: 'High reasoning quality',
    tradeoffNote: 'Low cost cloud LLM; depends on external availability.',
    limits: {
      rpmLimit: 40,
      dailyLimit: 2500,
      maxConcurrency: 4,
      timeoutMs: 25000,
      cooldownOn429Ms: 15000,
      circuitFailureThreshold: 3,
      circuitCooldownMs: 30000,
    },
    isConfigured: (cfg) => Boolean(cfg.ollama.configured && cfg.ollama.apiKey),
    resolveDefaultModel: (cfg) => cfg.ollama.defaultModel || 'gpt-oss:120b-cloud',
  },
  {
    id: 'storyframe_orchestrator',
    name: 'StoryFrame Deterministic Orchestrator',
    capability: 'text',
    priority: 100,
    isFallbackProvider: true,
    envKeys: [],
    models: [
      { id: 'deterministic-storyboard-v3', label: 'Deterministic Storyboard v3', isDefault: true },
    ],
    supportedAspectRatios: DEFAULT_ASPECTS,
    maxDurationSec: null,
    maxInputChars: 64000,
    estimatedCostPerUnitUsd: 0,
    qualityRank: 70,
    latencyTier: 'fast',
    qualityLabel: 'Deterministic fallback',
    tradeoffNote: 'Zero cost and always available; less flexible language than a hosted LLM.',
    limits: {
      rpmLimit: 1000,
      dailyLimit: 100000,
      maxConcurrency: 32,
      timeoutMs: 5000,
      cooldownOn429Ms: 1000,
      circuitFailureThreshold: 10,
      circuitCooldownMs: 5000,
    },
    isConfigured: () => true,
  },

  // IMAGE GENERATION & STOCK PHOTOGRAPHY
  {
    id: 'cloudflare_workers_ai',
    name: 'Cloudflare Workers AI',
    capability: 'image',
    priority: 10,
    isFallbackProvider: false,
    envKeys: ['CF_WORKER_AI_API_KEY', 'CLOUDFLARE_API_TOKEN', 'CLOUDFLARE_ACCOUNT_ID', 'CLOUDFLARE_AI_IMAGE_MODEL'],
    models: [
      { id: '@cf/black-forest-labs/flux-1-schnell', label: 'FLUX.1 Schnell', isDefault: true, maxPromptChars: 1000 },
    ],
    supportedAspectRatios: ['1:1', '9:16', '16:9', '3:4', '4:3'],
    maxDurationSec: null,
    maxInputChars: 1000,
    estimatedCostPerUnitUsd: 0.002,
    qualityRank: 84,
    latencyTier: 'fast',
    qualityLabel: 'Fast preview & custom AI keyframes',
    tradeoffNote: 'Very low cost and fast; less photorealistic than premium image models.',
    limits: {
      rpmLimit: 45,
      dailyLimit: 1000,
      maxConcurrency: 4,
      timeoutMs: 26000,
      cooldownOn429Ms: 15000,
      circuitFailureThreshold: 3,
      circuitCooldownMs: 30000,
    },
    isConfigured: (cfg) =>
      Boolean(cfg.cloudflare.workersAiConfigured && cfg.cloudflare.apiToken && cfg.cloudflare.accountId),
    resolveDefaultModel: (cfg) =>
      cfg.cloudflare.imageModel || '@cf/black-forest-labs/flux-1-schnell',
  },
  {
    id: 'leonardo_ai',
    name: 'Leonardo AI Visual Engine',
    capability: 'image',
    priority: 20,
    isFallbackProvider: false,
    envKeys: ['LEONARDO_API_KEY'],
    models: [
      { id: 'leonardo-rest-v1', label: 'Leonardo Phoenix 1.0', isDefault: true, maxPromptChars: 900 },
    ],
    supportedAspectRatios: ['1:1', '9:16', '16:9'],
    maxDurationSec: null,
    maxInputChars: 900,
    estimatedCostPerUnitUsd: 0.025,
    qualityRank: 95,
    latencyTier: 'slow',
    qualityLabel: 'Premium cinematic quality',
    tradeoffNote: 'Higher fidelity and character reference control at a higher per-image cost.',
    limits: {
      rpmLimit: 20,
      dailyLimit: 400,
      maxConcurrency: 2,
      timeoutMs: 35000,
      cooldownOn429Ms: 20000,
      circuitFailureThreshold: 3,
      circuitCooldownMs: 45000,
    },
    isConfigured: (cfg) => Boolean(cfg.leonardo.configured && cfg.leonardo.apiKey),
  },
  {
    id: 'studio_vault_fallback',
    name: 'StoryFrame Curated Studio Vault',
    capability: 'image',
    priority: 100,
    isFallbackProvider: true,
    envKeys: [],
    models: [{ id: 'curated-reference-frame', label: 'Curated Studio Reference Frame', isDefault: true }],
    supportedAspectRatios: DEFAULT_ASPECTS,
    maxDurationSec: null,
    maxInputChars: null,
    estimatedCostPerUnitUsd: 0,
    qualityRank: 60,
    latencyTier: 'fast',
    qualityLabel: 'Curated fallback library',
    tradeoffNote: 'Zero cost and reliable; limited variation.',
    limits: {
      rpmLimit: 1000,
      dailyLimit: 100000,
      maxConcurrency: 64,
      timeoutMs: 2000,
      cooldownOn429Ms: 1000,
      circuitFailureThreshold: 10,
      circuitCooldownMs: 5000,
    },
    isConfigured: () => true,
  },

  // VIDEO CLIP GENERATION & MOTION
  {
    id: 'videogen',
    name: 'VideoGen AI Clip & Workflow',
    capability: 'video',
    priority: 10,
    isFallbackProvider: false,
    envKeys: ['VIDEOGEN_API_KEY', 'VIDEO_API_KEY', 'VIDEOGEN_BASE_URL'],
    models: [
      { id: 'videogen-generate-video-clip', label: 'VideoGen High Clip', isDefault: true, maxDurationSec: 10 },
      { id: 'videogen-script-to-video', label: 'VideoGen Script-to-Video Workflow', maxDurationSec: 180 },
    ],
    supportedAspectRatios: ['9:16', '16:9', '1:1'],
    maxDurationSec: 10,
    maxInputChars: 740,
    estimatedCostPerUnitUsd: 0.14,
    qualityRank: 94,
    latencyTier: 'slow',
    qualityLabel: 'AI motion video',
    tradeoffNote: 'Generated motion clips at premium cost.',
    limits: {
      rpmLimit: 15,
      dailyLimit: 250,
      maxConcurrency: 2,
      timeoutMs: 45000,
      cooldownOn429Ms: 25000,
      circuitFailureThreshold: 2,
      circuitCooldownMs: 60000,
    },
    isConfigured: (cfg) => Boolean(cfg.videogen.configured && cfg.videogen.apiKey),
  },
  {
    id: 'everypixel_video',
    name: 'Everypixel Labs AI Video',
    capability: 'video',
    priority: 20,
    isFallbackProvider: false,
    envKeys: ['EVERYPIXEL_API_KEY', 'EVERPIXEL_CLIENT_ID', 'EVERPIXEL_SECRET_ID', 'EVERYPIXEL_VIDEO_MODEL'],
    models: [
      { id: 'kling-3', label: 'Kling 3', isDefault: true, maxDurationSec: 10 },
      { id: 'kling-2', label: 'Kling 2', maxDurationSec: 10 },
    ],
    supportedAspectRatios: ['9:16', '16:9'],
    maxDurationSec: 10,
    maxInputChars: 680,
    estimatedCostPerUnitUsd: 0.09,
    qualityRank: 90,
    latencyTier: 'slow',
    qualityLabel: 'AI motion video',
    tradeoffNote: 'Mid-cost AI motion clips with text-to-video and image-to-video.',
    limits: {
      rpmLimit: 18,
      dailyLimit: 300,
      maxConcurrency: 2,
      timeoutMs: 45000,
      cooldownOn429Ms: 25000,
      circuitFailureThreshold: 2,
      circuitCooldownMs: 60000,
    },
    isConfigured: (cfg) => Boolean(cfg.everypixel.configured),
    resolveDefaultModel: (cfg) => cfg.everypixel.videoModel || 'kling-3',
  },
  {
    id: 'leonardo_motion',
    name: 'Leonardo AI Motion Video (SVD)',
    capability: 'video',
    priority: 25,
    isFallbackProvider: false,
    envKeys: ['LEONARDO_API_KEY'],
    models: [
      { id: 'leonardo-motion-svd', label: 'Leonardo Motion SVD', isDefault: true, maxDurationSec: 6 },
    ],
    supportedAspectRatios: ['9:16', '16:9', '1:1'],
    maxDurationSec: 6,
    maxInputChars: 600,
    estimatedCostPerUnitUsd: 0.06,
    qualityRank: 88,
    latencyTier: 'slow',
    qualityLabel: 'AI image-to-video motion',
    tradeoffNote: 'Animates high-fidelity Leonardo keyframes into MP4 motion clips.',
    limits: {
      rpmLimit: 18,
      dailyLimit: 300,
      maxConcurrency: 2,
      timeoutMs: 45000,
      cooldownOn429Ms: 20000,
      circuitFailureThreshold: 2,
      circuitCooldownMs: 45000,
    },
    isConfigured: (cfg) => Boolean(cfg.leonardo.configured && cfg.leonardo.apiKey),
  },
  {
    id: 'pexels_video',
    name: 'Pexels HD B-Roll Video',
    capability: 'video',
    priority: 30,
    isFallbackProvider: false,
    envKeys: ['PEXELS_API_KEY'],
    models: [{ id: 'pexels-hd-mp4', label: 'Pexels HD MP4 Stream', isDefault: true }],
    supportedAspectRatios: ['9:16', '16:9', '1:1'],
    maxDurationSec: 60,
    maxInputChars: 240,
    estimatedCostPerUnitUsd: 0,
    qualityRank: 76,
    latencyTier: 'fast',
    qualityLabel: 'Licensed stock video',
    tradeoffNote: 'Zero cost real footage; less script-specific.',
    limits: {
      rpmLimit: 120,
      dailyLimit: 5000,
      maxConcurrency: 6,
      timeoutMs: 14000,
      cooldownOn429Ms: 15000,
      circuitFailureThreshold: 3,
      circuitCooldownMs: 30000,
    },
    isConfigured: (cfg) => Boolean(cfg.pexels.configured && cfg.pexels.apiKey),
  },
  {
    id: 'ffmpeg_motion_compiler',
    name: 'FFmpeg Ken Burns Motion Compiler',
    capability: 'video',
    priority: 100,
    isFallbackProvider: true,
    envKeys: [],
    models: [{ id: 'h264-zoompan-motion', label: 'H.264 Zoompan Motion', isDefault: true }],
    supportedAspectRatios: DEFAULT_ASPECTS,
    maxDurationSec: 30,
    maxInputChars: null,
    estimatedCostPerUnitUsd: 0,
    qualityRank: 68,
    latencyTier: 'fast',
    qualityLabel: 'Camera motion over still frame',
    tradeoffNote: 'Zero cost reliable motion; no generated movement inside the frame.',
    limits: {
      rpmLimit: 600,
      dailyLimit: 50000,
      maxConcurrency: 16,
      timeoutMs: 15000,
      cooldownOn429Ms: 1000,
      circuitFailureThreshold: 10,
      circuitCooldownMs: 5000,
    },
    isConfigured: () => true,
  },

  // VOICEOVER GENERATION
  {
    id: 'elevenlabs',
    name: 'ElevenLabs Neural Voice Studio',
    capability: 'voice',
    priority: 10,
    isFallbackProvider: false,
    envKeys: ['ELEVENLABS_API_KEY'],
    models: [
      { id: 'eleven_multilingual_v2', label: 'Eleven Multilingual v2', isDefault: true, maxPromptChars: 5000 },
      { id: 'eleven_flash_v2_5', label: 'Eleven Flash v2.5', maxPromptChars: 5000 },
    ],
    supportedAspectRatios: DEFAULT_ASPECTS,
    maxDurationSec: 120,
    maxInputChars: 5000,
    estimatedCostPerUnitUsd: 0.012,
    qualityRank: 96,
    latencyTier: 'fast',
    qualityLabel: 'Neural voiceover',
    tradeoffNote: 'Natural multilingual voice at a per-scene cost.',
    limits: {
      rpmLimit: 40,
      dailyLimit: 2000,
      maxConcurrency: 4,
      timeoutMs: 20000,
      cooldownOn429Ms: 15000,
      circuitFailureThreshold: 3,
      circuitCooldownMs: 30000,
    },
    isConfigured: (cfg) => Boolean(cfg.elevenlabs.configured && cfg.elevenlabs.apiKey),
  },
  {
    id: 'deepgram_tts',
    name: 'Deepgram Aura-2 Text-to-Speech',
    capability: 'voice',
    priority: 20,
    isFallbackProvider: false,
    envKeys: ['DEEPGRAM_API_KEY'],
    models: [
      { id: 'aura-2-thalia-en', label: 'Aura-2 Thalia (English)', isDefault: true, maxPromptChars: 10000 },
      { id: 'aura-2-orion-en', label: 'Aura-2 Orion (English)', maxPromptChars: 10000 },
    ],
    supportedAspectRatios: DEFAULT_ASPECTS,
    maxDurationSec: 300,
    maxInputChars: 10000,
    estimatedCostPerUnitUsd: 0.008,
    qualityRank: 92,
    latencyTier: 'fast',
    qualityLabel: 'Neural text-to-speech',
    tradeoffNote: 'Deepgram Aura-2 spoken narration as automatic failover when ElevenLabs is unavailable.',
    limits: {
      rpmLimit: 60,
      dailyLimit: 4000,
      maxConcurrency: 4,
      timeoutMs: 25000,
      cooldownOn429Ms: 12000,
      circuitFailureThreshold: 3,
      circuitCooldownMs: 30000,
    },
    isConfigured: (cfg) => Boolean(cfg.deepgram.configured && cfg.deepgram.apiKey),
  },
  {
    id: 'storyframe_dsp_fallback',
    name: 'StoryFrame 24kHz DSP Voice Synthesizer',
    capability: 'voice',
    priority: 100,
    isFallbackProvider: true,
    envKeys: [],
    models: [{ id: 'synthetic-harmonic-wav', label: 'Harmonic WAV 24kHz', isDefault: true }],
    supportedAspectRatios: DEFAULT_ASPECTS,
    maxDurationSec: 60,
    maxInputChars: 8000,
    estimatedCostPerUnitUsd: 0,
    qualityRank: 55,
    latencyTier: 'fast',
    qualityLabel: 'Local synthetic fallback',
    tradeoffNote: 'Zero cost fallback; clearly synthetic voice.',
    limits: {
      rpmLimit: 1000,
      dailyLimit: 100000,
      maxConcurrency: 32,
      timeoutMs: 3000,
      cooldownOn429Ms: 1000,
      circuitFailureThreshold: 10,
      circuitCooldownMs: 5000,
    },
    isConfigured: () => true,
  },

  // TRANSCRIPTION / WORD ALIGNMENT
  {
    id: 'deepgram',
    name: 'Deepgram Nova-2 Alignment',
    capability: 'transcription',
    priority: 10,
    isFallbackProvider: false,
    envKeys: ['DEEPGRAM_API_KEY'],
    models: [{ id: 'nova-2-general', label: 'Nova-2 General', isDefault: true }],
    supportedAspectRatios: DEFAULT_ASPECTS,
    maxDurationSec: 600,
    maxInputChars: null,
    estimatedCostPerUnitUsd: 0.004,
    qualityRank: 95,
    latencyTier: 'fast',
    qualityLabel: 'Millisecond word alignment',
    tradeoffNote: 'Word-accurate caption timestamps via Deepgram Nova-2.',
    limits: {
      rpmLimit: 60,
      dailyLimit: 4000,
      maxConcurrency: 6,
      timeoutMs: 18000,
      cooldownOn429Ms: 12000,
      circuitFailureThreshold: 3,
      circuitCooldownMs: 30000,
    },
    isConfigured: (cfg) => Boolean(cfg.deepgram.configured && cfg.deepgram.apiKey),
  },
  {
    id: 'deterministic_aligner',
    name: 'StoryFrame Deterministic SRT Aligner',
    capability: 'transcription',
    priority: 100,
    isFallbackProvider: true,
    envKeys: [],
    models: [{ id: 'storyframe-srt-aligner-v1', label: 'Word-Pacing SRT Aligner', isDefault: true }],
    supportedAspectRatios: DEFAULT_ASPECTS,
    maxDurationSec: 1800,
    maxInputChars: null,
    estimatedCostPerUnitUsd: 0,
    qualityRank: 72,
    latencyTier: 'fast',
    qualityLabel: 'Deterministic word timing',
    tradeoffNote: 'Zero cost proportional phrase alignment; no audio acoustic inspection.',
    limits: {
      rpmLimit: 1000,
      dailyLimit: 100000,
      maxConcurrency: 32,
      timeoutMs: 2000,
      cooldownOn429Ms: 1000,
      circuitFailureThreshold: 10,
      circuitCooldownMs: 5000,
    },
    isConfigured: () => true,
  },

  // RENDERING
  {
    id: 'json2video',
    name: 'JSON2Video Cloud Render Farm',
    capability: 'rendering',
    priority: 10,
    isFallbackProvider: false,
    envKeys: ['JSON2VIDEO_API_KEY'],
    models: [{ id: 'json2video-v2', label: 'JSON2Video v2 Movies', isDefault: true }],
    supportedAspectRatios: ['9:16', '16:9', '1:1'],
    maxDurationSec: 600,
    maxInputChars: null,
    estimatedCostPerUnitUsd: 0.05,
    qualityRank: 88,
    latencyTier: 'slow',
    qualityLabel: 'Cloud render farm',
    tradeoffNote: 'Managed cloud render; depends on external service.',
    limits: {
      rpmLimit: 15,
      dailyLimit: 200,
      maxConcurrency: 2,
      timeoutMs: 60000,
      cooldownOn429Ms: 20000,
      circuitFailureThreshold: 3,
      circuitCooldownMs: 45000,
    },
    isConfigured: (cfg) => Boolean(cfg.json2video.configured && cfg.json2video.apiKey),
  },
  {
    id: 'ffmpeg_h264_master_compiler',
    name: 'StoryFrame FFmpeg H.264/AAC Compiler',
    capability: 'rendering',
    priority: 100,
    isFallbackProvider: true,
    envKeys: [],
    models: [{ id: 'ffmpeg-h264-aac-v2', label: 'FFmpeg libx264/AAC Master', isDefault: true }],
    supportedAspectRatios: DEFAULT_ASPECTS,
    maxDurationSec: 900,
    maxInputChars: null,
    estimatedCostPerUnitUsd: 0,
    qualityRank: 90,
    latencyTier: 'medium',
    qualityLabel: 'Local H.264 master',
    tradeoffNote: 'Zero cost local render; uses server CPU during render.',
    limits: {
      rpmLimit: 60,
      dailyLimit: 2000,
      maxConcurrency: 2,
      timeoutMs: 120000,
      cooldownOn429Ms: 5000,
      circuitFailureThreshold: 5,
      circuitCooldownMs: 15000,
    },
    isConfigured: () => true,
  },

  // OBJECT STORAGE
  {
    id: 'cloudflare_r2',
    name: 'Cloudflare R2 Object Storage',
    capability: 'storage',
    priority: 10,
    isFallbackProvider: false,
    envKeys: [
      'CLOUDFLARE_R2_ACCESS_KEY_ID',
      'CLOUDFLARE_R2_SECRET_ACCESS_KEY',
      'CLOUDFLARE_R2_BUCKET_NAME',
      'CLOUDFLARE_R2_ENDPOINT',
      'CLOUDFLARE_R2_PUBLIC_URL',
    ],
    models: [{ id: 'r2-s3-presigner', label: 'S3 Presigned Edge Bucket', isDefault: true }],
    supportedAspectRatios: DEFAULT_ASPECTS,
    maxDurationSec: null,
    maxInputChars: null,
    estimatedCostPerUnitUsd: 0.0001,
    qualityRank: 98,
    latencyTier: 'fast',
    qualityLabel: 'Edge S3 object storage',
    tradeoffNote: 'Zero egress global edge storage with S3 presigned GET/PUT URLs.',
    limits: {
      rpmLimit: 300,
      dailyLimit: 50000,
      maxConcurrency: 16,
      timeoutMs: 15000,
      cooldownOn429Ms: 5000,
      circuitFailureThreshold: 4,
      circuitCooldownMs: 20000,
    },
    isConfigured: (cfg) => Boolean(cfg.cloudflare.r2Configured),
  },
  {
    id: 'local_signed_vault',
    name: 'StoryFrame Confined Local Media Vault',
    capability: 'storage',
    priority: 100,
    isFallbackProvider: true,
    envKeys: [],
    models: [{ id: 'hmac-sha256-vault', label: 'HMAC Signed Local Vault', isDefault: true }],
    supportedAspectRatios: DEFAULT_ASPECTS,
    maxDurationSec: null,
    maxInputChars: null,
    estimatedCostPerUnitUsd: 0,
    qualityRank: 75,
    latencyTier: 'fast',
    qualityLabel: 'Local HMAC signed storage',
    tradeoffNote: 'Ephemeral disk vault with automatic 6h TTL pruning fallback.',
    limits: {
      rpmLimit: 1000,
      dailyLimit: 100000,
      maxConcurrency: 32,
      timeoutMs: 5000,
      cooldownOn429Ms: 1000,
      circuitFailureThreshold: 10,
      circuitCooldownMs: 5000,
    },
    isConfigured: () => true,
  },

  // NOTIFICATIONS
  {
    id: 'resend_notifications',
    name: 'Resend Transactional Email',
    capability: 'notifications',
    priority: 10,
    isFallbackProvider: false,
    envKeys: ['RESEND_API_KEY'],
    models: [{ id: 'resend-v1-email', label: 'Resend Transactional', isDefault: true }],
    supportedAspectRatios: DEFAULT_ASPECTS,
    maxDurationSec: null,
    maxInputChars: 140,
    estimatedCostPerUnitUsd: 0.0005,
    qualityRank: 92,
    latencyTier: 'fast',
    qualityLabel: 'Transactional email delivery',
    tradeoffNote: 'Requires verified sending domain; non-fatal in-app alert fallback if blocked.',
    limits: {
      rpmLimit: 30,
      dailyLimit: 1000,
      maxConcurrency: 4,
      timeoutMs: 8000,
      cooldownOn429Ms: 15000,
      circuitFailureThreshold: 3,
      circuitCooldownMs: 30000,
    },
    isConfigured: (cfg) => Boolean(cfg.resend.configured && cfg.resend.apiKey),
  },
];

// Alias profiles mapped back to canonical specs for transparency reporting
const PROVIDER_ALIAS_MAP: Record<string, string> = {
  ffmpeg_motion: 'ffmpeg_motion_compiler',
  studio_vault: 'studio_vault_fallback',
  local_signed: 'local_signed_vault',
};

function nextDailyResetTimestamp(nowMs: number): number {
  return nowMs + 24 * 60 * 60 * 1000;
}

export class UnifiedProviderRegistry {
  private readonly specsById = new Map<string, UnifiedProviderSpec>();
  private readonly runtimeById = new Map<string, InternalRuntimeState>();
  private readonly nowFn: () => number;
  private readonly envConfigFn: () => ReturnType<typeof getServerEnvConfig>;

  constructor(
    specs: UnifiedProviderSpec[] = UNIFIED_PROVIDER_SPECS,
    options: {
      nowFn?: () => number;
      envConfigFn?: () => ReturnType<typeof getServerEnvConfig>;
    } = {}
  ) {
    this.nowFn = options.nowFn ?? (() => Date.now());
    this.envConfigFn = options.envConfigFn ?? getServerEnvConfig;
    for (const spec of specs) {
      this.specsById.set(spec.id, spec);
      this.runtimeById.set(spec.id, this.createInitialRuntimeState(this.nowFn()));
    }
  }

  private createInitialRuntimeState(nowMs: number): InternalRuntimeState {
    return {
      circuitState: 'closed',
      consecutiveFailures: 0,
      circuitOpenedAtMs: null,
      cooldownUntilMs: null,
      inFlight: 0,
      requestTimestampsMs: [],
      dailyRequests: 0,
      dailyResetAtMs: nextDailyResetTimestamp(nowMs),
      totalSuccesses: 0,
      totalFailures: 0,
      totalFailoversFromHere: 0,
      latencySamplesCount: 0,
      averageLatencyMs: 0,
      lastError: null,
      lastStatusCode: null,
      lastUsedAtMs: null,
    };
  }

  private getOrCreateState(providerId: string): InternalRuntimeState {
    const existing = this.runtimeById.get(providerId);
    if (existing) return existing;
    const fresh = this.createInitialRuntimeState(this.nowFn());
    this.runtimeById.set(providerId, fresh);
    return fresh;
  }

  private refreshWindowAndCircuit(spec: UnifiedProviderSpec, state: InternalRuntimeState, nowMs: number): void {
    // Prune RPM timestamps older than 60s
    const minuteCutoff = nowMs - 60_000;
    if (state.requestTimestampsMs.length > 0 && state.requestTimestampsMs[0] < minuteCutoff) {
      state.requestTimestampsMs = state.requestTimestampsMs.filter((t) => t >= minuteCutoff);
    }

    // Reset daily counter if window elapsed
    if (nowMs >= state.dailyResetAtMs) {
      state.dailyRequests = 0;
      state.dailyResetAtMs = nextDailyResetTimestamp(nowMs);
    }

    // Transition open circuit to half_open after circuitCooldownMs
    if (
      state.circuitState === 'open' &&
      state.circuitOpenedAtMs !== null &&
      nowMs - state.circuitOpenedAtMs >= spec.limits.circuitCooldownMs
    ) {
      state.circuitState = 'half_open';
    }

    // Clear expired 429 cooldown
    if (state.cooldownUntilMs !== null && nowMs >= state.cooldownUntilMs) {
      state.cooldownUntilMs = null;
    }
  }

  public getSpec(providerId: string): UnifiedProviderSpec | undefined {
    const canonical = PROVIDER_ALIAS_MAP[providerId] || providerId;
    return this.specsById.get(canonical);
  }

  public listSpecs(capability?: ProviderCapability): UnifiedProviderSpec[] {
    const all = Array.from(this.specsById.values());
    return capability ? all.filter((s) => s.capability === capability) : all;
  }

  public getProviderProfile(token: string): {
    id: string;
    category: string;
    quality: string;
    estimatedCostPerUnitUsd: number;
    tradeoff: string;
  } | null {
    const spec = this.getSpec(token);
    if (!spec) return null;
    return {
      id: spec.id,
      category: spec.capability,
      quality: spec.qualityLabel,
      estimatedCostPerUnitUsd: spec.estimatedCostPerUnitUsd,
      tradeoff: spec.tradeoffNote,
    };
  }

  public checkAvailability(
    providerId: string,
    constraints: {
      aspectRatio?: string;
      durationSec?: number;
      inputChars?: number;
      budgetRemainingUsd?: number;
      skipLiveApis?: boolean;
      allowFallback?: boolean;
    } = {}
  ): { available: boolean; reason?: string } {
    const spec = this.getSpec(providerId);
    if (!spec) {
      return { available: false, reason: `Unknown provider "${providerId}"` };
    }

    const cfg = this.envConfigFn();
    if (constraints.skipLiveApis && !spec.isFallbackProvider) {
      return { available: false, reason: 'Live API calls disabled (skipLiveApis=true).' };
    }
    if (constraints.allowFallback === false && spec.isFallbackProvider) {
      return { available: false, reason: 'Fallback providers excluded.' };
    }
    if (!spec.isConfigured(cfg)) {
      return {
        available: false,
        reason: `Missing required environment credentials (${spec.envKeys.join(', ') || 'config'}).`,
      };
    }

    if (
      constraints.aspectRatio &&
      spec.supportedAspectRatios.length > 0 &&
      !spec.supportedAspectRatios.includes(constraints.aspectRatio)
    ) {
      return {
        available: false,
        reason: `Aspect ratio ${constraints.aspectRatio} unsupported (supports ${spec.supportedAspectRatios.join(', ')}).`,
      };
    }

    if (
      typeof constraints.durationSec === 'number' &&
      spec.maxDurationSec !== null &&
      constraints.durationSec > spec.maxDurationSec
    ) {
      return {
        available: false,
        reason: `Duration ${constraints.durationSec}s exceeds provider max ${spec.maxDurationSec}s.`,
      };
    }

    if (
      typeof constraints.inputChars === 'number' &&
      spec.maxInputChars !== null &&
      constraints.inputChars > spec.maxInputChars
    ) {
      return {
        available: false,
        reason: `Input length ${constraints.inputChars} exceeds limit ${spec.maxInputChars}.`,
      };
    }

    if (
      typeof constraints.budgetRemainingUsd === 'number' &&
      !spec.isFallbackProvider &&
      spec.estimatedCostPerUnitUsd > 0 &&
      spec.estimatedCostPerUnitUsd > constraints.budgetRemainingUsd
    ) {
      return {
        available: false,
        reason: `Unit cost $${spec.estimatedCostPerUnitUsd.toFixed(4)} exceeds remaining budget $${constraints.budgetRemainingUsd.toFixed(4)}.`,
      };
    }

    const nowMs = this.nowFn();
    const state = this.getOrCreateState(spec.id);
    this.refreshWindowAndCircuit(spec, state, nowMs);

    if (state.circuitState === 'open') {
      const retryInSec = Math.max(
        1,
        Math.ceil(((state.circuitOpenedAtMs ?? nowMs) + spec.limits.circuitCooldownMs - nowMs) / 1000)
      );
      return {
        available: false,
        reason: `Circuit breaker OPEN (${state.consecutiveFailures} failures, retry in ${retryInSec}s).`,
      };
    }

    if (state.cooldownUntilMs !== null && nowMs < state.cooldownUntilMs) {
      const waitSec = Math.max(1, Math.ceil((state.cooldownUntilMs - nowMs) / 1000));
      return {
        available: false,
        reason: `Rate-limit cooldown active (retry in ${waitSec}s).`,
      };
    }

    if (state.requestTimestampsMs.length >= spec.limits.rpmLimit) {
      return {
        available: false,
        reason: `RPM limit reached (${state.requestTimestampsMs.length}/${spec.limits.rpmLimit} per minute).`,
      };
    }

    if (state.dailyRequests >= spec.limits.dailyLimit) {
      return {
        available: false,
        reason: `Daily quota limit reached (${state.dailyRequests}/${spec.limits.dailyLimit}).`,
      };
    }

    if (state.inFlight >= spec.limits.maxConcurrency) {
      return {
        available: false,
        reason: `Concurrency limit reached (${state.inFlight}/${spec.limits.maxConcurrency} active).`,
      };
    }

    return { available: true };
  }

  public resolveFailoverChain(options: FailoverResolveOptions): {
    ordered: ResolvedFailoverCandidate[];
    excluded: ExcludedFailoverCandidate[];
  } {
    const cfg = this.envConfigFn();
    const excludedSet = new Set((options.excludeProviders || []).map((id) => PROVIDER_ALIAS_MAP[id] || id));
    const preferredCanonical = options.preferredProvider
      ? PROVIDER_ALIAS_MAP[options.preferredProvider] || options.preferredProvider
      : undefined;

    const specs = this.listSpecs(options.capability);
    const eligible: UnifiedProviderSpec[] = [];
    const excluded: ExcludedFailoverCandidate[] = [];

    for (const spec of specs) {
      if (excludedSet.has(spec.id)) {
        excluded.push({ providerId: spec.id, reason: 'Explicitly excluded by caller.' });
        continue;
      }
      const check = this.checkAvailability(spec.id, {
        aspectRatio: options.aspectRatio,
        durationSec: options.durationSec,
        inputChars: options.inputChars,
        budgetRemainingUsd: options.budgetRemainingUsd,
        skipLiveApis: options.skipLiveApis,
        allowFallback: options.allowFallback,
      });
      if (!check.available) {
        excluded.push({ providerId: spec.id, reason: check.reason || 'Unavailable' });
        continue;
      }
      eligible.push(spec);
    }

    eligible.sort((a, b) => {
      if (preferredCanonical) {
        if (a.id === preferredCanonical && b.id !== preferredCanonical) return -1;
        if (b.id === preferredCanonical && a.id !== preferredCanonical) return 1;
      }

      // Keep deterministic fallbacks strictly after live providers
      if (a.isFallbackProvider !== b.isFallbackProvider) {
        return a.isFallbackProvider ? 1 : -1;
      }

      if (options.preferFast) {
        const tierRank = { fast: 0, medium: 1, slow: 2 } as const;
        if (tierRank[a.latencyTier] !== tierRank[b.latencyTier]) {
          return tierRank[a.latencyTier] - tierRank[b.latencyTier];
        }
      }

      if (options.qualityTier === 'high_quality') {
        if (a.qualityRank !== b.qualityRank) return b.qualityRank - a.qualityRank;
      } else if (options.qualityTier === 'fast_preview') {
        if (a.estimatedCostPerUnitUsd !== b.estimatedCostPerUnitUsd) {
          return a.estimatedCostPerUnitUsd - b.estimatedCostPerUnitUsd;
        }
      }

      return a.priority - b.priority;
    });

    const ordered: ResolvedFailoverCandidate[] = eligible.map((spec) => {
      const defaultModel =
        spec.resolveDefaultModel?.(cfg) ||
        spec.models.find((m) => m.isDefault)?.id ||
        spec.models[0]?.id ||
        spec.id;
      return {
        spec,
        modelId: defaultModel,
        configured: spec.isConfigured(cfg),
        limits: spec.limits,
      };
    });

    return { ordered, excluded };
  }

  public tryAcquireSlot(providerId: string): { acquired: boolean; reason?: string } {
    const spec = this.getSpec(providerId);
    if (!spec) return { acquired: false, reason: 'Unknown provider' };
    const avail = this.checkAvailability(spec.id);
    if (!avail.available) return { acquired: false, reason: avail.reason };

    const nowMs = this.nowFn();
    const state = this.getOrCreateState(spec.id);
    state.inFlight += 1;
    state.requestTimestampsMs.push(nowMs);
    state.dailyRequests += 1;
    state.lastUsedAtMs = nowMs;
    return { acquired: true };
  }

  public recordSuccess(providerId: string, latencyMs: number): void {
    const spec = this.getSpec(providerId);
    if (!spec) return;
    const state = this.getOrCreateState(spec.id);
    state.inFlight = Math.max(0, state.inFlight - 1);
    state.consecutiveFailures = 0;
    state.circuitState = 'closed';
    state.circuitOpenedAtMs = null;
    state.cooldownUntilMs = null;
    state.totalSuccesses += 1;
    state.lastError = null;
    state.lastStatusCode = 200;

    const cleanLatency = Math.max(0, Math.round(latencyMs));
    const n = state.latencySamplesCount;
    state.averageLatencyMs = Math.round((state.averageLatencyMs * n + cleanLatency) / (n + 1));
    state.latencySamplesCount = n + 1;
  }

  public recordFailure(
    providerId: string,
    details: {
      latencyMs?: number;
      statusCode?: number;
      error?: string;
      retryAfterMs?: number;
      triggeredFailover?: boolean;
    } = {}
  ): void {
    const spec = this.getSpec(providerId);
    if (!spec) return;
    const nowMs = this.nowFn();
    const state = this.getOrCreateState(spec.id);
    state.inFlight = Math.max(0, state.inFlight - 1);
    state.consecutiveFailures += 1;
    state.totalFailures += 1;
    if (details.triggeredFailover) {
      state.totalFailoversFromHere += 1;
    }
    state.lastError = (details.error || 'Provider request failed')
      .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [REDACTED]')
      .replace(/Token\s+[A-Za-z0-9._-]+/gi, 'Token [REDACTED]')
      .slice(0, 220);
    state.lastStatusCode = details.statusCode ?? null;

    if (details.statusCode === 429 || (typeof details.retryAfterMs === 'number' && details.retryAfterMs > 0)) {
      const waitMs = Math.max(1000, details.retryAfterMs ?? spec.limits.cooldownOn429Ms);
      state.cooldownUntilMs = Math.max(state.cooldownUntilMs ?? 0, nowMs + waitMs);
    }

    if (state.consecutiveFailures >= spec.limits.circuitFailureThreshold) {
      state.circuitState = 'open';
      state.circuitOpenedAtMs = nowMs;
    }
  }

  public async executeWithFailover<T>(
    options: FailoverResolveOptions,
    executor: (ctx: ExecuteFailoverContext) => Promise<T | null>
  ): Promise<{
    result: T;
    providerUsed: string;
    modelUsed: string;
    fallbackUsed: boolean;
    latencyMs: number;
    attempts: FailoverAttemptTrace[];
    excluded: ExcludedFailoverCandidate[];
  }> {
    const totalStart = this.nowFn();
    const { ordered, excluded } = this.resolveFailoverChain(options);
    const attempts: FailoverAttemptTrace[] = [];

    for (let idx = 0; idx < ordered.length; idx++) {
      const candidate = ordered[idx];
      const slot = this.tryAcquireSlot(candidate.spec.id);
      if (!slot.acquired) {
        attempts.push({
          providerId: candidate.spec.id,
          modelId: candidate.modelId,
          outcome: 'skipped',
          latencyMs: 0,
          error: slot.reason,
          isFallback: candidate.spec.isFallbackProvider,
        });
        continue;
      }

      const attemptStart = this.nowFn();
      try {
        const value = await executor({
          provider: candidate.spec,
          modelId: candidate.modelId,
          timeoutMs: candidate.limits.timeoutMs,
          isFallback: candidate.spec.isFallbackProvider,
          attemptIndex: idx,
        });

        const elapsed = Math.max(1, this.nowFn() - attemptStart);
        if (value === null || value === undefined) {
          this.recordFailure(candidate.spec.id, {
            latencyMs: elapsed,
            error: 'Returned empty result or did not pass QA gate.',
            triggeredFailover: idx < ordered.length - 1,
          });
          attempts.push({
            providerId: candidate.spec.id,
            modelId: candidate.modelId,
            outcome: 'failed',
            latencyMs: elapsed,
            error: 'Empty or QA-rejected output',
            isFallback: candidate.spec.isFallbackProvider,
          });
          continue;
        }

        this.recordSuccess(candidate.spec.id, elapsed);
        attempts.push({
          providerId: candidate.spec.id,
          modelId: candidate.modelId,
          outcome: 'succeeded',
          latencyMs: elapsed,
          statusCode: 200,
          isFallback: candidate.spec.isFallbackProvider,
        });

        return {
          result: value,
          providerUsed: candidate.spec.id,
          modelUsed: candidate.modelId,
          fallbackUsed: idx > 0 || candidate.spec.isFallbackProvider,
          latencyMs: Math.max(1, this.nowFn() - totalStart),
          attempts,
          excluded,
        };
      } catch (err: unknown) {
        const elapsed = Math.max(1, this.nowFn() - attemptStart);
        const isProvErr = err instanceof ProviderInvocationError;
        const statusCode = isProvErr ? err.statusCode : undefined;
        const retryAfterMs = isProvErr ? err.retryAfterMs : undefined;
        const errMsg = err instanceof Error ? err.message : String(err);

        this.recordFailure(candidate.spec.id, {
          latencyMs: elapsed,
          statusCode,
          retryAfterMs,
          error: errMsg,
          triggeredFailover: idx < ordered.length - 1,
        });

        attempts.push({
          providerId: candidate.spec.id,
          modelId: candidate.modelId,
          outcome: 'failed',
          latencyMs: elapsed,
          statusCode,
          error: errMsg,
          isFallback: candidate.spec.isFallbackProvider,
        });

        // A provider-specific 4xx is a terminal failure for that provider, not
        // for the capability. Continue to the next configured provider so a bad
        // Deepgram request, for example, cannot prevent the local voice fallback.
        // Retryable errors are also allowed to fall through after this attempt;
        // the next candidate is an independent provider, not a retry of this one.
      }
    }

    throw new FailoverExhaustedError(options.capability, attempts);
  }

  public getRuntimeMetrics(providerId: string): ProviderRuntimeMetrics {
    const spec = this.getSpec(providerId);
    const nowMs = this.nowFn();
    const state = this.getOrCreateState(spec?.id || providerId);
    if (spec) {
      this.refreshWindowAndCircuit(spec, state, nowMs);
    }
    return {
      circuitState: state.circuitState,
      consecutiveFailures: state.consecutiveFailures,
      circuitOpenedAt: state.circuitOpenedAtMs ? new Date(state.circuitOpenedAtMs).toISOString() : null,
      cooldownUntil: state.cooldownUntilMs ? new Date(state.cooldownUntilMs).toISOString() : null,
      inFlight: state.inFlight,
      requestsLastMinute: state.requestTimestampsMs.length,
      dailyRequests: state.dailyRequests,
      dailyResetAt: new Date(state.dailyResetAtMs).toISOString(),
      totalSuccesses: state.totalSuccesses,
      totalFailures: state.totalFailures,
      totalFailoversFromHere: state.totalFailoversFromHere,
      averageLatencyMs: state.averageLatencyMs,
      lastError: state.lastError,
      lastStatusCode: state.lastStatusCode,
      lastUsedAt: state.lastUsedAtMs ? new Date(state.lastUsedAtMs).toISOString() : null,
    };
  }

  public getRegistrySnapshot() {
    const cfg = this.envConfigFn();
    const providers = Array.from(this.specsById.values()).map((spec) => {
      const configured = spec.isConfigured(cfg);
      const metrics = this.getRuntimeMetrics(spec.id);
      const availability = this.checkAvailability(spec.id);
      const activeModel =
        spec.resolveDefaultModel?.(cfg) ||
        spec.models.find((m) => m.isDefault)?.id ||
        spec.models[0]?.id ||
        spec.id;

      return {
        id: spec.id,
        name: spec.name,
        capability: spec.capability,
        priority: spec.priority,
        isFallbackProvider: spec.isFallbackProvider,
        configured,
        available: availability.available,
        unavailableReason: availability.reason || null,
        activeModel,
        models: spec.models,
        supportedAspectRatios: spec.supportedAspectRatios,
        maxDurationSec: spec.maxDurationSec,
        maxInputChars: spec.maxInputChars,
        estimatedCostPerUnitUsd: spec.estimatedCostPerUnitUsd,
        qualityRank: spec.qualityRank,
        latencyTier: spec.latencyTier,
        qualityLabel: spec.qualityLabel,
        tradeoffNote: spec.tradeoffNote,
        envKeys: spec.envKeys,
        limits: spec.limits,
        metrics,
      };
    });

    const capabilities: ProviderCapability[] = [
      'text',
      'image',
      'video',
      'voice',
      'transcription',
      'rendering',
      'storage',
      'notifications',
    ];

    const failoverChains = Object.fromEntries(
      capabilities.map((cap) => {
        const resolved = this.resolveFailoverChain({ capability: cap });
        return [
          cap,
          {
            orderedIds: resolved.ordered.map((c) => c.spec.id),
            primaryId: resolved.ordered[0]?.spec.id || null,
            excluded: resolved.excluded,
          },
        ];
      })
    );

    return {
      generatedAt: new Date(this.nowFn()).toISOString(),
      summary: {
        totalProviders: providers.length,
        configuredProviders: providers.filter((p) => p.configured).length,
        availableNow: providers.filter((p) => p.available).length,
        openCircuits: providers.filter((p) => p.metrics.circuitState === 'open').length,
        rateLimitedProviders: providers.filter((p) => p.metrics.cooldownUntil !== null).length,
      },
      providers,
      failoverChains,
    };
  }

  public resetStateForTest(): void {
    const nowMs = this.nowFn();
    for (const id of this.specsById.keys()) {
      this.runtimeById.set(id, this.createInitialRuntimeState(nowMs));
    }
  }
}

export const unifiedProviderRegistry = new UnifiedProviderRegistry();
