import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';
import { extractStructuredProductData } from '../server/scraper/structuredExtractor';
import {
  buildCleanProductTextForGemini,
  runGeminiSmartExtraction,
} from '../server/scraper/geminiSmartExtractor';
import {
  extractGroundingCitations,
  runGeminiSearchGrounding,
} from '../server/scraper/geminiSearchGrounding';
import { disambiguateCeneoCandidates } from '../server/scraper/ceneoDisambiguator';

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
        <body><h1>Sony Headphones</h1></body>
      </html>
    `;

    const result = extractStructuredProductData(
      sampleHtml,
      new URL('https://example.com/p/sony-headphones'),
      'WH1000XM5B'
    );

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

    const result = extractStructuredProductData(
      sampleHtml,
      new URL('https://adidas.pl/ultraboost/ID8813.html'),
      'ID8813'
    );

    expect(result.confidence).toBe('high');
    expect(result.price).toBe(649);
    expect(result.currency).toBe('zł');
  });

  it('strips carousel and sponsored noise before sending HTML text to Gemini', () => {
    const promoHtml = fs.readFileSync(
      path.join(process.cwd(), 'tests/fixtures/promo-installment-page.html'),
      'utf-8'
    );
    const cleaned = buildCleanProductTextForGemini(promoHtml);

    expect(cleaned.metaTitle).toContain('Silver Monkey');
    expect(cleaned.mainText).toContain('ERGO20');
    expect(cleaned.mainText).toContain('99,99 zł');
    expect(cleaned.mainText).not.toContain('Podkładka pod mysz');
    expect(cleaned.mainText).not.toContain('Klawiatura mechaniczna');
  });

  it('runs Gemini Smart Extraction with mock AI generating clean structured output', async () => {
    const mockAi: any = {
      models: {
        generateContent: async () => ({
          text: JSON.stringify({
            title: 'Logitech MX Master 3S',
            price: 389.99,
            originalPrice: 499.0,
            currency: 'zł',
            inStock: true,
            promoCode: 'TECH20',
            dealInsight: 'Active coupon code TECH20 saves 110 zł',
          }),
        }),
      },
    };

    const res = await runGeminiSmartExtraction(
      mockAi,
      new URL('https://store.example.com/logitech-mx-master-3s'),
      null,
      '<html><body>Logitech mouse</body></html>'
    );

    expect(res.title).toBe('Logitech MX Master 3S');
    expect(res.price).toBe(389.99);
    expect(res.originalPrice).toBe(499.0);
    expect(res.promoCode).toBe('TECH20');
    expect(res.dealInsight).toContain('TECH20');
  });

  it('extracts verified grounding citations and rejects explicitly ungrounded results', async () => {
    const mockResponse: any = {
      candidates: [
        {
          groundingMetadata: {
            groundingChunks: [
              { web: { uri: 'https://www.x-kom.pl/p/123', title: 'x-kom.pl' } },
              { web: { uri: 'https://www.x-kom.pl/p/123', title: 'duplicate' } },
            ],
          },
        },
      ],
    };
    expect(extractGroundingCitations(mockResponse)).toEqual([
      { uri: 'https://www.x-kom.pl/p/123', title: 'x-kom.pl' },
    ]);

    const ungroundedAi: any = {
      models: {
        generateContent: async () => ({
          text: JSON.stringify({ title: 'Item', price: 199, currency: 'PLN', inStock: true }),
          candidates: [{ groundingMetadata: { groundingChunks: [] } }],
        }),
      },
    };
    expect(await runGeminiSearchGrounding(ungroundedAi, 'Item', 'x-kom.pl', null)).toBeNull();

    const verifiedAi: any = {
      models: {
        generateContent: async () => ({
          text: JSON.stringify({
            title: 'Silver Monkey Ergonomic Plus',
            price: 99.99,
            currency: 'PLN',
            inStock: true,
            foundStore: 'x-kom.pl',
          }),
          candidates: mockResponse.candidates,
        }),
      },
    };
    const verified = await runGeminiSearchGrounding(verifiedAi, 'Silver Monkey', 'x-kom.pl', '1361010');
    expect(verified?.price).toBe(99.99);
    expect(verified?.currency).toBe('zł');
    expect(verified?.hasVerifiedCitation).toBe(true);
    expect(verified?.citations).toHaveLength(1);
  });

  it('disambiguates Ceneo candidates using Gemini and rejects mismatched items', async () => {
    const candidates = [
      { price: 29.99, title: 'Podkładka pod mysz Silver Monkey', ceneoUrl: 'https://ceneo.pl/1' },
      { price: 99.99, title: 'Mysz Silver Monkey Ergonomic Plus', ceneoUrl: 'https://ceneo.pl/2' },
    ];

    const matchAi: any = {
      models: {
        generateContent: async () => ({ text: '{"matchedIndex": 1, "reason": "exact model"}' }),
      },
    };
    const matched = await disambiguateCeneoCandidates(matchAi, 'Silver Monkey Ergonomic Plus', null, candidates);
    expect(matched?.price).toBe(99.99);

    const rejectAi: any = {
      models: {
        generateContent: async () => ({ text: '{"matchedIndex": -1, "reason": "no match"}' }),
      },
    };
    expect(await disambiguateCeneoCandidates(rejectAi, 'Silver Monkey Ergonomic Plus', null, candidates)).toBeNull();
  });
});
