import { spawn } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const migrationDir = path.join(root, 'drizzle');
const testFiles = readdirSync(path.join(root, 'src/lib'))
  .filter((name) => name.endsWith('.test.ts'))
  .sort()
  .map((name) => `src/lib/${name}`);

if (testFiles.length === 0) {
  console.error('No test files found in src/lib.');
  process.exit(1);
}

const childEnv = {
  ...process.env,
  SQL_POOL_ALLOW_EXIT_ON_IDLE: 'true',
};

let cleanup = async () => {};

if (!process.env.SQL_HOST) {
  const [{ PGlite }, { PGLiteSocketServer }] = await Promise.all([
    import('@electric-sql/pglite'),
    import('@electric-sql/pglite-socket'),
  ]);
  const pglite = await PGlite.create();
  const statements = readdirSync(migrationDir)
    .filter((name) => name.endsWith('.sql'))
    .sort()
    .flatMap((name) =>
      readFileSync(path.join(migrationDir, name), 'utf8')
        .split('--> statement-breakpoint')
        .map((statement) => statement.trim())
        .filter(Boolean)
    );

  for (const statement of statements) {
    await pglite.exec(statement);
  }

  await pglite.exec(`
    CREATE ROLE app_user NOSUPERUSER NOBYPASSRLS LOGIN;
    GRANT USAGE ON SCHEMA public TO app_user;
    GRANT ALL PRIVILEGES ON ALL TABLES IN SCHEMA public TO app_user;
    GRANT ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA public TO app_user;
    SET ROLE app_user;
  `);

  const server = new PGLiteSocketServer({
    db: pglite,
    host: '127.0.0.1',
    port: 0,
    maxConnections: 20,
  });
  await server.start();
  const connection = server.getServerConn();
  const separator = connection.lastIndexOf(':');
  const host = connection.slice(0, separator);
  const port = Number(connection.slice(separator + 1));

  Object.assign(childEnv, {
    SQL_HOST: host,
    SQL_PORT: String(port),
    SQL_DB_NAME: 'postgres',
    SQL_USER: 'app_user',
    SQL_PASSWORD: 'app_user',
  });

  cleanup = async () => {
    try {
      await server.stop();
    } finally {
      await pglite.close();
    }
  };
}

const tsxCli = path.join(root, 'node_modules/tsx/dist/cli.mjs');
console.log(`Running ${testFiles.length} test files with Node ${process.version}.`);

let exitCode = 1;
try {
  const child = spawn(
    process.execPath,
    [tsxCli, '--test', '--test-concurrency=1', ...testFiles],
    { cwd: root, env: childEnv, stdio: 'inherit' }
  );
  exitCode = await new Promise((resolve, reject) => {
    child.on('error', reject);
    child.on('exit', (code, signal) => resolve(code ?? (signal ? 1 : 1)));
  });
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  exitCode = 1;
} finally {
  await cleanup().catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    exitCode = exitCode || 1;
  });
}

process.exitCode = exitCode;
