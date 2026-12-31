import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tripState, tripEvents, liveFromBoard, legStatus } from '../public/js/alertcore.js';
import { vapid, sendPush, subId } from '../../functions/_push.js';

const M = 60_000;
const day = Date.UTC(2026, 11, 14);
const at = (h, m) => day + (h * 60 + m) * M;
const hhmm = (w) => new Date(w).toISOString().slice(11, 16);
const leg = (from, to, d, a, hc, dest) => ({ from, to, dep: { key: hc, hc, dest, depW: d, plat: '1' }, arr: { arrW: a, plat: '2' } });
const trip = { key: 'k', depW: at(14, 0), arrW: at(15, 40), legs: [leg('CBG', 'ELY', at(14, 0), at(14, 20), '2K10', 'Kings Lynn'), leg('ELY', 'NRW', at(14, 30), at(15, 40), '1N20', 'Norwich')] };
const name = (c) => ({ CBG: 'Cambridge', ELY: 'Ely', NRW: 'Norwich' })[c] || c;

test('a late first train makes the change impossible, and says so', () => {
  const board = [{ id: 'a', std: '14:00', etd: '14:15', d: 'Kings Lynn', dc: ['ELY'], plat: '1', cp: [['ELY', 'Ely', '14:20', '14:35', null, false]] }];
  const lives = trip.legs.map((l, k) => legStatus(l, k === 0 ? liveFromBoard(board, l) : null));
  const st = tripState(trip, lives, at(14, 5), 5 * M);
  assert.ok(st.missed.has(1));
  assert.equal(st.broken, true);
  const ev = tripEvents(trip, st, at(14, 5), name);
  assert.ok(ev.some(([id, , title]) => id === 'd0' && title === '2K10: departure is delayed by 15 min.'));
  assert.ok(ev.some(([id, , title]) => id === 'm1' && title === "Your connection can't be made"));
  assert.ok(ev.some(([id]) => id === 'go'));
});

test('change reminder five minutes before arriving', () => {
  const lives = trip.legs.map((l) => legStatus(l, null));
  const st = tripState(trip, lives, at(14, 16), 5 * M);
  const ev = tripEvents(trip, st, at(14, 16), name);
  const c = ev.find(([id]) => id === 'c0');
  assert.equal(c[2], 'Change at Ely');
  assert.equal(c[3], 'Arrival at 14:20 on platform 2. Next: 1N20 to Norwich at 14:30 from platform 1, 10 min to change.');
  assert.equal(st.step, '0');
});

test('the whole plan stays on the lock screen for no-signal stretches', () => {
  const lives = trip.legs.map((l) => legStatus(l, null));
  const st = tripState(trip, lives, at(13, 55), 5 * M);
  const plan = tripEvents(trip, st, at(13, 55), name).find(([id]) => id === 'plan');
  assert.equal(plan[2], 'Your journey to Norwich');
  assert.deepEqual(plan[3].split('\n').map((x) => x.replace(/, Pl\. \w+/, '')), ['14:00 Cambridge: 2K10 to Kings Lynn', '14:30 Change at Ely: 1N20 to Norwich', '15:40 Arrive Norwich']);
  assert.equal(tripEvents(trip, tripState(trip, lives, at(13, 40), 5 * M), at(13, 40), name).some(([id]) => id === 'plan'), false);
});

test('push: VAPID key made once, JWT signed for the push service', async () => {
  const store = new Map();
  const kv = { get: async (k) => (store.has(k) ? JSON.parse(store.get(k)) : null), put: async (k, v) => store.set(k, v) };
  const v1 = await vapid(kv);
  const v2 = await vapid(kv);
  assert.equal(v1.publicKey, v2.publicKey);
  let seen;
  const real = globalThis.fetch;
  globalThis.fetch = async (url, init) => { seen = { url, init }; return new Response(null, { status: 201 }); };
  try {
    assert.equal(await sendPush({ endpoint: 'https://push.example/abc' }, v1), 201);
  } finally { globalThis.fetch = real; }
  const auth = seen.init.headers.Authorization;
  const [, jwt, k] = /^vapid t=([^,]+), k=(.+)$/.exec(auth);
  assert.equal(k, v1.publicKey);
  const [h, p, sig] = jwt.split('.');
  const dec = (x) => Buffer.from(x.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
  assert.equal(JSON.parse(dec(p)).aud, 'https://push.example');
  const pub = await crypto.subtle.importKey('raw', dec(v1.publicKey), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
  assert.ok(await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, pub, dec(sig), new TextEncoder().encode(`${h}.${p}`)));
  assert.equal((await subId('https://push.example/abc')).length, 32);
});

test('train notices: toilets out of use and operator notices', async () => {
  const { trainNotices } = await import('../public/js/alertcore.js');
  const s = { fm: [['A', 'S', null, 'Standard', 'NotInService'], ['B', 'S', null, 'Accessible', 'NotInService'], ['C', 'S', null, 'None', null]], aa: ['Catering is not available on this train'] };
  const n = trainNotices(s);
  assert.equal(n[0].text, 'No toilets in use on this train');
  assert.equal(n.at(-1).text, 'Catering is not available on this train');
  const some = trainNotices({ fm: [['A', 'S', null, 'Standard', 'InService'], ['B', 'S', null, 'Accessible', 'NotInService']] });
  assert.deepEqual(some.map((x) => x.text), ['Reduced toilet facilities', 'Accessible toilet out of use']);
  assert.deepEqual(trainNotices({ fm: [['A', 'S', null, 'Standard', 'Unknown']] }), []);
});

test('where to alight is added to the arrival alert, worded as its card, only what is known', async () => {
  const { alightText } = await import('../public/js/alertcore.js');
  assert.equal(alightText('left', 'front'), 'Where to Alight: Front, doors open on the left');
  assert.equal(alightText('right', ''), 'Doors open on the right');
  assert.equal(alightText('', 'middle and rear'), 'Where to Alight: Middle and rear');
  assert.equal(alightText('', ''), '');
  const t = { ...trip, legs: trip.legs.map((l, k) => (k ? l : { ...l, alight: alightText('left', 'front') })) };
  const st = tripState(t, t.legs.map((l) => legStatus(l, null)), at(14, 16), 5 * M);
  const c = tripEvents(t, st, at(14, 16), name).find(([id]) => id === 'c0');
  assert.equal(c[3], 'Arrival at 14:20 on platform 2. Where to Alight: Front, doors open on the left. Next: 1N20 to Norwich at 14:30 from platform 1, 10 min to change.');
});

test('the push worker loads (every file it needs is where it looks)', async () => {
  const { default: worker } = await import('../push-worker/index.js');
  assert.equal(typeof worker.scheduled, 'function');
});
