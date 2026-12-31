// Push worker: every minute, checks live times for saved journeys with notifications on and wakes the
// phone when there's something to tell (the phone then fetches the message from /api/push/pending).
import { vapid, subId, sendPush } from '../../functions/_push.js';
import { tripState, tripEvents, liveFromBoard, legStatus, inLiveWindow } from '../public/js/alertcore.js';
import { wallNow } from '../public/js/util.js';

const LDB = 'https://trakz.pages.dev/api/ldb';
const MIN = 60_000;

/** Live departures at a station between two wall times (as the app fetches them). */
async function board(crs, fromW, toW, now) {
  let a = Math.max(-120, Math.floor((fromW - now) / MIN / 15) * 15);
  const b = Math.min(239, Math.ceil((toW - now) / MIN));
  if (a > 119 || b < -120 || a > b) return [];
  const urls = [];
  for (; a <= b && a <= 119; a += 60) urls.push(`${LDB}/${crs}?offset=${a}&window=60`);
  const got = await Promise.all(urls.map((u) => fetch(u).then((r) => (r.ok ? r.json() : null)).catch(() => null)));
  const seen = new Map();
  for (const g of got) for (const s of g?.s || []) seen.set(s.id, s);
  return [...seen.values()];
}

async function run(env) {
  const kv = env.PUSH;
  const now = wallNow();
  const subs = [];
  let cursor;
  do {
    const page = await kv.list({ prefix: 'sub:', cursor });
    for (const k of page.keys) { const rec = await kv.get(k.name, 'json'); if (rec) subs.push([k.name, rec]); }
    cursor = page.list_complete ? null : page.cursor;
  } while (cursor);
  if (!subs.length) return;
  // One board per station for everyone's legs this minute
  const want = new Map();
  for (const [, rec] of subs) {
    for (const t of rec.trips) {
      if (!inLiveWindow(t, now)) continue;
      for (const l of t.legs) {
        if (l.kind === 'tube') continue;
        const w = want.get(l.from) || [Infinity, -Infinity];
        want.set(l.from, [Math.min(w[0], l.dep.depW - 60 * MIN), Math.max(w[1], l.dep.depW + 30 * MIN)]);
      }
    }
  }
  const boards = new Map();
  await Promise.all([...want].slice(0, 30).map(async ([crs, [a, b]]) => boards.set(crs, await board(crs, a, b, now).catch(() => []))));
  // Stations' minimum connection times (National Rail), as the app uses them
  const mct = await fetch('https://trakz.pages.dev/data/mct.json').then((r) => (r.ok ? r.json() : {})).catch(() => ({}));
  const v = await vapid(kv);
  for (const [key, rec] of subs) {
    const keep = rec.trips.filter((t) => t.arrW > now - 60 * MIN);
    if (!keep.length) { await kv.delete(key); continue; }
    const name = (c) => rec.names?.[c] || c;
    const fresh = [];
    for (const t of keep) {
      if (!inLiveWindow(t, now)) continue;
      const lives = t.legs.map((l) => legStatus(l, l.kind === 'tube' ? null : liveFromBoard(boards.get(l.from), l)));
      const floor = rec.minChange && rec.minChange !== 5 ? rec.minChange * MIN : 0; // 5 is "Standard": each station's own time
      const st = tripState(t, lives, now, (crs) => Math.max((mct[crs] ?? 5) * MIN, floor));
      const done = rec.sent[t.key] || (rec.sent[t.key] = {});
      for (const [id, value, title, body] of tripEvents(t, st, now, name)) {
        if (done[id] === value) continue;
        done[id] = value;
        fresh.push({ id, title, body, trip: t.key });
      }
    }
    for (const k of Object.keys(rec.sent)) if (!keep.some((t) => t.key === k)) delete rec.sent[k];
    rec.trips = keep;
    await kv.put(key, JSON.stringify(rec), { expirationTtl: 3 * 86_400 });
    if (!fresh.length) continue;
    const id = await subId(rec.sub.endpoint);
    const q = (await kv.get(`q:${id}`, 'json')) || [];
    await kv.put(`q:${id}`, JSON.stringify([...q, ...fresh].slice(-20)), { expirationTtl: 86_400 });
    const status = await sendPush(rec.sub, v).catch(() => 0);
    if (status === 404 || status === 410) { await kv.delete(key); await kv.delete(`q:${id}`); } // unsubscribed
  }
}

export default {
  async scheduled(event, env, ctx) { ctx.waitUntil(run(env)); },
};
