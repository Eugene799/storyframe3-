export type CaptionStylePreset =
  | 'classic_clean'
  | 'kinetic_word_highlight'
  | 'bold_creator'
  | 'minimal_cinema';

export type AudioBedPreset =
  | 'ambient_subtle'
  | 'cinematic_pulse'
  | 'lofi_warm'
  | 'sci_fi_tension';

export type SceneMotionMode =
  | 'hybrid_hero'
  | 'ken_burns_2x'
  | 'full_ai_video';

export type VoiceEnergyLevel = 'calm' | 'balanced' | 'energetic';

export interface SceneAudioControl {
  voicePace: number; // 0.85 - 1.15 (default 1.0)
  pauseAfterSec: number; // 0.15 - 1.20 (default 0.35)
  voiceEnergy: VoiceEnergyLevel; // default 'balanced'
}

export interface ProjectRenderPreferences {
  captionStyle: CaptionStylePreset;
  audioBedPreset: AudioBedPreset;
  sceneMotionMode: SceneMotionMode;
}

export const DEFAULT_SCENE_AUDIO_CONTROL: SceneAudioControl = {
  voicePace: 1.0,
  pauseAfterSec: 0.35,
  voiceEnergy: 'balanced',
};

export const DEFAULT_RENDER_PREFERENCES: ProjectRenderPreferences = {
  captionStyle: 'classic_clean',
  audioBedPreset: 'ambient_subtle',
  sceneMotionMode: 'hybrid_hero',
};

export const CAPTION_STYLE_OPTIONS: ReadonlyArray<{
  value: CaptionStylePreset;
  label: string;
  description: string;
}> = [
  {
    value: 'classic_clean',
    label: 'Classic Clean Subtitles (Default)',
    description: 'Clean white subtitles with crisp dark outline in the safe lower-middle zone.',
  },
  {
    value: 'kinetic_word_highlight',
    label: 'Kinetic Word-by-Word Highlight',
    description: 'Active spoken word glows warm amber in real time while the phrase stays readable.',
  },
  {
    value: 'bold_creator',
    label: 'Bold Creator Shorts Pop',
    description: 'High-impact uppercase Shorts captions with punchy outline and deep drop shadow.',
  },
  {
    value: 'minimal_cinema',
    label: 'Minimal Cinema Plate',
    description: 'Refined editorial typography on a soft translucent dark band for story shorts.',
  },
];

export const AUDIO_BED_OPTIONS: ReadonlyArray<{
  value: AudioBedPreset;
  label: string;
  description: string;
}> = [
  {
    value: 'ambient_subtle',
    label: 'Subtle Ambient Bed (Default)',
    description: 'Warm low-profile stereo pad ducked -20dB under voiceover.',
  },
  {
    value: 'cinematic_pulse',
    label: 'Cinematic Pulse + Cut Whooshes',
    description: 'Layered harmonic drone with subtle air-whoosh swells synced to scene cuts.',
  },
  {
    value: 'lofi_warm',
    label: 'Warm Lo-Fi + Soft Shimmer SFX',
    description: 'Electric-piano chord swell with gentle texture and soft transition chimes.',
  },
  {
    value: 'sci_fi_tension',
    label: 'Sci-Fi Tension + Sub-Pulse SFX',
    description: 'Deep atmospheric sci-fi drone with subtle sonar pulse accents on cuts.',
  },
];

export const SCENE_MOTION_MODE_OPTIONS: ReadonlyArray<{
  value: SceneMotionMode;
  label: string;
  description: string;
}> = [
  {
    value: 'hybrid_hero',
    label: 'Hybrid: AI Video on Hook & Climax + 2x Ken Burns',
    description: 'Uses AI video motion on opening hook and climax scenes, 2x Ken Burns on the rest.',
  },
  {
    value: 'ken_burns_2x',
    label: '2x Ken Burns Motion on All Stills',
    description: 'Fastest, most character-consistent smooth 2x supersampled zooms and pans.',
  },
  {
    value: 'full_ai_video',
    label: 'Full AI Video Clips (Auto 2x Ken Burns Fallback)',
    description: 'Requests AI video clips across every scene when providers allow, falling back cleanly.',
  },
];

export const KEN_BURNS_CAMERA_OPTIONS: ReadonlyArray<{
  value: string;
  label: string;
}> = [
  { value: 'Auto Alternate', label: 'Auto Alternate (Smart Ken Burns)' },
  { value: 'Slow Dolly In', label: 'Slow Zoom In (1.00x → 1.06x)' },
  { value: 'Slow Dolly Out', label: 'Slow Zoom Out (1.06x → 1.00x)' },
  { value: 'Pan Left to Right', label: 'Pan Left → Right' },
  { value: 'Pan Right to Left', label: 'Pan Right → Left' },
  { value: 'Tilt Up', label: 'Tilt Up (Crane Ascending)' },
  { value: 'Tilt Down', label: 'Tilt Down' },
  { value: 'Static Hold', label: 'Static Hold (No Motion)' },
  { value: 'Orbital Tracking Shot', label: 'Orbital Tracking Shot' },
  { value: 'Crane Ascending', label: 'Crane Ascending' },
  { value: 'Macro Rack Focus', label: 'Macro Rack Focus' },
];

export function normalizeCaptionStylePreset(raw: unknown): CaptionStylePreset {
  if (
    raw === 'classic_clean' ||
    raw === 'kinetic_word_highlight' ||
    raw === 'bold_creator' ||
    raw === 'minimal_cinema'
  ) {
    return raw;
  }
  return 'classic_clean';
}

export function normalizeAudioBedPreset(raw: unknown): AudioBedPreset {
  if (
    raw === 'ambient_subtle' ||
    raw === 'cinematic_pulse' ||
    raw === 'lofi_warm' ||
    raw === 'sci_fi_tension'
  ) {
    return raw;
  }
  return 'ambient_subtle';
}

export function normalizeSceneMotionMode(raw: unknown): SceneMotionMode {
  if (raw === 'hybrid_hero' || raw === 'ken_burns_2x' || raw === 'full_ai_video') {
    return raw;
  }
  return 'hybrid_hero';
}

export function normalizeSceneAudioControl(raw: unknown): SceneAudioControl {
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_SCENE_AUDIO_CONTROL };
  }
  const obj = raw as Record<string, unknown>;
  const paceNum = Number(obj.voicePace);
  const pauseNum = Number(obj.pauseAfterSec);
  const energy =
    obj.voiceEnergy === 'calm' || obj.voiceEnergy === 'energetic'
      ? obj.voiceEnergy
      : 'balanced';

  return {
    voicePace:
      Number.isFinite(paceNum) && paceNum >= 0.85 && paceNum <= 1.15
        ? Number(paceNum.toFixed(2))
        : 1.0,
    pauseAfterSec:
      Number.isFinite(pauseNum) && pauseNum >= 0.15 && pauseNum <= 1.2
        ? Number(pauseNum.toFixed(2))
        : 0.35,
    voiceEnergy: energy,
  };
}

/**
 * Determines whether a scene index qualifies as a high-impact "hero" scene (opening hook,
 * climax beat around 75%, or final reveal) for Hybrid Hero AI video motion.
 */
export function isHybridHeroSceneIndex(sceneIndex: number, totalScenes: number): boolean {
  if (totalScenes <= 2) return true;
  if (sceneIndex === 0) return true; // Opening hook
  const climaxIdx = Math.max(1, Math.min(totalScenes - 1, Math.floor((totalScenes - 1) * 0.72)));
  return sceneIndex === climaxIdx || sceneIndex === totalScenes - 1;
}
