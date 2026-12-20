// /api/places?q=pelaw -> metro, tram and bus stops in the UK matching the text, from Transitous
// (https://transitous.org, MOTIS geocoding). Rail stations come from the station list in the page.
// Answers are cached for a day, and the page only asks after a short pause in typing.
const API = 'https://api.transitous.org/api/v1/geocode';
const UA = 'trakz-journeys/0.1 (+https://github.com/kieranleyland/trakz-journeys; https://trakz-journeys.pages.dev)';
const TTL = 86400;

const json = (body, status = 200, maxAge = TTL) => new Response(JSON.stringify(body), {
  status,
  headers: { 'content-type': 'application/json', 'cache-control': `public, max-age=${maxAge}` },
});

const inUk = (m) => (m.country ? m.country === 'GB' || m.country === 'IM' || m.country === 'JE' || m.country === 'GG'
  : m.lat > 49.8 && m.lat < 61 && m.lon > -8.7 && m.lon < 2);

/** The town or district a stop is in, to tell stops with the same name apart. */
function areaOf(m) {
  const areas = (m.areas || []).filter((a) => a.name && a.name !== m.name);
  const pick = areas.find((a) => a.default) || areas.find((a) => a.adminLevel >= 7 && a.adminLevel <= 10) || areas[0];
  return pick?.name || '';
}

export function compactPlaces(list) {
  const seen = new Set();
  const out = [];
  for (const m of list || []) {
    if (m.type !== 'STOP' || !inUk(m) || !Number.isFinite(m.lat) || !Number.isFinite(m.lon)) continue;
    const area = areaOf(m);
    const k = `${m.name}|${area}`;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push({ n: m.name, la: +m.lat.toFixed(5), lo: +m.lon.toFixed(5), area, modes: m.modes || [] });
  }
  return out.slice(0, 8);
}

export async function onRequestGet({ request }) {
  const q = (new URL(request.url).searchParams.get('q') || '').trim().toLowerCase().replace(/\s+/g, ' ').slice(0, 60);
  if (q.length < 3) return json({ places: [] });
  const key = new Request(`https://cache.local/places?q=${encodeURIComponent(q)}`);
  const cache = caches.default;
  const hit = await cache.match(key);
  if (hit) return hit;
  let r;
  try {
    r = await fetch(`${API}?text=${encodeURIComponent(q)}&type=STOP&numResults=20&place=54.0,-2.5&placeBias=0.5`, { headers: { 'user-agent': UA, accept: 'application/json' } });
  } catch {
    return json({ error: 'unavailable' }, 502, 30);
  }
  if (!r.ok) return json({ error: `transitous ${r.status}` }, 502, 30);
  const res = json({ places: compactPlaces(await r.json()) });
  await cache.put(key, res.clone());
  return res;
}
