import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  getGeminiModels,
  getGeminiTimeoutMs,
  isModelCoolingDown,
  recordModelFailure,
  recordModelSuccess,
  resetGeminiCooldowns,
  parseGeminiJson,
  runGeminiWithFallback,
} from '../server/scraper/geminiRunner';

describe('Shared Gemini Runner & Circuit Breaker', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    resetGeminiCooldowns();
    process.env = { ...originalEnv };
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    vi.restoreAllMocks();
  });

  it('parses raw, fenced, and prose-wrapped JSON payloads safely', () => {
    expect(parseGeminiJson('{"price": 199.99}')).toEqual({ price: 199.99 });
    expect(parseGeminiJson('```json\n{"price": 149.5}\n```')).toEqual({ price: 149.5 });
    expect(parseGeminiJson('Result: {"matchedIndex": 1} done')).toEqual({ matchedIndex: 1 });
    expect(parseGeminiJson('not json at all')).toBeNull();
    expect(parseGeminiJson('')).toBeNull();
  });

  it('reads env-configured model chains and timeouts with safe bounds', () => {
    process.env.GEMINI_SMART_MODELS = 'model-a, model-b';
    process.env.GEMINI_GROUNDING_TIMEOUT_MS = '9500';
    expect(getGeminiModels('smart')).toEqual(['model-a', 'model-b']);
    expect(getGeminiTimeoutMs('search')).toBe(9500);

    process.env.GEMINI_GROUNDING_TIMEOUT_MS = '50';
    expect(getGeminiTimeoutMs('search')).toBe(8500);
  });

  it('places models on cooldown after transient 429/503 failures and clears on success', () => {
    const now = 1_000_000;
    recordModelFailure('gemini-3.7-flash', 'HTTP 400 Bad Request', now);
    expect(isModelCoolingDown('gemini-3.7-flash', now)).toBe(false);

    recordModelFailure('gemini-3.7-flash', '503 UNAVAILABLE', now);
    expect(isModelCoolingDown('gemini-3.7-flash', now + 1000)).toBe(true);
    expect(isModelCoolingDown('gemini-3.7-flash', now + 20_000)).toBe(false);

    recordModelFailure('gemini-3.7-flash', '429 RESOURCE_EXHAUSTED', now);
    expect(isModelCoolingDown('gemini-3.7-flash', now + 1000)).toBe(true);
    recordModelSuccess('gemini-3.7-flash');
    expect(isModelCoolingDown('gemini-3.7-flash', now + 1000)).toBe(false);
  });

  it('falls back to secondary model on 503 and skips cooling-down primary model', async () => {
    const calledModels: string[] = [];
    const mockAi: any = {
      models: {
        generateContent: async ({ model }: { model: string }) => {
          calledModels.push(model);
          if (model === 'primary-model') {
            throw new Error('503 UNAVAILABLE high demand');
          }
          return { text: '{"ok": true}' };
        },
      },
    };

    const first = await runGeminiWithFallback(mockAi, {
      purpose: 'smart',
      contents: 'hi',
      models: ['primary-model', 'backup-model'],
    });
    expect(first?.model).toBe('backup-model');
    expect(calledModels).toEqual(['primary-model', 'backup-model']);

    calledModels.length = 0;
    const second = await runGeminiWithFallback(mockAi, {
      purpose: 'smart',
      contents: 'hi again',
      models: ['primary-model', 'backup-model'],
    });
    expect(second?.model).toBe('backup-model');
    expect(calledModels).toEqual(['backup-model']);
  });

  it('passes abortSignal and aborts timed-out requests cleanly', async () => {
    let signalAborted = false;
    const mockAi: any = {
      models: {
        generateContent: ({ config }: { config: { abortSignal?: AbortSignal } }) =>
          new Promise((_, reject) => {
            config.abortSignal?.addEventListener('abort', () => {
              signalAborted = true;
              reject(new Error('aborted'));
            });
          }),
      },
    };

    const res = await runGeminiWithFallback(mockAi, {
      purpose: 'smart',
      contents: 'slow prompt',
      models: ['slow-model'],
      timeoutMs: 30,
    });

    expect(res).toBeNull();
    expect(signalAborted).toBe(true);
  });
});
