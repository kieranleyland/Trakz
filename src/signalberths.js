// Links Train Describer berths to OpenStreetMap signals.
//
// In most TD areas a berth is named after the signal at its end: a train in berth "6605" is
// approaching (or standing at) signal "BM6605". Signal numbers carry a prefix for the signal box
// or panel ("BM"), which TD berth ids leave out. We learn which prefixes belong to each TD area
// by voting: for berths whose position SMART already gives, a signal with the same number lying
// close to that position is a vote for its prefix in that area.

const VOTE_KM = 3;
const MIN_VOTES = 2;

function km(a, b) {
  const x = (b.lon - a.lon) * Math.cos(((a.lat + b.lat) / 2) * Math.PI / 180);
  return Math.sqrt(x * x + (b.lat - a.lat) ** 2) * 111.2;
}

/** "BM6605" -> { prefix: "BM", num: "6605" }; "E360" -> { prefix: "E", num: "360" } */
export function parseSignalRef(ref) {
  const r = String(ref || '').toUpperCase().replace(/[\s-]/g, '');
  const m = /^([A-Z]{1,4})0*(\d{1,4}[A-Z]?)$/.exec(r);
  return m ? { prefix: m[1], num: m[2] } : null;
}

/** TD berth id -> comparable number: "0605" -> "605", "6605" -> "6605"; non-numeric berths are skipped */
export function berthNumber(berth) {
  const m = /^0*(\d{1,4}[A-Z]?)$/.exec(String(berth || '').toUpperCase());
  return m ? m[1] : null;
}

/**
 * @param {Array} signals    GeoJSON point features with properties.r (ref)
 * @param {Array<[string, {lat, lon}]>} knownBerths  ["AREA:BERTH", position] from SMART
 * @param {(lat, lon) => string|null} nearestName     label for a position (nearest station)
 * @returns {{ map: Map<"AREA:NUM", {lat, lon, ref, name}>, stats }}
 */
export function linkSignalsToBerths(signals, knownBerths, nearestName = () => null) {
  const byNum = new Map(); // num -> [{prefix, ref, lat, lon}]
  for (const f of signals) {
    const p = parseSignalRef(f.properties?.r);
    if (!p) continue;
    const [lon, lat] = f.geometry.coordinates;
    if (!byNum.has(p.num)) byNum.set(p.num, []);
    byNum.get(p.num).push({ ...p, ref: f.properties.r, lat, lon });
  }

  // Vote prefixes per TD area
  const votes = new Map(); // area -> Map(prefix -> count)
  const checks = []; // distances between SMART position and the matched signal (sanity check)
  for (const [key, pos] of knownBerths) {
    const [area, berth] = key.split(':');
    const num = berthNumber(berth);
    if (!num) continue;
    const near = (byNum.get(num) || []).filter((s) => km(s, pos) <= VOTE_KM);
    if (near.length !== 1) continue; // ambiguous or none
    if (!votes.has(area)) votes.set(area, new Map());
    const v = votes.get(area);
    v.set(near[0].prefix, (v.get(near[0].prefix) || 0) + 1);
    checks.push(km(near[0], pos));
  }
  const prefixes = new Map(); // area -> Set(prefix)
  for (const [area, v] of votes) {
    const total = [...v.values()].reduce((a, b) => a + b, 0);
    const ok = [...v].filter(([, n]) => n >= MIN_VOTES && n / total >= 0.15).map(([p]) => p);
    if (ok.length) prefixes.set(area, new Set(ok));
  }

  // Every signal with an accepted prefix becomes the position of the same-numbered berth in that area
  const map = new Map();
  const ambiguous = new Set();
  for (const [area, ps] of prefixes) {
    for (const [num, list] of byNum) {
      const hits = list.filter((s) => ps.has(s.prefix));
      if (!hits.length) continue;
      // Same number under two accepted prefixes: only keep if they're practically the same place
      if (hits.length > 1 && hits.some((h) => km(h, hits[0]) > 0.5)) {
        ambiguous.add(`${area}:${num}`);
        continue;
      }
      const s = hits[0];
      map.set(`${area}:${num}`, { lat: s.lat, lon: s.lon, ref: s.ref, name: nearestName(s.lat, s.lon) });
    }
  }
  checks.sort((a, b) => a - b);
  return {
    map,
    stats: {
      areasLinked: prefixes.size,
      berthsLinked: map.size,
      ambiguous: ambiguous.size,
      medianCheckKm: checks.length ? +checks[Math.floor(checks.length / 2)].toFixed(2) : null,
      prefixes: Object.fromEntries([...prefixes].map(([a, s]) => [a, [...s]])),
    },
  };
}
