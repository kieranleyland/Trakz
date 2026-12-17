// /api/formation/c2c -> c2c trains running with less room than planned today, from c2c's Live Train Formation &
// Capacity API (Rail Data Marketplace; key: Pages secret RDM_C2C_FORMATION_KEY). c2c sends, for each train at each
// station, its planned capacity and the units actually assigned. c2c allows 750 requests a month, so the hub
// Durable Object counts them for the whole site: at most one an hour, never more than 700 a month.
const URL_ = 'https://api1.raildata.org.uk/1075-live-train-formation-and-capacity1_/api/DSAService';
const TTL = 300;
let mem = null; // { at, body }

const json = (body, status = 200, maxAge = TTL) => new Response(typeof body === 'string' ? body : JSON.stringify(body), {
  status,
  headers: { 'content-type': 'application/json', 'cache-control': `public, max-age=${maxAge}` },
});

/** Records -> { date: ["headcode|HH:MM" departing a station with less seating + standing room than planned] }. */
export function shortTrains(records) {
  const by = new Map();
  for (const x of records || []) {
    if (!x?.Headcode || !x.Departure_Time || !x.Date) continue;
    const k = `${x.Date}|${x.Headcode}|${x.Departure_Time}|${x.Origin}`;
    if (!by.has(k)) by.set(k, []);
    by.get(k).push(x);
  }
  const out = {};
  for (const [k, xs] of by) {
    const [date, hc, dep] = k.split('|');
    const plan = Math.max(...xs.map((x) => (x.Total_Planned_Seating_Capacity_For_Service || 0) + (x.Total_Planned_Standing_Capacity_For_Service || 0)));
    const units = xs.filter((x) => x.Asset_Assigned);
    if (!plan || !units.length) continue; // nothing assigned yet: nothing to compare
    const room = units.reduce((n, x) => n + (x.Seating_Capacity || 0) + (x.Standing_Capacity || 0), 0);
    if (room < plan) (out[date] ||= []).push(`${hc}|${dep}`);
  }
  return out;
}

const hubGate = (env, init) => env.TRAKZ_HUB.get(env.TRAKZ_HUB.idFromName('uk')).fetch('https://hub/internal/c2c-gate', init);

export async function onRequest({ env }) {
  const key = (env.RDM_C2C_FORMATION_KEY || '').trim();
  if (!key || !env.TRAKZ_HUB) return json({ error: 'not configured' }, 503, 300);
  if (mem && Date.now() - mem.at < TTL * 1000) return json(mem.body);
  const g = await hubGate(env).then((r) => r.json()).catch(() => null);
  if (!g) return json({ error: 'c2c formation unavailable (hub)' }, 502, 60);
  if (!g.lease) {
    if (!g.body) return json({ error: 'c2c formation not fetched yet' }, 503, 60);
    mem = { at: Date.now(), body: g.body };
    return json(g.body);
  }
  const res = await fetch(URL_, { headers: { 'x-apikey': key, accept: 'application/json' } }).catch(() => null);
  const body = res?.ok ? JSON.stringify({ at: new Date().toISOString(), short: shortTrains((await res.json().catch(() => ({}))).dsaRecords) }) : '';
  await hubGate(env, { method: 'POST', body }).catch(() => {});
  if (!body) return g.body ? json(g.body) : json({ error: `c2c formation unavailable (${res ? res.status : 'network'})` }, 502, 60);
  mem = { at: Date.now(), body };
  return json(body);
}
