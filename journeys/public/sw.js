// Service worker: journey notifications, and a copy of the app on this phone so it (and your saved journeys,
// which are kept on the phone) still open with no signal, e.g. underground. Live data is never stored.
const SHELL = 'shell-v1';
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil((async () => {
  for (const k of await caches.keys()) if (k !== SHELL) await caches.delete(k);
  await self.clients.claim();
})()));
// The page itself, its scripts, styles, icons and the station list: from the network, the copy only when offline
// (not the live map at /map/, which has its own, nor the timetables, track and data files, which are large)
const offlineOk = (u) => u.origin === self.location.origin && (u.pathname === '/data/stations.json'
  || !/^\/(api|map|tt|rail|data)(\/|$)|^\/ws$/.test(u.pathname));
self.addEventListener('fetch', (e) => {
  const r = e.request;
  if (r.method !== 'GET') return;
  const u = new URL(r.url);
  if (!offlineOk(u)) return;
  e.respondWith((async () => {
    const c = await caches.open(SHELL);
    const key = r.mode === 'navigate' ? '/' : r;
    try {
      const res = await fetch(r);
      if (res.ok) c.put(key, res.clone()).catch(() => {});
      return res;
    } catch (err) {
      const hit = await c.match(key, { ignoreSearch: true });
      if (hit) return hit;
      throw err;
    }
  })());
});
// Closed-app notifications: the push carries nothing; fetch what's waiting for this phone and show it
self.addEventListener('push', (e) => {
  e.waitUntil((async () => {
    let messages = [];
    try {
      const sub = await self.registration.pushManager.getSubscription();
      const r = await fetch('/api/push/pending', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ endpoint: sub?.endpoint }) });
      messages = (await r.json()).messages || [];
    } catch { /* show the fallback */ }
    if (!messages.length) messages = [{ id: 'update', title: 'Journey update', body: 'Open your saved journey for the latest times.', trip: null }];
    for (const m of messages) {
      await self.registration.showNotification(m.title, { body: m.body, tag: `${m.trip}|${m.id}`, icon: '/icons/icon-192.png', data: { trip: m.trip } });
    }
  })());
});
// Tapping a notification opens the app at that saved journey
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const key = e.notification.data?.trip || null;
  e.waitUntil((async () => {
    const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const win = all[0];
    if (win) {
      await win.focus();
      win.postMessage({ openTrip: key });
      return;
    }
    await self.clients.openWindow(`/#trips${key ? `?trip=${encodeURIComponent(key)}` : ''}`);
  })());
});
