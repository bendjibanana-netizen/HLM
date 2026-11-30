import { exec } from 'node:child_process';
import * as store from './src/store.js';
import { APP_VERSION } from './src/constants.js';
import { BotService } from './src/service.js';
import { createServer } from './src/server.js';
import { createLogger, errorMessage } from './src/logger.js';

const log = createLogger('HLM');
const PORT = Number.parseInt(process.env.PORT, 10) || 3000;
const HOST = process.env.HOST || '127.0.0.1';
const DASHBOARD_URL = `http://localhost:${PORT}`;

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
    store.flushSeen();
  } catch (err) {
    log.error(`Sauvegarde des annonces vues impossible : ${errorMessage(err)}`);
  }
}

async function main() {
  log.info(`HLM Bot Vinted v${APP_VERSION}`);
  const service = new BotService(store);

  let server;
  try {
    server = await createServer({ store, service, port: PORT, host: HOST });
  } catch (err) {
    if (err?.code === 'EADDRINUSE') {
      log.error(`Le port ${PORT} est déjà utilisé : HLM est sûrement déjà lancé dans une autre fenêtre. Ouverture de ${DASHBOARD_URL}`);
      openBrowser(DASHBOARD_URL);
    } else {
      log.error(`Impossible de lancer le dashboard : ${errorMessage(err)}`);
    }
    process.exitCode = 1;
    return;
  }

  log.success(`Dashboard prêt : ${DASHBOARD_URL}`);
  openBrowser(DASHBOARD_URL);

  if (store.getConfig().autoStart) {
    log.info('Démarrage automatique activé');
    service.start().catch(() => {});
  }

  let closing = false;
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
