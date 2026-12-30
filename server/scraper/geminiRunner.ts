import { GoogleGenAI, GenerateContentConfig, GenerateContentResponse } from '@google/genai';

export type GeminiTaskPurpose = 'smart' | 'search' | 'disambiguate';

export interface GeminiRunResult {
  text: string;
  model: string;
  response: GenerateContentResponse;
}

export interface GeminiRunOptions {
  purpose: GeminiTaskPurpose;
  contents: string;
  config?: Omit<GenerateContentConfig, 'abortSignal'>;
  timeoutMs?: number;
  models?: string[];
  parentSignal?: AbortSignal;
}

const DEFAULT_MODELS: Record<GeminiTaskPurpose, string[]> = {
  smart: ['gemini-3.7-flash', 'gemini-3.1-flash-lite'],
  search: ['gemini-3.7-flash', 'gemini-3.1-flash-lite'],
  disambiguate: ['gemini-3.1-flash-lite', 'gemini-3.7-flash'],
};

const DEFAULT_TIMEOUT_MS: Record<GeminiTaskPurpose, number> = {
  smart: 5500,
  search: 8500,
  disambiguate: 4500,
};

// Lightweight per-model circuit-breaker cooldowns for 429/503 transient errors
const modelCooldownUntil = new Map<string, number>();
const modelFailureCount = new Map<string, number>();

const BASE_COOLDOWN_MS = 15_000;
const MAX_COOLDOWN_MS = 120_000;

export function resetGeminiCooldowns(): void {
  modelCooldownUntil.clear();
  modelFailureCount.clear();
}

export function isModelCoolingDown(modelName: string, now = Date.now()): boolean {
  const until = modelCooldownUntil.get(modelName) ?? 0;
  return now < until;
}

export function recordModelFailure(modelName: string, errorMessage: string, now = Date.now()): void {
  const isTransient = /429|RESOURCE_EXHAUSTED|quota|503|UNAVAILABLE|high demand/i.test(errorMessage);
  if (!isTransient) return;

  const nextFailures = (modelFailureCount.get(modelName) ?? 0) + 1;
  modelFailureCount.set(modelName, nextFailures);
  const cooldownMs = Math.min(MAX_COOLDOWN_MS, BASE_COOLDOWN_MS * Math.pow(2, nextFailures - 1));
  modelCooldownUntil.set(modelName, now + cooldownMs);
}

export function recordModelSuccess(modelName: string): void {
  modelFailureCount.delete(modelName);
  modelCooldownUntil.delete(modelName);
}

export function getGeminiModels(purpose: GeminiTaskPurpose): string[] {
  const envKey =
    purpose === 'search'
      ? process.env.GEMINI_GROUNDING_MODELS
      : purpose === 'disambiguate'
      ? process.env.GEMINI_DISAMBIGUATE_MODELS
      : process.env.GEMINI_SMART_MODELS;

  if (envKey && envKey.trim()) {
    const parsed = envKey.split(',').map((m) => m.trim()).filter(Boolean);
    if (parsed.length > 0) return parsed;
  }

  return [...DEFAULT_MODELS[purpose]];
}

export function getGeminiTimeoutMs(purpose: GeminiTaskPurpose): number {
  const envKey =
    purpose === 'search'
      ? process.env.GEMINI_GROUNDING_TIMEOUT_MS
      : process.env.GEMINI_TIMEOUT_MS;
  const parsed = envKey ? parseInt(envKey, 10) : NaN;
  if (!isNaN(parsed) && parsed >= 1000 && parsed <= 60000) return parsed;
  return DEFAULT_TIMEOUT_MS[purpose];
}

/**
 * Safely parses a JSON object from Gemini output, tolerating optional markdown code fences or prose.
 */
export function parseGeminiJson<T = Record<string, any>>(rawText: string): T | null {
  if (!rawText) return null;
  const trimmed = rawText.trim();
  const unfenced = trimmed
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

  try {
    return JSON.parse(unfenced) as T;
  } catch {
    const jsonMatch = unfenced.match(/\{[\s\S]*\}/);
    if (!jsonMatch) return null;
    try {
      return JSON.parse(jsonMatch[0]) as T;
    } catch {
      return null;
    }
  }
}

/**
 * Shared Gemini execution helper with:
 * - Env-configurable model fallback chain
 * - Real AbortController cancellation (no dangling timed-out requests)
 * - Transient 429/503 cooldown circuit breaker
 */
export async function runGeminiWithFallback(
  ai: GoogleGenAI,
  options: GeminiRunOptions
): Promise<GeminiRunResult | null> {
  const models = options.models?.length ? options.models : getGeminiModels(options.purpose);
  const timeoutMs = options.timeoutMs ?? getGeminiTimeoutMs(options.purpose);

  // If every model is cooling down, still try the first one as a half-open probe
  const availableModels = models.filter((m) => !isModelCoolingDown(m));
  const candidateModels = availableModels.length > 0 ? availableModels : [models[0]];

  for (const modelName of candidateModels) {
    if (options.parentSignal?.aborted) return null;

    const controller = new AbortController();
    const onParentAbort = () => controller.abort();
    options.parentSignal?.addEventListener('abort', onParentAbort, { once: true });
    const timer = setTimeout(() => controller.abort(new Error(`Gemini timeout after ${timeoutMs}ms`)), timeoutMs);

    try {
      const response = await ai.models.generateContent({
        model: modelName,
        contents: options.contents,
        config: {
          ...(options.config || {}),
          abortSignal: controller.signal,
        },
      });

      const text = response?.text?.trim() || '';
      if (text) {
        recordModelSuccess(modelName);
        return { text, model: modelName, response };
      }
    } catch (err: any) {
      const msg = err?.message || String(err);
      recordModelFailure(modelName, msg);
      if (!/503|UNAVAILABLE|429|RESOURCE_EXHAUSTED|quota|timeout|abort|NOT_FOUND/i.test(msg)) {
        console.warn(`Gemini [${options.purpose}] note (${modelName}):`, msg.slice(0, 120));
      }
    } finally {
      clearTimeout(timer);
      options.parentSignal?.removeEventListener('abort', onParentAbort);
    }
  }

  return null;
}
