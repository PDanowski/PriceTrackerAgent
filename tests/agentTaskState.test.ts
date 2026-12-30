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
  AgentServerState,
} from '../server/agentTaskState';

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
});
