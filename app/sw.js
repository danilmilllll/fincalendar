// Финкалендарь — офлайн-кэш для запуска через сервер (npm start) и для приложения, установленного на ПК.
// Регистрируется только по http(s) и не в Android-оболочке; с диска (file://) приложение работает без него.
// Кэшируются только файлы самого приложения с того же адреса; к другим адресам воркер не обращается.
// v4: прежние копии могли быть подменены другой страницей того же адреса (T-9) — при обновлении они удаляются
const CACHE = 'fincalendar-v4';
const FILES = ['./index.html', './manifest.webmanifest', './icons/icon.svg', './icons/icon-maskable.svg'];
// оболочка приложения — корень папки воркера и index.html; только её ответ становится офлайн-копией страницы
const SCOPE = new URL('./', self.location).pathname;
const isShell = (url) => url.pathname === SCOPE || url.pathname === `${SCOPE}index.html`;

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
    // другие страницы того же адреса (значок, copy.md, примеры выписок) открываются как обычно и в кэш не попадают
    if (!isShell(url)) return;
    // оболочка: сначала свежая сборка с сервера, без сервера — копия из кэша; копия — только HTML-ответ
    event.respondWith(
      fetch(req)
        .then((res) => {
          const type = (res && res.headers.get('content-type')) || '';
          if (res && res.ok && type.startsWith('text/html')) {
            const copy = res.clone();
            event.waitUntil(caches.open(CACHE).then((cache) => cache.put('./index.html', copy)));
          }
          return res;
        })
        .catch(() => caches.match('./index.html')),
    );
    return;
  }
  event.respondWith(caches.match(req, { ignoreSearch: true }).then((hit) => hit || fetch(req)));
});
