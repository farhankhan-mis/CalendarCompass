// Bump the version whenever a cached file changes in a way that must not mix with old copies.
const CACHE = 'canvas-compass-v3';
const ASSETS = [
  './', './index.html', './styles.css', './app.js', './planner.js', './ics-parser.js',
  './config.js', './supabase-client.js', './sync-core.js', './sync-ui.js',
  './manifest.webmanifest', './icon.svg',
  './icons/icon-192.png', './icons/icon-512.png', './icons/icon-maskable-512.png', './icons/apple-touch-icon.png'
];

self.addEventListener('install', event => event.waitUntil(
  caches.open(CACHE).then(cache => cache.addAll(ASSETS)).then(() => self.skipWaiting())
));
self.addEventListener('activate', event => event.waitUntil(
  caches.keys()
    .then(keys => Promise.all(keys.filter(key => key !== CACHE).map(key => caches.delete(key))))
    .then(() => self.clients.claim())
));

// Same-origin GETs only: answer from the cache at once (so the app opens offline and fast)
// and refresh the cached copy in the background, so new code arrives on the next launch.
// Everything else, including API calls to a sync backend, goes straight to the network.
self.addEventListener('fetch', event => {
  const { request } = event;
  if (request.method !== 'GET' || new URL(request.url).origin !== self.location.origin) return;
  event.respondWith(caches.open(CACHE).then(async cache => {
    const cached = await cache.match(request, { ignoreSearch: request.mode === 'navigate' });
    const refresh = fetch(request).then(response => {
      if (response.ok) cache.put(request.mode === 'navigate' ? './' : request, response.clone());
      return response;
    });
    if (!cached) return refresh;
    event.waitUntil(refresh.catch(() => {}));
    return cached;
  }));
});
