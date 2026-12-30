import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';
import { cleanTitleFromUrl, parsePriceString, extractSkuFromUrl } from '../server/scraper';
import { extractStructuredProductData } from '../server/scraper/structuredExtractor';

function loadFixture(name: string): string {
  return fs.readFileSync(path.join(process.cwd(), 'tests/fixtures', name), 'utf-8');
}

describe('Scraper & URL Helper Utilities', () => {
  it('parses various price string formats accurately', () => {
    expect(parsePriceString('1.499,00 zł')).toBe(1499);
    expect(parsePriceString('1 499,99 PLN')).toBe(1499.99);
    expect(parsePriceString('1,499.00 $')).toBe(1499);
    expect(parsePriceString('299,00 zł')).toBe(299);
    expect(parsePriceString('1.499 zł')).toBe(1499);
    expect(parsePriceString('1499.00')).toBe(1499);
    expect(parsePriceString(299.5)).toBe(299.5);
  });

  it('extracts SKUs from product URLs', () => {
    expect(extractSkuFromUrl('https://www.adidas.pl/buty-cloudfoam-flex-rapidfit/HP6993.html?cm_mmc=AdieSEM')).toBe('HP6993');
    expect(extractSkuFromUrl('https://www.amazon.pl/Apple-iPhone-15-128GB-Czarny/dp/B0CHX1P7P4')).toBe('B0CHX1P7P4');
    expect(extractSkuFromUrl('https://www.amazon.pl/Chicco-9481000000-Pojemnik-Pieluchy-Srebro/dp/B0DKTFMHT9/ref=asc_df_B0792G6PFD?mcid=8f077bbc1c4f399cbdcb54cfe7c309d7&tag=plshogostdsp-21')).toBe('B0DKTFMHT9');
  });

  it('extracts clean title from Ceneo search URL', () => {
    const url = 'https://www.ceneo.pl/szukaj-sony+wh+1000xm5.htm';
    expect(cleanTitleFromUrl(url)).toBe('sony wh 1000xm5');
  });

  it('extracts clean title from Ceneo product URL', () => {
    const url = 'https://www.ceneo.pl/sluchawki-sony-wh-1000xm5-czarne-p130283920.htm';
    expect(cleanTitleFromUrl(url)).toBe('Sluchawki Sony Wh 1000xm5 Czarne');
  });

  it('extracts clean title with SKU from Adidas product URL slug', () => {
    const url = 'https://www.adidas.pl/buty-cloudfoam-flex-rapidfit/HP6993.html?cm_mmc=AdieSEM';
    expect(cleanTitleFromUrl(url)).toBe('Buty Cloudfoam Flex Rapidfit HP6993');
  });

  it('extracts clean title from Amazon product URL slug', () => {
    const url = 'https://www.amazon.pl/Apple-iPhone-15-128GB-Czarny/dp/B0CHX1P7P4';
    expect(cleanTitleFromUrl(url)).toBe('Apple IPhone 15 128GB Czarny');
  });

  it('fallback cleans arbitrary product URL slug', () => {
    const url = 'https://www.sklep.pl/kategoria/telewizor-lg-oled-55-cali-12345678.html';
    expect(cleanTitleFromUrl(url)).toBe('Telewizor Lg Oled 55 Cali');
  });

  it('ignores carousel decoy prices on geo-blocked Amazon.de Belgium OOS fixture', () => {
    const html = loadFixture('amazon-de-belgium-oos.html');
    const res = extractStructuredProductData(
      html,
      new URL('https://www.amazon.de/-/pl/dp/B0HFM8Q53B'),
      'B0HFM8Q53B'
    );
    expect(res.price).toBe(0);
    expect(res.title).toContain('Momcozy');
  });

  it('extracts exact 186.04 EUR buybox price on Amazon.de Poland fixture', () => {
    const html = loadFixture('amazon-de-poland-186.html');
    const res = extractStructuredProductData(
      html,
      new URL('https://www.amazon.de/-/pl/dp/B0HFM8Q53B'),
      'B0HFM8Q53B'
    );
    expect(res.price).toBe(186.04);
    expect(res.currency).toBe('€');
    expect(res.confidence).toBe('high');
    expect(res.inStock).toBe(true);
  });

  it('returns zero price with low confidence for Cloudflare challenge fixture', () => {
    const html = loadFixture('cloudflare-403.html');
    const res = extractStructuredProductData(
      html,
      new URL('https://www.x-kom.pl/p/1361010-myszka.html'),
      null
    );
    expect(res.price).toBe(0);
    expect(res.confidence).toBe('low');
  });
});
