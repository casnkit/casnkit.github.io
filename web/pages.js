/* CASNKit: agency pages (/agencies, /agencies/<slug>), the SKB & schedule page (/skb) and the SKB block in
 * the formation details. Loaded before app.js; everything here runs only when app.js calls it, so it can use the
 * app's globals (state, t, esc, icon, nf, ...). */
'use strict';

/* ---------------------------------------------------------------- SKB data helpers */

function isNationalEvent() {
  const ev = state.events.find((e) => e.event_id === state.eventId);
  return /nasional/i.test(ev?.nama_event || state.eventName || '');
}

/** The SKB data describes the national CPNS 2026 selection only. */
function skbAgencyFor(agency) {
  return state.skb?.byAgency.get(agency) || null;
}

function skbText(name) {
  if (state.lang !== 'en') return name;
  return SKB_GLOSSARY_EN[String(name).toLowerCase()] || name;
}

function slugify(name) {
  return norm(name).normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64) || 'agency';
}

/** URL slug, derived from the SSCASN agency name only, so links work even when the SKB data is unavailable. */
function agencySlug(name) {
  return slugify(name);
}

/** Where the app is served from: "/" locally, "/<repo>/" on a GitHub Pages project site (set in index.html). */
const APP_BASE = window.SSCASN_BASE || '/';

/** Real-path URLs: / (home), /formations, /formations/<event>/<id>, /agencies, /agencies/<slug>, /skb, /statistics,
 * /shortlist, /compare, /compare?event=<event>&ids=a,b,c. */
const TAB_PATH = { home: '', all: 'formations', agencies: 'agencies', skb: 'skb', stats: 'statistics', marked: 'shortlist', compare: 'compare' };
function routeHref(tab) {
  return APP_BASE + TAB_PATH[tab];
}

function agencyHref(name) {
  return `${APP_BASE}agencies/${encodeURIComponent(agencySlug(name))}`;
}

/** One formation: /formations/<event>/<id>. The event is part of the link because the app loads one event at a time. */
function formationHref(eventId, id) {
  return `${APP_BASE}formations/${encodeURIComponent(eventId)}/${encodeURIComponent(id)}`;
}

/** A shareable comparison: /compare?event=<event>&ids=a,b,c (the commas stay readable; each id is encoded). */
function compareShareHref(eventId, ids) {
  return `${APP_BASE}compare?event=${encodeURIComponent(eventId)}&ids=${ids.map(encodeURIComponent).join(',')}`;
}

/** Also accepts the SKB source's short id (e.g. "bps") while that data is loaded. */
function agencyBySlug(slug) {
  for (const a of agencyStats().values()) if (agencySlug(a.name) === slug || skbAgencyFor(a.name)?.slug === slug) return a;
  return null;
}

function hasComponents(g) { return g.components && g.components.length > 0; }
function isCatOnly(g) {
  return g.components.length === 1 && /^cat\b/i.test(g.components[0].name) && !(g.gates || []).length;
}

/** One-line description of an agency's SKB, for the agency cards. */
function skbSummary(ag) {
  if (!ag) return { kind: 'none', text: t('skbSummaryNone') };
  const groups = ag.groups.filter(hasComponents);
  if (!groups.length) return { kind: 'none', text: t('skbSummaryNone') };
  if (groups.length > 1) return { kind: 'varies', text: t('skbSummaryVaries', groups.length) };
  const g = groups[0];
  if (isCatOnly(g)) return { kind: 'cat', text: t('skbSummaryCatOnly'), group: g };
  const hasCat = g.components.some((c) => /^cat\b/i.test(c.name));
  const extra = g.components.length - (hasCat ? 1 : 0) + (g.gates || []).length;
  return hasCat
    ? { kind: 'extra', text: t('skbSummaryExtra', extra), group: g }
    : { kind: 'extra', text: t('skbSummaryNoCat', extra), group: g };
}

/** Filter bucket of an agency on the SKB page. */
function skbKind(ag) {
  const groups = ag.groups.filter(hasComponents);
  if (!groups.length) return 'none';
  return groups.every(isCatOnly) ? 'cat' : 'extra';
}

function skbColors(components) {
  let next = 1;
  return components.map((c) => (/^cat\b/i.test(c.name) ? 0 : ((next++ - 1) % 4) + 1));
}

function skbBarHtml(components, slim = false) {
  const colors = skbColors(components);
  return `<div class="wbar${slim ? ' slim' : ''}" aria-hidden="true">${components.map((c, i) =>
    `<span class="c${colors[i]}" style="width:${c.weight}%"></span>`).join('')}</div>`;
}

function skbGroupHtml(g, { title = '', count = null, highlight = false } = {}) {
  const label = title || g.label;
  const colors = skbColors(g.components);
  const comps = hasComponents(g) ? `
    ${skbBarHtml(g.components)}
    <ul class="wlist" aria-label="${esc(t('skbWeightsAria', label || ''))}">${g.components.map((c, i) => `
      <li><span class="sw c${colors[i]}" aria-hidden="true"></span><span class="wname">${esc(skbText(c.name))}${c.eliminating ? ` <span class="elim">${esc(t('skbEliminating'))}</span>` : ''}</span><b>${c.weight}%</b></li>`).join('')}
    </ul>` : '';
  const gates = (g.gates || []).length ? `
    <div class="skb-gates"><span class="skb-gates-k">${esc(t('skbGatesLabel'))}</span>
      <ul>${g.gates.map((x) => `<li title="${esc(x.detail)}">${icon('alert')}<span>${esc(skbText(x.name))}</span>${x.eliminating ? `<span class="elim">${esc(t('skbEliminating'))}</span>` : ''}</li>`).join('')}</ul>
    </div>` : '';
  const verified = g.status === 'verified';
  const meta = [
    g.doc_no ? `<span>${esc(t('skbDocNo', g.doc_no))}</span>` : '',
    g.doc_url ? `<a href="${esc(g.doc_url)}" target="_blank" rel="noopener">${esc(t('skbDoc'))}${icon('external')}</a>` : '',
    g.checked ? `<span>${esc(t('skbChecked', g.checked))}</span>` : '',
  ].filter(Boolean).join('<span class="sep" aria-hidden="true">·</span>');
  const status = `<span class="skb-status ${verified ? 'ok' : 'na'}">${verified ? icon('check') : ''}${esc(verified ? t('skbVerified') : t('skbUnavailable'))}</span>`;
  return `<div class="skb-group${highlight ? ' is-match' : ''}">
    ${label || count != null ? `<div class="skb-group-head">${label ? `<span class="skb-label">${esc(label)}</span>` : ''}${count != null ? `<span class="skb-applies">${esc(t('skbAppliesTo', nf.format(count)))}</span>` : ''}</div>` : ''}
    ${comps}${gates}
    ${g.note ? `<p class="skb-note">${esc(g.note)}</p>` : ''}
    <div class="skb-foot">${status}${meta ? `<p class="skb-meta">${meta}</p>` : ''}</div>
  </div>`;
}

function skbSourceHtml() {
  const s = state.skb;
  if (!s) return '';
  const lang = t('skbLangNote');
  return `<p class="page-source">${esc(t('skbSourceNote', s.as_of))} <a href="${esc(s.source_url)}" target="_blank" rel="noopener">${esc(t('skbSource'))}${icon('external')}</a>${lang ? `<br>${esc(lang)}` : ''}</p>`;
}

/** The SKB block of the formation details. */
function skbDetailSection(r) {
  if (!state.skb) return '';
  const head = `<h4>${icon('clipboard')}${esc(t('skbTitle'))}</h4>`;
  const link = `<a class="link-inline" href="${agencyHref(r.instansi)}">${esc(t('detailAgencyLink'))}${icon('right')}</a>`;
  if (!isNationalEvent()) return `<section class="skb-detail">${head}<p class="muted small">${esc(t('skbOtherEvent'))}</p></section>`;
  const ag = skbAgencyFor(r.instansi);
  if (!ag || !ag.groups.some(hasComponents)) {
    return `<section class="skb-detail">${head}<p class="muted small">${esc(t('skbNoData'))}</p>${link}</section>`;
  }
  const m = skbGroupFor(ag, r);
  const body = m.group
    ? skbGroupHtml(m.group, { title: m.group.label || t('skbAllPositions') })
    : `<div class="notice">${icon('alert')}<span>${esc(t('skbUnmapped'))}</span></div>
       ${ag.groups.map((g) => skbGroupHtml(g)).join('')}`;
  return `<section class="skb-detail">${head}${body}<div class="skb-detail-foot">${link}</div></section>`;
}

/* ---------------------------------------------------------------- agency statistics */

let agencyCache = { rows: null, map: null };

/** Per-agency aggregates of the loaded event (cached until the rows change). */
function agencyStats() {
  if (agencyCache.rows === state.rows) return agencyCache.map;
  const map = new Map();
  for (const r of state.rows) {
    let a = map.get(r.instansi);
    if (!a) {
      a = { name: r.instansi, formations: 0, quota: 0, rows: [], jobs: new Map(), majors: new Map(), formationTypes: new Map() };
      map.set(r.instansi, a);
    }
    const q = r.jumlah || 0;
    a.formations += 1; a.quota += q; a.rows.push(r);
    let j = a.jobs.get(r.nama_jabatan);
    if (!j) a.jobs.set(r.nama_jabatan, j = { name: r.nama_jabatan, formations: 0, quota: 0, min: Infinity, max: 0 });
    j.formations += 1; j.quota += q;
    if (r.penghasilan_min > 0) j.min = Math.min(j.min, r.penghasilan_min);
    if (r.penghasilan_max > 0) j.max = Math.max(j.max, r.penghasilan_max);
    for (const m of r._majors) a.majors.set(m, (a.majors.get(m) || 0) + 1);
    const typeName = r.jenis_formasi || '–';
    a.formationTypes.set(typeName, (a.formationTypes.get(typeName) || 0) + q);
  }
  agencyCache = { rows: state.rows, map };
  return map;
}

function ratioBadgeHtml(name) {
  const c = applicantsFor(name);
  if (!c) return '';
  const tier = ratioTier(c.ratio);
  return `<span class="ratio-chip ${tier.key}"><span class="ratio-meter ${tier.key}" aria-hidden="true"><i></i><i></i><i></i></span>${esc(formatRatio(c.ratio))}<span class="sr-only"> (${esc(tier.label)})</span></span>`;
}

/* ---------------------------------------------------------------- /agencies */

function renderAgenciesView() {
  const box = el('viewAgencies');
  if (!state.rows.length) {
    box.innerHTML = state.loading ? '<div class="skeleton"></div>'.repeat(3) : '';
    return;
  }
  if (state.route.agency) { renderAgencyProfile(box, state.route.agency); return; }
  const agencies = agencyStats();
  const sortBtn = (key, label) => `<button type="button" class="seg-btn${state.agencySort === key ? ' on' : ''}" data-ag-sort="${key}" aria-pressed="${state.agencySort === key}">${esc(t(label))}</button>`;
  box.innerHTML = `
    <header class="page-head">
      <h1 tabindex="-1">${esc(t('agenciesTitle'))}</h1>
      <p class="lead">${esc(t('agenciesLead', nf.format(agencies.size), state.eventName))}</p>
    </header>
    <div class="page-toolbar">
      <label class="input-icon page-search"><span class="sr-only">${esc(t('agenciesSearchLabel'))}</span>${icon('search')}
        <input type="search" id="agencySearch" value="${esc(state.agencyQuery)}" placeholder="${esc(t('agenciesSearchPlaceholder'))}" autocomplete="off"></label>
      <div class="seg" role="group" aria-label="${esc(t('agSortLabel'))}">
        ${sortBtn('quota', 'agSortQuota')}${state.applicants ? sortBtn('ratio', 'agSortRatio') : ''}${sortBtn('name', 'agSortName')}
      </div>
    </div>
    <ul class="agency-grid" id="agencyGrid"></ul>`;
  renderAgencyGrid();
}

function renderAgencyGrid() {
  const grid = el('agencyGrid');
  if (!grid) return;
  const q = norm(state.agencyQuery).trim();
  const list = [...agencyStats().values()].filter((a) => !q || norm(a.name).includes(q));
  const ratio = (a) => applicantsFor(a.name)?.ratio ?? -1;
  list.sort((a, b) => (state.agencySort === 'name' ? collator.compare(a.name, b.name)
    : state.agencySort === 'ratio' ? ratio(b) - ratio(a) || b.quota - a.quota
      : b.quota - a.quota));
  if (!list.length) { grid.innerHTML = `<li class="empty-inline">${esc(t('agenciesNoMatch'))}</li>`; return; }
  const national = isNationalEvent();
  grid.innerHTML = list.map((a) => {
    const sum = national && state.skb ? skbSummary(skbAgencyFor(a.name)) : null;
    return `<li><a class="agency-card" href="${agencyHref(a.name)}">
      <span class="ac-top">
        <span class="ac-icon" aria-hidden="true">${icon('building')}</span>
        <span class="ac-name">${esc(a.name)}</span>
        ${icon('right', 'ac-chev')}
      </span>
      <span class="ac-stats">
        <span><b>${nf.format(a.quota)}</b> ${esc(t('acQuota').toLowerCase())}</span>
        <span><b>${nf.format(a.formations)}</b> ${esc(t('acFormations').toLowerCase())}</span>
        ${ratioBadgeHtml(a.name)}
      </span>
      ${sum ? `<span class="ac-skb ${sum.kind}">${sum.group ? skbBarHtml(sum.group.components, true) : ''}<span>${esc(sum.text)}</span></span>` : ''}
    </a></li>`;
  }).join('');
}

function renderAgencyProfile(box, slug) {
  const a = agencyBySlug(slug);
  if (!a) {
    box.innerHTML = `<nav class="page-back"><a href="${routeHref('agencies')}">${icon('left')}${esc(t('backToAgencies'))}</a></nav>
      ${emptyHtml('building', esc(t('agencyNotFound')), esc(t('agencyNotFoundBody')))}`;
    return;
  }
  const national = isNationalEvent();
  const app = applicantsFor(a.name);
  const ag = national ? skbAgencyFor(a.name) : null;
  const jobs = [...a.jobs.values()].sort((x, y) => y.quota - x.quota || y.formations - x.formations);
  const kpi = (label, value, hero = false) => `<div class="kpi${hero ? ' kpi-hero' : ''}"><div class="k">${esc(label)}</div><div class="v">${value}</div></div>`;

  // Registration (applicant recap)
  let reg;
  if (app) {
    const tier = ratioTier(app.ratio);
    reg = `<dl class="reg-list">
        <div><dt>${esc(t('regChose'))}</dt><dd>${nf.format(app.applicants)}</dd></div>
        <div><dt>${esc(t('regSubmitted'))}</dt><dd>${nf.format(app.submit)}</dd></div>
        <div class="reg-ratio"><dt>${esc(t('regRatio'))}</dt><dd>${esc(formatRatio(app.ratio))} <span class="tier-tag ${tier.key}">${esc(tier.tag)}</span></dd></div>
      </dl>
      <p class="panel-note">${esc(t('regNote'))}</p>
      <p class="panel-meta">${esc(t('regAsOf', fmtAsOf(state.applicants.as_of)))} · <a href="${esc(state.applicants.source_url)}" target="_blank" rel="noopener">${esc(state.applicants.source_label)}${icon('external')}</a></p>`;
  } else {
    reg = `<p class="muted">${esc(national ? t('regNone') : t('regOtherEvent'))}</p>`;
  }

  // SKB with the number of this agency's formations per group
  let skbHtml;
  if (!national) skbHtml = `<p class="muted">${esc(t('skbOtherEvent'))}</p>`;
  else if (!state.skb) skbHtml = `<p class="muted">${esc(t('skbLoadFailed'))}</p>`;
  else if (!ag || !ag.groups.some(hasComponents)) {
    skbHtml = `<p class="muted">${esc(t('skbNoData'))}</p>${ag ? ag.groups.map((g) => skbGroupHtml(g)).join('') : ''}`;
  } else {
    const counts = ag.groups.map(() => 0);
    for (const r of a.rows) { const m = skbGroupFor(ag, r); if (m.index >= 0) counts[m.index] += 1; }
    const multi = ag.groups.length > 1;
    skbHtml = ag.groups.map((g, i) => skbGroupHtml(g, { count: multi ? counts[i] : null })).join('');
  }

  const majors = [...a.majors.entries()].sort((x, y) => y[1] - x[1] || collator.compare(x[0], y[0])).slice(0, 12);
  const formationTypes = [...a.formationTypes.entries()].sort((x, y) => y[1] - x[1]);
  const biggest = [...a.rows].sort((x, y) => (y.jumlah || 0) - (x.jumlah || 0)).slice(0, 5);
  const ratioKpi = app ? `${esc(formatRatio(app.ratio))}` : '–';
  // Several SKB groups need the full width; the short formation-type panel then sits next to the registration.
  const wideSkb = Boolean(ag && ag.groups.filter(hasComponents).length > 1);
  const skbPanel = `<section class="panel"><h2 class="panel-title">${icon('clipboard')}${esc(t('skbTitle'))}</h2><div class="skb-groups${wideSkb ? ' cols' : ''}">${skbHtml}</div></section>`;
  const formationTypePanel = `<section class="panel">
      <h2 class="panel-title">${icon('layers')}${esc(t('formationTypeTitle'))}</h2>
      <ul class="share-list">${formationTypes.map(([name, q]) => `<li>
        <div class="share-top"><span>${esc(name)}</span><b>${nf.format(q)} ${esc(t('openingsWord'))}</b></div>
        <span class="bar-track"><i style="width:${Math.max(2, (q / a.quota) * 100)}%"></i></span></li>`).join('')}</ul>
    </section>`;

  box.innerHTML = `
    <nav class="page-back"><a href="${routeHref('agencies')}">${icon('left')}${esc(t('backToAgencies'))}</a></nav>
    <header class="page-head profile-head">
      <div class="ph-title">
        <span class="ph-icon" aria-hidden="true">${icon('building')}</span>
        <div><h1 tabindex="-1">${esc(a.name)}</h1>
          <p class="lead">${esc(t('profileLead', a.name, nf.format(a.quota), nf.format(a.formations), nf.format(a.jobs.size)))}</p>
          <p class="muted small">${esc(t('profileEvent', state.eventName))}</p></div>
      </div>
      <button class="btn primary" type="button" data-pg="filter-agency">${icon('layers')}${esc(t('viewAllFormations'))}</button>
    </header>
    <section class="stats-overview"><div class="stats-kpis">
      ${kpi(t('kpiQuota'), nf.format(a.quota), true)}${kpi(t('kpiFormations'), nf.format(a.formations))}${kpi(t('kpiPositions'), nf.format(a.jobs.size))}${kpi(t('kpiCompetition'), ratioKpi)}
    </div></section>
    <div class="page-grid">
      <section class="panel"><h2 class="panel-title">${icon('users')}${esc(t('regTitle'))}</h2>${reg}</section>
      ${wideSkb ? formationTypePanel : skbPanel}
    </div>
    ${wideSkb ? skbPanel : ''}
    <section class="panel">
      <h2 class="panel-title">${icon('briefcase')}${esc(t('topJobsTitle'))}</h2>
      <div class="table-scroll" tabindex="0" role="region" aria-label="${esc(t('topJobsTitle'))}">
        <table class="stat-table"><thead><tr><th scope="col">${esc(t('colPosition'))}</th><th scope="col">${esc(t('colFormations'))}</th><th scope="col">${esc(t('colQuota'))}</th><th scope="col">${esc(t('colIncome'))}</th></tr></thead>
        <tbody>${jobs.slice(0, 10).map((j) => `<tr>
          <th scope="row"><button type="button" class="link-row" data-pg="job" data-value="${esc(j.name)}">${esc(j.name)}</button></th>
          <td>${nf.format(j.formations)}</td><td>${nf.format(j.quota)}</td>
          <td class="pay">${j.max ? salaryText(j.min === Infinity ? 0 : j.min, j.max) : '–'}</td></tr>`).join('')}</tbody></table>
      </div>
    </section>
    <div class="page-grid">
      <section class="panel">
        <h2 class="panel-title">${icon('cap')}${esc(t('topMajorsTitle'))}</h2>
        ${majors.length ? `<ul class="rank-list">${majors.map(([m, n], i) => `<li><button type="button" data-pg="major" data-value="${esc(m)}">
          <span class="bar-rank">${i + 1}</span><span class="rl-name">${esc(m)}</span><span class="rl-val">${esc(t('majorFormations', nf.format(n)))}</span></button></li>`).join('')}</ul>` : '<p class="muted">–</p>'}
      </section>
      <div class="page-stack">
        ${wideSkb ? '' : formationTypePanel}
        <section class="panel">
          <h2 class="panel-title">${icon('users')}${esc(t('biggestTitle'))}</h2>
          <ul class="big-list">${biggest.map((r) => `<li><button type="button" data-pg="formation" data-id="${esc(r.id)}" title="${esc(t('openInList', r.nama_jabatan))}">
            <span class="bl-main"><span class="bl-title">${esc(r.nama_jabatan)}</span><span class="bl-loc">${icon('pin')}${esc(r._loc.join(' · '))}</span></span>
            <span class="bl-q"><b>${nf.format(r.jumlah || 0)}</b><span>${esc(t('openingsWord'))}</span></span></button></li>`).join('')}</ul>
        </section>
      </div>
    </div>
    <p class="page-source">${esc(t('profileDisclaimer'))}</p>
    ${national && state.skb ? skbSourceHtml() : ''}`;
}

function onAgenciesClick(e) {
  const sort = e.target.closest('[data-ag-sort]');
  if (sort) {
    state.agencySort = sort.dataset.agSort;
    document.querySelectorAll('[data-ag-sort]').forEach((b) => {
      const on = b === sort;
      b.classList.toggle('on', on);
      b.setAttribute('aria-pressed', String(on));
    });
    renderAgencyGrid();
    return;
  }
  const act = e.target.closest('[data-pg]');
  if (!act) return;
  const a = agencyBySlug(state.route.agency);
  if (!a) return;
  const only = (extra = {}) => (f) => Object.assign(f, DEFAULT_FILTERS(), { agency: [a.name] }, extra);
  if (act.dataset.pg === 'filter-agency') showAllTabWith(only());
  else if (act.dataset.pg === 'job') showAllTabWith(only({ q: act.dataset.value }));
  else if (act.dataset.pg === 'major') showAllTabWith(only({ major: [act.dataset.value] }));
  else if (act.dataset.pg === 'formation') showAllTabWith(only(), act.dataset.id);
}

/* ---------------------------------------------------------------- /skb */

function todayWib() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jakarta' }).format(new Date()); // YYYY-MM-DD
}

function dayDiff(fromIso, toIso) {
  return Math.round((Date.parse(`${toIso}T00:00:00Z`) - Date.parse(`${fromIso}T00:00:00Z`)) / 864e5);
}

function fmtRange(start, end) {
  const locale = state.lang === 'en' ? 'en-GB' : 'id-ID';
  const d = (iso, opts) => new Date(`${iso}T00:00:00Z`).toLocaleDateString(locale, { timeZone: 'UTC', ...opts });
  if (start === end) return d(end, { day: 'numeric', month: 'short', year: 'numeric' });
  const sameYear = start.slice(0, 4) === end.slice(0, 4);
  const sameMonth = sameYear && start.slice(5, 7) === end.slice(5, 7);
  const left = sameMonth ? d(start, { day: 'numeric' }) : d(start, { day: 'numeric', month: 'short', ...(sameYear ? {} : { year: 'numeric' }) });
  return `${left} – ${d(end, { day: 'numeric', month: 'short', year: 'numeric' })}`;
}

function timelineHtml(schedule) {
  const today = todayWib();
  let nextMarked = false;
  return `<ol class="timeline">${schedule.map((s) => {
    let cls = 'upcoming'; let tag = ''; let extra = '';
    if (s.end < today) { cls = 'done'; tag = t('scheduleDone'); }
    else if (s.start <= today) { cls = 'now'; tag = t('scheduleNow'); extra = t('scheduleEndsIn', dayDiff(today, s.end)); }
    else if (!nextMarked) { nextMarked = true; cls = 'next'; tag = t('scheduleNext'); extra = t('scheduleStartsIn', dayDiff(today, s.start)); }
    return `<li class="tl-item is-${cls}"${cls === 'now' ? ' aria-current="step"' : ''}>
      <span class="tl-dot" aria-hidden="true">${cls === 'done' ? icon('check') : ''}</span>
      <div class="tl-body">
        <div class="tl-top"><span class="tl-label">${esc(skbText(s.label))}</span>${tag && cls !== 'upcoming' ? `<span class="tl-tag">${esc(tag)}</span>` : ''}</div>
        <div class="tl-date">${esc(fmtRange(s.start, s.end))}${extra ? ` · <span class="tl-extra">${esc(extra)}</span>` : ''}</div>
      </div></li>`;
  }).join('')}</ol>`;
}

function renderSkbPage() {
  const box = el('viewSkb');
  const s = state.skb;
  if (!s) {
    box.innerHTML = state.skbFailed
      ? emptyHtml('alert', esc(t('skbLoadFailed')), esc(t('skbLoadFailedBody')))
      : '<div class="skeleton"></div>'.repeat(3);
    return;
  }
  const filterBtn = (key, label) => `<button type="button" class="seg-btn${state.skbFilter === key ? ' on' : ''}" data-skb-filter="${key}" aria-pressed="${state.skbFilter === key}">${esc(t(label))}</button>`;
  const how = (ic, title, body) => `<li class="how-item"><span class="how-icon" aria-hidden="true">${icon(ic)}</span><div><h3>${esc(t(title))}</h3><p>${esc(t(body))}</p></div></li>`;
  box.innerHTML = `
    <header class="page-head">
      <h1 tabindex="-1">${esc(t('skbPageTitle'))}</h1>
      <p class="lead">${esc(t('skbPageLead'))}</p>
      <div class="final-bar" role="img" aria-label="${esc(t('finalScoreAria'))}">
        <span class="fb-skd" style="width:40%">SKD <b>40%</b></span><span class="fb-skb" style="width:60%">SKB <b>60%</b></span>
      </div>
    </header>
    <div class="page-grid skb-intro">
      <section class="panel">
        <h2 class="panel-title">${icon('clipboard')}${esc(t('howTitle'))}</h2>
        <ul class="how-list">
          ${how('file', 'howCatTitle', 'howCatBody')}${how('users', 'howExtraTitle', 'howExtraBody')}${how('star', 'howBonusTitle', 'howBonusBody')}
        </ul>
        <p class="panel-meta">${esc(t('howRef'))}${s.rules_doc_url ? ` <a href="${esc(s.rules_doc_url)}" target="_blank" rel="noopener">${esc(t('howRefLink'))}${icon('external')}</a>` : ''}</p>
      </section>
      <section class="panel">
        <h2 class="panel-title">${icon('cal')}${esc(t('scheduleTitle'))}</h2>
        ${timelineHtml(s.schedule)}
        ${s.schedule_note ? `<p class="panel-meta">${esc(s.schedule_note)}</p>` : ''}
      </section>
    </div>
    <section class="skb-agencies">
      <div class="section-head">
        <h2>${esc(t('perAgencyTitle'))} <span class="muted small" id="skbCount"></span></h2>
        <div class="page-toolbar">
          <label class="input-icon page-search"><span class="sr-only">${esc(t('skbSearchLabel'))}</span>${icon('search')}
            <input type="search" id="skbSearch" value="${esc(state.skbQuery)}" placeholder="${esc(t('agenciesSearchPlaceholder'))}" autocomplete="off"></label>
          <div class="seg" role="group" aria-label="${esc(t('skbFilterAria'))}">
            ${filterBtn('all', 'skbFilterAll')}${filterBtn('cat', 'skbFilterCat')}${filterBtn('extra', 'skbFilterExtra')}${filterBtn('none', 'skbFilterNone')}
          </div>
        </div>
      </div>
      <div class="skb-cards" id="skbCards"></div>
    </section>
    ${skbSourceHtml()}`;
  renderSkbCards();
}

function renderSkbCards() {
  const box = el('skbCards');
  if (!box || !state.skb) return;
  const q = norm(state.skbQuery).trim();
  const inData = new Set(state.rows.map((r) => r.instansi));
  const list = state.skb.agencies
    .filter((a) => state.skbFilter === 'all' || skbKind(a) === state.skbFilter)
    .filter((a) => !q || norm(a.name).includes(q) || norm(a.instansi).includes(q));
  el('skbCount').textContent = `· ${t('skbCount', nf.format(list.length))}`;
  if (!list.length) { box.innerHTML = `<p class="empty-inline">${esc(t('skbNoMatch'))}</p>`; return; }
  box.innerHTML = list.map((a) => `
    <article class="panel skb-card" id="skb-${esc(a.slug)}">
      <header class="skb-card-head">
        <h3>${esc(a.name)}</h3>
        ${inData.has(a.instansi) && isNationalEvent() ? `<a class="link-inline" href="${agencyHref(a.instansi)}">${esc(t('viewProfile'))}${icon('right')}</a>` : ''}
      </header>
      <div class="skb-groups">${a.groups.map((g) => skbGroupHtml(g)).join('')}</div>
    </article>`).join('');
}

function onSkbClick(e) {
  const f = e.target.closest('[data-skb-filter]');
  if (!f) return;
  state.skbFilter = f.dataset.skbFilter;
  document.querySelectorAll('[data-skb-filter]').forEach((b) => {
    const on = b === f;
    b.classList.toggle('on', on);
    b.setAttribute('aria-pressed', String(on));
  });
  renderSkbCards();
}

function bindPages() {
  el('viewAgencies').addEventListener('click', onAgenciesClick);
  el('viewAgencies').addEventListener('input', debounce((e) => {
    if (e.target.id !== 'agencySearch') return;
    state.agencyQuery = e.target.value;
    renderAgencyGrid();
  }, 120));
  el('viewSkb').addEventListener('click', onSkbClick);
  el('viewSkb').addEventListener('input', debounce((e) => {
    if (e.target.id !== 'skbSearch') return;
    state.skbQuery = e.target.value;
    renderSkbCards();
  }, 120));
}
