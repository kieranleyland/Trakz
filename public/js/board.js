// Station board (CCLDB-style): arrivals and departures at a station in an adjustable time window, with live status.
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
  timer: null,
  el: null,
};

const HOUR = 3600_000;
const BEFORE = 0.5 * HOUR; // window: 30 min before the chosen time …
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

const sortTime = (x) => x.arrW ?? x.depW;

function visibleCalls() {
  const c = center();
  const from = c - BEFORE;
  const to = c + after();
  const inWin = (t) => t !== null && t >= from && t <= to;
  return board.calls
    .filter((x) => inWin(x.arrW) || inWin(x.depW))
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


/** Station name with its code, linked to that station's board. */
function placeLink(name) {
  const crs = destCrsOf(name);
  return crs ? `<a href="#station/${crs}" class="stn" data-crs="${crs}">${esc(name)} <span class="crs">${crs}</span></a>` : esc(name || '');
}

/** "Exp 22:11" / "Dep 22:11" -> cell for the expected column. */
function expCell(s) {
  if (!s.text) return '';
  const t = s.text.replace(/^(Exp|Dep|Arr) /, '');
  return `<span class="st ${s.cls} ${s.done ? 'act' : ''}" title="${s.done ? 'Actual' : 'Expected'}">${esc(t)}</span>`;
}

/** Minutes past the expected time with no report yet (blank if unknown or reported). */
function overdue(call, sA, sD, ld, live, now, onMap) {
  // Only trains TRUST is tracking and that are still running (on the map): Darwin alone can't
  // tell "not reported yet" from "gone without a report"
  if (!live || !onMap) return 0;
  if ([sA, sD].some((x) => x.cls === 'bad')) return 0;
  if (sD.done) return 0;
  const late = (ld?.late ?? live?.v ?? 0) * 60_000;
  let exp = null;
  if (call.arrW !== null && !sA.done) exp = call.arrW + late;
  else if (call.depW !== null) exp = call.depW + late;
  if (exp === null) return 0;
  const m = Math.floor((now - exp) / 60_000);
  return m >= 1 ? m : 0;
}

function render(scroll = false) {
  const el = board.el;
  if (!el || !board.crs || !board.active) return;
  const st = state.stationByCrs.get(board.crs);
  const c = center();
  const from = c - BEFORE;
  const to = c + after();
  const rows = visibleCalls();
  const stanoxes = st?.sx || [];
  const findTrain = liveTrainIndex();
  const now = wallNow();
  const tocs = [...new Set(board.calls.map((x) => x.atoc).filter(Boolean))].sort((a, b) => operatorName(a).localeCompare(operatorName(b)));
  let nowMarked = false;
  let body = '';
  for (const call of rows) {
    const t = sortTime(call);
    if (!nowMarked && t >= now && now >= from && now <= to) {
      body += `<tr class="now-row" aria-hidden="true"><td colspan="11"><span>Now ${fmtWall(now)}</span></td></tr>`;
      nowMarked = true;
    }
    const ld = board.ldb[call.key];
    const live = board.live[call.key];
    const cs = board.cstate[call.key];
    const sA = call.arrW !== null ? statusFor(call, 'arr', live, stanoxes, cs, ld && !ld.done ? ld : null) : { text: '', cls: '' };
    const sD = call.depW !== null ? statusFor(call, 'dep', live, stanoxes, cs, ld) : { text: '', cls: '' };
    const plat = ld?.plat || call.plat;
    const platChanged = ld?.plat && call.plat && ld.plat !== call.plat;
    const trainId = findTrain(call);
    const od = overdue(call, sA, sD, ld, live, now, !!trainId);
    const reason = ld?.reason || '';
    const starts = call.arrW === null || call.origin === st?.n;
    const terms = call.depW === null || call.dest === st?.n;
    const cancelled = call.flags.includes('C') || (sA.cls === 'bad' && sD.cls === 'bad') || (sA.cls === 'bad' && call.depW === null) || (sD.cls === 'bad' && call.arrW === null);
    const done = (sD.done || (call.depW === null && sA.done));
    body += `
      <tr class="call ${done ? 'done' : ''} ${cancelled ? 'cancelled' : ''}" data-key="${esc(call.key)}" tabindex="0">
        <td class="t">${call.arrW !== null ? fmtWall(call.arrW) : ''}</td>
        <td class="e">${expCell(sA)}</td>
        <td class="pl">${starts ? '<span class="muted">Starts here</span>' : placeLink(call.origin)}</td>
        <td class="toc" title="${esc(operatorName(call.atoc))}">${esc(call.atoc || '')}</td>
        <td class="hcode"><b>${esc(call.hc || '')}</b>${trainId ? '<i class="livedot" title="On the map"></i>' : ''}${call.flags.includes('B') ? ' <em class="bus">Bus</em>' : ''}</td>
        <td class="plat-c"><span class="plat ${platChanged ? 'changed' : ''}" title="${platChanged ? `Platform changed from ${esc(call.plat)}` : 'Platform'}">${plat ? esc(plat) : ''}</span></td>
        <td class="pl">${terms ? '<span class="muted">Terminates</span>' : placeLink(call.dest)}</td>
        <td class="t">${call.depW !== null ? fmtWall(call.depW) : ''}</td>
        <td class="e">${expCell(sD)}</td>
        <td class="od">${od ? `<span class="st late">${od}′</span>` : ''}</td>
        <td class="dr">${reason ? `<span class="reason">${esc(reason)}</span>` : ''}</td>
      </tr>`;
  }
  const dateOpts = [-1, 0, 1].map((o) => wallDate(wallNow() + o * 86_400_000));
  const cDate = wallDate(c);
  const filt = board.filter ? state.stationByCrs.get(board.filter) : null;
  const auto = board.center === null;
  const empty = (msg) => `<tr><td colspan="11" class="empty">${msg}</td></tr>`;
  el.innerHTML = `
    <header class="panel-top ldb-top">
      <button class="icon-btn back" data-act="close" aria-label="Back to stations">
        <svg viewBox="0 0 24 24" width="20" height="20"><path fill="currentColor" d="M15.4 7.4 14 6l-6 6 6 6 1.4-1.4L10.8 12z"/></svg>
      </button>
      <div class="titles">
        <h2>${esc(st?.n || board.crs)} <span class="crs">${esc(board.crs)}</span></h2>
        <p class="sub">${auto ? '<i class="livedot"></i>Auto update · ' : ''}${rows.length} trains · ${fmtWall(from)}–${fmtWall(to)}${cDate !== wallDate(now) ? ` · ${dayLabel(cDate)}` : ''}</p>
      </div>
    </header>
    <form class="ldb-form" onsubmit="return false">
      <label class="ldb-field loc"><span>Location</span><input list="station-names" data-act="loc" value="${esc(st?.n || board.crs)}" autocomplete="off" spellcheck="false"></label>
      <label class="ldb-field loc"><span>Filter location</span><input list="station-names" data-act="filter" value="${esc(filt?.n || '')}" placeholder="Calling at…" autocomplete="off" spellcheck="false"></label>
      <label class="ldb-field"><span>Time</span><span class="ldb-time"><input type="time" data-act="time" value="${fmtWall(c)}"><button type="button" class="chip ${auto ? 'on' : ''}" data-act="now" aria-pressed="${auto}">Auto</button></span></label>
      <label class="ldb-field"><span>Date</span><select data-act="day">${dateOpts.map((d) => `<option value="${d}" ${d === cDate ? 'selected' : ''}>${dayLabel(d)}</option>`).join('')}</select></label>
      <label class="ldb-field"><span>TOC</span><select data-act="toc"><option value="">All operators</option>${tocs.map((t) => `<option value="${esc(t)}" ${t === board.toc ? 'selected' : ''}>${esc(operatorName(t))} (${esc(t)})</option>`).join('')}</select></label>
    </form>
    ${board.msgs.length ? `<div class="disruption">${board.msgs.map((m) => `<p>${esc(m)}</p>`).join('')}</div>` : ''}
    <div class="ldb-bar">
      <button class="chip" data-shift="-1">−1 h</button>
      <button class="chip" data-act="refresh">Refresh</button>
      <button class="chip" data-shift="1">+1 h</button>
    </div>
    <div class="ldb-wrap">
      <table class="ldb">
        <thead><tr>
          <th class="t">Sched<br>arr</th><th class="e">Exp<br>arr</th><th>From</th><th>TOC</th><th>Headcode</th><th>Plat</th><th>To</th>
          <th class="t">Sched<br>dep</th><th class="e">Exp<br>dep</th><th title="Overdue (minutes)">Overdue</th><th>Delay reason</th>
        </tr></thead>
        <tbody>${
          board.loading && !board.calls.length ? empty('Loading timetable…')
          : board.error ? empty(`Couldn't load the timetable (${esc(board.error)}).`)
          : board.noData ? empty('No timetable available for this date yet.')
          : body || empty(`No trains between ${fmtWall(from)} and ${fmtWall(to)}${filt ? ` calling at ${esc(filt.n)}` : ''}${board.toc ? ` run by ${esc(operatorName(board.toc))}` : ''}.`)
        }</tbody>
      </table>
    </div>
    <p class="fineprint">Timetable: Network Rail SCHEDULE. Live times: National Rail Darwin and Network Rail TRUST. Italic times are expected, upright times are actual. Times are UK time.</p>`;
  wire(el);
  if (scroll) {
    const line = el.querySelector('.now-row');
    // Only scroll when "now" is out of sight, and then keep a few earlier trains above it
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
  el.querySelector('[data-act="refresh"]').onclick = () => refreshLive().then(() => render());
  el.querySelector('[data-act="now"]').onclick = () => setCenter(null);
  const day = el.querySelector('[data-act="day"]');
  const time = el.querySelector('[data-act="time"]');
  const apply = () => {
    const [h, m] = (time.value || '00:00').split(':').map(Number);
    setCenter(dateWallMs(day.value) + (h * 60 + m) * 60_000);
  };
  day.onchange = apply;
  time.onchange = apply;
  el.querySelectorAll('a.stn').forEach((a) => (a.onclick = (e) => {
    e.preventDefault();
    e.stopPropagation();
    emit('select-station', { crs: a.dataset.crs, fly: false });
  }));
  const open = (tr) => {
    const call = board.calls.find((c) => c.key === tr.dataset.key);
    if (call) emit('open-service', { uid: call.uid, date: call.date, hc: call.hc, startW: call.startW, endW: call.endW, from: board.crs });
  };
  el.querySelectorAll('tr.call').forEach((tr) => {
    tr.onclick = () => open(tr);
    tr.onkeydown = (e) => { if (e.key === 'Enter') open(tr); };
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
    const wrap = board.el.querySelector('.ldb-wrap');
    const left = wrap?.scrollLeft || 0;
    render();
    board.el.scrollTop = top;
    const w2 = board.el.querySelector('.ldb-wrap');
    if (w2) w2.scrollLeft = left;
  }
}
export const boardCrs = () => board.crs;
