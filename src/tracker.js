// Turns Train Describer (TD) C-class messages into train positions.
//
// TD messages (see https://wiki.openraildata.com/index.php/TD):
//   CA  berth step       { area_id, from, to, descr, time }
//   CB  berth cancel     { area_id, from, descr, time }
//   CC  berth interpose  { area_id, to, descr, time }
//   CT  heartbeat        { area_id, report_time, time }
// "descr" is the 4-character train description (headcode), e.g. 1A23.
import { haversineKm } from './locations.js';

const HANDOFF_WINDOW_MS = 10 * 60_000;
const HANDOFF_MAX_KM = 25;
const HISTORY_LEN = 12;
const PATH_MAX_AGE_MS = 2 * 3600_000;
const WAITING_MAX_MS = 4 * 3600_000;
const ORIGIN_MATCH_KM = 60; // TD area centre to the train's origin station

// First character of a headcode gives the train class.
export function trainClass(descr) {
  const c = descr?.[0];
  switch (c) {
    case '1': return { code: '1', label: 'Express passenger' };
    case '2': return { code: '2', label: 'Stopping passenger' };
    case '9': return { code: '9', label: 'Passenger (class 9)' };
    case '3': return { code: '3', label: 'Priority / RHTT / parcels' };
    case '4': return { code: '4', label: 'Freight (75 mph)' };
    case '5': return { code: '5', label: 'Empty coaching stock' };
    case '6': return { code: '6', label: 'Freight (60 mph)' };
    case '7': return { code: '7', label: 'Freight (45 mph)' };
    case '8': return { code: '8', label: 'Freight (35 mph)' };
    case '0': return { code: '0', label: 'Light locomotive' };
    default: return { code: '?', label: 'Other' };
  }
}

const r5 = (x) => (x === null || x === undefined ? null : Math.round(x * 1e5) / 1e5);

/**
 * Compact wire format for the map (full details are fetched per train on demand):
 * [id, descr, lat, lon, precision, location, area, updated, platform, signal,
 *  variation, cancelled, uid, runDate, trainId, dueOrigin, heading]
 */
export function compactTrain(s) {
  const d = s.details;
  return [
    s.id, s.descr, r5(s.lat), r5(s.lon), s.precision, s.location ?? null, s.area ?? null, s.updated,
    s.platform ?? null, s.signal ?? null,
    d ? d.variation ?? null : null, d?.cancelled ? 1 : 0, d?.uid ?? null, d?.runDate ?? null, d?.trainId ?? null,
    d && !d.lastReport && !d.cancelled && d.originDep ? d.originDep : null,
    Number.isFinite(s.heading) ? Math.round(s.heading) : null,
  ];
}

// Real headcodes are digit + letter + two digits (e.g. 1A23). TD areas also show
// placeholders such as "****", "0000" or text used by signallers; ignore those.
export function isHeadcode(descr) {
  return /^[0-9][A-Z][0-9]{2}$/.test(descr || '');
}

function bearing(a, b) {
  const toRad = (d) => (d * Math.PI) / 180;
  const y = Math.sin(toRad(b.lon - a.lon)) * Math.cos(toRad(b.lat));
  const x =
    Math.cos(toRad(a.lat)) * Math.sin(toRad(b.lat)) -
    Math.sin(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.cos(toRad(b.lon - a.lon));
  return (((Math.atan2(y, x) * 180) / Math.PI) + 360) % 360;
}

export class Tracker {
  constructor(locations, { staleMinutes = 20, now = () => Date.now(), learner = null, trust = null } = {}) {
    this.loc = locations;
    this.learner = learner;
    this.trust = trust;
    this.staleMs = staleMinutes * 60_000;
    this.now = now;
    this.trains = new Map(); // id "AREA:DESCR" -> train
    this.berths = new Map(); // "AREA:BERTH" -> descr
    this.departed = new Map(); // trains cancelled out of an area, kept briefly for handoff
    this.credits = new Map(); // "AREA:BERTH" -> { ok, bad } for signal links / learned positions
    this.reportSent = new Map(); // TRUST-only train id -> signature last broadcast
    this.changed = new Set();
    this.removed = new Set();
    this.areas = new Map(); // area -> last message time
    this.stats = { messages: 0, steps: 0, cancels: 0, interposes: 0, heartbeats: 0, sClass: 0, ignored: 0, lastMessageAt: 0 };
  }

  /** Feed one STOMP frame body (array of messages) or a single message. */
  ingest(payload) {
    const list = Array.isArray(payload) ? payload : [payload];
    for (const wrapped of list) {
      const [kind, msg] = Object.entries(wrapped || {})[0] || [];
      if (!msg) continue;
      this.stats.messages++;
      this.stats.lastMessageAt = this.now();
      const ts = Number(msg.time) || this.now();
      if (msg.area_id) this.areas.set(msg.area_id, ts);
      switch (kind) {
        case 'CA_MSG': this.stats.steps++; this.#step(msg, ts); break;
        case 'CB_MSG': this.stats.cancels++; this.#cancel(msg, ts); break;
        case 'CC_MSG': this.stats.interposes++; this.#interpose(msg, ts); break;
        case 'CT_MSG': this.stats.heartbeats++; break;
        case 'SF_MSG': case 'SG_MSG': case 'SH_MSG': this.stats.sClass++; break;
        default: this.stats.ignored++;
      }
    }
  }

  #step({ area_id: area, from, to, descr }, ts) {
    this.berths.delete(`${area}:${from}`);
    if (!isHeadcode(descr)) return;
    this.berths.set(`${area}:${to}`, descr);
    const fix = this.loc.forStep(area, from, to);
    this.#place(area, descr, to, fix, ts, from);
  }

  #interpose({ area_id: area, to, descr }, ts) {
    if (!isHeadcode(descr)) return;
    this.berths.set(`${area}:${to}`, descr);
    const fix = this.loc.forBerth(area, to);
    this.#place(area, descr, to, fix, ts, null);
  }

  #cancel({ area_id: area, from, descr }, _ts) {
    this.berths.delete(`${area}:${from}`);
    const id = `${area}:${descr}`;
    const t = this.trains.get(id);
    if (t && t.berth === from) {
      // Usually the train is leaving this TD area; keep it briefly so the next area can pick it up.
      this.#remove(id);
      this.departed.set(id, t);
    }
  }

  #place(area, descr, berth, fix, ts, fromBerth) {
    const id = `${area}:${descr}`;
    let t = this.trains.get(id);
    if (!t) {
      t = this.#handoff(area, descr, fix, ts) || {
        id,
        descr,
        class: trainClass(descr),
        firstSeen: ts,
        history: [],
        lat: null,
        lon: null,
        heading: null,
        location: null,
        precision: 'none',
        berthsSinceFix: 0,
      };
      t.id = id;
      t.area = area;
      this.trains.set(id, t);
    }
    t.berth = berth;
    t.fromBerth = fromBerth;
    t.updated = ts;
    const key = `${area}:${berth}`;
    t.signal = null;
    const sig = fix ? null : this.#signalFor(area, berth, key);
    const learned = fix || sig ? null : this.learner?.get(key);

    if (fix) {
      // SMART: Network Rail's own location for this berth step. Always trusted.
      this.#fix(t, fix, ts, 'berth');
      t.location = fix.name;
      t.crs = fix.crs || null;
      t.platform = fix.platform || null;
    } else if (sig && this.#plausible(t, sig, ts)) {
      // Berth linked to an OpenStreetMap signal: approaching / standing at that signal.
      this.#credit(key, true);
      this.#fix(t, { ...sig, name: sig.name || `signal ${sig.signal}` }, ts, 'signal');
      t.location = sig.name || null;
      t.signal = sig.signal;
      t.crs = null;
      t.platform = null;
    } else {
      if (sig) this.#credit(key, false); // the link put the train somewhere it can't have got to
      if (t.anchor && ts - t.anchor.ts < PATH_MAX_AGE_MS) {
        t.path ??= [];
        if (t.path.at(-1)?.[0] !== key) t.path.push([key, ts]);
      } else {
        t.anchor = null;
        t.path = [];
      }
      t.berthsSinceFix++;
      t.platform = null;
      if (t.lat === null && this.#placeAtOrigin(t, ts)) {
        // placed at its origin station (waiting to depart)
      } else if (learned && this.#plausible(t, learned, ts)) {
        this.#credit(key, true);
        this.#moveTo(t, learned.lat, learned.lon, ts);
        t.location = learned.label;
        t.crs = null;
        t.precision = 'estimated';
      } else {
        if (learned && this.#credit(key, false) >= 3) this.learner.forget(key);
        // Somewhere beyond its last trusted position
        if (t.lat !== null) t.precision = 'approx';
      }
    }
    this.changed.add(id);
  }

  /**
   * A train in a berth we can't locate, that TRUST says hasn't set off yet: put it at its origin
   * station. The origin must be near this TD area, since headcodes are reused around the country.
   */
  #placeAtOrigin(t, ts) {
    if (!this.trust || t.area === null) return false;
    const centre = this.loc.areaCentre?.(t.area);
    if (!centre) return false;
    const r = this.trust.match(t.descr, centre.lat, centre.lon, ORIGIN_MATCH_KM);
    if (!r || r.lastStanox) return false;
    const o = this.trust.originCoords(r);
    if (!o) return false;
    this.#moveTo(t, o.lat, o.lon, ts);
    t.location = o.name;
    t.crs = o.crs || null;
    t.precision = 'origin';
    return true;
  }

  /** A fix that can anchor learning (SMART station position or a linked signal). */
  #fix(t, pos, ts, precision) {
    const here = { lat: pos.lat, lon: pos.lon, name: pos.name, ts };
    if (this.learner && t.anchor && t.path?.length) this.learner.learn(t.anchor, here, t.path);
    t.anchor = here;
    t.path = [];
    this.#moveTo(t, pos.lat, pos.lon, ts);
    t.precision = precision;
    t.lastFix = ts;
    t.berthsSinceFix = 0;
  }

  /**
   * Could the train have got from its last position to here in the time since?
   * Allows 3 km of slack plus 160 km/h. Positions that fail this are rejected, so one bad
   * signal link or learned position can't throw a train across the country.
   */
  #plausible(t, pos, ts) {
    if (t.lat === null || !t.posTime) return true;
    const hours = Math.max(0, ts - t.posTime) / 3600_000;
    return haversineKm({ lat: t.lat, lon: t.lon }, pos) <= 3 + hours * 160;
  }

  /** Track how often a signal link / learned position for a berth agrees with reality. Returns failures. */
  #credit(key, ok) {
    const c = this.credits.get(key) || { ok: 0, bad: 0 };
    if (ok) c.ok++; else c.bad++;
    this.credits.set(key, c);
    return c.bad;
  }

  #signalFor(area, berth, key) {
    const c = this.credits.get(key);
    if (c && c.bad >= 3 && c.bad > c.ok) return null; // link keeps failing: ignore it
    return this.loc.forSignal?.(area, berth) || null;
  }

  #moveTo(t, lat, lon, ts) {
    t.posTime = ts;
    const moved = t.lat !== null && (t.lat !== lat || t.lon !== lon);
    if (moved) t.heading = bearing({ lat: t.lat, lon: t.lon }, { lat, lon });
    if (t.lat === null || moved) {
      t.history.push([lat, lon, ts]);
      if (t.history.length > HISTORY_LEN) t.history.shift();
    }
    t.lat = lat;
    t.lon = lon;
  }

  /** Feed one TRUST frame; marks TD trains with affected headcodes as changed. */
  ingestTrust(payload) {
    if (!this.trust) return;
    const headcodes = this.trust.ingest(payload);
    if (!headcodes.size) return;
    for (const t of this.trains.values()) {
      if (!headcodes.has(t.descr)) continue;
      // Activation can arrive after the train was put in a berth we couldn't place
      if (t.lat === null) this.#placeAtOrigin(t, this.now());
      this.changed.add(t.id);
    }
  }

  // A train leaving one TD area appears in the neighbouring one with the same headcode.
  // Carry its identity/history across so it doesn't flicker or duplicate.
  #handoff(area, descr, fix, ts) {
    let best = null;
    let bestKm = Infinity;
    for (const t of [...this.trains.values(), ...this.departed.values()]) {
      if (t.descr !== descr) continue;
      if (t.area === area && this.trains.get(t.id) === t) continue;
      if (ts - t.updated > HANDOFF_WINDOW_MS) continue;
      let km = 0;
      if (fix && t.lat !== null) km = haversineKm({ lat: t.lat, lon: t.lon }, fix);
      else if (!fix && t.lat === null) continue;
      if (km <= HANDOFF_MAX_KM && km < bestKm) {
        best = t;
        bestKm = km;
      }
    }
    if (!best) return null;
    if (this.trains.get(best.id) === best) this.#remove(best.id);
    this.departed.delete(best.id);
    if (best.area !== area) best.previousArea = best.area;
    return best;
  }

  #remove(id) {
    if (this.trains.delete(id)) {
      this.changed.delete(id);
      this.removed.add(id);
    }
  }

  /** Drop trains that haven't moved for a long time. */
  prune() {
    const cutoff = this.now() - this.staleMs;
    const waitingCutoff = this.now() - WAITING_MAX_MS;
    for (const [id, t] of this.trains) {
      if (t.updated >= cutoff) continue;
      // Still shown in its berth by the signalling system (e.g. waiting at a platform to depart): keep it
      if (this.berths.get(`${t.area}:${t.berth}`) === t.descr && t.updated >= waitingCutoff) continue;
      this.#remove(id);
    }
    const handoffCutoff = this.now() - HANDOFF_WINDOW_MS;
    for (const [id, t] of this.departed) if (t.updated < handoffCutoff) this.departed.delete(id);
    this.trust?.prune();
  }

  serialize(t) {
    const details = this.trust ? this.trust.details(this.trust.match(t.descr, t.lat, t.lon)) : null;
    return {
      details,
      id: t.id,
      descr: t.descr,
      class: t.class.code,
      classLabel: t.class.label,
      area: t.area,
      previousArea: t.previousArea || null,
      berth: t.berth,
      fromBerth: t.fromBerth,
      lat: t.lat,
      lon: t.lon,
      heading: t.heading,
      location: t.location,
      crs: t.crs || null,
      platform: t.platform || null,
      signal: t.signal || null,
      precision: t.precision,
      berthsSinceFix: t.berthsSinceFix,
      updated: t.updated,
      lastFix: t.lastFix || null,
      firstSeen: t.firstSeen,
      history: t.history,
    };
  }

  snapshot() {
    const reports = this.#reportTrains();
    this.reportSent = new Map(reports.map((r) => [r.id, r.sig]));
    return [...[...this.trains.values()].map((t) => this.serialize(t)), ...reports.map((r) => r.train)];
  }

  /**
   * Trains TRUST says are running that the signalling feed hasn't placed (areas without TD
   * coverage, or berths we can't locate): shown at their last reported station.
   */
  #reportTrains() {
    if (!this.trust) return [];
    const now = this.now();
    if (this.reportCache && now >= this.reportCache.at && now - this.reportCache.at < 10_000) return this.reportCache.list;
    const list = this.#buildReportTrains();
    this.reportCache = { at: now, list };
    return list;
  }

  #buildReportTrains() {
    const matched = new Set();
    for (const t of this.trains.values()) {
      const r = this.trust.match(t.descr, t.lat, t.lon);
      if (r) matched.add(r.trainId);
    }
    const out = [];
    const candidates = [
      ...[...this.trust.active()].map((r) => [r, this.trust.coordsOf(r), 'report']),
      // Activated and due to leave soon, but not moving yet: at the origin station
      ...[...this.trust.due()].map((r) => [r, this.trust.originCoords(r), 'origin']),
    ];
    for (const [r, c, precision] of candidates) {
      if (matched.has(r.trainId)) continue;
      if (!c) continue;
      const d = this.trust.details(r);
      const train = {
        id: `T:${r.trainId}`,
        descr: r.headcode,
        class: trainClass(r.headcode).code,
        classLabel: trainClass(r.headcode).label,
        area: null, previousArea: null, berth: null, fromBerth: null,
        lat: c.lat, lon: c.lon, heading: null,
        location: precision === 'origin' ? d.origin : d.lastReport, crs: null, platform: d.platform, signal: null,
        precision,
        berthsSinceFix: 0,
        updated: r.received, lastFix: r.received, firstSeen: r.received,
        history: [],
        details: d,
      };
      out.push({ id: train.id, train, sig: `${c.lat},${c.lon},${d.variation},${d.lastEvent},${d.lastTime}` });
    }
    return out;
  }

  /** Everything about one train (map entry or TRUST-only), for the train panel. */
  full(id) {
    const t = this.trains.get(id);
    if (t) return this.serialize(t);
    return this.#reportTrains().find((r) => r.id === id)?.train || null;
  }

  /** Compact copy of the trains on the map, so a restarted hub can show them straight away. */
  exportState() {
    return [...this.trains.values()].map((t) => [
      t.id, t.descr, t.area, t.berth, t.lat, t.lon, t.precision, t.location, t.updated, t.firstSeen,
      t.platform || null, t.crs || null, t.signal || null, t.heading ?? null, t.berthsSinceFix || 0, t.history?.slice(-6) || [],
    ]);
  }

  importState(rows, maxAgeMs = 10 * 60_000) {
    const cutoff = this.now() - maxAgeMs;
    let n = 0;
    for (const [id, descr, area, berth, lat, lon, precision, location, updated, firstSeen, platform, crs, signal, heading, bsf, history] of rows) {
      if (updated < cutoff || this.trains.has(id)) continue;
      this.trains.set(id, {
        id, descr, area, berth, lat, lon, precision, location, updated, firstSeen, platform, crs, signal, heading,
        class: trainClass(descr), history: history || [], berthsSinceFix: bsf, posTime: updated, lastFix: updated, path: [], anchor: null,
      });
      this.berths.set(`${area}:${berth}`, descr);
      n++;
    }
    return n;
  }

  /** Changes since the last call. */
  drain() {
    const upserts = [...this.changed].map((id) => this.trains.get(id)).filter(Boolean).map((t) => this.serialize(t));
    const removes = [...this.removed];
    // TRUST-only trains: send the ones that appeared or changed, remove the ones now placed by TD / finished
    const reports = this.#reportTrains();
    const now = new Set();
    for (const r of reports) {
      now.add(r.id);
      if (this.reportSent.get(r.id) !== r.sig) upserts.push(r.train);
    }
    for (const id of this.reportSent.keys()) if (!now.has(id)) removes.push(id);
    this.reportSent = new Map(reports.map((r) => [r.id, r.sig]));
    this.changed.clear();
    this.removed.clear();
    return { upserts, removes };
  }

  summary() {
    let placed = 0;
    for (const t of this.trains.values()) if (t.lat !== null) placed++;
    return {
      ...this.stats,
      trains: this.trains.size,
      placed,
      areas: this.areas.size,
      learnedBerths: this.learner?.size ?? 0,
      learnedRuns: this.learner?.learnedRuns ?? 0,
      trust: this.trust ? { ...this.trust.stats, records: this.trust.trains.size } : null,
      reportOnly: this.reportSent.size,
    };
  }
}
