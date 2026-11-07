// Diagnostic: subscribe to a Network Rail topic for a while and print message-type counts
// plus one sample body per type. Usage: node scripts/probe-feed.js /topic/TRAIN_MVT_ALL_TOC 60
import net from 'node:net';
import { Duplex } from 'node:stream';
import { runStomp } from '../src/stomp-lite.js';

const topic = process.argv[2] || '/topic/TRAIN_MVT_ALL_TOC';
const seconds = Number(process.argv[3] || 60);
const counts = {};
const samples = {};
const tocs = {};
const sock = net.connect(61618, 'publicdatafeeds.networkrail.co.uk');
await new Promise((r, j) => { sock.once('connect', r); sock.once('error', j); });
const ac = new AbortController();
setTimeout(() => ac.abort(), seconds * 1000);
try {
  await runStomp(Duplex.toWeb(sock), {
    login: process.env.NR_USERNAME,
    passcode: process.env.NR_PASSWORD,
    destination: topic,
    clientId: `trakz-probe-${Date.now()}`,
    signal: ac.signal,
    onConnected: () => console.log(`connected, listening to ${topic} for ${seconds}s`),
    onMessage: (body) => {
      for (const m of JSON.parse(body)) {
        const type = m.header?.msg_type ?? Object.keys(m)[0];
        counts[type] = (counts[type] || 0) + 1;
        if (m.body?.toc_id) tocs[m.body.toc_id] = (tocs[m.body.toc_id] || 0) + 1;
        if (!samples[type]) samples[type] = m;
      }
    },
  });
} catch (e) {
  console.log('ended:', e.message);
}
sock.destroy();
console.log('counts', JSON.stringify(counts));
console.log('toc_ids', JSON.stringify(tocs));
for (const [t, s] of Object.entries(samples)) console.log(`sample ${t}:`, JSON.stringify(s));
process.exit(0);
