import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { S3Client, PutObjectCommand, GetObjectCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { getServerEnvConfig } from './env-config.ts';

const ALGORITHM = 'aes-256-gcm';
const LOCAL_VAULT_ROOT = path.resolve(os.tmpdir(), 'storyframe-media-vault');

function getDerivedEncryptionKey(): Buffer {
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

/**
 * Authenticated AES-256-GCM encryption for OAuth tokens.
 */
export function encryptOAuthToken(plaintext: string): string {
  const key = getDerivedEncryptionKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv(ALGORITHM, key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return `${iv.toString('hex')}:${authTag.toString('hex')}:${encrypted.toString('hex')}`;
}

export function decryptOAuthToken(payload: string): string {
  const parts = payload.split(':');
  if (parts.length !== 3) {
    throw new Error('Invalid encrypted token format');
  }
  const [ivHex, tagHex, encryptedHex] = parts;
  const key = getDerivedEncryptionKey();
  const iv = Buffer.from(ivHex, 'hex');
  const authTag = Buffer.from(tagHex, 'hex');
  const encryptedText = Buffer.from(encryptedHex, 'hex');
  const decipher = crypto.createDecipheriv(ALGORITHM, key, iv);
  decipher.setAuthTag(authTag);
  const decrypted = Buffer.concat([decipher.update(encryptedText), decipher.final()]);
  return decrypted.toString('utf8');
}

/**
 * Validates external URLs and rejects private/loopback/metadata IPs.
 */
export function validateSafeExternalUrl(rawUrl: string): { valid: boolean; reason?: string } {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return { valid: false, reason: 'Only HTTP/HTTPS protocols are permitted.' };
    }
    const hostname = parsed.hostname.toLowerCase();
    const blockedHosts = [
      'localhost',
      '127.0.0.1',
      '0.0.0.0',
      '::1',
      '169.254.169.254',
      'metadata.google.internal',
      'metadata',
    ];
    if (blockedHosts.includes(hostname)) {
      return { valid: false, reason: 'Internal or metadata host is not permitted.' };
    }
    if (
      hostname.startsWith('10.') ||
      hostname.startsWith('192.168.') ||
      hostname.startsWith('169.254.') ||
      /^172\.(1[6-9]|2[0-9]|3[0-1])\./.test(hostname)
    ) {
      return { valid: false, reason: 'Private network IP range is not permitted.' };
    }
    return { valid: true };
  } catch {
    return { valid: false, reason: 'Malformed URL.' };
  }
}

/**
 * Resolves an objectKey safely inside the confined local media vault directory.
 */
function resolveConfinedVaultPath(objectKey: string): string {
  const normalizedKey = objectKey.replace(/^\/+/, '');
  if (!normalizedKey || normalizedKey.includes('..') || normalizedKey.includes('\\')) {
    throw new Error('Invalid storage object key.');
  }
  const resolved = path.resolve(LOCAL_VAULT_ROOT, normalizedKey);
  if (!resolved.startsWith(LOCAL_VAULT_ROOT + path.sep)) {
    throw new Error('Storage path escapes confined vault directory.');
  }
  return resolved;
}

export function inferMimeTypeFromKey(objectKey: string): string {
  const lower = objectKey.toLowerCase();
  if (lower.endsWith('.mp4')) return 'video/mp4';
  if (lower.endsWith('.webm')) return 'video/webm';
  if (lower.endsWith('.mp3')) return 'audio/mpeg';
  if (lower.endsWith('.wav')) return 'audio/wav';
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  if (lower.endsWith('.webp')) return 'image/webp';
  if (lower.endsWith('.srt')) return 'text/plain; charset=utf-8';
  if (lower.endsWith('.json')) return 'application/json';
  return 'application/octet-stream';
}

let lastVaultPruneAt = 0;

/**
 * Recursively removes expired objects from the confined temporary media vault
 * to prevent ephemeral disk exhaustion under heavy rendering loads.
 */
export async function pruneExpiredLocalVaultObjects(
  maxAgeMs: number = 6 * 60 * 60 * 1000,
  rootDir: string = LOCAL_VAULT_ROOT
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
  body: Buffer | string
): Promise<string> {
  const targetPath = resolveConfinedVaultPath(objectKey);
  await fs.mkdir(path.dirname(targetPath), { recursive: true });
  const buf = typeof body === 'string' ? Buffer.from(body, 'utf8') : body;
  await fs.writeFile(targetPath, buf);

  // Opportunistically prune expired temp media at most once every 10 minutes
  const now = Date.now();
  if (now - lastVaultPruneAt > 10 * 60 * 1000) {
    lastVaultPruneAt = now;
    void pruneExpiredLocalVaultObjects().catch(() => {});
  }

  return targetPath;
}

export async function readObjectFromR2OrLocalVault(objectKey: string): Promise<{
  buffer: Buffer;
  contentType: string;
  source: 'cloudflare_r2' | 'local_vault';
} | null> {
  const cfg = getServerEnvConfig();

  // 1. Try confined local vault first if object was written locally
  try {
    const localPath = resolveConfinedVaultPath(objectKey);
    const buf = await fs.readFile(localPath);
    return {
      buffer: buf,
      contentType: inferMimeTypeFromKey(objectKey),
      source: 'local_vault',
    };
  } catch {
    // Not in local vault; try Cloudflare R2 if configured
  }

  if (
    cfg.cloudflare.r2Configured &&
    cfg.cloudflare.r2Endpoint &&
    cfg.cloudflare.r2AccessKeyId &&
    cfg.cloudflare.r2SecretAccessKey
  ) {
    try {
      const s3 = new S3Client({
        region: 'auto',
        endpoint: cfg.cloudflare.r2Endpoint,
        credentials: {
          accessKeyId: cfg.cloudflare.r2AccessKeyId,
          secretAccessKey: cfg.cloudflare.r2SecretAccessKey,
        },
      });
      const res = await s3.send(
        new GetObjectCommand({
          Bucket: cfg.cloudflare.r2BucketName,
          Key: objectKey,
        })
      );
      if (res.Body) {
        const bytes = await res.Body.transformToByteArray();
        return {
          buffer: Buffer.from(bytes),
          contentType: res.ContentType || inferMimeTypeFromKey(objectKey),
          source: 'cloudflare_r2',
        };
      }
    } catch {
      return null;
    }
  }

  return null;
}

/**
 * Creates HMAC-SHA256 signed URLs for media uploads and downloads, using Cloudflare R2 S3 presigner when configured.
 */
export async function generateSignedMediaUrl(params: {
  objectKey: string;
  operation: 'get' | 'put';
  contentType?: string;
  expiresInSec?: number;
  forceLocalSigned?: boolean;
}): Promise<{ signedUrl: string; storageProvider: 'cloudflare_r2' | 'local_signed'; expiresAt: string }> {
  const cfg = getServerEnvConfig();
  const expiresIn = params.expiresInSec ?? 3600;
  const expiresAtTs = Date.now() + expiresIn * 1000;

  if (
    !params.forceLocalSigned &&
    cfg.cloudflare.r2Configured &&
    cfg.cloudflare.r2Endpoint &&
    cfg.cloudflare.r2AccessKeyId &&
    cfg.cloudflare.r2SecretAccessKey
  ) {
    const s3 = new S3Client({
      region: 'auto',
      endpoint: cfg.cloudflare.r2Endpoint,
      credentials: {
        accessKeyId: cfg.cloudflare.r2AccessKeyId,
        secretAccessKey: cfg.cloudflare.r2SecretAccessKey,
      },
    });

    const command =
      params.operation === 'put'
        ? new PutObjectCommand({
            Bucket: cfg.cloudflare.r2BucketName,
            Key: params.objectKey,
            ContentType: params.contentType || 'application/octet-stream',
          })
        : new GetObjectCommand({
            Bucket: cfg.cloudflare.r2BucketName,
            Key: params.objectKey,
          });

    const signedUrl = await getSignedUrl(s3, command, { expiresIn });
    return {
      signedUrl,
      storageProvider: 'cloudflare_r2',
      expiresAt: new Date(expiresAtTs).toISOString(),
    };
  }

  // Fallback HMAC-signed URL served directly by /api/storage/signed
  const key = getDerivedEncryptionKey();
  const payload = `${params.operation}:${params.objectKey}:${expiresAtTs}`;
  const signature = crypto.createHmac('sha256', key).update(payload).digest('hex');
  const signedUrl = `/api/storage/signed?key=${encodeURIComponent(params.objectKey)}&op=${params.operation}&exp=${expiresAtTs}&sig=${signature}`;

  return {
    signedUrl,
    storageProvider: 'local_signed',
    expiresAt: new Date(expiresAtTs).toISOString(),
  };
}

export function verifyLocalSignedUrl(objectKey: string, operation: string, exp: string, signature: string): boolean {
  const expNum = Number(exp);
  if (!expNum || Date.now() > expNum) return false;
  const key = getDerivedEncryptionKey();
  const payload = `${operation}:${objectKey}:${expNum}`;
  const expected = crypto.createHmac('sha256', key).update(payload).digest('hex');
  try {
    return crypto.timingSafeEqual(Buffer.from(signature, 'hex'), Buffer.from(expected, 'hex'));
  } catch {
    return false;
  }
}

/**
 * Directly uploads a real media binary or manifest buffer to Cloudflare R2 (or confined local vault fallback)
 * and returns a verified signed download URL pointing to the actual stored bytes.
 */
export async function uploadMediaBufferToR2(params: {
  objectKey: string;
  body: Buffer | string;
  contentType: string;
  expiresInSec?: number;
}): Promise<{
  uploadedToR2: boolean;
  bucketName: string;
  objectKey: string;
  signedUrl: string;
  storageProvider: 'cloudflare_r2' | 'local_signed';
  sizeBytes: number;
}> {
  const cfg = getServerEnvConfig();
  const bucketName = cfg.cloudflare.r2BucketName || 'storyframe1';
  const bufferBody = typeof params.body === 'string' ? Buffer.from(params.body, 'utf8') : params.body;
  let uploadedToR2 = false;

  if (
    cfg.cloudflare.r2Configured &&
    cfg.cloudflare.r2Endpoint &&
    cfg.cloudflare.r2AccessKeyId &&
    cfg.cloudflare.r2SecretAccessKey
  ) {
    try {
      const s3 = new S3Client({
        region: 'auto',
        endpoint: cfg.cloudflare.r2Endpoint,
        credentials: {
          accessKeyId: cfg.cloudflare.r2AccessKeyId,
          secretAccessKey: cfg.cloudflare.r2SecretAccessKey,
        },
      });
      await s3.send(
        new PutObjectCommand({
          Bucket: bucketName,
          Key: params.objectKey,
          Body: bufferBody,
          ContentType: params.contentType,
        })
      );
      uploadedToR2 = true;
    } catch (err) {
      console.warn('Cloudflare R2 PutObject warning (falling back to confined local vault):', err);
    }
  }

  // Always mirror locally when R2 upload did not succeed so signed downloads serve real binary bytes
  if (!uploadedToR2) {
    await writeLocalVaultObject(params.objectKey, bufferBody);
  }

  const signed = await generateSignedMediaUrl({
    objectKey: params.objectKey,
    operation: 'get',
    contentType: params.contentType,
    expiresInSec: params.expiresInSec ?? 3600,
    forceLocalSigned: !uploadedToR2,
  });

  return {
    uploadedToR2,
    bucketName,
    objectKey: params.objectKey,
    signedUrl: signed.signedUrl,
    storageProvider: uploadedToR2 ? 'cloudflare_r2' : 'local_signed',
    sizeBytes: bufferBody.byteLength,
  };
}

/**
 * Lifetime of media URLs returned to the browser. Object keys are stored in the
 * database, so a new URL is signed whenever workspace data loads.
 */
export const MEDIA_URL_TTL_SEC = 6 * 60 * 60;

/**
 * Signs a stored object key into a fresh download URL. External provider URLs
 * are not storage keys and must not be signed.
 */
export async function signMediaObjectKey(
  objectKey: string | null | undefined,
  contentType?: string,
  expiresInSec: number = MEDIA_URL_TTL_SEC
): Promise<string | null> {
  if (!objectKey || objectKey.startsWith('external/')) return null;
  const signed = await generateSignedMediaUrl({
    objectKey,
    operation: 'get',
    contentType,
    expiresInSec,
  });
  return signed.signedUrl;
}

function toAbsoluteMediaUrl(url: string | null): string | null {
  if (!url) return null;
  if (/^(https?:|data:)/i.test(url)) return url;
  if (!url.startsWith('/')) return null;
  const base = getServerEnvConfig().appUrl.replace(/\/+$/, '');
  return base ? `${base}${url}` : url;
}

/**
 * Resolves a usable media URL for an external service. A stored object key is
 * signed fresh; otherwise the existing URL is used.
 */
export async function resolvePublicMediaUrl(params: {
  objectKey?: string | null;
  fallbackUrl?: string | null;
  contentType?: string;
  expiresInSec?: number;
}): Promise<string | null> {
  const freshUrl = params.objectKey
    ? await signMediaObjectKey(params.objectKey, params.contentType, params.expiresInSec)
    : null;
  return toAbsoluteMediaUrl(freshUrl || params.fallbackUrl || null);
}

/**
 * Decodes a base64 data URI and stores the real bytes in R2 / the local vault.
 * Returns a signed media URL so large base64 payloads never enter PostgreSQL rows
 * that are returned to the browser in bulk.
 */
export async function persistDataUriMedia(params: {
  dataUri: string;
  objectKey: string;
  contentType?: string;
  expiresInSec?: number;
}): Promise<{
  mediaUrl: string;
  objectKey: string;
  uploadedToR2: boolean;
  sizeBytes: number;
} | null> {
  const match = params.dataUri.match(/^data:([a-zA-Z0-9/+.-]+);base64,([A-Za-z0-9+/=\s]+)$/);
  if (!match) return null;
  const mimeType = params.contentType || match[1];
  const buffer = Buffer.from(match[2].replace(/\s+/g, ''), 'base64');
  if (buffer.byteLength === 0) return null;

  const uploaded = await uploadMediaBufferToR2({
    objectKey: params.objectKey,
    body: buffer,
    contentType: mimeType,
    expiresInSec: params.expiresInSec ?? 7 * 24 * 60 * 60,
  });

  return {
    mediaUrl: uploaded.signedUrl,
    objectKey: uploaded.objectKey,
    uploadedToR2: uploaded.uploadedToR2,
    sizeBytes: buffer.byteLength,
  };
}

/**
 * Generates a valid Stripe webhook signature header (`t=<timestamp>,v1=<hmac>`) for testing and verification.
 */
export function createStripeWebhookSignature(
  rawPayload: string,
  webhookSecret: string,
  timestampSec: number = Math.floor(Date.now() / 1000)
): string {
  const signedPayload = `${timestampSec}.${rawPayload}`;
  const hmac = crypto.createHmac('sha256', webhookSecret).update(signedPayload, 'utf8').digest('hex');
  return `t=${timestampSec},v1=${hmac}`;
}

/**
 * Verifies a Stripe `stripe-signature` header (`t=...,v1=...`) using constant-time HMAC-SHA256 comparison.
 */
export function verifyStripeWebhookSignature(
  rawPayload: string,
  signatureHeader: string | null | undefined,
  webhookSecret: string | undefined,
  toleranceSec: number = 300
): { valid: boolean; reason?: string; timestamp?: number } {
  if (!webhookSecret || !webhookSecret.trim()) {
    return { valid: false, reason: 'STRIPE_WEBHOOK_SECRET is not configured on the server.' };
  }
  if (!signatureHeader) {
    return { valid: false, reason: 'Missing stripe-signature header.' };
  }

  const parts = signatureHeader.split(',');
  let timestampStr = '';
  let v1Sig = '';
  for (const part of parts) {
    const [k, v] = part.trim().split('=');
    if (k === 't') timestampStr = v || '';
    if (k === 'v1') v1Sig = v || '';
  }

  const timestamp = Number(timestampStr);
  if (!timestamp || !v1Sig) {
    return { valid: false, reason: 'Malformed stripe-signature header.' };
  }

  const nowSec = Math.floor(Date.now() / 1000);
  if (Math.abs(nowSec - timestamp) > toleranceSec) {
    return { valid: false, reason: 'Stripe webhook timestamp outside tolerance window.' };
  }

  const signedPayload = `${timestamp}.${rawPayload}`;
  const expectedSig = crypto
    .createHmac('sha256', webhookSecret.trim())
    .update(signedPayload, 'utf8')
    .digest('hex');

  try {
    const a = Buffer.from(v1Sig, 'hex');
    const b = Buffer.from(expectedSig, 'hex');
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      return { valid: false, reason: 'Invalid Stripe webhook HMAC-SHA256 signature.' };
    }
    return { valid: true, timestamp };
  } catch {
    return { valid: false, reason: 'Invalid hex encoding in stripe-signature.' };
  }
}

export interface SignedOAuthStatePayload {
  uid: string;
  provider: 'youtube' | 'composio';
  origin: string;
  appId?: string;
  nonce: string;
  exp: number;
}

export function createSignedOAuthState(params: {
  uid: string;
  provider: 'youtube' | 'composio';
  origin: string;
  appId?: string;
  ttlSec?: number;
}): string {
  const payload: SignedOAuthStatePayload = {
    uid: params.uid,
    provider: params.provider,
    origin: params.origin,
    ...(params.appId ? { appId: params.appId } : {}),
    nonce: crypto.randomBytes(16).toString('hex'),
    exp: Math.floor(Date.now() / 1000) + (params.ttlSec ?? 600),
  };
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const key = getDerivedEncryptionKey();
  const sig = crypto.createHmac('sha256', key).update(encoded).digest('base64url');
  return `${encoded}.${sig}`;
}

export function verifySignedOAuthState(
  stateToken: string | null | undefined,
  expectedProvider: 'youtube' | 'composio'
): { valid: true; payload: SignedOAuthStatePayload } | { valid: false; reason: string } {
  if (!stateToken || !stateToken.includes('.')) {
    return { valid: false, reason: 'Missing or malformed OAuth state token.' };
  }
  const [encoded, providedSig] = stateToken.split('.');
  if (!encoded || !providedSig) {
    return { valid: false, reason: 'Malformed OAuth state signature.' };
  }
  const key = getDerivedEncryptionKey();
  const expectedSig = crypto.createHmac('sha256', key).update(encoded).digest('base64url');
  try {
    const a = Buffer.from(providedSig, 'utf8');
    const b = Buffer.from(expectedSig, 'utf8');
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      return { valid: false, reason: 'Invalid OAuth state signature.' };
    }
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as SignedOAuthStatePayload;
    if (!parsed.uid || !parsed.origin || parsed.provider !== expectedProvider || !parsed.nonce) {
      return { valid: false, reason: 'OAuth state payload failed integrity checks.' };
    }
    if (typeof parsed.exp !== 'number' || Math.floor(Date.now() / 1000) > parsed.exp) {
      return { valid: false, reason: 'OAuth state token has expired. Please restart connection.' };
    }
    return { valid: true, payload: parsed };
  } catch {
    return { valid: false, reason: 'Unable to parse OAuth state token.' };
  }
}
