/* global L */
const CLASSES = [
  ['1', 'Express'], ['2', 'Stopping'], ['9', 'Class 9'], ['5', 'Empty stock'],
  ['3', 'Priority'], ['4', 'Freight 75'], ['6', 'Freight 60'], ['7', 'Freight 45'],
  ['8', 'Freight 35'], ['0', 'Light loco'],
];
const LABEL_ZOOM = 10;
const UK = [[49.8, -8.7], [60.9, 1.9]];

const state = {
  trains: new Map(),
  markers: new Map(),
  selected: null,
  classes: new Set(CLASSES.map(([c]) => c).concat('?')),
  query: '',
  showApprox: true,
  status: null,
  lastMsgCount: null,
  rate: [],
  trail: null,
  follow: false,
};

// ---------- Map ----------
const dark = matchMedia('(prefers-color-scheme: dark)');
const map = L.map('map', { zoomControl: false, preferCanvas: true, minZoom: 5 }).fitBounds(UK);
L.control.zoom({ position: 'bottomright' }).addTo(map);
const tileUrl = () => `https://{s}.basemaps.cartocdn.com/${dark.matches ? 'dark_all' : 'light_all'}/{z}/{x}/{y}{r}.png`;
const base = L.tileLayer(tileUrl(), {
  maxZoom: 19,
  subdomains: 'abcd',
  attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> &copy; <a href="https://carto.com/attributions">CARTO</a>',
}).addTo(map);
dark.addEventListener('change', () => base.setUrl(tileUrl()));
const railLayer = L.tileLayer('https://{s}.tiles.openrailwaymap.org/standard/{z}/{x}/{y}.png', {
  maxZoom: 19,
  subdomains: 'abc',
  opacity: 0.7,
  attribution: '<a href="https://www.openrailwaymap.org/">OpenRailwayMap</a> (CC-BY-SA)',
});

// ---------- Helpers ----------
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const clsVar = (c) => `var(--c${c === '?' ? 'q' : c})`;
const ago = (ts) => {
  const s = Math.max(0, Math.round((Date.now() - ts) / 1000));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  return `${Math.floor(s / 3600)}h`;
};
const timeStr = (ts) => (ts ? new Date(ts).toLocaleTimeString('en-GB', { timeZone: 'Europe/London', hour: '2-digit', minute: '2-digit', second: '2-digit' }) : '–');
const placeText = (t) => {
  if (!t.location) return 'Location not mapped';
  if (t.precision === 'approx') return `Beyond ${t.location}`;
  if (t.precision === 'estimated') return t.location.includes(' – ') ? `Between ${t.location.replace(' – ', ' and ')}` : `Near ${t.location}`;
  return t.platform ? `${t.location} · Plat ${t.platform}` : t.location;
};
// TRUST timestamps encode UK wall-clock time, so format them as UTC to show UK time.
const ukTime = (ms) => (ms ? new Date(ms).toLocaleTimeString('en-GB', { timeZone: 'UTC', hour: '2-digit', minute: '2-digit' }) : '–');
const isApprox = (t) => t.precision === 'approx' || t.precision === 'none';
function punctuality(d) {
  if (!d) return null;
  if (d.cancelled) return { text: 'Cancelled', cls: 'late' };
  if (d.offRoute) return { text: 'Off route', cls: 'late' };
  if (d.variation === null || d.variationStatus === '') return null;
  if (d.variation > 0) return { text: `${d.variation} min late`, cls: d.variation >= 5 ? 'late' : 'slight' };
  if (d.variation < 0) return { text: `${-d.variation} min early`, cls: 'ontime' };
  return { text: 'On time', cls: 'ontime' };
}

function visible(t) {
  if (!state.classes.has(t.class)) return false;
  if (!state.showApprox && isApprox(t)) return false;
  if (state.query) {
    const q = state.query;
    const hay = `${t.descr} ${t.location || ''} ${t.area} ${t.crs || ''}`.toLowerCase();
    if (!hay.includes(q)) return false;
  }
  return true;
}

// ---------- Markers ----------
function iconFor(t) {
  const labels = map.getZoom() >= LABEL_ZOOM || state.selected === t.id;
  const approx = isApprox(t);
  const sel = state.selected === t.id ? ' sel' : '';
  const key = `${labels}|${approx}|${sel}|${t.class}|${t.heading === null ? '' : Math.round(t.heading / 10)}`;
  let html;
  if (labels) {
    const arrow = t.heading === null || approx ? '' : `<span class="arrow" style="transform:rotate(${t.heading}deg)"></span>`;
    html = `<div class="train-marker${sel}" style="--cls:${clsVar(t.class)}">${arrow}<span class="hc${approx ? ' approx' : ''}">${esc(t.descr)}</span></div>`;
  } else {
    html = `<div class="dot-marker${approx ? ' approx' : ''}" style="--cls:${clsVar(t.class)}"></div>`;
  }
  return { key, icon: L.divIcon({ className: 'train-icon', html, iconSize: [0, 0] }) };
}

// Smooth movement: each marker glides from where it is to its new position over roughly the
// time since its previous update, so trains move continuously instead of jumping.
const anims = new Map(); // marker -> { from, to, start, dur }
let rafId = 0;
let lastFrame = 0;
function frame(ts) {
  rafId = 0;
  if (ts - lastFrame >= 50) {
    lastFrame = ts;
    for (const [m, a] of anims) {
      const k = Math.min(1, (ts - a.start) / a.dur);
      m.setLatLng([a.from[0] + (a.to[0] - a.from[0]) * k, a.from[1] + (a.to[1] - a.from[1]) * k]);
      if (k >= 1) anims.delete(m);
    }
  }
  if (anims.size) rafId = requestAnimationFrame(frame);
}
function animateTo(marker, to) {
  const now = performance.now();
  const prev = marker._lastUpdate ?? now;
  marker._lastUpdate = now;
  const cur = marker.getLatLng();
  if (cur.lat === to[0] && cur.lng === to[1]) return;
  const a = anims.get(marker);
  if (a && a.to[0] === to[0] && a.to[1] === to[1]) return;
  if (map.distance(cur, to) > 25_000 || document.hidden) {
    anims.delete(marker);
    marker.setLatLng(to);
    return;
  }
  const dur = Math.min(30_000, Math.max(1_500, now - prev));
  anims.set(marker, { from: [cur.lat, cur.lng], to, start: now, dur });
  if (!rafId) rafId = requestAnimationFrame(frame);
}

function syncMarker(t) {
  let m = state.markers.get(t.id);
  const show = t.lat !== null && visible(t);
  if (!show) {
    if (m) { anims.delete(m); map.removeLayer(m); state.markers.delete(t.id); }
    return;
  }
  const { key, icon } = iconFor(t);
  if (!m) {
    m = L.marker([t.lat, t.lon], { icon, keyboard: false, title: `${t.descr} – ${placeText(t)}` });
    m._key = key;
    m._lastUpdate = performance.now();
    m.on('click', () => select(t.id, false));
    m.addTo(map);
    state.markers.set(t.id, m);
  } else {
    if (m._key !== key) { m.setIcon(icon); m._key = key; }
    animateTo(m, [t.lat, t.lon]);
    m.options.title = `${t.descr} – ${placeText(t)}`;
  }
  m.setZIndexOffset(state.selected === t.id ? 10000 : t.precision === 'berth' ? 100 : 0);
}

function removeTrain(id) {
  state.trains.delete(id);
  const m = state.markers.get(id);
  if (m) { anims.delete(m); map.removeLayer(m); state.markers.delete(id); }
  if (state.selected === id) select(null);
}

function resyncAll() {
  for (const t of state.trains.values()) syncMarker(t);
  renderList();
}
map.on('zoomend', () => { for (const t of state.trains.values()) syncMarker(t); });

// ---------- List ----------
let listQueued = false;
function renderList() {
  if (listQueued) return;
  listQueued = true;
  requestAnimationFrame(() => {
    listQueued = false;
    const items = [...state.trains.values()].filter(visible).sort((a, b) => b.updated - a.updated);
    const shown = items.slice(0, 200);
    const ul = $('list');
    if (!items.length) {
      const msg = state.trains.size ? 'No trains match your filters.' : (state.status?.feed?.state === 'no-credentials'
        ? 'Not connected to Network Rail yet. Add your Open Data credentials to .env and restart.'
        : 'Waiting for train movements…');
      ul.innerHTML = `<li class="empty">${esc(msg)}</li>`;
      return;
    }
    ul.innerHTML = shown.map((t) => {
      const p = punctuality(t.details);
      const origin = t.details?.origin ? ` · from ${esc(t.details.origin)}` : '';
      return `
      <li data-id="${esc(t.id)}" class="${state.selected === t.id ? 'sel' : ''}">
        <span class="hc${isApprox(t) ? ' approx' : ''}" style="--cls:${clsVar(t.class)}">${esc(t.descr)}</span>
        <span class="where">${esc(placeText(t))}</span>
        <span class="age">${ago(t.updated)}</span>
        <span class="sub">${p ? `<b class="punc ${p.cls}">${esc(p.text)}</b> · ` : ''}${esc(t.classLabel)}${origin}</span>
      </li>`;
    }).join('') + (items.length > shown.length ? `<li class="empty">${items.length - shown.length} more – refine your search</li>` : '');
  });
}
$('list').addEventListener('click', (e) => {
  const li = e.target.closest('li[data-id]');
  if (li) select(li.dataset.id, true);
});

// ---------- Detail ----------
function renderDetail() {
  const el = $('detail');
  const t = state.trains.get(state.selected);
  if (!t) { el.hidden = true; return; }
  el.hidden = false;
  const precisionText = {
    berth: 'Position from the signal berth the train is in, mapped to a location by Network Rail',
    estimated: `Position estimated from the signal berth the train is in, learned from earlier trains on this line`,
    approx: `Moved ${t.berthsSinceFix} berth${t.berthsSinceFix === 1 ? '' : 's'} past its last mapped location`,
    none: 'This berth has no mapped location yet',
  }[t.precision];
  const d = t.details;
  const p = punctuality(d);
  const rows = [];
  const row = (k, v) => v && rows.push(`<dt>${esc(k)}</dt><dd>${v}</dd>`);
  row('Location', `${esc(placeText(t))}${t.crs ? ` (${esc(t.crs)})` : ''}`);
  if (d) {
    row('Running', p ? `<b class="punc ${p.cls}">${esc(p.text)}</b>${d.terminated ? ' · terminated' : ''}` : (d.terminated ? 'Terminated' : ''));
    row('Origin', d.origin ? `${esc(d.origin)}${d.originDep ? ` · dep ${ukTime(d.originDep)}` : ''}${d.originChanged ? ' (changed)' : ''}` : '');
    row('Last report', d.lastReport ? `${esc(d.lastEvent === 'DEPARTURE' ? 'Departed' : d.lastEvent === 'ARRIVAL' ? 'Arrived' : 'At')} ${esc(d.lastReport)}${d.lastTime ? ` · ${ukTime(d.lastTime)}` : ''}${d.platform ? ` · plat ${esc(d.platform)}` : ''}` : '');
    row('Next report', d.next ? esc(d.next) : '');
    if (d.cancelled) row('Cancelled', `${d.cancelAt ? `at ${esc(d.cancelAt)}` : 'yes'}${d.cancelReason ? ` (reason ${esc(d.cancelReason)})` : ''}`);
    row('Operator code', d.toc ? esc(d.toc) : '');
    row('Train UID', d.uid ? esc(d.uid) : '');
    row('TRUST ID', esc(d.trainId));
  }
  row('Signalling', `${esc(t.area)} berth ${t.fromBerth ? `${esc(t.fromBerth)} → ` : ''}${esc(t.berth)}${t.previousArea ? ` (from ${esc(t.previousArea)})` : ''}`);
  row('Last step', `${timeStr(t.updated)} (${ago(t.updated)} ago)`);
  row('First seen', timeStr(t.firstSeen));
  const rtt = d?.uid && /^[A-Z]\d{5}$/.test(d.uid) && d.scheduleDate
    ? `<a href="https://www.realtimetrains.co.uk/service/gb-nr:${esc(d.uid)}/${esc(d.scheduleDate)}/detailed" target="_blank" rel="noopener">Full timetable, destination and operator on Realtime Trains ↗</a>`
    : '';
  el.innerHTML = `
    <button class="icon-btn close" aria-label="Close details">
      <svg viewBox="0 0 24 24" width="18" height="18"><path fill="currentColor" d="M18.3 5.7 12 12l6.3 6.3-1.4 1.4L10.6 13.4 4.3 19.7 2.9 18.3 9.2 12 2.9 5.7l1.4-1.4 6.3 6.3 6.3-6.3z"/></svg>
    </button>
    <h2><span class="hc${isApprox(t) ? ' approx' : ''}" style="--cls:${clsVar(t.class)};font-size:15px">${esc(t.descr)}</span> ${esc(t.classLabel)}</h2>
    <dl>${rows.join('')}</dl>
    ${d ? '' : '<p class="note">No schedule details matched yet. They appear once the train makes a TRUST movement report.</p>'}
    ${rtt ? `<p class="note">${rtt}</p>` : ''}
    <p class="note">${esc(precisionText)}.</p>
    <label class="check"><input type="checkbox" id="follow" ${state.follow ? 'checked' : ''}> Follow this train</label>`;
  el.querySelector('.close').onclick = () => select(null);
  el.querySelector('#follow').onchange = (e) => { state.follow = e.target.checked; };
  drawTrail(t);
}

function drawTrail(t) {
  if (state.trail) { map.removeLayer(state.trail); state.trail = null; }
  if (!t || t.history.length < 2) return;
  state.trail = L.polyline(t.history.map(([la, lo]) => [la, lo]), {
    color: getComputedStyle(document.documentElement).getPropertyValue(`--c${t.class === '?' ? 'q' : t.class}`).trim(),
    weight: 4, opacity: 0.6, dashArray: '6 6',
  }).addTo(map);
}

function select(id, pan = false) {
  const prev = state.selected;
  state.selected = id;
  for (const x of [prev, id]) { const t = x && state.trains.get(x); if (t) syncMarker(t); }
  if (!id) drawTrail(null);
  renderDetail();
  renderList();
  const t = id && state.trains.get(id);
  if (pan && t && t.lat !== null) map.flyTo([t.lat, t.lon], Math.max(map.getZoom(), 12), { duration: 0.8 });
  history.replaceState(null, '', id ? `#${encodeURIComponent(id)}` : location.pathname);
}

// ---------- Status ----------
function renderStatus(s) {
  state.status = s;
  const el = $('status');
  const f = s.feed;
  const silentFor = s.tracker.lastMessageAt ? (s.now - s.tracker.lastMessageAt) / 1000 : Infinity;
  let cls = 'warn';
  let text = f.detail ? `${f.state}: ${f.detail}` : f.state;
  if (f.state === 'connected' || f.state === 'replay') {
    if (silentFor < 60) { cls = 'ok'; text = f.state === 'replay' ? 'Replaying recorded TD data' : 'Live · Network Rail TD feed'; }
    else text = f.state === 'replay' ? 'Replay: waiting for data' : 'Connected · waiting for messages';
  } else if (f.state === 'error' || f.state === 'no-credentials') cls = 'err';
  if (!ws || ws.readyState !== 1) { cls = 'err'; text = 'Reconnecting to Trakz server…'; }
  else if (s.trust?.state === 'error') {
    text += ' · train details unavailable (check your TRUST feed subscription)';
  }
  el.className = `status ${cls}`;
  $('status-text').textContent = text;

  $('stat-trains').textContent = s.tracker.trains.toLocaleString();
  $('stat-placed').textContent = s.tracker.placed.toLocaleString();
  $('stat-areas').textContent = s.tracker.areas.toLocaleString();
  state.rate.push([s.now, s.tracker.messages]);
  while (state.rate.length > 2 && s.now - state.rate[0][0] > 60_000) state.rate.shift();
  if (state.rate.length > 1) {
    const [t0, m0] = state.rate[0];
    const dt = (s.now - t0) / 60_000;
    $('stat-rate').textContent = dt > 0 ? Math.round((s.tracker.messages - m0) / dt).toLocaleString() : '–';
  }
}

// ---------- Socket ----------
let ws;
let retry = 1000;
function connect() {
  ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
  ws.onopen = () => { retry = 1000; };
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.type === 'snapshot') {
      for (const id of [...state.trains.keys()]) removeTrain(id);
      for (const t of msg.trains) { state.trains.set(t.id, t); syncMarker(t); }
      const wanted = decodeURIComponent(location.hash.slice(1));
      if (wanted && state.trains.has(wanted) && !state.selected) select(wanted, true);
    } else if (msg.type === 'delta') {
      for (const id of msg.removes) removeTrain(id);
      for (const t of msg.upserts) { state.trains.set(t.id, t); syncMarker(t); }
      if (state.selected && msg.upserts.some((t) => t.id === state.selected)) {
        const t = state.trains.get(state.selected);
        renderDetail();
        if (state.follow && t.lat !== null) map.panTo([t.lat, t.lon]);
      }
    }
    renderStatus(msg.status);
    renderList();
  };
  ws.onclose = () => {
    setTimeout(connect, retry);
    retry = Math.min(retry * 2, 30_000);
    if (state.status) renderStatus(state.status);
  };
}
connect();
setInterval(renderList, 5000); // keep "ago" fresh

// ---------- Controls ----------
const chips = $('class-filters');
chips.innerHTML = CLASSES.map(([c, label]) => `<button class="chip" aria-pressed="true" data-c="${c}"><i style="background:${clsVar(c)}"></i>${c} ${label}</button>`).join('');
chips.addEventListener('click', (e) => {
  const b = e.target.closest('.chip');
  if (!b) return;
  const c = b.dataset.c;
  const on = b.getAttribute('aria-pressed') !== 'true';
  b.setAttribute('aria-pressed', String(on));
  if (on) state.classes.add(c); else state.classes.delete(c);
  resyncAll();
});
let searchTimer;
$('search').addEventListener('input', (e) => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => { state.query = e.target.value.trim().toLowerCase(); resyncAll(); }, 150);
});
$('show-approx').addEventListener('change', (e) => { state.showApprox = e.target.checked; resyncAll(); });
const savedRail = (() => { try { return localStorage.getItem('trakz.rail') === '1'; } catch { return false; } })();
$('show-rail').checked = savedRail;
if (savedRail) railLayer.addTo(map);
$('show-rail').addEventListener('change', (e) => {
  if (e.target.checked) railLayer.addTo(map); else map.removeLayer(railLayer);
  try { localStorage.setItem('trakz.rail', e.target.checked ? '1' : '0'); } catch { /* ignore */ }
});
$('toggle-panel').addEventListener('click', () => {
  const p = $('panel');
  const collapsed = p.classList.toggle('collapsed');
  $('toggle-panel').setAttribute('aria-expanded', String(!collapsed));
});

// ---------- Installable app (PWA) ----------
if ('serviceWorker' in navigator && location.hostname !== 'localhost') {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}
