const CACHE_NAME = 'open-knowledge-vault-shell-v12';
const SHELL = [
  '/',
  '/index.html',
  '/styles.css',
  '/core.js',
  '/blossom.js',
  '/app.js',
  '/discovery.js',
  '/nostr-import.js',
  '/catalog.json',
  '/favicon.svg',
  '/brand/okv-mark.svg',
  '/brand/okv-maskable.svg',
  '/manifest.webmanifest',
];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.addAll(SHELL)));
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key))))
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET' || new URL(request.url).origin !== self.location.origin) return;
  const url = new URL(request.url);
  if (url.pathname.startsWith('/api/')) return;
  event.respondWith(
    caches.match(request).then((cached) => cached || fetch(request).then((response) => {
      if (response.ok && response.type === 'basic') {
        const copy = response.clone();
        caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
      }
      return response;
    }).catch(() => {
      if (request.mode === 'navigate') return caches.match('/index.html');
      return new Response('Offline and this resource is not cached.', { status: 503, headers: { 'Content-Type': 'text/plain' } });
    }))
  );
});
