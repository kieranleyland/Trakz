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
for await (const line of rl) {
  lines++;
  if (!line) continue;
  const obj = JSON.parse(line);
  const k = Object.keys(obj)[0];
  counts[k] = (counts[k] || 0) + 1;
  if (k === 'JsonTimetableV1') console.log('header', JSON.stringify(obj));
  if (k === 'TiplocV1' && !sampleTiploc && obj.TiplocV1.crs_code) sampleTiploc = obj;
  if (k === 'JsonScheduleV1') {
    const s = obj.JsonScheduleV1;
    stp[s.CIF_stp_indicator] = (stp[s.CIF_stp_indicator] || 0) + 1;
    status[s.train_status] = (status[s.train_status] || 0) + 1;
    if (!sampleSched && s.CIF_stp_indicator === 'P' && s.train_status === 'P' && s.schedule_segment?.schedule_location?.length > 4) sampleSched = obj;
  }
}
console.log('lines', lines, 'compressed MB', (bytes / 1e6).toFixed(1));
console.log('counts', JSON.stringify(counts));
console.log('stp', JSON.stringify(stp), 'train_status', JSON.stringify(status));
console.log('sample tiploc', JSON.stringify(sampleTiploc));
if (sampleSched) {
  const s = JSON.parse(JSON.stringify(sampleSched));
  s.JsonScheduleV1.schedule_segment.schedule_location = s.JsonScheduleV1.schedule_segment.schedule_location.slice(0, 4);
  console.log('sample schedule (first 4 locations)', JSON.stringify(s));
}
