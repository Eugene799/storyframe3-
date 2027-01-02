import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { getServerEnvConfig } from './env-config.ts';
import { decodeVisualDataUri, MAX_VISUAL_ASSET_BYTES, readTtsAudioResponse, generateSceneImageAsset, unifiedProviderRegistry } from './provider-registry.ts';
import { buildGlobalStyleBible } from './script-sanitizer-and-bible.ts';
import {
  FailoverExhaustedError,
  ProviderInvocationError,
  UNIFIED_PROVIDER_SPECS,
  UnifiedProviderRegistry,
} from './unified-provider-registry.ts';

const execFileAsync = promisify(execFile);

function buildConfiguredEnvMock() {
  const base = getServerEnvConfig();
  return {
    ...base,
    ollama: { ...base.ollama, apiKey: 'test-ollama-key', configured: true },
    cloudflare: {
      ...base.cloudflare,
      apiToken: 'test-cf-token',
      accountId: 'test-cf-account',
      workersAiConfigured: true,
      r2Configured: true,
    },
    leonardo: { ...base.leonardo, apiKey: 'test-leo-key', configured: true },
    pexels: { ...base.pexels, apiKey: 'test-pexels-key', configured: true },
    videogen: { ...base.videogen, apiKey: 'test-vg-key', configured: true },
    everypixel: { ...base.everypixel, apiKey: 'test-ep-key', configured: true },
    elevenlabs: { ...base.elevenlabs, apiKey: 'test-11-key', configured: true },
    deepgram: { ...base.deepgram, apiKey: 'test-dg-key', configured: true },
  };
}

test('visual QA data URI decoder rejects oversized payloads before decoding', () => {
  const validBytes = Buffer.alloc(512, 7);
  const valid = decodeVisualDataUri(`data:image/png;base64,${validBytes.toString('base64')}`);
  assert.ok(valid);
  assert.equal(valid.mime, 'image/png');
  assert.equal(valid.bytes.byteLength, 512);

  const oversizedEncoded = Buffer.alloc(MAX_VISUAL_ASSET_BYTES + 1, 1).toString('base64');
  assert.equal(decodeVisualDataUri(`data:image/jpeg;base64,${oversizedEncoded}`), null);
  assert.equal(decodeVisualDataUri('data:image/jpeg;base64,not-valid!'), null);
  assert.equal(decodeVisualDataUri('data:video/mp4;base64,AAAA'), null);
});

test('TTS response reader enforces a byte limit and rejects non-audio bodies', async () => {
  const valid = await readTtsAudioResponse(
    new Response(Buffer.alloc(512, 3), { headers: { 'content-type': 'audio/mpeg' } })
  );
  assert.equal(valid?.byteLength, 512);

  const oversized = await readTtsAudioResponse(
    new Response(Buffer.alloc(257, 4), { headers: { 'content-type': 'audio/mpeg' } }),
    256
  );
  assert.equal(oversized, null);

  const nonAudio = await readTtsAudioResponse(
    new Response(Buffer.alloc(512, 5), { headers: { 'content-type': 'application/octet-stream' } })
  );
  assert.equal(nonAudio, null);
});

test('UnifiedProviderRegistry resolves capability chains by quality tier, budget cap, and speed preference', () => {
  const registry = new UnifiedProviderRegistry(UNIFIED_PROVIDER_SPECS, {
    envConfigFn: buildConfiguredEnvMock,
  });

  // High quality prefers Leonardo (qualityRank 95) before Cloudflare Workers AI (84)
  const hqChain = registry.resolveFailoverChain({
    capability: 'image',
    aspectRatio: '9:16',
    qualityTier: 'high_quality',
  });
  assert.equal(hqChain.ordered[0].spec.id, 'leonardo_ai');
  assert.equal(hqChain.ordered[hqChain.ordered.length - 1].spec.id, 'studio_vault_fallback');

  // Tight budget excludes expensive Leonardo ($0.025) and keeps Cloudflare ($0.002) + zero-cost fallbacks
  const tightBudget = registry.resolveFailoverChain({
    capability: 'image',
    aspectRatio: '9:16',
    budgetRemainingUsd: 0.005,
  });
  assert.ok(!tightBudget.ordered.some((c) => c.spec.id === 'leonardo_ai'));
  assert.ok(tightBudget.excluded.some((e) => e.providerId === 'leonardo_ai'));
  assert.equal(tightBudget.ordered[0].spec.id, 'cloudflare_workers_ai');

  // Voice failover prefers ElevenLabs, then configured Deepgram Aura-2, then the local tone fallback.
  const voiceChain = registry.resolveFailoverChain({ capability: 'voice' });
  const voiceIds = voiceChain.ordered.map((candidate) => candidate.spec.id);
  assert.ok(voiceIds.indexOf('elevenlabs') < voiceIds.indexOf('deepgram_tts'));
  assert.ok(voiceIds.indexOf('deepgram_tts') < voiceIds.indexOf('storyframe_dsp_fallback'));

  // Duration > 10s excludes VideoGen & Everypixel (maxDurationSec=10) and routes directly to Pexels Video
  const longClip = registry.resolveFailoverChain({
    capability: 'video',
    aspectRatio: '16:9',
    durationSec: 25,
  });
  assert.ok(!longClip.ordered.some((c) => c.spec.id === 'videogen'));
  assert.ok(!longClip.ordered.some((c) => c.spec.id === 'everypixel_video'));
  assert.equal(longClip.ordered[0].spec.id, 'pexels_video');
});

test('UnifiedProviderRegistry enforces concurrency limits, RPM limits, and 429 Retry-After cooldowns', () => {
  let fakeNow = 1_700_000_000_000;
  const registry = new UnifiedProviderRegistry(UNIFIED_PROVIDER_SPECS, {
    nowFn: () => fakeNow,
    envConfigFn: buildConfiguredEnvMock,
  });

  // Leonardo maxConcurrency = 2
  assert.equal(registry.tryAcquireSlot('leonardo_ai').acquired, true);
  assert.equal(registry.tryAcquireSlot('leonardo_ai').acquired, true);
  const third = registry.tryAcquireSlot('leonardo_ai');
  assert.equal(third.acquired, false);
  assert.match(third.reason || '', /Concurrency limit/);

  // Release both slots cleanly
  registry.recordSuccess('leonardo_ai', 120);
  registry.recordSuccess('leonardo_ai', 140);
  assert.equal(registry.getRuntimeMetrics('leonardo_ai').inFlight, 0);

  // Trigger a 429 rate-limit failure with Retry-After 12s
  assert.equal(registry.tryAcquireSlot('elevenlabs').acquired, true);
  registry.recordFailure('elevenlabs', {
    statusCode: 429,
    retryAfterMs: 12000,
    error: 'Too many requests Bearer secret-token-123',
  });
  const blocked = registry.checkAvailability('elevenlabs');
  assert.equal(blocked.available, false);
  assert.match(blocked.reason || '', /cooldown/i);
  assert.equal(
    registry.getRuntimeMetrics('elevenlabs').lastError?.includes('secret-token-123'),
    false,
    'Bearer secrets should be redacted from stored lastError'
  );

  // Advance clock past cooldown
  fakeNow += 12001;
  assert.equal(registry.checkAvailability('elevenlabs').available, true);
});

test('UnifiedProviderRegistry opens circuit breaker on repeated failures, fails over automatically, and recovers via half-open probe', async () => {
  let fakeNow = 1_700_000_100_000;
  const registry = new UnifiedProviderRegistry(UNIFIED_PROVIDER_SPECS, {
    nowFn: () => fakeNow,
    envConfigFn: buildConfiguredEnvMock,
  });

  // VideoGen has circuitFailureThreshold = 2 and circuitCooldownMs = 60000
  // Failover #1: VideoGen throws 503 -> automatic failover to Everypixel
  const run1 = await registry.executeWithFailover(
    { capability: 'video', aspectRatio: '9:16', durationSec: 5 },
    async (ctx) => {
      if (ctx.provider.id === 'videogen') {
        throw new ProviderInvocationError('VideoGen upstream 503', { statusCode: 503, retryable: true });
      }
      return { ok: true, id: ctx.provider.id };
    }
  );
  assert.equal(run1.providerUsed, 'everypixel_video');
  assert.equal(run1.fallbackUsed, true);
  assert.equal(run1.attempts.length, 2);
  assert.equal(registry.getRuntimeMetrics('videogen').circuitState, 'closed');

  // Failover #2: VideoGen fails again -> trips circuit breaker to OPEN
  const run2 = await registry.executeWithFailover(
    { capability: 'video', aspectRatio: '9:16', durationSec: 5 },
    async (ctx) => {
      if (ctx.provider.id === 'videogen') {
        throw new ProviderInvocationError('VideoGen upstream 500', { statusCode: 500, retryable: true });
      }
      return { ok: true, id: ctx.provider.id };
    }
  );
  assert.equal(run2.providerUsed, 'everypixel_video');
  assert.equal(registry.getRuntimeMetrics('videogen').circuitState, 'open');

  // While OPEN, videogen is skipped entirely from resolveFailoverChain
  const duringOpen = registry.resolveFailoverChain({
    capability: 'video',
    aspectRatio: '9:16',
    durationSec: 5,
  });
  assert.equal(duringOpen.ordered[0].spec.id, 'everypixel_video');
  assert.ok(duringOpen.excluded.some((e) => e.providerId === 'videogen' && /OPEN/.test(e.reason)));

  // Advance clock past circuitCooldownMs -> half_open -> probe succeeds -> closes circuit
  fakeNow += 60001;
  assert.equal(registry.getRuntimeMetrics('videogen').circuitState, 'half_open');
  const recovered = await registry.executeWithFailover(
    { capability: 'video', aspectRatio: '9:16', durationSec: 5 },
    async (ctx) => ({ ok: true, id: ctx.provider.id })
  );
  assert.equal(recovered.providerUsed, 'videogen');
  assert.equal(recovered.fallbackUsed, false);
  assert.equal(registry.getRuntimeMetrics('videogen').circuitState, 'closed');
});

test('UnifiedProviderRegistry throws FailoverExhaustedError when all candidates fail', async () => {
  const registry = new UnifiedProviderRegistry(UNIFIED_PROVIDER_SPECS, {
    envConfigFn: buildConfiguredEnvMock,
  });

  await assert.rejects(
    registry.executeWithFailover({ capability: 'text', skipLiveApis: true }, async () => null),
    (err: unknown) =>
      err instanceof FailoverExhaustedError &&
      err.capability === 'text' &&
      err.attempts.length === 1 &&
      err.attempts[0].providerId === 'storyframe_orchestrator'
  );
});

test('Failover exhaustion retains provider-specific image QA failure reasons', async () => {
  const registry = new UnifiedProviderRegistry(UNIFIED_PROVIDER_SPECS, {
    envConfigFn: buildConfiguredEnvMock,
  });

  await assert.rejects(
    registry.executeWithFailover(
      { capability: 'image', aspectRatio: '9:16' },
      async (ctx) => {
        throw new ProviderInvocationError(
          `${ctx.provider.id} image rejected by visual QA: Vision QA request failed with HTTP 403.`,
          { retryable: false }
        );
      }
    ),
    (err: unknown) =>
      err instanceof FailoverExhaustedError &&
      err.attempts.some((attempt) => attempt.error?.includes('HTTP 403')) &&
      err.message.includes('HTTP 403')
  );
});

test('Image provider failover continues after a strict visual QA rejection', async () => {
  const registry = new UnifiedProviderRegistry(UNIFIED_PROVIDER_SPECS, {
    envConfigFn: buildConfiguredEnvMock,
  });
  let firstProviderId = '';

  const run = await registry.executeWithFailover(
    { capability: 'image', aspectRatio: '9:16' },
    async (ctx) => {
      if (!firstProviderId) {
        firstProviderId = ctx.provider.id;
        throw new ProviderInvocationError(
          `${ctx.provider.id} image rejected by visual QA: Brightness mismatch: broad daytime illumination.`,
          { retryable: false }
        );
      }
      return { provider: ctx.provider.id, accepted: true };
    }
  );

  assert.equal(run.fallbackUsed, true);
  assert.notEqual(run.providerUsed, firstProviderId);
  assert.equal(run.result.provider, run.providerUsed);
  assert.equal(run.attempts[0].error?.includes('Brightness mismatch'), true);
});

test('Cloudflare retries rejected nighttime images with an enhanced low-light prompt and logs rejection reasons', async () => {
  const envKeys = [
    'CF_WORKER_AI_API_KEY',
    'CLOUDFLARE_API_TOKEN',
    'CLOUDFLARE_ACCOUNT_ID',
    'CLOUDFLARE_AI_IMAGE_MODEL',
    'LEONARDO_API_KEY',
    'PEXELS_API_KEY',
  ] as const;
  const previousEnv = new Map(envKeys.map((key) => [key, process.env[key]]));
  const originalFetch = globalThis.fetch;
  const originalWarn = console.warn;
  const prompts: string[] = [];
  const warnings: string[] = [];
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sf-night-retry-test-'));
  const brightImagePath = path.join(tmpDir, 'bright-scene.png');

  process.env.CF_WORKER_AI_API_KEY = 'test-cloudflare-token';
  process.env.CLOUDFLARE_ACCOUNT_ID = 'test-cloudflare-account';
  delete process.env.CLOUDFLARE_API_TOKEN;
  delete process.env.CLOUDFLARE_AI_IMAGE_MODEL;
  delete process.env.LEONARDO_API_KEY;
  delete process.env.PEXELS_API_KEY;
  console.warn = (...args: unknown[]) => warnings.push(args.map(String).join(' '));

  try {
    await execFileAsync('ffmpeg', [
      '-y',
      '-hide_banner',
      '-loglevel',
      'error',
      '-f',
      'lavfi',
      '-i',
      'testsrc2=s=720x1280:d=1,eq=brightness=0.22:contrast=0.75:saturation=0.45',
      '-frames:v',
      '1',
      brightImagePath,
    ]);
    const imageBytes = await fs.readFile(brightImagePath);
    globalThis.fetch = async (_input, init) => {
      prompts.push(String((JSON.parse(String(init?.body || '{}')) as { prompt?: unknown }).prompt || ''));
      return new Response(imageBytes, { status: 200, headers: { 'content-type': 'image/png' } });
    };

    await assert.rejects(
      generateSceneImageAsset({
        prompt: 'A neon city street after midnight',
        aspectRatio: '9:16',
        forceAiGeneration: true,
        globalStyle: buildGlobalStyleBible({
          prompt: 'A neon city street after midnight',
          visualStyle: 'Moody Film',
          aspectRatio: '9:16',
        }),
      }),
      /Cloudflare image rejected by visual QA/
    );

    assert.equal(prompts.length, 3);
    assert.doesNotMatch(prompts[0], /no daylight or broad bright illumination/i);
    assert.ok(prompts.slice(1).every((prompt) => /no daylight or broad bright illumination/i.test(prompt)));
    const rejectionLogs = warnings
      .filter((warning) => warning.includes('"event":"visual_qa_rejected"'))
      .map((warning) => JSON.parse(warning) as { reasons?: string[]; stage?: string });
    assert.equal(rejectionLogs.length, 3);
    assert.ok(rejectionLogs.every((entry) => entry.stage === 'frame_metrics'));
    assert.ok(rejectionLogs.every((entry) => entry.reasons?.some((reason) => /brightness mismatch/i.test(reason))));
  } finally {
    globalThis.fetch = originalFetch;
    console.warn = originalWarn;
    for (const [key, value] of previousEnv) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('Cloudflare image generation retries empty responses with fresh seeds', async () => {
  const envKeys = [
    'CF_WORKER_AI_API_KEY',
    'CLOUDFLARE_API_TOKEN',
    'CLOUDFLARE_ACCOUNT_ID',
    'CLOUDFLARE_AI_IMAGE_MODEL',
    'LEONARDO_API_KEY',
    'PEXELS_API_KEY',
  ] as const;
  const previousEnv = new Map(envKeys.map((key) => [key, process.env[key]]));
  const originalFetch = globalThis.fetch;
  let requestCount = 0;
  const requestBodies: Array<Record<string, unknown>> = [];

  process.env.CF_WORKER_AI_API_KEY = 'test-cloudflare-token';
  process.env.CLOUDFLARE_ACCOUNT_ID = 'test-cloudflare-account';
  process.env.CLOUDFLARE_AI_IMAGE_MODEL = '@cf/stabilityai/stable-diffusion-xl-base-1.0';
  delete process.env.CLOUDFLARE_API_TOKEN;
  delete process.env.LEONARDO_API_KEY;
  delete process.env.PEXELS_API_KEY;
  globalThis.fetch = async (_input, init) => {
    requestCount += 1;
    requestBodies.push(JSON.parse(String(init?.body || '{}')) as Record<string, unknown>);
    return new Response(JSON.stringify({ result: { image: '' } }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };

  try {
    await assert.rejects(
      generateSceneImageAsset({
        prompt: 'A lighthouse on a rocky coast at sunset',
        aspectRatio: '9:16',
        forceAiGeneration: true,
      }),
      /Cloudflare returned an empty image response/
    );
    assert.equal(requestCount, 3);
    assert.equal(
      new Set(requestBodies.map((body) => body.seed)).size,
      3,
      'Cloudflare models with seed support should continue to receive a fresh seed per retry'
    );
    assert.ok(requestBodies.every((body) => body.width === 576 && body.height === 1024));
    assert.deepEqual(
      requestBodies.map((body) => Object.keys(body).sort()),
      Array.from({ length: 3 }, () => ['height', 'prompt', 'seed', 'steps', 'width'])
    );
    assert.ok(requestBodies.every((body) => body.steps === 8));
  } finally {
    globalThis.fetch = originalFetch;
    for (const [key, value] of previousEnv) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test('Cloudflare image HTTP errors retain provider details without sending unsupported FLUX inputs', async () => {
  const envKeys = [
    'CF_WORKER_AI_API_KEY',
    'CLOUDFLARE_API_TOKEN',
    'CLOUDFLARE_ACCOUNT_ID',
    'CLOUDFLARE_AI_IMAGE_MODEL',
    'LEONARDO_API_KEY',
    'PEXELS_API_KEY',
  ] as const;
  const previousEnv = new Map(envKeys.map((key) => [key, process.env[key]]));
  const originalFetch = globalThis.fetch;
  const primaryBodies: Array<Record<string, unknown>> = [];

  process.env.CF_WORKER_AI_API_KEY = 'test-cloudflare-token';
  process.env.CLOUDFLARE_ACCOUNT_ID = 'test-cloudflare-account';
  delete process.env.CLOUDFLARE_API_TOKEN;
  delete process.env.CLOUDFLARE_AI_IMAGE_MODEL;
  delete process.env.LEONARDO_API_KEY;
  delete process.env.PEXELS_API_KEY;
  globalThis.fetch = async (input, init) => {
    if (String(input).endsWith('/@cf/black-forest-labs/flux-1-schnell')) {
      primaryBodies.push(JSON.parse(String(init?.body || '{}')) as Record<string, unknown>);
    }
    return new Response(
      JSON.stringify({
        errors: [{ message: "Additional properties '/width, /height, /seed' not allowed" }],
        success: false,
        result: {},
      }),
      { status: 400, headers: { 'content-type': 'application/json' } }
    );
  };

  try {
    await assert.rejects(
      generateSceneImageAsset({
        prompt: 'A lighthouse on a rocky coast at sunset',
        aspectRatio: '9:16',
        forceAiGeneration: true,
      }),
      /Cloudflare image request failed with HTTP 400:.*Additional properties/
    );
    assert.equal(primaryBodies.length, 3);
    assert.ok(
      primaryBodies.every(
        (body) =>
          Object.keys(body).sort().join(',') === 'prompt,steps' &&
          body.steps === 8
      )
    );
  } finally {
    globalThis.fetch = originalFetch;
    for (const [key, value] of previousEnv) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test('Cloudflare image fetch failures preserve safe network, timeout, and abort details', { timeout: 15000 }, async () => {
  const envKeys = [
    'CF_WORKER_AI_API_KEY',
    'CLOUDFLARE_API_TOKEN',
    'CLOUDFLARE_ACCOUNT_ID',
    'CLOUDFLARE_AI_IMAGE_MODEL',
    'LEONARDO_API_KEY',
    'PEXELS_API_KEY',
  ] as const;
  const previousEnv = new Map(envKeys.map((key) => [key, process.env[key]]));
  const originalFetch = globalThis.fetch;
  const originalWarn = console.warn;
  const warnings: string[] = [];
  const scenarios = [
    {
      label: 'network',
      error: new TypeError('fetch failed', {
        cause: Object.assign(
          new Error('socket hang up Bearer test-cloudflare-token https://private.example/path'),
          { code: 'ECONNRESET' }
        ),
      }),
      expectedKind: 'network',
      expectedMessage: 'TypeError: fetch failed',
      expectedCause: 'ECONNRESET',
      expectedDiagnostic: 'ECONNRESET',
    },
    {
      label: 'timeout',
      error: new DOMException('The operation timed out', 'TimeoutError'),
      expectedKind: 'timeout',
      expectedMessage: 'timed out (TimeoutError: The operation timed out)',
      expectedCause: '',
      expectedDiagnostic: 'TimeoutError',
    },
    {
      label: 'abort',
      error: new DOMException('The operation was aborted', 'AbortError'),
      expectedKind: 'aborted',
      expectedMessage: 'was aborted (AbortError: The operation was aborted)',
      expectedCause: '',
      expectedDiagnostic: 'AbortError',
    },
  ] as const;

  process.env.CF_WORKER_AI_API_KEY = 'test-cloudflare-token';
  process.env.CLOUDFLARE_ACCOUNT_ID = 'test-cloudflare-account';
  delete process.env.CLOUDFLARE_API_TOKEN;
  delete process.env.CLOUDFLARE_AI_IMAGE_MODEL;
  delete process.env.LEONARDO_API_KEY;
  delete process.env.PEXELS_API_KEY;
  console.warn = (...args: unknown[]) => warnings.push(args.map(String).join(' '));

  try {
    for (const scenario of scenarios) {
      warnings.length = 0;
      unifiedProviderRegistry.recordSuccess('cloudflare_workers_ai', 0);
      globalThis.fetch = async (input) => {
        if (String(input).endsWith('/@cf/black-forest-labs/flux-1-schnell')) {
          throw scenario.error;
        }
        return new Response('fallback unavailable', { status: 503 });
      };

      await assert.rejects(
        generateSceneImageAsset({
          prompt: 'A lighthouse on a rocky coast at sunset',
          aspectRatio: '9:16',
          forceAiGeneration: true,
        }),
        (error: unknown) => {
          assert.ok(error instanceof FailoverExhaustedError);
          assert.ok(error.message.includes(scenario.expectedMessage), error.message);
          if (scenario.expectedCause) assert.ok(error.message.includes(scenario.expectedCause));
          assert.equal(error.message.includes('test-cloudflare-token'), false);
          assert.equal(error.message.includes('private.example'), false);
          return true;
        },
        `${scenario.label} failure should retain a safe diagnostic`
      );

      const networkWarning = warnings.find((warning) => warning.includes('cloudflare_network_error'));
      assert.ok(networkWarning?.includes(`"failureKind":"${scenario.expectedKind}"`));
      assert.ok(networkWarning?.includes(scenario.expectedDiagnostic));
      assert.equal(networkWarning?.includes('test-cloudflare-token'), false);
      assert.equal(networkWarning?.includes('private.example'), false);
    }
  } finally {
    globalThis.fetch = originalFetch;
    console.warn = originalWarn;
    for (const [key, value] of previousEnv) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test('UnifiedProviderRegistry snapshot reports capabilities, limits, and failover chains safely', () => {
  const registry = new UnifiedProviderRegistry();
  const snap = registry.getRegistrySnapshot();
  assert.ok(snap.summary.totalProviders >= 14);
  assert.ok(snap.failoverChains.image.orderedIds.includes('studio_vault_fallback'));
  assert.ok(snap.failoverChains.storage.orderedIds.includes('local_signed_vault'));
  assert.ok(snap.providers.every((p) => p.limits.rpmLimit > 0 && p.limits.maxConcurrency > 0));
});


test('UnifiedProviderRegistry continues to the local voice fallback after a non-retryable provider 4xx', async () => {
  const registry = new UnifiedProviderRegistry(UNIFIED_PROVIDER_SPECS, {
    envConfigFn: buildConfiguredEnvMock,
  });

  const run = await registry.executeWithFailover(
    { capability: 'voice' },
    async (ctx) => {
      if (ctx.provider.id === 'elevenlabs' || ctx.provider.id === 'deepgram_tts') {
        throw new ProviderInvocationError(`${ctx.provider.id} rejected request`, {
          statusCode: 400,
          retryable: false,
        });
      }
      return { ok: true, provider: ctx.provider.id };
    }
  );

  assert.equal(run.providerUsed, 'storyframe_dsp_fallback');
  assert.equal(run.result.provider, 'storyframe_dsp_fallback');
  assert.equal(run.attempts.length, 3);
  assert.equal(run.attempts[1].statusCode, 400);
  assert.equal(run.fallbackUsed, true);
});
