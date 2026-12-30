import React, { useState, useEffect, useRef, useCallback } from 'react';
import { Product, CheckProgress, AgentLog } from '../types';
import { getSecondsUntilNextNoonCET } from '../utils/timeUtils';
import { syncProductsToGoogleDriveBackup } from '../utils/driveBackup';
import { getAccessToken } from '../auth';

const UI_REQUEST_HEADER = { 'X-Requested-With': 'PriceTrackerUI' };
const IDLE_POLL_MS = 8000;
const ACTIVE_POLL_MS = 2000;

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
      message: 'Server-driven agent ready (safe to lock phone or close tab during checks).',
      details: 'All parallel price checks run on the server. Use Google Apps Script for guaranteed scheduled triggers.',
    },
  ]);

  const [isAgentRunning, setIsAgentRunning] = useState(false);
  const [checkProgress, setCheckProgress] = useState<CheckProgress | null>(null);
  const [scheduleInterval, setScheduleInterval] = useState('3hr');
  const [nextRunTime, setNextRunTime] = useState<string | null>(null);
  const [nextRunSeconds, setNextRunSeconds] = useState(10800);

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

  const wasRunningRef = useRef(false);
  const isStartingRunRef = useRef(false);
  const cancelledByUserRef = useRef(false);
  const hasHydratedScheduleRef = useRef(false);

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

  const syncWithServer = useCallback(async () => {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 6000);
    try {
      const res = await fetch('/api/agent/state', { signal: controller.signal });
      clearTimeout(timeoutId);
      if (!res.ok) return;

      const serverState = await res.json();
      const serverRunning = Boolean(serverState.isRunning);
      const previouslyRunning = wasRunningRef.current;

      if (!isStartingRunRef.current) {
        setIsAgentRunning(serverRunning);
        if (serverRunning && serverState.checkProgress && serverState.checkProgress.total > 0) {
          setCheckProgress(serverState.checkProgress);
        } else if (!serverRunning) {
          setCheckProgress(null);
        }
      }

      if (Array.isArray(serverState.products) && serverState.products.length > 0 && !isStartingRunRef.current) {
        setProducts(serverState.products);
      }

      if (Array.isArray(serverState.logs) && serverState.logs.length > 0) {
        setLogs(serverState.logs);
      }

      if (!hasHydratedScheduleRef.current && typeof serverState.scheduleInterval === 'string') {
        hasHydratedScheduleRef.current = true;
        setScheduleInterval(serverState.scheduleInterval);
      }

      if (serverState.nextRunTime !== undefined) {
        setNextRunTime(serverState.nextRunTime);
      }

      // If a server run just finished while this tab is open, also ensure Drive JSON backup uses the freshest browser OAuth token
      if (previouslyRunning && !serverRunning && !cancelledByUserRef.current && !isStartingRunRef.current) {
        const updatedProducts: Product[] = Array.isArray(serverState.products) ? serverState.products : [];
        if (updatedProducts.length > 0) {
          const activeToken = tokenRef.current || (await getAccessToken().catch(() => null));
          syncProductsToGoogleDriveBackup(updatedProducts, activeToken, addLog).catch(() => {});
        }
      }

      if (!serverRunning) {
        cancelledByUserRef.current = false;
      }
      wasRunningRef.current = serverRunning;
    } catch {
      clearTimeout(timeoutId);
    }
  }, [addLog, setProducts]);

  // Adaptive polling: faster while server check runs, calm when idle, instant on tab resume (Android unlock)
  useEffect(() => {
    syncWithServer();
    const intervalMs = isAgentRunning ? ACTIVE_POLL_MS : IDLE_POLL_MS;
    const pollInterval = setInterval(syncWithServer, intervalMs);

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        syncWithServer();
      }
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      clearInterval(pollInterval);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [isAgentRunning, syncWithServer]);

  // Display-only countdown derived strictly from server nextRunTime (never triggers scrapes from the browser tab)
  useEffect(() => {
    if (scheduleInterval === 'manual') {
      setNextRunSeconds(0);
      return;
    }

    const updateRemaining = () => {
      if (nextRunTime) {
        const remaining = Math.max(0, Math.floor((new Date(nextRunTime).getTime() - Date.now()) / 1000));
        setNextRunSeconds(remaining);
      } else {
        setNextRunSeconds(getInitialSeconds(scheduleInterval));
      }
    };

    updateRemaining();
    const tick = setInterval(updateRemaining, 1000);
    return () => clearInterval(tick);
  }, [scheduleInterval, nextRunTime]);

  const handleCancelCheck = useCallback(async () => {
    cancelledByUserRef.current = true;
    isStartingRunRef.current = false;
    wasRunningRef.current = false;
    setIsAgentRunning(false);
    setCheckProgress(null);

    try {
      await fetch('/api/agent/reset', {
        method: 'POST',
        headers: UI_REQUEST_HEADER,
      });
    } catch {
      // ignore network errors on reset
    }

    addLog('warning', 'Price check cancelled/reset by user.');
  }, [addLog]);

  const handleRunAgentCheck = useCallback(async () => {
    const currentProducts = productsRef.current;
    if (isAgentRunning || isStartingRunRef.current || currentProducts.length === 0) return;

    isStartingRunRef.current = true;
    cancelledByUserRef.current = false;
    setIsAgentRunning(true);
    setCheckProgress({ current: 0, total: currentProducts.length });

    try {
      const activeToken = tokenRef.current || (await getAccessToken().catch(() => null));
      const res = await fetch('/api/agent/run', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...UI_REQUEST_HEADER,
        },
        body: JSON.stringify({
          products: currentProducts,
          scheduleInterval: scheduleIntervalRef.current,
          sheetInfo: sheetInfoRef.current,
          emailSettings: emailSettingsRef.current,
          googleToken: activeToken,
        }),
      });

      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        setIsAgentRunning(false);
        setCheckProgress(null);
        addLog('error', errData?.error || `Failed to start server price check (HTTP ${res.status}).`);
        return;
      }

      const data = await res.json().catch(() => ({}));
      wasRunningRef.current = true;
      if (data?.checkProgress?.total > 0) {
        setCheckProgress(data.checkProgress);
      }
      if (data?.alreadyRunning) {
        addLog('info', 'A server price check is already running. Showing live progress.');
      } else {
        addLog('info', `Server price check started for ${currentProducts.length} product(s). Safe to lock your phone or close this tab.`);
      }
    } catch (err: any) {
      setIsAgentRunning(false);
      setCheckProgress(null);
      addLog('error', `Could not start server price check: ${err.message}`);
    } finally {
      isStartingRunRef.current = false;
      syncWithServer();
    }
  }, [addLog, isAgentRunning, syncWithServer]);

  const handleIntervalChange = useCallback(async (newInterval: string) => {
    setScheduleInterval(newInterval);
    hasHydratedScheduleRef.current = true;
    const fallbackSecs = getInitialSeconds(newInterval);
    setNextRunSeconds(fallbackSecs);

    try {
      const res = await fetch('/api/agent/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ scheduleInterval: newInterval }),
      });
      if (res.ok) {
        const updated = await res.json();
        if (updated?.nextRunTime !== undefined) {
          setNextRunTime(updated.nextRunTime);
        }
      }
    } catch {
      // keep optimistic UI update; next poll reconciles
    }

    if (newInterval === 'manual') {
      addLog('info', 'Check schedule updated: Manual / external trigger only.');
    } else {
      addLog('info', `Check schedule updated: ${newInterval} (use Google Apps Script trigger for guaranteed cloud runs).`);
    }
  }, [addLog]);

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
