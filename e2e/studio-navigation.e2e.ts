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

test('all 17 Studio tabs deep-link and keep the active sidebar state in sync', async ({ page }) => {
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


test('video, image, narration, and caption QA are independent top-level tabs', async ({ page }) => {
  await signIn(page);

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
  await expect(page).toHaveURL(/\\/$/);
  await expect(page.locator('aside button[aria-pressed="true"]')).toHaveCount(1);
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
  await page.getByRole('button', { name: 'Video Generator', exact: true }).click();
  await expect(page).toHaveURL(/[?&]tab=create_video(?:&|$)/);
  await page.getByRole('button', { name: 'Narration Studio', exact: true }).click();
  await expect(page).toHaveURL(/[?&]tab=ai_voice_studio(?:&|$)/);
  await page.goBack();
  await expect(page).toHaveURL(/[?&]tab=create_video(?:&|$)/);
  await page.goForward();
  await expect(page).toHaveURL(/[?&]tab=ai_voice_studio(?:&|$)/);
});
