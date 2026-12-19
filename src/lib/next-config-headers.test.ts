import test from 'node:test';
import assert from 'node:assert/strict';
import { getPathMatch } from 'next/dist/shared/lib/router/utils/path-match.js';
import nextConfig from '../../next.config.ts';

async function cacheControlFor(pathname: string): Promise<string | null> {
  const rules = (await nextConfig.headers?.()) || [];
  const headers = rules
    .filter((rule) => getPathMatch(rule.source)(pathname) !== false)
    .flatMap((rule) => rule.headers);

  return headers.find((header) => header.key.toLowerCase() === 'cache-control')?.value || null;
}

test('next.config headers keep HTML and API fresh but cache hashed static assets', async () => {
  for (const pathname of ['/', '/privacy', '/auth/youtube/callback', '/api/health', '/api/auth/youtube/url']) {
    assert.equal(
      await cacheControlFor(pathname),
      'no-store, max-age=0',
      `Expected no-store for ${pathname}`
    );
  }

  for (const pathname of [
    '/_next/static/chunks/app/page-a1b2c3d4e5f6.js',
    '/_next/static/css/a1b2c3d4e5f6.css',
  ]) {
    assert.equal(
      await cacheControlFor(pathname),
      'public, max-age=31536000, immutable',
      `Expected immutable caching for ${pathname}`
    );
  }
});
