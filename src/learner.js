// Learns approximate positions for signal berths that have no location in SMART.
//
// When a train goes from one SMART-mapped location A to the next B, it passes a run of unmapped
// berths. We place each of those berths along the A→B line, part-way according to when the train
// entered it (blended with its order in the run). Positions are averaged over many trains, so
// the map fills in between stations and trains move smoothly instead of jumping.
import { haversineKm } from './locations.js';

const MAX_PATH = 80;          // ignore runs longer than this (likely mismatched)
const MAX_KM = 60;            // A and B further apart than this: probably not consecutive
const MAX_KMH = 260;          // implied speed sanity check
const MAX_WEIGHT = 10;        // running average weight cap (keeps adapting slowly)
const PERSIST_AT = new Set([1, 3, MAX_WEIGHT]);
const OUTLIER_KM = 4;         // once established, ignore observations this far from the estimate

export class BerthLearner {
  constructor() {
    this.map = new Map(); // key "AREA:BERTH" -> { lat, lon, n, label }
    this.dirty = new Set();
    this.forgotten = new Set();
    this.learnedRuns = 0;
  }

  get(key) {
    return this.map.get(key) || null;
  }

  get size() {
    return this.map.size;
  }

  /**
   * @param {{lat,lon,name,ts}} a  last mapped fix
   * @param {{lat,lon,name,ts}} b  new mapped fix
   * @param {Array<[string, number]>} path  berths entered between them: [key, ts]
   */
  learn(a, b, path) {
    const n = path.length;
    if (!n || n > MAX_PATH) return false;
    const km = haversineKm(a, b);
    if (km > MAX_KM) return false;
    const hours = (b.ts - a.ts) / 3600_000;
    if (hours <= 0 || (km > 1 && km / hours > MAX_KMH)) return false;
    const total = b.ts - a.ts;
    const label = a.name === b.name ? a.name : `${a.name} – ${b.name}`;
    path.forEach(([key, ts], i) => {
      const fIdx = (i + 1) / (n + 1);
      const fTime = Math.min(0.98, Math.max(0.02, (ts - a.ts) / total));
      const f = 0.5 * fIdx + 0.5 * fTime;
      this.#observe(key, a.lat + (b.lat - a.lat) * f, a.lon + (b.lon - a.lon) * f, label);
    });
    this.learnedRuns++;
    return true;
  }

  #observe(key, lat, lon, label) {
    const cur = this.map.get(key);
    if (!cur) {
      this.map.set(key, { lat, lon, n: 1, label });
      this.dirty.add(key);
      return;
    }
    if (haversineKm(cur, { lat, lon }) > OUTLIER_KM) {
      // Disagrees with what we know. With little evidence either way, start again from this one.
      if (cur.n < 3) {
        this.map.set(key, { lat, lon, n: 1, label });
        this.dirty.add(key);
      }
      return;
    }
    const w = Math.min(cur.n, MAX_WEIGHT);
    cur.lat = (cur.lat * w + lat) / (w + 1);
    cur.lon = (cur.lon * w + lon) / (w + 1);
    cur.n++;
    cur.label = label;
    if (PERSIST_AT.has(cur.n) || cur.n % 50 === 0) this.dirty.add(key);
  }

  /** Drop a learned position that keeps contradicting live movements. */
  forget(key) {
    if (this.map.delete(key)) this.forgotten.add(key);
  }

  takeForgotten() {
    const keys = [...this.forgotten];
    this.forgotten.clear();
    return keys;
  }

  /** Rows changed since last call: [key, lat, lon, n, label] */
  takeDirty() {
    const rows = [];
    for (const key of this.dirty) {
      const v = this.map.get(key);
      if (v) rows.push([key, v.lat, v.lon, v.n, v.label]);
    }
    this.dirty.clear();
    return rows;
  }

  all() {
    return [...this.map].map(([key, v]) => [key, v.lat, v.lon, v.n, v.label]);
  }

  load(rows) {
    for (const [key, lat, lon, n, label] of rows) this.map.set(key, { lat, lon, n, label });
  }
}
