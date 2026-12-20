// Bus, tram and Metro links between rail stations outside London (e.g. Manchester Piccadilly -> Victoria).
// For planning, a rough time from the distance; real options come from Transitous when a connection is opened.
import { km } from './util.js';

export const LOCAL_MAX_KM = 5;
const WALK_MAX_KM = 1;

/** { mins, local, walk, km, steps } or null. a, b: stations { la, lo }. */
export function localTransfer(a, b) {
  if (!a || !b) return null;
  const d = km(a, b);
  if (d > LOCAL_MAX_KM || d < 0.05) return null;
  if (d <= WALK_MAX_KM) {
    const mins = Math.ceil((d * 1.3) / 0.075) + 3; // 4.5 km/h along streets, plus getting out of the station
    return { mins, local: true, walk: true, km: d, steps: [{ kind: 'walk', mins }] };
  }
  // Walk to the stop and wait (about 10 min), ride at about 18 km/h on a route 1.3x the straight line
  const mins = Math.round(10 + ((d * 1.3) / 18) * 60 + 3);
  return { mins, local: true, walk: false, km: d, steps: [{ kind: 'local', mins }] };
}

/** Buses and trams: roughly 06:00 to 23:30. */
export function localRunning(w) {
  const m = Math.floor(w / 60_000) % 1440;
  return m >= 360 && m <= 1410;
}

/** Transitous options between two stations, for a wall-clock time (UK). */
export async function localOptions(a, b, utcMs, { arrive = false, modes = '' } = {}) {
  const q = (s) => `${s.la.toFixed(5)},${s.lo.toFixed(5)}`;
  const r = await fetch(`/api/local?from=${q(a)}&to=${q(b)}&at=${new Date(utcMs).toISOString()}${arrive ? '&arrive=1' : ''}${modes ? `&modes=${modes}` : ''}`);
  if (!r.ok) return null;
  return (await r.json()).its || null;
}
