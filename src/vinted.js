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
    this.userCookie = config.cookie || '';
    this.lastRefresh = 0;
  }

  setCookie(cookie) {
    this.userCookie = cookie;
    this.accessToken = null;
    this.lastRefresh = 0;
  }

  async refreshSession() {
    const now = Date.now();
    if (this.accessToken && now - this.lastRefresh < 4 * 60 * 1000) return;

    const cookieToUse = this.userCookie || '';

    // Step 1: get session cookie from homepage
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

    // If user provided cookies, extract session cookie from them
    if (this.userCookie && !this.sessionCookie) {
      const m = this.userCookie.match(/_vinted_fr_session=([^;]+)/);
      if (m) this.sessionCookie = m[1];
    }

    const cookie = cookieToUse || (this.sessionCookie ? `_vinted_fr_session=${this.sessionCookie}` : '');

    // Step 2: get OAuth access token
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
          console.log('[Vinted] Token OAuth obtenu');

          // Update session cookie from token response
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

    // Step 3: fallback - try to extract token from page HTML
    try {
      const pageRes = await fetch(this.baseUrl, {
        headers: {
          'User-Agent': USER_AGENT,
          'Accept': 'text/html',
          ...(cookie && { 'Cookie': cookie }),
        },
      });
      const html = await pageRes.text();

      const tokenMatch = html.match(/"accessToken"\s*:\s*"([^"]+)"/)
        || html.match(/"access_token"\s*:\s*"([^"]+)"/)
        || html.match(/Bearer\s+([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)/);
      if (tokenMatch) {
        this.accessToken = tokenMatch[1];
        this.lastRefresh = now;
        console.log('[Vinted] Token extrait de la page');
        return;
      }

      // Update session cookie from page response
      const setCookies = pageRes.headers.getSetCookie?.() || [];
      for (const c of setCookies) {
        const m = c.match(/_vinted_fr_session=([^;]+)/);
        if (m) this.sessionCookie = m[1];
      }
    } catch (err) {
      console.warn('[Vinted] Extraction token page échoué:', err.message);
    }

    if (!this.accessToken) {
      console.warn('[Vinted] Aucun token obtenu, les requêtes risquent d\'échouer');
    }
  }

  buildHeaders() {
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

    // On 401, force token refresh and retry once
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

    const headers = this.buildHeaders();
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

      // Test authenticated session
      try {
        const data = await this.apiGet('/api/v2/users/current');
        const user = data.user || data;
        return {
          ok: true,
          authenticated: true,
          user: { id: user.id, login: user.login, photo: user.photo?.url },
          message: `Connecté : ${user.login}`,
        };
      } catch {
        return {
          ok: true,
          authenticated: false,
          message: `Token OK mais cookies expirés - refaites l'extraction`,
        };
      }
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
