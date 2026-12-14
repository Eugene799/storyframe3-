import { relations } from 'drizzle-orm';
import {
  pgTable,
  serial,
  text,
  integer,
  timestamp,
  boolean,
  jsonb,
  doublePrecision,
  index,
} from 'drizzle-orm/pg-core';
import type { RenderJobInput } from '../lib/render-job-input.ts';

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
  composioConnectionsJson: jsonb('composio_connections_json'),
  brandKitJson: jsonb('brand_kit_json'),
  voiceProfileJson: jsonb('voice_profile_json'),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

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
  status: text('status').default('completed').notNull(), // queued | planning | generating_assets | generating_video | generating_audio | assembling | ready_to_render | needs_attention | rendering | quality_check | completed | failed | cancelled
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
  captionCuesJson: jsonb('caption_cues_json').$type<
    Array<{ index: number; text: string; startSec: number; endSec: number }>
  >(),
  imageUrl: text('image_url'),
  videoClipUrl: text('video_clip_url'),
  audioClipUrl: text('audio_clip_url'),
  // Storage object keys are stable; signed URLs are generated fresh on every load.
  imageObjectKey: text('image_object_key'),
  videoObjectKey: text('video_object_key'),
  audioObjectKey: text('audio_object_key'),
  voiceName: text('voice_name').default('Kore').notNull(),
  status: text('status').default('completed').notNull(), // queued | generating | completed | needs_attention | failed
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
  projectId: integer('project_id').references(() => projects.id, { onDelete: 'cascade' }),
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
  status: text('status').default('queued').notNull(), // queued | rendering | completed | failed | cancelled
  progress: integer('progress').default(0).notNull(),
  inputJson: jsonb('input_json').$type<RenderJobInput | null>(),
  resultJson: jsonb('result_json'),
  attempts: integer('attempts').default(0).notNull(),
  maxAttempts: integer('max_attempts').default(3).notNull(),
  leaseExpiresAt: timestamp('lease_expires_at'),
  startedAt: timestamp('started_at'),
  completedAt: timestamp('completed_at'),
  sceneCacheHits: integer('scene_cache_hits').default(0).notNull(),
  sceneCacheMisses: integer('scene_cache_misses').default(0).notNull(),
  creditsRefunded: boolean('credits_refunded').default(false).notNull(),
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
  index('idx_render_jobs_status_created').on(table.status, table.createdAt),
]);

// 12b. scene_render_cache (durable per-scene MP4 segments reused across renders)
export const sceneRenderCache = pgTable('scene_render_cache', {
  cacheKey: text('cache_key').primaryKey(),
  projectId: integer('project_id').notNull(),
  sceneNumber: integer('scene_number').notNull(),
  objectKey: text('object_key').notNull(),
  durationSec: integer('duration_sec').notNull(),
  width: integer('width').notNull(),
  height: integer('height').notNull(),
  fps: integer('fps').notNull(),
  fileSizeBytes: integer('file_size_bytes').notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  lastUsedAt: timestamp('last_used_at').defaultNow().notNull(),
}, (table) => [
  index('idx_scene_render_cache_project').on(table.projectId),
  index('idx_scene_render_cache_last_used').on(table.lastUsedAt),
]);

// 13. publishing_jobs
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
  subtitlesSrt: text('subtitles_srt').default('').notNull(),
  privacyStatus: text('privacy_status').default('private').notNull(), // public | unlisted | private
  scheduledAt: timestamp('scheduled_at'),
  publishedUrl: text('published_url'),
  status: text('status').default('ready_for_export').notNull(), // draft | blocked_render | ready_for_export | uploading | scheduled | published | blocked_oauth | failed
  idempotencyKey: text('idempotency_key'),
  errorMessage: text('error_message'),
  viewsCount: integer('views_count').default(0).notNull(),
  likesCount: integer('likes_count').default(0).notNull(),
  retentionPct: doublePrecision('retention_pct').default(0).notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
}, (table) => [
  index('idx_publishing_jobs_user_created').on(table.userUid, table.createdAt),
  index('idx_publishing_jobs_user_idempotency').on(table.userUid, table.idempotencyKey),
  index('idx_publishing_jobs_status_scheduled').on(table.status, table.scheduledAt),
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

// Relations
export const profilesRelations = relations(profiles, ({ many, one }) => ({
  projects: many(projects),
  assets: many(assets),
  settings: one(userSettings, {
    fields: [profiles.uid],
    references: [userSettings.userUid],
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
