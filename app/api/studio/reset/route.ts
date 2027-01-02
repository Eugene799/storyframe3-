import { NextRequest, NextResponse } from 'next/server';
import { readJsonRequestBodyWithLimit } from '@/src/lib/crypto-and-storage.ts';
import { eq } from 'drizzle-orm';
import { db } from '@/src/db/index.ts';
import {
  assets,
  generationJobs,
  projects,
  publishingJobs,
  renderJobs,
} from '@/src/db/schema.ts';
import { toApiErrorResponse, verifyBearerToken } from '@/src/lib/firebase-admin.ts';
import { enforceRateLimit } from '@/src/lib/rate-limit.ts';

/**
 * POST /api/studio/reset
 * Safely clears a signed-in user's own workspace projects, queued renders, publishing records,
 * and assets so they can start fresh without clutter. Strictly scoped to decoded.uid.
 */
export async function POST(req: NextRequest) {
  try {
    const decoded = await verifyBearerToken(req.headers.get('authorization'));
    enforceRateLimit({
      userUid: decoded.uid,
      bucket: 'studio_reset',
      maxRequests: 4,
      windowMs: 60_000,
      label: 'workspace cleanup',
    });

    const parsedBody = await readJsonRequestBodyWithLimit(req, 65536);
    if (!parsedBody.ok) {
      return NextResponse.json({ error: parsedBody.error }, { status: parsedBody.status });
    }
    const body = parsedBody.body;
    if (body.confirm !== true) {
      return NextResponse.json(
        { error: 'Confirmation flag is required to clean up workspace items.' },
        { status: 400 }
      );
    }

    const deletedProjects = await db
      .delete(projects)
      .where(eq(projects.userUid, decoded.uid))
      .returning({ id: projects.id });

    await db.delete(assets).where(eq(assets.userUid, decoded.uid));
    await db.delete(renderJobs).where(eq(renderJobs.userUid, decoded.uid));
    await db.delete(publishingJobs).where(eq(publishingJobs.userUid, decoded.uid));
    await db.delete(generationJobs).where(eq(generationJobs.userUid, decoded.uid));

    return NextResponse.json({
      cleaned: true,
      deletedProjectsCount: deletedProjects.length,
    });
  } catch (error: unknown) {
    return toApiErrorResponse(error, 'Failed to clean up workspace');
  }
}
