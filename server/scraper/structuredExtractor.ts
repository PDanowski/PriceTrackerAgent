import * as cheerio from 'cheerio';
import { StructuredExtractionResult } from './types';
import { parsePriceString } from './utils';
import {
  resolveUrl,
  extractMainProductImage,
  extractAdidasPrice,
  extractAmazonPrice,
  NOISE_CONTAINER_SELECTORS,
} from './cheerioExtractors';

/**
 * Fast Tier-1 Structured Data & Vendor DOM Extractor.
 * Extracts prices from JSON-LD Schema.org, OpenGraph, and specialized DOM nodes in <50ms.
 */
export function extractStructuredProductData(
  html: string,
  parsedUrl: URL,
  targetSku: string | null
): StructuredExtractionResult {
  let title = '';
  let price = 0;
  let currency = '';
  let inStock = true;
  let imageUrl = '';
  let confidence: 'high' | 'medium' | 'low' = 'low';

  if (!html || html.length < 50) {
    return { title, price, currency, inStock, imageUrl, confidence };
  }

  const isAmazon = parsedUrl.hostname.includes('amazon.');
  const $clean = cheerio.load(html);

  // Remove carousels and recommendations to avoid picking up related product prices
  $clean(NOISE_CONTAINER_SELECTORS).remove();
  $clean('.a-text-price, .a-text-strike, del, s, .strike, .old-price, .basisPrice, .original-price, [data-a-stripe], .listPrice, #listPrice, #priceblock_listprice, .was-price, .rrp-price').remove();

  // 1. Check embedded SKU JSON pattern (non-Amazon stores only; Amazon uses dedicated buybox extraction)
  if (targetSku && !isAmazon) {
    const skuRegex1 = new RegExp(`"${targetSku}"[\\s\\S]{1,600}?"(?:unit_sale_price|sale_price|salePrice|priceValue|price|amount)"\\s*:\\s*"?([\\d\\.\\,]+)"?`, 'i');
    const match1 = html.match(skuRegex1);
    if (match1 && match1[1]) {
      const val = parsePriceString(match1[1]);
      if (val > 0 && val < 500000) {
        price = val;
        confidence = 'high';
      }
    }
  }

  // 2. Parse JSON-LD Schema.org
  $clean('script[type="application/ld+json"]').each((_, el) => {
    try {
      const content = $clean(el).contents().text();
      if (!content) return;
      const json = JSON.parse(content);

      const processLdNode = (item: any) => {
        if (!item || typeof item !== 'object') return;

        if (item['@graph'] && Array.isArray(item['@graph'])) {
          item['@graph'].forEach(processLdNode);
        }

        const rawTypes = item['@type'];
        const types = Array.isArray(rawTypes) ? rawTypes : [rawTypes];
        if (types.some((t: any) => typeof t === 'string' && (t === 'Product' || t.includes('Product')))) {
          if (item.name && (!title || title.length < 3)) {
            title = item.name;
          }
          if (item.image && !imageUrl) {
            const rawImg = Array.isArray(item.image)
              ? item.image[0]
              : typeof item.image === 'object'
              ? item.image.url || item.image.contentUrl
              : item.image;
            imageUrl = resolveUrl(rawImg, parsedUrl.href);
          }
          const offers = item.offers;
          if (offers) {
            const offerList = Array.isArray(offers)
              ? offers
              : offers.offers && Array.isArray(offers.offers)
              ? offers.offers
              : [offers];

            let matchedOffer: any = null;
            if (targetSku) {
              matchedOffer = offerList.find((off: any) => {
                if (!off) return false;
                const offSku = String(off.sku || off.productID || off.identifier || off.mpn || off.url || '').toUpperCase();
                return offSku.includes(targetSku);
              });
            }

            const candidateOffers = matchedOffer ? [matchedOffer] : offerList;

            for (const offer of candidateOffers) {
              if (!offer) continue;
              const isAggregateWithoutSkuMatch = !matchedOffer && (offer['@type'] === 'AggregateOffer' || (offer.lowPrice !== undefined && offer.price === undefined));
              const rawPrice = offer.price ?? offer.priceAmount ?? (isAggregateWithoutSkuMatch ? null : offer.lowPrice) ?? offer.lowPrice ?? offer.highPrice;

              if (rawPrice !== undefined && rawPrice !== null && (!price || price === 0 || matchedOffer)) {
                const parsedP = parsePriceString(rawPrice);
                if (parsedP > 0) {
                  price = parsedP;
                  confidence = matchedOffer || candidateOffers.length === 1 ? 'high' : 'medium';
                }
              }
              if (offer.priceCurrency && !currency) {
                const pc = String(offer.priceCurrency).trim();
                currency = pc === 'PLN' ? 'zł' : pc === 'EUR' ? '€' : pc === 'USD' ? '$' : pc === 'GBP' ? '£' : pc;
              }
              if (offer.availability) {
                inStock = String(offer.availability).includes('InStock');
              }
            }
          }
        }
      };

      if (Array.isArray(json)) {
        json.forEach(processLdNode);
      } else {
        processLdNode(json);
      }
    } catch {}
  });

  // 3. Extract OpenGraph and Meta tags
  if (!title) {
    title =
      $clean('meta[property="og:title"]').attr('content') ||
      $clean('title').text().trim() ||
      '';
  }

  if (!currency) {
    const metaCurrency =
      $clean('meta[property="product:price:currency"]').attr('content') ||
      $clean('meta[property="og:price:currency"]').attr('content') ||
      $clean('meta[name="currency"]').attr('content') ||
      $clean('meta[itemprop="priceCurrency"]').attr('content');
    if (metaCurrency) {
      const mc = metaCurrency.trim();
      currency = mc === 'PLN' ? 'zł' : mc === 'EUR' ? '€' : mc === 'USD' ? '$' : mc === 'GBP' ? '£' : mc;
    }
  }

  if (!imageUrl) {
    imageUrl = extractMainProductImage($clean, parsedUrl.href);
  }

  // 4. Specialized store extractors (Amazon, Adidas, Ceneo)
  if (parsedUrl.hostname.includes('adidas.')) {
    const adzTitle = $clean('[data-auto-id="product-title"], h1.product-title, h1').first().text().trim();
    if (adzTitle && adzTitle.length > 2) title = adzTitle;
    const adzPrice = extractAdidasPrice($clean, html, targetSku);
    if (adzPrice > 0) {
      price = adzPrice;
      confidence = 'high';
    }
  }

  if (parsedUrl.hostname.includes('amazon.')) {
    const amzTitle = $clean('#productTitle, #title, h1').first().text().trim();
    if (amzTitle && amzTitle.length > 2) title = amzTitle;
    const amzPrice = extractAmazonPrice($clean, html);
    if (amzPrice > 0) {
      price = amzPrice;
      confidence = 'high';
      if (!currency) {
        const buyboxText = $clean('#corePriceDisplay_desktop_feature_div, #desktop_buybox, #buybox').text();
        if (buyboxText.includes('€') || /\bEUR\b/i.test(buyboxText)) currency = '€';
        else if (buyboxText.includes('zł') || /\bPLN\b/i.test(buyboxText)) currency = 'zł';
        else if (buyboxText.includes('£') || /\bGBP\b/i.test(buyboxText)) currency = '£';
        else if (buyboxText.includes('$') || /\bUSD\b/i.test(buyboxText)) currency = '$';
      }
    }
  }

  if (parsedUrl.hostname.includes('ceneo.pl')) {
    const dataPrice = $clean('.product-offer-summary__price [data-price], .price-format [data-price], [data-price]').first().attr('data-price');
    if (dataPrice) {
      const p = parseFloat(dataPrice);
      if (!isNaN(p) && p > 0) {
        price = p;
        confidence = 'high';
      }
    }
    if (!price || price === 0) {
      const valTxt = $clean('.price-format .value, .product-offer-summary__price .value').first().text().trim();
      const pennyTxt = $clean('.price-format .penny, .product-offer-summary__price .penny').first().text().trim();
      if (valTxt) {
        const raw = valTxt.replace(/\s+/g, '') + (pennyTxt ? '.' + pennyTxt.replace(',', '') : '');
        const p = parseFloat(raw.replace(',', '.'));
        if (!isNaN(p) && p > 0) {
          price = p;
          confidence = 'high';
        }
      }
    }
    const ogTitle = $clean('meta[property="og:title"]').attr('content') || $clean('h1.product-top__title, h1').first().text().trim();
    if (ogTitle) title = ogTitle.replace(/\s*-\s*Ceneo.*$/i, '').trim();
  }

  return { title, price, currency, inStock, imageUrl, confidence };
}
