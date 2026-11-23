// Финкалендарь — офлайн-кэш для запуска через сервер (npm start) и для приложения, установленного на ПК.
// Регистрируется только по http(s) и не в Android-оболочке; с диска (file://) приложение работает без него.
// Кэшируются только файлы самого приложения с того же адреса; к другим адресам воркер не обращается.
const CACHE = 'fincalendar-v3';
const FILES = ['./index.html', './manifest.webmanifest', './icons/icon.svg', './icons/icon-maskable.svg'];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(FILES)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('fincalendar-') && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (req.mode === 'navigate') {
    // страница: сначала свежая сборка с сервера, без сервера — копия из кэша
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res && res.ok) { const copy = res.clone(); caches.open(CACHE).then((cache) => cache.put('./index.html', copy)); }
          return res;
        })
        .catch(() => caches.match('./index.html')),
    );
    return;
  }
  event.respondWith(caches.match(req, { ignoreSearch: true }).then((hit) => hit || fetch(req)));
});
