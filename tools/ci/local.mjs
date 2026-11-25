#!/usr/bin/env node
// npm run ci:local — шаги непрерывной проверки на этом компьютере: задания web, browser и contract из
// .github/workflows/ci.yml и проверки android.yml, которым не нужны JDK и Android SDK.
//
//   npm run ci:local                       все шаги (около 5 минут: дольше всего сценарии интерфейса в Chrome)
//   npm run ci:local -- --quick            без Chrome: синтаксис, тесты, сборка, офлайн, разбор выписок, контракт, Android
//   npm run ci:local -- --log <файл.md>    журнал прогона: дата, система, версии, команды и итог каждого шага
//   npm run ci:local -- --strict           код 2, если какой-то шаг пропущен
//
// Команды те же, что в CI. Шаг без нужного инструмента (Python, Playwright с Google Chrome, валидатор OpenAPI)
// помечается «пропущен» с причиной и подсказкой и пройденным не считается. Сборка сверяется без записи
// (node app/build.mjs --check), поэтому рабочая копия не меняется; скриншоты — во временной папке системы.
// Чего здесь нет: матрицы Node 18–24 на Linux и Windows, сборки APK в Gradle и проверки клона на Windows
// по .gitattributes — это делают конвейеры на GitHub.
// Код возврата: 0 — ошибок нет; 1 — есть ошибка; 2 — с --strict, если шаг пропущен.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { release, tmpdir, type } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const args = process.argv.slice(2);
const opt = (name) => args.includes(name);
const logIndex = args.indexOf('--log');
const logFile = logIndex >= 0 ? args[logIndex + 1] : null;
if (logIndex >= 0 && !logFile) {
  console.error('ci:local: после --log нужен путь к файлу журнала');
  process.exit(1);
}
const quick = opt('--quick');
const tmp = mkdtempSync(join(tmpdir(), 'fincal-ci-'));
const seconds = (ms) => `${(ms / 1000).toFixed(1).replace('.', ',')} с`;
const rel = (p) => relative(ROOT, p).split('\\').join('/');

function run(cmd, cmdArgs, { env = {}, quiet = false } = {}) {
  const r = spawnSync(cmd, cmdArgs, { cwd: ROOT, stdio: quiet ? 'pipe' : 'inherit', env: { ...process.env, ...env }, encoding: 'utf8', windowsHide: true });
  return { code: r.error ? 127 : r.status ?? 1, out: (r.stdout || '') + (r.stderr || '') };
}

// Python: переменная PYTHON или python3 / python / py -3 — первый, который отвечает
function findPython() {
  const candidates = process.env.PYTHON ? [[process.env.PYTHON]]
    : process.platform === 'win32' ? [['python'], ['py', '-3'], ['python3']] : [['python3'], ['python']];
  for (const [cmd, ...pre] of candidates) {
    const r = run(cmd, [...pre, '--version'], { quiet: true });
    if (r.code === 0 && /Python 3\./.test(r.out)) return { cmd, pre, version: r.out.trim() };
  }
  return null;
}
const py = findPython();
const pyRun = (script) => (py ? [py.cmd, [...py.pre, '-X', 'utf8', ...script]] : null);
const pyCheck = (code) => py && run(py.cmd, [...py.pre, '-X', 'utf8', '-c', code], { quiet: true }).code === 0;

const PLAYWRIGHT_HINT = 'python -m pip install playwright==1.64.1 и установленный Google Chrome';
let chromeState = null;
function chromeReady() {
  if (chromeState) return chromeState;
  if (!py) return (chromeState = 'нет Python 3');
  if (!pyCheck('import playwright.sync_api')) return (chromeState = `нет пакета playwright (${PLAYWRIGHT_HINT})`);
  const ok = pyCheck("from playwright.sync_api import sync_playwright\nwith sync_playwright() as p:\n    p.chromium.launch(channel='chrome').close()");
  return (chromeState = ok ? 'ok' : `Playwright не запускает Google Chrome (${PLAYWRIGHT_HINT})`);
}
const needPython = () => (py ? null : 'нет Python 3 (переменная PYTHON или python3 / python в PATH)');
const needChrome = () => (quick ? 'режим --quick' : chromeReady() === 'ok' ? null : chromeReady());

function walk(dir, test, out = []) {
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir).sort()) {
    if (name === 'node_modules' || name.startsWith('.')) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, test, out);
    else if (test(name)) out.push(p);
  }
  return out;
}

const APK = 'release/Finkalendar-3.0.0.apk';
const steps = [
  {
    job: 'web', name: 'Синтаксис модулей и служебных скриптов (node --check)',
    cmdline: 'node --check app/build.mjs app/src/**/*.js tools/**/*.mjs tools/**/*.js',
    exec() {
      const files = [join(ROOT, 'app', 'build.mjs'), ...walk(join(ROOT, 'app', 'src'), (n) => n.endsWith('.js')), ...walk(join(ROOT, 'tools'), (n) => n.endsWith('.mjs') || n.endsWith('.js'))];
      const bad = files.filter((f) => run(process.execPath, ['--check', f], { quiet: true }).code !== 0);
      for (const f of bad) console.log(`  ошибка синтаксиса: ${rel(f)}`);
      console.log(`  проверено файлов: ${files.length}`);
      return { code: bad.length ? 1 : 0, note: `${files.length} файлов` };
    },
  },
  { job: 'web', name: 'Тесты (npm test)', cmdline: 'npm test', cmd: [process.execPath, ['tools/ci/run-tests.mjs']] },
  { job: 'web', name: 'Сборка совпадает с app/index.html', cmdline: 'node app/build.mjs --check', cmd: [process.execPath, ['app/build.mjs', '--check']] },
  { job: 'web', name: 'Офлайн-режим: CSP и ни одного внешнего адреса (npm run check)', cmdline: 'npm run check', cmd: [process.execPath, ['tools/serve.mjs', '--check']] },
  { job: 'web', name: 'Разбор выписок: эталоны и утечки персональных данных', cmdline: 'node tools/statement-cli.mjs --eval --summary', cmd: [process.execPath, ['tools/statement-cli.mjs', '--eval', '--summary']] },
  {
    job: 'browser', name: 'Синтаксис служебных скриптов Python', cmdline: 'python: compile() для tools/, qa/, decks/ (как compileall в CI, без записи файлов)', skip: needPython,
    get cmd() {
      return pyRun(['-c', "import pathlib, sys\nn = 0\nfor d in ('tools', 'qa', 'decks'):\n    for p in sorted(pathlib.Path(d).rglob('*.py')):\n        compile(p.read_bytes(), str(p), 'exec'); n += 1\nprint(f'  проверено файлов: {n}')"]);
    },
  },
  {
    job: 'browser', name: 'Chrome без сети: с диска и через локальный сервер', cmdline: 'python -X utf8 tools/ci/check_browser.py', skip: needChrome,
    env: { NODE: process.execPath },
    get cmd() { return pyRun(['tools/ci/check_browser.py', '--shots', join(tmp, 'browser'), '--port', '8797']); },
  },
  {
    job: 'browser', name: 'Сценарии интерфейса в Chrome', cmdline: 'python -X utf8 qa/tools/app_flows.py --no-shots', skip: needChrome,
    get cmd() { return pyRun(['qa/tools/app_flows.py', '--no-shots']); },
  },
  {
    job: 'contract', name: 'Контракт API: OpenAPI 3.0, примеры и демо-данные', cmdline: 'python -X utf8 tools/ci/check_contract.py',
    skip: () => needPython() || (pyCheck('import yaml, openapi_spec_validator') ? null : 'нет пакетов openapi-spec-validator и PyYAML (python -m pip install "openapi-spec-validator==0.9.0" "PyYAML>=6,<7")'),
    get cmd() { return pyRun(['tools/ci/check_contract.py']); },
  },
  {
    job: 'contract', name: 'Справочник MCC в демо-данных', cmdline: 'python -X utf8 tools/data/enrich_mcc.py --check', skip: needPython,
    get cmd() { return pyRun(['tools/data/enrich_mcc.py', '--check']); },
  },
  {
    job: 'android', name: 'Android: статическая проверка оболочки и контракта с веб-частью', cmdline: 'python -X utf8 tools/android/check_shell.py --strict', skip: needPython,
    get cmd() { return pyRun(['tools/android/check_shell.py', '--strict']); },
  },
  {
    job: 'android', name: 'Android: APK собран из текущего app/index.html', cmdline: 'python -X utf8 tools/android/build_apk.py --check-fresh', skip: needPython,
    warnOnly: true, // в android.yml — предупреждение: APK пересобирается в том же конвейере
    get cmd() { return pyRun(['tools/android/build_apk.py', '--check-fresh']); },
  },
  {
    job: 'android', name: 'Android: веб-часть из APK в условиях оболочки', cmdline: `python -X utf8 tools/android/emulate_shell.py --apk ${APK}`,
    skip: () => needChrome() || (existsSync(join(ROOT, APK)) ? null : `нет ${APK}`),
    get cmd() { return pyRun(['tools/android/emulate_shell.py', '--apk', APK, '--shots', join(tmp, 'android-shell')]); },
  },
];

function commitOf() {
  // коммит — из файлов .git, без запуска git: HEAD → ссылка → SHA (рабочая копия может отличаться от коммита)
  try {
    const head = readFileSync(join(ROOT, '.git', 'HEAD'), 'utf8').trim();
    if (!head.startsWith('ref: ')) return head.slice(0, 12);
    const ref = head.slice(5);
    const loose = join(ROOT, '.git', ...ref.split('/'));
    if (existsSync(loose)) return `${readFileSync(loose, 'utf8').trim().slice(0, 12)} (${ref.replace('refs/heads/', '')})`;
    const packed = readFileSync(join(ROOT, '.git', 'packed-refs'), 'utf8').split('\n').find((l) => l.endsWith(' ' + ref));
    return packed ? `${packed.slice(0, 12)} (${ref.replace('refs/heads/', '')})` : 'неизвестен';
  } catch {
    return 'неизвестен';
  }
}

const started = new Date();
const stamp = new Intl.DateTimeFormat('ru-RU', { dateStyle: 'short', timeStyle: 'short' }).format(started);
const env = {
  'Дата': stamp,
  'Система': `${type()} ${release()} (${process.platform}, ${process.arch})`,
  'Node.js': process.version,
  'Python': py ? py.version.replace('Python ', '') : 'нет',
  'Коммит': commitOf(),
};
console.log(`ci:local — ${Object.entries(env).map(([k, v]) => `${k}: ${v}`).join('; ')}`);

const results = [];
steps.forEach((s, i) => {
  console.log(`\n[${i + 1}/${steps.length}] ${s.name}\n  $ ${s.cmdline}`);
  const t0 = Date.now();
  const reason = s.skip ? s.skip() : null;
  if (reason) {
    console.log(`  пропущен: ${reason}`);
    results.push({ ...s, status: 'skipped', reason, ms: 0 });
    return;
  }
  let r;
  if (s.exec) r = s.exec();
  else {
    const [cmd, cmdArgs] = s.cmd;
    r = run(cmd, cmdArgs, { env: s.env });
  }
  const ms = Date.now() - t0;
  const status = r.code === 0 ? 'ok' : s.warnOnly ? 'warning' : 'failed';
  console.log(`  ${status === 'ok' ? 'ok' : status === 'warning' ? 'предупреждение' : `ОШИБКА (код ${r.code})`} — ${seconds(ms)}`);
  results.push({ ...s, status, code: r.code, note: r.note, ms });
});

const count = (st) => results.filter((r) => r.status === st).length;
const failed = count('failed'), skipped = count('skipped'), warnings = count('warning');
const LABEL = { ok: 'ok', failed: 'ошибка', skipped: 'пропущен', warning: 'предупреждение' };
const verdict = failed ? `ошибок ${failed}` : skipped ? 'ошибок нет, но часть шагов пропущена' : 'ошибок нет';
const totalMs = Date.now() - started.getTime();
console.log(`\nИтог ci:local: шагов ${results.length}, пройдено ${count('ok')}, ошибок ${failed}, предупреждений ${warnings}, пропущено ${skipped} — ${verdict} (${seconds(totalMs)})`);
for (const r of results) console.log(`  ${LABEL[r.status].padEnd(14)} ${r.name}${r.reason ? ` — ${r.reason}` : ''}`);

if (logFile) {
  const md = [
    `# Журнал локального прогона шагов CI — ${stamp}`,
    '',
    'Команда: `npm run ci:local' + (args.length ? ' -- ' + args.join(' ') : '') + '`. Шаги — те же команды, что в конвейерах CI (`ci.yml` и проверки `android.yml` без сборки в Gradle). Журнал относится к файлам на диске на момент прогона.',
    '',
    '| Параметр | Значение |',
    '| --- | --- |',
    ...Object.entries(env).map(([k, v]) => `| ${k} | ${v} |`),
    '',
    '| № | Задание CI | Шаг | Команда | Итог | Время |',
    '| --- | --- | --- | --- | --- | --- |',
    ...results.map((r, i) => `| ${i + 1} | ${r.job} | ${r.name} | \`${r.cmdline}\` | ${LABEL[r.status]}${r.reason ? `: ${r.reason}` : ''}${r.status === 'failed' ? ` (код ${r.code})` : ''} | ${r.status === 'skipped' ? '—' : seconds(r.ms)} |`),
    '',
    `Итог: шагов ${results.length}, пройдено ${count('ok')}, ошибок ${failed}, предупреждений ${warnings}, пропущено ${skipped} — ${verdict}. Общее время — ${seconds(totalMs)}.`,
    '',
    'Не проверяется локально: матрица Node 18, 20, 22 и 24 на Linux и Windows, сборка APK в Gradle, клон на Windows с настройками Git по умолчанию — это делают конвейеры на GitHub.',
    '',
  ].join('\n');
  writeFileSync(resolve(logFile), md, 'utf8');
  console.log(`Журнал: ${resolve(logFile)}`);
}

process.exit(failed ? 1 : opt('--strict') && skipped ? 2 : 0);
