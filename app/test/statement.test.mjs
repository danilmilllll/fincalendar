// Импорт выписок: сквозные проверки на тестовых выписках app/samples/statements (эталоны *.truth.json).
// Главный инвариант: в результате разбора нет ни одного значения из поля pii эталона — ни на одном примере.
// node --test app/test/ — Node 18, без зависимостей (pdf.js — из app/vendor/pdfjs через tools/statement-cli.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, mkdtempSync, writeFileSync, copyFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { importStatement, statementMonths, LOW_CONFIDENCE, STATEMENT_PARSER_VERSION } from '../src/statement/index.js';
import { LIMITS, ERROR_MESSAGES } from '../src/statement/errors.js';
import { PII_TYPES } from '../src/statement/pii.js';
import { LABELS } from '../src/statement/classify.js';
import { ALL_CATEGORIES, spendingByCategory } from '../src/categories.js';
import { importFile, loadPdfjs, evaluateResult, evalIssues, findPiiLeaks, normText, SAMPLES_DIR } from '../../tools/statement-cli.mjs';

const CLI = fileURLToPath(new URL('../../tools/statement-cli.mjs', import.meta.url));

const TRUTHS = readdirSync(SAMPLES_DIR).filter((n) => n.endsWith('.truth.json')).sort()
  .map((n) => ({ name: n, ...JSON.parse(readFileSync(join(SAMPLES_DIR, n), 'utf8')) }));
const STORY_PDF = join(SAMPLES_DIR, 'story-other-bank.pdf');
const STORY_CSV = join(SAMPLES_DIR, 'story-other-bank.csv');
const TODAY = '2026-10-11';
const OP_TYPES = new Set(['income', 'card', 'payment', 'transfer', 'cash', 'fee', 'refund']);
const CATEGORY_IDS = new Set(ALL_CATEGORIES.map((c) => c.id));

const results = new Map();
/** Результат разбора примера по эталону (один раз на файл и набор параметров). */
async function resultOf(t) {
  if (!results.has(t.name)) results.set(t.name, await importFile(join(SAMPLES_DIR, t.file), { today: t.today, password: t.password, knownOps: t.knownOps }));
  return results.get(t.name);
}

const csvText = (rows) => rows.map((r) => r.join(';')).join('\n');

test('Тестовый набор: пять и больше макетов PDF, CSV, скан, пароль, «не выписка»', async () => {
  const layouts = new Set();
  let csv = 0;
  const errors = new Set();
  for (const t of TRUTHS) {
    const r = await resultOf(t);
    if (r.ok && t.file.endsWith('.pdf')) layouts.add(t.file);
    if (r.ok && t.file.endsWith('.csv')) csv++;
    if (!r.ok) errors.add(r.error.code);
    assert.ok(Array.isArray(t.pii), `${t.name}: в эталоне нет поля pii`);
  }
  assert.ok(layouts.size >= 5, `PDF-макетов ${layouts.size}`);
  assert.ok(csv >= 2, `CSV ${csv}`);
  for (const code of ['no_text_layer', 'encrypted', 'not_supported', 'no_table', 'empty']) assert.ok(errors.has(code), `нет негативного примера ${code}`);
});

test('Каждый пример совпадает с эталоном: операции, знак, тип, категория, итоги, регулярные, отчёт об удалении', async (t) => {
  for (const truth of TRUTHS) {
    await t.test(truth.name, async () => {
      const m = evaluateResult(await resultOf(truth), truth);
      assert.deepEqual(m.errors, [], m.errors.join('; '));
      // тип, категория и контрагент каждой операции — тоже часть эталона: расхождение не проходит молча
      assert.deepEqual(m.misses || [], [], (m.misses || []).join('; '));
      assert.deepEqual(evalIssues(m), []);
      if (m.expectedOk) {
        assert.equal(m.matched, m.truthOps, (m.misses || []).join('; '));
        assert.equal(m.extra, 0, (m.extraOps || []).join('; '));
      }
    });
  }
});

test('Сверка ловит порчу эталона во временной копии: тип, категория, контрагент, лишняя и ненайденная операция, знак, лишняя регулярная — ошибка, код 1 и ✗', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'fc-eval-'));
  try {
    const name = 'export-cp1251-csv.truth.json';
    const truth = JSON.parse(readFileSync(join(SAMPLES_DIR, name), 'utf8'));
    copyFileSync(join(SAMPLES_DIR, truth.file), join(dir, truth.file));
    const result = await importFile(join(dir, truth.file), { today: truth.today, password: truth.password, knownOps: truth.knownOps });
    assert.deepEqual(evalIssues(evaluateResult(result, truth)), [], 'неиспорченный эталон должен совпасть');
    const spoil = {
      категория: (t) => { t.operations[0].category = t.operations[0].category === 'transport' ? 'groceries' : 'transport'; },
      тип: (t) => { t.operations[1].type = t.operations[1].type === 'fee' ? 'card' : 'fee'; },
      контрагент: (t) => { t.operations[2].counterparty = 'Такого названия в выписке нет'; },
      'лишних операций': (t) => { t.operations.splice(3, 1); },
      // операция эталона, которой нет в выписке, — «нет»; та же сумма с другим знаком — «знак»
      ': нет': (t) => { t.operations.push({ date: t.operations[0].date, amount: -123.45, type: 'card', category: 'other' }); },
      ': знак': (t) => { t.operations[0].amount = -t.operations[0].amount; },
    };
    for (const [what, fn] of Object.entries(spoil)) {
      const bad = structuredClone(truth);
      fn(bad);
      const issues = evalIssues(evaluateResult(result, bad));
      assert.ok(issues.some((e) => e.includes(what)), `${what}: ${issues.join('; ')}`);
    }
    // лишняя регулярная операция: из эталона выписки с регулярными платежами убрали одну
    const story = JSON.parse(readFileSync(join(SAMPLES_DIR, 'story-other-bank-csv.truth.json'), 'utf8'));
    const storyResult = await resultOf({ name: 'story-other-bank-csv.truth.json', ...story });
    const fewer = structuredClone(story);
    fewer.recurring.pop();
    assert.ok(evalIssues(evaluateResult(storyResult, fewer)).some((e) => e.startsWith('лишних регулярных операций')));
    // командная строка: испорченный эталон — код 1 и ✗, исправленный — код 0 и ✓
    const bad = structuredClone(truth);
    spoil.категория(bad);
    writeFileSync(join(dir, name), JSON.stringify(bad));
    const failed = spawnSync(process.execPath, [CLI, '--eval', dir, '--summary'], { encoding: 'utf8' });
    assert.equal(failed.status, 1, failed.stdout + failed.stderr);
    assert.match(failed.stdout, /✗ export-cp1251\.csv — 11\/11 операций: операция 2026-10-01 41000: категория/);
    writeFileSync(join(dir, name), JSON.stringify(truth));
    const passed = spawnSync(process.execPath, [CLI, '--eval', dir, '--summary'], { encoding: 'utf8' });
    assert.equal(passed.status, 0, passed.stdout + passed.stderr);
    assert.match(passed.stdout, /✓ export-cp1251\.csv — 11\/11 операций/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Инвариант: ни одной ПДн из эталона в результате ни на одном примере', async (t) => {
  for (const truth of TRUTHS) {
    await t.test(truth.name, async () => {
      const r = await resultOf(truth);
      assert.deepEqual(findPiiLeaks(r, truth), []);
      // и буквальная проверка контракта: JSON.stringify(result) не содержит значения
      const json = JSON.stringify(r);
      for (const p of truth.pii) assert.ok(!json.includes(p.value), `${p.type} найдено в результате`);
      // полные номера: в результате нет последовательностей из 10+ цифр
      for (const op of r.operations) assert.ok(!/\d{10,}/.test(op.counterparty.replace(/\D/g, '')), op.counterparty);
    });
  }
});

test('Проверка инварианта сама ловит утечки: падеж фамилии, номер в другой записи, имя ящика; имя в названии магазина — не утечка', () => {
  const truth = { pii: [
    { type: 'fio', value: 'Зорина Вера Тихоновна' }, { type: 'phone', value: '+7 (999) 000-12-34' },
    { type: 'email', value: 'vera.zorina@example.org' }, { type: 'person_name', value: 'Анна С.' }, { type: 'account', value: '40817810000000004417' },
  ] };
  const leaks = (s) => findPiiLeaks({ operations: [{ counterparty: s }] }, truth).map((x) => x.type);
  assert.deepEqual(leaks('Перевод от Зориной'), ['fio'], 'фамилия в другом падеже');
  assert.deepEqual(leaks('Вере Тихоновне'), ['fio'], 'отчество в другом падеже');
  assert.deepEqual(leaks('тел. 8 999 000 12 34'), ['phone'], 'последние 10 цифр телефона');
  assert.deepEqual(leaks('vera.zorina'), ['email'], 'имя ящика без домена');
  assert.deepEqual(leaks('счёт 4081 7810 0000 0000 4417'), ['account'], 'номер группами');
  assert.deepEqual(leaks('Кафе «Анна Пицца»'), [], 'имя в названии магазина');
  assert.deepEqual(leaks('Перевод физлицу'), []);
});

test('Форма результата по контракту (contracts.md, раздел 3)', async () => {
  for (const truth of TRUTHS) {
    const r = await resultOf(truth);
    assert.equal(typeof r.ok, 'boolean');
    for (const k of ['periodFrom', 'periodTo', 'accountMask', 'currency', 'layout']) assert.ok(k in r.statement, `${truth.name}: statement.${k}`);
    for (const k of ['rowsParsed', 'rowsSkipped', 'incomeTotal', 'expenseTotal', 'totalsMatch', 'balanceChain', 'duplicates']) assert.ok(k in r.checks, `${truth.name}: checks.${k}`);
    assert.ok(Array.isArray(r.operations) && Array.isArray(r.recurring) && Array.isArray(r.redaction.removed));
    assert.equal(r.diagnostics, undefined, 'диагностика — только по запросу');
    if (!r.ok) {
      assert.deepEqual(Object.keys(r.error).sort(), ['code', 'message', 'reason']);
      assert.equal(r.operations.length, 0);
      continue;
    }
    assert.equal(r.statement.currency, 'RUB');
    assert.ok(r.statement.accountMask === null || /^••\d{4}$/.test(r.statement.accountMask), r.statement.accountMask);
    assert.match(r.statement.periodFrom, /^\d{4}-\d{2}-\d{2}$/);
    assert.ok(r.statement.periodFrom <= r.statement.periodTo);
    assert.equal(r.checks.rowsParsed, r.operations.length);
    const ids = new Set();
    for (const op of r.operations) {
      assert.ok(!ids.has(op.id), `повтор id ${op.id}`);
      ids.add(op.id);
      assert.match(op.date, /^\d{4}-\d{2}-\d{2}$/);
      assert.ok(Number.isFinite(op.amount) && op.amount !== 0);
      assert.equal(op.currency, 'RUB');
      assert.ok(OP_TYPES.has(op.type), op.type);
      assert.ok(CATEGORY_IDS.has(op.category), op.category);
      assert.ok(op.mcc === null || (Number.isInteger(op.mcc) && op.mcc >= 0 && op.mcc <= 9999));
      assert.ok(typeof op.counterparty === 'string' && op.counterparty.length > 0);
      assert.equal(op.source, 'statement');
      assert.ok(op.confidence >= 0 && op.confidence <= 1);
      if (op.category === 'income') assert.ok(op.amount > 0, `${op.date} ${op.amount}: «Поступления» только у поступлений`);
      if (op.amount > 0) assert.ok(op.category === 'income' || op.type === 'refund', `${op.date} ${op.amount} ${op.category}`);
    }
    // отчёт «Что мы удалили»: только виды из контракта, в его порядке, без значений
    const types = r.redaction.removed.map((x) => x.type);
    assert.deepEqual(types, PII_TYPES.filter((x) => types.includes(x)));
    assert.equal(r.redaction.total, r.redaction.removed.reduce((s, x) => s + x.count, 0));
    for (const x of r.redaction.removed) assert.deepEqual(Object.keys(x).sort(), ['count', 'type']);
    for (const c of r.recurring) {
      for (const k of ['id', 'kind', 'direction', 'title', 'counterparty', 'category', 'amount', 'period', 'occurrences', 'dates', 'nextDate', 'confidence', 'operationIds']) assert.ok(k in c, `recurring.${k}`);
      assert.equal(c.dates.length, c.occurrences);
      assert.ok(c.nextDate > (truth.today || r.statement.periodTo), `${c.title}: ${c.nextDate}`);
      for (const id of c.operationIds) assert.ok(ids.has(id));
    }
  }
});

test('Сюжет примера: счёт ••4417, подработка около 20-го, кредитная карта 15-го, 11 видов удалённых данных', async () => {
  const truth = TRUTHS.find((t) => t.file === 'story-other-bank.pdf');
  const r = await resultOf(truth);
  assert.equal(r.ok, true);
  assert.equal(r.statement.accountMask, '••4417');
  assert.equal(r.statement.periodFrom, '2026-07-01');
  assert.equal(r.statement.periodTo, '2026-10-10');
  assert.equal(r.statement.pages >= 1, true);
  assert.equal(r.checks.totalsMatch, true);
  assert.equal(r.checks.balanceChain, true);
  assert.equal(r.redaction.removed.length, 11);
  const side = r.recurring.find((c) => c.kind === 'side_income');
  assert.ok(side && /Студия Пиксель/.test(side.title) && side.nextDate === '2026-10-20' && side.dayOfMonth === 20);
  assert.deepEqual(side.dates, ['2026-07-20', '2026-08-20', '2026-09-18']);
  assert.ok(side.confidence >= 0.65, 'три устойчивых повтора — включён по умолчанию');
  const loan = r.recurring.find((c) => c.kind === 'loan');
  assert.ok(loan && /кредитной карты ••7731/.test(loan.title) && loan.nextDate === '2026-10-15' && loan.direction === 'out');
  // переводы между своими счетами: отмечены и не попадают в траты и поступления
  const own = r.operations.filter((op) => op.ownTransfer);
  assert.equal(own.length, 2);
  assert.ok(own.every((op) => op.counterparty === LABELS.own));
  assert.ok(!r.recurring.some((c) => c.counterparty === LABELS.own));
  const spend = spendingByCategory(r.operations);
  assert.ok(!spend.some((x) => x.id === 'transfers' && x.amount === 10000));
  // типы сюжета: снятие наличных, возврат, кешбэк, комиссия, переводы людям
  for (const type of ['cash', 'refund', 'fee', 'transfer', 'income', 'card', 'payment']) assert.ok(r.operations.some((op) => op.type === type), type);
  assert.ok(r.operations.some((op) => op.counterparty === LABELS.p2pOut));
  assert.ok(r.operations.some((op) => op.counterparty === LABELS.cashback));
  // названия организаций остаются, даже если похожи на имена
  for (const name of ['Кафе «Анна Пицца»', 'Кофейня «Вера и Надежда»', 'ООО «Студия Пиксель»']) {
    assert.ok(r.operations.some((op) => normText(op.counterparty).includes(normText(name))), name);
  }
});

test('Сюжет: PDF и CSV одной выписки дают одни и те же операции', async () => {
  const pdf = await importFile(STORY_PDF, { today: TODAY });
  const csv = await importFile(STORY_CSV, { today: TODAY });
  const key = (op) => `${op.date} ${op.amount} ${op.type} ${op.category}`;
  assert.deepEqual(csv.operations.map(key).sort(), pdf.operations.map(key).sort());
  assert.deepEqual(csv.recurring.map((c) => `${c.kind} ${c.amount} ${c.nextDate}`).sort(), pdf.recurring.map((c) => `${c.kind} ${c.amount} ${c.nextDate}`).sort());
  assert.equal(csv.statement.pages, null, 'у CSV страниц нет');
});

test('CSV можно передать текстом: { text } даёт тот же результат, что и байты', async () => {
  const bytes = new Uint8Array(readFileSync(STORY_CSV));
  const a = await importStatement({ bytes, name: 'x.csv' }, { today: TODAY });
  const b = await importStatement({ text: new TextDecoder().decode(bytes) }, { today: TODAY });
  assert.deepEqual(b, a);
});

test('Разбор детерминирован, а байты вызывающего не меняются', async () => {
  const bytes = new Uint8Array(readFileSync(STORY_PDF));
  const copy = bytes.slice();
  const a = await importStatement({ bytes, name: 'a.pdf' }, { pdfjs: loadPdfjs(), today: TODAY });
  const b = await importStatement({ bytes, name: 'b.pdf' }, { pdfjs: loadPdfjs(), today: TODAY });
  assert.deepEqual(a, b);
  assert.deepEqual(bytes, copy);
});

test('pdf.js берётся из globalThis.pdfjsLib, если не передан явно (так он подключён в app/index.html)', async () => {
  const had = Object.prototype.hasOwnProperty.call(globalThis, 'pdfjsLib');
  const prev = globalThis.pdfjsLib;
  globalThis.pdfjsLib = loadPdfjs();
  try {
    const r = await importStatement({ bytes: new Uint8Array(readFileSync(STORY_PDF)), name: 's.pdf' }, { today: TODAY });
    assert.equal(r.ok, true);
    assert.equal(r.operations.length, 66);
  } finally {
    if (had) globalThis.pdfjsLib = prev; else delete globalThis.pdfjsLib;
  }
});

test('Пароль: без пароля — encrypted, неверный — encrypted_wrong, верный — разбор', async () => {
  const path = join(SAMPLES_DIR, 'encrypted-2468.pdf');
  const none = await importFile(path, {});
  assert.equal(none.error.code, 'encrypted');
  assert.equal(none.error.reason, 'encrypted');
  const wrong = await importFile(path, { password: '0000' });
  assert.equal(wrong.error.code, 'encrypted');
  assert.equal(wrong.error.reason, 'encrypted_wrong');
  assert.equal(wrong.error.message, ERROR_MESSAGES.encrypted_wrong);
  const ok = await importFile(path, { password: '2468' });
  assert.equal(ok.ok, true);
  assert.ok(ok.operations.length > 0);
});

test('Ошибки: функция не бросает исключений, в сообщении нет фрагментов файла', async () => {
  const secret = 'Секретов Иван Петрович, паспорт 45 01 123456';
  const cases = [
    [undefined, 'not_supported'],
    [{}, 'not_supported'],
    [{ bytes: new Uint8Array(0) }, 'empty'],
    [{ text: '   ' }, 'empty'],
    [{ text: `${secret}\nПросто письмо без операций.` }, 'not_supported'],
    [{ bytes: new TextEncoder().encode(`%PDF-1.7\n${secret}\n%%EOF`), name: 'x.pdf' }, 'not_supported'],
    [{ bytes: Uint8Array.from({ length: 5000 }, (_, i) => (i * 7919) % 256), name: 'x.bin' }, 'not_supported'],
    [{ bytes: new Uint8Array(LIMITS.maxBytes + 1), name: 'big.csv' }, 'too_large'],
  ];
  for (const [input, code] of cases) {
    const r = await importStatement(input, { pdfjs: loadPdfjs() });
    assert.equal(r.ok, false);
    assert.equal(r.error.code, code, JSON.stringify(r.error));
    assert.ok(!JSON.stringify(r).includes('Секретов') && !JSON.stringify(r).includes('123456'));
  }
  // без pdf.js PDF разобрать нельзя — понятная ошибка, а не исключение
  const had = Object.prototype.hasOwnProperty.call(globalThis, 'pdfjsLib');
  const prev = globalThis.pdfjsLib;
  delete globalThis.pdfjsLib;
  try {
    const r = await importStatement({ bytes: new Uint8Array(readFileSync(STORY_PDF)) }, {});
    assert.equal(r.ok, false);
    assert.equal(r.error.code, 'not_supported');
  } finally {
    if (had) globalThis.pdfjsLib = prev;
  }
});

test('Этапы для экрана разбора: read → table → rows {n} → redact → check; ошибка обработчика не мешает', async () => {
  const stages = [];
  const r = await importFile(STORY_PDF, { today: TODAY, onProgress: (stage, info) => { stages.push([stage, info.n]); if (stage === 'table') throw new Error('сбой интерфейса'); } });
  assert.equal(r.ok, true);
  const names = stages.map((s) => s[0]).filter((s, i, a) => s !== a[i - 1]);
  assert.deepEqual(names, ['read', 'table', 'rows', 'redact', 'check']);
  const rows = stages.filter((s) => s[0] === 'rows').map((s) => s[1]);
  assert.equal(rows[0], 0);
  assert.equal(rows[rows.length - 1], r.operations.length);
});

test('Дубли: операции банка с той же суммой у другого получателя — не дубли; повторный импорт — дубли', async () => {
  const bank = JSON.parse(readFileSync(new URL('../../data/mock-bank-api.json', import.meta.url), 'utf8')).transactions;
  const withBank = await importFile(STORY_PDF, { today: TODAY, knownOps: bank });
  assert.equal(withBank.checks.duplicates, 0, 'такси за 1100 ₽ в банке и проездной за 1100 ₽ в выписке — разные операции');
  const first = await importFile(STORY_PDF, { today: TODAY });
  const again = await importFile(STORY_CSV, { today: TODAY, knownOps: first.operations });
  assert.equal(again.checks.duplicates, again.operations.length);
  assert.ok(again.operations.every((op) => first.operations.some((k) => k.id === op.duplicateOf)));
  assert.equal(again.recurring.length, 0, 'регулярные из повторов не дублируются');
  // зеркальный перевод между своими счетами: в банке −20 000, в выписке +20 000 «Перевод между своими счетами»
  const mirror = await importFile(STORY_PDF, { today: TODAY, knownOps: [{ id: 'tx-own', date: '2026-07-01', amount: -20000, type: 'transfer', counterparty: 'Перевод на свой счёт в другом банке' }] });
  assert.equal(mirror.checks.duplicates, 1);
  assert.equal(mirror.operations.find((op) => op.duplicateOf).ownTransfer, true);
});

test('«Сегодня» задаёт следующую дату регулярных: после 15 октября платёж по карте — 15 ноября', async () => {
  const r = await importFile(STORY_PDF, { today: '2026-10-16' });
  assert.equal(r.recurring.find((c) => c.kind === 'loan').nextDate, '2026-11-15');
  assert.equal(r.recurring.find((c) => c.kind === 'side_income').nextDate, '2026-10-20');
});

test('Неуверенные строки и месяцы выписки', async () => {
  assert.equal(LOW_CONFIDENCE, 0.7);
  assert.match(STATEMENT_PARSER_VERSION, /^\d+\.\d+\.\d+$/);
  const r = await importFile(STORY_PDF, { today: TODAY });
  assert.deepEqual(statementMonths(r), ['2026-07', '2026-08', '2026-09', '2026-10']);
  assert.ok(r.operations.every((op) => op.confidence >= LOW_CONFIDENCE), 'в чистом PDF все строки уверенные');
  assert.deepEqual(statementMonths({ statement: {} }), []);
});

test('Маленькая CSV-выписка: категории по описанию, переводы людям без имён, ИП без имени', async () => {
  const text = csvText([
    ['Дата', 'Описание', 'Сумма'],
    ['01.09.2026', 'Оплата. Аптека «Здоровье рядом»', '-612,40'],
    ['02.09.2026', 'Перевод по СБП от Гусевой Марии Олеговны, тел. +7 916 555-12-34', '3 000,00'],
    ['03.09.2026', 'Оплата. ИП Сорокин А.В. Шиномонтаж', '-2 400,00'],
    ['04.09.2026', 'Снятие наличных в банкомате', '-5 000,00'],
    ['05.09.2026', 'Перевод Лебедеву К. на карту ****5521', '-1 500,00'],
    ['06.09.2026', 'Кафе «Пельменная №1»', '-845,00'],
  ]);
  const r = await importStatement({ text }, { today: '2026-09-10' });
  assert.equal(r.ok, true, JSON.stringify(r.error));
  const json = JSON.stringify(r);
  for (const bad of ['Гусев', 'Мари', 'Олегов', 'Сорокин', 'Лебедев', '555-12-34', '5521']) assert.ok(!json.includes(bad), bad);
  const by = (n) => r.operations[n];
  assert.equal(by(0).category, 'health');
  assert.equal(by(1).counterparty, LABELS.p2pIn);
  assert.equal(by(1).category, 'income');
  assert.ok(/ИП/.test(by(2).counterparty) && by(2).category === 'auto', by(2).counterparty);
  assert.equal(by(3).type, 'cash');
  assert.equal(by(4).counterparty, LABELS.p2pOut);
  assert.equal(by(5).category, 'cafe');
  const types = Object.fromEntries(r.redaction.removed.map((x) => [x.type, x.count]));
  assert.equal(types.person_name, 3);
  assert.equal(types.phone, 1);
  assert.equal(types.card, 1);
});

test('Остатки: входящий и исходящий — из колонки остатка, если цепочка сходится; напечатанные главнее; при разрыве не выводятся', async () => {
  const head = ['Выписка по счёту ••4410', 'Период: 01.10.2026 - 07.10.2026', 'Дата;Описание;Сумма;Остаток'];
  const rows = [
    ['01.10.2026', 'Зарплата ООО «Вектор»', '50000,00', '51500,00'],
    ['03.10.2026', 'Кофейня «Ветка»', '-350,00', '51150,00'],
    ['05.10.2026', 'Аптека «Зелёный лист»', '-1200,50', '49949,50'],
    ['07.10.2026', 'Такси «Попутчик»', '-410,00', '49539,50'],
  ];
  const run = (lines) => importStatement({ text: lines.join('\n') }, { today: TODAY });
  const balances = (r) => [r.statement.openingBalance, r.statement.closingBalance, r.statement.balanceSource];
  // старые операции сверху и новые сверху: входящий — остаток до первой по времени операции, исходящий — после последней
  for (const [label, list] of [['старые сверху', rows], ['новые сверху', [...rows].reverse()]]) {
    const r = await run([...head, ...list.map((x) => x.join(';'))]);
    assert.equal(r.ok, true, label);
    assert.equal(r.checks.balanceChain, true, label);
    assert.deepEqual(balances(r), [1500, 49539.5, 'column'], label);
    assert.deepEqual(r.operations.map((op) => op.date), ['2026-10-01', '2026-10-03', '2026-10-05', '2026-10-07'], label);
  }
  // остатки напечатаны в шапке — берём их, источник «printed»
  const printed = await run([...head.slice(0, 2), 'Входящий остаток: 1 500,00', 'Исходящий остаток: 49 539,50', head[2], ...rows.map((x) => x.join(';'))]);
  assert.deepEqual(balances(printed), [1500, 49539.5, 'printed']);
  // цепочка остатков разорвана — выводить остатки не из чего
  const broken = await run([...head, ...rows.map((x, i) => (i === 2 ? [x[0], x[1], x[2], '40000,00'] : x).join(';'))]);
  assert.equal(broken.checks.balanceChain, false);
  assert.deepEqual(balances(broken), [null, null, null]);
  // эталоны: у двух выгрузок остатки выведены из колонки, у сюжета — напечатаны в выписке
  for (const [file, source] of [['export-cp1251.csv', 'column'], ['export-comma-overdraft.csv', 'column'], ['story-other-bank.pdf', 'printed']]) {
    const truth = TRUTHS.find((t) => t.file === file);
    assert.ok(truth, file);
    assert.equal(truth.statement.balanceSource, source, `${file}: эталон`);
    const r = await resultOf(truth);
    assert.equal(r.statement.balanceSource, source, file);
    assert.equal(r.statement.closingBalance, truth.statement.closingBalance, file);
  }
});

test('Выписка без таблицы: строка подвала «Исполнитель: …» не приклеивается к описанию последней операции', async () => {
  const truth = TRUTHS.find((t) => t.file === 'layout-lines.pdf');
  const r = await resultOf(truth);
  assert.equal(r.ok, true);
  assert.equal(r.statement.layout, 'pdf:lines:both');
  const last = r.operations[r.operations.length - 1];
  assert.deepEqual([last.date, last.amount, last.counterparty], ['2026-10-10', -312.4, 'Аптека «Зелёный лист»']);
  assert.equal(last.category, 'health');
  for (const op of r.operations) assert.ok(!/Исполнитель|Петров/.test(op.counterparty), op.counterparty);
});

test('Тестовые PDF воспроизводимы: постоянные /ID и даты в метаданных, без XMP с датой и идентификатором печати', () => {
  // зашифрованный пример пересоздаётся только по явному ключу генератора, испорченный — обрезок другого файла
  const skip = new Set(['encrypted-2468.pdf', 'negative-damaged.pdf']);
  const files = readdirSync(SAMPLES_DIR).filter((n) => n.endsWith('.pdf') && !skip.has(n)).sort();
  assert.ok(files.length >= 14, `PDF ${files.length}`);
  for (const name of files) {
    const raw = readFileSync(join(SAMPLES_DIR, name)).toString('latin1');
    const h = createHash('md5').update(name, 'utf8').digest('hex').toUpperCase();
    const id = raw.match(/\/ID\s*\[\s*<([0-9A-F]+)>\s*<([0-9A-F]+)>\s*\]/i);
    assert.ok(id, `${name}: нет /ID`);
    assert.deepEqual([id[1].toUpperCase(), id[2].toUpperCase()], [h, h.split('').reverse().join('')], `${name}: /ID не из имени файла`);
    assert.ok(raw.includes("/CreationDate(D:20261001000000+03'00')"), `${name}: дата создания`);
    assert.ok(raw.includes("/ModDate(D:20261001000000+03'00')"), `${name}: дата изменения`);
    assert.ok(raw.includes('/Producer(fixtures)'), `${name}: программа записи`);
    assert.ok(!raw.includes('xmpmeta'), `${name}: XMP`);
  }
});
