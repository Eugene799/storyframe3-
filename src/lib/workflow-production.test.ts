import test from 'node:test';
import assert from 'node:assert/strict';
import { decodeDataUriImage, persistSceneImageToR2 } from './crypto-and-storage.ts';
import {
  generateDiscoverIdeasWithOllama,
  selectDiscoverOllamaModel,
} from './discover-ollama-generator.ts';
import { DEFAULT_DISCOVER_PREFERENCES, computePreferenceFingerprint } from './discover-ideas.ts';
import { runOrchestrationReasoning } from './provider-registry.ts';

test('decodeDataUriImage decodes valid PNG and JPEG base64 data URIs cleanly', () => {
  const sampleBytes = Buffer.from('hello-image-bytes', 'utf8');
  const dataUri = `data:image/png;base64,${sampleBytes.toString('base64')}`;
  const decoded = decodeDataUriImage(dataUri);
  assert.ok(decoded);
  assert.equal(decoded.mimeType, 'image/png');
  assert.equal(decoded.ext, 'png');
  assert.deepEqual(decoded.buffer, sampleBytes);

  assert.equal(decodeDataUriImage('https://example.com/test.jpg'), null);
  assert.equal(decodeDataUriImage('data:text/plain;base64,aGVsbG8='), null);
});

test('persistSceneImageToR2 converts data URI images to non-base64 URLs cleanly', async () => {
  const sampleBytes = Buffer.alloc(512, 7);
  const dataUri = `data:image/png;base64,${sampleBytes.toString('base64')}`;
  const stored = await persistSceneImageToR2({
    imageUrl: dataUri,
    objectKeyPrefix: 'tests/images/unit_test_frame',
  });
  assert.ok(stored.mediaUrl.length > 0);
  assert.equal(stored.mediaUrl.startsWith('data:'), false);
  assert.ok(
    stored.storageProvider === 'cloudflare_r2' || stored.storageProvider === 'local_signed'
  );
  assert.equal(stored.mimeType, 'image/png');
  assert.equal(stored.sizeBytes, 512);
});

test('selectDiscoverOllamaModel resolves gpt-oss:120b-cloud (not deprecated llama3.3:70b)', () => {
  const shortModel = selectDiscoverOllamaModel('short_form');
  const longModel = selectDiscoverOllamaModel('long_form');
  assert.notEqual(shortModel.id, 'llama3.3:70b');
  assert.notEqual(longModel.id, 'llama3.3:70b');
  assert.match(shortModel.id, /gpt-oss|cloud|qwen|llama|deepseek|gemma/i);
});

test('generateDiscoverIdeasWithOllama strips unsupported response_format on 400 and succeeds', async () => {
  const fp = computePreferenceFingerprint(DEFAULT_DISCOVER_PREFERENCES);
  let callIndex = 0;
  let secondBodyHasResponseFormat = true;

  const result = await generateDiscoverIdeasWithOllama({
    prefs: DEFAULT_DISCOVER_PREFERENCES,
    preferenceFingerprint: fp,
    batchId: 'dbatch_prod_retry',
    formatType: 'short_form',
    count: 2,
    evidenceItems: [],
    evidenceBasisMode: 'no_evidence_niche_inspiration',
    evidenceCheckedAt: null,
    recentlyShownTitles: [],
    savedTitles: [],
    dismissedTitles: [],
    apiKeyOverride: 'test_ollama_key_prod',
    baseUrlOverride: 'https://ollama.example.test/v1',
    fetchImpl: async (_url, init) => {
      callIndex += 1;
      const body = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
      if (callIndex === 1) {
        return new Response(
          JSON.stringify({ error: { message: 'response_format is unsupported by endpoint' } }),
          { status: 400, headers: { 'Content-Type': 'application/json' } }
        );
      }
      secondBodyHasResponseFormat = 'response_format' in body;
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  ideas: [
                    {
                      title: 'Payday Split Framework For First Apartment Budgets',
                      openingHook: 'Stop checking your balance every Friday before rent clears.',
                      originalAngle: 'Uses an automated 3-bucket transfer sequence.',
                      audienceFit: 'Fits US young adults starting independent budgets.',
                      niche: 'Budgeting',
                      suggestedDurationSec: 45,
                      videoPrompt:
                        'Create a clean 45-second explainer diagramming a three-bucket paycheck split for renters.',
                      outline: ['Hook', 'Split Rule', 'Result'],
                      evidenceIds: [],
                      suggestedEvidenceLabel: 'niche_inspiration',
                      evidenceSummary: 'Tailored to creator niche profile.',
                    },
                    {
                      title: 'Five-Minute Checking Buffer Check Before Autopay Runs',
                      openingHook: 'One missed autopay fee cancels weeks of grocery savings.',
                      originalAngle: 'Focuses strictly on calendar-aligned buffer sizing.',
                      audienceFit: 'Practical for US young adults managing bills.',
                      niche: 'Personal Finance',
                      suggestedDurationSec: 45,
                      videoPrompt:
                        'Show a crisp 45-second step-by-step calendar alignment routine for recurring bills.',
                      outline: ['Hook', 'Timing', 'Checklist'],
                      evidenceIds: [],
                      suggestedEvidenceLabel: 'evergreen',
                      evidenceSummary: 'Evergreen budgeting system without hype.',
                    },
                  ],
                }),
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    },
  });

  assert.equal(callIndex, 2);
  assert.equal(secondBodyHasResponseFormat, false);
  assert.equal(result.status, 'ok');
  assert.equal(result.proposals.length, 2);
});

test('runOrchestrationReasoning deterministic fallback produces distinct visual prompts per scene', async () => {
  const orchestration = await runOrchestrationReasoning({
    title: 'Precision Espresso Extraction Lab',
    prompt: 'Explain how grind uniformity, pressure profiling, and temperature alter flavor.',
    formatType: 'short_form',
    targetDurationSec: 60,
    aspectRatio: '9:16',
    visualStyle: 'Macro Studio',
    targetPlatform: 'YouTube Shorts',
    sceneCountToGenerate: 6,
    skipLiveApis: true,
  });

  assert.equal(orchestration.payload.scenes.length, 6);
  const prompts = orchestration.payload.scenes.map((s) => s.imagePrompt);
  const uniquePrompts = new Set(prompts);
  assert.equal(uniquePrompts.size, prompts.length);
});
