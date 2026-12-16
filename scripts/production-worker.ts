import { config } from 'dotenv';

config({ path: '.env.local' });
config();

async function main(): Promise<void> {
  if (!process.env.SQL_HOST) {
    console.error(
      '[production-worker] SQL_HOST is not set. Add PostgreSQL connection variables to .env.local or the deployment environment.'
    );
    process.exit(1);
  }

  const { runProductionWorker } = await import('../src/lib/production-worker.ts');
  const { createPool } = await import('../src/db/index.ts');

  const controller = new AbortController();
  const stop = () => controller.abort();
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);

  const configuredPollMs = Number(process.env.WORKER_POLL_INTERVAL_MS);
  const pollIntervalMs =
    Number.isFinite(configuredPollMs) && configuredPollMs > 0 ? configuredPollMs : 1500;
  console.log(`[production-worker] Started. Poll interval: ${pollIntervalMs} ms.`);

  try {
    const summary = await runProductionWorker({
      pollIntervalMs,
      signal: controller.signal,
    });
    console.log(
      `[production-worker] Stopped after processing ${summary.processedStages} stage(s).`
    );
  } finally {
    await createPool()
      .end()
      .catch(() => undefined);
  }
}

main().catch((error) => {
  console.error(
    '[production-worker] Fatal error:',
    error instanceof Error ? error.message : String(error)
  );
  process.exit(1);
});
