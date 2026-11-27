#!/usr/bin/env node
// Python 3 для служебных скриптов — один выбор интерпретатора для npm run android и npm run ci:local.
//
//   node tools/ci/python.mjs <скрипт.py> [аргументы]    то же, что python -X utf8 <скрипт.py> [аргументы]
//   npm run android -- --check-fresh                   так запускается tools/android/build_apk.py
//
// Порядок кандидатов: переменная PYTHON; в Windows — py -3, python, python3; в Linux и macOS — python3, python.
// Кандидат годится, только если «--version» завершается с кодом 0 и отвечает «Python 3.». Так отсеиваются
// псевдонимы python.exe и python3.exe из Microsoft Store (в Windows включены по умолчанию): вместо Python они
// предлагают установку из магазина и выходят с ошибкой. Python 2 тоже не подходит.
// Код возврата — код скрипта; 1 — Python 3 не найден; 2 — не указан скрипт.
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const PYTHON_HINT = 'нужен Python 3: установите его с python.org (в Windows вместе с ним ставится py) '
  + 'или укажите путь к python в переменной PYTHON';

/** Кандидаты по порядку: [команда, ...аргументы перед скриптом]. */
export function pythonCandidates(env = process.env, platform = process.platform) {
  if (env.PYTHON) return [[env.PYTHON]];
  return platform === 'win32' ? [['py', '-3'], ['python'], ['python3']] : [['python3'], ['python']];
}

/** Первый кандидат, который отвечает как Python 3: { cmd, pre, version }, иначе null. */
export function findPython({ env = process.env, platform = process.platform } = {}) {
  for (const [cmd, ...pre] of pythonCandidates(env, platform)) {
    const r = spawnSync(cmd, [...pre, '--version'], { env, encoding: 'utf8', windowsHide: true, timeout: 30000 });
    const out = `${r.stdout || ''}${r.stderr || ''}`.trim();
    if (!r.error && r.status === 0 && /^Python 3\./m.test(out)) return { cmd, pre, version: out };
  }
  return null;
}

/** Почему Python не найден — для сообщения об ошибке. */
export function pythonMissing(env = process.env, platform = process.platform) {
  if (env.PYTHON) return `переменная PYTHON (${env.PYTHON}) не запускает Python 3`;
  const tried = pythonCandidates(env, platform).map((c) => c.join(' ')).join(', ');
  return `Python 3 не найден (пробовали: ${tried})`;
}

const self = fileURLToPath(import.meta.url);
const same = (a, b) => (process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b);
if (process.argv[1] && same(resolve(process.argv[1]), self)) {
  const [script, ...rest] = process.argv.slice(2);
  if (!script) {
    console.error('Запуск: node tools/ci/python.mjs <скрипт.py> [аргументы]');
    process.exit(2);
  }
  const py = findPython();
  if (!py) {
    console.error(`${pythonMissing()}; ${PYTHON_HINT}`);
    process.exit(1);
  }
  const r = spawnSync(py.cmd, [...py.pre, '-X', 'utf8', script, ...rest], { stdio: 'inherit' });
  if (r.error) {
    console.error(`не удалось запустить ${[py.cmd, ...py.pre].join(' ')}: ${r.error.message}`);
    process.exit(1);
  }
  process.exit(r.status ?? 1);
}
