// /api/local?from=lat,lon&to=lat,lon&at=2026-12-12T09:00:00Z[&arrive=1] -> bus, tram and Metro options between two
// places (rail stations outside London, or any stop someone searches from or to), from Transitous (https://transitous.org, MOTIS 2 API).
// Transitous is run by volunteers for open-source, non-commercial apps: only called when someone opens a
// connection's details, and answers are cached for 5 minutes (times rounded to 5 minutes).
const API = 'https://api.transitous.org/api/v5/plan';
const UA = 'trakz-journeys/0.1 (+https://github.com/kieranleyland/trakz-journeys; https://trakz-journeys.pages.dev)';
const LATLON = /^-?\d{1,2}\.\d{1,6},-?\d{1,3}\.\d{1,6}$/;
const TTL = 300;
const MODES = new Set(['FERRY', 'BUS', 'COACH', 'TRAM', 'SUBWAY', 'METRO']);

const json = (body, status = 200, maxAge = TTL) => new Response(JSON.stringify(body), {
  status,
  headers: { 'content-type': 'application/json', 'cache-control': `public, max-age=${maxAge}` },
});

const place = (p) => (p ? { name: p.name || null, lat: p.lat, lon: p.lon } : null);

/** Transitous itineraries, simplified: [{ dep, arr, dur, transfers, legs: [{ mode, route, agency, head, colour, from, to, dep, arr, sdep, sarr, rt, dur }] }] */
export function compactPlan(j) {
  return (j.itineraries || []).slice(0, 5).map((it) => ({
    dep: it.startTime, arr: it.endTime, dur: Math.round((it.duration || 0) / 60), transfers: it.transfers ?? 0,
    legs: (it.legs || []).map((l) => ({
      mode: l.mode,
      route: l.routeShortName || l.routeLongName || null,
      agency: l.agencyName || null,
      head: l.headsign || null,
      colour: l.routeColor ? `#${String(l.routeColor).replace(/^#/, '')}` : null,
      from: place(l.from), to: place(l.to),
      dep: l.startTime, arr: l.endTime,
      sdep: l.scheduledStartTime || null, sarr: l.scheduledEndTime || null,
      rt: Boolean(l.realTime),
      dur: Math.round((l.duration || 0) / 60),
      stops: (l.intermediateStops || []).length,
      via: (l.intermediateStops || []).slice(0, 40).map((x) => [x.name || '', x.arrival || x.departure || null]),
      m: Number.isFinite(l.distance) ? Math.round(l.distance) : null,
      fromTrack: l.from?.track || null,
    })),
  }));
}

export async function onRequestGet({ request }) {
  const u = new URL(request.url);
  const from = u.searchParams.get('from') || '';
  const to = u.searchParams.get('to') || '';
  const at = Date.parse(u.searchParams.get('at') || '');
  const arrive = u.searchParams.get('arrive') === '1';
  if (!LATLON.test(from) || !LATLON.test(to) || !Number.isFinite(at)) return json({ error: 'bad request' }, 400, 60);
  // Means of transport the user allows (Options); empty means Transitous's default (all of them)
  const modes = (u.searchParams.get('modes') || '').split(',').filter(Boolean);
  if (modes.some((m) => !MODES.has(m))) return json({ error: 'bad modes' }, 400, 60);
  const tm = modes.length ? `&transitModes=${modes.join(',')}` : '';
  const t = new Date(Math.floor(at / 300_000) * 300_000).toISOString();
  const key = new Request(`https://cache.local/plan?from=${from}&to=${to}&at=${t}${arrive ? '&arrive=1' : ''}${tm}`);
  const cache = caches.default;
  const hit = await cache.match(key);
  if (hit) return hit;
  const url = `${API}?fromPlace=${from}&toPlace=${to}&time=${encodeURIComponent(t)}${arrive ? '&arriveBy=true' : ''}${tm}`;
  let r;
  try {
    r = await fetch(url, { headers: { 'user-agent': UA, accept: 'application/json' } });
  } catch {
    return json({ error: 'unavailable' }, 502, 30);
  }
  if (!r.ok) return json({ error: `transitous ${r.status}` }, 502, 30);
  const res = json({ its: compactPlan(await r.json()) });
  await cache.put(key, res.clone());
  return res;
}
