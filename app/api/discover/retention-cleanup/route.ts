import { NextRequest, NextResponse } from 'next/server';
import { purgeExpiredPublicYouTubeEvidenceDetailed } from '@/src/lib/discover-evidence-repository.ts';
import { verifyDiscoverCronAuthorization } from '@/src/lib/discover-retention.ts';
import { enforceRateLimit, RateLimitError } from '@/src/lib/rate-limit.ts';

export const dynamic = 'force-dynamic';

/**
 * POST /api/discover/retention-cleanup
 * Scheduled cleanup endpoint for purging expired public YouTube trend-cache rows.
 * The 13-day TTL is enforced by read paths; physical deletion is best-effort and can be delayed
 * while the worker or scheduled cleanup is unavailable. YouTube's separate 30-day cap still applies.
 *
 * Protected by server-only DISCOVER_CRON_SECRET via Authorization: Bearer <secret>
 * or x-cron-secret header (fails closed if unconfigured). Never accesses private user rows.
 */
export async function POST(req: NextRequest) {
  try {
    enforceRateLimit({
      bucket: 'discover_retention_cron',
      userUid: 'system:retention_cleanup',
      maxRequests: 10,
      windowMs: 60_000,
      label: 'Discover retention cleanup',
    });

    const auth = verifyDiscoverCronAuthorization({
      configuredSecret: process.env.DISCOVER_CRON_SECRET,
      authorization: req.headers.get('authorization'),
      cronSecretHeader: req.headers.get('x-cron-secret'),
    });

    if (!auth.ok) {
      const message =
        auth.reason === 'unconfigured'
          ? 'Scheduled retention cleanup is not configured on this server (set DISCOVER_CRON_SECRET).'
          : 'Unauthorized retention cleanup request.';
      return NextResponse.json(
        { ok: false, error: message },
        {
          status: auth.status,
          headers: { 'Cache-Control': 'no-store, max-age=0' },
        }
      );
    }

    const result = await purgeExpiredPublicYouTubeEvidenceDetailed('system:retention_cleanup');

    return NextResponse.json(
      {
        ok: true,
        scope: 'public_youtube_trend_cache_only',
        ...result,
      },
      {
        status: 200,
        headers: { 'Cache-Control': 'no-store, max-age=0' },
      }
    );
  } catch (error) {
    if (error instanceof RateLimitError) {
      return NextResponse.json(
        { ok: false, error: error.message },
        {
          status: error.statusCode,
          headers: {
            'Cache-Control': 'no-store, max-age=0',
            'Retry-After': String(error.retryAfterSec),
          },
        }
      );
    }

    return NextResponse.json(
      { ok: false, error: 'Failed to run public trend-cache retention cleanup.' },
      {
        status: 500,
        headers: { 'Cache-Control': 'no-store, max-age=0' },
      }
    );
  }
}
