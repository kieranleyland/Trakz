import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TrustHistory } from '../src/trusthist.js';

/** Storage double that counts rows written (puts and deletes), like the DO billing. */
function store() {
  const m = new Map();
  const s = {
    m,
    writes: 0,
    async get(k) {
      if (Array.isArray(k)) return new Map(k.filter((x) => m.has(x)).map((x) => [x, structuredClone(m.get(x))]));
      return structuredClone(m.get(k));
    },
    async put(k, v) {
      const e = typeof k === 'string' ? { [k]: v } : k;
      for (const [a, b] of Object.entries(e)) { m.set(a, structuredClone(b)); s.writes++; }
    },
    async delete(k) {
      for (const a of [].concat(k)) { m.delete(a); s.writes++; }
    },
  };
  return s;
}

test('trust history: few writes for a day of trains, readable after a restart', async () => {
  let t = Date.parse('2026-12-16T20:00:00Z');
  const now = () => t;
  const st = store();
  const h = new TrustHistory(st, { now });
  for (let i = 0; i < 20000; i++) {
    h.add(`U${i}@2026-12-16`, { v: i, seen: { 1: { d: 1 } } });
    if (i % 500 === 499) { await h.flush(); t += 15 * 60_000; t = Math.min(t, Date.parse('2026-12-16T23:00:00Z')); }
  }
  await h.flush();
  assert.ok(st.writes < 400, `writes ${st.writes}`);
  h.add('X@2025-01-01', { v: 1 }); // outside the kept days
  assert.equal(h.pending.size, 0);

  const h2 = new TrustHistory(st, { now });
  assert.equal(await h2.restore(), 20000);
  const got = await h2.lookup(['U5@2026-12-16', 'U19999@2026-12-16', 'nope@2026-12-16']);
  assert.equal(got['U5@2026-12-16'].v, 5);
  assert.equal(got['U19999@2026-12-16'].v, 19999);
  assert.equal(got['nope@2026-12-16'], undefined);

  // Three days later the day is dropped
  t += 3 * 86_400_000;
  h2.add('N@' + new Date(t).toISOString().slice(0, 10), { v: 0 });
  await h2.flush();
  assert.equal(h2.index.size, 1);
  assert.ok(![...st.m.keys()].some((k) => k.includes('2026-12-16')));
});

test('trust history: a refused write keeps trains waiting', async () => {
  const st = store();
  const now = () => Date.parse('2026-12-16T12:00:00Z');
  const h = new TrustHistory(st, { now });
  h.add('A@2026-12-16', { v: 3 });
  const put = st.put;
  st.put = async () => { throw new Error('Exceeded allowed rows written'); };
  await assert.rejects(h.flush());
  assert.equal(h.pending.size, 1);
  assert.equal((await h.lookup(['A@2026-12-16']))['A@2026-12-16'].v, 3);
  st.put = put;
  assert.equal(await h.flush(), 1);
  assert.equal(h.pending.size, 0);
});
