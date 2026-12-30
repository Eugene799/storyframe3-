import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const execFileAsync = promisify(execFile);

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc = CRC32_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

export interface ZipEntryInput {
  name: string;
  data: Buffer;
}

/**
 * Pure-Node standard ZIP archive writer (STORE / method 0, CRC32 verified).
 * Works with zero external zip packages across macOS, Windows, Linux, and browsers.
 */
export function buildZipArchive(entries: ZipEntryInput[]): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  const now = new Date();
  const dosTime =
    ((now.getHours() & 0x1f) << 11) |
    ((now.getMinutes() & 0x3f) << 5) |
    ((Math.floor(now.getSeconds() / 2)) & 0x1f);
  const dosDate =
    (((Math.max(1980, now.getFullYear()) - 1980) & 0x7f) << 9) |
    (((now.getMonth() + 1) & 0x0f) << 5) |
    (now.getDate() & 0x1f);

  for (const entry of entries) {
    const cleanName = entry.name.replace(/^\/+/, '').replace(/\.\./g, '_');
    const nameBuf = Buffer.from(cleanName, 'utf8');
    const data = entry.data;
    const checksum = crc32(data);

    // Local file header (30 bytes + filename)
    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0); // signature
    localHeader.writeUInt16LE(20, 4); // version needed
    localHeader.writeUInt16LE(0x0800, 6); // UTF-8 flag
    localHeader.writeUInt16LE(0, 8); // compression method: STORE
    localHeader.writeUInt16LE(dosTime, 10);
    localHeader.writeUInt16LE(dosDate, 12);
    localHeader.writeUInt32LE(checksum, 14);
    localHeader.writeUInt32LE(data.length, 18);
    localHeader.writeUInt32LE(data.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28); // extra length

    localParts.push(localHeader, nameBuf, data);

    // Central directory header (46 bytes + filename)
    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0); // signature
    centralHeader.writeUInt16LE(20, 4); // version made by
    centralHeader.writeUInt16LE(20, 6); // version needed
    centralHeader.writeUInt16LE(0x0800, 8); // UTF-8 flag
    centralHeader.writeUInt16LE(0, 10); // STORE
    centralHeader.writeUInt16LE(dosTime, 12);
    centralHeader.writeUInt16LE(dosDate, 14);
    centralHeader.writeUInt32LE(checksum, 16);
    centralHeader.writeUInt32LE(data.length, 20);
    centralHeader.writeUInt32LE(data.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30); // extra length
    centralHeader.writeUInt16LE(0, 32); // comment length
    centralHeader.writeUInt16LE(0, 34); // disk number
    centralHeader.writeUInt16LE(0, 36); // internal attrs
    centralHeader.writeUInt32LE(0, 38); // external attrs
    centralHeader.writeUInt32LE(offset, 42); // relative offset

    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + data.length;
  }

  const centralDirBuffer = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0); // EOCD signature
  eocd.writeUInt16LE(0, 4); // disk num
  eocd.writeUInt16LE(0, 6); // start disk
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDirBuffer.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20); // comment length

  return Buffer.concat([...localParts, centralDirBuffer, eocd]);
}

function formatSrtTime(sec: number): string {
  const safe = Math.max(0, sec);
  const hrs = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = Math.floor(safe % 60);
  const ms = Math.round((safe - Math.floor(safe)) * 1000);
  return `${String(hrs).padStart(2, '0')}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')},${String(Math.min(999, ms)).padStart(3, '0')}`;
}

export function buildSrtFromScenes(
  scenes: Array<{
    sceneNumber: number;
    narrationText: string;
    durationSec: number;
    trimStartSec?: number;
    trimEndSec?: number;
  }>
): string {
  const ordered = [...scenes].sort((a, b) => a.sceneNumber - b.sceneNumber);
  const blocks: string[] = [];
  let cursor = 0;
  let cueIdx = 1;

  for (const sc of ordered) {
    const start = Number(sc.trimStartSec || 0);
    const end = Number(sc.trimEndSec || sc.durationSec || 5);
    const dur = Math.max(1.2, end > start ? end - start : Number(sc.durationSec || 5));
    const cleanText = String(sc.narrationText || '').replace(/\s+/g, ' ').trim();
    if (cleanText) {
      const cueStart = cursor + 0.08;
      const cueEnd = cursor + Math.max(0.8, dur - 0.15);
      blocks.push(`${cueIdx}\n${formatSrtTime(cueStart)} --> ${formatSrtTime(cueEnd)}\n${cleanText}`);
      cueIdx++;
    }
    cursor += dur;
  }

  return blocks.join('\n\n') + (blocks.length > 0 ? '\n' : '');
}

function escapeDrawtext(text: string): string {
  return text
    .replace(/\\/g, '\\\\')
    .replace(/:/g, '\\:')
    .replace(/'/g, '\u2019')
    .replace(/%/g, '\\%')
    .replace(/\[/g, '\\[')
    .replace(/\]/g, '\\]');
}

function wrapHeadlineLines(text: string, maxCharsPerLine: number): string[] {
  const words = text
    .toUpperCase()
    .replace(/[^A-Z0-9\s!?.,'-]/g, '')
    .split(/\s+/)
    .filter(Boolean);
  if (words.length === 0) return ['WATCH NOW'];
  const lines: string[] = [];
  let cur = '';
  for (const word of words) {
    if (!cur) {
      cur = word;
    } else if (`${cur} ${word}`.length <= maxCharsPerLine) {
      cur = `${cur} ${word}`;
    } else {
      lines.push(cur);
      cur = word;
      if (lines.length >= 2) break;
    }
  }
  if (cur && lines.length < 3) {
    lines.push(cur);
  }
  return lines.slice(0, 3);
}

/**
 * Composites a click-ready thumbnail cover JPG with bold high-contrast headline text,
 * dark readable gradient band, and optional top badge using FFmpeg.
 */
export async function burnThumbnailCoverJpg(params: {
  sourceImagePath: string;
  titleText: string;
  badgeText?: string;
  aspectRatio?: string;
}): Promise<Buffer> {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sf-thumb-cover-'));
  try {
    const outPath = path.join(tmpDir, 'thumbnail_cover.jpg');
    const ratio = params.aspectRatio || '16:9';
    const dims =
      ratio === '9:16'
        ? { w: 1080, h: 1920, maxChars: 14, fontSize: 102, yStart: 1220, bandY: 1040, bandH: 880 }
        : ratio === '1:1'
        ? { w: 1080, h: 1080, maxChars: 15, fontSize: 90, yStart: 690, bandY: 590, bandH: 490 }
        : { w: 1280, h: 720, maxChars: 18, fontSize: 82, yStart: 420, bandY: 340, bandH: 380 };

    const lines = wrapHeadlineLines(params.titleText, dims.maxChars);
    const windowsFonts = path.join(process.env.WINDIR || 'C:\\Windows', 'Fonts');
    const fontCandidates =
      process.platform === 'win32'
        ? [
            path.join(windowsFonts, 'arialbd.ttf'),
            path.join(windowsFonts, 'segoeuib.ttf'),
            path.join(windowsFonts, 'arial.ttf'),
          ]
        : [
            '/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf',
            '/usr/share/fonts/truetype/liberation2/LiberationSans-Bold.ttf',
          ];
    let fontPath: string | null = null;
    for (const candidate of fontCandidates) {
      if (await fs.access(candidate).then(() => true).catch(() => false)) {
        fontPath = candidate;
        break;
      }
    }
    const escapedFontPath = fontPath
      ?.replace(/\\/g, '/')
      .replace(/^([A-Za-z]):/, '$1\\:');
    const fontArg = escapedFontPath ? `fontfile='${escapedFontPath}':` : '';

    const filters: string[] = [
      `scale=${dims.w}:${dims.h}:force_original_aspect_ratio=increase:flags=lanczos`,
      `crop=${dims.w}:${dims.h}`,
      `eq=contrast=1.08:saturation=1.10`,
      `drawbox=x=0:y=${dims.bandY}:w=${dims.w}:h=${dims.bandH}:color=black@0.58:t=fill`,
    ];

    if (params.badgeText && params.badgeText.trim()) {
      const cleanBadge = escapeDrawtext(params.badgeText.trim().toUpperCase().slice(0, 28));
      const badgeSize = Math.round(dims.fontSize * 0.38);
      const badgeY = Math.max(48, dims.yStart - Math.round(dims.fontSize * 0.85));
      filters.push(
        `drawtext=${fontArg}text='${cleanBadge}':fontcolor=0xF59E0B:fontsize=${badgeSize}:x=(w-text_w)/2:y=${badgeY}:borderw=4:bordercolor=black@0.92`
      );
    }

    const lineSpacing = Math.round(dims.fontSize * 1.18);
    lines.forEach((line, idx) => {
      const escaped = escapeDrawtext(line);
      const yPos = dims.yStart + idx * lineSpacing;
      const color = idx === lines.length - 1 && lines.length > 1 ? '0xFBBF24' : '0xFFFFFF';
      filters.push(
        `drawtext=${fontArg}text='${escaped}':fontcolor=${color}:fontsize=${dims.fontSize}:x=(w-text_w)/2:y=${yPos}:borderw=8:bordercolor=black@0.95:shadowcolor=black@0.85:shadowx=4:shadowy=6`
      );
    });

    await execFileAsync('ffmpeg', [
      '-y',
      '-hide_banner',
      '-loglevel',
      'error',
      '-i',
      params.sourceImagePath,
      '-vf',
      filters.join(','),
      '-frames:v',
      '1',
      '-q:v',
      '2',
      outPath,
    ]);

    return await fs.readFile(outPath);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}
