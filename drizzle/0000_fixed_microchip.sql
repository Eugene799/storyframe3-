CREATE TABLE "agent_runs" (
	"id" serial PRIMARY KEY NOT NULL,
	"project_id" integer NOT NULL,
	"job_id" integer,
	"agent_number" integer NOT NULL,
	"agent_name" text NOT NULL,
	"responsibility" text NOT NULL,
	"status" text DEFAULT 'completed' NOT NULL,
	"provider_used" text DEFAULT 'gemini' NOT NULL,
	"model_used" text DEFAULT 'gemini-4-hydrogen' NOT NULL,
	"latency_ms" integer DEFAULT 840 NOT NULL,
	"input_summary" text NOT NULL,
	"output_summary" text NOT NULL,
	"structured_output_json" jsonb,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "assets" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_uid" text NOT NULL,
	"project_id" integer,
	"scene_id" integer,
	"title" text NOT NULL,
	"asset_type" text NOT NULL,
	"storage_provider" text DEFAULT 'cloudflare_r2' NOT NULL,
	"object_key" text NOT NULL,
	"media_url" text NOT NULL,
	"mime_type" text DEFAULT 'image/jpeg' NOT NULL,
	"aspect_ratio" text DEFAULT '16:9' NOT NULL,
	"duration_sec" double precision,
	"size_bytes" integer DEFAULT 245000 NOT NULL,
	"prompt_used" text,
	"provider_name" text DEFAULT 'gemini' NOT NULL,
	"metadata_json" jsonb,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "credit_transactions" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_uid" text NOT NULL,
	"operation_type" text NOT NULL,
	"credits_delta" integer NOT NULL,
	"balance_after" integer NOT NULL,
	"project_id" integer,
	"metadata_json" jsonb,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "generation_jobs" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_uid" text NOT NULL,
	"project_id" integer NOT NULL,
	"stage" text NOT NULL,
	"status" text NOT NULL,
	"progress" integer DEFAULT 0 NOT NULL,
	"provider_name" text DEFAULT 'gemini' NOT NULL,
	"model_name" text DEFAULT 'gemini-4-hydrogen' NOT NULL,
	"retry_count" integer DEFAULT 0 NOT NULL,
	"estimated_cost_usd" double precision DEFAULT 0.05 NOT NULL,
	"actual_cost_usd" double precision DEFAULT 0.05 NOT NULL,
	"duration_ms" integer DEFAULT 1200 NOT NULL,
	"checkpoint_json" jsonb,
	"input_meta_json" jsonb,
	"output_meta_json" jsonb,
	"error_info" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "profiles" (
	"id" serial PRIMARY KEY NOT NULL,
	"uid" text NOT NULL,
	"email" text NOT NULL,
	"display_name" text DEFAULT 'Studio Director',
	"avatar_url" text DEFAULT '/assets/images/avatar_director_profile_1796698008123.jpg',
	"role" text DEFAULT 'director' NOT NULL,
	"plan_tier" text DEFAULT 'studio_pro' NOT NULL,
	"credits_remaining" integer DEFAULT 2500 NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "profiles_uid_unique" UNIQUE("uid")
);
--> statement-breakpoint
CREATE TABLE "project_versions" (
	"id" serial PRIMARY KEY NOT NULL,
	"project_id" integer NOT NULL,
	"version_number" integer NOT NULL,
	"label" text NOT NULL,
	"snapshot_json" jsonb NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "projects" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_uid" text NOT NULL,
	"title" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"format_type" text DEFAULT 'short_form' NOT NULL,
	"generation_mode" text DEFAULT 'text_to_video' NOT NULL,
	"target_duration_sec" integer DEFAULT 60 NOT NULL,
	"aspect_ratio" text DEFAULT '9:16' NOT NULL,
	"visual_style" text DEFAULT 'Cinematic Documentary' NOT NULL,
	"quality_tier" text DEFAULT 'standard' NOT NULL,
	"target_platform" text DEFAULT 'YouTube Shorts' NOT NULL,
	"status" text DEFAULT 'completed' NOT NULL,
	"progress" integer DEFAULT 100 NOT NULL,
	"creative_brief_json" jsonb,
	"timeline_state_json" jsonb,
	"estimated_cost_usd" double precision DEFAULT 0.45 NOT NULL,
	"actual_cost_usd" double precision DEFAULT 0.42 NOT NULL,
	"thumbnail_url" text,
	"final_video_url" text,
	"is_shared" boolean DEFAULT false NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "provider_usage" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_uid" text NOT NULL,
	"provider_name" text NOT NULL,
	"task_type" text NOT NULL,
	"model_name" text NOT NULL,
	"units_consumed" double precision DEFAULT 1 NOT NULL,
	"cost_usd" double precision DEFAULT 0.02 NOT NULL,
	"latency_ms" integer DEFAULT 650 NOT NULL,
	"success" boolean DEFAULT true NOT NULL,
	"error_message" text,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "publishing_jobs" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_uid" text NOT NULL,
	"project_id" integer NOT NULL,
	"platform" text DEFAULT 'YouTube' NOT NULL,
	"title" text NOT NULL,
	"description" text NOT NULL,
	"tags_json" jsonb,
	"privacy_status" text DEFAULT 'private' NOT NULL,
	"scheduled_at" timestamp,
	"published_url" text,
	"status" text DEFAULT 'ready_for_export' NOT NULL,
	"idempotency_key" text,
	"error_message" text,
	"views_count" integer DEFAULT 0 NOT NULL,
	"likes_count" integer DEFAULT 0 NOT NULL,
	"retention_pct" double precision DEFAULT 0 NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "render_jobs" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_uid" text NOT NULL,
	"project_id" integer NOT NULL,
	"render_provider" text DEFAULT 'storyframe_compositor' NOT NULL,
	"external_render_id" text,
	"resolution" text DEFAULT '1080p' NOT NULL,
	"aspect_ratio" text DEFAULT '16:9' NOT NULL,
	"format" text DEFAULT 'mp4' NOT NULL,
	"status" text DEFAULT 'completed' NOT NULL,
	"progress" integer DEFAULT 100 NOT NULL,
	"output_url" text,
	"r2_object_key" text,
	"duration_sec" integer DEFAULT 60 NOT NULL,
	"file_size_bytes" integer,
	"video_codec" text,
	"error_info" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "scenes" (
	"id" serial PRIMARY KEY NOT NULL,
	"project_id" integer NOT NULL,
	"storyboard_id" integer,
	"scene_number" integer NOT NULL,
	"chapter_title" text DEFAULT 'Act I' NOT NULL,
	"title" text NOT NULL,
	"narration_text" text NOT NULL,
	"visual_description" text NOT NULL,
	"image_prompt" text NOT NULL,
	"video_prompt" text NOT NULL,
	"camera_movement" text DEFAULT 'Slow Dolly In' NOT NULL,
	"lighting_notes" text DEFAULT 'Volumetric natural contrast' NOT NULL,
	"transition_type" text DEFAULT 'Cross Dissolve' NOT NULL,
	"duration_sec" integer DEFAULT 6 NOT NULL,
	"trim_start_sec" double precision DEFAULT 0 NOT NULL,
	"trim_end_sec" double precision DEFAULT 6 NOT NULL,
	"text_overlay" text DEFAULT '' NOT NULL,
	"caption_cues_json" jsonb,
	"image_url" text,
	"video_clip_url" text,
	"audio_clip_url" text,
	"voice_name" text DEFAULT 'Kore' NOT NULL,
	"status" text DEFAULT 'completed' NOT NULL,
	"qa_score" integer DEFAULT 96 NOT NULL,
	"qa_notes" text DEFAULT 'Visual continuity and sync verified.' NOT NULL,
	"retry_count" integer DEFAULT 0 NOT NULL,
	"error_message" text,
	"provider_used" text DEFAULT 'gemini' NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "scripts" (
	"id" serial PRIMARY KEY NOT NULL,
	"project_id" integer NOT NULL,
	"hook_text" text NOT NULL,
	"full_narration" text NOT NULL,
	"call_to_action" text NOT NULL,
	"estimated_duration_sec" integer NOT NULL,
	"chapters_json" jsonb,
	"alternative_hooks_json" jsonb,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "storyboards" (
	"id" serial PRIMARY KEY NOT NULL,
	"project_id" integer NOT NULL,
	"style_guide" text NOT NULL,
	"character_bible_json" jsonb NOT NULL,
	"continuity_rules" text NOT NULL,
	"total_scenes" integer NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "stripe_webhook_events" (
	"id" serial PRIMARY KEY NOT NULL,
	"event_id" text NOT NULL,
	"event_type" text NOT NULL,
	"user_uid" text,
	"plan_id" text,
	"credits_delta" integer DEFAULT 0 NOT NULL,
	"processed_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "stripe_webhook_events_event_id_unique" UNIQUE("event_id")
);
--> statement-breakpoint
CREATE TABLE "user_settings" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_uid" text NOT NULL,
	"default_quality_tier" text DEFAULT 'standard' NOT NULL,
	"default_aspect_ratio" text DEFAULT '16:9' NOT NULL,
	"max_budget_per_project_usd" double precision DEFAULT 15 NOT NULL,
	"max_concurrency" integer DEFAULT 4 NOT NULL,
	"preferred_text_provider" text DEFAULT 'auto' NOT NULL,
	"preferred_image_provider" text DEFAULT 'auto' NOT NULL,
	"preferred_video_provider" text DEFAULT 'auto' NOT NULL,
	"preferred_voice_provider" text DEFAULT 'auto' NOT NULL,
	"email_notifications" boolean DEFAULT true NOT NULL,
	"encrypted_youtube_token" text,
	"youtube_channel_title" text,
	"brand_kit_json" jsonb,
	"voice_profile_json" jsonb,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "user_settings_user_uid_unique" UNIQUE("user_uid")
);
--> statement-breakpoint
ALTER TABLE "agent_runs" ADD CONSTRAINT "agent_runs_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assets" ADD CONSTRAINT "assets_user_uid_profiles_uid_fk" FOREIGN KEY ("user_uid") REFERENCES "public"."profiles"("uid") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "credit_transactions" ADD CONSTRAINT "credit_transactions_user_uid_profiles_uid_fk" FOREIGN KEY ("user_uid") REFERENCES "public"."profiles"("uid") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "generation_jobs" ADD CONSTRAINT "generation_jobs_user_uid_profiles_uid_fk" FOREIGN KEY ("user_uid") REFERENCES "public"."profiles"("uid") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "generation_jobs" ADD CONSTRAINT "generation_jobs_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_versions" ADD CONSTRAINT "project_versions_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_user_uid_profiles_uid_fk" FOREIGN KEY ("user_uid") REFERENCES "public"."profiles"("uid") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "provider_usage" ADD CONSTRAINT "provider_usage_user_uid_profiles_uid_fk" FOREIGN KEY ("user_uid") REFERENCES "public"."profiles"("uid") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "publishing_jobs" ADD CONSTRAINT "publishing_jobs_user_uid_profiles_uid_fk" FOREIGN KEY ("user_uid") REFERENCES "public"."profiles"("uid") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "publishing_jobs" ADD CONSTRAINT "publishing_jobs_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "render_jobs" ADD CONSTRAINT "render_jobs_user_uid_profiles_uid_fk" FOREIGN KEY ("user_uid") REFERENCES "public"."profiles"("uid") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "render_jobs" ADD CONSTRAINT "render_jobs_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scenes" ADD CONSTRAINT "scenes_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scripts" ADD CONSTRAINT "scripts_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "storyboards" ADD CONSTRAINT "storyboards_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stripe_webhook_events" ADD CONSTRAINT "stripe_webhook_events_user_uid_profiles_uid_fk" FOREIGN KEY ("user_uid") REFERENCES "public"."profiles"("uid") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_settings" ADD CONSTRAINT "user_settings_user_uid_profiles_uid_fk" FOREIGN KEY ("user_uid") REFERENCES "public"."profiles"("uid") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_agent_runs_project_agent" ON "agent_runs" USING btree ("project_id","agent_number");--> statement-breakpoint
CREATE INDEX "idx_assets_user_created" ON "assets" USING btree ("user_uid","created_at");--> statement-breakpoint
CREATE INDEX "idx_assets_project_id" ON "assets" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX "idx_credit_transactions_user_created" ON "credit_transactions" USING btree ("user_uid","created_at");--> statement-breakpoint
CREATE INDEX "idx_generation_jobs_user_created" ON "generation_jobs" USING btree ("user_uid","created_at");--> statement-breakpoint
CREATE INDEX "idx_generation_jobs_project_id" ON "generation_jobs" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX "idx_project_versions_project_created" ON "project_versions" USING btree ("project_id","created_at");--> statement-breakpoint
CREATE INDEX "idx_projects_user_created" ON "projects" USING btree ("user_uid","created_at");--> statement-breakpoint
CREATE INDEX "idx_provider_usage_user_created" ON "provider_usage" USING btree ("user_uid","created_at");--> statement-breakpoint
CREATE INDEX "idx_publishing_jobs_user_created" ON "publishing_jobs" USING btree ("user_uid","created_at");--> statement-breakpoint
CREATE INDEX "idx_publishing_jobs_user_idempotency" ON "publishing_jobs" USING btree ("user_uid","idempotency_key");--> statement-breakpoint
CREATE INDEX "idx_publishing_jobs_status_scheduled" ON "publishing_jobs" USING btree ("status","scheduled_at");--> statement-breakpoint
CREATE INDEX "idx_render_jobs_user_created" ON "render_jobs" USING btree ("user_uid","created_at");--> statement-breakpoint
CREATE INDEX "idx_render_jobs_project_id" ON "render_jobs" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX "idx_scenes_project_number" ON "scenes" USING btree ("project_id","scene_number");--> statement-breakpoint
CREATE INDEX "idx_scripts_project_created" ON "scripts" USING btree ("project_id","created_at");--> statement-breakpoint
CREATE INDEX "idx_storyboards_project_created" ON "storyboards" USING btree ("project_id","created_at");