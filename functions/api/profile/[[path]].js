// Your Trakz profile: saved journeys, favourite and recent searches and settings, the same on every device you
// link. No name, email or password: a profile is a random key that only your devices hold. Another device
// joins with a 6-digit code that works once, for 10 minutes.
//   POST /api/profile/create {}                 -> { token }
//   POST /api/profile/get    { token }          -> { data, at }      (data: { key: { v, at } })
//   POST /api/profile/put    { token, data }    -> { ok, at }
//   POST /api/profile/link   { token }          -> { code }          (show it on this device)
//   POST /api/profile/pair   { code }           -> { token }         (type it on the new device)
//   POST /api/profile/delete { token }          -> { ok }
// Kept 180 days after it was last used.
const json = (x, status = 200) => new Response(JSON.stringify(x), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
const hex = (b) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('');
const keyOf = async (token) => `p:${hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(token))))}`;
const okToken = (t) => typeof t === 'string' && /^[0-9a-f]{40}$/.test(t);
const TTL = 180 * 86_400;
const MAX = 200_000; // bytes
/** The settings a profile carries, and nothing else. */
export const KEYS = ['trakz.trips', 'trakz.favRoutes', 'trakz.recentRoutes', 'trakz.tripAlerts', 'trakz.routeOpts', 'trakz.mode', 'trakz.design', 'trakz.exitInfo', 'trakz.delayRepay'];

/** Only known keys, each { v, at } with a time. */
export function clean(data) {
  const out = {};
  for (const k of KEYS) {
    const e = data?.[k];
    if (e && typeof e === 'object' && Number.isFinite(e.at)) out[k] = { v: e.v ?? null, at: e.at };
  }
  return out;
}

export async function onRequest({ request, env, params }) {
  const kv = env.PUSH;
  if (!kv) return json({ error: 'Not set up' }, 503);
  if (request.method !== 'POST') return json({ error: 'Not found' }, 404);
  const what = (params.path || [])[0];
  const body = await request.json().catch(() => ({}));

  if (what === 'create') {
    const token = hex(crypto.getRandomValues(new Uint8Array(20)));
    await kv.put(await keyOf(token), JSON.stringify({ data: {}, at: Date.now() }), { expirationTtl: TTL });
    return json({ token });
  }
  if (what === 'pair') {
    // At most 20 tries in 10 minutes from one address, so codes can't be guessed
    const ip = request.headers.get('cf-connecting-ip') || 'x';
    const tries = Number(await kv.get(`pt:${ip}`)) || 0;
    if (tries >= 20) return json({ error: 'Too many tries. Wait 10 minutes.' }, 429);
    const code = String(body.code || '').replace(/\D/g, '');
    const token = /^\d{6}$/.test(code) ? await kv.get(`pc:${code}`) : null;
    if (!token) { await kv.put(`pt:${ip}`, String(tries + 1), { expirationTtl: 600 }); return json({ error: 'That code is wrong or has run out.' }, 404); }
    await kv.delete(`pc:${code}`);
    return json({ token });
  }
  if (!okToken(body.token)) return json({ error: 'No profile' }, 400);
  const key = await keyOf(body.token);
  const raw = await kv.get(key);
  if (!raw) return json({ error: 'This profile no longer exists' }, 404);
  const rec = JSON.parse(raw);

  if (what === 'get') {
    await kv.put(key, raw, { expirationTtl: TTL }); // used: keep it
    return json({ data: rec.data || {}, at: rec.at || 0 });
  }
  if (what === 'put') {
    // Each setting keeps its newest copy, so two devices changing different things don't undo each other
    const data = { ...(rec.data || {}) };
    for (const [k, e] of Object.entries(clean(body.data))) if (!data[k] || e.at >= data[k].at) data[k] = e;
    const out = JSON.stringify({ data, at: Date.now() });
    if (out.length > MAX) return json({ error: 'Too much to sync' }, 413);
    await kv.put(key, out, { expirationTtl: TTL });
    return json({ ok: true, data });
  }
  if (what === 'link') {
    let code = '';
    for (let i = 0; i < 5; i++) {
      code = String(100000 + (crypto.getRandomValues(new Uint32Array(1))[0] % 900000));
      if (!(await kv.get(`pc:${code}`))) break;
    }
    await kv.put(`pc:${code}`, body.token, { expirationTtl: 600 });
    return json({ code });
  }
  if (what === 'delete') {
    await kv.delete(key);
    return json({ ok: true });
  }
  return json({ error: 'Not found' }, 404);
}
