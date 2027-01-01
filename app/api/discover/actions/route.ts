import { NextRequest, NextResponse } from 'next/server';
import { readJsonRequestBodyWithLimit } from '@/src/lib/crypto-and-storage.ts';
import { verifyBearerToken, toApiErrorResponse } from '@/src/lib/firebase-admin.ts';
import { ensureDirectorProfileAndSeed } from '@/src/lib/studio-repository.ts';
import {
  executeDiscoverCardAction,
  type DiscoverCardActionInput,
} from '@/src/lib/discover-repository.ts';
import { enforceRateLimit } from '@/src/lib/rate-limit.ts';

const ALLOWED_ACTIONS = new Set([
  'save',
  'unsave',
  'dismiss',
  'replace',
  'more_like_this',
  'edit_prompt',
  'restore_demo_batch',
]);

export async function POST(req: NextRequest) {
  try {
    const decoded = await verifyBearerToken(req.headers.get('authorization'));
    enforceRateLimit({
      bucket: 'discover_card_actions',
      userUid: decoded.uid,
      maxRequests: 60,
      windowMs: 60_000,
      label: 'Discover Ideas actions',
    });

    await ensureDirectorProfileAndSeed(
      decoded.uid,
      decoded.email || `${decoded.uid}@storyframe.studio`,
      decoded.name
    );

    const parsedBody = await readJsonRequestBodyWithLimit(req, 131072);
    if (!parsedBody.ok) {
      return NextResponse.json({ error: parsedBody.error }, { status: parsedBody.status });
    }
    const body = parsedBody.body;
    if (!body || typeof body.action !== 'string' || !ALLOWED_ACTIONS.has(body.action)) {
      return NextResponse.json(
        { error: 'Invalid discovery action requested.' },
        { status: 400 }
      );
    }

    if (
      body.action !== 'restore_demo_batch' &&
      (typeof body.ideaId !== 'string' || !body.ideaId.startsWith('didea_'))
    ) {
      return NextResponse.json(
        { error: 'A valid stable ideaId is required for this action.' },
        { status: 400 }
      );
    }

    const ALLOWED_FEEDBACK_TYPES = new Set([
      'not_interested',
      'already_covered',
      'too_similar',
      'avoid_topic',
      'more_like_this',
    ]);

    if (
      body.action === 'dismiss' &&
      body.feedbackType !== undefined &&
      (typeof body.feedbackType !== 'string' || !ALLOWED_FEEDBACK_TYPES.has(body.feedbackType))
    ) {
      return NextResponse.json(
        { error: 'Invalid feedbackType value provided.' },
        { status: 400 }
      );
    }

    const result = await executeDiscoverCardAction(
      decoded.uid,
      body as DiscoverCardActionInput
    );

    return NextResponse.json({
      ok: true,
      message: result.message,
      affectedIdeaId: result.affectedIdeaId,
      createdIdeaId: result.createdIdeaId,
      ...result.workspace,
    });
  } catch (error) {
    if (
      error instanceof Error &&
      (error.message.includes('not found') || error.message.includes('Prompt must be'))
    ) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    return toApiErrorResponse(error, 'Failed to process Discover Ideas action.');
  }
}
