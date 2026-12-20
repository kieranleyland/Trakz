// Stops that aren't National Rail stations (metro, tram and bus stops anywhere in the UK, from Transitous).
// A stop is kept in the same place as a station, under a code that carries its position and name
// ("@54.96376,-1.54632@Pelaw"), so links and saved routes work on any device.
import { state } from './state.js';
import { km } from './util.js';

export const isStop = (code) => typeof code === 'string' && code.startsWith('@');

export function stopCode(p) {
  return `@${p.la.toFixed(5)},${p.lo.toFixed(5)}@${p.n}${p.area ? `, ${p.area}` : ''}`;
}

/** Make sure a stop code is known (state.stationByCrs), and return its entry; null for anything unusable. */
export function ensurePlace(code) {
  if (!code) return null;
  if (state.stationByCrs.has(code)) return state.stationByCrs.get(code);
  const m = /^@(-?\d{1,2}\.\d{1,6}),(-?\d{1,3}\.\d{1,6})@(.{1,120})$/.exec(code);
  if (!m) return null;
  const st = { c: code, n: m[3], la: Number(m[1]), lo: Number(m[2]), stop: true };
  state.stationByCrs.set(code, st);
  return st;
}

const norm = (s) => String(s || '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();

/** Rail stations matching typed text, best first. */
export function matchStations(text, n = 6) {
  const q = norm(text);
  if (!q) return [];
  const crs = text.trim().toUpperCase();
  const out = [];
  for (const s of state.stations) {
    const name = norm(s.n);
    let score = -1;
    if (s.c === crs) score = 0;
    else if (name === q) score = 1;
    else if (name.startsWith(q)) score = 2;
    else if (name.split(' ').some((w) => w.startsWith(q))) score = 3;
    else if (q.length >= 3 && name.includes(q)) score = 4;
    if (score >= 0) out.push([score, name.length, s]);
  }
  return out.sort((a, b) => a[0] - b[0] || a[1] - b[1]).slice(0, n).map((x) => x[2]);
}

const cache = new Map();
/** Metro, tram and bus stops matching the text (not rail stations already in the list). */
export async function matchStops(text) {
  const q = norm(text);
  if (q.length < 3) return [];
  if (!cache.has(q)) {
    cache.set(q, fetch(`/api/places?q=${encodeURIComponent(q)}`).then((r) => (r.ok ? r.json() : { places: [] })).then((d) => d.places || []).catch(() => []));
  }
  const list = await cache.get(q);
  // Leave out stops that are a rail station already in the list (same name, close by)
  return list.filter((p) => !state.stations.some((s) => km(s, p) < 0.4 && (norm(s.n).startsWith(norm(p.n)) || norm(p.n).startsWith(norm(s.n)))));
}
