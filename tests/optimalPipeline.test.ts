import { describe, it, expect } from 'vitest';
import { extractStructuredProductData } from '../server/scraper/structuredExtractor';
import { runGeminiSmartExtraction } from '../server/scraper/geminiSmartExtractor';

describe('Optimal Hybrid Scraper Pipeline Tests', () => {
  it('extracts Tier-1 JSON-LD schema product data with high confidence', () => {
    const sampleHtml = `
      <!DOCTYPE html>
      <html>
        <head>
          <script type="application/ld+json">
          {
            "@context": "https://schema.org/",
            "@type": "Product",
            "name": "Sony WH-1000XM5 Wireless Headphones",
            "image": "https://example.com/images/sony-xm5.jpg",
            "sku": "WH1000XM5B",
            "offers": {
              "@type": "Offer",
              "priceCurrency": "PLN",
              "price": "1499.00",
              "availability": "https://schema.org/InStock"
            }
          }
          </script>
        </head>
        <body>
          <h1>Sony Headphones</h1>
        </body>
      </html>
    `;

    const parsedUrl = new URL('https://example.com/p/sony-headphones');
    const result = extractStructuredProductData(sampleHtml, parsedUrl, 'WH1000XM5B');

    expect(result.confidence).toBe('high');
    expect(result.price).toBe(1499);
    expect(result.currency).toBe('zł');
    expect(result.title).toBe('Sony WH-1000XM5 Wireless Headphones');
    expect(result.inStock).toBe(true);
    expect(result.imageUrl).toBe('https://example.com/images/sony-xm5.jpg');
  });

  it('handles multi-offer aggregate JSON-LD and picks SKU-matched price', () => {
    const sampleHtml = `
      <html>
        <head>
          <script type="application/ld+json">
          {
            "@type": "Product",
            "name": "Adidas Ultraboost 5",
            "offers": [
              { "@type": "Offer", "sku": "ID8812", "price": "799.00", "priceCurrency": "PLN" },
              { "@type": "Offer", "sku": "ID8813", "price": "649.00", "priceCurrency": "PLN" }
            ]
          }
          </script>
        </head>
      </html>
    `;

    const parsedUrl = new URL('https://adidas.pl/ultraboost/ID8813.html');
    const result = extractStructuredProductData(sampleHtml, parsedUrl, 'ID8813');

    expect(result.confidence).toBe('high');
    expect(result.price).toBe(649);
    expect(result.currency).toBe('zł');
  });

  it('runs Gemini Smart Extraction with mock AI generating clean structured output', async () => {
    const mockAi: any = {
      models: {
        generateContent: async () => ({
          text: JSON.stringify({
            title: 'Logitech MX Master 3S',
            price: 389.99,
            originalPrice: 499.00,
            currency: 'zł',
            inStock: true,
            promoCode: 'TECH20',
            dealInsight: 'Active coupon code TECH20 saves 110 zł',
          }),
        }),
      },
    };

    const parsedUrl = new URL('https://store.example.com/logitech-mx-master-3s');
    const res = await runGeminiSmartExtraction(mockAi, parsedUrl, null, '<html><body>Logitech mouse</body></html>');

    expect(res.title).toBe('Logitech MX Master 3S');
    expect(res.price).toBe(389.99);
    expect(res.originalPrice).toBe(499.0);
    expect(res.promoCode).toBe('TECH20');
    expect(res.dealInsight).toContain('TECH20');
  });
});
