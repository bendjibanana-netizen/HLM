import {
  Client, GatewayIntentBits, Events, EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle,
  ActivityType, PermissionFlagsBits, ChannelType,
} from 'discord.js';
import { createLogger, errorMessage } from './logger.js';
import { searchLabel, searchTexts } from './matcher.js';

const log = createLogger('Discord');

const COLOR_DEFAULT = 0x09b1ba;
const COLOR_PRIORITY = 0xf39c12;
const READY_TIMEOUT_MS = 30_000;
const MAX_GALLERY = 4;

const REQUIRED_PERMISSIONS = [
  [PermissionFlagsBits.ViewChannel, 'Voir le salon'],
  [PermissionFlagsBits.SendMessages, 'Envoyer des messages'],
  [PermissionFlagsBits.EmbedLinks, 'Intégrer des liens'],
];

// Discord error codes after which retrying the same channel is pointless.
const FATAL_CODES = {
  10003: 'le salon Discord a été supprimé',
  50001: "le bot n'a plus accès au salon Discord",
  50013: 'le bot n\'a pas les permissions nécessaires dans le salon Discord',
};

function truncate(value, max) {
  const s = String(value);
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

function escapeMarkdown(value) {
  return String(value).replace(/([\\*_~`|[\]()<>#])/g, '\\$1');
}

export function formatPrice(amount, currency) {
  try {
    return new Intl.NumberFormat('fr-FR', { style: 'currency', currency }).format(amount);
  } catch {
    return `${amount.toFixed(2)} ${currency}`;
  }
}

function signed(amount, format) {
  return `${amount >= 0 ? '+' : '−'}${format(Math.abs(amount))}`;
}

function marketComparison(vsMarket) {
  const percent = Math.round(vsMarket * 100);
  if (percent < 0) return `${-percent} % moins cher que le marché`;
  if (percent > 0) return `${percent} % plus cher que le marché`;
  return 'au prix du marché';
}

// Text block shown at the top of the embed, right under the listing title.
export function resaleDescription(resale, currency) {
  if (!resale) return null;
  const money = (n) => formatPrice(n, currency);
  const { market } = resale;
  const lines = [];

  if (resale.target !== null) {
    const origin = resale.source === 'manual' ? ' *(votre prix visé)*' : '';
    lines.push(`**Prix de revente conseillé : ${money(resale.target)}**${origin}`);
    if (resale.margin !== null) lines.push(`Marge estimée : **${signed(resale.margin, money)}** (hors frais de port)`);
  } else if (market === null) {
    lines.push('**Prix de revente conseillé :** comparaison indisponible pour le moment');
  } else {
    lines.push(`**Prix de revente conseillé :** pas assez d'annonces similaires pour estimer (${market.count})`);
  }

  if (resale.marketUsable) {
    let line = `Marché : ${market.count} annonces similaires entre ${money(market.low)} et ${money(market.high)}`;
    if (resale.vsMarket !== null) line += ` · cet article est ${marketComparison(resale.vsMarket)}`;
    lines.push(line);
  }
  return lines.join('\n');
}

export function compareUrl(domain, query) {
  return `https://${domain}/catalog?${new URLSearchParams({ search_text: query })}`;
}

export function buildItemMessage(item, search, { domain, ping, resale = null }) {
  const priority = search.priority === true;
  const main = new EmbedBuilder()
    .setColor(priority ? COLOR_PRIORITY : COLOR_DEFAULT)
    .setAuthor({ name: truncate(`${priority ? '★ PRIORITAIRE · ' : ''}${searchLabel(search)}`, 256) })
    .setTitle(truncate(item.title, 256))
    .setURL(item.url)
    .setFooter({ text: `Vinted · ${domain.replace(/^www\./, '')}` })
    .setTimestamp(new Date());

  const fields = [];
  if (item.price !== null) {
    fields.push({ name: 'Prix', value: formatPrice(item.price, item.currency), inline: true });
  }
  if (item.totalPrice !== null && item.price !== null && item.totalPrice > item.price) {
    fields.push({ name: 'Total acheteur', value: formatPrice(item.totalPrice, item.currency), inline: true });
  }
  if (item.brand) fields.push({ name: 'Marque', value: truncate(item.brand, 1024), inline: true });
  if (item.size) fields.push({ name: 'Taille', value: truncate(item.size, 1024), inline: true });
  if (item.condition) fields.push({ name: 'État', value: truncate(item.condition, 1024), inline: true });
  if (item.favourites !== null) fields.push({ name: 'Favoris', value: String(item.favourites), inline: true });
  if (item.createdAt) {
    fields.push({ name: 'Publié', value: `<t:${Math.floor(Date.parse(item.createdAt) / 1000)}:R>`, inline: true });
  }
  if (item.seller.login) {
    const name = escapeMarkdown(truncate(item.seller.login, 80));
    fields.push({ name: 'Vendeur', value: item.seller.url ? `[${name}](${item.seller.url})` : name, inline: true });
  }
  if (fields.length) main.addFields(fields);
  const description = resaleDescription(resale, item.currency);
  if (description) main.setDescription(truncate(description, 4096));

  const photos = item.photos.slice(0, MAX_GALLERY);
  if (photos.length) main.setImage(photos[0]);
  // Embeds sharing the same URL are rendered by Discord as a single post with an image grid.
  const gallery = photos.slice(1).map((photo) => new EmbedBuilder().setURL(item.url).setImage(photo));

  const buttons = [
    new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel('Voir sur Vinted').setURL(item.url),
    new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel('Comparer les prix').setURL(compareUrl(domain, searchTexts(search)[0])),
  ];
  if (item.seller.url) {
    buttons.push(new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel('Profil du vendeur').setURL(item.seller.url));
  }

  const mention = priority && ping;
  return {
    ...(mention && { content: '@here' }),
    embeds: [main, ...gallery],
    components: [new ActionRowBuilder().addComponents(buttons)],
    allowedMentions: mention ? { parse: ['everyone'] } : { parse: [] },
  };
}

function fallbackMessage(item) {
  const price = item.price !== null ? ` — ${formatPrice(item.price, item.currency)}` : '';
  return {
    content: truncate(`**${escapeMarkdown(item.title)}**${price}\n${item.url}`, 2000),
    allowedMentions: { parse: [] },
  };
}

function loginErrorMessage(err) {
  if (err?.code === 'TokenInvalid') return 'Token Discord invalide : générez-en un nouveau dans le portail développeur';
  if (err?.code === 'DisallowedIntents') return 'Intents Discord refusés par le portail développeur';
  const network = err?.code || err?.cause?.code;
  if (['ENOTFOUND', 'ECONNREFUSED', 'ETIMEDOUT', 'ECONNRESET', 'EAI_AGAIN'].includes(network)) {
    return 'Impossible de joindre Discord : vérifiez votre connexion internet';
  }
  return `Connexion à Discord impossible : ${errorMessage(err)}`;
}

export class DiscordNotifier {
  constructor({ token, channelId, priorityChannelId, priorityPing, domain }) {
    this.token = token;
    this.channelId = channelId;
    this.priorityChannelId = priorityChannelId;
    this.priorityPing = priorityPing;
    this.domain = domain;
    this.client = null;
    this.channel = null;
    this.priorityChannel = null;
  }

  async start() {
    const client = new Client({ intents: [GatewayIntentBits.Guilds] });
    // An EventEmitter "error" without listener would crash the whole process.
    client.on(Events.Error, (err) => log.error(errorMessage(err)));
    client.on(Events.Warn, (message) => log.warn(message));
    client.on(Events.ShardDisconnect, () => log.warn('Connexion Discord perdue, reconnexion automatique…'));
    client.on(Events.ShardResume, () => log.info('Connexion Discord rétablie'));
    this.client = client;

    let timer;
    const ready = new Promise((resolve, reject) => {
      client.once(Events.ClientReady, resolve);
      timer = setTimeout(() => reject(new Error('Discord ne répond pas (délai de connexion dépassé)')), READY_TIMEOUT_MS);
    });

    try {
      try {
        await client.login(this.token);
      } catch (err) {
        throw new Error(loginErrorMessage(err));
      }
      await ready;
      this.channel = await this.resolveChannel(this.channelId, 'principal');
      if (this.priorityChannelId) {
        try {
          this.priorityChannel = await this.resolveChannel(this.priorityChannelId, 'prioritaire');
        } catch (err) {
          log.warn(`${errorMessage(err)} — les articles prioritaires iront dans le salon principal`);
        }
      }
    } catch (err) {
      ready.catch(() => {});
      await this.stop();
      throw err;
    } finally {
      clearTimeout(timer);
    }

    if (this.priorityPing) {
      const target = this.priorityChannel || this.channel;
      if (!target.permissionsFor(client.user)?.has(PermissionFlagsBits.MentionEveryone)) {
        log.warn(`Le bot n'a pas la permission « Mentionner @everyone, @here » dans #${target.name} : la mention ne sonnera pas`);
      }
    }

    const where = this.priorityChannel
      ? `#${this.channel.name} (prioritaires : #${this.priorityChannel.name})`
      : `#${this.channel.name}`;
    log.success(`Connecté en tant que ${client.user.tag}, publication dans ${where}`);
  }

  async resolveChannel(id, label) {
    const channel = await this.client.channels.fetch(id).catch(() => null);
    if (!channel) {
      throw new Error(`Salon ${label} introuvable : le bot n'est pas sur ce serveur ou n'a pas accès au salon`);
    }
    if (![ChannelType.GuildText, ChannelType.GuildAnnouncement].includes(channel.type)) {
      throw new Error(`Le salon ${label} (#${channel.name}) n'est pas un salon textuel`);
    }
    const permissions = channel.permissionsFor(this.client.user);
    const missing = REQUIRED_PERMISSIONS.filter(([flag]) => !permissions?.has(flag)).map(([, name]) => name);
    if (missing.length) {
      throw new Error(`Permissions manquantes pour le bot dans #${channel.name} : ${missing.join(', ')}`);
    }
    return channel;
  }

  async postItem(item, search, resale = null) {
    const target = search.priority && this.priorityChannel ? this.priorityChannel : this.channel;
    if (!target) throw Object.assign(new Error('Bot Discord arrêté'), { fatal: true });

    let payload;
    try {
      payload = buildItemMessage(item, search, { domain: this.domain, ping: this.priorityPing, resale });
    } catch {
      payload = fallbackMessage(item);
    }

    try {
      await target.send(payload);
    } catch (err) {
      if (FATAL_CODES[err?.code]) {
        throw Object.assign(new Error(`${FATAL_CODES[err.code]} (#${target.name})`), { fatal: true });
      }
      // Discord rejected the embed content: still deliver a plain alert with the link.
      if (err?.code === 50035 && payload.embeds) {
        await target.send(fallbackMessage(item));
        return;
      }
      throw err;
    }
  }

  setActivity(text) {
    try {
      this.client?.user?.setActivity(text, { type: ActivityType.Watching });
    } catch {
      // Presence is cosmetic.
    }
  }

  async stop() {
    const { client } = this;
    this.client = null;
    this.channel = null;
    this.priorityChannel = null;
    if (!client) return;
    try {
      await client.destroy();
    } catch {
      // Already disconnected.
    }
  }
}
