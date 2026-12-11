// Journey planning from station timetables: direct trains, journeys with one change, and journeys that
// cross London by Tube between two rail stations.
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

/** A leg is a train { from, to, dep, arr } or a Tube transfer { kind: 'tube', from, to, depW, arrW, t }. */
const legDep = (l) => (l.kind === 'tube' ? l.depW : l.dep.depW);
const legArr = (l) => (l.kind === 'tube' ? l.arrW : l.arr.arrW);
const vehicles = (l) => (l.kind === 'tube' ? l.t.steps.filter((s) => s.kind === 'tube').length : 1);

function journey(legs) {
  return {
    legs,
    depW: legDep(legs[0]),
    arrW: legArr(legs.at(-1)),
    changes: Math.max(0, legs.reduce((n, l) => n + vehicles(l), 0) - 1),
    key: legs.map((l) => (l.kind === 'tube' ? `t:${l.from}>${l.to}` : `${l.dep.key}>${l.to}`)).join('|'),
  };
}

const tubeLeg = (from, to, t, depW) => ({ kind: 'tube', from, to, t, depW, arrW: depW + t.mins * 60_000 });

/**
 * Journeys that cross London by Tube (or on foot) between two rail stations.
 * xs: Map X -> calls at X (rail stations to get off at; X === fromCrs means start with the Tube).
 * ys: Map Y -> calls at Y (rail stations to get on at; Y === toCrs means finish with the Tube).
 * transfer(X, Y) -> { mins, steps } or null; running(wallMs) -> whether the Tube runs then.
 */
export function tubeJourneys(fromCrs, toCrs, here, there, xs, ys, transfer, running, start, end, { minChange = MIN_CHANGE_MS, maxWait = MAX_WAIT_MS } = {}) {
  const buffer = Math.max(0, minChange - MIN_CHANGE_MS); // transfer times already include getting to the platform
  const inbound = new Map();
  for (const c of there) if (c.arrW !== null && runs(c)) inbound.set(c.key, c);
  const outbound = here.filter((c) => c.depW !== null && c.depW >= start && c.depW <= end && runs(c));
  // Onward trains from each Y that reach the destination, by departure time
  const onward = new Map();
  for (const [y, calls] of ys) {
    if (y === toCrs) continue;
    onward.set(y, calls.filter((c) => c.depW !== null && runs(c) && inbound.has(c.key) && inbound.get(c.key).arrW > c.depW).sort((p, q) => p.depW - q.depW));
  }
  const firstOnward = (y, ready, exclude) => {
    let best = null;
    for (const o of onward.get(y) || []) {
      if (o.depW < ready) continue;
      if (o.depW > ready + maxWait) break;
      if (o.key === exclude) continue;
      const arr = inbound.get(o.key);
      if (!best || arr.arrW < best.arr.arrW) best = { o, arr };
    }
    return best;
  };
  const out = [];
  for (const [x, xCalls] of xs) {
    if (x === fromCrs) {
      // Start with the Tube from the origin to Y, then a train to the destination
      for (const y of ys.keys()) {
        if (y === fromCrs || y === toCrs) continue;
        const t = transfer(fromCrs, y);
        if (!t) continue;
        for (const o of onward.get(y) || []) {
          const leave = o.depW - t.mins * 60_000 - buffer;
          if (leave < start || leave > end || !running(leave)) continue;
          out.push(journey([tubeLeg(fromCrs, y, t, leave), { from: y, to: toCrs, dep: o, arr: inbound.get(o.key) }]));
        }
      }
      continue;
    }
    const arrX = new Map(xCalls.filter((c) => c.arrW !== null && runs(c)).map((c) => [c.key, c]));
    for (const dep of outbound) {
      const a = arrX.get(dep.key);
      if (!a || a.arrW <= dep.depW || inbound.has(dep.key)) continue;
      if (!running(a.arrW)) continue;
      for (const y of ys.keys()) {
        if (y === x || y === fromCrs) continue;
        const t = transfer(x, y);
        if (!t) continue;
        const first = { from: fromCrs, to: x, dep, arr: a };
        if (y === toCrs) { out.push(journey([first, tubeLeg(x, toCrs, t, a.arrW)])); continue; }
        if (ys.get(y).some((c) => c.key === dep.key)) continue; // the train goes there anyway
        const best = firstOnward(y, a.arrW + t.mins * 60_000 + buffer, dep.key);
        if (!best) continue;
        out.push(journey([first, tubeLeg(x, y, t, a.arrW), { from: y, to: toCrs, dep: best.o, arr: best.arr }]));
      }
    }
  }
  return out;
}

/**
 * Every direct train, plus the journeys with changes that no other journey beats
 * (leaves no earlier, arrives no later, with no more changes).
 */
export function bestJourneys(list) {
  const seen = new Set();
  const uniq = list.filter((j) => {
    const k = `${j.depW}|${j.arrW}|${j.changes}|${j.key}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  const beats = (k, j) => k.depW >= j.depW && k.arrW <= j.arrW && k.changes <= j.changes
    && (k.depW > j.depW || k.arrW < j.arrW || k.changes < j.changes);
  return uniq.filter((j) => (j.changes === 0 && !j.legs.some((l) => l.kind === 'tube')) || !uniq.some((k) => k !== j && beats(k, j)))
    .sort((p, q) => p.depW - q.depW || p.arrW - q.arrW || p.changes - q.changes);
}
