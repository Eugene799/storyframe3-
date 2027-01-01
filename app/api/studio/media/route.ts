import { NextRequest, NextResponse } from 'next/server';
import { eq, and } from 'drizzle-orm';
import { db } from '@/src/db/index.ts';
import { projects, scenes, assets } from '@/src/db/schema.ts';
import {
  verifySignedInlineMediaUrl,
  decodeDataUriBinary,
  validateSafeExternalUrl,
  type InlineMediaTable,
  type InlineMediaColumn,
} from '@/src/lib/crypto-and-storage.ts';

export async function GET(req: NextRequest) {
  const { searchParams } = new URL(req.url);
  const table = searchParams.get('table') || '';
  const col = searchParams.get('col') || '';
  const idStr = searchParams.get('id') || '';
  const uid = searchParams.get('uid') || '';
  const exp = searchParams.get('exp') || '';
  const sig = searchParams.get('sig') || '';

  if (
    !verifySignedInlineMediaUrl({
      table,
      col,
      id: idStr,
      uid,
      exp,
      sig,
    })
  ) {
    return NextResponse.json({ error: 'Invalid or expired media token.' }, { status: 403 });
  }

  const recordId = Number(idStr);
  const typedTable = table as InlineMediaTable;
  const typedCol = col as InlineMediaColumn;

  let rawMediaValue: string | null = null;

  try {
    if (typedTable === 'assets') {
      const [row] = await db
        .select({ mediaUrl: assets.mediaUrl })
        .from(assets)
        .where(and(eq(assets.id, recordId), eq(assets.userUid, uid)))
        .limit(1);
      rawMediaValue = row?.mediaUrl ?? null;
    } else if (typedTable === 'projects') {
      const [row] = await db
        .select({ thumbnailUrl: projects.thumbnailUrl })
        .from(projects)
        .where(and(eq(projects.id, recordId), eq(projects.userUid, uid)))
        .limit(1);
      rawMediaValue = row?.thumbnailUrl ?? null;
    } else if (typedTable === 'scenes') {
      const selectCol =
        typedCol === 'image_url'
          ? scenes.imageUrl
          : typedCol === 'audio_clip_url'
          ? scenes.audioClipUrl
          : scenes.videoClipUrl;

      const [row] = await db
        .select({ val: selectCol })
        .from(scenes)
        .innerJoin(projects, eq(scenes.projectId, projects.id))
        .where(and(eq(scenes.id, recordId), eq(projects.userUid, uid)))
        .limit(1);
      rawMediaValue = row?.val ?? null;
    }
  } catch (error) {
    console.error('Failed to stream inline studio media:', error);
    return NextResponse.json({ error: 'Failed to load media object.' }, { status: 500 });
  }

  if (!rawMediaValue) {
    return NextResponse.json({ error: 'Media object not found.' }, { status: 404 });
  }

  if (rawMediaValue.startsWith('data:')) {
    const decoded = decodeDataUriBinary(rawMediaValue);
    if (!decoded) {
      return NextResponse.json({ error: 'Corrupt inline media payload.' }, { status: 422 });
    }
    return new NextResponse(new Uint8Array(decoded.buffer), {
      status: 200,
      headers: {
        'Content-Type': decoded.mimeType,
        'Content-Length': String(decoded.buffer.byteLength),
        'Cache-Control': 'private, max-age=3600',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  }

  if (rawMediaValue.startsWith('/')) {
    if (rawMediaValue.startsWith('//') || rawMediaValue.startsWith('/\\')) {
      return NextResponse.json({ error: 'Unsupported media URI.' }, { status: 400 });
    }
    const requestOrigin = new URL(req.url).origin;
    const target = new URL(rawMediaValue, requestOrigin);
    if (target.origin !== requestOrigin) {
      return NextResponse.json({ error: 'Unsupported media URI.' }, { status: 400 });
    }
    return NextResponse.redirect(target);
  }

  if (validateSafeExternalUrl(rawMediaValue).valid) {
    return NextResponse.redirect(rawMediaValue);
  }

  return NextResponse.json({ error: 'Unsupported media URI.' }, { status: 400 });
}
