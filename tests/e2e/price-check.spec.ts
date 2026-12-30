import { test, expect } from '@playwright/test';
import { SAMPLE_PRODUCTS, setupIsolatedMockApi } from './helpers/mockApi';

test.describe('Price Check & Guardrails E2E', () => {
  test('single-product Check surfaces promo code, deal insight, citation link, and syncs Drive backup', async ({
    page,
  }) => {
    const api = await setupIsolatedMockApi(page, {
      initialProducts: [SAMPLE_PRODUCTS[1]],
      authToken: 'e2e-mock-token',
      scrapeHandler: (url) => ({
        title: 'Silver Monkey Mysz Ergonomic Plus',
        price: 89.99,
        originalPrice: 129.99,
        promoCode: 'ERGO10',
        dealInsight: 'Coupon ERGO10 active',
        currency: 'zł',
        inStock: true,
        url,
        extractionMethod: 'gemini_smart',
        citations: [{ uri: 'https://www.x-kom.pl/p/1361010', title: 'x-kom.pl' }],
      }),
    });

    await page.goto('/');
    await page.getByRole('button', { name: 'Check', exact: true }).click();

    await expect(page.getByText('89.99 zł').first()).toBeVisible();
    await expect(page.getByText('Code: ERGO10')).toBeVisible();
    await expect(page.getByText('Coupon ERGO10 active')).toBeVisible();
    await expect(page.getByRole('link', { name: 'x-kom.pl', exact: true })).toBeVisible();
    await expect.poll(() => api.driveBackupCalls.length).toBeGreaterThan(0);
  });

  test('failed scrape keeps lastChecked unchanged and shows warning', async ({ page }) => {
    await setupIsolatedMockApi(page, {
      initialProducts: [SAMPLE_PRODUCTS[0]],
      scrapeHandler: (url) => ({
        title: 'Sony WH-1000XM5 Słuchawki',
        price: 0,
        currency: 'zł',
        inStock: true,
        url,
        needsManualPrice: true,
        scrapeWarning: 'Store blocked automated fetch',
      }),
    });

    await page.goto('/');
    const beforeText = await page.getByText(/^Checked:/).textContent();

    await page.getByRole('button', { name: 'Check', exact: true }).click();
    await expect(page.getByText('Store blocked automated fetch').first()).toBeVisible();
    await expect(page.getByText(/^Checked:/)).toHaveText(beforeText || '');
  });

  test('anomaly guardrail warns on extreme drop without overwriting lowest recorded price', async ({ page }) => {
    await setupIsolatedMockApi(page, {
      initialProducts: [SAMPLE_PRODUCTS[0]],
      scrapeHandler: (url) => ({
        title: 'Sony WH-1000XM5 Słuchawki',
        price: 49.99,
        currency: 'zł',
        inStock: true,
        url,
        extractionMethod: 'structured_data',
      }),
    });

    await page.goto('/');
    await page.getByRole('button', { name: 'Check', exact: true }).click();

    await expect(page.getByText(/Unusual price drop detected/).first()).toBeVisible();
    await expect(page.getByText('1399.00 zł')).toBeVisible();
  });

  test('full Run Price Check completes cleanly and syncs Google Drive backup', async ({ page }) => {
    const api = await setupIsolatedMockApi(page, {
      initialProducts: SAMPLE_PRODUCTS,
      authToken: 'e2e-mock-token',
      scrapeHandler: async (url) => ({
        title: url.includes('sony') ? 'Sony WH-1000XM5 Słuchawki' : 'Silver Monkey Mysz Ergonomic Plus',
        price: url.includes('sony') ? 1450 : 95,
        currency: 'zł',
        inStock: true,
        url,
        extractionMethod: 'structured_data',
      }),
    });

    await page.goto('/');
    await page.getByRole('button', { name: 'Run Price Check' }).click();

    await expect.poll(() => api.runCalls.length).toBe(1);
    expect(api.runCalls[0].headers['x-requested-with']).toBe('PriceTrackerUI');
    await expect(page.getByText('1450.00 zł')).toBeVisible();
    await expect(page.getByText('95.00 zł')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Run Price Check' })).toBeEnabled();
    await expect.poll(() => api.driveBackupCalls.length).toBeGreaterThan(0);
    expect(api.driveBackupCalls.at(-1)?.products).toHaveLength(2);
  });
});
