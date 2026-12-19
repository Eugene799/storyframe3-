import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const migrationScript = path.join(root, 'scripts/apply-migrations.mjs');

const LEGACY_TABLES_SQL = `
CREATE TABLE profiles (id serial PRIMARY KEY);
CREATE TABLE user_settings (id serial PRIMARY KEY);
CREATE TABLE projects (id serial PRIMARY KEY);
CREATE TABLE publishing_jobs (id serial PRIMARY KEY);
CREATE TABLE studio_brand_kits (id serial PRIMARY KEY);
CREATE TABLE publishing_presets (id serial PRIMARY KEY);
CREATE TABLE review_items (id serial PRIMARY KEY);
CREATE TABLE observability_events (id serial PRIMARY KEY);
`;

async function withMigrationDatabase(
  setupSql: string,
  run: (context: {
    pglite: PGlite;
    env: NodeJS.ProcessEnv;
  }) => Promise<void>
) {
  const pglite = await PGlite.create();
  await pglite.exec(`CREATE ROLE app_user LOGIN; ${setupSql}`);
  const server = new PGLiteSocketServer({
    db: pglite,
    host: '127.0.0.1',
    port: 0,
    maxConnections: 5,
  });
  await server.start();
  const connection = server.getServerConn();
  const separator = connection.lastIndexOf(':');
  const host = connection.slice(0, separator);
  const port = connection.slice(separator + 1);

  try {
    await run({
      pglite,
      env: {
        ...process.env,
        SQL_HOST: host,
        SQL_PORT: port,
        SQL_DB_NAME: 'postgres',
        SQL_ADMIN_USER: 'postgres',
        SQL_ADMIN_PASSWORD: 'postgres',
        SQL_USER: 'app_user',
        SQL_PASSWORD: 'app_user',
      },
    });
  } finally {
    await server.stop();
    await pglite.close();
  }
}

function runMigrationScript(env: NodeJS.ProcessEnv) {
  return new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve, reject) => {
    const child = spawn(process.execPath, [migrationScript], { cwd: root, env });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, stdout, stderr }));
  });
}

async function appliedMigrationNames(pglite: PGlite) {
  const result = await pglite.query<{ name: string }>(
    'SELECT name FROM schema_migrations ORDER BY name'
  );
  return result.rows.map((row) => row.name);
}

test('apply-migrations applies every SQL file on a fresh database and is idempotent on repeat', async () => {
  await withMigrationDatabase('', async ({ pglite, env }) => {
    const first = await runMigrationScript(env);
    assert.equal(first.code, 0, first.stderr || first.stdout);
    assert.match(first.stdout, /Applied: 0000_release_schema\.sql/);
    assert.match(first.stdout, /Applied: 0001_studio_workflow\.sql/);
    assert.match(first.stdout, /Applied: 0002_oauth_state_nonces\.sql/);
    assert.deepEqual(await appliedMigrationNames(pglite), [
      '0000_release_schema.sql',
      '0001_studio_workflow.sql',
      '0002_oauth_state_nonces.sql',
    ]);

    const table = await pglite.query<{ table_name: string | null }>(
      "SELECT to_regclass('public.oauth_state_nonces')::text AS table_name"
    );
    assert.equal(table.rows[0]?.table_name, 'oauth_state_nonces');

    const second = await runMigrationScript(env);
    assert.equal(second.code, 0, second.stderr || second.stdout);
    assert.match(second.stdout, /Database schema is up to date/);
    assert.doesNotMatch(second.stdout, /Applied: 0002_oauth_state_nonces\.sql/);
    assert.deepEqual(await appliedMigrationNames(pglite), [
      '0000_release_schema.sql',
      '0001_studio_workflow.sql',
      '0002_oauth_state_nonces.sql',
    ]);
  });
});

test('apply-migrations baselines a legacy database and applies only new migrations', async () => {
  await withMigrationDatabase(LEGACY_TABLES_SQL, async ({ pglite, env }) => {
    const result = await runMigrationScript(env);
    assert.equal(result.code, 0, result.stderr || result.stdout);
    assert.match(result.stdout, /Marked existing schema as applied: 0000_release_schema\.sql/);
    assert.match(result.stdout, /Marked existing schema as applied: 0001_studio_workflow\.sql/);
    assert.match(result.stdout, /Applied: 0002_oauth_state_nonces\.sql/);
    assert.doesNotMatch(result.stdout, /Applied: 0000_release_schema\.sql/);

    assert.deepEqual(await appliedMigrationNames(pglite), [
      '0000_release_schema.sql',
      '0001_studio_workflow.sql',
      '0002_oauth_state_nonces.sql',
    ]);
    const table = await pglite.query<{ table_name: string | null }>(
      "SELECT to_regclass('public.oauth_state_nonces')::text AS table_name"
    );
    assert.equal(table.rows[0]?.table_name, 'oauth_state_nonces');
  });
});
