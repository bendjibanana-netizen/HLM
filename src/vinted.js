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
    this.accessToken = null;
    this.csrfToken = null;
    this.userCookie = config.cookie || '';
    this.lastRefresh = 0;
  }

  setCookie(cookie) {
    this.userCookie = cookie;
    this.accessToken = null;
    this.csrfToken = null;
    this.lastRefresh = 0;
  }

  extractCsrfToken(cookieStr) {
    const m = cookieStr.match(/(?:^|;\s*)csrf_token=([^;]+)/);
    return m ? decodeURIComponent(m[1]) : null;
  }

  async refreshSession() {
    const now = Date.now();
    if (this.accessToken && now - this.lastRefresh < 4 * 60 * 1000) return;

    // Extract CSRF token from user cookies
    if (this.userCookie) {
      this.csrfToken = this.extractCsrfToken(this.userCookie);
    }

    // When user provided cookies, fetch the page WITH their cookies
    // to get a user-specific access token (not a public one)
    if (this.userCookie) {
      try {
        const pageRes = await fetch(this.baseUrl, {
          headers: {
            'User-Agent': USER_AGENT,
            'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
            'Accept-Language': 'fr-FR,fr;q=0.9',
            'Cookie': this.userCookie,
          },
        });
        const html = await pageRes.text();

        // Look for user-specific token embedded in page data
        const tokenMatch = html.match(/"accessToken"\s*:\s*"([^"]+)"/)
          || html.match(/"access_token"\s*:\s*"([^"]+)"/)
          || html.match(/VINTED_ACCESS_TOKEN\s*=\s*"([^"]+)"/)
          || html.match(/"token"\s*:\s*"([^"]{20,})"/)
          || html.match(/Bearer\s+([A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)/);
        if (tokenMatch) {
          this.accessToken = tokenMatch[1];
          this.lastRefresh = now;
          console.log('[Vinted] Token utilisateur extrait de la page');
          return;
        }

        // Try extracting CSRF from HTML meta tag
        if (!this.csrfToken) {
          const csrfMatch = html.match(/<meta\s+name="csrf-token"\s+content="([^"]+)"/)
            || html.match(/<meta\s+content="([^"]+)"\s+name="csrf-token"/);
          if (csrfMatch) this.csrfToken = csrfMatch[1];
        }

        // Update session cookie from response
        const setCookies = pageRes.headers.getSetCookie?.() || [];
        for (const c of setCookies) {
          const m = c.match(/_vinted_fr_session=([^;]+)/);
          if (m) this.sessionCookie = m[1];
          if (!this.csrfToken) {
            const ct = c.match(/csrf_token=([^;]+)/);
            if (ct) this.csrfToken = decodeURIComponent(ct[1]);
          }
        }

        console.warn('[Vinted] Token utilisateur non trouvé dans la page, tentative OAuth...');
      } catch (err) {
        console.warn('[Vinted] Extraction page échoué:', err.message);
      }
    }

    // Get session cookie from homepage (anonymous)
    if (!this.sessionCookie && !this.userCookie) {
      try {
        const res = await fetch(this.baseUrl, {
          headers: {
            'User-Agent': USER_AGENT,
            'Accept': 'text/html,application/xhtml+xml',
            'Accept-Language': 'fr-FR,fr;q=0.9',
          },
          redirect: 'manual',
        });
        const setCookies = res.headers.getSetCookie?.() || [];
        for (const c of setCookies) {
          const m = c.match(/_vinted_fr_session=([^;]+)/);
          if (m) this.sessionCookie = m[1];
        }
      } catch (err) {
        console.warn('[Vinted] Erreur récupération session:', err.message);
      }
    }

    // Extract session cookie from user cookie string
    if (this.userCookie && !this.sessionCookie) {
      const m = this.userCookie.match(/_vinted_fr_session=([^;]+)/);
      if (m) this.sessionCookie = m[1];
    }

    const cookie = this.userCookie
      || (this.sessionCookie ? `_vinted_fr_session=${this.sessionCookie}` : '');

    // Try OAuth token endpoint (gives public token, works for search)
    try {
      const tokenRes = await fetch(`${this.baseUrl}/oauth/token`, {
        method: 'POST',
        headers: {
          'User-Agent': USER_AGENT,
          'Content-Type': 'application/x-www-form-urlencoded',
          'Accept': 'application/json',
          ...(cookie && { 'Cookie': cookie }),
        },
        body: 'grant_type=client_credentials&client_id=web&scope=public',
      });

      if (tokenRes.ok) {
        const data = await tokenRes.json();
        if (data.access_token) {
          this.accessToken = data.access_token;
          this.lastRefresh = now;
          console.log('[Vinted] Token OAuth public obtenu');

          const setCookies = tokenRes.headers.getSetCookie?.() || [];
          for (const c of setCookies) {
            const m = c.match(/_vinted_fr_session=([^;]+)/);
            if (m) this.sessionCookie = m[1];
          }
          return;
        }
      }
    } catch (err) {
      console.warn('[Vinted] OAuth token échoué:', err.message);
    }

    if (!this.accessToken) {
      console.warn('[Vinted] Aucun token obtenu, les requêtes risquent d\'échouer');
    }
  }

  buildHeaders(isPost = false) {
    const headers = {
      'User-Agent': USER_AGENT,
      'Accept': 'application/json, text/plain, */*',
      'Accept-Language': 'fr-FR,fr;q=0.9',
    };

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
      this.accessToken = null;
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
      throw new Error('Cookies utilisateur requis pour les actions authentifiées (messages, offres)');
    }

    const headers = this.buildHeaders(true);
    headers['Content-Type'] = 'application/json';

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
    try {
      await this.refreshSession();

      if (!this.accessToken && !this.sessionCookie) {
        return { ok: false, authenticated: false, message: 'Impossible de se connecter à Vinted' };
      }

      if (!this.userCookie) {
        return {
          ok: true,
          authenticated: false,
          message: `Session publique active${this.accessToken ? ' (token OK)' : ''} - recherche uniquement`,
        };
      }

      // Test authenticated session with user cookies
      try {
        const data = await this.apiGet('/api/v2/users/current');
        const user = data.user || data;
        if (user?.id && user?.login) {
          return {
            ok: true,
            authenticated: true,
            user: { id: user.id, login: user.login, photo: user.photo?.url },
            message: `Connecté : ${user.login}`,
          };
        }
      } catch (err) {
        console.warn('[Vinted] Test utilisateur échoué:', err.message);
      }

      // Cookies present but can't authenticate - still useful for search
      return {
        ok: true,
        authenticated: false,
        message: 'Cookies reçus mais authentification échouée. Vérifiez que vous êtes bien connecté sur vinted.fr et réessayez l\'extraction.',
      };
    } catch (err) {
      return { ok: false, authenticated: false, message: err.message };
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
