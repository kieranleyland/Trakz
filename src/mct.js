// Minimum connection times at stations: the standard time National Rail journey planners allow to change
// trains (Stevenage 4 minutes, London King's Cross 15, ...). They are in the station file (MSN) of the
// timetable feed from the Rail Delivery Group, on the National Rail Data Portal (an account is needed:
// NRDP_USERNAME / NRDP_PASSWORD). Written to data/mct.json as { CRS: minutes }.
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);
const PORTAL = 'https://opendata.nationalrail.co.uk';

/**
 * Station records ('A') of an MSN file -> { CRS: minutes }. Fixed columns (RSPS5046): CRS in 50-52,
 * minimum change time in 64-65. Several TIPLOCs share a CRS: the station's own record (subsidiary CRS
 * equal to its CRS) wins, otherwise the largest time.
 */
export function parseMsn(text) {
  const out = {};
  const own = new Set();
  for (const line of String(text).split(/\r?\n/)) {
    if (line[0] !== 'A' || line.length < 65) continue;
    const crs = line.slice(49, 52).trim();
    const sub = line.slice(43, 46).trim();
    const m = Number(line.slice(63, 65).trim());
    if (!/^[A-Z]{3}$/.test(crs) || !Number.isInteger(m) || m < 0 || m > 60 || !line.slice(63, 65).trim()) continue;
    const isOwn = sub === crs;
    if (own.has(crs)) continue;
    if (isOwn && !own.has(crs)) { own.add(crs); out[crs] = m; continue; }
    out[crs] = Math.max(out[crs] ?? 0, m);
  }
  return out;
}

/**
 * TOC specific interchange times (TSI file): "CRS,arriving TOC,departing TOC,minutes,comment" ->
 * { "CRS|TL|TL": minutes }. They replace the station's time when changing between those companies.
 */
export function parseTsi(text) {
  const out = {};
  for (const line of String(text).split(/\r?\n/)) {
    const [crs, a, b, m] = line.split(',');
    const n = Number(m);
    if (/^[A-Z]{3}$/.test(crs || '') && /^[A-Z0-9]{2}$/.test(a || '') && /^[A-Z0-9]{2}$/.test(b || '') && Number.isInteger(n) && n >= 0 && n <= 60) out[`${crs}|${a}|${b}`] = n;
  }
  return out;
}

/** Download the timetable feed and read its MSN file; null when there's no account or it fails. */
export async function fetchMct({ username = process.env.NRDP_USERNAME, password = process.env.NRDP_PASSWORD } = {}) {
  if (!username || !password) return null;
  const auth = await fetch(`${PORTAL}/authenticate`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ username, password }).toString(),
  });
  if (!auth.ok) throw new Error(`National Rail Data Portal sign-in: HTTP ${auth.status}`);
  const { token } = await auth.json();
  if (!token) throw new Error('National Rail Data Portal sign-in: no token');
  const r = await fetch(`${PORTAL}/api/staticfeeds/3.0/timetable`, { headers: { 'X-Auth-Token': token } });
  if (!r.ok) throw new Error(`timetable feed: HTTP ${r.status}`);
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'mct-'));
  const zip = path.join(dir, 'ttf.zip');
  await fs.writeFile(zip, Buffer.from(await r.arrayBuffer()));
  const { stdout } = await run('unzip', ['-p', '-C', zip, '*.msn'], { maxBuffer: 64 * 1024 * 1024 });
  await fs.rm(dir, { recursive: true, force: true });
  const mct = parseMsn(stdout);
  if (Object.keys(mct).length < 1000) throw new Error(`MSN file: only ${Object.keys(mct).length} stations`);
  return mct;
}
