import { searchLabel, searchTexts } from './matcher.js';
import { compareUrl } from './notifier.js';

// Snapshot of a listing as it was sent to Discord, for the dashboard feed.
export function feedEntry(item, search, resale, domain) {
  return {
    postedAt: new Date().toISOString(),
    id: item.id,
    title: item.title,
    url: item.url,
    price: item.price,
    totalPrice: item.totalPrice,
    currency: item.currency,
    brand: item.brand,
    size: item.size,
    condition: item.condition,
    photos: item.photos.slice(0, 4),
    createdAt: item.createdAt,
    favourites: item.favourites,
    seller: { login: item.seller?.login || '', url: item.seller?.url || null },
    searchId: search.id,
    searchLabel: searchLabel(search),
    priority: search.priority === true,
    compareUrl: compareUrl(domain, searchTexts(search)[0]),
    resale: resale ? {
      target: resale.target,
      source: resale.source,
      margin: resale.margin,
      vsMarket: resale.vsMarket,
      market: resale.marketUsable ? {
        count: resale.market.count, low: resale.market.low, high: resale.market.high, median: resale.market.median,
      } : null,
    } : null,
  };
}
