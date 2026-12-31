// Builds per-station timetables from Network Rail's SCHEDULE extract (CIF_ALL_FULL_DAILY, JSON).
//
// Output (under outDir):
//   tt/index.json                    { built, dates: ["YYYY-MM-DD", ...] }
//   tt/<date>/st/<CRS>.json          { crs, rows: [[uid, headcode, atoc, origin, dest, arr, dep, plat, flags, originDep, destArr], ...] }
//   tt/<date>/ships.json             [[fromCrs, toCrs], ...] ports with a ferry sailing between them that day
//   tt/<date>/hc.json                { <headcode>: [[uid, originDep, destArr], ...] }
//   tt/<date>/hcf.json               the same for freight
//   tt/<date>/uid/<XX>.json          { <uid>: { hc, atoc, flags, am, calls: [[name, crs, arr, dep, plat, pass, stanox], ...] } }  (XX = first 2 chars of uid)
//                                    passing points have pass set and arr/dep null
// Times are minutes after midnight (UK local) of <date>; trains running past midnight have values >= 1440.
// am: "class|catering|reservations" from the schedule (see rec.am), left out when all are blank.
// flags (x files): P = passes, A = its passing time is worked out from other trains (the schedule doesn't list it).
// flags: C = cancelled (STP cancellation), B = bus, S = ship (ferry), O/N = STP overlay/new schedule.
import { passThroughs } from './passthrough.js';
import fs from 'node:fs/promises';
import fss from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import readline from 'node:readline';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { config } from './config.js';
import { titleCase } from './locations.js';
import { PORT_ALIASES } from './ports.js';

const PASSENGER = new Set(['P', '1', 'B', '5', 'S', '4']);
// Ships (ferries in the rail timetable: Isle of Wight, Ireland, Hoek van Holland, Isle of Man, Scottish islands)
const SHIP = new Set(['S', '4']);
const BUS = new Set(['B', '5']);
// Freight and trip workings (shown only on request, as "other movements")
const FREIGHT = new Set(['F', '2', 'T', '3']);

/** UK-local date string for a Date (or now), offset by n days. */
export function ukDate(offsetDays = 0, now = new Date()) {
  const d = new Date(now.getTime() + offsetDays * 86_400_000);
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/London', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
}

function parseTime(t) {
  if (!t || !/^\d{4}H?$/.test(t)) return null;
  return Number(t.slice(0, 2)) * 60 + Number(t.slice(2, 4)) + (t.endsWith('H') ? 0.5 : 0);
}

const weekdayIndex = (date) => (new Date(`${date}T12:00:00Z`).getUTCDay() + 6) % 7; // Mon=0
// "Inverness, Aberdeen and Fort William"
const andList = (xs) => (xs.length < 3 ? xs.join(' and ') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`);
const shiftDate = (date, days) => new Date(Date.parse(`${date}T12:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const dayDiff = (from, to) => Math.round((Date.parse(`${to}T12:00:00Z`) - Date.parse(`${from}T12:00:00Z`)) / 86_400_000);
// The dates to check an association against: the timetable's, and for one whose other train runs the next or
// previous day, the days either side too
const assocDates = (dateSet, off) => {
  if (!off) return dateSet;
  const seen = new Set(dateSet.map(({ d }) => d));
  const more = dateSet.map(({ d }) => shiftDate(d, -off)).filter((d) => !seen.has(d)).map((d) => ({ d, wd: weekdayIndex(d) }));
  return [...dateSet, ...more];
};

async function downloadSchedule() {
  const file = path.join(config.dataDir, 'schedule-full.json.gz');
  let have = false;
  try {
    const st = await fs.stat(file);
    have = true;
    if (process.env.TRAKZ_REFRESH !== '1' && Date.now() - st.mtimeMs < 20 * 3600_000) return file;
  } catch { /* download */ }
  try {
    return await fetchSchedule(file);
  } catch (err) {
    if (!have) throw err;
    console.warn(`[timetable] ${err.message}; using the previously downloaded extract`);
    return file;
  }
}

async function fetchSchedule(file) {
  const { username, password } = config.nr;
  if (!username || !password) throw new Error('NR_USERNAME / NR_PASSWORD not set');
  const url = 'https://publicdatafeeds.networkrail.co.uk/ntrod/CifFileAuthenticate?type=CIF_ALL_FULL_DAILY&day=toc-full';
  const auth = Buffer.from(`${username}:${password}`).toString('base64');
  console.log('[timetable] downloading SCHEDULE extract...');
  const res = await fetch(url, { headers: { Authorization: `Basic ${auth}` } });
  if (!res.ok) throw new Error(`SCHEDULE download failed: HTTP ${res.status}`);
  await fs.mkdir(config.dataDir, { recursive: true });
  await pipeline(Readable.fromWeb(res.body), fss.createWriteStream(`${file}.part`));
  await fs.rename(`${file}.part`, file);
  return file;
}

/**
 * @param {object} opts
 * @param {string} opts.outDir
 * @param {string[]} opts.dates  UK-local dates to build
 * @param {Array} opts.stations  uk-railway-stations list
 * @param {Array} [opts.corpus]  CORPUS rows (for extra CRS -> STANOX)
 * @param {string} [opts.file]   path to schedule .json.gz (downloaded if omitted)
 * @param {string[]} [opts.ahead] later dates, built into one set of files (tt/ahead) where each row
 *   carries a day mask (bit i = runs on ahead[i]), for planning journeys weeks ahead
 */
export async function buildTimetable({ outDir, dates, stations, corpus = [], file, ahead = [] }) {
  file ??= await downloadSchedule();
  const stationByCrs = new Map(stations.map((s) => [s.crsCode, s]));
  const tiplocs = new Map(); // tiploc -> { crs, name, stanox }
  // A station often has several TIPLOCs and the SCHEDULE TIPLOC records only give the CRS for one of
  // them, so fall back to CORPUS: TIPLOC -> 3ALPHA, then STANOX -> 3ALPHA (when unambiguous).
  const corpusCrsByTiploc = new Map();
  const corpusCrsByStanox = new Map();
  for (const row of corpus) {
    const crs = (row['3ALPHA'] || '').trim();
    if (!crs || !stationByCrs.has(crs)) continue;
    const tiploc = (row.TIPLOC || '').trim();
    if (tiploc) corpusCrsByTiploc.set(tiploc, crs);
    const sx = (row.STANOX || '').trim();
    if (/^\d+$/.test(sx)) {
      const k = String(Number(sx));
      const prev = corpusCrsByStanox.get(k);
      corpusCrsByStanox.set(k, prev === undefined || prev === crs ? crs : null);
    }
  }
  // Last resort: the TIPLOC description, minus platform-group suffixes, matching a station name
  const normName = (x) => (x || '').toUpperCase().replace(/&/g, 'AND').replace(/\b([LH])\.\s*L\.?/g, '$1L').replace(/[^A-Z0-9 ]/g, ' ')
    .replace(/\bBDGE?\b/g, 'BRIDGE').replace(/\b(PW|PKWY|PKWAY)\b/g, 'PARKWAY')
    .replace(/^LONDON /, '').replace(/\bJN\b|\bJCN\b/g, 'JUNCTION').replace(/\bST\b/g, 'ST')
    .replace(/\b(DC|DC LINES|BOX|LT|LUL|THAMESLINK|LOW LVL|HIGH LVL)\b/g, ' ')
    .replace(/\b(LOW LEVEL|HIGH LEVEL|LL|HL|CROSSRAIL|XR|ELIZABETH LINE|ELIZ LINE|ELL|NLL|MAIN LINE|SIDINGS|PLATFORMS?|PLATS?|TL|EAST LONDON LINE|INTERNATIONAL|INTL|DOMESTIC)\b/g, ' ')
    .replace(/\s+/g, ' ').trim();
  const crsByName = new Map();
  for (const st of stations) {
    const k = normName(st.stationName);
    crsByName.set(k, crsByName.has(k) ? null : st.crsCode);
  }
  // Platform groups of big stations that the data sources don't link to their station
  const ALIASES = {
    LIVSTLL: 'LST', PADTLL: 'PAD', HROWDC: 'HRW', WLSDNJL: 'WIJ', WLSDJHL: 'WIJ', WMBYDC: 'WMB',
    STPXBOX: 'STP', LVRPLCL: 'LVC', ...PORT_ALIASES,
  };
  const crsFor = (tiploc, rawCrs, stanox, desc) => {
    if (rawCrs && stationByCrs.has(rawCrs)) return rawCrs;
    if (ALIASES[tiploc] && stationByCrs.has(ALIASES[tiploc])) return ALIASES[tiploc];
    return corpusCrsByTiploc.get(tiploc) || (stanox && corpusCrsByStanox.get(stanox)) || (desc && crsByName.get(normName(desc))) || null;
  };
  const dateSet = [...dates, ...ahead].map((d) => ({ d, wd: weekdayIndex(d) }));
  const byUid = new Map(); // uid -> [schedule]
  const assocs = []; // divide and join records

  const rl = readline.createInterface({ input: fss.createReadStream(file).pipe(zlib.createGunzip()), crlfDelay: Infinity });
  let n = 0;
  for await (const line of rl) {
    if (!line) continue;
    const c = line.charCodeAt(2);
    const obj = JSON.parse(line);
    if (obj.JsonAssociationV1) {
      // Trains that divide (VV) or join (JJ) on the way. The date indicator says which day the other train's
      // schedule is on: S the same day, N the next (a sleeper that divides after midnight), P the day before
      const a = obj.JsonAssociationV1;
      if (a.category !== 'VV' && a.category !== 'JJ') continue;
      const off = a.date_indicator === 'N' ? 1 : a.date_indicator === 'P' ? -1 : 0;
      const start = String(a.assoc_start_date || '').slice(0, 10);
      const end = String(a.assoc_end_date || a.assoc_start_date || '').slice(0, 10);
      const runs = a.assoc_days || '1111111';
      // The main train's dates: those in range, and (for N and P) the day either side, for the other train's records
      const applies = assocDates(dateSet, off).filter(({ d, wd }) => d >= start && d <= end && runs[wd] === '1').map(({ d }) => d);
      if (!applies.length) continue;
      assocs.push({ main: a.main_train_uid, other: a.assoc_train_uid, cat: a.category, tiploc: a.location, stp: a.CIF_stp_indicator, applies, off });
      continue;
    }
    if (obj.TiplocV1) {
      const t = obj.TiplocV1;
      const stanox = t.stanox ? String(Number(t.stanox)) : null;
      const crs = crsFor(t.tiploc_code, (t.crs_code || '').trim(), stanox, t.tps_description);
      tiplocs.set(t.tiploc_code, {
        crs,
        name: crs ? stationByCrs.get(crs).stationName : titleCase(t.tps_description || t.tiploc_code),
        stanox,
      });
      continue;
    }
    const s = obj.JsonScheduleV1;
    if (!s || c === undefined) continue;
    n++;
    const start = s.schedule_start_date;
    const end = s.schedule_end_date;
    const runs = s.schedule_days_runs || '0000000';
    const applies = dateSet.filter(({ d, wd }) => d >= start && d <= end && runs[wd] === '1').map(({ d }) => d);
    if (!applies.length) continue;
    const stp = s.CIF_stp_indicator;
    const freight = FREIGHT.has(s.train_status);
    if (stp !== 'C' && !PASSENGER.has(s.train_status) && !freight) continue;
    const rec = { stp, applies, status: s.train_status, atoc: s.atoc_code || '', hc: s.schedule_segment?.signalling_id || '' };
    // F = freight (kept apart from passenger boards), E = empty coaching stock (not in service: on
    // boards as before, flagged so planners and boards can leave it out)
    const cat = s.schedule_segment?.CIF_train_category || '';
    // On-board facilities the timetable lists: class (B = first and standard, S = standard only), catering codes
    // (C buffet, F first-class restaurant, H hot food, M first-class meal, R restaurant, T trolley) and
    // reservations (A compulsory, R recommended, S possible, E bicycles must be booked)
    const seg = s.schedule_segment || {};
    rec.am = `${(seg.CIF_train_class || '').trim()}|${(seg.CIF_catering_code || '').trim()}|${(seg.CIF_reservations || '').trim()}`;
    rec.other = freight ? 'F' : (/^E/.test(cat) || /^5/.test(rec.hc)) && !BUS.has(s.train_status) && !SHIP.has(s.train_status) ? 'E' : '';
    if (stp !== 'C') {
      const locs = s.schedule_segment?.schedule_location || [];
      let prev = -1;
      let offset = 0;
      const calls = [];
      locs.forEach((l, i) => {
        const work = parseTime(l.departure) ?? parseTime(l.arrival) ?? parseTime(l.pass);
        if (work !== null) {
          if (prev >= 0 && work + offset < prev - 1) offset += 1440;
          prev = work + offset;
        }
        const isEnd = l.location_type === 'LO' || l.location_type === 'LT' || i === 0 || i === locs.length - 1;
        let pa = parseTime(l.public_arrival);
        let pd = parseTime(l.public_departure);
        if (pa === 0 && parseTime(l.arrival) !== null && parseTime(l.arrival) > 2 && parseTime(l.arrival) < 1438) pa = null;
        if (pd === 0 && parseTime(l.departure) !== null && parseTime(l.departure) > 2 && parseTime(l.departure) < 1438) pd = null;
        if (pa === null && pd === null && !isEnd) {
          // Passing point (junction, or a station it runs through): keep its working pass time
          const ps = parseTime(l.pass) ?? parseTime(l.departure) ?? parseTime(l.arrival);
          if (ps !== null) {
            let v = ps + offset;
            if (prev >= 0 && v < prev - 720) v += 1440;
            calls.push([l.tiploc_code, null, null, (l.platform || '').trim(), 'PASS', v]);
          }
          return;
        }
        // Public departure only: stops to pick up passengers only (U); public arrival only: to set down only (D)
        const act = isEnd ? '' : pa === null && pd !== null ? 'U' : pd === null && pa !== null ? 'D' : '';
        if (pa === null && l.location_type !== 'LO') pa = parseTime(l.arrival);
        if (pd === null && l.location_type !== 'LT') pd = parseTime(l.departure);
        const fix = (t) => {
          if (t === null) return null;
          let v = t + offset;
          if (prev >= 0 && v < prev - 720) v += 1440; // public time just after midnight
          return v;
        };
        calls.push([l.tiploc_code, fix(pa), fix(pd), (l.platform || '').trim(), l.location_type, null, act]);
      });
      if (calls.filter((c) => c[4] !== 'PASS').length < 2) continue;
      if (calls[0][4] === 'LO') calls[0][1] = null;
      if (calls.at(-1)[4] === 'LT') calls.at(-1)[2] = null;
      rec.calls = calls.map(([t, a, d, p, , ps, act]) => (act ? [t, a, d, p, ps, act] : [t, a, d, p, ps])); // [tiploc, arr, dep, plat, pass, U|D]
    }
    const uid = s.CIF_train_uid;
    if (!byUid.has(uid)) byUid.set(uid, []);
    byUid.get(uid).push(rec);
  }
  console.log(`[timetable] parsed ${n} schedules, ${byUid.size} uids relevant to ${dates.join(', ')}`);

  const nameOf = (tiploc) => {
    const crs = crsOf(tiploc);
    return crs ? stationByCrs.get(crs).stationName : tiplocs.get(tiploc)?.name || tiploc;
  };
  const crsOf = (tiploc) => tiplocs.get(tiploc)?.crs ?? crsFor(tiploc, '', null);
  const PRIORITY = { O: 0, N: 1, P: 2 };
  const baseOn = (uid, date) => {
    const today = (byUid.get(uid) || []).filter((r) => r.applies.includes(date));
    if (today.some((r) => r.stp === 'C')) return null;
    return today.filter((r) => r.stp !== 'C').sort((a, b) => PRIORITY[a.stp] - PRIORITY[b.stp])[0] || null;
  };
  const stopsOf = (rec) => rec.calls.filter((c) => c[4] === null || c[4] === undefined);
  // The association records that apply with the main train on mainDate: cancellations (C) and overlays (O, N)
  // win over the permanent one (P)
  function picked(mainDate) {
    const pick = new Map();
    const rank = { C: -1, O: 0, N: 1, P: 2 };
    for (const a of assocs) {
      if (!a.applies.includes(mainDate)) continue;
      const k = `${a.main}|${a.other}|${a.tiploc}`;
      const cur = pick.get(k);
      if (!cur || (rank[a.stp] ?? 3) < (rank[cur.stp] ?? 3)) pick.set(k, a);
    }
    return [...pick.values()].filter((a) => a.stp !== 'C');
  }
  // One divide or join, with the main train on mainDate and the other on mainDate + a.off:
  // [[uid, uidDate, [kind, otherUid, crs, otherEnd]], ...] for both trains, or [] when it can't be placed
  function relate(a, mainDate) {
    const otherDate = shiftDate(mainDate, a.off);
    const m = baseOn(a.main, mainDate);
    const o = baseOn(a.other, otherDate);
    if (!m || !o || m.other || o.other) return [];
    const crs = crsOf(a.tiploc);
    if (!crs) return [];
    const ms = stopsOf(m);
    const os = stopsOf(o);
    const at = (st) => st.findIndex((c) => c[0] === a.tiploc);
    // The through train may only stop there to divide or join, without passengers (1S16 Euston to Inverness at
    // Edinburgh, where its Aberdeen and Fort William parts start): any of its calls counts
    const onRoute = (rec) => rec.calls.some((c) => c[0] === a.tiploc);
    if (!onRoute(m) || !onRoute(o)) return [];
    const M = [a.main, mainDate, ms];
    const O = [a.other, otherDate, os];
    const pair = (whole, part, kw, kp, wholeEnd, partEnd) => [
      [whole[0], whole[1], [kw, part[0], crs, nameOf(partEnd), part[1]]],
      [part[0], part[1], [kp, whole[0], crs, nameOf(wholeEnd), whole[1]]],
    ];
    if (a.cat === 'VV') {
      // The part that starts here is the one that divides off; the other carries on
      const [whole, part] = at(os) === 0 ? [M, O] : at(ms) === 0 ? [O, M] : [null, null];
      if (!whole) return [];
      return pair(whole, part, 'D', 'd', whole[2][0][0], part[2].at(-1)[0]);
    }
    // The part that ends here joins the other
    const [whole, part] = at(os) === os.length - 1 ? [M, O] : at(ms) === ms.length - 1 ? [O, M] : [null, null];
    if (!whole) return [];
    return pair(whole, part, 'J', 'j', whole[2].at(-1)[0], part[2][0][0]);
  }
  function dayAssoc(date) {
    const out = {};
    // Main train on this date, the day before (its other train runs today: N) or the day after (P)
    for (const mainDate of [date, shiftDate(date, -1), shiftDate(date, 1)]) {
      for (const a of picked(mainDate)) {
        for (const [uid, uidDate, [kind, other, crs, end, otherDate]] of relate(a, mainDate)) {
          if (uidDate !== date) continue;
          // A day offset to the other train's date only when it isn't the same day
          const off = dayDiff(date, otherDate);
          (out[uid] ??= []).push(off ? [kind, other, crs, end, off] : [kind, other, crs, end]);
        }
      }
    }
    return out;
  }

  // Stations trains run through that their schedules leave out (Whittlesford), for the boards' passing trains
  const byRail = (r) => r.calls && !BUS.has(r.status) && !SHIP.has(r.status);
  // (Learned without freight, which often goes by the goods loops beside a station: its own passes are still filled in)
  const missedBy = passThroughs([...byUid.values()].flat().filter((r) => byRail(r) && r.other !== 'F').map((r) => r.calls), crsOf, (crs) => stationByCrs.get(crs));

  const codeByName = new Map();
  for (const t of tiplocs.keys()) if (crsOf(t)) codeByName.set(nameOf(t), crsOf(t));
  await fs.rm(path.join(outDir, 'tt'), { recursive: true, force: true });
  const stats = {};
  for (const date of dates) {
    const boards = new Map(); // crs -> rows
    const buckets = new Map(); // XX -> { uid: train }
    const others = new Map(); // crs -> rows of passing, freight and not-in-service movements
    const otherBuckets = new Map(); // XX -> { uid: train } for freight and not-in-service trains
    const hcIndex = {}; // headcode -> [[uid, originDep, destArr], ...]
    const destIndex = {}; // uid -> where it goes, for map labels (dest.json): "Inverness, Aberdeen and Fort William"
    const mapBuckets = new Map(); // XX -> { uid: [origin, destination, stops] } for the live map's labels (map/XX.json)
    const hcFreight = {}; // the same for freight (hcf.json), so the live feed can link freight trains too
    const unmapped = new Map(); // public calls at TIPLOCs with no station (diagnostic)
    const ships = new Set(); // "FROM>TO" port pairs with a sailing today (ships.json)
    let trains = 0;
    // Divides and joins on this date: { uid: [[kind, otherUid, crs, otherEnd]] }
    //   D: divides at crs, the other train is the part that leaves from there (otherEnd: its destination)
    //   d: this part starts at crs, divided from the other train (otherEnd: the other's origin)
    //   J: the other train joins this one at crs (otherEnd: its origin); j: this one joins the other at crs
    const assoc = dayAssoc(date);
    const nameEdit = new Map(); // uid -> { dest, origin, before, after } board text changes
    for (const [uid, list] of Object.entries(assoc)) {
      for (const [kind, , crs, otherEnd] of list) {
        const e = nameEdit.get(uid) || {};
        if (kind === 'D') { e.dest = [...(e.dest || []), otherEnd]; e.upTo = crs; }
        if (kind === 'd') e.origin = [otherEnd];
        if (kind === 'J') { e.origin = [...(e.origin || []), otherEnd]; e.from = crs; }
        if (kind === 'j') e.dest = [otherEnd];
        nameEdit.set(uid, e);
      }
    }
    for (const [uid, recs] of byUid) {
      const today = recs.filter((r) => r.applies.includes(date));
      if (!today.length) continue;
      const cancelled = today.some((r) => r.stp === 'C');
      const base = today.filter((r) => r.stp !== 'C').sort((a, b) => PRIORITY[a.stp] - PRIORITY[b.stp])[0];
      if (!base) continue;
      if (base.other !== 'F') trains++;
      const flags = `${cancelled ? 'C' : ''}${BUS.has(base.status) ? 'B' : ''}${SHIP.has(base.status) ? 'S' : ''}${base.stp === 'P' ? '' : base.stp}${base.other}`;
      const stops = base.calls.filter((c) => c[4] === null || c[4] === undefined);
      const first = stops[0];
      const last = stops.at(-1);
      const origin = nameOf(first[0]);
      const dest = nameOf(last[0]);
      const originDep = first[2] ?? first[1];
      const destArr = last[1] ?? last[2];
      const calls = [];
      const seenCrs = new Set();
      const seenOther = new Set();
      // Other movements row: [uid, hc, atoc, origin, dest, arr, dep, plat, flags, pass]
      const other = (crs, arr, dep, plat, pass, approx = '') => {
        if (!crs || seenOther.has(crs)) return;
        seenOther.add(crs);
        if (!others.has(crs)) others.set(crs, []);
        others.get(crs).push([uid, base.hc, base.atoc, origin, dest, arr, dep, plat, pass === null || pass === undefined ? flags : `${flags}${approx}P`, pass ?? null]);
      };
      // Board text for trains that divide or join: "Weymouth and Poole" up to the station where it divides,
      // "Bournemouth and Weymouth" from where two join; a part's own board rows name the through train's end
      const ed = nameEdit.get(uid);
      let rowDest = dest;
      let rowOrigin = origin;
      if (ed?.origin && !ed.from) rowOrigin = andList(ed.origin);
      if (ed?.dest && !ed.upTo) rowDest = andList(ed.dest);
      if (ed?.upTo) rowDest = andList([dest, ...ed.dest]);
      for (const [tiploc, arr, dep, plat, pass, act] of base.calls) {
        const crs = crsOf(tiploc);
        if (ed?.from && crs === ed.from) { rowOrigin = andList([origin, ...ed.origin]); }
        // Divided where it doesn't stop for passengers: the stations after only see this train's own destination
        if (ed?.upTo && crs === ed.upTo && pass !== null && pass !== undefined) rowDest = dest;
        calls.push([nameOf(tiploc), crs, arr, dep, plat, pass ?? null, tiplocs.get(tiploc)?.stanox ?? null, ...(act ? [act] : [])]);
        if (base.other === 'F') { other(crs, arr, dep, plat, pass); continue; }
        if (pass !== null && pass !== undefined) { if (!seenCrs.has(crs)) other(crs, null, null, plat, pass); continue; } // passing, not calling
        if (!crs) unmapped.set(tiploc, (unmapped.get(tiploc) || 0) + 1);
        if (!crs || seenCrs.has(crs)) continue;
        seenCrs.add(crs);
        if (!boards.has(crs)) boards.set(crs, []);
        // Pick up only: no arrival to get off at; set down only: no departure to get on at
        boards.get(crs).push([uid, base.hc, base.atoc, rowOrigin, rowDest, act === 'U' ? null : arr, act === 'D' ? null : dep, plat, flags, originDep, destArr]);
        if (ed?.upTo && crs === ed.upTo) rowDest = dest;
      }
      if (byRail(base)) for (const [crs, at] of missedBy(base.calls)) other(crs, null, null, '', at, 'A');
      const key = uid.slice(0, 2);
      const into = base.other === 'F' ? otherBuckets : buckets;
      if (!into.has(key)) into.set(key, {});
      destIndex[uid] = ed?.upTo ? andList([dest, ...ed.dest]) : dest;
      into.get(key)[uid] = { hc: base.hc, atoc: base.atoc, flags, calls, ...(base.am && base.am !== '||' ? { am: base.am } : {}), ...(assoc[uid] ? { as: assoc[uid] } : {}) };
      if (byRail(base)) {
        // Live map label: station codes (the place's name where it has none) of where it starts and ends, then each
        // stop after the first as code, time (arrival) and platform; and when it divides: [minutes, other ends]
        const code = (t) => crsOf(t) || nameOf(t);
        const next = stops.slice(1);
        const divides = (assoc[uid] || []).filter((a) => a[0] === 'D');
        const where = divides.length ? base.calls.find((c) => crsOf(c[0]) === divides[0][2]) : null;
        const at = where ? where[2] ?? where[4] ?? where[1] : null;
        if (!mapBuckets.has(key)) mapBuckets.set(key, {});
        mapBuckets.get(key)[uid] = [code(first[0]), code(last[0]), next.flatMap((c) => [code(c[0]), c[1] ?? c[2], c[3] || '']),
          ...(Number.isFinite(at) ? [[at, ...divides.map((a) => codeByName.get(a[3]) || a[3])]] : [])];
      }
      if (SHIP.has(base.status)) {
        const ports = calls.filter((c) => c[1] && c[5] === null).map((c) => c[1]);
        for (let i = 1; i < ports.length; i++) if (ports[i] !== ports[i - 1]) ships.add(`${ports[i - 1]}>${ports[i]}`);
      }
      if (base.hc && !SHIP.has(base.status)) ((base.other === 'F' ? hcFreight : hcIndex)[base.hc] ??= []).push([uid, originDep, destArr]);
    }
    const dir = path.join(outDir, 'tt', date);
    await fs.mkdir(path.join(dir, 'st'), { recursive: true });
    await fs.mkdir(path.join(dir, 'uid'), { recursive: true });
    for (const [crs, rows] of boards) {
      rows.sort((a, b) => (a[6] ?? a[5]) - (b[6] ?? b[5]));
      await fs.writeFile(path.join(dir, 'st', `${crs}.json`), JSON.stringify({ crs, date, rows }));
    }
    for (const [key, obj] of buckets) await fs.writeFile(path.join(dir, 'uid', `${key}.json`), JSON.stringify(obj));
    await fs.mkdir(path.join(dir, 'map'), { recursive: true });
    for (const [key, obj] of mapBuckets) await fs.writeFile(path.join(dir, 'map', `${key}.json`), JSON.stringify(obj));
    await fs.writeFile(path.join(dir, 'hc.json'), JSON.stringify(hcIndex));
    await fs.writeFile(path.join(dir, 'dest.json'), JSON.stringify(destIndex));
    await fs.writeFile(path.join(dir, 'assoc.json'), JSON.stringify(assoc));
    await fs.writeFile(path.join(dir, 'hcf.json'), JSON.stringify(hcFreight));
    await fs.writeFile(path.join(dir, 'ships.json'), JSON.stringify([...ships].sort().map((x) => x.split('>'))));
    // Passing trains, freight and not-in-service movements, for boards that ask for them
    await fs.mkdir(path.join(dir, 'x'), { recursive: true });
    await fs.mkdir(path.join(dir, 'xuid'), { recursive: true });
    // Grouped by the first two letters of the station code (Pages has a cap on file count):
    // x/<AB>.json = { "ABC": rows, ... }
    const groups = new Map();
    for (const [crs, rows] of others) {
      rows.sort((a, b) => (a[9] ?? a[6] ?? a[5]) - (b[9] ?? b[6] ?? b[5]));
      const g = crs.slice(0, 2);
      if (!groups.has(g)) groups.set(g, {});
      groups.get(g)[crs] = rows;
    }
    for (const [g, obj] of groups) await fs.writeFile(path.join(dir, 'x', `${g}.json`), JSON.stringify(obj));
    for (const [key, obj] of otherBuckets) await fs.writeFile(path.join(dir, 'xuid', `${key}.json`), JSON.stringify(obj));
    stats[date] = { trains, stations: boards.size };
    if (date === dates[1]) {
      const top = [...unmapped].sort((x, y) => y[1] - x[1]).slice(0, 12).map(([k, v]) => `${k}:${v}`);
      console.log(`[timetable] calls with no station match on ${date}: ${[...unmapped.values()].reduce((x, y) => x + y, 0)} (top: ${top.join(' ')})`);
    }
  }
  // Weeks ahead: one file per station and per uid bucket. A train with the same timetable on several
  // days is one row with a day mask; days where the timetable differs get their own row.
  if (ahead.length) {
    const boards = new Map();
    const buckets = new Map();
    let rows = 0;
    for (const [uid, recs] of byUid) {
      const variants = new Map(); // base record + cancelled -> mask
      ahead.forEach((date, i) => {
        const today = recs.filter((r) => r.applies.includes(date));
        if (!today.length) return;
        const cancelled = today.some((r) => r.stp === 'C');
        const base = today.filter((r) => r.stp !== 'C').sort((a, b) => PRIORITY[a.stp] - PRIORITY[b.stp])[0];
        if (!base || base.other === 'F') return;
        if (!variants.has(base)) variants.set(base, new Map());
        const byX = variants.get(base);
        byX.set(cancelled, (byX.get(cancelled) || 0) + 2 ** i);
      });
      for (const [base, byX] of variants) {
        for (const [cancelled, mask] of byX) {
          rows++;
          const flags = `${cancelled ? 'C' : ''}${BUS.has(base.status) ? 'B' : ''}${SHIP.has(base.status) ? 'S' : ''}${base.stp === 'P' ? '' : base.stp}${base.other}`;
          const stops = base.calls.filter((c) => c[4] === null || c[4] === undefined);
          const first = stops[0];
          const last = stops.at(-1);
          const origin = nameOf(first[0]);
          const dest = nameOf(last[0]);
          const originDep = first[2] ?? first[1];
          const destArr = last[1] ?? last[2];
          const calls = [];
          const seenCrs = new Set();
          for (const [tiploc, arr, dep, plat, pass, act] of base.calls) {
            const crs = crsOf(tiploc);
            calls.push([nameOf(tiploc), crs, arr, dep, plat, pass ?? null, tiplocs.get(tiploc)?.stanox ?? null, ...(act ? [act] : [])]);
            if (pass !== null && pass !== undefined) continue;
            if (!crs || seenCrs.has(crs)) continue;
            seenCrs.add(crs);
            if (!boards.has(crs)) boards.set(crs, []);
            boards.get(crs).push([uid, base.hc, base.atoc, origin, dest, act === 'U' ? null : arr, act === 'D' ? null : dep, plat, flags, originDep, destArr, mask]);
          }
          const key = uid.slice(0, 2);
          if (!buckets.has(key)) buckets.set(key, {});
          (buckets.get(key)[uid] ??= []).push({ hc: base.hc, atoc: base.atoc, flags, calls, m: mask, ...(base.am && base.am !== '||' ? { am: base.am } : {}) });
        }
      }
    }
    const dir = path.join(outDir, 'tt', 'ahead');
    await fs.mkdir(path.join(dir, 'st'), { recursive: true });
    await fs.mkdir(path.join(dir, 'uid'), { recursive: true });
    for (const [crs, list] of boards) {
      list.sort((a, b) => (a[6] ?? a[5]) - (b[6] ?? b[5]));
      await fs.writeFile(path.join(dir, 'st', `${crs}.json`), JSON.stringify({ crs, dates: ahead, rows: list }));
    }
    for (const [key, obj] of buckets) await fs.writeFile(path.join(dir, 'uid', `${key}.json`), JSON.stringify(obj));
    console.log(`[timetable] ahead ${ahead[0]}..${ahead.at(-1)}: ${rows} train timetables, ${boards.size} stations`);
  }
  await fs.writeFile(path.join(outDir, 'tt', 'index.json'), JSON.stringify({ built: new Date().toISOString(), dates, ahead }));
  console.log('[timetable] built', JSON.stringify(stats));

  return { stats, tiplocs };
}

/** Station list for the map and search: CRS, name, coordinates, STANOX codes (for TRUST reports). */
export async function buildStationList({ outDir, stations, corpus = [], tiplocs = new Map() }) {
  const stationCrs = new Set(stations.map((s) => s.crsCode));
  const stanoxByCrs = new Map();
  const add = (crs, sx) => {
    if (!crs || !sx || sx === 'NaN') return;
    if (!stanoxByCrs.has(crs)) stanoxByCrs.set(crs, new Set());
    stanoxByCrs.get(crs).add(sx);
  };
  for (const t of tiplocs.values()) add(t.crs, t.stanox);
  for (const row of corpus) {
    const crs = (row['3ALPHA'] || '').trim();
    const sx = (row.STANOX || '').trim();
    if (stationCrs.has(crs) && /^\d+$/.test(sx)) add(crs, String(Number(sx)));
  }
  const list = stations
    .filter((s) => Number.isFinite(s.lat) && Number.isFinite(s.long))
    .map((s) => ({ c: s.crsCode, n: s.stationName, la: +s.lat.toFixed(5), lo: +s.long.toFixed(5), sx: [...(stanoxByCrs.get(s.crsCode) || [])], ...(s.port ? { port: 1 } : {}) }));
  await fs.mkdir(path.join(outDir, 'data'), { recursive: true });
  await fs.writeFile(path.join(outDir, 'data', 'stations.json'), JSON.stringify(list));
  return list.length;
}
