import assert from 'node:assert/strict';
import test from 'node:test';
import {
  decodeDataUriImage,
  MAX_SCENE_IMAGE_DATA_URI_BYTES,
  readResponseBodyWithLimit,
  validateSafeExternalUrl,
} from './crypto-and-storage.ts';

test('external URL validation rejects private, loopback, link-local, and special-use addresses', () => {
  const blocked = [
    'http://127.0.0.1/',
    'http://10.0.0.8/',
    'http://172.16.0.1/',
    'http://192.168.1.10/',
    'http://169.254.169.254/',
    'http://100.64.0.1/',
    'http://198.51.100.12/',
    'http://localhost./',
    'http://service.localhost/',
    'http://[::1]/',
    'http://[fc00::1]/',
    'http://[fd12::1]/',
    'http://[fe80::1]/',
    'http://[ff02::1]/',
    'http://[::ffff:127.0.0.1]/',
    'http://[2001:db8::1]/',
    'http://[2001:2::1]/',
    'http://[2001:10::1]/',
    'http://[2001:20::1]/',
    'http://[64:ff9b::a00:1]/',
    'http://[64:ff9b:1::a00:1]/',
    'http://[100::1]/',
    'http://[3fff::1]/',
    'http://[5f00::1]/',
  ];

  for (const url of blocked) {
    assert.equal(validateSafeExternalUrl(url).valid, false, url);
  }

  assert.equal(validateSafeExternalUrl('https://example.com/video.mp4').valid, true);
  assert.equal(validateSafeExternalUrl('https://8.8.8.8/image.png').valid, true);
});

test('external URL validation rejects embedded credentials and custom ports', () => {
  assert.equal(validateSafeExternalUrl('https://user:pass@example.com/video.mp4').valid, false);
  assert.equal(validateSafeExternalUrl('https://example.com:8443/video.mp4').valid, false);
});

test('bounded response reader rejects a streamed body after the configured byte limit', async () => {
  const response = new Response(new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode('abc'));
      controller.enqueue(new TextEncoder().encode('de'));
      controller.close();
    },
  }));

  assert.equal(await readResponseBodyWithLimit(response, 4), null);
});

test('bounded response reader returns bytes for a response within its byte limit', async () => {
  const response = new Response('safe image bytes');
  const result = await readResponseBodyWithLimit(response, 64);
  assert.equal(result?.toString('utf8'), 'safe image bytes');
});

test('bounded response reader rejects an oversized declared Content-Length before reading', async () => {
  const response = new Response('small body', {
    headers: { 'content-length': '100' },
  });
  assert.equal(await readResponseBodyWithLimit(response, 10), null);
});

test('safe DNS lookup rejects mixed public and private DNS answers', async () => {
  const { createSafeExternalDnsLookup } = await import('./crypto-and-storage.ts');
  const lookup = createSafeExternalDnsLookup((_hostname, _options, callback) => {
    callback(null, [
      { address: '8.8.8.8', family: 4 },
      { address: '10.0.0.8', family: 4 },
    ]);
  });
  await new Promise<void>((resolve) => {
    lookup('rebind.example', {}, (error) => {
      assert.equal(error?.code, 'EACCES');
      resolve();
    });
  });
});

test('safe DNS lookup returns only the addresses validated for the connection', async () => {
  const { createSafeExternalDnsLookup } = await import('./crypto-and-storage.ts');
  const lookup = createSafeExternalDnsLookup((_hostname, _options, callback) => {
    callback(null, [
      { address: '8.8.8.8', family: 4 },
      { address: '1.1.1.1', family: 4 },
    ]);
  });
  await new Promise<void>((resolve, reject) => {
    lookup('public.example', { all: true }, (error, addresses) => {
      if (error) return reject(error);
      assert.deepEqual(addresses, [
        { address: '8.8.8.8', family: 4 },
        { address: '1.1.1.1', family: 4 },
      ]);
      resolve();
    });
  });
});

test('data URI image decoding accepts bounded valid images', () => {
  const decoded = decodeDataUriImage('data:image/png;base64,aGVsbG8=');
  assert.equal(decoded?.mimeType, 'image/png');
  assert.equal(decoded?.buffer.toString('utf8'), 'hello');
});

test('data URI image decoding rejects payloads above the decoded byte limit', () => {
  const oversized = Buffer.alloc(MAX_SCENE_IMAGE_DATA_URI_BYTES + 1).toString('base64');
  assert.equal(decodeDataUriImage(`data:image/png;base64,${oversized}`), null);
});

test('data URI image decoding rejects encoded input above the pre-decode limit', () => {
  const oversized = 'A'.repeat(Math.ceil(MAX_SCENE_IMAGE_DATA_URI_BYTES / 3) * 4 + 129);
  assert.equal(decodeDataUriImage(`data:image/png;base64,${oversized}`), null);
});
