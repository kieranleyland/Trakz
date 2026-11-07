// Builds lookup tables that turn TD berths into geographic positions.
//
// Chain: (TD area, berth / berth step) --SMART--> STANOX --CORPUS--> CRS --stations--> lat/lon
// SMART rows describe a step FROMBERTH -> TOBERTH in a TD area that corresponds to a train
// arriving at / departing from / passing a STANOX. A berth's position is derived from the
// STANOXes of the steps that enter or leave it.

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

export function buildLocationIndex({ smart = [], corpus = [], stations = [], extra = [] }) {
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

  // Step and berth lookups
  const stepLoc = new Map(); // "TD:FROM:TO" -> loc
  const berthCandidates = new Map(); // "TD:BERTH" -> [{loc}]
  const addCandidate = (key, loc) => {
    if (!berthCandidates.has(key)) berthCandidates.set(key, []);
    berthCandidates.get(key).push(loc);
  };

  for (const row of smart) {
    const td = clean(row.TD);
    const from = clean(row.FROMBERTH);
    const to = clean(row.TOBERTH);
    const stanox = normStanox(row.STANOX);
    if (!td || !stanox) continue;
    const base = stanoxLoc.get(stanox);
    if (!base) continue;
    const platform = clean(row.PLATFORM);
    const loc = { lat: base.lat, lon: base.lon, name: base.name, crs: base.crs, stanox, platform: platform || undefined };
    if (from && to) stepLoc.set(`${td}:${from}:${to}`, loc);
    // EVENT: A/B = arrive, C/D = depart. On arrival the train sits in TOBERTH at the location;
    // on departure the train was in FROMBERTH at the location.
    const ev = clean(row.EVENT).toUpperCase();
    if (to && (ev === 'A' || ev === 'B' || !ev)) addCandidate(`${td}:${to}`, loc);
    if (from && (ev === 'C' || ev === 'D' || !ev)) addCandidate(`${td}:${from}`, loc);
  }

  // Reduce berth candidates to a single location: use the most frequent STANOX.
  const berthLoc = new Map();
  for (const [key, locs] of berthCandidates) {
    const counts = new Map();
    for (const l of locs) counts.set(l.stanox, (counts.get(l.stanox) || 0) + 1);
    const best = [...counts.entries()].sort((a, b) => b[1] - a[1])[0][0];
    const pick = locs.find((l) => l.stanox === best && l.platform) || locs.find((l) => l.stanox === best);
    berthLoc.set(key, pick);
  }

  return {
    stats: {
      stations: byCrs.size,
      stanoxWithCoords: stanoxLoc.size,
      steps: stepLoc.size,
      berths: berthLoc.size,
    },
    /** Location for a train stepping from -> to in area td. */
    forStep(td, from, to) {
      return stepLoc.get(`${td}:${from}:${to}`) || berthLoc.get(`${td}:${to}`) || null;
    },
    /** Location for a train sitting in berth. */
    forBerth(td, berth) {
      return berthLoc.get(`${td}:${berth}`) || null;
    },
    stanoxName(stanox) {
      return stanoxName.get(normStanox(stanox)) || null;
    },
  };
}
