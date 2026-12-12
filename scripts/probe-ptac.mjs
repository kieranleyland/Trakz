// Structure of the Passenger Train Allocation and Consist messages: tags, operators, coverage.
import tls from 'node:tls';
import { Duplex } from 'node:stream';
import { KafkaLite } from '../src/kafka-lite.js';
const env = (k) => (process.env[`PTAC_KAFKA_${k}`] || '').trim();
const open = (host, port) => new Promise((res, rej) => { const s = tls.connect({ host, port, servername: host }, () => res(Object.assign(Duplex.toWeb(s), { close: () => s.destroy() }))); s.once('error', rej); });
const k = new KafkaLite({ open, brokers: env('BROKERS') || process.env.DARWIN_KAFKA_BROKERS, username: env('USERNAME'), password: env('PASSWORD'), topic: env('TOPIC') });
const parts = await k.init();
let offsets = await k.offsetsAt(-2);
const dec = new TextDecoder();
const tags = new Map(); const vtags = new Map(); const tocs = new Map(); const status = new Map(); const fleets = new Map();
const layouts = new Map(); // fleet -> one unit's vehicles: type/specific/seats
let withAlloc = 0; let n = 0; let multi = null; let sampleVehicle = null; let cores = [];
for (let round = 0; round < 40; round++) {
  const r = await k.poll(offsets, { maxWait: 1000 });
  offsets = r.offsets;
  for (const rec of r.records) {
    n++;
    const x = dec.decode(rec.value);
    const toc = rec.headers.TOC ? dec.decode(rec.headers.TOC) : '?';
    tocs.set(toc, (tocs.get(toc) || 0) + 1);
    for (const m of x.matchAll(/<(\w+)[ >]/g)) tags.set(m[1], (tags.get(m[1]) || 0) + 1);
    status.set(x.match(/<MessageStatus>(\d)/)?.[1], (status.get(x.match(/<MessageStatus>(\d)/)?.[1]) || 0) + 1);
    const allocs = x.split('<Allocation>').length - 1;
    if (allocs) withAlloc++;
    for (const m of x.matchAll(/<FleetId>([^<]*)/g)) fleets.set(m[1], (fleets.get(m[1]) || 0) + 1);
    if (cores.length < 8) cores.push(`${x.match(/<OperationalTrainNumber>(\w+)/)?.[1]} ${x.match(/<Core>(\w+)/)?.[1]} ${x.match(/<StartDate>([\d-]+)/)?.[1]} toc=${toc} allocs=${allocs}`);
    if (!multi && allocs >= 2 && x.length < 60000) multi = x;
    for (const g of x.matchAll(/<ResourceGroup>([\s\S]*?)<\/ResourceGroup>/g)) {
      const fleet = g[1].match(/<FleetId>([^<]*)/)?.[1];
      if (!fleet || layouts.has(fleet)) continue;
      const vs = [...g[1].matchAll(/<Vehicle>([\s\S]*?)<\/Vehicle>/g)].map((m) => ['TypeOfVehicle', 'SpecificType', 'NumberOfSeats', 'ResourcePosition'].map((t) => m[1].match(new RegExp(`<${t}>([^<]*)`))?.[1] ?? '-').join('/'));
      layouts.set(fleet, vs.join(' | '));
    }
    const v = x.match(/<Vehicle>.*?<\/Vehicle>/s)?.[0];
    if (v) { for (const m of v.matchAll(/<(\w+)[ >\/]/g)) vtags.set(m[1], (vtags.get(m[1]) || 0) + 1); if (!sampleVehicle) sampleVehicle = v; }
  }
  if (!r.records.length && r.lag === 0n) break;
}
console.log('messages', n, 'with allocation', withAlloc);
console.log('status', JSON.stringify([...status]));
console.log('TOC header', JSON.stringify([...tocs].sort((a, b) => b[1] - a[1])));
console.log('fleets', JSON.stringify([...fleets].sort((a, b) => b[1] - a[1]).slice(0, 40)));
console.log('tags', JSON.stringify([...tags].sort((a, b) => b[1] - a[1])));
console.log('vehicle tags', JSON.stringify([...vtags]));
console.log('cores', cores.join('\n'));
console.log('sample vehicle', sampleVehicle);
for (const [f, v] of [...layouts].sort()) console.log('layout', f, v);
if (multi) {
  // Skeleton of a multi-allocation message: drop vehicles after the first per group
  console.log('multi', multi.replace(/^.*?<OperationalTrainNumberIdentifier>/s, '<OperationalTrainNumberIdentifier>').replace(/(<\/Vehicle>)(<Vehicle>.*?<\/Vehicle>)+/gs, '$1[...]').slice(0, 7000));
}
await k.close();
