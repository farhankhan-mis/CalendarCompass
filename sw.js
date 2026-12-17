// Bump the version whenever a cached file changes in a way that must not mix with old copies.
const CACHE = 'canvas-compass-v28';
const ASSETS = [
  './', './index.html', './privacy.html', './styles.css', './app.js', './planner.js', './ics-parser.js',
  './config.js', './supabase-client.js', './sync-core.js', './sync-ui.js', './password-check.js', './insights.js', './reminders.js', './compass.js', './quickadd.js', './life-import.js', './guide.js', './backup.js', './colors.js',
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
    // Pages are stored without their query string, so "/?x=1" and "/" share one copy
    // while each page (the app, the privacy page) keeps its own.
    const page = request.mode === 'navigate';
    const key = page ? request.url.split('#')[0].split('?')[0] : request;
    const cached = await cache.match(key);
    const refresh = fetch(request).then(response => {
      if (response.ok && !response.redirected) cache.put(key, response.clone());
      return response;
    });
    if (!cached) return refresh;
    event.waitUntil(refresh.catch(() => {}));
    return cached;
  }));
});
