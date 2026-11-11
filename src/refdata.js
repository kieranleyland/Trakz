// Downloads and caches Network Rail reference data:
//  - SMART: maps Train Describer berth steps to STANOX locations
//  - CORPUS: maps STANOX to TIPLOC / CRS codes and names
// Station coordinates come from the `uk-railway-stations` package (CRS -> lat/long).
import fs from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import { createRequire } from 'node:module';
import { config } from './config.js';

const require = createRequire(import.meta.url);

const FILES = {
  SMART: 'smart.json',
  CORPUS: 'corpus.json',
};

async function fileAgeDays(file) {
  try {
    const st = await fs.stat(file);
    return (Date.now() - st.mtimeMs) / 86_400_000;
  } catch {
    return Infinity;
  }
}

async function download(type) {
  const { username, password, supportingFileUrl } = config.nr;
  if (!username || !password) {
    throw new Error(`Cannot download ${type}: NR_USERNAME / NR_PASSWORD not set`);
  }
  const url = `${supportingFileUrl}?type=${type}`;
  const auth = Buffer.from(`${username}:${password}`).toString('base64');
  // Network Rail redirects to a signed S3 URL; fetch drops the Authorization header
  // on the cross-origin redirect, which is what S3 requires.
  const res = await fetch(url, { headers: { Authorization: `Basic ${auth}` }, redirect: 'follow' });
  if (!res.ok) throw new Error(`Downloading ${type} failed: HTTP ${res.status} ${res.statusText}`);
  let buf = Buffer.from(await res.arrayBuffer());
  if (buf[0] === 0x1f && buf[1] === 0x8b) buf = zlib.gunzipSync(buf);
  const json = JSON.parse(buf.toString('utf8'));
  return json;
}

async function loadOrFetch(type, { refresh = false } = {}) {
  await fs.mkdir(config.dataDir, { recursive: true });
  const file = path.join(config.dataDir, FILES[type]);
  const age = await fileAgeDays(file);
  const haveCreds = Boolean(config.nr.username && config.nr.password);
  // TRAKZ_REFRESH=1 (CI): always try to download; a cached copy is only the fallback
  refresh ||= process.env.TRAKZ_REFRESH === '1';
  if (haveCreds && (refresh || age > config.refdataMaxAgeDays)) {
    try {
      console.log(`[refdata] downloading ${type}...`);
      const json = await download(type);
      await fs.writeFile(file, JSON.stringify(json));
      console.log(`[refdata] saved ${type} to ${path.relative(config.root, file)}`);
      return json;
    } catch (err) {
      if (age === Infinity) throw err;
      console.warn(`[refdata] ${err.message}; using cached copy (${age.toFixed(1)} days old)`);
    }
  }
  if (age === Infinity) {
    console.warn(`[refdata] no ${type} data available (set NR_USERNAME/NR_PASSWORD to download it)`);
    return null;
  }
  return JSON.parse(await fs.readFile(file, 'utf8'));
}

export function loadStations() {
  // [{ stationName, lat, long, crsCode, constituentCountry }]
  return require('uk-railway-stations');
}

async function loadExtraLocations() {
  // Optional user-supplied coordinates for non-station TIPLOCs / STANOXes
  // (junctions, yards, signals): data/locations-extra.json
  // [{ "tiploc": "WMBY", "lat": 51.55, "lon": -0.29, "name": "Wembley Yard" }, { "stanox": "..." , ...}]
  const file = path.join(config.dataDir, 'locations-extra.json');
  try {
    return JSON.parse(await fs.readFile(file, 'utf8'));
  } catch {
    return [];
  }
}

export async function loadRefData(opts = {}) {
  const [smart, corpus, extra] = await Promise.all([
    loadOrFetch('SMART', opts),
    loadOrFetch('CORPUS', opts),
    loadExtraLocations(),
  ]);
  return {
    smart: smart?.BERTHDATA ?? [],
    corpus: corpus?.TIPLOCDATA ?? [],
    stations: loadStations(),
    extra,
  };
}

// CLI: `npm run refdata` forces a refresh
if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  loadRefData({ refresh: process.argv.includes('--refresh') })
    .then((d) => console.log(`[refdata] SMART rows: ${d.smart.length}, CORPUS rows: ${d.corpus.length}, stations: ${d.stations.length}`))
    .catch((err) => {
      console.error(err.message);
      process.exit(1);
    });
}
