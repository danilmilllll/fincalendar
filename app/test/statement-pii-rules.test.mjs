// Маскирование персональных данных: каждое правило docs/security/pii-redaction-spec.md (разделы 5–8) — отдельной таблицей.
// Для каждого шаблона: что должно исчезнуть, какие места попадут в отчёт «Что мы удалили», что должно остаться.
// Все люди, номера и организации вымышленные. Тест-инварианты И-1…И-12 — в statement.test.mjs и statement-pii.test.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createRedactor, luhnOk, inn12Ok, PII_TYPES } from '../src/statement/pii.js';
import { importStatement } from '../src/statement/index.js';
import { PDFJS_OPTIONS } from '../src/statement/pdf.js';
import { ERROR_MESSAGES } from '../src/statement/errors.js';
import { LABELS } from '../src/statement/classify.js';
import { loadPdfjs, SAMPLES_DIR } from '../../tools/statement-cli.mjs';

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
  const { text, mode = 'description', transfer = false, found = [], gone = [], keep = [], out } = c;
  const name = label || text;
  const r = red.redact(text, { mode, transfer });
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
    assert.equal(red.redact(r.text, { mode, transfer, count: false }).text, r.text, `${name}: повторная очистка меняет текст`);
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
  ]);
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
