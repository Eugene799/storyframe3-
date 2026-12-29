import { stat } from "node:fs/promises";
import { compileRealMp4MasterFromScenes } from "./compiler/media-compiler.mjs";

const globalStyle = {
  time_of_day: "studio test",
  palette: "deep blue and amber",
  setting_world: "abstract test environment",
  camera_style: "slow cinematic camera movement",
  negative_rules: "no logos, no watermarks",
  is_dark_night_mood: false,
  is_stylized_fiction: true,
  canonical_visual_style: "abstract cinematic test"
};

const result = await compileRealMp4MasterFromScenes({
  scenes: [
    {
      sceneNumber: 1,
      title: "Compiler smoke test one",
      durationSec: 2.5,
      exactDurationSec: 2.5,
      narrationText: "This is the first scene of the renderer integration test.",
      cameraMovement: "Slow Dolly In",
      transitionType: "fade"
    },
    {
      sceneNumber: 2,
      title: "Compiler smoke test two",
      durationSec: 2.5,
      exactDurationSec: 2.5,
      narrationText: "This is the second scene of the renderer integration test.",
      cameraMovement: "Pan Left to Right",
      transitionType: "fade"
    }
  ],
  aspectRatio: "16:9",
  resolution: "720p",
  fps: 30,
  maxDurationPerSceneSec: 120,
  globalStyle,
  enableMusicBed: true,
  burnSubtitles: true,
  captionStyle: "classic_clean",
  audioBedPreset: "ambient_subtle",
  outputMode: "file"
});

try {
  const file = await stat(result.mp4FilePath);
  if (file.size < 1024 || file.size !== result.fileSizeBytes) {
    throw new Error("Smoke-test MP4 failed size verification");
  }
  if (result.sceneCount !== 2) throw new Error("Smoke test did not compile both scenes");
  if (!result.qaReport?.passed) {
    throw new Error("Post-render QA rejected smoke-test output: " + JSON.stringify(result.qaReport));
  }
  console.log(JSON.stringify({
    ok: true,
    sceneCount: result.sceneCount,
    sizeBytes: file.size,
    durationSec: result.exactDurationSec,
    videoCodec: result.videoCodec,
    audioCodec: result.audioCodec,
    qaPassed: result.qaReport.passed
  }));
} finally {
  await result.cleanup();
}
