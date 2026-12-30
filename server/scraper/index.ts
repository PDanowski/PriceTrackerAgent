import { searchCeneoFallback } from '../ceneo';
import { ScrapeResult } from './types';
import {
  getGeminiClient,
  parsePriceString,
  extractSkuFromUrl,
  cleanTitleFromUrl,
  getRandomHeaders,
} from './utils';
import { extractStructuredProductData } from './structuredExtractor';
import { runGeminiSmartExtraction } from './geminiSmartExtractor';
import { runGeminiSearchGrounding } from './geminiSearchGrounding';
import { disambiguateCeneoCandidates } from './ceneoDisambiguator';
import { extractMainProductImage, NOISE_CONTAINER_SELECTORS } from './cheerioExtractors';
import {
  extractAmazonLanguagePath,
  inferAmazonDeliveryTarget,
  shouldRefreshAmazonDeliveryLocation,
  refetchAmazonWithDeliveryTarget,
} from './amazonSession';
import * as cheerio from 'cheerio';

export { getGeminiClient, parsePriceString, extractSkuFromUrl, cleanTitleFromUrl };

/**
 * Main Product Scraping Engine using an Optimal Hybrid Pipeline:
 * Tier 1: Fast Instant Structured Data (JSON-LD / Schema.org / Vendor DOM) - sub-50ms
 * Tier 2: Gemini Smart Extractor (Promo codes, coupons, true checkout price, installment filtering)
 * Tier 3: Bot Protection Bypass (Gemini Google Search Grounding & Ceneo Fallback)
 * Tier 4: Polish/EU Currency & Clean Normalization
 */
export async function scrapeProductDetails(url: string): Promise<ScrapeResult> {
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(url);
  } catch {
    throw new Error('Invalid URL format');
  }

  let targetFetchUrl = url;
  const isAmazon = parsedUrl.hostname.includes('amazon.');
  const amazonAsin = extractSkuFromUrl(url);
  if (isAmazon && amazonAsin) {
    const langPath = extractAmazonLanguagePath(url) || '';
    targetFetchUrl = `https://${parsedUrl.hostname}${langPath}/dp/${amazonAsin}`;
  }

  let html = '';
  let initialResp: Response | null = null;
  let usedHeaders: Record<string, string> = {};
  let fetchError = '';
  let isAccessDeniedOrBlocked = false;

  const MAX_RETRIES = 3;
  for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {
    try {
      if (attempt > 0) {
        const backoffMs = Math.pow(2, attempt) * 400 + Math.floor(Math.random() * 300);
        await new Promise((r) => setTimeout(r, backoffMs));
      }

      const headers = getRandomHeaders(attempt, parsedUrl, isAmazon);
      const response = await fetch(targetFetchUrl, {
        headers,
        redirect: 'follow',
      });

      if (response.status === 403 || response.status === 401 || response.status === 429 || response.status === 503) {
        isAccessDeniedOrBlocked = true;
        fetchError = `HTTP ${response.status} Access Denied / Anti-bot`;
        continue;
      }

      if (response.ok) {
        const fetchedHtml = await response.text();
        const lowerHtml = fetchedHtml.toLowerCase();
        const isBotCheckPage =
          fetchedHtml.length < 500 ||
          lowerHtml.includes('<title>just a moment...</title>') ||
          lowerHtml.includes('<title>attention required!') ||
          lowerHtml.includes('<title>access denied</title>') ||
          lowerHtml.includes('<title>robot check</title>') ||
          (fetchedHtml.length < 15000 &&
            (lowerHtml.includes('cf-browser-verification') ||
             lowerHtml.includes('cf-challenge') ||
             lowerHtml.includes('cdn-cgi/challenge-platform') ||
             lowerHtml.includes('__cf_chl_opt') ||
             lowerHtml.includes('g-recaptcha') ||
             lowerHtml.includes('captcha') ||
             lowerHtml.includes('enable javascript')));

        if (isBotCheckPage) {
          isAccessDeniedOrBlocked = true;
          fetchError = 'Bot detection / Captcha page returned';
          continue;
        }

        html = fetchedHtml;
        initialResp = response;
        usedHeaders = headers;
        fetchError = '';
        isAccessDeniedOrBlocked = false;
        break;
      } else {
        fetchError = `HTTP status ${response.status}`;
      }
    } catch (err: any) {
      fetchError = err.message || 'Network fetch failed';
    }
  }

  let scrapedTitle = '';
  let scrapedPrice = 0;
  let scrapedCurrency = '';
  let scrapedInStock = true;
  let scrapedImage = '';
  let promoCode: string | undefined;
  let originalPrice: number | undefined;
  let dealInsight: string | undefined;
  let citations: ScrapeResult['citations'];
  let extractionMethod: ScrapeResult['extractionMethod'] = 'cheerio_dom';

  const targetSku = extractSkuFromUrl(targetFetchUrl);
  const ai = getGeminiClient();

  // ==========================================
  // TIER 1: Instant Structured & Vendor DOM
  // ==========================================
  if (html) {
    let tier1 = extractStructuredProductData(html, parsedUrl, targetSku);

    // On cross-border Amazon URLs (e.g. amazon.de/-/pl/) or geo-blocked buyboxes (server in Belgium),
    // switch the delivery country via Amazon's glow API so VAT and availability match the user's region.
    if (isAmazon && initialResp) {
      const deliveryTarget = inferAmazonDeliveryTarget(parsedUrl);
      if (deliveryTarget && shouldRefreshAmazonDeliveryLocation(html, deliveryTarget, tier1.price > 0)) {
        const refreshedHtml = await refetchAmazonWithDeliveryTarget(
          targetFetchUrl,
          html,
          initialResp,
          usedHeaders,
          deliveryTarget
        );
        if (refreshedHtml) {
          html = refreshedHtml;
          tier1 = extractStructuredProductData(html, parsedUrl, targetSku);
        }
      }
    }

    if (tier1.title) scrapedTitle = tier1.title;
    if (tier1.imageUrl) scrapedImage = tier1.imageUrl;
    if (tier1.currency) scrapedCurrency = tier1.currency;
    scrapedInStock = tier1.inStock;

    if (tier1.confidence === 'high' && tier1.price > 0) {
      scrapedPrice = tier1.price;
      extractionMethod = 'structured_data';
    }
  }

  // ==========================================
  // TIER 2: Gemini Smart Extractor (Promo & Context)
  // ==========================================
  // Use Gemini Smart Extractor if price is missing or if we need disambiguation
  if (html && (!scrapedPrice || scrapedPrice === 0) && ai && !isAmazon) {
    const smartRes = await runGeminiSmartExtraction(ai, parsedUrl, targetSku, html);
    if (smartRes.price && smartRes.price > 0) {
      scrapedPrice = smartRes.price;
      extractionMethod = 'gemini_smart';
      if (smartRes.title) scrapedTitle = smartRes.title;
      if (smartRes.currency) scrapedCurrency = smartRes.currency;
      if (typeof smartRes.inStock === 'boolean') scrapedInStock = smartRes.inStock;
      if (smartRes.imageUrl && !scrapedImage) scrapedImage = smartRes.imageUrl;
      if (smartRes.promoCode) promoCode = smartRes.promoCode;
      if (smartRes.originalPrice) originalPrice = smartRes.originalPrice;
      if (smartRes.dealInsight) dealInsight = smartRes.dealInsight;
    }
  }

  // Fallback fast Cheerio selectors if Gemini didn't find price but HTML exists (skip Amazon to avoid carousel prices)
  if (html && (!scrapedPrice || scrapedPrice === 0) && !isAmazon) {
    const $c = cheerio.load(html);
    $c(NOISE_CONTAINER_SELECTORS).remove();
    const priceTextSelectors = [
      '.priceToPay .a-offscreen',
      '#priceblock_ourprice',
      '#priceblock_dealprice',
      '[itemprop="price"]',
      '[data-price-amount]',
      '[data-price-type="finalPrice"]',
      '.price-box .price',
      '.cena_brutto',
      '.cena-main',
      '.product_price',
      '.product-price-primary',
      '#price',
      '.price',
      '.cena',
    ];
    for (const sel of priceTextSelectors) {
      const txt = $c(sel).first().text().trim();
      if (txt) {
        const match = txt.match(/(\d[\d\s\.]*[\,\.]\d{2}|\d[\d\s]*)/);
        if (match && match[1]) {
          const parsedVal = parsePriceString(match[1]);
          if (parsedVal > 0 && parsedVal < 500000) {
            scrapedPrice = parsedVal;
            extractionMethod = 'cheerio_dom';
            break;
          }
        }
      }
    }
  }

  // Set default currency if not found yet
  if (!scrapedCurrency) {
    const hostname = parsedUrl.hostname.toLowerCase();
    if (hostname.endsWith('.pl')) {
      scrapedCurrency = 'zł';
    } else if (hostname.endsWith('.de') || hostname.endsWith('.fr') || hostname.endsWith('.es') || hostname.endsWith('.it')) {
      scrapedCurrency = '€';
    } else if (hostname.endsWith('.uk') || hostname.endsWith('.co.uk')) {
      scrapedCurrency = '£';
    } else {
      scrapedCurrency = 'zł';
    }
  }

  const isCeneoUrl = parsedUrl.hostname.includes('ceneo.pl');
  const isAllegroUrl = parsedUrl.hostname.includes('allegro.pl');
  const isAmazonUrl = parsedUrl.hostname.includes('amazon.');

  if (!scrapedTitle || scrapedTitle.length < 3 || scrapedTitle.includes('403') || scrapedTitle.includes('Cloudflare') || scrapedTitle === 'allegro.pl' || scrapedTitle === 'amazon.pl') {
    scrapedTitle = cleanTitleFromUrl(parsedUrl.href);
  }

  if (scrapedTitle && (scrapedTitle.toLowerCase().includes('amazon.') || scrapedTitle.startsWith('Amazon'))) {
    scrapedTitle = scrapedTitle
      .replace(/^Amazon\.[a-z\.]+\s*:\s*/i, '')
      .replace(/^Amazon\s*:\s*/i, '')
      .replace(/\s*:\s*Amazon\.[a-z\.]+\s*:\s*.*$/i, '')
      .replace(/\s*:\s*Amazon\.[a-z\.]+/i, '')
      .replace(/\s*:\s*Amazon$/i, '')
      .replace(/\s*:\s*(Elektronika|Electronics|Dom|Kuchnia|Sklep|Książki)\s*$/i, '')
      .trim();
  }

  if (scrapedTitle && (scrapedTitle.includes('| adidas') || scrapedTitle.includes('- adidas') || scrapedTitle.includes('adidas Poland') || scrapedTitle.includes('adidas PL'))) {
    scrapedTitle = scrapedTitle
      .replace(/\s*\|\s*adidas.*$/i, '')
      .replace(/\s*-\s*adidas.*$/i, '')
      .replace(/^adidas\s+/i, '')
      .trim();
  }

  if (targetSku && scrapedTitle && !scrapedTitle.toUpperCase().includes(targetSku)) {
    scrapedTitle = `${scrapedTitle} ${targetSku}`;
  }

  // ==========================================
  // TIER 3: Bot Protection Bypass & Alternative Sources
  // ==========================================
  const isBotBlocked = isAccessDeniedOrBlocked || !!fetchError || !html || html.length < 500;
  let fetchedFromCeneo = false;
  const finalTrackedUrl = parsedUrl.href;

  const needsPriceFallback = !scrapedPrice || scrapedPrice === 0;

  // 3a. Try Gemini with Google Search Grounding for blocked stores
  if (needsPriceFallback && isBotBlocked && ai) {
    const groundedResult = await runGeminiSearchGrounding(ai, scrapedTitle, parsedUrl.hostname, targetSku);
    if (groundedResult && groundedResult.price && groundedResult.price > 0) {
      scrapedPrice = groundedResult.price;
      extractionMethod = 'gemini_search_grounding';
      if (groundedResult.title && groundedResult.title.length > 4) scrapedTitle = groundedResult.title;
      if (groundedResult.currency) scrapedCurrency = groundedResult.currency;
      scrapedInStock = groundedResult.inStock ?? true;
      dealInsight = groundedResult.sourceNote;
      citations = groundedResult.citations;
    }
  }

  // 3b. Ceneo Comparator Fallback
  const stillNeedsPrice = !scrapedPrice || scrapedPrice === 0;
  const isPolishDomain = parsedUrl.hostname.endsWith('.pl') || parsedUrl.hostname.includes('ceneo.') || scrapedCurrency === 'zł' || scrapedCurrency === 'PLN';

  if (stillNeedsPrice && isPolishDomain && (isAllegroUrl || isAmazonUrl || isBotBlocked || !isCeneoUrl)) {
    const ceneoOptions = ai
      ? {
          disambiguate: (query: string, candidates: Array<{ price: number; title?: string; ceneoUrl?: string; score?: number }>) =>
            disambiguateCeneoCandidates(ai, scrapedTitle || query, targetSku, candidates),
        }
      : undefined;

    let ceneoResult = await searchCeneoFallback(scrapedTitle, ceneoOptions);

    if (!ceneoResult || !ceneoResult.price || ceneoResult.price === 0) {
      const simplifiedTitle = scrapedTitle.replace(/[^\w\s\u00C0-\u024F]/gi, ' ').split(/\s+/).filter((w) => w.length > 1).slice(0, 4).join(' ');
      if (simplifiedTitle && simplifiedTitle.length > 3) {
        await new Promise((resolve) => setTimeout(resolve, 300));
        const retryResult = await searchCeneoFallback(simplifiedTitle, ceneoOptions);
        if (retryResult && retryResult.price > 0) {
          ceneoResult = retryResult;
        }
      }
    }

    if (ceneoResult && ceneoResult.price && ceneoResult.price > 0) {
      scrapedPrice = ceneoResult.price;
      fetchedFromCeneo = true;
      extractionMethod = 'ceneo_comparator';
      if (!scrapedCurrency) scrapedCurrency = 'zł';

      const isBadTitle = ceneoResult.title && /pepper|kod rabatowy|kupon|zniżk|okazj|rabat|promocj/i.test(ceneoResult.title);
      if (ceneoResult.title && ceneoResult.title.length > 5 && !isBadTitle) {
        if (!scrapedTitle || scrapedTitle.length < 5 || scrapedTitle === 'allegro.pl' || scrapedTitle === 'amazon.pl') {
          scrapedTitle = ceneoResult.title;
        }
      }
    }
  }

  // Fallback image extraction
  if (!scrapedImage && html) {
    const $c = cheerio.load(html);
    scrapedImage = extractMainProductImage($c, parsedUrl.href);
  }

  const needsManualPrice = !scrapedPrice || scrapedPrice === 0;

  // ==========================================
  // TIER 4: Warnings & User Notices
  // ==========================================
  let scrapeWarning: string | undefined;
  if (promoCode) {
    scrapeWarning = `Applied active promo code "${promoCode}". Current discount price: ${scrapedPrice.toFixed(2)} ${scrapedCurrency}`;
  } else if (extractionMethod === 'gemini_search_grounding') {
    scrapeWarning = `Store anti-bot protected. Live price verified via Google Search Grounding (${scrapedPrice.toFixed(2)} ${scrapedCurrency}).`;
  } else if (fetchedFromCeneo && !isCeneoUrl) {
    scrapeWarning = `Could not directly read price from store page. Retrieved estimated price (${scrapedPrice.toFixed(2)} ${scrapedCurrency || 'zł'}) from Ceneo for "${scrapedTitle}". Product URL remains original.`;
  } else if (needsManualPrice) {
    scrapeWarning = isAllegroUrl
      ? 'Allegro uses anti-bot protection and Ceneo did not return prices. Please enter price manually.'
      : isAmazonUrl
      ? 'Amazon page required anti-bot verification. Please check and enter price manually.'
      : 'Could not automatically read price from this page. Please check and enter price manually.';
  }

  return {
    title: scrapedTitle,
    price: scrapedPrice,
    currency: scrapedCurrency,
    inStock: scrapedInStock,
    imageUrl: scrapedImage,
    url: finalTrackedUrl,
    fetchedAt: new Date().toISOString(),
    needsManualPrice,
    scrapeWarning,
    fetchedFromCeneo,
    overrodeUrlToCeneo: false,
    extractionMethod,
    promoCode,
    originalPrice,
    dealInsight,
    citations,
  };
}
