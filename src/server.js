import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { WebSocketServer } from 'ws';
import { config } from './config.js';
import { loadRefData } from './refdata.js';
import { buildLocationIndex } from './locations.js';
import { Tracker } from './tracker.js';
import { connectTdFeed, replayFile } from './feed.js';

const LEAFLET_DIR = path.join(config.root, 'node_modules', 'leaflet', 'dist');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json',
  '.png': 'image/png',
  '.webmanifest': 'application/manifest+json',
};

async function main() {
  const ref = await loadRefData();
  const locations = buildLocationIndex(ref);
  console.log('[trakz] location index:', locations.stats);
  if (!locations.stats.berths) {
    console.warn('[trakz] No berth locations available - trains will be tracked but cannot be placed on the map.');
  }

  const tracker = new Tracker(locations, { staleMinutes: config.staleMinutes });
  const feedStatus = { state: 'idle', detail: '', since: Date.now() };
  const setStatus = (s) => {
    Object.assign(feedStatus, s, { since: Date.now() });
    console.log(`[feed] ${s.state}${s.detail ? `: ${s.detail}` : ''}`);
  };

  if (config.replay) {
    replayFile(config.replay, { onMessage: (m) => tracker.ingest(m), onStatus: setStatus, speed: config.replaySpeed });
  } else if (config.nr.username && config.nr.password) {
    connectTdFeed({ onMessage: (m) => tracker.ingest(m), onStatus: setStatus });
  } else {
    setStatus({ state: 'no-credentials', detail: 'Set NR_USERNAME and NR_PASSWORD in .env (see .env.example)' });
  }

  const status = () => ({ feed: feedStatus, tracker: tracker.summary(), locations: locations.stats, now: Date.now() });

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/api/trains') {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ trains: tracker.snapshot(), status: status() }));
    }
    if (url.pathname === '/api/status') {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify(status()));
    }
    let baseDir = config.publicDir;
    let rel = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname.slice(1));
    if (rel.startsWith('vendor/leaflet/')) {
      baseDir = LEAFLET_DIR;
      rel = rel.slice('vendor/leaflet/'.length);
    }
    const file = path.normalize(path.join(baseDir, rel));
    if (!file.startsWith(baseDir + path.sep)) {
      res.writeHead(403);
      return res.end();
    }
    try {
      const body = await fs.readFile(file);
      res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream' });
      res.end(body);
    } catch {
      res.writeHead(404);
      res.end('Not found');
    }
  });

  const wss = new WebSocketServer({ server, path: '/ws' });
  wss.on('connection', (ws) => {
    ws.send(JSON.stringify({ type: 'snapshot', trains: tracker.snapshot(), status: status() }));
  });

  setInterval(() => {
    tracker.prune();
    const { upserts, removes } = tracker.drain();
    const msg = JSON.stringify({ type: 'delta', upserts, removes, status: status() });
    for (const ws of wss.clients) if (ws.readyState === ws.OPEN) ws.send(msg);
  }, config.broadcastMs);

  server.listen(config.port, () => console.log(`[trakz] http://localhost:${config.port}`));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
