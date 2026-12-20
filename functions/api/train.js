// Where one train is now: picks it out of Trakz's live map snapshot (/api/map), so the browser
// doesn't download every train in the country. ?uid=C12345&date=2026-12-12
import { toHub } from '../_hub.js';
const FIELDS = ['id', 'descr', 'lat', 'lon', 'precision', 'location', 'area', 'updated', 'platform', 'signal', 'v', 'x', 'uid', 'runDate', 'trainId', 'due', 'heading'];

export async function onRequestGet(context) {
  const { request } = context;
  const u = new URL(request.url);
  // The live map's own look-up of one train by its feed id: straight to the hub
  if (u.searchParams.has('id')) return toHub(context);
  const uid = u.searchParams.get('uid') || '';
  const date = u.searchParams.get('date') || '';
  const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'public, max-age=15' } });
  if (!/^[A-Z0-9 ]{1,8}$/i.test(uid) || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return json({ error: 'bad request' }, 400);
  const r = await toHub({ ...context, request: new Request(new URL('/api/map', u), { headers: request.headers }) });
  if (!r.ok) return json({ error: `upstream ${r.status}` }, 502);
  const data = await r.json();
  for (const a of data.trains || []) {
    if (a[12] !== uid || (a[13] && a[13] !== date)) continue;
    const t = Object.fromEntries(FIELDS.map((k, i) => [k, a[i] ?? null]));
    if (t.lat === null || t.lon === null) continue;
    return json({ found: true, train: t });
  }
  // Not tied to the timetable on the live map (common for freight and empty trains): the train
  // showing this headcode, if exactly one is within 60 km of the station it was opened from
  const hc = (u.searchParams.get('hc') || '').toUpperCase();
  const near = (u.searchParams.get('near') || '').split(',').map(Number);
  if (/^[0-9][A-Z][0-9]{2}$/.test(hc) && near.length === 2 && near.every(Number.isFinite)) {
    const km = (la, lo) => Math.hypot((lo - near[1]) * Math.cos((near[0] * Math.PI) / 180), la - near[0]) * 111.2;
    const hits = (data.trains || []).filter((a) => String(a[1] || '').toUpperCase() === hc && a[2] !== null && a[3] !== null
      && (!a[12] || a[12] === uid) && km(a[2], a[3]) <= 60);
    if (hits.length === 1) return json({ found: true, byHeadcode: true, train: Object.fromEntries(FIELDS.map((k, i) => [k, hits[0][i] ?? null])) });
  }
  // No trains at all and the movement feed in error: positions are down everywhere, not just for this train
  const down = !(data.trains || []).length && data.status?.feed?.state === 'error';
  return json({ found: false, down });
}
