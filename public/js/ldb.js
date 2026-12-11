// Live departures (Darwin, via the Rail Data Marketplace Live Departure Board API): expected
// times, platforms, cancellations and reasons. The API covers 2 h back to 4 h ahead of now.
import { wallNow } from './util.js';

const MIN = 60_000;
const CHUNK = 60; // minutes per request (the API returns at most 150 trains each)
const cache = new Map(); // url -> { at, p }
let disabled = 0; // set when the endpoint isn't configured: back off for a while

async function get(url) {
  const hit = cache.get(url);
  if (hit && Date.now() - hit.at < 25_000) return hit.p;
  const p = fetch(url).then(async (r) => {
    if (r.status === 503) disabled = Date.now();
    return r.ok ? r.json() : null;
  }).catch(() => null);
  cache.set(url, { at: Date.now(), p });
  if (cache.size > 200) cache.delete(cache.keys().next().value);
  return p;
}

/** "HH:MM" -> minutes after midnight, or null. */
export const hm = (s) => (/^\d\d:\d\d$/.test(s || '') ? Number(s.slice(0, 2)) * 60 + Number(s.slice(3)) : null);
/** b - a in minutes across midnight (−720..720). */
export const diffMin = (a, b) => ((b - a + 2160) % 1440) - 720;

/** Live departures at a station between two wall times: { services, msgs } (null if unavailable). */
export async function ldbDepartures(crs, fromW, toW) {
  if (disabled && Date.now() - disabled < 10 * MIN) return null;
  const now = wallNow();
  let a = Math.max(-120, Math.floor((fromW - now) / MIN / 15) * 15);
  const b = Math.min(239, Math.ceil((toW - now) / MIN));
  if (a > 119 || b < -120 || a > b) return null;
  const urls = [];
  for (; a <= b && a <= 119; a += CHUNK) urls.push(`/api/ldb/${crs}?offset=${a}&window=${Math.min(CHUNK, 120)}`);
  const got = await Promise.all(urls.map(get));
  if (!got.some(Boolean)) return null;
  const services = new Map();
  const msgs = new Set();
  for (const g of got) {
    for (const s of g?.s || []) services.set(s.id, s);
    for (const m of g?.msgs || []) msgs.add(m);
  }
  return { services: [...services.values()], msgs: [...msgs] };
}

const norm = (s) => String(s || '').toLowerCase().replace(/\(.*?\)|london|international|airport|parkway|central|\s+/g, '');

/** Find the live service for a timetabled departure (same time, same destination). */
export function matchService(services, depW, dest, destCrsOf) {
  if (!services?.length || depW === null || depW === undefined) return null;
  const want = Math.round((depW % 86_400_000) / MIN);
  const same = services.filter((s) => hm(s.std) === want);
  if (same.length <= 1) return same[0] || null;
  const d = norm(dest);
  const crs = destCrsOf?.(dest);
  return same.find((s) => (crs && s.dc.includes(crs)) || norm(s.d) === d)
    || same.find((s) => norm(s.d).includes(d) || d.includes(norm(s.d))) || null;
}

/** Estimate string ("On time", "12:34", "Delayed", "Cancelled", "No report") vs schedule -> status. */
function entry(st, et, at, x, extra) {
  const s = hm(st);
  if (x || et === 'Cancelled' || at === 'Cancelled') return { x: true, ...extra };
  if (at && s !== null) {
    const a = at === 'On time' ? s : hm(at);
    if (a !== null) return { late: diffMin(s, a), done: true, ...extra };
  }
  if (et === 'Delayed') return { delayed: true, ...extra };
  if (et === 'On time') return { late: 0, ...extra };
  const e = hm(et);
  if (e !== null && s !== null) return { late: diffMin(s, e), ...extra };
  return null;
}

/** Status for the service's departure from the board's own station. */
export const departureEntry = (s) => s && entry(s.std, s.etd, s.atd, s.x, { plat: s.plat, reason: s.r, len: s.n || null });

/** Coach count along the route from the board station: [[station name, coaches]] at each change. */
export function lengthChanges(s, here) {
  const out = s?.n ? [[here, s.n]] : [];
  for (const [, name, , , , x, len] of s?.cp || []) {
    if (x || !len) continue;
    if (!out.length || out.at(-1)[1] !== len) out.push([name, len]);
  }
  return out;
}

/** Per-station status for the service: the board station plus its later stops, keyed by CRS. */
export function stopEntries(s, crs) {
  const out = new Map();
  if (!s) return out;
  out.set(crs, { ...departureEntry(s), dep: true });
  for (const [c, , st, et, at, x] of s.cp || []) {
    const e = c && entry(st, et, at, x, {});
    if (e) out.set(c, e);
  }
  return out;
}
