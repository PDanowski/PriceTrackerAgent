import React, { useState, useEffect, useRef, useCallback } from 'react';
import { Product, CheckProgress, AgentLog } from '../types';
import { getSecondsUntilNextNoonCET } from '../utils/timeUtils';
import { buildPriceDropEmailHtml } from '../utils/priceTrackerUtils';
import { applyScrapedProductUpdate, PriceDropAlertItem } from '../utils/priceUpdateHelper';
import { syncProductsToGoogleDriveBackup } from '../utils/driveBackup';
import { getAccessToken } from '../auth';

export function usePriceChecker(
  products: Product[],
  setProducts: React.Dispatch<React.SetStateAction<Product[]>>,
  sheetInfo: any,
  emailSettings: any,
  token: string | null
) {
  const [logs, setLogs] = useState<AgentLog[]>([
    {
      id: 'init-log',
      timestamp: new Date().toISOString(),
      type: 'info',
      message: 'Agent initialized & scheduled for 3-hour checks (recording daily lowest prices).',
      details: 'Isolating main product price, tracking history, recording daily minimums, and alerting when price drops by 5%+ vs previous day.',
    },
  ]);

  const [isAgentRunning, setIsAgentRunning] = useState(false);
  const isClientRunningRef = useRef(false);
  const [checkProgress, setCheckProgress] = useState<CheckProgress | null>(null);

  const [scheduleInterval, setScheduleInterval] = useState('3hr');
  const [nextRunSeconds, setNextRunSeconds] = useState(10800);
  const timerRef = useRef<any>(null);

  const productsRef = useRef(products);
  productsRef.current = products;

  const sheetInfoRef = useRef(sheetInfo);
  sheetInfoRef.current = sheetInfo;

  const emailSettingsRef = useRef(emailSettings);
  emailSettingsRef.current = emailSettings;

  const tokenRef = useRef(token);
  tokenRef.current = token;

  const scheduleIntervalRef = useRef(scheduleInterval);
  scheduleIntervalRef.current = scheduleInterval;

  const abortControllerRef = useRef<AbortController | null>(null);

  const addLog = useCallback((type: 'info' | 'success' | 'warning' | 'error', message: string, details?: string) => {
    const newLog: AgentLog = {
      id: Date.now().toString() + Math.random().toString().slice(2, 5),
      timestamp: new Date().toISOString(),
      type,
      message,
      details,
    };
    setLogs((prev) => [newLog, ...prev.slice(0, 79)]);
  }, []);

  // Sync state with server
  const syncWithServer = useCallback(async () => {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 6000);
    try {
      const res = await fetch('/api/agent/state', { signal: controller.signal });
      clearTimeout(timeoutId);
      if (res.ok) {
        const serverState = await res.json();
        const serverRunning = Boolean(serverState.isRunning);

        // Keep UI running state accurate across client and background server
        const active = isClientRunningRef.current || serverRunning;
        setIsAgentRunning(active);

        if (serverRunning && !isClientRunningRef.current) {
          if (serverState.checkProgress && serverState.checkProgress.total > 0) {
            setCheckProgress(serverState.checkProgress);
          }
        } else if (!isClientRunningRef.current && !serverRunning) {
          setCheckProgress(null);
        }

        // Only update products & logs if client is not actively executing local check loop
        if (!isClientRunningRef.current) {
          if (Array.isArray(serverState.products) && serverState.products.length > 0) {
            setProducts(serverState.products);
          }
          if (Array.isArray(serverState.logs) && serverState.logs.length > 0) {
            setLogs(serverState.logs);
          }
        }
      }
    } catch {
      clearTimeout(timeoutId);
    }
  }, [setProducts]);

  useEffect(() => {
    syncWithServer();
    const pollInterval = setInterval(syncWithServer, 8000);
    return () => clearInterval(pollInterval);
  }, [syncWithServer]);

  const handleCancelCheck = useCallback(async () => {
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
    }
    isClientRunningRef.current = false;
    setIsAgentRunning(false);
    setCheckProgress(null);

    try {
      await fetch('/api/agent/reset', { method: 'POST' });
    } catch {
      // ignore network errors on reset
    }

    addLog('warning', 'Price check cancelled/reset by user.');
  }, [addLog]);

  const handleRunAgentCheck = useCallback(async () => {
    const currentProducts = productsRef.current;
    if (isClientRunningRef.current || currentProducts.length === 0) return;

    isClientRunningRef.current = true;
    setIsAgentRunning(true);
    const totalCount = currentProducts.length;
    setCheckProgress({ current: 0, total: totalCount });
    addLog('info', `Starting parallel price check (4 processes) for ${totalCount} product(s)...`);

    const abortController = new AbortController();
    abortControllerRef.current = abortController;

    const priceDropsDetected: PriceDropAlertItem[] = [];
    const updatedProducts: Product[] = [...currentProducts];
    const CONCURRENCY_LIMIT = 4;
    let nextProductIndex = 0;
    let completedCount = 0;

    try {
      const worker = async () => {
        while (nextProductIndex < totalCount && !abortController.signal.aborted) {
          const i = nextProductIndex++;
          const prod = updatedProducts[i];
          if (!prod) continue;

          const targetUrl = prod.url && prod.url.startsWith('http') ? prod.url : `https://${prod.url || ''}`;

          try {
            const fetchController = new AbortController();
            const fetchTimeout = setTimeout(() => fetchController.abort(), 35000);

            const onParentAbort = () => fetchController.abort();
            abortController.signal.addEventListener('abort', onParentAbort);

            const res = await fetch('/api/scrape', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ url: targetUrl }),
              signal: fetchController.signal,
            });

            clearTimeout(fetchTimeout);
            abortController.signal.removeEventListener('abort', onParentAbort);

            if (res.ok) {
              const data = await res.json();
              const { updated, succeeded, anomaly, alertItem } = applyScrapedProductUpdate(
                prod,
                { ...data, url: data.url || targetUrl },
                emailSettingsRef.current
              );
              updatedProducts[i] = updated;

              if (succeeded) {
                if (alertItem) {
                  priceDropsDetected.push(alertItem);
                }
                if (anomaly.isAnomaly) {
                  addLog('warning', `Anomaly flagged for "${updated.title}": ${anomaly.warning}`);
                } else {
                  addLog(
                    'success',
                    `Checked "${updated.title}": ${updated.currentPrice} ${updated.currency}${
                      data.fetchedFromCeneo ? ' (via Ceneo fallback)' : ''
                    }`,
                    updated.scrapeWarning
                  );
                }
              } else {
                addLog('warning', `Could not read price for "${prod.title}".`, data.scrapeWarning);
              }
            } else {
              updatedProducts[i] = {
                ...prod,
                scrapeWarning: 'Failed HTTP fetch',
                status: 'error',
              };
              addLog('error', `Failed to scrape "${prod.title}".`);
            }
          } catch (err: any) {
            if (abortController.signal.aborted) break;
            updatedProducts[i] = {
              ...prod,
              scrapeWarning: err.message,
              status: 'error',
            };
            addLog('error', `Error checking "${prod.title}": ${err.message}`);
          } finally {
            completedCount++;
            setCheckProgress({
              current: completedCount,
              total: totalCount,
            });
          }
        }
      };

      const activeWorkerCount = Math.min(CONCURRENCY_LIMIT, totalCount);
      await Promise.all(Array.from({ length: activeWorkerCount }, () => worker()));

      if (!abortController.signal.aborted) {
        setProducts(updatedProducts);
        addLog('success', `Completed parallel price checks for all ${totalCount} product(s).`);

        const activeEmailSettings = emailSettingsRef.current;
        if (priceDropsDetected.length > 0 && activeEmailSettings?.enabled && activeEmailSettings?.recipientEmail && tokenRef.current) {
          fetch('/api/email/send', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${tokenRef.current}`,
            },
            body: JSON.stringify({
              recipientEmail: activeEmailSettings.recipientEmail,
              subject: `[Price Alert] ${priceDropsDetected.length} item(s) dropped in price!`,
              htmlBody: buildPriceDropEmailHtml(priceDropsDetected),
            }),
          })
            .then((r) => {
              if (r.ok) {
                addLog('success', `Sent price drop alert for ${priceDropsDetected.length} item(s) to ${activeEmailSettings.recipientEmail}.`);
              } else {
                addLog('warning', 'Price drop alert could not be sent (check Gmail sign-in).');
              }
            })
            .catch(() => addLog('warning', 'Failed to send price drop email alert.'));
        }

        const activeToken = tokenRef.current || (await getAccessToken().catch(() => null));
        syncProductsToGoogleDriveBackup(updatedProducts, activeToken, addLog).catch(() => {});

        // Sync to server asynchronously
        fetch('/api/agent/config', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            products: updatedProducts,
            scheduleInterval: scheduleIntervalRef.current,
            sheetInfo: sheetInfoRef.current,
            emailSettings: emailSettingsRef.current,
            googleToken: activeToken,
          }),
        }).catch((e) => console.warn('Failed to sync completed run to agent server:', e));
      }
    } catch (err: any) {
      addLog('error', `Check loop error: ${err.message}`);
    } finally {
      abortControllerRef.current = null;
      isClientRunningRef.current = false;
      setIsAgentRunning(false);
      setTimeout(() => {
        setCheckProgress(null);
      }, 1500);
    }
  }, [addLog, setProducts]);

  // Schedule Countdown timer effect
  useEffect(() => {
    if (scheduleInterval === 'manual') {
      if (timerRef.current) clearInterval(timerRef.current);
      return;
    }

    if (timerRef.current) clearInterval(timerRef.current);

    timerRef.current = setInterval(() => {
      setNextRunSeconds((prev) => {
        if (prev <= 1) {
          // Schedule trigger outside of state updater
          setTimeout(() => {
            if (!isClientRunningRef.current && productsRef.current.length > 0) {
              handleRunAgentCheck();
            }
          }, 0);
          return getInitialSeconds(scheduleInterval);
        }
        return prev - 1;
      });
    }, 1000);

    return () => {
      if (timerRef.current) clearInterval(timerRef.current);
    };
  }, [scheduleInterval, handleRunAgentCheck]);

  const handleIntervalChange = (newInterval: string) => {
    setScheduleInterval(newInterval);
    const secs = getInitialSeconds(newInterval);
    setNextRunSeconds(secs);
    if (newInterval === 'manual') {
      addLog('info', 'Check schedule updated: Manual run only');
    } else {
      addLog('info', `Check schedule updated: Running automatically (${newInterval})`);
    }
  };

  return {
    logs,
    addLog,
    isAgentRunning,
    checkProgress,
    scheduleInterval,
    nextRunSeconds,
    handleRunAgentCheck,
    handleCancelCheck,
    handleIntervalChange,
  };
}

function getInitialSeconds(interval: string): number {
  switch (interval) {
    case '15min': return 900;
    case '1hr': return 3600;
    case '3hr': return 10800;
    case '6hr': return 21600;
    case '12hr': return 43200;
    case '24hr': return 86400;
    case 'daily_noon_cet': return getSecondsUntilNextNoonCET();
    default: return 10800;
  }
}
