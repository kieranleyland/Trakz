// What train/formation details does the LDB API give? Union of service keys, formation samples, service details.
const key = process.env.RDM_LDB_KEY.trim(); const tpl = process.env.RDM_LDB_URL.trim();
const det = tpl.replace('/GetDepartureBoard/', '/GetDepBoardWithDetails/');
const keys = new Map(); let sample = null; let svcId = null; let longest = null;
for (const crs of ['CBG', 'WIM', 'KGX', 'PAD', 'EUS', 'BHM', 'MAN', 'GLC', 'BTN', 'LST']) {
  const r = await fetch(det.replace('{crs}', crs) + '?numRows=60&timeWindow=120', { headers: { 'x-apikey': key } });
  const j = await r.json().catch(() => ({}));
  for (const s of j.trainServices || []) {
    for (const k of Object.keys(s)) keys.set(k, (keys.get(k) || 0) + 1);
    if (s.formation && !sample) sample = { crs, s: s.formation };
    for (const cp of s.subsequentCallingPoints?.[0]?.callingPoint || []) for (const k of Object.keys(cp)) keys.set('cp.' + k, (keys.get('cp.' + k) || 0) + 1);
    if (!svcId && s.serviceID) svcId = s.serviceID;
    if (s.length > (longest?.length || 0)) longest = { crs, length: s.length, rsid: s.rsid, op: s.operatorCode };
  }
}
console.log('keys', JSON.stringify([...keys]));
console.log('formation sample', JSON.stringify(sample).slice(0, 1500));
console.log('longest', JSON.stringify(longest));
const u = new URL(tpl.replace('{crs}', 'X'));
const parts = u.pathname.split('/'); parts[parts.length - 2] = 'GetServiceDetails'; parts[parts.length - 1] = encodeURIComponent(svcId);
const r = await fetch(u.origin + parts.join('/'), { headers: { 'x-apikey': key } });
const t = await r.text();
console.log('GetServiceDetails', r.status, t.slice(0, 1500));
