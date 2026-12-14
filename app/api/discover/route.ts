import { NextRequest, NextResponse } from 'next/server';
import { verifyBearerToken, toApiErrorResponse } from '@/src/lib/firebase-admin.ts';
import { ensureDirectorProfileAndSeed } from '@/src/lib/studio-repository.ts';
import { getDiscoverWorkspaceForUser } from '@/src/lib/discover-repository.ts';
import { getCachedTrendEvidenceForUser } from '@/src/lib/discover-evidence-repository.ts';

export async function GET(req: NextRequest) {
  try {
    const decoded = await verifyBearerToken(req.headers.get('authorization'));
    await ensureDirectorProfileAndSeed(
      decoded.uid,
      decoded.email || `${decoded.uid}@storyframe.studio`,
      decoded.name
    );

    const workspace = await getDiscoverWorkspaceForUser(decoded.uid);
    const trendEvidence = await getCachedTrendEvidenceForUser({
      userUid: decoded.uid,
      nicheQuery: workspace.preferences.primaryNiche,
      region: workspace.preferences.region,
      language: workspace.preferences.language,
    });

    return NextResponse.json({
      ok: true,
      ...workspace,
      trendEvidence,
    });
  } catch (error) {
    return toApiErrorResponse(error, 'Failed to load Discover Ideas workspace.');
  }
}
