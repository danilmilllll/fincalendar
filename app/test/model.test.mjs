// Тесты модели Финкалендаря: npm test (node --test app/test/) или node --test app/test/model.test.mjs.
// Node 18+, без зависимостей: node:test и node:assert.
// Источник истины для ожиданий — docs/04-demo-spec.md (п. 9.14 «Ручная сверка») и docs/assumptions.md (A-1…A-13, C-…).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as M from '../src/model.js';

const readJson = (rel) => JSON.parse(readFileSync(new URL(rel, import.meta.url), 'utf8'));
const api = readJson('../../data/mock-bank-api.json');
const calJson = readJson('../../data/production-calendar-2026.json');
const ctx = M.buildContext(api, calJson);
const s0 = M.initialState(ctx);
const o0 = M.offers(s0);

// Каждая проверка — отдельный тест node:test (имя — что проверяем, номер — порядок из спецификации).
const check = (name, fn) => test(name, fn);
const near = (actual, expected, tol, msg) => assert.ok(Math.abs(actual - expected) <= tol, `${msg}: ${actual}, ожидалось ${expected} ± ${tol}`);
const month = (m) => `2026-${String(m).padStart(2, '0')}`;
// Полная копилка на платёж — взнос «сумма / число выплат» шагом 100 ₽ (C-6). В «Предложениях» её нет, если она уводит
// остаток в минус: вместо неё — выполнимая (U-1). Сценарии «принять полную копилку» собирают её из выполнимой.
const fullSavings = (sav) => {
  const { partial, saved, effect, minAfter, status, ...p } = sav;
  const per = Math.ceil(sav.amount / sav.dates.length / 100 - 1e-9) * 100;
  return { ...p, per, interest: M.savingsInterest(per, sav.dates, sav.date, sav.rate) };
};

// 1
check('Рабочие дни всех 12 месяцев совпадают с production-calendar-2026.json (всего и с 1 по 15 число)', () => {
  for (const row of calJson.months) {
    const w = M.workingDays(month(row.month), ctx.cal);
    assert.equal(w.total, row.working_days, `месяц ${row.month}: всего`);
    assert.equal(w.firstHalf, row.working_days_1_15, `месяц ${row.month}: 1–15`);
  }
  const year = calJson.months.reduce((s, r) => s + M.workingDays(month(r.month), ctx.cal).total, 0);
  assert.equal(year, 247, 'рабочих дней в году (в файле: 247)');
});

// 2
check('Аванс: январь ≈ 31 320 ₽, февраль ≈ 61 816 ₽ (±1 ₽); все 12 месяцев и зарплаты = примеры календаря', () => {
  near(M.advance('2026-01', ctx), 31320, 1, 'аванс января');
  near(M.advance('2026-02', ctx), 61816, 1, 'аванс февраля');
  for (const row of calJson.months) {
    assert.equal(M.advance(month(row.month), ctx), row.advance_net_example, `аванс месяца ${row.month}`);
    assert.equal(M.salary(month(row.month), ctx), row.salary_net_example, `зарплата месяца ${row.month}`);
  }
});

// 3
check('Перенос выплаты: 25 октября (воскресенье) → 23 октября (пятница)', () => {
  assert.equal(M.payDate('2026-10', 25, ctx.cal), '2026-10-23');
  const adv = o0.fc.days.find((d) => d.events.some((e) => e.src === 'advance'));
  assert.equal(adv.date, '2026-10-23', 'первый аванс в прогнозе');
  assert.ok(adv.events.find((e) => e.src === 'advance').shifted, 'аванс помечен как сдвинутый');
});

// 4
check('Зарплата 10 мая (воскресенье, 11 мая — праздник) → 8 мая; так же и в истории операций', () => {
  assert.equal(M.payDate('2026-05', 10, ctx.cal), '2026-05-08');
  assert.ok(api.transactions.some((t) => t.date === '2026-05-08' && t.category === 'salary'), 'зачисление 8 мая в API');
  assert.equal(M.payDate('2026-11', 10, ctx.cal), '2026-11-10', '10 ноября — вторник, без сдвига');
});

// 5
check('Распознано ровно 5 регулярных платежей: дни, медианные суммы, уверенность, подтверждённые и «Банк нашёл»', () => {
  const r = Object.fromEntries(ctx.recurring.map((x) => [x.id, x]));
  assert.deepEqual(Object.keys(r).sort(), ['cinema', 'fitness', 'rent', 'telecom', 'utilities']);
  const expect = { rent: [26, 45000], utilities: [20, 7863], cinema: [3, 399], telecom: [15, 550], fitness: [1, 2900] };
  for (const [id, [day, amount]] of Object.entries(expect)) {
    assert.equal(r[id].day, day, `${id}: число месяца`);
    assert.equal(r[id].amount, amount, `${id}: медианная сумма`);
  }
  // ЖКУ: 9 списаний от 7 298 до 8 533 ₽, медиана 7 863 ₽ — в пределах ±15 %
  assert.equal(r.utilities.count, 9);
  assert.equal(r.fitness.confidence, 'likely', 'фитнес: 4 повтора — «похоже»');
  for (const id of ['rent', 'utilities', 'cinema', 'telecom']) assert.equal(r[id].confidence, 'regular', `${id}: ≥ 5 повторов — «регулярный»`);
  assert.equal(r.rent.status, 'confirmed');
  assert.equal(r.utilities.status, 'confirmed');
  const found = ctx.recurring.filter((x) => x.status === 'found').map((x) => x.id).sort();
  assert.deepEqual(found, ['cinema', 'fitness', 'telecom'], 'три — в «Банк нашёл»');
  assert.deepEqual(r.cinema.dates.slice(-3), ['2026-08-03', '2026-09-03', '2026-10-03'], 'доказательство: даты списаний кинотеатра');
  assert.deepEqual(r.fitness.dates, ['2026-07-01', '2026-08-01', '2026-09-01', '2026-10-01'], 'доказательство: даты списаний фитнеса');
  assert.equal(r.rent.type, 'transfer', 'аренда — перевод физлицу');
});

// 6
check('Обучение — из planned, не ежемесячное: один платёж в истории, следующий 10 декабря', () => {
  assert.ok(!ctx.recurring.some((x) => x.category === 'education'), 'обучение не распознаётся как ежемесячное');
  const bill = ctx.planned.bills.find((b) => b.date === '2026-12-10');
  assert.ok(bill, 'есть плановый платёж 10 декабря');
  assert.equal(bill.id, 'education');
  assert.equal(bill.amount, 120000);
  assert.deepEqual(bill.prev, { date: '2026-06-09', amount: 120000 }, 'платёж в истории — 9 июня');
  const need = o0.needs.find((n) => n.trigger === 'big_payment');
  assert.equal(need.date, '2026-12-10');
});

// 7
check('Первый разрыв найден: 1 ноября, −2 088 ₽; самая низкая точка −12 887 ₽ 9 ноября; зарплата 10 ноября', () => {
  // Ручной пересчёт (A-1, A-7): остаток 24 000 ₽ на конец 11.10.
  // 12.10–31.10 (20 дней): траты по медианам дня недели — пн 900 × 3, вт 1 100 × 3, ср 900 × 3, чт 1 300 × 3,
  // пт 1 100 × 3, сб 2 100 × 3, вс 2 100 × 2 = 26 400 ₽; события −550 (связь 15.10) −7 863 (ЖКУ 20.10)
  // +58 725 (аванс 23.10) −45 000 (аренда 26.10) = +5 312 ₽ → 31.10: 24 000 + 5 312 − 26 400 = 2 912 ₽.
  // 1.11 (вс): −2 900 (фитнес) − 2 100 (траты) → −2 088 ₽ — первый день с минусом.
  // 2.11–9.11: траты 900 + 1 100 + 900 + 1 300 + 1 100 + 2 100 + 2 100 + 900 = 10 400 и −399 (кинотеатр 3.11)
  // → 9.11: −2 088 − 10 799 = −12 887 ₽; 10.11: +58 725 (зарплата) → снова ≥ 0.
  assert.equal(o0.fc.firstNegative, '2026-11-01');
  assert.equal(M.balanceOn(o0.fc, '2026-11-01'), -2088);
  const gap = o0.needs.find((n) => n.trigger === 'gap');
  assert.equal(gap.id, 'gap:2026-11-01');
  assert.equal(gap.deficit, 12887);
  assert.equal(gap.min.date, '2026-11-09');
  assert.equal(gap.payday, '2026-11-10');
  assert.equal(gap.payout, 'salary');
});

// 8
check('Стоимость лимита = лимит × 0,31 × дни / 365; лимит — дефицит вверх до 1 000 ₽ (13 000 ₽, 9 дней, ≈ 100 ₽)', () => {
  const lim = o0.byId['limit:2026-11-01'];
  assert.equal(lim.kind, 'credit');
  assert.equal(lim.limit, 13000);
  assert.equal(lim.limit % 1000, 0);
  assert.ok(lim.limit >= 12887 && lim.limit - 12887 < 1000);
  assert.equal(lim.days, 9);
  assert.equal(lim.rate, 0.31, 'ставка лимита в демо — 31 % годовых, как в финансовой модели (Ф3)');
  assert.equal(lim.cost, Math.ceil((13000 * 0.31 * 9) / 365)); // 99,37 → 100
  assert.equal(lim.cost, 100);
  assert.equal(M.limitCost(15000, 0.31, 5), 64);
});

// 9
check('Характер дня: суббота — «много трат» (приоритет выше «отдых»), понедельник после аванса — «тихо»', () => {
  const sat = M.dayCharacter(ctx.history, '2026-10-17', { off: true });
  assert.equal(sat.key, 'busy');
  assert.ok(sat.spend.median > 1.3 * ctx.history.base);
  assert.equal(M.dayCharacter(ctx.history, '2026-09-12').key, 'busy', 'суббота в истории');
  assert.equal(M.dayCharacter(ctx.history, '2026-10-18', { off: true }).key, 'busy', 'воскресенье');
  assert.equal(M.dayCharacter(ctx.history, '2026-10-26').key, 'quiet', 'понедельник 26-го (после аванса): медиана 700 < 0,7 × 1 342');
  assert.equal(M.dayCharacter(ctx.history, '2026-10-17', { future: true, balance: -1, off: true }).key, 'short', '«не хватит» важнее всего');
  near(ctx.history.base, 1342.22, 0.01, 'средние траты в день');
  assert.deepEqual(ctx.history.byWeekday, [900, 1100, 900, 1300, 1100, 2100, 2100]);
});

// 10
check('Принятие лимита убирает минус до выплаты и списывает лимит + стоимость в день выплаты', () => {
  const s1 = M.acceptOffer(s0, o0.byId['limit:2026-11-01']);
  const fc1 = M.forecast(s1);
  for (const d of fc1.days.filter((x) => x.date >= '2026-11-01' && x.date < '2026-11-10')) assert.ok(d.balance >= 0, `${d.date}: ${d.balance}`);
  assert.equal(M.balanceOn(fc1, '2026-11-09'), -12887 + 13000);
  const out = fc1.days[fc1.index['2026-11-10']].events.find((e) => e.src === 'limit_out');
  assert.equal(out.amount, -(13000 + 100));
  assert.equal(M.balanceOn(fc1, '2026-11-10'), M.balanceOn(o0.fc, '2026-11-10') - 100, 'после выплаты разница — только стоимость');
  assert.ok(!M.findNeeds(s1, fc1).some((n) => n.id === 'gap:2026-11-01'), 'потребность решена');
});

// 11
check('Рассрочка 3/6/12 месяцев: платёж и переплата — аннуитет по 31 % / 12 (A-4), первый платёж через месяц', () => {
  const inst = o0.byId['installment:2026-12-10'];
  assert.equal(inst.kind, 'credit');
  assert.deepEqual(inst.options, [3, 6, 12]);
  assert.equal(inst.months, 6, 'по умолчанию — средний срок');
  assert.equal(inst.rate, 0.31, 'ставка рассрочки — ставка лимита, 31 % (условно)');
  near(M.annuity(120000, 0.31, 3), 42084.2, 0.05, '3 мес., точно');
  near(M.annuity(120000, 0.31, 6), 21846.8, 0.05, '6 мес., точно');
  near(M.annuity(120000, 0.31, 12), 11757.6, 0.05, '12 мес., точно');
  assert.equal(inst.terms[3].monthly, 42084);
  assert.equal(inst.terms[3].overpay, 6252);
  assert.equal(inst.terms[6].monthly, 21847);
  assert.equal(inst.terms[6].overpay, 11082);
  near(inst.terms[12].monthly, 11758, 1, '12 мес.');
  near(inst.terms[12].overpay, 21096, 12, '12 мес., переплата');
  assert.equal(inst.terms[6].first_date, '2027-01-10');
  assert.equal(inst.terms[6].last_date, '2027-06-10');
  const s1 = M.acceptOffer(s0, inst, { months: 12 });
  assert.equal(s1.products[0].months, 12);
  const fc1 = M.forecast(s1);
  assert.ok(M.balanceOn(fc1, '2026-12-10') > 0, 'банк оплачивает платёж — прогноз 10 декабря в плюсе');
});

// 12
check('На «Месяце» не больше одного кредитного оффера (октябрь, ноябрь, декабрь — до и после лимита, после отказа)', () => {
  const months = ['2026-10', '2026-11', '2026-12'];
  for (const mk of months) assert.ok(M.creditOnMonth(s0, mk) <= 1, `${mk}: старт`);
  assert.equal(M.monthView(s0, '2026-10').creditOffers[0].id, 'limit:2026-11-01', 'слот — у разрыва начала ноября');
  const s1 = M.acceptOffer(s0, o0.byId['limit:2026-11-01']);
  for (const mk of months) assert.ok(M.creditOnMonth(s1, mk) <= 1, `${mk}: после лимита`);
  assert.equal(M.monthView(s1, '2026-10').creditOffers[0].id, 'installment:2026-12-10', 'после лимита слот переходит к обучению');
  const s2 = M.hideOffer(s0, o0.byId['limit:2026-11-01']);
  for (const mk of months) assert.equal(M.creditOnMonth(s2, mk), 0, `${mk}: после «Не сейчас» другой кредит не появляется`);
  const s3 = M.acceptOffer(s0, o0.byId['move:2026-11-01']);
  assert.equal(M.monthView(s3, '2026-10').creditOffers.map((x) => x.id).join(), 'installment:2026-12-10', 'после переноса — рассрочка');
});

// 13
check('Нет кредита на подписки и мелкие траты: кредит только у нехватки и платежа ≥ 50 000 ₽, всегда рядом с бесплатным вариантом', () => {
  const all = o0.groups.flatMap((g) => g.offers.map((x) => ({ ...x, g })));
  for (const x of all.filter((y) => y.kind === 'credit')) {
    assert.ok(['gap', 'big_payment'].includes(x.trigger), `${x.id}: trigger`);
    if (x.trigger === 'big_payment') assert.ok(x.amount >= 50000, `${x.id}: сумма`);
    assert.ok(x.g.offers.some((y) => y.kind === 'advice' || y.kind === 'savings'), `${x.id}: нет бесплатной альтернативы`);
    assert.ok(x.cost_rub > 0, `${x.id}: стоимость в рублях`);
  }
  assert.ok(!all.some((x) => x.kind === 'credit' && /cinema|telecom|fitness/.test(x.group)), 'кредит не привязан к подпискам');
  // контрольный сценарий: платёж из планов на 3 000 ₽ — не крупный, рассрочки нет
  const small = M.buildContext({ ...api, planned: api.planned.map((p) => (p.type === 'recurring_bill' ? { ...p, amount: -3000 } : p)) }, calJson);
  const os = M.offers(M.initialState(small));
  assert.ok(!os.needs.some((n) => n.trigger === 'big_payment'), 'нет потребности «крупный платёж»');
  assert.ok(!Object.values(os.byId).some((x) => x.type === 'installment'), 'нет рассрочки');
  assert.equal(os.byId['busy_cashback:sat,sun'].kind, 'partner', 'дни «много трат» — только кешбэк партнёра');
});

// 14
check('Отпускные 17 декабря → только партнёрские офферы и накопления, без кредита; платная страховка — только без минуса после выплаты (U-13)', () => {
  const g = o0.groups.find((x) => x.id === 'income:2026-12-17');
  assert.ok(g, 'группа отпускных');
  assert.equal(g.income.amount, 68000);
  // после отпускных прогноз уходит в минус (24 декабря) — платной страховки нет, бесплатные кешбэк и обмен валюты остаются
  assert.ok(M.minBetween(o0.fc, '2026-12-17', o0.fc.to).balance < 0, 'после отпускных минус');
  assert.deepEqual(g.offers.map((x) => x.type), ['travel_cashback', 'fx']);
  assert.ok(g.offers.every((x) => x.kind === 'partner' || x.kind === 'savings'));
  assert.equal(g.offers.find((x) => x.type === 'travel_cashback').cashback, 1925, '5 % от 38 500 ₽ (условно)');
  // после рассрочки прогноз после отпускных в плюсе — появляются страховка и «Отложить из отпускных», кредита по-прежнему нет
  const s1 = M.acceptOffer(s0, o0.byId['installment:2026-12-10']);
  const g1 = M.offers(s1).groups.find((x) => x.id === 'income:2026-12-17');
  assert.equal(g1.offers.find((x) => x.type === 'insurance').tripDays, 21);
  assert.ok(g1.offers.some((x) => x.type === 'income_savings' && x.amount >= 1000 && x.amount <= 34000));
  assert.ok(!g1.offers.some((x) => x.kind === 'credit'));
});

// 15
check('Копилка на обучение: полная (3 выплаты по 40 000 ₽, доход ≈ 842 ₽) уводит в минус — предлагается выполнимая по 600 ₽ (U-1); минус из-за копилки — без кредита', () => {
  const sav = o0.byId['savings:2026-12-10'];
  assert.deepEqual(sav.dates, ['2026-10-23', '2026-11-10', '2026-11-25']);
  const full = fullSavings(sav);
  assert.equal(full.per, 40000);
  assert.equal(full.interest, 842, 'ставка накопительного счёта — 8,26 % годовых');
  assert.deepEqual(M.savingsEffect(s0, full, o0.fc).effect, { ok: false, date: '2026-10-26' }, 'полная копилка добавляет минус 26 октября');
  // в «Предложениях» — наибольший взнос шагом 100 ₽, при котором новых дней с минусом нет; накопится меньше суммы платежа
  assert.equal(sav.partial, true);
  assert.equal(sav.per, 600);
  assert.equal(sav.saved, 600 * 3 + sav.interest);
  assert.ok(sav.saved < sav.amount);
  assert.deepEqual(sav.effect, { ok: true, left: '2026-11-01' }, 'минус 1 ноября есть и без копилки');
  const more = { ...full, per: 700, interest: M.savingsInterest(700, sav.dates, sav.date, sav.rate) };
  assert.equal(M.savingsEffect(s0, more, o0.fc).effect.ok, false, '700 ₽ с выплаты уже добавляет минус');
  // у клиента с запасом полная копилка выполнима — её и предлагаем, без пометки «частичная»
  const rich = M.offers({ ...s0, settings: { balance: ctx.balance + 120000 } }).byId['savings:2026-12-10'];
  assert.equal(rich.per, 40000);
  assert.ok(!rich.partial);
  assert.equal(rich.effect.ok, true);
  const s1 = M.acceptOffer(s0, full);
  const o1 = M.offers(s1);
  assert.notEqual(o1.fc.min.balance, o0.fc.min.balance, 'принятие копилки меняет прогноз');
  const gap = o1.needs.find((n) => n.cause === 'savings');
  assert.equal(gap.date, '2026-10-26');
  const opts = o1.groups.find((g) => g.id === gap.id).offers;
  assert.ok(!opts.some((x) => x.kind === 'credit'), 'под копилку кредит не предлагается');
  assert.ok(opts.some((x) => x.type === 'savings_cancel'));
  // «Откладывать по 500 ₽»: копилка покрывает обучение частично — платёж остаётся «крупным» (рассрочка), лимита на него нет
  const red = opts.find((x) => x.type === 'savings_reduce');
  assert.equal(red.per_safe, 500);
  const s2 = M.acceptOffer(s1, red);
  const o2 = M.offers(s2);
  assert.ok(o2.needs.some((n) => n.trigger === 'big_payment' && n.date === '2026-12-10'), 'частичная копилка не закрывает платёж');
  assert.ok(!o2.needs.some((n) => n.trigger === 'gap' && n.start <= '2026-12-10' && n.end >= '2026-12-10'), 'на дату обучения нет разрыва с лимитом');
  const s3 = M.acceptOffer(s2, o2.byId['installment:2026-12-10']);
  assert.deepEqual(s3.products.map((p) => p.type), ['installment'], 'рассрочка заменяет копилку на тот же платёж');
});

// 16
check('Аудит «аккуратно» на сценарии «открыть все экраны» возвращает пустой массив; нарушение ловится', () => {
  const ev = [];
  const showMonth = (st, mk) => {
    ev.push({ name: 'month_open', month: mk });
    for (const c of M.monthView(st, mk).cards) for (const v of c.variants) if (v.status === 'new') ev.push({ name: 'offer_shown', ...M.shownPayload(v, 'month') });
  };
  ev.push({ name: 'view_open', view: 'month' });
  for (const mk of ['2026-10', '2026-11', '2026-12']) showMonth(s0, mk);
  ev.push({ name: 'view_open', view: 'offers' });
  for (const g of o0.groups) for (const v of g.offers) if (v.status === 'new') ev.push({ name: 'offer_shown', ...M.shownPayload(v, 'offers') });
  ev.push({ name: 'view_open', view: 'year' });
  // принять лимит на «Месяце» → в слот приходит рассрочка
  ev.push({ name: 'view_open', view: 'month' });
  showMonth(s0, '2026-10');
  ev.push({ name: 'offer_accept', offer_id: 'limit:2026-11-01' });
  const s1 = M.acceptOffer(s0, o0.byId['limit:2026-11-01']);
  for (const c of M.monthView(s1, '2026-10').cards) for (const v of c.variants) if (v.status === 'new') ev.push({ name: 'offer_shown', ...M.shownPayload(v, 'month') });
  assert.deepEqual(M.auditCareful(ev), []);
  // перенос аренды решает разрыв → forecast_update → в слот приходит рассрочка: нарушения нет
  const shown = (st) => M.monthView(st, '2026-10').cards.flatMap((c) => c.variants).filter((v) => v.status === 'new').map((v) => ({ name: 'offer_shown', ...M.shownPayload(v, 'month') }));
  const ev2 = [{ name: 'view_open', view: 'month' }, ...shown(s0), { name: 'offer_accept', offer_id: 'move:2026-11-01' }, { name: 'forecast_update' },
    ...shown(M.acceptOffer(s0, o0.byId['move:2026-11-01']))];
  assert.deepEqual(M.auditCareful(ev2), []);
  // два кредита на одном состоянии экрана «Месяц» — нарушение; кредит без нехватки и цены — три нарушения
  const two = ['limit:2026-11-01', 'move:2026-11-01', 'installment:2026-12-10', 'savings:2026-12-10'].map((id) => ({ name: 'offer_shown', ...M.shownPayload(o0.byId[id], 'month') }));
  assert.equal(M.auditCareful([{ name: 'view_open', view: 'month' }, ...two]).length, 1);
  const bad = [{ name: 'view_open', view: 'month' }, { name: 'offer_shown', offer_id: 'x', kind: 'credit', trigger: 'income', screen: 'month', group: 'income:1', cost_rub: 0 }];
  assert.equal(M.auditCareful(bad).length, 3);
});

// 17
check('«Что банк узнаёт» при старте: 2 из 5 обязательств, 15 из 15 вовремя, 6 из 6 выплат в срок, отклонение 0 ₽', () => {
  const sc = M.scoringSignals(s0);
  assert.equal(sc.confirmed, 2);
  assert.equal(sc.recognized, 5);
  assert.equal(sc.onTime, 15);
  assert.equal(sc.expected, 15);
  assert.equal(sc.pOnTime, 6);
  assert.equal(sc.pExpected, 6);
  assert.deepEqual(sc.payouts, ['2026-07-24', '2026-08-10', '2026-08-25', '2026-09-10', '2026-09-25', '2026-10-09']);
  assert.ok(sc.sumOk);
  const s1 = { ...s0, recurringStatus: { ...s0.recurringStatus, cinema: 'confirmed', telecom: 'hidden' } };
  const sc1 = M.scoringSignals(s1);
  assert.equal(sc1.confirmed, 3);
  assert.equal(sc1.recognized, 4);
  assert.equal(sc1.expected, 12, 'скрытый платёж не учитывается');
});

// 18
check('Бесплатные варианты разрыва: перенос аренды 26.10 → 10.11 закрывает разрыв; лимит трат — 850 ₽ в день', () => {
  const mv = o0.byId['move:2026-11-01'];
  assert.equal(mv.recurringId, 'rent');
  assert.equal(mv.from, '2026-10-26');
  assert.equal(mv.to, '2026-11-10');
  assert.equal(mv.partial, false);
  const cut = o0.byId['cut:2026-11-01'];
  assert.equal(cut.cap, 850);
  assert.equal(cut.from, '2026-10-12');
  assert.equal(cut.until, '2026-11-09');
  near(cut.minAfter, 1363, 0, 'остаток 9 ноября при 850 ₽ в день');
  const fc = M.forecast(M.acceptOffer(s0, mv));
  assert.ok(!fc.days.some((d) => d.date >= '2026-11-01' && d.date < '2026-11-10' && d.balance < 0));
  const order = o0.groups.find((g) => g.id === 'gap:2026-11-01').offers.map((x) => x.type);
  assert.deepEqual(order, ['limit', 'move', 'cut'], 'порядок: лимит → перенос → снижение трат');
});

// 19
check('Лимит трат не закрывает чужой разрыв: у разрывов 20 и 26 декабря окно — после предыдущего минуса; без бесплатного варианта нет и лимита (C-17, C-36); зарплата 10 января — 30 декабря', () => {
  const first = o0.needs.find((n) => n.id === 'gap:2026-11-01');
  assert.equal(M.cutWindowStart(s0, o0.fc, first), '2026-10-12', 'первый разрыв: окно с завтрашнего дня');
  assert.equal(o0.byId['cut:2026-11-01'].fromTomorrow, true);
  const dec20 = o0.needs.find((n) => n.id === 'gap:2026-12-20');
  // предыдущий минус — оплата обучения 10–16 декабря, его закрыли отпускные 17 декабря
  assert.equal(dec20.cutInfo.from, '2026-12-17');
  assert.equal(dec20.cutInfo.until, '2026-12-24');
  assert.equal(dec20.cutInfo.available, false, 'даже при 300 ₽ в день с 17 декабря минус остаётся');
  assert.ok(dec20.cutInfo.minAfter < 0, `минимум при 300 ₽: ${dec20.cutInfo.minAfter}`);
  assert.equal(dec20.noFree, true);
  assert.deepEqual(o0.groups.find((g) => g.id === 'gap:2026-12-20').offers, [], 'ни бесплатных вариантов, ни лимита');
  assert.ok(!o0.byId['limit:2026-12-20'], 'лимита 15 000 ₽ без бесплатной альтернативы нет');
  // зарплата 10 января 2027: 1–8 января — праздники (ст. 112 ТК РФ), 9–10 — выходные, 31 декабря 2026 — нерабочий день
  // по календарю 2026, поэтому выплата — накануне, 30 декабря (ст. 136 ТК РФ); разрыв 26 декабря кончается 29-го
  const dec26 = o0.needs.find((n) => n.id === 'gap:2026-12-26');
  assert.deepEqual([dec26.end, dec26.payday, dec26.payout, dec26.deficit], ['2026-12-29', '2026-12-30', 'salary', 7712]);
  assert.equal(dec26.cutInfo.from, '2026-12-25', 'после минуса 20–24 декабря — с аванса 25 декабря');
  assert.equal(dec26.cutInfo.until, '2026-12-29', 'до зарплаты 30 декабря');
  assert.equal(dec26.cutInfo.available, false, 'даже при 300 ₽ в день минус остаётся');
  assert.equal(dec26.noFree, false, 'бесплатный вариант — перенести аренду на 30 декабря');
  assert.deepEqual(o0.groups.find((g) => g.id === 'gap:2026-12-26').offers.map((x) => x.type), ['limit', 'move']);
  assert.equal(o0.byId['move:2026-12-26'].to, '2026-12-30');
  // кредит по-прежнему всегда рядом с бесплатной альтернативой
  for (const g of o0.groups) if (g.offers.some((x) => x.kind === 'credit')) assert.ok(g.offers.some((x) => x.kind === 'advice' || x.kind === 'savings'), g.id);
});

// 20
check('Копилка — честно: «минуса не будет» только без минуса в прогнозе; минус, который есть и без копилки, назван (C-18)', () => {
  const s1 = M.acceptOffer(s0, fullSavings(o0.byId['savings:2026-12-10']));
  const red = Object.values(M.offers(s1).byId).find((x) => x.type === 'savings_reduce');
  assert.equal(red.leftNegative, '2026-11-01', 'после «Откладывать по 500 ₽» минус с 1 ноября остаётся');
  assert.ok(M.balanceOn(o0.fc, '2026-11-01') < 0, '1 ноября минус есть и без копилки');
  const fc0 = o0.fc, fc2 = M.forecast(M.acceptOffer(s1, red));
  assert.equal(fc2.firstNegative, red.leftNegative);
  assert.ok(fc2.days.every((d, i) => d.balance >= 0 || fc0.days[i].balance < 0), 'новых дней с минусом нет');
  // эффект копилки «ok» при минусе в другом месте прогноза — с датой этого минуса, а не «прогноз в плюсе»
  const rich = { ...s0, settings: { balance: 150000 }, manual: [{ id: 'mx', name: 'Тест', amount: 400000, day: 28, freq: 'once', month: '2026-12' }] };
  const sav = M.offers(rich).byId['savings:2026-12-10'];
  assert.deepEqual(sav.effect, { ok: true, left: '2026-12-28' });
  const plain = M.offers({ ...s0, settings: { balance: 150000 } }).byId['savings:2026-12-10'];
  assert.deepEqual(plain.effect, { ok: true, left: null }, 'без минуса в прогнозе — «Прогноз остаётся в плюсе»');
});

// 21
check('После «Откладывать по 500 ₽»: эффект копилки пересчитан (минус с 1 ноября — и без неё), лимит — без взноса в копилку: 13 000 ₽, ≈ 100 ₽ (C-39, C-40)', () => {
  const s1 = M.acceptOffer(s0, fullSavings(o0.byId['savings:2026-12-10']));
  const red = Object.values(M.offers(s1).byId).find((x) => x.type === 'savings_reduce');
  const s2 = M.acceptOffer(s1, red);
  const p = s2.products.find((x) => x.type === 'savings');
  assert.equal(p.per, 500);
  assert.equal(p.interest, 11, 'доход 500 × 0,0826 × (48 + 30 + 15) / 365 ≈ 11 ₽');
  // снимок на 40 000 ₽ (минус 26 октября, минимум −118 022 ₽) больше не действует
  assert.deepEqual(p.effect, { ok: true, left: '2026-11-01' }, 'новых дней с минусом нет, минус 1 ноября есть и без копилки');
  assert.equal(p.minAfter, -63463);
  assert.equal(M.balanceOn(M.forecast(s2), '2026-10-26'), 8912, '26 октября остаток в плюсе');
  const o2 = M.offers(s2);
  assert.deepEqual(o2.byId['savings:2026-12-10'].effect, { ok: true, left: '2026-11-01' }, 'в «Предложениях» — тот же эффект');
  // взнос 23 октября углубляет разрыв 1–9 ноября на 500 ₽, но в лимит не входит (9.4.3)
  const gap = o2.needs.find((n) => n.id === 'gap:2026-11-01');
  assert.equal(gap.cause, 'spending');
  assert.equal(gap.deficit, 13387);
  assert.equal(gap.spendDeficit, 12887);
  const lim = o2.byId['limit:2026-11-01'];
  assert.equal(lim.limit, 13000);
  assert.equal(lim.cost, 100);
  assert.equal(lim.partial, true);
  assert.equal(lim.partialWhy, 'savings');
  assert.equal(lim.minAfter, -387, '−13 387 + 13 000');
  assert.ok(o2.byId['move:2026-11-01'] && o2.byId['cut:2026-11-01'], 'бесплатные варианты рядом');
  // после лимита остаётся минус только из-за копилки — вариант без кредита, эффект копилки снова честный
  const s3 = M.acceptOffer(s2, lim);
  const o3 = M.offers(s3);
  const sg = o3.needs.find((n) => n.cause === 'savings');
  assert.equal(sg.id, 'gap:2026-11-09');
  assert.ok(!o3.groups.find((g) => g.id === sg.id).offers.some((x) => x.kind === 'credit'), 'под копилку кредита нет');
  assert.deepEqual(o3.byId['savings:2026-12-10'].effect, { ok: false, date: '2026-11-09' });
  // без копилки — лимит как раньше; «больше банк не предлагает» — отдельная причина
  assert.equal(o0.byId['limit:2026-11-01'].partialWhy, null);
  assert.equal(o0.needs.find((n) => n.id === 'gap:2026-11-01').spendDeficit, 12887);
  const capped = M.buildContext({ ...api, client: { ...api.client, preapproved: { ...api.client.preapproved, credit_limit: { ...api.client.preapproved.credit_limit, amount: 5000 } } } }, calJson);
  const lc = M.offers(M.initialState(capped)).byId['limit:2026-11-01'];
  assert.equal(lc.limit, 5000);
  assert.equal(lc.partialWhy, 'cap');
});

// 22
check('«Траты в день» = средний день (1 342 ₽) — прогноз по умолчанию (медианы дней недели); 1 500 ₽ — масштаб 1 500 / 1 342,22 (C-30)', () => {
  const at = (daily) => M.forecast({ ...s0, settings: { daily } });
  assert.equal(M.settingsOf({ ...s0, settings: { daily: 1342 } }).daily, null);
  assert.deepEqual(at(1342).min, o0.fc.min, 'возврат к среднему дню — минимум −63 474 ₽ 16 декабря');
  assert.deepEqual(at(1342).days.map((d) => d.balance), o0.fc.days.map((d) => d.balance));
  const f15 = at(1500);
  near(f15.days[0].spend, (900 * 1500) / ctx.history.base, 1e-9, 'понедельник 12 октября: 900 × 1 500 / 1 342,22');
  assert.ok(f15.min.balance < o0.fc.min.balance, 'при 1 500 ₽ в день минимум ниже');
  assert.equal(M.offers({ ...s0, settings: { daily: 1342 } }).needs[0].deficit, 12887, 'дефицит 1 ноября прежний');
});

// 23
check('Данные: повседневные траты разнесены по MCC (кафе, транспорт, аптеки, маркетплейсы, одежда, развлечения), суммы, даты и число операций прежние', () => {
  const tx = api.transactions;
  assert.equal(tx.length, 344, 'операций в ответе API');
  assert.equal(tx.reduce((s, t) => s + t.amount, 0), 146337, 'сумма всех операций');
  const everyday = tx.filter((t) => t.category === 'everyday');
  const groceries = tx.filter((t) => t.category === 'groceries');
  assert.equal(everyday.length, 116);
  assert.equal(groceries.length, 168);
  assert.equal(everyday.reduce((s, t) => s - t.amount, 0), 152100, 'повседневные траты, ₽');
  assert.equal(groceries.reduce((s, t) => s - t.amount, 0), 228300, 'продукты, ₽');
  assert.ok(!tx.some((t) => t.counterparty === 'Супермаркет / кафе / транспорт'), 'условного контрагента не осталось');
  assert.ok(groceries.every((t) => t.mcc === 5411), 'продукты — MCC 5411');
  const groups = { cafe: [5812, 5814], transport: [4111, 4121, 4131], pharmacy: [5912], marketplace: [5399, 5964], clothes: [5651, 5691], fun: [7832, 7996] };
  const all = Object.values(groups).flat();
  assert.ok(everyday.every((t) => all.includes(t.mcc)), 'у повседневных трат — только MCC из списка');
  for (const [g, mccs] of Object.entries(groups)) assert.ok(everyday.filter((t) => mccs.includes(t.mcc)).length >= 5, `группа ${g}: не меньше 5 операций`);
  for (const mcc of all) assert.ok(everyday.some((t) => t.mcc === mcc), `MCC ${mcc} встречается`);
  // у одного места — один MCC
  const byName = new Map();
  for (const t of [...everyday, ...groceries]) {
    if (byName.has(t.counterparty)) assert.equal(byName.get(t.counterparty), t.mcc, t.counterparty);
    byName.set(t.counterparty, t.mcc);
  }
  // поиск регулярных платежей не видит повседневные траты: те же 5 платежей, что и до обогащения
  assert.equal(M.detectRecurring(tx).length, 5);
});
