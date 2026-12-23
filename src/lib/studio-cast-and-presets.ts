import {
  normalizeAudioBedPreset,
  normalizeCaptionStylePreset,
  normalizeSceneMotionMode,
  type AudioBedPreset,
  type CaptionStylePreset,
  type SceneMotionMode,
} from './production-presets.ts';
import type { VideoRoutingMode } from './smart-video-router.ts';

const VALID_VIDEO_ROUTING_MODES: ReadonlySet<string> = new Set([
  'smart_mix',
  'videogen_first',
  'everypixel_first',
  'leonardo_first',
  'cloudflare_flux_first',
  'pexels_first',
  'json2video_first',
  'stock_and_ai_stretch',
]);

export interface CharacterCastCard {
  id: string;
  name: string;
  role: string;
  outfitLock: string;
  visualTraits: string;
  worldSetting: string;
  colorGrade: string;
  referenceImageUrl?: string | null;
  episodeCount: number;
  lastProjectId?: number | null;
  updatedAt: string;
}

export interface ChannelPresetBundle {
  id: string;
  name: string;
  description: string;
  formatMode: 'auto' | 'short_form' | 'long_form';
  durationOverride: number;
  aspectOverride: 'auto' | '9:16' | '16:9' | '1:1';
  qualityTier: 'fast_preview' | 'standard' | 'high_quality';
  videoRouting: VideoRoutingMode;
  visualPacing: 'SLOW' | 'MEDIUM' | 'FAST';
  sceneMotionMode: SceneMotionMode;
  captionStyle: CaptionStylePreset;
  audioBedPreset: AudioBedPreset;
  customAiStyle: string;
  characterCardId?: string | null;
  budgetCapUsd: number;
  updatedAt: string;
}

export interface StudioLibraryPayload {
  characterCastLibrary: CharacterCastCard[];
  channelPresets: ChannelPresetBundle[];
}

export function normalizeCharacterCastCard(raw: unknown): CharacterCastCard | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const name = String(obj.name || '').trim().slice(0, 80);
  const outfitLock = String(obj.outfitLock || '').trim().slice(0, 260);
  if (!name || !outfitLock) return null;

  const id =
    String(obj.id || '').trim() ||
    `cast_${name.toLowerCase().replace(/[^a-z0-9]+/g, '_').slice(0, 28)}_${Date.now().toString(36)}`;
  const refUrl =
    typeof obj.referenceImageUrl === 'string' && obj.referenceImageUrl.trim().length > 0
      ? obj.referenceImageUrl.trim().slice(0, 2_500_000)
      : null;

  return {
    id,
    name,
    role: String(obj.role || 'Protagonist').trim().slice(0, 80) || 'Protagonist',
    outfitLock,
    visualTraits: String(obj.visualTraits || '').trim().slice(0, 200),
    worldSetting: String(obj.worldSetting || '').trim().slice(0, 200),
    colorGrade: String(obj.colorGrade || '').trim().slice(0, 140),
    referenceImageUrl: refUrl,
    episodeCount: Math.max(1, Number(obj.episodeCount) || 1),
    lastProjectId: Number.isFinite(Number(obj.lastProjectId)) && Number(obj.lastProjectId) > 0
      ? Number(obj.lastProjectId)
      : null,
    updatedAt: typeof obj.updatedAt === 'string' && obj.updatedAt ? obj.updatedAt : new Date().toISOString(),
  };
}

export function normalizeChannelPresetBundle(raw: unknown): ChannelPresetBundle | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const name = String(obj.name || '').trim().slice(0, 80);
  if (!name) return null;

  const id =
    String(obj.id || '').trim() ||
    `preset_${name.toLowerCase().replace(/[^a-z0-9]+/g, '_').slice(0, 28)}_${Date.now().toString(36)}`;
  const formatMode =
    obj.formatMode === 'short_form' || obj.formatMode === 'long_form' ? obj.formatMode : 'auto';
  const aspectOverride =
    obj.aspectOverride === '9:16' || obj.aspectOverride === '16:9' || obj.aspectOverride === '1:1'
      ? obj.aspectOverride
      : 'auto';
  const qualityTier =
    obj.qualityTier === 'standard' || obj.qualityTier === 'high_quality'
      ? obj.qualityTier
      : 'fast_preview';
  const videoRouting: VideoRoutingMode =
    typeof obj.videoRouting === 'string' && VALID_VIDEO_ROUTING_MODES.has(obj.videoRouting)
      ? (obj.videoRouting as VideoRoutingMode)
      : 'smart_mix';
  const visualPacing =
    obj.visualPacing === 'SLOW' || obj.visualPacing === 'FAST' ? obj.visualPacing : 'MEDIUM';
  const durationNum = Number(obj.durationOverride);
  const budgetNum = Number(obj.budgetCapUsd);

  return {
    id,
    name,
    description: String(obj.description || '').trim().slice(0, 180),
    formatMode,
    durationOverride: Number.isFinite(durationNum) && durationNum >= 0 && durationNum <= 900 ? durationNum : 0,
    aspectOverride,
    qualityTier,
    videoRouting,
    visualPacing,
    sceneMotionMode: normalizeSceneMotionMode(obj.sceneMotionMode),
    captionStyle: normalizeCaptionStylePreset(obj.captionStyle),
    audioBedPreset: normalizeAudioBedPreset(obj.audioBedPreset),
    customAiStyle: String(obj.customAiStyle || '').trim().slice(0, 200),
    characterCardId:
      typeof obj.characterCardId === 'string' && obj.characterCardId.trim()
        ? obj.characterCardId.trim()
        : null,
    budgetCapUsd:
      Number.isFinite(budgetNum) && budgetNum >= 0.5 && budgetNum <= 50 ? Number(budgetNum.toFixed(2)) : 3.0,
    updatedAt: typeof obj.updatedAt === 'string' && obj.updatedAt ? obj.updatedAt : new Date().toISOString(),
  };
}

export function extractStudioLibraryFromBrandKit(brandKitJson: unknown): StudioLibraryPayload {
  const obj = brandKitJson && typeof brandKitJson === 'object' ? (brandKitJson as Record<string, unknown>) : {};
  const rawCast = Array.isArray(obj.characterCastLibrary) ? obj.characterCastLibrary : [];
  const rawPresets = Array.isArray(obj.channelPresets) ? obj.channelPresets : [];

  const characterCastLibrary = rawCast
    .map(normalizeCharacterCastCard)
    .filter((c): c is CharacterCastCard => Boolean(c));
  const channelPresets = rawPresets
    .map(normalizeChannelPresetBundle)
    .filter((p): p is ChannelPresetBundle => Boolean(p));

  return { characterCastLibrary, channelPresets };
}

/**
 * Weaves a selected Character & World Cast Card into an Autopilot prompt so every scene
 * preserves the exact verbatim character name, outfit lock, world setting, and color grade.
 * Leaves standalone prompts untouched when no card is selected.
 */
export function injectCastLockIntoPrompt(
  basePrompt: string,
  card: CharacterCastCard | null | undefined,
  episodeNumber?: number | null
): string {
  const trimmed = basePrompt.trim();
  if (!card) return trimmed;

  const parts: string[] = [];
  if (episodeNumber && episodeNumber > 1) {
    parts.push(`Episode ${episodeNumber} continuation featuring ${card.name} (${card.role}).`);
  } else {
    parts.push(`Featuring ${card.name} (${card.role}).`);
  }
  parts.push(`Locked character outfit: ${card.outfitLock}.`);
  if (card.visualTraits) {
    parts.push(`Character visual traits: ${card.visualTraits}.`);
  }
  if (card.worldSetting) {
    parts.push(`World & setting continuity: ${card.worldSetting}.`);
  }
  if (card.colorGrade) {
    parts.push(`Consistent color grade: ${card.colorGrade}.`);
  }

  const lockPrefix = parts.join(' ');
  if (trimmed.toLowerCase().includes(card.outfitLock.toLowerCase().slice(0, 24))) {
    return trimmed;
  }
  return `${trimmed}\n\n[Series Continuity Lock: ${lockPrefix}]`;
}

/**
 * Generates a ready-to-launch Next Episode draft (title + prompt + extracted Cast Card)
 * from any finished project so creators can chain Episode 1 -> Episode 2 -> Episode 3 in 1 click.
 */
export function buildNextEpisodeDraft(params: {
  previousProjectId: number;
  previousTitle: string;
  previousPrompt: string;
  previousLastNarration?: string;
  existingCard?: CharacterCastCard | null;
  heroThumbnailUrl?: string | null;
}): {
  episodeNumber: number;
  nextTitle: string;
  nextPrompt: string;
  suggestedCastCard: CharacterCastCard;
} {
  const epMatch = params.previousTitle.match(/\bEp(?:isode)?\.?\s*(\d+)\b/i);
  const currentEp = epMatch ? Number(epMatch[1]) : params.existingCard?.episodeCount || 1;
  const episodeNumber = Math.max(2, currentEp + 1);
  const baseSeriesTitle = params.previousTitle
    .replace(/\s*[-—:]?\s*\bEp(?:isode)?\.?\s*\d+\b.*$/i, '')
    .trim() || 'Untitled Series';

  const card: CharacterCastCard = params.existingCard
    ? {
        ...params.existingCard,
        episodeCount: episodeNumber,
        lastProjectId: params.previousProjectId,
        referenceImageUrl: params.existingCard.referenceImageUrl || params.heroThumbnailUrl || null,
        updatedAt: new Date().toISOString(),
      }
    : {
        id: `cast_${baseSeriesTitle.toLowerCase().replace(/[^a-z0-9]+/g, '_').slice(0, 24)}`,
        name: extractLeadNameFromText(params.previousPrompt || params.previousTitle),
        role: 'Lead Protagonist',
        outfitLock: extractOutfitSnippetFromText(params.previousPrompt || params.previousTitle),
        visualTraits: 'Consistent facial structure, proportions, and cinematic lighting continuity',
        worldSetting: baseSeriesTitle,
        colorGrade: 'Matched cinematic palette from Episode 1',
        referenceImageUrl: params.heroThumbnailUrl || null,
        episodeCount: episodeNumber,
        lastProjectId: params.previousProjectId,
        updatedAt: new Date().toISOString(),
      };

  const cliffhangerBridge = params.previousLastNarration
    ? `Pick up immediately after the previous ending ("${params.previousLastNarration.slice(0, 140)}"). `
    : `Pick up directly after the events of Episode ${episodeNumber - 1}. `;

  const nextTitle = `${baseSeriesTitle} — Episode ${episodeNumber}`;
  const nextPrompt =
    `${cliffhangerBridge}Advance ${card.name}'s story into the next discovery and escalating stakes while keeping the exact same visual world and character outfit (${card.outfitLock}).`;

  return {
    episodeNumber,
    nextTitle,
    nextPrompt,
    suggestedCastCard: card,
  };
}

function extractLeadNameFromText(text: string): string {
  const namedMatch = text.match(/\b(?:about|featuring|following|named|protagonist)\s+([A-Z][a-z]{2,16})\b/);
  if (namedMatch?.[1]) return namedMatch[1];
  const capMatch = text.match(/\b([A-Z][a-z]{2,14}),\s+(?:a|an|the|lone)\b/);
  if (capMatch?.[1]) return capMatch[1];
  return 'Lead Explorer';
}

function extractOutfitSnippetFromText(text: string): string {
  const wearingMatch = text.match(
    /\b(?:wearing|in a|in an)\s+([^.,;\n]{10,120})/i
  );
  if (wearingMatch?.[1]) {
    return wearingMatch[1].trim();
  }
  return 'Signature cinematic outfit and accessories from Episode 1';
}
