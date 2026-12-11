// Live trains: compact snapshot over HTTP (/api/map, compressed), then changes over a WebSocket.
// Full details for one train come from /api/train?id= when it is opened.
import { state, emit } from './state.js';

let ws;
let retry = 1000;
let ready = false; // snapshot applied
let queued = [];

/** Expand the compact wire format (see compactTrain in src/tracker.js). */
export function expand(a) {
  const [id, descr, lat, lon, precision, location, area, updated, platform, signal, v, x, uid, runDate, trainId, due, heading = null] = a;
  return {
    id, descr, lat, lon, precision, location, area, updated, platform, signal, heading,
    details: trainId ? { variation: v, cancelled: Boolean(x), uid, runDate, trainId, originDep: due, lastReport: due ? null : undefined } : null,
  };
}

function apply(msg) {
  const changed = new Set();
  for (const id of msg.r || []) state.trains.delete(id);
  for (const a of msg.u || []) {
    const t = expand(a);
    state.trains.set(t.id, t);
    changed.add(t.id);
  }
  state.status = msg.status;
  emit('trains', { snapshot: false, changed, removed: msg.r || [] });
  emit('status', msg.status);
}

let loading = false;
async function loadSnapshot() {
  ready = false;
  loading = true;
  try {
    const res = await fetch('/api/map', { cache: 'no-store' });
    const data = await res.json();
    state.trains.clear();
    for (const a of data.trains) {
      const t = expand(a);
      state.trains.set(t.id, t);
    }
    state.status = data.status;
    ready = true;
    emit('trains', { snapshot: true, changed: new Set(), removed: [] });
    emit('status', data.status);
    for (const m of queued) apply(m);
  } catch {
    setTimeout(loadSnapshot, 3000);
  }
  loading = false;
  queued = [];
}

let first = true;
export function connectLive() {
  // The snapshot is fetched straight away, in parallel with opening the live connection;
  // updates that arrive first are queued and applied on top of it
  if (first) { first = false; loadSnapshot(); }
  ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
  ws.onopen = () => {
    retry = 1000;
    emit('socket', true);
    if (!ready && !loading) loadSnapshot();
  };
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.type === 'hello') {
      state.status = msg.status;
      emit('status', msg.status);
    } else if (msg.type === 'd') {
      if (ready) apply(msg);
      else queued.push(msg);
    }
  };
  ws.onclose = () => {
    ready = false; // reload the snapshot when the connection comes back (updates were missed)
    emit('socket', false);
    setTimeout(connectLive, retry);
    retry = Math.min(retry * 2, 30_000);
  };
}

export const socketOpen = () => ws?.readyState === 1;

/** Everything about one train (details, trail), fetched on demand. */
export async function fetchTrain(id) {
  try {
    const res = await fetch(`/api/train?id=${encodeURIComponent(id)}`);
    return res.ok ? res.json() : null;
  } catch {
    return null;
  }
}

/** Live TRUST status for timetable entries: keys "uid@date" or "id:<trust id>". */
/** Train consists (units, class, vehicles) by uid@date or unit:<number>. */
export async function fetchConsist(keys) {
  if (!keys.length) return {};
  try {
    const res = await fetch(`/api/consist?keys=${encodeURIComponent(keys.join(','))}`);
    return res.ok ? await res.json() : {};
  } catch {
    return {};
  }
}

export async function fetchTrust(keys) {
  const out = {};
  for (let i = 0; i < keys.length; i += 250) {
    const chunk = keys.slice(i, i + 250);
    try {
      const res = await fetch(`/api/trust?keys=${encodeURIComponent(chunk.join(','))}`);
      if (res.ok) Object.assign(out, await res.json());
    } catch { /* offline */ }
  }
  return out;
}
