// Service worker : l'appli s'ouvre même hors connexion, et les affiches
// déjà vues restent en cache.
const VERSION = 'mymovies-v2.5.0';
const SHELL = [
  '/', '/index.html', '/css/app.css', '/js/app.js', '/js/db.js', '/js/tmdb.js', '/js/config.js', '/js/taste.js', '/js/game.js',
  '/manifest.webmanifest', '/icons/icon.svg', '/icons/icon-192.png', '/icons/apple-touch-icon.png',
];
const IMG_CACHE = 'mymovies-images';
const IMG_MAX = 600;

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== VERSION && k !== IMG_CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET') return;

  // Affiches et photos TMDB : cache d'abord.
  if (url.hostname === 'image.tmdb.org') {
    // Grandes images du jeu « Devine le film » : pas gardées, elles chasseraient les affiches.
    if (url.pathname.includes('/w1280/')) return;
    e.respondWith(cacheFirstImage(e.request));
    return;
  }
  if (url.origin !== location.origin) return;

  // API : toujours le réseau (données fraîches).
  if (url.pathname.startsWith('/api/')) return;

  // Fichiers de l'appli : réseau d'abord, cache si hors ligne.
  e.respondWith(
    fetch(e.request)
      .then((res) => {
        if (res.ok) { const copy = res.clone(); caches.open(VERSION).then((c) => c.put(e.request, copy)); }
        return res;
      })
      .catch(() => caches.match(e.request).then((r) => r || caches.match('/index.html')))
  );
});

async function cacheFirstImage(req) {
  const cache = await caches.open(IMG_CACHE);
  const hit = await cache.match(req);
  if (hit) return hit;
  try {
    const res = await fetch(req);
    if (res.ok || res.type === 'opaque') {
      cache.put(req, res.clone());
      trim(cache);
    }
    return res;
  } catch (err) {
    return new Response('', { status: 504 });
  }
}

async function trim(cache) {
  const keys = await cache.keys();
  if (keys.length > IMG_MAX) for (const k of keys.slice(0, keys.length - IMG_MAX)) await cache.delete(k);
}

// Notifications (nouvel épisode d'une série suivie)
self.addEventListener('push', (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch { d = { body: e.data && e.data.text() }; }
  e.waitUntil(self.registration.showNotification(d.title || 'MyMovies', {
    body: d.body || '', icon: '/icons/icon-192.png', badge: '/icons/icon-192.png', data: { url: d.url || '/' }, tag: 'mymovies-episodes',
  }));
});
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const url = e.notification.data?.url || '/';
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
    for (const c of list) if ('focus' in c) { c.navigate(url).catch(() => {}); return c.focus(); }
    return self.clients.openWindow(url);
  }));
});
