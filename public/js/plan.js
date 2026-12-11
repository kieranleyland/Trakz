// Journey planning from station timetables: direct trains and journeys with one change.
// A station call is { key, uid, date, arrW, depW, flags, ... } as returned by stationCalls(); the same
// train has the same key at every station it calls at, so legs are found by matching keys.

export const MIN_CHANGE_MS = 5 * 60_000; // time to change trains at the same station
export const MAX_WAIT_MS = 90 * 60_000; // longest wait at the change station worth offering

const runs = (c) => !c.flags?.includes('C');

/** Direct trains leaving `here` between start and end that call later at `there`. */
export function directJourneys(fromCrs, toCrs, here, there, start, end) {
  const arrivals = new Map(there.filter((c) => c.arrW !== null && runs(c)).map((c) => [c.key, c]));
  const out = [];
  for (const dep of here) {
    if (dep.depW === null || dep.depW < start || dep.depW > end || !runs(dep)) continue;
    const arr = arrivals.get(dep.key);
    if (!arr || arr.arrW <= dep.depW) continue;
    out.push(journey([{ from: fromCrs, to: toCrs, dep, arr }]));
  }
  return out;
}

/**
 * Journeys with one change. `via` is a Map of interchange CRS -> that station's calls.
 * For each train out of `here`, the best connection at each interchange is the one that reaches
 * `there` first, leaving at least MIN_CHANGE_MS after arriving and within MAX_WAIT_MS.
 */
export function changeJourneys(fromCrs, toCrs, here, there, via, start, end, { minChange = MIN_CHANGE_MS, maxWait = MAX_WAIT_MS } = {}) {
  const outbound = new Map();
  for (const c of here) if (c.depW !== null && c.depW >= start && c.depW <= end && runs(c)) outbound.set(c.key, c);
  const inbound = new Map();
  for (const c of there) if (c.arrW !== null && runs(c)) inbound.set(c.key, c);
  const out = [];
  for (const [x, calls] of via) {
    if (x === fromCrs || x === toCrs) continue;
    // Second legs: trains leaving x that reach the destination, by departure time
    const onward = calls
      .filter((c) => c.depW !== null && runs(c) && inbound.has(c.key) && inbound.get(c.key).arrW > c.depW)
      .sort((p, q) => p.depW - q.depW);
    if (!onward.length) continue;
    for (const c of calls) {
      const dep = outbound.get(c.key);
      if (!dep || c.arrW === null || c.arrW <= dep.depW || !runs(c)) continue;
      if (inbound.has(c.key)) continue; // this train goes all the way: that's a direct journey
      let best = null;
      for (const o of onward) {
        if (o.depW < c.arrW + minChange) continue;
        if (o.depW > c.arrW + maxWait) break;
        if (o.key === c.key) continue;
        const arr = inbound.get(o.key);
        if (!best || arr.arrW < best.arr.arrW) best = { o, arr };
      }
      if (!best) continue;
      out.push(journey([
        { from: fromCrs, to: x, dep, arr: c },
        { from: x, to: toCrs, dep: best.o, arr: best.arr },
      ]));
    }
  }
  return out;
}

function journey(legs) {
  return { legs, depW: legs[0].dep.depW, arrW: legs.at(-1).arr.arrW, changes: legs.length - 1, key: legs.map((l) => `${l.dep.key}>${l.to}`).join('|') };
}

/**
 * Every direct train, plus the journeys with changes that no other journey beats
 * (leaves no earlier, arrives no later, with no more changes).
 */
export function bestJourneys(list) {
  const seen = new Set();
  const uniq = list.filter((j) => {
    const k = `${j.depW}|${j.arrW}|${j.changes}|${j.legs[0].dep.key}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  const beats = (k, j) => k.depW >= j.depW && k.arrW <= j.arrW && k.changes <= j.changes
    && (k.depW > j.depW || k.arrW < j.arrW || k.changes < j.changes);
  return uniq.filter((j) => j.changes === 0 || !uniq.some((k) => k !== j && beats(k, j)))
    .sort((p, q) => p.depW - q.depW || p.arrW - q.arrW || p.changes - q.changes);
}
