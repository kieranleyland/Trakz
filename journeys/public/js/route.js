// Journey planner (laid out like a travel-planner app): search with via / arrive-by / options, connection
// overview with live times, and a connection detail timeline. Direct trains and journeys with one change.
import { state, emit } from './state.js';
import { setMode, currentMode, MODES as LOOKS } from './designs.js';
import { profileOn, lastSynced, onProfileChange, syncNow, createProfile, linkCode, joinProfile, leaveProfile, deleteProfile } from './profile.js';
import { esc, OPERATORS, operatorName, fmtWall, wallNow, wallDate, dateWallMs, dayLabel, storage, km, toWall, ukOffsetMs, getJSON, slide, enterPage, setMotion, motion } from './util.js';
import { stationCalls, service, ttDates, dayAssoc, partKey, partDate } from './timetable.js';
import { trustReason } from './reasons.js';
import { directJourneys, changeJourneys, tubeJourneys, bestJourneys, extendJourneys, joinStops, journey, viaNoLater, setChangeTimes, changeTime, setTight, joinFurtherOn } from './plan.js';
import { RAIL_TUBE, loadTube, tubeRunning, closedLines } from './tube.js';
import { localTransfer, localRunning, localOptions } from './local.js';
import { LINE_COLOURS, tflStatus, tflJourney, tflArrivals, tflLineId, tflOptions, tflCrowding, crowdAt, crowdLevel } from './tfl.js';
import { ldbDepartures, departureEntry, matchService, gone, stopEntries, hm, diffMin, patternChange, patternWords, patternLabel, terminates, partEnds, ownEnd, shortReason, causeOnly, alteration } from './ldb.js';
import { TRAKZ } from './state.js';
import { showMap as showMapWeb, parkMap, mapLines, trainNow } from './trainmap.js';
import { route as railRoute, meters } from './rail.js';
import { openWhen, whenDialog } from './when.js';
import { tripState as coreTripState, tripEvents, alightText, inLiveWindow as coreInLiveWindow, trainNotices } from './alertcore.js';
import { bikeRule, bikeLines } from './bikes.js';
import { FEAT_ICON, FEAT_NAME, fleetClass, coachLayout, avantiLetters, avantiFleetFor, gcLetters, htLetters, ga755, unitPlan, operatorFeats, tfwUnitFacts, isLoco, sheetFacts, fleetWide } from './fleet.js';
import { loadGa, gaPlanned } from './ga.js';
import { delayRepay } from './delayrepay.js';
import { loadOps, wmtPlan, tpPlan, emrPlan, avtPlan, loadUsual, usualLoad } from './ops.js';
import { isStop, ensurePlace, stopCode, matchStations, matchStops } from './places.js';

const HOURS = 3;
// Last date the timetable covers (for the calendar)
ttDates().then((d) => { if (d.length) { route.maxDate = d.at(-1); if (route.el && !route.detail && route.page === 'search') render(); } }).catch(() => {});
// Journey options (DB Navigator's set, where Trakz has the data): modes, viable only, direct only, change time
/** Route list: the best journeys and up to two slower ways round (shown with Fastest connections off). */
const bestRows = (list) => bestJourneys(list, { alts: 2, wayOk: towards });
/** km between two stations (null if either has no position). */
const kmBetween = (a, b) => {
  const p = state.stationByCrs.get(a);
  const q = state.stationByCrs.get(b);
  if (!p?.la || !q?.la) return null;
  const r = Math.PI / 180;
  const x = (q.lo - p.lo) * r * Math.cos(((p.la + q.la) / 2) * r);
  const y = (q.la - p.la) * r;
  return 6371 * Math.hypot(x, y);
};
/**
 * A slower way round is only worth showing if it changes on the way: each change station no further from
 * the destination than the start is, and not far off to one side (not Stansted Airport for Whittlesford to
 * Peterborough, when Cambridge is on the way).
 */
function towards(j) {
  const from = j.legs[0]?.from;
  const to = j.legs.at(-1)?.to;
  const whole = kmBetween(from, to);
  if (!whole) return true;
  return j.legs.slice(1).every((l) => {
    const toEnd = kmBetween(l.from, to);
    const fromStart = kmBetween(from, l.from);
    return toEnd === null || (toEnd <= whole * 1.1 + 5 && fromStart <= whole * 1.3 + 5);
  });
}
const OPT_DEFAULTS = { direct: false, minChange: 5, viable: false, fastest: true, fewer: false, ops: {}, modes: { express: true, stopping: true, rrb: true, metro: true, bus: true, tram: true, ferry: true } };
const MODES = [['express', 'Express trains'], ['stopping', 'Stopping trains'], ['rrb', 'Rail replacement buses'], ['metro', 'Underground and metro'], ['bus', 'Buses'], ['tram', 'Trams'], ['ferry', 'Ferries']];
// Colour and icon per means of transport (Options page)
// Metro: London Underground and DLR, Tyne and Wear Metro, Glasgow Subway (a generic "M", not any one network's sign)
const METRO_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 19V5l7 8 7-8v14" stroke-width="2.6"/></svg>';
const MODE_LOOK = { rail: ['#C8102E', 'train'], express: ['#282D37', 'train'], stopping: ['#878C96', 'train'], rrb: ['#E87722', 'bus'], metro: ['#1E5AA8', 'metro'], bus: ['#8A2BA8', 'bus'], tram: ['#00875A', 'tram'], ferry: ['#0B6E99', 'ferry'] };
const modeTile = (k) => { const [c, i] = MODE_LOOK[k]; return `<span class="op-tile" style="--mc:${c}">${i === 'metro' ? METRO_ICON : ICON[i]}</span>`; };
// Express: train class 1 in the headcode (Network Rail's express passenger class), and Eurostar; other passenger trains stop more
// Avanti West Coast runs Pendolino expresses with class 9 headcodes too (9G32 Euston to Glasgow); Thameslink's
// class 9 trains are its stopping ones, so class 9 counts only for Avanti
// West Midlands Trains / London Northwestern give their semi-fast regional trains class 1 (1U, 1Y): not express
export const isExpress = (d) => (d?.hc?.[0] === '1' && d?.atoc !== 'LM') || d?.atoc === 'ES' || (d?.atoc === 'VT' && d?.hc?.[0] === '9');
// Train operators (Options): 'only' or 'not' by the timetable's operator code. London Northwestern and West Midlands
// Railway share one code there, so they go together. Metro and ferries go by means of transport instead.
const OP_NAMES = { LM: 'London Northwestern / West Midlands' };
const OP_SHORT = { LM: 'LNWR / WMR' };
const OP_SAME = { LF: 'LD' }; // Lumo: its Euston to Stirling trains have their own code
const OP_FREE = ['LT', 'TW', 'SJ'];
const opCode = (d) => OP_SAME[d?.atoc] || d?.atoc;
const OPS = Object.keys(OPERATORS).filter((k) => !OP_FREE.includes(k) && k !== 'ZZ' && !OP_SAME[k]).sort((a, b) => (OP_NAMES[a] || OPERATORS[a]).localeCompare(OP_NAMES[b] || OPERATORS[b]));
const opsBy = (want) => OPS.filter((k) => route.opts.ops?.[k] === want);
/** Is this train's operator allowed? With any set to "only", just those; else all but the excluded ones. */
function opAllowed(d) {
  const k = opCode(d);
  if (OP_FREE.includes(k) || isShip(d)) return true;
  const only = opsBy('only');
  return only.length ? only.includes(k) : route.opts.ops?.[k] !== 'not';
}
/** Calls at a station by the operators allowed, for planning: a train you've ruled out mustn't push out the ones you want. */
const planCalls = (crs, dates) => stationCalls(crs, dates).then((x) => x.filter(opAllowed));
function opsText() {
  const names = (l) => l.map((k) => OP_SHORT[k] || OPERATORS[k]).join(', ');
  const only = opsBy('only'), not = opsBy('not');
  return only.length ? (only.length < 3 ? `Only ${names(only)}` : `Only ${only.length} operators`) : not.length ? (not.length < 3 ? `Not ${names(not)}` : `${not.length} excluded`) : 'All';
}
/** Which operators call at the stations chosen: listed first. */
function opsHere() {
  const key = `${route.from}|${route.to}`;
  if (route.opsAt?.key !== key) {
    const at = route.opsAt = { key, set: null };
    Promise.all([route.from, route.to].filter((c) => c && !isStop(c)).map((c) => stationCalls(c, [wallDate(route.at ?? wallNow())]).catch(() => [])))
      .then((all) => { at.set = new Set(all.flat().map(opCode)); if (route.optPage === 'ops') render(); });
  }
  return route.opsAt.set || new Set();
}
const MODE_PRESETS = [['all', 'All', () => true]];
const STAY_BIN = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v6M14 11v6"/></svg>';
const stopsText = () => [[route.via, route.viaMins], [route.via2, route.via2Mins]].filter(([c]) => c && state.stationByCrs.get(c))
  .map(([c, m]) => `${state.stationByCrs.get(c).n}${m ? ` (${stayText(m)})` : ''}`).join(', ');
const stayText = (m) => `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')} h`;
const CHANGE_TIMES = [5, 10, 15, 20, 25, 30, 35, 40, 45];
// Transfer time "Standard" (5): each station's own minimum connection time; otherwise at least the time chosen
// Stations' minimum connection times (from Trakz's build of the National Rail timetable); 5 minutes where unknown
const changeTimesReady = fetch('/data/mct.json').then((r) => (r.ok ? r.json() : {})).then(setChangeTimes).catch(() => {});
const changeFloor = () => (route.opts.minChange === 5 ? 0 : route.opts.minChange * 60_000);

function loadOpts() {
  const o = { ...OPT_DEFAULTS, ...storage.get('trakz.routeOpts', {}) };
  const m = o.modes || {};
  // Earlier versions: tube / local
  o.modes = { ...OPT_DEFAULTS.modes, ...(m.tube !== undefined ? { metro: m.tube } : {}), ...(m.local !== undefined ? { bus: m.local, tram: m.local } : {}), ...Object.fromEntries(Object.entries(m).filter(([k]) => k in OPT_DEFAULTS.modes)) };
  return o;
}

const route = {
  el: null, from: null, to: null, via: null, showVia: false, mode: 'dep', at: null, earlier: 0, later: 0,
  opts: loadOpts(), showOpts: false, fPanel: null, optPage: null, kindMenu: false,
  viaMins: 0, via2: null, via2Mins: 0, rows: [], live: {}, tflStatus: new Map(), tfl: new Map(), crowd: new Map(), local: new Map(), trust: new Map(), consist: new Map(), info: null, infoTab: 'journey', jmap: false, showResults: false, page: 'search', liveAt: 0, detail: null, stopsOpen: new Set(), svc: new Map(), prevStops: new Map(), prevS: new Map(),
  loading: false, finding: false, error: null, timer: 0, seq: 0, searchedAt: 0, sig: '',
};
const H = 3_600_000;
const sigOf = () => [route.from, route.to, route.via, route.mode, route.at, route.earlier, route.later, route.opts.direct, route.opts.minChange, route.viaMins, route.via2, route.via2Mins, JSON.stringify(route.opts.modes), JSON.stringify(route.opts.ops), route.opts.viable].join('|');

const findStation = (text) => {
  const q = (text || '').trim().toLowerCase();
  if (!q) return null;
  const crs = q.toUpperCase();
  if (/^[A-Z]{3}$/.test(crs) && state.stationByCrs.has(crs)) return state.stationByCrs.get(crs);
  const m = q.match(/\(([a-z]{3})\)$/);
  if (m && state.stationByCrs.has(m[1].toUpperCase())) return state.stationByCrs.get(m[1].toUpperCase());
  return state.stations.find((s) => s.n.toLowerCase() === q)
    || state.stations.find((s) => s.n.toLowerCase().startsWith(q)) || null;
};

export function closeRoute() {
  clearInterval(route.timer);
  route.el = null;
}

export function openRoute(el, { from, to } = {}) {
  const last = storage.get('trakz.route', {});
  route.el = el;
  const known = (c) => (c && (state.stationByCrs.has(c) || ensurePlace(c)) ? c : null);
  const f = known(from || last.from);
  const t = known(to || last.to);
  const same = f === route.from && t === route.to;
  route.from = f;
  route.to = t;
  if (!from && !to && last.via !== undefined && !same) route.via = known(last.via);
  if (!from && !to && !same) route.viaMins = Number(last.viaMins) || 0;
  if (!from && !to && !same) { route.via2 = known(last.via2); route.via2Mins = Number(last.via2Mins) || 0; }
  clearInterval(route.timer);
  route.timer = setInterval(() => route.el && route.rows.length && refreshLive().then(render), 60_000);
  // Already searching for exactly this
  if (same && f && t && (route.loading || route.finding) && route.sig === sigOf()) { render(); return; }
  // Coming back from a train: keep the results (and the open connection) if they are recent
  if (same && route.rows.length && Date.now() - route.searchedAt < 10 * 60_000 && route.sig === sigOf()) { render(); return; }
  route.detail = null;
  route.earlier = 0;
  route.later = 0;
  if (from || to) route.showResults = true;
  search(true);
}

/**
 * From or to a metro, tram or bus stop: the whole journey comes from Transitous (all UK buses, trams,
 * metros and trains), shown as one link of walks and rides.
 */
async function anywhere(seq, c, noTrains = false) {
  const a = state.stationByCrs.get(route.from);
  const b = state.stationByCrs.get(route.to);
  const utc = (w) => w - ukOffsetMs(w);
  const asJourney = (it) => {
    const depW = isoWall(it.dep);
    const arrW = isoWall(it.arr);
    const l = { kind: 'tube', from: route.from, to: route.to, depW, arrW, t: { local: true, plan: true, walk: false, mins: it.dur, steps: [] } };
    route.local.set(localKey(l), { its: [it] });
    return { depW, arrW, changes: it.transfers || 0, legs: [l] };
  };
  try {
    let rows = [];
    if (route.mode === 'arr') {
      rows = (await localOptions(a, b, utc(c + route.later * H), { arrive: true, modes: transitModes() })) || [];
      if (route.earlier) rows = [...rows, ...((await localOptions(a, b, utc(c - route.earlier * H), { arrive: true, modes: transitModes() })) || [])];
    } else {
      // A few pages: each answer has about five journeys; ask again from just after the last one
      let t = c - route.earlier * H;
      const until = c + (2 + route.later) * H;
      for (let i = 0; i < 2 + Math.ceil(route.later / 2) && t < until; i++) {
        const its = (await localOptions(a, b, utc(t), { modes: transitModes() })) || [];
        if (seq !== route.seq) return;
        rows.push(...its);
        const last = Math.max(...its.map((it) => isoWall(it.dep)));
        if (!its.length || !Number.isFinite(last)) break;
        t = last + 60_000;
      }
    }
    if (seq !== route.seq) return;
    // Trains switched off: nothing with a train in it (Transitous files Thameslink and the like under several modes)
    if (noTrains) rows = rows.filter((it) => !(it.legs || []).some((x) => /RAIL|SUBURBAN|LONG_DISTANCE|NIGHT_RAIL|HIGHSPEED/i.test(x.mode || '') || /thameslink/i.test(x.route || '')
      || /thameslink|great northern|greater anglia|avanti|^lner|c2c|^southern|southeastern|chiltern|crosscountry|^northern( trains)?$|transpennine|east midlands railway|west midlands (trains|railway)|london northwestern|great western|south western|scotrail|transport for wales|merseyrail|gatwick express|heathrow express|grand central|hull trains|lumo|caledonian sleeper|eurostar/i.test(x.agency || '')));
    const seen = new Set();
    route.rows = rows.map(asJourney).filter((j) => { const k = tripKey(j) + j.arrW; if (seen.has(k)) return false; seen.add(k); return true; })
      .sort((p, q) => p.depW - q.depW || p.arrW - q.arrW);
    route.error = null;
  } catch (err) {
    route.error = err.message || 'unavailable';
  }
  route.loading = false;
  route.finding = false;
  route.searchedAt = Date.now();
  route.liveAt = wallNow();
  render();
}

function remember() {
  const { from, to, via } = route;
  if (!from || !to) return;
  storage.set('trakz.route', { from, to, via, viaMins: route.viaMins, via2: route.via2, via2Mins: route.via2Mins });
  const recent = storage.get('trakz.recentRoutes', []).filter((r) => !(r.from === from && r.to === to && (r.via || null) === (via || null)));
  storage.set('trakz.recentRoutes', [{ from, to, via }, ...recent].slice(0, 6));
}

const routeHash = (from, to) => `#route/${encodeURIComponent(from)}/${encodeURIComponent(to)}`;
async function search(fit = false) {
  const { from, to, via } = route;
  route.rows = [];
  route.live = {};
  route.error = null;
  route.detail = null;
  route.sig = sigOf();
  if (!from || !to || from === to) { render(); return; }
  remember();
  const hash = routeHash(from, to);
  if (location.hash !== hash && route.page !== 'board') history.replaceState(state.view, '', hash);
  const a = state.stationByCrs.get(from);
  const b = state.stationByCrs.get(to);
  route.loading = true;
  render();
  const seq = ++route.seq;
  const c = route.at ?? wallNow();
  // Trains switched off (Means of transport): buses, coaches, trams and ferries from Transitous instead
  const noTrains = !route.opts.modes?.express && !route.opts.modes?.stopping && route.opts.modes?.express !== undefined;
  if (isStop(from) || isStop(to) || noTrains) {
    // Transitous is shared and run by volunteers: only ask once someone actually searches
    if (!route.showResults) { route.loading = false; render(); return; }
    await anywhere(seq, c, noTrains);
    return;
  }
  // Departure search: trains leaving from the chosen time. Arrival search: journeys arriving by it.
  let start; let end; let arrLo = -Infinity; let arrHi = Infinity;
  if (route.mode === 'dep') {
    start = c - 5 * 60_000 - route.earlier * H;
    end = c + HOURS * H + route.later * H;
  } else {
    arrLo = c - HOURS * H - route.earlier * H;
    arrHi = c + route.later * H;
    start = arrLo - 6 * H;
    end = arrHi;
  }
  const dates = [...new Set([wallDate(start), wallDate(end), wallDate(end + 6 * H)])];
  await changeTimesReady;
  setTight(!route.opts.viable);
  const minChange = changeFloor();
  let wasted = () => false;
  const keep = (list) => list.map(markStays).filter((j) => j.arrW >= arrLo && j.arrW <= arrHi && modesAllow(j) && !wasted(j)); // filter before bestJourneys prunes the alternatives
  try {
    const [here, there, viaCalls] = await Promise.all([planCalls(from, dates), planCalls(to, dates), via ? planCalls(via, dates) : null]);
    const round = roundabout(here, there);
    // Direct trains just after the time range: a journey with changes that one of them beats (leaves no
    // earlier, arrives no later) is slower than simply waiting for it, so it isn't shown either
    // and the same for direct trains in the time range itself: a journey with changes that a direct train
    // beats is never shown, not even as a slower way round (Audley End to Shelford on the 16:02 to Norwich,
    // back from Cambridge North at 17:10, when the 16:56 direct gets there at 17:10)
    const beat = [...(viaCalls ? [] : directJourneys(from, to, here, there, start - H, end)), ...directJourneys(from, to, here, there, end, end + 6 * H)];
    // Not with a stopover: stopping somewhere on purpose is slower than a direct train, and the train on from
    // the stopover often called at the start already (Euston to Birmingham with 15 min in Rugby)
    if (!viaCalls) wasted = (j) => round(j) || (j.legs.length > 1 && beat.some((k) => k.depW >= j.depW && k.arrW <= j.arrW));
    if (seq !== route.seq) return;
    let direct = directJourneys(from, to, here, there, start, end);
    // Through on a train that divides or joins on the way (London Waterloo to Poole on the part that divides at Southampton)
    await loadAssoc(dates);
    if (seq !== route.seq) return;
    if (!viaCalls) direct = [...direct, ...(await throughJourneys(from, to, here, start, end, there).catch(() => []))];
    const chain = !!viaCalls; // planned stop by stop, each part with as many changes as it needs
    if (chain) direct = []; // planned stop by stop below
    else if (viaCalls) {
      // Via a station: direct trains must call there on the way
      const at = new Map(viaCalls.filter((x) => x.arrW !== null || x.depW !== null).map((x) => [x.key, x]));
      direct = direct.filter((j) => { const v = at.get(j.legs[0].dep.key); const t = v && (v.arrW ?? v.depW); return t && t > j.depW && t < j.arrW; });
    }
    route.rows = bestRows(keep(direct));
    route.loading = false;
    route.finding = true; // one spinner until everything below (changes, TfL buses, live times) is in
    route.searchedAt = Date.now();
    render();
    if (chain && !route.opts.direct) {
      // Stopovers: plan each part (to the first stopover, on to the next, then to the destination) and join them
      // with at least the length of stay at each
      route.rows = [];
      const via2Calls = route.via2 ? await planCalls(route.via2, dates).catch(() => []) : null;
      const pts = [from, via, ...(route.via2 ? [route.via2] : []), to];
      const calls = [here, viaCalls, ...(via2Calls ? [via2Calls] : []), there];
      const stays = [route.viaMins, route.via2Mins].slice(0, pts.length - 2).map((m) => (m || 0) * 60_000);
      const late = stays.reduce((n, x) => n + x, 0) + 6 * H;
      const parts = await Promise.all(pts.slice(0, -1).map(async (p, k) => {
        const at = [p, pts[k + 1], calls[k], calls[k + 1], start, end + (k ? late : 0), k ? [...new Set([...dates, wallDate(end + late)])] : dates, minChange];
        return (await Promise.all([planDeep(...at, 2, true), throughLondon(...at)].map((x) => x.catch(() => [])))).flat();
      }));
      if (seq !== route.seq) return;
      let js = parts[0].filter((x) => !passesTo(x, there));
      for (let k = 1; k < parts.length; k++) {
        const on = k < parts.length - 1 ? parts[k].filter((x) => !passesTo(x, there)) : parts[k];
        js = joinStops(js, on, stays[k - 1], { minChange, maxWait: stays[k - 1] + 2 * H, stopover: true });
      }
      route.rows = bestRows(keep(js));
      await prefetchLocal();
      if (seq !== route.seq) return;
    } else if (!route.opts.direct) {
      const found = viaCalls ? { via: new Map([[via, viaCalls]]) } : await interchanges(from, to, here, there, start, end, dates).catch(() => ({ via: new Map() }));
      if (seq !== route.seq) return;
      route.rows = bestRows([...route.rows, ...keep(changeJourneys(from, to, here, there, found.via, start, end, { minChange }).filter((j) => !viaCalls || !passesTo({ legs: j.legs.slice(0, -1) }, there)))]);
      render();
      // Across London by Tube: get off at one London terminal, Tube to another, train on
      if (!viaCalls && found.reach) {
        const [extra, city] = await Promise.all([
          londonJourneys(from, to, here, there, found, start, end, dates, minChange).catch(() => []),
          cityJourneys(from, to, here, there, found, start, end, dates, minChange).catch(() => []),
        ]);
        if (seq !== route.seq) return;
        route.rows = bestRows([...route.rows, ...keep(extra), ...keep(city)]);
        // One more change on the way, always: it can beat a one-change journey
        {
          render();
          const [more, more2] = await Promise.all([
            hubJourneys(from, to, here, there, found, start, end, dates, minChange).catch(() => []),
            hubFromJourneys(from, to, here, there, found, start, end, dates, minChange).catch(() => []),
          ]);
          if (seq !== route.seq) return;
          route.rows = bestRows([...route.rows, ...keep(more), ...keep(more2)]);
        }
        // As many changes as it takes, always
        {
          render();
          const [deep, lon] = await Promise.all([
            planDeep(from, to, here, there, start, end, dates, minChange, 3, true).catch(() => []),
            throughLondon(from, to, here, there, start, end, dates, minChange).catch(() => []),
          ]);
          if (seq !== route.seq) return;
          route.rows = bestRows([...route.rows, ...keep(deep), ...keep(lon)]);
        }
      }
      // Across the sea: train to a port, the ferry, train on (Isle of Wight, Ireland, the Netherlands, ...)
      if (!viaCalls && (!route.rows.length || [here, there].some((cs) => cs.some((x) => isShip(x))))) {
        render();
        const sea = await ferryJourneys(from, to, here, there, start, end, dates, minChange).catch(() => []);
        if (seq !== route.seq) return;
        route.rows = bestRows([...route.rows, ...keep(sea)]);
      }
      // Bus and tram links: the actual buses and trams before the connections are shown
      await prefetchLocal();
      if (seq !== route.seq) return;
    }
    await refreshLive().catch(() => {});
    if (seq !== route.seq) return;
    route.finding = false;
    render();
    moveRowChanges(seq).catch(() => {});
  } catch (err) {
    if (seq !== route.seq) return;
    route.loading = false;
    route.finding = false;
    route.error = err.message || 'error';
    render();
  }
}

/**
 * Roundabout journeys: getting to a train that already called at the start (walking to Newport for a train
 * that stops at Audley End), or staying on a train past the destination to change somewhere after it.
 */
function roundabout(here, there) {
  const atHere = new Map(here.map((c) => [c.key, c]));
  const atThere = new Map(there.map((c) => [c.key, c]));
  return (j) => j.legs.some((l, i) => {
    if (l.kind === 'tube') return false;
    // A later train that calls at the start, before or after you board it: you could just catch it there
    // (Audley End to Whittlesford and back south on a train that stops at Audley End)
    const h = i > 0 && atHere.get(l.dep.key);
    const hw = h && (h.depW ?? h.arrW);
    if (hw && hw <= l.arr.arrW) return true;
    const t = i < j.legs.length - 1 && atThere.get(l.dep.key);
    const tw = t && (t.arrW ?? t.depW);
    return !!(tw && tw > l.dep.depW && tw <= l.arr.arrW);
  });
}

/** Does a train in the journey call at the destination on the way (so going via somewhere first doubles back)? */
function passesTo(j, there) {
  const at = new Map(there.map((c) => [c.key, c]));
  return j.legs.some((l) => {
    const c = l.dep && at.get(l.dep.key);
    const t = c && (c.arrW ?? c.depW);
    return t && t > l.dep.depW && t < l.arr.arrW + 1;
  });
}

/**
 * Likely change stations: stations that trains leaving `from` call at afterwards and trains reaching `to`
 * call at beforehand (from a sample of each), not far off the way. Returns Map CRS -> that station's calls.
 */
async function interchanges(from, to, here, there, start, end, dates) {
  const a = state.stationByCrs.get(from);
  const b = state.stationByCrs.get(to);
  // Several trains of each kind (same operator, route and class), taken in turn so every kind is in: fast and
  // stopping trains of one operator share a kind, and a single sample often misses the stations only some call at
  const sample = (calls, ok, group, per = 6, cap = 96) => {
    const seen = new Map();
    for (const c of calls) {
      if (!ok(c)) continue;
      const g = group(c);
      if (!seen.has(g)) seen.set(g, []);
      if (seen.get(g).length < per) seen.get(g).push(c);
    }
    const lists = [...seen.values()];
    const out = [];
    for (let k = 0; k < per && out.length < cap; k++) for (const l of lists) if (l[k] && out.length < cap) out.push(l[k]);
    return out;
  };
  const outs = sample(here, (c) => c.depW !== null && c.depW >= start && c.depW <= end, (c) => `${c.dest}|${c.atoc}|${c.hc?.[0]}`);
  const ins = sample(there, (c) => c.arrW !== null && c.arrW >= start && c.arrW <= end + 3 * 3_600_000, (c) => `${c.origin}|${c.atoc}|${c.hc?.[0]}`);
  const stops = async (list, crs, after) => {
    const set = new Set();
    const count = new Map(); // how many of the sampled trains call there
    set.count = count;
    const svcs = await Promise.all(list.map((c) => service(c.uid, c.date).catch(() => null)));
    for (const svc of svcs) {
      const calls = (svc?.calls || []).filter((x) => x.crs && !x.isPass);
      const i = calls.findIndex((x) => x.crs === crs);
      if (i < 0) continue;
      for (const x of after ? calls.slice(i + 1) : calls.slice(0, i)) { set.add(x.crs); count.set(x.crs, (count.get(x.crs) || 0) + 1); }
    }
    return set;
  };
  const [reach, feed] = await Promise.all([stops(outs, from, true), stops(ins, to, false)]);
  const direct = km(a, b);
  const common = [...reach].filter((x) => x !== from && x !== to && feed.has(x) && state.stationByCrs.has(x))
    .map((x) => { const st = state.stationByCrs.get(x); return [x, km(a, st) + km(st, b)]; })
    .sort((p, q) => p[1] - q[1]);
  let cands = common.filter(([, d]) => d <= direct * 1.6 + 15).slice(0, 16);
  // Nothing on the way (Audley End to Witham changes in London): the nearest few further out
  if (cands.length < 2) cands = common.filter(([, d]) => d <= direct * 5 + 60).slice(0, Math.max(4, cands.length));
  // Also the busiest stations the first trains reach on the way, even if no sampled train into the destination
  // called there: their own timetables show whether a train goes on (changeJourneys checks each one)
  const extra = [...reach].filter((x) => x !== from && x !== to && !cands.some(([y]) => y === x) && state.stationByCrs.has(x))
    .map((x) => { const st = state.stationByCrs.get(x); return [x, km(a, st) + km(st, b), reach.count.get(x) || 0]; })
    .filter(([, d]) => d <= direct * 1.6 + 15)
    .sort((p, q) => q[2] - p[2] || p[1] - q[1]).slice(0, 8).map(([x, d]) => [x, d]);
  cands = [...cands, ...extra];
  const lists = await Promise.all(cands.map(([x]) => planCalls(x, dates).catch(() => [])));
  return { via: new Map(cands.map(([x], i) => [x, lists[i]])), reach, feed };
}

/** Every journey with up to one change of train (plus Tube, bus or tram links) from one station to another. */
export async function planTo(from, to, here, there, start, end, dates, minChange) {
  const direct = directJourneys(from, to, here, there, start, end);
  const found = await interchanges(from, to, here, there, start, end, dates).catch(() => null);
  if (!found) return direct;
  const [lon, city] = await Promise.all([
    londonJourneys(from, to, here, there, found, start, end, dates, minChange).catch(() => []),
    cityJourneys(from, to, here, there, found, start, end, dates, minChange).catch(() => []),
  ]);
  const out = bestJourneys([...direct, ...changeJourneys(from, to, here, there, found.via, start, end, { minChange }), ...lon, ...city].filter(modesAllow));
  out.found = found;
  return out;
}

/** 05:00 on the morning after an evening arrival (an arrival after midnight counts as the same night). */
const morningAfter = (w) => dateWallMs(wallDate(w - 3 * H)) + 24 * H + 5 * H;

/**
 * As many changes as it takes: plan with up to one change (planTo); when that finds little, go by way of busy
 * stations on the way (ones the first trains call at, or ones trains into the destination come from) and plan
 * each side again, up to `depth` more times.
 */
export async function planDeep(from, to, here, there, start, end, dates, minChange, depth = 3, first = false) {
  const base = await planTo(from, to, here, there, start, end, dates, minChange).catch(() => []);
  if ((base.length >= 3 && depth < 3) || depth <= 0 || !base.found) return base; // the top level always looks further
  const S = (c) => state.stationByCrs.get(c);
  const a = S(from);
  const b = S(to);
  if (!a || !b) return base;
  const direct = km(a, b);
  const near = (x) => x !== from && x !== to && S(x) && km(a, S(x)) + km(S(x), b) <= direct * 1.5 + 30;
  // Two ways on: the busiest station (most trains go there) and the one that gets furthest (closest to the far end)
  const rank = (m, toward) => {
    const c = [...(m || new Map())].filter(([x]) => near(x) && km(S(x), toward) < km(a === toward ? b : a, toward) - 5);
    const busiest = [...c].sort((p, q) => q[1] - p[1] || km(S(p[0]), toward) - km(S(q[0]), toward))[0]?.[0];
    const furthest = [...c].filter(([, n]) => n >= 2 || c.length < 6).sort((p, q) => km(S(p[0]), toward) - km(S(q[0]), toward))[0]?.[0];
    return [...new Set([furthest, busiest].filter(Boolean))];
  };
  const fwd = rank(base.found.reach?.count, b); // trains from here go there, closer to the destination
  // Nothing yet: also by way of the junction, the station with the most trains (Darlington for Newton Aycliffe)
  if (!base.length && first) { // only where the journey starts: at every step it would take far too long
    const junction = [...(base.found.via || new Map())].filter(([x]) => near(x) && base.found.reach?.has(x)).sort((p, q) => q[1].length - p[1].length)[0]?.[0];
    if (junction && !fwd.includes(junction)) fwd.push(junction);
  }
  const bwd = rank(base.found.feed?.count, a).filter((x) => !fwd.includes(x)).slice(0, 1); // trains into the destination come from there
  const wait = { minChange, maxWait: direct > 250 ? 5 * H : 2 * H }; // long journeys: rarer trains, longer waits
  const days = (lo, hi) => [...new Set([wallDate(lo), wallDate(hi), wallDate(hi + 6 * H)])];
  const callsAt = (x, d) => base.found.via?.get(x) || planCalls(x, d).catch(() => []);
  const lists = await Promise.all([
    ...fwd.map(async (h) => {
      const hc = await callsAt(h, days(start, end + 6 * H));
      const firsts = directJourneys(from, h, here, hc, start, end);
      if (!firsts.length) return [];
      const lo = Math.min(...firsts.map((f) => f.arrW));
      const hi = Math.max(...firsts.map((f) => f.arrW)) + wait.maxWait;
      const rest = await planDeep(h, to, hc, there, lo, hi, days(lo, hi), minChange, depth - 1);
      const js = joinStops(firsts, rest, 0, wait);
      if (js.length || direct < 150) return js;
      // Nothing more tonight: on with the first trains the next morning (an overnight stop at the change)
      const am = morningAfter(Math.max(...firsts.map((f) => f.arrW)));
      const d2 = days(am, am + 6 * H);
      const [hc2, there2] = await Promise.all([planCalls(h, d2).catch(() => []), planCalls(to, d2).catch(() => [])]);
      const rest2 = await planDeep(h, to, hc2, there2, am, am + 6 * H, d2, minChange, depth - 1);
      return joinStops(firsts, rest2, 0, { minChange, maxWait: 16 * H });
    }),
    ...bwd.map(async (h) => {
      const hc = await callsAt(h, days(start, end + 6 * H));
      const firsts = await planDeep(from, h, here, hc, start, end, dates, minChange, depth - 1);
      if (!firsts.length) return [];
      const lo = Math.min(...firsts.map((f) => f.arrW));
      const hi = Math.max(...firsts.map((f) => f.arrW)) + wait.maxWait;
      const onwards = directJourneys(h, to, hc, there, lo, hi);
      return joinStops(firsts, onwards, 0, wait);
    }),
  ]);
  const out = bestJourneys([...base, ...lists.flat()].filter(modesAllow));
  out.found = base.found;
  return out;
}

/**
 * Journeys with a ferry crossing: the sailings in the rail timetable (ships.json: port pairs with a sailing
 * that day), the ones whose crossing brings the destination closer and isn't far off the way, then trains to
 * the port and on from the other side. Sailings are few, so the ferry may leave hours after the train arrives.
 */
export async function ferryJourneys(from, to, here, there, start, end, dates, minChange) {
  if (!{ ...OPT_DEFAULTS.modes, ...route.opts.modes }.ferry) return [];
  const S = (c) => state.stationByCrs.get(c);
  const a = S(from);
  const b = S(to);
  const late = end + 30 * H;
  const fdates = [...new Set([...dates, wallDate(late)])];
  const lists = await Promise.all(fdates.map((d) => getJSON(`/tt/${d}/ships.json`).catch(() => [])));
  const pairs = [...new Map(lists.flat().map(([p, q]) => [`${p}>${q}`, [p, q]])).values()];
  const direct = km(a, b);
  const cands = pairs.filter(([p, q]) => S(p) && S(q) && p !== to && q !== from && km(S(q), b) < km(S(p), b))
    .map(([p, q]) => [p, q, km(a, S(p)) + km(S(p), S(q)) + km(S(q), b)])
    .filter(([, , d]) => d <= direct * 1.6 + 40)
    .sort((x, y) => x[2] - y[2]).slice(0, 3);
  const calls = (c) => (c === from ? here : c === to ? there : planCalls(c, fdates).catch(() => []));
  const parts = await Promise.all(cands.map(async ([p, q]) => {
    const [pc, qc] = await Promise.all([calls(p), calls(q)]);
    const ships = directJourneys(p, q, pc, qc, start, late).filter((j) => j.legs.every((l) => isShip(l.dep)));
    if (!ships.length) return [];
    const toPort = from === p ? null : await planDeep(from, p, here, pc, start, end, dates, minChange, 2).catch(() => []);
    let js = toPort ? joinStops(toPort.filter((j) => !j.legs.some((l) => isShip(l.dep))), ships, 0, { minChange, maxWait: 18 * H })
      : ships.filter((j) => j.depW >= start && j.depW <= end);
    if (q === to || !js.length) return js;
    // On from the far side, planned around when the ferries get in (a long window would sample mostly
    // other days' trains and miss today's, e.g. a rail replacement bus)
    const arr = js.map((j) => j.arrW);
    const lo = Math.min(...arr);
    const hi = Math.max(...arr) + 6 * H;
    const onward = await planDeep(q, to, qc, there, lo, hi, [...new Set([wallDate(lo), wallDate(hi)])], minChange, 2).catch(() => []);
    return joinStops(js, onward.filter((j) => !j.legs.some((l) => isShip(l.dep))), 0, { minChange, maxWait: 6 * H });
  }));
  return bestJourneys(parts.flat());
}

/**
 * The same from the start: on a branch line (Braintree, whose trains only go to Witham) take a train to the
 * junction first, then plan on from there (with a change, or across London).
 */
async function hubFromJourneys(from, to, here, there, found, start, end, dates, minChange) {
  const S = (c) => state.stationByCrs.get(c);
  const a = S(from);
  const b = S(to);
  const direct = km(a, b);
  const hubs = [...(found.reach?.count || new Map())]
    .filter(([x]) => x !== from && x !== to && S(x) && km(a, S(x)) + km(S(x), b) <= direct * 1.4 + 20 && km(a, S(x)) < direct)
    .sort((p, q) => q[1] - p[1] || km(a, S(q[0])) - km(a, S(p[0])))
    .slice(0, 3).map(([x]) => x);
  const lists = await Promise.all(hubs.map(async (h) => {
    const hc = found.via?.get(h) || await planCalls(h, dates).catch(() => []);
    const firsts = directJourneys(from, h, here, hc, start, end);
    if (!firsts.length) return [];
    const rest = await planTo(h, to, hc, there, start, end + 3 * H, dates, minChange).catch(() => []);
    return joinStops(firsts, rest, 0, { minChange });
  }));
  return lists.flat();
}

/**
 * Journeys with one more change: plan to a busy station that many trains into the destination call at
 * (Manchester Piccadilly for Manchester Airport, say), then take a train on from there.
 */
async function hubJourneys(from, to, here, there, found, start, end, dates, minChange) {
  const S = (c) => state.stationByCrs.get(c);
  const a = S(from);
  const b = S(to);
  const direct = km(a, b);
  const hubs = [...(found.feed?.count || new Map())]
    .filter(([x]) => x !== from && x !== to && S(x) && km(a, S(x)) + km(S(x), b) <= direct * 1.4 + 20 && km(S(x), b) < direct)
    // Busiest first; on a tie the one furthest back along the line (the junction a branch line starts at)
    .sort((p, q) => q[1] - p[1] || km(S(q[0]), b) - km(S(p[0]), b))
    .slice(0, 4).map(([x]) => x);
  const lists = await Promise.all(hubs.map(async (h) => {
    const hc = found.via?.get(h) || await planCalls(h, dates).catch(() => []);
    const firsts = await planTo(from, h, here, hc, start, end, dates, minChange).catch(() => []);
    if (!firsts.length) return [];
    const onwards = directJourneys(h, to, hc, there, start, end + 8 * H);
    return extendJourneys(firsts, onwards, { minChange });
  }));
  return lists.flat();
}

/**
 * Long journeys by way of London, planned in two halves: to the terminal that the far end's trains use, then on from
 * it. Each half has its own changes, so a change (or a walk across Glasgow) before London and a Tube after it can both
 * be in one journey (High Street to Putney, Newton Aycliffe to Surrey Quays).
 */
const TERMINALS = ['EUS', 'KGX', 'STP', 'PAD', 'LST', 'MYB', 'WAT', 'VIC', 'LBG'];
async function throughLondon(from, to, here, there, start, end, dates, minChange) {
  const S = (c) => state.stationByCrs.get(c);
  const a = S(from);
  const b = S(to);
  if (route.opts.modes?.metro === false || !a || !b) return [];
  const direct = km(a, b);
  const terms = TERMINALS.filter((t) => t !== from && t !== to && S(t) && km(a, S(t)) + km(S(t), b) <= direct * 1.25 + 30);
  if (direct < 100 || !terms.length) return [];
  const out = km(a, S(terms[0])) >= km(b, S(terms[0])); // the far end is where it starts
  const far = out ? a : b;
  const days = [...new Set([...dates, wallDate(end + 8 * H)])];
  const lists = await Promise.all(terms.map((t) => planCalls(t, days).catch(() => [])));
  const byName = new Map(state.stations.map((x) => [x.n, x]));
  // How directly each terminal's trains come by way of the far end (1: right through it)
  const all = terms.map((t, i) => {
    const ends = new Map();
    for (const c of lists[i]) {
      const w = out ? c.arrW : c.depW;
      if (w !== null && w >= start && w <= end + 8 * H) { const n = out ? c.origin : c.dest; ends.set(n, (ends.get(n) || 0) + 1); }
    }
    let score = Infinity;
    let near = Infinity; // a line cut short by works: its trains start part of the way along instead
    for (const n of ends.keys()) {
      const e = byName.get(n);
      const len = e && km(e, S(t));
      if (len > 40) score = Math.min(score, (km(e, far) + km(far, S(t))) / len);
      if (len > km(far, S(t)) * 0.4) near = Math.min(near, (km(far, e) + len) / km(far, S(t)));
    }
    return { t, calls: lists[i], score, near };
  });
  const whole = all.filter((x) => x.score <= 1.3).sort((p, q) => p.score - q.score);
  const ranked = (whole.length ? whole : all.filter((x) => x.near <= 1.15).sort((p, q) => p.near - q.near)).slice(0, 2);
  const [tube, status] = RAIL_TUBE[to] ? await Promise.all([loadTube().catch(() => null), tflStatus().catch(() => null)]) : [];
  const parts = await Promise.all(ranked.map(async ({ t, calls }) => {
    let firsts = await planTo(from, t, here, calls, start, end, dates, minChange).catch(() => []);
    if (!firsts.length) firsts = await planDeep(from, t, here, calls, start, end, days, minChange, 2, true).catch(() => []);
    if (!firsts.length) return [];
    const lo = Math.min(...firsts.map((j) => j.arrW));
    const hi = Math.max(...firsts.map((j) => j.arrW)) + 2 * H;
    const d2 = [...new Set([wallDate(lo), wallDate(hi), wallDate(hi + 3 * H)])];
    const [tc, tt] = await Promise.all([planCalls(t, d2).catch(() => []), planCalls(to, d2).catch(() => [])]);
    const rest = await planTo(t, to, tc, tt, lo, hi, d2, minChange).catch(() => []);
    // To a station in London: the Tube there may be all that's left
    const across = tube ? firsts.filter((j) => tubeRunning(j.arrW)).map((j) => {
      const x = tube.transfer(t, to, tube.linesFor(closedLines(j.arrW, status, wallNow())));
      return x && Object.assign(journey([...j.legs, { kind: 'tube', from: t, to, t: x, depW: j.arrW, arrW: j.arrW + x.mins * 60_000 }]), { tflPending: true });
    }).filter(Boolean) : [];
    return [...joinStops(firsts, rest, 0, { minChange, maxWait: 2 * H }), ...across];
  }));
  return bestJourneys(parts.flat().filter((j) => new Set(j.legs.map((l) => l.from)).size === j.legs.length).filter(modesAllow));
}

/** Journeys with a Tube (or walking) link between two London rail stations. */
async function londonJourneys(from, to, here, there, { reach, feed, via }, start, end, dates, minChange) {
  const a = state.stationByCrs.get(from);
  const b = state.stationByCrs.get(to);
  const london = (x) => RAIL_TUBE[x] && state.stationByCrs.has(x);
  // The nearest few London stations on the way, and the busiest (Paddington for Reading, though the Elizabeth line is nearer)
  const pick = (set, near, also) => {
    const c = [...set].filter((x) => london(x) && x !== from && x !== to);
    const nearest = [...c].sort((p, q) => km(state.stationByCrs.get(p), near) - km(state.stationByCrs.get(q), near)).slice(0, 3);
    const busiest = [...c].sort((p, q) => (set.count?.get(q) || 0) - (set.count?.get(p) || 0)).slice(0, 3);
    return [...new Set([...nearest, ...busiest])].concat(also ? [also] : []);
  };
  if (route.opts.modes?.metro === false) return [];
  const xs = pick(reach, b, london(from) ? from : null);
  const ys = pick(feed, a, london(to) ? to : null);
  if (!xs.length || !ys.length) return [];
  const [tube, status] = await Promise.all([loadTube(), tflStatus().catch(() => null)]);
  const now = wallNow();
  const transfer = (x, y, w) => tube.transfer(x, y, tube.linesFor(closedLines(w, status, now)));
  const calls = async (x) => (x === from ? here : x === to ? there : via.get(x) || planCalls(x, dates).catch(() => []));
  const [xc, yc] = await Promise.all([Promise.all(xs.map(calls)), Promise.all(ys.map(calls))]);
  const all = tubeJourneys(from, to, here, there, new Map(xs.map((x, i) => [x, xc[i]])), new Map(ys.map((y, i) => [y, yc[i]])),
    transfer, tubeRunning, start, end, { minChange });
  // Typical Tube times are rough: keep the best way across from each station you could get off at (for each
  // train in), and let TfL's real times decide between them before any is dropped
  const best = new Map();
  for (const j of all) {
    // Starting with the Tube: each train on is a journey of its own (only the first was kept)
    const k = j.legs[0].kind === 'tube' ? `${j.legs[0].to}|${j.legs[1]?.dep?.key}` : `${j.legs[0].dep.key}|${j.legs[0].to}`;
    if (!best.has(k) || j.arrW < best.get(k).arrW) best.set(k, j);
  }
  return [...best.values()].map((j) => (j.legs[0].kind === 'tube' ? j : Object.assign(j, { tflPending: true })));
}

/** Journeys with a bus, tram or walking link between two nearby rail stations outside London. */
async function cityJourneys(from, to, here, there, { reach, feed, via }, start, end, dates, minChange) {
  const S = (c) => state.stationByCrs.get(c);
  const a = S(from);
  const b = S(to);
  const metroOn = route.opts.modes?.metro !== false;
  const busOn = route.opts.modes?.bus !== false || route.opts.modes?.tram !== false;
  const xsAll = [...reach, from].filter((x) => S(x) && x !== to);
  const ysAll = [...feed, to].filter((y) => S(y) && y !== from);
  const pairs = [];
  for (const x of xsAll) {
    if (x !== from && feed.has(x)) continue; // trains go on from there anyway
    for (const y of ysAll) {
      if (x === y || (metroOn && RAIL_TUBE[x] && RAIL_TUBE[y])) continue; // London: the Tube does this, unless metro is switched off
      const t = localTransfer(S(x), S(y));
      if (t && (t.walk || busOn)) pairs.push([x, y, km(a, S(x)) + t.km + km(S(y), b)]);
    }
  }
  const best = pairs.sort((p, q) => p[2] - q[2]).slice(0, 6);
  if (!best.length) return [];
  const ok = new Set(best.map(([x, y]) => `${x}>${y}`));
  const xs = [...new Set(best.map((p) => p[0]))];
  const ys = [...new Set(best.map((p) => p[1]))];
  const calls = async (x) => (x === from ? here : x === to ? there : via.get(x) || planCalls(x, dates).catch(() => []));
  const [xc, yc] = await Promise.all([Promise.all(xs.map(calls)), Promise.all(ys.map(calls))]);
  return tubeJourneys(from, to, here, there, new Map(xs.map((x, i) => [x, xc[i]])), new Map(ys.map((y, i) => [y, yc[i]])),
    (x, y) => (ok.has(`${x}>${y}`) ? localTransfer(S(x), S(y)) : null), localRunning, start, end, { minChange });
}

/** Live departure status for each leg, and the expected arrival at the end of the leg. */
async function refreshLive() {
  route.liveAt = wallNow();
  const legs = route.rows.flatMap((j) => j.legs).filter((l) => l.kind !== 'tube');
  if (!legs.length) return;
  const byStation = new Map();
  for (const l of legs) {
    if (!byStation.has(l.from)) byStation.set(l.from, []);
    byStation.get(l.from).push(l);
  }
  const stations = [...byStation.keys()].sort((x, y) => (x === route.from ? -1 : y === route.from ? 1 : byStation.get(y).length - byStation.get(x).length)).slice(0, 5);
  await Promise.all(stations.map(async (crs) => {
    const ls = byStation.get(crs);
    const deps = ls.map((l) => l.dep.depW);
    const [wide, near] = await Promise.all([
      ldbDepartures(crs, Math.min(...deps) - 60 * 60_000, Math.max(...deps) + 30 * 60_000).catch(() => null),
      // your own trains, from a short window right at their times (a busy station's board is cut at 25 trains)
      Promise.all(deps.map((d) => ldbDepartures(crs, d - 3 * 60_000, d + 3 * 60_000, true).catch(() => null))),
    ]);
    const all = new Map();
    for (const g of [wide, ...near]) for (const s of g?.services || []) all.set(s.id, s);
    if (!all.size) return;
    const got = { services: [...all.values()], msgs: wide?.msgs || [] };
    for (const l of ls) {
      const want = Math.round((l.dep.depW % 86_400_000) / 60_000);
      const s = got.services.find((x) => hm(x.std) === want && ((x.dc || []).includes(l.to) || (x.cp || []).some((p) => p[0] === l.to)));
      if (!s) continue;
      const cp = (s.cp || []).find((p) => p[0] === l.to);
      let arrLate = null;
      if (cp) {
        const [, , st, et, at, x] = cp;
        const t = at && at !== 'On time' ? hm(at) : et && et !== 'On time' ? hm(et) : (at === 'On time' || et === 'On time') ? hm(st) : null;
        if (x) arrLate = 'x';
        else if (t !== null && hm(st) !== null) arrLate = diffMin(hm(st), t);
      }
      // The trains before this one to the same place, back to the last one that runs: each cancelled one
      // puts its passengers on this train
      const callsTo = (x) => (x.dc || []).includes(l.to) || (x.cp || []).some((p) => p[0] === l.to);
      const before = got.services.filter((x) => x !== s && hm(x.std) !== null && diffMin(hm(x.std), want) > 0 && diffMin(hm(x.std), want) <= 90 && callsTo(x))
        .sort((p, q) => diffMin(hm(p.std), want) - diffMin(hm(q.std), want));
      // cancelled for this trip: the whole train, or just its stop where you get off (it ends short or is cut back)
      const xHere = (x) => !!x.x || (x.cp || []).some((p) => p[0] === l.to && p[5]);
      const run = before.findIndex((x) => !xHere(x));
      const prevXs = (run < 0 ? before : before.slice(0, run)).map((x) => x.std).reverse();
      route.live[liveKey(l)] = { e: departureEntry(s), arrLate, s, prevX: prevXs.length ? prevXs : null, alt: await otherRoutes(crs, l, s, got, want).catch(() => null) };
    }
  }));
  // The other part of a train that divides or joins: its units say which coaches go where
  const parts = legs.flatMap((l) => (route.svc.get(l.dep.key)?.as || []).map((row) => partKey(row, String(l.dep.key).split('@')[1])));
  await Promise.all([loadConsists([...legs.map((l) => l.dep.key), ...parts]), legs.some((l) => l.dep.atoc === 'CC') ? loadC2c() : null, loadUsual(legs.map((l) => l.dep.atoc)).catch(() => {}), loadIslands(), loadSides()]);
  if (route.rows.some(hasTube)) route.tflStatus = await tflStatus().catch(() => route.tflStatus);
  const open = route.detail && route.rows.find((x) => tripKey(x) === route.detail);
  if (open) await loadTfl(open);
}
const liveKey = (l) => `${l.from}|${l.dep.key}`;

/**
 * Other ways from the same station to the same place (Cambridge to London Kings Cross, when this train goes
 * to Liverpool Street): their passengers end up on this train when they're cancelled, or when there are none
 * today although the timetable for the same day next week has them (engineering works).
 * Returns { x: number cancelled, to: name } or { none: name } or null.
 */
async function otherRoutes(crs, l, s, got, want) {
  const S = (c) => state.stationByCrs.get(c);
  const dest = S(l.to);
  if (!dest) return null;
  const mine = new Set([...(s.dc || []), ...(s.cp || []).map((p) => p[0])]);
  const inLondon = (c) => !!RAIL_TUBE[c];
  const area = (c) => c !== l.to && !mine.has(c) && S(c) && (inLondon(l.to) ? inLondon(c) : km(S(c), dest) <= 5);
  const near = (x) => hm(x.std) !== null && Math.abs(diffMin(want, hm(x.std))) <= 60;
  const altOf = (x) => [...(x.dc || []), ...(x.cp || []).map((p) => p[0])].find(area);
  const others = got.services.filter((x) => x !== s && near(x) && altOf(x));
  const xs = others.filter((x) => x.x);
  if (xs.length) return { x: xs.length, to: name(altOf(xs[0])) };
  if (others.length) return null;
  // None at all around this time: does the same day next week have some? Then they're missing today.
  const ref = l.dep.depW + 7 * 86_400_000;
  if (!route.maxDate || wallDate(ref) > route.maxDate) return null;
  const names = new Map([...state.stationByCrs.values()].filter((st) => area(st.c)).map((st) => [st.n, st.c]));
  const rows = await stationCalls(crs, [wallDate(ref)]);
  const usual = rows.filter((r) => r.depW !== null && Math.abs(r.depW - ref) <= 60 * 60_000 && names.has(r.dest) && !r.flags?.includes('B'));
  if (usual.length < 2) return null;
  // and none in today's timetable either (not just missing from the live board)
  const today = await stationCalls(crs, [wallDate(l.dep.depW)]);
  if (today.some((r) => r.depW !== null && Math.abs(r.depW - l.dep.depW) <= 60 * 60_000 && names.has(r.dest) && !r.flags?.includes('B') && !r.flags?.includes('C'))) return null;
  return { none: usual[0].dest };
}

const tflKey = (l) => `${l.from}>${l.to}@${l.depW}`;
/** Transitous modes for the means of transport switched on in Options ('' when all are on). */
function transitModes() {
  const m = { ...OPT_DEFAULTS.modes, ...route.opts.modes };
  if (m.metro && m.bus && m.tram && (m.express || m.stopping)) return '';
  // Not RAIL: Transitous counts the Tube as rail, and trains between stations come from our own timetable
  return ['FERRY', ...(m.bus ? ['BUS', 'COACH'] : []), ...(m.tram ? ['TRAM'] : []), ...(m.metro ? ['SUBWAY', 'METRO'] : [])].join(',');
}
const localKey = (l) => `${tflKey(l)}|${transitModes()}`;
const hasTube = (j) => j.legs.some((l) => l.kind === 'tube' && l.t.steps.some((x) => x.kind === 'tube'));

/** Live TfL information for a journey's Tube legs: TfL's route and the next trains where you board. */
async function loadTfl(j) {
  loadLocal(j);
  loadStops(j);
  if (!hasTube(j)) return;
  if (!route.tflStatus.size) route.tflStatus = await tflStatus().catch(() => route.tflStatus);
  const now = wallNow();
  await Promise.all(j.legs.filter((l) => l.kind === 'tube').map(async (l) => {
    const k = tflKey(l);
    const cur = route.tfl.get(k) || {};
    if (!cur.j && !cur.failed) {
      const a = state.stationByCrs.get(l.from);
      const b = state.stationByCrs.get(l.to);
      cur.j = a && b ? await tflJourney(a, b, l.depW).catch(() => null) : null;
      cur.failed = !cur.j;
    }
    const first = cur.j?.legs.find((x) => x.lineId && x.from?.id);
    if (first && first.dep - now < 45 * 60_000 && first.dep > now - 5 * 60_000) cur.next = await tflArrivals(first.from.id, first.lineId, first.dir).catch(() => null);
    route.tfl.set(k, cur);
    // TfL's station busyness where you board each Tube line
    await Promise.all((cur.j?.legs || []).filter((x) => x.lineId && /^940G/.test(x.from?.id || '') && !route.crowd.has(x.from.id))
      .map((x) => tflCrowding(x.from.id).then((c) => route.crowd.set(x.from.id, c || {})).catch(() => {})));
  }));
  if (route.detail === tripKey(j)) render();
}

/** Each train's calling points, so a connection shows how many stops each leg has. */
async function loadStops(j) {
  const ls = j.legs.filter((l) => l.dep?.uid && !route.svc.has(l.dep.key));
  if (ls.length) await Promise.all(ls.map((l) => service(l.dep.uid, l.dep.date).then((svc) => svc && (route.svc.set(l.dep.key, svc), loadParts(svc, l.dep.date))).catch(() => {})));
  const was = tripKey(j);
  const moved = bestChanges(j);
  if (moved && route.detail === was) route.detail = tripKey(j);
  // Live times for the new change station (Darwin's board there)
  if (moved) refreshLive().then(() => { if (route.detail === tripKey(j) && route.info === null) render(); }).catch(() => {});
  if ((ls.length || moved) && route.detail === tripKey(j) && route.info === null) render();
}

/**
 * The results cards too: load the trains either side of each train-to-train change (first 12 journeys) and
 * move the change where the connection is longest, then fetch live times for the new change stations.
 */
async function moveRowChanges(seq) {
  const rows = route.rows.filter((j) => j.legs.length > 1).slice(0, 12);
  const need = new Map();
  for (const j of rows) {
    j.legs.forEach((l, k) => {
      const nb = [j.legs[k - 1], j.legs[k + 1]].some((m) => m && m.kind !== 'tube' && m.dep);
      if (l.kind !== 'tube' && l.dep?.uid && nb && !route.svc.has(l.dep.key)) need.set(l.dep.key, l.dep);
    });
  }
  await Promise.all([...need.values()].map((d) => service(d.uid, d.date).then((svc) => svc && route.svc.set(d.key, svc)).catch(() => {})));
  if (seq !== route.seq) return;
  let moved = false;
  for (const j of rows) {
    const was = tripKey(j);
    const further = await joinLater(j).catch(() => false);
    if (seq !== route.seq) return;
    if (bestChanges(j) || further) { moved = true; if (route.detail === was) route.detail = tripKey(j); }
  }
  if (!moved) return;
  // The same trains found twice with different change stations are now one journey
  const seen = new Set();
  route.rows = route.rows.filter((j) => { const k = tripKey(j); if (seen.has(k)) return false; seen.add(k); return true; });
  render();
  await refreshLive().catch(() => {});
  if (seq === route.seq) render();
}

/** Change on to the next train further along when another train gets there with longer to change (joinFurtherOn). */
async function joinLater(j) {
  const stops = j.vias || [route.via, route.via2];
  let moved = false;
  for (let k = 0; k < j.legs.length - 1; k++) {
    const [a, b] = [j.legs[k], j.legs[k + 1]];
    if (a.kind === 'tube' || b.kind === 'tube' || !a.dep || !b.dep || stops.includes(a.to) || isShip(a.dep) || isShip(b.dep)) continue;
    const sb = route.svc.get(b.dep.key)?.calls.filter((c) => !c.isPass && c.crs);
    if (!sb) continue;
    const b0 = sb.findIndex((c) => c.crs === b.from && c.depW === b.dep.depW);
    const b1 = sb.findIndex((c, n) => n > b0 && c.crs === b.to);
    if (b0 < 0 || b1 < 0) continue;
    const next = sb.slice(b0 + 1, b1).filter((c) => c.depW !== null && c.act !== 'D' && c.crs !== a.from).slice(0, 4);
    if (!next.length) continue;
    const dates = [...new Set([a.dep.date, wallDate(a.dep.depW), wallDate(b.dep.depW)])];
    const [here, ...calls] = await Promise.all([a.from, ...next.map((c) => c.crs)].map((c) => planCalls(c, dates)));
    const got = joinFurtherOn(a, b, here, next.map((c, n) => ({ crs: c.crs, depW: c.depW, plat: c.plat, calls: calls[n] })),
      (crs, x, y) => changeTime(crs, changeFloor(), x.dep.atoc, y.dep.atoc), (l) => !isShip(l.dep) && !!l.dep.flags?.includes('B') === !!a.dep.flags?.includes('B') && modesAllow({ legs: [l] }));
    if (!got) continue;
    const svc = await service(got[0].dep.uid, got[0].dep.date).catch(() => null);
    if (svc) route.svc.set(got[0].dep.key, svc);
    j.legs[k] = got[0];
    j.legs[k + 1] = got[1];
    Object.assign(j, journey(j.legs));
    moved = true;
  }
  return moved;
}

/**
 * Where two trains in a row both call at more than one station, change where the connection is longest
 * (Audley End to Ashwell & Morden: off at Cambridge South rather than on to Cambridge and back, 14 min
 * instead of 3). Same trains, same journey times; only the change station moves. True when one moved.
 */
function bestChanges(j) {
  let moved = false;
  const stops = j.vias || [route.via, route.via2];
  for (let k = 0; k < j.legs.length - 1; k++) {
    const a = j.legs[k];
    const b = j.legs[k + 1];
    if (a.kind === 'tube' || b.kind === 'tube' || !a.dep || !b.dep) continue;
    if (stops.includes(a.to)) continue; // the stopover itself: that's where the change is wanted
    const sa = route.svc.get(a.dep.key)?.calls.filter((c) => !c.isPass && c.crs);
    const sb = route.svc.get(b.dep.key)?.calls.filter((c) => !c.isPass && c.crs);
    if (!sa || !sb) continue;
    const a0 = sa.findIndex((c) => c.crs === a.from && c.depW === a.dep.depW);
    const a1 = sa.findIndex((c, n) => n > a0 && c.crs === a.to);
    const b0 = sb.findIndex((c) => c.crs === b.from && c.depW === b.dep.depW);
    const b1 = sb.findIndex((c, n) => n > b0 && c.crs === b.to);
    if (a0 < 0 || a1 < 0 || b0 < 0 || b1 < 0) continue;
    // Getting off: a stop after boarding (not set down barred); getting on: a stop before getting off (not pick up barred)
    const offs = sa.slice(a0 + 1, a1 + 1).filter((c) => c.arrW !== null && c.act !== 'U');
    const ons = new Map(sb.slice(b0, b1).filter((c) => c.depW !== null && c.act !== 'D').map((c) => [c.crs, c]));
    let best = null;
    for (const off of offs) {
      const on = ons.get(off.crs);
      if (!on) continue;
      const gap = on.depW - off.arrW;
      if (gap < changeTime(off.crs, changeFloor(), a.dep.atoc, b.dep.atoc)) continue;
      if (!best || gap > best.gap) best = { off, on, gap };
    }
    if (!best || best.off.crs === a.to) continue;
    const cur = b.dep.depW - a.arr.arrW;
    if (best.gap <= cur) continue;
    a.to = best.off.crs;
    a.arr = { ...a.arr, arrW: best.off.arrW, plat: best.off.plat || '' };
    b.from = best.on.crs;
    b.dep = { ...b.dep, depW: best.on.depW, plat: best.on.plat || '' };
    moved = true;
  }
  return moved;
}

/** Bus and tram options (Transitous) for a journey's links outside London. */
async function loadLocal(j) {
  const ls = j.legs.filter((l) => l.kind === 'tube' && l.t.local && !l.t.walk && !route.local.has(localKey(l)));
  if (!ls.length) return;
  await Promise.all(ls.map(async (l) => {
    const a = state.stationByCrs.get(l.from);
    const b = state.stationByCrs.get(l.to);
    const utc = l.depW - ukOffsetMs(l.depW);
    // Across London: TfL's own journey planner (buses, trams); elsewhere Transitous
    const its = !a || !b ? null : inLondon(l.from) && inLondon(l.to)
      ? await tflLocal(a, b, l.depW).catch(() => null)
      : await localOptions(a, b, utc, { modes: transitModes() }).catch(() => null);
    route.local.set(localKey(l), { its: allowedIts(its || []) });
  }));
  if (route.detail === tripKey(j)) render();
}

/** London for TfL's journey planner: a Tube-linked station, or any station within 30 km of central London. */
const LONDON = { la: 51.5074, lo: -0.1278 };
const inLondon = (crs) => !!RAIL_TUBE[crs] || (() => { const st = state.stationByCrs.get(crs); return !!st && st.la != null && km(st, LONDON) <= 30; })();

// Some feeds call the Glasgow Subway or the Tyne and Wear Metro a tram: they belong with Underground and metro
const METRO_AGENCY = /SPT Subway|Glasgow Subway|Tyne (and|&) Wear Metro|Nexus/i;
/** Itineraries with metro rides marked as such, keeping only those that use the means of transport switched on. */
function allowedIts(its) {
  const m = { ...OPT_DEFAULTS.modes, ...route.opts.modes };
  // National rail trains come from our own timetable (with live times), not from a bus or tram link
  const ok = (md) => (md === 'WALK' ? true : /SUBWAY|METRO/.test(md) ? m.metro : /TRAM|LIGHT_RAIL/.test(md) ? m.tram : /BUS|COACH/.test(md) ? m.bus : !/RAIL|TRAIN|SUBURBAN|HIGHSPEED|LONG_DISTANCE|REGIONAL/.test(md));
  return its.map((it) => ({ ...it, legs: (it.legs || []).map((x) => (METRO_AGENCY.test(x.agency || '') ? { ...x, mode: 'SUBWAY' } : x)) }))
    .filter((it) => it.legs.every((x) => ok(x.mode || '')));
}
const TFL_LOCAL = { bus: ['BUS', '#DC241F'], tram: ['TRAM', '#66CC00'], 'river-bus': ['FERRY', '#00A0E2'], walking: ['WALK', null] };
/** TfL journeys by bus or tram (whichever Options allow) between two London stations, as Transitous-style itineraries. */
async function tflLocal(a, b, w) {
  const m = { ...OPT_DEFAULTS.modes, ...route.opts.modes };
  const modes = [...(m.bus ? ['bus'] : []), ...(m.tram ? ['tram'] : [])];
  if (!modes.length) return [];
  const list = await tflOptions(a, b, w, modes);
  const iso = (s) => { const x = Date.parse(`${s}Z`); return new Date(x - ukOffsetMs(x)).toISOString(); };
  const cleanStop2 = (n) => cleanStop(String(n || '').replace(/\s+/g, ' ').trim());
  return (list || []).filter((j) => j.legs.every((x) => TFL_LOCAL[x.mode])).map((j) => ({
    dep: iso(j.dep), arr: iso(j.arr), dur: j.dur, transfers: Math.max(0, j.legs.filter((x) => x.mode !== 'walking').length - 1),
    legs: j.legs.map((x, i) => ({
      mode: TFL_LOCAL[x.mode][0], route: x.mode === 'walking' ? null : x.line, agency: x.mode === 'walking' ? null : 'TfL',
      head: x.dirs?.[0] ? cleanStop2(x.dirs[0]) : null, colour: TFL_LOCAL[x.mode][1],
      from: { name: i === 0 ? 'START' : cleanStop2(x.from?.name) }, to: { name: i === j.legs.length - 1 ? 'END' : cleanStop2(x.to?.name) },
      dep: iso(x.dep), arr: iso(x.arr), sdep: null, sarr: null, rt: false, dur: x.dur, stops: x.stops ?? null,
      via: (x.via || []).map((n) => [cleanStop2(n), null]), m: x.m ?? null, fromTrack: x.from?.plat?.replace(/^Stop\s*/i, '') || null,
    })),
  }));
}

/** Show the actual buses and trams in the list: load every bus or tram link before the connections are shown. */
async function prefetchLocal() {
  const js = route.rows.filter(pendingLocal);
  await Promise.all([...js.map((j) => loadLocal(j).catch(() => {})), prefetchTube()]);
  // The journeys take the times of the actual bus or tram (not the typical ones they were planned with), so a
  // later bus moves the arrival and a slower connection then drops out against the others
  route.rows = bestRows(route.rows.map(withLocalTimes).filter(Boolean));
}

/** A journey timed by the bus or tram you'd actually catch on each link; null if none can be caught in time. */
function withLocalTimes(j) {
  if (!j.legs.some((l) => isLocal(l) && !l.t.walk)) return j;
  const minChange = changeFloor();
  const legs = [...j.legs];
  for (let i = 0; i < legs.length; i++) {
    const l = legs[i];
    if (!isLocal(l) || l.t.walk) continue;
    const lo = route.local.get(localKey(l));
    if (!lo) continue; // not answered yet: kept back from the list until it is
    const next = legs[i + 1];
    const by = next && next.kind !== 'tube' ? next.dep.depW - changeTime(next.from, minChange) : Infinity;
    const pick = (lo.its || []).find((it) => isoWall(it.dep) >= l.depW - 60_000 && isoWall(it.arr) <= by);
    if (!pick) return null;
    legs[i] = { ...l, depW: isoWall(pick.dep), arrW: isoWall(pick.arr) };
  }
  const k = journey(legs);
  return k.arrW === j.arrW && k.depW === j.depW ? j : { ...j, ...k };
}

/**
 * TfL's own route for each Tube link in the list (with the walks to and from the platforms), so the
 * connections show the same lines and walks as the journey once opened.
 */
async function prefetchTube() {
  const ls = new Map();
  for (const j of route.rows) for (const l of j.legs) if (l.kind === 'tube' && !l.t.local && l.t.steps?.some((x) => x.kind === 'tube') && !route.tfl.has(tflKey(l))) ls.set(tflKey(l), l);
  await Promise.all([...ls.values()].slice(0, 48).map(async (l) => {
    const a = state.stationByCrs.get(l.from);
    const b = state.stationByCrs.get(l.to);
    const got = a && b ? await tflJourney(a, b, l.depW).catch(() => null) : null;
    if (!route.tfl.has(tflKey(l))) route.tfl.set(tflKey(l), { j: got, failed: !got });
  }));
  // With TfL's real times across London: the earliest train on that each connection makes
  const minChange = changeFloor();
  route.rows = bestRows((await Promise.all(route.rows.map((j) => retimeLinks(j, minChange).catch(() => j)))).filter(Boolean).map((j) => Object.assign(j, { tflPending: false })));
}

/**
 * A connection with its Tube links timed by TfL (its quickest route from when the train gets in) and, after
 * each link, the earliest train from there that still keeps the rest of the journey: an earlier one when
 * TfL is quicker than the typical times, a later one when it's slower.
 */
async function retimeLinks(j, minChange) {
  const legs = [...j.legs];
  let changed = false;
  for (let t = 1; t < legs.length - 1; t++) {
    const l = legs[t];
    const prev = legs[t - 1];
    const next = legs[t + 1];
    if (l.kind !== 'tube' || l.t.local || prev.kind === 'tube' || next.kind === 'tube') continue;
    const tf = route.tfl.get(tflKey(l))?.j;
    if (!tf) continue;
    const arr = tf.arr;
    const after = legs[t + 2];
    const by = after ? (after.kind === 'tube' ? after.depW : after.dep.depW - changeTime(after.from, minChange)) : Infinity;
    const days = [...new Set([wallDate(arr), wallDate(arr + 6 * H)])];
    const [ys, zs] = await Promise.all([planCalls(next.from, days), planCalls(next.to, days)]);
    const atZ = new Map(zs.filter((z) => z.arrW !== null).map((z) => [z.key, z]));
    const best = ys.filter((c) => c.depW !== null && c.depW >= arr && c.depW <= arr + 3 * H && !c.flags?.includes('C'))
      .map((c) => [c, atZ.get(c.key)]).filter(([c, z]) => z && z.arrW > c.depW && z.arrW <= by)
      .sort((p, q) => p[1].arrW - q[1].arrW || q[0].depW - p[0].depW)[0];
    // TfL is slower than planned, and no train from there still keeps the rest: it can't be done
    if (!best && next.dep.depW < arr) return null;
    legs[t] = { ...l, arrW: arr };
    changed = true;
    if (best && best[0].key !== next.dep.key) legs[t + 1] = { ...next, dep: best[0], arr: best[1] };
  }
  if (!changed) { j.tflPending = false; return j; }
  return journey(legs);
}

/** Units of many trains at once (refreshed with the live times: a shorter train can be swapped in on the day). */
// When the unit feed last failed to answer: not asked again for a minute, and the coach page says so
let consistDown = 0;
const consistOff = () => Date.now() - consistDown < 60_000;
async function loadConsists(keys) {
  if (consistOff()) return;
  const all = [...new Set(keys)].slice(0, 400);
  await Promise.all(Array.from({ length: Math.ceil(all.length / 100) }, async (_, i) => {
    const part = all.slice(i * 100, i * 100 + 100);
    try {
      const r = await fetch(`/api/consist?keys=${part.map(encodeURIComponent).join(',')}`);
      if (!r.ok) { consistDown = Date.now(); return; }
      consistDown = 0;
      const d = await r.json();
      for (const k of part) route.consist.set(k, d[k] || null);
    } catch { /* offline: keep what we had */ }
  }));
}

/** The section of a train's working (units can change where trains split or join) that a leg boards in. */
export const segFor = (cs, depW) => {
  const hhmm = fmtWall(depW);
  return cs?.segs?.find((g) => g.fd <= hhmm && hhmm < g.td) || cs?.segs?.find((g) => g.fd >= hhmm) || cs?.segs?.[0] || null;
};
/** c2c trains running with less room than planned today (c2c's live formations, via Trakz): "date" -> Set("hc|HH:MM"). */
let c2c = { at: 0, short: {} };
export async function loadC2c() {
  if (Date.now() - c2c.at < 5 * 60_000) return;
  c2c.at = Date.now();
  try {
    const r = await fetch('/api/formation/c2c');
    if (r.ok) c2c.short = Object.fromEntries(Object.entries((await r.json()).short || {}).map(([d, xs]) => [d, new Set(xs)]));
  } catch { /* offline: keep what we had */ }
}
export const c2cShort = (x) => x?.atoc === 'CC' && x.depW !== null && !!c2c.short[wallDate(x.depW)]?.has(`${x.hc}|${fmtWall(x.depW)}`);

/** Fewer coaches allocated than first planned for the section the leg boards in (Trakz keeps the plan in `p`). */
export function shorterThanPlanned(cs, depW) {
  const seg = segFor(cs, depW);
  const planned = seg && cs.p?.[`${seg.f}|${seg.t}`];
  return !!planned && seg.u.reduce((n, u) => n + (u[2] || 0), 0) < planned;
}

/** Units in a train (numbers, class, coaches, seats) from Trakz. */
async function loadConsist(key) {
  if (route.consist.has(key) || consistOff()) return;
  try {
    const r = await fetch(`/api/consist?keys=${encodeURIComponent(key)}`);
    if (!r.ok) { consistDown = Date.now(); return; }
    consistDown = 0;
    route.consist.set(key, (await r.json())[key] || null);
  } catch { consistDown = Date.now(); }
}

/** Live running data (actual times at each stop) for one train, for its journey information. */
async function loadTrust(key) {
  try {
    const r = await fetch(`/api/trust?keys=${encodeURIComponent(key)}`);
    if (r.ok) { const d = await r.json(); if (d[key]) route.trust.set(key, d[key]); }
  } catch { /* offline */ }
}

const name = (crs) => state.stationByCrs.get(crs)?.n || crs;
const durText = (ms) => { const m = Math.round(ms / 60_000); return m >= 60 ? `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')} min` : `${m} min`; };
const changesText = (n) => (n === 0 ? 'Direct' : n === 1 ? '1 change' : `${n} changes`);

/** Live state of a leg: departure delay, arrival delay, cancelled, reason, platform. */
function legLive(l) {
  if (l.kind === 'tube') return { known: false, x: false, delayed: false, dep: null, arr: null, plat: '', platChanged: false, reason: '', done: false, tube: true };
  const lv = route.live[liveKey(l)];
  const e = lv?.e;
  // Cancelled before Darwin lists it: in the day's timetable (a cancellation schedule), or by TRUST (as the board says)
  const planX = !!l.dep.flags?.includes('C');
  const trustX = !e && !!route.trust.get(l.dep.key)?.x;
  return {
    known: !!e,
    x: !!e?.x || lv?.arrLate === 'x' || planX || trustX,
    whole: planX || trustX, // every stop, not just this one
    depX: !!e?.x, // the stop you get on at is cancelled
    arrX: lv?.arrLate === 'x', // the stop you get off at is cancelled
    delayed: !!e?.delayed,
    dep: e ? (e.late ?? 0) : null,
    arr: typeof lv?.arrLate === 'number' ? lv.arrLate : null,
    plat: e?.plat || l.dep.plat || '',
    platChanged: !!(e?.plat && l.dep.plat && e.plat !== l.dep.plat),
    reason: e?.reason || (planX ? '' : trustX ? trustReason(route.trust.get(l.dep.key)?.cr) || '' : ''),
    done: !!e?.done,
    notices: trainNotices(lv?.s),
  };
}

/** Planned time with the live time beside it: green when on time, red when late. */
function timeHtml(w, late, known, x) {
  if (x) return `<span class="jt"><b class="struck">${fmtWall(w)}</b><em class="rt bad">Cancelled</em></span>`;
  if (!known || late === null) return `<span class="jt"><b>${fmtWall(w)}</b></span>`;
  const cls = late >= 5 ? 'late' : late >= 1 ? 'warn' : 'ok';
  return `<span class="jt"><b>${fmtWall(w)}</b><em class="rt ${cls}">${late > 0 ? fmtWall(w + late * 60_000) : fmtWall(w)}</em></span>`;
}

const shortLine = (n) => n.replace(/ line$/, '').replace('Docklands Light Railway', 'DLR').replace('Hammersmith & City', 'H&C').replace('Waterloo & City', 'W&C');
const tubeSteps = (l) => l.t.steps.filter((x) => x.kind === 'tube');
const chip = (l) => (l.kind === 'tube'
  ? l.t.local ? `<span class="tchip ${l.t.walk ? 'walk' : 'local'}" title="${l.t.walk ? 'Walk' : 'Bus or tram'}, about ${l.t.mins} min">${l.t.walk ? `Walk ${l.t.mins} min` : `Bus/tram ${l.t.mins} min`}</span>`
  : (tubeSteps(l).length
    ? `<span class="tchip tube" title="Tube, about ${l.t.mins} min">${tubeSteps(l).map((x) => `<i style="--c:${esc(x.colour)}"></i>${esc(shortLine(x.name))}`).join(' ')}</span>`
    : `<span class="tchip walk" title="Walk">Walk ${l.t.mins} min</span>`)
  : chipTrain(l));
// Train colours by kind of service, like travel-planner apps: long distance, regional, metro-style
// (Elizabeth line, Overground, Merseyrail) and rail replacement buses
const LONG_DISTANCE = new Set(['VT', 'GR', 'XC', 'HT', 'GC', 'LD', 'CS', 'ES', 'TP']);
// London Overground, the Elizabeth line, Merseyrail and the Tyne & Wear Metro keep their own colours
const METRO_RAIL = { XR: 'xr', LO: 'lo', ME: 'me', TW: 'tw' };
// Ferries: ship schedules in the rail timetable (flag S). Their operator code is the train company that
// lists them, not the ferry company, so they are shown as "Ferry" without a company or headcode.
export const isShip = (d) => !!d?.flags?.includes('S');
export const svcIcon = (d) => (isShip(d) ? ICON.ferry : d?.flags?.includes('B') ? ICON.bus : ICON.train);
/** Headcodes beside trains: a setting, on unless chosen on wide screens, off on phones and in the app. */
const codesOn = () => { const v = storage.get('trakz.headcodes', null); return typeof v === 'boolean' ? v : !NATIVE && window.matchMedia('(min-width: 1000px)').matches; };
export const hcOf = (d) => (codesOn() ? d?.hc || '' : '');
export const svcName = (d) => (isShip(d) ? 'Ferry' : `${d.atoc || ''} ${hcOf(d)}`.trim());
/** The same in a pill: the headcode is left out where there's no room for it (fitPills). */
const svcPill = (d) => (isShip(d) ? 'Ferry' : `${esc(d.atoc || '')}${hcOf(d) ? `<span class="cx-h">\u00a0${esc(hcOf(d))}</span>` : ''}`);
const svcOp = (d) => (isShip(d) ? 'Ferry' : operatorName(d.atoc));
export const trainCat = (d) => (isShip(d) ? 'ferry' : d.flags?.includes('B') ? 'rep'
  : METRO_RAIL[d.atoc] ? METRO_RAIL[d.atoc]
    : LONG_DISTANCE.has(d.atoc) || (d.hc?.[0] === '1' && ['GW', 'EM', 'SR', 'AW', 'CH'].includes(d.atoc)) ? 'ld' : 'reg');
const chipTrain = (l) => (isShip(l.dep) ? `<span class="tchip cat-ferry" title="Ferry">${ICON.ferry}Ferry</span>`
  : `<span class="tchip cat-${trainCat(l.dep)} ${l.dep.flags?.includes('B') ? 'bus' : ''}" title="${esc(operatorName(l.dep.atoc))}"><i>${esc(l.dep.atoc || '')}</i>${esc(hcOf(l.dep))}</span>`);

/** "Change at X (12 min)" / "Victoria line X → Y" between the legs of a journey. */
function viaText(j) {
  const out = [];
  j.legs.forEach((l, k) => {
    const next = j.legs[k + 1];
    if (l.kind === 'tube' && l.t.local) out.push(`${l.t.walk ? 'Walk' : 'Bus or tram'}: ${name(l.from)} → ${name(l.to)}`);
    else if (l.kind === 'tube') out.push(`${tubeSteps(l).length ? tubeSteps(l).map((x) => x.name).join(', then ') : 'Walk'}: ${name(l.from)} → ${name(l.to)}`);
    else if (next && next.kind !== 'tube') out.push(`Change at ${name(l.to)} (${durText(next.dep.depW - l.arr.arrW)})`);
  });
  return out.join(' · ');
}

/** A change shorter than the official minimum connection time (offered with "Viable connections only" off): { at, mins } */
function tightAt(j) {
  for (let k = 1; k < j.legs.length; k++) {
    const a = j.legs[k - 1];
    const l = j.legs[k];
    if (a.kind === 'tube' || l.kind === 'tube') continue;
    const slack = l.dep.depW - a.arr.arrW;
    if (slack < changeTime(a.to, changeFloor(), a.dep?.atoc, l.dep?.atoc, true)) return { at: a.to, mins: Math.round(slack / 60_000) };
  }
  return null;
}
const tightText = (t) => `Tight connection at ${name(t.at)}: ${t.mins} min to change`;

/** Warning when a late train puts the next connection at risk. */
function riskText(j) {
  for (let k = 0; k < j.legs.length; k++) {
    const l = j.legs[k];
    if (l.kind === 'tube') continue;
    const late = legLive(l).arr;
    if (!late || late <= 0) continue;
    const t = j.legs[k + 1]?.kind === 'tube' ? j.legs[k + 1] : null;
    const next = j.legs.slice(k + 1).find((x) => x.kind !== 'tube');
    if (!next) continue;
    const need = l.arr.arrW + late * 60_000 + (t ? t.t.mins * 60_000 : Math.min(changeTime(l.to, changeFloor(), l.dep?.atoc, next.dep?.atoc, true), Math.max(0, next.dep.depW - l.arr.arrW)));
    // The next train running late gives more time to change
    const nl = legLive(next);
    const nextDep = next.dep.depW + (nl.known && !nl.x && nl.dep > 0 ? nl.dep * 60_000 : 0);
    if (need > nextDep) return `Connection at risk at ${name(l.to)}: the train is expected ${late} min late.`;
  }
  return '';
}

// ---------- Occupancy ----------
export const PERSON = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="7" r="4"/><path d="M4 21c0-4.4 3.6-8 8-8s8 3.6 8 8z"/></svg>';
const OCC = ['', 'Low occupancy', 'Medium occupancy', 'High occupancy', 'Extremely high occupancy'];
const SHORT_FORMED = /short[- ]formed|reduced (from \d+ )?to \d+ coaches|fewer (coaches|carriages)|only \d+ (coaches|carriages)|shorter than (planned|normal|usual)/i;

/**
 * How busy a train is expected to be: the operator's loading figures where it publishes them, raised to
 * "likely busy" when the train before it is cancelled or it has fewer coaches than planned.
 * { level 1..3, pct, likely, why: [..] } or null when nothing is known.
 */
/**
 * The busiest stretch of a leg by the operator's passenger counts: the usual load leaving each stop from where
 * you board up to the stop before you get off (falls back to the boarding stop until the stops are loaded).
 */
function usualAlong(l) {
  const calls = route.svc.get(l.dep.key)?.calls?.filter((c) => !c.isPass) || [];
  const a = calls.findIndex((c) => c.crs === l.from);
  const z = calls.findIndex((c, i) => i > a && c.crs === l.to);
  const here = usualLoad(l.dep.atoc, l.dep.hc, l.from, l.dep.depW);
  if (a < 0 || z < 0) return here;
  let best = here;
  for (const c of calls.slice(a + 1, z)) {
    const u = c.depW !== null ? usualLoad(l.dep.atoc, l.dep.hc, c.crs, c.depW) : null;
    if (u && (!best || u.pct > best.pct)) best = { ...u, at: c.name };
  }
  return best;
}

function busyOf(l) {
  if (l.kind === 'tube') return null;
  const lv = route.live[liveKey(l)];
  const sv = lv?.s;
  // A shorter train than planned (from the units allocated, or the operator saying so) is busier: no caption,
  // it raises the level like the operator's own figures would
  const short = shorterThanPlanned(route.consist.get(l.dep.key), l.dep.depW) || c2cShort(l.dep) || [sv?.r, ...(sv?.aa || [])].some((t) => SHORT_FORMED.test(t || ''));
  const train = `${l.dep.atoc || ''} ${l.dep.hc || ''}`.trim();
  const usual = usualAlong(l);
  if (!sv) {
    if (!short && !usual) return null;
    const base = usual?.level || 1;
    return { level: short ? Math.min(4, Math.max(base + 1, 2)) : base, pct: usual?.pct ?? null, likely: false, why: [], usual, train };
  }
  if (sv.x) return null;
  const loads = (sv.fm || []).map((c) => c[2]).filter((v) => Number.isFinite(v));
  const pct = Number.isFinite(sv.al) ? sv.al : loads.length ? loads.reduce((a, b) => a + b, 0) / loads.length : null;
  let level = pct !== null ? (pct >= 90 ? 4 : pct >= 70 ? 3 : pct >= 35 ? 2 : 1) : null;
  if (level === null && sv.lc !== null && sv.lc !== undefined) {
    const n = parseInt(String(sv.lc).replace(/\D/g, ''), 10);
    if (n) level = Math.min(3, Math.max(1, n));
  }
  const fromUsual = level === null && usual;
  if (fromUsual) level = usual.level;
  const why = [];
  const prevX = [].concat(lv.prevX || []);
  if (prevX.length) why.push(`the ${prevX.length > 1 ? `${prevX.slice(0, -1).join(', ')} and ${prevX.at(-1)}` : prevX[0]} from ${name(l.from)} to ${name(l.to)} ${prevX.length > 1 ? 'are' : 'is'} cancelled`);
  if (lv.alt?.x) why.push(`${lv.alt.x === 1 ? 'a train' : `${lv.alt.x} trains`} from ${name(l.from)} to ${lv.alt.to} around this time ${lv.alt.x === 1 ? 'is' : 'are'} cancelled`);
  if (lv.alt?.none) why.push(`there are no trains from ${name(l.from)} to ${lv.alt.none} around this time today`);
  // One level busier for each cancelled train whose passengers end up on this one (and for a short train)
  const raise = Math.max(prevX.length, 0) + (lv.alt?.x || 0) + (lv.alt?.none ? 1 : 0) + (short ? 1 : 0);
  if (raise) level = Math.min(4, Math.max((level || 1) + raise, raise > 1 ? 3 : 2)); // already high and more on top: exceptional
  return level ? { level, pct: pct ?? (fromUsual ? usual.pct : null), likely: why.length > 0, why, usual: fromUsual ? usual : null, train } : null;
}

/** Person icons, filled to the level (1 low, 2 medium in orange, 3 high in red), as in travel-planner apps. */
const occIcons = (b) => `<span class="occ l${b.level}"${b.usual && b.train ? ` data-credit="load:${esc(b.train.split(' ')[0])}"` : ''} role="img" aria-label="${OCC[b.level]}${b.usual?.op ? ` (usually, from ${b.usual.op} passenger counts)` : ''}" title="${OCC[b.level]}${b.usual?.op ? ` · usually, from ${b.usual.op} passenger counts` : ''}">${[1, 2, 3].map((i) => `<i class="${i <= b.level ? 'on' : ''}">${PERSON}</i>`).join('')}${b.level === 4 ? '<b class="occ-x" aria-hidden="true">!</b>' : ''}</span>`;
const busiest = (j) => j.legs.map(busyOf).filter(Boolean).sort((p, q) => q.level - p.level)[0] || null;

/** Badges for one leg, as in the connections overview: trains by kind, Tube / bus / tram lines in their colours, walks as a figure. */
function legBadges(l) {
  if (l.kind !== 'tube') {
    const bus = l.dep.flags?.includes('B');
    const mins = Math.max(1, Math.round((l.arr.arrW - l.dep.depW) / 60_000));
    return `<span class="cx-b cat-${trainCat(l.dep)}" style="flex-grow:${mins}" title="${esc(svcOp(l.dep))}">${bus || isShip(l.dep) ? svcIcon(l.dep) : ''}${svcPill(l.dep)}</span>`;
  }
  return linkSegs(l).segs.map((x) => {
    if (x.walk) return `<span class="cx-walk" title="Walk ${x.mins} min">${ICON.walk}</span>`;
    const rail = /RAIL|TRAIN/i.test(x.mode || '') && !/LIGHT_RAIL/i.test(x.mode || '');
    const style = x.colour ? `background:${esc(x.colour)};color:${inkOn(x.colour)}` : '';
    const text = x.est ? 'Bus/tram' : x.label.replace(/^(Bus|Tram|Metro|Coach|Train) /, '');
    return `<span class="cx-b line ${rail && !x.colour ? 'cat-reg rail' : ''}" style="${style}" title="${esc(x.label)}">${x.est ? ICON.bus : modeIcon(x.mode)}${esc(text)}</span>`;
  }).join('');
}

function connCard(j, i, now) {
  const first = j.legs[0];
  const last = j.legs.at(-1);
  const l0 = legLive(first);
  const lN = legLive(last);
  const lives = j.legs.map(legLive);
  const cancelled = lives.some((l) => l.x);
  const lineIssue = j.legs.filter((l) => l.kind === 'tube').flatMap(tubeSteps).map((x) => route.tflStatus.get(tflLineId(x.name)))
    .find((x) => x && x.sev !== 10);
  const warn = cancelled ? '' : riskText(j) || (lineIssue ? `${lineIssue.name}${/line$/i.test(lineIssue.name) || lineIssue.id === 'dlr' ? '' : ' line'}: ${lineIssue.desc}` : '');
  const past = j.depW < now - 60_000 && !l0.done && !l0.known;
  const busy = busiest(j);
  const rt = (w, late, known, x) => (x ? '<em class="bad">Cancelled</em>' : known && late !== null ? `<em class="${late >= 1 ? 'late' : 'ok'}">${fmtWall(w + late * 60_000)}</em>` : '');
  const depRt = rt(j.depW, l0.dep, l0.known, l0.x);
  const arrRt = rt(j.arrW, lN.arr, lN.arr !== null, lN.x && !l0.x);
  const n = j.changes;
  const plus = (() => { const d = Math.round((dateWallMs(wallDate(j.arrW)) - dateWallMs(wallDate(j.depW))) / 86_400_000); return d > 0 ? `<sup class="cx-plus" title="Arrives ${d === 1 ? 'the next day' : `${d} days later`}">+${d}</sup>` : ''; })();
  const late = lives.find((l) => !l.x && ((l.dep ?? 0) >= 5 || (l.arr ?? 0) >= 5 || l.delayed));
  // One band of what to know, as the mockup: cancelled (red), else connection or line trouble, else a delay with its reason (amber)
  const WARN = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 7v6M12 16.5v.5"/></svg>';
  const notes = j.legs.map((l, k) => legNote(l, lives[k])).filter(Boolean);
  const top = notes.find((n) => n.red) || notes[0] || null;
  const band = cancelled ? xNote('Trip is not possible', 'lx-note') + noteOf(top, 'lx-note')
    : warn ? `<div class="lx-band">${WARN}<span>${esc(warn)}</span></div>`
    : tightAt(j) ? `<div class="lx-band">${WARN}<span>${esc(tightText(tightAt(j)))}</span></div>`
    : top ? noteOf(top, 'lx-note')
    : late ? warnNote(`Expected ${Math.max(late.dep ?? 0, late.arr ?? 0)} min late`, 'lx-note') : '';
  return `
    <li class="conn cx lx ${cancelled ? 'cancelled' : ''} ${past ? 'past' : ''}" data-j="${i}" data-key="${esc(tripKey(j))}" tabindex="0" role="button" aria-label="Connection ${fmtWall(j.depW)} to ${fmtWall(j.arrW)}">
      <div class="lx-top">
        <span class="lx-t"><b class="${l0.x ? 'struck' : ''}">${fmtWall(j.depW)}</b>${depRt}</span><span class="lx-dash">–</span><span class="lx-t"><b class="${lN.x ? 'struck' : ''}">${fmtWall(j.arrW)}${plus}</b>${arrRt}</span>
        <span class="lx-meta">${durMid(j.arrW - j.depW)} · ${n === 0 ? 'Direct' : `${n} change${n === 1 ? '' : 's'}`}</span>
      </div>
      <div class="lx-legs">${j.legs.map(legBadges).join('<span class="lx-gap" aria-hidden="true"></span>')}</div>
      <div class="lx-from"><span>from ${esc(name(first.from))}</span>${l0.plat ? `<span class="lx-pl ${l0.platChanged ? 'changed' : ''}">Pl. ${esc(l0.plat)}</span>` : ''}</div>
      ${band}
    </li>`;
}
/** A delay or cancellation as one red line with a ! in a circle (as the departures board). */
/** Amber note: the train runs but late or altered (red is for cancellations). */
const warnNote = (t, cls = '') => xNote(t, `${cls} warn`);
/** The whole train is cancelled (not just some of its stops): timetable, TRUST, or Darwin cancelling every stop it lists. */
function wholeX(l, lv) {
  if (lv.whole) return true;
  const sv = route.live[liveKey(l)]?.s;
  if (!sv) return lv.x;
  const rows = [...(sv.pc || []), ...(sv.cp || [])].filter((r) => r[0]);
  return rows.length > 0 && rows.every((r) => r[5]) && !!lv.depX;
}
/** What a part-cancelled train's note says: "Stops altered - Shortage of train crew". */
/**
 * The one note for a train, the same on results, journey details and the train page (and departures, in board.js):
 *   red   - the whole train is cancelled: just the reason (red already says cancelled)
 *   amber - it runs, but not as timetabled (stops cancelled, starts later, ends early): "Stops altered - cause";
 *           or it runs late: the cause
 * { red: bool, text } or null. "Trip is not possible" is a separate red banner, shown by the journey views.
 */
function legNote(l, lv) {
  if (l.kind === 'tube') return null;
  const why = lv.reason || shortReason(route.live[liveKey(l)]?.s?.r) || '';
  if (lv.x && wholeX(l, lv)) return { red: true, text: causeOnly(why) || 'Cancelled' };
  const sv = route.live[liveKey(l)]?.s;
  const term = sv ? terminates(sv) : null;
  if (lv.x || legPattern(l)?.x || (term && !term.here) || startsLater(l, lv, route.svc.get(l.dep.key))) return { red: false, text: alteration(why) };
  if (lv.reason && (lv.delayed || (lv.dep ?? 0) >= 2 || (lv.arr ?? 0) >= 2)) return { red: false, text: causeOnly(lv.reason) };
  return null;
}
const noteOf = (n, cls) => (n ? (n.red ? xNote(n.text, cls) : warnNote(n.text, cls)) : '');
/** The same banner in grey: what to know about the train that isn't a problem (it divides, extra stops). `html`: already escaped. */
const greyNote = (html) => `<div class="jd-band info"><span class="x-ni" aria-hidden="true">!</span><span>${html}</span></div>`;
const xNote = (t, cls = '') => `<div class="x-note ${cls}"><span class="x-ni" aria-hidden="true">!</span><span>${esc(causeOnly(t))}</span></div>`;
/** "1h 54m", "46m" */
const durMid = (ms) => { const m = Math.round(ms / 60_000); return m >= 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${m}m`; };

function stationInput(end, st, placeholder) {
  return `<input data-end="${end}" value="${esc(st?.n || '')}" placeholder="${placeholder}" autocomplete="off" spellcheck="false" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="jp-sugg" aria-label="${end === 'from' ? 'From' : end === 'to' ? 'To' : 'Via'}">`;
}

const F_CAL = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/></svg>';
const F_SLIDERS = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 7h10M17 7h4M3 17h4M11 17h10"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="17" r="2"/></svg>';
const F_CHEV = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg>';
const F_SWAP = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 4v15M4 15l4 4 4-4M16 20V5M12 9l4-4 4 4"/></svg>';

/** The search form, laid out as DB Navigator: stations, then Date/Time and Options rows that open below. */
function formHtml() {
  const a = state.stationByCrs.get(route.from);
  const b = state.stationByCrs.get(route.to);
  const v = state.stationByCrs.get(route.via);
  const c = route.at ?? wallNow();
  // From today to the last day with a timetable (about four weeks ahead)
  const cDate = wallDate(c);
  const o = route.opts;
  const when = `${route.mode === 'arr' ? 'Arrive ' : ''}${route.at === null ? (route.mode === 'arr' ? 'Now' : 'Leave now') : `${cDate === wallDate(wallNow()) ? 'Today' : new Date(dateWallMs(cDate)).toLocaleDateString('en-GB', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short' })}, ${fmtWall(c)}`}`;
  const optsText = optionsText();
  const opt = (panel, icon, label, value) => `<button type="button" class="bd-opt" ${panel === 'opts' ? 'data-optpage="opts"' : panel === 'when' ? 'data-whendlg' : `data-fpanel="${panel}"`} aria-expanded="${route.fPanel === panel}"><span class="bd-oi">${icon}</span><span>${label}</span><b>${esc(value)}</b><span class="bd-chev ${route.fPanel === panel ? 'open' : ''}">${F_CHEV}</span></button>`;
  if (route.showResults && a && b && route.from !== route.to && (!wide() || panelMode())) {
    // Phone, with connections: a compact card (From, stopovers, To, date) and a row of option chips, as DB Navigator
    const chip = (attr, label, on, badge = '') => `<button type="button" class="cxc-chip ${on ? 'on' : ''}" ${attr} aria-pressed="${on}">${on ? CHIP_TICK : ''}${label}${badge}</button>`;
    const n = optionsCount();
    const off = MODES.some(([k]) => !o.modes?.[k]);
    return `
    <div class="jp-form cxc">
      <button type="button" class="cxc-when" data-whendlg><span class="bd-oi">${F_CAL}</span>${esc(when)}</button>
    </div>
    <div class="cxc-chips" role="toolbar" aria-label="Search options">
      <button type="button" class="cxc-chip cxc-opts" data-optpage="opts"><span class="cxc-oi">${F_SLIDERS}${n ? '<i></i>' : ''}</span>Options${n ? ` (${n})` : ''}</button>
      ${chip('data-chip="fastest"', 'Fastest connections', o.fastest !== false)}
      ${chip('data-optdirect="modes"', 'Means of transport', off)}
      ${chip('data-optdirect="ops"', opsText() === 'All' ? 'Train operators' : esc(opsText()), opsText() !== 'All')}
      ${chip('data-chip="viable"', 'Viable connections only', !!o.viable)}
      ${chip('data-chip="direct"', 'Direct services', !!o.direct)}
    </div>`;
  }
  return `
    <div class="jp-form bd-form jp-dbform">
      <div class="bd-group jp-group">
        ${opt('when', F_CAL, 'Date/Time', when)}
        ${opt('opts', F_SLIDERS, 'Options', optsText)}
        ${quickToggles(o)}
      </div>
      <button type="button" class="jp-dbgo" data-act="go">Search</button>
    </div>`;
}

/** Fastest / Viable connections as switches under Options, each with an i that says what it does. */
const QUICK = [
  ['fastest', 'Fastest connections', 'Shows the connections that get you there soonest while leaving as late as possible. Slower ones are hidden; turn this off to see every connection.'],
  ['viable', 'Viable connections only', 'Shows only connections with nothing cancelled and no change that delays put at risk, based on live running information.'],
  ['direct', 'Direct services', 'Shows only trains that go all the way without a change.'],
];
const Q_ICON = {
  fastest: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M13 3L5 14h6l-1 7 8-11h-6z"/></svg>',
  viable: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M8 12.5l2.8 2.8L16 9.5"/></svg>',
  direct: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 12h16M14 6l6 6-6 6"/></svg>',
};
function quickToggles(o) {
  // Fastest connections, Means of transport, Viable connections, Direct services (the rest is under Options)
  const modesRow = `<div class="jp-qrow"><button type="button" class="jp-qlink" data-optdirect="modes"><span class="bd-oi">${ICON.train}</span><span class="jp-qlabel">Means of transport</span><b>${esc(modesText())}</b><span class="bd-chev">${F_CHEV}</span></button></div>`;
  const opsRow = `<div class="jp-qrow"><button type="button" class="jp-qlink" data-optdirect="ops"><span class="bd-oi">${ICON.train}</span><span class="jp-qlabel">Train operators</span><b>${esc(opsText())}</b><span class="bd-chev">${F_CHEV}</span></button></div>`;
  return `<div class="jp-quick">${QUICK.map(([k, label, help], i) => {
    const on = k === 'fastest' ? o.fastest !== false : !!o[k];
    return `<div class="jp-qrow"><label class="bd-tog jp-qtog"><input type="checkbox" role="switch" data-qopt="${k}" ${on ? 'checked' : ''}><span class="bd-oi">${Q_ICON[k]}</span><span class="jp-qlabel">${label}</span><span class="sw" aria-hidden="true"></span></label><button type="button" class="jp-qi" data-qi="${k}" aria-expanded="${route.qInfo === k}" aria-label="About ${label}" title="What does this mean?"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9.5"/><path d="M12 11v6M12 7.5v.5"/></svg></button></div>${route.qInfo === k ? `<p class="jp-qtip">${help}</p>` : ''}${i === 0 ? modesRow : ''}`;
  }).join('')}</div>`;
}

const CHIP_TICK = '<svg class="cxc-tick" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';
/** How many options differ from the standard ones (the number on the Options chip). */
function optionsCount() {
  const o = route.opts;
  return [o.minChange !== 5, !!route.via, !!o.fewer].filter(Boolean).length;
}

/** One line for the Options row: "Standard", or what's changed. */
function optionsText() {
  const o = route.opts;
  const v = state.stationByCrs.get(route.via);
  return [o.fewer ? 'Fewer changes' : '', o.minChange !== 5 ? `Min. ${o.minChange} min` : '', v ? `Via ${stopsText()}` : ''].filter(Boolean).join(' · ') || 'Standard';
}
function modesText() {
  const on = MODES.filter(([k]) => route.opts.modes?.[k]);
  return on.length === MODES.length ? 'All' : on.length === 1 ? on[0][1] : `${on.length} of ${MODES.length}`;
}

/** Does a connection use only the means of transport chosen in Options? */
function modesAllow(j) {
  const m = { ...OPT_DEFAULTS.modes, ...route.opts.modes };
  const ok = (md) => (/SUBWAY|METRO/i.test(md) ? m.metro : /TRAM|LIGHT_RAIL/i.test(md) ? m.tram : /BUS|COACH/i.test(md) ? m.bus : true);
  return j.legs.every((l) => {
    if (l.kind !== 'tube' && !opAllowed(l.dep)) return false;
    if (l.kind !== 'tube') return isShip(l.dep) ? m.ferry : l.dep?.flags?.includes('B') ? m.rrb : l.dep?.atoc === 'TW' ? m.metro : isExpress(l.dep) ? m.express : m.stopping;
    if (l.t?.local) {
      if (l.t.walk) return true;
      // Once the link is loaded its rides are known; before that it's a bus or tram
      const it = route.local.get(localKey(l))?.its?.[0];
      return it ? (it.legs || []).every((x) => ok(x.mode || '')) : m.bus || m.tram;
    }
    return m.metro || !l.t?.steps?.some((x) => x.kind === 'tube');
  });
}
/** "Viable connections only": nothing cancelled and no change put at risk by delays (from live data). */
const viable = (j) => !j.legs.some((l) => l.kind !== 'tube' && legLive(l).x) && !riskText(j) && !tightAt(j);
/** A bus or tram link not answered for yet (TfL in London, Transitous elsewhere): keep the connection back until it is. */
const pendingLocal = (j) => j.legs.some((l) => isLocal(l) && !l.t.walk && !route.local.has(localKey(l)));
/** A bus or tram link with no actual bus or tram found: not shown (no estimates in place of real services). */
const noLocal = (j) => j.legs.some((l) => isLocal(l) && !l.t.walk && route.local.has(localKey(l)) && !route.local.get(localKey(l)).its?.length);
const showable = (j) => !pendingLocal(j) && !noLocal(j) && modesAllow(j) && (!route.opts.viable || viable(j));

const OPT_BACK = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M19 12H5M11 6l-6 6 6 6"/></svg>';
const OPT_TICK = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7"/></svg>';

/**
 * The Means of transport page for other pages (Departures): presets, then a switch per means of transport.
 * `on` is { key: bool }; `keys` the means that apply there; `rows` more switches in the list, `extra` what goes under it. Wire with wireModesPage.
 */
export function modesPageHtml(on, { keys = MODES.map(([k]) => k), presets = true, rows = '', extra = '', head = true } = {}) {
  const list = MODES.filter(([k]) => keys.includes(k));
  const is = (f) => list.every(([k]) => !!on[k] === f(k));
  return `${head ? `<header class="db-head op-head"><div class="db-titles"><h2>Means of transport</h2></div></header>` : ''}
    <div class="op-list">
      ${presets ? `${MODE_PRESETS.map(([k, n, f]) => `<button type="button" class="op-row op-preset" data-mppreset="${k}" aria-pressed="${is(f)}"><span>${n}</span>${is(f) ? `<span class="op-tick">${OPT_TICK}</span>` : ''}</button>`).join('')}` : ''}
      ${list.map(([k, n]) => `<label for="mp-${k}" class="op-row op-tog op-mode" style="--mc:${MODE_LOOK[k][0]}">${modeTile(k)}<span>${n}</span><input type="checkbox" role="switch" id="mp-${k}" data-mpkey="${k}" ${on[k] ? 'checked' : ''}><span class="sw" aria-hidden="true"></span></label>`).join('')}${rows}
    </div>${extra}`;
}
/** Wire the page: `set(newOn)` on each change, `back()` for the back arrow. */
export function wireModesPage(el, on, keys, { set, back }) {
  el.querySelectorAll('[data-mppreset]').forEach((x) => (x.onclick = () => {
    const f = MODE_PRESETS.find(([k]) => k === x.dataset.mppreset)[2];
    set({ ...on, ...Object.fromEntries(keys.map((k) => [k, f(k)])) });
  }));
  el.querySelectorAll('[data-mpkey]').forEach((x) => (x.onchange = () => set({ ...on, [x.dataset.mpkey]: x.checked })));
}
export const MODE_NAMES = Object.fromEntries(MODES);

/** Options as DB Navigator: a page of its own, with pages for means of transport, transfer time and stopovers. */
function optionsHtml() {
  const o = route.opts;
  const pg = route.optPage;
  const head = (title, done = true) => `<header class="db-head op-head"><div class="db-titles"><h2>${title}</h2></div>${done ? `<button class="db-iconbtn op-done" data-optdone aria-label="Done">${OPT_TICK}</button>` : ''}</header>`;
  const tog = (key, label, on, help = '', mode = null) => `<label for="opt-${key.replace(':', '-')}" class="op-row op-tog ${mode ? 'op-mode' : ''}" ${mode ? `style="--mc:${MODE_LOOK[mode][0]}"` : ''}>${mode ? modeTile(mode) : ''}<span>${label}${help ? ` <button type="button" class="op-help" data-help aria-label="What does that mean?">?</button>` : ''}</span><input type="checkbox" role="switch" id="opt-${key.replace(':', '-')}" data-optkey="${key}" ${on ? 'checked' : ''}><span class="sw" aria-hidden="true"></span></label>${help ? `<p class="op-tip" hidden>${help}</p>` : ''}`;
  const link = (page, label, value) => `<button type="button" class="op-row" data-optpage="${page}"><span>${label}</span><span class="op-val">${esc(value)}</span><span class="bd-chev">${'<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg>'}</span></button>`;
  if (pg === 'modes') {
    return `${head('Means of transport', false)}<div class="op-list">
      ${MODE_PRESETS.map(([k, n, f]) => `<button type="button" class="op-row op-preset" data-modepreset="${k}" aria-pressed="${MODES.every(([m]) => !!o.modes?.[m] === f(m))}"><span>${n}</span>${MODES.every(([m]) => !!o.modes?.[m] === f(m)) ? `<span class="op-tick">${OPT_TICK}</span>` : ''}</button>`).join('')}
      ${MODES.map(([k, n]) => tog(`mode:${k}`, n, o.modes?.[k], '', k)).join('')}
      ${link('ops', 'Train operators', opsText())}
    </div>`;
  }
  if (pg === 'ops') {
    const at = opsHere();
    const near = OPS.filter((k) => at.has(k)), rest = OPS.filter((k) => !at.has(k));
    const row = (k) => `<div class="op-row op-oper"><span>${esc(OP_NAMES[k] || OPERATORS[k])}</span>${[['only', 'Only'], ['not', 'Exclude']].map(([v, t]) => `<button type="button" class="op-pick ${v}" data-opset="${k}:${v}" aria-pressed="${o.ops?.[k] === v}" aria-label="${t} ${esc(OP_NAMES[k] || OPERATORS[k])}">${t}</button>`).join('')}</div>`;
    const all = !opsBy('only').length && !opsBy('not').length;
    const names = [route.from, route.to].filter((c) => c && state.stationByCrs.get(c)).map((c) => esc(name(c)));
    return `${head('Train operators')}<div class="op-list ${POPS ? 'op-roll' : ''}">
      <button type="button" class="op-row op-preset" data-opset="all" aria-pressed="${all}"><span>All operators</span>${all ? `<span class="op-tick">${OPT_TICK}</span>` : ''}</button>
      ${near.length ? `<h3 class="op-sec">At ${names.join(' and ')}</h3>${near.map(row).join('')}<h3 class="op-sec">Other operators</h3>` : ''}${rest.map(row).join('')}
    </div>`;
  }
  if (pg === 'fastest') {
    const tab = route.fastTab || 'dep';
    const txt = tab === 'dep' ? `
      <p>With this on, the list starts with the fastest connection from the time you chose: the one that gets you there soonest while leaving as late as possible.</p>
      <p>Each connection after it is the fastest one leaving after the one before, so the list looks forward from your time.</p>
      <p>What you won't see: connections that leave earlier than a shown one but don't arrive any sooner. They match your time but are slower. Turn this off to see them.</p>`
      : `
      <p>With this on, the list ends with the fastest connection for the time you chose: the one that arrives closest to that time while leaving as late as possible.</p>
      <p>Each connection before it is the fastest one arriving before the one after it, so the list looks back from your time.</p>
      <p>What you won't see: connections that leave earlier than a shown one but don't arrive any sooner. They match your time but are slower. Turn this off to see them.</p>`;
    return `${head('Fastest connections')}<div class="op-list">${tog('fastest', 'Show fastest connections', o.fastest)}</div>
    <div class="op-pad op-text">
      <h3>What does showing fastest connections mean?</h3>
      <p>It works a little differently when you search by departure time and when you search by arrival time:</p>
      <div class="op-tabs" role="tablist">${[['dep', 'Departure search'], ['arr', 'Arrival search']].map(([k, l]) => `<button type="button" role="tab" data-fasttab="${k}" aria-selected="${tab === k}">${l}</button>`).join('')}</div>
      ${txt}
      <p>As well as the fastest connections, you may see one with fewer changes that takes longer (a comfort connection).</p>
    </div>`;
  }
  if (pg === 'transfer') {
    return `${head('Transfer time', false)}<div class="op-list">${CHANGE_TIMES.map((m) => `<button type="button" class="op-row op-radio" data-change="${m}" aria-pressed="${o.minChange === m}"><i aria-hidden="true"></i><span>${m === 5 ? 'Standard' : `Min. ${m} minutes`}</span></button>`).join('')}</div>`;
  }
  if (pg === 'via') {
    const wheel = (n, step, val, key) => `<div class="op-wheel" data-wheel="${key}" data-step="${step}" data-val="${val}"><div class="op-wheel-pad"></div>${Array.from({ length: n }, (_, k) => `<div class="op-wheel-i">${String(k * step).padStart(2, '0')}</div>`).join('')}<div class="op-wheel-pad"></div></div>`;
    const block = (n) => {
      const key = n === 1 ? 'via' : 'via2';
      const v = state.stationByCrs.get(route[key]);
      const mins = route[`${key}Mins`];
      return `<div class="op-list op-vialist" data-viablock="${n}">
        <div class="op-via"><span class="op-viaicon" aria-hidden="true"><svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="4"/><path d="M12 2v4M12 18v4"/></svg></span>
          <label class="op-viafield">${stationInput(key, v, 'Stopover')}</label>
          ${v || n === 2 ? `<button type="button" class="db-iconbtn op-viadel" data-delvia="${n}" aria-label="Remove stopover">${STAY_BIN}</button>` : ''}
          ${route.via && route.via2 ? `<button type="button" class="db-iconbtn op-viadrag" data-dragvia="${n}" aria-label="Swap the order of the stopovers" title="Drag to change the order"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 9h14M5 15h14"/></svg></button>` : ''}</div>
        ${v ? `<button type="button" class="op-row op-stayrow" data-stay="${n}"><span>Length of stay</span><span class="op-val">${mins ? stayText(mins) : 'None'}</span><span class="bd-chev"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg></span></button>` : ''}
      </div>`;
    };
    const two = route.via2 || route.addVia2;
    const sm = route.staySheet === 2 ? route.via2Mins : route.viaMins;
    return `${head('Stopovers', false)}${block(1)}${two ? block(2) : ''}
    ${route.via && !two ? '<div class="op-pad"><button type="button" class="op-reset" data-act="add-stop">Add stopover</button></div>' : ''}
    <p class="fineprint op-pad">Trains are planned through these stations, in this order (rail stations only).</p>
    ${route.staySheet ? `<div class="op-sheetbg" data-act="stay-cancel"></div><div class="op-sheet" role="dialog" aria-label="Length of stay">
      <div class="op-wheels"><span class="op-wl">At least</span><div class="op-wbox">${wheel(49, 1, Math.floor(sm / 60), 'h')}<b>:</b>${wheel(12, 5, sm % 60, 'm')}</div><span class="op-wl">Hours</span></div>
      <button type="button" class="op-confirm" data-act="stay-ok">Confirm selection</button></div>` : ''}`;
  }
  const v = state.stationByCrs.get(route.via);
  return `${head('Options')}<div class="op-list">
    ${link('transfer', 'Transfer time', o.minChange === 5 ? 'Standard' : `Min. ${o.minChange} minutes`)}
    ${link('via', 'Stopovers', v ? stopsText() : 'None')}
    ${tog('fewer', 'Fewer changes', o.fewer)}
  </div>
  <div class="op-pad"><button type="button" class="op-reset" data-optreset>Reset</button></div>`;
}

// A stopover being dragged: redraws wait until it's let go
let stopDrag = null;
/** Two stopovers: drag one past the other by its handle to swap them (a press, or Enter on the handle, swaps them too). */
function wireStopDrag(el) {
  const blocks = [...el.querySelectorAll('[data-viablock]')];
  const swap = () => {
    [route.via, route.via2, route.viaMins, route.via2Mins] = [route.via2, route.via, route.via2Mins, route.viaMins];
    render();
  };
  el.querySelectorAll('[data-dragvia]').forEach((h) => {
    const me = h.closest('[data-viablock]');
    const other = blocks.find((x) => x !== me);
    let from = null, moved = false, past = false;
    h.onclick = () => { if (!moved) swap(); moved = false; };
    h.addEventListener('pointerdown', (e) => {
      if (e.button || !e.isTrusted) return; // (the app's own taps come through click alone)
      from = e.clientY; moved = false; past = false;
      stopDrag = { redraw: false };
      h.setPointerCapture(e.pointerId);
    });
    h.addEventListener('pointermove', (e) => {
      if (from === null) return;
      const step = other.offsetTop - me.offsetTop; // down for the first, up for the second
      const d = Math.max(Math.min(step, 0), Math.min(Math.max(step, 0), e.clientY - from));
      if (!moved && Math.abs(e.clientY - from) < 5) return;
      moved = true;
      past = Math.abs(d) > Math.abs(step) / 2;
      me.classList.add('dragging');
      me.style.transform = `translateY(${d}px)`;
      other.classList.add('making-room');
      other.style.transform = past ? `translateY(${-step}px)` : '';
    });
    const end = (ok) => {
      if (from === null) return;
      from = null;
      const { redraw } = stopDrag || {};
      stopDrag = null;
      if (moved && ok && past) { swap(); return; }
      me.classList.remove('dragging');
      me.style.transform = ''; other.style.transform = '';
      if (redraw) setTimeout(render, 50); // after the click of a plain press
    };
    h.addEventListener('pointerup', () => end(true));
    h.addEventListener('pointercancel', () => { end(false); moved = false; });
  });
}

/** Customise home: a row dragged by its handle, the others making room; let go, it stays there. Up and down keys move it too. */
function wireRowDrag(el, set) {
  const rows = [...el.querySelectorAll('[data-hwrow]')];
  const put = (i, to) => { const v = homeWidgets(); if (to === i || to < 0 || to >= v.length) return; v.splice(to, 0, ...v.splice(i, 1)); set(v); };
  rows.forEach((me, i) => {
    const h = me.querySelector('[data-hwdrag]');
    if (!h) return;
    let from = null, to = i;
    h.onkeydown = (e) => {
      const d = { ArrowUp: -1, ArrowDown: 1 }[e.key];
      if (!d) return;
      e.preventDefault();
      const id = h.dataset.hwdrag;
      put(i, i + d);
      document.querySelector(`[data-hwdrag="${id}"]`)?.focus();
    };
    h.addEventListener('rowdrop', (e) => put(i, e.detail)); // the app's own drag
    h.addEventListener('pointerdown', (e) => { if (e.button || !e.isTrusted) return; from = e.clientY; to = i; stopDrag = { redraw: false }; h.setPointerCapture(e.pointerId); me.classList.add('dragging'); });
    h.addEventListener('pointermove', (e) => {
      if (from === null) return;
      const top = (n) => rows[n].offsetTop;
      const d = Math.max(top(0) - top(i), Math.min(top(rows.length - 1) - top(i), e.clientY - from));
      to = i;
      rows.forEach((x, n) => {
        if (n === i) return;
        const past = n > i ? d > (top(n) + top(n - 1)) / 2 - top(i) : d < (top(n) + top(n + 1)) / 2 - top(i);
        if (past) to = n > i ? Math.max(to, n) : Math.min(to, n);
        x.style.transform = past ? `translateY(${top(n > i ? n - 1 : n + 1) - top(n)}px)` : '';
      });
      me.style.transform = `translateY(${d}px)`;
    });
    const end = (ok) => {
      if (from === null) return;
      from = null;
      const { redraw } = stopDrag || {};
      stopDrag = null;
      if (ok && to !== i) { put(i, to); return; }
      me.classList.remove('dragging');
      rows.forEach((x) => { x.style.transform = ''; });
      if (redraw) render();
    };
    h.addEventListener('pointerup', () => end(true));
    h.addEventListener('pointercancel', () => end(false));
  });
}

/** The options open over the planner, as Date and time does: a pop-up with Accept. (An app from before it could draw one keeps the page.) */
let popAt = '';
/** Up from an options page: train operators go back to means of transport, the others to Options. */
function optUp() {
  if (route.optPage === 'ops' && route.opsUnder) { route.optPage = 'modes'; route.optDirect = route.opsUnder.direct; } else route.optPage = 'opts';
}
function optionsPop() {
  let back = document.querySelector('.op-pop');
  if (!route.optPage || route.page !== 'search') {
    popAt = '';
    document.documentElement.classList.remove('op-open');
    if (back && NATIVE) back.remove(); // the app slides it away itself
    else if (back) { back.classList.remove('op-pop'); back.classList.add('op-gone'); setTimeout(() => back.remove(), motion() === 'off' ? 0 : 200); }
    return;
  }
  // Only what's in the pop-up counts: live times coming in behind it must not redraw a box you're typing in
  const at = JSON.stringify([route.optPage, route.optPage === 'ops' && [...opsHere()], route.opts, route.via, route.via2, route.viaMins, route.via2Mins, route.showVia, route.addVia2, route.staySheet, route.fastTab]);
  if (back && at === popAt) return;
  popAt = at;
  const top = !!route.optDirect || route.optPage === 'opts';
  const done = () => { if (!top) { optUp(); render(); return; } route.optPage = null; route.optDirect = false; if (route.showResults) search(true); else render(); };
  const fresh = !back;
  if (fresh) {
    back = document.createElement('div');
    back.className = 'wd-back op-pop';
    back.innerHTML = '<div class="wd op-wd" role="dialog" aria-modal="true" aria-labelledby="op-title" tabindex="-1"></div>';
    back.addEventListener('keydown', (e) => { if (e.key === 'Escape') back.close(); });
    back.addEventListener('click', (e) => { if (e.target === back) back.close(); });
    document.body.append(back);
    document.documentElement.classList.add('op-open');
  }
  back.close = done;
  const box = back.firstElementChild;
  const roll = () => (route.optPage === 'ops' && box.querySelector('.op-list')) || box;
  const y = box.dataset.pg === route.optPage ? roll().scrollTop : 0;
  box.dataset.pg = route.optPage;
  box.innerHTML = optionsHtml();
  const h = box.querySelector('.op-head');
  const title = h?.querySelector('h2')?.textContent || 'Options';
  h?.remove();
  box.insertAdjacentHTML('afterbegin', `<div class="wd-head"><h2 id="op-title">${esc(title)}</h2><button type="button" class="wd-x" aria-label="Close"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg></button></div>`);
  box.insertAdjacentHTML('beforeend', '<button type="button" class="wd-accept">Accept</button>');
  box.querySelector('.wd-x').onclick = done;
  box.querySelector('.wd-accept').onclick = done;
  wireOptions(box);
  roll().scrollTop = y;
  if (fresh || !box.contains(document.activeElement)) box.focus({ preventScroll: true });
}
function wireOptions(el) {
  const save = () => storage.set('trakz.routeOpts', route.opts);
  // A stopover chosen: back to where this page was opened from (the results plan again), as Transfer time does
  const viaChosen = () => { if (route.optDirect) close(); else { route.optPage = 'opts'; render(); } };
  const close = () => { route.optPage = null; route.optDirect = false; if (route.showResults) search(true); else render(); if (!POPS) window.scrollTo(0, 0); };
  el.querySelector('[data-optdone]')?.addEventListener('click', close);
  el.querySelectorAll('[data-optpage]').forEach((b) => (b.onclick = () => { route.opsUnder = route.optPage === 'modes' ? { direct: route.optDirect } : null; route.optPage = b.dataset.optpage; route.optDirect = false; render(); }));
  el.querySelectorAll('[data-optkey]').forEach((i) => (i.onchange = () => {
    const k = i.dataset.optkey;
    if (k.startsWith('mode:')) route.opts.modes = { ...OPT_DEFAULTS.modes, ...route.opts.modes, [k.slice(5)]: i.checked };
    else route.opts[k] = i.checked;
    save(); render();
  }));
  el.querySelectorAll('[data-modepreset]').forEach((b) => (b.onclick = () => {
    const f = MODE_PRESETS.find(([k]) => k === b.dataset.modepreset)[2];
    route.opts.modes = Object.fromEntries(MODES.map(([k]) => [k, f(k)]));
    save(); render();
  }));
  el.querySelectorAll('[data-opset]').forEach((b) => (b.onclick = () => {
    const [k, v] = b.dataset.opset.split(':');
    const now = route.opts.ops || {};
    // "Only" and "Exclude" don't mix: choosing one kind clears the other
    route.opts.ops = !v ? {} : { ...Object.fromEntries(Object.entries(now).filter(([x, y]) => y === v && x !== k)), ...(now[k] === v ? {} : { [k]: v }) };
    save(); render();
  }));
  el.querySelectorAll('[data-fasttab]').forEach((b) => (b.onclick = () => { route.fastTab = b.dataset.fasttab; render(); }));
  el.querySelectorAll('[data-change]').forEach((b) => (b.onclick = () => { route.opts.minChange = Number(b.dataset.change); save(); route.optPage = 'opts'; render(); }));
  el.querySelector('[data-help]')?.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); const t = el.querySelector('.op-tip'); t.hidden = !t.hidden; });
  el.querySelector('[data-optreset]')?.addEventListener('click', () => { route.opts = structuredClone(OPT_DEFAULTS); route.via = null; route.viaMins = 0; route.via2 = null; route.via2Mins = 0; route.showVia = false; save(); render(); });
  el.querySelectorAll('input[data-end="via"], input[data-end="via2"]').forEach((inp) => suggest(inp, (code) => {
    if (code && isStop(code)) { emit('toast', 'Stopovers work with rail stations only'); return; }
    const key = inp.dataset.end;
    if (key === 'via') { route.via = code || null; route.showVia = !!code; if (!code) route.viaMins = 0; }
    else { route.via2 = code || null; if (!code) route.via2Mins = 0; route.addVia2 = !code ? route.addVia2 : false; }
    if (code) viaChosen(); else render();
  }));
  el.querySelector('[data-act="no-via"]')?.addEventListener('click', () => { route.via = null; route.viaMins = 0; route.showVia = false; render(); });
  el.querySelectorAll('[data-delvia]').forEach((b) => (b.onclick = () => {
    if (b.dataset.delvia === '1') { route.via = route.via2; route.viaMins = route.via2Mins; route.showVia = !!route.via; }
    route.via2 = null; route.via2Mins = 0; route.addVia2 = false;
    render();
  }));
  wireStopDrag(el);
  el.querySelector('[data-act="add-stop"]')?.addEventListener('click', () => { route.addVia2 = true; render(); el.querySelector('input[data-end="via2"]')?.focus(); });
  el.querySelectorAll('[data-stay]').forEach((b) => (b.onclick = () => { route.staySheet = Number(b.dataset.stay); render(); }));
  el.querySelector('[data-act="stay-cancel"]')?.addEventListener('click', () => { route.staySheet = 0; render(); });
  // Wheels: scroll-snapped columns; the value is the row in the middle
  const ITEM = 48;
  el.querySelectorAll('[data-wheel]').forEach((w) => { w.scrollTop = (Number(w.dataset.val) / Number(w.dataset.step)) * ITEM; });
  el.querySelector('[data-act="stay-ok"]')?.addEventListener('click', () => {
    const val = (k) => { const w = el.querySelector(`[data-wheel="${k}"]`); return Math.round(w.scrollTop / ITEM) * Number(w.dataset.step); };
    route[route.staySheet === 2 ? 'via2Mins' : 'viaMins'] = val('h') * 60 + val('m');
    route.staySheet = 0;
    render();
  });
}

const STAR = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3l2.8 5.7 6.2.9-4.5 4.4 1 6.2L12 17.3 6.5 20.2l1-6.2L3 9.6l6.2-.9z"/></svg>';
const knownEnd = (c) => !!c && (state.stationByCrs.has(c) || !!ensurePlace(c));
const favRoutes = () => storage.get('trakz.favRoutes', []).filter((r) => knownEnd(r.from) && knownEnd(r.to));

/** The search, folded into a card above the connections: From / To, date and time, options. */
function startHtml() {
  const recent = storage.get('trakz.recentRoutes', []).filter((r) => knownEnd(r.from) && knownEnd(r.to));
  const trips = savedTrips();
  const now = wallNow();
  return `
    ${trips.length ? `<h3 class="jp-h">Your journeys</h3><ul class="jp-saved">${trips.map((t, i) => `
      <li><button class="jp-trip" data-trip="${i}">
        <b>${fmtWall(t.depW)} → ${fmtWall(t.arrW)}</b><span>${esc(name(t.legs[0].from))} → ${esc(name(t.legs.at(-1).to))}</span>
        <small>${dayLabel(wallDate(t.depW))} · ${changesText(t.legs.length - 1)}${t.depW < now && t.arrW > now ? ' · <b class="ok">travelling now</b>' : ''}</small>
      </button></li>`).join('')}</ul>` : ''}
    ${favRoutes().length ? `<h3 class="jp-h">Favourites</h3><ul class="jp-recent">${favRoutes().map((r, i) => `
      <li><button data-fav="${i}"><span>${esc(name(r.from))}</span><span class="arr">→</span><span>${esc(name(r.to))}</span>${r.via ? `<small>via ${esc(name(r.via))}</small>` : ''}</button></li>`).join('')}</ul>` : ''}
    ${recent.length ? `<h3 class="jp-h">Recent searches</h3><ul class="jp-recent">${recent.map((r, i) => `
      <li><button data-recent="${i}"><span>${esc(name(r.from))}</span><span class="arr">→</span><span>${esc(name(r.to))}</span>${r.via ? `<small>via ${esc(name(r.via))}</small>` : ''}</button></li>`).join('')}</ul>` : ''}
`;
}

// The floating day / night button follows the switch
window.addEventListener('themechange', () => {
  const f = document.querySelector('.jp-fab');
  if (!f) return;
  const dark = document.documentElement.dataset.theme === 'dark';
  f.dataset.to = dark ? 'light' : 'dark';
  f.setAttribute('aria-label', dark ? 'Switch to day mode' : 'Switch to night mode');
  f.innerHTML = dark ? SUN : MOON;
});

const STAR_I = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3l2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1-4.4-4.3 6.1-.9z"/></svg>';
const CLOCK_I = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>';
const SWAP_I = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 4v15M4 15l4 4 4-4M16 20V5M12 9l4-4 4 4"/></svg>';
const MARK_I = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 4h10v16l-5-4-5 4z"/></svg>';
const DOWN_I = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>';
const CHEVR_I = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg>';
/** Home (the mockup): greeting, Your day, your next saved journey, favourite journeys with their next trains, recent searches. */
/** The station you use most: boards you open and journeys you plan from it (counted on this device). */
function mostUsedStation() {
  const u = { ...storage.get('trakz.stationUse', {}) };
  for (const r of storage.get('trakz.recentRoutes', [])) if (r.from) u[r.from] = (u[r.from] || 0) + 1;
  return Object.entries(u).filter(([c]) => knownEnd(c) && !isStop(c)).sort((p, q) => q[1] - p[1])[0]?.[0] || null;
}

function homeHtml() {
  const now = wallNow();
  const day = yourDayRoutes();
  const trips = savedTrips();
  const next = trips.filter((t) => t.arrW > now).sort((p, q) => p.depW - q.depW)[0] || null;
  const recent = storage.get('trakz.recentRoutes', []).filter((r) => knownEnd(r.from) && knownEnd(r.to)).slice(0, 4);
  const favs = favRoutes().filter((r) => knownEnd(r.from) && knownEnd(r.to)).slice(0, 4);
  const routeRow = (r, kind, i, sub) => `<li><button class="hm-row" data-home${kind}="${i}"><span class="hm-ic">${kind === 'fav' ? STAR_I : CLOCK_I}</span><span class="hm-t"><b>${esc(name(r.from))} <i>→</i> ${esc(name(r.to))}</b><small ${kind === 'fav' && state.stationByCrs.has(r.from) ? `data-nextfor="${esc(`${r.from}|${r.to}`)}"` : ''}>${sub}</small></span><span class="hm-chev">${CHEVR_I}</span></button></li>`;
  const lead = day.routes[0] || null;
  const here = lead?.from || favs[0]?.from || recent[0]?.from || null;
  const at = [route.from, route.to].map((c) => (c && knownEnd(c) ? c : null));
  const today = new Date().toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'Europe/London' });
  const plan = `<section class="nh-plan" aria-label="Plan a journey"><h2 class="nh-h">Where to?</h2>
      <div class="nh-ft"><button type="button" data-homeplan="from" class="${at[0] ? 'set' : ''}"><i></i>${at[0] ? esc(name(at[0])) : 'From'}</button><button type="button" data-homeplan="to" class="${at[1] ? 'set' : ''}"><i></i>${at[1] ? esc(name(at[1])) : 'To'}</button><button type="button" class="nh-sw" data-homeplan="swap" aria-label="Swap From and To">${SWAP_I}</button></div>
      <div class="nh-row"><button type="button" class="nh-pill" data-homeplan="when">${CLOCK_I}Leave now</button><button type="button" class="nh-go" data-homeplan="go">Find journeys</button></div></section>`;
  // The parts of home, in the order chosen; removed ones can be added back
  const parts = {
    trip: () => {
      if (!next) return `<a class="nh-sv" href="#trips"><i>${MARK_I}</i><span class="nh-svt"><b>Saved journeys</b><small>${trips.length ? 'None coming up.' : 'None saved yet. Save one to follow it live here.'}</small></span></a>`;
      const mins = Math.round((next.depW - now) / 60_000);
      const when = next.depW <= now ? 'Travelling now' : mins <= 120 ? `Leaves in ${mins} min` : dayLabel(wallDate(next.depW));
      const pl = next.legs[0].dep?.plat;
      return `<button type="button" class="nh-sv" data-hometrip="${trips.indexOf(next)}"><i>${MARK_I}</i><span class="nh-svt"><small class="nh-when">${esc(when)}</small><b>${esc(name(next.legs[0].from))} to ${esc(name(next.legs.at(-1).to))}</b><small>${fmtWall(next.depW)} – ${fmtWall(next.arrW)} · ${changesText(next.legs.length - 1)}</small></span>${pl ? `<span class="lx-pl">Pl. ${esc(pl)}</span>` : ''}</button>`;
    },
    deps: () => { const st = mostUsedStation() || here; return st ? `<section class="nh-live" data-homestation="${esc(st)}" aria-label="Departures from ${esc(name(st))}"><div class="nh-lt"><i></i><b>Next from ${esc(name(st))}</b></div><p class="nh-na">Checking live times…</p>
      <div class="nh-row"><a class="nh-go m" href="#board/${esc(st)}/dep">Departures</a><a class="nh-go o" href="#board/${esc(st)}/arr">Arrivals</a></div></section>` : ''; },
    tfl: () => '<section class="hm-tfl" data-hometfl aria-label="TfL status"><div class="tl"><div class="tl-h"><b>TfL status</b><span>Checking…</span></div></div></section>',
    favs: () => (favs.length ? `<h3 class="hm-h">Favourite journeys</h3><ul class="hm-list">${favs.map((r, i) => routeRow(r, 'fav', i, 'Next trains…')).join('')}</ul>` : ''),
    recent: () => (recent.length ? `<h3 class="hm-h">Recent searches</h3><ul class="hm-list">${recent.map((r, i) => routeRow(r, 'rec', i, r.via ? `via ${esc(name(r.via))}` : 'Search again')).join('')}</ul>` : ''),
  };
  const on = homeWidgets();
  const editing = route.homeEdit;
  // The order: one short row each, so nothing jumps while you move them (dragged by the handle; an app from before it could drag gets arrows)
  const row = (id, i) => `<div class="hw-row" data-hwrow="${i + 1}">${DRAGS ? `<button type="button" class="db-iconbtn hw-drag" data-hwdrag="${id}" data-hwn="${i + 1}" aria-label="Move ${WIDGETS[id]}: drag, or use the up and down keys" title="Drag to move"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 9h14M5 15h14"/></svg></button>` : ''}<b>${WIDGETS[id]}</b>${DRAGS ? '' : `<button type="button" class="db-iconbtn" data-hwup="${id}" aria-label="Move ${WIDGETS[id]} up" ${i ? '' : 'disabled'}>↑</button><button type="button" class="db-iconbtn" data-hwdown="${id}" aria-label="Move ${WIDGETS[id]} down" ${i < on.length - 1 ? '' : 'disabled'}>↓</button>`}<button type="button" class="db-iconbtn" data-hwoff="${id}" aria-label="Remove ${WIDGETS[id]}">✕</button></div>`;
  const off = Object.keys(WIDGETS).filter((k) => !on.includes(k));
  const part = (id) => { const h = parts[id](); return h ? `<div class="hm-w w-${id}">${h}</div>` : ''; };
  // Cards you've put first sit with the search box (side by side on wide screens); everything else follows in your order
  const card = (k) => k === 'trip' || k === 'deps';
  const shown = on.filter((k) => parts[k]());
  const firstList = shown.findIndex((k) => !card(k));
  const cards = firstList < 0 ? shown : shown.slice(0, firstList);
  return `<div class="hm hm-b">
    <div class="hm-top"><div><h1 class="jp-hello">${greeting()}</h1><span class="nh-d">${today}</span></div><a class="db-iconbtn hm-gear" href="#settings" aria-label="Settings" title="Settings">${GEAR_I}</a></div>
    ${editing ? `<div class="hw"><h2 class="hm-h">Your home page</h2><p class="hw-tip">${DRAGS ? 'Drag to change the order.' : 'Use the arrows to change the order.'}</p><div class="hw-list">${on.map(row).join('')}</div>
    ${off.length ? `<h3 class="hm-h">Add</h3><ul class="hm-list">${off.map((k) => `<li><button type="button" class="hm-row" data-hwon="${k}"><span class="hm-ic">+</span><span class="hm-t"><b>${WIDGETS[k]}</b></span></button></li>`).join('')}</ul>` : ''}</div>`
    : `<div class="nh ${cards.includes('deps') ? '' : 'nolive'}">${plan}${cards.map((k) => parts[k]()).join('')}</div>${shown.slice(cards.length).map((k) => (card(k) ? `<div class="nh nolive">${parts[k]()}</div>` : part(k))).join('')}`}
    <div class="hm-wedit"><button type="button" class="bd-btn" data-hwedit>${editing ? 'Done' : 'Customise home'}</button></div>
  </div>`;
}

/** Home widgets: which parts show, in order (Customise home). */
const WIDGETS = { trip: 'Next saved journey', deps: 'Next departures', tfl: 'TfL status', favs: 'Favourite journeys', recent: 'Recent searches' };
function homeWidgets() {
  const v = storage.get('trakz.homeWidgets', null);
  return Array.isArray(v) ? v.filter((k) => k in WIDGETS) : ['deps', 'trip', 'tfl', 'favs', 'recent'];
}
/** TfL's severities that mean no trains or badly delayed ones (red); the rest of the problems are amber. */
const TFL_BAD = new Set([1, 2, 3, 4, 6, 16, 20]);
/** TfL's own message about a line, a sentence each, without the line's name in front ("Victoria Line: ..."). */
function tflSentences(l) {
  if (!l.reason) return ['TfL gives no more details.'];
  const t = l.reason.replace(/^[^:.]{3,40}\bline:\s*/i, '').trim();
  return (t.charAt(0).toUpperCase() + t.slice(1)).split(/\s+(?=[A-Z])/).reduce((out, w) => {
    const last = out.at(-1);
    if (last && !/[a-zA-Z)]{2}\.$/.test(last)) out[out.length - 1] = `${last} ${w}`; else out.push(w);
    return out;
  }, []);
}
/** TfL status: lines with problems first, worst at the top, each opening to TfL's message; then the ones running well. */
async function fillTfl(el) {
  const box = el.querySelector('[data-hometfl] .tl');
  if (!box) return;
  const st = await tflStatus().catch(() => null);
  if (!box.isConnected) return;
  if (!st?.size) { box.innerHTML = '<div class="tl-h"><b>TfL status</b><span>Not available right now</span></div>'; return; }
  const lines = [...st.values()];
  const byName = (a, b) => a.name.localeCompare(b.name);
  const bad = lines.filter((l) => l.sev !== 10).sort((a, b) => TFL_BAD.has(b.sev) - TFL_BAD.has(a.sev) || a.sev - b.sev || byName(a, b));
  const ok = lines.filter((l) => l.sev === 10).sort(byName);
  const open = route.tflOpen || (route.tflOpen = new Set());
  const dot = (l) => `<i class="dot" style="background:${LINE_COLOURS[l.id] || 'var(--md-outline)'}"></i>`;
  const say = (d) => esc(d ? d.charAt(0) + d.slice(1).toLowerCase() : '');
  const row = (l) => `<div class="ln ${open.has(l.id) ? 'op' : ''}"><button type="button" data-tfl="${esc(l.id)}" aria-expanded="${open.has(l.id)}">${dot(l)}<span class="tx"><span class="nm">${esc(l.name)}</span><span class="st ${TFL_BAD.has(l.sev) ? 'sv' : ''}">${say(l.desc)}</span></span>${DOWN_I}</button><div class="bx"><div><div class="ms">${tflSentences(l).map((p) => `<p>${esc(p)}</p>`).join('')}</div></div></div></div>`;
  box.innerHTML = `<div class="tl-h"><b>TfL status</b><span>${bad.length ? `${bad.length} line${bad.length > 1 ? 's' : ''} affected` : 'All lines running well'}</span></div>${bad.map(row).join('')}
    ${ok.length ? `<div class="gs ${open.has('ok') ? 'op' : ''}"><button type="button" data-tfl="ok" aria-expanded="${open.has('ok')}"><span class="tx"><span class="nm">Good service</span><span class="st ok">${ok.length === 1 ? ok[0].name : `${ok.length} lines`}</span></span><span class="dots" aria-hidden="true">${ok.map(dot).join('')}</span>${DOWN_I}</button><div class="bx"><div><div class="oks">${ok.map((l) => `<span>${dot(l)}${esc(l.name)}</span>`).join('')}</div></div></div></div>` : ''}`;
  box.onclick = (e) => {
    const b = e.target.closest('[data-tfl]');
    if (!b) return;
    const id = b.dataset.tfl;
    const now = !open.has(id);
    // One line's message at a time
    if (id !== 'ok') for (const x of [...open]) if (x !== 'ok') open.delete(x);
    if (now) open.add(id); else open.delete(id);
    box.querySelectorAll('[data-tfl]').forEach((x) => { const o = open.has(x.dataset.tfl); x.parentElement.classList.toggle('op', o); x.setAttribute('aria-expanded', o); });
  };
}

function wireHome(el) {
  fillDay(el);
  fillTfl(el);
  const setW = (v) => { storage.set('trakz.homeWidgets', v); render(); };
  el.querySelectorAll('[data-homeplan]').forEach((b) => (b.onclick = () => {
    const what = b.dataset.homeplan;
    if (what === 'swap') { [route.from, route.to] = [route.to, route.from]; render(); return; }
    if (what === 'go' && route.from && route.to && route.from !== route.to) { go({ from: route.from, to: route.to }); return; }
    location.hash = '#route';
    if (what === 'when') return;
    const end = what === 'go' ? (route.from ? 'to' : 'from') : what;
    // The planner's own box, ready to type in
    if (!NATIVE) setTimeout(() => route.el?.querySelector(`input[data-end="${end}"]`)?.focus(), 60);
  }));
  el.querySelector('[data-hwedit]')?.addEventListener('click', () => { route.homeEdit = !route.homeEdit; render(); window.scrollTo(0, 0); });
  wireRowDrag(el, setW);
  el.querySelectorAll('[data-hwoff]').forEach((b) => (b.onclick = () => setW(homeWidgets().filter((k) => k !== b.dataset.hwoff))));
  el.querySelectorAll('[data-hwon]').forEach((b) => (b.onclick = () => setW([...homeWidgets(), b.dataset.hwon])));
  const move = (id, d) => { const v = homeWidgets(); const i = v.indexOf(id); const j = i + d; if (i < 0 || j < 0 || j >= v.length) return; [v[i], v[j]] = [v[j], v[i]]; setW(v); };
  el.querySelectorAll('[data-hwup]').forEach((b) => (b.onclick = () => move(b.dataset.hwup, -1)));
  el.querySelectorAll('[data-hwdown]').forEach((b) => (b.onclick = () => move(b.dataset.hwdown, 1)));
  fillStation(el);
  // Kept up to date while home is open
  clearInterval(route.homeTimer);
  route.homeTimer = setInterval(() => { if (!el.querySelector('.hm')) { clearInterval(route.homeTimer); return; } if (!document.hidden) fillStation(el); }, 60_000);
  const go = (r) => { if (!r) return; location.hash = `#route/${encodeURIComponent(r.from)}/${encodeURIComponent(r.to)}`; };
  const favs = favRoutes().filter((r) => knownEnd(r.from) && knownEnd(r.to));
  const recent = storage.get('trakz.recentRoutes', []).filter((r) => knownEnd(r.from) && knownEnd(r.to));
  el.querySelectorAll('[data-homefav]').forEach((b) => (b.onclick = () => go(favs[Number(b.dataset.homefav)])));
  el.querySelectorAll('[data-homerec]').forEach((b) => (b.onclick = () => go(recent[Number(b.dataset.homerec)])));
  el.querySelector('[data-hometrip]')?.addEventListener('click', (e) => {
    const t = savedTrips()[Number(e.currentTarget.dataset.hometrip)];
    if (!t) return;
    history.replaceState(null, '', '#route');
    route.page = 'search';
    route.detail = t.key;
    route.info = null;
    route.stopsOpen = new Set();
    render();
    refreshTrip(t).then(() => loadTfl({ ...t, changes: t.legs.length - 1 }));
  });
  // Next direct trains for each favourite, from the same live board as Your day
  el.querySelectorAll('[data-nextfor]').forEach(async (sm) => {
    const [from, to] = sm.dataset.nextfor.split('|');
    const v = await dayStatus(from, to);
    if (!sm.isConnected) return;
    sm.textContent = v?.next?.length ? `Next: ${v.next.join(', ')}` : v ? 'No direct trains in the next 2 hours' : 'Live times are not available right now';
  });
}

/** Your day: favourite journeys, or recent searches if there are none (up to 3). */
function yourDayRoutes() {
  const fav = favRoutes().filter((r) => state.stationByCrs.has(r.from) && state.stationByCrs.has(r.to));
  const rec = storage.get('trakz.recentRoutes', []).filter((r) => state.stationByCrs.has(r.from) && state.stationByCrs.has(r.to));
  return fav.length ? { from: 'your favourites', routes: fav.slice(0, 3) } : { from: 'your recent searches', routes: rec.slice(0, 3) };
}

const dayCache = new Map();
/** Live state of trains from A that call at B in the next 2 hours, from National Rail's departure board. */
async function dayStatus(from, to) {
  const k = `${from}|${to}`;
  const c = dayCache.get(k);
  if (c && Date.now() - c.at < 3 * 60_000) return c.v;
  const now = wallNow();
  const got = await ldbDepartures(from, now, now + 2 * 3_600_000).catch(() => null);
  if (!got) return null;
  const mine = got.services.filter((x) => (x.cp || []).some((p) => p[0] === to) || (x.dc || []).includes(to));
  let xs = 0; let late = 0;
  const why = new Set();
  for (const x of mine) {
    const e = departureEntry(x);
    if (!e) continue;
    if (e.x) xs++;
    else if (e.delayed || e.late >= 15) late++;
    else continue;
    if (e.reason) why.add(e.reason);
  }
  // Only a station notice that names where you are going (a notice about another line is no news for this journey)
  const dest = name(to).split(/ \(| International| Central| Parkway/)[0].toLowerCase();
  const msg = got.msgs.find((m) => plainText(m).toLowerCase().includes(dest)) || null;
  const next = mine.filter((x) => !departureEntry(x)?.x && /^\d\d:\d\d$/.test(x.std || '')).map((x) => x.std).sort().slice(0, 3);
  const rows = mine.filter((x) => /^\d\d:\d\d$/.test(x.std || '') && !departureEntry(x)?.done && !gone(x)).sort((p, q) => (p.std < q.std ? -1 : 1)).slice(0, 3)
    .map((x) => ({ std: x.std, op: x.op ? operatorName(x.op) || '' : '', e: departureEntry(x), plat: x.plat || '' }));
  const v = { n: mine.length, xs, late, why: [...why][0] || null, msg, next, rows };
  dayCache.set(k, { at: Date.now(), v });
  return v;
}

/** Text of a notice that may hold HTML (parsed in an inert document: nothing in it loads or runs). */
const plainText = (h) => (new DOMParser().parseFromString(String(h || ''), 'text/html').body.textContent || '').replace(/\s+/g, ' ').trim();
const hhmm = (m) => { const v = ((m % 1440) + 1440) % 1440; return `${String(Math.floor(v / 60)).padStart(2, '0')}:${String(v % 60).padStart(2, '0')}`; };
/** Home: the next trains from your most used station, live: the first one large, then the four after it. */
function fillStation(el) {
  const sec = el.querySelector('[data-homestation]');
  if (!sec) return;
  const crs = sec.dataset.homestation;
  const now = wallNow();
  const nowMin = Math.floor((now % 86_400_000) / 60_000);
  const rel = (t) => ((t - nowMin + 1440 + 180) % 1440) - 180;
  const fill = (html, plat = '') => {
    sec.querySelectorAll('.nh-lt>span,.nh-na,.nh-big,.nh-to,.nh-mini').forEach((x) => x.remove());
    if (plat) sec.querySelector('.nh-lt').insertAdjacentHTML('beforeend', `<span>Pl. ${esc(plat)}</span>`);
    sec.querySelector('.nh-lt').insertAdjacentHTML('afterend', html);
  };
  ldbDepartures(crs, now, now + 2 * 3_600_000).then((got) => {
    if (!sec.isConnected) return;
    if (!got) { fill('<p class="nh-na">Live times are not available right now</p>'); return; }
    const rows = got.services.filter((x) => /^\d\d:\d\d$/.test(x.std || '') && x.dc?.length && !x.dc.includes(crs) && !departureEntry(x)?.done && !gone(x))
      .map((x) => { const e = departureEntry(x); return { x, e, at: rel(hm(x.std) + (e?.late > 0 ? e.late : 0)) }; })
      // In time order from now (a train after midnight comes after tonight's)
      .sort((p, q) => p.at - q.at);
    if (!rows.length) { fill('<p class="nh-na">No trains in the next 2 hours</p>'); return; }
    const note = ({ x, e }) => (!e ? '' : e.x ? 'Cancelled' : e.delayed ? 'Delayed' : e.late > 0 ? `Expected ${hhmm(hm(x.std) + e.late)}` : '');
    // The first that runs, at a time that's known
    const f = rows.find((r) => !r.e?.x && !r.e?.delayed && r.at >= 0) || rows.find((r) => !r.e?.x) || rows[0];
    const n = note(f);
    const word = f.e?.x ? 'Cancelled' : f.e?.delayed ? 'Delayed' : f.at <= 0 ? 'Due' : null;
    fill(`<div class="nh-big"><b class="${n ? 'w' : ''} ${word ? 'word' : ''}">${word || f.at}</b><span>${word ? '' : `${f.at === 1 ? 'minute' : 'minutes'} · `}${esc(f.x.std)}</span></div>
      <div class="nh-to">${esc(f.x.d || '')}${n && n !== word ? `<small>${esc(n)}</small>` : ''}</div>
      <div class="nh-mini">${rows.filter((r) => r !== f && r.at >= 0).slice(0, 4).map((r) => { const t = note(r); return `<a href="#board/${esc(crs)}/dep" class="${t ? 'w' : ''}"><b>${esc(r.x.std)}</b><span>${esc(r.x.d || '')}</span><span>${t && !r.e.late ? t : r.x.plat ? `Pl. ${esc(r.x.plat)}` : ''}</span></a>`; }).join('')}</div>`, f.x.plat);
  }).catch(() => {});
}

function fillDay(el) {
  el.querySelectorAll('[data-dayroute]').forEach(async (li) => {
    const [from, to] = li.dataset.dayroute.split('|');
    const v = await dayStatus(from, to);
    if (!li.isConnected) return;
    const small = li.querySelector('small');
    if (!v) { small.textContent = 'Live times are not available right now'; li.className = 'na'; return; }
    const bits = [];
    if (v.xs) bits.push(`${v.xs} cancelled`);
    if (v.late) bits.push(`${v.late} delayed by 15 min or more`);
    if (!v.n) { small.textContent = 'No direct trains on the departure board in the next 2 hours'; li.className = 'na'; }
    else if (bits.length) { small.textContent = `${bits.join(', ')}${v.why ? `: ${v.why}` : ''}`; li.className = v.xs ? 'bad' : 'warn'; }
    else { small.textContent = `Good service: ${v.n} ${v.n === 1 ? 'train' : 'trains'} running on time`; li.className = 'ok'; }
    if (v.msg) { const m = document.createElement('span'); m.className = 'jp-yday-msg'; m.textContent = `At ${name(from)}: ${plainText(v.msg)}`; li.querySelector('.jp-yday-t').append(m); if (li.className === 'ok') li.className = 'warn'; }
  });
}

/** Saved journeys by day: the one you're on first, then each day's in order, then those you've arrived on. */
function savedGroups(trips, now) {
  const order = trips.map((t, i) => ({ t, i })).sort((p, q) => p.t.depW - q.t.depW);
  const groups = [];
  const add = (title, list) => { if (list.length) groups.push(`<h3 class="sv-h">${title}</h3><ul class="jp-saved">${list.map(({ t, i }) => savedCard(t, i, now)).join('')}</ul>`); };
  add('Travelling now', order.filter(({ t }) => t.depW <= now && t.arrW > now));
  const ahead = order.filter(({ t }) => t.depW > now);
  for (const day of [...new Set(ahead.map(({ t }) => wallDate(t.depW)))]) add(esc(dayLabel(day)), ahead.filter(({ t }) => wallDate(t.depW) === day));
  add('Arrived', order.filter(({ t }) => t.arrW <= now));
  return `${groups.join('')}<p class="jp-swhint">Swipe a journey right to turn notifications on or off, or to remove it.</p>`;
}
function savedCard(t, i, now) {
  const alerts = tripAlertsOn(t.key);
  const mins = Math.round((t.depW - now) / 60_000);
  const status = t.arrW <= now ? 'Arrived' : t.depW <= now ? 'Travelling now' : mins <= 120 ? `Leaves in ${mins} min` : '';
  const first = t.legs[0];
  const plat = first.kind !== 'tube' ? first.dep?.plat : '';
  // While travelling: the leg you're on (or the next one to catch), by the timetable
  const on = t.depW <= now && t.arrW > now;
  const legW = (l) => (l.kind === 'tube' ? [l.depW, l.arrW] : [l.dep.depW, l.arr.arrW]);
  const cur = on ? t.legs.findIndex((l) => now < legW(l)[1]) : -1;
  const state = (k) => (cur < 0 ? '' : k < cur ? ' past' : k === cur ? ' cur' : '');
  const fill = (l) => { const [a, b] = legW(l); return Math.max(0, Math.min(100, ((now - a) / Math.max(1, b - a)) * 100)); };
  let bars = '';
  try { bars = t.legs.map((l, k) => (l.kind === 'tube' ? `<span class="jd-bar line${state(k)}" style="flex-grow:${Math.max(1, l.arrW - l.depW)}">${k === cur ? `<i class="sv-fill" style="width:${fill(l).toFixed(0)}%"></i>` : ''}<b>${l.t?.walk ? 'Walk' : 'Tube'}</b></span>` : `<span class="jd-bar cat-${trainCat(l.dep)}${state(k)}" style="flex-grow:${Math.max(1, l.arr.arrW - l.dep.depW)}">${k === cur ? `<i class="sv-fill" style="width:${fill(l).toFixed(0)}%"></i>` : ''}<b>${svcPill(l.dep)}</b></span>`)).join('<span class="jd-chg" aria-hidden="true"></span>'); } catch { bars = ''; }
  let nowLine = '';
  if (cur >= 0) {
    const l = t.legs[cur];
    const [a, b] = legW(l);
    const leg = t.legs.length > 1 ? `Leg ${cur + 1} of ${t.legs.length} · ` : '';
    const what = l.kind === 'tube' ? `${l.t?.walk ? 'Walk' : 'Tube'} to ${esc(name(l.to))}` : `${esc([svcOp(l.dep), hcOf(l.dep)].filter(Boolean).join(" "))} to ${esc(name(l.to))}`;
    nowLine = now < a
      ? `<span class="sv-now"><b>${leg}Next</b> ${what} · leaves ${esc(name(l.from))} ${fmtWall(a)}${l.dep?.plat ? ` · Pl. ${esc(l.dep.plat)}` : ''}</span>`
      : `<span class="sv-now"><b>${leg}Now</b> ${what} · arrives ${fmtWall(b)}${l.arr?.plat ? ` · Pl. ${esc(l.arr.plat)}` : ''}</span>`;
  }
  return `<li class="jp-sw ${t.arrW <= now ? 'done' : ''}"><div class="jp-sw-acts">
      <button type="button" data-sw-alert="${i}" aria-pressed="${alerts}">${BELL}<span>${alerts ? 'Turn off' : 'Notify me'}</span></button>
      <button type="button" data-sw-unsave="${i}">${BOOKMARK_X}<span>Remove</span></button>
    </div><button class="jp-trip sv-card" data-trip="${i}">
      ${status || plat || alerts ? `<span class="sv-top">${status ? `<span class="sv-status ${on ? 'now' : t.arrW <= now ? 'end' : ''}">${status}</span>` : '<span></span>'}<span class="sv-icons">${alerts ? `<i class="jp-bell" title="Notifications on">${BELL}</i>` : ''}${plat ? `<span class="lx-pl">Pl. ${esc(plat)}</span>` : ''}</span></span>` : ''}
      <span class="sv-ends"><span><b>${fmtWall(t.depW)}</b><small>${esc(name(first.from))}</small></span><span class="sv-mid"><i>${durMid(t.arrW - t.depW)}</i><small>${changesText(t.legs.length - 1)}</small></span><span><b>${fmtWall(t.arrW)}</b><small>${esc(name(t.legs.at(-1).to))}</small></span></span>
      ${bars ? `<span class="jd-bars sv-bars">${bars}</span>` : ''}
      ${nowLine}
    </button></li>`;
}
function tripsHtml() {
  const trips = savedTrips();
  const now = wallNow();
  return `
    <header class="db-head sv-head"><div class="db-titles"><h2>Saved</h2></div></header>
    ${trips.length ? savedGroups(trips, now) : `<div class="sv-none"><i>${MARK_I}</i><b>No saved journeys yet</b><p>Open a journey and tap Save journey. It shows here, ready to follow on the day.</p><a href="#route">Plan a journey</a></div>`}
    ${route.undoTrip ? '<div class="jp-undo" role="status"><span>Journey removed</span><button type="button" data-act="undo-unsave">Undo</button></div>' : ''}`;
}

const BOOKMARK_X = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 3h12v18l-6-4.5L6 21z"/><path d="M9.5 8.5l5 5M14.5 8.5l-5 5"/></svg>';
/** Notifications for a saved journey on or off (asks the browser first; the app sends them itself). */
async function toggleAlerts(key) {
  const all = storage.get('trakz.tripAlerts', {});
  if (all[key]) { delete all[key]; storage.set('trakz.tripAlerts', all); render(); syncPush(); return; }
  if (!NATIVE) {
    if (!('Notification' in window)) { emit('toast', "This browser can't show notifications"); return; }
    const ok = Notification.permission === 'granted' || (await Notification.requestPermission()) === 'granted';
    if (!ok) { emit('toast', 'Notifications are blocked for this site in your browser settings'); return; }
  }
  all[key] = true;
  storage.set('trakz.tripAlerts', all);
  render();
  watchTrips();
  syncPush();
}
/** Saved journeys: swipe one right to show its actions (notifications, remove); tap or swipe back to close. */
function wireSwipes(el) {
  const W = 184;
  const close = (except) => el.querySelectorAll('.jp-sw.open').forEach((li) => { if (li !== except) { li.classList.remove('open'); li.querySelector('.jp-trip').style.transform = ''; } });
  el.querySelectorAll('.jp-sw').forEach((li) => {
    const row = li.querySelector('.jp-trip');
    let x0 = 0, y0 = 0, dx = 0, drag = false, moved = false, base = 0;
    row.addEventListener('pointerdown', (e) => { x0 = e.clientX; y0 = e.clientY; dx = 0; drag = true; moved = false; base = li.classList.contains('open') ? W : 0; });
    row.addEventListener('pointermove', (e) => {
      if (!drag) return;
      const mx = e.clientX - x0, my = e.clientY - y0;
      if (!moved && Math.abs(mx) > 10 && Math.abs(mx) > Math.abs(my) * 1.5) { moved = true; row.setPointerCapture?.(e.pointerId); row.style.transition = 'none'; close(li); }
      if (!moved) { if (Math.abs(my) > 10) drag = false; return; }
      dx = mx;
      row.style.transform = `translateX(${Math.max(0, Math.min(W + 24, base + dx))}px)`;
    });
    const end = () => {
      if (!drag) return;
      drag = false;
      row.style.transition = '';
      if (!moved) return;
      const open = base + dx > W / 2;
      li.classList.toggle('open', open);
      row.style.transform = open ? `translateX(${W}px)` : '';
    };
    row.addEventListener('pointerup', end);
    row.addEventListener('pointercancel', end);
    // A swipe isn't a tap; a tap on an open row closes it
    row.addEventListener('click', (e) => {
      if (moved || li.classList.contains('open')) { e.stopImmediatePropagation(); e.preventDefault(); if (!moved) { li.classList.remove('open'); row.style.transform = ''; } moved = false; }
    }, true);
  });
  el.querySelectorAll('[data-sw-alert]').forEach((b) => (b.onclick = () => { const t = savedTrips()[Number(b.dataset.swAlert)]; if (t) toggleAlerts(t.key); }));
  el.querySelectorAll('[data-sw-unsave]').forEach((b) => (b.onclick = () => {
    const all = storage.get('trakz.trips', []);
    const t = savedTrips()[Number(b.dataset.swUnsave)];
    if (!t) return;
    route.undoTrip = all.find((x) => x.key === t.key) || null;
    storage.set('trakz.trips', all.filter((x) => x.key !== t.key));
    clearTimeout(wireSwipes.undoTimer);
    wireSwipes.undoTimer = setTimeout(() => { route.undoTrip = null; if (route.page === 'trips' && !route.detail) render(); }, 6000);
    render();
    syncPush();
    syncWatch();
  }));
  el.querySelector('[data-act="undo-unsave"]')?.addEventListener('click', () => {
    if (route.undoTrip) storage.set('trakz.trips', [...storage.get('trakz.trips', []), route.undoTrip].slice(-20));
    route.undoTrip = null;
    render();
    syncPush();
    syncWatch();
  });
}
const GEAR_I = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/></svg>';
/** Settings: light or dark, the watch link and app updates. */
function settingsHtml() {
  const mode = currentMode();
  return `
    <header class="db-head sv-head"><div class="db-titles"><h2>Settings</h2></div></header>
    ${profileHtml()}
    <div class="jp-watch"><b>Appearance</b><span>Auto follows your phone's light or dark setting.</span>
      <div class="st-modes" role="radiogroup" aria-label="Appearance">${LOOKS.map(([m, label]) => `<button type="button" role="radio" aria-checked="${mode === m}" data-mode-pick="${m}">${label}</button>`).join('')}</div></div>
    ${NATIVE ? '' : `<div class="jp-watch"><b>Animations</b><span>Auto follows your device: gentle fades if it asks for less movement.</span>
      <div class="st-modes" role="radiogroup" aria-label="Animations">${[['auto', 'Auto'], ['on', 'On'], ['off', 'Off']].map(([v, label]) => `<button type="button" role="radio" aria-checked="${storage.get('trakz.motion', 'auto') === v}" data-motion-pick="${v}">${label}</button>`).join('')}</div></div>`}
    <div class="jp-watch">${storage.get('trakz.watchToken', null)
    ? '<b>Shown on your watch</b><span>Your saved journeys are sent to the Trakz watch app.</span><button type="button" class="bd-btn" data-act="watch-off">Unlink watch</button>'
    : '<b>On your watch</b><span>See these journeys in the Trakz app for Wear OS.</span><button type="button" class="bd-btn" data-act="watch-link">Link a watch</button><a class="jp-watch-get" href="https://trakz-app.pages.dev/#watch">Get the watch app</a>'}
    <p class="jp-watch-code" hidden></p></div>
    ${NATIVE && typeof NATIVE.checkUpdate === 'function' ? '<div class="jp-watch"><b>App updates</b><span>Trakz looks for a new build each time you open it.</span><button type="button" class="bd-btn" data-act="app-update">Check for updates</button></div>' : ''}
    <h3 class="xs-h">Experimental<small>Still being tested, so these can be wrong.</small></h3>
    <section class="xs">
    <div class="jp-watch"><b>Headcodes</b><span>The code each train runs under, like 1T22, beside its operator and in its title.</span>
      <div class="st-modes" role="radiogroup" aria-label="Headcodes">${[[false, 'Off'], [true, 'On']].map(([v, label]) => `<button type="button" role="radio" aria-checked="${codesOn() === v}" data-codes-pick="${v}">${label}</button>`).join('')}</div></div>
    <div class="jp-watch"><b>Where to alight</b><span>Which side the doors open, and whether the way out is at the front, middle or rear of the train, at the stop you get off. Shown on its own card in a journey, at most stations. Worked out from OpenStreetMap, so it can be wrong: check the signs.</span>
      <div class="st-modes" role="radiogroup" aria-label="Where to alight">${[[false, 'Off'], [true, 'On']].map(([v, label]) => `<button type="button" role="radio" aria-checked="${exitOn() === v}" data-exit-pick="${v}">${label}</button>`).join('')}</div></div>
    <div class="jp-watch"><b>Highlight the rail network</b><span>Every railway line picked out on the maps, so it's clear where the tracks go.</span>
      <div class="st-modes" role="radiogroup" aria-label="Highlight the rail network">${[[false, 'Off'], [true, 'On']].map(([v, label]) => `<button type="button" role="radio" aria-checked="${railNetOn() === v}" data-railnet-pick="${v}">${label}</button>`).join('')}</div></div>
    <div class="jp-watch"><b>Delay Repay</b><span>On a saved journey arriving late, a button to the train company's Delay Repay page with what it pays for the delay. Check the claim on their site.</span>
      <div class="st-modes" role="radiogroup" aria-label="Delay Repay">${[[false, 'Off'], [true, 'On']].map(([v, label]) => `<button type="button" role="radio" aria-checked="${repayOn() === v}" data-repay-pick="${v}">${label}</button>`).join('')}</div></div>
    </section>
    <div class="jp-watch"><b>About</b><span><a href="/privacy.html">Privacy</a> · <a href="/privacy.html#sources">Data sources</a> · <a href="https://github.com/kieranleyland/trakz-journeys" rel="noopener">Open source on GitHub</a></span></div>`;
}
/** Profile: your journeys, searches and settings on all your devices. */
function profileHtml() {
  const at = lastSynced();
  if (!profileOn()) {
    return `<div class="jp-watch pf"><b>Your profile</b><span>Keep your saved journeys, favourites, recent searches and settings the same on your phone, the app and your computer. No email or password: devices join with a code.</span>
      <div class="pf-btns"><button type="button" class="bd-btn" data-act="pf-create">Create a profile</button><button type="button" class="bd-btn" data-act="pf-join">I have a code</button></div>
      <form class="pf-join" hidden><label>Code from your other device<input inputmode="numeric" autocomplete="one-time-code" maxlength="7" placeholder="123 456" required></label><button type="submit" class="bd-btn">Join</button></form>
      <p class="pf-note" role="status"></p></div>`;
  }
  return `<div class="jp-watch pf"><b>Your profile</b><span>Synced${at ? ` at ${fmtClock(at)}` : ''}. Saved journeys, favourites, recent searches and settings are the same on every device you link.</span>
    <div class="pf-btns"><button type="button" class="bd-btn" data-act="pf-link">Link another device</button><button type="button" class="bd-btn" data-act="pf-sync">Sync now</button></div>
    <p class="jp-watch-code" hidden></p>
    <div class="pf-btns"><button type="button" class="pf-link" data-act="pf-leave">Stop syncing on this device</button><button type="button" class="pf-link bad" data-act="pf-delete">Delete profile</button></div>
    <p class="pf-note" role="status"></p></div>`;
}
const fmtClock = (ms) => new Date(ms).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/London' });
function wireProfile(el) {
  const note = (t) => { const p = el.querySelector('.pf-note'); if (p) p.textContent = t; };
  const act = (name, fn) => el.querySelector(`[data-act="${name}"]`)?.addEventListener('click', async (e) => {
    e.currentTarget.disabled = true;
    try { await fn(e); } catch (err) { note(navigator.onLine ? err.message || 'Something went wrong. Try again.' : "You're offline. Try again when you're connected."); e.currentTarget.disabled = false; }
  });
  act('pf-create', async () => { await createProfile(); render(); });
  act('pf-join', async (e) => { el.querySelector('.pf-join').hidden = false; el.querySelector('.pf-join input').focus(); e.currentTarget.disabled = false; });
  el.querySelector('.pf-join')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const b = e.currentTarget.querySelector('button');
    b.disabled = true;
    try { await joinProfile(e.currentTarget.querySelector('input').value); emit('toast', 'This device is now on your profile'); render(); syncAll(); } catch (err) { note(err.message || 'Something went wrong. Try again.'); b.disabled = false; }
  });
  act('pf-link', async () => {
    const code = await linkCode();
    const p = el.querySelector('.jp-watch-code');
    p.hidden = false;
    p.innerHTML = `On your other device, open Trakz, go to <b>Settings → Your profile → I have a code</b> and enter<strong>${esc(code.slice(0, 3))} ${esc(code.slice(3))}</strong>The code works once, for 10 minutes.`;
  });
  act('pf-sync', async () => { await syncNow(); render(); emit('toast', 'Synced'); });
  act('pf-leave', async () => { leaveProfile(); render(); });
  act('pf-delete', async () => {
    if (!confirm('Delete your profile? Every device keeps what it has now, but they stop syncing.')) { render(); return; }
    await deleteProfile(); render();
  });
}
/** After another device's changes arrive: show them, and pass them on to notifications and the watch. */
function syncAll() { render(); syncPush(); syncNative(); syncWatch(); }
onProfileChange(() => syncAll());
function wireSettings(el) {
  wireWatch(el);
  wireProfile(el);
  el.querySelectorAll('[data-mode-pick]').forEach((b) => (b.onclick = () => { setMode(b.dataset.modePick); render(); }));
  el.querySelectorAll('[data-motion-pick]').forEach((b) => (b.onclick = () => { storage.set('trakz.motion', b.dataset.motionPick); setMotion(); render(); }));
  el.querySelectorAll('[data-codes-pick]').forEach((b) => (b.onclick = () => { storage.set('trakz.headcodes', b.dataset.codesPick === 'true'); render(); }));
  el.querySelectorAll('[data-railnet-pick]').forEach((b) => (b.onclick = () => { storage.set('trakz.railNet', b.dataset.railnetPick === 'true'); render(); }));
  el.querySelectorAll('[data-repay-pick]').forEach((b) => (b.onclick = () => { storage.set('trakz.delayRepay', b.dataset.repayPick === 'true'); render(); }));
  el.querySelectorAll('[data-exit-pick]').forEach((b) => (b.onclick = () => { storage.set('trakz.exitInfo', b.dataset.exitPick === 'true'); render(); syncPush(); syncWatch(); }));
}

/** Your saved journeys, as the watch app shows them (sent when the list changes, and when the app opens). */
async function syncWatch() {
  const token = storage.get('trakz.watchToken', null);
  if (!token) return;
  await loadSides();
  const trips = slimTrips(savedTrips());
  try { await fetch('/api/watch/trips', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token, trips }) }); } catch { /* next time */ }
}
/** Saved journeys with only what the watch and the Android app show and track. */
function slimTrips(list) {
  return list.map((t) => ({
    key: t.key, depW: t.depW, arrW: t.arrW,
    legs: t.legs.map((l) => (l.kind === 'tube'
      ? { kind: 'tube', from: l.from, to: l.to, fromName: name(l.from), toName: name(l.to), line: (l.t?.steps || []).filter((y) => y.kind === 'tube').map((y) => y.name).join(', ') || (l.t?.walk ? 'Walk' : ''), depW: l.depW, arrW: l.arrW }
      : { from: l.from, to: l.to, fromName: name(l.from), toName: name(l.to), hc: l.dep.hc || '', dest: l.dep.dest || '', op: operatorName(l.dep.atoc) || '', depW: l.dep.depW, arrW: l.arr.arrW, plat: l.dep.plat || '', arrPlat: l.arr.plat || '', stay: !!l.stay, doors: doorsAt(l), exits: exitsAt(l) })),
  }));
}
/** Inside the Trakz Journeys Android app: the app follows your journeys and sends the notifications itself. */
const NATIVE = typeof window !== 'undefined' && window.TrakzNative && typeof window.TrakzNative.setTrips === 'function' ? window.TrakzNative : null;
/** Options as a pop-up: always on the website; in the app once it can draw one. */
const POPS = !NATIVE || typeof NATIVE.popups === 'function';
/** Rows in a list can be dragged: on the site, and in an app that draws it. */
const DRAGS = !NATIVE || typeof NATIVE.dragList === 'function';
// App version 95 on: Departures, Arrivals and trains are drawn from this page, and the title shrinks as you scroll
const PAGES = !!NATIVE && (() => { try { return !!NATIVE.boardPages?.(); } catch { return false; } })();
async function syncNative() {
  if (!NATIVE) return;
  await loadSides();
  const on = storage.get('trakz.tripAlerts', {});
  try { NATIVE.setTrips(JSON.stringify({ trips: slimTrips(savedTrips().filter((t) => on[t.key])), minChange: route.opts.minChange || 5 })); } catch { /* old app */ }
}
setTimeout(() => syncNative(), 2_000);
setTimeout(() => syncWatch(), 4_000);

function wireWatch(el) {
  el.querySelector('[data-act="app-update"]')?.addEventListener('click', () => { try { NATIVE.checkUpdate(); } catch { /* old app */ } });
  el.querySelector('[data-act="watch-off"]')?.addEventListener('click', () => { storage.set('trakz.watchToken', null); render(); });
  el.querySelector('[data-act="watch-link"]')?.addEventListener('click', async (e) => {
    const p = el.querySelector('.jp-watch-code');
    e.currentTarget.disabled = true;
    try {
      const r = await fetch('/api/watch/link', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
      const { code, token } = await r.json();
      if (!code || !token) throw new Error('no code');
      storage.set('trakz.watchToken', token);
      await syncWatch();
      p.hidden = false;
      p.innerHTML = `On your watch, open Trakz, tap <b>Link to phone</b> and enter<strong>${esc(code.slice(0, 3))} ${esc(code.slice(3))}</strong>The code works for 10 minutes.`;
    } catch {
      p.hidden = false;
      p.textContent = "Couldn't get a code. Check your connection and try again.";
      e.currentTarget.disabled = false;
    }
  });
}

/** Switch between the search page and My journeys (bottom tab bar). */
/** The journey (or its train) left open for a station's board or another train: Back opens it again where it was. */
let leftOpen = null;
let appBack = false; // the Android app's Back (pageBack)
export function setPage(page) {
  const { page: from, detail, info, infoTab, jmap } = route;
  if (page === 'board' && from !== 'board') leftOpen = detail ? { page: from, detail, info, infoTab, jmap, y: window.scrollY } : null;
  const back = page !== 'board' && from === 'board' && leftOpen?.page === page && (appBack || history.state?.layer) ? leftOpen : null;
  if (page !== 'board') leftOpen = null;
  appBack = false;
  route.page = page;
  route.detail = null;
  route.info = null;
  if (back) Object.assign(route, { detail: back.detail, info: back.info, infoTab: back.infoTab, jmap: back.jmap });
  render();
  window.scrollTo(0, back?.y || 0);
}

function listHtml() {
  const a = state.stationByCrs.get(route.from);
  const b = state.stationByCrs.get(route.to);
  if (!a || !b) return startHtml();
  if (route.from === route.to) return '<p class="jp-empty">From and To are the same station.</p>';
  if (route.loading || route.finding) return '<div class="jp-spin" role="status" aria-label="Finding connections"><span></span></div>';
  if (route.error) return `<p class="jp-empty">Couldn't load the timetable (${esc(route.error)}).</p>`;
  const now = wallNow();
  let day = null;
  let items = '';
  // Every day heading in the list alike: Wed 23 December (with the year only when it isn't this one)
  const dayTitle = (d) => new Date(dateWallMs(d)).toLocaleDateString('en-GB', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'long', ...(d.slice(0, 4) === wallDate(now).slice(0, 4) ? {} : { year: 'numeric' }) });
  const hide = route.opts.fastest ? slower(route.rows.filter(showable)) : new Set();
  // Fewer changes: drop a connection when one with fewer changes leaves around the same time and isn't much later
  if (route.opts.fewer) {
    const ok = route.rows.filter(showable);
    const HALF = 30 * 60_000;
    for (const j of ok) if (ok.some((k) => k.changes < j.changes && Math.abs(k.depW - j.depW) <= HALF && k.arrW <= j.arrW + HALF)) hide.add(j);
  }
  for (const j of hide) if (j.mine) hide.delete(j); // a longer change you asked for
  route.rows.forEach((j, i) => {
    if (!showable(j) || hide.has(j)) return;
    const d = wallDate(j.depW);
    if (d !== day) { if (day !== null) items += `<li class="jp-day">${dayTitle(d)}</li>`; day = d; }
    items += connCard(j, i, now);
  });
  const hidden = [...hide].filter((j) => showable(j)).length;
  const first = route.rows[0] ? wallDate(route.rows[0].depW) : wallDate(route.at ?? wallNow());
  const long = dayTitle(first);
  return `
    <div class="cx-dateline"><span>${long}</span><button type="button" class="cx-btn ${route.at === null && !route.earlier ? 'on' : ''}" data-act="now">Now</button><button type="button" class="cx-btn" data-more="earlier">Earlier</button></div>
    ${route.finding ? '<p class="cx-finding">Looking for connections with changes…</p>' : ''}
    ${(route.opts.fastest || route.opts.fewer) && hidden ? `<p class="cx-fastnote"><span>Showing the ${route.opts.fastest && route.opts.fewer ? 'fastest connections with the fewest changes' : route.opts.fewer ? 'connections with the fewest changes' : 'fastest connections'}: ${hidden} ${hidden === 1 ? 'other is' : 'others are'} hidden.</span><button type="button" data-optdirect="fastest">What does this mean?</button></p>` : ''}
    <ul class="jp-list cx-list">${items || `<li class="jp-empty">${route.finding ? 'No direct trains. Looking for journeys with a change…' : `No connections ${route.mode === 'dep' ? 'leaving' : 'arriving'} in this time range${route.opts.direct ? ' (direct only)' : ''}${opsText() === 'All' ? '' : ` with these train operators: ${esc(opsText())}`}.`}</li>`}</ul>
    <button class="jp-more" data-more="later">Later</button>`;
}

/**
 * "Fastest connections": hide a connection when another one leaves no earlier and arrives no later (it's
 * slower and you'd wait for nothing). One of the hidden ones may stay as the comfort connection: the one
 * with the fewest changes, if that's fewer than every connection that beats it.
 */
function slower(list) {
  const ch = (j) => j.changes ?? j.legs.length - 1;
  const idx = new Map(list.map((j, i) => [j, i]));
  // Same times: the one with fewer changes (or listed first) stands for both (Victoria or Circle line across London)
  const beats = (k, j) => k !== j && k.depW >= j.depW && k.arrW <= j.arrW && viaNoLater(k, j)
    && (k.depW > j.depW || k.arrW < j.arrW || ch(k) < ch(j) || (ch(k) === ch(j) && idx.get(k) < idx.get(j)));
  const hide = new Set(list.filter((j) => list.some((k) => beats(k, j))));
  const comfort = [...hide].filter((j) => list.filter((k) => beats(k, j)).every((k) => ch(j) < ch(k)))
    .sort((p, q) => ch(p) - ch(q) || (p.arrW - p.depW) - (q.arrW - q.depW))[0];
  if (comfort) hide.delete(comfort);
  return hide;
}

/** Saved journeys ("Your journeys"), dropping ones that finished over an hour ago. */
function savedTrips() {
  const now = wallNow();
  const all = storage.get('trakz.trips', []);
  const keep = all.filter((t) => t.arrW > now - H);
  if (keep.length !== all.length) storage.set('trakz.trips', keep);
  return keep.sort((p, q) => p.depW - q.depW);
}
const tripKey = (j) => j.legs.map((l) => (l.kind === 'tube' ? `t:${l.from}>${l.to}@${l.depW}` : `${l.dep.key}>${l.to}`)).join('|');
/** A connection found by "Search for alternatives" (or saved from one). */
const altOf = (j) => !!j.alt || !!(route.alt && route.alt.from === route.from && route.alt.to === route.to && route.rows.includes(j));
const ALT_I = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="10" class="bg"/><path d="M6 10h8M11 7l3 3M18 14h-8M13 17l-3-3"/></svg>';
const plain = (j) => ({
  key: tripKey(j), depW: j.depW, arrW: j.arrW, ...(j.alt ? { alt: true } : {}),
  legs: j.legs.map((l) => (l.kind === 'tube' ? { ...l } : { from: l.from, to: l.to, dep: { ...l.dep }, arr: { ...l.arr }, ...(prevCall(l) ? { prev: prevCall(l) } : {}) })),
});

const cleanStop = (n) => String(n || '').replace(/ (Underground|DLR|Rail|Elizabeth line) Station$/i, '').replace(/ Station$/i, '');
const lineLabel = (x) => (x.line ? (/line$|^DLR$|^dlr$/i.test(x.line) || x.lineId === 'dlr' ? x.line : `${x.line} line`) : x.mode);

// ---------- Connection details (laid out like a travel-planner app) ----------
const isLocal = (l) => l.kind === 'tube' && l.t.local;
const dateLong = (w) => new Date(w).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
const durShort = (ms) => { const m = Math.round(ms / 60_000); return m >= 60 ? `${Math.floor(m / 60)}h ${m % 60}min` : `${m}min`; };
export const ICON = {
  train: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="5" y="3" width="14" height="14" rx="4"/><path d="M5 11h14M9 21l1.5-4M15 21l-1.5-4"/><circle cx="9" cy="14" r=".6"/><circle cx="15" cy="14" r=".6"/></svg>',
  ferry: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 14h16l-2.5 5h-11zM7 14V9h10v5M10 9V6h4v3M2 21c2 1 4 1 5 0 1 1 3 1 5 0 1 1 3 1 5 0 1 1 3 1 5 0"/></svg>',
  bus: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="3" width="16" height="15" rx="3"/><path d="M4 11h16M7 21v-3M17 21v-3"/></svg>',
  tram: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="6" y="6" width="12" height="13" rx="3"/><path d="M6 13h12M9 3h6M12 3v3M9 22l1-3M15 22l-1-3"/></svg>',
  walk: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="13" cy="4" r="2"/><path d="M10 21l2-6 3 3v3M8 12l3-4 3 2 3 1M12 8l-1 5"/></svg>',
  tube: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="7"/><path d="M3 12h18"/></svg>',
  transfer: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 17c2-6 8-9 14-7M15 6l4 4-4 3"/></svg>',
  xcircle: '<svg viewBox="0 0 24 24" aria-hidden="true" class="ico-x"><circle cx="12" cy="12" r="10"/><path d="M8.5 8.5l7 7M15.5 8.5l-7 7"/></svg>',
  okcircle: '<svg viewBox="0 0 24 24" aria-hidden="true" class="ico-ok"><circle cx="12" cy="12" r="10"/><path d="M7.5 12.5l3 3 6-6.5"/></svg>',
  alert: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="10" class="fill"/><path d="M12 7v6M12 16.5v.5" class="ink"/></svg>',
  back: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 12H5M11 5l-7 7 7 7"/></svg>',
  chevL: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 18l-6-6 6-6"/></svg>',
  save: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 3h12v18l-6-5-6 5z"/></svg>',
  map: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 6l6-3 6 3 6-3v15l-6 3-6-3-6 3z"/><path d="M9 3v15M15 6v15"/></svg>',
  share: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="18" cy="5" r="2.5"/><circle cx="6" cy="12" r="2.5"/><circle cx="18" cy="19" r="2.5"/><path d="M8.2 10.8l7.6-4.4M8.2 13.2l7.6 4.4"/></svg>',
  infoI: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7.5v.5"/></svg>',
  info: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="7" width="18" height="10" rx="2"/><path d="M7 17v2M17 17v2M3 12h18"/></svg>',
  pin: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 22s7-7 7-12a7 7 0 0 0-14 0c0 5 7 12 7 12z" class="fill"/><circle cx="12" cy="10" r="2.5" class="ink"/></svg>',
};
/** Scheduled time with the live time under it (green on time, red late). */
function dbTime(w, late, known, x) {
  return `<span class="db-t"><b>${fmtWall(w)}</b>${x ? '' : known ? `<em class="${late >= 1 ? 'late' : 'ok'}">${fmtWall(w + (late || 0) * 60_000)}</em>` : ''}</span>`;
}
function dbStop(crs, time, plat, { changed = false, last = false, first = false, x = false, note = '' } = {}) {
  return `<div class="db-stop ${first ? 'first' : ''} ${last ? 'last' : ''}">
    <div class="db-tc">${time}</div>
    <div class="db-dot" aria-hidden="true">${last ? ICON.pin : '<i></i>'}</div>
    <a class="db-name" href="#board/${esc(String(crs).startsWith('@') ? encodeURIComponent(crs) : crs)}">${esc(name(crs))}<span class="db-chev" aria-hidden="true">›</span>${note ? `<small class="jl-note">${note}</small>` : ''}</a>
    ${plat ? `<span class="db-pl ${changed ? 'changed' : ''}">Pl. ${esc(plat)}</span>` : ''}
    ${x ? `<div class="db-stopnote bad">${ICON.xcircle}<span>Stop cancelled</span></div>` : ''}
  </div>`;
}
// Transitous names trains RAIL, REGIONAL_RAIL, SUBURBAN, HIGHSPEED_RAIL, LONG_DISTANCE, NIGHT_RAIL ...
const TRAIN_MODE = /RAIL|TRAIN|SUBURBAN|HIGHSPEED|LONG_DISTANCE|REGIONAL/i;
const modeIcon = (m) => (/TRAM|SUBWAY|METRO|LIGHT_RAIL/i.test(m) ? ICON.tram : /BUS|COACH/i.test(m) ? ICON.bus : TRAIN_MODE.test(m) ? ICON.train : /WALK|FOOT/i.test(m) || !m ? ICON.walk : ICON.bus);
const modeName = (m) => (/TRAM|LIGHT_RAIL/i.test(m) ? 'Tram' : /SUBWAY|METRO/i.test(m) ? 'Metro' : /BUS/i.test(m) ? 'Bus' : /COACH/i.test(m) ? 'Coach' : /FERRY/i.test(m) ? 'Ferry' : TRAIN_MODE.test(m) ? 'Train' : /WALK|FOOT/i.test(m) || !m ? 'Walk' : m.charAt(0) + m.slice(1).toLowerCase().replace(/_/g, ' '));
const isoWall = (iso) => toWall(Date.parse(iso));

// Tube, bus, tram and walking links, laid out stop by stop like the trains
const TFL_MODE = { tube: 'SUBWAY', dlr: 'TRAM', tram: 'TRAM', bus: 'BUS', coach: 'COACH', overground: 'RAIL', 'elizabeth-line': 'RAIL', 'national-rail': 'RAIL', 'cable-car': 'TRAM', 'river-bus': 'BUS' };
const inkOn = (hex) => {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex || '');
  if (!m) return '#fff';
  const n = parseInt(m[1], 16);
  const y = (0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255;
  return y > 0.6 ? '#111' : '#fff';
};

/** The parts of a link: walks and rides, with times. */
function linkSegs(l) {
  const fromN = name(l.from);
  const toN = name(l.to);
  if (isLocal(l)) {
    const lo = route.local.get(localKey(l));
    const its = lo?.its || [];
    const pick = its.find((it) => isoWall(it.dep) >= l.depW - 60_000) || its[0];
    if (pick) {
      const segs = [];
      for (const x of pick.legs) {
        const f = x.from?.name === 'START' ? fromN : x.from?.name || '';
        const t = x.to?.name === 'END' ? toN : x.to?.name || '';
        if (x.mode === 'WALK') { if (x.dur > 0 || x.m > 0) segs.push({ walk: true, to: t, mins: x.dur, m: x.m, depW: isoWall(x.dep), arrW: isoWall(x.arr) }); continue; }
        const late = x.rt && x.sdep ? Math.round((Date.parse(x.dep) - Date.parse(x.sdep)) / 60_000) : null;
        segs.push({
          mode: x.mode, label: `${modeName(x.mode)}${x.route ? ` ${x.route}` : ''}`, colour: x.colour, head: x.head, op: x.agency, from: f, to: t,
          depW: isoWall(x.sdep || x.dep), late, arrW: isoWall(x.sarr || x.arr), arrLate: x.rt && x.sarr ? Math.round((Date.parse(x.arr) - Date.parse(x.sarr)) / 60_000) : null,
          plat: x.fromTrack, stops: x.stops ?? null, via: (x.via || []).map(([n, at]) => [n, at ? isoWall(at) : null]),
        });
      }
      return { segs, pick, its, lo };
    }
    if (l.t.walk) return { segs: [{ walk: true, to: toN, mins: l.t.mins, m: Math.round(l.t.km * 1300), depW: l.depW, arrW: l.arrW }] };
    return { segs: [{ mode: 'BUS', label: 'Bus or tram', est: true, loading: !lo, from: fromN, to: toN, depW: l.depW, arrW: l.arrW, stops: null, via: [] }], lo };
  }
  const tf = route.tfl.get(tflKey(l));
  if (tf?.j) {
    return { tf, segs: tf.j.legs.map((x) => (x.mode === 'walking'
      ? { walk: true, to: cleanStop(x.to?.name) || toN, mins: x.dur, m: x.m, depW: x.dep, arrW: x.arr }
      : { mode: TFL_MODE[x.mode] || 'SUBWAY', label: shortLine(lineLabel(x) || ''), colour: x.colour, head: x.dirs?.[0] ? cleanStop(x.dirs[0]) : '', op: '', lineId: x.lineId, naptan: x.from?.id || null,
        from: cleanStop(x.from?.name), to: cleanStop(x.to?.name), depW: x.dep, arrW: x.arr, plat: x.from?.plat?.replace(/^Platform\s*/i, '') || '', stops: x.stops, via: (x.via || []).map((n) => [cleanStop(n), null]), notes: x.notes || [] })) };
  }
  // Typical times: the step times leave out getting to the platform and waiting, so split that time
  // between the start and the end of the link
  const slack = Math.max(0, l.t.mins - l.t.steps.reduce((n, x) => n + x.mins, 0)) * 60_000;
  let t = l.depW + Math.round(slack / 120_000) * 60_000;
  return { tf, segs: l.t.steps.map((x) => {
    const at = t;
    t += x.mins * 60_000;
    return x.kind === 'tube'
      ? { mode: 'SUBWAY', label: shortLine(x.name), colour: x.colour, from: x.from, to: x.to, depW: at, arrW: t, stops: x.stops, via: [], typical: true }
      : { walk: true, to: RAIL_TUBE[x.to] ? name(x.to) : x.to, mins: x.mins, depW: at, arrW: t };
  }) };
}

function plainStop(label, time, plat, { last = false, first = false } = {}) {
  return `<div class="db-stop ${first ? 'first' : ''} ${last ? 'last' : ''}">
    <div class="db-tc">${time}</div>
    <div class="db-dot" aria-hidden="true">${last ? ICON.pin : '<i></i>'}</div>
    <span class="db-name">${esc(label)}</span>
    ${plat ? `<span class="db-pl">${/^[A-Z]{1,2}\d?$/i.test(plat) && !/^\d+$/.test(plat) ? 'Stop' : 'Pl.'} ${esc(plat)}</span>` : ''}
  </div>`;
}
const band = (mins, icon, text, cls = '') => `<div class="db-transfer ${cls}"><div class="db-tc">${Math.max(0, Math.round(mins))}min</div><div class="db-dots" aria-hidden="true"></div><div class="db-body"><p class="db-linkhead"><span class="db-ic">${icon}</span>${text}</p></div></div>`;
const walkText = (s) => (s.m ? `${s.m < 1000 ? `${Math.round(s.m / 10) * 10}m` : `${(s.m / 1000).toFixed(1)}km`} by foot (approx. ${Math.max(1, s.mins)}min)` : `Walk to ${esc(s.to)} (approx. ${Math.max(1, s.mins)}min)`);

/** Stops in between, as rows on the timeline: times on the left, a ring on the line, the name. */
/** The live time at a stop on the way, as the feed gives it (one time per stop), or nothing when it has none. */
function liveAt(e, w) {
  if (!e || e.x || w === null || w === undefined) return '';
  if (e.delayed) return ' <em class="late">Delayed</em>';
  if (typeof e.late !== 'number') return '';
  return ` <em class="${e.late >= 1 ? 'late' : 'ok'}">${fmtWall(w + e.late * 60_000)}</em>`;
}
function stopRows(list, colour, xs = [], ents = null) {
  return list.map((x, i) => `<div class="db-istop ${xs[i] ? 'x' : ''}">
      <div class="db-tc">${x.arrW !== null && x.arrW !== undefined ? `<span>${fmtWall(x.arrW)}${liveAt(ents?.get(x.crs), x.arrW)}</span>` : ''}${x.depW !== null && x.depW !== undefined && x.depW !== x.arrW ? `<span>${fmtWall(x.depW)}${x.arrW === null || x.arrW === undefined ? liveAt(ents?.get(x.crs), x.depW) : ''}</span>` : ''}</div>
      <div class="db-iline" aria-hidden="true" style="${colour ? `--lc:${esc(colour)}` : ''}"><i></i></div>
      <div class="db-iname">${esc(x.name)}${!xs[i] && (x.act === 'U' || x.act === 'D') ? `<small class="jl-note">${x.act === 'U' ? 'Service picks up only' : 'Service sets down only'}</small>` : ''}</div>
      ${x.plat ? `<span class="db-ipl">Pl. ${esc(x.plat)}</span>` : '<span></span>'}
      ${xs[i] ? `<div class="db-stopnote bad">${ICON.xcircle}<span>Stop cancelled</span></div>` : ''}
    </div>`).join('');
}

/** TfL's busyness at the Tube station you board at, at the time you board (and live when it's soon). */
function crowdLine(s) {
  const c = s.naptan ? route.crowd.get(s.naptan) : null;
  const at = c && Number.isFinite(s.depW) ? crowdAt(c, s.depW) : null;
  if (!at) return '';
  const soon = at.live !== null && Math.abs(s.depW - wallNow()) < 30 * 60_000;
  const level = crowdLevel(soon ? at.live : at.p);
  return `<p class="db-occ">${occIcons({ level })}<span>${OCC[level]}</span></p>`;
}

function rideHtml(s, key, last) {
  const open = route.stopsOpen.has(key);
  const c = s.colour || null;
  const ink = c ? inkOn(c) : null;
  const status = s.lineId ? route.tflStatus.get(s.lineId) : null;
  const clip = (t) => (t.length > 150 ? `${t.slice(0, 147).replace(/\s+\S*$/, '')}…` : t);
  const msgs = [...(status && status.sev !== 10 ? [`${status.name}: ${status.desc}`] : []), ...(s.notes || []).slice(0, 1)].map(clip);
  const n = s.stops;
  if (document.documentElement.dataset.design === 'lists') {
    // As a train leg in the mockup: badge and title above, one line in the line's colour from stop to stop
    return `<section class="db-leg jl ride-link" data-credit="${s.lineId ? 'tfl' : 'transitous'}" style="${c ? `--tc:${esc(c)};--ti:${ink}` : ''}">
    <div class="jl-head">
      <span class="db-badge jl-badge">${esc(s.label)}</span>
      <div class="jl-titles"><p class="jl-title">${esc(s.lineId ? `${s.label} line` : s.op || modeName(s.mode))}${s.head ? ` to ${esc(s.head)}` : ''}</p></div>
    </div>
    ${msgs.map((m) => `<p class="db-msg static"><span class="db-ic">${ICON.alert}</span><span>${esc(m)}</span></p>`).join('')}
    <div class="jl-list">
    ${plainStop(s.from, dbTime(s.depW, s.late, s.late !== null && s.late !== undefined, false), s.plat, { first: true })}
    <div class="db-ride">
      <div class="db-tc db-dur"></div>
      <div class="db-line" aria-hidden="true"></div>
      <div class="db-body">
        ${n !== null && n !== undefined ? `<button class="db-stops jl-stops" data-stops="${key}" aria-expanded="${open}">${n > 1 ? `${n - 1} stop${n === 2 ? '' : 's'}` : 'No stops'} · ${durMid(s.arrW - s.depW)}<span class="jl-caret ${open ? 'up' : ''}" aria-hidden="true"></span></button>` : ''}
        ${s.est ? `<p class="db-small">${s.loading ? 'Checking local buses and trams…' : 'About'} ${Math.round((s.arrW - s.depW) / 60_000)} min including waiting (estimate)</p>` : ''}
        ${crowdLine(s)}
      </div>
    </div>
    ${open ? `<div class="jl-in">${stopRows((s.via || []).slice(0, Math.max(0, (n || 1) - 1)).map(([nm, at]) => ({ name: nm, arrW: at, depW: null })), c)}</div>` : ''}
    ${plainStop(s.to, dbTime(s.arrW, s.arrLate ?? null, s.arrLate !== null && s.arrLate !== undefined, false), '', { last })}
    </div>
  </section>`;
  }
  return `<section class="db-leg ride-link" data-credit="${s.lineId ? 'tfl' : 'transitous'}">
    ${plainStop(s.from, dbTime(s.depW, s.late, s.late !== null && s.late !== undefined, false), s.plat, { first: true })}
    <div class="db-ride">
      <div class="db-tc db-dur">${durShort(s.arrW - s.depW).replace(' ', '<br>')}</div>
      <div class="db-line" style="${c ? `background:${esc(c)}` : ''}" aria-hidden="true"></div>
      <div class="db-body">
        <span class="db-badge line" style="${c ? `background:${esc(c)};color:${ink}` : ''}">${modeIcon(s.mode)}<i></i><b>${esc(s.label)}</b></span>
        ${s.head ? `<p class="db-to">to ${esc(s.head)}</p>` : ''}
        ${s.op ? `<p class="db-op">${esc(s.op)}</p>` : ''}
        ${s.est ? `<p class="db-small">${s.loading ? 'Checking local buses and trams…' : 'About'} ${Math.round((s.arrW - s.depW) / 60_000)} min including waiting (estimate)</p>` : ''}
        ${msgs.map((m) => `<p class="db-msg static"><span class="db-ic">${ICON.alert}</span><span>${esc(m)}</span></p>`).join('')}
        ${crowdLine(s)}
        ${n !== null && n !== undefined ? `<button class="db-stops" data-stops="${key}" aria-expanded="${open}"><span class="db-caret ${open ? 'up' : ''}" aria-hidden="true"></span>${n > 1 ? `${n - 1} stop${n === 2 ? '' : 's'}` : 'No stops in between'}</button>` : ''}
      </div>
    </div>
    ${open ? `<div class="jl-in">${stopRows((s.via || []).slice(0, Math.max(0, (n || 1) - 1)).map(([nm, at]) => ({ name: nm, arrW: at, depW: null })), c)}</div>` : ''}
    ${plainStop(s.to, dbTime(s.arrW, s.arrLate ?? null, s.arrLate !== null && s.arrLate !== undefined, false), '', { last })}
  </section>`;
}

/** A link between two rail stations, stop by stop: walks as bands, each ride as its own leg. */
function linkLegHtml(j, k) {
  const l = j.legs[k];
  const prev = j.legs[k - 1];
  const next = j.legs[k + 1];
  const { segs } = linkSegs(l);
  const ts = tripState(j);
  // The train before is running late: the walk and the Tube ride after it move later by as much (the Tube runs
  // every few minutes), and the time left for the next train shrinks
  const shift = prev && prev.kind !== 'tube' && !legLive(prev).x ? Math.max(0, Math.round((ts.expArr(k - 1) - prev.arr.arrW) / 60_000)) * 60_000 : 0;
  const nextDep = next ? (next.kind === 'tube' ? next.depW : ts.expDep(k + 1)) : null;
  const out = [];
  if (k === 0 && segs[0]?.walk) out.push(`<section class="db-leg plain">${dbStop(l.from, dbTime(l.depW, 0, false, false), '', { first: true })}</section>`);
  let prevArr = prev ? (prev.kind === 'tube' ? prev.arrW : ts.expArr(k - 1)) : null;
  segs.forEach((s0, i) => {
    const s = shift ? { ...s0, late: Math.round(shift / 60_000) + (s0.late || 0), arrLate: Math.round(shift / 60_000) + (s0.arrLate || 0) } : s0;
    const dep = s.depW + shift;
    const arr = s.arrW + shift;
    const after = segs[i + 1];
    if (s.walk) {
      const until = after ? (after.walk ? arr : after.depW + shift) : (nextDep ?? arr);
      out.push(band(((until ?? arr) - (prevArr ?? dep)) / 60_000 || s.mins, ICON.walk, walkText(s), 'walk'));
      prevArr = arr;
      return;
    }
    if (prevArr !== null && (i === 0 ? prev : !segs[i - 1].walk)) out.push(band((dep - prevArr) / 60_000, ICON.transfer, 'Transfer'));
    out.push(rideHtml(s, `${k}.${i}`, k === j.legs.length - 1 && i === segs.length - 1));
    prevArr = arr;
  });
  // The other way across: a walk beside the Tube, or the Tube beside a walk (each with the walk to and from the platforms)
  const alt = l.t?.alt;
  if (alt) out.push(`<p class="tb-alt">${alt.walk ? ICON.walk : ICON.transfer}<span>${alt.walk ? `Or walk instead: about ${alt.mins} min (${alt.km} km)` : `Or take the Tube instead: ${esc(alt.lines.join(', ') || 'Tube')}, about ${alt.mins} min including getting to the platforms`}</span></p>`);
  const lastSeg = segs.at(-1);
  if (lastSeg && !lastSeg.walk && next) out.push(band((nextDep - (lastSeg.arrW + shift)) / 60_000, ICON.transfer, 'Transfer'));
  if (k === j.legs.length - 1 && lastSeg?.walk) out.push(`<section class="db-leg plain">${dbStop(l.to, dbTime(l.arrW, Math.round(shift / 60_000), !!shift, false), '', { last: true })}</section>`);
  return out.join('');
}

// On-board facilities from the timetable (class, catering and reservation codes in the schedule)
const FAC_ICON = {
  first: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="3"/><path d="M10 8.5l2.5-1.5v10"/></svg>',
  buffet: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 9h11v5a5 5 0 0 1-5 5h-1a5 5 0 0 1-5-5V9zM16 10h1.5a2.5 2.5 0 0 1 0 5H16M8 3c-1 1.2 1 2 0 3.5M11.5 3c-1 1.2 1 2 0 3.5"/></svg>',
  restaurant: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 3v8M5 3v5a2 2 0 0 0 4 0V3M7 11v10M16 21V3c-2 1.5-3 4-3 8h3"/></svg>',
  hot: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 13h16a8 8 0 0 1-16 0zM3 21h18M9 4c-1 1.5 1 2.5 0 4.5M13 4c-1 1.5 1 2.5 0 4.5"/></svg>',
  trolley: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 4h2l2.5 11h10L20 8H7"/><circle cx="9" cy="19" r="1.6"/><circle cx="17" cy="19" r="1.6"/></svg>',
  bike: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="5.5" cy="16.5" r="3.5"/><circle cx="18.5" cy="16.5" r="3.5"/><path d="M5.5 16.5L9 9h6l3.5 7.5M9 9l3.5 7.5L15 9M8 6h3"/></svg>',
};
export function facilities(svc) {
  if (!svc?.am) return [];
  const [cls, cat, res] = svc.am.split('|');
  const out = [];
  if (cls === 'B') out.push(['first', 'First class']);
  if (/[RF]/.test(cat)) out.push(['restaurant', /F/.test(cat) && !/R/.test(cat) ? 'Restaurant for first class' : 'Restaurant']);
  if (/M/.test(cat)) out.push(['restaurant', 'Meal included in first class']);
  if (/C/.test(cat)) out.push(['buffet', 'Buffet (catering carriage)']);
  if (/H/.test(cat)) out.push(['hot', 'Hot food available']);
  if (/T/.test(cat)) out.push(['trolley', 'Trolley service']);
  if (/E/.test(res)) out.push(['bike', 'Bicycles: reservation required']);
  return out.filter(([k, t], i, a) => a.findIndex((x) => x[1] === t) === i);
}
function facilitiesHtml(svc) {
  const f = facilities(svc);
  return f.length ? `<ul class="db-fac" aria-label="On board">${f.map(([k, t]) => `<li title="${esc(t)}">${FAC_ICON[k]}<span>${esc(t)}</span></li>`).join('')}</ul>` : '';
}

// At-seat ordering, on the operator's own site (the same page as the QR code on the seat)
const AT_SEAT = {
  GR: { url: 'https://lnerfoodanddrink.co.uk/en/home', all: true }, // LNER
  AW: { url: 'https://food-and-drink.tfw.wales/en/home', all: false }, // Transport for Wales: trains with catering only
};
function atSeat(l, svc) {
  const op = AT_SEAT[l.dep?.atoc];
  if (!op) return null;
  if (!op.all && !(svc?.am || '').split('|')[1]) return null;
  return op.url;
}

function railHtml(j, k, lv, { onBoard = false } = {}) {
  const l = j.legs[k];
  const open = route.stopsOpen.has(`${k}`);
  const svc = route.svc.get(l.dep.key);
  let stops = [];
  if (svc) {
    const calls = svc.calls.filter((x) => !x.isPass && x.crs);
    const i0 = calls.findIndex((x) => x.crs === l.from && x.depW === l.dep.depW);
    const i1 = calls.findIndex((x, n) => n > i0 && x.crs === l.to);
    if (i0 >= 0 && i1 > i0) stops = calls.slice(i0 + 1, i1);
  }
  // Stops the train won't call at: Darwin's word for each, or all of them when the whole train is cancelled
  // (timetable or TRUST, or Darwin cancels both ends of the leg and lists nothing running between)
  const ents = stopEntries(route.live[liveKey(l)]?.s, l.from);
  const allX = lv.whole || (lv.depX && lv.arrX && !stops.some((c) => ents.get(c.crs) && !ents.get(c.crs).x));
  const midX = stops.map((c) => allX || !!ents.get(c.crs)?.x);
  const bus = l.dep.flags?.includes('B');
  const n = svc ? stops.length : null;
  // Cancelled outright: red. Runs, but not where you need it, or late: amber
  const note = legNote(l, lv);
  const msg = note?.text || '';
  const b = busyOf(l);
  const lastLeg = k === j.legs.length - 1;
  const door = svc && !lv.arrX && !allX ? exitCard(l.to, l.arr.plat, stops.length ? stops[stops.length - 1].crs : l.from) : '';
  const to = destHtml(lv.x || terminates(route.live[liveKey(l)]?.s) ? l.dep.dest : withPartEnds(l, l.dep.dest), lv.x ? null : terminates(route.live[liveKey(l)]?.s));
  // It divides while you're on it: always shown. Else it's under the (i)
  const yours = lv.x ? new Set() : splitsForYou(j, k);
  const split = yours.size ? splitCards(j, k, (at) => yours.has(at)) : '';
  return `<section class="db-leg jl cat-${trainCat(l.dep)}">
    <div class="jl-head">
      <span class="db-badge jl-badge cat-${trainCat(l.dep)}">${esc(svcName(l.dep))}</span>
      <div class="jl-titles"><p class="jl-title">${esc(svcOp(l.dep))}${bus ? ' rail replacement bus' : ''}</p><p class="jl-to" data-splitkey="${esc(l.dep.key)}">to ${split ? to.replace(BD_I, '') : to}</p>${b ? `<p class="jl-sub">${occIcons(b)}<span>${OCC[b.level]}</span></p>` : ''}</div>
    </div>
    <div class="jl-btns"><button class="db-outline jl-info" data-info="${k}"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9.5"/><path d="M12 11v6M12 7.5v.5"/></svg><span>Journey information</span></button>${liveMapOk(j, l, lv) ? `<button class="db-outline jl-info jl-map" data-livemap="${k}">${ICON.map}<span>Live map</span></button>` : ''}</div>
    ${facilitiesHtml(svc)}
    ${split ? `<div class="db-splitpanel">${split}</div>` : splitPanel(j, k)}
    ${(lv.notices || []).filter((n) => n.text !== msg).map((n) => `<button class="db-msg" data-info="${k}"><span class="db-ic">${ICON.alert}</span><span>${esc(n.text)}</span><span class="db-chev">›</span></button>`).join('')}
    ${msg ? `<button class="db-msg x-note ${note.red ? '' : 'warn'}" data-info="${k}"><span class="x-ni" aria-hidden="true">!</span><span>${esc(msg)}</span><span class="db-chev">›</span></button>` : ''}
    <div class="jl-list">
    ${dbStop(l.from, dbTime(l.dep.depW, lv.dep, lv.known, lv.x), lv.plat, { changed: lv.platChanged, first: true, x: lv.depX || allX, note: '<span class="jl-you">Get on here</span>' })}
    <div class="db-ride">
      <div class="db-tc db-dur"></div>
      <div class="db-line ${bus ? 'bus' : ''}" aria-hidden="true"></div>
      <div class="db-body">
        <button class="db-stops jl-stops" data-stops="${k}" aria-expanded="${open}">${n === null ? 'Stops' : n ? `${n} stop${n === 1 ? '' : 's'}` : 'No stops'} · ${durMid(l.arr.arrW - l.dep.depW)}<span class="jl-caret ${open ? 'up' : ''}" aria-hidden="true"></span></button>
        ${open && !svc ? '<p class="db-small">Loading stops…</p>' : ''}
        ${lv.x ? '' : (() => { const p = legPattern(l); return p?.x ? '' : patternHtml(p); })()}
        ${lv.x || split ? '' : lengthHtml(l, svc)}
        ${onBoard && atSeat(l, svc) ? `<a class="db-atseat" href="${atSeat(l, svc)}" target="_blank" rel="noopener">${FAC_ICON.buffet}<span>Order food and drink to your seat</span><span class="db-chev">↗</span></a>` : ''}
      </div>
    </div>
    ${open && svc ? `<div class="jl-in">${stopRows(stops, undefined, midX, ents)}</div>` : ''}
    ${dbStop(l.to, dbTime(l.arr.arrW, lv.arr, lv.arr !== null, false), l.arr.plat, { last: lastLeg, x: lv.arrX || allX, note: `<span class="jl-you">${lastLeg ? 'Your stop' : 'Get off here'}</span>` })}
    </div>
    ${door}
  </section>`;
}

// ---------- Live tracking (saved journeys, from 2 h before leaving until 30 min after arriving) ----------
const inLiveWindow = (j, now = wallNow()) => coreInLiveWindow(j, now);
const isSavedTrip = (j) => savedTrips().some((t) => t.key === tripKey(j));
/**
 * Where a journey stands with the live times: expected times of each leg (only from live data: a leg with no
 * live time keeps its timetable time), changes that can no longer be made, and which step you're on now.
 */
function tripState(j, now = wallNow()) {
  return coreTripState(j, j.legs.map(legLive), now, (crs) => changeTime(crs, changeFloor()));
}

/** Search again from where the journey breaks (or is at risk), to the same destination. */
function findAlternatives(j) {
  const st = tripState(j);
  let p = st.problem >= 0 ? st.problem : [...st.risk][0] ?? 0;
  if (p > 0 && j.legs[p - 1].kind === 'tube') p -= 1; // change across town: start from the station you arrive at
  const from = j.legs[p].from;
  const prevRail = p > 0 ? p - 1 : -1;
  const at = Math.max(wallNow(), prevRail >= 0 ? st.expArr(prevRail) : j.depW);
  route.alt = { from, to: j.legs.at(-1).to, orig: `${name(j.legs[0].from)} – ${name(j.legs.at(-1).to)}, ${fmtWall(j.depW)} – ${fmtWall(j.arrW)}` };
  Object.assign(route, { from, to: j.legs.at(-1).to, via: null, via2: null, showVia: false, at, mode: 'dep', showResults: true, detail: null, info: null, earlier: 0, later: 0, optPage: null });
  if ((location.hash || '').startsWith('#trips')) location.hash = '#route';
  route.page = 'search';
  render();
  window.scrollTo(0, 0);
  search(true);
}

const BELL = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 16V11a6 6 0 0 1 12 0v5l2 2H4zM10 21h4"/></svg>';
const REFRESH = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 11a8 8 0 0 0-14.6-4.5M4 4v4h4M4 13a8 8 0 0 0 14.6 4.5M20 20v-4h-4"/></svg>';
const tripAlertsOn = (key) => !!storage.get('trakz.tripAlerts', {})[key];

// ---------- Notifications for saved journeys (while the app is open or in the background) ----------
let watchBusy = false;
async function notify(id, title, body, key) {
  const opts = { body, tag: `${key}|${id}`, icon: '/icons/icon-192.png', data: { trip: key } };
  try {
    const reg = await navigator.serviceWorker?.getRegistration();
    if (reg) { await reg.showNotification(title, opts); return; }
  } catch { /* fall back */ }
  try { new Notification(title, opts); } catch { /* not supported here */ }
}
/**
 * Closed-app notifications: subscribe this phone for Web Push and send the push server the saved journeys
 * with notifications on (with station names). Sent again whenever that list changes.
 */
async function syncPush() {
  if (NATIVE) { syncNative(); route.pushOn = true; return; }
  try {
    if (!('serviceWorker' in navigator) || !('PushManager' in window) || Notification.permission !== 'granted') return;
    const on = storage.get('trakz.tripAlerts', {});
    await loadSides();
    const trips = savedTrips().filter((t) => on[t.key]).map(withAlight);
    const reg = await navigator.serviceWorker.ready;
    let sub = await reg.pushManager.getSubscription();
    if (!sub && !trips.length) { route.pushOn = false; return; }
    if (!sub) {
      const r = await fetch('/api/push/key');
      if (!r.ok) { route.pushOn = false; return; }
      const key = (await r.json()).key;
      const raw = Uint8Array.from(atob(key.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
      sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: raw });
    }
    const names = {};
    for (const t of trips) for (const l of t.legs) for (const c of [l.from, l.to]) names[c] = name(c);
    const r = await fetch('/api/push/subscribe', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sub: sub.toJSON(), trips, names, minChange: route.opts.minChange }) });
    route.pushOn = r.ok && trips.length > 0;
  } catch { route.pushOn = false; }
}
setTimeout(() => syncPush(), 3_000);

/** Check live times for saved journeys with notifications on, and tell you what changed or what's next. */
async function watchTrips() {
  if (NATIVE) return;
  if (watchBusy || !('Notification' in window) || Notification.permission !== 'granted') return;
  const on = storage.get('trakz.tripAlerts', {});
  const trips = savedTrips().filter((t) => on[t.key] && inLiveWindow(t));
  if (!trips.length) return;
  watchBusy = true;
  try {
    await loadSides();
    const keep = route.rows;
    route.rows = trips.map((t) => ({ ...t, changes: t.legs.length - 1 }));
    await refreshLive().catch(() => {});
    route.rows = keep;
    const sent = storage.get('trakz.tripSent', {});
    for (const k of Object.keys(sent)) if (!trips.some((t) => t.key === k) && !savedTrips().some((t) => t.key === k)) delete sent[k];
    const now = wallNow();
    for (const t of trips) {
      const j = { ...t, changes: t.legs.length - 1 };
      const st = tripState(j, now);
      const done = sent[t.key] || (sent[t.key] = {});
      for (const [id, value, title, body] of tripEvents(withAlight(j), st, now, name)) {
        if (done[id] === value) continue;
        done[id] = value;
        // The push server sends it otherwise, but a push can't reach a phone with no signal (underground): then
        // the app tells you itself from the last live times it had (same tag, so a late push replaces it quietly)
        if (!route.pushOn || !navigator.onLine) notify(id, title, body, t.key);
      }
    }
    storage.set('trakz.tripSent', sent);
  } finally { watchBusy = false; }
  if (route.detail && trips.some((t) => t.key === route.detail)) render();
}
setInterval(() => watchTrips(), 60_000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) watchTrips(); });
// A tapped notification opens its journey
const openTripKey = (key) => {
  if (!key || !savedTrips().some((t) => t.key === key)) return;
  if (!(location.hash || '').startsWith('#trips')) location.hash = '#trips';
  setTimeout(() => { route.detail = key; route.info = null; route.stopsOpen = new Set(); render(); const t = savedTrips().find((x) => x.key === key); if (t) refreshTrip(t); }, 50);
};
navigator.serviceWorker?.addEventListener('message', (e) => openTripKey(e.data?.openTrip));
{ const m = /[?&]trip=([^&]+)/.exec(location.hash); if (m) setTimeout(() => openTripKey(decodeURIComponent(m[1])), 1500); }

/** A journey in a share link: JSON, deflated, base64url. */
async function packJourney(j) {
  const z = new Blob([JSON.stringify(j)]).stream().pipeThrough(new CompressionStream('deflate-raw'));
  const b = new Uint8Array(await new Response(z).arrayBuffer());
  let bin = '';
  for (const x of b) bin += String.fromCharCode(x);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
async function unpackJourney(s) {
  const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/'));
  const z = new Blob([Uint8Array.from(bin, (c) => c.charCodeAt(0))]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return JSON.parse(await new Response(z).text());
}
/** Open a shared journey: shown as found, with live times, ready to save. */
async function openShared() {
  const m = /[?&]j=([A-Za-z0-9_-]+)/.exec(location.hash);
  if (!m) return;
  let j;
  try { j = await unpackJourney(m[1]); } catch { emit('toast', "This journey link couldn't be read"); return; }
  if (!j?.legs?.length) return;
  for (let i = 0; i < 100 && !state.stationByCrs.size; i++) await new Promise((r) => setTimeout(r, 100));
  j.key = tripKey(j);
  history.replaceState(null, '', `#route/${encodeURIComponent(j.legs[0].from)}/${encodeURIComponent(j.legs.at(-1).to)}`);
  Object.assign(route, { page: 'search', from: j.legs[0].from, to: j.legs.at(-1).to, rows: [{ ...j, changes: j.legs.length - 1 }], held: { ...j, changes: j.legs.length - 1 }, detail: j.key, info: null, stopsOpen: new Set() });
  render();
  refreshTrip(j).then(() => loadTfl({ ...j, changes: j.legs.length - 1 })).catch(() => {});
}
if (/^#shared/.test(location.hash)) setTimeout(() => openShared(), 300);
window.addEventListener('hashchange', () => { if (/^#shared/.test(location.hash)) openShared(); });
setTimeout(() => watchTrips(), 5_000);

// A change the live times say you won't make: as a transfer, with a note and a way to find another route
const MISSED_NOTE = `<p class="db-xnote db-missnote"><span class="db-ic">${ICON.alert}</span><span>Connecting train may not be caught</span></p>`;
/** Arriving and leaving from the same platform (the live platform for the next train where there is one). */
// Trains that divide or join on the way (timetable associations): "uid@date" -> [[kind, otherUid, crs, otherEnd]]
//   D divides at crs (other = the part leaving from there), d = that part, J another train joins at crs, j = it joins another
const assocOf = new Map();
async function loadAssoc(dates) {
  await Promise.all(dates.map(async (d) => { const a = await dayAssoc(d); for (const [uid, list] of Object.entries(a || {})) assocOf.set(`${uid}@${d}`, list); }));
}
/** 'divide' or 'join' when leg n is the same train as leg l carried on (no change), else null. */
const stayKind = (l, n) => {
  if (!l?.dep || !n?.dep || l.kind === 'tube' || n.kind === 'tube' || l.to !== n.from) return null;
  const date = String(l.dep.key).split('@')[1];
  const hit = (assocOf.get(l.dep.key) || []).find((row) => (row[0] === 'D' || row[0] === 'j') && partKey(row, date) === n.dep.key && row[2] === l.to);
  return hit ? (hit[0] === 'D' ? 'divide' : 'join') : null;
};
function markStays(j) {
  if (!j.legs || j.legs.length < 2) return j;
  let n = 0;
  const legs = j.legs.map((x, k) => { const s = k ? stayKind(j.legs[k - 1], x) : null; if (s && !x.stay) { n++; return { ...x, stay: s }; } return x; });
  return n ? { ...j, legs, changes: Math.max(0, (j.changes ?? j.legs.length - 1) - n) } : j;
}
/** On through a divide or join: the train out of `from`, then the part (or the train it joins) on to `to`. */
async function throughJourneys(from, to, here, start, end, there) {
  const arrivals = new Map(there.filter((c) => c.arrW !== null && !c.flags?.includes('C')).map((c) => [c.key, c]));
  const want = [];
  for (const dep of here) {
    if (dep.depW === null || dep.depW < start || dep.depW > end || dep.flags?.includes('C')) continue;
    for (const row of assocOf.get(dep.key) || []) {
      const [k, , crs] = row;
      if ((k !== 'D' && k !== 'j') || crs === from || crs === to) continue;
      // The other part may be on the next day's timetable (a sleeper that divides after midnight)
      const arr = arrivals.get(partKey(row, dep.date));
      if (arr) want.push({ dep, arr, crs, stay: k === 'D' ? 'divide' : 'join', days: [...new Set([dep.date, partDate(row, dep.date)])] });
    }
  }
  const atX = new Map();
  for (const w of want) if (!atX.has(`${w.crs}|${w.days}`)) atX.set(`${w.crs}|${w.days}`, stationCalls(w.crs, w.days).catch(() => []));
  const out = [];
  for (const { dep, arr, crs, stay, days } of want) {
    const calls = await atX.get(`${crs}|${days}`);
    const a = calls.find((c) => c.key === dep.key);
    const b = calls.find((c) => c.key === arr.key);
    const aT = a && (a.arrW ?? a.depW);
    const bT = b && (b.depW ?? b.arrW);
    if (!aT || !bT || !(dep.depW < aT && aT <= bT && bT < arr.arrW)) continue;
    out.push(journey([{ from, to: crs, dep, arr: { ...a, arrW: aT } }, { from: crs, to, dep: { ...b, depW: bT }, arr, stay }]));
  }
  return out.map(markStays);
}
/** The other part(s) of a train that divides or joins: their timetables, alongside this one's. */
const loadParts = (svc, date) => Promise.all((svc?.as || []).map((row) => (route.svc.has(partKey(row, date)) ? null
  : service(row[1], partDate(row, date)).then((x) => x && route.svc.set(partKey(row, date), x)).catch(() => {}))));
/**
 * At the station where a train divides or joins: a link to the other part's journey information
 * (opens on that station's board, as that train).
 */
function partLinks(svc, crs, l, partsOnly = false) {
  // partsOnly: just "Part of the train from X until here" (this train is the part); divides and joins have their own cards
  if (partsOnly) svc = svc && { ...svc, as: (svc.as || []).filter(([k]) => k === 'd' || k === 'j') };
  if (!crs) return '';
  const date = String(l.dep.key).split('@')[1];
  return (svc?.as || []).filter(([, , at]) => at === crs).map((row) => {
    const [k, , , end] = row;
    const key = partKey(row, date);
    const other = route.svc.get(key);
    const hc = hcOf(other) ? ` ${esc(other.hc)}` : '';
    const text = k === 'D' ? `Part to ${esc(end)}: train${hc}` : k === 'd' ? `Part of the train from ${esc(end)} until here${hc ? `:${hc}` : ''}`
      : k === 'J' ? `Joined here by the part from ${esc(end)}${hc ? `:${hc}` : ''}` : `Joins the train to ${esc(end)} here${hc ? `:${hc}` : ''}`;
    const mode = k === 'J' ? 'arr' : 'dep';
    if (k === 'D') return `<div class="db-divide">${otherTrainHtml(key, row[1], partDate(row, date), crs, 'Part of the train divides here and goes on as')}</div>`;
    if (k === 'J') return `<div class="db-divide">${otherTrainHtml(key, row[1], partDate(row, date), crs, 'Joined here by', true)}</div>`;
    if (k === 'd') return `<div class="db-divide">${otherTrainHtml(key, row[1], partDate(row, date), crs, 'Until here part of the train', true)}</div>`;
    if (k === 'j') return `<div class="db-divide">${otherTrainHtml(key, row[1], partDate(row, date), crs, 'Joins here and continues as')}</div>`;
    return `<a class="db-stopnote db-partlink" href="#board/${esc(crs)}/${mode}/${encodeURIComponent(key)}"><span class="db-ic">${ICON.train}</span><span>${text}</span><b aria-hidden="true">›</b></a>`;
  }).join('');
}
/**
 * Where a train gets shorter (coaches detached, not forming another passenger train) or longer, after the
 * leg's boarding stop: [{ crs, before, after, keep: Set of units going on | null, front: true|false|null, src }].
 * From the unit allocation (consist feed) first, then Darwin's coach count at each stop, then Greater Anglia's
 * planned formation. A divide with its own timetabled part (svc.as) is shown as a divide instead.
 */
// Which way the track leaves a station towards the next one, from the railway itself (rail.js): stations where trains
// turn back look straight on by map direction alone (Swansea, Gloucester)
const ways = new Map(); // "CRS|CRS" -> [x, y], or null when not known
const waysLoading = new Map();
export async function trackWay(from, to) {
  const p = state.stationByCrs.get(from), q = state.stationByCrs.get(to);
  if (!p?.la || !p?.lo || !q?.la || !q?.lo) return null;
  const path = await railRoute([p.lo, p.la], [q.lo, q.la]).catch(() => null);
  if (!path || path.length < 2) return null;
  const at = path.find((c) => meters(path[0], c) >= 350) || path.at(-1);
  const x = (at[0] - path[0][0]) * Math.cos(p.la * Math.PI / 180), y = at[1] - path[0][1], d = Math.hypot(x, y);
  return d ? [x / d, y / d] : null;
}
function wayOut(from, to) {
  const k = `${from}|${to}`;
  if (!ways.has(k) && !waysLoading.has(k)) waysLoading.set(k, trackWay(from, to).catch(() => null).then((w) => { ways.set(k, w); waysLoading.delete(k); if (!waysLoading.size && route.info !== null) render(); }));
  return ways.get(k) || null;
}
/** Whether this train's own part is the front one where it divides or joins (ldb.js ownEnd). */
const endHere = (kind, svc, other, crs) => (svc ? ownEnd(kind, svc.calls, other?.calls || null, crs, wayOut) : null);
function lengthChanges(l, svc) {
  if (!svc) return [];
  const stops = svc.calls.filter((c) => !c.isPass && c.crs);
  const i0 = stops.findIndex((c) => c.crs === l.from);
  if (i0 < 0) return [];
  const after = stops.slice(i0);
  const divides = new Set((svc.as || []).filter(([k]) => k === 'D' || k === 'J').map(([, , crs]) => crs));
  const out = [];
  const push = (x) => { if (!divides.has(x.crs) && x.before && x.after && x.before !== x.after) out.push(x); };
  // 1. Units, section by section
  const cs = route.consist.get(l.dep.key);
  const segs = cs?.segs || [];
  if (segs.length > 1) {
    const first = segs.indexOf(segFor(cs, l.dep.depW));
    for (let k = Math.max(1, first + 1); k < segs.length; k++) {
      const a = segs[k - 1].u || [];
      const b = segs[k].u || [];
      const at = after.find((c) => c.depW !== null && fmtWall(c.depW) === segs[k].fd) || after.find((c) => c.arrW !== null && fmtWall(c.arrW) === segs[k - 1].td);
      if (!at) continue;
      const cars = (u) => u.reduce((n, x) => n + (x[2] || 0), 0);
      const keep = new Set(b.map((x) => x[0]));
      const kept = a.map((x) => keep.has(x[0]));
      const front = kept.every(Boolean) || !kept.some(Boolean) ? null : kept[0] && !kept.at(-1) ? true : !kept[0] && kept.at(-1) ? false : null;
      (divides.has(at.crs) ? out.push.bind(out) : push)({ crs: at.crs, before: cars(a), after: cars(b), keep, front, src: 'units', units: a, unitsAfter: b, time: segs[k].fd });
    }
    if (out.length) return out;
  }
  // 2. Darwin: coaches at each stop
  const s = route.live[liveKey(l)]?.s;
  const lens = new Map([...(s?.cp || [])].filter((r) => r[0] && r[6]).map((r) => [r[0], Number(r[6])]));
  if (lens.size) {
    let prev = Number(s?.n) || (route.live[liveKey(l)]?.s?.fm || []).length || null;
    for (const c of after.slice(1, -1)) {
      const n = lens.get(c.crs);
      if (!n) continue;
      if (prev && n !== prev) {
        // Darwin gives the length leaving each stop (1W61 to Weymouth: 10 coaches to Pokesdown, 5 from Bournemouth, where it divides)
        push({ crs: c.crs, before: prev, after: n, keep: null, front: n < prev ? endHere('D', svc, null, c.crs) : null, src: 'live' });
      }
      prev = n;
    }
    if (out.length) return out;
  }
  // 3. Greater Anglia's plan
  if (l.dep.atoc === 'LE') {
    const date = String(l.dep.key).split('@')[1];
    let prev = null;
    for (const c of after) {
      if (c.depW === null) continue;
      const g = gaPlanned(l.dep.hc, date, c.crs, c.depW);
      const n = g ? g.units.reduce((a, [, cars]) => a + cars.length, 0) : null;
      // The change is made at the stop before the first one listed with the new formation (Cambridge, for 1H86 to Ely)
      if (n && prev && n !== prev.n) push({ crs: prev.crs, before: prev.n, after: n, keep: null, front: n < prev.n ? endHere('D', svc, null, prev.crs) : null, src: 'plan' });
      if (n) prev = { crs: c.crs, n };
    }
  }
  return out;
}
/** Another train shown inline (the part that divides off, or the train detached coaches form): its stops from `crs`. */
function otherTrainHtml(key, uid, date, crs, title, upTo = false) {
  const o = route.svc.get(key);
  if (!o) { if (uid && !route.svcWant?.has(key)) { (route.svcWant ??= new Set()).add(key); service(uid, date).then((x) => { if (x) { route.svc.set(key, x); render(); } }).catch(() => {}); } return `<div class="db-other">${title ? `<p class="db-other-h">${title}</p>` : ''}<a class="db-other-open" href="#board/${esc(crs)}/dep/${encodeURIComponent(key)}">View section</a></div>`; }
  const calls = (o.calls || []).filter((c) => !c.isPass && c.crs);
  const at = calls.findIndex((c) => c.crs === crs);
  const rest = upTo ? calls.slice(0, at < 0 ? calls.length : at + 1) : calls.slice(at < 0 ? 0 : at);
  return `<div class="db-other">${title ? `<p class="db-other-h">${title}${hcOf(o) ? ` · <b>${esc(o.hc)}</b>` : ''}${upTo ? (rest[0] ? ` from <b>${esc(rest[0].name)}</b>` : '') : rest.at(-1) ? ` to <b>${esc(rest.at(-1).name)}</b>` : ''}</p>` : ''}
    <a class="db-other-open" href="#board/${esc(upTo ? rest[0]?.crs || crs : crs)}/dep/${encodeURIComponent(key)}">View section</a></div>`;
}
/**
 * Where the train divides (from the unit allocation): the coaches front to rear, the ones going on solid and the
 * ones left behind dashed, and the train the detached units work next (the allocation feed's latest train for them).
 */
function splitStrip(l, svc, x) {
  const end = svc?.calls?.filter((c) => !c.isPass).at(-1)?.name || l.dep.dest;
  const cells = [];
  for (const u of x.units) for (let i = 0; i < (u[2] || 0); i++) cells.push(x.keep.has(u[0]));
  // The train the detached units go on to form
  let next = nextOfDetached(l, x, (k) => loadConsists([k]).then(() => render()).catch(() => {}));
  // A timetabled divide here: where the other part goes, and that train
  const tDate = String(l.dep.key).split('@')[1];
  const part = (svc?.as || []).find(([k, , at]) => k === 'D' && at === x.crs);
  const partTo = part?.[3] || '';
  if (part) next = { key: partKey(part, tDate), uid: part[1], d: partDate(part, tDate) };
  return `<div class="db-divide">${DIVIDE_HEAD}${withSection(trainCut(cells, 'off', (on) => (on ? `to <b>${esc(end)}</b>` : partTo ? `to <b>${esc(partTo)}</b>` : `terminate at <b>${esc(name(x.crs))}</b>`)), next ? otherTrainHtml(next.key, next.uid, next.d, x.crs, '') : '')}
    ${!partTo && next ? thenForms(next) : ''}
  </div>`;
}
/** The train the units that come off at `x` work next that day (the allocation feed), or null. `missing` is told what isn't loaded. */
function nextOfDetached(l, x, missing) {
  for (const u of x.units.filter((v) => !x.keep.has(v[0])).map((v) => v[0])) {
    const k = `unit:${u}`;
    if (!route.consist.has(k)) { missing?.(k); continue; }
    const r = route.consist.get(k);
    const seg = r && r.key !== l.dep.key ? r.segs.find((g) => g.u.some((v) => v[0] === u) && (!x.time || g.fd >= x.time)) : null;
    if (seg && r.d === String(l.dep.key).split('@')[1]) return { key: r.key, hc: r.hc, at: seg.fd, uid: r.uid, d: r.d };
  }
  return null;
}
/** Load what the units coming off this train do next, and that train (its number and destination), before the page is drawn. */
async function loadDetached(l) {
  const svc = route.svc.get(l.dep.key);
  const cuts = svc ? lengthChanges(l, svc).filter((x) => x.units && x.after < x.before) : [];
  const want = [];
  for (const x of cuts) nextOfDetached(l, x, (k) => want.push(k));
  if (want.length) await loadConsists(want);
  await Promise.all(cuts.map((x) => nextOfDetached(l, x)).filter((n) => n?.uid && !route.svc.has(n.key))
    .map((n) => service(n.uid, n.d).then((v) => v && route.svc.set(n.key, v)).catch(() => {})));
}
/** What the carriages that end here work next ("They then form 2H86 to Cambridge North"), from the unit allocation. */
function thenForms(next) {
  const to = route.svc.get(next.key)?.calls?.filter((c) => !c.isPass && c.crs).at(-1)?.name;
  return hcOf(next) || to ? `<p>They then form ${hcOf(next) ? `<b>${esc(next.hc)}</b>` : 'the train'}${to ? ` to <b>${esc(to)}</b>` : ''}.</p>` : '';
}
/** The train gets shorter here (live coach counts): how many go on, and that the rest end here. Which end isn't known. */
function shortenCard(l, svc, x) {
  const end = svc?.calls?.filter((c) => !c.isPass).at(-1)?.name || l.dep.dest;
  return `<div class="db-divide">${DIVIDE_HEAD}${trainCutCounts([[x.after, '', `to <b>${esc(end)}</b>`], [x.before - x.after, 'off', `terminate at <b>${esc(name(x.crs))}</b>`]], x.front)}</div>`;
}
/** Where other units join the train (from the unit allocation): the coaches from here, front to rear, the ones joining marked. */
function joinStrip(l, svc, x) {
  const end = svc?.calls?.filter((c) => !c.isPass).at(-1)?.name || l.dep.dest;
  const had = new Set(x.units.map((u) => u[0]));
  const cells = [];
  for (const u of x.unitsAfter) for (let i = 0; i < (u[2] || 0); i++) cells.push(!had.has(u[0]));
  // A timetabled join here: where the joining part comes from, and that train
  const tDate = String(l.dep.key).split('@')[1];
  const part = (svc?.as || []).find(([k, , at]) => k === 'J' && at === x.crs);
  const from = part?.[3] || '';
  return `<div class="db-divide"><b>Train joins here</b>${withSection(trainCut(cells, 'new', (joins) => (!joins ? 'already on this train' : from ? `join from <b>${esc(from)}</b>` : 'join here'), true), part ? otherTrainHtml(partKey(part, tDate), part[1], partDate(part, tDate), x.crs, '', true) : '')}
    <p class="mute">${x.after} carriages continue to ${esc(end)}.</p>
  </div>`;
}
/** Words for a length change: "Only the front 5 of 10 coaches go beyond Cambridge" / "5 coaches are added at Cambridge". */
function lengthWords(x, end) {
  if (x.after > x.before) return `${x.after - x.before} more coaches are added at ${name(x.crs)}.`;
  const part = x.front === true ? `the front ${x.after}` : x.front === false ? `the rear ${x.after}` : `${x.after}`;
  return `Only ${part} of the ${x.before} coaches go on from ${name(x.crs)} to ${end}.${x.front === null ? ' Make sure you are in the right part: see Coach sequence.' : ''}`;
}
const lengthHtml = (l, svc) => {
  const stops = svc?.calls?.filter((c) => !c.isPass && c.crs) || [];
  const toAt = stops.findIndex((c) => c.crs === l.to);
  return lengthChanges(l, svc)
    // Only where it matters (the rider stays on past the station where it shortens)
    .filter((x) => x.after < x.before && stops.findIndex((c) => c.crs === x.crs) < toAt)
    .map((x) => `<p class="db-msg static db-pat info"><span class="db-ic">${ICON.alert}</span><span>${esc(lengthWords(x, name(l.to)))}</span></p>`).join('');
};
/** Notes for a train that divides or joins (train view). */
/** The banner for a train that divides or gains carriages: just that (the card at the station has the rest). */
function changeHtml(svc, l) {
  const cars = lengthChanges(l, svc);
  const as = (svc?.as || []).map(([k]) => k.toUpperCase());
  return [as.includes('D') || cars.some((x) => x.after < x.before) ? 'Train divides' : '',
    as.includes('J') || cars.some((x) => x.after > x.before) ? 'Train gains carriages' : ''].filter(Boolean).map(greyNote).join('');
}
/**
 * The train itself, front on the left, cut where it divides or joins: numbered carriages, with where each part goes
 * under it. `cells` says for each carriage whether it stays (or, for a join, is new); `mark` is the class of the other
 * part's carriages. The captions are <p>s in a db-fork, which app versions before the drawing show as a fork.
 */
function trainCut(cells, mark, words, marked = false) {
  const runs = [];
  cells.forEach((v, i) => { if (runs.at(-1)?.v === v) runs.at(-1).to = i + 1; else runs.push({ v, from: i + 1, to: i + 1 }); });
  const n = (r) => r.to - r.from + 1;
  return `<div class="db-fork db-cut" style="grid-template-columns:${runs.map((r) => `minmax(90px,${n(r)}fr)`).join(' ')}">
    ${runs.map((r) => `<div class="db-coaches" aria-hidden="true">${Array.from({ length: n(r) }, (_, i) => `<i class="${r.v === marked ? mark : ''}">${r.from + i}</i>`).join('')}</div>`).join('')}
    <div class="db-ends"><span>◀ Front</span><span>Rear</span></div>
    ${runs.map((r) => `<p class="${r.v === marked ? 'part' : ''}">${runs.length === 2 ? `${r === runs[0] ? 'Front' : 'Rear'} ${n(r)}` : n(r) > 1 ? `Carriages ${r.from}\u2060–\u2060${r.to}` : `Carriage ${r.from}`} ${words(r.v)}</p>`).join('')}</div>`;
}
/**
 * The same drawing from the live coach counts alone: how many carriages each part has. `parts`: [carriages,
 * mark, words], this train's own part first; with no count (0) a part is one plain block. `front`: whether its own part is
 * the front one (drawn front on the left), null when that isn't known.
 */
function trainCutCounts(own, front = null) {
  const parts = front === false ? [...own].reverse() : own;
  const end = (i) => (front === null ? '' : i ? 'Rear' : 'Front');
  return `<div class="db-fork db-cut plain" style="grid-template-columns:${parts.map(([n]) => `minmax(90px,${n || 1}fr)`).join(' ')}">
    ${parts.map(([n, mark]) => `<div class="db-coaches" aria-hidden="true">${`<i class="${mark}"></i>`.repeat(n || 1)}</div>`).join('')}
    ${front === null ? '' : '<div class="db-ends"><span>◀ Front</span><span>Rear</span></div>'}
    ${parts.map(([n, mark, words], i) => `<p class="${mark ? 'part' : ''}">${end(i) ? `${end(i)} ${n || 'part'}` : n ? `${n} ${n === 1 ? 'carriage' : 'carriages'}` : 'Part'} ${words}</p>`).join('')}</div>`;
}
/** Live coach counts either side of a stop: [arriving, leaving], when Darwin gives both and lists this train's own stops to `end`. */
function liveCounts(l, crs, end) {
  const s = route.live[liveKey(l)]?.s;
  const cp = s?.cp || [];
  const at = cp.findIndex((r) => r[0] === crs);
  if (at < 0 || cp.at(-1)[0] !== end) return null;
  const before = Number((at ? cp.slice(0, at).findLast((r) => r[6])?.[6] : 0) || s.n) || 0;
  const after = Number(cp[at][6]) || 0;
  return before && after && before !== after ? [before, after] : null;
}
/** The train drawing with the button to the other section right under that section's carriages. */
function withSection(cut, other) {
  const cols = cut.match(/grid-template-columns:([^"]*)"/)?.[1];
  const at = [...cut.matchAll(/<p class="(part)?">/g)].findIndex((m) => m[1]);
  if (!cols || at < 0) return cut + other;
  return cut + other.replace('<div class="db-other">', `<div class="db-other db-under" style="grid-template-columns:${cols}">`).replace('class="db-other-open"', `class="db-other-open" style="grid-column:${at + 1}"`);
}
const DIVIDE_HEAD = '<b class="db-divh">Train divides</b><p class="db-divsub">Train splits</p>';

// Island platforms (two numbers, one platform between the tracks), from OpenStreetMap platform tags
let islands = null, islandsP = null;
const loadIslands = () => (islandsP ??= fetch('/data/islands.json').then((r) => (r.ok ? r.json() : {})).catch(() => ({})).then((x) => { islands = x; }));
const platNo = (p) => String(p || '').trim().toUpperCase();
// Which side the doors open, from OpenStreetMap: each platform's track bearing and the side the platform is on
let sides = null, sidesP = null;
const loadSides = () => (sidesP ??= fetch('/data/sides.json').then((r) => (r.ok ? r.json() : {})).catch(() => ({})).then((x) => { sides = x; }));
/** How a train arriving at crs from prev lines up with the stored platform bearing: 1 along it, -1 against, 0 unclear. */
function along(crs, e, prev) {
  const p = state.stationByCrs.get(prev), q = state.stationByCrs.get(crs);
  if (!e || !p?.la || !q?.la) return 0;
  const r = Math.PI / 180;
  const tb = Math.atan2((q.lo - p.lo) * Math.cos(((p.la + q.la) / 2) * r), q.la - p.la);
  const c = Math.cos(tb - e[0] * r);
  return c >= 0.3 ? 1 : c <= -0.3 ? -1 : 0;
}
/** 'left' or 'right' for a train arriving at crs, platform plat, from prev; '' when unclear, or when they can open either side. */
function doorWord(crs, plat, prev) {
  const e = sides?.[crs]?.[platNo(plat)];
  const a = along(crs, e, prev);
  if (!e || !a || e[1] === 'B') return '';
  return (a > 0) === (e[1] === 'L') ? 'left' : 'right';
}
/** Where the ways off the platform are, for the train: 'front', 'middle and rear' ...; '' when unknown or all along it. */
function exitWord(crs, plat, prev) {
  const e = sides?.[crs]?.[platNo(plat)];
  const a = along(crs, e, prev);
  if (!e?.[2] || !a || e[2].length === 3) return '';
  const name = { S: a > 0 ? 'rear' : 'front', M: 'middle', E: a > 0 ? 'front' : 'rear' };
  const ws = ['front', 'middle', 'rear'].filter((w) => [...e[2]].some((z) => name[z] === w));
  return ws.length > 1 ? `${ws.slice(0, -1).join(', ')} and ${ws.at(-1)}` : ws[0] || '';
}
/** Experimental (Settings): door side and way out, from OpenStreetMap. Off unless turned on. */
const exitOn = () => !!storage.get('trakz.exitInfo', false);
/**
 * Its own card, drawn as the dividing card draws a train: front on the left, the platform on the side the doors open
 * (left of a train heading left is below it), and the part of the train nearest the way out. Only what's known.
 */
function exitCard(crs, plat, prev) {
  if (!exitOn()) return '';
  const d = doorWord(crs, plat, prev), x = exitWord(crs, plat, prev);
  if (!d && !x) return '';
  const pl = `<div class="xt-pl">Platform ${esc(platNo(plat))}</div>`;
  return `<div class="xt"><div class="db-divide"><b class="xt-h"><span>Where to Alight</span><svg viewBox="0 0 24 24" role="img" aria-label="Experimental"><title>Experimental</title><path d="M9 3h6M10 3v6.5L4.8 18a2 2 0 0 0 1.7 3h11a2 2 0 0 0 1.7-3L14 9.5V3M7.5 15h9"/></svg></b>${d ? `<p class="xt-d">Doors open on the <b>${d}</b></p>` : ''}${x ? `<p class="xt-d">Way out at the <b>${x}</b></p>` : ''}
    ${d === 'right' ? pl : ''}<div class="xt-tr" aria-hidden="true">${['front', 'middle', 'rear'].map((w) => `<i class="${x.includes(w) ? 'on' : ''}">${x.includes(w) ? w[0].toUpperCase() + w.slice(1) : ''}</i>`).join('')}</div>${d === 'left' ? pl : ''}
    <div class="db-ends"><span>◀ Front</span><span>Rear</span></div>
    </div></div>`;
}
/** The station a train calls at just before l.to (from its calling pattern), if we have it. */
function prevCall(l) {
  if (l.prev) return l.prev;
  const svc = l.dep && route.svc.get(l.dep.key);
  if (!svc) return '';
  const calls = svc.calls.filter((x) => !x.isPass && x.crs);
  const i0 = calls.findIndex((x) => x.crs === l.from && x.depW === l.dep.depW);
  const i1 = calls.findIndex((x, n) => n > i0 && x.crs === l.to);
  return i0 >= 0 && i1 > i0 ? calls[i1 - 1].crs : '';
}
/** Door side for every platform at the stop you get off, so the app can follow a platform change. */
function doorsAt(l) {
  if (!exitOn()) return {};
  const prev = prevCall(l);
  const out = {};
  if (prev) for (const p of Object.keys(sides?.[l.to] || {})) { const w = doorWord(l.to, p, prev); if (w) out[p] = w; }
  return out;
}
function exitsAt(l) {
  if (!exitOn()) return {};
  const prev = prevCall(l);
  const out = {};
  if (prev) for (const p of Object.keys(sides?.[l.to] || {})) { const w = exitWord(l.to, p, prev); if (w) out[p] = w; }
  return out;
}
/** A saved journey with Where to Alight for each train's arrival platform, for its notifications (when turned on in Settings). */
const withAlight = (t) => (!exitOn() ? t : { ...t, legs: t.legs.map((l) => {
  const prev = l.kind === 'tube' ? '' : prevCall(l);
  const alight = prev ? alightText(doorWord(l.to, l.arr.plat, prev), exitWord(l.to, l.arr.plat, prev)) : '';
  return alight ? { ...l, alight } : l;
}) });
const samePlat = (l, next, nlv) => {
  const a = platNo(l.arr?.plat);
  const d = platNo(nlv?.plat || next.dep?.plat);
  if (!a || !d || l.to !== next.from) return false;
  if (a === d) return true;
  // 4A and 4B: two ends of one platform
  const na = a.match(/^\d+/)?.[0], nd = d.match(/^\d+/)?.[0];
  if (na && na === nd && /^\d+[A-Z]?$/.test(a) && /^\d+[A-Z]?$/.test(d)) return true;
  const g = islands?.[l.to];
  const has = (x, p, n) => x.includes(p) || (!!n && x.some((y) => y.match(/^\d+/)?.[0] === n));
  return !!g && g.some((x) => has(x, a, na) && has(x, d, nd));
};
const FIND_ALT = '<button type="button" class="db-outline db-moretime" data-act="alts">Find alternative</button>';

function detailHtml(j) {
  const saved = savedTrips().some((t) => t.key === tripKey(j));
  const lives = j.legs.map(legLive);
  const now = wallNow();
  const live = saved && inLiveWindow(j, now);
  const ts = tripState(j, now);
  const parts = [];
  const alerts = [];
  const order = [];
  const step = (id, html) => { order.push(id); parts.push(live ? `<div class="lt-step" data-step="${id}">${html}</div>` : html); };
  j.legs.forEach((l, k) => {
    const lv = lives[k];
    if (l.kind === 'tube') {
      step(`${k}`, linkLegHtml(j, k));
      // Between two trains: more time for the change across town too
      const prev = j.legs[k - 1];
      const next = j.legs[k + 1];
      if (ts.missed.has(k + 1)) parts.push(`<div class="db-transfer risk"><div class="db-tc"></div><div class="db-dots" aria-hidden="true"></div><div class="db-body">${MISSED_NOTE}${FIND_ALT}</div></div>`);
      if (prev && next && prev.kind !== 'tube' && next.kind !== 'tube') parts.push(`<div class="db-transfer db-morelink"><div class="db-tc"></div><div class="db-dots" aria-hidden="true"></div><div class="db-body"><button type="button" class="db-outline db-moretime" data-moretime="${k - 1}" data-moreout="${k + 1}">Increase transfer time</button></div></div>`);
      return;
    }
    else if (lv.platChanged) alerts.push(`${hcOf(l.dep) || 'Your train'} departs ${name(l.from)} from platform ${lv.plat}.`);
    step(`${k}`, railHtml(j, k, lv, { onBoard: live && now >= ts.expDep(k) && now < ts.expArr(k) && !lv.x }));
    const next = j.legs[k + 1];
    if (next && next.kind !== 'tube' && next.stay) {
      step(`w${k}`, `<div class="db-transfer db-stay"><div class="db-tc"></div><div class="db-dots" aria-hidden="true"></div><div class="db-body"><p class="db-linkhead"><span class="db-ic">${ICON.train}</span>Stay on the train</p><p class="db-samepl">${next.stay === 'divide' ? `The train divides here: be in the part for ${esc(next.dep.dest)}` : `It joins the train to ${esc(next.dep.dest)} here`}</p></div></div>`);
    } else if (next && next.kind !== 'tube') {
      const wait = next.dep.depW - l.arr.arrW;
      const waitNow = lv.x || lives[k + 1].x ? wait : ts.expDep(k + 1) - ts.expArr(k); // with live times
      const missed = ts.missed.has(k + 1);
      const risk = missed || ts.risk.has(k + 1);
      if (risk && !missed) alerts.push(`Change at ${name(l.to)} at risk: ${ts.expDep(k + 1) - ts.expArr(k) < 60_000 ? 'under a minute' : `${Math.round((ts.expDep(k + 1) - ts.expArr(k)) / 60_000)} min`} to change.`);
      const night = wait >= 5 * H && wallDate(next.dep.depW - 3 * H) !== wallDate(l.arr.arrW - 3 * H); // spans the night (an arrival after midnight counts)
      step(`w${k}`, `<div class="db-transfer ${risk ? 'risk' : ''}"><div class="db-tc ${waitNow !== wait ? 'late' : ''}">${durShort(Math.max(0, waitNow))}</div><div class="db-dots" aria-hidden="true"></div><div class="db-body"><p class="db-linkhead"><span class="db-ic">${ICON.transfer}</span>${missed ? 'Change' : night ? `<b>Overnight stop in ${esc(name(l.to))}</b>` : `Change · <b class="${risk || waitNow < wait ? 'late' : ''}">${durMid(Math.max(0, waitNow))}</b>${risk ? ' · at risk' : ''}`}</p>${!missed && waitNow !== wait ? `<p class="db-samepl">Planned ${durShort(wait)}, now ${durShort(Math.max(0, waitNow))} with live times</p>` : ''}${missed ? MISSED_NOTE : samePlat(l, next, lives[k + 1]) ? `<p class="db-samepl">Stay on platform ${esc(lives[k + 1].plat || l.arr.plat || '')}</p>`.replace('platform </p>', 'the same platform</p>') : ''}${night ? '<p class="db-occwhy">No trains on tonight: this continues with the first suitable train in the morning. You need somewhere to stay.</p>' : ''}${missed ? FIND_ALT : `<button type="button" class="db-outline db-moretime" data-moretime="${k}">Increase transfer time</button>`}</div></div>`);
    }
  });
  const track = j.legs.find((l) => l.dep?.uid);
  const updated = route.liveAt ? (now - route.liveAt < 90_000 ? 'Updated now' : `Updated ${fmtWall(route.liveAt)}`) : 'Timetable';
  const html = `
    <div class="jd-stick"><header class="db-head jd-head">
      <div class="jd-titles"><span class="jd-date">${new Date(dateWallMs(wallDate(j.depW))).toLocaleDateString('en-GB', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'long' }).replace(',', '')} · ${updated}</span><h2>${esc(name(j.legs[0].from))} to ${esc(name(j.legs.at(-1).to))}</h2><span class="jd-sum">${fmtWall(j.depW)} – ${fmtWall(j.arrW)} · ${durMid(j.arrW - j.depW)} · ${j.changes === 0 ? 'Direct' : `${j.changes} change${j.changes === 1 ? '' : 's'}`}</span></div>
      ${track ? `<button class="jd-map narrow-only" data-act="jmap" aria-label="Show on map">${ICON.map}</button>` : ''}
    </header>
    <div class="db-sub jd-over ${j.legs.length < 2 ? 'one' : ''}">${summaryHtml(j, lives)}${overviewHtml(j)}</div>
    ${live ? `<div class="lt-bar"><button type="button" class="lt-btn" data-act="lt-refresh" aria-label="Refresh live times">${REFRESH}</button><span><b>Live tracking</b><small>${route.liveAt ? `Updated ${fmtWall(route.liveAt)}` : 'Timetable times'}</small></span>
      <button type="button" class="lt-btn lt-bell ${tripAlertsOn(tripKey(j)) ? 'on' : ''}" data-act="lt-alerts" aria-pressed="${tripAlertsOn(tripKey(j))}">${BELL}<span>${tripAlertsOn(tripKey(j)) ? 'Notifications on' : 'Notify me'}</span></button></div></div>
      ${ts.broken ? '' : ts.risk.size ? '<p class="lt-banner warn">A change on this journey is at risk.</p>' : ts.step === 'end' ? '<p class="lt-banner">You have arrived.</p>' : ts.lives.some((x) => x.known) ? '<p class="lt-banner ok">Your connections are on track.</p>' : '<p class="lt-banner">No live times yet: showing the timetable.</p>'}` : '</div>'}
    ${lives.some((x) => x.x) || ts.missed.size ? xNote('Trip is not possible', 'jd-note') : ''}
    ${alerts.length ? `<div class="db-alert"><span class="db-ic">${ICON.alert}</span><div>${alerts.map((x) => `<p>${esc(x)}</p>`).join('')}</div></div>` : ''}
    ${tightAt(j) ? `<div class="conn-tight db-tightband"><span class="db-ic" aria-hidden="true">!</span><span>${esc(tightText(tightAt(j)))}. National Rail allows ${Math.round(changeTime(tightAt(j).at, 0, null, null, true) / 60_000)} min here.</span></div>` : ''}
    ${altOf(j) ? `<div class="db-altband"><span class="db-altic">${ALT_I}</span><span>Alternative connection</span><button type="button" class="db-help" data-act="althelp" aria-expanded="${!!route.altHelp}" aria-label="What is an alternative connection?">?</button></div>
      ${route.altHelp ? '<div class="db-altpop" role="note">This connection replaces one that no longer works because of a delay or cancellation. It is based on how trains are running today, so it can change at short notice.</div>' : ''}` : ''}
    <div class="db-legs ${live ? 'lt-legs' : ''}">${live ? (() => { const at = order.indexOf(ts.step); return parts.map((h) => { const id = /data-step="([^"]+)"/.exec(h)?.[1]; if (!id) return h; const i = order.indexOf(id); const cls = ts.step === 'end' || (at >= 0 && i < at) ? 'past' : i === at ? 'now' : ''; return h.replace('class="lt-step"', `class="lt-step ${cls}"`).replace(/(<div class="lt-step now"[^>]*>)/, '$1<p class="lt-here"><span>You are here</span></p>'); }).join(''); })() : parts.join('')}</div>
    ${repayHtml(j, lives, ts)}
    ${j.arrW < now ? '<p class="db-past">Connection is in the past.</p>' : ''}
    ${live && (ts.broken || ts.risk.size) ? '<div class="lt-altwrap"><button type="button" class="lt-alt" data-act="alts">Search for alternatives</button></div>' : ''}
    <div class="jd-foot"><button type="button" class="jd-save ${saved ? 'on' : ''}" data-act="save" aria-pressed="${saved}">${saved ? 'Saved' : 'Save journey'}</button><button type="button" class="jd-share" data-act="share">Share</button></div>`;
  if (!splitMap() || !track) return html;
  const cut = html.indexOf('<div class="db-sub');
  return `${html.slice(0, cut)}<div class="db-split"><div class="db-main">${html.slice(cut)}</div><aside class="db-side"><div class="db-mapslot" data-map="journey"></div></aside></div>`;
}

/** Delay Repay: how late you get to your destination (live), and what the train company pays for it, from its own terms. */
const repayOn = () => !!storage.get('trakz.delayRepay', false);
const railNetOn = () => storage.get('trakz.railNet', false) === true;
function repayHtml(j, lives, ts) {
  const last = j.legs.at(-1);
  if (!repayOn() || !savedTrips().some((t) => t.key === tripKey(j))) return '';
  const mins = lives.at(-1)?.arr;
  if (last.kind === 'tube' || ts.missed.size || lives.some((x) => x.x) || typeof mins !== 'number' || mins < 15) return '';
  const ops = [...new Set(j.legs.filter((l) => l.kind !== 'tube').map((l) => l.dep.atoc))];
  if (ops.length !== 1) return '';
  const r = delayRepay(ops[0], mins);
  if (!r?.url) return '';
  const op = esc(operatorName(ops[0]) || ops[0]);
  return `<div class="lt-altwrap"><a class="db-outline wide jd-repay" href="${esc(r.url)}" target="_blank" rel="noopener"><span><b>Delay Repay from ${op}</b><small>${mins} min late${r.pays ? ` · ${esc(r.pays)}` : ''}</small></span><span aria-hidden="true">›</span></a></div>`;
}

/** The journey at a glance: each ride as a bar in proportion, the changes between, start time, change stations and end time. */
/** The top of the journey page: when you leave and arrive (with the times now), how long it takes and the changes. */
function summaryHtml(j, lives) {
  const end = (l, at) => {
    if (l.kind === 'tube') return `<b>${fmtWall(at ? l.arrW : l.depW)}</b><em></em>`;
    const lv = lives[at ? j.legs.length - 1 : 0];
    return at ? dbTime(l.arr.arrW, lv.arr, lv.arr !== null, lv.arrX || lv.x) : dbTime(l.dep.depW, lv.dep, lv.known, lv.depX || lv.x);
  };
  const a = j.legs[0], z = j.legs.at(-1);
  return `<div class="jh"><div>${end(a, 0)}<small>${esc(name(a.from))}</small></div><div><i>${durMid(j.arrW - j.depW)}</i><small>${j.changes === 0 ? 'Direct' : `${j.changes} change${j.changes === 1 ? '' : 's'}`}</small></div><div>${end(z, 1)}<small>${esc(name(z.to))}</small></div></div>`;
}
/** "5 stops between · 35 min" beside Get on: the time on board, with the live times when both are known. */
function betweenText(n, l, lv) {
  const late = (v) => (typeof v === 'number' ? v * 60_000 : 0);
  const both = typeof lv.dep === 'number' && typeof lv.arr === 'number';
  const ms = l.arr.arrW - l.dep.depW + (both ? late(lv.arr) - late(lv.dep) : 0);
  return `${n === 0 ? 'Next stop' : `${n} stop${n === 1 ? '' : 's'} between`} · ${durMid(ms)}`;
}
/** A train opened from a station's board, as a journey that can be saved: from that station to where it ends. */
function boardTrip(j) {
  const l = j.legs[0];
  const ok = (c) => state.stationByCrs.has(c);
  if (!l.dep.uid || !l.dep.atoc || l.dep.passW !== undefined && l.dep.passW !== null || !ok(l.from) || !ok(l.to) || l.from === l.to || !Number.isFinite(l.dep.depW) || !Number.isFinite(l.arr.arrW)) return null;
  return { legs: [{ from: l.from, to: l.to, dep: l.dep, arr: l.arr }], depW: l.dep.depW, arrW: l.arr.arrW, changes: 0 };
}
/** Save on a train's page: keeps the journey it belongs to. */
function wireSaveTrain(el, j, again = render) {
  el.querySelector('[data-act="savetrain"]')?.addEventListener('click', () => { if (j) { toggleSaved(j); again(); } });
}
function toggleSaved(j) {
  const all = storage.get('trakz.trips', []);
  const key = tripKey(j);
  storage.set('trakz.trips', all.some((t) => t.key === key) ? all.filter((t) => t.key !== key) : [...all, plain({ ...j, alt: altOf(j) })].slice(-20));
  syncPush();
  syncWatch();
}
function overviewHtml(j) {
  const bars = [];
  const labels = [];
  j.legs.forEach((l, k) => {
    const d = l.kind === 'tube' ? Math.max(1, l.arrW - l.depW) : Math.max(1, l.arr.arrW - l.dep.depW);
    if (l.kind === 'tube') {
      let rides = [];
      try { rides = linkSegs(l).segs.filter((x) => !x.walk); } catch { rides = []; }
      if (!rides.length) bars.push(`<span class="jd-bar line" style="flex-grow:${d}"></span>`);
      rides.forEach((x, i) => {
        if (i) bars.push('<span class="jd-chg" aria-hidden="true"></span>');
        bars.push(`<span class="jd-bar line" style="flex-grow:${Math.max(1, x.arrW - x.depW)};${x.colour ? `background:${esc(x.colour)};color:${inkOn(x.colour)}` : ''}">${esc(x.label || '')}</span>`);
      });
    } else bars.push(`<span class="jd-bar cat-${trainCat(l.dep)}" style="flex-grow:${d}">${svcPill(l.dep)}</span>`);
    const n = j.legs[k + 1];
    if (n) bars.push('<span class="jd-chg" aria-hidden="true"></span>');
  });
  return `<div class="jd-bars">${bars.join('')}</div><div class="jd-lbl"><span>${fmtWall(j.depW)}</span><span class="mid"></span><span>${fmtWall(j.arrW)}</span></div>`;
}

/** The coach sequence as a strip (front on the left) with the unit numbers under it, from the live allocation. */
function coachStrip(l) {
  const cs = route.consist.get(l.dep.key);
  const seg = segFor(cs, l.dep.depW);
  const CARS = { '755/3': 3, '755/4': 4, '756/0': 3, '756/1': 4 };
  const units = (seg?.u || []).filter((u) => !isLoco(u)).map((u) => [u[0], CARS[u[1]] && u[2] > CARS[u[1]] ? CARS[u[1]] : u[2]]).filter((u) => u[1] > 0);
  const cars = units.reduce((a, u) => a + u[1], 0);
  if (!cars) return { html: '', cars: 0 };
  return { cars, html: `<button type="button" class="tp-seq" data-tab="coaches" aria-label="Coach sequence: ${cars} coaches, units ${units.map((u) => u[0]).join(' and ')}. Open the coach sequence">
      <span class="tp-seqh">Coach sequence · front on the left</span>
      <span class="tp-units">${units.map(([no, n]) => `<span class="tp-unit" style="flex:${n}"><span class="tp-cars">${'<i></i>'.repeat(n)}</span><small>Unit ${esc(no)}</small></span>`).join('')}</span>
    </button>` };
}

/** TransPennine Express's plan for a leg's train, looked up by where and when the whole train starts. */
function tpPlanFor(l) {
  const svc = route.svc.get(l.dep.key);
  const o = svc?.calls?.find((c) => !c.isPass && c.depW !== null);
  const date = svc?.date || String(l.dep.key || '').split('@')[1];
  if (!o) return null;
  const at = new Date(o.depW).toISOString().slice(11, 16);
  return l.dep.atoc === 'VT' ? avtPlan(l.dep.hc, o.crs, at, date) : tpPlan(l.dep.hc, o.crs, at, date);
}
/** Seats (and standing room, where published) from TransPennine Express's or Avanti West Coast's planned formation. */
function tpCapacityHtml(p, units) {
  const shape = p.units.every(([, n]) => n)
    ? p.units.map(([c, n]) => `${n}-coach class ${fleetClass(c) || c}`).join(' + ')
    : `${p.cars} coaches: ${p.units.map(([c]) => `class ${fleetClass(c) || c}`).join(' + ')}`;
  const by = p.first === undefined ? 'Avanti West Coast' : 'TransPennine Express';
  const seats = p.first === undefined ? `${p.std} standard class seats`
    : `${p.first + p.std} seats (${p.first} first class, ${p.std} standard) · room for ${p.standing} standing · ${p.total} in total`;
  return `<section class="db-capacity">
      <h3>Capacity <small class="db-small">· planned by ${by}</small></h3>
      <p class="db-small">${units || !p.units.every(([, n]) => n) ? `${esc(shape)} · ` : ''}${seats}</p>
    </section>`;
}

/** Units, seats and standing room from East Midlands Railway's planned formation. */
function emrCapacityHtml(p, live) {
  const shape = p.units.map((c) => `class ${c}`).join(' + ');
  return `<section class="db-capacity">
      <h3>Capacity <small class="db-small">· planned by East Midlands Railway</small></h3>
      <p class="db-small">${live ? '' : `${p.units.length > 1 ? `${p.units.length} units: ` : ''}${esc(shape)} · `}${p.first + p.std} seats (${p.first ? `${p.first} first class, ` : ''}${p.std} standard) · room for ${p.standing} standing · ${p.first + p.std + p.standing} in total</p>
      <p class="db-small">Source: Transport UK East Midlands Limited (EMR Planned Capacity and Formation).</p>
    </section>`;
}

/**
 * Whether an Avanti train runs north end (coach A) first from this stop: true heading away from London (or from
 * Birmingham to Scotland), false heading to London or Birmingham. West of Chester (Holyhead and Wrexham trains
 * reverse there) and where Darwin says the formation is reversed, the other way round. null when unknown.
 */
function avantiNorthFirst(l, sv) {
  const calls = route.svc.get(l.dep.key)?.calls || [];
  if (calls.length < 2) return null;
  const at = calls.findIndex((c) => c.crs === l.from);
  const o = calls[0].crs, d = calls.at(-1).crs;
  const south = d === 'EUS' || (['BHM', 'WVH', 'BHI'].includes(d) && o !== 'EUS');
  let north = !south;
  const ctr = calls.findIndex((c) => c.crs === 'CTR');
  // Past the Chester reversal: after Chester going away from London, before it coming towards London
  if (ctr >= 0 && at >= 0 && ctr !== at && (south ? at < ctr : at > ctr) && ctr !== 0 && ctr !== calls.length - 1) north = !north;
  if (sv?.rf) north = !north;
  return north;
}
/** What the timetable lists on board (first class, catering, bike reservations), and which coach positions aren't published. */
/** Coach sequence: coach-by-coach formation where the operator publishes it, else units and coach count. */
function coachesHtml(l, lv, mine = false) {
  const sv = route.live[liveKey(l)]?.s;
  const fm = sv?.fm || [];
  const cs = route.consist.get(l.dep.key);
  // The section of the train's working the rider boards in (units can change where trains split or join)
  const seg = segFor(cs, l.dep.depW);
  // Passenger cars per unit. Older allocations counted the class 755/756 power pack as a coach.
  const CARS = { '755/3': 3, '755/4': 4, '756/0': 3, '756/1': 4 };
  const allU = (seg?.u || []).map((u) => (CARS[u[1]] && u[2] > CARS[u[1]] ? [u[0], u[1], CARS[u[1]], ...u.slice(3)] : u));
  // Locomotives are drawn on the strip at their end of the train, but aren't coaches (not numbered or counted)
  const locos = allU.filter(isLoco);
  const units = allU.filter((u) => !isLoco(u));
  const locoEnds = { front: locos.find((u) => u === allU[0]), rear: allU.length > 1 ? locos.find((u) => u === allU.at(-1)) : null };
  // Greater Anglia's planned formation: used when there's no live allocation, or the live coach count agrees
  const date = String(l.dep.key || '').split('@')[1];
  const ga = l.dep.atoc === 'LE' ? gaPlanned(l.dep.hc, date, l.from, l.dep.depW) : null;
  const gaCars = ga ? ga.units.reduce((a, [, cars]) => a + cars.length, 0) : 0;
  const usePlan = ga && !units.length && (!(fm.length || sv?.n) || (fm.length || sv?.n) === gaCars);
  if (usePlan) for (const [fleet, cars] of ga.units) units.push(['', fleet, cars.length, cars.reduce((a, c) => a + c[4], 0)]);
  // TransPennine Express's planned formation (by where and when the train starts): the live allocation wins
  const tpp = l.dep.atoc === 'TP' || l.dep.atoc === 'VT' ? tpPlanFor(l) : null;
  const liveTp = units.reduce((a, u) => a + (u[2] || 0), 0) || fm.length || sv?.n || 0;
  const tpOk = tpp && (!liveTp || liveTp === tpp.cars);
  const useTp = tpOk && !units.length && tpp.units.every(([, cars]) => cars);
  if (useTp) for (const [fleet, cars] of tpp.units) units.push(['', fleet, cars]);
  // A train that divides further on: up to the divide, the part that leaves it runs attached (its own allocation)
  const dvRow = (route.svc.get(l.dep.key)?.as || []).find(([k]) => k === 'D');
  let extraCars = 0;
  if (dvRow && units.length && !usePlan && !useTp) {
    const stops = (route.svc.get(l.dep.key)?.calls || []).filter((c) => !c.isPass);
    const iFrom = stops.findIndex((c) => c.crs === l.from);
    const iDiv = stops.findIndex((c, k) => k > iFrom && c.crs === dvRow[2]);
    const oKey = partKey(dvRow, date);
    if (!route.consist.has(oKey) && !consistOff()) loadConsists([oKey]).then(() => render()).catch(() => {});
    const have = new Set(units.map((u) => u[0]));
    const theirs = iFrom >= 0 && iDiv > iFrom ? (route.consist.get(oKey)?.segs?.[0]?.u || []).filter((u) => u[0] && !isLoco(u) && !have.has(u[0])) : [];
    for (const u of theirs) { units.push(u); extraCars += u[2] || 0; }
  }
  const nUnits = units.reduce((a, u) => a + (u[2] || 0), 0);
  // East Midlands Railway's planned units and capacity (their Long Term Plan): no coach count is published, so
  // it's shown as words, and only when the live units (if any) are the same classes
  const emr = l.dep.atoc === 'EM' ? emrPlan(l.dep.hc, l.from, l.dep.depW, date) : null;
  const liveCls = (seg?.u || []).map((u) => String(u[1] || ''));
  const emrOk = emr && (!liveCls.length || (liveCls.length === emr.units.length && liveCls.every((c, i) => c.startsWith(fleetClass(emr.units[i])))));
  const emrNote = emrOk ? emrCapacityHtml(emr, liveCls.length > 0) : '';
  // West Midlands Trains' planned formation (their timetable plan): the live coach count wins where there is one
  const wmt = l.dep.atoc === 'LM' ? wmtPlan(l.dep.hc, l.from, l.dep.depW) : null;
  const liveN0 = fm.length || sv?.n || nUnits || 0;
  // Darwin may count only this train's own part
  const liveN = extraCars && liveN0 === nUnits - extraCars ? nUnits : liveN0;
  const wmtOk = wmt && wmt.cars > 0 && (!liveN || liveN === wmt.cars);
  const n = liveN || (wmtOk ? wmt.cars : 0);
  // Greater Anglia's coach layouts don't say which way round each unit runs: keep only what's the same for a coach
  // and the one at the mirror position in its unit (class, wheelchair spaces, bikes, toilet); the rest is unknown
  const mirror = (cars) => cars.map((c, i) => {
    const m = cars[cars.length - 1 - i];
    return [c[0] === m[0] ? c[0] : '?', (c[1] > 0) === (m[1] > 0) ? c[1] : 0, (c[2] > 0) === (m[2] > 0) ? c[2] : 0, c[3] === m[3] ? c[3] : -1, c[4]];
  });
  const planCars = usePlan ? ga.units.flatMap(([, cars]) => mirror(cars)) : null;
  // Asked and refused (not "nothing published"): say so
  const down = consistDown && !cs ? '<p class="db-small pad">Unit numbers and some coach details are unavailable at the moment.</p>' : '';
  const notes = '';
  const top = `<div class="db-infotop"><p><b>${esc(hcOf(l.dep) ? svcName(l.dep) : svcOp(l.dep))}</b> at stop <b>${esc(name(l.from))}</b></p>
    <div class="db-cohead">${lv.plat ? `<span class="db-pl ${lv.platChanged ? 'changed' : ''}">Pl. ${esc(lv.plat)}</span>` : '<span></span>'}<span class="db-small">${sv?.rf ? 'Reversed formation · ' : ''}Front of train on the left</span></div></div>`;
  if (!n) return `${top}${notes}${emrNote}${down || '<p class="db-small pad">No coach information is published for this train yet. It usually appears about an hour before departure.</p>'}`;
  const coaches = fm.length ? (fm.length < n ? [...fm, ...Array.from({ length: n - fm.length }, (_, i) => [String(fm.length + i + 1), '?', null, null])] : fm) : planCars && planCars.length === n
    ? planCars.map(([c, , , toilet], i) => [String(i + 1), c, null, toilet === 2 ? 'Accessible' : toilet === 1 ? 'Standard' : toilet === 0 ? 'None' : null])
    : Array.from({ length: n }, (_, i) => [String(i + 1), '?', null, null]);
  // The timetable says standard class only: every coach is 2nd class, even where the feed doesn't say
  if ((route.svc.get(l.dep.key)?.am || '').split('|')[0] === 'S') for (const x of coaches) if (x[1] === '?' || !x[1]) x[1] = 'S';
  // Thameslink 700s on services with first class: the front coach is part first, part standard; the rear coach's
  // first class is declassified, and the other coaches are standard
  if (l.dep.atoc === 'TL' && units.length === 1 && fleetClass(units[0][1]) === '700' && coaches.length > 1
    && (route.svc.get(l.dep.key)?.am || '').split('|')[0] === 'B') coaches.forEach((x, i) => { if (x[1] === '?' || !x[1]) x[1] = i === 0 ? 'M' : 'S'; });
  // A coach has a toilet when Darwin names its type, or gives it a working / out-of-order status
  const hasToilet = (toilet, status) => (toilet && !/^(None|Unknown)$/i.test(toilet)) || /^(Not)?InService$/i.test(status || '');
  const clsName = (c) => (c === 'F' ? 'First class' : c === 'M' ? 'First and Standard' : 'Standard class');
  const clsShort = (c) => (c === 'F' ? '1' : c === 'M' ? '1/2' : c === '?' ? '' : '2');
  const loadText = (v) => (v === null || v === undefined ? '' : v >= 80 ? 'Very busy' : v >= 50 ? 'Busy' : v >= 25 ? 'Some seats taken' : 'Quiet');
  const loadCls = (v) => (v >= 80 ? 'late' : v >= 50 ? 'warn' : 'ok');
  // Wheelchair spaces sit by the accessible toilet (Darwin, per coach); bikes and wheelchairs from the
  // operator's seating plan where it publishes one
  // Chiltern's Explorer sets: the class 68 locomotive may be at either end of the allocation
  // With no allocation, a Chiltern train with first class in the timetable is an Explorer (its units are standard only)
  const chExplorer = l.dep.atoc === 'CH' && (locos.some((u) => fleetClass(u[1]) === '68') || units.some((u) => fleetClass(u[1]) === '68') || (!units.length && facilities(route.svc.get(l.dep.key)).some(([k]) => k === 'first')));
  const fleetId = (chExplorer ? '68' : units[0]?.[1]) || (l.dep.atoc === 'VT' ? avantiFleetFor(coaches.length) : '');
  // Avanti sends no coach letters: letter the coaches from the direction of travel (coach A is at the north end)
  const vtOrder = !fm.length && l.dep.atoc === 'VT' ? avantiNorthFirst(l, sv) : null;
  const vtLetters = vtOrder === null ? null : avantiLetters(fleetId, coaches.length);
  if (vtLetters) {
    const front = vtOrder ? vtLetters : [...vtLetters].reverse();
    coaches.forEach((x, i) => { x[0] = front[i]; });
  }
  // Grand Central 180s usually run coach B at the south end: B first going to London, F (or K) first going north.
  // Hull Trains: coach A at the Hull end, so going to London the far (London) end leads. Lumo: coach A at the London end.
  const gcL = fm.length ? [] : l.dep.atoc === 'GC' ? gcLetters(fleetId, coaches.length) : l.dep.atoc === 'HT' ? [...htLetters(coaches.length)].reverse() : l.dep.atoc === 'LD' ? ({ 5: [...'ABCDE'], 6: [...'ABCDEG'] }[coaches.length] || []) : [];
  if (gcL.length) {
    const calls = route.svc.get(l.dep.key)?.calls || [];
    let south = ['KGX', 'EUS'].includes(calls.at(-1)?.crs);
    if (sv?.rf) south = !south;
    const front = south ? gcL : [...gcL].reverse();
    coaches.forEach((x, i) => { x[0] = front[i]; });
  }
  // Features known for a coach from its unit's type (filled once the coaches are grouped by unit)
  const unitExtra = new Map();
  const featsAt = ([num, , , toilet]) => {
    const f = new Set(coachLayout(l.dep.atoc, fleetId, coaches.length, num));
    const pc = planCars && planCars.length === coaches.length ? planCars[Number(num) - 1] : null;
    if (pc?.[1]) f.add('access');
    if (pc?.[2]) f.add('bike');
    if (toilet && /access/i.test(toilet)) f.add('access');
    for (const k of unitExtra.get(num) || []) f.add(k);
    return ['first', 'premium', 'access', 'bike', 'buffet', 'shop', 'atoilet', 'quiet'].filter((k) => f.has(k));
  };
  const car = ([num, c, load, toilet, status], i) => `
    <div class="db-coach ${i === 0 ? 'nose' : ''} ${i === coaches.length - 1 ? 'tail' : ''} ${c === 'F' || c === 'M' || (c === '?' && featsAt([num, c, load, toilet]).includes('first')) ? 'first' : ''}" role="listitem">
      <small>${esc(num || String(i + 1))}</small>
      <span class="db-cword">${c === 'M' ? 'First &amp; Std' : c === 'F' || (c === '?' && featsAt([num, c, load, toilet]).includes('first')) ? 'First' : c === '?' ? '' : 'Standard'}</span>
      <i class="${load !== null && load !== undefined ? loadCls(load) : ''}" style="--v:${load !== null && load !== undefined ? Math.max(6, Math.min(100, load)) : 0}%"${load !== null && load !== undefined ? ` title="${loadText(load)}"` : ''}></i>
      <em class="db-cfeat">${[...featsAt([num, c, load, toilet]), ...(hasToilet(toilet, status) && !/access/i.test(toilet || '') ? ['toilet'] : [])].filter((k) => k !== 'first' && k !== 'premium').map((k) => `<b title="${k === 'toilet' ? 'Toilet' : FEAT_NAME[k]}">${FEAT_ICON[k]}</b>`).join('')}</em>
    </div>`;
  // Group the coaches by unit (front first), with each unit's number underneath
  const order = sv?.rf ? [...units].reverse() : units;
  let at = 0;
  const groups = [];
  for (const u of order) {
    const len = u[2] || 0;
    if (!len || at >= coaches.length) break;
    groups.push({ no: u[0], fleet: u[1], from: at, to: Math.min(coaches.length, at + len) });
    at += len;
  }
  if (at < coaches.length) groups.push({ no: '', from: at, to: coaches.length });
  // A Greater Anglia 755/3 from the live allocation: its middle coach has the wheelchair area and accessible toilet
  if (l.dep.atoc === 'LE' && !usePlan) for (const g of groups) {
    const m = ga755(g.fleet, g.to - g.from)?.middle;
    if (m && g.to - g.from === 3) unitExtra.set(coaches[g.from + 1][0], m);
  }
  // Greater Anglia 720/5s run with coach 1 (wheelchair area and accessible toilet) at the London end and coach 4 (bikes
  // and a toilet) next but one from the country end; only for trains to or from London Liverpool Street
  const gaCalls = (route.svc.get(l.dep.key)?.calls || []).filter((c) => !c.isPass).map((c) => c.crs);
  if (l.dep.atoc === 'LE' && (gaCalls.at(-1) === 'LST' || gaCalls[0] === 'LST')) {
    const toLondon = gaCalls.at(-1) === 'LST';
    for (const g of groups) {
      if (fleetClass(g.fleet) !== '720' || g.to - g.from !== 5) continue;
      const at = (i) => coaches[g.from + (toLondon ? i : 4 - i)];
      const c1 = at(0), c4 = at(3);
      unitExtra.set(c1[0], [...(unitExtra.get(c1[0]) || []), 'access', 'atoilet']);
      unitExtra.set(c4[0], [...(unitExtra.get(c4[0]) || []), 'bike']);
      if (!c1[3] || /^(None|Unknown)$/i.test(c1[3])) c1[3] = 'Accessible';
      if (!c4[3] || /^(None|Unknown)$/i.test(c4[3])) c4[3] = 'Standard';
    }
  }
  // Per coach: its unit and class, and what every coach of that unit has
  const coachUnit = new Map();
  const coachEvery = new Map();
  const opEvery = operatorFeats(l.dep.atoc).every;
  for (const x of coaches) coachEvery.set(x[0], opEvery);
  for (const g of groups) for (let i = g.from; i < g.to; i++) coachUnit.set(coaches[i][0], g);
  // SWR, CrossCountry and GWR units from the live allocation: what's certain whichever way round
  if (!usePlan) for (const g of groups) {
    for (let i = g.from; i < g.to; i++) coachEvery.set(coaches[i][0], [...opEvery, ...(unitPlan(l.dep.atoc, g.fleet, g.to - g.from)?.every || []).filter(([k]) => !opEvery.some(([o]) => o === k))]);
    for (const [i, f] of Object.entries(unitPlan(l.dep.atoc, g.fleet, g.to - g.from)?.pos || {})) if (coaches[g.from + Number(i)]) unitExtra.set(coaches[g.from + Number(i)][0], f);
    for (const [i, c] of Object.entries(unitPlan(l.dep.atoc, g.fleet, g.to - g.from)?.cls || {})) {
      const x = coaches[g.from + Number(i)];
      if (x && (x[1] === '?' || !x[1])) x[1] = c;
    }
  }
  // A train that divides: each unit's part, from the units the other part is given (consist feed)
  const svcC = route.svc.get(l.dep.key);
  const dv = (svcC?.as || []).find(([k]) => k === 'D');
  const ends = svcC?.calls?.filter((c) => !c.isPass) || [];
  const wholeEnd = ends.at(-1)?.name || l.dep.dest;
  let partFor = null;
  if (dv) {
    const otherKey = partKey(dv, date);
    if (!route.consist.has(otherKey)) loadConsists([otherKey]).then(() => render()).catch(() => {});
    const other = route.consist.get(otherKey);
    let theirs = new Set((other?.segs || []).flatMap((g) => (g.u || []).map((u) => u[0])).filter(Boolean));
    // Or from this train's own allocation: the units it keeps after the next section start are the ones that stay
    if (!theirs.size && seg && cs?.segs) {
      const next = cs.segs[cs.segs.indexOf(seg) + 1];
      const keeps = new Set((next?.u || []).map((u) => u[0]));
      const mine = (seg.u || []).map((u) => u[0]);
      if (keeps.size && mine.some((u) => !keeps.has(u)) && [...keeps].every((u) => mine.includes(u))) theirs = new Set(mine.filter((u) => !keeps.has(u)));
    }
    const named = groups.filter((g) => g.no);
    const inOther = named.filter((g) => theirs.has(g.no));
    if (named.length === groups.length && inOther.length && inOther.length < named.length) partFor = (g) => (theirs.has(g.no) ? dv[3] : wholeEnd);
  }
  // A train that gets shorter: which units go on and which stay behind
  const shorten = lengthChanges(l, svcC).find((x) => x.after < x.before);
  if (!partFor && shorten?.keep && groups.every((g) => g.no) && groups.some((g) => shorten.keep.has(g.no)) && !groups.every((g) => shorten.keep.has(g.no))) {
    partFor = (g) => (shorten.keep.has(g.no) ? wholeEnd : name(shorten.crs));
  }
  const shortNote = shorten && !dv ? `<p class="db-msg static db-pat info"><span class="db-ic">${ICON.alert}</span><span>${partFor ? `Shortens at <b>${esc(name(shorten.crs))}</b>: the coaches marked with each place go that far.` : `${esc(lengthWords({ ...shorten, front: null }, wholeEnd).replace(' Make sure you are in the right part: see Coach sequence.', ''))} Which ones isn't published for this train yet: check the signs on the train.`}</span></p>` : '';
  const orderNote = extraCars ? '<p class="db-small pad">Both parts are shown until the divide. Which part is at the front isn\'t published: check the signs on the train.</p>' : '';
  const divideNote = dv ? `<p class="db-msg static db-pat info"><span class="db-ic">${ICON.alert}</span><span>Divides at <b>${esc(name(dv[2]))}</b>: ${partFor ? `the coaches marked with each destination go there.` : `which coaches go to ${esc(wholeEnd)} and which to ${esc(dv[3])} isn't published for this train yet. Check the signs on the train.`}</span></p>` : '';
  // On your journey: the coaches that get you where you're going, when only part of the train does
  let yours = null;
  if (mine && partFor) {
    const stops = (svcC?.calls || []).filter((c) => !c.isPass && c.crs);
    const iFrom = stops.findIndex((c) => c.crs === l.from && c.depW === l.dep.depW);
    const iTo = stops.findIndex((c, n) => n > iFrom && c.crs === l.to);
    const iSplit = stops.findIndex((c, n) => n > iFrom && c.crs === (dv ? dv[2] : shorten?.crs));
    if (iTo > iSplit && iSplit >= 0) yours = (g) => partFor(g) === wholeEnd;
  }
  const yourNums = yours ? groups.filter(yours).flatMap((g) => coaches.slice(g.from, g.to).map((x, k) => x[0] || String(g.from + k + 1))) : [];
  const yourNote = yourNums.length ? `<p class="db-yours"><b>Sit in coach${yourNums.length > 1 ? 'es' : ''} ${esc(yourNums.length > 1 ? `${yourNums[0]}–${yourNums.at(-1)}` : yourNums[0])}</b> for ${esc(name(l.to))}: only ${yourNums.length > 1 ? 'these go' : 'this goes'} beyond ${esc(name(dv ? dv[2] : shorten.crs))}.</p>` : '';
  // What the whole unit has (air conditioning, plug sockets, USB, Wi-Fi), and bike spaces somewhere in it: icons under
  // its number, so the coach list below only has what's particular to each coach
  const UNIT_FEATS = ['ac', 'power', 'usb', 'wifi'];
  const ICON_ORDER = ['ac', 'power', 'usb', 'wifi', 'toilet', 'bike'];
  const unitIcons = (g) => {
    const cs = coaches.slice(g.from, g.to);
    const words = new Map();
    for (const x of cs) for (const [k, t] of coachEvery.get(x[0]) || []) if (UNIT_FEATS.includes(k) && !words.has(k)) words.set(k, t);
    // Toilets and bike spaces somewhere in the unit (operators' pages), and TfW's cycle spaces
    for (const [k, t] of unitPlan(l.dep.atoc, g.fleet, g.to - g.from)?.unit || []) if (!words.has(k)) words.set(k, t);
    for (const [k, t] of sheetFacts(l.dep.atoc, g.fleet)) if (!words.has(k)) words.set(k, t);
    const tfwBike = l.dep.atoc === 'AW' ? tfwUnitFacts(g.fleet, g.to - g.from).find(([k]) => k === 'bike')?.[1] : null;
    if (tfwBike && !words.has('bike')) words.set('bike', tfwBike);
    if (!words.has('bike') && cs.some((x) => featsAt(x).includes('bike') || (coachEvery.get(x[0]) || []).some(([k]) => k === 'bike'))) words.set('bike', FEAT_NAME.bike);
    const keys = ICON_ORDER.filter((k) => words.has(k) && !(k === 'bike' && bikes?.no));
    return keys.length ? `<span class="db-unitic">${keys.map((k) => `<span data-k="${k}" title="${esc(words.get(k))}" aria-label="${esc(words.get(k))}">${FEAT_ICON[k]}</span>`).join('')}</span>` : '';
  };
  // Bikes: the timetable's reservation flag first, else what the operator says
  const bikes = bikesOn(l, svcC);
  const bikeNote = bikeText(bikes).filter(([icon]) => icon === WARN_BIKE).map(([icon, w]) => `<p class="db-small pad db-bikeres">${icon}<span>${esc(w)}</span></p>`).join('');
  const locoHtml = (u, end) => (u ? `<div class="db-unit db-locou ${end}" role="listitem" aria-label="Locomotive${u[0] ? ` ${esc(u[0])}` : ''} (not a passenger coach)"><div class="db-unitcars"><div class="db-loco" title="Locomotive"><span></span></div></div>${u[0] ? `<b class="db-unitno">${esc(u[0])}</b>` : ''}</div>` : '');
  const [locoL, locoR] = sv?.rf ? [locoEnds.rear, locoEnds.front] : [locoEnds.front, locoEnds.rear];
  const strip = locoHtml(locoL, 'front') + groups.map((g) => `<div data-fleet="${esc(g.fleet || '')}" data-cars="${g.to - g.from}" class="db-unit ${yours ? (yours(g) ? 'yours' : 'notyours') : ''}">${partFor ? `<span class="db-unitto">${esc(partFor(g))}</span>` : ''}
      <div class="db-unitcars">${coaches.slice(g.from, g.to).map((x, k) => car(x, g.from + k)).join('')}</div>
      ${g.no ? `<b class="db-unitno">${esc(g.no)}</b>` : (usePlan || useTp) && g.fleet ? `<b class="db-unitno">Class ${esc(g.fleet)}</b>` : ''}
      ${unitIcons(g)}
    </div>`).join('') + locoHtml(locoR, 'rear');
  const featLine = (icon, text, cls = '') => `<li data-k="${icon || ''}" class="${cls}"><span class="db-ic">${icon ? FEAT_ICON[icon] : ''}</span>${text}</li>`;
  const known = Boolean(fm.length || planCars);
  const list = known || opEvery.length || coaches.some((x) => x[1] && x[1] !== '?') || coaches.some((x) => featsAt(x).length || hasToilet(x[3], x[4])) ? coaches.map(([num, c, load, toilet, status], i) => `
    <section class="db-carriage">
      <h3>Coach ${esc(num || String(i + 1))}</h3>
      ${coachUnit.get(num)?.no ? `<p class="db-small">${fleetClass(coachUnit.get(num).fleet) ? `Class ${esc(fleetClass(coachUnit.get(num).fleet))} · ` : ''}Unit ${esc(coachUnit.get(num).no)}${partFor ? ` · to ${esc(partFor(coachUnit.get(num)))}` : ''}</p>` : ''}
      <ul class="db-feats">
        ${c === '?' && featsAt([num, c, load, toilet]).includes('first') ? '<li><span class="db-clsbadge first">1</span>First class</li>' : ''}
        ${c && c !== '?' ? `<li>${c === 'M' ? '<span class="db-clsbadge split"><b>1</b><b>2</b></span>' : `<span class="db-clsbadge ${c === 'F' ? 'first' : ''}">${c === 'F' ? '1' : '2'}</span>`}${clsName(c)}</li>` : ''}
        ${featsAt([num, c, load, toilet]).includes('access') ? featLine('access', 'Wheelchair spaces') : ''}
        ${!(c && c !== '?') && featsAt([num, c, load, toilet]).includes('premium') ? featLine(null, 'First or Standard Premium') : ''}
        ${featsAt([num, c, load, toilet]).includes('buffet') ? featLine('buffet', 'Café bar') : ''}
        ${featsAt([num, c, load, toilet]).includes('shop') ? featLine('shop', 'Shop') : ''}
        ${featsAt([num, c, load, toilet]).includes('quiet') ? featLine('quiet', l.dep.atoc === 'VT' ? 'Quiet coach' : 'Quieter coach') : ''}
        ${!bikes?.no && featsAt([num, c, load, toilet]).includes('bike') ? featLine('bike', 'Bicycle spaces') : ''}
        ${hasToilet(toilet, status) || featsAt([num, c, load, toilet]).includes('atoilet') ? featLine('toilet', `${/access/i.test(toilet || '') || featsAt([num, c, load, toilet]).includes('atoilet') ? 'Accessible toilet' : 'Toilet'}${/^NotInService$/i.test(status || '') ? ' <span class="late">(out of order)</span>' : ''}`) : ''}
        ${(coachEvery.get(num) || []).filter(([k]) => !UNIT_FEATS.includes(k) && k !== 'bike').map(([k, t]) => featLine(k, esc(t))).join('')}
        ${load !== null && load !== undefined ? featLine('busy', `<span class="${loadCls(load)}">${loadText(load)}</span>&nbsp;<small class="db-small">(${load}% full)</small>`) : ''}
      </ul>
    </section>`).filter((h) => /<li/.test(h)).join('') : '';
  const tpNote = tpOk ? tpCapacityHtml(tpp, useTp) : emrNote;
  return `${top}${yourNote}${divideNote}${shortNote}<div class="db-strip" role="list" aria-label="Coaches, front first">${strip}</div>${down}${orderNote}${bikeNote}${notes}${tpNote}${usePlan ? '<p class="db-small pad">Planned formation from Greater Anglia.</p>' : ''}${list}`;
}

/** A train of a saved journey that is under way (from 15 min before it leaves until it arrives). */
function liveMapOk(j, l, lv) {
  if (lv?.x || !savedTrips().some((t) => t.key === tripKey(j))) return false;
  const now = wallNow();
  return now >= j.depW - 15 * 60_000 && now <= j.arrW && now <= l.arr.arrW + ((lv?.arr ?? 0) + 5) * 60_000;
}

/** Journey information for one train: every stop with scheduled and live times. */
/**
 * Stops in Darwin's live calling points that the timetable doesn't have (a diverted train: 2W08 Harwich to
 * Cambridge sent to Ely instead), put in Darwin's order after the stop before them.
 */
function withLiveStops(calls, s, nearW, joinsAt = null) {
  let rows = [...(s?.pc || []), ...(s?.cp || [])];
  // A part that joins another train (1C33 into 1M32 at Carstairs): Darwin lists the joined train's stops after
  // there, which aren't this train's
  if (joinsAt) { const n = rows.findIndex((r) => r[0] === joinsAt); if (n >= 0) rows = rows.slice(0, n + 1); }
  if (!rows.length || !Number.isFinite(nearW)) return calls;
  const out = [...calls];
  const day = Math.floor(nearW / 86_400_000) * 86_400_000;
  const wallOf = (t) => { const m = hm(t); if (m === null) return null; let w = day + m * 60_000; if (w < nearW - 12 * H) w += 24 * H; return w; };
  let prev = null;
  for (const [crs, name, st] of rows) {
    if (!crs) continue;
    const at = out.findIndex((c) => c.crs === crs);
    if (at >= 0) { prev = crs; continue; }
    const w = wallOf(st);
    // In time order (Doncaster between King's Cross and York); else after the stop before it in Darwin's list
    const byTime = w === null ? -1 : out.findIndex((c, n) => n > 0 && (c.arrW ?? c.depW) !== null && (c.arrW ?? c.depW) > w);
    const i = byTime > 0 ? byTime : prev ? out.findIndex((c) => c.crs === prev) + 1 : out.length;
    out.splice(i, 0, { crs, name, arrW: w, depW: null, added: true });
    prev = crs;
  }
  // A stop that is now the end has no departure; one in the middle keeps its time for both
  out.forEach((c, i) => { if (c.added && i < out.length - 1) c.depW = c.arrW; });
  return out;
}
/** Where the train now goes, by Darwin (differs from the timetable when it's diverted or cut short). */
/** Darwin's change to the timetabled stopping pattern for a leg's train (see patternChange). */
const legPattern = (l) => { const s = route.live[liveKey(l)]?.s; const svc = route.svc.get(l.dep.key); return s && svc ? patternChange(s, l.from, svc.calls) : null; };
const patternHtml = (p, tag = 'p') => (p ? `<${tag} class="db-msg static db-pat ${p.x ? 'bad' : 'info'}"><span class="db-ic">${p.x ? ICON.xcircle : ICON.alert}</span><span><b>${patternLabel(p)}</b> ${esc(patternWords(p))} <small class="bd-beta" title="Worked out by comparing live data with the timetable">Experimental</small></span></${tag}>` : '');
/**
 * A train that divides or joins names two places ("Weymouth and Poole"): one per line, the second under the first.
 * Station names with "and" in them (Pontypool and New Inn) stay whole.
 */
/** Two or more ends of a train ("Weymouth and Poole"), one per line, with an (i): it divides on the way, or for arrivals (joins) its parts join on the way. */
/** A train ending short of where it was going (Darwin cancels its last stops): the timetabled destination
 *  struck through with the new one under it; else the destination as usual. */
export function destHtml(orig, term, joins = false) {
  if (!term || (!term.here && term.name === orig)) return endsHtml(orig, joins);
  return `<span class="dest-cut"><s>${esc(orig)}</s><span class="dest-new"> ${term.here ? 'Terminates here' : esc(term.name)}</span></span>`;
}

/** The (i) beside a destination: shows and hides the drawing of where the train divides or gains carriages. `why`: the words where there's no drawing. */
const BD_I = /<span class="bd-i"[^>]*>i<\/span>/;
const infoBtn = (why, label) => `<span class="bd-i" role="button" tabindex="0" data-split="${esc(why)}" aria-label="${label}" title="${esc(why)}">i</span>`;
export const GAINS = 'This train gains carriages on the way.';
export const gainsBtn = () => infoBtn(GAINS, 'Where the train gains carriages');
export function endsHtml(text, joins = false) {
  const names = endsHtml.names ??= new Set([...state.stationByCrs.values()].map((s) => s.n));
  const bits = String(text || '').split(' and ');
  const parts = [];
  for (const bit of bits) {
    const prev = parts.at(-1);
    if (prev !== undefined && [...names].some((n) => n.startsWith(`${prev} and ${bit}`))) parts[parts.length - 1] = `${prev} and ${bit}`;
    else parts.push(bit);
  }
  if (parts.length < 2) return esc(text);
  const why = joins
    ? `This train comes in two parts that join on the way: one from ${parts.slice(0, -1).join(', ')} and the other from ${parts.at(-1)}.`
    : `This train divides on the way: one part goes to ${parts.slice(0, -1).join(', ')} and the other to ${parts.at(-1)}. Check the coach sequence in Journey information for which part to sit in.`;
  const i = infoBtn(why, joins ? 'Why two starting points' : 'Why two destinations');
  return `<span class="bd-ends">${parts.map((p, n) => `<span>${n ? ' and ' : ''}${esc(p)}${n === parts.length - 1 ? i : ''}</span>`).join('')}</span>`;
}

/**
 * The destination with the station where part of the train comes off and ends its run ("Ely and Cambridge", for 1H86),
 * from the units or the live coach counts. A timetabled divide already names both places.
 */
const withPartEnds = (l, dest) => {
  if (!dest || dest.includes(' and ') && endsHtml(dest).includes('bd-ends')) return dest;
  const svc = route.svc.get(l.dep.key);
  if (svc?.as?.some(([k]) => k === 'D')) return dest;
  const last = svc?.calls?.filter((c) => !c.isPass && c.crs).at(-1)?.crs;
  const at = svc ? lengthChanges(l, svc).filter((x) => x.after < x.before && x.crs !== last).map((x) => name(x.crs)) : partEnds(route.live[liveKey(l)]?.s).map(([c, n]) => (state.stationByCrs.has(c) ? name(c) : n));
  return [dest, ...new Set(at.filter((n) => n && n !== dest))].join(' and ');
};
/** Where the train goes, for the header: the timetable's places (both, for a train that divides) unless Darwin says otherwise. */
const headDest = (l) => {
  const tt0 = l.dep.dest || '';
  const tt = withPartEnds(l, tt0);
  const d = liveDest(l);
  if (!d) return tt;
  const ttParts = tt.split(' and ');
  return d.split(/ & | and /).every((p) => ttParts.includes(p.trim())) ? tt : d;
};
const liveDest = (l) => { const sv = route.live[liveKey(l)]?.s; return sv?.d && sv.d !== l.dep.dest ? sv.d : null; };

/** Train page header destination: ending short, the timetabled destination struck through (Darwin's own
 *  destination already names where it now ends, so it can't be the one crossed out). */
/** TRUST cancelled the train from where this leg starts: it gets there and ends there. */
const legEndsHere = (l) => {
  if (l.dep.arrW === null || l.dep.arrW === undefined) return false; // starts here: cancelled, not ending here
  // Darwin: departure cancelled, arrival here not (seen from the station before)
  if (stopEntries(route.live[liveKey(l)]?.s, l.from).get(l.from)?.dx) return true;
  const t = route.trust.get(l.dep.key);
  return !!(t?.x && t.cx && (state.stationByCrs.get(l.from)?.sx || []).includes(t.cx));
};
const headDestHtml = (l, lv) => {
  const term = legEndsHere(l) ? { here: true } : lv.x ? null : terminates(route.live[liveKey(l)]?.s);
  if (term) return destHtml(l.dep.dest, term);
  const html = endsHtml(headDest(l));
  const svc = route.svc.get(l.dep.key);
  const gains = (svc?.as || []).some(([k]) => k === 'J') || lengthChanges(l, svc).some((x) => x.after > x.before);
  return html.includes('bd-i"') || !gains ? html : html + gainsBtn();
};


/** The train now starts further along its route than timetabled: its first stops (from the timetabled origin) are cancelled. */
function startsLater(l, lv, svc) {
  const sv = route.live[liveKey(l)]?.s;
  if (lv.x || !sv) return false;
  const rows = [...(sv.pc || []), ...(sv.cp || [])].filter((r) => r[0]);
  const origin = (svc?.calls || []).find((c) => c.crs)?.crs;
  if (rows.length && rows[0][5] && rows.some((r) => !r[5]) && (!origin || rows[0][0] === origin)) return true;
  return !!origin && origin !== l.from && !!legPattern(l)?.missingCrs?.includes(origin);
}

// Trains whose drawing is open (the (i) by the destination)
const splitOpen = new Set();
/** The cards where a train divides or gains carriages, each under its station, as on its list of stops ('' when there's none). */
function splitCards(j, k, want = () => true) {
  const t = document.createElement('template');
  t.innerHTML = trainHtml(j, k, 'journey');
  return [...t.content.querySelectorAll('.db-calls > li')].flatMap((li) => {
    const at = li.querySelector('.db-cname')?.firstChild?.textContent.trim() || '';
    const cards = want(at) ? [...li.querySelectorAll('.db-divide')].filter((c) => c.querySelector('.db-cut')) : [];
    return cards.length ? [`<p class="db-splitat">${esc(at)}</p>${cards.map((c) => c.outerHTML).join('')}`] : [];
  }).join('');
}
/**
 * The stations where the train divides while you're on it (names): you stay on past there, get on there, or carry on
 * from there in one of its parts. Getting off before (or as) it divides doesn't count.
 */
function splitsForYou(j, k) {
  const l = j.legs[k], svc = route.svc.get(l?.dep?.key);
  if (!svc) return new Set();
  const stops = svc.calls.filter((c) => !c.isPass && c.crs).map((c) => c.crs);
  const a = stops.indexOf(l.from), b = stops.indexOf(l.to, a + 1);
  const on = j.legs[k + 1]?.stay === 'divide' ? b : b - 1;
  const at = [...(svc.as || []).filter(([x]) => x === 'D').map((row) => row[2]), ...lengthChanges(l, svc).filter((x) => x.after < x.before).map((x) => x.crs)];
  return new Set(a < 0 || b < 0 ? [] : at.filter((c) => { const n = stops.indexOf(c, a); return n >= a && n <= on; }).map((c) => name(c)));
}
const splitPanel = (j, k) => {
  if (!splitOpen.has(j.legs[k]?.dep?.key)) return '';
  const cards = splitCards(j, k);
  return `<div class="db-splitpanel">${cards || `<p>${esc((headDestHtml(j.legs[k], legLive(j.legs[k])).match(/data-split="([^"]*)"/)?.[1] || '').replace(/&amp;/g, '&').replace(/&#39;/g, "'"))}</p>`}</div>`;
};
/** The (i) in a train's title or leg heading: opens and closes its drawing. */
function bindSplit(el, keyOf, redraw) {
  el.querySelectorAll('[data-split]').forEach((i) => (i.onclick = (e) => {
    e.preventDefault(); e.stopPropagation();
    const key = keyOf(i);
    if (!key) return;
    const panel = () => (el.querySelectorAll('.db-splitpanel').length === 1 ? el : el.querySelector(`[data-splitkey="${CSS.escape(key)}"]`)?.closest('.jl') || el).querySelector('.db-splitpanel');
    if (splitOpen.delete(key)) { const p = panel(); if (p) slide(p, false, { done: () => redraw(i) }); else redraw(i); return; }
    splitOpen.add(key);
    redraw(i);
    slide(panel(), true);
  }));
}
/**
 * What's on board, for the Information list: the timetable's facilities, then what the coach sequence knows of this
 * train's coaches and units, then what the operator says of all its trains. Only what's known: [[icon, words, link]].
 */
function bikesOn(l, svc) {
  if (!svc) return null; // its times decide
  const rule = bikeRule(l.dep.atoc, (svc?.calls || []).filter((c) => !c.isPass && c.crs), l.from, l.to, !!l.dep.flags?.includes('B'));
  // The timetable's own flag for this train wins
  return facilities(svc).some(([k]) => k === 'bike') && !rule?.no ? { no: false, need: true, spaces: true } : rule;
}
/** The bike lines, as [icon, words]. `spaces`: this train is known to have them. */
const WARN_BIKE = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9.5"/><path d="M12 7v6M12 16.5v.5"/></svg>';
const bikeText = (rule, spaces) => bikeLines(rule, spaces).map(([k, w]) => [k === '!' ? WARN_BIKE : FEAT_ICON.bike, w]);
function onBoardRows(l, lv, svc) {
  if (isShip(l.dep) || l.dep.flags?.includes('B')) return [...facilities(svc).filter(([k]) => k !== 'bike').map(([k, t]) => [FAC_ICON[k], t]), ...(isShip(l.dep) ? [] : bikeText(bikesOn(l, svc)))];
  const atoc = l.dep.atoc;
  const t = document.createElement('template');
  t.innerHTML = coachesHtml(l, lv, false);
  const got = new Map(); // feature -> words
  const add = (k, words) => { if (words && !got.has(k)) got.set(k, words); };
  const units = [...t.content.querySelectorAll('.db-unit[data-fleet]')];
  const each = (w) => (units.length > 1 && /^(\d|One )/.test(w) ? `${w} (each unit)` : w);
  for (const u of units) {
    if (atoc === 'AW') for (const [k, w] of tfwUnitFacts(u.dataset.fleet, Number(u.dataset.cars))) add(k, each(w));
    for (const x of u.querySelectorAll('.db-unitic [data-k]')) add(x.dataset.k, each(x.title));
  }
  // Per coach: where it is, when the coach has a letter
  const seen = new Map();
  for (const c of t.content.querySelectorAll('.db-carriage')) {
    const letter = (c.querySelector('h3')?.textContent.match(/^Coach ([A-Z])$/) || [])[1];
    for (const x of c.querySelectorAll('li[data-k]')) {
      const k = x.dataset.k; const w = x.textContent.trim();
      if (!k || k === 'busy') continue;
      const kk = k === 'toilet' && /^Accessible/.test(w) ? 'atoilet' : k;
      const at = seen.get(kk) || seen.set(kk, { words: [], coaches: [] }).get(kk);
      at.words.push(w); if (letter) at.coaches.push(letter);
    }
  }
  for (const [k, { words, coaches }] of seen) {
    const w = words.find((x) => !/out of order/.test(x)) || words[0];
    if (k === 'atoilet' && /accessible|universal/i.test(got.get('toilet') || '')) continue;
    add(k, coaches.length === words.length && ['access', 'atoilet', 'quiet', 'buffet', 'shop'].includes(k) ? `${w} (coach${new Set(coaches).size > 1 ? 'es' : ''} ${[...new Set(coaches)].join(', ')})` : w);
  }
  // What holds for every train the operator runs
  for (const [k, w] of [...operatorFeats(atoc).every, ...(unitPlan(atoc, '', 0)?.unit || []), ...fleetWide(atoc)]) add(k, w);
  const tt = facilities(svc);
  const out = tt.filter(([k]) => k !== 'bike').map(([k, w]) => [FAC_ICON[k], w]);
  if (tt.some(([k]) => k === 'buffet')) got.delete('buffet');
  // Northern's 170s and 323s have no place for bikes
  const bike = bikesOn(l, svc);
  const none = atoc === 'NT' && units.some((u) => /^(170|323)/.test(u.dataset.fleet));
  out.push(...bikeText(bike && none ? { ...bike, spaces: false } : bike, got.has('bike')));
  for (const k of ['access', 'atoilet', 'toilet', 'power', 'usb', 'wifi', 'ac', 'quiet', 'buffet', 'shop']) if (got.has(k)) out.push([FEAT_ICON[k], got.get(k)]);
  const seat = atSeat(l, svc);
  if (seat) out.push([FAC_ICON.buffet, 'Order food and drink to your seat', seat]);
  return out;
}
function infoHtml(j, k) { return trainHtml(j, k, null).replace('<!--split-->', () => splitPanel(j, k)); }
function trainHtml(j, k, tabAs) {
  const l = j.legs[k];
  const svc = route.svc.get(l.dep.key);
  const lv = legLive(l);
  const live = route.trust.get(l.dep.key);
  const tab = tabAs || (route.infoTab === 'map' && splitMap() ? 'journey' : route.infoTab);
  // Live map from a saved journey under way: only the map of this train
  if (tab === 'live') return `<header class="db-head jd-head">
      <div class="jd-titles"><span class="jd-date">Live map</span><h2>${hcOf(l.dep) ? `${esc(l.dep.hc)} ` : ''}${fmtWall(l.dep.depW)} to ${headDestHtml(l, lv)}</h2><span class="jd-sum">${esc(svcOp(l.dep))}</span></div>
    </header>
    <div class="db-mapslot full" data-map="train"></div>`;
  const strip = coachStrip(l);
  const bz = j.board ? j.busy : busyOf(l);
  const jt = j.board ? boardTrip(j) : j;
  const isKept = jt && savedTrips().some((t) => t.key === tripKey(jt));
  const head = `<header class="db-head jd-head sh">
      <div class="jd-titles"><span class="jd-date">${esc(svcOp(l.dep))}</span><h2>${hcOf(l.dep) ? `${esc(l.dep.hc)} ` : ''}${fmtWall(l.dep.depW)} to ${headDestHtml(l, lv)}</h2><span class="jd-sum">${strip.cars ? `${strip.cars} coaches · ` : ''}${bz?.level ? `<span class="jd-occ">${occIcons(bz)}<span>${bz.word || OCC[bz.level]}</span></span> · ` : ''}${route.liveAt ? (wallNow() - route.liveAt < 90_000 ? 'Updated now' : `Updated ${fmtWall(route.liveAt)}`) : 'Timetable'}</span></div>
      <button class="jd-map narrow-only" data-tab="${tab === 'map' ? 'journey' : 'map'}" aria-pressed="${tab === 'map'}" aria-label="${tab === 'map' ? 'Hide the map' : 'Show on map'}">${ICON.map}<span>${tab === 'map' ? 'Stops' : 'Map'}</span></button>
      ${jt ? `<button class="jd-map sv narrow-only ${isKept ? 'on' : ''}" data-act="savetrain" aria-pressed="${isKept}" aria-label="${isKept ? 'Remove from saved journeys' : 'Save this journey'}">${ICON.save}<span>${isKept ? 'Saved' : 'Save'}</span></button>` : ''}
    </header>
    <div class="db-tabs" role="tablist"><button role="tab" data-tab="journey" aria-selected="${tab !== 'coaches'}">Stops</button><button role="tab" data-tab="coaches" aria-selected="${tab === 'coaches'}">Coach sequence</button></div>
    `;
  if (tab === 'coaches') return `${head}<!--split--><div class="db-coachpage" data-credit="coach:${esc(l.dep.atoc || '')}">${coachesHtml(l, lv, !j.board)}</div>`;
  if (tab === 'map') return `${head}<div class="db-mapslot full" data-map="train"></div>`;
  // As the mockup: no date line for a train that runs today; another day says its date
  const topIn = [dateLong(l.dep.depW) === dateLong(wallNow()) ? '' : `<p>${dateLong(l.dep.depW)}</p>`,
  ].join('').trim();
  // Service notices as banners across the page: cancelled red, delayed amber, stops cancelled red, additional stops grey
  const pat = lv.x ? null : legPattern(l);
  const bands = [
    // Your stop is cancelled: the journey can't be made (journey views only; departures say it on the stop)
    lv.x && !j.board ? xNote('Trip is not possible', 'jd-note') : '',
    noteOf(legNote(l, lv), 'jd-note'),
    // Extra stops: grey (cancelled stops show on each stop below)
    pat && !pat.x && pat.added.length ? greyNote(`${patternLabel(pat)}: ${esc(patternWords(pat))} <small class="bd-beta" title="Worked out by comparing live data with the timetable">Experimental</small>`) : '',
    changeHtml(svc, l),
  ].join('');
  // The banners stay under the tabs as the stops scroll
  const topHtml = `${bands}${topIn ? `<div class="db-infotop">${topIn}</div>` : ''}`;
  const top = `${topHtml ? `<div class="db-pin">${topHtml}</div>` : ''}<!--split-->`;
  if (!svc) return `${head}${top}<p class="db-small pad">Loading the timetable…</p>`;
  const st = state.stationByCrs;
  const sLive = route.live[liveKey(l)]?.s;
  let ttCalls = svc.calls.filter((x) => !x.isPass);
  // A part of another train (1B23 is 1S22 until Carstairs, 1C33 joins 1M32 there): the whole journey, as on the
  // main train's page, with that train's stops before the divide (or after the join)
  {
    const pDate = String(l.dep.key).split('@')[1];
    const pRow = (k) => (svc.as || []).find((r) => r[0] === k);
    const main = (row) => row && route.svc.get(partKey(row, pDate))?.calls?.filter((x) => !x.isPass && x.crs);
    const dRow = pRow('d'), jRow = pRow('j');
    const before = main(dRow);
    const nB = before ? before.findIndex((x) => x.crs === dRow[2]) : -1;
    if (nB > 0 && ttCalls[0]?.crs === dRow[2]) {
      ttCalls = [...before.slice(0, nB).map((x) => ({ ...x, other: true })), { ...ttCalls[0], arrW: ttCalls[0].arrW ?? before[nB].arrW }, ...ttCalls.slice(1)];
    }
    const after = main(jRow);
    const nA = after ? after.findIndex((x) => x.crs === jRow[2]) : -1;
    if (nA >= 0 && nA < after.length - 1 && ttCalls.at(-1)?.crs === jRow[2]) {
      ttCalls = [...ttCalls.slice(0, -1), { ...ttCalls.at(-1), depW: ttCalls.at(-1).depW ?? after[nA].depW }, ...after.slice(nA + 1).map((x) => ({ ...x, other: true }))];
    }
  }
  const calls = withLiveStops(ttCalls, sLive, l.dep.depW ?? l.arr?.arrW ?? ttCalls.find((c) => (c.depW ?? c.arrW) !== null)?.depW,
    (svc.as || []).find(([k]) => k === 'j')?.[2] || null);
  const v = live?.v ?? 0;
  // Darwin's estimates for the boarding station and every later stop (before TRUST has seen the train)
  const iFrom = calls.findIndex((c) => c.crs === l.from);
  const est = stopEntries(route.live[liveKey(l)]?.s, l.from);
  // The stops before yours, from the board where the train starts
  const prev = route.prevS.get(l.dep.key);
  if (prev?.s && iFrom > 0) {
    const before = new Set(calls.slice(0, iFrom).map((c) => c.crs));
    for (const [c, e] of stopEntries(prev.s, prev.crs)) if (before.has(c) && !est.has(c)) est.set(c, e);
  }
  const estAt = (c) => est.get(c.crs) || null;
  const seenAt = (c) => {
    const sx = c.stanox ? [c.stanox] : st.get(c.crs)?.sx || [];
    for (const s of sx) if (live?.seen?.[s]) return live.seen[s];
    return null;
  };
  let lastSeen = -1;
  calls.forEach((c, i) => { if (seenAt(c) || estAt(c)?.done) lastSeen = i; });
  const t2 = (sched, actual, passed, e) => {
    if (sched === null || sched === undefined) return '<span></span><span></span>';
    if (e?.x) return `<span>${fmtWall(sched)}</span><span></span>`; // DB style: the stop's note says it's cancelled
    let exp = actual ?? null;
    if (exp === null && e && Number.isFinite(e.late) && (!passed || e.done)) exp = sched + e.late * 60_000;
    if (exp === null && live && !passed) exp = sched + Math.max(0, v) * 60_000;
    if (exp === null && e?.delayed) return `<span>${fmtWall(sched)}</span><em class="late">Delayed</em>`;
    const late = exp !== null ? Math.round((exp - sched) / 60_000) : 0;
    return `<span>${fmtWall(sched)}</span>${exp !== null ? `<em class="${late >= 1 ? 'late' : 'ok'}">${fmtWall(exp)}</em>` : '<span></span>'}`;
  };
  // Part cancelled: the train starts later or ends earlier than timetabled
  // Timetabled stops Darwin no longer lists (the train won't call), before or after this station: cancelled, as the banner says
  const gone = new Set(legPattern(l)?.missingCrs || []);
  const xs = calls.map((c, i) => lv.whole || !!estAt(c)?.x || (i !== iFrom && gone.has(c.crs) && !estAt(c)));
  // Departure cancelled where the train doesn't get to first (no earlier stop runs: the whole train, or its start,
  // is cancelled): the stop is cancelled, not "exit only"
  calls.forEach((c, i) => { if (!xs[i] && estAt(c)?.dx && !xs.slice(0, i).some((v) => !v)) xs[i] = true; });
  // Stops Darwin doesn't list (set down or pick up only ones) between cancelled stops: cancelled too
  // (Euston to Northampton cancelled throughout: Watford Junction, set down only, isn't "Exit only")
  calls.forEach((c, i) => {
    if (xs[i] || estAt(c) || i === iFrom) return;
    const known = (n) => estAt(calls[n]) || xs[n];
    let p = i - 1; while (p >= 0 && !known(p)) p--;
    let q = i + 1; while (q < calls.length && !known(q)) q++;
    if ((p >= 0 || q < calls.length) && (p < 0 || xs[p]) && (q >= calls.length || xs[q])) xs[i] = true;
  });
  const runs = xs.map((x) => !x);
  const firstRun = runs.indexOf(true);
  const lastRun = runs.lastIndexOf(true);
  const endsEarly = firstRun >= 0 && lastRun < calls.length - 1 && xs.slice(lastRun + 1).every(Boolean);
  const startsLate = firstRun > 0 && xs.slice(0, firstRun).every(Boolean);
  const shortHere = new Map(lengthChanges(l, svc).map((x) => [x.crs, x.units && x.after < x.before ? splitStrip(l, svc, x) : x.unitsAfter && x.after > x.before ? joinStrip(l, svc, x) : x.after < x.before ? shortenCard(l, svc, x) : `<div class="db-divide"><b>Train joins here</b>${trainCutCounts([[x.before, '', 'already on this train'], [x.after - x.before, 'new', 'join here']])}</div>`]));
  // Where the train divides or another joins: a short line that forks off (or merges in) at that station, ending in
  // a button to the other part's own train page
  const tDate = String(l.dep.key).split('@')[1];
  // By stop row: the forks there. A train can divide where it stops only to divide (1S16 at Edinburgh, no
  // passengers): its fork goes after the last passenger stop before there (a join: before the next one after)
  const forks = new Map();
  const allCalls = svc.calls || [];
  for (const row of svc.as || []) {
    const [k, , at] = row;
    if (k !== 'D' && k !== 'J') continue;
    let i = calls.findIndex((c) => c.crs === at);
    let via = null;
    if (i < 0) {
      const n = allCalls.findIndex((c) => c.crs === at);
      if (n < 0) continue;
      via = allCalls[n].name;
      const before = allCalls.slice(0, n).filter((c) => !c.isPass).at(-1);
      const after = allCalls.slice(n + 1).find((c) => !c.isPass);
      i = k === 'D' ? calls.indexOf(before) : calls.indexOf(after);
      if (i < 0) i = calls.findIndex((c) => c.crs === (k === 'D' ? before : after)?.crs);
    }
    if (i <= 0 || i >= calls.length - 1 && k === 'D') continue;
    if (!forks.has(i)) forks.set(i, []);
    forks.get(i).push({ k, row, via });
  }
  const iToAll = calls.findIndex((x, n) => n > iFrom && x.crs === l.to);
  const rideAt = (n) => iFrom >= 0 && n >= iFrom && (iToAll < 0 || n <= iToAll);
  const forkRows = (list, through) => list.map((f) => {
    const [k, , crs, end] = f.row;
    const key = partKey(f.row, tDate);
    const hc = route.svc.get(key)?.hc;
    const text = k === 'D' ? `Part to ${esc(end)}` : `Part from ${esc(end)} ${f.via ? 'joins' : 'joins here'}`;
    const sub = [f.via ? `${k === 'D' ? 'Divides' : 'Joins'} at ${esc(f.via)}` : '', hc ? `Train ${esc(hc)}` : ''].filter(Boolean).join(' · ');
    return `<li class="fork fork-${k === 'D' ? 'd' : 'j'} ffirst flast ${through ? 'through' : ''}">
      <div class="db-times"></div>
      <span class="db-fgap" aria-hidden="true"></span>
      <div class="db-dot" aria-hidden="true"><i></i></div>
      <a class="db-forkbtn" href="#board/${esc(crs)}/${k === 'J' ? 'arr' : 'dep'}/${encodeURIComponent(key)}"><span>${text}${sub ? `<small>${sub}</small>` : ''}</span><b aria-hidden="true">›</b></a>
      <span class="db-fline" aria-hidden="true"></span>${forkCurve(k)}
    </li>`;
  }).join('');
  const forkCurve = (k) => `<svg class="db-fcurve db-fcurve-${k === 'D' ? 'd' : 'j'}" viewBox="0 0 35 100" preserveAspectRatio="none" aria-hidden="true"><path d="${k === 'D' ? 'M2 0 C2 55 33 45 33 100' : 'M33 0 C33 55 2 45 2 100'}" vector-effect="non-scaling-stroke"/></svg>`;
  // The same card as a unit-allocation divide: where each part goes, and the other part's train with its stops
  const wholeEnd = calls.at(-1)?.name || l.dep.dest;
  const forkCard = (f) => {
    const [k, uid, crs, end] = f.row;
    // The coach strip already covers this divide or join (it shows the other train too)
    if (!f.via && shortHere.has(crs) && lengthChanges(l, svc).some((x) => x.crs === crs && x.units)) return '';
    const key = partKey(f.row, tDate);
    const n = f.via ? null : liveCounts(l, crs, calls.at(-1)?.crs);
    const at = f.via ? ` at ${esc(f.via)}` : ' here';
    const front = f.via ? null : endHere(k, svc, route.svc.get(key), crs);
    if (!f.via && !route.svc.get(key)) otherTrainHtml(key, uid, partDate(f.row, tDate), crs, ''); // asks for its timetable
    return k === 'D'
      ? `<div class="db-divide">${DIVIDE_HEAD}${f.via ? `<p>At <b>${esc(f.via)}</b></p>` : ''}${withSection(trainCutCounts(n && n[0] > n[1] ? [[n[1], '', `to <b>${esc(wholeEnd)}</b>`], [n[0] - n[1], 'off', `to <b>${esc(end)}</b>`]] : [[0, '', `to <b>${esc(wholeEnd)}</b>`], [0, 'off', `to <b>${esc(end)}</b>`]], front), otherTrainHtml(key, uid, partDate(f.row, tDate), crs, ''))}</div>`
      : `<div class="db-divide"><b>Train joins${at}</b>${withSection(trainCutCounts(n && n[1] > n[0] ? [[n[0], '', 'already on this train'], [n[1] - n[0], 'new', `join from <b>${esc(end)}</b>`]] : [[0, '', 'already on this train'], [0, 'new', `joins from <b>${esc(end)}</b>`]], front), otherTrainHtml(key, uid, partDate(f.row, tDate), crs, '', true))}<p>The part from <b>${esc(end)}</b> joins this train and continues to <b>${esc(wholeEnd)}</b>.</p></div>`;
  };
  void forkRows; void rideAt;
  const rows = calls.map((c, i) => stopRow(c, i, null, (forks.get(i) || []).map(forkCard).join(''))).join('');
  function stopRow(c, i, fk, cards = '') {
    const seen = seenAt(c);
    const e = estAt(c) || (xs[i] ? { x: true } : null);
    const passed = i <= lastSeen;
    const mine = c.crs === l.from || c.crs === l.to;
    const ends = i === 0 || i === calls.length - 1;
    const endHere = endsEarly && i === lastRun;
    const startHere = startsLate && i === firstRun;
    const showArr = c.arrW !== null && i > 0 && c.act !== 'U';
    const exitOnly = !xs[i] && !c.added && (endHere || !!e?.dx);
    // Exit only: no departure time, as nobody can board here
    const showDep = c.depW !== null && i < calls.length - 1 && !exitOnly && c.act !== 'D';
    const stopNote = xs[i] ? `<div class="db-stopnote bad">${ICON.xcircle}<span>Stop cancelled</span></div>`
      : c.added ? `<div class="db-stopnote info">${ICON.alert}<span>Additional stop</span></div>`
      : exitOnly || c.act === 'D' ? `<div class="db-stopnote">${ICON.okcircle}<span>Exit only, no entry allowed</span></div>`
        : c.act === 'U' ? `<div class="db-stopnote">${ICON.okcircle}<span>Entry only, no exit allowed</span></div>`
        : startHere ? `<div class="db-stopnote">${ICON.okcircle}<span>Entry only, no exit allowed</span></div>` : '';
    const iTo = calls.findIndex((x, n) => n > iFrom && x.crs === l.to);
    const ride = iFrom >= 0 && i >= iFrom && (iTo < 0 || i <= iTo);
    const between = !j.board && i === iFrom && iToAll > iFrom ? betweenText(iToAll - iFrom - 1, l, lv) : '';
    return `${!j.board && iFrom >= 0 && iToAll > iFrom && i === iToAll + 1 ? '<li class="cap">After you get off</li>' : ''}<li class="${passed ? 'passed' : ''} ${mine ? 'mine' : ''} ${ends ? 'end' : ''} ${xs[i] ? 'x' : ''} ${ride ? 'ride' : ''} ${i === iFrom ? 'on' : ''} ${i === iTo ? 'off' : ''} ${fk ? `fork-at fork-at-${fk.k === 'D' ? 'd' : 'j'}` : ''}">
      <div class="db-times">${showArr ? `<div>${t2(c.arrW, seen?.a ?? null, passed, startHere ? { x: true } : e)}</div>` : ''}${showDep ? `<div>${t2(c.depW, seen?.d ?? null, passed, e?.dx ? { x: true } : e)}</div>` : ''}</div>
      <div class="db-dot" aria-hidden="true">${i === calls.length - 1 ? ICON.pin : '<i></i>'}</div>
      <div class="db-cname">${c.crs ? `<a href="#board/${esc(String(c.crs).startsWith('@') ? encodeURIComponent(c.crs) : c.crs)}">${esc(c.name)}</a>` : esc(c.name)}${j.board ? '' : i === iFrom ? '<span class="tp-pill">Get on</span>' : c.crs === l.to && i > iFrom ? '<span class="tp-pill">Get off</span>' : ''}${between ? `<span class="tr-sum">${between}</span>` : ''}${showDep && !xs[i] ? (() => { const u = usualLoad(l.dep.atoc, l.dep.hc, c.crs, c.depW); return u ? `<span class="db-cocc">${occIcons({ level: u.level, usual: u, likely: false, why: [] })}</span>` : ''; })() : ''}</div>
      ${(() => { const pl = (i === iFrom && lv.plat) || c.plat; return `<span class="db-cpl ${pl !== c.plat && c.plat ? 'changed' : ''}">${pl ? `Pl. ${esc(pl)}` : ''}</span>`; })()}
      ${stopNote}${partLinks(svc, c.crs, l, true)}${shortHere.get(c.crs) || ''}${cards}
    </li>`;
  }
  // From a planned journey: which stops are yours, and the ones before and after
  const iOff = iToAll;
  const trip = !j.board && iFrom >= 0 && iOff > iFrom;
  const mainCol = `${top}
    <ol class="db-calls cat-${trainCat(l.dep)} ${trip ? 'trip' : ''}">${trip && iFrom > 0 ? '<li class="cap">Before you get on</li>' : ''}${rows}</ol>
    <button class="db-outline wide narrow-only" data-tab="map">${ICON.map}Show on map</button>
    <section class="db-infos" data-credit="coach:${esc(l.dep.atoc || '')}"><h3>Information</h3>
      ${isShip(l.dep) ? `<p><span class="db-ic">${ICON.ferry}</span>Ferry crossing, listed in the rail timetable</p>` : `<p><span class="db-ic">${ICON.train}</span>Operator: ${esc(operatorName(l.dep.atoc))}</p>`}
      ${l.dep.flags?.includes('B') ? `<p><span class="db-ic">${ICON.bus}</span>Rail replacement bus</p>` : ''}
      ${onBoardRows(l, lv, svc).map(([icon, t, href]) => `<p><span class="db-ic db-facic">${icon}</span>${href ? `<a href="${esc(href)}" target="_blank" rel="noopener">${esc(t)}</a>` : esc(t)}</p>`).join('')}
      <p><span class="db-ic">${ICON.map}</span><a href="#map/${encodeURIComponent(l.dep.uid)}/${l.dep.date}">This train on the live map</a></p>
    </section>`;
  return splitMap() ? `${head}<div class="db-split"><div class="db-main">${mainCol}</div><aside class="db-side"><div class="db-mapslot" data-map="train"></div></aside></div>` : head + mainCol;
}

/**
 * The page header for the journey planner and the departures / arrivals board: its title (they are tabs in
 * the top bar), the light / dark switch on phones, and `extra` buttons.
 */
export function kindHeader(kind, extra = '') {
  const label = { route: 'Journey planner', board: 'Departures/Arrivals' }[kind];
  return `<header class="db-head jp-dbhead"><h1 class="jp-kindbtn jp-title">${label}</h1><span class="narrow-only">${modeBtn()}</span>${extra}</header>`;
}

const SUN = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>';
const MOON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z"/></svg>';
/** Day / night switch, shown while a design that follows it is in use (Live lists, Daylight). */
export const modeBtn = () => (!['lists', 'daylight'].includes(document.documentElement.dataset.design) ? ''
  : document.documentElement.dataset.theme === 'dark'
    ? `<button class="db-iconbtn" data-act="mode" data-to="light" aria-label="Switch to day mode">${SUN}</button>`
    : `<button class="db-iconbtn" data-act="mode" data-to="dark" aria-label="Switch to night mode">${MOON}</button>`);
const wide = () => window.matchMedia('(min-width: 1000px)').matches;
/** Desktop planner as the mockup: search and connections on the left, the journey you pick on the right. */
const panelMode = () => wide() && document.documentElement.dataset.design === 'lists' && route.page === 'search';
let inPanel = false;
/** A map beside the page (desktop), unless the page is itself in the right-hand column. */
const splitMap = () => wide() && !inPanel;
const ll = (crs) => { const s = state.stationByCrs.get(crs); return s && s.la != null ? [s.lo, s.la] : null; };

/** Stops of a train that have a place on the map, split at the rider's boarding and alighting stations. */
function trainPoints(l) {
  const svc = route.svc.get(l.dep.key);
  const calls = (svc?.calls || []).filter((c) => c.crs && ll(c.crs));
  const iFrom = calls.findIndex((c) => c.crs === l.from && !c.isPass);
  const iTo = calls.findIndex((c, i) => i > iFrom && c.crs === l.to && !c.isPass);
  if (iFrom < 0 || iTo < 0) return { calls: [], before: [], mine: [ll(l.from), ll(l.to)].filter(Boolean), after: [] };
  const pts = calls.map((c) => ll(c.crs));
  return { calls, before: pts.slice(0, iFrom + 1), mine: pts.slice(iFrom, iTo + 1), after: pts.slice(iTo) };
}

const legDep = (l) => l.dep?.depW ?? l.depW;
const legArr = (l) => l.arr?.arrW ?? l.arrW;
const trainOf = (l) => ({ uid: l.dep.uid, date: l.dep.date, hc: l.dep.hc, near: ll(l.from), reported: () => lastReport(l) });
/** The last station Darwin has an actual time for (from the live board), for when live positions are down. */
function lastReport(l) {
  const s = route.live[liveKey(l)]?.s;
  if (!s || s.x) return null;
  const time = (at, st) => (/\d\d:\d\d/.test(at || '') ? at.match(/\d\d:\d\d/)[0] : st);
  const cp = s.cp || [];
  const i = cp.findLastIndex((r) => r[4] && !r[5]);
  if (i >= 0 && ll(cp[i][0])) return { ll: ll(cp[i][0]), name: cp[i][1] || name(cp[i][0]), time: time(cp[i][4], cp[i][2]), verb: 'Last reported at' };
  if (s.atd && ll(l.from)) return { ll: ll(l.from), name: name(l.from), time: time(s.atd, s.std), verb: 'Left' };
  return null;
}

function trainSpec(j, k) {
  const l = j.legs[k];
  const p = trainPoints(l);
  const lv = legLive(l);
  // Labels as the journey map: where you get on and off (times, the live time when it differs, platform), where the train starts and ends
  const when = (w, late, known) => (known && late >= 1 ? `${fmtWall(w)}, now ${fmtWall(w + late * 60_000)}` : fmtWall(w));
  const on = j.board ? '' : 'Get on · ';
  const off = j.board ? '' : 'Get off · ';
  const onRow = () => (lv.x ? [`${on}cancelled`] : [`${on}${j.board ? 'Leaves' : 'leave'} ${when(l.dep.depW, lv.dep, lv.known)}${lv.plat || l.dep.plat ? ` · Pl. ${lv.plat || l.dep.plat}` : ''}`]);
  const offRow = () => [`${off}${j.board ? 'Arrives' : 'arrive'} ${when(l.arr.arrW, lv.arr, lv.arr !== null && lv.arr !== undefined)}${l.arr.plat ? ` · Pl. ${l.arr.plat}` : ''}`];
  const stops = p.calls.filter((c) => !c.isPass).map((c, i, all) => {
    const mine = c.crs === l.from || c.crs === l.to;
    const end = i === 0 || i === all.length - 1;
    const rows = c.crs === l.from ? onRow() : c.crs === l.to ? offRow()
      : i === 0 ? [`Train starts · ${c.depW != null ? fmtWall(c.depW) : ''}${c.plat ? ` · Pl. ${c.plat}` : ''}`]
      : i === all.length - 1 ? [`Train ends · ${c.arrW != null ? fmtWall(c.arrW) : ''}${c.plat ? ` · Pl. ${c.plat}` : ''}`] : [];
    const t = c.crs === l.to ? c.arrW : c.depW ?? c.arrW;
    return { name: c.name, ll: ll(c.crs), role: mine ? 'mine' : end ? 'end' : 'stop', label: mine || end, sub: rows.length ? '' : t != null ? fmtWall(t) : '', rows };
  });
  if (!stops.length) for (const c of [l.from, l.to]) if (ll(c)) stops.push({ name: name(c), ll: ll(c), role: 'mine', label: true, sub: '', rows: c === l.from ? onRow() : offRow() });
  const card = `<p class="tm-t"><b>${esc(hcOf(l.dep) ? svcName(l.dep) : svcOp(l.dep))}</b> to ${esc(l.dep.dest)}</p>
    <p class="tm-s">${esc(name(l.from))} ${fmtWall(l.dep.depW)}${lv.dep ? ` <em class="late">+${lv.dep}</em>` : ''} → ${esc(name(l.to))} ${fmtWall(l.arr.arrW)}${lv.arr ? ` <em class="late">+${lv.arr}</em>` : ''}</p>`;
  return {
    key: `t|${l.dep.key}|${route.svc.has(l.dep.key)}|${stops.map((x) => (x.rows || []).join(';')).join('|')}`,
    lines: [{ kind: 'other', points: p.before }, { kind: 'other', points: p.after }, { kind: 'mine', points: p.mine }],
    stops, train: trainOf(l), card: splitMap() ? '' : card,
  };
}

function journeySpec(j) {
  const lines = [];
  const stops = [];
  const now = wallNow();
  j.legs.forEach((l, k) => {
    if (l.dep) lines.push({ kind: 'mine', points: trainPoints(l).mine });
    else if (ll(l.from) && ll(l.to)) lines.push({ kind: 'link', points: [ll(l.from), ll(l.to)] });
  });
  // Labels with what you need at each station: times (and the live time when it differs), platform, which train, the change
  const lives = j.legs.map((l) => (l.dep ? legLive(l) : null));
  const when = (w, late, known) => (known && late >= 1 ? `${fmtWall(w)}, now ${fmtWall(w + late * 60_000)}` : fmtWall(w));
  const what = (l) => (l.dep ? `${svcName(l.dep)} to ${l.dep.dest}` : (() => { try { const r = linkSegs(l).segs.filter((x) => !x.walk); return r.length ? r.map((x) => `${x.label}${x.lineId ? ' line' : ''}`).join(', ') : 'Walk'; } catch { return ''; } })());
  const depRow = (k) => { const l = j.legs[k]; const lv = lives[k]; if (!l.dep) return `Leave ${fmtWall(l.depW)} · ${what(l)}`; if (lv.x) return `${what(l)}: cancelled`; return `Leave ${when(l.dep.depW, lv.dep, lv.known)}${lv.plat ? ` · Pl. ${lv.plat}` : ''} · ${what(l)}`; };
  const arrRow = (k) => { const l = j.legs[k]; const lv = lives[k]; if (!l.dep) return `Arrive ${fmtWall(l.arrW)}`; return `Arrive ${when(l.arr.arrW, lv.arr, lv.arr !== null && lv.arr !== undefined)}${l.arr.plat ? ` · Pl. ${l.arr.plat}` : ''}`; };
  const add = (crs, role, rows) => { if (ll(crs) && !stops.some((s) => s.name === name(crs))) stops.push({ name: name(crs), ll: ll(crs), role, label: true, sub: '', rows }); };
  j.legs.forEach((l, k) => {
    if (k === 0) add(l.from, 'mine', [depRow(0)]);
    else {
      const wait = Math.round(((l.dep ? l.dep.depW : l.depW) - (j.legs[k - 1].dep ? j.legs[k - 1].arr.arrW : j.legs[k - 1].arrW)) / 60_000);
      add(l.from, 'change', [arrRow(k - 1), `Change · ${wait} min`, depRow(k)]);
    }
    if (k === j.legs.length - 1) add(l.to, 'mine', [arrRow(k)]);
  });
  const rail = j.legs.filter((l) => l.dep?.uid);
  const cur = rail.find((l) => now < legArr(l)) || rail.at(-1);
  return {
    key: `j|${tripKey(j)}|${rail.map((l) => route.svc.has(l.dep.key)).join('')}|${stops.map((x) => (x.rows || []).join(';')).join('|')}`,
    lines, stops, train: cur ? trainOf(cur) : null,
    card: splitMap() ? '' : `<p class="tm-t"><b>${esc(name(j.legs[0].from))} → ${esc(name(j.legs.at(-1).to))}</b></p><p class="tm-s">${fmtWall(legDep(j.legs[0]))} – ${fmtWall(legArr(j.legs.at(-1)))} · ${j.legs.length - 1 ? `${j.legs.length - 1} change${j.legs.length > 2 ? 's' : ''}` : 'Direct'}</p>`,
  };
}

// The map last put on the page, so the app can draw it natively
let mapSpec = null;
function showMap(slot, sp) {
  mapSpec = sp;
  // In the app the map is drawn natively over this page: loading the web map too would only use data
  if (window.TrakzNative?.nativeTabs) return;
  showMapWeb(slot, sp);
}

function mountMaps(el, j) {
  const slot = el.querySelector('.db-mapslot');
  if (!slot) { parkMap(); return; }
  showMap(slot, slot.dataset.map === 'train' ? trainSpec(j, route.info) : journeySpec(j));
}

window.matchMedia('(min-width: 1000px)').addEventListener('change', () => render());

// ---------- Back button / swipe back ----------
// Each page opened on top of another (results, a connection, a train's details, the map, Options) gets a
// history entry, so the phone's back gesture closes that page instead of leaving for another tab.
const nav = { depth: 0, hash: '', skip: 0 };
// Scroll positions are put back by the app (in the same frame as the page), not by the browser after it
try { if ('scrollRestoration' in history) history.scrollRestoration = 'manual'; } catch { /* old browsers */ }
/** Back to the connections at the place in the list you left them. */
const backToList = () => { const y = route.listY || 0; route.detail = null; route.info = null; route.jmap = false; render(); window.scrollTo(0, y); };
const layerDepth = () => (route.detail ? 1 : 0) + (route.info !== null && route.detail ? 1 : 0)
  + (route.jmap && route.detail ? 1 : 0) + (route.optPage ? (route.optPage === 'opts' || route.optDirect ? 1 : route.optPage === 'ops' && route.opsUnder && !route.opsUnder.direct ? 3 : 2) : 0);
function syncHistory() {
  const d = layerDepth();
  const kind = (location.hash || '#').split('/')[0];
  if (NATIVE) { nav.hash = kind; nav.depth = d; return; } // the app's Back closes layers itself (pageBack)
  if (kind !== nav.hash) { nav.hash = kind; nav.depth = d; return; } // another tab: start afresh
  if (d > nav.depth) for (let i = nav.depth; i < d; i++) history.pushState({ layer: i + 1 }, '', location.href);
  else if (d < nav.depth) { nav.skip += 1; history.go(d - nav.depth); } // closed with an on-screen back button
  nav.depth = d;
}
/** Back: close the top page. */
function popLayer() {
  if (POPS && route.optPage && route.staySheet) route.staySheet = 0;
  else if (route.optPage) { if (route.optPage === 'opts' || route.optDirect) { route.optPage = null; route.optDirect = false; if (route.showResults) { nav.depth = layerDepth(); search(true); return; } } else optUp(); }
  else if (route.detail && route.jmap) route.jmap = false;
  else if (route.detail && route.info !== null) { route.info = null; if (route.infoTab === 'live') route.infoTab = 'journey'; }
  else if (route.detail) { nav.depth = layerDepth() - 1; backToList(); return; }
  nav.depth = layerDepth();
  render();
  window.scrollTo(0, 0);
}
window.addEventListener('popstate', () => {
  if (nav.skip) {
    nav.skip -= 1;
    // The page under the one just closed still has the address of the search it was opened from: a station picked
    // meanwhile would be put back to the old one
    const { from, to } = route;
    if (nav.hash === '#route' && location.hash.startsWith('#route') && from && to && from !== to && location.hash !== routeHash(from, to)) history.replaceState(history.state, '', routeHash(from, to));
    return;
  }
  if (!route.el || route.page === 'board' || (location.hash || '#').split('/')[0] !== nav.hash) return;
  if (layerDepth() > 0) popLayer();
});

/** The journey or train open in this tab, so a reload opens it again instead of going back to the planner. */
function keepView(j) {
  try {
    if (j) sessionStorage.setItem('trakz.view', JSON.stringify({ hash: location.hash, j: plain(j), info: route.info, tab: route.infoTab, jmap: !!route.jmap }));
    else sessionStorage.removeItem('trakz.view');
  } catch { /* storage off: a reload goes to the planner */ }
}
// Read before the first render (which would clear it)
const viewAtLoad = (() => {
  // Any load of this tab at the same address (a reload, or the app reloading the page) opens it again; leaving
  // the journey clears it, so a fresh visit starts at the planner
  try { return JSON.parse(sessionStorage.getItem('trakz.view') || 'null'); } catch { return null; }
})();
async function restoreView() {
  const v = viewAtLoad;
  if (!v?.j?.legs?.length || v.hash !== location.hash) return;
  for (let i = 0; i < 100 && !state.stationByCrs.size; i++) await new Promise((r) => setTimeout(r, 100));
  const j = { ...v.j, key: tripKey(v.j), changes: v.j.legs.length - 1 };
  Object.assign(route, { held: j, detail: j.key, info: v.info ?? null, infoTab: v.tab || 'journey', jmap: !!v.jmap, stopsOpen: new Set() });
  // The pages under this one are still in the browser's history from before the reload
  nav.hash = (location.hash || '#').split('/')[0];
  nav.depth = layerDepth();
  render();
  refreshTrip(j).then(() => loadTfl(j)).catch(() => {});
}
setTimeout(() => restoreView(), 200);

// The coach strip scrolls sideways: a redraw (live updates) mustn't reset it, or cut off a swipe in progress
let stripTouch = false, renderLater = null;
document.addEventListener('touchstart', (e) => { if (e.target.closest?.('.db-strip')) stripTouch = true; }, { passive: true });
const stripUp = () => { if (!stripTouch) return; stripTouch = false; if (renderLater) { const f = renderLater; renderLater = null; setTimeout(f, 400); } };
const stripScroll = (el) => { const v = [...(el?.querySelectorAll('.db-strip') || [])].map((x) => x.scrollLeft); return () => { if (v.some(Boolean)) el.querySelectorAll('.db-strip').forEach((x, i) => { if (v[i]) x.scrollLeft = v[i]; }); }; };
document.addEventListener('touchend', stripUp, { passive: true });
document.addEventListener('touchcancel', stripUp, { passive: true });
// The station field being typed in: a search finishing behind it mustn't redraw the page and take the field away
let typing = null;
const drawAfterTyping = new Set(); // pages waiting to redraw until it's done
export const isTyping = () => !!typing?.isConnected && document.activeElement === typing;
function doneTyping() {
  typing = null;
  if (!drawAfterTyping.size) return;
  // After the tap that ended it has landed on what's there now
  setTimeout(() => { if (!isTyping()) for (const f of [...drawAfterTyping]) f(); }, 350);
}
/**
 * Redraws a page that has station fields (this one and Departures) without taking a field away from under someone:
 * while a name is being typed the redraw waits; a field only clicked into gets the cursor back.
 */
export function drawKeepingField(el, redraw, draw) {
  if (isTyping()) { drawAfterTyping.add(redraw); return; }
  drawAfterTyping.delete(redraw);
  const f = document.activeElement;
  const end = f?.matches?.('input[data-end]') && el?.contains(f) ? f.dataset.end : null;
  draw();
  if (end && !f.isConnected) el.querySelector(`input[data-end="${end}"]`)?.focus({ preventScroll: true });
}
function render() {
  drawKeepingField(route.el, render, () => {
    if (stopDrag) { stopDrag.redraw = true; return; }
    if (stripTouch) { renderLater = render; return; }
    const back = stripScroll(route.el);
    renderNow();
    back();
  });
}
function renderNow() {
  const el = route.el;
  if (POPS) optionsPop();
  if (!el || route.page === 'board') return;
  syncHistory();
  const j = route.detail && (route.rows.find((x) => tripKey(x) === route.detail) || savedTrips().find((t) => t.key === route.detail) || (route.held?.key === route.detail ? route.held : null));
  keepView(j);
  enterPage(`${route.page}|${route.detail || ''}|${route.info ?? ''}|${route.jmap ? 1 : 0}|${(!POPS && route.optPage) || ''}|${route.page === 'search' && !route.loading && !route.finding && route.rows.length ? 1 : 0}`);
  if (panelMode() && !(!POPS && route.optPage)) { renderPanel(el, j); return; }
  if (j) {
    // Remember where you were on the journey when a page opens on top of it, and go back there after
    const view = route.info !== null || route.jmap ? 'layer' : 'journey';
    if (route.lastView === 'journey' && view === 'layer' && route.lastKey === j.key) route.jY = window.scrollY;
    const back = route.lastView === 'layer' && view === 'journey' && route.lastKey === j.key;
    route.lastView = view; route.lastKey = j.key;
    renderJourney(el, j);
    if (back) { const y = route.jY || 0; requestAnimationFrame(() => window.scrollTo(0, y)); }
    return;
  }
  route.lastView = null;
  parkMap();
  if (route.page === 'home') {
    el.innerHTML = homeHtml();
    wireHome(el);
    return;
  }
  if (route.page === 'settings') {
    el.innerHTML = settingsHtml();
    wireSettings(el);
    return;
  }
  if (route.page === 'trips') {
    el.innerHTML = tripsHtml();
    wireSwipes(el);
    el.querySelectorAll('[data-fav]').forEach((b) => (b.onclick = () => {
    const r = favRoutes()[Number(b.dataset.fav)];
    if (!r) return;
    Object.assign(route, { from: r.from, to: r.to, via: r.via || null, showVia: !!r.via, showResults: true, earlier: 0, later: 0 });
    location.hash = '#route';
    search(true);
  }));
  el.querySelectorAll('[data-trip]').forEach((b) => (b.onclick = () => {
      const t = savedTrips()[Number(b.dataset.trip)];
      if (!t) return;
      route.detail = t.key;
      route.info = null;
      route.stopsOpen = new Set();
      render();
      refreshTrip(t).then(() => loadTfl({ ...t, changes: t.legs.length - 1 }));
    }));
    return;
  }
  if (!POPS && route.optPage) {
    el.innerHTML = optionsHtml();
    wireOptions(el);
    return;
  }
  renderSearch(el);
}

/** The train's full calling pattern (its stops and the line it runs along), fetched once whichever way its page
 *  was opened (a tap, a reload, a notification); the page and its map are drawn again when it arrives. */
const svcLoading = new Set();
function ensureSvc(l) {
  const key = l.dep?.key;
  if (!key || route.svc.has(key) || svcLoading.has(key) || !l.dep.uid) return;
  svcLoading.add(key);
  service(l.dep.uid, l.dep.date)
    .then((svc) => { if (svc) { route.svc.set(key, svc); return loadParts(svc, l.dep.date); } return null; })
    .catch(() => {})
    .finally(() => { svcLoading.delete(key); if (route.svc.has(key) && route.info !== null) render(); });
}

/**
 * Live times at the stops before the one you board at: the board where the train starts lists every later
 * stop with its actual times (the board at your station only lists the stops after it). Refreshed each minute.
 */
const prevLoading = new Set();
function ensurePrev(l) {
  const key = l.dep?.key;
  const svc = key && route.svc.get(key);
  if (!svc || prevLoading.has(key)) return;
  const had = route.prevS.get(key);
  if (had && Date.now() - had.at < 60_000) return;
  const o = svc.calls.find((c) => !c.isPass && c.crs && c.depW !== null && c.depW !== undefined);
  if (!o || o.crs === l.from) return;
  prevLoading.add(key);
  const want = Math.round((o.depW % 86_400_000) / 60_000);
  ldbDepartures(o.crs, o.depW - 3 * 60_000, o.depW + 3 * 60_000, true)
    .then((got) => {
      const hit = (got?.services || []).find((x) => hm(x.std) === want && (x.cp || []).some((p) => p[0] === l.from));
      route.prevS.set(key, { at: Date.now(), s: hit || null, crs: o.crs });
    })
    .catch(() => route.prevS.set(key, { at: Date.now(), s: null }))
    .finally(() => { prevLoading.delete(key); if (route.info !== null && route.prevS.get(key)?.s) render(); });
}

/** A journey (or one of its trains, or its map) in `el`. */
function renderJourney(el, j) {
    const jj = j.changes === undefined ? { ...j, changes: j.legs.length - 1 } : j;
    if (route.info !== null && jj.legs[route.info]?.dep) {
      ensureSvc(jj.legs[route.info]);
      ensurePrev(jj.legs[route.info]);
      el.innerHTML = infoHtml(jj, route.info);
      wireSaveTrain(el, jj);
      el.querySelectorAll('[data-tab]').forEach((b) => (b.onclick = () => { route.infoTab = b.dataset.tab; render(); window.scrollTo(0, 0); }));
      mountMaps(el, jj);
      return;
    }
    if (route.jmap && (!wide() || inPanel)) {
      el.innerHTML = `<header class="db-head"><div class="db-titles"><h2>Journey map</h2><p>${esc(name(jj.legs[0].from))} to ${esc(name(jj.legs.at(-1).to))}</p></div></header>
        <div class="db-mapslot full" data-map="journey"></div>`;
      mountMaps(el, jj);
      return;
    }
    el.innerHTML = detailHtml(jj);
    wireDetail(el, j);
    mountMaps(el, jj);
    return;
}

/** The planner's top: home's "Where to?" card, with From and To typed straight into it. */
function planTop(extra = '') {
  const a = state.stationByCrs.get(route.from), b = state.stationByCrs.get(route.to);
  return `<header class="jp-top"><div class="jw">
    <div class="jw-h"><h2 class="nh-h">Where to?</h2>${extra}</div>
    <div class="jw-f"><span class="jw-ln" aria-hidden="true"></span>
    <div class="bd-titlebar"><label class="bd-field bd-station"><i class="jw-d" aria-hidden="true"></i>${stationInput('from', a, 'From')}</label></div>
    ${route.via && state.stationByCrs.get(route.via) ? `<div class="bd-titlebar jp-viabar"><button type="button" class="cxc-via" data-optdirect="via"><span class="cxc-viaic" aria-hidden="true"><svg viewBox="0 0 24 24"><circle cx="12" cy="7" r="2.5"/><circle cx="12" cy="17" r="2.5"/><path d="M12 9.5v5"/></svg></span>${esc(stopsText())}</button></div>` : ''}
    <div class="bd-titlebar"><label class="bd-field bd-station"><i class="jw-d to" aria-hidden="true"></i>${stationInput('to', b, 'To')}</label></div>
    <button type="button" class="db-iconbtn jp-topswap" data-act="swap" aria-label="Swap From and To" title="Swap">${F_SWAP}</button></div></div>
  </header>`;
}

/** The planner: the form, and the connections under it once searched. */
function renderSearch(el) {
  const ready = route.showResults && route.from && route.to && route.from !== route.to;
  // One page as DB Navigator: the Single journey form, with the connections under it once searched
  const fav = ready && favRoutes().some((r) => r.from === route.from && r.to === route.to && (r.via || null) === (route.via || null));
  const mins = route.liveAt ? Math.round((wallNow() - route.liveAt) / 60_000) : null;
  el.innerHTML = `
    ${planTop(ready ? `<button class="db-iconbtn ${fav ? 'on' : ''}" data-act="fav" aria-pressed="${fav}" aria-label="${fav ? 'Remove from favourites' : 'Add to favourites'}">${STAR}</button>` : '')}
    <div class="db-search ${ready ? 'cx-results' : ''}"><div class="db-search-form">${formHtml()}</div>
    <div class="db-search-results">${ready && route.alt && route.alt.from === route.from && route.alt.to === route.to ? `<div class="lt-orig"><div><b>Alternative connections</b><span>From ${esc(name(route.from))}</span><small>Original connection: ${esc(route.alt.orig)}</small></div><button type="button" class="db-iconbtn" data-act="alt-x" aria-label="Close alternatives"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg></button></div>` : ''}${ready ? `<p class="cx-updated">${route.loading || route.finding ? 'Searching…' : mins === null ? 'Timetable' : mins < 1 ? 'Updated now' : `Updated ${mins} min${mins === 1 ? '' : 's'} ago`}</p><div class="jp-results">${listHtml()}</div>` : `<div class="jp-results">${startHtml()}</div>
    `}</div></div>`;
  wire(el);
  el.querySelector('[data-act="plan"]')?.addEventListener('click', () => el.querySelector('input')?.focus());
  el.querySelector('[data-act="alt-x"]')?.addEventListener('click', () => { route.alt = null; render(); });
  el.querySelector('[data-act="fav"]')?.addEventListener('click', () => {
    const all = favRoutes();
    const k = (r) => `${r.from}|${r.to}|${r.via || ''}`;
    const me = { from: route.from, to: route.to, via: route.via || null };
    storage.set('trakz.favRoutes', fav ? all.filter((r) => k(r) !== k(me)) : [me, ...all].slice(0, 12));
    render();
  });
}

/** Desktop (Live lists): the planner on the left and the journey picked on the right, each scrolling on its own. */
const listShown = { key: '', at: 0 };
function renderPanel(el, j) {
  const old = el.querySelector(':scope > .dk-plan');
  const keep = old ? { l: old.children[0].scrollTop, r: old.children[1].scrollTop, at: old.dataset.at } : null;
  const at = `${route.detail || ''}|${route.info ?? ''}|${route.jmap ? 'm' : ''}`;
  el.innerHTML = '<div class="dk-plan"><div class="dk-left"></div><div class="dk-right"></div></div>';
  const plan = el.firstElementChild;
  plan.dataset.at = at;
  const [L, R] = plan.children;
  // Picking a journey moves only the right side; the list settles once
  const list = `${route.from}|${route.to}|${!route.loading && !route.finding && route.rows.length ? 1 : 0}`;
  if (list !== listShown.key) { listShown.key = list; listShown.at = performance.now(); }
  L.classList.toggle('still', !!old && performance.now() - listShown.at > 1300);
  renderSearch(L);
  if (j) {
    inPanel = true;
    try { renderJourney(R, j); } finally { inPanel = false; }
    L.querySelectorAll('.conn[data-key]').forEach((c) => c.classList.toggle('sel', c.dataset.key === route.detail));
  } else {
    parkMap();
    R.innerHTML = `<div class="dk-empty"><span class="dk-emptyic" aria-hidden="true">${ICON.train}</span><p>${route.rows.length ? 'Pick a journey to see it here' : 'Your journey will show here'}</p></div>`;
  }
  if (keep) { L.scrollTop = keep.l; if (keep.at === at) R.scrollTop = keep.r; }
}

/** Greeting at the top of the planner, by the time of day on this device. */
export function greeting(h = new Date().getHours()) {
  return h >= 5 && h < 12 ? 'Good morning!' : h >= 12 && h < 18 ? 'Good afternoon!' : h >= 18 && h < 22 ? 'Good evening!' : 'Good night!';
}

// ---------- Station and stop search: a dropdown under the From / To / Via fields ----------
const STOP_MODE = (modes = []) => (modes.some((m) => /TRAM|LIGHT_RAIL/.test(m)) ? 'Tram' : modes.some((m) => /SUBWAY|METRO/.test(m)) ? 'Metro'
  : modes.some((m) => /RAIL/.test(m)) ? 'Rail' : modes.some((m) => /FERRY/.test(m)) ? 'Ferry' : modes.some((m) => /COACH/.test(m)) ? 'Coach' : 'Bus');
let sugg = null;
function suggBox() {
  if (sugg) return sugg;
  sugg = document.createElement('ul');
  sugg.id = 'jp-sugg';
  sugg.className = 'jp-sugg';
  sugg.setAttribute('role', 'listbox');
  sugg.hidden = true;
  document.body.append(sugg);
  return sugg;
}

/** A field that suggests rail stations at once, and metro, tram and bus stops after a short pause. */
export function suggest(inp, pick, { railOnly = false, trains = null } = {}) {
  inp._pick = (code) => { typing = null; pick(code); }; // the app's own station search picks through this
  const box = suggBox();
  let items = [];
  let active = -1;
  let timer = 0;
  let typed = false;
  let looking = false; // stops or trains still being looked up
  let enter = false; // Enter pressed before anything was found: take the first one that is
  const place = () => {
    const r = inp.closest('label')?.getBoundingClientRect() || inp.getBoundingClientRect();
    box.style.left = `${r.left + window.scrollX}px`;
    box.style.top = `${r.bottom + window.scrollY + 4}px`;
    box.style.width = `${Math.max(r.width, 280)}px`;
  };
  const close = () => { box.hidden = true; inp.setAttribute('aria-expanded', 'false'); active = -1; };
  const draw = (loading) => {
    if (!items.length && !loading) { close(); return; }
    box.innerHTML = items.map((x, i) => (x.train ? `<li role="option" id="jp-sugg-${i}" data-i="${i}" class="sg-train ${i === active ? 'on' : ''}" aria-selected="${i === active}">
        <span class="sg-ic">${ICON.train}</span><span class="sg-n"><b>${esc(x.n)}</b><small>${esc(x.sub)}</small></span></li>` : `<li role="option" id="jp-sugg-${i}" data-i="${i}" class="${i === active ? 'on' : ''}" aria-selected="${i === active}">
        <span class="sg-ic">${x.stop ? (STOP_MODE(x.modes) === 'Bus' || STOP_MODE(x.modes) === 'Coach' ? ICON.bus : ICON.tram) : ICON.train}</span>
        <span class="sg-n"><b>${esc(x.n)}</b>${x.stop ? `<small>${esc([STOP_MODE(x.modes), x.area].filter(Boolean).join(' · '))}</small>` : ''}</span>
        ${x.stop ? '' : `<span class="sg-c">${esc(x.c)}</span>`}
      </li>`)).join('') + (loading ? '<li class="sg-more" aria-hidden="true">Looking for metro, tram and bus stops…</li>' : '');
    place();
    box.hidden = false;
    inp.setAttribute('aria-expanded', 'true');
    if (active >= 0) inp.setAttribute('aria-activedescendant', `jp-sugg-${active}`); else inp.removeAttribute('aria-activedescendant');
    box.querySelectorAll('li[data-i]').forEach((li) => {
      // Chosen when the finger lifts: closing the list on touch-down sent the tap to what was under it (Arrivals), and
      // stopped the list being scrolled. The press itself only keeps the cursor in the field, so the list stays open.
      li.onpointerdown = (e) => e.preventDefault();
      li.onmousedown = (e) => e.preventDefault();
      li.onclick = () => choose(Number(li.dataset.i));
    });
  };
  const choose = (i) => {
    const x = items[i];
    if (!x) return;
    clearTimeout(timer);
    typed = false;
    typing = null;
    close();
    if (x.train) { inp.value = inp.defaultValue || ''; inp.blur(); x.go(); return; }
    const code = x.stop ? stopCode(x) : x.c;
    if (x.stop) ensurePlace(code);
    inp.value = x.stop ? state.stationByCrs.get(code).n : x.n;
    // Chosen: typing is done, so the cursor goes (and the phone's keyboard closes)
    inp.blur();
    pick(code);
    if (document.activeElement?.matches?.('input[data-end]') && !document.activeElement.value) return;
    if (document.activeElement?.matches?.('input[data-end]')) document.activeElement.blur();
  };
  const notFound = () => { close(); emit('toast', `No station or stop called "${inp.value}"`); };
  const update = () => {
    const q = inp.value.trim();
    typed = true;
    typing = inp;
    clearTimeout(timer);
    looking = false;
    enter = false;
    items = matchStations(q, 6);
    active = items.length ? 0 : -1;
    // A headcode or unit number: the trains it finds, first
    if (trains && trains.test(q)) {
      draw(true);
      looking = true;
      trains.find(q).then((found) => {
        if (inp.value.trim() !== q || document.activeElement !== inp) return;
        looking = false;
        items = [...found, ...items];
        active = items.length ? 0 : -1;
        if (enter && items.length) { choose(0); return; }
        if (!items.length) box.innerHTML = '';
        draw(false);
        if (!found.length) { box.innerHTML = `<li class="sg-more">No train found for ${esc(q.toUpperCase())} today</li>`; box.hidden = false; }
      });
      return;
    }
    if (q.length < 3 || railOnly) { draw(false); return; }
    draw(true);
    looking = true;
    timer = setTimeout(async () => {
      const stops = await matchStops(q);
      if (inp.value.trim() !== q || document.activeElement !== inp) return;
      looking = false;
      items = [...items, ...stops.map((p) => ({ ...p, stop: true }))];
      if (active < 0 && items.length) active = 0;
      if (enter) { if (items.length) choose(0); else notFound(); return; }
      draw(false);
    }, 220);
  };
  inp.addEventListener('input', update);
  inp.addEventListener('focus', () => { if (inp.value) inp.select(); });
  inp.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      if (box.hidden) return;
      e.preventDefault();
      active = (active + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
      draw(false);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (!box.hidden && items[active]) choose(active);
      else if (typed) {
        const st = findStation(inp.value);
        if (st) { items = [st]; choose(0); } else if (looking) enter = true; else notFound();
      }
    } else if (e.key === 'Escape') close();
  });
  inp.addEventListener('blur', () => {
    clearTimeout(timer);
    close();
    if (typing === inp) doneTyping();
    if (!typed) return;
    typed = false;
    // Typed a name and left the field: take the station if it's an exact match, else put the old name back
    const st = findStation(inp.value);
    if (inp.dataset.end.startsWith('via') && !inp.value.trim()) { pick(null); return; }
    if (st && st.n.toLowerCase() === inp.value.trim().toLowerCase()) pick(st.c);
    else inp.value = state.stationByCrs.get(route[inp.dataset.end])?.n || inp.defaultValue || '';
  });
}

function wire(el) {
  const fresh = () => { route.earlier = 0; route.later = 0; search(true); };
  el.querySelectorAll('input[data-end]').forEach((inp) => suggest(inp, (code) => {
    const end = inp.dataset.end;
    if (end === 'via' && !code) { route.via = null; fresh(); return; }
    if (end === 'via' && isStop(code)) { emit('toast', 'Via works with rail stations only'); render(); return; }
    route[end] = code;
    fresh();
  }));
  el.querySelector('[data-act="swap"]')?.addEventListener('click', () => { [route.from, route.to] = [route.to, route.from]; fresh(); });
  el.querySelector('[data-act="add-via"]')?.addEventListener('click', () => { route.showVia = true; render(); el.querySelector('input[data-end="via"]')?.focus(); });
  el.querySelector('[data-act="no-via"]')?.addEventListener('click', (e) => { e.preventDefault(); route.showVia = false; const had = route.via; route.via = route.via2; route.viaMins = route.via2Mins; route.via2 = null; route.via2Mins = 0; if (had) fresh(); else render(); });
  el.querySelectorAll('[data-mode]').forEach((b) => (b.onclick = () => { if (route.mode !== b.dataset.mode) { route.mode = b.dataset.mode; fresh(); } }));
  el.querySelector('[data-act="now"]')?.addEventListener('click', () => { route.at = null; fresh(); });
  const day = el.querySelector('[data-act="day"]');
  const time = el.querySelector('[data-act="time"]');
  const setAt = () => {
    const [h, m] = (time.value || '00:00').split(':').map(Number);
    route.at = dateWallMs(day.value) + (h * 60 + m) * 60_000;
    fresh();
  };
  if (day && time) {
  day.onchange = () => { if (day.value) setAt(); };
  // The label shows "Today" / "Sat 19 Dec"; tapping it opens the calendar
  day.closest('.jp-date')?.addEventListener('click', (e) => { if (e.target !== day) { e.preventDefault(); try { day.showPicker(); } catch { day.focus(); } } });
  time.onchange = setAt;
  }
  el.querySelector('[data-act="go"]')?.addEventListener('click', () => { route.showResults = true; fresh(); window.scrollTo(0, 0); });
  el.querySelector('[data-act="opts"]')?.addEventListener('click', () => { route.showOpts = !route.showOpts; render(); });
  el.querySelectorAll('[data-optpage]').forEach((x) => (x.onclick = () => { route.optPage = x.dataset.optpage; render(); if (!POPS) window.scrollTo(0, 0); }));
  el.querySelectorAll('[data-whendlg]').forEach((x) => x.addEventListener('click', () => openWhen({
    title: whenDialog() ? 'Date and time' : 'Date / time', at: route.at, mode: route.mode, modes: [['dep', 'Departure'], ['arr', 'Arrival']],
    min: wallDate(wallNow()), max: route.maxDate || wallDate(wallNow() + 6 * 86_400_000),
    onApply: ({ at, mode }) => { route.at = at; route.mode = mode; route.fPanel = null; fresh(); },
  })));
  el.querySelectorAll('[data-chip]').forEach((x) => (x.onclick = () => {
    const k = x.dataset.chip;
    route.opts[k] = k === 'fastest' ? route.opts.fastest === false : !route.opts[k];
    storage.set('trakz.routeOpts', route.opts);
    if (k === 'direct') fresh(); else render();
  }));
  el.querySelectorAll('[data-qopt]').forEach((x) => (x.onchange = () => {
    const k = x.dataset.qopt;
    route.opts[k] = x.checked;
    storage.set('trakz.routeOpts', route.opts);
    render();
  }));
  el.querySelectorAll('[data-qi]').forEach((x) => (x.onclick = () => { route.qInfo = route.qInfo === x.dataset.qi ? null : x.dataset.qi; render(); }));
  el.querySelectorAll('[data-optdirect]').forEach((x) => (x.onclick = () => { route.optPage = x.dataset.optdirect; route.optDirect = true; if (route.optPage === 'fastest') route.fastTab = route.mode === 'arr' ? 'arr' : 'dep'; render(); if (!POPS) window.scrollTo(0, 0); }));
  el.querySelectorAll('[data-fpanel]').forEach((x) => (x.onclick = () => { route.fPanel = route.fPanel === x.dataset.fpanel ? null : x.dataset.fpanel; render(); }));
  el.querySelector('[data-opt="direct"]')?.addEventListener('change', (e) => { route.opts.direct = e.target.checked; storage.set('trakz.routeOpts', route.opts); fresh(); });
  el.querySelector('[data-opt="minChange"]')?.addEventListener('change', (e) => { route.opts.minChange = Number(e.target.value); storage.set('trakz.routeOpts', route.opts); fresh(); });
  el.querySelectorAll('[data-more]').forEach((b) => (b.onclick = () => { route[b.dataset.more] += 2; search(); }));
  el.querySelectorAll('[data-recent]').forEach((b) => (b.onclick = () => {
    const r = storage.get('trakz.recentRoutes', [])[Number(b.dataset.recent)];
    if (!r) return;
    Object.assign(route, { from: r.from, to: r.to, via: r.via || null, showVia: !!r.via, showResults: true });
    fresh();
  }));
  el.querySelectorAll('[data-trip]').forEach((b) => (b.onclick = () => {
    const t = savedTrips()[Number(b.dataset.trip)];
    if (!t) return;
    route.detail = t.key;
    route.stopsOpen = new Set();
    render();
    refreshTrip(t).then(() => loadTfl({ ...t, changes: t.legs.length - 1 }));
  }));
  el.querySelectorAll('.conn[data-j]').forEach((li) => {
    const open = () => {
      const j = route.rows[Number(li.dataset.j)];
      if (!j) return;
      route.listY = window.scrollY;
      route.detail = tripKey(j);
      route.stopsOpen = new Set();
      render();
      window.scrollTo(0, 0);
      loadTfl(j);
    };
    li.onclick = open;
    li.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); } };
  });
}

/** A saved journey opened from the start screen: fetch its live times. */
async function refreshTrip(t) {
  const keep = route.rows;
  route.rows = [{ ...t, changes: t.legs.length - 1 }];
  await refreshLive().catch(() => {});
  route.rows = keep.length ? keep : route.rows;
  render();
}

/**
 * "Increase transfer time" (as DB Navigator): at the change after leg k, either arrive there on an earlier
 * train (same onward train) or leave on a later one (same train in). Re-planned from the timetable; the new
 * connection replaces the open one.
 */
function moreTime(j, k, kOut = k + 1) {
  const l = j.legs[k];
  const next = j.legs[kOut];
  const at = l.to;
  const out = next.from;
  const wait = next.dep.depW - l.arr.arrW;
  document.querySelector('.wd-back')?.remove();
  const back = document.createElement('div');
  back.className = 'wd-back';
  let pick = 'later';
  let busy = false;
  let note = '';
  const PIN_I = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 22s7-7 7-12a7 7 0 0 0-14 0c0 5 7 12 7 12z"/><circle cx="12" cy="10" r="2.5"/></svg>';
  const CLOCK_I = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>';
  // Built once: what you choose changes in place, so the pop-up doesn't slide in again
  const build = () => {
    back.innerHTML = `<div class="wd tt" role="dialog" aria-modal="true" aria-labelledby="tt-title">
      <div class="wd-head"><h2 id="tt-title">Increase transfer time</h2><button type="button" class="wd-x" data-tt="cancel" aria-label="Close" title="Close"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg></button></div>
      <p class="tt-line">${PIN_I}${esc(name(at))}${out !== at ? ` → ${esc(name(out))}` : ''}</p>
      <p class="tt-line">${CLOCK_I}Current transfer time: ${durShort(wait)}</p>
      <div class="tt-opts" role="radiogroup" aria-label="How to get more time">
        ${[['earlier', 'Earlier arrival at stop'], ['later', 'Later departure from stop']].map(([v, t]) => `<button type="button" role="radio" class="tt-opt" data-ttpick="${v}" aria-checked="${pick === v}"><i aria-hidden="true"></i>${t}</button>`).join('')}
      </div>
      <p class="tt-note" role="status" hidden></p>
      <div class="tt-btns"><button type="button" class="wd-now" data-tt="cancel">Cancel</button><button type="button" class="wd-accept tt-ok" data-tt="ok">Accept</button></div>
    </div>`;
  };
  const draw = () => {
    back.querySelectorAll('[data-ttpick]').forEach((x) => x.setAttribute('aria-checked', x.dataset.ttpick === pick));
    const n = back.querySelector('.tt-note'), ok = back.querySelector('[data-tt="ok"]');
    n.textContent = note; n.hidden = !note;
    ok.disabled = busy; ok.textContent = busy ? 'Searching…' : 'Accept';
  };
  const close = () => { document.removeEventListener('keydown', onKey, true); back.remove(); };
  const onKey = (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); } };
  document.addEventListener('keydown', onKey, true);
  back.addEventListener('click', async (e) => {
    if (e.target === back) { close(); return; }
    const b = e.target.closest('button');
    if (!b || busy) return;
    if (b.dataset.ttpick) { pick = b.dataset.ttpick; note = ''; draw(); return; }
    if (b.dataset.tt === 'cancel') { close(); return; }
    if (b.dataset.tt !== 'ok') return;
    busy = true; note = ''; draw();
    const found = await longerChange(j, k, kOut, pick).catch(() => null);
    busy = false;
    if (!found) { note = pick === 'later' ? `No later connection on from ${name(out)} found.` : `No earlier arrival at ${name(at)} found.`; draw(); return; }
    close();
    // In the list it takes the old one's place, and stays there: chosen for its longer change, it's rarely among the fastest
    const inList = route.rows.some((x) => tripKey(x) === tripKey(j));
    const mine = { ...(route.rows.find((x) => tripKey(x) === tripKey(found)) || found), mine: inList };
    route.rows = [...route.rows.filter((x) => ![tripKey(j), tripKey(found)].includes(tripKey(x))), mine].sort((p, q) => p.depW - q.depW || p.arrW - q.arrW);
    // The new connection in place of the old one, at the same place on the page
    const y = window.scrollY;
    route.detail = tripKey(found);
    route.info = null;
    route.stopsOpen = new Set();
    render();
    window.scrollTo(0, y);
    refreshLive().then(() => { const y2 = window.scrollY; render(); window.scrollTo(0, y2); }).catch(() => {});
    loadTfl(found);
  });
  build();
  document.body.append(back);
  back.querySelector('[data-tt="ok"]')?.focus();
}

/** The connection with a longer change after leg k: an earlier way in, or a later way on. */
async function longerChange(j, k, kOut, pick) {
  const l = j.legs[k];
  const next = j.legs[kOut];
  const at = pick === 'later' ? next.from : l.to; // across town: on from the far station, in to the near one
  const minChange = changeFloor();
  const days = (a, b) => [...new Set([wallDate(a), wallDate(b)])];
  if (pick === 'later') {
    const dest = j.legs.at(-1).to;
    const lo = next.dep.depW + 60_000;
    const hi = next.dep.depW + 4 * H;
    const dates = days(lo, hi + 6 * H);
    const [here, there] = await Promise.all([planCalls(at, dates), planCalls(dest, dates)]);
    const on = (await planDeep(at, dest, here, there, lo, hi, dates, minChange, 1)).filter((o) => o.depW > next.dep.depW && o.legs[0].kind !== 'tube' && o.legs[0].dep.key !== l.dep.key);
    const best = on.sort((p, q) => p.arrW - q.arrW || q.depW - p.depW)[0];
    return best ? journey([...j.legs.slice(0, kOut), ...best.legs]) : null;
  }
  // Earlier in: to the station you got off at (then the same way across), or straight to the one the next train
  // leaves from (Thameslink into St Pancras instead of Great Northern into King's Cross and a walk)
  const origin = j.legs[0].from ?? j.legs[0].dep?.crs;
  const across = kOut > k + 1 ? legArr(j.legs[kOut - 1]) - l.arr.arrW : 0;
  const nowReady = l.arr.arrW + across; // when you're at the next train's station now
  const hi = l.arr.arrW - 60_000;
  const lo = hi - 4 * H;
  const dates = days(lo - 6 * H, hi);
  const ends = [...new Set([at, next.from])];
  const [here, ...theres] = await Promise.all([planCalls(origin, dates), ...ends.map((e) => planCalls(e, dates))]);
  const cands = [];
  for (let e = 0; e < ends.length; e++) {
    const direct = ends[e] === next.from && ends[e] !== at;
    const ins = await planDeep(origin, ends[e], here, theres[e], lo - 2 * H, direct ? nowReady : hi, dates, minChange, 1).catch(() => []);
    for (const o of ins) {
      const last = o.legs.at(-1);
      if (last.kind === 'tube' || last.dep?.key === next.dep.key) continue;
      const ready = o.arrW + (direct ? 0 : across);
      if (ready >= nowReady || o.legs[0].dep?.key === j.legs[0].dep?.key) continue;
      if (ready + (direct ? changeTime(next.from, minChange, last.dep?.atoc, next.dep?.atoc) : 0) > next.dep.depW) continue;
      cands.push({ o, ready, legs: direct ? [...o.legs, ...j.legs.slice(kOut)] : [...o.legs, ...j.legs.slice(k + 1)] });
    }
  }
  // Fewest changes, then the one that leaves latest (the least time lost at the start), then the latest there
  const best = cands.sort((p, q) => p.o.legs.length - q.o.legs.length || q.o.depW - p.o.depW || q.ready - p.ready)[0];
  return best ? journey(best.legs) : null;
}

function wireDetail(el, j) {
  el.querySelectorAll('[data-moretime]').forEach((b) => (b.onclick = () => moreTime(j, Number(b.dataset.moretime), b.dataset.moreout ? Number(b.dataset.moreout) : undefined)));
  el.querySelectorAll('[data-act="alts"]').forEach((b) => b.addEventListener('click', () => findAlternatives(j)));
  el.querySelector('[data-act="althelp"]')?.addEventListener('click', () => {
    route.altHelp = !route.altHelp;
    if (!route.altHelp) { slide(el.querySelector('.db-altpop'), false, { done: render }); return; }
    render();
    slide(el.querySelector('.db-altpop'), true);
  });
  el.querySelector('[data-act="lt-refresh"]')?.addEventListener('click', () => refreshTrip(j).then(() => emit('toast', 'Live times updated')));
  el.querySelector('[data-act="lt-alerts"]')?.addEventListener('click', () => toggleAlerts(tripKey(j)));
  // Live tracking: open at the step you're on, and keep the times fresh while it's open
  const now = el.querySelector('.lt-step.now');
  if (now && route.ltScrolled !== route.detail) {
    route.ltScrolled = route.detail;
    // Once a leg is behind you: the step you're on goes to the top, just under the fixed header
    if (now.previousElementSibling) setTimeout(() => requestAnimationFrame(() => {
      const top = el.querySelector('.jd-stick')?.getBoundingClientRect().height || 0;
      window.scrollTo(0, Math.max(0, now.getBoundingClientRect().top + window.scrollY - top - 8));
    }), 60);
  }
  clearInterval(route.ltTimer);
  if (el.querySelector('.lt-bar')) route.ltTimer = setInterval(() => { if (route.detail === tripKey(j) && !document.hidden) refreshTrip(j); else clearInterval(route.ltTimer); }, 30_000);
  el.querySelector('[data-act="jmap"]')?.addEventListener('click', () => { route.jmap = true; render(); window.scrollTo(0, 0); });
  // Live map of one train of a saved journey under way: the train page's map, full screen
  el.querySelectorAll('[data-livemap]').forEach((b) => (b.onclick = () => {
    const k = Number(b.dataset.livemap);
    route.info = k;
    route.infoTab = 'live';
    render();
    window.scrollTo(0, 0);
    const l = j.legs[k];
    const jobs = [loadTrust(l.dep.key), loadConsist(l.dep.key)];
    if (!route.svc.has(l.dep.key)) jobs.push(service(l.dep.uid, l.dep.date).then((svc) => svc && (route.svc.set(l.dep.key, svc), loadParts(svc, l.dep.date))).catch(() => {}));
    Promise.all(jobs).then(() => { if (route.info === k) render(); });
  }));
  bindSplit(el, (i) => i.closest('[data-splitkey]')?.dataset.splitkey, () => render());
  el.querySelectorAll('[data-info]').forEach((b) => (b.onclick = async () => {
    const k = Number(b.dataset.info);
    const l = j.legs[k];
    route.info = k;
    route.infoTab = 'journey';
    render();
    window.scrollTo(0, 0);
    const jobs = [loadTrust(l.dep.key), loadConsist(l.dep.key)];
    if (l.dep.atoc === 'LE') jobs.push(loadGa());
    jobs.push(loadOps(l.dep.atoc));
    if (!route.svc.has(l.dep.key)) jobs.push(service(l.dep.uid, l.dep.date).then((svc) => svc && (route.svc.set(l.dep.key, svc), loadParts(svc, l.dep.date))).catch(() => {}));
    await Promise.all(jobs);
    if (route.info === k) render();
  }));
  el.querySelectorAll('[data-stops]').forEach((b) => (b.onclick = async () => {
    const k = b.dataset.stops;
    const at = () => (route.el || el).querySelector(`[data-stops="${CSS.escape(k)}"]`);
    const box = () => at()?.closest('.db-leg')?.querySelector('.jl-in');
    const turn = (up) => { if (motion() === 'full') at()?.querySelector('.jl-caret')?.animate?.([{ rotate: up ? '-180deg' : '180deg' }, { rotate: '0deg' }], { duration: 260, easing: 'cubic-bezier(.2, 0, 0, 1)' }); };
    if (route.stopsOpen.delete(k)) {
      b.querySelector('.jl-caret')?.classList.remove('up');
      turn(false);
      slide(b.closest('.db-leg')?.querySelector('.jl-in'), false, { done: render });
      return;
    }
    route.stopsOpen.add(k);
    render();
    turn(true);
    slide(box(), true);
    if (k.includes('.')) return; // a Tube, bus or tram ride: its stops are already here
    const l = j.legs[Number(k)];
    if (!route.svc.has(l.dep.key)) {
      const svc = await service(l.dep.uid, l.dep.date).catch(() => null);
      if (svc) { route.svc.set(l.dep.key, svc); await loadParts(svc, l.dep.date); }
      render();
      slide(box(), true);
    }
  }));
  el.querySelector('[data-act="save"]').onclick = () => {
    toggleSaved(j);
    render();
  };
  el.querySelector('[data-act="share"]').onclick = async () => {
    const text = `${name(j.legs[0].from)} → ${name(j.legs.at(-1).to)}, ${dayLabel(wallDate(j.depW))} ${fmtWall(j.depW)}–${fmtWall(j.arrW)}${j.legs.length > 1 ? ` (${viaText(j)})` : ''}`;
    // The exact journey (its trains, changes and walks) packed into the link, so it opens as this journey
    let url = `${location.origin}/#route/${encodeURIComponent(j.legs[0].from)}/${encodeURIComponent(j.legs.at(-1).to)}`;
    try { url = `${location.origin}/#shared?j=${await packJourney(plain(j))}`; } catch { /* old browser: the route only */ }
    try {
      if (typeof window.TrakzNative?.share === 'function') window.TrakzNative.share(`${text}\n${url}`);
      else if (navigator.share) await navigator.share({ title: 'Journey', text, url });
      else { await navigator.clipboard.writeText(`${text}\n${url}`); emit('toast', 'Journey copied'); }
    } catch { /* cancelled */ }
  };
}
window.addEventListener('themechange', () => render());

/**
 * Journey information for a train picked from a departures or arrivals board.
 * `x` is the board's call at `crs`; `lv` its live Darwin entry ({...entry, s}) when known.
 */
/**
 * A page's markup as plain data for the Android app, which draws it natively: elements as {t, c, h, d, l, k},
 * text as strings, icons as their paths ({t: 'svg', v: viewBox, p: [{d, f, s, w}]}).
 */
export function domTree(el) {
  const num = (e, a) => Number(e.getAttribute(a) || 0);
  const pathOf = (e) => {
    switch (e.tagName.toLowerCase()) {
      case 'path': return e.getAttribute('d') || '';
      case 'circle': { const cx = num(e, 'cx'), cy = num(e, 'cy'), r = num(e, 'r'); return `M${cx - r},${cy}a${r},${r} 0 1,0 ${2 * r},0a${r},${r} 0 1,0 ${-2 * r},0`; }
      case 'ellipse': { const cx = num(e, 'cx'), cy = num(e, 'cy'), rx = num(e, 'rx'), ry = num(e, 'ry'); return `M${cx - rx},${cy}a${rx},${ry} 0 1,0 ${2 * rx},0a${rx},${ry} 0 1,0 ${-2 * rx},0`; }
      case 'rect': {
        const x = num(e, 'x'), y = num(e, 'y'), w = num(e, 'width'), h = num(e, 'height'), r = Math.min(num(e, 'rx') || num(e, 'ry'), w / 2, h / 2);
        return r ? `M${x + r},${y}h${w - 2 * r}a${r},${r} 0 0 1 ${r},${r}v${h - 2 * r}a${r},${r} 0 0 1 ${-r},${r}h${-(w - 2 * r)}a${r},${r} 0 0 1 ${-r},${-r}v${-(h - 2 * r)}a${r},${r} 0 0 1 ${r},${-r}z` : `M${x},${y}h${w}v${h}h${-w}z`;
      }
      case 'line': return `M${num(e, 'x1')},${num(e, 'y1')}L${num(e, 'x2')},${num(e, 'y2')}`;
      case 'polyline': case 'polygon': {
        const pts = (e.getAttribute('points') || '').trim().split(/[\s,]+/).map(Number);
        let d = '';
        for (let i = 0; i + 1 < pts.length; i += 2) d += `${i ? 'L' : 'M'}${pts[i]},${pts[i + 1]}`;
        return e.tagName.toLowerCase() === 'polygon' ? `${d}z` : d;
      }
      default: return '';
    }
  };
  const icon = (svg) => {
    const p = [];
    const walk = (e, f, st, w) => {
      for (const c of e.children) {
        const cf = c.getAttribute('fill') ?? f, cs = c.getAttribute('stroke') ?? st, cw = c.getAttribute('stroke-width') ?? w;
        if (c.tagName.toLowerCase() === 'g') walk(c, cf, cs, cw);
        else { const d = pathOf(c); if (d) p.push({ d, f: cf, s: cs, w: cw }); }
      }
    };
    walk(svg, svg.getAttribute('fill'), svg.getAttribute('stroke'), svg.getAttribute('stroke-width'));
    return { t: 'svg', c: svg.getAttribute('class') || '', v: svg.getAttribute('viewBox') || '0 0 24 24', p };
  };
  const node = (e) => {
    if (e.nodeType === 3) { const t = e.textContent.replace(/\s+/g, ' '); return t.trim() ? t : null; }
    if (e.nodeType !== 1) return null;
    const tag = e.tagName.toLowerCase();
    if (tag === 'svg') return icon(e);
    if (tag === 'script' || tag === 'style' || e.hidden) return null;
    const o = { t: tag };
    if (e.parentElement) o.i = [...e.parentElement.children].indexOf(e);
    if (tag === 'input' || tag === 'select' || tag === 'textarea') {
      o.v = e.value; o.ty = e.type || ''; if (e.placeholder) o.ph = e.placeholder;
      if (e.type === 'checkbox' || e.type === 'radio') o.on = e.checked;
      if (tag === 'select') o.opts = [...e.options].map((x) => [x.value, x.text]);
      if (e === document.activeElement) o.f = true;
    }
    if (e.disabled) o.dis = true;
    if (e.getAttribute('aria-pressed')) o.pr = e.getAttribute('aria-pressed') === 'true';
    if (e.getAttribute('aria-expanded')) o.ex = e.getAttribute('aria-expanded') === 'true';
    if (tag === 'details') o.open = e.open;
    const c = (e.getAttribute('class') || '').trim().replace(/\s+/g, ' ');
    if (c) o.c = c;
    if (e.getAttribute('href')) o.h = e.getAttribute('href');
    const d = { ...e.dataset };
    if (Object.keys(d).length) o.d = d;
    const l = e.getAttribute('aria-label') || e.getAttribute('title');
    if (l) o.l = l;
    if (e.getAttribute('aria-selected')) o.sel = e.getAttribute('aria-selected') === 'true';
    const st = e.getAttribute('style');
    if (st) o.s = st;
    // (The pinned banners' wrapper is left out: the app pins them itself)
    const k = [...e.childNodes].flatMap((x) => (x.classList?.contains('db-pin') ? [...x.childNodes] : [x])).map(node).filter((x) => x !== null);
    if (k.length) o.k = k;
    return o;
  };
  return node(el);
}

/**
 * Phones: a train's title gets smaller as its stops scroll, and Map and Save move up beside it. `at` is how far
 * (0 to 1; from the page's scroll when not given); `real` sets the letters' own size, for the app to measure.
 */
export const HEAD_FULL = 156, HEAD_SMALL = 60;
function shrinkHead(h, tabs, at = null, real = false) {
  const title = h.querySelector('h2'), date = h.querySelector('.jd-date'), sum = h.querySelector('.jd-sum');
  if (!title || !h.offsetWidth) return;
  const run = HEAD_FULL - HEAD_SMALL;
  const p = at ?? (NATIVE ? 0 : Math.min(1, Math.max(0, window.scrollY / run)));
  const mix = (a, b, q = p) => a + (b - a) * q;
  const W = h.offsetWidth;
  const buttons = [...h.querySelectorAll('.jd-map')];
  title.style.fontSize = '28px';
  const w = title.offsetWidth || 1;
  const full = Math.min(1, (W - 32) / w);
  const small = Math.min(18 / 28, (W - 42 - buttons.length * 50) / w);
  const k = mix(full, small);
  const y = mix(0, 30 - 18 * small - 34);
  title.style.fontSize = real ? `${28 * k}px` : '28px';
  title.style.lineHeight = real ? `${36 * k}px` : '36px';
  title.style.transform = real ? `translateY(${y}px)` : `translateY(${y}px) scale(${k})`;
  for (const [e, dy] of [[date, -14], [sum, -34]]) if (e) { e.style.opacity = Math.max(0, 1 - p * 2); e.style.transform = `translateY(${dy * p}px)`; }
  buttons.forEach((b, i) => {
    const t = b.querySelector('span');
    const fade = Math.min(1, p * 1.6);
    Object.assign(b.style, { left: `${mix(16 + i * 114, W - 56 - (buttons.length - 1 - i) * 50)}px`, top: `${mix(100, 8)}px`, width: `${mix(104, 44)}px`, gap: `${mix(8, 0, fade)}px` });
    if (t) { t.style.opacity = Math.max(0, 1 - p * 2.2); t.style.width = `${mix(Math.min(48, t.scrollWidth || 40), 0, fade)}px`; if (p === 0) t.style.width = ''; }
  });
  const low = NATIVE && !PAGES ? HEAD_FULL : HEAD_SMALL; // app versions before 95 keep the title at its full size
  h.style.height = `${mix(HEAD_FULL, HEAD_SMALL)}px`;
  h.style.marginBottom = `${run * p}px`;
  tabs.style.top = `${low}px`;
  const pin = tabs.parentElement.querySelector(':scope > .db-pin, :scope > .db-split .db-pin');
  if (pin) pin.style.top = `${low + tabs.offsetHeight}px`;
}
if (typeof window !== 'undefined') window.addEventListener('scroll', () => {
  if (NATIVE || window.innerWidth >= 1000) return;
  const h = document.querySelector('.jd-head.sh');
  const t = h?.parentElement.querySelector(':scope > .db-tabs');
  if (t) shrinkHead(h, t);
}, { passive: true });

/** Places the tabs and banners under the header now (set below). */
let fitTabs = () => {};
export async function openTrainInfo(el, x, { crs, mode, lv, trust, quiet = false, noMap = false, cards = false, busy = null }) {
  const leg = (svc) => {
    // Where the train starts and ends (freight often starts or ends at a yard with no station code)
    const calls = svc?.calls || [];
    if (mode === 'arr') {
      const o = calls[0];
      return { from: o?.crs || o?.name || crs, to: crs, dep: { ...x, depW: o?.depW ?? o?.passW ?? x.startW ?? x.arrW ?? x.passW, plat: o?.plat || '' }, arr: { ...x, arrW: x.arrW ?? x.passW } };
    }
    const d = calls.at(-1);
    return { from: crs, to: d?.crs || d?.name || crs, dep: { ...x, depW: x.depW ?? x.passW }, arr: { ...x, arrW: d?.arrW ?? d?.passW ?? x.endW ?? x.depW ?? x.passW, plat: d?.plat || '' } };
  };
  const show = () => {
    if (!el.isConnected) return;
    const j = { legs: [leg(route.svc.get(x.key))], changes: 0, board: mode, busy };
    const l = j.legs[0];
    if (lv && mode === 'dep') {
      // Darwin's board only lists the stops after this one: add the earlier stops' times from an earlier station's board
      const pc = route.prevStops.get(x.key);
      route.live[liveKey(l)] = { e: lv, s: pc && lv.s ? { ...lv.s, pc: [...pc, ...(lv.s.pc || [])] } : lv.s };
    }
    // Only the drawing (the board's (i))
    if (cards) { el.innerHTML = splitCards(j, 0); return; }
    if (stripTouch) { renderLater = show; return; }
    const back = stripScroll(el);
    el.innerHTML = infoHtml(j, 0);
    back();
    wireSaveTrain(el, boardTrip(j), show);
    bindSplit(el, () => x.key, () => { show(); if (splitOpen.has(x.key)) window.scrollTo(0, 0); });
    el.querySelectorAll('[data-tab]').forEach((t) => (t.onclick = () => { route.infoTab = t.dataset.tab; show(); window.scrollTo(0, 0); }));
    if (noMap) {
      // The live map beside the page shows this train instead (desktop Departures)
      el.querySelectorAll('.db-side, [data-tab="map"]').forEach((n) => n.remove());
      el.querySelector('.db-split')?.classList.add('nomap');
      if (route.infoTab === 'map') { route.infoTab = 'journey'; show(); return; }
    }
    const slot = el.querySelector('.db-mapslot');
    if (slot) showMap(slot, trainSpec(j, 0)); else parkMap();
  };
  if (!quiet && !cards) { enterPage(`train|${x.key}`); route.infoTab = 'journey'; splitOpen.delete(x.key); }
  route.liveAt = lv || trust ? wallNow() : 0;
  if (trust) route.trust.set(x.key, trust);
  show();
  if (!quiet) window.scrollTo(0, 0);
  const jobs = [loadTrust(x.key), loadConsist(x.key)];
  if (x.atoc === 'LE') jobs.push(loadGa());
  jobs.push(loadOps(x.atoc));
  jobs.push((route.svc.has(x.key) ? Promise.resolve(route.svc.get(x.key)) : service(x.uid, x.date).then((s) => s && (route.svc.set(x.key, s), s)))
    // The other part of a train that divides or joins: its timetable, and its units for the coach sequence
    .then((s) => s && Promise.all([loadParts(s, x.date), loadConsists((s.as || []).map((row) => partKey(row, x.date)))])).catch(() => {}));
  await Promise.all(jobs);
  // Arrivals (or no match on the board): ask Darwin about the train's departure from where it starts
  if (!lv || mode !== 'dep') {
    const l = leg(route.svc.get(x.key));
    const t = l.dep.depW;
    const now = wallNow();
    if (t !== null && t > now - 2 * H && t < now + 4 * H) {
      const got = await ldbDepartures(l.from, t - 60_000, t + 60_000).catch(() => null);
      const s = got && matchService(got.services, t, x.dest, (n) => state.stations.find((y) => y.n === n)?.c || null);
      if (s) route.live[liveKey(l)] = { e: departureEntry(s), s };
    }
    // Started more than two hours ago: earlier stops' times from a later station's board
    if (!route.live[liveKey(l)]) {
      await loadEarlier(x, crs);
      const pc = route.prevStops.get(x.key);
      if (pc) route.live[liveKey(l)] = { e: null, s: { pc, cp: [] } };
    }
  }
  if (lv && mode === 'dep') await loadEarlier(x, crs);
  await loadDetached(leg(route.svc.get(x.key)));
  if (route.trust.has(x.key)) route.liveAt = wallNow();
  show();
  // Front or rear where it divides: once the track there is known
  for (let n = 0; n < 3 && waysLoading.size; n++) { await Promise.all(waysLoading.values()); show(); }
}

/**
 * Live times for a train's stops before `crs`, from Darwin's departure board at the earliest of those
 * stops it left in the last two hours (the board covers two hours back). [crs, name, st, et, at, x, len] rows.
 */
async function loadEarlier(x, crs) {
  const calls = (route.svc.get(x.key)?.calls || []).filter((c) => !c.isPass && c.crs);
  const here = calls.findIndex((c) => c.crs === crs);
  if (here <= 0) return;
  const now = wallNow();
  const first = calls.slice(0, here).find((c) => c.depW !== null && c.depW > now - 2 * H + 2 * 60_000 && c.depW < now + 4 * H);
  if (!first) return;
  const got = await ldbDepartures(first.crs, first.depW - 60_000, first.depW + 60_000).catch(() => null);
  const s = got && matchService(got.services, first.depW, x.dest, (n) => state.stations.find((y) => y.n === n)?.c || null);
  if (!s) return;
  const rows = [[first.crs, first.name || first.crs, s.std, s.etd, s.atd || (gone(s) && /\d/.test(s.etd || '') ? s.etd : null), s.x ? 1 : 0, s.n]];
  for (const r of s.cp || []) { rows.push(r); if (r[0] === crs) break; } // up to and including the arrival here
  route.prevStops.set(x.key, rows);
  if (route.prevStops.size > 50) route.prevStops.delete(route.prevStops.keys().next().value);
}

// ---------- The Android app's own screens use this page's journey planner (one engine for both) ----------
// Each call answers through TrakzNative.reply(id, json), as the planner works asynchronously.
if (typeof window !== 'undefined' && window.TrakzNative?.nativeTabs) {
  const legOut = (l) => {
    if (l.kind === 'tube') {
      const segs = (() => { try { return linkSegs(l).segs; } catch { return []; } })();
      return { kind: 'link', from: l.from, to: l.to, fromName: name(l.from), toName: name(l.to), depW: l.depW, arrW: l.arrW,
        steps: segs.map((x) => (x.walk ? `Walk ${x.mins} min` : x.label)).filter(Boolean) };
    }
    const lv = route.live[liveKey(l)] ? legLive(l) : null;
    return {
      kind: 'rail', from: l.from, to: l.to, fromName: name(l.from), toName: name(l.to), depW: l.dep.depW, arrW: l.arr.arrW,
      uid: l.dep.uid, date: l.dep.date, hc: l.dep.hc || '', op: svcOp(l.dep), train: svcName(l.dep), dest: name(l.dep.dest),
      plat: lv?.plat || l.dep.plat || '', arrPlat: l.arr.plat || '', bus: !!l.dep.flags?.includes('B'),
      live: lv ? { dep: lv.dep, arr: lv.arr, x: lv.x, reason: lv.reason || '', platChanged: lv.platChanged } : null,
    };
  };
  const saved = () => new Set(storage.get('trakz.trips', []).map((t) => t.key));
  const out = (j, keys = saved()) => ({ key: tripKey(j), depW: j.depW, arrW: j.arrW, changes: j.changes ?? Math.max(0, j.legs.filter((l) => l.kind !== 'tube').length - 1),
    saved: keys.has(tripKey(j)), warn: (() => { try { return riskText(j) || ''; } catch { return ''; } })(), legs: j.legs.map(legOut) });
  const api = {
    async plan(from, to, at, mode) {
      Object.assign(route, { from, to, via: null, at: at || null, mode: mode === 'arr' ? 'arr' : 'dep', earlier: 0, later: 0, showResults: true });
      await search();
      await refreshLive().catch(() => {});
      return { error: route.error || null, rows: route.rows.map((j) => out(j)) };
    },
    saved() { const keys = saved(); return savedTrips().map((t) => out({ ...t, changes: undefined }, keys)); },
    toggle(key) {
      const all = storage.get('trakz.trips', []);
      const j = route.rows.find((x) => tripKey(x) === key);
      if (all.some((t) => t.key === key)) storage.set('trakz.trips', all.filter((t) => t.key !== key));
      else if (j) storage.set('trakz.trips', [...all, plain({ ...j, alt: altOf(j) })].slice(-20));
      syncPush(); syncWatch(); syncNative();
      return saved().has(key);
    },
    async stops(uid, date, from, to) {
      const svc = await service(uid, date).catch(() => null);
      const calls = (svc?.calls || []).filter((c) => !c.isPass);
      const a = calls.findIndex((c) => c.crs === from);
      const b = calls.findIndex((c, i) => i > a && c.crs === to);
      return a < 0 || b < 0 ? [] : calls.slice(a, b + 1).map((c) => ({ crs: c.crs, name: c.name || name(c.crs), arrW: c.arrW, depW: c.depW, plat: c.plat || '' }));
    },
    stations() { return [...state.stationByCrs.values()].map((s) => [s.c, s.n]); },
    settings() { return { mode: currentMode(), exit: exitOn(), repay: repayOn(), profile: profileOn(), railNet: railNetOn(), codes: codesOn() }; },
    setSetting(k, v) {
      if (k === 'mode' && ['auto', 'light', 'dark'].includes(v)) setMode(v);
      else if (k === 'exit') { storage.set('trakz.exitInfo', !!v); syncPush(); syncWatch(); }
      else if (k === 'repay') storage.set('trakz.delayRepay', !!v);
      else if (k === 'codes') storage.set('trakz.headcodes', !!v);
      else if (k === 'railNet') storage.set('trakz.railNet', !!v);
      render();
      return api.settings();
    },
    /** A train on the live map: where it's going, who runs it, its next stop and how many coaches. */
    async trainCard(uid, date, nowW) {
      const svc = await service(uid, date).catch(() => null);
      if (!svc) return null;
      const calls = (svc.calls || []).filter((c) => !c.isPass && c.crs);
      const next = calls.find((c) => (c.arrW ?? c.depW ?? 0) >= nowW) || null;
      let coaches = 0;
      try {
        const key = `${uid}@${date}`;
        const got = await fetch(`/api/consist?keys=${encodeURIComponent(key)}`).then((r) => (r.ok ? r.json() : {}));
        const seg = segFor(got?.[key], wallNow());
        coaches = seg ? seg.u.reduce((m, u) => m + (isLoco(u) ? 0 : u[2] || 0), 0) : 0;
      } catch { /* not published */ }
      return {
        dest: calls.at(-1)?.name || name(calls.at(-1)?.crs), op: operatorName(svc.atoc), coaches,
        next: next ? { crs: next.crs, name: next.name || name(next.crs), arrW: next.arrW, depW: next.depW, plat: next.plat || '', last: next === calls.at(-1) } : null,
      };
    },
    recents() { return storage.get('trakz.recentRoutes', []); },
    // Departures, from the site's own board (board.js): the app draws what this returns
    async board(crs, view) { return (await import('./board.js')).boardApp.open(crs, view); },
    async boardModel() { return (await import('./board.js')).boardApp.model(); },
    async boardAct(name, arg) { return (await import('./board.js')).boardApp.act(name, arg); },
    async boardFilter() { return (await import('./board.js')).boardApp.filterState(); },
    // The site's page (planner, results, journeys, saved): drawn natively from its markup, taps and typing sent back
    pageVersion() { return pageWatch(); },
    page() { pageWatch(); return paint(); },
    async pageTap(path) { const e = pageEl(path); if (!e) return null; e.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true })); e.click(); await settle(); return api.page(); },
    async pageInput(path, v) { const e = pageEl(path); if (!e) return null; e.focus(); e.value = v; e.dispatchEvent(new Event('input', { bubbles: true })); await settle(); return api.page(); },
    async pageChange(path, v) {
      const e = pageEl(path); if (!e) return null;
      if (e.type === 'checkbox' || e.type === 'radio') e.checked = !!v; else e.value = v;
      e.dispatchEvent(new Event('input', { bubbles: true })); e.dispatchEvent(new Event('change', { bubbles: true }));
      await settle(); return api.page();
    },
    /** A wheel (hours, minutes) turned in the app. */
    async pageDrop(path, to) { pageEl(path)?.dispatchEvent(new CustomEvent('rowdrop', { detail: to })); await settle(); return api.page(); },
    async pageScroll(path, y) { const e = pageEl(path); if (e) e.scrollTop = y; return null; },
    async pageKey(path, key) { const e = pageEl(path); if (!e) return null; e.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true })); await settle(); return api.page(); },
    pageBlur() { document.activeElement?.blur?.(); return true; },
    /** Back inside the page (a journey, a train, Options): true when there was a layer to close. */
    async pageMap() {
      const sp = mapSpec;
      if (!sp) return null;
      const css = getComputedStyle(document.body); // as the site's own map
      return { key: sp.key, lines: await mapLines(sp), stops: sp.stops.map((x) => ({ name: x.name, ll: x.ll, role: x.role, label: !!x.label, rows: (x.rows || []).filter((r) => typeof r === 'string') })),
        accent: css.getPropertyValue('--accent').trim() || '#0A5BD3', muted: css.getPropertyValue('--line').trim() || '#8A93A3' };
    },
    /** A station chosen in the app's own search, for a From / To / Via box. */
    async pagePick(path, code) { const e = pageEl(path); if (!e?._pick) return paint(); e._pick(code); await settle(); return paint(); },
    async pageTrain() {
      const now = await trainNow(mapSpec);
      if (!now) return null;
      const css = getComputedStyle(document.body);
      return { ...now, ok: css.getPropertyValue('--ok').trim(), lateCol: css.getPropertyValue('--late').trim(), card: css.getPropertyValue('--card').trim() };
    },
    pageBack() {
      if (document.querySelector('body > .wp')) { history.back(); return true; } // Date / time, Filter
      const wd = document.querySelector('body > .wd-back:not(.op-pop)');
      if (wd) { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); return true; }
      const at = location.hash.split('/');
      if (at[0] === '#board') {
        // A train: back to what it was opened from (the board, a journey, another train)
        if (!at[3] && !cameBy) return false;
        cameBy = at[3] ? cameBy : false;
        appBack = true;
        if (history.length > 1) history.back(); else location.hash = at.slice(0, 3).join('/');
        return true;
      }
      if (layerDepth() > 0) { popLayer(); return true; }
      return false;
    },
    /** The app moves to a page: '#route', '#trips', '#board//dep' (your station), '#board/CBG/dep' or one of its trains. Stays put when it's there already. */
    async pageGo(h) {
      h = h.replace(/^#board\/\.\//, `#board/${encodeURIComponent(storage.get('trakz.boardCrs', null) || '')}/`); // '#board/./dep': the board itself, leaving its train
      const now = location.hash || '#home';
      const b = /^#board\/\/(dep|arr)$/.exec(h);
      const there = b ? new RegExp(`^#board/[^/]*/${b[1]}(/|$)`).test(now) : h.startsWith('#board/') ? now === h : now.startsWith(h);
      if (!there) {
        cameBy = false;
        const at = h.split('/');
        // One train: over its station's board, so Back goes there
        if (at[0] === '#board' && at[3]) { location.hash = at.slice(0, 3).join('/'); await settle(); }
        location.hash = h;
        await settle();
      }
      return api.page();
    },
    /** The app's pull to refresh, on Departures and Arrivals. */
    async pageRefresh() { await (await import('./board.js')).boardApp.reload(); await settle(); return api.page(); },
    // A train's page (Stops, Coach sequence), drawn natively from the site's own page
    async train(key) { return (await import('./board.js')).boardApp.train(key); },
    async trainTab(tab) { return (await import('./board.js')).boardApp.trainTab(tab); },
    async splitCards(key) { return (await import('./board.js')).boardApp.splitCards(key); },
    async trainRefresh() { return (await import('./board.js')).boardApp.trainRefresh(); },
    async trainAt(crs, key) { return (await import('./board.js')).boardApp.trainAt(crs, key); },
  };
  // Paths start at #page; -1 first means a floating part attached to the body (the station list)
  const pageEl = (path) => { const p = path || []; let e = p[0] === -1 ? document.body : document.getElementById('page'); for (const i of p[0] === -1 ? p.slice(1) : p) e = e?.children[i]; return e || null; };
  const settle = () => new Promise((r) => setTimeout(r, 120));
  // A station's board opened from a link on another page (a journey's stop): Back returns there, not Home
  let cameBy = false;
  document.addEventListener('click', (e) => { const a = e.target.closest?.('a[href^="#board/"]'); if (a) cameBy = !location.hash.startsWith('#board') && !a.getAttribute('href').split('/')[3]; }, true);
  let pageObs = null, pageVer = 0;
  const pageWatch = () => {
    const el = document.body;
    if (el && !pageObs) { pageObs = new MutationObserver(() => { pageVer += 1; }); pageObs.observe(el, { childList: true, subtree: true, characterData: true, attributes: true }); }
    return pageVer;
  };
  /**
   * The page as the browser laid it out, for the app to draw natively: every box (its place, colours, borders),
   * every run of text (its place and font) and every icon (its paths in their colours). Positions are CSS px from
   * the top of the page; fixed and sticky parts say where they stay.
   */
  const paint = () => {
    const root = document.getElementById('page');
    if (!root) return null;
    const sy = window.scrollY;
    const n = (v) => Math.round(parseFloat(v) * 100) / 100 || 0;
    const col = (c) => (!c || c === 'transparent' || /rgba\([^)]*,\s*0\)$/.test(c) ? null : c);
    const CLICK = 'a[href],button,label,input,select,textarea,summary,[data-act],[data-row],[role="tab"],[role="button"],li.conn,[data-trip],[data-fav],[data-j],[data-stay],[data-change],[data-optpage],[data-optdirect],[data-modepreset],[data-more],[data-info],[data-tab],[data-whendlg],[data-filterdlg],[data-qi],[data-help],[data-delvia],[data-swipe]';
    const bgiOk = (cs) => cs.backgroundImage && cs.backgroundImage !== 'none' && !/url\(/.test(cs.backgroundImage);
    const font = (cs) => [cs.fontFamily.split(',')[0].replace(/["']/g, '').trim(), n(cs.fontSize), Number(cs.fontWeight) || 400, cs.lineHeight === 'normal' ? 0 : n(cs.lineHeight), cs.fontStyle === 'italic' ? 1 : 0, cs.letterSpacing === 'normal' ? 0 : n(cs.letterSpacing), /tabular-nums/.test(cs.fontVariantNumeric) ? 1 : 0];
    const box = (e, cs, r, base) => {
      const o = { x: n(r.left - base.x), y: n(r.top - base.y), w: n(r.width), h: n(r.height) };
      const bg = col(cs.backgroundColor); if (bg) o.bg = bg;
      if (cs.backgroundImage && cs.backgroundImage !== 'none' && !/url\(/.test(cs.backgroundImage)) o.bgi = cs.backgroundImage;
      const b = ['Top', 'Right', 'Bottom', 'Left'].map((k) => (cs[`border${k}Style`] === 'none' ? [0, null] : [n(cs[`border${k}Width`]), col(cs[`border${k}Color`])]));
      if (b.some(([w, c]) => w && c)) o.bd = b.map(([w, c]) => (w && c ? [w, c] : 0));
      // A rotated part (carets): its own size, turned about its centre
      const tf = cs.transform;
      if (tf && tf !== 'none' && e.offsetWidth !== undefined) {
        const m = tf.match(/matrix\(([^)]+)\)/);
        if (m) {
          const [a, bb] = m[1].split(',').map(Number);
          const deg = Math.round(Math.atan2(bb, a) * 180 / Math.PI);
          if (deg) { const cx = r.left + r.width / 2, cy = r.top + r.height / 2; const w = e.offsetWidth, h = e.offsetHeight; Object.assign(o, { x: n(cx - w / 2 - base.x), y: n(cy - h / 2 - base.y), w, h, rot: deg }); }
        }
      }
      const rad = n(cs.borderTopLeftRadius); if (rad) o.rad = cs.borderTopLeftRadius.endsWith('%') ? -1 : rad;
      const rads = [cs.borderTopLeftRadius, cs.borderTopRightRadius, cs.borderBottomRightRadius, cs.borderBottomLeftRadius].map(n);
      if (rads.some((x) => x !== rads[0])) o.rads = rads;
      // Lines drawn as inset shadows: a border on top, or all round
      const ins = !o.bd && /(rgba?\([^)]*\)|color\([^)]*\)) (-?[\d.]+)px (-?[\d.]+)px ([\d.]+)px ([\d.]+)px inset/.exec(cs.boxShadow || '');
      if (ins && col(ins[1])) { const [, c, , y, , spread] = ins; if (Number(spread)) o.bd = [0, 1, 2, 3].map(() => [Number(spread), c]); else if (Number(y) > 0) o.bd = [[Number(y), c], 0, 0, 0]; }
      if (Number(cs.opacity) < 1) o.op = Number(cs.opacity);
      const sh = cs.boxShadow; if (sh && sh !== 'none') o.sh = 1;
      return o;
    };
    const pseudo = (e, which, r, base) => {
      const cs = getComputedStyle(e, which);
      if (!cs.content || cs.content === 'none' || cs.content === 'normal' || cs.display === 'none') return null;
      const bg = col(cs.backgroundColor);
      const bw = n(cs.borderTopWidth) || n(cs.borderLeftWidth) || n(cs.borderRightWidth) || n(cs.borderBottomWidth);
      if (!bg && !bw && (cs.backgroundImage === 'none')) return null;
      const w = n(cs.width), h = n(cs.height);
      if (cs.position !== 'absolute') {
        // A drawn mark in an otherwise empty box (the last stop's ring): centred, below the box's top padding
        const pcs = getComputedStyle(e);
        const word = /^"(.+)"$/.exec(cs.content)?.[1];
        if (word && which === '::before' && w && h && /flex/.test(pcs.display)) {
          // A mark with a letter in it at the start of a banner (!)
          const left = r.left + n(pcs.paddingLeft) + n(pcs.borderLeftWidth) + n(cs.marginLeft);
          const top = pcs.alignItems === 'center' ? r.top + (r.height - h) / 2 : r.top + n(pcs.paddingTop) + n(cs.marginTop);
          const o = box(e, cs, { left, top, width: w, height: h }, base);
          const cx = (paint.cx ??= document.createElement('canvas').getContext('2d'));
          cx.font = `${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
          const tw = cx.measureText(word).width, lh = cs.lineHeight === 'normal' ? n(cs.fontSize) * 1.2 : n(cs.lineHeight);
          o.k = [{ mw: 0, t: word, x: n(o.x + (w - tw) / 2), y: n(o.y + (h - lh) / 2), w: n(tw), h: n(lh), l: 1, f: font(cs), col: cs.color, dec: null, al: 'left' }];
          return o;
        }
        if (!w || !h || [...e.children].some((c) => getComputedStyle(c).display !== 'none')) return null;
        const left = pcs.justifyItems === 'center' || pcs.textAlign === 'center' ? r.left + (r.width - w) / 2 : r.left + n(pcs.paddingLeft);
        const top = pcs.alignItems === 'center' ? r.top + (r.height - h) / 2 : r.top + n(pcs.paddingTop);
        return box(e, cs, { left, top, width: w, height: h }, base);
      }
      // Moved along (a switch's knob when it's on)
      const mv = /^matrix\(1, 0, 0, 1, ([-\d.]+), ([-\d.]+)\)$/.exec(cs.transform);
      const left = (cs.left !== 'auto' ? r.left + n(cs.left) : r.right - n(cs.right) - w) + (mv ? Number(mv[1]) : 0);
      const top = (cs.top !== 'auto' ? r.top + n(cs.top) : r.bottom - n(cs.bottom) - h) + (mv ? Number(mv[2]) : 0);
      return box(e, cs, { left, top, width: w || r.width - n(cs.left) - n(cs.right), height: h || r.height - n(cs.top) - n(cs.bottom) }, base);
    };
    const svgPaint = (svg, r, base) => {
      const ic = domTree(svg);
      // An arrow turned over (its section is open): the app draws the path, so turn the path itself
      const [, , vw, vh] = (ic.v || '0 0 24 24').split(/[\s,]+/).map(Number);
      if (/^matrix\(-/.test(getComputedStyle(svg).transform)) for (const p of ic.p) if (/^[MmLl\d\s,.-]+$/.test(p.d || '')) p.d = p.d.replace(/([MmLl])([^MmLl]*)/g, (m, c, ns) => c + (ns.match(/-?(?:\d+\.?\d*|\.\d+)/g) || []).map((v, i) => (c === 'M' || c === 'L' ? (i % 2 ? vh : vw) - v : -v)).join(' '));
      const kids = [];
      const walk = (e) => { for (const c of e.children) { if (c.tagName.toLowerCase() === 'g') walk(c); else kids.push(c); } };
      walk(svg);
      ic.p.forEach((p, i) => {
        const c = kids[i]; if (!c) return;
        const cs = getComputedStyle(c);
        p.f = cs.fill === 'none' ? 'none' : cs.fill; p.s = cs.stroke === 'none' ? 'none' : cs.stroke; p.w = n(cs.strokeWidth) || 1;
        if (Number(cs.opacity) < 1) p.o = Number(cs.opacity);
      });
      return { svg: ic.p, v: ic.v, x: n(r.left - base.x), y: n(r.top - base.y), w: n(r.width), h: n(r.height), par: svg.getAttribute('preserveAspectRatio') || '' };
    };
    const walk = (e, path, base) => {
      const cs = getComputedStyle(e);
      if (cs.display === 'none' || cs.visibility === 'hidden' || e.hidden) return null;
      const r = e.getBoundingClientRect();
      if (e.tagName.toLowerCase() === 'svg') return r.width ? { ...svgPaint(e, r, base), p: path } : null;
      const o = box(e, cs, r, base);
      o.p = path;
      if (e.classList.contains('db-mapslot')) { o.map = 1; return o; }
      if (e.classList.contains('op-pop')) o.pop = 1;
      if (e.dataset?.wheel) { o.whl = n(e.scrollTop); o.syh = n(e.scrollHeight); }
      if (e.dataset?.viablock) o.via = Number(e.dataset.viablock);
      if (e.dataset?.dragvia) o.drag = Number(e.dataset.dragvia);
      if (e.dataset?.hwrow) o.via = 100 + Number(e.dataset.hwrow); // Customise home's rows: numbered apart from the stopovers
      if (e.dataset?.hwn) o.drag = 100 + Number(e.dataset.hwn);
      if (e.parentElement?.classList.contains('jp-spin')) { o.spin = 1; delete o.rot; }
      const tag = e.tagName.toLowerCase();
      if (e.matches(CLICK) || e.onclick || e.onpointerdown) o.c = 1;
      if (tag === 'a' && e.getAttribute('href')) o.hr = e.getAttribute('href');
      if (bgiOk(cs)) { o.bgs = cs.backgroundSize; o.bgp = cs.backgroundPosition; o.bgr = cs.backgroundRepeat; }
      const stk = sticky.get(e);
      if (stk) {
        // Measured where it sits in the page (stuck parts are unstuck while measuring); the app sticks it as you scroll,
        // within its parent, as the browser does
        Object.assign(o, { pos: 'sticky', pt: stk.pt, pb: stk.pb, vy: n(r.top) });
        let par = e.parentElement;
        while (par !== root && getComputedStyle(par).display === 'contents') par = par.parentElement;
        const pr = par.getBoundingClientRect();
        o.ct = n(pr.top - base.y); o.cb = n(pr.bottom - base.y);
      } else if (cs.position === 'fixed') { o.pos = 'fixed'; o.pt = cs.top === 'auto' ? null : n(cs.top); o.pb = cs.bottom === 'auto' ? null : n(cs.bottom); o.vy = n(r.top); }
      if (tag === 'input' || tag === 'select' || tag === 'textarea') {
        o.in = { end: e.dataset?.end || undefined, t: tag === 'input' ? (e.type || 'text') : tag, v: e.value, ph: e.placeholder || '', f: font(cs), col: cs.color, al: cs.textAlign, pl: n(cs.paddingLeft), pr: n(cs.paddingRight), on: e.checked || false, foc: e === document.activeElement };
        if (tag === 'select') o.in.opts = [...e.options].map((x) => [x.value, x.text]);
        if (e.disabled) o.in.dis = 1;
      }
      const sx = (cs.overflowX === 'auto' || cs.overflowX === 'scroll') && e.scrollWidth > e.clientWidth + 1;
      const clip = cs.overflow === 'hidden' || cs.overflowX === 'hidden' || sx;
      if (clip) o.clip = 1;
      // Inside a sideways list, the children are placed from its own left edge (unscrolled)
      // A page of its own over this one (Filter, Date / time), taller than the screen: it scrolls itself
      const syh = e.dataset?.wheel || (cs.position === 'fixed' || e.classList.contains('op-wd') || e.classList.contains('op-roll')) && /auto|scroll/.test(cs.overflowY) && e.scrollHeight > e.clientHeight + 1;
      const nb = sx ? { x: r.left - e.scrollLeft, y: r.top } : syh ? { x: r.left, y: r.top - e.scrollTop } : base;
      if (syh) o.syh = n(e.scrollHeight);
      if (sx) { o.sx = n(e.scrollWidth); o.x0 = n(r.left - base.x); }
      const k = [];
      for (const ps of ['::before']) { const b = pseudo(e, ps, r, nb); if (b) k.push(b); }
      [...e.childNodes].forEach((c) => {
        if (c.nodeType === 3) {
          const t = c.textContent;
          if (!t.trim() || tag === 'select' || tag === 'textarea') return;
          const rg = document.createRange(); rg.selectNodeContents(c);
          // The space beside a word next to it isn't part of this one's place
          if (!cs.whiteSpace.startsWith('pre')) { rg.setStart(c, t.length - t.trimStart().length); rg.setEnd(c, t.trimEnd().length); }
          const rects = [...rg.getClientRects()].filter((q) => q.width > 0);
          if (!rects.length) return;
          const x1 = Math.min(...rects.map((q) => q.left)), y1 = Math.min(...rects.map((q) => q.top));
          const x2 = Math.max(...rects.map((q) => q.right)), y2 = Math.max(...rects.map((q) => q.bottom));
          const txt = cs.whiteSpace.startsWith('pre') ? t : t.replace(/\s+/g, ' ');
          const tt = cs.textTransform === 'uppercase' ? txt.toUpperCase() : txt;
          // Only text that's really cut off gets a width to be cut at (the app's own letters can be a hair wider)
          const ell = cs.textOverflow === 'ellipsis' && e.scrollWidth > e.clientWidth ? n(r.right - n(cs.paddingRight) - x1) : 0;
          const run = (str, q1, q2, l) => ({ mw: ell, t: str, x: n(q1.x - nb.x), y: n(q1.y - nb.y), w: n(q2.x - q1.x), h: n(q2.y - q1.y), l, f: font(cs), col: cs.color, dec: cs.textDecorationLine !== 'none' ? cs.textDecorationLine : null, al: cs.textAlign });
          if (rects.length > 1 && !cs.whiteSpace.startsWith('pre') && cs.textTransform !== 'uppercase') {
            // Wrapped text: one run per line, each where the browser put it (a line can start after a link)
            const lines = [];
            const re = /\S+\s*/g;
            let m;
            while ((m = re.exec(t))) {
              rg.setStart(c, m.index); rg.setEnd(c, m.index + m[0].trimEnd().length);
              const q = [...rg.getClientRects()].filter((z) => z.width > 0).at(-1);
              if (!q) continue;
              const ln = lines.at(-1);
              if (ln && Math.abs(ln.top - q.top) < 2) { ln.s += m[0]; ln.r = Math.max(ln.r, q.right); ln.b = Math.max(ln.b, q.bottom); }
              else lines.push({ s: m[0], top: q.top, l: q.left, r: q.right, b: q.bottom });
            }
            lines.forEach((ln) => k.push(run(ln.s.replace(/\s+/g, ' ').trim(), { x: ln.l, y: ln.top }, { x: ln.r, y: ln.b }, 1)));
            return;
          }
          k.push(run(tt.trim(), { x: x1, y: y1 }, { x: x2, y: y2 }, rects.length));
        } else if (c.nodeType === 1) {
          const ch = walk(c, [...path, [...e.children].indexOf(c)], nb);
          if (ch) k.push(ch);
        }
      });
      for (const ps of ['::after']) { const b = pseudo(e, ps, r, nb); if (b) k.push(b); }
      // The Save bar's colour carries on below it, behind the menu
      if (e.classList.contains('jd-foot') && NATIVE) k.unshift({ x: 0, y: n(r.bottom - nb.y), w: n(root.clientWidth), h: 130, bg: cs.backgroundColor });
      if (k.length) o.k = k;
      if (e === shrink) shrunk = o;
      return o;
    };
    // A train's title shrinks as you scroll: painted at both ends, and the app moves between them
    const shrink = root.querySelector('.jd-head.sh');
    const shrinkTabs = shrink?.parentElement.querySelector(':scope > .db-tabs');
    let shrunk = null;
    const rr = root.getBoundingClientRect();
    const base = { x: rr.left, y: rr.top + sy - sy - (rr.top + sy) + rr.top };
    fitTabs();
    if (shrink && shrinkTabs) shrinkHead(shrink, shrinkTabs, 0, true);
    // Sticky parts are measured unstuck (where they sit in the page), so the app can stick them as it scrolls
    const sticky = new Map();
    for (const e of root.querySelectorAll('*')) {
      const c = getComputedStyle(e);
      if (c.position === 'sticky' && c.display !== 'contents') sticky.set(e, { pt: c.top === 'auto' ? null : n(c.top), pb: c.bottom === 'auto' ? null : n(c.bottom), was: e.style.position });
    }
    sticky.forEach((v, e) => { e.style.position = 'static'; });
    let out;
    try {
      // Under Date / time or Filter the page itself doesn't show
      out = document.querySelector('body > .wp') ? { p: [], x: 0, y: 0, w: n(rr.width), h: window.innerHeight } : walk(root, [], { x: rr.left, y: rr.top });
      const full = shrunk;
      if (full && shrinkTabs) {
        shrinkHead(shrink, shrinkTabs, 1, true);
        full.alt = walk(shrink, full.p, { x: rr.left, y: rr.top });
        full.sr = HEAD_FULL - HEAD_SMALL;
      }
    } finally {
      if (shrink && shrinkTabs) shrinkHead(shrink, shrinkTabs, 0, true); sticky.forEach((v, e) => { e.style.position = v.was; }); pageObs?.takeRecords(); }
    // Floating parts the site attaches to the body (the station list while typing) are drawn over the page
    if (out) [...document.body.children].forEach((c, i) => {
      if (c === root || c.contains(root) || c.tagName === 'SCRIPT') return;
      const ps = getComputedStyle(c).position;
      if (ps !== 'absolute' && ps !== 'fixed') return;
      const o = walk(c, [-1, i], { x: rr.left, y: rr.top });
      if (o && o.w && o.h) out.k = [...(out.k || []), o];
    });
    const [kind, , view, train] = (location.hash || '#home').split('/');
    const sheet = document.querySelector('body > .wp, body > .wd-back:not(.op-pop)') ? 'sheet' : '';
    const lay = kind === '#board' ? `#board:${storage.get('trakz.boardCrs', '')}:${view || storage.get('trakz.boardView', 'dep')}|${train || ''}||${train ? route.infoTab || '' : ''}|${sheet}|0|${!train && cameBy ? 'link' : ''}`
      : `${kind}|${(route.detail || '').replaceAll('|', '~')}|${route.info ?? ''}|${route.detail && route.info !== null ? route.infoTab || '' : ''}|${(!POPS && route.optPage) || sheet}|${route.jmap ? 1 : 0}|${(!POPS && route.staySheet) || ''}`;
    void base;
    return { bg: getComputedStyle(document.body).backgroundColor, root: out, h: n(root.scrollHeight), w: n(rr.width), sy: n(sy), vh: window.innerHeight, lay, pop: document.querySelector('body > .op-pop') ? route.optPage || '' : '', dark: document.documentElement.dataset.theme === 'dark' };
  };
  // The app paints a switch as it ends up, not on its way there
  document.head.append(Object.assign(document.createElement('style'), { textContent: '.sw::after { transition: none !important; }' }));
  window.trakzApp = {
    run(id, fn, args) {
      Promise.resolve().then(() => api[fn](...(args || [])))
        .then((r) => window.TrakzNative.reply(id, JSON.stringify(r ?? null)))
        .catch((e) => window.TrakzNative.reply(id, JSON.stringify({ error: String(e?.message || e) })));
    },
  };
}

// Tabs under a page's header (Stops / Coach sequence) stick right below it, however tall the header is; then the train's banners
(() => {
  let queued = false;
  // A journey's pills hold their whole text: where a row is too long, headcodes go first, then the line icons, then the
  // walking figures; a row that still doesn't fit takes a second line
  const fitPills = () => document.querySelectorAll('.lx-legs,.jd-bars').forEach((x) => {
    const w = x.clientWidth;
    if (!w || x._fit === w) return;
    x._fit = w;
    const end = () => { const z = x.lastElementChild; return z.offsetLeft + z.offsetWidth - x.firstElementChild.offsetLeft; }; // (sizes before any animation)
    let k = 0;
    x.classList.remove('f1', 'f2', 'f3', 'f4');
    while (k < 4 && x.lastElementChild && end() > w + 0.5) { k += 1; x.classList.add(`f${k}`); }
  });
  document.fonts?.ready?.then(() => { document.querySelectorAll('.lx-legs,.jd-bars').forEach((x) => { x._fit = 0; }); fitPills(); });
  const fit = () => {
    queued = false;
    fitPills();
    document.querySelectorAll('.db-tabs').forEach((t) => {
      const head = t.parentElement?.querySelector(':scope > .db-head');
      if (head?.classList.contains('sh') && window.innerWidth < 1000) { shrinkHead(head, t); return; }
      if (!head || getComputedStyle(head).position !== 'sticky') { t.style.top = ''; return; }
      const top = (parseFloat(getComputedStyle(head).top) || 0) + head.offsetHeight;
      if (t.style.top !== `${top}px`) t.style.top = `${top}px`;
      const pin = t.parentElement.querySelector(':scope > .db-pin, :scope > .db-split .db-pin');
      const under = top + t.offsetHeight;
      if (pin && pin.style.top !== `${under}px`) pin.style.top = `${under}px`;
      // Where the pinned part ends: the map beside the stops (wide screens) starts below it
      const end = `${under + (pin?.offsetHeight || 0)}px`;
      if (t.parentElement.style.getPropertyValue('--pin-end') !== end) t.parentElement.style.setProperty('--pin-end', end);
    });
  };
  fitTabs = fit;
  const later = () => { if (!queued) { queued = true; requestAnimationFrame(fit); } };
  addEventListener('resize', later);
  const start = () => { const p = document.getElementById('page'); if (p) new MutationObserver(later).observe(p, { childList: true, subtree: true }); later(); };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
  window.addEventListener('resize', later);
})();
