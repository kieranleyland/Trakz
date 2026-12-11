// Test src/kafka-lite.js against a Rail Data Marketplace Kafka topic and show sample messages.
// Usage: node scripts/probe-kafka-lite.mjs <PREFIX> [hoursBack]   (PREFIX = PTAC or DARWIN: reads <PREFIX>_KAFKA_*)
import tls from 'node:tls';
import { Duplex } from 'node:stream';
import { KafkaLite } from '../src/kafka-lite.js';

const pre = (process.argv[2] || 'PTAC').toUpperCase();
const hours = Number(process.argv[3] || 6);
const env = (k) => (process.env[`${pre}_KAFKA_${k}`] || '').trim();
const brokers = env('BROKERS') || (process.env.DARWIN_KAFKA_BROKERS || '').trim();
for (const k of ['TOPIC', 'USERNAME', 'PASSWORD']) if (!env(k)) { console.log(`${pre}_KAFKA_${k} not set`); process.exit(1); }
console.log(`brokers set: ${Boolean(brokers)}  topic: ${env('TOPIC').replace(/[A-Za-z0-9]{6,}$/, '…')}`);
const open = (host, port) => new Promise((resolve, reject) => {
  const s = tls.connect({ host, port, servername: host }, () => resolve(Object.assign(Duplex.toWeb(s), { close: () => s.destroy() })));
  s.once('error', reject);
});
const k = new KafkaLite({ open, brokers, username: env('USERNAME'), password: env('PASSWORD'), topic: env('TOPIC') });
const t0 = Date.now();
const parts = await k.init();
console.log('partitions', parts.length, 'leaders', JSON.stringify([...k.leaders]), `(${Date.now() - t0} ms)`);
const earliest = await k.offsetsAt(-2);
const latest = await k.offsetsAt(-1);
let offsets = await k.offsetsAt(Date.now() - hours * 3600_000);
for (const p of parts) if (typeof offsets[p] !== 'bigint' || offsets[p] < 0n) offsets[p] = latest[p];
console.log('earliest', JSON.stringify(earliest, (_, v) => (typeof v === 'bigint' ? Number(v) : v)));
console.log('latest  ', JSON.stringify(latest, (_, v) => (typeof v === 'bigint' ? Number(v) : v)));
console.log(`from -${hours}h`, JSON.stringify(offsets, (_, v) => (typeof v === 'bigint' ? Number(v) : v)));
let total = 0; let bytes = 0; let shown = 0; const sizes = [];
for (let round = 0; round < 15; round++) {
  const r = await k.poll(offsets, { maxWait: 1000 });
  offsets = r.offsets;
  total += r.records.length;
  for (const rec of r.records) {
    const v = rec.value ? new TextDecoder().decode(rec.value) : '';
    bytes += v.length; sizes.push(v.length);
    if (shown < 3) {
      shown++;
      console.log(`--- message p${rec.partition} @${rec.offset} ${new Date(rec.timestamp).toISOString()} key=${rec.key ? new TextDecoder().decode(rec.key).slice(0, 80) : null} headers=${Object.keys(rec.headers).join(',')} size=${v.length}`);
      console.log(v.slice(0, 4000));
    }
  }
  console.log(`round ${round}: ${r.records.length} records, lag ${r.lag}`);
  if (!r.records.length && r.lag === 0n) break;
}
console.log(`total ${total} records, ${(bytes / 1e6).toFixed(1)} MB, median ${sizes.sort((a, b) => a - b)[sizes.length >> 1] || 0} chars, ${((Date.now() - t0) / 1000).toFixed(1)} s`);
await k.close();
