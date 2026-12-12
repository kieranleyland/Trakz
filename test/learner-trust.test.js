import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { buildLocationIndex, haversineKm } from '../src/locations.js';
import { Tracker } from '../src/tracker.js';
import { BerthLearner } from '../src/learner.js';
import { TrustBook } from '../src/trust.js';
import { loadStations } from '../src/refdata.js';

const fixture = (f) => JSON.parse(fs.readFileSync(new URL(`./fixtures/${f}`, import.meta.url)));
const frames = fs.readFileSync(new URL('./fixtures/td-sample.ndjson', import.meta.url), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
const index = () => buildLocationIndex({ smart: fixture('smart.json').BERTHDATA, corpus: fixture('corpus.json').TIPLOCDATA, stations: loadStations() });

// The synthetic fixture is fast-forwarded (3 s per step); stretch it 40x to realistic speeds.
const realistic = (t) => frames[0].t + (t - frames[0].t) * 40;

function run(tr, shiftMs, descr = '2K15') {
  const out = [];
  for (const f of frames) {
    tr.now = () => realistic(f.t) + shiftMs;
    tr.ingest(f.body.map((w) => {
      const [k, m] = Object.entries(w)[0];
      return { [k]: { ...m, descr: m.descr === '2K15' ? descr : m.descr, time: String(realistic(Number(m.time)) + shiftMs) } };
    }));
    out.push(tr.snapshot().find((t) => t.descr === descr));
  }
  return out;
}

test('learner places unmapped berths between stations, and later trains use them', () => {
  const loc = index();
  const learner = new BerthLearner();
  const tr = new Tracker(loc, { learner });
  const first = run(tr, 0);
  assert.equal(first[3].precision, 'approx'); // nothing learned yet
  const learned = learner.get('ZZ:0007');
  assert.ok(learned, 'berth ZZ:0007 learned');
  assert.equal(learned.label, 'Clapham Junction – Wimbledon');
  const clj = loc.forBerth('ZZ', '0003');
  const wim = loc.forBerth('ZZ', '0009');
  const total = haversineKm(clj, wim);
  const dA = haversineKm(clj, learned);
  const dB = haversineKm(learned, wim);
  assert.ok(Math.abs(dA + dB - total) < 0.05, 'on the line between the stations');
  assert.ok(dA > 0.1 && dB > 0.1, 'strictly between');

  const second = run(tr, 3600_000, '2K99');
  assert.equal(second[3].precision, 'estimated');
  assert.equal(second[3].location, 'Clapham Junction – Wimbledon');
  assert.equal(second[3].lat, learned.lat);

  // dirty rows round-trip
  const rows = learner.takeDirty();
  assert.ok(rows.some((r) => r[0] === 'ZZ:0007'));
  const copy = new BerthLearner();
  copy.load(learner.all());
  assert.deepEqual(copy.get('ZZ:0007').lat, learner.get('ZZ:0007').lat);
});

test('learner rejects implausible runs', () => {
  const l = new BerthLearner();
  const a = { lat: 51.0, lon: -0.1, name: 'A', ts: 0 };
  assert.equal(l.learn(a, { lat: 52.0, lon: -0.1, name: 'B', ts: 3600_000 }, [['X:1', 1000]]), false); // 111 km
  assert.equal(l.learn(a, { lat: 51.1, lon: -0.1, name: 'B', ts: 60_000 }, [['X:1', 1000]]), false); // 11 km in 1 min
  assert.equal(l.learn(a, { lat: 51.05, lon: -0.1, name: 'B', ts: 300_000 }, [['X:1', 150_000]]), true);
  assert.equal(l.size, 1);
});

// Message shapes as observed on /topic/TRAIN_MVT_ALL_TOC
const activation = {
  header: { msg_type: '0001', source_system_id: 'TRUST' },
  body: { train_id: '872K1501 07'.replace(' ', 'M'), toc_id: '84', train_uid: 'W12345', sched_origin_stanox: '87219',
    origin_dep_timestamp: '1762500000000', schedule_start_date: '2026-05-17', tp_origin_timestamp: '2026-11-07', schedule_type: 'P', train_service_code: '24673005' },
};
const movement = (stanox, status, mins, terminated = 'false') => ({
  header: { msg_type: '0003', source_system_id: 'TRUST' },
  body: { train_id: activation.body.train_id, actual_timestamp: '1762500300000', loc_stanox: stanox, event_type: 'DEPARTURE',
    platform: ' 8', variation_status: status, timetable_variation: String(mins), next_report_stanox: '87201',
    train_terminated: terminated, toc_id: '84', offroute_ind: 'false' },
});

test('TRUST details are matched to the TD train by headcode and proximity', () => {
  const loc = index();
  const trust = new TrustBook(loc);
  const tr = new Tracker(loc, { trust });
  tr.ingestTrust([activation, movement('87219', 'LATE', 3)]);
  tr.ingest([{ CA_MSG: { area_id: 'ZZ', from: '0001', to: '0003', descr: '2K15', time: '1762500300000' } }]);
  const d = tr.snapshot()[0].details;
  assert.equal(d.uid, 'W12345');
  assert.equal(d.toc, '84');
  assert.equal(d.origin, 'Clapham Junction');
  assert.equal(d.variation, 3);
  assert.equal(d.platform, '8');
  assert.equal(d.next, 'Wimbledon');
  assert.equal(d.lastReport, 'Clapham Junction');

  // A same-headcode train far away is not matched
  const far = { ...activation, body: { ...activation.body, train_id: '552K15MW07', train_uid: 'Z99999' } };
  tr.ingestTrust([far, { ...movement('87219', 'EARLY', 1), body: { ...movement('87219', 'EARLY', 1).body, train_id: '552K15MW07', loc_stanox: '87165' } }]);
  assert.equal(tr.snapshot()[0].details.uid, 'W12345');

  // early is negative; changes mark the TD train as changed
  tr.drain();
  tr.ingestTrust([movement('87219', 'EARLY', 2)]);
  const { upserts } = tr.drain();
  assert.equal(upserts[0].details.variation, -2);
  assert.equal(upserts[0].details.runDate, '2026-11-07');

  // Board lookup by uid@runDate, with actual times per STANOX
  const live = trust.lookup(['W12345@2026-11-07', 'NOPE@2026-11-07']);
  assert.deepEqual(Object.keys(live), ['W12345@2026-11-07']);
  assert.equal(live['W12345@2026-11-07'].v, -2);
  assert.equal(live['W12345@2026-11-07'].seen['87219'].d, 1762500300000);
});

test('TRUST records survive an export/import round trip', () => {
  const loc = index();
  const a = new TrustBook(loc);
  a.ingest([activation, movement('87219', 'LATE', 3)]);
  const b = new TrustBook(loc);
  b.importRecords(JSON.parse(JSON.stringify(a.exportRecords())));
  const live = b.lookup(['W12345@2026-11-07'])['W12345@2026-11-07'];
  assert.equal(live.v, 3);
  assert.equal(live.hc, '2K15');
  assert.equal(b.match('2K15', 51.464, -0.17).uid, 'W12345');
});

test('TRUST record far from the TD train is not matched, even if its headcode is unique', () => {
  const loc = index();
  const trust = new TrustBook(loc);
  trust.ingest([activation, movement('87165', 'LATE', 10)]); // reported at Surbiton
  // A same-headcode TD train ~200 km away (Chester area)
  assert.equal(trust.match('2K15', 53.19, -2.88), null);
  // ...but one at Wimbledon (a few km away) matches
  assert.equal(trust.match('2K15', 51.421, -0.206).uid, 'W12345');
});

test('signal classification from OpenStreetMap tags', async () => {
  const { classify, compact } = await import('../src/signals.js');
  assert.equal(classify({ 'railway:signal:main': 'GB-NR:main' }), 'M');
  assert.equal(classify({ 'railway:signal:main_repeated': 'GB-NR:banner' }), 'R');
  assert.equal(classify({ 'railway:signal:distant': 'GB-NR:distant' }), 'D');
  assert.equal(classify({ 'railway:signal:shunting': 'GB-NR:shunting' }), 'S');
  assert.equal(classify({ 'railway:signal:main': 'no', 'railway:signal:whistle': 'GB-NR:board' }), 'B');
  const fc = compact([{ type: 'node', lat: 51.5, lon: -0.1, tags: { ref: 'E360', 'railway:signal:main': 'GB-NR:main', 'railway:signal:direction': 'forward' } }]);
  assert.deepEqual(fc.features[0].properties, { t: 'M', r: 'E360', d: 'f' });
});

test('berths are linked to OpenStreetMap signals by learned prefix, and trains placed at them', async () => {
  const { compileLocations, locationIndexFromCompact } = await import('../src/locations.js');
  const pt = (ref, lat, lon) => ({ type: 'Feature', geometry: { type: 'Point', coordinates: [lon, lat] }, properties: { r: ref, t: 'M' } });
  const signals = [
    pt('CJ3', 51.4645, -0.1700), // at Clapham Junction (berth 0003 is mapped there by SMART)
    pt('CJ9', 51.4213, -0.2063), // at Wimbledon (berth 0009)
    pt('CJ7', 51.4380, -0.1880), // between them: berth 0007 has no SMART location
    pt('XX7', 53.0000, -2.0000), // same number, other prefix far away: ignored
  ];
  const compact = compileLocations({ smart: fixture('smart.json').BERTHDATA, corpus: fixture('corpus.json').TIPLOCDATA, stations: loadStations(), signals });
  assert.deepEqual(compact.signalPrefixes.ZZ, ['CJ']);
  const loc = locationIndexFromCompact(JSON.parse(JSON.stringify(compact)));
  const s7 = loc.forSignal('ZZ', '0007');
  assert.equal(s7.signal, 'CJ7');
  assert.equal(s7.lat, 51.438);
  assert.equal(loc.forSignal('YY', '0007'), null); // no prefix learned for YY

  const tr = new Tracker(loc);
  tr.ingest([{ CA_MSG: { area_id: 'ZZ', from: '0005', to: '0007', descr: '2K15', time: '1762500000000' } }]);
  const t = tr.snapshot()[0];
  assert.equal(t.precision, 'signal');
  assert.equal(t.signal, 'CJ7');
  assert.equal(t.lat, 51.438);
});

test('implausible jumps from a bad signal link are rejected, and the link is dropped after repeated failures', async () => {
  const { compileLocations, locationIndexFromCompact } = await import('../src/locations.js');
  const pt = (ref, lat, lon) => ({ type: 'Feature', geometry: { type: 'Point', coordinates: [lon, lat] }, properties: { r: ref, t: 'M' } });
  const signals = [
    pt('CJ3', 51.4645, -0.1700), pt('CJ9', 51.4213, -0.2063),
    pt('CJ7', 53.0, -2.0), // wrongly mapped: same prefix/number, ~200 km away
  ];
  const loc = locationIndexFromCompact(compileLocations({ smart: fixture('smart.json').BERTHDATA, corpus: fixture('corpus.json').TIPLOCDATA, stations: loadStations(), signals }));
  assert.equal(loc.forSignal('ZZ', '0007').signal, 'CJ7');
  const tr = new Tracker(loc);
  const t0 = 1762500000000;
  const run = (descr, shift) => {
    tr.ingest([{ CA_MSG: { area_id: 'ZZ', from: '0001', to: '0003', descr, time: String(t0 + shift) } }]); // fix at CLJ
    tr.ingest([{ CA_MSG: { area_id: 'ZZ', from: '0005', to: '0007', descr, time: String(t0 + shift + 60_000) } }]);
    return tr.snapshot().find((t) => t.descr === descr);
  };
  const a = run('2K15', 0);
  assert.equal(a.precision, 'approx'); // stayed near Clapham Junction instead of jumping
  assert.ok(Math.abs(a.lat - 51.46) < 0.02);
  run('2K16', 1e6);
  run('2K17', 2e6);
  // After three failures the link is ignored entirely (no signal precision, no penalty growth needed)
  const d = run('2K18', 3e6);
  assert.equal(d.signal, null);
  assert.equal(d.precision, 'approx');
});

test('learner ignores outliers once a position is established', () => {
  const l = new BerthLearner();
  const a = { lat: 51.0, lon: -0.1, name: 'A', ts: 0 };
  const b = { lat: 51.05, lon: -0.1, name: 'B', ts: 300_000 };
  for (let i = 0; i < 4; i++) l.learn(a, b, [['X:1', 150_000]]);
  const before = { ...l.get('X:1') };
  // A contaminated run puts X:1 ~40 km away
  l.learn({ lat: 51.4, lon: -0.1, name: 'C', ts: 0 }, { lat: 51.45, lon: -0.1, name: 'D', ts: 300_000 }, [['X:1', 150_000]]);
  assert.equal(l.get('X:1').lat, before.lat);
  l.forget('X:1');
  assert.equal(l.get('X:1'), null);
  assert.deepEqual(l.takeForgotten(), ['X:1']);
});

test('trains known only to TRUST are shown at their last report until the signalling feed places them', () => {
  const loc = index();
  let now = 1762500300000;
  const trust = new TrustBook(loc, { now: () => now });
  const tr = new Tracker(loc, { trust, now: () => now });
  trust.ingest([activation, movement('87165', 'LATE', 6)]); // Surbiton
  const snap = tr.snapshot();
  assert.equal(snap.length, 1);
  assert.equal(snap[0].id, `T:${activation.body.train_id}`);
  assert.equal(snap[0].precision, 'report');
  assert.equal(snap[0].location, 'Surbiton');
  assert.equal(snap[0].details.variation, 6);
  tr.drain();
  // TD now places 2K15 near Surbiton: the TRUST-only entry is removed (list refreshes within 10 s)
  now += 11_000;
  tr.ingest([{ CA_MSG: { area_id: 'YY', from: '0100', to: '0102', descr: '2K15', time: String(now) } }]);
  const d = tr.drain();
  assert.ok(d.removes.includes(`T:${activation.body.train_id}`));
  assert.equal(tr.snapshot().filter((t) => t.precision === 'report').length, 0);
  // Stale reports drop off
  now += 20 * 60_000;
  assert.equal(tr.summary().reportOnly, 0);
});

test('lookup by TRUST id, and where a train was cancelled from', () => {
  const loc = index();
  const trust = new TrustBook(loc);
  trust.ingest([activation, movement('87219', 'LATE', 2), {
    header: { msg_type: '0002' },
    body: { train_id: activation.body.train_id, loc_stanox: '87201', canx_type: 'EN ROUTE', canx_reason_code: 'XW' },
  }]);
  const byId = trust.lookup([`id:${activation.body.train_id}`])[`id:${activation.body.train_id}`];
  assert.equal(byId.x, 1);
  assert.equal(byId.cx, '87201');
  assert.equal(trust.lookup(['W12345@2026-11-07'])['W12345@2026-11-07'].cx, '87201');
});

test('a train last reported at a junction (no coordinates) still matches by its previous report', () => {
  const loc = index();
  const trust = new TrustBook(loc);
  // Same headcode running elsewhere today (makes "unique headcode" fallback impossible)
  const other = { ...activation, body: { ...activation.body, train_id: '552K15MW07', train_uid: 'Z99999' } };
  trust.ingest([other, { ...movement('87219', 'ON TIME', 0), body: { ...movement('87219', 'ON TIME', 0).body, train_id: '552K15MW07', loc_stanox: '87219' } }]);
  // Our train: reported at Surbiton, then at a junction STANOX that has no coordinates
  trust.ingest([activation, movement('87165', 'LATE', 19)]);
  trust.ingest([{ ...movement('99999', 'LATE', 19), body: { ...movement('99999', 'LATE', 19).body, actual_timestamp: '1762500400000' } }]);
  // TD train a few km from Surbiton: matched to our late train, not the on-time one at Clapham Junction
  const m = trust.match('2K15', 51.40, -0.31);
  assert.equal(m?.uid, 'W12345');
  assert.equal(trust.details(m).variation, 19);
});

test('a train waiting in an unplaced berth is shown at its origin once TRUST has activated it', () => {
  const loc = index();
  const dep = Number(activation.body.origin_dep_timestamp);
  let now = dep - 10 * 60_000; // 10 minutes before departure (UK = UTC in November)
  const trust = new TrustBook(loc, { now: () => now });
  const tr = new Tracker(loc, { trust, now: () => now });
  const act = { ...activation, body: { ...activation.body, sched_origin_stanox: '87219' } }; // starts at Clapham Junction

  // Interposed into a berth with no known position, before activation: not placed yet
  tr.ingest([{ CC_MSG: { area_id: 'ZZ', to: '0001', descr: '2K15', time: String(now) } }]);
  assert.equal(tr.snapshot()[0].lat, null);
  // Activation arrives: placed at Clapham Junction, waiting to depart
  tr.ingestTrust([act]);
  const t = tr.snapshot().find((x) => x.id === 'ZZ:2K15');
  assert.equal(t.precision, 'origin');
  assert.equal(t.location, 'Clapham Junction');
  assert.equal(t.details.originDep, dep);
  // No duplicate TRUST-only entry for the same train
  assert.equal(tr.snapshot().length, 1);
});

test('activated trains due to depart soon appear at their origin even without signalling data', () => {
  const loc = index();
  const dep = Number(activation.body.origin_dep_timestamp);
  let now = dep - 15 * 60_000;
  const trust = new TrustBook(loc, { now: () => now });
  const tr = new Tracker(loc, { trust, now: () => now });
  trust.ingest([{ ...activation, body: { ...activation.body, sched_origin_stanox: '87201' } }]); // Wimbledon
  const due = tr.snapshot();
  assert.equal(due.length, 1);
  assert.equal(due[0].precision, 'origin');
  assert.equal(due[0].location, 'Wimbledon');
  // An hour before departure it isn't shown yet
  now = dep - 60 * 60_000;
  assert.equal(tr.snapshot().length, 0);
});

test('TRUST: a train whose activation was missed is linked to the timetable by headcode and time', () => {
  const trust = new TrustBook(index());
  trust.ingest([movement('87219', 'LATE', 3)]); // 07:25 on the 7th, no activation seen
  assert.deepEqual(trust.lookup(['W12345@2025-11-07']), {});
  // Two trains share the headcode; only one runs at that time
  const n = trust.linkMissing('2025-11-07', { '2K15': [['W99999', 900, 960], ['W12345', 420, 480]] });
  assert.equal(n, 1);
  assert.ok(trust.lookup(['W12345@2025-11-07'])['W12345@2025-11-07']);
  // Ambiguous: not linked
  const t2 = new TrustBook(index());
  t2.ingest([movement('87219', 'LATE', 3)]);
  assert.equal(t2.linkMissing('2025-11-07', { '2K15': [['A', 420, 480], ['B', 400, 500]] }), 0);
});

test('TRUST: a missed activation links to the service that started nearest the first report', () => {
  const t = new TrustBook(index());
  t.ingest([movement('87219', 'LATE', 3)]); // first seen 07:25
  // A long earlier run with the same headcode still "running", and one that started at 07:00
  assert.equal(t.linkMissing('2025-11-07', { '2K15': [['X', 300, 600], ['W12345', 420, 480]] }), 1);
  assert.ok(t.lookup(['W12345@2025-11-07'])['W12345@2025-11-07']);
});
