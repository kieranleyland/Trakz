import { test } from 'node:test';
import assert from 'node:assert/strict';
import { passThroughs } from '../src/passthrough.js';

const crs = { AUDLEYE: 'AUD', WTLESFD: 'WLF', GCHESFD: 'GRC', NWRKCST: 'NCT', NWRKNG: 'NNG' };
const at = { AUD: { lat: 52.004, long: 0.207 }, GRC: { lat: 52.06, long: 0.194 }, WLF: { lat: 52.104, long: 0.166 }, NCT: { lat: 53.07, long: -0.80 }, NNG: { lat: 53.082, long: -0.80 } };
const p = (t, m) => [t, null, null, '', m];
const s = (t, a, d = a) => [t, a, d, '', null];
const build = (runs) => passThroughs(runs, (t) => crs[t] || null, (c) => at[c]);
const slow = [s('AUDLEYE', 0), s('GCHESFD', 4), s('WTLESFD', 8), p('SHPRTHJ', 12)];
const semi = [s('AUDLEYE', 100), s('WTLESFD', 108), p('SHPRTHJ', 112)];
const fast = [p('AUDLEYE', 200), p('SHPRTHJ', 209)];

test('a non-stop train passes the stations other trains list between the same two points', () => {
  const missed = build([slow, slow, slow, semi, semi, fast]);
  assert.deepEqual(missed(fast), [['GRC', 203], ['WLF', 206]]);
  assert.deepEqual(missed(semi).map((x) => x[0]), ['GRC']);
  assert.deepEqual(missed(slow), []);
});

test('a train in a goods loop does not hide the station; another route does', () => {
  const loop = [p('AUDLEYE', 0), p('WTLSGL', 9), p('SHPRTHJ', 14)];
  const many = Array(50).fill(slow);
  assert.equal(build([...many, loop, fast])(fast).length, 2);
  assert.equal(build([...many, ...Array(5).fill(loop), fast])(fast).length, 0);
  // A rare longer listing that few trains fit does not win over the usual one
  const odd = [p('AUDLEYE', 0), p('X1', 2), p('X2', 4), p('X3', 6), p('X4', 8), p('SHPRTHJ', 14)];
  assert.equal(build([...Array(200).fill(slow), odd, odd, odd, fast])(fast).length, 2);
});

test('too few trains, or a route that turns back, adds nothing', () => {
  assert.deepEqual(build([slow, fast])(fast), []);
  const rev = [p('NWRKCST', 0), s('NWRKNG', 5), s('AUDLEYE', 60)];
  const non = [p('NWRKCST', 0), p('AUDLEYE', 50)];
  assert.deepEqual(build([rev, rev, rev, non])(non), []);
});

test('a train too quick to have gone that way passes nothing there', () => {
  const via = [p('NWRKFLX', 0), s('NWRKNG', 6), s('NWRKCST', 14)];
  const quick = [p('NWRKFLX', 0), s('NWRKCST', 1.5)];
  assert.deepEqual(build([via, via, via, via, quick])(quick), []);
});
