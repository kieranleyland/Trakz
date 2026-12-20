import test from 'node:test';
import assert from 'node:assert/strict';
import { trustReason } from '../public/js/reasons.js';

test('TRUST cancellation codes turn into Network Rail wording', () => {
  assert.equal(trustReason('TG'), 'Driver');
  assert.equal(trustReason(' xa '), 'Trespass');
  assert.equal(trustReason('Q9'), null); // unknown: no reason rather than a guess
  assert.equal(trustReason(null), null);
});

import { shortReason } from '../public/js/ldb.js';
test('Darwin reasons are cut to the cause', () => {
  assert.equal(shortReason('This train has been cancelled because of a shortage of train crew'), 'Shortage of train crew');
  assert.equal(shortReason('This train has been delayed by a points failure between Ely and Cambridge.'), 'Points failure between Ely and Cambridge');
  assert.equal(shortReason('This service is delayed because of an earlier signalling problem'), 'Earlier signalling problem');
  assert.equal(shortReason('Urgent repairs to the track'), 'Urgent repairs to the track');
  assert.equal(shortReason(null), '');
});

import { tfwUnitFacts, coachLayout, avantiLetters } from '../public/js/fleet.js';
test('operator coach plans', () => {
  assert.deepEqual(tfwUnitFacts('756/1', 4).map(([k]) => k), ['access', 'atoilet', 'bike']);
  assert.equal(tfwUnitFacts('398', 3).find(([k]) => k === 'toilet')[1], 'No toilets on board');
  assert.deepEqual(tfwUnitFacts('999', 3), []);
  assert.deepEqual(coachLayout('GW', '800/3', 9, 'L'), ['first', 'access', 'atoilet']);
  assert.deepEqual(coachLayout('VT', '390', 11, 'K'), ['first', 'access']);
  assert.equal(avantiLetters('', 7).join(''), 'ABCDEHJ');
});
test('Chiltern Explorer plan', () => {
  assert.deepEqual(coachLayout('CH', '68', 5, 'E'), ['first', 'access', 'atoilet']);
  assert.deepEqual(coachLayout('CH', '168', 5, 'E'), []);
});
import { gcLetters } from '../public/js/fleet.js';
test('Grand Central Adelante plan', () => {
  assert.equal(gcLetters('180', 5).join(''), 'BCDEF');
  assert.equal(gcLetters('221', 5).join(''), 'EDCBA');
  assert.deepEqual(gcLetters('158', 2), []);
  assert.deepEqual(coachLayout('GC', '180', 10, 'K'), ['access', 'atoilet']);
});
import { htLetters } from '../public/js/fleet.js';
test('Hull Trains plan', () => {
  assert.equal(htLetters(10).join(''), 'ABCDEGHJKL');
  assert.deepEqual(coachLayout('HT', '', 5, 'E'), ['first', 'access', 'atoilet']);
});
test('Lumo plan', () => {
  assert.deepEqual(coachLayout('LD', '', 5, 'A'), ['access', 'atoilet']);
});
test('Lumo West Coast plan', () => {
  assert.deepEqual(coachLayout('LD', '', 6, 'G'), ['access', 'atoilet']);
});
import { ga755 } from '../public/js/fleet.js';
test('Greater Anglia 755', () => {
  assert.deepEqual(ga755('755/3', 3).middle, ['access', 'atoilet']);
  assert.equal(ga755('755/4', 4).middle, null);
  assert.equal(ga755('745', 12), null);
});
test('Greater Anglia 745 plan', () => {
  assert.deepEqual(coachLayout('LE', '745/1', 12, 'C'), ['buffet', 'access', 'atoilet']);
  assert.deepEqual(coachLayout('LE', '745/0', 12, 'M'), ['quiet']);
  assert.deepEqual(coachLayout('LE', '720/5', 10, 'C'), []);
  assert.deepEqual(coachLayout('GW', '800/3', 9, 'L'), ['first', 'access', 'atoilet']);
});
test('Greater Anglia 720', () => {
  assert.equal(ga755('720/5', 5).words.length, 4);
  assert.equal(ga755('720/5', 10), null);
});
import { unitPlan } from '../public/js/fleet.js';
test('SWR unit plans', () => {
  assert.deepEqual(unitPlan('SW', '450', 4).pos, { 0: ['first'], 3: ['first'] });
  assert.deepEqual(Object.keys(unitPlan('SW', '701/1', 10).pos), ['2', '7']);
  // A 444 has no 4-coach plan, but SWR's page gives air conditioning, toilets and bikes for any 444
  assert.deepEqual(unitPlan('SW', '444', 4).pos, {});
  assert.deepEqual(unitPlan('SW', '444', 5).unit.map(([k]) => k), ['toilet', 'bike']);
  assert.deepEqual(unitPlan('SW', '159', 3).cls, { 1: 'S' });
});
test('TPE plans', () => {
  assert.deepEqual(coachLayout('TP', '', 3, 'C'), ['first', 'access', 'atoilet']);
  assert.deepEqual(coachLayout('TP', '185', 6, 'E'), ['bike']);
  assert.deepEqual(coachLayout('TP', '802', 5, 'D'), ['bike']);
  assert.deepEqual(coachLayout('TP', '397', 5, 'A'), ['bike']);
  assert.deepEqual(coachLayout('TP', '', 5, 'E'), []);
});
test('CrossCountry unit plans', () => {
  assert.deepEqual(Object.keys(unitPlan('XC', '221/1', 5).pos), ['0', '4']);
  assert.deepEqual(Object.keys(unitPlan('XC', '220/1', 4).pos), ['0', '3']);
  assert.equal(unitPlan('XC', '170/6', 3).pos[1], undefined);
  assert.equal(unitPlan('SW', '220', 4), null);
});
test('Unit features, no guessed positions', () => {
  assert.deepEqual(unitPlan('SW', '450', 4).every, [['power', 'Plug sockets'], ['ac', 'Air conditioning'], ['wifi', 'Free Wi-Fi']]);
  assert.deepEqual(unitPlan('VT', '805/0', 5).every.map(([k]) => k), ['power', 'usb', 'wifi']);
  assert.deepEqual(unitPlan('SW', '701/1', 10).unit.map(([, t]) => t), ['Accessible toilets', '6 bike spaces']);
  assert.deepEqual(unitPlan('GW', '165/1', 3).every, [['wifi', 'Free Wi-Fi']]);
  assert.equal(unitPlan('GW', '230', 3), null);
});
test('West Midlands Trains accessibility', () => {
  assert.deepEqual(unitPlan('LM', '730/2', 5).pos, { 1: ['toilet'], 2: ['access', 'atoilet'], 3: ['toilet'] });
  assert.equal(unitPlan('LM', '730/1', 5), null);
  assert.deepEqual(unitPlan('LM', '323', 3).pos, { 1: ['access', 'atoilet'] });
  assert.equal(unitPlan('LM', '350/1', 4), null);
});

test('GWR accessibility: only end coaches that match both ways', () => {
  assert.deepEqual(unitPlan('GW', '800/3', 9).pos, { 0: ['access', 'atoilet'], 8: ['access', 'atoilet'] });
  assert.deepEqual(unitPlan('GW', '802/0', 5).pos, { 0: ['atoilet'], 4: ['atoilet'] });
  assert.deepEqual(unitPlan('GW', '165/1', 3).pos, {});
});

test('SWR and GTR accessibility: only positions that match both ways', () => {
  assert.deepEqual(unitPlan('SW', '458/5', 5).pos, { 2: ['access', 'atoilet'] });
  assert.deepEqual(unitPlan('SW', '455/8', 4).pos, { 0: ['access'], 3: ['access'] });
  assert.deepEqual(unitPlan('SW', '450/0', 4).pos, { 0: ['first'], 3: ['first'] });
  assert.deepEqual(unitPlan('TL', '700/1', 12).pos, { 5: ['access'], 6: ['access'] });
  assert.deepEqual(unitPlan('SN', '377/1', 3).pos, { 1: ['access', 'atoilet'] });
  assert.equal(unitPlan('SN', '377/4', 4), null);
  assert.equal(unitPlan('GN', '717/0', 6), null);
});

test('Merseyrail accessibility', () => {
  assert.deepEqual(unitPlan('ME', '777/0', 4).pos, { 1: ['access'], 2: ['access'] });
});

test('Northern accessibility', () => {
  assert.deepEqual(unitPlan('NT', '323/2', 3).pos, { 1: ['access', 'atoilet'] });
  assert.equal(unitPlan('NT', '195/1', 3), null);
});
