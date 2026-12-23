// Forward a request to the single Trakz hub Durable Object (defined in the trakz-feed worker).
export function toHub(context) {
  const { request, env } = context;
  if (!env.TRAKZ_HUB) {
    return new Response(JSON.stringify({ error: 'TRAKZ_HUB binding missing: deploy the trakz-feed worker first' }), {
      status: 503,
      headers: { 'content-type': 'application/json' },
    });
  }
  const stub = env.TRAKZ_HUB.get(env.TRAKZ_HUB.idFromName('uk'));
  const headers = new Headers(request.headers);
  headers.set('x-trakz-origin', new URL(request.url).origin);
  // Say why when the hub can't be reached (instead of Cloudflare's bare error page)
  return stub.fetch(new Request(request, { headers })).catch((err) => new Response(JSON.stringify({ error: 'hub unavailable', detail: String(err?.message || err).slice(0, 300) }), {
    status: 503,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  }));
}
