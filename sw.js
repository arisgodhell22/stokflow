/* StokFlow Service Worker — app shell 100% offline */
const CACHE_NAME = 'stokflow-shell-v1.0.0-11';

const APP_SHELL = [
  './',
  './index.html',
  './manifest.webmanifest',
  './assets/css/styles.css',
  './assets/js/app.js',
  './assets/js/views.js',
  './assets/js/store.js',
  './assets/js/barcode.js',
  './assets/js/sync.js',
  './assets/js/vendor/zxing.min.js',
  './assets/js/utils.js',
  './assets/js/icons.js',
  './assets/fonts/plus-jakarta-sans-latin.woff2',
  './assets/icons/favicon.svg',
  './assets/icons/icon-192.png',
  './assets/icons/icon-512.png',
  './assets/icons/icon-maskable-512.png',
  './assets/icons/apple-touch-icon.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => cache.addAll(APP_SHELL))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key)),
      ))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  // Navigasi: coba jaringan dulu agar pembaruan cepat sampai; jika offline pakai app shell.
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response && response.ok) {
            const copy = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put('./index.html', copy)).catch(() => {});
          }
          return response;
        })
        .catch(async () => {
          const cache = await caches.open(CACHE_NAME);
          return (await cache.match('./index.html'))
            || (await cache.match('./'))
            || new Response(
              '<!doctype html><html lang="id"><meta charset="utf-8"><title>StokFlow Offline</title><body style="font-family:system-ui;padding:40px;text-align:center"><h2>StokFlow sedang offline</h2><p>Buka aplikasi sekali saat terhubung ke internet agar tersimpan di perangkat.</p></body></html>',
              { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8' } },
            );
        }),
    );
    return;
  }

  // Aset statis: sajikan dari cache (cepat & offline), perbarui di latar belakang bila online.
  event.respondWith(
    caches.open(CACHE_NAME).then(async (cache) => {
      const cached = await cache.match(request, { ignoreSearch: false });
      const networkUpdate = fetch(request)
        .then((response) => {
          if (response && response.ok && response.type === 'basic') {
            cache.put(request, response.clone()).catch(() => {});
          }
          return response;
        })
        .catch(() => null);

      if (cached) return cached;
      const fresh = await networkUpdate;
      if (fresh) return fresh;
      return new Response('', { status: 504, statusText: 'Offline' });
    }),
  );
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') self.skipWaiting();
});
