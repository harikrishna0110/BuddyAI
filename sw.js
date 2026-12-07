// Buddy service worker: app works offline with the last downloaded data.
const CACHE = 'buddy-v5';
const SHELL = ['./', 'index.html', 'app.js', 'workout.js', 'manifest.webmanifest', 'icon-192.png', 'icon-512.png'];

self.addEventListener('install', (e) => {
  // cache: 'reload' skips the browser's HTTP cache (GitHub Pages lets it keep files for
  // 10 minutes), so a new version never installs with old copies of the app files.
  e.waitUntil(caches.open(CACHE)
    .then((c) => c.addAll(SHELL.map((u) => new Request(u, { cache: 'reload' }))))
    .then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;

  // Data: network first, fall back to the last copy we saw.
  if (url.pathname.endsWith('/data.enc.json')) {
    e.respondWith(
      fetch(e.request, { cache: 'no-store' })
        .then((res) => {
          if (res.ok) {
            const copy = res.clone();
            caches.open(CACHE).then((c) => c.put('data.enc.json', copy));
          }
          return res;
        })
        .catch(() => caches.match('data.enc.json'))
    );
    return;
  }

  // App files: serve from cache instantly, refresh the cache in the background.
  e.respondWith(
    caches.open(CACHE).then((c) =>
      c.match(e.request, { ignoreSearch: true }).then((hit) => {
        // Always check with the server (no-cache), so the next open gets the newest files
        const net = fetch(new Request(url.href, { cache: 'no-cache', credentials: 'same-origin' }))
          .then((res) => { if (res.ok) c.put(e.request, res.clone()); return res; })
          .catch(() => hit);
        return hit || net;
      })
    )
  );
});
