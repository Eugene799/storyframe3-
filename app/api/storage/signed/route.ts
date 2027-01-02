import path from 'node:path';
import { NextRequest, NextResponse } from 'next/server';
import {
  verifyBearerToken,
  toApiErrorResponse,
  ForbiddenError,
} from '@/src/lib/firebase-admin.ts';
import { verifyProjectOwnership } from '@/src/lib/studio-repository.ts';
import {
  r2Storage,
  generateSignedMediaUrl,
  verifyLocalSignedUrl,
  readObjectFromR2OrLocalVault,
  headObjectFromR2OrLocalVault,
  deleteObjectFromR2AndLocalVault,
  uploadMediaBufferToR2,
  readResponseBodyWithLimit,
  readJsonRequestBodyWithLimit,
  clampSignedUrlTtl,
  inferMimeTypeFromKey,
  normalizeAndValidateObjectKey,
} from '@/src/lib/crypto-and-storage.ts';

const MAX_UPLOAD_BYTES = 50 * 1024 * 1024; // 50 MB

async function assertAuthorizedStorageNamespace(rawKey: string, userUid: string): Promise<string> {
  let cleanKey: string;
  try {
    cleanKey = normalizeAndValidateObjectKey(rawKey);
  } catch (error) {
    throw new ForbiddenError(
      error instanceof Error ? error.message : 'Invalid storage object key.'
    );
  }
  const isUserVaultKey =
    cleanKey.startsWith(`vault/${userUid}/`) || cleanKey.startsWith(`renders/${userUid}/`);
  const projectMatch = cleanKey.match(/^projects\/(\d+)\//);
  let isOwnedProjectKey = false;
  if (projectMatch) {
    isOwnedProjectKey = await verifyProjectOwnership(Number(projectMatch[1]), userUid);
  }
  if (!isUserVaultKey && !isOwnedProjectKey) {
    throw new ForbiddenError(
      'You can only access or sign storage keys inside your own vault or owned projects.'
    );
  }
  return cleanKey;
}

export async function HEAD(req: NextRequest) {
  const { searchParams } = new URL(req.url);
  const key = (searchParams.get('key') || '').trim();
  const op = (searchParams.get('op') || 'get').trim();
  const exp = (searchParams.get('exp') || '').trim();
  const sig = (searchParams.get('sig') || '').trim();

  if (!key || !exp || !sig || op !== 'get') {
    return new NextResponse(null, { status: 403 });
  }
  if (key.includes('..') || key.startsWith('/') || key.includes('\\')) {
    return new NextResponse(null, { status: 403 });
  }
  if (!verifyLocalSignedUrl(key, 'get', exp, sig)) {
    return new NextResponse(null, { status: 403 });
  }

  const head = await headObjectFromR2OrLocalVault(key);
  if (!head.exists) {
    return new NextResponse(null, { status: 404 });
  }

  return new NextResponse(null, {
    status: 200,
    headers: {
      'Content-Type': head.contentType || inferMimeTypeFromKey(key),
      ...(typeof head.sizeBytes === 'number' ? { 'Content-Length': String(head.sizeBytes) } : {}),
      ...(head.etag ? { ETag: head.etag } : {}),
      'X-Storage-Source': head.source || 'local_vault',
      'Cache-Control': 'private, max-age=3600',
    },
  });
}

export async function GET(req: NextRequest) {
  const { searchParams } = new URL(req.url);
  const key = (searchParams.get('key') || '').trim();
  const op = (searchParams.get('op') || 'get').trim();
  const exp = (searchParams.get('exp') || '').trim();
  const sig = (searchParams.get('sig') || '').trim();
  const forceDownload = searchParams.get('download') === '1';

  // Strictly require key, expiration, and HMAC signature — never allow unsigned access
  if (!key || !exp || !sig || op !== 'get') {
    return NextResponse.json(
      { error: 'Missing or invalid signed media URL parameters (key, op=get, exp, and sig are required).' },
      { status: 403 }
    );
  }

  if (key.includes('..') || key.startsWith('/') || key.includes('\\')) {
    return NextResponse.json({ error: 'Invalid media object key.' }, { status: 403 });
  }

  const valid = verifyLocalSignedUrl(key, 'get', exp, sig);
  if (!valid) {
    return NextResponse.json(
      { error: 'Expired or invalid signed media URL signature.' },
      { status: 403 }
    );
  }

  const stored = await readObjectFromR2OrLocalVault(key);
  if (!stored) {
    return NextResponse.json(
      { error: 'Requested media asset was not found in storage.' },
      { status: 404 }
    );
  }

  const fileName = path.basename(key).replace(/[^a-zA-Z0-9._-]/g, '_');
  const disposition = forceDownload ? `attachment; filename="${fileName}"` : `inline; filename="${fileName}"`;

  return new NextResponse(new Uint8Array(stored.buffer), {
    status: 200,
    headers: {
      'Content-Type': stored.contentType,
      'Content-Length': String(stored.buffer.byteLength),
      'Content-Disposition': disposition,
      'Accept-Ranges': 'bytes',
      'X-Storage-Source': stored.source,
      'Cache-Control': 'private, max-age=3600',
    },
  });
}

export async function PUT(req: NextRequest) {
  const { searchParams } = new URL(req.url);
  const key = (searchParams.get('key') || '').trim();
  const op = (searchParams.get('op') || '').trim();
  const exp = (searchParams.get('exp') || '').trim();
  const sig = (searchParams.get('sig') || '').trim();

  if (!key || op !== 'put' || !exp || !sig) {
    return NextResponse.json(
      { error: 'Missing or invalid signed upload URL parameters.' },
      { status: 403 }
    );
  }
  if (key.includes('..') || key.startsWith('/') || key.includes('\\')) {
    return NextResponse.json({ error: 'Invalid media object key.' }, { status: 403 });
  }

  const valid = verifyLocalSignedUrl(key, 'put', exp, sig);
  if (!valid) {
    return NextResponse.json(
      { error: 'Expired or invalid signed upload signature.' },
      { status: 403 }
    );
  }

  const uploadBytes = await readResponseBodyWithLimit(
    new Response(req.body, { headers: req.headers }),
    MAX_UPLOAD_BYTES
  );
  if (!uploadBytes) {
    return NextResponse.json(
      { error: 'Uploaded media must be between 1 byte and 50 MB.' },
      { status: 400 }
    );
  }

  const contentType =
    req.headers.get('content-type')?.split(';')[0]?.trim() || inferMimeTypeFromKey(key);
  const stored = await uploadMediaBufferToR2({
    objectKey: key,
    body: uploadBytes,
    contentType,
  });

  return NextResponse.json({
    uploaded: true,
    uploadedToR2: stored.uploadedToR2,
    storageProvider: stored.storageProvider,
    bucketName: stored.bucketName,
    objectKey: stored.objectKey,
    signedDownloadUrl: stored.signedUrl,
    publicUrl: stored.publicUrl,
    sizeBytes: stored.sizeBytes,
  });
}

export async function POST(req: NextRequest) {
  try {
    const decoded = await verifyBearerToken(req.headers.get('authorization'));
    const parsedBody = await readJsonRequestBodyWithLimit(req, 262144);
    if (!parsedBody.ok) {
      return NextResponse.json({ error: parsedBody.error }, { status: parsedBody.status });
    }
    const body = parsedBody.body;
    const rawKey = String(body.objectKey || `vault/${decoded.uid}/asset_${Date.now()}.mp4`).trim();
    const operation = body.operation === 'put' ? 'put' : 'get';

    const cleanKey = await assertAuthorizedStorageNamespace(rawKey, decoded.uid);

    const requestedTtl =
      typeof body.expiresInSec === 'number' ? body.expiresInSec : Number(body.expiresInSec);
    const expiresInSec = clampSignedUrlTtl(Number.isFinite(requestedTtl) ? requestedTtl : 3600);

    const signed = await generateSignedMediaUrl({
      objectKey: cleanKey,
      operation,
      contentType: body.contentType || inferMimeTypeFromKey(cleanKey),
      expiresInSec,
      forceLocalSigned: body.forceLocalSigned === true,
      responseContentDisposition:
        typeof body.responseContentDisposition === 'string'
          ? body.responseContentDisposition.slice(0, 180)
          : undefined,
    });

    return NextResponse.json({
      ...signed,
      adapterDiagnostics: r2Storage.getDiagnostics(),
    });
  } catch (error: unknown) {
    return toApiErrorResponse(error, 'Failed to sign media URL');
  }
}

export async function DELETE(req: NextRequest) {
  try {
    const decoded = await verifyBearerToken(req.headers.get('authorization'));
    const { searchParams } = new URL(req.url);
    const rawKey = (searchParams.get('key') || '').trim();
    const cleanKey = await assertAuthorizedStorageNamespace(rawKey, decoded.uid);
    const deleted = await deleteObjectFromR2AndLocalVault(cleanKey);
    return NextResponse.json({ deleted: deleted.deletedLocal || deleted.deletedR2, ...deleted });
  } catch (error: unknown) {
    return toApiErrorResponse(error, 'Failed to delete storage object');
  }
}
