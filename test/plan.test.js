import { test } from 'node:test';
import assert from 'node:assert/strict';
import { directJourneys, changeJourneys, bestJourneys } from '../public/js/plan.js';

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
