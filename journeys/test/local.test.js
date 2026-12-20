import { test } from 'node:test';
import assert from 'node:assert/strict';
import { localTransfer, localRunning } from '../public/js/local.js';
import { tubeJourneys } from '../public/js/plan.js';

const MAN = { c: 'MAN', la: 53.4774, lo: -2.2309 };
const MCV = { c: 'MCV', la: 53.4875, lo: -2.2423 };
const BON = { c: 'BON', la: 53.574, lo: -2.4258 };

test('nearby stations get a bus/tram estimate, very close ones a walk, far ones nothing', () => {
  const t = localTransfer(MAN, MCV);
  assert.ok(t && t.local && !t.walk && t.mins >= 15 && t.mins <= 25, JSON.stringify(t));
  const w = localTransfer(MAN, { la: 53.4784, lo: -2.2340 });
  assert.ok(w.walk && w.mins < 15);
  assert.equal(localTransfer(MAN, BON), null);
});

test('buses and trams run in the daytime only', () => {
  assert.equal(localRunning(Date.UTC(2026, 0, 5, 12)), true);
  assert.equal(localRunning(Date.UTC(2026, 0, 5, 3)), false);
});

test('a local link counts as one change of vehicle', () => {
  const D = Date.UTC(2026, 0, 5);
  const m = (x) => D + x * 60_000;
  const call = (uid, arr, dep, o, d) => ({ uid, hc: uid, atoc: 'XX', origin: o, dest: d, arrW: arr, depW: dep, flags: '', date: '2026-01-05', key: `${uid}@2026-01-05`, startW: 0, endW: 0 });
  const here = [call('A', null, m(600), 'London', 'Manchester Piccadilly')];
  const atX = [call('A', m(728), null, 'London', 'Manchester Piccadilly')];
  const atY = [call('B', null, m(760), 'Manchester Victoria', 'Bolton')];
  const there = [call('B', m(780), null, 'Manchester Victoria', 'Bolton')];
  const out = tubeJourneys('EUS', 'BON', here, there, new Map([['MAN', atX]]), new Map([['MCV', atY]]),
    (x, y) => (x === 'MAN' && y === 'MCV' ? localTransfer(MAN, MCV) : null), localRunning, m(540), m(720));
  assert.equal(out.length, 1);
  assert.equal(out[0].changes, 2);
  assert.equal(out[0].legs[1].t.local, true);
});
