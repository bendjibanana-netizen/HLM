let botRunning = false;

document.addEventListener('DOMContentLoaded', () => {
  loadStatus();
  loadConfig();
  loadSearches();
  connectLogs();

  document.getElementById('btn-power').addEventListener('click', toggleBot);
  document.getElementById('discord-guild').addEventListener('change', onGuildChange);

  setInterval(loadStatus, 5000);
});

async function api(path, options = {}) {
  const res = await fetch(`/api${path}`, {
    headers: { 'Content-Type': 'application/json' },
    ...options,
    ...(options.body && { body: JSON.stringify(options.body) }),
  });
  return res.json();
}

// --- Status ---

async function loadStatus() {
  const s = await api('/status');
  botRunning = s.bot;

  const btn = document.getElementById('btn-power');
  btn.classList.toggle('running', s.bot);
  btn.title = s.bot ? 'Arrêter le bot' : 'Démarrer le bot';

  setBadge('badge-discord', s.discordConfigured);
  setBadge('badge-vinted', s.vintedConfigured);

  document.getElementById('search-count').textContent = `${s.searchCount} active${s.searchCount > 1 ? 's' : ''}`;

  if (s.vintedUser) {
    showVintedUser(s.vintedUser);
  }
}

function setBadge(id, ok) {
  const el = document.getElementById(id);
  el.classList.toggle('ok', ok);
  el.classList.toggle('err', !ok);
}

// --- Discord Config ---

async function loadConfig() {
  const c = await api('/config');

  if (c.discord.tokenSet) {
    document.getElementById('discord-token').placeholder = c.discord.token;
  }
  document.getElementById('discord-clientid').value = c.discord.clientId;
  document.getElementById('vinted-message').value = c.vinted.autoMessage;
  document.getElementById('vinted-interval').value = c.vinted.intervalSeconds;

  if (c.discord.tokenSet) {
    updateInviteLink();
    loadGuilds(c.discord.guildId, c.discord.channelId, c.discord.priorityChannelId);
  }

  if (c.discord.tokenSet && c.discord.clientId && c.discord.guildId && c.discord.channelId) {
    document.getElementById('discord-status').textContent = 'Configuré';
    document.getElementById('discord-status').classList.add('ok');
  }

  if (c.vinted.cookieSet) {
    document.getElementById('vinted-status').textContent = 'Connecté';
    document.getElementById('vinted-status').classList.add('ok');
    document.getElementById('vinted-cookie').placeholder = 'Cookie déjà enregistré (collez-en un nouveau pour remplacer)';
  }
}

async function testDiscord() {
  const token = document.getElementById('discord-token').value;
  if (!token) return toast('Entrez un token', 'error');

  const r = await api('/test-discord', { method: 'POST', body: { token } });
  if (r.ok) {
    toast(`Bot connecté : ${r.user.username}`);
    await api('/config/discord', { method: 'POST', body: { token } });
    updateInviteLink();
    loadGuilds();
  } else {
    toast(r.message, 'error');
  }
}

function updateInviteLink() {
  const clientId = document.getElementById('discord-clientid').value;
  const box = document.getElementById('discord-invite-box');
  const link = document.getElementById('discord-invite-link');
  if (clientId) {
    const url = `https://discord.com/api/oauth2/authorize?client_id=${clientId}&permissions=2147534848&scope=bot%20applications.commands`;
    link.href = url;
    box.classList.remove('hidden');
  }
}

async function refreshGuilds() {
  toast('Rafraîchissement...');
  await loadGuilds();
}

async function loadGuilds(savedGuildId, savedChannelId, savedPriorityChannelId) {
  const guilds = await api('/discord/guilds');
  const sel = document.getElementById('discord-guild');
  sel.innerHTML = '<option value="">-- Sélectionner --</option>';
  for (const g of guilds) {
    const opt = document.createElement('option');
    opt.value = g.id;
    opt.textContent = g.name;
    if (g.id === savedGuildId) opt.selected = true;
    sel.appendChild(opt);
  }

  const hint = document.getElementById('guild-hint');
  if (guilds.length === 0) {
    hint.classList.remove('hidden');
  } else {
    hint.classList.add('hidden');
  }

  if (savedGuildId) {
    loadChannels(savedGuildId, savedChannelId, savedPriorityChannelId);
  }
}

function toggleManualIds(e) {
  e.preventDefault();
  document.getElementById('manual-ids').classList.toggle('hidden');
}

async function onGuildChange() {
  const guildId = document.getElementById('discord-guild').value;
  if (guildId) loadChannels(guildId);
}

async function loadChannels(guildId, savedChannelId, savedPriorityChannelId) {
  const channels = await api(`/discord/channels/${guildId}`);

  const sel = document.getElementById('discord-channel');
  sel.innerHTML = '<option value="">-- Sélectionner --</option>';

  const psel = document.getElementById('discord-priority-channel');
  psel.innerHTML = '<option value="">-- Aucun --</option>';

  for (const c of channels) {
    const opt = document.createElement('option');
    opt.value = c.id;
    opt.textContent = `# ${c.name}`;
    if (c.id === savedChannelId) opt.selected = true;
    sel.appendChild(opt);

    const popt = document.createElement('option');
    popt.value = c.id;
    popt.textContent = `# ${c.name}`;
    if (c.id === savedPriorityChannelId) popt.selected = true;
    psel.appendChild(popt);
  }
}

async function saveDiscord() {
  const token = document.getElementById('discord-token').value || undefined;
  const clientId = document.getElementById('discord-clientid').value;
  const guildId = document.getElementById('discord-guild').value
    || document.getElementById('discord-guild-manual').value.trim();
  const channelId = document.getElementById('discord-channel').value
    || document.getElementById('discord-channel-manual').value.trim();

  if (!clientId) return toast('Client ID requis', 'error');
  if (!guildId) return toast('Sélectionnez un serveur ou entrez l\'ID manuellement', 'error');
  if (!channelId) return toast('Sélectionnez un salon ou entrez l\'ID manuellement', 'error');

  const priorityChannelId = document.getElementById('discord-priority-channel').value;
  const body = { clientId, guildId, channelId, priorityChannelId };
  if (token) body.token = token;

  await api('/config/discord', { method: 'POST', body });
  toast('Discord enregistré');
  loadStatus();
  loadConfig();
}

// --- Vinted Config ---

async function testVinted() {
  const cookie = document.getElementById('vinted-cookie').value;
  if (!cookie) return toast('Collez vos cookies', 'error');

  toast('Test en cours...');
  const r = await api('/test-vinted', { method: 'POST', body: { cookie } });

  if (r.ok && r.authenticated) {
    toast(`Connecté : ${r.user.login}`);
    showVintedUser(r.user);
    document.getElementById('vinted-status').textContent = 'Connecté';
    document.getElementById('vinted-status').classList.add('ok');
  } else if (r.ok && r.searchWorks) {
    toast(r.message, 'success');
    document.getElementById('vinted-status').textContent = 'Recherche OK';
    document.getElementById('vinted-status').classList.add('ok');
  } else {
    toast(r.message || 'Connexion échouée', 'error');
  }
}

function showVintedUser(user) {
  const el = document.getElementById('vinted-user-info');
  el.classList.remove('hidden');
  el.innerHTML = `
    ${user.photo ? `<img src="${user.photo}" alt="">` : ''}
    <span>Connecté en tant que <strong>${user.login}</strong></span>
  `;
}

async function saveVinted() {
  const cookie = document.getElementById('vinted-cookie').value || undefined;
  const autoMessage = document.getElementById('vinted-message').value;
  const intervalSeconds = parseInt(document.getElementById('vinted-interval').value) || 30;

  const body = { autoMessage, intervalSeconds };
  if (cookie) body.cookie = cookie;

  await api('/config/vinted', { method: 'POST', body });
  toast('Vinted enregistré');
  loadStatus();
}

// --- Searches ---

async function loadSearches() {
  const searches = await api('/searches');
  const list = document.getElementById('search-list');

  if (!searches.length) {
    list.innerHTML = '<p style="color:var(--text-dim);font-size:13px;text-align:center;padding:20px;">Aucune recherche. Ajoutez-en une ci-dessus.</p>';
    return;
  }

  const etatLabels = {
    neuf_etiquette: 'Neuf avec étiquette',
    neuf: 'Neuf sans étiquette',
    tres_bon: 'Très bon état',
    bon: 'Bon état',
    satisfaisant: 'Satisfaisant',
  };

  list.innerHTML = searches.map(s => `
    <div class="search-item">
      <div class="search-item-info">
        <strong>${esc(s.query)}</strong>${s.priority ? '<span class="priority-badge">PRIORITAIRE</span>' : ''}
        <span>${s.priceMax} € max</span>
        <span>${s.condition ? etatLabels[s.condition] || s.condition : 'Tous états'}</span>
      </div>
      <div class="search-item-actions">
        <button class="btn btn-sm ${s.priority ? 'btn-priority-active' : 'btn-priority'}" onclick="togglePriority('${s.id}', ${!s.priority})" title="${s.priority ? 'Retirer des prioritaires' : 'Marquer comme prioritaire'}">&#9733;</button>
        <button class="btn btn-danger btn-sm" onclick="deleteSearch('${s.id}')">Supprimer</button>
      </div>
    </div>
  `).join('');
}

async function addSearch() {
  const query = document.getElementById('search-query').value.trim();
  const priceMax = parseFloat(document.getElementById('search-price').value);
  const condition = document.getElementById('search-condition').value;
  const priority = document.getElementById('search-priority').checked;

  if (!query) return toast('Entrez un titre', 'error');
  if (!priceMax || priceMax <= 0) return toast('Entrez un prix max', 'error');

  await api('/searches', { method: 'POST', body: { query, priceMax, condition, priority } });
  document.getElementById('search-query').value = '';
  document.getElementById('search-price').value = '';
  document.getElementById('search-condition').value = '';
  document.getElementById('search-priority').checked = false;
  toast('Recherche ajoutée');
  loadSearches();
  loadStatus();
}

async function togglePriority(id, priority) {
  await api(`/searches/${id}`, { method: 'PATCH', body: { priority } });
  toast(priority ? 'Recherche marquée prioritaire' : 'Recherche retirée des prioritaires');
  loadSearches();
}

async function deleteSearch(id) {
  await api(`/searches/${id}`, { method: 'DELETE' });
  toast('Recherche supprimée');
  loadSearches();
  loadStatus();
}

// --- Bot Control ---

async function toggleBot() {
  const btn = document.getElementById('btn-power');
  btn.disabled = true;

  if (botRunning) {
    const r = await api('/bot/stop', { method: 'POST' });
    toast(r.ok ? 'Bot arrêté' : r.message, r.ok ? 'success' : 'error');
  } else {
    const r = await api('/bot/start', { method: 'POST' });
    toast(r.ok ? 'Bot démarré !' : r.message, r.ok ? 'success' : 'error');
  }

  btn.disabled = false;
  loadStatus();
}

// --- Logs ---

function connectLogs() {
  const src = new EventSource('/api/logs');
  src.onmessage = (e) => {
    const entry = JSON.parse(e.data);
    appendLog(entry);
  };
}

function appendLog(entry) {
  const container = document.getElementById('log-container');
  const div = document.createElement('div');
  div.className = `log-entry ${entry.level}`;
  const time = new Date(entry.time).toLocaleTimeString('fr-FR');
  div.innerHTML = `<span class="time">${time}</span><span class="msg">${esc(entry.message)}</span>`;
  container.appendChild(div);
  container.scrollTop = container.scrollHeight;

  while (container.children.length > 200) container.firstChild.remove();
}

function clearLogs() {
  document.getElementById('log-container').innerHTML = '';
}

// --- Helpers ---

function copyCode(btn) {
  const code = btn.parentElement.querySelector('code').textContent;
  navigator.clipboard.writeText(code);
  btn.textContent = 'Copié !';
  setTimeout(() => btn.textContent = 'Copier', 1500);
}

function toast(msg, type = 'success') {
  document.querySelectorAll('.toast').forEach(t => t.remove());
  const div = document.createElement('div');
  div.className = `toast ${type}`;
  div.textContent = msg;
  document.body.appendChild(div);
  setTimeout(() => div.remove(), 3000);
}

function esc(str) {
  const d = document.createElement('div');
  d.textContent = str;
  return d.innerHTML;
}
