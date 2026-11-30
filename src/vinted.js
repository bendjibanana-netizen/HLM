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

export class VintedClient {
  constructor(config) {
    this.domain = config.domain || 'www.vinted.fr';
    // Extract TLD for api host: www.vinted.fr -> vinted.fr
    const tld = this.domain.replace(/^www\./, '');
    this.baseUrl = `https://${this.domain}`;
    this.apiUrl = `https://api.${tld}`;
    this.accessToken = null;
    this.csrfToken = null;
    this.userCookie = config.cookie || '';
    this.sessionCookie = null;
    this.lastRefresh = 0;
  }

  setCookie(cookie) {
    this.userCookie = cookie;
    this.accessToken = null;
    this.csrfToken = null;
    this.sessionCookie = null;
    this.lastRefresh = 0;
  }

  async refreshSession() {
    const now = Date.now();
    if (this.accessToken && now - this.lastRefresh < 4 * 60 * 1000) return;

    const cookie = this.userCookie || '';

    // Step 1: visit homepage to get session cookie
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
          ...(cookie && { 'Cookie': cookie }),
        },
        redirect: 'follow',
      });

      console.log(`[Vinted] Homepage: ${homeRes.status}`);

      const setCookies = homeRes.headers.getSetCookie?.() || [];
      for (const c of setCookies) {
        const m = c.match(/_vinted_fr_session=([^;]+)/);
        if (m) this.sessionCookie = m[1];
        const ct = c.match(/csrf_token=([^;]+)/);
        if (ct) this.csrfToken = decodeURIComponent(ct[1]);
      }

      if (this.userCookie) {
        if (!this.sessionCookie) {
          const m = this.userCookie.match(/_vinted_fr_session=([^;]+)/);
          if (m) this.sessionCookie = m[1];
        }
        if (!this.csrfToken) {
          const ct = this.userCookie.match(/(?:^|;\s*)csrf_token=([^;]+)/);
          if (ct) this.csrfToken = decodeURIComponent(ct[1]);
        }
      }
    } catch (err) {
      console.warn('[Vinted] Erreur homepage:', err.message);
    }

    // Step 2: get OAuth token
    const oauthCookie = this.userCookie
      || (this.sessionCookie ? `_vinted_fr_session=${this.sessionCookie}` : '');

    if (!oauthCookie) {
      console.warn('[Vinted] Pas de cookie session, OAuth impossible');
      return;
    }

    try {
      console.log('[Vinted] Tentative OAuth...');
      const tokenRes = await fetch(`${this.baseUrl}/oauth/token`, {
        method: 'POST',
        headers: {
          ...BROWSER_HEADERS,
          'Content-Type': 'application/x-www-form-urlencoded',
          'Referer': `${this.baseUrl}/`,
          'Origin': this.baseUrl,
          'Sec-Fetch-Site': 'same-origin',
          'Cookie': oauthCookie,
        },
        body: 'grant_type=client_credentials&client_id=web&scope=public',
      });

      console.log(`[Vinted] OAuth: ${tokenRes.status}`);

      if (tokenRes.ok) {
        const data = await tokenRes.json();
        if (data.access_token) {
          this.accessToken = data.access_token;
          this.lastRefresh = now;
          console.log('[Vinted] Token OAuth obtenu');

          const setCookies = tokenRes.headers.getSetCookie?.() || [];
          for (const c of setCookies) {
            const m = c.match(/_vinted_fr_session=([^;]+)/);
            if (m) this.sessionCookie = m[1];
          }
          return;
        }
      } else {
        const text = await tokenRes.text().catch(() => '');
        console.warn(`[Vinted] OAuth échoué ${tokenRes.status}: ${text.slice(0, 200)}`);
      }
    } catch (err) {
      console.warn('[Vinted] OAuth erreur:', err.message);
    }

    console.warn('[Vinted] Aucun token obtenu');
  }

  buildHeaders({ isPost = false } = {}) {
    const headers = { ...BROWSER_HEADERS };

    if (this.accessToken) {
      headers['Authorization'] = `Bearer ${this.accessToken}`;
    }

    const cookie = this.userCookie
      || (this.sessionCookie ? `_vinted_fr_session=${this.sessionCookie}` : '');
    if (cookie) {
      headers['Cookie'] = cookie;
    }

    if (isPost && this.csrfToken) {
      headers['X-CSRF-Token'] = this.csrfToken;
    }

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

    const headers = {
      ...this.buildHeaders(),
      'Referer': `${this.baseUrl}/`,
      'Origin': this.baseUrl,
    };

    let res = await fetch(url, { headers });

    if (res.status === 401) {
      this.accessToken = null;
      this.lastRefresh = 0;
      await this.refreshSession();
      headers['Authorization'] = this.accessToken ? `Bearer ${this.accessToken}` : undefined;
      res = await fetch(url, { headers });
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

    const headers = {
      ...this.buildHeaders(),
      'Referer': `${this.baseUrl}/`,
      'Origin': this.baseUrl,
      'Sec-Fetch-Site': 'same-origin',
    };

    let res = await fetch(url, { headers });

    if (res.status === 401) {
      this.accessToken = null;
      this.lastRefresh = 0;
      await this.refreshSession();
      res = await fetch(url, { headers: { ...this.buildHeaders(), 'Referer': `${this.baseUrl}/`, 'Origin': this.baseUrl, 'Sec-Fetch-Site': 'same-origin' } });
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
