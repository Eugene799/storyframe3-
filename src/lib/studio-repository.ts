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
import { eq, desc, and, inArray } from 'drizzle-orm';
import { executeMultiAgentProductionPipeline } from './multi-agent-engine.ts';
import {
  STORYFRAME_60S_SHOWCASE_TITLE,
  STORYFRAME_60S_SHOWCASE_PROMPT,
} from './storyframe-showcase.ts';

import { INITIAL_STUDIO_ADMIN_EMAIL } from './firebase-admin.ts';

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

    // 3. Check if user has any projects; if zero, seed 2 rich studio productions + the 60s StoryFrame AI Showcase
    const existingProjects = await db
      .select({ id: projects.id, title: projects.title })
      .from(projects)
      .where(eq(projects.userUid, uid))
      .limit(50);

    if (existingProjects.length === 0) {
      // Seed Project 1: Short-Form 60s Vertical Reel (9:16)
      await executeMultiAgentProductionPipeline({
        userUid: uid,
        title: 'Quantum Horizon: Inside Autonomous Cleanrooms',
        prompt:
          'A fast-paced 60-second vertical documentary exploring next-generation photonic quantum laboratories, glowing holographic diagnostics, and precision robotics.',
        formatType: 'short_form',
        generationMode: 'text_to_video',
        targetDurationSec: 60,
        aspectRatio: '9:16',
        visualStyle: 'Leica 35mm Editorial Documentary',
        qualityTier: 'fast_preview',
        targetPlatform: 'YouTube Shorts',
        voiceName: 'Kore',
        generateLiveAssets: false,
      });

      // Seed Project 2: Long-Form 5-Minute Multi-Chapter Documentary (16:9)
      await executeMultiAgentProductionPipeline({
        userUid: uid,
        title: 'Abyssal Glass: Engineering the Deep-Sea Observatory',
        prompt:
          'A 5-minute multi-chapter documentary chronicling the structural engineering of a bioluminescent deep-ocean glass research station and alpine telemetry relay.',
        formatType: 'long_form',
        generationMode: 'script_to_video',
        targetDurationSec: 300,
        aspectRatio: '16:9',
        visualStyle: 'Cinematic Architectural Realism',
        qualityTier: 'fast_preview',
        targetPlatform: 'YouTube',
        voiceName: 'Charon',
        generateLiveAssets: false,
      });

      // Also seed curated studio assets in the Asset Library
      await db.insert(assets).values([
        {
          userUid: uid,
          title: 'Alpine Ridge Sunrise Expedition Frame',
          assetType: 'image',
          storageProvider: 'cloudflare_r2',
          objectKey: 'vault/scenes/scene_alpine_expedition.jpg',
          mediaUrl: '/assets/images/scene_alpine_expedition_1796698005532.jpg',
          mimeType: 'image/jpeg',
          aspectRatio: '16:9',
          sizeBytes: 412000,
          promptUsed: 'High-contrast documentary editorial photo of an expedition researcher on an alpine ridge at sunrise',
          providerName: 'gemini-3.1-flash-lite-image',
        },
        {
          userUid: uid,
          title: 'Deep-Sea Bioluminescent Observatory Interior',
          assetType: 'image',
          storageProvider: 'cloudflare_r2',
          objectKey: 'vault/scenes/scene_oceanic_observatory.jpg',
          mediaUrl: '/assets/images/scene_oceanic_observatory_1796698006023.jpg',
          mimeType: 'image/jpeg',
          aspectRatio: '16:9',
          sizeBytes: 398000,
          promptUsed: 'Clean architectural interior of a deep-sea glass observatory looking into bioluminescent water',
          providerName: 'gemini-3.1-flash-lite-image',
        },
        {
          userUid: uid,
          title: 'Tokyo Kinetic Brutalist Facade (Vertical 9:16)',
          assetType: 'image',
          storageProvider: 'cloudflare_r2',
          objectKey: 'vault/scenes/scene_vertical_kinetic_architecture.jpg',
          mediaUrl: '/assets/images/scene_vertical_kinetic_architecture_1796698007282.jpg',
          mimeType: 'image/jpeg',
          aspectRatio: '9:16',
          sizeBytes: 356000,
          promptUsed: 'Vertical 9:16 editorial photograph of modern kinetic brutalist architecture in Tokyo',
          providerName: 'gemini-3.1-flash-lite-image',
        },
      ]);
    }

    // Ensure the canonical 60-Second StoryFrame AI Official Showcase Video is present as the featured production
    const hasStoryFrameShowcase = existingProjects.some((p) =>
      p.title.toLowerCase().includes('storyframe ai')
    );
    if (!hasStoryFrameShowcase) {
      await executeMultiAgentProductionPipeline({
        userUid: uid,
        title: STORYFRAME_60S_SHOWCASE_TITLE,
        prompt: STORYFRAME_60S_SHOWCASE_PROMPT,
        formatType: 'short_form',
        generationMode: 'text_to_video',
        targetDurationSec: 60,
        aspectRatio: '16:9',
        visualStyle: 'Leica 35mm Editorial Documentary',
        qualityTier: 'fast_preview',
        targetPlatform: 'YouTube',
        voiceName: 'Kore',
        generateLiveAssets: false,
      });
    }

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

export async function getStudioBootstrapData(uid: string) {
  try {
    // 1. Fetch tenant-scoped projects and user-owned records first using indexed queries
    const [
      userProjects,
      userAssets,
      userJobs,
      userRenders,
      userPublications,
      userUsage,
      userCreditLedger,
      settingsList,
    ] = await Promise.all([
      db
        .select()
        .from(projects)
        .where(eq(projects.userUid, uid))
        .orderBy(desc(projects.createdAt))
        .limit(50),
      db
        .select()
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
      db.select().from(userSettings).where(eq(userSettings.userUid, uid)).limit(1),
    ]);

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

    const [
      userScenes,
      userScripts,
      userStoryboards,
      userAgentRuns,
      versionsList,
    ] = await Promise.all([
      db
        .select()
        .from(scenes)
        .where(inArray(scenes.projectId, projectIds))
        .orderBy(scenes.sceneNumber),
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
    ]);

    return {
      projects: userProjects,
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
