import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clean, KEYS } from '../../functions/api/profile/[[path]].js';
import { KEYS as CLIENT_KEYS } from '../public/js/profile.js';

test('profile keeps only known settings, each with a time', () => {
  const out = clean({ 'trakz.trips': { v: [1], at: 5 }, 'trakz.watchToken': { v: 'x', at: 6 }, 'trakz.mode': { v: 'dark' } });
  assert.deepEqual(out, { 'trakz.trips': { v: [1], at: 5 } });
});
test('server and site sync the same settings', () => assert.deepEqual(KEYS, CLIENT_KEYS));
