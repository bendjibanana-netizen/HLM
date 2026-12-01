import {
  readFileSync, writeFileSync, renameSync, existsSync, mkdirSync, copyFileSync, unlinkSync,
} from 'node:fs';
import { join, dirname, resolve, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';
import {
  CONDITIONS, DOMAINS, DEFAULT_DOMAIN, INTERVAL_MIN, INTERVAL_MAX, INTERVAL_DEFAULT,
} from './constants.js';
import { createLogger, errorMessage } from './logger.js';

const log = createLogger('Stockage');

const ROOT = process.env.HLM_HOME
  ? resolve(process.env.HLM_HOME)
  : join(dirname(fileURLToPath(import.meta.url)), '..');
const DATA_DIR = join(ROOT, 'data');
const CONFIG_FILE = join(ROOT, 'config.json');
const SEARCHES_FILE = join(DATA_DIR, 'searches.json');
const SEEN_FILE = join(DATA_DIR, 'seen.json');
const FEED_FILE = join(DATA_DIR, 'feed.json');
const SECRET_FILE = join(DATA_DIR, 'session-secret');
const FEED_LIMIT = 500;

const SEEN_LIMIT = 50000;
const SEEN_FLUSH_DELAY = 2000;

export class ValidationError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ValidationError';
  }
}

// ---------- File helpers ----------

function readJson(file, fallback) {
  if (!existsSync(file)) return fallback;
  let text;
  try {
    text = readFileSync(file, 'utf8').replace(/^﻿/, '');
  } catch (err) {
    log.error(`Lecture impossible de ${basename(file)} : ${errorMessage(err)}`);
    return fallback;
  }
  if (!text.trim()) return fallback;
  try {
    return JSON.parse(text);
  } catch {
    // Never silently overwrite a file we could not parse: keep a copy for the user.
    const backup = `${file}.corrompu-${Date.now()}`;
    try {
      copyFileSync(file, backup);
      log.warn(`${basename(file)} est illisible, une copie a été gardée : ${basename(backup)}`);
    } catch (err) {
      log.warn(`${basename(file)} est illisible et n'a pas pu être sauvegardé : ${errorMessage(err)}`);
    }
    return fallback;
  }
}

function writeJson(file, data) {
  mkdirSync(dirname(file), { recursive: true });
  const text = `${JSON.stringify(data, null, 2)}\n`;
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    writeFileSync(tmp, text);
    renameSync(tmp, file);
  } catch {
    // rename can fail on Windows when another program holds the file: write in place instead.
    try { unlinkSync(tmp); } catch { /* tmp may not exist */ }
    writeFileSync(file, text);
  }
}

// ---------- Config ----------

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

export function isSnowflake(value) {
  return typeof value === 'string' && /^\d{15,25}$/.test(value);
}

function cleanSnowflake(value) {
  const s = typeof value === 'string' || typeof value === 'number' ? String(value).trim() : '';
  return isSnowflake(s) ? s : '';
}

export function cleanToken(value) {
  if (typeof value !== 'string') return '';
  const s = value.trim().replace(/^Bot\s+/i, '');
  if (!s || s.startsWith('VOTRE_')) return '';
  return s;
}

function clampInt(value, min, max, fallback) {
  const n = Number.parseInt(value, 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function normalizeConfig(raw) {
  const src = isObject(raw) ? raw : {};
  const d = isObject(src.discord) ? src.discord : {};
  const v = isObject(src.vinted) ? src.vinted : {};
  return {
    discord: {
      token: cleanToken(d.token),
      guildId: cleanSnowflake(d.guildId),
      channelId: cleanSnowflake(d.channelId),
      priorityChannelId: cleanSnowflake(d.priorityChannelId),
      priorityPing: d.priorityPing === true,
    },
    vinted: {
      domain: DOMAINS.some((x) => x.value === v.domain) ? v.domain : DEFAULT_DOMAIN,
      intervalSeconds: clampInt(v.intervalSeconds, INTERVAL_MIN, INTERVAL_MAX, INTERVAL_DEFAULT),
      resaleEstimate: v.resaleEstimate !== false,
    },
    autoStart: src.autoStart === true,
  };
}

let config = null;

export function getConfig() {
  if (!config) config = normalizeConfig(readJson(CONFIG_FILE, {}));
  return structuredClone(config);
}

export function updateConfig(patch) {
  const current = getConfig();
  const next = normalizeConfig({
    discord: { ...current.discord, ...(isObject(patch.discord) ? patch.discord : {}) },
    vinted: { ...current.vinted, ...(isObject(patch.vinted) ? patch.vinted : {}) },
    autoStart: typeof patch.autoStart === 'boolean' ? patch.autoStart : current.autoStart,
  });
  writeJson(CONFIG_FILE, next);
  config = next;
  return structuredClone(next);
}

export function missingDiscordSetup(cfg) {
  if (!cfg.discord.token) return 'Token Discord manquant';
  if (!cfg.discord.guildId) return 'Serveur Discord non sélectionné';
  if (!cfg.discord.channelId) return 'Salon Discord non sélectionné';
  return null;
}

// ---------- Searches ----------

const MAX_QUERY_LENGTH = 120;
const MAX_PRICE = 1_000_000;
const CRITERIA_FIELDS = ['query', 'brands', 'priceMin', 'priceMax', 'conditions', 'exclude', 'strict'];
const MAX_BRANDS = 5;

function parsePrice(value, label) {
  if (value === undefined || value === null || value === '') return null;
  const n = typeof value === 'number' ? value : Number(String(value).trim().replace(',', '.'));
  if (!Number.isFinite(n) || n < 0 || n > MAX_PRICE) {
    throw new ValidationError(`${label} invalide`);
  }
  return Math.round(n * 100) / 100;
}

function parseWords(value) {
  const list = Array.isArray(value) ? value : typeof value === 'string' ? value.split(',') : [];
  const words = list
    .map((w) => String(w).trim().replace(/\s+/g, ' ').toLowerCase().slice(0, 40))
    .filter(Boolean);
  return [...new Set(words)].slice(0, 30);
}

function parseBrands(value) {
  const list = Array.isArray(value) ? value : typeof value === 'string' ? value.split(',') : [];
  const seen = new Set();
  const brands = [];
  for (const raw of list) {
    const brand = String(raw).trim().replace(/\s+/g, ' ');
    if (!brand || seen.has(brand.toLowerCase())) continue;
    if (brand.length > 40) throw new ValidationError(`Nom de marque trop long : « ${brand.slice(0, 40)}… »`);
    seen.add(brand.toLowerCase());
    brands.push(brand);
  }
  if (brands.length > MAX_BRANDS) throw new ValidationError(`${MAX_BRANDS} marques maximum par recherche`);
  return brands;
}

function parseConditions(value, legacyValue) {
  let list = Array.isArray(value) ? value : [];
  if (!Array.isArray(value) && typeof legacyValue === 'string' && legacyValue) list = [legacyValue];
  return Object.keys(CONDITIONS).filter((key) => list.includes(key));
}

// Validates user input (or a stored entry) and returns the normalized criteria/flags.
export function parseSearch(input) {
  const src = isObject(input) ? input : {};
  const query = String(src.query ?? '').trim().replace(/\s+/g, ' ');
  const brands = parseBrands(src.brands);
  if (!query && !brands.length) throw new ValidationError('Indiquez au moins une marque ou des mots-clés');
  if (query.length > MAX_QUERY_LENGTH) {
    throw new ValidationError(`Mots-clés trop longs (${MAX_QUERY_LENGTH} caractères maximum)`);
  }
  const priceMin = parsePrice(src.priceMin, 'Prix minimum');
  const priceMax = parsePrice(src.priceMax, 'Prix maximum');
  if (priceMin !== null && priceMax !== null && priceMin > priceMax) {
    throw new ValidationError('Le prix minimum est supérieur au prix maximum');
  }
  const resalePrice = parsePrice(src.resalePrice, 'Prix de revente visé');
  if (resalePrice === 0) throw new ValidationError('Le prix de revente visé doit être supérieur à 0');
  return {
    query,
    brands,
    priceMin,
    priceMax,
    resalePrice,
    conditions: parseConditions(src.conditions, src.condition),
    exclude: parseWords(src.exclude),
    strict: src.strict === true,
    priority: src.priority === true,
    enabled: src.enabled !== false,
  };
}

export function sameCriteria(a, b) {
  return CRITERIA_FIELDS.every((f) => JSON.stringify(a[f]) === JSON.stringify(b[f]));
}

function newId() {
  return randomBytes(6).toString('hex');
}

function loadSearches() {
  const raw = readJson(SEARCHES_FILE, []);
  if (!Array.isArray(raw)) return [];
  // The warm-up flag only means something together with the list of listings already seen:
  // searches copied to a new machine without seen.json must set the current listings aside again.
  const seenKnown = existsSync(SEEN_FILE);
  if (!seenKnown && raw.length) log.info('Aucune annonce déjà vue enregistrée : les recherches ignoreront les annonces actuellement en ligne');
  const result = [];
  const ids = new Set();
  for (const entry of raw) {
    if (!isObject(entry)) continue;
    let parsed;
    try {
      parsed = parseSearch(entry);
    } catch {
      try {
        parsed = parseSearch({ ...entry, priceMin: null, priceMax: null, resalePrice: null });
        log.warn(`Recherche « ${parsed.query} » : prix invalides ignorés`);
      } catch {
        continue;
      }
    }
    let id = typeof entry.id === 'string' && entry.id ? entry.id : newId();
    if (ids.has(id)) id = newId();
    ids.add(id);
    const now = new Date().toISOString();
    result.push({
      id,
      ...parsed,
      // Searches from older versions already ran, so they are not re-initialised.
      warmedUp: seenKnown && (entry.warmedUp === undefined || entry.warmedUp === true),
      warmedUpAt: seenKnown && typeof entry.warmedUpAt === 'string' ? entry.warmedUpAt : null,
      createdAt: typeof entry.createdAt === 'string' ? entry.createdAt : now,
      updatedAt: typeof entry.updatedAt === 'string' ? entry.updatedAt : now,
    });
  }
  return result;
}

let searches = null;

function allSearches() {
  if (!searches) searches = loadSearches();
  return searches;
}

function persistSearches() {
  writeJson(SEARCHES_FILE, allSearches());
}

export function listSearches() {
  return structuredClone(allSearches());
}

export function getSearch(id) {
  const found = allSearches().find((s) => s.id === id);
  return found ? structuredClone(found) : null;
}

export function createSearch(input) {
  const now = new Date().toISOString();
  const search = {
    id: newId(), ...parseSearch(input), warmedUp: false, warmedUpAt: null, createdAt: now, updatedAt: now,
  };
  allSearches().push(search);
  persistSearches();
  return structuredClone(search);
}

export function updateSearch(id, input) {
  const list = allSearches();
  const index = list.findIndex((s) => s.id === id);
  if (index === -1) return null;
  const current = list[index];
  const parsed = parseSearch({ ...current, ...(isObject(input) ? input : {}) });
  const next = {
    ...current,
    ...parsed,
    // New criteria = new result set: re-initialise so old listings are not flooded.
    warmedUp: sameCriteria(current, parsed) ? current.warmedUp : false,
    warmedUpAt: sameCriteria(current, parsed) ? current.warmedUpAt : null,
    updatedAt: new Date().toISOString(),
  };
  list[index] = next;
  persistSearches();
  return structuredClone(next);
}

export function markWarmedUp(id) {
  const search = allSearches().find((s) => s.id === id);
  if (!search || search.warmedUp) return;
  search.warmedUp = true;
  search.warmedUpAt = new Date().toISOString();
  persistSearches();
}

export function deleteSearch(id) {
  const list = allSearches();
  const index = list.findIndex((s) => s.id === id);
  if (index === -1) return null;
  const [removed] = list.splice(index, 1);
  persistSearches();
  return removed;
}

// ---------- Seen listings ----------

let seenOrder = null;
let seenSet = null;
let seenDirty = false;
let seenTimer = null;

function loadSeen() {
  if (seenSet) return;
  const raw = readJson(SEEN_FILE, []);
  const list = Array.isArray(raw) ? raw.map(String) : [];
  seenSet = new Set(list);
  seenOrder = [...seenSet];
}

export function hasSeen(itemId) {
  loadSeen();
  return seenSet.has(String(itemId));
}

export function markSeen(itemIds) {
  loadSeen();
  let added = false;
  for (const raw of itemIds) {
    const id = String(raw);
    if (seenSet.has(id)) continue;
    seenSet.add(id);
    seenOrder.push(id);
    added = true;
  }
  if (!added) return;
  if (seenOrder.length > SEEN_LIMIT) {
    for (const old of seenOrder.splice(0, seenOrder.length - SEEN_LIMIT)) seenSet.delete(old);
  }
  seenDirty = true;
  if (!seenTimer) {
    seenTimer = setTimeout(() => {
      seenTimer = null;
      try {
        flushSeen();
      } catch (err) {
        log.error(`Sauvegarde des annonces vues impossible : ${errorMessage(err)}`);
      }
    }, SEEN_FLUSH_DELAY);
    seenTimer.unref?.();
  }
}

export function flushSeen() {
  if (seenTimer) {
    clearTimeout(seenTimer);
    seenTimer = null;
  }
  if (!seenDirty) return;
  writeJson(SEEN_FILE, seenOrder);
  seenDirty = false;
}

export function flushAll() {
  flushSeen();
  flushFeed();
}

// ---------- Listings feed (what was sent to Discord, shown in the dashboard) ----------

let feed = null;
let feedDirty = false;
let feedTimer = null;

function loadFeed() {
  if (feed) return;
  const raw = readJson(FEED_FILE, null);
  const items = Array.isArray(raw?.items) ? raw.items.filter((i) => isObject(i) && Number.isInteger(i.seq)) : [];
  const maxSeq = items.reduce((max, i) => Math.max(max, i.seq), 0);
  feed = { seq: Number.isInteger(raw?.seq) ? Math.max(raw.seq, maxSeq) : maxSeq, items };
}

export function addFeedItem(entry) {
  loadFeed();
  feed.seq += 1;
  feed.items.push({ ...entry, seq: feed.seq });
  if (feed.items.length > FEED_LIMIT) feed.items.splice(0, feed.items.length - FEED_LIMIT);
  feedDirty = true;
  if (!feedTimer) {
    feedTimer = setTimeout(() => {
      feedTimer = null;
      try {
        flushFeed();
      } catch (err) {
        log.error(`Sauvegarde du fil d'annonces impossible : ${errorMessage(err)}`);
      }
    }, SEEN_FLUSH_DELAY);
    feedTimer.unref?.();
  }
  return feed.seq;
}

// Newest first. `after` returns only entries added since that sequence number.
export function listFeed(after = 0) {
  loadFeed();
  return { seq: feed.seq, items: feed.items.filter((i) => i.seq > after).reverse() };
}

export function clearFeed() {
  loadFeed();
  feed.items = [];
  feedDirty = true;
  flushFeed();
}

export function flushFeed() {
  if (feedTimer) {
    clearTimeout(feedTimer);
    feedTimer = null;
  }
  if (!feedDirty) return;
  writeJson(FEED_FILE, feed);
  feedDirty = false;
}

// ---------- Dashboard sessions ----------

export function sessionSecret() {
  try {
    const existing = readFileSync(SECRET_FILE, 'utf8').trim();
    if (existing.length >= 32) return existing;
  } catch {
    // Created below.
  }
  const secret = randomBytes(32).toString('hex');
  mkdirSync(DATA_DIR, { recursive: true });
  writeFileSync(SECRET_FILE, secret, { mode: 0o600 });
  return secret;
}
