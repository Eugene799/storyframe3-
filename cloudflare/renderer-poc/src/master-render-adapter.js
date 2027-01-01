const GLOBAL_STYLE_STRING_FIELDS = [
  "time_of_day",
  "palette",
  "setting_world",
  "camera_style",
  "negative_rules"
];

function assertGlobalStyle(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("globalStyle must be an object before compiler adaptation");
  }
  for (const field of GLOBAL_STYLE_STRING_FIELDS) {
    if (typeof value[field] !== "string") {
      throw new Error("globalStyle." + field + " must be a string before compiler adaptation");
    }
  }
  if (typeof value.is_dark_night_mood !== "boolean") {
    throw new Error("globalStyle.is_dark_night_mood must be a boolean before compiler adaptation");
  }
  return { ...value };
}

/**
 * Converts a schema-validated v1 master manifest into the input contract consumed by
 * src/lib/media-compiler.ts. This is deliberately a pure adapter: it performs no I/O,
 * URL fetching, FFmpeg execution, or production routing.
 *
 * Call validateMasterRenderManifest() before this function.
 */
export function toCompilerMasterParams(manifest) {
  if (!manifest || manifest.schemaVersion !== 1 || !Array.isArray(manifest.scenes)) {
    throw new Error("A validated schemaVersion 1 master manifest is required");
  }

  const globalStyle = assertGlobalStyle(manifest.globalStyle);
  const preferences = manifest.preferences || {};
  const output = manifest.output || {};

  return {
    scenes: manifest.scenes.map((scene, index) => ({
      sceneNumber: scene.sceneNumber,
      title: scene.title,
      durationSec: scene.durationSec,
      exactDurationSec: scene.durationSec,
      ...(scene.trimStartSec !== undefined ? { trimStartSec: scene.trimStartSec } : {}),
      ...(scene.trimEndSec !== undefined ? { trimEndSec: scene.trimEndSec } : {}),
      ...(scene.narrationText !== undefined ? { narrationText: scene.narrationText } : {}),
      ...(scene.audioCue !== undefined ? { audioCue: scene.audioCue } : {}),
      ...(scene.captionCues !== undefined ? { captionCues: scene.captionCues.map((cue) => ({
        startSec: cue.startSec,
        endSec: cue.endSec,
        text: cue.text
      })) } : {}),
      cameraMovement: scene.cameraMovement || "Auto Alternate",
      transitionType: scene.transitionType || "cut",
      ...(scene.textOverlay !== undefined ? { textOverlay: scene.textOverlay } : {}),
      ...(scene.media?.imageUrl ? { imageUrl: scene.media.imageUrl } : {}),
      ...(scene.media?.videoClipUrl ? { videoClipUrl: scene.media.videoClipUrl } : {}),
      ...(scene.media?.audioClipUrl ? { audioClipUrl: scene.media.audioClipUrl } : {}),
      ...(scene.voicePace !== undefined ? { voicePace: scene.voicePace } : {}),
      ...(scene.pauseAfterSec !== undefined ? { pauseAfterSec: scene.pauseAfterSec } : {}),
      ...(scene.voiceEnergy !== undefined ? { voiceEnergy: scene.voiceEnergy } : {})
    })),
    aspectRatio: output.aspectRatio,
    resolution: output.resolution,
    fps: output.fps,
    ...(output.targetDurationSec !== undefined ? { targetDurationSec: output.targetDurationSec } : {}),
    maxDurationPerSceneSec: 120,
    globalStyle,
    enableMusicBed: preferences.enableMusicBed,
    burnSubtitles: preferences.burnSubtitles,
    captionStyle: preferences.captionStyle,
    audioBedPreset: preferences.audioBedPreset,
    outputMode: "file"
  };
}
