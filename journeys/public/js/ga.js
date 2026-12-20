// Greater Anglia's own data (Rail Data Marketplace), as tables built by Trakz:
//   /data/ga-plan.json  planned formation at every call of its timetable (units by class, coach layouts)
//   /data/ga-loads.json average people on board leaving each stop, by day of the week (passenger counts)
// Matched only on the exact headcode, station and departure time on that date: nothing is inferred.

let plan = null;
let loads = null;
const get = (u) => fetch(u).then((r) => (r.ok ? r.json() : null)).catch(() => null);

/** Load both tables (once). */
export function loadGa() {
  plan ??= get('/data/ga-plan.json');
  loads ??= get('/data/ga-loads.json');
  return Promise.all([plan, loads]).then(([p, l]) => { gaData.plan = p; gaData.loads = l; });
}
export const gaData = { plan: null, loads: null };
/** Just the passenger counts (for busyness on boards and connections). */
export function loadGaLoads() {
  loads ??= get('/data/ga-loads.json');
  return loads.then((l) => { gaData.loads = l; });
}

const hhmm = (w) => new Date(w).toISOString().slice(11, 16);
const dayNo = (s) => Math.round(Date.parse(`${s}T00:00:00Z`) / 86_400_000);

/**
 * Planned formation for a Greater Anglia train leaving `crs` at wall time `depW` on `date`:
 * { name: "755/4 + 755/3", units: [[fleet, [[class, wheelchairs, bikes, toilet, seats], ...]]] } or null.
 */
export function gaPlanned(hc, date, crs, depW) {
  const p = gaData.plan;
  if (!p || !hc || !crs || !Number.isFinite(depW)) return null;
  const d = dayNo(date) - dayNo(p.from);
  const t = hhmm(depW);
  for (const [h, days, calls] of p.s) {
    if (h !== hc || !days.includes(d)) continue;
    const c = calls.find(([x, dep]) => x === crs && dep === t);
    if (!c) continue;
    const name = p.f[c[2]];
    const units = name.split(' + ').map((fleet) => [fleet, p.v[fleet] || []]);
    if (units.some(([, cars]) => !cars.length)) return null;
    return { name, units, made: p.made };
  }
  return null;
}

/**
 * Average people on board as the train leaves `crs` on this day of the week:
 * { people, seats, few, from, to, day } or null.
 */
export function gaLoad(hc, crs, depW) {
  const l = gaData.loads;
  if (!l || !hc || !crs || !Number.isFinite(depW)) return null;
  const e = l.l[`${hc}|${crs}|${hhmm(depW)}`];
  if (!e) return null;
  const i = (new Date(depW).getUTCDay() + 6) % 7;
  const people = e[0][i];
  if (people === null || people === undefined) return null;
  return { people, seats: e[1] || null, few: Boolean(e[2] & (1 << i)), from: l.from, to: l.to,
    day: ['Mondays', 'Tuesdays', 'Wednesdays', 'Thursdays', 'Fridays', 'Saturdays', 'Sundays'][i] };
}
