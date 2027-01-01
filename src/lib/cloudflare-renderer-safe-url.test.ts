import assert from 'node:assert/strict';
import test from 'node:test';
import { validateSafeExternalUrl } from '../../cloudflare/renderer-poc/container/compiler/safe-url.ts';

test('Cloudflare renderer URL validation rejects private and special-use IPv6 addresses', () => {
  const blocked = [
    'http://[::]/media.mp4',
    'http://[::1]/media.mp4',
    'http://[fc00::1]/media.mp4',
    'http://[fd12:3456::1]/media.mp4',
    'http://[fe80::1]/media.mp4',
    'http://[ff02::1]/media.mp4',
    'http://[2001:db8::1]/media.mp4',
    'http://[2001:0::1]/media.mp4',
    'http://[2002::1]/media.mp4',
    'http://[::ffff:127.0.0.1]/media.mp4',
    'http://[::ffff:10.0.0.1]/media.mp4',
    'http://[::ffff:169.254.169.254]/media.mp4',
  ];
  for (const url of blocked) {
    assert.equal(validateSafeExternalUrl(url).valid, false, url);
  }
});

test('Cloudflare renderer URL validation permits ordinary public IPv6 addresses', () => {
  assert.equal(validateSafeExternalUrl('https://[2606:4700:4700::1111]/media.mp4').valid, true);
  assert.equal(validateSafeExternalUrl('https://[::ffff:8.8.8.8]/media.mp4').valid, true);
});
