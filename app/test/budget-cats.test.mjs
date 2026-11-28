// Тесты подкатегорий, режима «Спрашивать меня», очереди «Разобрать» и меток «Нужно / Хочется» (app/src/budget.js): npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CATS_KEY, cleanCats, catsEmpty, emptyCats, cleanSubName, addSub, renameSub, removeSub, subOf, subsOf, setOpSub, subTotals,
  similarCount, setTag, tagTotals, setCatMode, reviewQueue, markReviewed, pruneCats, resetSubs, spendRange,
} from '../src/budget.js';

const ops = [
  { id: 't1', date: '2026-10-10', amount: -900, counterparty: 'Бар «Луна»' },
  { id: 't2', date: '2026-10-03', amount: -600, counterparty: 'бар луна' },
  { id: 't3', date: '2026-10-09', amount: -300, counterparty: 'Кинотеатр' },
  { id: 't4', date: '2026-10-08', amount: 100, type: 'refund', counterparty: 'Кинотеатр' },
];

test('запись fc.cats: ключ, пустая запись не хранится, мусор отбрасывается', () => {
  assert.equal(CATS_KEY, 'fc.cats');
  assert.ok(catsEmpty(cleanCats(null)));
  const d = cleanCats({ mode: 'ask', askFrom: '2026-10-05', subs: [{ id: 's1', cat: 'fun', name: '  Бар  с друзьями ' }, { id: 'bad id', cat: 'fun', name: 'x' }, { id: 's2', cat: 'FUN!', name: 'y' }],
    opSub: { t1: 's1', t2: 'nope' }, subRules: [{ cp: 'Бар', cat: 'fun', sub: 's1' }, { cp: 'x', cat: 'fun', sub: 'zz' }], tags: { t1: 'want', t2: 'maybe' }, reviewed: { t1: 1 }, extra: 'drop' });
  assert.deepEqual(d.subs, [{ id: 's1', cat: 'fun', name: 'Бар с друзьями' }]);
  assert.deepEqual(d.opSub, { t1: 's1' });
  assert.equal(d.subRules.length, 1);
  assert.deepEqual(d.tags, { t1: 'want' });
  assert.equal(d.mode, 'ask');
  assert.equal('extra' in d, false);
});

test('название подкатегории — только текст: без угловых скобок и управляющих символов, до 30 знаков', () => {
  assert.equal(cleanSubName('<img src=x onerror=alert(1)>'), 'img src=x onerror=alert(1)');
  assert.equal(cleanSubName('a\u0000b\n c'), 'a b c');
  assert.equal(cleanSubName('я'.repeat(50)).length, 30);
});

test('подкатегории: создать, переименовать, удалить; дубликаты и пустые названия — ошибка', () => {
  let d = emptyCats();
  let r = addSub(d, 'fun', 'Бар с друзьями', 's1');
  assert.equal(r.id, 's1');
  d = r.data;
  assert.equal(addSub(d, 'fun', 'бар с друзьями', 's2').error, 'dup');
  assert.equal(addSub(d, 'fun', '   ', 's2').error, 'empty');
  d = addSub(d, 'fun', 'Кино', 's2').data;
  assert.equal(subsOf(d, 'fun').length, 2);
  assert.equal(renameSub(d, 's2', 'Бар с друзьями').error, 'dup');
  d = renameSub(d, 's2', 'Кино и театр').data;
  assert.equal(d.subs[1].name, 'Кино и театр');
  d = setOpSub(d, ops[2], 'fun', 's2', false);
  d = removeSub(d, 's2');
  assert.equal(subsOf(d, 'fun').length, 1);
  assert.deepEqual(d.opSub, {});
  for (let i = 0; i < 11; i++) d = addSub(d, 'fun', `п${i}`, `x${i}`).data;
  assert.equal(addSub(d, 'fun', 'лишняя', 'x99').error, 'many');
});

test('перенос в подкатегорию: одна операция или «Запомнить для похожих» по названию', () => {
  let d = addSub(emptyCats(), 'fun', 'Бар', 's1').data;
  d = setOpSub(d, ops[0], 'fun', 's1', false);
  assert.equal(subOf(d, ops[0], 'fun'), 's1');
  assert.equal(subOf(d, ops[1], 'fun'), null);
  assert.equal(subOf(d, ops[0], 'food'), null, 'подкатегория чужой категории не применяется');
  d = setOpSub(d, ops[0], 'fun', 's1', true);
  assert.equal(subOf(d, ops[1], 'fun'), 's1', '«бар луна» — то же название после нормализации');
  assert.equal(similarCount(ops, ops[0]), 2);
  const tot = subTotals(d, ops, 'fun');
  assert.deepEqual(tot.subs.map((x) => [x.id, x.amount, x.count]), [['s1', 1500, 2]]);
  assert.deepEqual(tot.rest, { amount: 200, count: 1 });
  d = setOpSub(d, ops[0], 'fun', null, true);
  assert.equal(subOf(d, ops[1], 'fun'), null);
});

test('метки «Нужно / Хочется»: повторное нажатие снимает, суммы за период', () => {
  let d = setTag(emptyCats(), 't1', 'want');
  d = setTag(d, 't3', 'need');
  d = setTag(d, 't4', 'need');
  assert.deepEqual(tagTotals(d, ops), { need: 200, want: 900, none: 600 });
  d = setTag(d, 't1', 'want');
  assert.equal(d.tags.t1, undefined);
});

test('режим «Спрашивать меня»: очередь за 7 дней и новые, разобранные уходят; «Автоматически» очищает', () => {
  let d = setCatMode(emptyCats(), 'ask', '2026-10-11');
  assert.equal(d.askFrom, '2026-10-05');
  assert.deepEqual(reviewQueue(d, ops).map((o) => o.id), ['t1', 't3']);
  d = markReviewed(d, 't1');
  assert.deepEqual(reviewQueue(d, ops).map((o) => o.id), ['t3']);
  assert.equal(setCatMode(d, 'ask', '2026-10-20').askFrom, '2026-10-05', 'повторное включение не сдвигает начало');
  d = setCatMode(d, 'auto', '2026-10-11');
  assert.deepEqual(reviewQueue(d, ops), []);
  assert.ok(catsEmpty(d));
});

test('удаление: выписка уносит записи по своим операциям, сброс правил — подкатегории', () => {
  let d = addSub(emptyCats(), 'fun', 'Бар', 's1').data;
  d = setOpSub(d, ops[0], 'fun', 's1', true);
  d = setTag(d, 't1', 'want');
  d = setTag(d, 't3', 'need');
  const p = pruneCats(d, new Set(['t3']));
  assert.deepEqual(p.tags, { t3: 'need' });
  assert.deepEqual(p.opSub, {});
  const r = resetSubs(d);
  assert.deepEqual([r.subs, r.subRules, r.opSub], [[], [], {}]);
  assert.equal(r.tags.t1, 'want');
});

test('период экрана «Траты»: неделя с понедельника, месяц с 1-го — по сегодня', () => {
  assert.deepEqual(spendRange('2026-10-11', 'week'), { from: '2026-10-05', to: '2026-10-11' });
  assert.deepEqual(spendRange('2026-10-11', 'month'), { from: '2026-10-01', to: '2026-10-11' });
  assert.deepEqual(spendRange('2026-10-01', 'week'), { from: '2026-09-28', to: '2026-10-01' });
});
