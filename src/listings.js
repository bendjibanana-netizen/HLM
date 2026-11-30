import { CONDITIONS } from './constants.js';
import { searchTexts } from './matcher.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const BETWEEN_QUERIES_MS = 800;

// Runs the search's Vinted queries (one per brand) and merges the listings.
export async function fetchListings(client, search, { withPrices = true, page = 1, perPage = 30 } = {}) {
  const conditionIds = search.conditions.map((key) => CONDITIONS[key].id);
  const merged = new Map();
  let total = 0;
  let totalKnown = true;
  let morePages = false;

  const texts = searchTexts(search);
  for (let i = 0; i < texts.length; i++) {
    if (i > 0) await sleep(BETWEEN_QUERIES_MS);
    const result = await client.search({
      query: texts[i],
      priceMin: withPrices ? search.priceMin : null,
      priceMax: withPrices ? search.priceMax : null,
      conditionIds,
      perPage,
      page,
    });
    for (const item of result.items) if (!merged.has(item.id)) merged.set(item.id, item);
    if (result.total === null) totalKnown = false;
    else total += result.total;
    if (result.items.length >= perPage) morePages = true;
  }

  return { items: [...merged.values()], total: totalKnown ? total : null, morePages };
}
