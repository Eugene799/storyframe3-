CREATE TABLE "studio_brand_kits" (
  "id" serial PRIMARY KEY,
  "user_uid" text NOT NULL REFERENCES "profiles"("uid") ON DELETE CASCADE,
  "name" text NOT NULL,
  "brand_kit_json" jsonb NOT NULL,
  "is_default" boolean DEFAULT false NOT NULL,
  "created_at" timestamp DEFAULT now() NOT NULL,
  "updated_at" timestamp DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE TABLE "studio_style_references" (
  "id" serial PRIMARY KEY,
  "user_uid" text NOT NULL REFERENCES "profiles"("uid") ON DELETE CASCADE,
  "name" text NOT NULL,
  "description" text DEFAULT '' NOT NULL,
  "reference_image_url" text,
  "visual_style_prompt" text DEFAULT '' NOT NULL,
  "color_palette_json" jsonb,
  "is_default" boolean DEFAULT false NOT NULL,
  "created_at" timestamp DEFAULT now() NOT NULL,
  "updated_at" timestamp DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE TABLE "studio_voice_presets" (
  "id" serial PRIMARY KEY,
  "user_uid" text NOT NULL REFERENCES "profiles"("uid") ON DELETE CASCADE,
  "name" text NOT NULL,
  "voice_name" text NOT NULL,
  "style_prompt" text DEFAULT '' NOT NULL,
  "voice_profile_json" jsonb,
  "is_default" boolean DEFAULT false NOT NULL,
  "created_at" timestamp DEFAULT now() NOT NULL,
  "updated_at" timestamp DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE TABLE "publishing_presets" (
  "id" serial PRIMARY KEY,
  "user_uid" text NOT NULL REFERENCES "profiles"("uid") ON DELETE CASCADE,
  "name" text NOT NULL,
  "platform" text NOT NULL,
  "aspect_ratio" text NOT NULL,
  "resolution" text NOT NULL,
  "captions_enabled" boolean DEFAULT true NOT NULL,
  "caption_style" text DEFAULT 'kinetic_bold' NOT NULL,
  "thumbnail_strategy" text DEFAULT 'lead_frame' NOT NULL,
  "metadata_template_json" jsonb,
  "compliance_checklist_json" jsonb,
  "created_at" timestamp DEFAULT now() NOT NULL,
  "updated_at" timestamp DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE TABLE "review_items" (
  "id" serial PRIMARY KEY,
  "project_id" integer NOT NULL REFERENCES "projects"("id") ON DELETE CASCADE,
  "target_type" text NOT NULL,
  "target_id" integer,
  "status" text DEFAULT 'pending_review' NOT NULL,
  "submitted_by_uid" text NOT NULL,
  "decided_by_uid" text,
  "decision_note" text,
  "created_at" timestamp DEFAULT now() NOT NULL,
  "updated_at" timestamp DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE TABLE "review_comments" (
  "id" serial PRIMARY KEY,
  "project_id" integer NOT NULL REFERENCES "projects"("id") ON DELETE CASCADE,
  "review_item_id" integer REFERENCES "review_items"("id") ON DELETE CASCADE,
  "target_type" text NOT NULL,
  "target_id" integer,
  "author_uid" text NOT NULL,
  "body" text NOT NULL,
  "created_at" timestamp DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE TABLE "review_audit_events" (
  "id" serial PRIMARY KEY,
  "project_id" integer NOT NULL REFERENCES "projects"("id") ON DELETE CASCADE,
  "review_item_id" integer REFERENCES "review_items"("id") ON DELETE CASCADE,
  "target_type" text NOT NULL,
  "target_id" integer,
  "actor_uid" text NOT NULL,
  "action" text NOT NULL,
  "from_status" text,
  "to_status" text,
  "note" text,
  "created_at" timestamp DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE TABLE "observability_events" (
  "id" serial PRIMARY KEY,
  "level" text DEFAULT 'info' NOT NULL,
  "category" text NOT NULL,
  "message" text NOT NULL,
  "request_id" text,
  "job_id" text,
  "project_id" integer REFERENCES "projects"("id") ON DELETE SET NULL,
  "user_uid" text REFERENCES "profiles"("uid") ON DELETE SET NULL,
  "latency_ms" integer,
  "success" boolean DEFAULT true NOT NULL,
  "error_code" text,
  "metadata_json" jsonb,
  "created_at" timestamp DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE INDEX "idx_studio_brand_kits_user" ON "studio_brand_kits" USING btree ("user_uid");--> statement-breakpoint
CREATE INDEX "idx_studio_style_references_user" ON "studio_style_references" USING btree ("user_uid");--> statement-breakpoint
CREATE INDEX "idx_studio_voice_presets_user" ON "studio_voice_presets" USING btree ("user_uid");--> statement-breakpoint
CREATE INDEX "idx_publishing_presets_user" ON "publishing_presets" USING btree ("user_uid");--> statement-breakpoint
CREATE INDEX "idx_review_items_project_target" ON "review_items" USING btree ("project_id","target_type","target_id");--> statement-breakpoint
CREATE INDEX "idx_review_items_project_status" ON "review_items" USING btree ("project_id","status");--> statement-breakpoint
CREATE INDEX "idx_review_comments_project_created" ON "review_comments" USING btree ("project_id","created_at");--> statement-breakpoint
CREATE INDEX "idx_review_audit_project_created" ON "review_audit_events" USING btree ("project_id","created_at");--> statement-breakpoint
CREATE INDEX "idx_observability_events_user_created" ON "observability_events" USING btree ("user_uid","created_at");--> statement-breakpoint
CREATE INDEX "idx_observability_events_category_created" ON "observability_events" USING btree ("category","created_at");--> statement-breakpoint
CREATE INDEX "idx_observability_events_project_created" ON "observability_events" USING btree ("project_id","created_at");
