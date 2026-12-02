// Template de service worker (copié par build-update-kit si besoin).
// Ce fichier est une placeholder ; le vrai sw.js est généré par build-update-kit.cjs.

const CACHE_NAME = 'shopika-v1';

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE_NAME));
});

self.addEventListener('fetch', (event) => {
  event.respondWith(fetch(event.request));
});
