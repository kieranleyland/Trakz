import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DarwinState } from '../cloudflare/darwin/container/darwin-state.mjs';

// Shapes as observed on the Rail Data Marketplace Darwin Push Port (v18, JSON)
const wrap = (inner) => JSON.stringify({
  destination: { name: 'Consumer.rdmportal.VirtualTopic.PushPort-v18', destinationType: 'queue' },
  messageType: 'bytes', bytes: JSON.stringify({ ts: '2026-11-12T16:54:24+00:00', version: '18.0', uR: { updateOrigin: 'CIS', ...inner } }),
});

test('train status: expected/actual times, platforms, late reason; single or multiple locations', () => {
  const d = new DarwinState();
  d.handle(wrap({ TS: { rid: 'R1', uid: 'G86163', ssd: '2026-11-12', Location: { tpl: 'LVRPLSH', wta: '16:53', pta: '16:53', arr: { et: '16:58', src: 'TD' }, plat: { platsrc: 'A', conf: 'true', '': '4' } } } }));
  d.handle(wrap({ TS: { rid: 'R2', uid: 'G38955', ssd: '2026-11-12', LateReason: '501', Location: [
    { tpl: 'CRAVENA', wta: '15:27', wtd: '15:28', arr: { at: '16:52', src: 'TRUST' }, dep: { et: '16:57', delayed: 'true' }, plat: '1' },
    { tpl: 'MSHBRKX', wtp: '15:32:30', pass: { et: '17:01', delayed: 'true' } },
    { tpl: 'YORTON', wtp: '16:00', pass: { et: '17:26' }, plat: { platsup: 'true', cisPlatsup: 'true', '': '1' } },
    { tpl: 'CREWE', wta: '16:27', wtd: '16:30', arr: { et: '17:52' }, dep: { et: '17:53' }, suppr: 'true' },
  ] } }));
  const out = d.lookup(['G86163@2026-11-12', 'G38955@2026-11-12', 'NOPE@2026-11-12']);
  assert.deepEqual(Object.keys(out), ['G86163@2026-11-12', 'G38955@2026-11-12']);
  assert.deepEqual(out['G86163@2026-11-12'].locs, [['LVRPLSH', '16:53', '16:58', null, null, null, null, null, '4', '']]);
  const g = out['G38955@2026-11-12'];
  assert.equal(g.late, '501');
  assert.deepEqual(g.locs[0], ['CRAVENA', '15:27', null, '16:52', '16:57', null, null, null, '1', 'd']);
  assert.deepEqual(g.locs[1].slice(0, 2), ['MSHBRKX', '15:32:30']);
  assert.equal(g.locs[1][6], '17:01');
  assert.equal(g.locs[2][9], 's'); // platform suppressed
  assert.equal(g.locs[3][9], 'x'); // suppressed from public display
  // Later update for the same service (by rid only) merges into the same stop
  d.handle(wrap({ TS: { rid: 'R2', Location: { tpl: 'CRAVENA', wta: '15:27', wtd: '15:28', dep: { at: '16:58' } } } }));
  assert.equal(d.lookup(['G38955@2026-11-12'])['G38955@2026-11-12'].locs[0][5], '16:58');
});

test('schedule: cancelled stops and passing points; deactivation and pruning', () => {
  let now = Date.parse('2026-11-12T17:00:00Z');
  const d = new DarwinState({ now: () => now });
  d.handle(wrap({ schedule: {
    rid: 'R3', uid: 'C37604', trainId: '9U47', ssd: '2026-11-12', toc: 'XR',
    OR: { tpl: 'RDNGSTN', act: 'TB', ptd: '15:59', wtd: '15:59' },
    PP: [{ tpl: 'RDNGKBJ', wtp: '16:00:30' }, { tpl: 'HANWELL', can: 'true', wtp: '16:41' }],
    IP: [{ tpl: 'TWYFORD', wta: '16:04', wtd: '16:04:30', pta: '16:04', ptd: '16:04' }, { tpl: 'STHALL', can: 'true', wta: '16:39', wtd: '16:40' }],
    DT: { tpl: 'ABWDXR', can: 'true', wta: '17:24', pta: '17:26' },
  } }));
  const s = d.lookup(['C37604@2026-11-12'])['C37604@2026-11-12'];
  assert.equal(s.toc, 'XR');
  assert.equal(s.trainId, '9U47');
  const byTpl = Object.fromEntries(s.locs.map((l) => [l[0], l[9]]));
  assert.deepEqual(byTpl, { RDNGSTN: '', RDNGKBJ: '', HANWELL: 'c', TWYFORD: '', STHALL: 'c', ABWDXR: 'c' });
  // Heartbeats / other messages are ignored
  d.handle(JSON.stringify({ bytes: JSON.stringify({ ts: 'x', version: '18.0', FailureResp: { code: 'HBOK' } }) }));
  d.handle('not json');
  assert.equal(d.stats.errors, 1);
  // Deactivated: dropped 2 h later
  d.handle(wrap({ deactivated: { rid: 'R3' } }));
  assert.equal(d.lookup(['C37604@2026-11-12'])['C37604@2026-11-12'].done, 1);
  now += 3 * 3600_000;
  d.prune('2026-11-12');
  assert.deepEqual(d.lookup(['C37604@2026-11-12']), {});
});
