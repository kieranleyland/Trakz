// Route finder: direct trains and journeys with one change, with live times from Darwin where available.
import { state, emit } from './state.js';
import { esc, operatorName, fmtWall, wallNow, wallDate, dateWallMs, dayLabel, storage, km } from './util.js';
import { stationCalls, service } from './timetable.js';
import { directJourneys, changeJourneys, bestJourneys, MIN_CHANGE_MS } from './plan.js';
import { ldbDepartures, departureEntry, hm, diffMin } from './ldb.js';
import { fitStations } from './map.js';

const HOURS = 3;
const route = { el: null, from: null, to: null, center: null, rows: [], live: {}, open: null, loading: false, finding: false, error: null, timer: 0, seq: 0 };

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
  const start = c - 10 * 60_000;
  const end = c + HOURS * 3_600_000;
  const dates = [...new Set([wallDate(start), wallDate(end + 4 * 3_600_000)])];
  try {
    const [here, there] = await Promise.all([stationCalls(from, dates), stationCalls(to, dates)]);
    if (seq !== route.seq) return;
    route.rows = bestJourneys(directJourneys(from, to, here, there, start, end));
    route.loading = false;
    route.finding = true;
    render();
    // Journeys with a change: find stations served both by trains from here and by trains to there
    const via = await interchanges(from, to, here, there, start, end, dates).catch(() => new Map());
    if (seq !== route.seq) return;
    route.rows = bestJourneys([...route.rows, ...changeJourneys(from, to, here, there, via, start, end)]);
    route.finding = false;
    render();
    await refreshLive();
    if (seq === route.seq) render();
  } catch (err) {
    if (seq !== route.seq) return;
    route.loading = false;
    route.finding = false;
    route.error = err.message || 'error';
    render();
  }
}

/**
 * Likely change stations: stations that trains leaving `from` call at afterwards and trains reaching `to`
 * call at beforehand (from a sample of each), not far off the way. Returns Map CRS -> that station's calls.
 */
async function interchanges(from, to, here, there, start, end, dates) {
  const a = state.stationByCrs.get(from);
  const b = state.stationByCrs.get(to);
  const sample = (calls, ok, group) => {
    const seen = new Map();
    for (const c of calls) {
      if (!ok(c)) continue;
      const g = group(c);
      if (!seen.has(g)) seen.set(g, c);
    }
    return [...seen.values()].slice(0, 24);
  };
  const outs = sample(here, (c) => c.depW !== null && c.depW >= start && c.depW <= end, (c) => `${c.dest}|${c.atoc}|${c.hc?.[0]}`);
  const ins = sample(there, (c) => c.arrW !== null && c.arrW >= start && c.arrW <= end + 3 * 3_600_000, (c) => `${c.origin}|${c.atoc}|${c.hc?.[0]}`);
  const stops = async (list, crs, after) => {
    const set = new Set();
    const svcs = await Promise.all(list.map((c) => service(c.uid, c.date).catch(() => null)));
    for (const svc of svcs) {
      const calls = (svc?.calls || []).filter((x) => x.crs && !x.isPass);
      const i = calls.findIndex((x) => x.crs === crs);
      if (i < 0) continue;
      for (const x of after ? calls.slice(i + 1) : calls.slice(0, i)) set.add(x.crs);
    }
    return set;
  };
  const [reach, feed] = await Promise.all([stops(outs, from, true), stops(ins, to, false)]);
  const direct = km(a, b);
  const cands = [...reach].filter((x) => x !== from && x !== to && feed.has(x) && state.stationByCrs.has(x))
    .map((x) => { const st = state.stationByCrs.get(x); return [x, km(a, st) + km(st, b)]; })
    .filter(([, d]) => d <= direct * 1.6 + 15)
    .sort((p, q) => p[1] - q[1]).slice(0, 8);
  const lists = await Promise.all(cands.map(([x]) => stationCalls(x, dates).catch(() => [])));
  return new Map(cands.map(([x], i) => [x, lists[i]]));
}

/** Live departure status for each leg, and the expected arrival at the end of the leg. */
async function refreshLive() {
  const legs = route.rows.flatMap((j) => j.legs);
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
    const got = await ldbDepartures(crs, Math.min(...deps), Math.max(...deps)).catch(() => null);
    if (!got) return;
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
      route.live[liveKey(l)] = { e: departureEntry(s), arrLate };
    }
  }));
}
const liveKey = (l) => `${l.from}|${l.dep.key}`;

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
  const name = (crs) => state.stationByCrs.get(crs)?.n || crs;
  const durText = (ms) => { const m = Math.round(ms / 60_000); return m >= 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m} min`; };
  const rows = route.rows.map((j, i) => {
    const first = j.legs[0];
    const last = j.legs.at(-1);
    const l0 = route.live[liveKey(first)];
    const lN = route.live[liveKey(last)];
    const s = depStatus(l0);
    const cancelled = j.legs.some((l) => route.live[liveKey(l)]?.e?.x);
    const arrExp = lN?.arrLate === 'x' ? ' · cancelled there' : lN?.arrLate > 0 ? ` · exp ${fmtWall(j.arrW + lN.arrLate * 60_000)}` : '';
    const plat = l0?.e?.plat || first.dep.plat;
    const reason = [l0, lN].find((l) => l?.e?.reason && depStatus(l).cls !== 'ok')?.e.reason;
    let detail;
    let risk = '';
    if (j.changes === 0) detail = `${operatorName(first.dep.atoc)} · direct · to ${first.dep.dest}`;
    else {
      const x = first.to;
      const wait = last.dep.depW - first.arr.arrW;
      const ops = [...new Set(j.legs.map((l) => operatorName(l.dep.atoc)))];
      detail = `Change at ${name(x)} (${durText(wait)}) · ${ops.join(', then ')}`;
      const late1 = route.live[liveKey(first)]?.arrLate;
      if (late1 === 'x' || (typeof late1 === 'number' && first.arr.arrW + late1 * 60_000 > last.dep.depW - 2 * 60_000)) risk = 'Connection at risk: the first train is expected late.';
    }
    const open = route.open === j.key;
    const legsHtml = j.changes ? `<div class="legs" ${open ? '' : 'hidden'}>${j.legs.map((l, k) => {
      const lv = route.live[liveKey(l)];
      const st = depStatus(lv);
      const p = lv?.e?.plat || l.dep.plat;
      return `<button class="leg" data-j="${i}" data-leg="${k}">
        <span class="leg-time">${fmtWall(l.dep.depW)}${st.text ? ` <small class="st ${st.cls}">${esc(st.text)}</small>` : ''}</span>
        <span class="leg-what"><b>${esc(name(l.from))} → ${esc(name(l.to))}</b><small>Arrives ${fmtWall(l.arr.arrW)} · ${esc(operatorName(l.dep.atoc))} · to ${esc(l.dep.dest)}${p ? ` · platform ${esc(p)}` : ''}</small></span>
        <span class="leg-go" aria-hidden="true">›</span>
      </button>`;
    }).join('')}</div>` : '';
    return `
      <li class="call journey ${j.changes ? 'with-change' : ''} ${cancelled ? 'cancelled' : ''} ${j.depW < now - 60_000 && !l0?.e ? 'done' : ''}" data-j="${i}" tabindex="0" role="button" aria-expanded="${j.changes ? open : ''}">
        <div class="when"><b>${fmtWall(j.depW)}</b>${s.text ? `<span class="st ${s.cls}">${esc(s.text)}</span>` : ''}</div>
        <div class="what">
          <b>Arrives ${fmtWall(j.arrW)}<small class="dur"> · ${durText(j.arrW - j.depW)}</small></b>
          <span>${esc(detail)}${esc(arrExp)}</span>
          ${risk ? `<span class="reason">${esc(risk)}</span>` : reason ? `<span class="reason">${esc(reason)}</span>` : ''}
        </div>
        <div class="plat" title="Platform">${plat ? esc(plat) : ''}</div>
        ${legsHtml}
      </li>`;
  }).join('');
  const dateOpts = [0, 1, 2].map((o) => wallDate(wallNow() + o * 86_400_000));
  const cDate = wallDate(c);
  el.innerHTML = `
    <div class="sticky-head">
    <header class="panel-top home">
      <div class="titles">
        <h2>Journey planner</h2>
        <p class="sub">${a && b ? `Leaving ${fmtWall(c)}–${fmtWall(c + HOURS * 3_600_000)}${cDate !== wallDate(now) ? ` · ${dayLabel(cDate)}` : ''}${route.finding ? ' · looking for changes…' : ''}` : 'Find trains between two stations'}</p>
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
      : rows || (route.finding ? '<li class="empty">No direct trains. Looking for journeys with a change…</li>'
        : `<li class="empty">No trains from ${esc(a.n)} to ${esc(b.n)} in the next ${HOURS} hours, direct or with one change. Try a later time.</li>`)
    }</ul>
    <p class="fineprint">Direct trains and journeys with one change of at least ${MIN_CHANGE_MS / 60_000} minutes at the same station. Check connections before you travel. Timetable: Network Rail SCHEDULE. Live times: National Rail Darwin. Times are UK time.</p>`;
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
  const openLeg = (l) => emit('open-service', { uid: l.dep.uid, date: l.dep.date, hc: l.dep.hc, startW: l.dep.startW, endW: l.dep.endW, fromRoute: true });
  el.querySelectorAll('.journey[data-j]').forEach((li) => {
    const j = route.rows[Number(li.dataset.j)];
    if (!j) return;
    const act = () => {
      if (j.changes === 0) { openLeg(j.legs[0]); return; }
      route.open = route.open === j.key ? null : j.key;
      render();
    };
    li.onclick = (e) => { if (!e.target.closest('.leg')) act(); };
    li.onkeydown = (e) => { if ((e.key === 'Enter' || e.key === ' ') && e.target === li) { e.preventDefault(); act(); } };
  });
  el.querySelectorAll('.leg').forEach((btn) => (btn.onclick = () => {
    const j = route.rows[Number(btn.dataset.j)];
    if (j) openLeg(j.legs[Number(btn.dataset.leg)]);
  }));
}
