// In-site map of a train's route: the line it runs along (following the track where Trakz has it),
// its stops, and where the train is now. Mapbox (Trakz's token), or MapLibre GL with OpenFreeMap tiles when there's no token.
// One map element is kept for the whole visit and moved into each page that shows a map, so
// re-drawing the page every few seconds doesn't rebuild the map.
import { route as railRoute } from './rail.js';
import { esc } from './util.js';

// Mapbox, as Trakz uses, with Trakz's public token (from /data/map.json); MapLibre with OpenFreeMap when there is none
// (the live map's own copies on this site: some networks block outside script hosts)
const LIBS = {
  mapbox: { url: '/map/vendor/mapbox-gl/mapbox-gl', global: 'mapboxgl' },
  maplibre: { url: '/map/vendor/maplibre-gl/maplibre-gl', global: 'maplibregl' },
};
let STYLES = {
  light: 'https://tiles.openfreemap.org/styles/liberty',
  dark: 'https://tiles.openfreemap.org/styles/dark',
  fallback: 'https://tiles.openfreemap.org/styles/positron',
};
const MB_STYLES = { light: 'mapbox://styles/mapbox/streets-v12', dark: 'mapbox://styles/mapbox/dark-v11', fallback: 'mapbox://styles/mapbox/light-v11' };
const GB = [[-8.2, 49.8], [1.9, 58.8]];
let MB = false; // the map is Mapbox (else MapLibre)

let lib = null;
function loadLib() {
  lib ??= (async () => {
    const token = await fetch('/data/map.json').then((r) => (r.ok ? r.json() : {})).then((c) => c.mapboxToken || '').catch(() => '');
    const pick = (name) => new Promise((resolve, reject) => {
      const { url, global } = LIBS[name];
      const css = document.createElement('link');
      css.rel = 'stylesheet';
      css.href = `${url}.css`;
      document.head.append(css);
      const s = document.createElement('script');
      s.src = `${url}.js`;
      s.onload = () => (window[global] ? resolve(window[global]) : reject(new Error(`no ${name}`)));
      s.onerror = () => reject(new Error('map library did not load'));
      document.head.append(s);
    });
    if (token) {
      try {
        const gl = await pick('mapbox');
        gl.accessToken = token;
        MB = true;
        STYLES = MB_STYLES;
        return gl;
      } catch { /* MapLibre below */ }
    }
    return pick('maplibre');
  })().catch((e) => { lib = null; throw e; });
  return lib;
}

const theme = () => (document.documentElement.dataset.theme === 'light' ? 'light' : 'dark');
const cssVar = (name, fallback) => getComputedStyle(document.body).getPropertyValue(name).trim() || fallback;

let wrap = null;   // persistent element holding the map
let map = null;
let mapTheme = null;
let ready = null;  // Promise resolving when the style has loaded
let shown = null;  // key of the spec on the map
let stopMarkers = [];
let trainMarker = null;
let trainTimer = 0;
let spec = null;

/** Geometry for a run of points [lon, lat]: along the track between neighbours, else straight. */
const geomCache = new Map();
async function alongTrack(points) {
  const key = points.map((p) => p.join(',')).join(';');
  if (geomCache.has(key)) return geomCache.get(key);
  const pairs = points.slice(1).map((b, i) => [points[i], b]);
  const parts = new Array(pairs.length);
  let next = 0;
  const worker = async () => {
    while (next < pairs.length) {
      const i = next++;
      const [a, b] = pairs[i];
      parts[i] = (await railRoute(a, b).catch(() => null)) || [a, b];
    }
  };
  await Promise.all(Array.from({ length: 4 }, worker));
  const out = [];
  for (const p of parts) out.push(...(out.length ? p.slice(1) : p));
  geomCache.set(key, out);
  return out;
}

function ensureWrap() {
  if (wrap) return wrap;
  wrap = document.createElement('div');
  wrap.className = 'tm';
  wrap.innerHTML = `<div class="tm-map"></div>
    <div class="tm-card" hidden></div>
    <p class="tm-note" hidden></p>`;
  return wrap;
}

async function ensureMap() {
  const gl = await loadLib();
  const want = theme();
  if (map && mapTheme === want) return ready;
  if (map) {
    mapTheme = want;
    ready = new Promise((res) => map.once('styledata', () => res()));
    map.setStyle(STYLES[want]);
    shown = null;
    return ready;
  }
  mapTheme = want;
  map = new gl.Map({
    container: wrap.querySelector('.tm-map'),
    style: STYLES[want],
    bounds: GB,
    attributionControl: false,
    dragRotate: false,
    pitchWithRotate: false,
  });
  map.addControl(new gl.AttributionControl({ compact: true, customAttribution: 'Route: <a href="https://trakz.pages.dev/" target="_blank" rel="noopener">Trakz</a>, track © OpenStreetMap' }));
  map.addControl(new gl.NavigationControl({ showCompass: false }), 'top-right');
  // Where you are: the button asks for your location; once you've allowed it, the dot shows straight away
  const me = new gl.GeolocateControl({ positionOptions: { enableHighAccuracy: true }, trackUserLocation: true, showAccuracyCircle: true, fitBoundsOptions: { maxZoom: 12 } });
  map.addControl(me, 'top-right');
  map.once('load', () => {
    navigator.permissions?.query({ name: 'geolocation' }).then((p) => { if (p.state === 'granted') me.trigger(); }).catch(() => {});
  });
  map.touchZoomRotate.disableRotation();
  let fellBack = false;
  map.on('error', (e) => {
    // A style that can't load (e.g. a renamed dark style): use the plain one instead
    if (!fellBack && !map.isStyleLoaded() && /style/i.test(String(e?.error?.message || ''))) {
      fellBack = true;
      map.setStyle(STYLES.fallback);
    }
  });
  ready = new Promise((res) => map.once('load', () => {
    // Credits start folded (the i button opens them) so they don't cover the train card
    const at = wrap.querySelector('.maplibregl-ctrl-attrib, .mapboxgl-ctrl-attrib');
    at?.classList.remove('maplibregl-compact-show', 'mapboxgl-compact-show');
    at?.removeAttribute('open');
    res();
  }));
  return ready;
}

function addLayers() {
  const accent = cssVar('--accent', '#0A5BD3');
  const muted = cssVar('--line', '#8A93A3');
  const casing = theme() === 'light' ? '#ffffff' : '#0b0d12';
  if (!map.getSource('tm-lines')) map.addSource('tm-lines', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
  const layer = (id, paint, filter) => { if (!map.getLayer(id)) map.addLayer({ id, type: 'line', source: 'tm-lines', filter, layout: { 'line-cap': 'round', 'line-join': 'round' }, paint }); };
  layer('tm-other', { 'line-color': muted, 'line-width': 3, 'line-opacity': 0.8 }, ['==', ['get', 'kind'], 'other']);
  layer('tm-link', { 'line-color': muted, 'line-width': 3, 'line-dasharray': [1, 1.6] }, ['==', ['get', 'kind'], 'link']);
  layer('tm-casing', { 'line-color': casing, 'line-width': 9 }, ['==', ['get', 'kind'], 'mine']);
  layer('tm-mine', { 'line-color': accent, 'line-width': 5 }, ['==', ['get', 'kind'], 'mine']);
}

function stopEl(s) {
  const el = document.createElement('div');
  el.className = `tm-stop ${s.role}`;
  // A short line until you tap the stop: the change time at a change, else the first time and platform
  const rows = s.rows || [];
  const key = rows.find((r) => /^Change/.test(r)) || (rows[0] || '').split(' · ').slice(0, 2).join(' · ');
  el.innerHTML = `<i></i>${s.label ? `<span class="${rows.length ? 'rows' : ''}">${esc(s.name)}${s.sub ? `<small>${esc(s.sub)}</small>` : ''}${rows.length ? `<em class="key">${esc(key)}</em>` : ''}${rows.map((r) => `<em class="full">${esc(r)}</em>`).join('')}</span>` : ''}`;
  el.title = [s.name, s.sub, ...rows].filter(Boolean).join('\n');
  if (rows.length || s.label) {
    el.style.cursor = 'pointer';
    el.addEventListener('click', (e) => { e.stopPropagation(); el.classList.toggle('open'); placeLabels(); });
  }
  return el;
}

async function draw(sp) {
  await ensureMap();
  if (spec !== sp) return;
  addLayers();
  const gl = await loadLib();
  const fc = (lines) => ({ type: 'FeatureCollection', features: lines.filter((l) => l.coords.length > 1).map((l) => ({ type: 'Feature', properties: { kind: l.kind }, geometry: { type: 'LineString', coordinates: l.coords } })) });
  // Straight lines first, then the same lines along the track once the tiles have loaded
  map.getSource('tm-lines').setData(fc(sp.lines.map((l) => ({ kind: l.kind, coords: l.points }))));
  for (const m of stopMarkers) m.remove();
  stopMarkers = sp.stops.map((s) => new gl.Marker({ element: stopEl(s), anchor: 'center' }).setLngLat(s.ll).addTo(map));
  if (!map.__placeLabels) { map.__placeLabels = true; map.on('moveend', placeLabels); map.on('resize', placeLabels); }
  requestAnimationFrame(placeLabels);
  const all = sp.lines.filter((l) => l.kind !== 'other' || !sp.lines.some((x) => x.kind === 'mine')).flatMap((l) => l.points);
  map.resize();
  if (all.length) {
    const b = all.reduce((bb, p) => bb.extend(p), new gl.LngLatBounds(all[0], all[0]));
    const wide = wrap.clientWidth > 700;
    map.fitBounds(b, { padding: { top: 60, bottom: wrap.querySelector('.tm-card').hidden ? 40 : 150, left: wide ? 80 : 30, right: wide ? 200 : 150 }, maxZoom: 12, duration: 0 });
  }
  const tracked = await Promise.all(sp.lines.map(async (l) => ({ kind: l.kind, coords: l.kind === 'link' ? l.points : await alongTrack(l.points) })));
  if (spec !== sp || !map.getSource('tm-lines')) return;
  map.getSource('tm-lines').setData(fc(tracked));
}

/**
 * Keep stop labels on the map and apart: a label that would run off the right edge goes on the left of its
 * stop; one that still overlaps a label already placed moves above or below it.
 */
function placeLabels() {
  if (!map || !wrap) return;
  const box = wrap.querySelector('.tm-map').getBoundingClientRect();
  const placed = [];
  const hit = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
  // The one you opened first, then your stations, so they keep their natural place
  const rank = (el) => (el.classList.contains('open') ? 2 : 0) + (el.classList.contains('mine') || el.classList.contains('change') ? 1 : 0);
  const els = stopMarkers.map((m) => m.getElement()).sort((a, b) => rank(b) - rank(a));
  for (const el of els) {
    const span = el.querySelector('span');
    if (!span) continue;
    span.classList.remove('left', 'wrap', 'below', 'hid');
    el.style.zIndex = el.classList.contains('open') ? '3' : '';
    span.style.transform = '';
    span.style.maxWidth = '';
    span.style.left = '';
    let r = span.getBoundingClientRect();
    if (r.right > box.right - 8 || placed.some((p) => hit(r, p))) {
      span.classList.add('left');
      const l = span.getBoundingClientRect();
      if (l.left >= box.left + 8 && !placed.some((p) => hit(l, p))) r = l;
      else span.classList.remove('left');
    }
    // Too wide for either side: under the stop, as wide as the map allows, kept inside it
    r = span.getBoundingClientRect();
    if (r.right > box.right - 8 || r.left < box.left + 8) {
      const dot = el.getBoundingClientRect();
      span.classList.remove('left');
      span.classList.add('below');
      const full = box.width - 16;
      if (span.getBoundingClientRect().width > full) { span.classList.add('wrap'); span.style.maxWidth = `${full}px`; }
      const w = span.getBoundingClientRect().width;
      const cx = dot.left + dot.width / 2;
      const x = Math.min(Math.max(cx - w / 2, box.left + 8), box.right - 8 - w);
      span.style.left = `${x - dot.left}px`;
    }
    r = span.getBoundingClientRect();
    for (let tries = 0; tries < 4 && placed.some((p) => hit(r, p)); tries++) {
      const p = placed.find((q) => hit(r, q));
      const dy = r.top + r.height / 2 < p.top + p.height / 2 ? p.top - r.bottom - 4 : p.bottom - r.top + 4;
      const now = Number((span.style.transform.match(/-?\d+(\.\d+)?/) || [0])[0]);
      span.style.transform = `translateY(${now + dy}px)`;
      r = span.getBoundingClientRect();
    }
    // Still on top of another: show just the dot (tap it for the label)
    if (!el.classList.contains('open') && placed.some((p) => hit(r, p))) { span.classList.add('hid'); continue; }
    placed.push(r);
  }
}

/**
 * Where the map's train is now: { ll, label, late, stale, note }, or { note } alone when there is no position.
 * The same for the site's map and the app's native one.
 */
export async function trainNow(sp) {
  if (!sp?.train) return null;
  let t = null;
  let down = false;
  try {
    const q = new URLSearchParams({ uid: sp.train.uid, date: sp.train.date });
    // Trains the live map hasn't tied to the timetable (often freight): found by headcode near here
    if (sp.train.hc) q.set('hc', sp.train.hc);
    if (sp.train.near) q.set('near', `${sp.train.near[1].toFixed(4)},${sp.train.near[0].toFixed(4)}`);
    const r = await fetch(`/api/train?${q}`);
    const d = await r.json();
    t = d.found ? d.train : null;
    down = !!d.down;
  } catch { return undefined; /* keep the last position */ }
  if (t) {
    const where = t.location ? `near ${t.location}` : 'on the map';
    const delay = t.v === null || t.v === undefined ? '' : t.v >= 1 ? `, ${t.v} min late` : t.v <= -1 ? `, ${-t.v} min early` : ', on time';
    return { ll: [t.lon, t.lat], label: sp.train.hc || t.descr || '', late: (t.v ?? 0) >= 2, stale: false, note: `Train ${where}${delay}. Live position from Trakz.` };
  }
  if (down && sp.train.reported?.()) {
    // Positions down: the last station the train reported at (actual times from Darwin), shown as that
    const rep = sp.train.reported();
    return { ll: rep.ll, label: sp.train.hc || '', late: false, stale: true, note: `Live positions are down (Network Rail's movement feed). ${rep.verb} ${rep.name} at ${rep.time}.` };
  }
  return { note: down ? "Live train positions aren't available right now (Network Rail's movement feed is down). Live times still update." : sp.train.note || 'No live position for this train right now. It shows here once it is running.' };
}

async function updateTrain() {
  const sp = spec;
  clearTimeout(trainTimer);
  if (!sp?.train || !wrap?.isConnected) return;
  const now = await trainNow(sp);
  if (spec !== sp) return;
  if (now !== undefined && map) {
    const note = wrap.querySelector('.tm-note');
    if (now.ll) {
      const gl = await loadLib();
      if (!trainMarker) {
        const el = document.createElement('div');
        el.className = 'tm-train';
        trainMarker = new gl.Marker({ element: el, anchor: 'center' });
      }
      trainMarker.getElement().innerHTML = `<b>${esc(now.label)}</b>`;
      trainMarker.getElement().classList.toggle('late', now.late);
      trainMarker.getElement().classList.toggle('stale', now.stale);
      trainMarker.setLngLat(now.ll).addTo(map);
    } else trainMarker?.remove();
    note.textContent = now.note;
    note.hidden = false;
  }
  trainTimer = setTimeout(updateTrain, 20_000);
}

/**
 * Put the map into `slot` and show `sp`:
 *   { key, lines: [{ kind: 'mine'|'other'|'link', points: [[lon, lat], ...] }],
 *     stops: [{ name, ll, role: 'end'|'mine'|'stop'|'change', label, sub }],
 *     train: { uid, date, hc } | null, card: html | '' }
 */
export function showMap(slot, sp) {
  ensureWrap();
  if (wrap.parentNode !== slot) slot.replaceChildren(wrap);
  const card = wrap.querySelector('.tm-card');
  card.innerHTML = sp.card || '';
  card.hidden = !sp.card;
  const themeChanged = map && mapTheme !== theme();
  if (shown !== sp.key || themeChanged) {
    shown = sp.key;
    spec = sp;
    trainMarker?.remove();
    wrap.querySelector('.tm-note').hidden = true;
    draw(sp).catch(() => {
      const note = wrap.querySelector('.tm-note');
      note.textContent = 'The map could not load. Check your connection and try again.';
      note.hidden = false;
    }).then(() => updateTrain());
  } else {
    spec.card = sp.card;
    requestAnimationFrame(() => map?.resize());
    if (!trainTimer) updateTrain();
  }
}

/** A map's lines along the track, for the app to draw natively. */
export async function mapLines(sp) {
  return Promise.all(sp.lines.map(async (l) => ({ kind: l.kind, coords: l.kind === 'link' ? l.points : await alongTrack(l.points) })));
}

/** The map left the page: stop asking where the train is. */
export function parkMap() {
  clearTimeout(trainTimer);
  trainTimer = 0;
}
