// Journey planning from station timetables: direct trains, journeys with one change, and journeys that
// cross London by Tube between two rail stations.
// A station call is { key, uid, date, arrW, depW, flags, ... } as returned by stationCalls(); the same
// train has the same key at every station it calls at, so legs are found by matching keys.

export const MIN_CHANGE_MS = 5 * 60_000; // time to change trains at the same station
export const MAX_WAIT_MS = 90 * 60_000; // longest wait at the change station worth offering

// Each station's standard minimum connection time (National Rail, from the timetable's station file), in ms
// and the times for changes between particular train companies ("STP|TL|TL"), which replace the station's
const MCT = new Map();
const TSI = new Map();
// Tight connections: with "Viable connections only" off, changes down to this share of the official time are offered
let TIGHT = 1;
export const TIGHT_SHARE = 0.6;
export const setTight = (on) => { TIGHT = on ? TIGHT_SHARE : 1; };
export function setChangeTimes(byCrs) {
  MCT.clear();
  TSI.clear();
  for (const [crs, m] of Object.entries(byCrs || {})) if (Number.isFinite(m)) MCT.set(crs, m * 60_000);
  for (const [k, m] of Object.entries(byCrs?._tsi || {})) if (Number.isFinite(m)) TSI.set(k, m * 60_000);
}
/**
 * Time to allow for changing trains at a station: the time for these two train companies if there is one,
 * else the station's minimum connection time; or `floor` (chosen in Options) if longer.
 */
export function changeTime(crs, floor = 0, fromToc = null, toToc = null, full = false) {
  const k = `${crs}|${fromToc}|${toToc}`;
  const t = fromToc && toToc && TSI.has(k) ? TSI.get(k) : MCT.has(crs) ? MCT.get(crs) : MIN_CHANGE_MS;
  return Math.max(full ? t : Math.round(t * TIGHT), floor);
}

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
 * `there` first, leaving at least the station's connection time after arriving and within MAX_WAIT_MS.
 */
export function changeJourneys(fromCrs, toCrs, here, there, via, start, end, { minChange = 0, maxWait = MAX_WAIT_MS } = {}) {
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
        if (o.depW < c.arrW + changeTime(x, minChange, c.atoc, o.atoc)) continue;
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
const vehicles = (l) => (l.stay ? 0 : l.kind !== 'tube' ? 1 : l.t.local ? (l.t.walk ? 0 : 1) : l.t.steps.filter((s) => s.kind === 'tube').length);

export function journey(legs) {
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
 * transfer(X, Y, wallMs) -> { mins, steps } or null (wallMs: when the Tube leg starts, for lines that don't run then); running(wallMs) -> whether the Tube runs then.
 */
export function tubeJourneys(fromCrs, toCrs, here, there, xs, ys, transfer, running, start, end, { minChange = 0, maxWait = MAX_WAIT_MS } = {}) {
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
        for (const o of onward.get(y) || []) {
          const t = transfer(fromCrs, y, o.depW - 3_600_000);
          if (!t) continue;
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
        const t = transfer(x, y, a.arrW);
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
 * One more train on the end of each journey: `firsts` reach a hub, `onwards` are direct trains from the
 * hub to the destination. Each first journey gets the onward train that arrives soonest.
 */
export function extendJourneys(firsts, onwards, { minChange = 0, maxWait = MAX_WAIT_MS } = {}) {
  const sorted = [...onwards].sort((p, q) => p.depW - q.depW);
  const out = [];
  for (const j of firsts) {
    const last = j.legs.at(-1);
    const ready = j.arrW + (last.kind === 'tube' ? Math.max(0, minChange - MIN_CHANGE_MS) : changeTime(last.to, minChange));
    const need = (o) => (last.kind === 'tube' ? ready : j.arrW + changeTime(last.to, minChange, last.dep?.atoc, o.legs[0].dep?.atoc));
    let best = null;
    for (const o of sorted) {
      if (o.depW < need(o)) continue;
      if (o.depW > ready + maxWait) break;
      if (last.dep && o.legs[0].dep.key === last.dep.key) continue; // same train: not a change
      if (!best || o.arrW < best.arrW) best = o;
    }
    if (best) out.push(journey([...j.legs, ...best.legs]));
  }
  return out;
}

/**
 * Every direct train, plus the journeys with changes that no other journey beats
 * (leaves no earlier, arrives no later, with no more changes).
 */
/** With stopovers: k gets to every stopover no later than j (else j has the longer stay and isn't beaten). */
// (Only between trains leaving at different times: the same departure keeps its fewest-changes choice)
export const viaNoLater = (k, j) => !k.viaArr || !j.viaArr || k.depW === j.depW || k.viaArr.every((t, i) => j.viaArr[i] === undefined || t <= j.viaArr[i]);
export function bestJourneys(list, { alts = 0, wayOk = () => true } = {}) {
  const seen = new Set();
  const uniq = list.filter((j) => {
    const k = `${j.depW}|${j.arrW}|${j.changes}|${j.key}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  // The same trains with the change at a different station (both call at several): keep the change with the most time
  const trains = (j) => j.legs.map((l) => (l.kind === 'tube' ? `t:${l.from}>${l.to}` : l.dep?.key ?? `${l.from}>${l.to}`)).join('|');
  const slack = (j) => Math.min(Infinity, ...j.legs.slice(1).map((l, i) => legDep(l) - legArr(j.legs[i])));
  const pick = new Map();
  for (const j of uniq) {
    const k = trains(j);
    const cur = pick.get(k);
    if (!cur || slack(j) > slack(cur)) pick.set(k, j);
  }
  const kept = new Set(pick.values());
  for (let i = uniq.length - 1; i >= 0; i--) if (!kept.has(uniq[i])) uniq.splice(i, 1);
  const beats = (k, j) => k.depW >= j.depW && k.arrW <= j.arrW && k.changes <= j.changes && viaNoLater(k, j)
    && (k.depW > j.depW || k.arrW < j.arrW || k.changes < j.changes);
  // A journey still waiting for TfL's real Tube times isn't dropped yet (its typical times are rough)
  // Nor does one with a bus or tram link drop others: whether that bus or tram exists is only known later
  const firm = (k) => !k.tflPending && !k.legs.some((l) => l.kind === 'tube' && l.t?.local && !l.t.walk);
  const best = uniq.filter((j) => j.tflPending || (j.changes === 0 && !j.legs.some((l) => l.kind === 'tube')) || !uniq.some((k) => k !== j && firm(k) && beats(k, j)));
  // Slower ways round: up to `alts` other sets of change stations (Stevenage instead of London), each with its
  // own best journeys. The list hides them while "Fastest connections" is on.
  if (alts > 0) {
    const kept = new Set(best);
    // Only ways that change somewhere new: not another way across London to the same King's Cross train
    const used = new Set(best.flatMap((j) => j.legs.slice(1).map((l) => l.from)));
    const ways = new Map();
    for (const j of uniq) {
      if (kept.has(j)) continue;
      const w = changesAt(j);
      if (!w || j.legs.slice(1).some((l) => used.has(l.from)) || !wayOk(j)) continue;
      if (!ways.has(w)) ways.set(w, []);
      ways.get(w).push(j);
    }
    const quickest = (js) => Math.min(...js.map((j) => j.arrW - j.depW));
    const picked = [...ways.values()].map((js) => js.filter((j) => !js.some((k) => k !== j && beats(k, j))))
      .sort((p, q) => quickest(p) - quickest(q)).slice(0, alts);
    best.push(...picked.flat());
  }
  return best.sort((p, q) => p.depW - q.depW || p.arrW - q.arrW || p.changes - q.changes);
}

/** Where a journey changes: the stations its second and later legs start from ('' for a direct train). */
const changesAt = (j) => j.legs.slice(1).map((l) => l.from).join('>');

/**
 * Join journeys to a stopover with journeys on from it. `stay` is the least time there (0: no stop needed,
 * so the same train may carry on through). Each journey takes the onward option that arrives first.
 */
export function joinStops(firsts, onwards, stay, { minChange = 0, maxWait = MAX_WAIT_MS, stopover = false } = {}) {
  const sorted = [...onwards].sort((p, q) => p.depW - q.depW);
  const out = [];
  for (const j of firsts) {
    const last = j.legs.at(-1);
    const ready = j.arrW + Math.max(stay, last.kind === 'tube' ? 0 : changeTime(last.to, minChange));
    let best = null;
    for (const o of sorted) {
      const o0 = o.legs[0];
      const through = !stay && last.dep && o0.dep && o0.dep.key === last.dep.key && o0.dep.depW >= last.arr.arrW;
      const need = last.kind === 'tube' ? ready : j.arrW + Math.max(stay, changeTime(last.to, minChange, last.dep?.atoc, o0.dep?.atoc));
      if (!through && (o.depW < need || (last.dep && o0.dep && o0.dep.key === last.dep.key))) continue;
      if (o.depW > ready + maxWait) break;
      if (!best || o.arrW < best.o.arrW) best = { o, through };
    }
    if (!best) continue;
    const { o, through } = best;
    const joined = journey(through
      ? [...j.legs.slice(0, -1), { ...last, to: o.legs[0].to, arr: o.legs[0].arr }, ...o.legs.slice(1)]
      : [...j.legs, ...o.legs]);
    // (not at an ordinary change of trains: there, a slower journey is just slower)
    // When it gets to each stopover: getting there earlier is more time there, so it counts when comparing journeys
    if (stopover) joined.viaArr = [...(j.viaArr || []), j.arrW];
    out.push(joined);
  }
  return out;
}

/**
 * Joining the next train further along its way: legs `a` then `b` change at one station, but another train from where
 * `a` starts may meet `b` at a later stop with longer to change (Cambridge South to Kings Cross for a Lumo train, 11
 * minutes; a slower train to Stevenage, where it calls next, 36). Never leaves earlier, gets there on the same train.
 * `here`: calls where `a` starts; `stops`: b's later stops you can board at, [{ crs, depW, plat, calls }], with that
 * station's calls; `need(crs, a, b)`: time wanted to change there; `ok(leg)`: trains that may be used.
 * Returns the two legs, or null when nothing is at least 5 minutes easier.
 */
export function joinFurtherOn(a, b, here, stops, need, ok = () => true) {
  let best = null;
  const now = b.dep.depW - a.arr.arrW;
  for (const s of stops) {
    for (const j of directJourneys(a.from, s.crs, here, s.calls, a.dep.depW, s.depW)) {
      const l = j.legs[0];
      if (l.dep.key === a.dep.key || l.dep.key === b.dep.key || !ok(l)) continue;
      const gap = s.depW - l.arr.arrW;
      if (gap < Math.max(need(s.crs, l, b), now + 5 * 60_000)) continue;
      if (!best || gap > best.gap) best = { gap, a: { ...a, ...l }, b: { ...b, from: s.crs, dep: { ...b.dep, depW: s.depW, plat: s.plat || '' } } };
    }
  }
  return best && [best.a, best.b];
}
