import { test } from 'node:test';
import assert from 'node:assert/strict';
import { trainDiagram, liveryOf } from '../public/js/trainsvg.js';

const count = (s, re) => (s.match(re) || []).length;

test('one body per coach, unit numbers, cabs at the ends of every unit', () => {
  const svg = trainDiagram({ units: [{ label: '387101', cars: 4 }, { label: '387104', cars: 4 }], coaches: Array.from({ length: 8 }, () => ({})), op: 'GN' });
  assert.equal(count(svg, /stroke="rgba\(0,0,0,.35\)"/g), 8); // coach bodies
  assert.ok(svg.includes('>387101<') && svg.includes('>387104<'));
  assert.equal(count(svg, /fill="#1F2937" opacity=".9"/g), 4); // windscreens: 2 units x 2 cabs
  assert.ok(svg.includes('aria-label="8 coaches: units 387101 + 387104"'));
});

test('first class, loading and toilets from the live formation', () => {
  const svg = trainDiagram({ units: [], coaches: [{ no: '1', first: true, load: 90 }, { no: '2', load: 20, wc: 'Accessible' }], op: 'XR' });
  assert.ok(svg.includes('#F2C230')); // first-class band
  assert.ok(svg.includes('#EF4444') && svg.includes('#10B981')); // busy and quiet
  assert.ok(svg.includes('♿'));
  assert.equal(count(svg, /fill="#1F2937" opacity=".9"/g), 2); // one unit: cabs at both ends only
});

test('units that do not add up are ignored; unknown operator gets a neutral livery', () => {
  const svg = trainDiagram({ units: [{ label: 'X', cars: 3 }], coaches: [{}, {}], op: '??' });
  assert.ok(!svg.includes('>X<'));
  assert.deepEqual(liveryOf('??'), ['#E5E7EB', '#6B7280']);
  assert.equal(trainDiagram({ units: [], coaches: [], op: 'GN' }), '');
});
