// Diagnostic: how GB signals are tagged in OpenStreetMap.
import { fetchSignalsRaw, classify } from '../src/signals.js';

const els = await fetchSignalsRaw();
console.log('signals:', els.length);
const keys = {}, vals = {}, types = {};
let withRef = 0;
for (const e of els) {
  const t = e.tags || {};
  if (t.ref) withRef++;
  types[classify(t)] = (types[classify(t)] || 0) + 1;
  for (const [k, v] of Object.entries(t)) {
    keys[k] = (keys[k] || 0) + 1;
    if (/^railway:signal:[a-z_]+$/.test(k) || k === 'railway:signal:main:form') vals[`${k}=${v}`] = (vals[`${k}=${v}`] || 0) + 1;
  }
}
const top = (o, n) => Object.entries(o).sort((a, b) => b[1] - a[1]).slice(0, n).map(([k, v]) => `  ${v}\t${k}`).join('\n');
console.log('with ref:', withRef);
console.log('types:', JSON.stringify(types));
console.log('keys:\n' + top(keys, 30));
console.log('values:\n' + top(vals, 45));
console.log('refs sample:', els.filter((e) => e.tags?.ref).slice(0, 25).map((e) => e.tags.ref).join(' '));
