import { NextRequest, NextResponse } from 'next/server';
import { readJsonRequestBodyWithLimit } from '@/src/lib/crypto-and-storage.ts';
import { verifyBearerToken, toApiErrorResponse } from '@/src/lib/firebase-admin.ts';
import { ensureDirectorProfileAndSeed } from '@/src/lib/studio-repository.ts';
import { getDiscoverWorkspaceForUser } from '@/src/lib/discover-repository.ts';
import {
  getCachedTrendEvidenceForUser,
  refreshPublicTrendEvidenceForUser,
} from '@/src/lib/discover-evidence-repository.ts';
import { enforceRateLimit, withUserConcurrencyLock } from '@/src/lib/rate-limit.ts';
import {
  normalizeCategoryId,
  normalizeLanguageCode,
  normalizeRegionCode,
  validateAndSanitizeNicheQuery,
} from '@/src/lib/youtube-evidence.ts';

/**
 * GET /api/discover/evidence
 * Returns cached public YouTube Data API v3 trend evidence and honest provider status
 * without spending external API quota on passive reads.
 */
export async function GET(req: NextRequest) {
  try {
    const decoded = await verifyBearerToken(req.headers.get('authorization'));
    await ensureDirectorProfileAndSeed(
      decoded.uid,
      decoded.email || `${decoded.uid}@storyframe.studio`,
      decoded.name
    );

    const workspace = await getDiscoverWorkspaceForUser(decoded.uid);
    const sp = req.nextUrl.searchParams;

    const rawQuery = sp.get('q') || workspace.preferences.primaryNiche;
    const validatedQuery = validateAndSanitizeNicheQuery(rawQuery);
    if (!validatedQuery.valid) {
      return NextResponse.json({ error: validatedQuery.error }, { status: 400 });
    }

    const region = normalizeRegionCode(sp.get('region') || workspace.preferences.region);
    const language = normalizeLanguageCode(sp.get('language') || workspace.preferences.language);
    const categoryId = sp.get('categoryId')
      ? normalizeCategoryId(sp.get('categoryId'))
      : undefined;

    const evidence = await getCachedTrendEvidenceForUser({
      userUid: decoded.uid,
      nicheQuery: validatedQuery.query,
      region,
      language,
      categoryId,
    });

    return NextResponse.json({ ok: true, evidence });
  } catch (error) {
    return toApiErrorResponse(error, 'Failed to read cached trend evidence.');
  }
}

/**
 * POST /api/discover/evidence
 * Explicitly triggers "Update trend data" against YouTube Data API v3
 * (region/category `mostPopular` chart + controlled niche `search.list` + batched `videos.list`),
 * bounded by rate limiting, query sanitization, and shared public caching.
 */
export async function POST(req: NextRequest) {
  try {
    const decoded = await verifyBearerToken(req.headers.get('authorization'));
    enforceRateLimit({
      bucket: 'discover_trend_evidence_refresh',
      userUid: decoded.uid,
      maxRequests: 12,
      windowMs: 60_000,
      label: 'Trend evidence refresh',
    });
    enforceRateLimit({
      bucket: 'discover_trend_evidence_daily',
      userUid: decoded.uid,
      maxRequests: 40,
      windowMs: 24 * 60 * 60 * 1000,
      label: 'daily YouTube trend refresh',
    });

    await ensureDirectorProfileAndSeed(
      decoded.uid,
      decoded.email || `${decoded.uid}@storyframe.studio`,
      decoded.name
    );

    const workspace = await getDiscoverWorkspaceForUser(decoded.uid);
    const parsedBody = await readJsonRequestBodyWithLimit(req, 131072);
      if (!parsedBody.ok) {
        return NextResponse.json({ error: parsedBody.error }, { status: parsedBody.status });
      }
      const body = parsedBody.body as {
      query?: string;
      region?: string;
      language?: string;
      categoryId?: string;
      mode?: 'both' | 'chart' | 'niche_search';
      forceRefresh?: boolean;
    };

    const rawQuery =
      typeof body.query === 'string' && body.query.trim()
        ? body.query
        : workspace.preferences.primaryNiche;

    const validatedQuery = validateAndSanitizeNicheQuery(rawQuery);
    if (!validatedQuery.valid) {
      return NextResponse.json({ error: validatedQuery.error }, { status: 400 });
    }

    const region = normalizeRegionCode(body.region || workspace.preferences.region);
    const language = normalizeLanguageCode(body.language || workspace.preferences.language);
    const categoryId =
      typeof body.categoryId === 'string' && body.categoryId.trim()
        ? normalizeCategoryId(body.categoryId)
        : undefined;

    const mode =
      body.mode === 'chart' || body.mode === 'niche_search' || body.mode === 'both'
        ? body.mode
        : 'both';

    const evidence = await withUserConcurrencyLock({
      userUid: decoded.uid,
      bucket: 'discover_evidence_refresh_lock',
      maxConcurrent: 1,
      label: 'Trend evidence refresh',
      task: () =>
        refreshPublicTrendEvidenceForUser({
          userUid: decoded.uid,
          nicheQuery: validatedQuery.query,
          region,
          language,
          categoryId,
          mode,
          forceRefresh: Boolean(body.forceRefresh),
        }),
    });

    return NextResponse.json({ ok: true, evidence });
  } catch (error) {
    if (
      error instanceof Error &&
      (error.message.includes('not URLs') || error.message.includes('at least 2 characters'))
    ) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    return toApiErrorResponse(error, 'Failed to update trend evidence.');
  }
}
