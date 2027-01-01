import { NextRequest, NextResponse } from 'next/server';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  verifyBearerToken,
  toApiErrorResponse,
  ForbiddenError,
} from '@/src/lib/firebase-admin.ts';
import { verifyProjectOwnership } from '@/src/lib/studio-repository.ts';
import { db } from '@/src/db/index.ts';
import { projects, scenes } from '@/src/db/schema.ts';
import { eq } from 'drizzle-orm';
import {
  uploadMediaBufferToR2,
  fetchSafeExternalUrl,
  readResponseBodyWithLimit,
  readJsonRequestBodyWithLimit,
  validateSafeExternalUrl,
} from '@/src/lib/crypto-and-storage.ts';
import { burnThumbnailCoverJpg } from '@/src/lib/zip-and-thumbnail-kit.ts';
import { enforceRateLimit } from '@/src/lib/rate-limit.ts';

const PUBLIC_ROOT = path.resolve(process.cwd(), 'public');
const FALLBACK_HERO = path.resolve(
  PUBLIC_ROOT,
  'assets/images/scene_cyberpunk_laboratory_1796698003884.jpg'
);

async function resolveImageToTempPath(
  rawUrl: string | null | undefined,
  tmpDir: string
): Promise<string> {
  if (!rawUrl) return FALLBACK_HERO;

  if (rawUrl.startsWith('data:image/')) {
    const match = rawUrl.match(/^data:image\/([a-zA-Z0-9+.-]+);base64,([A-Za-z0-9+/=\s]+)$/);
    if (match && match[2].length <= Math.ceil((20 * 1024 * 1024 * 4) / 3)) {
      const bytes = Buffer.from(match[2].replace(/\s+/g, ''), 'base64');
      if (bytes.byteLength > 0 && bytes.byteLength <= 20 * 1024 * 1024) {
        const ext = match[1].includes('png') ? 'png' : match[1].includes('webp') ? 'webp' : 'jpg';
        const dest = path.join(tmpDir, `source.${ext}`);
        await fs.writeFile(dest, bytes);
        return dest;
      }
    }
  }

  if (rawUrl.startsWith('/assets/')) {
    const cleaned = rawUrl.split('?')[0].replace(/^\/+/, '');
    if (!cleaned.includes('..') && !cleaned.includes('\\')) {
      const resolved = path.resolve(PUBLIC_ROOT, cleaned);
      if (resolved.startsWith(PUBLIC_ROOT + path.sep)) {
        try {
          await fs.access(resolved);
          return resolved;
        } catch {
          // fallback below
        }
      }
    }
  }

  if (rawUrl.startsWith('http://') || rawUrl.startsWith('https://')) {
    const safe = validateSafeExternalUrl(rawUrl);
    if (safe.valid) {
      try {
        const res = await fetchSafeExternalUrl(rawUrl, {
          signal: AbortSignal.timeout(8000),
          redirect: 'error',
        });
        if (res.ok) {
          const buf = await readResponseBodyWithLimit(res, 20 * 1024 * 1024);
          if (buf && buf.byteLength > 256) {
            const dest = path.join(tmpDir, 'remote_hero.jpg');
            await fs.writeFile(dest, buf);
            return dest;
          }
        }
      } catch {
        // fallback below
      }
    }
  }

  return FALLBACK_HERO;
}

export async function POST(req: NextRequest) {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sf-thumb-api-'));
  try {
    const decoded = await verifyBearerToken(req.headers.get('authorization'));
    enforceRateLimit({
      userUid: decoded.uid,
      bucket: 'thumbnail_cover',
      maxRequests: 20,
      windowMs: 60_000,
      label: 'thumbnail cover burn',
    });

    const parsedBody = await readJsonRequestBodyWithLimit(req, 29360128);
    if (!parsedBody.ok) {
      return NextResponse.json({ error: parsedBody.error }, { status: parsedBody.status });
    }
    const body = parsedBody.body;
    const projectId = Number(body.projectId || 0);
    if (!projectId || !(await verifyProjectOwnership(projectId, decoded.uid))) {
      throw new ForbiddenError('You do not have permission to generate a thumbnail cover for this project.');
    }

    const [projectRow] = await db
      .select()
      .from(projects)
      .where(eq(projects.id, projectId))
      .limit(1);
    if (!projectRow) {
      return NextResponse.json({ error: 'Project not found.' }, { status: 404 });
    }

    const projectScenes = await db
      .select({ sceneNumber: scenes.sceneNumber, imageUrl: scenes.imageUrl })
      .from(scenes)
      .where(eq(scenes.projectId, projectId));
    const firstSceneImg = [...projectScenes].sort((a, b) => a.sceneNumber - b.sceneNumber)[0]?.imageUrl;

    const sourceUrl = String(body.sourceImageUrl || projectRow.thumbnailUrl || firstSceneImg || '');
    const sourcePath = await resolveImageToTempPath(sourceUrl, tmpDir);
    const titleText = String(body.titleText || projectRow.title || 'WATCH NOW').trim().slice(0, 64);
    const badgeText = String(body.badgeText || '').trim().slice(0, 28);
    const aspectRatio = ['16:9', '9:16', '1:1'].includes(String(body.aspectRatio || ''))
      ? String(body.aspectRatio)
      : projectRow.aspectRatio || '16:9';

    const jpgBuffer = await burnThumbnailCoverJpg({
      sourceImagePath: sourcePath,
      titleText,
      badgeText,
      aspectRatio,
    });

    const objectKey = `projects/${projectId}/thumbnails/cover_${Date.now()}.jpg`;
    const uploaded = await uploadMediaBufferToR2({
      objectKey,
      body: jpgBuffer,
      contentType: 'image/jpeg',
    });
    const dataUrl = `data:image/jpeg;base64,${jpgBuffer.toString('base64')}`;
    const thumbnailUrl = uploaded.signedUrl || dataUrl;

    const prevTimeline =
      projectRow.timelineStateJson && typeof projectRow.timelineStateJson === 'object'
        ? (projectRow.timelineStateJson as Record<string, unknown>)
        : {};

    await db
      .update(projects)
      .set({
        thumbnailUrl,
        timelineStateJson: {
          ...prevTimeline,
          burnedThumbnailUrl: thumbnailUrl,
          burnedThumbnailText: titleText,
          burnedThumbnailBadge: badgeText,
        },
        updatedAt: new Date(),
      })
      .where(eq(projects.id, projectId));

    return NextResponse.json({
      thumbnailUrl,
      dataUrl,
      aspectRatio,
      titleText,
      fileSizeBytes: jpgBuffer.byteLength,
    });
  } catch (error: unknown) {
    return toApiErrorResponse(error, 'Failed to burn click-ready thumbnail cover.');
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}
