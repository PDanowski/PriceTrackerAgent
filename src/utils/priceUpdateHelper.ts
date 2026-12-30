import { recordDailyLowestPrice, getPreviousDayPrice } from './priceTrackerUtils';

export type PriceExtractionMethod =
  | 'structured_data'
  | 'gemini_smart'
  | 'gemini_search_grounding'
  | 'ceneo_comparator'
  | 'cheerio_dom';

export interface PriceCitation {
  uri: string;
  title?: string;
}

export interface PriceHistoryEntry {
  timestamp: string;
  price: number;
}

export interface EmailAlertSettingsLike {
  enabled?: boolean;
  recipientEmail?: string;
  alertOnPriceDrop?: boolean;
  alertOnlyOnTargetHit?: boolean;
  minDropPercent?: number;
}

export interface TrackedProductLike {
  id: string;
  title: string;
  url: string;
  currentPrice: number;
  previousPrice: number | null;
  lowestPrice: number;
  highestPrice?: number;
  currency: string;
  inStock: boolean;
  imageUrl?: string;
  targetPrice?: number;
  lastChecked: string | null;
  needsManualPrice?: boolean;
  scrapeWarning?: string;
  priceHistory: PriceHistoryEntry[];
  extractionMethod?: PriceExtractionMethod;
  promoCode?: string;
  originalPrice?: number;
  dealInsight?: string;
  priceAnomalyWarning?: string;
  citations?: PriceCitation[];
  status?: 'active' | 'checking' | 'error' | 'alert';
}

export interface ScrapedPricePayload {
  url?: string;
  title?: string;
  price?: number;
  currency?: string;
  inStock?: boolean;
  imageUrl?: string;
  needsManualPrice?: boolean;
  scrapeWarning?: string;
  fetchedFromCeneo?: boolean;
  extractionMethod?: PriceExtractionMethod;
  promoCode?: string;
  originalPrice?: number;
  dealInsight?: string;
  citations?: PriceCitation[];
  priceAnomalyWarning?: string;
}

export interface PriceAnomalyResult {
  isAnomaly: boolean;
  ratio: number;
  referencePrice: number | null;
  warning?: string;
}

export interface PriceDropAlertItem {
  title: string;
  oldPrice: number;
  newPrice: number;
  currency: string;
  url: string;
}

const ANOMALY_DROP_RATIO = 0.2;
const ANOMALY_SPIKE_RATIO = 5.0;

function computeMedian(values: number[]): number | null {
  const valid = values.filter((v) => Number.isFinite(v) && v > 0).sort((a, b) => a - b);
  if (valid.length === 0) return null;
  const mid = Math.floor(valid.length / 2);
  return valid.length % 2 === 0 ? (valid[mid - 1] + valid[mid]) / 2 : valid[mid];
}

/**
 * Flags extreme price swings (>5x or <0.2x) against historical median or current price
 * so transient scraper misreads do not corrupt lowestPrice or trigger false drop alerts.
 */
export function detectPriceAnomaly(
  currentPrice: number,
  newPrice: number,
  priceHistory: PriceHistoryEntry[] = []
): PriceAnomalyResult {
  if (!(newPrice > 0)) {
    return { isAnomaly: false, ratio: 1, referencePrice: null };
  }

  const historyPrices = priceHistory.map((h) => h.price).filter((p) => Number.isFinite(p) && p > 0);
  const referencePrice =
    historyPrices.length >= 2
      ? computeMedian(historyPrices)
      : currentPrice > 0
      ? currentPrice
      : historyPrices[0] ?? null;

  if (!referencePrice || referencePrice <= 0) {
    return { isAnomaly: false, ratio: 1, referencePrice: null };
  }

  const ratio = newPrice / referencePrice;
  if (ratio < ANOMALY_DROP_RATIO) {
    return {
      isAnomaly: true,
      ratio,
      referencePrice,
      warning: `Unusual price drop detected (${newPrice.toFixed(2)} vs typical ${referencePrice.toFixed(2)}). Lowest price and alerts were paused—please verify.`,
    };
  }
  if (ratio > ANOMALY_SPIKE_RATIO) {
    return {
      isAnomaly: true,
      ratio,
      referencePrice,
      warning: `Unusual price spike detected (${newPrice.toFixed(2)} vs typical ${referencePrice.toFixed(2)}). Please verify this listing.`,
    };
  }

  return { isAnomaly: false, ratio, referencePrice };
}

export function shouldSendPriceDropAlert(
  product: Pick<TrackedProductLike, 'targetPrice'>,
  prevPrice: number | null,
  newPrice: number,
  emailSettings?: EmailAlertSettingsLike | null,
  isAnomaly = false
): boolean {
  if (isAnomaly) return false;
  if (!emailSettings?.enabled || !emailSettings?.recipientEmail) return false;
  if (!(newPrice > 0) || prevPrice === null || !(prevPrice > 0)) return false;

  const dropPercent = ((prevPrice - newPrice) / prevPrice) * 100;
  const minDropReq = emailSettings.minDropPercent || 5;
  const qualifiesDrop = newPrice < prevPrice && dropPercent >= minDropReq;
  const qualifiesTarget = typeof product.targetPrice === 'number' && product.targetPrice > 0 && newPrice <= product.targetPrice;

  if (emailSettings.alertOnlyOnTargetHit) {
    return qualifiesTarget;
  }
  if (emailSettings.alertOnPriceDrop) {
    return qualifiesDrop || qualifiesTarget;
  }
  return false;
}

export function applyScrapedProductUpdate<T extends TrackedProductLike>(
  product: T,
  scraped: ScrapedPricePayload,
  emailSettings?: EmailAlertSettingsLike | null,
  nowIso = new Date().toISOString()
): {
  updated: T;
  succeeded: boolean;
  anomaly: PriceAnomalyResult;
  alertItem: PriceDropAlertItem | null;
} {
  if (!scraped.price || scraped.price <= 0) {
    return {
      updated: {
        ...product,
        scrapeWarning: scraped.scrapeWarning || 'Failed to read price',
        ...(product.status !== undefined ? { status: 'error' as const } : {}),
      },
      succeeded: false,
      anomaly: { isAnomaly: false, ratio: 1, referencePrice: null },
      alertItem: null,
    };
  }

  const currentP = scraped.price;
  const anomaly = detectPriceAnomaly(product.currentPrice, currentP, product.priceHistory || []);
  const combinedWarning = scraped.priceAnomalyWarning || anomaly.warning || scraped.scrapeWarning;

  const baseHistory = product.priceHistory || [];
  const newHistory = anomaly.isAnomaly ? baseHistory : recordDailyLowestPrice(baseHistory, currentP);
  const prevP = getPreviousDayPrice(newHistory, nowIso) ?? product.previousPrice;

  const lowestP = anomaly.isAnomaly
    ? product.lowestPrice || currentP
    : Math.min(product.lowestPrice || currentP, currentP);
  const highestP = anomaly.isAnomaly
    ? product.highestPrice || currentP
    : Math.max(product.highestPrice || currentP, currentP);

  const currency = scraped.currency || product.currency || 'zł';
  const title = scraped.title || product.title;
  const url = scraped.url || product.url;

  const alertTriggered = shouldSendPriceDropAlert(product, prevP, currentP, emailSettings, anomaly.isAnomaly);
  const alertItem: PriceDropAlertItem | null = alertTriggered && prevP !== null
    ? {
        title,
        oldPrice: prevP,
        newPrice: currentP,
        currency,
        url,
      }
    : null;

  const updated: T = {
    ...product,
    url,
    title,
    currentPrice: currentP,
    previousPrice: prevP,
    lowestPrice: lowestP,
    highestPrice: highestP,
    currency,
    inStock: scraped.inStock !== undefined ? scraped.inStock : true,
    imageUrl: scraped.imageUrl || product.imageUrl,
    lastChecked: nowIso,
    needsManualPrice: scraped.needsManualPrice,
    scrapeWarning: combinedWarning,
    priceAnomalyWarning: scraped.priceAnomalyWarning || anomaly.warning,
    extractionMethod: scraped.extractionMethod ?? product.extractionMethod,
    promoCode: scraped.promoCode,
    originalPrice: scraped.originalPrice,
    dealInsight: scraped.dealInsight,
    citations: scraped.citations,
    priceHistory: newHistory,
    ...(product.status !== undefined ? { status: 'active' as const } : {}),
  };

  return { updated, succeeded: true, anomaly, alertItem };
}
