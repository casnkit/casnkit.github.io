/* CASNKit: the home page (/). An overview of the loaded event (search, key figures), a map of every view with live
 * counts, the selection stage, the user's own picks, and where the data comes from. Loaded after compare.js and
 * before app.js; everything here runs only when app.js calls it, so it can use the app's globals. */
'use strict';

let homeFiguresCache = { rows: null, value: null };

/** Totals of the loaded event (cached until the rows change). */
function homeFigures() {
  if (!state.rows.length) return null;
  if (homeFiguresCache.rows === state.rows) return homeFiguresCache.value;
  let quota = 0;
  const jobs = new Set();
  for (const r of state.rows) { quota += r.jumlah || 0; jobs.add(r.nama_jabatan); }
  const value = { formations: state.rows.length, quota, agencies: agencyStats().size, jobs: jobs.size };
  homeFiguresCache = { rows: state.rows, value };
  return value;
}

/** Applicant totals, only when they describe the loaded event. */
function homeApplicants() {
  const a = state.applicants;
  return a && a.event_id === state.eventId && a.totals ? a : null;
}

function homeEventName() {
  return state.eventName || state.events.find((e) => e.event_id === state.eventId)?.nama_event || '';
}

/** Stages of the national schedule: the ones running now plus the next one; `done` counts the finished ones. */
function homeStages() {
  if (!state.skb?.schedule?.length || !isNationalEvent()) return null;
  const today = todayWib();
  const all = state.skb.schedule;
  const done = all.filter((s) => s.end < today).length;
  const now = all.filter((s) => s.start <= today && s.end >= today);
  const next = all.find((s) => s.start > today);
  const shown = [...now, ...(next ? [next] : [])];
  return { all, done, now, shown: shown.length ? shown : all.slice(-1) };
}

/* ---------------------------------------------------------------- sections */

function homeHeroHtml(fig) {
  const ev = homeEventName();
  const loading = !fig;
  const eyebrow = esc(!loading && state.fetchedAt ? t('homeUpdated', fmtDate(state.fetchedAt)) : t('loading'));
  return `<div class="home-hero-main">
      <p class="home-eyebrow">${icon(loading ? 'refresh' : 'check')}<span>${eyebrow}</span></p>
      <h1 id="homeHeroTitle" tabindex="-1">${esc(t('homeTitle'))}</h1>
      <p class="home-lead">${esc(loading ? t('homeLeadLoading') : t('homeLead', nf.format(fig.formations), ev))}</p>
      <form class="home-search" role="search" data-home-search>
        <label class="home-search-label" for="homeQ">${esc(t('homeSearchLabel'))}</label>
        <div class="home-search-row">
          <div class="input-icon">${icon('search')}
            <input type="search" id="homeQ" name="q" autocomplete="off" enterkeyhint="search" placeholder="${esc(t('homeSearchPlaceholder'))}">
          </div>
          <button class="btn primary" type="submit">${esc(t('homeSearchBtn'))}</button>
        </div>
      </form>
      <div class="home-hero-links">
        <a class="link-inline" href="${routeHref('all')}">${esc(t('homeBrowseAll'))}${icon('right')}</a>
        <button class="link-inline home-guide" type="button" data-home="guide">${icon('help')}${esc(t('homeGuide'))}</button>
      </div>
    </div>`;
}

function homeKpisHtml(fig) {
  const a = homeApplicants();
  const v = (n) => (fig ? esc(nf.format(n)) : '<span class="home-kpi-wait" aria-hidden="true"></span>');
  const tile = (label, value, note = '', hero = false) => `<div class="home-kpi${hero ? ' is-hero' : ''}">
      <dt>${esc(label)}</dt><dd>${value}${note ? `<span class="home-kpi-note">${esc(note)}</span>` : ''}</dd></div>`;
  return `<dl class="home-kpis" aria-label="${esc(t('homeKpiAria'))}"${fig ? '' : ' aria-busy="true"'}>
      ${tile(t('homeKpiFormations'), v(fig?.formations), '', true)}
      ${tile(t('homeKpiQuota'), v(fig?.quota))}
      ${tile(t('homeKpiAgencies'), v(fig?.agencies))}
      ${a ? tile(t('homeKpiSubmit'), v(a.totals.submit), t('homeKpiAsOf', fmtShortDate(a.as_of))) : tile(t('homeKpiJobs'), v(fig?.jobs))}
    </dl>`;
}

function homeNavHtml(fig) {
  const marks = Object.keys(state.marks).length;
  const cmp = state.cmp.ids.length;
  const stages = homeStages();
  const a = homeApplicants();
  const items = [
    { tab: 'all', icon: 'layers', title: t('tabAll'), desc: t('homeNavAllDesc'), meta: fig ? t('homeMetaFormations', nf.format(fig.formations)) : '' },
    { tab: 'agencies', icon: 'building', title: t('tabAgencies'), desc: t('homeNavAgenciesDesc'), meta: fig ? t('homeMetaAgencies', nf.format(fig.agencies)) : '' },
    { tab: 'skb', icon: 'clipboard', title: t('tabSkb'), desc: t('homeNavSkbDesc'), meta: stages?.now.length ? t('homeMetaStage', skbText(stages.now[0].label)) : '' },
    { tab: 'stats', icon: 'chart', title: t('tabStats'), desc: t('homeNavStatsDesc'), meta: a ? t('homeMetaApplicants', fmtShortDate(a.as_of)) : '' },
    { tab: 'marked', icon: 'star', title: t('tabMarked'), desc: t('homeNavMarkedDesc'), meta: marks ? t('homeMetaMarked', nf.format(marks)) : '', star: true },
    { tab: 'compare', icon: 'compare', title: t('tabCompare'), desc: t('homeNavCompareDesc'), meta: cmp ? t('homeMetaCompare', cmp, CMP_MAX) : '' },
  ];
  return `<section class="home-section" aria-labelledby="homeExploreTitle">
      <div class="home-section-head">
        <h2 id="homeExploreTitle">${esc(t('homeExploreTitle'))}</h2>
        <p>${esc(t('homeExploreLead'))}</p>
      </div>
      <ul class="home-nav">${items.map((it) => `
        <li><a class="home-card" href="${routeHref(it.tab)}">
          <span class="hc-icon${it.star ? ' is-star' : ''}" aria-hidden="true">${icon(it.icon)}</span>
          <span class="hc-body">
            <span class="hc-title">${esc(it.title)}${icon('right')}</span>
            <span class="hc-desc">${esc(it.desc)}</span>
            ${it.meta ? `<span class="hc-meta">${esc(it.meta)}</span>` : ''}
          </span>
        </a></li>`).join('')}
      </ul>
    </section>`;
}

function homeScheduleHtml() {
  const st = homeStages();
  if (!st) return '';
  const total = st.all.length;
  return `<section class="panel home-panel" aria-labelledby="homeScheduleTitle">
      <div class="home-panel-head">
        <h2 class="panel-title" id="homeScheduleTitle">${icon('cal')}${esc(t('homeScheduleTitle'))}</h2>
        <span class="home-progress-text">${esc(t('homeScheduleProgress', st.done, total))}</span>
      </div>
      <div class="home-progress" aria-hidden="true"><span style="width:${Math.round((st.done / total) * 100)}%"></span></div>
      ${timelineHtml(st.shown)}
      <a class="link-inline home-panel-link" href="${routeHref('skb')}">${esc(t('homeScheduleAll'))}${icon('right')}</a>
    </section>`;
}

function homeMineHtml() {
  const marks = sortedMarks();
  const cmp = state.cmp.ids.length;
  const top = marks.slice(0, 3);
  const cmpLine = cmp ? `<div class="home-cmp">
      <span class="home-cmp-icon" aria-hidden="true">${icon('compare')}</span>
      <span class="home-cmp-text">${esc(cmp >= 2 ? t('homeMineCompare', cmp) : t('cmpNeedMore', 2 - cmp))}</span>
      <a class="btn sm" href="${routeHref(cmp >= 2 ? 'compare' : 'all')}">${esc(cmp >= 2 ? t('homeMineCompareOpen') : t('cmpAddMore'))}</a>
    </div>` : '';
  const body = top.length
    ? `<ol class="home-mine">${top.map((m, i) => {
      const s = m.snap || {};
      const where = [s.instansi, splitPipe(s.lokasi_formasi).slice(-1)[0]].filter(Boolean).join(' · ');
      return `<li><a class="home-mine-item" href="${routeHref('marked')}" data-home-mark="${esc(m.id)}">
          <span class="home-mine-rank" aria-hidden="true">${i + 1}</span>
          <span class="home-mine-text"><strong>${esc(s.nama_jabatan || t('unknownPosition'))}</strong><small>${esc(where)}</small></span>
          ${icon('right')}
        </a></li>`;
    }).join('')}</ol>
      ${marks.length > top.length ? `<p class="panel-meta">${esc(t('homeMineMore', nf.format(marks.length - top.length)))}</p>` : ''}
      <a class="link-inline home-panel-link" href="${routeHref('marked')}">${esc(t('homeMineOpen'))}${icon('right')}</a>`
    : `<div class="home-mine-empty">
        <span class="hc-icon is-star" aria-hidden="true">${icon('star')}</span>
        <div><strong>${esc(t('homeMineEmptyTitle'))}</strong><p>${esc(t('homeMineEmptyBody'))}</p></div>
      </div>
      <a class="link-inline home-panel-link" href="${routeHref('all')}">${esc(t('homeBrowseAll'))}${icon('right')}</a>`;
  return `<section class="panel home-panel" aria-labelledby="homeMineTitle">
      <div class="home-panel-head">
        <h2 class="panel-title" id="homeMineTitle">${icon('star')}${esc(t('homeMineTitle'))}</h2>
        ${marks.length ? `<span class="pill pill-star">${nf.format(marks.length)}</span>` : ''}
      </div>
      ${body}${cmpLine}
    </section>`;
}

function homeAboutHtml() {
  const a = homeApplicants();
  const official = '<a href="https://sscasn.bkn.go.id/" target="_blank" rel="noopener">sscasn.bkn.go.id</a>';
  const parts = [
    esc(t('homeAboutUnofficial')),
    t('homeAboutFormations', official, state.fetchedAt ? esc(fmtDate(state.fetchedAt)) : ''),
    a ? t('homeAboutApplicants', `<a href="${esc(a.source_url)}" target="_blank" rel="noopener">${esc(a.source_label)}</a>`, esc(fmtShortDate(a.as_of))) : '',
    state.skb ? t('homeAboutSkb', `<a href="${esc(state.skb.source_url)}" target="_blank" rel="noopener">${esc(hostOf(state.skb.source_url))}</a>`) : '',
    `${esc(t('officialDisclaimerPre'))} ${official} ${esc(t('officialDisclaimerPost'))}`,
  ].filter(Boolean);
  return `<section class="home-about" aria-labelledby="homeAboutTitle">
      <span class="home-about-icon" aria-hidden="true">${icon('info')}</span>
      <div><h2 id="homeAboutTitle">${esc(t('homeAboutTitle'))}</h2><p>${parts.join(' ')}</p></div>
    </section>`;
}

function hostOf(url) {
  try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return url; }
}

function fmtShortDate(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString(state.lang === 'en' ? 'en-GB' : 'id-ID', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Jakarta' });
}

/* ---------------------------------------------------------------- render + events */

function renderHome() {
  const box = el('viewHome');
  // The data can arrive while someone is typing in the search box: keep what they typed, and where.
  const q = el('homeQ');
  const keep = q ? { value: q.value, focused: document.activeElement === q, start: q.selectionStart, end: q.selectionEnd } : null;
  const fig = homeFigures();
  const side = [homeScheduleHtml(), homeMineHtml()].filter(Boolean);
  box.innerHTML = `
    <section class="home-hero" aria-labelledby="homeHeroTitle">${homeHeroHtml(fig)}${homeKpisHtml(fig)}</section>
    ${homeNavHtml(fig)}
    <div class="home-grid${side.length < 2 ? ' is-single' : ''}">${side.join('')}</div>
    ${homeAboutHtml()}`;
  if (keep) {
    const input = el('homeQ');
    input.value = keep.value;
    if (keep.focused) { input.focus({ preventScroll: true }); input.setSelectionRange(keep.start, keep.end); }
  }
}

function bindHome() {
  const box = el('viewHome');
  box.addEventListener('submit', (e) => {
    if (!e.target.matches('[data-home-search]')) return;
    e.preventDefault();
    const value = el('homeQ').value.trim();
    if (value) showAllTabWith((f) => { f.q = value; });
    else go(routeHref('all'));
    el('main').focus({ preventScroll: true });
  });
  box.addEventListener('click', (e) => {
    if (e.target.closest('[data-home="guide"]')) { openOnboarding(0); return; }
    // A shortlist item opens the Shortlist tab with that formation in the detail panel (the link does the navigation).
    const mark = e.target.closest('[data-home-mark]');
    if (mark) state.selected.marked = mark.dataset.homeMark;
  });
}
