import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  state,
  configureStateStorage,
  reloadPersistentState,
  getAgentState,
  getAgentStateAsync,
  updateAgentConfig,
  resetServerRunningState,
  computeNextRunTime,
  addServerLog,
  sanitizeAgentState,
  AgentServerState,
} from '../server/agentTaskState';
import { runServerAgentCheck, requestServerAgentCancel } from '../server/agentTask';

describe('Agent Task State and Lifecycle Suite (Isolated Storage)', () => {
  let savedLocal: AgentServerState | null = null;
  let savedRemote: AgentServerState | null = null;
  let remoteSeed: Partial<AgentServerState> | null = null;

  beforeEach(() => {
    savedLocal = null;
    savedRemote = null;
    remoteSeed = null;

    configureStateStorage({
      loadLocal: () => null,
      saveLocal: (payload) => {
        savedLocal = payload;
      },
      loadRemote: async () => remoteSeed,
      saveRemote: async (payload) => {
        savedRemote = payload;
      },
    });

    resetServerRunningState();
    state.products = [];
    state.scheduleInterval = '3hr';
    state.lastRunTime = null;
    state.logs = [];
  });

  afterEach(() => {
    configureStateStorage(null);
  });

  it('resets server running state correctly without touching disk or Firestore', () => {
    state.isRunning = true;
    state.checkProgress = { current: 2, total: 5 };
    expect(state.isRunning).toBe(true);

    resetServerRunningState();
    expect(state.isRunning).toBe(false);
    expect(state.checkProgress).toBeNull();
    expect(savedLocal?.isRunning).toBe(false);
    expect(savedRemote?.checkProgress).toBeNull();
  });

  it('hydrates state from injected remote storage adapter', async () => {
    remoteSeed = {
      scheduleInterval: '12hr',
      products: [
        {
          id: 'remote-1',
          title: 'Remote Item',
          url: 'https://example.com/remote',
          currentPrice: 250,
          previousPrice: null,
          lowestPrice: 250,
          highestPrice: 250,
          currency: 'zł',
          inStock: true,
          imageUrl: '',
          category: 'other',
          lastChecked: new Date().toISOString(),
          priceHistory: [],
        },
      ],
    };

    await reloadPersistentState();
    expect(state.scheduleInterval).toBe('12hr');
    expect(state.products[0].id).toBe('remote-1');
  });

  it('computes next run time properly for intervals', () => {
    const next1hr = computeNextRunTime('1hr');
    expect(next1hr).not.toBeNull();
    expect(new Date(next1hr!).getTime()).toBeGreaterThan(Date.now());
    expect(computeNextRunTime('manual')).toBeNull();
  });

  it('updates agent config and products', async () => {
    const updated = await updateAgentConfig({
      scheduleInterval: '6hr',
      products: [
        {
          id: 'test-1',
          title: 'Test Product',
          url: 'https://example.com/item',
          currentPrice: 99,
          previousPrice: null,
          lowestPrice: 99,
          highestPrice: 99,
          currency: 'zł',
          inStock: true,
          imageUrl: '',
          category: 'other',
          lastChecked: new Date().toISOString(),
          priceHistory: [],
          extractionMethod: 'structured_data',
          promoCode: 'SAVE5',
        },
      ],
    });

    expect(updated.scheduleInterval).toBe('6hr');
    expect(updated.products.length).toBe(1);
    expect(updated.products[0].promoCode).toBe('SAVE5');
    expect(savedLocal?.scheduleInterval).toBe('6hr');
  });

  it('adds server logs properly without exceeding 80 entry limit', () => {
    for (let i = 0; i < 85; i++) {
      addServerLog('info', `Log ${i}`, 'Details');
    }
    const currentState = getAgentState();
    expect(currentState.logs.length).toBe(80);
    expect(currentState.logs[0].message).toBe('Log 84');
  });

  it('watchdog auto-recovers isRunning if timestamp is older than 4 minutes', async () => {
    state.isRunning = true;
    state.lastRunTime = new Date(Date.now() - 5 * 60 * 1000).toISOString();
    state.checkProgress = { current: 1, total: 3 };

    const resolved = await getAgentStateAsync();
    expect(resolved.isRunning).toBe(false);
    expect(resolved.checkProgress).toBeNull();
  });

  it('sanitizeAgentState strips googleToken and exposes hasGoogleToken flag', () => {
    state.googleToken = 'secret-oauth-token';
    const sanitized = sanitizeAgentState(state);
    expect('googleToken' in sanitized).toBe(false);
    expect(sanitized.hasGoogleToken).toBe(true);

    state.googleToken = null;
    expect(sanitizeAgentState(state).hasGoogleToken).toBe(false);
  });

  it('runServerAgentCheck updates products and returns priceDrops for external triggers', async () => {
    state.products = [
      {
        id: 'srv-1',
        title: 'Monitor 27',
        url: 'https://example.com/monitor',
        currentPrice: 1000,
        previousPrice: null,
        lowestPrice: 1000,
        highestPrice: 1000,
        currency: 'zł',
        inStock: true,
        imageUrl: '',
        category: 'other',
        lastChecked: '2026-12-20T10:00:00.000Z',
        priceHistory: [{ timestamp: '2026-12-20T10:00:00.000Z', price: 1000 }],
      },
    ];
    state.googleToken = null;
    state.sheetInfo = null;
    state.emailSettings = {
      enabled: true,
      recipientEmail: 'buyer@example.com',
      alertOnPriceDrop: true,
      alertOnlyOnTargetHit: false,
      minDropPercent: 5,
      lastEmailSent: null,
    };

    const result = await runServerAgentCheck({
      source: 'external_trigger',
      scrapeFn: async (url) => ({
        url,
        title: 'Monitor 27',
        price: 850,
        currency: 'zł',
        inStock: true,
        imageUrl: '',
        extractionMethod: 'structured_data',
        fetchedAt: new Date().toISOString(),
        needsManualPrice: false,
        fetchedFromCeneo: false,
        overrodeUrlToCeneo: false,
      }),
    });

    expect(result.started).toBe(true);
    expect(result.cancelled).toBe(false);
    expect(result.state.isRunning).toBe(false);
    expect(result.state.products[0].currentPrice).toBe(850);
    expect(result.priceDrops).toHaveLength(1);
    expect(result.priceDrops[0].oldPrice).toBe(1000);
    expect(result.priceDrops[0].newPrice).toBe(850);
  });

  it('requestServerAgentCancel aborts an in-flight server agent check', async () => {
    state.products = [
      {
        id: 'srv-cancel-1',
        title: 'Slow Item',
        url: 'https://example.com/slow',
        currentPrice: 200,
        previousPrice: null,
        lowestPrice: 200,
        highestPrice: 200,
        currency: 'zł',
        inStock: true,
        imageUrl: '',
        category: 'other',
        lastChecked: '2026-12-20T10:00:00.000Z',
        priceHistory: [],
      },
    ];

    const runPromise = runServerAgentCheck({
      source: 'ui',
      scrapeFn: async (url) => {
        await new Promise((r) => setTimeout(r, 80));
        return {
          url,
          title: 'Slow Item',
          price: 150,
          currency: 'zł',
          inStock: true,
          imageUrl: '',
          fetchedAt: new Date().toISOString(),
          needsManualPrice: false,
          fetchedFromCeneo: false,
          overrodeUrlToCeneo: false,
        };
      },
    });

    await new Promise((r) => setTimeout(r, 10));
    requestServerAgentCancel();
    const result = await runPromise;

    expect(result.cancelled).toBe(true);
    expect(state.isRunning).toBe(false);
    expect(state.products[0].currentPrice).toBe(200);
  });
});
