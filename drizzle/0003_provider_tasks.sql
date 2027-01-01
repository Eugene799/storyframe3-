CREATE TABLE "provider_tasks" (
  "id" serial PRIMARY KEY NOT NULL,
  "user_uid" text NOT NULL REFERENCES "profiles"("uid") ON DELETE CASCADE,
  "provider_name" text NOT NULL,
  "external_task_id" text NOT NULL,
  "project_id" integer REFERENCES "projects"("id") ON DELETE CASCADE,
  "scene_id" integer REFERENCES "scenes"("id") ON DELETE CASCADE,
  "status" text DEFAULT 'pending' NOT NULL,
  "created_at" timestamp DEFAULT now() NOT NULL,
  "updated_at" timestamp DEFAULT now() NOT NULL,
  CONSTRAINT "uq_provider_tasks_provider_external_id" UNIQUE ("provider_name", "external_task_id")
);
--> statement-breakpoint
CREATE INDEX "idx_provider_tasks_user_created" ON "provider_tasks" USING btree ("user_uid", "created_at");
