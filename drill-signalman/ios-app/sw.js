// 오프라인 캐시 (현장에서 인터넷 없이 실행). 파일을 바꾸면 VERSION 을 올리세요.
const VERSION = 'signalman-v1.1.0';
const ASSETS = [
  './', './index.html', './markers.html', './styles.css', './manifest.webmanifest',
  './js/app.js', './js/aruco.js', './js/aruco-dict.js', './js/geometry.js', './js/linalg.js',
  './js/guidance.js', './js/correction.js', './js/store.js', './js/plan.js', './js/markers.js',
  './icons/icon-192.png', './icons/icon-512.png', './icons/apple-touch-icon.png',
];
self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(ASSETS)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== VERSION).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET') return;
  // 네트워크 우선(업데이트 반영), 실패하면 캐시
  e.respondWith(
    fetch(e.request).then((r) => {
      if (r.ok && new URL(e.request.url).origin === location.origin) {
        const copy = r.clone();
        caches.open(VERSION).then((c) => c.put(e.request, copy));
      }
      return r;
    }).catch(() => caches.match(e.request, { ignoreSearch: true })),
  );
});
