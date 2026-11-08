// Counts "rogue" trains on the live site: map position far from the station of the train's own
// latest TRUST report (an independent source). Usage: node scripts/rogue-check.mjs https://trakz.pages.dev
const base = process.argv[2] || 'https://trakz.pages.dev';
const [{ trains }, stations] = await Promise.all([
  fetch(`${base}/api/trains`).then((r) => r.json()),
  fetch(`${base}/data/stations.json`).then((r) => r.json()),
]);
const byName = new Map(stations.map((s) => [s.n.toLowerCase(), s]));
const km = (a, b) => {
  const x = (b.lo - a.lon) * Math.cos(((a.lat + b.la) / 2) * Math.PI / 180);
  return Math.sqrt(x * x + (b.la - a.lat) ** 2) * 111.2;
};
const nowWall = Date.now(); // TRUST times are UK wall clock; in GMT this equals UTC (BST: off by 1 h)
let checked = 0;
const rogue = [];
const byPrecision = {};
for (const t of trains) {
  const d = t.details;
  if (t.lat === null || !d?.lastReport || !d.lastTime) continue;
  if (Math.abs(nowWall - d.lastTime) > 20 * 60_000 + 3600_000) continue; // stale report
  const st = byName.get(d.lastReport.toLowerCase());
  if (!st) continue;
  checked++;
  const dist = km(t, st);
  if (dist > 25) {
    rogue.push({ id: t.id, at: t.location, precision: t.precision, signal: t.signal, report: d.lastReport, km: Math.round(dist) });
    byPrecision[t.precision] = (byPrecision[t.precision] || 0) + 1;
  }
}
console.log(JSON.stringify({ trains: trains.length, checked, rogue: rogue.length, rogueByPrecision: byPrecision }));
for (const r of rogue.slice(0, 15)) console.log(JSON.stringify(r));
