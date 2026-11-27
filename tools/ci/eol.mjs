#!/usr/bin/env node
// Переводы строк в индексе git — по правилам .gitattributes. Только чтение: индекс и файлы не меняются.
//
//   node tools/ci/eol.mjs    файлы, которые хранятся в репозитории с CRLF вопреки .gitattributes; код 1, если они есть
//
// По .gitattributes текст хранится в репозитории с LF (* text=auto eol=lf). Файл, который попал в индекс с CRLF раньше
// этого правила, git сам не исправит: при text=auto файл, у которого в индексе уже есть CRLF, при git add не
// перекодируется. Тогда в задании eol конвейера ci.yml команда git add --renormalize . меняет файлы и шаг падает.
// Признак в выводе git ls-files --eol — i/crlf или i/mixed у файла без -text и без eol=crlf.
// Исправление — git add --renormalize . и отдельный коммит, в котором меняются только переводы строк.
// Код возврата: 0 — всё по правилам; 1 — есть такие файлы; 2 — git не запустился.
import { spawnSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

/**
 * Разбор вывода git ls-files --eol -z: записи «i/<eol> w/<eol> attr/<правило>\t<путь>», разделённые NUL.
 * → { total, bad: [{ path, index, attr }] } — файлы с CRLF в индексе (i/crlf, i/mixed) без -text и без eol=crlf.
 */
export function eolProblems(output) {
  const bad = [];
  let total = 0;
  for (const rec of String(output).split('\0')) {
    const tab = rec.indexOf('\t');
    if (tab < 0) continue;
    const m = /^i\/(\S*)\s+w\/(\S*)\s+attr\/(.*)$/.exec(rec.slice(0, tab).trim());
    if (!m) continue;
    total += 1;
    const index = m[1];
    const attr = m[3].trim();
    const words = attr.split(/\s+/);
    if ((index === 'crlf' || index === 'mixed') && !words.includes('-text') && !words.includes('eol=crlf')) {
      bad.push({ path: rec.slice(tab + 1), index, attr: attr || 'не задано' });
    }
  }
  return { total, bad };
}

const self = fileURLToPath(import.meta.url);
const same = (a, b) => (process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b);
if (process.argv[1] && same(resolve(process.argv[1]), self)) {
  const r = spawnSync('git', ['ls-files', '--eol', '-z'], { cwd: ROOT, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, windowsHide: true });
  if (r.error || r.status !== 0) {
    console.error(`git ls-files --eol не выполнилась: ${r.error ? r.error.message : (r.stderr || '').trim() || `код ${r.status}`}`);
    process.exit(2);
  }
  const { total, bad } = eolProblems(r.stdout);
  if (!bad.length) {
    console.log(`Файлов в индексе: ${total}; все хранятся по правилам .gitattributes`);
    process.exit(0);
  }
  const annotate = process.env.GITHUB_ACTIONS === 'true';
  const LIMIT = 200;
  for (const f of bad.slice(0, LIMIT)) {
    const what = `в индексе ${f.index === 'mixed' ? 'CRLF вперемешку с LF' : 'CRLF'}, правило .gitattributes: ${f.attr}`;
    console.log(annotate ? `::error file=${f.path}::${what}` : `  ${f.path} — ${what}`);
  }
  if (bad.length > LIMIT) console.log(`  … и ещё ${bad.length - LIMIT}`);
  console.log(`Файлов в индексе: ${total}; хранятся с CRLF вопреки .gitattributes: ${bad.length}.`);
  console.log('Исправление: git add --renormalize . и отдельный коммит, в котором меняются только переводы строк. '
    + 'Файлы с пометкой skip-worktree (в git ls-files -v — буква S) git add пропускает: сначала снимите пометку.');
  process.exit(1);
}
