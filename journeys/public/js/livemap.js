// The live map as a page of the site: the map (the same one shown beside Departures) fills the page, with the
// site's own panel over it. Tapping a train opens its page (live times, coaches) from the departures of its next
// stop; tapping a station opens its departures.
import { state, emit } from './state.js';
import { service } from './timetable.js';
import { esc, wallNow, operatorName } from './util.js';
import { segFor } from './route.js';
import { isLoco } from './fleet.js';

const CAR_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="5" width="18" height="12" rx="3" fill="none" stroke="currentColor" stroke-width="2"/><path d="M3 11h18M8 5v6M16 5v6" stroke="currentColor" stroke-width="2"/><circle cx="8" cy="19.5" r="1.5" fill="currentColor"/><circle cx="16" cy="19.5" r="1.5" fill="currentColor"/></svg>';
/** Coaches the train has now, from the units allocated to it (nothing when that isn't published). */
async function coachesNow(key) {
  const got = await fetch(`/api/consist?keys=${encodeURIComponent(key)}`).then((r) => (r.ok ? r.json() : {})).catch(() => ({}));
  const seg = segFor(got?.[key], wallNow());
  return seg ? seg.u.reduce((m, u) => m + (isLoco(u) ? 0 : u[2] || 0), 0) : 0;
}

let el = null;
let frame = null;
let ready = false;
let focus = null; // { key, hc }: one train to show and follow, or null for every train
const theme = () => (document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light');

/** The live map page; with a train (uid@date), only that train, centred on it. */
export function openLiveMap(train = null) {
  focus = train;
  document.documentElement.classList.add('live-map');
  if (!el) {
    el = document.createElement('section');
    el.className = 'lm-page';
    el.setAttribute('aria-label', 'Live map');
    // The page's top bar as every other page (back, title), then the map
    el.innerHTML = `<header class="db-head lm-head"><a class="db-iconbtn pg-home" href="#home" aria-label="Back to home"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 6l-6 6 6 6"/></svg></a>
        <div class="db-titles"><h2>Live map</h2></div>
        <button type="button" class="bd-btn lm-all" data-lm-all hidden>Show every train</button></header>
      <div class="lm-body"><iframe class="lm-frame" title="Trakz live map" src="/map/?embed=1&theme=${theme()}#map"></iframe>
      <div class="lm-card" data-lm-card hidden></div></div>`;
    document.body.append(el);
    frame = el.querySelector('iframe');
    el.querySelector('[data-lm-all]').onclick = () => { location.hash = '#map'; };
  }
  el.hidden = false;
  el.querySelector('[data-lm-all]').hidden = !focus;
  send();
  fit();
}
/** Between the site's menu and the screen edge: the menu is at the bottom on phones and at the top on wide screens. */
function fit() {
  if (!el || el.hidden) return;
  const bar = document.querySelector('.db-tabbar')?.getBoundingClientRect();
  const top = bar && bar.top < innerHeight / 2;
  el.style.top = top ? `${bar.bottom}px` : '0px';
  el.style.bottom = !top && bar ? `${innerHeight - bar.top}px` : '0px';
}
addEventListener('resize', fit);

export function closeLiveMap() {
  document.documentElement.classList.remove('live-map');
  hideCard();
  if (el) el.hidden = true;
}

/** Tell the map what to show: one train, or every train. */
function send() {
  if (!ready || !frame) return;
  frame.contentWindow?.postMessage(focus ? { trakz: 'train', key: focus, hc: null, crs: null } : { trakz: 'board', crs: null, keys: null }, location.origin);
}
const say = (t) => { if (t) emit('toast', t); };

/** A train on the map: its page from the departures of the stop it calls at next (or where it ended). */
async function openTrain(key) {
  const [uid, date] = String(key || '').split('@');
  if (!uid || !date) { say('This train isn\'t linked to a timetable yet, so its page can\'t be shown.'); return; }
  say('Opening the train…');
  const svc = await service(uid, date).catch(() => null);
  const calls = (svc?.calls || []).filter((c) => !c.isPass && c.crs && state.stationByCrs.has(c.crs));
  if (!calls.length) { say('This train isn\'t in the timetable, so its page can\'t be shown.'); return; }
  const now = wallNow() - 5 * 60_000;
  const next = calls.slice(0, -1).find((c) => (c.depW ?? c.arrW ?? 0) >= now);
  say('');
  const t = next ? (next.depW ?? next.arrW) : calls.at(-1).arrW;
  if (t) window.trakzOpenAt = { key, at: new Date(t).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/London' }) };
  location.hash = next ? `#board/${next.crs}/dep/${encodeURIComponent(key)}` : `#board/${calls.at(-1).crs}/arr/${encodeURIComponent(key)}`;
}

/** A train tapped on the map: a card above the menu with where it's going, how it's running and its next stop. */
let cardFor = null;
function hideCard() { cardFor = null; const c = el?.querySelector('[data-lm-card]'); if (c) c.hidden = true; }
async function showCard(m) {
  const c = el?.querySelector('[data-lm-card]');
  if (!c) return;
  const key = typeof m.key === 'string' ? m.key : null;
  cardFor = key || m.hc;
  const late = Number.isFinite(m.late) ? m.late : null;
  const chip = m.cancelled ? ['Cancelled', 'bad'] : late == null ? null : late >= 10 ? [`${late} min late`, 'bad'] : late >= 2 ? [`${late} min late`, 'warn']
    : late < 0 ? [`${-late} min early`, 'ok'] : ['On time', 'ok'];
  const draw = (sub, next, cars = 0) => {
    c.innerHTML = `<div class="lm-ct"><b>${esc(m.title || m.hc || 'Train')}</b>${cars ? `<span class="bd-cars" title="${cars} coaches" aria-label="${cars} coaches">${cars}${CAR_ICON}</span>` : ''}${chip ? `<span class="lm-chip ${chip[1]}">${chip[0]}</span>` : ''}</div>
      ${sub ? `<p class="lm-cs">${esc(sub)}</p>` : ''}${next ? `<p class="lm-cn">${next}</p>` : ''}
      <div class="lm-cb">${key ? '<button type="button" class="bd-btn primary" data-lm-open>Times and coaches</button><button type="button" class="bd-btn" data-lm-follow>Follow</button>' : ''}</div>`;
    c.querySelector('[data-lm-open]')?.addEventListener('click', () => openTrain(key));
    c.querySelector('[data-lm-follow]')?.addEventListener('click', () => frame?.contentWindow?.postMessage({ trakz: 'follow', key }, location.origin));
    c.hidden = false;
  };
  const near = m.near ? `Near ${m.near}` : '';
  draw(near, '');
  if (!key) return;
  const [uid, date] = key.split('@');
  const [svc, cars] = await Promise.all([service(uid, date).catch(() => null), coachesNow(key)]);
  if (cardFor !== key) return;
  if (!svc) { draw(near, '', cars); return; }
  const calls = (svc.calls || []).filter((x) => !x.isPass && x.crs);
  const now = wallNow() - (late > 0 ? late : 0) * 60_000;
  const next = calls.find((x) => (x.arrW ?? x.depW ?? 0) >= now);
  const hm = (w) => new Date(w).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/London' });
  const nw = next && (next.arrW ?? next.depW);
  draw([operatorName(svc.atoc), near].filter(Boolean).join(' · '),
    next ? `Next: <b>${esc(next.name)}</b>${nw ? ` ${hm(nw)}` : ''}${next.plat ? ` · Pl. ${esc(next.plat)}` : ''}` : '', cars);
}

addEventListener('message', (e) => {
  if (e.origin !== location.origin || !frame || e.source !== frame.contentWindow) return;
  const m = e.data || {};
  if (m.trakz === 'ready') { ready = true; send(); return; }
  if (m.trakz === 'station' && typeof m.crs === 'string' && state.stationByCrs.has(m.crs)) location.hash = `#board/${m.crs}`;
  else if (m.trakz === 'train') showCard(m);
  else if (m.trakz === 'close') hideCard();
  else if (m.trakz === 'open' && typeof m.href === 'string' && m.href.startsWith(`${location.origin}/`)) location.href = m.href;
});
// The map's background follows light / dark here
new MutationObserver(() => frame?.contentWindow?.postMessage({ trakz: 'theme', theme: theme() }, location.origin))
  .observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
