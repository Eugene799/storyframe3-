import { DurableObject } from "cloudflare:workers";

const PORT = 8080;
const IDLE_MS = 15 * 60 * 1000;
const MAX_MANIFEST_BYTES = 32 * 1024;
const MAX_VIDEO_BYTES = 512 * 1024 * 1024;
const RENDER_QUEUE = "storyframe-render-jobs";
const RENDER_DLQ = "storyframe-render-jobs-dlq";

export class RendererContainer extends DurableObject {
  starting;

  constructor(ctx, env) {
    super(ctx, env);
    this.ctx = ctx;
    this.env = env;
    if (ctx.container?.running) ctx.waitUntil(ctx.container.setInactivityTimeout(IDLE_MS));
  }

  async fetch(request) {
    this.starting ??= this.startAndWait().finally(() => { this.starting = undefined; });
    await this.starting;
    const url = new URL(request.url);
    url.protocol = "http:";
    url.host = "container";
    const forwarded = new Request(url, request);
    forwarded.headers.delete("host");
    return this.ctx.container.getTcpPort(PORT).fetch(forwarded);
  }

  async startAndWait() {
    const container = this.ctx.container;
    if (!container.running) {
      container.start({
        image: container.images.base,
        instance: "standard-3",
        enableInternet: true,
        env: { ALLOWED_SOURCE_HOST_SUFFIXES: this.env.ALLOWED_SOURCE_HOST_SUFFIXES || "r2.cloudflarestorage.com" }
      });
    }
    await container.setInactivityTimeout(IDLE_MS);
    const port = container.getTcpPort(PORT);
    for (let i = 0; i < 100; i++) {
      try {
        const response = await port.fetch("http://container/health", { signal: AbortSignal.timeout(1000) });
        await response.body?.cancel();
        if (response.ok) return;
      } catch {}
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    throw new Error("FFmpeg container did not become ready on port 8080");
  }
}

const json = (status, body) => Response.json(body, { status, headers: { "cache-control": "no-store" } });
const safeId = (value) => typeof value === "string" && /^[a-zA-Z0-9_-]{1,80}$/.test(value);
const objectPrefix = (projectId, jobId) => `cloudflare-render-poc/${projectId}/${jobId}`;
const statusKey = (projectId, jobId) => objectPrefix(projectId, jobId) + ".json";
const outputKey = (projectId, jobId) => objectPrefix(projectId, jobId) + ".mp4";

async function authorized(request, env, bodyBytes = new Uint8Array()) {
  const secret = env.RENDERER_HMAC_SECRET;
  const timestamp = request.headers.get("x-storyframe-timestamp") || "";
  const supplied = (request.headers.get("x-storyframe-signature") || "").toLowerCase();
  if (!secret || secret.length < 32 || timestamp.length !== 10 ||
      [...timestamp].some((char) => char < "0" || char > "9") ||
      !/^[a-f0-9]{64}$/.test(supplied)) return false;
  if (Math.abs(Math.floor(Date.now() / 1000) - Number(timestamp)) > 300) return false;

  const url = new URL(request.url);
  const digest = await crypto.subtle.digest("SHA-256", bodyBytes);
  const bodyHash = [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  const canonical = [request.method.toUpperCase(), url.pathname + url.search, timestamp, bodyHash].join(String.fromCharCode(10));
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(canonical));
  const expected = [...new Uint8Array(mac)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  let mismatch = 0;
  for (let i = 0; i < expected.length; i++) mismatch |= expected.charCodeAt(i) ^ supplied.charCodeAt(i);
  return mismatch === 0;
}

async function readManifestBytes(request) {
  const contentType = (request.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
  if (contentType !== "application/json") throw new Error("Content-Type must be application/json");
  const declaredHeader = request.headers.get("content-length");
  const declared = declaredHeader === null ? null : Number(declaredHeader);
  if (declared !== null && (!Number.isSafeInteger(declared) || declared < 0 || declared > MAX_MANIFEST_BYTES)) {
    throw new Error("Manifest exceeds 32 KiB or has an invalid Content-Length");
  }
  if (!request.body) throw new Error("Manifest body is required");
  const reader = request.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_MANIFEST_BYTES) {
        await reader.cancel();
        throw new Error("Manifest exceeds 32 KiB");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  return bytes;
}

function validateManifest(manifest, env) {
  if (!safeId(manifest?.projectId) || !safeId(manifest?.jobId) || typeof manifest?.sourceUrl !== "string") {
    throw new Error("projectId, jobId, and sourceUrl are required");
  }
  let source;
  try { source = new URL(manifest.sourceUrl); } catch { throw new Error("Invalid source URL"); }
  const suffixes = (env.ALLOWED_SOURCE_HOST_SUFFIXES || "r2.cloudflarestorage.com")
    .split(",").map((s) => s.trim().toLowerCase());
  const expectedHost = env.R2_ACCOUNT_ID ? env.R2_ACCOUNT_ID.toLowerCase() + ".r2.cloudflarestorage.com" : "";
  if (source.protocol !== "https:" || source.username || source.password || source.port || source.hash ||
      !expectedHost || source.hostname.toLowerCase() !== expectedHost ||
      source.pathname.split("/")[1] !== "story-frames" ||
      !suffixes.some((s) => s && (source.hostname === s || source.hostname.endsWith("." + s)))) {
    throw new Error("Source URL must use this account's HTTPS R2 endpoint without credentials or a custom port");
  }
  return { projectId: manifest.projectId, jobId: manifest.jobId, sourceUrl: source.toString() };
}

async function writeStatus(env, projectId, jobId, value) {
  await env.RENDER_OUTPUTS.put(statusKey(projectId, jobId), JSON.stringify({
    projectId, jobId, updatedAt: new Date().toISOString(), ...value
  }), {
    httpMetadata: { contentType: "application/json", cacheControl: "private, no-store" },
    customMetadata: { projectId, jobId, status: value.status || "unknown" }
  });
}

async function readStatus(env, projectId, jobId) {
  const object = await env.RENDER_OUTPUTS.get(statusKey(projectId, jobId));
  if (!object) return null;
  return JSON.parse(await object.text());
}

async function renderAndStore(manifest, env) {
  const key = outputKey(manifest.projectId, manifest.jobId);
  const existing = await env.RENDER_OUTPUTS.head(key);
  if (existing?.customMetadata?.projectId === manifest.projectId &&
      existing?.customMetadata?.jobId === manifest.jobId &&
      existing.size > 1024 && existing.size <= MAX_VIDEO_BYTES) {
    await writeStatus(env, manifest.projectId, manifest.jobId, {
      status: "completed", objectKey: key, sizeBytes: existing.size,
      etag: existing.etag, videoCodec: existing.customMetadata.videoCodec || "h264",
      audioCodec: existing.customMetadata.audioCodec || "unknown", recovered: true
    });
    return;
  }

  await writeStatus(env, manifest.projectId, manifest.jobId, { status: "running" });
  const id = env.RENDERER.idFromName("storyframe-ffmpeg-renderer-poc");
  const rendered = await env.RENDERER.get(id).fetch("https://container/render", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ sourceUrl: manifest.sourceUrl })
  });
  if (!rendered.ok) {
    const detail = await rendered.text();
    throw new Error("Container render failed with HTTP " + rendered.status + ": " + detail.slice(0, 800));
  }
  if (!rendered.body || !/^video\/mp4(?:\s*;|$)/i.test(rendered.headers.get("content-type") || "")) {
    throw new Error("Renderer did not return an MP4 stream");
  }
  const declaredHeader = rendered.headers.get("content-length");
  const declared = declaredHeader === null ? null : Number(declaredHeader);
  if (declared !== null && (!Number.isSafeInteger(declared) || declared <= 1024 || declared > MAX_VIDEO_BYTES)) {
    throw new Error("Renderer returned an invalid or overs    let manifestBytes = new Uint8Array();
    if (request.method === "POST" && url.pathname === "/enqueue") {
      try { manifestBytes = await readManifestBytes(request); }
      catch (error) { return json(400, { error: error instanceof Error ? error.message : "Invalid manifest" }); }
    }
    if (!(await authorized(request, env, manifestBytes))) return json(401, { error: "Unauthorized" });

    if (request.method === "POST" && url.pathname === "/enqueue") {
      let manifest;
      try { manifest = validateManifest(JSON.parse(new TextDecoder().decode(manifestBytes)), env); }
      catch (error) { return json(400, { error: error instanceof Error ? error.message : "Invalid manifest" }); }ame-audio-codec") || "unknown";
  const stored = await env.RENDER_OUTPUTS.put(key, rendered.body, {
    httpMetadata: { contentType: "video/mp4", cacheControl: "private, no-store" },
    customMetadata: { projectId: manifest.projectId, jobId: manifest.jobId, videoCodec, audioCodec }
  });
  if (!stored || stored.size <= 1024 || stored.size > MAX_VIDEO_BYTES ||
      (declared !== null && stored.size !== declared)) {
    throw new Error("R2 output size verification failed");
  }
  await writeStatus(env, manifest.projectId, manifest.jobId, {
    status: "completed", objectKey: key, etag: stored.etag, sizeBytes: stored.size,
    videoCodec, audioCodec
  });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === "GET" && url.pathname === "/health") {
      return json(200, { ok: true, service: "storyframe-renderer-poc", mode: "queue-backed" });
    }
    if (!authorized(request, env)) return json(401, { error: "Unauthorized" });

    if (request.method === "POST" && url.pathname === "/enqueue") {
      let manifest;
      try { manifest = validateManifest(await readManifest(request), env); }
      catch (error) { return json(400, { error: error instanceof Error ? error.message : "Invalid manifest" }); }
      try {
        const current = await readStatus(env, manifest.projectId, manifest.jobId);
        if (current?.status === "completed" && current.objectKey === outputKey(manifest.projectId, manifest.jobId)) {
          const existing = await env.RENDER_OUTPUTS.head(current.objectKey);
          if (existing && existing.size === current.sizeBytes) return json(200, { ok: true, duplicate: true, ...current });
        }
        if (current?.status === "pending" || current?.status === "running") {
          return json(202, { ok: true, accepted: true, duplicate: true, projectId: manifest.projectId, jobId: manifest.jobId, status: current.status });
        }
        await writeStatus(env, manifest.projectId, manifest.jobId, { status: "pending" });
        await env.RENDER_QUEUE.send(manifest);
        return json(202, { ok: true, accepted: true, projectId: manifest.projectId, jobId: manifest.jobId, status: "pending" });
      } catch {
        await writeStatus(env, manifest.projectId, manifest.jobId, { status: "failed", error: "Queue submission failed" }).catch(() => {});
        return json(503, { error: "Render job could not be queued" });
      }
    }

    if (request.method === "GET" && url.pathname === "/status") {
      const projectId = url.searchParams.get("projectId") || "";
      const jobId = url.searchParams.get("jobId") || "";
      if (!safeId(projectId) || !safeId(jobId)) return json(400, { error: "Valid projectId and jobId are required" });
      const status = await readStatus(env, projectId, jobId);
      return status ? json(200, status) : json(404, { error: "Render job not found" });
    }

    return json(404, { error: "Not found" });
  },

  async queue(batch, env) {
    for (const message of batch.messages) {
      const body = message.body;
      if (batch.queue === RENDER_DLQ) {
        if (safeId(body?.projectId) && safeId(body?.jobId)) {
          await writeStatus(env, body.projectId, body.jobId, {
            status: "failed", error: "Render job exhausted automatic queue retries"
          });
        }
        continue;
      }
      if (batch.queue !== RENDER_QUEUE) throw new Error("Unexpected queue: " + batch.queue);
      const manifest = validateManifest(body, env);
      await renderAndStore(manifest, env);
    }
  }
};
