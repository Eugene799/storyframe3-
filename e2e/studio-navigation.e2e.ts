import { test, expect, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const STATE_FILE = path.join(process.cwd(), 'test-results', 'e2e-state.json');

interface E2EState {
  email: string;
  password: string;
}

const TABS = [
  'dashboard',
  'production_ops',
  'guide',
  'discover_ideas',
  'create_video',
  'image_generator',
  'storyboard_studio',
  'video_projects',
  'video_editor',
  'asset_library',
  'ai_voice_studio',
  'caption_defects',
  'rendering_queue',
  'publishing_studio',
  'analytics',
  'settings_providers',
  'billing',
] as const;

async function signIn(page: Page): Promise<void> {
  const state = JSON.parse(readFileSync(STATE_FILE, 'utf8')) as E2EState;
  await page.goto('/');
  const authCard = page.locator('#studio-auth');
  await expect(authCard).toBeVisible();
  await authCard.getByRole('button', { name: 'Sign In', exact: true }).click();
  await authCard.locator('#auth-email').fill(state.email);
  await authCard.locator('#auth-password').fill(state.password);
  const studioLoaded = page.waitForResponse((res) =>
    new URL(res.url()).pathname === '/api/studio' &&
    res.request().method() === 'GET' &&
    res.ok()
  );
  await authCard.getByRole('button', { name: 'Sign In to Dashboard' }).click();
  await studioLoaded;
  await expect(page.locator('aside')).toBeVisible();
}

async function openAdvancedTools(page: Page): Promise<void> {
  const toggle = page.getByRole('button', { name: 'Advanced tools', exact: true });
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
}

test('all 17 Studio tabs deep-link and keep the active sidebar state in sync', async ({ page }) => {
  test.setTimeout(360_000);
  await signIn(page);

  for (const tab of TABS) {
    await page.goto(`/?tab=${tab}`);
    await expect(page).toHaveURL(new RegExp(`[?&]tab=${tab}(?:&|$)`));
    await expect(page.locator('aside button[aria-pressed="true"]')).toHaveCount(1);
    await expect(page.locator('main')).toBeVisible();
    await expect(page.locator('main').getByRole('heading').first()).toBeVisible();
  }
});

test('grouped sub-tabs update the URL and browser Back/Forward restores the selected tab', async ({ page }) => {
  await signIn(page);

  await openAdvancedTools(page);
  await page.getByRole('button', { name: 'Publish & Analytics', exact: true }).click();
  await expect(page).toHaveURL(/[?&]tab=publishing_studio(?:&|$)/);
  await expect(page.getByRole('button', { name: 'Multi-Platform Publisher', exact: true }))
    .toHaveAttribute('aria-pressed', 'true');

  await page.getByRole('button', { name: 'Usage & Cost Analytics', exact: true }).click();
  await expect(page).toHaveURL(/[?&]tab=analytics(?:&|$)/);
  await expect(page.getByRole('button', { name: 'Usage & Cost Analytics', exact: true }))
    .toHaveAttribute('aria-pressed', 'true');

  await page.goBack();
  await expect(page).toHaveURL(/[?&]tab=publishing_studio(?:&|$)/);
  await expect(page.getByRole('button', { name: 'Multi-Platform Publisher', exact: true }))
    .toHaveAttribute('aria-pressed', 'true');

  await page.goForward();
  await expect(page).toHaveURL(/[?&]tab=analytics(?:&|$)/);
  await expect(page.getByRole('button', { name: 'Usage & Cost Analytics', exact: true }))
    .toHaveAttribute('aria-pressed', 'true');
});


test('video, image, narration, and caption QA are independent top-level tabs', async ({ page }) => {
  await signIn(page);
  await openAdvancedTools(page);
  const destinations = [
    { label: 'Video Generator', tab: 'create_video', heading: 'Create Autonomous Video Production' },
    { label: 'Image Generator', tab: 'image_generator', heading: 'Studio Keyframe & Reference Image Generator' },
    { label: 'Narration Studio', tab: 'ai_voice_studio', heading: 'AI Voiceover & Narration Studio' },
    { label: 'Caption Defects', tab: 'caption_defects', heading: 'Caption Defects & Narration Sync' },
  ];

  for (const destination of destinations) {
    const navButton = page.locator('aside').getByRole('button', { name: destination.label, exact: true });
    await expect(navButton).toBeVisible();
    await navButton.click();
    await expect(page).toHaveURL(new RegExp(`[?&]tab=${destination.tab}(?:&|$)`));
    await expect(page.locator('main').getByRole('heading', { name: destination.heading, exact: true })).toBeVisible();
    await expect(navButton).toHaveAttribute('aria-pressed', 'true');
  }
});


test('invalid deep links normalize without swallowing the next navigation action', async ({ page }) => {
  await signIn(page);
  await page.goto('/?tab=not-a-studio-tab');
  await expect(page).toHaveURL(/[?&]tab=dashboard(?:&|$)/);
  await page.goBack();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.locator('aside button[aria-pressed="true"]')).toHaveCount(1);
  await openAdvancedTools(page);
  await page.getByRole('button', { name: 'Publish & Analytics', exact: true }).click();
  await expect(page).toHaveURL(/[?&]tab=publishing_studio(?:&|$)/);
});

test('every remaining grouped sub-navigation button opens its matching tab', async ({ page }) => {
  await signIn(page);
  const groups = [
    { sidebar: 'Scenes & Timeline', tabs: [['Storyboard & Brief', 'storyboard_studio'], ['Timeline Editor', 'video_editor'], ['R2 Asset Vault', 'asset_library']] },
    { sidebar: 'Projects & Renders', tabs: [['Saved Projects', 'video_projects'], ['Rendering Queue & Checkpoints', 'rendering_queue']] },
    { sidebar: 'Publish & Analytics', tabs: [['Multi-Platform Publisher', 'publishing_studio'], ['Usage & Cost Analytics', 'analytics']] },
    { sidebar: 'Providers & Billing', tabs: [['AI Providers & Limits', 'settings_providers'], ['Plans & Studio Credits', 'billing']] },
  ] as const;
  for (const group of groups) {
    if (group.sidebar !== 'Projects & Renders') await openAdvancedTools(page);
    await page.getByRole('button', { name: group.sidebar, exact: true }).click();
    for (const [label, tab] of group.tabs) {
      const subTab = page.getByRole('button', { name: label, exact: true });
      await subTab.click();
      await expect(page).toHaveURL(new RegExp(`[?&]tab=${tab}(?:&|$)`));
      await expect(subTab).toHaveAttribute('aria-pressed', 'true');
      await expect(page.locator('main').getByRole('heading').first()).toBeVisible();
    }
  }
});

test('browser Back and Forward restore the selected top-level destination', async ({ page }) => {
  await signIn(page);
  await openAdvancedTools(page);
  await page.getByRole('button', { name: 'Video Generator', exact: true }).click();
  await expect(page).toHaveURL(/[?&]tab=create_video(?:&|$)/);
  await page.getByRole('button', { name: 'Narration Studio', exact: true }).click();
  await expect(page).toHaveURL(/[?&]tab=ai_voice_studio(?:&|$)/);
  await page.goBack();
  await expect(page).toHaveURL(/[?&]tab=create_video(?:&|$)/);
  await page.goForward();
  await expect(page).toHaveURL(/[?&]tab=ai_voice_studio(?:&|$)/);
});

test('the production guide is the default workspace and tracks the six production milestones', async ({ page }) => {
  await signIn(page);

  await expect(page).toHaveURL('/');
  await expect(page.getByRole('heading', { name: 'From idea to published video' })).toBeVisible();
  await expect(page.getByRole('progressbar', { name: 'Production milestones complete' }))
    .toHaveAttribute('aria-valuemax', '6');
  await expect(page.getByRole('button', { name: 'Idea & brief: Complete' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Script & storyboard: In progress' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Visuals & voice: In progress' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Render: Not started' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Publish: Not started' })).toBeVisible();

  const milestoneNames = [
    'Idea & brief',
    'Script & storyboard',
    'Visuals & voice',
    'Timeline & quality check',
    'Render',
    'Publish',
  ];
  for (const milestone of milestoneNames) {
    await expect(page.getByRole('button', { name: new RegExp(`^${milestone}:`) })).toBeVisible();
  }

  await page.getByRole('button', { name: /^Visuals & voice:/ }).click();
  await expect(page.getByText('2 of 4 scenes have an image or video visual.')).toBeVisible();
  await expect(page.getByText('2 of 4 scenes have saved narration audio.')).toBeVisible();
  await page.getByRole('button', { name: 'Open voice tools', exact: true }).click();
  await expect(page).toHaveURL(/[?&]tab=ai_voice_studio(?:&|$)/);

  await page.getByRole('button', { name: 'Production Guide', exact: true }).click();
  await page.getByRole('button', { name: /^Render:/ }).click();
  await page.getByRole('button', { name: 'Open render queue', exact: true }).click();
  await expect(page).toHaveURL(/[?&]tab=rendering_queue(?:&|$)/);
});

test('mobile navigation keeps project selection and specialist tools keyboard accessible', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page);
  await expect(page.getByRole('combobox', { name: 'Select Active Production Project' })).toBeVisible();
  const toggle = page.getByRole('button', { name: 'Advanced tools', exact: true });
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await toggle.focus();
  await page.keyboard.press('Enter');
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  const narration = page.getByRole('navigation', { name: 'Advanced tools' })
    .getByRole('button', { name: 'Narration Studio' });
  await narration.focus();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/[?&]tab=ai_voice_studio(?:&|$)/);
  await expect(narration).toHaveAttribute('aria-pressed', 'true');
});

test('quality blockers remain visible while incomplete prerequisites guide the next action', async ({ page }) => {
  await signIn(page);
  await page.getByRole('button', { name: /^Timeline & quality check:/ }).click();
  await expect(page.getByText(/^Quality blockers \(\d+\)$/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Refresh quality check' })).toBeVisible();
  const next = page.getByRole('button', { name: 'Review script and storyboard' });
  await expect(next).toBeVisible();
  await expect(page.getByRole('button', { name: 'Review quality blockers' })).toHaveCount(0);
  const activeProject = await page.getByRole('combobox', { name: 'Select Active Production Project' }).inputValue();
  await next.click();
  await expect(page).toHaveURL(/[?&]tab=storyboard_studio(?:&|$)/);
  await expect(page.getByRole('combobox', { name: 'Select Active Production Project' })).toHaveValue(activeProject);
  await page.getByRole('button', { name: 'Open Project in Timeline Editor' }).click();
  await expect(page).toHaveURL(/[?&]tab=video_editor(?:&|$)/);
  await expect(page.getByRole('combobox', { name: 'Select Active Production Project' })).toHaveValue(activeProject);
  await expect(page.getByRole('button', { name: 'Advanced tools', exact: true })).toHaveAttribute('aria-expanded', 'true');
});

test('a project without scenes leads to its pipeline recovery controls', async ({ page }) => {
  await signIn(page);
  const selector = page.getByRole('combobox', { name: 'Select Active Production Project' });
  await selector.selectOption({ label: 'Browser Test: No Scenes (16:9 · 24s)' });
  const projectId = await selector.inputValue();
  await page.getByRole('button', { name: 'Check production pipeline' }).click();
  await expect(page).toHaveURL(/[?&]tab=production_ops(?:&|$)/);
  await expect(selector).toHaveValue(projectId);
  await expect(page.getByRole('heading', { name: 'Pipeline Job Dashboard' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Retry failed stage' })).toBeVisible();
});

test('large projects load all scenes into the storyboard and timeline', async ({ page }) => {
  await signIn(page);
  const selector = page.getByRole('combobox', { name: 'Select Active Production Project' });
  await selector.selectOption({ label: 'Browser Test: Large Production (16:9 · 900s)' });
  await expect(page.getByRole('button', { name: 'Script & storyboard: Complete' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Visuals & voice: Complete' })).toBeVisible();
  await page.getByRole('button', { name: /^Visuals & voice:/ }).click();
  await expect(page.getByText('401 of 401 scenes have an image or video visual.')).toBeVisible();
  await expect(page.getByText('401 of 401 scenes have saved narration audio.')).toBeVisible();
  await expect(page.getByText(/The workspace loaded \d+ of 401 scenes/)).toHaveCount(0);
  await openAdvancedTools(page);
  await page.getByRole('button', { name: 'Scenes & Timeline', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Scene 401', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Timeline Editor', exact: true }).click();
  await expect(page.getByRole('heading', { name: /Multi-Track Scene Sequence \(401 Clips/ })).toBeVisible();
  const lastScene = page.getByRole('button', { name: 'Inspect Scene 401', exact: true });
  await lastScene.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByText(/Scene #401 ·/)).toBeVisible();
  await page.getByRole('button', { name: 'Move Scene 401 Earlier' }).click();
  await expect(page.getByRole('button', { name: 'Inspect Scene 400', exact: true })).toContainText('Scene 401');
});

test('project cards show authoritative scene counts for inactive projects', async ({ page }) => {
  await signIn(page);
  await page.goto('/?tab=video_projects');
  await expect(page.getByRole('heading', { name: 'Video Projects & Versions' })).toBeVisible();
  await expect(page.getByText(/^401 Scenes · Cost:/)).toBeVisible();
  await expect(page.getByText(/^0 Scenes · Cost:/)).toBeVisible();
  await expect(page.getByText(/loaded scenes/)).toHaveCount(0);
});

test('scene pages enforce ownership, preserve inline media and reject incomplete reorders', async ({ request }) => {
  const state = JSON.parse(readFileSync(STATE_FILE, 'utf8')) as E2EState;
  const signInResponse = await request.post('http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=storyframe-e2e', {
    data: { email: state.email, password: state.password, returnSecureToken: true },
  });
  const { idToken } = await signInResponse.json() as { idToken: string };
  const headers = { Authorization: `Bearer ${idToken}` };
  const workspaceResponse = await request.get('/api/studio', { headers });
  const workspace = await workspaceResponse.json() as {
    projects: Array<{ id: number; title: string; sceneCount: number }>;
  };
  const largeProject = workspace.projects.find((project) => project.title === 'Browser Test: Large Production')!;
  const noScenesProject = workspace.projects.find((project) => project.title === 'Browser Test: No Scenes')!;
  expect(largeProject.sceneCount).toBe(401);
  expect(noScenesProject.sceneCount).toBe(0);
  const projectId = largeProject.id;

  expect((await request.get(`/api/scenes?projectId=${projectId}`)).status()).toBe(401);
  expect((await request.get(`/api/scenes?projectId=${projectId}&afterId=-1`, { headers })).status()).toBe(400);
  const otherUser = await request.post('http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signUp?key=storyframe-e2e', {
    data: { email: `other-${Date.now()}@storyframe.test`, password: state.password, returnSecureToken: true },
  });
  const otherToken = (await otherUser.json() as { idToken: string }).idToken;
  expect((await request.get(`/api/scenes?projectId=${projectId}`, {
    headers: { Authorization: `Bearer ${otherToken}` },
  })).status()).toBe(403);

  const allScenes: Array<{ id: number; sceneNumber: number; imageUrl: string }> = [];
  let afterId: number | null = 0;
  do {
    const response = await request.get(`/api/scenes?projectId=${projectId}&afterId=${afterId}`, { headers });
    expect(response.status()).toBe(200);
    const result = await response.json() as { scenes: typeof allScenes; nextAfterId: number | null };
    expect(result.scenes.length).toBeLessThanOrEqual(100);
    allScenes.push(...result.scenes);
    afterId = result.nextAfterId;
  } while (afterId !== null);
  expect(allScenes).toHaveLength(401);
  expect(new Set(allScenes.map((scene) => scene.id)).size).toBe(401);
  expect(allScenes[400].imageUrl).toContain('/api/studio/media?');
  const incomplete = await request.patch('/api/scenes', {
    headers, data: { action: 'reorder_scenes', projectId, orderedSceneIds: allScenes.slice(0, 10).map((scene) => scene.id) },
  });
  expect(incomplete.status()).toBe(409);
  const duplicates = await request.patch('/api/scenes', {
    headers, data: { action: 'reorder_scenes', projectId, orderedSceneIds: [allScenes[0].id, allScenes[0].id] },
  });
  expect(duplicates.status()).toBe(400);
});

test('scene loading failure is visible and retry restores the editor', async ({ page }) => {
  await page.route('**/api/scenes?*', async (route) => {
    if (route.request().method() === 'GET') {
      await route.fulfill({ status: 503, json: { error: 'Test scene service unavailable' } });
    } else {
      await route.continue();
    }
  });
  await signIn(page);
  await expect(page.getByRole('alert').filter({ hasText: 'Test scene service unavailable' })).toBeVisible();
  await page.unroute('**/api/scenes?*');
  await page.getByRole('button', { name: 'Retry scene loading' }).click();
  await openAdvancedTools(page);
  await page.getByRole('button', { name: 'Scenes & Timeline', exact: true }).click();
  await page.getByRole('button', { name: 'Timeline Editor', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Inspect Scene 1', exact: true })).toBeVisible();
});

test('switching projects discards an unfinished scene load', async ({ page }) => {
  await signIn(page);
  const selector = page.getByRole('combobox', { name: 'Select Active Production Project' });
  const initialId = await selector.inputValue();
  const largeId = await selector.locator('option', { hasText: 'Browser Test: Large Production' }).getAttribute('value');
  if (!largeId) throw new Error('Large production fixture is missing.');
  let releaseLoad: () => void = () => {};
  let signalStarted: () => void = () => {};
  let signalFinished: () => void = () => {};
  const started = new Promise<void>((resolve) => { signalStarted = resolve; });
  const paused = new Promise<void>((resolve) => { releaseLoad = resolve; });
  const finished = new Promise<void>((resolve) => { signalFinished = resolve; });
  await page.route('**/api/scenes?*', async (route) => {
    const url = new URL(route.request().url());
    if (url.searchParams.get('projectId') === largeId) {
      signalStarted();
      await paused;
    }
    await route.continue().catch(() => undefined);
    if (url.searchParams.get('projectId') === largeId) signalFinished();
  });
  await selector.selectOption(largeId);
  await started;
  await selector.selectOption(initialId);
  releaseLoad();
  await finished;
  await openAdvancedTools(page);
  await page.getByRole('button', { name: 'Scenes & Timeline', exact: true }).click();
  await expect(page.getByText('Project:')).toContainText('StoryFrame AI Browser Test: Production Blockers');
  await expect(page.getByRole('heading', { name: 'Missing visual scene' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Scene 401', exact: true })).toHaveCount(0);
});

test('specialist deep links open Advanced and browser history restores it', async ({ page }) => {
  await signIn(page);
  const toggle = page.getByRole('button', { name: 'Advanced tools', exact: true });
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await page.goto('/?tab=production_ops');
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await expect(page.getByRole('navigation', { name: 'Advanced tools' })
    .getByRole('button', { name: 'Production Ops' })).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: 'Production Guide', exact: true }).click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await page.goBack();
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await expect(page).toHaveURL(/[?&]tab=production_ops(?:&|$)/);
});
