import { DurableObject } from "cloudflare:workers";
const PORT = 8080;
const IDLE_MS = 15 * 60 * 1000;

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

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === "GET" && url.pathname === "/health") return json(200, { ok: true, service: "storyframe-renderer-poc" });
    if (request.method !== "POST" || url.pathname !== "/render") return json(404, { error: "Not found" });
    if (!env.RENDERER_SHARED_SECRET || request.headers.get("authorization") !== "Bearer " + env.RENDERER_SHARED_SECRET) return json(401, { error: "Unauthorized" });

    let manifest;
    try { manifest = await request.json(); } catch { return json(400, { error: "Invalid JSON manifest" }); }
    if (!safeId(manifest?.projectId) || !safeId(manifest?.jobId) || typeof manifest?.sourceUrl !== "string") return json(400, { error: "projectId, jobId, and sourceUrl are required" });
    let source;
    try { source = new URL(manifest.sourceUrl); } catch { return json(400, { error: "Invalid source URL" }); }
    const suffixes = (env.ALLOWED_SOURCE_HOST_SUFFIXES || "r2.cloudflarestorage.com").split(",").map((s) => s.trim().toLowerCase());
    if (source.protocol !== "https:" || !suffixes.some((s) => s && (source.hostname === s || source.hostname.endsWith("." + s)))) return json(400, { error: "Source host is not allowed" });

    const id = env.RENDERER.idFromName("storyframe-ffmpeg-renderer-poc");
    const rendered = await env.RENDERER.get(id).fetch("https://container/render", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ sourceUrl: source.toString() })
    });
    if (!rendered.ok) return new Response(await rendered.text(), { status: rendered.status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
    if (!rendered.body) return json(502, { error: "Renderer returned no MP4 body" });

    const objectKey = "cloudflare-render-poc/" + manifest.projectId + "/" + manifest.jobId + ".mp4";
    const stored = await env.RENDER_OUTPUTS.put(objectKey, rendered.body, {
      httpMetadata: { contentType: "video/mp4", cacheControl: "private, no-store" },
      customMetadata: { projectId: manifest.projectId, jobId: manifest.jobId, videoCodec: rendered.headers.get("x-storyframe-video-codec") || "unknown", audioCodec: rendered.headers.get("x-storyframe-audio-codec") || "unknown" }
    });
    return json(200, { ok: true, objectKey, etag: stored.etag, sizeBytes: stored.size, storageProvider: "cloudflare_r2", videoCodec: rendered.headers.get("x-storyframe-video-codec") || "unknown", audioCodec: rendered.headers.get("x-storyframe-audio-codec") || "unknown" });
  }
};
