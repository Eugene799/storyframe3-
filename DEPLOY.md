# Deploy runbook

Live app: https://storyframe-ai.onrender.com
Source branch: `main` in https://github.com/Eugene799/storyframe3-
Hosting: Render web service `storyframe-ai` (Free instance). Dashboard: https://dashboard.render.com/web/srv-dcmu2nss728c73cgj7jg

## Redeploy `main`

Render auto-deploys when a commit reaches `main`.

1. Confirm `main` has the changes you want and CI passed:
   - `npm test`
   - `npm run typecheck`
   - `npm run build`
2. Merge the change into `main`.
3. Open the Render dashboard and confirm a new deploy started for the new `main` commit.
   If no deploy starts, open the service and click **Manual Deploy → Deploy latest commit**.
4. Wait for the deploy status to be **Live**. Check the deploy log if it fails.

The app uses Next.js standalone output (`output: 'standalone'` in `next.config.ts`).

## Environment variables

Set environment variables in the Render dashboard: service → **Environment**. Render restarts the service when you save changes. Env changes do not always start a new deploy, so click **Manual Deploy → Deploy latest commit** after you change them.

- `APP_URL`: `https://storyframe-ai.onrender.com`
- `GOOGLE_OAUTH_CLIENT_ID` and `GOOGLE_OAUTH_CLIENT_SECRET`: the Google Web client. Authorized redirect URI: `https://storyframe-ai.onrender.com/auth/youtube/callback`
- `SQL_HOST`, `SQL_DB_NAME`, `SQL_USER`, `SQL_PASSWORD`, plus `SQL_ADMIN_USER` and `SQL_ADMIN_PASSWORD` for schema changes. `SQL_PORT` is optional (default `5432`).
- Provider keys: see `.env.example`.

## Startup behavior

- `npm run build` runs `next build`, then copies `public`, `drizzle`, and `.next/static` into `.next/standalone`.
- `npm start` runs `scripts/start-with-worker.mjs`. The wrapper starts `node .next/standalone/server.js` and, when `SQL_HOST` and `SQL_DB_NAME` are configured, starts the production worker after a short delay. It restarts the worker if it exits unexpectedly and shuts both child processes down on termination.
- `instrumentation.ts` runs `scripts/apply-migrations.mjs` only in the production Node.js runtime when both `SQL_HOST` and `SQL_DB_NAME` are configured. Migration errors are logged as warnings and do not prevent the server from starting; verify the migration logs before treating the database as ready.
- CI runs `npm run verify:standalone` after `npm run build`. It starts `.next/standalone/server.js` against a fresh test database, waits for `/api/health`, and checks that startup migrations are recorded and the `oauth_state_nonces` table exists. Locally, the script uses PGlite; in CI, it creates and removes `storyframe_standalone_test` in the PostgreSQL service.
- The migrator applies pending `drizzle/*.sql` files, including `0002_oauth_state_nonces.sql`, and records them in `schema_migrations`.
- The script grants table access to `SQL_USER`. See [Startup migration prerequisites](#startup-migration-prerequisites).
- Run `npm run migrate` to apply migrations without starting the server.
- `next.config.ts` sends `Cache-Control: no-store, max-age=0` for pages and API routes. Hashed `/_next/static` chunks keep immutable caching.

## Startup migration prerequisites

Check these in Render (environment variables) and in the PostgreSQL database before you deploy.

### PostgreSQL roles and schema

- The app role (`SQL_USER`) must already exist in the database. A missing role fails with `role "..." does not exist`.
- The admin role (`SQL_ADMIN_USER`) needs `CONNECT` on the database, and `USAGE` and `CREATE` on schema `public`.
- The admin role must own the existing tables and sequences in `public`, or have grant rights on them. PostgreSQL refuses `GRANT ALL` when the admin role is not the owner or lacks grant option. The error is `permission denied for table ...`.
- Schema `public` must exist and be on the admin role's search path. The migrator uses table names without a schema. Run `SHOW search_path;` and confirm `public` is listed.
- Keep the app role as `NOSUPERUSER NOBYPASSRLS`, and do not make it the owner of the `discover_*` tables. Row-level security must still apply to the app role.

### Schema baseline check

Before you deploy, confirm the database is empty or has the expected baseline tables. The migrator uses marker tables to record an existing schema as applied.

| Migration | Marker tables |
| --- | --- |
| `0000_release_schema.sql` | `profiles`, `user_settings`, `projects`, `publishing_jobs` |
| `0001_studio_workflow.sql` | `studio_brand_kits`, `publishing_presets`, `review_items`, `observability_events` |
| `0002_oauth_state_nonces.sql` | `oauth_state_nonces` |
| `0003_provider_tasks.sql` | `provider_tasks` |

If all marker tables exist, the migrator records that migration as applied and does not run its SQL. If only some marker tables exist, the migration may fail with duplicate-object errors or leave an incomplete schema; inspect `schema_migrations` and the table list in `public` before deploying. Migrations `0004_provider_task_asset_idempotency.sql` and `0005_publish_submission_claims.sql` have no legacy marker and must be applied by the migrator; `0004` also deduplicates matching provider-task assets before creating its unique index.

### Migration logs

Check the Render service log after the deploy.

- Success: `[migrate] Applied: <file>`, `[migrate] Marked existing schema as applied: <file>`, or `[migrate] Database schema is up to date.`
- Failure: `[migrate] Failed: <message>`

The server can still open its port and answer `/api/health` when the startup migration fails. Always check the logs for `[migrate] Failed:`.

## Verify after deploy

```sh
# Last deploy status for the service
curl -s -H "Authorization: Bearer $RENDER_API_KEY" \
  "https://api.render.com/v1/services/srv-dcmu2nss728c73cgj7jg/deploys?limit=2" \
  | grep -o '"status":"[^"]*"'

# HTML must not be cached for a long time
curl -sSI https://storyframe-ai.onrender.com/ | grep -i cache-control
# Expected: Cache-Control: no-store, max-age=0

# Health should show the database is reachable
curl -sS https://storyframe-ai.onrender.com/api/health

# Home page should reference a fresh page chunk hash
curl -sS https://storyframe-ai.onrender.com/ | grep -o '/_next/static/chunks/app/page-[^"]*\.js' | sort -u
```

Also check the Render deploy log for `[migrate] Applied: 0002_oauth_state_nonces.sql` or `[migrate] Database schema is up to date.`, and confirm the log has no `[migrate] Failed:`.

## Free instance limits

- The web service sleeps after 15 minutes without traffic. The first request after sleep can take a minute.
- The free PostgreSQL database expires on 24 Jan 2027.