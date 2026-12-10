CREATE TABLE "scene_render_cache" (
	"cache_key" text PRIMARY KEY NOT NULL,
	"project_id" integer NOT NULL,
	"scene_number" integer NOT NULL,
	"object_key" text NOT NULL,
	"duration_sec" integer NOT NULL,
	"width" integer NOT NULL,
	"height" integer NOT NULL,
	"fps" integer NOT NULL,
	"file_size_bytes" integer NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"last_used_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "render_jobs" ALTER COLUMN "status" SET DEFAULT 'queued';--> statement-breakpoint
ALTER TABLE "render_jobs" ALTER COLUMN "progress" SET DEFAULT 0;--> statement-breakpoint
ALTER TABLE "render_jobs" ADD COLUMN "input_json" jsonb;--> statement-breakpoint
ALTER TABLE "render_jobs" ADD COLUMN "result_json" jsonb;--> statement-breakpoint
ALTER TABLE "render_jobs" ADD COLUMN "attempts" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "render_jobs" ADD COLUMN "max_attempts" integer DEFAULT 3 NOT NULL;--> statement-breakpoint
ALTER TABLE "render_jobs" ADD COLUMN "lease_expires_at" timestamp;--> statement-breakpoint
ALTER TABLE "render_jobs" ADD COLUMN "started_at" timestamp;--> statement-breakpoint
ALTER TABLE "render_jobs" ADD COLUMN "completed_at" timestamp;--> statement-breakpoint
ALTER TABLE "render_jobs" ADD COLUMN "scene_cache_hits" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "render_jobs" ADD COLUMN "scene_cache_misses" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "render_jobs" ADD COLUMN "credits_refunded" boolean DEFAULT false NOT NULL;--> statement-breakpoint
CREATE INDEX "idx_scene_render_cache_project" ON "scene_render_cache" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX "idx_scene_render_cache_last_used" ON "scene_render_cache" USING btree ("last_used_at");--> statement-breakpoint
CREATE INDEX "idx_render_jobs_status_created" ON "render_jobs" USING btree ("status","created_at");