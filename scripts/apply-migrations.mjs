import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from 'pg';

try {
  const { config } = await import('dotenv');
  config({ path: '.env.local', quiet: true });
  config({ quiet: true });
} catch (error) {
  if (error?.code !== 'ERR_MODULE_NOT_FOUND') throw error;
}

const defaultRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function readMigrations(migrationDir) {
  return readdirSync(migrationDir)
    .filter((name) => name.endsWith('.sql'))
    .sort()
    .map((name) => ({
      name,
      statements: readFileSync(path.join(migrationDir, name), 'utf8')
        .split('--> statement-breakpoint')
        .map((statement) => statement.trim())
        .filter(Boolean),
    }));
}

// Marker tables let an existing database created before migration tracking
// started be marked as applied instead of re-running its CREATE statements.
const LEGACY_MIGRATION_MARKERS = {
  '0000_release_schema.sql': ['profiles', 'user_settings', 'projects', 'publishing_jobs'],
  '0001_studio_workflow.sql': [
    'studio_brand_kits',
    'publishing_presets',
    'review_items',
    'observability_events',
  ],
  '0002_oauth_state_nonces.sql': ['oauth_state_nonces'],
  '0003_provider_tasks.sql': ['provider_tasks'],
};

export async function runMigrations({
  rootDir = defaultRoot,
  allowReadOnlyRole = false,
} = {}) {
  const migrationDir = path.join(rootDir, 'drizzle');
  const host = process.env.SQL_HOST;
  const port = Number(process.env.SQL_PORT || 5432);
  const database = process.env.SQL_DB_NAME;
  const adminUser = process.env.SQL_ADMIN_USER || process.env.SQL_USER;
  const adminPassword = process.env.SQL_ADMIN_USER
    ? process.env.SQL_ADMIN_PASSWORD
    : process.env.SQL_PASSWORD;
  const appUser = (process.env.SQL_USER || '').trim();

  if (!host || !database || !adminUser || !adminPassword) {
    if (allowReadOnlyRole) {
      console.warn('[migrate] Database migration env vars not present; skipping runtime migration.');
      return;
    }
    throw new Error(
      'SQL_HOST, SQL_DB_NAME, SQL_ADMIN_USER/SQL_USER, and SQL_ADMIN_PASSWORD/SQL_PASSWORD are required.'
    );
  }

  const client = new Client({
    host,
    port,
    database,
    user: adminUser,
    password: adminPassword,
  });
  await client.connect();
  const lockKey = 728194635;

  try {
    if (allowReadOnlyRole) {
      const { rows: privRows } = await client.query(
        `SELECT has_schema_privilege(current_user, 'public', 'CREATE') AS can_create`
      );
      if (!privRows[0]?.can_create) {
        console.warn(
          `[migrate] Role "${adminUser}" lacks CREATE privilege on public schema; skipping runtime DDL.`
        );
        return;
      }
    }

    // Serialize concurrent cold-start migrations across instances.
    await client.query('SELECT pg_advisory_lock($1)', [lockKey]);
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        name text PRIMARY KEY,
        applied_at timestamp DEFAULT now() NOT NULL
      )
    `);

    const [{ rows: appliedRows }, { rows: tableRows }] = await Promise.all([
      client.query('SELECT name FROM schema_migrations'),
      client.query(
        `SELECT table_name
         FROM information_schema.tables
         WHERE table_schema = 'public'`
      ),
    ]);
    const applied = new Set(appliedRows.map((row) => row.name));
    const existingTables = new Set(tableRows.map((row) => row.table_name));

    const appliedNow = [];
    for (const migration of readMigrations(migrationDir)) {
      if (applied.has(migration.name)) continue;

      const markers = LEGACY_MIGRATION_MARKERS[migration.name];
      if (markers && markers.every((table) => existingTables.has(table))) {
        await client.query('INSERT INTO schema_migrations (name) VALUES ($1)', [migration.name]);
        console.log(`[migrate] Marked existing schema as applied: ${migration.name}`);
        continue;
      }

      await client.query('BEGIN');
      try {
        for (const statement of migration.statements) {
          await client.query(statement);
        }
        await client.query('INSERT INTO schema_migrations (name) VALUES ($1)', [migration.name]);
        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      }
      appliedNow.push(migration.name);
      console.log(`[migrate] Applied: ${migration.name}`);
    }

    if (appUser && appUser !== adminUser) {
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(appUser)) {
        throw new Error('SQL_USER must be a valid PostgreSQL role name.');
      }
      await client.query(`GRANT USAGE ON SCHEMA public TO "${appUser}"`);
      await client.query(`GRANT ALL PRIVILEGES ON ALL TABLES IN SCHEMA public TO "${appUser}"`);
      await client.query(`GRANT ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA public TO "${appUser}"`);
    }

    console.log(
      appliedNow.length > 0
        ? `[migrate] Applied ${appliedNow.length} migration(s).`
        : '[migrate] Database schema is up to date.'
    );
  } finally {
    await client.query('SELECT pg_advisory_unlock($1)', [lockKey]).catch(() => undefined);
    await client.end().catch(() => undefined);
  }
}

const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectRun) {
  runMigrations().catch((error) => {
    console.error('[migrate] Failed:', error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
