# StoryFrame Cloudflare FFmpeg renderer

The Cloudflare master renderer is deployed and has passed a live two-scene Queue -> Durable Object -> Container -> FFmpeg -> R2 smoke test. The StoryFrame Render API now contains an authenticated, server-side, **disabled-by-default** dispatch/finalization path. Production requests continue to use the existing Render compiler unless the explicit server feature flag and all storage/auth prerequisites are configured.

## Renderer architecture

- Timestamped HMAC signatures protect Worker enqueue and status endpoints. Signatures cover method, path/query, timestamp, and SHA-256 of the exact request body.
- A Cloudflare Queue dispatches render jobs to a single-concurrency consumer; failed deliveries retry and then reach a dead-letter queue.
- A Durable Object starts an on-demand Linux Container with FFmpeg and FFprobe.
- The original one-clip manifest remains supported.
- Versioned `schemaVersion: 1` master manifests are validated at enqueue and again inside the container. Supplied media must be short-lived HTTPS URLs for this account's `story-frames` R2 bucket.
- The Render multi-scene compiler and its scene-planning, style-bible, production-preset, and visual-QA modules are vendored into the container.
- Master renders compile scenes, camera movement, narration timing, captions, overlays, transitions, synthesized music beds, and post-render QA.
- Master output is stored at `master-renders/{projectId}/{jobId}/master.mp4`; status includes output size, ETag, codec, scene count, duration, and QA status.

## Deployment and live smoke-test result

The feature-branch deployment completed successfully on 2026-12-29. Deployed Worker version: `f08d92f3-d823-4133-89de-b9f38a74774a`.

The live smoke test enqueued and completed a two-scene render in `story-frames`:

- Status: `completed`
- Codecs: H.264 / AAC
- Scene count: 2
- Duration: 4.788 seconds
- Output size: 128,012 bytes
- Compiler QA: passed

The original smoke fixture used a generated fallback visual and synthetic music bed. A second, explicitly confirmed GitHub Actions workflow is now prepared to upload a PNG and PCM WAV to the private `story-frames` bucket using the repository's existing `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_R2_ACCESS_KEY_ID`, `CLOUDFLARE_R2_SECRET_ACCESS_KEY`, and `RENDERER_HMAC_SECRET` Actions secrets; generate short-lived signed GET URLs; verify both URLs; and render them through the live Worker. It removes the temporary source objects after the render attempt. This signed-source test has not yet been run. Visual/audio parity against a Render-produced project remains a separate release gate.

A local offline parity regression now runs the same checked-in two-scene still-image fixture and generated WAV through both compiler copies. It checks H.264/AAC metadata, compiler QA, target-duration agreement, matching caption cues, audio correlation of at least 0.9999, and video SSIM of at least 0.99. It uses the locally installed FFmpeg and does not verify the deployed container image, signed R2 downloads, or the broader project/media matrix.

## StoryFrame API integration (implemented, disabled by default)

The existing authenticated `POST /api/render` route can submit a versioned master manifest to Cloudflare. The API:

1. Deducts the normal master-render credit cost once and records a renderer request ID in the credit ledger metadata.
2. Builds the manifest from the project timeline and signs fresh source URLs for objects already stored in `story-frames`. If any source is external or not in that R2 bucket, it safely continues through the existing Render compiler.
3. Creates a queued `render_jobs` row and submits the manifest with the dedicated HMAC signature.
4. Returns HTTP 202 with the render job ID. The existing authenticated `GET /api/render?jobId=...` status endpoint polls Cloudflare.
5. On completion, validates object key, QA status, codecs, scene count, duration, and byte count; verifies the R2 object through a signed range request; then atomically finalizes the render job, project, and asset record.
6. On terminal queue failure, atomically marks the job failed and refunds the original credit deduction once.

The server-side feature flag is `CLOUDFLARE_MASTER_RENDER_ENABLED=true`. The path also requires `CLOUDFLARE_RENDERER_HMAC_SECRET`, `CLOUDFLARE_ACCOUNT_ID` (or `R2_ACCOUNT_ID`), and `CLOUDFLARE_R2_BUCKET_NAME=story-frames`. The renderer URL can be overridden with `CLOUDFLARE_RENDERER_URL`; otherwise it uses the deployed Worker URL. **Do not enable the flag in production yet.** The integration must first pass CI, signed-R2-source tests, Render-vs-Cloudflare parity, and reliability checks. No client-supplied renderer selector exists.

## Remaining release gates

- Complete full CI/typecheck for the new dispatch and finalization path.
- Exercise real signed R2 image/video/audio source URLs and compare output against Render-produced references.
- Verify duplicate enqueue/delivery, queue retry/DLQ, worker/container restart, timeout, expired source URLs, partial R2 upload/recovery, and finalization retry.
- Test credit reservation/refund and concurrent status polling against a real test project.
- Benchmark maximum-duration/maximum-scene projects, cold starts, memory/disk, and render cost.
- Keep Render as production path and rollback option until all gates pass.

## Manifest contract

- `schemaVersion: 1`; safe project/job IDs; short-lived creation/expiry timestamps.
- H.264 High Level 4.1, 30fps, yuv420p, AAC 48kHz stereo; optional target duration from 1 to 900 seconds.
- 1–150 ordered scenes; no scene longer than 120 seconds; total no longer than 900 seconds.
- Required global style fields and allowlisted compiler preferences.
- Optional narration, caption cues, overlays, camera movement, transitions, voice pace/energy, trims, and R2 media URLs.
- Maximum manifest size 1 MiB; input/output files capped at 512 MiB.
