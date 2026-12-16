// Builds the static site into dist/ (used by Cloudflare Pages and by the local server):
//   public/*                        -> dist/
//   node_modules/maplibre-gl/dist   -> dist/vendor/maplibre-gl/
//   config.js                       (Mapbox token from MAPBOX_TOKEN)
//   data/locations.json             berth -> location index for the feed hub (SMART + CORPUS)
//   data/stations.json              stations for the map and search
//   tt/                             timetables for yesterday, today and tomorrow (SCHEDULE)
import fs from 'node:fs/promises';
import path from 'node:path';
import { config } from '../src/config.js';
import { loadRefData } from '../src/refdata.js';
import { compileLocations } from '../src/locations.js';
import { buildTimetable, buildStationList, ukDate } from '../src/timetable.js';
import { writeSignals } from '../src/signals.js';
import { writeRail } from '../src/raillines.js';
import { carryForwardData, carryForwardTimetable } from '../src/carryforward.js';
import { withPorts } from '../src/ports.js';
import { fetchMct } from '../src/mct.js';

const previousSite = process.env.TRAKZ_PREVIOUS_SITE || ''; // e.g. https://trakz.pages.dev

const strict = process.env.TRAKZ_REQUIRE_INDEX === '1';
const fail = (msg) => {
  if (strict) {
    console.error(msg);
    process.exit(1);
  }
  console.warn(msg);
};

const dist = path.join(config.root, 'dist');
await fs.rm(dist, { recursive: true, force: true });
await fs.cp(config.publicDir, dist, { recursive: true });
// Map library: MapLibre (open source), with OpenFreeMap backgrounds: no key and no usage allowance
const ml = path.join(config.root, 'node_modules', 'maplibre-gl', 'dist');
await fs.mkdir(path.join(dist, 'vendor', 'maplibre-gl'), { recursive: true });
for (const f of ['maplibre-gl.js', 'maplibre-gl.css']) await fs.copyFile(path.join(ml, f), path.join(dist, 'vendor', 'maplibre-gl', f));
// Mapbox (as the site used before): its library and the public token, when MAPBOX_TOKEN is set; without it
// the map stays on MapLibre with OpenFreeMap. Trakz Journeys reads the token from /data/map.json.
const mb = path.join(config.root, 'node_modules', 'mapbox-gl', 'dist');
await fs.mkdir(path.join(dist, 'vendor', 'mapbox-gl'), { recursive: true });
for (const f of ['mapbox-gl.js', 'mapbox-gl.css']) await fs.copyFile(path.join(mb, f), path.join(dist, 'vendor', 'mapbox-gl', f));
const token = (process.env.MAPBOX_TOKEN || '').trim();
if (!token) console.warn('[build] MAPBOX_TOKEN is not set: the map uses OpenFreeMap backgrounds.');
await fs.writeFile(path.join(dist, 'config.js'), `window.TRAKZ_CONFIG = ${JSON.stringify(token ? { mapboxToken: token } : {})};\n`);
await fs.mkdir(path.join(dist, 'data'), { recursive: true });
await fs.writeFile(path.join(dist, 'data', 'map.json'), JSON.stringify(token ? { mapboxToken: token } : {}));

let ref;
try {
  ref = await loadRefData();
} catch (err) {
  console.warn(`[build] Network Rail reference data unavailable: ${err.message}${err.cause ? ` (${err.cause.code || err.cause.message})` : ''}`);
  ref = { smart: [], corpus: [], stations: (await import('../src/refdata.js')).loadStations(), extra: [] };
}

let signals = [];
if (process.env.TRAKZ_SKIP_SIGNALS !== '1') {
  try {
    signals = await writeSignals(dist, path.join(config.dataDir, 'osm-signals.json'));
    console.log(`[build] ${signals.length} signals from OpenStreetMap`);
  } catch (err) {
    console.warn(`[build] signals not built: ${err.message}`);
  }
}

// Track geometry so the selected train can be animated along the line (optional)
if (process.env.TRAKZ_SKIP_RAIL !== '1') {
  try {
    const r = await writeRail(dist, path.join(config.dataDir, 'osm-rail.json'), { fetch: process.env.TRAKZ_RAIL_FETCH !== '0' });
    console.log(`[build] rail lines: ${JSON.stringify(r)}`);
  } catch (err) {
    console.warn(`[build] rail lines not built (trains will move in straight lines): ${err.message}`);
  }
}

const compact = compileLocations({ ...ref, signals });
await fs.mkdir(path.join(dist, 'data'), { recursive: true });
let carried = false;
if (!compact.stats.berths && previousSite && (await carryForwardData(previousSite, dist))) {
  carried = true;
  console.warn(`[build] location index carried forward from ${previousSite}`);
} else {
  await fs.writeFile(path.join(dist, 'data', 'locations.json'), JSON.stringify(compact));
  console.log(`[build] location index: ${JSON.stringify(compact.stats)}`);
  if (!compact.stats.berths) fail('[build] location index is EMPTY: provide NR_USERNAME/NR_PASSWORD.');
}

let tiplocs;
if (process.env.TRAKZ_SKIP_TIMETABLE === '1') {
  console.warn('[build] timetable skipped (TRAKZ_SKIP_TIMETABLE=1)');
} else {
  try {
    const dates = [ukDate(-1), ukDate(0), ukDate(1)];
    // Four weeks ahead for the journey planner (Trakz Journeys)
    const ahead = Array.from({ length: 27 }, (_, i) => ukDate(i + 2));
    ({ tiplocs } = await buildTimetable({
      outDir: dist,
      dates,
      ahead,
      stations: withPorts(ref.stations),
      corpus: ref.corpus,
      file: process.env.TRAKZ_SCHEDULE_FILE || undefined,
    }));
  } catch (err) {
    const why = `${err.message}${err.cause ? ` (${err.cause.code || err.cause.message})` : ''}`;
    const kept = previousSite ? await carryForwardTimetable(previousSite, dist, [ukDate(-1), ukDate(0), ukDate(1)]) : [];
    if (kept.length) console.warn(`[build] timetable not built (${why}); carried forward ${kept.join(', ')} from ${previousSite}`);
    else fail(`[build] timetable not built: ${why}`);
  }
}
const n = carried && !tiplocs
  ? JSON.parse(await fs.readFile(path.join(dist, 'data', 'stations.json'), 'utf8')).length
  : await buildStationList({ outDir: dist, stations: withPorts(ref.stations), corpus: ref.corpus, tiplocs });
console.log(`[build] ${n} stations; wrote ${path.relative(config.root, dist)}/`);

// Minimum connection times (National Rail Data Portal timetable feed); else the last ones published
{
  const out = path.join(dist, 'data', 'mct.json');
  await fs.mkdir(path.dirname(out), { recursive: true });
  let mct = null;
  // The table kept in the repository (public/data/mct.json, from the Rail Delivery Group timetable's
  // station and interchange files) is used unless the feed can be fetched
  const kept = await fs.readFile(out, 'utf8').then(JSON.parse).catch(() => null);
  try { mct = await fetchMct(); } catch (err) { console.warn(`[build] minimum connection times: ${err.message}`); }
  if (mct) {
    await fs.writeFile(out, JSON.stringify(mct));
    console.log(`[build] minimum connection times for ${Object.keys(mct).length} stations (Stevenage ${mct.SVG ?? '?'} min)`);
  } else if (kept && Object.keys(kept).length >= 1000) {
    console.log(`[build] minimum connection times from the repository (${Object.keys(kept).length} stations, Stevenage ${kept.SVG ?? '?'} min)`);
  } else if (previousSite) {
    // Only a real table (the site answers unknown paths with its page)
    const old = await fetch(`${previousSite}/data/mct.json`).then((r) => (r.ok ? r.json() : null)).catch(() => null);
    if (old && typeof old === 'object' && Object.keys(old).length >= 1000) { await fs.writeFile(out, JSON.stringify(old)); console.log('[build] minimum connection times carried forward'); }
    else console.warn('[build] no minimum connection times yet (add NRDP_USERNAME and NRDP_PASSWORD secrets)');
  }
}
