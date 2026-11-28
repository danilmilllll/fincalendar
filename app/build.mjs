// Сборка самодостаточного app/index.html (Node 18+, без зависимостей).
//   npm run build  |  node app/build.mjs           — собрать app/index.html
//   node app/build.mjs --check                     — собрать в памяти и сверить с app/index.html (код 1 — файл устарел)
//
// Что встраивается (docs/tech/contracts.md, разделы 1–2; подробно — docs/tech/app.md):
//   app/src/*.js            ES-модули: model.js, categories.js, app/src/statement/**, bridge.js и всё, что они
//                           импортируют, затем app.js (интерфейс MVP v3); склейка в порядке зависимостей,
//                           каждый модуль — в своей области видимости;
//   app/src/template.html   разметка, {{ключ}} — тексты из app/copy.md;
//   app/src/styles.css      стили; перед ними — @font-face Manrope из app/vendor/fonts (data:, woff2);
//   data/*.json             ответ API банка и производственный календарь — <script type="application/json">;
//   app/copy.md             все тексты интерфейса — <script type="application/json" id="copy-ru">;
//   app/vendor/pdfjs/       pdf.js: библиотека — встроенный <script>, воркер — текстом, запуск через Blob;
//   app/samples/statements/ примеры выписок с inApp: true из manifest.json — base64 в <script id="statement-samples">;
//   лицензии                pdf.js (Apache-2.0) и Manrope (SIL OFL 1.1) — текстом в <template id="licenses">.
// В результате нет ни одного внешнего адреса; политика CSP в <meta> собирается с хешами встроенных скриптов.
// Функции сборки экспортируются для тестов (app/test/build.test.mjs); при импорте сборка не запускается.
import { readFileSync, writeFileSync, existsSync, readdirSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const APP = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(APP, '..');
export const SHELL_ORIGIN = 'https://appassets.androidplatform.net'; // адрес Android-оболочки (contracts.md, раздел 5)

/** Ошибка сборки: сообщение для человека, сборка останавливается с кодом 1. */
export class BuildError extends Error {}
const fail = (msg) => { throw new BuildError(msg); };
const kb = (n) => `${(n / 1024).toFixed(0)} КБ`;
const NBSP = String.fromCharCode(0xA0);
const EMDASH = String.fromCharCode(0x2014);
const BOM = String.fromCharCode(0xFEFF);

/** Текст файла: без BOM, переводы строк — только LF (браузер приводит CRLF к LF до подсчёта хеша скрипта для CSP). */
export function readText(p) {
  const s = readFileSync(p, 'utf8');
  return (s.startsWith(BOM) ? s.slice(1) : s).replace(/\r\n?/g, '\n');
}

// ---------------------------------------------------------------------
// Тексты из app/copy.md (таблицы «Ключ | Текст» и словари)
// ---------------------------------------------------------------------
// перед тире — неразрывный пробел (copy.md, раздел 0; C-41): в таблицах тире записано с обычным, чтобы файл читался
const SPACES_BEFORE_DASH = new RegExp(` +${EMDASH}`, 'g');
const clean = (s) => s.replace(/&nbsp;/g, NBSP).replace(/\\\|/g, '|').replace(SPACES_BEFORE_DASH, NBSP + EMDASH).trim();
const unkey = (s) => s.replace(/^`|`$/g, '').trim();
const splitRow = (line) => line.trim().replace(/^\|/, '').replace(/\|$/, '').split(/(?<!\\)\|/).map((c) => c.trim());
const PAYOUT_IDS = { 'аванс': 'advance', 'зарплата': 'salary', 'отпускные': 'vacation_pay' };

/** app/copy.md → { copy: { t, chars, names, payouts, weekdays, months }, dup: [ключи с разными текстами] }. */
export function parseCopy(md) {
  const out = { t: {}, chars: {}, names: {}, payouts: {}, weekdays: [], months: [] };
  const dup = [];
  let header = null;
  for (const raw of md.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line.startsWith('|')) { header = null; continue; }
    const cells = splitRow(line);
    if (!header) { header = cells; continue; }
    if (cells.every((c) => /^:?-{2,}:?$/.test(c))) continue;
    const h0 = header[0];
    if (h0 === 'Ключ' && header[1] === 'Сетка') {
      const key = unkey(cells[0]);
      const lines = (s) => clean(s).split(/\s+\/\s+/).filter((x) => x && x !== EMDASH);
      out.chars[key] = { grid: lines(cells[1]), fallback: lines(cells[2]), legend: clean(cells[3]) === EMDASH ? '' : clean(cells[3]), full: clean(cells[4]).split(/\s+\/\s+/), color: unkey(clean(cells[5]).replace(/\s*\+.*$/, '')) };
    } else if (h0 === 'Ключ') {
      const ti = header.indexOf('Текст');
      if (ti < 0) continue;
      const key = unkey(cells[0]);
      if (!/^[a-z0-9_.]+$/.test(key)) continue;
      const text = clean(cells[ti] || '');
      if (key in out.t && out.t[key] !== text) dup.push(key);
      out.t[key] = text;
    } else if (h0 === 'id') {
      out.names[unkey(cells[0])] = { name: clean(cells[1]), lc: clean(cells[2]), acc: clean(cells[3]) };
    } else if (h0 === 'Выплата') {
      const id = PAYOUT_IDS[clean(cells[0])];
      if (id) out.payouts[id] = { cap: clean(cells[1]), nom: clean(cells[2]), gen: clean(cells[3]) };
    } else if (h0 === 'Короткое') {
      out.weekdays.push({ short: clean(cells[0]), name: clean(cells[1]), acc: clean(cells[2]), datPl: clean(cells[3]) });
    } else if (h0 === '`{month}`') {
      out.months.push({ name: clean(cells[0]), gen: clean(cells[1]), prep: clean(cells[2]), dat: clean(cells[3] || '') });
    }
  }
  return { copy: out, dup };
}

// ---------------------------------------------------------------------
// Модули app/src: разбор, граф зависимостей, склейка
// ---------------------------------------------------------------------
// Разрешено (contracts.md, раздел 2): export function / export const / export class и import { a, b as c } from './x.js'.
const IMPORT_RE = /^import\s*\{([^}]*)\}\s*from\s*(['"])(\.{1,2}\/[^'"\n]+\.js)\2[ \t]*;?[ \t]*$/gm;
const EXPORT_NAME_RE = /^export\s+(?:async\s+)?(?:function\s*\*?\s*|const\s+|class\s+)([A-Za-z_$][\w$]*)/gm;

/** Разбор модуля: импорты, имена экспорта и код без import/export. id — путь относительно srcDir. */
export function parseModule(file, srcDir) {
  const id = relative(srcDir, file).split(sep).join('/');
  const src = readText(file);
  if (/^[ \t]*export\s+(default\b|\{|\*)/m.test(src)) fail(`${id}: допускаются только «export function», «export const» и «export class»`);
  if (/^[ \t]*export\s+(let|var)\b/m.test(src)) fail(`${id}: «export let/var» не допускается — используйте export const`);
  if (/^[ \t]+export\s/m.test(src)) fail(`${id}: export — только на верхнем уровне, без отступа`);
  if (/^export\s+const\s*[[{]/m.test(src)) fail(`${id}: деструктуризация в export const не поддерживается`);
  if (/\bimport\s*\(/.test(src)) fail(`${id}: динамический import() не допускается`);
  if (/\bimport\.meta\b/.test(src)) fail(`${id}: import.meta не допускается`);
  const imports = [];
  const body = src.replace(IMPORT_RE, (_, names, _q, spec) => {
    const bindings = names.split(',').map((s) => s.trim()).filter(Boolean).map((s) => {
      const m = s.match(/^([A-Za-z_$][\w$]*)(?:\s+as\s+([A-Za-z_$][\w$]*))?$/);
      if (!m) fail(`${id}: не разобран импорт «${s}» из ${spec}`);
      return { name: m[1], local: m[2] || m[1] };
    });
    imports.push({ target: resolve(dirname(file), spec), spec, bindings });
    return '';
  });
  if (/^[ \t]*import\b/m.test(body)) fail(`${id}: поддерживается только «import { a, b } from './x.js'» (относительный путь)`);
  const exports = [...body.matchAll(EXPORT_NAME_RE)].map((m) => m[1]);
  const dupExp = exports.filter((n, i) => exports.indexOf(n) !== i);
  if (dupExp.length) fail(`${id}: повторный экспорт ${dupExp.join(', ')}`);
  const code = body.replace(/^export\s+(?=(?:async\s+)?function\b|const\b|class\b)/gm, '');
  return { id, file, imports, exports, code };
}

/** Все .js в папке и подпапках, по алфавиту. */
export function listJs(dir) {
  if (!existsSync(dir)) return [];
  const out = [];
  for (const name of readdirSync(dir).sort()) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...listJs(p));
    else if (/\.js$/.test(name)) out.push(p);
  }
  return out;
}

const varOf = (mod) => `__fc_${mod.id.replace(/[^A-Za-z0-9]/g, '_')}`;

/**
 * Склейка модулей: обход импортов от entries (по порядку) и main (последним, это точка входа интерфейса).
 * Каждый модуль — функция-замыкание, наружу выходит замороженный объект его экспорта; импорт — деструктуризация
 * этого объекта. Модули без main доступны в globalThis.__fcModules (проверки в браузере и отладка).
 * Возвращает { code, order: [id], modules: Map }.
 */
export function bundleModules({ srcDir, entries = [], main }) {
  const modules = new Map();
  const order = [];
  const visit = (file, chain) => {
    if (chain.includes(file)) fail(`циклический импорт: ${[...chain, file].map((f) => relative(srcDir, f).split(sep).join('/')).join(' → ')}`);
    if (modules.has(file)) return modules.get(file);
    if (!existsSync(file)) fail(`нет модуля ${relative(srcDir, file).split(sep).join('/')}${chain.length ? ` (импорт из ${relative(srcDir, chain[chain.length - 1]).split(sep).join('/')})` : ''}`);
    const mod = parseModule(file, srcDir);
    modules.set(file, mod);
    for (const imp of mod.imports) {
      if (main && imp.target === main) fail(`${mod.id}: ${relative(srcDir, main)} — точка входа, его нельзя импортировать`);
      if (!imp.target.startsWith(srcDir + sep)) fail(`${mod.id}: импорт за пределами app/src: ${imp.spec}`);
      const dep = visit(imp.target, [...chain, file]);
      for (const b of imp.bindings) if (!dep.exports.includes(b.name)) fail(`${mod.id} импортирует «${b.name}» из ${dep.id}, а там его нет`);
    }
    order.push(mod);
    return mod;
  };
  for (const f of entries) visit(f, []);
  const mainMod = main ? visit(main, []) : null;

  const wrap = (mod) => {
    const head = mod.imports.map((imp) => {
      const names = imp.bindings.map((b) => (b.local === b.name ? b.name : `${b.name}: ${b.local}`)).join(', ');
      return `const { ${names} } = ${varOf(modules.get(imp.target))};`;
    });
    return [
      `// ===== app/src/${mod.id} (встроено сборкой) =====`,
      `const ${varOf(mod)} = (() => {`,
      ...head,
      mod.code.trim(),
      `return Object.freeze({ ${mod.exports.join(', ')} });`,
      '})();',
    ].join('\n');
  };
  const libs = order.filter((m) => m !== mainMod);
  const registry = `globalThis.__fcModules = Object.freeze({ ${libs.map((m) => `'${m.id}': ${varOf(m)}`).join(', ')} });`;
  const code = [...libs.map(wrap), registry, ...(mainMod ? [wrap(mainMod)] : [])].join('\n\n');
  return { code, order: order.map((m) => m.id), modules };
}

/**
 * «</script» и «<!--» внутри встроенного кода закрыли бы или сломали <script>. Они могут стоять только в строках,
 * шаблонах, регулярных выражениях и комментариях — там замена «<» на «\x3C» смысла кода не меняет.
 */
export const escapeScript = (js) => js.replace(/<(\/script|!--)/gi, '\\x3C$1');

/** Проверка синтаксиса встроенного кода без запуска (strict — как у модуля). */
export function syntaxCheck(code, name, strict) {
  try {
    new vm.Script(`${strict ? '"use strict";' : ''}${code}`, { filename: name });
  } catch (e) {
    fail(`синтаксическая ошибка во встроенном коде ${name}: ${e.message}`);
  }
}

/** JSON для <script type="application/json">: «<» экранируется, поэтому «</script» внутри невозможен. */
export const jsonForScript = (obj, indent) => JSON.stringify(obj, null, indent).replace(/</g, '\\u003c');

/** Хеши sha256 исполняемых встроенных скриптов (без type, text/javascript, module) — для script-src. */
export function scriptHashes(html) {
  const exec = new Set(['', 'text/javascript', 'module']);
  const out = [];
  for (const m of html.matchAll(/<script(\s[^>]*)?>([\s\S]*?)<\/script>/gi)) {
    const type = ((m[1] || '').match(/\stype="([^"]*)"/) || [])[1] || '';
    if (!exec.has(type.toLowerCase())) continue;
    if (/\ssrc=/.test(m[1] || '')) fail('внешний <script src> в собранном файле');
    out.push(`'sha256-${createHash('sha256').update(m[2], 'utf8').digest('base64')}'`);
  }
  return out;
}

/** Политика CSP: только встроенные скрипты по хешам, без eval, сеть — только blob:, data: и адрес оболочки. */
export function buildCsp(hashes) {
  return [
    "default-src 'none'",
    `script-src ${hashes.join(' ')}`,
    "style-src 'unsafe-inline'",
    'font-src data:',
    // 'self' — только иконки манифеста при установке на ПК (браузер загружает их по правилам страницы)
    "img-src 'self' data: blob:",
    `connect-src 'self' blob: data: ${SHELL_ORIGIN}`,
    "worker-src 'self' blob:",
    "manifest-src 'self'",
    "base-uri 'none'",
    "form-action 'none'",
    "object-src 'none'",
  ].join('; ');
}

/** Внешние адреса там, откуда браузер мог бы что-то загрузить (link, src, url(), @import). */
export function externalRefs(html) {
  const found = html.match(/<link\b[^>]*href="(?!#)[^"]*"|\ssrc="(?:https?:)?\/\/[^"]*"|url\(\s*['"]?(?:https?:)?\/\/|@import\b|fonts\.googleapis|fonts\.gstatic/gi);
  return found ? [...new Set(found)] : [];
}

// ---------------------------------------------------------------------
// Шрифт, pdf.js, примеры выписок
// ---------------------------------------------------------------------
// Manrope (SIL OFL 1.1, @fontsource-variable/manrope 5.3.0): вариативный woff2, начертания 200–800.
// latin-ext нужен ради знака ₽ (U+20BD); диапазоны — как в исходном пакете.
const FONT_FACES = [
  { file: 'manrope-cyrillic-wght-normal.woff2', range: 'U+0301,U+0400-045F,U+0490-0491,U+04B0-04B1,U+2116' },
  { file: 'manrope-latin-ext-wght-normal.woff2', range: 'U+0100-02BA,U+02BD-02C5,U+02C7-02CC,U+02CE-02D7,U+02DD-02FF,U+0304,U+0308,U+0329,U+1D00-1DBF,U+1E00-1E9F,U+1EF2-1EFF,U+2020,U+20A0-20AB,U+20AD-20C0,U+2113,U+2C60-2C7F,U+A720-A7FF' },
  { file: 'manrope-latin-wght-normal.woff2', range: 'U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD' },
];

function fontCss(fontDir) {
  if (!existsSync(join(fontDir, 'OFL.txt'))) fail('нет app/vendor/fonts/OFL.txt — лицензия шрифта должна лежать рядом с файлами');
  let bytes = 0;
  const css = FONT_FACES.map(({ file, range }) => {
    const p = join(fontDir, file);
    if (!existsSync(p)) fail(`нет шрифта app/vendor/fonts/${file}`);
    const buf = readFileSync(p);
    if (buf.subarray(0, 4).toString('latin1') !== 'wOF2') fail(`app/vendor/fonts/${file} — не woff2`);
    bytes += buf.length;
    return `@font-face{font-family:'Manrope';font-style:normal;font-weight:200 800;font-display:swap;src:url(data:font/woff2;base64,${buf.toString('base64')}) format('woff2');unicode-range:${range}}`;
  }).join('\n');
  return { css, bytes };
}

// Воркер pdf.js — текстом (не исполняется при загрузке); при первом разборе PDF запускается как Blob-воркер.
// https:// (Android-оболочка) и http://localhost: pdf.js сам создаёт воркер по workerSrc (blob: того же источника).
// file://: источник «null», pdf.js обернул бы адрес в importScripts (понадобился бы blob: в script-src), поэтому
// воркер создаётся здесь и отдаётся готовым портом. В обоих случаях — при первом обращении, не при загрузке.
const PDFJS_GLUE = [
  '(function () {',
  "  var lib = globalThis.pdfjsLib, src = document.getElementById('pdfjs-worker');",
  '  if (!lib || !src) return;',
  '  var opts = lib.GlobalWorkerOptions, url = null, port = null;',
  "  var workerUrl = function () { return url || (url = URL.createObjectURL(new Blob([src.textContent], { type: 'text/javascript' }))); };",
  "  if (location.protocol === 'file:') {",
  "    Object.defineProperty(opts, 'workerPort', { configurable: true, enumerable: true,",
  '      get: function () { return port || (port = new Worker(workerUrl())); }, set: function (v) { port = v; } });',
  '  } else {',
  "    Object.defineProperty(opts, 'workerSrc', { configurable: true, enumerable: true,",
  '      get: workerUrl, set: function (v) { url = v; } });',
  '  }',
  '})();',
].join('\n');

function pdfjsBlocks(dir, warn) {
  const first = (names) => names.map((n) => join(dir, n)).find((p) => existsSync(p)) || null;
  const libFile = first(['pdf.min.js', 'pdf.js', 'build/pdf.min.js', 'build/pdf.js']);
  const workerFile = first(['pdf.worker.min.js', 'pdf.worker.js', 'build/pdf.worker.min.js', 'build/pdf.worker.js']);
  if (!libFile || !workerFile) {
    if (libFile || workerFile) warn('в app/vendor/pdfjs нет пары «библиотека + воркер» — pdf.js не встроен');
    return { blocks: [], info: 'pdf.js нет', license: null };
  }
  if (!existsSync(join(dir, 'LICENSE'))) fail('нет app/vendor/pdfjs/LICENSE — лицензия pdf.js должна лежать рядом с файлами');
  const lib = escapeScript(readText(libFile));
  const worker = escapeScript(readText(workerFile));
  syntaxCheck(lib, 'app/vendor/pdfjs (библиотека)', false);
  syntaxCheck(worker, 'app/vendor/pdfjs (воркер)', false);
  const version = (lib.match(/version\s*=\s*"(\d+\.\d+\.\d+)"/) || lib.match(/apiVersion:"(\d+\.\d+\.\d+)"/) || [])[1] || '?';
  const notice = pdfjsNotice(lib);
  if (!notice) warn('в шапке pdf.js нет уведомления о лицензии (@licstart … @licend) — в «Лицензиях» будет только текст Apache-2.0');
  return {
    blocks: [
      `<script type="text/js-worker" id="pdfjs-worker">${worker}</script>`,
      `<script id="pdfjs-lib">${lib}</script>`,
      `<script>${PDFJS_GLUE}</script>`,
    ],
    info: `pdf.js ${version}: ${kb(lib.length)} + воркер ${kb(worker.length)}`,
    license: { lib: 'pdfjs', version, text: [notice, readText(join(dir, 'LICENSE')).trim()].filter(Boolean).join(`\n\n${'-'.repeat(40)}\n\n`) },
  };
}

// ---------------------------------------------------------------------
// Лицензии открытого ПО: тексты встраиваются в файл, потому что app/index.html и APK распространяются без папки
// app/vendor (Apache-2.0, п. 4a: передать получателю копию лицензии; SIL OFL 1.1: лицензия — с каждой копией шрифта).
// Экран «Лицензии открытого ПО» в «О приложении» и в левой панели ПК читает их из <template id="licenses">, без сети.
// ---------------------------------------------------------------------
/** Уведомление из шапки pdf.js (@licstart … @licend): строка copyright и условия Apache-2.0; '' — шапки нет. */
export function pdfjsNotice(lib) {
  const m = String(lib).match(/^\s*\/\*([\s\S]*?)\*\//);
  if (!m || !/@licstart/.test(m[1])) return '';
  return m[1].split('\n').map((l) => l.replace(/^\s*\*\s?/, '').trimEnd())
    .filter((l) => !/@lic(?:start|end)|JavaScript code in this page/.test(l)).join('\n').trim();
}

/** <template id="licenses">: по <pre data-lib> на библиотеку, текст экранирован для HTML. items — [{ lib, version, text }]. */
export function licensesBlock(items) {
  const escHtml = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const pres = items.filter(Boolean).map(({ lib, version, text }) => {
    if (!/^[a-z0-9-]+$/.test(lib)) fail(`лицензия: неверный код библиотеки «${lib}»`);
    const ver = version && /^[0-9A-Za-z.+-]+$/.test(version) ? ` data-version="${version}"` : '';
    return `<pre data-lib="${lib}"${ver}>${escHtml(text)}</pre>`;
  });
  return `<template id="licenses">${pres.join('')}</template>`;
}

const MIME_BY_EXT = { pdf: 'application/pdf', csv: 'text/csv', txt: 'text/plain' };
const SAMPLE_SKIP = new Set(['truth', 'pii', 'expected', 'expect', 'answer', 'inApp']);

/** Примеры выписок для «Попробовать на примере»: manifest.json → [{ id, file, mime, size, b64, …подписи }]. */
export function readSamples(dir, warn = () => {}) {
  const manifest = join(dir, 'manifest.json');
  if (!existsSync(manifest)) return null;
  let man;
  try { man = JSON.parse(readText(manifest)); } catch (e) { fail(`app/samples/statements/manifest.json: ${e.message}`); }
  const list = Array.isArray(man) ? man : man.samples || man.statements || man.files || man.items || [];
  if (!Array.isArray(list)) fail('manifest.json: ожидается массив примеров (или поле samples / statements / files)');
  return list.filter((s) => s && s.inApp === true).map((s, i) => {
    const file = s.file || s.path || s.name;
    if (!file || typeof file !== 'string') fail(`manifest.json: у примера №${i + 1} нет поля file`);
    const p = resolve(dir, file);
    if (!p.startsWith(dir + sep) || !existsSync(p)) fail(`manifest.json: нет файла ${file}`);
    const buf = readFileSync(p);
    if (buf.length > 2 * 1024 * 1024) warn(`пример ${file} больше 2 МБ — app/index.html заметно вырастет`);
    const meta = {};
    for (const [k, v] of Object.entries(s)) if (!SAMPLE_SKIP.has(k) && v !== null && typeof v !== 'object') meta[k] = v;
    const ext = file.toLowerCase().split('.').pop();
    return { ...meta, id: String(s.id || file.replace(/\.[^.]+$/, '')), file: file.split('/').pop(), mime: s.mime || MIME_BY_EXT[ext] || 'application/octet-stream', size: buf.length, b64: buf.toString('base64') };
  });
}

// ---------------------------------------------------------------------
// Сборка app/index.html
// ---------------------------------------------------------------------
const PLACEHOLDERS = ['@CSP@', '/*@FONTS@*/', '/*@CSS@*/', '@BANK_API@', '@CALENDAR@', '@COPY@', '<!--@LICENSES@-->', '<!--@VENDOR@-->', '/*@SCRIPT@*/'];
// ключи текстов, которые интерфейс выбирает строковыми литералами (тернарный оператор и т. п.)
const KEY_PREFIX = /'((?:app|load|common|sheet|hdr|tab|nav|month|cal|found|manual|day|offer|offers|savings|why|year|add|settings|about|api|score|panel|try|toast|err|aria|cat|acc|mode|import|mydata|consent|onb|scn|scenario|purchase)\.[a-z0-9_]+(?:\.[a-z0-9_]+)*)'/g;

/** Собирает app/index.html в памяти: { html, summary, warnings }. */
export function build({ root = ROOT } = {}) {
  const app = join(root, 'app');
  const src = join(app, 'src');
  const warnings = [];
  const warn = (msg) => warnings.push(msg);

  // модули: без DOM и мост — даже если интерфейс их ещё не импортирует; app.js — точка входа, последним
  const entries = [join(src, 'model.js'), join(src, 'categories.js'), ...listJs(join(src, 'statement')), join(src, 'bridge.js')].filter((p) => existsSync(p));
  const bundle = bundleModules({ srcDir: src, entries, main: join(src, 'app.js') });
  const script = escapeScript(bundle.code);
  syntaxCheck(script, 'app/src (склейка модулей)', true);

  const api = JSON.parse(readText(join(root, 'data', 'mock-bank-api.json')));
  const cal = JSON.parse(readText(join(root, 'data', 'production-calendar-2026.json')));
  const { copy, dup } = parseCopy(readText(join(app, 'copy.md')));
  // ключи текстов ищутся в интерфейсе и в модуле сценариев: модуль возвращает ключи строк, интерфейс подставляет тексты
  const appSrc = [join(src, 'app.js'), join(src, 'scenarios.js')].filter((p) => existsSync(p)).map(readText).join('\n');
  const css = readText(join(src, 'styles.css'));
  const tpl = readText(join(src, 'template.html'));

  // все статические ключи из app.js и scenarios.js есть в copy.md — и в вызовах t()/te(), и в строковых литералах
  // вида 'экран.блок.элемент'; у лимита трат — ещё и вариант «_from» (C-36)
  const used = new Set([...appSrc.matchAll(/\bte?\(\s*'([a-z0-9_.]+)'/g)].map((m) => m[1]));
  for (const m of appSrc.matchAll(KEY_PREFIX)) used.add(m[1]);
  for (const m of appSrc.matchAll(/\bcut(?:Title|Key)\([^,]+,\s*'([a-z0-9_.]+)'/g)) { used.add(m[1]); used.add(`${m[1]}_from`); }
  const missing = [...used].filter((k) => !(k in copy.t));
  if (missing.length) fail(`в app/copy.md нет ключей: ${missing.join(', ')}`);
  if (copy.months.length !== 12 || copy.weekdays.length !== 7) fail('словари месяцев и дней недели в app/copy.md не разобраны');
  if (copy.months.some((m) => !m.name || !m.gen || !m.prep || !m.dat)) fail('в словаре месяцев app/copy.md (17.3) пустая форма месяца');
  for (const k of ['short', 'payout', 'payment', 'busy', 'quiet', 'off', 'normal']) if (!copy.chars[k]) fail(`нет подписи характера дня «${k}»`);
  if (dup.length) warn(`ключи с разными текстами в app/copy.md: ${dup.join(', ')}`);
  if (/<\/style/i.test(css)) fail('в стилях есть «</style»');

  const font = fontCss(join(app, 'vendor', 'fonts'));
  const pdf = pdfjsBlocks(join(app, 'vendor', 'pdfjs'), warn);
  const samples = readSamples(join(app, 'samples', 'statements'), warn);
  const vendor = [...pdf.blocks];
  if (samples) vendor.push(`<script type="application/json" id="statement-samples">${jsonForScript(samples)}</script>`);
  // лицензии встроенного кода и шрифта: pdf.js — уведомление из шапки и Apache-2.0, Manrope — OFL.txt (copyright и SIL OFL 1.1)
  const licenseItems = [pdf.license, { lib: 'manrope', version: '', text: readText(join(app, 'vendor', 'fonts', 'OFL.txt')).trim() }].filter(Boolean);
  const licenses = licensesBlock(licenseItems);

  for (const ph of PLACEHOLDERS) {
    const n = tpl.split(ph).length - 1;
    if (n !== 1) fail(`template.html: метка ${ph} должна встречаться один раз (найдено ${n})`);
  }
  // сначала тексты шаблона ({{ключ}} из copy.md), потом вставки — чтобы не трогать код и данные
  let html = tpl
    .replace(/\{\{([a-z0-9_.]+)\}\}/g, (_, k) => {
      if (!(k in copy.t)) fail(`template.html: нет ключа ${k}`);
      return copy.t[k].replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    })
    .replace('<!--@LICENSES@-->', () => licenses)
    .replace('/*@FONTS@*/', () => font.css)
    .replace('/*@CSS@*/', () => css.trim())
    .replace('@BANK_API@', () => jsonForScript(api, 2))
    .replace('@CALENDAR@', () => jsonForScript(cal, 2))
    .replace('@COPY@', () => jsonForScript(copy))
    .replace('<!--@VENDOR@-->', () => vendor.join('\n'))
    .replace('/*@SCRIPT@*/', () => `\n${script}\n`);
  html = html.replace('@CSP@', () => buildCsp(scriptHashes(html)));

  const outside = externalRefs(html);
  if (outside.length) fail(`внешний адрес в собранном файле: ${outside.slice(0, 3).join(' | ')}`);

  const summary = `app/index.html — ${kb(Buffer.byteLength(html))}; модулей ${bundle.order.length} (${bundle.order.join(', ')}); `
    + `текстов ${Object.keys(copy.t).length}, ключей в интерфейсе ${used.size}; операций в API ${api.transactions.length}; `
    + `шрифт ${kb(font.bytes)}; ${pdf.info}; примеров выписок ${samples ? samples.length : 0}; `
    + `лицензии: ${licenseItems.map((x) => x.lib).join(', ')}`;
  return { html, summary, warnings };
}

// ---------------------------------------------------------------------
// Запуск из командной строки
// ---------------------------------------------------------------------
const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const out = join(APP, 'index.html');
  try {
    const { html, summary, warnings } = build();
    for (const w of warnings) console.warn(`build: предупреждение — ${w}`);
    if (process.argv.includes('--check')) {
      const current = existsSync(out) ? readFileSync(out, 'utf8').replace(/\r\n?/g, '\n') : '';
      if (current !== html) { console.error('build: app/index.html устарел — запустите «npm run build»'); process.exit(1); }
      console.log(`build: проверено, ${summary}`);
    } else {
      writeFileSync(out, html);
      console.log(`build: ${summary}`);
    }
  } catch (e) {
    if (!(e instanceof BuildError)) throw e;
    console.error(`build: ошибка — ${e.message}`);
    process.exit(1);
  }
}
