import { GoogleGenAI } from '@google/genai';
import { runGeminiSmartExtraction, SmartExtractionResult } from './geminiSmartExtractor';
import { runGeminiSearchGrounding, SearchGroundingResult } from './geminiSearchGrounding';

export {
  runGeminiSmartExtraction,
  runGeminiSearchGrounding,
};
export type { SmartExtractionResult, SearchGroundingResult };

/**
 * Backward-compatible helper for running Gemini fallback
 */
export async function runGeminiScrapeFallback(
  ai: GoogleGenAI,
  parsedUrl: URL,
  targetSku: string | null,
  html: string
): Promise<{
  title?: string;
  price?: number;
  currency?: string;
  inStock?: boolean;
  imageUrl?: string;
}> {
  return runGeminiSmartExtraction(ai, parsedUrl, targetSku, html);
}
