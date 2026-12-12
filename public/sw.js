const CACHE_NAME = 'dev-wiki-v1';

// Ressources statiques mises en cache à l'installation
const STATIC_SHELL = [
  '/',
  '/index.html',
  '/style.css',
  '/fonts.css',
  '/app.js',
  '/manifest.json',
  '/icon.svg',
  '/js/api.js',
  '/js/cards.js',
  '/js/colors.js',
  '/js/labs.js',
  '/js/manage.js',
  '/js/palette.js',
  '/js/prompts.js',
  '/js/tools.js',
];

// Routes jamais mises en cache (auth, exécution, git, export)
const NO_CACHE_PREFIXES = ['/login', '/api/auth/', '/api/scripts/', '/api/git/', '/api/export'];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => cache.addAll(STATIC_SHELL))
      .catch(() => {})
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (NO_CACHE_PREFIXES.some((prefix) => url.pathname.startsWith(prefix))) return;

  // Stratégie réseau d'abord (toujours à jour en ligne, repli cache hors-ligne)
  event.respondWith(
    fetch(request)
      .then((response) => {
        if (response.ok && response.type === 'basic' && !response.redirected) {
          const clone = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(request, clone));
        }
        return response;
      })
      .catch(() => caches.match(request))
  );
});