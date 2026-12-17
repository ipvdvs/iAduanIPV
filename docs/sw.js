const cacheName = 'iaduan-ipv-shell-v5';
const prefix = 'iaduan-ipv-shell-';
const shell = new URL('./index.html', self.location).href;
const manifest = new URL('./iaduan.webmanifest', self.location).href;

self.addEventListener('install', event => {
  event.waitUntil(caches.open(cacheName).then(cache => cache.addAll([shell, manifest])));
});
self.addEventListener('activate', event => {
  event.waitUntil(caches.keys()
    .then(names => Promise.all(names.filter(name => name.startsWith(prefix) && name !== cacheName)
      .map(name => caches.delete(name))))
    .then(() => self.clients.claim()));
});
self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET' || !request.url.startsWith(self.registration.scope)) return;
  const url = new URL(request.url);
  if (request.mode === 'navigate') {
    if (url.searchParams.has('state') &&
        (url.searchParams.has('code') || url.searchParams.has('error'))) return;
    const scope = new URL(self.registration.scope);
    if (url.pathname !== scope.pathname && url.pathname !== new URL(shell).pathname) return;
    event.respondWith(fetch(request).then(async response => {
      if (response.ok) {
        const saved = response.clone();
        try {
          const cache = await caches.open(cacheName);
          await cache.put(shell, saved);
        } catch (error) {
          // The online page remains usable when storage is unavailable.
        }
      }
      return response;
    }).catch(() => caches.match(shell)));
  } else if (url.href === manifest) {
    event.respondWith(fetch(request).catch(() => caches.match(manifest)));
  }
});
