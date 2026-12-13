import { test } from 'node:test';
import assert from 'node:assert/strict';
import { shortTrains } from '../functions/api/formation/c2c.js';

const rec = (o) => ({ Headcode: '2D00', Origin: 'BARKING', Departure_Time: '07:07', Date: '2026-12-13', Total_Planned_Seating_Capacity_For_Service: 564, Total_Planned_Standing_Capacity_For_Service: 248, Asset_Assigned: null, Seating_Capacity: null, Standing_Capacity: null, ...o });

test('c2c: a train with less room than planned is listed by headcode and departure', () => {
  const short = shortTrains([rec({}), rec({ Asset_Assigned: '720601', Seating_Capacity: 460, Standing_Capacity: 236 }),
    rec({ Headcode: '2D02', Departure_Time: '07:37' }), rec({ Headcode: '2D02', Departure_Time: '07:37', Asset_Assigned: '357001', Seating_Capacity: 282, Standing_Capacity: 124 }), rec({ Headcode: '2D02', Departure_Time: '07:37', Asset_Assigned: '357002', Seating_Capacity: 282, Standing_Capacity: 124 }),
    rec({ Headcode: '2D04', Departure_Time: '08:07' })]);
  assert.deepEqual(short, { '2026-12-13': ['2D00|07:07'] });
});
