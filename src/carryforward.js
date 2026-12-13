// When Network Rail's downloads fail and no cached copy exists, reuse the files the live site
// already serves (location index, station list, still-current timetable days), so a deploy keeps
// what users already have instead of failing.
import fs from 'node:fs/promises';
import path from 'node:path';

async function get(base, rel) {
  const res = await fetch(`${base}/${rel}`, { signal: AbortSignal.timeout(30_000) });
  if (!res.ok) return null;
  return Buffer.from(await res.arrayBuffer());
}

async function pool(items, n, fn) {
  let i = 0;
  await Promise.all(Array.from({ length: n }, async () => { while (i < items.length) await fn(items[i++]); }));
}

export async function carryForwardData(base, dist) {
  let n = 0;
  for (const rel of ['data/locations.json', 'data/stations.json']) {
    const buf = await get(base, rel);
    if (buf) {
      await fs.mkdir(path.join(dist, path.dirname(rel)), { recursive: true });
      await fs.writeFile(path.join(dist, rel), buf);
      n++;
    }
  }
  return n;
}

/** Copy timetable days that are still wanted. Returns the dates carried. */
export async function carryForwardTimetable(base, dist, wantDates) {
  const idx = await get(base, 'tt/index.json');
  if (!idx) return [];
  const { dates = [] } = JSON.parse(idx.toString());
  const keep = dates.filter((d) => wantDates.includes(d));
  if (!keep.length) return [];
  const stations = JSON.parse((await get(base, 'data/stations.json'))?.toString() || '[]');
  const buckets = [];
  for (const a of 'ABCDEFGHIJKLMNOPQRSTUVWXYZ') for (const b of '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ ') buckets.push(`${a}${b}`.trim());
  for (const d of keep) {
    const files = [`tt/${d}/hc.json`, `tt/${d}/hcf.json`, ...stations.map((s) => `tt/${d}/st/${s.c}.json`), ...buckets.map((k) => `tt/${d}/uid/${k}.json`)];
    await fs.mkdir(path.join(dist, 'tt', d, 'st'), { recursive: true });
    await fs.mkdir(path.join(dist, 'tt', d, 'uid'), { recursive: true });
    await pool(files, 24, async (rel) => {
      const buf = await get(base, rel).catch(() => null);
      if (buf) await fs.writeFile(path.join(dist, rel), buf);
    });
  }
  await fs.writeFile(path.join(dist, 'tt', 'index.json'), JSON.stringify({ built: new Date().toISOString(), dates: keep, carriedForward: true }));
  return keep;
}
