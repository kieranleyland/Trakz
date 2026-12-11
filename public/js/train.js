// Train panel: a live train (from the map) and/or a timetabled service (from a station board).
import { state, emit, isApprox } from './state.js';
import { esc, operatorName, classLabel, fmtWall, fmtUk, ago, wallNow, wallDate, punctualityOf, PUNCTUALITY, storage, MINOR_DELAY_MIN, MAJOR_DELAY_MIN } from './util.js';
import { service, guessService, ttIndex, callStates } from './timetable.js';
import { fetchTrust, fetchTrain, fetchConsist } from './live.js';
import { statusFor } from './board.js';
import { ldbDepartures, matchService, stopEntries, lengthChanges } from './ldb.js';

const panel = { el: null, id: null, svc: null, key: null, live: null, timer: null, token: 0 };

// Full record of the open train (details + trail); the map only carries a compact version
async function loadFull() {
  if (!panel.id) return;
  const id = panel.id;
  const full = await fetchTrain(id);
  if (id !== panel.id) return;
  panel.full = full;
  panel.fullAt = Date.now();
  if (full) emit('train-full', full);
}

/** Live train merged with its full record (live position wins: it's fresher). */
function current() {
  const t = panel.id ? state.trains.get(panel.id) : null;
  if (!t) return panel.full;
  if (!panel.full) return t;
  return { ...panel.full, ...t, details: panel.full.details ? { ...panel.full.details, ...stripUndef(t.details) } : t.details };
}
const stripUndef = (o) => Object.fromEntries(Object.entries(o || {}).filter(([, v]) => v !== undefined));

export function closeTrain() {
  panel.token++;
  panel.full = null;
  panel.el = null;
  clearInterval(panel.timer);
  panel.timer = null;
  panel.id = null;
  panel.svc = null;
  panel.key = null;
}

/** Open for a live train (id) or a timetabled service ({uid, date}). */
export async function openTrain(el, { id = null, uid = null, date = null } = {}) {
  const token = ++panel.token;
  panel.el = el;
  panel.id = id;
  panel.svc = null;
  panel.live = null;
  panel.ldbAt = null;
  panel.ldbReason = null;
  panel.ldbSvc = null;
  panel.consist = null;
  panel.lookedUp = false;
  panel.key = uid && date ? `${uid}@${date}` : null;
  render();
  panel.full = null;
  if (id) await loadFull();
  if (token !== panel.token) return;
  const t = id && current();
  if (!uid && t?.details?.uid) { uid = t.details.uid; date = t.details.runDate; }
  let svc = uid ? await service(uid, date) : null;
  if (!svc && t) {
    const { dates } = await ttIndex();
    const now = wallNow();
    const want = [wallDate(now - 86_400_000), wallDate(now)].filter((d) => dates.includes(d));
    svc = await guessService(t, want, now, state.stationByCrs);
  }
  if (token !== panel.token) return;
  panel.svc = svc;
  panel.lookedUp = true;
  if (svc) panel.key = `${svc.uid}@${svc.date}`;
  await refreshLive();
  if (token !== panel.token) return;
  render();
  clearInterval(panel.timer);
  panel.timer = setInterval(() => refreshLive().then(render), 30_000);
}

async function refreshLive() {
  const t = panel.id && current();
  const idKey = t?.details?.trainId ? `id:${t.details.trainId}` : null;
  const keys = [panel.key, idKey].filter(Boolean);
  if (!keys.length) return;
  const got = await fetchTrust(keys);
  panel.live = got[panel.key] || got[idKey] || null;
  const key = panel.key;
  await Promise.all([
    refreshLdb().catch(() => {}),
    key ? fetchConsist([key]).then((c) => { if (panel.key === key) panel.consist = c[key] || null; }) : null,
  ]);
}

/** Darwin live times for the stops still to come: look the train up on its next station's board. */
async function refreshLdb() {
  const svc = panel.svc;
  if (!svc) return;
  const now = wallNow();
  const live = panel.live;
  const departed = (c) => (state.stationByCrs.get(c.crs)?.sx || []).some((sx) => live?.seen?.[sx]?.d || live?.seen?.[sx]?.p);
  const tries = [];
  for (let i = 0; i < svc.calls.length - 1 && tries.length < 2; i++) {
    const c = svc.calls[i];
    if (c.isPass || !c.crs || c.depW === null || c.depW < now - 120 * 60_000 || departed(c)) continue;
    tries.push(i);
  }
  const token = panel.token;
  for (const i of tries) {
    const c = svc.calls[i];
    const got = await ldbDepartures(c.crs, c.depW - 5 * 60_000, c.depW + 10 * 60_000);
    if (token !== panel.token || panel.svc !== svc) return;
    const m = got && matchService(got.services, c.depW, svc.calls.at(-1).name);
    if (!m) continue;
    const byCrs = stopEntries(m, c.crs);
    const at = new Map();
    for (let j = i; j < svc.calls.length; j++) {
      const e = !svc.calls[j].isPass && byCrs.get(svc.calls[j].crs);
      if (e) at.set(j, e);
    }
    panel.ldbAt = at;
    panel.ldbReason = m.r;
    panel.ldbSvc = { ...m, from: c.name };
    return;
  }
}

function punctuality(d, live) {
  const cancelled = d?.cancelled || live?.x;
  if (cancelled) {
    // Cancelled part-way ("EN ROUTE") still runs as far as the cancellation point
    if (d?.cancelType === 'EN ROUTE' && d.cancelAt) return { text: `Terminates at ${d.cancelAt}`, cls: 'bad' };
    return { text: 'Cancelled', cls: 'bad' };
  }
  if (d?.offRoute) return { text: 'Off route', cls: 'late' };
  const v = live?.v ?? d?.variation;
  if (v === null || v === undefined) return null;
  if (v > 0) return { text: `${v} min late`, cls: v >= MAJOR_DELAY_MIN ? 'late' : v >= MINOR_DELAY_MIN ? 'warn' : 'ok' };
  if (v < 0) return { text: `${-v} min early`, cls: 'ok' };
  return { text: 'On time', cls: 'ok' };
}

const fleetClass = (fleet) => (fleet && /^\d{2,3}/.test(fleet) ? `Class ${fleet.match(/^\d{2,3}/)[0]}` : fleet || '');
const titleTiploc = (t) => (t || '').charAt(0) + (t || '').slice(1).toLowerCase();

/** Units working the train, by section of the route: [{from, to, units: [[unit, fleet, vehicles, seats, reversed]]}] */
function unitSections(cs, svc) {
  if (!cs?.segs?.length) return [];
  const hm = (w) => (w === null || w === undefined ? null : fmtWall(w));
  const nameAt = (tpl, time, field) => {
    const c = svc?.calls.find((x) => !x.isPass && time && (hm(x[field]) === time || hm(x.depW ?? x.arrW) === time));
    return c?.name || titleTiploc(tpl);
  };
  const out = [];
  for (const s of cs.segs) {
    const units = s.u;
    const sig = units.map((u) => u[0]).join('+');
    const prev = out.at(-1);
    if (prev && prev.sig === sig) { prev.to = nameAt(s.t, s.td, 'arrW'); continue; }
    out.push({ sig, from: nameAt(s.f, s.fd, 'depW'), to: nameAt(s.t, s.td, 'arrW'), units });
  }
  return out;
}

const loadCls = (v) => (v >= 80 ? 'late' : v >= 50 ? 'warn' : 'ok');

/** Train facts: numbers, coaches (with splits/joins) and the coach-by-coach formation. */
function trainFacts(t, svc, d) {
  const l = panel.ldbSvc;
  const descr = t?.descr || svc?.hc;
  const rows = [];
  if (descr) rows.push(['Headcode', esc(descr)]);
  if (l?.rsid) rows.push(['Train number', `${esc(l.rsid)} <small class="muted">retail service ID</small>`]);
  if (d?.trainId) rows.push(['TRUST ID', esc(d.trainId)]);
  if (svc?.uid) rows.push(['Schedule UID', esc(svc.uid)]);
  const op = svc ? operatorName(svc.atoc) : l?.op ? operatorName(l.op) : '';
  if (op) rows.push(['Operator', esc(op)]);
  const secs = unitSections(panel.consist, svc);
  if (secs.length) {
    const unitText = (units) => units.map(([u]) => `<b>${esc(u)}</b>`).join(' + ');
    const classes = [...new Set(secs.flatMap((x) => x.units.map((u) => fleetClass(u[1]))).filter(Boolean))];
    if (secs.length === 1) rows.push([secs[0].units.length === 1 ? 'Unit' : 'Units', unitText(secs[0].units)]);
    else rows.push(['Units', secs.map((x) => `${unitText(x.units)} <small class="muted">${esc(x.from)} → ${esc(x.to)}</small>`).join('<br>')]);
    if (classes.length) rows.push(['Train', esc(classes.join(' + '))]);
    const first = secs[0].units;
    const vehicles = first.reduce((a, u) => a + (u[2] || 0), 0);
    const seats = first.reduce((a, u) => a + (u[3] || 0), 0);
    if (!l?.n && vehicles) rows.push(['Coaches', `<b>${vehicles}</b>${secs.length > 1 ? ` from ${esc(secs[0].from)}` : ''}`]);
    if (seats) rows.push(['Seats', `${seats}${secs.length > 1 ? ` <small class="muted">from ${esc(secs[0].from)}</small>` : ''}`]);
  }
  if (descr) rows.push(['Service type', esc(classLabel(descr[0]))]);
  const lens = lengthChanges(l, l?.from);
  if (lens.length) {
    rows.push(['Coaches', lens.map(([at, n], i) => (i === 0 ? `<b>${n}</b>${lens.length > 1 ? ` from ${esc(at)}` : ''}` : `<b>${n}</b> from ${esc(at)}`)).join(' · ')
      + (l.df ? ' <small class="muted">(front part detaches)</small>' : '')]);
  }
  const fm = l?.fm || [];
  const hasLoad = fm.some((c) => c[2] !== null);
  const formation = fm.length ? `
    <div class="formation" role="list" aria-label="Formation">${fm.map(([n, cls, load, toilet]) => `
      <div class="coach ${cls === 'F' ? 'first' : ''}" role="listitem" title="Coach ${esc(n || '')}${cls === 'F' ? ', First class' : cls === 'M' ? ', First and Standard' : ', Standard class'}${load !== null ? `, ${load}% full` : ''}${toilet && toilet !== 'None' ? `, ${esc(toilet)} toilet` : ''}">
        <span class="no">${esc(n || '')}</span>
        <span class="cls">${cls === 'F' ? '1st' : cls === 'M' ? '1st/Std' : 'Std'}</span>
        ${load !== null ? `<span class="load ${loadCls(load)}"><i style="width:${Math.max(4, Math.min(100, load))}%"></i></span>` : ''}
        ${toilet && toilet !== 'None' ? `<span class="wc" aria-hidden="true">${toilet === 'Accessible' ? '♿' : 'WC'}</span>` : ''}
      </div>`).join('')}
    </div>
    <p class="fineprint">Formation leaving ${esc(l.from)}${l.rf ? ' (reversed: coach order runs the other way)' : ''}.${hasLoad ? ' Bars show how full each coach is.' : ''}</p>` : '';
  if (!rows.length && !formation) return '';
  return `<h3 class="section">Train</h3>
    <dl class="train-facts">${rows.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('')}</dl>${formation}`;
}

function placeText(t) {
  // Activated but not moved yet: waiting at its first station
  const d0 = t?.details;
  if (t && d0 && !d0.lastReport && !d0.cancelled && d0.originDep && (t.precision === 'origin' || t.precision === 'berth' || t.precision === 'signal')) {
    const where = t.precision === 'origin' ? t.location : t.location || d0.origin;
    return `Waiting to depart ${where}${t.platform ? `, platform ${t.platform}` : ''} · due ${fmtWall(d0.originDep)}`;
  }
  if (t?.precision === 'origin') return `At ${t.location}`;
  if (t?.precision === 'report') {
    const d = t.details;
    const verb = d?.lastEvent === 'DEPARTURE' ? 'Departed' : d?.lastEvent === 'ARRIVAL' ? 'Arrived at' : 'Last reported at';
    return `${verb} ${t.location}${d?.lastTime ? ` ${fmtWall(d.lastTime)}` : ''} (approximate)`;
  }
  if (t?.precision === 'signal') return `At signal ${t.signal}${t.location ? `, near ${t.location}` : ''}`;
  if (!t || !t.location) return null;
  if (t.precision === 'approx') return `Beyond ${t.location}`;
  if (t.precision === 'estimated') return t.location.includes(' – ') ? `Between ${t.location.replace(' – ', ' and ')}` : `Near ${t.location}`;
  return t.platform ? `At ${t.location}, platform ${t.platform}` : `At ${t.location}`;
}

export function render() {
  const el = panel.el;
  if (!el) return;
  const t = panel.id ? current() : null;
  const svc = panel.svc;
  const d = t?.details;
  const live = panel.live;
  const descr = t?.descr || svc?.hc || '';
  const cls = descr[0];
  const first = svc?.calls[0];
  const last = svc?.calls.at(-1);
  const title = svc ? `${fmtWall(first.depW ?? first.arrW)} ${first.name} → ${last.name}` : t ? classLabel(cls) : 'Train';
  const op = svc ? operatorName(svc.atoc) : '';
  const p = punctuality(d, live);
  // Colour from the freshest running info: live lookup, else the train's details
  const pd = live ? { variation: live.v, cancelled: Boolean(live.x || d?.cancelled) } : d;
  const where = placeText(t);
  const now = wallNow();

  // Calling points with live progress
  let callsHtml = '';
  if (svc) {
    let nextFound = false;
    const cstates = callStates(svc, live, state.stationByCrs);
    const statuses = svc.calls.map((c, i) => {
      if (c.isPass) {
        // Passing point: any report there (pass, or arrival/departure if it was stopped)
        const seen = live?.seen?.[c.stanox];
        const at = seen ? seen.p ?? seen.d ?? seen.a : null;
        if (!at) {
          const v = live?.v ?? 0;
          return live && v > 0 ? { text: `Exp ${fmtWall(c.passW + v * 60_000)}`, cls: v >= MAJOR_DELAY_MIN ? 'late' : v >= MINOR_DELAY_MIN ? 'warn' : 'ok' } : { text: '', cls: '' };
        }
        const late = Math.round((at - c.passW) / 60_000);
        return { text: `Passed ${fmtWall(at)}`, cls: late >= MAJOR_DELAY_MIN ? 'late' : late >= MINOR_DELAY_MIN ? 'warn' : 'ok', done: true };
      }
      const st = c.crs ? state.stationByCrs.get(c.crs) : null;
      const mode = i === svc.calls.length - 1 || cstates[i] === 'terminates' ? 'arr' : 'dep';
      return statusFor({ ...c, flags: svc.flags, startW: first.depW ?? now }, mode, live, st?.sx || [], cstates[i], panel.ldbAt?.get(i));
    });
    // Everything before the last reported stop has been passed, even without its own report
    let lastDone = -1;
    statuses.forEach((x, i) => { if (x.done) lastDone = i; });
    const showPasses = storage.get('trakz.passes', false);
    callsHtml = svc.calls.map((c, i) => {
      if (c.isPass && !showPasses) return '';
      const mode = i === svc.calls.length - 1 ? 'arr' : 'dep';
      let s = statuses[i];
      const cancelled = cstates[i] === 'cancelled' || svc.flags.includes('C') || Boolean(panel.ldbAt?.get(i)?.x);
      const passed = !cancelled && (s.done || i < lastDone || Boolean(live?.t));
      if (passed && !s.done) s = { text: '', cls: '' };
      if (cstates[i] === 'terminates' && !s.done) s = { text: 'Terminates here', cls: 'bad' };
      let cur = '';
      if (!passed && !cancelled && !nextFound && live && (!c.isPass || showPasses)) { cur = 'next'; nextFound = true; }
      const sched = c.isPass ? c.passW : mode === 'dep' ? c.depW : c.arrW;
      if (c.isPass) {
        return `
        <li class="pass ${passed ? 'passed' : ''} ${cur}">
          <span class="dot" aria-hidden="true"></span>
          <span class="time"><b>${fmtWall(sched)}</b>${s.text ? `<small class="st ${s.cls}">${esc(s.text.replace(/^Passed /, ''))}</small>` : ''}</span>
          <span class="name">${esc(c.name)} <small class="muted">passes</small></span>
          <span class="plat"></span>
        </li>`;
      }
      return `
        <li class="${passed ? 'passed' : ''} ${cancelled ? 'cancelled' : ''} ${cur}">
          <span class="dot" aria-hidden="true"></span>
          <span class="time"><b>${fmtWall(sched)}</b>${s.text ? `<small class="st ${s.cls}">${esc(s.text.replace(/^(Dep|Arr) /, ''))}</small>` : ''}</span>
          <span class="name">${c.crs ? `<button class="link" data-crs="${esc(c.crs)}">${esc(c.name)}</button>` : esc(c.name)}</span>
          <span class="plat">${(panel.ldbAt?.get(i)?.plat || c.plat) ? `Plat ${esc(panel.ldbAt?.get(i)?.plat || c.plat)}` : ''}</span>
        </li>`;
    }).join('');
  }

  const precisionText = t && {
    berth: 'Position from the signal section the train is in.',
    signal: `Placed at signal ${t.signal}, the signal at the end of the section the train is in (signal position from OpenStreetMap).`,
    estimated: 'Position estimated from the signal section it is in, learned from earlier trains on this line.',
    approx: `Past its last known position by ${t.berthsSinceFix} signal section${t.berthsSinceFix === 1 ? '' : 's'}.`,
    none: 'This signal section has no known position yet.',
    report: "This train isn't placed by the signalling feed here, so it is shown at its last reported station from Network Rail's train movements feed.",
    origin: "Shown at the station it starts from: Network Rail has activated it but it hasn't moved yet.",
  }[t.precision];
  const rtt = svc && /^[A-Z]\d{5}$/.test(svc.uid)
    ? `<a href="https://www.realtimetrains.co.uk/service/gb-nr:${esc(svc.uid)}/${esc(svc.date)}/detailed" target="_blank" rel="noopener">Open on Realtime Trains ↗</a>`
    : '';

  const v = live?.v ?? d?.variation ?? 0;
  const cancelledAll = Boolean(d?.cancelled || live?.x);
  let progress = '';
  if (svc && first && last) {
    const dep = first.depW ?? first.arrW;
    const arr = last.arrW ?? last.depW;
    const shift = Math.max(0, v) * 60_000;
    const frac = arr > dep ? Math.max(0, Math.min(1, (now - dep - shift) / (arr - dep))) : 0;
    const started = t ? frac > 0 || Boolean(d?.lastReport) : frac > 0;
    const finished = !t && frac >= 1;
    progress = `<div class="progress" aria-label="Journey progress">
      <div class="bar"><i style="width:${cancelledAll ? 0 : Math.round((started ? Math.max(frac, 0.02) : 0) * 100)}%"></i></div>
      <div class="labels"><span>${started ? 'Left' : 'Leaves'} ${fmtWall(dep + (started ? 0 : shift))}</span><span>${esc(where || (t ? '' : finished ? 'Journey finished' : 'Not on the map now'))}</span><span>${finished ? 'Arrived' : 'Due'} ${fmtWall(arr + shift)}</span></div>
    </div>`;
  }
  const secs = unitSections(panel.consist, svc);
  const tiles = [];
  if (secs.length) {
    const u = secs[0].units;
    tiles.push(['Unit' + (u.length > 1 ? 's' : ''), u.map((x) => x[0]).join(' + ')]);
    const cl = [...new Set(u.map((x) => fleetClass(x[1])).filter(Boolean))].join(' + ');
    if (cl) tiles.push(['Train', cl]);
    const seats = u.reduce((a, x) => a + (x[3] || 0), 0);
    const cars = u.reduce((a, x) => a + (x[2] || 0), 0);
    if (cars) tiles.push(['Coaches', String(panel.ldbSvc?.n || cars)]);
    else if (seats) tiles.push(['Seats', String(seats)]);
  } else if (panel.ldbSvc?.n) tiles.push(['Coaches', String(panel.ldbSvc.n)]);

  el.innerHTML = `
    <header class="train-head">
      <button class="icon-btn back" data-act="back" aria-label="Back">
        <svg viewBox="0 0 24 24" width="20" height="20"><path fill="currentColor" d="M15.4 7.4 14 6l-6 6 6 6 1.4-1.4L10.8 12z"/></svg>
      </button>
      <div class="titles">
        <div class="kicker"><span class="hc ${t && isApprox(t) ? 'approx' : ''} ${punctualityOf(pd)}" style="--cls:${PUNCTUALITY[punctualityOf(pd)].color}">${esc(descr)}</span>${esc([op, svc?.flags.includes('B') ? 'Bus' : ''].filter(Boolean).join(' · ') || classLabel(cls))}</div>
        <h2>${svc ? `${esc(first.name)} → ${esc(last.name)}` : esc(title)}</h2>
      </div>
      ${p ? `<span class="delay-badge ${p.cls}">${esc(p.text)}</span>` : ''}
    </header>
    ${progress}
    ${progress ? '' : `<div class="facts">${where ? `<span class="pill neutral">${esc(where)}</span>` : t ? '<span class="pill neutral">Position unknown</span>' : '<span class="pill neutral">Not on the map now</span>'}</div>`}
    ${tiles.length ? `<div class="tiles">${tiles.map(([k, val]) => `<div class="tile"><small>${k}</small><b title="${esc(val)}">${esc(val)}</b></div>`).join('')}</div>` : ''}
    ${t ? `<div class="actions">
      <button class="btn" data-act="zoom">Show on map</button>
      <button class="btn ${state.follow ? 'on' : ''}" data-act="follow" aria-pressed="${state.follow}">${state.follow ? 'Following' : 'Follow'}</button>
    </div>` : ''}
    ${trainFacts(t, svc, d)}
    ${svc ? `<h3 class="section">Calling at</h3>${(() => {
      const n = svc.calls.filter((c) => c.isPass).length;
      return n ? `<button class="chip passes" data-act="passes">${storage.get('trakz.passes', false) ? 'Hide' : 'Show'} ${n} passing point${n === 1 ? '' : 's'}</button>` : '';
    })()}<ol class="calls">${callsHtml}</ol>`
      : `<p class="note">${t && !panel.lookedUp ? 'Looking up this train in the timetable…'
        : t?.precision === 'report' ? 'Not found in the timetable.'
        : t ? 'Not matched to a timetabled service yet. Details appear once it reports to Network Rail\'s train movements feed.'
        : 'Timetable not found for this train.'}</p>`}
    ${panel.ldbReason ? `<p class="note bad">${esc(panel.ldbReason)}.</p>` : ''}
    ${d?.cancelled ? `<p class="note bad">Cancelled${d.cancelAt ? ` at ${esc(d.cancelAt)}` : ''}${d.cancelReason ? ` (reason code ${esc(d.cancelReason)})` : ''}.</p>` : ''}
    <details class="more">
      <summary>Technical details</summary>
      <dl>
        ${t?.area ? `<dt>Signalling</dt><dd>${esc(t.area)} berth ${t.fromBerth ? `${esc(t.fromBerth)} → ` : ''}${esc(t.berth)}</dd>` : ''}
        ${t ? `
        <dt>Last movement</dt><dd>${fmtUk(t.updated, true)} (${ago(t.updated)})</dd>` : ''}
        ${d?.lastReport ? `<dt>Last TRUST report</dt><dd>${esc(d.lastEvent === 'DEPARTURE' ? 'Departed' : d.lastEvent === 'ARRIVAL' ? 'Arrived' : 'At')} ${esc(d.lastReport)}${d.lastTime ? ` ${fmtWall(d.lastTime)}` : ''}</dd>` : ''}
        ${svc ? `<dt>Train UID</dt><dd>${esc(svc.uid)} (${esc(svc.date)})</dd>` : ''}
        ${d?.trainId ? `<dt>TRUST ID</dt><dd>${esc(d.trainId)}</dd>` : ''}
        ${!d && svc && t ? '<dt>Timetable link</dt><dd>Matched by headcode and location</dd>' : ''}
      </dl>
      ${precisionText ? `<p class="note">${esc(precisionText)}</p>` : ''}
      ${rtt ? `<p class="note">${rtt}</p>` : ''}
    </details>`;
  el.querySelector('[data-act="back"]').onclick = () => emit('back');
  el.querySelector('[data-act="passes"]')?.addEventListener('click', () => {
    storage.set('trakz.passes', !storage.get('trakz.passes', false));
    render();
  });
  el.querySelector('[data-act="zoom"]')?.addEventListener('click', () => emit('zoom-train', panel.id));
  el.querySelector('[data-act="follow"]')?.addEventListener('click', () => emit('follow', !state.follow));
  el.querySelectorAll('[data-crs]').forEach((b) => (b.onclick = () => emit('select-station', { crs: b.dataset.crs, fly: true })));
}

export function trainChanged(id) {
  if (!(panel.id && panel.id === id && panel.el)) return;
  render();
  // Refresh the full record now and then (details, trail)
  if (Date.now() - (panel.fullAt || 0) > 10_000) {
    panel.fullAt = Date.now();
    loadFull().then(() => panel.el && render());
  }
}
export const currentTrainId = () => panel.id;
