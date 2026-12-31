// Trakz feed worker: a single Durable Object ("hub") that keeps STOMP connections open to the
// Network Rail TD (signalling) and TRUST (train movements) feeds, tracks trains, learns berth
// positions, and fans updates out to browsers over WebSockets.
// It is not publicly routed; the Pages site reaches it through a Durable Object binding.
import { DurableObject } from 'cloudflare:workers';
import { connect } from 'cloudflare:sockets';
import { runStomp } from '../../../src/stomp-lite.js';
import { Tracker, compactTrain } from '../../../src/tracker.js';
import { BerthLearner } from '../../../src/learner.js';
import { berthNumber } from '../../../src/signalberths.js';
import { TrustBook, ukWallNow } from '../../../src/trust.js';
import { TrustHistory } from '../../../src/trusthist.js';
import { KafkaLite } from '../../../src/kafka-lite.js';
import { ConsistBook, eachStored, parseConsist } from '../../../src/consist.js';
import { gate, settle } from '../../../src/fairuse.js';
import { LearnedStore } from './learned-store.js';

// c2c Live Train Formation & Capacity allows 750 requests a month: at most one an hour, capped at 700
const C2C = { ttlMs: 3_600_000, cap: 700, retryMs: 900_000 };
import { locationIndexFromCompact, emptyLocationIndex } from '../../../src/locations.js';

const BROADCAST_MS = 2_000;
const WATCHDOG_MS = 30_000;
// Everything is saved in a few large values: the free tier allows 100,000 rows written a day (scripts/cf-usage.mjs shows the use)
const TRUST_PERSIST_MS = 15 * 60_000;
const SNAPSHOT_MS = 5 * 60_000;
// Durable Objects limit the CPU time of a single invocation. The feed connections run inside one
// long invocation, so they are restarted from the alarm every few minutes to get a fresh budget
// (in-memory state is kept); otherwise the runtime resets the whole object.
const ROTATE_MS = 5 * 60_000;
const INDEX_REFRESH_MS = 24 * 3600_000;
// Train consists (units/vehicles per train) from the Rail Data Marketplace Kafka feed: read in
// short sessions from the alarm (the feed is small: a few thousand messages per hour at most).
const CONSIST_MS = 60_000;
const CONSIST_BUDGET_MS = 20_000;
const CONSIST_MAX_RECORDS = 2_000;
// Consists are kept for yesterday's trains and later (and the day before's until 06:00)
const consistFrom = () => new Date(Date.now() - 30 * 3600_000).toISOString().slice(0, 10);

export class TrakzHub extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.env = env;
    this.locations = emptyLocationIndex();
    this.indexLoadedAt = 0;
    this.learner = new BerthLearner();
    // Positions saved before they were packed together were one row each in this table
    this.learned = new LearnedStore(ctx.storage, this.learner, () => {
      try {
        return ctx.storage.sql.exec('SELECT key, lat, lon, n, label FROM learned2').toArray().map((r) => [r.key, r.lat, r.lon, r.n, r.label]);
      } catch (err) {
        if (/no such table/i.test(err.message)) return [];
        throw err;
      }
    });
    this.trust = new TrustBook(this.locations);
    // Trains that leave memory are kept for looking back (3 run dates), written in a few large values
    this.hist = new TrustHistory(ctx.storage);
    this.trust.onRetire = (key, view) => this.hist.add(key, view);
    this.tracker = new Tracker(this.locations, {
      staleMinutes: Number(env.TRAKZ_STALE_MINUTES) || 20,
      learner: this.learner,
      trust: this.trust,
    });
    this.feeds = {
      td: { state: 'idle', detail: '', since: Date.now() },
      trust: { state: 'idle', detail: '', since: Date.now() },
      consist: { state: env.PTAC_KAFKA_TOPIC ? 'idle' : 'off', detail: '', since: Date.now() },
    };
    this.consist = new ConsistBook();
    this.consistOffsets = null;
    this.lastConsist = 0;
    this.consistBusy = false;
    this.running = false;
    this.ticker = null;
    this.lastRotate = 0;
    // First save a minute after starting: an object that keeps getting reset must still save
    this.lastTrustPersist = Date.now() - TRUST_PERSIST_MS + 60_000;
    this.alarmAt = null;
    this.alarmChecked = 0;
    this.alarmResets = 0;
    this.lastSnapshot = Date.now();

    ctx.blockConcurrencyWhile(async () => {
      // Storage can be refused (daily allowance): the hub must still start and serve
      try {
        console.log(`[hub] loaded ${await this.learned.load()} learned berth positions`);
      } catch (err) {
        console.warn('[hub] loading learned berths failed:', err.message);
      }
      // TRUST records saved before a restart (so trains already running keep their details)
      try {
        const saved = await ctx.storage.list({ prefix: 'trust:' });
        const records = [...saved.values()].flat();
        this.trust.importRecords(records);
        console.log(`[hub] restored ${this.trust.trains.size} TRUST records`);
      } catch (err) {
        console.warn('[hub] restoring TRUST records failed:', err.message);
      }
      try {
        console.log(`[hub] look-back index: ${await this.hist.restore()} trains`);
      } catch (err) {
        console.warn('[hub] restoring the look-back index failed:', err.message);
      }
      try {
        // Trains that were on the map a moment ago (restart recovery)
        const snap = await ctx.storage.list({ prefix: 'snap:' });
        const n = this.tracker.importState([...snap.values()].flat());
        console.log(`[hub] restored ${n} trains from the last snapshot`);
      } catch (err) {
        console.warn('[hub] restoring snapshot failed:', err.message);
      }
      try {
        const from = consistFrom();
        const keep = (rec) => { const x = typeof rec === 'string' ? JSON.parse(rec) : rec; if (x?.d >= from) this.consist.add(x); };
        await eachStored(ctx.storage, 'cs:', (k, rec) => keep(rec), 200); // one train per key (older saves)
        await eachStored(ctx.storage, 'csb:', (k, list) => list.forEach(keep)); // many trains per key
        const off = await ctx.storage.get('cs-offsets');
        if (off) this.consistOffsets = Object.fromEntries(Object.entries(off).map(([p, o]) => [p, BigInt(o)]));
        console.log(`[hub] restored ${this.consist.trains.size} train consists`);
      } catch (err) {
        console.warn('[hub] restoring consists failed:', err.message);
      }
    });
  }

  setStatus(feed, state, detail = '') {
    this.feeds[feed] = { state, detail, since: Date.now() };
    console.log(`[${feed}] ${state}${detail ? `: ${detail}` : ''}`);
  }

  status() {
    return {
      feed: this.feeds.td,
      trust: this.feeds.trust,
      consist: { ...this.feeds.consist, trains: this.consist.trains.size, busy: this.consistBusy, last: this.lastConsist || null, skippedSample: this.consistSkipped || null },
      history: this.hist.summary(),
      alarm: { last: this.lastAlarm || null, next: this.alarmAt, resets: this.alarmResets, rotated: this.lastRotate || null },
      tracker: this.tracker.summary(),
      locations: { ...this.locations.stats, builtAt: this.locations.builtAt || null },
      now: Date.now(),
    };
  }

  async loadIndex(origin) {
    if (origin && origin !== this.origin) {
      try {
        if ((await this.ctx.storage.get('origin')) !== origin) await this.ctx.storage.put('origin', origin);
      } catch (err) {
        console.warn('[hub] saving origin failed:', err.message);
      }
    }
    if (origin) this.origin = origin;
    if (!origin && !this.origin) this.origin = await this.ctx.storage.get('origin').catch(() => null);
    origin ??= this.origin;
    if (!origin) return;
    if (this.indexLoadedAt && Date.now() - this.indexLoadedAt < INDEX_REFRESH_MS) return;
    this.indexLoadedAt = Date.now();
    try {
      const res = await fetch(`${origin}/data/locations.json`, { cf: { cacheTtl: 300 } });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      this.locations = locationIndexFromCompact(await res.json());
      this.tracker.loc = this.locations;
      this.trust.loc = this.locations;
      console.log('[hub] location index loaded', this.locations.stats);
    } catch (err) {
      console.warn(`[hub] could not load location index from ${origin}: ${err.message}`);
      this.indexLoadedAt = Date.now() - INDEX_REFRESH_MS + 60_000; // retry in a minute
    }
  }

  async persistSnapshot() {
    if (Date.now() - this.lastSnapshot < SNAPSHOT_MS) return;
    this.lastSnapshot = Date.now();
    try {
      const rows = this.tracker.exportState();
      const entries = {};
      for (let i = 0; i * 1000 < rows.length; i++) entries[`snap:${i}`] = rows.slice(i * 1000, (i + 1) * 1000);
      await this.ctx.storage.put(entries);
      const old = await this.ctx.storage.list({ prefix: 'snap:' });
      const stale = [...old.keys()].filter((k) => !(k in entries));
      if (stale.length) await this.ctx.storage.delete(stale);
    } catch (err) {
      console.warn('[hub] saving snapshot failed:', err.message);
    }
  }

  /** Tie running trains whose TRUST activation was missed to the timetable (every 2 minutes). */
  async linkTrust() {
    try {
      const origin = this.origin ?? await this.ctx.storage.get('origin');
      if (!origin) return;
      const wall = ukWallNow();
      for (const d of [wall - 86_400_000, wall].map((t) => new Date(t).toISOString().slice(0, 10))) {
        this.hcIdx ??= new Map();
        let hit = this.hcIdx.get(d);
        if (!hit || Date.now() - hit.at > 3600_000) {
          // Passenger and freight headcodes (freight is in its own file)
          const [pax, frt] = await Promise.all(['hc', 'hcf'].map((f) => fetch(`${origin}/tt/${d}/${f}.json`, { cf: { cacheTtl: 600 } })
            .then((res) => (res.ok ? res.json() : {})).catch(() => ({}))));
          const idx = { ...pax };
          for (const [k, v] of Object.entries(frt)) idx[k] = [...(idx[k] || []), ...v];
          hit = { at: Date.now(), idx };
          this.hcIdx.set(d, hit);
          for (const k of this.hcIdx.keys()) if (k < new Date(wall - 2 * 86_400_000).toISOString().slice(0, 10)) this.hcIdx.delete(k);
        }
        const n = this.trust.linkMissing(d, hit.idx);
        if (n) console.log(`[trust] linked ${n} trains to the timetable by headcode (${d})`);
      }
    } catch (err) {
      console.warn('[trust] linking by headcode failed:', err.message);
    }
  }

  persist() {
    this.persistSnapshot();
    if (Date.now() - (this.lastTrustLink || 0) >= 120_000) {
      this.lastTrustLink = Date.now();
      const linking = this.linkTrust();
      this.ctx.waitUntil?.(linking);
    }
    if (Date.now() - this.lastTrustPersist >= TRUST_PERSIST_MS) {
      this.lastTrustPersist = Date.now();
      this.persistTrust();
      this.persistConsist();
      this.learned.save().then((n) => { if (n) console.log(`[hub] saved ${this.learner.size} learned berth positions in ${n} rows`); })
        .catch((err) => console.warn('[hub] saving learned berths failed:', err.message));
      this.hist.flush().catch((err) => { this.hist.stats.failed++; console.warn('[hub] saving look-back history failed:', err.message); });
    }
  }

  // A few large values every 15 minutes (not one row per train) keeps storage writes low.
  async persistTrust() {
    try {
      const recs = this.trust.exportRecords();
      const CHUNK = 400; // ~2 KB per record: ~800 KB per value, under the 2 MB limit, few rows written
      const entries = {};
      for (let i = 0; i * CHUNK < recs.length; i++) entries[`trust:${i}`] = recs.slice(i * CHUNK, (i + 1) * CHUNK);
      const old = await this.ctx.storage.list({ prefix: 'trust:' });
      const stale = [...old.keys()].filter((k) => !(k in entries));
      for (let i = 0; i < Object.keys(entries).length; i += 100) {
        await this.ctx.storage.put(Object.fromEntries(Object.entries(entries).slice(i, i + 100)));
      }
      if (stale.length) await this.ctx.storage.delete(stale);
    } catch (err) {
      console.warn('[hub] saving TRUST records failed:', err.message);
    }
  }

  /** All consists in a few large values (written with the TRUST records, not per train per minute). */
  async persistConsist() {
    try {
      const texts = [...this.consist.trains.values()];
      const CHUNK = 500;
      const names = new Set();
      for (let i = 0; i * CHUNK < texts.length; i += 10) {
        const entries = {};
        for (let c = i; c < i + 10 && c * CHUNK < texts.length; c++) entries[`csb:${c}`] = texts.slice(c * CHUNK, (c + 1) * CHUNK);
        Object.keys(entries).forEach((k) => names.add(k));
        await this.ctx.storage.put(entries, { noCache: true });
      }
      await this.ctx.storage.put('cs-offsets', Object.fromEntries(Object.entries(this.consistOffsets || {}).map(([p, o]) => [p, String(o)])));
      // Values left over from a longer save, and (once) the older one-train-per-key saves
      const stale = [];
      await eachStored(this.ctx.storage, 'csb:', (k) => { if (!names.has(k)) stale.push(k); });
      if (!this.consistTidied) await eachStored(this.ctx.storage, 'cs:', (k) => { stale.push(k); }, 200);
      for (let i = 0; i < stale.length; i += 128) await this.ctx.storage.delete(stale.slice(i, i + 128));
      this.consistTidied = true;
    } catch (err) {
      console.warn('[hub] saving consists failed:', err.message);
    }
  }

  /** Make sure the watchdog alarm is scheduled. An alarm stuck in the past (e.g. after failed
   *  runs while storage writes were refused) never fires again, so it is replaced. */
  async setAlarmSafe() {
    this.alarmChecked = Date.now();
    try {
      const at = await this.ctx.storage.getAlarm();
      if (at === null || at < Date.now() - 2 * WATCHDOG_MS) {
        if (at !== null) { this.alarmResets++; console.warn(`[hub] watchdog alarm was stuck at ${new Date(at).toISOString()}; resetting`); }
        const next = Date.now() + WATCHDOG_MS;
        await this.ctx.storage.setAlarm(next);
        this.alarmAt = next;
      } else this.alarmAt = at;
    } catch (err) {
      console.warn('[hub] setting the watchdog alarm failed:', err.message);
    }
  }

  async ensureRunning() {
    if (!this.ticker) this.ticker = setInterval(() => this.broadcast(), BROADCAST_MS);
    await this.setAlarmSafe();
    if (this.running) return;
    const { NR_USERNAME: login, NR_PASSWORD: passcode } = this.env;
    if (!login || !passcode) {
      this.setStatus('td', 'no-credentials', 'Set NR_USERNAME and NR_PASSWORD secrets on the trakz-feed worker');
      return;
    }
    this.running = true;
    this.rotate();
  }

  /**
   * Restart the broadcast timer and the feed connections in the current invocation. A connection that is working
   * is only let go once its replacement delivers messages: Network Rail at times refuses new logins for an hour
   * or more ("AMQ339009"), and a connection closed first would leave the map without positions all that time.
   */
  rotate() {
    this.lastRotate = Date.now();
    clearInterval(this.ticker);
    this.ticker = setInterval(() => this.broadcast(), BROADCAST_MS);
    clearInterval(this.consistTimer);
    this.consistTimer = setInterval(() => this.maybeConsist(), 15_000);
    // Separate connections: a topic the account isn't subscribed to can't take the other down.
    this.startFeed('td', this.env.NR_TD_TOPIC || '/topic/TD_ALL_SIG_AREA', (m) => this.tracker.ingest(m));
    const trustTopic = this.env.NR_TRUST_TOPIC || '/topic/TRAIN_MVT_ALL_TOC';
    if (trustTopic !== 'off') this.startFeed('trust', trustTopic, (m) => this.tracker.ingestTrust(m));
    else this.setStatus('trust', 'off');
  }

  startFeed(feed, destination, handle) {
    this.conns ??= {};
    this.trying ??= {};
    const old = this.conns[feed];
    this.trying[feed]?.abort.abort(); // a replacement from last time that never got going
    this.trying[feed] = null;
    const conn = { abort: new AbortController(), live: false, lastAt: 0 };
    // Not working (refused, or silent for two minutes): stop it, and this one takes its place at once
    const working = old?.live && Date.now() - old.lastAt < 120_000 ? old : null;
    if (working) this.trying[feed] = conn;
    else { old?.abort.abort(); this.conns[feed] = conn; }
    const loop = this.connectLoop(feed, destination, handle, conn, working, working ? null : old?.loop)
      .catch((err) => console.warn('[hub] feed loop failed:', err.message));
    conn.loop = loop;
    this.ctx.waitUntil(loop);
  }

  /** Keep one feed connected. With `old`, a working connection: try once, and leave the old one be if refused. */
  async connectLoop(feed, destination, handle, conn, old = null, before = null) {
    const { signal } = conn.abort;
    const say = (...args) => { if (this.conns[feed] === conn) this.setStatus(feed, ...args); };
    const hostname = this.env.NR_STOMP_HOST || 'publicdatafeeds.networkrail.co.uk';
    const port = Number(this.env.NR_STOMP_PORT) || 61618;
    // The wait before the next try is kept across rotations, so a refused login isn't retried every few seconds
    // and across restarts: a hub that keeps restarting would otherwise log in every minute and never be let back in
    if (!this.backoff) {
      this.backoff = {};
      this.nextTry = {};
      this.waitLoaded = this.ctx.storage.get('nr-wait').then((w) => { if (w) { Object.assign(this.backoff, w.backoff); for (const [k, at] of Object.entries(w.nextTry || {})) this.nextTry[k] = Math.min(at, Date.now() + 5 * 60_000); this.waitSaved = true; } }).catch(() => {});
    }
    await this.waitLoaded;
    // One that isn't working is closed first (Network Rail limits an account's sessions).
    // At most 5 seconds' wait (one that has hung mustn't hold up the new one), then a moment for them to let go of it
    if (before) {
      await Promise.race([before, new Promise((r) => setTimeout(r, 5_000))]);
      await new Promise((r) => setTimeout(r, 2_000));
    }
    if (feed === 'trust') await new Promise((r) => setTimeout(r, 5_000)); // not both logins at the same moment
    while (this.running && !signal.aborted) {
      const wait = (this.nextTry[feed] || 0) - Date.now();
      if (wait > 0) {
        say(this.feeds[feed]?.state === 'error' ? 'error' : 'waiting', `${(this.feeds[feed]?.detail || '').replace(/ \(next try.*\)$/, '')} (next try in ${Math.ceil(wait / 1000)}s)`.trim());
        await new Promise((r) => { const t = setTimeout(r, wait); signal.addEventListener('abort', () => { clearTimeout(t); r(); }); });
        if (signal.aborted) return;
      }
      say('connecting', `${hostname}:${port}`);
      try {
        await runStomp(connect({ hostname, port }), {
          login: this.env.NR_USERNAME,
          passcode: this.env.NR_PASSWORD,
          destination,
          signal,
          // A fresh client id each time: one still held by a connection Network Rail hasn't noticed is gone
          // (a restarted worker) refuses the new one ("AMQ339009 Exception getting session")
          clientId: `trakz-cf-${feed}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
          // Logged in, but it only counts once messages come: the refusal can follow the login
          onConnected: () => say('subscribing', destination),
          onMessage: (body) => {
            conn.lastAt = Date.now();
            if (!conn.live) {
              conn.live = true;
              this.backoff[feed] = 0;
              this.nextTry[feed] = 0;
              this.saveWait();
              if (old) { // the replacement works: now let the old one go
                this.conns[feed] = conn;
                this.trying[feed] = null;
                old.abort.abort();
                old = null;
              }
              this.setStatus(feed, 'connected', destination);
            }
            try {
              handle(JSON.parse(body));
            } catch (e) {
              console.warn(`[${feed}] bad frame`, e.message);
            }
          },
        });
        conn.live = false;
        if (signal.aborted) return; // rotated: the new connection takes over
        say('reconnecting', 'connection closed');
      } catch (err) {
        conn.live = false;
        if (signal.aborted) return;
        say('error', err.message);
        // A refused session: give the broker time to let go of old ones (2, 4, then every 5 minutes)
        if (/AMQ339009|session/i.test(err.message)) this.backoff[feed] = Math.max(this.backoff[feed] || 0, 60_000);
      }
      // Refused while the old connection still works: leave it, and try again at the next rotation
      if (old && this.trying[feed] === conn && old.live) { this.trying[feed] = null; console.log(`[${feed}] replacement refused; keeping the working connection`); return; }
      if (old) { old.abort.abort(); this.conns[feed] = conn; this.trying[feed] = null; old = null; }
      this.backoff[feed] = Math.min(Math.max((this.backoff[feed] || 0) * 2, 2_000), 5 * 60_000);
      this.nextTry[feed] = Date.now() + this.backoff[feed];
      this.saveWait();
    }
  }

  /** Keep long waits between logins in storage (nothing is written while the feeds connect normally). */
  saveWait() {
    const long = Object.values(this.backoff).some((ms) => ms >= 60_000);
    if (!long && !this.waitSaved) return;
    this.waitSaved = long;
    const done = long ? this.ctx.storage.put('nr-wait', { backoff: this.backoff, nextTry: this.nextTry }) : this.ctx.storage.delete('nr-wait');
    done.catch((err) => console.warn('[hub] saving the login wait failed:', err.message));
  }

  broadcast() {
    if (Date.now() - this.alarmChecked >= 60_000) this.ctx.waitUntil?.(this.setAlarmSafe());
    this.tracker.prune();
    this.persist();
    const { upserts, removes } = this.tracker.drain();
    const sockets = this.ctx.getWebSockets();
    if (!sockets.length) return;
    const msg = JSON.stringify({ type: 'd', u: upserts.map(compactTrain), r: removes, status: this.status() });
    for (const ws of sockets) {
      try { ws.send(msg); } catch { /* closed */ }
    }
  }

  // Watchdog: wakes the object if it was evicted, and keeps the feeds connected.
  async alarm() {
    this.lastAlarm = Date.now();
    await this.loadIndex();
    await this.ensureRunning();
    if (this.running && Date.now() - this.lastRotate >= (Number(this.env.TRAKZ_ROTATE_MS) || ROTATE_MS)) this.rotate();
    try {
      const next = Date.now() + WATCHDOG_MS;
      await this.ctx.storage.setAlarm(next);
      this.alarmAt = next;
    } catch (err) {
      console.warn('[hub] setting the watchdog alarm failed:', err.message);
    }
    this.maybeConsist();
  }

  /** Consist reads are kicked off from the feed loop's timer as well as the alarm (whichever runs). */
  maybeConsist() {
    if (this.env.PTAC_KAFKA_TOPIC && !this.consistBusy && Date.now() - this.lastConsist >= CONSIST_MS) this.ctx.waitUntil(this.pollConsist());
  }

  /** Read new train consist messages (Kafka), keep them in memory and storage. */
  async pollConsist() {
    this.consistBusy = true;
    this.lastConsist = Date.now();
    const env = this.env;
    const k = new KafkaLite({
      open: (hostname, port) => connect({ hostname, port }, { secureTransport: 'on' }),
      brokers: env.PTAC_KAFKA_BROKERS || env.DARWIN_KAFKA_BROKERS,
      username: env.PTAC_KAFKA_USERNAME,
      password: env.PTAC_KAFKA_PASSWORD,
      topic: env.PTAC_KAFKA_TOPIC,
    });
    const changed = new Map();
    let read = 0;
    let skipped = 0;
    let lag = null;
    let step = 'connecting';
    const timer = setTimeout(() => { k.close().catch(() => {}); }, CONSIST_BUDGET_MS + 25_000); // never hang the alarm
    try {
      this.setStatus('consist', 'reading', step);
      const parts = await k.init();
      step = `metadata ok (${parts.length} partitions)`;
      let offsets = { ...(this.consistOffsets || {}) };
      const missing = parts.filter((p) => offsets[p] === undefined);
      if (missing.length) {
        const earliest = await k.offsetsAt(-2); // the feed keeps a few hours: read all of it
        for (const p of missing) offsets[p] = earliest[p];
      }
      step = 'offsets ok';
      const t0 = Date.now();
      for (;;) {
        const r = await k.poll(offsets, { maxWait: 300 });
        offsets = r.offsets;
        lag = r.lag;
        for (const rec of r.records) {
          read++;
          const text = rec.value ? new TextDecoder().decode(rec.value) : '';
          const c = parseConsist(text);
          if (!c) { skipped++; this.consistSkipped = text.slice(0, 1500); }
          if (c && this.consist.add(c)) changed.set(c.key, c);
        }
        if (r.lag === 0n || read >= CONSIST_MAX_RECORDS || Date.now() - t0 > CONSIST_BUDGET_MS) break;
      }
      this.consistOffsets = offsets;
      // Saved to storage with the TRUST records (persistConsist). Keep yesterday's and later (past midnight)
      this.consist.prune(consistFrom());
      this.setStatus('consist', 'ok', `${read} messages read, ${changed.size} trains updated, ${skipped} not understood, ${lag ?? '?'} waiting`);
    } catch (err) {
      this.setStatus('consist', 'error', `${err.message} (after: ${step})`);
    } finally {
      clearTimeout(timer);
      await k.close().catch(() => {});
      this.consistBusy = false;
    }
  }

  async fetch(request) {
    const url = new URL(request.url);
    await this.loadIndex(request.headers.get('x-trakz-origin'));
    await this.ensureRunning();

    if (url.pathname === '/ws') {
      if (request.headers.get('Upgrade') !== 'websocket') return new Response('Expected WebSocket', { status: 426 });
      const { 0: client, 1: server } = new WebSocketPair();
      this.ctx.acceptWebSocket(server);
      // The map loads its snapshot from /api/map (compressed); the socket only carries changes
      server.send(JSON.stringify({ type: 'hello', status: this.status() }));
      return new Response(null, { status: 101, webSocket: client });
    }
    const json = (o) => new Response(JSON.stringify(o), { headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
    if (url.pathname === '/api/trains') return json({ trains: this.tracker.snapshot(), status: this.status() });
    if (url.pathname === '/api/map') return json({ v: 1, trains: this.tracker.snapshot().map(compactTrain), status: this.status() });
    if (url.pathname === '/api/train') {
      const t = this.tracker.full(url.searchParams.get('id') || '');
      return t ? json(t) : new Response('Not found', { status: 404 });
    }
    if (url.pathname === '/api/status') return json(this.status());
    if (url.pathname === '/api/berths') {
      // Signals the Train Describer knows (each numbered berth ends at its signal) with no position in
      // OpenStreetMap: their position as learned from trains passing (approximate), within a box
      const bb = (url.searchParams.get('bbox') || '').split(',').map(Number);
      if (bb.length !== 4 || bb.some((x) => !Number.isFinite(x)) || (bb[2] - bb[0]) * (bb[3] - bb[1]) > 2) return new Response(JSON.stringify({ error: 'bbox missing or too large' }), { status: 400, headers: { 'content-type': 'application/json' } });
      const [w, s, e, n] = bb;
      const out = [];
      for (const [key, v] of this.learner.map) {
        if (v.n < 3 || v.lat < s || v.lat > n || v.lon < w || v.lon > e) continue;
        const k = key.indexOf(':');
        const area = key.slice(0, k);
        const berth = key.slice(k + 1);
        const num = berthNumber(berth);
        if (!num || this.locations.forSignal?.(area, berth)) continue;
        const pre = this.locations.prefixes?.[area];
        out.push([area, berth, Math.round(v.lat * 1e5) / 1e5, Math.round(v.lon * 1e5) / 1e5, pre?.length === 1 ? `${pre[0]}${num}` : null, v.n]);
        if (out.length >= 5000) break;
      }
      return json({ berths: out });
    }
    if (url.pathname === '/internal/c2c-gate') {
      // Not under /api (which is proxied publicly): only reachable through the binding. The Pages function asks here before calling c2c, and posts back what it got
      const st = await this.ctx.storage.get('c2c').catch(() => null);
      if (request.method === 'POST') {
        const body = await request.text();
        await this.ctx.storage.put('c2c', settle(st, Date.now(), body || null, C2C));
        return json({ ok: true });
      }
      const g = gate(st, Date.now(), C2C);
      if (g.lease) await this.ctx.storage.put('c2c', g.state);
      return json({ lease: g.lease, at: g.state.at || null, body: g.state.body || null, used: g.state.n, month: g.state.month });
    }
    if (url.pathname === '/api/consist') {
      const keys = (url.searchParams.get('keys') || '').split(',').filter(Boolean).slice(0, 200);
      return json(this.consist.lookup(keys));
    }
    if (url.pathname === '/api/trust') {
      const keys = (url.searchParams.get('keys') || '').split(',').filter(Boolean).slice(0, 600);
      const out = this.trust.lookup(keys);
      // Earlier today or yesterday: from the look-back history
      const missing = keys.filter((k) => !k.startsWith('id:') && !out[k]);
      if (missing.length) {
        try {
          const old = await this.hist.lookup(missing);
          for (const [k, v] of Object.entries(old)) out[k] = { ...v, past: 1 };
        } catch (err) {
          console.warn('[hub] reading look-back history failed:', err.message);
        }
      }
      return json(out);
    }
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
