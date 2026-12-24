import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LearnedStore } from '../cloudflare/feed-worker/src/learned-store.js';
import { BerthLearner } from '../src/learner.js';

/** Durable Object storage, counting rows written; `down` refuses everything (over the daily allowance). */
function storage() {
  const m = new Map();
  const st = {
    m, written: 0, down: false,
    ok() { if (st.down) throw new Error('Exceeded allowed rows read or written'); },
    async list({ prefix }) { st.ok(); return new Map([...m].filter(([k]) => k.startsWith(prefix)).map(([k, v]) => [k, structuredClone(v)])); },
    async put(o) { st.ok(); for (const [k, v] of Object.entries(o)) { m.set(k, structuredClone(v)); st.written++; } },
    async delete(ks) { st.ok(); for (const k of ks) m.delete(k); st.written += ks.length; },
  };
  return st;
}
const rows = (n) => Array.from({ length: n }, (_, i) => [`AA:${i}`, 51 + i / 1e5, -1, 5, 'X – Y']);
const start = async (st, older) => { const l = new BerthLearner(); const s = new LearnedStore(st, l, older); await s.load(); return { l, s }; };
const teach = (l, key) => l.learn({ lat: 51, lon: -1, name: 'A', ts: 0 }, { lat: 51.05, lon: -1, name: 'B', ts: 300_000 }, [[key, 150_000]]);

test('positions saved one row each move over once, in about ten rows, and survive a restart', async () => {
  const st = storage();
  const a = await start(st, () => rows(18_064));
  assert.equal(a.l.size, 18_064);
  assert.equal(await a.s.save(), 10);
  assert.equal(st.written, 10);
  assert.equal(await a.s.save(), 0); // nothing new: nothing written
  const b = await start(st, () => assert.fail('the old table is not read again'));
  assert.deepEqual(b.l.all(), rows(18_064));
});

test('a day of saves every 15 minutes stays under 1,000 rows', async () => {
  const st = storage();
  const { l, s } = await start(st, () => rows(18_064));
  for (let i = 0; i < 96; i++) { teach(l, `BB:${i}`); await s.save(); }
  assert.ok(st.written < 1000, String(st.written));
});

test('a forgotten position stays forgotten', async () => {
  const st = storage();
  const { l, s } = await start(st, () => rows(2001));
  await s.save();
  l.forget('AA:3');
  await s.save();
  assert.deepEqual([...st.m.keys()], ['learn:0']);
  assert.equal((await start(st)).l.get('AA:3'), null);
});

test('storage refused at the start or when saving: nothing saved is lost or overwritten', async () => {
  const st = storage();
  await (await start(st, () => rows(100))).s.save();
  st.down = true;
  const l = new BerthLearner();
  const s = new LearnedStore(st, l);
  await assert.rejects(s.load());
  teach(l, 'BB:1');
  await assert.rejects(s.save());
  st.down = false;
  assert.equal(await s.save(), 1);
  assert.equal((await start(st)).l.size, 101);
  teach(l, 'BB:2');
  st.down = true;
  await assert.rejects(s.save());
  st.down = false;
  assert.equal(await s.save(), 1); // tried again although nothing changed since
  assert.equal((await start(st)).l.size, 102);
});
