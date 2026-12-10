import { NextRequest, NextResponse } from 'next/server';
import { verifyBearerToken, toApiErrorResponse } from '@/src/lib/firebase-admin.ts';
import {
  ensureDirectorProfileAndSeed,
  getStudioBootstrapData,
} from '@/src/lib/studio-repository.ts';
import { getProviderAuditReport } from '@/src/lib/env-config.ts';

export async function GET(req: NextRequest) {
  try {
    const decoded = await verifyBearerToken(req.headers.get('authorization'));
    const profile = await ensureDirectorProfileAndSeed(
      decoded.uid,
      decoded.email || `${decoded.uid}@users.storyframe.studio`,
      decoded.name
    );
    const workspace = await getStudioBootstrapData(decoded.uid);
    const providers = getProviderAuditReport();

    return NextResponse.json({
      profile,
      ...workspace,
      providers,
    });
  } catch (error: unknown) {
    return toApiErrorResponse(error, 'Failed to load authenticated studio workspace.');
  }
}
