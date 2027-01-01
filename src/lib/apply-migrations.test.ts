import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const migrationScript = path.join(root, 'scripts/apply-migrations.mjs');

const LEGACY_TABLES_SQL = `
CREATE TABLE profiles (uid text PRIMARY KEY);
CREATE TABLE user_settings (id serial PRIMARY KEY);
CREATE TABLE projects (id serial PRIMARY KEY);
CREATE TABLE scenes (id serial PRIMARY KEY);
CREATE TABLE assets (
  id serial PRIMARY KEY,
  user_uid text NOT NULL REFERENCES profiles(uid) ON DELETE CASCADE,
  title text NOT NULL,
  asset_type text NOT NULL,
  storage_provider text DEFAULT 'cloudflare_r2' NOT NULL,
  object_key text NOT NULL,
  media_url text NOT NULL,
  mime_type text DEFAULT 'image/jpeg' NOT NULL,
  aspect_ratio text DEFAULT '16:9' NOT NULL,
  size_bytes integer DEFAULT 245000 NOT NULL,
  provider_name text DEFAULT 'gemini' NOT NULL,
  created_at timestamp DEFAULT now() NOT NULL
);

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
    assert.match(first.stdout, /Applied: 0003_provider_tasks\.sql/);
    assert.match(first.stdout, /Applied: 0004_provider_task_asset_idempotency\.sql/);
    assert.deepEqual(await appliedMigrationNames(pglite), [
      '0000_release_schema.sql',
      '0001_studio_workflow.sql',
      '0002_oauth_state_nonces.sql',
      '0003_provider_tasks.sql',
      '0004_provider_task_asset_idempotency.sql',
      '0005_publish_submission_claims.sql',
    ]);

    const table = await pglite.query<{ table_name: string | null }>(
      "SELECT to_regclass('public.oauth_state_nonces')::text AS table_name"
    );
    assert.equal(table.rows[0]?.table_name, 'oauth_state_nonces');
    const providerTasks = await pglite.query<{ table_name: string | null }>(
      "SELECT to_regclass('public.provider_tasks')::text AS table_name"
    );
    assert.equal(providerTasks.rows[0]?.table_name, 'provider_tasks');

    const second = await runMigrationScript(env);
    assert.equal(second.code, 0, second.stderr || second.stdout);
    assert.match(second.stdout, /Database schema is up to date/);
    assert.doesNotMatch(second.stdout, /Applied: 0002_oauth_state_nonces\.sql/);
    assert.deepEqual(await appliedMigrationNames(pglite), [
      '0000_release_schema.sql',
      '0001_studio_workflow.sql',
      '0002_oauth_state_nonces.sql',
      '0003_provider_tasks.sql',
      '0004_provider_task_asset_idempotency.sql',
      '0005_publish_submission_claims.sql',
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
    assert.match(result.stdout, /Applied: 0003_provider_tasks\.sql/);
    assert.match(result.stdout, /Applied: 0004_provider_task_asset_idempotency\.sql/);
    assert.doesNotMatch(result.stdout, /Applied: 0000_release_schema\.sql/);

    assert.deepEqual(await appliedMigrationNames(pglite), [
      '0000_release_schema.sql',
      '0001_studio_workflow.sql',
      '0002_oauth_state_nonces.sql',
      '0003_provider_tasks.sql',
      '0004_provider_task_asset_idempotency.sql',
      '0005_publish_submission_claims.sql',
    ]);
    const table = await pglite.query<{ table_name: string | null }>(
      "SELECT to_regclass('public.oauth_state_nonces')::text AS table_name"
    );
    assert.equal(table.rows[0]?.table_name, 'oauth_state_nonces');
    const providerTasks = await pglite.query<{ table_name: string | null }>(
      "SELECT to_regclass('public.provider_tasks')::text AS table_name"
    );
    assert.equal(providerTasks.rows[0]?.table_name, 'provider_tasks');
  });
});

test('apply-migrations baselines an existing provider task table instead of recreating it', async () => {
  const existingProviderTasks = `
CREATE TABLE provider_tasks (
  id serial PRIMARY KEY,
  user_uid text NOT NULL REFERENCES profiles(uid) ON DELETE CASCADE,
  provider_name text NOT NULL,
  external_task_id text NOT NULL,
  project_id integer REFERENCES projects(id) ON DELETE CASCADE,
  scene_id integer REFERENCES scenes(id) ON DELETE CASCADE,
  status text DEFAULT 'pending' NOT NULL,
  created_at timestamp DEFAULT now() NOT NULL,
  updated_at timestamp DEFAULT now() NOT NULL,
  UNIQUE(provider_name, external_task_id)
);
`;
  await withMigrationDatabase(LEGACY_TABLES_SQL + existingProviderTasks, async ({ pglite, env }) => {
    const result = await runMigrationScript(env);
    assert.equal(result.code, 0, result.stderr || result.stdout);
    assert.match(result.stdout, /Marked existing schema as applied: 0003_provider_tasks\.sql/);
    assert.doesNotMatch(result.stdout, /Applied: 0003_provider_tasks\.sql/);
    assert.match(result.stdout, /Applied: 0004_provider_task_asset_idempotency\.sql/);
    assert.ok((await appliedMigrationNames(pglite)).includes('0003_provider_tasks.sql'));
    const table = await pglite.query<{ table_name: string | null }>(
      "SELECT to_regclass('public.provider_tasks')::text AS table_name"
    );
    assert.equal(table.rows[0]?.table_name, 'provider_tasks');
  });
});



test('apply-migrations removes duplicate deterministic provider task assets before creating the unique index', async () => {
  await withMigrationDatabase(LEGACY_TABLES_SQL, async ({ pglite, env }) => {
    await pglite.exec(
      "INSERT INTO profiles(uid) VALUES ('asset-dedupe-user'); " +
      "INSERT INTO assets (user_uid, title, asset_type, object_key, media_url, provider_name) VALUES " +
      "('asset-dedupe-user', 'VideoGen duplicate A', 'video', 'vault/asset-dedupe-user/videos/videogen_task_7.mp4', 'https://old.example/a.mp4', 'videogen'), " +
      "('asset-dedupe-user', 'VideoGen duplicate B', 'video', 'vault/asset-dedupe-user/videos/videogen_task_7.mp4', 'https://old.example/b.mp4', 'videogen');"
    );
    const result = await runMigrationScript(env);
    assert.equal(result.code, 0, result.stderr || result.stdout);
    const duplicates = await pglite.query<{ count: number }>(
      "SELECT count(*)::int AS count FROM assets WHERE user_uid = 'asset-dedupe-user' AND provider_name = 'videogen' AND object_key = 'vault/asset-dedupe-user/videos/videogen_task_7.mp4'"
    );
    assert.equal(duplicates.rows[0]?.count, 1);
    const index = await pglite.query<{ index_name: string | null }>(
      "SELECT to_regclass('public.uq_assets_provider_task_output')::text AS index_name"
    );
    assert.equal(index.rows[0]?.index_name, 'uq_assets_provider_task_output');
  });
});

test('apply-migrations skips DDL gracefully when allowReadOnlyRole is true and role lacks CREATE', async () => {
  await withMigrationDatabase(
    'REVOKE CREATE ON SCHEMA public FROM PUBLIC;',
    async ({ env }) => {
      const { runMigrations } = await import(pathToFileURL(migrationScript).href);
      const prevEnv = {
        SQL_HOST: process.env.SQL_HOST,
        SQL_PORT: process.env.SQL_PORT,
        SQL_DB_NAME: process.env.SQL_DB_NAME,
        SQL_ADMIN_USER: process.env.SQL_ADMIN_USER,
        SQL_ADMIN_PASSWORD: process.env.SQL_ADMIN_PASSWORD,
        SQL_USER: process.env.SQL_USER,
        SQL_PASSWORD: process.env.SQL_PASSWORD,
      };
      try {
        process.env.SQL_HOST = env.SQL_HOST;
        process.env.SQL_PORT = env.SQL_PORT;
        process.env.SQL_DB_NAME = env.SQL_DB_NAME;
        delete process.env.SQL_ADMIN_USER;
        delete process.env.SQL_ADMIN_PASSWORD;
        process.env.SQL_USER = 'app_user';
        process.env.SQL_PASSWORD = 'app_user';

        await runMigrations({ allowReadOnlyRole: true });
      } finally {
        for (const [key, value] of Object.entries(prevEnv)) {
          if (value === undefined) delete process.env[key];
          else process.env[key] = value;
        }
      }
    }
  );
});

