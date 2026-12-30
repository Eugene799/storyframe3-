import { spawn } from 'node:child_process';

const env = {
  ...process.env,
  PORT: process.env.PORT || '8080',
  HOSTNAME: '0.0.0.0',
  NODE_ENV: 'production',
};

const server = spawn(process.execPath, ['.next/standalone/server.js'], {
  stdio: 'inherit',
  env,
});

let worker = null;
let workerStartTimer = null;
let workerRestartTimer = null;
let shuttingDown = false;

function startWorker() {
  if (shuttingDown || worker || !env.SQL_HOST || !env.SQL_DB_NAME) return;
  worker = spawn(process.execPath, ['node_modules/tsx/dist/cli.mjs', 'scripts/production-worker.ts'], {
    stdio: 'inherit',
    env,
  });
  worker.on('error', (error) => {
    console.error('[start] Could not start production worker:', error.message);
  });
  worker.on('exit', (code, signal) => {
    worker = null;
    if (shuttingDown) return;
    console.error(
      `[start] Production worker exited (code=${code ?? 'null'}, signal=${signal ?? 'none'}); restarting in 5s.`
    );
    workerRestartTimer = setTimeout(startWorker, 5000);
    workerRestartTimer.unref();
  });
}

function shutdown(code = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  if (workerStartTimer) clearTimeout(workerStartTimer);
  if (workerRestartTimer) clearTimeout(workerRestartTimer);
  for (const child of [server, worker]) {
    if (child && child.exitCode === null && !child.killed) child.kill('SIGTERM');
  }
  process.exitCode = code;
  const forceExit = setTimeout(() => {
    for (const child of [server, worker]) {
      if (child && child.exitCode === null && !child.killed) {
        try { child.kill('SIGKILL'); } catch { /* ignore */ }
      }
    }
    process.exit(code);
  }, 5000);
  forceExit.unref();
}

server.on('error', (error) => {
  console.error('[start] Web server failed to start:', error.message);
  shutdown(1);
});
server.on('exit', (code) => shutdown(code ?? 0));

if (env.SQL_HOST && env.SQL_DB_NAME) {
  workerStartTimer = setTimeout(startWorker, 3500);
  workerStartTimer.unref();
} else {
  console.warn('[start] SQL connection is not configured; production worker will not start.');
}

process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));
