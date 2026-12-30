import * as cheerio from 'cheerio';

export interface AmazonDeliveryTarget {
  countryCode: string;
  zipCode?: string;
  currency: string;
  locale: string;
  localeCookieName: string;
  matchKeywords: string[];
}

export interface GlowModalConfig {
  modalUrl: string;
  csrfToken: string;
}

const STORE_DELIVERY_DEFAULTS: Record<string, AmazonDeliveryTarget> = {
  '.pl': {
    countryCode: 'PL',
    zipCode: '00-001',
    currency: 'PLN',
    locale: 'pl_PL',
    localeCookieName: 'lc-acbpl',
    matchKeywords: ['polsk', 'poland', 'polen'],
  },
  '.de': {
    countryCode: 'DE',
    zipCode: '10115',
    currency: 'EUR',
    locale: 'de_DE',
    localeCookieName: 'lc-acbde',
    matchKeywords: ['deutschland', 'germany', 'niemcy'],
  },
  '.it': {
    countryCode: 'IT',
    zipCode: '00100',
    currency: 'EUR',
    locale: 'it_IT',
    localeCookieName: 'lc-acbit',
    matchKeywords: ['italia', 'italy', 'włochy'],
  },
  '.fr': {
    countryCode: 'FR',
    zipCode: '75001',
    currency: 'EUR',
    locale: 'fr_FR',
    localeCookieName: 'lc-acbfr',
    matchKeywords: ['france', 'francja', 'frankreich'],
  },
  '.es': {
    countryCode: 'ES',
    zipCode: '28001',
    currency: 'EUR',
    locale: 'es_ES',
    localeCookieName: 'lc-acbes',
    matchKeywords: ['españa', 'espana', 'spain', 'hiszpania'],
  },
};

const POLAND_TARGET: Omit<AmazonDeliveryTarget, 'currency' | 'localeCookieName'> = {
  countryCode: 'PL',
  locale: 'pl_PL',
  matchKeywords: ['polsk', 'poland', 'polen'],
};

/**
 * Extracts Amazon language path prefix such as "/-/pl" or "/-/en" if present.
 */
export function extractAmazonLanguagePath(urlStr: string): string | null {
  try {
    const u = new URL(urlStr);
    const match = u.pathname.match(/^(\/-\/[a-z]{2}(?:_[A-Z]{2})?)(?:\/|$)/i);
    return match ? match[1].toLowerCase() : null;
  } catch {
    return null;
  }
}

/**
 * Infers the desired Amazon delivery country & locale from URL path, query params, and store TLD.
 */
export function inferAmazonDeliveryTarget(parsedUrl: URL): AmazonDeliveryTarget | null {
  const host = parsedUrl.hostname.toLowerCase();
  if (!host.includes('amazon.')) return null;

  const langPath = extractAmazonLanguagePath(parsedUrl.href);
  const langParam = (parsedUrl.searchParams.get('language') || '').toLowerCase();
  const wantsPolish = langPath === '/-/pl' || langParam.startsWith('pl');

  const storeEntry = Object.entries(STORE_DELIVERY_DEFAULTS).find(([tld]) => host.endsWith(tld));
  if (!storeEntry) return null;

  const baseTarget = storeEntry[1];

  // Cross-border Polish view on a foreign Amazon EU store (e.g., amazon.de/-/pl/dp/...)
  // Polish VAT (23%) differs from German VAT (19%), so we must set delivery country to PL.
  if (wantsPolish && baseTarget.countryCode !== 'PL') {
    return {
      ...POLAND_TARGET,
      currency: baseTarget.currency,
      localeCookieName: baseTarget.localeCookieName,
    };
  }

  return baseTarget;
}

/**
 * True when the Amazon page appears to show a different delivery country than expected
 * or lacks a valid buybox price due to geo-availability restrictions (e.g. cloud server in Belgium).
 */
export function shouldRefreshAmazonDeliveryLocation(
  html: string,
  target: AmazonDeliveryTarget,
  hasExtractedPrice: boolean
): boolean {
  if (!html || html.length < 1000) return false;

  const $ = cheerio.load(html);
  const deliverText = $('#glow-ingress-block').text().replace(/\s+/g, ' ').trim().toLowerCase();
  if (!deliverText) return false;

  const alreadyMatchingCountry = target.matchKeywords.some((kw) => deliverText.includes(kw));
  if (alreadyMatchingCountry) return false;

  // If the URL explicitly requests Polish delivery on a foreign Amazon store,
  // always refresh delivery country so VAT & availability match Poland.
  if (target.countryCode === 'PL') {
    return true;
  }

  // Otherwise refresh when we couldn't extract a buybox price (e.g. unavailable in Belgium).
  return !hasExtractedPrice;
}

/**
 * Parses Amazon's glow address modal URL and CSRF token from the product page HTML.
 */
export function extractGlowModalConfig(html: string): GlowModalConfig | null {
  try {
    const $ = cheerio.load(html);
    const modalAttr = $('#nav-global-location-data-modal-action').attr('data-a-modal');
    if (!modalAttr) return null;

    const modalObj = JSON.parse(modalAttr);
    const modalUrl = typeof modalObj?.url === 'string' ? modalObj.url : '';
    const csrfToken = typeof modalObj?.ajaxHeaders?.['anti-csrftoken-a2z'] === 'string'
      ? modalObj.ajaxHeaders['anti-csrftoken-a2z']
      : '';

    if (!modalUrl || !csrfToken) return null;
    return { modalUrl, csrfToken };
  } catch {
    return null;
  }
}

/**
 * Extracts the address-change CSRF token returned by the glow modal endpoint.
 */
export function extractGlowAddressCsrf(modalHtml: string, fallbackToken: string): string {
  const match =
    modalHtml.match(/CSRF_TOKEN\s*:\s*["']([^"']+)["']/) ||
    modalHtml.match(/anti-csrftoken-a2z["']?\s*[:=]\s*["']([^"']+)["']/i);
  return match?.[1] || fallbackToken;
}

/**
 * Builds the request payload for Amazon's glow address-change endpoint.
 */
export function buildGlowAddressPayload(target: AmazonDeliveryTarget): Record<string, string> {
  if (target.zipCode && target.countryCode !== 'PL') {
    return {
      locationType: 'LOCATION_INPUT',
      zipCode: target.zipCode,
      storeContext: 'generic',
      deviceType: 'web',
      pageType: 'Detail',
      actionSource: 'glow',
    };
  }
  return {
    locationType: 'COUNTRY',
    district: target.countryCode,
    countryCode: target.countryCode,
    storeContext: 'generic',
    deviceType: 'web',
    pageType: 'Detail',
    actionSource: 'glow',
  };
}

function mergeResponseCookies(cookieMap: Map<string, string>, resp: Response): void {
  const setCookies = typeof resp.headers.getSetCookie === 'function' ? resp.headers.getSetCookie() : [];
  for (const cookie of setCookies) {
    const kv = cookie.split(';')[0];
    const eqIdx = kv.indexOf('=');
    if (eqIdx > 0) {
      cookieMap.set(kv.slice(0, eqIdx).trim(), kv.slice(eqIdx + 1).trim());
    }
  }
}

function seedCookieHeader(cookieMap: Map<string, string>, cookieHeader?: string): void {
  if (!cookieHeader) return;
  for (const part of cookieHeader.split(';')) {
    const eqIdx = part.indexOf('=');
    if (eqIdx > 0) {
      cookieMap.set(part.slice(0, eqIdx).trim(), part.slice(eqIdx + 1).trim());
    }
  }
}

function formatCookieMap(cookieMap: Map<string, string>): string {
  return [...cookieMap.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
}

function isBotChallengeHtml(html: string): boolean {
  const lower = html.toLowerCase();
  return (
    html.length < 500 ||
    lower.includes('<title>robot check</title>') ||
    lower.includes('<title>just a moment...</title>') ||
    (html.length < 15000 && lower.includes('captcha'))
  );
}

/**
 * Sets the delivery country on Amazon via its glow address-change API and re-fetches the product page.
 */
export async function refetchAmazonWithDeliveryTarget(
  targetFetchUrl: string,
  initialHtml: string,
  initialResp: Response,
  baseHeaders: Record<string, string>,
  target: AmazonDeliveryTarget
): Promise<string | null> {
  const modalConfig = extractGlowModalConfig(initialHtml);
  if (!modalConfig) return null;

  const parsedUrl = new URL(targetFetchUrl);
  const origin = parsedUrl.origin;

  const cookieMap = new Map<string, string>();
  seedCookieHeader(cookieMap, baseHeaders['Cookie']);
  mergeResponseCookies(cookieMap, initialResp);
  cookieMap.set('i18n-prefs', target.currency);
  cookieMap.set(target.localeCookieName, target.locale);

  const timeoutSignal = () => AbortSignal.timeout(8000);

  try {
    // 1. Fetch glow modal to obtain the address-change CSRF token
    const modalUrl = modalConfig.modalUrl.startsWith('http')
      ? modalConfig.modalUrl
      : `${origin}${modalConfig.modalUrl}`;

    const modalResp = await fetch(modalUrl, {
      headers: {
        'User-Agent': baseHeaders['User-Agent'],
        'Accept': 'text/html,*/*;q=0.8',
        'Accept-Language': baseHeaders['Accept-Language'],
        'Referer': targetFetchUrl,
        'X-Requested-With': 'XMLHttpRequest',
        'anti-csrftoken-a2z': modalConfig.csrfToken,
        'Cookie': formatCookieMap(cookieMap),
      },
      signal: timeoutSignal(),
    });
    if (!modalResp.ok) return null;
    mergeResponseCookies(cookieMap, modalResp);

    const modalHtml = await modalResp.text();
    const addressCsrf = extractGlowAddressCsrf(modalHtml, modalConfig.csrfToken);

    // 2. Update delivery location to the target country / postal code
    const changeResp = await fetch(`${origin}/portal-migration/hz/glow/address-change?actionSource=glow`, {
      method: 'POST',
      headers: {
        'User-Agent': baseHeaders['User-Agent'],
        'Accept': 'application/json, text/javascript, */*; q=0.01',
        'Content-Type': 'application/json',
        'Origin': origin,
        'Referer': targetFetchUrl,
        'X-Requested-With': 'XMLHttpRequest',
        'anti-csrftoken-a2z': addressCsrf,
        'Cookie': formatCookieMap(cookieMap),
      },
      body: JSON.stringify(buildGlowAddressPayload(target)),
      signal: timeoutSignal(),
    });
    if (!changeResp.ok) return null;
    mergeResponseCookies(cookieMap, changeResp);

    const changeJson = await changeResp.json().catch(() => null);
    if (!changeJson?.successful && !changeJson?.isAddressUpdated) return null;

    // 3. Re-fetch the product page with the updated delivery country session
    const refreshedResp = await fetch(targetFetchUrl, {
      headers: {
        ...baseHeaders,
        'Cookie': formatCookieMap(cookieMap),
      },
      redirect: 'follow',
      signal: timeoutSignal(),
    });
    if (!refreshedResp.ok) return null;

    const refreshedHtml = await refreshedResp.text();
    if (isBotChallengeHtml(refreshedHtml)) return null;

    return refreshedHtml;
  } catch (err: any) {
    console.warn(`Amazon delivery country refresh (${target.countryCode}) note:`, err?.message || err);
    return null;
  }
}
