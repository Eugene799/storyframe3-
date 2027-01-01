import { NextRequest, NextResponse } from 'next/server';
import { readJsonRequestBodyWithLimit } from '@/src/lib/crypto-and-storage.ts';
import { verifyBearerToken, toApiErrorResponse } from '@/src/lib/firebase-admin.ts';
import { ensureDirectorProfileAndSeed } from '@/src/lib/studio-repository.ts';
import {
  getDiscoverComplianceSummaryForUser,
  getDiscoverWorkspaceForUser,
  runDiscoverRetentionCleanupForUser,
} from '@/src/lib/discover-repository.ts';
import { enforceRateLimit } from '@/src/lib/rate-limit.ts';

/**
 * GET /api/discover/compliance
 * Returns the authenticated user's private Discover data counts and public YouTube
 * evidence retention compliance status (strictly RLS-scoped, zero secrets).
 */
export async function GET(req: NextRequest) {
  try {
    const decoded = await verifyBearerToken(req.headers.get('authorization'));
    await ensureDirectorProfileAndSeed(
      decoded.uid,
      decoded.email || `${decoded.uid}@storyframe.studio`,
      decoded.name
    );

    const summary = await getDiscoverComplianceSummaryForUser(decoded.uid);
    return NextResponse.json({ ok: true, summary });
  } catch (error) {
    return toApiErrorResponse(error, 'Failed to read Discover privacy and retention summary.');
  }
}

/**
 * POST /api/discover/compliance
 * Runs retention cleanup (expired public YouTube evidence + stale inactive proposals)
 * and optionally resets the user's private personalization feedback history while
 * strictly preserving all saved ideas and project links.
 */
export async function POST(req: NextRequest) {
  try {
    const decoded = await verifyBearerToken(req.headers.get('authorization'));
    enforceRateLimit({
      bucket: 'discover_compliance_cleanup',
      userUid: decoded.uid,
      maxRequests: 10,
      windowMs: 60_000,
      label: 'Discover privacy cleanup',
    });

    await ensureDirectorProfileAndSeed(
      decoded.uid,
      decoded.email || `${decoded.uid}@storyframe.studio`,
      decoded.name
    );

    const parsedBody = await readJsonRequestBodyWithLimit(req, 65536);
    if (!parsedBody.ok) {
      return NextResponse.json({ error: parsedBody.error }, { status: parsedBody.status });
    }
    const body = parsedBody.body as {
      resetFeedbackHistory?: boolean;
      pruneStaleInactiveProposals?: boolean;
    };

    const cleanup = await runDiscoverRetentionCleanupForUser(decoded.uid, {
      resetFeedbackHistory: Boolean(body.resetFeedbackHistory),
      pruneStaleInactiveProposals: body.pruneStaleInactiveProposals !== false,
    });

    const [summary, workspace] = await Promise.all([
      getDiscoverComplianceSummaryForUser(decoded.uid),
      getDiscoverWorkspaceForUser(decoded.uid),
    ]);

    return NextResponse.json({
      ok: true,
      cleanup,
      summary,
      ...workspace,
    });
  } catch (error) {
    return toApiErrorResponse(error, 'Failed to execute Discover privacy cleanup.');
  }
}
