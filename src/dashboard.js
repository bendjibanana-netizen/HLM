import express from 'express';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { EventEmitter } from 'node:events';
import { getConfig, saveConfig, getSearches, addSearch, updateSearch, removeSearch } from './store.js';
import { VintedClient, ETATS } from './vinted.js';
import { DiscordBot } from './bot.js';
import { Monitor } from './monitor.js';

const __dirname = dirname(fileURLToPath(import.meta.url));

const logEmitter = new EventEmitter();
logEmitter.setMaxListeners(50);
const logs = [];
const MAX_LOGS = 300;

function captureLog(level, ...args) {
  const entry = {
    time: new Date().toISOString(),
    level,
    message: args.map(a => typeof a === 'string' ? a : JSON.stringify(a)).join(' '),
  };
  logs.push(entry);
  if (logs.length > MAX_LOGS) logs.shift();
  logEmitter.emit('log', entry);
}

const origLog = console.log;
const origErr = console.error;
const origWarn = console.warn;
console.log = (...a) => { origLog(...a); captureLog('info', ...a); };
console.error = (...a) => { origErr(...a); captureLog('error', ...a); };
console.warn = (...a) => { origWarn(...a); captureLog('warn', ...a); };

let vinted = null;
let bot = null;
let monitor = null;
let botRunning = false;
let vintedUser = null;

export function createDashboard(port = 3000) {
  const app = express();
  app.use(express.json());
  app.use(express.static(join(__dirname, '..', 'public')));

  app.get('/api/status', (req, res) => {
    const config = getConfig();
    res.json({
      bot: botRunning,
      discordConfigured: !!(config.discord?.token && !config.discord.token.startsWith('VOTRE_')),
      vintedConfigured: true,
      vintedUser,
      searchCount: getSearches().length,
    });
  });

  app.get('/api/config', (req, res) => {
    const config = getConfig();
    res.json({
      discord: {
        token: config.discord?.token ? maskToken(config.discord.token) : '',
        tokenSet: !!(config.discord?.token && !config.discord.token.startsWith('VOTRE_')),
        clientId: isPlaceholder(config.discord?.clientId) ? '' : (config.discord?.clientId || ''),
        guildId: isPlaceholder(config.discord?.guildId) ? '' : (config.discord?.guildId || ''),
        channelId: isPlaceholder(config.discord?.channelId) ? '' : (config.discord?.channelId || ''),
        priorityChannelId: config.discord?.priorityChannelId || '',
      },
      vinted: {
        cookieSet: !!config.vinted?.cookie,
        domain: config.vinted?.domain || 'www.vinted.fr',
        autoMessage: config.vinted?.autoMessage || '',
        intervalSeconds: config.vinted?.intervalSeconds || 30,
      },
    });
  });

  app.post('/api/config/discord', (req, res) => {
    const config = getConfig();
    const { token, clientId, guildId, channelId, priorityChannelId } = req.body;
    if (token !== undefined) config.discord.token = token;
    if (clientId !== undefined) config.discord.clientId = clientId;
    if (guildId !== undefined) config.discord.guildId = guildId;
    if (channelId !== undefined) config.discord.channelId = channelId;
    if (priorityChannelId !== undefined) config.discord.priorityChannelId = priorityChannelId;
    saveConfig(config);
    console.log('[Config] Discord mis à jour');
    res.json({ ok: true });
  });

  app.post('/api/config/vinted', (req, res) => {
    const config = getConfig();
    const { cookie, domain, autoMessage, intervalSeconds } = req.body;
    if (cookie !== undefined) config.vinted.cookie = cookie;
    if (domain !== undefined) config.vinted.domain = domain;
    if (autoMessage !== undefined) config.vinted.autoMessage = autoMessage;
    if (intervalSeconds !== undefined) config.vinted.intervalSeconds = Math.max(15, intervalSeconds);
    saveConfig(config);
    console.log('[Config] Vinted mis à jour');
    res.json({ ok: true });
  });

  app.post('/api/test-discord', async (req, res) => {
    const config = getConfig();
    const token = req.body.token || config.discord?.token;
    if (!token) return res.json({ ok: false, message: 'Aucun token fourni' });

    try {
      const r = await fetch('https://discord.com/api/v10/users/@me', {
        headers: { Authorization: `Bot ${token}` },
      });
      if (r.ok) {
        const user = await r.json();
        res.json({ ok: true, user: { username: user.username, id: user.id, avatar: user.avatar } });
      } else {
        res.json({ ok: false, message: `Token invalide (${r.status})` });
      }
    } catch (err) {
      res.json({ ok: false, message: err.message });
    }
  });

  app.post('/api/test-vinted', async (req, res) => {
    const config = getConfig();
    const cookie = req.body.cookie || config.vinted?.cookie;
    if (!cookie) return res.json({ ok: false, message: 'Aucun cookie fourni' });

    const client = new VintedClient({ domain: config.vinted?.domain || 'www.vinted.fr', cookie });
    const result = await client.testConnection();

    if (result.ok) {
      config.vinted.cookie = cookie;
      saveConfig(config);
      if (result.authenticated) vintedUser = result.user;
    }

    res.json(result);
  });

  app.get('/api/discord/guilds', async (req, res) => {
    const config = getConfig();
    const token = config.discord?.token;
    if (!token) return res.json([]);

    try {
      const r = await fetch('https://discord.com/api/v10/users/@me/guilds', {
        headers: { Authorization: `Bot ${token}` },
      });
      if (r.ok) {
        const guilds = await r.json();
        res.json(guilds.map(g => ({ id: g.id, name: g.name, icon: g.icon })));
      } else {
        res.json([]);
      }
    } catch {
      res.json([]);
    }
  });

  app.get('/api/discord/channels/:guildId', async (req, res) => {
    const config = getConfig();
    const token = config.discord?.token;
    if (!token) return res.json([]);

    try {
      const r = await fetch(`https://discord.com/api/v10/guilds/${req.params.guildId}/channels`, {
        headers: { Authorization: `Bot ${token}` },
      });
      if (r.ok) {
        const channels = await r.json();
        res.json(channels.filter(c => c.type === 0).map(c => ({ id: c.id, name: c.name })));
      } else {
        res.json([]);
      }
    } catch {
      res.json([]);
    }
  });

  app.get('/api/searches', (req, res) => {
    res.json(getSearches());
  });

  app.post('/api/searches', (req, res) => {
    const { query, priceMax, condition, priority } = req.body;
    if (!query || priceMax === undefined) {
      return res.status(400).json({ error: 'Titre et prix max requis' });
    }
    const statusIds = condition && ETATS[condition] ? ETATS[condition].ids : [];
    const search = addSearch({ query, priceMax: parseFloat(priceMax), condition: condition || null, statusIds, priority: !!priority });
    console.log(`[Recherche] Ajoutée : "${query}" (max ${priceMax} €)${priority ? ' [PRIORITAIRE]' : ''}`);
    res.json(search);
  });

  app.patch('/api/searches/:id', (req, res) => {
    const { priority } = req.body;
    const updated = updateSearch(req.params.id, { priority: !!priority });
    if (updated) {
      console.log(`[Recherche] "${updated.query}" ${updated.priority ? '→ PRIORITAIRE' : '→ normal'}`);
      res.json(updated);
    } else {
      res.status(404).json({ error: 'Introuvable' });
    }
  });

  app.delete('/api/searches/:id', (req, res) => {
    const removed = removeSearch(req.params.id);
    if (removed) {
      console.log(`[Recherche] Supprimée : "${removed.query}"`);
      res.json(removed);
    } else {
      res.status(404).json({ error: 'Introuvable' });
    }
  });

  app.post('/api/bot/start', async (req, res) => {
    if (botRunning) return res.json({ ok: false, message: 'Bot déjà en cours' });

    const config = getConfig();
    if (!config.discord?.token) return res.json({ ok: false, message: 'Discord non configuré' });
    if (!config.discord?.clientId) return res.json({ ok: false, message: 'Client ID manquant' });
    if (!config.discord?.guildId) return res.json({ ok: false, message: 'Serveur Discord non sélectionné' });
    if (!config.discord?.channelId) return res.json({ ok: false, message: 'Salon Discord non sélectionné' });

    try {
      vinted = new VintedClient({
        domain: config.vinted?.domain || 'www.vinted.fr',
        cookie: config.vinted?.cookie || '',
      });

      bot = new DiscordBot(
        { ...config.discord, autoMessage: config.vinted?.autoMessage },
        vinted,
      );

      monitor = new Monitor(vinted, bot, {
        intervalSeconds: config.vinted?.intervalSeconds || 30,
      });

      await bot.start();
      monitor.start();
      botRunning = true;

      res.json({ ok: true });
    } catch (err) {
      botRunning = false;
      vinted = null;
      bot = null;
      monitor = null;
      console.error('[Bot] Erreur démarrage:', err.message);
      res.json({ ok: false, message: err.message });
    }
  });

  app.post('/api/bot/stop', async (req, res) => {
    if (!botRunning) return res.json({ ok: false, message: 'Bot non démarré' });

    try {
      monitor?.stop();
      await bot?.destroy();
    } catch (err) {
      console.error('[Bot] Erreur arrêt:', err.message);
    }

    botRunning = false;
    vinted = null;
    bot = null;
    monitor = null;
    console.log('[Bot] Arrêté');
    res.json({ ok: true });
  });

  app.get('/api/logs', (req, res) => {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
    });

    for (const log of logs.slice(-50)) {
      res.write(`data: ${JSON.stringify(log)}\n\n`);
    }

    const handler = (entry) => res.write(`data: ${JSON.stringify(entry)}\n\n`);
    logEmitter.on('log', handler);
    req.on('close', () => logEmitter.off('log', handler));
  });

  app.get('/api/etats', (req, res) => res.json(ETATS));

  return new Promise((resolve) => {
    const server = app.listen(port, () => resolve(server));
  });
}

function maskToken(t) {
  if (!t || t.length < 12) return '••••';
  return '••••' + t.slice(-8);
}

function isPlaceholder(v) {
  return !v || v.startsWith('VOTRE_') || v.startsWith('ID_');
}
