// Probe the c2c Rail Data Marketplace APIs: is each key set, what status, and the shape of the answer.
// Prints no secrets.
const apis = [
  ['loading', 'RDM_C2C_LOADING_KEY', 'https://api1.raildata.org.uk/1075-average-passenger-loadings1_0/api/PassengerLoadingService'],
  ['formation', 'RDM_C2C_FORMATION_KEY', 'https://api1.raildata.org.uk/1075-live-train-formation-and-capacity1_/api/DSAService'],
];
const shape = (v, d = 0) => {
  if (Array.isArray(v)) return `[${v.length}] ${v.length ? shape(v[0], d + 1) : ''}`;
  if (v && typeof v === 'object') return d > 4 ? '{…}' : `{ ${Object.entries(v).slice(0, 25).map(([k, x]) => `${k}: ${shape(x, d + 1)}`).join(', ')} }`;
  return JSON.stringify(v)?.slice(0, 60);
};
for (const [name, env, url] of apis) {
  const key = (process.env[env] || '').trim();
  console.log(`== ${name}: key ${key ? 'set' : 'MISSING'}`);
  if (!key) continue;
  for (const q of ['', process.argv[2] || '']) {
    if (q === '' && process.argv[2]) continue;
    const res = await fetch(url + q, { headers: { 'x-apikey': key, accept: 'application/json' } }).catch((e) => ({ status: `network ${e.message}` }));
    console.log(`${name} ${q || '(no query)'} -> HTTP ${res.status} ${res.headers?.get?.('content-type') || ''}`);
    const text = res.text ? await res.text() : '';
    try { console.log(shape(JSON.parse(text))); } catch { console.log(text.slice(0, 1500)); }
  }
}
