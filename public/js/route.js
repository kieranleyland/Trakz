// Journey planner (laid out like a travel-planner app): search with via / arrive-by / options, connection
// overview with live times, and a connection detail timeline. Direct trains and journeys with one change.
import { state, emit } from './state.js';
import { esc, operatorName, fmtWall, wallNow, wallDate, dateWallMs, dayLabel, storage, km } from './util.js';
import { stationCalls, service } from './timetable.js';
import { directJourneys, changeJourneys, tubeJourneys, bestJourneys } from './plan.js';
import { RAIL_TUBE, loadTube, tubeRunning } from './tube.js';
import { tflStatus, tflJourney, tflArrivals, tflLineId } from './tfl.js';
import { ldbDepartures, departureEntry, hm, diffMin } from './ldb.js';
import { fitStations } from './map.js';

const HOURS = 3;
const route = {
  el: null, from: null, to: null, via: null, showVia: false, mode: 'dep', at: null, earlier: 0, later: 0,
  opts: { direct: false, minChange: 5, ...storage.get('trakz.routeOpts', {}) }, showOpts: false,
  rows: [], live: {}, tflStatus: new Map(), tfl: new Map(), detail: null, stopsOpen: new Set(), svc: new Map(),
  loading: false, finding: false, error: null, timer: 0, seq: 0, searchedAt: 0, sig: '',
};
const H = 3_600_000;
const sigOf = () => [route.from, route.to, route.via, route.mode, route.at, route.earlier, route.later, route.opts.direct, route.opts.minChange].join('|');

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
  const f = from || last.from || null;
  const t = to || last.to || null;
  const same = f === route.from && t === route.to;
  route.from = f;
  route.to = t;
  if (!from && !to && last.via !== undefined && !same) route.via = last.via || null;
  clearInterval(route.timer);
  route.timer = setInterval(() => route.el && route.rows.length && refreshLive().then(render), 60_000);
  // Coming back from a train: keep the results (and the open connection) if they are recent
  if (same && route.rows.length && Date.now() - route.searchedAt < 10 * 60_000 && route.sig === sigOf()) { render(); return; }
  route.detail = null;
  route.earlier = 0;
  route.later = 0;
  search(true);
}

function remember() {
  const { from, to, via } = route;
  if (!from || !to) return;
  storage.set('trakz.route', { from, to, via });
  const recent = storage.get('trakz.recentRoutes', []).filter((r) => !(r.from === from && r.to === to && (r.via || null) === (via || null)));
  storage.set('trakz.recentRoutes', [{ from, to, via }, ...recent].slice(0, 6));
}

async function search(fit = false) {
  const { from, to, via } = route;
  route.rows = [];
  route.live = {};
  route.error = null;
  route.detail = null;
  route.sig = sigOf();
  if (!from || !to || from === to) { render(); return; }
  remember();
  if (location.hash !== `#route/${from}/${to}`) history.replaceState(state.view, '', `#route/${from}/${to}`);
  const a = state.stationByCrs.get(from);
  const b = state.stationByCrs.get(to);
  if (fit && a && b) fitStations([[a.lo, a.la], [b.lo, b.la]]);
  route.loading = true;
  render();
  const seq = ++route.seq;
  const c = route.at ?? wallNow();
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
  const minChange = route.opts.minChange * 60_000;
  const keep = (list) => list.filter((j) => j.arrW >= arrLo && j.arrW <= arrHi);
  try {
    const [here, there, viaCalls] = await Promise.all([stationCalls(from, dates), stationCalls(to, dates), via ? stationCalls(via, dates) : null]);
    if (seq !== route.seq) return;
    let direct = directJourneys(from, to, here, there, start, end);
    if (viaCalls) {
      // Via a station: direct trains must call there on the way
      const at = new Map(viaCalls.filter((x) => x.arrW !== null || x.depW !== null).map((x) => [x.key, x]));
      direct = direct.filter((j) => { const v = at.get(j.legs[0].dep.key); const t = v && (v.arrW ?? v.depW); return t && t > j.depW && t < j.arrW; });
    }
    route.rows = bestJourneys(keep(direct));
    route.loading = false;
    route.finding = !route.opts.direct;
    route.searchedAt = Date.now();
    render();
    if (!route.opts.direct) {
      const found = viaCalls ? { via: new Map([[via, viaCalls]]) } : await interchanges(from, to, here, there, start, end, dates).catch(() => ({ via: new Map() }));
      if (seq !== route.seq) return;
      route.rows = bestJourneys([...route.rows, ...keep(changeJourneys(from, to, here, there, found.via, start, end, { minChange }))]);
      render();
      // Across London by Tube: get off at one London terminal, Tube to another, train on
      if (!viaCalls && found.reach) {
        const extra = await londonJourneys(from, to, here, there, found, start, end, dates, minChange).catch(() => []);
        if (seq !== route.seq) return;
        route.rows = bestJourneys([...route.rows, ...keep(extra)]);
      }
      route.finding = false;
      render();
    }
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
  return { via: new Map(cands.map(([x], i) => [x, lists[i]])), reach, feed };
}

/** Journeys with a Tube (or walking) link between two London rail stations. */
async function londonJourneys(from, to, here, there, { reach, feed, via }, start, end, dates, minChange) {
  const a = state.stationByCrs.get(from);
  const b = state.stationByCrs.get(to);
  const london = (x) => RAIL_TUBE[x] && state.stationByCrs.has(x);
  const pick = (set, near, also) => [...set].filter((x) => london(x) && x !== from && x !== to)
    .sort((p, q) => km(state.stationByCrs.get(p), near) - km(state.stationByCrs.get(q), near)).slice(0, 4).concat(also ? [also] : []);
  const xs = pick(reach, b, london(from) ? from : null);
  const ys = pick(feed, a, london(to) ? to : null);
  if (!xs.length || !ys.length) return [];
  const tube = await loadTube();
  const calls = async (x) => (x === from ? here : x === to ? there : via.get(x) || stationCalls(x, dates).catch(() => []));
  const [xc, yc] = await Promise.all([Promise.all(xs.map(calls)), Promise.all(ys.map(calls))]);
  return tubeJourneys(from, to, here, there, new Map(xs.map((x, i) => [x, xc[i]])), new Map(ys.map((y, i) => [y, yc[i]])),
    tube.transfer, tubeRunning, start, end, { minChange });
}

/** Live departure status for each leg, and the expected arrival at the end of the leg. */
async function refreshLive() {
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
  if (route.rows.some(hasTube)) route.tflStatus = await tflStatus().catch(() => route.tflStatus);
  const open = route.detail && route.rows.find((x) => tripKey(x) === route.detail);
  if (open) await loadTfl(open);
}
const liveKey = (l) => `${l.from}|${l.dep.key}`;

const tflKey = (l) => `${l.from}>${l.to}@${l.depW}`;
const hasTube = (j) => j.legs.some((l) => l.kind === 'tube' && l.t.steps.some((x) => x.kind === 'tube'));

/** Live TfL information for a journey's Tube legs: TfL's route and the next trains where you board. */
async function loadTfl(j) {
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
  }));
  if (route.detail === tripKey(j)) render();
}

const name = (crs) => state.stationByCrs.get(crs)?.n || crs;
const durText = (ms) => { const m = Math.round(ms / 60_000); return m >= 60 ? `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')} min` : `${m} min`; };
const changesText = (n) => (n === 0 ? 'Direct' : n === 1 ? '1 change' : `${n} changes`);

/** Live state of a leg: departure delay, arrival delay, cancelled, reason, platform. */
function legLive(l) {
  if (l.kind === 'tube') return { known: false, x: false, delayed: false, dep: null, arr: null, plat: '', platChanged: false, reason: '', done: false, tube: true };
  const lv = route.live[liveKey(l)];
  const e = lv?.e;
  return {
    known: !!e,
    x: !!e?.x || lv?.arrLate === 'x',
    delayed: !!e?.delayed,
    dep: e ? (e.late ?? 0) : null,
    arr: typeof lv?.arrLate === 'number' ? lv.arrLate : null,
    plat: e?.plat || l.dep.plat || '',
    platChanged: !!(e?.plat && l.dep.plat && e.plat !== l.dep.plat),
    reason: e?.reason || '',
    done: !!e?.done,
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
  ? (tubeSteps(l).length
    ? `<span class="tchip tube" title="Tube, about ${l.t.mins} min">${tubeSteps(l).map((x) => `<i style="--c:${esc(x.colour)}"></i>${esc(shortLine(x.name))}`).join(' ')}</span>`
    : `<span class="tchip walk" title="Walk">Walk ${l.t.mins} min</span>`)
  : chipTrain(l));
const chipTrain = (l) => `<span class="tchip ${l.dep.flags?.includes('B') ? 'bus' : ''}" title="${esc(operatorName(l.dep.atoc))}"><i>${esc(l.dep.atoc || '')}</i>${esc(l.dep.hc || '')}</span>`;

/** "Change at X (12 min)" / "Victoria line X → Y" between the legs of a journey. */
function viaText(j) {
  const out = [];
  j.legs.forEach((l, k) => {
    const next = j.legs[k + 1];
    if (l.kind === 'tube') out.push(`${tubeSteps(l).length ? tubeSteps(l).map((x) => x.name).join(', then ') : 'Walk'}: ${name(l.from)} → ${name(l.to)}`);
    else if (next && next.kind !== 'tube') out.push(`Change at ${name(l.to)} (${durText(next.dep.depW - l.arr.arrW)})`);
  });
  return out.join(' · ');
}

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
    const need = l.arr.arrW + late * 60_000 + (t ? t.t.mins * 60_000 : route.opts.minChange * 60_000);
    if (need > next.dep.depW) return `Connection at risk at ${name(l.to)}: the train is expected ${late} min late.`;
  }
  return '';
}

function connCard(j, i, now) {
  const first = j.legs[0];
  const last = j.legs.at(-1);
  const l0 = legLive(first);
  const lN = legLive(last);
  const lives = j.legs.map(legLive);
  const cancelled = lives.some((l) => l.x);
  const total = Math.max(1, j.arrW - j.depW);
  const bar = j.legs.map((l) => {
    const d0 = l.kind === 'tube' ? l.depW : l.dep.depW;
    const d1 = l.kind === 'tube' ? l.arrW : l.arr.arrW;
    const left = ((d0 - j.depW) / total) * 100;
    const width = Math.max(4, ((d1 - d0) / total) * 100);
    if (l.kind === 'tube') {
      const c = tubeSteps(l)[0]?.colour;
      return `<span class="seg-leg ${c ? 'tube' : 'walk'}" style="left:${left.toFixed(2)}%;width:${width.toFixed(2)}%;${c ? `--c:${esc(c)}` : ''}">${c ? 'Tube' : ''}</span>`;
    }
    return `<span class="seg-leg ${l.dep.flags?.includes('B') ? 'bus' : ''}" style="left:${left.toFixed(2)}%;width:${width.toFixed(2)}%">${esc(l.dep.atoc || '')}</span>`;
  }).join('');
  const lineIssue = j.legs.filter((l) => l.kind === 'tube').flatMap(tubeSteps).map((x) => route.tflStatus.get(tflLineId(x.name)))
    .find((x) => x && x.sev !== 10);
  const warn = cancelled ? 'Cancelled: part of this journey is not running.' : riskText(j) || (lineIssue ? `${lineIssue.name}${/line$/i.test(lineIssue.name) || lineIssue.id === 'dlr' ? '' : ' line'}: ${lineIssue.desc}` : '');
  const reason = lives.find((l) => l.reason && (l.x || l.delayed || (l.dep ?? 0) >= 5))?.reason || '';
  const past = j.depW < now - 60_000 && !l0.done && !l0.known;
  return `
    <li class="conn ${cancelled ? 'cancelled' : ''} ${past ? 'past' : ''}" data-j="${i}" tabindex="0" role="button" aria-label="Connection ${fmtWall(j.depW)} to ${fmtWall(j.arrW)}">
      <div class="conn-top">
        ${timeHtml(j.depW, l0.dep, l0.known, l0.x)}
        <span class="conn-arrow" aria-hidden="true">→</span>
        ${timeHtml(j.arrW, lN.arr, lN.arr !== null || lN.x, lN.x && !l0.x)}
        <span class="conn-dur">${durText(j.arrW - j.depW)}</span>
      </div>
      <div class="conn-bar" aria-hidden="true">${bar}</div>
      <div class="conn-meta">
        <span class="conn-ch">${changesText(j.changes)}</span>
        <span class="chips">${j.legs.map(chip).join('<span class="chev">›</span>')}</span>
        ${l0.plat ? `<span class="conn-pl ${l0.platChanged ? 'changed' : ''}">Pl. ${esc(l0.plat)}</span>` : ''}
      </div>
      ${j.legs.length > 1 ? `<div class="conn-via">${esc(viaText(j))}</div>` : ''}
      ${warn ? `<div class="conn-warn">${esc(warn)}</div>` : reason ? `<div class="conn-warn soft">${esc(reason)}</div>` : ''}
    </li>`;
}

function stationInput(end, st, placeholder) {
  return `<input list="station-names" data-end="${end}" value="${esc(st?.n || '')}" placeholder="${placeholder}" autocomplete="off" spellcheck="false" aria-label="${end === 'from' ? 'From' : end === 'to' ? 'To' : 'Via'}">`;
}

function formHtml() {
  const a = state.stationByCrs.get(route.from);
  const b = state.stationByCrs.get(route.to);
  const v = state.stationByCrs.get(route.via);
  const c = route.at ?? wallNow();
  const dateOpts = [0, 1, 2, 3, 4, 5, 6].map((o) => wallDate(wallNow() + o * 86_400_000));
  const cDate = wallDate(c);
  const o = route.opts;
  const optsOn = o.direct || o.minChange !== 5;
  return `
    <div class="jp-form">
      <div class="jp-stations">
        <div class="jp-line" aria-hidden="true"><i></i>${route.showVia || v ? '<i class="via"></i>' : ''}<i class="end"></i></div>
        <div class="jp-fields">
          <label class="jp-field">${stationInput('from', a, 'From')}</label>
          ${route.showVia || v ? `<label class="jp-field via">${stationInput('via', v, 'Via (optional)')}<button type="button" class="jp-x" data-act="no-via" aria-label="Remove via">×</button></label>` : ''}
          <label class="jp-field">${stationInput('to', b, 'To')}</label>
        </div>
        <button type="button" class="icon-btn swap" data-act="swap" aria-label="Swap From and To" title="Swap">
          <svg viewBox="0 0 24 24" width="20" height="20"><path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" d="M7 4v16M3 8l4-4 4 4M17 20V4M13 16l4 4 4-4"/></svg>
        </button>
      </div>
      <div class="jp-when">
        <div class="jp-seg" role="group" aria-label="Departure or arrival time">
          <button type="button" data-mode="dep" aria-pressed="${route.mode === 'dep'}">Depart</button>
          <button type="button" data-mode="arr" aria-pressed="${route.mode === 'arr'}">Arrive</button>
        </div>
        <select data-act="day" aria-label="Date">${dateOpts.map((d) => `<option value="${d}" ${d === cDate ? 'selected' : ''}>${dayLabel(d)}</option>`).join('')}</select>
        <input type="time" data-act="time" value="${fmtWall(c)}" aria-label="Time (UK)">
        <button type="button" class="chip ${route.at === null ? 'on' : ''}" data-act="now">Now</button>
      </div>
      <div class="jp-row">
        ${route.showVia || v ? '' : '<button type="button" class="link" data-act="add-via">+ Via</button>'}
        <button type="button" class="link ${optsOn ? 'on' : ''}" data-act="opts" aria-expanded="${route.showOpts}">Options${optsOn ? ` · ${o.direct ? 'direct only' : ''}${o.direct && o.minChange !== 5 ? ', ' : ''}${o.minChange !== 5 ? `${o.minChange} min to change` : ''}` : ''}</button>
        <button type="button" class="btn primary jp-go" data-act="go">Search</button>
      </div>
      <div class="jp-opts" ${route.showOpts ? '' : 'hidden'}>
        <label class="switch"><input type="checkbox" data-opt="direct" ${o.direct ? 'checked' : ''}> Direct connections only</label>
        <label class="jp-optsel">Minimum time to change
          <select data-opt="minChange">${[5, 10, 15, 20, 30].map((m) => `<option value="${m}" ${m === o.minChange ? 'selected' : ''}>${m} min${m === 5 ? ' (normal)' : ''}</option>`).join('')}</select>
        </label>
        <p class="fineprint">Trakz covers National Rail trains, rail replacement buses and Tube / DLR links between London stations, with up to one change of train.</p>
      </div>
    </div>`;
}

function startHtml() {
  const recent = storage.get('trakz.recentRoutes', []).filter((r) => state.stationByCrs.has(r.from) && state.stationByCrs.has(r.to));
  const trips = savedTrips();
  const now = wallNow();
  return `
    ${trips.length ? `<h3 class="jp-h">Your journeys</h3><ul class="jp-saved">${trips.map((t, i) => `
      <li><button class="jp-trip" data-trip="${i}">
        <b>${fmtWall(t.depW)} → ${fmtWall(t.arrW)}</b><span>${esc(name(t.legs[0].from))} → ${esc(name(t.legs.at(-1).to))}</span>
        <small>${dayLabel(wallDate(t.depW))} · ${changesText(t.legs.length - 1)}${t.depW < now && t.arrW > now ? ' · <b class="ok">travelling now</b>' : ''}</small>
      </button></li>`).join('')}</ul>` : ''}
    ${recent.length ? `<h3 class="jp-h">Recent searches</h3><ul class="jp-recent">${recent.map((r, i) => `
      <li><button data-recent="${i}"><span>${esc(name(r.from))}</span><span class="arr">→</span><span>${esc(name(r.to))}</span>${r.via ? `<small>via ${esc(name(r.via))}</small>` : ''}</button></li>`).join('')}</ul>` : ''}
    ${!trips.length && !recent.length ? '<p class="jp-empty">Choose where you are leaving from and where you are going.</p>' : ''}`;
}

function listHtml() {
  const a = state.stationByCrs.get(route.from);
  const b = state.stationByCrs.get(route.to);
  if (!a || !b) return startHtml();
  if (route.from === route.to) return '<p class="jp-empty">From and To are the same station.</p>';
  if (route.loading) return '<p class="jp-empty">Finding connections…</p>';
  if (route.error) return `<p class="jp-empty">Couldn't load the timetable (${esc(route.error)}).</p>`;
  const now = wallNow();
  let day = null;
  let items = '';
  route.rows.forEach((j, i) => {
    const d = wallDate(j.depW);
    if (d !== day) { day = d; items += `<li class="jp-day">${dayLabel(d)}${dayLabel(d).length < 10 ? `, ${new Date(dateWallMs(d)).toLocaleDateString('en-GB', { timeZone: 'UTC', day: 'numeric', month: 'short' })}` : ''}</li>`; }
    items += connCard(j, i, now);
  });
  const what = route.via ? `via ${esc(name(route.via))}` : '';
  return `
    <div class="jp-summary"><b>${esc(a.n)} → ${esc(b.n)}</b>${what ? ` <span>${what}</span>` : ''}${route.finding ? ' <span class="finding">looking for changes…</span>' : ''}</div>
    <button class="jp-more" data-more="earlier">Earlier connections</button>
    <ul class="jp-list">${items || `<li class="jp-empty">${route.finding ? 'No direct trains. Looking for journeys with a change…' : `No connections ${route.mode === 'dep' ? 'leaving' : 'arriving'} in this time range${route.opts.direct ? ' (direct only)' : ''}.`}</li>`}</ul>
    <button class="jp-more" data-more="later">Later connections</button>`;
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
const plain = (j) => ({
  key: tripKey(j), depW: j.depW, arrW: j.arrW,
  legs: j.legs.map((l) => (l.kind === 'tube' ? { ...l } : { from: l.from, to: l.to, dep: { ...l.dep }, arr: { ...l.arr } })),
});

const cleanStop = (n) => String(n || '').replace(/ (Underground|DLR|Rail|Elizabeth line) Station$/i, '').replace(/ Station$/i, '');
const lineLabel = (x) => (x.line ? (/line$|^DLR$|^dlr$/i.test(x.line) || x.lineId === 'dlr' ? x.line : `${x.line} line`) : x.mode);

/** The TfL part of a Tube leg: TfL's own route, line status, the next trains, and whether the next train is still reachable. */
function tfl(l, tf, nextRail) {
  const out = { head: '', extra: '', steps: '' };
  if (!tf?.j) return out;
  const tj = tf.j;
  out.head = `Live from TfL: ${fmtWall(tj.dep)} → ${fmtWall(tj.arr)}, ${tj.dur} min including walking`;
  out.steps = tj.legs.map((x) => (x.mode === 'walking'
    ? `<li><span class="line-pill walk">Walk</span><span>${esc(x.summary || 'Walk')}<small>${x.dur} min</small></span></li>`
    : `<li><span class="line-pill" style="--c:${esc(x.colour || '#555')}">${esc(lineLabel(x))}</span><span>${esc(cleanStop(x.from?.name))} → ${esc(cleanStop(x.to?.name))}<small>${fmtWall(x.dep)}–${fmtWall(x.arr)} · ${x.stops} stop${x.stops === 1 ? '' : 's'} · ${x.dur} min${x.dirs?.[0] ? ` · towards ${esc(cleanStop(x.dirs[0]))}` : ''}</small>${x.notes.map((n) => `<small class="tfl-note">${esc(n)}</small>`).join('')}</span></li>`)).join('');
  const ids = [...new Set(tj.legs.map((x) => x.lineId).filter(Boolean))];
  const st = ids.map((id) => route.tflStatus.get(id)).filter(Boolean);
  const bad = st.filter((x) => x.sev !== 10);
  let extra = bad.length
    ? bad.map((x) => `<p class="conn-warn">${esc(lineLabel({ line: x.name, lineId: x.id }))}: ${esc(x.desc)}${x.reason ? `<small class="tfl-note">${esc(x.reason)}</small>` : ''}</p>`).join('')
    : st.length ? `<p class="tfl-ok">Good service on the ${esc(st.map((x) => lineLabel({ line: x.name, lineId: x.id })).join(' and '))}</p>` : '';
  const first = tj.legs.find((x) => x.lineId && x.from?.id);
  if (tf.next?.length && first) {
    const mins = tf.next.map((a) => Math.max(0, Math.round(a.t / 60)));
    extra += `<p class="tfl-next"><b>Next ${esc(lineLabel(first))} trains</b> at ${esc(cleanStop(first.from.name))}${tf.next[0].plat ? ` (${esc(tf.next[0].plat)})` : ''}: ${mins.map((m) => (m === 0 ? 'due' : `${m} min`)).join(', ')}</p>`;
  }
  if (nextRail) {
    const spare = Math.round((nextRail.dep.depW - tj.arr) / 60_000);
    if (spare < 2) extra += `<p class="conn-warn">TfL gets you to ${esc(name(l.to))} at ${fmtWall(tj.arr)}: ${spare < 0 ? 'too late for' : 'very tight for'} the ${fmtWall(nextRail.dep.depW)}.</p>`;
    else if (spare < 6) extra += `<p class="tfl-note">${spare} min to spare at ${esc(name(l.to))} by TfL's times.</p>`;
  }
  out.extra = extra;
  return out;
}

function detailHtml(j) {
  const saved = savedTrips().some((t) => t.key === tripKey(j));
  const lives = j.legs.map(legLive);
  const parts = [];
  j.legs.forEach((l, k) => {
    const lv = lives[k];
    if (l.kind === 'tube') {
      const steps = l.t.steps.map((x) => (x.kind === 'tube'
        ? `<li><span class="line-pill" style="--c:${esc(x.colour)}">${esc(x.name)}</span><span>${esc(x.from)} → ${esc(x.to)}<small>${x.stops} stop${x.stops === 1 ? '' : 's'} · ${x.mins} min</small></span></li>`
        : `<li><span class="line-pill walk">Walk</span><span>${esc(RAIL_TUBE[x.from] ? name(x.from) : x.from)} → ${esc(RAIL_TUBE[x.to] ? name(x.to) : x.to)}<small>about ${x.mins} min</small></span></li>`)).join('');
      const tf = route.tfl.get(tflKey(l));
      const live = tfl(l, tf, j.legs.slice(k + 1).find((x) => x.kind !== 'tube'));
      if (k === 0) parts.push(`<li class="tl-stop dep"><div class="tl-time"><span class="jt"><b>${fmtWall(l.depW)}</b></span></div><div class="tl-dot" aria-hidden="true"></div><div class="tl-what"><b>${esc(name(l.from))}</b></div></li>`);
      parts.push(`
      <li class="tl-ride tl-tube">
        <div class="tl-time"></div>
        <div class="tl-rail ${tubeSteps(l).length ? 'tube' : 'walk'}" style="${tubeSteps(l)[0] ? `--c:${esc(tubeSteps(l)[0].colour)}` : ''}" aria-hidden="true"></div>
        <div class="tl-what">
          <p class="tl-tubehead"><b>${tubeSteps(l).length ? 'Tube' : 'Walk'}: ${esc(name(l.from))} → ${esc(name(l.to))}</b><small>${live.head || `About ${l.t.mins} min, including walking to the platforms and waiting. Typical times${tf ? ' (TfL had no route)' : ', checking TfL…'}`}</small></p>
          ${live.extra}
          <ol class="tl-steps">${live.steps || steps}</ol>
        </div>
      </li>`);
      if (k === j.legs.length - 1) parts.push(`<li class="tl-stop arr"><div class="tl-time"><span class="jt"><b>${fmtWall(l.arrW)}</b></span></div><div class="tl-dot" aria-hidden="true"></div><div class="tl-what"><b>${esc(name(l.to))}</b></div></li>`);
      return;
    }
    const open = route.stopsOpen.has(`${k}`);
    const svc = route.svc.get(l.dep.key);
    let stops = [];
    if (svc) {
      const calls = svc.calls.filter((x) => !x.isPass && x.crs);
      const i0 = calls.findIndex((x) => x.crs === l.from && x.depW === l.dep.depW);
      const i1 = calls.findIndex((x, n) => n > i0 && x.crs === l.to);
      if (i0 >= 0 && i1 > i0) stops = calls.slice(i0 + 1, i1);
    }
    const nStops = svc ? stops.length : null;
    parts.push(`
      <li class="tl-stop dep">
        <div class="tl-time">${timeHtml(l.dep.depW, lv.dep, lv.known, lv.x)}</div>
        <div class="tl-dot" aria-hidden="true"></div>
        <div class="tl-what"><b>${esc(name(l.from))}</b>${lv.plat ? `<span class="tl-pl ${lv.platChanged ? 'changed' : ''}">Pl. ${esc(lv.plat)}</span>` : ''}</div>
      </li>
      <li class="tl-ride">
        <div class="tl-time"></div>
        <div class="tl-rail ${l.dep.flags?.includes('B') ? 'bus' : ''}" aria-hidden="true"></div>
        <div class="tl-what">
          <button class="tl-train" data-leg="${k}">${chip(l)}<span><b>${esc(operatorName(l.dep.atoc))}</b><small>to ${esc(l.dep.dest)} · ${durText(l.arr.arrW - l.dep.depW)}</small></span><span class="go" aria-hidden="true">›</span></button>
          ${lv.reason && (lv.x || lv.delayed || (lv.dep ?? 0) >= 5) ? `<p class="conn-warn soft">${esc(lv.reason)}</p>` : ''}
          <button class="link tl-stops" data-stops="${k}" aria-expanded="${open}">${open ? 'Hide stops' : nStops === null ? 'Show stops' : nStops ? `Show ${nStops} stop${nStops === 1 ? '' : 's'}` : 'No stops in between'}</button>
          ${open ? (svc ? `<ol class="tl-mini">${stops.map((x) => `<li><span>${fmtWall(x.depW ?? x.arrW)}</span>${esc(x.name)}</li>`).join('') || '<li>Runs without stopping</li>'}</ol>` : '<p class="fineprint">Loading stops…</p>') : ''}
        </div>
      </li>
      <li class="tl-stop arr">
        <div class="tl-time">${timeHtml(l.arr.arrW, lv.arr, lv.arr !== null, false)}</div>
        <div class="tl-dot" aria-hidden="true"></div>
        <div class="tl-what"><b>${esc(name(l.to))}</b>${l.arr.plat ? `<span class="tl-pl">Pl. ${esc(l.arr.plat)}</span>` : ''}</div>
      </li>`);
    const next = j.legs[k + 1];
    if (next && next.kind !== 'tube') {
      const wait = next.dep.depW - l.arr.arrW;
      const risk = lv.arr !== null && wait - lv.arr * 60_000 < route.opts.minChange * 60_000;
      parts.push(`<li class="tl-change ${risk ? 'risk' : ''}"><div class="tl-time"></div><div class="tl-walk" aria-hidden="true"></div><div class="tl-what">Change · ${durText(wait)}${risk ? ' · <b>connection at risk</b>' : ''}</div></li>`);
    }
  });
  const a = j.legs[0].from;
  const b = j.legs.at(-1).to;
  return `
    <header class="panel-top jp-dhead">
      <button class="icon-btn back" data-act="results" aria-label="Back to connections">
        <svg viewBox="0 0 24 24" width="20" height="20"><path fill="currentColor" d="M15.4 7.4 14 6l-6 6 6 6 1.4-1.4L10.8 12z"/></svg>
      </button>
      <div class="titles">
        <h2>${fmtWall(j.depW)} → ${fmtWall(j.arrW)}</h2>
        <p class="sub">${esc(name(a))} → ${esc(name(b))} · ${durText(j.arrW - j.depW)} · ${changesText(j.changes)} · ${dayLabel(wallDate(j.depW))}</p>
      </div>
    </header>
    <div class="jp-actions">
      <button class="chip ${saved ? 'on' : ''}" data-act="save" aria-pressed="${saved}">${saved ? '★ Saved' : '☆ Save journey'}</button>
      <button class="chip" data-act="map">Show on map</button>
      <button class="chip" data-act="share">Share</button>
    </div>
    <ol class="tl">${parts.join('')}</ol>
    <p class="fineprint">Live times: National Rail Darwin. Times are UK time. Check connections before you travel.</p>`;
}

function render() {
  const el = route.el;
  if (!el) return;
  const j = route.detail && (route.rows.find((x) => tripKey(x) === route.detail) || savedTrips().find((t) => t.key === route.detail));
  if (j) {
    el.innerHTML = detailHtml(j.changes === undefined ? { ...j, changes: j.legs.length - 1 } : j);
    wireDetail(el, j);
    return;
  }
  el.innerHTML = `
    <header class="panel-top home"><div class="titles"><h2>Journey planner</h2></div></header>
    ${formHtml()}
    <div class="jp-results">${listHtml()}</div>
    <p class="fineprint">Direct trains, journeys with one change, and connections across London by Tube (typical Tube times, not live). Timetable: Network Rail SCHEDULE. Live times: National Rail Darwin. Times are UK time.</p>`;
  wire(el);
}

function wire(el) {
  if (!document.getElementById('station-names')) {
    const dl = document.createElement('datalist');
    dl.id = 'station-names';
    dl.innerHTML = state.stations.map((s) => `<option value="${esc(s.n)}">${esc(s.c)}</option>`).join('');
    document.body.append(dl);
  }
  const fresh = () => { route.earlier = 0; route.later = 0; search(true); };
  el.querySelectorAll('input[data-end]').forEach((inp) => {
    inp.onchange = () => {
      const end = inp.dataset.end;
      if (end === 'via' && !inp.value.trim()) { route.via = null; fresh(); return; }
      const st = findStation(inp.value);
      if (!st) { emit('toast', `No station called "${inp.value}"`); return; }
      route[end] = st.c;
      fresh();
    };
  });
  el.querySelector('[data-act="swap"]').onclick = () => { [route.from, route.to] = [route.to, route.from]; fresh(); };
  el.querySelector('[data-act="add-via"]')?.addEventListener('click', () => { route.showVia = true; render(); el.querySelector('input[data-end="via"]')?.focus(); });
  el.querySelector('[data-act="no-via"]')?.addEventListener('click', (e) => { e.preventDefault(); route.showVia = false; const had = route.via; route.via = null; if (had) fresh(); else render(); });
  el.querySelectorAll('[data-mode]').forEach((b) => (b.onclick = () => { if (route.mode !== b.dataset.mode) { route.mode = b.dataset.mode; fresh(); } }));
  el.querySelector('[data-act="now"]').onclick = () => { route.at = null; fresh(); };
  const day = el.querySelector('[data-act="day"]');
  const time = el.querySelector('[data-act="time"]');
  const setAt = () => {
    const [h, m] = (time.value || '00:00').split(':').map(Number);
    route.at = dateWallMs(day.value) + (h * 60 + m) * 60_000;
    fresh();
  };
  day.onchange = setAt;
  time.onchange = setAt;
  el.querySelector('[data-act="go"]').onclick = () => fresh();
  el.querySelector('[data-act="opts"]').onclick = () => { route.showOpts = !route.showOpts; render(); };
  el.querySelector('[data-opt="direct"]').onchange = (e) => { route.opts.direct = e.target.checked; storage.set('trakz.routeOpts', route.opts); fresh(); };
  el.querySelector('[data-opt="minChange"]').onchange = (e) => { route.opts.minChange = Number(e.target.value); storage.set('trakz.routeOpts', route.opts); fresh(); };
  el.querySelectorAll('[data-more]').forEach((b) => (b.onclick = () => { route[b.dataset.more] += 2; search(); }));
  el.querySelectorAll('[data-recent]').forEach((b) => (b.onclick = () => {
    const r = storage.get('trakz.recentRoutes', [])[Number(b.dataset.recent)];
    if (!r) return;
    Object.assign(route, { from: r.from, to: r.to, via: r.via || null, showVia: !!r.via });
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
      route.detail = tripKey(j);
      route.stopsOpen = new Set();
      render();
      el.scrollTop = 0;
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

function wireDetail(el, j) {
  el.querySelector('[data-act="results"]').onclick = () => { route.detail = null; render(); };
  const openLeg = (l) => emit('open-service', { uid: l.dep.uid, date: l.dep.date, hc: l.dep.hc, startW: l.dep.startW, endW: l.dep.endW, fromRoute: true });
  el.querySelectorAll('.tl-train').forEach((b) => (b.onclick = () => openLeg(j.legs[Number(b.dataset.leg)])));
  el.querySelectorAll('[data-stops]').forEach((b) => (b.onclick = async () => {
    const k = b.dataset.stops;
    if (route.stopsOpen.has(k)) route.stopsOpen.delete(k); else route.stopsOpen.add(k);
    render();
    const l = j.legs[Number(k)];
    if (!route.svc.has(l.dep.key)) {
      const svc = await service(l.dep.uid, l.dep.date).catch(() => null);
      if (svc) route.svc.set(l.dep.key, svc);
      render();
    }
  }));
  el.querySelector('[data-act="save"]').onclick = () => {
    const all = storage.get('trakz.trips', []);
    const key = tripKey(j);
    storage.set('trakz.trips', all.some((t) => t.key === key) ? all.filter((t) => t.key !== key) : [...all, plain(j)].slice(-20));
    render();
  };
  el.querySelector('[data-act="map"]').onclick = () => {
    const pts = [j.legs[0].from, ...j.legs.map((l) => l.to)].map((c) => state.stationByCrs.get(c)).filter(Boolean).map((s) => [s.lo, s.la]);
    emit('close-panel');
    setTimeout(() => fitStations(pts), 350);
  };
  el.querySelector('[data-act="share"]').onclick = async () => {
    const text = `${name(j.legs[0].from)} → ${name(j.legs.at(-1).to)}, ${dayLabel(wallDate(j.depW))} ${fmtWall(j.depW)}–${fmtWall(j.arrW)}${j.legs.length > 1 ? ` (${viaText(j)})` : ''}`;
    const url = `${location.origin}/#route/${j.legs[0].from}/${j.legs.at(-1).to}`;
    try {
      if (navigator.share) await navigator.share({ title: 'Trakz journey', text, url });
      else { await navigator.clipboard.writeText(`${text}\n${url}`); emit('toast', 'Journey copied'); }
    } catch { /* cancelled */ }
  };
}
