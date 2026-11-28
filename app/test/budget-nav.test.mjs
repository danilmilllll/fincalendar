// Тесты лимитов категорий (app/src/budget.js) и истории «назад» (app/src/nav.js): npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { limitPeriod, limitStatus, cleanLimits, spentIn, LIMITS_KEY } from '../src/budget.js';
import { navDelta, createNav } from '../src/nav.js';

test('период лимита: месяц и неделя с понедельника', () => {
  assert.deepEqual(limitPeriod('2026-10-11', 'month'), { from: '2026-10-01', to: '2026-10-31' });
  // 11.10.2026 — воскресенье
  assert.deepEqual(limitPeriod('2026-10-11', 'week'), { from: '2026-10-05', to: '2026-10-11' });
  assert.deepEqual(limitPeriod('2026-10-12', 'week'), { from: '2026-10-12', to: '2026-10-18' });
  assert.deepEqual(limitPeriod('2026-02-10', 'month'), { from: '2026-02-01', to: '2026-02-28' });
});

test('темп: лимит закончится до конца периода', () => {
  // 10 дней, 5 000 ₽ — 500 ₽ в день; остаток 3 000 ₽ — ещё 6 дней
  const st = limitStatus({ limit: 8000, spent: 5000, from: '2026-10-01', to: '2026-10-31', asOf: '2026-10-10' });
  assert.equal(st.left, 3000);
  assert.equal(st.over, false);
  assert.equal(st.endDate, '2026-10-16');
});

test('темп укладывается в период — даты нет; превышение — over', () => {
  const ok = limitStatus({ limit: 30000, spent: 1000, from: '2026-10-01', to: '2026-10-31', asOf: '2026-10-10' });
  assert.equal(ok.endDate, null);
  assert.equal(ok.over, false);
  const over = limitStatus({ limit: 1000, spent: 1500, from: '2026-10-01', to: '2026-10-31', asOf: '2026-10-10' });
  assert.equal(over.over, true);
  assert.equal(over.left, -500);
  assert.equal(over.share, 1);
  const none = limitStatus({ limit: 1000, spent: 0, from: '2026-10-01', to: '2026-10-31', asOf: '2026-10-10' });
  assert.equal(none.endDate, null);
});

test('cleanLimits отбрасывает неверные записи', () => {
  assert.equal(LIMITS_KEY, 'fc.limits');
  assert.deepEqual(cleanLimits(null), {});
  assert.deepEqual(cleanLimits([1]), {});
  assert.deepEqual(cleanLimits({ fun: { amount: 5000, period: 'week' }, '<x>': { amount: 1 }, cafe: { amount: -1 }, food: { amount: '7000' } }),
    { fun: { amount: 5000, period: 'week' }, food: { amount: 7000, period: 'month' } });
});

test('spentIn: траты минус возвраты за период', () => {
  const ops = [{ date: '2026-10-02', amount: -300 }, { date: '2026-10-03', amount: 100 }, { date: '2026-09-30', amount: -999 }];
  assert.equal(spentIn(ops, '2026-10-01', '2026-10-31'), 200);
  assert.equal(spentIn([{ date: '2026-10-02', amount: 50 }], '2026-10-01', '2026-10-31'), 0);
});

test('navDelta', () => {
  assert.equal(navDelta(0, 2), 2);
  assert.equal(navDelta(3, 1), -2);
  assert.equal(navDelta(-1, 0), 0);
});

function fakeWindow() {
  const h = { len: 0, stack: [], pushState() { this.stack.push(1); }, go(n) { this.stack.length += n; queueMicrotask(() => w.fire()); } };
  const w = { h, fn: null, addEventListener(_, f) { this.fn = f; }, fire() { this.fn(); } };
  return w;
}

test('история: открыть лист → запись; закрыть крестиком → запись снимается; «Назад» браузера → шаг назад', async () => {
  const w = fakeWindow();
  let depth = 0, backs = 0;
  const nav = createNav({ history: w.h, target: w, getDepth: () => depth, onBack: () => { backs++; depth--; nav.sync(); } });
  depth = 2; nav.sync();
  assert.equal(w.h.stack.length, 2);
  depth = 1; nav.sync(); // крестик
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(w.h.stack.length, 1);
  assert.equal(backs, 0);
  // «Назад» браузера: запись уже снята браузером
  w.h.stack.pop(); w.fire();
  assert.equal(backs, 1);
  assert.equal(depth, 0);
  assert.equal(nav.depth(), 0);
});
