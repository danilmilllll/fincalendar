// Тесты моста с Android-оболочкой (app/src/bridge.js): npm test (tools/ci/run-tests.mjs) или node --test app/test/bridge.test.mjs
// Оболочку и fetch заменяют заглушки — браузер и Android для проверки не нужны.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as B from '../src/bridge.js';

const pdfBytes = new TextEncoder().encode('%PDF-1.4\n%заглушка\n');
const okResponse = (bytes, type = 'application/pdf') => ({
  ok: true,
  headers: { get: (h) => (h.toLowerCase() === 'content-type' ? type : null) },
  arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
});
const flush = () => new Promise((r) => setTimeout(r, 0));

test('Вне Android: FinNative нет — платформа web, выбор приложения банка не открывается, версии нет', () => {
  const win = {};
  assert.equal(B.hasNative(win), false);
  assert.equal(B.platform(win), 'web');
  assert.equal(B.openBankApps(win), false);
  assert.equal(B.appVersion(win), null);
  assert.equal(B.platform({ matchMedia: () => ({ matches: true }) }), 'pwa', 'установленное приложение на ПК');
});

test('В оболочке: platform, version и openBankApps вызывают методы FinNative', () => {
  let opened = 0;
  const win = { FinNative: { platform: () => 'android', version: () => '3.0.0', openBankApps: () => { opened += 1; } } };
  assert.equal(B.hasNative(win), true);
  assert.equal(B.platform(win), 'android');
  assert.equal(B.appVersion(win), '3.0.0');
  assert.equal(B.openBankApps(win), true);
  assert.equal(opened, 1);
});

test('Адрес файла: только https://appassets.androidplatform.net/__shared__/<id>, чужой путь не подставить', () => {
  assert.equal(B.sharedFileUrl('a1B2_c3-d4'), 'https://appassets.androidplatform.net/__shared__/a1B2_c3-d4');
  for (const bad of ['../index.html', 'a/b', '', 'x'.repeat(65), 'id?x=1', 42]) {
    assert.throws(() => B.sharedFileUrl(bad), (e) => e instanceof B.BridgeError && e.code === 'bad_meta', String(bad));
  }
});

test('Метаданные: имя без пути, тип по расширению при octet-stream, предел размера', () => {
  const m = B.normalizeSharedMeta({ id: 'f1', name: '/storage/emulated/0/Download/statement.pdf', mime: 'application/octet-stream', size: 1200 });
  assert.deepEqual(m, { id: 'f1', name: 'statement.pdf', mime: 'application/pdf', size: 1200 });
  assert.equal(B.normalizeSharedMeta({ id: 'f2', name: 'ops.CSV' }).mime, 'text/csv');
  assert.throws(() => B.normalizeSharedMeta({ id: 'f3', size: B.MAX_FILE_BYTES + 1 }), (e) => e.code === 'too_large');
  assert.throws(() => B.normalizeSharedMeta(null), (e) => e.code === 'bad_meta');
});

test('onSharedFile: один запрос к оболочке, байты уходят подписчику; до подписки файл ждёт в очереди', async () => {
  const calls = [];
  const win = {};
  const fetchFn = async (url, init) => { calls.push([url, init.cache, init.credentials]); return okResponse(pdfBytes); };
  const bridge = B.installBridge({ win, fetchFn });
  assert.equal(typeof win.FinApp.onSharedFile, 'function');
  assert.equal(win.FinApp.onSharedFile({ id: 'abc', name: 'statement.pdf', mime: 'application/pdf', size: pdfBytes.length }), true);
  await flush();
  assert.equal(bridge.pending(), 1, 'файл ждёт подписки интерфейса');
  const got = [];
  bridge.onFile((f) => got.push(f));
  assert.equal(bridge.pending(), 0);
  assert.equal(got.length, 1);
  assert.deepEqual([...got[0].bytes], [...pdfBytes]);
  assert.equal(got[0].name, 'statement.pdf');
  assert.equal(got[0].mime, 'application/pdf');
  assert.equal(got[0].source, 'share');
  assert.deepEqual(calls, [['https://appassets.androidplatform.net/__shared__/abc', 'no-store', 'omit']]);
  bridge.uninstall();
  assert.equal(win.FinApp.onSharedFile, undefined, 'мост снят');
});

test('onSharedFile: неверные метаданные — false и ошибка bad_meta; сбой оболочки — fetch_failed; пустой файл — empty', async () => {
  const errors = [];
  let mode = 'fail';
  const fetchFn = async () => (mode === 'fail' ? { ok: false } : okResponse(new Uint8Array(0)));
  const win = { FinApp: { keep: 1 } };
  const bridge = B.installBridge({ win, fetchFn });
  bridge.onError((e) => errors.push(e.code));
  assert.equal(win.FinApp.keep, 1, 'другие поля FinApp сохраняются');
  assert.equal(win.FinApp.onSharedFile({ id: '../../etc' }), false);
  assert.equal(win.FinApp.onSharedFile({ id: 'ok1' }), true);
  await flush();
  mode = 'empty';
  win.FinApp.onSharedFile({ id: 'ok2' });
  await flush();
  assert.deepEqual(errors, ['bad_meta', 'fetch_failed', 'empty']);
  bridge.uninstall();
});

test('Файл из поля выбора: тот же вид, что из оболочки, source: picker', async () => {
  const file = { name: 'C:\\fakepath\\ops.csv', type: '', size: 5, arrayBuffer: async () => new TextEncoder().encode('a;b\n').buffer };
  const f = await B.readPickedFile(file);
  assert.equal(f.name, 'ops.csv');
  assert.equal(f.mime, 'text/csv');
  assert.equal(f.source, 'picker');
  assert.equal(f.size, 4);
  await assert.rejects(B.readPickedFile({ name: 'big.pdf', size: B.MAX_FILE_BYTES + 1, arrayBuffer: async () => new ArrayBuffer(0) }), (e) => e.code === 'too_large');
});

test('Параметры адреса: проверочные (?today=, ?api=fail, ?debug=1, ?offers=v1) — только с диска и с локального адреса', () => {
  const at = (href) => { const u = new URL(href); return { protocol: u.protocol, hostname: u.hostname, search: u.search }; };
  const q = '?today=2026-01-05&api=fail&debug=1&offers=v1&hints=0';
  for (const href of [`file:///C:/fincalendar/app/index.html${q}`, `http://127.0.0.1:8787/index.html${q}`, `http://localhost:8787/${q}`]) {
    const p = B.launchParams(at(href));
    assert.deepEqual({ ...p }, { local: true, today: '2026-01-05', failApi: true, debug: true, offersV1: true, noHints: true }, href);
    assert.ok(Object.isFrozen(p), 'параметры не меняются после запуска');
  }
  // Android-оболочка и любой другой адрес: проверочные параметры не действуют, ?hints=0 (юзабилити-тест) — действует
  for (const href of [`${B.SHELL_ORIGIN}/index.html${q}`, `https://example.org/fincalendar/${q}`, `http://127.0.0.1.example.org/${q}`]) {
    assert.deepEqual({ ...B.launchParams(at(href)) }, { local: false, today: null, failApi: false, debug: false, offersV1: false, noHints: true }, href);
  }
  assert.equal(B.launchParams(at('file:///x/index.html?today=11.10.2026')).today, null, 'дата — только ГГГГ-ММ-ДД');
  assert.equal(B.launchParams(at('file:///x/index.html')).noHints, false);
  assert.equal(B.isLocalPage(null), false);
  assert.equal(B.isLocalPage(at(`${B.SHELL_ORIGIN}/index.html`)), false);
});
