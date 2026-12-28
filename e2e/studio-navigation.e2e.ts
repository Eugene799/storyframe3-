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

test('all 16 Studio tabs deep-link and keep the active sidebar state in sync', async ({ page }) => {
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

test('invalid deep links normalize without swallowing the next navigation action', async ({ page }) => {
  await signIn(page);

  await page.goto('/?tab=not-a-studio-tab');
  await expect(page).toHaveURL(/[?&]tab=dashboard(?:&|$)/);

  await page.goBack();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.locator('aside button[aria-pressed="true"]')).toHaveCount(1);

  await page.getByRole('button', { name: 'Publish & Analytics', exact: true }).click();
  await expect(page).toHaveURL(/[?&]tab=publishing_studio(?:&|$)/);
});
