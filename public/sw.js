const C = 'fb-v5';
self.addEventListener('install', (e) => e.waitUntil(caches.open(C).then((c) => c.addAll(['/', '/app.js', '/icon.svg']))));
self.addEventListener('fetch', (e) => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.pathname.startsWith('/api/')) return; // never cache bank data
  e.respondWith(fetch(e.request).catch(() => caches.match(e.request)));
});
