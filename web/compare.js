/* CASNKit: compare up to CMP_MAX formations side by side (/compare), plus the "Compare" checkboxes on cards and
 * shortlist rows and the tray that collects the picks. Loaded after pages.js and before app.js; everything here runs
 * only when app.js calls it, so it can use the app's globals (state, t, esc, icon, nf, ...). */
'use strict';

const CMP_MAX = 5;
const CMP_KEY = 'sscasn-viewer:compare-v1';
const CMP_MAJOR_CAP = 8;   // majors shown per column until the row is expanded

/** Next control to focus after the compare view re-renders (a removed column takes its own button with it). */
let cmpFocusPending = null;

/* ---------------------------------------------------------------- selection state */

/** The visitor's own picks (the tray). They belong to one event: while another one is loaded (a shared link to it)
 * they stay in storage but are not in play. */
const cmpIds = () => (state.eventId && state.cmp.eventId && state.cmp.eventId !== state.eventId ? [] : state.cmp.ids);
/** What the Compare view shows: the shared link's formations, or the visitor's own picks. */
const cmpViewIds = () => (state.cmpShared ? state.cmpShared.ids : cmpIds());
const cmpHas = (id) => cmpIds().includes(id);
const cmpFull = () => cmpIds().length >= CMP_MAX;
const cmpRows = (ids = cmpIds()) => ids.map((id) => state.byId.get(id)).filter(Boolean);
const cmpName = (r) => r.nama_jabatan || t('unknownPosition');

function loadCompare() {
  try {
    const s = JSON.parse(localStorage.getItem(CMP_KEY) || '{}');
    const ids = Array.isArray(s.ids) ? s.ids.filter((x) => typeof x === 'string') : [];
    state.cmp.ids = [...new Set(ids)].slice(0, CMP_MAX);
    state.cmp.eventId = typeof s.eventId === 'string' ? s.eventId : null;
  } catch { /* ignore broken storage */ }
}

function saveCompare() {
  try { localStorage.setItem(CMP_KEY, JSON.stringify({ eventId: state.cmp.eventId, ids: state.cmp.ids })); } catch { /* ignore */ }
}

/** After an event has loaded: the comparison only keeps formations of that event that still exist. */
function pruneCompare() {
  if (state.cmpShared) return; // opening a shared link never touches the visitor's own picks
  const otherEvent = Boolean(state.cmp.eventId) && state.cmp.eventId !== state.eventId;
  const dropped = otherEvent && state.cmp.ids.length > 0;
  if (otherEvent) state.cmp.ids = [];
  state.cmp.eventId = state.eventId;
  state.cmp.ids = state.cmp.ids.filter((id) => state.byId.has(id));
  saveCompare();
  if (dropped) toast(t('cmpClearedEvent'), 4000);
}

/** Returns whether the formation is in the comparison afterwards. */
function toggleCompare(id, force) {
  if (!state.byId.has(id)) return false;
  const want = force ?? !cmpHas(id);
  if (want === cmpHas(id)) return want;
  if (want) {
    if (state.cmp.eventId && state.cmp.eventId !== state.eventId) state.cmp.ids = []; // picks left from another event
    if (cmpFull()) { toast(t('cmpLimitToast', CMP_MAX)); return false; }
    state.cmp.ids.push(id);
    state.cmp.eventId = state.eventId;
  } else {
    state.cmp.ids = state.cmp.ids.filter((x) => x !== id);
  }
  saveCompare();
  syncCompareUi(true);
  return want;
}

function clearCompare() {
  if (!cmpIds().length) return;
  state.cmp.ids = [];
  saveCompare();
  syncCompareUi(true);
}

/* ---------------------------------------------------------------- checkbox, detail button, tray */

/** The "Compare" checkbox of a card or shortlist row. A native checkbox keeps keyboard and screen-reader support. */
function cmpToggleHtml(id, name) {
  const on = cmpHas(id);
  const blocked = !on && cmpFull();
  return `<label class="cmp-toggle${on ? ' is-on' : ''}${blocked ? ' is-blocked' : ''}"${blocked ? ` title="${esc(t('cmpFullTitle', CMP_MAX))}"` : ''}>
    <input type="checkbox" class="cmp-input" data-cmp-id="${esc(id)}" aria-label="${esc(t('cmpToggleAria', name))}"${on ? ' checked' : ''}${blocked ? ' disabled' : ''}>
    <span class="cmp-check" aria-hidden="true">${icon('check')}</span><span class="cmp-toggle-text">${esc(t('cmpToggle'))}</span></label>`;
}

/** Button in the detail panel header. */
function cmpDetailBtnHtml(id) {
  const on = cmpHas(id);
  const blocked = !on && cmpFull();
  return `<button class="btn${on ? ' is-on' : ''}" type="button" data-action="compare" aria-pressed="${on}"${blocked ? ` disabled title="${esc(t('cmpFullTitle', CMP_MAX))}"` : ''}>${icon(on ? 'check' : 'compare')}<span>${esc(t('cmpToggle'))}</span></button>`;
}

/** Update every compare control in place (so focus and scroll positions survive), then the tray and the tab. */
function syncCompareUi(announce = false) {
  const n = cmpIds().length;
  const full = cmpFull();
  el('countCompare').textContent = nf.format(n);
  document.querySelectorAll('input[data-cmp-id]').forEach((cb) => {
    const on = cmpHas(cb.dataset.cmpId);
    const label = cb.closest('.cmp-toggle');
    cb.checked = on;
    cb.disabled = full && !on;
    label.classList.toggle('is-on', on);
    label.classList.toggle('is-blocked', full && !on);
    if (full && !on) label.title = t('cmpFullTitle', CMP_MAX); else label.removeAttribute('title');
  });
  const detailBtn = document.querySelector('#detail [data-action="compare"]');
  if (detailBtn) {
    const on = cmpHas(state.selectedId);
    detailBtn.classList.toggle('is-on', on);
    detailBtn.setAttribute('aria-pressed', String(on));
    detailBtn.disabled = full && !on;
    if (full && !on) detailBtn.title = t('cmpFullTitle', CMP_MAX); else detailBtn.removeAttribute('title');
    detailBtn.querySelector('use').setAttribute('href', on ? '#i-check' : '#i-compare');
  }
  renderCompareTray();
  if (state.tab === 'compare') renderCompare();
  if (announce) el('cmpStatus').textContent = n ? t('cmpStatus', n, CMP_MAX) : t('cmpStatusEmpty');
}

/** The tray sits where the picking happens (the Formations and Shortlist tabs); the Compare tab has its own controls. */
function renderCompareTray() {
  const tray = el('cmpTray');
  const rows = cmpRows(); // empty until the formations have loaded
  const n = rows.length;
  const show = n > 0 && (state.tab === 'all' || state.tab === 'marked');
  tray.hidden = !show;
  document.body.classList.toggle('has-cmp-tray', show);
  if (!show) { tray.innerHTML = ''; return; }
  const hint = n < 2 ? t('cmpNeedMore', 2 - n) : (n >= CMP_MAX ? t('cmpFullHint', CMP_MAX) : t('cmpReadyHint'));
  tray.innerHTML = `<div class="cmp-tray-inner">
    <div class="cmp-tray-head">
      <span class="cmp-tray-icon" aria-hidden="true">${icon('compare')}</span>
      <div class="cmp-tray-text"><strong>${esc(t('cmpTrayTitle'))} <span class="cmp-count">${n}/${CMP_MAX}</span></strong><span class="cmp-hint" id="cmpHint">${esc(hint)}</span></div>
    </div>
    <ul class="cmp-tray-list">${rows.map((r) => `<li class="cmp-chip" title="${esc(cmpName(r))} · ${esc(r._loc.join(' › ') || r.instansi)}">
      <span class="cmp-chip-text"><strong>${esc(cmpName(r))}</strong><small>${esc(r._loc[0] || r.instansi)}</small></span>
      <button type="button" data-cmp-remove="${esc(r.id)}" aria-label="${esc(t('cmpRemoveAria', cmpName(r)))}">${icon('x')}</button></li>`).join('')}</ul>
    <div class="cmp-tray-actions">
      <button class="link" type="button" data-cmp="clear">${esc(t('cmpClear'))}</button>
      <button class="btn primary" type="button" data-cmp="open" aria-describedby="cmpHint"${n < 2 ? ' disabled' : ''}>${icon('compare')}<span>${esc(t('cmpOpen', n))}</span></button>
    </div>
  </div>`;
}

/* ---------------------------------------------------------------- the comparison table */

const cmpDash = '<span class="muted">–</span>';

/** Majors that every compared formation accepts (only meaningful with two or more). */
function cmpSharedMajors(rows) {
  if (rows.length < 2) return new Set();
  return new Set(rows[0]._majors.filter((m) => rows.every((r) => r._majors.includes(m))));
}

function cmpSkbCell(r) {
  const ag = skbAgencyFor(r.instansi);
  if (!ag || !ag.groups.some(hasComponents)) return `<span class="muted">${esc(t('skbNoData'))}</span>`;
  const m = skbGroupFor(ag, r);
  if (!m.group) return `<span class="muted">${esc(t('skbUnmapped'))}</span>`;
  const comps = m.group.components;
  const colors = skbColors(comps);
  return `${skbBarHtml(comps, true)}<ul class="wlist">${comps.map((c, i) => `<li><span class="sw c${colors[i]}" aria-hidden="true"></span><span class="wname">${esc(skbText(c.name))}</span><b>${c.weight}%</b></li>`).join('')}</ul>`;
}

function cmpCompetitionCell(r) {
  const c = applicantsFor(r.instansi);
  if (!c) return `<span class="muted">${esc(t('noApplicantData'))}</span>`;
  const tier = ratioTier(c.ratio);
  return `<div class="cmp-comp">${ratioBadgeHtml(r.instansi)}<span class="tier-tag ${tier.key}">${esc(tier.tag)}</span></div>
    <div class="cmp-sub">${esc(t('factCompetitionBody', formatRatio(c.ratio), nf.format(c.submit), nf.format(c.quota)))}</div>`;
}

/** Rows of the table, grouped. `sig` decides whether two formations are "the same" for this row. */
function cmpDefs(rows) {
  const expand = state.cmp.expand;
  const shared = cmpSharedMajors(rows);
  const reqsOf = (r) => (r.req || []).map((i) => state.reqs[i]).filter(Boolean);
  const income = (r) => r.penghasilan_max || r.penghasilan_min || 0;
  const hasComp = rows.some((r) => applicantsFor(r.instansi));
  const showSkb = Boolean(state.skb) && isNationalEvent();
  const hasNote = rows.some((r) => state.marks[r.id]?.note);
  return [
    { group: 'cmpGroupOverview', rows: [
      { key: 'type', label: t('factFormationType'), sig: (r) => r.jenis_formasi || '', cell: (r) => typeBadge(r.jenis_formasi) },
      { key: 'quota', label: t('factOpenings'), sig: (r) => r.jumlah ?? '', best: { pick: 'max', val: (r) => r.jumlah || 0 },
        cell: (r) => `<span class="cmp-num">${esc(r.jumlah == null ? '–' : nf.format(r.jumlah))}</span>` },
      { key: 'income', label: t('factIncomeMonth'), sig: (r) => `${r.penghasilan_min}|${r.penghasilan_max}`, best: { pick: 'max', val: income },
        cell: (r) => `<span class="cmp-pay">${salaryText(r.penghasilan_min, r.penghasilan_max, true)}</span>` },
      { key: 'location', label: t('sectionLocation'), sig: (r) => r.lokasi_formasi || '', cell: (r) => `<div class="cmp-loc">${locCrumbs(r._loc) || cmpDash}</div>` },
    ] },
    { group: 'cmpGroupRequirements', rows: [
      { key: 'education', label: t('sectionEducation'), sig: (r) => [...r._levels].sort().join('|'),
        cell: (r) => `<div class="chips">${r._levels.map((l) => `<span>${esc(l)}</span>`).join('') || cmpDash}</div>` },
      { key: 'age', label: t('factAgeLimit'), sig: (r) => `${r.usia_min}|${r.usia_max}`, cell: (r) => esc(ageText(r.usia_min, r.usia_max)) },
      { key: 'str', label: t('factStrRequired'), sig: (r) => String(r.is_butuh_str) === '1',
        cell: (r) => (String(r.is_butuh_str) === '1' ? `<span class="badge">${icon('shield')}${esc(t('yes'))}</span>` : `<span class="muted">${esc(t('no'))}</span>`) },
      { key: 'majors', label: t('cmpRowMajors'), expandable: true, legend: shared.size ? t('cmpSharedLegend') : '', sig: (r) => [...r._majors].sort().join('|'),
        cell: (r) => {
          const sorted = [...r._majors].sort((a, b) => (shared.has(b) - shared.has(a)) || collator.compare(a, b));
          const shown = expand.majors ? sorted : sorted.slice(0, CMP_MAJOR_CAP);
          const rest = sorted.length - shown.length;
          return `<div class="cmp-sub">${esc(t('cmpMajorsMeta', nf.format(sorted.length), shared.size ? nf.format(shared.size) : 0))}</div>
            <div class="chips">${shown.map((m) => `<span class="${shared.has(m) ? 'hit' : ''}">${esc(m)}</span>`).join('') || cmpDash}${rest > 0 ? `<span class="cmp-rest">+${nf.format(rest)}</span>` : ''}</div>`;
        } },
    ] },
    { group: 'cmpGroupSelection', rows: [
      { key: 'competition', label: t('cmpRowCompetition'), show: hasComp, sig: (r) => applicantsFor(r.instansi)?.ratio ?? '', best: { pick: 'min', val: (r) => applicantsFor(r.instansi)?.ratio ?? null },
        cell: cmpCompetitionCell },
      { key: 'skb', label: t('cmpRowSkb'), show: showSkb, cell: cmpSkbCell,
        sig: (r) => {
          const ag = skbAgencyFor(r.instansi);
          const group = ag ? skbGroupFor(ag, r).group : null;
          return JSON.stringify(group?.components?.map((c) => [c.name, c.weight]) ?? 'none');
        } },
    ] },
    { group: 'cmpGroupDetails', rows: [
      { key: 'jobdesc', label: t('sectionJobdesc'), expandable: true, sig: (r) => r.jobdesc || '',
        cell: (r) => (r.jobdesc ? `<div class="cmp-clamp">${safeRichText(r.jobdesc)}</div>` : cmpDash) },
      { key: 'docs', label: t('cmpRowDocs'), expandable: true, sig: (r) => reqsOf(r).map((q) => `${q.mandatory ? 1 : 0}${q.nama}`).sort().join('|'),
        cell: (r) => {
          const reqs = reqsOf(r);
          const mandatory = reqs.filter((q) => q.mandatory).length;
          return `<div class="cmp-sub">${esc(t('cmpDocsMeta', nf.format(mandatory), nf.format(reqs.length - mandatory)))}</div>`
            + (expand.docs ? `<ol class="cmp-docs">${reqs.map((q) => `<li>${safeRichText(q.nama)}${q.mandatory ? '' : ` <span class="req-tag opt">${esc(t('reqOptional'))}</span>`}</li>`).join('')}</ol>` : '');
        } },
      { key: 'note', label: t('cmpRowNote'), show: hasNote, sig: (r) => state.marks[r.id]?.note || '',
        cell: (r) => (state.marks[r.id]?.note ? `<div class="cmp-note">${esc(state.marks[r.id].note)}</div>` : cmpDash) },
    ] },
  ];
}

/** Which columns hold the best value of a row: "highest" or "lowest". Empty when everything is equal. */
function cmpBestIds(def, rows) {
  if (!def.best || rows.length < 2) return new Set();
  const vals = rows.map((r) => [r.id, def.best.val(r)]).filter(([, v]) => v != null && v > 0);
  if (vals.length < 2) return new Set();
  const nums = vals.map(([, v]) => v);
  if (nums.every((v) => v === nums[0])) return new Set();
  const target = def.best.pick === 'max' ? Math.max(...nums) : Math.min(...nums);
  return new Set(vals.filter(([, v]) => v === target).map(([id]) => id));
}

function cmpRowHtml(def, rows) {
  const best = cmpBestIds(def, rows);
  const open = Boolean(state.cmp.expand[def.key]);
  const expandBtn = def.expandable
    ? `<button type="button" class="link cmp-expand" data-cmp="expand" data-row="${def.key}" data-cmp-focus="expand:${def.key}" aria-expanded="${open}" aria-label="${esc(t(open ? 'cmpCollapseAria' : 'cmpExpandAria', def.label))}">${esc(t(open ? 'cmpCollapse' : 'cmpExpand'))}</button>`
    : '';
  const legend = def.legend ? `<span class="cmp-legend"><span class="cmp-swatch" aria-hidden="true"></span>${esc(def.legend)}</span>` : '';
  const tag = def.best?.pick === 'max' ? t('cmpHighest') : t('cmpLowest');
  return `<tr><th scope="row" class="cmp-label"><span class="cmp-label-text">${esc(def.label)}</span>${expandBtn}${legend}</th>
    ${rows.map((r) => `<td class="${best.has(r.id) ? 'is-best' : ''}">${def.cell(r)}${best.has(r.id) ? `<span class="cmp-best">${icon('check')}${esc(tag)}</span>` : ''}</td>`).join('')}</tr>`;
}

function cmpHeadHtml(r, i) {
  const mark = state.marks[r.id];
  const name = cmpName(r);
  return `<th scope="col" class="cmp-col" data-id="${esc(r.id)}">
    <div class="cmp-head">
      <div class="cmp-head-top">
        <span class="cmp-idx" aria-hidden="true">${i + 1}</span>
        <div class="cmp-head-actions">
          <button class="star cmp-star${mark ? ' on' : ''}" type="button" data-cmp-act="mark" aria-pressed="${mark ? 'true' : 'false'}" data-cmp-focus="mark:${esc(r.id)}"
            aria-label="${esc(t(mark ? 'removeShortlist' : 'addShortlist'))}: ${esc(name)}" title="${esc(t(mark ? 'removeShortlist' : 'addShortlist'))}">${icon('star')}</button>
          <button class="icon-btn cmp-remove" type="button" data-cmp-act="remove" data-cmp-focus="remove:${esc(r.id)}"
            aria-label="${esc(t('cmpRemoveAria', name))}" title="${esc(t('cmpRemoveAria', name))}">${icon('x')}</button>
        </div>
      </div>
      <h3 class="cmp-name">${esc(name)}</h3>
      <div class="cmp-agency">${icon('building')}<span><a href="${agencyHref(r.instansi)}">${esc(r.instansi)}</a>${r.jabatan_kode ? ` · ${esc(r.jabatan_kode)}` : ''}</span></div>
      <button class="btn sm" type="button" data-cmp-act="open" data-cmp-focus="open:${esc(r.id)}" aria-label="${esc(t('detailsBtn'))}: ${esc(name)}">${esc(t('detailsBtn'))}${icon('right')}</button>
    </div>
  </th>`;
}

function renderCompare() {
  const box = el('viewCompare');
  const prev = box.querySelector('.cmp-scroll');
  const keep = prev ? { left: prev.scrollLeft, top: prev.scrollTop } : null;
  const focusKey = cmpFocusPending || (box.contains(document.activeElement) ? document.activeElement.dataset?.cmpFocus : null);
  cmpFocusPending = null;

  const shared = state.cmpShared;
  const viewIds = cmpViewIds();
  const rows = cmpRows(viewIds);
  const n = rows.length;
  const waiting = state.loading || !state.rows.length;
  const lead = `<p class="cmp-lead">${esc(t('cmpLead', CMP_MAX))}</p>`;
  const title = (extra = '') => `<div class="page-head cmp-top"><div class="cmp-top-main"><h1 tabindex="-1">${esc(t('cmpPageTitle'))}</h1>${extra}</div>`;

  if (!n) {
    box.innerHTML = `${title()}</div>${lead}` + (waiting
      ? `<div class="load-note">${esc(t('loading'))}</div>`
      : shared
        ? emptyHtml('compare', esc(t('cmpSharedGoneTitle')), esc(t('cmpSharedGoneBody')),
          `<br><a class="btn primary" href="${routeHref('compare')}">${esc(t('cmpSharedMine'))}</a>`)
        : emptyHtml('compare', esc(t('cmpEmptyTitle')), esc(t('cmpEmptyBody', CMP_MAX)),
        `<br><a class="btn primary" href="${routeHref('all')}">${esc(t('cmpBrowse'))}</a>`));
    return cmpRestore(box, null, focusKey);
  }

  const defs = cmpDefs(rows);
  let hidden = 0;
  let body = '';
  for (const g of defs) {
    const out = [];
    for (const d of g.rows) {
      if (d.show === false) continue;
      const sigs = rows.map((r) => String(d.sig(r)));
      if (state.cmp.diffOnly && n >= 2 && sigs.every((s) => s === sigs[0])) { hidden += 1; continue; }
      out.push(cmpRowHtml(d, rows));
    }
    if (out.length) body += `<tbody class="cmp-group"><tr><th class="cmp-group-th" colspan="${n + 1}" scope="rowgroup"><span class="cmp-group-label">${esc(t(g.group))}</span></th></tr>${out.join('')}</tbody>`;
  }

  const expandClasses = Object.keys(state.cmp.expand).filter((k) => state.cmp.expand[k]).map((k) => `exp-${k}`).join(' ');
  const top = `${title(`<span class="cmp-total">${esc(t('cmpCount', n, CMP_MAX))}</span>`)}
      <div class="cmp-toolbar-actions">
        <label class="cmp-toggle cmp-switch${state.cmp.diffOnly ? ' is-on' : ''}"><input type="checkbox" class="cmp-input" data-cmp-diff data-cmp-focus="diff"${state.cmp.diffOnly ? ' checked' : ''}${n < 2 ? ' disabled' : ''}>
          <span class="cmp-check" aria-hidden="true">${icon('check')}</span><span class="cmp-toggle-text">${esc(t('cmpDiffOnly'))}</span></label>
        ${n < CMP_MAX && !shared ? `<a class="btn sm" href="${routeHref('all')}">${esc(t('cmpAddMore'))}</a>` : ''}
        <button class="btn sm" type="button" data-cmp="copylink" data-cmp-focus="copylink">${icon('link')}${esc(t('copyLink'))}</button>
        ${shared ? '' : `<button class="btn sm" type="button" data-cmp="clear" data-cmp-focus="clear">${esc(t('cmpClear'))}</button>`}
      </div>
    </div>${lead}`;
  const missing = waiting ? 0 : viewIds.length - n;
  const notes = [
    shared ? `<div class="notice shared">${icon('link')}<div class="shared-text"><strong>${esc(t('cmpSharedTitle'))}</strong><span>${esc(t('cmpSharedBody'))}</span></div>
      <div class="shared-actions"><button class="btn sm primary" type="button" data-cmp="save-shared">${esc(t('cmpSharedSave'))}</button>
      <a class="btn sm" href="${routeHref('compare')}">${esc(t('cmpSharedMine'))}</a></div></div>` : '',
    missing > 0 ? `<div class="notice">${icon('info')}<span>${esc(t('cmpSharedMissing', missing))}</span></div>` : '',
    n < 2 ? `<div class="notice">${icon('info')}<span>${esc(t('cmpOneNote'))}</span></div>` : '',
    state.cmp.diffOnly && n >= 2 && !body ? `<div class="notice">${icon('info')}<span>${esc(t('cmpAllSame'))}</span></div>` : '',
    state.cmp.diffOnly && hidden ? `<p class="panel-meta cmp-hidden-note">${esc(t('cmpDiffHidden', hidden))}</p>` : '',
  ].join('');

  box.innerHTML = `${top}${notes}
    <div class="cmp-scroll" tabindex="0" role="region" aria-label="${esc(t('cmpScrollAria'))}">
      <table class="cmp-table ${expandClasses}" style="--n:${n}">
        <colgroup><col class="cmp-col-label">${rows.map(() => '<col>').join('')}</colgroup>
        <thead><tr><th scope="col" class="cmp-corner">${esc(t('cmpCorner'))}</th>${rows.map(cmpHeadHtml).join('')}</tr></thead>
        ${body}
      </table>
    </div>`;
  cmpRestore(box, keep, focusKey);
}

/** On wide screens the table takes exactly the space under the heading, so the page itself never has to scroll
 * (the sticky column headers live inside the table's own scroll area and would leave the screen otherwise). */
function cmpFit() {
  const scroller = document.querySelector('#viewCompare .cmp-scroll');
  if (!scroller) return;
  if (!window.matchMedia('(min-width: 861px)').matches) { scroller.style.maxHeight = ''; return; }
  const top = scroller.getBoundingClientRect().top + window.scrollY;
  const below = parseFloat(getComputedStyle(el('layout')).paddingBottom) || 0;
  scroller.style.maxHeight = `${Math.max(260, Math.floor(window.innerHeight - top - below - 8))}px`;
}

/** Put scroll position and focus back after a re-render, and flag the long texts that are cut off. */
function cmpRestore(box, keep, focusKey) {
  const scroller = box.querySelector('.cmp-scroll');
  if (scroller && keep) { scroller.scrollLeft = keep.left; scroller.scrollTop = keep.top; }
  cmpFit();
  box.querySelectorAll('.cmp-clamp').forEach((c) => c.classList.toggle('is-clipped', c.scrollHeight > c.clientHeight + 2));
  if (!focusKey) return;
  const target = [...box.querySelectorAll('[data-cmp-focus]')].find((n) => n.dataset.cmpFocus === focusKey) || box.querySelector('h1');
  target?.focus({ preventScroll: true });
}

/** "Save to my comparison" on a shared link: the shared formations become the visitor's own picks. */
function saveSharedCompare() {
  const rows = cmpRows(state.cmpShared?.ids || []);
  if (!rows.length) return;
  const ids = rows.map((r) => r.id);
  const own = cmpIds();
  const same = own.length === ids.length && ids.every((id) => own.includes(id));
  if (own.length && !same && !window.confirm(t('cmpSharedReplaceConfirm'))) return;
  state.cmp.ids = ids;
  state.cmp.eventId = state.eventId;
  saveCompare();
  state.cmpShared = null;
  syncCompareUi();
  toast(t('cmpSharedSaved', ids.length));
  go(routeHref('compare'));
}

/* ---------------------------------------------------------------- events */

function bindCompare() {
  window.addEventListener('resize', debounce(() => { if (state.tab === 'compare') cmpFit(); }, 120));
  // Checkboxes (cards, shortlist rows) and the "differences only" switch.
  document.addEventListener('change', (e) => {
    const cb = e.target.closest?.('input[data-cmp-id]');
    if (cb) {
      toggleCompare(cb.dataset.cmpId, cb.checked);
      cb.checked = cmpHas(cb.dataset.cmpId); // limit reached: snap back
      return;
    }
    const diff = e.target.closest?.('input[data-cmp-diff]');
    if (diff) { state.cmp.diffOnly = diff.checked; renderCompare(); }
  });

  el('cmpTray').addEventListener('click', (e) => {
    const rm = e.target.closest('[data-cmp-remove]');
    if (rm) {
      toggleCompare(rm.dataset.cmpRemove, false);
      // The tray was rebuilt: keep keyboard users inside it, or on the page when it closed.
      const next = el('cmpTray').querySelector('[data-cmp-remove], [data-cmp="open"]');
      if (next) next.focus(); else el('main').focus({ preventScroll: true });
      return;
    }
    const act = e.target.closest('[data-cmp]')?.dataset.cmp;
    if (act === 'open') go(routeHref('compare'));
    else if (act === 'clear') { clearCompare(); el('main').focus({ preventScroll: true }); }
  });

  el('viewCompare').addEventListener('click', (e) => {
    const th = e.target.closest('.cmp-col');
    const act = e.target.closest('[data-cmp-act]')?.dataset.cmpAct;
    if (act && th) {
      const id = th.dataset.id;
      if (act === 'mark') toggleMark(id);
      else if (act === 'open') { go(routeHref('all')); selectFormation(id); }
      else if (act === 'remove') {
        const ids = cmpViewIds();
        const left = ids.filter((x) => x !== id);
        const next = left[Math.min(ids.indexOf(id), left.length - 1)];
        cmpFocusPending = next ? `remove:${next}` : 'clear';
        if (state.cmpShared) {
          // Editing a shared comparison only changes this view (and its link), never the visitor's own picks.
          state.cmpShared = left.length ? { ...state.cmpShared, ids: left } : null;
          syncUrl();
          renderCompare();
        } else toggleCompare(id, false);
      }
      return;
    }
    const btn = e.target.closest('[data-cmp]');
    if (!btn) return;
    if (btn.dataset.cmp === 'clear') { cmpFocusPending = 'heading'; clearCompare(); }
    else if (btn.dataset.cmp === 'copylink') copyLink(compareShareHref(state.eventId, cmpRows(cmpViewIds()).map((r) => r.id)));
    else if (btn.dataset.cmp === 'save-shared') saveSharedCompare();
    else if (btn.dataset.cmp === 'expand') {
      const row = btn.dataset.row;
      state.cmp.expand[row] = !state.cmp.expand[row];
      renderCompare();
    }
  });
}
