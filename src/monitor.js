import { getSearches, getSeenIds, markSeen } from './store.js';

export class Monitor {
  constructor(vintedClient, bot, config) {
    this.vinted = vintedClient;
    this.bot = bot;
    this.config = config;
    this.timer = null;
    this.running = false;
  }

  start() {
    if (this.running) return;
    this.running = true;
    console.log(`[Monitor] Démarrage - scan toutes les ${this.config.intervalSeconds}s`);
    this.tick();
  }

  stop() {
    this.running = false;
    if (this.timer) clearTimeout(this.timer);
    console.log('[Monitor] Arrêté');
  }

  async tick() {
    if (!this.running) return;

    try {
      await this.scan();
    } catch (err) {
      console.error('[Monitor] Erreur scan:', err.message);
    }

    const interval = (this.config.intervalSeconds || 30) * 1000;
    this.timer = setTimeout(() => this.tick(), interval);
  }

  async scan() {
    const searches = getSearches();
    if (!searches.length) return;

    const seen = getSeenIds();
    const newItemIds = [];

    for (const search of searches) {
      try {
        const { items } = await this.vinted.search({
          query: search.query,
          priceMax: search.priceMax,
          statusIds: search.statusIds || [],
        });

        const newItems = items.filter(item => !seen.has(item.id));

        for (const item of newItems) {
          newItemIds.push(item.id);
          await this.bot.postItem(item, search.query, { priority: !!search.priority });
          await sleep(500);
        }

        if (newItems.length > 0) {
          console.log(`[Monitor] "${search.query}" : ${newItems.length} nouveaux articles`);
        }

        await sleep(1000);
      } catch (err) {
        console.error(`[Monitor] Erreur recherche "${search.query}":`, err.message);
      }
    }

    if (newItemIds.length > 0) {
      markSeen(newItemIds);
    }
  }
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}
