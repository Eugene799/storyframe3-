import { db } from '../db/index.ts';
import {
  profiles,
  userSettings,
  projects,
  scripts,
  storyboards,
  scenes,
  assets,
  generationJobs,
  agentRuns,
  providerUsage,
  renderJobs,
  publishingJobs,
  projectVersions,
  creditTransactions,
} from '../db/schema.ts';
import { eq, desc, and, inArray, gt, asc, sql } from 'drizzle-orm';
import {
  INLINE_MEDIA_PLACEHOLDER,
  createSignedInlineMediaUrl,
  renewStoredMediaUrl,
  signedMediaUrlReferencesObjectKey,
} from './crypto-and-storage.ts';

import { INITIAL_STUDIO_ADMIN_EMAIL } from './firebase-admin.ts';

function isTransientDbReadError(error: unknown): boolean {
  const err = error as { message?: string; code?: string; cause?: { message?: string; code?: string } } | null;
  const msg = `${err?.message || ''} ${err?.cause?.message || ''}`.toLowerCase();
  const code = `${err?.code || ''} ${err?.cause?.code || ''}`.toUpperCase();
  return (
    msg.includes('query read timeout') ||
    msg.includes('connection terminated') ||
    msg.includes('timeout expired') ||
    code === 'ECONNRESET' ||
    code === 'ETIMEDOUT' ||
    code === '57014'
  );
}

async function withDbReadRetry<T>(fn: () => Promise<T>, maxRetries = 1): Promise<T> {
  let attempt = 0;
  while (true) {
    try {
      return await fn();
    } catch (error) {
      if (attempt < maxRetries && isTransientDbReadError(error)) {
        attempt += 1;
        await new Promise((r) => setTimeout(r, 250 * attempt));
        continue;
      }
      throw error;
    }
  }
}

export async function ensureDirectorProfileAndSeed(uid: string, email: string, displayName?: string) {
  try {
    const isInitialAdmin = email.trim().toLowerCase() === INITIAL_STUDIO_ADMIN_EMAIL.toLowerCase();
    // 1. Upsert user profile safely (never overwrite existing planTier or creditsRemaining on login)
    const [profile] = await db
      .insert(profiles)
      .values({
        uid,
        email,
        displayName: displayName || email.split('@')[0] || 'Studio Director',
        avatarUrl: '/assets/images/avatar_director_profile_1796698008123.jpg',
        role: isInitialAdmin ? 'admin' : 'director',
        planTier: 'draft_starter',
        creditsRemaining: isInitialAdmin ? 2500 : 100,
      })
      .onConflictDoUpdate({
        target: profiles.uid,
        set: {
          email,
          ...(isInitialAdmin ? { role: 'admin' } : {}),
          updatedAt: new Date(),
        },
      })
      .returning();

    // 2. Ensure user_settings exists
    await db
      .insert(userSettings)
      .values({
        userUid: uid,
        defaultQualityTier: 'fast_preview',
        defaultAspectRatio: '16:9',
        maxBudgetPerProjectUsd: 15.0,
        maxConcurrency: 4,
      })
      .onConflictDoNothing({
        target: userSettings.userUid,
      });

    // Clean fresh start: do not auto-seed demo projects or placeholder stock items on new or cleared workspaces.
    return profile;
  } catch (error) {
    console.error('Failed to initialize director profile and seed:', error);
    throw new Error('Database initialization failed. Please try again.', { cause: error });
  }
}

export function sanitizeSettingsForClient<
  T extends { encryptedYoutubeToken?: string | null }
>(settingsRow: T | null | undefined) {
  if (!settingsRow) return null;
  const { encryptedYoutubeToken, ...safeSettings } = settingsRow;
  return {
    ...safeSettings,
    hasYoutubeOAuthToken: Boolean(encryptedYoutubeToken),
  };
}

function redactInlineDataColumn<T extends string | null>(
  col: Parameters<typeof sql>[1]
) {
  return sql<T>`CASE WHEN ${col} LIKE 'data:%' THEN ${INLINE_MEDIA_PLACEHOLDER} ELSE ${col} END`;
}

const studioSceneSelection = {
  id: scenes.id,
  projectId: scenes.projectId,
  storyboardId: scenes.storyboardId,
  sceneNumber: scenes.sceneNumber,
  chapterTitle: scenes.chapterTitle,
  title: scenes.title,
  narrationText: scenes.narrationText,
  visualDescription: scenes.visualDescription,
  imagePrompt: scenes.imagePrompt,
  videoPrompt: scenes.videoPrompt,
  cameraMovement: scenes.cameraMovement,
  lightingNotes: scenes.lightingNotes,
  transitionType: scenes.transitionType,
  durationSec: scenes.durationSec,
  trimStartSec: scenes.trimStartSec,
  trimEndSec: scenes.trimEndSec,
  textOverlay: scenes.textOverlay,
  captionCuesJson: scenes.captionCuesJson,
  imageUrl: redactInlineDataColumn<string | null>(scenes.imageUrl),
  videoClipUrl: redactInlineDataColumn<string | null>(scenes.videoClipUrl),
  audioClipUrl: redactInlineDataColumn<string | null>(scenes.audioClipUrl),
  voiceName: scenes.voiceName,
  status: scenes.status,
  qaScore: scenes.qaScore,
  qaNotes: scenes.qaNotes,
  retryCount: scenes.retryCount,
  errorMessage: scenes.errorMessage,
  providerUsed: scenes.providerUsed,
  createdAt: scenes.createdAt,
  updatedAt: scenes.updatedAt,
};

export async function refreshStoredSceneVideoClipUrls<
  T extends { id: number; videoClipUrl: string | null }
>(uid: string, sceneRows: readonly T[]): Promise<T[]> {
  if (sceneRows.length === 0) return [];
  const sceneIds = sceneRows.map((scene) => scene.id);
  const storedVideoAssets = await withDbReadRetry(() =>
    db
      .select({
        sceneId: assets.sceneId,
        objectKey: assets.objectKey,
        mediaUrl: assets.mediaUrl,
        mimeType: assets.mimeType,
        storageProvider: assets.storageProvider,
      })
      .from(assets)
      .where(
        and(
          eq(assets.userUid, uid),
          eq(assets.assetType, 'video'),
          inArray(assets.sceneId, sceneIds)
        )
      )
      .orderBy(desc(assets.createdAt))
  );
  const assetBySceneId = new Map<number, (typeof storedVideoAssets)[number]>();
  for (const asset of storedVideoAssets) {
    if (
      asset.sceneId !== null &&
      !assetBySceneId.has(asset.sceneId) &&
      signedMediaUrlReferencesObjectKey(asset.mediaUrl, asset.objectKey)
    ) {
      assetBySceneId.set(asset.sceneId, asset);
    }
  }

  const signedUrlCache = new Map<string, Promise<string>>();
  return Promise.all(
    sceneRows.map(async (scene) => {
      const asset = assetBySceneId.get(scene.id);
      if (
        !asset ||
        (asset.storageProvider !== 'cloudflare_r2' && asset.storageProvider !== 'local_signed') ||
        !scene.videoClipUrl ||
        !signedMediaUrlReferencesObjectKey(scene.videoClipUrl, asset.objectKey)
      ) {
        return scene;
      }

      const cacheKey = `${asset.storageProvider}:${asset.objectKey}:${asset.mimeType}`;
      let signedUrl = signedUrlCache.get(cacheKey);
      if (!signedUrl) {
        signedUrl = renewStoredMediaUrl({
          objectKey: asset.objectKey,
          storageProvider: asset.storageProvider,
          contentType: asset.mimeType,
        });
        signedUrlCache.set(cacheKey, signedUrl);
      }
      return { ...scene, videoClipUrl: await signedUrl };
    })
  );
}

async function prepareStudioScenes<T extends {
  id: number;
  imageUrl: string | null;
  videoClipUrl: string | null;
  audioClipUrl: string | null;
}>(uid: string, rawScenes: readonly T[]): Promise<T[]> {
  const renewed = await refreshStoredSceneVideoClipUrls(uid, rawScenes);
  return renewed.map((scene) => ({
    ...scene,
    imageUrl: scene.imageUrl === INLINE_MEDIA_PLACEHOLDER
      ? createSignedInlineMediaUrl({ table: 'scenes', col: 'image_url', id: scene.id, uid })
      : scene.imageUrl,
    videoClipUrl: scene.videoClipUrl === INLINE_MEDIA_PLACEHOLDER
      ? createSignedInlineMediaUrl({ table: 'scenes', col: 'video_clip_url', id: scene.id, uid })
      : scene.videoClipUrl,
    audioClipUrl: scene.audioClipUrl === INLINE_MEDIA_PLACEHOLDER
      ? createSignedInlineMediaUrl({ table: 'scenes', col: 'audio_clip_url', id: scene.id, uid })
      : scene.audioClipUrl,
  }));
}

export async function getProjectScenePage(uid: string, projectId: number, afterId: number) {
  const pageSize = 100;
  const rows = await withDbReadRetry(() =>
    db.select(studioSceneSelection)
      .from(scenes)
      .innerJoin(projects, eq(projects.id, scenes.projectId))
      .where(and(eq(scenes.projectId, projectId), eq(projects.userUid, uid), gt(scenes.id, afterId)))
      .orderBy(asc(scenes.id))
      .limit(pageSize + 1)
  );
  const page = rows.slice(0, pageSize);
  return {
    scenes: await prepareStudioScenes(uid, page),
    nextAfterId: rows.length > pageSize ? page[page.length - 1].id : null,
  };
}

export async function getStudioBootstrapData(uid: string) {
  try {
    // 1. Fetch tenant-scoped projects & assets without transferring multi-megabyte inline data: URIs over SQL,
    //    and stagger into bounded 4-query batches so Cloud SQL pool connections stay responsive.
    const [rawProjects, rawAssets, userJobs, settingsList] = await withDbReadRetry(() =>
      Promise.all([
        db
          .select({
            id: projects.id,
            userUid: projects.userUid,
            title: projects.title,
            description: projects.description,
            formatType: projects.formatType,
            generationMode: projects.generationMode,
            targetDurationSec: projects.targetDurationSec,
            aspectRatio: projects.aspectRatio,
            visualStyle: projects.visualStyle,
            qualityTier: projects.qualityTier,
            targetPlatform: projects.targetPlatform,
            status: projects.status,
            progress: projects.progress,
            creativeBriefJson: projects.creativeBriefJson,
            timelineStateJson: projects.timelineStateJson,
            estimatedCostUsd: projects.estimatedCostUsd,
            actualCostUsd: projects.actualCostUsd,
            thumbnailUrl: redactInlineDataColumn<string | null>(projects.thumbnailUrl),
            finalVideoUrl: projects.finalVideoUrl,
            isShared: projects.isShared,
            createdAt: projects.createdAt,
            updatedAt: projects.updatedAt,
          })
          .from(projects)
          .where(eq(projects.userUid, uid))
          .orderBy(desc(projects.createdAt))
          .limit(35),
        db
          .select({
            id: assets.id,
            userUid: assets.userUid,
            projectId: assets.projectId,
            sceneId: assets.sceneId,
            title: assets.title,
            assetType: assets.assetType,
            storageProvider: assets.storageProvider,
            objectKey: assets.objectKey,
            mediaUrl: redactInlineDataColumn<string>(assets.mediaUrl),
            mimeType: assets.mimeType,
            aspectRatio: assets.aspectRatio,
            durationSec: assets.durationSec,
            sizeBytes: assets.sizeBytes,
            promptUsed: assets.promptUsed,
            providerName: assets.providerName,
            metadataJson: assets.metadataJson,
            createdAt: assets.createdAt,
          })
          .from(assets)
          .where(eq(assets.userUid, uid))
          .orderBy(desc(assets.createdAt))
          .limit(150),
        db
          .select()
          .from(generationJobs)
          .where(eq(generationJobs.userUid, uid))
          .orderBy(desc(generationJobs.createdAt))
          .limit(150),
        db.select().from(userSettings).where(eq(userSettings.userUid, uid)).limit(1),
      ])
    );

    const [userRenders, userPublications, userUsage, userCreditLedger] = await withDbReadRetry(() =>
      Promise.all([
        db
          .select()
          .from(renderJobs)
          .where(eq(renderJobs.userUid, uid))
          .orderBy(desc(renderJobs.createdAt))
          .limit(80),
        db
          .select()
          .from(publishingJobs)
          .where(eq(publishingJobs.userUid, uid))
          .orderBy(desc(publishingJobs.createdAt))
          .limit(100),
        db
          .select()
          .from(providerUsage)
          .where(eq(providerUsage.userUid, uid))
          .orderBy(desc(providerUsage.createdAt))
          .limit(150),
        db
          .select()
          .from(creditTransactions)
          .where(eq(creditTransactions.userUid, uid))
          .orderBy(desc(creditTransactions.createdAt))
          .limit(50),
      ])
    );

    const userProjects = rawProjects.map((proj) => ({
      ...proj,
      sceneCount: 0,
      thumbnailUrl:
        proj.thumbnailUrl === INLINE_MEDIA_PLACEHOLDER
          ? createSignedInlineMediaUrl({
              table: 'projects',
              col: 'thumbnail_url',
              id: proj.id,
              uid,
            })
          : proj.thumbnailUrl,
    }));

    const userAssets = await Promise.all(
      rawAssets.map(async (asset) => ({
        ...asset,
        mediaUrl:
          asset.mediaUrl === INLINE_MEDIA_PLACEHOLDER
            ? createSignedInlineMediaUrl({
                table: 'assets',
                col: 'media_url',
                id: asset.id,
                uid,
              })
            : signedMediaUrlReferencesObjectKey(asset.mediaUrl, asset.objectKey) &&
                (asset.storageProvider === 'cloudflare_r2' || asset.storageProvider === 'local_signed')
              ? await renewStoredMediaUrl({
                  objectKey: asset.objectKey,
                  storageProvider: asset.storageProvider,
                  contentType: asset.mimeType,
                })
              : asset.mediaUrl,
      }))
    );

    const safeSettings = sanitizeSettingsForClient(settingsList[0]);
    const projectIds = userProjects.map((p) => p.id);

    // 2. Query project-scoped child tables strictly via SQL IN (...) to prevent cross-tenant full-table scans
    if (projectIds.length === 0) {
      return {
        projects: userProjects,
        scenes: [],
        scripts: [],
        storyboards: [],
        assets: userAssets,
        generationJobs: userJobs,
        agentRuns: [],
        renderJobs: userRenders,
        publishingJobs: userPublications,
        providerUsage: userUsage,
        creditTransactions: userCreditLedger,
        settings: safeSettings,
        versions: [],
      };
    }

    const [rawScenes, userScripts, userStoryboards, projectSceneCounts] = await withDbReadRetry(() =>
      Promise.all([
        db
          .select(studioSceneSelection)
          .from(scenes)
          .where(inArray(scenes.projectId, projectIds))
          .orderBy(scenes.sceneNumber)
          .limit(400),
        db
          .select()
          .from(scripts)
          .where(inArray(scripts.projectId, projectIds))
          .orderBy(desc(scripts.createdAt))
          .limit(100),
        db
          .select()
          .from(storyboards)
          .where(inArray(storyboards.projectId, projectIds))
          .orderBy(desc(storyboards.createdAt))
          .limit(100),
        db
          .select({
            projectId: scenes.projectId,
            sceneCount: sql<number>`COUNT(*)::int`,
          })
          .from(scenes)
          .where(inArray(scenes.projectId, projectIds))
          .groupBy(scenes.projectId),
      ])
    );

    const [userAgentRuns, versionsList] = await withDbReadRetry(() =>
      Promise.all([
        db
          .select()
          .from(agentRuns)
          .where(inArray(agentRuns.projectId, projectIds))
          .orderBy(agentRuns.agentNumber)
          .limit(300),
        db
          .select()
          .from(projectVersions)
          .where(inArray(projectVersions.projectId, projectIds))
          .orderBy(desc(projectVersions.createdAt))
          .limit(100),
      ])
    );

    const userScenes = await prepareStudioScenes(uid, rawScenes);
    const sceneCountsByProject = new Map(
      projectSceneCounts.map(({ projectId, sceneCount }) => [projectId, sceneCount])
    );

    return {
      projects: userProjects.map((project) => ({
        ...project,
        sceneCount: sceneCountsByProject.get(project.id) ?? 0,
      })),
      scenes: userScenes,
      scripts: userScripts,
      storyboards: userStoryboards,
      assets: userAssets,
      generationJobs: userJobs,
      agentRuns: userAgentRuns,
      renderJobs: userRenders,
      publishingJobs: userPublications,
      providerUsage: userUsage,
      creditTransactions: userCreditLedger,
      settings: safeSettings,
      versions: versionsList,
    };
  } catch (error) {
    console.error('Database query failed in getStudioBootstrapData:', error);
    throw new Error('Failed to load studio workspace data.', { cause: error });
  }
}

export async function verifyProjectOwnership(projectId: number, userUid: string): Promise<boolean> {
  const rows = await db
    .select()
    .from(projects)
    .where(and(eq(projects.id, projectId), eq(projects.userUid, userUid)));
  return rows.length > 0;
}
