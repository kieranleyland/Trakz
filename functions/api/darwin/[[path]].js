// /api/darwin/* -> the trakz-darwin worker (Darwin Push Port forecasts), via a service binding
// that the deploy workflow adds once that worker exists.
export async function onRequest({ request, env }) {
  if (!env.DARWIN_SVC) {
    return new Response(JSON.stringify({ error: 'Darwin service not deployed' }), { status: 503, headers: { 'content-type': 'application/json' } });
  }
  return env.DARWIN_SVC.fetch(request);
}
