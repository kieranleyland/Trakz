import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { WebSocketServer } from 'ws';
import { config } from './config.js';
import { loadRefData } from './refdata.js';
import { buildLocationIndex } from './locations.js';
import { Tracker, compactTrain } from './tracker.js';
import { connectTdFeed, connectTrustFeed, replayFile } from './feed.js';
import { BerthLearner } from './learner.js';
import { TrustBook } from './trust.js';

// Run `npm run build:pages` first: it builds dist/ (vendor libraries, timetable, station list, config.js).
const DIST_DIR = path.join(config.root, 'dist');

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

  const learner = new BerthLearner();
  const learnedFile = path.join(config.dataDir, 'learned-berths-v2.json');
  try {
    learner.load(JSON.parse(await fs.readFile(learnedFile, 'utf8')));
    console.log(`[trakz] loaded ${learner.size} learned berth positions`);
  } catch { /* none yet */ }
  const saveLearned = async () => {
    if (!learner.takeDirty().length) return;
    await fs.mkdir(config.dataDir, { recursive: true });
    await fs.writeFile(learnedFile, JSON.stringify(learner.all()));
  };
  setInterval(() => saveLearned().catch((e) => console.warn('[trakz] saving learned berths:', e.message)), 5 * 60_000);
  for (const sig of ['SIGINT', 'SIGTERM']) {
    process.once(sig, () => saveLearned().finally(() => process.exit(0)));
  }

  const trust = new TrustBook(locations);
  const tracker = new Tracker(locations, { staleMinutes: config.staleMinutes, learner, trust });
  const feedStatus = { state: 'idle', detail: '', since: Date.now() };
  const trustStatus = { state: 'off', detail: '', since: Date.now() };
  const setStatus = (s) => {
    Object.assign(feedStatus, s, { since: Date.now() });
    console.log(`[feed] ${s.state}${s.detail ? `: ${s.detail}` : ''}`);
  };
  const setTrustStatus = (s) => {
    Object.assign(trustStatus, s, { since: Date.now() });
    console.log(`[trust] ${s.state}${s.detail ? `: ${s.detail}` : ''}`);
  };

  if (config.replay) {
    replayFile(config.replay, { onMessage: (m) => tracker.ingest(m), onStatus: setStatus, speed: config.replaySpeed });
  } else if (config.nr.username && config.nr.password) {
    connectTdFeed({ onMessage: (m) => tracker.ingest(m), onStatus: setStatus });
    if (config.nr.trustTopic !== 'off') {
      connectTrustFeed({ onMessage: (m) => tracker.ingestTrust(m), onStatus: setTrustStatus });
    }
  } else {
    setStatus({ state: 'no-credentials', detail: 'Set NR_USERNAME and NR_PASSWORD in .env (see .env.example)' });
  }

  const status = () => ({ feed: feedStatus, trust: trustStatus, tracker: tracker.summary(), locations: locations.stats, now: Date.now() });

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/api/map') {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ v: 1, trains: tracker.snapshot().map(compactTrain), status: status() }));
    }
    if (url.pathname === '/api/train') {
      const t = tracker.full(url.searchParams.get('id') || '');
      res.writeHead(t ? 200 : 404, { 'content-type': 'application/json' });
      return res.end(JSON.stringify(t));
    }
    if (url.pathname === '/api/trains') {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ trains: tracker.snapshot(), status: status() }));
    }
    if (url.pathname === '/api/status') {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify(status()));
    }
    if (url.pathname === '/api/trust') {
      const keys = (url.searchParams.get('keys') || '').split(',').filter(Boolean).slice(0, 600);
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify(trust.lookup(keys)));
    }
    const rel = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname.slice(1));
    let file = null;
    for (const baseDir of [DIST_DIR, config.publicDir]) {
      const f = path.normalize(path.join(baseDir, rel));
      if (!f.startsWith(baseDir + path.sep)) {
        res.writeHead(403);
        return res.end();
      }
      if (await fs.stat(f).then((st) => st.isFile(), () => false)) {
        file = f;
        break;
      }
    }
    if (!file) {
      res.writeHead(404);
      return res.end('Not found');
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
    ws.send(JSON.stringify({ type: 'hello', status: status() }));
  });

  setInterval(() => {
    tracker.prune();
    const { upserts, removes } = tracker.drain();
    const msg = JSON.stringify({ type: 'd', u: upserts.map(compactTrain), r: removes, status: status() });
    for (const ws of wss.clients) if (ws.readyState === ws.OPEN) ws.send(msg);
  }, config.broadcastMs);

  server.listen(config.port, () => console.log(`[trakz] http://localhost:${config.port}`));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
