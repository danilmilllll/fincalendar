#!/usr/bin/env node
// =====================================================================
// Финкалендарь — локальный сервер для запуска и установки на ПК.
//
// Раздаёт папку app/ по адресу http://127.0.0.1:8787/ только для этого компьютера: сервер слушает
// 127.0.0.1 и отклоняет запросы с чужим заголовком Host (защита от подмены DNS). По такому адресу
// браузер считает страницу безопасной, поэтому работают офлайн-кэш (sw.js) и установка как приложения
// (PWA): в Chrome и Edge — значок установки в адресной строке. Без зависимостей, Node.js 18 и новее.
//
//   node tools/serve.mjs                запустить и открыть браузер (npm start)
//   node tools/serve.mjs --port 8790    другой порт (установленное приложение привязано к адресу с портом)
//   node tools/serve.mjs --no-open      не открывать браузер (так же при CI=true или BROWSER=none)
//   node tools/serve.mjs --check        только проверить сборку и выйти: код 1 — есть ошибки (npm run check)
//   node tools/serve.mjs --verbose      печатать каждый запрос
//   node tools/serve.mjs --help
//
// Проверка сборки (её же запускает CI): в app/index.html, manifest.webmanifest, sw.js и SVG-иконках нет
// внешних адресов; политика CSP в <meta> разрешает сеть только для 'self', blob:, data: и адреса
// Android-оболочки, не содержит 'unsafe-eval', а каждый встроенный скрипт разрешён своим хешем; манифест
// пригоден для установки. При обычном запуске ошибки проверки выводятся предупреждением.
//
// Модуль можно импортировать (тесты, сценарии): createAppServer() и checkApp() ничего не запускают сами.
// =====================================================================
import { createServer } from 'node:http';
import { createReadStream, existsSync, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { dirname, extname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
export const REPO_DIR = resolve(HERE, '..');
export const APP_DIR = join(REPO_DIR, 'app');
export const HOST = '127.0.0.1';
export const DEFAULT_PORT = 8787;
/** Адрес Android-оболочки: страница и файлы отдаются из самого приложения, сети нет (docs/tech/contracts.md, раздел 5). */
export const SHELL_ORIGIN = 'https://appassets.androidplatform.net';

const HELP = `Финкалендарь — локальный сервер (только для этого компьютера)

  npm start                      то же, что node tools/serve.mjs
  node tools/serve.mjs           раздать app/ на http://${HOST}:${DEFAULT_PORT}/ и открыть браузер
    --port <номер>               другой порт; установленное приложение привязано к адресу с портом
    --no-open                    не открывать браузер (так же при CI=true или BROWSER=none)
    --verbose                    печатать каждый запрос
    --root <папка>               раздать другую сборку (для проверок; по умолчанию app/)
  node tools/serve.mjs --check   проверить сборку и выйти (npm run check): код 1 — есть ошибки

Установка как приложения: откройте адрес в Chrome или Edge и нажмите значок установки в адресной строке
(или меню → «Установить приложение»). Остановить сервер — Ctrl+C.`;

/** MIME-типы раздаваемых файлов; всё неизвестное — application/octet-stream (с nosniff браузер его не исполнит). */
export const MIME_TYPES = Object.freeze({
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.pdf': 'application/pdf',
  '.wasm': 'application/wasm',
});

// Политика самой страницы — в <meta> собранного файла. Заголовок добавляет только то, что в <meta> не работает:
// запрет встраивания во фреймы. Остальные директивы в заголовке не заданы и ничего дополнительно не ограничивают.
const SECURITY_HEADERS = Object.freeze({
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'X-Frame-Options': 'DENY',
  'Content-Security-Policy': "frame-ancestors 'none'",
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
});
// Политика для скриптов, которые браузер запускает как воркеры (офлайн-кэш sw.js): у воркера своя CSP —
// из заголовка ответа, а не из <meta> страницы. Обращаться можно только к своему адресу.
const WORKER_CSP = "default-src 'none'; connect-src 'self'; script-src 'self'; frame-ancestors 'none'";

const kb = (n) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1).replace('.', ',')} МБ` : `${Math.max(1, Math.round(n / 1024))} КБ`);
const samePath = (a, b) => (process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b);
const isInside = (child, parent) => samePath(child, parent) || (process.platform === 'win32'
  ? child.toLowerCase().startsWith(parent.toLowerCase() + sep)
  : child.startsWith(parent + sep));

// ---------------------------------------------------------------------
// Сервер
// ---------------------------------------------------------------------
/**
 * HTTP-сервер для папки root. Не слушает порт сам: вызовите server.listen(port, HOST).
 * Только GET и HEAD; без списков каталогов; скрытые файлы (.git, .env …) и выход за пределы root — 404.
 */
export function createAppServer({ root = APP_DIR, verbose = false, log = console } = {}) {
  const rootReal = realpathSync(root);
  const server = createServer((req, res) => {
    const started = Date.now();
    const finish = (status, extra = '') => {
      if (verbose || status >= 500) log.log(`${req.method} ${String(req.url).slice(0, 200)} → ${status}${extra} (${Date.now() - started} мс)`);
    };
    const send = (status, text, headers = {}) => {
      const body = Buffer.from(`${text}\n`, 'utf8');
      res.writeHead(status, { ...SECURITY_HEADERS, 'Content-Type': 'text/plain; charset=utf-8', 'Content-Length': body.length, 'Cache-Control': 'no-store', ...headers });
      res.end(req.method === 'HEAD' ? undefined : body);
      finish(status);
    };

    const port = server.address() && server.address().port;
    const host = String(req.headers.host || '').toLowerCase();
    if (host === `localhost:${port}`) {
      // один адрес — одно приложение: у 127.0.0.1 и localhost разные хранилища и разные установленные копии
      res.writeHead(308, { ...SECURITY_HEADERS, Location: `http://${HOST}:${port}${req.url}`, 'Content-Length': 0 });
      res.end();
      return finish(308);
    }
    if (host !== `${HOST}:${port}` && host !== `[::1]:${port}`) {
      return send(403, `Сервер Финкалендаря принимает запросы только по адресу http://${HOST}:${port}/`);
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(405, 'Метод не поддерживается: только GET и HEAD', { Allow: 'GET, HEAD' });

    let pathname;
    try {
      pathname = decodeURIComponent(new URL(req.url, `http://${HOST}`).pathname);
    } catch {
      return send(400, 'Неверный адрес');
    }
    if (pathname.includes('\0') || pathname.includes('\\')) return send(400, 'Неверный адрес');
    const segments = pathname.split('/').filter(Boolean);
    if (segments.some((s) => s === '..' || s.startsWith('.'))) return send(404, 'Не найдено');

    let file = join(rootReal, ...segments);
    if (pathname.endsWith('/')) file = join(file, 'index.html');
    let st = null;
    try { st = statSync(file); } catch { st = null; }
    if (st && st.isDirectory()) {
      if (existsSync(join(file, 'index.html'))) {
        res.writeHead(301, { ...SECURITY_HEADERS, Location: `${pathname.split('/').map(encodeURIComponent).join('/')}/`, 'Content-Length': 0 });
        res.end();
        return finish(301);
      }
      return send(404, 'Не найдено');
    }
    if (!st || !st.isFile()) {
      // браузер сам спрашивает /favicon.ico; пустой ответ вместо 404 — без лишней ошибки в консоли
      if (pathname === '/favicon.ico') { res.writeHead(204, { ...SECURITY_HEADERS, 'Cache-Control': 'no-cache' }); res.end(); return finish(204); }
      return send(404, 'Не найдено');
    }
    let real;
    try { real = realpathSync(file); } catch { return send(404, 'Не найдено'); }
    if (!isInside(real, rootReal)) return send(404, 'Не найдено'); // ссылка за пределы папки

    const etag = `W/"${st.size.toString(16)}-${Math.floor(st.mtimeMs).toString(16)}"`;
    const type = MIME_TYPES[extname(real).toLowerCase()] || 'application/octet-stream';
    const headers = {
      ...SECURITY_HEADERS,
      ...(type.startsWith('text/javascript') ? { 'Content-Security-Policy': WORKER_CSP } : {}),
      'Content-Type': type,
      // каждый раз сверяемся с диском: после «npm run build» браузер и офлайн-кэш получают новую сборку
      'Cache-Control': 'no-cache',
      ETag: etag,
      'Last-Modified': st.mtime.toUTCString(),
    };
    const inm = String(req.headers['if-none-match'] || '');
    if (inm && (inm.trim() === '*' || inm.split(',').map((s) => s.trim()).includes(etag))) {
      res.writeHead(304, headers);
      res.end();
      return finish(304);
    }
    res.writeHead(200, { ...headers, 'Content-Length': st.size });
    if (req.method === 'HEAD') { res.end(); return finish(200); }
    const stream = createReadStream(real);
    stream.on('error', () => res.destroy());
    stream.on('end', () => finish(200, `, ${kb(st.size)}`));
    stream.pipe(res);
  });
  return server;
}

// ---------------------------------------------------------------------
// Проверка сборки: внешние адреса, CSP, манифест
// ---------------------------------------------------------------------
// Строки-адреса, которые встречаются в коде библиотек, но браузер по ним ничего не загружает:
// пространства имён XML и ссылки в текстах лицензий. Сетевой запрос по ним заблокировала бы и CSP.
const IDENTIFIERS = [
  ['http://www.w3.org/', 'пространства имён XML (SVG, XHTML, XLink, XSLT, подписи)'],
  ['http://ns.adobe.com/', 'пространства имён XFA и XMP внутри pdf.js'],
  ['http://www.xfa.org/', 'пространства имён XFA внутри pdf.js'],
  ['http://www.xfa.com/', 'пространства имён XFA внутри pdf.js'],
  ['http://purl.org/', 'пространство имён Dublin Core в метаданных PDF'],
  ['http://www.apache.org/licenses/', 'текст лицензии Apache-2.0 (pdf.js)'],
  ['https://www.apache.org/licenses/', 'текст лицензии Apache-2.0 (pdf.js)'],
  ['https://github.com/zloirock/core-js', 'сведения о лицензии полифилов core-js внутри pdf.js'],
  ['https://github.com/mozilla/pdf.js', 'ссылка на исходники pdf.js'],
  ['https://github.com/sharanda/manrope', 'ссылка на исходники шрифта Manrope'],
  ['http://scripts.sil.org/OFL', 'текст лицензии шрифта (SIL OFL)'],
  ['https://scripts.sil.org/OFL', 'текст лицензии шрифта (SIL OFL)'],
  ['https://openfontlicense.org', 'текст лицензии шрифта (SIL OFL)'],
];
// Сторонние сервисы, которых в приложении быть не может ни в каком виде (шрифты, CDN, счётчики, сбор ошибок).
const DENY_HOSTS = ['fonts.googleapis.com', 'fonts.gstatic.com', 'googletagmanager.com', 'google-analytics.com',
  'mc.yandex.ru', 'yastatic.net', 'cdn.jsdelivr.net', 'unpkg.com', 'cdnjs.cloudflare.com', 'code.jquery.com',
  'sentry.io', 'sentry-cdn.com'];
const reEscape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const DENY_RE = new RegExp(`(?<![A-Za-z0-9-])(?:[A-Za-z0-9-]+\\.)*(?:${DENY_HOSTS.map(reEscape).join('|')})(?![A-Za-z0-9-])`, 'gi');

// Адрес с протоколом или без него (//host): то, что браузер загрузил бы из сети.
const ABS = String.raw`(?:(?:https?|wss?|ftp):)?\/\/[^\s"'\x60<>)]*`;
// Места, где адрес превращается в запрос или переход: атрибуты, стили, сетевые вызовы, навигация.
const REQUEST_RULES = [
  ['атрибут', new RegExp(String.raw`\b(?:src|href|srcset|action|formaction|poster|background|cite|ping|manifest|longdesc|codebase|xlink:href)\s*=\s*["']?\s*(?<url>${ABS})`, 'gi')],
  ['url() в стилях', new RegExp(String.raw`url\(\s*["']?\s*(?<url>${ABS})`, 'gi')],
  ['@import в стилях', new RegExp(String.raw`@import\s+(?:url\(\s*)?["']?\s*(?<url>${ABS})`, 'gi')],
  ['сетевой вызов', new RegExp(String.raw`\b(?:fetch|importScripts|sendBeacon|EventSource|WebSocket|Worker|SharedWorker|import)\s*\(\s*["'\x60]\s*(?<url>${ABS})`, 'g')],
  ['XMLHttpRequest', new RegExp(String.raw`\.open\s*\(\s*["'\x60][A-Za-z]+["'\x60]\s*,\s*["'\x60]\s*(?<url>${ABS})`, 'g')],
  ['переход', new RegExp(String.raw`\b(?:open|location\.assign|location\.replace)\s*\(\s*["'\x60]\s*(?<url>${ABS})`, 'g')],
  ['переход', new RegExp(String.raw`\blocation(?:\.href)?\s*=\s*["'\x60]\s*(?<url>${ABS})`, 'g')],
  ['setAttribute', new RegExp(String.raw`\bsetAttribute\s*\(\s*["'](?:src|href|srcset|action|formaction|poster)["']\s*,\s*["'\x60]\s*(?<url>${ABS})`, 'g')],
];
const URL_RE = /\b(?:https?|wss?|ftp):\/\/[^\s"'`<>()\\{}|^[\]]*/gi;
const isShellUrl = (u) => /^https:\/\/appassets\.androidplatform\.net(?![A-Za-z0-9.-])/i.test(u);

function hostOf(url) {
  const rest = url.replace(/^[a-z]+:\/\//i, '');
  let host = rest.split(/[/?#]/)[0];
  host = host.slice(host.lastIndexOf('@') + 1).replace(/:\d*$/, '').toLowerCase();
  return host;
}
// Адрес, который мог бы уйти в сеть: имя с точкой или IP. «http://a», «http://${host}» и подобные строки
// проверок полифилов и шаблоны — не адреса.
const isRealHost = (host) => /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(host) || /^\d{1,3}(\.\d{1,3}){3}$/.test(host);

function lineIndex(text) {
  const starts = [0];
  for (let i = text.indexOf('\n'); i >= 0; i = text.indexOf('\n', i + 1)) starts.push(i + 1);
  return (pos) => {
    let lo = 0, hi = starts.length - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (starts[mid] <= pos) lo = mid; else hi = mid - 1; }
    return lo + 1;
  };
}
const excerpt = (text, pos) => text.slice(Math.max(0, pos - 30), pos + 70).replace(/\s+/g, ' ').trim();

/** Внешние адреса в тексте файла: ошибки — в report.errors, служебные адреса-идентификаторы — в report.identifiers. */
function scanAddresses(text, file, report) {
  const lineOf = lineIndex(text);
  const err = (pos, message) => report.errors.push({ file, line: lineOf(pos), message: `${message} — «${excerpt(text, pos)}»` });
  const flagged = new Map(); // начало адреса → конец: одно нарушение — одно сообщение
  for (const [what, re] of REQUEST_RULES) {
    for (const m of text.matchAll(re)) {
      const url = m.groups.url;
      if (isShellUrl(url)) continue;
      const pos = m.index + m[0].lastIndexOf(url);
      if (flagged.has(pos)) continue;
      flagged.set(pos, pos + url.length);
      err(pos, `внешний адрес (${what}): ${url.slice(0, 100)}`);
    }
  }
  const insideFlagged = (pos) => [...flagged].some(([a, b]) => pos >= a && pos < b);
  for (const m of text.matchAll(/<meta\b[^>]*http-equiv\s*=\s*["']?refresh/gi)) err(m.index, 'meta refresh — переход по таймеру');
  for (const m of text.matchAll(/<base\b[^>]*\bhref\s*=/gi)) err(m.index, '<base href> — меняет адреса всех относительных ссылок');
  for (const m of text.matchAll(DENY_RE)) if (!insideFlagged(m.index)) err(m.index, `сторонний сервис ${m[0]}`);
  for (const m of text.matchAll(URL_RE)) {
    if (flagged.has(m.index)) continue;
    const url = m[0];
    const host = hostOf(url);
    if (!isRealHost(host)) continue;
    if (isShellUrl(url)) { report.identifiers.set('адрес Android-оболочки (файлы из самого приложения)', (report.identifiers.get('адрес Android-оболочки (файлы из самого приложения)') || 0) + 1); continue; }
    const id = IDENTIFIERS.find(([prefix]) => url.toLowerCase().startsWith(prefix.toLowerCase()));
    if (id) { report.identifiers.set(id[1], (report.identifiers.get(id[1]) || 0) + 1); continue; }
    err(m.index, `внешний адрес ${url.slice(0, 100)}`);
  }
}

const decodeAttr = (s) => s.replace(/&quot;/g, '"').replace(/&#0*39;|&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
const CSP_KEYWORDS = new Set(["'self'", "'none'", "'unsafe-inline'", "'strict-dynamic'", "'report-sample'", "'unsafe-hashes'", "'inline-speculation-rules'"]);
const isShellSource = (s) => /^https:\/\/appassets\.androidplatform\.net\/?$/i.test(s);
const EXEC_SCRIPT_TYPES = new Set(['', 'text/javascript', 'application/javascript', 'module']);

/** Политика CSP в <meta>: сеть — только 'self', blob:, data: и адрес оболочки; без 'unsafe-eval'; хеши встроенных скриптов. */
function checkCsp(html, file, report) {
  const lineOf = lineIndex(html);
  const err = (pos, message) => report.errors.push({ file, line: lineOf(pos), message });
  const warn = (pos, message) => report.warnings.push({ file, line: lineOf(pos), message });
  const metas = [...html.matchAll(/<meta\b[^>]*>/gi)].filter((m) => /http-equiv\s*=\s*["']?content-security-policy["'\s>]/i.test(m[0]));
  if (!metas.length) return err(0, 'нет политики CSP: <meta http-equiv="Content-Security-Policy" content="…"> в <head>');
  const firstScript = html.search(/<script\b/i);
  let scriptSrc = null;
  for (const m of metas) {
    if (firstScript >= 0 && m.index > firstScript) err(m.index, 'CSP объявлена после первого <script>: на скрипты до неё она не действует');
    const raw = (m[0].match(/\bcontent\s*=\s*"([^"]*)"/i) || m[0].match(/\bcontent\s*=\s*'([^']*)'/i) || [])[1];
    if (!raw || !raw.trim()) { err(m.index, 'пустая политика CSP'); continue; }
    const policy = new Map();
    for (const part of decodeAttr(raw).split(';')) {
      const [name, ...sources] = part.trim().split(/\s+/).filter(Boolean);
      if (name && !policy.has(name.toLowerCase())) policy.set(name.toLowerCase(), sources);
    }
    for (const [name, sources] of policy) {
      if (['frame-ancestors', 'sandbox', 'report-uri', 'report-to'].includes(name)) {
        if (name.startsWith('report')) err(m.index, `CSP: ${name} — отчёты о нарушениях отправлялись бы по сети`);
        else warn(m.index, `CSP: ${name} в <meta> браузер не применяет`);
        continue;
      }
      if (name === 'connect-src') continue; // своё, более строгое правило — ниже
      for (const src of sources) {
        const s = src.toLowerCase();
        if (s === "'unsafe-eval'") err(m.index, `CSP ${name}: 'unsafe-eval' разрешает eval и new Function`);
        else if (s === "'wasm-unsafe-eval'") warn(m.index, `CSP ${name}: 'wasm-unsafe-eval' — нужен ли WebAssembly?`);
        else if (CSP_KEYWORDS.has(s) || /^'(?:sha256|sha384|sha512|nonce)-[A-Za-z0-9+/_=-]+'$/.test(src)) continue;
        else if (s === 'blob:' || s === 'data:') continue;
        else if (isShellSource(s)) continue;
        else if (s === '*' || /^[a-z][a-z0-9+.-]*:$/.test(s)) err(m.index, `CSP ${name}: «${src}» разрешает любые адреса`);
        else err(m.index, `CSP ${name}: внешний источник «${src}»`);
      }
    }
    if (!policy.has('default-src')) err(m.index, 'CSP: нет default-src — всё, что не перечислено в политике, не ограничено');
    const connect = policy.get('connect-src') || policy.get('default-src');
    if (!connect) err(m.index, 'CSP: сетевые запросы (connect-src) не ограничены');
    else {
      for (const src of connect) {
        if (!["'self'", "'none'", 'blob:', 'data:'].includes(src.toLowerCase()) && !isShellSource(src)) {
          err(m.index, `CSP connect-src: «${src}» — допустимы только 'self', blob:, data: и ${SHELL_ORIGIN}`);
        }
      }
    }
    const objectSrc = policy.get('object-src') || policy.get('default-src');
    if (!objectSrc || !objectSrc.includes("'none'")) warn(m.index, "CSP: object-src не 'none'");
    if (!policy.has('base-uri')) warn(m.index, "CSP: нет base-uri (рекомендуется 'none')");
    scriptSrc = scriptSrc || policy.get('script-src') || policy.get('default-src') || [];
  }
  // каждый исполняемый встроенный скрипт должен быть разрешён хешем или nonce, иначе браузер его не выполнит
  const list = scriptSrc || [];
  const hashes = new Map(); // алгоритм → набор значений
  const nonces = new Set();
  for (const s of list) {
    const h = s.match(/^'(sha256|sha384|sha512)-([^']+)'$/);
    if (h) { if (!hashes.has(h[1])) hashes.set(h[1], new Set()); hashes.get(h[1]).add(h[2]); }
    const n = s.match(/^'nonce-([^']+)'$/);
    if (n) nonces.add(n[1]);
  }
  const inlineAllowed = list.includes("'unsafe-inline'") && !hashes.size && !nonces.size;
  for (const m of html.matchAll(/<script(\s[^>]*)?>([\s\S]*?)<\/script\s*>/gi)) {
    const attrs = m[1] || '';
    const type = ((attrs.match(/\btype\s*=\s*["']?([^"'\s>]+)/i) || [])[1] || '').toLowerCase();
    if (!EXEC_SCRIPT_TYPES.has(type)) continue;
    if (/\bsrc\s*=/i.test(attrs)) continue; // адрес проверяется правилом внешних адресов
    if (inlineAllowed) continue;
    const nonce = (attrs.match(/\bnonce\s*=\s*["']?([^"'\s>]+)/i) || [])[1];
    if (nonce && nonces.has(nonce)) continue;
    const ok = [...hashes].some(([alg, set]) => set.has(createHash(alg).update(m[2], 'utf8').digest('base64')));
    if (!ok) {
      const digest = createHash('sha256').update(m[2], 'utf8').digest('base64');
      err(m.index, `встроенный скрипт не разрешён политикой: в script-src нет 'sha256-${digest.slice(0, 12)}…' — браузер его не выполнит`);
    }
  }
}

/** Манифест для установки как приложения: относительные адреса, имя, иконки, режим окна. */
function checkManifest(text, root, file, report) {
  const err = (message) => report.errors.push({ file, line: 1, message });
  const warn = (message) => report.warnings.push({ file, line: 1, message });
  let m;
  try { m = JSON.parse(text); } catch (e) { return err(`не JSON: ${e.message}`); }
  if (!m || typeof m !== 'object' || Array.isArray(m)) return err('ожидается объект JSON');
  const relative_ = (v) => typeof v === 'string' && !/^[a-z][a-z0-9+.-]*:/i.test(v) && !v.startsWith('//');
  // http(s)-адреса уже отмечены общей проверкой внешних адресов — здесь только остальные случаи
  const reported = (v) => typeof v === 'string' && (/^(?:https?|wss?|ftp):\/\//i.test(v) || v.startsWith('//'));
  if (!m.name && !m.short_name) err('нет name и short_name — браузер не предложит установку');
  for (const key of ['start_url', 'scope', 'id']) if (m[key] != null && !relative_(m[key]) && !reported(m[key])) err(`${key}: «${m[key]}» — нужен относительный адрес`);
  if (m.start_url == null) warn('нет start_url — приложение откроется на адресе, с которого его установили');
  const modes = ['standalone', 'fullscreen', 'minimal-ui', 'window-controls-overlay'];
  if (!modes.includes(m.display) && !(Array.isArray(m.display_override) && m.display_override.some((d) => modes.includes(d)))) {
    warn('display не standalone — установленное приложение откроется во вкладке браузера');
  }
  const icons = Array.isArray(m.icons) ? m.icons : [];
  if (!icons.length) err('нет иконок (icons) — браузер не предложит установку');
  const rootAbs = resolve(root);
  for (const icon of icons) {
    if (!icon || typeof icon.src !== 'string') { err('иконка без src'); continue; }
    if (icon.src.startsWith('data:')) continue;
    if (!relative_(icon.src)) { if (!reported(icon.src)) err(`иконка «${icon.src}» — нужен относительный адрес`); continue; }
    let p;
    try { p = resolve(rootAbs, decodeURI(icon.src.split(/[?#]/)[0]).replace(/^\//, '')); } catch { err(`иконка «${icon.src}» — неверный адрес`); continue; }
    if (!isInside(p, rootAbs) || !existsSync(p)) err(`нет файла иконки «${icon.src}»`);
  }
  const sizes = icons.flatMap((i) => String((i && i.sizes) || '').toLowerCase().split(/\s+/));
  if (icons.length && !sizes.includes('any') && !(sizes.includes('192x192') && sizes.includes('512x512'))) {
    warn('для установки в Chrome нужны иконки 192×192 и 512×512 или SVG с sizes="any"');
  }
}

const readText = (p) => readFileSync(p, 'utf8').replace(/^﻿/, '').replace(/\r\n?/g, '\n');

/**
 * Проверка сборки в папке root. Возвращает { errors, warnings, identifiers: Map, checked: [{ file, size }] };
 * file — путь относительно root.
 */
export function checkApp(root = APP_DIR) {
  const report = { errors: [], warnings: [], identifiers: new Map(), checked: [] };
  const index = join(root, 'index.html');
  if (!existsSync(index)) {
    report.errors.push({ file: 'index.html', line: 1, message: 'нет собранного файла — запустите npm run build' });
    return report;
  }
  const iconsDir = join(root, 'icons');
  const svgIcons = existsSync(iconsDir) ? readdirSync(iconsDir).filter((n) => /\.svg$/i.test(n)).sort().map((n) => `icons/${n}`) : [];
  const files = ['index.html', 'manifest.webmanifest', 'sw.js', ...svgIcons];
  for (const name of files) {
    const p = join(root, ...name.split('/'));
    if (!existsSync(p)) {
      if (name === 'manifest.webmanifest') report.warnings.push({ file: name, line: 1, message: 'нет файла — установка как приложения будет недоступна' });
      if (name === 'sw.js') report.warnings.push({ file: name, line: 1, message: 'нет файла — без офлайн-кэша при запуске через сервер' });
      continue;
    }
    const text = readText(p);
    report.checked.push({ file: name, size: statSync(p).size });
    scanAddresses(text, name, report);
    if (name === 'index.html') checkCsp(text, name, report);
    if (name === 'manifest.webmanifest') checkManifest(text, root, name, report);
    if (name.endsWith('.svg') && /<script\b|\son[a-z]+\s*=/i.test(text)) report.errors.push({ file: name, line: 1, message: 'в SVG-иконке есть скрипт или обработчик событий' });
  }
  return report;
}

function printReport(report, root, { full = true } = {}) {
  const shown = relative(process.cwd(), root).split(sep).join('/') || '.';
  const gha = process.env.GITHUB_ACTIONS === 'true';
  const esc = (s) => String(s).replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
  const at = (f) => `${shown}/${f.file}:${f.line}`;
  if (full) {
    console.log(`Проверка сборки ${shown}/: внешние адреса, политика CSP, манифест`);
    for (const c of report.checked) console.log(`  ${c.file} — ${kb(c.size)}`);
  }
  const LIMIT = 50;
  for (const e of report.errors.slice(0, LIMIT)) {
    console.error(`  ошибка: ${at(e)}: ${e.message}`);
    if (gha) console.log(`::error file=${esc(`${shown}/${e.file}`)},line=${e.line}::${esc(e.message)}`);
  }
  if (report.errors.length > LIMIT) console.error(`  … и ещё ошибок: ${report.errors.length - LIMIT}`);
  for (const w of report.warnings) {
    console.warn(`  предупреждение: ${at(w)}: ${w.message}`);
    if (gha) console.log(`::warning file=${esc(`${shown}/${w.file}`)},line=${w.line}::${esc(w.message)}`);
  }
  if (full && report.identifiers.size) {
    console.log('  служебные адреса-идентификаторы (браузер по ним ничего не загружает):');
    for (const [what, n] of report.identifiers) console.log(`    ${what} — ${n}`);
  }
  if (full) console.log(`Итог: ошибок — ${report.errors.length}, предупреждений — ${report.warnings.length}.`);
}

// ---------------------------------------------------------------------
// Запуск из командной строки
// ---------------------------------------------------------------------
function parseArgs(argv) {
  const o = { port: DEFAULT_PORT, open: true, check: false, verbose: false, help: false, root: APP_DIR };
  const value = (i, name) => {
    if (i >= argv.length || String(argv[i]).startsWith('--')) throw new Error(`после ${name} нужно значение`);
    return argv[i];
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--port' || a === '-p') o.port = Number(value(++i, a));
    else if (a.startsWith('--port=')) o.port = Number(a.slice(7));
    else if (a === '--root') o.root = resolve(value(++i, a));
    else if (a.startsWith('--root=')) o.root = resolve(a.slice(7));
    else if (a === '--no-open') o.open = false;
    else if (a === '--check') o.check = true;
    else if (a === '--verbose' || a === '-v') o.verbose = true;
    else if (a === '--help' || a === '-h') o.help = true;
    else throw new Error(`неизвестный параметр «${a}» (справка: node tools/serve.mjs --help)`);
  }
  if (!Number.isInteger(o.port) || o.port < 0 || o.port > 65535) throw new Error('порт — целое число от 1 до 65535');
  if (process.env.CI || /^(none|false|0)$/i.test(process.env.BROWSER || '')) o.open = false;
  return o;
}

/** Открыть адрес в браузере по умолчанию; если не вышло — адрес уже напечатан, его можно открыть вручную. */
function openBrowser(url) {
  const opts = { detached: true, stdio: 'ignore', windowsHide: true };
  let cmd, args;
  if (process.platform === 'win32') {
    // как это делает сам Node.js для shell: cmd.exe /d /s /c "start "" "адрес""
    cmd = process.env.ComSpec || 'cmd.exe';
    args = ['/d', '/s', '/c', `"start "" "${url}""`];
    opts.windowsVerbatimArguments = true;
  } else if (process.platform === 'darwin') {
    cmd = 'open'; args = [url];
  } else {
    cmd = 'xdg-open'; args = [url];
  }
  try {
    const child = spawn(cmd, args, opts);
    child.on('error', () => console.log(`  Браузер не открылся сам — откройте адрес вручную: ${url}`));
    child.unref();
  } catch {
    console.log(`  Браузер не открылся сам — откройте адрес вручную: ${url}`);
  }
}

function main() {
  let o;
  try { o = parseArgs(process.argv.slice(2)); } catch (e) { console.error(`serve: ${e.message}`); process.exit(2); }
  if (o.help) { console.log(HELP); return; }
  if (!existsSync(o.root) || !statSync(o.root).isDirectory()) { console.error(`serve: нет папки ${o.root}`); process.exit(2); }

  const report = checkApp(o.root);
  if (o.check) {
    printReport(report, o.root);
    process.exit(report.errors.length ? 1 : 0);
  }
  if (!existsSync(join(o.root, 'index.html'))) {
    console.error('serve: нет app/index.html — сначала соберите приложение: npm run build');
    process.exit(1);
  }
  if (report.errors.length) {
    console.warn(`serve: предупреждение — сборка не прошла проверку офлайн-режима (ошибок: ${report.errors.length}); подробности: npm run check`);
  }

  const server = createAppServer({ root: o.root, verbose: o.verbose });
  server.on('error', (e) => {
    if (e.code === 'EADDRINUSE') {
      console.error(`serve: порт ${o.port} занят. Возможно, Финкалендарь уже запущен — откройте http://${HOST}:${o.port}/`);
      console.error(`       Другой порт: npm start -- --port ${o.port + 1} (установленное приложение привязано к адресу с портом).`);
    } else if (e.code === 'EACCES') {
      console.error(`serve: нет прав на порт ${o.port} — выберите другой: npm start -- --port ${DEFAULT_PORT}`);
    } else {
      console.error(`serve: ${e.message}`);
    }
    process.exit(1);
  });
  server.listen(o.port, HOST, () => {
    const url = `http://${HOST}:${server.address().port}/`;
    console.log(`Финкалендарь: ${url}`);
    console.log('  Сервер принимает запросы только с этого компьютера.');
    if (existsSync(join(o.root, 'manifest.webmanifest'))) {
      console.log('  Установить как приложение: Chrome или Edge → значок установки в адресной строке (или меню → «Установить приложение»).');
    } else {
      console.log('  В сборке нет manifest.webmanifest — приложение работает во вкладке, установка на ПК недоступна.');
    }
    console.log('  После правок исходников — npm run build и обновить страницу. Остановить сервер — Ctrl+C.');
    if (o.open) openBrowser(url);
  });
  const stop = () => {
    console.log('serve: сервер остановлен');
    server.close();
    if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
    process.exit(0);
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

const invokedDirectly = (() => {
  try { return samePath(realpathSync(resolve(process.argv[1] || '')), realpathSync(fileURLToPath(import.meta.url))); } catch { return false; }
})();
if (invokedDirectly) main();
