// Tube connections between London rail stations: quickest route on the Underground / DLR (line by line,
// e.g. Victoria line then Northern line), or a walk when that is quicker. Times are typical, not live.

/** London rail stations with a Tube / DLR station: CRS -> [tube station, extra walk in minutes]. */
export const RAIL_TUBE = {
  KGX: ["King's Cross St. Pancras", 0], STP: ["King's Cross St. Pancras", 2], EUS: ['Euston', 0], PAD: ['Paddington', 0],
  MYB: ['Marylebone', 0], VIC: ['Victoria', 0], WAT: ['Waterloo', 0], WAE: ['Waterloo', 3], CHX: ['Charing Cross', 0],
  LBG: ['London Bridge', 0], LST: ['Liverpool Street', 0], FST: ['Tower Hill', 3], CST: ['Cannon Street', 0],
  MOG: ['Moorgate', 0], BFR: ['Blackfriars', 0], ZFD: ['Farringdon', 0], OLD: ['Old Street', 0], SRA: ['Stratford', 0],
  HHY: ['Highbury & Islington', 0], FPK: ['Finsbury Park', 0], VXH: ['Vauxhall', 0], BXN: ['Brixton', 2],
  WIM: ['Wimbledon', 0], EAL: ['Ealing Broadway', 0], RMD: ['Richmond', 0], WHC: ['Walthamstow Central', 0],
  TOM: ['Tottenham Hale', 0], HRW: ['Harrow & Wealdston', 0], WMB: ['Wembley Central', 0], UPM: ['Upminster', 0],
  BKG: ['Barking', 0], WEH: ['West Ham', 0], WBP: ['West Brompton', 0], KPA: ['Kensington (Olympia)', 0],
  WIJ: ['Willesden Junction', 0], SVS: ['Seven Sisters', 2], EPH: ['Elephant & Castle', 3], GNW: ['Greenwich', 0],
  LEW: ['Lewisham', 0], CTK: ["St. Paul's", 5], WFJ: ['Watford', 15], ZCW: ['Canada Water', 0], ZLW: ['Whitechapel', 0], CWX: ['Canary Wharf', 2],
};

const WALKS = [['Bank', 'Monument', 4], ['Tower Hill', 'Tower Gateway', 3], ['Euston', 'Euston Square', 4], ['Paddington', 'Lancaster Gate', 12], ['Embankment', 'Charing Cross', 3]];
const STATION = 5; // from the rail platform to the Tube platform (and back), each end
const WAIT = 3; // average wait for a train
const CHANGE = 5; // walk + wait when changing lines
const WALK_M_PER_MIN = 75;

export function makeTube(net) {
  const n = net.st.length;
  const nameIdx = new Map(net.st.map((s, i) => [s[0], i]));
  const adj = Array.from({ length: n }, () => []);
  for (const [a, b, l, t] of net.e) { adj[a].push([b, l, t]); adj[b].push([a, l, t]); }
  for (const [a, b, t] of WALKS) {
    const i = nameIdx.get(a); const j = nameIdx.get(b);
    if (i !== undefined && j !== undefined) { adj[i].push([j, 'walk', t]); adj[j].push([i, 'walk', t]); }
  }
  const cache = new Map();

  /** Quickest Tube route between two Tube stations: { mins, steps: [{line, from, to, stops, mins}] }. */
  function ride(from, to, closed = NONE) {
    const s = nameIdx.get(from); const g = nameIdx.get(to);
    if (s === undefined || g === undefined) return null;
    // Dijkstra over (station, line); line null = not on a train yet
    const best = new Map();
    const prev = new Map();
    const key = (i, l) => `${i}|${l}`;
    const heap = [[0, s, null]];
    best.set(key(s, null), 0);
    let end = null;
    while (heap.length) {
      let m = 0;
      for (let k = 1; k < heap.length; k++) if (heap[k][0] < heap[m][0]) m = k;
      const [d, i, l] = heap.splice(m, 1)[0];
      if (d > best.get(key(i, l))) continue;
      if (i === g && l !== null) { end = [i, l, d]; break; }
      for (const [j, l2, t] of adj[i]) {
        if (closed.has(l2)) continue;
        const board = l === null ? (l2 === 'walk' ? 0 : WAIT) : l === l2 ? 0 : l2 === 'walk' || l === 'walk' ? (l === 'walk' ? WAIT : 1) : CHANGE;
        const nd = d + board + t;
        const k2 = key(j, l2);
        if (nd < (best.get(k2) ?? Infinity)) { best.set(k2, nd); prev.set(k2, [i, l]); heap.push([nd, j, l2]); }
      }
    }
    if (!end) return null;
    const path = [];
    let cur = [end[0], end[1]];
    while (cur && !(cur[0] === s && cur[1] === null)) { path.push(cur); cur = prev.get(key(cur[0], cur[1])); }
    path.reverse();
    const steps = [];
    let at = s;
    for (const [i, l] of path) {
      const t = adj[at].find(([j, l2]) => j === i && l2 === l)?.[2] ?? 0;
      const last = steps.at(-1);
      if (last && last.line === l) { last.to = net.st[i][0]; last.stops++; last.mins += t; } else steps.push({ line: l, from: net.st[at][0], to: net.st[i][0], stops: 1, mins: t });
      at = i;
    }
    return { mins: end[2], steps };
  }

  const km = (a, b) => {
    const r = Math.PI / 180;
    const x = (b[2] - a[2]) * r * Math.cos(((a[1] + b[1]) / 2) * r);
    const y = (b[1] - a[1]) * r;
    return Math.hypot(x, y) * 6371;
  };

  /**
   * Getting from one London rail station to another: { mins, steps } where a step is
   * { kind: 'tube', line, name, colour, from, to, stops, mins } or { kind: 'walk', from, to, mins }.
   * mins includes walking to and from the platforms and waiting. null if there is no Tube link.
   */
  function transfer(a, b, closed) {
    if (!(closed instanceof Set)) closed = NONE;
    const k = `${a}>${b}>${[...closed].sort().join(',')}`;
    if (cache.has(k)) return cache.get(k);
    let out = null;
    const A = RAIL_TUBE[a]; const B = RAIL_TUBE[b];
    if (A && B && a !== b && nameIdx.has(A[0]) && nameIdx.has(B[0])) {
      const extra = A[1] + B[1];
      if (A[0] === B[0]) out = { mins: Math.max(5, extra + 3), steps: [{ kind: 'walk', from: a, to: b, mins: Math.max(5, extra + 3) }] };
      else {
        const r = ride(A[0], B[0], closed);
        const tube = r && {
          mins: r.mins + 2 * STATION + extra,
          steps: r.steps.map((s) => (s.line === 'walk' ? { kind: 'walk', from: s.from, to: s.to, mins: s.mins }
            : { kind: 'tube', line: s.line, name: net.lines[s.line]?.n || 'Tube', colour: net.lines[s.line]?.c || '#555', from: s.from, to: s.to, stops: s.stops, mins: s.mins })),
        };
        const d = km(net.st[nameIdx.get(A[0])], net.st[nameIdx.get(B[0])]);
        const walkMins = Math.ceil((d * 1000 * 1.3) / WALK_M_PER_MIN) + extra + 4;
        const walk = d < 2 ? { mins: walkMins, steps: [{ kind: 'walk', from: a, to: b, mins: walkMins }] } : null;
        // The quicker one (each counts walking to and from the platforms), with the other kept as the alternative
        out = walk && (!tube || walk.mins <= tube.mins) ? walk : tube;
        const other = out === walk ? tube : walk;
        if (out && other) out = { ...out, alt: { walk: other === walk, mins: other.mins, km: Math.round(d * 1.3 * 10) / 10, lines: other.steps.filter((x) => x.kind === 'tube').map((x) => x.name) } };
      }
    }
    cache.set(k, out);
    return out;
  }
  /** Network line keys whose TfL id is in `ids` (e.g. 'waterloo-city'). */
  const linesFor = (ids) => new Set(Object.entries(net.lines).filter(([, v]) => ids.has(lineId(v.n))).map(([k]) => k));
  return { transfer, ride, linesFor };
}

const NONE = new Set();
const lineId = (name) => (/docklands|^dlr/i.test(name) ? 'dlr'
  : String(name || '').toLowerCase().replace(/ line$/, '').replace(/\s*&\s*/g, '-').replace(/\s+/g, '-'));

/** TfL lines that don't run every day (TfL's published service pattern): id -> days running (0 = Sunday). */
const DAYS = { 'waterloo-city': [1, 2, 3, 4, 5] };
/** TfL status severities meaning a whole line has no trains (Closed, Suspended, Not Running, Service Closed). */
const SHUT = new Set([1, 2, 16, 20]);

/**
 * TfL line ids with no trains at wall time w: lines that don't run that day, plus (for the next
 * few hours only) lines TfL's live status reports as closed or suspended.
 */
export function closedLines(w, status, nowW) {
  // Early-morning times (before 03:00) belong to the previous day's service
  const day = new Date(w - 3 * 3_600_000).getUTCDay();
  const out = new Set(Object.entries(DAYS).filter(([, d]) => !d.includes(day)).map(([id]) => id));
  if (status && nowW != null && w >= nowW - 3_600_000 && w <= nowW + 3 * 3_600_000) {
    for (const [id, l] of status) if (SHUT.has(l.sev)) out.add(id);
  }
  return out;
}

/** Is the Tube running at this wall time? (about 05:30 to 00:30; Night Tube not included) */
export function tubeRunning(w) {
  const m = Math.floor((w % 86_400_000) / 60_000);
  return m >= 330 || m < 30;
}

let loaded = null;
export function loadTube() {
  loaded ??= fetch('/tube/network.json').then((r) => (r.ok ? r.json() : Promise.reject(new Error(`tube ${r.status}`)))).then(makeTube);
  return loaded;
}
