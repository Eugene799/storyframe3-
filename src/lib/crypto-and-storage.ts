import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import { createWriteStream } from 'node:fs';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import os from 'node:os';
import path from 'node:path';
import { isIP } from 'node:net';
import { lookup as dnsLookup } from 'node:dns';
import { Agent } from 'undici';
import {
  r2Storage,
  CloudflareR2StorageAdapter,
  R2StorageError,
  clampSignedUrlTtl,
  inferMimeTypeFromKey,
  normalizeAndValidateObjectKey,
  pruneExpiredLocalVaultObjects,
  verifyLocalSignedUrl,
  writeLocalVaultObject,
  type R2SignedUrlResult,
  type R2PutObjectResult,
  type R2GetObjectResult,
  type R2HeadObjectResult,
  type R2ListedObject,
} from './r2-storage.ts';

export {
  r2Storage,
  CloudflareR2StorageAdapter,
  R2StorageError,
  clampSignedUrlTtl,
  inferMimeTypeFromKey,
  normalizeAndValidateObjectKey,
  pruneExpiredLocalVaultObjects,
  verifyLocalSignedUrl,
  writeLocalVaultObject,
  type R2SignedUrlResult,
  type R2PutObjectResult,
  type R2GetObjectResult,
  type R2HeadObjectResult,
  type R2ListedObject,
};

const ALGORITHM = 'aes-256-gcm';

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

function isBlockedIpv4Address(address: string): boolean {
  const [a, b, c] = address.split('.').map(Number);
  return (
    a === 0 || a === 10 || a === 127 || a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && ((b === 0 && (c === 0 || c === 2)) || (b === 88 && c === 99) || b === 168)) ||
    (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) ||
    (a === 203 && b === 0 && c === 113)
  );
}

function ipv6Words(address: string): number[] | null {
  let normalized = address.toLowerCase();
  const dottedTail = normalized.match(/(\d{1,3}(?:\.\d{1,3}){3})$/);
  if (dottedTail) {
    const octets = dottedTail[1].split('.').map(Number);
    if (octets.some((part) => part < 0 || part > 255)) return null;
    const high = ((octets[0] << 8) | octets[1]).toString(16);
    const low = ((octets[2] << 8) | octets[3]).toString(16);
    normalized = normalized.slice(0, -dottedTail[1].length) + high + ':' + low;
  }
  const halves = normalized.split('::');
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(':') : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const missing = 8 - left.length - right.length;
  if ((halves.length === 1 && missing !== 0) || (halves.length === 2 && missing < 1)) return null;
  const parts = [...left, ...Array(halves.length === 2 ? missing : 0).fill('0'), ...right];
  if (parts.length !== 8 || parts.some((part) => !/^[0-9a-f]{1,4}$/.test(part))) return null;
  return parts.map((part) => Number.parseInt(part, 16));
}

function isBlockedIpv6Address(address: string): boolean {
  const words = ipv6Words(address);
  if (!words) return true;
  const first = words[0];
  if (
    words.slice(0, 7).every((word) => word === 0) ||
    (first & 0xfe00) === 0xfc00 ||
    (first & 0xffc0) === 0xfe80 ||
    (first & 0xff00) === 0xff00 ||
    (first === 0x2001 && ((words[1] & 0xfe00) === 0 || words[1] === 0x0db8)) ||
    (first === 0x0064 && words[1] === 0xff9b && (words[2] === 1 || (words[2] === 0 && words[3] === 0 && words[4] === 0 && words[5] === 0))) ||
    (first === 0x0100 && words[1] === 0 && words[2] === 0 && words[3] === 0) ||
    (first === 0x3fff && (words[1] & 0xf000) === 0) ||
    first === 0x2002
  ) return true;

  const ipv4Compatible = words.slice(0, 6).every((word) => word === 0);
  if (ipv4Compatible) {
    const address4 = [
      words[6] >> 8, words[6] & 0xff, words[7] >> 8, words[7] & 0xff,
    ].join('.');
    return isBlockedIpv4Address(address4);
  }

  const ipv4Mapped = words.slice(0, 5).every((word) => word === 0) && words[5] === 0xffff;
  if (ipv4Mapped) {
    const address4 = [
      words[6] >> 8, words[6] & 0xff, words[7] >> 8, words[7] & 0xff,
    ].join('.');
    return isBlockedIpv4Address(address4);
  }
  return false;
}

/**
 * Reads a response body without allowing an untrusted upstream to exceed a byte budget.
 * The Content-Length check is only an early rejection; the streamed byte count is authoritative.
 */
export async function readResponseBodyWithLimit(
  response: Response,
  maxBytes: number
): Promise<Buffer | null> {
  if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0 || !response.body) return null;
  const declaredLength = response.headers.get('content-length');
  if (declaredLength !== null) {
    const declared = Number(declaredLength);
    if (!Number.isSafeInteger(declared) || declared < 0 || declared > maxBytes) {
      await response.body.cancel().catch(() => undefined);
      return null;
    }
  }
  const reader = response.body.getReader();
  const chunks: Buffer[] = [];
  let totalBytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel().catch(() => undefined);
        return null;
      }
      chunks.push(Buffer.from(value));
    }
  } catch {
    await reader.cancel().catch(() => undefined);
    return null;
  }
  return totalBytes > 0 ? Buffer.concat(chunks, totalBytes) : null;
}


/**
 * Reads and parses an upstream JSON response under a strict byte budget.
 * Oversized, empty, unreadable, and malformed responses return null; JSON is never truncated.
 */
export async function readJsonResponseWithLimit<T = unknown>(
  response: Response,
  maxBytes: number
): Promise<T | null> {
  const bytes = await readResponseBodyWithLimit(response, maxBytes);
  if (!bytes) return null;
  try {
    return JSON.parse(bytes.toString('utf8')) as T;
  } catch {
    return null;
  }
}

/**
 * Reads and parses a JSON request body under a strict byte budget.
 * Content-Length is an early rejection only; streamed bytes are authoritative.
 */
export async function readJsonRequestBodyWithLimit<T = Record<string, any>>(
  request: Request,
  maxBytes: number
): Promise<
  | { ok: true; body: T }
  | { ok: false; status: 400 | 413; error: string }
> {
  if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0) {
    throw new Error('JSON request body limit must be a positive safe integer.');
  }
  const declaredHeader = request.headers.get('content-length');
  if (declaredHeader !== null) {
    if (!/^\d+$/.test(declaredHeader.trim())) {
      return { ok: false, status: 400, error: 'Invalid request body length.' };
    }
    const declared = Number(declaredHeader);
    if (!Number.isSafeInteger(declared) || declared > maxBytes) {
      await request.body?.cancel().catch(() => undefined);
      return { ok: false, status: 413, error: 'Request body is too large.' };
    }
  }
  if (!request.body) {
    return { ok: false, status: 400, error: 'Request body must contain valid JSON.' };
  }
  const reader = request.body.getReader();
  const chunks: Buffer[] = [];
  let totalBytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel().catch(() => undefined);
        return { ok: false, status: 413, error: 'Request body is too large.' };
      }
      chunks.push(Buffer.from(value));
    }
  } catch {
    await reader.cancel().catch(() => undefined);
    return { ok: false, status: 400, error: 'Unable to read request body.' };
  }
  if (totalBytes === 0) {
    return { ok: false, status: 400, error: 'Request body must contain valid JSON.' };
  }
  try {
    const body = JSON.parse(Buffer.concat(chunks, totalBytes).toString('utf8')) as T;
    if (body === null || typeof body !== 'object' || Array.isArray(body)) {
      return { ok: false, status: 400, error: 'Request body must be a JSON object.' };
    }
    return { ok: true, body };
  } catch {
    return { ok: false, status: 400, error: 'Request body contains malformed JSON.' };
  }
}

/**
 * Validates external URLs and rejects private, loopback, link-local, and metadata addresses.
 * Callers that fetch the URL must also reject redirects or validate each redirect target.
 */
type SafeDnsAddress = { address: string; family: number };
type SafeDnsCallback = (
  error: NodeJS.ErrnoException | null,
  address: string | SafeDnsAddress[],
  family?: number
) => void;

/**
 * Resolves every DNS answer at socket-connect time and rejects the entire
 * hostname if any answer is private or special-use. The returned address is
 * the address used by Undici for that same connection, avoiding a separate
 * preflight lookup / connection-time DNS race.
 */
export function createSafeExternalDnsLookup(
  resolver: (
    hostname: string,
    options: { all: true; verbatim: true },
    callback: (error: NodeJS.ErrnoException | null, addresses: SafeDnsAddress[]) => void
  ) => void = dnsLookup as unknown as (
    hostname: string,
    options: { all: true; verbatim: true },
    callback: (error: NodeJS.ErrnoException | null, addresses: SafeDnsAddress[]) => void
  ) => void
) {
  return (
    hostname: string,
    options: { all?: boolean } | number,
    callback: SafeDnsCallback
  ) => {
    resolver(hostname, { all: true, verbatim: true }, (error, addresses) => {
      if (error) return callback(error, '');
      if (!addresses.length || addresses.some(({ address }) => {
        const version = isIP(address);
        return version === 0 ||
          (version === 4 && isBlockedIpv4Address(address)) ||
          (version === 6 && isBlockedIpv6Address(address));
      })) {
        const blocked = new Error('DNS resolution returned a private or special-use address.') as NodeJS.ErrnoException;
        blocked.code = 'EACCES';
        return callback(blocked, '');
      }
      const all = typeof options === 'object' && options.all === true;
      if (all) return callback(null, addresses);
      const selected = addresses[0];
      return callback(null, selected.address, selected.family);
    });
  };
}

const safeExternalDispatcher = new Agent({
  connections: 4,
  connect: { lookup: createSafeExternalDnsLookup() },
});

/**
 * Fetch an untrusted external URL with DNS validation bound to the actual
 * socket connection. Callers handling redirects must use redirect='manual'
 * and invoke this helper again for each Location; automatic following is
 * deliberately rejected.
 */
export async function fetchSafeExternalUrl(
  rawUrl: string | URL,
  init: RequestInit = {}
): Promise<Response> {
  const url = rawUrl instanceof URL ? rawUrl : new URL(rawUrl);
  const validation = validateSafeExternalUrl(url.toString());
  if (!validation.valid) {
    throw new Error(`URL is not allowed: ${validation.reason || 'unsafe address'}`);
  }
  if (init.redirect === 'follow') {
    throw new Error('Automatic redirects are not permitted for safe external fetches.');
  }
  const safeFetch = globalThis.fetch as unknown as (
    input: URL,
    options: RequestInit & { dispatcher: Agent }
  ) => Promise<Response>;
  return safeFetch(url, {
    ...init,
    redirect: init.redirect ?? 'error',
    dispatcher: safeExternalDispatcher,
  } as RequestInit & { dispatcher: Agent });
}

export function validateSafeExternalUrl(rawUrl: string): { valid: boolean; reason?: string } {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return { valid: false, reason: 'Only HTTP/HTTPS protocols are permitted.' };
    }
    if (parsed.username || parsed.password || parsed.port) {
      return { valid: false, reason: 'Embedded credentials and custom ports are not permitted.' };
    }
    const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
    if (
      hostname === 'localhost' || hostname.endsWith('.localhost') ||
      hostname.endsWith('.local') || hostname.endsWith('.internal') ||
      hostname === 'metadata' || hostname === 'metadata.google.internal'
    ) {
      return { valid: false, reason: 'Internal or metadata host is not permitted.' };
    }
    const ipVersion = isIP(hostname);
    if (
      (ipVersion === 4 && isBlockedIpv4Address(hostname)) ||
      (ipVersion === 6 && isBlockedIpv6Address(hostname))
    ) {
      return { valid: false, reason: 'Private or special-use IP address is not permitted.' };
    }
    return { valid: true };
  } catch {
    return { valid: false, reason: 'Malformed URL.' };
  }
}

export async function readObjectFromR2OrLocalVault(
  objectKey: string,
  maxBytes = 512 * 1024 * 1024
): Promise<{
  buffer: Buffer;
  contentType: string;
  source: 'cloudflare_r2' | 'local_vault';
} | null> {
  const result = await r2Storage.getObject(objectKey, maxBytes);
  if (!result) return null;
  return {
    buffer: result.buffer,
    contentType: result.contentType,
    source: result.source,
  };
}

export async function headObjectFromR2OrLocalVault(objectKey: string): Promise<R2HeadObjectResult> {
  return r2Storage.headObject(objectKey);
}

export async function deleteObjectFromR2AndLocalVault(objectKey: string) {
  return r2Storage.deleteObject(objectKey);
}

export async function listObjectsFromR2OrLocalVault(params?: {
  prefix?: string;
  maxKeys?: number;
}) {
  return r2Storage.listObjects(params);
}

export function getR2PublicUrl(objectKey: string): string | null {
  return r2Storage.getPublicUrl(objectKey);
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
  responseContentDisposition?: string;
}): Promise<R2SignedUrlResult> {
  return r2Storage.generateSignedUrl(params);
}

export async function renewStoredMediaUrl(params: {
  objectKey: string;
  storageProvider: 'cloudflare_r2' | 'local_signed';
  contentType?: string;
  expiresInSec?: number;
}): Promise<string> {
  const signed = await generateSignedMediaUrl({
    objectKey: params.objectKey,
    operation: 'get',
    contentType: params.contentType,
    expiresInSec: params.expiresInSec ?? 7 * 24 * 3600,
    forceLocalSigned: params.storageProvider === 'local_signed',
  });
  if (signed.storageProvider !== params.storageProvider) {
    throw new Error(
      `Cannot renew ${params.storageProvider} media URL while that storage provider is unavailable.`
    );
  }
  return signed.signedUrl;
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
  metadata?: Record<string, string>;
}): Promise<R2PutObjectResult> {
  return r2Storage.putObject(params);
}

/**
 * Downloads an external MP4 to bounded temporary disk storage, then streams that file
 * into R2. This avoids holding large provider responses and a second concatenated Buffer
 * in Render's memory while preserving exact byte-count verification.
 */
export async function downloadAndStoreExternalVideoToR2(params: {
  sourceUrl: string;
  objectKey: string;
  maxBytes?: number;
  timeoutMs?: number;
}): Promise<R2PutObjectResult> {
  const safe = validateSafeExternalUrl(params.sourceUrl);
  if (!safe.valid) throw new Error('External video URL failed safety validation.');
  let source: URL;
  try { source = new URL(params.sourceUrl); } catch { throw new Error('External video URL is malformed.'); }
  if (source.protocol !== 'https:' || source.username || source.password || source.port || source.hash) {
    throw new Error('External video URLs must use HTTPS without embedded credentials, custom ports, or fragments.');
  }

  const maxBytes = params.maxBytes ?? 512 * 1024 * 1024;
  if (!Number.isSafeInteger(maxBytes) || maxBytes <= 1024) {
    throw new Error('External video byte limit is invalid.');
  }
  const response = await fetchSafeExternalUrl(source, {
    signal: AbortSignal.timeout(params.timeoutMs ?? 30000),
    redirect: 'error',
  });
  if (!response.ok || !response.body) {
    throw new Error(`External video download failed with HTTP ${response.status}.`);
  }

  const contentType = (response.headers.get('content-type') || '')
    .split(';')[0].trim().toLowerCase();
  if (contentType && !['video/mp4', 'application/octet-stream', 'binary/octet-stream'].includes(contentType)) {
    throw new Error(`External video endpoint returned unexpected content type: ${contentType}.`);
  }
  const declaredHeader = response.headers.get('content-length');
  const declaredSize = declaredHeader === null ? null : Number(declaredHeader);
  if (declaredSize !== null &&
      (!Number.isSafeInteger(declaredSize) || declaredSize < 0 || declaredSize > maxBytes)) {
    throw new Error('External video returned an invalid or oversized Content-Length.');
  }

  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'storyframe-video-ingest-'));
  const filePath = path.join(tempDir, 'source.mp4');
  let received = 0;
  const limiter = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      received += chunk.byteLength;
      if (received > maxBytes) {
        callback(new Error('External MP4 exceeds the configured byte limit.'));
        return;
      }
      callback(null, chunk);
    },
  });

  try {
    await pipeline(
      Readable.fromWeb(response.body as never),
      limiter,
      createWriteStream(filePath, { flags: 'wx' })
    );
    if (received <= 1024 || (declaredSize !== null && received !== declaredSize)) {
      throw new Error('External MP4 is empty, incomplete, or truncated.');
    }
    const fileStat = await fs.stat(filePath);
    if (fileStat.size !== received) throw new Error('Temporary MP4 size verification failed.');
    const uploaded = await uploadMediaFileToR2({
      objectKey: params.objectKey,
      filePath,
      sizeBytes: received,
      contentType: 'video/mp4',
    });
    if (uploaded.sizeBytes !== received) throw new Error('R2 upload size did not match the downloaded MP4.');
    return uploaded;
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
}

/** Uploads a verified temporary media file to R2 without buffering it into process memory. */
export async function uploadMediaFileToR2(params: {
  objectKey: string;
  filePath: string;
  sizeBytes: number;
  contentType: string;
  expiresInSec?: number;
  metadata?: Record<string, string>;
}): Promise<R2PutObjectResult> {
  return r2Storage.putFileObject(params);
}

export const MAX_SCENE_IMAGE_DATA_URI_BYTES = 25 * 1024 * 1024;

export function decodeDataUriImage(
  dataUri: string
): { buffer: Buffer; mimeType: string; ext: string } | null {
  // Bound the encoded input before regex matching/base64 allocation, then verify
  // the decoded size because base64 padding and malformed payloads vary.
  const maxEncodedLength = Math.ceil(MAX_SCENE_IMAGE_DATA_URI_BYTES / 3) * 4;
  if (typeof dataUri !== 'string' || dataUri.length > maxEncodedLength + 128) return null;
  const match = /^data:(image\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/=]+)$/i.exec(dataUri.trim());
  if (!match) return null;
  const mimeType = match[1].toLowerCase();
  const buffer = Buffer.from(match[2], 'base64');
  if (buffer.length === 0 || buffer.length > MAX_SCENE_IMAGE_DATA_URI_BYTES) return null;
  const ext =
    mimeType.includes('jpeg') || mimeType.includes('jpg')
      ? 'jpg'
      : mimeType.includes('webp')
      ? 'webp'
      : 'png';
  return { buffer, mimeType, ext };
}

/**
 * Persists a generated scene image (data: URI or external HTTPS image) into Cloudflare R2
 * (or signed local vault fallback) so PostgreSQL rows store clean signed URLs instead of giant base64 strings.
 */
export async function persistSceneImageToR2(params: {
  imageUrl: string;
  objectKeyPrefix: string;
  expiresInSec?: number;
}): Promise<{
  mediaUrl: string;
  objectKey: string;
  storageProvider: 'cloudflare_r2' | 'local_signed' | 'external';
  mimeType: string;
  sizeBytes: number;
  uploadedToR2: boolean;
}> {
  const cleanUrl = (params.imageUrl || '').trim();
  const expiresInSec = params.expiresInSec ?? 7 * 24 * 3600;

  let imageBuffer: Buffer | null = null;
  let mimeType = 'image/jpeg';
  let ext = 'jpg';

  const decodedData = decodeDataUriImage(cleanUrl);
  if (decodedData) {
    imageBuffer = decodedData.buffer;
    mimeType = decodedData.mimeType;
    ext = decodedData.ext;
  } else if (cleanUrl.startsWith('https://')) {
    const safeCheck = validateSafeExternalUrl(cleanUrl);
    if (safeCheck.valid) {
      const dlRes = await fetchSafeExternalUrl(cleanUrl, {
        signal: AbortSignal.timeout(10000),
        redirect: 'error',
      }).catch(() => null);
      if (dlRes?.ok) {
        const ct = (dlRes.headers.get('content-type') || 'image/jpeg')
          .split(';')[0]
          .trim()
          .toLowerCase();
        if (ct.startsWith('image/')) {
          const imageBytes = await readResponseBodyWithLimit(dlRes, 25 * 1024 * 1024);
          if (imageBytes && imageBytes.byteLength > 256) {
            imageBuffer = imageBytes;
            mimeType = ct;
            ext = ct.includes('png') ? 'png' : ct.includes('webp') ? 'webp' : 'jpg';
          }
        }
      }
    }
  }

  const normalizedPrefix = params.objectKeyPrefix.replace(/^\/+/, '').replace(/\.[a-z0-9]+$/i, '');
  const objectKey = `${normalizedPrefix}.${ext}`;

  if (imageBuffer && imageBuffer.byteLength > 0) {
    const uploaded = await uploadMediaBufferToR2({
      objectKey,
      body: imageBuffer,
      contentType: mimeType,
      expiresInSec,
    });
    return {
      mediaUrl: uploaded.signedUrl,
      objectKey: uploaded.objectKey,
      storageProvider: uploaded.storageProvider,
      mimeType,
      sizeBytes: uploaded.sizeBytes,
      uploadedToR2: uploaded.uploadedToR2,
    };
  }

  return {
    mediaUrl: cleanUrl,
    objectKey,
    storageProvider: 'external',
    mimeType,
    sizeBytes: 0,
    uploadedToR2: false,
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

export const INLINE_MEDIA_PLACEHOLDER = '__inline_media__';

export type InlineMediaTable = 'projects' | 'scenes' | 'assets';
export type InlineMediaColumn =
  | 'thumbnail_url'
  | 'image_url'
  | 'audio_clip_url'
  | 'video_clip_url'
  | 'media_url';

const VALID_INLINE_TABLE_COLS: Record<InlineMediaTable, ReadonlySet<InlineMediaColumn>> = {
  projects: new Set<InlineMediaColumn>(['thumbnail_url']),
  scenes: new Set<InlineMediaColumn>(['image_url', 'audio_clip_url', 'video_clip_url']),
  assets: new Set<InlineMediaColumn>(['media_url']),
};

export function isAllowedInlineMediaTarget(
  table: string,
  col: string
): table is InlineMediaTable {
  if (!(table in VALID_INLINE_TABLE_COLS)) return false;
  return VALID_INLINE_TABLE_COLS[table as InlineMediaTable].has(col as InlineMediaColumn);
}

export function signedMediaUrlReferencesObjectKey(mediaUrl: string, objectKey: string): boolean {
  if (!mediaUrl || !objectKey) return false;
  try {
    const url = new URL(mediaUrl, 'https://storyframe.invalid');
    if (url.pathname === '/api/storage/signed') {
      return url.searchParams.get('key') === objectKey && url.searchParams.get('op') === 'get';
    }
    return (
      url.searchParams.has('X-Amz-Signature') &&
      decodeURIComponent(url.pathname).replace(/^\/+/, '').endsWith(objectKey)
    );
  } catch {
    return false;
  }
}

export function decodeDataUriBinary(
  dataUri: string
): { buffer: Buffer; mimeType: string } | null {
  const trimmed = (dataUri || '').trim();
  const commaIdx = trimmed.indexOf(',');
  if (!trimmed.startsWith('data:') || commaIdx === -1) return null;
  const header = trimmed.slice(5, commaIdx);
  if (!/;base64$/i.test(header)) return null;
  const mimeType = header.replace(/;base64$/i, '').trim().toLowerCase() || 'application/octet-stream';
  if (!/^[a-z0-9/+.-]+$/i.test(mimeType)) return null;
  const b64Payload = trimmed.slice(commaIdx + 1).replace(/\s+/g, '');
  if (!b64Payload) return null;
  return {
    buffer: Buffer.from(b64Payload, 'base64'),
    mimeType,
  };
}

export function createSignedInlineMediaUrl(params: {
  table: InlineMediaTable;
  col: InlineMediaColumn;
  id: number;
  uid: string;
  expiresInSec?: number;
}): string {
  const ttlSec = params.expiresInSec ?? 24 * 3600;
  const exp = Math.floor(Date.now() / 1000) + ttlSec;
  const payload = `inline-media:${params.table}:${params.col}:${params.id}:${params.uid}:${exp}`;
  const sig = crypto.createHmac('sha256', getDerivedEncryptionKey()).update(payload).digest('hex');
  return `/api/studio/media?table=${encodeURIComponent(params.table)}&col=${encodeURIComponent(
    params.col
  )}&id=${params.id}&uid=${encodeURIComponent(params.uid)}&exp=${exp}&sig=${sig}`;
}

export function verifySignedInlineMediaUrl(params: {
  table: string;
  col: string;
  id: string;
  uid: string;
  exp: string;
  sig: string;
}): boolean {
  if (!isAllowedInlineMediaTarget(params.table, params.col)) return false;
  const idNum = Number(params.id);
  const expNum = Number(params.exp);
  if (!Number.isInteger(idNum) || idNum <= 0 || !params.uid || !expNum) return false;
  if (Math.floor(Date.now() / 1000) > expNum) return false;

  const payload = `inline-media:${params.table}:${params.col}:${idNum}:${params.uid}:${expNum}`;
  const expectedSig = crypto
    .createHmac('sha256', getDerivedEncryptionKey())
    .update(payload)
    .digest('hex');

  try {
    const a = Buffer.from(params.sig, 'hex');
    const b = Buffer.from(expectedSig, 'hex');
    return a.length > 0 && a.length === b.length && crypto.timingSafeEqual(a, b);
  } catch {
    return false;
  }
}
