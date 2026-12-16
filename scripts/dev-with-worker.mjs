import { spawn } from 'node:child_process';
import { rmSync } from 'node:fs';

rmSync('.next', { recursive: true, force: true });

const next = spawn(process.execPath, ['node_modules/next/dist/bin/next', 'dev'], {
  stdio: 'inherit',
  env: process.env,
});
const worker = spawn(
  process.execPath,
  ['node_modules/tsx/dist/cli.mjs', 'scripts/production-worker.ts'],
  {
    stdio: 'inherit',
    env: process.env,
  }
);

let shuttingDown = false;

function shutdown(code = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  for (const child of [next, worker]) {
    if (!child.killed) {
      child.kill('SIGTERM');
    }
  }
  process.exitCode = code;
  const forceExit = setTimeout(() => process.exit(code), 1500);
  forceExit.unref();
}

next.on('exit', (code) => shutdown(code ?? 0));
worker.on('exit', (code) => {
  if (!shuttingDown) {
    console.warn(`[dev] Production worker exited with code ${code}. Web server keeps running.`);
  }
});
process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));
