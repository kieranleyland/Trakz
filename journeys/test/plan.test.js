import { test } from 'node:test';
import assert from 'node:assert/strict';
import { directJourneys, changeJourneys, bestJourneys, extendJourneys, joinStops, joinFurtherOn } from '../public/js/plan.js';

const M = 60_000;
const call = (key, arr, dep, flags = '') => ({ key, uid: key, date: '2026-12-11', arrW: arr === null ? null : arr * M, depW: dep === null ? null : dep * M, flags });

// A -> X -> B. Train t1 A(0) -> X(30); t2 X(40) -> B(70); t3 X(33) -> B(60) is too tight; t4 A(10) -> B(100) direct.
const here = [call('t1', null, 0), call('t4', null, 10), call('t9', null, 500)];
const xCalls = [call('t1', 30, null), call('t3', null, 33), call('t2', null, 40), call('t5', null, 200)];
const there = [call('t2', 70, null), call('t3', 60, null), call('t4', 100, null), call('t5', 230, null)];

test('direct trains need to call at both ends in order', () => {
  const d = directJourneys('A', 'B', here, there, 0, 120 * M);
  assert.deepEqual(d.map((j) => [j.depW / M, j.arrW / M, j.changes]), [[10, 100, 0]]);
});

test('one change: respects the minimum change time and picks the earliest arrival', () => {
  const c = changeJourneys('A', 'B', here, there, new Map([['X', xCalls]]), 0, 120 * M);
  assert.equal(c.length, 1);
  const [j] = c;
  assert.deepEqual(j.legs.map((l) => [l.from, l.to, l.dep.key]), [['A', 'X', 't1'], ['X', 'B', 't2']]);
  assert.deepEqual([j.depW / M, j.arrW / M, j.changes], [0, 70, 1]);
});

test('no connection when the wait is too long', () => {
  const c = changeJourneys('A', 'B', here, there, new Map([['X', xCalls]]), 0, 120 * M, { maxWait: 5 * M });
  assert.equal(c.length, 0);
});

test('cancelled trains are not used', () => {
  const xs = xCalls.map((c) => (c.key === 't2' ? { ...c, flags: 'C' } : c));
  assert.equal(changeJourneys('A', 'B', here, there, new Map([['X', xs]]), 0, 120 * M).length, 0);
});

test('all direct trains kept; slower changes dropped', () => {
  const direct = { legs: [{ dep: { key: 'd' } }], depW: 10, arrW: 50, changes: 0 };
  const slowDirect = { legs: [{ dep: { key: 'e' } }], depW: 5, arrW: 90, changes: 0 };
  const worse = { legs: [{ dep: { key: 'f' } }, {}], depW: 5, arrW: 60, changes: 1 };
  const faster = { legs: [{ dep: { key: 'g' } }, {}], depW: 5, arrW: 40, changes: 1 };
  const kept = bestJourneys([direct, slowDirect, worse, faster]);
  assert.deepEqual(kept.map((j) => j.legs[0].dep.key), ['g', 'e', 'd'].sort((a, b) => ({ g: 5, e: 5, d: 10 }[a] - { g: 5, e: 5, d: 10 }[b]) || ({ g: 40, e: 90, d: 50 }[a] - { g: 40, e: 90, d: 50 }[b])));
});

test('two changes: a one-change journey to a hub, then the first good train on', () => {
  // A -> X -> H (t1, t2), then H -> B: t6 leaves too soon, t7 is the one, t8 is the same train as t2
  const firsts = changeJourneys('A', 'H', here, [call('t2', 70, null)], new Map([['X', xCalls]]), 0, 120 * M);
  const hub = [call('t6', null, 72), call('t7', null, 80), call('t2', 70, 71), call('t8', null, 200)];
  const dest = [call('t6', 90, null), call('t7', 110, null), call('t2', 95, null), call('t8', 230, null)];
  const onwards = directJourneys('H', 'B', hub, dest, 0, 400 * M);
  const j = extendJourneys(firsts, onwards);
  assert.equal(j.length, 1);
  assert.deepEqual(j[0].legs.map((l) => l.dep.key), ['t1', 't2', 't7']);
  assert.deepEqual([j[0].depW / M, j[0].arrW / M, j[0].changes], [0, 110, 2]);
});

test('same two trains changing at different stations: shown once, at the change with most time', () => {
  // t1 calls at X (30) and Y (36); t2 calls at X (45) and Y (50). Change at X gives 15 min, at Y 14 min.
  const h = [call('t1', null, 0)];
  const t = [call('t2', 80, null)];
  const via = new Map([['X', [call('t1', 30, null), call('t2', null, 45)]], ['Y', [call('t1', 36, null), call('t2', null, 50)]]]);
  const kept = bestJourneys(changeJourneys('A', 'B', h, t, via, 0, 120 * M));
  assert.equal(kept.length, 1);
  assert.equal(kept[0].legs[0].to, 'X');
});

test('stopovers: stay on the same train with no stop, or wait at least the length of stay', async () => {
  const { joinStops } = await import('../public/js/plan.js');
  const leg = (from, to, key, d, a) => ({ from, to, dep: { key, depW: d * M }, arr: { arrW: a * M } });
  const J = (legs) => ({ legs, depW: legs[0].dep.depW, arrW: legs.at(-1).arr.arrW, changes: legs.length - 1 });
  const firsts = [J([leg('A', 'V', 't1', 0, 30)])];
  const onwards = [J([leg('V', 'B', 't1', 31, 60)]), J([leg('V', 'B', 't2', 50, 75)]), J([leg('V', 'B', 't3', 70, 90)])];
  const through = joinStops(firsts, onwards, 0);
  assert.equal(through[0].legs.length, 1);
  assert.equal(through[0].arrW, 60 * M);
  const stay = joinStops(firsts, onwards, 30 * M);
  assert.deepEqual(stay[0].legs.map((l) => l.dep.key), ['t1', 't3']);
});

test('alts: slower ways round kept, one set of change stations at a time', () => {
  const leg = (from, to, key) => ({ from, to, dep: { key } });
  const J = (legs, d, a) => ({ legs, depW: d * M, arrW: a * M, changes: legs.length - 1 });
  const london = J([leg('BTN', 'STP', 'a'), leg('KGX', 'YRK', 'b')], 58, 256);
  const london2 = J([leg('BTN', 'STP', 'c'), leg('KGX', 'YRK', 'd')], 88, 289);
  const svg = J([leg('BTN', 'SVG', 'e'), leg('SVG', 'YRK', 'f')], 44, 266);
  const svgWorse = J([leg('BTN', 'SVG', 'g'), leg('SVG', 'YRK', 'f')], 30, 266);
  const pbo = J([leg('BTN', 'PBO', 'h'), leg('PBO', 'YRK', 'i')], 40, 300);
  const far = J([leg('BTN', 'XXX', 'j'), leg('XXX', 'YRK', 'k')], 40, 400);
  const all = [london, london2, svg, svgWorse, pbo, far];
  assert.deepEqual(bestJourneys(all).map((j) => j.legs[0].dep.key), ['a', 'c']);
  // Stevenage and Peterborough (the two quickest other ways); the slower Stevenage one is dropped
  assert.deepEqual(bestJourneys(all, { alts: 2 }).map((j) => j.legs[0].dep.key), ['h', 'e', 'a', 'c']);
});

test('alts: a way sharing a change station with a shown one is not another way round', () => {
  const leg = (from, to, key) => ({ from, to, dep: { key } });
  const J = (legs, d, a) => ({ legs, depW: d * M, arrW: a * M, changes: legs.length - 1 });
  const walk = J([leg('BTN', 'STP', 'a'), leg('STP', 'KGX', 'w'), leg('KGX', 'YRK', 'b')], 58, 256);
  const northern = J([leg('BTN', 'LBG', 'c'), leg('LBG', 'KGX', 'n'), leg('KGX', 'YRK', 'b')], 44, 256);
  const svg = J([leg('BTN', 'SVG', 'e'), leg('SVG', 'YRK', 'f')], 44, 266);
  assert.deepEqual(bestJourneys([walk, northern, svg], { alts: 2 }).map((j) => j.legs[0].dep.key), ['e', 'a']);
});

test('changes use each station\'s minimum connection time (Stevenage 4 minutes)', async () => {
  const { changeJourneys, setChangeTimes } = await import('../public/js/plan.js');
  const M = 60_000;
  const c = (key, arrW, depW) => ({ key, uid: key, date: '2026-12-14', arrW, depW, flags: '' });
  const here = [c('A', null, 0)];
  const there = [c('B', 60 * M, null)];
  const via = new Map([['SVG', [c('A', 20 * M, 21 * M), c('B', 23 * M, 24 * M)]]]);
  setChangeTimes({});
  assert.equal(changeJourneys('RYS', 'YRK', here, there, via, 0, 10 * M).length, 0); // in at :20, out at :24: not enough with the usual 5 minutes
  setChangeTimes({ SVG: 4 });
  assert.equal(changeJourneys('RYS', 'YRK', here, there, via, 0, 10 * M).length, 1);
  assert.equal(changeJourneys('RYS', 'YRK', here, there, via, 0, 10 * M, { minChange: 10 * M }).length, 0);
  setChangeTimes({});
});

test('a time for changing between two companies replaces the station time', async () => {
  const { changeTime, setChangeTimes } = await import('../public/js/plan.js');
  setChangeTimes({ STP: 15, _tsi: { 'STP|TL|TL': 5 } });
  assert.equal(changeTime('STP', 0, 'TL', 'TL'), 5 * 60_000);
  assert.equal(changeTime('STP', 0, 'TL', 'EM'), 15 * 60_000);
  assert.equal(changeTime('STP', 10 * 60_000, 'TL', 'TL'), 10 * 60_000);
  assert.equal(changeTime('XXX'), 5 * 60_000);
  setChangeTimes({});
});

test('tight connections: down to 60% of the official time when allowed', async () => {
  const { changeTime, setChangeTimes, setTight } = await import('../public/js/plan.js');
  setChangeTimes({ SVG: 5 });
  setTight(true);
  assert.equal(changeTime('SVG'), 3 * 60_000);
  assert.equal(changeTime('SVG', 0, null, null, true), 5 * 60_000);
  assert.equal(changeTime('SVG', 10 * 60_000), 10 * 60_000);
  setTight(false);
  assert.equal(changeTime('SVG'), 5 * 60_000);
  setChangeTimes({});
});

test('stopovers: an earlier train that gets to the stopover sooner is kept', () => {
  const leg = (from, to, key) => ({ from, to, dep: { key } });
  const J = (legs, d, a, via) => ({ legs, depW: d * M, arrW: a * M, changes: legs.length - 1, viaArr: [via * M] });
  // Royston to Sheffield, 35 minutes at St Pancras: the 10:07 Thameslink is there at 10:52, the 10:18 (and a walk
  // from King's Cross) at 11:05, both for the same train on
  const tl = J([leg('RYS', 'STP', 'tl'), leg('STP', 'SHF', 'em')], 607, 844, 652);
  const gn = J([leg('RYS', 'KGX', 'gn'), leg('KGX', 'STP', 'walk'), leg('STP', 'SHF', 'em')], 618, 844, 665);
  assert.deepEqual(bestJourneys([tl, gn]).map((j) => j.legs[0].dep.key), ['tl', 'gn']);
  // A later train that is also at the stopover no later still beats it
  const fast = J([leg('RYS', 'STP', 'x'), leg('STP', 'SHF', 'em')], 610, 844, 650);
  assert.deepEqual(bestJourneys([tl, fast]).map((j) => j.legs[0].dep.key), ['x']);
});

test('a slower way with an ordinary change is dropped; one with more time at a stopover is kept', () => {
  const ab = directJourneys('A', 'X', [call('s', null, 0), call('f', null, 5)], [call('s', 20, null), call('f', 30, null)], 0, 60 * M);
  const on = directJourneys('X', 'B', [call('g', null, 40)], [call('g', 60, null)], 0, 90 * M);
  assert.deepEqual(bestJourneys(joinStops(ab, on, 0)).map((j) => j.depW / M), [5]);
  assert.deepEqual(bestJourneys(joinStops(ab, on, 0, { stopover: true })).map((j) => j.depW / M), [0, 5]);
});

test('joins the next train further on when that gives longer to change', () => {
  // Cambridge South 13:16 to Kings Cross 14:04 for the 14:15, or 13:25 to Stevenage 14:00, where it calls at 14:36
  const cms = [call('fast', null, 16), call('slow', null, 25), call('early', null, 5), call('late', null, 50), call('off', null, 26, 'C')];
  const svg = [call('slow', 60, 61), call('early', 40, 41), call('late', 95, 96), call('off', 55, 56), call('lumo', null, 96)];
  const a = { from: 'CMS', to: 'KGX', dep: cms[0], arr: call('fast', 64, null) };
  const b = { from: 'KGX', to: 'EDB', dep: call('lumo', null, 75), arr: call('lumo', 320, null) };
  const stop = [{ crs: 'SVG', depW: 96 * M, plat: '3', calls: svg }];
  const [x, y] = joinFurtherOn(a, b, cms, stop, () => 4 * M);
  assert.deepEqual([x.dep.key, x.to, x.arr.arrW / M, y.from, y.dep.depW / M, y.dep.plat, y.to], ['slow', 'SVG', 60, 'SVG', 96, '3', 'EDB']);
  // Not when it's hardly easier, or too tight for the station
  assert.equal(joinFurtherOn({ ...a, arr: call('fast', 41, null) }, b, cms, stop, () => 4 * M), null);
  assert.equal(joinFurtherOn(a, b, cms, stop, () => 40 * M), null);
});
