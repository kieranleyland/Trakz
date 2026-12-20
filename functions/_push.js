// Web Push without payloads: the push only wakes the phone's service worker, which then fetches its messages
// from /api/push/pending. The VAPID key pair is made once and kept in KV (it never leaves Cloudflare).
const b64u = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const enc = new TextEncoder();

export async function vapid(kv) {
  const have = await kv.get('vapid', 'json');
  if (have) return have;
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const v = { publicKey: b64u(await crypto.subtle.exportKey('raw', pair.publicKey)), privateJwk: await crypto.subtle.exportKey('jwk', pair.privateKey) };
  await kv.put('vapid', JSON.stringify(v));
  return v;
}

/** One subscription's id: a hash of its push endpoint. */
export async function subId(endpoint) {
  const h = await crypto.subtle.digest('SHA-256', enc.encode(String(endpoint)));
  return [...new Uint8Array(h)].slice(0, 16).map((x) => x.toString(16).padStart(2, '0')).join('');
}

/** Wake a subscription's service worker. Returns the push service's HTTP status. */
export async function sendPush(sub, v, ttl = 900) {
  const url = new URL(sub.endpoint);
  const head = b64u(enc.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const body = b64u(enc.encode(JSON.stringify({ aud: url.origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: 'https://trakz.pages.dev' })));
  const key = await crypto.subtle.importKey('jwk', v.privateJwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, enc.encode(`${head}.${body}`));
  const r = await fetch(sub.endpoint, {
    method: 'POST',
    headers: { Authorization: `vapid t=${head}.${body}.${b64u(sig)}, k=${v.publicKey}`, TTL: String(ttl), Urgency: 'high', 'Content-Length': '0' },
  });
  return r.status;
}
