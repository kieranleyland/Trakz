// Trakz front end: wires map, live feed, search, station board and train panel together.
import { state, on, emit } from './state.js';
import { $, esc, getJSON, storage, CLASSES, CLASS_ORDER, wallNow, km, PUNCTUALITY, punctualityOf, classLabel } from './util.js';
import { service } from './timetable.js';
import { initMap, refreshStations, refreshTrains, showTrail, flyTo, setStyle, STYLES, trainScreenPos, OVERLAYS, setOverlay, isOverlayOn, SIGNAL_TYPES, getMap } from './map.js';
import { connectLive, socketOpen } from './live.js';
import { initSearch, resetSearchIndex } from './search.js';
import { openBoard, closeBoard, boardTrainsChanged } from './board.js';
import { openTrain, closeTrain, trainChanged } from './train.js';
import { openRoute, closeRoute } from './route.js';

const cfg = window.TRAKZ_CONFIG || {};
const panel = $('#panel');
const mapBody = $('#panel-body'); // side card / bottom sheet over the map
const pageBody = $('#page-body'); // everything else is a page of its own
let body = pageBody; // where the current view renders

// ---------- Bottom sheet (mobile) ----------
const SHEETS = ['sheet-peek', 'sheet-half', 'sheet-full'];
function setSheet(name) {
  panel.classList.remove(...SHEETS);
  panel.classList.add(name);
  $('#handle').setAttribute('aria-expanded', String(name !== 'sheet-peek'));
}
(() => {
  const handle = $('#handle');
  let startY = null;
  handle.addEventListener('pointerdown', (e) => { startY = e.clientY; handle.setPointerCapture(e.pointerId); });
  handle.addEventListener('pointerup', (e) => {
    if (startY === null) return;
    const dy = e.clientY - startY;
    startY = null;
    const i = SHEETS.findIndex((c) => panel.classList.contains(c));
    if (Math.abs(dy) < 10) setSheet(i === 0 ? 'sheet-half' : i === 1 ? 'sheet-full' : 'sheet-half');
    else setSheet(SHEETS[Math.max(0, Math.min(2, i + (dy < 0 ? 1 : -1)))]);
  });
})();

// ---------- Navigation ----------
function setTabs(view) {
  const t = view.type;
  const tab = t === 'start' ? 'start' : t === 'station' || t === 'stations' ? 'stations' : t === 'route' ? 'route'
    : t === 'home' || view.onMap ? 'map' : view.fromRoute ? 'route' : view.fromStation ? 'stations' : null;
  document.querySelectorAll('[data-tab]').forEach((a) => {
    if (a.dataset.tab === tab && !a.classList.contains('brand')) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  });
}
const onMapView = () => state.view.type === 'home' || (state.view.type === 'train' && state.view.onMap);
const phone = matchMedia('(max-width: 720px)');
function openSearch() {
  if (phone.matches) document.body.classList.add('searching');
  $('#search input').focus();
}
const closeSearch = () => document.body.classList.remove('searching');
$('#search input').addEventListener('blur', () => setTimeout(() => {
  if (document.activeElement !== $('#search input')) closeSearch();
}, 200));
$('.search-open').onclick = openSearch;
$('.search-close').onclick = () => { $('#search input').value = ''; closeSearch(); };
function locate() {
  if (!navigator.geolocation) { emit('toast', "This device can't share its location."); return; }
  emit('toast', 'Finding stations near you…');
  navigator.geolocation.getCurrentPosition((pos) => {
    state.here = { la: pos.coords.latitude, lo: pos.coords.longitude };
    if (state.view.type === 'stations') renderStationList();
    else routeTo({ type: 'stations' });
  }, () => {
    emit('toast', "Couldn't get your location. Check that location access is allowed for this site.");
  }, { enableHighAccuracy: false, timeout: 10_000, maximumAge: 120_000 });
}
document.querySelectorAll('a[data-tab]').forEach((a) => (a.onclick = (e) => {
  e.preventDefault();
  const tab = a.dataset.tab;
  if (tab === 'map') { if (state.view.type !== 'home') routeTo({ type: 'home' }); else setSheet('sheet-peek'); }
  else if (tab === 'stations' && state.view.type === 'station') routeTo({ type: 'stations' });
  else if (tab === 'route' && state.view.type === 'route') return;
  else routeTo({ type: tab });
}));
function setSignals(on) {
  setOverlay('signals', on);
  $('[data-tool="signals"]').setAttribute('aria-pressed', String(on));
  const box = mapBody.querySelector('[data-overlay="signals"]');
  if (box) box.checked = on;
  if (on && (getMap()?.getZoom() ?? 0) < 12) emit('toast', 'Zoom in to see signals');
}
$('[data-tool="signals"]').onclick = () => setSignals(!isOverlayOn('signals'));
$('[data-tool="layers"]').onclick = () => {
  if (state.view.type !== 'home') routeTo({ type: 'home' });
  const d = mapBody.querySelector('.settings');
  if (d) { d.open = true; storage.set('trakz.settingsOpen', true); d.scrollIntoView({ behavior: 'smooth', block: 'start' }); }
  setSheet('sheet-full');
};

function renderStationList() {
  const item = (st, note) => `<li><button data-crs="${esc(st.c)}"><b>${esc(st.n)}</b>${note ? `<small>${esc(note)}</small>` : ''}<span class="crs">${esc(st.c)}</span></button></li>`;
  const byCrs = (c) => state.stationByCrs.get(c);
  let html;
  {
    const here = state.here;
    const near = here ? state.stations.filter((st) => st.la != null)
      .map((st) => [st, km(here, st)]).sort((a, b) => a[1] - b[1]).slice(0, 8) : [];
    const recent = storage.get('trakz.recent', []).map(byCrs).filter(Boolean);
    html = `<header class="panel-top home"><div class="titles"><h2>Departures &amp; arrivals</h2>
      <p class="sub">Pick a station for live times, platforms and delays</p></div></header>
      <button class="big-search" data-act="find"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="M20 20l-4-4"/></svg>Search for a station</button>
      ${near.length ? `<h3 class="section">Near you</h3><ul class="st-list">${near.map(([st, d]) => item(st, d < 1 ? `${Math.round(d * 1000)} m` : `${d.toFixed(1)} km`)).join('')}</ul>`
        : '<div class="actions"><button class="btn" data-act="near">Find stations near me</button></div>'}
      ${recent.length ? `<h3 class="section">Recent</h3><ul class="st-list">${recent.map((st) => item(st)).join('')}</ul>` : ''}
      <div class="actions"><button class="btn" data-act="route">Plan a journey instead</button></div>`;
  }
  body.innerHTML = html;
  body.querySelectorAll('[data-crs]').forEach((b) => (b.onclick = () => emit('select-station', { crs: b.dataset.crs, fly: true })));
  body.querySelector('[data-act="find"]')?.addEventListener('click', openSearch);
  body.querySelector('[data-act="near"]')?.addEventListener('click', locate);
  body.querySelector('[data-act="route"]')?.addEventListener('click', () => routeTo({ type: 'route' }));
}

// ---------- Views ----------
// Pages: start, stations, station, route, service, train (from a board, the planner or search).
// The map section: home, and train with onMap (a train picked on the map).
const JOURNEYS = 'https://trakz-journeys.pages.dev/';
function routeTo(view, { push = true, fly = false } = {}) {
  // The journey planner is its own site now
  if (view.type === 'route') {
    location.href = `${JOURNEYS}#route${view.from && view.to ? `/${view.from}/${view.to}` : ''}`;
    return;
  }
  const prev = state.view;
  if (prev.type === 'station' && view.type !== 'station') closeBoard();
  if (prev.type === 'train' || prev.type === 'service') closeTrain();
  if (prev.type === 'route') closeRoute();
  if (view.type !== 'train' || !view.onMap) emit('follow', false);
  // Keep the station filter while looking at a train from that station's board
  if (view.type !== 'station' && (!view.fromStation || view.fromRoute)) state.callingFilter = null;
  state.view = view;
  const hash = view.type === 'station' ? `#station/${view.crs}`
    : view.type === 'train' ? (view.onMap ? `#map/train/${encodeURIComponent(view.id)}` : `#train/${encodeURIComponent(view.id)}`)
    : view.type === 'service' ? `#service/${view.uid}/${view.date}`
    : view.type === 'stations' ? '#stations' : view.type === 'route' ? (view.from && view.to ? `#route/${view.from}/${view.to}` : '#route')
    : view.type === 'home' ? '#map' : '#';
  if (push && location.hash !== hash) history.pushState(view, '', hash === '#' ? location.pathname : hash);

  closeSearch();
  setTabs(view);
  const onMap = view.type === 'home' || (view.type === 'train' && view.onMap);
  $('#page').hidden = onMap;
  $('#mapview').hidden = !onMap;
  document.body.classList.toggle('wide-page', view.type === 'station');
  if (onMap) requestAnimationFrame(() => getMap()?.resize());
  body = onMap ? mapBody : pageBody;
  if (onMap) pageBody.innerHTML = ''; else mapBody.innerHTML = '';
  if (view.type === 'start') {
    renderStart();
  } else if (view.type === 'home') {
    renderHome();
    setSheet('sheet-peek');
  } else if (view.type === 'stations') {
    renderStationList();
  } else if (view.type === 'route') {
    openRoute(body, { from: view.from, to: view.to });
  } else if (view.type === 'station') {
    openBoard(body, view.crs);
  } else if (view.type === 'train') {
    openTrain(body, { id: view.id, uid: view.uid, date: view.date });
    if (onMap) setSheet('sheet-half');
    const t = state.trains.get(view.id);
    if (t && fly && onMap && t.lat !== null) flyTo(t.lon, t.lat, 12);
  } else if (view.type === 'service') {
    openTrain(body, { uid: view.uid, date: view.date });
  }
  body.scrollTop = 0;
  refreshStations();
  refreshTrains();
  showTrail(null); // drawn when the train's full record arrives (train-full)
}

function routeFromHash(push = false) {
  const [kind, a, b] = location.hash.slice(1).split('/');
  if (kind === 'station' && state.stationByCrs.has(a)) routeTo({ type: 'station', crs: a }, { push, fly: true });
  else if (kind === 'train' && a) routeTo({ type: 'train', id: decodeURIComponent(a) }, { push });
  else if (kind === 'map' && a === 'train' && b) routeTo({ type: 'train', id: decodeURIComponent(b), onMap: true }, { push, fly: true });
  else if (kind === 'service' && a && b) routeTo({ type: 'service', uid: a, date: b }, { push });
  else if (kind === 'stations') routeTo({ type: kind }, { push });
  else if (kind === 'route') routeTo({ type: 'route', from: state.stationByCrs.has(a) ? a : null, to: state.stationByCrs.has(b) ? b : null }, { push });
  else if (kind === 'map') routeTo({ type: 'home' }, { push });
  else routeTo({ type: 'start' }, { push });
}
addEventListener('popstate', () => routeFromHash(false));

on('select-station', ({ crs, fly }) => routeTo({ type: 'station', crs }, { fly }));
on('select-train', ({ id, fly }) => {
  const fromStation = state.view.type === 'station' ? state.view.crs : state.view.fromStation;
  routeTo({ type: 'train', id, fromStation, onMap: onMapView() }, { fly });
});
on('open-service', async ({ uid, date, hc, startW, endW, from, fromRoute }) => {
  // Is this service on the map right now?
  let id = null;
  for (const t of state.trains.values()) {
    if (t.details?.uid === uid && t.details.runDate === date) { id = t.id; break; }
  }
  if (!id) {
    const now = wallNow();
    const running = now >= startW - 30 * 60_000 && now <= endW + 30 * 60_000;
    let cands = running ? [...state.trains.values()].filter((t) => t.descr === hc && !t.details?.uid && t.lat !== null) : [];
    if (cands.length) {
      // Headcodes are reused around the country: keep trains within 25 km of one of this service's stops
      const svc = await service(uid, date);
      const stops = (svc?.calls || []).map((c) => c.crs && state.stationByCrs.get(c.crs)).filter(Boolean);
      cands = cands.filter((t) => stops.some((st) => km(st, t) <= 25));
    }
    if (cands.length === 1) id = cands[0].id;
  }
  if (id) routeTo({ type: 'train', id, uid, date, fromStation: from, fromRoute, onMap: onMapView() }, { fly: true });
  else routeTo({ type: 'service', uid, date, fromStation: from, fromRoute });
});
on('close-panel', () => routeTo({ type: 'home' }));
on('back', () => {
  const v = state.view;
  if (v.type === 'station') routeTo({ type: 'stations' });
  else if (v.onMap) routeTo({ type: 'home' });
  else if (v.fromRoute) routeTo({ type: 'route' });
  else if (v.fromStation) routeTo({ type: 'station', crs: v.fromStation });
  else if (history.state && history.length > 1) history.back();
  else routeTo({ type: 'start' });
});
on('zoom-train', (id) => {
  // "Show on map" from a train page: open the map section on this train
  if (state.view.type === 'train' && !state.view.onMap) { routeTo({ ...state.view, onMap: true }, { fly: true }); return; }
  const p = trainScreenPos(id);
  if (p) flyTo(p[0], p[1], 13);
});
on('follow', (v) => {
  if (state.follow === v) return;
  if (v && state.view.type === 'train' && !state.view.onMap) routeTo({ ...state.view, onMap: true }, { fly: true });
  state.follow = v;
  if (v && state.view.type === 'train') {
    const p = trainScreenPos(state.view.id);
    if (p) flyTo(p[0], p[1], 13);
  }
  if (state.view.type === 'train') trainChanged(state.view.id);
});
on('filter-changed', () => refreshTrains());

// ---------- Live updates ----------
let homeTimer = 0;
on('trains', ({ snapshot, changed, removed }) => {
  // Only the trains that changed are sent to the map (a full rebuild only for a new snapshot)
  if (snapshot) refreshTrains();
  else refreshTrains(changed, removed);
  const v = state.view;
  if (v.type === 'train') {
    if (removed.includes(v.id) && !state.trains.has(v.id)) {
      // Train left the area (handed over / cancelled): fall back to its timetable if we have it
      trainChanged(v.id);
    } else if (changed.has(v.id)) {
      trainChanged(v.id);
    }
  } else if (v.type === 'station') {
    boardTrainsChanged();
  } else if (v.type === 'start' && Date.now() - homeTimer > 5000) {
    homeTimer = Date.now();
    const el = $('#start-live');
    if (el && liveCount()) el.textContent = liveCount();
  } else if (v.type === 'home' && Date.now() - homeTimer > 5000) {
    homeTimer = Date.now();
    renderHomeStats();
    renderNear();
  }
});
on('status', renderStatus);
on('socket', () => renderStatus(state.status));
let lastFull = null;
on('train-full', (full) => {
  lastFull = full;
  if (state.view.type === 'train' && state.view.id === full.id) showTrail(full);
});
on('map-ready', () => showTrail(state.view.type === 'train' && lastFull?.id === state.view.id ? lastFull : null));

function renderStatus(s) {
  const pill = $('#statuspill');
  let cls = 'warn';
  let text = 'Connecting…';
  if (!socketOpen()) { cls = 'err'; text = "Offline, retrying…"; }
  else if (s) {
    const silent = s.tracker.lastMessageAt ? (s.now - s.tracker.lastMessageAt) / 1000 : Infinity;
    if (s.feed.state === 'no-credentials') { cls = 'err'; text = 'Feed not configured'; }
    else if ((s.feed.state === 'connected' || s.feed.state === 'replay') && silent < 90) {
      cls = 'ok';
      const n = s.tracker.placed + (s.tracker.reportOnly || 0);
      text = `${n.toLocaleString()} live`;
    } else text = s.feed.state === 'connected' ? 'Waiting for data…' : "Live map reconnecting…";
  }
  pill.className = `statuspill ${cls}`;
  pill.innerHTML = `<i></i><span>${esc(text)}</span>`;
  pill.title = cls === 'ok' ? 'Live train positions from Network Rail' : text;
}

// ---------- Main page ----------
const ICONS = {
  map: '<path d="M3 6l6-3 6 3 6-3v15l-6 3-6-3-6 3z"/><path d="M9 3v15M15 6v15"/>',
  board: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M7 9h10M7 13h10M7 17h6"/>',
  route: '<circle cx="6" cy="19" r="2.5"/><circle cx="18" cy="5" r="2.5"/><path d="M8.5 19H15a3.5 3.5 0 0 0 0-7H9a3.5 3.5 0 0 1 0-7h6.5"/>',
};
function liveCount() {
  const s = state.status;
  if (!s) return '';
  const n = s.tracker.placed + (s.tracker.reportOnly || 0);
  return `${n.toLocaleString()} trains live now`;
}
function renderStart() {
  const recent = storage.get('trakz.recent', []).map((c) => state.stationByCrs.get(c)).filter(Boolean).slice(0, 5);
  const last = storage.get('trakz.route', {});
  const lf = state.stationByCrs.get(last.from);
  const lt = state.stationByCrs.get(last.to);
  const card = (go, icon, title, text) => `<button class="start-card" data-go="${go}">
      <span class="start-icon ${icon}"><svg viewBox="0 0 24 24" aria-hidden="true">${ICONS[icon]}</svg></span>
      <span class="start-text"><b>${title}</b><small>${text}</small></span>
      <span class="start-go" aria-hidden="true">›</span>
    </button>`;
  body.innerHTML = `
    <section class="hero">
      <p class="hero-kicker"><i class="livedot"></i><span id="start-live">${esc(liveCount() || 'Live trains across Great Britain')}</span></p>
      <h1>Live UK trains, departures and journeys</h1>
      <button class="big-search" data-act="find"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="M20 20l-4-4"/></svg>Search a station, headcode or unit</button>
    </section>
    <div class="start-cards">
      ${card('stations', 'board', 'Departures &amp; arrivals', 'Live boards for any station: times, platforms, delays and reasons')}
      ${card('route', 'route', 'Journey planner ↗', 'Trakz Journeys: trains, changes and Tube links, with live times')}
      ${card('home', 'map', 'Live map', 'Every train moving across Great Britain, from Network Rail signalling')}
    </div>
    ${recent.length || (lf && lt) ? `<h3 class="section">Pick up where you left off</h3>
    <div class="start-quick">
      ${lf && lt ? `<button class="chip" data-route="${esc(lf.c)}/${esc(lt.c)}"><b>${esc(lf.n)} → ${esc(lt.n)}</b></button>` : ''}
      ${recent.map((st) => `<button class="chip" data-crs="${esc(st.c)}">${esc(st.n)}</button>`).join('')}
    </div>` : ''}
    <p class="fineprint">Data: Network Rail Open Data and National Rail Darwin, Open Government Licence v3.0. Map © Mapbox © OpenStreetMap.</p>`;
  body.querySelector('[data-act="find"]').onclick = openSearch;
  body.querySelectorAll('[data-go]').forEach((b) => (b.onclick = () => routeTo({ type: b.dataset.go })));
  body.querySelectorAll('[data-crs]').forEach((b) => (b.onclick = () => emit('select-station', { crs: b.dataset.crs, fly: true })));
  body.querySelectorAll('[data-route]').forEach((b) => (b.onclick = () => {
    const [from, to] = b.dataset.route.split('/');
    routeTo({ type: 'route', from, to });
  }));
}

// ---------- Home ----------
function renderHome() {
  const styleKey = storage.get('trakz.style', matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'streets');
  body.innerHTML = `
    <header class="panel-top home">
      <div class="titles">
        <h2>Live map</h2>
        <p class="sub" id="home-stats">Live positions from Network Rail signalling</p>
      </div>
    </header>
    <h3 class="section near-title" id="near-title" hidden></h3>
    <ul class="near-list" id="near-list"></ul>
    <p class="map-hint">Tap a train for its details, or a station for its departures.</p>
    <details class="more settings" ${storage.get('trakz.settingsOpen', false) ? 'open' : ''}>
    <summary>Map settings</summary>
    <h3 class="section">Map style</h3>
    <div class="seg styles">${Object.entries(STYLES).map(([k, v]) => `<button data-style="${k}" aria-pressed="${k === styleKey}">${v.label}</button>`).join('')}</div>
    <h3 class="section">Map layers</h3>
    ${Object.entries(OVERLAYS).map(([k, o]) => `<label class="switch"><input type="checkbox" data-overlay="${k}" ${isOverlayOn(k) ? 'checked' : ''}><span>${esc(o.label)}${o.hint ? `<small class="muted">${esc(o.hint)}</small>` : ''}</span></label>`).join('')}
    <div class="legend">${Object.values(SIGNAL_TYPES).map((v) => `<span><i style="background:${v.color}"></i>${esc(v.label)}</span>`).join('')}</div>
    <h3 class="section">Train colours</h3>
    <div class="legend trains">${Object.values(PUNCTUALITY).map((v) => `<span><i style="background:${v.color}"></i>${esc(v.label)}</span>`).join('')}</div>
    <h3 class="section">Show trains</h3>
    <div class="chips">${CLASS_ORDER.map((c) => [c, CLASSES[c]]).map(([c, v]) => `<button class="chip" data-class="${c}" aria-pressed="${state.classes.has(c)}">${esc(v.label)}</button>`).join('')}</div>
    <label class="switch"><input type="checkbox" id="approx" ${state.showApprox ? 'checked' : ''}> Include trains with an approximate position</label>
    </details>
    <p class="fineprint">Data: Network Rail Open Data (signalling, train movements, timetable), Open Government Licence v3.0. Map © Mapbox © OpenStreetMap. Signals © OpenStreetMap contributors (ODbL).</p>`;
  body.querySelector('.settings').ontoggle = (e) => storage.set('trakz.settingsOpen', e.target.open);
  renderNear();
  renderHomeStats();
  body.querySelectorAll('[data-style]').forEach((b) => (b.onclick = () => {
    setStyle(b.dataset.style);
    body.querySelectorAll('[data-style]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
  }));
  body.querySelectorAll('[data-overlay]').forEach((c) => (c.onchange = () => {
    setOverlay(c.dataset.overlay, c.checked);
    if (c.dataset.overlay === 'signals') $('[data-tool="signals"]').setAttribute('aria-pressed', String(c.checked));
  }));
  body.querySelectorAll('[data-class]').forEach((b) => (b.onclick = () => {
    const c = b.dataset.class;
    if (state.classes.has(c)) state.classes.delete(c); else state.classes.add(c);
    b.setAttribute('aria-pressed', String(state.classes.has(c)));
    storage.set('trakz.classes', [...state.classes]);
    refreshTrains();
  }));
  $('#approx').onchange = (e) => {
    state.showApprox = e.target.checked;
    storage.set('trakz.showApprox', state.showApprox);
    refreshTrains();
  };
}
function renderHomeStats() {
  const el = $('#home-stats');
  const s = state.status;
  if (!el || !s) return;
  let withDetails = 0;
  for (const t of state.trains.values()) if (t.details) withDetails++;
  const n = s.tracker.placed + (s.tracker.reportOnly || 0);
  el.textContent = `${n.toLocaleString()} train${n === 1 ? '' : 's'} on the map · ${s.tracker.areas} signalling areas · ${withDetails.toLocaleString()} with live running info`;
}

// ---------- Trains near the middle of the map (home) ----------
const routeCache = new Map(); // uid@date -> "Origin → Destination"
function renderNear() {
  const list = $('#near-list');
  const map = getMap();
  if (!list || !map) return;
  const c = map.getCenter();
  const here = { la: c.lat, lo: c.lng };
  const bounds = map.getBounds();
  let nearest = null;
  let best = Infinity;
  for (const st of state.stations) {
    if (st.la == null) continue;
    const d = km(here, st);
    if (d < best) { best = d; nearest = st; }
  }
  const trains = [...state.trains.values()]
    .filter((t) => t.lat !== null && t.lat !== undefined && t.details && bounds.contains([t.lon, t.lat]))
    .map((t) => [t, km(here, t)]).sort((a, b) => a[1] - b[1]).slice(0, 6).map(([t]) => t);
  const title = $('#near-title');
  title.hidden = !trains.length;
  title.textContent = map.getZoom() >= 8 && nearest ? `Near ${nearest.n}` : 'On the map';
  list.innerHTML = trains.map((t, i) => {
    const d = t.details;
    const p = punctualityOf(d);
    const v = d.variation;
    const badge = d.cancelled ? 'Cancelled' : v > 0 ? `${v} min late` : v < 0 ? `${-v} min early` : v === 0 ? 'On time' : '';
    const key = `${d.uid}@${d.runDate}`;
    const route = routeCache.get(key) || (d.origin ? `From ${d.origin}` : t.location ? `Near ${t.location}` : classLabel(t.descr[0]));
    return `<li><button class="near-card ${i === 0 ? 'first' : ''}" data-id="${esc(t.id)}">
      <span class="top"><b>${esc(t.descr)}</b>${badge ? `<span class="delay-badge ${p === 'major' || d.cancelled ? 'late' : p === 'minor' ? 'warn' : 'ok'}">${esc(badge)}</span>` : ''}</span>
      <span class="route" data-route="${esc(key)}">${esc(route)}</span>
      <small>${esc([t.location ? `Near ${t.location}` : '', classLabel(t.descr[0])].filter(Boolean).join(' · '))}</small>
    </button></li>`;
  }).join('');
  list.querySelectorAll('[data-id]').forEach((b) => (b.onclick = () => emit('select-train', { id: b.dataset.id, fly: true })));
  for (const t of trains) {
    const d = t.details;
    const key = `${d.uid}@${d.runDate}`;
    if (!d.uid || routeCache.has(key)) continue;
    routeCache.set(key, null);
    service(d.uid, d.runDate).then((svc) => {
      if (!svc?.calls?.length) { routeCache.delete(key); return; }
      const text = `${svc.calls[0].name} → ${svc.calls.at(-1).name}`;
      routeCache.set(key, text);
      const el = list.querySelector(`[data-route="${CSS.escape(key)}"]`);
      if (el) el.textContent = text;
    }).catch(() => routeCache.delete(key));
  }
}
let nearHooked = false;
on('map-ready', () => {
  const map = getMap();
  if (map && !nearHooked) { nearHooked = true; map.on('moveend', () => { if (state.view.type === 'home') renderNear(); }); }
  if (state.view.type === 'home') renderNear();
  const sig = $('[data-tool="signals"]');
  if (sig) sig.setAttribute('aria-pressed', String(isOverlayOn('signals')));
});

// ---------- Snackbar ----------
let toastTimer = 0;
on('toast', (text) => {
  let el = $('#toast');
  if (!el) {
    el = document.createElement('div');
    el.id = 'toast';
    el.className = 'banner toast';
    el.setAttribute('role', 'status');
    document.body.append(el);
  }
  if (el.textContent === text && !el.hidden) return;
  el.textContent = text;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 4000);
});

// ---------- Start ----------
function banner(html) {
  const b = $('#banner');
  b.innerHTML = html;
  b.hidden = false;
}

async function start() {
  try {
    state.stations = await getJSON('/data/stations.json');
  } catch {
    state.stations = [];
  }
  state.stationByCrs = new Map(state.stations.map((s) => [s.c, s]));
  resetSearchIndex();
  if (!cfg.mapboxToken && !cfg.style) {
    banner('Map background needs a Mapbox token. Add a <code>MAPBOX_TOKEN</code> secret and redeploy.');
  }
  try {
    initMap('map', cfg);
  } catch (err) {
    banner(`Map couldn't start: ${esc(err.message)}`);
  }
  initSearch($('#search'));
  connectLive();
  routeFromHash(false);
  renderStatus(null);
  if ('serviceWorker' in navigator && location.hostname !== 'localhost') navigator.serviceWorker.register('sw.js').catch(() => {});
}
start();
