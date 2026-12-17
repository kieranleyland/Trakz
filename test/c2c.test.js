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

import { gate, settle } from '../src/fairuse.js';
const C = { ttlMs: 3_600_000, cap: 700, retryMs: 900_000 };
test('c2c fair use: one fetch an hour for the whole site, capped each month', () => {
  const t0 = Date.UTC(2026, 11, 17, 9);
  let g = gate(null, t0, C); assert.equal(g.lease, true);
  assert.equal(gate(g.state, t0 + 5_000, C).lease, false); // another visitor while the fetch runs
  let s = settle(g.state, t0 + 2_000, '{"short":{}}', C);
  assert.equal(gate(s, t0 + 1_800_000, C).lease, false); // within the hour
  g = gate(s, t0 + 3_700_000, C); assert.equal(g.lease, true); assert.equal(g.state.n, 2);
  assert.equal(gate({ ...g.state, at: 0, lease: 0, n: 700 }, t0 + 4e6, C).lease, false); // month's allowance used
  assert.equal(gate({ month: '2026-11', n: 700 }, t0, C).lease, true); // new month
  s = settle(g.state, t0 + 3_701_000, null, C); // failed: keep old body, retry in 15 minutes
  assert.equal(s.body, '{"short":{}}');
  assert.equal(gate(s, t0 + 3_701_000 + 600_000, C).lease, false);
  assert.equal(gate(s, t0 + 3_701_000 + 900_000, C).lease, true);
});
