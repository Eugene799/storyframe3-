import { test, expect, type APIRequestContext, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const AUTH_PORT = 9099;
const STATE_FILE = path.join(process.cwd(), 'test-results', 'e2e-state.json');

interface E2EState {
  email: string;
  password: string;
  projectId: number;
  projectTitle: string;
}

interface ExpectedBlocker {
  sceneNumber: number;
  message: string;
}

// Messages use the quality gate text without the "Scene #N: " prefix.
const INITIAL_BLOCKERS: ExpectedBlocker[] = [
  { sceneNumber: 2, message: 'visual is missing or invalid.' },
  { sceneNumber: 3, message: 'audio is missing or invalid.' },
  { sceneNumber: 4, message: 'visual is missing or invalid.' },
  { sceneNumber: 4, message: 'audio is missing or invalid.' },
];

const TITLE_EDITED_BLOCKERS: ExpectedBlocker[] = [
  { sceneNumber: 1, message: 'scene title is missing.' },
  ...INITIAL_BLOCKERS,
];

const VISUAL_EDITED_BLOCKERS: ExpectedBlocker[] = [
  { sceneNumber: 1, message: 'scene title is missing.' },
  { sceneNumber: 1, message: 'visual description is missing.' },
  ...INITIAL_BLOCKERS,
];

function readState(): E2EState {
  return JSON.parse(readFileSync(STATE_FILE, 'utf8')) as E2EState;
}

// Signs in through the Auth emulator REST API only to read the quality gate
// response. The browser test itself signs in through the UI.
async function emulatorIdToken(email: string, password: string): Promise<string> {
  const res = await fetch(
    `http://127.0.0.1:${AUTH_PORT}/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=storyframe-e2e`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password, returnSecureToken: true }),
    }
  );
  if (!res.ok) {
    throw new Error(`Auth emulator sign-in failed with HTTP ${res.status}.`);
  }
  const data = (await res.json()) as { idToken?: string };
  if (!data.idToken) {
    throw new Error('Auth emulator did not return an ID token.');
  }
  return data.idToken;
}

async function fetchQualityGateBlockers(
  request: APIRequestContext,
  token: string,
  projectId: number
): Promise<ExpectedBlocker[]> {
  const res = await request.get(`/api/projects/pipeline?projectId=${projectId}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  expect(res.status()).toBe(200);
  const data = (await res.json()) as {
    qualityGate?: {
      issues?: Array<{ sceneNumber: number | null; message: string }>;
    };
  };
  return (data.qualityGate?.issues ?? []).map((issue) => {
    expect(issue.sceneNumber, `Blocker must have a scene number: ${issue.message}`).not.toBeNull();
    const prefix = `Scene #${issue.sceneNumber}: `;
    expect(
      issue.message.startsWith(prefix),
      `Blocker message must start with "${prefix}": ${issue.message}`
    ).toBe(true);
    return {
      sceneNumber: issue.sceneNumber as number,
      message: issue.message.slice(prefix.length),
    };
  });
}

async function expectBlockerPanelToShowEveryBlocker(
  page: Page,
  blockers: ExpectedBlocker[]
): Promise<void> {
  const panel = page.getByRole('alert').filter({
    has: page.getByRole('heading', {
      name: new RegExp(`^Quality gate blockers \\(${blockers.length}\\)$`),
    }),
  });
  await expect(panel).toBeVisible();

  const rows = panel.locator('li');
  await expect(rows).toHaveCount(blockers.length);

  for (let index = 0; index < blockers.length; index += 1) {
    const blocker = blockers[index];
    const row = rows.nth(index);
    const cells = row.locator('span');
    await expect(cells.nth(0)).toHaveText(`Scene #${blocker.sceneNumber}`);
    await expect(cells.nth(1)).toHaveText(blocker.message);
  }
}

async function saveSceneAndWaitForGateRefresh(page: Page): Promise<Record<string, unknown>> {
  const patchDone = page.waitForResponse((res) => {
    return new URL(res.url()).pathname === '/api/scenes' && res.request().method() === 'PATCH';
  });
  const gateRefreshed = page.waitForResponse((res) => {
    return new URL(res.url()).pathname === '/api/projects/pipeline' && res.request().method() === 'GET' && res.ok();
  });
  await page.getByRole('button', { name: 'Save Scene Changes & Update Captions' }).click();
  const patchResponse = await patchDone;
  expect(patchResponse.status()).toBe(200);
  const patchPayload = (await patchResponse.json()) as { scene?: Record<string, unknown> };
  expect(patchPayload.scene, 'Scene PATCH must return the persisted scene row').toBeTruthy();
  await gateRefreshed;
  return patchPayload.scene!;
}

test('editor shows every quality gate blocker with its scene number on first open and after title-only and visual-only scene edits', async ({
  page,
  request,
}) => {
  const state = readState();
  const token = await emulatorIdToken(state.email, state.password);

  // Sign in with email and password. No Google account or popup is used.
  await page.goto('/');
  const authCard = page.locator('#studio-auth');
  await expect(authCard).toBeVisible();
  await authCard.getByRole('button', { name: 'Sign In', exact: true }).click();
  await authCard.locator('#auth-email').fill(state.email);
  await authCard.locator('#auth-password').fill(state.password);

  const studioLoaded = page.waitForResponse((res) => {
    return new URL(res.url()).pathname === '/api/studio' && res.request().method() === 'GET' && res.ok();
  });
  await authCard.getByRole('button', { name: 'Sign In to Dashboard' }).click();
  await studioLoaded;

  // Open the seeded project in the Timeline Editor.
  await page.getByRole('button', { name: 'Advanced tools', exact: true }).click();
  await page.getByRole('button', { name: 'Scenes & Timeline', exact: true }).click();
  await page.getByRole('button', { name: 'Timeline Editor', exact: true }).click();
  await expect(
    page.getByRole('button', { name: 'Save Scene Changes & Update Captions' })
  ).toBeVisible();

  // First open: the panel shows every quality gate blocker.
  const initialBlockers = await fetchQualityGateBlockers(request, token, state.projectId);
  expect(initialBlockers).toEqual(INITIAL_BLOCKERS);
  await expectBlockerPanelToShowEveryBlocker(page, initialBlockers);

  // Scene 1 starts clean. Clear only its label, so the title is the only
  // scene field that changes. The gate must still refresh.
  await expect(page.getByText(/Scene #1 ·/)).toBeVisible();
  const sceneLabel = page.getByRole('textbox', { name: 'Scene Label' });
  await expect(sceneLabel).toHaveValue('Ready scene');
  await sceneLabel.fill('');
  const titleEditScene = await saveSceneAndWaitForGateRefresh(page);
  expect(titleEditScene.sceneNumber).toBe(1);
  expect(titleEditScene.title).toBe('');
  expect(titleEditScene.visualDescription).toBe('Browser test scene visual');
  expect(titleEditScene.imageUrl).toBe('/assets/images/scene_alpine_expedition_1796698005532.jpg');
  await expect(page.getByText(/Saved Scene 1 updates/)).toBeVisible();

  // After the title-only edit: the quality gate response and the panel both
  // show every blocker with its scene number, including the new Scene 1 blocker.
  const titleEditedBlockers = await fetchQualityGateBlockers(request, token, state.projectId);
  expect(titleEditedBlockers).toEqual(TITLE_EDITED_BLOCKERS);
  await expectBlockerPanelToShowEveryBlocker(page, titleEditedBlockers);

  // Next, clear only the visual description, so the visual description is the
  // only scene field that changes. The gate must refresh again.
  const visualDescription = page.getByRole('textbox', { name: 'Visual Description' });
  await expect(visualDescription).toHaveValue('Browser test scene visual');
  await visualDescription.fill('');
  const visualEditScene = await saveSceneAndWaitForGateRefresh(page);
  expect(visualEditScene.sceneNumber).toBe(1);
  expect(visualEditScene.title).toBe('');
  expect(visualEditScene.visualDescription).toBe('');
  expect(visualEditScene.imageUrl).toBe('/assets/images/scene_alpine_expedition_1796698005532.jpg');

  // After the visual-only edit: the panel adds the missing visual description
  // blocker for Scene 1.
  const visualEditedBlockers = await fetchQualityGateBlockers(request, token, state.projectId);
  expect(visualEditedBlockers).toEqual(VISUAL_EDITED_BLOCKERS);
  await expectBlockerPanelToShowEveryBlocker(page, visualEditedBlockers);
});
