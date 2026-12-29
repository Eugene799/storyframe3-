import http from "node:http";
import { spawn } from "node:child_process";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { compileRealMp4MasterFromScenes } from "./compiler/media-compiler.mjs";
import { validateMasterRenderManifest } from "./compiler-src/manifest-schema.js";
import { toCompilerMasterParams } from "./compiler-src/master-render-adapter.js";

const PORT = Number(process.env.PORT || 8080);
const MAX_BYTES = 512 * 1024 * 1024;
const MAX_MANIFEST_BYTES = 1024 * 1024;
const ALLOWED_SUFFIXES = (process.env.ALLOWED_SOURCE_HOST_SUFFIXES || "r2.cloudflarestorage.com").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);

function reply(res, status, body) {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
}
function validateUrl(raw) {
  let url;
  try { url = new URL(raw); } catch { throw new Error("sourceUrl must be a valid HTTPS URL"); }
  const host = url.hostname.toLowerCase();
  if (url.protocol !== "https:" || url.username || url.password || url.port || url.hash ||
      !ALLOWED_SUFFIXES.some((s) => host === s || host.endsWith("." + s))) {
    throw new Error("Source URL is not on the HTTPS host allowlist");
  }
  return url;
}
function run(command, args, timeoutMs) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "", stderr = "";
    const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
    child.stdout.on("data", (b) => { stdout += b.toString(); if (stdout.length > 1000000) child.kill("SIGKILL"); });
    child.stderr.on("data", (b) => { stderr += b.toString(); if (stderr.length > 1000000) stderr = stderr.slice(-1000000); });
    child.on("error", (e) => { clearTimeout(timer); reject(e); });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code === 0) resolve(stdout);
      else reject(new Error(command + " exited " + code + ": " + stderr.slice(-4000)));
    });
  });
}
async function download(url, path) {
  const response = await fetch(validateUrl(url), { redirect: "error", signal: AbortSignal.timeout(60000) });
  if (!response.ok || !response.body) throw new Error("Source download failed: HTTP " + response.status);
  const declared = Number(response.headers.get("content-length") || 0);
  if (declared > MAX_BYTES) throw new Error("Source exceeds 512 MiB");
  let received = 0;
  const limiter = new TransformStream({ transform(chunk, controller) {
    received += chunk.byteLength;
    if (received > MAX_BYTES) throw new Error("Source exceeds 512 MiB");
    controller.enqueue(chunk);
  }});
  await pipeline(response.body.pipeThrough(limiter), createWriteStream(path));
  if (received < 1024 || (declared && received !== declared)) throw new Error("Source is empty, too small, or truncated");
}
async function renderLegacy(sourceUrl, workDir, outputPath) {
  const input = join(workDir, "source.bin");
  await download(sourceUrl, input);
  await run("ffmpeg", [
    "-hide_banner", "-nostdin", "-y", "-i", input, "-map", "0:v:0", "-map", "0:a:0?",
    "-vf", "fps=30,scale='min(1920,iw)':-2", "-c:v", "libx264", "-preset", "veryfast", "-crf", "18",
    "-profile:v", "high", "-level:v", "4.1", "-pix_fmt", "yuv420p", "-r", "30", "-fps_mode", "cfr",
    "-c:a", "aac", "-ar", "48000", "-b:a", "192k", "-movflags", "+faststart", outputPath
  ], 12 * 60 * 1000);
  const probe = await run("ffprobe", ["-v", "error", "-show_entries", "stream=codec_type,codec_name,profile,level,r_frame_rate,sample_rate", "-of", "json", outputPath], 15000);
  const streams = JSON.parse(probe).streams || [];
  const video = streams.find((s) => s.codec_type === "video");
  const audio = streams.find((s) => s.codec_type === "audio");
  if (!video || video.codec_name !== "h264" || video.profile !== "High" || video.level !== 41 || video.r_frame_rate !== "30/1") throw new Error("FFprobe rejected video: expected H.264 High L4.1 at 30fps");
  if (audio && (audio.codec_name !== "aac" || audio.sample_rate !== "48000")) throw new Error("FFprobe rejected audio: expected AAC 48kHz");
  const size = (await stat(outputPath)).size;
  if (size < 1024 || size > MAX_BYTES) throw new Error("Output is empty or exceeds 512 MiB");
  return { size, audio: Boolean(audio), sceneCount: 1, durationSec: null, qaPassed: true };
}
async function renderMaster(manifest) {
  const validated = validateMasterRenderManifest(manifest, {
    R2_ACCOUNT_ID: process.env.R2_ACCOUNT_ID || "",
    ALLOWED_SOURCE_HOST_SUFFIXES: process.env.ALLOWED_SOURCE_HOST_SUFFIXES || "r2.cloudflarestorage.com"
  });
  const params = toCompilerMasterParams(validated);
  const compiled = await compileRealMp4MasterFromScenes(params);
  if (!compiled || !compiled.mp4FilePath || typeof compiled.cleanup !== "function") {
    throw new Error("Master compiler did not return a managed MP4 file");
  }
  const size = (await stat(compiled.mp4FilePath)).size;
  if (size < 1024 || size > MAX_BYTES || size !== compiled.fileSizeBytes) {
    await compiled.cleanup();
    throw new Error("Master compiler output failed size/integrity limits");
  }
  return {
    path: compiled.mp4FilePath,
    size,
    audio: compiled.audioCodec === "aac",
    sceneCount: compiled.sceneCount,
    durationSec: compiled.exactDurationSec,
    qaPassed: Boolean(compiled.qaReport?.passed),
    cleanup: compiled.cleanup
  };
}
http.createServer(async (req, res) => {
  if (req.method === "GET" && req.url === "/health") return reply(res, 200, { ok: true, service: "storyframe-ffmpeg-container", compiler: "render-master-v1" });
  if (req.method !== "POST" || req.url !== "/render") return reply(res, 404, { error: "Not found" });
  const chunks = [];
  let total = 0;
  try {
    for await (const chunk of req) {
      total += chunk.length;
      if (total > MAX_MANIFEST_BYTES) throw new Error("Manifest exceeds 1 MiB");
      chunks.push(chunk);
    }
    const manifest = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    const dir = await mkdtemp(join(tmpdir(), "storyframe-"));
    let rendered;
    let cleanup = async () => rm(dir, { recursive: true, force: true });
    try {
      if (manifest?.schemaVersion === 1) {
        rendered = await renderMaster(manifest);
        cleanup = rendered.cleanup;
      } else {
        if (typeof manifest.sourceUrl !== "string") throw new Error("sourceUrl is required");
        const output = join(dir, "master.mp4");
        rendered = { path: output, ...(await renderLegacy(manifest.sourceUrl, dir, output)) };
      }
      if (manifest?.schemaVersion === 1 && !rendered.qaPassed) {
        throw new Error("Post-render QA did not pass; output is not eligible for storage");
      }
      res.writeHead(200, {
        "content-type": "video/mp4",
        "content-length": String(rendered.size),
        "x-storyframe-video-codec": "h264",
        "x-storyframe-audio-codec": rendered.audio ? "aac" : "none",
        "x-storyframe-scene-count": String(rendered.sceneCount),
        ...(rendered.durationSec ? { "x-storyframe-duration-sec": String(rendered.durationSec) } : {}),
        "x-storyframe-qa-passed": String(rendered.qaPassed),
        "cache-control": "no-store"
      });
      await pipeline(createReadStream(rendered.path), res);
    } finally {
      await cleanup().catch(() => {});
      if (manifest?.schemaVersion !== 1) await rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  } catch (error) {
    if (!res.headersSent) reply(res, 422, { error: error instanceof Error ? error.message : "Render failed" });
    else res.destroy(error instanceof Error ? error : undefined);
  }
}).listen(PORT, "0.0.0.0", () => console.log("FFmpeg renderer listening on " + PORT));
