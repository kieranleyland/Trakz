// Live TfL information for Tube connections (via /api/tfl): line status, TfL's own route for the
// connection, and the next trains at the station where you board.
import { wallDate, fmtWall } from './util.js';

const cache = new Map(); // url -> { at, p }
function get(url, ttl) {
  const hit = cache.get(url);
  if (hit && Date.now() - hit.at < ttl) return hit.p;
  const p = fetch(url).then((r) => (r.ok ? r.json() : null)).catch(() => null);
  cache.set(url, { at: Date.now(), p });
  if (cache.size > 100) cache.delete(cache.keys().next().value);
  return p;
}

export const LINE_COLOURS = {
  bakerloo: '#B36305', central: '#E32017', circle: '#FFD300', district: '#00782A', 'hammersmith-city': '#F3A9BB', jubilee: '#A0A5A9',
  metropolitan: '#9B0056', northern: '#000000', piccadilly: '#003688', victoria: '#0098D4', 'waterloo-city': '#95CDBA', dlr: '#00A4A7',
  elizabeth: '#6950A1', liberty: '#61686B', lioness: '#FFA600', mildmay: '#006FE6', suffragette: '#18A95D', weaver: '#9B0058', windrush: '#DC241F',
};

/** "Victoria line" / "Docklands Light Railway" -> TfL line id */
export const tflLineId = (name) => (/docklands|^dlr/i.test(name) ? 'dlr'
  : String(name || '').toLowerCase().replace(/ line$/, '').replace(/\s*&\s*/g, '-').replace(/\s+/g, '-'));

/** Line status for every line: Map id -> { id, name, sev (10 = good service), desc, reason } */
export async function tflStatus() {
  const list = await get('/api/tfl/status', 60_000);
  return new Map((list || []).map((l) => [l.id, l]));
}

const wall = (s) => (s ? Date.parse(`${s}Z`) : null); // TfL gives UK local times without a zone

/** TfL's quickest route between two places (stations with la/lo) leaving at a wall time. */
export async function tflJourney(a, b, w) {
  const ll = (s) => `${Number(s.la).toFixed(5)},${Number(s.lo).toFixed(5)}`;
  const at = `${wallDate(w).replace(/-/g, '')}${fmtWall(w).replace(':', '')}`;
  const list = await get(`/api/tfl/journey?from=${ll(a)}&to=${ll(b)}&at=${at}`, 60_000);
  const j = list?.[0];
  if (!j) return null;
  return {
    dep: wall(j.dep), arr: wall(j.arr), dur: j.dur,
    legs: j.legs.map((l) => ({ ...l, dep: wall(l.dep), arr: wall(l.arr), colour: LINE_COLOURS[l.lineId] || null })),
  };
}

/** Next trains on a line at a station (seconds away), in the direction of travel when known. */
export async function tflArrivals(stop, line, dir) {
  const list = await get(`/api/tfl/arrivals?stop=${encodeURIComponent(stop)}&line=${encodeURIComponent(line)}`, 20_000);
  if (!list) return null;
  const same = dir ? list.filter((a) => a.dir === dir) : list;
  return (same.length ? same : list).slice(0, 4);
}
