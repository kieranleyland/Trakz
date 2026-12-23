import test from 'node:test';
import assert from 'node:assert/strict';
import { bikeRule, bikeLines, bankHoliday } from '../journeys/public/js/bikes.js';

const at = (d, t) => Date.parse(`${d}T${t}:00Z`);
const run = (d, ...rows) => rows.map(([crs, a, b]) => ({ crs, arrW: a ? at(d, a) : null, depW: b ? at(d, b) : null }));
const WED = '2026-12-16';
const SAT = '2026-12-19';

test('bank holidays, with the days given instead of a weekend', () => {
  for (const d of ['2026-12-25', '2026-12-28', '2027-01-01', '2027-03-26', '2027-03-29', '2027-05-03', '2027-05-31', '2027-08-30', '2027-12-27', '2027-12-28', '2022-12-26', '2022-12-27']) assert.equal(bankHoliday(at(d, '12:00')), true, d);
  for (const d of ['2026-12-23', '2026-12-24', '2026-12-29', '2027-03-28', '2027-05-10']) assert.equal(bankHoliday(at(d, '12:00')), false, d);
});
test('Greater Anglia out of Liverpool Street 16:30 to 18:30', () => {
  const t = (d, h) => bikeRule('LE', run(d, ['LST', null, h], ['SRA', '18:37', '18:38'], ['CMF', '19:05', null]), 'LST', 'CMF');
  assert.equal(t(WED, '16:30').no, true);
  assert.equal(t(WED, '18:30').no, true);
  assert.equal(t(WED, '18:31').no, false);
  assert.equal(t(WED, '16:29').no, false);
  assert.equal(t(SAT, '17:30').no, false);
  assert.equal(t('2026-12-28', '17:30').no, false);
});
test('Greater Anglia into London, and the Norwich Intercity', () => {
  const am = run(WED, ['CMF', null, '07:40'], ['LST', '08:20', null]);
  assert.equal(bikeRule('LE', am, 'CMF', 'LST').no, true);
  // Out of London in the morning is fine
  assert.equal(bikeRule('LE', run(WED, ['LST', null, '08:00'], ['SRA', '08:07', '08:08'], ['CMF', '08:35', null]), 'LST', 'CMF').no, false);
  const ic = bikeRule('LE', run(WED, ['LST', null, '17:30'], ['NRW', '19:20', null]), 'LST', 'NRW');
  assert.equal(ic.no, false);
  assert.equal(ic.need, true);
});
test('Thameslink: into and out of central London, and Bedford to Luton Airport Parkway', () => {
  const c = run(WED, ['BDM', null, '07:00'], ['LTN', '07:25', '07:26'], ['STP', '07:55', '07:56'], ['BFR', '08:05', '08:06'], ['BTN', '09:20', null]);
  assert.equal(bikeRule('TL', c, 'BDM', 'STP').no, true);
  assert.equal(bikeRule('TL', c, 'BDM', 'LTN').no, false);
  assert.equal(bikeRule('TL', c, 'BFR', 'BTN').no, false);
});
test('Southeastern: only between London and the places named', () => {
  const c = run(WED, ['CHX', null, '17:00'], ['TON', '17:45', '17:46'], ['TBW', '17:55', '17:56'], ['HGS', '18:40', null]);
  assert.equal(bikeRule('SE', c, 'CHX', 'HGS').no, true);
  assert.equal(bikeRule('SE', c, 'TBW', 'HGS').no, false);
});
test('GWR in the peak: only with a reservation', () => {
  assert.equal(bikeRule('GW', run(WED, ['PAD', null, '17:00'], ['RDG', '17:25', null]), 'PAD', 'RDG').need, true);
  assert.equal(bikeRule('GW', run(WED, ['PAD', null, '13:00'], ['RDG', '13:25', null]), 'PAD', 'RDG').need, false);
});
test('Elizabeth line: out of Paddington to the west', () => {
  const t = (h) => bikeRule('XR', run(WED, ['PAD', null, h], ['EAL', '20:00', '20:01'], ['RDG', '20:40', null]), 'PAD', 'RDG').no;
  assert.equal(t('08:30'), false);
  assert.equal(t('17:00'), true);
  assert.equal(t('19:30'), false);
  assert.equal(bikeRule('XR', run(WED, ['RDG', null, '07:20'], ['PAD', '08:10', null]), 'RDG', 'PAD').no, true);
});
test('ScotRail routes with reservations, and an operator we know nothing about', () => {
  assert.equal(bikeRule('SR', run(WED, ['GLQ', null, '08:21'], ['OBN', '11:27', null]), 'GLQ', 'OBN').need, true);
  assert.equal(bikeRule('SR', run(WED, ['GLC', null, '08:21'], ['AYR', '09:15', null]), 'GLC', 'AYR').need, false);
  assert.equal(bikeRule('ZZ', [], 'A', 'B'), null);
});
test('Heathrow Express, Gatwick Express, the Sleeper and replacement buses', () => {
  const hx = (h) => bikeRule('HX', run(WED, ['PAD', null, h], ['HXX', '20:00', null]), 'PAD', 'HXX').no;
  assert.equal(hx('16:40'), true);
  assert.equal(hx('08:00'), false);
  assert.equal(bikeRule('HX', run(WED, ['HWV', null, '07:50'], ['HXX', '07:55', '07:57'], ['PAD', '08:12', null]), 'HWV', 'PAD').no, true);
  assert.equal(bikeRule('GX', run(WED, ['VIC', null, '17:00'], ['GTW', '17:30', null]), 'VIC', 'GTW').no, true);
  assert.equal(bikeRule('CS', run(WED, ['EUS', null, '21:15'], ['INV', '08:40', null]), 'EUS', 'INV').need, true);
  assert.equal(bikeRule('SW', [], 'WAT', 'SAL', true).no, true);
});
test('the words', () => {
  assert.deepEqual(bikeLines({ no: true }, true), [['!', 'Bicycle restrictions apply on this service']]);
  assert.deepEqual(bikeLines({ need: true, spaces: true }), [['!', 'Bicycle reservation required'], ['bike', 'Bicycle spaces']]);
  assert.deepEqual(bikeLines({ spaces: false }, true), [['bike', 'Bicycle spaces']]);
  assert.deepEqual(bikeLines({ spaces: false }), [['bike', 'Bicycles allowed']]);
  assert.deepEqual(bikeLines(null), []);
});
