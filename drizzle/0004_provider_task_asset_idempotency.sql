WITH ranked_provider_task_assets AS (
  SELECT
    id,
    ROW_NUMBER() OVER (
      PARTITION BY user_uid, provider_name, object_key
      ORDER BY created_at, id
    ) AS duplicate_rank
  FROM assets
  WHERE provider_name IN ('videogen', 'everypixel_video')
    AND object_key LIKE 'vault/%/videos/%'
)
DELETE FROM assets AS asset
USING ranked_provider_task_assets AS ranked
WHERE asset.id = ranked.id
  AND ranked.duplicate_rank > 1;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "uq_assets_provider_task_output"
  ON "assets" ("user_uid", "provider_name", "object_key")
  WHERE "provider_name" IN ('videogen', 'everypixel_video')
    AND "object_key" LIKE 'vault/%/videos/%';
