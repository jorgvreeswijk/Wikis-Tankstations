// Service worker: app werkt ook met slecht bereik onderweg.
// App-bestanden en stationsdata: eerst uit de cache, op de achtergrond verversen.
// Kaarttegels, routes en adressen: altijd live (niet gecachet).
const VERSION = 'wt-v3';
const SHELL = [
  './', 'index.html', 'css/app.css', 'js/app.js', 'js/geo.js', 'js/data.js', 'js/services.js',
  'vendor/leaflet/leaflet.js', 'vendor/leaflet/leaflet.css', 'manifest.webmanifest',
  'icons/icon.svg', 'icons/icon-192.png', 'data/meta.json',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET') return;
  const sameOrigin = url.origin === self.location.origin;
  const isFont = url.host === 'fonts.googleapis.com' || url.host === 'fonts.gstatic.com';
  if (!sameOrigin && !isFont) return;

  // Meta en app-code: netwerk eerst, zodat updates direct zichtbaar zijn.
  const networkFirst = sameOrigin && (url.pathname.endsWith('/meta.json') || url.pathname.endsWith('.js') ||
    url.pathname.endsWith('.css') || url.pathname.endsWith('/') || url.pathname.endsWith('.html'));

  e.respondWith(
    caches.open(VERSION).then(async (cache) => {
      const key = sameOrigin && url.pathname.includes('/data/tiles/') ? url.origin + url.pathname : e.request;
      const cached = await cache.match(key, { ignoreSearch: sameOrigin && !url.pathname.includes('/data/tiles/') });
      const fetched = fetch(e.request)
        .then((res) => {
          if (res.ok) cache.put(key, res.clone());
          return res;
        })
        .catch(() => cached);
      if (networkFirst) return fetched.then((r) => r || cached);
      return cached || fetched;
    })
  );
});
