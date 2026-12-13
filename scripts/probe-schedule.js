// Diagnostic: stream the Network Rail SCHEDULE extract and print its structure.
// Usage: node scripts/probe-schedule.js [type] [day]   e.g. CIF_ALL_FULL_DAILY toc-full
import zlib from 'node:zlib';
import readline from 'node:readline';
import { Readable } from 'node:stream';

const type = process.argv[2] || 'CIF_ALL_FULL_DAILY';
const day = process.argv[3] || 'toc-full';
const url = `https://publicdatafeeds.networkrail.co.uk/ntrod/CifFileAuthenticate?type=${type}&day=${day}`;
const auth = Buffer.from(`${process.env.NR_USERNAME}:${process.env.NR_PASSWORD}`).toString('base64');
const res = await fetch(url, { headers: { Authorization: `Basic ${auth}` } });
console.log('HTTP', res.status, res.headers.get('content-type'), 'length', res.headers.get('content-length'));
if (!res.ok) process.exit(1);
let bytes = 0;
const body = Readable.fromWeb(res.body);
body.on('data', (c) => { bytes += c.length; });
const rl = readline.createInterface({ input: body.pipe(zlib.createGunzip()), crlfDelay: Infinity });
const counts = {};
const stp = {};
const status = {};
let sampleSched = null;
let sampleTiploc = null;
let lines = 0;
const ships = new Map();
const tipRec = new Map(); const shipTips = new Set(); // ship schedules: route -> { n, sample }
for await (const line of rl) {
  lines++;
  if (!line) continue;
  const obj = JSON.parse(line);
  const k = Object.keys(obj)[0];
  counts[k] = (counts[k] || 0) + 1;
  if (k === 'JsonTimetableV1') console.log('header', JSON.stringify(obj));
  if (k === 'TiplocV1') tipRec.set(obj.TiplocV1.tiploc_code, obj.TiplocV1);
  if (k === 'TiplocV1' && !sampleTiploc && obj.TiplocV1.crs_code) sampleTiploc = obj;
  if (k === 'JsonScheduleV1') {
    const s = obj.JsonScheduleV1;
    stp[s.CIF_stp_indicator] = (stp[s.CIF_stp_indicator] || 0) + 1;
    status[s.train_status] = (status[s.train_status] || 0) + 1;
    if (s.train_status === 'S' || s.train_status === '4') {
      const locs = s.schedule_segment?.schedule_location || [];
      for (const l of locs) shipTips.add(l.tiploc_code);
      const k = `${s.atoc_code || '-'} ${locs[0]?.tiploc_code}>${locs.at(-1)?.tiploc_code}`;
      const cur = ships.get(k) || { n: 0, stp: {}, sample: null };
      cur.n++; cur.stp[s.CIF_stp_indicator] = (cur.stp[s.CIF_stp_indicator] || 0) + 1;
      if (!cur.sample && locs.length) cur.sample = { days: s.schedule_days_runs, from: s.schedule_start_date, to: s.schedule_end_date, hc: s.schedule_segment?.signalling_id, uid: s.CIF_train_uid, cat: s.schedule_segment?.CIF_train_category, locs: locs.map((l) => `${l.tiploc_code} ${l.arrival || l.public_arrival || ''}/${l.departure || l.public_departure || ''}`) };
      ships.set(k, cur);
    }
    if (!sampleSched && s.CIF_stp_indicator === 'P' && s.train_status === 'P' && s.schedule_segment?.schedule_location?.length > 4) sampleSched = obj;
  }
}
console.log('lines', lines, 'compressed MB', (bytes / 1e6).toFixed(1));
console.log('counts', JSON.stringify(counts));
console.log('stp', JSON.stringify(stp), 'train_status', JSON.stringify(status));
for (const [k, v] of [...ships].sort((a, b) => b[1].n - a[1].n)) console.log('SHIP', k, v.n, JSON.stringify(v.stp), JSON.stringify(v.sample));
for (const t of shipTips) { const r = tipRec.get(t); console.log('PORT', t, JSON.stringify(r ? { crs: r.crs_code, desc: r.tps_description, name: r.description, stanox: r.stanox, nlc: r.nalco } : null)); }
console.log('sample tiploc', JSON.stringify(sampleTiploc));
if (sampleSched) {
  const s = JSON.parse(JSON.stringify(sampleSched));
  s.JsonScheduleV1.schedule_segment.schedule_location = s.JsonScheduleV1.schedule_segment.schedule_location.slice(0, 4);
  console.log('sample schedule (first 4 locations)', JSON.stringify(s));
}
