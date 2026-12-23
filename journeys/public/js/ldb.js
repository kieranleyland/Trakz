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
export async function ldbDepartures(crs, fromW, toW, exact = false) {
  if (disabled && Date.now() - disabled < 10 * MIN) return null;
  const now = wallNow();
  // exact: start right at fromW. A board holds at most 25 trains, so at a busy station a window rounded
  // back to the quarter hour can fill up with earlier trains and leave yours out
  let a = Math.max(-120, exact ? Math.floor((fromW - now) / MIN) : Math.floor((fromW - now) / MIN / 15) * 15);
  const b = Math.min(239, Math.ceil((toW - now) / MIN));
  if (a > 119 || b < -120 || a > b) return null;
  const urls = [];
  for (; a <= b && a <= 119; a += CHUNK) urls.push(`/api/ldb/${crs}?offset=${a}&window=${Math.max(1, Math.min(CHUNK, b - a + 1))}`);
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
// Darwin's boards leave atd empty for departed trains, with the actual time in etd: a train with an
// actual time at a later stop has left
export const gone = (s) => (s.cp || []).some((r) => r[4] && r[4] !== 'Cancelled');
export const departureEntry = (s) => s && entry(s.std, s.etd, s.atd || (gone(s) && /\d/.test(s.etd || '') ? s.etd : null), s.x, { plat: s.plat, reason: shortReason(s.r), len: s.n || null });

/** Darwin's reason cut to its cause: "This train has been cancelled because of a shortage of train crew" -> "Shortage of train crew". */
export function shortReason(r) {
  if (!r) return r || '';
  const t = String(r).trim().replace(/\.$/, '')
    .replace(/^(this|the) (train|service)( (has been|is being|is|was|will be|has))?( (cancelled|delayed|terminated|altered|diverted|running late))?( (because of|due to|by|as a result of|following))?\s+/i, '')
    .replace(/^(a|an|the)\s+/i, '');
  return t ? t[0].toUpperCase() + t.slice(1) : '';
}

/** A reason without where it happened ("Shortage of train crew at Guildford" -> "Shortage of train crew"). */
export const causeOnly = (r) => String(r || '').replace(/\s+(at|near|between|in)\s+[A-Z][^.]*$/, '').trim();
/** A train that runs, but not as timetabled: "Stops altered - Shortage of train crew". */
export const alteration = (reason) => ['Stops altered', causeOnly(shortReason(reason))].filter(Boolean).join(' - ');

/** Where a partly cancelled train now ends: { name, crs, st, et } of its last running stop, here: true if that is the board station. */
export function terminates(s) {
  const cp = s?.cp || [];
  if (!cp.length || s.x || !cp.at(-1)[5]) return null;
  const last = cp.findLastIndex((r) => !r[5]);
  if (last < 0) return { here: true };
  const r = cp[last];
  return { crs: r[0], name: r[1], st: r[2], et: r[3], at: r[4] };
}

/**
 * Where part of the train comes off and ends its run, from the coaches Darwin gives leaving each stop
 * (10 to Cambridge, then 5 to Ely: Cambridge): [[crs, name]]. Its last stop never counts.
 */
export function partEnds(s) {
  const out = [];
  const run = (s?.cp || []).filter((r) => !r[5]);
  let prev = Number(s?.n) || null;
  run.forEach((r, i) => {
    const n = Number(r[6]);
    if (!n) return;
    if (prev && n < prev && i < run.length - 1) out.push([r[0], r[1]]);
    prev = n;
  });
  return out;
}

/** Coach count along the route from the board station: [[station name, coaches]] at each change. */
export function lengthChanges(s, here) {
  const out = s?.n ? [[here, s.n]] : [];
  for (const [, name, , , , x, len] of s?.cp || []) {
    if (x || !len) continue;
    if (!out.length || out.at(-1)[1] !== len) out.push([name, len]);
  }
  return out;
}

/** Per-station status for the service: earlier stops, the board station and later stops, keyed by CRS. */
export function stopEntries(s, crs) {
  const out = new Map();
  if (!s) return out;
  const here = departureEntry(s);
  out.set(crs, { ...here, dep: true });
  for (const [c, , st, et, at, x] of [...(s.pc || []), ...(s.cp || [])]) {
    const e = c && entry(st, et, at, x, {});
    if (!e) continue;
    if (c === crs) {
      // An earlier station's view of the arrival here: a train whose departure from here is cancelled
      // but whose arrival isn't terminates here (dx: departure cancelled)
      if (here?.x && !e.x) out.set(crs, { ...e, dep: true, dx: true, plat: here.plat, reason: here.reason });
      continue;
    }
    out.set(c, e);
  }
  return out;
}

/**
 * Darwin's live calling pattern against the timetable's public stops: { x: true } when stops are cancelled
 * or the train no longer calls where timetabled (diverted), { x: false } when it makes stops it isn't
 * timetabled to. A train cut short at the end is left to terminates(). null: unchanged, or not known.
 */
export function patternChange(s, hereCrs, ttCalls) {
  if (!s || s.x) return null;
  const pc = (s.pc || []).filter((r) => r[0]);
  const cp = (s.cp || []).filter((r) => r[0]);
  const pub = (ttCalls || []).filter((c) => !c.isPass);
  // Pick up only / set down only stops: Darwin lists them on one side of the train's run only, so they're left out
  let tt = pub.filter((c) => c.crs && (!c.act || c.crs === hereCrs));
  const at = tt.findIndex((c) => c.crs === hereCrs);
  if (at < 0 || !cp.length) return null;
  // Departure boards only give the stops after this one: compare from here on unless earlier ones are given
  if (!pc.length) tt = tt.slice(at);
  // Same train: Darwin's last stop (cancelled or not) is the timetable's
  if (cp.at(-1)[0] !== tt.at(-1).crs || tt.length < 2) return null;
  const rows = [...pc, ...cp];
  const tail = terminates(s) ? new Set(s.cp.slice(s.cp.findLastIndex((r) => !r[5]) + 1).map((r) => r[0])) : new Set();
  // Every timetabled stop counts as a stop the train makes, pick up and set down only ones included, so Darwin
  // listing one is never taken for an extra stop
  const ttSet = new Set(pub.map((c) => c.crs).filter(Boolean));
  const live = new Set([hereCrs, ...rows.map((r) => r[0])]);
  const cancelled = rows.filter((r) => r[5] && !tail.has(r[0])).map((r) => r[1]);
  const missingCrs = tt.filter((c) => !live.has(c.crs)).map((c) => c.crs);
  const missing = tt.filter((c) => !live.has(c.crs)).map((c) => c.name);
  // A timetabled stop we couldn't name a station for (a platform group) between the same neighbours
  // may be this stop: not counted as extra
  const unnamedBetween = (i) => {
    const before = rows.slice(0, i).findLast((r) => ttSet.has(r[0]))?.[0];
    const after = rows.slice(i + 1).find((r) => ttSet.has(r[0]))?.[0];
    const a = before ? pub.findIndex((c) => c.crs === before) : 0;
    const z = after ? pub.findIndex((c, n) => n > a && c.crs === after) : pub.length;
    return pub.slice(Math.max(0, a), z < 0 ? pub.length : z).some((c) => !c.crs);
  };
  const added = rows.filter((r, i) => !r[5] && !ttSet.has(r[0]) && !unnamedBetween(i)).map((r) => r[1]);
  if (cancelled.length || missing.length) return { x: true, cancelled, missing, missingCrs, added };
  if (added.length) return { x: false, cancelled, missing, missingCrs, added };
  return null;
}

/** The flag's words: "Stop(s) cancelled" (✕, red) or "Additional stop(s)" (!, grey). */
export function patternLabel(p) {
  if (!p) return '';
  if (p.x) return p.cancelled.length + p.missing.length === 1 ? 'Stop cancelled' : 'Stops cancelled';
  return p.added.length === 1 ? 'Additional stop' : 'Additional stops';
}

/** Plain words for a pattern change, e.g. "Not stopping at A and B. Extra stop at C." */
export function patternWords(p) {
  if (!p) return '';
  const list = (a) => (a.length > 1 ? `${a.slice(0, -1).join(', ')} and ${a.at(-1)}` : a[0]);
  const out = [];
  const no = [...p.cancelled, ...p.missing];
  if (no.length) out.push(`Not stopping at ${list(no)}`);
  if (p.added.length) out.push(`Extra stop${p.added.length > 1 ? 's' : ''} at ${list(p.added)}`);
  return `${out.join('. ')}.`;
}

/**
 * Which end of the train its own part is at where it divides ('D') or joins ('J') at `crs`: true front, false rear,
 * null when the timetable can't show it. Parts that go on the same way leave front first, and arrive front first; where
 * the train turns back it's the other way round. `calls`/`other`: each train's calls and passing points (other null: that
 * part ends here, and in a short stop only the rear can be left behind). `way(from, to)`: the direction the track leaves
 * station `from` towards station `to`, as a unit vector; null when not known.
 */
export function ownEnd(kind, calls, other, crs, way) {
  const at = (cs) => (cs || []).findIndex((c) => c.crs === crs && !c.isPass);
  const i = at(calls), k = at(other);
  if (i < 0 || (other && k < 0)) return null;
  // Towards the nearest station before, and after
  const near = (cs) => { const c = cs.find((x) => x.crs && x.crs !== crs); return c ? way(crs, c.crs) : null; };
  const inTo = (cs, n) => { const w = near(cs.slice(0, n).reverse()); return w && [-w[0], -w[1]]; };
  const outOf = (cs, n) => near(cs.slice(n + 1));
  // 1 straight on, -1 turns back, 0 not clear
  const turn = (a, b) => { const c = a && b ? a[0] * b[0] + a[1] * b[1] : 0; return c > 0.6 ? 1 : c < -0.6 ? -1 : 0; };
  const come = inTo(calls, i);
  const own = turn(come, outOf(calls, i));
  const me = calls[i];
  if (!own) return null;
  if (!other) return kind === 'D' && me.arrW !== null && me.depW !== null && me.depW - me.arrW <= 5 * 60_000 ? own > 0 : null;
  const o = other[k];
  if (kind === 'D') {
    const theirs = turn(come, outOf(other, k));
    if (!theirs) return null;
    if (theirs !== own) return own > 0;
    if (me.depW === null || o.depW === null || me.depW === o.depW) return null;
    return (me.depW < o.depW) === (own > 0);
  }
  if (turn(come, inTo(other, k)) !== 1 || me.arrW === null || o.arrW === null || me.arrW === o.arrW) return null;
  return (me.arrW < o.arrW) === (own > 0);
}

/** Whether the train gets longer on the way (other coaches join), from the coaches Darwin gives leaving each stop. */
export function gainsCoaches(s) {
  let prev = Number(s?.n) || null;
  return (s?.cp || []).filter((r) => !r[5] && Number(r[6])).some((r) => { const more = prev && Number(r[6]) > prev; prev = Number(r[6]); return more; });
}
