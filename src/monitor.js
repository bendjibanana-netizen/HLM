import { VintedClient } from './vinted.js';
import { matchesSearch, compareChronological, searchLabel } from './matcher.js';
import { fetchListings } from './listings.js';
import { feedEntry } from './feed.js';
import { ResaleEstimator } from './pricing.js';
import { createLogger, errorMessage } from './logger.js';

const log = createLogger('Surveillance');

const MAX_POSTS_PER_SEARCH = 15;
const POST_DELAY_MS = 350;
const MAX_BACKOFF_MS = 15 * 60_000;
const PAUSE_CODES = new Set(['rate_limited', 'blocked', 'session']);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const between = (min, max) => min + Math.random() * (max - min);

export class Monitor {
  constructor({ store, notifier }) {
    this.store = store;
    this.notifier = notifier;
    this.client = null;
    this.estimator = new ResaleEstimator();
    this.running = false;
    this.timer = null;
    this.cycleTask = null;
    this.backoffLevel = 0;
    this.stats = new Map();
    this.totals = { posted: 0, cycles: 0, lastCycleAt: null, nextCycleAt: null };
  }

  vinted() {
    const { domain } = this.store.getConfig().vinted;
    if (!this.client || this.client.domain !== domain) this.client = new VintedClient(domain);
    return this.client;
  }

  start() {
    if (this.running) return;
    this.running = true;
    log.info('Surveillance démarrée');
    this.schedule(1000);
  }

  async stop() {
    if (!this.running) return;
    this.running = false;
    clearTimeout(this.timer);
    this.timer = null;
    this.totals.nextCycleAt = null;
    if (this.cycleTask) await this.cycleTask;
    log.info('Surveillance arrêtée');
  }

  schedule(delayMs) {
    if (!this.running) return;
    this.totals.nextCycleAt = new Date(Date.now() + delayMs).toISOString();
    this.timer = setTimeout(() => {
      this.timer = null;
      this.cycleTask = this.cycle().finally(() => { this.cycleTask = null; });
    }, delayMs);
  }

  async cycle() {
    this.totals.nextCycleAt = null;
    let pause = false;
    this.cycleSent = 0;
    try {
      // Priority searches first, so a listing matching both kinds lands in the priority channel.
      const searches = this.store.listSearches()
        .filter((s) => s.enabled)
        .sort((a, b) => Number(b.priority) - Number(a.priority));

      for (let i = 0; i < searches.length && this.running; i++) {
        const outcome = await this.runSearch(searches[i]);
        if (outcome === 'pause') {
          pause = true;
          break;
        }
        if (i < searches.length - 1) await sleep(between(1200, 2500));
      }

      this.totals.cycles += 1;
      this.totals.lastCycleAt = new Date().toISOString();
      this.notifier.setActivity(`${searches.length} recherche${searches.length > 1 ? 's' : ''} Vinted`);
      if (!searches.length) {
        log.info('Aucune recherche active : ajoutez-en une ou réactivez-en une');
      } else if (!pause) {
        const n = this.cycleSent;
        const found = n ? `${n} annonce${n > 1 ? 's' : ''} envoyée${n > 1 ? 's' : ''}` : 'aucune nouvelle annonce';
        log.info(`Scan terminé (${searches.length} recherche${searches.length > 1 ? 's' : ''}) : ${found}`);
      }
    } catch (err) {
      log.error(`Erreur inattendue pendant le scan : ${errorMessage(err)}`);
    } finally {
      this.backoffLevel = pause ? Math.min(this.backoffLevel + 1, 6) : 0;
      const base = this.store.getConfig().vinted.intervalSeconds * 1000;
      let delay = base * between(1, 1.15);
      if (pause) {
        delay = Math.min(base * 2 ** this.backoffLevel, MAX_BACKOFF_MS);
        log.warn(`Pause automatique de ${Math.round(delay / 1000)} s avant le prochain scan`);
      }
      this.schedule(Math.round(delay));
    }
  }

  statFor(id) {
    if (!this.stats.has(id)) {
      this.stats.set(id, {
        posted: 0, lastScanAt: null, lastPostAt: null, lastError: null, results: null, matches: null,
      });
    }
    return this.stats.get(id);
  }

  async runSearch(search) {
    const stat = this.statFor(search.id);
    let result;
    try {
      result = await fetchListings(this.vinted(), search);
    } catch (err) {
      stat.lastScanAt = new Date().toISOString();
      stat.lastError = errorMessage(err);
      log.warn(`« ${searchLabel(search)} » : ${stat.lastError}`);
      return PAUSE_CODES.has(err?.code) ? 'pause' : 'error';
    }

    stat.lastScanAt = new Date().toISOString();
    stat.lastError = null;
    stat.results = result.items.length;

    // The search may have been edited, disabled or deleted during the request.
    const current = this.store.getSearch(search.id);
    if (!current || !current.enabled || !this.running) return 'skipped';
    if (!this.store.sameCriteria(current, search)) return 'skipped';
    const label = searchLabel(current);

    const matching = result.items.filter((item) => matchesSearch(item, current));
    stat.matches = matching.length;

    if (!current.warmedUp) {
      this.store.markSeen(result.items.map((item) => item.id));
      this.store.markWarmedUp(current.id);
      log.info(`« ${label} » prête : ${result.items.length} annonces déjà en ligne ignorées, seules les nouvelles seront envoyées`);
      return 'ok';
    }

    let fresh = matching.filter((item) => !this.store.hasSeen(item.id)).sort(compareChronological);
    if (fresh.length > MAX_POSTS_PER_SEARCH) {
      const skipped = fresh.slice(0, fresh.length - MAX_POSTS_PER_SEARCH);
      this.store.markSeen(skipped.map((item) => item.id));
      fresh = fresh.slice(-MAX_POSTS_PER_SEARCH);
      log.warn(`« ${label} » : ${skipped.length} annonces plus anciennes ignorées (maximum ${MAX_POSTS_PER_SEARCH} par scan)`);
    }

    const { sent } = await this.postItems(fresh, current);
    this.cycleSent += sent;
    if (sent) {
      const where = current.priority ? ' dans le salon prioritaire' : '';
      log.success(`« ${label} » : ${sent} nouvelle${sent > 1 ? 's' : ''} annonce${sent > 1 ? 's' : ''} envoyée${sent > 1 ? 's' : ''}${where}`);
    }
    return 'ok';
  }

  // Posts listings in order and stops at the first error Discord will not recover from.
  async postItems(items, search) {
    const stat = this.statFor(search.id);
    const { resaleEstimate } = this.store.getConfig().vinted;
    let sent = 0;
    let fatal = null;
    for (const item of items) {
      if (!this.running) break;
      let resale = null;
      try {
        resale = await this.estimator.estimate(this.vinted(), search, item, { marketEnabled: resaleEstimate });
      } catch (err) {
        log.warn(`Estimation de revente impossible : ${errorMessage(err)}`);
      }
      if (!this.running) break;
      try {
        await this.notifier.postItem(item, search, resale);
        this.store.markSeen([item.id]);
        this.store.addFeedItem(feedEntry(item, search, resale, this.store.getConfig().vinted.domain));
        sent += 1;
        stat.posted += 1;
        stat.lastPostAt = new Date().toISOString();
        this.totals.posted += 1;
      } catch (err) {
        log.error(`Envoi Discord échoué (« ${item.title} ») : ${errorMessage(err)}`);
        if (err?.fatal) {
          fatal = err;
          break;
        }
      }
      await sleep(POST_DELAY_MS);
    }
    return { sent, fatal };
  }

  // Sends the listings currently online for a search (the ones the first scan set aside).
  async pushCurrent(search, limit = MAX_POSTS_PER_SEARCH) {
    const result = await fetchListings(this.vinted(), search);
    const matching = result.items.filter((item) => matchesSearch(item, search)).sort(compareChronological);
    const { sent, fatal } = await this.postItems(matching.slice(-limit), search);
    if (fatal && !sent) throw fatal;
    log.success(`« ${searchLabel(search)} » : ${sent} annonce${sent > 1 ? 's' : ''} actuelle${sent > 1 ? 's' : ''} envoyée${sent > 1 ? 's' : ''} à la demande`);
    return { sent, matched: matching.length, error: fatal ? errorMessage(fatal) : null };
  }

  status() {
    return {
      ...this.totals,
      searches: Object.fromEntries(this.stats),
    };
  }
}
