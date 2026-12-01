'use strict';

const $ = (id) => document.getElementById(id);

const state = {
  config: null,
  searches: [],
  conditions: {},
  domains: [],
  limits: { intervalMin: 15, intervalMax: 3600 },
  status: null,
  online: true,
  toggleBusy: false,
  editingId: null,
  previewSearchId: null,
  logBoot: null,
  lastLogId: 0,
};

// ---------- Helpers ----------

function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === null || value === undefined || value === false) continue;
    if (key === 'class') el.className = value;
    else if (key === 'text') el.textContent = value;
    else if (key.startsWith('on')) el.addEventListener(key.slice(2), value);
    else if (typeof value === 'boolean') el[key] = value;
    else el.setAttribute(key, value);
  }
  for (const child of children.flat()) {
    if (child === null || child === undefined || child === false) continue;
    el.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return el;
}

async function api(method, path, body) {
  const init = { method, headers: {} };
  if (method !== 'GET') init.headers['X-HLM-Request'] = '1';
  if (body !== undefined) {
    init.headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  let res;
  try {
    res = await fetch(`/api${path}`, init);
  } catch {
    throw new Error('Vinted BOT ne répond pas : le programme est-il toujours lancé ?');
  }
  if (res.status === 204) return null;
  const data = await res.json().catch(() => null);
  if (res.status === 401 && data?.login) {
    window.location.replace('/login.html');
    throw new Error(data.error);
  }
  if (!res.ok) throw new Error(data?.error || `Erreur ${res.status}`);
  return data;
}

function toast(message, type = 'success', duration = 3500) {
  const el = h('div', { class: `toast ${type}`, text: message });
  const container = $('toasts');
  container.append(el);
  while (container.childElementCount > 4) container.firstElementChild.remove();
  setTimeout(() => el.remove(), duration);
}

async function withBusy(button, task) {
  if (button.disabled) return;
  button.disabled = true;
  try {
    await task();
  } finally {
    button.disabled = false;
  }
}

const isHttpsUrl = (value) => typeof value === 'string' && value.startsWith('https://');

function formatNumber(value) {
  return Number(value).toLocaleString('fr-FR', { maximumFractionDigits: 2 });
}

function formatMoney(amount, currency = 'EUR') {
  if (amount === null || amount === undefined) return '';
  const digits = Number.isInteger(amount) ? 0 : 2;
  try {
    return new Intl.NumberFormat('fr-FR', {
      style: 'currency', currency, minimumFractionDigits: digits, maximumFractionDigits: 2,
    }).format(amount);
  } catch {
    return `${formatNumber(amount)} ${currency}`;
  }
}

const SVG_NS = 'http://www.w3.org/2000/svg';

function icon(name, extraClass = '') {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('class', `icon ${extraClass}`.trim());
  svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS(SVG_NS, 'use');
  use.setAttribute('href', `#i-${name}`);
  svg.append(use);
  return svg;
}

function plural(count, word) {
  return `${count} ${word}${count > 1 ? 's' : ''}`;
}

function ago(iso) {
  if (!iso) return '—';
  const seconds = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 1000));
  if (seconds < 5) return "à l'instant";
  if (seconds < 60) return `il y a ${seconds} s`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `il y a ${minutes} min`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `il y a ${hours} h`;
  return new Date(iso).toLocaleDateString('fr-FR');
}

function clock(iso) {
  const date = new Date(iso);
  const time = date.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
  return date.toDateString() === new Date().toDateString() ? time : `${date.toLocaleDateString('fr-FR')} ${time}`;
}

function until(iso) {
  const seconds = Math.round((Date.parse(iso) - Date.now()) / 1000);
  if (seconds <= 1) return 'imminent';
  if (seconds < 60) return `dans ${seconds} s`;
  return `dans ${Math.round(seconds / 60)} min`;
}

function searchLabel(search) {
  const brands = search.brands.join(' / ');
  if (brands && search.query) return `${brands} · ${search.query}`;
  return brands || search.query;
}

function priceLabel(search) {
  const { priceMin: min, priceMax: max } = search;
  if (min !== null && max !== null) return `${formatNumber(min)} – ${formatNumber(max)} €`;
  if (max !== null) return `≤ ${formatNumber(max)} €`;
  if (min !== null) return `≥ ${formatNumber(min)} €`;
  return 'Tous les prix';
}

// ---------- Banner & status ----------

function renderBanner() {
  const banner = $('banner');
  const status = state.status;
  let kind = null;
  let message = '';
  if (status?.state === 'stopped' && status.lastError) {
    kind = 'error';
    message = `Le bot n'a pas pu démarrer : ${status.lastError}`;
  } else if (state.config && !(state.config.discord.tokenSet && state.config.discord.channelId)) {
    kind = 'info';
    message = 'Pour commencer : collez le token de votre bot Discord, choisissez un serveur et un salon, enregistrez, puis cliquez sur Démarrer.';
  } else if (!state.searches.length) {
    kind = 'info';
    message = 'Ajoutez votre première recherche avec le bouton « + Nouvelle recherche ».';
  }
  banner.className = kind ? `banner ${kind}` : 'banner hidden';
  banner.textContent = message;
}

async function refreshStatus() {
  try {
    state.status = await api('GET', '/status');
    state.online = true;
  } catch {
    state.online = false;
  }
  renderStatus();
}

function renderStatus() {
  const pill = $('bot-pill');
  const label = $('bot-pill-text');
  const button = $('btn-toggle');
  const status = state.status;

  $('stat-active').textContent = state.searches.filter((s) => s.enabled).length;

  if (!state.online || !status) {
    pill.dataset.state = 'offline';
    label.textContent = 'Hors ligne';
    button.disabled = true;
    return;
  }

  const labels = { stopped: 'Arrêté', starting: 'Démarrage…', running: 'Actif', stopping: 'Arrêt…' };
  const running = status.state === 'running';
  pill.dataset.state = status.state;
  label.textContent = labels[status.state] ?? status.state;
  button.textContent = running ? 'Arrêter' : 'Démarrer';
  button.className = `btn ${running ? 'btn-danger' : 'btn-primary'}`;
  button.disabled = state.toggleBusy || status.state === 'starting' || status.state === 'stopping';

  const monitor = status.monitor;
  $('stat-posted').textContent = monitor ? monitor.posted : 0;
  $('stat-last').textContent = monitor?.lastCycleAt ? ago(monitor.lastCycleAt) : '—';
  $('stat-next').textContent = monitor?.nextCycleAt ? until(monitor.nextCycleAt) : running ? 'en cours' : '—';

  updateSearchStats();
  renderBanner();
}

async function toggleBot() {
  const running = state.status?.state === 'running';
  state.toggleBusy = true;
  if (state.status) state.status = { ...state.status, state: running ? 'stopping' : 'starting' };
  renderStatus();
  try {
    state.status = await api('POST', running ? '/bot/stop' : '/bot/start');
    toast(running ? 'Bot arrêté' : 'Bot démarré : surveillance en cours');
  } catch (err) {
    toast(err.message, 'error', 8000);
    await refreshStatus();
  } finally {
    state.toggleBusy = false;
    renderStatus();
  }
}

// ---------- Searches ----------

function searchStats(search) {
  if (!search.enabled) return { text: 'En pause', error: false };
  if (state.status?.state !== 'running') return { text: 'Bot arrêté', error: false };
  const stat = state.status.monitor?.searches?.[search.id];
  if (!stat) {
    return { text: search.warmedUp ? 'En attente du prochain scan' : 'Préparation au premier scan', error: false };
  }
  if (stat.lastError) return { text: `Erreur : ${stat.lastError}`, error: true };
  const warmedUpAt = state.status.warmup?.[search.id];
  const parts = [];
  if (stat.posted) parts.push(`${plural(stat.posted, 'annonce')} envoyée${stat.posted > 1 ? 's' : ''}`);
  else if (warmedUpAt) parts.push(`en attente des annonces publiées après ${clock(warmedUpAt)}`);
  else parts.push('aucune annonce envoyée');
  parts.push(`scan ${ago(stat.lastScanAt)}`);
  if (stat.matches !== null && stat.results !== null) parts.push(`${stat.matches}/${stat.results} correspondent`);
  return { text: parts.join(' · '), error: false };
}

function updateSearchStats() {
  for (const search of state.searches) {
    const el = document.querySelector(`[data-stats="${CSS.escape(search.id)}"]`);
    if (!el) continue;
    const { text, error } = searchStats(search);
    el.textContent = text;
    el.classList.toggle('error', error);
  }
}

function renderSearches() {
  const list = $('search-list');
  list.replaceChildren();
  if (!state.searches.length) {
    list.append(h('div', { class: 'empty', text: 'Aucune recherche pour le moment.' }));
  } else {
    for (const search of state.searches) list.append(searchRow(search));
  }
  updateSearchStats();
  renderStatus();
}

function searchRow(search) {
  const tags = [];
  if (search.priority) tags.push(h('span', { class: 'tag tag-priority' }, icon('star', 'icon-sm'), 'Prioritaire'));
  if (!search.enabled) tags.push(h('span', { class: 'tag', text: 'En pause' }));
  tags.push(h('span', { class: 'tag', text: priceLabel(search) }));
  if (search.resalePrice !== null) tags.push(h('span', { class: 'tag', text: `Revente visée ${formatMoney(search.resalePrice)}` }));
  if (search.conditions.length) {
    tags.push(h('span', { class: 'tag', text: search.conditions.map((k) => state.conditions[k]?.label ?? k).join(', ') }));
  }
  if (search.exclude.length) tags.push(h('span', { class: 'tag', text: `Sans : ${search.exclude.join(', ')}` }));
  if (search.strict) tags.push(h('span', { class: 'tag', text: 'Titre strict' }));

  const classes = ['scard'];
  if (!search.enabled) classes.push('paused');
  if (search.priority) classes.push('priority');
  const starLabel = search.priority ? 'Retirer des prioritaires' : 'Marquer comme prioritaire';

  return h('article', { class: classes.join(' ') },
    h('div', { class: 'scard-head' },
      h('label', { class: 'switch', title: search.enabled ? 'Mettre en pause' : 'Activer' },
        h('input', {
          type: 'checkbox',
          checked: search.enabled,
          'aria-label': search.enabled ? 'Mettre en pause' : 'Activer',
          onchange: (e) => patchSearch(search, { enabled: e.target.checked }, e.target),
        }),
        h('span', { class: 'slider' })),
      h('div', { class: 'scard-title', text: searchLabel(search) }),
      h('button', {
        class: `icon-btn star${search.priority ? ' on' : ''}`,
        type: 'button',
        title: starLabel,
        'aria-label': starLabel,
        'aria-pressed': String(search.priority),
        onclick: (e) => patchSearch(search, { priority: !search.priority }, e.currentTarget),
      }, icon('star'))),
    h('div', { class: 'scard-tags' }, tags),
    h('div', { class: 'search-stats', 'data-stats': search.id }),
    h('div', { class: 'scard-actions' },
      h('button', { class: 'btn btn-secondary', type: 'button', onclick: (e) => runPreview(search, e.currentTarget, search.id) }, icon('eye'), 'Aperçu'),
      h('button', { class: 'btn btn-secondary', type: 'button', onclick: () => openSearchDialog(search) }, icon('edit'), 'Modifier'),
      h('button', {
        class: 'icon-btn icon-btn-bordered danger',
        type: 'button',
        title: 'Supprimer',
        'aria-label': 'Supprimer',
        onclick: (e) => removeSearch(search, e.currentTarget),
      }, icon('trash'))));
}

function replaceSearch(updated) {
  const index = state.searches.findIndex((s) => s.id === updated.id);
  if (index === -1) state.searches.push(updated);
  else state.searches[index] = updated;
}

async function patchSearch(search, patch, control) {
  control.disabled = true;
  try {
    const updated = await api('PATCH', `/searches/${encodeURIComponent(search.id)}`, patch);
    replaceSearch(updated);
    if ('priority' in patch) {
      if (updated.priority && !state.config.discord.priorityChannelId) {
        toast('★ Prioritaire, mais aucun salon prioritaire n\'est choisi : les annonces iront dans le salon principal', 'warn', 6000);
      } else {
        toast(updated.priority ? `★ « ${searchLabel(updated)} » ira dans le salon prioritaire` : `« ${searchLabel(updated)} » n'est plus prioritaire`);
      }
    } else {
      toast(updated.enabled ? `« ${searchLabel(updated)} » activée` : `« ${searchLabel(updated)} » mise en pause`);
    }
  } catch (err) {
    toast(err.message, 'error', 6000);
  } finally {
    renderSearches();
  }
}

async function removeSearch(search, button) {
  if (!window.confirm(`Supprimer la recherche « ${searchLabel(search)} » ?`)) return;
  await withBusy(button, async () => {
    try {
      await api('DELETE', `/searches/${encodeURIComponent(search.id)}`);
      state.searches = state.searches.filter((s) => s.id !== search.id);
      renderSearches();
      toast('Recherche supprimée');
    } catch (err) {
      toast(err.message, 'error', 6000);
    }
  });
}

// ---------- Search dialog ----------

function renderConditionChips() {
  const container = $('f-conditions');
  container.replaceChildren(...Object.entries(state.conditions).map(([key, condition]) => (
    h('label', { class: 'chip-toggle' },
      h('input', { type: 'checkbox', value: key }),
      h('span', { text: condition.label }))
  )));
}

function setFormError(message) {
  const el = $('search-form-error');
  el.textContent = message || '';
  el.classList.toggle('hidden', !message);
}

function openSearchDialog(search = null) {
  state.editingId = search ? search.id : null;
  $('search-dialog-title').textContent = search ? 'Modifier la recherche' : 'Nouvelle recherche';
  $('f-brands').value = search ? search.brands.join(', ') : '';
  $('f-query').value = search?.query ?? '';
  $('f-price-min').value = search?.priceMin ?? '';
  $('f-price-max').value = search?.priceMax ?? '';
  $('f-resale').value = search?.resalePrice ?? '';
  for (const input of $('f-conditions').querySelectorAll('input')) {
    input.checked = Boolean(search?.conditions.includes(input.value));
  }
  $('f-exclude').value = search ? search.exclude.join(', ') : '';
  $('f-strict').checked = search ? search.strict : true;
  $('f-priority').checked = Boolean(search?.priority);
  for (const input of [$('f-brands'), $('f-query'), $('f-price-min'), $('f-price-max'), $('f-resale')]) {
    input.classList.remove('invalid');
  }
  setFormError(null);
  $('search-dialog').showModal();
  $('f-brands').focus();
}

// Returns the form values, or null after showing an error.
function readSearchForm() {
  const fields = [['f-price-min', 'Prix minimum', 0], ['f-price-max', 'Prix maximum', 0], ['f-resale', 'Prix de revente visé', 0.01]];
  for (const [id, label, min] of fields) {
    const input = $(id);
    const bad = input.validity.badInput || (input.value !== '' && Number(input.value) < min);
    input.classList.toggle('invalid', bad);
    if (bad) {
      setFormError(`${label} invalide`);
      input.focus();
      return null;
    }
  }
  const query = $('f-query').value.trim();
  const brands = $('f-brands').value.split(',').map((b) => b.trim()).filter(Boolean);
  const missing = !query && !brands.length;
  $('f-query').classList.toggle('invalid', missing);
  $('f-brands').classList.toggle('invalid', missing);
  if (missing) {
    setFormError('Indiquez au moins une marque ou des mots-clés');
    $('f-brands').focus();
    return null;
  }
  const min = $('f-price-min').value;
  const max = $('f-price-max').value;
  if (min !== '' && max !== '' && Number(min) > Number(max)) {
    setFormError('Le prix minimum est supérieur au prix maximum');
    return null;
  }
  setFormError(null);
  const resale = $('f-resale').value;
  return {
    query,
    brands,
    priceMin: min === '' ? null : Number(min),
    priceMax: max === '' ? null : Number(max),
    resalePrice: resale === '' ? null : Number(resale),
    conditions: [...$('f-conditions').querySelectorAll('input:checked')].map((i) => i.value),
    exclude: $('f-exclude').value,
    strict: $('f-strict').checked,
    priority: $('f-priority').checked,
  };
}

async function submitSearchForm(event) {
  event.preventDefault();
  const body = readSearchForm();
  if (!body) return;
  await withBusy($('btn-form-save'), async () => {
    try {
      const editing = state.editingId;
      const saved = editing
        ? await api('PUT', `/searches/${encodeURIComponent(editing)}`, body)
        : await api('POST', '/searches', body);
      replaceSearch(saved);
      renderSearches();
      $('search-dialog').close();
      if (!editing) {
        toast('Recherche ajoutée : seules les annonces publiées à partir de maintenant seront envoyées. Pour recevoir celles déjà en ligne : Aperçu → Envoyer sur Discord.', 'success', 8000);
      } else {
        toast(saved.warmedUp ? 'Recherche modifiée' : 'Recherche modifiée : elle repartira des annonces publiées à partir de maintenant', 'success', 5000);
      }
    } catch (err) {
      setFormError(err.message);
    }
  });
}

// ---------- Preview ----------

async function runPreview(search, button, savedId = null) {
  await withBusy(button, async () => {
    const content = [...button.childNodes];
    button.textContent = 'Recherche…';
    try {
      const data = await api('POST', '/preview', search);
      state.previewSearchId = savedId;
      showPreview(searchLabel(search), data);
    } catch (err) {
      toast(err.message, 'error', 7000);
    } finally {
      button.replaceChildren(...content);
    }
  });
}

function showPreview(query, data) {
  $('preview-title').textContent = `Aperçu : « ${query} »`;
  const total = data.total !== null ? ` (${data.total.toLocaleString('fr-FR')} résultats au total sur Vinted)` : '';
  let summary = `${plural(data.matched, 'annonce')} correspond${data.matched > 1 ? 'ent' : ''} à vos critères parmi les ${data.fetched} plus récentes${total}.`;
  if (data.fetched && !data.matched) summary += ' Élargissez les critères (prix, états, mots exclus, titre strict).';
  if (!data.fetched) summary = 'Aucune annonce trouvée sur Vinted pour ces mots-clés.';
  $('preview-summary').textContent = summary;

  const target = renderMarket(data.resale, data.items[0]?.currency || 'EUR');

  $('preview-grid').replaceChildren(...data.items.map((item) => {
    const extra = [item.brand, item.size, item.condition].filter(Boolean).join(' · ');
    const cost = item.totalPrice ?? item.price;
    const margin = target !== null && cost !== null ? Math.round((target - cost) * 100) / 100 : null;
    const image = isHttpsUrl(item.photo)
      ? h('img', {
        src: item.photo,
        alt: '',
        loading: 'lazy',
        referrerpolicy: 'no-referrer',
        onerror: (e) => e.currentTarget.replaceWith(h('div', { class: 'no-photo', text: 'Photo indisponible' })),
      })
      : h('div', { class: 'no-photo', text: 'Pas de photo' });
    return h('a', { class: 'preview-card', href: isHttpsUrl(item.url) ? item.url : '#', target: '_blank', rel: 'noopener noreferrer' },
      image,
      h('div', { class: 'preview-info' },
        h('span', { class: 'preview-price', text: formatMoney(item.price, item.currency) || 'Prix inconnu' }),
        h('span', { class: 'preview-name', text: item.title }),
        extra ? h('span', { class: 'preview-extra', text: extra }) : null,
        margin !== null ? h('span', {
          class: `preview-margin ${margin >= 0 ? 'up' : 'down'}`,
          text: `Marge ${margin >= 0 ? '+' : '−'}${formatMoney(Math.abs(margin), item.currency)}`,
        }) : null));
  }));
  const canPush = Boolean(state.previewSearchId) && data.matched > 0;
  $('preview-footer').classList.toggle('hidden', !canPush);
  const push = $('btn-push');
  push.disabled = false;
  push.textContent = `Envoyer sur Discord (${Math.min(data.matched, 15)})`;
  $('preview-dialog').showModal();
}

async function pushCurrent() {
  const button = $('btn-push');
  const id = state.previewSearchId;
  if (!id) return;
  await withBusy(button, async () => {
    button.textContent = 'Envoi en cours…';
    try {
      const data = await api('POST', `/searches/${encodeURIComponent(id)}/push`);
      toast(`${plural(data.sent, 'annonce')} envoyée${data.sent > 1 ? 's' : ''} sur Discord`);
      if (data.error) toast(`Envoi interrompu : ${data.error}`, 'error', 8000);
      button.textContent = 'Envoyé';
    } catch (err) {
      toast(err.message, 'error', 8000);
      button.textContent = 'Réessayer';
      return;
    }
    refreshStatus();
  });
  if (button.textContent === 'Envoyé') button.disabled = true;
}

// Shows the market box and returns the resale price used for margins (or null).
function renderMarket(resale, currency) {
  const box = $('preview-market');
  const market = resale?.market;
  const usable = Boolean(market && market.count >= resale.minSample);
  const target = resale?.target ?? (usable ? market.median : null);

  let text;
  if (!resale?.enabled && resale?.target === null) {
    box.classList.add('hidden');
    return null;
  }
  if (usable) {
    text = `Marché : ≈ ${formatMoney(market.median, currency)} (fourchette ${formatMoney(market.low, currency)} – ${formatMoney(market.high, currency)}, ${plural(market.count, 'annonce')} similaire${market.count > 1 ? 's' : ''} en ligne)`;
  } else if (!resale.enabled) {
    text = 'Estimation automatique désactivée dans les paramètres';
  } else if (market) {
    text = `Pas assez d'annonces similaires pour estimer le marché (${market.count})`;
  } else {
    text = 'Comparaison avec le marché indisponible pour le moment';
  }

  box.replaceChildren(...[
    h('span', { text }),
    resale.target !== null ? h('strong', { text: `Revente visée : ${formatMoney(resale.target, currency)}` }) : null,
    h('span', { class: 'spacer' }),
    isHttpsUrl(resale.compareUrl)
      ? h('a', { class: 'btn btn-sm', href: resale.compareUrl, target: '_blank', rel: 'noopener noreferrer', text: 'Comparer sur Vinted' })
      : null,
  ].filter(Boolean));
  box.classList.remove('hidden');
  return target;
}

// ---------- Discord ----------

function renderDiscord() {
  const discord = state.config.discord;
  const tokenInput = $('discord-token');
  tokenInput.value = '';
  tokenInput.placeholder = discord.tokenSet
    ? `Token enregistré (${discord.tokenHint}) — collez-en un autre pour le remplacer`
    : 'Collez le token de votre bot';
  $('discord-ping').checked = discord.priorityPing;

  const summary = $('discord-summary');
  if (!discord.tokenSet) summary.textContent = 'Non configuré';
  else if (!discord.channelId) summary.textContent = 'Token enregistré, salon à choisir';
  else if (state.botName) summary.textContent = `Bot ${state.botName} configuré`;
  else summary.textContent = 'Configuré';
}

function reportRestart(restart) {
  if (!restart) return;
  if (restart.ok) toast('Bot redémarré avec la nouvelle configuration');
  else toast(`Enregistré, mais le bot n'a pas pu redémarrer : ${restart.error}`, 'error', 8000);
}

async function verifyToken({ silent = false } = {}) {
  const token = $('discord-token').value.trim();
  if (!token && !state.config.discord.tokenSet) {
    toast("Collez d'abord le token du bot", 'error');
    return false;
  }
  try {
    const data = await api('POST', '/discord/verify', token ? { token } : {});
    state.config = data.config;
    state.botName = data.username;
    const link = $('invite-link');
    link.href = data.inviteUrl;
    $('invite-box').classList.remove('hidden');
    renderDiscord();
    if (!silent) toast(`Bot reconnu : ${data.username}`);
    reportRestart(data.restart);
    await loadGuilds();
    return true;
  } catch (err) {
    if (silent) $('discord-summary').textContent = `Vérification du token impossible : ${err.message}`;
    else toast(err.message, 'error', 7000);
    return false;
  }
}

function fillChannelSelect(select, channels, firstLabel, wanted) {
  select.replaceChildren(h('option', { value: '', text: firstLabel }));
  let group = null;
  let groupName = null;
  for (const channel of channels) {
    if (channel.category !== groupName) {
      groupName = channel.category;
      group = groupName ? h('optgroup', { label: groupName }) : null;
      if (group) select.append(group);
    }
    (group ?? select).append(h('option', { value: channel.id, text: `# ${channel.name}` }));
  }
  select.value = channels.some((c) => c.id === wanted) ? wanted : '';
}

async function loadGuilds() {
  const select = $('discord-guild');
  let guilds;
  try {
    guilds = await api('GET', '/discord/guilds');
  } catch (err) {
    toast(err.message, 'error', 6000);
    return;
  }
  const wanted = select.value || state.config.discord.guildId;
  select.replaceChildren(h('option', {
    value: '',
    text: guilds.length ? '— Choisir un serveur —' : "Aucun serveur : invitez d'abord le bot",
  }));
  for (const guild of guilds) select.append(h('option', { value: guild.id, text: guild.name }));
  select.value = guilds.some((g) => g.id === wanted) ? wanted : '';
  await loadChannels();
}

async function loadChannels() {
  const guildId = $('discord-guild').value;
  const main = $('discord-channel');
  const priority = $('discord-priority-channel');
  if (!guildId) {
    fillChannelSelect(main, [], '—', '');
    fillChannelSelect(priority, [], 'Aucun', '');
    return;
  }
  let channels;
  try {
    channels = await api('GET', `/discord/guilds/${encodeURIComponent(guildId)}/channels`);
  } catch (err) {
    toast(err.message, 'error', 6000);
    return;
  }
  const sameGuild = guildId === state.config.discord.guildId;
  fillChannelSelect(main, channels, '— Choisir un salon —', main.value || (sameGuild ? state.config.discord.channelId : ''));
  fillChannelSelect(priority, channels, 'Aucun', priority.value || (sameGuild ? state.config.discord.priorityChannelId : ''));
}

async function testDiscord() {
  await withBusy($('btn-test-discord'), async () => {
    try {
      const { results } = await api('POST', '/discord/test');
      for (const r of results) {
        if (r.ok) toast(`Salon ${r.label} : message de test envoyé, vérifiez Discord`);
        else toast(`Salon ${r.label} : ${r.error}`, 'error', 9000);
      }
    } catch (err) {
      toast(err.message, 'error', 7000);
    }
  });
}

async function saveDiscord() {
  await withBusy($('btn-save-discord'), async () => {
    if ($('discord-token').value.trim() && !(await verifyToken())) return;
    if (!state.config.discord.tokenSet) {
      toast("Collez et vérifiez d'abord le token du bot", 'error');
      return;
    }
    try {
      const data = await api('PUT', '/config/discord', {
        guildId: $('discord-guild').value,
        channelId: $('discord-channel').value,
        priorityChannelId: $('discord-priority-channel').value,
        priorityPing: $('discord-ping').checked,
      });
      state.config = data.config;
      renderDiscord();
      renderBanner();
      toast('Configuration Discord enregistrée');
      reportRestart(data.restart);
    } catch (err) {
      toast(err.message, 'error', 6000);
    }
  });
}

// ---------- Settings ----------

function renderSettings() {
  const { intervalMin, intervalMax } = state.limits;
  const domain = $('setting-domain');
  domain.replaceChildren(...state.domains.map((d) => h('option', { value: d.value, text: d.label })));
  domain.value = state.config.vinted.domain;
  const interval = $('setting-interval');
  interval.min = intervalMin;
  interval.max = intervalMax;
  interval.value = state.config.vinted.intervalSeconds;
  $('interval-hint').textContent = `Entre ${intervalMin} et ${intervalMax} s. Trop court = risque de blocage par Vinted : 30 à 90 s est un bon compromis.`;
  $('setting-autostart').checked = state.config.autoStart;
  $('setting-resale').checked = state.config.vinted.resaleEstimate;
}

async function saveSettings() {
  const input = $('setting-interval');
  const interval = Number(input.value);
  const { intervalMin, intervalMax } = state.limits;
  const valid = Number.isInteger(interval) && interval >= intervalMin && interval <= intervalMax;
  input.classList.toggle('invalid', !valid);
  if (!valid) {
    toast(`L'intervalle doit être un nombre entier entre ${intervalMin} et ${intervalMax}`, 'error');
    return;
  }
  await withBusy($('btn-save-settings'), async () => {
    try {
      const data = await api('PUT', '/config/general', {
        domain: $('setting-domain').value,
        intervalSeconds: interval,
        resaleEstimate: $('setting-resale').checked,
        autoStart: $('setting-autostart').checked,
      });
      state.config = data.config;
      toast('Paramètres enregistrés');
    } catch (err) {
      toast(err.message, 'error', 6000);
    }
  });
}

// ---------- Logs ----------

function appendLog(entry) {
  const list = $('log-list');
  const nearBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 40;
  list.append(h('div', { class: `log-entry ${entry.level}` },
    h('span', { class: 'log-time', text: new Date(entry.time).toLocaleTimeString('fr-FR') }),
    h('span', { class: 'log-scope', text: entry.scope }),
    h('span', { class: 'log-msg', text: entry.message })));
  while (list.childElementCount > 400) list.firstElementChild.remove();
  if (nearBottom) list.scrollTop = list.scrollHeight;
}

function connectLogs() {
  const source = new EventSource('/api/logs');
  source.onmessage = (event) => {
    let entry;
    try {
      entry = JSON.parse(event.data);
    } catch {
      return;
    }
    // EventSource replays recent entries on reconnect: skip the ones already shown.
    if (entry.boot !== state.logBoot) {
      state.logBoot = entry.boot;
      state.lastLogId = 0;
    }
    if (entry.id <= state.lastLogId) return;
    state.lastLogId = entry.id;
    appendLog(entry);
  };
}

// ---------- Views & session ----------

const VIEW_BY_HASH = { '#annonces': 'feed', '#recherches': 'searches', '#reglages': 'settings', '#configuration': 'searches' };
const VIEW_IDS = { feed: 'view-feed', searches: 'view-searches', settings: 'view-settings' };

function currentView() {
  return VIEW_BY_HASH[window.location.hash] ?? 'feed';
}

function showView() {
  const view = currentView();
  for (const [name, id] of Object.entries(VIEW_IDS)) $(id).classList.toggle('hidden', name !== view);
  for (const link of document.querySelectorAll('.nav-item')) {
    const active = link.dataset.view === view;
    link.classList.toggle('active', active);
    if (active) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  window.scrollTo(0, 0);
  if (view === 'feed') {
    feed.unseen = 0;
    renderFeedBadge();
    renderFeed();
  }
}

async function logout() {
  try {
    await api('POST', '/logout');
  } finally {
    window.location.replace('/login.html');
  }
}

// ---------- Listings feed ----------

const feed = {
  items: [],
  seq: 0,
  loaded: false,
  tab: 'all',
  unseen: 0,
  cards: new Map(),
  fresh: new Set(),
};

const normalize = (value) => String(value ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();

function numberOrNull(value) {
  if (value === '' || value === null || value === undefined) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

async function pollFeed() {
  let data;
  try {
    data = await api('GET', `/feed?after=${feed.seq}`);
  } catch {
    return;
  }
  if (data.seq < feed.seq) {
    // The feed file was reset on the server: reload everything.
    Object.assign(feed, { items: [], seq: 0, loaded: false });
    feed.cards.clear();
    await pollFeed();
    return;
  }
  const firstLoad = !feed.loaded;
  feed.seq = data.seq;
  feed.loaded = true;
  if (data.items.length) {
    feed.items = [...data.items, ...feed.items].slice(0, 500);
    if (!firstLoad) {
      for (const item of data.items) feed.fresh.add(item.seq);
      if (currentView() !== 'feed') feed.unseen += data.items.length;
    }
  } else if (!firstLoad) {
    return;
  }
  const kept = new Set(feed.items.map((i) => i.seq));
  for (const seq of feed.cards.keys()) if (!kept.has(seq)) feed.cards.delete(seq);
  renderFeedBadge();
  refreshFeedOptions();
  renderFeed();
}

function renderFeedBadge() {
  for (const badge of document.querySelectorAll('[data-badge]')) {
    badge.textContent = feed.unseen > 99 ? '99+' : String(feed.unseen);
    badge.classList.toggle('hidden', feed.unseen === 0);
  }
}

function fillSelect(select, firstLabel, options) {
  const wanted = select.value;
  select.replaceChildren(
    h('option', { value: '', text: firstLabel }),
    ...options.map((o) => h('option', { value: o.value, text: `${o.label} (${o.count})` })),
  );
  select.value = options.some((o) => o.value === wanted) ? wanted : '';
}

function refreshFeedOptions() {
  const brands = new Map();
  const searches = new Map();
  for (const item of feed.items) {
    const key = normalize(item.brand);
    if (key) {
      const brand = brands.get(key) ?? { value: key, label: item.brand.trim(), count: 0 };
      brand.count += 1;
      brands.set(key, brand);
    }
    const search = searches.get(item.searchId) ?? { value: item.searchId, label: item.searchLabel, count: 0 };
    search.count += 1;
    searches.set(item.searchId, search);
  }
  for (const s of state.searches) if (searches.has(s.id)) searches.get(s.id).label = searchLabel(s);
  const byLabel = (a, b) => a.label.localeCompare(b.label, 'fr', { sensitivity: 'base' });
  fillSelect($('ff-brand'), 'Toutes', [...brands.values()].sort(byLabel));
  fillSelect($('ff-search'), 'Toutes', [...searches.values()].sort(byLabel));
}

function currentFilters() {
  return {
    text: normalize($('ff-text').value),
    search: $('ff-search').value,
    brand: $('ff-brand').value,
    min: numberOrNull($('ff-min').value),
    max: numberOrNull($('ff-max').value),
    sort: $('ff-sort').value,
  };
}

function filterFeed(items, filters, tab) {
  return items.filter((item) => {
    if (tab === 'priority' && !item.priority) return false;
    if (tab === 'margin' && !(item.resale?.margin > 0)) return false;
    if (filters.search && item.searchId !== filters.search) return false;
    if (filters.brand && normalize(item.brand) !== filters.brand) return false;
    if (filters.min !== null && !(item.price >= filters.min)) return false;
    if (filters.max !== null && !(item.price !== null && item.price <= filters.max)) return false;
    if (filters.text && !normalize(`${item.title} ${item.brand}`).includes(filters.text)) return false;
    return true;
  });
}

function sortFeed(items, sort) {
  const value = (n, fallback) => (n === null || n === undefined ? fallback : n);
  const list = [...items];
  if (sort === 'margin') list.sort((a, b) => value(b.resale?.margin, -Infinity) - value(a.resale?.margin, -Infinity));
  else if (sort === 'price-asc') list.sort((a, b) => value(a.price, Infinity) - value(b.price, Infinity));
  else if (sort === 'price-desc') list.sort((a, b) => value(b.price, -Infinity) - value(a.price, -Infinity));
  return list;
}

function renderFeed() {
  if (currentView() !== 'feed') return;
  const filters = currentFilters();
  for (const tab of ['all', 'priority', 'margin']) {
    $(`count-${tab}`).textContent = filterFeed(feed.items, filters, tab).length;
  }
  const sort = feed.tab === 'margin' && filters.sort === 'recent' ? 'margin' : filters.sort;
  const list = sortFeed(filterFeed(feed.items, filters, feed.tab), sort);

  const cards = list.map((item) => {
    let card = feed.cards.get(item.seq);
    if (!card) {
      card = feedCard(item);
      feed.cards.set(item.seq, card);
    }
    card.classList.toggle('fresh', feed.fresh.has(item.seq));
    return card;
  });
  $('feed-list').replaceChildren(...cards);
  feed.fresh.clear();

  const total = feed.items.length;
  if (!total) $('feed-count').textContent = 'Les annonces trouvées par le bot, en direct.';
  else if (list.length === total) $('feed-count').textContent = `${plural(total, 'annonce')}, mises à jour en direct`;
  else $('feed-count').textContent = `${list.length} sur ${plural(total, 'annonce')}`;

  const active = [filters.text, filters.search, filters.brand, filters.min, filters.max]
    .filter((v) => v !== '' && v !== null).length + (filters.sort !== 'recent' ? 1 : 0);
  $('filters-count').textContent = String(active);
  $('filters-count').classList.toggle('hidden', active === 0);
  $('btn-clear-feed').classList.toggle('hidden', !total);
  const empty = $('feed-empty');
  empty.classList.toggle('hidden', list.length > 0 || !feed.loaded);
  empty.textContent = total
    ? 'Aucune annonce ne correspond à ces filtres.'
    : 'Aucune annonce pour le moment. Dès que le bot trouve une nouvelle annonce, elle apparaît ici en direct (et sur Discord).';
}

function feedCard(item) {
  const money = (n) => formatMoney(n, item.currency);
  const url = isHttpsUrl(item.url) ? item.url : '#';
  const photo = item.photos.find(isHttpsUrl);
  const resale = item.resale;
  const extra = [item.brand, item.size, item.condition].filter(Boolean).join(' · ');
  const link = { href: url, target: '_blank', rel: 'noopener noreferrer' };

  let resaleRow = null;
  if (resale && resale.target !== null) {
    const range = resale.market ? `${resale.market.count} annonces similaires : ${money(resale.market.low)} – ${money(resale.market.high)}` : '';
    resaleRow = h('div', { class: 'lcard-resale', title: range },
      h('span', { class: 'lcard-resale-label', text: 'Revente conseillée' }),
      h('div', { class: 'lcard-resale-row' },
        h('b', { text: money(resale.target) }),
        resale.margin !== null
          ? h('span', {
            class: `margin-chip ${resale.margin >= 0 ? 'up' : 'down'}`,
            title: 'Marge estimée, hors frais de port',
            text: `${resale.margin >= 0 ? '+' : '−'}${money(Math.abs(resale.margin))}`,
          })
          : null));
  }

  return h('article', { class: `lcard${item.priority ? ' priority' : ''}` },
    h('a', { class: 'lcard-media', ...link, tabindex: '-1', 'aria-hidden': 'true' },
      photo
        ? h('img', {
          src: photo,
          alt: '',
          loading: 'lazy',
          referrerpolicy: 'no-referrer',
          onerror: (e) => e.currentTarget.replaceWith(h('div', { class: 'no-photo', text: 'Photo indisponible' })),
        })
        : h('div', { class: 'no-photo', text: 'Pas de photo' }),
      item.priority ? h('span', { class: 'lcard-badge' }, icon('star'), 'Prioritaire') : null),
    h('div', { class: 'lcard-body' },
      h('div', { class: 'lcard-price' },
        h('strong', { text: item.price !== null ? money(item.price) : 'Prix inconnu' }),
        item.totalPrice !== null && item.price !== null && item.totalPrice > item.price
          ? h('span', { class: 'lcard-total', text: `total ${money(item.totalPrice)}` })
          : null),
      resaleRow,
      h('a', { class: 'lcard-title', ...link, text: item.title }),
      extra ? h('div', { class: 'lcard-extra', text: extra }) : null,
      h('div', { class: 'lcard-meta' },
        h('span', { class: 'tag', text: item.searchLabel, title: item.searchLabel }),
        h('span', { class: 'feed-time', 'data-time': item.postedAt, text: ago(item.postedAt) }))),
    h('div', { class: 'lcard-actions' },
      h('a', { class: 'btn btn-primary', ...link, text: 'Voir' }),
      isHttpsUrl(item.compareUrl)
        ? h('a', { class: 'btn btn-secondary', href: item.compareUrl, target: '_blank', rel: 'noopener noreferrer', text: 'Comparer' })
        : null));
}

function updateFeedTimes() {
  for (const el of document.querySelectorAll('.feed-time')) el.textContent = ago(el.dataset.time);
}

async function clearFeed() {
  if (!window.confirm('Vider la liste des annonces ? (Discord n\'est pas modifié)')) return;
  try {
    await api('DELETE', '/feed');
    feed.items = [];
    feed.cards.clear();
    refreshFeedOptions();
    renderFeed();
    toast('Liste vidée');
  } catch (err) {
    toast(err.message, 'error', 6000);
  }
}

// ---------- Init ----------

function bindEvents() {
  $('btn-toggle').addEventListener('click', toggleBot);
  $('btn-new-search').addEventListener('click', () => openSearchDialog());
  $('search-form').addEventListener('submit', submitSearchForm);
  $('search-form').addEventListener('input', (e) => {
    e.target.classList?.remove('invalid');
    setFormError(null);
  });
  $('btn-form-preview').addEventListener('click', (e) => {
    const body = readSearchForm();
    if (body) runPreview(body, e.currentTarget);
  });
  $('btn-verify').addEventListener('click', (e) => withBusy(e.currentTarget, () => verifyToken()));
  $('discord-token').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') $('btn-verify').click();
  });
  $('btn-refresh-guilds').addEventListener('click', (e) => withBusy(e.currentTarget, async () => {
    if (!state.config.discord.tokenSet) {
      toast("Vérifiez d'abord le token du bot", 'error');
      return;
    }
    await loadGuilds();
    toast('Liste des serveurs actualisée');
  }));
  $('discord-guild').addEventListener('change', loadChannels);
  $('btn-save-discord').addEventListener('click', saveDiscord);
  $('btn-test-discord').addEventListener('click', testDiscord);
  $('btn-push').addEventListener('click', pushCurrent);
  $('btn-save-settings').addEventListener('click', saveSettings);
  $('btn-clear-logs').addEventListener('click', () => $('log-list').replaceChildren());
  window.addEventListener('hashchange', showView);
  $('btn-logout').addEventListener('click', logout);
  for (const tab of document.querySelectorAll('.feed-tab')) {
    tab.addEventListener('click', () => {
      feed.tab = tab.dataset.tab;
      for (const other of document.querySelectorAll('.feed-tab')) {
        other.classList.toggle('active', other === tab);
        other.setAttribute('aria-selected', String(other === tab));
      }
      renderFeed();
    });
  }
  for (const id of ['ff-text', 'ff-search', 'ff-brand', 'ff-min', 'ff-max', 'ff-sort']) {
    $(id).addEventListener('input', renderFeed);
  }
  $('ff-reset').addEventListener('click', () => {
    for (const id of ['ff-text', 'ff-search', 'ff-brand', 'ff-min', 'ff-max']) $(id).value = '';
    $('ff-sort').value = 'recent';
    renderFeed();
  });
  $('btn-clear-feed').addEventListener('click', clearFeed);
  $('btn-filters').addEventListener('click', () => {
    const open = $('feed-filters').classList.toggle('open');
    $('btn-filters').setAttribute('aria-expanded', String(open));
  });
  for (const button of document.querySelectorAll('[data-close]')) {
    button.addEventListener('click', () => button.closest('dialog').close());
  }
}

async function init() {
  bindEvents();
  let data;
  try {
    data = await api('GET', '/bootstrap');
  } catch (err) {
    const banner = $('banner');
    banner.className = 'banner error';
    banner.textContent = err.message;
    return;
  }

  state.config = data.config;
  state.searches = data.searches;
  state.conditions = data.conditions;
  state.domains = data.domains;
  state.limits = data.limits;
  $('app-version').textContent = `v${data.version}`;
  if (data.auth.enabled) {
    const logout = $('btn-logout');
    logout.classList.remove('hidden');
    logout.title = `Déconnexion (${data.auth.user})`;
  }

  renderConditionChips();
  renderDiscord();
  renderSettings();
  renderSearches();
  connectLogs();

  if (!window.location.hash) {
    const configured = state.config.discord.tokenSet && state.config.discord.channelId;
    window.history.replaceState(null, '', configured ? '#annonces' : '#reglages');
  }
  showView();
  await pollFeed();
  setInterval(pollFeed, 4000);
  setInterval(updateFeedTimes, 30_000);

  await refreshStatus();
  setInterval(refreshStatus, 3000);

  if (state.config.discord.tokenSet) verifyToken({ silent: true });
}

init();
