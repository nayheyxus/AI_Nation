/* AI NATION — Aero Mobile R0 service worker.
 * Caches the app SHELL only (HTML/CSS/JS/icons/art) so the app opens instantly and installs.
 * Never caches anything under /h/, /svc/ or /m/: conversations, approvals, artifacts, identity and every
 * other backend response always go to the network and are never stored on the phone by this worker. */
const SHELL = 'aero-mobile-shell-r0-1';
const FILES = [
  './', 'index.html', 'app.css', 'app.js', 'manifest.webmanifest',
  'icons/icon-192.png', 'icons/icon-512.png', 'icons/maskable-512.png', 'icons/favicon-64.png', 'icons/apple-180.png',
  'art/vale-192.png', 'art/atlas-192.png', 'art/wren-192.png', 'art/scholar-192.png', 'art/forge-192.png', 'art/scout-192.png'
];
const PRIVATE = /^\/(h|svc|m)\//;

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(SHELL).then((c) => c.addAll(FILES)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== SHELL).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const u = new URL(e.request.url);
  if (u.origin !== self.location.origin) return;
  if (e.request.method !== 'GET' || PRIVATE.test(u.pathname)) return; // network only, not touched
  /* shell: network first (so an update shows up), cached copy when offline */
  e.respondWith(
    fetch(e.request).then((r) => {
      if (r.ok && r.type === 'basic') { const copy = r.clone(); caches.open(SHELL).then((c) => c.put(e.request, copy)); }
      return r;
    }).catch(() => caches.match(e.request).then((m) => m || caches.match('index.html')))
  );
});
