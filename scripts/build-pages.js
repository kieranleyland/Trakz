// Builds the static site for Cloudflare Pages into dist/:
//   public/*                       -> dist/
//   node_modules/leaflet/dist/*    -> dist/vendor/leaflet/
//   SMART + CORPUS + stations      -> dist/data/locations.json (compact berth -> location index)
import fs from 'node:fs/promises';
import path from 'node:path';
import { config } from '../src/config.js';
import { loadRefData } from '../src/refdata.js';
import { compileLocations } from '../src/locations.js';

const dist = path.join(config.root, 'dist');
await fs.rm(dist, { recursive: true, force: true });
await fs.cp(config.publicDir, dist, { recursive: true });
await fs.cp(path.join(config.root, 'node_modules', 'leaflet', 'dist'), path.join(dist, 'vendor', 'leaflet'), { recursive: true });

const ref = await loadRefData();
const compact = compileLocations(ref);
await fs.mkdir(path.join(dist, 'data'), { recursive: true });
const out = path.join(dist, 'data', 'locations.json');
await fs.writeFile(out, JSON.stringify(compact));
const kb = Math.round((await fs.stat(out)).size / 1024);
console.log(`[build] location index: ${JSON.stringify(compact.stats)} (${kb} KB)`);
if (!compact.stats.berths) {
  const msg = '[build] location index is EMPTY: trains cannot be placed on the map. Provide NR_USERNAME/NR_PASSWORD at build time.';
  if (process.env.TRAKZ_REQUIRE_INDEX === '1') {
    console.error(msg);
    process.exit(1);
  }
  console.warn(msg);
}
console.log(`[build] wrote ${path.relative(config.root, dist)}/`);
