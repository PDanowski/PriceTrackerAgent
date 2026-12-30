import { describe, it, expect } from 'vitest';
import {
  detectPriceAnomaly,
  shouldSendPriceDropAlert,
  applyScrapedProductUpdate,
} from '../src/utils/priceUpdateHelper';
import { Product } from '../src/types';

function createBaseProduct(overrides: Partial<Product> = {}): Product {
  return {
    id: 'prod-1',
    title: 'Sony WH-1000XM5',
    url: 'https://example.com/sony-xm5',
    currentPrice: 1500,
    previousPrice: 1600,
    lowestPrice: 1400,
    highestPrice: 1700,
    currency: 'zł',
    inStock: true,
    lastChecked: '2026-12-01T10:00:00.000Z',
    priceHistory: [
      { timestamp: '2026-11-28T10:00:00.000Z', price: 1600 },
      { timestamp: '2026-11-29T10:00:00.000Z', price: 1550 },
      { timestamp: '2026-11-30T10:00:00.000Z', price: 1500 },
    ],
    status: 'active',
    ...overrides,
  };
}

describe('Shared Price Update & Anomaly Guardrail Suite', () => {
  it('detects extreme price drops and spikes relative to historical median', () => {
    const history = [
      { timestamp: '2026-11-28T10:00:00.000Z', price: 1000 },
      { timestamp: '2026-11-29T10:00:00.000Z', price: 1020 },
      { timestamp: '2026-11-30T10:00:00.000Z', price: 980 },
    ];

    const drop = detectPriceAnomaly(1000, 99, history);
    expect(drop.isAnomaly).toBe(true);
    expect(drop.warning).toContain('Unusual price drop');

    const spike = detectPriceAnomaly(1000, 6000, history);
    expect(spike.isAnomaly).toBe(true);
    expect(spike.warning).toContain('Unusual price spike');

    const normal = detectPriceAnomaly(1000, 850, history);
    expect(normal.isAnomaly).toBe(false);
  });

  it('does not update lastChecked when scraping fails (price <= 0)', () => {
    const prod = createBaseProduct();
    const { updated, succeeded, alertItem } = applyScrapedProductUpdate(prod, {
      price: 0,
      scrapeWarning: 'Bot blocked',
    });

    expect(succeeded).toBe(false);
    expect(updated.lastChecked).toBe('2026-12-01T10:00:00.000Z');
    expect(updated.scrapeWarning).toBe('Bot blocked');
    expect(updated.status).toBe('error');
    expect(alertItem).toBeNull();
  });

  it('preserves rich AI metadata on successful scrape and triggers qualifying alert', () => {
    const prod = createBaseProduct();
    const { updated, succeeded, anomaly, alertItem } = applyScrapedProductUpdate(
      prod,
      {
        price: 1200,
        currency: 'zł',
        extractionMethod: 'gemini_smart',
        promoCode: 'SAVE20',
        originalPrice: 1599,
        dealInsight: 'Coupon SAVE20 active',
        citations: [{ uri: 'https://store.example.com/item', title: 'Store' }],
      },
      {
        enabled: true,
        recipientEmail: 'user@example.com',
        alertOnPriceDrop: true,
        minDropPercent: 5,
      },
      '2026-12-02T12:00:00.000Z'
    );

    expect(succeeded).toBe(true);
    expect(anomaly.isAnomaly).toBe(false);
    expect(updated.lastChecked).toBe('2026-12-02T12:00:00.000Z');
    expect(updated.lowestPrice).toBe(1200);
    expect(updated.extractionMethod).toBe('gemini_smart');
    expect(updated.promoCode).toBe('SAVE20');
    expect(updated.originalPrice).toBe(1599);
    expect(updated.dealInsight).toBe('Coupon SAVE20 active');
    expect(updated.citations).toHaveLength(1);
    expect(alertItem).not.toBeNull();
    expect(alertItem?.newPrice).toBe(1200);
  });

  it('blocks lowestPrice overwrite and drop alerts when anomaly guardrail fires', () => {
    const prod = createBaseProduct();
    const { updated, succeeded, anomaly, alertItem } = applyScrapedProductUpdate(
      prod,
      { price: 50, currency: 'zł' },
      {
        enabled: true,
        recipientEmail: 'user@example.com',
        alertOnPriceDrop: true,
        minDropPercent: 5,
      },
      '2026-12-02T12:00:00.000Z'
    );

    expect(succeeded).toBe(true);
    expect(anomaly.isAnomaly).toBe(true);
    expect(updated.lowestPrice).toBe(1400);
    expect(updated.priceAnomalyWarning).toContain('Unusual price drop');
    expect(alertItem).toBeNull();
  });

  it('honors target-only email alert mode', () => {
    const settings = {
      enabled: true,
      recipientEmail: 'user@example.com',
      alertOnPriceDrop: true,
      alertOnlyOnTargetHit: true,
      minDropPercent: 5,
    };
    expect(shouldSendPriceDropAlert({ targetPrice: 1000 }, 1500, 1200, settings)).toBe(false);
    expect(shouldSendPriceDropAlert({ targetPrice: 1000 }, 1500, 999, settings)).toBe(true);
    expect(shouldSendPriceDropAlert({ targetPrice: 1000 }, 1500, 999, settings, true)).toBe(false);
  });
});
