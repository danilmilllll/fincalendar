// Категории трат (contracts.md, раздел 4): MCC по ISO 18245, описание операции, правила клиента, суммы трат.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CATEGORIES, INCOME_CATEGORY, ALL_CATEGORIES, categoryById, isCategoryId, isSpendingCategory,
  categoryByMcc, categoryByText, foldForMatch, explainCategory, categorize, spendingByCategory, refundsTotal, isOwnTransfer,
} from '../src/categories.js';

test('Набор: 12–15 понятных категорий трат и «Поступления», у каждой — имя, цвет, подсказка', () => {
  assert.ok(CATEGORIES.length >= 12 && CATEGORIES.length <= 15, `${CATEGORIES.length}`);
  for (const id of ['groceries', 'cafe', 'transport', 'auto', 'health', 'utilities', 'subscriptions', 'entertainment', 'clothes', 'home', 'education', 'transfers', 'cash', 'other']) {
    assert.ok(isSpendingCategory(id), id);
  }
  assert.equal(INCOME_CATEGORY.id, 'income');
  assert.equal(isSpendingCategory('income'), false);
  assert.equal(isCategoryId('income'), true);
  assert.equal(new Set(ALL_CATEGORIES.map((c) => c.id)).size, ALL_CATEGORIES.length);
  for (const c of ALL_CATEGORIES) assert.ok(c.name && /^#[0-9A-F]{6}$/i.test(c.color) && c.hint, c.id);
  assert.equal(categoryById('нет такой').id, 'other');
});

test('MCC: отдельные коды и диапазоны ISO 18245', () => {
  const cases = { 5411: 'groceries', 5499: 'groceries', 5812: 'cafe', 5814: 'cafe', 4111: 'transport', 4121: 'transport', 5541: 'auto', 7523: 'auto',
    5912: 'health', 8062: 'health', 4814: 'utilities', 4900: 'utilities', 5815: 'subscriptions', 5818: 'subscriptions', 7832: 'entertainment',
    7011: 'entertainment', 5651: 'clothes', 5661: 'clothes', 5200: 'home', 5732: 'home', 8220: 'education', 5942: 'education', 6011: 'cash',
    6012: 'finance', 4829: 'transfers', 5399: 'other', 9311: 'other' };
  for (const [mcc, id] of Object.entries(cases)) assert.equal(categoryByMcc(Number(mcc)), id, `MCC ${mcc}`);
  assert.equal(categoryByMcc('5411'), 'groceries');
  for (const bad of [null, undefined, -1, 10000, 54.11, 'abc', '']) assert.equal(categoryByMcc(bad), null, String(bad));
});

test('Описание операции: основы слов, границы слов для кириллицы, узкие правила раньше широких', () => {
  const cases = [
    ['Кофейня «Ветка»', 'cafe'], ['Продукты «Северный двор»', 'groceries'], ['Аптека «Зелёный лист»', 'health'],
    ['Такси «Попутчик»', 'transport'], ['Метро и автобусы: пополнение проездного', 'transport'], ['АЗС № 12', 'auto'],
    ['Онлайн-кинотеатр «Экран»', 'subscriptions'], ['Кинотеатр «Октябрь»', 'entertainment'], ['Оплата ЖКУ, ЕИРЦ', 'utilities'],
    ['Услуги связи', 'utilities'], ['Погашение кредитной карты ••7731', 'finance'], ['Снятие наличных в банкомате', 'cash'],
    ['Маркетплейс «Полка»', 'other'], ['Обувь «Шаг»', 'clothes'], ['Строймаркет «Доска»', 'home'], ['Курсы английского', 'education'],
  ];
  for (const [text, id] of cases) assert.equal(categoryByText(text).id, id, text);
  // «кино» — отдельное слово; «бар» внутри «барбершоп» — не кафе
  assert.equal(categoryByText('Билеты в кино').id, 'entertainment');
  assert.equal(categoryByText('Барбершоп «Борода»').id, 'health');
  assert.equal(categoryByText('Бар «Пятница»').id, 'cafe');
  assert.deepEqual(categoryByText('Неизвестно что'), { id: 'other', confidence: 0 });
  assert.deepEqual(categoryByText(''), { id: 'other', confidence: 0 });
});

test('Нормализация для правил: регистр, «ё», кавычки, тире, пробелы', () => {
  assert.equal(foldForMatch('  Кофейня  «Ёлка» — Центр '), 'кофейня "елка" - центр');
  assert.equal(foldForMatch('A\u00a0B'), 'a b');
  assert.equal(foldForMatch(null), '');
});

test('Автоматика: тип операции, MCC, категория банка, описание; поступления — «Поступления»', () => {
  assert.deepEqual(explainCategory({ amount: 13500, type: 'income', counterparty: 'ООО «Студия Пиксель»' }), { id: 'income', source: 'type', confidence: 1 });
  assert.equal(categorize({ amount: -5000, type: 'cash' }), 'cash');
  assert.equal(categorize({ amount: -79, type: 'fee' }), 'finance');
  assert.equal(categorize({ amount: -1500, type: 'transfer', counterparty: 'Перевод физлицу' }), 'transfers');
  assert.equal(explainCategory({ amount: -410, type: 'card', mcc: 5814, counterparty: 'Что-то' }).source, 'mcc');
  assert.equal(categorize({ amount: -45000, type: 'transfer', category: 'rent', counterparty: 'Перевод физлицу (арендодатель)' }), 'utilities');
  assert.equal(categorize({ amount: -900, type: 'card', category: 'everyday', mcc: 5411 }), 'groceries');
  assert.equal(explainCategory({ amount: -300, type: 'card', counterparty: 'Кофейня «Ветка»' }).source, 'text');
  assert.equal(explainCategory({ amount: -300, type: 'card', counterparty: 'ЧТО-ТО НЕПОНЯТНОЕ' }).source, 'default');
  // возврат покупки — в категорию покупки
  assert.equal(categorize({ amount: 2490, type: 'refund', counterparty: 'Возврат: Маркетплейс «Полка»', mcc: 5651 }), 'clothes');
  assert.equal(categorize({ amount: 2490, type: 'refund', counterparty: 'Возврат: Аптека «Лист»' }), 'health');
});

test('Покупка и платёж по СБП — не «Переводы»: категория по названию; перевод человеку — «Переводы»', () => {
  // слова «перевод» и «СБП» в описании покупки или платежа категорию не задают
  assert.deepEqual(explainCategory({ amount: -350, type: 'card', counterparty: 'Оплата по QR СБП Кофейня «Ветка»' }), { id: 'cafe', source: 'text', confidence: 0.85 });
  assert.equal(categorize({ amount: -4200, type: 'payment', counterparty: 'Перевод в ТСЖ «Наш дом»' }), 'utilities');
  assert.equal(categorize({ amount: -350, type: 'card', counterparty: 'Оплата по QR СБП' }), 'other', 'без названия — «Другое», а не «Переводы»');
  // у перевода категория по типу операции
  assert.equal(categorize({ amount: -1500, type: 'transfer', counterparty: 'Перевод по СБП' }), 'transfers');
});

test('Правила клиента важнее автоматики; последняя правка — главная; правило по названию — точное совпадение', () => {
  const op = { id: 'op1', amount: -820, type: 'card', mcc: 5812, counterparty: 'Кафе «Ёлка»' };
  assert.equal(categorize(op, [{ match: { counterparty: 'кафе "елка"' }, category: 'groceries' }]), 'groceries');
  assert.equal(categorize(op, [{ match: { counterparty: 'Кафе «Ёлка»' }, category: 'groceries' }, { match: { id: 'op1' }, category: 'entertainment' }]), 'entertainment');
  assert.equal(categorize(op, [{ match: { counterparty: 'Кафе' }, category: 'groceries' }]), 'cafe', 'объектное правило — точное совпадение');
  assert.equal(categorize(op, [{ match: { mcc: 5812, direction: 'out' }, category: 'home' }]), 'home');
  assert.equal(categorize(op, [{ match: { counterparty: 'Кафе «Ёлка»' }, category: 'нет такой' }]), 'cafe', 'неизвестная категория в правиле игнорируется');
  assert.equal(explainCategory(op, [{ match: 'Кафе «Ёлка»', category: 'home' }]).source, 'rule');
});

test('Траты по категориям: возврат уменьшает свою категорию, свои счета и повторы не считаются', () => {
  const ops = [
    { amount: -1000, type: 'card', mcc: 5411, counterparty: 'Продукты' },
    { amount: -3000, type: 'card', mcc: 5651, counterparty: 'Одежда «Мода»' },
    { amount: 1000, type: 'refund', mcc: 5651, counterparty: 'Возврат: Одежда «Мода»' },
    { amount: -10000, type: 'transfer', counterparty: 'Перевод между своими счетами', ownTransfer: true },
    { amount: 20000, type: 'transfer', counterparty: 'Перевод между своими счетами', ownTransfer: true },
    { amount: -500, type: 'card', mcc: 5411, counterparty: 'Продукты', duplicateOf: 'tx1' },
    { amount: 50000, type: 'income', counterparty: 'Зарплата' },
    { amount: 120, type: 'income', counterparty: 'Кешбэк' },
  ];
  const s = spendingByCategory(ops);
  assert.deepEqual(s.map((x) => [x.id, x.amount, x.count]), [['clothes', 2000, 1], ['groceries', 1000, 1]]);
  assert.ok(Math.abs(s.reduce((a, x) => a + x.share, 0) - 1) < 1e-9);
  assert.equal(refundsTotal(ops), 1000);
  assert.equal(isOwnTransfer(ops[3]), true);
  assert.equal(isOwnTransfer({ counterparty: 'Перевод на свой счёт' }), true);
  assert.equal(isOwnTransfer({ counterparty: 'Перевод физлицу' }), false);
  assert.deepEqual(spendingByCategory(null), []);
});
