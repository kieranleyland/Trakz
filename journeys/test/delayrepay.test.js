import test from 'node:test';
import assert from 'node:assert/strict';
import { delayRepay } from '../public/js/delayrepay.js';

test('Delay Repay bands from the operators\' own terms', () => {
  assert.equal(delayRepay('GW', 14), null);
  assert.equal(delayRepay('GW', 32).pays, '50% of a single or 25% of a return');
  assert.equal(delayRepay('VT', 125).pays, '100% of a single or 100% of a return');
  assert.equal(delayRepay('HT', 20), null); // Hull Trains starts at 30 minutes
  assert.equal(delayRepay('LD', 75).pays, '100% of a single or 50% of a return');
  assert.equal(delayRepay('GC', 130).pays, '75% of a single or 37.5% of a return');
  assert.equal(delayRepay('SE', 20).pays, '25% of a single or 12.5% of a return');
  assert.equal(delayRepay('GR', 20), null); // LNER: from 30 minutes
  assert.equal(delayRepay('XC', 45).pays, '50% of a single or 25% of a return');
  assert.equal(delayRepay('ME', 40).pays, ''); // threshold only
  assert.equal(delayRepay('ZZ', 40), undefined); // unknown: nothing assumed
});
