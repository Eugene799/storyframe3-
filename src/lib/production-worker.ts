import { drainNextProductionStage, type DrainStageResult } from './production-pipeline.ts';
import { dispatchAllDueScheduledPublishingJobs } from './auto-publisher.ts';
import { purgeExpiredPublicYouTubeEvidenceDetailed } from './discover-evidence-repository.ts';
import { recordObservabilityEvent } from './observability.ts';

export interface ProductionWorkerLogEvent {
  message: string;
}

export interface ProductionWorkerOptions {
  pollIntervalMs?: number;
  retentionCleanupIntervalMs?: number;
  signal?: AbortSignal;
  maxStages?: number;
  onLog?: (event: ProductionWorkerLogEvent) => void;
}

export interface ProductionWorkerSummary {
  processedStages: number;
}

export async function runProductionWorkerOnce(): Promise<DrainStageResult> {
  return drainNextProductionStage();
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve();
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function isTransientDbConnectionError(error: unknown): boolean {
  const err = error as {
    message?: string;
    code?: string;
    cause?: { message?: string; code?: string };
  } | null;
  const msg = `${err?.message || ''} ${err?.cause?.message || ''}`.toLowerCase();
  const code = `${err?.code || ''} ${err?.cause?.code || ''}`.toUpperCase();
  return (
    msg.includes('connection terminated') ||
    msg.includes('query read timeout') ||
    msg.includes('timeout expired') ||
    msg.includes('econnreset') ||
    msg.includes('etimedout') ||
    code === 'ECONNRESET' ||
    code === 'ETIMEDOUT' ||
    code === '57P01' ||
    code === '57014'
  );
}

async function withTransientWorkerRetry<T>(
  fn: () => Promise<T>,
  signal?: AbortSignal
): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    if (!isTransientDbConnectionError(error) || signal?.aborted) {
      throw error;
    }
    await sleep(300, signal);
    if (signal?.aborted) throw error;
    return fn();
  }
}

export async function runProductionWorker(
  options: ProductionWorkerOptions = {}
): Promise<ProductionWorkerSummary> {
  const requestedPollMs = options.pollIntervalMs ?? 1500;
  const pollIntervalMs =
    Number.isFinite(requestedPollMs) && requestedPollMs > 0
      ? Math.max(50, requestedPollMs)
      : 1500;
  const log = options.onLog || ((event) => console.log(`[production-worker] ${event.message}`));
  let processedStages = 0;
  let consecutiveTransientFailures = 0;
  const retentionCleanupIntervalMs = Number.isFinite(options.retentionCleanupIntervalMs) &&
    (options.retentionCleanupIntervalMs ?? 0) > 0
      ? options.retentionCleanupIntervalMs!
      : 24 * 60 * 60 * 1000;
  let nextRetentionCleanupAt = 0;

  while (!options.signal?.aborted) {
    if (Date.now() >= nextRetentionCleanupAt) {
      try {
        const retention = await withTransientWorkerRetry(
          () => purgeExpiredPublicYouTubeEvidenceDetailed('system:retention_cleanup'),
          options.signal
        );
        const message = `Public YouTube retention cleanup: ${retention.purgedReferences} references, ${retention.purgedCacheRuns} cache runs, and ${retention.purgedObservations} observations purged.`;
        log({ message });
        await recordObservabilityEvent({
          level: 'info',
          category: 'worker.retention',
          message,
          success: true,
          metadata: {
            purgedReferences: retention.purgedReferences,
            purgedCacheRuns: retention.purgedCacheRuns,
            purgedObservations: retention.purgedObservations,
            retentionWindowDays: retention.retentionWindowDays,
            executedAt: retention.executedAt,
          },
        }).catch(() => undefined);
        nextRetentionCleanupAt = Date.now() + retentionCleanupIntervalMs;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        log({ message: `Public YouTube retention cleanup failed: ${message}` });
        nextRetentionCleanupAt = Date.now() + 15 * 60 * 1000;
      }
    }
    try {
      const result = await withTransientWorkerRetry(
        () => runProductionWorkerOnce(),
        options.signal
      );
      consecutiveTransientFailures = 0;
      if (result.recoveredLeaseCount > 0) {
        log({
          message: `Recovered ${result.recoveredLeaseCount} expired stage lease(s).`,
        });
      }
      if (result.processed) {
        processedStages += 1;
        log({
          message: `Stage ${result.stage} for project ${result.projectId} -> ${result.status}${
            result.error ? ` (${result.error})` : ''
          }`,
        });
        await recordObservabilityEvent({
          level: result.status === 'failed' ? 'error' : 'info',
          category: 'worker.pipeline',
          message: `Stage ${result.stage} for project ${result.projectId} -> ${result.status}`,
          jobId: result.projectId ? `${result.projectId}:${result.stage}` : null,
          projectId: result.projectId ?? null,
          success: result.status === 'completed',
          errorCode: result.status === 'failed' ? 'STAGE_FAILED' : null,
          metadata: { stage: result.stage || null },
        }).catch(() => undefined);
        if (options.maxStages && processedStages >= options.maxStages) {
          break;
        }
      }

      // Dispatch due scheduled posts even while the production pipeline is busy.
      const publishing = await withTransientWorkerRetry(
        () => dispatchAllDueScheduledPublishingJobs(),
        options.signal
      );
      if (
        publishing.dispatchedCount > 0 ||
        publishing.failedCount > 0 ||
        publishing.retriedCount > 0
      ) {
        const actionableHoldCount =
          (publishing.blockedCount ?? 0) + (publishing.qualityGateFailedCount ?? 0);
        const unexpectedFailedCount = Math.max(0, publishing.failedCount - actionableHoldCount);
        const statusParts = [
          `${publishing.dispatchedCount} published`,
          `${publishing.retriedCount} retried`,
        ];
        if (actionableHoldCount > 0) {
          statusParts.push(`${actionableHoldCount} awaiting user action`);
        }
        if (unexpectedFailedCount > 0) {
          statusParts.push(`${unexpectedFailedCount} failed`);
        }
        const summaryMessage = `Scheduled publishing: ${statusParts.join(', ')} across ${publishing.usersChecked} user(s).`;
        log({ message: summaryMessage });
        await recordObservabilityEvent({
          level: unexpectedFailedCount > 0 ? 'warn' : 'info',
          category: 'worker.publishing',
          message: summaryMessage,
          success: unexpectedFailedCount === 0,
          metadata: {
            ...publishing,
            actionableHoldCount,
            unexpectedFailedCount,
          },
        }).catch(() => undefined);
      }

      if (result.processed) continue;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (isTransientDbConnectionError(error)) {
        consecutiveTransientFailures += 1;
        const backoffMs = Math.min(15_000, pollIntervalMs * Math.min(4, consecutiveTransientFailures));
        console.warn(
          `[production-worker] Transient SQL connection reset; retrying in ${backoffMs}ms (${message}).`
        );
        await sleep(backoffMs, options.signal);
        continue;
      }
      log({ message: `Worker iteration failed: ${message}` });
      await recordObservabilityEvent({
        level: 'error',
        category: 'worker.iteration',
        message: `Worker iteration failed: ${message}`,
        success: false,
        errorCode: 'WORKER_ITERATION_FAILED',
      }).catch(() => undefined);
    }
    await sleep(pollIntervalMs, options.signal);
  }

  return { processedStages };
}
