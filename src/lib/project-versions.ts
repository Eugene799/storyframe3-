import { and, desc, eq } from 'drizzle-orm';
import { db } from '../db/index.ts';
import {
  projectVersions,
  projects,
  scenes,
  scripts,
  storyboards,
} from '../db/schema.ts';

export class VersionControlError extends Error {
  public readonly statusCode: number;

  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = 'VersionControlError';
    this.statusCode = statusCode;
  }
}

export interface ProjectSnapshotProject {
  title: string;
  description: string;
  formatType: string;
  generationMode: string;
  targetDurationSec: number;
  aspectRatio: string;
  visualStyle: string;
  qualityTier: string;
  targetPlatform: string;
  creativeBriefJson: unknown;
  timelineStateJson: unknown;
  thumbnailUrl: string | null;
  finalVideoUrl: string | null;
}

export interface ProjectSnapshotScene {
  sourceId?: number;
  storyboardSourceId?: number | null;
  sceneNumber: number;
  chapterTitle: string;
  title: string;
  narrationText: string;
  visualDescription: string;
  imagePrompt: string;
  videoPrompt: string;
  cameraMovement: string;
  lightingNotes: string;
  transitionType: string;
  durationSec: number;
  trimStartSec: number;
  trimEndSec: number;
  textOverlay: string;
  captionCuesJson: unknown;
  imageUrl: string | null;
  videoClipUrl: string | null;
  audioClipUrl: string | null;
  voiceName: string;
  status: string;
  qaScore: number;
  qaNotes: string;
  retryCount: number;
  errorMessage: string | null;
  providerUsed: string;
}

export interface ProjectSnapshot {
  version: 2;
  project: ProjectSnapshotProject;
  scripts: Array<Record<string, unknown>>;
  storyboards: Array<Record<string, unknown>>;
  scenes: ProjectSnapshotScene[];
  capturedAt: string;
  capturedByUid: string;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function parseSnapshot(raw: unknown): Partial<ProjectSnapshot> {
  const obj = asRecord(raw);
  return obj as Partial<ProjectSnapshot>;
}

async function requireOwnedProject(projectId: number, userUid: string) {
  const [project] = await db
    .select()
    .from(projects)
    .where(and(eq(projects.id, projectId), eq(projects.userUid, userUid)))
    .limit(1);
  if (!project) {
    throw new VersionControlError('Project not found or access denied.', 403);
  }
  return project;
}

async function buildProjectSnapshot(
  project: typeof projects.$inferSelect,
  userUid: string
): Promise<ProjectSnapshot> {
  const projectId = project.id;
  const [projectScripts, projectStoryboards, projectScenes] = await Promise.all([
    db.select().from(scripts).where(eq(scripts.projectId, projectId)).orderBy(scripts.id),
    db
      .select()
      .from(storyboards)
      .where(eq(storyboards.projectId, projectId))
      .orderBy(storyboards.id),
    db.select().from(scenes).where(eq(scenes.projectId, projectId)).orderBy(scenes.sceneNumber),
  ]);

  return {
    version: 2,
    project: {
      title: project.title,
      description: project.description,
      formatType: project.formatType,
      generationMode: project.generationMode,
      targetDurationSec: project.targetDurationSec,
      aspectRatio: project.aspectRatio,
      visualStyle: project.visualStyle,
      qualityTier: project.qualityTier,
      targetPlatform: project.targetPlatform,
      creativeBriefJson: project.creativeBriefJson ?? null,
      timelineStateJson: project.timelineStateJson ?? null,
      thumbnailUrl: project.thumbnailUrl ?? null,
      finalVideoUrl: project.finalVideoUrl ?? null,
    },
    scripts: projectScripts.map((row) => ({
      hookText: row.hookText,
      fullNarration: row.fullNarration,
      callToAction: row.callToAction,
      estimatedDurationSec: row.estimatedDurationSec,
      chaptersJson: row.chaptersJson ?? null,
      alternativeHooksJson: row.alternativeHooksJson ?? null,
    })),
    storyboards: projectStoryboards.map((row) => ({
      sourceId: row.id,
      styleGuide: row.styleGuide,
      characterBibleJson: row.characterBibleJson,
      continuityRules: row.continuityRules,
      totalScenes: row.totalScenes,
    })),
    scenes: projectScenes.map((row) => ({
      sourceId: row.id,
      storyboardSourceId: row.storyboardId ?? null,
      sceneNumber: row.sceneNumber,
      chapterTitle: row.chapterTitle,
      title: row.title,
      narrationText: row.narrationText,
      visualDescription: row.visualDescription,
      imagePrompt: row.imagePrompt,
      videoPrompt: row.videoPrompt,
      cameraMovement: row.cameraMovement,
      lightingNotes: row.lightingNotes,
      transitionType: row.transitionType,
      durationSec: row.durationSec,
      trimStartSec: row.trimStartSec,
      trimEndSec: row.trimEndSec,
      textOverlay: row.textOverlay,
      captionCuesJson: row.captionCuesJson ?? null,
      imageUrl: row.imageUrl ?? null,
      videoClipUrl: row.videoClipUrl ?? null,
      audioClipUrl: row.audioClipUrl ?? null,
      voiceName: row.voiceName,
      status: row.status,
      qaScore: row.qaScore,
      qaNotes: row.qaNotes,
      retryCount: row.retryCount,
      errorMessage: row.errorMessage ?? null,
      providerUsed: row.providerUsed,
    })),
    capturedAt: new Date().toISOString(),
    capturedByUid: userUid,
  };
}

export async function captureProjectSnapshot(
  projectId: number,
  userUid: string
): Promise<ProjectSnapshot> {
  const project = await requireOwnedProject(projectId, userUid);
  return buildProjectSnapshot(project, userUid);
}

async function insertProjectVersionSnapshot(
  project: typeof projects.$inferSelect,
  userUid: string,
  label?: string
): Promise<typeof projectVersions.$inferSelect> {
  const snapshot = await buildProjectSnapshot(project, userUid);
  const [latest] = await db
    .select({ versionNumber: projectVersions.versionNumber })
    .from(projectVersions)
    .where(eq(projectVersions.projectId, project.id))
    .orderBy(desc(projectVersions.versionNumber))
    .limit(1);
  const nextVersionNumber = (latest?.versionNumber || 0) + 1;

  const [inserted] = await db
    .insert(projectVersions)
    .values({
      projectId: project.id,
      versionNumber: nextVersionNumber,
      label: (label || `Snapshot v${nextVersionNumber}`).slice(0, 160),
      snapshotJson: snapshot,
    })
    .returning();
  return inserted;
}

export async function createProjectVersionSnapshot(params: {
  projectId: number;
  userUid: string;
  label?: string;
}): Promise<typeof projectVersions.$inferSelect> {
  const project = await requireOwnedProject(params.projectId, params.userUid);
  return insertProjectVersionSnapshot(project, params.userUid, params.label);
}

export interface ProjectVersionSummary {
  id: number;
  projectId: number;
  versionNumber: number;
  label: string;
  createdAt: Date;
  summary: {
    restorable: boolean;
    title: string | null;
    sceneCount: number;
    scriptCount: number;
    storyboardCount: number;
    targetDurationSec: number | null;
    aspectRatio: string | null;
  };
}

export async function listProjectVersions(
  projectId: number,
  userUid: string
): Promise<ProjectVersionSummary[]> {
  await requireOwnedProject(projectId, userUid);
  const rows = await db
    .select()
    .from(projectVersions)
    .where(eq(projectVersions.projectId, projectId))
    .orderBy(desc(projectVersions.versionNumber))
    .limit(100);

  return rows.map((row) => {
    const snapshot = parseSnapshot(row.snapshotJson);
    const project = snapshot.project;
    return {
      id: row.id,
      projectId: row.projectId,
      versionNumber: row.versionNumber,
      label: row.label,
      createdAt: row.createdAt,
      summary: {
        restorable: Boolean(project && Array.isArray(snapshot.scenes)),
        title: project?.title || null,
        sceneCount: Array.isArray(snapshot.scenes) ? snapshot.scenes.length : 0,
        scriptCount: Array.isArray(snapshot.scripts) ? snapshot.scripts.length : 0,
        storyboardCount: Array.isArray(snapshot.storyboards) ? snapshot.storyboards.length : 0,
        targetDurationSec: project?.targetDurationSec ?? null,
        aspectRatio: project?.aspectRatio || null,
      },
    };
  });
}

export function compareSnapshots(
  baseRaw: unknown,
  targetRaw: unknown
): {
  projectChanges: Array<{ field: string; from: unknown; to: unknown }>;
  timelineChanged: boolean;
  creativeBriefChanged: boolean;
  scenes: {
    added: number[];
    removed: number[];
    changed: Array<{ sceneNumber: number; fields: string[] }>;
  };
  scripts: { added: number; removed: number; changed: number };
  storyboards: { added: number; removed: number; changed: number };
} {
  const base = parseSnapshot(baseRaw);
  const target = parseSnapshot(targetRaw);
  const baseProject = asRecord(base.project);
  const targetProject = asRecord(target.project);

  const projectFields = [
    'title',
    'description',
    'formatType',
    'generationMode',
    'targetDurationSec',
    'aspectRatio',
    'visualStyle',
    'qualityTier',
    'targetPlatform',
  ];
  const projectChanges = projectFields
    .filter((field) => JSON.stringify(baseProject[field] ?? null) !== JSON.stringify(targetProject[field] ?? null))
    .map((field) => ({
      field,
      from: baseProject[field] ?? null,
      to: targetProject[field] ?? null,
    }));

  const timelineChanged =
    JSON.stringify(baseProject.timelineStateJson ?? null) !==
    JSON.stringify(targetProject.timelineStateJson ?? null);
  const creativeBriefChanged =
    JSON.stringify(baseProject.creativeBriefJson ?? null) !==
    JSON.stringify(targetProject.creativeBriefJson ?? null);

  const baseScenes = Array.isArray(base.scenes) ? base.scenes : [];
  const targetScenes = Array.isArray(target.scenes) ? target.scenes : [];
  const baseMap = new Map<number, Record<string, unknown>>();
  const targetMap = new Map<number, Record<string, unknown>>();
  for (const scene of baseScenes) baseMap.set(Number(scene.sceneNumber), asRecord(scene));
  for (const scene of targetScenes) targetMap.set(Number(scene.sceneNumber), asRecord(scene));

  const sceneFields = [
    'title',
    'narrationText',
    'visualDescription',
    'imagePrompt',
    'videoPrompt',
    'cameraMovement',
    'lightingNotes',
    'transitionType',
    'durationSec',
    'trimStartSec',
    'trimEndSec',
    'textOverlay',
    'captionCuesJson',
    'imageUrl',
    'videoClipUrl',
    'audioClipUrl',
    'voiceName',
    'status',
    'providerUsed',
  ];
  const added: number[] = [];
  const removed: number[] = [];
  const changed: Array<{ sceneNumber: number; fields: string[] }> = [];

  for (const sceneNumber of targetMap.keys()) {
    if (!baseMap.has(sceneNumber)) added.push(sceneNumber);
  }
  for (const sceneNumber of baseMap.keys()) {
    if (!targetMap.has(sceneNumber)) removed.push(sceneNumber);
  }
  for (const [sceneNumber, baseScene] of baseMap) {
    const targetScene = targetMap.get(sceneNumber);
    if (!targetScene) continue;
    const fields = sceneFields.filter(
      (field) =>
        JSON.stringify(baseScene[field] ?? null) !== JSON.stringify(targetScene[field] ?? null)
    );
    if (fields.length > 0) changed.push({ sceneNumber, fields });
  }

  function diffRecordList(a: unknown, b: unknown): { added: number; removed: number; changed: number } {
    const left = Array.isArray(a) ? a.map((item) => JSON.stringify(item)) : [];
    const right = Array.isArray(b) ? b.map((item) => JSON.stringify(item)) : [];
    const leftCounts = new Map<string, number>();
    const rightCounts = new Map<string, number>();
    for (const item of left) leftCounts.set(item, (leftCounts.get(item) || 0) + 1);
    for (const item of right) rightCounts.set(item, (rightCounts.get(item) || 0) + 1);
    let added = 0;
    let removed = 0;
    for (const [item, count] of rightCounts) {
      const before = leftCounts.get(item) || 0;
      if (count > before) added += count - before;
    }
    for (const [item, count] of leftCounts) {
      const after = rightCounts.get(item) || 0;
      if (count > after) removed += count - after;
    }
    return { added, removed, changed: added + removed > 0 ? added + removed : 0 };
  }

  return {
    projectChanges,
    timelineChanged,
    creativeBriefChanged,
    scenes: {
      added: added.sort((x, y) => x - y),
      removed: removed.sort((x, y) => x - y),
      changed: changed.sort((x, y) => x.sceneNumber - y.sceneNumber),
    },
    scripts: diffRecordList(base.scripts, target.scripts),
    storyboards: diffRecordList(base.storyboards, target.storyboards),
  };
}

export async function compareProjectVersions(params: {
  projectId: number;
  userUid: string;
  baseVersionId: number;
  targetVersionId: number;
}) {
  await requireOwnedProject(params.projectId, params.userUid);
  const rows = await db
    .select()
    .from(projectVersions)
    .where(eq(projectVersions.projectId, params.projectId));
  const base = rows.find((row) => row.id === params.baseVersionId);
  const target = rows.find((row) => row.id === params.targetVersionId);
  if (!base || !target) {
    throw new VersionControlError('Both versions must belong to this project.', 404);
  }
  return {
    base: { id: base.id, versionNumber: base.versionNumber, label: base.label },
    target: { id: target.id, versionNumber: target.versionNumber, label: target.label },
    diff: compareSnapshots(base.snapshotJson, target.snapshotJson),
  };
}

export async function restoreProjectVersion(params: {
  projectId: number;
  userUid: string;
  versionId: number;
}): Promise<{
  restoredVersionId: number;
  versionNumber: number;
  safetySnapshotId: number;
  restored: { sceneCount: number; scriptCount: number; storyboardCount: number };
}> {
  const project = await requireOwnedProject(params.projectId, params.userUid);
  const [version] = await db
    .select()
    .from(projectVersions)
    .where(
      and(eq(projectVersions.id, params.versionId), eq(projectVersions.projectId, params.projectId))
    )
    .limit(1);
  if (!version) {
    throw new VersionControlError('Version not found for this project.', 404);
  }
  const snapshot = parseSnapshot(version.snapshotJson);
  if (!snapshot.project || !Array.isArray(snapshot.scenes)) {
    throw new VersionControlError(
      'This snapshot is a legacy lightweight record and cannot be restored. Create a new version snapshot first.',
      400
    );
  }

  // Keep a safety snapshot so a restore can be rolled back.
  const safety = await insertProjectVersionSnapshot(
    project,
    params.userUid,
    `Auto-snapshot before restoring v${version.versionNumber}`
  );

  const projectData = snapshot.project;
  const snapshotScripts = Array.isArray(snapshot.scripts) ? snapshot.scripts : [];
  const snapshotStoryboards = Array.isArray(snapshot.storyboards) ? snapshot.storyboards : [];
  const snapshotScenes = snapshot.scenes;

  await db.transaction(async (tx) => {
    await tx
      .update(projects)
      .set({
        title: String(projectData.title || 'Restored Production'),
        description: String(projectData.description || ''),
        formatType: String(projectData.formatType || 'short_form'),
        generationMode: String(projectData.generationMode || 'text_to_video'),
        targetDurationSec: Number(projectData.targetDurationSec) || 60,
        aspectRatio: String(projectData.aspectRatio || '16:9'),
        visualStyle: String(projectData.visualStyle || 'Cinematic Documentary'),
        qualityTier: String(projectData.qualityTier || 'fast_preview'),
        targetPlatform: String(projectData.targetPlatform || 'YouTube Shorts'),
        creativeBriefJson: (projectData.creativeBriefJson ?? null) as never,
        timelineStateJson: (projectData.timelineStateJson ?? null) as never,
        thumbnailUrl: projectData.thumbnailUrl ?? null,
        finalVideoUrl: projectData.finalVideoUrl ?? null,
        updatedAt: new Date(),
      })
      .where(and(eq(projects.id, params.projectId), eq(projects.userUid, params.userUid)));

    await tx.delete(scenes).where(eq(scenes.projectId, params.projectId));
    await tx.delete(scripts).where(eq(scripts.projectId, params.projectId));
    await tx.delete(storyboards).where(eq(storyboards.projectId, params.projectId));

    if (snapshotScripts.length > 0) {
      await tx.insert(scripts).values(
        snapshotScripts.map((item) => {
          const row = asRecord(item);
          return {
            projectId: params.projectId,
            hookText: String(row.hookText || ''),
            fullNarration: String(row.fullNarration || ''),
            callToAction: String(row.callToAction || ''),
            estimatedDurationSec: Number(row.estimatedDurationSec) || 0,
            chaptersJson: (row.chaptersJson ?? null) as never,
            alternativeHooksJson: (row.alternativeHooksJson ?? null) as never,
          };
        })
      );
    }

    const storyboardIdBySource = new Map<number, number>();
    if (snapshotStoryboards.length > 0) {
      const insertedStoryboards = await tx
        .insert(storyboards)
        .values(
          snapshotStoryboards.map((item) => {
            const row = asRecord(item);
            return {
              projectId: params.projectId,
              styleGuide: String(row.styleGuide || 'Cinematic Documentary'),
              characterBibleJson: (row.characterBibleJson ?? {}) as never,
              continuityRules: String(row.continuityRules || ''),
              totalScenes: Number(row.totalScenes) || snapshotScenes.length,
            };
          })
        )
        .returning({ id: storyboards.id });
      snapshotStoryboards.forEach((item, index) => {
        const sourceId = Number(asRecord(item).sourceId);
        const newId = insertedStoryboards[index]?.id;
        if (Number.isFinite(sourceId) && newId) {
          storyboardIdBySource.set(sourceId, newId);
        }
      });
    }

    if (snapshotScenes.length > 0) {
      await tx.insert(scenes).values(
        snapshotScenes.map((scene) => {
          const row = asRecord(scene);
          const sourceStoryboardId = Number(row.storyboardSourceId ?? row.storyboardId);
          const storyboardId = Number.isFinite(sourceStoryboardId)
            ? storyboardIdBySource.get(sourceStoryboardId) ?? null
            : null;
          return {
            projectId: params.projectId,
            storyboardId,
            sceneNumber: Number(row.sceneNumber) || 1,
            chapterTitle: String(row.chapterTitle || 'Act I'),
            title: String(row.title || 'Restored Scene'),
            narrationText: String(row.narrationText || ''),
            visualDescription: String(row.visualDescription || ''),
            imagePrompt: String(row.imagePrompt || ''),
            videoPrompt: String(row.videoPrompt || ''),
            cameraMovement: String(row.cameraMovement || 'Slow Dolly In'),
            lightingNotes: String(row.lightingNotes || ''),
            transitionType: String(row.transitionType || 'Cross Dissolve'),
            durationSec: Number(row.durationSec) || 6,
            trimStartSec: Number(row.trimStartSec) || 0,
            trimEndSec: Number(row.trimEndSec ?? row.durationSec) || 6,
            textOverlay: String(row.textOverlay || ''),
            captionCuesJson: (row.captionCuesJson ?? null) as never,
            imageUrl: (row.imageUrl ?? null) as string | null,
            videoClipUrl: (row.videoClipUrl ?? null) as string | null,
            audioClipUrl: (row.audioClipUrl ?? null) as string | null,
            voiceName: String(row.voiceName || 'Kore'),
            status: String(row.status || 'completed'),
            qaScore: Number(row.qaScore) || 96,
            qaNotes: String(row.qaNotes || ''),
            retryCount: Number(row.retryCount) || 0,
            errorMessage: (row.errorMessage ?? null) as string | null,
            providerUsed: String(row.providerUsed || 'storyframe_restore'),
            updatedAt: new Date(),
          };
        })
      );
    }
  });

  return {
    restoredVersionId: version.id,
    versionNumber: version.versionNumber,
    safetySnapshotId: safety.id,
    restored: {
      sceneCount: snapshotScenes.length,
      scriptCount: snapshotScripts.length,
      storyboardCount: snapshotStoryboards.length,
    },
  };
}
