// Тесты сборки app/build.mjs: склейка модулей, ограничения contracts.md (раздел 2), экранирование, CSP.
// node --test app/test/ — сборщик импортируется без запуска, полная сборка идёт в памяти (app/index.html не пишется).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync, mkdirSync } from 'node:fs';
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
