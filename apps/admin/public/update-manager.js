// Kit de mise à jour sans interruption — service worker et fichier de version.
// Ce fichier est copié dans chaque app par scripts/sync-shared.js.

const CACHE_NAME = 'shopika-v1';
const ASSETS = [];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(ASSETS))
  );
});

self.addEventListener('fetch', (event) => {
  event.respondWith(
    caches.match(event.request).then((response) => response || fetch(event.request))
  );
});
