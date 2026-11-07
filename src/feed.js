// Network Rail Open Data STOMP client for the Train Describer feed.
import fs from 'node:fs';
import stompit from 'stompit';
import { config } from './config.js';

export function connectTdFeed({ onMessage, onStatus }) {
  return connectFeed({ topic: config.nr.topic, clientSuffix: 'td', record: config.record, onMessage, onStatus });
}

export function connectTrustFeed({ onMessage, onStatus }) {
  return connectFeed({ topic: config.nr.trustTopic, clientSuffix: 'trust', onMessage, onStatus });
}

// Each topic gets its own connection, so a topic the account isn't subscribed to
// (the broker answers with ERROR and disconnects) can't take the others down.
function connectFeed({ topic, clientSuffix, record, onMessage, onStatus }) {
  const { host, port, username, password } = config.nr;
  const servers = [
    {
      host,
      port,
      connectHeaders: {
        host: '/',
        login: username,
        passcode: password,
        'heart-beat': '15000,15000',
        'client-id': `trakz-${username}-${clientSuffix}`,
      },
    },
  ];
  const manager = new stompit.ConnectFailover(servers, {
    initialReconnectDelay: 1_000,
    maxReconnectDelay: 60_000,
    useExponentialBackOff: true,
    maxReconnects: -1,
    randomize: false,
  });

  manager.on('connecting', (c) => onStatus?.({ state: 'connecting', detail: `${c.serverProperties.remoteAddress.host}:${c.serverProperties.remoteAddress.port}` }));
  manager.on('error', (err) => onStatus?.({ state: 'error', detail: err.message }));

  const recorder = record ? fs.createWriteStream(record, { flags: 'a' }) : null;

  manager.connect((err, client, reconnect) => {
    if (err) {
      onStatus?.({ state: 'error', detail: err.message });
      return;
    }
    onStatus?.({ state: 'connected', detail: topic });
    client.on('error', (e) => {
      onStatus?.({ state: 'reconnecting', detail: e.message });
      reconnect();
    });
    client.subscribe({ destination: topic, ack: 'auto' }, (subErr, message) => {
      if (subErr) {
        onStatus?.({ state: 'error', detail: subErr.message });
        return;
      }
      message.readString('utf-8', (readErr, body) => {
        if (readErr) return;
        try {
          const parsed = JSON.parse(body);
          if (recorder) recorder.write(JSON.stringify({ t: Date.now(), body: parsed }) + '\n');
          onMessage(parsed);
        } catch (e) {
          console.warn('[feed] bad frame:', e.message);
        }
      });
    });
  });

  return { close: () => recorder?.end() };
}

// Replays a recording made with TRAKZ_RECORD (lines of {"t": ms, "body": [...]}).
// Message timestamps are shifted to "now" so staleness logic behaves as if live.
export function replayFile(file, { onMessage, onStatus, speed = 1, loop = true }) {
  const lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  if (!lines.length) throw new Error(`Replay file ${file} is empty`);
  onStatus?.({ state: 'replay', detail: `${file} (${lines.length} frames, ${speed}x)` });
  let stopped = false;
  const run = () => {
    const t0 = lines[0].t;
    const start = Date.now();
    let i = 0;
    const tick = () => {
      if (stopped) return;
      const elapsed = (Date.now() - start) * speed;
      while (i < lines.length && lines[i].t - t0 <= elapsed) {
        const offset = Date.now() - lines[i].t;
        const body = (Array.isArray(lines[i].body) ? lines[i].body : [lines[i].body]).map((w) => {
          const [k, m] = Object.entries(w)[0];
          return { [k]: { ...m, time: String(Number(m.time || lines[i].t) + offset) } };
        });
        onMessage(body);
        i++;
      }
      if (i < lines.length) setTimeout(tick, 100);
      else if (loop) setTimeout(run, 2_000);
    };
    tick();
  };
  run();
  return { close: () => { stopped = true; } };
}
