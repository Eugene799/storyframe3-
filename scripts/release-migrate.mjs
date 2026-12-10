#!/usr/bin/env node
/**
 * Release-step database migrator. The production container runs this before
 * the Next.js server starts, so a new release never serves an old schema.
 *
 * Uses a PostgreSQL advisory lock, so two starting replicas cannot apply the
 * same migration at the same time.
 */
import path from 'node:path';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';

const MIGRATION_LOCK_ID = '781204561';

function fail(message) {
  console.error(`[release] ${message}`);
  process.exit(1);
}

if (process.env.SKIP_DB_MIGRATIONS === 'true') {
  console.log('[release] Database migrations skipped (SKIP_DB_MIGRATIONS=true).');
  process.exit(0);
}

const host = process.env.SQL_HOST;
const database = process.env.SQL_DB_NAME;
const user = process.env.SQL_ADMIN_USER || process.env.SQL_USER;
const password = process.env.SQL_ADMIN_PASSWORD || process.env.SQL_PASSWORD;

if (!host) fail('SQL_HOST is not set. Set it to the database host or Cloud SQL socket path.');
if (!database) fail('SQL_DB_NAME is not set.');
if (!user) fail('SQL_ADMIN_USER or SQL_USER is not set.');
if (!password) fail('SQL_ADMIN_PASSWORD or SQL_PASSWORD is not set.');

const port = Number(process.env.SQL_PORT || 5432);
const migrationsFolder = path.resolve(process.cwd(), 'drizzle');
const pool = new pg.Pool({
  host,
  port,
  database,
  user,
  password,
  max: 2,
  connectionTimeoutMillis: Number(process.env.SQL_CONNECT_TIMEOUT_MS || 15000),
  ssl: process.env.SQL_SSL === 'true' ? { rejectUnauthorized: false } : false,
});

let lockClient;

try {
  lockClient = await pool.connect();
  console.log(`[release] Applying database migrations to "${database}" at "${host}"...`);
  await lockClient.query('SELECT pg_advisory_lock($1::bigint)', [MIGRATION_LOCK_ID]);
  await migrate(drizzle(pool), { migrationsFolder });
  console.log('[release] Database migrations are up to date.');
} catch (error) {
  console.error(
    '[release] Database migration failed:',
    error instanceof Error ? error.message : error
  );
  process.exitCode = 1;
} finally {
  if (lockClient) {
    await lockClient
      .query('SELECT pg_advisory_unlock($1::bigint)', [MIGRATION_LOCK_ID])
      .catch(() => {});
    lockClient.release();
  }
  await pool.end().catch(() => {});
}
