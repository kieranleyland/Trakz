// Push subscriptions for saved-journey notifications (stored in KV for the push worker to check).
//   GET  /api/push/key        the public key the browser subscribes with
//   POST /api/push/subscribe  { sub, trips, names, minChange }: the journeys to watch (no trips: stop)
//   POST /api/push/pending    { endpoint }: messages waiting for this phone (then cleared)
import { vapid, subId } from '../../_push.js';

const json = (x, status = 200) => new Response(JSON.stringify(x), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });

export async function onRequest({ request, env, params }) {
  const kv = env.PUSH;
  if (!kv) return json({ error: 'Push notifications are not set up on this site yet' }, 503);
  const what = (params.path || [])[0];
  if (what === 'key' && request.method === 'GET') return json({ key: (await vapid(kv)).publicKey });
  if (request.method !== 'POST') return json({ error: 'Not found' }, 404);
  const body = await request.json().catch(() => null);
  if (what === 'subscribe') {
    const sub = body?.sub;
    if (!sub?.endpoint || !/^https:\/\//.test(sub.endpoint)) return json({ error: 'No subscription' }, 400);
    const id = await subId(sub.endpoint);
    const trips = Array.isArray(body.trips) ? body.trips.slice(0, 20) : [];
    if (!trips.length) { await kv.delete(`sub:${id}`); return json({ ok: true, watching: 0 }); }
    const old = await kv.get(`sub:${id}`, 'json');
    const rec = { sub: { endpoint: sub.endpoint }, trips, names: body.names || {}, minChange: Number(body.minChange) || 5, sent: old?.sent || {} };
    const text = JSON.stringify(rec);
    if (text.length > 200_000) return json({ error: 'Too much to watch' }, 413);
    await kv.put(`sub:${id}`, text, { expirationTtl: 3 * 86_400 });
    return json({ ok: true, watching: trips.length });
  }
  if (what === 'pending') {
    if (!body?.endpoint) return json({ error: 'No endpoint' }, 400);
    const id = await subId(body.endpoint);
    const q = (await kv.get(`q:${id}`, 'json')) || [];
    if (q.length) await kv.delete(`q:${id}`);
    return json({ messages: q });
  }
  return json({ error: 'Not found' }, 404);
}
