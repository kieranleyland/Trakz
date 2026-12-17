// Keeps TRUST (Train Movements feed, /topic/TRAIN_MVT_ALL_TOC) records so TD trains can be
// enriched with schedule-level details: train UID, operator code, origin, punctuality, last report.
//
// Message envelope: [{ header: { msg_type }, body: {...} }]
//   0001 activation, 0002 cancellation, 0003 movement, 0005 reinstatement,
//   0006 change of origin, 0007 change of identity, 0008 change of location
// train_id (10 chars): [0..1] origin STANOX area, [2..5] headcode, [6] speed/class, [7] call code, [8..9] day of month.
// Timestamps are milliseconds; TRUST encodes UK local wall-clock time, so format them as UTC to display UK time.
import { haversineKm } from './locations.js';

const KEEP_MS = 6 * 3600_000;
const KEEP_FINISHED_MS = 45 * 60_000;
const SEEN_MAX = 60; // reports kept per train
const MATCH_KM = 15; // headcodes are reused; TRUST reports are only a few km apart

const trim = (s) => (s ?? '').toString().trim();

// TRUST times are UK wall-clock times; "now" in the same terms
const offsetFmt = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', timeZoneName: 'shortOffset' });
export function ukWallNow(ms = Date.now()) {
  const part = offsetFmt.formatToParts(new Date(ms)).find((p) => p.type === 'timeZoneName')?.value || 'GMT';
  const m = /GMT([+-]\d+)/.exec(part);
  return ms + (m ? Number(m[1]) * 3600_000 : 0);
}
const num = (s) => (s === undefined || s === null || s === '' ? null : Number(s));

export class TrustBook {
  constructor(locations, { now = () => Date.now() } = {}) {
    this.loc = locations;
    this.now = now;
    this.trains = new Map(); // train_id -> record
    this.byHeadcode = new Map(); // headcode -> Set(train_id)
    this.byUid = new Map(); // "uid@runDate" -> train_id
    this.stats = { messages: 0, activations: 0, movements: 0, cancellations: 0, lastMessageAt: 0 };
  }

  #get(trainId, create = true) {
    let r = this.trains.get(trainId);
    if (!r && create) {
      const headcode = trainId.slice(2, 6);
      r = { trainId, headcode, received: this.now() };
      this.trains.set(trainId, r);
      if (!this.byHeadcode.has(headcode)) this.byHeadcode.set(headcode, new Set());
      this.byHeadcode.get(headcode).add(trainId);
    }
    return r;
  }

  #delete(trainId) {
    const r = this.trains.get(trainId);
    if (!r) return;
    this.trains.delete(trainId);
    if (r.uid && this.byUid.get(`${r.uid}@${r.runDate}`) === trainId) this.byUid.delete(`${r.uid}@${r.runDate}`);
    this.byHeadcode.get(r.headcode)?.delete(trainId);
    if (!this.byHeadcode.get(r.headcode)?.size) this.byHeadcode.delete(r.headcode);
  }

  #setLocation(r, stanox) {
    const sx = trim(stanox);
    if (!sx) return;
    r.lastStanox = sx;
    r.lastLat = undefined; // resolved lazily (the location index may load later)
  }

  #coords(r) {
    if (r.lastLat === undefined) {
      // Last report; if that's a junction or other place without coordinates, the most recent
      // report that has them; if it hasn't reported yet, its origin
      let sx = r.lastStanox || r.originStanox;
      let loc = sx ? this.loc.forStanox(sx) : null;
      if (!loc && r.seen) {
        const recent = Object.entries(r.seen)
          .map(([k, ev]) => [k, Math.max(...Object.values(ev))])
          .sort((a, b) => b[1] - a[1]);
        for (const [k] of recent) {
          loc = this.loc.forStanox(k);
          if (loc) { sx = k; break; }
        }
      }
      if (loc || this.loc.stats.stanoxWithCoords) {
        r.lastLat = loc?.lat ?? null;
        r.lastLon = loc?.lon ?? null;
      }
    }
    return r.lastLat === undefined || r.lastLat === null ? null : { lat: r.lastLat, lon: r.lastLon };
  }

  #name(sx) {
    return sx ? this.loc.stanoxName(sx) || sx : null;
  }

  /** Ingest one frame. Returns the set of headcodes whose details changed. */
  ingest(payload) {
    const changed = new Set();
    for (const m of Array.isArray(payload) ? payload : [payload]) {
      const type = m?.header?.msg_type;
      const b = m?.body;
      if (!type || !b?.train_id) continue;
      this.stats.messages++;
      this.stats.lastMessageAt = this.now();
      const r = this.#get(b.train_id);
      r.received = this.now();
      if (b.toc_id) r.toc = trim(b.toc_id);
      switch (type) {
        case '0001': {
          this.stats.activations++;
          r.uid = trim(b.train_uid);
          r.serviceCode = trim(b.train_service_code);
          // tp_origin_timestamp is the date the train starts (schedule_start_date is when the schedule begins)
          r.runDate = trim(b.tp_origin_timestamp) || trim(b.schedule_start_date);
          if (r.uid) this.byUid.set(`${r.uid}@${r.runDate}`, r.trainId);
          r.originStanox = trim(b.sched_origin_stanox);
          r.originDep = num(b.origin_dep_timestamp);
          r.scheduleType = trim(b.schedule_type);
          break;
        }
        case '0003': {
          this.stats.movements++;
          this.#setLocation(r, b.loc_stanox);
          r.lastEvent = trim(b.event_type);
          r.lastTime = num(b.actual_timestamp);
          r.platform = trim(b.platform) || null;
          r.variationStatus = trim(b.variation_status);
          const v = num(b.timetable_variation) ?? 0;
          r.variation = r.variationStatus === 'EARLY' ? -v : r.variationStatus === 'LATE' ? v : 0;
          r.offRoute = b.offroute_ind === 'true' || r.variationStatus === 'OFF ROUTE';
          r.nextStanox = trim(b.next_report_stanox) || null;
          r.terminated = b.train_terminated === 'true';
          // Every report, so boards can show actual times at each station
          // Every report (stations and passing points such as junctions), capped per train
          if (b.loc_stanox && r.lastTime) {
            r.seen ??= {};
            const ev = r.lastEvent === 'ARRIVAL' ? 'a' : r.lastEvent === 'DEPARTURE' ? 'd' : 'p';
            (r.seen[String(Number(b.loc_stanox))] ??= {})[ev] = r.lastTime;
            const keys = Object.keys(r.seen);
            if (keys.length > SEEN_MAX) {
              // drop the oldest
              const oldest = keys.map((k) => [k, Math.max(...Object.values(r.seen[k]))]).sort((x, y) => x[1] - y[1])[0][0];
              delete r.seen[oldest];
            }
          }
          if (r.terminated) r.finishedAt = this.now();
          break;
        }
        case '0002': {
          this.stats.cancellations++;
          r.cancelled = true;
          r.cancelReason = trim(b.canx_reason_code);
          r.cancelType = trim(b.canx_type);
          r.cancelStanox = trim(b.loc_stanox);
          r.finishedAt = this.now();
          break;
        }
        case '0005':
          r.cancelled = false;
          r.finishedAt = undefined;
          break;
        case '0006':
          r.originStanox = trim(b.loc_stanox);
          r.originChanged = true;
          break;
        case '0007': {
          // Change of identity: the train now runs under a new train_id
          const nid = trim(b.revised_train_id);
          if (nid && nid !== b.train_id) {
            const nr = this.#get(nid);
            const { trainId: _old, headcode: _hc, ...rest } = r;
            this.#delete(b.train_id);
            Object.assign(nr, rest);
            if (nr.uid) this.byUid.set(`${nr.uid}@${nr.runDate}`, nid);
            changed.add(nr.headcode);
          }
          break;
        }
        case '0008':
          this.#setLocation(r, b.loc_stanox);
          break;
        default:
          break;
      }
      changed.add(r.headcode);
    }
    return changed;
  }

  /** Records worth keeping across a restart (activations are only sent when a train starts). */
  exportRecords() {
    // Records linked to the timetable (activations aren't repeated, so these can't be rebuilt),
    // plus anything that reported in the last half hour (trains running now)
    const recent = this.now() - 30 * 60_000;
    return [...this.trains.values()].filter((r) => r.uid || (r.lastStanox && r.received >= recent));
  }

  importRecords(records) {
    for (const r of records) {
      if (!r?.trainId || this.trains.has(r.trainId)) continue;
      const nr = this.#get(r.trainId);
      Object.assign(nr, r);
      // Positions are recomputed (a saved "no position" may predate the location index loading)
      nr.lastLat = undefined;
      nr.lastLon = undefined;
      if (nr.uid) this.byUid.set(`${nr.uid}@${nr.runDate}`, nr.trainId);
    }
    this.prune();
  }

  /**
   * Trains whose activation was missed (reconnects, restarts) can't be tied to the timetable, so
   * boards never see their times. Link them by headcode, day of month and when they reported,
   * using the day's timetable index { headcode: [[uid, originDep, destArr], ...] } (minutes).
   * Only when exactly one timetable train fits. Returns how many were linked.
   */
  linkMissing(date, index) {
    const day = date.slice(8, 10);
    const base = Date.parse(`${date}T00:00:00Z`);
    let n = 0;
    for (const r of this.trains.values()) {
      if (r.uid || r.trainId.slice(-2) !== day || !r.seen) continue;
      const times = Object.values(r.seen).flatMap((e) => Object.values(e)).filter(Number.isFinite);
      if (!times.length) continue;
      const first = (Math.min(...times) - base) / 60_000;
      const last = (Math.max(...times) - base) / 60_000;
      // The first report must fall while that service runs (from 20 min before it starts to its
      // arrival, which allows for joining the feed part-way), and the last within 3 h of its arrival
      const fits = (index[r.headcode] || []).filter(([uid, s, e]) => {
        if (!Number.isFinite(s) || this.byUid.has(`${uid}@${date}`)) return false;
        const end = Number.isFinite(e) && e >= s ? e : s + 600;
        return first >= s - 20 && first <= end + 5 && last <= end + 180;
      });
      // Several fit (a headcode used again soon after): the one that started nearest the first report
      if (fits.length > 1) {
        fits.sort((a, b) => Math.abs(first - a[1]) - Math.abs(first - b[1]));
        const gap = (x) => Math.abs(first - x[1]);
        if (gap(fits[1]) - gap(fits[0]) < 30 || first > fits[0][1] + 30) continue;
        fits.length = 1;
      }
      if (fits.length !== 1) continue;
      r.uid = fits[0][0];
      r.runDate = date;
      r.linked = true;
      this.byUid.set(`${r.uid}@${date}`, r.trainId);
      n++;
    }
    this.stats.linked = (this.stats.linked || 0) + n;
    this.stats.unlinked = [...this.trains.values()].filter((r) => !r.uid && r.seen).length;
    return n;
  }

  prune() {
    const now = this.now();
    for (const [id, r] of this.trains) {
      if (now - r.received > KEEP_MS || (r.finishedAt && now - r.finishedAt > KEEP_FINISHED_MS)) {
        // Kept elsewhere for looking back (the hub archives the day's trains)
        if (this.onRetire && r.uid && r.runDate && (r.seen || r.cancelled)) this.onRetire(`${r.uid}@${r.runDate}`, this.#view(r));
        this.#delete(id);
      }
    }
  }

  /**
   * Live status for timetable entries, keyed "uid@runDate".
   * Returns { key: { v, st, x, t, last, lt, ev, seen: { stanox: { a|d|p: ts } } } }
   */
  lookup(keys) {
    const out = {};
    for (const key of keys) {
      const id = key.startsWith('id:') ? key.slice(3) : this.byUid.get(key);
      const r = id && this.trains.get(id);
      if (!r) continue;
      out[key] = this.#view(r);
    }
    return out;
  }

  #view(r) {
    const sx = (s) => (s ? String(Number(s)) : null);
    return {
        cx: r.cancelled ? sx(r.cancelStanox) : null, // cancelled from this STANOX onwards
        co: r.originChanged ? sx(r.originStanox) : null, // now starts here (earlier stops cancelled)
        v: r.variation ?? null,
        st: r.variationStatus || null,
        x: r.cancelled ? 1 : 0,
        cr: r.cancelled ? r.cancelReason || null : null, // Network Rail delay reason code (e.g. "TG")
        t: r.terminated ? 1 : 0,
        last: this.#name(r.lastStanox),
        lt: r.lastTime ?? null,
        ev: r.lastEvent || null,
        hc: r.headcode,
        seen: r.seen || {},
      };
  }

  /** Find the TRUST record for a TD train (same headcode, nearest last report). */
  match(descr, lat, lon, maxKm = MATCH_KM) {
    const ids = this.byHeadcode.get(descr);
    if (!ids?.size) return null;
    const cands = [...ids].map((id) => this.trains.get(id));
    const live = cands.filter((r) => !r.cancelled && !r.terminated);
    const pool = live.length ? live : cands;
    if (lat !== null && lat !== undefined) {
      let best = null;
      let bestKm = Infinity;
      for (const r of pool) {
        const c = this.#coords(r);
        if (!c) continue;
        const km = haversineKm({ lat, lon }, c);
        if (km < bestKm) { best = r; bestKm = km; }
      }
      if (best && bestKm <= maxKm) return best;
      // Positions known on both sides but far apart: a different train with the same headcode
      if (best || pool.every((r) => this.#coords(r))) return null;
    }
    // No position to compare: only trust an unambiguous headcode
    return pool.length === 1 && cands.length === 1 ? pool[0] : null;
  }

  details(r) {
    if (!r) return null;
    return {
      trainId: r.trainId,
      uid: r.uid || null,
      runDate: r.runDate || null,
      toc: r.toc || null,
      origin: this.#name(r.originStanox),
      originDep: r.originDep ?? null,
      originChanged: Boolean(r.originChanged),
      lastReport: this.#name(r.lastStanox),
      lastEvent: r.lastEvent || null,
      lastTime: r.lastTime ?? null,
      platform: r.platform || null,
      next: this.#name(r.nextStanox),
      variation: r.variation ?? null,
      variationStatus: r.variationStatus || null,
      offRoute: Boolean(r.offRoute),
      terminated: Boolean(r.terminated),
      cancelled: Boolean(r.cancelled),
      cancelReason: r.cancelReason || null,
      cancelAt: this.#name(r.cancelStanox),
      cancelType: r.cancelType || null,
    };
  }

  /** Position of a record's last report (or origin), if it is a place with coordinates. */
  coordsOf(r) {
    return this.#coords(r);
  }

  originCoords(r) {
    return r.originStanox ? this.loc.forStanox(r.originStanox) : null;
  }

  /** Activated trains that haven't moved yet and are due to depart soon (UK wall-clock window). */
  *due(beforeMin = 20, afterMin = 10) {
    const now = ukWallNow(this.now());
    for (const r of this.trains.values()) {
      if (!r.uid || r.lastStanox || r.cancelled || r.terminated || !r.originDep) continue;
      if (r.originDep - now > beforeMin * 60_000 || now - r.originDep > afterMin * 60_000) continue;
      yield r;
    }
  }

  /** Trains currently running according to TRUST: reported recently, not finished. */
  *active(maxAgeMs = 15 * 60_000) {
    const now = this.now();
    for (const r of this.trains.values()) {
      if (r.terminated || r.cancelled || !r.lastStanox) continue;
      if (now - r.received > maxAgeMs) continue;
      yield r;
    }
  }
}
