import { CONDITIONS } from './constants.js';

export function normalizeText(value) {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

export function words(value) {
  return normalizeText(value).split(/[^\p{L}\p{N}]+/u).filter((w) => w.length >= 2);
}

function tokens(value) {
  return normalizeText(value).split(/[^\p{L}\p{N}]+/u).filter(Boolean);
}

// "Zara" matches "ZARA", "Zara Kids", "H&M" matches "h&m"; "Levi's" matches "Levis".
export function brandMatches(text, brand) {
  const wanted = tokens(brand);
  if (!wanted.length) return false;
  const have = tokens(text);
  if (` ${have.join(' ')} `.includes(` ${wanted.join(' ')} `)) return true;
  const compact = (list) => list.join('');
  return compact(have) === compact(wanted);
}

export function searchLabel(search) {
  const brands = search.brands.join(' / ');
  if (brands && search.query) return `${brands} · ${search.query}`;
  return brands || search.query;
}

// One Vinted text search per brand ("Zara doudoune"), or just the keywords.
export function searchTexts(search) {
  if (!search.brands.length) return [search.query];
  return search.brands.map((brand) => `${brand} ${search.query}`.trim());
}

const CONDITION_BY_LABEL = new Map(
  Object.entries(CONDITIONS).map(([key, c]) => [normalizeText(c.label), key]),
);

export function conditionKeyFromLabel(label) {
  return CONDITION_BY_LABEL.get(normalizeText(label).trim()) ?? null;
}

// Local re-check of every criterion: the API filters are a first pass we cannot fully trust.
export function matchesSearch(item, search) {
  if (item.price !== null) {
    if (search.priceMax !== null && item.price > search.priceMax + 1e-9) return false;
    if (search.priceMin !== null && item.price < search.priceMin - 1e-9) return false;
  }

  if (search.brands.length) {
    // Listings without a brand field are judged on their title.
    const source = item.brand || item.title;
    if (!search.brands.some((brand) => brandMatches(source, brand))) return false;
  }

  const haystack = normalizeText(`${item.title} ${item.brand}`);

  if (search.exclude.some((w) => haystack.includes(normalizeText(w)))) return false;

  if (search.strict && !words(search.query).every((w) => haystack.includes(w))) return false;

  if (search.conditions.length) {
    if (item.statusId !== null) {
      const ids = search.conditions.map((k) => CONDITIONS[k].id);
      if (!ids.includes(item.statusId)) return false;
    } else if (item.condition) {
      const key = conditionKeyFromLabel(item.condition);
      if (key && !search.conditions.includes(key)) return false;
    }
  }

  return true;
}

export function compareChronological(a, b) {
  if (a.createdAt && b.createdAt && a.createdAt !== b.createdAt) {
    return a.createdAt < b.createdAt ? -1 : 1;
  }
  const x = Number(a.id);
  const y = Number(b.id);
  if (Number.isFinite(x) && Number.isFinite(y)) return x - y;
  return String(a.id).localeCompare(String(b.id));
}
