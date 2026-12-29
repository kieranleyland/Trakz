// Trakz Journeys: a standalone UK journey planner. Trains and live times come from Trakz.
import { isStop, ensurePlace } from './places.js';
import { state, on, TRAKZ } from './state.js';
import { getJSON, storage, slideMark } from './util.js';
import { slideDetails } from './util.js';
import { openRoute, setPage, modeBtn } from './route.js';
import { openBoard, closeBoard, boardView } from './board.js';
import { openLiveMap, closeLiveMap } from './livemap.js';
import { watchCredits, fitMaps } from './credits.js';
import { applyDesign, currentDesign, openDesigns, setMode, currentMode } from './designs.js';

slideDetails();

// Light / dark chosen on Trakz's live map comes across in the link (?mode=)
{
  const q = new URLSearchParams(location.search);
  const m = q.get('mode');
  if (/^(auto|light|dark)$/.test(m || '')) {
    try { localStorage.setItem('trakz.mode', JSON.stringify(m)); } catch { /* unavailable */ }
    q.delete('mode');
    history.replaceState(null, '', `${location.pathname}${q.size ? `?${q}` : ''}${location.hash}`);
  }
}
applyDesign(currentDesign().id);

// Pull to refresh in the Android app: not while a finger is on a map, a sheet or anything that scrolls itself
if (window.TrakzNative?.holdRefresh) {
  const scrolls = (el) => { for (let n = el; n && n !== document.body; n = n.parentElement) { if (n.matches?.('.maplibregl-map, .mapboxgl-map, [role="dialog"]') || (n.scrollHeight > n.clientHeight + 1 && /(auto|scroll)/.test(getComputedStyle(n).overflowY) && n.scrollTop > 0)) return true; } return false; };
  const hold = (on) => { try { window.TrakzNative.holdRefresh(on); } catch { /* old app */ } };
  // The live map updates itself, so it never needs pulling to reload
  document.addEventListener('touchstart', (e) => hold(document.documentElement.classList.contains('live-map') || scrolls(e.target)), { passive: true, capture: true });
  // A touch inside a map (its own frame) only reaches the map, which tells this page
  addEventListener('message', (e) => { if (e.origin === location.origin && e.data?.trakz === 'touch') hold(true); });
}
// Back in the Android app: close the page on top, then go to Home, and only then leave the app.
// Every page opened on top of another is a pushed history entry; each one carries its depth.
{
  const depth = () => history.state?.trakzDepth || 0;
  const push = history.pushState.bind(history);
  const replace = history.replaceState.bind(history);
  const tag = (st, d) => (st && typeof st === 'object' ? { ...st, trakzDepth: d } : d ? { value: st, trakzDepth: d } : st);
  history.pushState = (st, t, u) => push(tag(st, depth() + 1), t, u);
  history.replaceState = (st, t, u) => replace(tag(st, depth()), t, u);
  window.trakzBack = () => {
    if (depth() > 0) { history.back(); return true; }
    const parts = location.hash.slice(1).split('?')[0].split('/');
    const kind = parts[0];
    // A train opened from a station's departures: back to that station's board, not Home
    if (kind === 'board' && parts.length > 3 && parts[3]) { location.replace(`#${parts.slice(0, 3).join('/')}`); return true; }
    if (kind && kind !== 'home') { location.replace('#home'); return true; }
    return false;
  };
}
// ...and goes back with links to Trakz
document.addEventListener('click', (e) => {
  const a = e.target.closest('a[href^="/map"], a[href^="https://trakz.pages.dev/map"]');
  if (!a) return;
  const u = new URL(a.href);
  u.searchParams.set('mode', ['lists', 'daylight'].includes(document.documentElement.dataset.design) ? currentMode() : document.documentElement.dataset.theme);
  a.href = u.toString();
}, true);
document.addEventListener('click', (e) => {
  if (e.target.closest('[data-act="designs"]')) openDesigns();
  const m = e.target.closest('[data-act="mode"]');
  if (m) setMode(m.dataset.to);
});
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') document.getElementById('designs').hidden = true; });
const designParam = new URLSearchParams(location.search).get('design');
if (designParam) applyDesign(designParam);

const body = document.getElementById('page-body');
const banner = document.getElementById('banner');

let toastTimer = 0;
on('toast', (text) => {
  banner.textContent = text;
  banner.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (banner.hidden = true), Math.max(3500, String(text).length * 60));
});
// Trains and stations open in Trakz (live positions, departures)
on('open-service', ({ uid, date }) => { location.hash = `#map/${encodeURIComponent(uid)}/${date}`; });
on('select-station', ({ crs }) => { location.hash = `#board/${crs}`; });
on('back', () => show());
on('close-panel', () => {});

let opened = false;
// Inside the Android app (version 2 on): the app draws the menu and shows Departures natively
const NATIVE = (() => { try { return !!window.TrakzNative?.nativeTabs?.(); } catch { return false; } })();
// From version 95 the app draws Departures and Arrivals from this page too, as it does the others
const PAGES = (() => { try { return !!window.TrakzNative?.boardPages?.(); } catch { return false; } })();
if (NATIVE) document.documentElement.classList.add('native-tabs');
// A link to one train (a train's other section): the app opens it on Departures. The page here stays on the journey,
// so Back finds it as it was and the link works again.
if (NATIVE && !PAGES) document.addEventListener('click', (e) => {
  const m = e.target.closest?.('a[href^="#board/"]')?.getAttribute('href').match(/^#board\/([A-Za-z]{3})\/dep\/([^/?]+)$/);
  if (!m) return;
  e.preventDefault();
  try { window.TrakzNative.page('board', `${m[1].toUpperCase()}@${decodeURIComponent(m[2])}`); } catch { /* older app */ }
});
/** The menu: the page you're on, and Departures and Arrivals at the station you last looked at. */
function mark(page, view = null) {
  document.documentElement.classList.toggle('on-plan', page === 'search');
  const last = storage.get('trakz.boardCrs', null);
  const m = /^#board\/([^/?]+)/.exec(location.hash);
  const at = m ? m[1] : last ? encodeURIComponent(last) : '';
  const was = document.querySelector('.db-tabbar a.on');
  document.querySelectorAll('.db-tabbar [data-page]').forEach((x) => {
    x.classList.toggle('on', x.dataset.page === page && (!view || x.dataset.view === view));
    if (x.dataset.view) x.setAttribute('href', at ? `#board/${at}/${x.dataset.view}` : `#board//${x.dataset.view}`);
  });
  if (!NATIVE) slideMark(was, document.querySelector('.db-tabbar a.on'));
}
function show() {
  const [kind, a, b, c] = location.hash.slice(1).split('?')[0].split('/');
  if (NATIVE) {
    try {
      const crs = kind === 'map' && a && /^\d{4}-\d{2}-\d{2}$/.test(b || '') ? `${decodeURIComponent(a)}@${b}` : kind === 'route' && a && b ? `${decodeURIComponent(a)}/${decodeURIComponent(b)}` : /^[A-Za-z]{3}$/.test(a || '') ? a.toUpperCase() : '';
      // A train's page: the app opens it by its departure time here
      const at = kind === 'board' && c && window.trakzOpenAt?.key === decodeURIComponent(c) ? `@${window.trakzOpenAt.at}` : '';
      if (PAGES && kind === 'board') window.TrakzNative.page('boards', b === 'arr' || b === 'dep' ? b : boardView());
      else window.TrakzNative.page(kind === 'board' ? (b === 'arr' ? 'board-web' : 'board') : (kind || 'home'), crs + at);
    } catch { /* older app */ }
  }
  const ok = (c) => {
    if (!c) return undefined;
    let code = c;
    try { code = decodeURIComponent(c); } catch { /* keep as is */ }
    if (isStop(code)) return ensurePlace(code) ? code : undefined;
    return state.stationByCrs.has(code.toUpperCase()) ? code.toUpperCase() : undefined;
  };
  if (kind === 'map') {
    mark('map');
    closeBoard();
    let uid = a || '';
    try { uid = decodeURIComponent(uid); } catch { /* keep as is */ }
    openLiveMap(uid && /^\d{4}-\d{2}-\d{2}$/.test(b || '') ? `${uid}@${b}` : null);
    return;
  }
  closeLiveMap();
  const page = kind === 'settings' ? 'settings' : kind === 'trips' ? 'trips' : kind === 'board' ? 'board' : !kind || kind === 'home' ? 'home' : 'search';
  mark(page, page === 'board' ? (b === 'arr' || b === 'dep' ? b : boardView()) : null);
  if (page === 'board') {
    setPage('board');
    if (!opened) { openRoute(body, {}); opened = true; }
    let code = a || '';
    try { code = decodeURIComponent(code); } catch { /* keep as is */ }
    openBoard(body, isStop(code) ? (ensurePlace(code) ? code : null) : code.toUpperCase() || null, b, c);
    return;
  }
  closeBoard();
  if (!opened || (kind === 'route' && a)) { openRoute(body, kind === 'route' ? { from: ok(a), to: ok(b) } : {}); opened = true; }
  setPage(page);
}

async function start() {
  try {
    state.stations = await getJSON('/data/stations.json');
  } catch {
    body.innerHTML = '<p class="jp-empty">Couldn\'t load the station list. Check your connection and reload.</p>';
    return;
  }
  state.stationByCrs = new Map(state.stations.map((s) => [s.c, s]));
  // Opened straight at a page (a link, a notification): the browser's back goes to the page it belongs to, as if you had come that way
  if (!NATIVE && history.length <= 1 && !history.state) {
    const here = location.hash;
    const [kind, crs, view, key] = here.slice(1).split('/');
    if (kind && kind !== 'home' && kind !== 'shared') {
      history.replaceState(null, '', '#home');
      if (kind === 'board' && key) history.pushState(null, '', `#board/${crs}/${view}`);
      history.pushState(null, '', here);
    }
  }
  show();
  window.addEventListener('hashchange', show);
}
start();
// Notifications for saved journeys need a service worker on phones (it caches nothing)
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});

// Light / dark switch in the header (wide screens), right of Live map
const tabMode = () => { const el = document.getElementById('tabmode'); if (el) el.innerHTML = modeBtn(); };
tabMode();
window.addEventListener('themechange', tabMode);

watchCredits();
fitMaps();
