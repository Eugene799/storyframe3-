import { relations, sql } from 'drizzle-orm';
import {
  pgTable,
  pgPolicy,
  serial,
  text,
  integer,
  timestamp,
  boolean,
  jsonb,
  doublePrecision,
  index,
  uniqueIndex,
} from 'drizzle-orm/pg-core';

// 1. profiles (Linked to Firebase Auth UID)
export const profiles = pgTable('profiles', {
  id: serial('id').primaryKey(),
  uid: text('uid').notNull().unique(),
  email: text('email').notNull(),
  displayName: text('display_name').default('Studio Director'),
  avatarUrl: text('avatar_url').default('/assets/images/avatar_director_profile_1796698008123.jpg'),
  role: text('role').default('director').notNull(),
  planTier: text('plan_tier').default('studio_pro').notNull(),
  creditsRemaining: integer('credits_remaining').default(2500).notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

// 2. user_settings
export const userSettings = pgTable('user_settings', {
  id: serial('id').primaryKey(),
  userUid: text('user_uid')
    .references(() => profiles.uid, { onDelete: 'cascade' })
    .notNull()
    .unique(),
  defaultQualityTier: text('default_quality_tier').default('standard').notNull(), // fast_preview | standard | high_quality
  defaultAspectRatio: text('default_aspect_ratio').default('16:9').notNull(),
  maxBudgetPerProjectUsd: doublePrecision('max_budget_per_project_usd').default(15.0).notNull(),
  maxConcurrency: integer('max_concurrency').default(4).notNull(),
  preferredTextProvider: text('preferred_text_provider').default('auto').notNull(),
  preferredImageProvider: text('preferred_image_provider').default('auto').notNull(),
  preferredVideoProvider: text('preferred_video_provider').default('auto').notNull(),
  preferredVoiceProvider: text('preferred_voice_provider').default('auto').notNull(),
  emailNotifications: boolean('email_notifications').default(true).notNull(),
  encryptedYoutubeToken: text('encrypted_youtube_token'),
  youtubeChannelTitle: text('youtube_channel_title'),
  brandKitJson: jsonb('brand_kit_json'),
  voiceProfileJson: jsonb('voice_profile_json'),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

// 2b. oauth_state_nonces (Single-use OAuth state nonces to block callback replay)
export const oauthStateNonces = pgTable(
  'oauth_state_nonces',
  {
    nonce: text('nonce').primaryKey(),
    provider: text('provider').notNull(),
    expiresAt: timestamp('expires_at').notNull(),
    consumedAt: timestamp('consumed_at').defaultNow().notNull(),
  },
  (table) => [index('idx_oauth_state_nonces_expires').on(table.provider, table.expiresAt)]
);

// 3. projects
export const projects = pgTable('projects', {
  id: serial('id').primaryKey(),
  userUid: text('user_uid')
    .references(() => profiles.uid, { onDelete: 'cascade' })
    .notNull(),
  title: text('title').notNull(),
  description: text('description').default('').notNull(),
  formatType: text('format_type').default('short_form').notNull(), // short_form (60s-180s) | long_form (300s-900s)
  generationMode: text('generation_mode').default('text_to_video').notNull(), // text_to_video | script_to_video | image_to_video
  targetDurationSec: integer('target_duration_sec').default(60).notNull(),
  aspectRatio: text('aspect_ratio').default('9:16').notNull(), // 9:16 | 1:1 | 16:9
  visualStyle: text('visual_style').default('Cinematic Documentary').notNull(),
  qualityTier: text('quality_tier').default('standard').notNull(), // fast_preview | standard | high_quality
  targetPlatform: text('target_platform').default('YouTube Shorts').notNull(),
  status: text('status').default('completed').notNull(), // queued | planning | generating_assets | generating_video | generating_audio | assembling | rendering | quality_check | completed | failed | cancelled
  progress: integer('progress').default(100).notNull(),
  creativeBriefJson: jsonb('creative_brief_json'),
  timelineStateJson: jsonb('timeline_state_json'),
  estimatedCostUsd: doublePrecision('estimated_cost_usd').default(0.45).notNull(),
  actualCostUsd: doublePrecision('actual_cost_usd').default(0.42).notNull(),
  thumbnailUrl: text('thumbnail_url'),
  finalVideoUrl: text('final_video_url'),
  isShared: boolean('is_shared').default(false).notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
}, (table) => [
  index('idx_projects_user_created').on(table.userUid, table.createdAt),
]);

// 4. project_versions
export const projectVersions = pgTable('project_versions', {
  id: serial('id').primaryKey(),
  projectId: integer('project_id')
    .references(() => projects.id, { onDelete: 'cascade' })
    .notNull(),
  versionNumber: integer('version_number').notNull(),
  label: text('label').notNull(),
  snapshotJson: jsonb('snapshot_json').notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
}, (table) => [
  index('idx_project_versions_project_created').on(table.projectId, table.createdAt),
]);

// 5. scripts
export const scripts = pgTable('scripts', {
  id: serial('id').primaryKey(),
  projectId: integer('project_id')
    .references(() => projects.id, { onDelete: 'cascade' })
    .notNull(),
  hookText: text('hook_text').notNull(),
  fullNarration: text('full_narration').notNull(),
  callToAction: text('call_to_action').notNull(),
  estimatedDurationSec: integer('estimated_duration_sec').notNull(),
  chaptersJson: jsonb('chapters_json'), // For 5-15m long-form chapters
  alternativeHooksJson: jsonb('alternative_hooks_json'), // From Agent 10 Optimization
  createdAt: timestamp('created_at').defaultNow().notNull(),
}, (table) => [
  index('idx_scripts_project_created').on(table.projectId, table.createdAt),
]);

// 6. storyboards
export const storyboards = pgTable('storyboards', {
  id: serial('id').primaryKey(),
  projectId: integer('project_id')
    .references(() => projects.id, { onDelete: 'cascade' })
    .notNull(),
  styleGuide: text('style_guide').notNull(),
  characterBibleJson: jsonb('character_bible_json').notNull(),
  continuityRules: text('continuity_rules').notNull(),
  totalScenes: integer('total_scenes').notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
}, (table) => [
  index('idx_storyboards_project_created').on(table.projectId, table.createdAt),
]);

// 7. scenes
export const scenes = pgTable('scenes', {
  id: serial('id').primaryKey(),
  projectId: integer('project_id')
    .references(() => projects.id, { onDelete: 'cascade' })
    .notNull(),
  storyboardId: integer('storyboard_id'),
  sceneNumber: integer('scene_number').notNull(),
  chapterTitle: text('chapter_title').default('Act I').notNull(),
  title: text('title').notNull(),
  narrationText: text('narration_text').notNull(),
  visualDescription: text('visual_description').notNull(),
  imagePrompt: text('image_prompt').notNull(),
  videoPrompt: text('video_prompt').notNull(),
  cameraMovement: text('camera_movement').default('Slow Dolly In').notNull(),
  lightingNotes: text('lighting_notes').default('Volumetric natural contrast').notNull(),
  transitionType: text('transition_type').default('Cross Dissolve').notNull(),
  durationSec: integer('duration_sec').default(6).notNull(),
  trimStartSec: doublePrecision('trim_start_sec').default(0).notNull(),
  trimEndSec: doublePrecision('trim_end_sec').default(6).notNull(),
  textOverlay: text('text_overlay').default('').notNull(),
  captionCuesJson: jsonb('caption_cues_json'),
  imageUrl: text('image_url'),
  videoClipUrl: text('video_clip_url'),
  audioClipUrl: text('audio_clip_url'),
  voiceName: text('voice_name').default('Kore').notNull(),
  status: text('status').default('completed').notNull(), // queued | generating | completed | failed
  qaScore: integer('qa_score').default(96).notNull(),
  qaNotes: text('qa_notes').default('Visual continuity and sync verified.').notNull(),
  retryCount: integer('retry_count').default(0).notNull(),
  errorMessage: text('error_message'),
  providerUsed: text('provider_used').default('gemini').notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
}, (table) => [
  index('idx_scenes_project_number').on(table.projectId, table.sceneNumber),
]);

// 8. assets
export const assets = pgTable('assets', {
  id: serial('id').primaryKey(),
  userUid: text('user_uid')
    .references(() => profiles.uid, { onDelete: 'cascade' })
    .notNull(),
  projectId: integer('project_id'),
  sceneId: integer('scene_id'),
  title: text('title').notNull(),
  assetType: text('asset_type').notNull(), // image | video | audio | music | thumbnail
  storageProvider: text('storage_provider').default('cloudflare_r2').notNull(), // cloudflare_r2 | local_signed
  objectKey: text('object_key').notNull(),
  mediaUrl: text('media_url').notNull(),
  mimeType: text('mime_type').default('image/jpeg').notNull(),
  aspectRatio: text('aspect_ratio').default('16:9').notNull(),
  durationSec: doublePrecision('duration_sec'),
  sizeBytes: integer('size_bytes').default(245000).notNull(),
  promptUsed: text('prompt_used'),
  providerName: text('provider_name').default('gemini').notNull(),
  metadataJson: jsonb('metadata_json'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
}, (table) => [
  index('idx_assets_user_created').on(table.userUid, table.createdAt),
  index('idx_assets_project_id').on(table.projectId),
  uniqueIndex('uq_assets_provider_task_output')
    .on(table.userUid, table.providerName, table.objectKey)
    .where(sql`${table.providerName} IN ('videogen', 'everypixel_video') AND ${table.objectKey} LIKE 'vault/%/videos/%'`),
]);

// 9. generation_jobs
export const generationJobs = pgTable('generation_jobs', {
  id: serial('id').primaryKey(),
  userUid: text('user_uid')
    .references(() => profiles.uid, { onDelete: 'cascade' })
    .notNull(),
  projectId: integer('project_id')
    .references(() => projects.id, { onDelete: 'cascade' })
    .notNull(),
  stage: text('stage').notNull(), // creative_brief | script | storyboard | scene_plan | asset_generation | voiceover_generation | clip_generation | timeline_assembly | captions_audio | quality_assurance | final_rendering | export | publishing
  status: text('status').notNull(), // queued | planning | generating_assets | generating_video | generating_audio | assembling | rendering | quality_check | completed | failed | cancelled
  progress: integer('progress').default(0).notNull(),
  providerName: text('provider_name').default('gemini').notNull(),
  modelName: text('model_name').default('gemini-4-hydrogen').notNull(),
  retryCount: integer('retry_count').default(0).notNull(),
  estimatedCostUsd: doublePrecision('estimated_cost_usd').default(0.05).notNull(),
  actualCostUsd: doublePrecision('actual_cost_usd').default(0.05).notNull(),
  durationMs: integer('duration_ms').default(1200).notNull(),
  checkpointJson: jsonb('checkpoint_json'),
  inputMetaJson: jsonb('input_meta_json'),
  outputMetaJson: jsonb('output_meta_json'),
  errorInfo: text('error_info'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
}, (table) => [
  index('idx_generation_jobs_user_created').on(table.userUid, table.createdAt),
  index('idx_generation_jobs_project_id').on(table.projectId),
]);

// 10. agent_runs
export const agentRuns = pgTable('agent_runs', {
  id: serial('id').primaryKey(),
  projectId: integer('project_id')
    .references(() => projects.id, { onDelete: 'cascade' })
    .notNull(),
  jobId: integer('job_id'),
  agentNumber: integer('agent_number').notNull(), // 1 to 12
  agentName: text('agent_name').notNull(),
  responsibility: text('responsibility').notNull(),
  status: text('status').default('completed').notNull(), // running | completed | failed | recovered
  providerUsed: text('provider_used').default('gemini').notNull(),
  modelUsed: text('model_used').default('gemini-4-hydrogen').notNull(),
  latencyMs: integer('latency_ms').default(840).notNull(),
  inputSummary: text('input_summary').notNull(),
  outputSummary: text('output_summary').notNull(),
  structuredOutputJson: jsonb('structured_output_json'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
}, (table) => [
  index('idx_agent_runs_project_agent').on(table.projectId, table.agentNumber),
]);

// 11. provider_usage
export const providerUsage = pgTable('provider_usage', {
  id: serial('id').primaryKey(),
  userUid: text('user_uid')
    .references(() => profiles.uid, { onDelete: 'cascade' })
    .notNull(),
  providerName: text('provider_name').notNull(),
  taskType: text('task_type').notNull(), // text | image | video | speech | transcription | stock | rendering
  modelName: text('model_name').notNull(),
  unitsConsumed: doublePrecision('units_consumed').default(1).notNull(),
  costUsd: doublePrecision('cost_usd').default(0.02).notNull(),
  latencyMs: integer('latency_ms').default(650).notNull(),
  success: boolean('success').default(true).notNull(),
  errorMessage: text('error_message'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
}, (table) => [
  index('idx_provider_usage_user_created').on(table.userUid, table.createdAt),
]);

// 12. render_jobs
export const renderJobs = pgTable('render_jobs', {
  id: serial('id').primaryKey(),
  userUid: text('user_uid')
    .references(() => profiles.uid, { onDelete: 'cascade' })
    .notNull(),
  projectId: integer('project_id')
    .references(() => projects.id, { onDelete: 'cascade' })
    .notNull(),
  renderProvider: text('render_provider').default('storyframe_compositor').notNull(), // json2video | storyframe_compositor
  externalRenderId: text('external_render_id'),
  resolution: text('resolution').default('1080p').notNull(),
  aspectRatio: text('aspect_ratio').default('16:9').notNull(),
  format: text('format').default('mp4').notNull(),
  status: text('status').default('completed').notNull(), // queued | rendering | completed | failed | cancelled
  progress: integer('progress').default(100).notNull(),
  outputUrl: text('output_url'),
  r2ObjectKey: text('r2_object_key'),
  durationSec: integer('duration_sec').default(60).notNull(),
  fileSizeBytes: integer('file_size_bytes'),
  videoCodec: text('video_codec'),
  errorInfo: text('error_info'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
}, (table) => [
  index('idx_render_jobs_user_created').on(table.userUid, table.createdAt),
  index('idx_render_jobs_project_id').on(table.projectId),
]);

// 13. provider_tasks (Owner-bound registry for asynchronous external provider jobs)
export const providerTasks = pgTable('provider_tasks', {
  id: serial('id').primaryKey(),
  userUid: text('user_uid')
    .references(() => profiles.uid, { onDelete: 'cascade' })
    .notNull(),
  providerName: text('provider_name').notNull(), // videogen | everypixel_video
  externalTaskId: text('external_task_id').notNull(),
  projectId: integer('project_id').references(() => projects.id, { onDelete: 'cascade' }),
  sceneId: integer('scene_id').references(() => scenes.id, { onDelete: 'cascade' }),
  status: text('status').default('pending').notNull(), // pending | completed | failed
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
}, (table) => [
  uniqueIndex('uq_provider_tasks_provider_external_id').on(table.providerName, table.externalTaskId),
  index('idx_provider_tasks_user_created').on(table.userUid, table.createdAt),
]);

// 14. publishing_jobs
export const publishingJobs = pgTable('publishing_jobs', {
  id: serial('id').primaryKey(),
  userUid: text('user_uid')
    .references(() => profiles.uid, { onDelete: 'cascade' })
    .notNull(),
  projectId: integer('project_id')
    .references(() => projects.id, { onDelete: 'cascade' })
    .notNull(),
  platform: text('platform').default('YouTube').notNull(), // YouTube | YouTube Shorts | TikTok | Instagram Reels
  title: text('title').notNull(),
  description: text('description').notNull(),
  tagsJson: jsonb('tags_json'),
  privacyStatus: text('privacy_status').default('private').notNull(), // public | unlisted | private
  scheduledAt: timestamp('scheduled_at'),
  publishedUrl: text('published_url'),
  status: text('status').default('ready_for_export').notNull(), // draft | uploading | scheduled | published | blocked_oauth | failed
  idempotencyKey: text('idempotency_key'),
  errorMessage: text('error_message'),
  viewsCount: integer('views_count').default(0).notNull(),
  likesCount: integer('likes_count').default(0).notNull(),
  retentionPct: doublePrecision('retention_pct').default(0).notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
}, (table) => [
  index('idx_publishing_jobs_user_created').on(table.userUid, table.createdAt),
  index('idx_publishing_jobs_user_idempotency').on(table.userUid, table.idempotencyKey),
  index('idx_publishing_jobs_status_scheduled').on(table.status, table.scheduledAt),
]);

// Durable claim ledger for immediate external publishing submissions.
export const publishSubmissionClaims = pgTable('publish_submission_claims', {
  id: serial('id').primaryKey(),
  userUid: text('user_uid')
    .references(() => profiles.uid, { onDelete: 'cascade' })
    .notNull(),
  projectId: integer('project_id')
    .references(() => projects.id, { onDelete: 'cascade' })
    .notNull(),
  platform: text('platform').notNull(),
  idempotencyKey: text('idempotency_key').notNull(),
  status: text('status').default('submitting').notNull(), // submitting | published | scheduled | blocked_oauth | failed | uncertain
  postId: text('post_id'),
  publishedUrl: text('published_url'),
  errorMessage: text('error_message'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
}, (table) => [
  uniqueIndex('uq_publish_submission_claims_user_key').on(table.userUid, table.idempotencyKey),
  index('idx_publish_submission_claims_status_created').on(table.status, table.createdAt),
]);

// 14. stripe_webhook_events (Idempotency ledger so retried Stripe webhooks never double-credit)
export const stripeWebhookEvents = pgTable('stripe_webhook_events', {
  id: serial('id').primaryKey(),
  eventId: text('event_id').notNull().unique(),
  eventType: text('event_type').notNull(),
  userUid: text('user_uid')
    .references(() => profiles.uid, { onDelete: 'cascade' }),
  planId: text('plan_id'),
  creditsDelta: integer('credits_delta').default(0).notNull(),
  processedAt: timestamp('processed_at').defaultNow().notNull(),
});

// 15. credit_transactions (Auditable server-side credit deductions & subscription top-ups)
export const creditTransactions = pgTable('credit_transactions', {
  id: serial('id').primaryKey(),
  userUid: text('user_uid')
    .references(() => profiles.uid, { onDelete: 'cascade' })
    .notNull(),
  operationType: text('operation_type').notNull(),
  creditsDelta: integer('credits_delta').notNull(), // negative for deductions, positive for Stripe credits
  balanceAfter: integer('balance_after').notNull(),
  projectId: integer('project_id'),
  metadataJson: jsonb('metadata_json'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
}, (table) => [
  index('idx_credit_transactions_user_created').on(table.userUid, table.createdAt),
]);

// ============================================================================
// DISCOVER IDEAS — PHASE D1 RELATIONAL ENTITIES WITH STABLE IDs & RLS POLICIES
// ============================================================================

// 16. discover_preferences (Per-user niche, audience, region/language, goals, durations, exclusions)
export const discoverPreferences = pgTable(
  'discover_preferences',
  {
    id: text('id').primaryKey(), // Stable application ID: dpref_<hex>
    userUid: text('user_uid')
      .references(() => profiles.uid, { onDelete: 'cascade' })
      .notNull()
      .unique(),
    primaryNiche: text('primary_niche').notNull(),
    subnichesJson: jsonb('subniches_json').$type<string[]>().default([]).notNull(),
    audience: text('audience').notNull(),
    region: text('region').default('US').notNull(),
    language: text('language').default('en').notNull(),
    preferredPlatformsJson: jsonb('preferred_platforms_json')
      .$type<string[]>()
      .default(['YouTube Shorts', 'YouTube'])
      .notNull(),
    contentGoal: text('content_goal').default('educate').notNull(), // educate | entertain | promote | grow_audience
    tone: text('tone').default('Clear explanations without hype').notNull(),
    shortFormDurationSec: integer('short_form_duration_sec').default(45).notNull(),
    longFormDurationSec: integer('long_form_duration_sec').default(360).notNull(),
    topicsToAvoidJson: jsonb('topics_to_avoid_json').$type<string[]>().default([]).notNull(),
    preferenceFingerprint: text('preference_fingerprint').notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    index('idx_discover_preferences_user_uid').on(table.userUid),
    pgPolicy('discover_preferences_owner_rls', {
      for: 'all',
      to: 'public',
      using: sql`user_uid = current_setting('app.current_user_uid', true)`,
      withCheck: sql`user_uid = current_setting('app.current_user_uid', true)`,
    }),
  ]
);

// 17. discover_idea_batches (Groups of generated or demo idea proposals tied to a preference fingerprint)
export const discoverIdeaBatches = pgTable(
  'discover_idea_batches',
  {
    id: text('id').primaryKey(), // Stable application ID: dbatch_<hex>
    userUid: text('user_uid')
      .references(() => profiles.uid, { onDelete: 'cascade' })
      .notNull(),
    formatType: text('format_type').default('short_form').notNull(), // short_form | long_form
    preferenceFingerprint: text('preference_fingerprint').notNull(),
    status: text('status').default('active').notNull(), // active | invalidated | archived
    isDemo: boolean('is_demo').default(true).notNull(),
    evidenceFreshnessLabel: text('evidence_freshness_label').default('demo_content').notNull(),
    evidenceCheckedAt: timestamp('evidence_checked_at'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    index('idx_discover_batches_user_format_created').on(
      table.userUid,
      table.formatType,
      table.createdAt
    ),
    pgPolicy('discover_idea_batches_owner_rls', {
      for: 'all',
      to: 'public',
      using: sql`user_uid = current_setting('app.current_user_uid', true)`,
      withCheck: sql`user_uid = current_setting('app.current_user_uid', true)`,
    }),
  ]
);

// 18. discover_evidence_references (Permitted normalized external evidence records — reusable public cache or user-scoped)
export const discoverEvidenceReferences = pgTable(
  'discover_evidence_references',
  {
    id: text('id').primaryKey(), // Stable application ID: devid_<hex>
    userUid: text('user_uid').references(() => profiles.uid, { onDelete: 'cascade' }), // NULL for shared public evidence cache in D2+
    provider: text('provider').notNull(), // demo | youtube_data_api
    queryType: text('query_type').default('demo').notNull(), // demo | most_popular_chart | niche_search
    queryKey: text('query_key').default('').notNull(), // Shared public cache key (never contains private user preferences)
    sourceUrl: text('source_url'),
    sourceIdentifier: text('source_identifier').notNull(),
    titleOrTopic: text('title_or_topic').notNull(),
    publishedAt: timestamp('published_at'),
    retrievedAt: timestamp('retrieved_at').defaultNow().notNull(),
    region: text('region').default('US').notNull(),
    language: text('language').default('en').notNull(),
    metricsJson: jsonb('metrics_json'), // Provider-supplied metrics ONLY
    assessmentJson: jsonb('assessment_json'), // Application-derived assessments ONLY (strictly separated from provider metrics)
    metricObservedAt: timestamp('metric_observed_at'),
    expiresAt: timestamp('expires_at'),
    retentionPurgeAt: timestamp('retention_purge_at'), // Hard ceiling <= 30 days per YouTube API Services Developer Policies
    isDemo: boolean('is_demo').default(true).notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    index('idx_discover_evidence_provider_region').on(
      table.provider,
      table.region,
      table.language
    ),
    index('idx_discover_evidence_query_key').on(table.queryKey, table.expiresAt),
    index('idx_discover_evidence_expires').on(table.expiresAt),
    index('idx_discover_evidence_retention_purge').on(table.retentionPurgeAt),
    pgPolicy('discover_evidence_references_rls', {
      for: 'all',
      to: 'public',
      using: sql`user_uid IS NULL OR user_uid = current_setting('app.current_user_uid', true)`,
      withCheck: sql`user_uid IS NULL OR user_uid = current_setting('app.current_user_uid', true)`,
    }),
  ]
);

// 18b. discover_evidence_cache_runs (Reusable public query cache metadata — strictly zero private user fields)
export const discoverEvidenceCacheRuns = pgTable(
  'discover_evidence_cache_runs',
  {
    id: text('id').primaryKey(), // Stable application ID: dcache_<hex>
    cacheKey: text('cache_key').notNull(),
    provider: text('provider').notNull(), // youtube_data_api
    queryType: text('query_type').notNull(), // most_popular_chart | niche_search
    region: text('region').default('US').notNull(),
    language: text('language').default('en').notNull(),
    categoryId: text('category_id'),
    normalizedQuery: text('normalized_query'),
    status: text('status').default('ok').notNull(), // ok | partial | quota_exhausted | unconfigured | error
    itemCount: integer('item_count').default(0).notNull(),
    etag: text('etag'),
    errorCode: text('error_code'),
    errorMessage: text('error_message'),
    retrievedAt: timestamp('retrieved_at').defaultNow().notNull(),
    expiresAt: timestamp('expires_at').notNull(),
    retentionPurgeAt: timestamp('retention_purge_at').notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('uq_discover_evidence_cache_key').on(table.cacheKey),
    index('idx_discover_cache_expires').on(table.expiresAt),
    index('idx_discover_cache_retention').on(table.retentionPurgeAt),
    pgPolicy('discover_evidence_cache_runs_rls', {
      for: 'all',
      to: 'public',
      using: sql`coalesce(current_setting('app.current_user_uid', true), '') <> ''`,
      withCheck: sql`coalesce(current_setting('app.current_user_uid', true), '') <> ''`,
    }),
  ]
);

// 18c. discover_evidence_observations (Comparable public metric snapshots for honest growth evaluation, purged <= 14 days)
export const discoverEvidenceObservations = pgTable(
  'discover_evidence_observations',
  {
    id: text('id').primaryKey(), // Stable application ID: dobs_<hex>
    provider: text('provider').notNull(), // youtube_data_api
    sourceIdentifier: text('source_identifier').notNull(), // Validated YouTube 11-char videoId
    region: text('region').default('US').notNull(),
    viewCount: integer('view_count'),
    likeCount: integer('like_count'),
    commentCount: integer('comment_count'),
    observedAt: timestamp('observed_at').defaultNow().notNull(),
    retentionPurgeAt: timestamp('retention_purge_at').notNull(),
  },
  (table) => [
    index('idx_discover_obs_provider_source_time').on(
      table.provider,
      table.sourceIdentifier,
      table.observedAt
    ),
    index('idx_discover_obs_retention').on(table.retentionPurgeAt),
    pgPolicy('discover_evidence_observations_rls', {
      for: 'all',
      to: 'public',
      using: sql`coalesce(current_setting('app.current_user_uid', true), '') <> ''`,
      withCheck: sql`coalesce(current_setting('app.current_user_uid', true), '') <> ''`,
    }),
  ]
);

// 19. discover_idea_proposals (Individual short-form & long-form idea cards with outline, prompt, and evidence status)
export const discoverIdeaProposals = pgTable(
  'discover_idea_proposals',
  {
    id: text('id').primaryKey(), // Stable application ID: didea_<hex>
    batchId: text('batch_id')
      .references(() => discoverIdeaBatches.id, { onDelete: 'cascade' })
      .notNull(),
    userUid: text('user_uid')
      .references(() => profiles.uid, { onDelete: 'cascade' })
      .notNull(),
    formatType: text('format_type').default('short_form').notNull(), // short_form | long_form
    status: text('status').default('active').notNull(), // active | saved | dismissed | replaced | used | invalidated
    isDemo: boolean('is_demo').default(true).notNull(),
    title: text('title').notNull(),
    openingHook: text('opening_hook').notNull(),
    originalAngle: text('original_angle').notNull(),
    audienceFit: text('audience_fit').notNull(),
    suggestedDurationSec: integer('suggested_duration_sec').default(45).notNull(),
    contentGoal: text('content_goal').default('educate').notNull(),
    niche: text('niche').notNull(),
    region: text('region').default('US').notNull(),
    language: text('language').default('en').notNull(),
    videoPrompt: text('video_prompt').notNull(),
    outlineJson: jsonb('outline_json').$type<string[]>().default([]).notNull(),
    longFormMetaJson: jsonb('long_form_meta_json'),
    evidenceIdsJson: jsonb('evidence_ids_json').$type<string[]>().default([]).notNull(),
    evidenceStatus: text('evidence_status').default('demo_content').notNull(), // demo_content | popular_now | emerging_topic | niche_inspiration | evergreen
    evidenceNote: text('evidence_note').default('').notNull(),
    evidenceCheckedAt: timestamp('evidence_checked_at'),
    preferenceFingerprint: text('preference_fingerprint').notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    index('idx_discover_proposals_user_format_status').on(
      table.userUid,
      table.formatType,
      table.status
    ),
    index('idx_discover_proposals_batch').on(table.batchId),
    pgPolicy('discover_idea_proposals_owner_rls', {
      for: 'all',
      to: 'public',
      using: sql`user_uid = current_setting('app.current_user_uid', true)`,
      withCheck: sql`user_uid = current_setting('app.current_user_uid', true)`,
    }),
  ]
);

// 20. discover_idea_feedback (User signals: more_like_this, not_interested, already_covered, too_similar, avoid_topic)
export const discoverIdeaFeedback = pgTable(
  'discover_idea_feedback',
  {
    id: text('id').primaryKey(), // Stable application ID: dfb_<hex>
    userUid: text('user_uid')
      .references(() => profiles.uid, { onDelete: 'cascade' })
      .notNull(),
    ideaId: text('idea_id')
      .references(() => discoverIdeaProposals.id, { onDelete: 'cascade' })
      .notNull(),
    feedbackType: text('feedback_type').notNull(), // more_like_this | not_interested | already_covered | too_similar | avoid_topic
    topicNote: text('topic_note'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    index('idx_discover_feedback_user_created').on(table.userUid, table.createdAt),
    pgPolicy('discover_idea_feedback_owner_rls', {
      for: 'all',
      to: 'public',
      using: sql`user_uid = current_setting('app.current_user_uid', true)`,
      withCheck: sql`user_uid = current_setting('app.current_user_uid', true)`,
    }),
  ]
);

// 21. discover_saved_ideas (Private bookmarks preserved independently when user preferences change)
export const discoverSavedIdeas = pgTable(
  'discover_saved_ideas',
  {
    id: text('id').primaryKey(), // Stable application ID: dsave_<hex>
    userUid: text('user_uid')
      .references(() => profiles.uid, { onDelete: 'cascade' })
      .notNull(),
    ideaId: text('idea_id')
      .references(() => discoverIdeaProposals.id, { onDelete: 'cascade' })
      .notNull(),
    snapshotJson: jsonb('snapshot_json').notNull(),
    editedPrompt: text('edited_prompt'),
    notes: text('notes'),
    status: text('status').default('saved').notNull(), // saved | used
    savedAt: timestamp('saved_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('uq_discover_saved_user_idea').on(table.userUid, table.ideaId),
    index('idx_discover_saved_user_saved_at').on(table.userUid, table.savedAt),
    pgPolicy('discover_saved_ideas_owner_rls', {
      for: 'all',
      to: 'public',
      using: sql`user_uid = current_setting('app.current_user_uid', true)`,
      withCheck: sql`user_uid = current_setting('app.current_user_uid', true)`,
    }),
  ]
);

// 22. discover_project_links (Traceable provenance linking an accepted discovery idea to a studio video project)
export const discoverProjectLinks = pgTable(
  'discover_project_links',
  {
    id: text('id').primaryKey(), // Stable application ID: dlink_<hex>
    userUid: text('user_uid')
      .references(() => profiles.uid, { onDelete: 'cascade' })
      .notNull(),
    ideaId: text('idea_id')
      .references(() => discoverIdeaProposals.id, { onDelete: 'cascade' })
      .notNull(),
    savedIdeaId: text('saved_idea_id').references(() => discoverSavedIdeas.id, {
      onDelete: 'set null',
    }),
    projectId: integer('project_id').references(() => projects.id, { onDelete: 'set null' }),
    editedPrompt: text('edited_prompt').notNull(),
    evidenceSnapshotJson: jsonb('evidence_snapshot_json'),
    provenanceJson: jsonb('provenance_json'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    index('idx_discover_project_links_user_created').on(table.userUid, table.createdAt),
    index('idx_discover_project_links_project').on(table.projectId),
    pgPolicy('discover_project_links_owner_rls', {
      for: 'all',
      to: 'public',
      using: sql`user_uid = current_setting('app.current_user_uid', true)`,
      withCheck: sql`user_uid = current_setting('app.current_user_uid', true)`,
    }),
  ]
);

// 23. discover_product_events (Private internal workflow events — NOT proof of public video performance)
export const discoverProductEvents = pgTable(
  'discover_product_events',
  {
    id: text('id').primaryKey(), // Stable application ID: devent_<hex>
    userUid: text('user_uid')
      .references(() => profiles.uid, { onDelete: 'cascade' })
      .notNull(),
    eventType: text('event_type').notNull(), // idea_viewed | idea_saved | idea_dismissed | idea_used | project_completed
    ideaId: text('idea_id').references(() => discoverIdeaProposals.id, { onDelete: 'set null' }),
    projectId: integer('project_id').references(() => projects.id, { onDelete: 'set null' }),
    formatType: text('format_type'), // short_form | long_form
    evidenceStatus: text('evidence_status'),
    metadataJson: jsonb('metadata_json'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    index('idx_discover_events_user_type_created').on(
      table.userUid,
      table.eventType,
      table.createdAt
    ),
    index('idx_discover_events_user_idea').on(table.userUid, table.ideaId),
    pgPolicy('discover_product_events_owner_rls', {
      for: 'all',
      to: 'public',
      using: sql`user_uid = current_setting('app.current_user_uid', true)`,
      withCheck: sql`user_uid = current_setting('app.current_user_uid', true)`,
    }),
  ]
);

// 24. Studio workflow tables (versions/reviews/creative controls/presets/observability)
export const studioBrandKits = pgTable(
  'studio_brand_kits',
  {
    id: serial('id').primaryKey(),
    userUid: text('user_uid')
      .references(() => profiles.uid, { onDelete: 'cascade' })
      .notNull(),
    name: text('name').notNull(),
    brandKitJson: jsonb('brand_kit_json').notNull(),
    isDefault: boolean('is_default').default(false).notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    index('idx_studio_brand_kits_user').on(table.userUid),
  ]
);

export const studioStyleReferences = pgTable(
  'studio_style_references',
  {
    id: serial('id').primaryKey(),
    userUid: text('user_uid')
      .references(() => profiles.uid, { onDelete: 'cascade' })
      .notNull(),
    name: text('name').notNull(),
    description: text('description').default('').notNull(),
    referenceImageUrl: text('reference_image_url'),
    visualStylePrompt: text('visual_style_prompt').default('').notNull(),
    colorPaletteJson: jsonb('color_palette_json'),
    isDefault: boolean('is_default').default(false).notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    index('idx_studio_style_references_user').on(table.userUid),
  ]
);

export const studioVoicePresets = pgTable(
  'studio_voice_presets',
  {
    id: serial('id').primaryKey(),
    userUid: text('user_uid')
      .references(() => profiles.uid, { onDelete: 'cascade' })
      .notNull(),
    name: text('name').notNull(),
    voiceName: text('voice_name').notNull(),
    stylePrompt: text('style_prompt').default('').notNull(),
    voiceProfileJson: jsonb('voice_profile_json'),
    isDefault: boolean('is_default').default(false).notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    index('idx_studio_voice_presets_user').on(table.userUid),
  ]
);

export const publishingPresets = pgTable(
  'publishing_presets',
  {
    id: serial('id').primaryKey(),
    userUid: text('user_uid')
      .references(() => profiles.uid, { onDelete: 'cascade' })
      .notNull(),
    name: text('name').notNull(),
    platform: text('platform').notNull(),
    aspectRatio: text('aspect_ratio').notNull(),
    resolution: text('resolution').notNull(),
    captionsEnabled: boolean('captions_enabled').default(true).notNull(),
    captionStyle: text('caption_style').default('kinetic_bold').notNull(),
    thumbnailStrategy: text('thumbnail_strategy').default('lead_frame').notNull(),
    metadataTemplateJson: jsonb('metadata_template_json'),
    complianceChecklistJson: jsonb('compliance_checklist_json'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    index('idx_publishing_presets_user').on(table.userUid),
  ]
);

export const reviewItems = pgTable(
  'review_items',
  {
    id: serial('id').primaryKey(),
    projectId: integer('project_id')
      .references(() => projects.id, { onDelete: 'cascade' })
      .notNull(),
    targetType: text('target_type').notNull(), // script | scene | final_cut
    targetId: integer('target_id'),
    status: text('status').default('pending_review').notNull(), // pending_review | approved | changes_requested | rejected
    submittedByUid: text('submitted_by_uid').notNull(),
    decidedByUid: text('decided_by_uid'),
    decisionNote: text('decision_note'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    index('idx_review_items_project_target').on(table.projectId, table.targetType, table.targetId),
    index('idx_review_items_project_status').on(table.projectId, table.status),
  ]
);

export const reviewComments = pgTable(
  'review_comments',
  {
    id: serial('id').primaryKey(),
    projectId: integer('project_id')
      .references(() => projects.id, { onDelete: 'cascade' })
      .notNull(),
    reviewItemId: integer('review_item_id').references(() => reviewItems.id, {
      onDelete: 'cascade',
    }),
    targetType: text('target_type').notNull(),
    targetId: integer('target_id'),
    authorUid: text('author_uid').notNull(),
    body: text('body').notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    index('idx_review_comments_project_created').on(table.projectId, table.createdAt),
  ]
);

export const reviewAuditEvents = pgTable(
  'review_audit_events',
  {
    id: serial('id').primaryKey(),
    projectId: integer('project_id')
      .references(() => projects.id, { onDelete: 'cascade' })
      .notNull(),
    reviewItemId: integer('review_item_id').references(() => reviewItems.id, {
      onDelete: 'cascade',
    }),
    targetType: text('target_type').notNull(),
    targetId: integer('target_id'),
    actorUid: text('actor_uid').notNull(),
    action: text('action').notNull(),
    fromStatus: text('from_status'),
    toStatus: text('to_status'),
    note: text('note'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    index('idx_review_audit_project_created').on(table.projectId, table.createdAt),
  ]
);

export const observabilityEvents = pgTable(
  'observability_events',
  {
    id: serial('id').primaryKey(),
    level: text('level').default('info').notNull(), // info | warn | error
    category: text('category').notNull(),
    message: text('message').notNull(),
    requestId: text('request_id'),
    jobId: text('job_id'),
    projectId: integer('project_id').references(() => projects.id, { onDelete: 'set null' }),
    userUid: text('user_uid').references(() => profiles.uid, { onDelete: 'set null' }),
    latencyMs: integer('latency_ms'),
    success: boolean('success').default(true).notNull(),
    errorCode: text('error_code'),
    metadataJson: jsonb('metadata_json'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    index('idx_observability_events_user_created').on(table.userUid, table.createdAt),
    index('idx_observability_events_category_created').on(table.category, table.createdAt),
    index('idx_observability_events_project_created').on(table.projectId, table.createdAt),
  ]
);

// Relations
export const profilesRelations = relations(profiles, ({ many, one }) => ({
  projects: many(projects),
  assets: many(assets),
  settings: one(userSettings, {
    fields: [profiles.uid],
    references: [userSettings.userUid],
  }),
  discoverPreference: one(discoverPreferences, {
    fields: [profiles.uid],
    references: [discoverPreferences.userUid],
  }),
}));

export const projectsRelations = relations(projects, ({ one, many }) => ({
  owner: one(profiles, {
    fields: [projects.userUid],
    references: [profiles.uid],
  }),
  scenes: many(scenes),
  scripts: many(scripts),
  storyboards: many(storyboards),
  jobs: many(generationJobs),
  agentRuns: many(agentRuns),
  renders: many(renderJobs),
  publications: many(publishingJobs),
}));
