// A soft per-visitor limit on the live-data API, so one visitor or a scraper can't use up the request
// allowances of National Rail, Network Rail, TfL and Transitous for everyone. Counted per Cloudflare
// isolate (approximate), and high enough that normal use never reaches it.
const WINDOW = 60_000;
const MAX = 600; // requests per visitor per minute
const hits = new Map(); // ip -> [windowStart, count]

export async function onRequest(ctx) {
  const { request } = ctx;
  const path = new URL(request.url).pathname;
  if (!path.startsWith('/api/') || path.startsWith('/api/push/')) return ctx.next();
  // Trakz Journeys fetches through its own Cloudflare functions (limited per visitor there); all its
  // visitors arrive from Cloudflare's addresses, so they aren't counted together here
  if (request.headers.get('cf-worker')) return ctx.next();
  const ip = request.headers.get('cf-connecting-ip') || 'unknown';
  const now = Date.now();
  let h = hits.get(ip);
  if (!h || now - h[0] > WINDOW) { h = [now, 0]; hits.set(ip, h); }
  h[1]++;
  if (hits.size > 5000) for (const [k, v] of hits) if (now - v[0] > WINDOW) hits.delete(k);
  if (h[1] > MAX) {
    const wait = Math.ceil((h[0] + WINDOW - now) / 1000);
    return new Response(JSON.stringify({ error: 'Too many requests: please wait a moment' }), {
      status: 429,
      headers: { 'content-type': 'application/json', 'retry-after': String(wait), 'cache-control': 'no-store' },
    });
  }
  return ctx.next();
}
