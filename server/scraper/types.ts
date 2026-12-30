export type ExtractionMethod =
  | 'structured_data'
  | 'gemini_smart'
  | 'gemini_search_grounding'
  | 'ceneo_comparator'
  | 'cheerio_dom';

export interface GroundingCitation {
  uri: string;
  title?: string;
}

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
  extractionMethod?: ExtractionMethod;
  promoCode?: string;
  originalPrice?: number;
  dealInsight?: string;
  citations?: GroundingCitation[];
  priceAnomalyWarning?: string;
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
