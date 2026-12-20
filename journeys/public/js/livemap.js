// The live map as a page of the site: the map (the same one shown beside Departures) fills the page, with the
// site's own panel over it. Tapping a train opens its page (live times, coaches) from the departures of its next
// stop; tapping a station opens its departures.
import { state } from './state.js';
import { service } from './timetable.js';
import { esc, wallNow } from './util.js';

let el = null;
let frame = null;
let ready = false;
let focus = null; // { key, hc }: one train to show and follow, or null for every train
const theme = () => (document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light');

function counts() {
  const out = el?.querySelector('[data-lm-count]');
  if (!out) return;
  fetch('/api/status', { cache: 'no-store' }).then((r) => (r.ok ? r.json() : null)).then((s) => {
    const n = s?.tracker?.placed;
    const down = s?.feed?.state === 'error';
    out.textContent = down ? 'Live positions are unavailable at the moment.' : Number.isFinite(n) ? `${n.toLocaleString('en-GB')} trains on the map now, from Network Rail signalling.` : '';
  }).catch(() => {});
}

/** The live map page; with a train (uid@date), only that train, centred on it. */
export function openLiveMap(train = null) {
  focus = train;
  document.documentElement.classList.add('live-map');
  if (!el) {
    el = document.createElement('section');
    el.className = 'lm-page';
    el.setAttribute('aria-label', 'Live map');
    el.innerHTML = `<iframe class="lm-frame" title="Trakz live map" src="/map/?embed=1&theme=${theme()}#map"></iframe>
      <div class="lm-panel">
        <h1 class="lm-h">Live map</h1>
        <p class="lm-sub" data-lm-count></p>
        <p class="lm-hint">Tap a train for its live times and coaches, or a station for its departures.</p>
        <p class="lm-msg" data-lm-msg hidden></p>
        <button type="button" class="bd-btn lm-all" data-lm-all hidden>Show every train</button>
      </div>`;
    document.body.append(el);
    frame = el.querySelector('iframe');
    el.querySelector('[data-lm-all]').onclick = () => { location.hash = '#map'; };
  }
  el.hidden = false;
  el.querySelector('[data-lm-all]').hidden = !focus;
  el.querySelector('.lm-hint').textContent = focus ? 'Only this train is shown. Tap it for its live times and coaches.' : 'Tap a train for its live times and coaches, or a station for its departures.';
  send();
  fit();
  counts();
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
  if (el) el.hidden = true;
}

/** Tell the map what to show: one train, or every train. */
function send() {
  if (!ready || !frame) return;
  frame.contentWindow?.postMessage(focus ? { trakz: 'train', key: focus, hc: null, crs: null } : { trakz: 'board', crs: null, keys: null }, location.origin);
}
const say = (t) => { const m = el?.querySelector('[data-lm-msg]'); if (m) { m.textContent = t; m.hidden = !t; } };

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
  location.hash = next ? `#board/${next.crs}/dep/${encodeURIComponent(key)}` : `#board/${calls.at(-1).crs}/arr/${encodeURIComponent(key)}`;
}

addEventListener('message', (e) => {
  if (e.origin !== location.origin || !frame || e.source !== frame.contentWindow) return;
  const m = e.data || {};
  if (m.trakz === 'ready') { ready = true; send(); return; }
  if (m.trakz === 'station' && typeof m.crs === 'string' && state.stationByCrs.has(m.crs)) location.hash = `#board/${m.crs}`;
  else if (m.trakz === 'train') openTrain(m.key);
  else if (m.trakz === 'open' && typeof m.href === 'string' && m.href.startsWith(`${location.origin}/`)) location.href = m.href;
});
// The map's background follows light / dark here
new MutationObserver(() => frame?.contentWindow?.postMessage({ trakz: 'theme', theme: theme() }, location.origin))
  .observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
