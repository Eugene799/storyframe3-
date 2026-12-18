import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createSignedInlineMediaUrl,
  verifySignedInlineMediaUrl,
  decodeDataUriBinary,
} from './crypto-and-storage.ts';
import { getStudioBootstrapData } from './studio-repository.ts';
import { db } from '../db/index.ts';
import { sql } from 'drizzle-orm';

test('createSignedInlineMediaUrl & verifySignedInlineMediaUrl enforce HMAC integrity and column allowlist', () => {
  const signed = createSignedInlineMediaUrl({
    table: 'scenes',
    col: 'audio_clip_url',
    id: 42,
    uid: 'user-abc-123',
  });
  const parsed = new URL(signed, 'http://localhost:3000');

  assert.equal(parsed.pathname, '/api/studio/media');
  assert.equal(
    verifySignedInlineMediaUrl({
      table: parsed.searchParams.get('table') || '',
      col: parsed.searchParams.get('col') || '',
      id: parsed.searchParams.get('id') || '',
      uid: parsed.searchParams.get('uid') || '',
      exp: parsed.searchParams.get('exp') || '',
      sig: parsed.searchParams.get('sig') || '',
    }),
    true
  );

  // Tampering uid or column must fail verification
  assert.equal(
    verifySignedInlineMediaUrl({
      table: 'scenes',
      col: 'audio_clip_url',
      id: '42',
      uid: 'user-attacker',
      exp: parsed.searchParams.get('exp') || '',
      sig: parsed.searchParams.get('sig') || '',
    }),
    false
  );
  assert.equal(
    verifySignedInlineMediaUrl({
      table: 'profiles',
      col: 'email',
      id: '42',
      uid: 'user-abc-123',
      exp: parsed.searchParams.get('exp') || '',
      sig: parsed.searchParams.get('sig') || '',
    }),
    false
  );
});

test('decodeDataUriBinary decodes audio and image base64 URIs safely', () => {
  const sampleAudio = `data:audio/mpeg;base64,${Buffer.from('ID3-mock-mp3').toString('base64')}`;
  const decoded = decodeDataUriBinary(sampleAudio);
  assert.ok(decoded);
  assert.equal(decoded.mimeType, 'audio/mpeg');
  assert.equal(decoded.buffer.toString('utf8'), 'ID3-mock-mp3');
  assert.equal(decodeDataUriBinary('https://example.com/a.mp3'), null);
});

test('getStudioBootstrapData completes quickly on Cloud SQL and never embeds huge data: blobs', async () => {
  const heavyUserRes = await db.execute(
    sql`SELECT user_uid FROM assets GROUP BY user_uid ORDER BY SUM(octet_length(media_url)) DESC LIMIT 1`
  );
  const heavyUid = (heavyUserRes.rows[0] as { user_uid?: string } | undefined)?.user_uid;
  if (!heavyUid) return;

  const t0 = Date.now();
  const data = await getStudioBootstrapData(heavyUid);
  const elapsedMs = Date.now() - t0;

  assert.ok(elapsedMs < 10000, `Expected bootstrap under 10s, took ${elapsedMs}ms`);
  assert.ok(data.projects.length > 0);
  for (const sc of data.scenes) {
    assert.ok(!sc.imageUrl?.startsWith('data:'), 'Scene imageUrl should use signed URL instead of raw data: URI');
    assert.ok(!sc.audioClipUrl?.startsWith('data:'), 'Scene audioClipUrl should use signed URL instead of raw data: URI');
  }
  for (const asset of data.assets) {
    assert.ok(!asset.mediaUrl.startsWith('data:'), 'Asset mediaUrl should use signed URL instead of raw data: URI');
  }
});
