// Loads the static timetable files built from Network Rail's SCHEDULE feed.
import { getJSON, dateWallMs } from './util.js';

let index = null;
const boards = new Map(); // "date/crs" -> Promise(rows)
const buckets = new Map(); // "date/XX" -> Promise(obj)

export async function ttIndex() {
  index ??= getJSON('/tt/index.json').catch(() => ({ dates: [] }));
  return index;
}

export async function stationDay(date, crs) {
  const key = `${date}/${crs}`;
  if (!boards.has(key)) {
    boards.set(key, getJSON(`/tt/${date}/st/${crs}.json`).then((d) => d.rows, (e) => (e.status === 404 ? [] : Promise.reject(e))));
  }
  return boards.get(key);
}

/**
 * Calls at a station across the given dates, with absolute wall-clock times.
 * Row: { uid, hc, atoc, origin, dest, arr, dep, plat, flags, date, key, arrW, depW, startW, endW }
 */
export async function stationCalls(crs, dates) {
  const out = [];
  for (const date of dates) {
    const base = dateWallMs(date);
    const rows = await stationDay(date, crs).catch(() => []);
    for (const [uid, hc, atoc, origin, dest, arr, dep, plat, flags, oDep, dArr] of rows) {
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

/** Calling pattern of one train on a date: { hc, atoc, flags, calls: [{name, crs, arr, dep, plat, arrW, depW}] } */
export async function service(uid, date) {
  if (!uid || !date) return null;
  const key = `${date}/${uid.slice(0, 2)}`;
  if (!buckets.has(key)) buckets.set(key, getJSON(`/tt/${date}/uid/${uid.slice(0, 2)}.json`).catch(() => ({})));
  const s = (await buckets.get(key))[uid];
  if (!s) return null;
  const base = dateWallMs(date);
  return {
    ...s,
    uid,
    date,
    calls: s.calls.map(([name, crs, arr, dep, plat, pass = null, stanox = null]) => ({
      name, crs, arr, dep, plat, stanox,
      isPass: pass !== null,
      passW: pass === null ? null : base + pass * 60_000,
      arrW: arr === null ? null : base + arr * 60_000,
      depW: dep === null ? null : base + dep * 60_000,
    })),
  };
}

const hcIndexes = new Map(); // date -> Promise({hc: [[uid, start, end]]})
export const hcIndex = (date) => {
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
