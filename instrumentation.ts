export async function register() {
  if (
    process.env.NEXT_RUNTIME !== 'nodejs' ||
    process.env.NODE_ENV !== 'production' ||
    process.env.NEXT_PHASE === 'phase-production-build'
  ) {
    return;
  }

  // Load at runtime so the edge build does not bundle pg's Node built-ins.
  const scriptUrl = `file://${encodeURI(`${process.cwd()}/scripts/apply-migrations.mjs`)}`;
  const { runMigrations } = (await import(/* webpackIgnore: true */ scriptUrl)) as {
    runMigrations: () => Promise<void>;
  };
  await runMigrations();
}
