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
    this.userCookie = config.cookie || '';
    this.lastRefresh = 0;
  }

  setCookie(cookie) {
    this.userCookie = cookie;
  }

  async refreshSession() {
    const now = Date.now();
    if (this.sessionCookie && now - this.lastRefresh < 5 * 60 * 1000) return;

    const res = await fetch(this.baseUrl, {
      headers: {
        'User-Agent': USER_AGENT,
        'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'fr-FR,fr;q=0.9',
      },
      redirect: 'manual',
    });

    const cookies = res.headers.getSetCookie?.() || [];
    for (const c of cookies) {
      const match = c.match(/_vinted_fr_session=([^;]+)/);
      if (match) {
        this.sessionCookie = match[1];
        this.lastRefresh = now;
        console.log('[Vinted] Session cookie rafraîchi');
        return;
      }
    }

    if (!this.sessionCookie) {
      console.warn('[Vinted] Impossible de récupérer le cookie de session');
    }
  }

  getCookieHeader() {
    if (this.userCookie) return this.userCookie;
    return this.sessionCookie ? `_vinted_fr_session=${this.sessionCookie}` : '';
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

    const res = await fetch(url, {
      headers: {
        'User-Agent': USER_AGENT,
        'Accept': 'application/json, text/plain, */*',
        'Accept-Language': 'fr-FR,fr;q=0.9',
        'Cookie': this.getCookieHeader(),
      },
    });

    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`Vinted API ${res.status}: ${text.slice(0, 200)}`);
    }

    return res.json();
  }

  async apiPost(path, body) {
    await this.refreshSession();

    if (!this.userCookie) {
      throw new Error('Cookie utilisateur requis pour les actions authentifiées');
    }

    const csrfRes = await fetch(`${this.baseUrl}/api/v2/users/current`, {
      headers: {
        'User-Agent': USER_AGENT,
        'Cookie': this.userCookie,
      },
    });
    const csrfCookies = csrfRes.headers.getSetCookie?.() || [];
    let csrfToken = '';
    for (const c of csrfCookies) {
      const m = c.match(/csrf_token=([^;]+)/);
      if (m) csrfToken = decodeURIComponent(m[1]);
    }

    const res = await fetch(`${this.baseUrl}${path}`, {
      method: 'POST',
      headers: {
        'User-Agent': USER_AGENT,
        'Accept': 'application/json, text/plain, */*',
        'Content-Type': 'application/json',
        'Cookie': this.userCookie,
        ...(csrfToken && { 'X-CSRF-Token': csrfToken }),
      },
      body: JSON.stringify(body),
    });

    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`Vinted POST ${res.status}: ${text.slice(0, 200)}`);
    }

    return res.json();
  }

  async testConnection() {
    try {
      await this.refreshSession();
      if (!this.userCookie) {
        return { ok: true, authenticated: false, message: 'Session publique active (recherche uniquement)' };
      }
      const data = await this.apiGet('/api/v2/users/current');
      const user = data.user || data;
      return {
        ok: true,
        authenticated: true,
        user: { id: user.id, login: user.login, photo: user.photo?.url },
        message: `Connecté : ${user.login}`,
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
