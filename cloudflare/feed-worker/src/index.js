// Trakz feed worker: a single Durable Object ("hub") that keeps a STOMP connection open to
// the Network Rail TD feed, tracks trains, and fans updates out to browsers over WebSockets.
// It is not publicly routed; the Pages site reaches it through a Durable Object binding.
import { DurableObject } from 'cloudflare:workers';
import { connect } from 'cloudflare:sockets';
import { runStomp } from '../../../src/stomp-lite.js';
import { Tracker } from '../../../src/tracker.js';
import { locationIndexFromCompact, emptyLocationIndex } from '../../../src/locations.js';

const BROADCAST_MS = 2_000;
const WATCHDOG_MS = 30_000;
const INDEX_REFRESH_MS = 24 * 3600_000;

export class TrakzHub extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.env = env;
    this.locations = emptyLocationIndex();
    this.indexLoadedAt = 0;
    this.tracker = new Tracker(this.locations, { staleMinutes: Number(env.TRAKZ_STALE_MINUTES) || 20 });
    this.feed = { state: 'idle', detail: '', since: Date.now() };
    this.running = false;
    this.backoff = 1_000;
    this.ticker = null;
  }

  setStatus(state, detail = '') {
    this.feed = { state, detail, since: Date.now() };
    console.log(`[feed] ${state}${detail ? `: ${detail}` : ''}`);
  }

  status() {
    return {
      feed: this.feed,
      tracker: this.tracker.summary(),
      locations: { ...this.locations.stats, builtAt: this.locations.builtAt || null },
      now: Date.now(),
    };
  }

  async loadIndex(origin) {
    if (origin) await this.ctx.storage.put('origin', origin);
    origin ??= await this.ctx.storage.get('origin');
    if (!origin) return;
    if (this.indexLoadedAt && Date.now() - this.indexLoadedAt < INDEX_REFRESH_MS) return;
    this.indexLoadedAt = Date.now();
    try {
      const res = await fetch(`${origin}/data/locations.json`, { cf: { cacheTtl: 300 } });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const compact = await res.json();
      this.locations = locationIndexFromCompact(compact);
      this.tracker.loc = this.locations;
      console.log('[hub] location index loaded', this.locations.stats);
    } catch (err) {
      console.warn(`[hub] could not load location index from ${origin}: ${err.message}`);
      this.indexLoadedAt = Date.now() - INDEX_REFRESH_MS + 60_000; // retry in a minute
    }
  }

  async ensureRunning() {
    if (!this.ticker) {
      this.ticker = setInterval(() => this.broadcast(), BROADCAST_MS);
    }
    if ((await this.ctx.storage.getAlarm()) === null) {
      await this.ctx.storage.setAlarm(Date.now() + WATCHDOG_MS);
    }
    if (this.running) return;
    const { NR_USERNAME: login, NR_PASSWORD: passcode } = this.env;
    if (!login || !passcode) {
      this.setStatus('no-credentials', 'Set NR_USERNAME and NR_PASSWORD secrets on the trakz-feed worker');
      return;
    }
    this.running = true;
    this.ctx.waitUntil(this.connectLoop(login, passcode));
  }

  async connectLoop(login, passcode) {
    const hostname = this.env.NR_STOMP_HOST || 'publicdatafeeds.networkrail.co.uk';
    const port = Number(this.env.NR_STOMP_PORT) || 61618;
    const destination = this.env.NR_TD_TOPIC || '/topic/TD_ALL_SIG_AREA';
    while (this.running) {
      this.setStatus('connecting', `${hostname}:${port}`);
      try {
        const socket = connect({ hostname, port });
        await runStomp(socket, {
          login,
          passcode,
          destination,
          clientId: `trakz-cf-${login}`,
          onConnected: () => {
            this.backoff = 1_000;
            this.setStatus('connected', destination);
          },
          onMessage: (body) => {
            try {
              this.tracker.ingest(JSON.parse(body));
            } catch (e) {
              console.warn('[feed] bad frame', e.message);
            }
          },
        });
        this.setStatus('reconnecting', 'connection closed');
      } catch (err) {
        this.setStatus('error', err.message);
      }
      await new Promise((r) => setTimeout(r, this.backoff));
      this.backoff = Math.min(this.backoff * 2, 60_000);
    }
  }

  broadcast() {
    this.tracker.prune();
    const { upserts, removes } = this.tracker.drain();
    const sockets = this.ctx.getWebSockets();
    if (!sockets.length) return;
    const msg = JSON.stringify({ type: 'delta', upserts, removes, status: this.status() });
    for (const ws of sockets) {
      try { ws.send(msg); } catch { /* closed */ }
    }
  }

  // Watchdog: wakes the object if it was evicted, and keeps the feed connected.
  async alarm() {
    await this.loadIndex();
    await this.ensureRunning();
    await this.ctx.storage.setAlarm(Date.now() + WATCHDOG_MS);
  }

  async fetch(request) {
    const url = new URL(request.url);
    await this.loadIndex(request.headers.get('x-trakz-origin'));
    await this.ensureRunning();

    if (url.pathname === '/ws') {
      if (request.headers.get('Upgrade') !== 'websocket') return new Response('Expected WebSocket', { status: 426 });
      const { 0: client, 1: server } = new WebSocketPair();
      this.ctx.acceptWebSocket(server);
      server.send(JSON.stringify({ type: 'snapshot', trains: this.tracker.snapshot(), status: this.status() }));
      return new Response(null, { status: 101, webSocket: client });
    }
    const json = (o) => new Response(JSON.stringify(o), { headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
    if (url.pathname === '/api/trains') return json({ trains: this.tracker.snapshot(), status: this.status() });
    if (url.pathname === '/api/status') return json(this.status());
    return new Response('Not found', { status: 404 });
  }

  webSocketMessage() { /* clients don't send anything */ }
  webSocketClose(ws, code) {
    try { ws.close(code, 'bye'); } catch { /* already closed */ }
  }
}

export default {
  // Not publicly routed (workers_dev = false); only the Pages site talks to the hub.
  fetch() {
    return new Response('trakz-feed: use the Trakz Pages site', { status: 404 });
  },
};
