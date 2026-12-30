import { describe, it, expect } from 'vitest';
import { scrapeProductDetails } from '../../server/scraper';

describe('Live Network Scraper Integration Suite', () => {
  it('scrapes Chicco Amazon.pl product URL and returns valid PLN price', async () => {
    const chiccoUrl = 'https://www.amazon.pl/Chicco-9481000000-Pojemnik-Pieluchy-Srebro/dp/B0DKTFMHT9/ref=asc_df_B0792G6PFD?language=pl_PL&th=1';
    const res = await scrapeProductDetails(chiccoUrl);
    expect(res.price).toBeGreaterThan(0);
    expect(res.currency).toBe('zł');
    expect(res.fetchedFromCeneo).toBe(false);
    expect(res.title).toContain('Chicco');
  }, 20000);

  it('scrapes Amazon.it product URL and returns native EUR price', async () => {
    const tnbUrl = 'https://www.amazon.it/TnB-Ergonomico-Verticale-Rilasciabile-Ricaricabile/dp/B0DTYVLZDJ';
    const res = await scrapeProductDetails(tnbUrl);
    expect(res.price).toBeGreaterThan(0);
    expect(res.currency).toBe('€');
    expect(res.fetchedFromCeneo).toBe(false);
  }, 20000);

  it('scrapes Amazon.de /-/pl/ product URL with Polish delivery VAT price', async () => {
    const amzDeUrl = 'https://www.amazon.de/-/pl/dp/B0HFM8Q53B/ref=mp_s_a_1_13?crid=32Q13323IPOH9&keywords=momcozy+waschmaschine&qid=1798658130&sr=8-13';
    const res = await scrapeProductDetails(amzDeUrl);
    expect(res.price).toBeGreaterThan(100);
    expect(res.currency).toBe('€');
    expect(res.fetchedFromCeneo).toBe(false);
    expect(res.extractionMethod).toBe('structured_data');
  }, 25000);

  it('scrapes x-kom product URL via fallback', async () => {
    const xkomUrl = 'https://www.x-kom.pl/p/1361010-myszka-bezprzewodowa-silver-monkey-bezprzewodowa-mysz-optyczna-ergonomic-plus.html#Specyfikacja';
    const res = await scrapeProductDetails(xkomUrl);
    expect(res.price).toBeGreaterThan(0);
    expect(res.currency).toBe('zł');
    expect(res.fetchedFromCeneo).toBe(true);
    expect(res.title).toContain('Silver Monkey');
  }, 20000);
});
