import { and, desc, eq } from 'drizzle-orm';
import { db } from '../db/index.ts';
import {
  projects,
  scenes,
  studioBrandKits,
  studioStyleReferences,
  studioVoicePresets,
  userSettings,
} from '../db/schema.ts';
import {
  DEFAULT_STUDIO_BRAND_KIT,
  type StudioBrandKit,
} from './invideo-upgrade-suite.ts';
import { validateSafeExternalUrl } from './crypto-and-storage.ts';

export class CreativeControlError extends Error {
  public readonly statusCode: number;

  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = 'CreativeControlError';
    this.statusCode = statusCode;
  }
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function normalizeBrandKit(raw: unknown): StudioBrandKit {
  const incoming = asRecord(raw);
  const incomingCharacter = asRecord(incoming.characterLock);
  return {
    ...DEFAULT_STUDIO_BRAND_KIT,
    ...incoming,
    characterLock: {
      ...DEFAULT_STUDIO_BRAND_KIT.characterLock,
      ...incomingCharacter,
    },
    updatedAt: new Date().toISOString(),
  } as StudioBrandKit;
}

async function setDefaultBrandKit(userUid: string, kit: StudioBrandKit): Promise<void> {
  await db
    .insert(userSettings)
    .values({
      userUid,
      defaultQualityTier: 'fast_preview',
      defaultAspectRatio: '16:9',
      brandKitJson: kit,
    })
    .onConflictDoUpdate({
      target: userSettings.userUid,
      set: { brandKitJson: kit, updatedAt: new Date() },
    });
}

async function setDefaultVoiceProfile(
  userUid: string,
  profile: Record<string, unknown>
): Promise<void> {
  await db
    .insert(userSettings)
    .values({
      userUid,
      defaultQualityTier: 'fast_preview',
      defaultAspectRatio: '16:9',
      voiceProfileJson: profile,
    })
    .onConflictDoUpdate({
      target: userSettings.userUid,
      set: { voiceProfileJson: profile, updatedAt: new Date() },
    });
}

export async function listCreativeControls(userUid: string) {
  const [settingsRows, brandKits, styleReferences, voicePresets] = await Promise.all([
    db.select().from(userSettings).where(eq(userSettings.userUid, userUid)).limit(1),
    db
      .select()
      .from(studioBrandKits)
      .where(eq(studioBrandKits.userUid, userUid))
      .orderBy(desc(studioBrandKits.updatedAt))
      .limit(100),
    db
      .select()
      .from(studioStyleReferences)
      .where(eq(studioStyleReferences.userUid, userUid))
      .orderBy(desc(studioStyleReferences.updatedAt))
      .limit(100),
    db
      .select()
      .from(studioVoicePresets)
      .where(eq(studioVoicePresets.userUid, userUid))
      .orderBy(desc(studioVoicePresets.updatedAt))
      .limit(100),
  ]);
  const settings = settingsRows[0] || null;
  return {
    brandKits,
    styleReferences,
    voicePresets,
    defaults: {
      brandKit: settings?.brandKitJson || DEFAULT_STUDIO_BRAND_KIT,
      voiceProfile: settings?.voiceProfileJson || null,
      preferredVoiceProvider: settings?.preferredVoiceProvider || 'auto',
    },
  };
}

export async function saveBrandKit(params: {
  userUid: string;
  id?: number | null;
  name?: string | null;
  brandKit?: unknown;
  isDefault?: boolean;
}) {
  const kit = normalizeBrandKit(params.brandKit);
  const name = (params.name || `${kit.brandName || 'Studio'} Kit`).trim().slice(0, 120);
  const makeDefault = params.isDefault !== false;

  if (makeDefault) {
    await db
      .update(studioBrandKits)
      .set({ isDefault: false, updatedAt: new Date() })
      .where(eq(studioBrandKits.userUid, params.userUid));
  }

  let row: typeof studioBrandKits.$inferSelect;
  if (params.id) {
    const [existing] = await db
      .select()
      .from(studioBrandKits)
      .where(
        and(eq(studioBrandKits.id, params.id), eq(studioBrandKits.userUid, params.userUid))
      )
      .limit(1);
    if (!existing) throw new CreativeControlError('Brand kit not found.', 404);
    const [updated] = await db
      .update(studioBrandKits)
      .set({
        name,
        brandKitJson: kit,
        isDefault: makeDefault,
        updatedAt: new Date(),
      })
      .where(eq(studioBrandKits.id, existing.id))
      .returning();
    row = updated;
  } else {
    const [inserted] = await db
      .insert(studioBrandKits)
      .values({
        userUid: params.userUid,
        name,
        brandKitJson: kit,
        isDefault: makeDefault,
      })
      .returning();
    row = inserted;
  }

  if (makeDefault) await setDefaultBrandKit(params.userUid, kit);
  return row;
}

export async function deleteBrandKit(userUid: string, id: number) {
  const [deleted] = await db
    .delete(studioBrandKits)
    .where(and(eq(studioBrandKits.id, id), eq(studioBrandKits.userUid, userUid)))
    .returning({ id: studioBrandKits.id });
  if (!deleted) throw new CreativeControlError('Brand kit not found.', 404);
  return { deleted: true, id: deleted.id };
}

export async function saveStyleReference(params: {
  userUid: string;
  id?: number | null;
  name: string;
  description?: string | null;
  referenceImageUrl?: string | null;
  visualStylePrompt?: string | null;
  colorPaletteJson?: unknown;
  isDefault?: boolean;
}) {
  const name = (params.name || '').trim();
  if (!name) throw new CreativeControlError('Style reference name is required.', 400);
  let referenceImageUrl = (params.referenceImageUrl || '').trim() || null;
  if (referenceImageUrl && !referenceImageUrl.startsWith('/')) {
    const safe = validateSafeExternalUrl(referenceImageUrl);
    if (!safe.valid) {
      throw new CreativeControlError(`Invalid reference image URL: ${safe.reason}`, 400);
    }
  }
  const makeDefault = params.isDefault === true;

  if (makeDefault) {
    await db
      .update(studioStyleReferences)
      .set({ isDefault: false, updatedAt: new Date() })
      .where(eq(studioStyleReferences.userUid, params.userUid));
  }

  const values = {
    name: name.slice(0, 120),
    description: (params.description || '').trim().slice(0, 1000),
    referenceImageUrl,
    visualStylePrompt: (params.visualStylePrompt || '').trim().slice(0, 2000),
    colorPaletteJson: (params.colorPaletteJson ?? null) as never,
    isDefault: makeDefault,
    updatedAt: new Date(),
  };

  if (params.id) {
    const [updated] = await db
      .update(studioStyleReferences)
      .set(values)
      .where(
        and(
          eq(studioStyleReferences.id, params.id),
          eq(studioStyleReferences.userUid, params.userUid)
        )
      )
      .returning();
    if (!updated) throw new CreativeControlError('Style reference not found.', 404);
    return updated;
  }
  const [inserted] = await db
    .insert(studioStyleReferences)
    .values({ userUid: params.userUid, ...values })
    .returning();
  return inserted;
}

export async function deleteStyleReference(userUid: string, id: number) {
  const [deleted] = await db
    .delete(studioStyleReferences)
    .where(and(eq(studioStyleReferences.id, id), eq(studioStyleReferences.userUid, userUid)))
    .returning({ id: studioStyleReferences.id });
  if (!deleted) throw new CreativeControlError('Style reference not found.', 404);
  return { deleted: true, id: deleted.id };
}

export async function saveVoicePreset(params: {
  userUid: string;
  id?: number | null;
  name: string;
  voiceName: string;
  stylePrompt?: string | null;
  voiceProfileJson?: unknown;
  isDefault?: boolean;
}) {
  const name = (params.name || '').trim();
  const voiceName = (params.voiceName || '').trim();
  if (!name) throw new CreativeControlError('Voice preset name is required.', 400);
  if (!voiceName) throw new CreativeControlError('voiceName is required.', 400);
  const makeDefault = params.isDefault === true;
  const voiceProfile = {
    ...asRecord(params.voiceProfileJson),
    voiceName,
    stylePrompt: (params.stylePrompt || '').trim().slice(0, 1000),
    updatedAt: new Date().toISOString(),
  };

  if (makeDefault) {
    await db
      .update(studioVoicePresets)
      .set({ isDefault: false, updatedAt: new Date() })
      .where(eq(studioVoicePresets.userUid, params.userUid));
  }

  const values = {
    name: name.slice(0, 120),
    voiceName: voiceName.slice(0, 120),
    stylePrompt: (params.stylePrompt || '').trim().slice(0, 1000),
    voiceProfileJson: voiceProfile as never,
    isDefault: makeDefault,
    updatedAt: new Date(),
  };

  let row: typeof studioVoicePresets.$inferSelect;
  if (params.id) {
    const [updated] = await db
      .update(studioVoicePresets)
      .set(values)
      .where(
        and(eq(studioVoicePresets.id, params.id), eq(studioVoicePresets.userUid, params.userUid))
      )
      .returning();
    if (!updated) throw new CreativeControlError('Voice preset not found.', 404);
    row = updated;
  } else {
    const [inserted] = await db
      .insert(studioVoicePresets)
      .values({ userUid: params.userUid, ...values })
      .returning();
    row = inserted;
  }

  if (makeDefault) await setDefaultVoiceProfile(params.userUid, voiceProfile);
  return row;
}

export async function deleteVoicePreset(userUid: string, id: number) {
  const [deleted] = await db
    .delete(studioVoicePresets)
    .where(and(eq(studioVoicePresets.id, id), eq(studioVoicePresets.userUid, userUid)))
    .returning({ id: studioVoicePresets.id });
  if (!deleted) throw new CreativeControlError('Voice preset not found.', 404);
  return { deleted: true, id: deleted.id };
}

export interface ContinuityIssue {
  code: string;
  severity: 'error' | 'warning';
  message: string;
  sceneNumber?: number | null;
}

/**
 * Checks scenes for duplicate numbers, missing scene detail, mixed voices,
 * repeated prompts, duration drift, and brand/character continuity gaps.
 */
export async function runSceneContinuityCheck(params: {
  projectId: number;
  userUid: string;
}) {
  const [project] = await db
    .select()
    .from(projects)
    .where(and(eq(projects.id, params.projectId), eq(projects.userUid, params.userUid)))
    .limit(1);
  if (!project) throw new CreativeControlError('Project not found or access denied.', 404);

  const [projectScenes, settingsRows] = await Promise.all([
    db
      .select()
      .from(scenes)
      .where(eq(scenes.projectId, params.projectId))
      .orderBy(scenes.sceneNumber),
    db.select().from(userSettings).where(eq(userSettings.userUid, params.userUid)).limit(1),
  ]);
  const settings = settingsRows[0] || null;
  const brandKit = asRecord(settings?.brandKitJson || DEFAULT_STUDIO_BRAND_KIT);
  const characterLock = asRecord(brandKit.characterLock);
  const issues: ContinuityIssue[] = [];

  if (projectScenes.length === 0) {
    issues.push({
      code: 'no_scenes',
      severity: 'error',
      message: 'No scenes exist for this project.',
    });
  }

  const seenNumbers = new Set<number>();
  const promptCounts = new Map<string, number>();
  const voices = new Set<string>();
  const cameraCounts = new Map<string, number>();

  for (const scene of projectScenes) {
    if (seenNumbers.has(scene.sceneNumber)) {
      issues.push({
        code: 'duplicate_scene_number',
        severity: 'error',
        sceneNumber: scene.sceneNumber,
        message: `Scene #${scene.sceneNumber}: duplicate scene number.`,
      });
    }
    seenNumbers.add(scene.sceneNumber);

    if (!usableSceneMedia(scene.imageUrl, scene.videoClipUrl)) {
      issues.push({
        code: 'missing_visual',
        severity: 'error',
        sceneNumber: scene.sceneNumber,
        message: `Scene #${scene.sceneNumber}: missing visual asset.`,
      });
    }
    if (!scene.narrationText.trim()) {
      issues.push({
        code: 'missing_narration',
        severity: 'warning',
        sceneNumber: scene.sceneNumber,
        message: `Scene #${scene.sceneNumber}: narration is empty.`,
      });
    }
    if (!scene.visualDescription.trim() && !scene.imagePrompt.trim()) {
      issues.push({
        code: 'missing_visual_prompt',
        severity: 'warning',
        sceneNumber: scene.sceneNumber,
        message: `Scene #${scene.sceneNumber}: visual description and image prompt are empty.`,
      });
    }
    if (scene.textOverlay.length > 60) {
      issues.push({
        code: 'overlay_too_long',
        severity: 'warning',
        sceneNumber: scene.sceneNumber,
        message: `Scene #${scene.sceneNumber}: text overlay is longer than 60 characters.`,
      });
    }
    if (scene.voiceName) voices.add(scene.voiceName);
    const promptKey = scene.imagePrompt.trim().toLowerCase();
    if (promptKey) promptCounts.set(promptKey, (promptCounts.get(promptKey) || 0) + 1);
    const camera = scene.cameraMovement.trim().toLowerCase();
    if (camera) cameraCounts.set(camera, (cameraCounts.get(camera) || 0) + 1);
  }

  for (const [prompt, count] of promptCounts) {
    if (count > 2) {
      issues.push({
        code: 'repeated_visual_prompt',
        severity: 'warning',
        message: `The same image prompt is used ${count} times. Add scene-specific detail for visual variety.`,
        sceneNumber: null,
      });
      break;
    }
  }
  if (voices.size > 1) {
    issues.push({
      code: 'mixed_voice',
      severity: 'warning',
      message: `Scenes use ${voices.size} different voices (${Array.from(voices).join(', ')}).`,
      sceneNumber: null,
    });
  }
  const totalDuration = projectScenes.reduce((sum, scene) => sum + Number(scene.durationSec || 0), 0);
  const targetDuration = Number(project.targetDurationSec || 0);
  if (
    targetDuration > 0 &&
    projectScenes.length > 0 &&
    Math.abs(totalDuration - targetDuration) > Math.max(3, targetDuration * 0.1)
  ) {
    issues.push({
      code: 'duration_drift',
      severity: 'warning',
      message: `Scene total ${Math.round(totalDuration)}s differs from target ${targetDuration}s.`,
      sceneNumber: null,
    });
  }
  const characterName = String(characterLock.characterName || '').trim();
  if (characterLock.enabled === true && characterName && projectScenes.length > 0) {
    const firstName = characterName.split(/\s+/)[0].toLowerCase();
    const mentioned = projectScenes.some((scene) =>
      `${scene.imagePrompt} ${scene.visualDescription} ${scene.narrationText}`
        .toLowerCase()
        .includes(firstName)
    );
    if (!mentioned) {
      issues.push({
        code: 'character_lock_not_referenced',
        severity: 'warning',
        message: `Character lock "${characterName}" is enabled, but no scene prompt references the character.`,
        sceneNumber: null,
      });
    }
  }
  if (projectScenes.length > 3 && cameraCounts.size === 1) {
    issues.push({
      code: 'camera_variety',
      severity: 'warning',
      message: 'All scenes use the same camera movement. Add motion variety.',
      sceneNumber: null,
    });
  }

  const errorCount = issues.filter((issue) => issue.severity === 'error').length;
  const warningCount = issues.length - errorCount;
  const score = Math.max(0, Math.min(100, 100 - errorCount * 15 - warningCount * 5));

  return {
    projectId: params.projectId,
    passed: errorCount === 0,
    score,
    issues,
    checkedAt: new Date().toISOString(),
  };
}

function usableSceneMedia(imageUrl: string | null, videoClipUrl: string | null): boolean {
  const values = [imageUrl, videoClipUrl];
  return values.some((value) => {
    if (!value) return false;
    const trimmed = value.trim();
    return (
      trimmed.startsWith('/') ||
      trimmed.startsWith('https://') ||
      trimmed.startsWith('http://') ||
      trimmed.startsWith('data:image/') ||
      trimmed.startsWith('data:video/')
    );
  });
}
