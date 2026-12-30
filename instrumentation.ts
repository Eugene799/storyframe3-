let productionWorkerStarted = false;

export async function register() {
  if (
    process.env.NEXT_RUNTIME !== 'nodejs' ||
    process.env.NODE_ENV !== 'production' ||
    process.env.NEXT_PHASE === 'phase-production-build'
  ) {
    return;
  }

  if (!process.env.SQL_HOST || !process.env.SQL_DB_NAME) {
    return;
  }

  try {
    const [{ existsSync }, path, { pathToFileURL }] = await Promise.all([
      import(/* webpackIgnore: true */ 'node:fs'),
      import(/* webpackIgnore: true */ 'node:path'),
      import(/* webpackIgnore: true */ 'node:url'),
    ]);

    const migrationPath = path.join(process.cwd(), 'scripts', 'apply-migrations.mjs');
    if (!existsSync(migrationPath)) {
      console.warn('[instrumentation] Migration script not found; skipping runtime migration.');
      return;
    }

    // Load at runtime so the edge build does not bundle pg or Node built-ins.
    const scriptUrl = pathToFileURL(migrationPath).href;
    const { runMigrations } = (await import(/* webpackIgnore: true */ scriptUrl)) as {
      runMigrations: (opts?: { allowReadOnlyRole?: boolean }) => Promise<void>;
    };
    await runMigrations({ allowReadOnlyRole: true });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.warn(
      `[instrumentation] Runtime migration skipped (server startup continuing): ${message}`
    );
  }

  // The Video Generator persists queued stages in PostgreSQL. Start the worker
  // inside the existing Render web process so those stages are drained without
  // requiring a separately billed Render service.
  if (productionWorkerStarted) return;
  productionWorkerStarted = true;

  try {
    const { runProductionWorker } = await import('./src/lib/production-worker.ts');
    const controller = new AbortController();
    const stopWorker = () => controller.abort();
    process.once('SIGINT', stopWorker);
    process.once('SIGTERM', stopWorker);

    console.info('[instrumentation] Starting the production pipeline worker.');
    void runProductionWorker({ signal: controller.signal }).catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      console.error(`[instrumentation] Production pipeline worker stopped unexpectedly: ${message}`);
    });
  } catch (error) {
    productionWorkerStarted = false;
    const message = error instanceof Error ? error.message : String(error);
    console.error(`[instrumentation] Could not start production pipeline worker: ${message}`);
  }
}
