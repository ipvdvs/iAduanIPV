const cacheName = 'iaduan-ipv-shell-v1';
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
    const scope = new URL(self.registration.scope);
    if (url.pathname !== scope.pathname && url.pathname !== new URL(shell).pathname) return;
    event.respondWith(fetch(request).catch(() => caches.match(shell)));
  } else if (url.href === manifest) {
    event.respondWith(fetch(request).catch(() => caches.match(manifest)));
  }
});
