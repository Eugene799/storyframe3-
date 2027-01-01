import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createSafeExternalDnsLookup,
  readResponseBodyWithLimit,
  validateSafeExternalUrl,
} from '../../cloudflare/renderer-poc/container/compiler/safe-url.ts';

test('Cloudflare renderer URL validation blocks private IPv4, IPv6, metadata, and local hosts', () => {
  const blocked = [
    'http://127.0.0.1/',
    'http://10.0.0.1/',
    'http://172.16.0.1/',
    'http://192.168.1.1/',
    'http://192.88.99.1/',
    'http://169.254.169.254/',
    'http://localhost./',
    'http://service.localhost/',
    'http://[::]/',
    'http://[::1]/',
    'http://[fc00::1]/',
    'http://[fd12:3456::1]/',
    'http://[fe80::1]/',
    'http://[ff02::1]/',
    'http://[2001:db8::1]/',
    'http://[2001:2::1]/',
    'http://[2001:10::1]/',
    'http://[2001:20::1]/',
    'http://[64:ff9b::a00:1]/',
    'http://[64:ff9b:1::a00:1]/',
    'http://[100::1]/',
    'http://[3fff::1]/',
    'http://[5f00::1]/',
    'http://[2001:0::1]/',
    'http://[2002::1]/',
    'http://[::ffff:127.0.0.1]/',
    'http://[::ffff:10.0.0.1]/',
    'http://[::10.0.0.1]/',
    'http://[::ffff:169.254.169.254]/',
  ];

  for (const url of blocked) {
    assert.equal(validateSafeExternalUrl(url).valid, false, url);
  }
  assert.equal(validateSafeExternalUrl('https://example.com/media.mp4').valid, true);
  assert.equal(validateSafeExternalUrl('https://192.0.1.1/media.mp4').valid, true);
  assert.equal(validateSafeExternalUrl('https://[2606:4700:4700::1111]/media.mp4').valid, true);
  assert.equal(validateSafeExternalUrl('https://[::ffff:8.8.8.8]/media.mp4').valid, true);
  assert.equal(validateSafeExternalUrl('https://[::8.8.8.8]/media.mp4').valid, true);
});

test('Cloudflare renderer bounded response reader rejects oversized streamed media', async () => {
  const response = new Response(new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode('abc'));
      controller.enqueue(new TextEncoder().encode('de'));
      controller.close();
    },
  }));
  assert.equal(await readResponseBodyWithLimit(response, 4), null);
  const small = await readResponseBodyWithLimit(new Response('safe'), 8);
  assert.equal(small?.toString('utf8'), 'safe');
});

test('Cloudflare renderer DNS lookup rejects mixed public and private answers', async () => {
  const lookup = createSafeExternalDnsLookup((_hostname, _options, callback) => {
    callback(null, [
      { address: '1.1.1.1', family: 4 },
      { address: '192.168.1.1', family: 4 },
    ]);
  });
  await new Promise<void>((resolve) => {
    lookup('rebind.example', {}, (error) => {
      assert.equal(error?.code, 'EACCES');
      resolve();
    });
  });
});
