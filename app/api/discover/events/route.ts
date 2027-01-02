import { NextRequest, NextResponse } from 'next/server';
import { readJsonRequestBodyWithLimit } from '@/src/lib/crypto-and-storage.ts';
import { verifyBearerToken, toApiErrorResponse } from '@/src/lib/firebase-admin.ts';
import { ensureDirectorProfileAndSeed } from '@/src/lib/studio-repository.ts';
import { recordDiscoverIdeaViews } from '@/src/lib/discover-repository.ts';
import { enforceRateLimit } from '@/src/lib/rate-limit.ts';
import { isValidDiscoverIdeaId } from '@/src/lib/discover-handoff.ts';

/**
 * POST /api/discover/events
 *
 * Phase D6: Records batched private `idea_viewed` product events for the authenticated user.
 * Authoritative mutation events (`idea_saved`, `idea_dismissed`, `idea_used`, `project_completed`)
 * are recorded strictly server-side from their corresponding domain actions so client callers
 * cannot forge workflow completions.
 *
 * These events track internal StoryFrame workflow usage only and are NEVER presented as
 * proof of public video performance.
 */
export async function POST(req: NextRequest) {
  try {
    const decoded = await verifyBearerToken(req.headers.get('authorization'));
    enforceRateLimit({
      bucket: 'discover_product_events',
      userUid: decoded.uid,
      maxRequests: 60,
      windowMs: 60_000,
      label: 'Discover product events',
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
    const body = parsedBody.body as {
      eventType?: string;
      ideaIds?: unknown;
      sourceTab?: string;
    };

    if (body.eventType !== 'idea_viewed') {
      return NextResponse.json(
        { error: 'Only idea_viewed events may be submitted from the client.' },
        { status: 400 }
      );
    }

    if (!Array.isArray(body.ideaIds) || body.ideaIds.length === 0) {
      return NextResponse.json({ ok: true, recordedCount: 0 });
    }

    const sanitizedIdeaIds = Array.from(
      new Set(
        body.ideaIds
          .filter((id): id is string => typeof id === 'string' && isValidDiscoverIdeaId(id))
          .slice(0, 12)
      )
    );

    if (sanitizedIdeaIds.length === 0) {
      return NextResponse.json({ ok: true, recordedCount: 0 });
    }

    const sourceTab =
      body.sourceTab === 'long_form' || body.sourceTab === 'saved'
        ? body.sourceTab
        : 'short_form';

    const recordedCount = await recordDiscoverIdeaViews(decoded.uid, sanitizedIdeaIds, sourceTab);
    return NextResponse.json({ ok: true, recordedCount });
  } catch (error) {
    return toApiErrorResponse(error, 'Failed to record Discover product event.');
  }
}
