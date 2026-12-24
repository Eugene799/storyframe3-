import { spawn } from 'node:child_process';
import { existsSync, rmSync } from 'node:fs';

// Only wipe .next when stale production build artifacts exist (BUILD_ID / standalone),
// avoiding deleting active dev manifests/chunks while a previous next-server instance exits.
if (existsSync('.next/BUILD_ID') || existsSync('.next/standalone')) {
  rmSync('.next', { recursive: true, force: true });
}

const devPort = process.env.PORT || '3000';
const next = spawn(
  process.execPath,
  ['node_modules/next/dist/bin/next', 'dev', '-p', devPort],
  {
    stdio: 'inherit',
    env: process.env,
  }
);

let worker = null;
let shuttingDown = false;

const workerStartTimer = setTimeout(() => {
  if (shuttingDown) return;
  worker = spawn(
    process.execPath,
    ['node_modules/tsx/dist/cli.mjs', 'scripts/production-worker.ts'],
    {
      stdio: 'inherit',
      env: process.env,
    }
  );
  worker.on('exit', (code) => {
    if (!shuttingDown) {
      console.warn(`[dev] Production worker exited with code ${code}. Web server keeps running.`);
    }
  });
}, 3500);
workerStartTimer.unref();

function shutdown(code = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  clearTimeout(workerStartTimer);
  const children = worker ? [next, worker] : [next];
  for (const child of children) {
    if (!child.killed && child.exitCode === null) {
      child.kill('SIGTERM');
    }
  }
  process.exitCode = code;
  const forceExit = setTimeout(() => {
    for (const child of children) {
      if (!child.killed && child.exitCode === null) {
        try {
          child.kill('SIGKILL');
        } catch {
          // ignore
        }
      }
    }
    process.exit(code);
  }, 2000);
  forceExit.unref();
}

next.on('exit', (code) => shutdown(code ?? 0));
process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));
