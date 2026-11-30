import {
  Client, GatewayIntentBits, EmbedBuilder, ActionRowBuilder,
  ButtonBuilder, ButtonStyle, ModalBuilder, TextInputBuilder,
  TextInputStyle, SlashCommandBuilder, REST, Routes,
  StringSelectMenuBuilder,
} from 'discord.js';
import { ETATS } from './vinted.js';
import { addSearch, removeSearch, getSearches } from './store.js';

const COLORS = {
  primary: 0x09B1BA,
  success: 0x2ECC71,
  warning: 0xF39C12,
  error:   0xE74C3C,
};

export class DiscordBot {
  constructor(config, vintedClient) {
    this.config = config;
    this.vinted = vintedClient;
    this.client = new Client({
      intents: [GatewayIntentBits.Guilds],
    });
    this.channel = null;
    this.priorityChannel = null;
  }

  async start() {
    await this.registerCommands();

    this.client.on('ready', async () => {
      console.log(`[Discord] Connecté en tant que ${this.client.user.tag}`);
      this.channel = await this.client.channels.fetch(this.config.channelId);
      if (this.config.priorityChannelId) {
        try {
          this.priorityChannel = await this.client.channels.fetch(this.config.priorityChannelId);
          console.log(`[Discord] Salon prioritaire: #${this.priorityChannel.name}`);
        } catch {
          console.warn('[Discord] Salon prioritaire introuvable');
        }
      }
    });

    this.client.on('interactionCreate', (i) => this.handleInteraction(i));

    await this.client.login(this.config.token);
  }

  async registerCommands() {
    const commands = [
      new SlashCommandBuilder()
        .setName('recherche')
        .setDescription('Gérer les recherches Vinted')
        .addSubcommand(sub =>
          sub.setName('ajouter')
            .setDescription('Ajouter une recherche')
            .addStringOption(o => o.setName('titre').setDescription('Mots-clés de recherche').setRequired(true))
            .addNumberOption(o => o.setName('prix_max').setDescription('Prix maximum en euros').setRequired(true))
            .addStringOption(o =>
              o.setName('etat').setDescription('État de l\'article (facultatif)')
                .addChoices(
                  { name: 'Neuf avec étiquette', value: 'neuf_etiquette' },
                  { name: 'Neuf sans étiquette', value: 'neuf' },
                  { name: 'Très bon état', value: 'tres_bon' },
                  { name: 'Bon état', value: 'bon' },
                  { name: 'Satisfaisant', value: 'satisfaisant' },
                )))
        .addSubcommand(sub =>
          sub.setName('supprimer')
            .setDescription('Supprimer une recherche')
            .addStringOption(o => o.setName('id').setDescription('ID de la recherche').setRequired(true)))
        .addSubcommand(sub =>
          sub.setName('liste')
            .setDescription('Voir toutes les recherches actives')),

      new SlashCommandBuilder()
        .setName('config')
        .setDescription('Configurer le bot')
        .addSubcommand(sub =>
          sub.setName('salon')
            .setDescription('Changer le salon de notifications')
            .addChannelOption(o => o.setName('canal').setDescription('Le salon').setRequired(true)))
        .addSubcommand(sub =>
          sub.setName('message')
            .setDescription('Changer le message automatique')
            .addStringOption(o => o.setName('texte').setDescription('Le message à envoyer').setRequired(true)))
        .addSubcommand(sub =>
          sub.setName('intervalle')
            .setDescription('Changer l\'intervalle de scan (secondes)')
            .addIntegerOption(o => o.setName('secondes').setDescription('Intervalle en secondes (min: 15)').setRequired(true))),
    ];

    const rest = new REST().setToken(this.config.token);
    await rest.put(
      Routes.applicationGuildCommands(this.config.clientId, this.config.guildId),
      { body: commands.map(c => c.toJSON()) },
    );
    console.log('[Discord] Commandes slash enregistrées');
  }

  async handleInteraction(interaction) {
    try {
      if (interaction.isChatInputCommand()) {
        await this.handleCommand(interaction);
      } else if (interaction.isButton()) {
        await this.handleButton(interaction);
      } else if (interaction.isModalSubmit()) {
        await this.handleModal(interaction);
      }
    } catch (err) {
      console.error('[Discord] Erreur interaction:', err.message);
      const reply = { content: `Erreur: ${err.message}`, ephemeral: true };
      if (interaction.replied || interaction.deferred) {
        await interaction.followUp(reply).catch(() => {});
      } else {
        await interaction.reply(reply).catch(() => {});
      }
    }
  }

  async handleCommand(interaction) {
    const group = interaction.commandName;
    const sub = interaction.options.getSubcommand();

    if (group === 'recherche') {
      if (sub === 'ajouter') {
        const titre = interaction.options.getString('titre');
        const prixMax = interaction.options.getNumber('prix_max');
        const etat = interaction.options.getString('etat');

        const search = addSearch({
          query: titre,
          priceMax: prixMax,
          condition: etat || null,
          statusIds: etat ? ETATS[etat]?.ids || [] : [],
        });

        const embed = new EmbedBuilder()
          .setTitle('Recherche ajoutée')
          .setColor(COLORS.success)
          .addFields(
            { name: 'Titre', value: titre, inline: true },
            { name: 'Prix max', value: `${prixMax} €`, inline: true },
            { name: 'État', value: etat ? ETATS[etat]?.label : 'Tous', inline: true },
            { name: 'ID', value: `\`${search.id}\``, inline: true },
          );

        await interaction.reply({ embeds: [embed] });
      }

      if (sub === 'supprimer') {
        const id = interaction.options.getString('id');
        const removed = removeSearch(id);
        if (removed) {
          await interaction.reply({
            embeds: [new EmbedBuilder()
              .setTitle('Recherche supprimée')
              .setColor(COLORS.warning)
              .setDescription(`**${removed.query}** (max ${removed.priceMax} €)`)],
          });
        } else {
          await interaction.reply({ content: 'Recherche introuvable.', ephemeral: true });
        }
      }

      if (sub === 'liste') {
        const searches = getSearches();
        if (!searches.length) {
          await interaction.reply({ content: 'Aucune recherche active.', ephemeral: true });
          return;
        }

        const embed = new EmbedBuilder()
          .setTitle(`Recherches actives (${searches.length})`)
          .setColor(COLORS.primary);

        for (const s of searches) {
          const etatLabel = s.condition ? ETATS[s.condition]?.label : 'Tous';
          embed.addFields({
            name: `${s.query}`,
            value: `Prix max: **${s.priceMax} €** | État: **${etatLabel}** | ID: \`${s.id}\``,
          });
        }

        await interaction.reply({ embeds: [embed] });
      }
    }

    if (group === 'config') {
      if (sub === 'salon') {
        const canal = interaction.options.getChannel('canal');
        this.config.channelId = canal.id;
        this.channel = canal;
        await interaction.reply({
          embeds: [new EmbedBuilder()
            .setTitle('Salon mis à jour')
            .setColor(COLORS.success)
            .setDescription(`Notifications dans ${canal}`)],
        });
      }

      if (sub === 'message') {
        const texte = interaction.options.getString('texte');
        this.config.autoMessage = texte;
        await interaction.reply({
          embeds: [new EmbedBuilder()
            .setTitle('Message auto mis à jour')
            .setColor(COLORS.success)
            .setDescription(`\`\`\`${texte}\`\`\``)],
        });
      }

      if (sub === 'intervalle') {
        const sec = Math.max(15, interaction.options.getInteger('secondes'));
        this.config.intervalSeconds = sec;
        await interaction.reply({
          embeds: [new EmbedBuilder()
            .setTitle('Intervalle mis à jour')
            .setColor(COLORS.success)
            .setDescription(`Scan toutes les **${sec} secondes**`)],
        });
      }
    }
  }

  async handleButton(interaction) {
    const [action, itemId] = interaction.customId.split(':');

    if (action === 'offer') {
      const modal = new ModalBuilder()
        .setCustomId(`offer_modal:${itemId}`)
        .setTitle('Faire une offre');

      modal.addComponents(
        new ActionRowBuilder().addComponents(
          new TextInputBuilder()
            .setCustomId('price')
            .setLabel('Votre prix (€)')
            .setStyle(TextInputStyle.Short)
            .setPlaceholder('Ex: 25')
            .setRequired(true),
        ),
      );

      await interaction.showModal(modal);
    }

    if (action === 'automsg') {
      await interaction.deferReply({ ephemeral: true });
      const userId = interaction.customId.split(':')[2];
      const msg = this.config.autoMessage || 'Bonjour, votre article m\'intéresse !';
      try {
        await this.vinted.sendMessage(parseInt(userId), msg);
        await interaction.editReply({ content: `Message envoyé au vendeur.` });
      } catch (err) {
        await interaction.editReply({ content: `Erreur: ${err.message}` });
      }
    }
  }

  async handleModal(interaction) {
    if (interaction.customId.startsWith('offer_modal:')) {
      await interaction.deferReply({ ephemeral: true });
      const itemId = parseInt(interaction.customId.split(':')[1]);
      const price = parseFloat(interaction.fields.getTextInputValue('price'));

      if (isNaN(price) || price <= 0) {
        await interaction.editReply({ content: 'Prix invalide.' });
        return;
      }

      try {
        await this.vinted.makeOffer(itemId, price);
        await interaction.editReply({ content: `Offre de **${price} €** envoyée !` });
      } catch (err) {
        await interaction.editReply({ content: `Erreur: ${err.message}` });
      }
    }
  }

  async postItem(item, searchQuery, { priority = false } = {}) {
    const target = (priority && this.priorityChannel) ? this.priorityChannel : this.channel;
    if (!target) return;

    const embed = new EmbedBuilder()
      .setTitle(item.title)
      .setURL(item.url)
      .setColor(priority ? COLORS.warning : COLORS.primary)
      .setThumbnail(item.photo)
      .setTimestamp();

    const fields = [
      { name: 'Prix', value: `**${item.price} €**`, inline: true },
    ];
    if (item.brand) fields.push({ name: 'Marque', value: `${item.brand}`, inline: true });
    if (item.size) fields.push({ name: 'Taille', value: `${item.size}`, inline: true });
    fields.push(
      { name: 'Vendeur', value: item.user?.login || 'Inconnu', inline: true },
      { name: 'Recherche', value: searchQuery, inline: true },
    );
    if (item.favouriteCount > 0) {
      fields.push({ name: 'Favoris', value: `${item.favouriteCount}`, inline: true });
    }
    embed.addFields(fields);

    if (item.photos?.length > 0) {
      embed.setImage(item.photos[0]);
    }

    const buttons = new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setLabel('Voir sur Vinted')
        .setStyle(ButtonStyle.Link)
        .setURL(item.url),
    );

    await target.send({ embeds: [embed], components: [buttons] });
  }

  async destroy() {
    this.client.destroy();
  }
}
