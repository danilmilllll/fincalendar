// =====================================================================
// Финкалендарь — связь веб-части с Android-оболочкой (docs/tech/contracts.md, раздел 5).
//
// В оболочке страница открывается с https://appassets.androidplatform.net/index.html, а оболочка
// добавляет объект window.FinNative: platform(), version(), openBankApps(). Когда клиент делится
// файлом выписки с Финкалендарём, оболочка вызывает window.FinApp.onSharedFile({ id, name, mime, size });
// веб-часть один раз забирает байты по адресу оболочки /__shared__/<id>, после чего оболочка удаляет файл.
// На ПК и в браузере FinNative нет: функции сообщают об этом, интерфейс показывает инструкцию,
// загрузку файла и «Попробовать на примере». Здесь же — где открыта страница (platform, isLocalPage) и какие
// параметры адреса действуют (launchParams): проверочные — только с диска и с локального адреса.
//
// Правила модуля: без побочных эффектов при загрузке (мост ставит installBridge()), без хранения файлов
// и их имён, без журналирования содержимого. Окружение (window, fetch) передаётся параметрами —
// модуль проверяется в Node без браузера (app/test/bridge.test.mjs).
// =====================================================================

/** Адрес, с которого оболочка отдаёт страницу и общие файлы (разрешения INTERNET у приложения нет). */
export const SHELL_ORIGIN = 'https://appassets.androidplatform.net';
/** Префикс одноразовой выдачи файла, которым поделились. */
export const SHARED_PATH = '/__shared__/';
/** Что принимает поле выбора файла (оболочка реализует onShowFileChooser). */
export const FILE_ACCEPT = '.pdf,.csv,application/pdf,text/csv';
/** Предел размера файла выписки на стороне моста; разбор выписки проверяет свой предел отдельно. */
export const MAX_FILE_BYTES = 20 * 1024 * 1024;
/** Сколько файлов держать в очереди, пока интерфейс не подписался на них. */
export const MAX_PENDING = 3;

const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const EXT_MIME = Object.freeze({ pdf: 'application/pdf', csv: 'text/csv', txt: 'text/plain' });

/** Ошибка моста с кодом для интерфейса: bad_meta, too_large, fetch_failed, empty, no_shell. */
export class BridgeError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'BridgeError';
    this.code = code;
  }
}

/** Объект оболочки или null: ровно те методы, что описаны в контракте. */
export function nativeApi(win = globalThis) {
  const n = win && win.FinNative;
  if (!n || typeof n !== 'object' && typeof n !== 'function') return null;
  return typeof n.platform === 'function' ? n : null;
}

/** Есть ли Android-оболочка. */
export const hasNative = (win = globalThis) => nativeApi(win) !== null;

/** Где работает приложение: 'android' — в оболочке, 'pwa' — установлено на ПК, 'web' — вкладка браузера. */
export function platform(win = globalThis) {
  const n = nativeApi(win);
  if (n) {
    try { return String(n.platform() || 'android'); } catch (e) { return 'android'; }
  }
  try {
    if (win.matchMedia && win.matchMedia('(display-mode: standalone)').matches) return 'pwa';
  } catch (e) { /* matchMedia недоступен — обычная вкладка */ }
  return 'web';
}

/** Адреса этого компьютера: на них работают сценарии проверки, CI и «npm start». */
const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);

/** Страница открыта с диска (file:) или с локального адреса этого компьютера. */
export function isLocalPage(loc = globalThis.location) {
  if (!loc) return false;
  if (loc.protocol === 'file:') return true;
  return (loc.protocol === 'http:' || loc.protocol === 'https:') && LOCAL_HOSTS.has(String(loc.hostname || '').toLowerCase());
}

/**
 * Параметры адреса. Проверочные — ?today=ГГГГ-ММ-ДД, ?api=fail, ?debug=1, ?offers=v1 — действуют только на странице
 * с диска или с локального адреса (isLocalPage), где их используют сценарии проверки и CI; в Android-оболочке
 * (https://appassets.androidplatform.net) и на любом другом адресе они не действуют. ?hints=0 — сессия
 * юзабилити-теста: только скрывает подсказки и данных не меняет, поэтому действует везде.
 */
export function launchParams(loc = globalThis.location) {
  let q;
  try { q = new URLSearchParams(loc && typeof loc.search === 'string' ? loc.search : ''); } catch (e) { q = new URLSearchParams(''); }
  const local = isLocalPage(loc);
  const today = local ? q.get('today') : null;
  return Object.freeze({
    local,
    today: today && /^\d{4}-\d{2}-\d{2}$/.test(today) ? today : null,
    failApi: local && q.get('api') === 'fail',
    debug: local && q.get('debug') === '1',
    offersV1: local && q.get('offers') === 'v1',
    noHints: q.get('hints') === '0',
  });
}

/** Версия приложения из оболочки или null вне Android. */
export function appVersion(win = globalThis) {
  const n = nativeApi(win);
  if (!n || typeof n.version !== 'function') return null;
  try { return String(n.version()); } catch (e) { return null; }
}

/**
 * «Запросить выписку»: на Android открывает системный выбор приложения банка (Intent chooser,
 * MAIN/LAUNCHER); Финкалендарь не читает список установленных приложений. Возвращает true, если
 * выбор открыт; false — оболочки нет, интерфейс показывает инструкцию и загрузку файла.
 */
export function openBankApps(win = globalThis) {
  const n = nativeApi(win);
  if (!n || typeof n.openBankApps !== 'function') return false;
  try { return n.openBankApps() !== false; } catch (e) { return false; }
}

/** Адрес одноразовой выдачи файла; id проверяется, чтобы нельзя было подставить чужой путь. */
export function sharedFileUrl(id) {
  if (typeof id !== 'string' || !ID_RE.test(id)) throw new BridgeError('bad_meta', 'Некорректный идентификатор файла');
  return SHELL_ORIGIN + SHARED_PATH + id;
}

/** Имя файла без пути и служебных символов, не длиннее 120 знаков (только для показа клиенту). */
export function safeFileName(name) {
  const base = String(name == null ? '' : name).split(/[\\/]/).pop();
  const clean = base.replace(/[\u0000-\u001f\u007f<>:"|?*]+/g, ' ').replace(/\s+/g, ' ').trim();
  return clean.slice(0, 120) || 'выписка';
}

/** Тип файла: из MIME оболочки, а если он общий (octet-stream, пустой) — по расширению имени. */
export function fileMime(mime, name) {
  const m = String(mime || '').toLowerCase().split(';')[0].trim();
  if (m && m !== 'application/octet-stream' && m !== '*/*') return m;
  const ext = String(name || '').toLowerCase().split('.').pop();
  return EXT_MIME[ext] || 'application/octet-stream';
}

/** Проверенные метаданные файла от оболочки: { id, name, mime, size }. */
export function normalizeSharedMeta(meta) {
  if (!meta || typeof meta !== 'object') throw new BridgeError('bad_meta', 'Нет данных о файле');
  const id = String(meta.id == null ? '' : meta.id);
  sharedFileUrl(id); // проверка формата id
  const size = Number(meta.size);
  if (Number.isFinite(size) && size > MAX_FILE_BYTES) throw new BridgeError('too_large', 'Файл больше 20 МБ');
  const name = safeFileName(meta.name);
  return { id, name, mime: fileMime(meta.mime, name), size: Number.isFinite(size) && size >= 0 ? size : null };
}

/**
 * Забирает байты файла, которым поделились, одним запросом к оболочке.
 * Возвращает { bytes: Uint8Array, name, mime, size, source: 'share' } — вход для importStatement().
 */
export async function fetchSharedFile(meta, { fetchFn = globalThis.fetch, maxBytes = MAX_FILE_BYTES } = {}) {
  const m = normalizeSharedMeta(meta);
  if (typeof fetchFn !== 'function') throw new BridgeError('no_shell', 'Нет связи с оболочкой');
  let res;
  try {
    res = await fetchFn(sharedFileUrl(m.id), { method: 'GET', cache: 'no-store', credentials: 'omit' });
  } catch (e) {
    throw new BridgeError('fetch_failed', 'Не удалось получить файл');
  }
  if (!res || !res.ok) throw new BridgeError('fetch_failed', 'Не удалось получить файл');
  const buf = await res.arrayBuffer();
  if (buf.byteLength > maxBytes) throw new BridgeError('too_large', 'Файл больше 20 МБ');
  if (buf.byteLength === 0) throw new BridgeError('empty', 'Файл пустой');
  const headerMime = res.headers && typeof res.headers.get === 'function' ? res.headers.get('content-type') : null;
  const mime = m.mime !== 'application/octet-stream' ? m.mime : fileMime(headerMime, m.name);
  return { bytes: new Uint8Array(buf), name: m.name, mime, size: buf.byteLength, source: 'share' };
}

/**
 * Файл из обычного поля выбора (<input type="file">, на Android — через onShowFileChooser оболочки).
 * Возвращает тот же вид, что fetchSharedFile, с source: 'picker'.
 */
export async function readPickedFile(file, { maxBytes = MAX_FILE_BYTES } = {}) {
  if (!file || typeof file.arrayBuffer !== 'function') throw new BridgeError('bad_meta', 'Нет файла');
  if (Number(file.size) > maxBytes) throw new BridgeError('too_large', 'Файл больше 20 МБ');
  const buf = await file.arrayBuffer();
  if (buf.byteLength === 0) throw new BridgeError('empty', 'Файл пустой');
  const name = safeFileName(file.name);
  return { bytes: new Uint8Array(buf), name, mime: fileMime(file.type, name), size: buf.byteLength, source: 'picker' };
}

/**
 * Ставит мост: window.FinApp.onSharedFile(meta) для оболочки. Файлы, пришедшие до подписки
 * интерфейса, ждут в очереди (не больше MAX_PENDING). Возвращает управление мостом:
 *   onFile(handler)   — подписка: handler({ bytes, name, mime, size, source }); очередь отдаётся сразу;
 *   onError(handler)  — ошибки получения: handler(BridgeError);
 *   pending()         — сколько файлов ждёт подписки;
 *   uninstall()       — снять мост (window.FinApp.onSharedFile удаляется).
 * onSharedFile синхронно возвращает true, если файл принят в работу, и false — если метаданные неверны.
 */
export function installBridge({ win = globalThis, fetchFn = win && win.fetch ? win.fetch.bind(win) : globalThis.fetch } = {}) {
  const queue = [];
  let fileHandler = null;
  let errorHandler = null;

  const report = (err) => {
    const e = err instanceof BridgeError ? err : new BridgeError('fetch_failed', 'Не удалось получить файл');
    if (errorHandler) errorHandler(e);
  };
  const deliver = (file) => {
    if (fileHandler) fileHandler(file);
    else if (queue.length < MAX_PENDING) queue.push(file);
  };

  function onSharedFile(meta) {
    let m;
    try { m = normalizeSharedMeta(meta); } catch (e) { report(e); return false; }
    fetchSharedFile(m, { fetchFn }).then(deliver, report);
    return true;
  }

  const app = win.FinApp && typeof win.FinApp === 'object' ? win.FinApp : {};
  app.onSharedFile = onSharedFile;
  win.FinApp = app;

  return {
    onFile(handler) {
      fileHandler = typeof handler === 'function' ? handler : null;
      while (fileHandler && queue.length) fileHandler(queue.shift());
    },
    onError(handler) { errorHandler = typeof handler === 'function' ? handler : null; },
    pending: () => queue.length,
    uninstall() {
      if (win.FinApp && win.FinApp.onSharedFile === onSharedFile) delete win.FinApp.onSharedFile;
      queue.length = 0;
      fileHandler = null;
      errorHandler = null;
    },
  };
}
