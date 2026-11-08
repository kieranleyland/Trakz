// GB railway running lines from OpenStreetMap (Overpass), turned into a routable graph split into
// small grid tiles the browser loads on demand to animate trains along the track.
//
// Output: rail/index.json { cell, cells: ["x_y", ...] } and rail/<x>_<y>.json { e: [[a, b, lon, lat, lon, lat, ...], ...] }
//   Each edge runs between two graph vertices a and b (OSM node ids of junctions / way ends);
//   an edge is written to every cell its bounding box touches.
import fs from 'node:fs/promises';
import path from 'node:path';

const OVERPASS = process.env.OVERPASS_URL || 'https://overpass-api.de/api/interpreter';
const USER_AGENT = 'Trakz/0.1 (live UK train map; https://github.com/kieranleyland/trakz)';
export const CELL = 0.2; // degrees

// Running lines only: no sidings, yards or spurs (crossovers kept: they join parallel tracks)
export const QUERY = `[out:json][timeout:900][maxsize:2000000000];
area["ISO3166-1"="GB"][admin_level=2]->.gb;
way["railway"="rail"](area.gb)["service"!~"siding|yard|spur"];
out body;
>;
out skel qt;`;

export async function fetchRailRaw() {
  const res = await fetch(OVERPASS, {
    method: 'POST',
    headers: { 'User-Agent': USER_AGENT, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: `data=${encodeURIComponent(QUERY)}`,
  });
  if (!res.ok) throw new Error(`Overpass HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
  return res.json();
}

const R = 6371000;
function meters(a, b) {
  const x = ((b[0] - a[0]) * Math.PI / 180) * Math.cos(((a[1] + b[1]) / 2) * Math.PI / 180);
  const y = (b[1] - a[1]) * Math.PI / 180;
  return Math.sqrt(x * x + y * y) * R;
}

// Douglas-Peucker in a local metric frame
function simplify(pts, tol) {
  if (pts.length <= 2) return pts;
  const lat0 = pts[0][1] * Math.PI / 180;
  const xy = pts.map(([lon, lat]) => [lon * Math.cos(lat0) * 111320, lat * 110540]);
  const keep = new Uint8Array(pts.length);
  keep[0] = keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [i, j] = stack.pop();
    const [ax, ay] = xy[i];
    const [bx, by] = xy[j];
    const dx = bx - ax, dy = by - ay;
    const len2 = dx * dx + dy * dy || 1e-9;
    let best = -1, bestD = tol;
    for (let k = i + 1; k < j; k++) {
      const t = Math.max(0, Math.min(1, ((xy[k][0] - ax) * dx + (xy[k][1] - ay) * dy) / len2));
      const d = Math.hypot(xy[k][0] - ax - t * dx, xy[k][1] - ay - t * dy);
      if (d > bestD) { bestD = d; best = k; }
    }
    if (best >= 0) { keep[best] = 1; stack.push([i, best], [best, j]); }
  }
  return pts.filter((_, k) => keep[k]);
}

/** Build graph edges (junction to junction) from Overpass elements. */
export function buildEdges(elements, { tolerance = 8 } = {}) {
  const coords = new Map();
  const ways = [];
  for (const e of elements) {
    if (e.type === 'node') coords.set(e.id, [e.lon, e.lat]);
    else if (e.type === 'way' && e.nodes?.length > 1) ways.push(e.nodes);
  }
  // Vertices: way ends and any node used by more than one way (junctions)
  const uses = new Map();
  for (const nodes of ways) {
    for (const n of new Set(nodes)) uses.set(n, (uses.get(n) || 0) + 1);
  }
  const edges = [];
  for (const nodes of ways) {
    let start = 0;
    for (let i = 1; i < nodes.length; i++) {
      const isVertex = i === nodes.length - 1 || uses.get(nodes[i]) > 1;
      if (!isVertex) continue;
      const pts = nodes.slice(start, i + 1).map((n) => coords.get(n)).filter(Boolean);
      if (pts.length >= 2) edges.push({ a: nodes[start], b: nodes[i], pts: simplify(pts, tolerance) });
      start = i;
    }
  }
  return edges;
}

const cellOf = (lon, lat) => `${Math.floor(lon / CELL)}_${Math.floor(lat / CELL)}`;

export function tileEdges(edges) {
  const cells = new Map();
  for (const { a, b, pts } of edges) {
    const flat = [a, b];
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const [lon, lat] of pts) {
      flat.push(+lon.toFixed(5), +lat.toFixed(5));
      minX = Math.min(minX, lon); maxX = Math.max(maxX, lon); minY = Math.min(minY, lat); maxY = Math.max(maxY, lat);
    }
    for (let x = Math.floor(minX / CELL); x <= Math.floor(maxX / CELL); x++) {
      for (let y = Math.floor(minY / CELL); y <= Math.floor(maxY / CELL); y++) {
        const k = `${x}_${y}`;
        if (!cells.has(k)) cells.set(k, []);
        cells.get(k).push(flat);
      }
    }
  }
  return cells;
}

export async function writeRail(outDir, cacheFile) {
  let elements;
  try {
    const st = await fs.stat(cacheFile);
    if (Date.now() - st.mtimeMs < 8 * 86_400_000) elements = JSON.parse(await fs.readFile(cacheFile, 'utf8'));
  } catch { /* fetch */ }
  if (!elements) {
    elements = (await fetchRailRaw()).elements || [];
    await fs.mkdir(path.dirname(cacheFile), { recursive: true });
    await fs.writeFile(cacheFile, JSON.stringify(elements));
  }
  const edges = buildEdges(elements);
  const cells = tileEdges(edges);
  const dir = path.join(outDir, 'rail');
  await fs.mkdir(dir, { recursive: true });
  let bytes = 0;
  for (const [k, list] of cells) {
    const s = JSON.stringify({ e: list });
    bytes += s.length;
    await fs.writeFile(path.join(dir, `${k}.json`), s);
  }
  await fs.writeFile(path.join(dir, 'index.json'), JSON.stringify({ cell: CELL, cells: [...cells.keys()] }));
  return { edges: edges.length, cells: cells.size, mb: +(bytes / 1e6).toFixed(1) };
}
export { cellOf, meters };
