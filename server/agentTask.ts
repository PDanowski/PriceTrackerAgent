import { scrapeProductDetails } from './scraper';
import { applyScrapedProductUpdate, PriceDropAlertItem } from '../src/utils/priceUpdateHelper';
import { buildPriceDropEmailHtml } from '../src/utils/priceTrackerUtils';
import {
  state,
  ServerProduct,
  AgentServerState,
  saveState,
  addServerLog,
  computeNextRunTime,
} from './agentTaskState';

export * from './agentTaskState';

// Perform full automated price check on server
export async function runServerAgentCheck(): Promise<AgentServerState> {
  if (state.isRunning) return state;
  if (!state.products || state.products.length === 0) {
    state.isRunning = false;
    state.checkProgress = null;
    return state;
  }

  state.isRunning = true;
  state.lastRunTime = new Date().toISOString();
  const totalCount = state.products.length;
  state.checkProgress = { current: 0, total: totalCount };
  addServerLog('info', `Automated server agent execution started with controlled concurrency (4 parallel workers) for ${totalCount} products...`);

  const priceDropsToSend: PriceDropAlertItem[] = [];
  const productsToProcess = [...state.products];
  const updatedProductsMap = new Map<number, ServerProduct>();

  const CONCURRENCY_LIMIT = 4;
  let nextProductIndex = 0;
  let completedCount = 0;

  try {
    const worker = async () => {
      while (nextProductIndex < productsToProcess.length) {
        const idx = nextProductIndex++;
        const product = productsToProcess[idx];

        try {
          addServerLog('info', `Background scraping product [${idx + 1}/${productsToProcess.length}]: ${product.title}...`);
          const scraped = await scrapeProductDetails(product.url);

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
          updatedProductsMap.set(idx, product);
          addServerLog('error', `Error checking product "${product.title}": ${err.message}`);
        } finally {
          completedCount++;
          state.checkProgress = { current: completedCount, total: totalCount };
        }
      }
    };

    const activeWorkerCount = Math.min(CONCURRENCY_LIMIT, productsToProcess.length);
    await Promise.all(Array.from({ length: activeWorkerCount }, () => worker()));

    const updatedProducts: ServerProduct[] = productsToProcess.map((p, idx) => updatedProductsMap.get(idx) || p);
    state.products = updatedProducts;

    if (priceDropsToSend.length > 0 && state.emailSettings?.enabled && state.emailSettings?.recipientEmail && state.googleToken) {
      try {
        addServerLog('info', `Sending email alert for ${priceDropsToSend.length} price drop(s) to ${state.emailSettings.recipientEmail}...`);

        const htmlBody = buildPriceDropEmailHtml(priceDropsToSend);

        const encodeMimeHeader = (text: string) => {
          if (/[^\x00-\x7F]/.test(text)) {
            return `=?UTF-8?B?${Buffer.from(text, 'utf-8').toString('base64')}?=`;
          }
          return text;
        };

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
            'Authorization': `Bearer ${state.googleToken}`,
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

    if (state.sheetInfo?.spreadsheetId && state.googleToken) {
      try {
        addServerLog('info', `Syncing updated prices to Google Sheet (${state.sheetInfo.title})...`);
        const syncRes = await fetch(`http://localhost:3000/api/sheets/sync`, {
          method: 'POST',
          headers: {
            'Authorization': `Bearer ${state.googleToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            spreadsheetId: state.sheetInfo.spreadsheetId,
            products: state.products,
          }),
        });

        if (syncRes.ok) {
          state.sheetInfo.lastSynced = new Date().toISOString();
          addServerLog('success', 'Google Sheet auto-synced successfully!');
        } else {
          const errText = await syncRes.text();
          addServerLog('warning', `Google Sheet auto-sync notice: ${errText}`);
        }
      } catch (err: any) {
        addServerLog('error', `Sheet sync error: ${err.message}`);
      }
    }
  } catch (err: any) {
    addServerLog('error', `Server check encountered an error: ${err.message}`);
  } finally {
    state.isRunning = false;
    state.checkProgress = null;
    state.nextRunTime = computeNextRunTime(state.scheduleInterval);
    addServerLog('success', `Automated server check completed. Next run scheduled for: ${state.nextRunTime || 'Manual'}`);
    saveState();
  }

  return state;
}

let cronTimer: NodeJS.Timeout | null = null;

export function startServerBackgroundScheduler() {
  if (cronTimer) clearInterval(cronTimer);

  console.log('Starting server background agent scheduler (continuous 24/7 background mode)...');

  cronTimer = setInterval(async () => {
    if (state.scheduleInterval === 'manual' || state.isRunning) return;
    if (!state.nextRunTime) return;

    const now = Date.now();
    const nextMs = new Date(state.nextRunTime).getTime();

    if (now >= nextMs) {
      console.log('Server scheduler trigger time reached! Running background price check...');
      try {
        await runServerAgentCheck();
      } catch (err) {
        console.error('Error executing server background agent check:', err);
        state.isRunning = false;
      }
    }
  }, 10000);
}
