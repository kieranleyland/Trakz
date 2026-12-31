// Journey alerts, shared by the app (while it's open) and the push server (when it's closed): where a saved
// journey stands with the live times, and what to tell you about it. No DOM here.
import { fmtWall, operatorName } from './util.js';
/** The train as the notification names it: operator and headcode ("East Midlands Railway 1F35"). */
const svc = (d) => [operatorName(d.atoc), d.hc].filter(Boolean).join(' ');
import { shortReason } from './ldb.js';

export const hm = (s) => (/^\d\d:\d\d$/.test(s || '') ? Number(s.slice(0, 2)) * 60 + Number(s.slice(3)) : null);
export const diffMin = (a, b) => ((b - a + 2160) % 1440) - 720;
const MIN = 60_000;
const H = 3_600_000;

/** Live tracking runs from 2 h before leaving until 30 min after arriving. */
export const inLiveWindow = (t, now) => now >= t.depW - 2 * H && now <= t.arrW + 30 * MIN;

function entry(st, et, at, x, extra) {
  const s = hm(st);
  if (x || et === 'Cancelled' || at === 'Cancelled') return { x: true, ...extra };
  if (at && s !== null) {
    const a = at === 'On time' ? s : hm(at);
    if (a !== null) return { late: diffMin(s, a), done: true, ...extra };
  }
  if (et === 'Delayed') return { delayed: true, ...extra };
  if (et === 'On time') return { late: 0, ...extra };
  const e = hm(et);
  if (e !== null && s !== null) return { late: diffMin(s, e), ...extra };
  return null;
}
const gone = (s) => (s.cp || []).some((r) => r[4] && r[4] !== 'Cancelled');
export const departureEntry = (s) => s && entry(s.std, s.etd, s.atd || (gone(s) && /\d/.test(s.etd || '') ? s.etd : null), s.x, { plat: s.plat, reason: shortReason(s.r), len: s.n || null });

/** A leg's live record from its departure station's board: { e, arrLate, s } or null. */
export function liveFromBoard(services, l) {
  const want = Math.round((l.dep.depW % 86_400_000) / MIN);
  const s = (services || []).find((x) => hm(x.std) === want && ((x.dc || []).includes(l.to) || (x.cp || []).some((p) => p[0] === l.to)));
  if (!s) return null;
  const cp = (s.cp || []).find((p) => p[0] === l.to);
  let arrLate = null;
  if (cp) {
    const [, , st, et, at, x] = cp;
    const t = at && at !== 'On time' ? hm(at) : et && et !== 'On time' ? hm(et) : (at === 'On time' || et === 'On time') ? hm(st) : null;
    if (x) arrLate = 'x';
    else if (t !== null && hm(st) !== null) arrLate = diffMin(hm(st), t);
  }
  return { e: departureEntry(s), arrLate, s };
}

/**
 * Notices about one train from Darwin: toilets out of use (where the operator sends coach-by-coach data, with
 * each toilet's status) and the operator's own notices for that train. [{ id, text }]
 */
export function trainNotices(s) {
  if (!s) return [];
  const out = [];
  const loos = (s.fm || []).filter((c) => /^(standard|accessible)$/i.test(c[3] || '') && /^(inservice|notinservice)$/i.test(c[4] || ''));
  const off = loos.filter((c) => /^notinservice$/i.test(c[4]));
  const acc = loos.filter((c) => /^accessible$/i.test(c[3]));
  if (loos.length && off.length === loos.length) out.push({ id: 'wc', text: 'No toilets in use on this train' });
  else if (off.length) out.push({ id: 'wc', text: 'Reduced toilet facilities' });
  if (acc.length && acc.every((c) => /^notinservice$/i.test(c[4])) && off.length < loos.length) out.push({ id: 'wca', text: 'Accessible toilet out of use' });
  for (const t of s.aa || []) {
    let h = 0;
    for (const ch of t) h = (h * 31 + ch.charCodeAt(0)) | 0;
    out.push({ id: `aa${(h >>> 0).toString(36)}`, text: t });
  }
  return out;
}

/** A leg's status from its live record (same shape the app uses). */
export function legStatus(l, rec) {
  if (l.kind === 'tube') return { known: false, x: false, depX: false, arrX: false, delayed: false, dep: null, arr: null, plat: '', platChanged: false, reason: '', done: false, tube: true };
  const e = rec?.e;
  return {
    known: !!e,
    x: !!e?.x || rec?.arrLate === 'x',
    depX: !!e?.x,
    arrX: rec?.arrLate === 'x',
    delayed: !!e?.delayed,
    dep: e ? (e.late ?? 0) : null,
    arr: typeof rec?.arrLate === 'number' ? rec.arrLate : null,
    plat: e?.plat || l.dep.plat || '',
    platChanged: !!(e?.plat && l.dep.plat && e.plat !== l.dep.plat),
    reason: e?.reason || '',
    done: !!e?.done,
    notices: trainNotices(rec?.s),
  };
}

/**
 * Where a journey stands: expected times of each leg (only from live data: with no live time a leg keeps its
 * timetable time), changes that can no longer be made or are at risk, and which step you're on now.
 */
export function tripState(j, lives, now, minChangeMs) { // minChangeMs: ms, or crs -> ms
  const expDep = (k) => { const l = j.legs[k]; return l.kind === 'tube' ? l.depW : l.dep.depW + (lives[k].dep ?? 0) * MIN; };
  const expArr = (k) => { const l = j.legs[k]; return l.kind === 'tube' ? l.arrW : l.arr.arrW + (typeof lives[k].arr === 'number' ? lives[k].arr : 0) * MIN; };
  const missed = new Set();
  const risk = new Set();
  for (let k = 1; k < j.legs.length; k++) {
    if (j.legs[k].kind === 'tube' || j.legs[k].stay) continue; // stay on board where the train divides or joins
    let a = k - 1;
    let walk = 0;
    if (j.legs[a].kind === 'tube') { walk = j.legs[a].arrW - j.legs[a].depW; a -= 1; }
    if (a < 0 || j.legs[a].kind === 'tube') continue;
    const slack = expDep(k) - (expArr(a) + walk);
    if (slack < 0) missed.add(k); else if (slack < (typeof minChangeMs === 'function' ? minChangeMs(j.legs[a].to) : minChangeMs)) risk.add(k);
  }
  let step = 'end';
  for (let k = 0; k < j.legs.length; k++) {
    if (now < expDep(k)) { step = k > 0 && j.legs[k - 1].kind !== 'tube' && j.legs[k].kind !== 'tube' ? `w${k - 1}` : `${k}`; break; }
    if (now < expArr(k)) { step = `${k}`; break; }
  }
  const problem = j.legs.findIndex((l, k) => lives[k].x || missed.has(k));
  return { lives, missed, risk, step, expDep, expArr, broken: problem >= 0, problem, onTrack: problem < 0 && !risk.size };
}

const shortLine = (n) => n.replace(/ line$/, '').replace('Docklands Light Railway', 'DLR').replace('Hammersmith & City', 'H&C').replace('Waterloo & City', 'W&C');

/** Where to Alight in a notification, worded as its card: "Where to Alight: Front, doors open on the left", or only what's known. */
export function alightText(side, part) {
  const d = side ? `doors open on the ${side}` : '';
  if (!part) return d && d[0].toUpperCase() + d.slice(1);
  return `Where to Alight: ${part[0].toUpperCase()}${part.slice(1)}${d && `, ${d}`}`;
}

/**
 * What to tell you now: [[id, value, title, body], ...]. Send each when its value differs from the last one
 * sent for that id (so a delay is told again only when it changes by 5 min, a platform when it changes).
 */
export function tripEvents(j, st, now, name) {
  const out = [];
  const say = (id, value, title, body) => out.push([id, value, title, body]);
  // Worded like DB Navigator: the train and what happened as the headline, then the new time against the old
  const DAY = 86_400_000;
  const when = (t) => { const d = Math.floor(t / DAY) - Math.floor(now / DAY); return d === 0 ? 'today' : d === 1 ? 'tomorrow' : ''; };
  const at = (t) => `${when(t) ? `${when(t)} ` : ''}at ${fmtWall(t)}`;
  const plat = (k) => st.lives[k].plat;
  const fromP = (p) => (p ? ` from platform ${p}` : '');
  const onP = (p) => (p ? ` on platform ${p}` : '');
  const T = (l) => `${svc(l.dep)} to ${l.dep.dest}`;
  const why = (lv) => (lv.reason ? ` Reason: ${lv.reason.charAt(0).toLowerCase()}${lv.reason.slice(1)}.` : '');
  const first = j.legs.find((l) => l.kind !== 'tube') || j.legs[0];
  const yours = `For your journey from ${name(j.legs[0].from)} to ${name(j.legs.at(-1).to)} at ${fmtWall(first.dep?.depW ?? j.depW)}`;
  const nextText = (n) => {
    const x = j.legs[n];
    if (!x) return '';
    if (x.kind === 'tube') {
      const lines = (x.t?.steps || []).filter((y) => y.kind === 'tube').map((y) => shortLine(y.name)).join(', ');
      return `Then ${x.t?.walk ? 'walk' : lines || 'across town'} to ${name(x.to)}.`;
    }
    return `Next: ${T(x)} at ${fmtWall(st.expDep(n))}${fromP(plat(n))}`;
  };
  j.legs.forEach((l, k) => {
    if (l.kind === 'tube') return;
    const lv = st.lives[k];
    if (lv.depX) say(`x${k}`, 1, 'Trip is not possible', `${yours}, the ${fmtWall(l.dep.depW)} ${T(l)} won't stop at ${name(l.from)} ${when(l.dep.depW) || ''}.${why(lv)}`.replace(' .', '.'));
    if (lv.arrX) say(`ax${k}`, 1, 'Trip is not possible', `${yours}, the ${fmtWall(l.dep.depW)} ${T(l)} won't stop at ${name(l.to)} ${when(l.arr.arrW) || ''}.${why(lv)}`.replace(' .', '.'));
    if (!lv.x && now < st.expArr(k)) for (const n of lv.notices || []) say(`n${k}${n.id}`, n.text, `${svc(l.dep)}: ${n.text}`, `${fmtWall(l.dep.depW)} ${T(l)}.`);
    if (lv.x) return;
    // Arrival delays once the train is on its way (before then the departure delay says it)
    if (now > st.expDep(k) && now < st.expArr(k) && (lv.arr ?? 0) >= 5) say(`a${k}`, Math.floor(lv.arr / 5), `${svc(l.dep)}: arrival is delayed by ${lv.arr} min.`, `Arrival ${at(st.expArr(k))} instead of ${fmtWall(l.arr.arrW)} in ${name(l.to)}.${why(lv)}`);
    if (now > st.expDep(k)) return;
    if ((lv.dep ?? 0) >= 5) say(`d${k}`, Math.floor(lv.dep / 5), `${svc(l.dep)}: departure is delayed by ${lv.dep} min.`, `Departure ${at(st.expDep(k))} instead of ${fmtWall(l.dep.depW)} from ${name(l.from)}.${why(lv)}`);
    if (lv.platChanged) say(`p${k}`, lv.plat, 'Your platform has changed', `${yours}, the ${T(l)} leaves ${name(l.from)} ${when(st.expDep(k)) || ''} from platform ${lv.plat} (instead of ${l.dep.plat}).`.replace(' from platform', ' from platform').replace('  ', ' '));
    if (st.missed.has(k)) say(`m${k}`, 1, "Your connection can't be made", `${yours}, the ${T(l)} leaves ${name(l.from)} at ${fmtWall(st.expDep(k))}, before you arrive at ${fmtWall(st.expArr(k - 1))}. Look for an alternative.`);
    else if (st.risk.has(k)) say(`r${k}`, 1, 'Your connection is at risk', `Only ${Math.max(0, Math.round((st.expDep(k) - st.expArr(k - 1)) / MIN))} min to change at ${name(l.from)} for the ${fmtWall(st.expDep(k))} ${T(l)}${fromP(plat(k))}.`);
    if (k === 0 && now >= st.expDep(0) - 10 * MIN) say('go', 1, `${T(l)}: departure in ${Math.max(0, Math.round((st.expDep(0) - now) / MIN))} min.`, `Departure ${at(st.expDep(0))} from ${name(l.from)}${plat(0) ? `, platform ${plat(0)}` : ''}.`);
  });
  j.legs.forEach((l, k) => {
    if (l.kind === 'tube' || st.lives[k].x) return;
    const last = k === j.legs.length - 1;
    if (now >= st.expArr(k) - 5 * MIN && now < st.expArr(k)) {
      const arr = `Arrival at ${fmtWall(st.expArr(k))}${onP(l.arr.plat)}.${l.alight ? ` ${l.alight}.` : ''}`;
      const nx = j.legs[k + 1];
      const gap = nx && nx.kind !== 'tube' ? `, ${Math.max(0, Math.round((st.expDep(k + 1) - st.expArr(k)) / MIN))} min to change.` : '';
      say(`c${k}`, 1, last ? `${svc(l.dep)}: arriving at ${name(l.to)}` : `Change at ${name(l.to)}`, last ? arr : `${arr} ${nextText(k + 1)}${gap}`);
    }
  });
  // The whole plan, kept on the lock screen from 10 min before the first train to arrival (replaced as times or
  // platforms change), so the changes and platforms are there with no signal underground
  if (!st.broken && now >= st.expDep(0) - 10 * MIN && now < st.expArr(j.legs.length - 1)) {
    const lines = [];
    j.legs.forEach((l, k) => {
      if (l.kind === 'tube') { lines.push(nextText(k).replace(/^Then /, '').replace(/\.$/, '')); return; }
      const at = k === 0 ? name(l.from) : `Change at ${name(l.from)}`;
      lines.push(`${fmtWall(st.expDep(k))} ${at}${plat(k) ? `, Pl. ${plat(k)}` : ''}: ${svc(l.dep)} to ${l.dep.dest}`);
    });
    const last = j.legs.at(-1);
    lines.push(`${fmtWall(st.expArr(j.legs.length - 1))} Arrive ${name(last.to)}`);
    const body = lines.map((x) => x.charAt(0).toUpperCase() + x.slice(1)).join('\n');
    say('plan', body, `Your journey to ${name(last.to)}`, body);
  }
  return out;
}
