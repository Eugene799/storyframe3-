# StoryFrame

StoryFrame is an AI-powered video production studio built with Next.js, React, TypeScript, and PostgreSQL. It helps creators move from an idea or prompt to a structured video project, generate and assemble scene media, produce narration and captions, review output quality, render a finished video, and prepare content for publishing.

> **Production note:** The Render-hosted application and production worker remain the primary production path. The Cloudflare FFmpeg master-render integration is implemented but is **disabled by default**; do not enable it for production traffic until the release gates in [Cloudflare renderer status](#cloudflare-master-renderer) have passed.

## What the application does

The codebase includes the following product areas:

- **Project and scene creation:** prompt-based project creation, scene planning, project editing, project versions, and export preparation.
- **AI media generation:** provider routing for image, video, voice, and other media-generation services, with provider configuration kept server-side.
- **Production pipeline:** a background worker processes production stages for planning, provider calls, media generation, narration, captions, quality decisions, and project/database lifecycle.
- **Editing and rendering:** scene timing, media compilation, camera movement, transitions, overlays, audio, subtitles, and final MP4 rendering.
- **Quality checks:** production and visual QA gates that can block a render when required scenes or checks are missing.
- **Publishing workflows:** creator account integrations, publishing jobs, review workflows, and publishing status tracking.
- **Operations:** health and observability endpoints, database migrations, retention tasks, and deployment/test automation.

Actual provider availability depends on the provider credentials and configuration present in the deployment environment.

## Architecture

| Area | Implementation |
| --- | --- |
| Web application and API | Next.js App Router, React 19, TypeScript |
| Database | PostgreSQL with Drizzle ORM and SQL migrations |
| Authentication and integrations | Firebase-based application authentication and server-side OAuth/provider integrations |
| Background production | Node.js production worker using the shared PostgreSQL database |
| Media storage | Cloudflare R2 through the application's storage layer |
| Video compilation | FFmpeg and FFprobe through the existing Render-side compiler |
| Optional master renderer | Cloudflare Workers, Queues, Durable Objects, Containers, FFmpeg, and R2 |
| Hosting | Render web service; Cloudflare Worker is a separate optional renderer |

### Production pipeline

The web/API service creates and manages projects and production jobs. The production worker runs separately from request handling and processes queued production stages using the database as its durable coordination point. The pipeline is responsible for the broader production lifecycle; the Cloudflare renderer, when eventually enabled, is intended to take over only final master-video compilation—not the full production pipeline.

The production worker starts with the application process when SQL configuration is present. It is restarted by the start script if it exits unexpectedly.

## Requirements

- Node.js 20 or newer (CI currently uses Node 20).
- Bun (the repository's checked-in `bun.lock` is the dependency lockfile; Node.js/npm are used to run the documented scripts and tools).
- PostgreSQL for the application and production worker.
- FFmpeg and FFprobe for local media compilation and the media-related test suite.
- Provider credentials for whichever AI, media, voice, storage, billing, or publishing integrations you intend to use.

## Local development

1. Clone the repository and install dependencies:

   ```bash
   git clone https://github.com/Eugene799/storyframe3-.git
   cd storyframe3-
   bun install --frozen-lockfile
   ```

   Use the checked-in Bun lockfile for reproducible dependency resolution. Run the existing `npm run` scripts after installation; Bun provides the installed Node-compatible dependencies.

2. Create your local environment file:

   ```bash
   cp .env.example .env.local
   ```

3. Fill in the required PostgreSQL connection settings and the provider credentials needed for the features you want to run. Do not commit `.env.local` or real secrets.

4. Start the development application:

   ```bash
   npm run dev
   ```

   The development script starts the Next.js app with the local worker integration. To start only the web app, use `npm run dev:web`.

5. Apply database migrations when needed:

   ```bash
   npm run migrate
   ```

The production worker requires `SQL_HOST` to be configured. It reads `.env.local` and the process environment, then connects to PostgreSQL. For local development, use the hostname and port exposed by your PostgreSQL instance (commonly `localhost:5432`).

## Useful commands

| Command | Purpose |
| --- | --- |
| `npm run dev` | Start the development app with worker support |
| `npm run dev:web` | Start only the Next.js development server |
| `npm run build` | Build the production Next.js standalone bundle |
| `npm start` | Start the production standalone server and worker |
| `npm run worker` | Run the production worker directly |
| `npm run migrate` | Apply pending Drizzle SQL migrations |
| `npm test` | Run the repository test suite |
| `npm run test:e2e` | Run Playwright end-to-end tests |
| `npm run typecheck` | Run TypeScript type checking |
| `npm run lint` | Run ESLint |
| `npm run verify:standalone` | Verify standalone startup and migrations |
| `npm run verify:standalone-port` | Verify the standalone server's default port |
| `npm run check:no-google-fonts` | Check source/build for Google Fonts references |

## Environment configuration

Use [`.env.example`](.env.example) as the reference list for supported environment variables. The file contains placeholders, not working credentials.

### Core application and database

- `APP_URL`: canonical public application URL.
- `SQL_HOST`, `SQL_PORT`, `SQL_DB_NAME`, `SQL_USER`, `SQL_PASSWORD`: PostgreSQL connection.
- `SQL_ADMIN_USER`, `SQL_ADMIN_PASSWORD`: migration credentials used by the migration script.
- `WORKER_POLL_INTERVAL_MS`: optional production-worker polling interval; defaults to 1500 ms.

### Integrations

Depending on the features being used, configure the corresponding server-side credentials from `.env.example`, including Cloudflare R2/Workers AI, AI and media providers, narration/transcription, Google/YouTube OAuth and Data API, Stripe, Composio, publishing integrations, and transactional email.

Only configure credentials for integrations you actually use. Keep secrets in the hosting provider's secret/environment manager or GitHub Actions secrets as appropriate. Never put private keys or tokens in client-side code, committed files, issue comments, or logs.

## Database and migrations

The application uses PostgreSQL through `pg` and Drizzle ORM. SQL migration files live in `drizzle/`. The startup migration script applies pending migrations and records them in `schema_migrations`; `npm run migrate` can also apply them explicitly.

The application database role should remain least-privileged. Follow the detailed role ownership, schema, and migration-baseline requirements in [DEPLOY.md](DEPLOY.md) before deploying schema changes. Do not make the normal application role a superuser or bypass row-level security.

## Deployment

### Render application

The production application is hosted on Render. The deployment runbook is [DEPLOY.md](DEPLOY.md), which documents the service, environment setup, startup behavior, migrations, and post-deploy verification.

In summary:

1. Confirm the intended changes are on `main`.
2. Run the test, typecheck, and build checks.
3. Confirm GitHub Actions CI passes.
4. Allow Render to deploy the new `main` commit (or use the Render dashboard's manual deploy option if required).
5. Confirm the deployment is Live, inspect migration logs, and check `/api/health`.

The production start command is `npm start`. The build creates a Next.js standalone bundle, and the start script launches the standalone web server and the production worker.

### GitHub Actions

The workflows under [`.github/workflows/`](.github/workflows/) include:

- **Full test suite** — tests, typecheck, production build, standalone startup/migration checks, browser tests, and FFmpeg coverage across supported versions.
- **Cloudflare renderer deployment** — manually dispatched, requires the `main` branch and an explicit `DEPLOY` confirmation, runs renderer tests, and deploys the Worker/container using the `CLOUDFLARE_WORKER_API_TOKEN` repository secret.
- **Cloudflare renderer live smoke test** — exercises the separately deployed renderer using configured GitHub Actions secrets.
- **Cloudflare Workers AI image smoke test** — manually triggered image-generation checks in `.github/workflows/cloudflare-workers-ai-image-smoke.yml`.

Review each workflow's inputs and required secrets before running it. A workflow being present does not mean it has run successfully in the current environment.

## Cloudflare master renderer

The optional Cloudflare renderer is in [`cloudflare/renderer-poc/`](cloudflare/renderer-poc/). Its detailed operator guide is [`cloudflare/renderer-poc/README.md`](cloudflare/renderer-poc/README.md), and the migration contract is [`cloudflare/renderer-poc/MASTER_RENDER_MIGRATION.md`](cloudflare/renderer-poc/MASTER_RENDER_MIGRATION.md).

### How it works

1. The StoryFrame API creates a versioned master-render manifest and signs the request with a dedicated HMAC secret.
2. The Cloudflare Worker authenticates the request and enqueues the job.
3. A Cloudflare Queue delivers the job to a Durable Object, which starts a Linux Container with FFmpeg/FFprobe.
4. The container validates and compiles the scenes, then stores the master MP4 and metadata in the `story-frames` R2 bucket.
5. The authenticated StoryFrame status route checks output metadata and the stored object before finalizing the database records.

The API integration is guarded by `CLOUDFLARE_MASTER_RENDER_ENABLED=true` and also requires valid renderer HMAC and R2 configuration. Source media that is not already in the expected R2 bucket falls back to the established Render compiler path.

### Current status and release gates

The renderer documentation records a successful live two-scene queue/container/FFmpeg/R2 smoke test and a local offline compiler-parity regression. Those checks do **not** establish full production readiness. In particular, deployed-container parity with real signed R2 media, broad media/project coverage, failure recovery, and production reliability still need to be verified.

Keep the feature flag disabled and Render as the production compiler until the required CI, signed-source-media, parity, reliability, credit/refund, and performance gates in the migration contract have passed. Do not treat the smoke test as approval to switch production traffic.

### Renderer configuration

The StoryFrame API expects:

- `CLOUDFLARE_MASTER_RENDER_ENABLED`: server-side opt-in; leave unset or `false` until release approval.
- `CLOUDFLARE_RENDERER_HMAC_SECRET`: dedicated shared HMAC secret, at least 32 bytes.
- `CLOUDFLARE_ACCOUNT_ID` (or `R2_ACCOUNT_ID`): Cloudflare account identifier.
- `CLOUDFLARE_R2_BUCKET_NAME=story-frames`: required renderer bucket.
- `CLOUDFLARE_RENDERER_URL`: optional override; otherwise the application uses its configured default Worker URL.

The renderer deployment workflow reads the GitHub Actions secret `CLOUDFLARE_WORKER_API_TOKEN`. Do not confuse that deployment API token with the HMAC secret used to authenticate StoryFrame render requests. Never document or commit secret values.

## Troubleshooting

- **Worker does not start:** verify `SQL_HOST` and `SQL_DB_NAME` are present in the runtime environment and inspect the `[production-worker]` startup logs.
- **Database connection or migration errors:** check PostgreSQL reachability, app/admin roles, schema privileges, migration baseline, and Render logs. See [DEPLOY.md](DEPLOY.md).
- **A render is blocked by QA:** inspect the project's scene list and the specific production/visual QA blocker. A project with no scenes cannot pass a scene-based quality gate; complete scene generation/planning and rerun the appropriate stage before rendering.
- **Cloudflare renderer is not selected:** this is expected while the feature flag is disabled or required R2/HMAC settings are missing. The Render compiler remains the default.
- **Cloudflare dispatch fails:** inspect API and Worker logs, confirm the HMAC secret matches on both sides, check the configured account/bucket, and review Queue/DLQ state. Do not paste secrets into logs or support requests.
- **A deploy appears successful but the app is unhealthy:** check the Render deploy log, migration output, and `/api/health`; a listening web process alone does not prove migrations succeeded.

## Repository map

- `app/` — Next.js pages and API routes.
- `src/lib/` — application services, provider routing, production pipeline, media compiler, QA, publishing, and integrations.
- `src/db/` and `drizzle/` — database schema, access layer, and SQL migrations.
- `scripts/` — local/production startup, worker, migration, and verification scripts.
- `cloudflare/renderer-poc/` — optional Cloudflare master renderer Worker, container, tests, and operational docs.
- `.github/workflows/` — CI and manually triggered integration/deployment workflows.
- `.env.example` — environment-variable reference with placeholder values.
- `DEPLOY.md` — Render deployment and database runbook.

## Security

- Do not commit `.env.local`, API keys, OAuth secrets, HMAC secrets, database passwords, or service-account credentials.
- Use separate credentials for separate services and environments.
- Keep renderer selection server-side; do not add a client-controlled renderer switch.
- Keep signed media URLs short-lived and avoid logging them.
- Preserve the least-privileged database role and the existing QA/finalization checks.
- Review third-party provider terms, data handling, quotas, and billing before enabling integrations.

## Further documentation

- [Render deployment runbook](DEPLOY.md)
- [Cloudflare renderer guide](cloudflare/renderer-poc/README.md)
- [Cloudflare renderer migration contract](cloudflare/renderer-poc/MASTER_RENDER_MIGRATION.md)
