// Central app state and a tiny event bus.
import { storage, CLASSES, km, HEADCODE_MATCH_KM } from './util.js';

export const state = {
  trains: new Map(), // live trains from the hub, by id
  status: null,
  stations: [],
  stationByCrs: new Map(),
  view: { type: 'home' }, // { type: 'station', crs } | { type: 'train', id } | { type: 'service', uid, date }
  // Trains calling at the selected station: matching rules computed by the board
  embedFilter: null, // set by Trakz Journeys' Departures page when the map is shown beside it: the trains on that board
  callingFilter: null, // { crs, keys: Set("uid@date"), runs: Map(headcode -> [[startWall, endWall]]) }
  showOthers: storage.get('trakz.showOthers', false),
  classes: new Set(storage.get('trakz.classes', [...Object.keys(CLASSES), '?'])),
  showApprox: storage.get('trakz.showApprox', true),
  follow: false,
};

const bus = new EventTarget();
export const on = (name, fn) => bus.addEventListener(name, (e) => fn(e.detail));
export const emit = (name, detail) => bus.dispatchEvent(new CustomEvent(name, { detail }));

export const isApprox = (t) => t.precision === 'approx' || t.precision === 'none' || t.precision === 'report';

/** Does live train t call at the selected station? */
export function callsAtSelected(t, nowWall) {
  const f = state.embedFilter || state.callingFilter;
  if (!f) return true;
  const d = t.details;
  if (d?.uid && d.runDate) return f.keys.has(`${d.uid}@${d.runDate}`);
  // No TRUST link yet: fall back to headcode + running time
  const runs = f.runs.get(t.descr);
  if (!runs?.some(([a, b]) => nowWall >= a - 30 * 60_000 && nowWall <= b + 30 * 60_000)) return false;
  // Headcodes are reused around the country: only trust it near this station
  const st = state.stationByCrs.get(f.crs);
  return Boolean(st && t.lat !== null && km(st, t) <= HEADCODE_MATCH_KM);
}

export function trainVisible(t) {
  if (!state.classes.has(t.descr?.[0] in CLASSES ? t.descr[0] : '?')) return false;
  if (!state.showApprox && isApprox(t)) return false;
  return true;
}
