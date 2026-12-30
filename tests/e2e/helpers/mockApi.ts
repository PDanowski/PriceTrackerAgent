import { Page } from '@playwright/test';
import type { Product } from '../../../src/types';

export interface MockApiRecorder {
  configCalls: Array<{ products?: Product[]; [key: string]: any }>;
  runCalls: Array<{ headers: Record<string, string>; body: Record<string, any> }>;
  driveBackupCalls: Array<{ products: Product[] }>;
  scrapeCalls: Array<{ url: string }>;
  resetCalls: number;
  emailCalls: Array<{ recipientEmail: string; subject: string }>;
}

export interface MockApiOptions {
  initialProducts?: Product[];
  serverIsRunning?: boolean;
  scrapeHandler?: (url: string) => Record<string, any> | Promise<Record<string, any>>;
  authToken?: string;
}

export const SAMPLE_PRODUCTS: Product[] = [
  {
    id: 'e2e-prod-1',
    title: 'Sony WH-1000XM5 Słuchawki',
    url: 'https://www.sony.pl/headphones/wh-1000xm5',
    currentPrice: 1499,
    previousPrice: 1599,
    lowestPrice: 1399,
    highestPrice: 1699,
    currency: 'zł',
    inStock: true,
    lastChecked: '2026-12-20T10:15:00.000Z',
    priceHistory: [
      { timestamp: '2026-12-18T10:00:00.000Z', price: 1599 },
      { timestamp: '2026-12-19T10:00:00.000Z', price: 1549 },
      { timestamp: '2026-12-20T10:00:00.000Z', price: 1499 },
    ],
    colorBadge: 'emerald',
    status: 'active',
  },
  {
    id: 'e2e-prod-2',
    title: 'Silver Monkey Mysz Ergonomic Plus',
    url: 'https://www.x-kom.pl/p/1361010-myszka-silver-monkey.html',
    currentPrice: 99.99,
    previousPrice: 119.99,
    lowestPrice: 89.99,
    highestPrice: 129.99,
    currency: 'zł',
    inStock: true,
    lastChecked: '2026-12-20T11:30:00.000Z',
    priceHistory: [
      { timestamp: '2026-12-18T10:00:00.000Z', price: 119.99 },
      { timestamp: '2026-12-19T10:00:00.000Z', price: 109.99 },
    ],
    colorBadge: 'blue',
    status: 'active',
  },
];

/**
 * Installs full /api/* interception so Playwright E2E runs never touch live Firestore,
 * agent_server_state.json, Google Drive, Gmail, Sheets, or external retail websites.
 */
export async function setupIsolatedMockApi(
  page: Page,
  options: MockApiOptions = {}
): Promise<MockApiRecorder> {
  const recorder: MockApiRecorder = {
    configCalls: [],
    runCalls: [],
    driveBackupCalls: [],
    scrapeCalls: [],
    resetCalls: 0,
    emailCalls: [],
  };

  let serverProducts: Product[] = options.initialProducts ? [...options.initialProducts] : [];
  let serverRunning = Boolean(options.serverIsRunning);

  if (options.authToken) {
    await page.addInitScript((token) => {
      const expiresAt = String(Date.now() + 3600_000);
      window.localStorage.setItem('google_access_token', token);
      window.localStorage.setItem('google_access_token_expires_at', expiresAt);

      // Keep mocked token present in headless tests where real Firebase Google OAuth isn't signed in
      const origRemoveItem = Storage.prototype.removeItem.bind(window.localStorage);
      Storage.prototype.removeItem = function (key: string) {
        if (key === 'google_access_token' || key === 'google_access_token_expires_at') return;
        return origRemoveItem(key);
      };
    }, options.authToken);
  }

  await page.addInitScript((products) => {
    window.localStorage.setItem('price_tracker_products', JSON.stringify(products));
    if (products.length > 0) {
      window.localStorage.setItem('price_tracker_products_backup', JSON.stringify(products));
    }
  }, serverProducts);

  await page.route('**/api/agent/state', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        scheduleInterval: '3hr',
        lastRunTime: null,
        nextRunTime: new Date(Date.now() + 3600_000).toISOString(),
        isRunning: serverRunning,
        checkProgress: null,
        products: serverProducts,
        logs: [
          {
            id: 'e2e-init',
            timestamp: new Date().toISOString(),
            type: 'info',
            message: 'Isolated E2E agent state loaded.',
          },
        ],
      }),
    });
  });

  await page.route('**/api/agent/config', async (route) => {
    const body = route.request().postDataJSON() || {};
    recorder.configCalls.push(body);
    if (Array.isArray(body.products)) {
      serverProducts = body.products;
    }
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ success: true, products: serverProducts }),
    });
  });

  await page.route('**/api/agent/run', async (route) => {
    const req = route.request();
    const headers = await req.allHeaders();
    const body = req.postDataJSON() || {};
    recorder.runCalls.push({ headers, body });

    if (headers['x-requested-with'] !== 'PriceTrackerUI') {
      await route.fulfill({
        status: 403,
        contentType: 'application/json',
        body: JSON.stringify({ error: 'Forbidden' }),
      });
      return;
    }

    if (Array.isArray(body.products)) {
      serverProducts = body.products;
    }

    serverRunning = true;
    const productsSnapshot = [...serverProducts];

    setTimeout(async () => {
      const updated = await Promise.all(
        productsSnapshot.map(async (prod) => {
          const payload = options.scrapeHandler
            ? await options.scrapeHandler(prod.url)
            : { price: prod.currentPrice, currency: prod.currency, inStock: true, url: prod.url };
          const nextPrice = typeof payload.price === 'number' && payload.price > 0 ? payload.price : prod.currentPrice;
          return {
            ...prod,
            previousPrice: nextPrice !== prod.currentPrice ? prod.currentPrice : prod.previousPrice,
            currentPrice: nextPrice,
            lowestPrice: Math.min(prod.lowestPrice, nextPrice),
            highestPrice: Math.max(prod.highestPrice, nextPrice),
            lastChecked: new Date().toISOString(),
          };
        })
      );
      serverProducts = updated;
      serverRunning = false;
    }, 350);

    await route.fulfill({
      status: 202,
      contentType: 'application/json',
      body: JSON.stringify({
        started: true,
        isRunning: true,
        checkProgress: { current: 0, total: serverProducts.length },
        products: serverProducts,
      }),
    });
  });

  await page.route('**/api/agent/reset', async (route) => {
    recorder.resetCalls++;
    serverRunning = false;
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ success: true }),
    });
  });

  await page.route('**/api/scrape', async (route) => {
    const body = route.request().postDataJSON() || {};
    const url = String(body.url || '');
    recorder.scrapeCalls.push({ url });

    const payload = options.scrapeHandler
      ? await options.scrapeHandler(url)
      : {
          title: 'Mock Scraped Product',
          price: 199.99,
          currency: 'zł',
          inStock: true,
          url,
          extractionMethod: 'structured_data',
        };

    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(payload),
    });
  });

  await page.route('**/api/drive/backup', async (route) => {
    const body = route.request().postDataJSON() || {};
    recorder.driveBackupCalls.push({
      products: Array.isArray(body.products) ? body.products : [],
    });
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ success: true, count: (body.products || []).length }),
    });
  });

  await page.route('**/api/drive/status', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ connected: true, hasBackup: true, modifiedTime: new Date().toISOString() }),
    });
  });

  await page.route('**/api/email/send', async (route) => {
    const body = route.request().postDataJSON() || {};
    recorder.emailCalls.push({
      recipientEmail: body.recipientEmail || '',
      subject: body.subject || '',
    });
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ success: true }),
    });
  });

  return recorder;
}
