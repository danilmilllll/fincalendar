// Маскирование персональных данных: каждое правило docs/security/pii-redaction-spec.md (разделы 5–8) — отдельной таблицей.
// Для каждого шаблона: что должно исчезнуть, какие места попадут в отчёт «Что мы удалили», что должно остаться.
// Все люди, номера и организации вымышленные. Тест-инварианты И-1…И-12 — в statement.test.mjs и statement-pii.test.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createRedactor, luhnOk, inn12Ok, PII_TYPES, splitTransferMessage, messageHint } from '../src/statement/pii.js';
import { FIRST_NAME_COUNT, isFirstName, latinToCyrillic } from '../src/statement/names.js';
import { importStatement } from '../src/statement/index.js';
import { PDFJS_OPTIONS } from '../src/statement/pdf.js';
import { ERROR_MESSAGES } from '../src/statement/errors.js';
import { LABELS } from '../src/statement/classify.js';
import { loadPdfjs, importFile, SAMPLES_DIR } from '../../tools/statement-cli.mjs';

/** Номер карты с верной суммой Луна: префикс + контрольная цифра. */
function luhnComplete(prefix) {
  for (let c = 0; c <= 9; c++) if (luhnOk(`${prefix}${c}`)) return `${prefix}${c}`;
  throw new Error('нет контрольной цифры');
}
/** ИНН физлица из 10 цифр + 2 контрольные (алгоритм ФНС). */
function inn12(first10) {
  const d = first10.split('').map(Number);
  const n = (w) => (w.reduce((s, k, i) => s + k * d[i], 0) % 11) % 10;
  d.push(n([7, 2, 4, 10, 3, 5, 9, 4, 6, 8]));
  d.push(n([3, 7, 2, 4, 10, 3, 5, 9, 4, 6, 8]));
  return d.join('');
}
const group4 = (n) => n.replace(/(\d{4})(?=\d)/g, '$1 ');
const CARD = luhnComplete('220070123456441'); // 16 цифр
const CARD19 = luhnComplete('220070123456789012'); // 19 цифр
const CARD8 = luhnComplete('899900012345678'); // начинается как телефон 8 999 000 12 34
const INN = inn12('5001007322');
const norm = (s) => String(s).toLowerCase().replace(/ё/g, 'е');

/**
 * Проверка одной строки: виды мест в отчёте (с повторами), что исчезло, что осталось; контрольный проход
 * не видит ПДн в очищенном тексте; повторная очистка ничего не меняет (И-8).
 */
function expectRedaction(red, c, label) {
  const { text, mode = 'description', transfer = false, looseNames = false, found = [], gone = [], keep = [], out } = c;
  const name = label || text;
  const r = red.redact(text, { mode, transfer, looseNames });
  assert.deepEqual([...r.found].sort(), [...found].sort(), `${name}: места ${JSON.stringify(r.found)} → «${r.text}»`);
  for (const g of gone) {
    assert.ok(!norm(r.text).includes(norm(g)), `${name}: осталось «${g}» в «${r.text}»`);
    const d = g.replace(/\D/g, '');
    if (d.length >= 6) assert.ok(!r.text.replace(/\D/g, '').includes(d), `${name}: остались цифры ${d} в «${r.text}»`);
  }
  for (const k of keep) assert.ok(r.text.includes(k), `${name}: пропало «${k}» в «${r.text}»`);
  if (out !== undefined) assert.equal(r.text, out, name);
  if (mode === 'description') {
    assert.equal(red.leaks(r.text), false, `${name}: контрольный проход видит ПДн в «${r.text}»`);
    assert.equal(red.redact(r.text, { mode, transfer, looseNames, count: false }).text, r.text, `${name}: повторная очистка меняет текст`);
  }
  return r;
}

const runAll = (red, cases) => { for (const c of cases) expectRedaction(red, c); };

test('5.1 Нормализация: все виды пробелов и тире в номерах, невидимые символы и символы направления, NFC', () => {
  const red = createRedactor();
  red.learn(['Клиент: Зорина Вера Тихоновна']);
  runAll(red, [
    { text: 'Перевод +7\u00a0999\u00a0000\u201112\u201134', transfer: true, found: ['phone'], gone: ['000', '12-34'] },
    { text: 'Перевод 8\u202f999\u202f000\u221212\u221234', transfer: true, found: ['phone'], gone: ['999'] },
    { text: 'Перевод +7\t999\t000–12–34', transfer: true, found: ['phone'], gone: ['999'] },
    { text: `Оплата картой ${group4(CARD).replace(/ /g, '\u00a0')}`, found: ['card'], gone: [CARD.slice(0, 12)], keep: [`••${CARD.slice(-4)}`] },
    { text: 'Оплата Зор\u202eина\u200b В.\u2066Т.', found: ['fio'], gone: ['Зорин', 'Т.'] },
    { text: 'Перевод Семе\u0308нову Петру Ильичу', transfer: true, found: ['person_name'], gone: ['Семенов', 'Семёнов', 'Ильич'] },
    { text: 'Оплата Зо\u00adриной В.Т.', found: ['fio'], gone: ['Зорин'] }, // мягкий перенос внутри слова
  ]);
});

test('5.1 Порядок детекторов и места: номер карты не «откусывается» телефоном, соседние находки одного вида — одно место', () => {
  const red = createRedactor();
  red.learn(['Клиент: Зорина Вера Тихоновна']);
  runAll(red, [
    // карта начинается с «8 999 000 12 34»: телефон не должен забрать первые 11 цифр
    { text: `Оплата картой ${CARD8}`, found: ['card'], gone: [CARD8.slice(0, 11)], keep: [`••${CARD8.slice(-4)}`] },
    { text: `Оплата картой ${group4(CARD8)}`, found: ['card'], gone: ['8999'] },
    { text: 'Платёж ZORINA VERA', found: ['fio'], gone: ['zorina', 'vera'] },
    { text: 'тел. 8-999-000-12-34; +7(999)0001234', mode: 'header', found: ['phone'], gone: ['000-12-34', '0001234'] },
    { text: `ИНН ${INN}, СНИЛС 112-233-445 95`, mode: 'header', found: ['inn', 'snils'], gone: [INN, '112-233-445'] },
  ]);
});

test('5.2 ФИО владельца: подписи поля в шапке и первые строки без подписи', () => {
  for (const label of ['Клиент: ', 'Владелец счёта: ', 'ФИО: ', 'Ф. И. О.: ', 'Держатель карты: ', 'Ф.И.О. клиента ']) {
    const red = createRedactor();
    red.learn([`${label}Зорина Вера Тихоновна`]);
    assert.ok(red.hasIdentity(), label);
    expectRedaction(red, { text: 'Оплата Зориной В.Т. обучение', found: ['fio'], gone: ['Зорин'], keep: ['обучение'] }, label);
  }
  for (const line of ['ЗОРИНА ВЕРА ТИХОНОВНА', 'Зорина Вера Тихоновна', 'Вера Тихоновна Зорина']) {
    const red = createRedactor();
    red.learn(['Выписка по счёту ••4417 за период с 01.09.2026 по 30.09.2026', line, 'Валюта счёта: RUB']);
    assert.ok(red.hasIdentity(), `без подписи: ${line}`);
    expectRedaction(red, { text: 'Оплата ЗОРИНА В.Т. курсы', found: ['fio'], gone: ['Зорин'], keep: ['курсы'] }, line);
  }
  // без подписи и не в первых строках — общие шаблоны имён всё равно удалят ФИО, но токенов владельца не будет
  const none = createRedactor();
  none.learn(['Выписка по счёту ••4417', 'Период: с 01.09.2026 по 30.09.2026']);
  assert.equal(none.hasIdentity(), false);
});

test('5.2 ФИО владельца: любой падеж, заглавными, инициалы до и после фамилии, имя только рядом с фамилией, латиница', () => {
  const red = createRedactor();
  red.learn(['Клиент: Зорина Вера Тихоновна']);
  runAll(red, [
    { text: 'Перевод Зориной на вклад', transfer: true, found: ['fio'], gone: ['Зорин'], keep: ['на вклад'] },
    { text: 'Оплата Зорину В. Т. курсы', found: ['fio'], gone: ['Зорин', 'В. Т.'], keep: ['курсы'] },
    { text: 'Оплата Зорина В.Т. курсы', found: ['fio'], gone: ['Зорин', 'В.Т.'] },
    { text: 'Оплата В.Т. Зорина курсы', found: ['fio'], gone: ['Зорин', 'В.Т.'] },
    { text: 'Оплата В. Т. ЗОРИНОЙ курсы', found: ['fio'], gone: ['зорин', 'В. Т.'] },
    { text: 'Оплата ЗОРИНА В.Т. обучение', found: ['fio'], gone: ['зорин'], keep: ['обучение'] },
    { text: 'Перевод от ЗОРИНОЙ ВЕРЫ ТИХОНОВНЫ', transfer: true, found: ['fio'], gone: ['зорин', 'вер', 'тихоновн'] },
    { text: 'Оплата Вере Тихоновне', found: ['fio'], gone: ['Вере', 'Тихоновн'] },
    { text: 'Оплата Тихоновной', found: ['fio'], gone: ['Тихоновн'] },
    { text: 'Оплата Вера Зорина', found: ['fio'], gone: ['Вера', 'Зорин'] },
    { text: 'Оплата Вера В.', found: ['fio'], gone: ['Вера'] },
    { text: 'Card 2200 **** **** 4410 ZORINA VERA', found: ['card', 'fio'], gone: ['zorina', 'vera'] },
    { text: 'Оплата Zorina Vera', found: ['fio'], gone: ['zorina', 'vera'] },
    // имя без фамилии и отчества — не ФИО: магазин «Вера и Надежда» остаётся
    { text: 'Кофейня «Вера и Надежда»', found: [], out: 'Кофейня «Вера и Надежда»' },
    { text: 'Цветы «Вера»', found: [], out: 'Цветы «Вера»' },
  ]);
  // транслитерация как в загранпаспорте (ю → iu, я → ia, х → kh) и упрощённая (ю → yu, я → ya, х → h)
  const tr = createRedactor();
  tr.learn(['ФИО: Жукова Юлия Харитоновна']);
  runAll(tr, [
    { text: 'Card ZHUKOVA IULIIA', found: ['fio'], gone: ['zhukova', 'iuliia'] },
    { text: 'Card ZHUKOVA YULIYA', found: ['fio'], gone: ['zhukova', 'yuliya'] },
    { text: 'Перевод Жуковой Ю.Х. на вклад', transfer: true, found: ['fio'], gone: ['Жуков', 'Ю.Х.'] },
  ]);
  // «е» и «ё» в токенах владельца взаимозаменяемы; двойная фамилия — обе части
  const yo = createRedactor();
  yo.learn(['Держатель карты: Семёнов Пётр Ильич']);
  runAll(yo, [
    { text: 'Перевод Семенову П.И.', transfer: true, found: ['fio'], gone: ['Семенов'] },
    { text: 'Оплата СЕМЁНОВ ПЁТР', found: ['fio'], gone: ['семенов', 'семёнов'] },
  ]);
  const dbl = createRedactor();
  dbl.learn(['Владелец счёта: Белова-Сафина Елена Руслановна']);
  runAll(dbl, [
    { text: 'Перевод Белова-Сафина Е.Р. со своего счёта', transfer: true, found: ['fio'], gone: ['Белова', 'Сафин'] },
    { text: 'Оплата САФИНОЙ Е.Р. курсы', found: ['fio'], gone: ['сафин'] },
  ]);
});

test('5.2 Перевод с ФИО владельца — перевод между своими счетами', async () => {
  const text = ['Клиент: Зорина Вера Тихоновна', 'Дата;Описание;Сумма',
    '01.09.2026;Перевод от ЗОРИНОЙ ВЕРЫ ТИХОНОВНЫ;5 000,00', '02.09.2026;Перевод Зориной В.Т. на вклад;-3 000,00', '03.09.2026;Перевод В.Т. Зориной;-1 000,00'].join('\n');
  const r = await importStatement({ text }, { today: '2026-09-10' });
  assert.equal(r.ok, true);
  for (const op of r.operations) {
    assert.equal(op.counterparty, LABELS.own);
    assert.equal(op.ownTransfer, true);
  }
  assert.deepEqual(r.redaction.removed, [{ type: 'fio', count: 4 }]);
});

test('5.3 Имена людей: шесть сильных форм с заглавной и ЗАГЛАВНЫМИ, двойные фамилии, падежи, «ё»', () => {
  const red = createRedactor();
  runAll(red, [
    // 1. Фамилия Имя Отчество (и двойная фамилия)
    { text: 'Оплата Кузнецов Пётр Ильич', found: ['person_name'], gone: ['Кузнецов', 'Пётр', 'Ильич'], out: 'Оплата' },
    { text: 'Оплата Белова-Сафина Елена Руслановна', found: ['person_name'], gone: ['Белова', 'Сафина', 'Руслановна'] },
    { text: 'Оплата Римский-Корсаков Николай Андреевич', found: ['person_name'], gone: ['Римский', 'Корсаков'] },
    { text: 'Оплата Кузнецову Петру Ильичу', found: ['person_name'], gone: ['Кузнецов', 'Ильич'] },
    { text: 'Оплата Семёнов Пётр Кузьмич', found: ['person_name'], gone: ['Семёнов', 'Кузьмич'] },
    // 2. Имя Отчество Фамилия — в том числе сразу после служебного слова
    { text: 'Оплата Пётр Ильич Кузнецов', found: ['person_name'], gone: ['Кузнецов', 'Ильич'], out: 'Оплата' },
    { text: 'Оплата Ивана Петровича Сидорова', found: ['person_name'], gone: ['Сидоров', 'Петрович'], out: 'Оплата' },
    { text: 'Оплата Ольге Ильиничне Кравец', found: ['person_name'], gone: ['Кравец', 'Ильиничн'], out: 'Оплата' },
    // 3. ФАМИЛИЯ ИМЯ ОТЧЕСТВО и ИМЯ ОТЧЕСТВО ФАМИЛИЯ
    { text: 'Оплата ГРОМОВ ИГОРЬ АНДРЕЕВИЧ', found: ['person_name'], gone: ['громов', 'андреевич'] },
    { text: 'ОПЛАТА ИГОРЬ АНДРЕЕВИЧ ГРОМОВ', found: ['person_name'], gone: ['громов', 'андреевич'], out: 'ОПЛАТА' },
    { text: 'Оплата БЕЛОВА-САФИНА ЕЛЕНА РУСЛАНОВНА', found: ['person_name'], gone: ['белова', 'сафина'] },
    // 4. Имя Отчество (с буквой фамилии)
    { text: 'Оплата Дарья Олеговна М.', found: ['person_name'], gone: ['Дарья', 'Олеговн', 'М.'], out: 'Оплата' },
    { text: 'Оплата ДАРЬЯ ОЛЕГОВНА М.', found: ['person_name'], gone: ['дарья', 'олеговн'] },
    { text: 'Оплата Игорю Андреевичу', found: ['person_name'], gone: ['Андреевич'] },
    // 5. Фамилия И. О. — с точками и без, с пробелом и без, заглавными
    { text: 'Оплата Петрова А.С. репетитор', found: ['person_name'], gone: ['Петрова', 'А.С.'], keep: ['репетитор'] },
    { text: 'Оплата Петрова А. С. репетитор', found: ['person_name'], gone: ['Петрова'], keep: ['репетитор'] },
    { text: 'Оплата ПЕТРОВА А.С. репетитор', found: ['person_name'], gone: ['петрова'], keep: ['репетитор'] },
    { text: 'Оплата ИВАНОВ И И репетитор', found: ['person_name'], gone: ['иванов'], keep: ['репетитор'] },
    { text: 'Оплата Белова-Сафина Е.Р. курсы', found: ['person_name'], gone: ['Белова', 'Сафина'], keep: ['курсы'] },
    // 6. И. О. Фамилия
    { text: 'Оплата П. И. Кузнецова', found: ['person_name'], gone: ['Кузнецов'], out: 'Оплата' },
    { text: 'Оплата А.С. ПЕТРОВА репетитор', found: ['person_name'], gone: ['петрова'], keep: ['репетитор'] },
    { text: 'Оплата Е.Р. Белова-Сафина', found: ['person_name'], gone: ['Белова', 'Сафина'] },
    // одна буква имени: фамилия по окончанию
    { text: 'Покупка Иванов И. репетитор', found: ['person_name'], gone: ['Иванов'], keep: ['репетитор'] },
    { text: 'Оплата П. Кузнецов курсы', found: ['person_name'], gone: ['Кузнецов'], keep: ['курсы'] },
    // имя в кавычках: пустые кавычки после удаления не остаются
    { text: 'Покупка. Магазин «Иван Иванович»', found: ['person_name'], gone: ['Иван'], out: 'Покупка. Магазин' },
    { text: 'Оплата "Пётр Ильич Кузнецов" курсы', found: ['person_name'], gone: ['Кузнецов', 'Ильич'], out: 'Оплата курсы' },
  ]);
});

test('5.3 Отчество по окончаниям -ович, -евич, -ич, -ьич, -овна, -евна, -ична, -инична и падежным формам', () => {
  const red = createRedactor();
  const pats = ['Петрович', 'Петровича', 'Петровичу', 'Петровичем', 'Сергеевич', 'Ильич', 'Ильичу', 'Кузьмич', 'Петровна', 'Петровны', 'Петровне',
    'Олеговной', 'Сергеевна', 'Никитична', 'Ильинична', 'Ильиничне', 'Фоминичной'];
  for (const p of pats) expectRedaction(red, { text: `Оплата Анне ${p} курсы`, found: ['person_name'], gone: [p], keep: ['курсы'] }, p);
});

test('5.3 Фамилии, похожие на служебные слова, остаются именами: Юрьева, Быстрова, Карташова, Вашкевич, Банникова', () => {
  const red = createRedactor();
  runAll(red, [
    { text: 'Оплата Юрьева А.С. репетитор', found: ['person_name'], gone: ['Юрьев'], keep: ['репетитор'] },
    { text: 'Оплата Быстрова А.С. репетитор', found: ['person_name'], gone: ['Быстров'], keep: ['репетитор'] },
    { text: 'Оплата Карташова А.С. репетитор', found: ['person_name'], gone: ['Карташов'], keep: ['репетитор'] },
    { text: 'Оплата Вашкевич А.С. репетитор', found: ['person_name'], gone: ['Вашкевич'], keep: ['репетитор'] },
    { text: 'Оплата Банникова А.С. репетитор', found: ['person_name'], gone: ['Банников'], keep: ['репетитор'] },
    { text: 'Отправитель ЮРЬЕВА А.С.', transfer: true, found: ['person_name'], gone: ['юрьев'] },
    { text: 'Получатель: Юрьева Анна Сергеевна', transfer: true, found: ['person_name'], gone: ['Юрьев', 'Сергеевн'] },
    { text: 'Перевод от Быстровой', transfer: true, found: ['person_name'], gone: ['Быстров'] },
  ]);
});

test('5.3 Переводы: подпись без имени, слабые формы — одно место в отчёте; организации — по названию', async () => {
  const red = createRedactor();
  for (const [text, found] of [['СБП Анна С.', ['person_name']], ['Перевод клиенту Маргарита Л.', ['person_name']], ['Перевод от Анны', ['person_name']],
    ['Перевод Карташовой', ['person_name']], ['Перевод по номеру телефона', []], ['Перевод физ. лицу', []], ['Перевод между своими счетами', []]]) {
    const r = red.redact(text, { mode: 'description', transfer: true });
    assert.deepEqual(r.found, found, text);
  }
  const rows = [
    ['СБП Анна С.', '300,00', LABELS.p2pIn, 'transfer'],
    ['Перевод от Анны', '450,00', LABELS.p2pIn, 'transfer'],
    ['Перевод клиенту Маргарита Л.', '-200,00', LABELS.p2pOut, 'transfer'],
    ['Перевод от JOHN SMITH', '150,00', LABELS.p2pIn, 'transfer'],
    ['Перевод по номеру телефона +7 916 555-12-34', '-700,00', LABELS.p2pOut, 'transfer'],
    ['Зачисление перевода от ООО «Студия Пиксель» по договору ГПХ № 1400000123', '13 500,00', 'ООО «Студия Пиксель»', 'income'],
    ['Перевод от АО "Северный порт" заработная плата', '41 000,00', 'АО «Северный порт»', 'income'],
    ['Перевод в ТСЖ «Наш дом» за сентябрь', '-3 200,00', 'ТСЖ «Наш дом»', 'payment'],
  ];
  const text = ['Дата;Описание;Сумма', ...rows.map(([d, a], i) => `${String(i + 1).padStart(2, '0')}.09.2026;${d};${a}`)].join('\n');
  const r = await importStatement({ text }, { today: '2026-09-30' });
  assert.equal(r.ok, true);
  rows.forEach(([d, , cp, type], i) => {
    assert.equal(r.operations[i].counterparty, cp, d);
    assert.equal(r.operations[i].type, type, d);
  });
  assert.ok(!/Анн|Маргарит|JOHN|SMITH|555/i.test(JSON.stringify(r)));
});

test('5.3 Индивидуальный предприниматель — человек: имя удаляется, «ИП» и слова о товаре остаются', () => {
  const red = createRedactor();
  runAll(red, [
    { text: 'Оплата ИП Петрова А.С. Цветы', found: ['person_name'], gone: ['Петрова', 'А.С.'], keep: ['ИП Цветы'] },
    { text: 'Оплата ИП Иванов И И', found: ['person_name'], gone: ['Иванов'], keep: ['ИП'] },
    { text: 'Оплата ИП Ковальчук Цветы', found: ['person_name'], gone: ['Ковальчук'], keep: ['ИП Цветы'] },
    { text: 'Оплата ИП Юрьев Ремонт обуви', found: ['person_name'], gone: ['Юрьев'], keep: ['ИП Ремонт обуви'] },
    { text: 'Оплата. ИП Сорокин Андрей Викторович, ремонт обуви', found: ['person_name'], gone: ['Сорокин', 'Викторович'], keep: ['ремонт обуви'] },
    { text: 'Индивидуальный предприниматель ЗАЙЦЕВА О.В. Пекарня', found: ['person_name'], gone: ['зайцева'], keep: ['Пекарня'] },
    { text: 'Оплата ИП Цветы', found: [], out: 'Оплата ИП Цветы' },
  ]);
});

/** CSV-выписка: строки [дата, описание, сумма] под шапкой (head — строки над таблицей, например ФИО владельца). */
const statementCsv = (rows, head = []) => ['Выписка по счёту ••4410', ...head, 'Период: 01.07.2026 - 30.09.2026', 'Дата;Описание;Сумма',
  ...rows.map(([d, desc, a]) => `${d};${desc};${a}`)].join('\n');
const counterparties = (r) => r.operations.map((op) => op.counterparty).join(' | ');
const countOf = (r, type) => (r.redaction.removed.find((x) => x.type === type) || { count: 0 }).count;

test('5.3 Сообщение отправителя в переводе: кавычки и «сообщение:» не сохраняются, имя удаляется, категория — по белому списку слов', async () => {
  // сообщение отделяется от описания; кавычки после правовой формы — название организации, а не сообщение
  assert.deepEqual(splitTransferMessage('Перевод «подарок» Смирновой Анне'), { body: 'Перевод Смирновой Анне', message: 'подарок' });
  assert.deepEqual(splitTransferMessage('Перевод «аренда» Кузнецову Петру'), { body: 'Перевод Кузнецову Петру', message: 'аренда' });
  assert.equal(splitTransferMessage('Перевод Смирновой Анне, сообщение "С днём рождения"').body, 'Перевод Смирновой Анне');
  assert.equal(splitTransferMessage('Перевод СБП Петрову Олегу. Сообщение: за квартиру').body, 'Перевод СБП Петрову Олегу');
  assert.deepEqual(splitTransferMessage('Перевод в ООО «Ромашка»'), { body: 'Перевод в ООО «Ромашка»', message: '' });
  assert.equal(messageHint('аренда'), 'аренда жилья');
  assert.equal(messageHint('за квартиру'), 'аренда жилья');
  assert.equal(messageHint('на уроки'), 'обучение');
  assert.equal(messageHint('за наём'), 'аренда жилья');
  assert.equal(messageHint('детский сад'), 'обучение');
  for (const m of ['подарок', 'долг', 'за билеты', 'С днём рождения', 'вернул, спасибо']) assert.equal(messageHint(m), '', m);
  // примеры из проверки: имя и сообщение исчезают, подпись нейтральная, каждое имя — место person_name в отчёте
  const rows = [
    ['03.07.2026', 'Перевод «подарок» Смирновой Анне', '-1000,00', LABELS.p2pOut, 'transfers'],
    ['04.07.2026', 'Перевод по номеру телефона Смирнов Андрей «долг»', '-1500,00', LABELS.p2pOut, 'transfers'],
    ['05.07.2026', 'Входящий перевод Смирнов Андрей «за билеты»', '2500,00', LABELS.p2pIn, 'income'],
    ['06.07.2026', 'Перевод Смирновой Анне, сообщение "С днём рождения"', '-700,00', LABELS.p2pOut, 'transfers'],
    ['07.07.2026', 'Перевод «аренда» Кузнецову Петру', '-30000,00', LABELS.p2pOut, 'utilities'],
    ['07.08.2026', 'Перевод «аренда» Кузнецову Петру', '-30000,00', LABELS.p2pOut, 'utilities'],
    ['07.09.2026', 'Перевод «аренда» Кузнецову Петру', '-30000,00', LABELS.p2pOut, 'utilities'],
    ['10.07.2026', 'Перевод «на уроки» Ивановой Ольге', '-2400,00', LABELS.p2pOut, 'education'],
    ['11.07.2026', 'Перевод СБП Петрову Олегу. Сообщение: за квартиру', '-25000,00', LABELS.p2pOut, 'utilities'],
    ['12.07.2026', 'Перевод в ООО «Ромашка» по счёту', '-4500,00', 'ООО «Ромашка»', 'other'],
    ['13.07.2026', 'Перевод ТСЖ «Наш дом»', '-3200,00', 'ТСЖ «Наш дом»', 'utilities'],
    ['14.07.2026', 'Оплата по QR СБП «Кофейня Ветка»', '-350,00', '«Кофейня Ветка»', 'cafe'],
  ];
  const r = await importStatement({ text: statementCsv(rows.map(([d, desc, a]) => [d, desc, a])) }, { today: '2026-09-30' });
  assert.equal(r.ok, true);
  const byDate = new Map(r.operations.map((op) => [op.date, op]));
  for (const [d, desc, , cp, cat] of rows) {
    const iso = d.split('.').reverse().join('-');
    assert.equal(byDate.get(iso).counterparty, cp, desc);
    assert.equal(byDate.get(iso).category, cat, desc);
    if (cp === LABELS.p2pOut || cp === LABELS.p2pIn) assert.equal(byDate.get(iso).type, 'transfer', desc);
  }
  assert.equal(byDate.get('2026-07-14').type, 'card', 'оплата по QR-коду — покупка, а не перевод');
  // ежемесячная аренда — регулярный перевод без имени получателя и без текста сообщения
  const rent = r.recurring.find((c) => c.amount === -30000);
  assert.ok(rent, 'нет регулярного перевода за аренду');
  assert.equal(rent.title, 'Регулярный перевод физлицу');
  assert.equal(rent.category, 'utilities');
  assert.equal(countOf(r, 'person_name'), 9, JSON.stringify(r.redaction));
  assert.ok(!/смирн|кузнецов|петру|анне|андрей|ивановой|ольге|петрову|олегу|подар|долг|билет|рожден|аренд|урок|квартир/i.test(JSON.stringify(r)), counterparties(r));
});

test('5.3 Имя без отчества: «Имя Фамилия» и «Фамилия Имя» в любом падеже — имя человека; одно имя и имя в кавычках у магазина остаются', async () => {
  assert.ok(FIRST_NAME_COUNT >= 300, `имён в словаре ${FIRST_NAME_COUNT}`);
  for (const w of ['Анне', 'Анну', 'Петру', 'Ольгой', 'АННА', 'Алёна', 'Алене', 'Льва', 'Марии', 'Игоря', 'Любовью', 'Маше']) assert.ok(isFirstName(w), w);
  for (const w of ['Август', 'Лада', 'Спартак', 'Пекарня', 'Смирнова', 'Оплата']) assert.ok(!isFirstName(w), w);
  const red = createRedactor();
  runAll(red, [
    { text: 'Оплата репетитору Анне Смирновой', found: ['person_name'], gone: ['Анне', 'Смирнов'], out: 'Оплата репетитору' },
    { text: 'Оплата Смирнова Анна репетитор', found: ['person_name'], gone: ['Анна', 'Смирнов'], out: 'Оплата репетитор' },
    { text: 'Оплата услуг няни Смирновой Анне', found: ['person_name'], gone: ['Анне', 'Смирнов'], out: 'Оплата услуг няни' },
    { text: 'Оплата мастеру Ольге Котовой маникюр', found: ['person_name'], gone: ['Ольге', 'Котов'], out: 'Оплата мастеру маникюр' },
    { text: 'Оплата СМИРНОВА АННА репетитор', found: ['person_name'], gone: ['анна', 'смирнов'], out: 'Оплата репетитор' },
    { text: 'Оплата Анне С. за уроки', found: ['person_name'], gone: ['Анне'], out: 'Оплата за уроки' },
    { text: 'Пекарня Анна', found: [], out: 'Пекарня Анна' },
    { text: 'Кафе «Мария»', found: [], out: 'Кафе «Мария»' },
    // пара «имя + фамилия» занимает кавычки целиком — это имя человека и внутри кавычек (форма 7, с 25.11.2026)
    { text: 'Салон «Анна Петрова»', found: ['person_name'], gone: ['Анна', 'Петров'], out: 'Салон' },
    { text: 'Кафе «Анна Пицца»', found: [], out: 'Кафе «Анна Пицца»' },
    { text: 'Ресторан «Пётр Первый»', found: [], out: 'Ресторан «Пётр Первый»' },
    { text: 'Кофейня «Вера и Надежда»', found: [], out: 'Кофейня «Вера и Надежда»' },
  ]);
  // три месяца оплаты репетитору: регулярный платёж «репетитору», категория «Образование», имени нет нигде
  const r = await importStatement({ text: statementCsv(['08.07.2026', '08.08.2026', '08.09.2026'].map((d) => [d, 'Оплата репетитору Анне Смирновой', '-2000,00'])) },
    { today: '2026-09-30' });
  assert.equal(r.ok, true);
  for (const op of r.operations) {
    assert.equal(op.counterparty, 'репетитору');
    assert.equal(op.category, 'education');
  }
  assert.deepEqual(r.recurring.map((c) => [c.title, c.category, c.occurrences]), [['репетитору', 'education', 3]]);
  assert.deepEqual(r.redaction.removed, [{ type: 'person_name', count: 3 }]);
  assert.ok(!/анн|смирнов/i.test(JSON.stringify(r)));
});

test('5.2 ФИО владельца в нестандартной шапке: «Имя Отчество Фамилия» с двойной фамилией, латиница, «ё», только инициалы', async () => {
  // обратная транслитерация по схемам загранпаспорта: ia/ya, iu/yu, yo/e
  assert.ok(latinToCyrillic('MARIIA').includes('мария'));
  assert.ok(latinToCyrillic('ALYONA').includes('алёна'));
  assert.ok(latinToCyrillic('KOROLYOVA').includes('королёва'));
  assert.ok(latinToCyrillic('IULIIA').includes('юлия'));
  const run = (head, list) => importStatement({ text: ['Выписка по счёту ••4410', head, 'Период: 01.09.2026 - 30.09.2026', 'Дата;Описание;Сумма',
    ...list.map(([d, a], i) => `${String(i + 1).padStart(2, '0')}.09.2026;${d};${a}`)].join('\n') }, { today: '2026-09-30' });
  const rows = [
    ['Перевод от Ивановой-Петровой Марии', '1500,00'],
    ['Мария Иванова абонемент', '-140,00'],
    ['Петрова курсы', '-110,00'],
    ['Оплата PETROVA', '-120,00'],
    ['Перевод за Иванову-Петрову Марию', '-130,00'],
    ['Перевод Ивановой Анне', '-185,00'],
  ];
  for (const head of ['Владелец счёта: Мария Сергеевна Иванова-Петрова', 'Cardholder: MARIIA IVANOVA-PETROVA', 'Клиент: Иванова-Петрова М.С.',
    'Клиент: М.С. Иванова-Петрова']) {
    const r = await run(head, rows);
    assert.equal(r.ok, true, head);
    const [toSelf, gym, courses, latin, forSelf, relative] = r.operations;
    // перевод себе — «между своими счетами» с отметкой ownTransfer: прогноз не считает его доходом
    assert.equal(toSelf.counterparty, LABELS.own, head);
    assert.equal(toSelf.ownTransfer, true, head);
    assert.equal(forSelf.ownTransfer, true, head);
    assert.equal(gym.counterparty, 'абонемент', head);
    assert.equal(courses.counterparty, 'курсы', head);
    assert.equal(latin.counterparty, LABELS.pay, head);
    // однофамилица с другим именем — другой человек: перевод физлицу, а не себе
    assert.equal(relative.counterparty, LABELS.p2pOut, head);
    assert.equal(relative.ownTransfer, undefined, head);
    assert.ok(!/иванов|петров|мари|анн|ivanov|petrov|mari/i.test(counterparties(r)), `${head}: ${counterparties(r)}`);
  }
  const yoRows = [['Оплата KOROLYOVA ALYONA', '-150,00'], ['Оплата KOROLEVA ALENA', '-160,00'], ['Перевод от Королёвой Алёны', '1700,00'],
    ['Перевод Королевой А.С.', '-170,00'], ['Перевод Королёвой Ольге', '-187,00']];
  for (const head of ['Клиент: Королёва Алёна Семёновна', 'Cardholder: ALYONA KOROLYOVA']) {
    const r = await run(head, yoRows);
    assert.deepEqual(r.operations.map((op) => op.counterparty), [LABELS.pay, LABELS.pay, LABELS.own, LABELS.own, LABELS.p2pOut], head);
    assert.ok(!/корол|алён|ален|ольг|koroly|korolev|alyon|alen/i.test(counterparties(r)), `${head}: ${counterparties(r)}`);
  }
});

test('5.6 Адрес в коротком формате: «Примерная ул., 7-15», «ул Примерная 7 кв 15», «пр-т Мира, 12-34»; слово о товаре перед улицей остаётся', async () => {
  const red = createRedactor();
  runAll(red, [
    { text: 'Оплата ЖКУ Примерная ул., 7-15', found: ['address'], gone: ['Примерная', '7-15'], out: 'Оплата ЖКУ' },
    { text: 'Оплата ЖКУ ул Примерная 7 кв 15', found: ['address'], gone: ['Примерная', 'кв 15'], out: 'Оплата ЖКУ' },
    { text: 'Квартплата Примерная ул. 7/15', found: ['address'], gone: ['Примерная', '7/15'], out: 'Квартплата' },
    { text: 'Оплата ЖКУ пр-т Мира, 12-34', found: ['address'], gone: ['Мира', '12-34'], out: 'Оплата ЖКУ' },
    { text: 'Оплата ЖКУ, Садовая ул., д.7, кв 15', found: ['address'], gone: ['Садовая', 'кв 15'], keep: ['Оплата ЖКУ'] },
    { text: 'Большая Садовая ул., 10-5', found: ['address'], gone: ['Садовая', '10-5'] },
    // адрес магазина без квартиры — шум: удаляется без счёта; сумма с разрядами — не номер дома
    { text: 'Аптека Ленинский пр-т, 12', found: [], out: 'Аптека' },
    { text: 'Магазин «Ромашка», ул. Мира, 12/3', found: [], gone: ['Мира', '12/3'], keep: ['Магазин «Ромашка»'] },
    { text: 'Магазин ул. Мира 1 200,00', found: [], keep: ['1 200,00'] },
  ]);
  const r = await importStatement({ text: statementCsv([['11.07.2026', 'Оплата ЖКУ Примерная ул., 7-15', '-5300,00'], ['12.07.2026', 'Квартплата Примерная ул. 7/15', '-5400,00'],
    ['13.07.2026', 'Оплата ЖКУ ул. Примерная, д. 7, кв. 15', '-5500,00']]) }, { today: '2026-09-30' });
  assert.deepEqual(r.operations.map((op) => [op.counterparty, op.type, op.category]), [['ЖКУ', 'payment', 'utilities'], ['Квартплата', 'payment', 'utilities'],
    ['ЖКУ', 'payment', 'utilities']]);
  assert.deepEqual(r.redaction.removed, [{ type: 'address', count: 3 }]);
  assert.ok(!/примерн|7-15|7\/15/i.test(JSON.stringify(r)));
});

test('5.3, 5.10 ИП без имени и e-mail словами: «ИП Ким Л.», «ИП Анна (уроки)», (at), [at], «собака»; оплата ИП по QR — покупка', async () => {
  const red = createRedactor();
  runAll(red, [
    { text: 'Оплата ИП Ким Л.', found: ['person_name'], gone: ['Ким'], out: 'Оплата ИП' },
    { text: 'Оплата ИП Анна (уроки)', found: ['person_name'], gone: ['Анна'], out: 'Оплата ИП (уроки)' },
    { text: 'Оплата ИП Котов (Вася)', found: ['person_name'], gone: ['Котов', 'Вася'], out: 'Оплата ИП' },
    { text: 'Оплата ИП Котов (ремонт обуви)', found: ['person_name'], gone: ['Котов'], out: 'Оплата ИП (ремонт обуви)' },
    { text: 'Оплата по QR СБП ИП Кузнецов Пётр Иванович', found: ['person_name'], gone: ['Кузнецов', 'Иванович'], out: 'Оплата по QR СБП ИП' },
    { text: 'Чек на ivan.petrov(at)example.org', found: ['email'], gone: ['ivan.petrov', 'example'] },
    { text: 'Чек ivan [at] example [dot] org', found: ['email'], gone: ['ivan', 'example'], out: 'Чек' },
    { text: 'Чек ivan собака example точка ru', found: ['email'], gone: ['ivan', 'example'], out: 'Чек' },
    { text: 'Чек IVAN(AT)EXAMPLE(DOT)ORG', found: ['email'], gone: ['ivan', 'example'], out: 'Чек' },
    { text: 'SHOP AT MARKET.COM', found: [], out: 'SHOP AT MARKET.COM' },
  ]);
  // оплата ИП остаётся оплатой: тип покупки, категория по MCC, а без MCC — по описанию; в подписи — «ИП» без имени
  const text = ['Выписка по счёту ••4410', 'Период: 01.09.2026 - 30.09.2026', 'Дата;Описание;MCC;Сумма', '01.09.2026;Оплата по QR СБП ИП Кузнецов Пётр Иванович;5812;-930,00',
    '02.09.2026;Оплата по QR СБП ИП Кузнецов Пётр Иванович;;-940,00', '03.09.2026;Оплата ИП Анна (уроки);;-900,00', '04.09.2026;Оплата ИП Ким Л.;5411;-800,00'].join('\n');
  const r = await importStatement({ text }, { today: '2026-09-30' });
  assert.deepEqual(r.operations.map((op) => [op.counterparty, op.type, op.category]), [['ИП', 'card', 'cafe'], ['ИП', 'card', 'other'], ['ИП (уроки)', 'card', 'education'],
    ['ИП', 'card', 'groceries']]);
  assert.equal(countOf(r, 'person_name'), 4);
  assert.ok(!/кузнецов|иванович|анна|ким л/i.test(JSON.stringify(r)));
});

test('5.3 Латиница: ИП латиницей → «ИП», ФИО с отчеством латиницей (D-1), пара «имя + фамилия» латиницей, «SBP Perevod» — перевод', async () => {
  const red = createRedactor();
  runAll(red, [
    // восемь строк из проверки 26.11.2026 и формы того же правила
    { text: 'Оплата товаров и услуг. IP SMIRNOVA A.S. MOSCOW RUS', found: ['person_name'], gone: ['SMIRNOVA', 'MOSCOW'], out: 'Оплата товаров и услуг. ИП' },
    { text: 'Оплата товаров и услуг. IP SMIRNOVA A.A. MOSKVA RUS', found: ['person_name'], gone: ['SMIRNOVA', 'MOSKVA'], out: 'Оплата товаров и услуг. ИП' },
    { text: 'Покупка. IP KUZNETSOV PETR IVANOVICH', found: ['person_name'], gone: ['KUZNETSOV', 'IVANOVICH'], out: 'Покупка. ИП' },
    { text: 'Покупка. IP IVANOV IVAN IVANOVICH', found: ['person_name'], gone: ['IVANOV'], out: 'Покупка. ИП' },
    { text: 'Оплата. IP Smirnova Anna', found: ['person_name'], gone: ['Smirnova', 'Anna'], out: 'Оплата. ИП' },
    { text: 'Оплата INDIVIDUALNYY PREDPRINIMATEL IVANOV', found: ['person_name'], gone: ['IVANOV', 'PREDPRINIMATEL'], out: 'Оплата ИП' },
    { text: 'Оплата IP KIM L.', found: ['person_name'], gone: ['KIM'], out: 'Оплата ИП' },
    { text: 'I.P. SIDOROV', found: ['person_name'], gone: ['SIDOROV'], out: 'ИП' },
    { text: 'IE PETROVA O.', found: ['person_name'], gone: ['PETROVA'], out: 'ИП' },
    // отчество латиницей — достаточный признак: -OVICH, -EVICH, -OVNA, -EVNA, -INICHNA; -ICH — только после имени из словаря
    { text: 'Оплата SMIRNOVA ANNA SERGEEVNA маникюр', found: ['person_name'], gone: ['SMIRNOVA', 'SERGEEVNA'], out: 'Оплата маникюр' },
    { text: 'Оплата Smirnova Anna Sergeevna', found: ['person_name'], gone: ['Smirnova'], out: 'Оплата' },
    { text: 'Оплата KUZMINA OLGA ILINICHNA', found: ['person_name'], gone: ['KUZMINA', 'ILINICHNA'], out: 'Оплата' },
    { text: 'Оплата PETR ILICH', found: ['person_name'], gone: ['PETR', 'ILICH'], out: 'Оплата' },
    // имя из словаря (обе схемы транслитерации) рядом с фамилией, короткой фамилией или инициалом — в любом порядке
    { text: 'Оплата Sidorov Petr', found: ['person_name'], gone: ['Sidorov', 'Petr'], out: 'Оплата' },
    { text: 'Оплата ANNA KIM', found: ['person_name'], gone: ['ANNA', 'KIM'], out: 'Оплата' },
    { text: 'Оплата ANNA S.', found: ['person_name'], gone: ['ANNA'], out: 'Оплата' },
    { text: 'SBP Perevod IVANOV IVAN', transfer: true, found: ['person_name'], gone: ['IVANOV'], out: 'SBP Perevod' },
    // точность: латинские названия магазинов остаются
    ...['SANDWICH BAR', 'PETROVICH STROY', 'COFFEE S.A.', 'IVAN TEA', 'ANNA MARKET', 'BURGER KING', 'KFC MOSCOW RUS', 'LEON GRILL', 'MIRA CAFE']
      .map((text) => ({ text, found: [], out: text })),
  ]);
  // в выписке: подпись «ИП», категория по MCC, перевод ИП — оплата, «SBP Perevod» — перевод физлицу; регулярный платёж — без имени
  const text = ['Выписка по счёту ••4410', 'Период: 01.07.2026 - 30.09.2026', 'Дата;Описание;MCC;Сумма',
    ...['05.07.2026', '05.08.2026', '05.09.2026'].map((d) => `${d};Оплата товаров и услуг. IP SMIRNOVA A.S. MOSCOW RUS;7230;-1500,00`),
    '06.09.2026;Покупка. IP KUZNETSOV PETR IVANOVICH;5814;-310,00', '07.09.2026;SBP Perevod IVANOV IVAN;;-2000,00', '08.09.2026;Perevod IP Smirnova Anna;;-900,00',
    '09.09.2026;Оплата SMIRNOVA ANNA SERGEEVNA маникюр;;-2100,00'].join('\n');
  const r = await importStatement({ text }, { today: '2026-09-30' });
  assert.deepEqual(r.operations.map((op) => [op.counterparty, op.type, op.category]), [['ИП', 'card', 'health'], ['ИП', 'card', 'health'], ['ИП', 'card', 'health'],
    ['ИП', 'card', 'cafe'], [LABELS.p2pOut, 'transfer', 'transfers'], ['ИП', 'payment', 'other'], ['маникюр', 'card', 'health']]);
  assert.equal(countOf(r, 'person_name'), 7);
  assert.ok(!/smirnov|kuznetsov|ivanov|sergeevna|moscow|anna/i.test(JSON.stringify(r)), counterparties(r));
});

test('5.3 Латиница при известном владельце: его отчество или имя внутри чужого имени — место целиком, «IP» → «ИП», перевод — физлицу', async () => {
  // отложенный набор 28.11.2026: «IP NOSKOV MATVEY DENISOVICH» при владельце «Шилов Прохор Денисович» давал подпись «IP»
  const red = createRedactor();
  red.learn(['Клиент: Шилов Савва Романович']);
  runAll(red, [
    { text: 'Покупка. IP ERSHOV PROKHOR ROMANOVICH', found: ['person_name'], gone: ['ERSHOV', 'PROKHOR', 'ROMANOVICH'], out: 'Покупка. ИП' },
    { text: 'Оплата товаров и услуг. IP NOSKOV M.R. KAZAN RUS', found: ['person_name'], gone: ['NOSKOV', 'KAZAN'], out: 'Оплата товаров и услуг. ИП' },
    { text: 'Оплата ERSHOV PROKHOR ROMANOVICH маникюр', found: ['person_name'], gone: ['ERSHOV', 'PROKHOR'], out: 'Оплата маникюр' },
    { text: 'Оплата PROKHOR ROMANOVICH маникюр', found: ['person_name'], gone: ['PROKHOR', 'ROMANOVICH'], out: 'Оплата маникюр' }, // раньше — «Оплата PROKHOR маникюр»
    // одно имя владельца латиницей — не владелец: фамилия рядом не остаётся (раньше «SBP Perevod ERSHOV»)
    { text: 'SBP Perevod ERSHOV SAVVA', transfer: true, found: ['person_name'], gone: ['ERSHOV', 'SAVVA'], out: 'SBP Perevod' },
    { text: 'SBP Perevod PROKHOR ROMANOVICH', transfer: true, found: ['person_name'], gone: ['PROKHOR', 'ROMANOVICH'], out: 'SBP Perevod' },
    { text: 'Перевод SHILOVA ANNA', transfer: true, found: ['person_name'], gone: ['SHILOVA', 'ANNA'], out: 'Перевод' },
    // сам владелец: фамилия с именем или инициалами — его место
    { text: 'SBP Perevod SHILOV SAVVA', transfer: true, found: ['fio'], gone: ['SHILOV', 'SAVVA'], out: 'SBP Perevod' },
    { text: 'Покупка. IP SHILOV SAVVA ROMANOVICH', found: ['fio'], gone: ['SHILOV'], out: 'Покупка. ИП' },
  ]);
  // в выписке: подпись «ИП» и перевод физлицу, а не «между своими счетами»
  const text = ['Клиент: Шилов Савва Романович', 'Выписка по счёту ••4410', 'Период: 01.09.2026 - 30.09.2026', 'Дата;Описание;Сумма',
    '05.09.2026;Покупка. IP ERSHOV PROKHOR ROMANOVICH;-663,38', '06.09.2026;SBP Perevod PROKHOR ROMANOVICH;-1000,00', '07.09.2026;SBP Perevod ERSHOV SAVVA;-1200,00'].join('\n');
  const r = await importStatement({ text }, { today: '2026-09-30' });
  assert.deepEqual(r.operations.map((op) => op.counterparty), ['ИП', LABELS.p2pOut, LABELS.p2pOut]);
  assert.ok(!/ershov|prokhor|romanovich|savva|shilov/i.test(JSON.stringify(r)), counterparties(r));
});

test('5.3 Слово о роли и пары без словарной фамилии: «репетитору Элеоноре Кац», «Няня Марта Белова», «Чингизу Айтматову»; роль остаётся', async () => {
  const red = createRedactor();
  runAll(red, [
    { text: 'Оплата репетитору Элеоноре Кац', found: ['person_name'], gone: ['Элеонор', 'Кац'], out: 'Оплата репетитору' },
    { text: 'Оплата. Репетитор Ким Зарина', found: ['person_name'], gone: ['Ким', 'Зарин'], out: 'Оплата. Репетитор' },
    { text: 'Оплата. Тренер: Цой Виктор', found: ['person_name'], gone: ['Цой', 'Виктор'], keep: ['Тренер'] },
    { text: 'Оплата. Няня Марта Белова', found: ['person_name'], gone: ['Марта', 'Белов'], out: 'Оплата. Няня' },
    { text: 'Оплата занятий Чингизу Айтматову', found: ['person_name'], gone: ['Чингиз', 'Айтматов'], out: 'Оплата занятий' },
    { text: 'Покупка. ИП ПЕТРОВ П.П.', found: ['person_name'], gone: ['ПЕТРОВ', 'П.П.'], out: 'Покупка. ИП' },
    { text: 'Оплата репетитору Анне Ким', found: ['person_name'], gone: ['Анне', 'Ким'], out: 'Оплата репетитору' },
    { text: 'Оплата репетитору Ольге Бондарь', found: ['person_name'], gone: ['Ольге', 'Бондарь'], out: 'Оплата репетитору' },
    { text: 'Оплата репетитору Ивану Цою', found: ['person_name'], gone: ['Ивану', 'Цою'], out: 'Оплата репетитору' },
    { text: 'Оплата мастеру Джамшуду Рахимову', found: ['person_name'], gone: ['Джамшуд', 'Рахимов'], out: 'Оплата мастеру' },
    { text: 'Оплата логопеду Аглае Смирновой', found: ['person_name'], gone: ['Аглае', 'Смирнов'], out: 'Оплата логопеду' },
    { text: 'Оплата репетитору Смирновой', found: ['person_name'], gone: ['Смирнов'], out: 'Оплата репетитору' },
    { text: 'ОПЛАТА РЕПЕТИТОРУ АННЕ КИМ', found: ['person_name'], gone: ['АННЕ', 'КИМ'], out: 'ОПЛАТА РЕПЕТИТОРУ' },
    { text: 'Учителю Марине Петровне', found: ['person_name'], gone: ['Марин', 'Петровн'], out: 'Учителю' },
    // пара занимает кавычки целиком (можно вместе со словом о роли) — имя и в кавычках
    { text: 'Оплата по QR СБП «Смирнова Анна»', found: ['person_name'], gone: ['Смирнов', 'Анна'], out: 'Оплата по QR СБП' },
    { text: 'Оплата по QR СБП «Репетитор Ким Зарина»', found: ['person_name'], gone: ['Ким', 'Зарин'], out: 'Оплата по QR СБП «Репетитор»' },
    // в оплате без MCC и правовой формы — имя из словаря рядом с любым словом с заглавной; слово о заведении перед парой — название
    { text: 'Оплата Ирина Мельник', looseNames: true, found: ['person_name'], gone: ['Ирина', 'Мельник'], out: 'Оплата' },
    { text: 'Оплата Мельник Ирина', looseNames: true, found: ['person_name'], gone: ['Ирина', 'Мельник'], out: 'Оплата' },
    { text: 'Кофейня Лев Толстой', looseNames: true, found: [], out: 'Кофейня Лев Толстой' },
    { text: 'Ресторан Пётр Великий', looseNames: true, found: [], out: 'Ресторан Пётр Великий' },
    // точность: слово о роли рядом с названием, а не с именем; названия заведений с именами
    ...['Мастер Пицца', 'Мастер Чистоты', 'Сиделка Плюс', 'Тренер Онлайн', 'Мастер-класс по рисованию', 'Кафе «Анна Пицца»', 'Пекарня Анна', 'Кофейня Лев Толстой',
      'Ресторан «Пётр Первый»', 'Глория Джинс', 'Вера Маркет'].map((text) => ({ text, found: [], out: text })),
  ]);
  // в выписке: подпись — слово о роли или «Оплата», регулярный платёж няне — «Няня», имени нет нигде
  const r = await importStatement({ text: statementCsv([
    ...['16.07.2026', '16.08.2026', '16.09.2026'].map((d) => [d, 'Оплата. Няня Марта Белова', '-5000,00']),
    ['17.09.2026', 'Оплата. Тренер: Цой Виктор', '-3000,00'], ['18.09.2026', 'Оплата Ирина Мельник', '-700,00'], ['19.09.2026', 'Кофейня Лев Толстой', '-350,00'],
    ['20.09.2026', 'Оплата репетитору Элеоноре Кац', '-2000,00']]) }, { today: '2026-09-30' });
  assert.deepEqual(r.operations.map((op) => op.counterparty), ['Няня', 'Няня', 'Няня', 'Тренер', 'Оплата', 'Кофейня Лев Толстой', 'репетитору']);
  assert.equal(r.operations[6].category, 'education');
  assert.deepEqual(r.recurring.map((c) => [c.title, c.occurrences]), [['Няня', 3]]);
  assert.equal(countOf(r, 'person_name'), 6);
  assert.ok(!/март|белов|цой|виктор|ирин|мельник|элеонор|кац/i.test(JSON.stringify(r)), counterparties(r));
  // колонки «Получатель» и «Комментарий»: комментарий — сообщение отправителя (только подсказка категории), имя получателя удалено
  const m = await importStatement({ text: ['Выписка по счёту ••4410', 'Период: 01.09.2026 - 30.09.2026', 'Дата;Описание;Получатель;Комментарий;Сумма',
    '05.09.2026;Оплата услуг;Ким Ирина;за уроки Пети;-1500,00', '07.09.2026;Перевод;Смирнова Анна;за аренду;-30000,00'].join('\n') }, { today: '2026-09-30' });
  assert.deepEqual(m.operations.map((op) => [op.counterparty, op.category]), [['Оплата', 'education'], [LABELS.p2pOut, 'utilities']]);
  assert.ok(!/ким|ирин|пет|урок|смирнов|аренд/i.test(JSON.stringify(m)), counterparties(m));
});

test('5.6 Адрес полными словами и редкие типы улиц: «улица, дом 7, квартира 15», «пр.», «проезд», «мкр.», «площадь», «по адресу»', async () => {
  const red = createRedactor();
  runAll(red, [
    { text: 'Оплата ЖКУ Примерная улица, дом 7, квартира 15', found: ['address'], gone: ['Примерная', 'квартира 15', 'дом 7'], out: 'Оплата ЖКУ' },
    { text: 'Оплата ЖКУ Примерный пр., 7-15', found: ['address'], gone: ['Примерный', '7-15'], out: 'Оплата ЖКУ' },
    { text: 'Домофон проезд Тихий 3-4', found: ['address'], gone: ['Тихий', '3-4'], out: 'Домофон' },
    { text: 'Оплата ЖКУ по адресу Примерная улица, дом 7, квартира 15', found: ['address'], gone: ['адрес', 'Примерная', 'квартира'], out: 'Оплата ЖКУ' },
    { text: 'Квартплата мкр. Солнечный, д. 5, кв. 12', found: ['address'], gone: ['Солнечный', 'кв. 12'], out: 'Квартплата' },
    { text: 'Квартплата микрорайон Северный 12-40', found: ['address'], gone: ['Северный', '12-40'], out: 'Квартплата' },
    { text: 'Капремонт площадь Победы, дом 3, корпус 2, квартира 45', found: ['address'], gone: ['Победы', 'корпус', 'квартира'], out: 'Капремонт' },
    { text: 'Оплата ЖКУ пр-д Лесной, 4, корп. 2, кв. 8', found: ['address'], gone: ['Лесной', 'корп', 'кв. 8'], out: 'Оплата ЖКУ' },
    { text: 'Оплата ЖКУ ул. Мира, д. 7, корп. 2', found: ['address'], gone: ['Мира', 'корп'], out: 'Оплата ЖКУ' },
    { text: 'Электроэнергия пл. Ленина, 3-17', found: ['address'], gone: ['Ленина', '3-17'], out: 'Электроэнергия' },
    // адрес магазина — шум без счёта; слова «проезд», «площадь» без номера дома — не адрес
    { text: 'Аптека пр. Ленина 12', found: [], out: 'Аптека' },
    ...['Оплата проездной', 'Проезд в метро', 'Пл. Победы', 'Площадь Ленина кафе', 'Дом книги'].map((text) => ({ text, found: [], out: text })),
  ]);
  // контрольный проход видит квартиру с номером в любом падеже, «дом N,» и корпус
  for (const s of ['ЖКУ квартира 15', 'ЖКУ квартиры 15', 'ЖКУ дом 7, кв', 'ЖКУ корп. 2', 'ЖКУ мкр 5']) assert.equal(red.leakType(s), 'address', s);
  for (const s of ['ЖКУ', 'Квартплата', 'Дом книги', 'Кофейня «Ветка»']) assert.equal(red.leakType(s), null, s);
  // три месяца оплаты ЖКУ: регулярный платёж «ЖКУ», категория «ЖКУ и связь», адреса нет ни в операциях, ни в регулярных
  const r = await importStatement({ text: statementCsv(['09.07.2026', '09.08.2026', '09.09.2026'].map((d) => [d, 'Оплата ЖКУ Примерная улица, дом 7, квартира 15', '-6000,00'])) },
    { today: '2026-09-30' });
  assert.deepEqual(r.operations.map((op) => [op.counterparty, op.type, op.category]), Array(3).fill(['ЖКУ', 'payment', 'utilities']));
  assert.deepEqual(r.recurring.map((c) => [c.title, c.category, c.occurrences]), [['ЖКУ', 'utilities', 3]]);
  assert.deepEqual(r.redaction.removed, [{ type: 'address', count: 3 }]);
  assert.ok(!/примерн|квартира|дом 7/i.test(JSON.stringify(r)));
});

test('6. Зарплата переводом: «зарплата», «аванс», «отпускные» — «Зарплата», а не «Перевод от физлица»; название в кавычках не хранится', async () => {
  const r = await importStatement({ text: statementCsv([
    ['05.09.2026', 'Зачисление перевода «Северный ветер» зарплата за октябрь', '50000,00'], ['20.09.2026', 'Входящий перевод «Северный ветер» аванс', '20000,00'],
    ['21.09.2026', 'Перевод от организации, сообщение: отпускные', '30000,00'], ['22.09.2026', 'Входящий перевод «подарок»', '1000,00'],
    ['23.09.2026', 'Перевод по СБП от Кузнецов Пётр Ильич', '1500,00']]) }, { today: '2026-09-30' });
  assert.deepEqual(r.operations.map((op) => [op.amount, op.counterparty, op.type]), [[50000, LABELS.salary, 'income'], [20000, LABELS.salary, 'income'],
    [30000, LABELS.salary, 'income'], [1000, LABELS.p2pIn, 'transfer'], [1500, LABELS.p2pIn, 'transfer']]);
  assert.ok(!/северн|ветер|подар|кузнецов/i.test(JSON.stringify(r)), counterparties(r));
});

test('10. Вторая таблица состязательных примеров правил маскирования — целиком, и родственник с двойной фамилией владельца', async () => {
  const owner = ['Клиент: Иванова-Петрова Мария Сергеевна'];
  const csv = (rows, head = owner) => statementCsv(rows.map(([d, desc, a]) => [d, desc, a]), head);
  // переводы с сообщением: сообщения нет в результате, имя удалено; аренда — регулярный перевод с категорией по слову «аренда»
  const t = await importStatement({ text: csv([['01.09.2026', 'Перевод «подарок» Смирновой Анне', '-1000,00'], ['02.09.2026', 'Перевод по номеру телефона Смирнов Андрей «долг»', '-1100,00'],
    ['03.09.2026', 'Входящий перевод Смирнов Андрей «за билеты»', '+1200,00'], ['04.09.2026', 'Перевод Смирновой Анне, сообщение "С днём рождения"', '-1300,00'],
    ...['10.07.2026', '10.08.2026', '10.09.2026'].map((d) => [d, 'Перевод «аренда» Кузнецову Петру', '-30000,00'])], []) }, { today: '2026-09-30' });
  assert.deepEqual(t.operations.slice(0, 4).map((op) => op.counterparty), [LABELS.p2pOut, LABELS.p2pOut, LABELS.p2pIn, LABELS.p2pOut]);
  const rent = t.recurring.find((c) => c.amount === -30000);
  assert.deepEqual([rent.title, rent.category], ['Регулярный перевод физлицу', 'utilities']);
  assert.ok(!/подар|долг|билет|рожден|аренд|смирнов|кузнецов|петру|анне|андрей/i.test(JSON.stringify(t)), counterparties(t));
  // перевод человеку с фамилией владельца — «Перевод физлицу»; в том числе с двойной фамилией и с чужим инициалом
  const rel = await importStatement({ text: csv([['01.09.2026', 'Перевод Ивановой Анне', '-500,00'], ['02.09.2026', 'Перевод Иванову-Петрову Олегу', '-600,00'],
    ['03.09.2026', 'Перевод Иванову-Петрову О.', '-700,00'], ['04.09.2026', 'Перевод от Иванова-Петрова Олега', '+800,00'], ['05.09.2026', 'Перевод Ивановой-Петровой Марии', '-900,00']]) },
  { today: '2026-09-30' });
  assert.deepEqual(rel.operations.map((op) => [op.counterparty, !!op.ownTransfer]), [[LABELS.p2pOut, false], [LABELS.p2pOut, false], [LABELS.p2pOut, false], [LABELS.p2pIn, false],
    [LABELS.own, true]]);
  const kor = await importStatement({ text: csv([['01.09.2026', 'Перевод Королёвой Ольге', '-500,00']], ['Клиент: Королёва Алёна Семёновна']) }, { today: '2026-09-30' });
  assert.equal(kor.operations[0].counterparty, LABELS.p2pOut);
  // оплаты людям без отчества и короткие адреса
  const pay = await importStatement({ text: csv([['01.09.2026', 'Оплата репетитору Анне Смирновой', '-2000,00'], ['02.09.2026', 'Оплата Смирнова Анна репетитор', '-2000,00'],
    ['03.09.2026', 'Оплата услуг няни Смирновой Анне', '-2000,00'], ['04.09.2026', 'Оплата ЖКУ Примерная ул., 7-15', '-5300,00'], ['05.09.2026', 'Квартплата Примерная ул. 7/15', '-5400,00'],
    ['06.09.2026', 'Аптека Ленинский пр-т, 12', '-300,00']], []) }, { today: '2026-09-30' });
  assert.deepEqual(pay.operations.map((op) => op.counterparty), ['репетитору', 'репетитор', 'услуг няни', 'ЖКУ', 'Квартплата', 'Аптека']);
  assert.deepEqual(pay.redaction.removed, [{ type: 'person_name', count: 3 }, { type: 'address', count: 2 }]);
  // выписка без таблицы: подвал «Исполнитель: …» не приклеен к последней операции
  const lines = await importFile(join(SAMPLES_DIR, 'layout-lines.pdf'), { today: '2026-10-11' });
  assert.equal(lines.operations[lines.operations.length - 1].counterparty, 'Аптека «Зелёный лист»');
  // ФИО владельца с двойной фамилией при разных шапках; «е» и «ё» взаимозаменяемы
  const ops = [['01.09.2026', 'Перевод от Ивановой-Петровой Марии', '+1000,00'], ['02.09.2026', 'Перевод за Иванову-Петрову Марию', '-1000,00'],
    ['03.09.2026', 'Мария Иванова абонемент', '-1500,00'], ['04.09.2026', 'Петрова курсы', '-1600,00'], ['05.09.2026', 'Оплата PETROVA', '-1700,00']];
  for (const head of ['Владелец счёта: Мария Сергеевна Иванова-Петрова', 'Cardholder: MARIIA IVANOVA-PETROVA', 'Клиент: Иванова-Петрова М.С.', 'Клиент: М.С. Иванова-Петрова']) {
    const r = await importStatement({ text: csv(ops, [head]) }, { today: '2026-09-30' });
    assert.deepEqual(r.operations.map((op) => op.counterparty), [LABELS.own, LABELS.own, 'абонемент', 'курсы', 'Оплата'], head);
    assert.ok(!/иванов|петров|мари|ivanov|petrov/i.test(JSON.stringify(r.operations)), head);
  }
  const korOps = [['01.09.2026', 'Оплата KOROLYOVA ALYONA', '-100,00'], ['02.09.2026', 'Оплата KOROLEVA ALENA', '-200,00'], ['03.09.2026', 'Перевод от Королёвой Алёны', '+300,00'],
    ['04.09.2026', 'Перевод Королевой А.С.', '-400,00']];
  for (const head of ['Клиент: Королёва Алёна Семёновна', 'Cardholder: ALYONA KOROLYOVA']) {
    const r = await importStatement({ text: csv(korOps, [head]) }, { today: '2026-09-30' });
    assert.deepEqual(r.operations.map((op) => op.counterparty), ['Оплата', 'Оплата', LABELS.own, LABELS.own], head);
  }
  // e-mail словами, ИП, оплата по QR: покупка, имени нет, название магазина остаётся
  const red = createRedactor();
  runAll(red, [
    { text: 'Чек на ivan.petrov(at)example.org', found: ['email'], gone: ['ivan.petrov'] },
    { text: 'Чек ivan [at] example [dot] org', found: ['email'], out: 'Чек' },
    { text: 'Чек ivan собака example точка ru', found: ['email'], out: 'Чек' },
    { text: 'Оплата ИП Ким Л.', found: ['person_name'], out: 'Оплата ИП' },
    { text: 'Оплата ИП Анна (уроки)', found: ['person_name'], out: 'Оплата ИП (уроки)' },
    ...['Кондитерская Анна', 'Пекарня Анна', 'SHOP AT MARKET.COM'].map((text) => ({ text, found: [], out: text })),
  ]);
  const qr = await importStatement({ text: csv([['01.09.2026', 'Оплата по QR СБП ИП Кузнецов Пётр Иванович', '-930,00'], ['02.09.2026', 'Оплата по QR СБП «Кофейня Ветка»', '-250,00']], []) },
    { today: '2026-09-30' });
  assert.deepEqual(qr.operations.map((op) => [op.counterparty, op.type]), [['ИП', 'card'], ['«Кофейня Ветка»', 'card']]);
  assert.ok(!/кузнецов|иванович/i.test(JSON.stringify(qr)));
});

test('5.3, 5.13 Точность: названия магазинов и организаций с именами, номера магазинов, суммы, MCC и слова операций остаются', () => {
  const red = createRedactor();
  red.learn(['Клиент: Зорина Вера Тихоновна']);
  for (const text of ['Кафе «Анна Пицца»', 'Кофейня «Вера и Надежда»', 'Аптека № 12', 'Аптека № 12345', 'Магазин С. Покупка', 'Пекарня «Тёплый хлеб»',
    'Оплата товаров и услуг. Кинотеатр «Октава» MCC 7832', 'Возврат 8 999,00 Кофейня «Ветка»', 'Снятие наличных', 'Комиссия за перевод',
    'Начисление кешбэка за сентябрь', 'Погашение кредитной карты', 'ООО «Иван да Марья»', 'Ресторан «Пётр Первый»', 'Оплата 15.09.2026 14:35']) {
    expectRedaction(red, { text, found: [], out: text }, text);
  }
});

test('5.4 Паспорт: с подписью и без, слитно и с пробелами, «выдан», дата выдачи, код подразделения', () => {
  const header = (text, found = ['passport'], gone = []) => ({ text, mode: 'header', found, gone: ['000123', ...gone] });
  const red = createRedactor();
  runAll(red, [
    header('Паспорт 4599000123'),
    header('Паспорт: 45 99 000123'),
    header('Паспорт РФ 4599 000123'),
    header('паспорт 45 99 №000123'),
    header('Паспорт серия 4599 номер 000123'),
    header('серия 45 99 № 000123'),
    header('Документ: паспорт, 45 99, № 000123'),
    header('Паспорт гражданина Российской Федерации серия 45 99 номер 000123'),
    header('Паспорт РФ 45 99 000123, выдан ГУ МВД России по г. Москве 12.05.2014, код подразделения 770-001', ['passport'], ['МВД', '12.05.2014', '770-001']),
    header('45 99 000123'),
    header('4599 № 000123'),
  ]);
  runAll(red, [
    { text: 'Кем выдан: ОТДЕЛЕНИЕМ УФМС РОССИИ ПО Г. МОСКВЕ', mode: 'header', found: ['passport'], gone: ['УФМС', 'МОСКВЕ'] },
    { text: 'Дата выдачи: 12.05.2014', mode: 'header', found: ['passport'], gone: ['12.05.2014'] },
    { text: 'код подразделения 770\u2011001', mode: 'header', found: ['passport'], gone: ['770'] },
    { text: 'к/п 770-001', mode: 'header', found: ['passport'], gone: ['770'] },
    // десять цифр подряд без подписи — страховочное правило (номер), а не дата или сумма
    { text: 'Оплата 4599000123', found: ['account'], gone: ['4599000123'] },
  ]);
});

test('5.5 Дата рождения — только с подписью; даты операций и периода не трогаем', () => {
  const red = createRedactor();
  runAll(red, [
    { text: 'Дата рождения: 07.03.1994', mode: 'header', found: ['birth_date'], gone: ['07.03.1994'] },
    { text: 'д.р. 07/03/94', mode: 'header', found: ['birth_date'], gone: ['07/03/94'] },
    { text: 'Д. р. 07.03.1994', mode: 'header', found: ['birth_date'], gone: ['1994'] },
    { text: 'Родилась 7 марта 1994 г.', mode: 'header', found: ['birth_date'], gone: ['марта 1994'] },
    { text: 'Дата рождения 7 марта 1994 года', mode: 'header', found: ['birth_date'], gone: ['1994', 'ода'] },
    { text: '1994 г.р.', mode: 'header', found: ['birth_date'], gone: ['1994'] },
    { text: 'Период: с 07.03.2026 по 06.04.2026', mode: 'header', found: [], keep: ['07.03.2026', '06.04.2026'] },
    { text: 'Оплата 07.03.1994 Кофейня «Ветка»', found: [], keep: ['07.03.1994'] },
  ]);
});

test('5.6 Адрес: с подписью до конца строки, продолжение на следующих строках — одно место, улица и дом без подписи', () => {
  const red = createRedactor();
  const lines = [
    ['Адрес регистрации: 125000, г. Москва,', ['address']],
    ['ул. Примерная, д. 7, кв. 15', []], // продолжение — то же место
    ['Валюта счёта: RUB', []],
    ['Место жительства: 141400, Московская обл.,', ['address']],
    ['г. Химки,', []],
    ['ул. Лесная, д. 4, корп. 2, кв. 18', []], // адрес в три строки — одно место
    ['Телефон: +7 (926) 555-44-33', ['phone']],
    ['пр-т Мира, д. 12, кв. 3', ['address']], // без подписи после другой строки — новое место
    ['Зарегистрирован по адресу: г. Тверь, ул. Садовая, д. 1', ['address']],
  ];
  for (const [text, found] of lines) expectRedaction(red, { text, mode: 'header', found, gone: found.includes('phone') ? ['555-44-33'] : ['Примерная', 'Лесная', 'Мира', 'Садовая', '125000', '141400'].filter((w) => text.includes(w)) });
  // четыре адреса: в две строки, в три строки, без подписи, с подписью «по адресу»
  assert.equal(red.report().removed.find((x) => x.type === 'address').count, 4);
  // в описании покупки адрес магазина удаляется как шум и в отчёт не попадает
  const d = createRedactor();
  expectRedaction(d, { text: 'Оплата. Продукты «Северный двор», ул. Примерная, д. 7', found: [], gone: ['Примерная'], keep: ['Продукты «Северный двор»'] });
});

test('5.7 ИНН: с подписью 12 цифр — ИНН физлица, 10 цифр — организация (без счёта), без подписи — по контрольной сумме', () => {
  const bad = INN.slice(0, 11) + ((Number(INN[11]) + 1) % 10);
  assert.equal(inn12Ok(INN), true);
  assert.equal(inn12Ok(bad), false);
  const red = createRedactor();
  runAll(red, [
    { text: `ИНН ${INN}`, mode: 'header', found: ['inn'], gone: [INN] },
    { text: `ИНН: ${INN}`, mode: 'header', found: ['inn'], gone: [INN] },
    { text: `ИНН физического лица ${INN}`, mode: 'header', found: ['inn'], gone: [INN] },
    { text: 'ИНН 7701234567', mode: 'header', found: [], gone: ['7701234567'] },
    { text: `${INN}`, mode: 'header', found: ['inn'], gone: [INN] },
    { text: `${bad}`, mode: 'header', found: ['account'], gone: [bad] },
    { text: `Налог ИНН ${INN}`, found: ['inn'], gone: [INN] },
  ]);
});

test('5.8 СНИЛС: с подписью 11 цифр подряд или группами, без подписи — 3-3-3 и 2', () => {
  const red = createRedactor();
  for (const text of ['СНИЛС 112-233-445 95', 'СНИЛС: 11223344595', 'СНИЛС № 112-233-445-95', '112-233-445 95', '112 233 445 95', '112-233-445-95']) {
    expectRedaction(red, { text, mode: 'header', found: ['snils'], gone: ['112', '445'], out: '' }, text);
  }
});

test('5.9 Телефоны во всех форматах, частично скрытые; суммы с копейками — не телефоны; связь остаётся «Оплата услуг связи»', async () => {
  const phones = ['+7 (999) 000-12-34', '+7-999-000-12-34', '+7(999)0001234', '+79990001234', '+7 999 000 1234', '+7 999 000 12 34',
    '8 999 000 12 34', '89990001234', '8 (999) 000-12-34', '8-999-000-12-34', '8(999)000-12-34', '8.999.000.12.34', '7 999 000 12 34', '7-999-000-12-34',
    '999 000-12-34', '9990001234', '(999) 000-12-34', '+7 999 ***-**-34', '+7 (***) ***-12-34', '8 9** *** ** 34', '+7 999 000-**-**'];
  const red = createRedactor();
  for (const p of phones) expectRedaction(red, { text: `Перевод по номеру ${p}`, transfer: true, found: ['phone'], gone: ['000-12', '0001234', '***-**', '000 12', '***-12', '** 34', '000-**'].filter((g) => p.includes(g)) }, p);
  for (const text of ['Возврат 8 999,00 Кофейня «Ветка»', 'Покупка на 7 999,00', 'Оплата +8 999,00', 'Остаток 89 990 001,23']) {
    expectRedaction(red, { text, found: [], out: text }, text);
  }
  const r = await importStatement({ text: 'Дата;Описание;Сумма\n03.09.2026;Оплата услуг связи 89990001234;-450,00\n04.09.2026;Оплата услуг связи +7 (999) 000-12-34;-450,00' }, { today: '2026-09-10' });
  assert.deepEqual(r.operations.map((op) => [op.counterparty, op.category, op.type]), [['Оплата услуг связи', 'utilities', 'payment'], ['Оплата услуг связи', 'utilities', 'payment']]);
  assert.deepEqual(r.redaction.removed, [{ type: 'phone', count: 2 }]);
});

test('5.10 E-mail: латиница и кириллица, заглавные, поддомены, «рф»', () => {
  const red = createRedactor();
  for (const e of ['vera.zorina@example.org', 'почта@пример.рф', 'IVAN_PETROV+BANK@MAIL.EXAMPLE.COM', 't.lukina@sub.example.net', 'алина@пример.РФ', 'a-b@ex-ample.ru']) {
    expectRedaction(red, { text: `Чек отправлен на ${e}`, found: ['email'], gone: [e, e.split('@')[0]], keep: ['Чек отправлен на'] }, e);
  }
});

test('5.11 Карты: полный номер с суммой Луна (слитно, группами, через дефис, 19 цифр), маски со звёздочками, точками и «X»', async () => {
  const red = createRedactor();
  const last = CARD.slice(-4);
  for (const v of [CARD, group4(CARD), group4(CARD).replace(/ /g, '-'), CARD19, group4(CARD19)]) {
    expectRedaction(red, { text: `Оплата картой ${v}`, found: ['card'], gone: [v.replace(/\D/g, '').slice(0, 12)], keep: [`••${v.replace(/\D/g, '').slice(-4)}`] }, v);
  }
  for (const v of ['2200 **** **** 4410', '220070******4410', '2200 70** **** 4410', '4276-****-****-4410', '4276 XXXX XXXX 4410', '**** 4410', '****4410', '*4410', '••4410', '•• 4410', 'хххх 4410', 'XXXX4410']) {
    expectRedaction(red, { text: `Оплата картой ${v}`, found: ['card'], gone: ['2200', '4276'].filter((g) => v.includes(g)), keep: ['••4410'] }, v);
  }
  // 16 цифр без суммы Луна — не карта, но длинный номер: удаляется как номер счёта или договора
  const notLuhn = CARD.slice(0, 15) + ((Number(last[3]) + 1) % 10);
  expectRedaction(red, { text: `Оплата по договору ${notLuhn}`, found: ['account'], gone: [notLuhn] });
  // своя карта выписки → маска счёта, в переводе другому человеку номер не остаётся даже маской
  const text = ['Выписка по карте за период с 01.09.2026 по 30.09.2026', 'Держатель карты: Зорина Вера Тихоновна', `Карта ${group4(CARD)}`, 'Дата;Описание;Сумма',
    '01.09.2026;Погашение задолженности по кредитной карте ••7731;-7 500,00', `02.09.2026;Перевод с карты ${group4(CARD)} на карту ****9921 Кузнецову П.И.;-2 000,00`,
    '03.09.2026;Перевод с карты 2200 0000 0000 4410 на карту ****9921 Зорина В.Т.;-10 000,00'].join('\n');
  const r = await importStatement({ text }, { today: '2026-09-10' });
  assert.equal(r.statement.accountMask, `••${last}`);
  assert.equal(r.operations[0].counterparty, 'Погашение кредитной карты ••7731');
  assert.equal(r.operations[1].counterparty, LABELS.p2pOut);
  assert.equal(r.operations[2].counterparty, LABELS.own);
  assert.ok(!JSON.stringify(r.operations).includes('9921'));
  // в шапке номер своей карты — 1 место, в описаниях: перевод человеку — 2 номера и имя, перевод себе — 2 номера и ФИО; маска своей кредитной карты не считается
  const types = Object.fromEntries(r.redaction.removed.map((x) => [x.type, x.count]));
  assert.deepEqual(types, { fio: 2, person_name: 1, card: 5 });
});

test('5.12 Счета, договоры, лицевые счета, страховочное правило 10+ цифр, шум от 6 цифр', () => {
  const red = createRedactor();
  runAll(red, [
    { text: 'Счёт 40817810000000004417', mode: 'header', found: ['account'], gone: ['408178100000'], keep: ['••4417'] },
    { text: 'Счёт № 4081 7810 0000 0000 4417', mode: 'header', found: ['account'], gone: ['4081 7810'], keep: ['••4417'] },
    { text: 'Счёт: 40817 810 5 0000 0003311', mode: 'header', found: ['account'], gone: ['40817 810'], keep: ['••3311'] },
    { text: 'Оплата по договору № 14/2026-К', found: ['account'], gone: ['14/2026'] },
    { text: 'Погашение кредита по договору № 0099/2025-ПК', found: ['account'], gone: ['0099/2025'] },
    { text: 'Оплата ЖКУ ЕИРЦ лицевой счёт 1234567890', found: ['account'], gone: ['1234567890'], keep: ['ЖКУ ЕИРЦ лицевой счёт'] },
    { text: 'Оплата ЖКУ л/с 7654321', found: ['account'], gone: ['7654321'] },
    { text: 'Платёж р/с 40702810900000012345', found: ['account'], gone: ['40702810900000012345'] },
    { text: 'Оплата заказа 1234-5678-9012', found: ['account'], gone: ['1234-5678-9012'] },
    { text: 'Оплата товаров и услуг. Продукты «Северный двор» 12345678 МОСКВА RUS', found: [], gone: ['12345678'], keep: ['Продукты «Северный двор»'] },
    { text: 'Выдача наличных ATM 00123456', found: [], gone: ['00123456'] },
    // номер после «договор №» и «лицевой счёт» — номер договора или счёта, даже если 12 цифр случайно сходятся
    // по контрольной сумме ИНН или 10 цифр похожи на мобильный номер; абонентский номер связи — телефон
    { text: 'Погашение кредита по договору № 325135630014', found: ['account'], gone: ['325135630014'] },
    { text: 'Оплата ЖКУ, лицевой счёт 9281287097', found: ['account'], gone: ['9281287097'], keep: ['ЖКУ, лицевой счёт'] },
    { text: 'Оплата услуг связи, абонентский номер 9161234567', found: ['phone'], gone: ['9161234567'] },
    { text: 'ИНН 325135630014', mode: 'header', found: ['inn'], gone: ['325135630014'] },
  ]);
  assert.equal(inn12Ok('325135630014'), true, 'пример проверяет именно случайное совпадение с контрольной суммой ИНН');
});

test('6. Контрагент: подписи по разделу 6, не длиннее 64 знаков, без разметки, управляющих символов и меток', async () => {
  const rows = [
    ['Оплата товаров и услуг. Кофейня «Ветка» МОСКВА RUS', '-410,00', 'Кофейня «Ветка»', 'card'],
    ['Зачисление заработной платы ООО «Ромашка»', '50 000,00', 'ООО «Ромашка»', 'income'],
    ['Перевод по СБП от Кузнецов Пётр Ильич', '5 000,00', LABELS.p2pIn, 'transfer'],
    ['Перевод для П. И. Кузнецова', '-3 000,00', LABELS.p2pOut, 'transfer'],
    ['Перевод между своими счетами', '-1 000,00', LABELS.own, 'transfer'],
    ['Погашение задолженности по кредитной карте ••7731', '-7 500,00', 'Погашение кредитной карты ••7731', 'payment'],
    ['Погашение кредита по договору № 3300/2026-ПК', '-6 870,00', LABELS.loan, 'payment'],
    ['Снятие наличных в банкомате', '-5 000,00', LABELS.cashOut, 'cash'],
    ['Внесение наличных через банкомат', '3 000,00', LABELS.cashIn, 'cash'],
    ['Комиссия за обслуживание счёта', '-150,00', LABELS.fee, 'fee'],
    ['Возврат покупки. Маркетплейс «Полка»', '1 290,00', 'Возврат: Маркетплейс «Полка»', 'refund'],
    ['Начисление кешбэка за сентябрь', '86,40', LABELS.cashback, 'income'],
    ['Проценты на остаток по счёту', '312,48', LABELS.interest, 'income'],
    ['Оплата Кузнецов Пётр Ильич', '-990,00', LABELS.pay, 'card'],
    ['Зачисление Кузнецов Пётр Ильич', '990,00', LABELS.income, 'income'],
    [`Оплата <b>Кафе «Ромашка»</b> <script>alert(1)</script> \u202eтест\u202c ⟦phone⟧ ${'очень длинное название '.repeat(8)}`, '-100,00', null, 'card'],
  ];
  const text = ['Дата;Описание;Сумма', ...rows.map(([d, a], i) => `${String(i + 1).padStart(2, '0')}.09.2026;"${d.replace(/"/g, '""')}";${a}`)].join('\n');
  const r = await importStatement({ text }, { today: '2026-09-30' });
  assert.equal(r.ok, true, JSON.stringify(r.error));
  rows.forEach(([d, , cp, type], i) => {
    const op = r.operations[i];
    if (cp) assert.equal(op.counterparty, cp, d);
    assert.equal(op.type, type, d);
    assert.ok(op.counterparty.length <= 64, op.counterparty);
    assert.ok(!/[<>⟦⟧\u0000-\u001f\u202a-\u202e\u2066-\u2069]/.test(op.counterparty), op.counterparty);
  });
  assert.match(r.operations[15].counterparty, /^Кафе «Ромашка»/);
  assert.ok(!/alert|script/i.test(JSON.stringify(r)));
});

test('7. Отчёт «Что мы удалили»: виды в порядке раздела 7, места после склейки, без значений', async () => {
  const header = ['Выписка по счёту 40817810000000004417 за период с 01.09.2026 по 30.09.2026', 'Клиент: Зорина Вера Тихоновна', 'Дата рождения: 07.03.1994',
    'Паспорт РФ 45 99 000123, выдан ГУ МВД России по г. Москве 12.05.2014, код подразделения 770-001', 'Адрес регистрации: 125000, г. Москва,', 'ул. Примерная, д. 7, кв. 15',
    `ИНН ${INN}   СНИЛС 112-233-445 95`, 'Телефон: +7 (999) 000-12-34   E-mail: vera.zorina@example.org', 'Карта 2200 **** **** 4410 ZORINA VERA'];
  const text = [...header, 'Дата;Описание;Сумма', '01.09.2026;Кофейня «Ветка»;-410,00', '02.09.2026;Перевод по СБП от Кузнецов Пётр Ильич;5 000,00'].join('\n');
  const r = await importStatement({ text }, { today: '2026-09-30' });
  assert.deepEqual(r.redaction.removed, [
    { type: 'fio', count: 2 }, { type: 'person_name', count: 1 }, { type: 'passport', count: 1 }, { type: 'birth_date', count: 1 }, { type: 'address', count: 1 },
    { type: 'inn', count: 1 }, { type: 'snils', count: 1 }, { type: 'phone', count: 1 }, { type: 'email', count: 1 }, { type: 'card', count: 1 }, { type: 'account', count: 1 },
  ]);
  assert.equal(r.redaction.total, 12);
  assert.deepEqual(r.redaction.removed.map((x) => x.type), PII_TYPES);
  const json = JSON.stringify(r);
  for (const v of ['Зорин', 'ZORINA', '07.03.1994', '000123', 'Примерная', INN, '112-233-445', '000-12-34', 'vera.zorina', '40817810000000004417', 'Кузнецов']) assert.ok(!json.includes(v), v);
});

test('7. Повтор одного описания: очистка запоминается, а места в отчёте считаются при каждом повторе; новые данные о владельце сбрасывают запомненное', () => {
  const red = createRedactor();
  const desc = 'Перевод Зориной Вере Тихоновне';
  const first = red.redact(desc, { transfer: true });
  assert.deepEqual(first.found, ['person_name']); // владелец ещё не известен — другой человек
  first.found.push('email'); // изменение ответа не портит запомненный результат
  assert.deepEqual(red.redact(desc, { transfer: true }).found, ['person_name']);
  red.redact(desc, { transfer: true, count: false });
  assert.deepEqual(red.report().removed, [{ type: 'person_name', count: 2 }]);
  assert.equal(red.leakType('Зорина Вера'), 'person_name');
  red.learn(['Клиент: Зорина Вера Тихоновна']);
  assert.deepEqual(red.redact(desc, { transfer: true }).found, ['fio']); // теперь это владелец — перевод себе
  assert.equal(red.leakType('Зорина Вера'), 'fio');
  // шапка не запоминается: продолжение адреса на следующей строке зависит от предыдущей строки
  const h = createRedactor();
  assert.deepEqual(h.redact('ул. Примерная, д. 7, кв. 15', { mode: 'header' }).found, ['address']);
  assert.deepEqual(h.redact('Адрес регистрации: 125000, г. Москва,', { mode: 'header' }).found, ['address']);
  assert.deepEqual(h.redact('ул. Примерная, д. 7, кв. 15', { mode: 'header' }).found, []); // та же строка — продолжение адреса
});

test('8. pdf.js: без исполнения кода, шрифтов, XFA и сети; метаданные PDF не читаются; пароль и имя файла не возвращаются', async () => {
  assert.equal(PDFJS_OPTIONS.isEvalSupported, false);
  assert.equal(PDFJS_OPTIONS.disableFontFace, true);
  assert.equal(PDFJS_OPTIONS.useSystemFonts, false);
  assert.equal(PDFJS_OPTIONS.enableXfa, false);
  assert.equal(PDFJS_OPTIONS.disableAutoFetch, true);
  assert.equal(PDFJS_OPTIONS.disableStream, true);
  const real = loadPdfjs();
  const params = [];
  const touched = [];
  const spy = { ...real };
  spy.getDocument = (p) => {
    params.push(p);
    const task = real.getDocument(p);
    const watch = (doc) => new Proxy(doc, {
      get(t, k) {
        if (['getMetadata', 'getAttachments', 'getJavaScript', 'getJSActions', 'getOutline', 'getFieldObjects', 'getXfa', 'saveDocument'].includes(k)) touched.push(k);
        const v = t[k];
        return typeof v === 'function' ? v.bind(t) : v;
      },
    });
    return { promise: task.promise.then(watch), destroy: () => task.destroy() };
  };
  const bytes = new Uint8Array(readFileSync(join(SAMPLES_DIR, 'encrypted-2468.pdf')));
  const r = await importStatement({ bytes, name: 'Выписка_Лебедев_АБ.pdf' }, { pdfjs: spy, password: '2468', today: '2026-10-11' });
  assert.equal(r.ok, true);
  assert.equal(params.length, 1);
  for (const [k, v] of Object.entries(PDFJS_OPTIONS)) assert.equal(params[0][k], v, k);
  for (const k of ['cMapUrl', 'standardFontDataUrl', 'url', 'httpHeaders', 'docBaseUrl']) assert.equal(params[0][k], undefined, k);
  assert.deepEqual(touched, [], 'метаданные и вложения PDF не читаются');
  const json = JSON.stringify(r);
  assert.ok(!json.includes('2468') && !json.includes('Лебедев') && !json.includes('Выписка_'), 'пароль и имя файла не возвращаются');
  // ошибки — фиксированные тексты: ни одного фрагмента файла в сообщении
  const fixed = new Set(Object.values(ERROR_MESSAGES));
  for (const [file, password] of [['encrypted-2468.pdf', undefined], ['encrypted-2468.pdf', '1357'], ['negative-scan.pdf'], ['negative-not-statement.pdf'], ['negative-no-table.pdf'], ['negative-empty-period.pdf'], ['negative-damaged.pdf']]) {
    const e = await importStatement({ bytes: new Uint8Array(readFileSync(join(SAMPLES_DIR, file))), name: file }, { pdfjs: real, password });
    assert.equal(e.ok, false, file);
    assert.ok(fixed.has(e.error.message), `${file}: ${e.error.message}`);
    assert.ok(!JSON.stringify(e).includes('1357'), file);
  }
});
