// Other operators' own data files (Rail Data Marketplace) -> compact tables for Trakz Journeys.
//   node scripts/build-operators.mjs
// uploads/transpennine/*.csv  TransPennine Express passenger counts -> public/data/tp-loads.json
//   { file, l: { "hc|crs|HH:MM": [[mon..sun average people on board leaving, or null], fleet, few-counts day bits] } }
// uploads/southeastern/*.csv|zip  Southeastern passenger counts -> public/data/se-loads.json (as ga-loads.json)
// uploads/west-midlands/*.xlsx  West Midlands Trains formations and capacities -> public/data/wmt-plan.json
//   { file, f: [[formation, vehicles, seats, total capacity], ...], l: { "hc|crs|HH:MM": [weekday, Saturday, Sunday formation index or -1] } }
// uploads/transpennine-formation/*.csv  TransPennine Express planned formation and capacity -> public/data/tp-plan.json
//   { file, f: [[[unit class, ...], [vehicles, ...], first seats, standard seats, standing, total capacity], ...],
//     l: { "hc|origin crs|HH:MM": [[day bits mon..sun, from YYYY-MM-DD or "", to YYYY-MM-DD or "", formation index], ...] } }
// uploads/east-midlands/*.xlsx  East Midlands Railway planned formation and capacity -> public/data/emr-plan.json
//   { file, plan, from, to, f: [[formation, standard seats, first seats, standing], ...],
//     l: { "hc|crs|HH:MM": [Monday, Tue-Thu, Friday, Saturday, Sunday formation index or -1] } }
// uploads/avanti/*.xlsx  Avanti West Coast train plan: NOT built (internal-use licence), see below
//   { file, plan, from, to, f: [[[unit class, ...], vehicles, standard seats], ...],
//     l: { "hc|origin crs|HH:MM": [weekday, Saturday, Sunday formation index, -1 none or -2 two different plans] } }
// uploads/orr/*.ods  ORR Table 1410, station entries and exits a year -> public/data/orr-usage.json
//   { year, n: stations ranked, s: { CRS: [entries and exits, rank, interchanges] } }
// Keys are the exact headcode, station and public departure time: nothing is inferred.
// The newest file in each folder (by name) is used.
import { readFileSync, writeFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { readXlsx, unzip } from './lib/xlsx.mjs';

const require = createRequire(import.meta.url);
const newest = (dir, re) => (existsSync(dir) ? readdirSync(dir).filter((f) => re.test(f)).sort().map((f) => join(dir, f)).at(-1) : null);

// A CSV, or the first CSV inside a .zip (as downloaded from the Rail Data Marketplace)
function readCsv(file) {
  let text;
  if (/\.zip$/i.test(file)) {
    const z = unzip(readFileSync(file));
    const name = [...z.keys()].find((n) => /\.csv$/i.test(n));
    if (!name) throw new Error(`${file}: no CSV inside`);
    text = z.get(name)();
  } else text = readFileSync(file, 'utf8');
  const rows = [];
  for (const line of text.replace(/^\uFEFF/, '').split(/\r?\n/)) {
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
const tpFile = newest('uploads/transpennine', /\.(csv|zip)$/i);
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

// ---- TransPennine Express planned formation and capacity (keyed on where and when the train starts)
const tpfFile = newest('uploads/transpennine-formation', /\.(csv|zip)$/i);
if (tpfFile) {
  const rows = readCsv(tpfFile);
  const head = rows.shift().map((h) => h.trim());
  const col = (n) => { const i = head.indexOf(n); if (i < 0) throw new Error(`[tp-plan] no column "${n}"`); return i; };
  const C = { tt: col('Timetable'), days: col('Days'), hc: col('Headcode'), ot: col('Origin Time'), crs: col('Origin CRS'),
    u: [col('Unit 1'), col('Unit 2'), col('Unit 3')], v: [col('Unit 1 Vehicles'), col('Unit 2 Vehicles'), col('Unit 3 Vehicles')],
    first: col('First Seated Capacity'), std: col('Standard Seated Capacity'), stand: col('Overall Standing Capacity'), tot: col('Overall Total Capacity') };
  // Days as written in the file -> Monday..Sunday bits
  const DAYBITS = { mondays: 1, tuesdays: 2, wednesdays: 4, thursdays: 8, fridays: 16, saturdays: 32, sundays: 64 };
  const dayBits = (s) => String(s).toLowerCase().split(/[/,&]| and /).map((d) => d.trim().replace(/s?$/, 's'))
    .reduce((a, d) => a | (DAYBITS[d] || 0), 0);
  const isoOf = (dmy) => { const m = /(\d\d)\/(\d\d)\/(\d{4})/.exec(dmy); return m ? `${m[3]}-${m[2]}-${m[1]}` : ''; };
  const f = []; const fIdx = new Map(); const l = {}; let skipped = 0;
  for (const r of rows) {
    const hc = String(r[C.hc] || '').trim().slice(0, 4);
    const crs = String(r[C.crs] || '').trim();
    const t = String(r[C.ot] || '').trim().slice(0, 5);
    const bits = dayBits(r[C.days]);
    const units = C.u.map((i) => String(r[i] || '').trim()).filter(Boolean);
    const veh = C.v.map((i) => Number(r[i]) || 0).slice(0, units.length);
    if (!/^\w{4}$/.test(hc) || !/^[A-Z]{3}$/.test(crs) || !/^\d\d:\d\d$/.test(t) || !bits || !units.length || veh.some((v) => !v)) { skipped++; continue; }
    const tt = String(r[C.tt] || '');
    const from = /\bfrom\b/i.test(tt) ? isoOf(tt) : '';
    const to = /\buntil\b/i.test(tt) ? isoOf(tt) : '';
    const fm = [units, veh, Number(r[C.first]) || 0, Number(r[C.std]) || 0, Number(r[C.stand]) || 0, Number(r[C.tot]) || 0];
    const fk = JSON.stringify(fm);
    if (!fIdx.has(fk)) { fIdx.set(fk, f.length); f.push(fm); }
    (l[`${hc}|${crs}|${t}`] ??= []).push([bits, from, to, fIdx.get(fk)]);
  }
  writeFileSync('public/data/tp-plan.json', JSON.stringify({ file: tpfFile.split('/').pop(), f, l }));
  console.log(`[tp-plan] ${tpfFile}: ${Object.keys(l).length} trains, ${f.length} formations${skipped ? `, ${skipped} rows skipped` : ''}`);
} else console.log('[tp-plan] no formations uploaded');

// ---- East Midlands Railway planned formation and capacity (Long Term Plan, at each stop)
const emrFile = newest('uploads/east-midlands', /\.xlsx$/i);
if (emrFile) {
  const norm = (n) => String(n).toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').trim();
  const byName = new Map(require('uk-railway-stations').map((x) => [norm(x.stationName), x.crsCode]));
  const sheets = readXlsx(emrFile);
  // The timetable the file covers, from its title ("EMR Long Term Plan (LTP) : May 2026 - Dec 2026").
  // GB timetables change on the second Sunday of December and the third Sunday of May (Network Rail's
  // principal and subsidiary timetable dates), so the plan runs from that Sunday to the day before the next one.
  const title = (sheets.Introduction || []).flat().find((c) => /long term plan/i.test(String(c || ''))) || '';
  const MON = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
  const nthSunday = (y, m, n) => { const d = new Date(Date.UTC(y, m, 1)); d.setUTCDate(1 + ((7 - d.getUTCDay()) % 7) + 7 * (n - 1)); return d; };
  const change = (mon, y) => (mon === 11 ? nthSunday(y, 11, 2) : mon === 4 ? nthSunday(y, 4, 3) : null);
  const per = /(\w{3})\w*\s+(\d{4})\s*-\s*(\w{3})\w*\s+(\d{4})/.exec(title);
  const fromD = per && change(MON.indexOf(per[1].toLowerCase()), Number(per[2]));
  const toD = per && change(MON.indexOf(per[3].toLowerCase()), Number(per[4]));
  if (!fromD || !toD) throw new Error(`[emr] can't tell which timetable "${title}" covers`);
  const iso = (d) => d.toISOString().slice(0, 10);
  const to = iso(new Date(toD.getTime() - 86_400_000));
  // Station codes are TIPLOCs, named on the Station_Lookup sheet
  const tipName = new Map((sheets.Station_Lookup || []).slice(1).map(([t, n]) => [String(t || '').trim(), n]));
  // Names written differently in the file (Hope and Radcliffe on EMR's routes are the Derbyshire and Nottinghamshire ones)
  const ALIAS = { lincoln: 'LCN', 'london st pancras': 'STP', thurgaton: 'THU', hope: 'HOP', radcliffe: 'RDF', 'great coats': 'GCT',
    'thorton abbey': 'TNA', 'newark north gate': 'NNG' };
  const crsOf = (tip, name) => { const n = norm(name || tipName.get(tip) || ''); return ALIAS[n] || byName.get(n) || null; };
  const hhmm = (v) => {
    // Working times run in half minutes; the public time is the whole minute
    if (typeof v === 'number') { const m = Math.floor(Math.round(v * 2880) / 2) % 1440; return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`; }
    const m = /^(\d\d):(\d\d)/.exec(String(v || '').trim());
    return m ? `${m[1]}:${m[2]}` : null;
  };
  const DAYS = [['MO', /^mo/i], ['TWT', /^twt/i], ['FO', /^fo/i], ['SO', /^so/i], ['SUN', /^sun/i]];
  const f = []; const fIdx = new Map(); const l = {}; const unknown = new Map();
  for (const [d, [, re]] of DAYS.entries()) {
    const name = Object.keys(sheets).find((s) => re.test(s.trim()));
    if (!name) throw new Error(`[emr] no ${DAYS[d][0]} sheet`);
    const [head, ...rows] = sheets[name];
    const col = (n) => { const i = head.findIndex((h) => String(h || '').trim() === n); if (i < 0) throw new Error(`[emr] ${name}: no column "${n}"`); return i; };
    const C = { hc: col('Train Headcode'), tip: col('Station'), st: col('Station Name'), dep: col('Departure from Station'), fm: col('Booked Formation'),
      std: col('Standard Seating'), first: col('First Seating'), stand: col('Standard Standing') };
    for (const r of rows) {
      const t = hhmm(r[C.dep]);
      const hc = String(r[C.hc] || '').trim().slice(0, 4);
      if (!t || !/^\w{4}$/.test(hc) || r[C.fm] === null || r[C.fm] === undefined || r[C.fm] === '') continue;
      const crs = crsOf(String(r[C.tip] || '').trim(), r[C.st]);
      if (!crs) { unknown.set(r[C.st], (unknown.get(r[C.st]) || 0) + 1); continue; }
      const fm = [String(r[C.fm]), Number(r[C.std]) || 0, Number(r[C.first]) || 0, Number(r[C.stand]) || 0];
      const fk = fm.join('|');
      if (!fIdx.has(fk)) { fIdx.set(fk, f.length); f.push(fm); }
      (l[`${hc}|${crs}|${t}`] ??= [-1, -1, -1, -1, -1])[d] = fIdx.get(fk);
    }
  }
  writeFileSync('public/data/emr-plan.json', JSON.stringify({ file: emrFile.split('/').pop(), plan: title.replace(/^.*?:\s*/, ''), from: iso(fromD), to, f, l }));
  console.log(`[emr] ${emrFile}: ${Object.keys(l).length} departures, ${f.length} formations, ${iso(fromD)}..${to}`
    + (unknown.size ? `; stations not recognised: ${[...unknown.keys()].join(', ')}` : ''));
} else console.log('[emr] no formations uploaded');

// ---- Avanti West Coast train plan (booked units, vehicles and standard seats, by where and when the train starts)
// Not built: the Train Plan's Rail Data Marketplace licence is for internal business purposes only, so it isn't
// published on the site. (Set to the newest file again only with a licence that allows public use.)
const avtFile = null;
if (avtFile) {
  const norm = (n) => String(n).toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').trim();
  const byName = new Map(require('uk-railway-stations').map((x) => [norm(x.stationName), x.crsCode]));
  const ALIAS = { edinburgh: 'EDB' };
  const crsOf = (n) => ALIAS[norm(n)] || byName.get(norm(n)) || byName.get(`${norm(n)} international`) || null;
  // The timetable, from the file name ("May 2026 TT"): GB timetables change on the third Sunday of May and the
  // second Sunday of December
  const nthSunday = (y, m, n) => { const d = new Date(Date.UTC(y, m, 1)); d.setUTCDate(1 + ((7 - d.getUTCDay()) % 7) + 7 * (n - 1)); return d; };
  const tt = /\b(may|dec)\w*\W*(\d{4})\b/i.exec(avtFile.split('/').pop());
  if (!tt) throw new Error(`[avt] can't tell which timetable ${avtFile} is for: put "May 2026 TT" or "Dec 2026 TT" in the name`);
  const y = Number(tt[2]); const may = /may/i.test(tt[1]);
  const fromD = may ? nthSunday(y, 4, 3) : nthSunday(y, 11, 2);
  const nextD = may ? nthSunday(y, 11, 2) : nthSunday(y + 1, 4, 3);
  const iso = (d) => d.toISOString().slice(0, 10);
  const sheets = readXlsx(avtFile);
  const DAYS = [/mon|week/i, /sat/i, /sun/i];
  const f = []; const fIdx = new Map(); const l = {}; const unknown = new Map();
  for (const [d, re] of DAYS.entries()) {
    const name = Object.keys(sheets).find((s) => re.test(s));
    if (!name) throw new Error(`[avt] no sheet for ${re}`);
    const [head, ...rows] = sheets[name];
    const h = head.map((x) => String(x || '').replace(/\s+/g, ' ').trim());
    const col = (re2) => { const i = h.findIndex((x) => re2.test(x)); if (i < 0) throw new Error(`[avt] ${name}: no column ${re2}`); return i; };
    const C = { hc: col(/^Train ID/), st: col(/^Start Time$/), o: col(/^Origin$/), u: [1, 2, 3, 4].map((n) => col(new RegExp(`^Booked Unit ${n}$`))),
      veh: col(/^Booked Vehicles$/), seats: col(/^Booked Standard Seated$/) };
    for (const r of rows) {
      const hc = String(r[C.hc] || '').trim().slice(0, 4);
      const t = typeof r[C.st] === 'number' ? (() => { const m = Math.round(r[C.st] * 1440) % 1440; return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`; })() : String(r[C.st] || '').trim().slice(0, 5);
      const units = C.u.map((i) => String(r[i] || '').trim()).filter(Boolean);
      const veh = Number(r[C.veh]) || 0;
      if (!/^\w{4}$/.test(hc) || !/^\d\d:\d\d$/.test(t) || !units.length || !veh) continue;
      const crs = crsOf(r[C.o]);
      if (!crs) { unknown.set(r[C.o], 1); continue; }
      const fm = [units, veh, Number(r[C.seats]) || 0];
      const fk = JSON.stringify(fm);
      if (!fIdx.has(fk)) { fIdx.set(fk, f.length); f.push(fm); }
      const e = (l[`${hc}|${crs}|${t}`] ??= [-1, -1, -1]);
      // The same train listed twice with different plans: don't pick one
      e[d] = e[d] === -1 || e[d] === fIdx.get(fk) ? fIdx.get(fk) : -2;
    }
  }
  writeFileSync('public/data/avt-plan.json', JSON.stringify({ file: avtFile.split('/').pop(), plan: `${may ? 'May' : 'December'} ${y} timetable`,
    from: iso(fromD), to: iso(new Date(nextD.getTime() - 86_400_000)), f, l }));
  console.log(`[avt] ${avtFile}: ${Object.keys(l).length} trains, ${f.length} formations, ${iso(fromD)}..${iso(new Date(nextD.getTime() - 86_400_000))}`
    + (unknown.size ? `; stations not recognised: ${[...unknown.keys()].join(', ')}` : ''));
} else console.log('[avt] train plan not published (internal-use licence)');

// ---- Southeastern passenger counts (the same "Average Passenger Counts" format as Greater Anglia's)
//   public/data/se-loads.json { from, to, l: { "hc|crs|HH:MM": [[mon..sun people or null], seats, few-observations day bits] } }
const seFile = newest('uploads/southeastern', /\.(csv|zip)$/i);
if (seFile) {
  const rows = readCsv(seFile);
  const head = rows.shift();
  const col = (n) => { const i = head.indexOf(n); if (i < 0) throw new Error(`[se] no column "${n}"`); return i; };
  const C = { hc: col('Headcode'), crs: col('Station CRS'), dep: col('Station Departure'), dow: col('Day Of Count'), ev: col('Count Event'),
    load: col('Total Load (Mean)'), seats: col('Standard Seating Capacity'), first: col('First Class Seating Capacity'), notes: col('Notes'),
    sd: col('Start Date'), ed: col('End Date') };
  const DOW = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
  const l = {};
  let cf = null; let ct = null;
  for (const r of rows) {
    if (r[C.ev] !== 'Departure' || !r[C.dep] || r[C.load] === '' || r[C.load] === undefined) continue;
    const i = DOW.indexOf(r[C.dow]);
    if (i < 0) continue;
    const k = `${r[C.hc]}|${r[C.crs]}|${r[C.dep].slice(0, 5)}`;
    const e = (l[k] ??= [[null, null, null, null, null, null, null], (Number(r[C.seats]) || 0) + (Number(r[C.first]) || 0), 0]);
    e[0][i] = Math.round(Number(r[C.load]));
    if (/low number of observations/i.test(r[C.notes])) e[2] |= 1 << i;
    cf = !cf || r[C.sd] < cf ? r[C.sd] : cf;
    ct = !ct || r[C.ed] > ct ? r[C.ed] : ct;
  }
  writeFileSync('public/data/se-loads.json', JSON.stringify({ from: cf, to: ct, l }));
  console.log(`[se] ${seFile}: ${Object.keys(l).length} departures counted ${cf}..${ct}`);
} else console.log('[se] no passenger counts uploaded');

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

// ---- ORR estimates of station usage (Table 1410, yearly)
const orrFile = newest('uploads/orr', /\.ods$/i);
if (orrFile) {
  const xml = unzip(readFileSync(orrFile)).get('content.xml')();
  const at = xml.search(/<table:table table:name="1410[^"]*"/);
  const sheet = xml.slice(at, xml.indexOf('</table:table>', at));
  const unx = (t) => t.replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
  const rows = [...sheet.matchAll(/<table:table-row[^>]*>([\s\S]*?)<\/table:table-row>/g)].map((r) => {
    const cells = [];
    for (const m of r[1].matchAll(/<table:table-cell([^>]*?)(?:\/>|>([\s\S]*?)<\/table:table-cell>)/g)) {
      const rep = Math.min(Number(/number-columns-repeated="(\d+)"/.exec(m[1])?.[1] || 1), 50);
      const v = /office:value="([^"]+)"/.exec(m[1])?.[1] ?? unx(m[2] || '');
      for (let i = 0; i < rep; i++) cells.push(v);
    }
    return cells;
  });
  const title = rows[0]?.[0] || '';
  const h = rows.findIndex((r) => r.includes('Three Letter Code(TLC)') || r.some((c) => /^Three Letter Code/.test(c)));
  const head = rows[h];
  const ci = (re) => head.findIndex((c) => re.test(c));
  const C = { crs: ci(/^Three Letter Code/), all: ci(/Entries and exits:All tickets/), rank: ci(/Entries and exits:Rank/), int: ci(/^Interchanges/) };
  const s = {};
  for (const r of rows.slice(h + 1)) {
    const crs = r[C.crs];
    if (!/^[A-Z]{3}$/.test(crs || '') || !/^\d+$/.test(r[C.all] || '')) continue;
    s[crs] = [Number(r[C.all]), Number(r[C.rank]) || null, /^\d+$/.test(r[C.int] || '') ? Number(r[C.int]) : null];
  }
  const year = /([A-Z][a-z]+ \d{4} to [A-Z][a-z]+ \d{4})/.exec(title)?.[1] || null;
  writeFileSync('public/data/orr-usage.json', JSON.stringify({ year, n: Object.keys(s).length, s }));
  console.log(`[orr] ${orrFile}: ${Object.keys(s).length} stations, ${year}`);
} else console.log('[orr] no station usage file');
