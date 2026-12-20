import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compactPlaces } from '../../functions/api/places.js';

test('stop search keeps UK stops only, with their area, once each', () => {
  const list = compactPlaces([
    { type: 'STOP', name: 'Pelaw', lat: 54.95361, lon: -1.535911, country: 'GB', areas: [{ name: 'Gateshead', adminLevel: 8, default: true }], modes: ['SUBWAY'] },
    { type: 'STOP', name: 'Pelaw', lat: 54.9537, lon: -1.5358, country: 'GB', areas: [{ name: 'Gateshead', adminLevel: 8, default: true }], modes: ['SUBWAY'] },
    { type: 'STOP', name: 'Paris Nord', lat: 48.88, lon: 2.35, country: 'FR', areas: [] },
    { type: 'ADDRESS', name: 'Pelaw Grange', lat: 54.9, lon: -1.6, country: 'GB', areas: [] },
  ]);
  assert.deepEqual(list, [{ n: 'Pelaw', la: 54.95361, lo: -1.53591, area: 'Gateshead', modes: ['SUBWAY'] }]);
});
