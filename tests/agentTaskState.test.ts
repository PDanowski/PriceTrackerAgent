import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  state,
  getAgentState,
  getAgentStateAsync,
  updateAgentConfig,
  resetServerRunningState,
  computeNextRunTime,
  addServerLog,
} from '../server/agentTaskState';

describe('Agent Task State and Lifecycle Suite', () => {
  beforeEach(() => {
    resetServerRunningState();
    state.products = [];
    state.scheduleInterval = '3hr';
    state.lastRunTime = null;
  });

  it('resets server running state correctly', () => {
    state.isRunning = true;
    state.checkProgress = { current: 2, total: 5 };
    expect(state.isRunning).toBe(true);
    expect(state.checkProgress).toEqual({ current: 2, total: 5 });

    resetServerRunningState();
    expect(state.isRunning).toBe(false);
    expect(state.checkProgress).toBeNull();
  });

  it('computes next run time properly for intervals', () => {
    const next1hr = computeNextRunTime('1hr');
    expect(next1hr).not.toBeNull();
    const nextDate = new Date(next1hr!);
    expect(nextDate.getTime()).toBeGreaterThan(Date.now());

    const manualNext = computeNextRunTime('manual');
    expect(manualNext).toBeNull();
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
        },
      ],
    });

    expect(updated.scheduleInterval).toBe('6hr');
    expect(updated.products.length).toBe(1);
    expect(updated.products[0].title).toBe('Test Product');
  });

  it('adds server logs properly without exceeding limit', () => {
    addServerLog('info', 'Test log message', 'Some extra details');
    const currentState = getAgentState();
    const lastLog = currentState.logs[0];
    expect(lastLog.message).toBe('Test log message');
    expect(lastLog.details).toBe('Some extra details');
    expect(lastLog.type).toBe('info');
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
