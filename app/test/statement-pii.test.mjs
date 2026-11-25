// Маскирование персональных данных: тест-инварианты И-2, И-3, И-7, И-8, И-10, И-11, И-12
// из docs/security/pii-redaction-spec.md (раздел 10). И-1, И-4, И-5, И-6, И-9 — в statement.test.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { importStatement } from '../src/statement/index.js';
import { createRedactor, PII_TYPES } from '../src/statement/pii.js';
import { LABELS } from '../src/statement/classify.js';
import { importFile, findPiiLeaks, SAMPLES_DIR } from '../../tools/statement-cli.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const TRUTHS = readdirSync(SAMPLES_DIR).filter((n) => n.endsWith('.truth.json')).sort()
  .map((n) => ({ name: n, ...JSON.parse(readFileSync(join(SAMPLES_DIR, n), 'utf8')) }));
const results = new Map();
async function resultOf(t) {
  if (!results.has(t.name)) results.set(t.name, await importFile(join(SAMPLES_DIR, t.file), { today: t.today, password: t.password }));
  return results.get(t.name);
}

/** Все строки результата с путями: [путь, значение]. */
function strings(value, path = '', out = []) {
  if (typeof value === 'string') out.push([path, value]);
  else if (Array.isArray(value)) value.forEach((v, i) => strings(v, `${path}[${i}]`, out));
  else if (value && typeof value === 'object') for (const [k, v] of Object.entries(value)) strings(v, `${path}.${k}`, out);
  return out;
}
function keysDeep(value, out = new Set()) {
  if (Array.isArray(value)) value.forEach((v) => keysDeep(v, out));
  else if (value && typeof value === 'object') for (const [k, v] of Object.entries(value)) { out.add(k); keysDeep(v, out); }
  return out;
}

const PHONE_LIKE = /(?:\+7|(?:^|\D)8)[\s(\-]*\d{3}[\s)\-]*\d{3}[\s\-]*\d{2}[\s\-]*\d{2}(?!\d)/;

test('И-2, И-3: нет длинных номеров и маркеров ПДн ни в одной строке результата', async () => {
  for (const truth of TRUTHS) {
    const r = await resultOf(truth);
    for (const [path, s] of strings(r)) {
      if (path.endsWith('.message')) continue; // фиксированный текст ошибки
      if (/^\d{4}-\d{2}-\d{2}$/.test(s)) continue;
      assert.ok(!/\d{6,}/.test(s.replace(/(\d)[\s\-–]+(?=\d)/g, '$1')), `${truth.name} ${path}: «${s}»`);
      assert.ok(!/@|⟦|⟧/.test(s), `${truth.name} ${path}`);
      assert.ok(!/паспорт|снилс|(?:^|[^а-яё])инн(?![а-яё])|дата рождения|(?:^|[^а-яё])адрес/i.test(s), `${truth.name} ${path}: «${s}»`);
      assert.ok(!PHONE_LIKE.test(s), `${truth.name} ${path}: «${s}»`);
    }
    assert.ok(r.statement.accountMask === null || /^••\d{4}$/.test(r.statement.accountMask));
  }
});

test('И-7: в результате только поля контракта, без исходного текста, имени файла и метаданных', async () => {
  const allowed = new Set([
    'ok', 'error', 'code', 'reason', 'message', 'statement', 'periodFrom', 'periodTo', 'accountMask', 'currency', 'openingBalance', 'closingBalance', 'balanceSource', 'layout', 'pages',
    'operations', 'id', 'date', 'amount', 'type', 'category', 'mcc', 'counterparty', 'source', 'confidence', 'ownTransfer', 'duplicateOf',
    'checks', 'rowsParsed', 'rowsSkipped', 'skippedReasons', 'future', 'zero', 'incomeTotal', 'expenseTotal', 'declaredIncomeTotal', 'declaredExpenseTotal', 'totalsMatch', 'balanceChain', 'duplicates',
    'redaction', 'removed', 'count', 'total',
    'recurring', 'kind', 'direction', 'title', 'amountMin', 'amountMax', 'period', 'dayOfMonth', 'occurrences', 'dates', 'firstDate', 'lastDate', 'nextDate', 'operationIds',
  ]);
  for (const truth of TRUTHS) {
    const r = await resultOf(truth);
    const extra = [...keysDeep(r)].filter((k) => !allowed.has(k));
    assert.deepEqual(extra, [], truth.name);
    for (const op of r.operations) assert.ok(op.counterparty.length <= 64);
    const json = JSON.stringify(r);
    assert.ok(!json.includes(truth.file.replace(/\.(pdf|csv)$/, '')), `${truth.name}: имя файла в результате`);
  }
  // имя файла с фамилией и метаданные PDF не попадают в результат
  const bytes = new Uint8Array(readFileSync(join(SAMPLES_DIR, 'story-other-bank.pdf')));
  const r = await importStatement({ bytes, name: 'Выписка_Зорина_ВТ.pdf', mime: 'application/pdf' }, { pdfjs: (await import('../../tools/statement-cli.mjs')).loadPdfjs(), today: '2026-10-11' });
  assert.ok(!/Зорин|Выписка_/i.test(JSON.stringify(r)));
});

test('И-8: повторная очистка ничего не меняет; выписка без ПДн — пустой отчёт и те же контрагенты', async () => {
  const r = await resultOf(TRUTHS.find((t) => t.file === 'story-other-bank.pdf'));
  const red = createRedactor();
  for (const op of r.operations) {
    const again = red.redact(op.counterparty, { mode: 'description', keepCardMask: /кредитной карты/.test(op.counterparty) });
    assert.equal(again.text, op.counterparty);
    assert.deepEqual(again.found, []);
  }
  const clean = ['Дата;Описание;Сумма', '01.09.2026;Кофейня «Ветка»;-410,00', '02.09.2026;Продукты «Северный двор»;-1 250,00', '03.09.2026;Зарплата ООО «Ромашка»;50 000,00'].join('\n');
  const a = await importStatement({ text: clean }, { today: '2026-09-10' });
  assert.deepEqual(a.redaction, { removed: [], total: 0 });
  assert.deepEqual(a.operations.map((op) => op.counterparty), ['Кофейня «Ветка»', 'Продукты «Северный двор»', 'ООО «Ромашка»']);
});

test('И-10: во время разбора нет сетевых вызовов, записи в хранилище и ПДн в консоли', async () => {
  const calls = [];
  const saved = {};
  const spy = (name) => function () { calls.push(name); throw new Error(`${name} запрещён`); };
  for (const name of ['fetch', 'XMLHttpRequest', 'WebSocket', 'navigator', 'localStorage']) saved[name] = Object.getOwnPropertyDescriptor(globalThis, name);
  const define = (name, value) => Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  define('fetch', spy('fetch'));
  define('XMLHttpRequest', spy('XMLHttpRequest'));
  define('WebSocket', spy('WebSocket'));
  define('navigator', { sendBeacon: spy('sendBeacon') });
  const store = new Map();
  define('localStorage', { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => { calls.push('localStorage'); store.set(k, v); }, removeItem: () => calls.push('localStorage') });
  const logged = [];
  const orig = {};
  for (const level of ['log', 'info', 'warn', 'error', 'debug']) { orig[level] = console[level]; console[level] = (...args) => logged.push(args.join(' ')); }
  try {
    for (const t of TRUTHS.filter((x) => x.file.startsWith('story-'))) {
      const r = await importFile(join(SAMPLES_DIR, t.file), { today: t.today });
      assert.equal(r.ok, true);
      assert.deepEqual(findPiiLeaks({ logged }, t), []);
    }
  } finally {
    for (const level of Object.keys(orig)) console[level] = orig[level];
    for (const [name, desc] of Object.entries(saved)) {
      if (desc) Object.defineProperty(globalThis, name, desc); else delete globalThis[name];
    }
  }
  assert.deepEqual(calls, []);
  assert.equal(store.size, 0);
});

// Состязательные примеры раздела 10 (владелец выписки — Зорина Вера Тихоновна)
const ADVERSARIAL = [
  ['Перевод по СБП от Кузнецов Пётр Ильич', 1500, LABELS.p2pIn, ['person_name']],
  ['ПЕРЕВОД ОТ ГРОМОВ ИГОРЬ АНДРЕЕВИЧ', 900, LABELS.p2pIn, ['person_name']],
  ['Перевод Белова-Сафина Е.Р.', -700, LABELS.p2pOut, ['person_name']],
  ['Перевод для П. И. Кузнецова +7 (999) 000-12-34', -1200, LABELS.p2pOut, ['person_name', 'phone']],
  ['СБП Анна С.', 300, LABELS.p2pIn, ['person_name']],
  ['Перевод клиенту 999 000-12-34 Маргарита Л.', -450, LABELS.p2pOut, ['phone', 'person_name']],
  ['Платёж по номеру телефона +7 999 ***-**-34', -250, LABELS.p2pOut, ['phone']],
  ['Перевод Петрову Петру Петровичу', -2000, LABELS.p2pOut, ['person_name']],
  ['Оплата ИП Иванов И И', -380, /^ИП$/, ['person_name']],
  ['Оплата ИП Петрова А.С. Цветы', -990, /^ИП Цветы$/, ['person_name']],
  ['Перевод с карты 2200 0000 0000 4410 на карту ****9921 Зорина В.Т.', -10000, LABELS.own, ['card', 'fio']],
  ['Оплата ЗОРИНА В.Т. обучение', -3000, /обучение/i, ['fio']],
  ['Перевод от ЗОРИНОЙ ВЕРЫ ТИХОНОВНЫ', 5000, LABELS.own, ['fio']],
  ['Платёж ZORINA VERA', -100, null, ['fio']],
  ['Оплата ЖКУ ЕИРЦ лицевой счёт 1234567890', -5600, /ЖКУ ЕИРЦ лицевой сч[её]т/, ['account']],
  ['Возврат 8\u00a0999,00 Кофейня «Ветка»', 8999, /Кофейня «Ветка»/, []],
  ['Кафе «Анна Пицца», Кофейня «Вера и Надежда»', -640, /Кафе «Анна Пицца»/, []],
];

test('И-11: состязательные примеры — подписи, удалённые виды данных, точность', async () => {
  const header = ['Выписка по счёту 40817810000000004417 за период с 01.09.2026 по 30.09.2026', 'Клиент: Зорина Вера Тихоновна'];
  const rows = ADVERSARIAL.map(([desc, amount], i) => `${String(i + 1).padStart(2, '0')}.09.2026;${desc.replace(/;/g, ',')};${String(amount).replace('.', ',')}`);
  const r = await importStatement({ text: [...header, 'Дата;Описание;Сумма', ...rows].join('\n') }, { today: '2026-10-01' });
  assert.equal(r.ok, true, JSON.stringify(r.error));
  assert.equal(r.operations.length, ADVERSARIAL.length);
  const json = JSON.stringify(r);
  for (const bad of ['Кузнецов', 'Громов', 'Белова', 'Анна С', 'Маргарит', '000-12-34', 'Петров', 'Иванов', 'Петрова', 'Зорин', 'ZORINA', '4410', '9921', '1234567890']) {
    assert.ok(!json.toLowerCase().includes(bad.toLowerCase()), `осталось «${bad}»`);
  }
  ADVERSARIAL.forEach(([desc, , label], i) => {
    const cp = r.operations[i].counterparty;
    if (label instanceof RegExp) assert.match(cp, label, desc);
    else if (label) assert.equal(cp, label, desc);
    assert.ok(!/(?:^|\s)[А-ЯЁ]\.?(?:\s|$)/.test(cp.replace(/^ИП\s/, '')), `${desc}: остались инициалы «${cp}»`);
  });
  // виды удалённого по каждому описанию
  const red = createRedactor();
  red.learn(header);
  ADVERSARIAL.forEach(([desc, , , types]) => {
    const transfer = /перевод|сбп|по номеру телефона/i.test(desc);
    const out = red.redact(desc, { mode: 'description', transfer });
    for (const t of types) assert.ok(out.found.includes(t), `${desc}: нет ${t} в ${out.found}`);
    if (!types.length) assert.deepEqual(out.found, [], desc);
  });
  assert.deepEqual(red.redact('Платёж ZORINA VERA', { mode: 'description' }).found, ['fio'], 'латиница — одно место');
  // паспорт без подписи серии и адрес в две строки шапки
  const h = createRedactor();
  h.learn(['ФИО: Зорина Вера Тихоновна']);
  assert.ok(h.redact('Паспорт 4599000123', { mode: 'header' }).found.includes('passport'));
  h.redact('Адрес регистрации: 125000, г. Москва,', { mode: 'header' });
  h.redact('ул. Примерная, д. 7, кв. 15', { mode: 'header' });
  assert.deepEqual(h.report().removed, [{ type: 'passport', count: 1 }, { type: 'address', count: 1 }].sort((a, b) => PII_TYPES.indexOf(a.type) - PII_TYPES.indexOf(b.type)));
  assert.ok(h.redact('тел. 8-999-000-12-34; +7(999)0001234', { mode: 'header' }).found.includes('phone'));
});

test('И-12: командная строка печатает JSON без ПДн по каждой тестовой выписке', () => {
  for (const truth of TRUTHS.filter((t) => t.expect && t.expect.ok !== false && !t.password)) {
    const out = execFileSync(process.execPath, [join(ROOT, 'tools', 'statement-cli.mjs'), join(SAMPLES_DIR, truth.file), '--today', truth.today], { encoding: 'utf8' });
    const r = JSON.parse(out);
    assert.equal(r.ok, true, truth.name);
    assert.deepEqual(findPiiLeaks(r, truth), [], truth.name);
    for (const x of r.redaction.removed) assert.deepEqual(Object.keys(x).sort(), ['count', 'type']);
  }
});
