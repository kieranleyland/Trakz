/* global maplibregl, mapboxgl */
// Mapbox GL map: background style, stations layer, live trains layer (smoothly animated), trail.
import { state, emit, isApprox, callsAtSelected, trainVisible } from './state.js';
import { wallNow, wallDate, dateWallMs, storage, esc, punctualityOf, PUNCTUALITY, getJSON } from './util.js';
import { hcIndex } from './timetable.js';
import { mapLabel } from './maplabel.js';
import { route, pathFn, snapPoint, meters } from './rail.js';

const cfg0 = window.TRAKZ_CONFIG || {};
// Mapbox when the site has a Mapbox token (and its library loaded); otherwise MapLibre with OpenFreeMap (free, no key)
const MB = !!(cfg0.mapboxToken && window.mapboxgl);
const gl = MB ? window.mapboxgl : window.maplibregl;
export const STYLES = MB ? {
  streets: { label: 'Streets', url: 'mapbox://styles/mapbox/streets-v12' },
  light: { label: 'Light', url: 'mapbox://styles/mapbox/light-v11' },
  dark: { label: 'Dark', url: 'mapbox://styles/mapbox/dark-v11' },
  satellite: { label: 'Satellite', url: 'mapbox://styles/mapbox/satellite-streets-v12' },
} : {
  streets: { label: 'Streets', url: 'https://tiles.openfreemap.org/styles/liberty' },
  light: { label: 'Light', url: 'https://tiles.openfreemap.org/styles/positron' },
  dark: { label: 'Dark', url: 'https://tiles.openfreemap.org/styles/dark' },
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
const FONT = MB ? ['DIN Pro Bold', 'Arial Unicode MS Bold'] : ['Noto Sans Bold']; // fonts each glyph server has

let map = null;
let ready = false;
const pos = new Map(); // train id -> { cur: [lon, lat], from, to, start, dur, last }
let rafId = 0;
let lastFrame = 0;

export const getMap = () => map;

let curStyle = 'streets'; // the background shown now (dark ones get light outlines on the icons)
export function initMap(container, cfg) {
  if (!gl) throw new Error('Map library failed to load');
  if (MB) gl.accessToken = cfg0.mapboxToken;
  const dark = document.documentElement.dataset.theme === 'dark';
  // Inside Trakz Journeys the background follows its light / dark mode, not a style picked here
  const embed = document.documentElement.classList.contains('embed');
  const want = embed ? (dark ? 'dark' : 'streets') : storage.get('trakz.style', dark ? 'dark' : 'streets');
  const styleKey = STYLES[want] ? want : dark ? 'dark' : 'streets';
  curStyle = styleKey;
  map = new gl.Map({
    container,
    style: cfg.style || (STYLES[styleKey] || STYLES.streets).url,
    bounds: UK_BOUNDS,
    fitBoundsOptions: { padding: 20 },
    minZoom: 4.5,
    // Darwin's licence asks for attribution to National Rail; positions come from Network Rail's open data
    attributionControl: MB ? { customAttribution: 'Train data: National Rail, Network Rail. Contains public sector information licensed under the Open Government Licence v3.0' } : { compact: true, customAttribution: 'Train data: National Rail, Network Rail. Contains public sector information licensed under the Open Government Licence v3.0' },
    ...(MB ? { projection: 'mercator' } : {}),
  });
  window.__trakzMap = map; // handle for automated screenshots / debugging
  // Inside the site's pages: zoom and your location as on a train's map there (top right, following you)
  const at = embed ? 'top-right' : 'bottom-right';
  map.addControl(new gl.NavigationControl({ showCompass: false }), at);
  map.addControl(new gl.GeolocateControl(embed
    ? { positionOptions: { enableHighAccuracy: true }, trackUserLocation: true, showAccuracyCircle: true, fitBoundsOptions: { maxZoom: 12 } }
    : { positionOptions: { enableHighAccuracy: false }, showUserHeading: false }), at);
  map.on('style.load', () => {
    addLayers();
    ready = true;
    refreshStations();
    refreshTrains();
    if (map.getZoom() >= FULL_LABEL_ZOOM - 0.5) loadDests();
    emit('map-ready');
  });
  map.on('error', (e) => console.warn('[map]', e.error?.message || e));
  map.on('moveend', () => {
    if (map.getZoom() >= ESTIMATE_ZOOM) queueRefresh();
    if (map.getZoom() >= FULL_LABEL_ZOOM - 0.5) loadDests();
    // Signals layer on but nothing mapped here: say so (OpenStreetMap coverage is patchy)
    if (overlayOn('signals') && map.getZoom() >= 12 && map.getLayer('signals')) {
      loadTdSignals();
      map.once('idle', () => {
        if (!map.queryRenderedFeatures({ layers: ['signals', 'td-signals'].filter((l) => map.getLayer(l)) }).length) emit('toast', 'No signals known here yet');
      });
    }
  });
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

// Signals with no position in OpenStreetMap: the Train Describer's signal berths, placed where trains
// show them to be (learned from many trains passing), fetched for the area in view
let tdSeq = 0;
async function loadTdSignals() {
  if (!ready || !overlayOn('signals') || map.getZoom() < 12) return;
  const b = map.getBounds();
  const bbox = [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()].map((x) => x.toFixed(4)).join(',');
  const seq = ++tdSeq;
  try {
    const r = await fetch(`/api/berths?bbox=${bbox}`);
    if (!r.ok || seq !== tdSeq) return;
    const { berths = [] } = await r.json();
    map.getSource('td-signals')?.setData({ type: 'FeatureCollection', features: berths.map(([area, berth, lat, lon, ref]) => ({
      type: 'Feature', geometry: { type: 'Point', coordinates: [lon, lat] }, properties: { area, berth, r: ref || berth },
    })) });
  } catch { /* offline */ }
}

export function setOverlay(key, on) {
  storage.set(`trakz.overlay.${key}`, on);
  if (!ready) return;
  for (const id of [key, 'signal-labels', 'td-signals', 'td-signal-labels']) if (map.getLayer(id) && (id === key || key === 'signals')) map.setLayoutProperty(id, 'visibility', on ? 'visible' : 'none');
  if (on && key === 'signals') { loadSignals(); loadTdSignals(); }
}
export const isOverlayOn = overlayOn;

export function setStyle(key, remember = true) {
  if (!map || !STYLES[key]) return;
  if (remember) storage.set('trakz.style', key);
  if (key === curStyle) return;
  curStyle = key;
  ready = false;
  map.setStyle(STYLES[key].url);
}

// Zoom levels (FlightRadar24-style: trains visible from afar, detail as you zoom in)
const STATION_ZOOM = 9; // station dots
const STATION_LABEL_ZOOM = 11.5; // station names
const TRAIN_LABEL_ZOOM = 11; // headcodes next to trains
const FULL_LABEL_ZOOM = 10; // inside the site: the headcode alone until here, then the full label

// Signed distance field images (MapLibre's SDF convention: 0.75 at the edge, 1/8 of value per image pixel) so the icons stay smooth at any size and the halo has room. Built from geometry, not pixels.
const SDF_R = 8;
function sdfImage(size, inside, dist) {
  const data = new Uint8ClampedArray(size * size * 4);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const px = x + 0.5, py = y + 0.5;
    const d = (inside(px, py) ? 1 : -1) * dist(px, py);
    const a = Math.max(0, Math.min(1, 0.75 + d / SDF_R));
    const i = (y * size + x) * 4;
    data[i] = data[i + 1] = data[i + 2] = 255; data[i + 3] = Math.round(a * 255);
  }
  return { width: size, height: size, data };
}
const segDist = (px, py, [ax, ay], [bx, by]) => {
  const dx = bx - ax, dy = by - ay;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(px - ax - t * dx, py - ay - t * dy);
};
const polyImage = (size, pts) => sdfImage(size,
  (px, py) => { let c = false; for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) { const [xi, yi] = pts[i], [xj, yj] = pts[j]; if ((yi > py) !== (yj > py) && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) c = !c; } return c; },
  (px, py) => Math.min(...pts.map((a, i) => segDist(px, py, a, pts[(i + 1) % pts.length]))));
// Arrow pointing up (north); rotated to the train's direction. A broad arrowhead with a shallow notch.
const arrowImage = () => { const o = 8, n = 48; return polyImage(n + 2 * o, [[o + n / 2, o + 3], [o + n - 5, o + n - 5], [o + n / 2, o + n - 15], [o + 5, o + n - 5]]); };
const dotImage = () => { const c = 32; return sdfImage(64, (x, y) => Math.hypot(x - c, y - c) < 13, (x, y) => Math.abs(Math.hypot(x - c, y - c) - 13)); };

function addLayers() {
  // Inside the site's Live map page: every train's headcode on a square tag beside its arrow once zoomed in
  const tags = document.documentElement.classList.contains('embed');
  if (!map.hasImage('train-arrow')) map.addImage('train-arrow', arrowImage(), { sdf: true, pixelRatio: 2 });
  if (!map.hasImage('train-dot')) map.addImage('train-dot', dotImage(), { sdf: true, pixelRatio: 2 });
  const dark = curStyle === 'dark';
  const ink = dark ? '#f1f3f5' : '#1d1b20';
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
  // Train Describer signals not in OpenStreetMap: hollow, as their position is approximate
  map.addSource('td-signals', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
  map.addLayer({
    id: 'td-signals', type: 'circle', source: 'td-signals', minzoom: 12, layout: { visibility: sigVis },
    paint: {
      'circle-radius': ['interpolate', ['linear'], ['zoom'], 12, 2.5, 16, 5],
      'circle-color': paper, 'circle-stroke-color': '#6b7280', 'circle-stroke-width': 1.6,
    },
  }, 'signals');
  map.addLayer({
    id: 'td-signal-labels', type: 'symbol', source: 'td-signals', minzoom: 14.5, layout: {
      visibility: sigVis, 'text-field': ['get', 'r'], 'text-font': FONT, 'text-size': 10,
      'text-offset': [0, -1.1], 'text-anchor': 'bottom', 'text-optional': true,
    },
    paint: { 'text-color': '#6b7280', 'text-halo-color': paper, 'text-halo-width': 1.4 },
  });
  if (overlayOn('signals')) { loadSignals(); loadTdSignals(); }

  map.addSource('stations', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
  map.addSource('trail', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
  // Only the trains that changed are sent after this (see sendTrains)
  map.addSource('trains', { type: 'geojson', data: { type: 'FeatureCollection', features: [...feats.values()] } });

  map.addLayer({
    id: 'stations', type: 'circle', source: 'stations', minzoom: STATION_ZOOM,
    paint: {
      'circle-radius': ['interpolate', ['linear'], ['zoom'], STATION_ZOOM, 2.5, 13, 5, 16, 7],
      'circle-color': ['case', ['get', 'sel'], '#0061a4', paper],
      'circle-stroke-color': ['case', ['get', 'sel'], '#ffffff', ink],
      'circle-stroke-width': ['interpolate', ['linear'], ['zoom'], STATION_ZOOM, 1, 13, 1.6],
      'circle-opacity': ['interpolate', ['linear'], ['zoom'], STATION_ZOOM, 0, STATION_ZOOM + 0.6, 1],
      'circle-stroke-opacity': ['interpolate', ['linear'], ['zoom'], STATION_ZOOM, 0, STATION_ZOOM + 0.6, 1],
    },
  });
  map.addLayer({
    id: 'station-labels', type: 'symbol', source: 'stations', minzoom: STATION_LABEL_ZOOM,
    layout: {
      'text-field': ['get', 'name'], 'text-font': FONT, 'text-size': 12, 'text-offset': [0, 1.1], 'text-anchor': 'top',
      'text-optional': true,
    },
    paint: { 'text-color': ink, 'text-halo-color': paper, 'text-halo-width': 1.5 },
  });
  // Experimental (Settings): the whole rail network picked out, from the base map's own railway lines
  const src = map.getStyle().sources || {};
  const rail = src.composite ? { source: 'composite', 'source-layer': 'road', filter: ['match', ['get', 'class'], ['major_rail', 'minor_rail'], true, false] }
    : src.openmaptiles ? { source: 'openmaptiles', 'source-layer': 'transportation', filter: ['==', ['get', 'class'], 'rail'] } : null;
  if (rail) map.addLayer({
    id: 'rail-net', type: 'line', ...rail, layout: { 'line-cap': 'round', 'line-join': 'round', visibility: railNetOn() ? 'visible' : 'none' },
    paint: { 'line-color': dark ? '#8fb8ff' : '#0061a4', 'line-opacity': 0.7, 'line-width': ['interpolate', ['linear'], ['zoom'], 5, 0.8, 10, 2, 14, 3.5] },
  }, 'stations');
  map.addLayer({
    id: 'trail', type: 'line', source: 'trail',
    paint: { 'line-color': ['get', 'color'], 'line-width': 4, 'line-opacity': 0.6, 'line-dasharray': [1.5, 1.5] },
  });
  // Selected train: a ring under it
  map.addLayer({
    id: 'train-sel', type: 'circle', source: 'trains', filter: ['==', ['get', 'sel'], true],
    paint: { 'circle-radius': 15, 'circle-color': 'rgba(0,97,164,0.18)', 'circle-stroke-color': '#0061a4', 'circle-stroke-width': 2 },
  });
  // Trains at every zoom: arrows pointing the way they're going, coloured by punctuality
  map.addLayer({
    id: 'trains', type: 'symbol', source: 'trains',
    layout: {
      'icon-image': ['case', ['>=', ['get', 'hd'], 0], 'train-arrow', 'train-dot'],
      'icon-rotate': ['max', ['get', 'hd'], 0],
      'icon-rotation-alignment': 'map',
      'icon-size': ['interpolate', ['linear'], ['zoom'], 5, ['case', ['get', 'sel'], 1, 0.62], 9, ['case', ['get', 'sel'], 1.3, 0.9], 13, ['case', ['get', 'sel'], 1.5, 1.15]],
      'icon-allow-overlap': true,
      'icon-ignore-placement': true,
      'symbol-sort-key': ['case', ['get', 'sel'], 3, ['get', 'dim'], 0, ['get', 'approx'], 1, 2],
    },
    paint: {
      'icon-color': ['get', 'color'],
      'icon-halo-color': ink,
      'icon-halo-width': 1.6,
      'icon-halo-blur': 0,
      'icon-opacity': ['case', ['get', 'dim'], 0.2, ['get', 'approx'], 0.6, 1],
    },
  });
  // Beside Trakz Journeys' Departures: a card for each train on the board, as Journeys' maps (name, then time and platform)
  if (!map.hasImage('lbl-card')) map.addImage('lbl-card', cardImage(dark), { pixelRatio: 2, stretchX: [[24, 40]], stretchY: [[24, 40]], content: [14, 12, 50, 52] });
  map.addLayer({
    id: 'train-cards', type: 'symbol', source: 'trains', minzoom: 8, filter: ['has', 'lt'],
    layout: {
      'text-field': ['format', ['get', 'lt'], { 'font-scale': 1 }, '\n', {}, ['get', 'ls'], { 'font-scale': 0.86, 'text-color': dark ? '#b4b8be' : '#5c6066' }],
      'text-font': FONT, 'text-size': 12, 'text-anchor': 'left', 'text-justify': 'left', 'text-offset': [1.6, 0], 'text-line-height': 1.35,
      'icon-image': 'lbl-card', 'icon-text-fit': 'both', 'icon-text-fit-padding': [5, 9, 6, 9], 'icon-anchor': 'left',
      'text-optional': false, 'symbol-sort-key': ['case', ['get', 'sel'], 0, 1],
    },
    paint: { 'text-color': dark ? '#edebe6' : '#1a1c1e', 'text-opacity': ['case', ['get', 'dim'], 0.4, 1], 'icon-opacity': ['case', ['get', 'dim'], 0.4, 1] },
  });
  // Zoomed in: a card beside each train: headcode, first and last station codes, then the next station
  const grey = dark ? '#a3a7ad' : '#5c6066';
  const lateInk = ['case', ['==', ['get', 'p'], 'major'], dark ? '#ff7a70' : '#b3261e', ['==', ['get', 'p'], 'minor'], dark ? '#f0b357' : '#8a5300', grey];
  const full = ['case', ['!=', ['get', 'ms'], ''],
    ['format', ['get', 'mt'], { 'font-scale': 1 }, '\n', {},
      ['get', 'ms'], { 'font-scale': 0.86, 'text-color': ['case', ['==', ['get', 'ms'], 'Cancelled'], lateInk, grey] },
      ['get', 'mc'], { 'font-scale': 0.86, 'text-color': lateInk }],
    ['get', 'mt']];
  map.addLayer({
    id: 'train-mcards', type: 'symbol', source: 'trains', minzoom: tags ? 9 : TRAIN_LABEL_ZOOM, filter: tags ? ['!', ['has', 'lt']] : ['all', ['!', ['has', 'lt']], ['has', 'mt']],
    layout: {
      'text-field': tags ? ['step', ['zoom'], ['get', 'descr'], FULL_LABEL_ZOOM, full] : full,
      'text-font': FONT, 'text-size': 12, 'text-anchor': 'left', 'text-justify': 'left', 'text-offset': [1.6, 0], 'text-line-height': 1.35, 'text-max-width': 30,
      'icon-image': 'lbl-card', 'icon-text-fit': 'both', 'icon-text-fit-padding': [5, 9, 6, 9], 'icon-anchor': 'left',
      'symbol-sort-key': ['case', ['get', 'sel'], 0, 1],
    },
    paint: { 'text-color': dark ? '#edebe6' : '#1a1c1e', 'text-opacity': ['case', ['get', 'dim'], 0.4, 1], 'icon-opacity': ['case', ['get', 'dim'], 0.4, 1] },
  });
  // Trains with nothing known but their headcode: the headcode beside the train
  map.addLayer({
    id: 'train-labels', type: 'symbol', source: 'trains', minzoom: TRAIN_LABEL_ZOOM, filter: tags ? ['has', 'none'] : ['all', ['!', ['has', 'lt']], ['!', ['has', 'mt']]],
    layout: {
      'text-field': ['case',
        ['>=', ['get', 'late'], 2], ['concat', ['get', 'descr'], ' +', ['to-string', ['get', 'late']]],
        ['get', 'descr']],
      'text-font': FONT, 'text-size': 11.5, 'text-anchor': 'left', 'text-offset': [1.1, 0],
      'text-optional': true,
      'symbol-sort-key': ['case', ['get', 'sel'], 0, 1],
    },
    paint: {
      'text-color': ['case', ['==', ['get', 'p'], 'major'], '#b3261e', ['==', ['get', 'p'], 'minor'], '#8a5a00', ink],
      'text-halo-color': paper, 'text-halo-width': 1.6,
      'text-opacity': ['case', ['get', 'dim'], 0.3, 1],
    },
  });
}

/** A rounded card for map labels (stretched around the text). */
function cardImage(dark) {
  const c = document.createElement('canvas');
  c.width = 64; c.height = 64;
  const g = c.getContext('2d');
  g.shadowColor = 'rgba(0,0,0,.22)'; g.shadowBlur = 5; g.shadowOffsetY = 1;
  g.fillStyle = dark ? '#1e2124' : '#ffffff';
  g.beginPath();
  g.roundRect(6, 5, 52, 52, 14);
  g.fill();
  return g.getImageData(0, 0, 64, 64);
}

function wireInteractions() {
  const pointer = (on) => () => { map.getCanvas().style.cursor = on ? 'pointer' : ''; };
  for (const layer of ['trains', 'train-labels', 'train-cards', 'train-mcards', 'stations', 'signals']) {
    map.on('mouseenter', layer, pointer(true));
    map.on('mouseleave', layer, pointer(false));
  }
  map.on('click', (e) => {
    const pad = 6;
    const box = [[e.point.x - pad, e.point.y - pad], [e.point.x + pad, e.point.y + pad]];
    const layers = ['trains', 'train-labels', 'train-cards', 'train-mcards', 'stations'].filter((l) => map.getLayer(l));
    const hits = map.queryRenderedFeatures(box, { layers });
    const train = hits.find((f) => f.layer.id !== 'stations' && !f.properties.dim) || hits.find((f) => f.layer.id !== 'stations');
    if (train) return emit('select-train', { id: train.properties.id, fly: false });
    const st = hits.find((f) => f.layer.id === 'stations');
    if (st) return emit('select-station', { crs: st.properties.crs, fly: false });
    const sig = map.getLayer('signals') && map.queryRenderedFeatures(box, { layers: ['signals'] })[0];
    const td = !sig && map.getLayer('td-signals') && map.queryRenderedFeatures(box, { layers: ['td-signals'] })[0];
    if (td) {
      const p = td.properties;
      new gl.Popup({ closeButton: true, maxWidth: '260px' })
        .setLngLat(td.geometry.coordinates)
        .setHTML(`<b>Signal ${esc(p.r)}</b><br><small>Train Describer area ${esc(p.area)}, berth ${esc(p.berth)}. Approximate position, worked out from trains passing it; not yet in OpenStreetMap.</small>`)
        .addTo(map);
      return;
    }
    if (!sig) return emit('map-blank');
    if (sig) {
      const p = sig.properties;
      const dir = { f: 'facing forward along the line', b: 'facing backward along the line' }[p.d] || '';
      new gl.Popup({ closeButton: true, maxWidth: '240px' })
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
const FOLLOW_ZOOM = 11; // from here, every train in view moves along the track
const ESTIMATE_ZOOM = 8; // estimates can be a km or more off: put them on the track from further out
const PENDING = 'pending';
/** Display position for a train: on the track where known. Returns null while a snap is still being worked
 * out for a train that is already shown, so it waits there instead of hopping off the track and back. */
function displayPos(t, selId, shown) {
  const raw = [t.lon, t.lat];
  const est = t.precision === 'estimated';
  const radius = est || t.precision === 'approx' ? 3000 : 400;
  const key = `${t.lon},${t.lat},${radius},${est ? t.location : ''}`;
  if (snapped.has(key)) {
    const v = snapped.get(key);
    return v === PENDING ? (shown ? null : raw) : v || raw;
  }
  const visible = t.id === selId || (ready && map.getZoom() >= (est ? ESTIMATE_ZOOM : SNAP_ZOOM) && map.getBounds().contains(raw));
  if (!visible) return raw;
  if (snapped.size > 20_000) snapped.clear();
  snapped.set(key, PENDING);
  (est ? alongSegment(t).then((pt) => pt || snapPoint(raw, radius)) : snapPoint(raw, radius)).then((pt) => {
    snapped.set(key, pt || null);
    queueRefresh(t.id);
  }).catch(() => { snapped.set(key, null); queueRefresh(t.id); });
  return shown ? null : raw;
}

// How exact each kind of position is: a rougher one shouldn't pull a train back from a better one
const RANK = { signal: 3, berth: 3, estimated: 2, approx: 1 };
const rankOf = (t) => RANK[t.precision] ?? 0;
const HOLD_MS = 120_000; // a train that really has turned round is believed after this long
const HOLD_KM = 3;
/** Should this new position be ignored for now? Small moves backwards, or to a rougher position nearby. */
function holdBack(p, t, target, now) {
  const d = meters(p.to, target) / 1000;
  if (d > HOLD_KM || d < 0.05) { p.held = 0; return false; }
  const back = p.hd >= 0 && Math.abs(((bearing(p.to, target) - p.hd + 540) % 360) - 180) > 120;
  const rougher = rankOf(t) < (p.rank ?? 0) && now - (p.rankAt ?? 0) < HOLD_MS;
  if (!back && !rougher) { p.held = 0; return false; }
  p.held ||= now;
  if (now - p.held > HOLD_MS) { p.held = 0; return false; }
  return true;
}

// Estimated positions are placed on the straight line between the two places in their label
// ("Hitchin – Stevenage"). Put them the same fraction of the way along the railway between those places.
let stationByName = null;
const stationNamed = (n) => {
  stationByName ??= new Map(state.stations.map((st) => [st.n.toLowerCase(), st]));
  return stationByName.get(n.trim().toLowerCase()) || null;
};
const segmentPaths = new Map(); // "CRS|CRS" -> Promise(pathFn | null)
const MAX_ESTIMATE_SHIFT_M = 6000;
async function alongSegment(t) {
  const names = (t.location || '').split(' – ');
  if (names.length !== 2) return null;
  const a = stationNamed(names[0]);
  const b = stationNamed(names[1]);
  if (!a || !b || a === b) return null;
  const A = [a.lo, a.la];
  const B = [b.lo, b.la];
  const k = `${a.c}|${b.c}`;
  if (!segmentPaths.has(k)) segmentPaths.set(k, route(A, B).then((c) => (c ? pathFn(c) : null), () => null));
  const along = await segmentPaths.get(k);
  if (!along) return null;
  const cos = Math.cos((t.lat * Math.PI) / 180);
  const dx = (B[0] - A[0]) * cos, dy = B[1] - A[1];
  const px = (t.lon - A[0]) * cos, py = t.lat - A[1];
  const len2 = dx * dx + dy * dy;
  if (!len2) return null;
  const pt = along(Math.max(0, Math.min(1, (px * dx + py * dy) / len2)));
  return meters([t.lon, t.lat], pt) <= MAX_ESTIMATE_SHIFT_M ? pt : null;
}
let refreshQueued = null; // null: nothing queued; Set: these trains; 'all': everything
function queueRefresh(id = null) {
  if (refreshQueued === 'all') return;
  if (id === null) refreshQueued = 'all';
  else (refreshQueued ??= new Set()).add(id);
  if (queueRefresh.timer) return;
  queueRefresh.timer = setTimeout(() => {
    const q = refreshQueued;
    refreshQueued = null;
    queueRefresh.timer = 0;
    refreshTrains(q === 'all' ? null : q);
  }, 250);
}

const feats = new Map(); // train id -> GeoJSON feature on the map
/** Changed trains to the map: removed (no geometry) or replaced, by feature id; the whole set if that fails. */
function sendTrains(updates) {
  const src = map.getSource('trains');
  if (!src) return;
  try {
    if (MB) throw new Error('send the whole set'); // Mapbox's updateData works differently
    src.updateData({ remove: updates.map((f) => f.id), add: updates.filter((f) => f.geometry) });
  } catch {
    src.setData({ type: 'FeatureCollection', features: [...feats.values()] });
  }
}
const fids = new Map(); // train id -> numeric feature id (updateData needs numeric ids)
let nextFid = 1;
const fidOf = (id) => fids.get(id) ?? (fids.set(id, nextFid++), fids.get(id));
const bearing = (a, b) => {
  const toRad = (d) => (d * Math.PI) / 180;
  const y = Math.sin(toRad(b[0] - a[0])) * Math.cos(toRad(b[1]));
  const x = Math.cos(toRad(a[1])) * Math.sin(toRad(b[1])) - Math.sin(toRad(a[1])) * Math.cos(toRad(b[1])) * Math.cos(toRad(b[0] - a[0]));
  return Math.round(((Math.atan2(y, x) * 180) / Math.PI + 360) % 360);
};

/** Work out one train's feature (or null if it shouldn't be shown) and update its animation. */
function featureFor(t, now, nowWall, selId) {
  if (t.lat === null || t.lat === undefined) return null;
  if (!trainVisible(t) && t.id !== selId) return null;
  const calls = callsAtSelected(t, nowWall);
  if (!calls && !state.showOthers && t.id !== selId) return null;
  let p = pos.get(t.id);
  let target = displayPos(t, selId, Boolean(p));
  if (!p) {
    p = { cur: target, to: target, from: target, start: now, dur: 0, last: now, hd: t.heading ?? -1, rank: rankOf(t), rankAt: now };
    pos.set(t.id, p);
  }
  if (!target || (target !== p.to && t.id !== selId && holdBack(p, t, target, now))) target = p.to;
  else if (rankOf(t) >= (p.rank ?? 0) || now - (p.rankAt ?? 0) >= HOLD_MS) { p.rank = rankOf(t); p.rankAt = now; }
  if (p.to[0] !== target[0] || p.to[1] !== target[1]) {
    // Zoomed out, a train's move is smaller than a pixel: jump instead of animating (saves battery)
    const zoomedOut = ready && map.getZoom() < 8 && t.id !== selId;
    const far = zoomedOut || Math.abs(p.cur[0] - target[0]) + Math.abs(p.cur[1] - target[1]) > 0.35 || document.hidden;
    if (Math.abs(p.to[0] - target[0]) + Math.abs(p.to[1] - target[1]) > 0.0005) p.hd = bearing(p.to, target);
    p.from = p.cur;
    p.to = target;
    p.start = now;
    p.dur = far ? 0 : Math.min(30_000, Math.max(1_500, now - p.last));
    p.path = null;
    if (far) p.cur = target;
    p.last = now;
    if (!far) animating.add(t.id);
    // Selected train, or any train in view when zoomed in: follow the railway line, not a straight line
    if (!far && (t.id === selId || (ready && map.getZoom() >= FOLLOW_ZOOM && map.getBounds().contains(target)))) {
      const from = p.from;
      route(from, target).then((coords) => {
        if (coords && p.to === target && p.from === from) {
          p.path = pathFn(coords);
          kick();
        }
      });
    }
  } else {
    p.last = now;
  }
  if (p.hd < 0 && Number.isFinite(t.heading)) p.hd = t.heading;
  const punct = punctualityOf(t.details);
  return {
    type: 'Feature',
    id: fidOf(t.id),
    geometry: { type: 'Point', coordinates: p.cur },
    properties: {
      id: t.id, descr: t.descr, p: punct, color: PUNCTUALITY[punct].color, approx: isApprox(t),
      sel: t.id === selId, dim: !calls, hd: p.hd ?? -1,
      late: Math.max(0, t.details?.variation ?? 0),
      ...labelOf(t),
      ...cardOf(t),
    },
  };
}

// Where each train is going, for its label: the timetable's dest.json for each day ("uid" -> "Inverness, Aberdeen
// and Fort William"), loaded when the map is first zoomed in far enough to show labels
const destDays = new Map(); // date -> { uid: destination } (null while loading)
const loadDay = (d) => {
  if (destDays.has(d)) return;
  destDays.set(d, null);
  getJSON(`/tt/${d}/dest.json`).then((x) => { destDays.set(d, x || {}); refreshTrains(); }).catch(() => destDays.set(d, {}));
};
// Trains the feed hasn't linked to the timetable: by headcode, when exactly one timetabled train with that
// headcode is running now (yesterday's or today's). Several, or none: no destination, rather than a guess.
const byHc = new Map(); // train id -> { uid, date } | null
let hcBusy = false;
async function matchByHeadcode(ids) {
  if (hcBusy) return;
  hcBusy = true;
  try {
    const now = wallNow();
    const days = [wallDate(now - 86_400_000), wallDate(now)];
    const idx = await Promise.all(days.map((d) => hcIndex(d)));
    let changed = false;
    for (const id of ids) {
      const t = state.trains.get(id);
      if (!t) continue;
      const hits = [];
      days.forEach((d, n) => {
        const base = dateWallMs(d);
        for (const [uid, start, end] of idx[n][t.descr] || []) {
          if (now >= base + (start - 10) * 60_000 && now <= base + (end + 15) * 60_000) hits.push({ uid, date: d });
        }
      });
      const m = hits.length === 1 ? hits[0] : null;
      if (m) { loadDay(m.date); loadLabels(m.uid, m.date); }
      if (JSON.stringify(byHc.get(id) ?? null) !== JSON.stringify(m)) { byHc.set(id, m); changed = true; }
    }
    if (changed) refreshTrains();
  } finally { hcBusy = false; }
}
/** Zoomed in: load where the trains in view are going, then redraw them. */
function loadDests() {
  if (!ready || state.embedFilter?.labels?.size) return;
  const b = map.getBounds();
  const unlinked = [];
  for (const t of state.trains.values()) {
    if (t.lat == null || !b.contains([t.lon, t.lat])) continue;
    if (t.details?.uid && t.details.runDate) { loadDay(t.details.runDate); loadLabels(t.details.uid, t.details.runDate); }
    else if (/^[0-9][A-Z][0-9]{2}$/.test(t.descr || '')) unlinked.push(t.id);
  }
  if (unlinked.length) matchByHeadcode(unlinked);
}
// What the labels say, from the timetable's small files for them: "date/XX" -> { uid: entry } (null while loading)
const labelFiles = new Map();
let labelTimer = 0;
const loadLabels = (uid, date) => {
  const k = `${date}/${uid.slice(0, 2)}`;
  if (labelFiles.has(k)) return;
  labelFiles.set(k, null);
  getJSON(`/tt/${date}/map/${uid.slice(0, 2)}.json`).then((x) => labelFiles.set(k, x || {}), (e) => { if (e?.status === 404 || e instanceof SyntaxError) labelFiles.set(k, {}); else labelFiles.delete(k); })
    .then(() => { clearTimeout(labelTimer); labelTimer = setTimeout(() => refreshTrains(), 150); });
};
const placeName = (code) => state.stationByCrs?.get(code)?.n || code;
/** The label beside a train: "1S08 KGX–EDB", then "York 10:16 · Pl. 9" (its next station) and how late it is. */
function labelOf(t) {
  const d = t.details || {};
  const link = d.uid ? { uid: d.uid, date: d.runDate } : byHc.get(t.id);
  const e = link?.date ? labelFiles.get(`${link.date}/${link.uid.slice(0, 2)}`)?.[link.uid] : null;
  // Nothing known but the headcode: just that
  if (!t.details && !e) return document.documentElement.classList.contains('embed') ? { mt: t.descr, ms: '', mc: '' } : {};
  const l = mapLabel(t.descr, e, { base: link ? dateWallMs(link.date) : 0, now: wallNow(), late: d.variation || 0, cancelled: Boolean(d.cancelled), location: t.location, precision: t.precision }, placeName);
  return { mt: l.a, ms: l.b, mc: l.c };
}
// The next station moves on with the clock too, not only when a train is heard from
setInterval(() => { if (ready && !document.hidden && map.getZoom() >= FULL_LABEL_ZOOM) { loadDests(); refreshTrains(); } }, 30_000);

/** The train's card on the map's own page: "1S22 to Glasgow Central", then how late it is and where it is. */
function mainCard(t) {
  const d = t.details || {};
  const link = d.uid ? { uid: d.uid, date: d.runDate } : byHc.get(t.id);
  const to = link ? destDays.get(link.date)?.[link.uid] : null;
  // Nothing known but the headcode: the plain headcode label
  if (!t.details && !to) return {};
  const v = d.variation;
  const state1 = d.cancelled ? 'Cancelled' : v > 0 ? `${v} min late` : v < 0 ? `${-v} min early` : v === 0 ? 'On time' : '';
  const where = t.location ? `near ${t.location}` : '';
  return { mt: to ? `${t.descr} to ${to}` : t.descr, ms: [state1, where].filter(Boolean).join(' · ') };
}

/** What the site's info card shows for a train: "1S22 to Glasgow Central", then how late and where. */
export const trainCard = (t) => mainCard(t);

/** Beside Trakz Journeys' Departures: the board's label for this train (title and its time here), if it sent one. */
function cardOf(t) {
  const L = state.embedFilter?.labels;
  if (!L?.size) return {};
  const d = t.details;
  const v = (d?.uid && d.runDate && L.get(`${d.uid}@${d.runDate}`)) || L.get(`hc:${t.descr}`);
  return v ? { lt: v[0], ls: v[1] } : {};
}

const animating = new Set();
const kick = () => { if (!rafId) rafId = requestAnimationFrame(frame); };

/**
 * Update the trains on the map. With `changed` (ids), only those trains are recomputed and sent to
 * the map; without, everything is rebuilt (filters, selection or view changed).
 */
const perf = (window.__trakzPerf = { refreshMs: 0, refreshes: 0, frameMs: 0, frames: 0 });
export function refreshTrains(changed = null, removed = []) {
  const t0 = performance.now();
  try { refreshTrainsInner(changed, removed); } finally { perf.refreshMs += performance.now() - t0; perf.refreshes++; }
}
function refreshTrainsInner(changed, removed) {
  const now = performance.now();
  const nowWall = wallNow();
  const selId = state.view.type === 'train' ? state.view.id : null;
  if (!changed) {
    // Rebuild every feature, but keep trains that are mid-move moving: stopping them here would leave
    // them frozen part-way (e.g. between a rough position and the track) until their next update.
    feats.clear();
    for (const t of state.trains.values()) {
      const f = featureFor(t, now, nowWall, selId);
      if (f) feats.set(t.id, f);
    }
    for (const id of pos.keys()) if (!state.trains.has(id)) pos.delete(id);
    for (const id of animating) if (!feats.has(id)) animating.delete(id);
    if (ready) map.getSource('trains')?.setData({ type: 'FeatureCollection', features: [...feats.values()] });
  } else {
    const updates = [];
    for (const id of changed) {
      const t = state.trains.get(id);
      const f = t ? featureFor(t, now, nowWall, selId) : null;
      if (f) { feats.set(id, f); updates.push(f); }
      else if (feats.has(id)) { feats.delete(id); updates.push({ type: 'Feature', id: fidOf(id), geometry: null, properties: {} }); }
    }
    for (const id of removed) {
      pos.delete(id);
      animating.delete(id);
      if (feats.delete(id)) updates.push({ type: 'Feature', id: fidOf(id), geometry: null, properties: {} });
    }
    if (ready && updates.length) sendTrains(updates);
  }
  kick();
}

function frame(ts) {
  const t0 = performance.now();
  try { frameInner(ts); } finally { perf.frameMs += performance.now() - t0; perf.frames++; }
}
function frameInner(ts) {
  rafId = 0;
  if (!animating.size) return;
  if (ts - lastFrame >= 120) {
    lastFrame = ts;
    const now = performance.now();
    const updates = [];
    for (const id of animating) {
      const p = pos.get(id);
      const f = feats.get(id);
      if (!p || !f || p.dur === 0) { animating.delete(id); continue; }
      const k = Math.min(1, (now - p.start) / p.dur);
      const prev = p.cur;
      p.cur = k >= 1 ? p.to : p.path ? p.path(k) : [p.from[0] + (p.to[0] - p.from[0]) * k, p.from[1] + (p.to[1] - p.from[1]) * k];
      if (k >= 1) animating.delete(id);
      // Point the arrow along the way it's actually moving (round curves too, when following the line)
      if (Math.abs(p.cur[0] - prev[0]) + Math.abs(p.cur[1] - prev[1]) > 0.00002) { p.hd = bearing(prev, p.cur); f.properties = { ...f.properties, hd: p.hd }; }
      f.geometry = { type: 'Point', coordinates: p.cur };
      updates.push(f);
    }
    if (ready && updates.length) sendTrains(updates);
    if (state.follow && state.view.type === 'train') {
      const p = pos.get(state.view.id);
      if (p && animating.has(state.view.id)) map.setCenter(p.cur);
    }
  }
  if (animating.size) rafId = requestAnimationFrame(frame);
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
    padding: mobile ? { bottom: innerHeight * 0.45, top: 70 } : { left: 0, top: 0 },
  });
}

export function fitStations(points) {
  if (!map || points.length < 2) return;
  const b = new gl.LngLatBounds();
  for (const p of points) b.extend(p);
  const mobile = innerWidth <= 720;
  map.fitBounds(b, { maxZoom: 12, duration: 900, padding: mobile ? { top: 80, bottom: innerHeight * 0.5, left: 30, right: 30 } : { left: 60, top: 60, right: 60, bottom: 100 } });
}

/** Experimental: the rail network highlighted (Settings, shared with the rest of the site). */
const railNetOn = () => { try { return JSON.parse(localStorage.getItem('trakz.railNet')) === true; } catch { return false; } };
addEventListener('storage', (e) => { if (e.key === 'trakz.railNet' && map?.getLayer('rail-net')) map.setLayoutProperty('rail-net', 'visibility', railNetOn() ? 'visible' : 'none'); });
