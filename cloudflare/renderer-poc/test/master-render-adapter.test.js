import test from "node:test";
import assert from "node:assert/strict";
import { toCompilerMasterParams } from "../src/master-render-adapter.js";
import { toCompilerMasterParams as containerAdapter } from "../container/compiler/master-render-adapter.js";
import { readResponseBodyWithLimit, validateSafeExternalUrl } from "../container/compiler/safe-url.ts";

function manifest(overrides = {}) {
  return {
    schemaVersion: 1,
    globalStyle: {
      time_of_day: "golden hour",
      palette: "warm amber",
      setting_world: "coastal village",
      camera_style: "cinematic",
      negative_rules: "no text artifacts",
      is_dark_night_mood: false
    },
    output: { aspectRatio: "16:9", resolution: "1080p", fps: 30, targetDurationSec: 60 },
    preferences: {
      enableMusicBed: true,
      burnSubtitles: true,
      captionStyle: "classic_clean",
      audioBedPreset: "ambient_subtle"
    },
    scenes: [{
      sceneNumber: 1,
      title: "Opening",
      durationSec: 8,
      cameraMovement: "Static Hold",
      transitionType: "fade",
      trimStartSec: 0.5,
      trimEndSec: 7.5,
      narrationText: "A new story begins.",
      audioCue: "soft ambient",
      captionCues: [{ text: "A new story begins.", startSec: 0, endSec: 3 }],
      textOverlay: "THE BEGINNING",
      voicePace: 1.05,
      pauseAfterSec: 0.4,
      voiceEnergy: "calm",
      media: {
        imageUrl: "https://example.invalid/scene.png",
        videoClipUrl: "https://example.invalid/scene.mp4",
        audioClipUrl: "https://example.invalid/voice.mp3"
      }
    }],
    ...overrides
  };
}

test("renderer URL validation blocks private IPv4, IPv6, metadata, and local hosts", () => {
  for (const url of [
    "http://127.0.0.1/",
    "http://10.0.0.1/",
    "http://172.16.0.1/",
    "http://192.168.1.1/",
    "http://169.254.169.254/",
    "http://localhost./",
    "http://service.localhost/",
    "http://[::1]/",
    "http://[fc00::1]/",
    "http://[fe80::1]/",
    "http://[::ffff:127.0.0.1]/",
    "http://[2001:db8::1]/"
  ]) {
    assert.equal(validateSafeExternalUrl(url).valid, false, url);
  }
  assert.equal(validateSafeExternalUrl("https://example.com/media.mp4").valid, true);
});

test("renderer bounded response reader rejects oversized streamed media", async () => {
  const response = new Response(new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode("abc"));
      controller.enqueue(new TextEncoder().encode("de"));
      controller.close();
    }
  }));
  assert.equal(await readResponseBodyWithLimit(response, 4), null);
  const small = await readResponseBodyWithLimit(new Response("safe"), 8);
  assert.equal(small.toString("utf8"), "safe");
});

test("maps v1 manifest fields into the Render compiler input contract", () => {
  const result = toCompilerMasterParams(manifest());
  assert.equal(result.aspectRatio, "16:9");
  assert.equal(result.resolution, "1080p");
  assert.equal(result.fps, 30);
  assert.equal(result.targetDurationSec, 60);
  assert.equal(result.maxDurationPerSceneSec, 25);
  assert.equal(result.outputMode, "file");
  assert.equal(result.enableMusicBed, true);
  assert.equal(result.burnSubtitles, true);
  assert.equal(result.scenes[0].exactDurationSec, 8);
  assert.equal(result.scenes[0].trimStartSec, 0.5);
  assert.equal(result.scenes[0].cameraMovement, "Static Hold");
  assert.equal(result.scenes[0].imageUrl, "https://example.invalid/scene.png");
  assert.equal(result.scenes[0].videoClipUrl, "https://example.invalid/scene.mp4");
  assert.equal(result.scenes[0].audioClipUrl, "https://example.invalid/voice.mp3");
  assert.deepEqual(result.scenes[0].captionCues, [
    { text: "A new story begins.", startSec: 0, endSec: 3 }
  ]);
});

test("both production adapters use the Render per-scene cap", () => {
  for (const adapt of [toCompilerMasterParams, containerAdapter]) {
    assert.equal(adapt(manifest()).maxDurationPerSceneSec, 25);
  }
});

test("applies compiler defaults for omitted camera and transition controls", () => {
  const source = manifest();
  delete source.scenes[0].cameraMovement;
  delete source.scenes[0].transitionType;
  const result = toCompilerMasterParams(source);
  assert.equal(result.scenes[0].cameraMovement, "Auto Alternate");
  assert.equal(result.scenes[0].transitionType, "cut");
});

test("rejects manifests without the compiler's required global style fields", () => {
  assert.throws(() => toCompilerMasterParams(manifest({
    globalStyle: { palette: "warm" }
  })), /globalStyle.time_of_day/);
});

test("rejects non-v1 or non-scene manifest inputs", () => {
  assert.throws(() => toCompilerMasterParams({ schemaVersion: 2, scenes: [] }), /schemaVersion 1/);
});
