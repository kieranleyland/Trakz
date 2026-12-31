// Service worker: makes Trakz installable and lets the app shell open instantly / offline.
// Live data (/api, /ws) and map tiles always go to the network.
const CACHE = 'trakz-shell-v39';
const SHELL = ['/', '/index.html', '/style.css', '/js/app.js', '/js/util.js', '/js/state.js', '/js/map.js', '/js/maplabel.js', '/js/live.js',
  '/js/search.js', '/js/board.js', '/js/train.js', '/js/timetable.js', '/js/rail.js', '/js/ldb.js', '/js/route.js', '/js/plan.js', '/js/tube.js', '/js/tfl.js', '/tube/network.json', '/config.js', '/manifest.webmanifest', '/favicon.svg',
  '/icons/icon-192.png', '/vendor/mapbox-gl/mapbox-gl.css', '/vendor/mapbox-gl/mapbox-gl.js'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  if (url.pathname.startsWith('/api/') || url.pathname === '/ws' || url.pathname.startsWith('/data/') || url.pathname.startsWith('/tt/') || url.pathname.startsWith('/rail/')) return;
  // Network first so deploys show up immediately; fall back to cache when offline.
  e.respondWith(
    fetch(e.request)
      .then((res) => {
        if (res.ok) {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(e.request, copy));
        }
        return res;
      })
      .catch(() => caches.match(e.request).then((r) => r || caches.match('/'))),
  );
});
