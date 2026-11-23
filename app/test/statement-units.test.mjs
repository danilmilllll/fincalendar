// Импорт выписок: модульные проверки — суммы и даты, маскирование ПДн, регулярные операции, CSV, дубли,
// отсутствие lookbehind в литералах (приложение должно загружаться и на старых движках).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseAmount, findDates, amountMatches, parseDateCell, supportsLookbehind, lazyRe } from '../src/statement/text.js';
import { createRedactor, maskLast4, luhnOk, inn12Ok, hasOrganization, orgRe, PII_TYPES, PII_LABELS } from '../src/statement/pii.js';
import { findRecurring } from '../src/statement/recurring.js';
import { findDuplicates } from '../src/statement/reconcile.js';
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
