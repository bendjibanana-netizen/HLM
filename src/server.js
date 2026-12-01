import express from 'express';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash, timingSafeEqual } from 'node:crypto';
import {
  APP_VERSION, CONDITIONS, DOMAINS, INTERVAL_MIN, INTERVAL_MAX, DISCORD_INVITE_PERMISSIONS,
} from './constants.js';
import { ValidationError, isSnowflake, cleanToken } from './store.js';
import { UserError } from './service.js';
import { VintedClient } from './vinted.js';
import { matchesSearch, searchLabel, searchTexts } from './matcher.js';
import { fetchListings } from './listings.js';
import { ResaleEstimator, MIN_SAMPLE } from './pricing.js';
import { createLogger, errorMessage, logEvents, recentLogs } from './logger.js';

const log = createLogger('Dashboard');
const PUBLIC_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'public');
const DISCORD_API = 'https://discord.com/api/v10';

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const AUTH_MAX_FAILURES = 10;
const AUTH_BLOCK_MS = 15 * 60_000;

function sameSecret(a, b) {
  const hash = (v) => createHash('sha256').update(String(v)).digest();
  return timingSafeEqual(hash(a), hash(b));
}

// HTTP Basic auth (any user name) with a per-IP lockout after repeated failures.
function passwordGate(password) {
  const failures = new Map();
  return (req, res, next) => {
    const ip = req.socket.remoteAddress || 'inconnu';
    const now = Date.now();
    const entry = failures.get(ip);
    if (entry?.blockedUntil > now) {
      res.status(429).send('Trop de tentatives : réessayez dans 15 minutes.');
      return;
    }

    const [scheme, encoded] = String(req.headers.authorization || '').split(' ');
    if (scheme === 'Basic' && encoded) {
      const decoded = Buffer.from(encoded, 'base64').toString('utf8');
      if (sameSecret(decoded.slice(decoded.indexOf(':') + 1), password)) {
        failures.delete(ip);
        next();
        return;
      }
      if (failures.size > 1000) failures.clear();
      // A lockout that has expired starts a fresh count.
      const count = (entry && !entry.blockedUntil ? entry.count : 0) + 1;
      failures.set(ip, { count, blockedUntil: count >= AUTH_MAX_FAILURES ? now + AUTH_BLOCK_MS : 0 });
      if (count >= AUTH_MAX_FAILURES) log.warn(`Dashboard : ${count} mots de passe erronés depuis ${ip}, accès bloqué 15 minutes`);
    }

    res.set('WWW-Authenticate', 'Basic realm="HLM", charset="UTF-8"');
    res.status(401).send('Mot de passe requis.');
  };
}

const route = (handler) => (req, res, next) => {
  Promise.resolve(handler(req, res)).catch(next);
};

async function discordRequest(path, token, { method = 'GET', body, forbidden, notFound } = {}) {
  let res;
  try {
    res = await fetch(`${DISCORD_API}${path}`, {
      method,
      headers: {
        Authorization: `Bot ${token}`,
        'User-Agent': `DiscordBot (hlm-vinted-bot, ${APP_VERSION})`,
        ...(body && { 'Content-Type': 'application/json' }),
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    throw new HttpError(502, 'Impossible de joindre Discord : vérifiez votre connexion internet');
  }
  if (res.status === 401) throw new HttpError(400, 'Token Discord invalide');
  if (res.status === 403) throw new HttpError(403, forbidden ?? "Le bot n'a pas accès à ce serveur");
  if (res.status === 404) throw new HttpError(404, notFound ?? 'Serveur Discord introuvable');
  if (res.status === 429) throw new HttpError(429, 'Discord limite les requêtes, réessayez dans quelques secondes');
  if (!res.ok) throw new HttpError(502, `Erreur Discord (HTTP ${res.status})`);
  return res.json();
}

const discordGet = (path, token) => discordRequest(path, token);

function publicConfig(config) {
  const { token, ...discord } = config.discord;
  return {
    discord: { ...discord, tokenSet: Boolean(token), tokenHint: token ? `…${token.slice(-4)}` : '' },
    vinted: config.vinted,
    autoStart: config.autoStart,
  };
}

function previewItem(item) {
  return {
    id: item.id,
    title: item.title,
    url: item.url,
    price: item.price,
    totalPrice: item.totalPrice,
    currency: item.currency,
    brand: item.brand,
    size: item.size,
    condition: item.condition,
    photo: item.photos[0] ?? null,
  };
}

export function createServer({ store, service, port, host, password = '' }) {
  const app = express();
  app.disable('x-powered-by');

  const loopback = ['127.0.0.1', 'localhost', '::1'].includes(host);
  if (!loopback && password.length < 8) {
    return Promise.reject(new Error(
      'Dashboard accessible depuis Internet sans mot de passe : définissez DASHBOARD_PASSWORD (8 caractères minimum)',
    ));
  }
  const allowedHosts = new Set([`localhost:${port}`, `127.0.0.1:${port}`, `[::1]:${port}`]);

  if (password) app.use(passwordGate(password));

  // Blocks DNS-rebinding and cross-site requests from web pages opened in the same browser.
  app.use((req, res, next) => {
    if (loopback && !allowedHosts.has(req.headers.host)) {
      res.status(403).send('Accès refusé');
      return;
    }
    if (req.path.startsWith('/api/') && req.method !== 'GET' && req.get('x-hlm-request') !== '1') {
      res.status(403).json({ error: 'Requête refusée' });
      return;
    }
    next();
  });

  app.use(express.json({ limit: '64kb' }));
  app.use(express.static(PUBLIC_DIR, { index: 'index.html' }));

  // Returns null when the bot was not running, otherwise { ok, error }.
  const restartIfRunning = async () => {
    if (service.state !== 'running') return null;
    try {
      await service.restart();
      return { ok: true };
    } catch (err) {
      return { ok: false, error: errorMessage(err) };
    }
  };

  const previewEstimator = new ResaleEstimator();
  const previewClients = new Map();
  const previewClient = (domain) => {
    if (!previewClients.has(domain)) previewClients.set(domain, new VintedClient(domain));
    return previewClients.get(domain);
  };

  // ---------- State ----------

  app.get('/api/bootstrap', (req, res) => {
    res.json({
      version: APP_VERSION,
      config: publicConfig(store.getConfig()),
      searches: store.listSearches(),
      conditions: CONDITIONS,
      domains: DOMAINS,
      limits: { intervalMin: INTERVAL_MIN, intervalMax: INTERVAL_MAX },
    });
  });

  app.get('/api/status', (req, res) => {
    const warmup = Object.fromEntries(store.listSearches().map((s) => [s.id, s.warmedUpAt]));
    res.json({ ...service.status(), warmup });
  });

  // ---------- Bot ----------

  app.post('/api/bot/start', route(async (req, res) => {
    await service.start();
    res.json(service.status());
  }));

  app.post('/api/bot/stop', route(async (req, res) => {
    await service.stop();
    res.json(service.status());
  }));

  // ---------- Discord ----------

  app.post('/api/discord/verify', route(async (req, res) => {
    const provided = cleanToken(req.body?.token);
    const token = provided || store.getConfig().discord.token;
    if (!token) throw new HttpError(400, 'Collez le token de votre bot Discord');

    const [user, application] = await Promise.all([
      discordGet('/users/@me', token),
      discordGet('/oauth2/applications/@me', token),
    ]);

    let restart = null;
    if (provided && provided !== store.getConfig().discord.token) {
      store.updateConfig({ discord: { token: provided } });
      log.info(`Token Discord enregistré (bot ${user.username})`);
      restart = await restartIfRunning();
    }

    res.json({
      username: user.username,
      applicationId: application.id,
      inviteUrl: `https://discord.com/oauth2/authorize?client_id=${application.id}&permissions=${DISCORD_INVITE_PERMISSIONS}&scope=bot`,
      config: publicConfig(store.getConfig()),
      restart,
    });
  }));

  app.get('/api/discord/guilds', route(async (req, res) => {
    const { token } = store.getConfig().discord;
    if (!token) throw new HttpError(400, "Enregistrez d'abord le token du bot");
    const guilds = await discordGet('/users/@me/guilds', token);
    res.json(guilds.map((g) => ({ id: g.id, name: g.name })).sort((a, b) => a.name.localeCompare(b.name, 'fr')));
  }));

  app.get('/api/discord/guilds/:guildId/channels', route(async (req, res) => {
    const { guildId } = req.params;
    if (!isSnowflake(guildId)) throw new HttpError(400, 'Identifiant de serveur invalide');
    const { token } = store.getConfig().discord;
    if (!token) throw new HttpError(400, "Enregistrez d'abord le token du bot");

    const channels = await discordGet(`/guilds/${guildId}/channels`, token);
    const categories = new Map(channels.filter((c) => c.type === 4).map((c) => [c.id, c]));
    const textChannels = channels
      .filter((c) => c.type === 0 || c.type === 5)
      .map((c) => {
        const category = categories.get(c.parent_id);
        return {
          id: c.id,
          name: c.name,
          category: category?.name ?? '',
          order: [category ? category.position : -1, c.position],
        };
      })
      .sort((a, b) => a.order[0] - b.order[0] || a.order[1] - b.order[1])
      .map(({ order, ...c }) => c);
    res.json(textChannels);
  }));

  app.post('/api/discord/test', route(async (req, res) => {
    const { token, channelId, priorityChannelId } = store.getConfig().discord;
    if (!token) throw new HttpError(400, "Enregistrez d'abord le token du bot");
    if (!channelId) throw new HttpError(400, "Choisissez et enregistrez d'abord le salon principal");

    const targets = [['principal', channelId]];
    if (priorityChannelId) targets.push(['prioritaire', priorityChannelId]);
    const results = [];
    for (const [label, id] of targets) {
      try {
        await discordRequest(`/channels/${id}/messages`, token, {
          method: 'POST',
          body: {
            content: `Message de test HLM : le bot peut publier dans ce salon (salon ${label}).`,
            allowed_mentions: { parse: [] },
          },
          forbidden: "le bot n'a pas les permissions « Voir le salon » et « Envoyer des messages » dans ce salon",
          notFound: "salon introuvable : le bot n'est pas sur ce serveur ou le salon a été supprimé",
        });
        results.push({ label, ok: true });
      } catch (err) {
        results.push({ label, ok: false, error: errorMessage(err) });
      }
    }
    const failed = results.filter((r) => !r.ok);
    if (failed.length) log.warn(`Test Discord : ${failed.map((r) => `salon ${r.label} — ${r.error}`).join(' ; ')}`);
    else log.success('Test Discord réussi : le bot peut publier dans vos salons');
    res.json({ results });
  }));

  app.put('/api/config/discord', route(async (req, res) => {
    const body = req.body ?? {};
    const guildId = String(body.guildId ?? '').trim();
    const channelId = String(body.channelId ?? '').trim();
    const priorityChannelId = String(body.priorityChannelId ?? '').trim();
    if (!isSnowflake(guildId)) throw new ValidationError('Choisissez un serveur Discord');
    if (!isSnowflake(channelId)) throw new ValidationError('Choisissez le salon principal');
    if (priorityChannelId && !isSnowflake(priorityChannelId)) throw new ValidationError('Salon prioritaire invalide');
    if (priorityChannelId && priorityChannelId === channelId) {
      throw new ValidationError('Le salon prioritaire doit être différent du salon principal');
    }

    const before = store.getConfig().discord;
    const config = store.updateConfig({
      discord: { guildId, channelId, priorityChannelId, priorityPing: body.priorityPing === true },
    });
    log.info('Configuration Discord enregistrée');

    const changed = ['guildId', 'channelId', 'priorityChannelId', 'priorityPing']
      .some((key) => before[key] !== config.discord[key]);
    const restart = changed ? await restartIfRunning() : null;
    res.json({ config: publicConfig(config), restart });
  }));

  app.put('/api/config/general', route(async (req, res) => {
    const body = req.body ?? {};
    if (!DOMAINS.some((d) => d.value === body.domain)) throw new ValidationError('Pays Vinted invalide');
    const interval = Number(body.intervalSeconds);
    if (!Number.isInteger(interval) || interval < INTERVAL_MIN || interval > INTERVAL_MAX) {
      throw new ValidationError(`L'intervalle doit être un nombre entier entre ${INTERVAL_MIN} et ${INTERVAL_MAX} secondes`);
    }
    const config = store.updateConfig({
      vinted: { domain: body.domain, intervalSeconds: interval, resaleEstimate: body.resaleEstimate !== false },
      autoStart: body.autoStart === true,
    });
    log.info(`Paramètres enregistrés (${config.vinted.domain}, scan toutes les ${interval} s)`);
    res.json({ config: publicConfig(config) });
  }));

  // ---------- Searches ----------

  app.get('/api/searches', (req, res) => {
    res.json(store.listSearches());
  });

  app.post('/api/searches', (req, res) => {
    const search = store.createSearch(req.body);
    log.info(`Recherche ajoutée : « ${searchLabel(search)} »${search.priority ? ' (prioritaire)' : ''}`);
    res.status(201).json(search);
  });

  app.put('/api/searches/:id', (req, res) => {
    const search = store.updateSearch(req.params.id, req.body);
    if (!search) throw new HttpError(404, 'Recherche introuvable');
    log.info(`Recherche modifiée : « ${searchLabel(search)} »`);
    res.json(search);
  });

  app.patch('/api/searches/:id', (req, res) => {
    const patch = {};
    for (const key of ['enabled', 'priority']) {
      if (typeof req.body?.[key] === 'boolean') patch[key] = req.body[key];
    }
    if (!Object.keys(patch).length) throw new ValidationError('Aucune modification');
    const search = store.updateSearch(req.params.id, patch);
    if (!search) throw new HttpError(404, 'Recherche introuvable');
    if ('priority' in patch) log.info(`« ${searchLabel(search)} » ${search.priority ? 'est maintenant prioritaire' : "n'est plus prioritaire"}`);
    if ('enabled' in patch) log.info(`« ${searchLabel(search)} » ${search.enabled ? 'activée' : 'mise en pause'}`);
    res.json(search);
  });

  app.delete('/api/searches/:id', (req, res) => {
    const removed = store.deleteSearch(req.params.id);
    if (!removed) throw new HttpError(404, 'Recherche introuvable');
    log.info(`Recherche supprimée : « ${searchLabel(removed)} »`);
    res.status(204).end();
  });

  app.post('/api/searches/:id/push', route(async (req, res) => {
    const search = store.getSearch(req.params.id);
    if (!search) throw new HttpError(404, 'Recherche introuvable');
    try {
      res.json(await service.pushCurrent(search));
    } catch (err) {
      if (err instanceof UserError) throw err;
      throw new HttpError(502, errorMessage(err));
    }
  }));

  app.post('/api/preview', route(async (req, res) => {
    const search = store.parseSearch(req.body);
    const { domain, resaleEstimate } = store.getConfig().vinted;
    const client = previewClient(domain);
    let result;
    try {
      result = await fetchListings(client, search);
    } catch (err) {
      throw new HttpError(502, errorMessage(err));
    }
    const matching = result.items.filter((item) => matchesSearch(item, search));
    const market = resaleEstimate ? await previewEstimator.market(client, search) : undefined;
    res.json({
      total: result.total,
      fetched: result.items.length,
      matched: matching.length,
      items: matching.slice(0, 12).map(previewItem),
      resale: {
        enabled: resaleEstimate,
        target: search.resalePrice,
        market: market ?? null,
        minSample: MIN_SAMPLE,
        compareUrl: client.catalogUrl(searchTexts(search)[0]),
      },
    });
  }));

  // ---------- Logs (server-sent events) ----------

  app.get('/api/logs', (req, res) => {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
    });
    for (const entry of recentLogs(150)) res.write(`data: ${JSON.stringify(entry)}\n\n`);
    const onEntry = (entry) => res.write(`data: ${JSON.stringify(entry)}\n\n`);
    const heartbeat = setInterval(() => res.write(': ping\n\n'), 20_000);
    logEvents.on('entry', onEntry);
    req.on('close', () => {
      clearInterval(heartbeat);
      logEvents.off('entry', onEntry);
    });
  });

  app.use('/api', (req, res) => {
    res.status(404).json({ error: 'Route inconnue' });
  });

  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (err?.type === 'entity.parse.failed') {
      res.status(400).json({ error: 'Données invalides' });
      return;
    }
    if (err instanceof ValidationError || err instanceof UserError) {
      res.status(400).json({ error: err.message });
      return;
    }
    if (err instanceof HttpError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    log.error(`Erreur interne : ${errorMessage(err)}`);
    res.status(500).json({ error: `Erreur interne : ${errorMessage(err)}` });
  });

  return new Promise((resolve, reject) => {
    const server = app.listen(port, host);
    server.once('listening', () => resolve(server));
    server.once('error', reject);
  });
}
