/* CASNKit: faceted multi-select filters, detail view and shortlist ("marks"). */
'use strict';

const PREFS_KEY = 'sscasn-viewer:prefs-v2';
const THEME_KEY = 'sscasn-viewer:theme';
const MARKS_BACKUP_KEY = 'sscasn-viewer:marks-backup';
// The GitHub Pages build injects window.SSCASN_STATIC: no backend, data comes from pre-built files and the
// shortlist lives only in this browser's localStorage.
const STATIC_MODE = Boolean(window.SSCASN_STATIC);
const PER_PAGE = 40;
const OPTION_CAP = 200;   // max options rendered per facet list (type in the facet search to narrow)
const CHIP_CAP = 6;       // selected chips shown per facet before "+n more"

/** Facets: multi-select, OR within a facet, AND across facets, options cascade from the other filters. */
const FACETS = [
  { key: 'major', icon: 'cap' },
  { key: 'level', icon: 'layers' },
  { key: 'agency', icon: 'building' },
  { key: 'formationType', icon: 'users' },
];
const FACET_BY_KEY = Object.fromEntries(FACETS.map((f) => [f.key, f]));

/** Filter keys used by prefs saved before the English rename. */
const LEGACY_FILTER_KEYS = {
  jurusan: 'major', jenjang: 'level', gaji: 'income', lokasi: 'location', instansi: 'agency', jenis: 'formationType', usia: 'age',
};

const DEFAULT_FILTERS = () => ({
  q: '', location: [], major: [], level: [], agency: [], formationType: [], age: '', income: '', str: '',
});

const $ = (sel, root = document) => root.querySelector(sel);
const el = (id) => document.getElementById(id);
const collator = new Intl.Collator('id', { sensitivity: 'base', numeric: true });

const state = {
  lang: DEFAULT_LANG,
  events: [],
  eventId: null,
  eventName: '',
  rows: [],
  byId: new Map(),
  reqs: [],
  fetchedAt: null,
  filtered: [],
  facetCounts: {},            // key -> Map(value -> number of formations, given all OTHER filters)
  facetOpen: {},              // key -> bool
  facetSearch: {},            // key -> string
  facetExpanded: {},          // key -> bool (show all selected chips)
  page: 1,
  tab: 'all',
  selected: { all: null, marked: null },  // the Formations and Shortlist tabs each keep their own open formation
  filters: DEFAULT_FILTERS(),
  sort: 'default',
  marks: {},
  loading: false,
  applicants: null,           // { event_id, as_of, rows, by_agency, source_url, source_label } or null
  agencyQuota: new Map(),   // agency -> total openings of ALL its formations in the loaded event
  statsSort: { key: 'quota', dir: -1 },
  skb: null,                  // { as_of, schedule, agencies, byAgency, ... } from /api/skb, or null
  skbFailed: false,
  route: { agency: null },    // /agencies/<slug>
  agencyQuery: '',
  agencySort: 'quota',
  skbQuery: '',
  skbFilter: 'all',
  cmp: { ids: [], eventId: null, diffOnly: false, expand: {} },  // formations picked for /compare (see compare.js)
  cmpShared: null,            // { eventId, ids } while /compare?ids=... (a shared link) is open; state.cmp stays the visitor's own
};

/**
 * The open formation belongs to the tab it was opened in, so the detail panel of the Formations tab never shows
 * up (or lingers) in the Shortlist tab and vice versa. `state.selectedId` is the slot of the current tab.
 */
Object.defineProperty(state, 'selectedId', {
  get() { return this.selected[this.tab === 'marked' ? 'marked' : 'all']; },
  set(id) { this.selected[this.tab === 'marked' ? 'marked' : 'all'] = id; },
});

/** Views and their URLs live in TAB_PATH (pages.js); /agencies/<slug> is the agency profile. */
const PAGE_TABS = new Set(['home', 'agencies', 'skb', 'compare']);  // single-column pages without filters and detail panel
const VIEW_ID = { home: 'viewHome', agencies: 'viewAgencies', skb: 'viewSkb', compare: 'viewCompare' };

/* ---------------------------------------------------------------- i18n */

function dict() { return I18N[state.lang] || I18N[DEFAULT_LANG]; }
function t(key, ...args) {
  const v = dict()[key];
  return typeof v === 'function' ? v(...args) : v;
}
function facetCopy(key) { return dict().facets[key]; }
function loadLang() {
  try {
    const l = localStorage.getItem(LANG_KEY);
    if (l === 'en' || l === 'id') return l;
  } catch { /* ignore */ }
  return DEFAULT_LANG;
}
function syncStaticI18n() {
  document.documentElement.lang = state.lang;
  document.title = t('docTitle');
  document.querySelectorAll('[data-i18n]').forEach((node) => {
    const val = t(node.dataset.i18n);
    if (val != null) node.textContent = val;
  });
  document.querySelectorAll('[data-i18n-placeholder]').forEach((node) => {
    const val = t(node.dataset.i18nPlaceholder);
    if (val != null) node.placeholder = val;
  });
  document.querySelectorAll('[data-i18n-title]').forEach((node) => {
    const val = t(node.dataset.i18nTitle);
    if (val != null) node.title = val;
  });
  document.querySelectorAll('[data-i18n-aria]').forEach((node) => {
    const val = t(node.dataset.i18nAria);
    if (val != null) node.setAttribute('aria-label', val);
  });
  const meta = el('shortlistMeta');
  if (meta) meta.innerHTML = t('shortlistMeta', `<code>${esc(STATIC_MODE ? t('browserStorage') : 'data/marks.json')}</code>`);
  if (STATIC_MODE) el('refreshBtn').style.display = 'none'; // data is a daily snapshot published by the build
  document.querySelectorAll('.lang-btn').forEach((btn) => {
    const active = btn.dataset.lang === state.lang;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-pressed', String(active));
  });
  pickers.forEach((p) => p.render()); // option labels may have been re-translated above
}
function setLang(lang) {
  if ((lang !== 'id' && lang !== 'en') || lang === state.lang) return;
  state.lang = lang;
  try { localStorage.setItem(LANG_KEY, lang); } catch { /* ignore */ }
  syncStaticI18n();
  syncThemeButton();
  renderDataMeta();
  buildFacetShells();
  if (el('onboardDialog')?.open) renderOnboarding();
  if (state.loading) el('resultSummary').textContent = t('loading');
  if (!state.loading && state.rows.length) renderAll();
  else {
    renderCounts();
    renderTabs();
    renderFilterPanel();
    if (state.tab === 'marked') renderMarked();
    else if (state.tab === 'home') renderHome();
    else if (state.tab === 'agencies') renderAgenciesView();
    else if (state.tab === 'skb') renderSkbPage();
    else if (state.tab === 'compare') renderCompare();
    renderDetail();
  }
}

/* ---------------------------------------------------------------- utilities */

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const norm = (s) => String(s ?? '').toLowerCase();
const splitPipe = (s) => String(s ?? '').split('|').map((x) => x.trim()).filter(Boolean);
const debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };
const icon = (name, cls = '') => `<svg class="i ${cls}" aria-hidden="true"><use href="#i-${name}"/></svg>`;

const nfByLang = { id: new Intl.NumberFormat('id-ID'), en: new Intl.NumberFormat('en-US') };
const nf = { format: (n) => (nfByLang[state.lang] || nfByLang.id).format(n) };
function rupiahShort(n) {
  if (!n) return null;
  return (n / 1e6).toLocaleString(state.lang === 'en' ? 'en-US' : 'id-ID', { minimumFractionDigits: 1, maximumFractionDigits: 2 }) + ' jt';
}
function salaryText(min, max, long = false) {
  if (!min && !max) return '–';
  if (long) {
    const f = (v) => 'Rp ' + nf.format(v);
    return min && max ? `${f(min)} – ${f(max)}` : f(min || max);
  }
  return min && max && min !== max ? `Rp ${rupiahShort(min)} – ${rupiahShort(max)}` : `Rp ${rupiahShort(min || max)}`;
}
function ageText(min, max) {
  if (min == null && max == null) return '–';
  if (min != null && max != null) return t('yrsRange', min, max);
  return t('yrsSingle', min ?? max);
}
function fmtDate(ms) {
  return ms ? new Date(ms).toLocaleString(state.lang === 'en' ? 'en-GB' : 'id-ID', { dateStyle: 'medium', timeStyle: 'short' }) : '';
}

/** Render requirement text that may contain a few HTML tags (same whitelist as the official page). */
const ALLOWED_TAGS = new Set(['b', 'strong', 'i', 'em', 'u', 'br', 'p', 'ul', 'ol', 'li']);
function safeRichText(raw) {
  return String(raw ?? '')
    .split(/(<[a-z/][^>]*>)/gi)
    .map((part, i) => {
      if (i % 2 === 0) return esc(part).replace(/\r?\n/g, '<br>');
      const m = part.match(/^<\s*(\/?)\s*([a-z0-9]+)/i);
      return m && ALLOWED_TAGS.has(m[2].toLowerCase()) ? `<${m[1]}${m[2].toLowerCase()}>` : '';
    })
    .join('');
}

let toastTimer;
function toast(msg, ms = 2600) {
  const t = el('toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, ms);
}

/** Static build: map the API routes onto the pre-built files (formations are shipped gzipped). */
async function staticApi(path) {
  const url = new URL(path, location.href);
  if (url.pathname.endsWith('/api/events')) {
    const res = await fetch(`${APP_BASE}api/events.json`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
  }
  for (const name of ['applicants', 'skb']) {
    if (url.pathname.endsWith(`/api/${name}`)) {
      const res = await fetch(`${APP_BASE}api/${name}.json`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res.json();
    }
  }
  const m = url.pathname.match(/\/api\/formasi\/([^/]+)$/);
  if (!m) throw new Error('Not available in the static build');
  const res = await fetch(`${APP_BASE}api/formasi/${m[1]}.json`);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const bytes = new Uint8Array(await res.arrayBuffer());
  // Some hosts add Content-Encoding: gzip, in which case the browser already inflated it.
  if (bytes[0] === 0x1f && bytes[1] === 0x8b) {
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
    return JSON.parse(await new Response(stream).text());
  }
  return JSON.parse(new TextDecoder().decode(bytes));
}

async function api(path, opts = {}) {
  if (STATIC_MODE) return staticApi(path);
  const res = await fetch(path, opts);
  let body;
  try { body = await res.json(); } catch { body = null; }
  if (!res.ok) throw new Error(body?.message || `HTTP ${res.status}`);
  return body;
}

/* ---------------------------------------------------------------- theme */

function currentTheme() {
  return document.documentElement.dataset.theme
    || (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
}
function syncThemeButton() {
  const dark = currentTheme() === 'dark';
  const label = dark ? t('themeLight') : t('themeDark');
  el('themeBtn').innerHTML = icon(dark ? 'sun' : 'moon');
  el('themeBtn').title = label;
  el('themeBtn').setAttribute('aria-label', label);
}
function toggleTheme() {
  const next = currentTheme() === 'dark' ? 'light' : 'dark';
  document.documentElement.dataset.theme = next;
  try { localStorage.setItem(THEME_KEY, next); } catch { /* ignore */ }
  syncThemeButton();
}

/* ---------------------------------------------------------------- prefs */

function loadPrefs() {
  try {
    const p = JSON.parse(localStorage.getItem(PREFS_KEY) || '{}');
    const base = DEFAULT_FILTERS();
    const saved = { ...(p.filters || {}) };
    // Prefs saved before the English rename used Indonesian filter keys; carry them over once.
    for (const [oldKey, newKey] of Object.entries(LEGACY_FILTER_KEYS)) {
      if (saved[newKey] === undefined && saved[oldKey] !== undefined) saved[newKey] = saved[oldKey];
    }
    for (const k of Object.keys(base)) {
      if (Array.isArray(base[k])) base[k] = Array.isArray(saved[k]) ? saved[k].filter((v) => typeof v === 'string') : [];
      else if (typeof saved[k] === 'string') base[k] = saved[k];
    }
    state.filters = base;
    // `salary` was the single "highest income" sort before it was split into minimum and maximum.
    state.sort = (p.sort === 'salary' ? 'salaryMax' : p.sort) || 'default';
    state.tab = Object.hasOwn(TAB_PATH, p.tab) ? p.tab : 'all';
    state.eventId = p.eventId || null;
  } catch { /* ignore broken prefs */ }
}
const savePrefs = debounce(() => {
  localStorage.setItem(PREFS_KEY, JSON.stringify({ filters: state.filters, sort: state.sort, tab: state.tab, eventId: state.eventId }));
}, 300);

/* ---------------------------------------------------------------- marks (shortlist) */

async function loadMarks() {
  let server = null;
  if (!STATIC_MODE) {
    try { server = await api('/api/marks'); } catch (e) { console.warn('marks load failed', e); }
  } else if (navigator.storage?.persist) {
    // Ask the browser not to evict our localStorage under storage pressure.
    navigator.storage.persist().then((ok) => { if (!ok) console.info(t('storageNotPersistent')); }).catch(() => {});
  }
  let local = {};
  try { local = JSON.parse(localStorage.getItem(MARKS_BACKUP_KEY) || '{}').marks || {}; } catch { /* ignore */ }
  if (server && Object.keys(server.marks).length) {
    state.marks = server.marks;
  } else if (Object.keys(local).length) {
    state.marks = local; // server file missing or empty: restore from the browser copy
    if (server) saveMarks();
  }
}

const pushMarks = debounce(async () => {
  if (STATIC_MODE) return; // localStorage (written in saveMarks) is the only store
  try {
    await api('/api/marks', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ marks: state.marks }),
    });
  } catch (e) {
    toast(t('toastSaveMarksFailed', e.message), 5000);
  }
}, 400);

function saveMarks() {
  try {
    localStorage.setItem(MARKS_BACKUP_KEY, JSON.stringify({ marks: state.marks, saved_at: Date.now() }));
  } catch (e) {
    toast(t('toastSaveMarksFailed', e.message), 5000);
  }
  pushMarks();
}

function snapshot(row) {
  const keys = ['nama_jabatan', 'jabatan_kode', 'instansi', 'jenis_formasi', 'lokasi_formasi', 'group_pendidikan',
    'nama_pendidikan', 'jumlah', 'usia_min', 'usia_max', 'penghasilan_min', 'penghasilan_max', 'is_butuh_str'];
  return Object.fromEntries(keys.map((k) => [k, row[k] ?? null]));
}

function sortedMarks() {
  return Object.entries(state.marks)
    .map(([id, m]) => ({ id, ...m }))
    .sort((a, b) => (a.rank ?? 0) - (b.rank ?? 0) || (a.addedAt ?? 0) - (b.addedAt ?? 0));
}

function toggleMark(id) {
  if (state.marks[id]) {
    const name = state.marks[id].snap?.nama_jabatan || t('defaultFormationNoun');
    delete state.marks[id];
    toast(t('toastRemovedMark', name));
  } else {
    const row = state.byId.get(id);
    if (!row) return;
    const maxRank = Math.max(0, ...Object.values(state.marks).map((m) => m.rank ?? 0));
    state.marks[id] = {
      rank: maxRank + 1,
      addedAt: Date.now(),
      note: '',
      event_id: state.eventId,
      event_name: state.eventName,
      snap: snapshot(row),
    };
    toast(t('toastAddedMark', row.nama_jabatan));
  }
  normalizeRanks();
  saveMarks();
  refreshMarkUi(id);
}

function normalizeRanks() {
  sortedMarks().forEach((m, i) => { state.marks[m.id].rank = i + 1; });
}

function moveMark(id, dir) {
  const list = sortedMarks();
  const i = list.findIndex((m) => m.id === id);
  const j = i + dir;
  if (i < 0 || j < 0 || j >= list.length) return;
  [list[i], list[j]] = [list[j], list[i]];
  list.forEach((m, k) => { state.marks[m.id].rank = k + 1; });
  saveMarks();
  renderMarked();
}

function setNote(id, text) {
  if (!state.marks[id]) return;
  state.marks[id].note = text;
  saveMarks();
}

function refreshMarkUi(id) {
  renderCounts();
  if (state.tab === 'marked') renderMarked();
  else if (state.tab === 'compare') renderCompare();
  else refreshCardOnly(id);
  if (state.selectedId === id) renderDetail();
}

function refreshCardOnly(id) {
  const card = document.querySelector(`.card[data-id="${CSS.escape(id)}"]`);
  if (card && state.byId.get(id)) card.outerHTML = cardHtml(state.byId.get(id));
}

/* ---------------------------------------------------------------- data loading */

/**
 * Single-select dropdown that looks like the facet triggers. A hidden native <select> stays the source of
 * truth (value, options, disabled state, `change` event); the picker only mirrors it as an ARIA listbox.
 */
const pickers = [];

function createPicker({ rootId, selectId, triggerId, labelId, panelId, listboxId }) {
  const ps = { open: false, activeIndex: -1 };
  const opts = () => [...el(listboxId).querySelectorAll('.picker-opt')];

  function sync() {
    const sel = el(selectId);
    const trigger = el(triggerId);
    if (!sel || !trigger) return;
    trigger.disabled = sel.disabled;
    if (sel.disabled && ps.open) close(false);
    const text = sel.selectedOptions[0]?.textContent || '';
    el(labelId).textContent = text;
    trigger.title = text;
    opts().forEach((opt) => {
      const on = opt.dataset.value === sel.value;
      opt.classList.toggle('is-selected', on);
      opt.setAttribute('aria-selected', String(on));
    });
  }

  function render() {
    const sel = el(selectId);
    if (!sel) return;
    el(listboxId).innerHTML = [...sel.options].map((o, i) => `<div class="opt picker-opt" role="option" id="${listboxId}-${i}" data-value="${esc(o.value)}" aria-selected="false">
      <span class="opt-text">${esc(o.textContent)}</span>
      <span class="picker-check" aria-hidden="true">${icon('check')}</span>
    </div>`).join('');
    sync();
  }

  function setActive(idx) {
    const list = opts();
    if (!list.length) { ps.activeIndex = -1; return; }
    ps.activeIndex = Math.max(0, Math.min(idx, list.length - 1));
    list.forEach((o, i) => o.classList.toggle('is-active', i === ps.activeIndex));
    el(listboxId).setAttribute('aria-activedescendant', list[ps.activeIndex].id);
    list[ps.activeIndex].scrollIntoView({ block: 'nearest' });
  }

  function open(focusIndex = null) {
    const trigger = el(triggerId);
    if (trigger.disabled || !opts().length) return;
    pickers.forEach((p) => { if (p !== self && p.isOpen()) p.close(false); });
    ps.open = true;
    el(rootId).classList.add('open');
    trigger.setAttribute('aria-expanded', 'true');
    el(panelId).hidden = false;
    setActive(focusIndex != null ? focusIndex : Math.max(0, el(selectId).selectedIndex));
    el(listboxId).focus({ preventScroll: true });
  }

  function close(restoreFocus = false) {
    if (!ps.open) return;
    ps.open = false;
    ps.activeIndex = -1;
    el(rootId).classList.remove('open');
    el(triggerId).setAttribute('aria-expanded', 'false');
    el(panelId).hidden = true;
    const box = el(listboxId);
    box.removeAttribute('aria-activedescendant');
    box.querySelectorAll('.is-active').forEach((n) => n.classList.remove('is-active'));
    if (restoreFocus) el(triggerId).focus();
  }

  function choose(value) {
    const sel = el(selectId);
    close(true);
    if (value == null || value === sel.value) return;
    sel.value = value;
    sync();
    sel.dispatchEvent(new Event('change'));
  }

  function bind() {
    el(triggerId).addEventListener('click', () => (ps.open ? close(false) : open()));
    el(triggerId).addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ' || e.key === 'ArrowDown') { e.preventDefault(); open(); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); open(opts().length - 1); }
    });
    el(listboxId).addEventListener('click', (e) => {
      const opt = e.target.closest('.picker-opt');
      if (opt) choose(opt.dataset.value);
    });
    el(listboxId).addEventListener('keydown', (e) => {
      const n = opts().length;
      if (!n) return;
      const keys = { ArrowDown: ps.activeIndex + 1, ArrowUp: ps.activeIndex - 1, Home: 0, End: n - 1 };
      if (e.key in keys) { e.preventDefault(); setActive(keys[e.key]); }
      else if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        const cur = opts()[ps.activeIndex];
        if (cur) choose(cur.dataset.value);
      } else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(true); }
      else if (e.key === 'Tab') close(false);
    });
  }

  const self = { rootId, sync, render, open, close, bind, isOpen: () => ps.open };
  pickers.push(self);
  return self;
}

const eventPicker = createPicker({
  rootId: 'eventPicker', selectId: 'eventSelect', triggerId: 'eventTrigger',
  labelId: 'eventTriggerLabel', panelId: 'eventPanel', listboxId: 'eventListbox',
});
const sortPicker = createPicker({
  rootId: 'sortPicker', selectId: 'sortSelect', triggerId: 'sortTrigger',
  labelId: 'sortTriggerLabel', panelId: 'sortPanel', listboxId: 'sortListbox',
});

async function loadEvents(refresh = false) {
  const sel = el('eventSelect');
  try {
    const data = await api('/api/events' + (refresh ? '?refresh=1' : ''));
    state.events = data.events;
  } catch (e) {
    sel.innerHTML = `<option data-i18n="failedEventsOpt">${esc(t('failedEventsOpt'))}</option>`;
    sel.disabled = true;
    eventPicker.render();
    el('list').innerHTML = emptyHtml('alert', t('failedEventsTitle'), esc(e.message));
    return false;
  }
  // A shared link names its event: it wins over the remembered one.
  const linked = parseRoute(location.pathname, location.search).eventId;
  if (linked && state.events.some((ev) => ev.event_id === linked)) state.eventId = linked;
  if (!state.events.some((ev) => ev.event_id === state.eventId)) {
    const national = state.events.find((ev) => /casn nasional/i.test(ev.nama_event));
    state.eventId = (national || state.events[0]).event_id;
  }
  sel.innerHTML = state.events
    .map((ev) => `<option value="${esc(ev.event_id)}">${esc(ev.nama_event)}</option>`)
    .join('');
  sel.value = state.eventId;
  sel.disabled = false;
  eventPicker.render();
  return true;
}

function emptyHtml(ic, title, body = '', action = '') {
  return `<div class="empty">${icon(ic)}<strong>${title}</strong>${body}${action}</div>`;
}

async function loadFormations(refresh = false) {
  state.loading = true;
  el('refreshBtn').disabled = true;
  el('eventSelect').disabled = true;
  eventPicker.sync();
  el('resultSummary').textContent = t('loading');
  el('activeBar').hidden = true;
  el('list').innerHTML = `<div class="load-note">${esc(refresh ? t('loadingLatest') : t('loadingFormations'))}
    ${esc(STATIC_MODE ? t('loadingStaticHint') : t('loadingFirstHint'))}</div>` + '<div class="skeleton"></div>'.repeat(4);
  el('pager').innerHTML = '';
  try {
    const data = await api(`/api/formasi/${encodeURIComponent(state.eventId)}${refresh ? '?refresh=1' : ''}`);
    prepareData(data);
    if (data.stale) toast(t('staleCacheToast'), 5000);
    else if (refresh) toast(t('dataUpdatedToast'));
  } catch (e) {
    el('list').innerHTML = emptyHtml('alert', t('loadFormationsFailed'), esc(e.message),
      `<br><button class="btn" data-action="retry" type="button">${esc(t('tryAgain'))}</button>`);
    el('resultSummary').textContent = '';
    return;
  } finally {
    state.loading = false;
    el('refreshBtn').disabled = false;
    el('eventSelect').disabled = false;
    eventPicker.sync();
  }
  pruneFilters();
  pruneCompare();
  applyFilters(false);
  applyRouteSelection();
  renderAll();
}

function prepareData(data) {
  state.reqs = data.reqs;
  state.fetchedAt = data.fetched_at;
  state.eventName = data.event_name || state.events.find((e) => e.event_id === state.eventId)?.nama_event || '';
  state.byId = new Map();
  state.rows = data.rows.map((r, i) => {
    const levels = splitPipe(r.group_pendidikan);
    const majors = splitPipe(r.nama_pendidikan);
    const loc = splitPipe(r.lokasi_formasi);
    const row = {
      ...r,
      _i: i,
      _levels: levels,
      _majors: majors,
      _facet: {
        major: majors,
        level: levels,
        agency: [r.instansi || '–'],
        formationType: [r.jenis_formasi || '–'],
      },
      _loc: loc[0] === r.instansi && loc.length > 1 ? loc.slice(1) : loc,
      _locLower: norm(r.lokasi_formasi),
      _hay: norm([r.nama_jabatan, r.jabatan_kode, r.instansi, r.lokasi_formasi, r.jenis_formasi, r.nama_pendidikan].join(' ')),
    };
    state.byId.set(r.id, row);
    if (state.marks[r.id]) state.marks[r.id].snap = snapshot(row); // keep snapshots fresh
    return row;
  });
  state.agencyQuota = new Map();
  for (const r of state.rows) state.agencyQuota.set(r.instansi, (state.agencyQuota.get(r.instansi) || 0) + (r.jumlah || 0));
  renderDataMeta();
}

function renderDataMeta() {
  el('dataMeta').textContent = state.rows.length
    ? t('dataMeta', nf.format(state.rows.length), fmtDate(state.fetchedAt))
    : '';
}

/** Drop selected facet values that do not exist in the loaded event (e.g. after switching events). */
function pruneFilters() {
  for (const f of FACETS) {
    const universe = new Set();
    for (const r of state.rows) for (const v of r._facet[f.key]) universe.add(v);
    state.filters[f.key] = state.filters[f.key].filter((v) => universe.has(v));
  }
  syncStaticInputs();
}

/* ---------------------------------------------------------------- filtering (faceted) */

function baseTester() {
  const f = state.filters;
  const words = norm(f.q).split(/\s+/).filter(Boolean);
  const places = f.location.map(norm);
  const age = parseInt(f.age, 10);
  const minSalary = parseFloat(f.income) * 1e6;
  const hasAge = !Number.isNaN(age);
  const hasSalary = !Number.isNaN(minSalary);
  return (r) => {
    if (f.str === 'yes' && String(r.is_butuh_str) !== '1') return false;
    if (f.str === 'no' && String(r.is_butuh_str) === '1') return false;
    if (hasAge) {
      if (r.usia_max != null && age > r.usia_max) return false;
      if (r.usia_min != null && age < r.usia_min) return false;
    }
    if (hasSalary && (r.penghasilan_max || r.penghasilan_min || 0) < minSalary) return false;
    if (places.length && !places.some((p) => r._locLower.includes(p))) return false;
    for (const w of words) if (!r._hay.includes(w)) return false;
    return true;
  };
}

/**
 * Comparator for a sort key such as `quota` or `salaryMax-asc` (no suffix = descending for numbers, A–Z for text;
 * `-asc` / `-desc` flips it). Rows without a value (no income data, no applicant numbers) always sort last.
 */
function sortComparator(sort) {
  const [key, dirSuffix] = String(sort).split('-');
  const num = (get, defaultDir) => {
    const dir = (dirSuffix || defaultDir) === 'asc' ? 1 : -1;
    return (a, b) => {
      const x = get(a);
      const y = get(b);
      if (x == null || y == null) return (x == null) - (y == null) || a._i - b._i;
      return dir * (x - y) || a._i - b._i;
    };
  };
  const text = (get, tie) => {
    const dir = dirSuffix === 'desc' ? -1 : 1;
    return (a, b) => dir * collator.compare(get(a), get(b)) || collator.compare(tie(a), tie(b));
  };
  switch (key) {
    case 'quota': return num((r) => r.jumlah || 0, 'desc');
    case 'salaryMin': return num((r) => r.penghasilan_min || r.penghasilan_max || null, 'desc');
    case 'salaryMax': return num((r) => r.penghasilan_max || r.penghasilan_min || null, 'desc');
    case 'comp': { // applicants per opening is per agency, so compute it once per agency rather than per comparison
      const ratios = new Map();
      for (const agency of state.agencyQuota.keys()) ratios.set(agency, applicantsFor(agency)?.ratio ?? null);
      return num((r) => ratios.get(r.instansi) ?? null, 'desc');
    }
    case 'name': return text((r) => r.nama_jabatan, (r) => r.lokasi_formasi);
    case 'agency': return text((r) => r.instansi, (r) => r.nama_jabatan);
    default: return null;
  }
}

/**
 * One pass over all rows. A row counts toward a facet's option list when it passes every OTHER filter
 * (so you can still pick more values inside a facet), and toward the results when it passes all of them.
 */
function applyFilters(resetPage = true) {
  const passBase = baseTester();
  const sels = FACETS.map((f) => new Set(state.filters[f.key]));
  const counts = FACETS.map(() => new Map());
  const out = [];

  for (const r of state.rows) {
    if (!passBase(r)) continue;
    let failIdx = -1;
    let fails = 0;
    for (let i = 0; i < FACETS.length; i++) {
      const s = sels[i];
      if (s.size && !r._facet[FACETS[i].key].some((v) => s.has(v))) {
        fails++;
        failIdx = i;
        if (fails > 1) break;
      }
    }
    if (fails === 0) {
      out.push(r);
      for (let i = 0; i < FACETS.length; i++) for (const v of r._facet[FACETS[i].key]) counts[i].set(v, (counts[i].get(v) || 0) + 1);
    } else if (fails === 1) {
      for (const v of r._facet[FACETS[failIdx].key]) counts[failIdx].set(v, (counts[failIdx].get(v) || 0) + 1);
    }
  }
  FACETS.forEach((f, i) => { state.facetCounts[f.key] = counts[i]; });

  const cmp = sortComparator(state.sort);
  state.filtered = cmp ? out.sort(cmp) : out;

  const pages = Math.max(1, Math.ceil(out.length / PER_PAGE));
  if (resetPage) state.page = 1;
  state.page = Math.min(Math.max(1, state.page), pages);
}

function activeFilterCount() {
  const f = state.filters;
  return f.major.length + f.level.length + f.agency.length + f.formationType.length + f.location.length
    + (f.q.trim() ? 1 : 0) + (f.age ? 1 : 0) + (f.income ? 1 : 0) + (f.str ? 1 : 0);
}

function filtersChanged() {
  savePrefs();
  applyFilters();
  renderFilterPanel();
  if (state.tab === 'stats') renderStats(); else renderList();
}

function toggleFacetValue(key, value) {
  const arr = state.filters[key];
  const i = arr.indexOf(value);
  if (i >= 0) arr.splice(i, 1); else arr.push(value);
  filtersChanged();
}

function removeFilter(kind, value) {
  const f = state.filters;
  if (FACET_BY_KEY[kind] || kind === 'location') f[kind] = f[kind].filter((v) => v !== value);
  else f[kind] = '';
  syncStaticInputs();
  filtersChanged();
}

function resetFilters() {
  state.filters = DEFAULT_FILTERS();
  state.facetSearch = {};
  syncStaticInputs();
  filtersChanged();
}

/* ---------------------------------------------------------------- filter panel rendering */

function buildFacetShells() {
  el('facets').innerHTML = FACETS.map((f) => {
    const fc = facetCopy(f.key);
    const q = state.facetSearch[f.key] || '';
    return `
    <div class="facet" data-facet="${f.key}">
      <button class="facet-trigger" type="button" aria-expanded="false" aria-controls="panel-${f.key}">
        ${icon(f.icon, 'i-lead')}
        <span class="facet-label">${esc(fc.label)}</span>
        <span class="facet-count"></span>
        <span class="facet-badge" hidden></span>
        ${icon('down', 'facet-chev')}
      </button>
      <div class="chip-row" data-role="chips"></div>
      <div class="facet-panel" id="panel-${f.key}" hidden>
        <input type="search" class="facet-search" data-role="search" placeholder="${esc(fc.placeholder)}"
          value="${esc(q)}" aria-label="${esc(fc.placeholder.replace('…', ''))}" autocomplete="off">
        <div class="facet-list" data-role="list"></div>
        <div class="facet-foot">
          <button class="link" type="button" data-role="select-shown" hidden>${esc(t('selectAllShown'))}</button>
          <button class="link" type="button" data-role="clear" style="margin-left:auto">${esc(t('clear'))}</button>
        </div>
      </div>
    </div>`;
  }).join('');
}

function renderFilterPanel() {
  for (const f of FACETS) renderFacet(f);
  renderLocationChips();
  const n = activeFilterCount();
  const fc = el('filterCount');
  fc.hidden = !n;
  fc.textContent = n;
}

function facetOptions(f) {
  const counts = state.facetCounts[f.key] || new Map();
  const sel = new Set(state.filters[f.key]);
  const opts = [...counts.entries()];
  for (const s of sel) if (!counts.has(s)) opts.push([s, 0]); // keep selected values visible even if now empty
  opts.sort((a, b) => collator.compare(a[0], b[0]));
  return opts;
}

function renderFacet(f) {
  const box = document.querySelector(`.facet[data-facet="${f.key}"]`);
  if (!box) return;
  const sel = state.filters[f.key];
  const counts = state.facetCounts[f.key] || new Map();
  const open = !!state.facetOpen[f.key];

  box.classList.toggle('open', open);
  box.classList.toggle('has-selection', sel.length > 0);
  const trigger = $('.facet-trigger', box);
  trigger.setAttribute('aria-expanded', String(open));
  $('.facet-count', box).textContent = sel.length ? '' : t('availableCount', nf.format(counts.size));
  const badge = $('.facet-badge', box);
  badge.hidden = !sel.length;
  badge.textContent = sel.length;
  $('.facet-panel', box).hidden = !open;

  // Selected values as removable chips
  const shown = state.facetExpanded[f.key] ? sel : sel.slice(0, CHIP_CAP);
  $('[data-role="chips"]', box).innerHTML = shown.map((v) => chipHtml(f.key, v)).join('')
    + (sel.length > CHIP_CAP
      ? `<button class="chip chip-more" type="button" data-action="expand-chips">${esc(state.facetExpanded[f.key] ? t('showLess') : t('moreCount', sel.length - CHIP_CAP))}</button>`
      : '');

  if (open) renderFacetList(f, box);
}

function chipHtml(key, value, label = '') {
  return `<span class="chip"><span class="chip-text">${esc(label || value)}</span>
    <button type="button" data-remove="${key}" data-value="${esc(value)}" aria-label="${esc(t('removeValue', value))}">${icon('x')}</button></span>`;
}

function renderFacetList(f, box) {
  const term = norm(state.facetSearch[f.key] || '').trim();
  const selected = new Set(state.filters[f.key]);
  let opts = facetOptions(f);
  if (term) opts = opts.filter(([v]) => norm(v).includes(term));
  const total = opts.length;
  const list = $('[data-role="list"]', box);
  const scroll = list.scrollTop;

  if (!total) {
    list.innerHTML = `<div class="facet-empty">${esc(term ? t('facetNoMatch') : t('facetNoOptions'))}</div>`;
  } else {
    list.innerHTML = opts.slice(0, OPTION_CAP).map(([v, n], i) => `
      <label class="opt${n === 0 ? ' is-zero' : ''}">
        <input type="checkbox" data-facet-value="${f.key}" data-value="${esc(v)}"${selected.has(v) ? ' checked' : ''}>
        <span class="opt-text">${esc(v)}</span><span class="opt-n">${nf.format(n)}</span>
      </label>`).join('')
      + (total > OPTION_CAP ? `<div class="facet-note">${esc(t('facetTruncated', OPTION_CAP, nf.format(total)))}</div>` : '');
  }
  list.scrollTop = scroll;

  // "Select all shown" only makes sense when a search narrowed the list to a manageable set
  const selAll = $('[data-role="select-shown"]', box);
  const selectable = term ? opts.filter(([v, n]) => n > 0 && !selected.has(v)) : [];
  selAll.hidden = !(term && selectable.length > 0 && selectable.length <= 500);
  selAll.textContent = t('selectAllNShown', nf.format(selectable.length));
  $('[data-role="clear"]', box).hidden = !selected.size;
}

function renderLocationChips() {
  el('locationChips').innerHTML = state.filters.location.map((v) => chipHtml('location', v)).join('');
}

function addLocation(raw) {
  const parts = String(raw).split(',').map((s) => s.trim()).filter(Boolean);
  let changed = false;
  for (const p of parts) {
    if (!state.filters.location.some((x) => norm(x) === norm(p))) { state.filters.location.push(p); changed = true; }
  }
  el('fLocationInput').value = '';
  if (changed) filtersChanged();
}

function syncStaticInputs() {
  const f = state.filters;
  el('fQ').value = f.q;
  el('fAge').value = f.age;
  el('fIncome').value = f.income;
  el('fStr').value = f.str;
  el('sortSelect').value = state.sort;
  sortPicker.sync();
}

/* ---------------------------------------------------------------- results rendering */

function renderAll() {
  renderCounts();
  renderTabs();
  renderFilterPanel();
  if (state.tab === 'all') renderList();
  else if (state.tab === 'home') renderHome();
  else if (state.tab === 'stats') renderStats();
  else if (state.tab === 'agencies') renderAgenciesView();
  else if (state.tab === 'skb') renderSkbPage();
  else if (state.tab === 'compare') renderCompare();
  else renderMarked();
  renderDetail();
}

function renderCounts() {
  el('countAll').textContent = nf.format(state.rows.length);
  el('countMarked').textContent = nf.format(Object.keys(state.marks).length);
  el('countCompare').textContent = nf.format(cmpIds().length);
}

function renderTabs() {
  document.querySelectorAll('.tab').forEach((tab) => {
    const on = tab.dataset.tab === state.tab;
    tab.classList.toggle('active', on);
    if (on) tab.setAttribute('aria-current', 'page');
    else tab.removeAttribute('aria-current');
  });
  // The home page has no tab: the CASNKit name in the top bar leads there.
  document.querySelectorAll('.brand-title[data-home-link]').forEach((a) => {
    if (state.tab === 'home') a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  });
  el('viewHome').hidden = state.tab !== 'home';
  el('viewAll').hidden = state.tab !== 'all';
  el('viewStats').hidden = state.tab !== 'stats';
  el('viewMarked').hidden = state.tab !== 'marked';
  el('viewAgencies').hidden = state.tab !== 'agencies';
  el('viewSkb').hidden = state.tab !== 'skb';
  el('viewCompare').hidden = state.tab !== 'compare';
  const page = PAGE_TABS.has(state.tab);
  // The filters drive the list and the statistics; the shortlist and the agency/SKB pages ignore them.
  el('layout').classList.toggle('page-mode', page);
  el('layout').classList.toggle('compare-mode', state.tab === 'compare');
  el('layout').classList.toggle('no-filters', state.tab === 'marked' || page);
  el('layout').classList.toggle('no-detail', state.tab === 'stats' || page);
  const withFilters = state.tab === 'all' || state.tab === 'stats';
  el('filtersToggle').hidden = !withFilters;
  document.querySelector('.tabs').classList.toggle('no-toggle', !withFilters);
  renderCompareTray();
}

/** Render whatever the current view needs; works before the formations have loaded, too. */
function renderCurrentView() {
  if (state.rows.length && !state.loading) { renderAll(); return; }
  renderCounts();
  renderTabs();
  if (state.tab === 'marked') renderMarked();
  else if (state.tab === 'home') renderHome();
  else if (state.tab === 'agencies') renderAgenciesView();
  else if (state.tab === 'skb') renderSkbPage();
  else if (state.tab === 'compare') renderCompare();
  renderDetail();
}

/* ---------------------------------------------------------------- routing (real paths) */

const PATH_TAB = new Map(Object.entries(TAB_PATH).filter(([, p]) => p).map(([tab, p]) => [p, tab]));

const SHARE_ID_RE = /^[0-9A-Za-z_-]{1,64}$/;

/**
 * `known` is false for a path the app does not have a view for (it then shows the home page and fixes the URL).
 * Besides the tab it carries what a shared link points at:
 *  - /formations/<event>/<id>        -> eventId + formationId
 *  - /compare?event=<event>&ids=a,b  -> eventId + shared { eventId, ids } (a comparison that is not the visitor's own)
 */
function parseRoute(pathname, search = '') {
  const rel = String(pathname).startsWith(APP_BASE) ? String(pathname).slice(APP_BASE.length) : '';
  const parts = rel.split('/').filter(Boolean).map((p) => {
    try { return decodeURIComponent(p); } catch { return p; }
  });
  const tab = PATH_TAB.get(parts[0]) || 'home';
  const route = {
    tab, agency: tab === 'agencies' ? parts[1] || null : null, known: !parts.length || PATH_TAB.has(parts[0]),
    eventId: null, formationId: null, shared: null,
  };
  if (tab === 'all' && parts[1] && parts[2] && SHARE_ID_RE.test(parts[1]) && SHARE_ID_RE.test(parts[2])) {
    route.eventId = parts[1];
    route.formationId = parts[2];
  } else if (tab === 'compare') {
    const q = new URLSearchParams(search);
    const ids = [...new Set((q.get('ids') || '').split(',').filter((x) => SHARE_ID_RE.test(x)))].slice(0, CMP_MAX);
    const eventId = SHARE_ID_RE.test(q.get('event') || '') ? q.get('event') : null;
    if (ids.length) {
      route.eventId = eventId;
      route.shared = { eventId, ids };
    }
  }
  return route;
}

/** Navigate inside the app; renders right away (pushState does not fire popstate). */
function go(href) {
  if (location.pathname + location.search !== href) history.pushState(null, '', href);
  onRoute(true);
}

/**
 * Keep the address bar in step with what is open, without adding history entries: the open formation of the
 * Formations tab, or the (edited) shared comparison. Does nothing while the data loads, so a link that is still
 * being resolved is never overwritten.
 */
function syncUrl() {
  if (state.loading || !state.rows.length) return;
  let want;
  if (state.tab === 'all') {
    const id = state.selected.all;
    want = id && state.byId.has(id) ? formationHref(state.eventId, id) : routeHref('all');
  } else if (state.tab === 'compare') {
    want = state.cmpShared?.ids.length ? compareShareHref(state.cmpShared.eventId || state.eventId, state.cmpShared.ids) : routeHref('compare');
  } else {
    return;
  }
  if (location.pathname + location.search !== want) history.replaceState(null, '', want);
}

/** Copy the absolute form of an in-app link to the clipboard. */
async function copyLink(href) {
  try {
    await navigator.clipboard.writeText(new URL(href, location.href).href);
    toast(t('toastLinkCopied'));
  } catch { toast(t('toastClipboardUnavailable')); }
}

/** Whether the route points at an event other than the loaded one, and that event exists. */
function routeWantsOtherEvent(r) {
  return Boolean(r.eventId) && r.eventId !== state.eventId && state.events.some((ev) => ev.event_id === r.eventId);
}

/**
 * Once the formations of the right event are loaded: open the formation the link points at. A formation that is
 * no longer in the BKN data (the data is refreshed daily) falls back to the plain list with a notice.
 */
function applyRouteSelection() {
  if (state.loading || !state.rows.length) return;
  const r = parseRoute(location.pathname, location.search);
  if (r.tab !== 'all' || !r.formationId) return;
  if (r.eventId === state.eventId && state.byId.has(r.formationId)) {
    if (state.selected.all !== r.formationId) selectFormation(r.formationId);
    return;
  }
  history.replaceState(null, '', routeHref('all'));
  toast(t('toastLinkNotInData'), 5000);
}

/** Links from the old hash routes (#/instansi, #/statistik, #/ditandai) still work: rewrite them once. */
function migrateLegacyHash() {
  if (!location.hash.startsWith('#/')) return;
  const [first, ...rest] = location.hash.slice(2).split('/');
  const renamed = { instansi: 'agencies', statistik: 'statistics', ditandai: 'shortlist' }[first] || first;
  history.replaceState(null, '', APP_BASE + [renamed, ...rest].filter(Boolean).join('/'));
}

/** Plain left-clicks on links to an app route navigate without a page load; everything else is left to the browser. */
function onLinkClick(e) {
  if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  const a = e.target.closest('a[href]');
  if (!a || a.target || a.hasAttribute('download') || a.getAttribute('href').startsWith('#')) return;
  const url = new URL(a.href, location.href);
  if (url.origin !== location.origin || !url.pathname.startsWith(APP_BASE) || !parseRoute(url.pathname, url.search).known) return;
  e.preventDefault();
  go(url.pathname + url.search);
}

function onRoute(userNav = false) {
  const r = parseRoute(location.pathname, location.search);
  const changed = r.tab !== state.tab || r.agency !== state.route.agency;
  state.tab = r.tab;
  state.route.agency = r.agency;
  state.cmpShared = r.shared; // a comparison from a link never touches the visitor's own one (state.cmp)
  if (routeWantsOtherEvent(r)) {
    // The link belongs to another selection: load it; loadFormations opens the formation when the data is there.
    state.eventId = r.eventId;
    state.selected.all = state.selected.marked = null;
    el('eventSelect').value = r.eventId;
    eventPicker.sync();
    loadFormations();
  } else {
    applyRouteSelection();
    syncUrl(); // e.g. back on /formations with a formation still open: the address shows it again
  }
  savePrefs();
  if (changed) hideDrawer(); // on narrow screens the drawer belongs to the view it was opened in
  renderCurrentView();
  if (changed && (userNav || PAGE_TABS.has(state.tab))) {
    window.scrollTo({ top: 0 });
    // Move focus to the new page's heading for keyboard and screen-reader users.
    const h = document.querySelector(`#${VIEW_ID[state.tab]} h1`);
    if (PAGE_TABS.has(state.tab) && h) h.focus({ preventScroll: true });
  }
}

function typeBadge(type) {
  return `<span class="badge ${type === 'UMUM' ? 'type-general' : 'type-special'}">${esc(type || '–')}</span>`;
}

function locCrumbs(parts) {
  return parts.map((p) => `<span class="crumb">${esc(p)}</span>`).join('');
}

function cardHtml(r) {
  const mark = state.marks[r.id];
  const selMajors = new Set(state.filters.major);
  let chips;
  if (selMajors.size) {
    const hits = r._majors.filter((m) => selMajors.has(m));
    const rest = r._majors.length - hits.length;
    chips = hits.slice(0, 5).map((m) => `<span class="mchip hit">${esc(m)}</span>`).join('')
      + (hits.length > 5 ? `<span class="mchip">${esc(t('matchingMore', hits.length - 5))}</span>` : '')
      + (rest > 0 ? `<span class="mchip">${esc(t('otherMore', rest))}</span>` : '');
  } else {
    chips = r._majors.slice(0, 3).map((m) => `<span class="mchip">${esc(m)}</span>`).join('')
      + (r._majors.length > 3 ? `<span class="mchip">${esc(t('moreCount', r._majors.length - 3))}</span>` : '');
  }
  const starLabel = mark ? t('removeShortlist') : t('addShortlist');
  return `
  <article class="card${mark ? ' marked' : ''}${state.selectedId === r.id ? ' selected' : ''}" data-id="${esc(r.id)}">
    <div class="card-head">
      <div class="card-title">
        <h3><button class="card-open" type="button">${esc(r.nama_jabatan)}</button></h3>
        <div class="card-agency">${icon('building')}<span>${esc(r.instansi)}</span></div>
      </div>
      <button class="star${mark ? ' on' : ''}" type="button" data-action="mark" aria-pressed="${mark ? 'true' : 'false'}"
        aria-label="${esc(starLabel)}" title="${esc(starLabel)}">${icon('star')}</button>
    </div>
    <div class="card-loc">${icon('pin')}<div>${locCrumbs(r._loc)}</div></div>
    <ul class="meta">
      <li title="${esc(t('openingsTitle'))}">${icon('users')}${t('openingsCount', esc(r.jumlah ?? '–'))}</li>
      <li title="${esc(t('educationTitle'))}">${icon('cap')}${esc(r._levels.join(' · ') || '–')}</li>
      <li title="${esc(t('ageTitle'))}">${icon('cal')}${ageText(r.usia_min, r.usia_max)}</li>
      <li class="pay" title="${esc(t('incomeTitle'))}">${icon('cash')}${salaryText(r.penghasilan_min, r.penghasilan_max)}</li>
    </ul>
    <div class="badges">
      ${typeBadge(r.jenis_formasi)}
      ${String(r.is_butuh_str) === '1' ? `<span class="badge">${icon('shield')}${esc(t('strRequired'))}</span>` : ''}
      ${compBadge(r.instansi, state.eventId)}
      ${mark?.note ? `<span class="badge note" title="${esc(mark.note)}">${esc(t('hasNote'))}</span>` : ''}
      ${cmpToggleHtml(r.id, r.nama_jabatan)}
    </div>
    ${chips ? `<div class="mchips">${chips}</div>` : ''}
  </article>`;
}

function renderActiveBar() {
  const f = state.filters;
  const chips = [];
  for (const fac of FACETS) for (const v of f[fac.key]) chips.push(chipHtmlKv(fac.key, facetCopy(fac.key).short, v));
  for (const v of f.location) chips.push(chipHtmlKv('location', t('activeLocation'), v));
  if (f.q.trim()) chips.push(chipHtmlKv('q', t('activeSearch'), f.q.trim(), f.q));
  if (f.age) chips.push(chipHtmlKv('age', t('activeAge'), f.age, f.age));
  if (f.income) chips.push(chipHtmlKv('income', t('activeIncome'), `Rp ${f.income} jt`, f.income));
  if (f.str) chips.push(chipHtmlKv('str', t('activeStr'), f.str === 'yes' ? t('activeStrYes') : t('activeStrNo'), f.str));
  const bar = el('activeBar');
  bar.hidden = !chips.length;
  bar.innerHTML = chips.length
    ? `<span class="label">${esc(t('activeFilters'))}</span>${chips.join('')}<button class="link" type="button" data-action="reset">${esc(t('clearAll'))}</button>`
    : '';
}

function chipHtmlKv(kind, label, shownValue, rawValue = shownValue) {
  return `<span class="chip kv"><span class="chip-text"><span class="k">${esc(label)}:</span> ${esc(shownValue)}</span>
    <button type="button" data-remove="${kind}" data-value="${esc(rawValue)}" aria-label="${esc(t('removeFilter', label, shownValue))}">${icon('x')}</button></span>`;
}

function renderList() {
  const list = el('list');
  const total = state.filtered.length;
  const quota = state.filtered.reduce((s, r) => s + (r.jumlah || 0), 0);
  el('resultSummary').innerHTML = t('resultSummary', nf.format(total), nf.format(quota));
  renderActiveBar();

  if (!total) {
    list.innerHTML = emptyHtml('inbox', t('noResultsTitle'),
      esc(t('noResultsBody')),
      activeFilterCount() ? `<br><button class="btn" data-action="reset" type="button">${esc(t('clearAllFilters'))}</button>` : '');
    el('pager').innerHTML = '';
    return;
  }
  const start = (state.page - 1) * PER_PAGE;
  list.innerHTML = state.filtered.slice(start, start + PER_PAGE).map(cardHtml).join('');
  renderPager();
}

function renderPager() {
  const pages = Math.ceil(state.filtered.length / PER_PAGE);
  if (pages <= 1) { el('pager').innerHTML = ''; return; }
  el('pager').innerHTML = `
    <button class="btn sm" type="button" data-page="${state.page - 1}" ${state.page === 1 ? 'disabled' : ''}>${icon('left')}${esc(t('prev'))}</button>
    <span class="muted">${esc(t('pageLabel'))} <input type="number" id="pageInput" min="1" max="${pages}" value="${state.page}" aria-label="${esc(t('pageNumberAria'))}"> ${esc(t('pageOf', nf.format(pages)))}</span>
    <button class="btn sm" type="button" data-page="${state.page + 1}" ${state.page === pages ? 'disabled' : ''}>${esc(t('next'))}${icon('right')}</button>`;
}

function goPage(p) {
  const pages = Math.max(1, Math.ceil(state.filtered.length / PER_PAGE));
  state.page = Math.min(Math.max(1, p), pages);
  renderList();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function renderMarked() {
  const marks = sortedMarks();
  const box = el('markedList');
  el('exportXlsx').disabled = el('exportJson').disabled = !marks.length;
  if (!marks.length) {
    box.innerHTML = emptyHtml('star', t('noMarkedTitle'), esc(t('noMarkedBody')));
    return;
  }
  const groups = new Map();
  for (const m of marks) {
    const key = m.event_name || t('unknownEvent');
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(m);
  }
  box.innerHTML = [...groups.entries()].map(([event, items]) => `
    <div class="marked-group">
      <h3>${esc(event)} · ${esc(t('groupFormationsCount', nf.format(items.length)))}</h3>
      ${items.map((m) => markedRowHtml(m, marks)).join('')}
    </div>`).join('');
}

function markedRowHtml(m, all) {
  const s = m.snap || {};
  const live = state.byId.get(m.id);
  const missing = m.event_id === state.eventId && !live && state.rows.length;
  const loc = splitPipe(s.lokasi_formasi);
  const locParts = loc[0] === s.instansi && loc.length > 1 ? loc.slice(1) : loc;
  const idx = all.findIndex((x) => x.id === m.id);
  return `
  <div class="mrow${state.selectedId === m.id ? ' selected' : ''}" data-id="${esc(m.id)}">
    <div class="rank" title="${esc(t('priorityTitle'))}">${m.rank}</div>
    <div>
      <h3><button class="card-open" type="button" data-action="open">${esc(s.nama_jabatan || t('unknownPosition'))}</button></h3>
      <div class="card-agency">${icon('building')}<span>${esc(s.instansi || '')}${s.jabatan_kode ? ' · ' + esc(s.jabatan_kode) : ''}</span></div>
      <div class="card-loc">${icon('pin')}<div>${locCrumbs(locParts)}</div></div>
      <ul class="meta">
        <li>${icon('users')}${t('openingsCount', esc(s.jumlah ?? '–'))}</li>
        ${s.group_pendidikan ? `<li>${icon('cap')}${esc(splitPipe(s.group_pendidikan).join(' · '))}</li>` : ''}
        <li>${icon('cal')}${ageText(s.usia_min, s.usia_max)}</li>
        <li class="pay">${icon('cash')}${salaryText(s.penghasilan_min, s.penghasilan_max)}</li>
      </ul>
      <div class="badges">${typeBadge(s.jenis_formasi)}${String(s.is_butuh_str) === '1' ? `<span class="badge">${icon('shield')}${esc(t('strRequired'))}</span>` : ''}${compBadge(s.instansi, m.event_id)}${live ? cmpToggleHtml(m.id, s.nama_jabatan) : ''}</div>
      ${missing ? `<div class="notice" style="margin-top:10px">${icon('alert')}${esc(t('missingFormationNotice'))}</div>` : ''}
      <textarea class="note" data-action="note" aria-label="${esc(t('noteAriaFor', s.nama_jabatan))}" placeholder="${esc(t('noteListPlaceholder'))}">${esc(m.note || '')}</textarea>
    </div>
    <div class="mrow-actions">
      <button class="btn sm" type="button" data-action="up" aria-label="${esc(t('raisePriority'))}" title="${esc(t('raisePriority'))}" ${idx === 0 ? 'disabled' : ''}>${icon('up')}</button>
      <button class="btn sm" type="button" data-action="down" aria-label="${esc(t('lowerPriority'))}" title="${esc(t('lowerPriority'))}" ${idx === all.length - 1 ? 'disabled' : ''}>${icon('arrow-down')}</button>
      <button class="btn sm" type="button" data-action="unmark" aria-label="${esc(t('removeShortlist'))}" title="${esc(t('removeShortlist'))}">${icon('x')}</button>
    </div>
  </div>`;
}

function renderDetail() {
  const box = el('detail');
  // The Shortlist tab only shows shortlisted formations: un-starring the open one closes its detail.
  if (state.tab === 'marked' && state.selectedId && !state.marks[state.selectedId]) state.selectedId = null;
  const r = state.byId.get(state.selectedId);
  if (!r) {
    box.classList.remove('open');
    el('backdrop').hidden = true;
    box.innerHTML = `<div class="detail-placeholder">${icon('file')}
      <strong>${esc(t('detailPlaceholderTitle'))}</strong>${esc(t('detailPlaceholderBody'))}</div>`;
    return;
  }
  const mark = state.marks[r.id];
  const selMajors = new Set(state.filters.major);
  const reqs = (r.req || []).map((i) => state.reqs[i]).filter(Boolean);
  box.innerHTML = `
    <div class="detail-head">
      <button class="icon-btn detail-close" type="button" data-action="close" aria-label="${esc(t('closeDetails'))}">${icon('x')}</button>
      <h2>${esc(r.nama_jabatan)}</h2>
      <div class="agency">${icon('building')}<span><a href="${agencyHref(r.instansi)}" title="${esc(t('detailAgencyLink'))}">${esc(r.instansi)}</a>${r.jabatan_kode ? ' · ' + esc(r.jabatan_kode) : ''}</span></div>
      <div class="detail-actions">
        <button class="btn ${mark ? 'starred' : 'primary'}" type="button" data-action="mark" aria-pressed="${mark ? 'true' : 'false'}">
          ${icon('star')}${esc(mark ? t('inShortlistRemove') : t('addShortlist'))}</button>
        ${cmpDetailBtnHtml(r.id)}
        <button class="btn" type="button" data-action="copy">${icon('copy')}${esc(t('copySummary'))}</button>
        <button class="btn" type="button" data-action="copylink" title="${esc(t('copyLinkTitle'))}">${icon('link')}${esc(t('copyLink'))}</button>
      </div>
    </div>
    <div class="detail-body">
      ${mark ? `<section class="note-box"><h4>${icon('file')}${esc(t('myNotesPriority', mark.rank))}</h4>
        <textarea data-action="note" aria-label="${esc(t('myNotesAria'))}" placeholder="${esc(t('myNotesPlaceholder'))}">${esc(mark.note || '')}</textarea></section>` : ''}
      <section>
        <div class="facts">
          <div class="fact"><div class="k">${esc(t('factFormationType'))}</div><div class="v">${esc(r.jenis_formasi || '–')}</div></div>
          <div class="fact"><div class="k">${esc(t('factOpenings'))}</div><div class="v">${r.jumlah ?? '–'}</div></div>
          <div class="fact"><div class="k">${esc(t('factAgeLimit'))}</div><div class="v">${ageText(r.usia_min, r.usia_max)}</div></div>
          <div class="fact"><div class="k">${esc(t('factStrRequired'))}</div><div class="v">${esc(String(r.is_butuh_str) === '1' ? t('yes') : t('no'))}</div></div>
          <div class="fact wide"><div class="k">${esc(t('factIncomeMonth'))}</div><div class="v pay">${salaryText(r.penghasilan_min, r.penghasilan_max, true)}</div></div>
          ${competitionFact(r)}
        </div>
      </section>
      ${skbDetailSection(r)}
      <section>
        <h4>${icon('pin')}${esc(t('sectionLocation'))}</h4>
        <ul class="crumbs">${splitPipe(r.lokasi_formasi).map((p) => `<li>${esc(p)}</li>`).join('')}</ul>
      </section>
      <section>
        <h4>${icon('cap')}${esc(t('sectionEducation'))}</h4>
        <div class="chips">${r._levels.map((l) => `<span>${esc(l)}</span>`).join('') || '–'}</div>
      </section>
      <section>
        <h4>${icon('layers')}${esc(t('sectionMajors', r._majors.length))}</h4>
        <div class="chips">${[...r._majors].sort((a, b) => (selMajors.has(b) ? 1 : 0) - (selMajors.has(a) ? 1 : 0))
          .map((m) => `<span class="${selMajors.has(m) ? 'hit' : ''}">${esc(m)}</span>`).join('') || '–'}</div>
      </section>
      ${r.jobdesc ? `<section><h4>${icon('briefcase')}${esc(t('sectionJobdesc'))}</h4><div>${safeRichText(r.jobdesc)}</div></section>` : ''}
      <section>
        <h4>${icon('file')}${esc(t('sectionReqs', reqs.length))}</h4>
        <ol class="reqs">${reqs.map((q) => `<li>${safeRichText(q.nama)}
          <span class="req-tag ${q.mandatory ? 'req' : 'opt'}">${esc(q.mandatory ? t('reqMandatory') : t('reqOptional'))}</span>
          ${q.wajib_label ? `<span class="label">${esc(q.wajib_label)}</span>` : ''}</li>`).join('')}</ol>
      </section>
      <section class="muted small">${esc(t('officialDisclaimerPre'))}
        <a href="https://sscasn.bkn.go.id/" target="_blank" rel="noopener">sscasn.bkn.go.id</a> ${esc(t('officialDisclaimerPost'))}</section>
    </div>`;
}

function selectFormation(id) {
  state.selectedId = id;
  document.querySelectorAll('.card.selected, .mrow.selected').forEach((n) => n.classList.remove('selected'));
  document.querySelectorAll(`[data-id="${CSS.escape(id)}"]`).forEach((n) => n.classList.add('selected'));
  renderDetail();
  const box = el('detail');
  box.scrollTop = 0;
  if (window.matchMedia('(max-width: 1300px)').matches) {
    box.classList.add('open');
    el('backdrop').hidden = false;
  }
  syncUrl();
}

/** Hide the narrow-screen drawer without forgetting what is open. */
function hideDrawer() {
  el('detail').classList.remove('open');
  el('backdrop').hidden = true;
}

/** Close the detail of the current tab: nothing stays selected, and the panel shows its placeholder again. */
function closeDetail() {
  state.selectedId = null;
  document.querySelectorAll('.card.selected, .mrow.selected').forEach((n) => n.classList.remove('selected'));
  renderDetail();
  syncUrl();
}

async function openMarked(id) {
  const m = state.marks[id];
  if (!state.byId.has(id) && m?.event_id && m.event_id !== state.eventId) {
    state.eventId = m.event_id;
    el('eventSelect').value = m.event_id;
    eventPicker.sync();
    savePrefs();
    await loadFormations();
  }
  if (state.byId.has(id)) selectFormation(id);
  else toast(t('toastNotInData'));
}

function summaryText(r) {
  return [
    `${r.nama_jabatan} (${r.jabatan_kode || '-'})`,
    `${t('summaryAgency')}: ${r.instansi}`,
    `${t('summaryLocation')}: ${splitPipe(r.lokasi_formasi).join(' > ')}`,
    `${t('summaryType')}: ${r.jenis_formasi} · ${t('summaryOpenings')}: ${r.jumlah}`,
    `${t('summaryEducation')}: ${r._levels.join(' / ')}`,
    `${t('summaryMajors')}: ${r._majors.join(', ')}`,
    `${t('summaryAge')}: ${ageText(r.usia_min, r.usia_max)} · ${t('summaryIncome')}: ${salaryText(r.penghasilan_min, r.penghasilan_max, true)}`,
  ].join('\n');
}

/* ---------------------------------------------------------------- export / import */

function download(name, content, type) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const a = Object.assign(document.createElement('a'), { href: url, download: name });
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function exportXlsx() {
  const btn = el('exportXlsx');
  btn.disabled = true;
  try {
    // Built in the browser (xlsx.js) so it works without a backend.
    download(`casn-shortlist-${new Date().toISOString().slice(0, 10)}.xlsx`, window.buildXlsx(state.marks, state.lang),
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    toast(t('toastExportedXlsx'));
  } catch (e) {
    toast(t('toastExportXlsxFailed', e.message), 5000);
  } finally {
    btn.disabled = !Object.keys(state.marks).length;
  }
}

function exportJson() {
  download(`casn-shortlist-${new Date().toISOString().slice(0, 10)}.json`,
    JSON.stringify({ version: 1, exported_at: Date.now(), marks: state.marks }, null, 1), 'application/json');
}

async function importJson(file) {
  try {
    const data = JSON.parse(await file.text());
    if (!data || typeof data.marks !== 'object') throw new Error(t('errNotBackup'));
    const incoming = Object.entries(data.marks);
    let added = 0;
    for (const [id, m] of incoming) {
      if (!state.marks[id]) { state.marks[id] = { ...m, rank: 1e6 + (m.rank || 0) }; added++; }
    }
    normalizeRanks();
    saveMarks();
    renderAll();
    toast(t('toastImported', added, incoming.length - added));
  } catch (e) {
    toast(t('toastImportFailed', e.message), 4000);
  }
}

/* ---------------------------------------------------------------- events */

function bindUi() {
  // Plain filters
  el('fQ').addEventListener('input', debounce((e) => { state.filters.q = e.target.value; filtersChanged(); }, 200));
  el('fAge').addEventListener('input', debounce((e) => { state.filters.age = e.target.value; filtersChanged(); }, 250));
  el('fIncome').addEventListener('input', debounce((e) => { state.filters.income = e.target.value; filtersChanged(); }, 250));
  el('fStr').addEventListener('change', (e) => { state.filters.str = e.target.value; filtersChanged(); });
  el('sortSelect').addEventListener('change', (e) => {
    state.sort = e.target.value;
    savePrefs();
    applyFilters();
    renderList();
  });
  el('resetFilters').addEventListener('click', resetFilters);

  // Location tokens
  const locInput = el('fLocationInput');
  locInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ',') { e.preventDefault(); addLocation(locInput.value); }
    else if (e.key === 'Backspace' && !locInput.value && state.filters.location.length) {
      state.filters.location.pop();
      filtersChanged();
    }
  });
  locInput.addEventListener('blur', () => { if (locInput.value.trim()) addLocation(locInput.value); });
  el('locationChips').addEventListener('click', onRemoveClick);

  // Facets (event delegation)
  const facets = el('facets');
  facets.addEventListener('click', (e) => {
    const box = e.target.closest('.facet');
    if (!box) return;
    const key = box.dataset.facet;
    if (e.target.closest('.facet-trigger')) {
      state.facetOpen[key] = !state.facetOpen[key];
      renderFacet(FACET_BY_KEY[key]);
      if (state.facetOpen[key]) $('[data-role="search"]', box).focus({ preventScroll: true });
      return;
    }
    if (e.target.closest('[data-role="clear"]')) { state.filters[key] = []; filtersChanged(); return; }
    if (e.target.closest('[data-role="select-shown"]')) {
      const term = norm(state.facetSearch[key] || '').trim();
      const sel = new Set(state.filters[key]);
      for (const [v, n] of facetOptions(FACET_BY_KEY[key])) if (n > 0 && norm(v).includes(term)) sel.add(v);
      state.filters[key] = [...sel];
      filtersChanged();
      return;
    }
    if (e.target.closest('[data-action="expand-chips"]')) {
      state.facetExpanded[key] = !state.facetExpanded[key];
      renderFacet(FACET_BY_KEY[key]);
      return;
    }
    onRemoveClick(e);
  });
  facets.addEventListener('change', (e) => {
    const cb = e.target.closest('input[data-facet-value]');
    if (cb) toggleFacetValue(cb.dataset.facetValue, cb.dataset.value);
  });
  facets.addEventListener('input', (e) => {
    const input = e.target.closest('[data-role="search"]');
    if (!input) return;
    const box = input.closest('.facet');
    state.facetSearch[box.dataset.facet] = input.value;
    renderFacetList(FACET_BY_KEY[box.dataset.facet], box);
  });
  facets.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && e.target.closest('.facet-panel')) {
      const box = e.target.closest('.facet');
      state.facetOpen[box.dataset.facet] = false;
      renderFacet(FACET_BY_KEY[box.dataset.facet]);
      $('.facet-trigger', box).focus();
    }
  });
  el('activeBar').addEventListener('click', (e) => {
    if (e.target.closest('[data-action="reset"]')) return resetFilters();
    onRemoveClick(e);
  });

  el('eventSelect').addEventListener('change', (e) => {
    state.eventId = e.target.value;
    state.selected.all = state.selected.marked = null;
    state.cmpShared = null; // the shared comparison belongs to the event it came from
    eventPicker.sync();
    savePrefs();
    // Drop a stale /formations/<event>/<id> or /compare?... from the address (syncUrl waits for loaded data).
    if (state.tab === 'all' || state.tab === 'compare') history.replaceState(null, '', routeHref(state.tab));
    loadFormations();
  });
  pickers.forEach((p) => p.bind());
  document.addEventListener('pointerdown', (e) => {
    pickers.forEach((p) => { if (p.isOpen() && !e.target.closest(`#${p.rootId}`)) p.close(false); });
    if (!e.target.closest('.info-wrap')) closeAllInfoPopovers();
  });
  el('refreshBtn').addEventListener('click', async () => {
    if (state.loading) return;
    await loadEvents(true);
    loadFormations(true);
  });
  el('themeBtn').addEventListener('click', toggleTheme);
  el('helpBtn').addEventListener('click', () => openOnboarding(0));
  el('statsBody').addEventListener('click', onStatsClick);
  document.querySelector('.lang-switch')?.addEventListener('click', (e) => {
    const btn = e.target.closest('.lang-btn');
    if (btn) setLang(btn.dataset.lang);
  });

  window.addEventListener('popstate', () => onRoute(true));
  document.addEventListener('click', onLinkClick);
  document.querySelectorAll('.tab').forEach((a) => { a.href = routeHref(a.dataset.tab); });
  document.querySelectorAll('[data-home-link]').forEach((a) => { a.href = routeHref('home'); });
  bindPages();
  bindCompare();
  bindHome();
  el('filtersToggle').addEventListener('click', () => {
    const open = el('filters').classList.toggle('open');
    el('filtersToggle').setAttribute('aria-expanded', String(open));
  });

  el('list').addEventListener('click', (e) => {
    if (e.target.closest('[data-action="reset"]')) return resetFilters();
    if (e.target.closest('[data-action="retry"]')) return loadFormations();
    const card = e.target.closest('.card');
    if (!card) return;
    if (e.target.closest('[data-action="mark"]')) return toggleMark(card.dataset.id);
    if (e.target.closest('.cmp-toggle')) return; // the checkbox handles itself (change event)
    selectFormation(card.dataset.id);
  });

  el('pager').addEventListener('click', (e) => {
    const b = e.target.closest('[data-page]');
    if (b && !b.disabled) goPage(Number(b.dataset.page));
  });
  el('pager').addEventListener('change', (e) => {
    if (e.target.id === 'pageInput') goPage(Number(e.target.value) || 1);
  });

  el('markedList').addEventListener('click', (e) => {
    const row = e.target.closest('.mrow');
    if (!row) return;
    const id = row.dataset.id;
    // Like a card in the Formations tab, a click anywhere on the row opens it; its own controls keep their job.
    const control = e.target.closest('button, a, textarea, input, label');
    if (!control || control.matches('.card-open')) return openMarked(id);
    const action = control.dataset.action; // notes and the compare checkbox have none: they handle themselves
    if (action === 'up') moveMark(id, -1);
    else if (action === 'down') moveMark(id, 1);
    else if (action === 'unmark') {
      delete state.marks[id];
      normalizeRanks();
      saveMarks();
      refreshMarkUi(id);
    }
  });
  el('markedList').addEventListener('input', (e) => {
    if (e.target.dataset.action === 'note') setNote(e.target.closest('.mrow').dataset.id, e.target.value);
  });

  el('detail').addEventListener('click', async (e) => {
    const action = e.target.closest('[data-action]')?.dataset.action;
    if (action === 'close') { closeDetail(); el('main').focus({ preventScroll: true }); }
    else if (action === 'mark') toggleMark(state.selectedId);
    else if (action === 'compare') toggleCompare(state.selectedId);
    else if (action === 'copy') {
      try {
        await navigator.clipboard.writeText(summaryText(state.byId.get(state.selectedId)));
        toast(t('toastSummaryCopied'));
      } catch { toast(t('toastClipboardUnavailable')); }
    } else if (action === 'copylink') copyLink(formationHref(state.eventId, state.selectedId));
  });
  el('detail').addEventListener('input', (e) => {
    if (e.target.dataset.action !== 'note') return;
    const had = !!state.marks[state.selectedId]?.note;
    setNote(state.selectedId, e.target.value);
    if (had !== !!e.target.value) refreshCardOnly(state.selectedId);
  });
  el('backdrop').addEventListener('click', closeDetail);
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (closeAllInfoPopovers(true)) return;
    const openPicker = pickers.find((p) => p.isOpen());
    if (openPicker) { openPicker.close(true); return; }
    if (e.target.closest('input, textarea, select, .facet-panel')) return;
    if (state.tab === 'all' || state.tab === 'marked') closeDetail();
  });

  el('exportXlsx').addEventListener('click', exportXlsx);
  el('exportJson').addEventListener('click', exportJson);
  el('importJson').addEventListener('change', (e) => { if (e.target.files[0]) importJson(e.target.files[0]); e.target.value = ''; });
}

function onRemoveClick(e) {
  const b = e.target.closest('[data-remove]');
  if (b) removeFilter(b.dataset.remove, b.dataset.value);
}

/* ---------------------------------------------------------------- applicants + statistics */

function formatRatio(n) {
  const locale = state.lang === 'en' ? 'en-US' : 'id-ID';
  const num = n >= 10
    ? new Intl.NumberFormat(locale, { maximumFractionDigits: 0 }).format(Math.round(n))
    : new Intl.NumberFormat(locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(n);
  return `1 : ${num}`;
}

function ratioTier(n) {
  if (n < 1) return { key: 'loose', label: t('tierLoose'), tag: t('ratioSurplus'), surplus: true };
  if (n <= 10) return { key: 'moderate', label: t('tierModerate'), tag: t('tierModerate'), surplus: false };
  return { key: 'tight', label: t('tierTight'), tag: t('tierTight'), surplus: false };
}

function fmtAsOf(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return `${d.toLocaleString(state.lang === 'en' ? 'en-GB' : 'id-ID', { dateStyle: 'long', timeStyle: 'short', timeZone: 'Asia/Jakarta' })} WIB`;
}

async function loadApplicants() {
  try {
    const data = await api('/api/applicants');
    if (!data || !Array.isArray(data.rows) || !data.rows.length) throw new Error('empty response');
    // Older builds (and the already published site) call the applicant count `pelamar`; accept both.
    const upgrade = (o) => (o && o.applicants === undefined && o.pelamar !== undefined ? { ...o, applicants: o.pelamar } : o);
    data.rows = data.rows.map(upgrade);
    if (data.totals) data.totals = upgrade(data.totals);
    data.by_agency = Object.fromEntries(data.rows.map((r) => [r.instansi, r]));
    state.applicants = data;
  } catch (e) {
    state.applicants = null; // the statistics tab and the shortlist badges then simply leave the applicant numbers out
    console.info('applicant counts unavailable:', e.message);
  }
  if (el('onboardDialog')?.open) renderOnboarding(); // the ratio card shows the recap date
  if (!state.rows.length) return;
  // The cards' competition badge and the competition sort both depend on the applicant numbers that just arrived.
  if (state.sort.startsWith('comp')) applyFilters(false);
  if (state.tab === 'all') renderList();
  if (state.tab === 'stats') renderStats();
  else if (state.tab === 'marked') renderMarked();
  else if (state.tab === 'agencies') renderAgenciesView();
  else if (state.tab === 'compare') renderCompare();
  else if (state.tab === 'home') renderHome();
  if (state.selectedId) renderDetail();
}

async function loadSkb() {
  try {
    const data = await api('/api/skb');
    if (!data || !Array.isArray(data.agencies) || !data.agencies.length) throw new Error('empty response');
    data.byAgency = new Map(data.agencies.map((a) => [a.instansi, a]));
    state.skb = data;
    state.skbFailed = false;
  } catch (e) {
    state.skb = null; // the SKB page shows an error; details and agency pages leave the SKB out
    state.skbFailed = true;
    console.info('SKB data unavailable:', e.message);
  }
  if (PAGE_TABS.has(state.tab)) renderCurrentView();
  else if (state.selectedId) renderDetail();
}

/** Applicant numbers only describe the national selection, and the quota map only the loaded event. */
function applicantsFor(agency) {
  const a = state.applicants;
  if (!a || !a.event_id || a.event_id !== state.eventId) return null;
  const row = a.by_agency[agency];
  const quota = state.agencyQuota.get(agency);
  if (!row || !quota) return null;
  return { applicants: row.applicants, submit: row.submit, quota, ratio: row.submit / quota };
}

function compBadge(agency, eventId) {
  const c = eventId === state.eventId ? applicantsFor(agency) : null;
  if (!c) return '';
  const ratioStr = formatRatio(c.ratio);
  const tier = ratioTier(c.ratio);
  const title = t('compBadgeTitle', ratioStr, nf.format(c.applicants), nf.format(c.submit), nf.format(c.quota), fmtAsOf(state.applicants.as_of));
  return `<span class="badge comp ${tier.key}" title="${esc(title)}">${icon('users')}${esc(t('compBadge', ratioStr, tier.surplus))}</span>`;
}

function competitionFact(r) {
  const c = applicantsFor(r.instansi);
  if (!c) return '';
  const ratioStr = formatRatio(c.ratio);
  const tier = ratioTier(c.ratio);
  return `<div class="fact wide"><div class="k">${esc(t('factCompetition'))}</div>
    <div class="v fact-comp"><span>${esc(t('factCompetitionBody', ratioStr, nf.format(c.submit), nf.format(c.quota)))}</span><span class="tier-tag ${tier.key}">${esc(tier.tag)}</span></div>
    <div class="k" style="margin-top:4px">${esc(t('factCompetitionNote', fmtAsOf(state.applicants.as_of)))}</div></div>`;
}

function computeStats(rows) {
  const jobs = new Map(); const agencies = new Map(); const majors = new Map();
  let quota = 0;
  for (const r of rows) {
    const q = r.jumlah || 0;
    quota += q;
    let j = jobs.get(r.nama_jabatan);
    if (!j) jobs.set(r.nama_jabatan, j = { name: r.nama_jabatan, formations: 0, quota: 0, agencies: new Set(), minSum: 0, minN: 0 });
    j.formations += 1; j.quota += q; j.agencies.add(r.instansi);
    if (r.penghasilan_min > 0) { j.minSum += r.penghasilan_min; j.minN += 1; }
    let a = agencies.get(r.instansi);
    if (!a) agencies.set(r.instansi, a = { name: r.instansi, formations: 0, quota: 0 });
    a.formations += 1; a.quota += q;
    for (const m of r._majors) majors.set(m, (majors.get(m) || 0) + q);
  }
  const jobList = [...jobs.values()];
  const withIncome = jobList.filter((j) => j.minN > 0).map((j) => ({ name: j.name, avg: j.minSum / j.minN }));
  return {
    formations: rows.length, quota, agencies: [...agencies.values()], jobCount: jobs.size,
    topJobs: jobList.sort((a, b) => b.quota - a.quota || b.formations - a.formations).slice(0, 10),
    topMajors: [...majors.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10),
    highIncome: [...withIncome].sort((a, b) => b.avg - a.avg).slice(0, 5),
    lowIncome: [...withIncome].sort((a, b) => a.avg - b.avg).slice(0, 5),
  };
}

function infoPopoverHtml(id, ariaLabel, text, alignRight = false) {
  return `<span class="info-wrap${alignRight ? ' align-right' : ''}">
    <button type="button" class="info-btn" data-info-toggle="${id}" aria-expanded="false" aria-controls="${id}" aria-label="${esc(ariaLabel)}" title="${esc(ariaLabel)}">${icon('info')}</button>
    <span class="info-popover" id="${id}" role="region" aria-label="${esc(ariaLabel)}" hidden>${esc(text)}</span>
  </span>`;
}

function closeAllInfoPopovers(restoreFocus = false) {
  let closed = false;
  document.querySelectorAll('.info-btn[aria-expanded="true"]').forEach((btn) => {
    btn.setAttribute('aria-expanded', 'false');
    const pop = el(btn.dataset.infoToggle);
    if (pop) pop.hidden = true;
    if (restoreFocus && !closed) btn.focus();
    closed = true;
  });
  return closed;
}

function barList(items, { action, hintKey }) {
  const max = Math.max(1, ...items.map((i) => i.value));
  return `<ol class="bars">${items.map((i, idx) => `
    <li><button type="button" class="bar-main" data-stats="${action}" data-value="${esc(i.name)}" title="${esc(t(hintKey, i.name))}">
      <span class="bar-rank">${idx + 1}</span>
      <span class="bar-body">
        <span class="bar-top"><span class="bar-label">${esc(i.name)}</span><span class="bar-val">${nf.format(i.value)}</span></span>
        <span class="bar-track"><i style="width:${Math.max(2, (i.value / max) * 100)}%"></i></span>
        ${i.meta ? `<span class="bar-meta">${esc(i.meta)}</span>` : ''}
      </span>
    </button></li>`).join('')}</ol>`;
}

function incomeList(items) {
  return `<ol class="bars income">${items.map((i, idx) => `
    <li class="inc-row"><span class="bar-rank">${idx + 1}</span><span class="bar-label">${esc(i.name)}</span><span class="bar-val">Rp ${nf.format(Math.round(i.avg))}</span></li>`).join('')}</ol>`;
}

function ratioCellHtml(ratio) {
  const tier = ratioTier(ratio);
  return `<div class="ratio-cell">
    <span class="ratio-top"><span class="ratio-meter ${tier.key}" aria-hidden="true"><i></i><i></i><i></i></span><span class="ratio-val">${esc(formatRatio(ratio))}</span></span>
    <span class="tier-tag ${tier.key}">${esc(tier.tag)}</span>
  </div>`;
}

function statsTable(agencies, showApplicants) {
  const { key, dir } = state.statsSort;
  const rows = agencies.map((a) => ({ ...a, app: showApplicants ? applicantsFor(a.name) : null }));
  const val = (r) => ({
    name: r.name, formations: r.formations, quota: r.quota,
    applicants: r.app?.applicants, submit: r.app?.submit, ratio: r.app?.ratio,
  }[key]);
  rows.sort((a, b) => {
    const x = val(a); const y = val(b);
    if (x == null && y == null) return 0;
    if (x == null) return 1;          // agencies without BKN data always last
    if (y == null) return -1;
    return (key === 'name' ? collator.compare(x, y) : x - y) * dir || collator.compare(a.name, b.name);
  });
  const cols = [['name', 'colAgency'], ['formations', 'colFormations'], ['quota', 'colQuota']];
  if (showApplicants) cols.push(['applicants', 'colApplicants'], ['submit', 'colSubmitted'], ['ratio', 'colRatio']);
  const head = cols.map(([k, label]) => {
    const on = k === key;
    return `<th scope="col"${on ? ` aria-sort="${dir === 1 ? 'ascending' : 'descending'}"` : ''}>
      <button type="button" class="th-sort${on ? ' on' : ''}" data-stats-sort="${k}" title="${esc(t('sortBy', t(label)))}">${esc(t(label))}<span class="arrow" aria-hidden="true">${on ? (dir === 1 ? '↑' : '↓') : '↕'}</span></button></th>`;
  }).join('');
  const body = rows.map((r) => `<tr>
    <th scope="row"><button type="button" class="link-row" data-stats="agency" data-value="${esc(r.name)}" title="${esc(t('statsPickAgency', r.name))}">${esc(r.name)}</button></th>
    <td>${nf.format(r.formations)}</td><td>${nf.format(r.quota)}</td>
    ${showApplicants ? (r.app
      ? `<td>${nf.format(r.app.applicants)}</td><td>${nf.format(r.app.submit)}</td><td class="ratio">${ratioCellHtml(r.app.ratio)}</td>`
      : `<td colspan="3" class="muted">${esc(t('noApplicantData'))}</td>`) : ''}
  </tr>`).join('');
  // Totals follow the filters like the rows above; agencies without BKN data add nothing to the applicant sums.
  const sum = (f) => rows.reduce((n, r) => n + (f(r) || 0), 0);
  const foot = `<tfoot><tr class="total-row">
    <th scope="row">${esc(t('statsTotalRow', nf.format(rows.length)))}</th>
    <td>${nf.format(sum((r) => r.formations))}</td><td>${nf.format(sum((r) => r.quota))}</td>
    ${showApplicants ? `<td>${nf.format(sum((r) => r.app?.applicants))}</td><td>${nf.format(sum((r) => r.app?.submit))}</td><td class="muted">–</td>` : ''}
  </tr></tfoot>`;
  return `<div class="table-scroll" tabindex="0" role="region" aria-label="${esc(t('statsAgencies'))}">
    <table class="stat-table"><thead><tr>${head}</tr></thead><tbody>${body}</tbody>${foot}</table></div>`;
}

function renderStats() {
  const box = el('statsBody');
  const rows = state.filtered;
  if (!rows.length) {
    box.innerHTML = emptyHtml('inbox', t('statsEmptyTitle'), esc(t('statsEmptyBody')),
      activeFilterCount() ? `<br><button class="btn" data-action="reset" type="button">${esc(t('clearAllFilters'))}</button>` : '');
    return;
  }
  const s = computeStats(rows);
  const a = state.applicants && state.applicants.event_id === state.eventId ? state.applicants : null;
  const hasFilters = activeFilterCount() > 0;
  const kpi = (label, value, hero = false) => `<div class="kpi${hero ? ' kpi-hero' : ''}"><div class="k">${esc(label)}</div><div class="v">${nf.format(value)}</div></div>`;
  let applicantsNote = '';
  if (a) {
    const days = Math.floor((Date.now() - new Date(a.as_of).getTime()) / 864e5);
    applicantsNote = `<div class="stats-foot"><span>${esc(t('statsApplicantsAsOf', fmtAsOf(a.as_of), days >= 1 ? t('statsApplicantsAgo', days) : ''))} · ${esc(t('statsSource'))}: <a href="${esc(a.source_url)}" target="_blank" rel="noopener">${esc(a.source_label)}</a></span>${infoPopoverHtml('pop-applicants', t('statsApplicantsInfoAria'), t('statsApplicantsNote'), true)}</div>`;
  }
  const legendHtml = a ? `<div class="ratio-legend">
    <span class="legend-item"><span class="tier-dot loose" aria-hidden="true"></span>${esc(t('legendLoose'))}</span>
    <span class="legend-item"><span class="tier-dot moderate" aria-hidden="true"></span>${esc(t('legendModerate'))}</span>
    <span class="legend-item"><span class="tier-dot tight" aria-hidden="true"></span>${esc(t('legendTight'))}</span>
    ${infoPopoverHtml('pop-ratio', t('statsRatioInfoAria'), t('ratioHelp'), true)}
  </div>` : '';
  box.innerHTML = `
    <section class="stats-overview">
      <div class="stats-overview-head">
        <div class="summary">${t('statsSummary', nf.format(s.formations))} <span class="muted small">· ${esc(hasFilters ? t('statsNoteFiltered') : t('statsNoteAll'))}</span></div>
        ${hasFilters ? `<button class="link" type="button" data-action="reset">${esc(t('clearAllFilters'))}</button>` : ''}
      </div>
      <div class="stats-kpis">
        ${kpi(t('kpiQuota'), s.quota, true)}
        ${kpi(t('kpiFormations'), s.formations)}
        ${kpi(t('kpiAgencies'), s.agencies.length)}
        ${kpi(t('kpiPositions'), s.jobCount)}
      </div>
    </section>
    <div class="stat-grid">
      <section class="stat-section">
        <div class="stat-head"><div><h3>${esc(t('statsTopJobs'))}</h3><p class="stat-sub">${esc(t('statsTopJobsHint'))}</p></div></div>
        ${barList(s.topJobs.map((j) => ({ name: j.name, value: j.quota, meta: t('statsJobMeta', nf.format(j.formations), nf.format(j.agencies.size)) })), { action: 'job', hintKey: 'statsTopJobsHint' })}
      </section>
      <section class="stat-section">
        <div class="stat-head"><div><div class="stat-title-row"><h3>${esc(t('statsTopMajors'))}</h3>${infoPopoverHtml('pop-majors', t('statsMajorsInfoAria'), t('statsTopMajorsHint'))}</div><p class="stat-sub">${esc(t('statsTopMajorsSub'))}</p></div></div>
        ${barList(s.topMajors.map(([name, value]) => ({ name, value })), { action: 'major', hintKey: 'statsTopMajorsSub' })}
      </section>
    </div>
    <section class="stat-section stat-table-section">
      <div class="stat-head">
        <div><h3>${esc(t('statsAgencies'))}</h3><p class="stat-sub">${esc(t('statsAgenciesHint'))}</p></div>
        ${legendHtml}
      </div>
      ${statsTable(s.agencies, Boolean(a))}
      ${applicantsNote}
    </section>
    <div class="stat-grid">
      <section class="stat-section"><div class="stat-head"><div><h3>${esc(t('statsHighIncome'))}</h3><p class="stat-sub">${esc(t('statsIncomeHint'))}</p></div></div>${incomeList(s.highIncome)}</section>
      <section class="stat-section"><div class="stat-head"><div><h3>${esc(t('statsLowIncome'))}</h3><p class="stat-sub">${esc(t('statsIncomeHint'))}</p></div></div>${incomeList(s.lowIncome)}</section>
    </div>`;
}

/** Change the filters, then show the formation list (optionally with one formation opened). */
function showAllTabWith(mutate, selectId = null) {
  mutate(state.filters);
  syncStaticInputs();
  savePrefs();
  applyFilters();
  go(routeHref('all'));
  if (selectId && state.byId.has(selectId)) selectFormation(selectId);
}

function onStatsClick(e) {
  const infoBtn = e.target.closest('[data-info-toggle]');
  if (infoBtn) {
    const wasOpen = infoBtn.getAttribute('aria-expanded') === 'true';
    closeAllInfoPopovers(false);
    if (!wasOpen) {
      infoBtn.setAttribute('aria-expanded', 'true');
      const pop = el(infoBtn.dataset.infoToggle);
      if (pop) pop.hidden = false;
    }
    return;
  }
  if (e.target.closest('.info-popover')) return;
  if (e.target.closest('[data-action="reset"]')) return resetFilters();
  const sortBtn = e.target.closest('[data-stats-sort]');
  if (sortBtn) {
    const k = sortBtn.dataset.statsSort;
    state.statsSort = state.statsSort.key === k
      ? { key: k, dir: -state.statsSort.dir }
      : { key: k, dir: k === 'name' ? 1 : -1 };
    return renderStats();
  }
  const pick = e.target.closest('[data-stats]');
  if (!pick) return undefined;
  const value = pick.dataset.value;
  if (pick.dataset.stats === 'agency') go(agencyHref(value));
  else if (pick.dataset.stats === 'major') showAllTabWith((f) => { f.major = [value]; });
  else if (pick.dataset.stats === 'job') showAllTabWith((f) => { f.q = value; });
  return undefined;
}

/* ---------------------------------------------------------------- onboarding (welcome dialog) */

// v3: the guide gained steps for the personal filters (age, income, STR) and the detail panel, so people
// who dismissed the older version (and have no shortlist yet) see the new one once. (v2: event picker,
// statistics and the 1 : N ratio.)
const ONBOARD_KEY = 'sscasn-viewer:onboarded-v3';
const onboard = { step: 0, dir: 1, returnFocus: null };

function onboardSteps() {
  const where = STATIC_MODE ? 'Static' : 'Local';
  const asOf = state.applicants?.as_of ? fmtAsOf(state.applicants.as_of) : '';
  const legend = `<div class="ob-legend" role="group" aria-label="${esc(t('obRatioLegendAria'))}">
    <span class="tier-tag loose">${esc(t('legendLoose'))}</span>
    <span class="tier-tag moderate">${esc(t('legendModerate'))}</span>
    <span class="tier-tag tight">${esc(t('legendTight'))}</span>
  </div>`;
  return [
    { icon: 'briefcase', title: t('obWelcomeTitle'), body: t('obWelcomeBody'), tip: t('obWelcomeTip') },
    { icon: 'sliders', title: t('obFilterTitle'), body: t('obFilterBody'), tip: t('obFilterTip') },
    { icon: 'cash', title: t('obPersonalTitle'), body: t('obPersonalBody'), tip: t('obPersonalTip') },
    { icon: 'file', title: t('obDetailTitle'), body: t('obDetailBody'), tip: t('obDetailTip') },
    { icon: 'building', title: t('obStatsTitle'), body: t('obStatsBody'), tip: t('obStatsTip') },
    { icon: 'users', title: t('obRatioTitle'), body: t('obRatioBody'), visual: legend, tip: t('obRatioTip', asOf), warn: true },
    { icon: 'star', title: t('obMarkTitle'), body: t('obMarkBody'), tip: t(`obSaveTip${where}`), warn: STATIC_MODE, note: t(`obNote${where}`) },
  ];
}

function hasOnboarded() {
  try { return localStorage.getItem(ONBOARD_KEY) === '1'; } catch { return true; } // no storage: never nag
}

function goOnboardStep(step) {
  const last = onboardSteps().length - 1;
  if (step > last) { el('onboardDialog').close(); return; }
  const next = Math.max(0, step);
  if (next === onboard.step) return;
  onboard.dir = next > onboard.step ? 1 : -1;
  onboard.step = next;
  renderOnboarding('[data-ob="next"]', true);
}

function onboardDialog() {
  let dlg = el('onboardDialog');
  if (dlg) return dlg;
  dlg = document.createElement('dialog');
  dlg.id = 'onboardDialog';
  dlg.className = 'onboard';
  dlg.setAttribute('aria-labelledby', 'onboardTitle');
  dlg.setAttribute('aria-describedby', 'onboardBody');
  // Whatever way the dialog is closed (button, Esc, backdrop), remember that the user has seen it.
  dlg.addEventListener('close', () => {
    try { localStorage.setItem(ONBOARD_KEY, '1'); } catch { /* ignore */ }
    const back = onboard.returnFocus;
    onboard.returnFocus = null;
    if (back && back !== document.body && back.isConnected) back.focus();
  });
  dlg.addEventListener('click', (e) => {
    if (e.target === dlg) return dlg.close(); // click on the backdrop
    const lang = e.target.closest('[data-ob-lang]');
    if (lang) {
      setLang(lang.dataset.obLang); // re-renders this dialog on the same step, focus stays on the button
      return undefined;
    }
    const btn = e.target.closest('[data-ob]');
    if (!btn) return undefined;
    if (btn.dataset.ob === 'close' || btn.dataset.ob === 'skip') dlg.close();
    else if (btn.dataset.ob === 'next') goOnboardStep(onboard.step + 1);
    else if (btn.dataset.ob === 'back') goOnboardStep(onboard.step - 1);
    return undefined;
  });
  dlg.addEventListener('keydown', (e) => {
    if (e.target.closest('input, textarea, select')) return;
    if (e.key === 'ArrowRight') { e.preventDefault(); goOnboardStep(onboard.step + 1); }
    else if (e.key === 'ArrowLeft') { e.preventDefault(); goOnboardStep(onboard.step - 1); }
  });
  document.body.appendChild(dlg);
  return dlg;
}

/** Re-render the dialog in place; `focusSel` moves focus (step changes), otherwise focus is left alone. */
function renderOnboarding(focusSel = null, animate = false) {
  const dlg = onboardDialog();
  const steps = onboardSteps();
  const s = steps[onboard.step];
  const last = onboard.step === steps.length - 1;
  // Re-rendering replaces the buttons; keep focus on the same control (e.g. after a language switch).
  const prev = dlg.contains(document.activeElement) ? document.activeElement : null;
  const keepSel = prev?.dataset.ob ? `[data-ob="${prev.dataset.ob}"]` : (prev?.dataset.obLang ? `[data-ob-lang="${prev.dataset.obLang}"]` : null);
  const langBtn = (code) => `<button type="button" class="lang-btn${state.lang === code ? ' active' : ''}" data-ob-lang="${code}" aria-pressed="${state.lang === code}">${code.toUpperCase()}</button>`;
  dlg.innerHTML = `
    <div class="ob-card">
      <div class="ob-progress" aria-hidden="true">${steps.map((_, i) => `<span class="${i <= onboard.step ? 'on' : ''}"></span>`).join('')}</div>
      <div class="ob-top">
        <span class="ob-step">${esc(t('obStepOf', onboard.step + 1, steps.length))}</span>
        <div class="lang-switch ob-lang" role="group" aria-label="${esc(t('langSwitchAria'))}">${langBtn('id')}${langBtn('en')}</div>
        <button class="icon-btn ob-close" type="button" data-ob="close" aria-label="${esc(t('obClose'))}" title="${esc(t('obClose'))}">${icon('x')}</button>
      </div>
      <div class="ob-stage">${steps.map((st, i) => {
    const cur = i === onboard.step;
    // Every step sits in the same grid cell, so the card is always as tall as the tallest step and the
    // Back/Next buttons never move; only the current step is visible and readable.
    return `<div class="ob-content${cur ? ` is-current${animate ? (onboard.dir > 0 ? ' slide-next' : ' slide-prev') : ''}` : ''}"${cur ? '' : ' aria-hidden="true" inert'}>
        <div class="ob-icon">${icon(st.icon)}</div>
        <h2 class="ob-title"${cur ? ' id="onboardTitle"' : ''}>${esc(st.title)}</h2>
        <p class="ob-body"${cur ? ' id="onboardBody"' : ''}>${esc(st.body)}</p>
        ${st.visual || ''}
        <p class="ob-tip${st.warn ? ' warn' : ''}">${icon(st.warn ? 'alert' : 'info')}<span>${esc(st.tip)}</span></p>
        ${st.note ? `<p class="ob-note">${esc(st.note)}</p>` : ''}
      </div>`;
  }).join('')}</div>
      <div class="ob-foot">
        ${onboard.step > 0
    ? `<button class="btn ghost" type="button" data-ob="back">${icon('left')}<span>${esc(t('obBack'))}</span></button>`
    : `<button class="btn ghost" type="button" data-ob="skip">${esc(t('obSkip'))}</button>`}
        <button class="btn primary" type="button" data-ob="next"><span>${esc(last ? t('obStart') : t('obNext'))}</span>${last ? '' : icon('right')}</button>
      </div>
    </div>`;
  const target = focusSel || keepSel;
  if (target && dlg.open) dlg.querySelector(target)?.focus();
}

function openOnboarding(step = 0) {
  const dlg = onboardDialog();
  if (typeof dlg.showModal !== 'function') return; // very old browser: skip silently
  onboard.step = step;
  onboard.dir = 1;
  if (!dlg.open) onboard.returnFocus = document.activeElement;
  renderOnboarding();
  if (!dlg.open) dlg.showModal();
  dlg.querySelector('[data-ob="next"]').focus();
}

/* ---------------------------------------------------------------- boot */

(async function init() {
  state.lang = loadLang();
  loadPrefs();
  loadCompare();
  syncStaticI18n();
  el('resultSummary').textContent = t('loading');
  buildFacetShells();
  bindUi();
  syncThemeButton();
  syncStaticInputs();
  migrateLegacyHash();
  const r = parseRoute(location.pathname, location.search);
  state.tab = r.tab;
  state.route.agency = r.agency;
  state.cmpShared = r.shared;
  if (!r.known) history.replaceState(null, '', APP_BASE);
  renderTabs();
  if (state.tab === 'skb') renderSkbPage();
  else if (state.tab === 'home') renderHome();
  renderDetail();
  loadSkb(); // independent of everything else: renders again whenever it arrives
  await loadMarks();
  // First visit only, and not for people who already have a shortlist (they know their way around). The home page
  // is an overview with its own "Quick guide" button, so the guide only pops up for deep links into a view.
  if (state.tab !== 'home' && !hasOnboarded() && !Object.keys(state.marks).length) openOnboarding(0);
  renderCounts();
  if (state.tab === 'marked') renderMarked();
  else if (state.tab === 'home') renderHome();
  if (await loadEvents()) {
    loadApplicants(); // independent of the formations: render again whenever it arrives
    await loadFormations();
    if (state.tab === 'stats') renderStats();
  }
})();
