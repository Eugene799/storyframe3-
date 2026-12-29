import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildCloudflareRendererAuthHeaders,
  verifyCloudflareRendererSignature,
} from './cloudflare-renderer-auth.ts';

const secret = 'storyframe-renderer-test-secret-32-bytes-minimum';
const nowMs = 1_798_500_000_000;

test('renderer HMAC signs method, path, query, timestamp, and exact body bytes', () => {
  const url = 'https://renderer.example/enqueue?source=storyframe';
  const body = JSON.stringify({ projectId: 'p1', jobId: 'j1', sourceUrl: 'https://example.invalid/a.mp4' });
  const headers = buildCloudflareRendererAuthHeaders({ method: 'POST', url, secret, body, nowMs });
  assert.equal(
    verifyCloudflareRendererSignature({
      method: 'POST', url, secret, timestamp: headers['x-storyframe-timestamp'],
      signature: headers['x-storyframe-signature'], body, nowMs,
    }),
    true,
  );
  assert.equal(
    verifyCloudflareRendererSignature({
      method: 'POST', url, secret, timestamp: headers['x-storyframe-timestamp'],
      signature: headers['x-storyframe-signature'], body: body + ' ', nowMs,
    }),
    false,
  );
  assert.equal(
    verifyCloudflareRendererSignature({
      method: 'GET', url, secret, timestamp: headers['x-storyframe-timestamp'],
      signature: headers['x-storyframe-signature'], body, nowMs,
    }),
    false,
  );
});

test('renderer HMAC rejects expired timestamps, malformed signatures, and weak secrets', () => {
  const url = 'https://renderer.example/status?projectId=p1&jobId=j1';
  const headers = buildCloudflareRendererAuthHeaders({ method: 'GET', url, secret, nowMs });
  assert.equal(
    verifyCloudflareRendererSignature({
      method: 'GET', url, secret, timestamp: headers['x-storyframe-timestamp'],
      signature: headers['x-storyframe-signature'], nowMs: nowMs + 301_000,
    }),
    false,
  );
  assert.equal(
    verifyCloudflareRendererSignature({
      method: 'GET', url, secret, timestamp: headers['x-storyframe-timestamp'],
      signature: 'bad', nowMs,
    }),
    false,
  );
  assert.throws(
    () => buildCloudflareRendererAuthHeaders({ method: 'GET', url, secret: 'short', nowMs }),
    /at least 32 bytes/,
  );
});
