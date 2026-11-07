// Railway signals in Great Britain from OpenStreetMap (via the Overpass API), compacted for the map.
// Output: GeoJSON FeatureCollection of points with properties { r: ref (signal number), t: type, c: caption }
//   t: M = main (stop) signal, D = distant, R = repeater, S = shunt / position-light, B = stop board / other
import fs from 'node:fs/promises';
import path from 'node:path';

const OVERPASS = process.env.OVERPASS_URL || 'https://overpass-api.de/api/interpreter';
const USER_AGENT = 'Trakz/0.1 (live UK train map; https://github.com/kieranleyland/trakz)';

export const QUERY = `[out:json][timeout:300];
area["ISO3166-1"="GB"][admin_level=2]->.gb;
node["railway"="signal"](area.gb);
out body qt;`;

export async function fetchSignalsRaw() {
  const res = await fetch(OVERPASS, {
    method: 'POST',
    headers: { 'User-Agent': USER_AGENT, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: `data=${encodeURIComponent(QUERY)}`,
  });
  if (!res.ok) throw new Error(`Overpass HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
  return (await res.json()).elements || [];
}

export function classify(tags) {
  const has = (k) => tags[`railway:signal:${k}`] !== undefined && tags[`railway:signal:${k}`] !== 'no';
  if (has('main_repeated') || has('repeater') || has('distant_repeated')) return 'R';
  if (has('main') || has('combined')) return 'M';
  if (has('distant')) return 'D';
  if (has('shunting') || has('minor')) return 'S';
  return 'B';
}

export function compact(elements) {
  const features = [];
  for (const e of elements) {
    if (e.type !== 'node' || typeof e.lat !== 'number') continue;
    const t = e.tags || {};
    const props = { t: classify(t) };
    if (t.ref) props.r = t.ref;
    if (t['railway:signal:direction']) props.d = t['railway:signal:direction'][0];
    features.push({ type: 'Feature', geometry: { type: 'Point', coordinates: [+e.lon.toFixed(6), +e.lat.toFixed(6)] }, properties: props });
  }
  return { type: 'FeatureCollection', features };
}

export async function writeSignals(outDir, cacheFile) {
  let elements;
  try {
    const st = await fs.stat(cacheFile);
    if (Date.now() - st.mtimeMs < 7 * 86_400_000) elements = JSON.parse(await fs.readFile(cacheFile, 'utf8'));
  } catch { /* fetch */ }
  if (!elements) {
    elements = await fetchSignalsRaw();
    await fs.mkdir(path.dirname(cacheFile), { recursive: true });
    await fs.writeFile(cacheFile, JSON.stringify(elements));
  }
  const fc = compact(elements);
  await fs.mkdir(path.join(outDir, 'data'), { recursive: true });
  await fs.writeFile(path.join(outDir, 'data', 'signals.json'), JSON.stringify(fc));
  return fc.features.length;
}
