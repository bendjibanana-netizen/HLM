const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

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
    this.baseUrl = `https://${this.domain}`;
    this.sessionCookie = null;
    this.publicToken = null;
    this.userToken = null;
    this.csrfToken = null;
    this.userCookie = config.cookie || '';
    this.lastRefresh = 0;
  }

  setCookie(cookie) {
    this.userCookie = cookie;
    this.userToken = null;
    this.publicToken = null;
    this.csrfToken = null;
    this.lastRefresh = 0;
  }

  async refreshSession() {
    const now = Date.now();
    if (this.publicToken && now - this.lastRefresh < 4 * 60 * 1000) return;

    // --- Step 1: get a public session + OAuth token ---
    // Always fetch homepage first to get a valid session cookie
    try {
      const cookie = this.userCookie || '';
      const homeRes = await fetch(this.baseUrl, {
        headers: {
          'User-Agent': USER_AGENT,
          'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'fr-FR,fr;q=0.9',
          ...(cookie && { 'Cookie': cookie }),
        },
        redirect: 'follow',
      });

      // Grab session cookie from response
      const setCookies = homeRes.headers.getSetCookie?.() || [];
      for (const c of setCookies) {
        const m = c.match(/_vinted_fr_session=([^;]+)/);
        if (m) this.sessionCookie = m[1];
        const ct = c.match(/csrf_token=([^;]+)/);
        if (ct) this.csrfToken = decodeURIComponent(ct[1]);
      }

      // Also extract from user-provided cookies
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

      // Try to extract user access token from page HTML
      if (this.userCookie) {
        const html = await homeRes.text();
        const patterns = [
          /"accessToken"\s*:\s*"([^"]+)"/,
          /"access_token"\s*:\s*"([^"]+)"/,
          /VINTED_ACCESS_TOKEN\s*=\s*"([^"]+)"/,
          /"anon_id".*?"token"\s*:\s*"([^"]{20,})"/s,
        ];
        for (const p of patterns) {
          const m = html.match(p);
          if (m) {
            this.userToken = m[1];
            console.log('[Vinted] Token utilisateur extrait de la page');
            break;
          }
        }

        // Extract CSRF from meta tag
        if (!this.csrfToken) {
          const csrfMatch = html.match(/<meta\s+name="csrf-token"\s+content="([^"]+)"/);
          if (csrfMatch) this.csrfToken = csrfMatch[1];
        }
      }
    } catch (err) {
      console.warn('[Vinted] Erreur homepage:', err.message);
    }

    // --- Step 2: get OAuth public token ---
    const cookieForOAuth = this.userCookie
      || (this.sessionCookie ? `_vinted_fr_session=${this.sessionCookie}` : '');

    try {
      const tokenRes = await fetch(`${this.baseUrl}/oauth/token`, {
        method: 'POST',
        headers: {
          'User-Agent': USER_AGENT,
          'Content-Type': 'application/x-www-form-urlencoded',
          'Accept': 'application/json',
          ...(cookieForOAuth && { 'Cookie': cookieForOAuth }),
        },
        body: 'grant_type=client_credentials&client_id=web&scope=public',
      });

      if (tokenRes.ok) {
        const data = await tokenRes.json();
        if (data.access_token) {
          this.publicToken = data.access_token;
          this.lastRefresh = now;
          console.log('[Vinted] Token OAuth public obtenu');

          const setCookies = tokenRes.headers.getSetCookie?.() || [];
          for (const c of setCookies) {
            const m = c.match(/_vinted_fr_session=([^;]+)/);
            if (m) this.sessionCookie = m[1];
          }
        }
      }
    } catch (err) {
      console.warn('[Vinted] OAuth échoué:', err.message);
    }

    if (!this.publicToken) {
      console.warn('[Vinted] Aucun token obtenu');
    }
  }

  buildHeaders({ auth = 'auto', isPost = false } = {}) {
    const headers = {
      'User-Agent': USER_AGENT,
      'Accept': 'application/json, text/plain, */*',
      'Accept-Language': 'fr-FR,fr;q=0.9',
      'Referer': `${this.baseUrl}/`,
      'Origin': this.baseUrl,
    };

    // Choose the right token
    if (auth === 'user' && this.userToken) {
      headers['Authorization'] = `Bearer ${this.userToken}`;
    } else if (auth === 'cookie-only') {
      // No Authorization header - rely on cookies only
    } else if (auth === 'public' || auth === 'auto') {
      const token = this.userToken || this.publicToken;
      if (token) headers['Authorization'] = `Bearer ${token}`;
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

  async apiGet(path, params = {}) {
    await this.refreshSession();

    const url = new URL(`${this.baseUrl}${path}`);
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== null && v !== '') {
        if (Array.isArray(v)) {
          v.forEach(val => url.searchParams.append(`${k}[]`, val));
        } else {
          url.searchParams.set(k, v);
        }
      }
    }

    let res = await fetch(url, { headers: this.buildHeaders() });

    if (res.status === 401) {
      this.publicToken = null;
      this.userToken = null;
      this.lastRefresh = 0;
      await this.refreshSession();
      res = await fetch(url, { headers: this.buildHeaders() });
    }

    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`Vinted API ${res.status}: ${text.slice(0, 300)}`);
    }

    return res.json();
  }

  async apiPost(path, body) {
    await this.refreshSession();

    if (!this.userCookie) {
      throw new Error('Cookies utilisateur requis pour les actions authentifiées');
    }

    const headers = this.buildHeaders({ isPost: true });
    headers['Content-Type'] = 'application/json';

    let res = await fetch(`${this.baseUrl}${path}`, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
    });

    // Retry with cookie-only auth if Bearer token is rejected
    if (res.status === 401) {
      const cookieHeaders = this.buildHeaders({ auth: 'cookie-only', isPost: true });
      cookieHeaders['Content-Type'] = 'application/json';
      res = await fetch(`${this.baseUrl}${path}`, {
        method: 'POST',
        headers: cookieHeaders,
        body: JSON.stringify(body),
      });
    }

    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`Vinted POST ${res.status}: ${text.slice(0, 300)}`);
    }

    return res.json();
  }

  async testConnection() {
    try {
      await this.refreshSession();

      const result = {
        ok: false,
        authenticated: false,
        searchWorks: false,
        message: '',
      };

      // --- Test 1: search works? ---
      try {
        const searchData = await this.apiGet('/api/v2/catalog/items', {
          search_text: 'test',
          per_page: 1,
        });
        if (searchData.items) {
          result.ok = true;
          result.searchWorks = true;
        }
      } catch (err) {
        console.warn('[Vinted] Test recherche échoué:', err.message);
        result.message = `Recherche échouée: ${err.message}`;
        return result;
      }

      if (!this.userCookie) {
        result.message = 'Recherche OK (token public) - collez vos cookies pour lier votre compte';
        return result;
      }

      // --- Test 2: user authentication ---
      // Try multiple approaches to get user info
      const authMethods = [
        { label: 'Bearer + cookies', auth: 'auto' },
        { label: 'Cookies seuls', auth: 'cookie-only' },
      ];

      if (this.userToken) {
        authMethods.unshift({ label: 'Token utilisateur', auth: 'user' });
      }

      for (const method of authMethods) {
        try {
          const headers = this.buildHeaders({ auth: method.auth });
          const res = await fetch(`${this.baseUrl}/api/v2/users/current`, { headers });
          if (res.ok) {
            const data = await res.json();
            const user = data.user || data;
            if (user?.id && user?.login) {
              result.authenticated = true;
              result.user = { id: user.id, login: user.login, photo: user.photo?.url };
              result.message = `Connecté : ${user.login} (${method.label})`;
              console.log(`[Vinted] Authentifié via: ${method.label}`);
              return result;
            }
          }
        } catch {
          // try next method
        }
      }

      result.message = 'Recherche OK mais compte non lié. Assurez-vous d\'être connecté sur vinted.fr, puis recopiez les cookies depuis Network > Headers.';
      return result;
    } catch (err) {
      return { ok: false, authenticated: false, searchWorks: false, message: err.message };
    }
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
      params.status_ids = statusIds;
    }

    const data = await this.apiGet('/api/v2/catalog/items', params);
    return {
      items: (data.items || []).map(item => ({
        id: item.id,
        title: item.title,
        price: parseFloat(item.price || item.total_item_price || '0'),
        currency: item.currency || 'EUR',
        url: `${this.baseUrl}/items/${item.id}`,
        photo: item.photo?.url || null,
        photos: (item.photos || []).map(p => p.url),
        brand: item.brand_title || '',
        size: item.size_title || '',
        status: item.status,
        favouriteCount: item.favourite_count || 0,
        user: {
          id: item.user?.id,
          login: item.user?.login,
        },
      })),
      totalEntries: data.pagination?.total_entries || 0,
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
