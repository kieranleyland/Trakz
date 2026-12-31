import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mapLabel } from '../public/js/maplabel.js';

const names = { YRK: 'York', NCL: 'Newcastle', EDB: 'Edinburgh' };
const nameOf = (c) => names[c] || c;
const E = ['KGX', 'EDB', ['YRK', 616, '9', 'NCL', 675, '3', 'EDB', 770, '']];
const at = (h, m) => (h * 60 + m) * 60_000;
const say = (o, e = E) => { const l = mapLabel('1S08', e, { base: 0, late: 0, ...o }, nameOf); return [l.a, l.b + l.c]; };

test('map label: ends, then the next station with its time and platform', () => {
  assert.deepEqual(say({ now: at(9, 0) }), ['1S08 KGX–EDB', 'York 10:16 · Pl. 9']);
  assert.deepEqual(say({ now: at(10, 20) }), ['1S08 KGX–EDB', 'Newcastle 11:15 · Pl. 3']);
  assert.deepEqual(say({ now: at(10, 20), late: 7 }), ['1S08 KGX–EDB', 'York 10:16 · Pl. 9 · 7 late']);
  assert.deepEqual(say({ now: at(12, 0) }), ['1S08 KGX–EDB', 'Edinburgh 12:50']);
  assert.deepEqual(say({ now: at(13, 0) }), ['1S08 KGX–EDB', '']);
  assert.deepEqual(say({ now: at(9, 0), cancelled: true }), ['1S08 KGX–EDB', 'Cancelled']);
  assert.deepEqual(say({ now: 0 }, null), ['1S08', '']);
});
test('map label: the signalling position corrects the clock', () => {
  // Still standing in York long after its time: the next is Newcastle, not further on
  assert.equal(say({ now: at(12, 0), location: 'York', precision: 'berth' })[1], 'Newcastle 11:15 · Pl. 3');
  // Already in Newcastle, early: not York
  assert.equal(say({ now: at(10, 0), location: 'Newcastle', precision: 'berth' })[1], 'Newcastle 11:15 · Pl. 3');
  // A rough position says nothing about the platform it's in
  assert.equal(say({ now: at(9, 0), location: 'Newcastle', precision: 'approx' })[1], 'York 10:16 · Pl. 9');
  assert.equal(say({ now: at(9, 0), location: 'York – Newcastle', precision: 'estimated' })[1], 'Newcastle 11:15 · Pl. 3');
});
test('map label: every part\'s end until it divides', () => {
  const e = ['EUS', 'INV', ['EDB', 260, '', 'INV', 525, ''], [260, 'ABD', 'FTW']];
  assert.equal(say({ now: at(3, 0) }, e)[0], '1S08 EUS–INV/ABD/FTW');
  assert.equal(say({ now: at(5, 0) }, e)[0], '1S08 EUS–INV');
});
