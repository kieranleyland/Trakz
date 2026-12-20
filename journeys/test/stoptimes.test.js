import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pickStop, compactStopTimes } from '../../functions/api/stoptimes.js';

test('pickStop prefers the stop with the same name, else the closest within 150 m', () => {
  const list = [
    { type: 'STOP', id: 'a', name: 'Other Road', lat: 54.9638, lon: -1.5463 },
    { type: 'STOP', id: 'b', name: 'Pelaw', lat: 54.9645, lon: -1.5470 },
  ];
  assert.equal(pickStop(list, 54.96376, -1.54632, 'Pelaw').id, 'b');
  assert.equal(pickStop(list, 54.96376, -1.54632, 'Nowhere').id, 'a');
  assert.equal(pickStop([{ type: 'STOP', id: 'z', name: 'Far', lat: 55, lon: -1.6 }], 54.96376, -1.54632, 'Pelaw'), null);
});

test('compactStopTimes keeps planned and live times, once per trip', () => {
  const j = { stopTimes: [
    { place: { name: 'Pelaw', scheduledDeparture: '2026-12-14T09:00:00Z', departure: '2026-12-14T09:03:00Z', track: '2' }, mode: 'METRO', realTime: true, headsign: 'South Hylton', routeShortName: 'Green', routeColor: '00A651', agencyName: 'Nexus', tripId: 't1' },
    { place: { name: 'Pelaw', scheduledDeparture: '2026-12-14T09:00:00Z', departure: '2026-12-14T09:03:00Z' }, mode: 'METRO', realTime: true, headsign: 'South Hylton', tripId: 't1' },
    { place: { name: 'Pelaw', scheduledDeparture: '2026-12-14T09:05:00Z' }, mode: 'BUS', realTime: false, headsign: 'Gateshead', routeShortName: '27', tripId: 't2', tripCancelled: true },
  ] };
  const out = compactStopTimes(j, false);
  assert.equal(out.length, 2);
  assert.deepEqual([out[0].t, out[0].rt, out[0].route, out[0].colour, out[0].track], ['2026-12-14T09:00:00Z', '2026-12-14T09:03:00Z', 'Green', '#00A651', '2']);
  assert.equal(out[1].rt, null);
  assert.equal(out[1].x, true);
});

test('compactStopTimes leaves out national rail but keeps metros listed as rail', () => {
  const st = (mode, agencyName) => ({ place: { scheduledDeparture: '2026-12-14T09:00:00Z' }, mode, agencyName, tripId: mode + agencyName });
  const out = compactStopTimes({ stopTimes: [st('SUBWAY', 'London Underground'), st('RAIL', 'London Underground'), st('REGIONAL_RAIL', 'Great Western Railway'), st('BUS', 'Arriva')] }, false);
  assert.deepEqual(out.map((x) => [x.mode, x.agency]), [['SUBWAY', 'London Underground'], ['SUBWAY', 'London Underground'], ['BUS', 'Arriva']]);
});
