// Hält die App offline verfügbar. VERSION und FILES schreibt tools/stamp.mjs.
const VERSION = '5a1bd0256a8f';
const FILES = [
  './',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'icons/icon.svg',
  'icons/maskable-512.png',
  'js/github.js',
  'js/merge.js',
  'js/model.js',
  'js/store.js',
  'js/sync.js',
  'js/ui.js',
  'manifest.webmanifest',
  'style.css',
];

const CACHE = `budget-app-${VERSION}`;

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    // Ganz oder gar nicht, und am HTTP-Cache vorbei: So passen alle Dateien zusammen.
    await cache.addAll(FILES.map((f) => new Request(f, { cache: 'reload' })));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) {
      if (key.startsWith('budget-app-') && key !== CACHE) await caches.delete(key);
    }
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET' || !request.url.startsWith(self.registration.scope)) return;
  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const hit = await cache.match(request.mode === 'navigate' ? './' : request, { ignoreSearch: true });
    return hit ?? fetch(request);
  })());
});
