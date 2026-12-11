// Station board (DB Navigator-style): departures or arrivals at a station in an adjustable time window, with live status.
import { state, emit } from './state.js';
import { esc, operatorName, fmtWall, wallNow, wallDate, dateWallMs, dayLabel, storage, km, HEADCODE_MATCH_KM, MINOR_DELAY_MIN, MAJOR_DELAY_MIN } from './util.js';
import { stationCalls, ttIndex, service, callStates } from './timetable.js';
import { fetchTrust } from './live.js';
import { ldbDepartures, matchService, departureEntry } from './ldb.js';

const board = {
  crs: null,
  center: null, // wall ms, null = now
  half: 2, // hours after the chosen time
  calls: [],
  live: {},
  cstate: {}, // key -> per-station cancellation state (see callStates)
  ldb: {}, // key -> live departure status (Darwin, departures only)
  msgs: [], // disruption messages for the station
  mode: storage.get('trakz.boardMode', 'dep'), // 'dep' | 'arr'
  via: {}, // 'mode:key' -> next/previous stops text
  timer: null,
  el: null,
};

const HOUR = 3600_000;
const BEFORE = 10 * 60_000; // window: 10 min before the chosen time …
const after = () => board.half * HOUR; // … to this long after (default 2 h)

export function closeBoard() {
  clearInterval(board.timer);
  board.timer = null;
  board.active = false;
}

export async function openBoard(el, crs) {
  const changed = board.crs !== crs;
  board.el = el;
  board.crs = crs;
  board.active = true;
  if (changed) {
    board.center = null;
    board.calls = [];
    board.live = {};
    board.cstate = {};
    board.ldb = {};
    board.msgs = [];
    board.via = {};
    board.filter = null;
    board.filterKeys = null;
    board.toc = null;
  }
  render(true);
  await load();
  clearInterval(board.timer);
  board.timer = setInterval(() => refreshLive().then(() => render()), 30_000);
}

const center = () => board.center ?? wallNow();

async function datesAround(c) {
  const { dates } = await ttIndex();
  const d = wallDate(c);
  const want = [wallDate(c - 86_400_000), d, wallDate(c + 86_400_000)];
  return want.filter((x) => dates.includes(x));
}

async function load() {
  const crs = board.crs;
  board.loading = true;
  render();
  try {
    const dates = await datesAround(center());
    const calls = await stationCalls(crs, dates);
    if (crs !== board.crs) return;
    board.calls = calls;
    board.noData = !dates.length;
    buildFilter(calls);
    await loadFilter();
    await refreshLive();
  } catch (err) {
    board.error = err.message;
  }
  board.loading = false;
  render(true);
}

/** Trains calling at this station today (used to filter the map). */
function buildFilter(calls) {
  const keys = new Set();
  const runs = new Map();
  for (const c of calls) {
    if (c.flags.includes('C')) continue;
    keys.add(c.key);
    if (!runs.has(c.hc)) runs.set(c.hc, []);
    runs.get(c.hc).push([c.startW, c.endW]);
  }
  state.callingFilter = { crs: board.crs, keys, runs };
  emit('filter-changed');
}

const sortTime = (x) => (board.mode === 'arr' ? x.arrW : x.depW);

function visibleCalls() {
  const c = center();
  const from = c - BEFORE;
  const to = c + after();
  const inWin = (t) => t !== null && t >= from && t <= to;
  return board.calls
    .filter((x) => inWin(sortTime(x)))
    .filter((x) => !board.toc || x.atoc === board.toc)
    .filter((x) => !board.filterKeys || board.filterKeys.has(x.key))
    .sort((a, b) => sortTime(a) - sortTime(b));
}

const findStation = (text) => {
  const q = (text || '').trim().toLowerCase();
  if (!q) return null;
  const crs = q.toUpperCase();
  if (/^[A-Z]{3}$/.test(crs) && state.stationByCrs.has(crs)) return state.stationByCrs.get(crs);
  return state.stations.find((s) => s.n.toLowerCase() === q)
    || state.stations.find((s) => s.n.toLowerCase().startsWith(q)) || null;
};

let crsByName = null;
const destCrsOf = (name) => {
  if (!crsByName) {
    crsByName = new Map();
    for (const [crs, st] of state.stationByCrs) crsByName.set(st.n, crs);
  }
  return crsByName.get(name) || null;
};

/** Live departures (Darwin): expected times, platforms, cancellations, reasons. */
async function refreshLdb(calls) {
  const crs = board.crs;
  const c = center();
  const got = await ldbDepartures(crs, c - BEFORE, c + after());
  if (!got || crs !== board.crs) return;
  board.msgs = got.msgs;
  for (const call of calls) {
    if (call.depW === null) continue;
    const e = departureEntry(matchService(got.services, call.depW, call.dest, destCrsOf));
    if (e) board.ldb[call.key] = e;
  }
}

async function refreshLive() {
  const calls = visibleCalls();
  if (!calls.length) return;
  const ldb = refreshLdb(calls).catch(() => {});
  // Timetable ID first; for trains on the map, also their TRUST ID (works even if the hub
  // missed the train's activation and so can't link it to the timetable)
  const findTrain = liveTrainIndex();
  const idKey = new Map();
  for (const c of calls) {
    const tid = state.trains.get(findTrain(c))?.details?.trainId;
    if (tid) idKey.set(c.key, `id:${tid}`);
  }
  const got = await fetchTrust([...calls.map((c) => c.key), ...idKey.values()]);
  const live = {};
  for (const c of calls) {
    const l = got[c.key] || got[idKey.get(c.key)];
    if (l) live[c.key] = l;
  }
  board.live = { ...board.live, ...live };
  // Cancelled part-way / starting late: work out whether it affects this station
  await Promise.all(calls.filter((c) => live[c.key]?.x || live[c.key]?.co).map(async (c) => {
    const svc = await service(c.uid, c.date);
    if (!svc) return;
    const states = callStates(svc, live[c.key], state.stationByCrs);
    const i = svc.calls.findIndex((x) => !x.isPass && x.crs === board.crs);
    board.cstate[c.key] = i >= 0 ? states[i] : null;
  }));
  await ldb;
}

const lateCls = (v) => (v >= MAJOR_DELAY_MIN ? 'late' : v >= MINOR_DELAY_MIN ? 'warn' : 'ok');

/** ldb: live status from Darwin for this stop ({x, delayed, late, done}), preferred over TRUST estimates. */
export function statusFor(call, mode, live, stanoxes, cstate, ldb) {
  const sched = mode === 'dep' ? call.depW : call.arrW;
  if (call.flags.includes('C')) return { text: 'Cancelled', cls: 'bad' };
  if (ldb?.x) return { text: 'Cancelled', cls: 'bad' };
  // Cancelled only from part-way, or starting later: decided per stop (cstate)
  if (cstate === 'cancelled') return { text: 'Cancelled', cls: 'bad' };
  if (cstate === 'terminates' && mode === 'dep') return { text: 'Terminates here', cls: 'bad' };
  if (cstate === 'starts' && mode === 'arr') return { text: 'Starts here', cls: 'bad' };
  if (live?.x && cstate === undefined && !ldb) return { text: 'Cancelled', cls: 'bad' };
  if (live) {
    let actual = null;
    for (const sx of stanoxes) {
      const seen = live.seen?.[sx];
      if (!seen) continue;
      actual = mode === 'dep' ? seen.d ?? seen.p ?? null : seen.a ?? seen.p ?? null;
      if (actual) break;
    }
    if (actual) {
      const late = Math.round((actual - sched) / 60_000);
      return { text: `${mode === 'dep' ? 'Dep' : 'Arr'} ${fmtWall(actual)}`, cls: lateCls(late), done: true };
    }
  }
  if (ldb) {
    if (ldb.done) return { text: `${mode === 'dep' ? 'Dep' : 'Arr'} ${fmtWall(sched + ldb.late * 60_000)}`, cls: lateCls(ldb.late), done: true };
    if (ldb.delayed) return { text: 'Delayed', cls: 'late' };
    if (ldb.late > 0) return { text: `Exp ${fmtWall(sched + ldb.late * 60_000)}`, cls: lateCls(ldb.late) };
    return { text: 'On time', cls: 'ok' };
  }
  if (live) {
    const v = live.v ?? 0;
    if (v > 0) return { text: `Exp ${fmtWall(sched + v * 60_000)}`, cls: v >= MAJOR_DELAY_MIN ? 'late' : v >= MINOR_DELAY_MIN ? 'warn' : 'ok' };
    return { text: 'On time', cls: 'ok' };
  }
  return { text: '', cls: '' };
}

/** Map timetable entries to live trains on the map. */
function liveTrainIndex() {
  const byKey = new Map();
  const byHc = new Map();
  const st = state.stationByCrs.get(board.crs);
  for (const t of state.trains.values()) {
    if (t.details?.uid) byKey.set(`${t.details.uid}@${t.details.runDate}`, t.id);
    else if (t.lat !== null && st && km(st, t) <= HEADCODE_MATCH_KM) {
      if (!byHc.has(t.descr)) byHc.set(t.descr, []);
      byHc.get(t.descr).push(t.id);
    }
  }
  const now = wallNow();
  return (c) => {
    const id = byKey.get(c.key);
    if (id) return id;
    if (now < c.startW - 30 * 60_000 || now > c.endW + 30 * 60_000) return null;
    const ids = byHc.get(c.hc);
    return ids?.length === 1 ? ids[0] : null;
  };
}


/** Next stops after this station (departures) or the last ones before it (arrivals), DB-style "via" line. */
async function loadVia(calls) {
  const crs = board.crs;
  const mode = board.mode;
  const want = calls.filter((c) => !(`${mode}:${c.key}` in board.via)).slice(0, 40);
  await Promise.all(want.map(async (c) => {
    const k = `${mode}:${c.key}`;
    board.via[k] = '';
    try {
      const svc = await service(c.uid, c.date);
      if (!svc || crs !== board.crs) return;
      const stops = svc.calls.filter((x) => !x.isPass);
      const i = stops.findIndex((x) => x.crs === crs);
      if (i < 0) return;
      if (mode === 'dep') {
        const part = stops.slice(i + 1, -1);
        board.via[k] = part.slice(0, 3).map((x) => x.name).join(', ') + (part.length > 3 ? ', …' : '');
      } else {
        const part = stops.slice(1, i);
        board.via[k] = (part.length > 3 ? '…, ' : '') + part.slice(-3).map((x) => x.name).join(', ');
      }
    } catch { /* ignore */ }
  }));
  if (want.length && crs === board.crs && mode === board.mode) render();
}

/** Turn a status into the realtime line under the scheduled time. */
function realtime(s, sched) {
  if (!s.text) return { rt: '', cls: '' };
  if (s.text === 'On time') return { rt: fmtWall(sched), cls: 'ok', label: 'On time' };
  const m = s.text.match(/^(Exp|Dep|Arr) (\d\d:\d\d)$/);
  if (m) return { rt: m[2], cls: s.cls, done: s.done, label: s.done ? (m[1] === 'Arr' ? 'Arrived' : 'Departed') : 'Expected' };
  if (s.text === 'Delayed') return { rt: 'Delayed', cls: 'late' };
  return { rt: '', cls: s.cls, msg: s.text };
}

function render(scroll = false) {
  const el = board.el;
  if (!el || !board.crs || !board.active) return;
  const st = state.stationByCrs.get(board.crs);
  const mode = board.mode;
  const c = center();
  const from = c - BEFORE;
  const to = c + after();
  const rows = visibleCalls();
  const stanoxes = st?.sx || [];
  const findTrain = liveTrainIndex();
  const now = wallNow();
  const tocs = [...new Set(board.calls.map((x) => x.atoc).filter(Boolean))].sort((a, b) => operatorName(a).localeCompare(operatorName(b)));
  let nowMarked = false;
  let lastDay = wallDate(from);
  let body = '';
  for (const call of rows) {
    const t = sortTime(call);
    if (wallDate(t) !== lastDay) {
      lastDay = wallDate(t);
      body += `<li class="jp-day">${esc(dayLabel(lastDay))}</li>`;
    }
    if (!nowMarked && t >= now && now >= from && now <= to) {
      body += `<li class="now-line" aria-hidden="true">Now ${fmtWall(now)}</li>`;
      nowMarked = true;
    }
    const ld = board.ldb[call.key];
    const live = board.live[call.key];
    const cs = board.cstate[call.key];
    const s = mode === 'dep' ? statusFor(call, 'dep', live, stanoxes, cs, ld) : statusFor(call, 'arr', live, stanoxes, cs, ld && !ld.done ? ld : null);
    const r = realtime(s, t);
    const plat = ld?.plat || call.plat;
    const platChanged = ld?.plat && call.plat && ld.plat !== call.plat;
    const trainId = findTrain(call);
    const cancelled = call.flags.includes('C') || s.text === 'Cancelled';
    const msgs = [];
    if (cancelled) msgs.push('Cancelled');
    else if (r.msg) msgs.push(r.msg);
    if (platChanged && !cancelled) msgs.push(`Platform changed to ${plat}`);
    if (ld?.reason) msgs.push(ld.reason);
    const bus = call.flags.includes('B');
    const via = board.via[`${mode}:${call.key}`];
    const place = mode === 'dep' ? call.dest : call.origin;
    body += `
      <li class="dep ${r.done ? 'done' : ''} ${cancelled ? 'cancelled' : ''}" data-key="${esc(call.key)}" tabindex="0">
        <div class="dep-time"><b>${fmtWall(t)}</b>${r.rt ? `<span class="rt ${r.cls}" title="${esc(r.label || '')}">${esc(r.rt)}</span>` : ''}</div>
        <div class="dep-main">
          <div class="dep-what"><span class="tchip ${bus ? 'bus' : ''}"><i>${bus ? 'BUS' : esc(call.atoc || 'NR')}</i>${esc(call.hc || '')}</span><span class="dep-op">${esc(operatorName(call.atoc) || '')}</span>${trainId ? '<span class="dep-live" title="This train is on the live map"><i class="livedot"></i>Live</span>' : ''}</div>
          <div class="dep-dest">${mode === 'arr' ? '<small>from</small> ' : ''}${esc(place || '')}</div>
          ${via ? `<div class="dep-via">${mode === 'dep' ? 'Calling at' : 'Via'} ${esc(via)}</div>` : ''}
          ${msgs.length ? `<div class="dep-msg">${msgs.map(esc).join(' · ')}</div>` : ''}
        </div>
        <div class="dep-plat ${platChanged ? 'changed' : ''}">${plat ? `<small>Platform</small><b>${esc(plat)}</b>` : ''}</div>
      </li>`;
  }
  const dateOpts = [-1, 0, 1, 2, 3, 4, 5, 6].map((o) => wallDate(wallNow() + o * 86_400_000));
  const cDate = wallDate(c);
  const filt = board.filter ? state.stationByCrs.get(board.filter) : null;
  const auto = board.center === null;
  const filtersOn = Boolean(filt || board.toc);
  const empty = (msg) => `<li class="jp-empty">${msg}</li>`;
  el.innerHTML = `
    <header class="panel-top ldb-top">
      <button class="icon-btn back" data-act="close" aria-label="Back to stations">
        <svg viewBox="0 0 24 24" width="20" height="20"><path fill="currentColor" d="M15.4 7.4 14 6l-6 6 6 6 1.4-1.4L10.8 12z"/></svg>
      </button>
      <div class="titles">
        <h2>${esc(st?.n || board.crs)}</h2>
        <p class="sub">${auto ? '<i class="livedot"></i>Live · updates automatically' : `${esc(dayLabel(cDate))} from ${fmtWall(c)}`}</p>
      </div>
    </header>
    <div class="jp-form db-form">
      <label class="jp-field"><input list="station-names" data-act="loc" value="${esc(st?.n || board.crs)}" autocomplete="off" spellcheck="false" aria-label="Station"></label>
      <div class="jp-when">
        <div class="jp-seg" role="group" aria-label="Departures or arrivals">
          <button type="button" data-mode="dep" aria-pressed="${mode === 'dep'}">Departures</button>
          <button type="button" data-mode="arr" aria-pressed="${mode === 'arr'}">Arrivals</button>
        </div>
        <select data-act="day" aria-label="Date">${dateOpts.map((d) => `<option value="${d}" ${d === cDate ? 'selected' : ''}>${dayLabel(d)}</option>`).join('')}</select>
        <input type="time" data-act="time" value="${fmtWall(c)}" aria-label="Time (UK)">
        <button type="button" class="chip ${auto ? 'on' : ''}" data-act="now" aria-pressed="${auto}">Now</button>
      </div>
      <div class="jp-row">
        <button type="button" class="link ${filtersOn ? 'on' : ''}" data-act="filters" aria-expanded="${!!board.showFilters}">Filter${filtersOn ? ` · ${[filt ? `calling at ${esc(filt.n)}` : '', board.toc ? esc(operatorName(board.toc)) : ''].filter(Boolean).join(', ')}` : ''}</button>
        ${filtersOn ? '<button type="button" class="link" data-act="clear">Clear</button>' : ''}
      </div>
      <div class="jp-opts" ${board.showFilters ? '' : 'hidden'}>
        <label class="jp-optsel">Only trains calling at<input list="station-names" data-act="filter" value="${esc(filt?.n || '')}" placeholder="Any station" autocomplete="off" spellcheck="false"></label>
        <label class="jp-optsel">Operator<select data-act="toc"><option value="">All operators</option>${tocs.map((x) => `<option value="${esc(x)}" ${x === board.toc ? 'selected' : ''}>${esc(operatorName(x))}</option>`).join('')}</select></label>
      </div>
    </div>
    ${board.msgs.length ? `<div class="disruption">${board.msgs.map((m) => `<p>${esc(m)}</p>`).join('')}</div>` : ''}
    <div class="jp-results">
      <button class="jp-more" data-shift="-1">Earlier</button>
      <ul class="jp-list db-list">${
        board.loading && !board.calls.length ? empty('Loading trains…')
        : board.error ? empty('Couldn\'t load trains for this station. Try again in a moment.')
        : board.noData ? empty('No timetable for this date yet.')
        : body || empty(`No ${mode === 'dep' ? 'departures' : 'arrivals'} between ${fmtWall(from)} and ${fmtWall(to)}${filt ? ` calling at ${esc(filt.n)}` : ''}${board.toc ? ` run by ${esc(operatorName(board.toc))}` : ''}.`)
      }</ul>
      <button class="jp-more" data-shift="1">Later</button>
    </div>
    <p class="fineprint">Live times from National Rail and Network Rail. All times are UK time.</p>`;
  wire(el);
  loadVia(rows);
  if (scroll) {
    const line = el.querySelector('.now-line');
    const y = line ? line.getBoundingClientRect().top - el.getBoundingClientRect().top + el.scrollTop : 0;
    el.scrollTop = line && y > el.clientHeight - 120 ? Math.max(0, y - 200) : 0;
  }
}

function wire(el) {
  el.querySelector('[data-act="close"]').onclick = () => emit('back');
  if (!document.getElementById('station-names')) {
    const dl = document.createElement('datalist');
    dl.id = 'station-names';
    dl.innerHTML = state.stations.map((s) => `<option value="${esc(s.n)}">${esc(s.c)}</option>`).join('');
    document.body.append(dl);
  }
  el.querySelector('[data-act="loc"]').onchange = (e) => {
    const s = findStation(e.target.value);
    if (!s) { emit('toast', `No station called "${e.target.value}"`); return; }
    if (s.c !== board.crs) emit('select-station', { crs: s.c, fly: false });
  };
  el.querySelectorAll('[data-mode]').forEach((b) => (b.onclick = () => {
    board.mode = b.dataset.mode;
    storage.set('trakz.boardMode', board.mode);
    render(true);
    refreshLive().then(() => render());
  }));
  el.querySelector('[data-act="filters"]').onclick = () => { board.showFilters = !board.showFilters; render(); };
  el.querySelector('[data-act="clear"]')?.addEventListener('click', () => {
    board.filter = null; board.filterKeys = null; board.toc = null;
    render(); refreshLive().then(() => render());
  });
  el.querySelector('[data-act="filter"]').onchange = async (e) => {
    const v = e.target.value.trim();
    if (!v) { board.filter = null; board.filterKeys = null; render(); refreshLive().then(() => render()); return; }
    const s = findStation(v);
    if (!s) { emit('toast', `No station called "${v}"`); return; }
    board.filter = s.c;
    await loadFilter();
    render();
    await refreshLive();
    render();
  };
  el.querySelector('[data-act="toc"]').onchange = (e) => {
    board.toc = e.target.value || null;
    render();
    refreshLive().then(() => render());
  };
  el.querySelectorAll('[data-shift]').forEach((b) => (b.onclick = () => setCenter(center() + Number(b.dataset.shift) * HOUR)));
  el.querySelector('[data-act="now"]').onclick = () => setCenter(null);
  const day = el.querySelector('[data-act="day"]');
  const time = el.querySelector('[data-act="time"]');
  const apply = () => {
    const [h, m] = (time.value || '00:00').split(':').map(Number);
    setCenter(dateWallMs(day.value) + (h * 60 + m) * 60_000);
  };
  day.onchange = apply;
  time.onchange = apply;
  const open = (li) => {
    const call = board.calls.find((c) => c.key === li.dataset.key);
    if (call) emit('open-service', { uid: call.uid, date: call.date, hc: call.hc, startW: call.startW, endW: call.endW, from: board.crs });
  };
  el.querySelectorAll('li.dep').forEach((li) => {
    li.onclick = () => open(li);
    li.onkeydown = (e) => { if (e.key === 'Enter') open(li); };
  });
}

/** Keys of trains that also call at the filter station. */
async function loadFilter() {
  if (!board.filter) { board.filterKeys = null; return; }
  const dates = await datesAround(center());
  const calls = await stationCalls(board.filter, dates);
  board.filterKeys = new Set(calls.map((x) => x.key));
}

async function setCenter(c) {
  const before = wallDate(center());
  board.center = c;
  if (wallDate(center()) !== before) await load();
  else {
    render(true);
    await refreshLive();
    render();
  }
}

/** Re-render on live train updates (cheap), keeping scroll position. */
let lastLiveRender = 0;
export function boardTrainsChanged() {
  if (Date.now() - lastLiveRender < 10_000) return;
  if (board.el?.contains(document.activeElement) && document.activeElement.matches('input, select')) return;
  lastLiveRender = Date.now();
  if (board.crs && board.el && !board.loading) {
    const top = board.el.scrollTop;
    render();
    board.el.scrollTop = top;
  }
}
export const boardCrs = () => board.crs;
