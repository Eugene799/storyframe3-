import { NextRequest, NextResponse } from 'next/server';
import { readJsonRequestBodyWithLimit } from '@/src/lib/crypto-and-storage.ts';
import { verifyBearerToken, toApiErrorResponse } from '@/src/lib/firebase-admin.ts';
import { ensureDirectorProfileAndSeed } from '@/src/lib/studio-repository.ts';
import {
  generateDiscoverIdeasForUser,
  StaleDiscoverRequestError,
} from '@/src/lib/discover-repository.ts';
import { enforceRateLimit, withUserConcurrencyLock } from '@/src/lib/rate-limit.ts';
import { sanitizeDiscoverText, type DiscoverFormatType } from '@/src/lib/discover-ideas.ts';
import { normalizeCategoryId } from '@/src/lib/youtube-evidence.ts';

const URL_LIKE_PATTERN = /https?:\/\/|www\./i;

/**
 * POST /api/discover/generate
 *
 * Phase D3/D5/D6: Generates personalized short-form or long-form ideas using ONE Ollama Cloud model
 * from the model registry, grounded in currently available public YouTube trend evidence
 * (or honestly labeled as Niche inspiration / Evergreen if no live trend evidence exists).
 *
 * Strictly distinct from POST /api/discover/evidence ("Update trend data"):
 * - Never calls external YouTube APIs on "New ideas"
 * - Never triggers image, voice, or video generation or incurs media charges
 * - Enforces burst rate limits, 24h per-user daily budget, single-concurrency lock, and stale-request checks
 * - Preserves all saved ideas and avoids recently shown/saved/dismissed duplicates
 */
export async function POST(req: NextRequest) {
  try {
    const decoded = await verifyBearerToken(req.headers.get('authorization'));
    enforceRateLimit({
      bucket: 'discover_ollama_generate',
      userUid: decoded.uid,
      maxRequests: 10,
      windowMs: 60_000,
      label: 'Discover Ideas generation',
    });
    enforceRateLimit({
      bucket: 'discover_ollama_generate_daily',
      userUid: decoded.uid,
      maxRequests: 60,
      windowMs: 24 * 60 * 60 * 1000,
      label: 'daily Discover Ideas generation',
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
      formatType?: string;
      requestedDurationSec?: number;
      count?: number;
      focusTopic?: string;
      categoryId?: string;
      expectedPreferenceFingerprint?: string;
    };

    const formatType: DiscoverFormatType =
      body.formatType === 'long_form' ? 'long_form' : 'short_form';

    const requestedDurationSec =
      typeof body.requestedDurationSec === 'number' && Number.isFinite(body.requestedDurationSec)
        ? body.requestedDurationSec
        : undefined;

    const count =
      typeof body.count === 'number' && Number.isFinite(body.count)
        ? Math.min(6, Math.max(1, Math.round(body.count)))
        : undefined;

    let focusTopic: string | undefined;
    if (typeof body.focusTopic === 'string' && body.focusTopic.trim()) {
      const cleaned = sanitizeDiscoverText(body.focusTopic, 80);
      if (URL_LIKE_PATTERN.test(cleaned)) {
        return NextResponse.json(
          { error: 'Focus topic must be plain keywords, not a URL.' },
          { status: 400 }
        );
      }
      focusTopic = cleaned || undefined;
    }

    const categoryId =
      typeof body.categoryId === 'string' && body.categoryId.trim()
        ? normalizeCategoryId(body.categoryId)
        : undefined;

    const expectedPreferenceFingerprint =
      typeof body.expectedPreferenceFingerprint === 'string' &&
      /^[a-f0-9]{16,64}$/i.test(body.expectedPreferenceFingerprint.trim())
        ? body.expectedPreferenceFingerprint.trim()
        : undefined;

    const result = await withUserConcurrencyLock({
      userUid: decoded.uid,
      bucket: 'discover_ollama_generate_lock',
      maxConcurrent: 1,
      label: 'Discover Ideas generation',
      task: () =>
        generateDiscoverIdeasForUser(decoded.uid, {
          formatType,
          requestedDurationSec,
          count,
          focusTopic,
          categoryId,
          expectedPreferenceFingerprint,
        }),
    });

    const isSuccess = result.generation.status === 'ok';
    return NextResponse.json(
      {
        ok: isSuccess,
        ...result.workspace,
        trendEvidence: result.trendEvidence,
        generation: result.generation,
      },
      { status: 200 }
    );
  } catch (error) {
    if (error instanceof StaleDiscoverRequestError) {
      return NextResponse.json(
        {
          ok: false,
          staleRequest: true,
          error: error.message,
          currentPreferenceFingerprint: error.currentPreferenceFingerprint,
        },
        { status: 409 }
      );
    }
    return toApiErrorResponse(error, 'Failed to generate Discover Ideas.');
  }
}
