import { exec } from 'node:child_process';
import * as store from './src/store.js';
import { APP_VERSION } from './src/constants.js';
import { BotService } from './src/service.js';
import { createServer } from './src/server.js';
import { createLogger, errorMessage } from './src/logger.js';

const log = createLogger('Vinted BOT');
const PORT = Number.parseInt(process.env.PORT, 10) || 3000;
const HOST = process.env.HOST || '127.0.0.1';
const DASHBOARD_URL = `http://localhost:${PORT}`;
const PASSWORD = process.env.DASHBOARD_PASSWORD || '';
const USER = (process.env.DASHBOARD_USER || 'admin').trim() || 'admin';
const AUTOSTART_RETRY_MAX_MS = 5 * 60_000;

let closing = false;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

process.on('unhandledRejection', (reason) => log.error(`Erreur non gérée : ${errorMessage(reason)}`));
process.on('uncaughtException', (err) => log.error(`Exception non gérée : ${err?.stack || errorMessage(err)}`));

function openBrowser(url) {
  if (process.env.HLM_NO_BROWSER) return;
  const command = process.platform === 'win32' ? `start "" "${url}"`
    : process.platform === 'darwin' ? `open "${url}"`
      : `xdg-open "${url}"`;
  exec(command, () => {});
}

function flushSeenSafely() {
  try {
    store.flushAll();
  } catch (err) {
    log.error(`Sauvegarde des annonces vues impossible : ${errorMessage(err)}`);
  }
}

// On a server the bot must come back by itself after a reboot, even if Discord is briefly unreachable.
async function autoStart(service) {
  log.info('Démarrage automatique activé');
  let delay = 30_000;
  while (!closing) {
    try {
      await service.start();
      return;
    } catch {
      // service.start() already logged the reason.
    }
    if (service.state !== 'stopped' || store.missingDiscordSetup(store.getConfig())) return;
    log.warn(`Nouvel essai de démarrage dans ${Math.round(delay / 1000)} s`);
    await sleep(delay);
    delay = Math.min(delay * 2, AUTOSTART_RETRY_MAX_MS);
  }
}

async function main() {
  log.info(`Vinted BOT v${APP_VERSION}`);
  const service = new BotService(store);

  let server;
  try {
    server = await createServer({ store, service, port: PORT, host: HOST, user: USER, password: PASSWORD });
  } catch (err) {
    if (err?.code === 'EADDRINUSE') {
      log.error(`Le port ${PORT} est déjà utilisé  : Vinted BOT est sûrement déjà lancé dans une autre fenêtre. Ouverture de ${DASHBOARD_URL}`);
      openBrowser(DASHBOARD_URL);
    } else {
      log.error(`Impossible de lancer le dashboard : ${errorMessage(err)}`);
    }
    process.exitCode = 1;
    return;
  }

  log.success(`Dashboard prêt : ${DASHBOARD_URL}`);
  if (HOST !== '127.0.0.1' && HOST !== 'localhost') {
    log.info(`Dashboard accessible depuis le réseau sur le port ${PORT}${PASSWORD ? `, connexion requise (identifiant : ${USER})` : ''}`);
  }
  openBrowser(DASHBOARD_URL);

  if (store.getConfig().autoStart || process.env.HLM_AUTOSTART === '1') autoStart(service);

  const shutdown = async () => {
    if (closing) return;
    closing = true;
    log.info('Arrêt en cours…');
    flushSeenSafely();
    await Promise.race([service.stop().catch(() => {}), new Promise((r) => setTimeout(r, 5000))]);
    server.close();
    process.exit(0);
  };
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, shutdown);
  process.on('exit', flushSeenSafely);
}

main();
