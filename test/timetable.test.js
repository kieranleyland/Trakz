import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { buildTimetable, buildStationList, ukDate } from '../src/timetable.js';
import { loadStations } from '../src/refdata.js';

const file = new URL('./fixtures/schedule-sample.json.gz', import.meta.url).pathname;

test('builds station boards and train calling patterns with STP overlays, cancellations and midnight runs', async () => {
  const outDir = await fs.mkdtemp(path.join(os.tmpdir(), 'trakz-tt-'));
  const dates = ['2026-11-05', '2026-11-06', '2026-11-07'];
  const { stats, tiplocs } = await buildTimetable({ outDir, dates, stations: loadStations(), file });
  assert.deepEqual(Object.keys(stats), dates);
  const board = async (d, crs) => JSON.parse(await fs.readFile(path.join(outDir, 'tt', d, 'st', `${crs}.json`), 'utf8')).rows;

  // Thursday: W10001 cancelled; still listed so boards can show "Cancelled"
  const thuWim = await board('2026-11-05', 'WIM');
  const thu = thuWim.find((r) => r[0] === 'W10001');
  assert.equal(thu[8], 'C');

  // Friday: overlay applies (platform 7 at Wimbledon), origin/destination names from station list
  const friWim = await board('2026-11-06', 'WIM');
  const fri = friWim.find((r) => r[0] === 'W10001');
  assert.deepEqual(fri.slice(1, 9), ['2K15', 'SW', 'Clapham Junction', 'Surbiton', 600 + 8, 600 + 9, '7', 'O']);
  assert.equal(fri[9], 600); // origin dep
  assert.equal(fri[10], 620); // dest arr

  // Earlsfield is passed, not called at: no board entry
  await assert.rejects(board('2026-11-06', 'EAD'));

  // Midnight run: times continue past 1440
  const sur = await board('2026-11-06', 'SUR');
  const late = sur.find((r) => r[0] === 'W20002');
  assert.equal(late[5], 1440 + 10);
  const ray = (await board('2026-11-06', 'RAY')).find((r) => r[0] === 'W20002');
  assert.deepEqual([ray[5], ray[6]], [1442, 1443]);

  // Saturday: no weekday train, bus flagged, freight ignored
  const satSur = await board('2026-11-07', 'SUR');
  assert.ok(!satSur.some((r) => r[0] === 'W10001'));
  assert.equal(satSur.find((r) => r[0] === 'W30003')[8], 'BN');
  assert.ok(!satSur.some((r) => r[0] === 'Y40004'));

  // Per-train calling pattern
  const bucket = JSON.parse(await fs.readFile(path.join(outDir, 'tt', '2026-11-06', 'uid', 'W1.json'), 'utf8'));
  assert.deepEqual(bucket.W10001.calls.map((c) => c[1]), ['CLJ', 'WIM', 'SUR']);
  // Thursday's base schedule passes Earlsfield at 10:03 without stopping
  const thuSvc = JSON.parse(await fs.readFile(path.join(outDir, 'tt', '2026-11-05', 'uid', 'W1.json'), 'utf8')).W10001;
  const ead = thuSvc.calls.find((c) => c[0] === 'Earlsfield');
  assert.deepEqual(ead, ['Earlsfield', 'EAD', null, null, '', 603, '87213']);
  assert.equal(thuSvc.calls.length, 4);
  assert.equal(bucket.W10001.calls[0][3], 600); // [name, crs, arr, dep, plat]

  // Other movements: Thursday's W10001 passes Earlsfield; freight only in the x files
  const x = async (d, crs) => JSON.parse(await fs.readFile(path.join(outDir, 'tt', d, 'x', `${crs.slice(0, 2)}.json`), 'utf8'))[crs] || [];
  const pass = (await x('2026-11-05', 'EAD')).find((r) => r[0] === 'W10001');
  assert.deepEqual([pass[5], pass[6], pass[9]], [null, null, 603]);
  assert.match(pass[8], /P$/);
  const satX = await fs.readdir(path.join(outDir, 'tt', '2026-11-07', 'x'));
  const all = await Promise.all(satX.map(async (f) => Object.values(JSON.parse(await fs.readFile(path.join(outDir, 'tt', '2026-11-07', 'x', f), 'utf8'))).flat()));
  const freight = all.flat().filter((r) => r[0] === 'Y40004');
  assert.ok(freight.length > 0 && freight.every((r) => r[8].includes('F')));
  const xb = JSON.parse(await fs.readFile(path.join(outDir, 'tt', '2026-11-07', 'xuid', 'Y4.json'), 'utf8'));
  assert.ok(xb.Y40004.calls.length >= 2);

  const hc = JSON.parse(await fs.readFile(path.join(outDir, 'tt', '2026-11-06', 'hc.json'), 'utf8'));
  assert.deepEqual(hc['2K99'], [['W20002', 1430, 1450]]);

  const n = await buildStationList({ outDir, stations: loadStations(), tiplocs });
  assert.ok(n > 2500);
  const list = JSON.parse(await fs.readFile(path.join(outDir, 'data', 'stations.json'), 'utf8'));
  assert.deepEqual(list.find((s) => s.c === 'WIM').sx, ['87201']);
  assert.match(ukDate(0), /^\d{4}-\d{2}-\d{2}$/);
});

test('per-stop cancellation states from TRUST (cancelled part-way, at origin, change of origin)', async () => {
  const { callStates } = await import('../public/js/timetable.js');
  const svc = { calls: ['WAT', 'CLJ', 'WIM', 'SUR', 'WOK'].map((crs) => ({ crs })) };
  const st = new Map([['WAT', { sx: ['87701'] }], ['CLJ', { sx: ['87219'] }], ['WIM', { sx: ['87201'] }], ['SUR', { sx: ['87165'] }], ['WOK', { sx: ['86901'] }]]);
  assert.deepEqual(callStates(svc, { x: 1, cx: '87201' }, st), [null, null, 'terminates', 'cancelled', 'cancelled']);
  assert.deepEqual(callStates(svc, { x: 1, cx: '87701' }, st), Array(5).fill('cancelled'));
  assert.deepEqual(callStates(svc, { x: 0, co: '87219' }, st), ['cancelled', 'starts', null, null, null]);
  assert.deepEqual(callStates(svc, { x: 0 }, st), Array(5).fill(null));
});

test('train colours by punctuality', async () => {
  const { punctualityOf } = await import('../public/js/util.js');
  assert.equal(punctualityOf(null), 'unknown');
  assert.equal(punctualityOf({ variation: null }), 'unknown');
  assert.equal(punctualityOf({ variation: -2 }), 'ontime');
  assert.equal(punctualityOf({ variation: 1 }), 'ontime');
  assert.equal(punctualityOf({ variation: 2 }), 'minor');
  assert.equal(punctualityOf({ variation: 9 }), 'minor');
  assert.equal(punctualityOf({ variation: 10 }), 'major');
  assert.equal(punctualityOf({ variation: 0, cancelled: true }), 'major');
});

test('weeks ahead: one row per timetable with a day mask, cancellations and overlays as separate rows', async () => {
  const outDir = await fs.mkdtemp(path.join(os.tmpdir(), 'trakz-tt-'));
  const dates = ['2026-11-04'];
  const ahead = ['2026-11-05', '2026-11-06', '2026-11-07'];
  await buildTimetable({ outDir, dates, ahead, stations: loadStations(), file });
  const idx = JSON.parse(await fs.readFile(path.join(outDir, 'tt', 'index.json'), 'utf8'));
  assert.deepEqual(idx.ahead, ahead);
  const wim = JSON.parse(await fs.readFile(path.join(outDir, 'tt', 'ahead', 'st', 'WIM.json'), 'utf8'));
  assert.deepEqual(wim.dates, ahead);
  const rows = wim.rows.filter((r) => r[0] === 'W10001');
  // Thursday cancelled (bit 0), Friday with the overlay (bit 1): two different rows
  const thu = rows.find((r) => r[11] & 1);
  const fri = rows.find((r) => r[11] & 2);
  assert.equal(thu[8], 'C');
  assert.equal(fri[7], '7');
  assert.notEqual(thu, fri);
  // Same in the uid bucket
  const bucket = JSON.parse(await fs.readFile(path.join(outDir, 'tt', 'ahead', 'uid', 'W1.json'), 'utf8'));
  assert.ok(Array.isArray(bucket.W10001) && bucket.W10001.length >= 2);
});

test('ships (ferries) are kept and flagged S, to ports added to the station list', async () => {
  const { withPorts } = await import('../src/ports.js');
  const zlib = await import('node:zlib');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'trakz-ship-'));
  const lines = [
    { TiplocV1: { tiploc_code: 'PHBR', crs_code: 'PMH', tps_description: 'PORTSMOUTH HARBOUR', stanox: '86311' } },
    { TiplocV1: { tiploc_code: 'RYDP', crs_code: 'RYP', tps_description: 'RYDE PIER HEAD', stanox: '86299' } },
    { TiplocV1: { tiploc_code: 'LMTNPIR', crs_code: 'LYP', tps_description: 'LYMINGTON PIER', stanox: '86908' } },
    { TiplocV1: { tiploc_code: 'YMTHIOW', crs_code: 'YMH', tps_description: 'YARMOUTH (I.O.W.)' } },
    { JsonScheduleV1: { CIF_train_uid: 'L72246', CIF_stp_indicator: 'P', train_status: 'S', atoc_code: 'SW', schedule_start_date: '2026-11-01', schedule_end_date: '2026-11-30', schedule_days_runs: '1111111',
      schedule_segment: { signalling_id: '0S00', schedule_location: [{ location_type: 'LO', tiploc_code: 'PHBR', departure: '0715', public_departure: '0715' }, { location_type: 'LT', tiploc_code: 'RYDP', arrival: '0737', public_arrival: '0737' }] } } },
    { JsonScheduleV1: { CIF_train_uid: 'L00811', CIF_stp_indicator: 'P', train_status: 'S', atoc_code: 'SW', schedule_start_date: '2026-11-01', schedule_end_date: '2026-11-30', schedule_days_runs: '1111111',
      schedule_segment: { signalling_id: '0S00', schedule_location: [{ location_type: 'LO', tiploc_code: 'LMTNPIR', departure: '0840', public_departure: '0840' }, { location_type: 'LT', tiploc_code: 'YMTHIOW', arrival: '0920', public_arrival: '0920' }] } } },
  ];
  const file2 = path.join(dir, 's.json.gz');
  await fs.writeFile(file2, zlib.gzipSync(lines.map((l) => JSON.stringify(l)).join('\n')));
  const stations = withPorts(loadStations());
  await buildTimetable({ outDir: dir, dates: ['2026-11-06'], stations, file: file2 });
  const board = async (crs) => JSON.parse(await fs.readFile(path.join(dir, 'tt', '2026-11-06', 'st', `${crs}.json`), 'utf8')).rows;
  assert.equal((await board('PMH'))[0][8], 'S');
  assert.equal((await board('RYP'))[0][5], 457);
  assert.deepEqual((await board('YMH'))[0].slice(3, 6), ['Lymington Pier', 'Yarmouth (Isle of Wight)', 560]);
  const hc = JSON.parse(await fs.readFile(path.join(dir, 'tt', '2026-11-06', 'hc.json'), 'utf8'));
  assert.equal(hc['0S00'], undefined);
  const ships = JSON.parse(await fs.readFile(path.join(dir, 'tt', '2026-11-06', 'ships.json'), 'utf8'));
  assert.deepEqual(ships, [['LYP', 'YMH'], ['PMH', 'RYP']]);
  const n = await buildStationList({ outDir: dir, stations });
  const list = JSON.parse(await fs.readFile(path.join(dir, 'data', 'stations.json'), 'utf8'));
  assert.equal(list.length, n);
  assert.equal(list.find((s) => s.c === 'HVH').port, 1);
});

test('trains that divide: board text and association records', async () => {
  const zlib = await import('node:zlib');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'trakz-assoc-'));
  const L = (type, t, arr, dep) => ({ location_type: type, tiploc_code: t, ...(arr ? { arrival: arr, public_arrival: arr } : {}), ...(dep ? { departure: dep, public_departure: dep } : {}) });
  const S = (uid, hc, locs) => ({ JsonScheduleV1: { CIF_train_uid: uid, CIF_stp_indicator: 'P', train_status: 'P', atoc_code: 'SW', schedule_start_date: '2026-11-01', schedule_end_date: '2026-11-30', schedule_days_runs: '1111111', schedule_segment: { signalling_id: hc, schedule_location: locs } } });
  const lines = [
    { TiplocV1: { tiploc_code: 'WATRLMN', crs_code: 'WAT', tps_description: 'LONDON WATERLOO' } },
    { TiplocV1: { tiploc_code: 'SOTON', crs_code: 'SOU', tps_description: 'SOUTHAMPTON CENTRAL' } },
    { TiplocV1: { tiploc_code: 'BOMO', crs_code: 'BMH', tps_description: 'BOURNEMOUTH' } },
    { TiplocV1: { tiploc_code: 'POOLE', crs_code: 'POO', tps_description: 'POOLE' } },
    { TiplocV1: { tiploc_code: 'WEYMTH', crs_code: 'WEY', tps_description: 'WEYMOUTH' } },
    S('Y1', '1W79', [L('LO', 'WATRLMN', null, '1835'), L('LI', 'SOTON', '2021', '2025'), L('LT', 'WEYMTH', '2234', null)]),
    S('Y2', '1B59', [L('LO', 'SOTON', null, '2028'), L('LI', 'BOMO', '2112', '2114'), L('LT', 'POOLE', '2126', null)]),
    { JsonAssociationV1: { transaction_type: 'Create', main_train_uid: 'Y1', assoc_train_uid: 'Y2', assoc_start_date: '2026-11-01T00:00:00Z', assoc_end_date: '2026-11-30T00:00:00Z', assoc_days: '1111111', category: 'VV', date_indicator: 'S', location: 'SOTON', CIF_stp_indicator: 'P' } },
  ];
  const file = path.join(dir, 's.json.gz');
  await fs.writeFile(file, zlib.gzipSync(lines.map((l) => JSON.stringify(l)).join('\n')));
  await buildTimetable({ outDir: dir, dates: ['2026-11-06'], stations: loadStations(), file });
  const board = async (crs) => JSON.parse(await fs.readFile(path.join(dir, 'tt', '2026-11-06', 'st', `${crs}.json`), 'utf8')).rows;
  assert.equal((await board('WAT'))[0][4], 'Weymouth and Poole');
  const sou = await board('SOU');
  assert.equal(sou.find((r) => r[0] === 'Y1')[4], 'Weymouth and Poole');
  assert.equal(sou.find((r) => r[0] === 'Y2')[3], 'London Waterloo');
  assert.equal((await board('WEY'))[0][3], 'London Waterloo');
  const assoc = JSON.parse(await fs.readFile(path.join(dir, 'tt', '2026-11-06', 'assoc.json'), 'utf8'));
  assert.deepEqual(assoc, { Y1: [['D', 'Y2', 'SOU', 'Poole']], Y2: [['d', 'Y1', 'SOU', 'London Waterloo']] });
  const bucket = JSON.parse(await fs.readFile(path.join(dir, 'tt', '2026-11-06', 'uid', 'Y1.json'), 'utf8'));
  assert.deepEqual(bucket.Y1.as, [['D', 'Y2', 'SOU', 'Poole']]);
});

test('a sleeper that divides after midnight: the other part runs on the next day (date indicator N)', async () => {
  const zlib = await import('node:zlib');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'trakz-assocn-'));
  const L = (type, t, arr, dep) => ({ location_type: type, tiploc_code: t, ...(arr ? { arrival: arr, public_arrival: arr } : {}), ...(dep ? { departure: dep, public_departure: dep } : {}) });
  const S = (uid, hc, from, locs) => ({ JsonScheduleV1: { CIF_train_uid: uid, CIF_stp_indicator: 'P', train_status: 'P', atoc_code: 'CS', schedule_start_date: from, schedule_end_date: '2026-11-30', schedule_days_runs: '1111111', schedule_segment: { signalling_id: hc, schedule_location: locs } } });
  const lines = [
    { TiplocV1: { tiploc_code: 'EUSTON', crs_code: 'EUS', tps_description: 'LONDON EUSTON' } },
    { TiplocV1: { tiploc_code: 'CRSTAIRS', crs_code: 'CRS', tps_description: 'CARSTAIRS' } },
    { TiplocV1: { tiploc_code: 'GLGC', crs_code: 'GLC', tps_description: 'GLASGOW CENTRAL' } },
    { TiplocV1: { tiploc_code: 'EDINBUR', crs_code: 'EDB', tps_description: 'EDINBURGH' } },
    S('S1', '1S22', '2026-11-01', [L('LO', 'EUSTON', null, '2345'), L('LI', 'CRSTAIRS', '0608', '0628'), L('LT', 'GLGC', '0707', null)]),
    S('S2', '1S22', '2026-11-02', [L('LO', 'CRSTAIRS', null, '0636'), L('LT', 'EDINBUR', '0717', null)]),
    { JsonAssociationV1: { transaction_type: 'Create', main_train_uid: 'S1', assoc_train_uid: 'S2', assoc_start_date: '2026-11-01T00:00:00Z', assoc_end_date: '2026-11-30T00:00:00Z', assoc_days: '1111111', category: 'VV', date_indicator: 'N', location: 'CRSTAIRS', CIF_stp_indicator: 'P' } },
  ];
  const file = path.join(dir, 's.json.gz');
  await fs.writeFile(file, zlib.gzipSync(lines.map((l) => JSON.stringify(l)).join('\n')));
  await buildTimetable({ outDir: dir, dates: ['2026-11-06', '2026-11-07'], stations: loadStations(), file });
  const read = async (date, f) => JSON.parse(await fs.readFile(path.join(dir, 'tt', date, f), 'utf8'));
  assert.equal((await read('2026-11-06', 'st/EUS.json')).rows[0][4], 'Glasgow Central and Edinburgh Waverley');
  assert.deepEqual((await read('2026-11-06', 'assoc.json')).S1, [['D', 'S2', 'CRS', 'Edinburgh Waverley', 1]]);
  assert.deepEqual((await read('2026-11-07', 'assoc.json')).S2, [['d', 'S1', 'CRS', 'London Euston', -1]]);
  assert.equal((await read('2026-11-07', 'st/EDB.json')).rows.find((r) => r[0] === 'S2')[3], 'London Euston');
});

test('a sleeper that divides where it stops only to divide (1S16 at Edinburgh): three destinations', async () => {
  const zlib = await import('node:zlib');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'trakz-assoch-'));
  const L = (type, t, arr, dep) => ({ location_type: type, tiploc_code: t, ...(arr ? { arrival: arr, public_arrival: arr } : {}), ...(dep ? { departure: dep, public_departure: dep } : {}) });
  const W = (t, arr, dep) => ({ location_type: 'LI', tiploc_code: t, arrival: arr, departure: dep, public_arrival: '0000', public_departure: '0000' });
  const S = (uid, hc, from, locs) => ({ JsonScheduleV1: { CIF_train_uid: uid, CIF_stp_indicator: 'P', train_status: 'P', atoc_code: 'CS', schedule_start_date: from, schedule_end_date: '2026-11-30', schedule_days_runs: '1111111', schedule_segment: { signalling_id: hc, schedule_location: locs } } });
  const V = (other) => ({ JsonAssociationV1: { transaction_type: 'Create', main_train_uid: 'H1', assoc_train_uid: other, assoc_start_date: '2026-11-01T00:00:00Z', assoc_end_date: '2026-11-30T00:00:00Z', assoc_days: '1111111', category: 'VV', date_indicator: 'N', location: 'EDINBUR', CIF_stp_indicator: 'P' } });
  const lines = [
    { TiplocV1: { tiploc_code: 'EUSTON', crs_code: 'EUS', tps_description: 'LONDON EUSTON' } },
    { TiplocV1: { tiploc_code: 'EDINBUR', crs_code: 'EDB', tps_description: 'EDINBURGH' } },
    { TiplocV1: { tiploc_code: 'STIRLNG', crs_code: 'STG', tps_description: 'STIRLING' } },
    { TiplocV1: { tiploc_code: 'IVRNESS', crs_code: 'INV', tps_description: 'INVERNESS' } },
    { TiplocV1: { tiploc_code: 'ABRDEEN', crs_code: 'ABD', tps_description: 'ABERDEEN' } },
    { TiplocV1: { tiploc_code: 'FRTWLM', crs_code: 'FTW', tps_description: 'FORT WILLIAM' } },
    S('H1', '1S16', '2026-11-01', [L('LO', 'EUSTON', null, '2115'), W('EDINBUR', '0400', '0420'), L('LI', 'STIRLNG', '0459', '0500'), L('LT', 'IVRNESS', '0845', null)]),
    S('H2', '1A14', '2026-11-02', [L('LO', 'EDINBUR', null, '0439'), L('LT', 'ABRDEEN', '0737', null)]),
    S('H3', '1Y15', '2026-11-02', [L('LO', 'EDINBUR', null, '0450'), L('LT', 'FRTWLM', '0957', null)]),
    V('H2'), V('H3'),
  ];
  const file = path.join(dir, 's.json.gz');
  await fs.writeFile(file, zlib.gzipSync(lines.map((l) => JSON.stringify(l)).join('\n')));
  await buildTimetable({ outDir: dir, dates: ['2026-11-06', '2026-11-07'], stations: loadStations(), file });
  const read = async (date, f) => JSON.parse(await fs.readFile(path.join(dir, 'tt', date, f), 'utf8'));
  assert.equal((await read('2026-11-06', 'st/EUS.json')).rows[0][4], 'Inverness, Aberdeen and Fort William');
  assert.equal((await read('2026-11-06', 'st/STG.json')).rows[0][4], 'Inverness');
  const as = (await read('2026-11-06', 'assoc.json')).H1.map((r) => r.slice(0, 3)).sort();
  assert.deepEqual(as, [['D', 'H2', 'EDB'], ['D', 'H3', 'EDB']]);
  assert.equal((await read('2026-11-07', 'assoc.json')).H2[0][0], 'd');
  assert.equal((await read('2026-11-06', 'dest.json')).H1, 'Inverness, Aberdeen and Fort William');
  const lbl = (await read('2026-11-06', 'map/H1.json')).H1;
  assert.deepEqual(lbl.slice(0, 2), ['EUS', 'INV']);
  assert.deepEqual(lbl[2].filter((_, i) => i % 3 === 0), ['STG', 'INV']);
  assert.deepEqual([lbl[3][0], ...lbl[3].slice(1).sort()], [260 + 1440, 'ABD', 'FTW']);
});

test('pick up only and set down only stops', async () => {
  const zlib = await import('node:zlib');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'trakz-act-'));
  const lines = [
    { TiplocV1: { tiploc_code: 'WATRLMN', crs_code: 'WAT', tps_description: 'LONDON WATERLOO' } },
    { TiplocV1: { tiploc_code: 'CLPHMJN', crs_code: 'CLJ', tps_description: 'CLAPHAM JUNCTION' } },
    { TiplocV1: { tiploc_code: 'WOKING', crs_code: 'WOK', tps_description: 'WOKING' } },
    { TiplocV1: { tiploc_code: 'BSNGSTK', crs_code: 'BSK', tps_description: 'BASINGSTOKE' } },
    { JsonScheduleV1: { CIF_train_uid: 'Y9', CIF_stp_indicator: 'P', train_status: 'P', atoc_code: 'SW', schedule_start_date: '2026-11-01', schedule_end_date: '2026-11-30', schedule_days_runs: '1111111', schedule_segment: { signalling_id: '1W79', schedule_location: [
      { location_type: 'LO', tiploc_code: 'WATRLMN', departure: '1905', public_departure: '1905' },
      { location_type: 'LI', tiploc_code: 'CLPHMJN', arrival: '1911H', departure: '1912', public_arrival: null, public_departure: '1912' },
      { location_type: 'LI', tiploc_code: 'WOKING', arrival: '1930', departure: '1931', public_arrival: '1930', public_departure: null },
      { location_type: 'LT', tiploc_code: 'BSNGSTK', arrival: '1947', public_arrival: '1947' }] } } },
  ];
  const file = path.join(dir, 's.json.gz');
  await fs.writeFile(file, zlib.gzipSync(lines.map((l) => JSON.stringify(l)).join('\n')));
  await buildTimetable({ outDir: dir, dates: ['2026-11-06'], stations: loadStations(), file });
  const board = async (crs) => JSON.parse(await fs.readFile(path.join(dir, 'tt', '2026-11-06', 'st', `${crs}.json`), 'utf8')).rows[0];
  assert.deepEqual((await board('CLJ')).slice(5, 7), [null, 1152]);
  assert.deepEqual((await board('WOK')).slice(5, 7), [1170, null]);
  const bucket = JSON.parse(await fs.readFile(path.join(dir, 'tt', '2026-11-06', 'uid', 'Y9.json'), 'utf8'));
  assert.equal(bucket.Y9.calls[1][7], 'U');
  assert.equal(bucket.Y9.calls[2][7], 'D');
  assert.equal(bucket.Y9.calls[0][7], undefined);
});
