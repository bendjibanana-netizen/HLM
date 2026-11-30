import { matchesSearch, searchLabel } from './matcher.js';
import { fetchListings } from './listings.js';
import { createLogger, errorMessage } from './logger.js';

const log = createLogger('Revente');

const CACHE_TTL_MS = 30 * 60_000;
const FAILURE_TTL_MS = 5 * 60_000;
const PAGES = 2;
const PER_PAGE = 30;
export const MIN_SAMPLE = 5;

const round2 = (n) => Math.round(n * 100) / 100;

// A listing price people actually use: whole euros, half euros under 10.
export function recommendedPrice(median) {
  return median >= 10 ? Math.round(median) : Math.max(0.5, Math.round(median * 2) / 2);
}

function quantile(sorted, q) {
  const pos = (sorted.length - 1) * q;
  const lower = Math.floor(pos);
  const upper = Math.ceil(pos);
  return sorted[lower] + (sorted[upper] - sorted[lower]) * (pos - lower);
}

export function priceStats(prices) {
  const sorted = prices.filter((p) => Number.isFinite(p) && p > 0).sort((a, b) => a - b);
  if (!sorted.length) return { count: 0, median: null, low: null, high: null };
  return {
    count: sorted.length,
    median: round2(quantile(sorted, 0.5)),
    low: round2(quantile(sorted, 0.25)),
    high: round2(quantile(sorted, 0.75)),
  };
}

// market: price stats of similar listings, or null when the comparison is unavailable.
// marketEnabled=false means the user turned automatic estimation off.
export function buildResale(item, search, { market = null, marketEnabled = true } = {}) {
  const manual = search.resalePrice ?? null;
  if (!marketEnabled && manual === null) return null;

  const marketUsable = Boolean(market && market.count >= MIN_SAMPLE);
  const target = manual ?? (marketUsable ? recommendedPrice(market.median) : null);
  const cost = item.totalPrice ?? item.price;

  return {
    source: manual !== null ? 'manual' : marketUsable ? 'market' : null,
    target,
    market: marketEnabled ? market : undefined,
    marketUsable,
    cost,
    margin: target !== null && cost !== null ? round2(target - cost) : null,
    vsMarket: marketUsable && item.price !== null ? (item.price - market.median) / market.median : null,
  };
}

// Similar listings currently on sale (Vinted does not expose sold prices), cached per search.
export class ResaleEstimator {
  constructor() {
    this.cache = new Map();
    this.pending = new Map();
  }

  cacheKey(client, search) {
    return JSON.stringify([
      client.domain,
      search.query.toLowerCase(),
      search.brands.map((b) => b.toLowerCase()),
      search.conditions,
      search.exclude,
    ]);
  }

  async comparables(client, search) {
    const key = this.cacheKey(client, search);
    const cached = this.cache.get(key);
    if (cached && Date.now() < cached.expiresAt) return cached.items;
    if (this.pending.has(key)) return this.pending.get(key);

    const task = this.load(client, search)
      .then((items) => {
        this.cache.set(key, { items, expiresAt: Date.now() + CACHE_TTL_MS });
        return items;
      }, (err) => {
        log.warn(`Comparaison indisponible pour « ${searchLabel(search)} » : ${errorMessage(err)}`);
        this.cache.set(key, { items: null, expiresAt: Date.now() + FAILURE_TTL_MS });
        return null;
      })
      .finally(() => this.pending.delete(key));
    this.pending.set(key, task);
    return task;
  }

  async load(client, search) {
    // Same brands, keywords (all of them), conditions and exclusions as the search, without its price limits.
    const similar = { ...search, priceMin: null, priceMax: null, strict: true };
    const found = new Map();
    for (let page = 1; page <= PAGES; page++) {
      const { items, morePages } = await fetchListings(client, search, { withPrices: false, page, perPage: PER_PAGE });
      for (const item of items) {
        if (item.price !== null && matchesSearch(item, similar)) found.set(item.id, { id: item.id, price: item.price });
      }
      if (!morePages) break;
    }
    return [...found.values()];
  }

  async market(client, search, excludeId = null) {
    const items = await this.comparables(client, search);
    if (!items) return null;
    return priceStats(items.filter((c) => c.id !== excludeId).map((c) => c.price));
  }

  async estimate(client, search, item, { marketEnabled = true } = {}) {
    if (!marketEnabled) return buildResale(item, search, { marketEnabled: false });
    let market = null;
    try {
      market = await this.market(client, search, item.id);
    } catch (err) {
      log.warn(`Estimation impossible : ${errorMessage(err)}`);
    }
    return buildResale(item, search, { market });
  }
}
