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
  console.log('inner update types:');
  for (const [k, n] of Object.entries(inner).sort((a, b) => b[1] - a[1])) console.log(`  ${n}\t${k}`);
  for (const [k, o] of Object.entries(innerSamples)) console.log(`--- ${k}:\n${JSON.stringify(o).slice(0, 3000)}`);
  process.exit(0);
}, seconds * 1000);
const inner = {}; // uR/sR child types
const innerSamples = {};
const want = {
  'TS+et': (o) => JSON.stringify(o).includes('"et"'),
  'TS+plat': (o) => JSON.stringify(o).includes('"plat"'),
  'TS+lateReason': (o) => JSON.stringify(o).includes('LateReason'),
  'schedule+can': (o) => JSON.stringify(o).includes('"can"'),
};
await consumer.run({
  eachMessage: async ({ message }) => {
    const text = message.value?.toString('utf8') || '';
    stats.messages++;
    stats.bytes += text.length;
    const k = kindOf(text);
    stats.kinds[k] = (stats.kinds[k] || 0) + 1;
    let env;
    try { env = JSON.parse(text); } catch { return; }
    let body;
    try { body = typeof env.bytes === 'string' ? JSON.parse(env.bytes) : env; } catch { return; }
    for (const top of ['uR', 'sR']) {
      const u = body[top];
      if (!u) continue;
      for (const [key, val] of Object.entries(u)) {
        if (['updateOrigin', 'requestSource', 'requestID'].includes(key)) continue;
        const items = Array.isArray(val) ? val : [val];
        inner[`${top}.${key}`] = (inner[`${top}.${key}`] || 0) + items.length;
        for (const it of items) {
          const name = `${top}.${key}`;
          if (!innerSamples[name]) innerSamples[name] = it;
          for (const [w, test] of Object.entries(want)) {
            if (w.split('+')[0] === key && !innerSamples[w] && test(it)) innerSamples[w] = it;
          }
        }
      }
    }
    if (!body.uR && !body.sR) inner[`other:${Object.keys(body).join(',')}`] = (inner[`other:${Object.keys(body).join(',')}`] || 0) + 1;
  },
});
void stop;
