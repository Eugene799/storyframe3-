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
import { projects, scenes, renderJobs } from '@/src/db/schema.ts';
import { desc, eq } from 'drizzle-orm';
import {
  generateSignedMediaUrl,
  fetchSafeExternalUrl,
  readResponseBodyWithLimit,
  readJsonRequestBodyWithLimit,
  validateSafeExternalUrl,
} from '@/src/lib/crypto-and-storage.ts';
import {
  buildSrtFromScenes,
  buildZipArchive,
  burnThumbnailCoverJpg,
  type ZipEntryInput,
} from '@/src/lib/zip-and-thumbnail-kit.ts';
import { analyzeScriptRetention } from '@/src/lib/retention-and-publish-diagnostics.ts';

const PUBLIC_ROOT = path.resolve(process.cwd(), 'public');
const LOCAL_MEDIA_ROOT = path.resolve(process.cwd(), '.studio-local-r2');
const MAX_EXPORT_MEDIA_BYTES = 120 * 1024 * 1024;
const MAX_EXPORT_TOTAL_MEDIA_BYTES = 160 * 1024 * 1024;
const FALLBACK_HERO = path.resolve(
  PUBLIC_ROOT,
  'assets/images/scene_cyberpunk_laboratory_1796698003884.jpg'
);

async function readConfinedLocalMedia(root: string, relativePath: string, maxBytes = MAX_EXPORT_MEDIA_BYTES): Promise<Buffer | null> {
  if (!relativePath || path.isAbsolute(relativePath) || relativePath.includes('\\') ||
      relativePath.split('/').some((segment) => !segment || segment === '.' || segment === '..')) {
    return null;
  }

  try {
    const realRoot = await fs.realpath(root);
    const candidate = path.resolve(realRoot, relativePath);
    if (!candidate.startsWith(realRoot + path.sep)) return null;

    const realPath = await fs.realpath(candidate);
    if (!realPath.startsWith(realRoot + path.sep)) return null;

    const stat = await fs.stat(realPath);
    if (!stat.isFile() || stat.size <= 0 || stat.size > Math.min(MAX_EXPORT_MEDIA_BYTES, maxBytes)) return null;
    return await fs.readFile(realPath);
  } catch {
    return null;
  }
}

async function fetchMediaBuffer(urlOrPath: string | null | undefined, maxBytes = MAX_EXPORT_MEDIA_BYTES): Promise<Buffer | null> {
  if (!urlOrPath) return null;

  if (urlOrPath.startsWith('data:')) {
    const match = urlOrPath.match(/^data:[^;]+;base64,([A-Za-z0-9+/=\s]+)$/);
    if (match && match[1].length <= Math.ceil((maxBytes * 4) / 3)) {
      const bytes = Buffer.from(match[1].replace(/\s+/g, ''), 'base64');
      return bytes.byteLength > 0 && bytes.byteLength <= maxBytes ? bytes : null;
    }
    return null;
  }

  if (urlOrPath.startsWith('/assets/')) {
    const cleaned = urlOrPath.split('?')[0].replace(/^\/+/, '');
    return await readConfinedLocalMedia(PUBLIC_ROOT, cleaned, maxBytes);
  }

  if (urlOrPath.startsWith('/api/studio/media?')) {
    // Local fallback media proxy stored under .studio-local-r2
    const parsed = new URL(urlOrPath, 'http://127.0.0.1:3000');
    const key = parsed.searchParams.get('key');
    return key ? await readConfinedLocalMedia(LOCAL_MEDIA_ROOT, key, maxBytes) : null;
  }

  if (urlOrPath.startsWith('http://') || urlOrPath.startsWith('https://')) {
    const safe = validateSafeExternalUrl(urlOrPath);
    if (!safe.valid) return null;
    try {
      const res = await fetchSafeExternalUrl(urlOrPath, {
        signal: AbortSignal.timeout(15000),
        redirect: 'error',
      });
      if (!res.ok) return null;
      return await readResponseBodyWithLimit(res, maxBytes);
    } catch {
      return null;
    }
  }

  return null;
}

export async function POST(req: NextRequest) {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sf-zip-kit-'));
  try {
    const decoded = await verifyBearerToken(req.headers.get('authorization'));
    const parsedBody = await readJsonRequestBodyWithLimit(req, 262144);
    if (!parsedBody.ok) {
      return NextResponse.json({ error: parsedBody.error }, { status: parsedBody.status });
    }
    const body = parsedBody.body;
    const projectId = Number(body.projectId || 0);
    if (!projectId || !(await verifyProjectOwnership(projectId, decoded.uid))) {
      throw new ForbiddenError('You do not have permission to export this project kit.');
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
      .select()
      .from(scenes)
      .where(eq(scenes.projectId, projectId));
    const orderedScenes = [...projectScenes].sort((a, b) => a.sceneNumber - b.sceneNumber);

    const [latestRender] = await db
      .select()
      .from(renderJobs)
      .where(eq(renderJobs.projectId, projectId))
      .orderBy(desc(renderJobs.createdAt))
      .limit(1);

    const entries: ZipEntryInput[] = [];

    // 1) Video Master MP4
    let mp4Buffer: Buffer | null = null;
    if (latestRender?.r2ObjectKey) {
      try {
        const signed = await generateSignedMediaUrl({
          objectKey: latestRender.r2ObjectKey,
          operation: 'get',
          contentType: 'video/mp4',
          expiresInSec: 600,
        });
        mp4Buffer = await fetchMediaBuffer(signed.signedUrl);
      } catch {
        // fallback below
      }
    }
    if (!mp4Buffer && (latestRender?.outputUrl || projectRow.finalVideoUrl)) {
      mp4Buffer = await fetchMediaBuffer(latestRender?.outputUrl || projectRow.finalVideoUrl);
    }
    if (mp4Buffer && mp4Buffer.byteLength > 256) {
      entries.push({ name: 'video_master.mp4', data: mp4Buffer });
    }

    // 2) Click-Ready Burned Thumbnail Cover JPG
    const thumbSourceUrl = String(
      body.thumbnailUrl || projectRow.thumbnailUrl || orderedScenes[0]?.imageUrl || ''
    );
    const remainingMediaBytes = Math.max(0, MAX_EXPORT_TOTAL_MEDIA_BYTES - (mp4Buffer?.byteLength || 0));
    const thumbBuf = await fetchMediaBuffer(thumbSourceUrl, remainingMediaBytes);
    let coverJpgBuffer: Buffer;
    const titleHeadline = String(body.thumbnailText || body.titleA || projectRow.title || 'WATCH NOW').trim();
    if (body.burnCoverText !== false) {
      let heroPath = FALLBACK_HERO;
      if (thumbBuf && thumbBuf.byteLength > 256) {
        heroPath = path.join(tmpDir, 'hero_src.img');
        await fs.writeFile(heroPath, thumbBuf);
      }
      coverJpgBuffer = await burnThumbnailCoverJpg({
        sourceImagePath: heroPath,
        titleText: titleHeadline,
        badgeText: String(body.badgeText || '').trim(),
        aspectRatio: projectRow.aspectRatio === '9:16' ? '9:16' : '16:9',
      });
    } else if (thumbBuf && thumbBuf.byteLength > 256) {
      coverJpgBuffer = thumbBuf;
    } else {
      coverJpgBuffer = await fs.readFile(FALLBACK_HERO);
    }
    entries.push({ name: 'thumbnail_cover.jpg', data: coverJpgBuffer });

    // 3) Standard SRT Captions
    const srtContent =
      typeof body.subtitlesSrt === 'string' && body.subtitlesSrt.trim().length > 0
        ? body.subtitlesSrt
        : buildSrtFromScenes(orderedScenes);
    entries.push({
      name: 'captions.srt',
      data: Buffer.from(srtContent || '1\n00:00:00,000 --> 00:00:03,000\n' + projectRow.title + '\n', 'utf8'),
    });

    // 4) Publishing Metadata & Retention Scorecard TXT
    const retention = analyzeScriptRetention({
      title: projectRow.title,
      scenes: orderedScenes,
      targetDurationSec: projectRow.targetDurationSec,
      aspectRatio: projectRow.aspectRatio,
    });
    const titleA = String(body.titleA || projectRow.title).trim();
    const titleB = String(body.titleB || `${projectRow.title} — Full Story`).trim();
    const hashtags = Array.isArray(body.hashtags)
      ? body.hashtags.join(' ')
      : String(body.hashtags || '#shorts #storytelling #cinema #aifilm');
    const description = String(
      body.description ||
        `${projectRow.description || projectRow.title}\n\n${hashtags}`
    ).trim();

    const metadataTxt = [
      `STORYFRAME STUDIO — READY-TO-UPLOAD PUBLISHING KIT`,
      `==================================================`,
      `Project ID: ${projectRow.id}`,
      `Format: ${projectRow.aspectRatio} | Target Runtime: ${projectRow.targetDurationSec}s | Platform: ${projectRow.targetPlatform}`,
      ``,
      `TITLE A (Primary):`,
      titleA,
      ``,
      `TITLE B (A/B Test):`,
      titleB,
      ``,
      `THUMBNAIL HOOK TEXT:`,
      titleHeadline,
      ``,
      `DESCRIPTION & HASHTAGS:`,
      description,
      ``,
      `RETENTION SCORECARD:`,
      `- Overall Retention Score: ${retention.overallScore}/100`,
      `- First-3s Hook Impact: ${retention.hookScore}/100`,
      `- Speaking Pacing (${retention.wordsPerSecond} wps): ${retention.pacingScore}/100`,
      `- Visual Momentum: ${retention.visualScore}/100`,
      `- Notes: ${retention.recommendations.join(' | ')}`,
      ``,
      `ALTERNATE OPENING HOOKS:`,
      ...retention.alternateHooks.map((h) => `- [${h.label}] ${h.text}`),
      ``,
      `SCENE-BY-SCENE SCRIPT:`,
      ...orderedScenes.map(
        (s) => `Scene ${String(s.sceneNumber).padStart(2, '0')} (${s.durationSec}s | ${s.cameraMovement}): ${s.narrationText}`
      ),
      ``,
    ].join('\n');

    entries.push({ name: 'publishing_metadata.txt', data: Buffer.from(metadataTxt, 'utf8') });

    const totalEntryBytes = entries.reduce((total, entry) => total + entry.data.byteLength, 0);
    if (totalEntryBytes > MAX_EXPORT_TOTAL_MEDIA_BYTES + 2 * 1024 * 1024) {
      return NextResponse.json(
        { error: 'Export kit exceeds the 162 MiB aggregate size limit. Remove media or reduce its size and try again.' },
        { status: 413 }
      );
    }

    const zipBuffer = buildZipArchive(entries);
    const slug = projectRow.title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_|_$/g, '')
      .slice(0, 36) || `project_${projectRow.id}`;

    return new NextResponse(new Uint8Array(zipBuffer), {
      status: 200,
      headers: {
        'Content-Type': 'application/zip',
        'Content-Disposition': `attachment; filename="storyframe_kit_${slug}.zip"`,
        'Content-Length': String(zipBuffer.byteLength),
        'Cache-Control': 'no-store',
      },
    });
  } catch (error: unknown) {
    return toApiErrorResponse(error, 'Failed to build ready-to-upload ZIP publishing kit.');
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}
