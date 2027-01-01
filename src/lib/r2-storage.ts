import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { getServerEnvConfig } from './env-config.ts';

export const R2_MIN_SIGNED_TTL_SEC = 60;
export const R2_MAX_SIGNED_TTL_SEC = 604800; // 7 days
export const R2_DEFAULT_SIGNED_TTL_SEC = 3600;
export const LOCAL_MEDIA_VAULT_ROOT = path.resolve(os.tmpdir(), 'storyframe-media-vault');

export class R2StorageError extends Error {
  public readonly code: string;
  public readonly statusCode: number;

  constructor(message: string, code = 'R2_STORAGE_ERROR', statusCode = 400) {
    super(message);
    this.name = 'R2StorageError';
    this.code = code;
    this.statusCode = statusCode;
  }
}

export interface R2ConfigSnapshot {
  configured: boolean;
  endpoint?: string;
  accessKeyId?: string;
  secretAccessKey?: string;
  bucketName: string;
  publicUrl?: string;
}

export interface R2S3ClientLike {
  send(command: unknown): Promise<unknown>;
}

export type R2PresignerFn = (
  client: R2S3ClientLike,
  command: unknown,
  options: { expiresIn: number }
) => Promise<string>;

export interface R2SignedUrlResult {
  signedUrl: string;
  storageProvider: 'cloudflare_r2' | 'local_signed';
  expiresAt: string;
  expiresInSec: number;
  objectKey: string;
  bucketName: string;
  publicUrl: string | null;
}

export interface R2PutObjectResult {
  uploadedToR2: boolean;
  bucketName: string;
  objectKey: string;
  signedUrl: string;
  publicUrl: string | null;
  storageProvider: 'cloudflare_r2' | 'local_signed';
  sizeBytes: number;
  etag?: string;
}

export interface R2GetObjectResult {
  buffer: Buffer;
  contentType: string;
  source: 'cloudflare_r2' | 'local_vault';
  etag?: string;
  sizeBytes: number;
}

async function readR2BodyWithLimit(body: unknown, maxBytes: number): Promise<Buffer> {
  if (Buffer.isBuffer(body)) {
    if (body.byteLength > maxBytes) {
      throw new R2StorageError('Stored object exceeds the configured read limit.', 'R2_OBJECT_TOO_LARGE', 413);
    }
    return body;
  }
  if (body instanceof Uint8Array) {
    if (body.byteLength > maxBytes) {
      throw new R2StorageError('Stored object exceeds the configured read limit.', 'R2_OBJECT_TOO_LARGE', 413);
    }
    return Buffer.from(body);
  }

  if (!body || typeof (body as AsyncIterable<Uint8Array>)[Symbol.asyncIterator] !== 'function') {
    throw new R2StorageError('Stored object response body is not stream-readable.', 'R2_OBJECT_READ_FAILED', 502);
  }

  const chunks: Buffer[] = [];
  let totalBytes = 0;
  for await (const chunk of body as AsyncIterable<Uint8Array>) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    totalBytes += bytes.byteLength;
    if (totalBytes > maxBytes) {
      const stream = body as { destroy?: (error?: Error) => void };
      stream.destroy?.();
      throw new R2StorageError('Stored object exceeds the configured read limit.', 'R2_OBJECT_TOO_LARGE', 413);
    }
    chunks.push(bytes);
  }
  return Buffer.concat(chunks, totalBytes);
}

export interface R2HeadObjectResult {
  exists: boolean;
  objectKey: string;
  sizeBytes?: number;
  contentType?: string;
  etag?: string;
  lastModified?: string;
  source?: 'cloudflare_r2' | 'local_vault';
}

export interface R2ListedObject {
  key: string;
  sizeBytes: number;
  lastModified?: string;
  etag?: string;
  source: 'cloudflare_r2' | 'local_vault';
}

function getVaultSigningKey(): Buffer {
  const rawKey = process.env.YOUTUBE_TOKEN_ENCRYPTION_KEY;
  if (rawKey && /^[0-9a-fA-F]{64}$/.test(rawKey.trim()) && !/^0+$/.test(rawKey.trim())) {
    return Buffer.from(rawKey.trim(), 'hex');
  }
  const secretSeed =
    process.env.SQL_PASSWORD ||
    process.env.OLLAMA_API_KEY ||
    'storyframe-default-server-vault-seed';
  return crypto.createHash('sha256').update(secretSeed).digest();
}

export function clampSignedUrlTtl(expiresInSec?: number): number {
  if (typeof expiresInSec !== 'number' || !Number.isFinite(expiresInSec)) {
    return R2_DEFAULT_SIGNED_TTL_SEC;
  }
  return Math.max(R2_MIN_SIGNED_TTL_SEC, Math.min(R2_MAX_SIGNED_TTL_SEC, Math.round(expiresInSec)));
}

export function normalizeAndValidateObjectKey(
  rawKey: string,
  options: { allowStripLeadingSlash?: boolean; isPrefix?: boolean } = {}
): string {
  const trimmed = String(rawKey || '').trim();
  if (!trimmed) {
    throw new R2StorageError('Storage object key must not be empty.', 'INVALID_OBJECT_KEY', 400);
  }
  if (/[\x00-\x1f\x7f]/.test(trimmed) || trimmed.includes('\\') || trimmed.includes('..')) {
    throw new R2StorageError('Invalid storage object key characters or traversal sequence.', 'INVALID_OBJECT_KEY', 403);
  }
  if (!options.allowStripLeadingSlash && trimmed.startsWith('/')) {
    throw new R2StorageError('Storage object key must be relative (no leading slash).', 'INVALID_OBJECT_KEY', 403);
  }
  let normalized = trimmed.replace(/^\/+/, '').replace(/\/{2,}/g, '/');
  const hadTrailingSlash = options.isPrefix && normalized.endsWith('/');
  if (hadTrailingSlash) {
    normalized = normalized.replace(/\/+$/, '');
  }
  if (!normalized || normalized === '.' || normalized === '..') {
    throw new R2StorageError('Invalid storage object key.', 'INVALID_OBJECT_KEY', 403);
  }
  const segments = normalized.split('/');
  if (segments.some((seg) => !seg || seg === '.' || seg === '..')) {
    throw new R2StorageError('Storage object key contains invalid path segment.', 'INVALID_OBJECT_KEY', 403);
  }
  return hadTrailingSlash ? `${normalized}/` : normalized;
}

export function inferMimeTypeFromKey(objectKey: string): string {
  const lower = objectKey.toLowerCase();
  if (lower.endsWith('.mp4')) return 'video/mp4';
  if (lower.endsWith('.webm')) return 'video/webm';
  if (lower.endsWith('.mov')) return 'video/quicktime';
  if (lower.endsWith('.mp3')) return 'audio/mpeg';
  if (lower.endsWith('.wav')) return 'audio/wav';
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  if (lower.endsWith('.webp')) return 'image/webp';
  if (lower.endsWith('.srt') || lower.endsWith('.vtt') || lower.endsWith('.txt')) {
    return 'text/plain; charset=utf-8';
  }
  if (lower.endsWith('.json')) return 'application/json';
  return 'application/octet-stream';
}

export function resolveConfinedVaultPath(
  objectKey: string,
  vaultRoot: string = LOCAL_MEDIA_VAULT_ROOT
): string {
  const normalizedKey = normalizeAndValidateObjectKey(objectKey, { allowStripLeadingSlash: true });
  const baseDir = path.resolve(vaultRoot);
  const resolved = path.resolve(baseDir, normalizedKey);
  if (!resolved.startsWith(baseDir + path.sep)) {
    throw new R2StorageError('Storage path escapes confined vault directory.', 'VAULT_ESCAPE', 403);
  }
  return resolved;
}

let lastVaultPruneAt = 0;

export async function pruneExpiredLocalVaultObjects(
  maxAgeMs: number = 6 * 60 * 60 * 1000,
  rootDir: string = LOCAL_MEDIA_VAULT_ROOT
): Promise<{ prunedFiles: number; reclaimedBytes: number }> {
  const cutoffMs = Date.now() - Math.max(0, maxAgeMs);
  let prunedFiles = 0;
  let reclaimedBytes = 0;

  async function walk(dir: string): Promise<void> {
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(fullPath);
        try {
          const remaining = await fs.readdir(fullPath);
          if (remaining.length === 0 && fullPath !== rootDir) {
            await fs.rmdir(fullPath);
          }
        } catch {
          // Directory may no longer exist or be non-empty
        }
      } else if (entry.isFile()) {
        try {
          const stat = await fs.stat(fullPath);
          if (stat.mtimeMs < cutoffMs) {
            await fs.unlink(fullPath);
            prunedFiles += 1;
            reclaimedBytes += stat.size;
          }
        } catch {
          // File may already have been deleted concurrently
        }
      }
    }
  }

  await walk(rootDir);
  return { prunedFiles, reclaimedBytes };
}

export async function writeLocalVaultObject(
  objectKey: string,
  body: Buffer | string,
  vaultRoot: string = LOCAL_MEDIA_VAULT_ROOT
): Promise<string> {
  const targetPath = resolveConfinedVaultPath(objectKey, vaultRoot);
  await fs.mkdir(path.dirname(targetPath), { recursive: true });
  const buf = typeof body === 'string' ? Buffer.from(body, 'utf8') : body;
  await fs.writeFile(targetPath, buf);

  const now = Date.now();
  if (now - lastVaultPruneAt > 10 * 60 * 1000) {
    lastVaultPruneAt = now;
    void pruneExpiredLocalVaultObjects(6 * 60 * 60 * 1000, vaultRoot).catch(() => {});
  }

  return targetPath;
}

export function createLocalHmacSignedUrl(params: {
  objectKey: string;
  operation: 'get' | 'put';
  expiresInSec?: number;
}): { signedUrl: string; expiresAt: string; expiresInSec: number; objectKey: string } {
  const objectKey = normalizeAndValidateObjectKey(params.objectKey, { allowStripLeadingSlash: true });
  const expiresInSec = clampSignedUrlTtl(params.expiresInSec);
  const expiresAtTs = Date.now() + expiresInSec * 1000;
  const key = getVaultSigningKey();
  const payload = `${params.operation}:${objectKey}:${expiresAtTs}`;
  const signature = crypto.createHmac('sha256', key).update(payload).digest('hex');
  const signedUrl = `/api/storage/signed?key=${encodeURIComponent(objectKey)}&op=${params.operation}&exp=${expiresAtTs}&sig=${signature}`;
  return {
    signedUrl,
    expiresAt: new Date(expiresAtTs).toISOString(),
    expiresInSec,
    objectKey,
  };
}

export function verifyLocalSignedUrl(
  objectKey: string,
  operation: string,
  exp: string,
  signature: string
): boolean {
  let cleanKey: string;
  try {
    cleanKey = normalizeAndValidateObjectKey(objectKey, { allowStripLeadingSlash: true });
  } catch {
    return false;
  }
  const expNum = Number(exp);
  if (!Number.isFinite(expNum) || expNum <= 0 || Date.now() > expNum) return false;
  const key = getVaultSigningKey();
  const payload = `${operation}:${cleanKey}:${expNum}`;
  const expected = crypto.createHmac('sha256', key).update(payload).digest('hex');
  try {
    const providedBuf = Buffer.from(signature, 'hex');
    const expectedBuf = Buffer.from(expected, 'hex');
    return (
      providedBuf.length > 0 &&
      providedBuf.length === expectedBuf.length &&
      crypto.timingSafeEqual(providedBuf, expectedBuf)
    );
  } catch {
    return false;
  }
}

export function readDefaultR2Config(): R2ConfigSnapshot {
  const cfg = getServerEnvConfig();
  return {
    configured: Boolean(
      cfg.cloudflare.r2Configured &&
        cfg.cloudflare.r2Endpoint &&
        cfg.cloudflare.r2AccessKeyId &&
        cfg.cloudflare.r2SecretAccessKey
    ),
    endpoint: cfg.cloudflare.r2Endpoint?.trim(),
    accessKeyId: cfg.cloudflare.r2AccessKeyId?.trim(),
    secretAccessKey: cfg.cloudflare.r2SecretAccessKey?.trim(),
    bucketName: (cfg.cloudflare.r2BucketName || 'story-frames').trim(),
    publicUrl: cfg.cloudflare.r2PublicUrl?.trim(),
  };
}

export interface CloudflareR2StorageAdapterOptions {
  configProvider?: () => R2ConfigSnapshot;
  s3ClientFactory?: (cfg: R2ConfigSnapshot) => R2S3ClientLike;
  presigner?: R2PresignerFn;
  vaultRoot?: string;
}

export class CloudflareR2StorageAdapter {
  private readonly configProvider: () => R2ConfigSnapshot;
  private readonly s3ClientFactory: (cfg: R2ConfigSnapshot) => R2S3ClientLike;
  private readonly presigner: R2PresignerFn;
  private readonly vaultRoot: string;

  private cachedFingerprint: string | null = null;
  private cachedClient: R2S3ClientLike | null = null;

  constructor(options: CloudflareR2StorageAdapterOptions = {}) {
    this.configProvider = options.configProvider ?? readDefaultR2Config;
    this.s3ClientFactory =
      options.s3ClientFactory ??
      ((cfg) =>
        new S3Client({
          region: 'auto',
          endpoint: cfg.endpoint,
          forcePathStyle: true,
          credentials: {
            accessKeyId: cfg.accessKeyId || '',
            secretAccessKey: cfg.secretAccessKey || '',
          },
        }));
    this.presigner =
      options.presigner ??
      ((client, command, opts) =>
        getSignedUrl(client as S3Client, command as Parameters<typeof getSignedUrl>[1], opts));
    this.vaultRoot = options.vaultRoot ?? LOCAL_MEDIA_VAULT_ROOT;
  }

  private getConfig(): R2ConfigSnapshot {
    return this.configProvider();
  }

  public isConfigured(): boolean {
    const cfg = this.getConfig();
    return Boolean(cfg.configured && cfg.endpoint && cfg.accessKeyId && cfg.secretAccessKey);
  }

  public getBucketName(): string {
    return this.getConfig().bucketName || 'story-frames';
  }

  private getOrCreateS3Client(): { client: R2S3ClientLike; config: R2ConfigSnapshot } | null {
    const cfg = this.getConfig();
    if (!cfg.configured || !cfg.endpoint || !cfg.accessKeyId || !cfg.secretAccessKey) {
      return null;
    }
    const secretDigest = crypto
      .createHash('sha256')
      .update(`${cfg.endpoint}|${cfg.accessKeyId}|${cfg.secretAccessKey}`)
      .digest('hex');

    if (!this.cachedClient || this.cachedFingerprint !== secretDigest) {
      this.cachedClient = this.s3ClientFactory(cfg);
      this.cachedFingerprint = secretDigest;
    }
    return { client: this.cachedClient, config: cfg };
  }

  public invalidateClientCache(): void {
    this.cachedClient = null;
    this.cachedFingerprint = null;
  }

  public getPublicUrl(objectKey: string): string | null {
    const cfg = this.getConfig();
    const rawBase = (cfg.publicUrl || '').trim();
    if (!rawBase || rawBase.startsWith('MY_') || rawBase.includes('example.com')) {
      return null;
    }
    try {
      const parsed = new URL(rawBase);
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
      const cleanKey = normalizeAndValidateObjectKey(objectKey, { allowStripLeadingSlash: true });
      const encodedPath = cleanKey
        .split('/')
        .map((seg) => encodeURIComponent(seg))
        .join('/');
      const basePath = parsed.pathname.replace(/\/+$/, '');
      return `${parsed.origin}${basePath}/${encodedPath}`;
    } catch {
      return null;
    }
  }

  public async generateSignedUrl(params: {
    objectKey: string;
    operation: 'get' | 'put';
    contentType?: string;
    expiresInSec?: number;
    forceLocalSigned?: boolean;
    responseContentDisposition?: string;
  }): Promise<R2SignedUrlResult> {
    const objectKey = normalizeAndValidateObjectKey(params.objectKey, {
      allowStripLeadingSlash: true,
    });
    const expiresInSec = clampSignedUrlTtl(params.expiresInSec);
    const expiresAtTs = Date.now() + expiresInSec * 1000;
    const bucketName = this.getBucketName();
    const publicUrl = this.getPublicUrl(objectKey);

    if (!params.forceLocalSigned) {
      const r2 = this.getOrCreateS3Client();
      if (r2) {
        const command =
          params.operation === 'put'
            ? new PutObjectCommand({
                Bucket: bucketName,
                Key: objectKey,
                ContentType: params.contentType || inferMimeTypeFromKey(objectKey),
              })
            : new GetObjectCommand({
                Bucket: bucketName,
                Key: objectKey,
                ...(params.responseContentDisposition
                  ? { ResponseContentDisposition: params.responseContentDisposition }
                  : {}),
              });

        const signedUrl = await this.presigner(r2.client, command, { expiresIn: expiresInSec });
        return {
          signedUrl,
          storageProvider: 'cloudflare_r2',
          expiresAt: new Date(expiresAtTs).toISOString(),
          expiresInSec,
          objectKey,
          bucketName,
          publicUrl,
        };
      }
    }

    const local = createLocalHmacSignedUrl({
      objectKey,
      operation: params.operation,
      expiresInSec,
    });
    return {
      signedUrl: local.signedUrl,
      storageProvider: 'local_signed',
      expiresAt: local.expiresAt,
      expiresInSec: local.expiresInSec,
      objectKey,
      bucketName,
      publicUrl: null,
    };
  }

  public async putObject(params: {
    objectKey: string;
    body: Buffer | string;
    contentType?: string;
    metadata?: Record<string, string>;
    expiresInSec?: number;
    mirrorLocalOnR2Failure?: boolean;
  }): Promise<R2PutObjectResult> {
    const objectKey = normalizeAndValidateObjectKey(params.objectKey, {
      allowStripLeadingSlash: true,
    });
    const contentType = params.contentType || inferMimeTypeFromKey(objectKey);
    const bufferBody =
      typeof params.body === 'string' ? Buffer.from(params.body, 'utf8') : params.body;
    const bucketName = this.getBucketName();
    const isProductionVideo = process.env.NODE_ENV === 'production' && contentType.startsWith('video/');

    // Render's local filesystem is ephemeral. Never report a production video as saved
    // unless Cloudflare R2 is configured and the object is durably stored there.
    const initialR2 = this.getOrCreateS3Client();
    if (isProductionVideo && !initialR2) {
      throw new R2StorageError(
        'Durable video storage is unavailable: configure Cloudflare R2 before rendering.',
        'R2_VIDEO_STORAGE_REQUIRED',
        503
      );
    }

    let uploadedToR2 = false;
    let etag: string | undefined;
    const r2 = initialR2;

    if (r2) {
      try {
        const res = (await r2.client.send(
          new PutObjectCommand({
            Bucket: bucketName,
            Key: objectKey,
            Body: bufferBody,
            ContentType: contentType,
            ...(params.metadata ? { Metadata: params.metadata } : {}),
          })
        )) as { ETag?: string } | undefined;
        uploadedToR2 = true;
        etag = res?.ETag;
      } catch (err) {
        if (params.mirrorLocalOnR2Failure === false || isProductionVideo) {
          throw new R2StorageError(
            `Cloudflare R2 upload failed: ${err instanceof Error ? err.message : String(err)}`,
            'R2_PUT_FAILED',
            502
          );
        }
        console.warn('Cloudflare R2 PutObject warning (falling back to confined local vault):', err);
      }
    }

    if (!uploadedToR2) {
      await writeLocalVaultObject(objectKey, bufferBody, this.vaultRoot);
    }

    if (isProductionVideo) {
      const verified = await this.headObject(objectKey);
      if (
        !verified.exists ||
        verified.source !== 'cloudflare_r2' ||
        verified.sizeBytes !== bufferBody.byteLength
      ) {
        throw new R2StorageError(
          'Cloudflare R2 video upload could not be verified after storage.',
          'R2_VIDEO_UPLOAD_VERIFY_FAILED',
          502
        );
      }
    }

    const signed = await this.generateSignedUrl({
      objectKey,
      operation: 'get',
      contentType,
      expiresInSec: params.expiresInSec ?? (contentType.startsWith('video/') ? R2_MAX_SIGNED_TTL_SEC : undefined),
      forceLocalSigned: !uploadedToR2,
    });

    return {
      uploadedToR2,
      bucketName,
      objectKey,
      signedUrl: signed.signedUrl,
      publicUrl: uploadedToR2 ? signed.publicUrl : null,
      storageProvider: uploadedToR2 ? 'cloudflare_r2' : 'local_signed',
      sizeBytes: bufferBody.byteLength,
      etag,
    };
  }

  public async putFileObject(params: {
    objectKey: string;
    filePath: string;
    sizeBytes: number;
    contentType?: string;
    metadata?: Record<string, string>;
    expiresInSec?: number;
  }): Promise<R2PutObjectResult> {
    const objectKey = normalizeAndValidateObjectKey(params.objectKey, {
      allowStripLeadingSlash: true,
    });
    const contentType = params.contentType || inferMimeTypeFromKey(objectKey);
    const fileStat = await fs.stat(params.filePath);
    if (!fileStat.isFile() || !Number.isSafeInteger(params.sizeBytes) ||
        params.sizeBytes <= 0 || fileStat.size !== params.sizeBytes) {
      throw new R2StorageError('Temporary media file size did not match the verified download size.', 'R2_FILE_SIZE_MISMATCH', 400);
    }

    const bucketName = this.getBucketName();
    const isProductionVideo = process.env.NODE_ENV === 'production' && contentType.startsWith('video/');
    const r2 = this.getOrCreateS3Client();
    let uploadedToR2 = false;
    let etag: string | undefined;

    if (r2) {
      const body = createReadStream(params.filePath);
      try {
        const result = (await r2.client.send(new PutObjectCommand({
          Bucket: bucketName,
          Key: objectKey,
          Body: body,
          ContentLength: fileStat.size,
          ContentType: contentType,
          ...(params.metadata ? { Metadata: params.metadata } : {}),
        }))) as { ETag?: string } | undefined;
        uploadedToR2 = true;
        etag = result?.ETag;
      } catch (error) {
        body.destroy();
        if (isProductionVideo) {
          throw new R2StorageError(
            `Cloudflare R2 file upload failed: ${error instanceof Error ? error.message : String(error)}`,
            'R2_PUT_FAILED',
            502
          );
        }
        console.warn('Cloudflare R2 file upload warning (falling back to confined local vault):', error);
      }
    } else if (isProductionVideo) {
      throw new R2StorageError(
        'Durable video storage is unavailable: configure Cloudflare R2 before rendering.',
        'R2_VIDEO_STORAGE_REQUIRED',
        503
      );
    }

    if (!uploadedToR2) {
      const targetPath = resolveConfinedVaultPath(objectKey, this.vaultRoot);
      await fs.mkdir(path.dirname(targetPath), { recursive: true });
      await fs.copyFile(params.filePath, targetPath);
    }

    if (isProductionVideo) {
      const verified = await this.headObject(objectKey);
      if (!verified.exists || verified.source !== 'cloudflare_r2' || verified.sizeBytes !== fileStat.size) {
        throw new R2StorageError(
          'Cloudflare R2 video file upload could not be verified after storage.',
          'R2_VIDEO_UPLOAD_VERIFY_FAILED',
          502
        );
      }
    }

    const signed = await this.generateSignedUrl({
      objectKey,
      operation: 'get',
      contentType,
      expiresInSec: params.expiresInSec ?? (contentType.startsWith('video/') ? R2_MAX_SIGNED_TTL_SEC : undefined),
      forceLocalSigned: !uploadedToR2,
    });

    return {
      uploadedToR2,
      bucketName,
      objectKey,
      signedUrl: signed.signedUrl,
      publicUrl: uploadedToR2 ? signed.publicUrl : null,
      storageProvider: uploadedToR2 ? 'cloudflare_r2' : 'local_signed',
      sizeBytes: fileStat.size,
      etag,
    };
  }

  public async getObject(
    objectKey: string,
    maxBytes = 512 * 1024 * 1024
  ): Promise<R2GetObjectResult | null> {
    const cleanKey = normalizeAndValidateObjectKey(objectKey, { allowStripLeadingSlash: true });
    if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0) {
      throw new R2StorageError('Object read limit must be a positive safe integer.', 'R2_INVALID_READ_LIMIT');
    }

    // 1. Check confined local vault first for objects buffered during local/hybrid renders.
    // Check metadata before allocating a potentially large Buffer.
    try {
      const localPath = resolveConfinedVaultPath(cleanKey, this.vaultRoot);
      const stat = await fs.stat(localPath);
      if (!stat.isFile()) return null;
      if (stat.size > maxBytes) {
        throw new R2StorageError('Stored object exceeds the configured read limit.', 'R2_OBJECT_TOO_LARGE', 413);
      }
      const buf = await readR2BodyWithLimit(createReadStream(localPath), maxBytes);
      return {
        buffer: buf,
        contentType: inferMimeTypeFromKey(cleanKey),
        source: 'local_vault',
        sizeBytes: buf.byteLength,
      };
    } catch (error) {
      if (error instanceof R2StorageError) throw error;
      // Not in local vault; try R2.
    }

    const r2 = this.getOrCreateS3Client();
    if (!r2) return null;

    try {
      const res = (await r2.client.send(
        new GetObjectCommand({
          Bucket: this.getBucketName(),
          Key: cleanKey,
        })
      )) as {
        Body?: unknown;
        ContentLength?: number;
        ContentType?: string;
        ETag?: string;
      };

      if (!res?.Body) return null;
      if (typeof res.ContentLength === 'number' && res.ContentLength > maxBytes) {
        const stream = res.Body as { destroy?: (error?: Error) => void };
        stream.destroy?.();
        throw new R2StorageError('Stored object exceeds the configured read limit.', 'R2_OBJECT_TOO_LARGE', 413);
      }
      const buffer = await readR2BodyWithLimit(res.Body, maxBytes);

      return {
        buffer,
        contentType: res.ContentType || inferMimeTypeFromKey(cleanKey),
        source: 'cloudflare_r2',
        etag: res.ETag,
        sizeBytes: buffer.byteLength,
      };
    } catch (error) {
      if (error instanceof R2StorageError) throw error;
      return null;
    }
  }

  public async headObject(objectKey: string): Promise<R2HeadObjectResult> {
    const cleanKey = normalizeAndValidateObjectKey(objectKey, { allowStripLeadingSlash: true });

    try {
      const localPath = resolveConfinedVaultPath(cleanKey, this.vaultRoot);
      const stat = await fs.stat(localPath);
      if (stat.isFile()) {
        return {
          exists: true,
          objectKey: cleanKey,
          sizeBytes: stat.size,
          contentType: inferMimeTypeFromKey(cleanKey),
          lastModified: stat.mtime.toISOString(),
          source: 'local_vault',
        };
      }
    } catch {
      // Not in local vault
    }

    const r2 = this.getOrCreateS3Client();
    if (!r2) {
      return { exists: false, objectKey: cleanKey };
    }

    try {
      const res = (await r2.client.send(
        new HeadObjectCommand({
          Bucket: this.getBucketName(),
          Key: cleanKey,
        })
      )) as {
        ContentLength?: number;
        ContentType?: string;
        ETag?: string;
        LastModified?: Date;
      };
      return {
        exists: true,
        objectKey: cleanKey,
        sizeBytes: typeof res?.ContentLength === 'number' ? res.ContentLength : undefined,
        contentType: res?.ContentType || inferMimeTypeFromKey(cleanKey),
        etag: res?.ETag,
        lastModified: res?.LastModified instanceof Date ? res.LastModified.toISOString() : undefined,
        source: 'cloudflare_r2',
      };
    } catch {
      return { exists: false, objectKey: cleanKey };
    }
  }

  public async deleteObject(objectKey: string): Promise<{
    objectKey: string;
    deletedLocal: boolean;
    deletedR2: boolean;
  }> {
    const cleanKey = normalizeAndValidateObjectKey(objectKey, { allowStripLeadingSlash: true });
    let deletedLocal = false;
    let deletedR2 = false;

    try {
      const localPath = resolveConfinedVaultPath(cleanKey, this.vaultRoot);
      await fs.unlink(localPath);
      deletedLocal = true;
    } catch {
      deletedLocal = false;
    }

    const r2 = this.getOrCreateS3Client();
    if (r2) {
      try {
        await r2.client.send(
          new DeleteObjectCommand({
            Bucket: this.getBucketName(),
            Key: cleanKey,
          })
        );
        deletedR2 = true;
      } catch {
        deletedR2 = false;
      }
    }

    return { objectKey: cleanKey, deletedLocal, deletedR2 };
  }

  public async listObjects(params: {
    prefix?: string;
    maxKeys?: number;
  } = {}): Promise<R2ListedObject[]> {
    const prefix = params.prefix
      ? normalizeAndValidateObjectKey(params.prefix, {
          allowStripLeadingSlash: true,
          isPrefix: true,
        })
      : '';
    const maxKeys = Math.max(1, Math.min(500, Math.round(params.maxKeys ?? 100)));
    const byKey = new Map<string, R2ListedObject>();

    const r2 = this.getOrCreateS3Client();
    if (r2) {
      try {
        const res = (await r2.client.send(
          new ListObjectsV2Command({
            Bucket: this.getBucketName(),
            ...(prefix ? { Prefix: prefix } : {}),
            MaxKeys: maxKeys,
          })
        )) as {
          Contents?: Array<{
            Key?: string;
            Size?: number;
            LastModified?: Date;
            ETag?: string;
          }>;
        };
        for (const item of res?.Contents || []) {
          if (!item.Key) continue;
          byKey.set(item.Key, {
            key: item.Key,
            sizeBytes: Number(item.Size || 0),
            lastModified:
              item.LastModified instanceof Date ? item.LastModified.toISOString() : undefined,
            etag: item.ETag,
            source: 'cloudflare_r2',
          });
        }
      } catch {
        // Fall through to local vault listing
      }
    }

    async function walkLocal(dir: string, root: string): Promise<void> {
      if (byKey.size >= maxKeys) return;
      let entries;
      try {
        entries = await fs.readdir(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        if (byKey.size >= maxKeys) break;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          await walkLocal(full, root);
        } else if (entry.isFile()) {
          const relKey = path.relative(root, full).split(path.sep).join('/');
          if (prefix && !relKey.startsWith(prefix)) continue;
          if (!byKey.has(relKey)) {
            const stat = await fs.stat(full).catch(() => null);
            if (stat) {
              byKey.set(relKey, {
                key: relKey,
                sizeBytes: stat.size,
                lastModified: stat.mtime.toISOString(),
                source: 'local_vault',
              });
            }
          }
        }
      }
    }

    await walkLocal(path.resolve(this.vaultRoot), path.resolve(this.vaultRoot));
    return Array.from(byKey.values()).slice(0, maxKeys);
  }

  public getDiagnostics() {
    const cfg = this.getConfig();
    let endpointHost: string | null = null;
    if (cfg.endpoint) {
      try {
        endpointHost = new URL(cfg.endpoint).hostname;
      } catch {
        endpointHost = null;
      }
    }
    return {
      configured: this.isConfigured(),
      bucketName: this.getBucketName(),
      endpointHost,
      publicUrlConfigured: Boolean(
        cfg.publicUrl && !cfg.publicUrl.startsWith('MY_') && !cfg.publicUrl.includes('example.com')
      ),
      cachedClientActive: Boolean(this.cachedClient),
      signedUrlMinTtlSec: R2_MIN_SIGNED_TTL_SEC,
      signedUrlMaxTtlSec: R2_MAX_SIGNED_TTL_SEC,
    };
  }
}

export const r2Storage = new CloudflareR2StorageAdapter();
