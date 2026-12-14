import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  computeStudioStateFingerprint,
  consumeSseBuffer,
} from './studio-realtime.ts';
import { sanitizeCloudflareImageModel } from './env-config.ts';
import { alignAudioWithDeepgramNova2 } from './provider-registry.ts';

describe('Real-time Studio Sync & Production Provider Guards', () => {
  it('sanitizes misconfigured Cloudflare image model tokens back to FLUX.1-schnell', () => {
    assert.equal(
      sanitizeCloudflareImageModel('cfat_1234567890abcdef_secret_token'),
      '@cf/black-forest-labs/flux-1-schnell'
    );
    assert.equal(
      sanitizeCloudflareImageModel('   '),
      '@cf/black-forest-labs/flux-1-schnell'
    );
    assert.equal(
      sanitizeCloudflareImageModel(undefined),
      '@cf/black-forest-labs/flux-1-schnell'
    );
    assert.equal(
      sanitizeCloudflareImageModel('@cf/black-forest-labs/flux-1-schnell'),
      '@cf/black-forest-labs/flux-1-schnell'
    );
    assert.equal(
      sanitizeCloudflareImageModel('@cf/stabilityai/stable-diffusion-xl-base-1.0'),
      '@cf/stabilityai/stable-diffusion-xl-base-1.0'
    );
  });

  it('produces deterministic fingerprints and detects any Cloud SQL state change', () => {
    const base = {
      creditsRemaining: 2500,
      planTier: 'director_studio',
      projectsCount: 3,
      latestProjectUpdatedAt: '2026-12-13T10:00:00.000Z',
      renderJobsSignature: '10:completed:100:renders/u/p1.mp4',
      publishingJobsSignature: '4:scheduled:',
      generationJobsCount: 5,
      assetsCount: 12,
      providerUsageCount: 9,
      creditTransactionsCount: 2,
    };

    const fp1 = computeStudioStateFingerprint(base);
    const fp2 = computeStudioStateFingerprint({ ...base });
    assert.equal(fp1, fp2);

    const fpCredits = computeStudioStateFingerprint({
      ...base,
      creditsRemaining: 2490,
    });
    assert.notEqual(fp1, fpCredits);

    const fpRender = computeStudioStateFingerprint({
      ...base,
      renderJobsSignature: '10:completed:100:renders/u/p1.mp4,11:rendering:40:',
    });
    assert.notEqual(fp1, fpRender);
  });

  it('parses chunked SSE streams, CRLF framing, and keepalive comments cleanly', () => {
    const chunk1 = ': keepalive 123\r\n\r\nevent: connected\r\ndata: {"ok":true}\r\n\r\nevent: workspace_up';
    const first = consumeSseBuffer(chunk1);
    assert.equal(first.events.length, 1);
    assert.equal(first.events[0].event, 'connected');
    assert.equal(first.events[0].data, '{"ok":true}');
    assert.equal(first.remainder, 'event: workspace_up');

    const chunk2 = `${first.remainder}date\ndata: {"credits":99}\n\n`;
    const second = consumeSseBuffer(chunk2);
    assert.equal(second.events.length, 1);
    assert.equal(second.events[0].event, 'workspace_update');
    assert.deepEqual(JSON.parse(second.events[0].data), { credits: 99 });
    assert.equal(second.remainder, '');
  });

  it('returns deterministic fallback cues when Deepgram receives an undersized buffer', async () => {
    const res = await alignAudioWithDeepgramNova2({
      audioBuffer: Buffer.from('tiny'),
      contentType: 'audio/mpeg',
      fallbackText: 'StoryFrame compiles real H.264 masters and uploads them to Cloudflare R2.',
      fallbackDurationSec: 6,
    });

    assert.equal(res.providerUsed, 'deterministic_aligner');
    assert.ok(res.cues.length >= 2);
    assert.equal(res.cues[0].startSec, 0);
    assert.ok(res.cues[res.cues.length - 1].endSec <= 6.05);
  });
});
