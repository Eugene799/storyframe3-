# Deploy runbook

Live app: https://untitled-369.ai.studio
Source branch: `main` in https://github.com/Eugene799/storyframe3-
Hosting: Google AI Studio Build applet on Cloud Run.

There is no deploy workflow or `gcloud run deploy` command in this repo. Pushing to `main` runs CI only (`.github/workflows/ci.yml`). It does not update the live app.

## Redeploy `main`

1. Confirm `main` has the changes you want and CI passed:
   - `npm test`
   - `npm run typecheck`
   - `npm run build`
2. Open Google AI Studio Apps: https://aistudio.google.com/apps
3. Open the StoryFrame AI app (applet ID `e1f10edb-182b-4167-bdc9-c759d41ab2de`).
4. Open **Settings (gear icon) → GitHub** and confirm the app is synced to the latest `main` commit from `Eugene799/storyframe3-` (compare it with `git rev-parse --short main`). If it shows an older commit, pull the latest `main` before publishing.
5. Open the **Publish** panel in the top-right and click **Republish** for `untitled-369.ai.studio`. Do not unpublish or create a new app, or the URL can change.

AI Studio builds and deploys the Cloud Run service from the synced app source. The app uses Next.js standalone output (`output: 'standalone'` in `next.config.ts`), which AI Studio requires for publishing.

## Startup behavior

- `npm run build` runs `next build`, then copies `public`, `drizzle`, and `.next/static` into `.next/standalone`.
- `npm start` starts `node .next/standalone/server.js`.
- `instrumentation.ts` runs `scripts/apply-migrations.mjs` when the production Node.js server starts, including when the platform starts `.next/standalone/server.js` directly.
- CI runs `npm run verify:standalone` after `npm run build`. It starts `.next/standalone/server.js` against a fresh test database, waits for `/api/health`, and checks that startup migrations are recorded and the `oauth_state_nonces` table exists. Locally, the script uses PGlite; in CI, it creates and removes `storyframe_standalone_test` in the PostgreSQL service.
- The migrator applies pending `drizzle/*.sql` files, including `0002_oauth_state_nonces.sql`, and records them in `schema_migrations`.
- Required database env vars: `SQL_HOST`, `SQL_DB_NAME`, `SQL_USER`, `SQL_PASSWORD`, plus `SQL_ADMIN_USER` and `SQL_ADMIN_PASSWORD` for schema changes. The script grants table access to `SQL_USER`.
- Run `npm run migrate` to apply migrations without starting the server.
- `next.config.ts` sends `Cache-Control: no-store, max-age=0` for pages and API routes. Hashed `/_next/static` chunks keep immutable caching.

## If the build fails before deploy

An older synced commit can fail the AI Studio build before deploy. Older commits can be missing the required `output: 'standalone'` setting in `next.config.ts` or the current build script in `package.json`. Confirm the synced commit in **Settings → GitHub**, pull the latest `main` if it is older, then click **Republish** again.

## If publish says `Script not found "build"`

That error means the AI Studio workspace has a missing or invalid root `package.json`. The repo copy is valid. In AI Studio, open the **Code** tab and confirm the root `package.json` contains `"build": "rm -rf .next && next build && node scripts/prepare-standalone.mjs"`. If it is missing or has conflict markers, pull `main` again in **Settings → GitHub**, or restore a version from **History**. Then click **Republish**.

## Verify after deploy

```sh
# HTML must not be cached for a long time
curl -sSI https://untitled-369.ai.studio/ | grep -i cache-control
# Expected: Cache-Control: no-store, max-age=0

# Health should show the database is reachable
curl -sS https://untitled-369.ai.studio/api/health

# Home page should reference a fresh page chunk hash
curl -sS https://untitled-369.ai.studio/ | grep -o '/_next/static/chunks/app/page-[^"]*\.js' | sort -u
```

Also check the AI Studio/Cloud Run deploy log for `[migrate] Applied: 0002_oauth_state_nonces.sql` or `[migrate] Database schema is up to date.` and confirm `oauth_state_nonces` exists in the database.

If the custom domain still serves the old HTML after a successful Republish, purge the cached HTML/CDN entry once; older responses were sent with a one-year shared cache header.
