import { and, desc, eq, isNull } from 'drizzle-orm';
import { db } from '../db/index.ts';
import {
  projects,
  reviewAuditEvents,
  reviewComments,
  reviewItems,
  scenes,
  scripts,
} from '../db/schema.ts';

export type ReviewTargetType = 'script' | 'scene' | 'final_cut';
export type ReviewStatus =
  | 'pending_review'
  | 'approved'
  | 'changes_requested'
  | 'rejected';
export type ReviewDecisionAction = 'approve' | 'request_changes' | 'reject';

export class ReviewWorkflowError extends Error {
  public readonly statusCode: number;

  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = 'ReviewWorkflowError';
    this.statusCode = statusCode;
  }
}

function isReviewTargetType(value: unknown): value is ReviewTargetType {
  return value === 'script' || value === 'scene' || value === 'final_cut';
}

async function requireOwnedProject(projectId: number, userUid: string) {
  const [project] = await db
    .select()
    .from(projects)
    .where(and(eq(projects.id, projectId), eq(projects.userUid, userUid)))
    .limit(1);
  if (!project) {
    throw new ReviewWorkflowError('Project not found or access denied.', 404);
  }
  return project;
}

async function validateTarget(
  projectId: number,
  targetType: ReviewTargetType,
  targetId: number | null
): Promise<void> {
  if (targetType === 'final_cut') {
    return;
  }
  if (!targetId || !Number.isInteger(targetId) || targetId <= 0) {
    throw new ReviewWorkflowError(`targetId is required for ${targetType} reviews.`, 400);
  }
  if (targetType === 'scene') {
    const [scene] = await db
      .select({ id: scenes.id })
      .from(scenes)
      .where(and(eq(scenes.id, targetId), eq(scenes.projectId, projectId)))
      .limit(1);
    if (!scene) throw new ReviewWorkflowError('Scene not found in this project.', 404);
    return;
  }
  const [script] = await db
    .select({ id: scripts.id })
    .from(scripts)
    .where(and(eq(scripts.id, targetId), eq(scripts.projectId, projectId)))
    .limit(1);
  if (!script) throw new ReviewWorkflowError('Script not found in this project.', 404);
}

export async function listProjectReviews(projectId: number, userUid: string) {
  await requireOwnedProject(projectId, userUid);
  const [items, comments, audit] = await Promise.all([
    db
      .select()
      .from(reviewItems)
      .where(eq(reviewItems.projectId, projectId))
      .orderBy(desc(reviewItems.updatedAt))
      .limit(200),
    db
      .select()
      .from(reviewComments)
      .where(eq(reviewComments.projectId, projectId))
      .orderBy(desc(reviewComments.createdAt))
      .limit(300),
    db
      .select()
      .from(reviewAuditEvents)
      .where(eq(reviewAuditEvents.projectId, projectId))
      .orderBy(desc(reviewAuditEvents.createdAt))
      .limit(300),
  ]);
  return { reviewItems: items, comments, auditTrail: audit };
}

export async function submitForReview(params: {
  projectId: number;
  userUid: string;
  targetType: ReviewTargetType;
  targetId?: number | null;
  note?: string | null;
}): Promise<typeof reviewItems.$inferSelect> {
  await requireOwnedProject(params.projectId, params.userUid);
  if (!isReviewTargetType(params.targetType)) {
    throw new ReviewWorkflowError('targetType must be script, scene, or final_cut.', 400);
  }
  const targetId =
    params.targetType === 'final_cut' ? null : Number(params.targetId || 0) || null;
  await validateTarget(params.projectId, params.targetType, targetId);

  const [existing] = await db
    .select()
    .from(reviewItems)
    .where(
      and(
        eq(reviewItems.projectId, params.projectId),
        eq(reviewItems.targetType, params.targetType),
        targetId === null ? isNull(reviewItems.targetId) : eq(reviewItems.targetId, targetId)
      )
    )
    .orderBy(desc(reviewItems.id))
    .limit(1);

  let item: typeof reviewItems.$inferSelect;
  const previousStatus = existing?.status || null;
  if (existing) {
    const [updated] = await db
      .update(reviewItems)
      .set({
        status: 'pending_review',
        submittedByUid: params.userUid,
        decidedByUid: null,
        decisionNote: null,
        updatedAt: new Date(),
      })
      .where(eq(reviewItems.id, existing.id))
      .returning();
    item = updated;
  } else {
    const [inserted] = await db
      .insert(reviewItems)
      .values({
        projectId: params.projectId,
        targetType: params.targetType,
        targetId,
        status: 'pending_review',
        submittedByUid: params.userUid,
        decidedByUid: null,
        decisionNote: null,
      })
      .returning();
    item = inserted;
  }

  await db.insert(reviewAuditEvents).values({
    projectId: params.projectId,
    reviewItemId: item.id,
    targetType: params.targetType,
    targetId,
    actorUid: params.userUid,
    action: existing ? 'resubmitted' : 'submitted',
    fromStatus: previousStatus,
    toStatus: 'pending_review',
    note: (params.note || '').trim().slice(0, 1000) || null,
  });
  return item;
}

export async function decideReview(params: {
  projectId: number;
  userUid: string;
  reviewItemId: number;
  action: ReviewDecisionAction;
  note?: string | null;
}): Promise<typeof reviewItems.$inferSelect> {
  await requireOwnedProject(params.projectId, params.userUid);
  const [item] = await db
    .select()
    .from(reviewItems)
    .where(
      and(eq(reviewItems.id, params.reviewItemId), eq(reviewItems.projectId, params.projectId))
    )
    .limit(1);
  if (!item) throw new ReviewWorkflowError('Review item not found.', 404);

  const nextStatus: ReviewStatus =
    params.action === 'approve'
      ? 'approved'
      : params.action === 'request_changes'
      ? 'changes_requested'
      : 'rejected';
  const note = (params.note || '').trim().slice(0, 2000) || null;
  if (params.action !== 'approve' && !note) {
    throw new ReviewWorkflowError('A note is required when requesting changes or rejecting.', 400);
  }

  const [updated] = await db
    .update(reviewItems)
    .set({
      status: nextStatus,
      decidedByUid: params.userUid,
      decisionNote: note,
      updatedAt: new Date(),
    })
    .where(eq(reviewItems.id, item.id))
    .returning();

  await db.insert(reviewAuditEvents).values({
    projectId: params.projectId,
    reviewItemId: item.id,
    targetType: item.targetType,
    targetId: item.targetId,
    actorUid: params.userUid,
    action: params.action,
    fromStatus: item.status,
    toStatus: nextStatus,
    note,
  });
  return updated;
}

export async function addReviewComment(params: {
  projectId: number;
  userUid: string;
  reviewItemId?: number | null;
  targetType?: ReviewTargetType | null;
  targetId?: number | null;
  body: string;
}): Promise<typeof reviewComments.$inferSelect> {
  await requireOwnedProject(params.projectId, params.userUid);
  const body = params.body.trim();
  if (!body) throw new ReviewWorkflowError('Comment body is required.', 400);
  if (body.length > 4000) throw new ReviewWorkflowError('Comment is too long (max 4000 chars).', 400);

  let targetType: ReviewTargetType | null = params.targetType ?? null;
  let targetId: number | null = params.targetId ?? null;
  let reviewItemId: number | null = null;

  if (params.reviewItemId) {
    const [item] = await db
      .select()
      .from(reviewItems)
      .where(
        and(eq(reviewItems.id, params.reviewItemId), eq(reviewItems.projectId, params.projectId))
      )
      .limit(1);
    if (!item) throw new ReviewWorkflowError('Review item not found.', 404);
    reviewItemId = item.id;
    targetType = item.targetType as ReviewTargetType;
    targetId = item.targetId ?? null;
  }

  if (!targetType || !isReviewTargetType(targetType)) {
    throw new ReviewWorkflowError('targetType or reviewItemId is required.', 400);
  }
  if (targetType === 'final_cut') {
    targetId = null;
  } else {
    targetId = Number(targetId || 0) || null;
  }
  await validateTarget(params.projectId, targetType, targetId);

  const [inserted] = await db
    .insert(reviewComments)
    .values({
      projectId: params.projectId,
      reviewItemId,
      targetType,
      targetId,
      authorUid: params.userUid,
      body,
    })
    .returning();

  await db.insert(reviewAuditEvents).values({
    projectId: params.projectId,
    reviewItemId,
    targetType,
    targetId,
    actorUid: params.userUid,
    action: 'commented',
    note: body.slice(0, 1000),
  });

  return inserted;
}
