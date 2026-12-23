import { closeSync, existsSync, openSync, readSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

// Fails when the app source or the Next.js build output points at Google Fonts.
// Fonts must stay self-hosted under app/fonts so the build needs no network access.

const args = process.argv.slice(2);
const requireBuild = args.includes('--require-build');
const rootArg = args.find((arg) => !arg.startsWith('--'));
const root = path.resolve(rootArg ?? process.cwd());
const buildDir = path.join(root, '.next');
const checkerFile = path.join(root, 'scripts', 'check-no-google-fonts.mjs');

const FORBIDDEN = [
  { label: 'Google Fonts stylesheet URL', pattern: /fonts\\?\.googleapis\\?\.com/i },
  { label: 'Google Fonts file host', pattern: /fonts\\?\.gstatic\\?\.com/i },
  { label: 'next/font/google import', pattern: /(?:@next|next)\/font\/google\b/i },
];

const SOURCE_SKIP_DIRS = new Set([
  '.git',
  'node_modules',
  '.next',
  'coverage',
  'test-results',
  'playwright-report',
  'blob-report',
  '.turbo',
]);

const BUILD_SKIP_DIRS = new Set(['node_modules']);

const BINARY_EXTENSIONS = new Set([
  '.woff',
  '.woff2',
  '.ttf',
  '.otf',
  '.eot',
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.avif',
  '.ico',
  '.pdf',
  '.zip',
  '.gz',
  '.xz',
  '.tar',
  '.mp4',
  '.mp3',
  '.wav',
  '.mov',
  '.webm',
  '.wasm',
]);

function walk(dir, files, skipDir) {
  const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name)
  );
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!skipDir(fullPath, entry.name)) {
        walk(fullPath, files, skipDir);
      }
    } else if (entry.isFile()) {
      files.push(fullPath);
    }
  }
  return files;
}

function isTextFile(file) {
  if (BINARY_EXTENSIONS.has(path.extname(file).toLowerCase())) {
    return false;
  }
  const fd = openSync(file, 'r');
  try {
    const buffer = Buffer.alloc(8192);
    const bytesRead = readSync(fd, buffer, 0, buffer.length, 0);
    for (let index = 0; index < bytesRead; index += 1) {
      if (buffer[index] === 0) {
        return false;
      }
    }
    return true;
  } finally {
    closeSync(fd);
  }
}

function scanFiles(files, baseDir) {
  const hits = [];
  for (const file of files) {
    if (!isTextFile(file)) continue;
    let text;
    try {
      text = readFileSync(file, 'utf8');
    } catch {
      continue;
    }
    const lines = text.split(/\r?\n/);
    for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
      const line = lines[lineIndex];
      for (const { label, pattern } of FORBIDDEN) {
        const match = pattern.exec(line);
        if (!match) continue;
        const start = Math.max(0, match.index - 60);
        const end = Math.min(line.length, match.index + match[0].length + 100);
        const context = `${start > 0 ? '...' : ''}${line.slice(start, end).trim()}${end < line.length ? '...' : ''}`;
        hits.push({
          file: path.relative(baseDir, file),
          line: lineIndex + 1,
          label,
          context,
        });
      }
    }
  }
  return hits;
}

const sourceFiles = walk(
  root,
  [],
  (fullPath, name) => SOURCE_SKIP_DIRS.has(name) || fullPath === checkerFile
).filter((file) => file !== checkerFile);

const buildExists = existsSync(buildDir);
if (requireBuild && !buildExists) {
  console.error('Error: build output (.next) not found. Run "npm run build" before this check.');
  process.exit(1);
}

const buildFiles = buildExists
  ? walk(buildDir, [], (fullPath, name) => {
      if (BUILD_SKIP_DIRS.has(name)) return true;
      // The webpack cache and standalone node_modules hold framework internals, not app output.
      return path.relative(buildDir, fullPath).split(path.sep)[0] === 'cache';
    }).filter((file) => {
      // Next.js file traces always list its own @next/font/google loader path, even when unused.
      return !file.endsWith('.nft.json');
    })
  : [];

const sourceHits = scanFiles(sourceFiles, root);
const buildHits = scanFiles(buildFiles, root);
const allHits = [...sourceHits, ...buildHits];

if (allHits.length > 0) {
  console.error('Google Fonts references found. Fonts must come from local files in app/fonts.');
  for (const hit of allHits) {
    console.error(`  ${hit.file}:${hit.line}: [${hit.label}] ${hit.context}`);
  }
  console.error(
    `Error: found ${allHits.length} Google Fonts reference(s). Remove them so the build does not depend on the Google Fonts network.`
  );
  process.exit(1);
}

console.log(
  `Google Fonts check passed: scanned ${sourceFiles.length} source files and ${buildFiles.length} build output files` +
    (buildExists ? '.' : ' (no build output found, skipped).')
);
