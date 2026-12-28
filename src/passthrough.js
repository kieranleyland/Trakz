// Stations a train runs through that its schedule leaves out.
//
// Network Rail schedules list timing points, not every station: a non-stop train between Audley End and Shepreth
// Branch Junction has nothing for Whittlesford in between. Trains that do list the stations between the same two
// points show which ones lie there, and how far into the run each is. Where the trains disagree about the way (or it
// turns back on itself, as when a train reverses) nothing is added. The time is worked out, so rows made from it are
// flagged as approximate.

const MAX_BETWEEN = 8;
const MIN_TRAINS = 3; // trains that must list the stations before they count
const MAX_OTHER_WAY = 0.03; // share of trains going another way (a goods loop) that is still the same line

const start = (c) => c[4] ?? c[2] ?? c[1];
const end = (c) => c[4] ?? c[1] ?? c[2];
const mid = (c) => c[4] ?? (c[1] != null && c[2] != null ? (c[1] + c[2]) / 2 : c[2] ?? c[1]);
const inOrder = (a, b) => { let i = 0; for (const x of b) if (x === a[i]) i++; return i === a.length; };
const median = (v) => { v.sort((a, b) => a - b); return v[v.length >> 1]; };

function turnsBack(points) {
  for (let i = 2; i < points.length; i++) {
    const [a, b, c] = [points[i - 2], points[i - 1], points[i]];
    const k = Math.cos((b.lat * Math.PI) / 180);
    const u = [b.lat - a.lat, (b.long - a.long) * k];
    const v = [c.lat - b.lat, (c.long - b.long) * k];
    const m = Math.hypot(...u) * Math.hypot(...v);
    if (m && (u[0] * v[0] + u[1] * v[1]) / m < -0.2) return true;
  }
  return false;
}

/**
 * @param {Array<Array>} runs calls of each train: [tiploc, arr, dep, plat, pass]
 * @param {(tiploc: string) => string|null} crsOf
 * @param {(crs: string) => {lat: number, long: number}|undefined} place
 * @returns {(calls: Array) => Array<[crs, minutes]>} the stations a train runs through but doesn't list
 */
export function passThroughs(runs, crsOf, place) {
  const keyOf = (t) => crsOf(t) || `.${t}`;
  const keyed = runs.map((calls) => calls.map((c) => keyOf(c[0])));
  const direct = new Set();
  for (const k of keyed) for (let i = 1; i < k.length; i++) direct.add(`${k[i - 1]}>${k[i]}`);
  const ways = new Map(); // "A>B" -> { "x,y": [[share of the run at x, at y], ...] }
  runs.forEach((calls, n) => {
    const k = keyed[n];
    for (let i = 0; i < k.length; i++) {
      for (let j = i + 2; j < k.length && j <= i + 1 + MAX_BETWEEN; j++) {
        if (k[j] === k[i]) break;
        const pair = `${k[i]}>${k[j]}`;
        if (!direct.has(pair)) continue;
        const a = start(calls[i]);
        const b = end(calls[j]);
        if (a == null || b == null || b <= a) continue;
        if (!ways.has(pair)) ways.set(pair, new Map());
        const way = k.slice(i + 1, j).join();
        const w = ways.get(pair);
        if (!w.has(way)) w.set(way, []);
        const at = calls.slice(i + 1, j).map((c) => (mid(c) - a) / (b - a));
        at.took = b - a;
        w.get(way).push(at);
      }
    }
  });
  const between = new Map(); // "A>B" -> { found: [[crs, share], ...], least: minutes a train needs }
  for (const [pair, w] of ways) {
    const ends = pair.split('>');
    const list = [...w].map(([way, at]) => ({ way: way.split(','), at }));
    const count = (l) => l.reduce((s, x) => s + x.at.length, 0);
    const fits = (full) => list.filter((x) => inOrder(x.way, full.way));
    // The way most trains fit, listing the most places
    const full = list.filter((x) => x.at.length >= MIN_TRAINS && new Set([...x.way, ...ends]).size === x.way.length + 2)
      .map((x) => ({ ...x, n: count(fits(x)) })).sort((x, y) => y.n - x.n || y.way.length - x.way.length)[0];
    if (!full) continue;
    const same = fits(full);
    if (count(list) - count(same) > MAX_OTHER_WAY * count(list)) continue;
    if (turnsBack([ends[0], ...full.way, ends[1]].map((x) => place(x)).filter(Boolean))) continue;
    const found = full.way.filter((x) => x[0] !== '.')
      .map((crs) => [crs, median(same.filter((x) => x.way.includes(crs)).flatMap((x) => x.at.map((v) => v[x.way.indexOf(crs)])))]);
    // Quicker than half the quickest train that way: it went another way (Newark's flat crossing straight to Newark
    // Castle, not by way of Northgate, where trains turn round)
    if (found.length) between.set(pair, { found, least: Math.min(...same.flatMap((x) => x.at.map((v) => v.took))) / 2 - 0.5 });
  }
  return (calls) => {
    const k = calls.map((c) => keyOf(c[0]));
    const out = [];
    for (let i = 1; i < calls.length; i++) {
      const a = start(calls[i - 1]);
      const b = end(calls[i]);
      if (a == null || b == null || b < a) continue;
      const gap = between.get(`${k[i - 1]}>${k[i]}`);
      if (!gap || b - a < gap.least) continue;
      for (const [crs, share] of gap.found) if (!k.includes(crs)) out.push([crs, Math.round((a + (b - a) * share) * 2) / 2]);
    }
    return out;
  };
}
