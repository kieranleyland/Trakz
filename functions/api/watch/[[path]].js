// Saved journeys on your watch. The site links a watch with a 6-digit code, then keeps a copy of your saved
// journeys here for that watch to read (only times, stations, trains and platforms; deleted after 30 days unused).
//   POST /api/watch/link  {}                      -> { code, token }  (code works for 10 minutes)
//   POST /api/watch/pair  { code }                -> { token }        (the watch, once)
//   POST /api/watch/trips { token, trips }        -> { ok }           (the site, whenever your list changes)
//   POST /api/watch/get   { token }               -> { trips }        (the watch)
const json = (x, status = 200) => new Response(JSON.stringify(x), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
const hex = (b) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('');
const keyOf = async (token) => `w:${hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(token))))}`;
const okToken = (t) => typeof t === 'string' && /^[0-9a-f]{40}$/.test(t);
const TTL = 30 * 86_400;

/** Only what the watch shows: no ids beyond the train's headcode. */
export function slim(trips) {
  const s = (v, n = 60) => (typeof v === 'string' ? v.slice(0, n) : '');
  const t = (v) => (Number.isFinite(v) ? v : 0);
  return (Array.isArray(trips) ? trips : []).slice(0, 20).map((j) => ({
    depW: t(j?.depW), arrW: t(j?.arrW),
    legs: (Array.isArray(j?.legs) ? j.legs : []).slice(0, 12).map((l) => ({
      kind: l?.kind === 'tube' ? 'tube' : 'rail',
      from: s(l?.from, 8), to: s(l?.to, 8), fromName: s(l?.fromName), toName: s(l?.toName),
      hc: s(l?.hc, 8), dest: s(l?.dest), op: s(l?.op, 40), line: s(l?.line, 40),
      depW: t(l?.depW), arrW: t(l?.arrW), plat: s(l?.plat, 6), arrPlat: s(l?.arrPlat, 6),
    })),
  })).filter((j) => j.legs.length);
}

export async function onRequest({ request, env, params }) {
  const kv = env.PUSH;
  if (!kv) return json({ error: 'Not set up' }, 503);
  if (request.method !== 'POST') return json({ error: 'Not found' }, 404);
  const what = (params.path || [])[0];
  const body = await request.json().catch(() => ({}));
  if (what === 'link') {
    const token = hex(crypto.getRandomValues(new Uint8Array(20)));
    let code = '';
    for (let i = 0; i < 5; i++) {
      code = String(100000 + (crypto.getRandomValues(new Uint32Array(1))[0] % 900000));
      if (!(await kv.get(`wc:${code}`))) break;
    }
    await kv.put(`wc:${code}`, token, { expirationTtl: 600 });
    return json({ code, token });
  }
  if (what === 'pair') {
    const code = String(body?.code || '').replace(/\D/g, '');
    if (code.length !== 6) return json({ error: 'Enter the 6-digit code' }, 400);
    const token = await kv.get(`wc:${code}`);
    if (!token) return json({ error: 'That code has expired or is wrong' }, 404);
    await kv.delete(`wc:${code}`);
    return json({ token });
  }
  if (!okToken(body?.token)) return json({ error: 'Not linked' }, 401);
  const key = await keyOf(body.token);
  if (what === 'trips') {
    const text = JSON.stringify({ trips: slim(body.trips), at: Date.now() });
    if (text.length > 100_000) return json({ error: 'Too many journeys' }, 413);
    await kv.put(key, text, { expirationTtl: TTL });
    return json({ ok: true });
  }
  if (what === 'get') {
    const rec = await kv.get(key, 'json');
    if (rec) await kv.put(key, JSON.stringify(rec), { expirationTtl: TTL }); // still in use: keep it
    return json({ trips: rec?.trips || [], at: rec?.at || 0 });
  }
  return json({ error: 'Not found' }, 404);
}
