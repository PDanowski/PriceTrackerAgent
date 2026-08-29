import { GoogleGenAI } from '@google/genai';
import { parsePriceString } from './utils';

export interface SearchGroundingResult {
  title?: string;
  price?: number;
  currency?: string;
  inStock?: boolean;
  sourceNote?: string;
}

/**
 * Uses Gemini with Google Search Grounding to find live pricing when a website
 * employs aggressive bot-detection (Cloudflare 403, Captcha, Access Denied).
 */
export async function runGeminiSearchGrounding(
  ai: GoogleGenAI,
  productQuery: string,
  targetDomain: string,
  sku: string | null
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

    const modelsToTry = ['gemini-3.7-flash', 'gemini-3.1-flash-lite'];
    let rawText = '';

    for (const modelName of modelsToTry) {
      try {
        const timeoutPromise = new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error('Search grounding request timeout')), 5000)
        );

        const apiPromise = ai.models.generateContent({
          model: modelName,
          contents: prompt,
          config: {
            tools: [{ googleSearch: {} }],
          },
        });

        const response = await Promise.race([apiPromise, timeoutPromise]);
        rawText = response.text?.trim() || '';
        if (rawText) break;
      } catch (err: any) {
        const msg = err?.message || String(err);
        if (msg.includes('503') || msg.includes('UNAVAILABLE') || msg.includes('429') || msg.includes('timeout')) {
          continue;
        }
        console.warn(`Gemini Search Grounding note (${modelName}):`, msg.slice(0, 100));
      }
    }

    if (!rawText) return null;

    // Parse JSON block from model response
    const jsonMatch = rawText.match(/\{[\s\S]*\}/);
    if (jsonMatch) {
      const parsed = JSON.parse(jsonMatch[0]);
      const priceNum = typeof parsed.price === 'number' ? parsed.price : parsePriceString(parsed.price);

      if (priceNum > 0 && priceNum < 500000) {
        let currency = parsed.currency ? String(parsed.currency).trim() : 'zł';
        if (currency === 'PLN') currency = 'zł';
        else if (currency === 'EUR') currency = '€';
        else if (currency === 'USD') currency = '$';

        return {
          title: parsed.title,
          price: priceNum,
          currency,
          inStock: typeof parsed.inStock === 'boolean' ? parsed.inStock : true,
          sourceNote: parsed.foundStore ? `Retrieved via Google Search Grounding from ${parsed.foundStore}` : undefined,
        };
      }
    }
  } catch (err: any) {
    console.warn('Gemini Search Grounding extraction error:', err?.message || err);
  }

  return null;
}
