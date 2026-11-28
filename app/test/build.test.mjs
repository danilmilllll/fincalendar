// Тесты сборки app/build.mjs: склейка модулей, ограничения contracts.md (раздел 2), экранирование, CSP.
// npm test (tools/ci/run-tests.mjs) или node --test app/test/build.test.mjs — сборщик импортируется без запуска, полная сборка идёт в памяти (app/index.html не пишется).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync, mkdirSync, readdirSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import * as B from '../build.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));

/** Временная папка с модулями { 'имя.js': 'код' }; возвращает путь. */
function fixture(files) {
  const dir = mkdtempSync(join(tmpdir(), 'fc-build-'));
  for (const [name, code] of Object.entries(files)) {
    const p = join(dir, name);
    mkdirSync(join(p, '..'), { recursive: true });
    writeFileSync(p, code);
  }
  return dir;
}
const bundleOf = (dir, entries, main) => B.bundleModules({ srcDir: dir, entries: entries.map((f) => join(dir, f)), main: main && join(dir, main) });

test('Склейка: порядок зависимостей, своя область видимости у каждого модуля, импорт с переименованием, реестр __fcModules', () => {
  const dir = fixture({
    'a.js': "const helper = () => 'a';\nexport function fromA() { return helper(); }\nexport const A = 1;\n",
    'lib/b.js': "import { fromA as viaA, A } from '../a.js';\nconst helper = () => 'b';\nexport function fromB() { return viaA() + helper() + A; }\n",
    'main.js': "import { fromB } from './lib/b.js';\nconst helper = 'main';\nglobalThis.result = fromB() + helper;\n",
  });
  try {
    const out = bundleOf(dir, ['lib/b.js'], 'main.js');
    assert.deepEqual(out.order, ['a.js', 'lib/b.js', 'main.js']);
    const ctx = {};
    vm.runInNewContext(`"use strict";${out.code}`, ctx);
    assert.equal(ctx.result, 'ab1main', 'одноимённые внутренние функции модулей не мешают друг другу');
    assert.deepEqual(Object.keys(ctx.__fcModules), ['a.js', 'lib/b.js']);
    assert.ok(Object.isFrozen(ctx.__fcModules['a.js']), 'экспорт модуля заморожен');
    assert.equal(ctx.__fcModules['lib/b.js'].fromB(), 'ab1');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Ограничения модулей: цикл, export default, импорт по умолчанию и не относительный, импорт несуществующего имени — ошибка сборки', () => {
  const cases = [
    [{ 'x.js': "import { y } from './y.js';\nexport const x = 1;\n", 'y.js': "import { x } from './x.js';\nexport const y = 2;\n" }, /циклический импорт/],
    [{ 'x.js': 'export default function f() {}\n' }, /допускаются только/],
    [{ 'x.js': "import y from './y.js';\nexport const x = 1;\n", 'y.js': 'export const y = 1;\n' }, /поддерживается только/],
    [{ 'x.js': "import { readFileSync } from 'node:fs';\nexport const x = 1;\n" }, /поддерживается только/],
    [{ 'x.js': "import { z } from './y.js';\nexport const x = 1;\n", 'y.js': 'export const y = 1;\n' }, /а там его нет/],
    [{ 'x.js': "export const x = () => import('./y.js');\n" }, /динамический import/],
    [{ 'x.js': 'export let x = 1;\n' }, /export let/],
  ];
  for (const [files, re] of cases) {
    const dir = fixture(files);
    try {
      assert.throws(() => bundleOf(dir, ['x.js']), (e) => e instanceof B.BuildError && re.test(e.message), re.source);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

test('Экранирование: «</script» и «<!--» во встроенном коде заменены, смысл строк не меняется', () => {
  const code = "globalThis.s = '</script><!-- x' + `</SCRIPT>`; globalThis.r = /<!--/.test('<!--');";
  const esc = B.escapeScript(code);
  assert.ok(!/<\/script|<!--/i.test(esc), 'в тексте не осталось опасных последовательностей');
  const ctx = {};
  vm.runInNewContext(esc, ctx);
  assert.equal(ctx.s, '</script><!-- x</SCRIPT>');
  assert.equal(ctx.r, true);
  const json = B.jsonForScript({ a: '</script>' });
  assert.ok(!json.includes('<'), 'в JSON для <script> нет «<»');
  assert.equal(JSON.parse(json).a, '</script>', 'данные не меняются');
});

test('CSP: хеши только исполняемых встроенных скриптов; политика без unsafe-eval и unsafe-inline для скриптов, сеть — blob:, data: и адрес оболочки', () => {
  const html = '<script>a()</script><script type="application/json">{"b":1}</script><script type="module">c()</script><script type="text/js-worker">d()</script>';
  const sha = (s) => `'sha256-${createHash('sha256').update(s).digest('base64')}'`;
  assert.deepEqual(B.scriptHashes(html), [sha('a()'), sha('c()')]);
  assert.throws(() => B.scriptHashes('<script src="https://example.org/x.js"></script>'), B.BuildError);
  const csp = B.buildCsp([sha('a()')]);
  assert.match(csp, /^default-src 'none'; script-src 'sha256-[^']+'; /);
  assert.ok(!/unsafe-eval/.test(csp));
  assert.ok(!/script-src[^;]*unsafe-inline/.test(csp));
  assert.ok(csp.includes(`connect-src 'self' blob: data: ${B.SHELL_ORIGIN};`));
  assert.deepEqual(B.externalRefs('<link rel="stylesheet" href="https://fonts.googleapis.com/css2">'), ['<link rel="stylesheet" href="https://fonts.googleapis.com/css2"']);
  assert.deepEqual(B.externalRefs('<svg xmlns="http://www.w3.org/2000/svg"></svg>'), [], 'пространство имён SVG — не загрузка');
});

test('Полная сборка в памяти: CSP совпадает с хешами скриптов страницы, внешних адресов нет, данные, тексты, шрифт и модули встроены', () => {
  const { html, warnings } = B.build({ root: ROOT });
  const csp = (html.match(/<meta http-equiv="Content-Security-Policy" content="([^"]+)">/) || [])[1];
  assert.ok(csp, 'есть <meta> с CSP');
  const inPolicy = csp.match(/'sha256-[^']+'/g);
  assert.deepEqual(inPolicy, B.scriptHashes(html), 'каждый исполняемый скрипт разрешён своим хешем');
  assert.deepEqual(B.externalRefs(html), []);
  assert.ok(!/fonts\.googleapis|fonts\.gstatic/.test(html), 'Google Fonts нет');
  for (const id of ['bank-api', 'calendar-2026', 'copy-ru']) assert.ok(html.includes(`<script type="application/json" id="${id}">`), id);
  assert.match(html, /@font-face\{font-family:'Manrope';[^}]*src:url\(data:font\/woff2;base64,/);
  assert.ok(html.includes('globalThis.__fcModules = Object.freeze({'), 'реестр модулей');
  assert.ok(html.includes("'bridge.js': __fc_bridge_js"), 'мост встроен, хотя интерфейс его ещё не вызывает');
  assert.ok(Array.isArray(warnings));
});

test('Тексты: словарь месяцев с дательным падежом («изменение к августу»); после слова «минус» — сумма без второго знака «−»', () => {
  const { copy } = B.parseCopy(B.readText(join(ROOT, 'app', 'copy.md')));
  assert.deepEqual(copy.months.map((m) => m.dat), ['январю', 'февралю', 'марту', 'апрелю', 'маю', 'июню', 'июлю', 'августу', 'сентябрю', 'октябрю', 'ноябрю', 'декабрю']);
  // {min} и {min_after} — остаток со знаком: «возможен минус до {min} ₽» дал бы «минус до −14 137 ₽»; после «минус» — {deficit}
  const signed = Object.entries(copy.t).filter(([, s]) => /минус[\s ]+(?:—[\s ]+)?(?:[а-яё]+[\s ]+)?до[\s ]+\{(?:min|min_after|balance|acc_balance)\}/i.test(s)).map(([k]) => k);
  assert.deepEqual(signed, []);
  for (const k of ['offers.dead_ends', 'offer.income_save.none', 'month.gap.move.partial', 'month.big.split.partial']) assert.match(copy.t[k], /\{deficit\}/, k);
  // подписи к значкам изменения категорий и их чтение экранным диктором (copy.md, 18.1 и 14)
  for (const k of ['cat.delta.caption_cur', 'cat.delta.caption', 'cat.delta.less_cur', 'cat.delta.more_cur', 'cat.delta.less', 'cat.delta.more', 'aria.cat_row_delta', 'aria.cat_row_lt1_delta']) assert.ok(copy.t[k], k);
  assert.match(copy.t['aria.cat_row_delta'], /\{change\}$/);
});

test('Лицензии открытого ПО: полные тексты Apache-2.0 (pdf.js) и SIL OFL 1.1 (Manrope) встроены в app/index.html', () => {
  const unescape = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
  const norm = (s) => s.replace(/\r\n?/g, '\n').trim();
  const apache = norm(B.readText(join(ROOT, 'app', 'vendor', 'pdfjs', 'LICENSE')));
  const ofl = norm(B.readText(join(ROOT, 'app', 'vendor', 'fonts', 'OFL.txt')));
  assert.match(apache, /Apache License\s+Version 2\.0/);
  assert.match(ofl, /SIL OPEN FONT LICENSE Version 1\.1/);
  const built = B.build({ root: ROOT }).html;
  // и сборка в памяти, и файл в репозитории (его же копирует Android-оболочка)
  for (const [where, html] of [['сборка', built], ['app/index.html', B.readText(join(ROOT, 'app', 'index.html'))]]) {
    const tpl = (html.match(/<template id="licenses">([\s\S]*?)<\/template>/) || [])[1];
    assert.ok(tpl, `${where}: есть <template id="licenses">`);
    const pre = (lib) => unescape((tpl.match(new RegExp(String.raw`<pre data-lib="${lib}"[^>]*>([\s\S]*?)</pre>`)) || [])[1] || '');
    assert.ok(pre('pdfjs').includes(apache), `${where}: полный текст Apache-2.0`);
    assert.match(pre('pdfjs'), /^Copyright \d{4} Mozilla Foundation/, `${where}: уведомление pdf.js с copyright`);
    assert.match(tpl, /<pre data-lib="pdfjs" data-version="\d+\.\d+\.\d+">/, `${where}: версия pdf.js`);
    assert.equal(pre('manrope').trim(), ofl, `${where}: полный текст OFL.txt`);
  }
  assert.ok(built.indexOf('<template id="licenses">') < built.indexOf('<script type="module">'), 'тексты лицензий — разметка, не код');
  assert.equal(B.pdfjsNotice('/* без лицензии */ var a = 1;'), '');
  assert.equal(B.licensesBlock([{ lib: 'x', version: '1.0', text: 'a < b & c' }]), '<template id="licenses"><pre data-lib="x" data-version="1.0">a &lt; b &amp; c</pre></template>');
  assert.throws(() => B.licensesBlock([{ lib: 'x"><script>', version: '', text: '' }]), B.BuildError);
});

/*
 * Внешняя копия репозитория — без кодов внутренних проверок: ни в коде, ни в текстах, тестах, инструментах проверки,
 * ни в собранном файле (его же копирует Android-оболочка). Ссылки — на разделы спецификации и текстов: «(mvp-v3-spec, 3.4)»,
 * «(copy.md, 25.5)», а не на коды замечаний и номера решений. Шаблоны собраны из частей, чтобы этот файл не находил сам себя.
 */
const INTERNAL_REFS = [
  new RegExp(['\\(', '(?:U|J|T|P|E)-\\d+'].join('')),
  new RegExp(['\\b[UJTPE]', '-\\d+:'].join('')),
  new RegExp(['замечани[еяй] ', '[A-Z]-\\d'].join(''), 'i'),
  new RegExp(['решени[еяю] ', '\\d'].join(''), 'i'),
  new RegExp(['раунд[а-я]* ', '\\d'].join(''), 'i'),
];
const TEXT_EXT = /\.(?:m?js|py|md|json|html|css|txt|webmanifest|ya?ml)$/;
function textFiles(rel) {
  const out = [];
  const walk = (dir) => {
    for (const name of readdirSync(join(ROOT, dir))) {
      const p = `${dir}/${name}`;
      if (statSync(join(ROOT, p)).isDirectory()) { if (name !== '__pycache__' && name !== 'node_modules') walk(p); }
      else if (TEXT_EXT.test(name)) out.push(p);
    }
  };
  walk(rel);
  return out;
}
const refHits = (where, text) => text.split('\n').flatMap((line, i) => (INTERNAL_REFS.some((r) => r.test(line)) ? [`${where}:${i + 1}: ${line.trim().slice(0, 140)}`] : []));
/** Модуль разбора выписок и его тесты ведёт отдельный разработчик: коды в них — отдельной строкой отчёта. */
const parserOwned = (f) => /^app\/src\/statement\/|^app\/test\/statement[^/]*\.test\.mjs$/.test(f);
const SOURCES = [...textFiles('app/src'), 'app/copy.md', 'app/sw.js', 'app/build.mjs', 'app/manifest.webmanifest', ...textFiles('app/test'), ...textFiles('qa/tools')];
/** Собранный файл без встроенного pdf.js: в минифицированном коде библиотеки встречаются условные выражения, похожие на код. */
const builtText = (html) => html.replace(/<script type="text\/js-worker" id="pdfjs-worker">[\s\S]*?<\/script>/, '').replace(/<script id="pdfjs-lib">[\s\S]*?<\/script>/, '');
const parserLines = new Set(SOURCES.filter(parserOwned).flatMap((f) => B.readText(join(ROOT, f)).split('\n').map((l) => l.trim()).filter(Boolean)));
const builtHits = [['сборка', B.build({ root: ROOT }).html], ['app/index.html', B.readText(join(ROOT, 'app', 'index.html'))]]
  .flatMap(([where, html]) => builtText(html).split('\n').flatMap((line, i) => (INTERNAL_REFS.some((r) => r.test(line)) ? [{ where: `${where}:${i + 1}`, line: line.trim() }] : [])));
const parserHits = [...SOURCES.filter(parserOwned).flatMap((f) => refHits(f, B.readText(join(ROOT, f)))),
  ...builtHits.filter((h) => parserLines.has(h.line)).map((h) => `${h.where}: ${h.line.slice(0, 140)}`)];

test('Коды внутренних замечаний и номера решений не попадают в код, тексты, тесты, инструменты проверки и собранный файл', () => {
  const hits = [...SOURCES.filter((f) => !parserOwned(f)).flatMap((f) => refHits(f, B.readText(join(ROOT, f)))),
    ...builtHits.filter((h) => !parserLines.has(h.line)).map((h) => `${h.where}: ${h.line.slice(0, 140)}`)];
  assert.deepEqual(hits, []);
  for (const r of INTERNAL_REFS) assert.ok(!r.test('(mvp-v3-spec, 3.4; C-17, И-4, Д-19, СЦ-30, Р-15)'), `ссылки на разделы спецификации — не коды: ${r}`);
  assert.ok(INTERNAL_REFS.some((r) => r.test(['текст ', '(', 'U-23)'].join(''))), 'код в скобках находится');
});

// пока в модуле разбора выписок есть коды, проверка его файлов отмечена «todo» и печатает найденное
test('Коды внутренних замечаний — и в модуле разбора выписок', { todo: parserHits.length ? `убрать в модуле разбора выписок: ${parserHits.join('; ')}` : false }, () => {
  assert.deepEqual(parserHits, []);
});
