// /api/ldb/{CRS}?offset=<min>&window=<min> -> live departures from the Rail Data Marketplace
// Live Departure Board API (Darwin). Key and endpoint are Pages secrets RDM_LDB_KEY / RDM_LDB_URL
// (set by the deploy workflow). Returns a compact form; cached for 30 s per query.
const TTL = 30;
const mem = new Map(); // per-isolate cache: key -> { at, body }

const json = (body, status = 200, maxAge = TTL) => new Response(typeof body === 'string' ? body : JSON.stringify(body), {
  status,
  headers: { 'content-type': 'application/json', 'cache-control': `public, max-age=${maxAge}` },
});

const text = (html) => String(html || '').replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
const names = (list) => (list || []).map((x) => x.locationName).filter(Boolean).join(' & ');

export function compact(j) {
  return {
    at: j.generatedAt || null,
    msgs: (j.nrccMessages || []).map((m) => text(m.Value ?? m.value ?? m)).filter(Boolean).slice(0, 5),
    s: (j.trainServices || []).map((s) => ({
      id: s.serviceID,
      std: s.std || s.sta || null,
      etd: s.etd || s.eta || null,
      atd: s.atd || s.ata || null,
      plat: s.platform || null,
      x: Boolean(s.isCancelled || s.filterLocationCancelled),
      r: s.cancelReason || s.delayReason || null,
      o: names(s.origin),
      d: names(s.destination),
      dc: (s.destination || []).map((x) => x.crs).filter(Boolean),
      op: s.operatorCode || null,
      n: s.length || null,
      rsid: s.rsid || null,
      rf: s.isReverseFormation ? 1 : 0,
      df: s.detachFront ? 1 : 0,
      // Busyness where the operator publishes it: average loading % and a category (1 quiet .. 3 very busy)
      al: s.formation?.avgLoadingSpecified || Number.isFinite(s.formation?.avgLoading) ? s.formation?.avgLoading ?? null : null,
      lc: s.formation?.loadingCategory?.code ?? s.formation?.loadingCategory?.Value ?? null,
      aa: (s.adhocAlerts || []).map((m) => text(m?.Value ?? m?.value ?? m)).filter(Boolean).slice(0, 3),
      // Coaches: [number, class S/F/M, loading % or null, toilet (Standard / Accessible / None) or null,
      // toilet status (InService / NotInService / Unknown) or null]
      fm: (s.formation?.coaches || []).map((c) => [c.number || null, /^first/i.test(c.coachClass) ? 'F' : /^mixed/i.test(c.coachClass) ? 'M' : 'S', c.loadingSpecified || Number.isFinite(c.loading) ? c.loading ?? null : null, c.toilet?.value || c.toilet?.Value || c.toilet?.type || (typeof c.toilet === 'string' ? c.toilet : null), c.toilet?.status || null]),
      // Later stops: [crs, name, scheduled, expected, actual, cancelled, coaches]
      cp: (s.subsequentCallingPoints?.[0]?.callingPoint || []).map((c) => [c.crs || null, c.locationName, c.st || null, c.et || null, c.at || null, c.isCancelled ? 1 : 0, c.length || null]),
      // Earlier stops, same shape (actual times where the train has been)
      pc: (s.previousCallingPoints?.[0]?.callingPoint || []).map((c) => [c.crs || null, c.locationName, c.st || null, c.et || null, c.at || null, c.isCancelled ? 1 : 0, c.length || null]),
    })),
  };
}

export async function onRequest({ request, env, params }) {
  const crs = String(params.crs || '').toUpperCase();
  if (!/^[A-Z]{3}$/.test(crs)) return json({ error: 'bad station code' }, 400, 0);
  const key = (env.RDM_LDB_KEY || '').trim();
  const tpl = (env.RDM_LDB_URL || '').trim();
  if (!key || !tpl) return json({ error: 'Live departures not configured' }, 503, 300);
  const url = new URL(request.url);
  const clamp = (v, lo, hi, d) => (Number.isFinite(Number(v)) && v !== null ? Math.min(hi, Math.max(lo, Math.round(Number(v)))) : d);
  const offset = clamp(url.searchParams.get('offset'), -120, 119, 0);
  const window = clamp(url.searchParams.get('window'), 1, 120, 120);
  // ?type=arr: the arrivals board (same shape; times are arrival times)
  const arr = url.searchParams.get('type') === 'arr';
  const cacheKey = `${crs}/${offset}/${window}${arr ? '/arr' : ''}`;
  const hit = mem.get(cacheKey);
  if (hit && Date.now() - hit.at < TTL * 1000) return json(hit.body);

  // "With details" gives the later stops too; fall back to the URL as configured
  const base = tpl.includes('{crs}') ? tpl : `${tpl.replace(/\/$/, '')}/{crs}`;
  const detailed = base.replace(/\/GetDepartureBoard\//, arr ? '/GetArrBoardWithDetails/' : '/GetDepBoardWithDetails/');
  const query = `?numRows=150&timeOffset=${offset}&timeWindow=${window}`;
  let res;
  for (const t of arr ? [detailed, base.replace(/\/GetDepartureBoard\//, '/GetArrivalBoard/')] : detailed === base ? [base] : [detailed, base]) {
    res = await fetch(t.replace('{crs}', crs) + query, { headers: { 'x-apikey': key, accept: 'application/json' } }).catch(() => null);
    if (res?.ok) break;
  }
  if (!res?.ok) return json({ error: `Live departures unavailable (${res ? res.status : 'network'})` }, 502, 15);
  const body = JSON.stringify(compact(await res.json()));
  mem.set(cacheKey, { at: Date.now(), body });
  if (mem.size > 500) mem.delete(mem.keys().next().value);
  return json(body);
}
