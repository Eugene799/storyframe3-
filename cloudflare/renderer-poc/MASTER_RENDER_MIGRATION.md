# Cloudflare full-master renderer migration contract

Status: Cloudflare master-renderer deployment and a two-scene live queue smoke test are complete. Production routing remains on Render; application dispatch/finalization and parity/reliability release gates remain open.

## Objective

Move only the final FFmpeg master compilation from the Render web process to the Cloudflare renderer. Keep StoryFrame's production worker responsible for the 12 production stages (planning, provider calls, media generation, narration, captions, QA decisions, and database lifecycle). The existing Render master compiler remains the rollback path until Cloudflare passes parity and failure-recovery tests.

The deployed Cloudflare Worker accepts versioned multi-scene master manifests. It has completed a live two-scene Queue -> Durable Object -> Container -> FFmpeg -> R2 smoke test. The smoke fixture used the container's generated fallback visual and synthetic music bed; signed R2 input-media downloads and project-level parity remain unverified.

## Findings from the current implementation

The Render compiler in `src/lib/media-compiler.ts` accepts multi-scene inputs and builds a multi-input FFmpeg filter graph. It supports scene image/video/audio, trims, narration, captions, camera motion, transitions, overlays, music beds, subtitle burn-in, H.264 High / Level 4.1 / 30fps, AAC 48kHz stereo, and post-render QA.

The Cloudflare Worker validates HMAC-signed requests, validates legacy and schemaVersion 1 master manifests, dispatches through the configured Queue, starts the FFmpeg container through a Durable Object, validates compiler output/QA metadata, and stores master MP4 output plus status metadata in the `story-frames` R2 bucket. The production Render route still invokes `compileRealMp4MasterFromScenes` directly; no production dispatch to Cloudflare is enabled.

## Versioned job contract

Use a versioned, JSON-only manifest. Do not embed media bytes or base64 payloads. Every supplied media reference must be a short-lived HTTPS URL for an object in the configured `story-frames` R2 bucket.

Top-level fields:

- `schemaVersion`: integer, initially `1`.
- `projectId`, `jobId`: bounded opaque identifiers; the pair is the idempotency key.
- `createdAt`, `expiresAt`: ISO timestamps; reject expired jobs.
- `output`: aspect ratio, resolution, fps (30), target video codec/profile/level, audio codec/sample rate/channels, and output key prefix.
- `globalStyle`: validated style-bible fields required by the compiler; no executable expressions or arbitrary FFmpeg arguments.
- `preferences`: normalized caption style, audio bed preset, subtitle-burn setting, and music-bed setting.
- `scenes`: ordered array, maximum 150. Each scene contains scene number, title, duration, optional trims, narration text, audio cue, caption cues, allowlisted camera movement and transition, bounded text overlay, and optional image/video/audio media references.
- `callback`: optional fixed StoryFrame callback route identifier, not an arbitrary URL. Callback destination is configured server-side.

The hard manifest cap is 1 MiB. Per-field and per-array limits are enforced. Reject unknown schema versions, duplicate/out-of-order scene numbers, invalid durations, invalid timestamps, unsupported presets, and unknown FFmpeg-affecting values.

## Rendering and storage contract

1. The Worker validates HMAC, timestamp, exact request bytes, schema version, identifiers, expiry, scene count, and manifest limits before queue acceptance.
2. Queue processing writes `pending` then `running` status. Duplicate deliveries must return the existing completed result or resume a safely checkpointed phase; never create duplicate final assets.
3. The container materializes supplied media into an isolated temporary directory. It validates every URL independently, disables redirects, enforces HTTPS/host/bucket allowlists and byte caps, and cleans up on every exit path.
4. Keep FFmpeg arguments as arrays (never shell strings), validate user-controlled values against allowlists, and bound subprocess time, stdout/stderr, disk use, memory, scene count, and output size.
5. Produce the target export contract: H.264 High Profile Level 4.1, 30fps, yuv420p, AAC 48kHz stereo when audio exists, faststart MP4. Run ffprobe and post-render QA before marking the job completed.
6. Stream or multipart-upload the final file to R2 without buffering the entire MP4 in Worker memory. Persist object key, ETag, byte size, exact duration, codec metadata, dimensions, scene count, and QA report.
7. Mark `completed` only after the R2 object and status record are verified. On permanent failure write a bounded, sanitized error and terminal status; retry transient failures with capped attempts and a DLQ.

## Long-form execution and queue limits

The product permits long-form projects up to 900 seconds and 150 scenes. A single queue delivery/render request must not be assumed to fit within the supported wall-clock duration. Benchmark cold start, downloads, encode, QA, and upload for short-form and long-form fixtures.

If a full master cannot reliably complete inside the supported execution window, use durable phase checkpoints (asset preparation, scene-segment renders, final concat/transition pass, QA, R2 commit). Each phase must be independently idempotent and checkpoint its R2 artifacts. Preserve cross-scene transitions, music continuity, narration timing, and global subtitles. Long-form support is not complete until this is proven.

## StoryFrame integration and rollback

- Keep the production worker as orchestrator. Submit a fully materialized, validated timeline only when the `final_rendering` stage is ready.
- Add a server-side feature flag defaulting to the existing Render compiler. Do not expose a client-controlled renderer selector.
- Persist the Cloudflare job ID and status on the render job record. Use idempotent transitions so retries cannot double-create assets, double-charge credits, or overwrite a newer render.
- Prefer authenticated callback delivery to the existing app API; otherwise use bounded polling from a trusted server process. Do not allow arbitrary callback URLs from the manifest.
- On dispatch failure or renderer terminal failure, preserve the existing Render compiler fallback. Do not mark the production stage complete until a verified final asset and QA report are persisted.
- Keep credit reservation/refund rules unchanged. A renderer retry must never trigger a second credit deduction.
- Enable traffic only after parity tests pass; start with internal projects and a small canary, then expand. Keep one-step rollback to Render.

## Required test gates

1. Schema tests: malformed JSON, oversized manifests, unknown versions, 0/151 scenes, duplicate scene numbers, invalid timing, oversized caption/overlay fields, unknown presets, and expired manifests.
2. URL/security tests: HTTP, credentials, custom ports, fragments, redirects, foreign R2 account, wrong bucket, DNS/SSRF edge cases, and expired signed URLs.
3. Compiler parity fixtures: still-only, mixed image/video, narration-only audio, music bed, captions, each caption preset, transitions, overlays, 9:16, 16:9, 1:1, 1080p eligible cases, and max-scene long-form.
4. Output QA: ffprobe codec/profile/level/fps/audio sample rate, exact duration tolerance, black/silent segments, visual QA, file integrity, and R2 ETag/size verification.
5. Reliability: duplicate enqueue, duplicate delivery, worker/container restart, timeout, partial upload, R2 failure, callback retry, DLQ replay, and fallback without double charging.
6. Load/cost: cold and warm execution timings, peak memory/disk, container sizing, aggregate download size, output size, and per-render Cloudflare cost.

## Explicit non-goals

- Moving the 12-stage StoryFrame production pipeline to Cloudflare.
- Replacing Render's web/API/auth/database service.
- Routing production projects before the integration and release gates pass.
- Creating a paid Render background worker or changing billing.
- Removing the Render compiler before verified Cloudflare parity.
