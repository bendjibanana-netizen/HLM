const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const BROWSER_HEADERS = {
  'User-Agent': USER_AGENT,
  'Accept': 'application/json, text/plain, */*',
  'Accept-Language': 'fr-FR,fr;q=0.9,en-US;q=0.8,en;q=0.7',
  'DNT': '1',
  'Connection': 'keep-alive',
  'Sec-Fetch-Dest': 'empty',
  'Sec-Fetch-Mode': 'cors',
  'Sec-Fetch-Site': 'same-site',
  'sec-ch-ua': '"Google Chrome";v="131", "Chromium";v="131", "Not_A Brand";v="24"',
  'sec-ch-ua-mobile': '?0',
  'sec-ch-ua-platform': '"Windows"',
};

const ETATS = {
  'neuf_etiquette': { ids: [6], label: 'Neuf avec étiquette' },
  'neuf':           { ids: [1], label: 'Neuf sans étiquette' },
  'tres_bon':       { ids: [2], label: 'Très bon état' },
  'bon':            { ids: [3], label: 'Bon état' },
  'satisfaisant':   { ids: [4], label: 'Satisfaisant' },
};

export { ETATS };

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

export class VintedClient {
  constructor(config) {
    this.domain = config.domain || 'www.vinted.fr';
    // Extract TLD for api host: www.vinted.fr -> vinted.fr
    const tld = this.domain.replace(/^www\./, '');
    this.baseUrl = `https://${this.domain}`;
    this.apiUrl = `https://api.${tld}`;
    this.accessToken = null;
    this.csrfToken = null;
    this.anonId = null;
    this.userCookie = config.cookie || '';
    this.jar = new Map();
    this.lastRefresh = 0;
  }

  get sessionCookie() {
    return [...this.jar.keys()].find(k => k.endsWith('_session')) ? 'ok' : null;
  }

  setCookie(cookie) {
    this.userCookie = cookie;
    this.invalidate();
  }

  invalidate() {
    this.accessToken = null;
    this.csrfToken = null;
    this.anonId = null;
    this.jar.clear();
    this.lastRefresh = 0;
  }

  absorbCookies(res) {
    for (const c of res.headers.getSetCookie?.() || []) {
      const pair = c.split(';')[0];
      const eq = pair.indexOf('=');
      if (eq <= 0) continue;
      const name = pair.slice(0, eq).trim();
      const value = pair.slice(eq + 1).trim();
      if (!value || /max-age=0/i.test(c)) this.jar.delete(name);
      else this.jar.set(name, value);
    }
  }

  jarHeader() {
    return [...this.jar].map(([k, v]) => `${k}=${v}`).join('; ');
  }

  async refreshSession(force = false) {
    const now = Date.now();
    if (!force && this.accessToken && now - this.lastRefresh < 4 * 60 * 1000) return;

    // Fresh anonymous session every time: stale browser cookies cause 401 on svc-catalogue
    this.invalidate();
    console.log('[Vinted] Récupération session...');

    try {
      const homeRes = await fetch(this.baseUrl, {
        headers: {
          ...BROWSER_HEADERS,
          'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'Sec-Fetch-Dest': 'document',
          'Sec-Fetch-Mode': 'navigate',
          'Sec-Fetch-Site': 'none',
          'Sec-Fetch-User': '?1',
          'Upgrade-Insecure-Requests': '1',
        },
        redirect: 'follow',
      });
      console.log(`[Vinted] Homepage: ${homeRes.status}`);
      this.absorbCookies(homeRes);
    } catch (err) {
      console.warn('[Vinted] Erreur homepage:', err.message);
    }

    this.anonId = this.jar.get('anon_id') || null;
    const csrf = this.jar.get('csrf_token');
    if (csrf) this.csrfToken = decodeURIComponent(csrf);

    const webToken = this.jar.get('access_token_web');
    if (webToken) {
      this.accessToken = webToken;
      this.lastRefresh = now;
      console.log('[Vinted] Token web obtenu');
      return;
    }

    try {
      console.log('[Vinted] Pas de access_token_web, tentative OAuth...');
      const tokenRes = await fetch(`${this.baseUrl}/oauth/token`, {
        method: 'POST',
        headers: {
          ...BROWSER_HEADERS,
          'Content-Type': 'application/x-www-form-urlencoded',
          'Referer': `${this.baseUrl}/`,
          'Origin': this.baseUrl,
          'Sec-Fetch-Site': 'same-origin',
          ...(this.jar.size && { 'Cookie': this.jarHeader() }),
        },
        body: 'grant_type=client_credentials&client_id=web&scope=public',
      });
      console.log(`[Vinted] OAuth: ${tokenRes.status}`);
      this.absorbCookies(tokenRes);

      if (tokenRes.ok) {
        const data = await tokenRes.json();
        if (data.access_token) {
          this.accessToken = data.access_token;
          this.lastRefresh = now;
          console.log('[Vinted] Token OAuth obtenu');
          return;
        }
      } else {
        const text = await tokenRes.text().catch(() => '');
        console.warn(`[Vinted] OAuth échoué ${tokenRes.status}: ${text.slice(0, 200)}`);
      }
    } catch (err) {
      console.warn('[Vinted] OAuth erreur:', err.message);
    }

    const userToken = this.userCookie.match(/(?:^|;\s*)access_token_web=([^;]+)/)?.[1];
    if (userToken) {
      this.accessToken = userToken;
      this.lastRefresh = now;
      console.warn('[Vinted] Utilisation du token des cookies collés (peut être expiré)');
      return;
    }

    console.warn('[Vinted] Aucun token obtenu');
  }

  buildHeaders({ isPost = false } = {}) {
    const headers = { ...BROWSER_HEADERS };

    if (this.accessToken) headers['Authorization'] = `Bearer ${this.accessToken}`;
    if (this.anonId) headers['x-anon-id'] = this.anonId;

    const cookie = isPost ? this.userCookie : this.jarHeader();
    if (cookie) headers['Cookie'] = cookie;

    if (isPost && this.csrfToken) headers['X-CSRF-Token'] = this.csrfToken;

    return headers;
  }

  async catalogGet(path, params = {}) {
    await this.refreshSession();

    // New endpoint: api.vinted.fr/svc-catalogue/...
    const url = new URL(`${this.apiUrl}${path}`);
    for (const [k, v] of Object.entries(params)) {
      if (v === undefined || v === null || v === '') continue;
      if (Array.isArray(v)) {
        if (v.length === 0) continue;
        v.forEach(val => url.searchParams.append(`${k}[]`, val));
      } else {
        url.searchParams.set(k, v);
      }
    }

    const send = () => fetch(url, {
      headers: { ...this.buildHeaders(), 'Referer': `${this.baseUrl}/`, 'Origin': this.baseUrl },
    });

    let res = await send();
    for (let attempt = 0; attempt < 2 && (res.status === 401 || res.status === 403); attempt++) {
      console.warn(`[Vinted] Catalogue ${res.status}, nouvelle session (essai ${attempt + 1}/2)`);
      await sleep(1500 * (attempt + 1));
      await this.refreshSession(true);
      res = await send();
    }

    if (!res.ok) {
      const text = await res.text().catch(() => '');
      const preview = text.includes('<!DOCTYPE')
        ? `(page HTML "${text.match(/<title>([^<]*)/)?.[1] || '?'}")`
        : text.slice(0, 200);
      throw new Error(`Catalogue ${res.status}: ${preview}`);
    }

    return res.json();
  }

  async apiGet(path, params = {}) {
    await this.refreshSession();

    const url = new URL(`${this.baseUrl}${path}`);
    for (const [k, v] of Object.entries(params)) {
      if (v === undefined || v === null || v === '') continue;
      if (Array.isArray(v)) {
        if (v.length === 0) continue;
        v.forEach(val => url.searchParams.append(`${k}[]`, val));
      } else {
        url.searchParams.set(k, v);
      }
    }

    const send = () => fetch(url, {
      headers: { ...this.buildHeaders(), 'Referer': `${this.baseUrl}/`, 'Origin': this.baseUrl, 'Sec-Fetch-Site': 'same-origin' },
    });

    let res = await send();
    if (res.status === 401) {
      await this.refreshSession(true);
      res = await send();
    }

    if (!res.ok) {
      const text = await res.text().catch(() => '');
      const preview = text.includes('<!DOCTYPE')
        ? `(page HTML "${text.match(/<title>([^<]*)/)?.[1] || '?'}")`
        : text.slice(0, 200);
      throw new Error(`Vinted API ${res.status}: ${preview}`);
    }

    return res.json();
  }

  async apiPost(path, body) {
    await this.refreshSession();

    if (!this.userCookie) {
      throw new Error('Cookies utilisateur requis pour les actions authentifiées');
    }

    const headers = {
      ...this.buildHeaders({ isPost: true }),
      'Content-Type': 'application/json',
      'Referer': `${this.baseUrl}/`,
      'Origin': this.baseUrl,
      'Sec-Fetch-Site': 'same-origin',
    };

    const res = await fetch(`${this.baseUrl}${path}`, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
    });

    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`Vinted POST ${res.status}: ${text.slice(0, 300)}`);
    }

    return res.json();
  }

  async testConnection() {
    const result = {
      ok: false,
      authenticated: false,
      searchWorks: false,
      message: '',
      details: [],
    };

    try {
      await this.refreshSession();
    } catch (err) {
      result.message = `Erreur connexion: ${err.message}`;
      return result;
    }

    result.details.push(this.accessToken ? 'Token: OK' : 'Token: absent');
    result.details.push(this.sessionCookie ? 'Session: OK' : 'Session: absente');

    if (!this.accessToken && !this.sessionCookie) {
      result.message = 'Impossible d\'obtenir un token Vinted.';
      return result;
    }

    // Test search on new svc-catalogue endpoint
    try {
      const data = await this.catalogGet('/svc-catalogue/items', {
        search_text: 'nike',
        per_page: 1,
        order: 'newest_first',
      });
      if (data.items) {
        result.ok = true;
        result.searchWorks = true;
        result.details.push(`Recherche: OK (${data.pagination?.total_entries || '?'} résultats)`);
      }
    } catch (err) {
      result.details.push(`Recherche: ${err.message}`);
      console.error('[Vinted] Test recherche:', err.message);
      result.message = `Recherche échouée: ${err.message}`;
      return result;
    }

    result.message = `Recherche OK (${result.details.join(' | ')})`;
    return result;
  }

  async search({ query, priceMax, statusIds, page = 1, perPage = 20 }) {
    const params = {
      search_text: query,
      price_to: priceMax,
      order: 'newest_first',
      page,
      per_page: perPage,
    };

    if (statusIds?.length) {
      params['attribute_ids[status]'] = statusIds;
    }

    const data = await this.catalogGet('/svc-catalogue/items', params);

    // Debug: log first item structure to find field names
    if (data.items?.[0] && !this._debugLogged) {
      this._debugLogged = true;
      console.log('[Vinted] Structure item:', JSON.stringify(data.items[0], null, 2).slice(0, 1500));
    }

    return {
      items: (data.items || []).map(item => {
        const rawPrice = item.price || item.total_item_price;
        const price = typeof rawPrice === 'object'
          ? parseFloat(rawPrice.amount || rawPrice.value || '0')
          : parseFloat(rawPrice || '0');

        return {
          id: item.id,
          title: item.title,
          price,
          currency: (typeof rawPrice === 'object' ? rawPrice.currency_code : item.currency) || 'EUR',
          url: item.url || `${this.baseUrl}/items/${item.id}`,
          photo: item.photo?.url || item.photo?.full_size_url || item.photos?.[0]?.url || null,
          photos: (item.photos || []).map(p => p.url || p.full_size_url).filter(Boolean),
          brand: item.brand_title || item.brand?.title || item.brand || '',
          size: item.size_title || item.size?.title || item.size || '',
          status: item.status,
          favouriteCount: item.favourite_count || item.favourites_count || 0,
          user: {
            id: item.user?.id,
            login: item.user?.login,
          },
        };
      }),
      totalEntries: data.pagination?.total_entries || data.total_entries || 0,
    };
  }

  async sendMessage(recipientId, message) {
    return this.apiPost('/api/v2/conversations', {
      recipient_id: recipientId,
      message_body: message,
    });
  }

  async makeOffer(itemId, price) {
    return this.apiPost('/api/v2/transactions', {
      item_id: itemId,
      offer_price: price,
    });
  }
}
