// Импорт выписок: «злые» входные данные. Разбор не падает и не зависает: даёт понятную ошибку из контракта
// или верный результат. Разметка и очень длинные строки, пустой PDF и PDF без страниц, огромные суммы,
// отрицательный остаток, переход через Новый год, незакрытые кавычки, порча файла, 10 страниц по времени.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { importStatement, statementMonths } from '../src/statement/index.js';
import { LIMITS, ERROR_MESSAGES } from '../src/statement/errors.js';
import { loadPdfjs, importFile, SAMPLES_DIR } from '../../tools/statement-cli.mjs';

const CODES = new Set(['not_supported', 'encrypted', 'no_text_layer', 'no_table', 'too_large', 'empty']);
const FIXED = new Set(Object.values(ERROR_MESSAGES));
const csv = (rows) => ['Дата;Описание;Сумма', ...rows].join('\n');

/** Результат по контракту: либо ok с операциями, либо ошибка с кодом и фиксированным текстом. */
function assertContract(r, label) {
  assert.equal(typeof r, 'object', label);
  if (r.ok) {
    assert.ok(Array.isArray(r.operations), label);
    for (const op of r.operations) {
      assert.match(op.date, /^\d{4}-\d{2}-\d{2}$/, label);
      assert.ok(Number.isFinite(op.amount) && op.amount !== 0, `${label}: сумма ${op.amount}`);
      assert.ok(op.counterparty.length > 0 && op.counterparty.length <= 64, `${label}: «${op.counterparty}»`);
      assert.ok(!/[<>]/.test(op.counterparty), `${label}: «${op.counterparty}»`);
    }
  } else {
    assert.ok(CODES.has(r.error.code), `${label}: код ${r.error.code}`);
    assert.ok(FIXED.has(r.error.message), `${label}: ${r.error.message}`);
  }
}

async function timed(input, opts) {
  const t0 = performance.now();
  const r = await importStatement(input, opts);
  return { r, ms: performance.now() - t0 };
}

test('Разметка в описаниях: теги, скрипты, обработчики и экранированные теги не доходят до результата', async () => {
  const rows = [
    '01.09.2026;"<script>alert(1)</script>Оплата. Кофейня «Ветка»";-100,00',
    '02.09.2026;"<img src=x onerror=alert(1)>Аптека «Зелёный лист»";-200,00',
    '03.09.2026;"&lt;b&gt;Такси «Попутчик»&lt;/b&gt; <a href=""javascript:alert(1)"">поездка</a>";-300,00',
    '04.09.2026;"<style>body{display:none}</style><iframe src=x></iframe>Пекарня «Тёплый хлеб»";-150,00',
    '05.09.2026;"Зачисление заработной платы ООО &laquo;Волна&raquo; &#8470; 7";50 000,00',
    '06.09.2026;"<svg onload=alert(1)><b>Книжный магазин «Переплёт»</b>";-990,00',
  ];
  const r = await importStatement({ text: csv(rows) }, { today: '2026-09-30' });
  assertContract(r, 'разметка');
  assert.equal(r.operations.length, 6);
  assert.deepEqual(r.operations.map((op) => op.counterparty),
    ['Кофейня «Ветка»', 'Аптека «Зелёный лист»', 'Такси «Попутчик» поездка', 'Пекарня «Тёплый хлеб»', 'ООО «Волна»', 'Книжный магазин «Переплёт»']);
  const json = JSON.stringify(r);
  for (const bad of ['<', '>', 'script', 'alert', 'onerror', 'onload', 'javascript', 'iframe', 'display:none', '&lt;', '&laquo;']) assert.ok(!json.includes(bad), bad);
});

test('Очень длинные строки: описание в 300 тысяч знаков, тысячи имён и цифр, огромная шапка — без зависания', async () => {
  const tail = ['02.09.2026;Кофейня «Ветка»;-200,00', '03.09.2026;Аптека «Зелёный лист»;-300,00'];
  const cases = [
    ['описание без пробелов', csv([`01.09.2026;${'Ж'.repeat(300000)};-100,00`, ...tail])],
    ['двадцать тысяч ФИО подряд', csv([`01.09.2026;Перевод ${'Иванов Иван Иванович '.repeat(20000)};-100,00`, ...tail])],
    ['сто тысяч цифр через пробел', csv([`01.09.2026;Оплата ${'1 '.repeat(100000)};-100,00`, ...tail])],
    ['сто тысяч инициалов', csv([`01.09.2026;Оплата ${'А. '.repeat(100000)};-100,00`, ...tail])],
    ['шапка в 50 тысяч слов', `Клиент: ${'Иванов '.repeat(50000)}\n${csv(['01.09.2026;Такси «Попутчик»;-100,00', ...tail])}`],
  ];
  for (const [label, text] of cases) {
    const { r, ms } = await timed({ text }, { today: '2026-09-30' });
    assertContract(r, label);
    assert.equal(r.ok, true, label);
    assert.equal(r.operations.length, 3, label);
    assert.ok(ms < 5000, `${label}: ${Math.round(ms)} мс`);
    assert.ok(!/иванов/i.test(JSON.stringify(r.operations)), label);
  }
  // строка в сотни тысяч ячеек: пустые хвосты (Excel) не мешают, а сотни тысяч непустых ячеек — не шапка выписки
  const wideEmpty = await timed({ text: `Дата;Описание;Сумма${';'.repeat(400000)}\n01.09.2026;Кофейня «Ветка»;-100,00\n02.09.2026;Такси;-50,00\n` }, { today: '2026-09-30' });
  assert.equal(wideEmpty.r.ok, true);
  assert.equal(wideEmpty.r.operations.length, 2);
  assert.ok(wideEmpty.ms < 10000, `${Math.round(wideEmpty.ms)} мс`);
  const wideJunk = await timed({ text: `Дата;Описание;Сумма;${'x;'.repeat(400000)}\n01.09.2026;Кофейня «Ветка»;-100,00\n` }, {});
  assertContract(wideJunk.r, 'широкая строка');
  assert.ok(wideJunk.ms < 10000, `${Math.round(wideJunk.ms)} мс`);
});

test('Пустой PDF, PDF без страниц и PDF больше 200 страниц — понятные ошибки', async () => {
  const pdfjs = loadPdfjs();
  const blank = await importStatement({ bytes: new Uint8Array(readFileSync(join(SAMPLES_DIR, 'negative-blank.pdf'))), name: 'blank.pdf' }, { pdfjs });
  assert.equal(blank.ok, false);
  assert.equal(blank.error.code, 'empty');
  const zero = new TextEncoder().encode('%PDF-1.4\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n2 0 obj << /Type /Pages /Kids [] /Count 0 >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n');
  const z = await importStatement({ bytes: zero, name: 'zero.pdf' }, { pdfjs });
  assert.equal(z.ok, false);
  assert.equal(z.error.code, 'empty');
  // документ на 201 страницу: отказ до чтения страниц
  let pagesRead = 0;
  const big = {
    getDocument: () => ({
      promise: Promise.resolve({ numPages: LIMITS.maxPages + 1, getPage: async () => { pagesRead++; throw new Error('страницы не читаются'); }, destroy: async () => {} }),
      destroy: async () => {},
    }),
  };
  const b = await importStatement({ bytes: new TextEncoder().encode('%PDF-1.7\n%%EOF\n'), name: 'big.pdf' }, { pdfjs: big });
  assert.equal(b.ok, false);
  assert.equal(b.error.code, 'too_large');
  assert.equal(pagesRead, 0);
  // не PDF, хотя назван .pdf, и мусор с именем .csv
  const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...Array.from({ length: 2000 }, (_, i) => (i * 37) % 256)]);
  for (const [bytes, name] of [[png, 'statement.pdf'], [Uint8Array.from({ length: 3000 }, (_, i) => (i * 31 + 7) % 256), 'statement.csv']]) {
    const r = await importStatement({ bytes, name }, { pdfjs });
    assert.equal(r.ok, false, name);
    assert.equal(r.error.code, 'not_supported', name);
  }
});

test('Огромные суммы: копейки точно до 999 999 999 999,99; сумма от триллиона — строка пропущена, итоги точные', async () => {
  const r = await importStatement({ text: csv([
    '01.09.2026;Зачисление ООО «Ромашка»;999 999 999 999,99',
    '02.09.2026;Покупка. Кофейня «Ветка»;-0,01',
    '03.09.2026;Покупка. Кофейня «Ветка»;-1 000 000 000 000,00',
    '04.09.2026;Покупка. Аптека «Зелёный лист»;-123 456 789 012,34',
    '05.09.2026;Покупка. Такси «Попутчик»;-0,10',
  ]) }, { today: '2026-09-30' });
  assertContract(r, 'огромные суммы');
  assert.deepEqual(r.operations.map((op) => op.amount), [999999999999.99, -0.01, -123456789012.34, -0.1]);
  assert.equal(r.checks.rowsSkipped, 1);
  assert.equal(r.checks.incomeTotal, 999999999999.99);
  assert.equal(r.checks.expenseTotal, 123456789012.45);
});

test('Отрицательный остаток: знак операций без знака восстанавливается по цепочке остатков, цепочка сходится', async () => {
  const r = await importStatement({ text: ['Дата;Описание;Сумма;Остаток', '01.09.2026;Продукты «Северный двор»;1 500,00;-1 000,00',
    '02.09.2026;Зачисление ООО «Ромашка»;3 000,00;2 000,00', '03.09.2026;Кофейня «Ветка»;2 500,00;-500,00', '04.09.2026;Аптека «Зелёный лист»;100,00;-600,00',
    '05.09.2026;Возврат покупки. Кофейня «Ветка»;200,00;-400,00'].join('\n') }, { today: '2026-09-30' });
  assertContract(r, 'минус');
  assert.deepEqual(r.operations.map((op) => op.amount), [-1500, 3000, -2500, -100, 200]);
  assert.equal(r.checks.balanceChain, true);
  // в выписке со знаком: остаток «−1 234,56», «-1234.56» и «(1 234,56)» — отрицательный
  const s = await importStatement({ text: ['Дата;Описание;Сумма;Остаток', '01.09.2026;Продукты «Северный двор»;-2 234,56;−1 234,56',
    '02.09.2026;Кофейня «Ветка»;-1 000,00;-2234.56', '03.09.2026;Зачисление ООО «Ромашка»;5 000,00;2 765,44'].join('\n') }, { today: '2026-09-30' });
  assertContract(s, 'минус со знаком');
  assert.deepEqual(s.operations.map((op) => op.amount), [-2234.56, -1000, 5000]);
  assert.equal(s.checks.balanceChain, true);
});

test('Переход через Новый год: двузначный год, новые операции сверху, период и месяцы, следующая дата — в январе', async () => {
  const r = await importStatement({ text: ['Период: с 30.12.2026 по 02.01.2027', 'Дата;Описание;Сумма;Остаток', '02.01.27;Кофейня «Ветка»;-300,00;700,00',
    '31.12.26;Продукты «Северный двор»;-1 000,00;1 000,00', '30.12.26;Зачисление ООО «Ромашка»;2 000,00;2 000,00'].join('\n') }, { today: '2027-01-05' });
  assertContract(r, 'Новый год');
  assert.deepEqual(r.operations.map((op) => [op.date, op.amount]), [['2026-12-30', 2000], ['2026-12-31', -1000], ['2027-01-02', -300]]);
  assert.equal(r.statement.periodFrom, '2026-12-30');
  assert.equal(r.statement.periodTo, '2027-01-02');
  assert.equal(r.checks.balanceChain, true);
  assert.deepEqual(statementMonths(r), ['2026-12', '2027-01']);
  // зарплата 25-го три месяца подряд, «сегодня» 28 декабря → следующая 25 января следующего года
  const rec = await importStatement({ text: csv(['25.10.2026;Зачисление заработной платы ООО «Ромашка»;50 000,00', '25.11.2026;Зачисление заработной платы ООО «Ромашка»;50 000,00',
    '25.12.2026;Зачисление заработной платы ООО «Ромашка»;50 000,00', '26.12.2026;Кофейня «Ветка»;-300,00']) }, { today: '2026-12-28' });
  assert.equal(rec.recurring.length, 1);
  assert.equal(rec.recurring[0].kind, 'salary');
  assert.equal(rec.recurring[0].nextDate, '2027-01-25');
  // выгрузка через «;» за декабрь — январь, новые сверху, с итогами по месяцам (тестовый пример)
  const y = await importFile(join(SAMPLES_DIR, 'export-semicolon-year-end.csv'), { today: '2027-01-15' });
  assert.equal(y.ok, true);
  assert.equal(y.statement.periodFrom, '2026-12-15');
  assert.equal(y.statement.periodTo, '2027-01-14');
  assert.ok(y.operations.every((op, i, a) => i === 0 || a[i - 1].date <= op.date), 'операции в хронологическом порядке');
  assert.equal(y.checks.totalsMatch, true);
  assert.equal(y.checks.balanceChain, true);
});

test('CSV: только шапка, только итог, больше 20 000 строк, незакрытая кавычка', async () => {
  for (const text of ['Дата;Описание;Сумма\n', 'Дата;Описание;Сумма\nИтого;;0,00\n', 'Дата;Описание;Сумма\nЗа период операций нет\n']) {
    const r = await importStatement({ text }, {});
    assert.equal(r.ok, false, text);
    assert.equal(r.error.code, 'empty', text);
  }
  const many = ['Дата;Описание;Сумма'];
  for (let i = 0; i <= LIMITS.maxRows; i++) many.push(`01.09.2026;Кофейня «Ветка»;-${(i % 900) + 100},00`);
  const { r: big, ms } = await timed({ text: many.join('\n') }, {});
  assert.equal(big.ok, false);
  assert.equal(big.error.code, 'too_large');
  assert.ok(ms < 10000, `${Math.round(ms)} мс`);
  // кавычка открыта и не закрыта: остальные строки не «проглатываются», контрагент без кавычки
  const q = await importStatement({ text: csv(['01.09.2026;"Кофейня «Ветка»;-100,00', '02.09.2026;"Аптека «Зелёный лист»;-200,00', '03.09.2026;Такси «Попутчик»;-300,00']) }, { today: '2026-09-30' });
  assertContract(q, 'кавычка');
  assert.deepEqual(q.operations.map((op) => [op.amount, op.counterparty]), [[-100, 'Кофейня «Ветка»'], [-200, 'Аптека «Зелёный лист»'], [-300, 'Такси «Попутчик»']]);
  // парные кавычки по-прежнему держат перевод строки и разделитель внутри поля
  const ok = await importStatement({ text: csv(['01.09.2026;"Монитор 27"" дюймов; доставка";-100,00', '02.09.2026;"Многострочное\nописание";-200,00']) }, { today: '2026-09-30' });
  assert.deepEqual(ok.operations.map((op) => op.amount), [-100, -200]);
});

test('Порча файла: случайные правки CSV и PDF не роняют разбор — верный результат или ошибка из контракта', async () => {
  const pdfjs = loadPdfjs();
  let seed = 20261124;
  const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  const base = readFileSync(join(SAMPLES_DIR, 'story-other-bank.csv'), 'utf8');
  const junk = [';', '"', ',', '\n', '-', '0', '9', ' ', '₽', '«', 'Итого', '<b>', '&amp;'];
  for (let k = 0; k < 40; k++) {
    let s = base;
    for (let m = 0; m < 1 + Math.floor(rnd() * 30); m++) {
      const at = Math.floor(rnd() * s.length);
      s = rnd() < 0.5 ? s.slice(0, at) + junk[Math.floor(rnd() * junk.length)] + s.slice(at) : s.slice(0, at) + s.slice(at + 1 + Math.floor(rnd() * 20));
    }
    const r = await importStatement({ text: s }, { today: '2026-10-11' });
    assertContract(r, `CSV №${k}`);
  }
  const pdf = readFileSync(join(SAMPLES_DIR, 'layout-signed-pages.pdf'));
  for (let k = 0; k < 12; k++) {
    const bytes = new Uint8Array(pdf);
    if (k % 3 === 0) {
      const cut = 200 + Math.floor(rnd() * (bytes.length - 400));
      const r = await importStatement({ bytes: bytes.slice(0, cut), name: 'cut.pdf' }, { pdfjs });
      assertContract(r, `PDF обрезан на ${cut}`);
      continue;
    }
    for (let m = 0; m < 20 + Math.floor(rnd() * 200); m++) bytes[Math.floor(rnd() * bytes.length)] = Math.floor(rnd() * 256);
    const r = await importStatement({ bytes, name: 'noise.pdf' }, { pdfjs });
    assertContract(r, `PDF с порчей №${k}`);
  }
});

test('Нулевые суммы и даты позже «сегодня» пропускаются с причиной; день запаса на часовой пояс', async () => {
  const r = await importStatement({ text: csv([
    '01.11.2026;Кофейня «Ветка»;-350,00',
    '02.11.2026;Отмена авторизации. Кофейня «Ветка»;0,00',
    '15.01.2027;Аптека «Зелёный лист»;-1 200,00',
    '03.11.2026;Такси «Попутчик»;-410,00',
  ]) }, { deviceToday: '2026-11-20' });
  assertContract(r, 'ноль и будущее');
  assert.deepEqual(r.operations.map((op) => [op.date, op.amount]), [['2026-11-01', -350], ['2026-11-03', -410]]);
  assert.equal(r.checks.rowsSkipped, 2);
  assert.deepEqual(r.checks.skippedReasons, { zero: 1, future: 1 });
  assert.equal(r.statement.periodTo, '2026-11-03', 'период — по принятым операциям, без даты из будущего');
  assert.equal(r.checks.expenseTotal, 760);
  // завтрашняя дата принимается (выписка из часового пояса восточнее), послезавтрашняя — нет
  const tz = await importStatement({ text: csv(['20.11.2026;Кофейня «Ветка»;-350,00', '21.11.2026;Такси «Попутчик»;-410,00', '22.11.2026;Аптека «Зелёный лист»;-100,00']) }, { deviceToday: '2026-11-20' });
  assert.deepEqual(tz.operations.map((op) => op.date), ['2026-11-20', '2026-11-21']);
  assert.deepEqual(tz.checks.skippedReasons, { future: 1 });
  assert.ok(tz.statement.periodTo <= '2026-11-21');
  // все строки из будущего — пустой результат с понятной ошибкой, а не календарь на следующий год
  const all = await importStatement({ text: csv(['15.01.2027;Аптека «Зелёный лист»;-1 200,00', '16.01.2027;Такси «Попутчик»;-410,00']) }, { deviceToday: '2026-11-20' });
  assertContract(all, 'всё в будущем');
  assert.equal(all.ok, false);
  assert.equal(all.error.code, 'empty');
  // без причин пропуска поле не появляется
  const clean = await importStatement({ text: csv(['01.11.2026;Кофейня «Ветка»;-350,00']) }, { deviceToday: '2026-11-20' });
  assert.equal(clean.checks.skippedReasons, undefined);
});

test('Нулевая строка и строки позже сегодняшнего дня не рвут цепочку остатков; конец периода — не позже даты устройства', async () => {
  const head = (period) => ['Выписка по карте ••1234', `Период: ${period}`, '', 'Дата;Описание;Сумма;Остаток'];
  // нулевая строка в конце: остаток на конец — по последней строке, а не «остатка нет»
  const zero = await importStatement({ text: [...head('01.11.2026 — 24.11.2026'), '02.11.2026;Пополнение счёта;50 000,00;50 000,00',
    '05.11.2026;Оплата. Продукты «Двор»;-1 200,00;48 800,00', '10.11.2026;Оплата. Аптека «Лист»;-2 000,00;46 800,00',
    '24.11.2026;Проверка карты. Сервис «Экран»;0,00;46 800,00'].join('\n') }, { today: '2026-11-26', deviceToday: '2026-11-26' });
  assertContract(zero, 'ноль в конце');
  assert.deepEqual(zero.checks.skippedReasons, { zero: 1 });
  assert.equal(zero.checks.balanceChain, true);
  assert.deepEqual([zero.statement.openingBalance, zero.statement.closingBalance, zero.statement.balanceSource], [0, 46800, 'column']);
  // нулевая строка посередине короткой выписки: цепочка из двух строк сходится, остатки выводятся
  const mid = await importStatement({ text: [...head('01.11.2026 — 24.11.2026'), '02.11.2026;Пополнение счёта;1 000,00;1 000,00',
    '03.11.2026;Проверка карты. Сервис «Экран»;0,00;1 000,00', '04.11.2026;Оплата. Аптека «Лист»;-500,00;500,00'].join('\n') }, { today: '2026-11-26', deviceToday: '2026-11-26' });
  assert.equal(mid.checks.balanceChain, true);
  assert.deepEqual([mid.statement.openingBalance, mid.statement.closingBalance], [0, 500]);
  // напечатанный период кончается после даты устройства: конец периода — сегодня, а не 31 января
  const late = await importStatement({ text: [...head('01.11.2026 — 31.01.2027'), '02.11.2026;Пополнение счёта;1 000,00;1 000,00',
    '03.11.2026;Оплата. Кофейня «Ветка»;-100,00;900,00', '04.11.2026;Оплата. Аптека «Лист»;-500,00;400,00'].join('\n') }, { today: '2026-11-26', deviceToday: '2026-11-26' });
  assert.deepEqual([late.statement.periodFrom, late.statement.periodTo], ['2026-11-01', '2026-11-26']);
  assert.deepEqual(statementMonths(late), ['2026-11']);
  // строка позже сегодняшнего дня в конце: пропущена, остаток на сегодня — по последней принятой строке, а не напечатанный
  const future = await importStatement({ text: ['Выписка по карте ••1234', 'Период: 01.11.2026 — 30.11.2026', 'Остаток на конец периода: 200,00', '',
    'Дата;Описание;Сумма;Остаток', '02.11.2026;Пополнение счёта;1 000,00;1 000,00', '03.11.2026;Оплата. Кофейня «Ветка»;-100,00;900,00',
    '04.11.2026;Оплата. Аптека «Лист»;-500,00;400,00', '29.11.2026;Оплата. Продукты «Двор»;-200,00;200,00'].join('\n') }, { today: '2026-11-26', deviceToday: '2026-11-26' });
  assert.deepEqual(future.checks.skippedReasons, { future: 1 });
  assert.equal(future.checks.balanceChain, true);
  assert.deepEqual([future.statement.periodTo, future.statement.closingBalance, future.statement.balanceSource], ['2026-11-26', 400, 'column']);
  // конец периода не раньше последней операции: завтрашняя операция (часовой пояс) остаётся внутри периода
  const tz = await importStatement({ text: [...head('01.11.2026 — 26.11.2026'), '26.11.2026;Оплата. Кофейня «Ветка»;-100,00;900,00',
    '27.11.2026;Оплата. Аптека «Лист»;-100,00;800,00'].join('\n') }, { today: '2026-11-26', deviceToday: '2026-11-26' });
  assert.equal(tz.statement.periodTo, '2026-11-27');
});

test('Порядок внутри дня, обратный порядку дней: по времени или обратным порядком дня — цепочка сходится в обеих раскладках', async () => {
  // эталон: одна и та же выписка в трёх раскладках даёт одинаковые операции в хронологическом порядке и остатки 0 → 800
  const truth = {
    operations: [['2026-11-10', 2000, 'Поступление'], ['2026-11-11', -1000, 'Продукты «Двор»'], ['2026-11-12', -100, 'Кофейня «Ветка»'], ['2026-11-12', -100, 'Аптека «Лист»']],
    openingBalance: 0, closingBalance: 800,
  };
  const head = ['Выписка по карте ••1234', 'Период: 10.11.2026 — 12.11.2026', ''];
  const layouts = {
    'дни — новые сверху, внутри дня — по порядку': [...head, 'Дата;Описание;Сумма;Остаток',
      '12.11.2026;Оплата. Кофейня «Ветка»;-100,00;900,00', '12.11.2026;Оплата. Аптека «Лист»;-100,00;800,00',
      '11.11.2026;Оплата. Продукты «Двор»;-1 000,00;1 000,00', '10.11.2026;Пополнение счёта;2 000,00;2 000,00'],
    'дни — новые сверху, колонка «Дата и время»': [...head, 'Дата и время;Описание;Сумма;Остаток',
      '12.11.2026 09:10;Оплата. Кофейня «Ветка»;-100,00;900,00', '12.11.2026 18:30;Оплата. Аптека «Лист»;-100,00;800,00',
      '11.11.2026 12:00;Оплата. Продукты «Двор»;-1 000,00;1 000,00', '10.11.2026 08:00;Пополнение счёта;2 000,00;2 000,00'],
    'дни — по порядку, внутри дня — новые сверху': [...head, 'Дата;Описание;Сумма;Остаток',
      '10.11.2026;Пополнение счёта;2 000,00;2 000,00', '11.11.2026;Оплата. Продукты «Двор»;-1 000,00;1 000,00',
      '12.11.2026;Оплата. Аптека «Лист»;-100,00;800,00', '12.11.2026;Оплата. Кофейня «Ветка»;-100,00;900,00'],
  };
  for (const [name, lines] of Object.entries(layouts)) {
    const r = await importStatement({ text: lines.join('\n') }, { today: '2026-11-26', deviceToday: '2026-11-26', diagnostics: true });
    assertContract(r, name);
    assert.equal(r.checks.balanceChain, true, name);
    assert.equal(r.diagnostics.chainBreaks, 0, name);
    assert.deepEqual([r.statement.openingBalance, r.statement.closingBalance], [truth.openingBalance, truth.closingBalance], name);
    assert.deepEqual(r.operations.map((op) => [op.date, op.amount, op.counterparty]), truth.operations, name);
  }
  // время есть, а цепочка по нему рвётся (время — обработки, а не проведения): остаётся порядок документа
  const docOrder = await importStatement({ text: [...head, 'Дата и время;Описание;Сумма;Остаток', '10.11.2026 08:00;Пополнение счёта;2 000,00;2 000,00',
    '12.11.2026 18:30;Оплата. Кофейня «Ветка»;-100,00;1 900,00', '12.11.2026 09:10;Оплата. Аптека «Лист»;-100,00;1 800,00'].join('\n') },
  { today: '2026-11-26', deviceToday: '2026-11-26' });
  assert.equal(docOrder.checks.balanceChain, true);
  assert.equal(docOrder.statement.closingBalance, 1800);
});

test('Валюта в колонке суммы: рубли — по разнице остатков, без колонки остатка строка пропускается с причиной «валюта»', async () => {
  const r = await importStatement({ text: ['Дата и время;Описание;Сумма;Валюта;Остаток',
    '01.09.2026 10:00;Кофейня «Ветка»;-1000,00;RUB;9000,00',
    '02.09.2026 11:00;Онлайн-сервис «Кадр»;-2,99;USD;8697,60',
    '03.09.2026 12:00;Отель «Волна»;-150,00;EUR;-5602,40',
    '05.09.2026 10:00;Зарплата ООО «Вектор»;+61200,00;RUB;55597,60'].join('\n') }, { today: '2026-09-30' });
  assertContract(r, 'валюта с остатком');
  assert.deepEqual(r.operations.map((op) => [op.date, op.amount, op.currency]), [['2026-09-01', -1000, 'RUB'], ['2026-09-02', -302.4, 'RUB'], ['2026-09-03', -14300, 'RUB'], ['2026-09-05', 61200, 'RUB']]);
  assert.equal(r.checks.balanceChain, true);
  assert.equal(r.checks.rowsSkipped, 0);
  assert.equal(r.checks.expenseTotal, 15602.4);
  const n = await importStatement({ text: ['Дата;Описание;Сумма;Валюта', '01.09.2026;Кофейня «Ветка»;-1000,00;RUB',
    '02.09.2026;Онлайн-сервис «Кадр»;-2,99;USD', '05.09.2026;Зарплата ООО «Вектор»;61200,00;RUB'].join('\n') }, { today: '2026-09-30' });
  assertContract(n, 'валюта без остатка');
  assert.deepEqual(n.operations.map((op) => op.amount), [-1000, 61200], '2,99 доллара не превращаются в 2,99 ₽');
  assert.deepEqual(n.checks.skippedReasons, { currency: 1 });
  // тестовый пример с колонкой валюты: одна строка без остатка пропущена, остатки — из колонки
  const s = await importFile(join(SAMPLES_DIR, 'export-currency-column.csv'), { today: '2026-10-11' });
  assert.equal(s.ok, true);
  assert.deepEqual(s.checks.skippedReasons, { currency: 1 });
  assert.equal(s.statement.balanceSource, 'column');
  assert.ok(s.operations.every((op) => op.currency === 'RUB'));
});

test('Время: выписка на 10 страниц (445 операций) разбирается в Node быстрее 5 секунд', async () => {
  const path = join(SAMPLES_DIR, 'layout-ten-pages.pdf');
  await importFile(path, { today: '2026-10-11' });
  const t0 = performance.now();
  const r = await importFile(path, { today: '2026-10-11' });
  const ms = performance.now() - t0;
  assert.equal(r.ok, true);
  assert.equal(r.statement.pages, 10);
  assert.equal(r.operations.length, 445);
  assert.ok(ms < 5000, `${Math.round(ms)} мс`);
});
