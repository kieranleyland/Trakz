// Diagnostic: call the Rail Data Marketplace Live Departure Board API and show what comes back.
// Key: RDM_LDB_KEY. Optional RDM_LDB_URL: the board endpoint shown on the product page; "{crs}" is replaced.
const key = (process.env.RDM_LDB_KEY || '').trim();
const crs = (process.argv[2] || 'WIM').toUpperCase();
if (!key) { console.log('RDM_LDB_KEY not set'); process.exit(1); }
const candidates = [
  process.env.RDM_LDB_URL,
  'https://api1.raildata.org.uk/1010-live-departure-board-dep1_2/LDBWS/api/20220120/GetDepBoardWithDetails/{crs}',
  'https://api1.raildata.org.uk/1010-live-arrival-and-departure-boards-arr-and-dep1_1/LDBWS/api/20220120/GetArrDepBoardWithDetails/{crs}',
  'https://api1.raildata.org.uk/1010-live-departure-board-dep/LDBWS/api/20220120/GetDepBoardWithDetails/{crs}',
].filter(Boolean);
const summarise = (o, d = 0) => (o && typeof o === 'object' && d < 3
  ? `{${Object.keys(o).slice(0, 25).map((k) => `${k}${Array.isArray(o[k]) ? `[${o[k].length}]` : typeof o[k] === 'object' && o[k] ? summarise(o[k], d + 1) : ''}`).join(',')}}`
  : '');
for (const tpl of candidates) {
  const url = tpl.replace('{crs}', crs);
  try {
    const res = await fetch(url, { headers: { 'x-apikey': key, accept: 'application/json' } });
    const text = await res.text();
    console.log(`== ${url.replace(/\/[A-Z]{3}$/, '/{crs}')} -> HTTP ${res.status} ${res.headers.get('content-type')}`);
    let j = null;
    try { j = JSON.parse(text); } catch { /* not json */ }
    if (!j) { console.log(text.slice(0, 300)); continue; }
    console.log('shape:', summarise(j).slice(0, 1500));
    const svc = j.trainServices?.[0];
    if (svc) console.log('first service:', JSON.stringify(svc).slice(0, 2500));
    if (res.ok) break;
  } catch (e) {
    console.log(`== ${url} -> ${e.message}`);
  }
}
