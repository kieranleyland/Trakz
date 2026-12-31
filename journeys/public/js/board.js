// Departures and arrivals at a station, laid out like a travel-planner app's station board.
// Timetable from Trakz; live times from Darwin (departures) and TRUST (both), refreshed every
// 30 seconds while Live is on.
import { isLoco } from './fleet.js';
import { state, emit } from './state.js';
import { esc, operatorName, fmtWall, wallNow, wallDate, dateWallMs, toWall, ukOffsetMs, storage, MINOR_DELAY_MIN, MAJOR_DELAY_MIN, slide, enterPage } from './util.js';
import { isStop, ensurePlace } from './places.js';
import { LINE_COLOURS, tflStatus } from './tfl.js';
import { loadUsual, usualLoad } from './ops.js';
import { stationCalls, withoutReplaced, stationOthers, ttIndex, service, trainsByHeadcode } from './timetable.js';
import { ldbDepartures, matchService, departureEntry, terminates, partEnds, gainsCoaches, patternChange, patternWords, patternLabel, shortReason, causeOnly, alteration } from './ldb.js';
import { suggest, drawKeepingField, trainCat, endsHtml, gainsBtn, GAINS, ICON, PERSON, openTrainInfo, domTree, kindHeader, modeBtn, svcIcon, svcName, hcOf, destHtml, shorterThanPlanned, segFor, loadC2c, c2cShort, isExpress, isShip, modesPageHtml, wireModesPage, MODE_NAMES } from './route.js';
import { parkMap } from './trainmap.js';
import { trustReason } from './reasons.js';
import { openWhen, whenDialog } from './when.js';

const H = 3_600_000;
const EVERY = 30_000;
const b = {
  el: null, crs: null, mode: storage.get('trakz.boardMode', 'dep'), at: null, span: 2, early: 0,
  calls: [], ldb: {}, tt: new Map(), trust: {}, msgs: [], tflInfo: null, panel: null, filter: { before: null, after: null, op: null }, viaAt: { before: null, after: null }, others: [],
  show: { pax: true, bus: true, pass: false, freight: false, ecs: false, ...storage.get('trakz.boardShow', {}) },
  train: null, pushed: false, scroll: 0, live: storage.get('trakz.boardLive', true), timer: null, tick: null, updated: 0, loading: false, error: null, seq: 0,
};

const center = () => b.at ?? wallNow();
// One board for departures and arrivals: a train leaving is a departure; one ending here is an arrival
const ROWS = { dep: true, arr: true, ...storage.get('trakz.boardRows', {}) };
/** Departures or Arrivals (the switch at the top). Arrivals lists every train that arrives here, by its arrival time. */
const VIEW = { v: storage.get('trakz.boardView', 'dep') === 'arr' ? 'arr' : 'dep' };
const has = (w) => w !== null && w !== undefined;
const rowMode = (x) => (has(x.passW) ? 'dep' : VIEW.v === 'arr' ? 'arr' : 'dep');
const timeOf = (c) => c.passW ?? (VIEW.v === 'arr' ? c.arrW ?? c.depW : c.depW ?? c.arrW);
/** A passing train; "about" when its time here is worked out from other trains (its own schedule doesn't list it). */
const passesWord = (x) => (x.flags.includes('A') ? 'Passes about' : 'Passes');
/** Kind of movement, for the "show" settings. */
const kindOf = (x) => (x.flags.includes('F') ? 'freight' : x.flags.includes('E') ? 'ecs' : x.passW !== null && x.passW !== undefined ? 'pass' : x.flags.includes('B') ? 'bus' : 'pax');
// One switch for everything that isn't a passenger call here: passing trains, freight and trains not in service
const SHOW = [['pass', 'Passing trains']];
const WIND_I = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 8h10.5a2.5 2.5 0 1 0-2.4-3.2M3 12h15.5a2.5 2.5 0 1 1-2.4 3.2M3 16h8a2.5 2.5 0 1 1-2.4 3.2"/></svg>';
const withOthers = (s) => ({ ...s, freight: !!s.pass, ecs: !!s.pass });
// Means of transport on the board (as in the journey planner)
const RAIL_KEYS = ['express', 'stopping', 'rrb', 'metro', 'ferry'];
const STOP_KEYS = ['metro', 'bus', 'tram', 'ferry'];
const ALL_MODES = { express: true, stopping: true, rrb: true, metro: true, bus: true, tram: true, ferry: true };
b.show = withOthers(b.show);
b.modes = { ...ALL_MODES, ...(b.show.pax === false ? { express: false, stopping: false } : {}), ...(b.show.bus === false ? { rrb: false } : {}), ...storage.get('trakz.boardModes', {}) };
/** The means of transport a timetable call is. */
const modeOf = (x) => (isShip(x) ? 'ferry' : x.flags.includes('B') ? 'rrb' : x.atoc === 'TW' ? 'metro' : isExpress(x) ? 'express' : 'stopping');
const wantOthers = () => b.show.pass || b.show.freight;
const lateCls = (v) => (v >= MAJOR_DELAY_MIN ? 'late' : v >= MINOR_DELAY_MIN ? 'warn' : 'ok');

// ---- Desktop: the live map beside the board, showing the trains on it ----
const MAP_ORIGIN = location.origin;
// The map's background follows light / dark mode here
new MutationObserver(() => {
  mapFrame?.contentWindow?.postMessage({ trakz: 'theme', theme: document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light' }, MAP_ORIGIN);
}).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
const wide = matchMedia('(min-width: 1000px)');
let mapFrame = null;
let mapSent = '';
function splitMap(on, send = true) {
  const show = on && wide.matches;
  document.documentElement.classList.toggle('split-map', show);
  if (!show) return;
  if (!mapFrame) {
    const aside = document.createElement('aside');
    aside.className = 'bd-map';
    aside.setAttribute('aria-label', 'Live map of the trains on this board');
    mapFrame = document.createElement('iframe');
    mapFrame.title = 'Trakz live map';
    mapFrame.src = `${MAP_ORIGIN}/map/?embed=1&theme=${document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light'}#map`;
    aside.append(mapFrame);
    document.body.append(aside);
    mapSent = '';
  }
  if (send) sendMap();
}
/** Tell the map which station and which trains: the rows on the board, with its filters. */
function sendMap() {
  if (!mapFrame || !document.documentElement.classList.contains('split-map')) return;
  let msg;
  if (isStop(b.crs)) {
    const st = state.stationByCrs.get(b.crs);
    msg = { trakz: 'board', crs: null, at: st ? [st.la, st.lo] : null, keys: [] };
  } else {
    const rows = b.crs ? visible().filter((x) => !status(x)?.x) : [];
    const runs = new Map();
    for (const x of rows) { if (!runs.has(x.hc)) runs.set(x.hc, []); runs.get(x.hc).push([timeOf(x) - 2 * H, timeOf(x) + 2 * H]); }
    // Labels for the map, as the journey map: the train and where it goes, then its time here (and the live time) and platform
    const labels = rows.map((x) => {
      const rm = rowMode(x);
      const st = status(x);
      const l = rm === 'dep' ? b.ldb[x.key] : null;
      const plat = l?.plat || x.plat || '';
      const t = timeOf(x);
      const live = st?.text && st.text !== fmtWall(t) ? `, ${/^\d/.test(st.text) ? `now ${st.text}` : st.text.toLowerCase()}` : '';
      const passing = x.passW !== null && x.passW !== undefined;
      return [x.key, x.hc || '', `${x.hc ? `${x.hc} ` : ''}${rm === 'dep' ? 'to' : 'from'} ${rm === 'dep' ? x.dest : x.origin}`,
        `${passing ? passesWord(x) : rm === 'dep' ? 'Leaves' : 'Arrives'} ${fmtWall(t)}${live}${plat ? ` · Pl. ${plat}` : ''}`];
    });
    msg = { trakz: 'board', crs: b.crs, keys: b.crs ? rows.map((x) => x.key) : null, runs: [...runs], labels };
  }
  const text = JSON.stringify(msg);
  if (text === mapSent) return;
  mapSent = text;
  mapFrame.contentWindow?.postMessage(msg, MAP_ORIGIN);
}
addEventListener('message', (e) => {
  if (e.origin !== MAP_ORIGIN || !mapFrame || e.source !== mapFrame.contentWindow) return;
  const m = e.data || {};
  if (m.trakz === 'ready') { mapSent = ''; if (b.train) { const x = [...b.calls, ...b.others].find((y) => y.key === b.train); if (x) mapFrame.contentWindow?.postMessage({ trakz: 'train', key: x.key, hc: x.hc || null, crs: b.crs }, MAP_ORIGIN); } else sendMap(); }
  else if (m.trakz === 'station' && typeof m.crs === 'string' && state.stationByCrs.has(m.crs) && m.crs !== b.crs && b.el) location.hash = `#board/${m.crs}/${VIEW.v}`;
  else if (m.trakz === 'train' && b.el) {
    // By its schedule; a train not yet linked to one, by headcode (the board's train with it nearest now)
    const all = [...b.calls, ...b.others];
    let x = typeof m.key === 'string' ? all.find((y) => y.key === m.key) : null;
    if (!x && typeof m.hc === 'string') {
      const now = wallNow();
      x = all.filter((y) => y.hc === m.hc && timeOf(y) !== null).sort((p, q) => Math.abs(timeOf(p) - now) - Math.abs(timeOf(q) - now))[0] || null;
    }
    if (!x || x.key === b.train) return;
    if (!b.train) b.scroll = window.scrollY;
    b.pushed = !b.train;
    const to = `${boardHash()}/${encodeURIComponent(x.key)}`;
    if (b.train) location.replace(to); else location.hash = to;
  }
  else if (m.trakz === 'close' && b.train) {
    if (b.pushed) history.back(); else location.hash = boardHash();
  }
  else if (m.trakz === 'open' && typeof m.href === 'string' && m.href.startsWith(`${location.origin}/`)) location.href = m.href;
});
wide.addEventListener('change', () => splitMap(!!b.el));
addEventListener('themechange', () => { if (mapFrame) { mapFrame.parentElement.remove(); mapFrame = null; splitMap(!!b.el); } });

// ---- Desktop: keep the screen awake while the board is open (Screen Wake Lock, where the browser has it) ----
const desktop = matchMedia('(pointer: fine) and (min-width: 1000px)');
let wake = null;
async function keepAwake(on) {
  try {
    if (on && desktop.matches && !wake && document.visibilityState === 'visible' && navigator.wakeLock) {
      wake = await navigator.wakeLock.request('screen');
      wake.addEventListener('release', () => { wake = null; });
    } else if (!on && wake) { await wake.release(); wake = null; }
  } catch { wake = null; /* refused (battery saver, permissions): the screen sleeps as usual */ }
}
// The browser lets go of the lock when the tab is hidden: take it again on coming back
document.addEventListener('visibilitychange', () => { if (b.el) keepAwake(true); });

export function closeBoard() {
  keepAwake(false);
  splitMap(false);
  clearInterval(b.timer);
  clearInterval(b.tick);
  b.timer = null;
  b.tick = null;
  b.el = null;
}

export async function openBoard(el, crs, mode, train) {
  b.el = el;
  // Departures and Arrivals are a page each
  const view = mode === 'arr' || mode === 'dep' ? mode : VIEW.v;
  const turned = view !== VIEW.v;
  if (turned) {
    VIEW.v = view;
    storage.set('trakz.boardView', VIEW.v);
    // The filter station follows the page: calling after here for departures, before here for arrivals
    const via = b.filter.before || b.filter.after;
    if (via) { b.filter.before = view === 'arr' ? via : null; b.filter.after = view === 'arr' ? null : via; b.viaAt = {}; }
  }
  b.mode = 'dep'; // stops (buses, trams): departures; stations: departures and arrivals together
  const saved = storage.get('trakz.boardCrs', null);
  const known = (c) => c && (state.stationByCrs.has(c) || (isStop(c) && ensurePlace(c)));
  const code = known(crs) ? crs : known(saved) ? saved : null;
  if (code && code !== saved) storage.set('trakz.boardCrs', code); // the station you last looked at, however you got there
  if (code && code !== b.crs) { const u = storage.get('trakz.stationUse', {}); u[code] = (u[code] || 0) + 1; storage.set('trakz.stationUse', u); }
  if (code !== b.crs) { b.crs = code; b.at = null; b.span = 2; b.early = 0; b.calls = []; b.ldb = {}; b.ends = new Set(); b.endsChecked = new Set(); b.tt = new Map(); b.trust = {}; b.consist = {}; b.stopRows = []; b.stopName = null; b.msgs = []; b.tflInfo = null; b.filter = { before: null, after: null, op: null }; b.viaAt = { before: null, after: null }; b.panel = null; b.others = []; }
  let key = null;
  try { key = train ? decodeURIComponent(train) : null; } catch { /* bad link */ }
  const leaving = b.train && !key;
  b.train = key;
  if (key) {
    // A train's journey information, opened from a row (or a shared link)
    if (![...b.calls, ...b.others].some((x) => x.key === key) && b.crs) await load();
    // A link to a train later (or earlier) than the board shows, such as the part of a train that divides: move the board to it
    if (![...b.calls, ...b.others].some((x) => x.key === key) && b.crs && !isStop(b.crs)) {
      const r = (await stationCalls(b.crs, [key.split('@')[1]]).catch(() => [])).find((x) => x.key === key);
      if (r) { b.at = r.depW ?? r.arrW; await load(); }
    }
    schedule();
    if (b.train === key) await showTrain(false);
    return;
  }
  parkMap();
  if (leaving && b.calls.length) {
    // Back from a train: the board as it was, where it was
    render();
    window.scrollTo(0, b.scroll);
    schedule();
    refresh().then(render);
    return;
  }
  b.pushed = false;
  render();
  window.scrollTo(0, 0);
  if (b.crs) await load();
  if (turned && (b.filter.before || b.filter.after)) { await loadVia(); render(); }
  schedule();
}

const crsHash = (c) => (c ? (isStop(c) ? encodeURIComponent(c) : c) : '');
const boardHash = () => `#board/${crsHash(b.crs)}${b.crs ? `/${VIEW.v}` : ''}`;
/** Which of the two pages the board shows (the menu marks it). */
export const boardView = () => VIEW.v;

/** Journey information for the open train, with live times when known. */
async function showTrain(quiet) {
  const x = [...b.calls, ...b.others].find((y) => y.key === b.train);
  if (!x || !b.el) { b.train = null; render(); return; }
  splitMap(true, false);
  const onMap = document.documentElement.classList.contains('split-map');
  if (onMap && mapFrame) { mapSent = ''; mapFrame.contentWindow?.postMessage({ trakz: 'train', key: x.key, hc: x.hc || null, crs: b.crs }, MAP_ORIGIN); }
  const seats = rowMode(x) === 'dep' ? b.ldb[x.key]?.s : null;
  const level = busyLevel(seats, x);
  await openTrainInfo(b.el, x, {
    busy: level ? { level, word: OCC_WORD[level], usual: busyLevelLive(seats) ? null : {}, train: x.atoc } : null,
    crs: b.crs, mode: rowMode(x), lv: rowMode(x) === 'dep' ? b.ldb[x.key] : null, trust: b.trust[x.key], quiet, noMap: onMap,
  });
}

function schedule() {
  clearInterval(b.timer);
  clearInterval(b.tick);
  b.timer = null;
  if (b.live && b.crs) b.timer = setInterval(() => { if (document.visibilityState === 'visible') refresh().then(() => (b.train ? showTrain(true) : render())); }, EVERY);
  // Keep "updated N s ago" honest
  b.tick = setInterval(() => { const t = b.el?.querySelector('[data-updated]'); if (t) t.textContent = updatedText(); }, 5_000);
}

function updatedText() {
  if (!b.updated) return b.live ? 'Live: connecting…' : 'Timetable';
  const s = Math.round((Date.now() - b.updated) / 1000);
  return `Updated ${s < 10 ? 'just now' : s < 60 ? `${s} s ago` : `${Math.round(s / 60)} min ago`}`;
}

async function load() {
  const seq = ++b.seq;
  b.loading = true;
  b.error = null;
  render();
  if (isStop(b.crs)) {
    await loadStop(seq);
    b.loading = false;
    if (seq === b.seq) render();
    return;
  }
  try {
    const { dates = [], ahead = [] } = await ttIndex();
    const all = new Set([...dates, ...ahead]);
    const c = center();
    const want = [wallDate(c - 86_400_000), wallDate(c), wallDate(c + 86_400_000)].filter((d) => all.has(d));
    const [calls, others] = await Promise.all([stationCalls(b.crs, want, { ecs: true }), wantOthers() ? stationOthers(b.crs, want).catch(() => []) : []]);
    if (seq !== b.seq) return;
    b.calls = withoutReplaced(calls);
    b.others = others;
    b.loading = false;
    render();
    await refresh();
  } catch (err) {
    b.error = err.message || 'unavailable';
  }
  b.loading = false;
  if (seq === b.seq) render();
}

// "Now": the last train that has already gone is kept at the top of the list
const PAST_SHOWN = 1;
const nowMode = () => b.at === null && !b.early;
/** Has this train already left (departures) or arrived (arrivals)? */
function isPast(x) {
  const st = status(x);
  if (st?.done) return true;
  const t = timeOf(x);
  return t !== null && t !== undefined && t + (st?.late > 0 ? st.late : 0) * 60_000 < wallNow() - 60_000;
}
/** When the train actually left / arrived (or is expected to): the timetabled time plus its lateness. */
const actualOf = (x) => { if (x.w !== undefined) return x.rw ?? x.w; const st = status(x); return timeOf(x) + (Number.isFinite(st?.late) ? st.late : 0) * 60_000; };
const keepLastPast = (list, past) => {
  const gone = list.filter(past);
  // The last ones to actually go (a late 08:30 leaving at 08:42 is after an 08:35 on time); not cancelled ones
  const keep = new Set(gone.filter((x) => !(x.w !== undefined ? x.x : status(x)?.x)).sort((p, q) => actualOf(p) - actualOf(q)).slice(-PAST_SHOWN));
  return list.filter((x) => !gone.includes(x) || keep.has(x));
};

/**
 * Taken out of the timetable in advance (Boxing Day, engineering works): there is no such train today, so it isn't
 * listed, as on National Rail's boards. One that National Rail does show as cancelled is a real cancellation.
 */
const withdrawn = (x) => !!x.flags?.includes('C') && !b.ldb[x.key]?.x;
/** Why the list is empty. */
function emptyText() {
  if (b.filter.before || b.filter.after || b.filter.op) return 'No trains match the filter in this time range.';
  if (modesText() !== 'All') return 'No trains for the means of transport chosen in this time range.';
  const day = wallDate(center());
  const calls = b.calls.filter((x) => ['pax', 'bus'].includes(kindOf(x)) && has(timeOf(x)) && wallDate(timeOf(x)) === day);
  if (calls.length && calls.every(withdrawn)) {
    return `No planned service ${day === wallDate(wallNow()) ? 'today' : `on ${new Date(dateWallMs(day)).toLocaleDateString('en-GB', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'long' }).replace(',', '')}`}.`;
  }
  return 'No trains in this time range.';
}

function visible({ all = false } = {}) {
  const c = center();
  const from = c - (nowMode() ? 3 * H : 10 * 60_000 + b.early * H);
  const to = c + b.span * H;
  const { op } = b.filter;
  const list = [...b.calls, ...(wantOthers() ? b.others : [])].filter((x) => {
    const t = timeOf(x);
    if (t === null || t === undefined || t < from || t > to) return false;
    if (!all && withdrawn(x)) return false;
    const k = kindOf(x);
    if (k === 'pax' || k === 'bus' ? !b.modes[modeOf(x)] : !b.show[k]) return false;
    if (op && x.atoc !== op) return false;
    // Departures: not trains that end here; Arrivals: not trains that start here
    if (!has(x.passW) && (VIEW.v === 'arr' ? !has(x.arrW) : !has(x.depW))) return false;
    // Calling before / after: the train calls at that station earlier / later than here
    for (const dir of ['before', 'after']) {
      if (!b.filter[dir] || !b.viaAt[dir]) continue;
      const v = b.viaAt[dir].get(x.key);
      if (v === undefined || v === null || (dir === 'after' ? v <= t : v >= t)) return false;
    }
    return true;
  })
    .sort((p, q) => timeOf(p) - timeOf(q));
  return nowMode() && !all ? keepLastPast(list, isPast) : list;
}

let crsByName = null;
const destCrsOf = (n) => {
  if (!crsByName) { crsByName = new Map(); for (const [c, st] of state.stationByCrs) crsByName.set(st.n, c); }
  return crsByName.get(n) || null;
};

// ---- Metro, tram, bus and ferry stops (Transitous) ----
const STOP_KINDS = [['bus', 'Buses', /BUS|COACH/], ['tram', 'Trams', /TRAM|LIGHT_RAIL|CABLE|FUNICULAR|AERIAL/], ['metro', 'Underground and metro', /SUBWAY|METRO/], ['ferry', 'Ferries', /FERRY/]];
const stopKind = (m) => (STOP_KINDS.find(([, , re]) => re.test(m || '')) || STOP_KINDS[0])[0];
const utcOfWall = (w) => w - ukOffsetMs(w - ukOffsetMs(w));

/** Departures (or arrivals) at a stop, from the time on the board on, as far as the board reaches. */
async function loadStop(seq = b.seq) {
  const st = state.stationByCrs.get(b.crs);
  if (!st) return;
  const c = center();
  const from = c - (nowMode() ? H : 10 * 60_000 + b.early * H);
  const to = c + b.span * H;
  const rows = [];
  let t = from;
  try {
    // Up to a few pages: each answer covers at least two hours or 60 services
    for (let k = 0; k < 4 && t < to; k++) {
      const r = await fetch(`/api/stoptimes?at=${st.la},${st.lo}&name=${encodeURIComponent(st.n.split(',')[0])}&time=${new Date(utcOfWall(t)).toISOString()}${b.mode === 'arr' ? '&arr=1' : ''}`);
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error || `error ${r.status}`);
      if (d.stop?.name) b.stopName = d.stop.name;
      const got = (d.list || []).map((x) => ({ ...x, w: toWall(Date.parse(x.t)), rw: x.rt ? toWall(Date.parse(x.rt)) : null }));
      if (!got.length) break;
      rows.push(...got);
      const last = Math.max(...got.map((x) => x.w));
      if (last <= t) break;
      t = last + 60_000;
    }
    if (seq !== b.seq) return;
    // London: Tube and DLR trains from TfL's live predictions (departures, around now only)
    const tube = b.mode === 'dep' && Math.abs(c - wallNow()) < 30 * 60_000 ? await tflTrains(st).catch(() => []) : [];
    if (tube.length) rows.splice(0, rows.length, ...rows.filter((x) => !/London Underground|Docklands/i.test(x.agency)), ...tube);
    if (seq !== b.seq) return;
    const seen = new Set();
    b.stopRows = rows.filter((x) => { const k = `${x.route}|${x.head}|${x.t}`; if (seen.has(k)) return false; seen.add(k); return true; }).sort((p, q) => p.w - q.w);
    b.updated = Date.now();
  } catch (err) {
    if (seq === b.seq) b.error = err.message || 'unavailable';
  }
}

const LINE_NAME = { 'hammersmith-city': 'Hammersmith & City', 'waterloo-city': 'Waterloo & City', dlr: 'DLR' };
const lineName = (id) => LINE_NAME[id] || id.replace(/(^|-)(\w)/g, (m, d, ch) => `${d ? ' ' : ''}${ch.toUpperCase()}`);
/** Next Tube and DLR trains at the station nearest a London stop (within 300 m), as stop board rows. */
async function tflTrains(st) {
  if (!(st.la > 51.2 && st.la < 51.8 && st.lo > -0.7 && st.lo < 0.4)) return [];
  const near = await fetch(`/api/tfl/near?at=${st.la.toFixed(5)},${st.lo.toFixed(5)}`).then((r) => (r.ok ? r.json() : []));
  if (!near?.length) return [];
  const list = await fetch(`/api/tfl/arrivals?stop=${encodeURIComponent(near[0].id)}`).then((r) => (r.ok ? r.json() : []));
  const now = wallNow();
  return (list || []).filter((a) => a.dest || (a.towards && !/check front/i.test(a.towards))).map((a) => {
    const w = Math.round((now + a.t * 1000) / 60_000) * 60_000;
    return { w, rw: null, live: true, mode: a.line === 'dlr' ? 'METRO' : 'SUBWAY', route: lineName(a.line), head: (a.dest || a.towards || '').replace(/ (Underground|DLR) Station$/, ''), colour: LINE_COLOURS[a.line] || null, text: a.line === 'circle' || a.line === 'hammersmith-city' ? '#000' : '#fff', agency: 'TfL', track: (a.plat || '').replace(/^.*Platform\s*/i, ''), x: false, tfl: true };
  });
}

const stopPast = (x) => (x.rw ?? x.w) < wallNow() - 30_000;
function stopVisible() {
  const c = center();
  const from = c - (nowMode() ? H : 10 * 60_000 + b.early * H);
  const to = c + b.span * H;
  const list = (b.stopRows || []).filter((x) => x.w >= from && x.w <= to && b.modes[stopKind(x.mode)]);
  return nowMode() ? keepLastPast(list, stopPast) : list;
}

const STOP_ICON = { bus: ICON.bus, tram: ICON.tram, metro: ICON.tube, ferry: ICON.ferry };
function stopRowHtml(x, i) {
  const late = x.rw !== null ? Math.round((x.rw - x.w) / 60_000) : null;
  const kind = stopKind(x.mode);
  const chip = x.colour ? `style="--tc:${esc(x.colour)};--ti:${esc(x.text || '#fff')}"` : '';
  return `<li class="bd-row ${nowMode() && stopPast(x) ? 'past' : ''} ${x.x ? 'x' : ''}" style="--i:${Math.min(i, 12)}">
    <div class="bd-main">
      <span class="bd-t"><b class="${x.x ? 'struck' : ''}">${fmtWall(x.w)}</b>${x.tfl ? `<em class="ok word">${Math.max(0, Math.round((x.w - wallNow()) / 60_000)) || 'Due'}${Math.round((x.w - wallNow()) / 60_000) > 0 ? ' min' : ''}</em>` : ''}${!x.x && late !== null ? `<em class="${lateCls(late)}">${fmtWall(x.rw)}</em>` : ''}</span>
      <span class="bd-mid">
        <span class="bd-top"><span class="bd-mode cat-stop-${kind}" ${chip}>${STOP_ICON[kind]}</span><span class="bd-name">${esc(x.route || (kind === 'ferry' ? 'Ferry' : ''))}</span>${x.agency ? `<span class="bd-tag">${esc(x.agency)}</span>` : ''}</span>
        <span class="bd-dest">${x.head ? `${b.mode === 'dep' ? 'to' : 'from'} ${esc(x.head)}` : ''}</span>
        ${x.x ? '<span class="bd-warn"><span class="bd-alert x" aria-hidden="true">✕</span>Cancelled</span>' : ''}
      </span>
      <span class="bd-pl">${x.track ? esc(/^\d/.test(x.track) || x.track.length <= 3 ? `Stop ${x.track}` : x.track) : ''}</span>
    </div>
  </li>`;
}

/** Live data for the trains on screen: Darwin for departures, TRUST running data for both. */
async function refresh() {
  if (isStop(b.crs)) { await loadStop(); return; }
  const crs = b.crs;
  // Every train in the window, gone ones too: which one went last depends on their live times
  const calls = visible({ all: true });
  if (!crs || !calls.length) return;
  const c = center();
  const now = wallNow();
  const jobs = [];
  if (b.mode === 'dep' && c + b.span * H > now - 2 * H && c - H < now + 4 * H) {
    jobs.push(ldbDepartures(crs, (nowMode() ? c - 1.5 * H : c - 10 * 60_000) - b.early * H, c + b.span * H).then((got) => {
      if (!got || crs !== b.crs) return;
      b.msgs = got.msgs;
      for (const x of calls) {
        if (x.depW === null || x.passW != null) continue;
        const s = matchService(got.services, x.depW, x.dest, destCrsOf);
        const e = departureEntry(s);
        if (e) b.ldb[x.key] = { ...e, s };
      }
      loadUpstream();
      // Timetabled stops of the trains Darwin has, to spot an altered stopping pattern (not waited for)
      const need = calls.filter((x) => b.ldb[x.key]?.s && !b.tt.has(x.key)).slice(0, 60);
      if (need.length) Promise.all(need.map((x) => service(x.uid, x.date).then((v) => b.tt.set(x.key, v?.calls || null)).catch(() => {}))).then(() => { if (crs === b.crs) { render(); checkEnds(crs, calls); loadUpstream(); } });
      else checkEnds(crs, calls);
    }).catch(() => {}));
  }
  // Arrivals: Darwin's messages for the station come with its departures
  jobs.push(loadTflInfo(crs));
  jobs.push(loadUsual(calls.map((x) => x.atoc)).catch(() => {}));
  const near = calls.filter((x) => Math.abs(timeOf(x) - now) < 3 * H).map((x) => x.key);
  // Trains already run (yesterday and today): actual times from the archive
  const ran = calls.filter((x) => timeOf(x) < now + 3 * H && timeOf(x) > now - 3 * 24 * H).map((x) => x.key);
  if (ran.length) {
    for (let i = 0; i < Math.min(ran.length, 600); i += 150) {
      jobs.push(fetch(`/api/trust?keys=${encodeURIComponent(ran.slice(i, i + 150).join(','))}`).then((r) => (r.ok ? r.json() : {})).then((got) => {
        if (crs === b.crs) Object.assign(b.trust, got || {});
      }).catch(() => {}));
    }
  }
  if (near.length) {
    if (calls.some((x) => x.atoc === 'CC')) jobs.push(loadC2c());
    // Units allocated (a shorter train than planned is busier)
    jobs.push(fetch(`/api/consist?keys=${encodeURIComponent(near.slice(0, 150).join(','))}`).then((r) => (r.ok ? r.json() : {})).then((got) => {
      if (crs === b.crs) Object.assign(b.consist ||= {}, got || {});
    }).catch(() => {}));
  }
  await Promise.all(jobs);
  if (crs === b.crs) b.updated = Date.now();
}


// ---- Information about the station: banners above the list ----
const inLondon = (st) => st && st.la > 51.2 && st.la < 51.8 && st.lo > -0.7 && st.lo < 0.4;
/** TfL: lines at the station and the station's own disruptions (lifts, closures), London only. */
async function loadTflInfo(crs) {
  const st = state.stationByCrs.get(crs);
  if (!inLondon(st)) return;
  try {
    const [info, status] = await Promise.all([
      fetch(`/api/tfl/station?at=${st.la.toFixed(5)},${st.lo.toFixed(5)}`).then((r) => (r.ok ? r.json() : null)),
      tflStatus().catch(() => new Map()),
    ]);
    if (crs !== b.crs || !info) return;
    b.tflInfo = { ...info, status: (info.lines || []).map((id) => status.get(id)).filter((l) => l && l.sev < 10) };
  } catch { /* offline */ }
}
// TfL's reasons start with the line's name ("Victoria Line: Minor delays due to..."): drop it
const reasonText = (l) => { const r = l.reason || ''; const k = r.indexOf(':'); return k > 0 && k < 40 && r.slice(0, k).toLowerCase().startsWith(l.name.toLowerCase()) ? r.slice(k + 1).trim() : r; };
const banner = (text, kind = 'warn', ic = ICON.alert) => `<div class="bd-msg ${kind}"><span class="db-ic">${ic}</span><span>${text}</span></div>`;
/** Banners for the station: National Rail's station notices (disruption, lifts, toilets) and, in London, Underground disruption. */
function bannersHtml() {
  const out = [];
  // Darwin: messages National Rail attaches to this station (engineering work, strikes, closures, lifts and toilets out of order)
  b.msgs.forEach((m) => out.push(banner(esc(m))));
  // TfL (London): the station's own disruptions, and Underground lines here that aren't running a good service
  const t = b.tflInfo;
  if (t) {
    t.disruptions.forEach((d) => out.push(banner(esc(d.text), 'warn')));
    t.status.forEach((l) => out.push(banner(`<b>${esc(l.name)}: ${esc(l.desc)}.</b> ${esc(reasonText(l))}`, l.sev <= 6 ? 'bad' : 'warn')));
  }
  if (!out.length) return '';
  // One folded card for the station's notices, so the trains come first
  return `<details class="bd-notes" ${b.notesOpen === b.crs ? 'open' : ''}><summary><span class="bd-notes-ic">${WARN_I}</span><span>${out.length} ${out.length === 1 ? 'notice' : 'notices'} for this station</span><span class="bd-notes-chev" aria-hidden="true"></span></summary>${out.join('')}</details>`;
}

/** The train still gets here and ends here: TRUST cancelled it from this station onwards, or Darwin cancels its
 *  departure while the station before still has it calling here (checkEnds). */
function endsHere(x) {
  if (!has(x.arrW)) return false; // starts here: cancelled from here is the whole train
  if (b.ends?.has(x.key)) return true;
  const t = b.trust[x.key];
  return !!(t?.x && t.cx && (state.stationByCrs.get(b.crs)?.sx || []).includes(t.cx));
}

/** Darwin cancelled departures here (a few, near now): does the previous stop's board still show the train calling
 *  here? Then it terminates here rather than being cancelled. */
async function checkEnds(crs, calls) {
  b.ends ??= new Set();
  b.endsChecked ??= new Set();
  const now = wallNow();
  const todo = calls.filter((x) => b.ldb[x.key]?.x && !x.flags.includes('C') && !b.endsChecked.has(x.key) && b.tt.get(x.key)).slice(0, 6);
  let found = false;
  await Promise.all(todo.map(async (x) => {
    b.endsChecked.add(x.key);
    const tt = b.tt.get(x.key).filter((c) => !c.isPass && c.crs);
    const here = tt.findIndex((c) => c.crs === crs && c.depW === x.depW);
    const prev = here > 0 ? tt[here - 1] : null;
    if (!prev || prev.depW === null || prev.depW < now - 2 * H + 2 * 60_000 || prev.depW > now + 4 * H) return;
    const got = await ldbDepartures(prev.crs, prev.depW - 60_000, prev.depW + 60_000).catch(() => null);
    const sv = got && matchService(got.services, prev.depW, x.dest, destCrsOf);
    const row = sv && !sv.x && (sv.cp || []).find((r) => r[0] === crs);
    if (row && !row[5]) { b.ends.add(x.key); found = true; }
  }));
  if (found && crs === b.crs) render();
}

/** What to show under the scheduled time: {text, cls, late, x}. */
function status(x) {
  const sched = timeOf(x);
  if (x.flags.includes('C')) return { text: 'Cancelled', cls: 'bad', x: true };
  const m = rowMode(x);
  const l = m === 'dep' ? b.ldb[x.key] : null;
  if (l?.x) return { text: 'Cancelled', cls: 'bad', x: true, reason: l.reason, ends: endsHere(x) };
  const t = b.trust[x.key];
  const sx = state.stationByCrs.get(b.crs)?.sx || [];
  for (const s of sx) {
    const seen = t?.seen?.[s];
    const actual = seen && (m === 'dep' ? seen.d ?? seen.p : seen.a ?? seen.p);
    if (actual) { const late = Math.round((actual - sched) / 60_000); return { text: fmtWall(actual), cls: lateCls(late), done: true, late }; }
  }
  if (l) {
    if (l.delayed) return { text: 'Delayed', cls: 'late', reason: l.reason };
    return { text: fmtWall(sched + (l.late || 0) * 60_000), cls: lateCls(l.late || 0), late: l.late || 0, reason: (l.late || 0) >= 5 ? l.reason : null, done: l.done };
  }
  // Arriving here: a train cancelled from here onwards still arrives
  if (t?.x && !(m === 'arr' && endsHere(x))) return { text: 'Cancelled', cls: 'bad', x: true, reason: trustReason(t.cr), ends: m === 'dep' && endsHere(x) };
  if (t && Number.isFinite(t.v)) return { text: fmtWall(sched + Math.max(0, t.v) * 60_000), cls: lateCls(t.v), late: t.v };
  return null;
}

/** Darwin's own loading for the train (0 when it sends none). */
function busyLevelLive(s) {
  if (s?.lc && /^[123]$/.test(String(s.lc))) return Number(s.lc);
  if (Number.isFinite(s?.al)) return s.al >= 90 ? 4 : s.al >= 70 ? 3 : s.al >= 35 ? 2 : 1;
  const ls = (s?.fm || []).map((c) => c[2]).filter(Number.isFinite);
  if (ls.length) { const a = ls.reduce((p, q) => p + q, 0) / ls.length; return a >= 90 ? 4 : a >= 70 ? 3 : a >= 35 ? 2 : 1; }
  return 0;
}
// Cities with more than one terminal: a cancelled train to London Kings Cross sends people to London Liverpool Street
const CITIES = ['London', 'Birmingham', 'Manchester', 'Glasgow', 'Liverpool', 'Edinburgh', 'Leeds', 'Cardiff', 'Bristol'];
const cityOf = (name) => CITIES.find((c) => String(name || '').startsWith(`${c} `) || name === c) || null;
const hm = (t) => { const m = /^(\d\d):(\d\d)/.exec(t || ''); return m ? Number(m[1]) * 60 + Number(m[2]) : null; };
/** The first two stops a train has called at before this station, as [crs, 'HH:MM']: Darwin's, else the timetable's. */
function earlierStops(x) {
  const pc = b.ldb[x.key]?.s?.pc || [];
  const all = pc.length ? pc.filter((p) => p[0] && !p[5]).map((p) => [p[0], p[2]]) : (() => {
    const calls = b.tt.get(x.key) || [];
    const here = calls.findIndex((c) => c.crs === b.crs && !c.isPass);
    return here > 0 ? calls.slice(0, here).filter((c) => !c.isPass && c.crs && Number.isFinite(c.depW)).map((c) => [c.crs, fmtWall(c.depW)]) : [];
  })();
  // Up to 5 stops back: where it starts and the nearest four before here (where people board for this station's trains)
  return all.length <= 5 ? all : [all[0], ...all.slice(-4)];
}
/** Boards of the stations trains have already called at (Darwin): cancellations and notices there. { crs: { at, s, msgs } } */
const upBoards = new Map();
function loadUpstream() {
  const count = new Map();
  for (const x of b.calls) {
    if (!b.ldb[x.key]?.s || rowMode(x) !== 'dep' || kindOf(x) !== 'pax') continue;
    for (const [c] of earlierStops(x)) if (c && c !== b.crs) count.set(c, (count.get(c) || 0) + 1);
  }
  const crs = b.crs;
  // The stations most of this board's trains come through, at most 8 (each is one look-up, kept for 3 minutes)
  const want = [...count.entries()].sort((p, q) => q[1] - p[1]).slice(0, 8).map(([c]) => c);
  const jobs = want.filter((c) => !(Date.now() - (upBoards.get(c)?.at || 0) < 3 * 60_000)).map((c) =>
    fetch(`/api/ldb/${c}?offset=-90&window=239`).then((r) => (r.ok ? r.json() : null)).then((j) => { if (j) upBoards.set(c, { at: Date.now(), s: j.s || [], msgs: j.msgs || [] }); }).catch(() => {}));
  if (jobs.length) Promise.all(jobs).then(() => { if (crs === b.crs) render(); });
}
const nameIs = (n, want) => { const a = String(n || '').toLowerCase(), w = String(want || '').toLowerCase().trim(); return !!w && (a === w || a.startsWith(`${w} `) || w.startsWith(`${a} `)); };
/** Notices that another operator's or route's tickets are accepted on this train ("Tickets will be accepted on Greater
 *  Anglia services between Cambridge and London"): people rerouted onto it. Counted once per notice. */
function reroutedOnto(x) {
  const l = b.ldb[x.key]?.s;
  if (!l || rowMode(x) !== 'dep' || status(x)?.x) return 0;
  const here = state.stationByCrs.get(b.crs)?.n || '';
  const ahead = [...(l.cp || []).map((p) => p[1]), l.d];
  const behind = earlierStops(x).map(([c]) => state.stationByCrs.get(c)?.n || '');
  const op = operatorName(x.atoc).toLowerCase();
  const msgs = new Set([...(b.msgs || []), ...[...upBoards.values()].flatMap((u) => u.msgs || [])]);
  let n = 0;
  for (const m of msgs) {
    const t = String(m).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ');
    for (const g of t.matchAll(/accepted (?:on|by) (.+?) (?:services|trains|buses)? ?between (.+?) and (.+?)(?=[.,;]| in both| until| at no| via|$)/gi)) {
      const [, who, p, q] = g;
      if (op && !who.toLowerCase().includes(op) && !/any reasonable|all operators|other operators/i.test(who)) continue;
      const at = (name) => nameIs(here, name) || behind.some((s) => nameIs(s, name));
      const goes = (name) => ahead.some((s) => nameIs(s, name));
      if ((at(p) && goes(q)) || (at(q) && goes(p))) { n += 1; break; }
    }
  }
  return n;
}
/** Cancelled departures to the same city (another terminal or route) in the hour before this train, here and at the
 *  stops it has already called at: their passengers take this one. */
function cancelledToCity(x) {
  const l = b.ldb[x.key]?.s;
  const city = cityOf(l?.d || x.dest);
  if (!city || rowMode(x) !== 'dep' || status(x)?.x) return 0;
  const same = new Set(cancelledBefore(x));
  const t = timeOf(x);
  let n = b.calls.filter((y) => y !== x && !same.has(y) && rowMode(y) === 'dep' && status(y)?.x && !withdrawn(y) && cityOf(b.ldb[y.key]?.s?.d || y.dest) === city && (b.ldb[y.key]?.s?.d || y.dest) !== (l?.d || x.dest)
    && timeOf(y) < t && t - timeOf(y) <= H).length;
  const seen = new Set();
  for (const [c, when] of earlierStops(x)) {
    const up = upBoards.get(c);
    const at = hm(when);
    if (!up || at === null) continue;
    for (const y of up.s) {
      const ty = hm(y.std);
      if (!y.x || ty === null || seen.has(y.id) || cityOf(y.d) !== city || y.d === l.d) continue;
      const before = (at - ty + 1440) % 1440;
      if (before > 0 && before <= 60) { seen.add(y.id); n += 1; }
    }
  }
  return n;
}
function busyLevel(s, x) {
  const short = !!x && x.depW !== null && (shorterThanPlanned(b.consist?.[x.key], x.depW) || c2cShort(x));
  let n = busyLevelLive(s);
  // Darwin's own loading for the train wins: no estimate on top of a live figure
  if (n) return n;
  // A rail replacement bus: the counts are for trains, and the cancelled train before it is the one it replaces
  if (x?.flags?.includes('B')) return 0;
  // Nothing live: the operator's usual figure from its passenger counts
  if (!n && x && rowMode(x) === 'dep') n = usualLoad(x.atoc, x.hc, b.crs, x.depW)?.level || 0;
  // One level busier for a shorter train than planned, and for each cancelled train before it on the same
  // route (back to the last one that runs): their passengers end up on this one. Cancelled trains to the same
  // city by another route, here or where this train has already called, count too.
  const xs = x ? cancelledBefore(x).length + cancelledToCity(x) + reroutedOnto(x) : 0;
  const raise = (short ? 1 : 0) + xs;
  return raise ? Math.min(4, Math.max((n || 1) + raise, raise > 1 ? 3 : 2)) : n;
}
/** Cancelled departures before this one going the same way (to its destination or a stop it calls at), within 90 min. */
function cancelledBefore(x) {
  if (rowMode(x) !== 'dep' || status(x)?.x) return [];
  const t = timeOf(x);
  const s = b.ldb[x.key]?.s;
  const via = new Set([x.dest, ...(s?.cp || []).map((p) => p[1])].filter(Boolean));
  const before = b.calls.filter((y) => y !== x && !withdrawn(y) && rowMode(y) === 'dep' && kindOf(y) !== 'freight' && kindOf(y) !== 'ecs' && !(y.passW !== null && y.passW !== undefined)
    && via.has(y.dest) && timeOf(y) < t && t - timeOf(y) <= 90 * 60_000).sort((p, q) => timeOf(q) - timeOf(p));
  const run = before.findIndex((y) => !status(y)?.x);
  return run < 0 ? before : before.slice(0, run);
}
const OCC_NAME = ['', 'Low occupancy', 'Medium occupancy', 'High occupancy', 'Extremely high occupancy'];
const occ = (n) => (n ? `<span class="occ l${n}" role="img" aria-label="${OCC_NAME[n]}" title="${OCC_NAME[n]}">${[1, 2, 3].map((i) => `<i class="${i <= n ? 'on' : ''}">${PERSON}</i>`).join('')}${n === 4 ? '<b class="occ-x" aria-hidden="true">!</b>' : ''}</span>` : '');

/** Cancelled here while the train still runs elsewhere (Darwin lists other stops it still calls at). */
const stopOnlyX = (s) => [...(s?.pc || []), ...(s?.cp || [])].some((r) => r[0] && !r[5]);
/** Ends here (cancelled from here on, TRUST): "Terminates here"; whole train cancelled (timetable, or Darwin:
 *  every listed stop cancelled): "Service cancelled"; only this stop: "Stop cancelled". */
/** A delay or cancellation reason as one red line under the destination, with a ! in a circle. */
const noteLine = (t, warn = false) => `<div class="bd-note ${warn ? 'warn' : ''}"><span class="bd-ni" aria-hidden="true">!</span><span>${esc(t)}</span></div>`;
const xWords = (x, s, st) => (st?.ends ? 'Terminates here' : x.flags.includes('C') || (s && !stopOnlyX(s)) ? '' : s ? 'Stop cancelled' : '');

/** Coaches the train has here: Darwin's live formation, else the units allocated to it (no guess when neither says). */
function coachCount(x, l) {
  const n = Number(l?.s?.n) || (l?.s?.fm || []).length;
  if (n) return n;
  const t = x.depW ?? x.arrW;
  const seg = Number.isFinite(t) ? segFor(b.consist?.[x.key], x.depW ?? t - 60_000) : null;
  return seg ? seg.u.reduce((m, u) => m + (isLoco(u) ? 0 : u[2] || 0), 0) : 0;
}
const CAR_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="5" width="18" height="12" rx="3" fill="none" stroke="currentColor" stroke-width="2"/><path d="M3 11h18M8 5v6M16 5v6" stroke="currentColor" stroke-width="2"/><circle cx="8" cy="19.5" r="1.5" fill="currentColor"/><circle cx="16" cy="19.5" r="1.5" fill="currentColor"/></svg>';
/** Where the train goes, with the station where part of it comes off and ends ("Ely and Cambridge"); a timetabled divide names both already. */
function goesTo(x, s) {
  if (!x.dest || endParts(x.dest).length > 1) return x.dest;
  return [x.dest, ...new Set(partEnds(s).map(([c, n]) => state.stationByCrs.get(c)?.n || n).filter((n) => n && n !== x.dest))].join(' and ');
}
/** Gets longer on the way, and has no (i) of its own (one destination). */
const gains = (x, l) => gainsCoaches(l?.s) && endParts(goesTo(x, l.s)).length < 2;
function rowHtml(x, i) {
  const st = status(x);
  const rm = rowMode(x);
  const other = rm === 'dep' ? x.dest : x.origin;
  const l = rm === 'dep' ? b.ldb[x.key] : null;
  const plat = l?.plat || x.plat || '';
  const platChanged = l?.plat && x.plat && l.plat !== x.plat;
  const coaches = kindOf(x) === 'pax' ? coachCount(x, l) : 0;
  const kind = kindOf(x);
  const cat = kind === 'freight' ? 'frt' : kind === 'ecs' ? 'ecs' : trainCat(x);
  const tag = kind === 'freight' ? 'Freight' : kind === 'ecs' ? 'Not in service' : '';
  const passing = x.passW !== null && x.passW !== undefined;
  const what = `${fmtWall(timeOf(x))} ${svcName(x)} ${rm === 'dep' ? 'to' : 'from'} ${other}${rm === 'arr' ? ', terminates here' : ''}`;
  const gone = nowMode() && isPast(x);
  const lvl = busyLevel(l?.s, x);
  const termAt = rm === 'dep' && !st?.x ? terminates(l?.s) : null;
  // Arrivals: a train going on from here that now ends short (Darwin), or ends here (TRUST)
  const la = rm === 'arr' && has(x.depW) ? b.ldb[x.key] : null;
  const arrTerm = rm === 'arr' && has(x.depW) ? (endsHere(x) ? { here: true } : la && !la.x ? terminates(la.s) : null) : null;
  const pc = rm === 'dep' && !st?.x ? patternChange(l?.s, b.crs, b.tt.get(x.key)) : null;
  const opName = kind === 'freight' ? 'Freight' : kind === 'ecs' ? 'Not in service' : x.flags.includes('B') ? 'Rail replacement bus' : (operatorName(x.atoc) || svcName(x));
  // Bands across the card, as the mockup: red for a cancelled train (with why), grey for what else to know
  const bands = [];
  // The same rule as the journey views: red only for a cancellation here (the whole train: just the reason; only
  // this stop: "Stop cancelled"), amber when the train runs but not as timetabled ("Stops altered - cause") or late
  const why = l?.reason || shortReason(l?.s?.r) || st?.reason || '';
  if (st?.x) {
    const w = xWords(x, l?.s, st);
    if (st.ends) bands.push(noteLine(alteration(why), true));
    else if (w) { bands.push(noteLine(w)); bands.push(noteLine(alteration(why), true)); }
    else bands.push(noteLine(causeOnly(why) || 'Cancelled'));
  } else {
    // (Ends short: the crossed-out destination already shows where)
    if (termAt && !termAt.here && (passing || termAt.name === other)) bands.push(`<div class="bd-band">${WARN_I}<span>Terminates at ${esc(termAt.name)}</span></div>`);
    if (termAt?.here) bands.push(`<div class="bd-band">${WARN_I}<span>Terminates here</span></div>`);
    if (pc && !pc.x) bands.push(`<div class="bd-band" title="${esc(patternWords(pc))}">${WARN_I}<span>${patternLabel(pc)}</span><small class="bd-beta" title="Worked out by comparing live data with the timetable">Experimental</small></div>`);
    if (pc?.x || (termAt && !termAt.here)) bands.push(noteLine(alteration(why), true));
    else if (st?.reason) bands.push(noteLine(causeOnly(st.reason), true));
  }
  return `<li class="bd-row bdc ${gone ? 'past' : ''} ${st?.x ? 'x' : ''} ${st?.ends ? 'ends' : ''} ${passing || kind === 'freight' || kind === 'ecs' ? 'other' : ''}" style="--i:${Math.min(i, 12)}">
    <button class="bd-main" data-row="${esc(x.key)}" aria-label="Journey information: ${esc(what)}">
      <span class="bd-t"><b class="${st?.x ? 'struck' : ''}">${fmtWall(timeOf(x))}</b>${st && !st.x ? `<em class="${st.cls} ${/\d/.test(st.text) ? '' : 'word'}">${esc(st.text)}</em>` : ''}</span>
      <span class="bd-mid">
        <span class="bd-op"><span class="bd-mode cat-${cat}">${svcIcon(x)}</span><span class="bd-opn">${esc(opName)}</span><span class="bd-hc">${esc(kind === 'pax' || kind === 'bus' ? hcOf(x) : x.hc || '')}</span>${passing ? `<span class="bd-tag">${passesWord(x)}</span>` : ''}${gone && !st?.x ? `<span class="bd-tag">${passing ? 'Passed' : rm === 'dep' ? 'Departed' : 'Arrived'}</span>` : ''}</span>
        <span class="bd-dest">${passing ? `${esc(x.origin)} to ${esc(x.dest)}` : (st?.ends ? destHtml(other, { here: true }) : termAt ? destHtml(other, termAt) : endsHtml(rm === 'dep' ? goesTo(x, l?.s) : other, rm !== 'dep') + (gains(x, l) ? gainsBtn() : ''))}</span>
        ${arrTerm ? `<span class="bd-to">to ${destHtml(x.dest, arrTerm)}</span>` : ''}
        ${lvl ? `<span class="bd-occ"${!busyLevelLive(l?.s) ? ` data-credit="load:${esc(x.atoc || '')}"` : ''}>${occ(lvl)}<span>${OCC_WORD[lvl]}</span></span>` : ''}
        ${rm === 'arr' && !passing && !has(x.depW) ? '<span class="bd-term">Terminates here</span>' : ''}
      </span>
      <span class="bd-side"><span class="bd-pl ${platChanged ? 'changed' : ''}">${plat ? `Pl. ${esc(plat)}` : ''}</span>${coaches ? `<span class="bd-cars" title="${coaches} coaches" aria-label="${coaches} coaches">${coaches}${CAR_ICON}</span>` : ''}</span>
    </button>
    ${splitHtml(x.key)}${bands.join('')}
  </li>`;
}
const OCC_WORD = ['', 'Quiet', 'Some seats free', 'Busy', 'Very busy'];
const XC_I = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M9 9l6 6M15 9l-6 6"/></svg>';
const WARN_I = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 7v6M12 16.5v.5"/></svg>';

const CAL = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/></svg>';
const FUNNEL = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 5h18l-7 8v6l-4 2v-8z"/></svg>';
const CHEV = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg>';

/** "None", or "Calling at Peterborough", the train company and means of transport if chosen. */
function filterText() {
  const f = [];
  for (const dir of ['before', 'after']) if (b.filter[dir]) f.push(`Calling at ${state.stationByCrs.get(b.filter[dir])?.n || b.filter[dir]}`);
  if (b.filter.op) f.push(operatorName(b.filter.op) || b.filter.op);
  if (modesText() !== 'All') f.push(modesText());
  const shown = SHOW.filter(([k]) => b.show[k]).map(([, n]) => n);
  if (shown.length) f.push(`+ ${shown.join(', ').toLowerCase()}`);
  return f.length ? f.join(' · ') : 'None';
}

const X = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>';
/**
 * Filter: trains calling at a station before or after this one. Like Date/Time: on phones a page of its own
 * (back leaves without changes, the tick applies them), on wide screens a dialog over the page.
 */
const BF_BACK = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 12H5M11 5l-7 7 7 7"/></svg>';
const BF_TICK = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';
let filterPageClose = null;
window.addEventListener('popstate', (e) => { if (filterPageClose) { e.stopImmediatePropagation(); filterPageClose(); } });
function openFilter() {
  document.querySelector('.wd-back')?.remove();
  if (filterPageClose) return;
  const asPage = !whenDialog();
  const stop = isStop(b.crs);
  const f = { before: b.filter.before, after: b.filter.after, dep: ROWS.dep, arr: ROWS.arr, modes: { ...b.modes }, op: b.filter.op, show: { ...b.show } };
  const mkeys = stop ? STOP_KEYS : RAIL_KEYS;
  const fdir = VIEW.v === 'arr' ? 'before' : 'after';
  f[fdir] = b.filter.before || b.filter.after; f[fdir === 'after' ? 'before' : 'after'] = null;
  const back = document.createElement('div');
  back.className = asPage ? 'wp bf-page' : 'wd-back';
  if (asPage) { back.setAttribute('role', 'dialog'); back.setAttribute('aria-modal', 'true'); back.setAttribute('aria-labelledby', 'bf-title'); }
  document.body.append(back);
  const scrollY = window.scrollY;
  if (asPage) document.documentElement.classList.add('wp-open');
  const finish = async (apply) => {
    back.remove();
    document.getElementById('jp-sugg')?.setAttribute('hidden', '');
    document.removeEventListener('keydown', key);
    if (asPage) { document.documentElement.classList.remove('wp-open'); window.scrollTo(0, scrollY); }
    if (apply && (f.dep !== ROWS.dep || f.arr !== ROWS.arr)) {
      ROWS.dep = f.dep; ROWS.arr = f.arr;
      storage.set('trakz.boardRows', { dep: ROWS.dep, arr: ROWS.arr });
      render();
    }
    if (!apply) return;
    const modesChanged = JSON.stringify(f.modes) !== JSON.stringify(b.modes);
    const showChanged = JSON.stringify(f.show) !== JSON.stringify(b.show);
    if (modesChanged || showChanged || f.op !== b.filter.op) {
      b.modes = f.modes; storage.set('trakz.boardModes', b.modes);
      b.show = withOthers(f.show); storage.set('trakz.boardShow', b.show);
      b.filter.op = f.op;
      if (showChanged && wantOthers() && !b.others.length && b.calls.length) {
        const c = center();
        const { dates = [] } = await ttIndex();
        b.others = await stationOthers(b.crs, [wallDate(c - 86_400_000), wallDate(c), wallDate(c + 86_400_000)].filter((d) => dates.includes(d))).catch(() => []);
      }
      render();
      if (modesChanged) refresh().then(render);
    }
    if (f.before === b.filter.before && f.after === b.filter.after) return;
    b.filter.before = f.before;
    b.filter.after = f.after;
    render();
    await loadVia();
    render();
  };
  // The page has its own history entry, so the phone's back button closes it without changes
  let result = false;
  if (asPage) {
    history.pushState(history.state, '', location.href);
    filterPageClose = () => { filterPageClose = null; finish(result); };
  }
  const done = (apply) => { if (asPage) { result = apply; history.back(); } else finish(apply); };
  const key = (e) => { if (e.key === 'Escape') { e.preventDefault(); done(!asPage); } };
  document.addEventListener('keydown', key);
  const ops = [...new Set(b.calls.map((x) => x.atoc).filter(Boolean))].sort((p, q) => (operatorName(p) || p).localeCompare(operatorName(q) || q));
  const showRows = () => SHOW.map(([k, n]) => `<label for="bf-${k}" class="op-row op-tog op-mode"><span class="op-tile" style="--mc:#3C8D9E">${WIND_I}</span><span>${n}</span><input type="checkbox" role="switch" id="bf-${k}" data-bfshow="${k}" ${f.show[k] ? 'checked' : ''}><span class="sw" aria-hidden="true"></span></label>`).join('');
  const more = () => `<h3 class="op-sec bf-sec">Means of transport</h3>${modesPageHtml(f.modes, { keys: mkeys, presets: !stop, head: false, rows: stop ? '' : showRows() })}${stop ? '' : `
    <h3 class="op-sec bf-sec">Train company</h3>
    <div class="op-list"><label class="op-row op-sel"><select data-bfop aria-label="Train company"><option value="">All train companies</option>${ops.map((o) => `<option value="${esc(o)}" ${o === f.op ? 'selected' : ''}>${esc(operatorName(o) || o)}</option>`).join('')}</select></label></div>`}`;
  // One "Filter station": on departures, trains calling there after this station; on arrivals, before it
  const stations = () => stop ? '' : `<p class="bd-flabel">Filter station</p>
      <label class="bd-field bd-fstation"><input data-end="filter-${fdir}" data-dir="${fdir}" value="${esc(state.stationByCrs.get(f[fdir])?.n || '')}" placeholder="Any station" autocomplete="off" spellcheck="false" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="jp-sugg" aria-label="Filter station">${f[fdir] ? `<button type="button" class="bd-x" data-bfclear="${fdir}" aria-label="Clear station">${X}</button>` : ''}</label>
      <p class="bd-fhelp">${VIEW.v === 'arr' ? 'Only trains that called there before arriving here' : 'Only trains that call there after leaving here'}</p>`;
  const fields = () => stations();
  const allModes = () => mkeys.every((k) => f.modes[k]);
  const anySet = () => f.before || f.after || f.op || !allModes() || SHOW.some(([k]) => f.show[k]);
  const draw = () => {
    if (back.firstElementChild) back.classList.add('up'); // already open: redrawn without sliding in again
    back.innerHTML = asPage
      ? `<header class="wp-head">
          <h2 id="bf-title">Filter</h2>
          <button type="button" class="wp-icon wp-ok" data-bf="accept" aria-label="Apply">${BF_TICK}</button>
        </header>
        ${stop ? '' : `<div class="bf-body">${fields()}</div>`}<div class="bf-more">${more()}</div>${anySet() ? '<button type="button" class="bf-reset" data-bf="reset">Clear filter</button>' : ''}`
      : `<div class="wd bd-fdlg" role="dialog" aria-modal="true" aria-labelledby="bf-title">
      <div class="wd-head"><h2 id="bf-title">Filter</h2><button type="button" class="wd-x" data-bf="close" aria-label="Close (keeps changes)" title="Close">${X}</button></div>
      ${fields()}
      <div class="bf-more">${more()}</div>
      ${anySet() ? '<button type="button" class="bf-reset" data-bf="reset">Clear filter</button>' : ''}
      <button type="button" class="wd-accept" data-bf="accept">Accept</button>
    </div>`;
    back.querySelector('[data-bf="close"]')?.addEventListener('click', () => done(true));
    back.querySelector('[data-bf="accept"]').onclick = () => done(true);
    back.querySelector('[data-bf="reset"]')?.addEventListener('click', () => { f.before = null; f.after = null; f.op = null; f.modes = { ...f.modes, ...Object.fromEntries(mkeys.map((k) => [k, true])) }; f.show = { ...f.show, ...Object.fromEntries(SHOW.map(([k]) => [k, false])) }; draw(); });
    wireModesPage(back, f.modes, mkeys, { set: (on) => { const y = back.scrollTop; f.modes = on; draw(); back.scrollTop = y; }, back: () => {} });
    back.querySelector('[data-bfop]')?.addEventListener('change', (e) => { f.op = e.target.value || null; });
    back.querySelectorAll('[data-bfshow]').forEach((t) => (t.onchange = () => { f.show = { ...f.show, [t.dataset.bfshow]: t.checked }; }));
    back.querySelectorAll('[data-bfclear]').forEach((x) => (x.onclick = () => { const dir = x.dataset.bfclear; f[dir] = null; draw(); back.querySelector(`input[data-dir="${dir}"]`).focus(); }));
    back.querySelectorAll('input[data-dir]').forEach((inp) => suggest(inp, (code) => { if (code && state.stationByCrs.has(code) && !isStop(code)) { f[inp.dataset.dir] = code; draw(); } }, { railOnly: true }));
  };
  if (!asPage) back.onclick = (e) => { if (e.target === back) done(true); };
  draw();
  if (!asPage) back.querySelector('input[data-dir]')?.focus();
}

/** "All", a preset's name, or "3 of 5". */
function modesText() {
  const keys = isStop(b.crs) ? STOP_KEYS : RAIL_KEYS;
  const on = keys.filter((k) => b.modes[k]);
  if (on.length === keys.length) return 'All';
  return on.length === 1 ? MODE_NAMES[on[0]] : `${on.length} of ${keys.length}`;
}

function render() {
  if (b.el && !b.train) drawKeepingField(b.el, render, renderNow);
}
function renderNow() {
  const el = b.el;
  if (!el || b.train) return;
  const st = state.stationByCrs.get(b.crs);
  const c = center();
  const stop = isStop(b.crs);
  const rows = stop ? stopVisible() : visible();
  enterPage(`board|${b.crs}|${VIEW.v}|${rows.length ? 1 : 0}`);
  const dayOf = (w) => new Date(dateWallMs(wallDate(w))).toLocaleDateString('en-GB', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'long', ...(wallDate(w).slice(0, 4) === wallDate(wallNow()).slice(0, 4) ? {} : { year: 'numeric' }) }).replace(',', '');
  const when = `${b.at === null || wallDate(c) === wallDate(wallNow()) ? 'Today' : new Date(dateWallMs(wallDate(c))).toLocaleDateString('en-GB', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short' })}, ${fmtWall(c)}`;
  el.innerHTML = `
    <div class="db-search bd-stack"><div class="db-search-form">
      <div class="bd-top2">
        <h1 class="nb">${VIEW.v === 'arr' && !stop ? 'Arrivals' : 'Departures'}</h1>
        <div class="bd-titlebar">
          <label class="bd-field bd-station"><span class="bd-sicon" aria-hidden="true"><svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="7"/><path d="M20 20l-4-4"/></svg></span><input data-end="board" value="${esc(st?.n || '')}" placeholder="Station, headcode or unit number" autocomplete="off" spellcheck="false" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="jp-sugg" aria-label="Station, headcode or unit number"></label>
          <span class="narrow-only">${modeBtn()}</span>
        </div>
        <div class="bd-group">
          <button type="button" class="bd-opt" data-whendlg aria-haspopup="dialog"><span class="bd-oi">${CAL}</span><span>Date/Time</span><b>${b.live ? 'Live' : esc(when)}</b><span class="bd-chev">${CHEV}</span></button>
          <button type="button" class="bd-opt" data-filterdlg aria-haspopup="dialog"><span class="bd-oi">${FUNNEL}</span><span>Filter</span><b>${esc(filterText())}</b><span class="bd-chev">${CHEV}</span></button>
        </div>
      </div></div>
      <div class="db-search-results"><div class="jp-results bd-list">
        <div class="bd-dateline"><span>${esc(dayOf(c))}</span><button type="button" class="bd-btn ${nowMode() ? 'on' : ''}" data-act="now">Now</button><button type="button" class="bd-btn" data-act="earlier">Earlier</button></div>
        ${!b.crs ? '<p class="jp-empty">Search for a station to see its departures and arrivals, or a headcode (2P71) or unit number (450012) to find a train.</p>'
          : b.loading && !(stop ? b.stopRows?.length : b.calls.length) ? '<p class="jp-empty">Loading the timetable…</p>'
          : b.error ? `<p class="jp-empty">Couldn't load this ${stop ? 'stop' : 'station'} (${esc(b.error)}).</p>`
          : stop ? `<ul class="bd-rows">${rows.map(stopRowHtml).join('') || `<li class="jp-empty">No ${b.mode === 'dep' ? 'departures' : 'arrivals'} found at this stop in this time range.</li>`}</ul>
            <p class="bd-src">Bus, tram and metro times from <a href="https://transitous.org" target="_blank" rel="noopener">Transitous</a>, live where the operator shares them${rows.some((x) => x.tfl) ? '; Tube and DLR from TfL' : ''}.</p>
            <button class="jp-more" data-act="later">Later</button>`
          : `${bannersHtml(rows)}
            <ul class="bd-rows">${rows.map(rowHtml).join('') || `<li class="jp-empty">${esc(emptyText())}</li>`}</ul>
            <button class="jp-more" data-act="later">Later ${VIEW.v === 'arr' ? 'arrivals' : 'departures'}</button>`}
      </div></div>
    </div>`;
  wire(el);
  splitMap(true);
  keepAwake(true);
}

/** Times the trains on the board call at the filter stations (before / after): key -> wall time. */
async function loadVia() {
  const { dates = [], ahead = [] } = await ttIndex();
  const all = new Set([...dates, ...ahead]);
  const c = center();
  const want = [wallDate(c - 86_400_000), wallDate(c), wallDate(c + 86_400_000)].filter((d) => all.has(d));
  await Promise.all(['before', 'after'].map(async (dir) => {
    const via = b.filter[dir];
    b.viaAt[dir] = null;
    if (!via) return;
    const calls = await stationCalls(via, want).catch(() => []);
    if (via !== b.filter[dir]) return;
    b.viaAt[dir] = new Map(calls.map((y) => [y.key, dir === 'after' ? y.arrW ?? y.depW ?? y.passW : y.depW ?? y.arrW ?? y.passW]));
  }));
}

// ---- Finding a train by headcode (2P71) or unit number (450012) in the station field ----
const HC_RE = /^\d[A-Z]\d{2}$/i;
const UNIT_RE = /^\d{5,6}$/;
/** A suggestion for one train: opens it from where it starts. */
async function trainItem(uid, date, label) {
  const s = await service(uid, date).catch(() => null);
  const calls = (s?.calls || []).filter((c) => !c.isPass);
  const o = calls[0];
  const d = calls.at(-1);
  if (!o?.crs) return null;
  const key = `${uid}@${date}`;
  const day = date === wallDate(wallNow()) ? '' : ` · ${new Date(dateWallMs(date)).toLocaleDateString('en-GB', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short' })}`;
  return {
    train: true,
    n: `${label}${s.hc && !label.includes(s.hc) ? ` · ${s.hc}` : ''} ${fmtWall(o.depW)} ${o.name} to ${d?.name || ''}`.replace(/\s+/g, ' ').trim(),
    sub: `${operatorName(s.atoc) || s.atoc || ''}${day}`,
    go: () => { location.hash = `#board/${crsHash(o.crs)}/dep/${encodeURIComponent(key)}`; },
  };
}
async function findTrains(q) {
  const now = wallNow();
  const today = wallDate(now);
  if (HC_RE.test(q)) {
    const hc = q.toUpperCase();
    const yday = wallDate(now - 86_400_000);
    // Running now first, then the next to start, then the ones that have finished (latest first)
    const cands = [];
    for (const date of [yday, today]) {
      const base = dateWallMs(date);
      for (const [uid, start, end] of await trainsByHeadcode(hc, date)) {
        const s = base + start * 60_000;
        const e = base + end * 60_000;
        if (date === yday && e < now) continue;
        cands.push({ uid, date, rank: s <= now + 30 * 60_000 && e >= now - 10 * 60_000 ? 0 : s > now ? 1 : 2, s });
      }
    }
    cands.sort((p, q2) => p.rank - q2.rank || (p.rank === 2 ? q2.s - p.s : p.s - q2.s));
    return (await Promise.all(cands.slice(0, 6).map((c) => trainItem(c.uid, c.date, hc)))).filter(Boolean);
  }
  // A unit: the train it was last allocated to (the train consist feed)
  try {
    const r = await fetch(`/api/consist?keys=${encodeURIComponent(`unit:${q}`)}`);
    const rec = r.ok ? (await r.json())[`unit:${q}`] : null;
    const [uid, date] = String(rec?.key || '').split('@');
    if (!uid || !date) return [];
    const it = await trainItem(uid, date, `Unit ${q}`);
    return it ? [it] : [];
  } catch { return []; }
}

function wire(el) {
  const inp = el.querySelector('input[data-end="board"]');
  suggest(inp, (code) => {
    if (!code || !state.stationByCrs.has(code)) return;
    storage.set('trakz.boardCrs', code);
    location.hash = `#board/${crsHash(code)}/${VIEW.v}`;
  }, { trains: { test: (q) => HC_RE.test(q) || UNIT_RE.test(q), find: findTrains } });

  const liveSw = el.querySelector('[data-act="live"]'); // in the Date/Time panel, when open
  if (liveSw) liveSw.onchange = (e) => {
    b.live = e.target.checked;
    storage.set('trakz.boardLive', b.live);
    schedule();
    if (b.live) refresh().then(render); else render();
  };
  el.querySelectorAll('[data-mode]').forEach((x) => (x.onclick = async () => {
    if (b.mode === x.dataset.mode) return;
    b.mode = x.dataset.mode;
    storage.set('trakz.boardMode', b.mode);
    history.replaceState(null, '', boardHash());
    if (isStop(b.crs)) { b.stopRows = []; load(); return; }
    render();
    if (b.filter.before || b.filter.after) { await loadVia(); render(); }
    refresh().then(render);
  }));
  el.querySelector('[data-whendlg]')?.addEventListener('click', () => openWhen({
    title: whenDialog() ? 'Date and time' : 'Date / time', at: b.at, live: { on: b.live, label: 'Live (updates every 30 seconds)' },
    onApply: ({ at, live: lv }) => {
      if (lv !== b.live) { b.live = lv; storage.set('trakz.boardLive', b.live); schedule(); }
      b.at = at; b.span = 2; b.early = 0;
      load().then(async () => { if (b.filter.before || b.filter.after) { await loadVia(); render(); } });
    },
  }));
  el.querySelectorAll('[data-panel]').forEach((x) => (x.onclick = () => { b.panel = b.panel === x.dataset.panel ? null : x.dataset.panel; render(); }));
  const day = el.querySelector('[data-act="day"]');
  const time = el.querySelector('[data-act="time"]');
  const setAt = () => {
    const [h, m] = (time?.value || fmtWall(center())).split(':').map(Number);
    b.at = dateWallMs(day?.value || wallDate(center())) + (h * 60 + m) * 60_000;
    b.span = 2; b.early = 0;
    load().then(async () => { if (b.filter.before || b.filter.after) { await loadVia(); render(); } });
  };
  if (day) day.onchange = () => { if (day.value) setAt(); };
  if (time) time.onchange = setAt;
  el.querySelector('[data-filterdlg]')?.addEventListener('click', openFilter);
  el.querySelector('[data-act="now"]').onclick = () => { b.at = null; b.span = 2; b.early = 0; load().then(async () => { if (b.filter.before || b.filter.after) { await loadVia(); render(); } }); };
  el.querySelector('[data-act="earlier"]').onclick = () => { b.early += 1; render(); refresh().then(render); };
  el.querySelector('[data-act="later"]')?.addEventListener('click', () => { b.span += 2; render(); refresh().then(render); });
  el.querySelectorAll('[data-row]').forEach((x) => (x.onclick = () => {
    b.scroll = window.scrollY;
    b.pushed = true;
    location.hash = `${boardHash()}/${encodeURIComponent(x.dataset.row)}`;
  }));
}


// The station's notices stay open while the board refreshes
document.addEventListener('toggle', (e) => { if (e.target.matches?.('.bd-notes') && e.target.isConnected) b.notesOpen = e.target.open ? b.crs : null; }, true);

// (i) beside a dividing train's destination: say why, without opening the train
// (the same drawing as on the train's stops; the words until it's there, or where nothing says which part goes where)
const splitOn = new Map(); // the rows showing it: key -> html
splitOn.html = new Map();
const splitHtml = (key) => (splitOn.has(key) ? `<div class="db-splitpanel">${splitOn.get(key)}</div>` : '');
/** Draws one row's panel again: opening, closing, or growing into the drawing. */
function drawSplit(key) {
  for (const m of document.querySelectorAll('.bd-row [data-row]')) {
    if (m.dataset.row !== key) continue;
    const old = m.parentElement.querySelector('.db-splitpanel:not(.going)');
    const on = splitOn.has(key);
    m.querySelector('[data-split]')?.setAttribute('aria-expanded', String(on));
    if (!on) { if (old) { old.classList.add('going'); slide(old, false, { done: () => old.remove() }); } continue; }
    const from = old?.getBoundingClientRect().height || 0;
    m.parentElement.querySelectorAll('.db-splitpanel').forEach((x) => x.remove());
    m.insertAdjacentHTML('afterend', splitHtml(key));
    slide(m.nextElementSibling, true, { from });
  }
}
async function splitDiagram(key) {
  const x = [...b.calls, ...b.others].find((y) => y.key === key);
  if (!x) return '';
  const host = document.createElement('div');
  host.style.display = 'none';
  document.body.append(host);
  try {
    await openTrainInfo(host, x, { crs: b.crs, mode: rowMode(x), lv: rowMode(x) === 'dep' ? b.ldb[x.key] : null, trust: b.trust[x.key], quiet: true, cards: true });
    return host.innerHTML;
  } finally { host.remove(); }
}
const splitInfo = (e) => {
  const i = e.target.closest?.('[data-split]');
  if (!i) return;
  if (e.type === 'keydown' && e.key !== 'Enter' && e.key !== ' ') return;
  const card = i.closest('.bd-row');
  // In a train's title or a journey's leg: the page shows it (route.js bindSplit)
  if (!card) { if (e.type === 'keydown') { e.preventDefault(); e.stopPropagation(); i.click(); } return; }
  e.preventDefault();
  e.stopPropagation();
  const key = card.querySelector('[data-row]')?.dataset.row;
  if (!splitOn.delete(key)) {
    splitOn.set(key, splitOn.html.get(key) || `<p>${esc(i.dataset.split)}</p>`);
    splitDiagram(key).then((h) => { if (h) splitOn.html.set(key, h); if (h && splitOn.has(key)) { splitOn.set(key, h); drawSplit(key); } }).catch(() => {});
  }
  drawSplit(key);
};
document.addEventListener('click', (e) => {
  const y = e.target.closest?.('[data-why]');
  if (!y) return;
  const w = y.closest('.bd-row')?.querySelector('.bd-why:not(.split)');
  if (!w) return;
  const on = y.getAttribute('aria-expanded') !== 'true';
  y.setAttribute('aria-expanded', String(on));
  if (on) { w.hidden = false; slide(w, true); } else slide(w, false, { done: () => { w.hidden = y.getAttribute('aria-expanded') !== 'true'; } });
});
document.addEventListener('click', splitInfo, true);
document.addEventListener('keydown', splitInfo, true);

// ---- The Android app draws Departures itself: the same board, as data (window.trakzApp in route.js) ----
const plainText = (h) => String(h || '').replace(/<[^>]*>/g, ' ').replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/\s+/g, ' ').trim();
const endParts = (text) => {
  const names = endsHtml.names ??= new Set([...state.stationByCrs.values()].map((s) => s.n));
  const parts = [];
  for (const bit of String(text || '').split(' and ')) {
    const prev = parts.at(-1);
    if (prev !== undefined && [...names].some((n) => n.startsWith(`${prev} and ${bit}`))) parts[parts.length - 1] = `${prev} and ${bit}`;
    else parts.push(bit);
  }
  return parts;
};
/** One row of the board, as rowHtml draws it. */
function rowModel(x) {
  const st = status(x);
  const rm = rowMode(x);
  const other = rm === 'dep' ? x.dest : x.origin;
  const l = rm === 'dep' ? b.ldb[x.key] : null;
  const kind = kindOf(x);
  const passing = has(x.passW);
  const gone = nowMode() && isPast(x);
  const lvl = busyLevel(l?.s, x);
  const termAt = rm === 'dep' && !st?.x ? terminates(l?.s) : null;
  const la = rm === 'arr' && has(x.depW) ? b.ldb[x.key] : null;
  const arrTerm = rm === 'arr' && has(x.depW) ? (endsHere(x) ? { here: true } : la && !la.x ? terminates(la.s) : null) : null;
  const pc = rm === 'dep' && !st?.x ? patternChange(l?.s, b.crs, b.tt.get(x.key)) : null;
  const why = l?.reason || shortReason(l?.s?.r) || st?.reason || '';
  const bands = [];
  const note = (text, warn = false) => bands.push({ kind: 'note', text, warn });
  if (st?.x) {
    const w = xWords(x, l?.s, st);
    if (st.ends) note(alteration(why), true);
    else if (w) { note(w); note(alteration(why), true); }
    else note(causeOnly(why) || 'Cancelled');
  } else {
    if (termAt && !termAt.here && (passing || termAt.name === other)) bands.push({ kind: 'band', text: `Terminates at ${termAt.name}` });
    if (termAt?.here) bands.push({ kind: 'band', text: 'Terminates here' });
    if (pc && !pc.x) bands.push({ kind: 'band', text: patternLabel(pc), beta: true, more: patternWords(pc) });
    if (pc?.x || (termAt && !termAt.here)) note(alteration(why), true);
    else if (st?.reason) note(causeOnly(st.reason), true);
  }
  const cut = (orig, term) => (term && (term.here || term.name !== orig) ? (term.here ? 'Terminates here' : term.name) : null);
  const parts = passing ? [`${x.origin} to ${x.dest}`] : endParts(rm === 'dep' && !termAt && !st?.x ? goesTo(x, l?.s) : other);
  return {
    key: x.key, mode: rm, time: fmtWall(timeOf(x)), struck: !!st?.x, other: passing || kind === 'freight' || kind === 'ecs',
    live: st && !st.x ? { text: st.text, cls: st.cls } : null,
    icon: isShip(x) ? 'ferry' : x.flags.includes('B') ? 'bus' : 'train',
    cat: kind === 'freight' ? 'frt' : kind === 'ecs' ? 'ecs' : trainCat(x),
    op: kind === 'freight' ? 'Freight' : kind === 'ecs' ? 'Not in service' : x.flags.includes('B') ? 'Rail replacement bus' : (operatorName(x.atoc) || svcName(x)),
    hc: x.hc || '',
    tag: passing ? passesWord(x) : gone && !st?.x ? (rm === 'dep' ? 'Departed' : 'Arrived') : null,
    tag2: passing && gone && !st?.x ? 'Passed' : null,
    dest: parts, destCut: passing ? null : st?.ends ? 'Terminates here' : cut(other, termAt),
    split: parts.length > 1 ? (rm !== 'dep'
      ? `This train comes in two parts that join on the way: one from ${parts.slice(0, -1).join(', ')} and the other from ${parts.at(-1)}.`
      : `This train divides on the way: one part goes to ${parts.slice(0, -1).join(', ')} and the other to ${parts.at(-1)}. Check the coach sequence in Journey information for which part to sit in.`) : !passing && gains(x, l) ? GAINS : null,
    to: arrTerm ? { dest: x.dest, cut: cut(x.dest, arrTerm) } : null,
    busy: lvl || 0, busyWord: OCC_WORD[lvl] || '',
    endsHere: rm === 'arr' && !passing && !has(x.depW),
    plat: l?.plat || x.plat || '', platChanged: !!(l?.plat && x.plat && l.plat !== x.plat),
    coaches: kind === 'pax' ? coachCount(x, l) : 0,
    past: gone, x: !!st?.x, ends: !!st?.ends, other: passing || kind === 'freight' || kind === 'ecs',
    bands,
  };
}
/** Station notices, as bannersHtml lists them. */
function noticesModel() {
  const out = b.msgs.map((m) => ({ text: plainText(m), kind: 'warn' }));
  const t = b.tflInfo;
  if (t) {
    t.disruptions.forEach((d) => out.push({ text: plainText(d.text), kind: 'warn' }));
    t.status.forEach((l) => out.push({ text: `${l.name}: ${l.desc}. ${reasonText(l)}`, bold: `${l.name}: ${l.desc}.`, kind: l.sev <= 6 ? 'bad' : 'warn' }));
  }
  return out;
}
export const boardApp = {
  host: null,
  /** Fetches the open board (or train) again now. */
  async reload() { if (!b.crs) return; await refresh(); if (b.train) await showTrain(true); else render(); },
  /** Opens (or refreshes) the board for a station; view 'dep' or 'arr'. */
  async open(crs, view) {
    if (view && view !== VIEW.v) { VIEW.v = view; storage.set('trakz.boardView', VIEW.v); }
    const host = (boardApp.host ??= document.createElement('div'));
    if (b.el !== host || b.crs !== crs || !b.calls.length) await openBoard(host, crs);
    else await refresh();
    return boardApp.model();
  },
  model() {
    const st = state.stationByCrs.get(b.crs);
    const c = center();
    const dayOf = (w) => new Date(dateWallMs(wallDate(w))).toLocaleDateString('en-GB', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'long', ...(wallDate(w).slice(0, 4) === wallDate(wallNow()).slice(0, 4) ? {} : { year: 'numeric' }) }).replace(',', '');
    const when = `${b.at === null || wallDate(c) === wallDate(wallNow()) ? 'Today' : new Date(dateWallMs(wallDate(c))).toLocaleDateString('en-GB', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short' })}, ${fmtWall(c)}`;
    const rows = b.crs && !isStop(b.crs) ? visible() : [];
    const empty = !b.crs ? 'Search for a station to see its departures and arrivals.'
      : b.loading && !b.calls.length ? 'Loading the timetable…'
      : b.error ? `Couldn't load this station (${b.error}).`
      : !rows.length ? emptyText() : null;
    return {
      crs: b.crs, name: st?.n || '', stop: !!(b.crs && isStop(b.crs)), view: VIEW.v, live: b.live, at: b.at,
      when: b.live ? 'Live' : when, filter: filterText(), day: dayOf(c), updated: updatedText(), loading: b.loading,
      empty, notices: noticesModel(), rows: rows.map(rowModel),
    };
  },
  async act(name, arg) {
    const via = async () => { if (b.filter.before || b.filter.after) await loadVia(); };
    if (name === 'view') {
      if (VIEW.v !== arg) {
        VIEW.v = arg === 'arr' ? 'arr' : 'dep';
        storage.set('trakz.boardView', VIEW.v);
        const f = b.filter.before || b.filter.after;
        if (f) { b.filter.before = VIEW.v === 'arr' ? f : null; b.filter.after = VIEW.v === 'arr' ? null : f; await loadVia(); }
      }
    } else if (name === 'now') { b.at = null; b.span = 2; b.early = 0; await load(); await via(); }
    else if (name === 'earlier') { b.early += 1; await refresh(); }
    else if (name === 'later') { b.span += 2; await refresh(); }
    else if (name === 'when') {
      // arg: { at: wall ms or null, live: bool }, as the Date/Time page's Apply
      if (arg.live !== b.live) { b.live = !!arg.live; storage.set('trakz.boardLive', b.live); schedule(); }
      b.at = arg.at ?? null; b.span = 2; b.early = 0;
      await load(); await via();
    } else if (name === 'filter') await boardApp.setFilter(arg);
    else if (name === 'refresh') await refresh();
    return boardApp.model();
  },
  /** Another train's page from its board (a train's other section, "View section"): the board moved to it if needed. */
  async trainAt(crs, key) {
    await boardApp.open(crs);
    if (![...b.calls, ...b.others].some((x) => x.key === key) && b.crs && !isStop(b.crs)) {
      const r = (await stationCalls(b.crs, [key.split('@')[1]]).catch(() => [])).find((x) => x.key === key);
      if (r) { b.at = r.depW ?? r.arrW; await load(); }
    }
    if ([...b.calls, ...b.others].some((x) => x.key === key)) return boardApp.train(key);
    // Not on any board here (a sleeper's section that splits off without a public stop): opened from its own timetable
    const [uid, date] = key.split('@');
    const svc = await service(uid, date).catch(() => null);
    const calls = (svc?.calls || []).filter((c) => !c.isPass && c.crs);
    const at = calls.find((c) => c.crs === crs && c.depW !== null) || calls.find((c) => c.depW !== null);
    if (!at) return null;
    const x = { uid, hc: svc.hc, atoc: svc.atoc, origin: calls[0].name, dest: calls.at(-1).name, arr: at.arr, dep: at.dep, plat: at.plat || '', flags: '', date, key,
      arrW: at.arrW, depW: at.depW, startW: calls[0].depW ?? at.depW, endW: calls.at(-1).arrW ?? at.depW };
    let host = boardApp.trainHost;
    if (!host) { host = boardApp.trainHost = document.createElement('div'); host.style.display = 'none'; document.body.append(host); }
    boardApp.trainKey = key;
    await openTrainInfo(host, x, { crs: at.crs, mode: 'dep', lv: null, trust: null });
    return domTree(host);
  },
  /** A train's page as data (route.js domTree): opened on a hidden element so the site's own page logic runs. */
  async train(key) {
    const x = [...b.calls, ...b.others].find((y) => y.key === key);
    if (!x) return null;
    let host = boardApp.trainHost;
    if (!host) { host = boardApp.trainHost = document.createElement('div'); host.style.display = 'none'; document.body.append(host); }
    boardApp.trainKey = key;
    await openTrainInfo(host, x, { crs: b.crs, mode: rowMode(x), lv: rowMode(x) === 'dep' ? b.ldb[x.key] : null, trust: b.trust[x.key] });
    return domTree(host);
  },
  /** The drawing for a row's (i), as data: null when there's none (the app shows the row's words). */
  async splitCards(key) {
    const h = await splitDiagram(key);
    if (!h) return null;
    const el = document.createElement('div');
    el.innerHTML = h;
    return domTree(el);
  },
  trainTab(tab) {
    const host = boardApp.trainHost;
    if (tab === 'split') { host?.querySelector('.db-head [data-split]')?.click(); return host ? domTree(host) : null; }
    (host?.querySelector(`.db-tabs [data-tab="${tab}"]`) || host?.querySelector(`[data-tab="${tab}"]`))?.click();
    return host ? domTree(host) : null;
  },
  async trainRefresh() {
    const x = [...b.calls, ...b.others].find((y) => y.key === boardApp.trainKey);
    if (!x || !boardApp.trainHost) return null;
    await refresh();
    await openTrainInfo(boardApp.trainHost, x, { crs: b.crs, mode: rowMode(x), lv: rowMode(x) === 'dep' ? b.ldb[x.key] : null, trust: b.trust[x.key], quiet: true });
    return domTree(boardApp.trainHost);
  },
  /** What the Filter page shows. */
  filterState() {
    const fdir = VIEW.v === 'arr' ? 'before' : 'after';
    const via = b.filter.before || b.filter.after;
    const ops = [...new Set(b.calls.map((x) => x.atoc).filter(Boolean))].sort((p, q) => (operatorName(p) || p).localeCompare(operatorName(q) || q));
    return {
      dir: fdir, station: via || null, stationName: via ? state.stationByCrs.get(via)?.n || via : '',
      help: VIEW.v === 'arr' ? 'Only trains that called there before arriving here' : 'Only trains that call there after leaving here',
      op: b.filter.op, ops: ops.map((o) => ({ code: o, name: operatorName(o) || o })),
      modes: RAIL_KEYS.map((k) => ({ key: k, name: MODE_NAMES[k], on: !!b.modes[k] })),
      show: SHOW.map(([k, n]) => ({ key: k, name: n, on: !!b.show[k] })),
    };
  },
  /** The Filter page's Apply: { station, op, modes: {key: bool}, show: {key: bool} }. */
  async setFilter(f) {
    const modes = { ...b.modes, ...(f.modes || {}) };
    const show = { ...b.show, ...(f.show || {}) };
    const modesChanged = JSON.stringify(modes) !== JSON.stringify(b.modes);
    const showChanged = JSON.stringify(show) !== JSON.stringify(b.show);
    b.modes = modes; storage.set('trakz.boardModes', b.modes);
    b.show = withOthers(show); storage.set('trakz.boardShow', b.show);
    b.filter.op = f.op || null;
    if (showChanged && wantOthers() && !b.others.length && b.calls.length) {
      const c = center();
      const { dates = [] } = await ttIndex();
      b.others = await stationOthers(b.crs, [wallDate(c - 86_400_000), wallDate(c), wallDate(c + 86_400_000)].filter((d) => dates.includes(d))).catch(() => []);
    }
    if (modesChanged) await refresh();
    const st = f.station && state.stationByCrs.has(f.station) ? f.station : null;
    b.filter.before = VIEW.v === 'arr' ? st : null;
    b.filter.after = VIEW.v === 'arr' ? null : st;
    await loadVia();
  },
};
