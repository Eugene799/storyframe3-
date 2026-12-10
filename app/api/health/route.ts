import { NextResponse } from 'next/server';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { sql } from 'drizzle-orm';
import { db, getPoolHealthMetrics } from '@/src/db/index.ts';

export const dynamic = 'force-dynamic';

const execFileAsync = promisify(execFile);

async function checkDatabaseHealth() {
  const startedAt = Date.now();
  try {
    await db.execute(sql`SELECT 1 AS ok`);
    return {
      ok: true,
      latencyMs: Date.now() - startedAt,
      pool: getPoolHealthMetrics(),
    };
  } catch {
    return {
      ok: false,
      latencyMs: Date.now() - startedAt,
      pool: getPoolHealthMetrics(),
    };
  }
}

async function checkFfmpegHealth() {
  const candidates = ['/usr/bin/ffmpeg', 'ffmpeg'];
  for (const bin of candidates) {
    try {
      const { stdout } = await execFileAsync(bin, ['-version'], { timeout: 3000 });
      const firstLine = stdout.split('\n')[0]?.trim() || 'ffmpeg available';
      return {
        ok: true,
        version: firstLine.slice(0, 80),
      };
    } catch {
      // Try next candidate
    }
  }
  return {
    ok: false,
    version: null,
  };
}

/**
 * GET /api/health
 * Production readiness & liveness probe for load balancers and uptime monitors.
 * Verifies live Cloud SQL PostgreSQL connectivity and FFmpeg binary availability
 * without exposing secrets, credentials, or internal hostnames.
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
