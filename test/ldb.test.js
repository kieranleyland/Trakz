import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hm, diffMin, matchService, departureEntry, stopEntries, lengthChanges } from '../public/js/ldb.js';
import { compact } from '../functions/api/ldb/[crs].js';

const raw = {
  generatedAt: '2026-12-11T15:00:00Z',
  nrccMessages: [{ Value: '<p>Trains between A &amp; B may be <a href="x">delayed</a>.</p>' }],
  trainServices: [
    { serviceID: 'a', std: '15:21', etd: 'Delayed', platform: '7', isCancelled: false, delayReason: 'Track repairs', destination: [{ locationName: 'Brighton', crs: 'BTN' }], origin: [{ locationName: 'Cambridge', crs: 'CBG' }] },
    { serviceID: 'b', std: '15:21', etd: '15:30', platform: '8', length: 12, rsid: 'GN235500', formation: { coaches: [{ number: '1', coachClass: 'First', loading: 20, loadingSpecified: true }, { number: '2', coachClass: 'Standard', toilet: { value: 'Accessible' } }] }, destination: [{ locationName: 'London Kings Cross', crs: 'KGX' }], origin: [],
      subsequentCallingPoints: [{ callingPoint: [
        { locationName: 'Royston', crs: 'RYS', st: '15:40', et: '15:48', length: 12 },
        { locationName: 'Hitchin', crs: 'HIT', st: '15:55', et: 'Cancelled', isCancelled: true },
        { locationName: 'London Kings Cross', crs: 'KGX', st: '23:58', et: '00:05', length: 8 },
      ] }] },
    { serviceID: 'c', std: '16:21', etd: 'Cancelled', isCancelled: true, cancelReason: 'Crew shortage', destination: [{ locationName: 'Brighton', crs: 'BTN' }] },
  ],
};

test('compact LDB response', () => {
  const c = compact(raw);
  assert.deepEqual(c.msgs, ['Trains between A & B may be delayed .']);
  assert.equal(c.s.length, 3);
  assert.deepEqual(c.s[1].cp[0], ['RYS', 'Royston', '15:40', '15:48', null, 0, 12]);
  assert.deepEqual(c.s[1].fm, [['1', 'F', 20, null, null], ['2', 'S', null, 'Accessible', null]]);
  assert.deepEqual(lengthChanges(c.s[1], 'Cambridge'), [['Cambridge', 12], ['London Kings Cross', 8]]);
  assert.equal(departureEntry(c.s[1]).len, 12);
  assert.equal(c.s[2].x, true);
  assert.equal(c.s[2].r, 'Crew shortage');
});

test('times and midnight', () => {
  assert.equal(hm('15:21'), 921);
  assert.equal(hm('On time'), null);
  assert.equal(diffMin(hm('23:58'), hm('00:05')), 7);
  assert.equal(diffMin(hm('00:05'), hm('23:58')), -7);
});

test('match by time and destination, and stop statuses', () => {
  const { s } = compact(raw);
  const day = Date.UTC(2026, 11, 11);
  const dep = day + 921 * 60_000;
  assert.equal(matchService(s, dep, 'Brighton').id, 'a');
  assert.equal(matchService(s, dep, 'London Kings Cross').id, 'b');
  assert.equal(matchService(s, dep + 60_000, 'Brighton'), null);
  assert.deepEqual(departureEntry(s[0]), { delayed: true, plat: '7', reason: 'Track repairs', len: null });
  assert.equal(departureEntry(matchService(s, day + 981 * 60_000, 'Brighton')).x, true);
  const e = stopEntries(s[1], 'CBG');
  assert.equal(e.get('CBG').late, 9);
  assert.equal(e.get('RYS').late, 8);
  assert.equal(e.get('HIT').x, true);
  assert.equal(e.get('KGX').late, 7);
});

test('partEnds: where part of a train comes off and ends', async () => {
  const { partEnds } = await import('../journeys/public/js/ldb.js');
  const cp = (rows) => rows.map(([c, n, len, x = 0]) => [c, n, '18:00', 'On time', null, x, len]);
  // 1H86: 10 coaches to Cambridge, 5 on to Ely
  assert.deepEqual(partEnds({ n: 10, cp: cp([['CBG', 'Cambridge', 5], ['CMB', 'Cambridge North', 5], ['ELY', 'Ely', 5]]) }), [['CBG', 'Cambridge']]);
  // Same length, longer on the way, a different count at the last stop, or no counts: nothing
  assert.deepEqual(partEnds({ n: 8, cp: cp([['NMP', 'Northampton', 12], ['BHM', 'Birmingham New Street', 8]]) }), []);
  assert.deepEqual(partEnds({ n: null, cp: cp([['A', 'A', null], ['B', 'B', null]]) }), []);
  assert.deepEqual(partEnds(null), []);
});

test('ownEnd: which end a train\'s own part is at where it divides or joins', async () => {
  const { ownEnd } = await import('../journeys/public/js/ldb.js');
  const m = (n) => n * 60_000;
  const c = (crs, arrW, depW) => ({ crs, arrW, depW, isPass: false });
  // Track leaves H east (to P) and west (to E, F)
  const way = (from, to) => ({ 'H|P': [1, 0], 'H|E': [-1, 0], 'H|F': [-0.9, 0.436], 'H|B': [1, 0], 'H|N': [0, 1] })[`${from}|${to}`] || null;
  const own = [c('P', null, 0), c('H', m(10), m(14)), c('E', m(20), null)];
  const part = (dep, to = 'F') => [c('H', null, dep), c(to, m(40), null)];
  assert.equal(ownEnd('D', own, part(m(18)), 'H', way), true); // leaves first: front
  assert.equal(ownEnd('D', own, part(m(12)), 'H', way), false);
  assert.equal(ownEnd('D', own, part(m(14)), 'H', way), null); // same time: not known
  assert.equal(ownEnd('D', own, part(m(12), 'B'), 'H', way), true); // the other part goes back the way it came
  assert.equal(ownEnd('D', own, part(m(18), 'N'), 'H', way), null); // direction not clear
  const back = [c('P', null, 0), c('H', m(10), m(14)), c('B', m(20), null)];
  assert.equal(ownEnd('D', back, part(m(18), 'B'), 'H', way), false); // both turn back: the rear leaves first
  assert.equal(ownEnd('D', own, null, 'H', way), true); // the rest end here in a short stop
  assert.equal(ownEnd('D', [own[0], c('H', m(10), m(25)), own[2]], null, 'H', way), null);
  const joiner = (arr) => [c('P', null, 0), c('H', arr, null)];
  assert.equal(ownEnd('J', own, joiner(m(12)), 'H', way), true); // arrived first: front
  assert.equal(ownEnd('J', own, joiner(m(5)), 'H', way), false);
});
