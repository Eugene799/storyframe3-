# AUTO-PUBLISHER SPEC (platform-agnostic, runs inside your own backend)

## Flow
1. Generator finishes a video and emits a `publish_job`: `{ video_url, plan (ViralPlan), platforms[], user_id }`.
2. Metadata Writer runs (system prompt + metadata_schema.json) and returns ViralMetadata.
3. Quality gate: if `check.scores.honesty < 8` or `check.scores.relevance < 8`, rewrite once. If it still fails, set job status to `needs_review` and stop.
4. Convert `subtitles.cues` to an SRT file (see below).
5. Publish to each platform in `platforms[]` through its own adapter.
6. Stagger posts: add a random 5-45 minute delay between platforms so they do not all land at once.
7. Save results to the database and feed titles and patterns back into `recent_outputs` for the next run.

## Job object
```json
{
  "job_id": "uuid",
  "user_id": "string",
  "video_url": "https://...",
  "thumbnail_url": "https://...",
  "platforms": ["youtube", "tiktok", "instagram_reels", "x", "farcaster"],
  "status": "queued | writing_metadata | needs_review | publishing | done | failed",
  "metadata": {},
  "results": [
    { "platform": "youtube", "status": "published", "post_id": "", "url": "", "published_at": "" }
  ],
  "attempts": 0
}
```

## Platform adapters (one module each, same interface)
Interface: `publish({ video_url, thumbnail_url, title, description, tags, hashtags, subtitles_srt }) -> { post_id, url }`

- **YouTube / Shorts:** YouTube Data API v3, `videos.insert` with OAuth. Set title, description, tags, then `captions.insert` for the SRT and `thumbnails.set`. Shorts: vertical video under 60s, include #Shorts.
- **TikTok:** TikTok Content Posting API. Caption = title line + hashtags.
- **Instagram Reels:** Instagram Graph API (create media container, then publish). Caption = description + hashtags.
- **X:** X API v2 media upload then post. One punchy line plus link, 0-2 hashtags.
- **Farcaster:** Neynar API cast with video embed. One line, no hashtag stuffing.

Each platform needs its own app approval and OAuth tokens. Store tokens encrypted per user and refresh automatically.

## SRT conversion (JavaScript)
```js
function toTime(s) {
  const ms = Math.round((s % 1) * 1000);
  const t = Math.floor(s);
  const h = String(Math.floor(t / 3600)).padStart(2, "0");
  const m = String(Math.floor((t % 3600) / 60)).padStart(2, "0");
  const sec = String(t % 60).padStart(2, "0");
  return `${h}:${m}:${sec},${String(ms).padStart(3, "0")}`;
}

export function cuesToSrt(cues) {
  return cues
    .map((c, i) => `${i + 1}\n${toTime(c.start)} --> ${toTime(c.end)}\n${c.text}\n`)
    .join("\n");
}
```

## Reliability rules
- Retry failed uploads up to 3 times with exponential backoff (1m, 5m, 20m).
- One platform failing must not block the others.
- Idempotency: store `job_id + platform`, never double-post on retry.
- Respect each platform's rate and daily upload limits; queue the overflow.
- Keep a manual review mode: when on, jobs stop at `needs_review` and publish only after approval.
- Log every publish with timestamp, platform, post URL, and the title pattern used.

## Compliance
- Disclose AI-generated content wherever the platform offers an AI label (YouTube, TikTok, and Instagram all have one). Turn it on.
- Never post claims the video does not deliver; the honesty gate exists for this.
