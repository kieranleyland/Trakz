// /api/darwin/{health,svc} -> the Darwin service: on our own server (DARWIN_URL + shared key, set by the
// deploy workflow), or the Cloudflare Container worker via a service binding (DARWIN_SVC) if that's used.
export async function onRequest({ request, env }) {
  const url = new URL(request.url);
  const path = url.pathname.replace(/^\/api\/darwin/, '') || '/health';
  if (!['/health', '/svc'].includes(path)) return new Response('Not found', { status: 404 });
  if (env.DARWIN_URL && env.DARWIN_KEY) {
    const res = await fetch(`${env.DARWIN_URL}${path}${url.search}`, { headers: { 'x-trakz-key': env.DARWIN_KEY }, cf: { cacheTtl: 0 } });
    return new Response(res.body, { status: res.status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
  }
  if (env.DARWIN_SVC) return env.DARWIN_SVC.fetch(request);
  return new Response(JSON.stringify({ error: 'Darwin service not deployed' }), { status: 503, headers: { 'content-type': 'application/json' } });
}
