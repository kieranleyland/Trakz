// Which LDB method is configured, and does it accept timeOffset/timeWindow/numRows?
const key = process.env.RDM_LDB_KEY.trim(); const tpl = process.env.RDM_LDB_URL.trim();
const u = new URL(tpl.replace('{crs}', 'WIM'));
console.log('host-hash', u.host.length, 'path:', u.pathname.split('/').slice(-3).join('/'));
for (const q of ['', '?numRows=150&timeWindow=120', '?numRows=150&timeOffset=-60&timeWindow=120', '?timeOffset=60&timeWindow=120']) {
  const r = await fetch(tpl.replace('{crs}', 'WIM') + q, { headers: { 'x-apikey': key } });
  const j = await r.json().catch(() => null);
  const s = j?.trainServices || [];
  console.log(q || '(none)', r.status, s.length, s[0]?.std, s.at(-1)?.std, j ? '' : '');
  if (r.status !== 200) console.log(JSON.stringify(j).slice(0, 300));
}
const r = await fetch(tpl.replace('{crs}', 'CBG') + '?numRows=150&timeWindow=120', { headers: { 'x-apikey': key } });
const j = await r.json();
console.log('CBG keys', Object.keys(j), 'nrcc', JSON.stringify(j.nrccMessages || '').slice(0, 200));
for (const s of (j.trainServices || []).filter((x) => x.isCancelled || x.delayReason || x.cancelReason || x.etd !== 'On time').slice(0, 4)) console.log(JSON.stringify(s));
// Other method names on the same product, to see what is reachable
for (const m of ['GetArrivalBoard', 'GetArrDepBoardWithDetails', 'GetDepBoardWithDetails', 'GetArrivalDepartureBoard']) {
  const parts = u.pathname.split('/'); parts[parts.length - 2] = m;
  const r2 = await fetch(`${u.origin}${parts.join('/')}`, { headers: { 'x-apikey': key } });
  console.log(m, r2.status);
}
// The live site's endpoint
for (const c of ['CBG', 'WIM']) {
  const r = await fetch(`https://trakz.pages.dev/api/ldb/${c}?offset=0&window=60`);
  const t = await r.text();
  let j; try { j = JSON.parse(t); } catch { console.log('site', c, r.status, t.slice(0, 200)); continue; }
  if (j.error) { console.log('site', c, r.status, j); continue; }
  console.log('site', c, r.status, 'services', j.s.length, 'msgs', j.msgs.length);
  for (const s of j.s.filter((x) => x.x || x.etd !== 'On time').slice(0, 3)) console.log(' ', s.std, s.etd, s.plat, s.d, s.r, 'cp', s.cp.length, JSON.stringify(s.cp[0]));
}
