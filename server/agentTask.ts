import { scrapeProductDetails } from './scraper';
import { applyScrapedProductUpdate, PriceDropAlertItem } from '../src/utils/priceUpdateHelper';
import { buildPriceDropEmailHtml } from '../src/utils/priceTrackerUtils';
import { syncDriveBackupWithToken } from './drive';
import { syncProductsToSheetWithToken } from './sheets';
import {
  state,
  ServerProduct,
  AgentServerState,
  saveState,
  addServerLog,
  computeNextRunTime,
  resetServerRunningState,
  initStatePromise,
} from './agentTaskState';

export * from './agentTaskState';

export interface AgentRunResult {
  started: boolean;
  cancelled: boolean;
  state: AgentServerState;
  priceDrops: PriceDropAlertItem[];
}

export interface AgentRunOptions {
  source?: 'ui' | 'external_trigger' | 'scheduler';
  scrapeFn?: typeof scrapeProductDetails;
}

let activeRunAbortController: AbortController | null = null;
let lastPriceDrops: PriceDropAlertItem[] = [];

export function requestServerAgentCancel(): void {
  if (activeRunAbortController) {
    activeRunAbortController.abort();
    activeRunAbortController = null;
    addServerLog('warning', 'Price check cancelled by user.');
  }
  resetServerRunningState();
}

export function getLastPriceDrops(): PriceDropAlertItem[] {
  return lastPriceDrops;
}

/**
 * Performs a full server-side parallel price check independently of browser lifecycle.
 * Syncs Google Drive JSON backup, Google Sheets, and Gmail alerts when a valid token is available,
 * and returns priceDrops so external Google Apps Script callers can sync using their own Google account.
 */
export async function runServerAgentCheck(options: AgentRunOptions = {}): Promise<AgentRunResult> {
  await initStatePromise;

  if (state.isRunning) {
    return { started: false, cancelled: false, state, priceDrops: lastPriceDrops };
  }
  if (!state.products || state.products.length === 0) {
    state.isRunning = false;
    state.checkProgress = null;
    return { started: false, cancelled: false, state, priceDrops: [] };
  }

  const scrapeFn = options.scrapeFn ?? scrapeProductDetails;
  const sourceLabel =
    options.source === 'external_trigger'
      ? 'external cloud trigger'
      : options.source === 'ui'
      ? 'manual UI trigger'
      : 'server scheduler';

  const abortController = new AbortController();
  activeRunAbortController = abortController;

  state.isRunning = true;
  state.lastRunTime = new Date().toISOString();
  const totalCount = state.products.length;
  state.checkProgress = { current: 0, total: totalCount };
  addServerLog('info', `Server price check started via ${sourceLabel} (4 parallel workers) for ${totalCount} product(s)...`);

  const priceDropsToSend: PriceDropAlertItem[] = [];
  const productsToProcess = [...state.products];
  const updatedProductsMap = new Map<number, ServerProduct>();

  const CONCURRENCY_LIMIT = 4;
  let nextProductIndex = 0;
  let completedCount = 0;
  let cancelled = false;

  try {
    const worker = async () => {
      while (nextProductIndex < productsToProcess.length && !abortController.signal.aborted) {
        const idx = nextProductIndex++;
        const product = productsToProcess[idx];

        try {
          addServerLog('info', `Scraping product [${idx + 1}/${productsToProcess.length}]: ${product.title}...`);
          const scraped = await scrapeFn(product.url);
          if (abortController.signal.aborted) break;

          const { updated, succeeded, anomaly, alertItem } = applyScrapedProductUpdate(
            product,
            scraped,
            state.emailSettings
          );
          updatedProductsMap.set(idx, updated);

          if (succeeded) {
            if (alertItem) {
              priceDropsToSend.push(alertItem);
            }
            if (anomaly.isAnomaly) {
              addServerLog('warning', `Anomaly flagged for "${updated.title}": ${anomaly.warning}`);
            } else {
              addServerLog(
                'success',
                `Scraped "${updated.title}": ${updated.currentPrice} ${updated.currency}${
                  scraped.fetchedFromCeneo ? ' (via Ceneo)' : ''
                }`
              );
            }
          } else {
            addServerLog('warning', `Price check for "${product.title}" returned no price or needs manual entry.`);
          }
        } catch (err: any) {
          if (abortController.signal.aborted) break;
          updatedProductsMap.set(idx, product);
          addServerLog('error', `Error checking product "${product.title}": ${err.message}`);
        } finally {
          if (!abortController.signal.aborted) {
            completedCount++;
            state.checkProgress = { current: completedCount, total: totalCount };
          }
        }
      }
    };

    const activeWorkerCount = Math.min(CONCURRENCY_LIMIT, productsToProcess.length);
    await Promise.all(Array.from({ length: activeWorkerCount }, () => worker()));

    if (abortController.signal.aborted) {
      cancelled = true;
      return { started: true, cancelled: true, state, priceDrops: [] };
    }

    const updatedProducts: ServerProduct[] = productsToProcess.map((p, idx) => updatedProductsMap.get(idx) || p);
    state.products = updatedProducts;
    lastPriceDrops = priceDropsToSend;

    if (priceDropsToSend.length > 0 && state.emailSettings?.enabled && state.emailSettings?.recipientEmail && state.googleToken) {
      await sendServerPriceDropEmail(priceDropsToSend);
    }

    if (state.googleToken && updatedProducts.length > 0) {
      try {
        await syncDriveBackupWithToken(state.googleToken, updatedProducts);
        addServerLog('success', `Synced Google Drive JSON backup (${updatedProducts.length} product(s)).`);
      } catch (err: any) {
        addServerLog('warning', `Google Drive backup sync skipped: ${err.message}`);
      }
    }

    const sheetId = state.sheetInfo?.spreadsheetId || state.sheetInfo?.id;
    const sheetTitle = state.sheetInfo?.title || state.sheetInfo?.name || 'Google Sheet';
    if (sheetId && state.googleToken) {
      try {
        addServerLog('info', `Syncing updated prices to Google Sheet (${sheetTitle})...`);
        await syncProductsToSheetWithToken(state.googleToken, sheetId, state.products);
        state.sheetInfo = { ...state.sheetInfo, lastSynced: new Date().toISOString() };
        addServerLog('success', 'Google Sheet auto-synced successfully!');
      } catch (err: any) {
        addServerLog('warning', `Google Sheet auto-sync notice: ${err.message}`);
      }
    }
  } catch (err: any) {
    addServerLog('error', `Server check encountered an error: ${err.message}`);
  } finally {
    if (activeRunAbortController === abortController) {
      activeRunAbortController = null;
    }
    state.isRunning = false;
    state.checkProgress = null;
    if (!cancelled) {
      state.nextRunTime = computeNextRunTime(state.scheduleInterval);
      addServerLog('success', `Server check completed. Next run scheduled for: ${state.nextRunTime || 'Manual'}`);
    }
    saveState();
  }

  return { started: true, cancelled, state, priceDrops: priceDropsToSend };
}

async function sendServerPriceDropEmail(priceDropsToSend: PriceDropAlertItem[]): Promise<void> {
  if (!state.emailSettings?.recipientEmail || !state.googleToken) return;
  try {
    addServerLog('info', `Sending email alert for ${priceDropsToSend.length} price drop(s) to ${state.emailSettings.recipientEmail}...`);

    const htmlBody = buildPriceDropEmailHtml(priceDropsToSend);
    const encodeMimeHeader = (text: string) =>
      /[^\x00-\x7F]/.test(text) ? `=?UTF-8?B?${Buffer.from(text, 'utf-8').toString('base64')}?=` : text;

    const rawMessage = [
      `To: ${state.emailSettings.recipientEmail}`,
      'Content-Type: text/html; charset=utf-8',
      'MIME-Version: 1.0',
      `Subject: ${encodeMimeHeader(`[Price Alert] ${priceDropsToSend.length} item(s) dropped in price!`)}`,
      '',
      htmlBody,
    ].join('\r\n');

    const encodedMessage = Buffer.from(rawMessage, 'utf-8')
      .toString('base64')
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '');

    const mailRes = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${state.googleToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ raw: encodedMessage }),
    });

    if (mailRes.ok) {
      addServerLog('success', `Price drop alert email sent successfully to ${state.emailSettings.recipientEmail}.`);
      state.emailSettings.lastEmailSent = new Date().toISOString();
    } else {
      const errTxt = await mailRes.text();
      addServerLog('warning', `Failed to send email alert: ${errTxt}`);
    }
  } catch (e: any) {
    addServerLog('error', `Error sending alert email: ${e.message}`);
  }
}

let cronTimer: NodeJS.Timeout | null = null;

export function startServerBackgroundScheduler() {
  if (cronTimer) clearInterval(cronTimer);

  console.log('Starting server background agent scheduler (warm-instance fallback; prefer Apps Script /api/agent/trigger for guaranteed cron)...');

  cronTimer = setInterval(async () => {
    if (state.scheduleInterval === 'manual' || state.isRunning) return;
    if (!state.nextRunTime) return;

    const now = Date.now();
    const nextMs = new Date(state.nextRunTime).getTime();

    if (now >= nextMs) {
      console.log('Server scheduler trigger time reached! Running background price check...');
      try {
        await runServerAgentCheck({ source: 'scheduler' });
      } catch (err) {
        console.error('Error executing server background agent check:', err);
        state.isRunning = false;
      }
    }
  }, 10000);
}
