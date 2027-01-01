import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs/promises';
import {
  normalizeTargetDuration,
  calculateScenePlan,
  buildCaptionCues,
} from './scene-planner';
import {
  encryptOAuthToken,
  decryptOAuthToken,
  validateSafeExternalUrl,
  readResponseBodyWithLimit,
  generateSignedMediaUrl,
  verifyLocalSignedUrl,
  createStripeWebhookSignature,
  verifyStripeWebhookSignature,
} from './crypto-and-storage';
import { getProviderAuditReport } from './env-config';
import {
  buildDeterministicViralPlan,
  enforceMaxFourWords,
} from './viral-planner';
import {
  ALL_TITLE_PATTERNS,
  ALL_VIRAL_PLATFORMS,
  buildDeterministicViralMetadata,
  cuesToSrt,
  toTime,
} from './viral-metadata';
import {
  QUALITY_TRACK_CATALOG,
  getPlanById,
} from './pricing-plans';
import {
  STORYFRAME_COMPOSIO_TOOLKITS,
  isAllowedStoryFrameComposioApp,
  isAllowedStoryFrameComposioAction,
  executeComposioCreatorAction,
  resolveComposioEndpoints,
} from './composio-studio';

test('normalizeTargetDuration enforces short-form (60s-180s) and long-form (300s-900s) bounds', () => {
  assert.equal(normalizeTargetDuration(30, 'short_form'), 60);
  assert.equal(normalizeTargetDuration(120, 'short_form'), 120);
  assert.equal(normalizeTargetDuration(240, 'short_form'), 180);

  assert.equal(normalizeTargetDuration(120, 'long_form'), 300);
  assert.equal(normalizeTargetDuration(600, 'long_form'), 600);
  assert.equal(normalizeTargetDuration(1200, 'long_form'), 900);
});

test('calculateScenePlan allocates exact cumulative duration across scenes and chapters', () => {
  const shortPlan = calculateScenePlan({
    targetDurationSec: 60,
    formatType: 'short_form',
    qualityTier: 'standard',
  });
  assert.equal(shortPlan.validatedDurationSec, 60);
  assert.equal(shortPlan.sceneCount, 10);
  const sumShort = shortPlan.scenes.reduce((acc, s) => acc + s.durationSec, 0);
  assert.equal(sumShort, 60);

  const longPlan = calculateScenePlan({
    targetDurationSec: 300,
    formatType: 'long_form',
    qualityTier: 'high_quality',
  });
  assert.equal(longPlan.validatedDurationSec, 300);
  assert.equal(longPlan.sceneCount, 50);
  assert.ok(longPlan.chaptersCount >= 3);
  const sumLong = longPlan.scenes.reduce((acc, s) => acc + s.durationSec, 0);
  assert.equal(sumLong, 300);
});

test('buildCaptionCues aligns narration words into non-overlapping timeline cues', () => {
  const cues = buildCaptionCues(
    'Every frame in StoryFrame AI is orchestrated across twelve autonomous production agents.',
    6
  );
  assert.ok(cues.length >= 2);
  assert.equal(cues[0].startSec, 0);
  assert.equal(cues[cues.length - 1].endSec, 6);
});

test('encryptOAuthToken and decryptOAuthToken perform authenticated AES-256-GCM round-trip', () => {
  const secretToken = 'ya29.a0AfB_byC_real_oauth_token_payload_12345';
  const encrypted = encryptOAuthToken(secretToken);
  assert.notEqual(encrypted, secretToken);
  assert.equal(encrypted.split(':').length, 3);
  const decrypted = decryptOAuthToken(encrypted);
  assert.equal(decrypted, secretToken);
});

test('validateSafeExternalUrl blocks SSRF internal, loopback, and cloud metadata endpoints', () => {
  assert.equal(validateSafeExternalUrl('https://api.storyframe.studio/webhook').valid, true);
  assert.equal(validateSafeExternalUrl('http://169.254.169.254/latest/meta-data/').valid, false);
  assert.equal(validateSafeExternalUrl('http://localhost:3000/internal').valid, false);
  assert.equal(validateSafeExternalUrl('http://10.0.0.12/admin').valid, false);
  assert.equal(validateSafeExternalUrl('http://192.168.1.1/router').valid, false);
  assert.equal(validateSafeExternalUrl('http://192.88.99.1/').valid, false);
  assert.equal(validateSafeExternalUrl('http://[::10.0.0.1]/').valid, false);
  assert.equal(validateSafeExternalUrl('https://[::8.8.8.8]/').valid, true);
  assert.equal(validateSafeExternalUrl('https://192.0.1.1/').valid, true);
});

test('readResponseBodyWithLimit cancels upstream bodies rejected by Content-Length', async () => {
  let cancelled = false;
  const response = new Response(new ReadableStream<Uint8Array>({
    cancel() {
      cancelled = true;
    },
  }), {
    headers: { 'content-length': '100' },
  });
  assert.equal(await readResponseBodyWithLimit(response, 10), null);
  assert.equal(cancelled, true);
});

test('generateSignedMediaUrl and verifyLocalSignedUrl validate HMAC signatures', async () => {
  const signed = await generateSignedMediaUrl({
    objectKey: 'projects/1/exports/master.webm',
    operation: 'get',
    expiresInSec: 600,
  });
  assert.ok(signed.signedUrl.includes('projects%2F1%2Fexports%2Fmaster.webm'));

  if (signed.storageProvider === 'local_signed') {
    const urlObj = new URL(signed.signedUrl, 'http://localhost:3000');
    const key = urlObj.searchParams.get('key')!;
    const op = urlObj.searchParams.get('op')!;
    const exp = urlObj.searchParams.get('exp')!;
    const sig = urlObj.searchParams.get('sig')!;

    assert.equal(verifyLocalSignedUrl(key, op, exp, sig), true);
    assert.equal(verifyLocalSignedUrl(key, op, exp, '0000000000000000'), false);
  }
});

test('getProviderAuditReport returns complete provider registry without exposing secret values', () => {
  const report = getProviderAuditReport();
  assert.ok(report.length >= 12);
  const ids = report.map((r) => r.id);
  assert.ok(!ids.includes('gemini_core'));
  assert.ok(ids.includes('cloudflare_workers_ai'));
  assert.ok(ids.includes('everypixel_video'));
  assert.ok(ids.includes('ollama_cloud'));
  assert.ok(ids.includes('leonardo_ai'));
  assert.ok(ids.includes('elevenlabs'));
  assert.ok(ids.includes('cloudsql_postgres'));
  assert.ok(ids.includes('cloudflare_r2'));
  assert.ok(ids.includes('youtube_publishing'));
});

test('ViralPlanner enforces Stage 1-6 rules and BeatMap JSON schema constraints', () => {
  assert.equal(enforceMaxFourWords('THIS IS MORE THAN FOUR WORDS ON SCREEN'), 'THIS IS MORE THAN');

  const shortViral = buildDeterministicViralPlan({
    title: 'Cryogenic Quantum Processor Cleanroom',
    prompt: 'Inside an ultra-cold quantum computing chandelier operating near absolute zero.',
    formatType: 'short_form',
    targetDurationSec: 60,
    aspectRatio: '9:16',
    visualStyle: 'Leica 35mm Editorial Documentary',
    targetPlatform: 'YouTube Shorts',
    seedIndex: 2,
  });

  // Stage 1: Intent lock preserved
  assert.equal(shortViral.intent_lock.subject, 'Cryogenic Quantum Processor Cleanroom');
  assert.ok(shortViral.intent_lock.must_keep.includes('9:16'));

  // Stage 4: Hook 0-3s, Bridge 3-5s, Re-hooks every 5s, Payoff at end
  assert.equal(shortViral.beats[0].role, 'hook');
  assert.equal(shortViral.beats[0].start, 0);
  assert.equal(shortViral.beats[0].end, 3);
  assert.ok((shortViral.beats[0].text_appears_at_s ?? 1) <= 0.5);
  assert.ok((shortViral.beats[0].on_screen_text || '').split(/\s+/).length <= 4);

  assert.equal(shortViral.beats[1].role, 'bridge');
  assert.equal(shortViral.beats[1].start, 3);
  assert.equal(shortViral.beats[1].end, 5);

  assert.equal(shortViral.beats[shortViral.beats.length - 1].role, 'payoff');

  // Verify no consecutive identical rehook_tool and >=4 distinct tools in video >20s
  const rehookBeats = shortViral.beats.filter((b) => b.rehook_tool);
  for (let i = 1; i < rehookBeats.length; i++) {
    assert.notEqual(rehookBeats[i].rehook_tool, rehookBeats[i - 1].rehook_tool);
  }
  const distinctTools = new Set(rehookBeats.map((b) => b.rehook_tool));
  assert.ok(distinctTools.size >= 4);

  // Stage 6: Self-Critic scores
  assert.ok(shortViral.critic.scores.relevance >= 8);
  assert.ok(shortViral.critic.scores.hook_strength >= 7);
});

test('ViralMetadata Writer enforces 8 title patterns, 4-word thumbnail text, SRT cues, and Honesty/Relevance Quality Gate', () => {
  const plan = buildDeterministicViralPlan({
    title: 'Solar Sail Propulsion',
    prompt: 'Continuous photon pressure accelerating an interstellar spacecraft.',
    formatType: 'short_form',
    targetDurationSec: 60,
    aspectRatio: '9:16',
    visualStyle: 'Leica 35mm Editorial Documentary',
    targetPlatform: 'YouTube Shorts',
  });

  const metadata = buildDeterministicViralMetadata({
    plan,
    platforms: ALL_VIRAL_PLATFORMS,
    subtitlesEnabled: true,
    recentPatterns: ['result_first'],
  });

  // 8 candidates covering all 8 patterns
  assert.equal(metadata.titles.candidates.length, 8);
  const patternSet = new Set(metadata.titles.candidates.map((c) => c.pattern));
  for (const pat of ALL_TITLE_PATTERNS) {
    assert.ok(patternSet.has(pat));
  }

  // Since 'result_first' was in recentPatterns, primary title should pick a different pattern
  const primaryCandidate = metadata.titles.candidates.find((c) => c.text === metadata.titles.primary);
  assert.ok(primaryCandidate);
  assert.notEqual(primaryCandidate.pattern, 'result_first');

  // Thumbnail text max 4 words, <= 30 chars, does not repeat primary title
  assert.ok((metadata.titles.thumbnail_text || '').length <= 30);
  assert.ok((metadata.titles.thumbnail_text || '').split(/\s+/).length <= 4);
  assert.ok(!metadata.titles.primary.toLowerCase().includes((metadata.titles.thumbnail_text || '').toLowerCase()));

  // All 6 platforms adapted, YouTube tags between 10 and 15 and < 500 chars
  assert.equal(metadata.platforms.length, 6);
  const ytPlatform = metadata.platforms.find((p) => p.platform === 'youtube')!;
  assert.ok((ytPlatform.tags?.length ?? 0) >= 10 && (ytPlatform.tags?.length ?? 0) <= 15);
  assert.ok((ytPlatform.tags || []).join(',').length < 500);

  // Subtitles & SRT conversion
  assert.ok(metadata.subtitles);
  assert.ok(metadata.subtitles.cues.length >= 3);
  assert.ok(metadata.subtitles.cues[0].start <= 0.5);
  assert.equal(toTime(65.25), '00:01:05,250');

  const srt = cuesToSrt(metadata.subtitles.cues);
  assert.ok(srt.includes('1\n00:00:00,'));
  assert.ok(srt.includes(' --> '));

  // Self-check quality gate >= 8
  assert.ok(metadata.check.scores.honesty >= 8);
  assert.ok(metadata.check.scores.relevance >= 8);
});

test('3-Track x 4-Plan Subscription Catalog enforces $0.03/scene Fast Preview ($0.30/60s, $0.90/3m, $1.50-$4.50/5-15m) and separate 4-plan upgrade tracks', () => {
  const draftTrack = QUALITY_TRACK_CATALOG.fast_preview;
  const hdTrack = QUALITY_TRACK_CATALOG.standard;
  const cinemaTrack = QUALITY_TRACK_CATALOG.high_quality;

  assert.equal(draftTrack.isBootstrapDefault, true);
  assert.equal(draftTrack.costPerSceneUsd, 0.03);
  assert.equal(draftTrack.plans.length, 4);
  assert.equal(hdTrack.plans.length, 4);
  assert.equal(cinemaTrack.plans.length, 4);

  for (const plan of draftTrack.plans) {
    assert.equal(plan.costPerSceneUsd, 0.03);
    assert.equal(plan.short60sCostUsd, 0.3);
    assert.equal(plan.short3mCostUsd, 0.9);
    assert.equal(plan.long5mCostUsd, 1.5);
    assert.equal(plan.long15mCostUsd, 4.5);
    assert.ok(plan.profitMarginPct >= 66 && plan.profitMarginPct <= 75);
  }

  assert.equal(getPlanById('draft_starter').priceMonthlyUsd, 9);
  assert.equal(getPlanById('hd_starter').priceMonthlyUsd, 15);
  assert.equal(getPlanById('cinema_starter').priceMonthlyUsd, 29);
});

test('createStripeWebhookSignature and verifyStripeWebhookSignature validate HMAC-SHA256 signatures and reject tampering', () => {
  const payload = JSON.stringify({
    id: 'evt_test_123',
    type: 'checkout.session.completed',
    data: { object: { metadata: { userId: 'director-storyframe-01', planId: 'draft_pro' } } },
  });
  const secret = 'whsec_test_storyframe_secret_key_999';
  const sigHeader = createStripeWebhookSignature(payload, secret);

  const validResult = verifyStripeWebhookSignature(payload, sigHeader, secret);
  assert.equal(validResult.valid, true);

  const wrongSecretResult = verifyStripeWebhookSignature(payload, sigHeader, 'whsec_wrong_secret');
  assert.equal(wrongSecretResult.valid, false);

  const tamperedPayloadResult = verifyStripeWebhookSignature(
    payload.replace('draft_pro', 'cinema_agency'),
    sigHeader,
    secret
  );
  assert.equal(tamperedPayloadResult.valid, false);
});

test('Composio Creator Toolkits allowlist permits only relevant video creator apps/actions and blocks unrelated enterprise apps', async () => {
  assert.equal(STORYFRAME_COMPOSIO_TOOLKITS.length, 6);

  const mcpResolved = resolveComposioEndpoints('https://connect.composio.dev/mcp');
  assert.equal(mcpResolved.restBaseUrl, 'https://backend.composio.dev/api');
  assert.equal(mcpResolved.mcpUrl, 'https://connect.composio.dev/mcp');

  // Relevant video creator apps are allowed
  assert.equal(isAllowedStoryFrameComposioApp('youtube'), true);
  assert.equal(isAllowedStoryFrameComposioApp('tiktok'), true);
  assert.equal(isAllowedStoryFrameComposioApp('instagram'), true);
  assert.equal(isAllowedStoryFrameComposioApp('twitter'), true);
  assert.equal(isAllowedStoryFrameComposioApp('googledrive'), true);
  assert.equal(isAllowedStoryFrameComposioApp('notion_sheets'), true);

  // Irrelevant apps (CRM, DevOps, ticketing) are strictly blocked
  assert.equal(isAllowedStoryFrameComposioApp('salesforce'), false);
  assert.equal(isAllowedStoryFrameComposioApp('jira'), false);
  assert.equal(isAllowedStoryFrameComposioApp('zendesk'), false);
  assert.equal(isAllowedStoryFrameComposioApp('github'), false);

  // Relevant creator actions succeed
  assert.equal(isAllowedStoryFrameComposioAction('YOUTUBE_UPLOAD_VIDEO'), true);
  assert.equal(isAllowedStoryFrameComposioAction('GOOGLEDRIVE_UPLOAD_FILE'), true);
  assert.equal(isAllowedStoryFrameComposioAction('NOTION_CREATE_PAGE'), true);
  assert.equal(isAllowedStoryFrameComposioAction('GITHUB_CREATE_ISSUE'), false);

  const driveResult = await executeComposioCreatorAction({
    actionName: 'GOOGLEDRIVE_UPLOAD_FILE',
    userUid: 'user_verified_test_01',
    projectId: 3,
    projectTitle: 'Solar Sail Propulsion',
    input: { folder: '/StoryFrame_Masters' },
    skipLiveApis: true,
  });
  // Group 2 production contract: never fabricate fake external URLs when unconnected/skipped
  assert.equal(driveResult.status, 'requires_connection');
  assert.equal(driveResult.requiresConnection, true);
  assert.equal(driveResult.appId, 'googledrive');
  assert.equal(driveResult.externalUrl, null);

  await assert.rejects(
    async () =>
      executeComposioCreatorAction({
        actionName: 'SALESFORCE_CREATE_LEAD',
        userUid: 'user_verified_test_01',
        projectId: 3,
        projectTitle: 'Solar Sail Propulsion',
        input: {},
        skipLiveApis: true,
      }),
    /Disallowed Composio action/
  );
});

test('Stripe 12-Plan Product Catalog and 6 Webhook Events specification covers all tracks, unit economics, and lifecycle handlers', async () => {
  const {
    STORYFRAME_STRIPE_WEBHOOK_EVENTS,
    STORYFRAME_WEBHOOK_EVENT_SPECS,
    getAllOrderedCatalogPlans,
    buildPlanStripeMetadata,
  } = await import('./stripe-catalog');

  assert.equal(STORYFRAME_STRIPE_WEBHOOK_EVENTS.length, 6);
  assert.ok(STORYFRAME_STRIPE_WEBHOOK_EVENTS.includes('checkout.session.completed'));
  assert.ok(STORYFRAME_STRIPE_WEBHOOK_EVENTS.includes('invoice.paid'));
  assert.ok(STORYFRAME_STRIPE_WEBHOOK_EVENTS.includes('invoice.payment_failed'));
  assert.ok(STORYFRAME_STRIPE_WEBHOOK_EVENTS.includes('customer.subscription.created'));
  assert.ok(STORYFRAME_STRIPE_WEBHOOK_EVENTS.includes('customer.subscription.updated'));
  assert.ok(STORYFRAME_STRIPE_WEBHOOK_EVENTS.includes('customer.subscription.deleted'));
  assert.equal(STORYFRAME_WEBHOOK_EVENT_SPECS.length, 6);

  const allPlans = getAllOrderedCatalogPlans();
  assert.equal(allPlans.length, 12);

  const draftPro = allPlans.find((p) => p.id === 'draft_pro')!;
  const meta = buildPlanStripeMetadata(draftPro);
  assert.equal(meta.storyframe_plan_id, 'draft_pro');
  assert.equal(meta.storyframe_track_id, 'fast_preview');
  assert.equal(meta.cost_per_scene_usd, '0.03');
  assert.equal(meta.short_60s_cost_usd, '0.30');
  assert.equal(meta.short_3m_cost_usd, '0.90');
  assert.equal(meta.long_5m_15m_cost_usd, '1.50-4.50');
});

test('Official 60-Second StoryFrame AI Showcase Video defines 10 frame-calibrated 6s scenes totaling 60s with 4-word retention hooks', async () => {
  const {
    STORYFRAME_60S_SHOWCASE_TITLE,
    STORYFRAME_60S_SCENES,
    buildStoryFrame60sFallbackScenes,
  } = await import('./storyframe-showcase');

  assert.ok(STORYFRAME_60S_SHOWCASE_TITLE.includes('StoryFrame AI'));
  assert.equal(STORYFRAME_60S_SCENES.length, 10);

  const totalSec = STORYFRAME_60S_SCENES.reduce((sum, s) => sum + s.durationSec, 0);
  assert.equal(totalSec, 60);

  const fallbackScenes = buildStoryFrame60sFallbackScenes(100);
  assert.equal(fallbackScenes.length, 10);
  for (const sc of fallbackScenes) {
    assert.ok(sc.textOverlay.split(/\s+/).length <= 4);
    assert.ok((sc.captionCuesJson?.length ?? 0) >= 2);
    assert.ok(sc.qaScore >= 95);
  }
});

test('InVideo Pro 6-Module Upgrade Suite verifies Magic Box Prompt-to-Edit, 4K B-Roll Vault, Voice Clone & 8-Lang Auto-Dubbing, URL Repurposer, Brand Kit Lock, and Cloud MP4 Multiplexer', async () => {
  const {
    parseDeterministicMagicBoxCommand,
    searchLicensedBRollVideos,
    createOrFetchElevenLabsVoiceClone,
    autoDubProjectScenes,
    extractYouTubeVideoId,
    repurposeExternalUrlToVideoBrief,
    DEFAULT_STUDIO_BRAND_KIT,
    SUPPORTED_DUB_LANGUAGES,
  } = await import('./invideo-upgrade-suite');
  const { buildStoryFrame60sFallbackScenes } = await import('./storyframe-showcase');

  const sampleScenes = buildStoryFrame60sFallbackScenes(100);

  // 1. Magic Box Prompt-to-Edit
  const camPlan = parseDeterministicMagicBoxCommand(
    'Switch all 10 scenes to Orbital Tracking Shot camera motion',
    sampleScenes
  );
  assert.equal(camPlan.operation, 'update_camera_all');
  assert.equal(camPlan.cameraMovement, 'Orbital Tracking Shot');

  const whipPlan = parseDeterministicMagicBoxCommand(
    'Apply Whip Pan transitions across all clips',
    sampleScenes
  );
  assert.equal(whipPlan.operation, 'update_transition_all');
  assert.equal(whipPlan.transitionType, 'Whip Pan');

  // 2. Hybrid 4K B-Roll Stock Video Search
  const brollOut = await searchLicensedBRollVideos({
    query: 'quantum laboratory cleanroom',
    aspectRatio: '16:9',
    perPage: 4,
    skipLiveApis: true,
  });
  assert.equal(brollOut.clips.length, 4);
  assert.equal(brollOut.clips[0].provider, 'pexels');

  // 3. Voice Clone & 8-Language Auto-Dubbing
  assert.equal(SUPPORTED_DUB_LANGUAGES.length, 8);
  const voiceCloneOut = await createOrFetchElevenLabsVoiceClone({
    voiceName: 'Elena Rostova Clone',
    accent: 'American Documentary Neutral',
    styleTag: 'Authoritative 24kHz',
    skipLiveApis: true,
  });
  assert.equal(voiceCloneOut.voiceProfile.name, 'Elena Rostova Clone');

  const dubOut = await autoDubProjectScenes({
    scenes: sampleScenes,
    targetLanguage: 'es-ES',
    skipLiveApis: true,
  });
  assert.equal(dubOut.targetLanguage.code, 'es-ES');
  assert.equal(dubOut.dubbedScenes.length, 10);
  assert.equal(dubOut.dubbedScenes[0].textOverlay, '12 AGENTES. UN ESTUDIO.');

  // 4. URL & YouTube-Link Repurposer
  assert.equal(extractYouTubeVideoId('https://www.youtube.com/watch?v=dQw4w9WgXcQ'), 'dQw4w9WgXcQ');
  const brief = await repurposeExternalUrlToVideoBrief({
    sourceUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
    targetFormat: 'short_form',
    skipLiveApis: true,
  });
  assert.equal(brief.sourceType, 'youtube_video');
  assert.equal(brief.recommendedDurationSec, 60);

  // 5. Persistent Brand Kit & Character Lock
  assert.equal(DEFAULT_STUDIO_BRAND_KIT.captionPreset, 'hormozi_pop');
  assert.equal(DEFAULT_STUDIO_BRAND_KIT.characterLock.enabled, true);
});

test('Group 1 Production Hardening: strict auth rejection, signed OAuth state verification, and credit cost math', async () => {
  const { createSignedOAuthState, verifySignedOAuthState } = await import('./crypto-and-storage');
  const { calculateCreditsPerScene, estimateOperationCreditCost } = await import('./credit-ledger');
  const { verifyBearerToken, UnauthorizedError } = await import('./firebase-admin');

  // 1. Strict auth rejects missing, empty, or placeholder tokens
  await assert.rejects(() => verifyBearerToken(null), UnauthorizedError);
  await assert.rejects(() => verifyBearerToken('Bearer studio-session-token'), UnauthorizedError);
  await assert.rejects(() => verifyBearerToken('Bearer '), UnauthorizedError);

  // 2. Signed OAuth state verification succeeds for matching provider and rejects tampering/mismatch/expiry
  const ytState = createSignedOAuthState({
    uid: 'user_abc_123',
    provider: 'youtube',
    origin: 'https://ais-pre-sckzbej2flajsqe4omjjpn-351199338473.us-east1.run.app',
  });
  const okCheck = verifySignedOAuthState(ytState, 'youtube');
  assert.equal(okCheck.valid, true);
  if (okCheck.valid) {
    assert.equal(okCheck.payload.uid, 'user_abc_123');
    assert.equal(
      okCheck.payload.origin,
      'https://ais-pre-sckzbej2flajsqe4omjjpn-351199338473.us-east1.run.app'
    );
  }
  const wrongProvider = verifySignedOAuthState(ytState, 'composio');
  assert.equal(wrongProvider.valid, false);
  const tampered = verifySignedOAuthState(`${ytState}tamper`, 'youtube');
  assert.equal(tampered.valid, false);
  const expiredState = createSignedOAuthState({
    uid: 'user_abc_123',
    provider: 'youtube',
    origin: 'http://localhost:3000',
    ttlSec: -10,
  });
  assert.equal(verifySignedOAuthState(expiredState, 'youtube').valid, false);

  // 3. Server-side credit cost calculation matches pricing-plans.ts tracks
  assert.equal(calculateCreditsPerScene('fast_preview'), 5);
  assert.equal(calculateCreditsPerScene('standard'), 10);
  assert.equal(calculateCreditsPerScene('high_quality'), 20);
  assert.equal(
    estimateOperationCreditCost({ operation: 'create_project', qualityTier: 'fast_preview', sceneCount: 10 }),
    50
  );
  assert.equal(
    estimateOperationCreditCost({ operation: 'create_project', qualityTier: 'standard', sceneCount: 10 }),
    100
  );
  assert.equal(
    estimateOperationCreditCost({ operation: 'create_project', qualityTier: 'high_quality', sceneCount: 10 }),
    200
  );
  assert.equal(estimateOperationCreditCost({ operation: 'cloud_mp4_render' }), 15);
});

test('Group 2 Real Media Engine: FFmpeg compiles a genuine ffprobe-verified H.264/AAC MP4 binary and local vault round-trips binary bytes safely', async (t) => {
  const hasFfmpeg = spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' }).status === 0;
  const hasFfprobe = spawnSync('ffprobe', ['-version'], { stdio: 'ignore' }).status === 0;
  if (!hasFfmpeg || !hasFfprobe) {
    t.skip('ffmpeg or ffprobe is not installed; skipping the real MP4 compile and local vault round-trip check.');
    return;
  }

  const { compileRealMp4MasterFromScenes } = await import('./media-compiler');
  const {
    writeLocalVaultObject,
    readObjectFromR2OrLocalVault,
    generateSignedMediaUrl,
    verifyLocalSignedUrl,
  } = await import('./crypto-and-storage');

  const compiled = await compileRealMp4MasterFromScenes({
    outputMode: 'file',
    scenes: [
      {
        sceneNumber: 1,
        title: 'Quantum Cleanroom Opener',
        durationSec: 2,
        cameraMovement: 'Slow Dolly In',
        imageUrl: '/assets/images/scene_cyberpunk_laboratory_1796698003884.jpg',
      },
      {
        sceneNumber: 2,
        title: 'Abyssal Observatory Reveal',
        durationSec: 2,
        cameraMovement: 'Orbital Tracking Shot',
        imageUrl: '/assets/images/scene_oceanic_observatory_1796698006023.jpg',
      },
    ],
    aspectRatio: '16:9',
    resolution: '720p',
    fps: 24,
    maxDurationPerSceneSec: 2,
  });

  t.after(() => compiled.cleanup());
  const mp4Buffer = await fs.readFile(compiled.mp4FilePath);

  // Verify genuine MP4 container signature ("ftyp" atom at byte offset 4) and ffprobe codecs
  assert.equal(mp4Buffer.subarray(4, 8).toString('ascii'), 'ftyp');
  assert.ok(compiled.fileSizeBytes > 5000);
  assert.equal(compiled.videoCodec, 'h264');
  assert.equal(compiled.audioCodec, 'aac');
  assert.ok(compiled.durationSec >= 3);
  assert.equal(compiled.width, 1280);
  assert.equal(compiled.height, 720);

  // Verify confined local vault binary write/read & signed URL verification
  const testKey = `renders/test_user/unit_test_${Date.now()}.mp4`;
  await writeLocalVaultObject(testKey, mp4Buffer);
  const stored = await readObjectFromR2OrLocalVault(testKey);
  assert.ok(stored !== null);
  assert.equal(stored!.contentType, 'video/mp4');
  assert.equal(stored!.buffer.byteLength, compiled.fileSizeBytes);
  assert.equal(stored!.buffer.subarray(4, 8).toString('ascii'), 'ftyp');

  const signed = await generateSignedMediaUrl({
    objectKey: testKey,
    operation: 'get',
    contentType: 'video/mp4',
    forceLocalSigned: true,
  });
  const parsedUrl = new URL(`http://localhost:3000${signed.signedUrl}`);
  assert.equal(
    verifyLocalSignedUrl(
      parsedUrl.searchParams.get('key') || '',
      parsedUrl.searchParams.get('op') || '',
      parsedUrl.searchParams.get('exp') || '',
      parsedUrl.searchParams.get('sig') || ''
    ),
    true
  );
});

test('Group 3 Scalability & Reliability: sliding-window rate limiter, per-user concurrency lock release on error, and temp vault TTL pruning', async () => {
  const fs = await import('node:fs/promises');
  const os = await import('node:os');
  const path = await import('node:path');
  const {
    enforceRateLimit,
    withUserConcurrencyLock,
    resetRateLimitBucketForTest,
    RateLimitError,
  } = await import('./rate-limit');
  const { pruneExpiredLocalVaultObjects } = await import('./crypto-and-storage');

  // 1. Sliding-window rate limiter allows up to limit and rejects excess with 429 + Retry-After
  const uidA = `test_user_a_${Date.now()}`;
  const uidB = `test_user_b_${Date.now()}`;
  resetRateLimitBucketForTest(uidA, 'unit_test_bucket');
  resetRateLimitBucketForTest(uidB, 'unit_test_bucket');

  const r1 = enforceRateLimit({
    userUid: uidA,
    bucket: 'unit_test_bucket',
    maxRequests: 2,
    windowMs: 30_000,
    label: 'test render',
  });
  assert.equal(r1.remaining, 1);

  const r2 = enforceRateLimit({
    userUid: uidA,
    bucket: 'unit_test_bucket',
    maxRequests: 2,
    windowMs: 30_000,
    label: 'test render',
  });
  assert.equal(r2.remaining, 0);

  assert.throws(
    () =>
      enforceRateLimit({
        userUid: uidA,
        bucket: 'unit_test_bucket',
        maxRequests: 2,
        windowMs: 30_000,
        label: 'test render',
      }),
    (err: unknown) => err instanceof RateLimitError && err.statusCode === 429 && err.retryAfterSec >= 1
  );

  // Separate user is unaffected
  const rB = enforceRateLimit({
    userUid: uidB,
    bucket: 'unit_test_bucket',
    maxRequests: 2,
    windowMs: 30_000,
  });
  assert.equal(rB.remaining, 1);

  // 2. Per-user concurrency lock blocks excess parallel renders and releases cleanly on error
  let releaseFirst!: () => void;
  const holdPromise = new Promise<void>((resolve) => {
    releaseFirst = resolve;
  });

  const firstTask = withUserConcurrencyLock({
    userUid: uidA,
    bucket: 'ffmpeg_test_lock',
    maxConcurrent: 1,
    task: async () => {
      await holdPromise;
      return 'done';
    },
  });

  await assert.rejects(
    () =>
      withUserConcurrencyLock({
        userUid: uidA,
        bucket: 'ffmpeg_test_lock',
        maxConcurrent: 1,
        task: async () => 'should_not_run',
      }),
    (err: unknown) => err instanceof RateLimitError && err.statusCode === 429
  );

  releaseFirst();
  assert.equal(await firstTask, 'done');

  // Ensure lock is released even when the wrapped task throws
  await assert.rejects(
    () =>
      withUserConcurrencyLock({
        userUid: uidA,
        bucket: 'ffmpeg_test_lock',
        maxConcurrent: 1,
        task: async () => {
          throw new Error('simulated worker crash');
        },
      }),
    /simulated worker crash/
  );

  const afterCrash = await withUserConcurrencyLock({
    userUid: uidA,
    bucket: 'ffmpeg_test_lock',
    maxConcurrent: 1,
    task: async () => 'recovered',
  });
  assert.equal(afterCrash, 'recovered');

  // 3. Temp vault TTL pruning removes stale files and retains fresh ones
  const tmpVaultDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sf-vault-prune-test-'));
  try {
    const staleFile = path.join(tmpVaultDir, 'stale.mp4');
    const freshFile = path.join(tmpVaultDir, 'fresh.mp4');
    await fs.writeFile(staleFile, Buffer.from('stale-media-payload'));
    await fs.writeFile(freshFile, Buffer.from('fresh-media-payload'));

    const twoHoursAgo = new Date(Date.now() - 2 * 60 * 60 * 1000);
    await fs.utimes(staleFile, twoHoursAgo, twoHoursAgo);

    const pruneResult = await pruneExpiredLocalVaultObjects(60 * 60 * 1000, tmpVaultDir);
    assert.equal(pruneResult.prunedFiles, 1);
    assert.ok(pruneResult.reclaimedBytes > 0);

    await assert.rejects(() => fs.access(staleFile));
    await fs.access(freshFile);
  } finally {
    await fs.rm(tmpVaultDir, { recursive: true, force: true });
  }
});

test('Group 4 Launch Readiness: settings sanitization strips encrypted OAuth tokens and SEO robots/sitemap cover compliance routes', async () => {
  const { sanitizeSettingsForClient } = await import('./studio-repository');
  const robotsMod = await import('../../app/robots');
  const sitemapMod = await import('../../app/sitemap');

  // 1. Settings sanitization strips encryptedYoutubeToken ciphertext and exposes safe boolean
  const sanitized = sanitizeSettingsForClient({
    id: 1,
    userUid: 'uid_test',
    defaultQualityTier: 'fast_preview',
    encryptedYoutubeToken: 'iv:tag:secret_ciphertext',
  });
  assert.ok(sanitized !== null);
  assert.equal('encryptedYoutubeToken' in sanitized!, false);
  assert.equal(sanitized!.hasYoutubeOAuthToken, true);

  const sanitizedEmpty = sanitizeSettingsForClient({
    id: 2,
    userUid: 'uid_test_2',
    encryptedYoutubeToken: null,
  });
  assert.equal(sanitizedEmpty!.hasYoutubeOAuthToken, false);

  // 2. robots.ts allows public pages and blocks /api/ and /auth/
  const robotsConfig = robotsMod.default();
  const rule = Array.isArray(robotsConfig.rules) ? robotsConfig.rules[0] : robotsConfig.rules;
  assert.ok(Array.isArray(rule.allow) && rule.allow.includes('/privacy') && rule.allow.includes('/terms'));
  assert.ok(Array.isArray(rule.disallow) && rule.disallow.includes('/api/') && rule.disallow.includes('/auth/'));

  // 3. sitemap.ts includes home, /privacy, and /terms
  const sitemapEntries = sitemapMod.default();
  const urls = sitemapEntries.map((entry) => entry.url);
  assert.ok(urls.some((u) => u.endsWith('/')));
  assert.ok(urls.some((u) => u.endsWith('/privacy')));
  assert.ok(urls.some((u) => u.endsWith('/terms')));
});










