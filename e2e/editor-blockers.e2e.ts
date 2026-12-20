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

const INITIAL_BLOCKERS = [
  'Scene 2 uses a bundled placeholder keyframe. Generate a scene image.',
  'Scene 3 uses the synthetic placeholder voice. Generate a real voiceover.',
  'Scene 4 has no keyframe. Generate a scene image.',
  'Scene 4 has no voiceover. Generate narration audio.',
];

const EDITED_BLOCKERS = [
  'Scene 1 has no voiceover. Generate narration audio.',
  ...INITIAL_BLOCKERS,
];

function readState(): E2EState {
  return JSON.parse(readFileSync(STATE_FILE, 'utf8')) as E2EState;
}

// Signs in through the Auth emulator REST API only to read the server
// readiness response. The browser test itself signs in through the UI.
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

async function fetchReadinessBlockers(
  request: APIRequestContext,
  token: string,
  projectId: number
): Promise<string[]> {
  const res = await request.get(`/api/render?projectId=${projectId}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  expect(res.status()).toBe(200);
  const data = (await res.json()) as { readiness?: { blockers?: string[] } };
  return data.readiness?.blockers ?? [];
}

async function expectBlockerPanelToShowEveryBlocker(
  page: Page,
  blockers: string[]
): Promise<void> {
  const panel = page
    .getByRole('alert')
    .filter({ hasText: 'Production render blocked' });
  await expect(panel).toBeVisible();
  await expect(panel).toContainText(
    `Production render blocked · ${blockers.length} issue${blockers.length === 1 ? '' : 's'}`
  );

  const rows = panel.locator('li');
  await expect(rows).toHaveCount(blockers.length);

  for (let index = 0; index < blockers.length; index += 1) {
    const blocker = blockers[index];
    const sceneMatch = blocker.match(/^Scene\s+(\d+)\b/);
    expect(sceneMatch, `Blocker must include a scene number: ${blocker}`).not.toBeNull();
    const row = rows.nth(index);
    const cells = row.locator('span');
    await expect(cells.nth(0)).toHaveText(`Scene ${sceneMatch?.[1]}`);
    await expect(cells.nth(1)).toHaveText(blocker.replace(/^Scene\s+\d+\s*/, ''));
  }
}

test('editor shows every production blocker with its scene number on first open and after a scene edit', async ({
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

  // Open the Video Editor for the seeded project.
  await page.getByRole('button', { name: 'Video Editor' }).first().click();
  await expect(
    page.getByRole('heading', { level: 2, name: state.projectTitle })
  ).toBeVisible();

  // First open: the panel shows every blocker from the readiness response.
  const initialBlockers = await fetchReadinessBlockers(request, token, state.projectId);
  expect(initialBlockers).toEqual(INITIAL_BLOCKERS);
  await expectBlockerPanelToShowEveryBlocker(page, initialBlockers);

  // Scene 1 starts ready. Editing its narration invalidates its old voiceover,
  // so a new Scene 1 blocker must appear after the edit.
  await expect(page.getByText(/Scene #1 ·/)).toBeVisible();
  const narration = page.getByRole('textbox', { name: /Narration & Subtitle Script/ });
  await expect(narration).toHaveValue(/Scene one has a real keyframe/);
  await narration.fill('Scene one narration was edited in the browser test.');

  const patchDone = page.waitForResponse((res) => {
    return new URL(res.url()).pathname === '/api/scenes' && res.request().method() === 'PATCH';
  });
  await page.getByRole('button', { name: 'Save Scene Changes & Update Captions' }).click();
  const patchRes = await patchDone;
  expect(patchRes.status()).toBe(200);
  const patchBody = (await patchRes.json()) as {
    readiness?: { blockers?: string[] };
  };
  await expect(page.getByText(/Saved Scene 1 updates/)).toBeVisible();

  // After the edit: the server readiness response and the editor panel both
  // show every blocker with its scene number, including the new Scene 1 one.
  const editedBlockers = await fetchReadinessBlockers(request, token, state.projectId);
  expect(editedBlockers).toEqual(EDITED_BLOCKERS);
  expect(patchBody.readiness?.blockers).toEqual(EDITED_BLOCKERS);
  await expectBlockerPanelToShowEveryBlocker(page, editedBlockers);
});
