// Which side of the train a platform is on, from OpenStreetMap: platforms tagged with their number (ref) and
// the tracks through stations tagged with the platform they serve (railway:track_ref). For each station and
// platform we find that track and which side of it the platform lies, against the way's drawing direction.
// The site turns that into "doors open on the left / right" for the direction the train is going.
// Only where both are mapped and agree; anything unclear is left out. A third value, when known, says where
// the ways off the platform are along it: S start, M middle, E end (start to end in the bearing direction).
//   node scripts/platform-sides.js [out.json]  ->  { CRS: { platform: [bearingDeg, 'L' | 'R' | 'B'] } }
import fs from 'node:fs/promises';

const MIRRORS = process.env.OVERPASS_URL ? [process.env.OVERPASS_URL] : ['https://overpass-api.de/api/interpreter', 'https://overpass.private.coffee/api/interpreter', 'https://maps.mail.ru/osm/tools/overpass/api/interpreter'];
const USER_AGENT = 'Trakz/0.1 (UK train times; https://github.com/kieranleyland/trakz)';
const OUT = process.argv[2] || 'public/data/sides.json';
const NEAR_STATION_M = 700; // platforms and tracks this close to a station's point belong to it
const TOUCH_M = 9; // a platform edge this close to a track serves it
const ONLY = (process.env.ONLY || '').split(',').filter(Boolean);

const R = 6371000;
const rad = (d) => (d * Math.PI) / 180;
/** Local metres east/north of (lat0, lon0). */
const xy = (lat0, lon0) => (lat, lon) => [rad(lon - lon0) * R * Math.cos(rad(lat0)), rad(lat - lat0) * R];
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
function segDist(p, a, b) {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const L = dx * dx + dy * dy;
  const t = L ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / L)) : 0;
  return { d: Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy)), t };
}
const refs = (s) => String(s || '').split(/\s*[;,/]\s*|\s+and\s+|\s*&\s*/i).map((x) => x.trim().toUpperCase()).filter(Boolean);

async function overpass(q) {
  for (let i = 0; i < 6; i++) {
    const url = MIRRORS[i % MIRRORS.length];
    try {
      const res = await fetch(url, { method: 'POST', headers: { 'user-agent': USER_AGENT, 'content-type': 'application/x-www-form-urlencoded' }, body: `data=${encodeURIComponent(q)}`, signal: AbortSignal.timeout(330_000) });
      const text = await res.text();
      let j = null;
      try { j = JSON.parse(text); } catch {}
      // Overpass can answer 200 with an XML error, or JSON cut short with a runtime error in remark
      if (res.ok && j && !/error/i.test(j.remark || '')) return j;
      console.log(`${new URL(url).host} ${res.status}${j?.remark ? ` ${j.remark.slice(0, 80)}` : j ? '' : ' not JSON'}, retrying`);
    } catch (e) { console.log(`${new URL(url).host} ${e.message}, retrying`); }
    await new Promise((r) => setTimeout(r, 10_000 * (i + 1)));
  }
  return null;
}

const stations = await (await fetch('https://trakz.pages.dev/data/stations.json')).json();
// Tiles of half a degree around the stations we want, one Overpass query each (one query for all of Britain times out)
const want = stations.filter((st) => Number.isFinite(st.la) && (!ONLY.length || ONLY.includes(st.c)));
const tiles = [...new Set(want.map((st) => `${Math.floor(st.la * 2) / 2},${Math.floor(st.lo * 2) / 2}`))];
console.log(`${tiles.length} tiles`);
const t0 = Date.now();
const seen = new Map();
const failed = new Set();
const tileOf = (st) => `${Math.floor(st.la * 2) / 2},${Math.floor(st.lo * 2) / 2}`;
for (const [n, tile] of tiles.entries()) {
  const [la, lo] = tile.split(',').map(Number);
  const box = `${la - 0.01},${lo - 0.015},${la + 0.51},${lo + 0.515}`;
  const r = await overpass(`[out:json][timeout:300];
(
  way["railway"="platform"]["ref"](${box});
  way["public_transport"="platform"]["train"="yes"]["ref"](${box});
  way["railway"="platform_edge"]["ref"](${box});
)->.p;
.p out geom;
way(around.p:15)["railway"~"^(rail|light_rail)$"];
out geom;
way(around.p:4)["highway"~"^(footway|steps|path|pedestrian|corridor|elevator)$"];
out geom;
node(around.p:4)["highway"="elevator"];
out;`);
  if (!r) { failed.add(tile); console.log(`tile ${tile} failed, keeping last month's data there`); continue; }
  for (const e of r.elements || []) seen.set(`${e.type}${e.id}`, e);
  if (n % 10 === 9) console.log(`${n + 1}/${tiles.length} tiles`);
  await new Promise((res) => setTimeout(res, 1500));
}
const raw = { elements: [...seen.values()] };
const els = raw.elements || [];
console.log(`overpass: ${els.length} ways in ${((Date.now() - t0) / 1000).toFixed(0)} s`);
const isPlat = (e) => ['platform', 'platform_edge'].includes(e.tags?.railway) || e.tags?.public_transport === 'platform';
const plats = els.filter(isPlat);
// Ways off the platform: footpaths, steps, lifts (to find where the exits are along it)
const walks = els.filter((e) => e.type === 'way' && /^(footway|steps|path|pedestrian|corridor|elevator)$/.test(e.tags?.highway || '') && e.tags?.railway !== 'platform' && e.tags?.public_transport !== 'platform');
const lifts = els.filter((e) => e.type === 'node' && e.tags?.highway === 'elevator').map((e) => ({ ...e, geometry: [{ lat: e.lat, lon: e.lon }] }));
const tracks = els.filter((e) => !isPlat(e) && /^(rail|light_rail)$/.test(e.tags?.railway || '') && !/^(siding|yard|spur)$/.test(e.tags?.service || ''));
const mid = (e) => { const g = e.geometry; const lat = g.reduce((s, p) => s + p.lat, 0) / g.length; const lon = g.reduce((s, p) => s + p.lon, 0) / g.length; return { lat, lon }; };
// A coarse grid so each station only looks at what's near it
const grid = new Map();
const cell = (lat, lon) => `${Math.floor(lat * 50)},${Math.floor(lon * 30)}`;
for (const e of [...plats, ...tracks, ...walks, ...lifts]) { const m = mid(e); e.mid = m; const k = cell(m.lat, m.lon); if (!grid.has(k)) grid.set(k, []); grid.get(k).push(e); }
const near = (lat, lon) => { const out = []; const a = Math.floor(lat * 50), b = Math.floor(lon * 30); for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) out.push(...(grid.get(`${a + i},${b + j}`) || [])); return out; };

/** Points every 3 m along a shape's outline. */
function samples(pts) {
  const out = [];
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i], b = pts[i + 1], L = dist(a, b), n = Math.max(1, Math.ceil(L / 3));
    for (let k = 0; k < n; k++) out.push([a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n]);
  }
  out.push(pts[pts.length - 1]);
  return out;
}
const MIN_RUN_M = 30; // a platform must run beside the track for this long
/** Where a platform runs beside a track: which side of the track (by the way's direction) and its bearing there. */
function beside(p, t) {
  let l = 0, r = 0, bx = 0, by = 0;
  for (const q of p.smp) {
    let best = null;
    for (let i = 0; i < t.pts.length - 1; i++) { const s = segDist(q, t.pts[i], t.pts[i + 1]); if (!best || s.d < best.d) best = { d: s.d, i, t: s.t }; }
    if (!best || best.d > TOUCH_M || best.d < 0.5 || best.t <= 0 || best.t >= 1) continue;
    const a = t.pts[best.i], b = t.pts[best.i + 1];
    const cross = (b[0] - a[0]) * (q[1] - a[1]) - (b[1] - a[1]) * (q[0] - a[0]);
    if (cross > 0) l += 1; else r += 1;
    const L = dist(a, b); bx += (b[0] - a[0]) / L; by += (b[1] - a[1]) / L;
  }
  const n = l + r;
  if (n * 3 < MIN_RUN_M) return null;
  if (Math.min(l, r) > n * 0.15) return { unclear: true };
  return { side: l > r ? 'L' : 'R', bearing: ((Math.atan2(bx, by) * 180) / Math.PI + 360) % 360, n };
}

function inside(q, pts) {
  let c = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const a = pts[i], b = pts[j];
    if ((a[1] > q[1]) !== (b[1] > q[1]) && q[0] < ((b[0] - a[0]) * (q[1] - a[1])) / (b[1] - a[1]) + a[0]) c = !c;
  }
  return c;
}
const edgeDist = (q, pts) => { let d = Infinity; for (let i = 0; i < pts.length - 1; i++) d = Math.min(d, segDist(q, pts[i], pts[i + 1]).d); return d; };
const closed = (pts) => pts.length > 3 && dist(pts[0], pts[pts.length - 1]) < 0.5;
/** How far a point is from a platform shape (0 inside an area). */
const offPlat = (q, p) => (closed(p.pts) && inside(q, p.pts) ? 0 : Math.max(0, edgeDist(q, p.pts) - (closed(p.pts) ? 0 : 3)));
/**
 * Where the ways off a platform are, along it: S (start), M (middle), E (end), with start and end by the bearing.
 * Steps and lifts on the platform, and paths that lead off it, are exits. Paths that just run along it are not.
 */
function exitsOf(shapes, walksHere, liftsHere, bearing) {
  const u = [Math.sin(rad(bearing)), Math.cos(rad(bearing))];
  const zones = new Set();
  for (const p of shapes) {
    const pr = p.pts.map((q) => q[0] * u[0] + q[1] * u[1]);
    const lo = Math.min(...pr), hi = Math.max(...pr);
    if (hi - lo < 40) continue;
    const at = (q) => { const f = (q[0] * u[0] + q[1] * u[1] - lo) / (hi - lo); zones.add(f < 1 / 3 ? 'S' : f > 2 / 3 ? 'E' : 'M'); };
    for (const w of walksHere) {
      const near = w.pts.map((q) => offPlat(q, p) <= 2);
      if (!near.some(Boolean)) continue;
      if (/^(steps|elevator)$/.test(w.kind)) { const q = w.pts.filter((_, i) => near[i]); at([q.reduce((a, b) => a + b[0], 0) / q.length, q.reduce((a, b) => a + b[1], 0) / q.length]); continue; }
      for (let i = 0; i < w.pts.length; i++) {
        if (!near[i]) continue;
        const off = (j) => j >= 0 && j < w.pts.length && !near[j] && offPlat(w.pts[j], p) > 5;
        if (off(i - 1) || off(i + 1)) at(w.pts[i]);
      }
    }
    for (const q of liftsHere) if (offPlat(q, p) <= 2) at(q);
  }
  return ['S', 'M', 'E'].filter((z) => zones.has(z)).join('');
}

const result = {};
let found = 0, skipped = 0;
const why = {};
for (const st of stations) {
  if (!Number.isFinite(st.la) || (ONLY.length && !ONLY.includes(st.c))) continue;
  const P = xy(st.la, st.lo);
  const here = near(st.la, st.lo).filter((e) => dist(P(e.mid.lat, e.mid.lon), [0, 0]) <= NEAR_STATION_M);
  const pf = here.filter((e) => isPlat(e)).map((e) => { const pts = e.geometry.map((g) => P(g.lat, g.lon)); return { refs: refs(e.tags.ref), pts, smp: samples(pts) }; });
  const wk = here.filter((e) => walks.includes(e)).map((e) => ({ kind: e.tags.highway, pts: e.geometry.map((g) => P(g.lat, g.lon)) }));
  const lf = here.filter((e) => lifts.includes(e)).map((e) => P(e.lat, e.lon));
  const tr = here.filter((e) => tracks.includes(e)).map((e) => ({ refs: refs(e.tags['railway:track_ref']), pts: e.geometry.map((g) => P(g.lat, g.lon)) }));
  if (!pf.length || !tr.length) continue;
  const out = {};
  for (const ref of new Set(pf.flatMap((p) => p.refs))) {
    const numbered = tr.filter((t) => t.refs.length === 1 && t.refs[0] === ref);
    const hits = [];
    const used = new Set();
    let bad = false;
    for (const p of pf.filter((x) => x.refs.includes(ref))) {
      if (numbered.length) {
        // The track says which platform it serves
        for (const t of numbered) { const h = beside(p, t); if (h?.unclear) bad = true; else if (h) { hits.push(h); used.add(p); } }
      } else if (p.refs.length === 1) {
        // Tracks not numbered: the platform must run beside just one track, on one side of it
        const hs = tr.map((t) => beside(p, t)).filter(Boolean);
        if (hs.some((h) => h.unclear)) { bad = true; continue; }
        // several touching ways on the same line (way split mid-platform) are fine; tracks on both sides are not
        const b0 = hs[0]?.bearing;
        const ss = new Set(hs.map((h) => (Math.cos(rad(h.bearing - b0)) >= 0 ? h.side : h.side === 'L' ? 'R' : 'L')));
        if (ss.size > 1) { bad = true; continue; }
        hits.push(...hs);
        if (hs.length) used.add(p);
      }
    }
    if (!hits.length) continue;
    // All on one side (after lining their bearings up), or both sides; tracks that disagree are left out
    const b0 = hits[0].bearing;
    const sides = new Set(hits.map((h) => (Math.cos(rad(h.bearing - b0)) >= 0 ? h.side : h.side === 'L' ? 'R' : 'L')));
    if (bad || hits.some((h) => Math.abs(Math.cos(rad(h.bearing - b0))) < 0.7)) { skipped += 1; (why[st.c] ??= []).push(ref); continue; }
    out[ref] = [Math.round(b0), sides.size > 1 ? 'B' : [...sides][0]];
    const ex = exitsOf([...used], wk, lf, b0);
    if (ex) out[ref].push(ex);
    found += 1;
  }
  // 5, 5A and 5B are one track: if their sides disagree, the mapping is wrong somewhere, so leave them all out
  const fam = new Map();
  for (const [ref, v] of Object.entries(out)) { const n = ref.match(/^\d+/)?.[0]; if (n) fam.set(n, [...(fam.get(n) || []), [ref, v]]); }
  for (const list of fam.values()) {
    const b0 = list[0][1][0];
    const ss = new Set(list.filter(([, v]) => v[1] !== 'B').map(([, v]) => (Math.cos(rad(v[0] - b0)) >= 0 ? v[1] : v[1] === 'L' ? 'R' : 'L')));
    if (ss.size > 1) for (const [ref] of list) { delete out[ref]; found -= 1; skipped += 1; (why[st.c] ??= []).push(ref); }
  }
  if (Object.keys(out).length) result[st.c] = out;
}
console.log(`${Object.keys(result).length} stations, ${found} platforms (${skipped} unclear, left out)`);
for (const c of ['NUN', 'CBG', 'BHM', 'EUS']) console.log(c, JSON.stringify(result[c] || null), 'unclear:', (why[c] || []).join(' '));
// Where a tile couldn't be fetched, keep what we had
if (failed.size) {
  const prev = JSON.parse(await fs.readFile(OUT, 'utf8').catch(() => '{}'));
  for (const st of want) if (failed.has(tileOf(st)) && prev[st.c]) result[st.c] = prev[st.c];
}
if (failed.size > tiles.length / 2) throw new Error(`${failed.size} of ${tiles.length} tiles failed`);
await fs.writeFile(OUT, JSON.stringify(result));
