import path from 'node:path';
import { NextRequest, NextResponse } from 'next/server';
import {
  verifyBearerToken,
  toApiErrorResponse,
  ForbiddenError,
} from '@/src/lib/firebase-admin.ts';
import { verifyProjectOwnership } from '@/src/lib/studio-repository.ts';
import {
  generateSignedMediaUrl,
  verifyLocalSignedUrl,
  readObjectFromR2OrLocalVault,
  writeLocalVaultObject,
} from '@/src/lib/crypto-and-storage.ts';

const MAX_UPLOAD_BYTES = 50 * 1024 * 1024; // 50 MB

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

  const arrBuf = await req.arrayBuffer();
  if (arrBuf.byteLength === 0 || arrBuf.byteLength > MAX_UPLOAD_BYTES) {
    return NextResponse.json(
      { error: 'Uploaded media must be between 1 byte and 50 MB.' },
      { status: 400 }
    );
  }

  await writeLocalVaultObject(key, Buffer.from(arrBuf));
  return NextResponse.json({
    uploaded: true,
    objectKey: key,
    sizeBytes: arrBuf.byteLength,
  });
}

export async function POST(req: NextRequest) {
  try {
    const decoded = await verifyBearerToken(req.headers.get('authorization'));
    const body = await req.json();
    const rawKey = String(body.objectKey || `vault/${decoded.uid}/asset_${Date.now()}.mp4`).trim();
    const operation = body.operation === 'put' ? 'put' : 'get';

    // Reject path traversal sequences
    if (rawKey.includes('..') || rawKey.startsWith('/') || rawKey.includes('\\')) {
      throw new ForbiddenError('Invalid media object key path.');
    }

    // Confine object keys strictly to the authenticated user's namespace or an owned project
    const isUserVaultKey =
      rawKey.startsWith(`vault/${decoded.uid}/`) ||
      rawKey.startsWith(`renders/${decoded.uid}/`);
    const projectMatch = rawKey.match(/^projects\/(\d+)\//);
    let isOwnedProjectKey = false;
    if (projectMatch) {
      isOwnedProjectKey = await verifyProjectOwnership(Number(projectMatch[1]), decoded.uid);
    }

    if (!isUserVaultKey && !isOwnedProjectKey) {
      throw new ForbiddenError('You can only sign storage keys inside your own vault or owned projects.');
    }

    const signed = await generateSignedMediaUrl({
      objectKey: rawKey,
      operation,
      contentType: body.contentType || 'video/mp4',
      expiresInSec: 3600,
    });

    return NextResponse.json(signed);
  } catch (error: unknown) {
    return toApiErrorResponse(error, 'Failed to sign media URL');
  }
}
