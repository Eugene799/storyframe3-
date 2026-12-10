import { dispatchDueScheduledPublishingJobs } from './auto-publisher.ts';

const POLL_MS = 30_000;
const BATCH_SIZE = 10;

declare global {
  var _storyframePublishingWorkerTimer: ReturnType<typeof setInterval> | undefined;
  var _storyframePublishingWorkerActive: boolean | undefined;
  var _storyframePublishingWorkerLastErrorAt: number | undefined;
}

function logWorkerError(error: unknown): void {
  const now = Date.now();
  if (
    !globalThis._storyframePublishingWorkerLastErrorAt ||
    now - globalThis._storyframePublishingWorkerLastErrorAt > 60_000
  ) {
    globalThis._storyframePublishingWorkerLastErrorAt = now;
    console.error('[publishing-worker]', error);
  }
}

async function pumpPublishingQueue(): Promise<void> {
  if (globalThis._storyframePublishingWorkerActive) return;
  globalThis._storyframePublishingWorkerActive = true;

  try {
    const summary = await dispatchDueScheduledPublishingJobs({ maxJobs: BATCH_SIZE });
    if (summary.checkedCount > 0) {
      console.log(
        `[publishing-worker] checked ${summary.checkedCount} due job(s), dispatched ${summary.dispatchedCount}, failed ${summary.failedCount}`
      );
    }
  } catch (error) {
    logWorkerError(error);
  } finally {
    globalThis._storyframePublishingWorkerActive = false;
  }
}

/**
 * Starts the server-side publishing timer once per process. It dispatches due
 * scheduled jobs even when no user has the app open. The atomic claim in the
 * dispatcher makes overlapping ticks and multiple server instances safe.
 */
export function startPublishingWorker(): void {
  if (!globalThis._storyframePublishingWorkerTimer) {
    const timer = setInterval(() => {
      void pumpPublishingQueue();
    }, POLL_MS);
    timer.unref?.();
    globalThis._storyframePublishingWorkerTimer = timer;
    console.log('[publishing-worker] scheduled publishing timer started');
  }

  void pumpPublishingQueue();
}
