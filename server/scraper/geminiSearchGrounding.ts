import { GoogleGenAI, GenerateContentResponse } from '@google/genai';
import { parsePriceString } from './utils';
import { parseGeminiJson, runGeminiWithFallback } from './geminiRunner';

export interface GroundingCitation {
  uri: string;
  title?: string;
}

export interface SearchGroundingResult {
  title?: string;
  price?: number;
  currency?: string;
  inStock?: boolean;
  sourceNote?: string;
  citations?: GroundingCitation[];
  hasVerifiedCitation?: boolean;
}

/**
 * Extracts verified web citation URLs from Gemini's groundingMetadata chunks.
 */
export function extractGroundingCitations(response?: GenerateContentResponse | null): GroundingCitation[] {
  const chunks = response?.candidates?.[0]?.groundingMetadata?.groundingChunks;
  if (!Array.isArray(chunks)) return [];

  const seen = new Set<string>();
  const citations: GroundingCitation[] = [];
  for (const chunk of chunks) {
    const uri = chunk?.web?.uri;
    if (uri && !seen.has(uri)) {
      seen.add(uri);
      citations.push({
        uri,
        title: chunk?.web?.title || undefined,
      });
    }
  }
  return citations;
}

/**
 * Uses Gemini with Google Search Grounding to find live pricing when a website
 * employs aggressive bot-detection (Cloudflare 403, Captcha, Access Denied).
 * Verifies citations returned in groundingMetadata to reject ungrounded guesses.
 */
export async function runGeminiSearchGrounding(
  ai: GoogleGenAI,
  productQuery: string,
  targetDomain: string,
  sku: string | null,
  parentSignal?: AbortSignal
): Promise<SearchGroundingResult | null> {
  try {
    const searchQuery = [
      productQuery,
      sku ? `SKU ${sku}` : '',
      `cena ${targetDomain}`,
    ]
      .filter(Boolean)
      .join(' ');

    const prompt = `Search the web for the current live price of this e-commerce product:
Search Query: "${searchQuery}"
Store/Domain: "${targetDomain}"
Product SKU / Article code: "${sku || 'N/A'}"

Find the current purchasing price in the target store or major comparable Polish/European retailers.
Respond ONLY with a JSON object in this exact format:
{
  "title": "<exact product model name>",
  "price": <numeric price, e.g. 149.99>,
  "currency": "<currency symbol, e.g. zł, €, $>",
  "inStock": <true or false>,
  "foundStore": "<name of store where price was found>"
}`;

    const run = await runGeminiWithFallback(ai, {
      purpose: 'search',
      contents: prompt,
      config: {
        tools: [{ googleSearch: {} }],
      },
      parentSignal,
    });

    if (!run) return null;

    const citations = extractGroundingCitations(run.response);
    const hasGroundingMetadata = Boolean(run.response?.candidates?.[0]?.groundingMetadata);
    // Reject explicitly ungrounded results when groundingMetadata is present with zero citations
    if (hasGroundingMetadata && citations.length === 0) {
      return null;
    }

    const parsed = parseGeminiJson<Record<string, any>>(run.text);
    if (!parsed) return null;

    const priceNum = typeof parsed.price === 'number' ? parsed.price : parsePriceString(parsed.price);
    if (!(priceNum > 0 && priceNum < 500000)) return null;

    let currency = parsed.currency ? String(parsed.currency).trim() : 'zł';
    if (currency === 'PLN') currency = 'zł';
    else if (currency === 'EUR') currency = '€';
    else if (currency === 'USD') currency = '$';
    else if (currency === 'GBP') currency = '£';

    const storeLabel = parsed.foundStore || citations[0]?.title || targetDomain;
    return {
      title: parsed.title,
      price: priceNum,
      currency,
      inStock: typeof parsed.inStock === 'boolean' ? parsed.inStock : true,
      citations,
      hasVerifiedCitation: citations.length > 0,
      sourceNote: storeLabel ? `Retrieved via Google Search Grounding from ${storeLabel}` : undefined,
    };
  } catch (err: any) {
    console.warn('Gemini Search Grounding extraction error:', err?.message || err);
  }

  return null;
}
