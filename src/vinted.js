import { DEFAULT_DOMAIN, domainCurrency } from './constants.js';
import { conditionKeyFromLabel } from './matcher.js';
import { createLogger } from './logger.js';

const log = createLogger('Vinted');

const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const CLIENT_HINTS = {
  'sec-ch-ua': '"Google Chrome";v="131", "Chromium";v="131", "Not_A Brand";v="24"',
  'sec-ch-ua-mobile': '?0',
  'sec-ch-ua-platform': '"Windows"',
};
const ACCEPT_LANGUAGE = 'fr-FR,fr;q=0.9,en-US;q=0.8,en;q=0.7';
const REQUEST_TIMEOUT_MS = 20_000;
const MAX_REDIRECTS = 5;
const MAX_ATTEMPTS = 3;
const SESSION_MIN_TTL_MS = 60_000;
const SESSION_MAX_TTL_MS = 30 * 60_000;
const SESSION_DEFAULT_TTL_MS = 15 * 60_000;

export class VintedError extends Error {
  constructor(message, { status = null, code = 'error' } = {}) {
    super(message);
    this.name = 'VintedError';
    this.status = status;
    this.code = code;
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function splitSetCookie(header) {
  if (!header) return [];
  return header.split(/,(?=\s*[^;,=\s]+=)/);
}

function jwtExpiry(token) {
  try {
    const payload = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'));
    return typeof payload.exp === 'number' ? payload.exp * 1000 : null;
  } catch {
    return null;
  }
}

function extractCsrf(html) {
  const meta = html.match(/<meta[^>]+name="csrf-token"[^>]+content="([^"]+)"/i);
  if (meta) return meta[1];
  const json = html.match(/\\?"CSRF_TOKEN\\?"\s*:\s*\\?"([A-Za-z0-9_\-+/=]{16,})/);
  return json ? json[1] : null;
}

function preview(text) {
  if (!text) return '(réponse vide)';
  if (/<html|<!doctype/i.test(text)) {
    const title = text.match(/<title>([^<]*)<\/title>/i)?.[1]?.trim();
    return title ? `page HTML « ${title} »` : 'page HTML';
  }
  return text.replace(/\s+/g, ' ').slice(0, 160);
}

function toAmount(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === 'object') return toAmount(value.amount ?? value.value ?? null);
  const n = typeof value === 'number' ? value : Number(String(value).replace(/\s/g, '').replace(',', '.'));
  return Number.isFinite(n) ? n : null;
}

function text(value) {
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number') return String(value);
  return '';
}

function safeUrl(value, base) {
  if (typeof value !== 'string' || !value) return null;
  try {
    const url = new URL(value, base);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : null;
  } catch {
    return null;
  }
}

export class VintedClient {
  constructor(domain = DEFAULT_DOMAIN) {
    const host = String(domain).replace(/^www\./, '');
    this.domain = `www.${host}`;
    // Without an explicit currency Vinted converts prices to the visitor's local one (USD for a US server).
    this.currency = domainCurrency(this.domain);
    this.currencyWarned = false;
    this.webOrigin = `https://www.${host}`;
    this.apiOrigin = `https://api.${host}`;
    this.statusFilterAccepted = true;
    this.pendingSession = null;
    this.resetSession();
  }

  resetSession() {
    this.cookies = new Map();
    this.token = null;
    this.anonId = null;
    this.csrf = null;
    this.sessionExpiresAt = 0;
  }

  storeCookies(res) {
    const list = typeof res.headers.getSetCookie === 'function'
      ? res.headers.getSetCookie()
      : splitSetCookie(res.headers.get('set-cookie'));
    for (const raw of list) {
      const [pair, ...attributes] = raw.split(';');
      const eq = pair.indexOf('=');
      if (eq <= 0) continue;
      const name = pair.slice(0, eq).trim();
      const value = pair.slice(eq + 1).trim();
      const expired = !value || value === 'deleted'
        || attributes.some((a) => /^\s*max-age\s*=\s*(0|-\d+)\s*$/i.test(a));
      if (expired) this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
  }

  cookieHeader() {
    return [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ');
  }

  async send(url, init = {}) {
    try {
      return await fetch(url, { ...init, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    } catch (err) {
      const reason = err?.name === 'TimeoutError'
        ? 'délai dépassé'
        : err?.cause?.code || err?.message || 'erreur inconnue';
      throw new VintedError(`Connexion à Vinted impossible (${reason})`, { code: 'network' });
    }
  }

  pageHeaders(navigatedFromSite) {
    return {
      'User-Agent': USER_AGENT,
      Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
      'Accept-Language': ACCEPT_LANGUAGE,
      ...CLIENT_HINTS,
      'Sec-Fetch-Dest': 'document',
      'Sec-Fetch-Mode': 'navigate',
      'Sec-Fetch-Site': navigatedFromSite ? 'same-origin' : 'none',
      'Sec-Fetch-User': '?1',
      'Upgrade-Insecure-Requests': '1',
      ...(this.cookies.size && { Cookie: this.cookieHeader() }),
    };
  }

  apiHeaders() {
    const headers = {
      'User-Agent': USER_AGENT,
      Accept: 'application/json, text/plain, */*',
      'Accept-Language': ACCEPT_LANGUAGE,
      ...CLIENT_HINTS,
      'Sec-Fetch-Dest': 'empty',
      'Sec-Fetch-Mode': 'cors',
      'Sec-Fetch-Site': 'same-site',
      Origin: this.webOrigin,
      Referer: `${this.webOrigin}/`,
      Authorization: `Bearer ${this.token}`,
    };
    if (this.anonId) headers['X-Anon-Id'] = this.anonId;
    if (this.csrf) headers['X-Csrf-Token'] = this.csrf;
    if (this.cookies.size) headers.Cookie = this.cookieHeader();
    return headers;
  }

  async ensureSession() {
    if (this.token && Date.now() < this.sessionExpiresAt) return;
    if (!this.pendingSession) {
      this.pendingSession = this.openSession().finally(() => { this.pendingSession = null; });
    }
    await this.pendingSession;
  }

  // Loads the homepage like a browser: Vinted hands out the anonymous access_token_web cookie there.
  async openSession() {
    this.resetSession();
    let url = `${this.webOrigin}/`;
    let res = null;
    let html = '';
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      res = await this.send(url, { headers: this.pageHeaders(hop > 0), redirect: 'manual' });
      this.storeCookies(res);
      const location = res.headers.get('location');
      if (res.status >= 300 && res.status < 400 && location) {
        await res.body?.cancel().catch(() => {});
        const next = safeUrl(location, url);
        if (!next || !next.startsWith('https://')) break;
        url = next;
        continue;
      }
      html = await res.text().catch(() => '');
      break;
    }

    this.anonId = res.headers.get('x-anon-id') || this.cookies.get('anon_id') || null;
    this.csrf = extractCsrf(html);

    let token = this.cookies.get('access_token_web') || null;
    let source = 'jeton web';
    if (!token) {
      token = await this.fetchOAuthToken();
      source = 'jeton OAuth';
    }
    if (!token) {
      const hint = res.status === 403 ? ' — protection anti-robot probable, nouvel essai plus tard' : '';
      throw new VintedError(
        `Vinted n'a fourni aucun jeton d'accès (page d'accueil HTTP ${res.status}${hint})`,
        { status: res.status, code: 'session' },
      );
    }

    const now = Date.now();
    const expiry = jwtExpiry(token);
    const ttl = expiry ? expiry - now - 60_000 : SESSION_DEFAULT_TTL_MS;
    this.token = token;
    this.sessionExpiresAt = now + Math.min(SESSION_MAX_TTL_MS, Math.max(SESSION_MIN_TTL_MS, ttl));
    log.info(`Session Vinted ouverte sur ${this.domain} (${source})`);
  }

  async fetchOAuthToken() {
    try {
      const res = await this.send(`${this.webOrigin}/oauth/token`, {
        method: 'POST',
        headers: {
          'User-Agent': USER_AGENT,
          Accept: 'application/json, text/plain, */*',
          'Accept-Language': ACCEPT_LANGUAGE,
          ...CLIENT_HINTS,
          'Content-Type': 'application/x-www-form-urlencoded',
          'Sec-Fetch-Dest': 'empty',
          'Sec-Fetch-Mode': 'cors',
          'Sec-Fetch-Site': 'same-origin',
          Origin: this.webOrigin,
          Referer: `${this.webOrigin}/`,
          ...(this.cookies.size && { Cookie: this.cookieHeader() }),
        },
        body: 'grant_type=client_credentials&client_id=web&scope=public',
      });
      this.storeCookies(res);
      const body = await res.text().catch(() => '');
      if (!res.ok) return null;
      const data = JSON.parse(body);
      return typeof data.access_token === 'string' && data.access_token ? data.access_token : null;
    } catch {
      return null;
    }
  }

  async getJson(url) {
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      const last = attempt === MAX_ATTEMPTS;
      await this.ensureSession();

      let res;
      try {
        res = await this.send(url, { headers: this.apiHeaders() });
      } catch (err) {
        if (last) throw err;
        await sleep(1000 * attempt);
        continue;
      }
      this.storeCookies(res);
      const body = await res.text().catch(() => '');

      if (res.ok) {
        try {
          return JSON.parse(body);
        } catch {
          throw new VintedError('Réponse Vinted illisible (JSON invalide)', { status: res.status, code: 'invalid_response' });
        }
      }

      const { status } = res;
      if (status === 401 || status === 403) {
        this.resetSession();
        if (!last) {
          await sleep(1500 * attempt);
          continue;
        }
        throw new VintedError(
          `Accès refusé par Vinted (HTTP ${status}) même avec une nouvelle session`,
          { status, code: 'blocked' },
        );
      }
      if (status === 429) {
        throw new VintedError('Vinted limite le nombre de requêtes (HTTP 429)', { status, code: 'rate_limited' });
      }
      if (status >= 500 && !last) {
        await sleep(2000 * attempt);
        continue;
      }
      if (status === 400) {
        throw new VintedError(`Recherche refusée par Vinted (HTTP 400) : ${preview(body)}`, { status, code: 'bad_request' });
      }
      if (status === 404) {
        throw new VintedError(
          "L'API de recherche Vinted est introuvable (HTTP 404) : Vinted a peut-être modifié son site",
          { status, code: 'not_found' },
        );
      }
      throw new VintedError(`Erreur Vinted HTTP ${status} : ${preview(body)}`, { status, code: 'http' });
    }
    throw new VintedError('Vinted ne répond pas', { code: 'network' });
  }

  searchUrl({ query, priceMin, priceMax, conditionIds, perPage, page = 1 }) {
    const params = new URLSearchParams({
      search_text: query,
      order: 'newest_first',
      page: String(page),
      per_page: String(perPage),
      currency: this.currency,
    });
    if (priceMin !== null && priceMin !== undefined) params.set('price_from', String(priceMin));
    if (priceMax !== null && priceMax !== undefined) params.set('price_to', String(priceMax));
    if (conditionIds.length) params.set('attribute_ids[status]', conditionIds.join(','));
    return `${this.apiOrigin}/svc-catalogue/items?${params}`;
  }

  catalogUrl(query) {
    return `${this.webOrigin}/catalog?${new URLSearchParams({ search_text: query })}`;
  }

  async search({ query, priceMin = null, priceMax = null, conditionIds = [], perPage = 30, page = 1 }) {
    const useStatus = conditionIds.length > 0 && this.statusFilterAccepted;
    const base = { query, priceMin, priceMax, perPage, page };
    let data;
    try {
      data = await this.getJson(this.searchUrl({ ...base, conditionIds: useStatus ? conditionIds : [] }));
    } catch (err) {
      if (!useStatus || err.code !== 'bad_request') throw err;
      this.statusFilterAccepted = false;
      log.warn("Vinted refuse le filtre d'état : le tri par état se fera localement");
      data = await this.getJson(this.searchUrl({ ...base, conditionIds: [] }));
    }

    if (!data || !Array.isArray(data.items)) {
      throw new VintedError('Réponse Vinted inattendue (liste « items » absente)', { code: 'invalid_response' });
    }

    const unique = new Map();
    for (const raw of data.items) {
      const item = this.normalizeItem(raw);
      if (item && !unique.has(item.id)) unique.set(item.id, item);
    }
    const foreign = [...unique.values()].find((item) => item.currency !== this.currency);
    if (foreign && !this.currencyWarned) {
      this.currencyWarned = true;
      log.warn(`Vinted renvoie les prix en ${foreign.currency} au lieu de ${this.currency} : les prix et filtres de prix sont dans cette devise`);
    }
    const total = Number(data.pagination?.total_entries);
    return { items: [...unique.values()], total: Number.isFinite(total) ? total : null };
  }

  normalizeItem(raw) {
    if (!raw || typeof raw !== 'object' || raw.id === null || raw.id === undefined) return null;
    const web = this.webOrigin;
    const id = String(raw.id);
    const title = text(raw.title) || 'Article Vinted';

    const photoUrl = (p) => (p && typeof p === 'object' ? safeUrl(p.url || p.full_size_url, web) : null);
    const photos = [...new Set(
      [photoUrl(raw.photo), ...(Array.isArray(raw.photos) ? raw.photos.map(photoUrl) : [])].filter(Boolean),
    )];

    // Newer payloads describe brand/size/condition in "item_box" lines such as "M · Très bon état".
    const firstLine = text(raw.item_box?.first_line);
    const lineParts = text(raw.item_box?.second_line).split('·').map((p) => p.trim()).filter(Boolean);
    let boxCondition = '';
    let boxSize = '';
    for (const part of lineParts) {
      if (!boxCondition && conditionKeyFromLabel(part)) boxCondition = part;
      else if (!boxSize) boxSize = part;
    }

    const price = toAmount(raw.price);
    const totalPrice = toAmount(raw.total_item_price);
    const currency = [raw.price, raw.total_item_price]
      .map((p) => (p && typeof p === 'object' ? text(p.currency_code) : ''))
      .find(Boolean) || text(raw.currency) || this.currency;

    const timestamp = Number(raw.photo?.high_resolution?.timestamp);
    const nowSeconds = Date.now() / 1000;
    const createdAt = timestamp > 1_300_000_000 && timestamp < nowSeconds + 86_400
      ? new Date(timestamp * 1000).toISOString()
      : null;

    const user = raw.user && typeof raw.user === 'object' ? raw.user : {};
    const sellerId = user.id !== null && user.id !== undefined ? String(user.id) : null;

    return {
      id,
      title,
      url: safeUrl(raw.url || raw.path, web) || `${web}/items/${encodeURIComponent(id)}`,
      price,
      totalPrice,
      currency,
      brand: text(raw.brand_title) || text(raw.brand?.title) || text(raw.brand)
        || (firstLine && firstLine !== title ? firstLine : ''),
      size: text(raw.size_title) || text(raw.size?.title) || boxSize,
      condition: (typeof raw.status === 'string' ? raw.status.trim() : '') || text(raw.status_title) || boxCondition,
      statusId: Number.isInteger(raw.status_id) ? raw.status_id : null,
      photos,
      createdAt,
      favourites: Number.isFinite(raw.favourite_count) ? raw.favourite_count : null,
      seller: {
        id: sellerId,
        login: text(user.login),
        url: safeUrl(user.profile_url, web) || (sellerId ? `${web}/member/${encodeURIComponent(sellerId)}` : null),
      },
    };
  }
}
