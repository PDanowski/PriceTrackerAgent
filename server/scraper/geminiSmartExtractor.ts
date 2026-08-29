import { GoogleGenAI, Type } from '@google/genai';
import * as cheerio from 'cheerio';

export interface SmartExtractionResult {
  title?: string;
  price?: number;
  originalPrice?: number;
  currency?: string;
  inStock?: boolean;
  imageUrl?: string;
  promoCode?: string;
  dealInsight?: string;
}

/**
 * Intelligent page extractor using Gemini to disambiguate complex pricing:
 * - Differentiates real buying price from crossed-out list prices (MSRP)
 * - Detects active promo codes / coupon requirements (e.g. "Z kodem RABAT: 199 zł")
 * - Disregards installment plans ("10 x 49,99 zł") or accessory add-ons
 * - Extracts exact variant matching the URL SKU
 */
export async function runGeminiSmartExtraction(
  ai: GoogleGenAI,
  parsedUrl: URL,
  targetSku: string | null,
  html: string
): Promise<SmartExtractionResult> {
  if (!html || html.length < 15) return {};

  try {
    const $c = cheerio.load(html);
    // Strip irrelevant noisy elements
    $c('script:not([type="application/ld+json"]), style, noscript, svg, nav, footer, header, .cookie-banner, .advertisement, #comments, .comments, iframe').remove();

    // Extract focused product content
    const metaTitle = $c('meta[property="og:title"]').attr('content') || $c('title').text().trim();
    const metaPrice = $c('meta[property="product:price:amount"]').attr('content') || $c('meta[property="og:price:amount"]').attr('content') || '';
    const mainSectionText = $c('main, #main, #content, [data-component="pdp"], [data-auto-id="product-information"], .product-info, .pdp-main, body')
      .text()
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 3500);

    const prompt = `Analyze the e-commerce webpage data for the item at URL: "${parsedUrl.href}"${targetSku ? ` (Target SKU/Model: "${targetSku}")` : ''}.

Page Metadata:
- Page Title: "${metaTitle}"
${metaPrice ? `- Meta Tag Price: "${metaPrice}"` : ''}

Cleaned Webpage Text:
"""
${mainSectionText}
"""

CRITICAL EXTRACTION GUIDELINES:
1. "price": Identify the ACTUAL final purchasing price to pay right now (the checkout sale price for a single quantity).
   - If there is a promo discount with code (e.g. "Z kodem OKAZJA: 149 zł"), extract the discounted price (149.00).
   - NEVER extract monthly installment payments (e.g. "10 x 49 zł" or "raty 29,99 zł/mc") as the product price!
   - NEVER extract crossed-out regular/strikethrough MSRP prices as the current price.
   - For items with multiple options, choose the price for the specific variant/SKU matching the URL${targetSku ? ` (${targetSku})` : ''}.
2. "originalPrice": If the item is discounted from a previous higher price / MSRP, specify that original price number, otherwise null.
3. "promoCode": If a coupon or promo code is mentioned next to the price (e.g. "RABAT20", "BLACK"), extract the code string.
4. "currency": Extract the exact currency symbol or standard code (e.g. "zł", "PLN", "€", "$", "£", "CHF").
5. "inStock": true if available to add to cart/order, false if sold out / unavailable.
6. "title": Clean, official product title without website marketing suffixes (e.g. omit "- Sklep Internetowy", "| Darmowa Dostawa").
7. "dealInsight": Brief 1-sentence note if notable discount/promo is active (e.g. "Active promo code RABAT saves 30 zł").`;

    const schema = {
      type: Type.OBJECT,
      properties: {
        title: {
          type: Type.STRING,
          description: 'Official product name or title',
        },
        price: {
          type: Type.NUMBER,
          description: 'Final purchasing price numeric value for a single unit (e.g. 199.99)',
        },
        originalPrice: {
          type: Type.NUMBER,
          description: 'Original list price before discount, or 0 if not discounted',
        },
        currency: {
          type: Type.STRING,
          description: 'Currency symbol or code (e.g. zł, PLN, €, $, £, CHF)',
        },
        inStock: {
          type: Type.BOOLEAN,
          description: 'Availability status (true if available to purchase)',
        },
        promoCode: {
          type: Type.STRING,
          description: 'Active promo code or coupon string if required for the discounted price',
        },
        imageUrl: {
          type: Type.STRING,
          description: 'Direct image URL for product if found',
        },
        dealInsight: {
          type: Type.STRING,
          description: 'Short 1-sentence summary of discount or deal quality',
        },
      },
      required: ['title', 'price', 'currency', 'inStock'],
    };

    const modelsToTry = ['gemini-3.7-flash', 'gemini-3.1-flash-lite'];
    let textResp = '';

    for (const modelName of modelsToTry) {
      try {
        const timeoutPromise = new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error(`Gemini API request timeout for ${modelName}`)), 4500)
        );

        const apiPromise = ai.models.generateContent({
          model: modelName,
          contents: prompt,
          config: {
            responseMimeType: 'application/json',
            responseSchema: schema,
          },
        });

        const response = await Promise.race([apiPromise, timeoutPromise]);
        textResp = response.text?.trim() || '';
        if (textResp) break;
      } catch (err: any) {
        const msg = err?.message || String(err);
        if (msg.includes('503') || msg.includes('UNAVAILABLE') || msg.includes('429') || msg.includes('timeout') || msg.includes('NOT_FOUND')) {
          continue;
        }
        console.warn(`Gemini Smart Extractor note with ${modelName}:`, msg.slice(0, 120));
      }
    }

    if (textResp) {
      const parsed = JSON.parse(textResp);
      if (parsed && typeof parsed.price === 'number' && parsed.price > 0 && parsed.price < 500000) {
        return parsed;
      }
    }
  } catch (err: any) {
    console.warn('Gemini Smart Extraction error:', err?.message || err);
  }

  return {};
}
