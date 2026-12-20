// One site: Trakz Journeys (planner, departures, train pages) at the root, and the live map at /map/.
// Runs after build-pages.js: moves the map's page and code from dist/ into dist/map/ (its data, /api, /tt,
// /rail and /tube stay at the root, which the map fetches by absolute path) and copies journeys/public in.
import fs from 'node:fs/promises';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const dist = path.join(root, 'dist');
const map = path.join(dist, 'map');
const MAP_FILES = ['index.html', 'js', 'style.css', 'sw.js', 'manifest.webmanifest', 'icons', 'favicon.svg', 'config.js', 'vendor'];

await fs.rm(map, { recursive: true, force: true });
await fs.mkdir(map, { recursive: true });
for (const f of MAP_FILES) {
  try { await fs.rename(path.join(dist, f), path.join(map, f)); } catch (e) { if (e.code !== 'ENOENT') throw e; }
}
// The map's service worker now lives at /map/: its app shell is under /map/ (the Tube network stays at the root)
const sw = path.join(map, 'sw.js');
try {
  const s = await fs.readFile(sw, 'utf8');
  const shell = s.match(/const SHELL = \[[\s\S]*?\];/)[0];
  await fs.writeFile(sw, s.replace(shell, shell.replace(/'\/(?!tube\/)([^']*)'/g, "'/map/$1'")));
} catch (e) { if (e.code !== 'ENOENT') throw e; }
await fs.cp(path.join(root, 'journeys', 'public'), dist, { recursive: true, force: true });
console.log('merged: Trakz Journeys at /, live map at /map/');
