import assert from 'node:assert/strict';
import test from 'node:test';
import { isCloudflareMasterRenderEnabled } from './cloudflare-master-render.ts';

const keys = [
  'CLOUDFLARE_MASTER_RENDER_ENABLED',
  'CLOUDFLARE_RENDERER_HMAC_SECRET',
  'CLOUDFLARE_ACCOUNT_ID',
  'R2_ACCOUNT_ID',
  'CLOUDFLARE_R2_BUCKET_NAME',
  'R2_BUCKET_NAME',
] as const;

function withRendererEnv(values: Record<string, string | undefined>, run: () => void) {
  const previous = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
  try {
    for (const key of keys) {
      const value = values[key];
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    run();
  } finally {
    for (const key of keys) {
      const value = previous[key];
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

test('Cloudflare master rendering is disabled by default', () => {
  withRendererEnv(
    {
      CLOUDFLARE_RENDERER_HMAC_SECRET: 'x'.repeat(48),
      CLOUDFLARE_ACCOUNT_ID: 'account-id',
      CLOUDFLARE_R2_BUCKET_NAME: 'story-frames',
    },
    () => assert.equal(isCloudflareMasterRenderEnabled(), false)
  );
});

test('Cloudflare master rendering requires the dedicated secret, account, and story-frames bucket', () => {
  withRendererEnv(
    {
      CLOUDFLARE_MASTER_RENDER_ENABLED: 'true',
      CLOUDFLARE_RENDERER_HMAC_SECRET: 'too-short',
      CLOUDFLARE_ACCOUNT_ID: 'account-id',
      CLOUDFLARE_R2_BUCKET_NAME: 'story-frames',
    },
    () => assert.equal(isCloudflareMasterRenderEnabled(), false)
  );
  withRendererEnv(
    {
      CLOUDFLARE_MASTER_RENDER_ENABLED: 'true',
      CLOUDFLARE_RENDERER_HMAC_SECRET: 'x'.repeat(48),
      CLOUDFLARE_ACCOUNT_ID: 'account-id',
      CLOUDFLARE_R2_BUCKET_NAME: 'different-bucket',
    },
    () => assert.equal(isCloudflareMasterRenderEnabled(), false)
  );
});

test('Cloudflare master rendering enables only with explicit opt-in and valid prerequisites', () => {
  withRendererEnv(
    {
      CLOUDFLARE_MASTER_RENDER_ENABLED: 'true',
      CLOUDFLARE_RENDERER_HMAC_SECRET: 'x'.repeat(48),
      CLOUDFLARE_ACCOUNT_ID: 'account-id',
      CLOUDFLARE_R2_BUCKET_NAME: 'story-frames',
    },
    () => assert.equal(isCloudflareMasterRenderEnabled(), true)
  );
});
