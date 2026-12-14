// Greater Anglia operator data (Rail Data Marketplace) -> compact tables for Trakz Journeys.
//   node scripts/build-ga.mjs schedules.json[.gz] [Average_Passenger_Counts.csv]
// public/data/ga-plan.json: Greater Anglia's planned formation for every call of its timetable
//   { from, to, made, v: { "755/4": [[class, wheelchairs, bikes, toilet, seats], ...coaches] },
//     f: ["755/4 + 755/3", ...], s: [[headcode, [day numbers since `from`], [[crs, "HH:MM", formation index], ...]]] }
// public/data/ga-loads.json: average people on board leaving each stop, by day of the week
//   { from, to, l: { "hc|crs|HH:MM": [[mon..sun people or null], seats, few-observations day bits] } }
//   node scripts/build-ga.mjs uploads/greater-anglia   (a folder: the newest formations file by its
//   CreatedDate, and the latest passenger counts CSV by its date range in the name)
import { readFileSync, writeFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { join } from 'node:path';

const readPlan = (f) => { const raw = readFileSync(f); return JSON.parse((f.endsWith('.gz') ? gunzipSync(raw) : raw).toString('utf8')); };
let [plan, counts] = process.argv.slice(2);
let d = null;
if (plan && existsSync(plan) && statSync(plan).isDirectory()) {
  const dir = plan;
  const files = readdirSync(dir).map((f) => join(dir, f));
  const plans = files.filter((f) => /\.json(\.gz)?$/i.test(f)).map((f) => { try { return [f, readPlan(f)]; } catch { return null; } })
    .filter((x) => x && Array.isArray(x[1].Schedules)).sort((a, b) => String(a[1].CreatedDate).localeCompare(String(b[1].CreatedDate)));
  const csvs = files.filter((f) => /\.csv$/i.test(f)).sort((a, b) => a.split('/').pop().localeCompare(b.split('/').pop()));
  if (plans.length) { plan = plans.at(-1)[0]; d = plans.at(-1)[1]; } else plan = null;
  counts = csvs.at(-1) || null;
  console.log(`[ga] formations: ${plan || 'none'}; passenger counts: ${counts || 'none'}`);
} else if (plan) d = readPlan(plan);
if (!plan && !counts) { console.log('[ga] nothing to build'); process.exit(0); }

if (d) {
const NOT_SEATS = new Set(['Standing', 'Bicycle', 'Wheelchair']);
  const v = {};
  const vById = new Map();
  for (const x of d.Vehicles) {
    vById.set(x.Id, x.Description);
    v[x.Description] = x.Carriages.filter((c) => c.IsPassenger).map((c) => {
      const n = (t) => c.Seats.filter((s) => s.Type === t).reduce((a, s) => a + s.Count, 0);
      const first = c.Seats.some((s) => s.Class === 'First' && !NOT_SEATS.has(s.Type));
      const std = c.Seats.some((s) => s.Class === 'Standard' && !NOT_SEATS.has(s.Type));
      const seats = c.Seats.filter((s) => !NOT_SEATS.has(s.Type)).reduce((a, s) => a + s.Count, 0);
      const f = c.Facilities || {};
      return [first && std ? 'M' : first ? 'F' : 'S', n('Wheelchair'), n('Bicycle'), f.AccessibleToilet ? 2 : f.Toilet ? 1 : 0, seats];
    });
  }
  const fIdx = new Map();
  const f = d.Formations.map((x, i) => { fIdx.set(x.Id, i); return x.Vehicles.map((id) => vById.get(id)).join(' + '); });
  
  const day = (s) => Math.round(Date.parse(`${s}T00:00:00Z`) / 86_400_000);
  const allDates = d.Schedules.flatMap((s) => s.Dates.STP || s.Dates.LTP || []);
  const from = allDates.reduce((a, b) => (a < b ? a : b));
  const to = allDates.reduce((a, b) => (a > b ? a : b));
  const s = [];
  for (const x of d.Schedules) {
    const dates = (x.Dates.STP || x.Dates.LTP || []).map((t) => day(t) - day(from));
    const calls = x.Calls
      .filter((c) => c.Location?.IdCRS && c.Departure?.Time && c.IdFormation && fIdx.has(c.IdFormation))
      .map((c) => [c.Location.IdCRS, c.Departure.Time, fIdx.get(c.IdFormation)]);
    if (dates.length && calls.length) s.push([x.IdHeadcode4, dates, calls]);
  }
  writeFileSync('public/data/ga-plan.json', JSON.stringify({ from, to, made: d.CreatedDate, v, f, s }));
  console.log(`ga-plan.json: ${s.length} schedules ${from}..${to}, ${f.length} formations (${f.join(', ')})`);
}

if (counts) {
  // Minimal CSV reader (quoted fields allowed)
  const rows = [];
  const text = readFileSync(counts, 'utf8');
  for (const line of text.split(/\r?\n/)) {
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
  const head = rows.shift();
  const col = (n) => head.indexOf(n);
  const C = { hc: col('Headcode'), crs: col('Station CRS'), dep: col('Station Departure'), dow: col('Day Of Count'), ev: col('Count Event'),
    load: col('Total Load (Mean)'), seats: col('Standard Seating Capacity'), first: col('First Class Seating Capacity'), notes: col('Notes'), sd: col('Start Date'), ed: col('End Date') };
  const DOW = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
  const l = {};
  let cf = null; let ct = null;
  for (const r of rows) {
    if (r[C.ev] !== 'Departure' || !r[C.dep] || r[C.load] === '') continue;
    const k = `${r[C.hc]}|${r[C.crs]}|${r[C.dep].slice(0, 5)}`;
    const e = (l[k] ??= [[null, null, null, null, null, null, null], (Number(r[C.seats]) || 0) + (Number(r[C.first]) || 0), 0]);
    const i = DOW.indexOf(r[C.dow]);
    if (i < 0) continue;
    e[0][i] = Number(r[C.load]);
    if (/low number of observations/i.test(r[C.notes])) e[2] |= 1 << i;
    cf = !cf || r[C.sd] < cf ? r[C.sd] : cf;
    ct = !ct || r[C.ed] > ct ? r[C.ed] : ct;
  }
  writeFileSync('public/data/ga-loads.json', JSON.stringify({ from: cf, to: ct, l }));
  console.log(`ga-loads.json: ${Object.keys(l).length} departures counted ${cf}..${ct}`);
}
