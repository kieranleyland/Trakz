// Trakz front end: wires map, live feed, search, station board and train panel together.
import { state, on, emit } from './state.js';
import { $, esc, getJSON, storage, CLASSES, CLASS_ORDER, wallNow, km, PUNCTUALITY, punctualityOf, classLabel } from './util.js';
import { service } from './timetable.js';
import { initMap, refreshStations, refreshTrains, showTrail, flyTo, setStyle, STYLES, trainScreenPos, OVERLAYS, setOverlay, isOverlayOn, SIGNAL_TYPES, getMap, trainCard, showLines } from './map.js';
import { route as railRoute, meters } from './rail.js';
import { connectLive, socketOpen } from './live.js';
import { initSearch, resetSearchIndex } from './search.js';
import { openTrain, closeTrain, trainChanged } from './train.js';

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
// Trakz is the live map. Departures, journey planning and saved journeys are in Trakz Journeys.
const JOURNEYS = `${location.origin}/`;
const JOURNEYS_ORIGIN = location.origin;
// Beside Trakz Journeys' Departures (desktop): the board says which station and which trains to show,
// a station tapped here changes the board, and links to Journeys open in that page
const EMBED = document.documentElement.classList.contains('embed');
let embedCrs = null;
let embedPicking = false;
// Tapping the map away from a train: let go of it (and close its journey information on the board)
on('map-blank', () => {
  if (!EMBED || state.view.type !== 'train') return;
  parent.postMessage({ trakz: 'close' }, JOURNEYS_ORIGIN);
  embedPicking = true;
  try { routeTo(embedCrs ? { type: 'station', crs: embedCrs } : { type: 'home' }, { push: false }); } finally { embedPicking = false; }
}); // selecting a train the board asked for (don't echo it back)
// Beside Departures: the lines the board's trains take, from the station out to about 25 km each way,
// along the track between the stops they make (nothing drawn where the track isn't known)
const LINE_KM = 25;
const legCache = new Map();
let linesKey = '';
function boardLines(m) {
  const at = (c) => { const s = state.stationByCrs?.get(c); return s ? [s.lo, s.la] : null; };
  const legs = new Set();
  for (const p of Array.isArray(m.paths) ? m.paths : []) {
    const stops = String(p).split(',');
    const i = stops.indexOf(m.crs);
    if (i < 0) continue;
    for (const dir of [1, -1]) {
      let km = 0;
      for (let j = i; km < LINE_KM && j + dir >= 0 && j + dir < stops.length; j += dir) {
        const a = at(stops[j]), b = at(stops[j + dir]);
        if (!a || !b) break;
        legs.add([stops[j], stops[j + dir]].sort().join('-'));
        km += meters(a, b) / 1000;
      }
    }
  }
  const key = `${m.crs}|${[...legs].sort().join(';')}`;
  if (key === linesKey) return;
  linesKey = key;
  if (!legs.size) { showLines([]); return; }
  Promise.all([...legs].map((l) => {
    if (!legCache.has(l)) { const [a, b] = l.split('-').map(at); legCache.set(l, railRoute(a, b).catch(() => null)); }
    return legCache.get(l);
  })).then((ls) => { if (linesKey === key) showLines(ls.filter(Boolean)); });
}
if (EMBED) {
  addEventListener('message', (e) => {
    if (e.origin !== JOURNEYS_ORIGIN) return;
    const m = e.data || {};
    if (m.trakz === 'train') { embedTrain(m); return; }
    // Follow: keep the tapped train centred as it moves (every train stays on the map)
    if (m.trakz === 'follow') {
      const t = [...state.trains.values()].find((x) => x.details?.uid && `${x.details.uid}@${x.details.runDate}` === m.key) || state.trains.get(m.id);
      if (t) { embedPicking = true; try { routeTo({ type: 'train', id: t.id, onMap: true }, { push: false, fly: true }); } finally { embedPicking = false; } emit('follow', true); }
      return;
    }
    if (m.trakz === 'theme') { document.documentElement.dataset.theme = m.theme === 'dark' ? 'dark' : 'light'; setStyle(m.theme === 'dark' ? 'dark' : 'streets', false); return; }
    if (m.trakz !== 'board') return;
    document.documentElement.classList.remove('embed-layers');
    // Labels from the board for its trains (by schedule, or by headcode for a train not linked to one yet)
    const labels = new Map();
    for (const r of Array.isArray(m.labels) ? m.labels : []) if (Array.isArray(r) && typeof r[2] === 'string') {
      const v = [String(r[2]).slice(0, 80), String(r[3] || '').slice(0, 80)];
      if (typeof r[0] === 'string') labels.set(r[0], v);
      if (typeof r[1] === 'string' && r[1] && !labels.has(`hc:${r[1]}`)) labels.set(`hc:${r[1]}`, v);
    }
    state.embedFilter = Array.isArray(m.keys) ? { crs: m.crs, keys: new Set(m.keys), runs: new Map(m.runs || []), labels } : null;
    if (m.crs && state.stationByCrs?.has(m.crs) && (state.view.type !== 'station' || state.view.crs !== m.crs)) {
      embedCrs = m.crs;
      routeTo({ type: 'station', crs: m.crs }, { push: false, fly: true });
      // Wide enough to see the trains on their way in and out
      const st = state.stationByCrs.get(m.crs);
      setTimeout(() => getMap()?.flyTo({ center: [st.lo, st.la], zoom: 10, duration: 900 }), 50);
      showLines([]);
    } else if (!m.crs && Array.isArray(m.at)) {
      embedCrs = null;
      flyTo(m.at[1], m.at[0], 14);
      showLines([]);
    }
    boardLines(m);
    refreshTrains();
  });
  // A train opened on the board: select it here (if it's running), else show only it once it starts
  var embedTrain = (m) => {
    document.documentElement.classList.remove('embed-layers');
    const t = [...state.trains.values()].find((x) => x.details?.uid && `${x.details.uid}@${x.details.runDate}` === m.key);
    state.embedFilter = { crs: m.crs, keys: new Set([m.key]), runs: new Map() };
    embedCrs = m.crs;
    if (t) { embedPicking = true; try { routeTo({ type: 'train', id: t.id, onMap: true }, { push: false, fly: true }); } finally { embedPicking = false; } }
    else {
      if (m.crs && state.stationByCrs?.has(m.crs)) routeTo({ type: 'station', crs: m.crs }, { push: false });
      emit('toast', `${m.hc || 'This train'} isn't on the map yet: it shows here once it's running`);
    }
    refreshTrains();
  };
  document.addEventListener('click', (e) => {
    const a = e.target.closest?.('a[href^="/"]:not([href^="/map"]), a[href^="https://trakz-journeys.pages.dev"]');
    if (!a) return;
    e.preventDefault();
    parent.postMessage({ trakz: 'open', href: a.href }, JOURNEYS_ORIGIN);
  }, true);
}
const onMapView = () => state.view.type === 'home' || state.view.type === 'station' || (state.view.type === 'train' && state.view.onMap);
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
document.querySelectorAll('a[href="#map"]').forEach((a) => (a.onclick = (e) => {
  e.preventDefault();
  if (state.view.type !== 'home') routeTo({ type: 'home' }); else setSheet('sheet-peek');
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
  // Beside Departures: open the settings over the map (toggle), keeping the board's station and trains
  if (EMBED) {
    const on = !document.documentElement.classList.contains('embed-layers');
    if (on && state.view.type !== 'home') routeTo({ type: 'home' }, { push: false });
    document.documentElement.classList.toggle('embed-layers', on);
    if (!on) return;
  } else if (state.view.type !== 'home') routeTo({ type: 'home' });
  const d = mapBody.querySelector('.settings');
  if (d) { d.open = true; storage.set('trakz.settingsOpen', true); d.scrollIntoView({ behavior: 'smooth', block: 'start' }); }
  setSheet('sheet-full');
};

// ---------- Views ----------
// The map section: home, a station picked on the map, and train with onMap (a train picked on the map).
// A page of its own: service (a train's timetable when it isn't on the map), train (from a link).
function routeTo(view, { push = true, fly = false } = {}) {
  // Journey planning and station boards are in Trakz Journeys
  if (view.type === 'route') {
    location.href = `${JOURNEYS}#route${view.from && view.to ? `/${view.from}/${view.to}` : ''}`;
    return;
  }
  if (view.type === 'stations') { location.href = `${JOURNEYS}#board`; return; }
  if (view.type === 'start') view = { type: 'home' };
  const prev = state.view;
  if (prev.type === 'train' || prev.type === 'service') closeTrain();
  if (view.type !== 'train' || !view.onMap) emit('follow', false);
  // Keep the station filter while looking at a train from that station's board
  if (view.type !== 'station' && (!view.fromStation || view.fromRoute)) state.callingFilter = null;
  state.view = view;
  if (EMBED) {
    document.documentElement.classList.toggle('embed-map', view.type === 'station' || view.type === 'home');
    if (view.type === 'station' && view.crs !== embedCrs) { embedCrs = view.crs; parent.postMessage({ trakz: 'station', crs: view.crs }, JOURNEYS_ORIGIN); }
    // A train tapped here: open its journey information on the board
    if (view.type === 'train' && !embedPicking) {
      const t = state.trains.get(view.id);
      const d = t?.details;
      const c = t ? trainCard(t) : {};
      parent.postMessage({ trakz: 'train', key: d?.uid && d.runDate ? `${d.uid}@${d.runDate}` : null, hc: t?.descr || null,
        title: c.mt || t?.descr || null, cancelled: !!d?.cancelled, late: Number.isFinite(d?.variation) ? d.variation : null, near: t?.location || null }, JOURNEYS_ORIGIN);
    }
  }
  const hash = view.type === 'station' ? `#map/station/${view.crs}`
    : view.type === 'train' ? (view.onMap ? `#map/train/${encodeURIComponent(view.id)}` : `#train/${encodeURIComponent(view.id)}`)
    : view.type === 'service' ? `#service/${view.uid}/${view.date}`
    : view.type === 'stations' ? '#stations' : view.type === 'route' ? (view.from && view.to ? `#route/${view.from}/${view.to}` : '#route')
    : view.type === 'home' ? '#map' : '#';
  if (push && location.hash !== hash) history.pushState(view, '', hash === '#' ? location.pathname : hash);

  closeSearch();
  const onMap = view.type === 'home' || view.type === 'station' || (view.type === 'train' && view.onMap);
  $('#page').hidden = onMap;
  $('#mapview').hidden = !onMap;
  if (onMap) requestAnimationFrame(() => getMap()?.resize());
  body = onMap ? mapBody : pageBody;
  if (onMap) pageBody.innerHTML = ''; else mapBody.innerHTML = '';
  if (view.type === 'home') {
    renderHome();
    setSheet('sheet-peek');
  } else if (view.type === 'station') {
    renderStation(view.crs, fly);
    setSheet('sheet-half'); // tall enough for its three links on a phone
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
  // Old links to a station's departures: those are in Trakz Journeys now
  if (kind === 'station' && state.stationByCrs.has(a)) { location.replace(`${JOURNEYS}#board/${a}`); return; }
  if (kind === 'map' && a === 'station' && state.stationByCrs.has(b)) { routeTo({ type: 'station', crs: b }, { push, fly: true }); return; }
  else if (kind === 'train' && a) routeTo({ type: 'train', id: decodeURIComponent(a) }, { push });
  else if (kind === 'map' && a === 'train' && b) routeTo({ type: 'train', id: decodeURIComponent(b), onMap: true }, { push, fly: true });
  else if (kind === 'service' && a && b) routeTo({ type: 'service', uid: a, date: b }, { push });
  else if (kind === 'stations') location.replace(`${JOURNEYS}#board`);
  else if (kind === 'route') location.replace(`${JOURNEYS}#route${state.stationByCrs.has(a) && state.stationByCrs.has(b) ? `/${a}/${b}` : ''}`);
  else routeTo({ type: 'home' }, { push });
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
  if (v.type === 'station' || v.onMap) routeTo({ type: 'home' });
  else if (v.fromStation) routeTo({ type: 'station', crs: v.fromStation });
  else if (history.state && history.length > 1) history.back();
  else routeTo({ type: 'home' });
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

// ---------- A station picked on the map ----------
const JICON = {
  board: '<path d="M12 22s7-7 7-12a7 7 0 0 0-14 0c0 5 7 12 7 12z"/><circle cx="12" cy="10" r="2.5"/>',
  arr: '<path d="M12 4v13M6 11l6 6 6-6"/><path d="M5 20h14"/>',
  route: '<circle cx="6" cy="6" r="2.5"/><path d="M8.5 6H15a3.5 3.5 0 0 1 0 7H9a3.5 3.5 0 0 0 0 7h9M15 17l3 3-3 3"/>',
};
function renderStation(crs, fly) {
  const st = state.stationByCrs.get(crs);
  if (!st) { routeTo({ type: 'home' }); return; }
  if (fly && st.la != null) flyTo(st.lo, st.la, 13);
  const link = (href, icon, text) => `<a class="st-link" href="${href}"><span class="st-ic"><svg viewBox="0 0 24 24" aria-hidden="true">${JICON[icon]}</svg></span><span>${text}</span><span class="st-chev" aria-hidden="true">›</span></a>`;
  body.innerHTML = `
    <header class="panel-top home"><div class="titles"><h2>${esc(st.n)}</h2><p class="sub">${esc(st.c)}</p></div>
      <button class="icon-btn st-close" type="button" aria-label="Close">×</button></header>
    <div class="st-links">
      ${link(`${JOURNEYS}#board/${encodeURIComponent(st.c)}/dep`, 'board', 'Departures')}
      ${link(`${JOURNEYS}#board/${encodeURIComponent(st.c)}/arr`, 'arr', 'Arrivals')}
      ${link(`${JOURNEYS}#route/${encodeURIComponent(st.c)}`, 'route', 'Plan a journey from here')}
    </div>`;
  body.querySelector('.st-close').onclick = () => routeTo({ type: 'home' });
}

// ---------- Home ----------
function renderHome() {
  const styleKey = storage.get('trakz.style', document.documentElement.dataset.theme === 'dark' ? 'dark' : 'streets');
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
  try {
    initMap('map', cfg);
  } catch (err) {
    banner(`Map couldn't start: ${esc(err.message)}`);
  }
  initSearch($('#search'));
  connectLive();
  routeFromHash(false);
  if (EMBED) parent.postMessage({ trakz: 'ready' }, JOURNEYS_ORIGIN);
  // In the Android app, a finger on the map (pinching, dragging) mustn't pull the page to reload: the page above can't see these touches
  if (EMBED) document.addEventListener('touchstart', () => parent.postMessage({ trakz: 'touch' }, JOURNEYS_ORIGIN), { passive: true, capture: true });
  renderStatus(null);
  if ('serviceWorker' in navigator && location.hostname !== 'localhost') navigator.serviceWorker.register('sw.js').catch(() => {});
}
start();

// ---------- Light / dark (same choice as Trakz Journeys, carried across in links) ----------
const SUN = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>';
const MOON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z"/></svg>';
const modeBtnEl = document.getElementById('modebtn');
const paintModeBtn = () => {
  if (!modeBtnEl) return;
  const dark = document.documentElement.dataset.theme === 'dark';
  modeBtnEl.innerHTML = dark ? SUN : MOON;
  modeBtnEl.setAttribute('aria-label', dark ? 'Switch to light mode' : 'Switch to dark mode');
};
function setTheme(theme, remember = true) {
  if (remember) storage.set('trakz.mode', theme);
  if (document.documentElement.dataset.theme === theme) return;
  document.documentElement.dataset.theme = theme;
  paintModeBtn();
  // The map follows unless a map style was picked in Layers
  if (storage.get('trakz.style', null) === null) setStyle(theme === 'dark' ? 'dark' : 'streets', false);
}
if (!EMBED) {
  paintModeBtn();
  modeBtnEl?.addEventListener('click', () => setTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark'));
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', (e) => { if (storage.get('trakz.mode', 'auto') === 'auto') setTheme(e.matches ? 'dark' : 'light', false); });
  // Links to Trakz Journeys carry the light / dark choice
  document.addEventListener('click', (e) => {
    const a = e.target.closest('a[href^="/"]:not([href^="/map"]), a[href^="https://trakz-journeys.pages.dev"]');
    if (!a) return;
    const u = new URL(a.href);
    u.searchParams.set('mode', storage.get('trakz.mode', 'auto'));
    a.href = u.toString();
  }, true);
}
