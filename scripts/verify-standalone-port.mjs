import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const url = 'http://127.0.0.1:8080/';

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function stopChild(child) {
  return new Promise((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) {
      resolve();
      return;
    }
    const killGroup = (signal) => {
      try {
        process.kill(-child.pid, signal);
      } catch {
        child.kill(signal);
      }
    };
    const timer = setTimeout(() => killGroup('SIGKILL'), 5000);
    child.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
    killGroup('SIGTERM');
  });
}

async function main() {
  if (!existsSync(path.join(root, '.next', 'standalone', 'server.js'))) {
    throw new Error('Missing .next/standalone/server.js. Run npm run build first.');
  }

  const env = { ...process.env, NEXT_TELEMETRY_DISABLED: '1' };
  delete env.PORT;

  const child = spawn('npm', ['start'], {
    cwd: root,
    env,
    detached: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', (chunk) => {
    output += chunk;
  });
  child.stderr.on('data', (chunk) => {
    output += chunk;
  });

  try {
    const deadline = Date.now() + 60000;
    let lastError = 'no response yet';

    while (Date.now() < deadline) {
      if (child.exitCode !== null || child.signalCode !== null) {
        throw new Error(
          `Standalone server exited before it was ready (${child.exitCode ?? child.signalCode}).`
        );
      }

      try {
        const response = await fetch(url, { signal: AbortSignal.timeout(5000) });
        if (response.ok) {
          console.log(
            `[verify] Standalone server answered on ${url} with HTTP ${response.status} (PORT was not set).`
          );
          return;
        }
        lastError = `HTTP ${response.status}`;
      } catch (error) {
        lastError = error instanceof Error ? error.message : String(error);
      }

      await sleep(500);
    }

    throw new Error(`Timed out waiting for the standalone server on port 8080: ${lastError}.`);
  } catch (error) {
    if (output.trim()) {
      console.error('--- standalone server output ---');
      console.error(output.trim());
      console.error('--- end output ---');
    }
    throw error;
  } finally {
    await stopChild(child);
  }
}

main().catch((error) => {
  console.error(`[verify] ${error instanceof Error ? error.message : error}`);
  process.exit(1);
});
