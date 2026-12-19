import { spawn } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from 'pg';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const standaloneServer = path.join(root, '.next', 'standalone', 'server.js');
const migrationDir = path.join(root, 'drizzle');
const expectedMigrations = readdirSync(migrationDir)
  .filter((name) => name.endsWith('.sql'))
  .sort();
const targetDatabase = process.env.STANDALONE_TEST_DB || 'storyframe_standalone_test';

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      server.close((error) => (error ? reject(error) : resolve(port)));
    });
  });
}

function stopChild(child) {
  return new Promise((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) {
      resolve();
      return;
    }
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
    }, 5000);
    child.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
    child.kill('SIGTERM');
  });
}

async function setupPglite() {
  const [{ PGlite }, { PGLiteSocketServer }] = await Promise.all([
    import('@electric-sql/pglite'),
    import('@electric-sql/pglite-socket'),
  ]);
  const pglite = await PGlite.create();

  try {
    await pglite.exec('CREATE ROLE app_user LOGIN;');
    const socket = new PGLiteSocketServer({
      db: pglite,
      host: '127.0.0.1',
      port: 0,
      maxConnections: 20,
    });
    await socket.start();
    const connection = socket.getServerConn();
    const separator = connection.lastIndexOf(':');

    return {
      childEnv: {
        SQL_HOST: connection.slice(0, separator),
        SQL_PORT: connection.slice(separator + 1),
        SQL_DB_NAME: 'postgres',
        SQL_ADMIN_USER: 'postgres',
        SQL_ADMIN_PASSWORD: 'postgres',
        SQL_USER: 'app_user',
        SQL_PASSWORD: 'app_user',
      },
      async query(text) {
        const result = await pglite.query(text);
        return result.rows;
      },
      async cleanup() {
        try {
          await socket.stop();
        } finally {
          await pglite.close();
        }
      },
    };
  } catch (error) {
    await pglite.close().catch(() => undefined);
    throw error;
  }
}

async function setupExternalPostgres() {
  if (!/^[A-Za-z_][A-Za-z0-9_]*_test$/.test(targetDatabase)) {
    throw new Error('STANDALONE_TEST_DB must end with _test to protect non-test databases.');
  }

  const host = process.env.SQL_HOST;
  const port = Number(process.env.SQL_PORT || 5432);
  const adminUser = process.env.SQL_ADMIN_USER;
  const adminPassword = process.env.SQL_ADMIN_PASSWORD;
  if (!adminUser || !adminPassword) {
    throw new Error('SQL_ADMIN_USER and SQL_ADMIN_PASSWORD are required when SQL_HOST is set.');
  }

  const admin = new Client({
    host,
    port,
    database: process.env.SQL_ADMIN_DB_NAME || 'postgres',
    user: adminUser,
    password: adminPassword,
  });
  await admin.connect();

  try {
    await admin.query(`DROP DATABASE IF EXISTS "${targetDatabase}" WITH (FORCE)`);
    await admin.query(`CREATE DATABASE "${targetDatabase}"`);
    await admin.query(`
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
  } catch (error) {
    await admin.end().catch(() => undefined);
    throw error;
  }

  return {
    childEnv: {
      SQL_HOST: host,
      SQL_PORT: String(port),
      SQL_DB_NAME: targetDatabase,
      SQL_ADMIN_USER: adminUser,
      SQL_ADMIN_PASSWORD: adminPassword,
      SQL_USER: 'app_user',
      SQL_PASSWORD: 'app_user',
    },
    async query(text) {
      const client = new Client({
        host,
        port,
        database: targetDatabase,
        user: adminUser,
        password: adminPassword,
      });
      await client.connect();
      try {
        const result = await client.query(text);
        return result.rows;
      } finally {
        await client.end().catch(() => undefined);
      }
    },
    async cleanup() {
      try {
        await admin.query(`DROP DATABASE IF EXISTS "${targetDatabase}" WITH (FORCE)`);
      } finally {
        await admin.end().catch(() => undefined);
      }
    },
  };
}

async function waitForReady(child, port) {
  const deadline = Date.now() + 60000;
  let lastError = 'no response yet';

  while (Date.now() < deadline) {
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error(
        `Standalone server exited before it was ready (${child.exitCode ?? child.signalCode}).`
      );
    }

    try {
      const response = await fetch(`http://127.0.0.1:${port}/api/health`, {
        signal: AbortSignal.timeout(5000),
      });
      const body = await response.json();
      if (body?.checks?.database?.ok === true) {
        return body;
      }
      lastError = `database check is not ok (status ${response.status})`;
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
    }

    await sleep(500);
  }

  throw new Error(`Timed out waiting for the standalone server: ${lastError}.`);
}

async function waitForMigrationLog(child, getOutput) {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const output = getOutput();
    if (
      output.includes('[migrate] Failed:') ||
      output.split('\n').some((line) => line.includes('[migrate] Applied:')) ||
      child.exitCode !== null ||
      child.signalCode !== null
    ) {
      return output;
    }
    await sleep(100);
  }
  return getOutput();
}

async function main() {
  let setup;
  let child;
  let output = '';
  let exitCode = 1;

  try {
    if (!existsSync(standaloneServer)) {
      throw new Error('Missing .next/standalone/server.js. Run npm run build first.');
    }

    setup = process.env.SQL_HOST
      ? await setupExternalPostgres()
      : await setupPglite();

    const port = await getFreePort();
    child = spawn(process.execPath, [standaloneServer], {
      cwd: root,
      env: {
        ...process.env,
        ...setup.childEnv,
        NODE_ENV: 'production',
        HOSTNAME: '127.0.0.1',
        PORT: String(port),
        NEXT_TELEMETRY_DISABLED: '1',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    child.stdout.on('data', (chunk) => {
      output += chunk;
    });
    child.stderr.on('data', (chunk) => {
      output += chunk;
    });

    await waitForReady(child, port);

    const appliedRows = await setup.query('SELECT name FROM schema_migrations');
    const applied = appliedRows.map((row) => row.name).sort();
    if (JSON.stringify(applied) !== JSON.stringify(expectedMigrations)) {
      throw new Error(
        `Expected startup migrations ${JSON.stringify(expectedMigrations)}, got ${JSON.stringify(applied)}.`
      );
    }

    const tableRows = await setup.query(
      "SELECT to_regclass('public.oauth_state_nonces')::text AS table_name"
    );
    const tableName = tableRows[0]?.table_name;
    if (tableName !== 'oauth_state_nonces') {
      throw new Error(`Expected oauth_state_nonces table, got ${tableName}.`);
    }

    const migrationLog = await waitForMigrationLog(child, () => output);
    if (migrationLog.includes('[migrate] Failed:')) {
      throw new Error('Standalone server logged a migration failure.');
    }
    if (!migrationLog.split('\n').some((line) => line.includes('[migrate] Applied:'))) {
      throw new Error('Standalone server log does not show applied startup migrations.');
    }

    console.log(`[verify] Standalone server started on port ${port}; database health is ok.`);
    console.log(`[verify] Startup migrations recorded: ${applied.join(', ')}.`);
    console.log('[verify] oauth_state_nonces table exists.');
    exitCode = 0;
  } catch (error) {
    console.error(`[verify] ${error instanceof Error ? error.message : error}`);
    if (output.trim()) {
      console.error('--- standalone server output ---');
      console.error(output.trim());
      console.error('--- end output ---');
    }
    exitCode = 1;
  } finally {
    if (child) {
      await stopChild(child);
    }
    if (setup) {
      await setup.cleanup().catch((error) => {
        console.error(
          `[verify] Cleanup failed: ${error instanceof Error ? error.message : error}`
        );
        exitCode = exitCode || 1;
      });
    }
  }

  return exitCode;
}

main()
  .then((exitCode) => {
    process.exit(exitCode);
  })
  .catch((error) => {
    console.error(`[verify] ${error instanceof Error ? error.message : error}`);
    process.exit(1);
  });
