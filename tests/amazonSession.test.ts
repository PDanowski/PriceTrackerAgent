import { describe, it, expect } from 'vitest';
import {
  extractAmazonLanguagePath,
  inferAmazonDeliveryTarget,
  shouldRefreshAmazonDeliveryLocation,
  extractGlowModalConfig,
  extractGlowAddressCsrf,
  buildGlowAddressPayload,
} from '../server/scraper/amazonSession';
import { extractStructuredProductData } from '../server/scraper/structuredExtractor';

describe('Amazon Delivery Session & Carousel Isolation', () => {
  it('extracts language path prefix from Amazon URLs', () => {
    expect(
      extractAmazonLanguagePath('https://www.amazon.de/-/pl/dp/B0HFM8Q53B/ref=mp_s_a_1_13')
    ).toBe('/-/pl');
    expect(
      extractAmazonLanguagePath('https://www.amazon.de/-/en/dp/B0HFM8Q53B')
    ).toBe('/-/en');
    expect(
      extractAmazonLanguagePath('https://www.amazon.de/dp/B0HFM8Q53B')
    ).toBeNull();
  });

  it('infers Poland delivery target for amazon.de/-/pl/ URLs (VAT accuracy)', () => {
    const target = inferAmazonDeliveryTarget(
      new URL('https://www.amazon.de/-/pl/dp/B0HFM8Q53B/ref=mp_s_a_1_13')
    );
    expect(target).not.toBeNull();
    expect(target?.countryCode).toBe('PL');
    expect(target?.currency).toBe('EUR');
    expect(target?.localeCookieName).toBe('lc-acbde');
    expect(buildGlowAddressPayload(target!)).toEqual({
      locationType: 'COUNTRY',
      district: 'PL',
      countryCode: 'PL',
      storeContext: 'generic',
      deviceType: 'web',
      pageType: 'Detail',
      actionSource: 'glow',
    });
  });

  it('infers Poland delivery target when language=pl_PL query param is present on amazon.it', () => {
    const target = inferAmazonDeliveryTarget(
      new URL('https://www.amazon.it/dp/B0DTYVLZDJ?language=pl_PL')
    );
    expect(target?.countryCode).toBe('PL');
    expect(target?.currency).toBe('EUR');
    expect(target?.localeCookieName).toBe('lc-acbit');
  });

  it('infers native store delivery target when no foreign language prefix is present', () => {
    const deTarget = inferAmazonDeliveryTarget(new URL('https://www.amazon.de/dp/B0HFM8Q53B'));
    expect(deTarget?.countryCode).toBe('DE');
    expect(deTarget?.zipCode).toBe('10115');
    expect(buildGlowAddressPayload(deTarget!)).toEqual({
      locationType: 'LOCATION_INPUT',
      zipCode: '10115',
      storeContext: 'generic',
      deviceType: 'web',
      pageType: 'Detail',
      actionSource: 'glow',
    });

    const plTarget = inferAmazonDeliveryTarget(new URL('https://www.amazon.pl/dp/B0DKTFMHT9'));
    expect(plTarget?.countryCode).toBe('PL');
    expect(plTarget?.currency).toBe('PLN');
  });

  it('detects when Amazon delivery country needs refresh (e.g. Belgium instead of Poland)', () => {
    const plTarget = inferAmazonDeliveryTarget(new URL('https://www.amazon.de/-/pl/dp/B0HFM8Q53B'))!;
    const belgiumHtml = '<div id="glow-ingress-block">Adres dostawy: Belgia</div>';
    const polandHtml = '<div id="glow-ingress-block">Adres dostawy: Polska</div>';

    // Always refresh for PL cross-border view when location doesn't match Poland (even if a price existed)
    expect(shouldRefreshAmazonDeliveryLocation(belgiumHtml.repeat(50), plTarget, true)).toBe(true);
    expect(shouldRefreshAmazonDeliveryLocation(polandHtml.repeat(50), plTarget, true)).toBe(false);

    // For native DE view, refresh when location mismatches AND price is missing
    const deTarget = inferAmazonDeliveryTarget(new URL('https://www.amazon.de/dp/B0HFM8Q53B'))!;
    const deMismatchHtml = '<div id="glow-ingress-block">Liefern nach Belgien</div>'.repeat(50);
    expect(shouldRefreshAmazonDeliveryLocation(deMismatchHtml, deTarget, false)).toBe(true);
    expect(shouldRefreshAmazonDeliveryLocation(deMismatchHtml, deTarget, true)).toBe(false);
  });

  it('parses glow modal config and CSRF tokens cleanly', () => {
    const modalAttr = JSON.stringify({
      url: '/portal-migration/hz/glow/get-rendered-address-selections?deviceType=desktop',
      ajaxHeaders: { 'anti-csrftoken-a2z': 'init-token-123' },
    }).replace(/"/g, '&quot;');
    const html = `<a id="nav-global-location-data-modal-action" data-a-modal="${modalAttr}"></a>`;

    const config = extractGlowModalConfig(html);
    expect(config).toEqual({
      modalUrl: '/portal-migration/hz/glow/get-rendered-address-selections?deviceType=desktop',
      csrfToken: 'init-token-123',
    });

    const modalHtml = `<script>var cfg = { CSRF_TOKEN : "modal-csrf-456" };</script>`;
    expect(extractGlowAddressCsrf(modalHtml, 'fallback')).toBe('modal-csrf-456');
    expect(extractGlowAddressCsrf('<div>no token</div>', 'fallback')).toBe('fallback');
  });

  it('ignores Amazon carousel and sponsored product prices when main buybox is unavailable (regression for 69.99 EUR bug)', () => {
    const unavailableWithCarouselHtml = `
      <html>
        <body>
          <h1 id="productTitle">Babyflaschen-Waschmaschine Pro</h1>
          <div id="buybox">Derzeit nicht verfügbar.</div>
          <div id="desktop_buybox"></div>
          <div class="a-carousel-container">
            <div class="a-carousel">
              <div class="a-carousel-card">
                <div class="p13n-sc-uncoverable-faceout">
                  <span class="a-price"><span class="a-offscreen">69,99€</span></span>
                </div>
              </div>
              <div class="a-carousel-card">
                <span class="a-price"><span class="a-offscreen">28,95€</span></span>
              </div>
            </div>
          </div>
          <script>var otherItem = {"price": 13.99, "amount": 9.99};</script>
        </body>
      </html>
    `;

    const res = extractStructuredProductData(
      unavailableWithCarouselHtml,
      new URL('https://www.amazon.de/-/pl/dp/B0HFM8Q53B'),
      'B0HFM8Q53B'
    );
    expect(res.price).toBe(0);
    expect(res.confidence).toBe('low');
  });

  it('extracts exact buybox price 186.04 EUR while ignoring lower carousel prices', () => {
    const availableHtml = `
      <html>
        <body>
          <h1 id="productTitle">Środek do czyszczenia butelek dla niemowląt</h1>
          <div id="corePriceDisplay_desktop_feature_div">
            <span class="a-price priceToPay"><span class="a-offscreen">186,04€</span></span>
            <span class="a-price a-text-price"><span class="a-offscreen">219,99€</span></span>
          </div>
          <div class="a-carousel-card">
            <span class="a-price"><span class="a-offscreen">69,99€</span></span>
          </div>
        </body>
      </html>
    `;

    const res = extractStructuredProductData(
      availableHtml,
      new URL('https://www.amazon.de/-/pl/dp/B0HFM8Q53B'),
      'B0HFM8Q53B'
    );
    expect(res.price).toBe(186.04);
    expect(res.confidence).toBe('high');
  });
});
