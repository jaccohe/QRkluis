// Service worker: bewaart de app in de cache zodat hij offline werkt.
//
// Elke versie krijgt een eigen, complete cache. Bij installeren worden alle
// bestanden vers van de server gehaald (langs de HTTP-cache heen), zodat er
// nooit een mix van oude en nieuwe bestanden ontstaat. Het versienummer staat
// hier letterlijk, zodat sw.js bij elke release verandert en de browser de
// update ziet. Houd het gelijk aan js/version.js.
const VERSION = '1.13.0';
const CACHE = 'qrkluis-' + VERSION;
const ASSETS = [
  './',
  'index.html',
  'styles.css',
  'manifest.webmanifest',
  'js/version.js',
  'js/app.js',
  'js/db.js',
  'js/qr.js',
  'js/decoder.js',
  'js/unpack.js',
  'js/link.js',
  'js/relay.js',
  'js/nettest.js',
  'vendor/qrcode.js',
  'vendor/jsQR.js',
  'vendor/zxing.min.js',
  'vendor/trystero.js',
  'vendor/secp256k1.js',
  'icons/icon.svg',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'icons/maskable-512.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE)
      .then((cache) => cache.addAll(ASSETS.map((url) => new Request(url, { cache: 'reload' }))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('qrkluis-') && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

// Alleen uit de cache van deze versie serveren; wat daar niet in staat komt van het netwerk.
self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== self.location.origin) return;

  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    if (req.mode === 'navigate') {
      const page = await cache.match('./') || await cache.match('index.html');
      if (page) return page;
    }
    const cached = await cache.match(req, { ignoreSearch: true });
    if (cached) return cached;
    try {
      return await fetch(req);
    } catch (e) {
      return new Response('', { status: 504, statusText: 'Offline' });
    }
  })());
});
