import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { buildLocationIndex } from '../src/locations.js';
import { Tracker, isHeadcode, trainClass } from '../src/tracker.js';
import { loadStations } from '../src/refdata.js';

const fixture = (f) => JSON.parse(fs.readFileSync(new URL(`./fixtures/${f}`, import.meta.url)));
const frames = fs
  .readFileSync(new URL('./fixtures/td-sample.ndjson', import.meta.url), 'utf8')
  .trim()
  .split('\n')
  .map((l) => JSON.parse(l));

const index = () =>
  buildLocationIndex({
    smart: fixture('smart.json').BERTHDATA,
    corpus: fixture('corpus.json').TIPLOCDATA,
    stations: loadStations(),
  });

test('headcode validation and classes', () => {
  assert.ok(isHeadcode('1A23'));
  assert.ok(!isHeadcode('****'));
  assert.ok(!isHeadcode('ABCD'));
  assert.equal(trainClass('6M45').code, '6');
  assert.equal(trainClass('2K15').label, 'Stopping passenger');
});

test('location index resolves SMART steps via CORPUS to station coordinates', () => {
  const loc = index();
  const clj = loc.forStep('ZZ', '0001', '0003');
  assert.equal(clj.crs, 'CLJ');
  assert.equal(clj.platform, '8');
  assert.ok(Math.abs(clj.lat - 51.464) < 0.01 && Math.abs(clj.lon + 0.170) < 0.01);
  assert.equal(loc.forBerth('ZZ', '0009').crs, 'WIM');
  assert.equal(loc.forBerth('ZZ', '0007'), null); // no step arrives into 0007 at a location
  assert.equal(loc.forBerth('YY', '0100'), null); // STANOX not in CORPUS
});

test('tracks a train across berths and hands off between TD areas', () => {
  let now = frames[0].t;
  const tr = new Tracker(index(), { now: () => now });
  const states = [];
  for (const f of frames) {
    now = f.t;
    tr.ingest(f.body);
    states.push(tr.snapshot());
  }
  // after interpose into 0001 (no mapping) the train is known but unplaced
  assert.equal(states[0][0].precision, 'none');
  // stepping 0001 -> 0003 places it at Clapham Junction platform 8
  assert.equal(states[1][0].crs, 'CLJ');
  assert.equal(states[1][0].platform, '8');
  // "****" placeholder descriptions are ignored
  assert.equal(states[2].length, 1);
  // 0005 -> 0007 has no mapping: approximate, beyond Clapham Junction
  assert.equal(states[3][0].precision, 'approx');
  assert.equal(states[3][0].location, 'Clapham Junction');
  // arrives Wimbledon with a heading roughly south-west
  assert.equal(states[4][0].crs, 'WIM');
  assert.ok(states[4][0].heading > 180 && states[4][0].heading < 270, `heading ${states[4][0].heading}`);
  // cancel from ZZ + interpose in YY: same train continues in YY with history intact
  const handed = states[6];
  assert.equal(handed.length, 1);
  assert.equal(handed[0].id, 'YY:2K15');
  assert.equal(handed[0].previousArea, 'ZZ');
  assert.equal(handed[0].precision, 'approx');
  assert.equal(handed[0].firstSeen, frames[0].t);
  // and is fixed at Surbiton on the next step
  assert.equal(states[7][0].crs, 'SUR');
  assert.equal(states[7][0].history.length, 3);
  assert.equal(tr.summary().areas, 2);
});

test('drain reports upserts and removals; prune drops stale trains', () => {
  let now = frames[0].t;
  const tr = new Tracker(index(), { now: () => now, staleMinutes: 1 });
  tr.ingest(frames[1].body);
  let d = tr.drain();
  assert.deepEqual(d.upserts.map((t) => t.id), ['ZZ:2K15']);
  assert.deepEqual(tr.drain(), { upserts: [], removes: [] });
  // Still in its berth (e.g. waiting at a platform): kept beyond the stale limit...
  now += 2 * 60_000;
  tr.prune();
  assert.equal(tr.snapshot().length, 1);
  // ...but not forever
  now += 5 * 3600_000;
  tr.prune();
  d = tr.drain();
  assert.deepEqual(d.removes, ['ZZ:2K15']);
  assert.equal(tr.snapshot().length, 0);

  // A train whose berth has since been taken by another train is dropped at the normal limit
  now = frames[0].t;
  const tr2 = new Tracker(index(), { now: () => now, staleMinutes: 1 });
  tr2.ingest(frames[1].body); // 2K15 into ZZ 0003
  tr2.ingest([{ CC_MSG: { area_id: 'ZZ', to: '0003', descr: '2K99', time: String(now) } }]);
  now += 2 * 60_000;
  tr2.prune();
  assert.deepEqual(tr2.snapshot().map((t) => t.id).sort(), ['ZZ:2K99']);
});

test('tracker state survives an export/import (hub restart recovery)', () => {
  let now = frames[0].t;
  const tr = new Tracker(index(), { now: () => now });
  for (const f of frames.slice(0, 5)) { now = f.t; tr.ingest(f.body); }
  const before = tr.snapshot();
  const rows = JSON.parse(JSON.stringify(tr.exportState()));
  const tr2 = new Tracker(index(), { now: () => now });
  assert.equal(tr2.importState(rows), before.length);
  const after = tr2.snapshot();
  assert.deepEqual(after.map((t) => [t.id, t.lat, t.lon, t.precision, t.location]), before.map((t) => [t.id, t.lat, t.lon, t.precision, t.location]));
  // The restored train carries on moving normally
  now += 3000;
  tr2.ingest(frames[5].body);
  assert.equal(tr2.snapshot()[0].berth, '0011');
  // Old snapshots are ignored
  const tr3 = new Tracker(index(), { now: () => now + 3600_000 });
  assert.equal(tr3.importState(rows), 0);
});
