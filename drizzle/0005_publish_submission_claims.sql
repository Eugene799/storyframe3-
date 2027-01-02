CREATE TABLE IF NOT EXISTS "publish_submission_claims" (
  "id" serial PRIMARY KEY NOT NULL,
  "user_uid" text NOT NULL REFERENCES "profiles"("uid") ON DELETE CASCADE,
  "project_id" integer NOT NULL REFERENCES "projects"("id") ON DELETE CASCADE,
  "platform" text NOT NULL,
  "idempotency_key" text NOT NULL,
  "status" text DEFAULT 'submitting' NOT NULL,
  "post_id" text,
  "published_url" text,
  "error_message" text,
  "created_at" timestamp DEFAULT now() NOT NULL,
  "updated_at" timestamp DEFAULT now() NOT NULL,
  CONSTRAINT "uq_publish_submission_claims_user_key" UNIQUE ("user_uid", "idempotency_key")
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_publish_submission_claims_status_created"
  ON "publish_submission_claims" ("status", "created_at");
