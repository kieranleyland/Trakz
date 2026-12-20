// Your Trakz profile: saved journeys, favourite and recent searches and settings kept the same on every device
// you link (functions/api/profile). Each setting carries the time it last changed; the newest copy wins.
import { storage } from './util.js';

export const KEYS = ['trakz.trips', 'trakz.favRoutes', 'trakz.recentRoutes', 'trakz.tripAlerts', 'trakz.routeOpts', 'trakz.mode', 'trakz.design', 'trakz.exitInfo', 'trakz.delayRepay'];
const TOKEN = 'trakz.profile';
const STAMPS = 'trakz.profileAt'; // { key: when it last changed here }
const LAST = 'trakz.profileSynced';
let applying = false;
let pushTimer = 0;
let busy = null;
const listeners = new Set();

const token = () => storage.get(TOKEN, null);
const stamps = () => storage.get(STAMPS, {});
const post = async (what, body) => {
  const r = await fetch(`/api/profile/${what}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) { const e = new Error(d.error || `Error ${r.status}`); e.status = r.status; throw e; }
  return d;
};

export const profileOn = () => !!token();
export const lastSynced = () => storage.get(LAST, 0);
/** Called with no arguments whenever another device's changes arrive here. */
export const onProfileChange = (fn) => listeners.add(fn);

// A change here: note when, and send it shortly after
storage.onSet = (k) => {
  if (applying || !KEYS.includes(k) || !token()) return;
  const s = stamps();
  s[k] = Date.now();
  applying = true; storage.set(STAMPS, s); applying = false;
  clearTimeout(pushTimer);
  pushTimer = setTimeout(() => syncNow().catch(() => {}), 1500);
};

function local() {
  const s = stamps();
  const out = {};
  for (const k of KEYS) if (s[k]) out[k] = { v: storage.get(k, null), at: s[k] };
  return out;
}

/** Fetch the profile, take every setting that's newer there, and send the ones that are newer here. */
export function syncNow() {
  if (!token()) return Promise.resolve(false);
  if (busy) return busy;
  busy = (async () => {
    try {
      const { data } = await post('put', { token: token(), data: local() });
      const s = stamps();
      let changed = false;
      applying = true;
      for (const k of KEYS) {
        const e = data?.[k];
        if (e && e.at > (s[k] || 0)) { storage.set(k, e.v); s[k] = e.at; changed = true; }
      }
      storage.set(STAMPS, s);
      storage.set(LAST, Date.now());
      applying = false;
      if (changed) for (const fn of listeners) { try { fn(); } catch { /* keep going */ } }
      return changed;
    } catch (e) {
      applying = false;
      if (e.status === 404 && /no longer exists/.test(e.message)) leaveProfile();
      throw e;
    } finally { busy = null; }
  })();
  return busy;
}

/** Start a profile from what's on this device. */
export async function createProfile() {
  const { token: t } = await post('create', {});
  storage.set(TOKEN, t);
  const now = Date.now();
  const s = {};
  for (const k of KEYS) if (localStorage.getItem(k) !== null) s[k] = now;
  storage.set(STAMPS, s);
  await syncNow();
}

/** A code to type on another device (works once, for 10 minutes). */
export async function linkCode() { return (await post('link', { token: token() })).code; }

/** Join a profile from another device: its journeys and searches are added to the ones here. */
export async function joinProfile(code) {
  const { token: t } = await post('pair', { code });
  const mine = Object.fromEntries(KEYS.map((k) => [k, storage.get(k, null)]));
  storage.set(TOKEN, t);
  storage.set(STAMPS, {});
  await syncNow(); // theirs first
  // ...then what was only here, added to it
  const merged = {
    'trakz.trips': byKey([...(storage.get('trakz.trips', []) || []), ...(mine['trakz.trips'] || [])], (x) => x.key).slice(-20),
    'trakz.favRoutes': byKey([...(storage.get('trakz.favRoutes', []) || []), ...(mine['trakz.favRoutes'] || [])], (r) => `${r.from}|${r.to}|${r.via || ''}`),
    'trakz.recentRoutes': byKey([...(storage.get('trakz.recentRoutes', []) || []), ...(mine['trakz.recentRoutes'] || [])], (r) => `${r.from}|${r.to}|${r.via || ''}`).slice(0, 10),
    'trakz.tripAlerts': { ...(mine['trakz.tripAlerts'] || {}), ...(storage.get('trakz.tripAlerts', {}) || {}) },
  };
  for (const [k, v] of Object.entries(merged)) storage.set(k, v); // stamps and sends
  await syncNow();
  for (const fn of listeners) { try { fn(); } catch { /* keep going */ } }
}
const byKey = (list, key) => { const seen = new Set(); return list.filter((x) => x && !seen.has(key(x)) && seen.add(key(x))); };

/** This device stops syncing (what's here stays). */
export function leaveProfile() {
  storage.set(TOKEN, null);
  storage.set(STAMPS, {});
  storage.set(LAST, 0);
}

/** Delete the profile for every device (each keeps its own copy). */
export async function deleteProfile() {
  const t = token();
  leaveProfile();
  if (t) await post('delete', { token: t }).catch(() => {});
}

// Sync when the app opens, when you come back to it, and every 5 minutes while it's open
if (typeof window !== 'undefined') {
  setTimeout(() => syncNow().catch(() => {}), 1000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) syncNow().catch(() => {}); });
  setInterval(() => { if (!document.hidden) syncNow().catch(() => {}); }, 5 * 60_000);
}
