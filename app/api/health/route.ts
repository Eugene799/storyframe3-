import { NextResponse } from 'next/server';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import { sql } from 'drizzle-orm';
import { db, getPoolHealthMetrics } from '@/src/db/index.ts';

export const dynamic = 'force-dynamic';

const execFileAsync = promisify(execFile);

// Render restarts an instance when /api/health takes 5s or more.
// Keep this probe cheap and bounded so ffmpeg or DB load never kills the service mid-render.
const PROBE_BUDGET_MS = 1500;
const LAST_GOOD_DB_MAX_AGE_MS = 60_000;

type DbHealth = {
  ok: boolean;
  latencyMs: number;
  pool: ReturnType<typeof getPoolHealthMetrics>;
  cached?: boolean;
};

type FfmpegHealth = {
  ok: boolean;
  version: string | null;
};

let cachedFfmpeg: FfmpegHealth | null = null;
let lastGoodDatabase: { at: number; result: DbHealth } | null = null;

async function withBudget<T>(promise: Promise<T>, fallback: T, ms = PROBE_BUDGET_MS): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((resolve) => {
        timer = setTimeout(() => resolve(fallback), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function runDatabaseCheck(): Promise<DbHealth> {
  const startedAt = Date.now();
  try {
    await db.execute(sql`SELECT 1 AS ok`);
    const result: DbHealth = {
      ok: true,
      latencyMs: Date.now() - startedAt,
      pool: getPoolHealthMetrics(),
    };
    lastGoodDatabase = { at: Date.now(), result };
    return result;
  } catch {
    return {
      ok: false,
      latencyMs: Date.now() - startedAt,
      pool: getPoolHealthMetrics(),
    };
  }
}

async function checkDatabaseHealth(): Promise<DbHealth> {
  const fallback: DbHealth =
    lastGoodDatabase && Date.now() - lastGoodDatabase.at <= LAST_GOOD_DB_MAX_AGE_MS
      ? { ...lastGoodDatabase.result, cached: true }
      : { ok: false, latencyMs: -1, pool: getPoolHealthMetrics(), cached: true };
  return withBudget(runDatabaseCheck(), fallback);
}

async function detectFfmpeg(): Promise<FfmpegHealth> {
  try {
    await fs.access('/usr/bin/ffmpeg');
    return { ok: true, version: cachedFfmpeg?.version ?? null };
  } catch {
    // Fall through to a PATH probe.
  }
  try {
    const { stdout } = await execFileAsync('ffmpeg', ['-version'], { timeout: 2000 });
    const firstLine = stdout.split('\n')[0]?.trim() || 'ffmpeg available';
    return { ok: true, version: firstLine.slice(0, 80) };
  } catch {
    return { ok: false, version: null };
  }
}

async function checkFfmpegHealth(): Promise<FfmpegHealth> {
  if (cachedFfmpeg?.ok) return cachedFfmpeg;
  const result = await withBudget(detectFfmpeg(), { ok: false, version: null });
  if (result.ok) cachedFfmpeg = result;
  return result;
}

/**
 * GET /api/health
 * Production readiness & liveness probe for load balancers and uptime monitors.
 * Verifies live Cloud SQL PostgreSQL connectivity and FFmpeg binary availability
 * without exposing secrets, credentials, or internal hostnames.
 * Each check is time-bounded so a busy render cannot push the probe past Render's 5s limit.
 */
export async function GET() {
  const [database, ffmpeg] = await Promise.all([
    checkDatabaseHealth(),
    checkFfmpegHealth(),
  ]);

  const healthy = database.ok && ffmpeg.ok;

  return NextResponse.json(
    {
      status: healthy ? 'healthy' : 'degraded',
      timestamp: new Date().toISOString(),
      uptimeSec: Math.round(process.uptime()),
      checks: {
        database,
        ffmpeg,
      },
    },
    {
      status: healthy ? 200 : 503,
      headers: {
        'Cache-Control': 'no-store, max-age=0',
      },
    }
  );
}
