/* global self, caches */
const CACHE = 'visioball-' + __BUILD_HASH__;
const FILES = __PRECACHE_FILES__;
const FILE_PATHS = new Map(FILES.map((file) => [decodeURIComponent(file), file]));

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(FILES)));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(caches.keys().then((keys) => Promise.all(
    keys.filter((key) => key.startsWith('visioball-') && key !== CACHE)
      .map((key) => caches.delete(key))
  )));
});

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return;

  let path = decodeURIComponent(url.pathname);
  if (event.request.mode === 'navigate') {
    if (path === '/') path = '/index.html';
    else if (!path.endsWith('.html')) path = path.replace(/\/$/, '') + '.html';
  }
  const cachedPath = FILE_PATHS.get(path);
  if (!cachedPath) return;
  event.respondWith(caches.open(CACHE).then((cache) => cache.match(cachedPath)).then((response) => {
    if (response) return response;
    return fetch(event.request);
  }));
});
