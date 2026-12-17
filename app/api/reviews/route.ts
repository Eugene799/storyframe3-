import { NextRequest, NextResponse } from 'next/server';
import {
  ForbiddenError,
  toApiErrorResponse,
  verifyBearerToken,
} from '@/src/lib/firebase-admin.ts';
import { verifyProjectOwnership } from '@/src/lib/studio-repository.ts';
import {
  ReviewWorkflowError,
  addReviewComment,
  decideReview,
  listProjectReviews,
  submitForReview,
  type ReviewDecisionAction,
  type ReviewTargetType,
} from '@/src/lib/review-workflow.ts';
import { withRouteObservability } from '@/src/lib/observability.ts';

const TARGET_TYPES = new Set<ReviewTargetType>(['script', 'scene', 'final_cut']);
const DECISION_ACTIONS = new Set<ReviewDecisionAction>([
  'approve',
  'request_changes',
  'reject',
]);

/**
 * GET /api/reviews?projectId=123
 * Returns review items, comments, and the audit trail for scripts, scenes, and final cuts.
 */
export async function GET(req: NextRequest) {
  return withRouteObservability(req, 'api.reviews.list', async ({ setScope }) => {
    try {
      const decoded = await verifyBearerToken(req.headers.get('authorization'));
      const projectId = Number(new URL(req.url).searchParams.get('projectId') || 0);
      setScope({ userUid: decoded.uid, projectId: projectId || null });
      if (!projectId) {
        return NextResponse.json({ error: 'projectId query parameter is required.' }, { status: 400 });
      }
      if (!(await verifyProjectOwnership(projectId, decoded.uid))) {
        throw new ForbiddenError('You do not have permission to inspect these reviews.');
      }
      const payload = await listProjectReviews(projectId, decoded.uid);
      return NextResponse.json({ projectId, ...payload });
    } catch (error: unknown) {
      if (error instanceof ReviewWorkflowError) {
        return NextResponse.json({ error: error.message }, { status: error.statusCode });
      }
      return toApiErrorResponse(error, 'Failed to load review workflow');
    }
  });
}

/**
 * POST /api/reviews
 * Actions:
 * - submit: put a script, scene, or final cut into pending_review.
 * - approve / request_changes / reject: decide a review item and record the audit trail.
 * - comment: add a comment to a target or review item.
 */
export async function POST(req: NextRequest) {
  return withRouteObservability(req, 'api.reviews.action', async ({ setScope }) => {
    try {
      const decoded = await verifyBearerToken(req.headers.get('authorization'));
      const body = await req.json();
      const projectId = Number(body.projectId || 0);
      setScope({ userUid: decoded.uid, projectId: projectId || null });
      const action = String(body.action || '').trim().toLowerCase();
      if (!projectId) {
        return NextResponse.json({ error: 'projectId is required.' }, { status: 400 });
      }
      if (!(await verifyProjectOwnership(projectId, decoded.uid))) {
        throw new ForbiddenError('You do not have permission to change reviews for this project.');
      }

      if (action === 'submit') {
        const targetType = String(body.targetType || '') as ReviewTargetType;
        if (!TARGET_TYPES.has(targetType)) {
          return NextResponse.json(
            { error: 'targetType must be script, scene, or final_cut.' },
            { status: 400 }
          );
        }
        const reviewItem = await submitForReview({
          projectId,
          userUid: decoded.uid,
          targetType,
          targetId: targetType === 'final_cut' ? null : Number(body.targetId || 0) || null,
          note: body.note ? String(body.note) : null,
        });
        return NextResponse.json({ reviewItem });
      }

      if (DECISION_ACTIONS.has(action as ReviewDecisionAction)) {
        const reviewItemId = Number(body.reviewItemId || 0);
        if (!reviewItemId) {
          return NextResponse.json({ error: 'reviewItemId is required.' }, { status: 400 });
        }
        const reviewItem = await decideReview({
          projectId,
          userUid: decoded.uid,
          reviewItemId,
          action: action as ReviewDecisionAction,
          note: body.note ? String(body.note) : null,
        });
        return NextResponse.json({ reviewItem });
      }

      if (action === 'comment') {
        const comment = await addReviewComment({
          projectId,
          userUid: decoded.uid,
          reviewItemId: body.reviewItemId ? Number(body.reviewItemId) : null,
          targetType: body.targetType ? (String(body.targetType) as ReviewTargetType) : null,
          targetId: body.targetId ? Number(body.targetId) : null,
          body: String(body.body || body.comment || ''),
        });
        return NextResponse.json({ comment });
      }

      return NextResponse.json({ error: `Unsupported action: ${action || '(none)'}` }, { status: 400 });
    } catch (error: unknown) {
      if (error instanceof ReviewWorkflowError) {
        return NextResponse.json({ error: error.message }, { status: error.statusCode });
      }
      return toApiErrorResponse(error, 'Review workflow action failed');
    }
  });
}
