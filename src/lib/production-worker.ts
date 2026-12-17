import { drainNextProductionStage, type DrainStageResult } from './production-pipeline.ts';
import { dispatchAllDueScheduledPublishingJobs } from './auto-publisher.ts';
import { recordObservabilityEvent } from './observability.ts';

export interface ProductionWorkerLogEvent {
  message: string;
}

export interface ProductionWorkerOptions {
  pollIntervalMs?: number;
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

  while (!options.signal?.aborted) {
    try {
      const result = await runProductionWorkerOnce();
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
      const publishing = await dispatchAllDueScheduledPublishingJobs();
      if (
        publishing.dispatchedCount > 0 ||
        publishing.failedCount > 0 ||
        publishing.retriedCount > 0
      ) {
        log({
          message: `Scheduled publishing: ${publishing.dispatchedCount} published, ${publishing.retriedCount} retried, ${publishing.failedCount} failed across ${publishing.usersChecked} user(s).`,
        });
        await recordObservabilityEvent({
          level: publishing.failedCount > 0 ? 'warn' : 'info',
          category: 'worker.publishing',
          message: `Scheduled publishing: ${publishing.dispatchedCount} published, ${publishing.retriedCount} retried, ${publishing.failedCount} failed across ${publishing.usersChecked} user(s).`,
          success: publishing.failedCount === 0,
          metadata: { ...publishing },
        }).catch(() => undefined);
      }

      if (result.processed) continue;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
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
