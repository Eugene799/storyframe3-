import { cpSync, existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const standaloneDir = path.join(root, '.next', 'standalone');

if (!existsSync(path.join(standaloneDir, 'server.js'))) {
  console.error('[standalone] .next/standalone/server.js was not created by next build.');
  process.exit(1);
}

const copies = [
  ['public', path.join(standaloneDir, 'public')],
  ['drizzle', path.join(standaloneDir, 'drizzle')],
  [path.join('.next', 'static'), path.join(standaloneDir, '.next', 'static')],
  [
    path.join('scripts', 'apply-migrations.mjs'),
    path.join(standaloneDir, 'scripts', 'apply-migrations.mjs'),
  ],
];

for (const [from, to] of copies) {
  const source = path.join(root, from);
  if (!existsSync(source)) continue;
  mkdirSync(path.dirname(to), { recursive: true });
  cpSync(source, to, { recursive: true, force: true });
}

console.log('[standalone] Copied public, static, drizzle, and migration files.');
