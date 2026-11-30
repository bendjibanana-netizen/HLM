import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT_DIR = join(dirname(fileURLToPath(import.meta.url)), '..');
const DATA_DIR = join(ROOT_DIR, 'data');
const CONFIG_FILE = join(ROOT_DIR, 'config.json');
const SEARCHES_FILE = join(DATA_DIR, 'searches.json');
const SEEN_FILE = join(DATA_DIR, 'seen.json');

function ensureDataDir() {
  if (!existsSync(DATA_DIR)) mkdirSync(DATA_DIR, { recursive: true });
}

function loadJSON(path, fallback) {
  try {
    return JSON.parse(readFileSync(path, 'utf-8'));
  } catch {
    return fallback;
  }
}

function saveJSON(path, data) {
  ensureDataDir();
  writeFileSync(path, JSON.stringify(data, null, 2));
}

const DEFAULT_CONFIG = {
  discord: { token: '', clientId: '', guildId: '', channelId: '', priorityChannelId: '' },
  vinted: {
    cookie: '',
    domain: 'www.vinted.fr',
    autoMessage: "Bonjour, votre article m'intéresse ! Est-il toujours disponible ?",
    intervalSeconds: 30,
  },
};

export function getConfig() {
  return loadJSON(CONFIG_FILE, structuredClone(DEFAULT_CONFIG));
}

export function saveConfig(config) {
  writeFileSync(CONFIG_FILE, JSON.stringify(config, null, 2));
}

export function getSearches() {
  return loadJSON(SEARCHES_FILE, []);
}

export function addSearch(search) {
  const searches = getSearches();
  const id = Date.now().toString(36);
  const entry = { id, ...search, createdAt: new Date().toISOString() };
  searches.push(entry);
  saveJSON(SEARCHES_FILE, searches);
  return entry;
}

export function updateSearch(id, fields) {
  const searches = getSearches();
  const idx = searches.findIndex(s => s.id === id);
  if (idx === -1) return null;
  Object.assign(searches[idx], fields);
  saveJSON(SEARCHES_FILE, searches);
  return searches[idx];
}

export function removeSearch(id) {
  const searches = getSearches();
  const idx = searches.findIndex(s => s.id === id);
  if (idx === -1) return null;
  const [removed] = searches.splice(idx, 1);
  saveJSON(SEARCHES_FILE, searches);
  return removed;
}

export function getSeenIds() {
  return new Set(loadJSON(SEEN_FILE, []));
}

export function markSeen(itemIds) {
  const seen = loadJSON(SEEN_FILE, []);
  const updated = [...new Set([...seen, ...itemIds])];
  if (updated.length > 10000) updated.splice(0, updated.length - 10000);
  saveJSON(SEEN_FILE, updated);
}
