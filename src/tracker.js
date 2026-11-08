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
    let sig = null;
    t.signal = null;
    if (fix) {
      // Mapped location from SMART: teach the learner the berths passed since the last one.
      const here = { lat: fix.lat, lon: fix.lon, name: fix.name, ts };
      if (this.learner && t.anchor && t.path?.length) this.learner.learn(t.anchor, here, t.path);
      t.anchor = here;
      t.path = [];
      this.#moveTo(t, fix.lat, fix.lon, ts);
      t.location = fix.name;
      t.crs = fix.crs || null;
      t.platform = fix.platform || null;
      t.precision = 'berth';
      t.lastFix = ts;
      t.berthsSinceFix = 0;
    } else if ((sig = this.loc.forSignal?.(area, berth))) {
      // Berth linked to an OpenStreetMap signal: the train is approaching / standing at that signal.
      const here = { lat: sig.lat, lon: sig.lon, name: sig.name || `signal ${sig.signal}`, ts };
      if (this.learner && t.anchor && t.path?.length) this.learner.learn(t.anchor, here, t.path);
      t.anchor = here;
      t.path = [];
      this.#moveTo(t, sig.lat, sig.lon, ts);
      t.location = sig.name || null;
      t.signal = sig.signal;
      t.crs = null;
      t.platform = null;
      t.precision = 'signal';
      t.lastFix = ts;
      t.berthsSinceFix = 0;
    } else {
      if (t.anchor && ts - t.anchor.ts < PATH_MAX_AGE_MS) {
        t.path ??= [];
        if (t.path.at(-1)?.[0] !== key) t.path.push([key, ts]);
      } else {
        t.anchor = null;
        t.path = [];
      }
      t.berthsSinceFix++;
      t.platform = null;
      const learned = this.learner?.get(key);
      if (learned) {
        this.#moveTo(t, learned.lat, learned.lon, ts);
        t.location = learned.label;
        t.crs = null;
        t.precision = 'estimated';
      } else if (t.lat !== null) {
        // Somewhere beyond its last known position
        t.precision = 'approx';
      }
    }
    this.changed.add(id);
  }

  #moveTo(t, lat, lon, ts) {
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
    for (const t of this.trains.values()) if (headcodes.has(t.descr)) this.changed.add(t.id);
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
    for (const [id, t] of this.trains) if (t.updated < cutoff) this.#remove(id);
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
    return [...this.trains.values()].map((t) => this.serialize(t));
  }

  /** Changes since the last call. */
  drain() {
    const upserts = [...this.changed].map((id) => this.trains.get(id)).filter(Boolean).map((t) => this.serialize(t));
    const removes = [...this.removed];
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
    };
  }
}
