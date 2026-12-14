// Other operators' own data files (Rail Data Marketplace) -> compact tables for Trakz Journeys.
//   node scripts/build-operators.mjs
// uploads/transpennine/*.csv  TransPennine Express passenger counts -> public/data/tp-loads.json
//   { file, l: { "hc|crs|HH:MM": [[mon..sun average people on board leaving, or null], fleet, few-counts day bits] } }
// uploads/west-midlands/*.xlsx  West Midlands Trains formations and capacities -> public/data/wmt-plan.json
//   { file, f: [[formation, vehicles, seats, total capacity], ...], l: { "hc|crs|HH:MM": [weekday, Saturday, Sunday formation index or -1] } }
// Keys are the exact headcode, station and public departure time: nothing is inferred.
// The newest file in each folder (by name) is used.
import { readFileSync, writeFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { readXlsx } from './lib/xlsx.mjs';

const require = createRequire(import.meta.url);
const newest = (dir, re) => (existsSync(dir) ? readdirSync(dir).filter((f) => re.test(f)).sort().map((f) => join(dir, f)).at(-1) : null);

function readCsv(file) {
  const rows = [];
  for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
    if (!line) continue;
    const out = []; let cur = ''; let q = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (q) { if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; } else if (ch === '"') q = false; else cur += ch; }
      else if (ch === '"') q = true; else if (ch === ',') { out.push(cur); cur = ''; } else cur += ch;
    }
    out.push(cur);
    rows.push(out);
  }
  return rows;
}

// ---- TransPennine Express passenger counts
const tpFile = newest('uploads/transpennine', /\.csv$/i);
if (tpFile) {
  const rows = readCsv(tpFile);
  const head = rows.shift();
  const col = (n) => { const i = head.indexOf(n); if (i < 0) throw new Error(`[tp] no column "${n}"`); return i; };
  const C = { hc: col('Headcode'), crs: col('Departure from CRS'), dep: col('Departure from GBTT time'), dow: col('Service Week Day'),
    occ: col('Mean Occupancy'), n: col('Sample Size'), fleet: col('Fleet Type') };
  const DOW = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
  const l = {};
  const samples = {};
  for (const r of rows) {
    const i = DOW.indexOf(r[C.dow]);
    if (i < 0 || !r[C.hc] || !r[C.crs] || !r[C.dep] || r[C.occ] === '') continue;
    const k = `${r[C.hc]}|${r[C.crs]}|${r[C.dep].slice(0, 5)}`;
    const n = Number(r[C.n]) || 0;
    const e = (l[k] ??= [[null, null, null, null, null, null, null], r[C.fleet] || '', 0]);
    const s = (samples[k] ??= []);
    // Two rows for the same train, stop and day: keep the one with more counts
    if (s[i] !== undefined && s[i] >= n) continue;
    s[i] = n;
    e[0][i] = Math.round(Number(r[C.occ]));
    e[2] = n < 3 ? e[2] | (1 << i) : e[2] & ~(1 << i);
  }
  writeFileSync('public/data/tp-loads.json', JSON.stringify({ file: tpFile.split('/').pop(), l }));
  console.log(`[tp] ${tpFile}: ${Object.keys(l).length} departures counted`);
} else console.log('[tp] no passenger counts uploaded');

// ---- West Midlands Trains formations and capacities
const wmtFile = newest('uploads/west-midlands', /\.xlsx$/i);
if (wmtFile) {
  const norm = (n) => String(n).toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').trim();
  const byName = new Map(require('uk-railway-stations').map((x) => [norm(x.stationName), x.crsCode]));
  // Names written differently in the file
  const ALIAS = { university: 'UNI', 'stratford parkway': 'STY', 'garston hertfordshire': 'GSN' };
  const crsOf = (name) => {
    const n = norm(name);
    if (ALIAS[n]) return ALIAS[n];
    const m = n.replace(/\b(hl|ll|high level|low level|tc plat)$/, '').trim().replace(/\bpw\b|\bpark way\b/, 'parkway');
    return byName.get(n) || byName.get(m) || null;
  };
  const sheets = readXlsx(wmtFile);
  const DAYS = [['Mon-Fri', /mon|week/i], ['Sat', /sat/i], ['Sun', /sun/i]];
  const f = []; const fIdx = new Map(); const l = {}; const unknown = new Map();
  for (const [d, [, re]] of DAYS.entries()) {
    const name = Object.keys(sheets).find((s) => re.test(s));
    if (!name) continue;
    const [head, ...rows] = sheets[name];
    const col = (n) => { const i = head.indexOf(n); if (i < 0) throw new Error(`[wmt] ${name}: no column "${n}"`); return i; };
    const C = { hc: col('Headcode'), st: col('Station Name'), dep: col('Departure Time'), fm: col('Formation'), veh: col('Vehicles'),
      tot: col('Total Capacity'), seats: col('Seating Capacity') };
    for (const r of rows) {
      const st = r[C.st];
      if (!st || st === '.' || typeof r[C.dep] !== 'number' || !r[C.hc] || !r[C.fm]) continue;
      const crs = crsOf(st);
      if (!crs) { unknown.set(st, (unknown.get(st) || 0) + 1); continue; }
      // Working times run in half minutes; the public time is the whole minute
      const mins = Math.floor(Math.round(r[C.dep] * 2880) / 2) % 1440;
      const t = `${String(Math.floor(mins / 60)).padStart(2, '0')}:${String(mins % 60).padStart(2, '0')}`;
      const fk = [r[C.fm], r[C.veh], r[C.seats], r[C.tot]].join('|');
      if (!fIdx.has(fk)) { fIdx.set(fk, f.length); f.push([String(r[C.fm]), Number(r[C.veh]) || 0, Number(r[C.seats]) || 0, Number(r[C.tot]) || 0]); }
      (l[`${r[C.hc]}|${crs}|${t}`] ??= [-1, -1, -1])[d] = fIdx.get(fk);
    }
  }
  writeFileSync('public/data/wmt-plan.json', JSON.stringify({ file: wmtFile.split('/').pop(), f, l }));
  console.log(`[wmt] ${wmtFile}: ${Object.keys(l).length} departures, ${f.length} formations`
    + (unknown.size ? `; stations not recognised: ${[...unknown.keys()].join(', ')}` : ''));
} else console.log('[wmt] no formations uploaded');
