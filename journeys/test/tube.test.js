import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { makeTube, tubeRunning, closedLines, RAIL_TUBE } from '../public/js/tube.js';
import { tubeJourneys, bestJourneys } from '../public/js/plan.js';

const net = JSON.parse(fs.readFileSync(new URL('../public/tube/network.json', import.meta.url)));
const tube = makeTube(net);
const M = 60_000;
const D = Date.UTC(2026, 11, 11); // wall-clock midnight
const call = (key, arr, dep) => ({ key, uid: key, date: '2026-12-11', arrW: arr === null ? null : D + arr * M, depW: dep === null ? null : D + dep * M, flags: '' });

test('Tube routes go line by line', () => {
  const r = tube.transfer('KGX', 'VIC');
  assert.deepEqual(r.steps.map((s) => [s.kind, s.name, s.from, s.to]), [['tube', 'Victoria line', "King's Cross St. Pancras", 'Victoria']]);
  const w = tube.transfer('PAD', 'WAT');
  assert.equal(w.steps[0].name, 'Bakerloo line');
  assert.ok(w.mins > 20 && w.mins < 45);
  // Same Tube station: just walk
  assert.equal(tube.transfer('KGX', 'STP').steps[0].kind, 'walk');
  // Needs a change of line
  const c = tube.transfer('KGX', 'LBG');
  assert.ok(c.steps.filter((s) => s.kind === 'tube').length >= 1);
  assert.equal(tube.transfer('KGX', 'XXX'), null);
});

test('Tube hours', () => {
  assert.equal(tubeRunning(D + 9 * 60 * M), true);
  assert.equal(tubeRunning(D + 3 * 60 * M), false);
  assert.equal(tubeRunning(D + (24 * 60 + 10) * M), true);
});

test('crossing London: train to X, Tube to Y, train on', () => {
  // A -> KGX at 9:00 (t1); Victoria line KGX -> VIC; VIC -> B trains at 9:10 (too soon) and 9:40
  const here = [call('t1', null, 8 * 60)];
  const there = [call('t2', 10 * 60, null), call('t3', 10 * 60 + 30, null)];
  const xs = new Map([['KGX', [call('t1', 9 * 60, null)]]]);
  const ys = new Map([['VIC', [call('t2', null, 9 * 60 + 10), call('t3', null, 9 * 60 + 40)]]]);
  const js = tubeJourneys('A', 'B', here, there, xs, ys, tube.transfer, tubeRunning, D, D + 12 * 60 * M);
  assert.equal(js.length, 1);
  const [j] = js;
  assert.deepEqual(j.legs.map((l) => [l.kind || 'train', l.from, l.to]), [['train', 'A', 'KGX'], ['tube', 'KGX', 'VIC'], ['train', 'VIC', 'B']]);
  assert.equal(j.legs[2].dep.key, 't3');
  assert.equal(j.changes, 2);
  assert.equal(bestJourneys(js).length, 1);
});

test('finishing by Tube, and none at night', () => {
  const here = [call('t1', null, 8 * 60), call('t9', null, 60)];
  const xs = new Map([['KGX', [call('t1', 9 * 60, null), call('t9', 2 * 60, null)]]]);
  const ys = new Map([['WAT', []]]);
  const js = tubeJourneys('A', 'WAT', here, [], xs, ys, tube.transfer, tubeRunning, D, D + 12 * 60 * M);
  assert.equal(js.length, 1);
  assert.equal(js[0].legs[1].kind, 'tube');
  assert.equal(js[0].arrW, D + 9 * 60 * M + tube.transfer('KGX', 'WAT').mins * M);
});

test('Waterloo & City is not used when it does not run', () => {
  const sat = Date.parse('2026-12-12T12:00:00Z'); // a Saturday
  const mon = Date.parse('2026-12-14T12:00:00Z');
  const wc = (w, status, now) => tube.transfer('WAT', 'MOG', tube.linesFor(closedLines(w, status, now))).steps.some((s) => s.name === 'Waterloo & City line');
  assert.equal(wc(mon), true);
  assert.equal(wc(sat), false);
  // Live status only counts for the next few hours
  const shut = new Map([['waterloo-city', { id: 'waterloo-city', sev: 20 }]]);
  assert.equal(wc(mon, shut, mon - 3_600_000), false);
  assert.equal(wc(mon, shut, mon - 86_400_000), true);
});

test('every London station in the table is on the Tube network', () => {
  const names = new Set(net.st.map((s) => s[0]));
  assert.deepEqual(Object.entries(RAIL_TUBE).filter(([, v]) => !names.has(v[0])), []);
  assert.ok(tube.transfer('KGX', 'ZCW').mins > 10);
});
