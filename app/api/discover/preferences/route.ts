import { NextRequest, NextResponse } from 'next/server';
import { readJsonRequestBodyWithLimit } from '@/src/lib/crypto-and-storage.ts';
import { verifyBearerToken, toApiErrorResponse } from '@/src/lib/firebase-admin.ts';
import { ensureDirectorProfileAndSeed } from '@/src/lib/studio-repository.ts';
import { saveDiscoverPreferencesForUser } from '@/src/lib/discover-repository.ts';
import { enforceRateLimit } from '@/src/lib/rate-limit.ts';

export async function PUT(req: NextRequest) {
  try {
    const decoded = await verifyBearerToken(req.headers.get('authorization'));
    enforceRateLimit({
      bucket: 'discover_preferences_update',
      userUid: decoded.uid,
      maxRequests: 30,
      windowMs: 60_000,
      label: 'Discover preferences update',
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
    const result = await saveDiscoverPreferencesForUser(decoded.uid, body);

    return NextResponse.json({
      ok: true,
      preferencesChanged: result.preferencesChanged,
      invalidatedProposalCount: result.invalidatedProposalCount,
      preservedSavedCount: result.preservedSavedCount,
      ...result.workspace,
    });
  } catch (error) {
    if (
      error instanceof Error &&
      (error.message.includes('required') || error.message.includes('Select at least one'))
    ) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    return toApiErrorResponse(error, 'Failed to save Discover Ideas preferences.');
  }
}
