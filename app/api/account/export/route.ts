import { NextRequest, NextResponse } from 'next/server';
import { eq } from 'drizzle-orm';
import { verifyBearerToken, toApiErrorResponse } from '@/src/lib/firebase-admin.ts';
import { enforceRateLimit } from '@/src/lib/rate-limit.ts';
import { getStudioBootstrapData } from '@/src/lib/studio-repository.ts';
import { db } from '@/src/db/index.ts';
import { profiles } from '@/src/db/schema.ts';

export const dynamic = 'force-dynamic';

/**
 * GET /api/account/export
 * Authenticated self-service data portability export (GDPR / CCPA).
 * Returns a complete JSON archive of the signed-in user's workspace records
 * with all encrypted OAuth secrets stripped.
 */
export async function GET(req: NextRequest) {
  try {
    const decoded = await verifyBearerToken(req.headers.get('authorization'));
    enforceRateLimit({
      userUid: decoded.uid,
      bucket: 'account_export',
      maxRequests: 5,
      windowMs: 60 * 60_000,
      label: 'account data export',
    });

    const [[profile], workspace] = await Promise.all([
      db.select().from(profiles).where(eq(profiles.uid, decoded.uid)).limit(1),
      getStudioBootstrapData(decoded.uid),
    ]);

    const exportPayload = {
      exportedAt: new Date().toISOString(),
      service: 'StoryFrame AI Studio',
      account: profile
        ? {
            uid: profile.uid,
            email: profile.email,
            displayName: profile.displayName,
            role: profile.role,
            planTier: profile.planTier,
            creditsRemaining: profile.creditsRemaining,
            createdAt: profile.createdAt,
          }
        : null,
      settings: workspace.settings,
      projects: workspace.projects,
      scenes: workspace.scenes,
      scripts: workspace.scripts,
      storyboards: workspace.storyboards,
      assets: workspace.assets,
      renderJobs: workspace.renderJobs,
      publishingJobs: workspace.publishingJobs,
      creditTransactions: workspace.creditTransactions,
    };

    const jsonBody = JSON.stringify(exportPayload, null, 2);
    const dateStamp = new Date().toISOString().slice(0, 10);

    return new NextResponse(jsonBody, {
      status: 200,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Disposition': `attachment; filename="storyframe-studio-export-${dateStamp}.json"`,
        'Cache-Control': 'no-store, max-age=0',
      },
    });
  } catch (error: unknown) {
    return toApiErrorResponse(error, 'Failed to export studio account data');
  }
}
