// Builds public/tube/network.json, the London Underground + DLR network used for Tube connections in
// the journey planner. Source: the "tubemaps" datasets by Nicola Greco (ISC licence),
// github.com/nicola/tubemaps/tree/master/datasets (london.stations.csv, london.lines.csv,
// london.connections.csv: minutes between adjacent stations). Usage:
//   node scripts/build-tube.mjs <dir with the three CSVs>
// Changes since that data: the East London line is now London Overground (in the rail timetable, so
// dropped here) and the Northern line runs to Battersea Power Station (added below).
import fs from 'node:fs';
import path from 'node:path';

const dir = process.argv[2];
const csv = (f) => fs.readFileSync(path.join(dir, f), 'utf8').trim().split('\n').slice(1)
  .map((l) => l.match(/("[^"]*"|[^,]*)(,|$)/g).map((c) => c.replace(/,$/, '').replace(/^"|"$/g, '')));

const lines = {};
for (const [id, name, colour] of csv('london.lines.csv')) if (id !== '5') lines[id] = { n: name.replace(/ Line$/, ' line'), c: `#${colour}` };
lines['9'].c = '#000000';
const stations = csv('london.stations.csv').map(([id, la, lo, n]) => ({ id: Number(id), la: Number(la), lo: Number(lo), n }));
const edges = csv('london.connections.csv').filter(([, , l]) => l !== '5').map(([a, b, l, t]) => [Number(a), Number(b), l, Number(t)]);

// Northern line Battersea extension (opened 2021)
const add = (n, la, lo) => { const id = Math.max(...stations.map((s) => s.id)) + 1; stations.push({ id, la, lo, n }); return id; };
const byName = (n) => stations.find((s) => s.n === n).id;
const nine = add('Nine Elms', 51.4799, -0.1286);
const bps = add('Battersea Power Station', 51.4794, -0.1422);
edges.push([byName('Kennington'), nine, '9', 3], [nine, bps, '9', 2]);

const used = new Set(edges.flatMap(([a, b]) => [a, b]));
const keep = stations.filter((s) => used.has(s.id));
const idx = new Map(keep.map((s, i) => [s.id, i]));
const out = {
  source: 'tubemaps datasets (Nicola Greco, ISC licence), with the Northern line extension added',
  lines,
  st: keep.map((s) => [s.n, s.la, s.lo]),
  e: edges.map(([a, b, l, t]) => [idx.get(a), idx.get(b), l, Math.max(1, t)]),
};
fs.writeFileSync('public/tube/network.json', JSON.stringify(out));
console.log(`${out.st.length} stations, ${out.e.length} links`);
