// Fetches GB running lines from OpenStreetMap into data/osm-rail.json (used by the "Refresh map data" workflow).
import path from 'node:path';
import { config } from '../src/config.js';
import { refreshRailCache } from '../src/raillines.js';

const n = await refreshRailCache(path.join(config.dataDir, 'osm-rail.json'), { log: console.log, budgetMs: 110 * 60_000 });
console.log(`saved ${n} track ways`);
