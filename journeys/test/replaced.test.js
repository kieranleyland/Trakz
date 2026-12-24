import { test } from 'node:test';
import assert from 'node:assert/strict';
import { withoutReplaced } from '../public/js/timetable.js';

const M = 60_000;
const x = (uid, flags, dep, dest = 'Guildford', atoc = 'SW') => ({ uid, flags, atoc, origin: 'London Waterloo', dest, depW: dep === null ? null : dep * M, arrW: dep === null ? 540 * M : null });
const left = (...calls) => withoutReplaced(calls).map((c) => c.uid).join(' ');

test('a withdrawn train with a new one in its place is not listed', () => {
  assert.equal(left(x('old', 'C', 540), x('new', 'N', 543)), 'new');
  assert.equal(left(x('old', 'C', null), { ...x('new', 'N', null), arrW: 545 * M }), 'new');
});
test('a withdrawn train stays without a new train by the same operator to the same place around then', () => {
  assert.equal(left(x('old', 'C', 540)), 'old');
  assert.equal(left(x('old', 'C', 540), x('bus', 'BN', 543)), 'old bus');
  assert.equal(left(x('old', 'C', 540), x('usual', '', 543)), 'old usual');
  assert.equal(left(x('old', 'C', 540), x('late', 'N', 560)), 'old late');
  assert.equal(left(x('old', 'C', 540), x('else', 'N', 540, 'Woking')), 'old else');
  assert.equal(left(x('old', 'C', 540), x('other', 'N', 540, 'Guildford', 'GW')), 'old other');
});
