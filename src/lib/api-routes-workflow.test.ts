import test, { after, afterEach, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { eq } from 'drizzle-orm';
import { startPostgresTestHarness, type PostgresTestHarness } from './postgres-test-harness.ts';
import { apiRequest as request } from './api-routes-test-helpers.ts';

let harness: PostgresTestHarness;
let db: typeof import('../db/index.ts')['db'];
let createPool: typeof import('../db/index.ts')['createPool'];
let schema: typeof import('../db/schema.ts');
let adminAuthModule: typeof import('./firebase-admin.ts');
let versionsRoute: typeof import('../../app/api/projects/versions/route.ts');
let preflightRoute: typeof import('../../app/api/projects/preflight/route.ts');
let reviewsRoute: typeof import('../../app/api/reviews/route.ts');
let creativeRoute: typeof import('../../app/api/studio/creative-controls/route.ts');
let transparencyRoute: typeof import('../../app/api/projects/provider-transparency/route.ts');
let exportPresetsRoute: typeof import('../../app/api/studio/export-presets/route.ts');
let observabilityRoute: typeof import('../../app/api/observability/route.ts');
let pipelineRoute: typeof import('../../app/api/projects/pipeline/route.ts');
let scenesRoute: typeof import('../../app/api/scenes/route.ts');

type AuthStub = { verifyIdToken: (token: string) => Promise<unknown> };
let authStub: AuthStub;
let originalVerifyIdToken: AuthStub['verifyIdToken'];

let testCounter = 0;
let userUid = '';
let otherUid = '';
let token = '';
let otherToken = '';
let projectId = 0;
let otherProjectId = 0;

before(async () => {
  harness = await startPostgresTestHarness();
  process.env.SQL_POOL_ALLOW_EXIT_ON_IDLE = 'true';
  ({ db, createPool } = await import('../db/index.ts'));
  schema = await import('../db/schema.ts');
  adminAuthModule = await import('./firebase-admin.ts');
  versionsRoute = await import('../../app/api/projects/versions/route.ts');
  preflightRoute = await import('../../app/api/projects/preflight/route.ts');
  reviewsRoute = await import('../../app/api/reviews/route.ts');
  creativeRoute = await import('../../app/api/studio/creative-controls/route.ts');
  transparencyRoute = await import('../../app/api/projects/provider-transparency/route.ts');
  exportPresetsRoute = await import('../../app/api/studio/export-presets/route.ts');
  observabilityRoute = await import('../../app/api/observability/route.ts');
  pipelineRoute = await import('../../app/api/projects/pipeline/route.ts');
  scenesRoute = await import('../../app/api/scenes/route.ts');

  authStub = adminAuthModule.adminAuth as unknown as AuthStub;
  originalVerifyIdToken = authStub.verifyIdToken;
  authStub.verifyIdToken = async (rawToken: string) => {
    if (rawToken === token) {
      return { uid: userUid, email: `${userUid}@example.com`, name: 'API User' };
    }
    if (rawToken === otherToken) {
      return { uid: otherUid, email: `${otherUid}@example.com`, name: 'Other User' };
    }
    if (rawToken === 'admin-token') {
      return { uid: 'admin-uid', email: 'eugenemcmillian9@gmail.com', name: 'Studio Admin' };
    }
    throw new Error('Invalid test token');
  };
});

beforeEach(async () => {
  await harness.reset();
  testCounter += 1;
  userUid = `api-wf-user-${testCounter}`;
  otherUid = `api-wf-other-${testCounter}`;
  token = `token-user-${testCounter}`;
  otherToken = `token-other-${testCounter}`;

  await db.insert(schema.profiles).values([
    { uid: userUid, email: `${userUid}@example.com`, role: 'director' },
    { uid: otherUid, email: `${otherUid}@example.com`, role: 'director' },
  ]);
  await db
    .insert(schema.userSettings)
    .values([{ userUid }, { userUid: otherUid }]);

  const [owned] = await db
    .insert(schema.projects)
    .values({
      userUid,
      title: 'Owned API Project',
      description: 'Owned project for API tests.',
      formatType: 'short_form',
      targetDurationSec: 60,
      aspectRatio: '9:16',
      status: 'completed',
      progress: 100,
    })
    .returning();
  projectId = owned.id;

  const [other] = await db
    .insert(schema.projects)
    .values({
      userUid: otherUid,
      title: 'Other API Project',
      description: 'Project owned by another user.',
      formatType: 'short_form',
      targetDurationSec: 60,
      aspectRatio: '9:16',
      status: 'completed',
      progress: 100,
    })
    .returning();
  otherProjectId = other.id;
});

afterEach(() => {
  authStub.verifyIdToken = async (rawToken: string) => {
    if (rawToken === token) {
      return { uid: userUid, email: `${userUid}@example.com`, name: 'API User' };
    }
    if (rawToken === otherToken) {
      return { uid: otherUid, email: `${otherUid}@example.com`, name: 'Other User' };
    }
    if (rawToken === 'admin-token') {
      return { uid: 'admin-uid', email: 'eugenemcmillian9@gmail.com', name: 'Studio Admin' };
    }
    throw new Error('Invalid test token');
  };
});

after(async () => {
  authStub.verifyIdToken = originalVerifyIdToken;
  await createPool()
    .end()
    .catch(() => undefined);
  await harness.stop();
});

test('project versions API enforces auth, ownership, validation, and supports create/list/compare/restore', async () => {
  assert.equal((await versionsRoute.GET(request(`/api/projects/versions?projectId=${projectId}`))).status, 401);
  assert.equal(
    (await versionsRoute.GET(request('/api/projects/versions', { token }))).status,
    400
  );
  assert.equal(
    (await versionsRoute.GET(request(`/api/projects/versions?projectId=${otherProjectId}`, { token })))
      .status,
    403
  );

  const emptyList = await versionsRoute.GET(
    request(`/api/projects/versions?projectId=${projectId}`, { token })
  );
  assert.equal(emptyList.status, 200);
  assert.deepEqual((await emptyList.json()).versions, []);

  assert.equal(
    (await versionsRoute.POST(request('/api/projects/versions', { method: 'POST', body: { projectId } })))
      .status,
    401
  );
  assert.equal(
    (
      await versionsRoute.POST(
        request('/api/projects/versions', { method: 'POST', token, body: {} })
      )
    ).status,
    400
  );
  assert.equal(
    (
      await versionsRoute.POST(
        request('/api/projects/versions', {
          method: 'POST',
          token,
          body: { projectId: otherProjectId, action: 'create' },
        })
      )
    ).status,
    403
  );

  const firstSnapshot = await versionsRoute.POST(
    request('/api/projects/versions', {
      method: 'POST',
      token,
      body: { projectId, action: 'create', label: 'Baseline' },
    })
  );
  assert.equal(firstSnapshot.status, 200);
  const firstVersion = (await firstSnapshot.json()).version;
  assert.equal(firstVersion.versionNumber, 1);

  await db
    .update(schema.projects)
    .set({ title: 'Edited API Project' })
    .where(eq(schema.projects.id, projectId));
  const secondSnapshot = await versionsRoute.POST(
    request('/api/projects/versions', {
      method: 'POST',
      token,
      body: { projectId, action: 'create', label: 'Edited' },
    })
  );
  const secondVersion = (await secondSnapshot.json()).version;
  assert.equal(secondVersion.versionNumber, 2);

  const listed = await versionsRoute.POST(
    request('/api/projects/versions', {
      method: 'POST',
      token,
      body: { projectId, action: 'list' },
    })
  );
  assert.equal(listed.status, 200);
  assert.equal((await listed.json()).versions.length, 2);

  assert.equal(
    (
      await versionsRoute.POST(
        request('/api/projects/versions', {
          method: 'POST',
          token,
          body: { projectId, action: 'compare', baseVersionId: firstVersion.id },
        })
      )
    ).status,
    400
  );
  const compared = await versionsRoute.POST(
    request('/api/projects/versions', {
      method: 'POST',
      token,
      body: {
        projectId,
        action: 'compare',
        baseVersionId: firstVersion.id,
        targetVersionId: secondVersion.id,
      },
    })
  );
  assert.equal(compared.status, 200);
  const comparedBody = await compared.json();
  assert.ok(
    comparedBody.diff.projectChanges.some((change: { field: string }) => change.field === 'title')
  );

  assert.equal(
    (
      await versionsRoute.POST(
        request('/api/projects/versions', {
          method: 'POST',
          token,
          body: { projectId, action: 'restore' },
        })
      )
    ).status,
    400
  );
  assert.equal(
    (
      await versionsRoute.POST(
        request('/api/projects/versions', {
          method: 'POST',
          token,
          body: { projectId, action: 'restore', versionId: 999999 },
        })
      )
    ).status,
    404
  );
  const restored = await versionsRoute.POST(
    request('/api/projects/versions', {
      method: 'POST',
      token,
      body: { projectId, action: 'restore', versionId: firstVersion.id },
    })
  );
  assert.equal(restored.status, 200);
  const restoredBody = await restored.json();
  assert.equal(restoredBody.restored, true);
  assert.equal(restoredBody.versionNumber, 1);
  assert.ok(restoredBody.safetySnapshotId);
  assert.equal(
    (
      await versionsRoute.POST(
        request('/api/projects/versions', {
          method: 'POST',
          token,
          body: { projectId, action: 'explode' },
        })
      )
    ).status,
    400
  );
});

test('preflight API requires auth, validates projectId, and blocks other owners', async () => {
  assert.equal((await preflightRoute.GET(request('/api/projects/preflight?projectId=1'))).status, 401);
  assert.equal((await preflightRoute.GET(request('/api/projects/preflight', { token }))).status, 400);
  assert.equal(
    (
      await preflightRoute.GET(
        request(`/api/projects/preflight?projectId=${otherProjectId}`, { token })
      )
    ).status,
    403
  );
  const own = await preflightRoute.GET(
    request(`/api/projects/preflight?projectId=${projectId}`, { token })
  );
  assert.equal(own.status, 200);
  const ownBody = await own.json();
  assert.equal(ownBody.preflight.projectId, projectId);
  assert.ok(Array.isArray(ownBody.preflight.checks));

  assert.equal(
    (await preflightRoute.POST(request('/api/projects/preflight', { method: 'POST', body: {} })))
      .status,
    401
  );
  assert.equal(
    (
      await preflightRoute.POST(
        request('/api/projects/preflight', { method: 'POST', token, body: {} })
      )
    ).status,
    400
  );
  assert.equal(
    (
      await preflightRoute.POST(
        request('/api/projects/preflight', {
          method: 'POST',
          token,
          body: { projectId: otherProjectId },
        })
      )
    ).status,
    403
  );
  const posted = await preflightRoute.POST(
    request('/api/projects/preflight', { method: 'POST', token, body: { projectId } })
  );
  assert.equal(posted.status, 200);
  assert.equal((await posted.json()).preflight.projectId, projectId);
});

test('reviews API enforces auth, ownership, target validation, and workflow actions', async () => {
  assert.equal(
    (await reviewsRoute.GET(request(`/api/reviews?projectId=${projectId}`))).status,
    401
  );
  assert.equal((await reviewsRoute.GET(request('/api/reviews', { token }))).status, 400);
  assert.equal(
    (await reviewsRoute.GET(request(`/api/reviews?projectId=${otherProjectId}`, { token })))
      .status,
    403
  );

  const initial = await reviewsRoute.GET(
    request(`/api/reviews?projectId=${projectId}`, { token })
  );
  assert.equal(initial.status, 200);
  assert.deepEqual((await initial.json()).reviewItems, []);

  assert.equal(
    (await reviewsRoute.POST(request('/api/reviews', { method: 'POST', body: { projectId } })))
      .status,
    401
  );
  assert.equal(
    (await reviewsRoute.POST(request('/api/reviews', { method: 'POST', token, body: {} }))).status,
    400
  );
  assert.equal(
    (
      await reviewsRoute.POST(
        request('/api/reviews', {
          method: 'POST',
          token,
          body: { projectId: otherProjectId, action: 'submit', targetType: 'final_cut' },
        })
      )
    ).status,
    403
  );
  assert.equal(
    (
      await reviewsRoute.POST(
        request('/api/reviews', {
          method: 'POST',
          token,
          body: { projectId, action: 'submit', targetType: 'thumbnail' },
        })
      )
    ).status,
    400
  );
  assert.equal(
    (
      await reviewsRoute.POST(
        request('/api/reviews', {
          method: 'POST',
          token,
          body: { projectId, action: 'bogus' },
        })
      )
    ).status,
    400
  );

  const submitted = await reviewsRoute.POST(
    request('/api/reviews', {
      method: 'POST',
      token,
      body: { projectId, action: 'submit', targetType: 'final_cut', note: 'Ready for review' },
    })
  );
  assert.equal(submitted.status, 200);
  const reviewItem = (await submitted.json()).reviewItem;
  assert.equal(reviewItem.status, 'pending_review');

  assert.equal(
    (
      await reviewsRoute.POST(
        request('/api/reviews', {
          method: 'POST',
          token,
          body: { projectId, action: 'approve' },
        })
      )
    ).status,
    400
  );
  assert.equal(
    (
      await reviewsRoute.POST(
        request('/api/reviews', {
          method: 'POST',
          token,
          body: { projectId, action: 'request_changes', reviewItemId: reviewItem.id },
        })
      )
    ).status,
    400
  );
  const approved = await reviewsRoute.POST(
    request('/api/reviews', {
      method: 'POST',
      token,
      body: {
        projectId,
        action: 'approve',
        reviewItemId: reviewItem.id,
        note: 'Approved by API test',
      },
    })
  );
  assert.equal(approved.status, 200);
  assert.equal((await approved.json()).reviewItem.status, 'approved');

  assert.equal(
    (
      await reviewsRoute.POST(
        request('/api/reviews', {
          method: 'POST',
          token,
          body: { projectId, action: 'comment', reviewItemId: reviewItem.id, body: '   ' },
        })
      )
    ).status,
    400
  );
  const commented = await reviewsRoute.POST(
    request('/api/reviews', {
      method: 'POST',
      token,
      body: { projectId, action: 'comment', reviewItemId: reviewItem.id, body: 'Nice cut.' },
    })
  );
  assert.equal(commented.status, 200);
  assert.equal((await commented.json()).comment.body, 'Nice cut.');

  const finalList = await reviewsRoute.GET(
    request(`/api/reviews?projectId=${projectId}`, { token })
  );
  const finalBody = await finalList.json();
  assert.equal(finalBody.reviewItems.length, 1);
  assert.equal(finalBody.comments.length, 1);
  assert.ok(finalBody.auditTrail.length >= 3);
});

test('creative controls API enforces auth, validation, ownership, and CRUD actions', async () => {
  assert.equal((await creativeRoute.GET(request('/api/studio/creative-controls'))).status, 401);
  const listed = await creativeRoute.GET(request('/api/studio/creative-controls', { token }));
  assert.equal(listed.status, 200);
  const listedBody = await listed.json();
  assert.ok(Array.isArray(listedBody.brandKits));
  assert.ok(Array.isArray(listedBody.styleReferences));
  assert.ok(Array.isArray(listedBody.voicePresets));

  assert.equal(
    (
      await creativeRoute.POST(
        request('/api/studio/creative-controls', {
          method: 'POST',
          body: { action: 'save_brand_kit' },
        })
      )
    ).status,
    401
  );
  assert.equal(
    (
      await creativeRoute.POST(
        request('/api/studio/creative-controls', {
          method: 'POST',
          token,
          body: { action: 'unknown_action' },
        })
      )
    ).status,
    400
  );

  const brandKit = await creativeRoute.POST(
    request('/api/studio/creative-controls', {
      method: 'POST',
      token,
      body: { action: 'save_brand_kit', name: 'API Kit', brandKit: { brandName: 'API Brand' } },
    })
  );
  assert.equal(brandKit.status, 200);
  const brandKitBody = await brandKit.json();
  assert.equal(brandKitBody.brandKit.name, 'API Kit');

  const flatKit = await creativeRoute.POST(
    request('/api/studio/creative-controls', {
      method: 'POST',
      token,
      body: {
        action: 'save_brand_kit',
        name: 'Flat Kit',
        brandName: 'Flat Brand',
        watermarkText: 'Flat Mark',
        isDefault: false,
      },
    })
  );
  assert.equal(flatKit.status, 200);
  const flatKitBody = (await flatKit.json()).brandKit;
  assert.equal(flatKitBody.brandKitJson.brandName, 'Flat Brand');
  assert.equal('action' in flatKitBody.brandKitJson, false);
  assert.equal('id' in flatKitBody.brandKitJson, false);

  const otherKit = await (
    await creativeRoute.POST(
      request('/api/studio/creative-controls', {
        method: 'POST',
        token: otherToken,
        body: { action: 'save_brand_kit', name: 'Other Kit', brandKit: { brandName: 'Other' } },
      })
    )
  ).json();
  const otherStyle = await (
    await creativeRoute.POST(
      request('/api/studio/creative-controls', {
        method: 'POST',
        token: otherToken,
        body: { action: 'save_style_reference', name: 'Other Style' },
      })
    )
  ).json();
  const otherVoice = await (
    await creativeRoute.POST(
      request('/api/studio/creative-controls', {
        method: 'POST',
        token: otherToken,
        body: { action: 'save_voice_preset', name: 'Other Voice', voiceName: 'Kore' },
      })
    )
  ).json();

  assert.equal(
    (
      await creativeRoute.POST(
        request('/api/studio/creative-controls', {
          method: 'POST',
          token,
          body: { action: 'save_style_reference', name: '' },
        })
      )
    ).status,
    400
  );
  const style = await creativeRoute.POST(
    request('/api/studio/creative-controls', {
      method: 'POST',
      token,
      body: { action: 'save_style_reference', name: 'API Style', visualStylePrompt: 'Film look' },
    })
  );
  assert.equal(style.status, 200);
  const styleId = (await style.json()).styleReference.id;

  assert.equal(
    (
      await creativeRoute.POST(
        request('/api/studio/creative-controls', {
          method: 'POST',
          token,
          body: { action: 'save_voice_preset', name: 'Voice', voiceName: '' },
        })
      )
    ).status,
    400
  );
  const voice = await creativeRoute.POST(
    request('/api/studio/creative-controls', {
      method: 'POST',
      token,
      body: { action: 'save_voice_preset', name: 'API Voice', voiceName: 'Kore' },
    })
  );
  assert.equal(voice.status, 200);
  const voiceId = (await voice.json()).voicePreset.id;

  for (const [action, id] of [
    ['delete_brand_kit', otherKit.brandKit.id],
    ['delete_style_reference', otherStyle.styleReference.id],
    ['delete_voice_preset', otherVoice.voicePreset.id],
  ] as const) {
    assert.equal(
      (
        await creativeRoute.POST(
          request('/api/studio/creative-controls', {
            method: 'POST',
            token,
            body: { action, id },
          })
        )
      ).status,
      404
    );
  }
  assert.equal(
    (
      await creativeRoute.POST(
        request('/api/studio/creative-controls', {
          method: 'POST',
          token,
          body: { action: 'run_continuity' },
        })
      )
    ).status,
    400
  );
  assert.equal(
    (
      await creativeRoute.POST(
        request('/api/studio/creative-controls', {
          method: 'POST',
          token,
          body: { action: 'run_continuity', projectId: otherProjectId },
        })
      )
    ).status,
    403
  );
  const continuity = await creativeRoute.POST(
    request('/api/studio/creative-controls', {
      method: 'POST',
      token,
      body: { action: 'run_continuity', projectId },
    })
  );
  assert.equal(continuity.status, 200);
  assert.equal((await continuity.json()).continuity.projectId, projectId);

  for (const [action, id] of [
    ['delete_brand_kit', brandKitBody.brandKit.id],
    ['delete_style_reference', styleId],
    ['delete_voice_preset', voiceId],
  ] as const) {
    const deleted = await creativeRoute.POST(
      request('/api/studio/creative-controls', {
        method: 'POST',
        token,
        body: { action, id },
      })
    );
    assert.equal(deleted.status, 200);
    assert.equal((await deleted.json()).deleted, true);
  }
});

test('provider transparency API enforces auth, validation, and ownership', async () => {
  assert.equal(
    (await transparencyRoute.GET(request(`/api/projects/provider-transparency?projectId=${projectId}`)))
      .status,
    401
  );
  assert.equal(
    (await transparencyRoute.GET(request('/api/projects/provider-transparency', { token }))).status,
    400
  );
  assert.equal(
    (
      await transparencyRoute.GET(
        request(`/api/projects/provider-transparency?projectId=${otherProjectId}`, { token })
      )
    ).status,
    403
  );
  await db.insert(schema.generationJobs).values({
    userUid,
    projectId,
    stage: 'script',
    status: 'completed',
    providerName: 'gemini',
    modelName: 'gemini-4-hydrogen',
    estimatedCostUsd: 0.05,
    actualCostUsd: 0,
    durationMs: 900,
  });
  await db.insert(schema.providerUsage).values([
    {
      userUid,
      providerName: 'gemini',
      taskType: 'pipeline_script',
      modelName: 'gemini-4-hydrogen',
      costUsd: 0.12,
      latencyMs: 345,
      success: true,
    },
    {
      userUid,
      providerName: 'other',
      taskType: 'pipeline_other_stage',
      modelName: 'other-model',
      costUsd: 9,
      latencyMs: 999,
      success: true,
    },
  ]);
  const own = await transparencyRoute.GET(
    request(`/api/projects/provider-transparency?projectId=${projectId}`, { token })
  );
  assert.equal(own.status, 200);
  const ownBody = await own.json();
  assert.equal(ownBody.transparency.projectId, projectId);
  const scriptStage = ownBody.transparency.stages.find(
    (stage: { stage: string }) => stage.stage === 'script'
  );
  assert.equal(scriptStage.usageSampleCount, 1);
  assert.equal(scriptStage.actualCostUsd, 0.12);
  assert.equal(scriptStage.latencyMs, 345);

  assert.equal(
    (
      await transparencyRoute.POST(
        request('/api/projects/provider-transparency', { method: 'POST', body: { projectId } })
      )
    ).status,
    401
  );
  assert.equal(
    (
      await transparencyRoute.POST(
        request('/api/projects/provider-transparency', { method: 'POST', token, body: {} })
      )
    ).status,
    400
  );
  assert.equal(
    (
      await transparencyRoute.POST(
        request('/api/projects/provider-transparency', {
          method: 'POST',
          token,
          body: { projectId: otherProjectId },
        })
      )
    ).status,
    403
  );
  const posted = await transparencyRoute.POST(
    request('/api/projects/provider-transparency', {
      method: 'POST',
      token,
      body: { projectId },
    })
  );
  assert.equal(posted.status, 200);
  assert.equal((await posted.json()).transparency.projectId, projectId);
});

test('export presets API enforces auth, validation, ownership, and builds packages', async () => {
  assert.equal((await exportPresetsRoute.GET(request('/api/studio/export-presets'))).status, 401);
  const presetList = await exportPresetsRoute.GET(
    request('/api/studio/export-presets', { token })
  );
  assert.equal(presetList.status, 200);
  assert.ok((await presetList.json()).presets.some((p: { id: string }) => p.id === 'youtube_shorts'));

  assert.equal(
    (
      await exportPresetsRoute.POST(
        request('/api/studio/export-presets', {
          method: 'POST',
          body: { action: 'build_package', projectId },
        })
      )
    ).status,
    401
  );
  assert.equal(
    (
      await exportPresetsRoute.POST(
        request('/api/studio/export-presets', {
          method: 'POST',
          token,
          body: { action: 'unknown_action' },
        })
      )
    ).status,
    400
  );
  assert.equal(
    (
      await exportPresetsRoute.POST(
        request('/api/studio/export-presets', {
          method: 'POST',
          token,
          body: { action: 'build_package' },
        })
      )
    ).status,
    400
  );
  assert.equal(
    (
      await exportPresetsRoute.POST(
        request('/api/studio/export-presets', {
          method: 'POST',
          token,
          body: { action: 'build_package', projectId: otherProjectId },
        })
      )
    ).status,
    403
  );
  assert.equal(
    (
      await exportPresetsRoute.POST(
        request('/api/studio/export-presets', {
          method: 'POST',
          token,
          body: { action: 'build_package', projectId, presetId: 'missing_preset' },
        })
      )
    ).status,
    404
  );
  assert.equal(
    (
      await exportPresetsRoute.POST(
        request('/api/studio/export-presets', {
          method: 'POST',
          token,
          body: { action: 'save_custom_preset', platform: 'TikTok' },
        })
      )
    ).status,
    400
  );
  assert.equal(
    (
      await exportPresetsRoute.POST(
        request('/api/studio/export-presets', {
          method: 'POST',
          token,
          body: { action: 'save_custom_preset', name: 'Bad platform', platform: 'MySpace' },
        })
      )
    ).status,
    400
  );
  const custom = await exportPresetsRoute.POST(
    request('/api/studio/export-presets', {
      method: 'POST',
      token,
      body: { action: 'save_custom_preset', name: 'QA TikTok', platform: 'TikTok' },
    })
  );
  assert.equal(custom.status, 200);
  const customPreset = (await custom.json()).preset;
  assert.match(customPreset.id, /^custom_\d+$/);

  const otherCustom = await exportPresetsRoute.POST(
    request('/api/studio/export-presets', {
      method: 'POST',
      token: otherToken,
      body: { action: 'save_custom_preset', name: 'Other User Preset', platform: 'TikTok' },
    })
  );
  assert.equal(otherCustom.status, 200);
  const ownPresets = await (
    await exportPresetsRoute.GET(request('/api/studio/export-presets', { token }))
  ).json();
  assert.ok(ownPresets.presets.some((p: { name: string }) => p.name === 'QA TikTok'));
  assert.ok(!ownPresets.presets.some((p: { name: string }) => p.name === 'Other User Preset'));

  const built = await exportPresetsRoute.POST(
    request('/api/studio/export-presets', {
      method: 'POST',
      token,
      body: { action: 'build_package', projectId, presetId: 'youtube_shorts' },
    })
  );
  assert.equal(built.status, 200);
  const pkg = (await built.json()).exportPackage;
  assert.equal(pkg.preset.platform, 'YouTube Shorts');
  assert.ok(Array.isArray(pkg.compliance.checks));
});

test('observability API enforces auth, ownership, validation, and records logs', async () => {
  assert.equal((await observabilityRoute.GET(request('/api/observability'))).status, 401);
  assert.equal(
    (
      await observabilityRoute.GET(
        request(`/api/observability?projectId=${otherProjectId}`, { token })
      )
    ).status,
    403
  );
  const overview = await observabilityRoute.GET(
    request(`/api/observability?projectId=${projectId}`, { token })
  );
  assert.equal(overview.status, 200);
  assert.ok((await overview.json()).observability.metrics);

  assert.equal(
    (await observabilityRoute.POST(request('/api/observability', { method: 'POST', body: {} })))
      .status,
    401
  );
  assert.equal(
    (
      await observabilityRoute.POST(
        request('/api/observability', { method: 'POST', token, body: { message: '  ' } })
      )
    ).status,
    400
  );
  assert.equal(
    (
      await observabilityRoute.POST(
        request('/api/observability', {
          method: 'POST',
          token,
          body: { message: 'Other project event', projectId: otherProjectId },
        })
      )
    ).status,
    403
  );
  const logged = await observabilityRoute.POST(
    request('/api/observability', {
      method: 'POST',
      token,
      body: { message: 'QA API log event', projectId, level: 'warn', latencyMs: 120 },
      headers: { 'x-request-id': 'qa-request-id' },
    })
  );
  assert.equal(logged.status, 200);
  const loggedBody = await logged.json();
  assert.equal(loggedBody.logged, true);
  assert.ok(loggedBody.requestId);

  const refreshed = await observabilityRoute.GET(
    request(`/api/observability?projectId=${projectId}`, { token })
  );
  const refreshedBody = await refreshed.json();
  assert.ok(
    refreshedBody.observability.logs.some(
      (log: { message: string }) => log.message === 'QA API log event'
    )
  );
  assert.ok(
    refreshedBody.observability.logs.some(
      (log: { category: string; projectId: number | null; userUid: string | null }) =>
        log.category === 'api.observability.log' &&
        log.projectId === projectId &&
        log.userUid === userUid
    )
  );

  const adminGlobal = await observabilityRoute.GET(
    request('/api/observability?scope=global', { token: 'admin-token' })
  );
  assert.equal(adminGlobal.status, 200);
  const adminGlobalBody = await adminGlobal.json();
  assert.deepEqual(adminGlobalBody.observability.scope, { userUid: null, projectId: null });
  assert.ok(
    adminGlobalBody.observability.logs.some(
      (log: { message: string }) => log.message === 'QA API log event'
    )
  );

  const userGlobal = await observabilityRoute.GET(
    request('/api/observability?scope=global', { token })
  );
  assert.equal(userGlobal.status, 200);
  assert.equal((await userGlobal.json()).observability.scope.userUid, userUid);
});

test('pipeline API enforces auth, ownership, validation, and control actions', async () => {
  assert.equal(
    (await pipelineRoute.GET(request(`/api/projects/pipeline?projectId=${projectId}`))).status,
    401
  );
  assert.equal((await pipelineRoute.GET(request('/api/projects/pipeline', { token }))).status, 400);
  assert.equal(
    (
      await pipelineRoute.GET(
        request(`/api/projects/pipeline?projectId=${otherProjectId}`, { token })
      )
    ).status,
    403
  );
  const stateResponse = await pipelineRoute.GET(
    request(`/api/projects/pipeline?projectId=${projectId}`, { token })
  );
  assert.equal(stateResponse.status, 200);
  const stateBody = await stateResponse.json();
  assert.equal(stateBody.pipeline.project.id, projectId);
  assert.ok(Array.isArray(stateBody.pipeline.stages));

  assert.equal(
    (
      await pipelineRoute.POST(
        request('/api/projects/pipeline', { method: 'POST', body: { projectId } })
      )
    ).status,
    401
  );
  assert.equal(
    (
      await pipelineRoute.POST(
        request('/api/projects/pipeline', { method: 'POST', token, body: {} })
      )
    ).status,
    400
  );
  assert.equal(
    (
      await pipelineRoute.POST(
        request('/api/projects/pipeline', {
          method: 'POST',
          token,
          body: { projectId: otherProjectId, action: 'cancel' },
        })
      )
    ).status,
    403
  );
  assert.equal(
    (
      await pipelineRoute.POST(
        request('/api/projects/pipeline', {
          method: 'POST',
          token,
          body: { projectId, action: 'nope' },
        })
      )
    ).status,
    400
  );

  await db
    .update(schema.projects)
    .set({ status: 'failed', progress: 40 })
    .where(eq(schema.projects.id, projectId));
  await db.insert(schema.generationJobs).values([
    {
      userUid,
      projectId,
      stage: 'creative_brief',
      status: 'completed',
      progress: 100,
      providerName: 'storyframe_orchestrator',
      modelName: 'deterministic',
    },
    {
      userUid,
      projectId,
      stage: 'script',
      status: 'failed',
      progress: 30,
      providerName: 'ollama_cloud',
      modelName: 'gpt-oss',
      errorInfo: 'Provider timeout',
    },
  ]);
  assert.equal(
    (
      await pipelineRoute.POST(
        request('/api/projects/pipeline', {
          method: 'POST',
          token,
          body: { projectId, action: 'retry', stage: 'not_a_stage' },
        })
      )
    ).status,
    400
  );
  assert.equal(
    (
      await pipelineRoute.POST(
        request('/api/projects/pipeline', {
          method: 'POST',
          token,
          body: { projectId, action: 'retry', stage: 'creative_brief' },
        })
      )
    ).status,
    409
  );
  const retried = await pipelineRoute.POST(
    request('/api/projects/pipeline', {
      method: 'POST',
      token,
      body: { projectId, action: 'retry', stage: 'script' },
    })
  );
  assert.equal(retried.status, 200);
  const retriedBody = await retried.json();
  assert.equal(
    retriedBody.pipeline.stages.find((stage: { stage: string }) => stage.stage === 'script')
      .status,
    'queued'
  );

  const cancelled = await pipelineRoute.POST(
    request('/api/projects/pipeline', {
      method: 'POST',
      token,
      body: { projectId, action: 'cancel' },
    })
  );
  assert.equal(cancelled.status, 200);
  assert.equal((await cancelled.json()).pipeline.project.status, 'cancelled');

  const resumed = await pipelineRoute.POST(
    request('/api/projects/pipeline', {
      method: 'POST',
      token,
      body: { projectId, action: 'resume' },
    })
  );
  assert.equal(resumed.status, 200);
  const resumedBody = await resumed.json();
  assert.notEqual(resumedBody.pipeline.project.status, 'cancelled');
  const cancelledStage = resumedBody.pipeline.stages.find(
    (stage: { stage: string }) => stage.stage === 'creative_brief'
  );
  assert.ok(cancelledStage);
});

test('scenes API enforces auth, ownership, validation, and update/reorder/split actions', async () => {
  const [scene] = await db
    .insert(schema.scenes)
    .values({
      projectId,
      sceneNumber: 1,
      title: 'Scene One',
      narrationText: 'First scene narration.',
      visualDescription: 'Studio set.',
      imagePrompt: 'Studio set frame',
      videoPrompt: 'Slow dolly',
      durationSec: 10,
      status: 'completed',
    })
    .returning();
  const [otherScene] = await db
    .insert(schema.scenes)
    .values({
      projectId: otherProjectId,
      sceneNumber: 1,
      title: 'Other Scene',
      narrationText: 'Other scene narration.',
      visualDescription: 'Other set.',
      imagePrompt: 'Other frame',
      videoPrompt: 'Pan',
      durationSec: 10,
      status: 'completed',
    })
    .returning();

  assert.equal(
    (
      await scenesRoute.PATCH(
        request('/api/scenes', { method: 'PATCH', body: { sceneId: scene.id, title: 'x' } })
      )
    ).status,
    401
  );
  assert.equal(
    (await scenesRoute.PATCH(request('/api/scenes', { method: 'PATCH', token, body: {} }))).status,
    400
  );
  assert.equal(
    (
      await scenesRoute.PATCH(
        request('/api/scenes', {
          method: 'PATCH',
          token,
          body: { sceneId: 999999, title: 'Missing' },
        })
      )
    ).status,
    404
  );
  assert.equal(
    (
      await scenesRoute.PATCH(
        request('/api/scenes', {
          method: 'PATCH',
          token,
          body: { sceneId: otherScene.id, title: 'Hijack' },
        })
      )
    ).status,
    403
  );
  assert.equal(
    (
      await scenesRoute.PATCH(
        request('/api/scenes', {
          method: 'PATCH',
          token,
          body: { action: 'reorder_scenes', projectId: otherProjectId, orderedSceneIds: [otherScene.id] },
        })
      )
    ).status,
    403
  );

  const updated = await scenesRoute.PATCH(
    request('/api/scenes', {
      method: 'PATCH',
      token,
      body: { sceneId: scene.id, title: 'Updated Scene', saveVersionSnapshot: true },
    })
  );
  assert.equal(updated.status, 200);
  assert.equal((await updated.json()).scene.title, 'Updated Scene');
  const snapshots = await db
    .select()
    .from(schema.projectVersions)
    .where(eq(schema.projectVersions.projectId, projectId));
  assert.equal(snapshots.length, 1);

  const split = await scenesRoute.PATCH(
    request('/api/scenes', {
      method: 'PATCH',
      token,
      body: { action: 'split_scene', sceneId: scene.id },
    })
  );
  assert.equal(split.status, 200);
  const splitBody = await split.json();
  assert.ok(splitBody.createdSecond.id);

  const reordered = await scenesRoute.PATCH(
    request('/api/scenes', {
      method: 'PATCH',
      token,
      body: { action: 'reorder_scenes', projectId, orderedSceneIds: [splitBody.createdSecond.id, scene.id] },
    })
  );
  assert.equal(reordered.status, 200);
  assert.equal((await reordered.json()).reordered, true);
});
