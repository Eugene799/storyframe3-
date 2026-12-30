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
}
