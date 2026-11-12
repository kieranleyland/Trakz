// Diagnostic: read Darwin Push Port messages from the Rail Data Marketplace (Kafka) for a while
// and print what they look like. Credentials come from environment variables (GitHub secrets).
import { Kafka, logLevel } from 'kafkajs';

const seconds = Number(process.argv[2] || 120);
const env = (k) => {
  const v = (process.env[k] || '').trim();
  if (!v) { console.error(`missing ${k}`); process.exit(1); }
  return v;
};
const kafka = new Kafka({
  clientId: 'trakz-probe',
  brokers: env('DARWIN_KAFKA_BROKERS').split(',').map((s) => s.trim()),
  ssl: true,
  sasl: { mechanism: (process.env.DARWIN_KAFKA_SASL || 'plain').toLowerCase(), username: env('DARWIN_KAFKA_USERNAME'), password: env('DARWIN_KAFKA_PASSWORD') },
  logLevel: logLevel.WARN,
  connectionTimeout: 15_000,
});
const consumer = kafka.consumer({ groupId: env('DARWIN_KAFKA_GROUP') });
const stats = { messages: 0, bytes: 0, kinds: {} };
const samples = {};

function kindOf(text) {
  const t = text.trimStart();
  if (t.startsWith('{') || t.startsWith('[')) {
    try {
      const o = JSON.parse(t);
      const flat = (x, d = 0) => (x && typeof x === 'object' && d < 3 ? Object.keys(x).slice(0, 6).map((k) => `${k}${typeof x[k] === 'object' ? `{${flat(x[k], d + 1)}}` : ''}`).join(',') : '');
      return `json:${flat(o)}`.slice(0, 160);
    } catch { return 'json?'; }
  }
  if (t.startsWith('<')) return `xml:${(t.match(/<([A-Za-z:]+)[\s>]/g) || []).slice(0, 4).join('')}`.slice(0, 120);
  return 'binary/other';
}

await consumer.connect();
await consumer.subscribe({ topic: env('DARWIN_KAFKA_TOPIC'), fromBeginning: false });
console.log(`connected; reading for ${seconds}s`);
const stop = setTimeout(async () => {
  await consumer.disconnect();
  console.log('stats', JSON.stringify({ messages: stats.messages, kb: Math.round(stats.bytes / 1024) }));
  for (const [k, n] of Object.entries(stats.kinds).sort((a, b) => b[1] - a[1]).slice(0, 15)) console.log(`  ${n}\t${k}`);
  for (const [k, s] of Object.entries(samples)) console.log(`--- sample (${k}):\n${s}`);
  process.exit(0);
}, seconds * 1000);
await consumer.run({
  eachMessage: async ({ message }) => {
    const text = message.value?.toString('utf8') || '';
    stats.messages++;
    stats.bytes += text.length;
    const k = kindOf(text);
    stats.kinds[k] = (stats.kinds[k] || 0) + 1;
    // Keep a few samples, preferring ones that mention train status / cancellations
    const tag = /"?TS"?|<(ns\d+:)?TS/.test(text) ? 'TS' : k.slice(0, 40);
    if (!samples[tag] || (/can|plat/i.test(text) && samples[tag].length < 500)) samples[tag] = text.slice(0, 2500);
  },
});
void stop;
