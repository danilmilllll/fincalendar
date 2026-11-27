#!/usr/bin/env node
// Импорт выписок из командной строки: файл → JSON без персональных данных (тот же код, что в приложении).
//
//   node tools/statement-cli.mjs <файл|папка>… [--today 2026-10-11] [--device-today 2026-11-25] [--password …]
//                                [--known data/mock-bank-api.json] [--pretty] [--summary] [--out <папка>]
//   --today — «сегодня» для следующей даты регулярных; --device-today — дата, позже которой операции не добавляются
//   (без неё — более поздняя из --today и часов компьютера).
//   node tools/statement-cli.mjs --eval [папка]   сверка с эталонами *.truth.json и метрики разбора
//                                                  (по умолчанию app/samples/statements)
//   node tools/statement-cli.mjs --bench <файл>… [--runs 7]   время разбора (прогрев, медиана, минимум, максимум)
//
// Пакетная проверка и серверный сценарий: каждый файл разбирается отдельно, в --out пишется <имя.расширение>.json.
// Исходный файл и его текст никуда не сохраняются. Node 18+, без зависимостей (pdf.js — из app/vendor/pdfjs).
import { readFileSync, writeFileSync, readdirSync, existsSync, mkdirSync, statSync } from 'node:fs';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import vm from 'node:vm';
import { importStatement } from '../app/src/statement/index.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const SAMPLES_DIR = join(ROOT, 'app', 'samples', 'statements');
const PDFJS_DIR = join(ROOT, 'app', 'vendor', 'pdfjs');

let pdfjsCache = null;

/**
 * pdf.js 3.11.174 (legacy) для Node: библиотека и воркер исполняются как UMD-скрипты, воркер работает
 * в основном потоке (globalThis.pdfjsWorker) — так же, как запасной режим в браузере. Предупреждения
 * pdf.js о рисовании (canvas в Node нет) при загрузке подавляются: для чтения текста он не нужен.
 */
export function loadPdfjs() {
  if (pdfjsCache) return pdfjsCache;
  const run = (file) => {
    const path = join(PDFJS_DIR, file);
    const code = readFileSync(path, 'utf8');
    const module = { exports: {} };
    vm.runInThisContext(`(function (module, exports) {${code}\n})`, { filename: path })(module, module.exports);
    return module.exports;
  };
  const log = console.log;
  const warn = console.warn;
  console.log = () => {};
  console.warn = () => {};
  try {
    if (!globalThis.pdfjsWorker) globalThis.pdfjsWorker = run('pdf.worker.min.js');
    pdfjsCache = run('pdf.min.js');
  } finally {
    console.log = log;
    console.warn = warn;
  }
  return pdfjsCache;
}

const MIME = { '.pdf': 'application/pdf', '.csv': 'text/csv', '.txt': 'text/plain' };

/** Разобрать файл с диска. opts — как у importStatement (pdfjs подставляется сам). */
export async function importFile(path, opts = {}) {
  const bytes = new Uint8Array(readFileSync(path));
  return importStatement({ bytes, name: basename(path), mime: MIME[extname(path).toLowerCase()] || '' }, { pdfjs: loadPdfjs(), ...opts });
}

// ---------------------------------------------------------------------
// Сверка с эталоном (*.truth.json) — для тестов и метрик
// ---------------------------------------------------------------------

export const normText = (s) => String(s ?? '').toLowerCase().replace(/ё/g, 'е').replace(/[«»"„“”']/g, '').replace(/[\u00a0\u202f\u2009\s]+/g, ' ').trim();
const digits = (s) => String(s ?? '').replace(/\D+/g, '');

function strings(value, out = []) {
  if (typeof value === 'string') out.push(value);
  else if (Array.isArray(value)) for (const v of value) strings(v, out);
  else if (value && typeof value === 'object') for (const v of Object.values(value)) strings(v, out);
  return out;
}

const PATRONYMIC_END = /(ович|евич|ич|овн|евн|ичн)[а-я]{0,3}$/;
const WORD_RE = /^[a-zа-я][a-zа-я-]*[a-zа-я]$/;

/**
 * Формы значения ПДн для поиска в результате (pii-redaction-spec.md, раздел 10, И-1):
 * значение целиком; цифры (номера от 6 цифр); последние 10 цифр телефона; имя ящика e-mail;
 * у ФИО — основы фамилии и отчества от 5 букв (в любом падеже), части двойной фамилии и пары слов
 * «Фамилия Имя», «Имя Отчество»; токены эталона. Имя отдельно не ищется — оно законно бывает в названиях
 * магазинов («Кафе «Анна Пицца»»). → { text: [...], digit: [...] }
 */
export function piiForms(p) {
  const value = String(p.value ?? '');
  const v = normText(value);
  const text = new Set();
  const digit = new Set();
  if (v.length >= 4) text.add(v);
  const d = digits(value);
  if (d.length >= 6) digit.add(d);
  if (p.type === 'phone' && d.length >= 10) digit.add(d.slice(-10));
  if (p.type === 'email' && v.includes('@')) { const local = v.split('@')[0]; if (local.length >= 3) text.add(local); }
  if (p.type === 'fio' || p.type === 'person_name') {
    const words = v.split(/[\s.,]+/).filter((w) => WORD_RE.test(w));
    words.forEach((w, i) => {
      if (PATRONYMIC_END.test(w)) { const s = w.slice(0, -2); if (s.length >= 5) text.add(s); return; }
      if (words[i + 1] && PATRONYMIC_END.test(words[i + 1])) return; // имя перед отчеством отдельно не ищем
      for (const part of new Set([w, ...w.split('-')])) { const s = part.slice(0, -1); if (s.length >= 5) text.add(s); }
    });
    for (let i = 0; i + 1 < words.length; i++) text.add(`${words[i]} ${words[i + 1]}`);
  }
  for (const tok of p.tokens || []) { const t = normText(tok); if (t.length >= 4) text.add(t); }
  return { text: [...text], digit: [...digit] };
}

/**
 * Утечки ПДн: формы значений из truth.pii (piiForms), найденные в результате.
 * Каждая форма ищется в каждом строковом поле отдельно (без учёта регистра, «ё» и кавычек), номера —
 * в «цифровой проекции» поля (только цифры этого поля), а не всей строки JSON.
 */
export function findPiiLeaks(result, truth) {
  const fields = strings(result).map((s) => ({ text: normText(s), digits: digits(s) }));
  const leaks = [];
  for (const p of truth.pii || []) {
    const forms = piiForms(p);
    const byText = forms.text.find((f) => fields.some((x) => x.text.includes(f)));
    if (byText) { leaks.push({ type: p.type, what: byText === normText(p.value) ? 'value' : 'form' }); continue; }
    if (forms.digit.some((f) => fields.some((x) => x.digits.includes(f)))) leaks.push({ type: p.type, what: 'digits' });
  }
  return leaks;
}

const kopOf = (x) => Math.round(Number(x) * 100);

/** Метрики одного файла относительно эталона. */
export function evaluateResult(result, truth) {
  const m = { file: truth.file, ok: result.ok, expectedOk: truth.expect ? truth.expect.ok !== false : true, errors: [] };
  m.piiLeaks = findPiiLeaks(result, truth);
  if (!m.expectedOk) {
    m.errorCode = result.error ? result.error.code : null;
    m.errorMatch = !result.ok && m.errorCode === truth.expect.error;
    if (!m.errorMatch) m.errors.push(`ожидалась ошибка ${truth.expect.error}, получено ${result.ok ? 'ok' : m.errorCode}`);
    return m;
  }
  if (!result.ok) { m.errors.push(`ошибка ${result.error && result.error.code}: ${result.error && result.error.reason}`); m.truthOps = (truth.operations || []).length; m.parsedOps = 0; m.matched = 0; return m; }
  const parsed = result.operations.map((op, i) => ({ op, i, used: false }));
  const tOps = truth.operations || [];
  let matched = 0;
  let wrongSign = 0;
  let typeOk = 0;
  let typeN = 0;
  let catOk = 0;
  let catN = 0;
  let cpOk = 0;
  let cpN = 0;
  const misses = [];
  for (const t of tOps) {
    const k = kopOf(t.amount);
    let hit = parsed.find((p) => !p.used && p.op.date === t.date && kopOf(p.op.amount) === k);
    if (!hit) {
      const flipped = parsed.find((p) => !p.used && p.op.date === t.date && kopOf(p.op.amount) === -k);
      if (flipped) { wrongSign++; flipped.used = true; misses.push(`${t.date} ${t.amount}: знак`); continue; }
      misses.push(`${t.date} ${t.amount}: нет`);
      continue;
    }
    hit.used = true;
    matched++;
    if (t.type) { typeN++; if (hit.op.type === t.type) typeOk++; else misses.push(`${t.date} ${t.amount}: тип ${hit.op.type} ≠ ${t.type}`); }
    if (t.category) { catN++; if (hit.op.category === t.category) catOk++; else misses.push(`${t.date} ${t.amount}: категория ${hit.op.category} ≠ ${t.category}`); }
    if (t.counterparty) { cpN++; if (normText(hit.op.counterparty).includes(normText(t.counterparty))) cpOk++; else misses.push(`${t.date} ${t.amount}: контрагент «${hit.op.counterparty}» ≠ «${t.counterparty}»`); }
  }
  const extra = parsed.filter((p) => !p.used).map((p) => `${p.op.date} ${p.op.amount} ${p.op.counterparty}`);
  Object.assign(m, {
    truthOps: tOps.length, parsedOps: result.operations.length, matched, wrongSign, extra: extra.length,
    typeOk, typeN, catOk, catN, cpOk, cpN,
    recall: tOps.length ? matched / tOps.length : 1,
    precision: result.operations.length ? matched / result.operations.length : 1,
  });
  if (misses.length) m.misses = misses.slice(0, 30);
  if (extra.length) m.extraOps = extra.slice(0, 20);
  // расхождения по операциям (нет, знак, тип, категория, контрагент) и лишние операции — ошибки файла: код возврата
  // --eval и пометка ✗ в --summary совпадают с проверкой конвейера (EVAL_GATE в .github/workflows/ci.yml)
  for (const x of misses.slice(0, 30)) m.errors.push(`операция ${x}`);
  if (misses.length > 30) m.errors.push(`расхождений по операциям ещё ${misses.length - 30}`);
  if (extra.length) m.errors.push(`лишних операций: ${extra.length}`);
  const tt = truth.totals || {};
  if (tt.income != null && kopOf(tt.income) !== kopOf(result.checks.incomeTotal)) m.errors.push(`поступления ${result.checks.incomeTotal} ≠ ${tt.income}`);
  if (tt.expense != null && kopOf(tt.expense) !== kopOf(result.checks.expenseTotal)) m.errors.push(`списания ${result.checks.expenseTotal} ≠ ${tt.expense}`);
  if (tt.totalsMatch !== undefined && result.checks.totalsMatch !== tt.totalsMatch) m.errors.push(`totalsMatch ${result.checks.totalsMatch} ≠ ${tt.totalsMatch}`);
  if (tt.balanceChain !== undefined && result.checks.balanceChain !== tt.balanceChain) m.errors.push(`balanceChain ${result.checks.balanceChain} ≠ ${tt.balanceChain}`);
  const ts = truth.statement || {};
  for (const key of ['periodFrom', 'periodTo', 'accountMask', 'balanceSource']) if (ts[key] !== undefined && result.statement[key] !== ts[key]) m.errors.push(`${key} ${result.statement[key]} ≠ ${ts[key]}`);
  // пропущенные строки по причинам (другая валюта, дата позже сегодняшней, нулевая сумма)
  if (truth.skipped) {
    const got = result.checks.skippedReasons || {};
    for (const key of new Set([...Object.keys(truth.skipped), ...Object.keys(got)])) {
      if ((got[key] || 0) !== (truth.skipped[key] || 0)) m.errors.push(`пропущено (${key}) ${got[key] || 0} ≠ ${truth.skipped[key] || 0}`);
    }
  }
  for (const key of ['openingBalance', 'closingBalance']) if (ts[key] !== undefined && kopOf(result.statement[key]) !== kopOf(ts[key])) m.errors.push(`${key} ${result.statement[key]} ≠ ${ts[key]}`);
  // регулярные операции
  m.recurringExpected = (truth.recurring || []).length;
  m.recurringFound = 0;
  const usedRec = new Set();
  for (const r of truth.recurring || []) {
    const hit = result.recurring.find((c) => !usedRec.has(c) && c.direction === r.direction && (!r.kind || c.kind === r.kind) && (!r.dayOfMonth || Math.abs(c.dayOfMonth - r.dayOfMonth) <= 2) && (!r.amount || Math.abs(Math.abs(c.amount) - Math.abs(r.amount)) <= Math.abs(r.amount) * 0.2) && (!r.nextDate || c.nextDate === r.nextDate) && (!r.titleIncludes || normText(c.title).includes(normText(r.titleIncludes))));
    if (hit) { m.recurringFound++; usedRec.add(hit); } else m.errors.push(`нет регулярной операции ${r.kind || ''} ${r.direction} ~${r.amount} ${r.dayOfMonth || ''}-го`);
  }
  // названия организаций и магазинов остаются: маскирование не должно их задеть («Кафе «Анна Пицца»»)
  const cps = normText(result.operations.map((op) => op.counterparty).join(' | '));
  m.keepExpected = (truth.keep || []).length;
  m.keepMissing = (truth.keep || []).filter((k) => !cps.includes(normText(k)));
  for (const k of m.keepMissing) m.errors.push(`нет названия «${k}» в результате`);
  // лишние кандидаты: найдены, но в эталоне их нет
  m.recurringExtra = result.recurring.filter((c) => !usedRec.has(c)).length;
  if (m.recurringExtra) m.errors.push(`лишних регулярных операций: ${m.recurringExtra}`);
  // отчёт «Что мы удалили»: меньше эталона — ошибка (не удалили), больше — тоже расхождение (лишнее место в отчёте)
  m.redactionExpected = truth.redaction || {};
  m.redactionFound = Object.fromEntries((result.redaction.removed || []).map((r) => [r.type, r.count]));
  const types = new Set([...Object.keys(m.redactionExpected), ...Object.keys(m.redactionFound)]);
  // redactionAtLeast — эталон знает только виды данных (отложенный набор): проверяем «не меньше»
  m.redactionExact = truth.redactionAtLeast ? null : true;
  for (const type of types) {
    const exp = m.redactionExpected[type] || 0;
    const got = m.redactionFound[type] || 0;
    if (got !== exp && m.redactionExact !== null) m.redactionExact = false;
    if (got < exp) m.errors.push(`удалено ${type}: ${got} < ${exp}`);
    else if (got > exp && !truth.redactionAtLeast) m.errors.push(`удалено ${type}: ${got} > ${exp} (лишнее место в отчёте)`);
  }
  return m;
}

/**
 * Расхождения файла для итога сверки: ошибки (в том числе по операциям), лишние операции, утечки ПДн.
 * Пустой список — файл совпал с эталоном (✓ в --summary); --eval возвращает 1, если хотя бы у одного файла список не пуст.
 */
export function evalIssues(f) {
  return [...(f.errors || []), ...(f.piiLeaks || []).map((l) => `утечка ПДн: ${l.type}`)];
}

/** Сверка всех эталонов папки → { files, summary }. */
export async function evaluateDir(dir = SAMPLES_DIR, opts = {}) {
  const files = [];
  for (const name of readdirSync(dir).filter((n) => n.endsWith('.truth.json')).sort()) {
    const truth = JSON.parse(readFileSync(join(dir, name), 'utf8'));
    const path = join(dir, truth.file);
    const t0 = Date.now();
    const result = await importFile(path, { today: truth.today, password: truth.password, knownOps: truth.knownOps, ...opts });
    const ms = Date.now() - t0;
    files.push({ ...evaluateResult(result, truth), ms, layout: result.statement.layout });
  }
  const pos = files.filter((f) => f.expectedOk);
  const neg = files.filter((f) => !f.expectedOk);
  const sum = (k) => pos.reduce((s, f) => s + (f[k] || 0), 0);
  const summary = {
    files: files.length,
    positive: pos.length,
    negative: neg.length,
    operations: sum('truthOps'),
    parsed: sum('parsedOps'),
    matched: sum('matched'),
    wrongSign: sum('wrongSign'),
    recall: sum('truthOps') ? sum('matched') / sum('truthOps') : 1,
    precision: sum('parsedOps') ? sum('matched') / sum('parsedOps') : 1,
    typeAccuracy: sum('typeN') ? sum('typeOk') / sum('typeN') : null,
    categoryAccuracy: sum('catN') ? sum('catOk') / sum('catN') : null,
    counterpartyAccuracy: sum('cpN') ? sum('cpOk') / sum('cpN') : null,
    recurring: `${sum('recurringFound')}/${sum('recurringExpected')}`,
    recurringExtra: sum('recurringExtra'),
    redactionExact: `${pos.filter((f) => f.redactionExact === true).length}/${pos.filter((f) => f.redactionExact !== null).length}`,
    redactionTypesFound: `${pos.filter((f) => !f.errors.some((e) => e.startsWith('удалено'))).length}/${pos.length}`,
    namesKept: `${sum('keepExpected') - pos.reduce((s, f) => s + (f.keepMissing || []).length, 0)}/${sum('keepExpected')}`,
    negativesCorrect: `${neg.filter((f) => f.errorMatch).length}/${neg.length}`,
    filesWithoutErrors: `${files.filter((f) => !f.errors.length).length}/${files.length}`,
    piiLeaks: files.reduce((s, f) => s + f.piiLeaks.length, 0),
    msTotal: files.reduce((s, f) => s + f.ms, 0),
  };
  return { files, summary };
}

/**
 * Время разбора файла: первый запуск (с загрузкой pdf.js и созданием шаблонов — msFirst), затем runs замеров подряд.
 * Замеряется весь импорт, как в приложении: чтение текста PDF, разбор, маскирование, сверка, регулярные.
 * → { file, ok, pages, operations, runs, msFirst, msMedian, msMin, msMax, node, platform }
 */
export async function benchFile(path, opts = {}) {
  const runs = Math.max(1, Math.min(50, Number(opts.runs) || 7));
  const { runs: _runs, ...importOpts } = opts;
  const t1 = performance.now();
  let r = await importFile(path, importOpts);
  const first = performance.now() - t1;
  const times = [];
  for (let k = 0; k < runs; k++) {
    const t0 = performance.now();
    r = await importFile(path, importOpts);
    times.push(performance.now() - t0);
  }
  times.sort((a, b) => a - b);
  const ms = (x) => Math.round(x * 10) / 10;
  return {
    file: basename(path), ok: r.ok, pages: r.statement.pages, operations: r.operations.length, runs,
    msFirst: ms(first), msMedian: ms(times[Math.floor((runs - 1) / 2)]), msMin: ms(times[0]), msMax: ms(times[runs - 1]),
    node: process.version, platform: `${process.platform} ${process.arch}`,
  };
}

// ---------------------------------------------------------------------
// Командная строка
// ---------------------------------------------------------------------

function parseArgs(argv) {
  const a = { files: [], pretty: false, summary: false, eval: false };
  for (let i = 0; i < argv.length; i++) {
    const v = argv[i];
    if (v === '--pretty') a.pretty = true;
    else if (v === '--summary') a.summary = true;
    else if (v === '--eval') a.eval = true;
    else if (v === '--bench') a.bench = true;
    else if (v === '--runs') a.runs = Number(argv[++i]);
    else if (v === '--today') a.today = argv[++i];
    else if (v === '--device-today') a.deviceToday = argv[++i];
    else if (v === '--password') a.password = argv[++i];
    else if (v === '--known') a.known = argv[++i];
    else if (v === '--out') a.out = argv[++i];
    else if (v === '--help' || v === '-h') a.help = true;
    else a.files.push(v);
  }
  return a;
}

const HELP = `Импорт выписок: файл → JSON без персональных данных.
  node tools/statement-cli.mjs <файл|папка>… [--today ГГГГ-ММ-ДД] [--device-today ГГГГ-ММ-ДД] [--password …]
                               [--known data/mock-bank-api.json] [--pretty] [--summary] [--out <папка>]
  node tools/statement-cli.mjs --eval [папка]   сверка с эталонами *.truth.json (по умолчанию app/samples/statements);
                               код 1 — любое расхождение: операция, знак, тип, категория, контрагент, итоги, регулярные,
                               отчёт об удалённом, утечка ПДн (те же условия, что у проверки в конвейере)
  node tools/statement-cli.mjs --bench <файл>… [--runs 7] [--today …]   время разбора: прогрев и медиана замеров`;

function expand(paths) {
  const out = [];
  for (const p of paths) {
    if (existsSync(p) && statSync(p).isDirectory()) {
      for (const n of readdirSync(p).sort()) if (/\.(pdf|csv|txt)$/i.test(n)) out.push(join(p, n));
    } else out.push(p);
  }
  return out;
}

function shortSummary(name, r) {
  if (!r.ok) return `${name}: ошибка ${r.error.code} — ${r.error.message}`;
  const red = r.redaction.removed.map((x) => `${x.type} ${x.count}`).join(', ') || 'нет';
  const why = r.checks.skippedReasons ? ` — ${Object.entries(r.checks.skippedReasons).map(([k, n]) => `${k} ${n}`).join(', ')}` : '';
  return `${name}: ${r.statement.layout}, ${r.statement.periodFrom}…${r.statement.periodTo}, операций ${r.checks.rowsParsed} (пропущено ${r.checks.rowsSkipped}${why}), `
    + `поступления ${r.checks.incomeTotal}, списания ${r.checks.expenseTotal}, итоги ${r.checks.totalsMatch}, цепочка ${r.checks.balanceChain}, `
    + `регулярных ${r.recurring.length}, удалено ПДн ${r.redaction.total} (${red})`;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help || (!args.eval && !args.files.length)) { console.log(HELP); return args.help ? 0 : 2; }
  if (args.bench) {
    let code = 0;
    for (const file of expand(args.files)) {
      const b = await benchFile(file, { today: args.today, deviceToday: args.deviceToday, password: args.password, runs: args.runs });
      if (!b.ok) code = 1;
      console.log(JSON.stringify(b));
    }
    return code;
  }
  if (args.eval) {
    const dir = args.files[0] ? resolve(args.files[0]) : SAMPLES_DIR;
    const { files, summary } = await evaluateDir(dir);
    if (args.summary) {
      for (const f of files) {
        const issues = evalIssues(f);
        console.log(`${issues.length ? '✗' : '✓'} ${f.file} — ${f.expectedOk ? `${f.matched}/${f.truthOps} операций` : `ошибка ${f.errorCode}`}${issues.length ? `: ${issues.join('; ')}` : ''}`);
      }
      console.log(JSON.stringify(summary, null, 2));
    } else {
      console.log(JSON.stringify({ summary, files }, null, args.pretty ? 2 : 0));
    }
    return files.every((f) => !evalIssues(f).length) ? 0 : 1;
  }
  let knownOps;
  if (args.known) {
    const k = JSON.parse(readFileSync(args.known, 'utf8'));
    knownOps = Array.isArray(k) ? k : k.transactions;
  }
  const list = expand(args.files);
  if (args.out) mkdirSync(args.out, { recursive: true });
  let code = 0;
  for (const file of list) {
    const r = await importFile(file, { today: args.today, deviceToday: args.deviceToday, password: args.password, knownOps });
    if (!r.ok) code = 1;
    const json = JSON.stringify(r, null, args.pretty ? 2 : 0);
    // имя с расширением: выписка.pdf и выписка.csv не перезаписывают друг друга
    if (args.out) writeFileSync(join(args.out, `${basename(file)}.json`), `${json}\n`);
    if (args.summary || args.out) console.log(shortSummary(basename(file), r));
    else console.log(json);
  }
  return code;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().then((code) => { process.exitCode = code; }, (e) => { console.error(`statement-cli: ${e && e.message}`); process.exitCode = 1; });
}
