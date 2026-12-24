// Loads the static timetable files built from Network Rail's SCHEDULE feed.
import { getJSON, dateWallMs } from './util.js';

let index = null;
const boards = new Map(); // "date/crs" -> Promise(rows)
const buckets = new Map(); // "date/XX" -> Promise(obj)

export async function ttIndex() {
  index ??= getJSON('/tt/index.json').catch(() => ({ dates: [] }));
  return index;
}

// Dates more than a day ahead come from tt/ahead: one file per station / uid bucket for several weeks,
// where each row has a day mask (bit i = runs on the i-th ahead date).
const onDay = (mask, i) => Math.floor(mask / 2 ** i) % 2 === 1;
async function aheadIndex(date) {
  const idx = await ttIndex();
  if ((idx.dates || []).includes(date)) return -1;
  return (idx.ahead || []).indexOf(date);
}

/** Every date there is a timetable for, in order. */
export async function ttDates() {
  const idx = await ttIndex();
  return [...new Set([...(idx.dates || []), ...(idx.ahead || [])])].sort();
}

export async function stationDay(date, crs) {
  const key = `${date}/${crs}`;
  if (!boards.has(key)) {
    boards.set(key, aheadIndex(date).then((i) => {
      const url = i >= 0 ? `/tt/ahead/st/${crs}.json` : `/tt/${date}/st/${crs}.json`;
      const file = i >= 0 ? (boards.get(`ahead/${crs}`) ?? boards.set(`ahead/${crs}`, getJSON(url)).get(`ahead/${crs}`)) : getJSON(url);
      return file.then((d) => (i >= 0 ? d.rows.filter((r) => onDay(r[11], i)).map((r) => r.slice(0, 11)) : d.rows));
    }).catch((e) => (e.status === 404 ? [] : Promise.reject(e))));
  }
  return boards.get(key);
}

/**
 * Calls at a station across the given dates, with absolute wall-clock times.
 * Row: { uid, hc, atoc, origin, dest, arr, dep, plat, flags, date, key, arrW, depW, startW, endW }
 */
export async function stationCalls(crs, dates, { ecs = false } = {}) {
  const out = [];
  for (const date of dates) {
    const base = dateWallMs(date);
    const rows = await stationDay(date, crs).catch(() => []);
    for (const [uid, hc, atoc, origin, dest, arr, dep, plat, flags, oDep, dArr] of rows) {
      if (!ecs && flags.includes('E')) continue; // not in service (empty coaching stock)
      out.push({
        uid, hc, atoc, origin, dest, arr, dep, plat, flags, date, key: `${uid}@${date}`,
        arrW: arr === null ? null : base + arr * 60_000,
        depW: dep === null ? null : base + dep * 60_000,
        startW: base + (oDep ?? 0) * 60_000,
        endW: base + (dArr ?? oDep ?? 0) * 60_000,
      });
    }
  }
  return out;
}

/**
 * Station calls without the trains a changed timetable swapped for new ones. On days like Christmas Eve operators
 * withdraw their usual trains (flag C) and add new ones in their place (flag N), often with the same number at the same
 * minute: nobody's train is cancelled there. A withdrawn train stays when only a bus, or nothing, takes its place.
 */
export function withoutReplaced(calls, near = 15 * 60_000) {
  const has = (f, x) => !!x.flags?.includes(f);
  const added = calls.filter((x) => has('N', x) && !has('C', x) && !has('B', x));
  const close = (p, q) => p != null && q != null && Math.abs(p - q) <= near;
  return calls.filter((x) => !has('C', x) || !added.some((y) => y.atoc === x.atoc
    && (x.depW != null ? y.dest === x.dest && close(y.depW, x.depW) : y.origin === x.origin && close(y.arrW, x.arrW))));
}

const others = new Map(); // "date/AB" -> Promise({ CRS: rows })
/**
 * Movements at a station that aren't public calls (dated timetables only): passenger trains passing
 * through (flag P) and freight (flag F), as station calls with passW set for passes.
 */
export async function stationOthers(crs, dates) {
  const idx = await ttIndex();
  const out = [];
  for (const date of dates) {
    if (!(idx.dates || []).includes(date)) continue;
    const key = `${date}/${crs.slice(0, 2)}`;
    if (!others.has(key)) others.set(key, getJSON(`/tt/${date}/x/${crs.slice(0, 2)}.json`).catch(() => ({})));
    const base = dateWallMs(date);
    const w = (t) => (t === null || t === undefined ? null : base + t * 60_000);
    for (const [uid, hc, atoc, origin, dest, arr, dep, plat, flags, pass] of (await others.get(key))[crs] || []) {
      out.push({ uid, hc, atoc, origin, dest, arr, dep, plat, flags, date, key: `${uid}@${date}`, arrW: w(arr), depW: w(dep), passW: w(pass), startW: null, endW: null });
    }
  }
  return out;
}

/** Calling pattern of one train on a date: { hc, atoc, flags, calls: [{name, crs, arr, dep, plat, arrW, depW}] } */
export async function service(uid, date) {
  if (!uid || !date) return null;
  const i = await aheadIndex(date);
  const key = i >= 0 ? `ahead/${uid.slice(0, 2)}` : `${date}/${uid.slice(0, 2)}`;
  if (!buckets.has(key)) buckets.set(key, getJSON(i >= 0 ? `/tt/ahead/uid/${uid.slice(0, 2)}.json` : `/tt/${date}/uid/${uid.slice(0, 2)}.json`).catch(() => ({})));
  let got = (await buckets.get(key))[uid];
  if (!got && i < 0) {
    // Freight lives in its own buckets
    const xk = `${date}/x${uid.slice(0, 2)}`;
    if (!buckets.has(xk)) buckets.set(xk, getJSON(`/tt/${date}/xuid/${uid.slice(0, 2)}.json`).catch(() => ({})));
    got = (await buckets.get(xk))[uid];
  }
  const s = i >= 0 ? (got || []).find((v) => onDay(v.m, i)) : got;
  if (!s) return null;
  const base = dateWallMs(date);
  return {
    ...s,
    uid,
    date,
    calls: s.calls.map(([name, crs, arr, dep, plat, pass = null, stanox = null, act = '']) => ({
      name, crs, arr, dep, plat, stanox, act,
      isPass: pass !== null,
      passW: pass === null ? null : base + pass * 60_000,
      arrW: arr === null ? null : base + arr * 60_000,
      depW: dep === null ? null : base + dep * 60_000,
    })),
  };
}

const hcIndexes = new Map(); // date -> Promise({hc: [[uid, start, end]]})
/** Trains with this headcode on a date: [[uid, start minutes, end minutes], ...] */
export const trainsByHeadcode = async (hc, date) => (await hcIndex(date))[hc] || [];
const hcIndex = (date) => {
  if (!hcIndexes.has(date)) hcIndexes.set(date, getJSON(`/tt/${date}/hc.json`).catch(() => ({})));
  return hcIndexes.get(date);
};

/**
 * Find the timetabled service for a live train without a TRUST link: same headcode, running now,
 * and passing closest to the train's position. stationByCrs gives coordinates for calling points.
 */
export async function guessService(t, dates, nowWall, stationByCrs) {
  const cands = [];
  for (const date of dates) {
    const base = dateWallMs(date);
    for (const [uid, start, end] of (await hcIndex(date))[t.descr] || []) {
      const s = base + start * 60_000;
      const e = base + end * 60_000;
      if (nowWall >= s - 45 * 60_000 && nowWall <= e + 45 * 60_000) cands.push({ uid, date });
    }
  }
  if (!cands.length || t.lat === null) return null;
  let best = null;
  let bestD = Infinity;
  for (const c of cands.slice(0, 8)) {
    const svc = await service(c.uid, c.date);
    if (!svc) continue;
    for (const call of svc.calls) {
      const st = call.crs && stationByCrs.get(call.crs);
      if (!st) continue;
      const d = (st.la - t.lat) ** 2 + ((st.lo - t.lon) * Math.cos((t.lat * Math.PI) / 180)) ** 2;
      if (d < bestD) { bestD = d; best = svc; }
    }
  }
  // within ~25 km of one of its calling points
  return best && Math.sqrt(bestD) * 111 < 25 ? best : null;
}

/**
 * Per-stop state from a live TRUST record: null (runs), 'cancelled', 'terminates' (cut short here)
 * or 'starts' (now starts here). Uses where the train was cancelled from (cx) / now starts (co).
 */
export function callStates(svc, live, stationByCrs) {
  const states = svc.calls.map(() => null);
  if (!live) return states;
  const idxOf = (stanox) => svc.calls.findIndex((c) => !c.isPass && c.crs && stationByCrs.get(c.crs)?.sx?.includes(stanox));
  if (live.x) {
    const i = live.cx ? idxOf(live.cx) : -1;
    if (i <= 0) states.fill('cancelled'); // at origin, or somewhere we can't place: whole train
    else {
      states[i] = 'terminates';
      for (let j = i + 1; j < states.length; j++) states[j] = 'cancelled';
    }
  }
  if (live.co) {
    const i = idxOf(live.co);
    if (i > 0) {
      for (let j = 0; j < i; j++) states[j] = 'cancelled';
      if (!states[i]) states[i] = 'starts';
    }
  }
  return states;
}

/**
 * The other part of a train that divides or joins, as a "uid@date" key: a row of svc.as is
 * [kind, otherUid, crs, otherEnd, days?], days being +1 when the other part runs on the next day's timetable
 * (a sleeper that divides after midnight) or -1 the day before.
 */
export const partDate = (row, date) => (row?.[4] ? new Date(Date.parse(`${date}T12:00:00Z`) + row[4] * 86_400_000).toISOString().slice(0, 10) : date);
export const partKey = (row, date) => `${row[1]}@${partDate(row, date)}`;
const assocDays = new Map();
/** Trains that divide or join on a date (dated timetables only): { uid: [[kind, otherUid, crs, otherEnd]] }. */
export function dayAssoc(date) {
  if (!assocDays.has(date)) assocDays.set(date, aheadIndex(date).then((i) => (i >= 0 ? {} : getJSON(`/tt/${date}/assoc.json`))).catch(() => ({})));
  return assocDays.get(date);
}

/** Reason shown for a train cancelled in the day's timetable (no reason is published with these). */
export const TT_X = 'Cancelled in the timetable';
