import { test, expect } from '@playwright/test';
import { SAMPLE_PRODUCTS, setupIsolatedMockApi } from './helpers/mockApi';

test.describe('Product Management E2E', () => {
  test('adds a new product via modal and auto-syncs to server & Drive backup', async ({ page }) => {
    const api = await setupIsolatedMockApi(page, {
      initialProducts: [SAMPLE_PRODUCTS[0]],
      authToken: 'e2e-mock-token',
      scrapeHandler: (url) => ({
        title: 'Logitech MX Master 3S',
        price: 389.99,
        currency: 'zł',
        inStock: true,
        url,
        extractionMethod: 'structured_data',
      }),
    });

    await page.goto('/');
    await expect(page.getByText('Sony WH-1000XM5 Słuchawki')).toBeVisible();

    await page.getByRole('button', { name: 'Add Product Link' }).first().click();
    await page.getByPlaceholder('https://www.store.com/product/123').fill('https://example.com/mx-master-3s');
    await page.getByRole('button', { name: 'Fetch Price' }).click();

    await expect(page.getByPlaceholder('e.g. Wireless Headphones')).toHaveValue('Logitech MX Master 3S');
    await page.getByRole('button', { name: 'Add to Tracker Agent' }).click();

    await expect(page.getByRole('heading', { name: 'Logitech MX Master 3S' })).toBeVisible();
    await expect(page.getByText('Showing 2 of 2 items')).toBeVisible();

    await expect.poll(() => api.driveBackupCalls.length).toBeGreaterThan(0);
    expect(api.driveBackupCalls.at(-1)?.products).toHaveLength(2);
    expect(api.configCalls.at(-1)?.products).toHaveLength(2);
  });

  test('filters products by search query and color badge', async ({ page }) => {
    await setupIsolatedMockApi(page, { initialProducts: SAMPLE_PRODUCTS });
    await page.goto('/');

    await expect(page.getByText('Showing 2 of 2 items')).toBeVisible();

    await page.getByPlaceholder('Search products...').fill('Silver Monkey');
    await expect(page.getByRole('heading', { name: 'Silver Monkey Mysz Ergonomic Plus' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Sony WH-1000XM5 Słuchawki' })).toBeHidden();

    await page.getByPlaceholder('Search products...').fill('');
    await page.locator('select').nth(1).selectOption('emerald');
    await expect(page.getByRole('heading', { name: 'Sony WH-1000XM5 Słuchawki' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Silver Monkey Mysz Ergonomic Plus' })).toBeHidden();
  });

  test('deletes products via bin icon and syncs empty array on deleting last item', async ({ page }) => {
    const api = await setupIsolatedMockApi(page, {
      initialProducts: [SAMPLE_PRODUCTS[0]],
      authToken: 'e2e-mock-token',
    });

    await page.goto('/');
    await expect(page.getByRole('heading', { name: 'Sony WH-1000XM5 Słuchawki' })).toBeVisible();

    await page.getByTitle('Delete product').click();

    await expect(page.getByText('No product links found')).toBeVisible();
    await expect.poll(() => api.driveBackupCalls.length).toBeGreaterThan(0);
    expect(api.driveBackupCalls.at(-1)?.products).toEqual([]);
    expect(api.configCalls.at(-1)?.products).toEqual([]);
  });

  test('edits product price manually inline', async ({ page }) => {
    const api = await setupIsolatedMockApi(page, {
      initialProducts: [SAMPLE_PRODUCTS[0]],
    });

    await page.goto('/');
    await page.getByTitle('Edit price manually').click();
    await page.locator('input[type="number"]').fill('1250.50');
    await page.getByTitle('Save price').click();

    await expect(page.getByText('1250.50 zł').first()).toBeVisible();
    await expect.poll(() => api.configCalls.length).toBeGreaterThan(0);
    expect(api.configCalls.at(-1)?.products?.[0]?.currentPrice).toBe(1250.5);
  });
});
