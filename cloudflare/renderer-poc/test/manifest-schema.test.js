import test from "node:test";
import assert from "node:assert/strict";
import { validateMasterRenderManifest, validateLegacySourceUrl, MASTER_RENDER_LIMITS } from "../src/manifest-schema.js";
import { validateMasterRenderManifest as validateContainerManifest } from "../container/compiler/manifest-schema.js";

const env = {
  R2_ACCOUNT_ID: "c90c05618514fcf4806369023473a1cc",
  ALLOWED_SOURCE_HOST_SUFFIXES: "r2.cloudflarestorage.com"
};
const now = Date.parse("2026-12-29T12:00:00.000Z");
const mediaUrl = "https://c90c05618514fcf4806369023473a1cc.r2.cloudflarestorage.com/story-frames/assets/scene-1.mp4?X-Amz-Signature=example";

function fixture(overrides = {}) {
  return {
    schemaVersion: 1,
    projectId: "project-1",
    jobId: "job-1",
    createdAt: "2026-12-29T11:59:00.000Z",
    expiresAt: "2026-12-29T13:00:00.000Z",
    output: {
      aspectRatio: "16:9", resolution: "1080p", fps: 30, videoCodec: "h264",
      videoProfile: "high", videoLevel: "4.1", pixelFormat: "yuv420p",
      audioCodec: "aac", audioSampleRate: 48000, audioChannels: 2,
      keyPrefix: "master-renders/project-1/job-1"
    },
    globalStyle: { time_of_day: "golden hour", palette: "warm amber", setting_world: "coastal village", camera_style: "cinematic", negative_rules: "no text artifacts", is_dark_night_mood: false },
    preferences: { burnSubtitles: true, enableMusicBed: false, captionStyle: "classic_clean", audioBedPreset: "ambient_subtle", sceneMotionMode: "hybrid_hero" },
    scenes: [{
      sceneNumber: 1, title: "Opening", durationSec: 12, cameraMovement: "Static Hold",
      transitionType: "cut", media: { videoClipUrl: mediaUrl }, captionCues: []
    }],
    callback: "render-completed-v1",
    ...overrides
  };
}

test("accepts a valid version 1 master manifest and preserves its scene timeline", () => {
  const result = validateMasterRenderManifest(fixture(), env, now);
  assert.equal(result.schemaVersion, 1);
  assert.equal(result.scenes.length, 1);
  assert.equal(result.scenes[0].media.videoClipUrl, mediaUrl);
});

test("preserves a bounded target duration through both worker and container validators", () => {
  for (const validate of [validateMasterRenderManifest, validateContainerManifest]) {
    const result = validate(fixture({
      output: { ...fixture().output, targetDurationSec: 60 }
    }), env, now);
    assert.equal(result.output.targetDurationSec, 60);

    for (const targetDurationSec of [0, 901, Number.NaN, "60"]) {
      assert.throws(() => validate(fixture({
        output: { ...fixture().output, targetDurationSec }
      }), env, now), /targetDurationSec/);
    }
  }
});

test("accepts supported 4:5 portrait manifests in both validators", () => {
  for (const validate of [validateMasterRenderManifest, validateContainerManifest]) {
    const result = validate(fixture({
      output: { ...fixture().output, aspectRatio: "4:5" }
    }), env, now);
    assert.equal(result.output.aspectRatio, "4:5");
  }
});

test("keeps legacy one-clip manifests independently valid", () => {
  assert.equal(validateLegacySourceUrl(mediaUrl, env), mediaUrl);
});

test("rejects unknown schema versions", () => {
  assert.throws(() => validateMasterRenderManifest(fixture({ schemaVersion: 2 }), env, now), /schemaVersion/);
});

test("rejects expired manifests", () => {
  assert.throws(() => validateMasterRenderManifest(fixture({ expiresAt: "2026-12-29T11:59:59.000Z" }), env, now), /expired/);
});

test("rejects future-created manifests outside clock tolerance", () => {
  assert.throws(() => validateMasterRenderManifest(fixture({ createdAt: "2026-12-29T12:06:00.000Z" }), env, now), /future/);
});

test("rejects zero and more than 150 scenes", () => {
  assert.throws(() => validateMasterRenderManifest(fixture({ scenes: [] }), env, now), /between 1 and 150/);
  const scenes = Array.from({ length: 151 }, (_, i) => ({
    sceneNumber: i + 1, title: "Scene", durationSec: 1, media: { imageUrl: mediaUrl }
  }));
  assert.throws(() => validateMasterRenderManifest(fixture({ scenes }), env, now), /between 1 and 150/);
});

test("rejects duplicate or out-of-order scene numbers", () => {
  const scenes = [
    { sceneNumber: 1, title: "One", durationSec: 1, media: { imageUrl: mediaUrl } },
    { sceneNumber: 1, title: "Duplicate", durationSec: 1, media: { imageUrl: mediaUrl } }
  ];
  assert.throws(() => validateMasterRenderManifest(fixture({ scenes }), env, now), /unique, ordered/);
});

test("rejects duration overflow and invalid transition or camera values", () => {
  assert.throws(() => validateMasterRenderManifest(fixture({
    scenes: Array.from({ length: 8 }, (_, i) => ({ sceneNumber: i + 1, title: "Long", durationSec: 120, media: { imageUrl: mediaUrl } }))
  }), env, now), /900 seconds/);
  assert.throws(() => validateMasterRenderManifest(fixture({
    scenes: [{ sceneNumber: 1, title: "Bad", durationSec: 1, transitionType: "shell; rm -rf /", media: { imageUrl: mediaUrl } }]
  }), env, now), /transitionType/);
  assert.throws(() => validateMasterRenderManifest(fixture({
    scenes: [{ sceneNumber: 1, title: "Bad", durationSec: 1, cameraMovement: "arbitrary-ffmpeg", media: { imageUrl: mediaUrl } }]
  }), env, now), /cameraMovement/);
});

test("rejects oversized captions and foreign or unsafe media URLs", () => {
  assert.throws(() => validateMasterRenderManifest(fixture({
    scenes: [{ sceneNumber: 1, title: "Captions", durationSec: 5, media: { imageUrl: mediaUrl },
      captionCues: [{ text: "x".repeat(1001), startSec: 0, endSec: 2 }] }]
  }), env, now), /invalid caption cue/);
  for (const badUrl of [
    "http://example.com/video.mp4",
    "https://user:pass@c90c05618514fcf4806369023473a1cc.r2.cloudflarestorage.com/story-frames/a.mp4",
    "https://attacker.r2.cloudflarestorage.com/story-frames/a.mp4",
    "https://c90c05618514fcf4806369023473a1cc.r2.cloudflarestorage.com/other-bucket/a.mp4"
  ]) {
    assert.throws(() => validateMasterRenderManifest(fixture({
      scenes: [{ sceneNumber: 1, title: "Unsafe", durationSec: 1, media: { imageUrl: badUrl } }]
    }), env, now), /story-frames R2 bucket/);
  }
});

test("rejects unsupported render presets and noncanonical output paths", () => {
  assert.throws(() => validateMasterRenderManifest(fixture({ output: { ...fixture().output, keyPrefix: "master-renders/other/job-1" } }), env, now), /keyPrefix/);
  assert.throws(() => validateMasterRenderManifest(fixture({ preferences: { ...fixture().preferences, captionStyle: "custom" } }), env, now), /captionStyle/);
  assert.throws(() => validateMasterRenderManifest(fixture({ preferences: { ...fixture().preferences, sceneMotionMode: "custom" } }), env, now), /sceneMotionMode/);
});

test("rejects invalid per-scene voice controls", () => {
  assert.throws(() => validateMasterRenderManifest(fixture({ scenes: [{ ...fixture().scenes[0], voicePace: 1.3 }] }), env, now), /voicePace/);
  assert.throws(() => validateMasterRenderManifest(fixture({ scenes: [{ ...fixture().scenes[0], pauseAfterSec: 2 }] }), env, now), /pauseAfterSec/);
  assert.throws(() => validateMasterRenderManifest(fixture({ scenes: [{ ...fixture().scenes[0], voiceEnergy: "shout" }] }), env, now), /voiceEnergy/);
});


test("rejects manifests missing fields required by the Render compiler global style type", () => {
  assert.throws(() => validateMasterRenderManifest(fixture({
    globalStyle: { time_of_day: "night" }
  }), env, now), /globalStyle.palette/);
  assert.throws(() => validateMasterRenderManifest(fixture({
    globalStyle: { ...fixture().globalStyle, is_dark_night_mood: "false" }
  }), env, now), /is_dark_night_mood/);
});

test("publishes explicit hard limits for callers and future tests", () => {
  assert.deepEqual(MASTER_RENDER_LIMITS, {
    maxManifestBytes: 1024 * 1024, maxScenes: 150,
    maxSceneDurationSec: 120, maxTotalDurationSec: 900
  });
});
