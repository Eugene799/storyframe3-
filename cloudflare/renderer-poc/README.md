# StoryFrame Cloudflare FFmpeg renderer proof of concept

This is an isolated infrastructure proof of concept. It is not connected to the production render route and does not change StoryFrame credits, projects, or the Render service.

## What it tests

- A dedicated bearer secret protects the Worker endpoint.
- A Durable Object starts an on-demand Linux Container.
- The container downloads one short-lived HTTPS source asset from an allowlisted Cloudflare R2 host.
- FFmpeg creates H.264 High Profile, Level 4.1, 30fps output and AAC 48kHz audio when the source has audio.
- FFprobe verifies the output before it is accepted.
- The Worker streams the resulting MP4 into the existing R2 bucket `story-frames` and returns its actual object key, ETag, and byte size.

The first milestone handles one source clip, not a complete multi-scene StoryFrame master.

## Prerequisites

- Cloudflare Workers Paid with Containers enabled.
- The existing R2 bucket `story-frames` (already provisioned).
- Docker running locally for the first container image build.
- A current Node.js version supported by Wrangler.

## Configure and deploy

From this directory:

    npm install
    npx wrangler secret put RENDERER_SHARED_SECRET
    npx wrangler deploy

Use a long random secret dedicated to this proof of concept. Never reuse Firebase, R2, Deepgram, or application secrets. Do not commit secrets.

Check the Worker `/health` endpoint, then submit a short-lived signed HTTPS URL for a small MP4 stored in the configured R2 account. The URL hostname must end in `r2.cloudflarestorage.com` unless you intentionally configure a different trusted suffix in `ALLOWED_SOURCE_HOST_SUFFIXES`.

Example request body:

    {"projectId":"poc-project","jobId":"smoke-001","sourceUrl":"https://<account>.r2.cloudflarestorage.com/<bucket>/<object>?<signed-query>"}

Send it to `/render` with `Authorization: Bearer <RENDERER_SHARED_SECRET>` and `Content-Type: application/json`.

The response contains an R2 object key, ETag, and verified byte size. It does not return a public URL. StoryFrame can use its existing R2 S3 client to create a short-lived download URL after the object key is persisted.

## Guardrails

- One input clip per request; input and output are capped at 512 MiB.
- Source URLs must use HTTPS and this account's exact R2 endpoint (`<account-id>.r2.cloudflarestorage.com`); credentials, custom ports, fragments, and redirects are rejected.
- The Worker rejects non-JSON manifests and caps the request body at 32 KiB before parsing. The container independently caps its manifest body at 32 KiB and validates the R2 host suffix.
- FFmpeg is limited to 12 minutes.
- Output is not recorded as a StoryFrame render job, attached to a scene, or charged to a user.
- This is not yet a queue-backed production renderer. Production work needs durable queue dispatch, idempotent job completion, authenticated callbacks, and recovery tests.

## Next milestone

After a successful Cloudflare smoke test, port the full StoryFrame master compiler into a job-oriented container contract, add queue-backed dispatch and idempotent completion callbacks, and introduce production routing behind a feature flag. Keep the Render compiler as the rollback path until end-to-end quality and failure recovery pass.
