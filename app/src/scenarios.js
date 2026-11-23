// =====================================================================
// Финкалендарь — сценарии «что будет, если…» на данных клиента (чистые функции: без DOM и глобального состояния).
//   · день выплаты: сколько нужно до следующей выплаты и сколько можно отложить на накопительный счёт;
//   · «Планирую покупку»: свои деньги, копить к дате, рассрочка, кредитная карта — и как каждый вариант
//     меняет свободный остаток в следующие месяцы;
//   · частота показа и отказы клиента; параметры событий для метрик — без персональных данных и точных сумм.
// Сценарий — расчёт на данных самого клиента, а не совет и не реклама: не меньше двух вариантов, один из них —
// «оставить как есть»; сумму и решение выбирает клиент; продукт банка — один из вариантов, переход — на страницу
// продукта с полными условиями. Все проверки — на прогнозе остатка по дням из app/src/model.js.
// Правила, типы входа и выхода — docs/tech/scenarios.md; тесты — app/test/scenarios.test.mjs.
// =====================================================================
import { RULES, addDays, diffDays, addMonths, monthKey, forecast, payouts, settingsOf, savingsInterest, installmentTerms } from './model.js';

/**
 * Пороги сценариев. Источник или пометка «допущение» — в docs/tech/scenarios.md, раздел 7.
 * Банк может передать свои значения во входе сценария: input.rules (частичный объект поверх этих).
 */
export const SCENARIO_RULES = Object.freeze({
  // день выплаты
  payoutWindowDays: 2,   // карточка — в день выплаты и ещё два дня после, если клиент не открывал приложение
  bufferMin: 3000,       // запас на карте — не меньше 3 000 ₽
  bufferQuantile: 0.9,   // запас по истории: 90-й перцентиль трат за такой же срок минус прогноз трат
  saveStep: 1000,        // шаг суммы «можно отложить» и ползунка (как у «Отложить из отпускных»)
  minSaveAmount: 3000,   // можно отложить меньше 3 000 ₽ — «мало свободных денег», карточку не показываем
  minSaveShare: 0.1,     // … или меньше 10 % выплаты
  checkDays: 31,         // окно проверки, если следующей выплаты того же вида в прогнозе нет
  shortfallDays: 45,     // нехватка в прогнозе на 45 дней вперёд — карточку не показываем
  upcomingDays: 92,      // крупные платежи на три месяца вперёд — строкой «Учтите»
  monthDays: 30,         // «в месяц» — для дохода на накопительном счёте
  // покупка
  creditMinAmount: RULES.bigPayment, // кредит — только к покупке от 50 000 ₽, как к крупному платежу
  maxLoad: 0.5,          // платёжная нагрузка выше 50 % дохода — кредит не предлагаем
  shortTermMonths: 3,    // «явный короткий срок» возврата долга по кредитной карте
  projectionDays: 365,   // прогноз для покупки — на год вперёд
  tailDays: 31,          // после даты покупки прогноз должен продолжаться хотя бы месяц
  planStep: 100,         // шаг взносов и платежей плана
  planMonths: 12,        // план возврата долга по карте — не дальше 12 месяцев
  typicalMonths: 6,      // «обычно свободно» — медиана ближайших 6 полных месяцев прогноза
  chronicMonths: 3,      // хроническая нехватка: в 2 из 3 последних месяцев списаний больше, чем поступлений
  chronicShort: 2,
  // частота
  cardsPerDay: 1,        // не больше одной карточки сценария в день
  declinesToPause: 2,    // два отказа подряд — пауза
  pauseDays: 30,
});

/**
 * Кредитная карта для демо: в data/mock-bank-api.json её нет. Лимит и ставку берём у предодобренного кредитного
 * лимита из данных банка, льготный период — условно 50 дней. На пилоте параметры приходят из API предодобренных
 * продуктов (client.preapproved.credit_card), а пометка «условно» снимается.
 */
export const DEMO_CARD = Object.freeze({ graceDays: 50 });

/** Страницы продуктов в приложении банка (адрес внутри приложения; на пилоте банк сопоставляет его со своим диплинком). */
export const SCENARIO_LINKS = Object.freeze({
  savings_account: 'products/savings-account',
  installment: 'products/installment',
  credit_card: 'products/credit-card',
});

/** Причины «не показываем» в порядке важности: интерфейс показывает первую. */
export const SCENARIO_REASONS = Object.freeze([
  'invalid_input', 'beyond_forecast',
  'opted_out', 'paused', 'daily_limit', 'already_decided',           // частота и решения клиента
  'statements_mode', 'no_offers_consent', 'no_savings_product',       // режим и согласия
  'costly_debt', 'forecast_shortfall', 'low_free', 'later_need',      // день выплаты
  'subscription', 'small_amount', 'own_enough', 'over_limit', 'overdue', 'chronic_shortfall',
  'high_load', 'long_repayment', 'unaffordable',                      // кредит к покупке
]);

/**
 * Слова, которых нет в текстах сценариев: сценарий показывает расчёт, а не советует и не рекламирует
 * (docs/tech/scenarios.md, раздел 2). Вторая часть списка — общий стоп-лист текстов app/copy.md.
 */
export const SCENARIO_STOP_WORDS = Object.freeze([
  'рекомендуем', 'рекомендуется', 'советуем', 'вам стоит', 'вам следует', 'стоит взять', 'лучше взять', 'лучший вариант',
  'выгодно', 'выгоднее', 'лучшее предложение', 'успейте', 'только сегодня', 'спешите', 'не упустите', 'уникальн',
  'эксклюзивн', 'специально для вас', 'мгновенно', 'всего за', 'гарантир', 'одобрено', 'одобрим', 'деньги до зарплаты',
  'легко и быстро',
]);

/** Стоп-слова в тексте сценария (без учёта регистра, «ё» = «е») и «!». Пустой массив — текст подходит. */
export function wordingIssues(text) {
  const t = String(text == null ? '' : text).toLowerCase().replace(/ё/g, 'е');
  const out = SCENARIO_STOP_WORDS.filter((w) => t.includes(w));
  if (t.includes('!')) out.push('!');
  return out;
}

const PAYOUT_SRC = new Set(['salary', 'advance', 'vacation_pay']);
const PAYOUT_KINDS = Object.freeze(['salary', 'advance', 'vacation_pay']);
const ISO = /^\d{4}-\d{2}-\d{2}$/;
const CODE = /^[a-z0-9_:.,-]{1,64}$/;
const isDate = (s) => typeof s === 'string' && ISO.test(s);
const num = (x, dflt = 0) => (Number.isFinite(+x) ? +x : dflt);
const floorStep = (x, step) => Math.floor(x / step + 1e-9) * step;
const ceilStep = (x, step) => Math.ceil(x / step - 1e-9) * step;
const rulesOf = (input) => ({ ...SCENARIO_RULES, ...((input && input.rules) || {}) });
const byDate = (a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0);
const sortReasons = (list) => [...new Set(list)].sort((a, b) => SCENARIO_REASONS.indexOf(a) - SCENARIO_REASONS.indexOf(b));
const pct = (part, whole) => (whole > 0 ? Math.round((100 * part) / whole) : 0);
/** Продукт варианта: код и адрес страницы с полными условиями. */
const productOf = (id, extra = {}) => ({ id, deeplink: SCENARIO_LINKS[id], ...extra });

function medianOf(xs) {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const h = s.length >> 1;
  return s.length % 2 ? s[h] : (s[h - 1] + s[h]) / 2;
}
/** q-квантиль: наименьшее значение, не меньше которого q доля выборки (без интерполяции). */
function quantileOf(xs, q) {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.ceil(q * s.length) - 1))];
}

// ---------------------------------------------------------------------
// Общие расчёты на прогнозе остатка по дням
// ---------------------------------------------------------------------
/**
 * Запас на карте: насколько траты за такой же срок в прошлом бывали выше прогноза — 90-й перцентиль сумм трат
 * за скользящие окна той же длины по истории минус прогноз трат за окно; не меньше bufferMin, вверх до 100 ₽.
 * history — траты по дням за последние 90 дней (₽, по порядку дат), days — длина окна, planned — прогноз трат.
 */
export function spendBuffer(history, days, planned, rules = SCENARIO_RULES) {
  const xs = Array.isArray(history) ? history.filter((x) => Number.isFinite(x)) : [];
  let extra = 0;
  if (days > 0 && xs.length >= days) {
    const sums = [];
    let s = 0;
    for (let i = 0; i < xs.length; i++) {
      s += xs[i];
      if (i >= days) s -= xs[i - days];
      if (i >= days - 1) sums.push(s);
    }
    extra = quantileOf(sums, rules.bufferQuantile) - num(planned);
  }
  return ceilStep(Math.max(rules.bufferMin, extra), 100);
}

/** Ряд остатков: сегодня (конец дня — balance) и дни прогноза после сегодняшнего. */
function seriesOf(today, balance, days) {
  const out = [{ date: today, balance: num(balance), spend: 0, events: [] }];
  for (const d of days || []) if (d && isDate(d.date) && d.date > today) out.push({ date: d.date, balance: num(d.balance), spend: num(d.spend), events: d.events || [] });
  return out.sort(byDate);
}

/** Минимум ряда от каждого дня до конца прогноза: [{ value, date }]. */
function suffixMins(series, shift = 0) {
  const out = new Array(series.length);
  let best = null;
  for (let i = series.length - 1; i >= 0; i--) {
    const v = series[i].balance + shift;
    if (!best || v < best.value) best = { value: v, date: series[i].date };
    out[i] = best;
  }
  return out;
}

/** Индекс первого дня ряда с датой ≥ date (или длина ряда). */
function indexFrom(series, date) {
  let i = 0;
  while (i < series.length && series[i].date < date) i++;
  return i;
}

/** Дни выплат банка в ряду (по событиям прогноза): индексы. */
function payoutIndexes(series) {
  const out = [];
  series.forEach((d, i) => { if ((d.events || []).some((e) => PAYOUT_SRC.has(e.src) && num(e.amount) > 0)) out.push(i); });
  return out;
}

/**
 * Свободный остаток по месяцам: на сколько вырос (или упал) остаток карты за месяц по прогнозу —
 * поступления минус платежи и обычные траты. Текущий месяц — с сегодняшнего дня.
 */
export function monthlyFree(series) {
  const out = [];
  for (let i = 1; i < series.length; i++) {
    const mk = monthKey(series[i].date);
    let row = out[out.length - 1];
    if (!row || row.month !== mk) {
      row = { month: mk, start: series[i - 1].balance, end: series[i].balance, min: series[i].balance, minDate: series[i].date, first: series[i].date, last: series[i].date };
      out.push(row);
    }
    row.end = series[i].balance;
    row.last = series[i].date;
    if (series[i].balance < row.min) { row.min = series[i].balance; row.minDate = series[i].date; }
  }
  // полный месяц — в прогнозе есть и первое, и последнее его число
  return out.map((r) => ({
    month: r.month, free: Math.round(r.end - r.start), min: Math.round(r.min), minDate: r.minDate,
    full: r.first.slice(8, 10) === '01' && monthKey(addDays(r.last, 1)) !== r.month,
  }));
}

/** Обычный свободный остаток: медиана ближайших полных месяцев прогноза (без текущего неполного). */
function typicalFreeOf(months, R) {
  const full = months.filter((m) => m.full).slice(0, R.typicalMonths);
  return full.length ? Math.round(medianOf(full.map((m) => m.free))) : null;
}

/** Первый день с минусом в прогнозе на отрезке [from, to]. */
function firstNegative(series, from, to) {
  for (const d of series) if (d.date >= from && d.date <= to && d.balance < 0) return { date: d.date, balance: Math.round(d.balance) };
  return null;
}

// ---------------------------------------------------------------------
// День выплаты: «можно отложить»
// ---------------------------------------------------------------------
/**
 * Сценарий дня выплаты (зарплата, аванс, отпускные): сколько нужно до следующей выплаты и сколько можно отложить.
 *   нужно до следующей выплаты = обязательные платежи + обычные траты + запас;
 *   свободно = остаток после выплаты − нужно;
 *   можно отложить = меньшее из «свободно», «минимум прогноза до следующей выплаты того же вида − запас» и суммы
 *   выплаты, вниз до 1 000 ₽; доля — от выплаты. Деньги остаются деньгами клиента: вернуть на карту — в любой момент.
 * Не показываем: мало свободных денег, деньги понадобятся позже в этом цикле, прогноз нехватки на 45 дней,
 * кредит дороже накопительного счёта, режим «Мои выписки», нет счёта и согласия на предложения, частота и отказы.
 * Если прогноз учитывает выписки других банков (basis: 'bank_statement' и bankDays), расчёт повторяется на прогнозе
 * только по данным банка: сумма — меньшая из двух, причины «не показываем» — из обоих расчётов.
 * input — PayoutInput (docs/tech/scenarios.md, 3.1); результат — PayoutScenario (3.2).
 */
export function payoutSavingsScenario(input) {
  const R = rulesOf(input);
  const p = input.payout || {};
  const date = input.date || p.date;
  const mode = input.mode === 'statements' ? 'statements' : 'bank';
  const basis = input.basis === 'bank_statement' ? 'bank_statement' : 'bank';
  const key = `${p.kind}:${p.date}`;
  const head = { type: 'payout_savings', key, trigger: p.kind || null, date, mode, basis };
  if (!isDate(date) || !isDate(p.date) || !PAYOUT_KINDS.includes(p.kind) || !(num(p.amount) > 0) || p.date > date) {
    return { ...head, show: false, reasons: ['invalid_input'], variants: [] };
  }
  const amount = Math.round(num(p.amount));
  const days = [...(input.days || [])].filter((d) => d && isDate(d.date)).sort(byDate);
  const next = input.nextPayout && isDate(input.nextPayout.date) ? input.nextPayout : null;
  const lastDay = days.length ? days[days.length - 1].date : date;
  const end1 = next ? addDays(next.date, -1) : lastDay;
  const end2 = input.nextSame && isDate(input.nextSame.date) ? input.nextSame.date : addDays(date, R.checkDays);
  const payoutToday = days.length > 0 && days[0].date === p.date;
  const start = Math.round(num(input.balance) + (payoutToday ? amount : 0));

  // до следующей выплаты: платежи, обычные траты, другие поступления (сама выплата — уже в start)
  let obligations = 0, spending = 0, inflows = 0, n1 = 0, skipped = false;
  const items = [];
  for (const d of days) {
    if (d.date > end1) break;
    n1++;
    spending += num(d.spend);
    for (const e of d.events || []) {
      const a = num(e.amount);
      if (payoutToday && !skipped && d.date === p.date && e.src === p.kind && a > 0) { skipped = true; continue; }
      if (a < 0) {
        obligations += -a;
        items.push({ date: d.date, amount: Math.round(-a), src: e.src || 'other', id: e.recurringId || e.billId || e.manualId || e.productId || e.src || 'other' });
      } else if (a > 0) inflows += a;
    }
  }
  obligations = Math.round(obligations);
  spending = Math.round(spending);
  inflows = Math.round(inflows);
  const buffer = spendBuffer(input.spendHistory, n1, spending, R);
  const needTotal = obligations + spending + buffer;
  const free = start + inflows - needTotal;

  // окно проверки — до следующей выплаты того же вида включительно: деньги на аренду после аванса и платежи в день
  // следующей зарплаты должны остаться на карте
  let low = null;
  for (const d of days) {
    if (d.date > end2) break;
    if (!low || num(d.balance) < low.balance) low = { date: d.date, balance: Math.round(num(d.balance)) };
  }
  if (!low) low = { date, balance: start };
  const safe = low.balance - buffer;
  const shortfall = firstNegative(days.map((d) => ({ date: d.date, balance: num(d.balance) })), days.length ? days[0].date : date, addDays(date, R.shortfallDays));

  const raw = Math.min(free, safe, amount);
  let canSave = Math.max(0, floorStep(raw, R.saveStep));
  const minSave = Math.max(R.minSaveAmount, Math.ceil(R.minSaveShare * amount));
  let limitedBy = raw === amount ? 'payout' : safe < free ? 'later' : 'until_next';
  // выписки других банков могут только уменьшить сумму или убрать карточку, но не создать и не увеличить её:
  // тот же расчёт — на прогнозе только по данным банка, берём меньшее
  const bankOnly = basis === 'bank_statement' && Array.isArray(input.bankDays)
    ? payoutSavingsScenario({ ...input, basis: 'bank', balance: input.bankBalance != null ? input.bankBalance : input.balance, days: input.bankDays, bankDays: null, guard: null })
    : null;
  if (bankOnly && bankOnly.canSave < canSave) { canSave = bankOnly.canSave; limitedBy = 'bank_only'; }

  const sav = input.savings || {};
  const hasAccount = !!sav.has;
  const rate = Math.max(0, num(sav.rate));
  const consentOffers = !!(input.consent && input.consent.offers);
  const debts = (input.debts || []).filter((x) => num(x.balance) > 0 && num(x.rateApr) > rate);

  const reasons = [];
  if (input.guard) reasons.push(...scenarioEligibility(input.guard, { type: 'payout_savings', key, date, trigger: 'payout' }, R).reasons);
  if (mode === 'statements') reasons.push('statements_mode');
  else if (!hasAccount && !consentOffers) reasons.push('no_offers_consent');
  if (debts.length) reasons.push('costly_debt');
  if (shortfall) reasons.push('forecast_shortfall');
  if (free < minSave) reasons.push('low_free');
  else if (canSave < minSave) reasons.push('later_need');
  if (bankOnly) reasons.push(...bankOnly.reasons);

  const periodDays = Math.max(1, diffDays(date, end2));
  const interestOf = (x) => ({ amount: Math.round((x * rate * periodDays) / 365), perMonth: Math.round((x * rate * R.monthDays) / 365) });
  const upcoming = [];
  for (const d of days) {
    if (d.date <= end2 || d.date > addDays(date, R.upcomingDays)) continue;
    for (const e of d.events || []) if (-num(e.amount) >= RULES.bigPayment) upcoming.push({ date: d.date, amount: Math.round(-num(e.amount)), id: e.billId || e.recurringId || e.src || 'other' });
  }
  const sharePct = pct(canSave, amount);
  const product = mode === 'statements' ? null : productOf('savings_account', { opens: !hasAccount, rate });
  const variants = [
    { id: 'keep', kind: 'free', amount: 0, leftOnCard: start },
    { id: 'save', kind: 'savings', product, amount: canSave, min: Math.min(R.saveStep, canSave), max: canSave, step: R.saveStep, initial: canSave, interest: interestOf(canSave), leftOnCard: start - canSave },
  ];
  const sorted = sortReasons(reasons);
  return {
    ...head,
    show: sorted.length === 0,
    reasons: sorted,
    payout: { date: p.date, kind: p.kind, amount },
    nextPayout: next ? { date: next.date, kind: next.kind || null, amount: next.amount != null ? Math.round(num(next.amount)) : null } : null,
    start,
    need: { until: end1, days: n1, obligations, spending, buffer, total: needTotal, inflows, items: items.sort((a, b) => b.amount - a.amount || (a.date < b.date ? -1 : 1)) },
    free,
    later: { until: end2, min: low.balance, date: low.date, safe },
    shortfall,
    canSave, minSave, sharePct, keepPct: 100 - sharePct, limitedBy,
    interest: { rate, days: periodDays, ...interestOf(canSave) },
    returnAnytime: sav.withdrawAnytime !== false,
    debts: debts.map((x) => ({ kind: x.kind || 'credit', rateApr: num(x.rateApr) })),
    upcoming,
    consentOffers,
    statementsChecked: !!bankOnly,
    variants,
  };
}

/** Пересчёт для ползунка: сумма, которую выбрал клиент (в пределах «можно отложить», шагом 1 000 ₽). */
export function payoutSavingsAmount(sc, amount) {
  const step = (sc.variants && sc.variants[1] && sc.variants[1].step) || SCENARIO_RULES.saveStep;
  const a = Math.max(0, Math.min(sc.canSave || 0, floorStep(num(amount), step)));
  const rate = (sc.interest && sc.interest.rate) || 0;
  const days = (sc.interest && sc.interest.days) || SCENARIO_RULES.monthDays;
  const total = sc.payout ? sc.payout.amount : 0;
  return {
    amount: a, sharePct: pct(a, total), keepPct: 100 - pct(a, total),
    interest: Math.round((a * rate * days) / 365), perMonth: Math.round((a * rate * SCENARIO_RULES.monthDays) / 365),
    leftOnCard: (sc.start || 0) - a, minAfter: sc.later ? sc.later.min - a : null,
  };
}

// ---------------------------------------------------------------------
// «Планирую покупку»
// ---------------------------------------------------------------------
/**
 * План «копить к дате iTarget»: одинаковые взносы (вверх до 100 ₽) с каждой выплаты банка — после последнего дня,
 * когда прогноз и без взносов ниже запаса (раньше копить не из чего), и до даты покупки включительно.
 * План подходит, если со дня первого взноса остаток карты минус взносы не ниже запаса, а с даты покупки —
 * как «свои деньги» в эту дату: остаток карты − (сумма покупки − уже накопленное) ≥ запас до конца прогноза.
 */
function savePlan(series, pays, iTarget, goal, buffer, R, rate, restart = true) {
  let lastLow = 0;
  if (restart) for (let i = 1; i < iTarget; i++) if (series[i].balance < buffer) lastLow = i;
  let firstFail = null;
  // restart: если взносы упираются в провал прогноза до даты покупки (например, крупный платёж), копить — после него;
  // без restart — ровно с каждой выплаты после сегодняшнего дня (так клиент видит, сколько нужно в месяц)
  for (let attempt = 0; attempt < pays.length + 1; attempt++) {
    const idx = pays.filter((i) => i > lastLow && i <= iTarget);
    if (!idx.length) return { ok: false, why: 'no_payouts', firstShort: firstFail || (lastLow ? series[lastLow].date : null) };
    const per = ceilStep(goal / idx.length, R.planStep);
    let k = 0, paid = 0, fail = -1, minV = Infinity;
    for (let i = idx[0]; i < series.length; i++) {
      while (k < idx.length && idx[k] <= i) { paid += per; k++; }
      const v = i < iTarget ? series[i].balance - paid : series[i].balance - goal;
      if (v < minV) minV = v;
      if (v < buffer && fail < 0) fail = i;
    }
    if (fail >= 0 && !firstFail) firstFail = series[fail].date;
    if (restart && fail >= 0 && fail < iTarget) { lastLow = fail; continue; }
    const dates = idx.map((i) => series[i].date);
    const months = new Set(dates.map((d) => d.slice(0, 7))).size;
    return {
      ok: fail < 0, per, payouts: idx.length, dates, total: per * idx.length, from: dates[0],
      perMonth: ceilStep((per * idx.length) / Math.max(1, months), R.planStep),
      interest: savingsInterest(per, dates, series[iTarget].date, rate), firstShort: fail >= 0 ? series[fail].date : null, minAfter: Math.round(minV),
    };
  }
  return { ok: false, why: 'no_payouts', firstShort: firstFail };
}

/** Рассрочка: условия по каждому сроку, платёжная нагрузка и проверка остатка после платежей. */
function installmentEval(series, iT, T, amount, inst, buffer, R, risk) {
  const rate = num(inst.rateApr);
  const last = series[series.length - 1].date;
  return [...(inst.months || [])].map(Number).filter((m) => m > 0).sort((a, b) => a - b).map((m) => {
    const t = installmentTerms(amount, rate, m, T);
    const pay = Array.from({ length: m }, (_, k) => addMonths(T, k + 1));
    const end = addDays(pay[pay.length - 1], R.tailDays);
    let k = 0, paid = 0, minAfter = null;
    for (let i = iT; i < series.length && series[i].date <= end; i++) {
      while (k < pay.length && pay[k] <= series[i].date) { paid += t.monthly; k++; }
      if (!paid) continue; // до первого платежа рассрочка остаток не меняет
      const v = series[i].balance - paid;
      if (!minAfter || v < minAfter.balance) minAfter = { date: series[i].date, balance: Math.round(v) };
    }
    const load = risk.income > 0 ? (risk.debtPayments + t.monthly) / risk.income : Infinity;
    const covered = last >= end;
    return {
      months: m, monthly: t.monthly, total: t.total, overpay: t.overpay, firstDate: t.first_date, lastDate: t.last_date,
      pskPct: Math.round(rate * 100000) / 1000, pskRub: t.overpay,
      load: Math.round(load * 1000) / 1000, loadOk: load <= R.maxLoad,
      minAfter, affordable: covered && !!minAfter && minAfter.balance >= buffer,
    };
  });
}

/**
 * Кредитная карта: план возврата из свободного остатка — с каждой выплаты после покупки столько, сколько не нужно
 * дальше по прогнозу (минимум прогноза до конца − уже возвращённое − запас), шагом 100 ₽, но не больше долга.
 */
function cardEval(series, pays, iT, T, amount, card, buffer, R, risk) {
  const rate = num(card.rateApr);
  const graceDays = Math.max(0, Math.round(num(card.graceDays)));
  const graceEnd = graceDays > 0 ? addDays(T, graceDays - 1) : T;
  const shortEnd = addMonths(T, R.shortTermMonths);
  const planEnd = addMonths(T, R.planMonths);
  const tailEnd = addDays(series[series.length - 1].date, -R.tailDays);
  const sm = suffixMins(series);
  let debt = amount, repaid = 0;
  const payments = [];
  for (const i of pays) {
    if (i <= iT) continue;
    const d = series[i].date;
    if (d > planEnd || d > tailEnd || debt <= 0) break;
    const room = floorStep(sm[i].value - repaid - buffer, R.planStep);
    const x = Math.min(debt, Math.max(0, room));
    if (x > 0) { payments.push({ date: d, amount: x }); debt -= x; repaid += x; }
  }
  const paidOff = debt <= 0 && payments.length ? payments[payments.length - 1].date : null;
  const withinGrace = !!paidOff && paidOff <= graceEnd;
  const short = !!paidOff && paidOff <= shortEnd;
  // переплата, если не уложиться в льготный период: проценты на остаток долга с даты покупки (условно — верхняя
  // оценка: при выходе из льготного периода проценты начисляются за весь срок)
  let overpay = 0;
  if (!withinGrace) {
    let left = amount, from = T, acc = 0;
    for (const x of payments) { acc += (left * rate * diffDays(from, x.date)) / 365; left -= x.amount; from = x.date; }
    if (left > 0) acc += (left * rate * diffDays(from, planEnd)) / 365;
    overpay = Math.ceil(acc - 1e-9);
  }
  // помесячно: свободный остаток месяца без карты, платёж по карте, что остаётся, долг на конец месяца
  // и самый низкий остаток месяца без карты и с её погашением
  const months = monthlyFree(series).filter((m) => m.month >= monthKey(T) && m.month <= monthKey(paidOff || planEnd));
  let left = amount;
  const monthly = months.map((m) => {
    const pay = payments.filter((x) => monthKey(x.date) === m.month).reduce((s, x) => s + x.amount, 0);
    left -= pay;
    let minBefore = null, minAfter = null, paidBy = 0, j = 0;
    for (const d of series) {
      while (j < payments.length && payments[j].date <= d.date) { paidBy += payments[j].amount; j++; }
      if (monthKey(d.date) !== m.month) continue;
      if (minBefore == null || d.balance < minBefore) minBefore = d.balance;
      if (minAfter == null || d.balance - paidBy < minAfter) minAfter = d.balance - paidBy;
    }
    return { month: m.month, freeBefore: m.free, payment: pay, freeAfter: m.free - pay, debtLeft: left, minBefore: Math.round(minBefore), minAfter: Math.round(minAfter) };
  });
  // платёжная нагрузка: сколько в среднем в месяц нужно вносить, чтобы вернуть долг в разрешённый срок (до конца
  // льготного периода или короткого срока), плюс платежи по другим кредитам — к доходу; досрочный возврат её не повышает
  const deadline = withinGrace ? graceEnd : short ? shortEnd : paidOff || planEnd;
  const spanMonths = Math.max(1, Math.round(diffDays(T, deadline) / R.monthDays));
  const required = Math.ceil(amount / spanMonths);
  const load = risk.income > 0 ? (risk.debtPayments + required) / risk.income : Infinity;
  return {
    limit: num(card.limit), graceDays, graceEnd, rateApr: rate, pskPct: Math.round(rate * 100000) / 1000, conditional: !!card.conditional,
    plan: { payments, paidOff, withinGrace, short, debtLeft: Math.max(0, debt) },
    overpay, pskRub: overpay,
    ifLate: { graceInterest: Math.ceil((amount * rate * graceDays) / 365 - 1e-9), perMonth: Math.ceil((amount * rate * R.monthDays) / 365 - 1e-9) },
    monthly, required, spanMonths, load: Math.round(load * 1000) / 1000, loadOk: load <= R.maxLoad,
  };
}

/** Кредитные варианты на одном ряду прогноза: нехватка, обычный свободный остаток, рассрочка и карта. */
function creditView(series, T, amount, products, R, buffer, risk, today) {
  const iT = indexFrom(series, T);
  const pays = payoutIndexes(series);
  const months = monthlyFree(series);
  return {
    shortfall: firstNegative(series, today, addMonths(T, R.shortTermMonths)),
    typicalFree: typicalFreeOf(months, R),
    months,
    installment: products.installment ? installmentEval(series, iT, T, amount, products.installment, buffer, R, risk) : null,
    card: products.card ? cardEval(series, pays, iT, T, amount, products.card, buffer, R, risk) : null,
  };
}

/**
 * Сценарий «Планирую покупку»: клиент сам вводит сумму и дату. Варианты: own — свои деньги (когда накопится по
 * прогнозу), save — копить к дате (сколько откладывать с выплаты и в месяц), installment — рассрочка (платёж
 * и стоимость в рублях), credit_card — кредитная карта (до какой даты вернуть без переплаты, переплата, как
 * изменится свободный остаток). Кредит — только если: покупка от 50 000 ₽ и не подписка; своих денег к дате нет;
 * нет просрочек и хронической нехватки; в прогнозе нет нехватки до покупки и три месяца после; долг закрывается
 * из свободного остатка в льготный период или за короткий срок; нагрузка не выше порога; согласие на предложения
 * дано; режим — данные банка. Если прогноз учитывает выписки других банков, кредит проверяется ещё и по прогнозу
 * только на данных банка: выписка может убрать кредитный вариант, но не создать его.
 * input — PurchaseInput (docs/tech/scenarios.md, 4.1); результат — PurchaseScenario (4.2).
 */
export function purchaseScenario(input) {
  const R = rulesOf(input);
  const today = input.today;
  const T = input.date;
  const amount = Math.round(num(input.amount));
  const mode = input.mode === 'statements' ? 'statements' : 'bank';
  const basis = input.basis === 'bank_statement' ? 'bank_statement' : 'bank';
  const purpose = input.purpose === 'subscription' || input.category === 'subscriptions' ? 'subscription' : 'purchase';
  const consentOffers = !!(input.consent && input.consent.offers);
  const head = { type: 'purchase', key: 'purchase', trigger: 'action', today, date: T, amount, purpose, mode, basis, consentOffers };
  if (!isDate(today) || !isDate(T) || T < today || !(amount > 0)) return { ...head, ok: false, show: false, reasons: ['invalid_input'], variants: [] };
  const series = seriesOf(today, input.balance, input.days);
  const lastOk = addDays(series[series.length - 1].date, -R.tailDays);
  if (T > lastOk) return { ...head, ok: false, show: false, reasons: ['beyond_forecast'], variants: [] };

  const iT = indexFrom(series, T);
  const pays = payoutIndexes(series);
  const planned31 = series.slice(1, 1 + R.tailDays).reduce((s, d) => s + d.spend, 0);
  const buffer = spendBuffer(input.spendHistory, R.tailDays, planned31, R);
  const sav = input.savings || {};
  const rate = Math.max(0, num(sav.rate));
  const S = input.useSavings && sav.balance > 0 ? num(sav.balance) : 0; // уже накопленное не учитываем без явного выбора клиента
  const risk = { overdue: !!(input.risk && input.risk.overdue), debtPayments: Math.max(0, num(input.risk && input.risk.debtPayments)), income: Math.max(0, num(input.risk && input.risk.income)) };

  // свои деньги: первая дата, с которой покупка не уводит прогноз ниже запаса до конца горизонта
  const sm = suffixMins(series, S);
  let iOwn = -1;
  for (let i = 0; i < series.length && series[i].date <= lastOk; i++) if (sm[i].value - amount >= buffer) { iOwn = i; break; }
  const ownByTarget = iOwn >= 0 && iOwn <= iT;
  const own = {
    id: 'own', kind: 'free', baseline: true,
    date: iOwn >= 0 ? series[iOwn].date : null, byTarget: ownByTarget, reach: ownByTarget ? 'target' : iOwn >= 0 ? 'later' : 'beyond',
    fromSavings: Math.min(S, amount), short: Math.max(0, Math.ceil(amount + buffer - sm[iT].value)),
    ifBought: { min: Math.round(sm[iT].value - amount), date: sm[iT].date }, // если купить в желаемую дату: минимум прогноза после
  };

  // копить к дате: те же деньги, что «свои», но частями с каждой выплаты и с процентами на счёте; к желаемой
  // дате не получается — ближайшая выплата, к которой получается (не раньше, чем хватит своих денег)
  const goal = Math.max(0, amount - S);
  const empty = { ok: ownByTarget, per: 0, payouts: 0, dates: [], total: 0, perMonth: 0, interest: 0, firstShort: null, from: null };
  // ровный план с каждой выплаты; не выдерживает — тот же срок, но копить после провала прогноза; затем — позже
  const naive = goal === 0 ? empty : savePlan(series, pays, iT, goal, buffer, R, rate, false);
  let plan = naive.ok || goal === 0 ? naive : savePlan(series, pays, iT, goal, buffer, R, rate, true);
  const asked = plan.ok ? plan : naive;
  let reachIdx = plan.ok ? iT : -1;
  if (!plan.ok && goal > 0 && iOwn >= 0) {
    for (const i of pays) {
      if (i <= iT || i < iOwn || series[i].date > lastOk) continue;
      const alt = savePlan(series, pays, i, goal, buffer, R, rate, true);
      if (alt.ok) { reachIdx = i; plan = alt; break; }
    }
  }
  // продукт копилки: свой накопительный счёт — без согласия на предложения; открыть новый — только с согласием;
  // в режиме «Мои выписки» — просто план «откладывать», без продукта банка
  let saveProduct = null;
  if (mode !== 'statements') saveProduct = productOf('savings_account', { opens: !sav.has, rate, ...(sav.has || consentOffers ? {} : { needsConsent: true }) });
  const planOf = (p) => ({ perPayout: p.per || 0, payouts: p.payouts || 0, perMonth: p.perMonth || 0, total: p.total || 0, from: p.from || null });
  const save = {
    id: 'save', kind: 'savings', product: saveProduct,
    // к желаемой дате: сколько откладывать (и с какого дня прогноз это не выдерживает, если не получается)
    target: T, byTarget: reachIdx === iT, ...planOf(asked), interest: asked.ok ? asked.interest || 0 : 0, firstShort: asked.firstShort || null,
    // ближайшая выплата, к которой план получается, если к желаемой дате — нет
    date: reachIdx >= 0 ? series[reachIdx].date : null,
    reach: reachIdx > iT ? { date: series[reachIdx].date, ...planOf(plan), interest: plan.interest || 0 } : null,
    fromSavings: Math.min(S, amount),
  };

  // кредит: общие запреты, затем проверка на прогнозе — и на прогнозе только по данным банка, если учтены выписки
  const products = input.products || {};
  const history = (input.history || []).slice(-R.chronicMonths);
  const shortMonths = history.filter((m) => num(m.net) < 0).length;
  const view = creditView(series, T, amount, products, R, buffer, risk, today);
  const bankView = basis === 'bank_statement' && Array.isArray(input.bankDays)
    ? creditView(seriesOf(today, input.bankBalance != null ? input.bankBalance : input.balance, input.bankDays), T, amount, products, R, buffer, risk, today)
    : null;
  const views = bankView ? [view, bankView] : [view];
  const typicalFree = view.typicalFree;
  const typicalBank = bankView ? bankView.typicalFree : typicalFree;
  const chronic = (typicalBank != null && typicalBank <= 0) || shortMonths >= R.chronicShort;

  const gate = [];
  if (mode === 'statements') gate.push('statements_mode');
  if (!consentOffers) gate.push('no_offers_consent');
  if (purpose === 'subscription') gate.push('subscription');
  if (amount < R.creditMinAmount) gate.push('small_amount');
  if (ownByTarget) gate.push('own_enough');
  if (risk.overdue) gate.push('overdue');
  if (chronic) gate.push('chronic_shortfall');
  if (views.some((v) => v.shortfall)) gate.push('forecast_shortfall');

  const variants = [own, save];
  if (products.installment && view.installment) {
    const inst = products.installment;
    const reasons = [...gate];
    if (amount > num(inst.maxAmount, Infinity)) reasons.push('over_limit');
    // срок подходит, только если и платёж по силам по прогнозу, и нагрузка не выше порога — на каждом ряду прогноза
    const options = view.installment.map((o, k) => {
      const affordable = views.every((v) => v.installment[k].affordable);
      const loadOk = views.every((v) => v.installment[k].loadOk);
      return { ...o, affordable, loadOk, available: affordable && loadOk };
    });
    if (!options.some((o) => o.available)) {
      const fit = options.filter((o) => o.affordable);
      if (!fit.length) reasons.push('unaffordable');
      if ((fit.length ? fit : options).every((o) => !o.loadOk)) reasons.push('high_load');
    }
    const sorted = sortReasons(reasons);
    const pick = sorted.length ? options[0] || null : options.find((o) => o.available) || null; // самый короткий подходящий срок — меньше переплата
    variants.push({
      id: 'installment', kind: 'credit', product: productOf('installment'), available: sorted.length === 0, reasons: sorted,
      rateApr: num(inst.rateApr), conditional: !!inst.conditional, maxAmount: num(inst.maxAmount, null),
      options, months: pick ? pick.months : null, monthly: pick ? monthlyWith(view.months, T, pick) : [],
      decision: 'after_application', basis: 'bank',
    });
  }
  if (products.card && view.card) {
    const reasons = [...gate];
    if (amount > num(products.card.limit)) reasons.push('over_limit');
    for (const v of views) {
      if (!(v.card.plan.withinGrace || v.card.plan.short)) reasons.push('long_repayment');
      if (!v.card.loadOk) reasons.push('high_load');
    }
    const sorted = sortReasons(reasons);
    variants.push({
      id: 'credit_card', kind: 'credit', product: productOf('credit_card'), available: sorted.length === 0, reasons: sorted,
      ...view.card, typicalFree, decision: 'after_application', basis: 'bank',
    });
  }
  const credit = variants.filter((v) => v.kind === 'credit');
  return {
    ...head, ok: true, show: true, reasons: [],
    buffer, typicalFree, freeByMonth: view.months.slice(0, R.planMonths + 1),
    // нехватка в прогнозе и без покупки: о ней — блок «Что можно сделать», покупка её только углубит
    baselineShort: firstNegative(series, addDays(today, 1), series[series.length - 1].date),
    chronic: { flag: chronic, typicalFree: typicalBank, shortMonths, months: history.length },
    variants,
    credit: {
      offered: credit.some((v) => v.available), blocked: credit.filter((v) => !v.available).map((v) => v.id),
      gate: sortReasons(gate), statementsChecked: !!bankView,
    },
  };
}

/** Помесячно для рассрочки: свободный остаток без неё, платёж и что остаётся. */
function monthlyWith(months, T, o) {
  const first = monthKey(o.firstDate), last = monthKey(o.lastDate);
  return months.filter((m) => m.month >= monthKey(T) && m.month <= last).map((m) => {
    const pay = m.month >= first ? o.monthly : 0;
    return { month: m.month, freeBefore: m.free, payment: pay, freeAfter: m.free - pay };
  });
}

// ---------------------------------------------------------------------
// Частота показа и отказы
// ---------------------------------------------------------------------
/** Пустое состояние частоты: что и когда показывали, отказы подряд, пауза, «Не показывать такие сценарии». */
export function scenarioGuard() {
  return { v: 1, day: null, keys: [], types: {} };
}
const typeState = (g, type) => ({ declines: 0, pausedUntil: null, off: false, lastKey: null, lastAction: null, ...((g && g.types && g.types[type]) || {}) });

/**
 * Можно ли показать карточку сценария: не больше одной карточки в день (повтор той же — можно), пауза после двух
 * отказов подряд, «Не показывать такие сценарии», решённый сценарий не повторяется. Сценарий, который клиент
 * открыл сам («Планирую покупку», trigger: 'action'), ограничениям частоты не подчиняется.
 * req: { type, key, date, trigger }. Ответ: { ok, reasons }.
 */
export function scenarioEligibility(guard, req, rules = SCENARIO_RULES) {
  const R = { ...SCENARIO_RULES, ...(rules || {}) };
  if (!req || req.trigger === 'action') return { ok: true, reasons: [] };
  const g = guard || scenarioGuard();
  const t = typeState(g, req.type);
  const id = `${req.type}|${req.key}`;
  const reasons = [];
  if (t.off) reasons.push('opted_out');
  if (t.pausedUntil && req.date <= t.pausedUntil) reasons.push('paused');
  if (g.day === req.date && (g.keys || []).length >= R.cardsPerDay && !(g.keys || []).includes(id)) reasons.push('daily_limit');
  if (t.lastKey === req.key && ['accepted', 'declined', 'dismissed'].includes(t.lastAction)) reasons.push('already_decided');
  const sorted = sortReasons(reasons);
  return { ok: sorted.length === 0, reasons: sorted };
}

/**
 * Новое состояние частоты после действия клиента (исходное не меняется).
 * ev: { type, key, date, action, trigger }: shown — показали; accepted — выбрал продукт; declined — «Оставить как
 * есть» или «Не сейчас»; dismissed — закрыл без выбора; opt_out — «Не показывать такие сценарии»; opt_in — включил
 * снова. Два отказа подряд (declined или dismissed) — пауза pauseDays; выбор варианта с продуктом обнуляет счётчик.
 * Карточка остаётся той же до решения клиента: показ в другой день окна выплаты — не новая карточка.
 */
export function recordScenario(guard, ev, rules = SCENARIO_RULES) {
  const R = { ...SCENARIO_RULES, ...(rules || {}) };
  const g = guard ? { ...guard, keys: [...(guard.keys || [])], types: { ...(guard.types || {}) } } : scenarioGuard();
  if (!ev || !ev.type) return g;
  // сценарий, который клиент открыл сам, не расходует дневной лимит карточек и не копит отказы
  if (ev.trigger === 'action' && ev.action !== 'opt_out' && ev.action !== 'opt_in') return g;
  const t = typeState(g, ev.type);
  const id = `${ev.type}|${ev.key}`;
  switch (ev.action) {
    case 'shown':
      if (g.day !== ev.date) { g.day = ev.date; g.keys = [id]; } else if (!g.keys.includes(id)) g.keys.push(id);
      break;
    case 'accepted':
      Object.assign(t, { declines: 0, lastKey: ev.key, lastAction: 'accepted' });
      break;
    case 'declined':
    case 'dismissed':
      t.declines += 1;
      Object.assign(t, { lastKey: ev.key, lastAction: ev.action });
      if (t.declines >= R.declinesToPause) Object.assign(t, { declines: 0, pausedUntil: addDays(ev.date, R.pauseDays) });
      break;
    case 'opt_out':
      t.off = true;
      break;
    case 'opt_in':
      Object.assign(t, { off: false, pausedUntil: null, declines: 0 });
      break;
    default:
      return g;
  }
  g.types[ev.type] = t;
  return g;
}

// ---------------------------------------------------------------------
// События для метрик: только коды, флаги и корзины сумм
// ---------------------------------------------------------------------
const AMOUNT_EDGES = [[1000, 'lt_1k'], [5000, '1k_5k'], [10000, '5k_10k'], [25000, '10k_25k'], [50000, '25k_50k'], [100000, '50k_100k'], [250000, '100k_250k'], [500000, '250k_500k']];
/** Корзина суммы в рублях: 'lt_1k', '1k_5k', … '250k_500k', 'ge_500k'; 0 и меньше — 'zero'. */
export function amountBucket(x) {
  const v = num(x, NaN);
  if (!Number.isFinite(v) || v <= 0) return 'zero';
  for (const [edge, code] of AMOUNT_EDGES) if (v < edge) return code;
  return 'ge_500k';
}
/** Корзина доли (0…1): 'lt_10', '10_25', '25_50', '50_75', '75_90', 'ge_90'; 0 — 'zero'. */
export function shareBucket(p) {
  const v = num(p, NaN);
  if (!Number.isFinite(v) || v <= 0) return 'zero';
  return v < 0.1 ? 'lt_10' : v < 0.25 ? '10_25' : v < 0.5 ? '25_50' : v < 0.75 ? '50_75' : v < 0.9 ? '75_90' : 'ge_90';
}
/** Корзина срока в днях: 'today', 'lt_1m', '1_3m', '3_6m', '6_12m', 'ge_12m'. */
export function horizonBucket(days) {
  const v = num(days, NaN);
  if (!Number.isFinite(v) || v <= 0) return 'today';
  return v < 31 ? 'lt_1m' : v < 92 ? '1_3m' : v < 183 ? '3_6m' : v < 366 ? '6_12m' : 'ge_12m';
}

const EVENT_PARAMS = Object.freeze({
  scenario_shown: ['scenario', 'trigger', 'basis', 'variants', 'amount_bucket', 'share_bucket', 'limited_by', 'consent_offers'],
  scenario_skipped: ['scenario', 'trigger', 'basis', 'reasons'],
  scenario_variant: ['scenario', 'trigger', 'variant', 'amount_bucket', 'share_bucket', 'months'],
  scenario_amount: ['scenario', 'trigger', 'amount_bucket', 'share_bucket'],
  scenario_link: ['scenario', 'trigger', 'variant', 'product', 'amount_bucket', 'months', 'grace'],
  scenario_decline: ['scenario', 'trigger', 'how'],
  scenario_optout: ['scenario', 'trigger'],
  scenario_optin: ['scenario', 'from'],
  purchase_open: ['from'],
  purchase_calc: ['scenario', 'basis', 'purpose', 'amount_bucket', 'horizon', 'variants', 'blocked', 'reasons', 'grace', 'consent_offers'],
});
/** Имена событий сценариев (реестр — docs/analytics/metrics.md, предложение — docs/tech/scenarios.md, раздел 6). */
export const SCENARIO_EVENTS = Object.freeze(Object.keys(EVENT_PARAMS));

const codeOf = (x) => (typeof x === 'string' && CODE.test(x) ? x : null);
const codesOf = (xs) => (Array.isArray(xs) ? xs.map(codeOf).filter(Boolean) : []);

/**
 * Параметры события сценария для track(name, params): только коды, флаги, срок рассрочки и корзины сумм —
 * без дат, точных сумм, названий и текстов. sc — результат payoutSavingsScenario или purchaseScenario (или null),
 * extra: { variant, amount, months, how, from }. Неизвестное имя события — null.
 */
export function scenarioEvent(name, sc = null, extra = {}) {
  const keys = EVENT_PARAMS[name];
  if (!keys) return null;
  const s = sc || {};
  const x = extra || {};
  const params = {};
  const put = (k, v) => { if (keys.includes(k) && v != null) params[k] = v; };
  const variants = s.variants || [];
  const chosen = x.variant ? variants.find((v) => v.id === x.variant) || null : null;
  // сумма покупки — то, что ввёл клиент; «можно отложить» — из прогноза: если прогноз учитывает выписки других
  // банков, корзин этой суммы в журнале нет (так журнал не говорит о деньгах в другом банке)
  const hidden = s.type === 'payout_savings' && s.basis === 'bank_statement';
  const amount = hidden ? NaN : x.amount != null ? num(x.amount, NaN) : s.type === 'purchase' ? num(s.amount, NaN) : num(s.canSave, NaN);
  const payout = s.payout && s.payout.amount > 0 ? s.payout.amount : 0;
  // предложенные варианты: бесплатные — всегда, кредитные — только допущенные; «отложить 0 ₽» не считается
  const offered = (v) => (v.kind === 'credit' ? !!v.available : v.id !== 'save' || s.type !== 'payout_savings' || s.canSave > 0);
  put('scenario', codeOf(s.type));
  put('trigger', codeOf(s.trigger));
  put('basis', codeOf(s.basis));
  put('purpose', codeOf(s.purpose));
  if (Number.isFinite(amount)) put('amount_bucket', amountBucket(amount));
  if (payout && Number.isFinite(amount)) put('share_bucket', shareBucket(amount / payout));
  put('limited_by', codeOf(s.limitedBy));
  if (s.consentOffers != null) put('consent_offers', !!s.consentOffers);
  put('variants', codesOf(variants.filter(offered).map((v) => v.id)));
  if (s.credit) put('blocked', codesOf(s.credit.blocked));
  const why = s.type === 'purchase' ? variants.filter((v) => v.kind === 'credit' && !v.available).flatMap((v) => v.reasons || []) : s.reasons || [];
  put('reasons', codesOf(sortReasons(why)));
  if (s.type === 'purchase' && isDate(s.today) && isDate(s.date)) put('horizon', horizonBucket(diffDays(s.today, s.date)));
  const card = variants.find((v) => v.id === 'credit_card');
  if (card && card.plan && (name === 'purchase_calc' || x.variant === 'credit_card')) put('grace', !!card.plan.withinGrace);
  put('variant', codeOf(x.variant));
  put('product', codeOf(x.product || (chosen && chosen.product ? chosen.product.id : null)));
  if ([3, 6, 12, 24].includes(+x.months)) put('months', +x.months);
  put('how', codeOf(x.how));
  put('from', codeOf(x.from));
  return { name, params };
}

// ---------------------------------------------------------------------
// Входы сценариев из состояния модели (данные API банка и прогноз)
// ---------------------------------------------------------------------
/**
 * Прогноз до даты until: прогноз модели с продлённым горизонтом и ежемесячными платежами принятых рассрочек
 * (в прогнозе модели их нет: до 31 декабря они не начинаются). Возвращает { asOf, opening, days }.
 */
export function scenarioProjection(state, until) {
  const ctx = state.ctx;
  const end = isDate(until) && until > ctx.horizonEnd ? until : ctx.horizonEnd;
  const fc = forecast(end === ctx.horizonEnd ? state : { ...state, ctx: { ...ctx, horizonEnd: end } });
  const inst = [];
  for (const p of state.products || []) {
    if (p.type !== 'installment' || !(p.monthly > 0) || !(p.months > 0) || !isDate(p.date)) continue;
    for (let k = 1; k <= p.months; k++) inst.push({ date: addMonths(p.date, k), amount: p.monthly, productId: p.id });
  }
  if (!inst.length) return { asOf: fc.asOf, opening: fc.opening, days: fc.days };
  inst.sort(byDate);
  let paid = 0, k = 0;
  const days = fc.days.map((d) => {
    const evs = [];
    while (k < inst.length && inst[k].date <= d.date) {
      if (inst[k].date === d.date) evs.push({ id: `inst_payment:${d.date}`, date: d.date, amount: -inst[k].amount, src: 'inst_payment', dir: 'out', productId: inst[k].productId });
      paid += inst[k].amount;
      k++;
    }
    return paid || evs.length ? { ...d, balance: Math.round((d.balance - paid) * 100) / 100, events: evs.length ? [...d.events, ...evs] : d.events } : d;
  });
  return { asOf: fc.asOf, opening: fc.opening, days };
}

/**
 * Ряд прогноза с дня date: остаток на начало ряда и дни с date включительно. «Сегодня» демо — конец дня as_of
 * и дни после него; будущий день — конец предыдущего дня и дни с date. Дня нет в прогнозе — null.
 */
function seriesFrom(proj, date, asOf) {
  if (date <= asOf) return { balance: proj.opening, days: proj.days };
  const i = proj.days.findIndex((d) => d.date === date);
  if (i < 0) return null;
  return { balance: i === 0 ? proj.opening : proj.days[i - 1].balance, days: proj.days.slice(i) };
}

/** Выплаты банка: зарплата и аванс по графику (как в прогнозе) и отпускные из планов, по дате. */
function bankPayouts(state, from, to) {
  const ctx = state.ctx;
  const list = payouts(ctx, from, to, settingsOf(state)).map((p) => ({ date: p.date, kind: p.kind, amount: p.amount }));
  if (state.mode !== 'manual') for (const inc of (ctx.planned && ctx.planned.incomes) || []) if (inc.date >= from && inc.date <= to) list.push({ date: inc.date, kind: inc.kind, amount: inc.amount });
  return list.sort(byDate);
}

/** Кредиты клиента, которые действуют в дату date: лимит до выплаты, рассрочка до последнего платежа. */
function activeDebts(state, date) {
  const out = [];
  for (const p of state.products || []) {
    if (p.type === 'limit' && p.date <= date && date < p.payday) out.push({ kind: 'limit', balance: p.limit, rateApr: p.rate });
    if (p.type === 'installment' && p.date <= date && date < p.last_date) {
      const r = p.rate / 12;
      const k = Array.from({ length: p.months }, (_, i) => addMonths(p.date, i + 1)).filter((d) => d <= date).length;
      const left = r > 0 ? p.amount * Math.pow(1 + r, k) - (p.monthly * (Math.pow(1 + r, k) - 1)) / r : p.amount - p.monthly * k;
      out.push({ kind: 'installment', balance: Math.max(0, Math.round(left)), rateApr: p.rate });
    }
  }
  return out;
}

/** Есть ли у клиента накопительный счёт (в контексте модели запасной счёт создаётся всегда — смотрим ставку и остаток). */
const hasSavingsAccount = (ctx) => !!(ctx.saveAccount && (ctx.saveAccount.rate > 0 || ctx.saveAccount.balance > 0));

/**
 * PayoutInput из состояния модели для дня date (по умолчанию — «сегодня» демо): последняя выплата банка не раньше
 * чем за payoutWindowDays дней. Нет такой выплаты или дата раньше «сегодня» — null.
 * opts: { date, guard, consent, mode, basis, bankState, kinds, debts, rules }.
 * bankState — состояние без выписок других банков (нужно, только если прогноз учитывает выписки).
 */
export function payoutScenarioInput(state, opts = {}) {
  const ctx = state.ctx;
  const R = rulesOf(opts);
  const date = opts.date || ctx.asOf;
  if (!isDate(date) || date < ctx.asOf) return null;
  const kinds = opts.kinds || PAYOUT_KINDS;
  const until = addDays(date, Math.max(R.upcomingDays, R.shortfallDays, R.checkDays + 31));
  const list = bankPayouts(state, addDays(date, -R.payoutWindowDays - 1), until).filter((p) => kinds.includes(p.kind));
  const payout = list.filter((p) => p.date <= date && p.date >= addDays(date, -R.payoutWindowDays)).pop();
  if (!payout) return null;
  const main = seriesFrom(scenarioProjection(state, until), date, ctx.asOf);
  const bank = opts.bankState ? seriesFrom(scenarioProjection(opts.bankState, until), date, ctx.asOf) : null;
  if (!main || (opts.bankState && !bank)) return null;
  const after = list.filter((p) => p.date > date);
  const nextSame = list.find((p) => p.date > payout.date && p.kind === payout.kind && p.kind !== 'vacation_pay') || null;
  return {
    date, payout, nextPayout: after[0] || null, nextSame: nextSame ? { date: nextSame.date, kind: nextSame.kind } : null,
    balance: main.balance, days: main.days,
    bankBalance: bank ? bank.balance : undefined, bankDays: bank ? bank.days : undefined,
    spendHistory: ctx.history ? ctx.history.days.map((d) => d.amount) : [],
    savings: { has: hasSavingsAccount(ctx), rate: ctx.saveAccount ? ctx.saveAccount.rate : 0, withdrawAnytime: true },
    debts: opts.debts || activeDebts(state, date),
    consent: opts.consent || { offers: false },
    mode: opts.mode || 'bank', basis: opts.basis || 'bank',
    guard: opts.guard || null,
    rules: opts.rules || null,
  };
}

/** Поступления минус списания по месяцам истории операций банка (последние months полных месяцев до today). */
function historyMonths(transactions, today, months) {
  const out = [];
  const cur = monthKey(today);
  const sums = new Map();
  for (const t of transactions || []) {
    const mk = monthKey(t.date);
    if (mk >= cur) continue;
    sums.set(mk, (sums.get(mk) || 0) + num(t.amount));
  }
  for (const [month, net] of [...sums].sort((a, b) => (a[0] < b[0] ? -1 : 1))) out.push({ month, net: Math.round(net) });
  return out.slice(-months);
}

/**
 * PurchaseInput из состояния модели: прогноз на год вперёд (и на 13 месяцев после даты покупки — для рассрочки),
 * накопительный счёт, предодобренные рассрочка и кредитная карта, доход и платежи по кредитам, история по месяцам.
 * opts: { amount, date, purpose, category, today, consent, mode, basis, bankState, useSavings, risk, rules }.
 * bankState — состояние без выписок других банков (нужно, только если прогноз учитывает выписки).
 */
export function purchaseScenarioInput(state, opts = {}) {
  const ctx = state.ctx;
  const R = rulesOf(opts);
  const today = opts.today || ctx.asOf;
  const date = isDate(opts.date) ? opts.date : today;
  const pre = ctx.preapproved || {};
  // горизонт: год вперёд и не меньше самого длинного срока рассрочки или плана по карте после покупки плюс месяц
  const term = Math.max(R.planMonths, ...((pre.installment && pre.installment.months) || []).map(Number).filter((m) => m > 0));
  const until = [addDays(today, R.projectionDays), addDays(addMonths(date, term), R.tailDays + 1)].sort().pop();
  const proj = scenarioProjection(state, until);
  const cl = pre.credit_limit || null;
  const cc = pre.credit_card || null;
  const s = settingsOf(state);
  const income = Math.round(num(s.gross) * (1 - num(ctx.ndfl, 0.13)));
  const instRate = pre.installment ? (pre.installment.rate_apr != null ? pre.installment.rate_apr : cl ? cl.rate_apr : 0) : 0;
  const debtPayments = (state.products || []).filter((p) => p.type === 'installment' && p.last_date > today).reduce((sum, p) => sum + num(p.monthly), 0);
  const risk = { overdue: false, debtPayments, income, ...(opts.risk || {}) };
  const bank = opts.bankState ? scenarioProjection(opts.bankState, until) : null;
  return {
    today, amount: opts.amount, date, purpose: opts.purpose || 'purchase', category: opts.category || null,
    balance: proj.opening, days: proj.days,
    bankBalance: bank ? bank.opening : undefined, bankDays: bank ? bank.days : undefined,
    spendHistory: ctx.history ? ctx.history.days.map((d) => d.amount) : [],
    savings: { has: hasSavingsAccount(ctx), balance: ctx.saveAccount ? ctx.saveAccount.balance : 0, rate: ctx.saveAccount ? ctx.saveAccount.rate : 0 },
    useSavings: !!opts.useSavings,
    products: {
      installment: pre.installment ? { maxAmount: pre.installment.max_amount, months: pre.installment.months, rateApr: instRate, conditional: pre.installment.rate_apr == null } : null,
      card: cc || cl ? {
        limit: cc ? cc.amount : cl.amount, rateApr: cc ? cc.rate_apr : cl.rate_apr,
        graceDays: cc && cc.grace_days != null ? cc.grace_days : DEMO_CARD.graceDays, conditional: !cc,
      } : null,
    },
    risk,
    history: historyMonths(ctx.transactions, today, R.chronicMonths),
    consent: opts.consent || { offers: false },
    mode: opts.mode || 'bank', basis: opts.basis || 'bank',
    rules: opts.rules || null,
  };
}
