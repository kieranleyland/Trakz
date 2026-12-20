// Other operators' own data (Rail Data Marketplace), as tables built by Trakz:
//   /data/tp-loads.json  TransPennine Express passenger counts: average people on board leaving each stop, by day
//   /data/se-loads.json  Southeastern passenger counts (same layout as Greater Anglia's)
//   /data/tp-plan.json   TransPennine Express planned formation and capacity, by where and when the train starts
//   /data/emr-plan.json  East Midlands Railway planned formation and capacity at each stop
//   (Avanti West Coast's train plan is not used: its licence is for internal business purposes only)
//   /data/wmt-plan.json  West Midlands Trains / London Northwestern planned formation and capacity at each stop
// Matched only on the exact headcode, station and departure time: nothing is inferred.

import { gaLoad, loadGaLoads } from './ga.js';

const tables = {};
const get = (u) => fetch(u).then((r) => (r.ok ? r.json() : null)).catch(() => null);
const DAYS = ['Mondays', 'Tuesdays', 'Wednesdays', 'Thursdays', 'Fridays', 'Saturdays', 'Sundays'];
const hhmm = (w) => new Date(w).toISOString().slice(11, 16);
const dow = (w) => (new Date(w).getUTCDay() + 6) % 7;

/** Load the table for this operator's trains (once). */
export function loadOps(atoc) {
  // Avanti's train plan isn't loaded: its Rail Data Marketplace licence is for internal business purposes only
  const k = { TP: 'tp', LM: 'wmt', SE: 'se', EM: 'emr' }[atoc];
  if (!k) return Promise.resolve();
  tables[k] ??= get({ tp: '/data/tp-loads.json', wmt: '/data/wmt-plan.json', se: '/data/se-loads.json', emr: '/data/emr-plan.json' }[k]).then((d) => { opsData[k] = d; });
  if (k === 'tp') tables.tpPlan ??= get('/data/tp-plan.json').then((d) => { opsData.tpPlan = d; });
  return k === 'tp' ? Promise.all([tables.tp, tables.tpPlan]) : tables[k];
}
export const opsData = { tp: null, tpPlan: null, wmt: null, se: null, emr: null, avt: null };

/**
 * Avanti West Coast: booked formation of the train that starts at `crs` at "HH:MM" on `date` (YYYY-MM-DD), as
 * { units: [[class, coaches or null], ...], cars, std, plan, file }, or null. Only inside the file's timetable.
 */
export function avtPlan(hc, crs, time, date) {
  const d = opsData.avt;
  const e = d?.l?.[`${hc}|${crs}|${time}`];
  if (!e || !/^\d{4}-\d\d-\d\d$/.test(date || '') || date < d.from || date > d.to) return null;
  const day = new Date(`${date}T12:00:00Z`).getUTCDay();
  const f = d.f[e[day === 0 ? 2 : day === 6 ? 1 : 0]];
  if (!f) return null;
  const [cls, cars, std] = f;
  const names = cls.map((c) => c.replace(/\s*rfb$/i, ''));
  // Coaches per unit only where the units are all the same class (an even split): otherwise just the total
  const each = names.every((c) => c === names[0]) && cars % names.length === 0 ? cars / names.length : null;
  return { units: names.map((c) => [c, each]), cars, std, plan: d.plan, file: d.file };
}

/**
 * East Midlands Railway: { units: ['222/5', ...], first, std, standing, plan, file } planned leaving `crs` at `depW`
 * on `date` (YYYY-MM-DD), or null. Only inside the timetable the file covers.
 */
export function emrPlan(hc, crs, depW, date) {
  const d = opsData.emr;
  const e = d?.l?.[`${hc}|${crs}|${hhmm(depW)}`];
  if (!e || !Number.isFinite(depW) || !/^\d{4}-\d\d-\d\d$/.test(date || '') || date < d.from || date > d.to) return null;
  const day = new Date(`${date}T12:00:00Z`).getUTCDay(); // 0 Sunday
  const f = d.f[e[[4, 0, 1, 1, 1, 2, 3][day]]]; // Monday, Tuesday-Thursday, Friday, Saturday, Sunday
  if (!f) return null;
  return { units: String(f[0]).split('+'), std: f[1], first: f[2], standing: f[3], plan: d.plan, file: d.file };
}

/**
 * TransPennine Express planned formation for the train that starts at `crs` at "HH:MM" on `date` (YYYY-MM-DD):
 * { units: [[class, coaches], ...], cars, first, std, standing, total, file }, or null.
 * Only the exact headcode, start, day of the week and timetable dates: nothing is inferred.
 */
export function tpPlan(hc, crs, time, date) {
  const d = opsData.tpPlan;
  const rows = d?.l?.[`${hc}|${crs}|${time}`];
  if (!rows || !/^\d{4}-\d\d-\d\d$/.test(date || '')) return null;
  const bit = 1 << ((new Date(`${date}T12:00:00Z`).getUTCDay() + 6) % 7);
  const hits = rows.filter(([bits, from, to]) => bits & bit && (!from || date >= from) && (!to || date <= to));
  if (hits.length !== 1) return null;
  const f = d.f[hits[0][3]];
  if (!f) return null;
  const [cls, veh, first, std, standing, total] = f;
  return { units: cls.map((c, i) => [c, veh[i]]), cars: veh.reduce((a, v) => a + v, 0), first, std, standing, total, file: d.file };
}

/** TransPennine Express: { people, fleet, few, day } leaving `crs` at wall time `depW`, or null. */
export function tpLoad(hc, crs, depW) {
  const e = opsData.tp?.l?.[`${hc}|${crs}|${hhmm(depW)}`];
  if (!e || !Number.isFinite(depW)) return null;
  const i = dow(depW);
  if (e[0][i] === null || e[0][i] === undefined) return null;
  return { people: e[0][i], fleet: e[1], few: Boolean(e[2] & (1 << i)), day: DAYS[i] };
}

/** West Midlands Trains: { name, cars, seats, total } planned leaving `crs` at `depW`, or null. */
export function wmtPlan(hc, crs, depW) {
  const d = opsData.wmt;
  const e = d?.l?.[`${hc}|${crs}|${hhmm(depW)}`];
  if (!e || !Number.isFinite(depW)) return null;
  const i = e[[2, 0, 0, 0, 0, 0, 1][new Date(depW).getUTCDay()]]; // weekday, Saturday, Sunday
  const f = d.f[i];
  if (!f) return null;
  return { name: f[0].replace(/\+/g, ' + '), cars: f[1], seats: f[2], total: f[3], file: d.file };
}

/** Southeastern: { people, seats, few, from, to, day } leaving `crs` at `depW`, or null. */
export function seLoad(hc, crs, depW) {
  const d = opsData.se;
  const e = d?.l?.[`${hc}|${crs}|${hhmm(depW)}`];
  if (!e || !Number.isFinite(depW)) return null;
  const i = dow(depW);
  if (e[0][i] === null || e[0][i] === undefined) return null;
  return { people: e[0][i], seats: e[1] || null, few: Boolean(e[2] & (1 << i)), from: d.from, to: d.to, day: DAYS[i] };
}

/** Load the passenger counts for these operators (Greater Anglia, Southeastern). */
export function loadUsual(atocs) {
  const set = new Set(atocs);
  return Promise.all([set.has('LE') ? loadGaLoads() : null, set.has('SE') ? loadOps('SE') : null]);
}

/**
 * Usual busyness from the operator's own passenger counts, where they give seats too:
 * { level 1..4, pct, people, seats, day, few, op } or null. Bands by people for each seat.
 */
export function usualLoad(atoc, hc, crs, depW) {
  const u = atoc === 'LE' ? gaLoad(hc, crs, depW) : atoc === 'SE' ? seLoad(hc, crs, depW) : null;
  if (!u || !u.seats) return null;
  const pct = Math.round((u.people / u.seats) * 100);
  // People for each seat: most seats free, filling up, all seats taken (some standing), many standing
  return { ...u, pct, level: pct >= 130 ? 4 : pct >= 85 ? 3 : pct >= 40 ? 2 : 1, op: atoc === 'LE' ? 'Greater Anglia' : 'Southeastern' };
}
