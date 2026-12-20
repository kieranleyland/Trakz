import { test } from 'node:test';
import assert from 'node:assert/strict';
import { patternChange } from '../public/js/ldb.js';

test('pick up and set down only stops that Darwin lists are not extra stops (1S22 Euston to Glasgow)', () => {
  const tt = [
    { crs: 'EUS', name: 'London Euston' },
    { crs: 'WFJ', name: 'Watford Junction', act: 'U' },
    { crs: 'CRS', name: 'Carstairs', act: 'D' },
    { crs: 'MTH', name: 'Motherwell', act: 'D' },
    { crs: 'GLC', name: 'Glasgow Central' },
  ];
  const s = { cp: [['WFJ', 'Watford Junction'], ['CRS', 'Carstairs'], ['MTH', 'Motherwell'], ['GLC', 'Glasgow Central']].map(([c, n]) => [c, n, null, null, null, 0]) };
  assert.equal(patternChange(s, 'EUS', tt), null);
  // A stop that isn't in the timetable at all still is
  const extra = { cp: [['WFJ', 'Watford Junction'], ['CRE', 'Crewe'], ['GLC', 'Glasgow Central']].map(([c, n]) => [c, n, null, null, null, 0]) };
  assert.deepEqual(patternChange(extra, 'EUS', tt).added, ['Crewe']);
});
