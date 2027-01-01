const MAX_SCENES = 150;
const MAX_MANIFEST_BYTES = 1024 * 1024;
const MAX_TOTAL_DURATION_SEC = 900;
const MAX_SCENE_DURATION_SEC = 120;
const MAX_TEXT = 12000;
const ID_PATTERN = /^[a-zA-Z0-9_-]{1,80}$/;
const ASPECT_RATIOS = new Set(["16:9", "9:16", "1:1", "4:5"]);
const RESOLUTIONS = new Set(["720p", "1080p"]);
const TRANSITIONS = new Set(["cut", "fade", "dissolve", "wipe", "slide", "zoom"]);
const CAMERA_MOVEMENTS = new Set(["Auto Alternate", "Slow Dolly In", "Slow Dolly Out", "Pan Left to Right", "Pan Right to Left", "Tilt Up", "Tilt Down", "Static Hold", "Orbital Tracking Shot", "Crane Ascending", "Macro Rack Focus"]);
const CAPTION_STYLES = new Set(["classic_clean", "kinetic_word_highlight", "bold_creator", "minimal_cinema"]);
const AUDIO_BED_PRESETS = new Set(["ambient_subtle", "cinematic_pulse", "lofi_warm", "sci_fi_tension"]);
const SCENE_MOTION_MODES = new Set(["hybrid_hero", "ken_burns_2x", "full_ai_video"]);

function fail(message) {
  throw new Error(message);
}

function boundedString(value, label, max = MAX_TEXT, { optional = false } = {}) {
  if (optional && value === undefined) return;
  if (typeof value !== "string" || value.length > max) fail(label + " must be a string no longer than " + max + " characters");
}

function validTimestamp(value, label) {
  if (typeof value !== "string" || !Number.isFinite(Date.parse(value))) fail(label + " must be a valid ISO timestamp");
  return Date.parse(value);
}

function validateMediaUrl(raw, env, label) {
  if (typeof raw !== "string" || raw.length > 4096) fail(label + " must be a URL string");
  let url;
  try { url = new URL(raw); } catch { fail(label + " is not a valid URL"); }
  const expectedHost = env.R2_ACCOUNT_ID
    ? env.R2_ACCOUNT_ID.toLowerCase() + ".r2.cloudflarestorage.com"
    : "";
  const suffixes = (env.ALLOWED_SOURCE_HOST_SUFFIXES || "r2.cloudflarestorage.com")
    .split(",").map((item) => item.trim().toLowerCase()).filter(Boolean);
  if (url.protocol !== "https:" || url.username || url.password || url.port || url.hash ||
      !expectedHost || url.hostname.toLowerCase() !== expectedHost ||
      url.pathname.split("/")[1] !== "story-frames" ||
      !suffixes.some((suffix) => url.hostname === suffix || url.hostname.endsWith("." + suffix))) {
    fail(label + " must use this account's HTTPS story-frames R2 bucket");
  }
  return url.toString();
}

export function validateMasterRenderManifest(manifest, env, now = Date.now()) {
  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) fail("Manifest must be a JSON object");
  if (manifest.schemaVersion !== 1) fail("Unsupported master-render schemaVersion");
  if (!ID_PATTERN.test(manifest.projectId || "") || !ID_PATTERN.test(manifest.jobId || "")) {
    fail("projectId and jobId must be 1-80 safe characters");
  }

  const createdAt = validTimestamp(manifest.createdAt, "createdAt");
  const expiresAt = validTimestamp(manifest.expiresAt, "expiresAt");
  if (createdAt > now + 5 * 60 * 1000) fail("createdAt is too far in the future");
  if (expiresAt <= now) fail("Manifest has expired");
  if (expiresAt <= createdAt || expiresAt - createdAt > 24 * 60 * 60 * 1000) {
    fail("expiresAt must be within 24 hours after createdAt");
  }

  const output = manifest.output;
  if (!output || typeof output !== "object" || Array.isArray(output)) fail("output settings are required");
  if (!ASPECT_RATIOS.has(output.aspectRatio)) fail("Unsupported output aspectRatio");
  if (!RESOLUTIONS.has(output.resolution)) fail("Unsupported output resolution");
  if (output.fps !== 30 || output.videoCodec !== "h264" || output.videoProfile !== "high" ||
      output.videoLevel !== "4.1" || output.pixelFormat !== "yuv420p") {
    fail("Output must use the supported H.264 High Level 4.1, 30fps, yuv420p profile");
  }
  if (output.audioCodec !== "aac" || output.audioSampleRate !== 48000 || output.audioChannels !== 2) {
    fail("Output audio must use AAC 48kHz stereo");
  }
  if (output.keyPrefix !== `master-renders/${manifest.projectId}/${manifest.jobId}`) {
    fail("output.keyPrefix is invalid");
  }
  if (output.targetDurationSec !== undefined &&
      (typeof output.targetDurationSec !== "number" || !Number.isFinite(output.targetDurationSec) ||
       output.targetDurationSec < 1 || output.targetDurationSec > MAX_TOTAL_DURATION_SEC)) {
    fail("output.targetDurationSec must be between 1 and 900 seconds");
  }

  if (!manifest.globalStyle || typeof manifest.globalStyle !== "object" || Array.isArray(manifest.globalStyle)) {
    fail("globalStyle must be an object");
  }
  for (const field of ["time_of_day", "palette", "setting_world", "camera_style", "negative_rules"]) {
    boundedString(manifest.globalStyle[field], "globalStyle." + field, 2000);
  }
  if (typeof manifest.globalStyle.is_dark_night_mood !== "boolean") {
    fail("globalStyle.is_dark_night_mood must be a boolean");
  }
  if (manifest.globalStyle.is_stylized_fiction !== undefined &&
      typeof manifest.globalStyle.is_stylized_fiction !== "boolean") {
    fail("globalStyle.is_stylized_fiction must be a boolean");
  }
  for (const field of ["canonical_visual_style", "mode", "media_strategy"]) {
    boundedString(manifest.globalStyle[field], "globalStyle." + field, 2000, { optional: true });
  }
  if (!manifest.preferences || typeof manifest.preferences !== "object" || Array.isArray(manifest.preferences)) {
    fail("preferences must be an object");
  }
  if (typeof manifest.preferences.burnSubtitles !== "boolean" ||
      typeof manifest.preferences.enableMusicBed !== "boolean") {
    fail("preferences must define burnSubtitles and enableMusicBed booleans");
  }
  if (!CAPTION_STYLES.has(manifest.preferences.captionStyle)) fail("Unsupported captionStyle preset");
  if (!AUDIO_BED_PRESETS.has(manifest.preferences.audioBedPreset)) fail("Unsupported audioBedPreset");
  if (!SCENE_MOTION_MODES.has(manifest.preferences.sceneMotionMode)) fail("Unsupported sceneMotionMode preset");

  if (!Array.isArray(manifest.scenes) || manifest.scenes.length < 1 || manifest.scenes.length > MAX_SCENES) {
    fail("scenes must contain between 1 and " + MAX_SCENES + " entries");
  }
  let totalDuration = 0;
  const scenes = manifest.scenes.map((scene, index) => {
    if (!scene || typeof scene !== "object" || Array.isArray(scene)) fail("Scene " + (index + 1) + " must be an object");
    if (scene.sceneNumber !== index + 1) fail("Scene numbers must be unique, ordered, and start at 1");
    boundedString(scene.title, "Scene " + (index + 1) + " title", 300);
    if (typeof scene.durationSec !== "number" || !Number.isFinite(scene.durationSec) ||
        scene.durationSec < 0.1 || scene.durationSec > MAX_SCENE_DURATION_SEC) {
      fail("Scene " + (index + 1) + " durationSec must be between 0.1 and 120 seconds");
    }
    totalDuration += scene.durationSec;
    if (scene.trimStartSec !== undefined &&
        (typeof scene.trimStartSec !== "number" || !Number.isFinite(scene.trimStartSec) || scene.trimStartSec < 0)) {
      fail("Scene " + (index + 1) + " trimStartSec is invalid");
    }
    if (scene.trimEndSec !== undefined &&
        (typeof scene.trimEndSec !== "number" || !Number.isFinite(scene.trimEndSec) || scene.trimEndSec <= (scene.trimStartSec || 0))) {
      fail("Scene " + (index + 1) + " trimEndSec is invalid");
    }
    if (scene.trimEndSec !== undefined && scene.trimEndSec > scene.durationSec + (scene.trimStartSec || 0) + 0.05) {
      fail("Scene " + (index + 1) + " trimEndSec exceeds the declared scene duration window");
    }
    if (scene.voicePace !== undefined && (typeof scene.voicePace !== "number" || scene.voicePace < 0.85 || scene.voicePace > 1.15)) {
      fail("Scene " + (index + 1) + " voicePace must be between 0.85 and 1.15");
    }
    if (scene.pauseAfterSec !== undefined && (typeof scene.pauseAfterSec !== "number" || scene.pauseAfterSec < 0.15 || scene.pauseAfterSec > 1.2)) {
      fail("Scene " + (index + 1) + " pauseAfterSec must be between 0.15 and 1.2");
    }
    if (scene.voiceEnergy !== undefined && !["calm", "balanced", "energetic"].includes(scene.voiceEnergy)) {
      fail("Scene " + (index + 1) + " voiceEnergy is unsupported");
    }
    if (scene.cameraMovement !== undefined && !CAMERA_MOVEMENTS.has(scene.cameraMovement)) {
      fail("Scene " + (index + 1) + " cameraMovement is unsupported");
    }
    if (scene.transitionType !== undefined && !TRANSITIONS.has(scene.transitionType)) {
      fail("Scene " + (index + 1) + " transitionType is unsupported");
    }
    boundedString(scene.narrationText, "Scene " + (index + 1) + " narrationText", 12000, { optional: true });
    boundedString(scene.audioCue, "Scene " + (index + 1) + " audioCue", 2000, { optional: true });
    boundedString(scene.textOverlay, "Scene " + (index + 1) + " textOverlay", 1000, { optional: true });
    if (scene.captionCues !== undefined) {
      if (!Array.isArray(scene.captionCues) || scene.captionCues.length > 500) fail("Scene " + (index + 1) + " captionCues is invalid");
      for (const cue of scene.captionCues) {
        if (!cue || typeof cue !== "object" || typeof cue.text !== "string" ||
            cue.text.length > 1000 || typeof cue.startSec !== "number" ||
            typeof cue.endSec !== "number" || cue.startSec < 0 || cue.endSec <= cue.startSec ||
            cue.endSec > scene.durationSec) fail("Scene " + (index + 1) + " contains an invalid caption cue");
      }
    }
    const media = scene.media;
    if (!media || typeof media !== "object" || Array.isArray(media)) fail("Scene " + (index + 1) + " media object is required");
    const normalizedMedia = {};
    for (const key of ["imageUrl", "videoClipUrl", "audioClipUrl"]) {
      if (media[key] !== undefined && media[key] !== null && media[key] !== "") {
        normalizedMedia[key] = validateMediaUrl(media[key], env, "Scene " + (index + 1) + " " + key);
      }
    }
    if (!Object.keys(normalizedMedia).length && !scene.narrationText) {
      fail("Scene " + (index + 1) + " needs media or narrationText");
    }
    return { ...scene, media: normalizedMedia };
  });
  if (totalDuration > MAX_TOTAL_DURATION_SEC) fail("Total scene duration exceeds 900 seconds");

  if (manifest.callback !== undefined && manifest.callback !== "render-completed-v1") {
    fail("callback must be the approved render-completed-v1 route identifier");
  }
  return { ...manifest, scenes };
}

export function validateLegacySourceUrl(raw, env) {
  if (typeof raw !== "string") fail("sourceUrl is required");
  let source;
  try { source = new URL(raw); } catch { fail("Invalid source URL"); }
  const suffixes = (env.ALLOWED_SOURCE_HOST_SUFFIXES || "r2.cloudflarestorage.com")
    .split(",").map((s) => s.trim().toLowerCase());
  const expectedHost = env.R2_ACCOUNT_ID ? env.R2_ACCOUNT_ID.toLowerCase() + ".r2.cloudflarestorage.com" : "";
  if (source.protocol !== "https:" || source.username || source.password || source.port || source.hash ||
      !expectedHost || source.hostname.toLowerCase() !== expectedHost ||
      source.pathname.split("/")[1] !== "story-frames" ||
      !suffixes.some((s) => s && (source.hostname === s || source.hostname.endsWith("." + s)))) {
    fail("Source URL must use this account's HTTPS R2 endpoint without credentials or a custom port");
  }
  return source.toString();
}

export const MASTER_RENDER_LIMITS = Object.freeze({
  maxManifestBytes: MAX_MANIFEST_BYTES,
  maxScenes: MAX_SCENES,
  maxSceneDurationSec: MAX_SCENE_DURATION_SEC,
  maxTotalDurationSec: MAX_TOTAL_DURATION_SEC
});
