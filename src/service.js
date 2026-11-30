import { DiscordNotifier } from './notifier.js';
import { Monitor } from './monitor.js';
import { createLogger, errorMessage } from './logger.js';

const log = createLogger('Bot');
const STOP_TIMEOUT_MS = 8000;

export class UserError extends Error {}

// Owns the Discord connection and the monitor; start/stop calls are serialized.
export class BotService {
  constructor(store) {
    this.store = store;
    this.state = 'stopped';
    this.lastError = null;
    this.startedAt = null;
    this.notifier = null;
    this.monitor = null;
    this.queue = Promise.resolve();
  }

  enqueue(task) {
    const run = this.queue.then(task);
    this.queue = run.catch(() => {});
    return run;
  }

  start() {
    return this.enqueue(() => this.doStart());
  }

  stop() {
    return this.enqueue(() => this.doStop());
  }

  restart() {
    return this.enqueue(async () => {
      await this.doStop();
      await this.doStart();
    });
  }

  async doStart() {
    if (this.state === 'running') return;
    const config = this.store.getConfig();
    const missing = this.store.missingDiscordSetup(config);
    if (missing) {
      this.lastError = missing;
      log.warn(`Démarrage impossible : ${missing}`);
      throw new UserError(missing);
    }

    this.state = 'starting';
    this.lastError = null;
    log.info('Démarrage…');
    const notifier = new DiscordNotifier({ ...config.discord, domain: config.vinted.domain });
    try {
      await notifier.start();
    } catch (err) {
      this.state = 'stopped';
      this.lastError = errorMessage(err);
      log.error(`Démarrage impossible : ${this.lastError}`);
      throw new UserError(this.lastError);
    }

    this.notifier = notifier;
    this.monitor = new Monitor({ store: this.store, notifier });
    this.monitor.start();
    this.state = 'running';
    this.startedAt = new Date().toISOString();
    log.success('Bot démarré');
  }

  async doStop() {
    if (this.state !== 'running') return;
    this.state = 'stopping';
    const { monitor, notifier } = this;
    let timer;
    await Promise.race([
      monitor.stop(),
      new Promise((resolve) => { timer = setTimeout(resolve, STOP_TIMEOUT_MS); }),
    ]);
    clearTimeout(timer);
    await notifier.stop();
    this.monitor = null;
    this.notifier = null;
    this.startedAt = null;
    this.state = 'stopped';
    log.info('Bot arrêté');
  }

  async pushCurrent(search) {
    if (this.state !== 'running' || !this.monitor) {
      throw new UserError("Démarrez d'abord le bot pour envoyer des annonces sur Discord");
    }
    return this.monitor.pushCurrent(search);
  }

  status() {
    return {
      state: this.state,
      lastError: this.lastError,
      startedAt: this.startedAt,
      monitor: this.monitor ? this.monitor.status() : null,
    };
  }
}
