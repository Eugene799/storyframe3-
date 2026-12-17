import { randomUUID } from 'node:crypto';
import { and, desc, eq, gte, inArray, sql } from 'drizzle-orm';
import type { NextRequest, NextResponse } from 'next/server';
import { db } from '../db/index.ts';
import {
  generationJobs,
  observabilityEvents,
  profiles,
  projects,
  providerUsage,
  publishingJobs,
  renderJobs,
} from '../db/schema.ts';

export type ObservabilityLevel = 'info' | 'warn' | 'error';

export interface ObservabilityEventInput {
  level?: ObservabilityLevel;
  category: string;
  message: string;
  requestId?: string | null;
  jobId?: string | number | null;
  projectId?: number | null;
  userUid?: string | null;
  latencyMs?: number | null;
  success?: boolean;
  errorCode?: string | null;
  metadata?: Record<string, unknown> | null;
}

export function getRequestId(req?: Request | NextRequest): string {
  const headerValue = req?.headers.get('x-request-id')?.trim();
  if (headerValue && headerValue.length <= 128) return headerValue;
  return `req_${randomUUID()}`;
}

export function logStructured(event: ObservabilityEventInput): void {
  const payload = {
    ts: new Date().toISOString(),
    level: event.level || 'info',
    category: event.category,
    message: event.message,
    requestId: event.requestId || undefined,
    jobId: event.jobId !== undefined && event.jobId !== null ? String(event.jobId) : undefined,
    projectId: event.projectId ?? undefined,
    userUid: event.userUid || undefined,
    latencyMs: event.latencyMs ?? undefined,
    success: event.success ?? true,
    errorCode: event.errorCode || undefined,
    ...(event.metadata ? { metadata: event.metadata } : {}),
  };
  const line = JSON.stringify(payload);
  if (event.level === 'error') {
    console.error(line);
  } else if (event.level === 'warn') {
    console.warn(line);
  } else {
    console.log(line);
  }
}

/**
 * Writes a structured log line and persists the event for dashboards and alerts.
 * Persistence failures never break the calling operation.
 */
export async function recordObservabilityEvent(
  event: ObservabilityEventInput
): Promise<void> {
  logStructured(event);
  try {
    await db.insert(observabilityEvents).values({
      level: event.level || 'info',
      category: event.category.slice(0, 120),
      message: event.message.slice(0, 2000),
      requestId: event.requestId || null,
      jobId:
        event.jobId !== undefined && event.jobId !== null ? String(event.jobId).slice(0, 120) : null,
      projectId: event.projectId ?? null,
      userUid: event.userUid ?? null,
      latencyMs:
        typeof event.latencyMs === 'number' && Number.isFinite(event.latencyMs)
          ? Math.max(0, Math.round(event.latencyMs))
          : null,
      success: event.success !== false,
      errorCode: event.errorCode || null,
      metadataJson: event.metadata ?? null,
    });
  } catch (error) {
    console.error(
      JSON.stringify({
        ts: new Date().toISOString(),
        level: 'error',
        category: 'observability',
        message: 'Failed to persist observability event.',
        error: error instanceof Error ? error.message : String(error),
      })
    );
  }
}

export interface RouteObservabilityContext {
  requestId: string;
  startedAt: number;
  setScope: (scope: { userUid?: string | null; projectId?: number | null }) => void;
}

/**
 * Wraps an API route with request ID propagation, structured logs, and latency metrics.
 * Handlers call `setScope` after authentication so request logs appear in user/project views.
 */
export async function withRouteObservability<T extends NextResponse>(
  req: NextRequest,
  category: string,
  handler: (context: RouteObservabilityContext) => Promise<T>
): Promise<T> {
  const requestId = getRequestId(req);
  const startedAt = Date.now();
  const scope: { userUid: string | null; projectId: number | null } = {
    userUid: null,
    projectId: null,
  };
  const setScope: RouteObservabilityContext['setScope'] = (next) => {
    if (next.userUid !== undefined) scope.userUid = next.userUid;
    if (next.projectId !== undefined) scope.projectId = next.projectId;
  };
  let response: T | undefined;
  try {
    response = await handler({ requestId, startedAt, setScope });
    return response;
  } finally {
    const status = response?.status ?? 500;
    const success = status < 400;
    await recordObservabilityEvent({
      level: success ? 'info' : status >= 500 ? 'error' : 'warn',
      category,
      message: `${req.method} ${new URL(req.url).pathname} -> ${status}`,
      requestId,
      projectId: scope.projectId,
      userUid: scope.userUid,
      latencyMs: Date.now() - startedAt,
      success,
      errorCode: success ? null : `HTTP_${status}`,
    });
    if (response) {
      response.headers.set('x-request-id', requestId);
    }
  }
}

export interface ObservabilityAlert {
  severity: 'warning' | 'critical';
  code: string;
  message: string;
  count: number;
}

export interface ObservabilityOverview {
  generatedAt: string;
  scope: { userUid: string | null; projectId: number | null };
  metrics: {
    jobs: {
      total: number;
      completed: number;
      failed: number;
      running: number;
      queued: number;
      cancelled: number;
      failureRatePct: number;
      averageLatencyMs: number;
      stalledRunning: number;
    };
    providerRequests: {
      total: number;
      failed: number;
      failureRatePct: number;
      averageLatencyMs: number;
    };
    renders: { total: number; failed: number; completed: number };
    publishing: { total: number; failed: number; published: number };
    recentErrorEvents: number;
    averageRequestLatencyMs: number | null;
  };
  alerts: ObservabilityAlert[];
  logs: Array<typeof observabilityEvents.$inferSelect>;
}

/**
 * Aggregates job latency/failure metrics, recent structured logs, and alerts
 * for repeated errors, failed jobs, stalled workers, or publishing failures.
 */
export async function getObservabilityOverview(params: {
  userUid?: string | null;
  projectId?: number | null;
  limit?: number;
} = {}): Promise<ObservabilityOverview> {
  const limit = Math.min(200, Math.max(1, params.limit || 50));
  const projectId = params.projectId ?? null;
  const userUid = params.userUid ?? null;
  const eventFilter = projectId
    ? eq(observabilityEvents.projectId, projectId)
    : userUid
    ? eq(observabilityEvents.userUid, userUid)
    : undefined;

  const jobFilter = projectId
    ? eq(generationJobs.projectId, projectId)
    : userUid
    ? eq(generationJobs.userUid, userUid)
    : undefined;
  const usageFilter = userUid ? eq(providerUsage.userUid, userUid) : undefined;
  const renderFilter = projectId
    ? eq(renderJobs.projectId, projectId)
    : userUid
    ? eq(renderJobs.userUid, userUid)
    : undefined;
  const publishFilter = projectId
    ? eq(publishingJobs.projectId, projectId)
    : userUid
    ? eq(publishingJobs.userUid, userUid)
    : undefined;

  const [jobs, providerRows, renders, publications, logs, recentErrors] = await Promise.all([
    jobFilter
      ? db.select().from(generationJobs).where(jobFilter).orderBy(desc(generationJobs.id)).limit(500)
      : db.select().from(generationJobs).orderBy(desc(generationJobs.id)).limit(500),
    usageFilter
      ? db.select().from(providerUsage).where(usageFilter).orderBy(desc(providerUsage.id)).limit(500)
      : db.select().from(providerUsage).orderBy(desc(providerUsage.id)).limit(500),
    renderFilter
      ? db.select().from(renderJobs).where(renderFilter).limit(500)
      : db.select().from(renderJobs).limit(500),
    publishFilter
      ? db.select().from(publishingJobs).where(publishFilter).limit(500)
      : db.select().from(publishingJobs).limit(500),
    eventFilter
      ? db.select().from(observabilityEvents).where(eventFilter).orderBy(desc(observabilityEvents.createdAt)).limit(limit)
      : db.select().from(observabilityEvents).orderBy(desc(observabilityEvents.createdAt)).limit(limit),
    db
      .select({
        category: observabilityEvents.category,
        count: sql<string>`count(*)`,
      })
      .from(observabilityEvents)
      .where(
        eventFilter
          ? and(
              eventFilter,
              eq(observabilityEvents.level, 'error'),
              gte(observabilityEvents.createdAt, new Date(Date.now() - 15 * 60_000))
            )
          : and(
              eq(observabilityEvents.level, 'error'),
              gte(observabilityEvents.createdAt, new Date(Date.now() - 15 * 60_000))
            )
      )
      .groupBy(observabilityEvents.category),
  ]);

  const now = Date.now();
  const staleThresholdMs = 5 * 60_000;
  const completedJobs = jobs.filter((job) => job.status === 'completed');
  const failedJobs = jobs.filter((job) => job.status === 'failed');
  const runningJobs = jobs.filter((job) => job.status === 'running');
  const queuedJobs = jobs.filter((job) => job.status === 'queued');
  const cancelledJobs = jobs.filter((job) => job.status === 'cancelled');
  const stalledRunning = runningJobs.filter(
    (job) => now - new Date(job.updatedAt).getTime() > staleThresholdMs
  ).length;
  const avgJobLatency =
    jobs.length > 0
      ? Math.round(jobs.reduce((sum, job) => sum + Number(job.durationMs || 0), 0) / jobs.length)
      : 0;
  const failedProviderRows = providerRows.filter((row) => !row.success);
  const avgProviderLatency =
    providerRows.length > 0
      ? Math.round(
          providerRows.reduce((sum, row) => sum + Number(row.latencyMs || 0), 0) /
            providerRows.length
        )
      : 0;
  const failedPublications = publications.filter((job) => job.status === 'failed');

  const requestLogs = logs.filter((log) => log.latencyMs !== null);
  const avgRequestLatency =
    requestLogs.length > 0
      ? Math.round(
          requestLogs.reduce((sum, log) => sum + Number(log.latencyMs || 0), 0) /
            requestLogs.length
        )
      : null;

  const alerts: ObservabilityAlert[] = [];
  for (const row of recentErrors) {
    const count = Number(row.count || 0);
    if (count >= 3) {
      alerts.push({
        severity: count >= 10 ? 'critical' : 'warning',
        code: 'repeated_errors',
        message: `Repeated errors in "${row.category}" (${count} in the last 15 minutes).`,
        count,
      });
    }
  }
  if (failedJobs.length >= 3 || (jobs.length >= 2 && failedJobs.length / jobs.length >= 0.5)) {
    alerts.push({
      severity: failedJobs.length >= 5 ? 'critical' : 'warning',
      code: 'job_failures',
      message: `${failedJobs.length} pipeline job(s) failed.`,
      count: failedJobs.length,
    });
  }
  if (stalledRunning > 0) {
    alerts.push({
      severity: 'warning',
      code: 'stalled_jobs',
      message: `${stalledRunning} running pipeline job(s) have not reported progress recently.`,
      count: stalledRunning,
    });
  }
  if (failedPublications.length >= 3) {
    alerts.push({
      severity: 'warning',
      code: 'publishing_failures',
      message: `${failedPublications.length} publishing job(s) are in failed state.`,
      count: failedPublications.length,
    });
  }
  if (avgJobLatency > 120_000) {
    alerts.push({
      severity: 'warning',
      code: 'slow_jobs',
      message: `Average pipeline stage latency is ${Math.round(avgJobLatency / 1000)}s.`,
      count: jobs.length,
    });
  }

  return {
    generatedAt: new Date().toISOString(),
    scope: { userUid, projectId },
    metrics: {
      jobs: {
        total: jobs.length,
        completed: completedJobs.length,
        failed: failedJobs.length,
        running: runningJobs.length,
        queued: queuedJobs.length,
        cancelled: cancelledJobs.length,
        failureRatePct: jobs.length > 0 ? Math.round((failedJobs.length / jobs.length) * 100) : 0,
        averageLatencyMs: avgJobLatency,
        stalledRunning,
      },
      providerRequests: {
        total: providerRows.length,
        failed: failedProviderRows.length,
        failureRatePct:
          providerRows.length > 0
            ? Math.round((failedProviderRows.length / providerRows.length) * 100)
            : 0,
        averageLatencyMs: avgProviderLatency,
      },
      renders: {
        total: renders.length,
        failed: renders.filter((job) => job.status === 'failed').length,
        completed: renders.filter((job) => job.status === 'completed').length,
      },
      publishing: {
        total: publications.length,
        failed: failedPublications.length,
        published: publications.filter((job) => job.status === 'published').length,
      },
      recentErrorEvents: recentErrors.reduce((sum, row) => sum + Number(row.count || 0), 0),
      averageRequestLatencyMs: avgRequestLatency,
    },
    alerts,
    logs,
  };
}

export async function getUserScopeForObservability(params: {
  userUid: string;
  projectId?: number | null;
}): Promise<{ allowed: boolean; role?: string | null }> {
  if (params.projectId) {
    const [row] = await db
      .select({ id: projects.id })
      .from(projects)
      .where(and(eq(projects.id, params.projectId), eq(projects.userUid, params.userUid)))
      .limit(1);
    if (!row) return { allowed: false };
  }
  const [profile] = await db
    .select({ role: profiles.role })
    .from(profiles)
    .where(eq(profiles.uid, params.userUid))
    .limit(1);
  return { allowed: true, role: profile?.role ?? null };
}
