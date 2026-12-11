// Route finder: direct trains between two stations, with live times from Darwin where available.
import { state, emit } from './state.js';
import { esc, operatorName, fmtWall, wallNow, wallDate, dateWallMs, dayLabel, storage } from './util.js';
import { stationCalls } from './timetable.js';
import { ldbDepartures, departureEntry, hm, diffMin } from './ldb.js';
import { fitStations } from './map.js';

const HOURS = 3;
const route = { el: null, from: null, to: null, center: null, rows: [], live: {}, loading: false, error: null, timer: 0, seq: 0 };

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
  route.from = from || last.from || null;
  route.to = to || last.to || null;
  route.center = null;
  clearInterval(route.timer);
  route.timer = setInterval(() => route.el && route.rows.length && refreshLive().then(render), 60_000);
  search(true);
}

async function search(fit = false) {
  const { from, to } = route;
  route.rows = [];
  route.live = {};
  route.error = null;
  if (from && to) storage.set('trakz.route', { from, to });
  if (!from || !to || from === to) { render(); return; }
  if (location.hash !== `#route/${from}/${to}`) history.replaceState(state.view, '', `#route/${from}/${to}`);
  const a = state.stationByCrs.get(from);
  const b = state.stationByCrs.get(to);
  if (fit && a && b) fitStations([[a.lo, a.la], [b.lo, b.la]]);
  route.loading = true;
  render();
  const seq = ++route.seq;
  const c = route.center ?? wallNow();
  const start = c - 30 * 60_000;
  const end = c + HOURS * 3_600_000;
  const dates = [...new Set([wallDate(start), wallDate(end)])];
  try {
    const [here, there] = await Promise.all([stationCalls(from, dates), stationCalls(to, dates)]);
    if (seq !== route.seq) return;
    const arrivals = new Map(there.map((x) => [x.key, x]));
    route.rows = here
      .filter((d) => d.depW !== null && d.depW >= start && d.depW <= end && !d.flags.includes('C'))
      .map((d) => ({ dep: d, arr: arrivals.get(d.key) }))
      .filter(({ dep, arr }) => arr && arr.arrW !== null && arr.arrW > dep.depW)
      .sort((x, y) => x.dep.depW - y.dep.depW);
    route.loading = false;
    render();
    await refreshLive();
    if (seq === route.seq) render();
  } catch (err) {
    if (seq !== route.seq) return;
    route.loading = false;
    route.error = err.message || 'error';
    render();
  }
}

/** Live departure status at the From station, and expected arrival at the To station. */
async function refreshLive() {
  const rows = route.rows;
  if (!rows.length) return;
  const got = await ldbDepartures(route.from, rows[0].dep.depW, rows.at(-1).dep.depW).catch(() => null);
  if (!got) return;
  for (const { dep } of rows) {
    const want = Math.round((dep.depW % 86_400_000) / 60_000);
    const s = got.services.find((x) => hm(x.std) === want && ((x.dc || []).includes(route.to) || (x.cp || []).some((p) => p[0] === route.to)));
    if (!s) continue;
    const e = departureEntry(s);
    const cp = (s.cp || []).find((p) => p[0] === route.to);
    let arrLate = null;
    if (cp) {
      const [, , st, et, at, x] = cp;
      const t = at && at !== 'On time' ? hm(at) : et && et !== 'On time' ? hm(et) : (at === 'On time' || et === 'On time') ? hm(st) : null;
      if (x) arrLate = 'x';
      else if (t !== null && hm(st) !== null) arrLate = diffMin(hm(st), t);
    }
    route.live[dep.key] = { e, arrLate };
  }
}

function depStatus(l) {
  const e = l?.e;
  if (!e) return { text: '', cls: '' };
  if (e.x) return { text: 'Cancelled', cls: 'bad' };
  if (e.delayed) return { text: 'Delayed', cls: 'late' };
  if (e.done) return { text: e.late > 0 ? `Left +${e.late}` : 'Departed', cls: e.late >= 5 ? 'warn' : 'ok' };
  if (e.late > 0) return { text: `Exp +${e.late}`, cls: e.late >= 15 ? 'late' : e.late >= 3 ? 'warn' : 'ok' };
  return { text: 'On time', cls: 'ok' };
}

function render() {
  const el = route.el;
  if (!el) return;
  const a = state.stationByCrs.get(route.from);
  const b = state.stationByCrs.get(route.to);
  const c = route.center ?? wallNow();
  const now = wallNow();
  const rows = route.rows.map(({ dep, arr }) => {
    const l = route.live[dep.key];
    const s = depStatus(l);
    const mins = Math.round((arr.arrW - dep.depW) / 60_000);
    const dur = mins >= 60 ? `${Math.floor(mins / 60)} h ${mins % 60} min` : `${mins} min`;
    const arrExp = l?.arrLate === 'x' ? ' · cancelled there' : l?.arrLate > 0 ? ` · exp ${fmtWall(arr.arrW + l.arrLate * 60_000)}` : '';
    const plat = l?.e?.plat || dep.plat;
    const cancelled = s.cls === 'bad';
    return `
      <li class="call journey ${cancelled ? 'cancelled' : ''} ${dep.depW < now - 60_000 && !l?.e ? 'done' : ''}" data-key="${esc(dep.key)}" tabindex="0" role="button">
        <div class="when"><b>${fmtWall(dep.depW)}</b>${s.text ? `<span class="st ${s.cls}">${esc(s.text)}</span>` : ''}</div>
        <div class="what">
          <b>Arrives ${fmtWall(arr.arrW)}<small class="dur"> · ${dur}</small></b>
          <span>${esc(operatorName(dep.atoc))} · direct · to ${esc(dep.dest)}${esc(arrExp)}</span>
          ${l?.e?.reason && s.cls !== 'ok' ? `<span class="reason">${esc(l.e.reason)}</span>` : ''}
        </div>
        <div class="plat" title="Platform">${plat ? esc(plat) : ''}</div>
      </li>`;
  }).join('');
  const dateOpts = [0, 1, 2].map((o) => wallDate(wallNow() + o * 86_400_000));
  const cDate = wallDate(c);
  el.innerHTML = `
    <div class="sticky-head">
    <header class="panel-top home">
      <div class="titles">
        <h2>Route</h2>
        <p class="sub">${a && b ? `Direct trains, ${fmtWall(c)}–${fmtWall(c + HOURS * 3_600_000)}${cDate !== wallDate(now) ? ` · ${dayLabel(cDate)}` : ''}` : 'Find direct trains between two stations'}</p>
      </div>
    </header>
    <div class="route-form">
      <label class="route-field"><span>From</span><input list="station-names" data-end="from" value="${esc(a?.n || '')}" placeholder="Station" autocomplete="off" spellcheck="false"></label>
      <button class="icon-btn swap" data-act="swap" aria-label="Swap From and To" title="Swap">
        <svg viewBox="0 0 24 24" width="20" height="20"><path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" d="M7 4v16M3 8l4-4 4 4M17 20V4M13 16l4 4 4-4"/></svg>
      </button>
      <label class="route-field"><span>To</span><input list="station-names" data-end="to" value="${esc(b?.n || '')}" placeholder="Station" autocomplete="off" spellcheck="false"></label>
    </div>
    <div class="timebar">
      <button class="chip" data-shift="-1" aria-label="One hour earlier">‹ 1 h</button>
      <input type="time" data-act="time" value="${fmtWall(c)}" aria-label="Leaving from (UK time)">
      <button class="chip" data-shift="1" aria-label="One hour later">1 h ›</button>
      <button class="chip ${route.center === null ? 'on' : ''}" data-act="now">Now</button>
    </div>
    </div>
    <div class="timebar small">
      <select data-act="day" aria-label="Day">${dateOpts.map((d) => `<option value="${d}" ${d === cDate ? 'selected' : ''}>${dayLabel(d)}</option>`).join('')}</select>
    </div>
    <ul class="board-list">${
      !a || !b ? '<li class="empty">Choose where you are leaving from and where you are going.</li>'
      : route.from === route.to ? '<li class="empty">From and To are the same station.</li>'
      : route.loading ? '<li class="empty">Finding trains…</li>'
      : route.error ? `<li class="empty">Couldn't load the timetable (${esc(route.error)}).</li>`
      : rows || `<li class="empty">No direct trains from ${esc(a.n)} to ${esc(b.n)} in the next ${HOURS} hours. Try a later time, or a route with a change.</li>`
    }</ul>
    <p class="fineprint">Direct trains only. Timetable: Network Rail SCHEDULE. Live times: National Rail Darwin. Times are UK time.</p>`;
  wire(el);
}

function wire(el) {
  if (!document.getElementById('station-names')) {
    const dl = document.createElement('datalist');
    dl.id = 'station-names';
    dl.innerHTML = state.stations.map((s) => `<option value="${esc(s.n)}">${esc(s.c)}</option>`).join('');
    document.body.append(dl);
  }
  el.querySelectorAll('input[data-end]').forEach((inp) => {
    inp.onchange = () => {
      const st = findStation(inp.value);
      if (!st) { emit('toast', `No station called "${inp.value}"`); return; }
      route[inp.dataset.end] = st.c;
      search(true);
    };
  });
  el.querySelector('[data-act="swap"]').onclick = () => {
    [route.from, route.to] = [route.to, route.from];
    search();
  };
  el.querySelectorAll('[data-shift]').forEach((btn) => (btn.onclick = () => {
    route.center = (route.center ?? wallNow()) + Number(btn.dataset.shift) * 3_600_000;
    search();
  }));
  el.querySelector('[data-act="now"]').onclick = () => { route.center = null; search(); };
  const day = el.querySelector('[data-act="day"]');
  const time = el.querySelector('[data-act="time"]');
  const setAt = () => {
    const [h, m] = (time.value || '00:00').split(':').map(Number);
    route.center = dateWallMs(day.value) + (h * 60 + m) * 60_000;
    search();
  };
  day.onchange = setAt;
  time.onchange = setAt;
  el.querySelectorAll('.journey[data-key]').forEach((li) => {
    const open = () => {
      const row = route.rows.find((r) => r.dep.key === li.dataset.key);
      if (!row) return;
      const { dep } = row;
      emit('open-service', { uid: dep.uid, date: dep.date, hc: dep.hc, startW: dep.startW, endW: dep.endW, fromRoute: true });
    };
    li.onclick = open;
    li.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); } };
  });
}
