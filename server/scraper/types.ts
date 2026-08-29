export interface ScrapeResult {
  title: string;
  price: number;
  currency: string;
  inStock: boolean;
  imageUrl: string;
  url: string;
  fetchedAt: string;
  needsManualPrice: boolean;
  scrapeWarning?: string;
  fetchedFromCeneo: boolean;
  overrodeUrlToCeneo: boolean;
  extractionMethod?: 'structured_data' | 'gemini_smart' | 'gemini_search_grounding' | 'ceneo_comparator' | 'cheerio_dom';
  promoCode?: string;
  originalPrice?: number;
  dealInsight?: string;
}

export interface UserAgentConfig {
  ua: string;
  platform: string;
  secUa: string;
  mobile: string;
}

export interface StructuredExtractionResult {
  title: string;
  price: number;
  currency: string;
  inStock: boolean;
  imageUrl: string;
  confidence: 'high' | 'medium' | 'low';
}
