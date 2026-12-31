// The live map's train labels: "1S08 KGX–EDB", then the next station with its timetabled time and platform.
// (The app draws the same: android .../ui/MapLabel.kt)

const HELD = new Set(['berth', 'signal']); // where the signalling places the train itself, not a rough position

/**
 * Which stop (a number into the flat list [code, minutes, platform, ...]) a train is heading for, or -1 once it has
 * finished. By its times and how late it is running, corrected by where the signalling has it.
 */
export function nextStop(flat, { base, now, late = 0, location = null, precision = null }, nameOf) {
  const n = flat.length / 3;
  let i = 0;
  while (i < n && base + (flat[i * 3 + 1] + Math.max(0, late || 0)) * 60_000 < now) i++;
  const here = String(location || '').toLowerCase().split(' – ');
  const at = here.map((name) => {
    let best = -1;
    if (name) for (let j = 0; j < n; j++) if (nameOf(flat[j * 3]).toLowerCase() === name && (best < 0 || Math.abs(j - i) < Math.abs(best - i))) best = j;
    return best;
  });
  if (at.length === 1 && at[0] >= 0 && HELD.has(precision)) i = Math.max(at[0], Math.min(i, at[0] + 1)); // in that station
  else if (at.length === 2 && at[0] >= 0 && at[1] >= 0 && Math.abs(at[0] - at[1]) === 1) i = Math.max(...at); // between two stops running
  return i < n ? i : -1;
}

/** { a: headcode and ends, b: next station, c: how late } for a train's entry in /tt/<date>/map/<XX>.json. */
export function mapLabel(descr, entry, opts, nameOf) {
  if (!entry) return { a: descr, b: opts.cancelled ? 'Cancelled' : '', c: '' };
  const [from, to, flat, split] = entry;
  const i = nextStop(flat, opts, nameOf);
  // Still in one piece: where every part goes
  const whole = split && opts.now < opts.base + (split[0] + Math.max(0, opts.late || 0)) * 60_000;
  const ends = whole ? [to, ...split.slice(1)] : [to];
  const a = `${descr} ${from}–${ends.join('/')}`;
  if (opts.cancelled) return { a, b: 'Cancelled', c: '' };
  if (i < 0) return { a, b: '', c: '' };
  const m = ((flat[i * 3 + 1] % 1440) + 1440) % 1440;
  const hm = `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(Math.floor(m % 60)).padStart(2, '0')}`;
  return { a, b: `${nameOf(flat[i * 3])} ${hm}${flat[i * 3 + 2] ? ` · Pl. ${flat[i * 3 + 2]}` : ''}`, c: opts.late > 0 ? ` · ${opts.late} late` : '' };
}
