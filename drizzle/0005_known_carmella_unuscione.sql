ALTER TABLE "publishing_jobs" ADD COLUMN "subtitles_srt" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "publishing_jobs" ADD COLUMN "updated_at" timestamp DEFAULT now() NOT NULL;