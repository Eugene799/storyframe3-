import { cpSync, existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const standaloneDir = path.join(root, '.next', 'standalone');

if (!existsSync(path.join(standaloneDir, 'server.js'))) {
  console.error(
    '[standalone] .next/standalone/server.js was not created by next build. Check that next.config.ts sets output: "standalone".'
  );
  process.exit(1);
}

const copies = [
  ['public', path.join(standaloneDir, 'public')],
  [path.join('.next', 'static'), path.join(standaloneDir, '.next', 'static')],
];

for (const [from, to] of copies) {
  const source = path.join(root, from);
  if (!existsSync(source)) continue;
  mkdirSync(path.dirname(to), { recursive: true });
  cpSync(source, to, { recursive: true, force: true });
}

console.log('[standalone] Copied public and .next/static into .next/standalone.');
