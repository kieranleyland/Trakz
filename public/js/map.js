/* global mapboxgl */
// Mapbox GL map: background style, stations layer, live trains layer (smoothly animated), trail.
import { state, emit, isApprox, callsAtSelected, trainVisible } from './state.js';
import { wallNow, storage, esc, punctualityOf, PUNCTUALITY } from './util.js';
import { route, pathFn, snapPoint } from './rail.js';

export const STYLES = {
  streets: { label: 'Streets', url: 'mapbox://styles/mapbox/streets-v12' },
  light: { label: 'Light', url: 'mapbox://styles/mapbox/light-v11' },
  dark: { label: 'Dark', url: 'mapbox://styles/mapbox/dark-v11' },
  satellite: { label: 'Satellite', url: 'mapbox://styles/mapbox/satellite-streets-v12' },
};
const UK_BOUNDS = [[-8.7, 49.8], [1.9, 60.9]];

// Overlays drawn from our own data
export const OVERLAYS = {
  signals: { label: 'Signals', hint: 'from OpenStreetMap; zoom in to see them' },
};
export const SIGNAL_TYPES = {
  M: { label: 'Main (stop) signal', color: '#e03131' },
  D: { label: 'Distant signal', color: '#f59f00' },
  R: { label: 'Repeater / banner', color: '#868e96' },
  S: { label: 'Shunt / position light', color: '#f8f9fa' },
  B: { label: 'Board / other', color: '#495057' },
};
const overlayOn = (k) => storage.get(`trakz.overlay.${k}`, false);
const LABEL_ZOOM = 9.5;
const FONT = ['DIN Pro Bold', 'Arial Unicode MS Bold'];

let map = null;
let ready = false;
const pos = new Map(); // train id -> { cur: [lon, lat], from, to, start, dur, last }
let trainFC = { type: 'FeatureCollection', features: [] };
let rafId = 0;
let lastFrame = 0;

export const getMap = () => map;

export function initMap(container, cfg) {
  if (!window.mapboxgl) throw new Error('Map library failed to load');
  mapboxgl.accessToken = cfg.mapboxToken || '';
  const dark = matchMedia('(prefers-color-scheme: dark)').matches;
  const styleKey = storage.get('trakz.style', dark ? 'dark' : 'streets');
  map = new mapboxgl.Map({
    container,
    style: cfg.style || (STYLES[styleKey] || STYLES.streets).url,
    bounds: UK_BOUNDS,
    fitBoundsOptions: { padding: 20 },
    minZoom: 4.5,
    attributionControl: true,
    logoPosition: 'bottom-right',
    projection: 'mercator',
  });
  window.__trakzMap = map; // handle for automated screenshots / debugging
  map.addControl(new mapboxgl.NavigationControl({ showCompass: false }), 'bottom-right');
  map.addControl(new mapboxgl.GeolocateControl({ positionOptions: { enableHighAccuracy: false }, showUserHeading: false }), 'bottom-right');
  map.on('style.load', () => {
    addLayers();
    ready = true;
    refreshStations();
    refreshTrains();
    emit('map-ready');
  });
  map.on('error', (e) => console.warn('[map]', e.error?.message || e));
  map.on('moveend', () => { if (map.getZoom() >= SNAP_ZOOM) queueRefresh(); });
  wireInteractions();
  return map;
}

let signalsData = null;
async function loadSignals() {
  try {
    signalsData ??= fetch('/data/signals.json').then((r) => (r.ok ? r.json() : null));
    const data = await signalsData;
    if (data && ready) map.getSource('signals')?.setData(data);
  } catch { /* not built */ }
}

export function setOverlay(key, on) {
  storage.set(`trakz.overlay.${key}`, on);
  if (!ready) return;
  for (const id of [key, 'signal-labels']) if (map.getLayer(id) && (id === key || key === 'signals')) map.setLayoutProperty(id, 'visibility', on ? 'visible' : 'none');
  if (on && key === 'signals') loadSignals();
}
export const isOverlayOn = overlayOn;

export function setStyle(key) {
  if (!map || !STYLES[key]) return;
  storage.set('trakz.style', key);
  ready = false;
  map.setStyle(STYLES[key].url);
}

function pillImage() {
  // Rounded rectangle used behind train headcodes (SDF so it can be tinted per train)
  const w = 48, h = 32, r = 10;
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const g = c.getContext('2d');
  g.fillStyle = '#fff';
  g.beginPath();
  g.moveTo(r, 0); g.arcTo(w, 0, w, h, r); g.arcTo(w, h, 0, h, r); g.arcTo(0, h, 0, 0, r); g.arcTo(0, 0, w, 0, r);
  g.fill();
  return g.getImageData(0, 0, w, h);
}

function addLayers() {
  if (!map.hasImage('pill')) {
    map.addImage('pill', pillImage(), { sdf: true, pixelRatio: 2, stretchX: [[10, 38]], stretchY: [[10, 22]], content: [6, 5, 42, 27] });
  }
  const dark = /dark|satellite/.test(map.getStyle()?.sprite || '') || storage.get('trakz.style', '') === 'dark';
  const ink = dark ? '#f1f3f5' : '#212529';
  const paper = dark ? '#1b1f27' : '#ffffff';

  map.addSource('signals', { type: 'geojson', data: { type: 'FeatureCollection', features: [] }, attribution: 'Signals © <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors' });
  const sigVis = overlayOn('signals') ? 'visible' : 'none';
  map.addLayer({
    id: 'signals', type: 'circle', source: 'signals', minzoom: 12, layout: { visibility: sigVis },
    paint: {
      'circle-radius': ['interpolate', ['linear'], ['zoom'], 12, ['match', ['get', 't'], 'S', 2, 'B', 2, 3], 16, ['match', ['get', 't'], 'S', 4, 'B', 4, 6]],
      'circle-color': ['match', ['get', 't'], ...Object.entries(SIGNAL_TYPES).flatMap(([k, v]) => [k, v.color]), '#495057'],
      'circle-stroke-color': ['match', ['get', 't'], 'R', '#ffffff', 'S', '#212529', '#111111'],
      'circle-stroke-width': ['match', ['get', 't'], 'R', 2, 1.2],
    },
  });
  map.addLayer({
    id: 'signal-labels', type: 'symbol', source: 'signals', minzoom: 14.5, filter: ['has', 'r'], layout: {
      visibility: sigVis, 'text-field': ['get', 'r'], 'text-font': FONT, 'text-size': 10.5,
      'text-offset': [0, -1.1], 'text-anchor': 'bottom', 'text-optional': true,
    },
    paint: { 'text-color': ink, 'text-halo-color': paper, 'text-halo-width': 1.4 },
  });
  if (overlayOn('signals')) loadSignals();

  map.addSource('stations', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
  map.addSource('trail', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
  map.addSource('trains', { type: 'geojson', data: trainFC });

  map.addLayer({
    id: 'stations', type: 'circle', source: 'stations', minzoom: 6,
    paint: {
      'circle-radius': ['interpolate', ['linear'], ['zoom'], 6, 1.8, 10, 4, 14, 7],
      'circle-color': ['case', ['get', 'sel'], '#d6336c', paper],
      'circle-stroke-color': ['case', ['get', 'sel'], '#ffffff', ink],
      'circle-stroke-width': ['interpolate', ['linear'], ['zoom'], 6, 0.8, 12, 1.6],
    },
  });
  map.addLayer({
    id: 'station-labels', type: 'symbol', source: 'stations', minzoom: 10.5,
    layout: {
      'text-field': ['get', 'name'], 'text-font': FONT, 'text-size': 12, 'text-offset': [0, 1.1], 'text-anchor': 'top',
      'text-optional': true,
    },
    paint: { 'text-color': ink, 'text-halo-color': paper, 'text-halo-width': 1.5 },
  });
  map.addLayer({
    id: 'trail', type: 'line', source: 'trail',
    paint: { 'line-color': ['get', 'color'], 'line-width': 4, 'line-opacity': 0.6, 'line-dasharray': [1.5, 1.5] },
  });
  // Low zoom: dots
  map.addLayer({
    id: 'train-dots', type: 'circle', source: 'trains', maxzoom: LABEL_ZOOM,
    paint: {
      'circle-radius': ['interpolate', ['linear'], ['zoom'], 5, ['case', ['get', 'sel'], 6, 2.6], 9, ['case', ['get', 'sel'], 8, 4.5]],
      'circle-color': ['case', ['get', 'approx'], paper, ['get', 'color']],
      'circle-stroke-color': ['case', ['get', 'sel'], '#d6336c', ['get', 'color']],
      'circle-stroke-width': ['case', ['get', 'sel'], 3, ['get', 'approx'], 1.5, 0.5],
      'circle-opacity': ['case', ['get', 'dim'], 0.2, 1],
      'circle-stroke-opacity': ['case', ['get', 'dim'], 0.2, 1],
    },
  });
  // High zoom: headcode labels on tinted pills
  map.addLayer({
    id: 'train-labels', type: 'symbol', source: 'trains', minzoom: LABEL_ZOOM,
    layout: {
      'icon-image': 'pill', 'icon-text-fit': 'both', 'icon-text-fit-padding': [2, 4, 2, 4],
      // "1A23 +6" when running 2+ minutes late
      'text-field': ['case',
        ['>=', ['get', 'late'], 2], ['concat', ['get', 'descr'], ' +', ['to-string', ['get', 'late']]],
        ['get', 'descr']],
      'text-font': FONT, 'text-size': 12,
      'icon-allow-overlap': true, 'text-allow-overlap': true,
      'symbol-sort-key': ['case', ['get', 'sel'], 2, ['get', 'dim'], 0, 1],
    },
    paint: {
      'icon-color': ['case', ['get', 'approx'], paper, ['get', 'color']],
      'icon-halo-color': ['case', ['get', 'sel'], '#d6336c', ['get', 'color']],
      'icon-halo-width': ['case', ['get', 'sel'], 3, ['get', 'approx'], 2, 0],
      // Dark text on amber for contrast
      'text-color': ['case', ['get', 'approx'], ['get', 'color'], ['==', ['get', 'p'], 'minor'], '#212529', '#ffffff'],
      'icon-opacity': ['case', ['get', 'dim'], 0.25, 1],
      'text-opacity': ['case', ['get', 'dim'], 0.3, 1],
    },
  });
}

function wireInteractions() {
  const pointer = (on) => () => { map.getCanvas().style.cursor = on ? 'pointer' : ''; };
  for (const layer of ['train-dots', 'train-labels', 'stations', 'signals']) {
    map.on('mouseenter', layer, pointer(true));
    map.on('mouseleave', layer, pointer(false));
  }
  map.on('click', (e) => {
    const pad = 6;
    const box = [[e.point.x - pad, e.point.y - pad], [e.point.x + pad, e.point.y + pad]];
    const layers = ['train-labels', 'train-dots', 'stations'].filter((l) => map.getLayer(l));
    const hits = map.queryRenderedFeatures(box, { layers });
    const train = hits.find((f) => f.layer.id !== 'stations' && !f.properties.dim) || hits.find((f) => f.layer.id !== 'stations');
    if (train) return emit('select-train', { id: train.properties.id, fly: false });
    const st = hits.find((f) => f.layer.id === 'stations');
    if (st) return emit('select-station', { crs: st.properties.crs, fly: false });
    const sig = map.getLayer('signals') && map.queryRenderedFeatures(box, { layers: ['signals'] })[0];
    if (sig) {
      const p = sig.properties;
      const dir = { f: 'facing forward along the line', b: 'facing backward along the line' }[p.d] || '';
      new mapboxgl.Popup({ closeButton: true, maxWidth: '240px' })
        .setLngLat(sig.geometry.coordinates)
        .setHTML(`<b>${p.r ? `Signal ${esc(p.r)}` : 'Signal (no number mapped)'}</b><br>${esc(SIGNAL_TYPES[p.t]?.label || 'Signal')}${dir ? `<br><small>${dir}</small>` : ''}<br><small>Source: OpenStreetMap</small>`)
        .addTo(map);
    }
  });
  map.on('dragstart', () => { if (state.follow) emit('follow', false); });
}

// ---- Stations ----
export function refreshStations() {
  if (!ready) return;
  const sel = state.view.type === 'station' ? state.view.crs : null;
  map.getSource('stations')?.setData({
    type: 'FeatureCollection',
    features: state.stations.map((s) => ({
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [s.lo, s.la] },
      properties: { crs: s.c, name: s.n, sel: s.c === sel },
    })),
  });
}

// ---- Trains ----
// Positions snapped onto the track for display. Learned estimates lie on straight lines between
// stations and can be a km or two off a curving line; station / signal points are usually close.
const snapped = new Map(); // "lon,lat,radius" -> [lon, lat] | null (pending: undefined)
const SNAP_ZOOM = 9.5;
function displayPos(t, selId) {
  const raw = [t.lon, t.lat];
  const radius = t.precision === 'estimated' || t.precision === 'approx' ? 3000 : 400;
  const key = `${t.lon},${t.lat},${radius}`;
  if (snapped.has(key)) return snapped.get(key) || raw;
  const visible = t.id === selId || (ready && map.getZoom() >= SNAP_ZOOM && map.getBounds().contains(raw));
  if (!visible) return raw;
  if (snapped.size > 20_000) snapped.clear();
  snapped.set(key, null);
  snapPoint(raw, radius).then((pt) => {
    if (!pt) return;
    snapped.set(key, pt);
    queueRefresh();
  }).catch(() => {});
  return raw;
}
let refreshQueued = false;
function queueRefresh() {
  if (refreshQueued) return;
  refreshQueued = true;
  setTimeout(() => { refreshQueued = false; refreshTrains(); }, 250);
}

/** Rebuild train features (visibility, dimming, selection) and start animations toward new positions. */
export function refreshTrains() {
  const now = performance.now();
  const nowWall = wallNow();
  const selId = state.view.type === 'train' ? state.view.id : null;
  const features = [];
  for (const t of state.trains.values()) {
    if (t.lat === null || t.lat === undefined) continue;
    if (!trainVisible(t) && t.id !== selId) continue;
    const calls = callsAtSelected(t, nowWall);
    if (!calls && !state.showOthers && t.id !== selId) continue;
    const target = displayPos(t, selId);
    let p = pos.get(t.id);
    if (!p) {
      p = { cur: target, to: target, from: target, start: now, dur: 0, last: now };
      pos.set(t.id, p);
    } else if (p.to[0] !== target[0] || p.to[1] !== target[1]) {
      // Zoomed out, a train's move is smaller than a pixel: jump instead of animating (saves battery)
      const zoomedOut = ready && map.getZoom() < 8 && t.id !== selId;
      const far = zoomedOut || Math.abs(p.cur[0] - target[0]) + Math.abs(p.cur[1] - target[1]) > 0.35 || document.hidden;
      p.from = p.cur;
      p.to = target;
      p.start = now;
      p.dur = far ? 0 : Math.min(30_000, Math.max(1_500, now - p.last));
      p.path = null;
      if (far) p.cur = target;
      p.last = now;
      // Selected train: follow the railway line instead of a straight line
      if (!far && t.id === selId) {
        const from = p.from;
        route(from, target).then((coords) => {
          if (coords && p.to === target && p.from === from) {
            p.path = pathFn(coords);
            if (!rafId) rafId = requestAnimationFrame(frame);
          }
        });
      }
    } else {
      p.last = now;
    }
    features.push({
      type: 'Feature',
      geometry: { type: 'Point', coordinates: p.cur },
      properties: {
        id: t.id, descr: t.descr, p: punctualityOf(t.details), color: PUNCTUALITY[punctualityOf(t.details)].color, approx: isApprox(t),
        sel: t.id === selId, dim: !calls,
        late: Math.max(0, t.details?.variation ?? 0),
      },
    });
  }
  for (const id of pos.keys()) if (!state.trains.has(id)) pos.delete(id);
  trainFC = { type: 'FeatureCollection', features };
  if (ready) map.getSource('trains')?.setData(trainFC);
  if (!rafId) rafId = requestAnimationFrame(frame);
}

function frame(ts) {
  rafId = 0;
  let moving = false;
  if (ts - lastFrame >= 120) {
    lastFrame = ts;
    const now = performance.now();
    for (const f of trainFC.features) {
      const p = pos.get(f.properties.id);
      if (!p || p.dur === 0 || (p.cur[0] === p.to[0] && p.cur[1] === p.to[1])) continue;
      const k = Math.min(1, (now - p.start) / p.dur);
      p.cur = k >= 1 ? p.to : p.path ? p.path(k) : [p.from[0] + (p.to[0] - p.from[0]) * k, p.from[1] + (p.to[1] - p.from[1]) * k];
      f.geometry.coordinates = p.cur;
      moving = true;
    }
    if (moving && ready) map.getSource('trains')?.setData(trainFC);
    if (moving && state.follow && state.view.type === 'train') {
      const p = pos.get(state.view.id);
      if (p) map.setCenter(p.cur);
    }
  } else {
    moving = trainFC.features.some((f) => { const p = pos.get(f.properties.id); return p && p.dur && (p.cur[0] !== p.to[0] || p.cur[1] !== p.to[1]); });
  }
  if (moving) rafId = requestAnimationFrame(frame);
}

export function trainScreenPos(id) {
  const p = pos.get(id);
  return p ? p.cur : null;
}

const trailRoutes = new Map(); // "lon,lat>lon,lat" -> Promise(coords | null)
let trailToken = 0;
export function showTrail(t) {
  if (!ready) return;
  const token = ++trailToken;
  const set = (coords) => {
    const data = { type: 'FeatureCollection', features: [] };
    if (coords.length > 1) {
      data.features.push({ type: 'Feature', geometry: { type: 'LineString', coordinates: coords }, properties: { color: PUNCTUALITY[punctualityOf(t.details)].color } });
    }
    map.getSource('trail')?.setData(data);
  };
  if (!t || !(t.history?.length > 1)) return set([]);
  const raw = t.history.map(([la, lo]) => [lo, la]);
  set(raw); // straight lines first, then along the track as routes arrive
  Promise.all(raw.map((p) => snapPoint(p, 3000).then((q) => q || p, () => p))).then((pts) => Promise.all(pts.slice(1).map((b, i) => {
    const a = pts[i];
    const key = `${a}>${b}`;
    if (!trailRoutes.has(key)) trailRoutes.set(key, route(a, b).catch(() => null));
    return trailRoutes.get(key).then((r) => r || [a, b]);
  }))).then((segs) => {
    if (token !== trailToken) return;
    set(segs.flatMap((s, i) => (i ? s.slice(1) : s)));
  });
}

export function flyTo(lon, lat, zoom) {
  if (!map) return;
  const mobile = innerWidth <= 720;
  map.flyTo({
    center: [lon, lat],
    zoom: Math.max(map.getZoom(), zoom),
    duration: 900,
    padding: mobile ? { bottom: innerHeight * 0.45, top: 70 } : { left: 400, top: 20 },
  });
}

export function fitStations(points) {
  if (!map || points.length < 2) return;
  const b = new mapboxgl.LngLatBounds();
  for (const p of points) b.extend(p);
  const mobile = innerWidth <= 720;
  map.fitBounds(b, { maxZoom: 12, duration: 900, padding: mobile ? { top: 80, bottom: innerHeight * 0.5, left: 30, right: 30 } : { left: 420, top: 60, right: 60, bottom: 60 } });
}
