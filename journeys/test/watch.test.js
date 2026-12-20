import { test } from 'node:test';
import assert from 'node:assert/strict';
import { onRequest, slim } from '../../functions/api/watch/[[path]].js';

const kv = () => {
  const m = new Map();
  return { get: async (k, t) => (m.has(k) ? (t === 'json' ? JSON.parse(m.get(k)) : m.get(k)) : null), put: async (k, v) => m.set(k, v), delete: async (k) => m.delete(k), m };
};
const call = async (env, path, body) => (await onRequest({ request: new Request(`https://x/api/watch/${path}`, { method: 'POST', body: JSON.stringify(body) }), env, params: { path: [path] } })).json();

test('a watch links with the code once, then reads the journeys the site sends', async () => {
  const env = { PUSH: kv() };
  const { code, token } = await call(env, 'link', {});
  assert.match(code, /^\d{6}$/);
  await call(env, 'trips', { token, trips: [{ depW: 1, arrW: 2, legs: [{ from: 'RYS', to: 'KGX', fromName: 'Royston', toName: 'London Kings Cross', hc: '2C29', dest: 'London Kings Cross', depW: 1, arrW: 2, plat: '1', secret: 'x' }] }] });
  const paired = await call(env, 'pair', { code });
  assert.equal(paired.token, token);
  assert.equal((await call(env, 'pair', { code })).token, undefined); // used up
  const got = await call(env, 'get', { token: paired.token });
  assert.equal(got.trips[0].legs[0].hc, '2C29');
  assert.equal(got.trips[0].legs[0].secret, undefined);
  assert.equal((await call(env, 'get', { token: 'f'.repeat(40) })).trips.length, 0);
  assert.equal((await call(env, 'get', { token: 'nope' })).error, 'Not linked');
});

test('slim keeps only what the watch shows', () => {
  assert.deepEqual(slim([{ legs: [] }, null]), []);
});
