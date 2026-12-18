// Which side of the train a platform is on, from OpenStreetMap: platforms tagged with their number (ref) and
// the tracks through stations tagged with the platform they serve (railway:track_ref). For each station and
// platform we find that track and which side of it the platform lies, against the way's drawing direction.
// The site turns that into "doors open on the left / right" for the direction the train is going.
// Only where both are mapped and agree; anything unclear is left out.
//   node scripts/platform-sides.js [out.json]  ->  { CRS: { platform: [bearingDeg, 'L' | 'R' | 'B'] } }
import fs from 'node:fs/promises';

const OVERPASS = process.env.OVERPASS_URL || 'https://overpass-api.de/api/interpreter';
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
  for (let i = 0; i < 4; i++) {
    const res = await fetch(OVERPASS, { method: 'POST', headers: { 'user-agent': USER_AGENT, 'content-type': 'application/x-www-form-urlencoded' }, body: `data=${encodeURIComponent(q)}` });
    if (res.ok) return res.json();
    console.log(`overpass ${res.status}, retrying`);
    await new Promise((r) => setTimeout(r, 30_000 * (i + 1)));
  }
  throw new Error('overpass failed');
}

const stations = await (await fetch('https://trakz.pages.dev/data/stations.json')).json();
const box = '49.8,-8.7,60.95,1.9';
const t0 = Date.now();
const raw = await overpass(`[out:json][timeout:900][maxsize:1073741824];
(
  way["railway"="platform"]["ref"](${box});
  way["public_transport"="platform"]["train"="yes"]["ref"](${box});
  way["railway"~"^(rail|light_rail)$"]["railway:track_ref"](${box});
);
out geom;`);
const els = raw.elements || [];
console.log(`overpass: ${els.length} ways in ${((Date.now() - t0) / 1000).toFixed(0)} s`);
const plats = els.filter((e) => e.tags?.railway === 'platform' || e.tags?.public_transport === 'platform');
const tracks = els.filter((e) => e.tags?.['railway:track_ref'] && e.tags?.railway !== 'platform');
const mid = (e) => { const g = e.geometry; const lat = g.reduce((s, p) => s + p.lat, 0) / g.length; const lon = g.reduce((s, p) => s + p.lon, 0) / g.length; return { lat, lon }; };
// A coarse grid so each station only looks at what's near it
const grid = new Map();
const cell = (lat, lon) => `${Math.floor(lat * 50)},${Math.floor(lon * 30)}`;
for (const e of [...plats, ...tracks]) { const m = mid(e); e.mid = m; const k = cell(m.lat, m.lon); if (!grid.has(k)) grid.set(k, []); grid.get(k).push(e); }
const near = (lat, lon) => { const out = []; const a = Math.floor(lat * 50), b = Math.floor(lon * 30); for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) out.push(...(grid.get(`${a + i},${b + j}`) || [])); return out; };

const result = {};
let found = 0, skipped = 0;
for (const st of stations) {
  if (!Number.isFinite(st.la) || (ONLY.length && !ONLY.includes(st.c))) continue;
  const P = xy(st.la, st.lo);
  const here = near(st.la, st.lo).filter((e) => dist(P(e.mid.lat, e.mid.lon), [0, 0]) <= NEAR_STATION_M);
  const pf = here.filter((e) => plats.includes(e)).map((e) => ({ refs: refs(e.tags.ref), pts: e.geometry.map((g) => P(g.lat, g.lon)) }));
  const tr = here.filter((e) => tracks.includes(e)).map((e) => ({ refs: refs(e.tags['railway:track_ref']), pts: e.geometry.map((g) => P(g.lat, g.lon)) }));
  if (!pf.length || !tr.length) continue;
  const out = {};
  for (const ref of new Set(pf.flatMap((p) => p.refs))) {
    const ts = tr.filter((t) => t.refs.length === 1 && t.refs[0] === ref);
    const ps = pf.filter((p) => p.refs.includes(ref));
    // Each platform shape with this number, beside a track with this number: which side, and the track's bearing there
    const hits = [];
    for (const t of ts) for (const p of ps) {
      let best = null;
      for (const q of p.pts) for (let i = 0; i < t.pts.length - 1; i++) {
        const s = segDist(q, t.pts[i], t.pts[i + 1]);
        if (!best || s.d < best.d) best = { d: s.d, i };
      }
      if (!best || best.d > TOUCH_M) continue;
      const a = t.pts[best.i], b = t.pts[best.i + 1];
      const c = p.pts.reduce((s, q) => [s[0] + q[0] / p.pts.length, s[1] + q[1] / p.pts.length], [0, 0]);
      const cross = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
      const bearing = (Math.atan2(b[0] - a[0], b[1] - a[1]) * 180) / Math.PI;
      hits.push({ side: cross > 0 ? 'L' : 'R', bearing: (bearing + 360) % 360 });
    }
    if (!hits.length) continue;
    // All on one side (after lining their bearings up), or both sides; tracks that disagree are left out
    const b0 = hits[0].bearing;
    const sides = new Set(hits.map((h) => { const same = Math.cos(rad(h.bearing - b0)) >= 0; return same ? h.side : h.side === 'L' ? 'R' : 'L'; }));
    if (hits.some((h) => Math.abs(Math.cos(rad(h.bearing - b0))) < 0.7)) { skipped += 1; continue; }
    out[ref] = [Math.round(b0), sides.size > 1 ? 'B' : [...sides][0]];
    found += 1;
  }
  if (Object.keys(out).length) result[st.c] = out;
}
console.log(`${Object.keys(result).length} stations, ${found} platforms (${skipped} unclear, left out)`);
for (const c of ['NUN', 'CBG', 'BHM', 'EUS']) console.log(c, JSON.stringify(result[c] || null));
await fs.writeFile(OUT, JSON.stringify(result));
