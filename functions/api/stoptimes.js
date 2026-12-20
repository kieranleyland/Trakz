// /api/stoptimes?at=54.96376,-1.54632&name=Pelaw&time=2026-12-14T09:00:00Z[&arr=1] -> the next departures (or arrivals)
// of metro, tram, bus and ferry services at a stop, with live times where the operator publishes them, from
// Transitous (https://transitous.org, MOTIS 2 API). Rail stations have their own board from the rail timetable.
// Transitous is run by volunteers for open-source, non-commercial apps: answers are cached for a minute.
const BASE = 'https://api.transitous.org';
const UA = 'trakz-journeys/0.1 (+https://github.com/kieranleyland/trakz-journeys; https://trakz-journeys.pages.dev)';
const LATLON = /^-?\d{1,2}\.\d{1,6},-?\d{1,3}\.\d{1,6}$/;
const TTL = 60;
// Not national rail: those trains are on the station boards, from the rail timetable. Some metros are listed
// as rail (the Tube, the DLR, the Glasgow Subway, the Tyne and Wear Metro): kept, by operator, as metro
const LOCAL = /BUS|COACH|TRAM|SUBWAY|METRO|FERRY|CABLE|FUNICULAR|AERIAL|LIGHT_RAIL/;
const METRO_AGENCY = /London Underground|Docklands|\bDLR\b|Subway|Tyne (and|&) Wear Metro|Nexus|Tramlink/i;

const json = (body, status = 200, maxAge = TTL) => new Response(JSON.stringify(body), {
  status,
  headers: { 'content-type': 'application/json', 'cache-control': `public, max-age=${maxAge}` },
});
const get = (url) => fetch(url, { headers: { 'user-agent': UA, accept: 'application/json' } });
const norm = (s) => String(s || '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
const km = (a, b) => {
  const r = Math.PI / 180;
  const x = (b.lon - a.lon) * r * Math.cos(((a.lat + b.lat) / 2) * r);
  const y = (b.lat - a.lat) * r;
  return Math.hypot(x, y) * 6371;
};

/** The stop at a position: the closest with the same name (searched for by name), else the closest within 150 m. */
export function pickStop(list, lat, lon, name) {
  const want = norm(name);
  const near = (list || []).filter((m) => m.type === 'STOP' && m.id && Number.isFinite(m.lat))
    .map((m) => ({ m, d: km({ lat, lon }, m) }))
    .sort((p, q) => p.d - q.d);
  const same = near.find((x) => x.d < 1 && (norm(x.m.name) === want || norm(x.m.name).startsWith(want) || want.startsWith(norm(x.m.name))));
  return (same || (near[0]?.d < 0.15 ? near[0] : null))?.m || null;
}

const colour = (c) => (c ? `#${String(c).replace(/^#/, '')}` : null);

/** Transitous stop times, simplified: [{ t, rt, live, mode, route, head, colour, text, agency, track, x, id }] (times as ISO, UTC). */
export function compactStopTimes(j, arr) {
  const seen = new Set();
  const out = [];
  for (const s of j.stopTimes || []) {
    const p = s.place || {};
    const t = arr ? p.scheduledArrival || p.arrival : p.scheduledDeparture || p.departure;
    const rt = arr ? p.arrival : p.departure;
    if (!t) continue;
    const metro = !LOCAL.test(s.mode || '') && METRO_AGENCY.test(s.agencyName || '');
    if (!LOCAL.test(s.mode || 'BUS') && !metro) continue;
    // The same trip listed under two stops of the same place (both sides of the road): once
    const k = `${s.tripId || ''}|${t}`;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push({
      t, rt: s.realTime ? rt || null : null, live: Boolean(s.realTime),
      mode: metro ? 'SUBWAY' : s.mode || 'BUS',
      route: s.routeShortName || s.displayName || s.tripShortName || s.routeLongName || '',
      head: arr ? s.tripFrom?.name || '' : s.headsign || s.tripTo?.name || '',
      colour: colour(s.routeColor), text: colour(s.routeTextColor),
      agency: s.agencyName || '',
      stop: p.name || '',
      track: p.track || p.scheduledTrack || '',
      x: Boolean(s.cancelled || s.tripCancelled),
    });
  }
  return out;
}

export async function onRequestGet({ request }) {
  const u = new URL(request.url);
  const at = u.searchParams.get('at') || '';
  const name = (u.searchParams.get('name') || '').slice(0, 120);
  const time = Date.parse(u.searchParams.get('time') || '') || Date.now();
  const arr = u.searchParams.get('arr') === '1';
  if (!LATLON.test(at)) return json({ error: 'bad request' }, 400, 60);
  const [lat, lon] = at.split(',').map(Number);
  const t = new Date(Math.floor(time / 60_000) * 60_000).toISOString();
  const key = new Request(`https://cache.local/stoptimes?at=${at}&name=${encodeURIComponent(norm(name))}&time=${t}${arr ? '&arr=1' : ''}`);
  const cache = caches.default;
  const hit = await cache.match(key);
  if (hit) return hit;
  try {
    // The stop's id: stops are kept by position and name, ids can change between timetable updates
    const g = await get(`${BASE}/api/v1/reverse-geocode?place=${at}&type=STOP&numResults=10`);
    if (!g.ok) return json({ error: `transitous ${g.status}` }, 502, 30);
    const stop = pickStop(await g.json(), lat, lon, name);
    if (!stop) return json({ stop: null, list: [] });
    let r = null;
    for (const v of ['v5', 'v6', 'v4']) {
      r = await get(`${BASE}/api/${v}/stoptimes?stopId=${encodeURIComponent(stop.id)}&time=${encodeURIComponent(t)}&n=60&window=7200${arr ? '&arriveBy=true&direction=LATER' : ''}`);
      if (r.status !== 404) break;
    }
    if (!r.ok) return json({ error: `transitous ${r.status}` }, 502, 30);
    const res = json({ stop: { name: stop.name, lat: stop.lat, lon: stop.lon }, list: compactStopTimes(await r.json(), arr) });
    await cache.put(key, res.clone());
    return res;
  } catch {
    return json({ error: 'unavailable' }, 502, 30);
  }
}
