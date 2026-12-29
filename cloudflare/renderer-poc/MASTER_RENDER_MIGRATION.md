# Cloudflare full-master renderer migration contract

Status: implementation plan; no production routing is enabled.

## Objective

Move only the final FFmpeg master compilation from the Render web process to the Cloudflare renderer. Keep the existing StoryFrame production worker responsible for the 12 production stages (planning, provider calls, media generation, narration, captions, QA decisions, and database lifecycle). The existing Render master compiler remains the rollback path until the Cloudflare implementation passes parity and failure-recovery tests.

The current renderer is a one-source-clip transcoder. It is not a master compiler and must not receive production timeline jobs.

## Findings from the current implementation

The Render compiler in `src/lib/media-compiler.ts` accepts up to `MAX_SCENES` scene inputs and builds a multi-input FFmpeg filter graph. It supports scene image/video/audio, trims, narration, captions, camera motion, transitions, overlays, music beds, subtitle burn-in, H.264 High / Level 4.1 / 30fps, AAC 48kHz stereo, and post-render QA. It uses Node child processes, local temporary files, and helper modules from `src/lib`.

The deployed Cloudflare container currently accepts only `{ sourceUrl }`, downloads one MP4, transcodes it, and returns a single MP4 stream. The queue manifest currently has a 32 KiB limit. The existing queue consumer persists the output to R2 and writes status, but does not update StoryFrame's database.

## Versioned job contract

Use a versioned, JSON-only manifest. Do not embed media bytes or base64 payloads. Every media reference must be a short-lived HTTPS URL for an object in the configured `story-frames` R2 bucket, or a separately approved first-party asset origin.

Top-level fields:

- `schemaVersion`: integer, initially `1`.
- `projectId`, `jobId`: bounded opaque identifiers; the pair is the idempotency key.
- `createdAt`, `expiresAt`: ISO timestamps; reject expired jobs.
- `output`: aspect ratio, resolution, fps (30), target video codec/profile/level, audio codec/sample rate/channels, and output key prefix.
- `globalStyle`: validated style-bible fields required by the compiler; no executable expressions or arbitrary FFmpeg arguments.
- `preferences`: normalized caption style, audio bed preset, subtitle-burn setting, and music-bed setting.
- `scenes`: ordered array, maximum 150. Each scene contains scene number, title, duration, optional exact duration and trims, narration text, audio cue, caption cues, camera movement enum/string from the existing allowlist, transition enum/string from the existing allowlist, bounded text overlay, and optional image/video/audio media references.
- `callback`: optional fixed StoryFrame callback route identifier, not an arbitrary URL. Callback destination is configured server-side.

The initial manifest cap should be raised only after measuring representative 150-scene payloads. Set a hard cap (proposed 1 MiB) and per-field/per-array limits. Reject unknown schema versions, duplicate/out-of-order scene numbers, invalid durations, invalid timestamps, unsupported presets, and unknown FFmpeg-affecting values.

## Rendering and storage contract

1. Render service validates HMAC, timestamp, exact request bytes, schema version, identifiers, expiry, scene count, and idempotency before queue acceptance.
2. Queue consumer writes `pending` then `running` status. Duplicate deliveries must return the existing completed result or resume a safely checkpointed phase; never create duplicate final assets.
3. Container materializes media into an isolated temporary directory. It must validate every URL independently, disable redirects, enforce HTTPS/host/bucket allowlists, enforce per-file and aggregate byte caps, and clean up on every exit path.
4. Port the compiler's behavior, not its unsafe process assumptions. Keep FFmpeg arguments as arrays (never shell strings), validate all user-controlled values against allowlists, and bound subprocess time, stdout/stderr, disk use, memory, scene count, and output size.
5. Produce the same target export contract as Render: H.264 High Profile Level 4.1, 30fps, yuv420p, AAC 48kHz stereo when audio exists, faststart MP4. Run ffprobe and the same post-render QA thresholds before marking the job completed.
6. Stream or multipart-upload the final file to R2 without buffering the entire MP4 in Worker memory. Persist object key, ETag, byte size, exact duration, codec metadata, dimensions, scene count, and QA report.
7. Mark `completed` only after the R2 object and status record are verified. On permanent failure write a bounded, sanitized error and terminal status; retry transient failures with capped attempts and a DLQ.

## Long-form execution and queue limits

The product permits long-form projects up to 900 seconds and 150 scenes. A single queue delivery/render request must not be assumed to fit within the queue consumer's wall-clock limit. Benchmark cold start, downloads, encode, QA, and upload for short-form and long-form fixtures.

If a full master cannot reliably complete inside the supported execution window, use durable phase checkpoints (asset preparation, scene-segment renders, final concat/transition pass, QA, R2 commit). Each phase must be independently idempotent and checkpoint its R2 artifacts. Do not split at arbitrary points that break cross-scene transitions, music continuity, narration timing, or global subtitles; define explicit overlap/offset rules and compare against the monolithic reference output. Long-form support is not complete until this is proven.

## StoryFrame integration and rollback

- Keep the production worker as the orchestrator. It should submit a fully materialized, validated timeline only when the `final_rendering` stage is ready.
- Add a server-side feature flag defaulting to the existing Render compiler. Do not expose a client-controlled renderer selector.
- Store the external renderer job ID and status on the render job record. Use idempotent transitions so callback retries cannot double-create assets, double-charge credits, or overwrite a newer render.
- Prefer authenticated callback delivery to the existing app API; if callback delivery is unavailable, use bounded polling from the production worker. Do not let Cloudflare call arbitrary callback URLs supplied in the manifest.
- On dispatch failure or renderer terminal failure, preserve the existing Render compiler fallback. Do not mark the production stage complete until a verified final asset and QA report are persisted.
- Keep the existing user credit reservation/refund rules unchanged. A renderer retry must never trigger a second credit deduction.
- Enable traffic only after parity tests pass; start with internal test projects and a small canary, then expand. Keep one-step rollback to the Render compiler.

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
- Routing current production projects to the one-clip POC.
- Creating a paid Render background worker or changing billing.
- Removing the Render compiler before verified Cloudflare parity.
