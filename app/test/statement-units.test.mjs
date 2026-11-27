// Импорт выписок: модульные проверки — суммы и даты, маскирование ПДн, регулярные операции, CSV, дубли,
// отсутствие lookbehind в литералах (приложение должно загружаться и на старых движках).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseAmount, signedValue, findDates, amountMatches, parseDateCell, supportsLookbehind, lazyRe } from '../src/statement/text.js';
import { headerRole, assignLine } from '../src/statement/columns.js';
import { orientItems } from '../src/statement/pdf.js';
import { buildLines } from '../src/statement/lines.js';
import { createRedactor, maskLast4, luhnOk, inn12Ok, hasOrganization, orgRe, PII_TYPES, PII_LABELS } from '../src/statement/pii.js';
import { findRecurring } from '../src/statement/recurring.js';
import { findDuplicates, reconcile } from '../src/statement/reconcile.js';
import { parseLooseLines } from '../src/statement/rows.js';
import { decodeText, parseCsv, looksBinary } from '../src/statement/csv.js';
import { importStatement } from '../src/statement/index.js';

const SRC = fileURLToPath(new URL('../src/', import.meta.url));

/** Валидный ИНН физлица из 10 первых цифр (контрольные цифры по алгоритму ФНС). */
function makeInn12(first10) {
  const d = first10.split('').map(Number);
  const n = (w) => (w.reduce((s, k, i) => s + k * d[i], 0) % 11) % 10;
  d.push(n([7, 2, 4, 10, 3, 5, 9, 4, 6, 8]));
  d.push(n([3, 7, 2, 4, 10, 3, 5, 9, 4, 6, 8]));
  return d.join('');
}

test('Суммы: пробелы и неразрывные пробелы, запятая и точка, минус, скобки, валюта', () => {
  const v = (s) => { const a = parseAmount(s); return a && a.sign * a.value || (a ? a.value : null); };
  assert.equal(v('1 234,56'), 1234.56);
  assert.equal(v('1\u00a0234,56'), 1234.56);
  assert.equal(v('−1 234.56'), -1234.56);
  assert.equal(v('-500,00 ₽'), -500);
  assert.equal(v('+13 500,00'), 13500);
  assert.equal(v('(2 000,00)'), -2000);
  assert.equal(parseAmount('2.99 USD').currency, 'USD');
  assert.equal(parseAmount('абв'), null);
  assert.equal(parseAmount(''), null);
});

test('Суммы: узкий пробел, минус «–», RUB и «руб.», знак в конце; даты дд.мм.гг и ISO со временем', () => {
  const v = (s) => signedValue(parseAmount(s));
  assert.equal(v('12 345,67'), 12345.67, 'узкий неразрывный пробел между разрядами');
  assert.equal(v('–2 300,00'), -2300, 'минус — короткое тире');
  assert.equal(v('1 340,00 RUB'), 1340);
  assert.equal(parseAmount('1 340,00 RUB').currency, 'RUB');
  assert.equal(v('-905,50 руб.'), -905.5);
  assert.equal(parseAmount('-905,50 руб.').currency, 'RUB');
  assert.equal(v('450,00-'), -450, 'минус после суммы');
  assert.equal(v('+20000.00'), 20000);
  assert.equal(findDates('11.10.26')[0].iso, '2026-10-11');
  assert.deepEqual(findDates('2026-10-11 14:35').map((d) => [d.iso, d.time]), [['2026-10-11', '14:35']]);
  assert.equal(parseDateCell('11.10.2026 14:35:12').time, '14:35');
});

test('Шапка: «Дата списания» и «Дата зачисления» — даты, «Сумма списания» — колонка расхода', () => {
  assert.equal(headerRole('Дата операции'), 'date');
  assert.equal(headerRole('Дата списания'), 'postDate');
  assert.equal(headerRole('Дата зачисления'), 'postDate');
  assert.equal(headerRole('Дата и время операции'), 'date');
  assert.equal(headerRole('Сумма списания'), 'expense');
  assert.equal(headerRole('Поступление'), 'income');
  assert.equal(headerRole('Кредит'), 'income');
  assert.equal(headerRole('Дебет'), 'expense');
  assert.equal(headerRole('Сумма в валюте операции'), 'amountOp');
  assert.equal(headerRole('Остаток на дату'), 'balance');
});

test('Колонки: слова одного описания не уходят в соседнюю колонку, номер внутри текста — не сумма', () => {
  // шапка уже колонки: «Описание операции» 170–255, «Категория» с 556, «Сумма» справа до 728
  const columns = [
    { role: 'date', x0: 40, x1: 75, text: 'Дата' },
    { role: 'description', x0: 170, x1: 255, text: 'Описание операции' },
    { role: 'category', x0: 556, x1: 600, text: 'Категория' },
    { role: 'amount', x0: 690, x1: 728, text: 'Сумма, ₽' },
  ];
  const words = [['Оплата', 170, 196], ['товаров', 199, 230], ['и', 233, 237], ['услуг.', 240, 263], ['Такси', 266, 288], ['«Попутчик»', 291, 335],
    ['ЕКАТЕРИНБУРГ', 338, 400], ['RUS.', 403, 421], ['MCC', 424, 442], ['4121', 445, 463]];
  const piece = ([text, x0, x1]) => ({ text, x0, x1 });
  const desc = words.map(piece);
  const line = {
    h: 8,
    cells: [{ text: '15.08.2026', x0: 40, x1: 86 }, { text: words.map((w) => w[0]).join(' '), x0: 170, x1: 463 }, { text: 'Такси', x0: 556, x1: 578 }, { text: '−530,00', x0: 694, x1: 728 }],
    pieces: [{ text: '15.08.2026', x0: 40, x1: 86 }, ...desc, { text: 'Такси', x0: 556, x1: 578 }, { text: '−530,00', x0: 694, x1: 728 }],
  };
  const a = assignLine(line, columns);
  assert.equal(a.texts.description.join(' '), 'Оплата товаров и услуг. Такси «Попутчик» ЕКАТЕРИНБУРГ RUS. MCC 4121');
  assert.deepEqual(a.texts.category, ['Такси']);
  assert.deepEqual(a.amounts.amount.map((x) => x.value * x.sign), [-530]);
  assert.equal(a.dates.date.iso, '2026-08-15');
  // описание под колонками дат без своей колонки: «+7 (921)» и «4121» остаются текстом, а не суммами
  const two = [{ role: 'date', x0: 40, x1: 85, text: 'Дата операции' }, { role: 'postDate', x0: 110, x1: 152, text: 'Дата списания' }, { role: 'amount', x0: 330, x1: 400, text: 'Сумма' }];
  const tail = [['Перевод', 40, 72], ['по', 75, 84], ['номеру', 87, 115], ['телефона', 118, 152], ['+7', 155, 165], ['(921)', 168, 189], ['300-40-50', 192, 230]].map(piece);
  const a2 = assignLine({ h: 8, cells: [{ text: tail.map((p) => p.text).join(' '), x0: 40, x1: 230 }], pieces: tail }, two);
  assert.deepEqual(a2.amounts, {});
  assert.match(a2.texts.description.join(' '), /телефона \+7 \(921\) 300-40-50/);
});

test('PDF, сохранённый повёрнутым: строки снова идут слева направо, водяной знак пропускается', () => {
  // страница 595×842, текст повёрнут на 90° по часовой стрелке (идёт сверху вниз, верх букв смотрит вправо):
  // матрица [0, s, s, 0, x, y] в координатах экрана; строка выше по смыслу стоит правее
  const s = 8;
  const item = (str, x, y, w) => ({ str, m: [0, s, s, 0, x, y], sx: s, sy: s, w });
  const raw = [
    item('Дата', 500, 40, 18), item('Описание', 500, 110, 36), item('Сумма', 500, 400, 24),
    item('01.09.2026', 485, 40, 44), item('Кофейня', 485, 110, 34), item('−410,00', 485, 400, 30),
    { str: 'ОБРАЗЕЦ', m: [5.6, -5.6, 5.6, 5.6, 200, 600], sx: 8, sy: 8, w: 40 }, // диагональный водяной знак
  ];
  const o = orientItems(raw, 595, 842);
  assert.equal(o.rotation, 90);
  assert.equal(o.width, 842);
  assert.equal(o.height, 595);
  assert.equal(o.items.length, 6, 'водяной знак пропущен');
  const lines = buildLines({ number: 1, width: o.width, height: o.height, items: o.items });
  assert.deepEqual(lines.map((l) => l.text), ['Дата Описание Сумма', '01.09.2026 Кофейня −410,00']);
  // обычная страница не меняется
  const flat = orientItems([{ str: 'Дата', m: [s, 0, 0, -s, 40, 100], sx: s, sy: s, w: 18 }], 595, 842);
  assert.equal(flat.rotation, 0);
  assert.deepEqual(flat.items[0], { str: 'Дата', x0: 40, x1: 58, y: 100, h: s });
});

test('Глифы, выведенные не по порядку: символ из промежутка склеенного фрагмента встаёт на своё место', () => {
  // так pdf.js отдаёт «10.10.2026», если второй «.» записан в потоке отдельно: «0 1» с пробелом на его месте
  const it = (str, x0, x1) => ({ str, x0, x1, y: 438.5, h: 8 });
  const page = { number: 1, items: [
    it('1', 40, 45.09), it('0 1', 45.09, 57.8), it('.', 50.18, 52.71), it('0', 57.8, 62.89), it('.', 62.89, 65.42),
    it('2026', 65.42, 85.78), it('Книжный', 124, 160), it('-4513,46', 433, 469),
  ] };
  assert.deepEqual(buildLines(page).map((l) => l.cells.map((c) => c.text)), [['10.10.2026', 'Книжный', '-4513,46']]);
  // обычные фрагменты с пробелами не перекрываются — текст не меняется
  const plain = { number: 1, items: [it('Оплата. Кафе', 124, 180), it('1 309,18', 505, 540)] };
  assert.deepEqual(buildLines(plain)[0].cells.map((c) => c.text), ['Оплата. Кафе', '1 309,18']);
});

test('Даты: дд.мм.гггг, ISO, «11 октября 2026», с временем; сумма в тексте не путается с датой', () => {
  assert.deepEqual(findDates('Операция 11.10.2026 14:35').map((d) => [d.iso, d.time]), [['2026-10-11', '14:35']]);
  assert.equal(findDates('2026-07-01T09:00:00')[0].iso, '2026-07-01');
  assert.equal(findDates('20 августа 2026 г.')[0].iso, '2026-08-20');
  assert.equal(findDates('31.02.2026').length, 0, 'несуществующая дата');
  assert.equal(parseDateCell('11.10.2026, воскресенье').iso, '2026-10-11');
  assert.equal(parseDateCell('Оплата 11.10.2026'), null);
  const m = amountMatches('Покупка 15.09.2026 на 1\u00a0250,00 и 30,5');
  assert.deepEqual(m.map((x) => x[0].trim()), ['1\u00a0250,00']);
});

test('Отложенные шаблоны: lookbehind поддерживается в Node, шаблон создаётся один раз', () => {
  assert.equal(supportsLookbehind(), true);
  const get = lazyRe('(?<!a)b', 'g');
  assert.equal(get(), get());
  assert.equal('ab cb'.match(get()).length, 1);
});

test('Маскирование шапки: ФИО, паспорт, дата рождения, адрес, ИНН, СНИЛС, телефон, e-mail, карта, счёт', () => {
  const inn = makeInn12('7701234567');
  const r = createRedactor();
  const header = [
    'Клиент: Соболева Анна Игоревна',
    'Паспорт: серия 45 12 № 345678, выдан ОТДЕЛОМ УФМС ПО Г. ТВЕРИ, дата выдачи 01.02.2015, код подразделения 690-001',
    'Дата рождения: 14.05.1990',
    'Адрес регистрации: 170100, г. Тверь, ул. Лесная, д. 12, кв. 7',
    `ИНН ${inn}`,
    'СНИЛС 123-456-789 01',
    'Телефон: +7 (915) 123-45-67, e-mail: sobol.anna@example.ru',
    'Карта 4111 1111 1111 1111',
    'Счёт 40817810000001234567',
  ];
  r.learn(header);
  const texts = header.map((line) => r.redact(line, { mode: 'header' }).text).join(' | ');
  for (const bad of ['Соболев', 'Анна', 'Игоревн', '345678', '14.05.1990', 'Лесная', inn, '123-456-789', '123-45-67', 'sobol', '4111 1111', '40817810000001234567']) {
    assert.ok(!texts.includes(bad), `осталось «${bad}»: ${texts}`);
  }
  assert.ok(texts.includes('••1111') && texts.includes('••4567'), 'последние 4 цифры карты и счёта остаются');
  const got = Object.fromEntries(r.report().removed.map((x) => [x.type, x.count]));
  for (const type of ['fio', 'passport', 'birth_date', 'address', 'inn', 'snils', 'phone', 'email', 'card', 'account']) assert.ok(got[type] >= 1, `${type}: ${JSON.stringify(got)}`);
  assert.deepEqual(r.report().removed.map((x) => x.type), PII_TYPES.filter((t) => got[t]));
  assert.equal(Object.keys(PII_LABELS).length, PII_TYPES.length);
});

test('Маскирование описаний: ФИО владельца в любом падеже и латиницей, имена других людей; организации остаются', () => {
  const r = createRedactor();
  r.learn(['ФИО: Зорина Вера Тихоновна']);
  const cases = [
    ['Перевод Зориной В.Т. на вклад', 'fio'],
    ['Перевод от ЗОРИНА ВЕРА ТИХОНОВНА', 'fio'],
    ['Card 2200 **** **** 4410 ZORINA VERA', 'fio'],
    ['Перевод по СБП от Кузьмина Ольга Петровна', 'person_name'],
    ['Перевод для Белова-Сафина Е.Р.', 'person_name'],
  ];
  for (const [text, type] of cases) {
    const out = r.redact(text, { mode: 'description', transfer: /перевод/i.test(text) });
    assert.ok(out.found.includes(type), `${text}: ${out.found}`);
    assert.ok(!/зорин|zorina|кузьмин|белов/i.test(out.text), out.text);
    assert.ok(r.leaks(text), `контрольный проход видит ПДн в «${text}»`);
    assert.equal(r.leaks(out.text), false, `контрольный проход: ${out.text}`);
  }
  for (const org of ['ООО «Студия Пиксель»', 'Кафе «Анна Пицца»', 'Кофейня «Вера и Надежда»', 'АО "Связь-Регион"']) {
    const out = r.redact(`Оплата. ${org}`, { mode: 'description' });
    assert.equal(out.found.length, 0, `${org}: ${out.found}`);
    assert.ok(hasOrganization(org));
  }
  const ip = r.redact('Оплата. ИП Сорокин Андрей Викторович, ремонт обуви', { mode: 'description' });
  assert.ok(ip.found.includes('person_name') && /ИП/.test(ip.text) && !/Сорокин/.test(ip.text), ip.text);
  const re = orgRe();
  re.lastIndex = 0;
  assert.equal(re.exec('Зачисление от ООО «Студия Пиксель»')[1], 'Студия Пиксель');
});

test('Номера: Луна для карт, контрольные цифры ИНН, маска последних 4 цифр', () => {
  assert.equal(luhnOk('4111 1111 1111 1111'), true);
  assert.equal(luhnOk('4111 1111 1111 1112'), false);
  const inn = makeInn12('5001234567');
  assert.equal(inn12Ok(inn), true);
  assert.equal(inn12Ok(inn.slice(0, 11) + ((Number(inn[11]) + 1) % 10)), false);
  assert.equal(maskLast4('40817 810 0 0000 1234567'), '••4567');
  assert.equal(maskLast4('12'), null);
  const r = createRedactor();
  // 16 цифр без Луна — не карта, но всё равно длинный номер: удаляется как номер счёта или договора
  const out = r.redact('Оплата по договору 1234 5678 9012 3456', { mode: 'description' });
  assert.ok(!/9012/.test(out.text), out.text);
  // короткие числа в описании остаются: номер магазина, сумма, время
  const keep = r.redact('Оплата. Магазин №12, 14:35', { mode: 'description' });
  assert.ok(/12/.test(keep.text) && keep.found.length === 0, keep.text);
});

test('Телефоны: +7, 8, без кода страны, с маской; e-mail', () => {
  for (const phone of ['+7 916 555-12-34', '8 (916) 555 12 34', '9165551234', '+7 916 ***-**-34', 'тел. 7-916-555-12-34']) {
    const r = createRedactor();
    const out = r.redact(`Перевод по номеру ${phone}`, { mode: 'description', transfer: true });
    assert.ok(out.found.includes('phone'), `${phone}: ${out.found}`);
    assert.ok(!/555|\*\*\*-\*\*/.test(out.text), out.text);
  }
  const r = createRedactor();
  const e = r.redact('Чек на почту ivan.petrov@mail.example', { mode: 'description' });
  assert.ok(e.found.includes('email') && !/@/.test(e.text));
});

/** Операции для поиска регулярных: [дата, сумма, контрагент, вид]. */
function seq(list) {
  const ops = list.map(([date, amount, counterparty], i) => ({ id: `op${i}`, date, amount, counterparty, category: amount > 0 ? 'income' : 'subscriptions', type: amount > 0 ? 'income' : 'card' }));
  const info = list.map(([, , counterparty, kind]) => ({ kind: kind || 'spend', groupKey: counterparty.toLowerCase() }));
  return { ops, info };
}

test('Регулярные: три месяца подряд — кандидат; следующая дата — после «сегодня»', () => {
  const { ops, info } = seq([['2026-07-05', -299, 'Кинотеатр онлайн'], ['2026-08-05', -299, 'Кинотеатр онлайн'], ['2026-09-05', -299, 'Кинотеатр онлайн'], ['2026-09-07', -100, 'Разовая покупка']]);
  const rec = findRecurring(ops, info, { today: '2026-09-10', periodFrom: '2026-07-01', periodTo: '2026-09-10' });
  assert.equal(rec.length, 1);
  assert.equal(rec[0].kind, 'subscription');
  assert.equal(rec[0].dayOfMonth, 5);
  assert.equal(rec[0].nextDate, '2026-10-05');
  assert.deepEqual(rec[0].dates, ['2026-07-05', '2026-08-05', '2026-09-05']);
  assert.ok(rec[0].confidence >= 0.65);
});

test('Регулярные: серия прервалась внутри выписки — не кандидат; разброс суммы — не кандидат', () => {
  const stopped = seq([['2026-05-05', -299, 'Сервис'], ['2026-06-05', -299, 'Сервис'], ['2026-07-05', -299, 'Сервис']]);
  assert.equal(findRecurring(stopped.ops, stopped.info, { today: '2026-10-11', periodFrom: '2026-05-01', periodTo: '2026-10-10' }).length, 0);
  const noisy = seq([['2026-07-05', -300, 'Магазин'], ['2026-08-05', -900, 'Магазин'], ['2026-09-05', -150, 'Магазин']]);
  assert.equal(findRecurring(noisy.ops, noisy.info, { today: '2026-09-10', periodFrom: '2026-07-01', periodTo: '2026-09-10' }).length, 0);
});

test('Регулярные: короткая выписка — хватает двух повторов, но уверенность ниже порога включения', () => {
  const { ops, info } = seq([['2026-09-02', -280, 'CLOUD'], ['2026-09-28', -281, 'CLOUD']]);
  const rec = findRecurring(ops, info, { today: '2026-10-01', periodFrom: '2026-09-01', periodTo: '2026-09-30' });
  assert.equal(rec.length, 1);
  assert.ok(rec[0].confidence < 0.65, `${rec[0].confidence}`);
  assert.equal(rec[0].dayOfMonth, 28, 'конец одного месяца и начало следующего — по кругу, не середина месяца');
  assert.equal(rec[0].nextDate, '2026-10-28');
});

test('Регулярные: аванс и зарплата от одного работодателя — две ежемесячные серии', () => {
  const list = [];
  for (const m of ['07', '08', '09']) {
    list.push([`2026-${m}-10`, 41000 + Number(m), 'ООО «Ромашка»', 'salary']);
    list.push([`2026-${m}-25`, 27000, 'ООО «Ромашка»', 'salary']);
  }
  const { ops, info } = seq(list);
  const rec = findRecurring(ops, info, { today: '2026-09-28', periodFrom: '2026-07-01', periodTo: '2026-09-28' });
  assert.deepEqual(rec.map((c) => [c.kind, c.dayOfMonth, c.nextDate, c.occurrences]), [['salary', 10, '2026-10-10', 3], ['salary', 25, '2026-10-25', 3]]);
});

test('Регулярные: переводы между своими, кешбэк и возвраты — не кандидаты', () => {
  const list = [['2026-07-01', 5000, 'Свои', 'own'], ['2026-08-01', 5000, 'Свои', 'own'], ['2026-09-01', 5000, 'Свои', 'own'],
    ['2026-07-10', 50, 'Кешбэк', 'cashback'], ['2026-08-10', 50, 'Кешбэк', 'cashback'], ['2026-09-10', 50, 'Кешбэк', 'cashback']];
  const { ops, info } = seq(list);
  assert.equal(findRecurring(ops, info, { today: '2026-09-15', periodFrom: '2026-07-01', periodTo: '2026-09-15' }).length, 0);
});

test('Дубли: сумма, дата ±1 день и тот же получатель; зеркальный перевод между своими счетами', () => {
  const ops = [
    { date: '2026-07-08', amount: -1100, counterparty: 'Метро и автобусы: пополнение проездного', mcc: 4111 },
    { date: '2026-07-10', amount: -450, counterparty: 'Такси «Магистраль»', mcc: 4121 },
    { date: '2026-07-01', amount: 20000, counterparty: 'Перевод между своими счетами', ownTransfer: true },
  ];
  const known = [
    { id: 'k1', date: '2026-07-08', amount: -1100, counterparty: 'Служба такси «Магистраль»', mcc: 4121 },
    { id: 'k2', date: '2026-07-11', amount: -450, counterparty: 'Служба такси «Магистраль»', mcc: 4121 },
    { id: 'k3', date: '2026-07-01', amount: -20000, counterparty: 'Перевод на свой счёт в другом банке' },
  ];
  assert.deepEqual([...findDuplicates(ops, known)], [[1, 'k2'], [2, 'k3']]);
  assert.equal(findDuplicates(ops, []).size, 0);
  assert.equal(findDuplicates(ops, undefined).size, 0);
});

test('CSV: кодировки UTF-8 с BOM, UTF-16, Windows-1251; разделители и кавычки', () => {
  const utf8 = new Uint8Array([0xef, 0xbb, 0xbf, ...new TextEncoder().encode('Дата;Сумма')]);
  assert.equal(decodeText(utf8), 'Дата;Сумма');
  const cp1251 = new Uint8Array([0xc4, 0xe0, 0xf2, 0xe0, 0x3b, 0xd1, 0xf3, 0xec, 0xec, 0xe0, 0x20, 0xb8]); // «Дата;Сумма ё»
  assert.equal(decodeText(cp1251), 'Дата;Сумма ё');
  const utf16 = new Uint8Array([0xff, 0xfe, 0x14, 0x04, 0x30, 0x04]);
  assert.equal(decodeText(utf16), 'Да');
  const t = parseCsv('Дата,Описание,Сумма\n01.09.2026,"Кафе ""Ветка"", зал 2","-410,00"\n');
  assert.equal(t.delimiter, ',');
  assert.deepEqual(t.rows[1], ['01.09.2026', 'Кафе "Ветка", зал 2', '-410,00']);
  assert.equal(parseCsv('a\tb\tc\n1\t2\t3').delimiter, '\t');
  assert.equal(looksBinary(new Uint8Array([0, 1, 2, 3, 0, 0, 7, 8])), true);
  assert.equal(looksBinary(new TextEncoder().encode('Дата;Сумма\n')), false);
});

test('Сверка: итоги в выписке не сошлись — totalsMatch = false (предупреждение, не ошибка)', async () => {
  const text = [
    'Выписка по счёту ••1234 за период с 01.09.2026 по 30.09.2026',
    'Дата;Описание;Приход;Расход',
    '01.09.2026;Зарплата ООО «Ромашка»;50 000,00;',
    '03.09.2026;Продукты «Северный двор»;;1 200,00',
    '05.09.2026;Кафе «Ветка»;;450,00',
    'Итого;;50 000,00;2 000,00',
  ].join('\n');
  const r = await importStatement({ text }, { today: '2026-10-01' });
  assert.equal(r.ok, true, JSON.stringify(r.error));
  assert.equal(r.checks.incomeTotal, 50000);
  assert.equal(r.checks.expenseTotal, 1650);
  assert.equal(r.checks.declaredExpenseTotal, 2000);
  assert.equal(r.checks.totalsMatch, false);
  assert.equal(r.statement.accountMask, '••1234');
});

test('Сверка: входящий и исходящий остатки выводятся из колонки остатка, только если цепочка сошлась и нет пропусков', () => {
  // остаток есть не у каждой строки: входящий — до первой строки, исходящий — после последней с учётом строк без остатка
  const items = [{ kop: 5000000, balanceKop: 5150000 }, { kop: -35000, balanceKop: null }, { kop: -120050, balanceKop: 4994950 }, { kop: -41000, balanceKop: null }];
  const ok = reconcile(items, {});
  assert.equal(ok.balanceChain, true);
  assert.equal(ok.derivedOpeningKop, 150000);
  assert.equal(ok.derivedClosingKop, 4953950);
  // перед последней строкой пропущена операция (другая валюта) — исходящий не выводим, входящий — да
  const gap = reconcile([...items.slice(0, 3), { ...items[3], gapBefore: true }], {});
  assert.equal(gap.derivedOpeningKop, 150000);
  assert.equal(gap.derivedClosingKop, undefined);
  // пропуск после последней строки (дата позже «сегодня») — тоже без исходящего
  const tail = reconcile(items.slice(0, 3), {}, { trailingGap: true });
  assert.equal(tail.derivedClosingKop, undefined);
  // разрыв цепочки — ничего не выводим
  const broken = reconcile([{ kop: 5000000, balanceKop: 5150000 }, { kop: -35000, balanceKop: 5000000 }], {});
  assert.equal(broken.balanceChain, false);
  assert.equal(broken.derivedOpeningKop, undefined);
  assert.equal(broken.derivedClosingKop, undefined);
  // одна строка с остатком — проверить нечем, остатки не выводим
  const single = reconcile([{ kop: -35000, balanceKop: 5115000 }], {});
  assert.equal(single.balanceChain, null);
  assert.equal(single.derivedOpeningKop, undefined);
});

test('Выписка без таблицы: строки-поля и подвал не приклеиваются к операции, «Назначение:» и продолжение описания — приклеиваются', () => {
  const L = (y, text) => ({ page: 1, y, h: 9, text });
  const r = parseLooseLines([
    L(100, '01.10.2026 Аптека «Зелёный лист» -312,40'), L(110, 'Исполнитель: Петрова Анна'),
    L(200, '02.10.2026 Кофейня «Ветка» -350,00'), L(210, 'Назначение: оплата заказа'), L(220, 'Подпись: ____'),
    L(300, '03.10.2026 Такси «Попутчик» -388,00'), L(310, 'поездка по городу'), L(320, 'Стр. 1 из 1'),
  ]);
  assert.deepEqual(r.rows.map((x) => x.description), ['Аптека «Зелёный лист»', 'Кофейня «Ветка» Назначение: оплата заказа', 'Такси «Попутчик» поездка по городу']);
  assert.deepEqual(r.rows.map((x) => x.amount.sign * x.amount.value), [-312.4, -350, -388]);
  assert.deepEqual(r.metaLines.map((x) => x.text), ['Исполнитель: Петрова Анна', 'Подпись: ____', 'Стр. 1 из 1']);
});

test('Регулярные: покупки с MCC розницы — обычные покупки (двух повторов мало), занятия без MCC — счёт', () => {
  const mk = (list) => ({
    ops: list.map(([date, amount, counterparty, category, mcc, type], i) => ({ id: `op${i}`, date, amount, counterparty, category, mcc, type })),
    info: list.map(([, , counterparty]) => ({ kind: 'spend', groupKey: counterparty.toLowerCase() })),
  });
  const opts = { today: '2026-10-11', periodFrom: '2026-09-01', periodTo: '2026-10-10' };
  // книжный (MCC 5942, категория «Образование»): два похода за месяц с небольшим — не расписание
  const books = mk([['2026-09-03', -890, 'Книжный «Переплёт»', 'education', 5942, 'card'], ['2026-10-02', -910, 'Книжный «Переплёт»', 'education', 5942, 'card']]);
  assert.deepEqual(findRecurring(books.ops, books.info, opts), []);
  // оплата занятий без MCC — счёт: в короткой выписке хватает двух повторов
  const lessons = mk([['2026-09-03', -3000, 'Оплата репетитору', 'education', null, 'payment'], ['2026-10-02', -3000, 'Оплата репетитору', 'education', null, 'payment']]);
  assert.deepEqual(findRecurring(lessons.ops, lessons.info, opts).map((c) => [c.kind, c.occurrences, c.nextDate]), [['bill', 2, '2026-11-03']]);
  // курсы с MCC услуг (8299) — тоже счёт
  const courses = mk([['2026-09-03', -3000, 'Курсы английского', 'education', 8299, 'card'], ['2026-10-02', -3000, 'Курсы английского', 'education', 8299, 'card']]);
  assert.deepEqual(findRecurring(courses.ops, courses.info, opts).map((c) => c.kind), ['bill']);
});

test('Регулярные: магазин без MCC узнаётся по названию; разные «ИП» с MCC различаются по MCC', async () => {
  // книжный без MCC с категорией «Образование»: по названию — магазин, обычная покупка, а не счёт
  const list = [['2026-09-03', -4656.91], ['2026-10-02', -4052.22]];
  const ops = list.map(([date, amount], i) => ({ id: `op${i}`, date, amount, counterparty: 'Книжный «Абзац»', category: 'education', mcc: null, type: 'card' }));
  const info = list.map(() => ({ kind: 'spend', groupKey: 'книжный "абзац"' }));
  assert.deepEqual(findRecurring(ops, info, { today: '2026-10-11', periodFrom: '2026-09-01', periodTo: '2026-10-10' }), []);
  const asBill = ops.map((o) => ({ ...o, counterparty: 'Оплата занятий' }));
  assert.deepEqual(findRecurring(asBill, info, { today: '2026-10-11', periodFrom: '2026-09-01', periodTo: '2026-10-10' }).map((c) => c.kind), ['bill']);
  // подпись «ИП» у всех предпринимателей одна (имя удаляется): ежемесячная оплата одному ИП не теряется среди других ИП
  const salon = 'Оплата товаров и услуг. IP SMIRNOVA A.S. MOSCOW RUS;7230;-1500,00';
  const text = ['Выписка по счёту ••4410', 'Период: 01.07.2026 - 30.09.2026', 'Дата;Описание;MCC;Сумма',
    `05.07.2026;${salon}`, '18.07.2026;Оплата по QR СБП ИП Котов Иван Петрович;5814;-420,00', `05.08.2026;${salon}`, `05.09.2026;${salon}`,
    '06.09.2026;IP KUZNETSOV PETR IVANOVICH;5814;-310,00', '09.09.2026;IP KIM L.;5814;-200,00'].join('\n');
  const r = await importStatement({ text }, { today: '2026-09-30', deviceToday: '2026-09-30' });
  assert.ok(r.ok);
  assert.deepEqual(r.operations.map((o) => o.counterparty), Array(6).fill('ИП'));
  assert.deepEqual(r.recurring.map((c) => [c.title, c.category, c.amount, c.occurrences, c.dayOfMonth]), [['ИП', 'health', -1500, 3, 5]]);
  assert.doesNotMatch(JSON.stringify(r), /smirnov|kuznetsov|kim\b|котов|петрович/i);
});

test('Исходники разбора и категорий без литералов с lookbehind: старый движок загрузит приложение', () => {
  const files = [join(SRC, 'categories.js'), ...readdirSync(join(SRC, 'statement')).filter((n) => n.endsWith('.js')).map((n) => join(SRC, 'statement', n))];
  const bad = [];
  for (const file of files) {
    readFileSync(file, 'utf8').split('\n').forEach((line, i) => {
      const at = line.search(/\(\?<[!=]/);
      if (at < 0) return;
      const trimmed = line.trim();
      if (trimmed.startsWith('//') || trimmed.startsWith('*')) return; // комментарий
      const before = line.slice(0, at);
      // внутри строки или шаблона — создаётся через new RegExp при первом импорте
      const inString = (before.split('`').length - 1) % 2 === 1 || (before.split("'").length - 1) % 2 === 1 || /new RegExp\(|lazyRe\(|String\.raw`/.test(before);
      if (!inString) bad.push(`${file.slice(SRC.length)}:${i + 1}`);
    });
  }
  assert.deepEqual(bad, []);
});
