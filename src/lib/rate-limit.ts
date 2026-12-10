/**
 * Server-side sliding-window rate limiter & per-user concurrency guard.
 * Protects expensive AI generation and FFmpeg rendering workloads from
 * burst abuse, accidental double-clicks, and worker resource starvation.
 */

export class RateLimitError extends Error {
  public readonly statusCode = 429;
  public readonly retryAfterSec: number;
  public readonly bucket: string;

  constructor(message: string, retryAfterSec: number, bucket: string) {
    super(message);
    this.name = 'RateLimitError';
    this.retryAfterSec = Math.max(1, Math.ceil(retryAfterSec));
    this.bucket = bucket;
  }
}

interface RateLimitStore {
  windows: Map<string, number[]>;
  activeLocks: Map<string, number>;
  lastCleanupAt: number;
}

declare global {
  var _storyframeRateLimitStore: RateLimitStore | undefined;
}

function getStore(): RateLimitStore {
  if (!global._storyframeRateLimitStore) {
    global._storyframeRateLimitStore = {
      windows: new Map<string, number[]>(),
      activeLocks: new Map<string, number>(),
      lastCleanupAt: Date.now(),
    };
  }
  return global._storyframeRateLimitStore;
}

function maybeCleanupStaleWindows(store: RateLimitStore, now: number) {
  if (now - store.lastCleanupAt < 5 * 60 * 1000 && store.windows.size < 2000) {
    return;
  }
  store.lastCleanupAt = now;
  const maxRetentionMs = 15 * 60 * 1000;
  for (const [key, timestamps] of store.windows.entries()) {
    const fresh = timestamps.filter((ts) => now - ts < maxRetentionMs);
    if (fresh.length === 0) {
      store.windows.delete(key);
    } else {
      store.windows.set(key, fresh);
    }
  }
}

export interface RateLimitParams {
  userUid: string;
  bucket: string;
  maxRequests: number;
  windowMs: number;
  label?: string;
}

/**
 * Enforces a per-user sliding-window request limit.
 * Throws RateLimitError (HTTP 429 + Retry-After) when exceeded.
 */
export function enforceRateLimit(params: RateLimitParams): {
  remaining: number;
  resetAfterSec: number;
} {
  const store = getStore();
  const now = Date.now();
  maybeCleanupStaleWindows(store, now);

  const key = `${params.bucket}:${params.userUid}`;
  const cutoff = now - params.windowMs;
  const existing = (store.windows.get(key) || []).filter((ts) => ts > cutoff);

  if (existing.length >= params.maxRequests) {
    const oldest = existing[0] ?? now;
    const retryAfterSec = Math.max(1, Math.ceil((oldest + params.windowMs - now) / 1000));
    store.windows.set(key, existing);
    throw new RateLimitError(
      `Too many ${params.label || params.bucket} requests. Please wait ${retryAfterSec}s before trying again.`,
      retryAfterSec,
      params.bucket
    );
  }

  existing.push(now);
  store.windows.set(key, existing);

  return {
    remaining: Math.max(0, params.maxRequests - existing.length),
    resetAfterSec: Math.ceil(params.windowMs / 1000),
  };
}

/**
 * Limits concurrent execution of CPU/IO-intensive operations (e.g., FFmpeg MP4 renders)
 * per user and guarantees lock release even when the task throws.
 */
export async function withUserConcurrencyLock<T>(params: {
  userUid: string;
  bucket: string;
  maxConcurrent: number;
  label?: string;
  task: () => Promise<T>;
}): Promise<T> {
  const store = getStore();
  const key = `lock:${params.bucket}:${params.userUid}`;
  const current = store.activeLocks.get(key) || 0;

  if (current >= params.maxConcurrent) {
    throw new RateLimitError(
      `You already have ${current} active ${params.label || params.bucket} job${current === 1 ? '' : 's'} running. Please wait for completion before starting another.`,
      10,
      params.bucket
    );
  }

  store.activeLocks.set(key, current + 1);
  try {
    return await params.task();
  } finally {
    const next = (store.activeLocks.get(key) || 1) - 1;
    if (next <= 0) {
      store.activeLocks.delete(key);
    } else {
      store.activeLocks.set(key, next);
    }
  }
}

/**
 * Resets in-memory rate-limit counters for a specific user/bucket (used in automated tests).
 */
export function resetRateLimitBucketForTest(userUid: string, bucket: string): void {
  const store = getStore();
  store.windows.delete(`${bucket}:${userUid}`);
  store.activeLocks.delete(`lock:${bucket}:${userUid}`);
}
