import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
} from '@aws-sdk/client-s3';
import {
  downloadAndStoreExternalVideoToR2,
  renewStoredMediaUrl,
  signedMediaUrlReferencesObjectKey,
} from './crypto-and-storage.ts';
import {
  CloudflareR2StorageAdapter,
  R2_MAX_SIGNED_TTL_SEC,
  R2_MIN_SIGNED_TTL_SEC,
  R2StorageError,
  clampSignedUrlTtl,
  normalizeAndValidateObjectKey,
  resolveConfinedVaultPath,
  verifyLocalSignedUrl,
  type R2ConfigSnapshot,
} from './r2-storage.ts';

test('downloadAndStoreExternalVideoToR2 returns verified storage metadata and rejects failed downloads', async () => {
  const objectKey = `projects/test-${randomUUID()}/clip.mp4`;
  const filePath = resolveConfinedVaultPath(objectKey);
  const previousFetch = globalThis.fetch;
  const previousNodeEnv = Object.getOwnPropertyDescriptor(process.env, 'NODE_ENV');
  Object.defineProperty(process.env, 'NODE_ENV', {
    configurable: true,
    enumerable: true,
    value: 'test',
    writable: true,
  });

  try {
    const clipBytes = Buffer.alloc(2048, 1);
    globalThis.fetch = async () =>
      new Response(clipBytes, {
        status: 200,
        headers: {
          'content-type': 'video/mp4',
          'content-length': String(clipBytes.byteLength),
        },
      });

    const stored = await downloadAndStoreExternalVideoToR2({
      sourceUrl: 'https://example.com/clip.mp4',
      objectKey,
    });

    assert.equal(stored.objectKey, objectKey);
    assert.equal(stored.sizeBytes, clipBytes.byteLength);
    assert.equal(stored.storageProvider, 'local_signed');
    assert.match(stored.signedUrl, /^\/api\/storage\/signed\?/);

    globalThis.fetch = async () =>
      new Response('upstream unavailable', {
        status: 503,
        headers: { 'content-type': 'text/plain' },
      });

    await assert.rejects(
      downloadAndStoreExternalVideoToR2({
        sourceUrl: 'https://example.com/unavailable.mp4',
        objectKey: `${objectKey}.failed`,
      }),
      /External video download failed with HTTP 503/
    );
  } finally {
    globalThis.fetch = previousFetch;
    if (previousNodeEnv) {
      Object.defineProperty(process.env, 'NODE_ENV', previousNodeEnv);
    } else {
      Reflect.deleteProperty(process.env, 'NODE_ENV');
    }
    await fs.rm(filePath, { force: true });
    await fs.rm(path.dirname(filePath), { recursive: true, force: true });
  }
});

test('renewStoredMediaUrl signs the durable object key and distinguishes external media URLs', async () => {
  const objectKey = `projects/test-${randomUUID()}/clip.mp4`;
  const signedUrl = await renewStoredMediaUrl({
    objectKey,
    storageProvider: 'local_signed',
    contentType: 'video/mp4',
  });
  const parsedUrl = new URL(signedUrl, 'http://localhost');

  assert.equal(parsedUrl.pathname, '/api/storage/signed');
  assert.equal(parsedUrl.searchParams.get('key'), objectKey);
  assert.equal(parsedUrl.searchParams.get('op'), 'get');
  const expiresAt = Number(parsedUrl.searchParams.get('exp'));
  assert.ok(expiresAt - Date.now() > 6 * 24 * 60 * 60 * 1000);
  assert.equal(
    verifyLocalSignedUrl(
      objectKey,
      'get',
      parsedUrl.searchParams.get('exp') || '',
      parsedUrl.searchParams.get('sig') || ''
    ),
    true
  );
  assert.equal(signedMediaUrlReferencesObjectKey(signedUrl, objectKey), true);
  assert.equal(
    signedMediaUrlReferencesObjectKey('https://provider.example/temporary-clip.mp4', objectKey),
    false
  );
});

test('normalizeAndValidateObjectKey blocks path traversal, leading slash, backslashes, and control characters', () => {
  assert.equal(normalizeAndValidateObjectKey('projects/42/render.mp4'), 'projects/42/render.mp4');
  assert.equal(normalizeAndValidateObjectKey('projects//42/render.mp4'), 'projects/42/render.mp4');

  assert.throws(() => normalizeAndValidateObjectKey(''), R2StorageError);
  assert.throws(() => normalizeAndValidateObjectKey('../secret.mp4'), R2StorageError);
  assert.throws(() => normalizeAndValidateObjectKey('projects/1/../../etc/passwd'), R2StorageError);
  assert.throws(() => normalizeAndValidateObjectKey('/projects/1/render.mp4'), R2StorageError);
  assert.throws(() => normalizeAndValidateObjectKey('projects\\1\\render.mp4'), R2StorageError);
  assert.throws(() => normalizeAndValidateObjectKey('projects/1/bad\x00name.mp4'), R2StorageError);
});

test('clampSignedUrlTtl enforces [60s, 604800s] bounds and sensible default', () => {
  assert.equal(clampSignedUrlTtl(undefined), 3600);
  assert.equal(clampSignedUrlTtl(10), R2_MIN_SIGNED_TTL_SEC);
  assert.equal(clampSignedUrlTtl(9999999), R2_MAX_SIGNED_TTL_SEC);
  assert.equal(clampSignedUrlTtl(900), 900);
});

test('CloudflareR2StorageAdapter uses R2 S3 client + presigner, caches client, and invalidates on config change', async () => {
  const tmpVault = await fs.mkdtemp(path.join(os.tmpdir(), 'r2-adapter-test-'));
  try {
    const store = new Map<string, { body: Buffer; contentType: string; etag: string }>();
    let clientCreates = 0;

    let currentConfig: R2ConfigSnapshot = {
      configured: true,
      endpoint: 'https://acct123.r2.cloudflarestorage.com',
      accessKeyId: 'ak_1',
      secretAccessKey: 'sk_1',
      bucketName: 'storyframe-edge',
      publicUrl: 'https://cdn.storyframe.studio',
    };

    const adapter = new CloudflareR2StorageAdapter({
      vaultRoot: tmpVault,
      configProvider: () => currentConfig,
      s3ClientFactory: () => {
        clientCreates += 1;
        return {
          async send(command: unknown) {
            if (command instanceof PutObjectCommand) {
              const key = command.input.Key!;
              const source = command.input.Body;
              let body: Buffer;
              if (Buffer.isBuffer(source)) {
                body = source;
              } else if (typeof source === 'string') {
                body = Buffer.from(source);
              } else if (source && typeof (source as AsyncIterable<Uint8Array>)[Symbol.asyncIterator] === 'function') {
                const chunks: Buffer[] = [];
                for await (const chunk of source as AsyncIterable<Uint8Array>) chunks.push(Buffer.from(chunk));
                body = Buffer.concat(chunks);
              } else {
                body = Buffer.from(String(source || ''));
              }
              const etag = `"etag-${key}"`;
              store.set(key, {
                body,
                contentType: command.input.ContentType || 'application/octet-stream',
                etag,
              });
              return { ETag: etag };
            }
            if (command instanceof GetObjectCommand) {
              const entry = store.get(command.input.Key!);
              if (!entry) throw new Error('NoSuchKey');
              return {
                Body: entry.body,
                ContentType: entry.contentType,
                ETag: entry.etag,
              };
            }
            if (command instanceof HeadObjectCommand) {
              const entry = store.get(command.input.Key!);
              if (!entry) throw new Error('NotFound');
              return {
                ContentLength: entry.body.byteLength,
                ContentType: entry.contentType,
                ETag: entry.etag,
                LastModified: new Date('2026-01-01T00:00:00.000Z'),
              };
            }
            if (command instanceof DeleteObjectCommand) {
              store.delete(command.input.Key!);
              return {};
            }
            if (command instanceof ListObjectsV2Command) {
              const prefix = command.input.Prefix || '';
              const Contents = Array.from(store.entries())
                .filter(([k]) => !prefix || k.startsWith(prefix))
                .map(([k, v]) => ({
                  Key: k,
                  Size: v.body.byteLength,
                  ETag: v.etag,
                  LastModified: new Date('2026-01-01T00:00:00.000Z'),
                }));
              return { Contents };
            }
            throw new Error('Unexpected command');
          },
        };
      },
      presigner: async (_client, command, opts) => {
        const input = (command as PutObjectCommand | GetObjectCommand).input;
        const op = command instanceof PutObjectCommand ? 'put' : 'get';
        return `https://acct123.r2.cloudflarestorage.com/${input.Bucket}/${input.Key}?op=${op}&X-Amz-Expires=${opts.expiresIn}`;
      },
    });

    assert.equal(adapter.isConfigured(), true);
    assert.equal(
      adapter.getPublicUrl('projects/7/scene 1.mp4'),
      'https://cdn.storyframe.studio/projects/7/scene%201.mp4'
    );

    const putSigned = await adapter.generateSignedUrl({
      objectKey: 'projects/7/master.mp4',
      operation: 'put',
      contentType: 'video/mp4',
      expiresInSec: 15, // should clamp up to 60
    });
    assert.equal(putSigned.storageProvider, 'cloudflare_r2');
    assert.equal(putSigned.expiresInSec, 60);
    assert.ok(putSigned.signedUrl.includes('op=put'));
    assert.ok(putSigned.signedUrl.includes('X-Amz-Expires=60'));

    const putRes = await adapter.putObject({
      objectKey: 'projects/7/master.mp4',
      body: Buffer.from('mp4-binary-payload'),
      contentType: 'video/mp4',
    });
    assert.equal(putRes.uploadedToR2, true);
    assert.equal(putRes.storageProvider, 'cloudflare_r2');
    assert.equal(putRes.bucketName, 'storyframe-edge');
    assert.equal(putRes.etag, '"etag-projects/7/master.mp4"');
    assert.equal(putRes.publicUrl, 'https://cdn.storyframe.studio/projects/7/master.mp4');

    const streamedFile = path.join(tmpVault, 'streamed-master.mp4');
    const streamedPayload = Buffer.alloc(64 * 1024, 0x5a);
    await fs.writeFile(streamedFile, streamedPayload);
    const streamedPut = await adapter.putFileObject({
      objectKey: 'projects/7/streamed-master.mp4',
      filePath: streamedFile,
      sizeBytes: streamedPayload.byteLength,
      contentType: 'video/mp4',
    });
    assert.equal(streamedPut.uploadedToR2, true);
    assert.equal(streamedPut.sizeBytes, streamedPayload.byteLength);
    assert.equal(store.get('projects/7/streamed-master.mp4')?.body.byteLength, streamedPayload.byteLength);

    const headRes = await adapter.headObject('projects/7/master.mp4');
    assert.equal(headRes.exists, true);
    assert.equal(headRes.source, 'cloudflare_r2');
    assert.equal(headRes.sizeBytes, 18);

    const getRes = await adapter.getObject('projects/7/master.mp4');
    assert.ok(getRes);
    assert.equal(getRes.source, 'cloudflare_r2');
    assert.equal(getRes.buffer.toString('utf8'), 'mp4-binary-payload');

    const listed = await adapter.listObjects({ prefix: 'projects/7/' });
    assert.equal(listed.length, 2);
    assert.deepEqual(listed.map((item) => item.key).sort(), [
      'projects/7/master.mp4',
      'projects/7/streamed-master.mp4',
    ]);

    assert.equal(clientCreates, 1, 'S3Client should be cached across calls with identical config');

    // Rotate credentials and verify cached client invalidates cleanly
    currentConfig = { ...currentConfig, secretAccessKey: 'sk_rotated' };
    await adapter.headObject('projects/7/master.mp4');
    assert.equal(clientCreates, 2, 'S3Client should recreate cleanly when config fingerprint changes');

    const delRes = await adapter.deleteObject('projects/7/master.mp4');
    assert.equal(delRes.deletedR2, true);
    assert.equal((await adapter.headObject('projects/7/master.mp4')).exists, false);
  } finally {
    await fs.rm(tmpVault, { recursive: true, force: true });
  }
});

test('getObject enforces its byte limit before buffering local and R2 objects', async () => {
  const tmpVault = await fs.mkdtemp(path.join(os.tmpdir(), 'r2-read-limit-test-'));
  try {
    const localKey = 'projects/limit/local.mp4';
    const localPath = resolveConfinedVaultPath(localKey, tmpVault);
    await fs.mkdir(path.dirname(localPath), { recursive: true });
    await fs.writeFile(localPath, Buffer.alloc(8, 0x41));

    const localAdapter = new CloudflareR2StorageAdapter({
      vaultRoot: tmpVault,
      configProvider: () => ({ configured: false, bucketName: 'storyframe-edge' }),
    });
    await assert.rejects(
      localAdapter.getObject(localKey, 4),
      (error: unknown) => error instanceof R2StorageError &&
        error.code === 'R2_OBJECT_TOO_LARGE' && error.statusCode === 413
    );

    const r2Adapter = new CloudflareR2StorageAdapter({
      vaultRoot: path.join(tmpVault, 'empty-vault'),
      configProvider: () => ({
        configured: true,
        endpoint: 'https://acct123.r2.cloudflarestorage.com',
        accessKeyId: 'ak',
        secretAccessKey: 'sk',
        bucketName: 'storyframe-edge',
      }),
      s3ClientFactory: () => ({
        async send(command: unknown) {
          assert.ok(command instanceof GetObjectCommand);
          return {
            Body: Buffer.alloc(8, 0x42),
            ContentLength: 8,
            ContentType: 'video/mp4',
          };
        },
      }),
    });
    await assert.rejects(
      r2Adapter.getObject('projects/limit/r2.mp4', 4),
      (error: unknown) => error instanceof R2StorageError &&
        error.code === 'R2_OBJECT_TOO_LARGE' && error.statusCode === 413
    );
  } finally {
    await fs.rm(tmpVault, { recursive: true, force: true });
  }
});

test('getObject enforces its byte limit while consuming an R2 stream without ContentLength', async () => {
  const tmpVault = await fs.mkdtemp(path.join(os.tmpdir(), 'r2-stream-limit-test-'));
  try {
    const r2Adapter = new CloudflareR2StorageAdapter({
      vaultRoot: tmpVault,
      configProvider: () => ({
        configured: true,
        endpoint: 'https://acct123.r2.cloudflarestorage.com',
        accessKeyId: 'ak',
        secretAccessKey: 'sk',
        bucketName: 'storyframe-edge',
      }),
      s3ClientFactory: () => ({
        async send(command: unknown) {
          assert.ok(command instanceof GetObjectCommand);
          return {
            Body: (async function* () {
              yield Buffer.alloc(3, 0x43);
              yield Buffer.alloc(3, 0x44);
            })(),
          };
        },
      }),
    });

    await assert.rejects(
      r2Adapter.getObject('projects/limit/stream.mp4', 4),
      (error: unknown) => error instanceof R2StorageError &&
        error.code === 'R2_OBJECT_TOO_LARGE' && error.statusCode === 413
    );
  } finally {
    await fs.rm(tmpVault, { recursive: true, force: true });
  }
});

test('production video uploads require verified durable Cloudflare R2 storage', async () => {
  const previousNodeEnv = process.env.NODE_ENV;
  Reflect.set(process.env, 'NODE_ENV', 'production');
  try {
    const unconfigured = new CloudflareR2StorageAdapter({
      configProvider: () => ({
        configured: false,
        bucketName: 'storyframe-edge',
      }),
    });
    await assert.rejects(
      unconfigured.putObject({
        objectKey: 'projects/42/master.mp4',
        body: Buffer.from('mp4-binary-payload'),
        contentType: 'video/mp4',
      }),
      (error: unknown) => error instanceof R2StorageError && error.code === 'R2_VIDEO_STORAGE_REQUIRED'
    );

    const unavailable = new CloudflareR2StorageAdapter({
      configProvider: () => ({
        configured: true,
        endpoint: 'https://broken.r2.cloudflarestorage.com',
        accessKeyId: 'ak',
        secretAccessKey: 'sk',
        bucketName: 'broken-bucket',
      }),
      s3ClientFactory: () => ({
        async send() {
          throw new Error('ECONNRESET upstream R2 outage');
        },
      }),
    });
    await assert.rejects(
      unavailable.putObject({
        objectKey: 'projects/42/master.mp4',
        body: Buffer.from('mp4-binary-payload'),
        contentType: 'video/mp4',
      }),
      (error: unknown) => error instanceof R2StorageError && error.code === 'R2_PUT_FAILED'
    );
  } finally {
    if (previousNodeEnv === undefined) Reflect.deleteProperty(process.env, 'NODE_ENV');
    else Reflect.set(process.env, 'NODE_ENV', previousNodeEnv);
  }
});

test('CloudflareR2StorageAdapter falls back transparently to confined local HMAC vault when R2 errors or is unconfigured', async () => {
  const tmpVault = await fs.mkdtemp(path.join(os.tmpdir(), 'r2-fallback-test-'));
  try {
    const adapter = new CloudflareR2StorageAdapter({
      vaultRoot: tmpVault,
      configProvider: () => ({
        configured: true,
        endpoint: 'https://broken.r2.cloudflarestorage.com',
        accessKeyId: 'ak',
        secretAccessKey: 'sk',
        bucketName: 'broken-bucket',
      }),
      s3ClientFactory: () => ({
        async send() {
          throw new Error('ECONNRESET upstream R2 outage');
        },
      }),
      presigner: async () => 'https://should-not-be-used',
    });

    const upload = await adapter.putObject({
      objectKey: 'vault/user_1/clip.mp4',
      body: Buffer.from('local-fallback-bytes'),
      contentType: 'video/mp4',
      expiresInSec: 1200,
    });
    assert.equal(upload.uploadedToR2, false);
    assert.equal(upload.storageProvider, 'local_signed');
    assert.ok(upload.signedUrl.startsWith('/api/storage/signed?'));

    const parsed = new URL(`http://localhost:3000${upload.signedUrl}`);
    assert.equal(
      verifyLocalSignedUrl(
        parsed.searchParams.get('key') || '',
        parsed.searchParams.get('op') || '',
        parsed.searchParams.get('exp') || '',
        parsed.searchParams.get('sig') || ''
      ),
      true
    );

    const head = await adapter.headObject('vault/user_1/clip.mp4');
    assert.equal(head.exists, true);
    assert.equal(head.source, 'local_vault');
    assert.equal(head.sizeBytes, 20);

    const listed = await adapter.listObjects({ prefix: 'vault/user_1/' });
    assert.equal(listed.length, 1);
    assert.equal(listed[0].source, 'local_vault');

    const del = await adapter.deleteObject('vault/user_1/clip.mp4');
    assert.equal(del.deletedLocal, true);
    assert.equal((await adapter.headObject('vault/user_1/clip.mp4')).exists, false);
  } finally {
    await fs.rm(tmpVault, { recursive: true, force: true });
  }
});
