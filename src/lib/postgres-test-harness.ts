import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';

const SCHEMA_SQL = `
CREATE TABLE profiles (
  id serial PRIMARY KEY,
  uid text NOT NULL UNIQUE,
  email text NOT NULL,
  display_name text DEFAULT 'Studio Director',
  avatar_url text DEFAULT '/assets/images/avatar_director_profile_1796698008123.jpg',
  role text DEFAULT 'director' NOT NULL,
  plan_tier text DEFAULT 'studio_pro' NOT NULL,
  credits_remaining integer DEFAULT 2500 NOT NULL,
  created_at timestamp DEFAULT now() NOT NULL,
  updated_at timestamp DEFAULT now() NOT NULL
);

CREATE TABLE user_settings (
  id serial PRIMARY KEY,
  user_uid text NOT NULL UNIQUE REFERENCES profiles(uid) ON DELETE CASCADE,
  default_quality_tier text DEFAULT 'standard' NOT NULL,
  default_aspect_ratio text DEFAULT '16:9' NOT NULL,
  max_budget_per_project_usd double precision DEFAULT 15.0 NOT NULL,
  max_concurrency integer DEFAULT 4 NOT NULL,
  preferred_text_provider text DEFAULT 'auto' NOT NULL,
  preferred_image_provider text DEFAULT 'auto' NOT NULL,
  preferred_video_provider text DEFAULT 'auto' NOT NULL,
  preferred_voice_provider text DEFAULT 'auto' NOT NULL,
  email_notifications boolean DEFAULT true NOT NULL,
  encrypted_youtube_token text,
  youtube_channel_title text,
  brand_kit_json jsonb,
  voice_profile_json jsonb,
  updated_at timestamp DEFAULT now() NOT NULL
);

CREATE TABLE projects (
  id serial PRIMARY KEY,
  user_uid text NOT NULL REFERENCES profiles(uid) ON DELETE CASCADE,
  title text NOT NULL,
  description text DEFAULT '' NOT NULL,
  format_type text DEFAULT 'short_form' NOT NULL,
  generation_mode text DEFAULT 'text_to_video' NOT NULL,
  target_duration_sec integer DEFAULT 60 NOT NULL,
  aspect_ratio text DEFAULT '9:16' NOT NULL,
  visual_style text DEFAULT 'Cinematic Documentary' NOT NULL,
  quality_tier text DEFAULT 'standard' NOT NULL,
  target_platform text DEFAULT 'YouTube Shorts' NOT NULL,
  status text DEFAULT 'completed' NOT NULL,
  progress integer DEFAULT 100 NOT NULL,
  creative_brief_json jsonb,
  timeline_state_json jsonb,
  estimated_cost_usd double precision DEFAULT 0.45 NOT NULL,
  actual_cost_usd double precision DEFAULT 0.42 NOT NULL,
  thumbnail_url text,
  final_video_url text,
  is_shared boolean DEFAULT false NOT NULL,
  created_at timestamp DEFAULT now() NOT NULL,
  updated_at timestamp DEFAULT now() NOT NULL
);

CREATE TABLE project_versions (
  id serial PRIMARY KEY,
  project_id integer NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  version_number integer NOT NULL,
  label text NOT NULL,
  snapshot_json jsonb NOT NULL,
  created_at timestamp DEFAULT now() NOT NULL
);

CREATE TABLE scripts (
  id serial PRIMARY KEY,
  project_id integer NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  hook_text text NOT NULL,
  full_narration text NOT NULL,
  call_to_action text NOT NULL,
  estimated_duration_sec integer NOT NULL,
  chapters_json jsonb,
  alternative_hooks_json jsonb,
  created_at timestamp DEFAULT now() NOT NULL
);

CREATE TABLE storyboards (
  id serial PRIMARY KEY,
  project_id integer NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  style_guide text NOT NULL,
  character_bible_json jsonb NOT NULL,
  continuity_rules text NOT NULL,
  total_scenes integer NOT NULL,
  created_at timestamp DEFAULT now() NOT NULL
);

CREATE TABLE scenes (
  id serial PRIMARY KEY,
  project_id integer NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  storyboard_id integer,
  scene_number integer NOT NULL,
  chapter_title text DEFAULT 'Act I' NOT NULL,
  title text NOT NULL,
  narration_text text NOT NULL,
  visual_description text NOT NULL,
  image_prompt text NOT NULL,
  video_prompt text NOT NULL,
  camera_movement text DEFAULT 'Slow Dolly In' NOT NULL,
  lighting_notes text DEFAULT 'Volumetric natural contrast' NOT NULL,
  transition_type text DEFAULT 'Cross Dissolve' NOT NULL,
  duration_sec integer DEFAULT 6 NOT NULL,
  trim_start_sec double precision DEFAULT 0 NOT NULL,
  trim_end_sec double precision DEFAULT 6 NOT NULL,
  text_overlay text DEFAULT '' NOT NULL,
  caption_cues_json jsonb,
  image_url text,
  video_clip_url text,
  audio_clip_url text,
  voice_name text DEFAULT 'Kore' NOT NULL,
  status text DEFAULT 'completed' NOT NULL,
  qa_score integer DEFAULT 96 NOT NULL,
  qa_notes text DEFAULT 'Visual continuity and sync verified.' NOT NULL,
  retry_count integer DEFAULT 0 NOT NULL,
  error_message text,
  provider_used text DEFAULT 'gemini' NOT NULL,
  created_at timestamp DEFAULT now() NOT NULL,
  updated_at timestamp DEFAULT now() NOT NULL
);

CREATE TABLE assets (
  id serial PRIMARY KEY,
  user_uid text NOT NULL REFERENCES profiles(uid) ON DELETE CASCADE,
  project_id integer,
  scene_id integer,
  title text NOT NULL,
  asset_type text NOT NULL,
  storage_provider text DEFAULT 'cloudflare_r2' NOT NULL,
  object_key text NOT NULL,
  media_url text NOT NULL,
  mime_type text DEFAULT 'image/jpeg' NOT NULL,
  aspect_ratio text DEFAULT '16:9' NOT NULL,
  duration_sec double precision,
  size_bytes integer DEFAULT 245000 NOT NULL,
  prompt_used text,
  provider_name text DEFAULT 'gemini' NOT NULL,
  metadata_json jsonb,
  created_at timestamp DEFAULT now() NOT NULL
);

CREATE UNIQUE INDEX uq_assets_provider_task_output
  ON assets (user_uid, provider_name, object_key)
  WHERE provider_name IN ('videogen', 'everypixel_video')
    AND object_key LIKE 'vault/%/videos/%';

CREATE TABLE generation_jobs (
  id serial PRIMARY KEY,
  user_uid text NOT NULL REFERENCES profiles(uid) ON DELETE CASCADE,
  project_id integer NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  stage text NOT NULL,
  status text NOT NULL,
  progress integer DEFAULT 0 NOT NULL,
  provider_name text DEFAULT 'gemini' NOT NULL,
  model_name text DEFAULT 'gemini-4-hydrogen' NOT NULL,
  retry_count integer DEFAULT 0 NOT NULL,
  estimated_cost_usd double precision DEFAULT 0.05 NOT NULL,
  actual_cost_usd double precision DEFAULT 0.05 NOT NULL,
  duration_ms integer DEFAULT 1200 NOT NULL,
  checkpoint_json jsonb,
  input_meta_json jsonb,
  output_meta_json jsonb,
  error_info text,
  created_at timestamp DEFAULT now() NOT NULL,
  updated_at timestamp DEFAULT now() NOT NULL
);

CREATE TABLE agent_runs (
  id serial PRIMARY KEY,
  project_id integer NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  job_id integer,
  agent_number integer NOT NULL,
  agent_name text NOT NULL,
  responsibility text NOT NULL,
  status text DEFAULT 'completed' NOT NULL,
  provider_used text DEFAULT 'gemini' NOT NULL,
  model_used text DEFAULT 'gemini-4-hydrogen' NOT NULL,
  latency_ms integer DEFAULT 840 NOT NULL,
  input_summary text NOT NULL,
  output_summary text NOT NULL,
  structured_output_json jsonb,
  created_at timestamp DEFAULT now() NOT NULL
);

CREATE TABLE provider_usage (
  id serial PRIMARY KEY,
  user_uid text NOT NULL REFERENCES profiles(uid) ON DELETE CASCADE,
  provider_name text NOT NULL,
  task_type text NOT NULL,
  model_name text NOT NULL,
  units_consumed double precision DEFAULT 1 NOT NULL,
  cost_usd double precision DEFAULT 0.02 NOT NULL,
  latency_ms integer DEFAULT 650 NOT NULL,
  success boolean DEFAULT true NOT NULL,
  error_message text,
  created_at timestamp DEFAULT now() NOT NULL
);

CREATE TABLE render_jobs (
  id serial PRIMARY KEY,
  user_uid text NOT NULL REFERENCES profiles(uid) ON DELETE CASCADE,
  project_id integer NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  render_provider text DEFAULT 'storyframe_compositor' NOT NULL,
  external_render_id text,
  resolution text DEFAULT '1080p' NOT NULL,
  aspect_ratio text DEFAULT '16:9' NOT NULL,
  format text DEFAULT 'mp4' NOT NULL,
  status text DEFAULT 'completed' NOT NULL,
  progress integer DEFAULT 100 NOT NULL,
  output_url text,
  r2_object_key text,
  duration_sec integer DEFAULT 60 NOT NULL,
  file_size_bytes integer,
  video_codec text,
  error_info text,
  created_at timestamp DEFAULT now() NOT NULL,
  updated_at timestamp DEFAULT now() NOT NULL
);

CREATE TABLE publishing_jobs (
  id serial PRIMARY KEY,
  user_uid text NOT NULL REFERENCES profiles(uid) ON DELETE CASCADE,
  project_id integer NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  platform text DEFAULT 'YouTube' NOT NULL,
  title text NOT NULL,
  description text NOT NULL,
  tags_json jsonb,
  privacy_status text DEFAULT 'private' NOT NULL,
  scheduled_at timestamp,
  published_url text,
  status text DEFAULT 'ready_for_export' NOT NULL,
  idempotency_key text,
  error_message text,
  views_count integer DEFAULT 0 NOT NULL,
  likes_count integer DEFAULT 0 NOT NULL,
  retention_pct double precision DEFAULT 0 NOT NULL,
  created_at timestamp DEFAULT now() NOT NULL
);

CREATE TABLE publish_submission_claims (
  id serial PRIMARY KEY,
  user_uid text NOT NULL REFERENCES profiles(uid) ON DELETE CASCADE,
  project_id integer NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  platform text NOT NULL,
  idempotency_key text NOT NULL,
  status text DEFAULT 'submitting' NOT NULL,
  post_id text,
  published_url text,
  error_message text,
  created_at timestamp DEFAULT now() NOT NULL,
  updated_at timestamp DEFAULT now() NOT NULL,
  CONSTRAINT uq_publish_submission_claims_user_key UNIQUE (user_uid, idempotency_key)
);
CREATE INDEX idx_publish_submission_claims_status_created
  ON publish_submission_claims (status, created_at);

CREATE TABLE credit_transactions (
  id serial PRIMARY KEY,
  user_uid text NOT NULL REFERENCES profiles(uid) ON DELETE CASCADE,
  operation_type text NOT NULL,
  credits_delta integer NOT NULL,
  balance_after integer NOT NULL,
  project_id integer,
  metadata_json jsonb,
  created_at timestamp DEFAULT now() NOT NULL
);

CREATE TABLE stripe_webhook_events (
  id serial PRIMARY KEY,
  event_id text NOT NULL UNIQUE,
  event_type text NOT NULL,
  user_uid text REFERENCES profiles(uid) ON DELETE CASCADE,
  plan_id text,
  credits_delta integer DEFAULT 0 NOT NULL,
  processed_at timestamp DEFAULT now() NOT NULL
);

CREATE TABLE oauth_state_nonces (
  nonce text PRIMARY KEY,
  provider text NOT NULL,
  expires_at timestamp NOT NULL,
  consumed_at timestamp DEFAULT now() NOT NULL
);
CREATE INDEX idx_oauth_state_nonces_expires ON oauth_state_nonces (provider, expires_at);

CREATE TABLE studio_brand_kits (
  id serial PRIMARY KEY,
  user_uid text NOT NULL REFERENCES profiles(uid) ON DELETE CASCADE,
  name text NOT NULL,
  brand_kit_json jsonb NOT NULL,
  is_default boolean DEFAULT false NOT NULL,
  created_at timestamp DEFAULT now() NOT NULL,
  updated_at timestamp DEFAULT now() NOT NULL
);

CREATE TABLE studio_style_references (
  id serial PRIMARY KEY,
  user_uid text NOT NULL REFERENCES profiles(uid) ON DELETE CASCADE,
  name text NOT NULL,
  description text DEFAULT '' NOT NULL,
  reference_image_url text,
  visual_style_prompt text DEFAULT '' NOT NULL,
  color_palette_json jsonb,
  is_default boolean DEFAULT false NOT NULL,
  created_at timestamp DEFAULT now() NOT NULL,
  updated_at timestamp DEFAULT now() NOT NULL
);

CREATE TABLE studio_voice_presets (
  id serial PRIMARY KEY,
  user_uid text NOT NULL REFERENCES profiles(uid) ON DELETE CASCADE,
  name text NOT NULL,
  voice_name text NOT NULL,
  style_prompt text DEFAULT '' NOT NULL,
  voice_profile_json jsonb,
  is_default boolean DEFAULT false NOT NULL,
  created_at timestamp DEFAULT now() NOT NULL,
  updated_at timestamp DEFAULT now() NOT NULL
);

CREATE TABLE publishing_presets (
  id serial PRIMARY KEY,
  user_uid text NOT NULL REFERENCES profiles(uid) ON DELETE CASCADE,
  name text NOT NULL,
  platform text NOT NULL,
  aspect_ratio text NOT NULL,
  resolution text NOT NULL,
  captions_enabled boolean DEFAULT true NOT NULL,
  caption_style text DEFAULT 'kinetic_bold' NOT NULL,
  thumbnail_strategy text DEFAULT 'lead_frame' NOT NULL,
  metadata_template_json jsonb,
  compliance_checklist_json jsonb,
  created_at timestamp DEFAULT now() NOT NULL,
  updated_at timestamp DEFAULT now() NOT NULL
);

CREATE TABLE review_items (
  id serial PRIMARY KEY,
  project_id integer NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  target_type text NOT NULL,
  target_id integer,
  status text DEFAULT 'pending_review' NOT NULL,
  submitted_by_uid text NOT NULL,
  decided_by_uid text,
  decision_note text,
  created_at timestamp DEFAULT now() NOT NULL,
  updated_at timestamp DEFAULT now() NOT NULL
);

CREATE TABLE review_comments (
  id serial PRIMARY KEY,
  project_id integer NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  review_item_id integer REFERENCES review_items(id) ON DELETE CASCADE,
  target_type text NOT NULL,
  target_id integer,
  author_uid text NOT NULL,
  body text NOT NULL,
  created_at timestamp DEFAULT now() NOT NULL
);

CREATE TABLE review_audit_events (
  id serial PRIMARY KEY,
  project_id integer NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  review_item_id integer REFERENCES review_items(id) ON DELETE CASCADE,
  target_type text NOT NULL,
  target_id integer,
  actor_uid text NOT NULL,
  action text NOT NULL,
  from_status text,
  to_status text,
  note text,
  created_at timestamp DEFAULT now() NOT NULL
);

CREATE TABLE observability_events (
  id serial PRIMARY KEY,
  level text DEFAULT 'info' NOT NULL,
  category text NOT NULL,
  message text NOT NULL,
  request_id text,
  job_id text,
  project_id integer REFERENCES projects(id) ON DELETE SET NULL,
  user_uid text REFERENCES profiles(uid) ON DELETE SET NULL,
  latency_ms integer,
  success boolean DEFAULT true NOT NULL,
  error_code text,
  metadata_json jsonb,
  created_at timestamp DEFAULT now() NOT NULL
);


CREATE TABLE "discover_evidence_cache_runs" (
	"id" text PRIMARY KEY NOT NULL,
	"cache_key" text NOT NULL,
	"provider" text NOT NULL,
	"query_type" text NOT NULL,
	"region" text DEFAULT 'US' NOT NULL,
	"language" text DEFAULT 'en' NOT NULL,
	"category_id" text,
	"normalized_query" text,
	"status" text DEFAULT 'ok' NOT NULL,
	"item_count" integer DEFAULT 0 NOT NULL,
	"etag" text,
	"error_code" text,
	"error_message" text,
	"retrieved_at" timestamp DEFAULT now() NOT NULL,
	"expires_at" timestamp NOT NULL,
	"retention_purge_at" timestamp NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);

CREATE TABLE "discover_evidence_observations" (
	"id" text PRIMARY KEY NOT NULL,
	"provider" text NOT NULL,
	"source_identifier" text NOT NULL,
	"region" text DEFAULT 'US' NOT NULL,
	"view_count" integer,
	"like_count" integer,
	"comment_count" integer,
	"observed_at" timestamp DEFAULT now() NOT NULL,
	"retention_purge_at" timestamp NOT NULL
);

CREATE TABLE "discover_evidence_references" (
	"id" text PRIMARY KEY NOT NULL,
	"user_uid" text,
	"provider" text NOT NULL,
	"query_type" text DEFAULT 'demo' NOT NULL,
	"query_key" text DEFAULT '' NOT NULL,
	"source_url" text,
	"source_identifier" text NOT NULL,
	"title_or_topic" text NOT NULL,
	"published_at" timestamp,
	"retrieved_at" timestamp DEFAULT now() NOT NULL,
	"region" text DEFAULT 'US' NOT NULL,
	"language" text DEFAULT 'en' NOT NULL,
	"metrics_json" jsonb,
	"assessment_json" jsonb,
	"metric_observed_at" timestamp,
	"expires_at" timestamp,
	"retention_purge_at" timestamp,
	"is_demo" boolean DEFAULT true NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);

CREATE TABLE "discover_idea_batches" (
	"id" text PRIMARY KEY NOT NULL,
	"user_uid" text NOT NULL,
	"format_type" text DEFAULT 'short_form' NOT NULL,
	"preference_fingerprint" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"is_demo" boolean DEFAULT true NOT NULL,
	"evidence_freshness_label" text DEFAULT 'demo_content' NOT NULL,
	"evidence_checked_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL
);

CREATE TABLE "discover_idea_feedback" (
	"id" text PRIMARY KEY NOT NULL,
	"user_uid" text NOT NULL,
	"idea_id" text NOT NULL,
	"feedback_type" text NOT NULL,
	"topic_note" text,
	"created_at" timestamp DEFAULT now() NOT NULL
);

CREATE TABLE "discover_idea_proposals" (
	"id" text PRIMARY KEY NOT NULL,
	"batch_id" text NOT NULL,
	"user_uid" text NOT NULL,
	"format_type" text DEFAULT 'short_form' NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"is_demo" boolean DEFAULT true NOT NULL,
	"title" text NOT NULL,
	"opening_hook" text NOT NULL,
	"original_angle" text NOT NULL,
	"audience_fit" text NOT NULL,
	"suggested_duration_sec" integer DEFAULT 45 NOT NULL,
	"content_goal" text DEFAULT 'educate' NOT NULL,
	"niche" text NOT NULL,
	"region" text DEFAULT 'US' NOT NULL,
	"language" text DEFAULT 'en' NOT NULL,
	"video_prompt" text NOT NULL,
	"outline_json" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"long_form_meta_json" jsonb,
	"evidence_ids_json" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"evidence_status" text DEFAULT 'demo_content' NOT NULL,
	"evidence_note" text DEFAULT '' NOT NULL,
	"evidence_checked_at" timestamp,
	"preference_fingerprint" text NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);

CREATE TABLE "discover_preferences" (
	"id" text PRIMARY KEY NOT NULL,
	"user_uid" text NOT NULL,
	"primary_niche" text NOT NULL,
	"subniches_json" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"audience" text NOT NULL,
	"region" text DEFAULT 'US' NOT NULL,
	"language" text DEFAULT 'en' NOT NULL,
	"preferred_platforms_json" jsonb DEFAULT '["YouTube Shorts","YouTube"]'::jsonb NOT NULL,
	"content_goal" text DEFAULT 'educate' NOT NULL,
	"tone" text DEFAULT 'Clear explanations without hype' NOT NULL,
	"short_form_duration_sec" integer DEFAULT 45 NOT NULL,
	"long_form_duration_sec" integer DEFAULT 360 NOT NULL,
	"topics_to_avoid_json" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"preference_fingerprint" text NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "discover_preferences_user_uid_unique" UNIQUE("user_uid")
);

CREATE TABLE "discover_product_events" (
	"id" text PRIMARY KEY NOT NULL,
	"user_uid" text NOT NULL,
	"event_type" text NOT NULL,
	"idea_id" text,
	"project_id" integer,
	"format_type" text,
	"evidence_status" text,
	"metadata_json" jsonb,
	"created_at" timestamp DEFAULT now() NOT NULL
);

CREATE TABLE "discover_project_links" (
	"id" text PRIMARY KEY NOT NULL,
	"user_uid" text NOT NULL,
	"idea_id" text NOT NULL,
	"saved_idea_id" text,
	"project_id" integer,
	"edited_prompt" text NOT NULL,
	"evidence_snapshot_json" jsonb,
	"provenance_json" jsonb,
	"created_at" timestamp DEFAULT now() NOT NULL
);

CREATE TABLE "discover_saved_ideas" (
	"id" text PRIMARY KEY NOT NULL,
	"user_uid" text NOT NULL,
	"idea_id" text NOT NULL,
	"snapshot_json" jsonb NOT NULL,
	"edited_prompt" text,
	"notes" text,
	"status" text DEFAULT 'saved' NOT NULL,
	"saved_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);

CREATE TABLE provider_tasks (
  id serial PRIMARY KEY,
  user_uid text NOT NULL REFERENCES profiles(uid) ON DELETE CASCADE,
  provider_name text NOT NULL,
  external_task_id text NOT NULL,
  project_id integer REFERENCES projects(id) ON DELETE CASCADE,
  scene_id integer REFERENCES scenes(id) ON DELETE CASCADE,
  status text DEFAULT 'pending' NOT NULL,
  created_at timestamp DEFAULT now() NOT NULL,
  updated_at timestamp DEFAULT now() NOT NULL,
  UNIQUE(provider_name, external_task_id)
);

`;

const TABLE_NAMES = [
  'provider_tasks',
  'oauth_state_nonces',
  'discover_evidence_cache_runs',
  'discover_evidence_observations',
  'discover_evidence_references',
  'discover_idea_batches',
  'discover_idea_feedback',
  'discover_idea_proposals',
  'discover_preferences',
  'discover_product_events',
  'discover_project_links',
  'discover_saved_ideas',
  'observability_events',
  'review_audit_events',
  'review_comments',
  'review_items',
  'publishing_presets',
  'studio_voice_presets',
  'studio_style_references',
  'studio_brand_kits',
  'stripe_webhook_events',
  'credit_transactions',
  'publish_submission_claims',
  'publishing_jobs',
  'render_jobs',
  'provider_usage',
  'agent_runs',
  'generation_jobs',
  'assets',
  'scenes',
  'storyboards',
  'scripts',
  'project_versions',
  'projects',
  'user_settings',
  'profiles',
];

export interface PostgresTestHarness {
  host: string;
  port: number;
  pglite: PGlite;
  server: PGLiteSocketServer;
  reset(): Promise<void>;
  stop(): Promise<void>;
}

export async function startPostgresTestHarness(): Promise<PostgresTestHarness> {
  const pglite = await PGlite.create();
  await pglite.exec(SCHEMA_SQL);
  const server = new PGLiteSocketServer({
    db: pglite,
    host: '127.0.0.1',
    port: 0,
    maxConnections: 10,
  });
  await server.start();
  const connection = server.getServerConn();
  const separator = connection.lastIndexOf(':');
  const host = connection.slice(0, separator);
  const port = Number(connection.slice(separator + 1));

  process.env.SQL_HOST = host;
  process.env.SQL_PORT = String(port);
  process.env.SQL_DB_NAME = 'postgres';
  process.env.SQL_USER = 'postgres';
  process.env.SQL_PASSWORD = 'postgres';

  return {
    host,
    port,
    pglite,
    server,
    reset: async () => {
      await pglite.exec(
        `TRUNCATE TABLE ${TABLE_NAMES.join(', ')} RESTART IDENTITY CASCADE;`
      );
    },
    stop: async () => {
      try {
        await server.stop();
      } finally {
        await pglite.close();
      }
    },
  };
}
