// WebSocket connection to the Trakz hub: snapshot + deltas of live trains, and feed status.
import { state, emit } from './state.js';

let ws;
let retry = 1000;

export function connectLive() {
  ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
  ws.onopen = () => { retry = 1000; emit('socket', true); };
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    const changed = new Set();
    if (msg.type === 'snapshot') {
      state.trains.clear();
      for (const t of msg.trains) state.trains.set(t.id, t);
    } else if (msg.type === 'delta') {
      for (const id of msg.removes) state.trains.delete(id);
      for (const t of msg.upserts) { state.trains.set(t.id, t); changed.add(t.id); }
    }
    state.status = msg.status;
    emit('trains', { snapshot: msg.type === 'snapshot', changed, removed: msg.removes || [] });
    emit('status', msg.status);
  };
  ws.onclose = () => {
    emit('socket', false);
    setTimeout(connectLive, retry);
    retry = Math.min(retry * 2, 30_000);
  };
}

export const socketOpen = () => ws?.readyState === 1;

/** Live TRUST status for timetable entries: keys "uid@date". */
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
