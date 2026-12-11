// Darwin service: consumes the Darwin Push Port from the Rail Data Marketplace (Kafka) and answers
// questions about current forecasts over HTTP (port 8080), for the Trakz site.
//   GET /health                -> connection state and counters
//   GET /svc?keys=uid@date,... -> per-stop forecasts (see DarwinState.lookup)
import http from 'node:http';
import { Kafka, logLevel } from 'kafkajs';
import { DarwinState } from './darwin-state.mjs';

const state = new DarwinState();
const conn = { connected: false, lastError: null, since: null };
const ukToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/London' }).format(new Date());
setInterval(() => state.prune(ukToday()), 10 * 60_000);

function required(k) {
  const v = (process.env[k] || '').trim();
  if (!v) throw new Error(`${k} is not set`);
  return v;
}

async function consume() {
  const kafka = new Kafka({
    clientId: 'trakz-darwin',
    brokers: required('DARWIN_KAFKA_BROKERS').split(',').map((s) => s.trim()),
    ssl: true,
    sasl: { mechanism: (process.env.DARWIN_KAFKA_SASL || 'plain').toLowerCase(), username: required('DARWIN_KAFKA_USERNAME'), password: required('DARWIN_KAFKA_PASSWORD') },
    logLevel: logLevel.WARN,
    connectionTimeout: 20_000,
    retry: { retries: 1_000_000, initialRetryTime: 1_000, maxRetryTime: 60_000 },
  });
  const consumer = kafka.consumer({ groupId: required('DARWIN_KAFKA_GROUP') });
  consumer.on(consumer.events.CONNECT, () => { conn.connected = true; conn.since = Date.now(); });
  consumer.on(consumer.events.DISCONNECT, () => { conn.connected = false; });
  consumer.on(consumer.events.CRASH, (e) => { conn.connected = false; conn.lastError = e.payload?.error?.message || 'crash'; });
  await consumer.connect();
  // Resume from the group's position: after a restart, the updates missed in between are replayed
  await consumer.subscribe({ topic: required('DARWIN_KAFKA_TOPIC'), fromBeginning: false });
  await consumer.run({
    partitionsConsumedConcurrently: 1,
    eachMessage: async ({ message }) => { if (message.value) state.handle(message.value.toString('utf8')); },
  });
}

function start() {
  consume().catch((err) => {
    conn.connected = false;
    conn.lastError = err.message;
    console.error('[darwin]', err.message);
    setTimeout(start, 30_000);
  });
}
start();

const API_KEY = (process.env.TRAKZ_API_KEY || '').trim();

http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  const json = (o, code = 200) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
  if (url.pathname === '/ping') return json({ ok: true });
  // When reachable from the internet (own server), only Trakz (holding the key) may ask
  if (API_KEY && req.headers['x-trakz-key'] !== API_KEY) return json({ error: 'forbidden' }, 403);
  if (url.pathname === '/health' || url.pathname === '/') {
    return json({ ...conn, services: state.services.size, ...state.stats, memoryMb: Math.round(process.memoryUsage().rss / 1e6) });
  }
  if (url.pathname === '/svc') {
    const keys = (url.searchParams.get('keys') || '').split(',').filter(Boolean).slice(0, 600);
    return json(state.lookup(keys));
  }
  json({ error: 'not found' }, 404);
}).listen(8080, () => console.log('[darwin] listening on 8080'));
