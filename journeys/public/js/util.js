// Shared helpers: escaping, times, operators, train classes.

export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
export const $ = (sel, root = document) => root.querySelector(sel);

// ATOC operator codes used in the timetable (schedule atoc_code)
export const OPERATORS = {
  AW: 'Transport for Wales', CC: 'c2c', CH: 'Chiltern Railways', CS: 'Caledonian Sleeper', EM: 'East Midlands Railway',
  ES: 'Eurostar', GC: 'Grand Central', GN: 'Great Northern', GR: 'LNER', GW: 'Great Western Railway', GX: 'Gatwick Express',
  HT: 'Hull Trains', HX: 'Heathrow Express', IL: 'Island Line', LD: 'Lumo', LF: 'Lumo', LE: 'Greater Anglia', LM: 'West Midlands Trains',
  LO: 'London Overground', LT: 'London Underground', ME: 'Merseyrail', NT: 'Northern', SE: 'Southeastern', SJ: 'South Yorkshire Supertram',
  SN: 'Southern', SR: 'ScotRail', SW: 'South Western Railway', TL: 'Thameslink', TP: 'TransPennine Express', TW: 'Tyne & Wear Metro',
  VT: 'Avanti West Coast', XC: 'CrossCountry', XR: 'Elizabeth line', ZZ: 'Other operator',
};
export const operatorName = (code) => OPERATORS[code] || code || '';

// Train class (first digit of the headcode) -> label and colour (map colours must be concrete values)
export const CLASSES = {
  1: { label: 'Express passenger', color: '#d6336c' },
  2: { label: 'Stopping passenger', color: '#1c7ed6' },
  9: { label: 'Passenger (class 9)', color: '#7048e8' },
  5: { label: 'Empty stock', color: '#868e96' },
  3: { label: 'Priority / parcels', color: '#e8590c' },
  4: { label: 'Freight (75 mph)', color: '#2b8a3e' },
  6: { label: 'Freight (60 mph)', color: '#5c940d' },
  7: { label: 'Freight (45 mph)', color: '#946c00' },
  8: { label: 'Freight (35 mph)', color: '#7a5230' },
  0: { label: 'Light locomotive', color: '#495057' },
};
// Display order (object keys that look like numbers are always iterated in numeric order)
export const CLASS_ORDER = ['1', '2', '9', '5', '3', '4', '6', '7', '8', '0'];
export const classOf = (descr) => CLASSES[descr?.[0]] ? descr[0] : '?';
export const classColor = (c) => CLASSES[c]?.color || '#495057';
export const classLabel = (c) => CLASSES[c]?.label || 'Other';

// ---- Punctuality colours (trains are coloured by how late they are) ----
export const MINOR_DELAY_MIN = 2; // amber from this many minutes late
export const MAJOR_DELAY_MIN = 10; // red from this many minutes late (and cancelled)
export const PUNCTUALITY = {
  ontime: { label: 'On time', color: '#2f9e44' },
  minor: { label: `${MINOR_DELAY_MIN}–${MAJOR_DELAY_MIN - 1} min late`, color: '#f59f00' },
  major: { label: `${MAJOR_DELAY_MIN}+ min late or cancelled`, color: '#e03131' },
  unknown: { label: 'No live running info', color: '#868e96' },
};
/** 'ontime' | 'minor' | 'major' | 'unknown' from a train's live details */
export function punctualityOf(d) {
  if (!d) return 'unknown';
  if (d.cancelled) return 'major';
  const v = d.variation;
  if (v === null || v === undefined) return 'unknown';
  if (v >= MAJOR_DELAY_MIN) return 'major';
  if (v >= MINOR_DELAY_MIN) return 'minor';
  return 'ontime';
}
export const punctualityColor = (d) => PUNCTUALITY[punctualityOf(d)].color;

// ---- Time ----
// Timetable and TRUST times are UK wall-clock times. We work in "wall ms": UK local time encoded as if UTC,
// so formatting with timeZone 'UTC' shows UK time, independent of the viewer's own time zone.
const offsetFmt = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', timeZoneName: 'shortOffset' });
export function ukOffsetMs(ms = Date.now()) {
  const part = offsetFmt.formatToParts(new Date(ms)).find((p) => p.type === 'timeZoneName')?.value || 'GMT';
  const m = /GMT([+-]\d+)(?::(\d+))?/.exec(part);
  return m ? (Number(m[1]) * 60 + Math.sign(Number(m[1])) * Number(m[2] || 0)) * 60_000 : 0;
}
export const wallNow = () => Date.now() + ukOffsetMs();
export const toWall = (utcMs) => utcMs + ukOffsetMs(utcMs);
export const dateWallMs = (date) => Date.UTC(+date.slice(0, 4), +date.slice(5, 7) - 1, +date.slice(8, 10));
export const wallDate = (wallMs) => new Date(wallMs).toISOString().slice(0, 10);
const pad = (n) => String(n).padStart(2, '0');
export const fmtWall = (wallMs) => {
  if (wallMs === null || wallMs === undefined) return '';
  const d = new Date(wallMs);
  return `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
};
/** Format minutes-after-midnight (may exceed 1440) as HH:MM */
export const fmtMin = (m) => (m === null || m === undefined ? '' : `${pad(Math.floor(m / 60) % 24)}:${pad(Math.floor(m % 60))}`);
/** Real (UTC) timestamp as UK time */
export const fmtUk = (ms, secs = false) =>
  ms ? new Date(ms).toLocaleTimeString('en-GB', { timeZone: 'Europe/London', hour: '2-digit', minute: '2-digit', ...(secs ? { second: '2-digit' } : {}) }) : '';
export const ago = (ms) => {
  const s = Math.max(0, Math.round((Date.now() - ms) / 1000));
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  return `${Math.floor(s / 3600)} h ago`;
};
export function dayLabel(date) {
  const today = wallDate(wallNow());
  const diff = Math.round((dateWallMs(date) - dateWallMs(today)) / 86_400_000);
  if (diff === 0) return 'Today';
  if (diff === -1) return 'Yesterday';
  if (diff === 1) return 'Tomorrow';
  return new Date(dateWallMs(date)).toLocaleDateString('en-GB', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short' });
}

/** Rough distance in km between {la, lo} station and {lat, lon} train-like points. */
export function km(a, b) {
  const lat1 = a.la ?? a.lat, lon1 = a.lo ?? a.lon, lat2 = b.la ?? b.lat, lon2 = b.lo ?? b.lon;
  const x = (lon2 - lon1) * Math.cos(((lat1 + lat2) / 2) * Math.PI / 180);
  return Math.sqrt(x * x + (lat2 - lat1) ** 2) * 111.2;
}
// A headcode-only match (no TRUST link) must be this close to the station / route
export const HEADCODE_MATCH_KM = 60;

export async function getJSON(url) {
  const res = await fetch(url);
  if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status}`), { status: res.status });
  return res.json();
}

export const storage = {
  get(k, d) { try { const v = localStorage.getItem(k); return v === null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* unavailable */ } storage.onSet?.(k); },
  onSet: null, // profile sync listens here
};

/**
 * Opens or closes a panel smoothly: from height `from` (or none) to its own, or down to `to`, then done().
 * At once where it can't be seen (the app draws and moves its own), or when the device asks for less motion.
 */
export function slide(el, open, { from = 0, done = () => {} } = {}) {
  const h = el?.getBoundingClientRect().height || 0;
  if (!h || !el.animate || window.TrakzNative?.nativeTabs || motion() !== 'full') { done(); return; }
  const cs = getComputedStyle(el);
  const shut = from ? { height: `${from}px` } : { height: '0px', paddingTop: '0px', paddingBottom: '0px', opacity: 0 };
  const full = from ? { height: `${h}px` } : { height: `${h}px`, paddingTop: cs.paddingTop, paddingBottom: cs.paddingBottom, opacity: 1 };
  for (const k of [shut, full]) { k.overflow = 'hidden'; k.boxSizing = 'border-box'; }
  const a = el.animate(open ? [shut, full] : [full, shut], { duration: 260, easing: 'cubic-bezier(.2, 0, 0, 1)', fill: open ? 'none' : 'forwards' });
  a.onfinish = () => { done(); a.cancel(); };
  a.oncancel = null;
}
/** Every "show more" banner (<details>) opens and closes the same way. */
export function slideDetails() {
  document.addEventListener('click', (e) => {
    const s = e.target.closest?.('summary');
    const d = s?.parentElement;
    if (d?.tagName !== 'DETAILS' || e.defaultPrevented) return;
    e.preventDefault();
    if (d.dataset.moving) return;
    d.dataset.moving = '1';
    const min = s.getBoundingClientRect().height;
    const end = () => { delete d.dataset.moving; delete d.dataset.closing; };
    if (!d.open) { d.open = true; slide(d, true, { from: min, done: end }); }
    else { d.dataset.closing = '1'; slide(d, false, { from: min, done: () => { d.open = false; end(); } }); }
  });
}

/**
 * How much moves: 'full'; 'less' (gentle fades: the device asks for less motion); 'off'. Settings > Animations
 * can say otherwise than the device.
 */
export function motion() {
  const v = storage.get('trakz.motion', 'auto');
  if (v === 'on') return 'full';
  if (v === 'off') return 'off';
  return matchMedia('(prefers-reduced-motion: reduce)').matches ? 'less' : 'full';
}
export const setMotion = () => { document.documentElement.dataset.motion = motion(); };
if (typeof matchMedia === 'function' && typeof document !== 'undefined') {
  setMotion();
  matchMedia('(prefers-reduced-motion: reduce)').addEventListener?.('change', setMotion);
}

/**
 * A page's parts rise into place when it opens (mint.css, `body.go`). `key` names what's showing: the same page drawn
 * again doesn't move, and one redrawn while it settles (an update arriving) carries on from where it was (--el).
 * Not in the app, which has its own.
 */
let shown = null;
let shownAt = 0;
let goTimer = 0;
const GO_MS = 1300;
export function enterPage(key) {
  if (window.TrakzNative?.nativeTabs) return;
  const b = document.body;
  const t = performance.now();
  if (key !== shown) { shown = key; shownAt = t; }
  const el = t - shownAt;
  clearTimeout(goTimer);
  const go = el < GO_MS;
  b.classList.toggle('go', go);
  if (!go) return;
  b.style.setProperty('--el', `${Math.round(el)}ms`);
  goTimer = setTimeout(() => b.classList.remove('go'), GO_MS - el);
}

/** The menu's highlight slides from the page you were on to the one you've opened. */
export function slideMark(from, to) {
  if (!from || !to || from === to || !to.animate || motion() !== 'full') return;
  const a = from.getBoundingClientRect(), b = to.getBoundingClientRect();
  if (!a.width || !b.width) return;
  to.animate([{ left: `${a.left - b.left}px`, right: `${b.right - a.right}px` }, { left: '0px', right: '0px' }],
    { duration: 420, easing: 'cubic-bezier(.3, 1.15, .4, 1)', pseudoElement: '::before' });
}
