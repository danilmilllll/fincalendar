#!/usr/bin/env node
// npm test — тесты приложения app/test/*.test.mjs на встроенном модуле node:test, без зависимостей.
//
//   npm test                                    все файлы app/test/*.test.mjs по алфавиту
//   npm test -- app/test/a.test.mjs b.test.mjs  только перечисленные файлы (путь от корня или имя в app/test)
//   npm test -- --verbose                       полный вывод TAP каждого файла
//
// Каждый файл запускается отдельным процессом Node — тесты изолированы друг от друга, как в node --test, — и вывод
// одинаков на Node 18–24: итог считается по выводу TAP каждого файла. (node --test в Node 18 печатает в итоге
// «# tests 13» — число файлов, а не тестов.) Тест — вызов test() верхнего уровня; проверки внутри t.test()
// входят в свой тест. У упавшего файла печатается весь его вывод. Код возврата 1 — есть ошибка.
import { spawn } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { cpus } from 'node:os';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const TEST_DIR = join(ROOT, 'app', 'test');
const TIMEOUT_MS = Number(process.env.FINCAL_TEST_TIMEOUT_MS) || 10 * 60 * 1000;

const args = process.argv.slice(2);
const verbose = args.includes('--verbose');
const names = args.filter((a) => a !== '--verbose');

function plural(n, one, few, many) {
  const m10 = n % 10, m100 = n % 100;
  if (m10 === 1 && m100 !== 11) return one;
  if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return few;
  return many;
}
const tests = (n) => `${n} ${plural(n, 'тест', 'теста', 'тестов')}`;
const inFiles = (n) => `в ${n} ${n % 10 === 1 && n % 100 !== 11 ? 'файле' : 'файлах'}`;
const seconds = (ms) => `${(ms / 1000).toFixed(1).replace('.', ',')} с`;

function resolveFiles() {
  if (!names.length) {
    if (!existsSync(TEST_DIR)) return [];
    return readdirSync(TEST_DIR).filter((n) => n.endsWith('.test.mjs') || n.endsWith('.test.js')).sort().map((n) => join(TEST_DIR, n));
  }
  return names.map((n) => {
    const candidates = [resolve(n), join(ROOT, n), join(TEST_DIR, n)];
    const found = candidates.find((p) => existsSync(p));
    if (!found) {
      console.error(`npm test: нет файла ${n}`);
      process.exit(1);
    }
    return found;
  });
}

// --test-reporter есть с Node 18.15 и 19.6; без него Node 20+ печатает при прямом запуске не TAP, а «spec».
function reporterArgs() {
  const [maj, min] = process.versions.node.split('.').map(Number);
  return maj > 19 || (maj === 19 && min >= 6) || (maj === 18 && min >= 15) ? ['--test-reporter=tap'] : [];
}

/** Тесты верхнего уровня из вывода TAP: «ok N - имя» и «not ok N - имя» без отступа, директивы SKIP и TODO. */
export function parseTap(text) {
  const r = { total: 0, failed: 0, skipped: 0, todo: 0, failedNames: [] };
  for (const line of text.split(/\r?\n/)) {
    const m = /^(not ok|ok) \d+(?: - (.*?))?(?: # (SKIP|TODO)\b.*)?$/i.exec(line);
    if (!m) continue;
    r.total += 1;
    const directive = (m[3] || '').toUpperCase();
    if (directive === 'SKIP') r.skipped += 1;
    else if (directive === 'TODO') r.todo += 1;
    else if (m[1] === 'not ok') { r.failed += 1; r.failedNames.push(m[2] || '(без имени)'); }
  }
  return r;
}

function runFile(file) {
  return new Promise((done) => {
    const started = Date.now();
    const env = { ...process.env };
    delete env.NODE_TEST_CONTEXT; // файл — самостоятельный процесс, а не дочерний процесс node --test
    const child = spawn(process.execPath, [...reporterArgs(), file], { cwd: ROOT, env });
    let out = '', err = '', timedOut = false;
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    const timer = setTimeout(() => { timedOut = true; child.kill(); }, TIMEOUT_MS);
    child.on('close', (code) => {
      clearTimeout(timer);
      const tap = parseTap(out);
      // предупреждение Node 18 «The test runner is an experimental feature» — не ошибка теста
      err = err.split(/\r?\n/).filter((l) => l && !/ExperimentalWarning: The test runner|--trace-warnings/.test(l)).join('\n');
      const ok = !timedOut && code === 0 && tap.failed === 0 && tap.total > 0;
      done({ file, ok, code, timedOut, tap, out, err, ms: Date.now() - started });
    });
  });
}

async function main() {
  const files = resolveFiles();
  if (!files.length) {
    console.error('npm test: в app/test нет файлов *.test.mjs');
    process.exit(1);
  }
  const workers = Math.max(1, Math.min(files.length, (cpus() || []).length || 2));
  console.log(`Тесты: ${files.length} ${plural(files.length, 'файл', 'файла', 'файлов')}, Node ${process.version}, параллельно до ${workers}`);
  const started = Date.now();
  const results = new Array(files.length);
  let next = 0, printed = 0;
  // файлы идут параллельно, а печатаются по порядку — как только готовы все предыдущие
  const flush = () => {
    while (printed < files.length && results[printed]) report(results[printed++]);
  };
  await Promise.all(Array.from({ length: workers }, async () => {
    while (next < files.length) {
      const i = next++;
      results[i] = await runFile(files[i]);
      flush();
    }
  }));
  function report(r) {
    const name = relative(ROOT, r.file).split('\\').join('/');
    const extra = [r.tap.skipped ? `пропущено ${r.tap.skipped}` : '', r.tap.todo ? `в планах ${r.tap.todo}` : ''].filter(Boolean).join(', ');
    if (r.ok) {
      console.log(`  ok      ${name} — ${tests(r.tap.total)}${extra ? `, ${extra}` : ''}, ${seconds(r.ms)}`);
      if (verbose) console.log(r.out.trimEnd().replace(/^/gm, '          '));
      return;
    }
    const why = r.timedOut ? `не завершился за ${seconds(TIMEOUT_MS)}`
      : r.tap.failed ? `ошибок ${r.tap.failed} из ${r.tap.total}: ${r.tap.failedNames.join('; ')}`
      : r.tap.total === 0 ? `ни одного теста (код ${r.code})` : `код выхода ${r.code}`;
    console.log(`  ОШИБКА  ${name} — ${why}`);
    console.log(`${r.out}\n${r.err}`.trim().replace(/^/gm, '          '));
  }
  const total = results.reduce((s, r) => s + r.tap.total, 0);
  const failedTests = results.reduce((s, r) => s + r.tap.failed, 0);
  const brokenFiles = results.filter((r) => !r.ok && r.tap.failed === 0).length;
  const skipped = results.reduce((s, r) => s + r.tap.skipped, 0);
  const todo = results.reduce((s, r) => s + r.tap.todo, 0);
  const errors = failedTests + brokenFiles;
  const tail = [skipped ? `пропущено ${skipped}` : '', todo ? `в планах ${todo}` : ''].filter(Boolean).join(', ');
  console.log(`Итого: ${tests(total)} ${inFiles(files.length)}, ошибок ${errors}${tail ? `, ${tail}` : ''} (${seconds(Date.now() - started)})`);
  process.exit(errors ? 1 : 0);
}

if (process.argv[1] && basename(process.argv[1]) === basename(fileURLToPath(import.meta.url))) main();
