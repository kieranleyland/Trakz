// How far each train on the live map is from the nearest mapped running line, by position type.
// Usage: node scripts/offline-check.mjs [headcode] [https://trakz.pages.dev]
const hc = (process.argv[2] || '').toUpperCase();
const base = process.argv[3] || 'https://trakz.pages.dev';
const j = (u) => fetch(`${base}${u}`).then((r) => (r.ok ? r.json() : null));
const { trains } = await j('/api/trains');
const idx = await j('/rail/index.json');
const cell = idx.cell;
const have = new Set(idx.cells);
const tiles = new Map();
const tile = (k) => {
  if (!tiles.has(k)) tiles.set(k, have.has(k) ? j(`/rail/${k}.json`).then((d) => d?.e || []) : Promise.resolve([]));
  return tiles.get(k);
};
const meters = (a, b) => {
  const x = (b[0] - a[0]) * Math.cos(((a[1] + b[1]) / 2) * Math.PI / 180);
  return Math.hypot(x, b[1] - a[1]) * 111_195;
};
async function nearest(p) {
  const cx = Math.floor(p[0] / cell), cy = Math.floor(p[1] / cell);
  let best = Infinity;
  for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
    for (const e of await tile(`${cx + dx}_${cy + dy}`)) {
      const pts = [];
      for (let i = 2; i < e.length; i += 2) pts.push([e[i], e[i + 1]]);
      const cosLat = Math.cos((p[1] * Math.PI) / 180);
      for (let i = 1; i < pts.length; i++) {
        const [ax, ay] = pts[i - 1], [bx, by] = pts[i];
        const ddx = (bx - ax) * cosLat, ddy = by - ay;
        const len2 = ddx * ddx + ddy * ddy;
        const t = len2 ? Math.max(0, Math.min(1, (((p[0] - ax) * cosLat) * ddx + (p[1] - ay) * ddy) / len2)) : 0;
        best = Math.min(best, meters(p, [ax + (bx - ax) * t, ay + (by - ay) * t]));
      }
    }
  }
  return best;
}
const placed = trains.filter((t) => t.lat !== null && t.lat !== undefined);
const by = new Map();
const out = [];
let n = 0;
for (const t of placed) {
  const d = await nearest([t.lon, t.lat]);
  out.push({ t, d });
  if (!by.has(t.precision)) by.set(t.precision, []);
  by.get(t.precision).push(d);
  if (++n % 500 === 0) console.error(`${n}/${placed.length}`);
}
const q = (a, f) => { const s = [...a].sort((x, y) => x - y); return Math.round(s[Math.min(s.length - 1, Math.floor(f * s.length))]); };
console.log('precision  count  median  p75  p90  >25m  >60m (metres from nearest running line)');
for (const [k, a] of by) console.log(k.padEnd(10), String(a.length).padStart(5), String(q(a, 0.5)).padStart(7), String(q(a, 0.75)).padStart(4), String(q(a, 0.9)).padStart(4), String(a.filter((d) => d > 25).length).padStart(5), String(a.filter((d) => d > 60).length).padStart(5));
const show = (o) => console.log(JSON.stringify({ descr: o.t.descr, d: Math.round(o.d), precision: o.t.precision, lat: o.t.lat, lon: o.t.lon, area: o.t.area, berth: o.t.berth, from: o.t.fromBerth, signal: o.t.signal, location: o.t.location }));
if (hc) { console.log(`--- ${hc}`); out.filter((o) => o.t.descr === hc).forEach(show); }
console.log('--- examples 25-200 m off by precision');
for (const k of by.keys()) out.filter((o) => o.t.precision === k && o.d > 25 && o.d < 200).slice(0, 6).forEach(show);
// Which signalling areas have most trains 25-200 m off
const areas = new Map();
for (const o of out) if (o.d > 25 && o.d < 200) areas.set(o.t.area, (areas.get(o.t.area) || 0) + 1);
console.log('areas with most 25-200 m offsets:', [...areas].sort((a, b) => b[1] - a[1]).slice(0, 12).map(([a, c]) => `${a}:${c}`).join(' '));
