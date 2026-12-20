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
export async function tflJourney(a, b, w, lines = null) {
  const ll = (s) => `${Number(s.la).toFixed(5)},${Number(s.lo).toFixed(5)}`;
  const at = `${wallDate(w).replace(/-/g, '')}${fmtWall(w).replace(':', '')}`;
  const list = await get(`/api/tfl/journey?from=${ll(a)}&to=${ll(b)}&at=${at}`, 60_000);
  // With `lines` (the route already shown in the results), only accept TfL's option that rides
  // those same lines in the same order, so the details match the list
  const rides = (x) => x.legs.map((l) => l.lineId).filter(Boolean).join('>');
  // Without `lines`: TfL's quickest option (the one that gets there first)
  const j = lines ? (list || []).find((x) => rides(x) === lines.join('>')) : [...(list || [])].sort((p, q) => Date.parse(p.arr) - Date.parse(q.arr))[0];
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

/** TfL's options between two places by the given modes (e.g. ['bus', 'tram']), raw compact list (UK local times). */
export async function tflOptions(a, b, w, modes) {
  const ll = (s) => `${Number(s.la).toFixed(5)},${Number(s.lo).toFixed(5)}`;
  const at = `${wallDate(w).replace(/-/g, '')}${fmtWall(w).replace(':', '')}`;
  return get(`/api/tfl/journey?from=${ll(a)}&to=${ll(b)}&at=${at}&modes=${modes.join(',')}`, 60_000);
}

/**
 * TfL's station busyness (Tube stations): { d: { MON: [96 percentages, 15 minutes each from 00:00] }, live: { p, at } | null }.
 * Percentages are of the station's own baseline, as TfL publishes them.
 */
export async function tflCrowding(stop) {
  return get(`/api/tfl/crowding?stop=${encodeURIComponent(stop)}`, 60_000);
}
const DAY = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
/** Busyness at a wall time as a percentage of that weekday's typical busiest 15 minutes: { p, live, peakAt, day } or null. */
export function crowdAt(c, w) {
  const day = c?.d?.[DAY[new Date(w).getUTCDay()]];
  if (!day?.length) return null;
  const i = Math.floor((new Date(w).getUTCHours() * 60 + new Date(w).getUTCMinutes()) / 15);
  if (day[i] === undefined) return null;
  const peak = Math.max(...day);
  const k = day.indexOf(peak);
  if (!peak) return null;
  // Compared with that day's typical busiest 15 minutes (TfL's percentages are of a fixed baseline, not the peak)
  const rel = (v) => Math.round((v / peak) * 100);
  return { p: rel(day[i]), live: c.live ? rel(c.live.p) : null, peakAt: `${String(Math.floor(k / 4)).padStart(2, '0')}:${String((k % 4) * 15).padStart(2, '0')}`,
    day: ['Sundays', 'Mondays', 'Tuesdays', 'Wednesdays', 'Thursdays', 'Fridays', 'Saturdays'][new Date(w).getUTCDay()] };
}

/** Occupancy level from busyness compared with the station's busiest time that day (TfL). */
export const crowdLevel = (p) => (p >= 90 ? 4 : p >= 65 ? 3 : p >= 35 ? 2 : 1);
