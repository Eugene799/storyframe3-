export interface ProviderStatus {
  id: string;
  name: string;
  category: 'orchestration' | 'image' | 'video' | 'voice' | 'transcription' | 'stock' | 'rendering' | 'storage' | 'database' | 'publishing' | 'notifications' | 'billing' | 'infrastructure';
  configured: boolean;
  status: 'ACTIVE' | 'FALLBACK_READY' | 'BLOCKED';
  envKeys: string[];
  capabilities: string[];
  activeModelOrEndpoint: string;
  blockerReason?: string;
}

function isRealSecret(val: string | undefined): boolean {
  if (!val) return false;
  const trimmed = val.trim();
  if (
    trimmed === '' ||
    trimmed.startsWith('MY_') ||
    trimmed.startsWith('example_') ||
    trimmed === '0000000000000000000000000000000000000000000000000000000000000000'
  ) {
    return false;
  }
  return true;
}

export function getServerEnvConfig() {
  return {
    appUrl: process.env.APP_URL || 'http://localhost:3000',
    sql: {
      host: process.env.SQL_HOST,
      dbName: process.env.SQL_DB_NAME,
      user: process.env.SQL_USER,
      configured: Boolean(process.env.SQL_HOST && process.env.SQL_DB_NAME && process.env.SQL_USER),
    },
    cloudflare: {
      apiToken: process.env.CLOUDFLARE_API_TOKEN,
      accountId: process.env.CLOUDFLARE_ACCOUNT_ID,
      r2AccessKeyId: process.env.CLOUDFLARE_R2_ACCESS_KEY_ID,
      r2SecretAccessKey: process.env.CLOUDFLARE_R2_SECRET_ACCESS_KEY,
      r2BucketName: process.env.CLOUDFLARE_R2_BUCKET_NAME || 'storyframe-media',
      r2Endpoint: process.env.CLOUDFLARE_R2_ENDPOINT,
      r2PublicUrl: process.env.CLOUDFLARE_R2_PUBLIC_URL,
      r2Configured:
        isRealSecret(process.env.CLOUDFLARE_R2_ACCESS_KEY_ID) &&
        isRealSecret(process.env.CLOUDFLARE_R2_SECRET_ACCESS_KEY) &&
        isRealSecret(process.env.CLOUDFLARE_R2_ENDPOINT),
      workersAiConfigured:
        isRealSecret(process.env.CLOUDFLARE_API_TOKEN) &&
        isRealSecret(process.env.CLOUDFLARE_ACCOUNT_ID),
      imageModel: process.env.CLOUDFLARE_AI_IMAGE_MODEL || '@cf/black-forest-labs/flux-1-schnell',
    },
    supabase: {
      url: process.env.SUPABASE_URL,
      anonKey: process.env.SUPABASE_ANON_KEY,
      serviceRoleKey: process.env.SUPABASE_SERVICE_ROLE_KEY,
      configured:
        isRealSecret(process.env.SUPABASE_URL) &&
        isRealSecret(process.env.SUPABASE_ANON_KEY),
    },
    ollama: {
      apiKey: process.env.OLLAMA_API_KEY,
      baseUrl: process.env.OLLAMA_BASE_URL || 'https://ollama.com/v1',
      configured: isRealSecret(process.env.OLLAMA_API_KEY),
    },
    json2video: {
      apiKey: process.env.JSON2VIDEO_API_KEY,
      configured: isRealSecret(process.env.JSON2VIDEO_API_KEY),
    },
    elevenlabs: {
      apiKey: process.env.ELEVENLABS_API_KEY,
      configured: isRealSecret(process.env.ELEVENLABS_API_KEY),
    },
    deepgram: {
      apiKey: process.env.DEEPGRAM_API_KEY,
      configured: isRealSecret(process.env.DEEPGRAM_API_KEY),
    },
    leonardo: {
      apiKey: process.env.LEONARDO_API_KEY,
      configured: isRealSecret(process.env.LEONARDO_API_KEY),
    },
    everypixel: {
      apiKey: process.env.EVERYPIXEL_API_KEY,
      clientId: process.env.EVERYPIXEL_CLIENT_ID,
      clientSecret: process.env.EVERYPIXEL_CLIENT_SECRET,
      videoModel: process.env.EVERYPIXEL_VIDEO_MODEL || 'kling-3',
      configured:
        isRealSecret(process.env.EVERYPIXEL_API_KEY) ||
        (isRealSecret(process.env.EVERYPIXEL_CLIENT_ID) &&
          isRealSecret(process.env.EVERYPIXEL_CLIENT_SECRET)),
    },
    pexels: {
      apiKey: process.env.PEXELS_API_KEY,
      configured: isRealSecret(process.env.PEXELS_API_KEY),
    },
    pixabay: {
      apiKey: process.env.PIXABAY_API_KEY,
      configured: isRealSecret(process.env.PIXABAY_API_KEY),
    },
    youtube: {
      apiKey: process.env.GOOGLE_YOUTUBE_API_KEY,
      clientId: process.env.GOOGLE_OAUTH_CLIENT_ID,
      clientSecret: process.env.GOOGLE_OAUTH_CLIENT_SECRET,
      analyticsClientId: process.env.GOOGLE_ANALYTICS_CLIENT_ID,
      analyticsClientSecret: process.env.GOOGLE_ANALYTICS_CLIENT_SECRET,
      encryptionKey: process.env.YOUTUBE_TOKEN_ENCRYPTION_KEY,
      configured:
        isRealSecret(process.env.GOOGLE_YOUTUBE_API_KEY) &&
        isRealSecret(process.env.GOOGLE_OAUTH_CLIENT_ID) &&
        isRealSecret(process.env.GOOGLE_OAUTH_CLIENT_SECRET),
    },
    render: {
      apiKey: process.env.RENDER_API_KEY,
      configured: isRealSecret(process.env.RENDER_API_KEY),
    },
    resend: {
      apiKey: process.env.RESEND_API_KEY,
      configured: isRealSecret(process.env.RESEND_API_KEY),
    },
    stripe: {
      publishableKey: process.env.STRIPE_PUBLISHABLE_KEY,
      secretKey: process.env.STRIPE_SECRET_KEY,
      webhookSecret: process.env.STRIPE_WEBHOOK_SECRET,
      configured:
        isRealSecret(process.env.STRIPE_SECRET_KEY) &&
        isRealSecret(process.env.STRIPE_PUBLISHABLE_KEY),
    },
    composio: {
      apiKey: process.env.COMPOSIO_API_KEY,
      baseUrl: process.env.COMPOSIO_BASE_URL || 'https://backend.composio.dev/api',
      configured: isRealSecret(process.env.COMPOSIO_API_KEY),
    },
  };
}

export function getProviderAuditReport(): ProviderStatus[] {
  const cfg = getServerEnvConfig();

  return [
    {
      id: 'cloudsql_postgres',
      name: 'Cloud SQL PostgreSQL + Firebase Auth',
      category: 'database',
      configured: cfg.sql.configured,
      status: cfg.sql.configured ? 'ACTIVE' : 'BLOCKED',
      envKeys: ['SQL_HOST', 'SQL_DB_NAME', 'SQL_USER', 'SQL_PASSWORD'],
      capabilities: ['13 Relational Production Tables', 'Drizzle ORM Type-Safe Queries', 'Resumable Job Checkpoints', 'Ownership Isolation'],
      activeModelOrEndpoint: cfg.sql.dbName || 'PostgreSQL 15',
    },
    {
      id: 'ollama_cloud',
      name: 'Ollama Cloud Orchestrator',
      category: 'orchestration',
      configured: cfg.ollama.configured,
      status: cfg.ollama.configured ? 'ACTIVE' : 'FALLBACK_READY',
      envKeys: ['OLLAMA_API_KEY', 'OLLAMA_BASE_URL'],
      capabilities: ['Script Generation', 'Storyboard Planning', 'Visual Prompt Engineering', 'Quality Evaluation'],
      activeModelOrEndpoint: cfg.ollama.configured ? cfg.ollama.baseUrl : 'StoryFrame Deterministic Orchestrator',
      blockerReason: cfg.ollama.configured ? undefined : 'OLLAMA_API_KEY not configured; using StoryFrame deterministic script & beat-map engine.',
    },
    {
      id: 'cloudflare_r2',
      name: 'Cloudflare R2 Object Storage',
      category: 'storage',
      configured: cfg.cloudflare.r2Configured,
      status: cfg.cloudflare.r2Configured ? 'ACTIVE' : 'FALLBACK_READY',
      envKeys: [
        'CLOUDFLARE_API_TOKEN',
        'CLOUDFLARE_ACCOUNT_ID',
        'CLOUDFLARE_R2_ACCESS_KEY_ID',
        'CLOUDFLARE_R2_SECRET_ACCESS_KEY',
        'CLOUDFLARE_R2_BUCKET_NAME',
        'CLOUDFLARE_R2_ENDPOINT',
      ],
      capabilities: ['S3-Compatible Object Storage', 'HMAC Signed Upload URLs', 'HMAC Signed Download URLs', 'Private Media Buckets'],
      activeModelOrEndpoint: cfg.cloudflare.r2Configured
        ? `${cfg.cloudflare.r2BucketName} @ R2 Edge`
        : 'Signed Local Asset Vault (/api/storage/signed)',
      blockerReason: cfg.cloudflare.r2Configured
        ? undefined
        : 'R2 credentials not set; using HMAC-signed local object vault with identical S3 key semantics.',
    },
    {
      id: 'cloudflare_workers_ai',
      name: 'Cloudflare Workers AI (Free Image Gen)',
      category: 'image',
      configured: cfg.cloudflare.workersAiConfigured,
      status: cfg.cloudflare.workersAiConfigured ? 'ACTIVE' : 'FALLBACK_READY',
      envKeys: ['CLOUDFLARE_API_TOKEN', 'CLOUDFLARE_ACCOUNT_ID'],
      capabilities: [
        'Free Tier AI Image Generation (10k Neurons/day)',
        'FLUX.1-schnell Fast Keyframes',
        'SDXL Base 1.0 Fallback Synthesis',
      ],
      activeModelOrEndpoint: cfg.cloudflare.workersAiConfigured
        ? cfg.cloudflare.imageModel
        : 'Fallback -> Leonardo AI / Pexels Photos',
      blockerReason: cfg.cloudflare.workersAiConfigured
        ? undefined
        : 'CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID not set; falling back to Leonardo AI / Pexels.',
    },
    {
      id: 'everypixel_video',
      name: 'Everypixel Labs AI Video Generator',
      category: 'video',
      configured: cfg.everypixel.configured,
      status: cfg.everypixel.configured ? 'ACTIVE' : 'FALLBACK_READY',
      envKeys: ['EVERYPIXEL_API_KEY'],
      capabilities: [
        'AI Text-to-Video & Image-to-Video (/v1/video_generate)',
        'Async Job Polling (/v1/status)',
        '720p/1080p MP4 Scene Clips',
      ],
      activeModelOrEndpoint: cfg.everypixel.configured
        ? `api.everypixel.com/v1/video_generate (${cfg.everypixel.videoModel})`
        : 'Fallback -> Pexels / Pixabay HD Video + FFmpeg Motion',
      blockerReason: cfg.everypixel.configured
        ? undefined
        : 'EVERYPIXEL_API_KEY not set; falling back to Pexels / Pixabay HD MP4 + FFmpeg motion.',
    },
    {
      id: 'leonardo_ai',
      name: 'Leonardo AI Visual Engine',
      category: 'image',
      configured: cfg.leonardo.configured,
      status: cfg.leonardo.configured ? 'ACTIVE' : 'FALLBACK_READY',
      envKeys: ['LEONARDO_API_KEY'],
      capabilities: ['Character Reference Sheets', 'Concept Art', 'Scene Storyboard Frames'],
      activeModelOrEndpoint: cfg.leonardo.configured ? 'Leonardo Phoenix 1.0' : 'Fallback -> Cloudflare Workers AI / Pexels',
      blockerReason: cfg.leonardo.configured ? undefined : 'LEONARDO_API_KEY not set; routed to Cloudflare Workers AI / Pexels.',
    },
    {
      id: 'elevenlabs',
      name: 'ElevenLabs Neural Voice Studio',
      category: 'voice',
      configured: cfg.elevenlabs.configured,
      status: cfg.elevenlabs.configured ? 'ACTIVE' : 'FALLBACK_READY',
      envKeys: ['ELEVENLABS_API_KEY'],
      capabilities: ['Multilingual Narration', 'Character Voices', 'Per-Scene Timing Alignment'],
      activeModelOrEndpoint: cfg.elevenlabs.configured ? 'eleven_multilingual_v2' : 'StoryFrame 24kHz DSP Fallback',
      blockerReason: cfg.elevenlabs.configured ? undefined : 'ELEVENLABS_API_KEY not set; using StoryFrame 24kHz harmonic WAV fallback.',
    },
    {
      id: 'deepgram',
      name: 'Deepgram Nova-2 Alignment',
      category: 'transcription',
      configured: cfg.deepgram.configured,
      status: cfg.deepgram.configured ? 'ACTIVE' : 'FALLBACK_READY',
      envKeys: ['DEEPGRAM_API_KEY'],
      capabilities: ['Word-Level Timestamps', 'SRT/VTT Subtitle Generation', 'Caption Synchronization'],
      activeModelOrEndpoint: cfg.deepgram.configured ? 'nova-2-general' : 'StoryFrame Deterministic SRT Aligner',
      blockerReason: cfg.deepgram.configured ? undefined : 'DEEPGRAM_API_KEY not set; using deterministic word-timing SRT aligner.',
    },
    {
      id: 'json2video',
      name: 'JSON2Video Cloud Render Farm',
      category: 'rendering',
      configured: cfg.json2video.configured,
      status: cfg.json2video.configured ? 'ACTIVE' : 'FALLBACK_READY',
      envKeys: ['JSON2VIDEO_API_KEY'],
      capabilities: ['Multi-Track Timeline Assembly', 'Subtitles Burn-In', 'Cloud MP4 Export'],
      activeModelOrEndpoint: cfg.json2video.configured ? 'api.json2video.com/v2/movies' : 'Server-Side FFmpeg H.264/AAC Master Compiler',
      blockerReason: cfg.json2video.configured ? undefined : 'JSON2VIDEO_API_KEY not set; using server-side FFmpeg H.264/AAC MP4 master compiler.',
    },
    {
      id: 'stock_media_providers',
      name: 'Pexels / Pixabay / Everypixel Stock',
      category: 'stock',
      configured: cfg.pexels.configured || cfg.pixabay.configured || cfg.everypixel.configured,
      status: cfg.pexels.configured || cfg.pixabay.configured || cfg.everypixel.configured ? 'ACTIVE' : 'FALLBACK_READY',
      envKeys: ['PEXELS_API_KEY', 'PIXABAY_API_KEY', 'EVERYPIXEL_API_KEY'],
      capabilities: ['Licensed B-Roll Footage', '4K Editorial Photography', 'Visual Reference Discovery'],
      activeModelOrEndpoint: cfg.pexels.configured ? 'Pexels V1 API' : 'Curated Studio Vault Assets',
      blockerReason:
        cfg.pexels.configured || cfg.pixabay.configured || cfg.everypixel.configured
          ? undefined
          : 'PEXELS_API_KEY / PIXABAY_API_KEY / EVERYPIXEL_API_KEY not set; serving curated high-res studio assets.',
    },
    {
      id: 'youtube_publishing',
      name: 'YouTube Data API v3 & Analytics',
      category: 'publishing',
      configured: cfg.youtube.configured,
      status: cfg.youtube.configured ? 'ACTIVE' : 'BLOCKED',
      envKeys: [
        'GOOGLE_YOUTUBE_API_KEY',
        'GOOGLE_OAUTH_CLIENT_ID',
        'GOOGLE_OAUTH_CLIENT_SECRET',
        'YOUTUBE_TOKEN_ENCRYPTION_KEY',
      ],
      capabilities: ['AES-256-GCM OAuth Token Vault', 'Direct Channel Upload', 'Scheduled Publishing', 'Retention Analytics'],
      activeModelOrEndpoint: cfg.youtube.configured ? 'youtube.googleapis.com/youtube/v3' : 'BLOCKED (Awaiting OAuth Credentials)',
      blockerReason: cfg.youtube.configured
        ? undefined
        : 'BLOCKED: GOOGLE_YOUTUBE_API_KEY and GOOGLE_OAUTH_CLIENT_ID/SECRET are not configured in environment.',
    },
    {
      id: 'composio_creator_suite',
      name: 'Composio Creator Toolkits (Social & Cloud Sync)',
      category: 'publishing',
      configured: cfg.composio.configured,
      status: cfg.composio.configured ? 'ACTIVE' : 'FALLBACK_READY',
      envKeys: ['COMPOSIO_API_KEY', 'COMPOSIO_BASE_URL'],
      capabilities: [
        'Managed Social OAuth (YouTube, TikTok, Instagram Reels, X)',
        'Google Drive Master Video & .SRT Archival',
        'Notion & Google Sheets Content Calendar Sync',
      ],
      activeModelOrEndpoint: cfg.composio.configured
        ? `${cfg.composio.baseUrl}/v2/actions`
        : 'StoryFrame Creator Toolkit Emulator (/api/composio)',
      blockerReason: cfg.composio.configured
        ? undefined
        : 'COMPOSIO_API_KEY not set; running local verified Creator Toolkit adapter for YouTube, TikTok, Instagram, X, Drive, and Notion/Sheets.',
    },
    {
      id: 'resend_notifications',
      name: 'Resend Transactional Email',
      category: 'notifications',
      configured: cfg.resend.configured,
      status: cfg.resend.configured ? 'ACTIVE' : 'BLOCKED',
      envKeys: ['RESEND_API_KEY'],
      capabilities: ['Render Completion Alerts', 'Failure Recovery Alerts', 'Publishing Confirmations'],
      activeModelOrEndpoint: cfg.resend.configured ? 'api.resend.com/emails' : 'In-App Notification Center Only',
      blockerReason: cfg.resend.configured ? undefined : 'BLOCKED: RESEND_API_KEY not configured; alerts delivered in-app.',
    },
    {
      id: 'supabase',
      name: 'Supabase Database & Auth API',
      category: 'database',
      configured: cfg.supabase.configured,
      status: cfg.supabase.configured ? 'ACTIVE' : 'FALLBACK_READY',
      envKeys: ['SUPABASE_URL', 'SUPABASE_ANON_KEY', 'SUPABASE_SERVICE_ROLE_KEY'],
      capabilities: ['REST v1 PostgREST API', 'Auth v1 Service', 'Service Role Server Operations'],
      activeModelOrEndpoint: cfg.supabase.configured ? (cfg.supabase.url || 'Supabase Cloud') : 'Cloud SQL PostgreSQL Primary',
      blockerReason: cfg.supabase.configured ? undefined : 'SUPABASE_URL / SUPABASE_ANON_KEY not configured; using Cloud SQL PostgreSQL.',
    },
    {
      id: 'render_infra',
      name: 'Render Cloud Worker Infrastructure',
      category: 'infrastructure',
      configured: cfg.render.configured,
      status: cfg.render.configured ? 'ACTIVE' : 'FALLBACK_READY',
      envKeys: ['RENDER_API_KEY'],
      capabilities: ['Background Worker Management', 'Service Health Inspection', 'Render Job Orchestration'],
      activeModelOrEndpoint: cfg.render.configured ? 'api.render.com/v1/services' : 'In-Process Async Queue',
      blockerReason: cfg.render.configured ? undefined : 'RENDER_API_KEY not configured; running workers in-process.',
    },
    {
      id: 'stripe_billing',
      name: 'Stripe Usage & Subscription Billing',
      category: 'billing',
      configured: cfg.stripe.configured,
      status: cfg.stripe.configured ? 'ACTIVE' : 'BLOCKED',
      envKeys: ['STRIPE_PUBLISHABLE_KEY', 'STRIPE_SECRET_KEY', 'STRIPE_WEBHOOK_SECRET'],
      capabilities: ['Webhook Signature Verification', 'Render Credit Top-Ups', 'Studio Pro Subscriptions'],
      activeModelOrEndpoint: cfg.stripe.configured ? 'api.stripe.com/v1' : 'BLOCKED (Sandbox Credit Ledger Active)',
      blockerReason: cfg.stripe.configured ? undefined : 'BLOCKED: STRIPE_SECRET_KEY not configured; using server-verified studio credit ledger.',
    },
  ];
}
