// Routing along the railway: loads track tiles (built from OpenStreetMap) around two points and
// finds the shortest path along the track between them, so a train can be animated along the line.
import { getJSON } from './util.js';

const SNAP_M = 400;       // a position must be this close to a mapped track (station points can be off the line)
const MAX_DETOUR = 2.5;   // reject routes much longer than the straight line
const MAX_KM = 40;

let index = null;
const cells = new Map(); // "x_y" -> Promise(edges)

async function railIndex() {
  index ??= getJSON('/rail/index.json').then((d) => ({ cell: d.cell, set: new Set(d.cells) }), () => null);
  return index;
}

// Binary min-heap of [priority, value]
class Heap {
  constructor() { this.a = []; }
  get size() { return this.a.length; }
  push(item) {
    const a = this.a;
    a.push(item);
    let i = a.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (a[p][0] <= a[i][0]) break;
      [a[p], a[i]] = [a[i], a[p]];
      i = p;
    }
  }
  pop() {
    const a = this.a;
    const top = a[0];
    const last = a.pop();
    if (a.length) {
      a[0] = last;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1, r = l + 1;
        let m = i;
        if (l < a.length && a[l][0] < a[m][0]) m = l;
        if (r < a.length && a[r][0] < a[m][0]) m = r;
        if (m === i) break;
        [a[m], a[i]] = [a[i], a[m]];
        i = m;
      }
    }
    return top;
  }
}

const R = 6371000;
export function meters(a, b) {
  const x = ((b[0] - a[0]) * Math.PI / 180) * Math.cos(((a[1] + b[1]) / 2) * Math.PI / 180);
  const y = (b[1] - a[1]) * Math.PI / 180;
  return Math.sqrt(x * x + y * y) * R;
}

async function edgesAround(a, b) {
  const ix = await railIndex();
  if (!ix) return null;
  const pad = 0.03;
  const minX = Math.floor((Math.min(a[0], b[0]) - pad) / ix.cell);
  const maxX = Math.floor((Math.max(a[0], b[0]) + pad) / ix.cell);
  const minY = Math.floor((Math.min(a[1], b[1]) - pad) / ix.cell);
  const maxY = Math.floor((Math.max(a[1], b[1]) + pad) / ix.cell);
  if ((maxX - minX + 1) * (maxY - minY + 1) > 25) return null;
  const lists = [];
  for (let x = minX; x <= maxX; x++) {
    for (let y = minY; y <= maxY; y++) {
      const k = `${x}_${y}`;
      if (!ix.set.has(k)) continue;
      if (!cells.has(k)) cells.set(k, getJSON(`/rail/${k}.json`).then((d) => d.e, () => []));
      lists.push(cells.get(k));
    }
  }
  const seen = new Set();
  const edges = [];
  for (const list of await Promise.all(lists)) {
    for (const f of list) {
      const id = `${f[0]}|${f[1]}|${f[2]},${f[3]}|${f.length}`;
      if (seen.has(id)) continue;
      seen.add(id);
      const pts = [];
      for (let i = 2; i < f.length; i += 2) pts.push([f[i], f[i + 1]]);
      const cum = [0];
      for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + meters(pts[i - 1], pts[i]));
      edges.push({ a: f[0], b: f[1], pts, cum, len: cum.at(-1) });
    }
  }
  return edges;
}

/** Nearest point on any edge: { e, along, point, dist } */
function snap(edges, p, maxM = SNAP_M) {
  let best = null;
  const cosLat = Math.cos((p[1] * Math.PI) / 180);
  for (const e of edges) {
    for (let i = 1; i < e.pts.length; i++) {
      const [ax, ay] = e.pts[i - 1];
      const [bx, by] = e.pts[i];
      const dx = (bx - ax) * cosLat, dy = by - ay;
      const len2 = dx * dx + dy * dy;
      const t = len2 ? Math.max(0, Math.min(1, (((p[0] - ax) * cosLat) * dx + (p[1] - ay) * dy) / len2)) : 0;
      const q = [ax + (bx - ax) * t, ay + (by - ay) * t];
      const d = meters(p, q);
      if (!best || d < best.dist) best = { e, along: e.cum[i - 1] + t * (e.cum[i] - e.cum[i - 1]), point: q, dist: d, seg: i };
    }
  }
  return best && best.dist <= maxM ? best : null;
}

/** Nearest point on the track within maxM metres of p ([lon, lat]), or null. */
export async function snapPoint(p, maxM) {
  const edges = await edgesAround(p, p);
  if (!edges?.length) return null;
  return snap(edges, p, maxM)?.point || null;
}

/** Points of edge e between distances d1 and d2 (either direction). */
function slice(e, d1, d2) {
  const fwd = d2 >= d1;
  const lo = Math.min(d1, d2), hi = Math.max(d1, d2);
  const at = (d) => {
    let i = 1;
    while (i < e.cum.length - 1 && e.cum[i] < d) i++;
    const t = (d - e.cum[i - 1]) / ((e.cum[i] - e.cum[i - 1]) || 1);
    const [ax, ay] = e.pts[i - 1], [bx, by] = e.pts[i];
    return [ax + (bx - ax) * t, ay + (by - ay) * t];
  };
  const out = [at(lo)];
  for (let i = 0; i < e.pts.length; i++) if (e.cum[i] > lo && e.cum[i] < hi) out.push(e.pts[i]);
  out.push(at(hi));
  return fwd ? out : out.reverse();
}

/** Shortest path along the track from a to b ([lon, lat]); null if not possible / implausible. */
export async function route(a, b) {
  const straight = meters(a, b);
  if (straight < 20 || straight > MAX_KM * 1000) return null;
  const edges = await edgesAround(a, b);
  if (!edges?.length) return null;
  const sa = snap(edges, a);
  const sb = snap(edges, b);
  if (!sa || !sb) return null;

  let coords = null;
  let length = Infinity;
  if (sa.e === sb.e) {
    coords = slice(sa.e, sa.along, sb.along);
    length = Math.abs(sb.along - sa.along);
  }
  // Dijkstra over vertices (OSM junction nodes)
  const adj = new Map();
  const link = (v, e, toV) => { if (!adj.has(v)) adj.set(v, []); adj.get(v).push([e, toV]); };
  for (const e of edges) { link(e.a, e, e.b); link(e.b, e, e.a); }
  const dist = new Map([[sa.e.a, sa.along], [sa.e.b, sa.e.len - sa.along]]);
  const prev = new Map([[sa.e.a, null], [sa.e.b, null]]);
  const done = new Set();
  const heap = new Heap();
  heap.push([sa.along, sa.e.a]);
  heap.push([sa.e.len - sa.along, sa.e.b]);
  const limit = straight * MAX_DETOUR + 500;
  while (heap.size) {
    const [d, v] = heap.pop();
    if (d > limit) break; // everything left is further still
    if (done.has(v)) continue;
    done.add(v);
    for (const [e, w] of adj.get(v) || []) {
      const nd = d + e.len;
      if (nd <= limit && nd < (dist.get(w) ?? Infinity)) { dist.set(w, nd); prev.set(w, [v, e]); heap.push([nd, w]); }
    }
  }
  for (const [end, tail] of [[sb.e.a, sb.along], [sb.e.b, sb.e.len - sb.along]]) {
    const d = dist.get(end);
    if (d === undefined || d + tail >= length) continue;
    // Rebuild vertex path back to the start edge
    const parts = [];
    let v = end;
    while (prev.get(v)) {
      const [pv, e] = prev.get(v);
      parts.push(e.a === pv ? e.pts : [...e.pts].reverse());
      v = pv;
    }
    parts.reverse();
    const head = slice(sa.e, sa.along, v === sa.e.a ? 0 : sa.e.len);
    const end2 = slice(sb.e, end === sb.e.a ? 0 : sb.e.len, sb.along);
    coords = [...head, ...parts.flat(), ...end2];
    length = d + tail;
  }
  if (!coords || length > limit) return null;
  return coords;
}

/** Path helper: cumulative lengths, and point at fraction k (0..1). */
export function pathFn(coords) {
  const cum = [0];
  for (let i = 1; i < coords.length; i++) cum.push(cum[i - 1] + meters(coords[i - 1], coords[i]));
  const total = cum.at(-1) || 1;
  return (k) => {
    const d = k * total;
    let i = 1;
    while (i < cum.length - 1 && cum[i] < d) i++;
    const t = (d - cum[i - 1]) / ((cum[i] - cum[i - 1]) || 1);
    const [ax, ay] = coords[i - 1], [bx, by] = coords[i];
    return [ax + (bx - ax) * Math.min(1, Math.max(0, t)), ay + (by - ay) * Math.min(1, Math.max(0, t))];
  };
}

/** The railway lines leaving a station ([lon, lat]): the track joined to it, out to km along the line. */
export async function linesFrom(p, km = 12) {
  const dLat = km / 111, dLon = km / (111 * Math.cos((p[1] * Math.PI) / 180));
  const edges = await edgesAround([p[0] - dLon, p[1] - dLat], [p[0] + dLon, p[1] + dLat]);
  if (!edges?.length) return [];
  const s = snap(edges, p);
  if (!s) return [];
  const max = km * 1000;
  const by = new Map();
  for (const e of edges) for (const n of [e.a, e.b]) { if (!by.has(n)) by.set(n, []); by.get(n).push(e); }
  // Shortest distance along the track from the station to each junction
  const dist = new Map([[s.e.a, s.along], [s.e.b, s.e.len - s.along]]);
  const heap = new Heap();
  heap.push([s.along, s.e.a]); heap.push([s.e.len - s.along, s.e.b]);
  while (heap.size) {
    const [d, n] = heap.pop();
    if (d > dist.get(n) || d > max) continue;
    for (const e of by.get(n) || []) {
      const m = e.a === n ? e.b : e.a;
      const nd = d + e.len;
      if (nd < (dist.get(m) ?? Infinity)) { dist.set(m, nd); heap.push([nd, m]); }
    }
  }
  const out = [slice(s.e, 0, s.e.len)];
  for (const e of edges) {
    if (e === s.e) continue;
    const da = dist.get(e.a) ?? Infinity, db = dist.get(e.b) ?? Infinity;
    if (Math.min(da, db) >= max) continue;
    // Cut the far end at the distance reached
    out.push(da <= db ? slice(e, 0, Math.min(e.len, max - da)) : slice(e, e.len, Math.max(0, e.len - (max - db))));
  }
  return out.filter((l) => l.length > 1);
}
