import { test, expect } from '@playwright/test';
import { SAMPLE_PRODUCTS, setupIsolatedMockApi } from './helpers/mockApi';

test.describe('Startup Sync & Backup Modal E2E', () => {
  test('never boots stuck in "Starting price check..." when server is idle', async ({ page }) => {
    await setupIsolatedMockApi(page, {
      initialProducts: SAMPLE_PRODUCTS,
      serverIsRunning: false,
    });

    await page.goto('/');
    await expect(page.getByRole('button', { name: 'Run Price Check' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Run Price Check' })).toBeEnabled();
    await expect(page.getByText('Starting price check...')).toBeHidden();
  });

  test('opens Backup & Restore modal, restores from browser auto-backup, and closes on Escape', async ({ page }) => {
    await setupIsolatedMockApi(page, {
      initialProducts: [SAMPLE_PRODUCTS[0]],
    });

    const stateSynced = page.waitForResponse((res) => res.url().includes('/api/agent/state'));
    await page.goto('/');
    await stateSynced;
    await expect(page.getByText('Showing 1 of 1 items')).toBeVisible();

    await page.getByRole('button', { name: 'Backup & Restore' }).click();
    await expect(page.getByRole('heading', { name: 'Backup & Restore' })).toBeVisible();

    await page.evaluate((backup) => {
      window.localStorage.setItem('price_tracker_products_backup', JSON.stringify(backup));
    }, SAMPLE_PRODUCTS);

    await page.getByRole('button', { name: 'Restore', exact: true }).click();
    await expect(page.getByText('Restored 2 products from browser auto-backup!')).toBeVisible();

    await page.keyboard.press('Escape');
    await expect(page.getByRole('heading', { name: 'Backup & Restore' })).toBeHidden();
    await expect(page.getByText('Showing 2 of 2 items')).toBeVisible();
  });
});
