// Тесты расчётного модуля сценариев (app/src/scenarios.js): день выплаты, «Планирую покупку», частота показа,
// журнал событий, входы из состояния модели. npm test (tools/ci/run-tests.mjs) или node --test app/test/scenarios.test.mjs. Node 18+, без зависимостей.
// Правила (СЦ) и автоматические тесты (ТС) — docs/security/scenarios-compliance.md; входы, выходы и пороги —
// docs/tech/scenarios.md; тексты строк — docs/analytics/data-protection.md, 9.4–9.5.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import vm from 'node:vm';
import * as M from '../src/model.js';
import * as S from '../src/scenarios.js';
import * as B from '../build.mjs';
import { importStatement } from '../src/statement/index.js';

const readJson = (rel) => JSON.parse(readFileSync(new URL(rel, import.meta.url), 'utf8'));
const readText = (rel) => readFileSync(new URL(rel, import.meta.url), 'utf8');
const api = readJson('../../data/mock-bank-api.json');
const calJson = readJson('../../data/production-calendar-2026.json');
const ctx = M.buildContext(api, calJson);
// ставки демо — как в базе финансовой модели (условно): накопительный счёт 8,26 % (Д11), лимит и рассрочка 31 % (Ф3)
const SAV = ctx.saveAccount.rate;
const LIM = ctx.preapproved.credit_limit.rate_apr;
const sample = (name) => new Uint8Array(readFileSync(new URL(`../samples/statements/${name}`, import.meta.url)));
const storyCsv = await importStatement({ bytes: sample('story-other-bank.csv'), name: 'a.csv' }, { today: ctx.asOf, knownOps: ctx.transactions });

/** Демо-клиент с согласием на предложения версии 2; rich — тот же клиент с доходом 180 000 ₽ до НДФЛ (поле «Доход»). */
const demo = (extra = {}) => M.initialState(ctx, { offersConsent: true, offersConsentVersion: 2, ...extra });
const rich = (extra = {}) => ({ ...demo(extra), settings: { gross: 180000 } });
const payday = (state, date, opts = {}) => S.payoutSavingsScenario(S.payoutScenarioInput(state, { date, ...opts }));
const purchase = (state, amount, date, opts = {}) => S.purchaseScenario(S.purchaseScenarioInput(state, { amount, date, ...opts }));
const flat = (e) => ({ name: e.name, ts: '2026-11-10T10:00:00.000Z', ...e.params });
const variant = (sc, id) => sc.variants.find((v) => v.id === id);
const hidden = (sc, id) => (sc.hidden || []).find((v) => v.id === id);
const ids = (sc) => sc.variants.map((v) => v.id);
const ISO_DATE = /\d{4}-\d{2}-\d{2}/;

/** Запас по СД-1, посчитанный независимо: 90-й перцентиль сумм трат за окна той же длины минус прогноз, ≥ 3 000 ₽. */
function p90Buffer(history, n, planned) {
  let extra = 0;
  if (n > 0 && history.length >= n) {
    const sums = [];
    for (let i = 0; i + n <= history.length; i++) sums.push(history.slice(i, i + n).reduce((a, b) => a + b, 0));
    sums.sort((a, b) => a - b);
    extra = sums[Math.ceil(0.9 * sums.length) - 1] - planned;
  }
  return Math.ceil(Math.max(3000, extra) / 100) * 100;
}

/** «Можно отложить» по формуле СЦ-19, посчитанное прямо по прогнозу модели (горизонт продлён), без модуля сценариев. */
function expectPayday(state, date) {
  const st = { ...state, ctx: { ...state.ctx, horizonEnd: '2027-06-30' } };
  const fc = M.forecast(st);
  const pays = M.payouts(st.ctx, M.addDays(date, -40), M.addDays(date, 120), M.settingsOf(st));
  const payout = pays.filter((p) => p.date <= date && M.diffDays(p.date, date) <= 2).pop();
  const next = pays.find((p) => p.date > date);
  const same = pays.find((p) => p.date > payout.date && p.kind === payout.kind);
  const today = date <= fc.asOf;
  const from = today ? M.addDays(fc.asOf, 1) : date;
  const start = Math.round(today ? fc.opening : fc.days[fc.index[M.addDays(date, -1)]].balance + (payout.date === date ? payout.amount : 0));
  const win = fc.days.filter((d) => d.date >= from && d.date < next.date);
  const events = win.flatMap((d) => d.events);
  const spending = Math.round(win.reduce((s, d) => s + d.spend, 0));
  const obligations = Math.round(events.filter((e) => e.amount < 0).reduce((s, e) => s - e.amount, 0));
  const inflows = Math.round(events.filter((e) => e.amount > 0 && !(e.date === payout.date && e.src === payout.kind)).reduce((s, e) => s + e.amount, 0));
  const buffer = p90Buffer(st.ctx.history.days.map((d) => d.amount), win.length, spending);
  const free = start + inflows - (obligations + spending + buffer);
  const later = fc.days.filter((d) => d.date >= from && d.date <= same.date).map((d) => d.balance);
  const low = Math.round(Math.min(...later, today ? start : Infinity));
  const canSave = Math.max(0, Math.floor(Math.min(free, low - buffer, payout.amount) / 1000) * 1000);
  const neg = fc.days.find((d) => d.date >= from && d.date <= M.addDays(date, 45) && d.balance < 0);
  // окно 3 (дизайн сценариев, 4.2): до дня перед первой выплатой после последнего платежа от 50 000 ₽ в 92 дня
  const big = fc.days.filter((d) => d.date >= from && d.date <= M.addDays(payout.date, 92) && d.events.some((e) => e.amount <= -50000)).pop();
  let suggested = canSave, low3 = null;
  if (big) {
    const after = fc.days.find((d) => d.date > big.date && d.events.some((e) => e.amount > 0 && ['salary', 'advance', 'vacation_pay'].includes(e.src)));
    const end3 = M.addDays(after.date, -1);
    if (end3 > same.date) {
      low3 = Math.round(Math.min(...fc.days.filter((d) => d.date >= from && d.date <= end3).map((d) => d.balance), today ? start : Infinity));
      suggested = Math.max(0, Math.min(canSave, Math.floor((low3 - buffer) / 1000) * 1000));
    }
  }
  return { payout, start, obligations, spending, buffer, free, low, canSave, suggested, low3, shortfall: neg ? neg.date : null };
}

/** Синтетический клиент для матрицы СЦ-27: зарплата 10-го, аванс 25-го, аренда 26-го, траты каждый день. */
function synth({ today = '2026-10-11', start = 40000, salary = 60000, advance = 50000, rent = 30000, daily = 1500, days = 520, extra = [] } = {}) {
  const out = [];
  let bal = start;
  for (let i = 1; i <= days; i++) {
    const date = M.addDays(today, i);
    const dd = +date.slice(8, 10);
    const events = [];
    if (dd === 10) events.push({ date, amount: salary, src: 'salary' });
    if (dd === 25) events.push({ date, amount: advance, src: 'advance' });
    if (dd === 26) events.push({ date, amount: -rent, src: 'recurring', recurringId: 'rent' });
    for (const e of extra) if (e.date === date) events.push({ src: 'planned', billId: 'bill', ...e });
    for (const e of events) bal += e.amount;
    bal -= daily;
    out.push({ date, balance: Math.round(bal * 100) / 100, spend: daily, events });
  }
  return out;
}
const flatHistory = (daily = 1500) => Array.from({ length: 90 }, () => daily);
const CARD = Object.freeze({ limit: 100000, rateApr: 0.29, graceDays: 50, serviceFee: 0, minPaymentPct: 0.05, minPaymentMin: 500, graceOn: 'purchases' });
const INSTALLMENT = Object.freeze({ maxAmount: 150000, months: [3, 6, 12], rateApr: 0.29 });
/** Вход расчёта покупки «чистого» клиента: все условия СЦ-27 выполнены, кредитная карта доступна. */
function clean(over = {}, client = {}) {
  const c = { start: 40000, daily: 1500, ...client };
  return {
    today: '2026-10-11', amount: 80000, date: '2026-11-20', purpose: 'purchase',
    balance: c.start, days: synth(c), spendHistory: flatHistory(c.daily),
    savings: { has: true, balance: 0, rate: 0.12 },
    products: { installment: { ...INSTALLMENT }, card: { ...CARD } },
    risk: { overdue12m: false, debtPayments: 0, income: 110000 },
    history: [{ month: '2026-07', net: 20000 }, { month: '2026-08', net: 15000 }, { month: '2026-09', net: 18000 }],
    consent: { offers: true, version: 2 }, mode: 'bank', basis: 'bank',
    ...over,
  };
}
const withCard = (card) => ({ products: { installment: { ...INSTALLMENT }, card: { ...CARD, ...card } } });
/** Вход дня выплаты синтетического клиента: зарплата 10 ноября, остаток накануне 20 000 ₽. */
function synthPayday(over = {}, client = {}) {
  return {
    date: '2026-11-10', payout: { date: '2026-11-10', kind: 'salary', amount: 60000 },
    nextPayout: { date: '2026-11-25', kind: 'advance', amount: 50000 }, nextSame: { date: '2026-12-10', kind: 'salary' },
    balance: 20000, days: synth({ today: '2026-11-09', start: 20000, ...client }), spendHistory: flatHistory(),
    savings: { has: true, balance: 15000, rate: 0.14 }, debts: [], consent: { offers: true, version: 2 }, mode: 'bank', basis: 'bank',
    ...over,
  };
}

// ---------------------------------------------------------------------
// День выплаты на демо-данных: 11 октября (зарплата 10-го выплачена 9-го), аванс 23 октября, зарплата 10 ноября
// ---------------------------------------------------------------------
test('Демо 11 октября: зарплата 58 725 ₽ от 9 октября, расчёт совпадает с формулой СЦ-19; при минусе 1 ноября карточки нет', () => {
  const sc = payday(demo(), '2026-10-11');
  const exp = expectPayday(demo(), '2026-10-11');
  assert.equal(sc.type, 'payday');
  assert.deepEqual(sc.payout, { date: '2026-10-09', kind: 'salary', amount: 58725 });
  assert.equal(sc.key, 'salary:2026-10-09');
  assert.equal(sc.start, 24000, 'сегодня демо — остаток карты из данных банка');
  assert.equal(sc.nextPayout.date, '2026-10-23');
  assert.equal(sc.need.until, '2026-10-22');
  assert.equal(sc.need.obligations, exp.obligations);
  assert.equal(sc.need.spending, exp.spending);
  assert.equal(sc.need.buffer, exp.buffer);
  assert.ok(sc.need.buffer >= 3000);
  assert.equal(sc.free, exp.free);
  assert.equal(sc.later.until, '2026-11-10', 'окно «позже» — до следующей зарплаты');
  assert.deepEqual({ date: sc.later.date, min: sc.later.min }, { date: '2026-11-09', min: -12887 });
  assert.equal(sc.canSave, exp.canSave);
  assert.equal(sc.shortfall.date, '2026-11-01');
  assert.equal(exp.shortfall, '2026-11-01');
  assert.equal(sc.show, false);
  assert.deepEqual(sc.reasons, ['forecast_shortfall', 'low_free']);
  assert.deepEqual(sc.variants, [], 'карточки нет — клиент видит нехватку');
});

test('Демо 23 октября: аванс 58 725 ₽, аренда 45 000 ₽ 26 октября — в «нужно до следующей выплаты»', () => {
  const sc = payday(demo(), '2026-10-23');
  const exp = expectPayday(demo(), '2026-10-23');
  assert.deepEqual(sc.payout, { date: '2026-10-23', kind: 'advance', amount: 58725 });
  assert.equal(sc.start, exp.start);
  assert.ok(sc.need.items.some((x) => x.date === '2026-10-26' && x.amount === 45000), 'аренда');
  assert.equal(sc.need.until, '2026-11-09');
  assert.equal(sc.need.obligations, exp.obligations);
  assert.equal(sc.need.spending, exp.spending);
  assert.equal(sc.free, exp.free);
  assert.ok(sc.free < 0);
  assert.equal(sc.canSave, 0);
  assert.deepEqual(sc.reasons, ['forecast_shortfall', 'low_free']);
  assert.deepEqual(sc.upcoming.map((x) => [x.date, x.amount]), [['2026-12-10', 120000]], 'оплата обучения — после аванса 25 ноября, в 92 днях (СЦ-38)');
});

test('Демо 10 ноября: свободно до аванса, но деньги нужны 10 декабря (обучение) — later_need, а не «отложить»', () => {
  const sc = payday(demo(), '2026-11-10');
  const exp = expectPayday(demo(), '2026-11-10');
  assert.deepEqual(sc.payout, { date: '2026-11-10', kind: 'salary', amount: 58725 });
  assert.equal(sc.start, exp.start);
  assert.equal(sc.free, exp.free);
  assert.ok(sc.free >= sc.minSave, 'до аванса деньги есть');
  assert.equal(sc.later.until, '2026-12-10');
  assert.equal(sc.later.date, '2026-12-10');
  assert.equal(sc.later.min, exp.low);
  assert.ok(sc.later.min < 0);
  assert.equal(sc.canSave, 0);
  assert.deepEqual(sc.reasons, ['forecast_shortfall', 'later_need']);
});

test('Доход 180 000 ₽: 10 ноября и 25 ноября карточка есть, сумма — по формуле, доли разные (ТС-6)', () => {
  const nov10 = payday(rich(), '2026-11-10');
  const nov25 = payday(rich(), '2026-11-25');
  for (const [sc, date] of [[nov10, '2026-11-10'], [nov25, '2026-11-25']]) {
    const exp = expectPayday(rich(), date);
    assert.equal(sc.show, true, date);
    assert.equal(sc.canSave, exp.canSave, date);
    assert.equal(sc.free, exp.free, date);
    assert.equal(sc.later.min, exp.low, date);
    assert.equal(sc.suggested, exp.suggested, date);
    assert.ok(sc.suggested >= 3000 && sc.suggested >= 0.1 * sc.payout.amount, 'не меньше 3 000 ₽ и 10 % выплаты');
    assert.equal(sc.canSave % 1000, 0, 'вниз до 1 000 ₽');
    assert.equal(sc.suggested % 1000, 0);
    assert.ok(sc.canSave <= sc.free && sc.canSave <= sc.later.min - sc.need.buffer && sc.canSave <= sc.payout.amount);
    assert.ok(sc.suggested <= sc.canSave);
    assert.equal(sc.sharePct, Math.round((100 * sc.suggested) / sc.payout.amount));
    assert.equal(variant(sc, 'save').max, sc.canSave, 'верх ползунка — «можно отложить»');
    assert.equal(variant(sc, 'save').initial, sc.suggested, 'начальная позиция — «по прогнозу свободно»');
    assert.deepEqual(S.checkScenario(sc), []);
  }
  assert.equal(nov10.canSave, 20000);
  assert.equal(nov10.suggested, 11000, 'после оплаты обучения 10 декабря до отпускных 17 декабря остаток ниже');
  assert.equal(nov10.suggestedBy, 'upcoming');
  assert.deepEqual(nov10.lowest, { window: 'upcoming', until: '2026-12-17', date: '2026-12-16', min: expectPayday(rich(), '2026-11-10').low3 });
  assert.deepEqual(nov10.upcomingLow.payment, { date: '2026-12-10', amount: 120000 });
  assert.deepEqual(nov10.upcoming, [], 'платёж 10 декабря — в день следующей зарплаты, он в окне 2');
  assert.ok(nov10.lines.includes('scenario.save.upcoming'), 'строка «Учтите» — по платежу, который задал окно 3');
  assert.ok(!nov25.lines.includes('scenario.save.upcoming'));
  assert.equal(nov25.canSave, 11000);
  assert.equal(nov25.suggested, 11000);
  assert.equal(nov25.suggestedBy, null, 'окно 2 до аванса 25 декабря уже включает 16 декабря');
  assert.equal(nov25.lowest.window, 'later');
  assert.equal(nov10.limitedBy, 'later', '10 ноября сумму держит платёж 10 декабря, а не «свободно до аванса»');
  assert.ok(nov10.free > nov10.canSave + 20000);
  assert.notEqual(nov10.sharePct, nov25.sharePct, 'доля — из прогноза, а не фиксированная');
  // доход на счёте до следующей зарплаты при ставке счёта 8,26 %, начисление на остаток каждого дня (условно)
  assert.equal(nov10.interest.until, '2026-12-10');
  assert.equal(nov10.interest.amount, Math.round((nov10.suggested * SAV * 30) / 365));
  assert.equal(nov10.interest.conditional, true);
  assert.equal(nov10.returnAnytime, true);
  assert.deepEqual(variant(nov10, 'save').lines, ['scenario.save.share', 'scenario.save.rate', 'scenario.save.accrual.daily', 'scenario.save.withdraw', 'scenario.save.action']);
});

test('Ползунок: сумма клиента — от 0 до «можно отложить», шагом 1 000 ₽; доход и остаток пересчитаны', () => {
  const sc = payday(rich(), '2026-11-10');
  const r = S.payoutSavingsAmount(sc, 15500);
  assert.equal(r.amount, 15000);
  assert.equal(r.sharePct, Math.round((100 * 15000) / sc.payout.amount));
  assert.equal(r.interest.amount, S.depositInterest(15000, '2026-11-10', '2026-12-10', { rate: SAV, accrual: 'daily' }));
  assert.equal(r.leftOnCard, sc.start - 15000);
  assert.equal(r.lowLater.balance, sc.later.min - 15000);
  assert.equal(r.lowest.balance, sc.lowest.min - 15000);
  assert.equal(r.aboveSuggested, true, '15 000 ₽ больше «по прогнозу свободно» 11 000 ₽ — строка последствия предупреждает');
  assert.equal(S.payoutSavingsAmount(sc, 11000).aboveSuggested, false);
  assert.equal(S.payoutSavingsAmount(sc, 10 ** 7).amount, sc.canSave);
  assert.equal(S.payoutSavingsAmount(sc, -5).amount, 0);
  // без продукта банка деньги остаются на карте: остаток не меняется, дохода нет
  const reserve = S.payoutSavingsScenario(synthPayday({ savings: { has: false, balance: 0, rate: 0.14 }, consent: { offers: false } }));
  const rr = S.payoutSavingsAmount(reserve, 10000);
  assert.equal(rr.interest, null);
  assert.equal(rr.leftOnCard, reserve.start);
});

test('Пример дизайна сценариев (11.4–11.5): клиент со 120 000 ₽ на карте — можно 58 000 ₽, по прогнозу свободно 29 000 ₽', () => {
  const reserve = () => ({ ...demo(), settings: { balance: 120000 } });
  const sc = payday(reserve(), '2026-10-11');
  assert.equal(sc.show, true);
  assert.equal(sc.start, 120000);
  assert.deepEqual([sc.need.until, sc.need.days, sc.need.obligations, sc.need.spending, sc.need.buffer], ['2026-10-22', 11, 8413, 13700, 3400]);
  assert.equal(sc.free, 94487);
  assert.deepEqual([sc.later.date, sc.later.min], ['2026-11-09', 83113]);
  assert.deepEqual([sc.canSave, sc.limitedBy], [58000, 'payout']);
  assert.deepEqual(sc.upcomingLow, { until: '2026-12-17', date: '2026-12-16', min: 32526, payment: { date: '2026-12-10', amount: 120000 } });
  assert.deepEqual([sc.suggested, sc.suggestedBy, sc.sharePct, sc.interest.perMonth], [29000, 'upcoming', 49, 197]);
  assert.deepEqual(sc.upcoming.map((x) => [x.date, x.amount]), [['2026-12-10', 120000]]);
  assert.ok(sc.lines.includes('scenario.save.upcoming'));
  assert.deepEqual(variant(sc, 'keep').lowest, { until: '2026-12-17', date: '2026-12-16', balance: 32526 });
  const at29 = S.payoutSavingsAmount(sc, 29000);
  assert.deepEqual([at29.leftOnCard, at29.lowest.balance, at29.aboveSuggested], [91000, 3526, false]);
  const at40 = S.payoutSavingsAmount(sc, 40000);
  assert.deepEqual([at40.lowest.date, at40.lowest.balance, at40.aboveSuggested], ['2026-12-16', -7474, true]);
  const vac = payday(reserve(), '2026-12-17');
  assert.deepEqual([vac.suggested, vac.limitedBy, vac.interest.perMonth], [34000, 'vacation_half', 231]);
  // покупка 50 000 ₽ к 10 декабря: своих денег хватит с отпускных 17 декабря; если купить 10-го — 16-го минус
  const p = purchase(reserve(), 50000, '2026-12-10');
  const mv = variant(p, 'move');
  assert.equal(mv.date, '2026-12-17');
  assert.deepEqual(mv.atTarget, { date: '2026-12-16', balance: -17474 });
  assert.equal(variant(p, 'save'), undefined, '«копить» к 17 декабря повторял бы move');
  // «Пока не решать» — на том же отрезке, что свои деньги и перенос: с желаемой даты до конца календаря
  const pin = S.purchaseScenarioInput(reserve(), { amount: 50000, date: '2026-12-10' });
  assert.deepEqual([variant(p, 'keep').until, variant(p, 'keep').low], [pin.horizonEnd, { date: '2026-12-16', balance: 32526 }]);
  assert.equal(variant(p, 'keep').low.balance - mv.atTarget.balance, 50000, 'разница с «если купить 10 декабря» — сама покупка');
  // обычно свободно — медиана шести месяцев прогноза; зарплата 10 января 2027 — накануне праздников, 30 декабря
  assert.equal(p.typicalFree, 20088);
});

test('Числа демо из docs/tech/scenarios.md, раздел 10', () => {
  const b11 = payday(demo(), '2026-10-11'), b23 = payday(demo(), '2026-10-23'), b10 = payday(demo(), '2026-11-10');
  assert.deepEqual([b11.start, b11.need.obligations, b11.need.spending, b11.need.buffer, b11.free, b11.shortfall.date], [24000, 8413, 13700, 3400, -1513, '2026-11-01']);
  assert.equal(b23.free, -15887);
  assert.deepEqual([b10.free, b10.later.date, b10.later.min], [14325, '2026-12-10', -54724]);
  const n10 = payday(rich(), '2026-11-10'), n25 = payday(rich(), '2026-11-25');
  assert.deepEqual([n10.payout.amount, n10.canSave, n10.suggested, n10.sharePct, n10.interest.amount], [78300, 20000, 11000, 14, 75]);
  assert.deepEqual([n25.payout.amount, n25.suggested, n25.sharePct], [70470, 11000, 16]);
  const p = purchase(rich(), 60000, '2026-11-20');
  const card = variant(p, 'credit_card');
  assert.deepEqual(card.plan.payments, [{ date: '2026-11-25', amount: 11700 }, { date: '2026-12-17', amount: 48300 }]);
  // карта: ставка — средняя полная стоимость кредита по картам, 50,5 % (финансовая модель, Д26), условно
  assert.deepEqual([card.rateApr, card.graceEnd, card.overpay, card.late.overpay, card.minPayment, card.wait.hours], [0.505, '2027-01-08', 0, 4151, 3000, 4]);
  assert.deepEqual(variant(p, 'installment').options.map((o) => [o.months, o.monthly, o.overpay]), [[3, 21042, 3126], [6, 10923, 5538], [12, 5879, 10548]]);
  const s80 = variant(purchase(rich(), 80000, '2027-01-15'), 'save');
  assert.deepEqual([s80.perPayout, s80.payouts, s80.from, s80.interest], [26700, 3, '2026-12-17', 399]);
});

// ---------------------------------------------------------------------
// ТС-1, ТС-2, ТС-14, ТС-15: повод, варианты, каталог, ссылка
// ---------------------------------------------------------------------
test('ТС-1: без выплаты банка сценария выплаты нет; без ввода клиента нет расчёта покупки; в карточке — суммы и даты клиента', () => {
  assert.equal(S.payoutScenarioInput(demo(), { date: '2026-10-15' }), null, '15 октября выплаты нет');
  assert.equal(S.payoutScenarioInput(demo(), { date: '2026-10-12' }), null, 'окно зарплаты 9 октября — до 11-го');
  assert.deepEqual(S.payoutSavingsScenario({}).reasons, ['invalid_input']);
  assert.deepEqual(S.payoutSavingsScenario(synthPayday({ date: '2026-11-13' })).reasons, ['outside_window'], 'в день выплаты и ещё два дня');
  assert.deepEqual(S.payoutSavingsScenario(synthPayday({ date: '2026-11-09' })).reasons, ['outside_window'], 'до выплаты');
  assert.deepEqual(S.purchaseScenario({ today: '2026-10-11' }).reasons, ['invalid_input']);
  assert.deepEqual(S.purchaseScenario(clean({ amount: 0 })).reasons, ['invalid_input']);
  assert.deepEqual(S.purchaseScenario(clean({ date: '2026-10-01' })).reasons, ['invalid_input'], 'дата в прошлом');
  assert.deepEqual(S.purchaseScenario(clean({ date: '2029-01-01' })).reasons, ['beyond_forecast']);
  const sc = payday(rich(), '2026-11-10');
  assert.ok(sc.payout.amount > 0 && sc.start > 0 && sc.canSave > 0 && sc.later.date && sc.nextPayout.date);
  const p = purchase(rich(), 60000, '2026-11-20');
  assert.equal(p.amount, 60000);
  assert.equal(p.date, '2026-11-20');
  assert.equal(p.trigger, 'user');
  assert.ok(variant(p, 'move').date && variant(p, 'move').ifBought.date && variant(p, 'keep').low.date);
});

test('ТС-2: не меньше двух вариантов, keep есть, у покупки — own или move; признаков «главного» нет; порядок по правилу СЦ-3', () => {
  const cards = [payday(rich(), '2026-11-10'), payday(rich(), '2026-12-17'), purchase(rich(), 60000, '2026-11-20'), purchase(demo(), 60000, '2026-11-20'),
    purchase(rich(), 80000, '2027-01-15'), S.purchaseScenario(clean()), S.purchaseScenario(clean({ date: '2026-10-14' })), S.purchaseScenario(clean({ amount: 30000 })),
    S.purchaseScenario(clean({ consent: { offers: false } })), S.purchaseScenario(clean({ date: '2026-12-05' }))];
  for (const sc of cards) {
    assert.equal(sc.show, true);
    assert.deepEqual(S.checkScenario(sc), [], `${sc.type} ${sc.date}`);
    assert.equal(sc.selected, null, 'ничего не выбрано заранее');
    assert.ok(sc.variants.length >= 2);
    assert.ok(sc.variants.some((v) => v.id === 'keep'));
    for (const v of sc.variants) for (const f of ['primary', 'recommended', 'default', 'selected', 'highlight', 'best']) assert.equal(v[f], undefined);
    assert.ok(sc.lines.includes('scenario.note.calc') && sc.lines.includes('scenario.why.title'));
    if (sc.type === 'payday') { assert.deepEqual(ids(sc), ['save', 'keep']); continue; }
    const free = sc.variants.filter((v) => v.kind !== 'credit').map((v) => v.id);
    assert.ok(free[0] === 'own' || free[0] === 'move');
    assert.equal(free[free.length - 1], 'keep');
    const credit = sc.variants.filter((v) => v.kind === 'credit');
    assert.deepEqual(ids(sc).slice(free.length), credit.map((v) => v.id), 'кредитные — после всех остальных');
    for (let i = 1; i < credit.length; i++) assert.ok(credit[i - 1].overpay <= credit[i].overpay, 'по возрастанию переплаты');
  }
  // карта без переплаты — раньше рассрочки; карта с процентами (долг закрывается после льготного периода) — тоже по переплате
  assert.deepEqual(ids(S.purchaseScenario(clean())), ['move', 'keep', 'credit_card', 'installment']);
  const interest = S.purchaseScenario(clean({ date: '2026-10-14' }));
  assert.ok(variant(interest, 'credit_card').overpay > 0 && variant(interest, 'credit_card').overpay < variant(interest, 'installment').overpay);
  assert.deepEqual(ids(interest).slice(-2), ['credit_card', 'installment']);
  const pd = payday(rich(), '2026-11-10');
  assert.ok(S.checkScenario({ ...pd, variants: [...pd.variants].reverse() }).includes('order'));
  assert.ok(S.checkScenario({ ...pd, selected: 'save' }).includes('preselected'));
  assert.ok(S.checkScenario({ ...pd, variants: pd.variants.filter((v) => v.id !== 'keep') }).includes('no_keep'));
  const p = S.purchaseScenario(clean());
  const swapped = [...p.variants.slice(0, 2), variant(p, 'installment'), variant(p, 'credit_card')];
  assert.ok(S.checkScenario({ ...p, variants: swapped }).includes('order'), 'рассрочка с большей переплатой раньше карты');
  assert.ok(S.checkScenario({ ...p, variants: p.variants.filter((v) => v.id !== 'move') }).includes('no_own'));
  const tie = { ...p, variants: [p.variants[0], p.variants[1], { ...variant(p, 'credit_card'), overpay: 100 }, { ...variant(p, 'installment'), overpay: 100 }] };
  assert.ok(S.checkScenario(tie).includes('order'), 'при равной переплате рассрочка раньше карты');
});

test('ТС-14: каталог закрыт — код вне каталога и признак «главного» варианта дают ошибку', () => {
  assert.deepEqual([...S.SCENARIO_VARIANTS], ['keep', 'own', 'move', 'save', 'installment', 'credit_card']);
  for (const id of ['deposit_invest', 'bonds', 'iis', 'insurance', 'mfo_loan', 'partner_loan']) assert.throws(() => S.makeVariant(id, {}), /нет в каталоге/);
  for (const f of ['primary', 'recommended', 'default', 'selected', 'highlight', 'best']) assert.throws(() => S.makeVariant('save', { [f]: true }), /признака/);
  assert.equal(S.makeVariant('keep', {}).kind, 'free');
  assert.equal(S.makeVariant('move', {}).kind, 'free');
  assert.equal(S.makeVariant('credit_card', {}).kind, 'credit');
  const p = S.purchaseScenario(clean());
  assert.ok(S.checkScenario({ ...p, variants: [...p.variants, { id: 'bonds', kind: 'invest', lines: [] }] }).includes('unknown:bonds'));
});

test('ТС-15: ссылка на продукт — только код продукта и сумма; поля «что покупаете» нет', () => {
  const p = purchase(rich(), 60000, '2026-11-20');
  const link = S.productLink(p, 'credit_card', 60000);
  assert.deepEqual(link, { route: 'products/credit-card', params: { product: 'credit_card', amount: 60000 } });
  assert.deepEqual(Object.keys(link.params), ['product', 'amount']);
  assert.ok(!ISO_DATE.test(JSON.stringify(link)), 'без даты');
  assert.deepEqual(S.productLink(p, 'installment').params, { product: 'installment', amount: 60000 });
  assert.equal(S.productLink(p, 'move'), null, 'у своих денег продукта банка нет');
  const pd = payday(rich(), '2026-11-10');
  assert.deepEqual(S.productLink(pd, 'save', 12000).params, { product: 'savings_account', amount: 12000 });
  assert.equal(S.productLink(purchase(rich(), 30000, '2026-11-20'), 'credit_card'), null, 'скрытый вариант — без ссылки');
  const inp = S.purchaseScenarioInput(rich(), { amount: 60000, date: '2026-11-20' });
  const allowedKeys = ['today', 'amount', 'date', 'purpose', 'balance', 'days', 'horizonEnd', 'bankBalance', 'bankDays', 'spendHistory', 'savings', 'useSavings', 'products', 'risk', 'history', 'consent', 'mode', 'basis', 'statementOffers', 'ownExtra', 'rules'];
  assert.deepEqual(Object.keys(inp).filter((k) => !allowedKeys.includes(k)), []);
  assert.ok(['purchase', 'subscription'].includes(inp.purpose));
  for (const k of ['name', 'title', 'what', 'category', 'merchant', 'goal']) assert.equal(p[k], undefined);
});

// ---------------------------------------------------------------------
// ТС-3: слова расчёта
// ---------------------------------------------------------------------
/** Тексты строк из таблиц Markdown: | `ключ` | текст | (у причин — | `код` | `ключ` | текст |). */
function tableTexts(md) {
  const out = new Map();
  for (const line of md.split('\n')) {
    if (!line.startsWith('|')) continue;
    const cells = line.split('|').slice(1, -1).map((c) => c.trim());
    const key = cells.map((c) => (c.match(/^`((?:scenario|purchase|consent\.offers|toast\.scenario)\.[a-z0-9_.]+)`$/) || [])[1]).find(Boolean);
    if (key) out.set(key, cells[cells.length - 1]);
  }
  return out;
}

test('ТС-3: тексты scenario.* без стоп-слов и «!»; у всех строк модуля есть тексты в защите данных (9.4–9.5)', () => {
  assert.deepEqual(S.wordingIssues('Рекомендуем: лучшее предложение, одобрено!'), ['рекоменд', 'лучш', 'одобрен', '!']);
  assert.deepEqual(S.wordingIssues('Выгоднее всего — оформить сейчас', { credit: true }), ['выгодн', 'сейчас']);
  assert.deepEqual(S.wordingIssues('Предодобренный лимит уже ждёт'), ['предодобрен', 'уже ждет']);
  assert.deepEqual(S.wordingIssues('Это расчёт по вашему прогнозу, а не совет: решаете вы.'), []);
  assert.deepEqual(S.wordingIssues('Можно отложить — останется 12 000 ₽'), [], 'основа ловит слово с начала, а не внутри');
  const texts = tableTexts(readText('../../docs/analytics/data-protection.md'));
  const copyPath = new URL('../copy.md', import.meta.url);
  const copy = existsSync(copyPath) ? tableTexts(readFileSync(copyPath, 'utf8')) : new Map();
  for (const [key, text] of [...texts, ...copy]) {
    if (!/^(scenario|purchase|toast\.scenario)\./.test(key)) continue;
    // слова срочности проверяем у строк кредитного предложения; у строк отказа (credit.none) — общий стоп-лист
    const credit = /^scenario\.(credit|card|inst)\./.test(key) && !key.startsWith('scenario.credit.none');
    assert.deepEqual(S.wordingIssues(text, { credit }), [], key);
  }
  const required = S.SCENARIO_LINE_KEYS.filter((k) => !S.SCENARIO_DESIGN_LINES.includes(k));
  assert.deepEqual(required.filter((k) => !texts.has(k)), [], 'строки без текста в docs/analytics/data-protection.md, 9.4–9.5');
  assert.match(texts.get('scenario.credit.study'), /^Изучите все условия кредита \(займа\)/);
  assert.equal(texts.get('scenario.credit.risk'), 'Оценивайте свои финансовые возможности и риски');
  // строки, которые возвращает модуль, — только из списка SCENARIO_LINE_KEYS
  const used = new Set();
  const collect = (sc) => {
    for (const k of sc.lines) used.add(k);
    for (const v of sc.variants) for (const k of v.lines || []) used.add(k);
    for (const h of sc.hidden || []) if (h.none) { used.add(h.none.line); used.add(h.none.reasonLine); }
  };
  [payday(rich(), '2026-11-10'), payday(rich(), '2026-11-10', { savings: { has: false, balance: 0, rate: 0.14 } }), purchase(rich(), 60000, '2026-11-20'),
    purchase(demo(), 30000, '2026-11-20'), S.purchaseScenario(clean({ consent: { offers: true, version: 1 } })), S.purchaseScenario(clean({ date: '2026-10-14' })),
    S.purchaseScenario(clean({ mode: 'statements' })), S.purchaseScenario(clean({ amount: 5000000 })), S.purchaseScenario(clean(withCard({ serviceFee: 99 })))].forEach(collect);
  assert.deepEqual([...used].filter((k) => !S.SCENARIO_LINE_KEYS.includes(k)), []);
});

// ---------------------------------------------------------------------
// Покупка: own или move, save, keep (СЦ-26)
// ---------------------------------------------------------------------
test('own — свои деньги к желаемой дате; move — с даты, когда их хватит, сколько не хватает; вне прогноза — move.beyond', () => {
  const own = S.purchaseScenario(clean({ date: '2027-01-20' }));
  const o = variant(own, 'own');
  assert.equal(o.date, '2027-01-20');
  assert.deepEqual(o.lines, ['scenario.own']);
  assert.ok(o.ifBought.balance >= own.buffer, 'после покупки — не ниже запаса до конца прогноза');
  assert.equal(variant(own, 'move'), undefined);
  const sc = S.purchaseScenario(clean());
  const mv = variant(sc, 'move');
  assert.equal(mv.date, '2026-12-10', 'хватит с зарплаты 10 декабря');
  assert.ok(mv.short > 0);
  assert.ok(mv.ifBought.balance >= sc.buffer);
  assert.deepEqual(mv.lines, ['scenario.move']);
  const far = variant(S.purchaseScenario(clean({ amount: 5000000 })), 'move');
  assert.equal(far.date, null);
  assert.equal(far.beyond, true);
  assert.deepEqual(far.lines, ['scenario.move.beyond']);
  assert.equal(variant(purchase(rich(), 60000, '2026-11-20'), 'move').date, '2026-12-17', 'демо: свои деньги — с отпускных');
});

test('save — только если план выходит к желаемой дате; к выплате после неё он повторял бы move (СЦ-26)', () => {
  const target = variant(S.purchaseScenario(clean({ date: '2027-03-20' })), 'save');
  assert.equal(target.date, '2027-03-20');
  assert.ok(target.payouts > 1 && target.perPayout * target.payouts >= 80000);
  assert.ok(target.dates.every((d) => d > '2026-10-11' && d <= '2027-03-20'));
  assert.ok(target.interest > 0, 'доход на счёте');
  assert.ok(target.lines.includes('scenario.save.plan') && target.lines.includes('scenario.save.rate'));
  // к 5 декабря не успеть; к зарплате 10 декабря план вышел бы, но с 10 декабря хватает и своих денег — это move
  const dec5 = S.purchaseScenario(clean({ date: '2026-12-05' }));
  assert.equal(variant(dec5, 'save'), undefined);
  assert.equal(variant(dec5, 'move').date, '2026-12-10');
  assert.equal(variant(S.purchaseScenario(clean()), 'save'), undefined, 'к 20 ноября не успеть — только move');
  // план годится — значит, в эту дату хватает и своих денег: own есть всегда, когда есть save
  for (const d of ['2026-12-20', '2027-01-20', '2027-03-20', '2027-06-20']) {
    const sc = S.purchaseScenario(clean({ date: d }));
    if (variant(sc, 'save')) assert.equal(sc.variants[0].id, 'own', d);
  }
  assert.equal(variant(purchase(rich(), 60000, '2026-11-20'), 'save'), undefined);
  // без продукта банка — «откладывать» на карте, без ставки и ссылки
  const noProduct = variant(S.purchaseScenario(clean({ date: '2027-03-20', savings: { has: false, balance: 0, rate: 0.12 }, consent: { offers: false } })), 'save');
  assert.equal(noProduct.product, null);
  assert.equal(noProduct.interest, 0);
  assert.deepEqual(noProduct.lines, ['scenario.save.plan', 'scenario.save.reserve']);
});

test('keep у покупки — «Пока не решать»: самый низкий остаток на том же отрезке, что у своих денег, — с желаемой даты до конца календаря; разница минимумов — ровно сумма покупки', () => {
  const inp = S.purchaseScenarioInput(rich(), { amount: 60000, date: '2026-11-20' });
  const k = variant(S.purchaseScenario(inp), 'keep');
  assert.equal(inp.horizonEnd, '2026-12-31');
  assert.equal(k.until, inp.horizonEnd, 'конец отрезка — последний день календаря');
  const days = inp.days.filter((d) => d.date >= '2026-11-20' && d.date <= inp.horizonEnd);
  const low = days.reduce((m, d) => (d.balance < m.balance ? d : m));
  assert.deepEqual(k.low, { date: low.date, balance: Math.round(low.balance) });
  // строка называет дату самого низкого дня, а не конец отрезка
  assert.deepEqual(k.lines, ['scenario.keep.purchase', 'scenario.keep.effect_low']);
  assert.equal(k.amount, 0);
  // клиент с запасом, 3 000 ₽ 20 октября: «Свои деньги» и «Пока не решать» отличаются ровно на 3 000 ₽ (было 68 361 ₽)
  const reserve = { ...demo(), settings: { balance: 120000 } };
  const p = purchase(reserve, 3000, '2026-10-20');
  const own = variant(p, 'own');
  assert.deepEqual(variant(p, 'keep').low, { date: '2026-12-16', balance: 32526 });
  assert.deepEqual(own.ifBought, { date: '2026-12-16', balance: 29526 });
  assert.equal(variant(p, 'keep').low.balance - own.ifBought.balance, 3000);
});

test('Покупка: дата переноса и даты строк своих денег — не позже конца календаря; нет даты в нём — «не хватит» без кнопки', () => {
  const base = demo();
  const reserve = { ...demo(), settings: { balance: 120000 } };
  const iso = /20\d\d-\d\d-\d\d/g;
  for (const [name, st] of [['базовый', base], ['с запасом', reserve]]) {
    for (const [amount, date] of [[3000, '2026-10-20'], [50000, '2026-12-10'], [60000, '2026-11-20']]) {
      const inp = S.purchaseScenarioInput(st, { amount, date });
      const p = S.purchaseScenario(inp);
      const free = p.variants.filter((v) => ['own', 'move', 'save', 'keep'].includes(v.id));
      // все даты вариантов на свои деньги и «Пока не решать» — в календаре: позже 31 декабря запланировать некуда
      for (const v of free) for (const d of JSON.stringify(v).match(iso) || []) assert.ok(d <= inp.horizonEnd, `${name}, ${amount} ₽ ${date}: ${v.id} — ${d}`);
      if (p.baselineShort) assert.ok(p.baselineShort.date <= inp.horizonEnd);
      const mv = variant(p, 'move');
      if (mv && mv.beyond) {
        assert.equal(mv.date, null, 'даты переноса нет');
        assert.equal(mv.until, inp.horizonEnd, '«До 31 декабря своих денег не хватит»');
        assert.deepEqual(mv.lines, ['scenario.move.beyond']);
      }
    }
  }
  // базовый клиент: в пределах календаря своих на 50 000 ₽ не хватит (раньше расчёт уходил в ноябрь 2027)
  const b = variant(purchase(base, 50000, '2026-12-10'), 'move');
  assert.equal(b.beyond, true);
  // клиент с запасом: перенос на отпускные 17 декабря — в календаре
  assert.equal(variant(purchase(reserve, 50000, '2026-12-10'), 'move').date, '2026-12-17');
  // желаемая дата позже календаря — клиент выбрал её сам: отрезок до конца ряда, как раньше
  const far = S.purchaseScenarioInput(reserve, { amount: 3000, date: '2027-02-10' });
  const kf = variant(S.purchaseScenario(far), 'keep');
  assert.equal(kf.until, far.days[far.days.length - 1].date);
});

// ---------------------------------------------------------------------
// ТС-4, ТС-7, ТС-8, ТС-20: кредитные варианты покупки
// ---------------------------------------------------------------------
test('ТС-7: матрица СЦ-27 — при всех условиях карта есть; при нарушении одного — скрыта, первая причина — это условие', () => {
  const ok = S.purchaseScenario(clean());
  assert.ok(variant(ok, 'credit_card') && variant(ok, 'installment'));
  assert.equal(ok.credit.offered, true);
  assert.deepEqual(ok.hidden, []);
  const cases = [
    ['no_offers_consent', clean({ consent: { offers: false } })],
    ['no_offers_consent', clean({ consent: { offers: true, version: 1 } })],
    ['not_bank_data', clean({ mode: 'statements' })],
    ['no_bank_forecast', clean({ basis: 'bank_statement' })],
    ['statement_basis', clean({ basis: 'bank_statement', bankBalance: 200000, bankDays: synth({ start: 200000 }) })],
    ['subscription', clean({ purpose: 'subscription' })],
    ['small_amount', clean({ amount: 30000 })],
    ['own_enough', clean({ date: '2026-12-15' })],
    ['overdue', clean({ risk: { overdue12m: true, debtPayments: 0, income: 110000 } })],
    ['chronic_shortfall', clean({ history: [{ month: '2026-07', net: -5000 }, { month: '2026-08', net: 10000 }, { month: '2026-09', net: -2000 }] })],
    ['forecast_shortfall', clean({ days: synth({ extra: [{ date: '2027-01-05', amount: -100000 }] }) })],
    ['long_repayment', clean({}, { daily: 2000 })],
    ['high_load', clean({ risk: { overdue12m: false, debtPayments: 30000, income: 110000 } })],
    ['not_available', clean({ products: { installment: { ...INSTALLMENT }, card: null } })],
    ['over_limit', clean(withCard({ limit: 70000 }))],
  ];
  for (const [code, inp] of cases) {
    const sc = S.purchaseScenario(inp);
    const card = hidden(sc, 'credit_card');
    assert.equal(sc.ok, true, code);
    assert.equal(variant(sc, 'credit_card'), undefined, code);
    assert.ok(card, code);
    assert.equal(card.reasons[0], code, `${code}: ${card.reasons.join(',')}`);
    assert.ok(sc.credit.hidden.includes('credit_card'));
    assert.deepEqual(S.checkScenario(sc), [], code);
    assert.deepEqual(Object.keys(card).sort(), ['id', 'kind', 'none', 'reasons'], 'у скрытого варианта нет ни продукта, ни условий');
    if (['no_offers_consent', 'not_bank_data', 'statement_basis', 'no_bank_forecast'].includes(code)) assert.deepEqual(card.reasons, [code], 'причина одна (СЦ-39)');
    if (code === 'no_offers_consent') assert.equal(card.none, null);
    else assert.equal(card.none.reasonLine, S.CREDIT_NONE_LINES[code], 'строка scenario.credit.none называет первую причину');
  }
  assert.deepEqual(hidden(S.purchaseScenario(clean({ amount: 30000 })), 'credit_card').none.params, { threshold: 50000 });
  assert.deepEqual(hidden(S.purchaseScenario(clean({}, { daily: 2000 })), 'credit_card').none.params, { n: 3 });
  // хроническая нехватка — нет и рассрочки (СЦ-29): только свои деньги с датой, «копить» и «пока не решать»
  const chronic = S.purchaseScenario(cases.find((c) => c[0] === 'chronic_shortfall')[1]);
  assert.deepEqual(hidden(chronic, 'installment').reasons, ['chronic_shortfall']);
  assert.deepEqual(chronic.variants.filter((v) => v.kind === 'credit'), []);
  assert.ok(variant(chronic, 'move').date, 'свои деньги — с датой, когда хватит');
  // у рассрочки свои причины: продукта нет, платежи не по силам
  assert.equal(hidden(S.purchaseScenario(cases.find((c) => c[0] === 'not_available')[1]), 'installment'), undefined, 'рассрочка есть, если нет только карты');
  assert.deepEqual(hidden(S.purchaseScenario(clean({ products: { installment: null, card: { ...CARD } } })), 'installment').reasons, ['not_available']);
  const poor = S.purchaseScenario(clean({ amount: 150000 }, { start: 80000, daily: 2500 }));
  assert.equal(hidden(poor, 'installment').reasons[0], 'unaffordable');
  // при высокой нагрузке рассрочка доступна на сроке, где нагрузка в пределах порога; срок не выбран заранее
  const load = S.purchaseScenario(cases.find((c) => c[0] === 'high_load')[1]);
  const inst = variant(load, 'installment');
  assert.ok(inst);
  assert.equal(inst.options.find((o) => o.months === 3).ok, false);
  assert.equal(inst.options.find((o) => o.ok).months, 6);
  assert.equal(inst.overpay, inst.options.find((o) => o.months === 6).overpay, 'для порядка — меньшая переплата доступных сроков');
  assert.equal(inst.months, undefined, 'срока по умолчанию нет');
});

test('С согласием «Учитывать выписки и мои планы» кредит под покупку считается по прогнозу с выпиской — предварительно, рядом свои деньги', () => {
  const sc = S.purchaseScenario(clean({ basis: 'bank_statement', bankBalance: 40000, bankDays: synth(), statementOffers: true }));
  assert.equal(sc.ok, true);
  assert.ok(!sc.credit.reasons.includes('statement_basis'), 'выписка с согласием кредит не убирает');
  if (sc.credit.offered) assert.equal(sc.credit.preliminary, true, 'расчёт по выписке — предварительный');
  assert.ok(sc.lines.includes('scenario.why.statement_on') && !sc.lines.includes('scenario.why.statement'), '«Почему я это вижу»: учитываются выписки, «Мои деньги» и план — расчёт предварительный');
  assert.ok(variant(sc, 'own') || variant(sc, 'move') || sc.variants.some((v) => v.kind !== 'credit'), 'бесплатный вариант рядом');
  assert.deepEqual(S.checkScenario(sc), []);
  assert.notEqual(sc.credit.bankOnly, true);
  // без согласия кредит считается только по данным банка: не предварительный, с пометкой «по данным банка»
  const off = S.purchaseScenario(clean({ basis: 'bank_statement', bankBalance: 40000, bankDays: synth(), statementOffers: false }));
  assert.equal(off.credit.offered, true);
  assert.equal(off.credit.bankOnly, true);
  assert.notEqual(off.credit.preliminary, true);
  assert.deepEqual(S.checkScenario(off), []);
});

test('СЦ-30, без согласия на учёт выписок: кредит под покупку считается только по данным банка; по ним своих хватает — кредита нет (statement_basis)', () => {
  assert.ok(variant(S.purchaseScenario(clean()), 'credit_card'), 'без выписки карта есть');
  const worse = synth({ extra: [{ date: '2027-01-05', amount: -100000 }] });
  // прогноз без выписок такой же, как без выписки: кредит тот же, с пометкой «по данным банка»
  const plain = S.purchaseScenario(clean());
  for (const inp of [
    clean({ basis: 'bank_statement', bankBalance: 40000, bankDays: synth() }),
    // с выпиской в прогнозе клиента минус глубже, а кредит считается по данным банка — условия те же, что без выписки
    clean({ basis: 'bank_statement', days: worse, bankBalance: 40000, bankDays: synth() }),
  ]) {
    const sc = S.purchaseScenario(inp);
    assert.equal(sc.ok, true);
    assert.equal(sc.credit.offered, true);
    assert.equal(sc.credit.bankOnly, true);
    assert.notEqual(sc.credit.preliminary, true);
    assert.deepEqual(variant(sc, 'installment').options.map((o) => [o.months, o.monthly, o.overpay]), variant(plain, 'installment').options.map((o) => [o.months, o.monthly, o.overpay]), 'условия — по данным банка');
    assert.ok(sc.lines.includes('scenario.why.statement'));
    assert.ok(variant(sc, 'own') || variant(sc, 'move'), 'бесплатный вариант рядом');
    assert.deepEqual(S.checkScenario(sc), []);
  }
  // по данным банка своих денег к дате хватает — кредита нет, причина одна; свои деньги — по прогнозу со всеми данными
  for (const inp of [
    clean({ basis: 'bank_statement', bankBalance: 200000, bankDays: synth({ start: 200000 }) }),
    clean({ basis: 'bank_statement', days: worse, bankBalance: 200000, bankDays: synth({ start: 200000 }) }),
  ]) {
    const sc = S.purchaseScenario(inp);
    assert.equal(sc.ok, true, 'расчёт на свои деньги остаётся');
    assert.deepEqual(sc.variants.filter((v) => v.kind === 'credit'), []);
    assert.equal(sc.credit.offered, false);
    assert.deepEqual(sc.credit.reasons, ['statement_basis']);
    assert.equal(sc.credit.statementsChecked, false);
    assert.equal(sc.chronic, null, 'кредитные условия не считаются');
    for (const id of ['credit_card', 'installment']) {
      assert.deepEqual(hidden(sc, id).reasons, ['statement_basis'], id);
      assert.equal(hidden(sc, id).none.reasonLine, 'scenario.credit.none.statement', id);
    }
    assert.ok(sc.lines.includes('scenario.credit.none'));
    assert.ok(variant(sc, 'own') || variant(sc, 'move'));
    assert.deepEqual(S.checkScenario(sc), []);
    assert.deepEqual(S.scenarioShownEvents(sc).filter((e) => e.name === 'scenario_card_hidden').map((e) => e.params.reason), ['statement', 'statement']);
  }
  // прогноза только по данным банка нет — кредит не считается
  assert.deepEqual(S.purchaseScenario(clean({ basis: 'bank_statement' })).credit.reasons, ['no_bank_forecast']);
});

test('ТС-4 и ТС-8: строки карты и рассрочки, ПСК раньше ставки, одна строка стоимости, переплата, свободные деньги по месяцам', () => {
  const sc = S.purchaseScenario(clean());
  const card = variant(sc, 'credit_card');
  const inst = variant(sc, 'installment');
  for (const c of [card, inst]) {
    assert.ok(c.lines.indexOf('scenario.credit.psk') < c.lines.indexOf('scenario.credit.rate'), 'ПСК раньше ставки');
    for (const k of ['scenario.credit.study', 'scenario.credit.risk', 'scenario.credit.decision', 'scenario.credit.terms']) assert.ok(c.lines.includes(k), k);
    assert.equal(c.decision, 'after_application');
    assert.deepEqual(c.pskRange, [29, 29], 'диапазон ПСК без условий продукта — равен ставке (СД-10, условно)');
    assert.equal(c.pskConditional, true);
    assert.equal(c.product.deeplink, S.SCENARIO_LINKS[c.id]);
  }
  // карта: долг закрывается из свободных денег в льготный период
  assert.equal(card.graceEnd, M.addDays('2026-11-20', 49));
  assert.equal(card.plan.withinGrace, true);
  assert.equal(card.plan.payments.reduce((s, x) => s + x.amount, 0), 80000);
  assert.ok(card.plan.payments.every((x) => x.date > '2026-11-20' && x.amount % 100 === 0));
  assert.equal(card.noOverpay, true);
  assert.equal(card.overpay, 0);
  assert.equal(card.late.overpay, Math.ceil((80000 * 0.29 * 50) / 365), 'если не вернуть — проценты за льготный период на всю сумму');
  assert.ok(card.late.overpay > 0);
  assert.equal(card.interest, null);
  assert.deepEqual(card.lines.slice(2, 5), ['scenario.card.free', 'scenario.card.late', 'scenario.card.grace_on']);
  assert.ok(card.lines.includes('scenario.card.min') && card.lines.includes('scenario.card.wait'));
  assert.equal(card.minPayment, 4000);
  // строка о свободных деньгах = разница прогнозов «без карты» и «с картой» по месяцам
  const series = [{ date: '2026-10-11', balance: 40000 }, ...clean().days];
  let paid = 0, j = 0;
  const pays = card.plan.payments;
  const after = series.map((d) => { while (j < pays.length && pays[j].date <= d.date) { paid += pays[j].amount; j++; } return { date: d.date, balance: d.balance - paid }; });
  const before = new Map(S.monthlyFree(series).map((m) => [m.month, m.free]));
  const withPay = new Map(S.monthlyFree(after).map((m) => [m.month, m.free]));
  for (const m of card.monthly) {
    assert.equal(m.freeBefore, before.get(m.month));
    assert.equal(m.freeAfter, withPay.get(m.month), m.month);
    assert.equal(m.freeBefore - m.freeAfter, m.payment);
  }
  const paidMonths = card.monthly.filter((m) => m.payment > 0);
  assert.equal(card.nextMonths.n, paidMonths.length);
  assert.equal(card.nextMonths.perMonth, Math.ceil(paidMonths.reduce((s, m) => s + m.payment, 0) / paidMonths.length / 100) * 100);
  assert.ok(card.typicalFree > 0);
  // «Без переплаты» — только без платы за обслуживание; иначе — «Без процентов» и плата в рублях
  const fee = variant(S.purchaseScenario(clean(withCard({ serviceFee: 99 }))), 'credit_card');
  assert.equal(fee.noOverpay, false);
  assert.ok(fee.lines.includes('scenario.card.nointerest') && !fee.lines.includes('scenario.card.free'));
  assert.equal(fee.overpay, fee.feeTotal);
  assert.ok(fee.feeTotal >= 99);
  // долг не закрыть в льготный период, но за три месяца: строка стоимости — проценты по плану, в рублях
  const slow = variant(S.purchaseScenario(clean(withCard({ graceDays: 10 }))), 'credit_card');
  assert.equal(slow.plan.withinGrace, false);
  assert.equal(slow.plan.short, true);
  assert.equal(slow.lines[2], 'scenario.card.interest');
  assert.ok(!slow.lines.includes('scenario.card.late') && !slow.lines.includes('scenario.card.free'));
  assert.deepEqual(slow.interest, { date: slow.plan.paidOff, overpay: slow.overpay });
  assert.ok(slow.overpay > 0);
  assert.equal(slow.late, null);
  // проверка карточки ловит лишнюю или чужую строку стоимости
  assert.ok(S.checkScenario({ ...sc, variants: sc.variants.map((v) => (v.id === 'credit_card' ? { ...v, lines: [...v.lines, 'scenario.card.interest'] } : v)) }).includes('cost_line:credit_card'));
  // рассрочка: сроки списком, у каждого — платёж, переплата, ПСК и свободные деньги по месяцам с рассрочкой
  assert.deepEqual(inst.options.map((o) => o.months), [3, 6, 12]);
  for (const o of inst.options) {
    const t = M.installmentTerms(80000, 0.29, o.months, '2026-11-20');
    assert.equal(o.monthly, t.monthly);
    assert.equal(o.overpay, t.overpay);
    assert.ok(o.overpay > 0 && o.ok);
    assert.deepEqual(o.nextMonths, { n: o.months, perMonth: o.monthly });
    for (const m of o.freeByMonth) assert.equal(m.freeBefore - m.freeAfter, m.payment);
  }
  assert.equal(inst.overpay, inst.options[0].overpay);
  assert.deepEqual(inst.lines, ['scenario.credit.psk', 'scenario.credit.rate', 'scenario.inst.terms', 'scenario.inst.next', 'scenario.credit.study', 'scenario.credit.risk', 'scenario.credit.decision', 'scenario.credit.terms']);
});

test('ТС-20: срок передачи денег по карте — по лимиту: до 200 000 ₽ включительно — 4 часа, больше — 48; покупка 60 000 ₽ при лимите 300 000 ₽ — 48 часов', () => {
  const wealthy = { start: 20000, salary: 150000, advance: 120000 };
  const risk = { overdue12m: false, debtPayments: 0, income: 270000 };
  const at = (amount, limit) => variant(S.purchaseScenario(clean({ amount, date: '2026-10-20', products: { installment: null, card: { ...CARD, limit } }, risk }, wealthy)), 'credit_card');
  for (const [amount, limit, hours] of [[60000, 300000, 48], [60000, 200000, 4], [200000, 200000, 4], [200000, 250000, 48]]) {
    const c = at(amount, limit);
    assert.ok(c, `${amount}/${limit}`);
    assert.equal(c.wait.hours, hours, `${amount}/${limit}`);
    assert.ok(c.lines.includes('scenario.card.wait'));
  }
  assert.equal(variant(purchase(rich(), 60000, '2026-11-20'), 'credit_card').wait.hours, 4, 'демо: лимит 80 000 ₽');
  // проверка карточки ловит срок не по лимиту
  const sc = S.purchaseScenario(clean({ amount: 60000, date: '2026-10-20', products: { installment: null, card: { ...CARD, limit: 300000 } }, risk }, wealthy));
  assert.deepEqual(S.checkScenario(sc), []);
  const wrong = { ...sc, variants: sc.variants.map((v) => (v.id === 'credit_card' ? { ...v, wait: { hours: 4 } } : v)) };
  assert.ok(S.checkScenario(wrong).includes('wait:credit_card'));
});

test('ТС-20, СЦ-37: срок передачи денег по лимиту — меньше 50 000 ₽ строки нет, 13 000 → 0, 60 000 → 4 часа, 300 000 → 48 часов', () => {
  for (const [limit, hours] of [[13000, 0], [49999, 0], [50000, 4], [60000, 4], [200000, 4], [200001, 48], [300000, 48], [0, 0], [null, 0], ['', 0]]) {
    assert.equal(S.creditWaitHours(limit), hours, String(limit));
  }
  // демо: кредитный лимит к нехватке 1–9 ноября — 13 000 ₽, срока нет; у карты к покупке лимит 80 000 ₽ — 4 часа
  const lim = M.offers(demo()).groups.flatMap((g) => g.offers).find((o) => o.type === 'limit');
  assert.equal(lim.limit, 13000);
  assert.equal(S.creditWaitHours(lim.limit), 0);
  assert.equal(S.creditWaitHours(ctx.preapproved.credit_card.amount), 4);
});

test('Демо-покупка 60 000 ₽ к 20 ноября: при минусе в прогнозе кредита нет; с доходом 180 000 ₽ — карта и рассрочка рядом со своими деньгами', () => {
  const base = purchase(demo(), 60000, '2026-11-20');
  assert.deepEqual(base.credit.gate, ['forecast_shortfall'], 'минус 1 ноября');
  assert.equal(base.credit.offered, false);
  assert.deepEqual(ids(base), ['move', 'keep']);
  assert.ok(base.lines.includes('scenario.credit.none'));
  assert.deepEqual(base.hidden.map((h) => [h.id, h.none.reasonLine]), [['installment', 'scenario.credit.none.shortfall'], ['credit_card', 'scenario.credit.none.shortfall']]);
  const sc = purchase(rich(), 60000, '2026-11-20');
  assert.deepEqual(ids(sc), ['move', 'keep', 'credit_card', 'installment']);
  const mv = variant(sc, 'move'), card = variant(sc, 'credit_card'), inst = variant(sc, 'installment');
  assert.equal(mv.date, '2026-12-17', 'свои деньги — с отпускных');
  assert.ok(mv.short > 0);
  assert.equal(card.limit, 80000, 'лимит — у предодобренного кредитного лимита демо');
  assert.equal(card.conditional, true);
  assert.equal(card.plan.withinGrace, true);
  assert.equal(card.overpay, 0);
  assert.ok(card.load <= 0.5);
  assert.equal(inst.options[0].months, 3);
  assert.equal(inst.options[0].monthly, M.installmentTerms(60000, LIM, 3, '2026-11-20').monthly);
  assert.deepEqual(S.checkScenario(sc), []);
  assert.equal(hidden(purchase(rich(), 150000, '2026-11-20'), 'credit_card').reasons[0], 'over_limit', 'больше лимита 80 000 ₽');
  assert.deepEqual(hidden(purchase(rich(), 80000, '2027-01-15'), 'credit_card').reasons, ['own_enough']);
});

// ---------------------------------------------------------------------
// ТС-5, ТС-10, ТС-17 – ТС-19, ТС-21: накопления и режимы
// ---------------------------------------------------------------------
test('ТС-5: доход на счёте — по правилу начисления и ставке accounts[].rate; на минимальный остаток — своя строка, без «вернуть в любой момент»', () => {
  assert.equal(S.depositInterest(20000, '2026-11-10', '2026-12-10', { rate: 0.14, accrual: 'daily' }), Math.round((20000 * 0.14 * 30) / 365));
  assert.equal(S.depositInterest(20000, '2026-11-10', '2026-12-10', { rate: 0.14, accrual: 'monthly_min' }), 0, 'ноябрь неполный, декабрь не закончился');
  assert.equal(S.depositInterest(20000, '2026-11-10', '2027-01-31', { rate: 0.14, accrual: 'monthly_min' }), Math.round((20000 * 0.14 * 62) / 365));
  assert.equal(api.accounts.find((a) => a.type === 'savings_account').rate, 0.0826, 'ставка демо — база финансовой модели (Д11), условно');
  const daily = payday(rich(), '2026-11-10');
  const save = variant(daily, 'save');
  assert.ok(save.lines.includes('scenario.save.accrual.daily') && save.lines.includes('scenario.save.withdraw'));
  assert.equal(save.interest.rate, SAV);
  const min = payday(rich(), '2026-11-10', { savings: { accrual: 'monthly_min', withdrawAnytime: true } });
  const sm = variant(min, 'save');
  assert.ok(sm.lines.includes('scenario.save.accrual.min'));
  assert.ok(!sm.lines.includes('scenario.save.withdraw'), 'снятие уменьшает проценты');
  assert.equal(min.returnAnytime, false);
  assert.equal(sm.interest.amount, 0);
  assert.equal(sm.interest.perMonth, Math.round((min.suggested * SAV * 31) / 365), 'за первый полный месяц — декабрь');
  assert.equal(sm.interest.conditional, false, 'правило начисления пришло из условий продукта');
  const noWithdraw = variant(payday(rich(), '2026-11-10', { savings: { withdrawAnytime: false } }), 'save');
  assert.ok(!noWithdraw.lines.includes('scenario.save.withdraw'));
});

test('ТС-10 и СЦ-24: свой счёт — без согласия; новый счёт, рассрочка и карта — только с согласием версии 2; без счёта и согласия — save без продукта', () => {
  for (const extra of [{ offersConsent: false }, { offersConsent: null }, { offersConsent: true, offersConsentVersion: 1 }]) {
    const pd = payday(rich(extra), '2026-11-10');
    assert.equal(pd.show, true, 'перевод на свой счёт работает без согласия');
    assert.equal(variant(pd, 'save').product.opens, false);
    assert.equal(pd.consentOffers, false);
    const p = purchase(rich(extra), 60000, '2026-11-20');
    assert.equal(p.credit.offered, false);
    assert.deepEqual(p.credit.reasons, ['no_offers_consent']);
    assert.deepEqual(p.variants.filter((v) => v.kind === 'credit'), []);
    assert.ok(p.hidden.every((h) => h.none === null && h.reasons.length === 1));
    assert.equal(p.credit.hint, extra.offersConsent === true ? 'consent.offers.update' : 'consent.offers.off_hint');
    assert.ok(p.lines.includes(p.credit.hint) && !p.lines.includes('scenario.credit.none'), 'без согласия — строка о согласии, а не причины');
    if (p.credit.hint === 'consent.offers.update') assert.ok(p.lines.includes('consent.offers.update_btn'));
  }
  const noAccount = { savings: { has: false, balance: 0, rate: 0.14 } };
  const open = payday(rich(), '2026-11-10', noAccount);
  assert.equal(open.show, true);
  assert.equal(variant(open, 'save').product.opens, true);
  assert.ok(variant(open, 'save').lines.includes('scenario.save.terms') && variant(open, 'save').lines.includes('scenario.save.open'));
  assert.deepEqual(S.checkScenario(open), []);
  // без счёта и без согласия — расчёт без продукта банка: сколько можно не трогать до следующей выплаты
  const reserve = payday(rich({ offersConsent: false }), '2026-11-10', noAccount);
  assert.equal(reserve.show, true);
  const rs = variant(reserve, 'save');
  assert.equal(rs.product, null);
  assert.equal(rs.interest, null);
  assert.equal(rs.until, '2026-12-10');
  assert.equal(rs.leftOnCard, reserve.start, 'деньги остаются на карте');
  assert.deepEqual(rs.lines, ['scenario.save.reserve', 'scenario.save.share']);
  assert.equal(S.productLink(reserve, 'save'), null, 'ни счёта, ни ставки, ни ссылки');
  assert.deepEqual(S.checkScenario(reserve), []);
  assert.equal(payday(rich(), '2026-11-10', { savings: { has: false, balance: 0, rate: 0 } }).variants[0].product, null, 'нет условий нового счёта — тоже без продукта');
  const p = purchase(rich({ offersConsent: false }), 80000, '2027-01-15', noAccount);
  assert.equal(variant(p, 'save').product, null, 'новый счёт без согласия не предлагается — план без продукта');
  assert.deepEqual(variant(p, 'save').lines, ['scenario.save.plan', 'scenario.save.reserve']);
  // проверка карточки ловит новый счёт без согласия
  assert.ok(S.checkScenario({ ...open, consentOffers: false }).includes('save:new_account_without_consent'));
});

test('ТС-17 и СЦ-35: долг в банке дороже накопительного счёта — сценария выплаты нет (costly_debt)', () => {
  const debt = payday(rich(), '2026-11-10', { debts: [{ kind: 'limit', balance: 10000, rateApr: LIM }] });
  assert.equal(debt.show, false);
  assert.ok(debt.reasons.includes('costly_debt'));
  assert.equal(payday(rich(), '2026-11-10', { debts: [{ kind: 'installment', balance: 10000, rateApr: 0.05 }] }).show, true, 'долг дешевле счёта: 5 % против 8,26 %');
  // без продукта банка отложенное ничего не приносит — дороже любой долг с процентами
  assert.ok(payday(rich({ offersConsent: false }), '2026-11-10', { savings: { has: false, balance: 0, rate: 0.14 }, debts: [{ kind: 'installment', balance: 10000, rateApr: 0.1 }] }).reasons.includes('costly_debt'));
  // принятая рассрочка на обучение 10 декабря: с этого дня выплаты сценария нет
  const inst = { id: 'installment:2026-12-10', type: 'installment', billId: 'education', date: '2026-12-10', amount: 120000, rate: LIM, ...M.installmentTerms(120000, LIM, 6, '2026-12-10') };
  const st = { ...rich(), products: [inst] };
  for (const d of ['2026-12-10', '2026-12-17', '2026-12-25']) assert.ok(payday(st, d).reasons.includes('costly_debt'), d);
  const nov = payday(st, '2026-11-25');
  assert.ok(!nov.reasons.includes('costly_debt'), 'до рассрочки долга нет');
  assert.ok(nov.canSave > payday(rich(), '2026-11-25').canSave, 'рассрочка освобождает деньги до 10 декабря');
});

test('ТС-18 и СЦ-36: режим «Мои выписки» — сценария выплаты нет, у покупки только свои деньги и «копить» без продукта банка', () => {
  const pure = S.payoutSavingsScenario(synthPayday({ mode: 'statements' }));
  assert.deepEqual(pure.reasons, ['not_bank_data']);
  assert.equal(pure.show, false);
  assert.deepEqual(S.payoutSavingsScenario(synthPayday({ mode: 'manual' })).reasons, ['not_bank_data'], 'ручной ввод — тоже не данные банка');
  const sctx = M.buildStatementsContext(calJson, ctx.asOf);
  const st = M.addStatement(M.initialState(sctx, { offersConsent: true, offersConsentVersion: 2 }), storyCsv);
  assert.equal(S.payoutScenarioInput(st, {}), null, 'выплат банка нет');
  const inp = S.purchaseScenarioInput(st, { amount: 60000, date: M.addDays(ctx.asOf, 30) });
  assert.equal(inp.mode, 'statements');
  assert.equal(inp.products.card, null);
  assert.equal(inp.products.installment, null);
  const sc = S.purchaseScenario(inp);
  assert.equal(sc.ok, true);
  assert.deepEqual(sc.credit.reasons, ['not_bank_data']);
  assert.deepEqual(sc.variants.filter((v) => v.kind === 'credit'), []);
  assert.ok(['own', 'move'].includes(sc.variants[0].id) && variant(sc, 'keep'));
  if (variant(sc, 'save')) assert.equal(variant(sc, 'save').product, null);
  assert.ok(sc.lines.includes('scenario.why.purchase.statements') && !sc.lines.includes('scenario.why.purchase'));
  assert.equal(hidden(sc, 'credit_card').none.reasonLine, 'scenario.credit.none.bank_data');
  assert.deepEqual(S.checkScenario(sc), []);
  const syn = S.purchaseScenario(clean({ mode: 'statements', date: '2027-03-20' }));
  assert.equal(variant(syn, 'save').product, null);
  assert.deepEqual(variant(syn, 'save').lines, ['scenario.save.plan', 'scenario.save.reserve']);
});

test('ТС-19 и СЦ-20: из отпускных — не больше половины выплаты', () => {
  const vac = payday(rich(), '2026-12-17');
  assert.equal(vac.payout.kind, 'vacation_pay');
  assert.equal(vac.payout.amount, 68000);
  assert.equal(vac.show, true);
  assert.equal(vac.canSave, 34000);
  assert.equal(vac.limitedBy, 'vacation_half');
  assert.equal(vac.nextSame, null, 'следующих отпускных в прогнозе нет — окно 31 день');
  const big = S.payoutSavingsScenario(synthPayday({ payout: { date: '2026-11-10', kind: 'vacation_pay', amount: 60000 }, nextSame: null, balance: 200000 }));
  assert.equal(big.canSave, 30000);
  assert.equal(big.limitedBy, 'vacation_half');
});

test('ТС-21 и СЦ-38: платёж от 50 000 ₽ после следующей выплаты того же вида и в пределах 92 дней — в upcoming', () => {
  const base = S.payoutSavingsScenario(synthPayday());
  assert.equal(base.show, true);
  assert.deepEqual(base.upcoming, []);
  assert.ok(!base.lines.includes('scenario.save.upcoming'));
  const at92 = S.payoutSavingsScenario(synthPayday({}, { extra: [{ date: '2027-02-10', amount: -60000 }] }));
  assert.deepEqual(at92.upcoming.map((x) => [x.date, x.amount]), [['2027-02-10', 60000]]);
  assert.ok(at92.lines.includes('scenario.save.upcoming'));
  const at93 = S.payoutSavingsScenario(synthPayday({}, { extra: [{ date: '2027-02-11', amount: -60000 }] }));
  assert.deepEqual(at93.upcoming, []);
  const small = S.payoutSavingsScenario(synthPayday({}, { extra: [{ date: '2027-01-20', amount: -49999 }] }));
  assert.deepEqual(small.upcoming, [], 'меньше 50 000 ₽ — не крупный платёж');
  const inWindow = S.payoutSavingsScenario(synthPayday({}, { extra: [{ date: '2026-12-05', amount: -50000 }] }));
  assert.deepEqual(inWindow.upcoming, [], 'платёж до следующей зарплаты уже в расчёте суммы');
  assert.ok(inWindow.canSave < base.canSave);
  assert.equal(M.diffDays('2026-11-10', '2027-02-10'), 92);
});

test('Минус в прогнозе на 45 дней, мало свободных денег — сценария нет (СЦ-21)', () => {
  const base = S.payoutSavingsScenario(synthPayday());
  assert.equal(base.canSave, 52000);
  assert.equal(base.limitedBy, 'later');
  const short = S.payoutSavingsScenario(synthPayday({}, { extra: [{ date: '2026-12-20', amount: -200000 }] }));
  assert.ok(short.reasons.includes('forecast_shortfall'));
  const low = S.payoutSavingsScenario(synthPayday({ balance: -40000 }, { start: -40000 }));
  assert.ok(low.reasons.includes('low_free'));
  assert.equal(low.show, false);
});

test('ТС-11 и СЦ-30: с выпиской «можно отложить» не больше, чем без неё; кредит под покупку без согласия на учёт выписок — по данным банка', () => {
  const st = M.addStatement(rich(), storyCsv);
  assert.equal(M.basisOf(st), 'bank_statement');
  for (const d of ['2026-11-10', '2026-11-25', '2026-12-17', '2026-12-25']) {
    const withSt = payday(st, d);
    const bankOnly = payday(rich(), d);
    assert.equal(withSt.statementsChecked, true);
    assert.ok(withSt.canSave <= bankOnly.canSave, d);
    assert.ok(withSt.suggested <= bankOnly.suggested, d);
    if (withSt.show) assert.ok(bankOnly.show, `${d}: с выпиской карточка есть, только если она есть и без выписки`);
    if (withSt.show) assert.ok(withSt.lines.includes('scenario.why.statement'));
  }
  const pure = synthPayday();
  const richer = synth({ today: '2026-11-09', start: 20000, salary: 90000 });
  const s1 = S.payoutSavingsScenario({ ...pure, basis: 'bank_statement', days: richer, bankDays: pure.days, bankBalance: 20000 });
  assert.equal(s1.canSave, S.payoutSavingsScenario(pure).canSave, 'подработка в выписке сумму не увеличивает');
  assert.equal(s1.limitedBy, 'bank_only');
  assert.deepEqual(S.payoutSavingsScenario({ ...pure, basis: 'bank_statement' }).reasons, ['no_bank_forecast']);
  for (const [amount, date] of [[60000, '2026-11-20'], [80000, '2027-01-15'], [150000, '2026-11-20']]) {
    const a = purchase(st, amount, date);
    const plain = purchase(rich(), amount, date);
    assert.equal(a.basis, 'bank_statement');
    // без согласия на учёт выписок кредит тот же, что без выписки: считается по данным банка, с пометкой
    const ids = (sc) => sc.variants.filter((v) => v.kind === 'credit').map((v) => [v.id, v.overpay]);
    assert.deepEqual(ids(a), ids(plain), `${amount}: кредит — по данным банка`);
    if (a.credit.offered) assert.equal(a.credit.bankOnly, true, `${amount}: пометка «по данным банка»`);
    assert.notEqual(a.credit.preliminary, true);
    assert.ok(!a.credit.reasons.includes('statement_basis') || !plain.credit.offered);
  }
  assert.ok(purchase(rich(), 60000, '2026-11-20').variants.some((v) => v.kind === 'credit'));
  assert.ok(purchase(st, 60000, '2026-11-20').variants.some((v) => v.kind === 'credit'), 'с выпиской без согласия кредит по данным банка остаётся');
});

// ---------------------------------------------------------------------
// ТС-9: частота показа
// ---------------------------------------------------------------------
test('ТС-9: 60 дней с выплатами — карточка раз в день, только в окне выплаты, после решения не повторяется; пауза; «Не показывать»', () => {
  const st = rich();
  const days = Array.from({ length: 61 }, (_, i) => M.addDays('2026-11-01', i));
  const run = (policy, hook = () => null, until = days[days.length - 1]) => {
    let guard = S.scenarioGuard();
    const log = [];
    for (const d of days) {
      if (d > until) break;
      const h = hook(d, guard);
      if (h) guard = h;
      const inp = S.payoutScenarioInput(st, { date: d, guard });
      if (!inp) continue;
      const sc = S.payoutSavingsScenario(inp);
      if (!sc.show) continue;
      assert.ok(S.scenarioEligibility(guard, { type: sc.type, key: sc.key, date: d, trigger: sc.trigger }).ok);
      guard = S.recordScenario(guard, { type: sc.type, key: sc.key, date: d, trigger: sc.trigger, action: 'shown' });
      log.push({ date: d, key: sc.key, payout: sc.payout.date });
      const act = policy(sc, d, log);
      if (act) guard = S.scenarioAction(guard, sc, { action: act, date: d }).guard;
    }
    return { log, guard };
  };
  // клиент не отвечает: та же карточка — в день выплаты и ещё два дня, не больше одной в день
  const silent = run(() => null).log;
  assert.equal(new Set(silent.map((x) => x.date)).size, silent.length, 'не больше одной карточки в день');
  for (const x of silent) assert.ok(x.date >= x.payout && M.diffDays(x.payout, x.date) <= 2, `${x.key} ${x.date}`);
  assert.equal(silent.filter((x) => x.key === 'salary:2026-11-10').length, 3);
  // перевод: решённая выплата не повторяется, следующие выплаты показываются
  const accept = run(() => 'transfer');
  assert.deepEqual(accept.log.map((x) => x.key), [...new Set(silent.map((x) => x.key))]);
  assert.ok(accept.guard.decided.includes('salary:2026-11-10'));
  // два отказа подряд — пауза 30 дней
  const decline = run(() => 'later');
  assert.deepEqual(decline.log.slice(0, 2).map((x) => x.date), ['2026-11-10', '2026-11-25']);
  assert.ok(decline.log.every((x) => !(x.date > '2026-11-25' && x.date <= '2026-12-25')), 'пауза до 25 декабря включительно');
  const declineNov = run(() => 'later', undefined, '2026-12-01');
  assert.equal(declineNov.guard.types.payday.pausedUntil, '2026-12-25');
  assert.deepEqual(S.scenarioStatus(declineNov.guard, '2026-12-01'), [{ type: 'payday', off: false, paused: true, pausedUntil: '2026-12-25' }]);
  // после паузы — аванс 25 декабря (ещё в окне выплаты 26-го) и зарплата 10 января, выплаченная накануне праздников
  // 30 декабря: два новых отказа — новая пауза на 30 дней
  assert.deepEqual(decline.log.slice(2).map((x) => x.date), ['2026-12-26', '2026-12-30']);
  assert.equal(decline.guard.types.payday.pausedUntil, '2027-01-29');
  // «Не показывать»: карточек нет до включения в «Мои данные»
  const optin = (d, g) => (d === '2026-12-16' ? S.scenarioAction(g, null, { action: 'opt_in', scenario: 'payday', date: d }).guard : null);
  const off = run((sc, d) => (d === '2026-11-10' ? 'opt_out' : 'transfer'), optin);
  assert.deepEqual(off.log.map((x) => x.date), ['2026-11-10', '2026-12-17', '2026-12-25', '2026-12-30']);
  assert.equal(off.guard.types.payday.off, false);
  // расчёт покупки по кнопке — при любом состоянии частоты
  for (const g of [decline.guard, run(() => 'opt_out').guard]) assert.deepEqual(S.scenarioEligibility(g, { type: 'purchase', key: 'purchase', date: '2026-12-01', trigger: 'user' }), { ok: true, reasons: [] });
  // дневной лимит: другая карточка в тот же день — нет, та же — да, на следующий день — да
  const g1 = S.recordScenario(S.scenarioGuard(), { type: 'payday', key: 'salary:2026-11-10', date: '2026-11-10', trigger: 'salary', action: 'shown' });
  assert.deepEqual(S.scenarioEligibility(g1, { type: 'payday', key: 'vacation_pay:2026-11-10', date: '2026-11-10', trigger: 'vacation_pay' }).reasons, ['daily_limit']);
  assert.equal(S.scenarioEligibility(g1, { type: 'payday', key: 'salary:2026-11-10', date: '2026-11-10', trigger: 'salary' }).ok, true);
  assert.equal(S.scenarioEligibility(g1, { type: 'payday', key: 'vacation_pay:2026-11-10', date: '2026-11-11', trigger: 'vacation_pay' }).ok, true);
  // выбор варианта с продуктом обнуляет счётчик отказов
  let g = S.scenarioGuard();
  g = S.recordScenario(g, { type: 'payday', key: 'salary:2026-11-10', date: '2026-11-10', action: 'declined' });
  g = S.recordScenario(g, { type: 'payday', key: 'advance:2026-11-25', date: '2026-11-25', action: 'accepted' });
  g = S.recordScenario(g, { type: 'payday', key: 'salary:2026-12-10', date: '2026-12-10', action: 'dismissed' });
  assert.equal(g.types.payday.pausedUntil, null);
  assert.equal(g.types.payday.declines, 1);
});

test('Хранение частоты (fc.scenarios): решённые выплаты (вид и дата), отказы, конец паузы, «Не показывать» — без сумм и показов дня', () => {
  let g = S.scenarioGuard();
  g = S.recordScenario(g, { type: 'payday', key: 'salary:2026-11-10', date: '2026-11-10', trigger: 'salary', action: 'shown' });
  g = S.recordScenario(g, { type: 'payday', key: 'salary:2026-11-10', date: '2026-11-10', trigger: 'salary', action: 'declined' });
  g = S.recordScenario(g, { type: 'payday', key: 'advance:2026-11-25', date: '2026-11-25', trigger: 'advance', action: 'dismissed' });
  const store = S.scenarioGuardStore(g);
  assert.deepEqual(store, { v: 1, decided: ['salary:2026-11-10', 'advance:2026-11-25'], types: { payday: { declines: 0, pausedUntil: '2026-12-25', off: false } } });
  const back = S.scenarioGuard(JSON.parse(JSON.stringify(store)));
  assert.deepEqual(S.scenarioGuardStore(back), store);
  assert.deepEqual(back.shown, [], 'показы дня — только в памяти');
  assert.deepEqual(S.scenarioGuard({ v: 1, decided: ['salary:2026-11-10', '<script>', 60000], types: { payday: { declines: 'x', off: 'yes' }, other: {} } }).types, { payday: { declines: 0, pausedUntil: null, off: false } });
  // старые решения не копятся: дольше двух месяцев не хранятся
  let h = S.scenarioGuard();
  for (const [k, d] of [['salary:2026-01-10', '2026-01-10'], ['salary:2026-02-10', '2026-02-10'], ['salary:2026-05-10', '2026-05-10']]) h = S.recordScenario(h, { type: 'payday', key: k, date: d, action: 'accepted' });
  assert.deepEqual(h.decided, ['salary:2026-05-10']);
});

// ---------------------------------------------------------------------
// ТС-12, ТС-13, ТС-16, ТС-22: скоринг и журнал
// ---------------------------------------------------------------------
test('ТС-12: признаки скоринга одинаковы до и после сценариев; в них нет категорий, контрагентов и сумм покупок', () => {
  const st = rich();
  const before = JSON.stringify(st);
  const sig0 = M.scoringSignals(st);
  let guard = S.scenarioGuard();
  const pd = payday(st, '2026-11-10');
  guard = S.scenarioAction(guard, pd, { action: 'transfer', amount: 12000 }).guard;
  const p = purchase(st, 60000, '2026-11-20');
  S.scenarioAction(guard, p, { action: 'link', variant: 'credit_card' });
  S.scenarioAction(guard, p, { action: 'close' });
  assert.equal(JSON.stringify(st), before, 'сценарии не меняют состояние');
  assert.deepEqual(M.scoringSignals(st), sig0);
  const text = JSON.stringify(sig0);
  for (const w of ['category', 'counterparty', 'merchant', 'mcc', 'purchase', '60000']) assert.ok(!text.includes(w), w);
});

test('ТС-13 и ТС-16: «выплата → два отказа → покупка (карта скрыта) → покупка (карта есть)» — журнал из кодов и корзин', () => {
  const st = rich();
  let guard = S.scenarioGuard();
  const log = [];
  const inputs = []; // входы расчётов покупки — для проверки ТС-16
  const put = (events) => log.push(...events.map(flat));
  const act = (sc, a) => { const r = S.scenarioAction(guard, sc, a); guard = r.guard; put(r.events); };
  for (const [d, how] of [['2026-11-10', 'later'], ['2026-11-25', 'keep']]) {
    const sc = S.payoutSavingsScenario(S.payoutScenarioInput(st, { date: d, guard }));
    assert.equal(sc.show, true, d);
    put(S.scenarioShownEvents(sc));
    guard = S.recordScenario(guard, { type: sc.type, key: sc.key, date: d, trigger: sc.trigger, action: 'shown' });
    act(sc, { action: how });
  }
  assert.equal(guard.types.payday.pausedUntil, '2026-12-25');
  put(S.scenarioShownEvents(S.payoutSavingsScenario(S.payoutScenarioInput(st, { date: '2026-12-10', guard }))));
  // на экране — один кредитный вариант, второй открывает «Сравнить» (scenarioOnScreen)
  const calc = (amount, date) => { const inp = S.purchaseScenarioInput(st, { amount, date }); inputs.push(inp); const sc = S.purchaseScenario(inp); put(S.scenarioShownEvents(S.scenarioOnScreen(sc))); return sc; };
  put([S.scenarioEvent('purchase_open', null, { from: 'home' })]);
  const small = calc(30000, '2026-11-20');
  act(small, { action: 'close' });
  put([S.scenarioEvent('purchase_open', null, { from: 'day' })]);
  const shown = calc(60000, '2026-11-20');
  put([S.scenarioEvent('scenario_explain', shown, { sheet: 'why' })]);
  act(shown, { action: 'choose', variant: 'credit_card' });
  act(shown, { action: 'link', variant: 'credit_card' });
  put([S.scenarioEvent('scenario_compare', shown, { variant: 'installment' })]);
  act(shown, { action: 'choose', variant: 'installment' });
  act(shown, { action: 'link', variant: 'installment' });
  const plan = calc(80000, '2027-01-15');
  act(plan, { action: 'save_plan' });
  act(payday(st, '2026-12-17'), { action: 'opt_out' });
  put(S.scenarioAction(guard, null, { action: 'opt_in', scenario: 'payday', date: '2026-12-20' }).events);
  put(S.scenarioAction(guard, null, { action: 'resume', scenario: 'payday', date: '2026-12-20' }).events);
  const names = log.map((e) => e.name);
  for (const n of S.SCENARIO_EVENTS) assert.ok(names.includes(n), n);
  assert.deepEqual(S.auditScenarioEvents(log), []);
  assert.deepEqual(M.auditEvents(log), []);
  for (const e of log) {
    for (const [k, v] of Object.entries(e)) {
      if (k === 'ts') continue;
      if (typeof v === 'number') assert.ok(e.name === 'scenario_pause' && k === 'days', `${e.name}.${k}: число только days`);
      assert.ok(!ISO_DATE.test(JSON.stringify(v)), `${e.name}.${k}: без дат`);
      if (k === 'amount_band') assert.ok(S.SCENARIO_BANDS.amount.includes(v));
      if (k === 'share_band') assert.ok(S.SCENARIO_BANDS.share.includes(v));
      if (k === 'horizon_band') assert.ok(S.SCENARIO_BANDS.horizon.includes(v));
    }
    // ТС-16: кредитные варианты — только у показа расчёта покупки, от корзины 50k_150k, рядом keep и own или move
    if (Array.isArray(e.variants) && e.variants.some((v) => v === 'installment' || v === 'card')) {
      assert.equal(e.name, 'scenario_shown');
      assert.equal(e.scenario, 'purchase');
      assert.ok(['50k_150k', '150k_500k', 'ge500k'].includes(e.amount_band));
      assert.ok(e.variants.includes('keep') && (e.variants.includes('own') || e.variants.includes('move')));
    }
    if (e.scenario === 'payday' && Array.isArray(e.variants)) assert.ok(!e.variants.some((v) => v === 'installment' || v === 'card'));
  }
  for (const inp of inputs) {
    const sc = S.purchaseScenario(inp);
    if (sc.credit.offered) assert.ok(inp.consent.offers && inp.consent.version >= 2 && inp.amount >= 50000);
  }
  assert.deepEqual(log.find((e) => e.name === 'scenario_skipped'), { name: 'scenario_skipped', ts: '2026-11-10T10:00:00.000Z', scenario: 'payday', trigger: 'salary', basis: 'bank', reason: 'paused' });
  assert.deepEqual(log.find((e) => e.name === 'scenario_pause'), { name: 'scenario_pause', ts: '2026-11-10T10:00:00.000Z', scenario: 'payday', days: 30 });
  assert.deepEqual(log.filter((e) => e.name === 'scenario_card_hidden').map((e) => [e.variant, e.reason]),
    [['installment', 'small'], ['card', 'small'], ['installment', 'own_enough'], ['card', 'own_enough']], '30 000 ₽ — мелкая сумма; 80 000 ₽ к январю — хватает своих');
  const calcShown = log.filter((e) => e.name === 'scenario_shown' && e.scenario === 'purchase');
  // 30 000 ₽ к 20 ноября: своих хватит только с отпускных 17 декабря (10 декабря — оплата обучения), «копить» повторял бы move
  assert.deepEqual(calcShown.map((e) => e.variants), [['move', 'keep'], ['move', 'keep', 'card'], ['own', 'save', 'keep']], 'на экране одна кредитная строка');
  assert.deepEqual(log.filter((e) => e.name === 'scenario_compare').map((e) => [e.scenario, e.variant]), [['purchase', 'installment']]);
  assert.deepEqual(log.filter((e) => e.name === 'purchase_open').map((e) => e.from), ['home', 'day']);
  assert.deepEqual(log.filter((e) => e.name === 'scenario_explain').map((e) => [e.scenario, e.trigger, e.sheet]), [['purchase', 'user', 'why']]);
  assert.deepEqual(calcShown.map((e) => [e.amount_band, e.horizon_band]), [['15k_50k', '1_3m'], ['50k_150k', '1_3m'], ['50k_150k', '3_6m']]);
  assert.deepEqual(log.filter((e) => e.name === 'scenario_action').map((e) => [e.scenario, e.variant, e.action]), [['payday', 'keep', 'keep'], ['purchase', 'card', 'open_terms'], ['purchase', 'installment', 'open_terms'], ['purchase', 'save', 'save_plan']]);
  assert.deepEqual(log.filter((e) => e.name === 'scenario_dismiss').map((e) => [e.scenario, e.how]), [['payday', 'later'], ['purchase', 'close']]);
  assert.deepEqual(log.filter((e) => e.name === 'scenario_optout').map((e) => e.where), ['card']);
  assert.deepEqual(log.filter((e) => e.name === 'scenario_optin').map((e) => e.what), ['optout', 'pause']);
});

test('Журнал при выписке: корзин нет вовсе — ни у дня выплаты, ни у покупки (СЦ-34)', () => {
  const st = M.addStatement(rich(), storyCsv);
  const pd = payday(st, '2026-12-25').show ? payday(st, '2026-12-25') : payday(st, '2026-12-17');
  assert.equal(pd.show, true);
  const shown = S.scenarioEvent('scenario_shown', pd);
  assert.equal(shown.params.basis, 'bank_statement');
  for (const k of ['amount_band', 'share_band', 'horizon_band']) assert.equal(shown.params[k], undefined, k);
  const ev = S.scenarioAction(S.scenarioGuard(), pd, { action: 'transfer', amount: 5000 }).events;
  assert.deepEqual(ev.map((e) => e.name), ['scenario_variant', 'scenario_action']);
  assert.equal(ev[0].params.amount_band, undefined);
  const p = S.scenarioEvent('scenario_shown', purchase(st, 60000, '2026-11-20'));
  assert.equal(p.params.basis, 'bank_statement');
  assert.equal(p.params.amount_band, undefined);
  assert.equal(p.params.horizon_band, undefined);
  // проверка журнала ловит корзины при выписке — и по самому событию, и по последнему показу
  const leak = [flat(shown), { name: 'scenario_variant', scenario: 'payday', variant: 'save', amount_band: '5k_15k' }];
  assert.deepEqual(S.auditScenarioEvents(leak), [['scenario_variant', 'amount_band', 'band_with_statement']]);
});

test('ТС-22 и СЦ-39: без согласия у скрытых вариантов причина consent, в «Мои выписки» — not_available; других причин в журнале нет', () => {
  const p = S.purchaseScenario(clean({ amount: 30000, purpose: 'subscription', consent: { offers: false } }));
  const ev = S.scenarioShownEvents(p);
  assert.deepEqual(ev.map((e) => [e.name, e.params.variant || null, e.params.reason || null]), [['scenario_shown', null, null], ['scenario_card_hidden', 'installment', 'consent'], ['scenario_card_hidden', 'card', 'consent']]);
  assert.deepEqual(ev[0].params.variants, ['own', 'save', 'keep']);
  assert.deepEqual(p.credit.gate, ['no_offers_consent']);
  assert.equal(p.chronic, null, 'без согласия кредитные условия не считаются');
  const stm = S.scenarioShownEvents(S.purchaseScenario(clean({ mode: 'statements', consent: { offers: false } })));
  assert.deepEqual(stm.slice(1).map((e) => e.params.reason), ['not_available', 'not_available']);
  const sp = S.scenarioShownEvents(S.payoutSavingsScenario(synthPayday({ mode: 'statements', consent: { offers: false } })));
  assert.deepEqual(sp.map((e) => [e.name, e.params.reason]), [['scenario_skipped', 'not_available']]);
  // без счёта и согласия у сценария выплаты есть save без продукта банка
  const reserve = S.payoutSavingsScenario(synthPayday({ savings: { has: false, balance: 0, rate: 0.14 }, consent: { offers: false } }));
  assert.equal(reserve.show, true);
  assert.equal(variant(reserve, 'save').product, null);
  assert.deepEqual(S.scenarioShownEvents(reserve)[0].params.variants, ['save', 'keep']);
  // а с согласием и без счёта — открыть новый: в журнале open_savings
  const open = S.payoutSavingsScenario(synthPayday({ savings: { has: false, balance: 0, rate: 0.14 } }));
  assert.deepEqual(S.scenarioShownEvents(open)[0].params.variants, ['open_savings', 'keep']);
  // проверка журнала ловит лишние причины, кредит без согласия и вне расчёта покупки, мелкую сумму и лишние параметры
  const shownPurchase = (variants, band = '50k_150k') => ({ name: 'scenario_shown', scenario: 'purchase', trigger: 'user', basis: 'bank', variants, amount_band: band, horizon_band: '1_3m' });
  const bad = [
    shownPurchase(['move', 'keep']), { name: 'scenario_card_hidden', variant: 'installment', reason: 'consent' }, { name: 'scenario_card_hidden', variant: 'card', reason: 'small' },
    shownPurchase(['move', 'keep', 'card']), { name: 'scenario_card_hidden', variant: 'installment', reason: 'consent' },
    { name: 'scenario_shown', scenario: 'payday', trigger: 'salary', basis: 'bank', variants: ['save', 'keep', 'card'], amount_band: '50k_150k', share_band: '25_50' },
    shownPurchase(['move', 'keep', 'installment'], '15k_50k'),
    shownPurchase(['installment']),
    { name: 'scenario_variant', scenario: 'purchase', variant: 'installment', months: 6 },
    { name: 'scenario_action', scenario: 'purchase', variant: 'deposit_invest', action: 'apply' },
    { name: 'scenario_pause', scenario: 'payday', days: 400 },
    { name: 'scenario_variant', scenario: 'payday', variant: 'save', amount_band: 12000 },
    { name: 'scenario_dismiss', scenario: 'payday', how: true },
    { name: 'scenario_shown', scenario: 'payday', trigger: 'salary', basis: 'bank', variants: 'save', horizon_band: 'lt1m' },
    { name: 'scenario_card_hidden', variant: 'move', reason: 'small' },
    { name: 'scenario_ad', scenario: 'purchase' },
    { name: 'purchase_calc', scenario: 'purchase' },
  ];
  const codes = S.auditScenarioEvents(bad).map((x) => x[2]);
  for (const c of ['reasons_not_exclusive', 'credit_without_consent', 'credit_outside_purchase', 'credit_small_amount', 'credit_without_free', 'unknown_param', 'not_allowed', 'bad_days', 'number', 'flag', 'shape', 'horizon_outside_purchase', 'not_credit', 'unknown_event']) assert.ok(codes.includes(c), c);
});

test('События: корзины суммы, доли и срока; неизвестное событие — null; параметры — только из списка события', () => {
  assert.deepEqual([0, 4999, 5000, 14999, 15000, 49999, 50000, 149999, 150000, 499999, 500000].map(S.amountBand),
    ['lt5k', 'lt5k', '5k_15k', '5k_15k', '15k_50k', '15k_50k', '50k_150k', '50k_150k', '150k_500k', '150k_500k', 'ge500k']);
  assert.deepEqual([0, 0.05, 0.1, 0.26, 0.5, 0.8, 0.95].map(S.shareBand), ['lt10', 'lt10', '10_25', '25_50', '50_75', 'ge75', 'ge75']);
  assert.deepEqual([0, 30, 31, 100, 200, 400].map(S.horizonBand), ['lt1m', 'lt1m', '1_3m', '3_6m', '6_12m', 'ge12m']);
  assert.equal(S.amountBand('x'), null);
  assert.equal(S.scenarioEvent('scenario_ad', null), null);
  const e = S.scenarioEvent('scenario_shown', payday(rich(), '2026-11-10'));
  assert.deepEqual(e.params, { scenario: 'payday', trigger: 'salary', basis: 'bank', variants: ['save', 'keep'], amount_band: '5k_15k', share_band: '10_25' }, 'корзины — от «по прогнозу свободно» 11 000 ₽');
  assert.deepEqual(S.SCENARIO_EVENTS, ['scenario_shown', 'scenario_card_hidden', 'scenario_skipped', 'scenario_variant', 'scenario_action', 'scenario_dismiss', 'scenario_pause', 'scenario_optout', 'scenario_optin', 'purchase_open', 'scenario_compare', 'scenario_explain']);
  // все причины модуля укрупняются в коды журнала из раздела 5
  // statement — кредитных вариантов нет, потому что расчёт учитывает выписку другого банка (mvp-v3-spec, И-4; data-protection.md, раздел 5)
  const codes = ['consent', 'not_available', 'statement', 'regular', 'small', 'own_enough', 'overdue', 'chronic', 'shortfall', 'load', 'repay', 'debt', 'low_free', 'later_need', 'optout', 'paused', 'daily_limit', 'decided', 'window', 'invalid'];
  for (const r of S.SCENARIO_REASONS) assert.ok(codes.includes(S.EVENT_REASON[r]), r);
  // выключенный сценарий выплаты — scenario_skipped с причиной optout
  const off = S.recordScenario(S.scenarioGuard(), { type: 'payday', action: 'opt_out' });
  assert.deepEqual(S.payoutSavingsScenario(S.payoutScenarioInput(rich(), { date: '2026-11-10', guard: off })).reasons, ['opted_out']);
  assert.deepEqual(S.scenarioShownEvents(payday(rich(), '2026-11-10', { guard: off })).map((x) => x.params.reason), ['optout']);
  assert.deepEqual(S.scenarioAction(S.scenarioGuard(), null, { action: 'opt_out', scenario: 'payday', where: 'data', date: '2026-11-10' }).events.map((x) => x.params), [{ scenario: 'payday', where: 'data' }]);
});

// ---------------------------------------------------------------------
// Детерминизм, чистота и сборка
// ---------------------------------------------------------------------
test('Детерминизм: одинаковый вход — одинаковый результат; вход не меняется; порядок дней не важен; нет даты устройства и DOM', () => {
  const pi = S.payoutScenarioInput(rich(), { date: '2026-11-10' });
  const ui = S.purchaseScenarioInput(rich(), { amount: 60000, date: '2026-11-20' });
  const snap = [JSON.stringify(pi), JSON.stringify(ui)];
  assert.deepEqual(S.payoutSavingsScenario(pi), S.payoutSavingsScenario(pi));
  assert.deepEqual(S.purchaseScenario(ui), S.purchaseScenario(ui));
  assert.deepEqual([JSON.stringify(pi), JSON.stringify(ui)], snap, 'вход не изменён');
  assert.deepEqual(S.payoutSavingsScenario({ ...pi, days: [...pi.days].reverse() }), S.payoutSavingsScenario(pi));
  assert.deepEqual(S.purchaseScenario({ ...ui, days: [...ui.days].reverse() }), S.purchaseScenario(ui));
  assert.deepEqual(S.purchaseScenario(clean()), S.purchaseScenario(clean()));
  const src = readText('../src/scenarios.js');
  for (const re of [/\bnew Date\b/, /\bDate\.now\b/, /Math\.random/, /\bdocument\s*\./, /\bwindow\s*[.[]/, /localStorage/, /\bfetch\s*\(/, /XMLHttpRequest/]) assert.ok(!re.test(src), re.source);
  const t0 = process.hrtime.bigint();
  for (let i = 0; i < 20; i++) { S.purchaseScenario(S.purchaseScenarioInput(rich(), { amount: 60000, date: '2026-11-20' })); S.payoutSavingsScenario(S.payoutScenarioInput(rich(), { date: '2026-11-10' })); }
  const ms = Number(process.hrtime.bigint() - t0) / 1e6 / 20;
  assert.ok(ms < 250, `расчёт выплаты и покупки вместе с прогнозом — ${ms.toFixed(1)} мс`);
});

test('Сборка: модуль склеивается по правилам contracts.md (раздел 2) и даёт тот же результат в изолированном контексте', () => {
  const srcDir = fileURLToPath(new URL('../src', import.meta.url));
  const out = B.bundleModules({ srcDir, entries: [join(srcDir, 'model.js'), join(srcDir, 'scenarios.js')] });
  assert.ok(out.order.includes('scenarios.js'));
  const box = { api: JSON.parse(JSON.stringify(api)), cal: JSON.parse(JSON.stringify(calJson)), result: null };
  vm.createContext(box);
  vm.runInContext(`"use strict";${out.code}
    const Mv = __fcModules['model.js'], Sv = __fcModules['scenarios.js'];
    const st = { ...Mv.initialState(Mv.buildContext(api, cal), { offersConsent: true, offersConsentVersion: 2 }), settings: { gross: 180000 } };
    result = JSON.stringify([Sv.payoutSavingsScenario(Sv.payoutScenarioInput(st, { date: '2026-11-10' })), Sv.purchaseScenario(Sv.purchaseScenarioInput(st, { amount: 60000, date: '2026-11-20' }))]);`, box);
  assert.equal(box.result, JSON.stringify([payday(rich(), '2026-11-10'), purchase(rich(), 60000, '2026-11-20')]));
});
