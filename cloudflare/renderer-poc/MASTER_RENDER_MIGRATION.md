# Cloudflare full-master renderer migration contract

Status: Cloudflare master renderer is deployed and its live two-scene queue smoke test passed. The Render API now has a disabled-by-default authenticated dispatch/status/finalization path. Production routing remains on the existing Render compiler until parity and reliability gates pass.

## Objective

Move only final FFmpeg master compilation from the Render web process to the Cloudflare renderer. Keep StoryFrame's production worker responsible for its 12 production stages (planning, provider calls, media generation, narration, captions, QA decisions, and database lifecycle). The existing Render master compiler remains the rollback path.

The live smoke fixture used a generated fallback visual and synthetic music bed. A local offline parity regression now compares both compiler copies with the same still-image and audio fixture; deployed-container parity, signed R2 input-media downloads, and the full project/media matrix remain unverified.

## Current implementation

- Worker HMAC-authenticated `POST /enqueue` and `GET /status`.
- Queue -> Durable Object -> FFmpeg Container -> R2 master MP4.
- Versioned schema v1 validation, bounded media inputs, compiler QA, and Worker-side output metadata checks.
- Render API opt-in dispatch helper in `src/lib/cloudflare-master-render.ts`.
- Existing authenticated `POST /api/render` can enqueue Cloudflare work only when `CLOUDFLARE_MASTER_RENDER_ENABLED=true` and required credentials/storage configuration are present.
- Existing authenticated `GET /api/render?jobId=...` polls the Cloudflare job and finalizes the render job, project, and asset after validating output metadata and the R2 object.
- Terminal queue failure is finalized as a failed render and refunds the matching credit-ledger deduction under a locked render-job transaction.
- If source media is not already in the expected account's `story-frames` R2 bucket, the API uses the established Render compiler path instead.
- The feature flag is not enabled by this code change. Render remains the production default.

## Enablement prerequisites (do not enable yet)

- `CLOUDFLARE_MASTER_RENDER_ENABLED=true` (explicit server-side opt-in only).
- `CLOUDFLARE_RENDERER_HMAC_SECRET` (same dedicated HMAC secret as the Worker; never expose or log it).
- `CLOUDFLARE_ACCOUNT_ID` or `R2_ACCOUNT_ID`.
- `CLOUDFLARE_R2_BUCKET_NAME=story-frames`.
- Optional `CLOUDFLARE_RENDERER_URL`; defaults to the deployed StoryFrame renderer Worker URL.

No client-controlled renderer switch is accepted. The feature remains disabled until CI, live signed-source-media tests, parity, and failure-recovery checks pass.

## Versioned job contract

- `schemaVersion`: integer, initially `1`.
- `projectId`, `jobId`: bounded opaque identifiers; pair is the idempotency key.
- `createdAt`, `expiresAt`: ISO timestamps; reject expired jobs.
- `output`: aspect ratio, resolution, fps (30), video/audio profile, optional target duration (1–900 seconds), and canonical R2 output key prefix.
- `globalStyle`: validated style-bible fields; no executable expressions or arbitrary FFmpeg arguments.
- `preferences`: normalized caption style, audio bed preset, subtitle-burn setting, and music-bed setting.
- `scenes`: ordered array, maximum 150; each includes scene number, title, duration, optional trims, narration, audio cue, caption cues, allowlisted camera movement/transition, bounded overlay, and optional image/video/audio media references.
- Media URLs must be short-lived HTTPS URLs for this account's `story-frames` R2 bucket.

The manifest cap is 1 MiB. The total duration is at most 900 seconds and each scene is at most 120 seconds.

## Render and storage contract

1. Worker validates HMAC, timestamp, exact request bytes, schema version, identifiers, expiry, scene count, and manifest limits.
2. Queue processing writes `pending` then `running`; retries and dead-letter failure are bounded.
3. Container downloads supplied media into an isolated temporary directory, validates every URL, disables redirects, enforces host/bucket and byte limits, and cleans up.
4. FFmpeg arguments remain arrays; user-controlled values are allowlisted; subprocess time, output, disk, memory, and file sizes are bounded.
5. Output must satisfy H.264 High Level 4.1, 30fps, yuv420p, AAC 48kHz stereo, ffprobe metadata, and compiler QA.
6. Worker writes MP4 and metadata to R2, then publishes a completed status record with object key, ETag, size, codec, scene count, duration, and QA status.

## StoryFrame finalization and rollback

- Credit deduction occurs once before dispatch; the renderer request ID is stored in the credit-ledger metadata.
- Render job stores a stable `cloudflare_master_v1_<requestId>` external ID.
- The authenticated status endpoint polls Cloudflare; it validates the exact expected output key, codecs, scene count, QA status, duration, and byte count.
- StoryFrame obtains a signed R2 URL and verifies the object using a one-byte range GET before finalization.
- A database transaction locks the render job and writes the completed job, asset, and project final URL atomically. Concurrent pollers cannot create duplicate assets.
- A terminal queue failure locks the job, marks it failed, and refunds the matching credit deduction once.
- Source media outside the expected R2 bucket stays on the existing Render compiler path.
- Render remains the rollback compiler. Do not switch traffic before parity and reliability gates pass.

## Required test gates

1. Schema/security: malformed/oversized manifests, unknown versions, 0/151 scenes, duplicate/out-of-order scene numbers, invalid timing, invalid presets, unsafe URLs, foreign account/bucket, redirects, and expired signatures.
2. Real media parity: still-only, mixed image/video, narration, music, captions, each caption preset, transitions, overlays, 9:16, 16:9, 1:1, and representative documentary/devotional/fiction/animation/tech explainer projects.
3. Output QA: ffprobe codec/profile/level/fps/audio sample rate, duration tolerance, black/silent segments, visual QA, file integrity, and R2 size/ETag verification.
4. Reliability: duplicate enqueue/delivery, concurrent status polls, container restart, timeout, partial upload, R2 failure, DLQ replay, finalization retry, and fallback without double charging.
5. Long-form/cost: cold/warm execution, max-scene/max-duration, peak memory/disk, download/output sizes, and Cloudflare cost.

The local offline parity regression currently covers only a two-scene still-image fixture with generated audio, subtitles, and target-duration handling. It is a compiler-copy consistency check, not completion of the deployed parity gates above.

## Explicit non-goals

- Moving the 12-stage production pipeline to Cloudflare.
- Replacing Render's web/API/auth/database service.
- Routing production projects before all release gates pass.
- Creating a paid Render worker or changing billing.
- Removing Render compiler before verified Cloudflare parity.
