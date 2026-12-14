// Builds lookup tables that turn TD berths into geographic positions.
//
// Chain: (TD area, berth / berth step) --SMART--> STANOX --CORPUS--> CRS --stations--> lat/lon
// SMART rows describe a step FROMBERTH -> TOBERTH in a TD area that corresponds to a train
// arriving at / departing from / passing a STANOX. A berth's position is derived from the
// STANOXes of the steps that enter or leave it.

import { linkSignalsToBerths, berthNumber } from './signalberths.js';

const normStanox = (s) => {
  const t = String(s ?? '').trim();
  if (!/^\d+$/.test(t)) return '';
  return String(Number(t));
};
const clean = (s) => String(s ?? '').trim();

export function titleCase(s) {
  return clean(s)
    .toLowerCase()
    .replace(/\b([a-z])/g, (m) => m.toUpperCase())
    .replace(/\b(Jn|Jcn)\b/g, 'Junction');
}

function haversineKm(a, b) {
  const R = 6371;
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLon = toRad(b.lon - a.lon);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
export { haversineKm };

/**
 * Compile reference data into a compact, JSON-serialisable index:
 * { v, locs: [[lat, lon, name, crs, platform]], steps: {"TD:FROM:TO": i}, berths: {"TD:BERTH": i}, stats }
 */
export function compileLocations({ smart = [], corpus = [], stations = [], extra = [], signals = [] }) {
  // CRS -> station
  const byCrs = new Map();
  for (const s of stations) {
    if (s.crsCode && Number.isFinite(s.lat) && Number.isFinite(s.long)) {
      byCrs.set(s.crsCode.toUpperCase(), { lat: s.lat, lon: s.long, name: s.stationName });
    }
  }

  const extraByTiploc = new Map();
  const extraByStanox = new Map();
  for (const e of extra) {
    if (!Number.isFinite(e.lat) || !Number.isFinite(e.lon)) continue;
    if (e.tiploc) extraByTiploc.set(clean(e.tiploc).toUpperCase(), e);
    if (e.stanox) extraByStanox.set(normStanox(e.stanox), e);
  }

  // STANOX -> { lat, lon, name, crs }
  const stanoxLoc = new Map();
  const stanoxName = new Map();
  for (const row of corpus) {
    const stanox = normStanox(row.STANOX);
    if (!stanox) continue;
    const name = titleCase(row.NLCDESC || row.NLCDESC16);
    if (name && !stanoxName.has(stanox)) stanoxName.set(stanox, name);
    if (stanoxLoc.has(stanox)) continue;
    const crs = clean(row['3ALPHA']).toUpperCase();
    const tiploc = clean(row.TIPLOC).toUpperCase();
    const st = crs ? byCrs.get(crs) : undefined;
    if (st) {
      stanoxLoc.set(stanox, { lat: st.lat, lon: st.lon, name: st.name, crs });
    } else if (tiploc && extraByTiploc.has(tiploc)) {
      const e = extraByTiploc.get(tiploc);
      stanoxLoc.set(stanox, { lat: e.lat, lon: e.lon, name: e.name || name || tiploc });
    }
  }
  for (const [stanox, e] of extraByStanox) {
    if (!stanoxLoc.has(stanox)) stanoxLoc.set(stanox, { lat: e.lat, lon: e.lon, name: e.name || stanoxName.get(stanox) || stanox });
  }

  // Interned location table (one entry per STANOX + platform)
  const locs = [];
  const locIdx = new Map();
  const intern = (stanox, platform) => {
    const key = `${stanox}|${platform}`;
    let i = locIdx.get(key);
    if (i === undefined) {
      const b = stanoxLoc.get(stanox);
      i = locs.length;
      locs.push([b.lat, b.lon, b.name, b.crs || '', platform || '']);
      locIdx.set(key, i);
    }
    return i;
  };

  const steps = {};
  const berthCandidates = new Map(); // "TD:BERTH" -> [{stanox, platform}]
  const addCandidate = (key, c) => {
    if (!berthCandidates.has(key)) berthCandidates.set(key, []);
    berthCandidates.get(key).push(c);
  };

  for (const row of smart) {
    const td = clean(row.TD);
    const from = clean(row.FROMBERTH);
    const to = clean(row.TOBERTH);
    const stanox = normStanox(row.STANOX);
    if (!td || !stanox || !stanoxLoc.has(stanox)) continue;
    const platform = clean(row.PLATFORM);
    if (from && to) steps[`${td}:${from}:${to}`] = intern(stanox, platform);
    // EVENT: A/B = arrive, C/D = depart. On arrival the train sits in TOBERTH at the location;
    // on departure the train was in FROMBERTH at the location.
    const ev = clean(row.EVENT).toUpperCase();
    if (to && (ev === 'A' || ev === 'B' || !ev)) addCandidate(`${td}:${to}`, { stanox, platform });
    if (from && (ev === 'C' || ev === 'D' || !ev)) addCandidate(`${td}:${from}`, { stanox, platform });
  }

  // Reduce berth candidates to a single location: the most frequent STANOX, preferring one with a platform.
  const berths = {};
  for (const [key, cands] of berthCandidates) {
    const counts = new Map();
    for (const c of cands) counts.set(c.stanox, (counts.get(c.stanox) || 0) + 1);
    const best = [...counts.entries()].sort((a, b) => b[1] - a[1])[0][0];
    const pick = cands.find((c) => c.stanox === best && c.platform) || cands.find((c) => c.stanox === best);
    berths[key] = intern(pick.stanox, pick.platform);
  }

  // Signal positions for berths, from OpenStreetMap signal numbers (see signalberths.js)
  const stationPts = [...byCrs.values()];
  const nearestName = (lat, lon) => {
    let best = null;
    let bestD = Infinity;
    for (const st of stationPts) {
      const d = (st.lat - lat) ** 2 + ((st.lon - lon) * Math.cos((lat * Math.PI) / 180)) ** 2;
      if (d < bestD) { bestD = d; best = st; }
    }
    return best && Math.sqrt(bestD) * 111.2 < 8 ? best.name : null;
  };
  const known = Object.entries(berths).map(([k, i]) => [k, { lat: locs[i][0], lon: locs[i][1] }]);
  const link = linkSignalsToBerths(signals, known, nearestName);
  const sig = {};
  for (const [k, s] of link.map) {
    sig[k] = locs.length;
    locs.push([s.lat, s.lon, s.name || '', '', '', s.ref]);
  }

  // STANOX lookups for TRUST reports
  const stanox = {};
  for (const sx of stanoxLoc.keys()) stanox[sx] = intern(sx, '');
  const names = {};
  for (const [sx, name] of stanoxName) if (!stanoxLoc.has(sx)) names[sx] = name;

  return {
    v: 2,
    builtAt: new Date().toISOString(),
    stats: {
      stations: byCrs.size,
      stanoxWithCoords: stanoxLoc.size,
      steps: Object.keys(steps).length,
      berths: Object.keys(berths).length,
      signalBerths: link.stats.berthsLinked,
      signalAreas: link.stats.areasLinked,
      signalCheckKm: link.stats.medianCheckKm,
    },
    signalPrefixes: link.stats.prefixes,
    areas: (() => {
      const acc = {};
      for (const [k, i] of Object.entries(berths)) {
        const a = k.split(':')[0];
        const [lat, lon] = locs[i];
        (acc[a] ??= [0, 0, 0]);
        acc[a][0] += lat; acc[a][1] += lon; acc[a][2]++;
      }
      return Object.fromEntries(Object.entries(acc).map(([a, [la, lo, n]]) => [a, [+(la / n).toFixed(5), +(lo / n).toFixed(5)]]));
    })(),
    locs,
    steps,
    berths,
    stanox,
    names,
    sig,
  };
}

/** Wrap a compact index (from compileLocations) with lookup functions. */
export function locationIndexFromCompact(compact) {
  const cache = new Map();
  const loc = (i) => {
    if (i === undefined) return null;
    let l = cache.get(i);
    if (!l) {
      const [lat, lon, name, crs, platform, signal] = compact.locs[i];
      l = { lat, lon, name, crs: crs || undefined, platform: platform || undefined, signal: signal || undefined };
      cache.set(i, l);
    }
    return l;
  };
  return {
    stats: compact.stats,
    builtAt: compact.builtAt,
    /** Signal-box prefixes for each TD area ("BM"), learned from OpenStreetMap signal numbers. */
    prefixes: compact.signalPrefixes || {},
    /** Location for a train stepping from -> to in area td. */
    forStep(td, from, to) {
      return loc(compact.steps[`${td}:${from}:${to}`]) || loc(compact.berths[`${td}:${to}`]);
    },
    /** Location for a train sitting in berth. */
    forBerth(td, berth) {
      return loc(compact.berths[`${td}:${berth}`]);
    },
    /** Rough centre of a TD area (average of its berths with known positions). */
    areaCentre(td) {
      const c = compact.areas?.[td];
      return c ? { lat: c[0], lon: c[1] } : null;
    },
    /** Position of the signal at the end of a berth (from OpenStreetMap), if linked. */
    forSignal(td, berth) {
      const n = berthNumber(berth);
      return n ? loc(compact.sig?.[`${td}:${n}`]) : null;
    },
    /** Coordinates for a STANOX (TRUST reporting point), if it maps to a station. */
    forStanox(sx) {
      return loc(compact.stanox?.[normStanox(sx)]);
    },
    /** Best-known name for a STANOX. */
    stanoxName(sx) {
      const k = normStanox(sx);
      return loc(compact.stanox?.[k])?.name || compact.names?.[k] || null;
    },
  };
}

export const emptyLocationIndex = () =>
  locationIndexFromCompact({ v: 2, stats: { stations: 0, stanoxWithCoords: 0, steps: 0, berths: 0 }, locs: [], steps: {}, berths: {}, stanox: {}, names: {} });

export function buildLocationIndex(ref) {
  return locationIndexFromCompact(compileLocations(ref));
}
