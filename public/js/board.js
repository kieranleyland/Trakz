// Station board: departures / arrivals at a station in an adjustable time window, with live status.
import { state, emit } from './state.js';
import { esc, operatorName, fmtWall, wallNow, wallDate, dateWallMs, dayLabel, storage, km, HEADCODE_MATCH_KM, MINOR_DELAY_MIN, MAJOR_DELAY_MIN } from './util.js';
import { stationCalls, ttIndex, service, callStates } from './timetable.js';
import { fetchTrust } from './live.js';
import { ldbDepartures, matchService, departureEntry } from './ldb.js';

const board = {
  crs: null,
  mode: 'dep',
  center: null, // wall ms, null = now
  half: storage.get('trakz.window', 2), // hours either side
  calls: [],
  live: {},
  cstate: {}, // key -> per-station cancellation state (see callStates)
  ldb: {}, // key -> live departure status (Darwin, departures only)
  msgs: [], // disruption messages for the station
  timer: null,
  el: null,
};

const HOUR = 3600_000;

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

function visibleCalls() {
  const c = center();
  const from = c - board.half * HOUR;
  const to = c + board.half * HOUR;
  const field = board.mode === 'dep' ? 'depW' : 'arrW';
  return board.calls.filter((x) => x[field] !== null && x[field] >= from && x[field] <= to).sort((a, b) => a[field] - b[field]);
}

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
  if (board.mode !== 'dep') return;
  const crs = board.crs;
  const c = center();
  const got = await ldbDepartures(crs, c - board.half * HOUR, c + board.half * HOUR);
  if (!got || crs !== board.crs) return;
  board.msgs = got.msgs;
  for (const call of calls) {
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

function render(scroll = false) {
  const el = board.el;
  if (!el || !board.crs || !board.active) return;
  const st = state.stationByCrs.get(board.crs);
  const c = center();
  const from = c - board.half * HOUR;
  const to = c + board.half * HOUR;
  const rows = visibleCalls();
  const stanoxes = st?.sx || [];
  const findTrain = liveTrainIndex();
  const now = wallNow();
  const field = board.mode === 'dep' ? 'depW' : 'arrW';
  let nowMarked = false;
  let listHtml = '';
  for (const call of rows) {
    if (!nowMarked && call[field] >= now && now >= from && now <= to) {
      listHtml += '<li class="now-line" aria-hidden="true"><span>Now ' + fmtWall(now) + '</span></li>';
      nowMarked = true;
    }
    const ld = board.mode === 'dep' ? board.ldb[call.key] : null;
    const s = statusFor(call, board.mode, board.live[call.key], stanoxes, board.cstate[call.key], ld);
    const plat = ld?.plat || call.plat;
    const platChanged = ld?.plat && call.plat && ld.plat !== call.plat;
    const reason = ld?.reason && (s.cls === 'bad' || s.cls === 'late' || s.cls === 'warn') ? ld.reason : '';
    const trainId = findTrain(call);
    const place = board.mode === 'dep' ? call.dest : call.origin;
    const sameStation = place === st?.n;
    listHtml += `
      <li class="call ${s.done ? 'done' : ''} ${call.flags.includes('C') || s.cls === 'bad' ? 'cancelled' : ''}" data-key="${esc(call.key)}" tabindex="0" role="button">
        <div class="when"><b>${fmtWall(call[field])}</b>${s.text ? `<span class="st ${s.cls}">${esc(s.text)}</span>` : ''}</div>
        <div class="what">
          <b>${esc(sameStation ? (board.mode === 'dep' ? `${call.dest} (terminates)` : `${call.origin} (starts)`) : place)}</b>
          <span>${esc(operatorName(call.atoc))}${call.flags.includes('B') ? ' · <em>Bus</em>' : ''}${ld?.len ? ` · ${ld.len} coaches` : ''}${trainId ? ' · <i class="livedot" title="On the map"></i>live' : ''}</span>
          ${reason ? `<span class="reason">${esc(reason)}</span>` : ''}
        </div>
        <div class="plat ${platChanged ? 'changed' : ''}" title="${platChanged ? `Platform changed from ${esc(call.plat)}` : 'Platform'}">${plat ? esc(plat) : ''}</div>
      </li>`;
  }
  const { mode, half } = board;
  const dateOpts = [-1, 0, 1].map((o) => wallDate(wallNow() + o * 86_400_000));
  const cDate = wallDate(c);
  el.innerHTML = `
    <div class="sticky-head">
    <header class="panel-top">
      <button class="icon-btn back" data-act="close" aria-label="Close station">
        <svg viewBox="0 0 24 24" width="20" height="20"><path fill="currentColor" d="M15.4 7.4 14 6l-6 6 6 6 1.4-1.4L10.8 12z"/></svg>
      </button>
      <div class="titles">
        <h2>${esc(st?.n || board.crs)} <span class="crs">${esc(board.crs)}</span></h2>
        <p class="sub">${rows.length} ${mode === 'dep' ? 'departures' : 'arrivals'} · ${fmtWall(from)}–${fmtWall(to)}${cDate !== wallDate(now) ? ` · ${dayLabel(cDate)}` : ''}</p>
      </div>
      ${(() => { const on = storage.get('trakz.saved', []).includes(board.crs); return `<button class="icon-btn save" data-act="save" aria-pressed="${on}" aria-label="${on ? 'Remove from saved stations' : 'Save station'}" title="${on ? 'Saved' : 'Save station'}">
        <svg viewBox="0 0 24 24" width="20" height="20"><path fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" d="M6 3h12v18l-6-4-6 4z"/></svg></button>`; })()}
    </header>
    <div class="seg" role="tablist">
      <button role="tab" aria-selected="${mode === 'dep'}" data-mode="dep">Departures</button>
      <button role="tab" aria-selected="${mode === 'arr'}" data-mode="arr">Arrivals</button>
    </div>
    <div class="timebar">
      <button class="chip" data-shift="-1" aria-label="One hour earlier">‹ 1 h</button>
      <input type="time" data-act="time" value="${fmtWall(c)}" aria-label="Time (UK)">
      <button class="chip" data-shift="1" aria-label="One hour later">1 h ›</button>
      <button class="chip ${board.center === null ? 'on' : ''}" data-act="now">Now</button>
    </div>
    </div>
    <div class="timebar small">
      <select data-act="day" aria-label="Day">${dateOpts.map((d) => `<option value="${d}" ${d === cDate ? 'selected' : ''}>${dayLabel(d)}</option>`).join('')}</select>
      <span>±</span>
      ${[1, 2, 3, 4].map((h) => `<button class="chip ${h === half ? 'on' : ''}" data-half="${h}" aria-label="${h} hours either side">${h} h</button>`).join('')}
    </div>
    <label class="switch"><input type="checkbox" data-act="others" ${state.showOthers ? '' : 'checked'}> Only show trains calling here on the map</label>
    ${mode === 'dep' && board.msgs.length ? `<details class="disruption"><summary>${board.msgs.length === 1 ? 'Disruption notice' : `${board.msgs.length} disruption notices`}</summary>${board.msgs.map((m) => `<p>${esc(m)}</p>`).join('')}</details>` : ''}
    <ul class="board-list">${
      board.loading && !board.calls.length ? '<li class="empty">Loading timetable…</li>'
      : board.error ? `<li class="empty">Couldn't load the timetable (${esc(board.error)}).</li>`
      : board.noData ? '<li class="empty">No timetable available for this date yet.</li>'
      : listHtml || `<li class="empty">No ${mode === 'dep' ? 'departures' : 'arrivals'} between ${fmtWall(from)} and ${fmtWall(to)}.</li>`
    }</ul>
    <p class="fineprint">Timetable: Network Rail SCHEDULE. Live times: National Rail Darwin (departures) and Network Rail TRUST. Times are UK time.</p>`;
  wire(el);
  if (scroll) {
    // Put "now" just under the pinned header, with a couple of earlier trains visible
    const line = el.querySelector('.now-line');
    const head = el.querySelector('.sticky-head');
    el.scrollTop = line ? Math.max(0, line.offsetTop - (head?.offsetHeight || 0) - 110) : 0;
  }
}

function wire(el) {
  el.querySelector('[data-act="close"]').onclick = () => emit('close-panel');
  el.querySelector('[data-act="save"]').onclick = (e) => {
    emit('toggle-saved', board.crs);
    const on = storage.get('trakz.saved', []).includes(board.crs);
    e.currentTarget.setAttribute('aria-pressed', String(on));
    e.currentTarget.setAttribute('aria-label', on ? 'Remove from saved stations' : 'Save station');
    emit('toast', on ? 'Station saved' : 'Removed from saved stations');
  };
  el.querySelectorAll('[data-mode]').forEach((b) => (b.onclick = () => { board.mode = b.dataset.mode; refreshLive().then(() => render(true)); render(true); }));
  el.querySelectorAll('[data-shift]').forEach((b) => (b.onclick = () => setCenter(center() + Number(b.dataset.shift) * HOUR)));
  el.querySelectorAll('[data-half]').forEach((b) => (b.onclick = () => {
    board.half = Number(b.dataset.half);
    storage.set('trakz.window', board.half);
    refreshLive().then(() => render());
    render();
  }));
  el.querySelector('[data-act="now"]').onclick = () => setCenter(null);
  const day = el.querySelector('[data-act="day"]');
  const time = el.querySelector('[data-act="time"]');
  const apply = () => {
    const [h, m] = (time.value || '00:00').split(':').map(Number);
    setCenter(dateWallMs(day.value) + (h * 60 + m) * 60_000);
  };
  day.onchange = apply;
  time.onchange = apply;
  el.querySelector('[data-act="others"]').onchange = (e) => {
    state.showOthers = !e.target.checked;
    storage.set('trakz.showOthers', state.showOthers);
    emit('filter-changed');
  };
  const open = (li) => {
    const call = board.calls.find((c) => c.key === li.dataset.key);
    if (call) emit('open-service', { uid: call.uid, date: call.date, hc: call.hc, startW: call.startW, endW: call.endW, from: board.crs });
  };
  el.querySelectorAll('li.call').forEach((li) => {
    li.onclick = () => open(li);
    li.onkeydown = (e) => { if (e.key === 'Enter') open(li); };
  });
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
    const list = board.el.querySelector('.board-list');
    const top = list?.parentElement?.scrollTop;
    render();
    if (top !== undefined) board.el.querySelector('.board-list').parentElement.scrollTop = top;
  }
}
export const boardCrs = () => board.crs;
