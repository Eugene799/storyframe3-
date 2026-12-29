# StoryFrame Cloudflare FFmpeg renderer proof of concept

This is an isolated infrastructure proof of concept. It is not connected to the production render route and does not change StoryFrame credits, projects, or the Render service.

## What it tests

- A dedicated bearer secret protects the Worker enqueue and status endpoints.
- A Cloudflare Queue durably dispatches one-clip render jobs to a single-concurrency consumer.
- The consumer starts an on-demand Linux Container through a Durable Object.
- The container downloads one short-lived HTTPS source asset from the existing R2 bucket `story-frames`.
- FFmpeg creates H.264 High Profile, Level 4.1, 30fps output and AAC 48kHz audio when the source has audio.
- FFprobe verifies the output before it is accepted.
- The Worker streams the resulting MP4 into `story-frames`, then writes an R2 status manifest with the object key, ETag, byte size, and codec metadata.
- Duplicate queue deliveries recover from an already-written output object instead of rendering it again. Failed messages are retried and then routed to a dead-letter queue.

The milestone handles one source clip, not a complete multi-scene StoryFrame master. The queue consumer waits for the one-clip render; Cloudflare Queues currently allows up to 15 minutes of consumer wall-clock duration. The container's FFmpeg timeout is 12 minutes, leaving limited time for cold start, source download, and R2 upload. This is a POC limit, not a production master-render design.

## Prerequisites

- Cloudflare Workers Paid with Containers enabled.
- The existing R2 bucket `story-frames`.
- Docker running locally for the container image build.
- A current Node.js version supported by Wrangler.

## Configure and deploy

From this directory, create the two queue resources once:

    npx wrangler queues create storyframe-render-jobs
    npx wrangler queues create storyframe-render-jobs-dlq

Then configure the Worker secret and deploy:

    npm install
    npx wrangler secret put RENDERER_SHARED_SECRET
    npx wrangler deploy

Use a long random secret dedicated to this proof of concept. Never reuse Firebase, R2, Deepgram, or application secrets. Do not commit secrets.

**Do not deploy or start a Container until the user explicitly approves the paid runtime and a signed source MP4 is ready.** CI only validates JavaScript syntax, Wrangler configuration with `--dry-run`, and the Docker image build; it does not create queues, deploy the Worker, or start a Container.

## Enqueue and inspect a job

The source URL must be a short-lived signed HTTPS URL for an object in this account's `story-frames` bucket. The Worker rejects other buckets, other account endpoints, credentials, custom ports, fragments, and redirects.

Submit a job to `/enqueue` with `Authorization: Bearer <RENDERER_SHARED_SECRET>` and `Content-Type: application/json`:

    {"projectId":"poc-project","jobId":"smoke-001","sourceUrl":"https://<account>.r2.cloudflarestorage.com/story-frames/<object>?<signed-query>"}

The endpoint returns HTTP 202 after queue acceptance. Query `/status?projectId=poc-project&jobId=smoke-001` with the same bearer authorization to read the R2-backed state:

- `pending` — accepted by the queue.
- `running` — a consumer is processing it.
- `completed` — the MP4 is in R2 and the status manifest includes its actual object key, ETag, and size.
- `failed` — the message exhausted retries and reached the dead-letter consumer.

The status endpoint is not a public media URL. StoryFrame can use its existing R2 S3 client to create a short-lived download URL after the object key is persisted.

## Guardrails

- One input clip per job; input and output are capped at 512 MiB.
- Queue batch size and consumer concurrency are both one to avoid concurrent use of the single POC renderer.
- Main queue retries three times with a 30-second retry delay, then sends exhausted messages to the dead-letter queue.
- The Worker validates the exact account R2 hostname and the `story-frames` bucket path. The container independently validates HTTPS and the R2 host suffix.
- The Worker rejects non-JSON manifests and caps request bodies at 32 KiB before parsing.
- The container independently caps its manifest body at 32 KiB.
- FFmpeg is limited to 12 minutes.
- Output is not recorded as a StoryFrame render job, attached to a scene, or charged to a user.
- This is not yet a production queue integration. Production work still needs authenticated Render dispatch, durable callback or polling integration, database idempotency, full master compilation, and failure-recovery tests.

## Next milestone

After the user approves a paid Cloudflare smoke test, validate one signed source clip through queue dispatch, Container rendering, R2 output, and status polling. Then port the full StoryFrame master compiler into a job-oriented contract, integrate authenticated Render completion and idempotent job finalization, and introduce production routing behind a feature flag. Keep the Render compiler as the rollback path until end-to-end quality and failure recovery pass.
