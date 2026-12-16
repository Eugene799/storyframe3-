import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from 'pg';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const migrationDir = path.join(root, 'drizzle');

const host = process.env.SQL_HOST || '127.0.0.1';
const port = Number(process.env.SQL_PORT || 5432);
const database = process.env.SQL_DB_NAME || 'storyframe_test';
const adminUser = process.env.SQL_ADMIN_USER || 'postgres';
const adminPassword = process.env.SQL_ADMIN_PASSWORD || 'postgres';

function loadReleaseStatements() {
  return readdirSync(migrationDir)
    .filter((name) => name.endsWith('.sql'))
    .sort()
    .flatMap((name) =>
      readFileSync(path.join(migrationDir, name), 'utf8')
        .split('--> statement-breakpoint')
        .map((statement) => statement.trim())
        .filter(Boolean)
    );
}

async function main() {
  const client = new Client({
    host,
    port,
    database,
    user: adminUser,
    password: adminPassword,
  });
  await client.connect();

  try {
    const statements = loadReleaseStatements();
    for (const statement of statements) {
      await client.query(statement);
    }

    await client.query(`
      DO $$
      BEGIN
        IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'app_user') THEN
          CREATE ROLE app_user LOGIN PASSWORD 'app_user' NOSUPERUSER NOBYPASSRLS;
        ELSE
          ALTER ROLE app_user LOGIN PASSWORD 'app_user' NOSUPERUSER NOBYPASSRLS;
        END IF;
      END
      $$;
    `);
    await client.query('GRANT USAGE ON SCHEMA public TO app_user');
    await client.query('GRANT ALL PRIVILEGES ON ALL TABLES IN SCHEMA public TO app_user');
    await client.query('GRANT ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA public TO app_user');

    console.log(
      `Applied ${statements.length} release schema statements from drizzle/ and prepared app_user.`
    );
  } finally {
    await client.end();
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
