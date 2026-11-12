// Darwin Push Port (v18, JSON via the Rail Data Marketplace) -> latest forecasts per train.
//
// Kafka message value: { ..., "bytes": "<JSON string>" } where the inner JSON is
//   { ts, version, uR: { TS | schedule | deactivated | association | formationLoading | ... } }
// TS (train status): { rid, uid, ssd, LateReason?, Location: [ { tpl, wta|wtd|wtp, pta, ptd,
//                      arr|dep|pass: { et, at, delayed, etUnknown, src }, plat: "4" | { "": "4", platsup, conf }, suppr } ] }
// schedule:          { rid, uid, trainId, ssd, toc, cancelReason?, OR|IP|PP|DT|OPOR|OPIP|OPDT: loc | [loc] (loc.can = "true") }
// deactivated:       { rid } - the service has finished

const arr = (x) => (x === undefined || x === null ? [] : Array.isArray(x) ? x : [x]);
const text = (x) => (x === undefined || x === null ? null : typeof x === 'object' ? x[''] ?? null : String(x));
const LOC_TYPES = ['OR', 'OPOR', 'IP', 'OPIP', 'PP', 'DT', 'OPDT'];

export class DarwinState {
  constructor({ now = () => Date.now() } = {}) {
    this.now = now;
    this.services = new Map(); // "uid@ssd" -> service
    this.byRid = new Map(); // rid -> "uid@ssd"
    this.stats = { messages: 0, ts: 0, schedules: 0, deactivated: 0, errors: 0, lastMessageAt: 0, startedAt: now() };
  }

  #service(rid, uid, ssd) {
    let key = this.byRid.get(rid);
    if (!key && uid && ssd) {
      key = `${uid}@${ssd}`;
      this.byRid.set(rid, key);
    }
    if (!key) return null;
    let s = this.services.get(key);
    if (!s) {
      s = { rid, uid, ssd, locs: new Map(), updated: this.now() };
      this.services.set(key, s);
    }
    return s;
  }

  // A location is identified by its TIPLOC and working time (a train can call at a TIPLOC twice)
  static locKey(l) {
    return `${l.tpl}|${l.wta || l.wtp || l.wtd || ''}`;
  }

  #loc(s, l) {
    const k = DarwinState.locKey(l);
    let r = s.locs.get(k);
    if (!r) {
      r = { tpl: l.tpl, wt: l.wta || l.wtp || l.wtd || null };
      s.locs.set(k, r);
    }
    return r;
  }

  /** Handle one Kafka message value (string). */
  handle(value) {
    let body;
    try {
      const env = JSON.parse(value);
      body = typeof env.bytes === 'string' ? JSON.parse(env.bytes) : env;
    } catch {
      this.stats.errors++;
      return;
    }
    this.stats.messages++;
    this.stats.lastMessageAt = this.now();
    const u = body.uR || body.sR;
    if (!u) return;
    for (const ts of arr(u.TS)) this.#ts(ts);
    for (const sc of arr(u.schedule)) this.#schedule(sc);
    for (const d of arr(u.deactivated)) this.#deactivated(d);
  }

  #ts(ts) {
    this.stats.ts++;
    const s = this.#service(ts.rid, ts.uid, ts.ssd);
    if (!s) return;
    s.updated = this.now();
    if (ts.LateReason !== undefined) s.late = text(ts.LateReason);
    for (const l of arr(ts.Location)) {
      if (!l?.tpl) continue;
      const r = this.#loc(s, l);
      for (const kind of ['arr', 'dep', 'pass']) {
        const f = l[kind];
        if (!f) continue;
        r[kind] = { et: f.et || null, at: f.at || null, delayed: f.delayed === 'true' || undefined, unknown: f.etUnknown === 'true' || undefined };
      }
      if (l.plat !== undefined) {
        r.plat = text(l.plat);
        r.platsup = typeof l.plat === 'object' && l.plat.platsup === 'true' ? true : undefined;
      }
      if (l.suppr !== undefined) r.suppr = l.suppr === 'true';
    }
  }

  #schedule(sc) {
    this.stats.schedules++;
    const s = this.#service(sc.rid, sc.uid, sc.ssd);
    if (!s) return;
    s.updated = this.now();
    s.toc = sc.toc || s.toc;
    s.trainId = sc.trainId || s.trainId;
    s.cancelReason = text(sc.cancelReason) ?? s.cancelReason;
    for (const t of LOC_TYPES) {
      for (const l of arr(sc[t])) {
        if (!l?.tpl) continue;
        const r = this.#loc(s, l);
        r.can = l.can === 'true' || undefined;
        r.type = t;
      }
    }
  }

  #deactivated(d) {
    this.stats.deactivated++;
    const key = this.byRid.get(d.rid);
    const s = key && this.services.get(key);
    if (s) s.finishedAt = this.now();
  }

  /** Drop finished services after 2 h and anything older than yesterday. */
  prune(today) {
    const yesterday = new Date(Date.parse(`${today}T12:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
    for (const [key, s] of this.services) {
      if (s.ssd < yesterday || (s.finishedAt && this.now() - s.finishedAt > 2 * 3600_000)) {
        this.services.delete(key);
        this.byRid.delete(s.rid);
      }
    }
  }

  /**
   * Compact answer for "uid@ssd" keys:
   * { key: { toc, trainId, late, cr, done, locs: [[tpl, wt, arrEt, arrAt, depEt, depAt, passEt, passAt, plat, flags]] } }
   * flags: c = cancelled, s = platform suppressed, x = suppressed from public, d = delayed (et not known yet)
   */
  lookup(keys) {
    const out = {};
    for (const key of keys) {
      const s = this.services.get(key);
      if (!s) continue;
      out[key] = {
        toc: s.toc || null, trainId: s.trainId || null, late: s.late || null, cr: s.cancelReason || null, done: s.finishedAt ? 1 : 0,
        locs: [...s.locs.values()].map((r) => [
          r.tpl, r.wt,
          r.arr?.et || null, r.arr?.at || null, r.dep?.et || null, r.dep?.at || null, r.pass?.et || null, r.pass?.at || null,
          r.plat || null,
          `${r.can ? 'c' : ''}${r.platsup ? 's' : ''}${r.suppr ? 'x' : ''}${r.arr?.delayed || r.dep?.delayed || r.pass?.delayed ? 'd' : ''}`,
        ]),
      };
    }
    return out;
  }
}
