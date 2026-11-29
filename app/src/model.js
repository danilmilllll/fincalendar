import { spendingByCategory, refundsTotal, categorize, explainCategory, isOwnTransfer, foldForMatch } from './categories.js';
import { LABELS } from './statement/classify.js';

// =====================================================================
// Финкалендарь — модель демо (чистые функции: без DOM, без глобального состояния).
// Порядок: даты → производственный календарь → доход → регулярные платежи →
// история трат и характер дня → прогноз → потребности и офферы → «Что банк узнаёт» → аудит.
// Встраивается в app/index.html сборкой app/build.mjs и проверяется app/test/model.test.mjs.
// Правила — docs/04-demo-spec.md (раздел 9 приоритетнее), допущения — docs/assumptions.md (A, C).
// =====================================================================

/** Пороги и шаги модели (числа из спецификации и допущений). */
export const RULES = Object.freeze({
  bigPayment: 50000,        // крупный платёж (§5)
  paymentChar: 5000,        // подпись «платёж» в сетке (§4)
  quiet: 0.7, busy: 1.3,    // пороги характера дня (§4)
  historyDays: 90,          // окно истории (C-2)
  pairMinObs: 4,            // минимум наблюдений в паре «день недели × половина» (9.3.1)
  cutStep: 50, cutBuffer: 500, cutMin: 300,       // лимит трат (C-4)
  limitStep: 1000,          // округление лимита (A-5)
  saveStep: 100,            // округление взноса копилки (C-6)
  reduceStep: 500,          // шаг уменьшенного взноса (9.4.1)
  incomeShare: 0.5, incomeBuffer: 1000, incomeStep: 1000, // «Отложить из отпускных» (C-10)
  tolerance: 0.10, utilitiesTolerance: 0.15,      // разброс сумм регулярного платежа (§3)
  monthly: [28, 33], semiannual: [170, 190],      // интервалы между списаниями (§3)
  minRepeats: 3, regularRepeats: 5,               // «похоже» / «регулярный» (§3)
  onTimeBefore: 7, onTimeAfter: 2,                // «вовремя» (C-2)
  manualDaily: 1200,        // траты в день в ручном режиме (C-11)
  // v3 (docs/ux/mvp-v3-spec.md, раздел 11)
  statementsHorizon: 60,    // горизонт прогноза «Мои выписки», дней (Д-3)
  staleDays: 14,            // выписка устарела, если её конец раньше «сегодня» больше чем на 14 дней (Д-5)
  recurringOn: 0.65,        // регулярный кандидат выписки включён по умолчанию от этой уверенности (Д-14)
  lowConfidence: 0.7,       // строка выписки разобрана неуверенно (Д-4)
  historyMinDays: 28,       // подписи трат в «Мои выписки» — при истории не короче 4 недель (4.10)
  forecastMinDays: 56,      // «Мои выписки»: история выписок короче 8 недель — по ней не найти месячную выплату (условно)
  sparseShare: 0.5,         // траты по выпискам меньше чем в половине дней — «тихо» не подписываем (условно)
  sameShare: 0.01,          // «столько же», если траты отличаются меньше чем на 1 % (3.17, условно)
  catDeltaMin: 10,          // чип изменения категории — от 10 % (условно)
  // копилка к крупному платежу (docs/ux/scenarios.md, 7; условно): к дате платежа она собирает меньше 10 % суммы —
  // вариантом не считается (строка без кнопки, рядом с кредитом на платёж не стоит), меньше половины — не главная кнопка экрана
  saveUseful: 0.1,
  saveMain: 0.5,
  billPartStep: 1000,       // часть крупного платежа в срок при оплате частями — шагом 1 000 ₽ (условно)
});

/** Условные параметры партнёрских офферов (A-10, C-7). */
export const PARTNER = Object.freeze({ insurancePrice: 1500, travelPct: 5, busyPct: 3 });

/** Платежи, которые клиент подтвердил раньше (§3): аренда и ЖКУ. */
export const PRECONFIRMED = Object.freeze(['rent', 'utilities']);

/** Порядок вариантов внутри группы (9.6). */
export const TYPE_ORDER = Object.freeze(['limit', 'move', 'savings_reduce', 'cut', 'savings_cancel',
  'bill_move', 'savings', 'installment', 'insurance', 'travel_cashback', 'fx', 'income_savings', 'busy_cashback']);

const SPEND = new Set(['groceries', 'everyday']);
const OBLIGATORY = new Set(['rent', 'utilities', 'education', 'telecom', 'subscriptions', 'sport']);
const CATEGORY_ID = { rent: 'rent', utilities: 'utilities', telecom: 'telecom', subscriptions: 'cinema', sport: 'fitness', education: 'education' };
const PAYOUT_SRC = new Set(['advance', 'salary', 'vacation_pay']);
/** Категория операции банка → общее название регулярного платежа (copy.md, 17.1): юридические названия не показываем. */
export const BANK_NAME_ID = Object.freeze({ ...CATEGORY_ID });
/** Выплата: зарплата, аванс, отпускные; в «Мои выписки» — регулярные поступления из выписок (payout: true). */
const isPayoutEv = (e) => PAYOUT_SRC.has(e.src) || e.payout === true;

// ---------------------------------------------------------------------
// Даты: строки ISO 'YYYY-MM-DD', арифметика в UTC (часовой пояс не влияет)
// ---------------------------------------------------------------------
const DAY_MS = 86400000;
export const pad2 = (n) => String(n).padStart(2, '0');
export const ymd = (y, m, d) => `${y}-${pad2(m)}-${pad2(d)}`;
export const toUTC = (date) => Date.UTC(+date.slice(0, 4), +date.slice(5, 7) - 1, +date.slice(8, 10));
export const fromUTC = (t) => new Date(t).toISOString().slice(0, 10);
export const addDays = (date, n) => fromUTC(toUTC(date) + n * DAY_MS);
export const diffDays = (a, b) => Math.round((toUTC(b) - toUTC(a)) / DAY_MS);
/** День недели: 0 — понедельник … 6 — воскресенье. */
export const weekday = (date) => (new Date(toUTC(date)).getUTCDay() + 6) % 7;
export const daysInMonth = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate();
export const monthKey = (date) => date.slice(0, 7);
export const monthParts = (month) => ({ y: +month.slice(0, 4), m: +month.slice(5, 7) });
export function shiftMonth(month, n) {
  const { y, m } = monthParts(month);
  const t = y * 12 + (m - 1) + n;
  return `${Math.floor(t / 12)}-${pad2((t % 12) + 1)}`;
}
export function addMonths(date, n) {
  const { y, m } = monthParts(shiftMonth(monthKey(date), n));
  return ymd(y, m, Math.min(+date.slice(8, 10), daysInMonth(y, m)));
}
export function monthDays(month) {
  const { y, m } = monthParts(month);
  return Array.from({ length: daysInMonth(y, m) }, (_, i) => ymd(y, m, i + 1));
}
export function datesBetween(from, to) {
  const out = [];
  for (let d = from; d <= to; d = addDays(d, 1)) out.push(d);
  return out;
}
export function monthsBetween(from, to) {
  const out = [];
  for (let mk = monthKey(from); mk <= monthKey(to); mk = shiftMonth(mk, 1)) out.push(mk);
  return out;
}
export function median(xs) {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const h = s.length >> 1;
  return s.length % 2 ? s[h] : (s[h - 1] + s[h]) / 2;
}
export const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const ceilTo = (x, step) => Math.ceil(x / step - 1e-9) * step;
const floorTo = (x, step) => Math.floor(x / step + 1e-9) * step;
const byDate = (a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0);
/** Наибольшее v = lo + k·step ≤ hi, при котором ok(v) (ok монотонно: из ok(v) следует ok(v − step)); иначе null. */
function largestOk(lo, hi, step, ok) {
  if (hi < lo || !ok(lo)) return null;
  let a = 0, b = Math.floor((hi - lo) / step + 1e-9);
  while (a < b) {
    const mid = Math.ceil((a + b) / 2);
    if (ok(lo + mid * step)) a = mid; else b = mid - 1;
  }
  return lo + a * step;
}

// ---------------------------------------------------------------------
// Производственный календарь (A-13)
// ---------------------------------------------------------------------
/**
 * Нерабочие праздничные дни по ч. 1 ст. 112 ТК РФ — для лет, производственного календаря которых в данных нет:
 * 1–8 января, 23 февраля, 8 марта, 1 и 9 мая, 12 июня, 4 ноября (ММ-ДД). Без переносов выходных: их на каждый год
 * задаёт постановление Правительства, и пока календаря года нет в data/, перенесённых дней модель не знает.
 */
export const STATUTORY_HOLIDAYS = Object.freeze(['01-01', '01-02', '01-03', '01-04', '01-05', '01-06', '01-07', '01-08',
  '02-23', '03-08', '05-01', '05-09', '06-12', '11-04']);
const STATUTORY = new Set(STATUTORY_HOLIDAYS);
/** Готовит календарь из data/production-calendar-2026.json. */
export function makeCalendar(json) {
  return { year: json.year, holidays: new Set(json.holidays_on_weekdays || []), months: json.months || [], source: json.source || '' };
}
export const inCalendar = (month, cal) => +month.slice(0, 4) === cal.year;
/** Праздник: праздники ст. 112 ТК РФ и, в году календаря, его нерабочие будни с переносами (в другие годы — без переносов). */
export const isHoliday = (date, cal) => STATUTORY.has(date.slice(5, 10)) || (inCalendar(date, cal) && cal.holidays.has(date));
/** Нерабочий день: суббота, воскресенье или праздник (isHoliday). */
export const isOffDay = (date, cal) => weekday(date) >= 5 || isHoliday(date, cal);

/** Рабочие дни месяца 'YYYY-MM': всего и с 1 по 15 число. */
export function workingDays(month, cal) {
  let total = 0, firstHalf = 0;
  for (const date of monthDays(month)) {
    if (isOffDay(date, cal)) continue;
    total++;
    if (+date.slice(8, 10) <= 15) firstHalf++;
  }
  return { total, firstHalf };
}

/** Дата выплаты: число day месяца month (не больше числа дней), с выходного — на предыдущий рабочий день (ст. 136 ТК РФ). */
export function payDate(month, day, cal) {
  const { y, m } = monthParts(month);
  let date = ymd(y, m, Math.min(day, daysInMonth(y, m)));
  for (let i = 0; i < 40 && isOffDay(date, cal); i++) date = addDays(date, -1);
  return date;
}

// ---------------------------------------------------------------------
// Доход: аванс пропорционально рабочим дням 1–15 числа (A-2), зарплата — остаток (A-3)
// ---------------------------------------------------------------------
/** Округление до рубля «к чётному» — так посчитаны примеры в production-calendar-2026.json (52 852,5 → 52 852). */
export function roundHalfEven(x) {
  const r = Math.round(x);
  return Math.abs(x - Math.trunc(x)) === 0.5 && r % 2 !== 0 ? r - 1 : r;
}
export const netIncome = (gross, ndfl = 0.13) => Math.round(gross * (1 - ndfl) * 100) / 100;

/** Аванс месяца 'YYYY-MM'. ctx: {cal, gross, ndfl}. Для месяца вне календаря — половина чистого дохода (как в примере файла). */
export function advance(month, ctx) {
  const net = netIncome(ctx.gross, ctx.ndfl);
  if (!inCalendar(month, ctx.cal)) return roundHalfEven(net / 2);
  const w = workingDays(month, ctx.cal);
  return roundHalfEven((net * w.firstHalf) / w.total);
}
/** Зарплата месяца M = чистый доход − аванс месяца M−1 (вторая половина прошлого месяца, A-3). */
export function salary(month, ctx) {
  return roundHalfEven(netIncome(ctx.gross, ctx.ndfl) - advance(shiftMonth(month, -1), ctx));
}

/** Выплаты работодателя с датами в [from, to]. sched: {gross, advanceDay, salaryDay} (по умолчанию — из API). */
export function payouts(ctx, from, to, sched = {}) {
  const g = { cal: ctx.cal, gross: sched.gross ?? ctx.gross, ndfl: ctx.ndfl };
  const days = [['salary', sched.salaryDay ?? ctx.salaryDay], ['advance', sched.advanceDay ?? ctx.advanceDay]];
  const out = [];
  for (let mk = shiftMonth(monthKey(from), -1); mk <= shiftMonth(monthKey(to), 1); mk = shiftMonth(mk, 1)) {
    const { y, m } = monthParts(mk);
    for (const [kind, day] of days) {
      const requested = ymd(y, m, Math.min(day, daysInMonth(y, m)));
      const date = payDate(mk, day, ctx.cal);
      if (date < from || date > to) continue;
      out.push({ date, kind, month: mk, requested, shifted: date !== requested, amount: kind === 'advance' ? advance(mk, g) : salary(mk, g) });
    }
  }
  return out.sort(byDate);
}

// ---------------------------------------------------------------------
// Регулярные платежи — распознаются по операциям правилами (§3)
// ---------------------------------------------------------------------
const intervalKind = (days) =>
  days >= RULES.monthly[0] && days <= RULES.monthly[1] ? 'monthly'
    : days >= RULES.semiannual[0] && days <= RULES.semiannual[1] ? 'semiannual' : null;

/**
 * Находит регулярные списания: группа «контрагент + MCC», ≥ 3 операций подряд с интервалом 28–33 дня
 * (или 170–190), суммы в пределах ±10 % от медианы (ЖКУ — ±15 %). Категории groceries и everyday не смотрим.
 * День — медиана чисел месяца, сумма — медиана. Уверенность: 3–4 повтора — «похоже», ≥ 5 — «регулярный».
 */
export function detectRecurring(transactions, opts = {}) {
  const asOf = opts.asOf || transactions.reduce((m, t) => (t.date > m ? t.date : m), '0000-00-00');
  const pre = new Set(opts.preconfirmed || PRECONFIRMED);
  const groups = new Map();
  for (const t of transactions) {
    if (!(t.amount < 0) || SPEND.has(t.category)) continue;
    const key = `${t.counterparty}|${t.mcc ?? ''}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(t);
  }
  const found = [];
  for (const [key, all] of groups) {
    if (all.length < RULES.minRepeats) continue;
    const list = [...all].sort(byDate);
    const med = median(list.map((t) => -t.amount));
    const tol = list[0].category === 'utilities' ? RULES.utilitiesTolerance : RULES.tolerance;
    const fits = (t) => Math.abs(-t.amount - med) <= tol * med;
    const last = list[list.length - 1];
    if (!fits(last)) continue;
    // самая длинная серия подряд, которая заканчивается последним списанием
    const run = [last];
    let interval = null;
    for (let i = list.length - 2; i >= 0; i--) {
      const kind = intervalKind(diffDays(list[i].date, run[0].date));
      if (!kind || (interval && kind !== interval) || !fits(list[i])) break;
      interval = kind;
      run.unshift(list[i]);
    }
    if (run.length < RULES.minRepeats) continue;
    // платёж ещё идёт: последнее списание не старше полутора интервалов
    if (diffDays(last.date, asOf) > (interval === 'monthly' ? 45 : 200)) continue;
    const id = CATEGORY_ID[last.category] || key.replace(/[^a-zа-яё0-9]+/gi, '_').toLowerCase();
    found.push({
      id, key, counterparty: last.counterparty, category: last.category, type: last.type, mcc: last.mcc ?? null,
      interval, day: Math.round(median(run.map((t) => +t.date.slice(8, 10)))), amount: Math.round(median(run.map((t) => -t.amount))),
      count: run.length, confidence: run.length >= RULES.regularRepeats ? 'regular' : 'likely',
      dates: run.map((t) => t.date), allDates: list.map((t) => t.date), last: last.date,
      status: pre.has(id) ? 'confirmed' : 'found',
    });
  }
  return found.sort((a, b) => (a.status === b.status ? a.day - b.day : a.status === 'confirmed' ? -1 : 1));
}

// ---------------------------------------------------------------------
// История трат (A-7) и характер дня (§4, 9.3, C-3)
// ---------------------------------------------------------------------
/** Половина расчётного периода: «после зарплаты» (10–24) или «после аванса» (25-е — 9-е). */
export function halfOf(date, schedule) {
  const d = +date.slice(8, 10), a = schedule.advanceDay, s = schedule.salaryDay;
  if (s < a) return d >= s && d < a ? 'after_salary' : 'after_advance';
  return d >= a && d < s ? 'after_advance' : 'after_salary';
}

/** Траты groceries + everyday за 90 дней до as_of: по дням, медианы по дню недели и по паре «день недели × половина». */
export function spendingHistory(transactions, asOf, schedule) {
  const from = addDays(asOf, -(RULES.historyDays - 1));
  const sums = new Map(datesBetween(from, asOf).map((d) => [d, 0]));
  for (const t of transactions) {
    if (SPEND.has(t.category) && t.amount < 0 && sums.has(t.date)) sums.set(t.date, sums.get(t.date) - t.amount);
  }
  const days = [...sums].map(([date, amount]) => ({ date, amount, wd: weekday(date), half: halfOf(date, schedule) }));
  const base = mean(days.map((x) => x.amount));
  const byWeekday = Array.from({ length: 7 }, (_, w) => median(days.filter((x) => x.wd === w).map((x) => x.amount)));
  const byPair = {};
  for (let w = 0; w < 7; w++) {
    for (const half of ['after_salary', 'after_advance']) {
      const xs = days.filter((x) => x.wd === w && x.half === half).map((x) => x.amount);
      byPair[`${w}|${half}`] = { median: median(xs), n: xs.length };
    }
  }
  return { from, to: asOf, days, base, byWeekday, byPair, avgMedian: mean(byWeekday), schedule: { ...schedule } };
}

/** Характер трат дня по истории: «много трат» (> 1,3 базы), «тихо» (< 0,7 базы) или обычный. */
export function spendCharacter(history, date) {
  const wd = weekday(date), half = halfOf(date, history.schedule);
  const pair = history.byPair[`${wd}|${half}`];
  const usePair = pair && pair.n >= RULES.pairMinObs;
  const med = usePair ? pair.median : history.byWeekday[wd];
  const ratio = history.base > 0 ? med / history.base : 1;
  const key = ratio > RULES.busy ? 'busy' : ratio < RULES.quiet ? 'quiet' : 'normal';
  return { key, median: med, ratio, base: history.base, weekday: wd, half, source: usePair ? 'pair' : 'weekday' };
}

/**
 * Характер дня с приоритетом подписи (9.3.2): не хватит → доход → платёж → много трат → тихо → отдых → без подписи.
 * Если в день выплаты платежи от 50 000 ₽ или больше поступления (paymentFirst), «платёж» важнее «дохода».
 * ctx: {future, balance, payout, payment, off, manual, paymentFirst}. Без ctx — только характер трат по истории.
 */
export function dayCharacter(history, date, ctx = {}) {
  const spend = history && !ctx.manual ? spendCharacter(history, date) : null;
  let key = 'normal';
  if (ctx.future && ctx.balance != null && ctx.balance < 0) key = 'short';
  else if (ctx.payout && !(ctx.paymentFirst && ctx.payment)) key = 'payout';
  else if (ctx.payment) key = 'payment';
  else if (spend && spend.key !== 'normal' && !(spend.key === 'quiet' && history.sparse)) key = spend.key;
  else if (ctx.off) key = 'off';
  return { key, spend };
}

/** Дни недели «много трат» на уровне дня недели — для кешбэка партнёра (busy_day). */
export function busyWeekdays(history) {
  return history.byWeekday.map((v, w) => (v > RULES.busy * history.base ? w : -1)).filter((w) => w >= 0);
}

// ---------------------------------------------------------------------
// Контекст и состояние
// ---------------------------------------------------------------------
function parsePlanned(planned, tx, asOf) {
  const bills = [], incomes = [];
  for (const p of planned) {
    if (p.type === 'recurring_bill') {
      const id = /обуч/i.test(p.name || '') ? 'education' : String(p.name || 'bill').toLowerCase().replace(/\s+/g, '_');
      const amount = Math.abs(p.amount);
      const prev = tx.filter((t) => t.date <= asOf && (CATEGORY_ID[t.category] === id || Math.abs(t.amount) === amount) && t.amount < 0).pop();
      for (const date of p.next_dates || []) {
        bills.push({ id, date, amount, schedule: p.schedule, source: p.source, prev: prev ? { date: prev.date, amount: -prev.amount } : null });
      }
    } else if (p.type === 'vacation') {
      incomes.push({ id: 'vacation_pay', kind: 'vacation_pay', date: p.vacation_pay_date, amount: p.vacation_pay_estimate, from: p.from, to: p.to, source: p.source });
    }
  }
  return { bills: bills.sort(byDate), incomes: incomes.sort(byDate) };
}

/** Траты на поездку после прошлых отпускных — база условной оценки кешбэка (C-7). */
function travelAfterVacation(tx) {
  const vac = tx.filter((t) => t.category === 'salary' && /отпуск/i.test(t.note || '')).pop();
  if (!vac) return null;
  const until = addDays(vac.date, 30);
  const trips = tx.filter((t) => t.category === 'travel' && t.date >= vac.date && t.date <= until);
  if (!trips.length) return null;
  return { vacationDate: vac.date, vacationAmount: vac.amount, spent: trips.reduce((s, t) => s - t.amount, 0), month: monthKey(trips[0].date), date: trips[0].date };
}

/** Контекст из ответа API банка и производственного календаря: всё, что не меняется в сессии. */
export function buildContext(api, calendarJson) {
  const cal = makeCalendar(calendarJson);
  const asOf = api.meta.as_of;
  const sched = api.employer_schedule || {};
  const accounts = api.accounts || [];
  const main = accounts.find((a) => a.id === 'acc-main') || accounts.find((a) => a.type === 'debit_card') || { id: 'acc-main', balance: 0 };
  const save = accounts.find((a) => a.id === 'acc-save') || accounts.find((a) => a.type === 'savings_account') || { id: 'acc-save', balance: 0, rate: 0 };
  const tx = [...(api.transactions || [])].sort(byDate);
  const ctx = {
    cal, asOf, horizonEnd: ymd(cal.year, 12, 31),
    gross: sched.gross_monthly, ndfl: calendarJson.example?.ndfl_rate ?? 0.13,
    advanceDay: sched.advance_day, salaryDay: sched.salary_day,
    balance: main.balance,
    // условия счёта (начисление, снятие, пометка «условно») — если банк их передаёт; иначе сценарии берут условия демо
    saveAccount: { id: save.id, balance: save.balance, rate: save.rate || 0, accrual: save.accrual || null, withdraw_anytime: save.withdraw_anytime != null ? !!save.withdraw_anytime : null, conditional: save.conditional != null ? !!save.conditional : null },
    preapproved: api.client?.preapproved || {},
    transactions: tx, txCount: tx.length, firstTxDate: tx.length ? tx[0].date : asOf,
  };
  ctx.recurring = detectRecurring(tx, { asOf });
  ctx.history = spendingHistory(tx, asOf, { advanceDay: ctx.advanceDay, salaryDay: ctx.salaryDay });
  ctx.planned = parsePlanned(api.planned || [], tx, asOf);
  ctx.travel = travelAfterVacation(tx);
  return ctx;
}

/**
 * Начальное состояние сессии демо. Состояние хранится только в памяти.
 * extra (v3): offersConsent — согласие на предложения банка: true, false или null (ещё не спрашивали);
 * без поля — как в v2 (предложения без согласия, для тестов прежних правил). accounts, stOps, stRec — выписки.
 */
export function initialState(ctx, extra = {}) {
  const recurringStatus = {};
  for (const r of ctx.recurring) recurringStatus[r.id] = r.status;
  return { ctx, mode: ctx.statementsMode ? 'statements' : 'api', settings: {}, recurringStatus, manual: [], products: [], status: {}, creditPause: null, accounts: [], stOps: [], stRec: [], rules: [], transfers: [], purchases: [], savePlans: [], ...extra };
}

// ---------------------------------------------------------------------
// Решения клиента в сценариях «что будет, если…» (docs/tech/scenarios.md, раздел 11): перевод на накопительный
// счёт, покупка в календаре, план «Копить к дате». Это правка состояния модели: прогноз считает их сам.
// ---------------------------------------------------------------------
/** Переводы с карты на накопительный счёт банка, подтверждённые клиентом: { id, date, amount, planId? }. Только данные банка. */
export const transfersOf = (state) => (bankMode(state) ? (state.transfers || []).filter((x) => x && x.amount > 0) : []);
/** Покупки, которые клиент добавил в календарь из расчёта: { id, date, amount }. */
export const purchasesOf = (state) => (state.purchases || []).filter((x) => x && x.amount > 0);
/** Планы «Копить к дате»: { id, date, amount, per, dates, product, interest }. */
export const savePlansOf = (state) => (state.savePlans || []).filter((x) => x && x.amount > 0 && Array.isArray(x.dates));
const sumOf = (list) => list.reduce((s, x) => s + x.amount, 0);
const replaceById = (list, item) => [...(list || []).filter((x) => x.id !== item.id), item];
export const withTransfer = (state, tr) => ({ ...state, transfers: replaceById(state.transfers, tr) });
export const withoutTransfer = (state, id) => ({ ...state, transfers: (state.transfers || []).filter((x) => x.id !== id) });
export const withPurchase = (state, p) => ({ ...state, purchases: replaceById(state.purchases, p) });
export const withoutPurchase = (state, id) => ({ ...state, purchases: (state.purchases || []).filter((x) => x.id !== id) });
export const withSavePlan = (state, p) => ({ ...state, savePlans: replaceById(state.savePlans, p) });
export const withoutSavePlan = (state, id) => ({
  ...state, savePlans: (state.savePlans || []).filter((x) => x.id !== id), transfers: (state.transfers || []).filter((x) => x.planId !== id),
});
/** Сколько переведено на накопительный счёт к дате date включительно. */
const movedBy = (state, date) => sumOf(transfersOf(state).filter((x) => x.date <= date));
/** Остаток карты банка сейчас: данные банка (или поле «На карте сейчас») минус подтверждённые переводы на счёт. */
export function cardBalance(state) {
  return settingsOf(state).balance - movedBy(state, state.ctx.asOf);
}
/** Остаток накопительного счёта банка: данные банка плюс подтверждённые переводы. */
export function savingsBalance(state) {
  const a = state.ctx.saveAccount || {};
  return (Number(a.balance) || 0) + movedBy(state, state.ctx.asOf);
}
/** Взносы плана, которые клиент уже перевёл кнопкой в листе дня (даты взносов). */
const paidPlanDates = (state, planId) => new Set(transfersOf(state).filter((x) => x.planId === planId).map((x) => x.date));
/**
 * События решений сценариев в [from, to]: перевод на счёт (с карты), покупка клиента, взносы плана и в день покупки —
 * возврат накопленного на карту и сама покупка. Без накопительного счёта план держит деньги на карте: взносы — только
 * напоминания (amount 0), покупка — с карты. Взнос «сегодня», который клиент ещё не перевёл, в прогноз не входит.
 */
function decisionEvents(state, from, to) {
  const asOf = state.ctx.asOf;
  const ev = [];
  const inside = (d) => d >= from && d <= to;
  for (const x of transfersOf(state)) if (x.date > asOf && inside(x.date)) ev.push({ id: `save_transfer:${x.id}`, date: x.date, amount: -x.amount, src: 'save_transfer', dir: 'out', transferId: x.id });
  for (const p of purchasesOf(state)) if (inside(p.date)) ev.push({ id: `purchase:${p.id}`, date: p.date, amount: -p.amount, src: 'purchase', dir: 'out', purchaseId: p.id });
  for (const p of savePlansOf(state)) {
    const paid = paidPlanDates(state, p.id);
    const bank = !!p.product && bankMode(state);
    let saved = 0;
    for (const d of p.dates) {
      if (paid.has(d)) { saved += p.per; continue; }
      if (d <= asOf) continue;
      if (bank) saved += p.per;
      if (inside(d)) ev.push({ id: `plan_save:${p.id}:${d}`, date: d, amount: bank ? -p.per : 0, info: p.per, src: 'plan_save', dir: bank ? 'out' : 'info', planId: p.id });
    }
    if (!inside(p.date)) continue;
    if (bank && saved > 0) ev.push({ id: `plan_back:${p.id}`, date: p.date, amount: Math.round(saved + (Number(p.interest) || 0)), src: 'plan_back', dir: 'in', planId: p.id });
    ev.push({ id: `plan_buy:${p.id}`, date: p.date, amount: -p.amount, src: 'purchase', dir: 'out', planId: p.id });
  }
  return ev;
}
/** События решений сценариев «сегодня»: переводы, покупка и взносы плана, срок которых — сегодня (для листа дня). */
export function todayDecisionEvents(state) {
  const asOf = state.ctx.asOf;
  const out = [];
  for (const x of transfersOf(state)) if (x.date <= asOf) out.push({ id: `save_transfer:${x.id}`, date: x.date, amount: -x.amount, src: 'save_transfer', dir: 'out', transferId: x.id, planId: x.planId || null });
  for (const p of purchasesOf(state)) if (p.date === asOf) out.push({ id: `purchase:${p.id}`, date: p.date, amount: -p.amount, src: 'purchase', dir: 'out', purchaseId: p.id });
  for (const p of savePlansOf(state)) {
    const paid = paidPlanDates(state, p.id);
    if (p.dates.includes(asOf) && !paid.has(asOf)) out.push({ id: `plan_save:${p.id}:${asOf}`, date: asOf, amount: 0, info: p.per, src: 'plan_save', dir: 'info', planId: p.id, due: !!p.product && bankMode(state) });
    if (p.date !== asOf) continue;
    const saved = p.per * paid.size;
    if (p.product && bankMode(state) && saved > 0) out.push({ id: `plan_back:${p.id}`, date: asOf, amount: Math.round(saved + (Number(p.interest) || 0)), src: 'plan_back', dir: 'in', planId: p.id });
    out.push({ id: `plan_buy:${p.id}`, date: asOf, amount: -p.amount, src: 'purchase', dir: 'out', planId: p.id });
  }
  return out;
}
/** Покупки и возврат накопленного «сегодня» — на сколько остаток на конец дня меньше остатка сейчас. */
function decisionToday(state) {
  return -todayDecisionEvents(state).filter((e) => e.src !== 'save_transfer').reduce((s, e) => s + e.amount, 0);
}

/** Действующие настройки: значения из «Доход и привычки» поверх данных API. */
export function settingsOf(state) {
  const c = state.ctx, s = state.settings || {};
  // «Траты в день», равные среднему дню (так его показывает поле, до рубля), — прогноз по умолчанию, без масштаба (C-30)
  const daily = s.daily != null && !(c.history && s.daily === Math.round(c.history.base)) ? s.daily : null;
  return {
    gross: s.gross ?? c.gross, balance: s.balance ?? c.balance,
    advanceDay: s.advanceDay ?? c.advanceDay, salaryDay: s.salaryDay ?? c.salaryDay,
    daily, manualDaily: s.manualDaily ?? RULES.manualDaily,
  };
}
const isApi = (state) => state.mode !== 'manual';
/** Данные банка: демо-клиент (не ручной ввод и не «Мои выписки»). */
export const bankMode = (state) => state.mode !== 'manual' && state.mode !== 'statements';
export const isStatementsMode = (state) => state.mode === 'statements';
/**
 * Предложения банка (кредит и партнёры) — только демо-клиенту и только с согласием (5.2, И-1).
 * offersConsent: undefined — состояние v2 без экрана согласия (тесты прежних правил); null — не спрашивали; false — отказ.
 */
export const bankOffersAllowed = (state) => bankMode(state) && state.offersConsent !== null && state.offersConsent !== false;
/** Прогноз учитывает выписку другого банка (basis в событиях, И-4, И-7). */
export const basisOf = (state) => ((state.accounts || []).length ? 'bank_statement' : 'bank');
const productsOf = (state) => (isApi(state) ? state.products || [] : []);
export const statusOf = (state, id) => (state.status && state.status[id]) || 'new';
const withProduct = (state, p) => ({ ...state, products: [...(state.products || []).filter((x) => x.id !== p.id), p] });
const withoutProduct = (state, id) => ({ ...state, products: (state.products || []).filter((x) => x.id !== id) });

/** Дни, на которые приходится платёж, добавленный вручную. */
export function manualDates(mp, from, to) {
  const out = [];
  for (const mk of monthsBetween(from, to)) {
    if (mp.freq === 'once' && mk !== mp.month) continue;
    if (mp.freq === 'semi' && ![mp.month, shiftMonth(mp.month, 6), shiftMonth(mp.month, -6)].includes(mk)) continue;
    const { y, m } = monthParts(mk);
    const date = ymd(y, m, Math.min(mp.day, daysInMonth(y, m)));
    if (date >= from && date <= to) out.push(date);
  }
  return out;
}

// ---------------------------------------------------------------------
// Прогноз остатка по дням (§5, A-1, A-7)
// ---------------------------------------------------------------------
/** Все денежные события (кроме ежедневных трат) с датами в [from, to] с учётом принятых продуктов. */
export function scheduledEvents(state, from, to) {
  const { ctx } = state;
  const s = settingsOf(state);
  const prods = productsOf(state);
  const ev = [];
  if (bankMode(state) || state.mode === 'manual') {
    for (const p of payouts(ctx, from, to, s)) {
      ev.push({ id: `${p.kind}:${p.date}`, date: p.date, amount: p.amount, src: p.kind, dir: 'in', month: p.month, requested: p.requested, shifted: p.shifted });
    }
  }
  // регулярные операции из выписок других банков (4.7.7): сумма — медиана, число месяца — медиана, без переноса
  for (const acc of state.accounts || []) {
    for (const e of accountEvents(state, acc, from, to)) {
      const mv = prods.find((p) => p.type === 'move' && p.recurringId === e.recurringId && p.from === e.date);
      if (mv) Object.assign(e, { date: mv.to, movedFrom: e.date, productId: mv.id });
      if (e.date >= from && e.date <= to) ev.push(e);
    }
  }
  if (isApi(state)) {
    for (const inc of ctx.planned.incomes) {
      if (inc.date >= from && inc.date <= to) ev.push({ id: `${inc.kind}:${inc.date}`, date: inc.date, amount: inc.amount, src: inc.kind, dir: 'in', planned: true });
    }
    for (const r of ctx.recurring) {
      const st = state.recurringStatus[r.id];
      if (st === 'hidden') continue;
      for (const mk of monthsBetween(from, to)) {
        const { y, m } = monthParts(mk);
        const date = ymd(y, m, Math.min(r.day, daysInMonth(y, m)));
        if (r.interval === 'semiannual') {
          const lm = monthParts(monthKey(r.last));
          if (((y - lm.y) * 12 + (m - lm.m)) % 6 !== 0) continue;
        }
        const e = { id: `${r.id}:${date}`, date, amount: -r.amount, src: 'recurring', dir: 'out', recurringId: r.id, status: st, type: r.type };
        const mv = prods.find((p) => p.type === 'move' && p.recurringId === r.id && p.from === date);
        if (mv) Object.assign(e, { date: mv.to, movedFrom: date, productId: mv.id });
        if (e.date >= from && e.date <= to) ev.push(e);
      }
    }
    for (const b of ctx.planned.bills) {
      if (b.date < from || b.date > to) continue;
      const inst = prods.find((p) => p.type === 'installment' && p.billId === b.id && p.date === b.date);
      const sav = prods.find((p) => p.type === 'savings' && p.billId === b.id && p.date === b.date);
      const mv = prods.find((p) => p.type === 'bill_move' && p.billId === b.id && p.from === b.date);
      if (mv) {
        // оплата частями: часть — в срок, остаток — в день выплаты; перенос — весь платёж в день выплаты
        if (mv.now > 0) ev.push({ id: `${b.id}:${b.date}`, date: b.date, amount: -mv.now, src: 'planned', dir: 'out', billId: b.id, productId: mv.id, part: 1 });
        ev.push({ id: `${b.id}:${mv.to}`, date: mv.to, amount: -(b.amount - mv.now), src: 'planned', dir: 'out', billId: b.id, productId: mv.id, movedFrom: b.date, part: mv.now > 0 ? 2 : 0 });
      } else if (inst) ev.push({ id: `inst_pay:${b.date}`, date: b.date, amount: 0, info: b.amount, src: 'inst_pay', dir: 'info', billId: b.id, productId: inst.id });
      else if (sav) {
        // платёж — из копилки; на карту возвращаются остаток копилки и доход, а если копилки не хватает — с карты списывается разница
        const saved = sav.per * sav.dates.length;
        ev.push({ id: `save_pay:${b.date}`, date: b.date, amount: Math.round(saved - b.amount + sav.interest), info: b.amount, saved, interest: sav.interest, src: 'save_pay', dir: 'info', billId: b.id, productId: sav.id });
      } else ev.push({ id: `${b.id}:${b.date}`, date: b.date, amount: -b.amount, src: 'planned', dir: 'out', billId: b.id });
    }
  }
  for (const mp of state.manual || []) {
    for (const date of manualDates(mp, from, to)) ev.push({ id: `${mp.id}:${date}`, date, amount: -mp.amount, src: 'manual', dir: 'out', manualId: mp.id, name: mp.name, freq: mp.freq });
  }
  for (const p of prods) {
    if (p.type === 'limit') {
      ev.push({ id: `limit_in:${p.date}`, date: p.date, amount: p.limit, src: 'limit_in', dir: 'in', productId: p.id });
      ev.push({ id: `limit_out:${p.payday}`, date: p.payday, amount: -(p.limit + p.cost), src: 'limit_out', dir: 'out', productId: p.id });
    } else if (p.type === 'savings') {
      for (const d of p.dates) ev.push({ id: `save_in:${d}`, date: d, amount: -p.per, src: 'save_in', dir: 'out', productId: p.id });
    } else if (p.type === 'income_savings') {
      ev.push({ id: `income_save:${p.date}`, date: p.date, amount: -p.amount, src: 'income_save', dir: 'out', productId: p.id });
    } else if (p.type === 'insurance') {
      ev.push({ id: `insurance:${p.date}`, date: p.date, amount: -p.price, src: 'insurance', dir: 'out', productId: p.id });
    }
  }
  ev.push(...decisionEvents(state, from, to));
  return ev.filter((e) => e.date >= from && e.date <= to).sort(byDate);
}

/** Траты дня: медиана по дню недели (A-7), в ручном режиме — одно число (C-11); лимит трат — min(траты, cap). */
export function spendFor(state, date) {
  const s = settingsOf(state);
  if (!isApi(state)) return s.manualDaily;
  const prods = productsOf(state);
  // обычные траты счетов из выписок — среднее за день по последним 90 дням выписки (Д-2)
  const st = (state.accounts || []).reduce((sum, a) => sum + (date > a.periodTo ? accountDaily(state, a) : 0), 0);
  if (isStatementsMode(state)) {
    // «Мои выписки»: «Траты в день» — одно число на все счета; лимит трат ограничивает всю сумму
    let v = s.daily != null ? s.daily : st;
    for (const p of prods) if (p.type === 'cut' && date >= p.from && date <= p.until) v = Math.min(v, p.cap);
    return v;
  }
  const h = state.ctx.history;
  let v = h.byWeekday[weekday(date)];
  // «Траты в день» — средний день за 90 дней (база); новое значение масштабирует недельный рисунок в той же пропорции (C-30)
  if (s.daily != null && h.base > 0) v = (v * s.daily) / h.base;
  for (const p of prods) if (p.type === 'cut' && date >= p.from && date <= p.until) v = Math.min(v, p.cap);
  // лимиты категорий клиента: обычные траты сверх лимита в прогнозе не повторяются (state.limitCut — ₽ в день)
  const cut = Number(state.limitCut);
  if (Number.isFinite(cut) && cut > 0) v = Math.max(0, v - cut);
  return v + st;
}

/**
 * Прогноз остатка на конец каждого дня с as_of + 1 до 31 декабря (A-1, A-8).
 * Возвращает {from, to, opening, days:[{date, balance, events, spend}], index, min, firstNegative}.
 */
export function forecast(state) {
  const { ctx } = state;
  const s = settingsOf(state);
  const from = addDays(ctx.asOf, 1), to = ctx.horizonEnd;
  const byDay = new Map();
  for (const e of scheduledEvents(state, from, to)) {
    if (!byDay.has(e.date)) byDay.set(e.date, []);
    byDay.get(e.date).push(e);
  }
  // остаток на «сегодня»: карта банка плюс счета из выписок (их поток доводится до «сегодня» тем же правилом, 4.7.7)
  const accounts = [];
  let accSum = 0, noBalance = false, estimated = false;
  for (const a of state.accounts || []) {
    const b = accountBalanceAt(state, a, ctx.asOf);
    accounts.push({ id: a.id, mask: a.mask, balance: b.value, estimated: b.estimated });
    if (b.value == null) noBalance = true; else accSum += b.value;
    if (b.estimated) estimated = true;
  }
  const stMode = isStatementsMode(state);
  const userBalance = stMode && state.settings && state.settings.balance != null ? state.settings.balance : null;
  // решения сценариев «сегодня»: перевод на накопительный счёт уже уменьшил остаток карты, покупка и взнос плана
  // на сегодня — остаток на конец дня (now — до них)
  const moved = movedBy(state, ctx.asOf);
  const todayOut = decisionToday(state);
  const now = stMode ? (userBalance != null ? userBalance : accSum) : s.balance - moved + accSum;
  // «Мои деньги»: записи клиента с «Учитывать в прогнозе» прибавляются к началу прогноза клиента (bankOnly их убирает);
  // «На карте сейчас» (now) остаётся остатком карты и счетов
  const wallet = walletIn(state);
  const opening = now + wallet - todayOut;
  let bal = opening, min = null, firstNegative = null;
  const days = [], index = {};
  for (const date of datesBetween(from, to)) {
    const events = byDay.get(date) || [];
    for (const e of events) bal += e.amount;
    const spend = spendFor(state, date);
    bal -= spend;
    const balance = Math.round(bal * 100) / 100;
    index[date] = days.length;
    days.push({ date, balance, events, spend });
    if (!min || balance < min.balance) min = { date, balance };
    if (firstNegative == null && balance < 0) firstNegative = date;
  }
  const out = {
    from, to, asOf: ctx.asOf, opening: Math.round(opening * 100) / 100, days, index, min, firstNegative,
    // v3: карта отдельно от счетов из выписок (блок 1), остаток неизвестен («Указать остаток»), оценка до «сегодня» («≈»)
    card: stMode ? null : s.balance - moved, now: Math.round(now * 100) / 100, accounts, noBalance: stMode && userBalance == null && (noBalance || !accounts.length),
    estimated: userBalance == null && estimated, basis: basisOf(state), wallet,
  };
  // «Мои выписки», выписок мало для прогноза (verdictFor → thin): прогноз без выплат уводит в минус, которого может не
  // быть. Тогда thin — как в выводе блока 1: будущих остатков, «не хватит» в сетке и потребностей нет, остаток на
  // сегодня — как есть
  if (stMode && !out.noBalance && firstNegative != null) {
    const v = verdictFor(state, out);
    if (v.thin) out.thin = v.thin;
  }
  return out;
}

/** Остаток на конец дня (as_of — текущий остаток, вне горизонта — null). */
export function balanceOn(fc, date) {
  if (date === fc.asOf) return fc.opening;
  const i = fc.index[date];
  return i == null ? null : fc.days[i].balance;
}
/** Минимум прогноза на отрезке [from, to] (только дни горизонта). */
export function minBetween(fc, from, to) {
  let min = null;
  for (const d of fc.days) if (d.date >= from && d.date <= to && (!min || d.balance < min.balance)) min = { date: d.date, balance: d.balance };
  return min;
}

// ---------------------------------------------------------------------
// Потребности (9.2.2): нехватка до выплаты (gap) и крупный платёж (big_payment)
// ---------------------------------------------------------------------
function negativeSeries(fc) {
  const out = [];
  let cur = null;
  for (const d of fc.days) {
    if (d.balance < 0) {
      if (!cur) cur = { start: d.date, end: d.date, min: { date: d.date, balance: d.balance } };
      else { cur.end = d.date; if (d.balance < cur.min.balance) cur.min = { date: d.date, balance: d.balance }; }
    } else if (cur) { cur.after = d; out.push(cur); cur = null; }
  }
  if (cur) { cur.after = null; out.push(cur); }
  return out;
}
function payoutOn(day) {
  if (!day) return null;
  const p = day.events.filter(isPayoutEv).sort((a, b) => b.amount - a.amount)[0];
  return p ? p.src : day.events.some((e) => e.amount > 0) ? 'inflow' : null;
}
function lastPayoutBefore(fc, date) {
  let last = null;
  for (const d of fc.days) {
    if (d.date >= date) break;
    if (d.events.some(isPayoutEv)) last = d.date;
  }
  return last;
}
function nextPayoutAfter(fc, date) {
  for (const d of fc.days) if (d.date > date) { const p = d.events.find(isPayoutEv); if (p) return { date: d.date, kind: p.src }; }
  return null;
}
/**
 * Платёж закрыт кредитом на платёж, копилкой, в которой к дате платежа набирается вся сумма, или договорённостью об оплате
 * частями (переносе) — после неё отдельной потребности «крупный платёж» нет, решение видно строкой «Вариант принят».
 */
const billCovered = (prods, b) => prods.some((p) => p.billId === b.id && p.date === b.date &&
  (p.type === 'installment' || p.type === 'bill_move' || (p.type === 'savings' && p.per * p.dates.length >= b.amount)));
/** Крупные платежи из планов в горизонте, которые ещё не закрыты (частичная копилка платёж не закрывает, C-34). */
function openBills(state, fc) {
  if (!isApi(state)) return [];
  const prods = productsOf(state);
  return state.ctx.planned.bills.filter((b) => b.date >= fc.from && b.date <= fc.to && b.amount >= RULES.bigPayment && !billCovered(prods, b));
}

/** Потребности по прогнозу: серии дней с минусом и крупные платежи (серия с платежом ≥ 50 000 ₽ — одна потребность, C-13). */
export function findNeeds(state, fc = forecast(state)) {
  const series = negativeSeries(fc);
  const used = new Set();
  const needs = [];
  const savingsProduct = productsOf(state).find((p) => p.type === 'savings');
  const fcNoSave = savingsProduct ? forecast(withoutProduct(state, savingsProduct.id)) : null;
  for (const b of openBills(state, fc)) {
    const s = series.find((x) => x.start <= b.date && x.end >= b.date);
    if (s) used.add(s);
    const next = s && s.after ? { date: s.after.date, kind: payoutOn(s.after) } : nextPayoutAfter(fc, b.date);
    // своих денег хватает: с даты платежа до конца прогноза остаток не ниже нуля (ownLow — самый низкий день)
    const low = minBetween(fc, b.date, fc.to);
    needs.push({
      id: `big_payment:${b.date}`, trigger: 'big_payment', date: b.date, bill: b, cause: 'spending',
      deficit: s ? Math.round(-s.min.balance) : 0, min: s ? s.min : { date: b.date, balance: balanceOn(fc, b.date) },
      start: s ? s.start : b.date, end: s ? s.end : b.date, payday: next ? next.date : null, payout: next ? next.kind : null,
      ownLow: !s && low && low.balance >= 0 ? low : null,
    });
  }
  for (const s of series) {
    if (used.has(s)) continue;
    const cause = fcNoSave && balanceOn(fcNoSave, s.start) >= 0 ? 'savings' : 'spending';
    const deficit = Math.round(-s.min.balance);
    // spendDeficit — дефицит тех же дней без взносов в копилку: лимит считается от него, под копилку банк не кредитует (9.4.3, C-39)
    const m0 = fcNoSave && cause === 'spending' ? minBetween(fcNoSave, s.start, s.end) : null;
    const spendDeficit = m0 ? Math.min(deficit, Math.max(0, Math.round(-m0.balance))) : deficit;
    needs.push({
      id: `gap:${s.start}`, trigger: 'gap', date: s.start, start: s.start, end: s.end, cause,
      deficit, spendDeficit, min: s.min,
      payday: s.after ? s.after.date : null, payout: s.after ? payoutOn(s.after) : null,
      lastPayout: lastPayoutBefore(fc, s.start), savingsId: cause === 'savings' ? savingsProduct.id : null,
    });
  }
  return needs.sort(byDate);
}

// ---------------------------------------------------------------------
// Офферы: каталог 9.4 и правила «аккуратно» 9.4.2
// ---------------------------------------------------------------------
/** Стоимость лимита: лимит × ставка × дни / 365, вверх до рубля (A-5, C-8). */
export const limitCost = (limit, rateApr, days) => Math.ceil((limit * rateApr * days) / 365 - 1e-9);

/** Аннуитетный платёж по ставке rate_apr / 12 (A-4); точное значение, без округления. */
export function annuity(amount, rateApr, months) {
  const r = rateApr / 12;
  return r === 0 ? amount / months : (amount * r) / (1 - Math.pow(1 + r, -months));
}
/** Условия кредита на платёж: платёж до рубля, всего = платёж × срок, переплата; первый платёж — через месяц (C-5). */
export function installmentTerms(amount, rateApr, months, date) {
  const monthly = Math.round(annuity(amount, rateApr, months));
  return { months, monthly, total: monthly * months, overpay: monthly * months - amount, first_date: addMonths(date, 1), last_date: addMonths(date, months) };
}

function base(need, type, kind, extra) {
  return { id: `${type}:${need.date}`, type, kind, trigger: need.trigger === 'big_payment' ? 'big_payment' : 'gap', group: need.id, groupDate: need.date, date: need.date, cost_rub: 0, ...extra };
}

/** Перенос платежа физлицу (аренда) с даты между последней выплатой и разрывом на день выплаты. */
function moveOption(state, fc, need) {
  if (!need.payday) return null;
  const left = need.lastPayout || state.ctx.asOf;
  let cand = null;
  for (const d of fc.days) {
    if (d.date <= left || d.date > need.date) continue;
    // перевод физлицу: регулярный платёж банка или регулярная операция выписки (не перевод между своими счетами)
    for (const e of d.events) if ((e.src === 'recurring' || (e.src === 'st_rec' && e.kind === 'transfer')) && e.type === 'transfer' && e.amount < 0 && !e.movedFrom) cand = e;
  }
  if (!cand) return null;
  const p = base(need, 'move', 'advice', { recurringId: cand.recurringId, from: cand.date, to: need.payday, amount: -cand.amount });
  const fc2 = forecast(withProduct(state, p));
  const m = minBetween(fc2, need.start, addDays(need.payday, -1));
  return { ...p, minAfter: m ? m.balance : 0, partial: !!m && m.balance < 0 };
}

/**
 * Начало окна лимита трат (C-36): завтра, а если раньше этой потребности в прогнозе есть другая серия дней с минусом, —
 * день, когда та серия закончилась (выплата, после которой остаток снова ≥ 0). Так лимит трат отвечает только
 * за свой разрыв и не закрывает заодно чужой (например, оплату обучения 10 декабря у разрыва 20 декабря).
 */
export function cutWindowStart(state, fc, need) {
  const tomorrow = addDays(state.ctx.asOf, 1);
  const prev = negativeSeries(fc).filter((s) => s.end < need.start && s.after).pop();
  return prev && prev.after.date > tomorrow ? prev.after.date : tomorrow;
}

/** Лимит трат: наибольший cap (шаг 50 ₽), при котором в окне до выплаты остаток не ниже 500 ₽ (C-4, C-36). */
function cutOption(state, fc, need) {
  const from = cutWindowStart(state, fc, need);
  const until = need.payday ? addDays(need.payday, -1) : state.ctx.horizonEnd;
  const top = ceilTo(Math.max(...fc.days.filter((d) => d.date >= from && d.date <= until).map((d) => d.spend), RULES.cutMin), RULES.cutStep);
  const avg = Math.round(avgDaily(state)); // «средний день» за 90 дней — то же число, что в листе дня (C-30)
  // payout — вид выплаты в конце окна: «до зарплаты», а не общее «до поступления»
  const p0 = base(need, 'cut', 'advice', { from, until, payday: need.payday, payout: need.payout, avg, fromTomorrow: from === addDays(state.ctx.asOf, 1) });
  const minWith = (cap) => { const m = minBetween(forecast(withProduct(state, { ...p0, cap })), from, until); return m ? m.balance : 0; };
  // остаток монотонно падает с ростом cap — ищем наибольший подходящий cap делением пополам
  const cap = largestOk(RULES.cutMin, top, RULES.cutStep, (c) => minWith(c) >= RULES.cutBuffer);
  if (cap != null) return { ...p0, cap, amount: cap, minAfter: minWith(cap), available: true };
  return { ...p0, cap: RULES.cutMin, amount: RULES.cutMin, minAfter: minWith(RULES.cutMin), available: false };
}

/**
 * Кредитный лимит к нехватке. aux.bank — прогноз только по данным банка, если календарь учитывает выписку
 * другого банка. Без согласия «Учитывать выписки и мои планы» лимит тот же, что без выписки; с согласием —
 * по прогнозу с выписками, предварительно, серия заканчивается выплатой нашего банка.
 */
function limitOption(state, need, aux = {}) {
  const cl = state.ctx.preapproved.credit_limit;
  if (!cl || !need.payday) return null;
  if (aux.bank && state.statementOffers !== true) {
    // без согласия «Учитывать выписки и мои планы в предложениях банка» лимит тот же, что без выписки: кредит считается
    // только по данным банка (data-protection.md, §5; DP-12) — повод, сумма, срок и стоимость из предложений по прогнозу
    // только данных банка (aux.bank.limits).
    // К этой нехватке встаёт лимит той нехватки банка, которая с ней пересекается и ещё не получила свой лимит;
    // нет такой — у этой нехватки лимита нет. Лимит без пары остаётся отдельной группой «по данным банка» (offers)
    const b = (aux.bank.limits || []).find((x) => !aux.bank.used.has(x.group) && x.need.start <= need.end && x.need.end >= need.start);
    if (!b) return null;
    aux.bank.used.add(b.group);
    // сумма, срок и цена — по данным банка, а что лимит даст клиенту — по его календарю: нехватка, «закроет ли весь
    // минус» и минимум после лимита считаются по прогнозу с выпиской, иначе текст пообещает «не уйдёт в минус» там,
    // где минус останется (partialWhy 'bank' — сумму банк считает только по своим данным)
    const p = { ...b.limit, id: `limit:${need.date}`, group: need.id, groupDate: need.date, bankOnly: true, basis: 'bank' };
    const fc2 = forecast(withProduct(state, p));
    const to = [need.end, addDays(p.payday, -1)].sort().pop();
    const m = minBetween(fc2, need.start, to);
    const minAfter = m ? m.balance : 0;
    const partial = p.limit < need.deficit || minAfter < 0;
    return { ...p, deficit: need.deficit, partial, partialWhy: partial ? 'bank' : null, minBefore: need.min.balance, minAfter };
  }
  const days = diffDays(need.date, need.payday);
  // лимит — на минус от трат и платежей; взносы в копилку в его сумму не входят (9.4.3, C-39)
  const want0 = ceilTo(need.spendDeficit ?? need.deficit, RULES.limitStep);
  let want = want0;
  let importOn = false;
  if (aux.bank) {
    // согласие «Учитывать выписки и мои планы»: лимит к нехватке считается по прогнозу с выписками —
    // в пределах предодобренного, расчёт предварительный (итог — после проверки дохода банком). Серия должна
    // заканчиваться выплатой нашего банка: из неё лимит гасится
    if (!PAYOUT_SRC.has(need.payout)) return null;
    importOn = true;
  }
  const limit = Math.min(want, cl.amount);
  const cost = limitCost(limit, cl.rate_apr, days);
  const partial = limit < need.deficit;
  // partialWhy: 'cap' — больше банк не предлагает (preapproved или расчёт по данным банка, И-4), 'savings' — остаток минуса создают взносы в копилку
  const partialWhy = !partial ? null : limit < want0 ? 'cap' : 'savings';
  const p = base(need, 'limit', 'credit', { payday: need.payday, payout: need.payout, days, limit, amount: limit, cost, cost_rub: cost, rate: cl.rate_apr, deficit: need.deficit, partial, partialWhy, importOn, preliminary: importOn, basis: importOn ? 'bank_statement' : 'bank' });
  const fc2 = forecast(withProduct(state, p));
  const m = minBetween(fc2, need.start, addDays(need.payday, -1));
  return { ...p, minBefore: need.min.balance, minAfter: m ? m.balance : 0 };
}

function gapOffers(state, fc, need, aux = {}) {
  const move = moveOption(state, fc, need);
  const cut = cutOption(state, fc, need);
  const free = [move, cut && cut.available ? cut : null].filter(Boolean);
  // Жёсткое правило проекта: кредит — только рядом с бесплатной альтернативой (C-17) и только с согласием (И-1)
  const limit = free.length && bankOffersAllowed(state) ? limitOption(state, need, aux) : null;
  need.noFree = !free.length;
  need.cutInfo = cut;
  return [limit, ...free].filter(Boolean);
}

/** Минус из-за копилки: уменьшить взнос, снизить траты или отменить копилку — без кредита (9.4.3). */
function savingsGapOffers(state, fc, need) {
  const sav = productsOf(state).find((p) => p.id === need.savingsId);
  const out = [];
  if (sav) {
    // взнос, при котором копилка не создаёт новых дней с минусом (C-18); чем меньше взнос, тем выше остаток
    const fc0 = forecast(withoutProduct(state, sav.id));
    const okPer = (per) => {
      const fcp = forecast(withProduct(state, { ...sav, per, interest: savingsInterest(per, sav.dates, sav.date, sav.rate) }));
      return fcp.days.every((d, i) => d.balance >= 0 || fc0.days[i].balance < 0);
    };
    const per = largestOk(RULES.reduceStep, floorTo(sav.per - 1, RULES.reduceStep), RULES.reduceStep, okPer);
    if (per != null) {
      // минус, который есть и без копилки, после уменьшения взноса остаётся — текст варианта это называет (C-18)
      const fcp = forecast(withProduct(state, { ...sav, per, interest: savingsInterest(per, sav.dates, sav.date, sav.rate) }));
      out.push(base(need, 'savings_reduce', 'advice', { trigger: 'gap', savingsId: sav.id, per_safe: per, amount: per, saved: per * sav.dates.length, billAmount: sav.amount, billDate: sav.date, billId: sav.billId, leftNegative: fcp.firstNegative }));
    }
  }
  const cut = cutOption(state, fc, need);
  need.cutInfo = cut;
  if (cut.available) out.push(cut);
  if (sav) out.push(base(need, 'savings_cancel', 'advice', { trigger: 'gap', savingsId: sav.id, amount: 0 }));
  return out;
}

export const savingsInterest = (per, dates, payDay, rate) => Math.round(dates.reduce((s, d) => s + (per * rate * diffDays(d, payDay)) / 365, 0));

/**
 * Эффект копилки на прогноз (9.4.3): прогноз с копилкой product сравнивается с прогнозом без неё.
 * effect.ok = false — копилка добавляет дни с минусом (date — первый такой день); ok = true — не добавляет,
 * left — первый день минуса, который есть и без неё (null — минуса в прогнозе нет). minAfter — минимум прогноза с копилкой.
 * without — готовый прогноз без копилки, если он уже посчитан. Считается и для принятой копилки — после
 * «Откладывать по {per_safe} ₽» и любых других изменений прогноза эффект не устаревает (C-40).
 */
export function savingsEffect(state, product, without = null) {
  const fc0 = without || forecast(withoutProduct(state, product.id));
  const fc1 = forecast(withProduct(state, product));
  const bad = fc1.days.find((d, i) => d.balance < 0 && fc0.days[i].balance >= 0);
  return { effect: bad ? { ok: false, date: bad.date } : { ok: true, left: fc1.firstNegative }, minAfter: fc1.min.balance };
}

function bigOffers(state, fc, need) {
  const { ctx } = state;
  const b = need.bill;
  const out = [];
  // копилка: выплаты строго между сегодняшним днём и датой платежа (C-6)
  const dates = fc.days.filter((d) => d.date < b.date && d.events.some(isPayoutEv)).map((d) => d.date);
  let savings = null;
  if (dates.length) {
    const per = ceilTo(b.amount / dates.length, RULES.saveStep);
    const rate = ctx.saveAccount.rate;
    const p = base(need, 'savings', 'savings', { billId: b.id, amount: b.amount, n: dates.length, per, dates, rate, interest: savingsInterest(per, dates, b.date, rate) });
    // ok — копилка не добавляет новых дней с минусом; left — минус, который есть и без неё (тогда «в плюсе» писать нельзя)
    const has = productsOf(state).some((x) => x.id === p.id);
    savings = { ...p, ...savingsEffect(state, p, has ? null : fc) };
    // полная копилка уводит остаток в минус — показываем выполнимую: наибольший взнос с выплаты без новых дней
    // с минусом; накопится меньше суммы платежа, и текст варианта это называет. Нет такой — остаётся полная
    if (!has && !savings.effect.ok) {
      const withPer = (x) => ({ ...p, per: x, interest: savingsInterest(x, dates, b.date, rate) });
      const okPer = (x) => savingsEffect(state, withPer(x), fc).effect.ok;
      const perOk = largestOk(RULES.saveStep, per - RULES.saveStep, RULES.saveStep, okPer);
      if (perOk != null) {
        const q = withPer(perOk);
        savings = { ...q, ...savingsEffect(state, q, fc), partial: true };
      }
    }
    // saved — взносы и доход к дате платежа: одно и то же число на главном экране и в «Предложениях»; share — доля
    // платежа. Меньше saveUseful — копилка не успевает: строка без кнопки, бесплатной альтернативой кредиту на платёж она не
    // считается; меньше saveMain — вариант не бывает главной кнопкой экрана (docs/ux/scenarios.md, 7)
    const saved = savings.per * savings.n + savings.interest;
    const share = b.amount > 0 ? Math.min(1, saved / b.amount) : 1;
    savings = { ...savings, saved, share, useful: share >= RULES.saveUseful };
  }
  need.noSave = !savings;
  const split = billMoveOption(state, fc, need);
  // бесплатная альтернатива кредиту на платёж: копилка, которая успевает собрать заметную часть платежа, или оплата частями
  const freeAlt = !!((savings && savings.useful) || split);
  need.freeAlt = freeAlt;
  const inst = ctx.preapproved.installment;
  const rate = ctx.preapproved.credit_limit ? ctx.preapproved.credit_limit.rate_apr : 0;
  // кредит на платёж — только на сумму до max_amount и только рядом с бесплатной альтернативой
  if (inst && freeAlt && b.amount <= inst.max_amount && rate > 0 && bankOffersAllowed(state)) {
    const options = [...inst.months].sort((x, y) => x - y);
    const months = options.includes(6) ? 6 : options[Math.floor(options.length / 2)];
    const terms = Object.fromEntries(options.map((n) => [n, installmentTerms(b.amount, rate, n, b.date)]));
    // кредит на платёж — на платёж из данных банка, его условия считаются по данным банка и от выписки не зависят
    // (data-protection.md, раздел 5): basis — bank
    const p = base(need, 'installment', 'credit', { billId: b.id, amount: b.amount, rate, options, months, terms, ...terms[months], cost_rub: terms[months].overpay, short: need.deficit > 0, basis: 'bank' });
    const fc2 = forecast(withProduct(state, p));
    out.push({ ...p, minBefore: balanceOn(fc, b.date), minAfter: balanceOn(fc2, b.date) });
  }
  if (split) out.push(split);
  if (savings) out.push(savings);
  return out;
}

/**
 * Оплата частями или перенос крупного платежа (бесплатный совет, как перенос аренды): часть — в срок, остаток — в день
 * выплаты, после которой минус кончается. Часть в срок — наибольшая шагом billPartStep, при которой с даты платежа
 * до дня перед выплатой остаток не ниже нуля; меньше шага — платёж целиком переносится на день выплаты. Совет — только
 * при минусе в эти дни и выплате в горизонте прогноза. Банк ничего не меняет — договориться нужно с получателем,
 * календарь только пересчитывает прогноз; после выплаты остаток тот же, что без совета.
 */
function billMoveOption(state, fc, need) {
  const b = need.bill;
  if (!b || !(need.deficit > 0) || !need.payday || need.payday <= b.date || need.payday > state.ctx.horizonEnd) return null;
  const step = RULES.billPartStep;
  const until = addDays(need.payday, -1);
  const p0 = base(need, 'bill_move', 'advice', { billId: b.id, from: b.date, to: need.payday, payout: need.payout, total: b.amount });
  const withNow = (now) => ({ ...p0, now, rest: b.amount - now, amount: b.amount });
  const minWith = (now) => { const m = minBetween(forecast(withProduct(state, withNow(now))), b.date, until); return m ? m.balance : 0; };
  const now = largestOk(step, floorTo(b.amount - step, step), step, (x) => minWith(x) >= 0) || 0;
  const p = withNow(now);
  const m = minBetween(forecast(withProduct(state, p)), need.start, until);
  return { ...p, minBefore: need.min.balance, minAfter: m ? m.balance : 0, partial: !!m && m.balance < 0 };
}

/** События дохода из планов (отпускные): партнёрские офферы и «отложить», без кредита (9.4.4). */
function incomeGroups(state, fc) {
  if (!isApi(state)) return [];
  const { ctx } = state;
  // предложения партнёров без согласия на учёт выписок от выписки не зависят (data-protection.md, раздел 5): их условие —
  // по прогнозу только данных банка
  const fcBank = (state.accounts || []).length ? forecast(bankOnly(state)) : fc;
  return ctx.planned.incomes.filter((inc) => inc.date > ctx.asOf && inc.date <= ctx.horizonEnd).map((inc) => {
    const group = `income:${inc.date}`;
    const mk = (type, kind, extra) => ({ id: `${type}:${inc.date}`, type, kind, trigger: 'income', group, groupDate: inc.date, date: inc.date, cost_rub: 0, income: inc.amount, vacFrom: inc.from, vacTo: inc.to, ...extra });
    const list = [];
    const tripDays = diffDays(inc.from, inc.to) + 1;
    // партнёры — только с согласием на предложения банка (И-1, И-5); «отложить из отпускных» — бесплатная подсказка (И-2)
    const next = nextPayoutAfter(fc, inc.date);
    const until = next ? addDays(next.date, -1) : ctx.horizonEnd;
    const m = minBetween(fc, inc.date, until);
    if (bankOffersAllowed(state)) {
      // платное предложение партнёра — только если после этой выплаты прогноз не уходит в минус; бесплатные остаются
      const nb = nextPayoutAfter(fcBank, inc.date);
      const mb = fcBank === fc ? m : minBetween(fcBank, inc.date, nb ? addDays(nb.date, -1) : ctx.horizonEnd);
      if (!(mb && mb.balance < 0)) list.push(mk('insurance', 'partner', { price: PARTNER.insurancePrice, amount: PARTNER.insurancePrice, tripDays }));
      if (ctx.travel) list.push(mk('travel_cashback', 'partner', { pct: PARTNER.travelPct, travelSpent: ctx.travel.spent, travelMonth: ctx.travel.month, cashback: Math.round((ctx.travel.spent * PARTNER.travelPct) / 100), amount: 0 }));
      list.push(mk('fx', 'partner', { remindDate: inc.date, amount: 0 }));
    }
    const room = m ? m.balance - RULES.incomeBuffer : 0;
    const amount = floorTo(Math.min(inc.amount * RULES.incomeShare, room), RULES.incomeStep);
    const incomeSave = amount >= RULES.incomeStep
      ? mk('income_savings', 'savings', { amount, nextPayday: next ? next.date : null, interest: Math.round((amount * ctx.saveAccount.rate * 30) / 365) })
      : null;
    if (incomeSave) list.push(incomeSave);
    // incomeMin — минимум прогноза от выплаты до следующей: им объясняется, почему отложить не из чего
    return { id: group, trigger: 'income', date: inc.date, income: inc, offers: list, noIncomeSave: !incomeSave, nextPayday: next ? next.date : null, nextPayout: next ? next.kind : null, incomeMin: m };
  });
}

/** Дни «много трат»: мягкий кешбэк партнёра, без кредита. */
function busyGroup(state) {
  if (!isApi(state) || !bankOffersAllowed(state) || !state.ctx.history) return null;
  const h = state.ctx.history;
  const wds = busyWeekdays(h);
  if (!wds.length) return null;
  const keys = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
  const tag = wds.map((w) => keys[w]).join(',');
  const med = median(h.days.filter((d) => wds.includes(d.wd)).map((d) => d.amount));
  const perMonth = (wds.length * 365) / 7 / 12;
  const offer = {
    id: `busy_cashback:${tag}`, type: 'busy_cashback', kind: 'partner', trigger: 'busy_day', group: `busy_day:${tag}`, groupDate: null, date: null,
    weekdays: wds, median: med, pct: PARTNER.busyPct, cashback: Math.round((med * perMonth * PARTNER.busyPct) / 100 / 10) * 10,
    pctMore: Math.round((med / h.base - 1) * 100), cost_rub: 0, amount: 0,
  };
  return { id: offer.group, trigger: 'busy_day', date: null, weekdays: wds, offers: [offer] };
}

const typeRank = (o) => TYPE_ORDER.indexOf(o.type);
/** Снимок оффера для записи в принятые продукты (без ссылок на потребность). */
function freeze(offer, opts = {}) {
  const { status, product, ...p } = offer;
  if (p.type === 'installment' && opts.months && p.terms && p.terms[opts.months]) Object.assign(p, p.terms[opts.months], { months: opts.months, cost_rub: p.terms[opts.months].overpay });
  return p;
}

/**
 * Все офферы сессии: потребности с вариантами, события дохода, дни «много трат» и принятые продукты.
 * Возвращает {fc, needs, groups:[{id, trigger, date, need, offers}], byId}.
 */
export function offers(state, fc = forecast(state)) {
  // «Мои выписки» без остатка: прогноз не построен — и потребностей нет (4.1.1); выписок мало для прогноза — тоже
  const needs = fc.noBalance || fc.thin ? [] : findNeeds(state, fc);
  const groups = [];
  // прогноз только по данным банка: без согласия на учёт выписок кредит считается по нему
  let aux = {};
  if (bankOffersAllowed(state) && hasOwnData(state)) {
    const bs = bankOnly(state);
    const fb = forecast(bs);
    aux = { bank: { fc: fb, series: negativeSeries(fb), state: bs, needs: findNeeds(bs, fb) } };
    if (state.statementOffers !== true && isApi(state)) {
      // без согласия «Учитывать выписки» кредитные лимиты — ровно те, что без выписки: кредит считается только по данным
      // банка (data-protection.md, раздел 5, DP-12); нехватки банка
      // с живым лимитом, посчитанные так же, как без выписки, — с её бесплатными вариантами и тем же правилом C-17
      const ob = offers(bs, fb);
      aux.bank.used = new Set();
      aux.bank.limits = ob.groups.filter((g) => g.need && g.trigger === 'gap' && g.need.cause !== 'savings')
        .map((g) => ({ group: g.id, need: g.need, offers: g.offers, limit: g.offers.find((o) => o.type === 'limit' && o.status !== 'accepted') }))
        .filter((x) => x.limit);
    }
  }
  if (isApi(state)) {
    for (const need of needs) {
      const list = need.trigger === 'big_payment' ? bigOffers(state, fc, need) : need.cause === 'savings' ? savingsGapOffers(state, fc, need) : gapOffers(state, fc, need, aux);
      const credit = list.find((o) => o.kind === 'credit');
      need.creditOfferId = credit ? credit.id : null;
      groups.push({ id: need.id, trigger: need.trigger, date: need.date, need, offers: list });
    }
    // лимит по данным банка, которому в календаре с выпиской не нашлось нехватки с бесплатным вариантом (с выпиской денег
    // хватает или нехватка другая), не пропадает (DP-12): отдельная группа «по данным банка» — как без выписки, с теми же
    // бесплатными вариантами. В потребности календаря она не входит: на главном экране её нет, только в «Предложениях»
    for (const b of (aux.bank && aux.bank.limits) || []) {
      if (aux.bank.used.has(b.group)) continue;
      const id = `bank_${b.group}`;
      const list = b.offers.filter((o) => o.status !== 'accepted' && (o.kind === 'credit' || o.kind === 'advice'))
        .map((o) => ({ ...o, group: id, bankOnly: true, bankGap: true, basis: 'bank' }));
      groups.push({ id, trigger: 'gap', date: b.need.date, need: { ...b.need, id, bankOnly: true }, offers: list, bankOnly: true });
    }
    groups.push(...incomeGroups(state, fc));
    const busy = busyGroup(state);
    if (busy) groups.push(busy);
  }
  for (const g of groups) for (const o of g.offers) o.status = statusOf(state, o.id) === 'accepted' ? 'new' : statusOf(state, o.id);
  // принятые продукты: заменяют живой оффер или образуют группу решённой потребности;
  // эффект принятой копилки — по текущему прогнозу, а не по снимку на момент принятия (C-40)
  for (const p of productsOf(state)) {
    let g = groups.find((x) => x.id === p.group);
    if (!g) { g = { id: p.group, trigger: p.trigger, date: p.groupDate, need: null, offers: [], resolved: true }; groups.push(g); }
    const i = g.offers.findIndex((o) => o.id === p.id);
    const item = { ...p, ...(p.type === 'savings' ? savingsEffect(state, p) : {}), status: 'accepted' };
    if (i >= 0) g.offers[i] = item; else g.offers.push(item);
  }
  for (const g of groups) g.offers.sort((a, b) => typeRank(a) - typeRank(b));
  groups.sort((a, b) => (a.date == null) - (b.date == null) || (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  const byId = {};
  for (const g of groups) for (const o of g.offers) byId[o.id] = o;
  return { fc, needs, groups, byId };
}

const BILL_PLANS = new Set(['installment', 'savings', 'bill_move']);
/** Принять оффер: продукт меняет прогноз (9.4.6). Бесплатные варианты копилки меняют саму копилку. */
export function acceptOffer(state, offer, opts = {}) {
  if (offer.type === 'savings_reduce') {
    const sav = (state.products || []).find((p) => p.id === offer.savingsId);
    if (!sav) return state;
    const upd = { ...sav, per: offer.per_safe, interest: savingsInterest(offer.per_safe, sav.dates, sav.date, sav.rate) };
    // эффект и минимум — заново, для нового взноса: снимок на прежний взнос больше не верен (C-40)
    return withProduct(state, { ...upd, ...savingsEffect(state, upd) });
  }
  if (offer.type === 'savings_cancel') return cancelOffer(state, offer.savingsId);
  const p = freeze(offer, opts);
  let st = state;
  // кредит на платёж, копилка и оплата частями на один платёж взаимоисключают друг друга: новая заменяет прежнюю (C-34)
  if (BILL_PLANS.has(p.type)) {
    for (const x of state.products || []) {
      if (x.id !== p.id && x.billId === p.billId && x.date === p.date && BILL_PLANS.has(x.type)) st = cancelOffer(st, x.id);
    }
  }
  return { ...withProduct(st, p), status: { ...st.status, [p.id]: 'accepted' } };
}
/** Отменить принятое (в демо — чтобы повторить сценарий): статус снова «новое». */
export function cancelOffer(state, id) {
  const status = { ...state.status };
  delete status[id];
  return { ...withoutProduct(state, id), status };
}
/** «Не сейчас»: вариант уходит в «Скрытые»; после отказа от кредита другой кредит на «Месяце» не появляется (C-9). */
export function hideOffer(state, offer) {
  return { ...state, status: { ...state.status, [offer.id]: 'hidden' }, creditPause: offer.kind === 'credit' ? offer.id : state.creditPause };
}
/** «Вернуть» скрытое предложение. */
export function restoreOffer(state, id) {
  const status = { ...state.status };
  delete status[id];
  return { ...state, status, creditPause: state.creditPause === id ? null : state.creditPause };
}

// ---------------------------------------------------------------------
// Экран «Месяц»: какие потребности показать и кредитный слот (9.2.2, 9.2.3)
// ---------------------------------------------------------------------
/**
 * monthSlots(needs, month, state): карточки потребностей месяца и кредитный слот.
 * Текущий месяц — две ближайшие потребности горизонта; будущие — потребности этого месяца, не больше двух (C-12).
 * Принятые варианты превращают карточку потребности в карточку-статус. Слот получает первая по дате
 * потребность, у которой модель может предложить кредит; после «Не сейчас» слот пуст (C-9).
 */
export function monthSlots(needs, month, state) {
  const cur = monthKey(state.ctx.asOf);
  if (month < cur) return { entries: [], slot: null, more: 0, moreNeeds: [] };
  const map = new Map();
  for (const n of needs) map.set(n.id, { id: n.id, date: n.date, need: n, products: [] });
  for (const p of productsOf(state)) {
    if (p.trigger !== 'gap' && p.trigger !== 'big_payment') continue;
    if (!map.has(p.group)) map.set(p.group, { id: p.group, date: p.groupDate, need: null, products: [] });
    map.get(p.group).products.push(p);
  }
  const all = [...map.values()].sort(byDate);
  const pool = month === cur ? all : all.filter((e) => monthKey(e.date) === month);
  const entries = pool.slice(0, 2);
  const moreNeeds = pool.slice(2).filter((e) => e.need).map((e) => e.need);
  // крупный платёж, на который своих денег хватает (ownLow), кредитного места на главном не занимает: кредит на платёж и копилка
  // к нему — только в «Предложениях», на главном — строка «Своих денег хватит…»
  const cands = entries.filter((e) => e.need && e.need.creditOfferId && !e.need.ownLow && !e.products.some((p) => p.kind === 'credit'));
  let slot = cands.length ? cands[0].id : null;
  if (slot && state.creditPause && state.creditPause !== cands[0].need.creditOfferId) slot = null;
  return { entries, slot, more: moreNeeds.length, moreNeeds };
}

/**
 * Модель экрана «Месяц»: карточки с видимыми вариантами. Кредит виден только у потребности в слоте;
 * у остальных — только бесплатные варианты и ссылка в «Предложения».
 */
export function monthView(state, month, o = offers(state)) {
  const { entries, slot, more, moreNeeds } = monthSlots(o.needs, month, state);
  const cards = entries.map((e) => {
    const g = o.groups.find((x) => x.id === e.id);
    const list = g ? g.offers : [];
    const own = !!(e.need && e.need.ownLow);
    const variants = list.filter((v) => v.status !== 'accepted' && (v.kind !== 'credit' || e.id === slot) && (v.kind === 'credit' || v.status === 'new')
      && !(own && (v.kind === 'credit' || v.type === 'savings')));
    return { ...e, slot: e.id === slot, variants, accepted: list.filter((v) => v.status === 'accepted'), hasHiddenCredit: list.some((v) => v.kind === 'credit' && v.status === 'hidden') };
  });
  const creditOffers = cards.flatMap((c) => c.variants.filter((v) => v.kind === 'credit' && v.status === 'new'));
  return { month, past: month < monthKey(state.ctx.asOf), cards, slot, more, moreNeeds, ok: !o.fc.firstNegative, creditOffers };
}

/** Все кредитные офферы, видимые на «Месяце» (для проверки «не больше одного»). */
export const creditOnMonth = (state, month) => monthView(state, month).creditOffers.length;

// ---------------------------------------------------------------------
// «Что банк узнаёт» — скоринг как побочный эффект (9.9, C-2)
// ---------------------------------------------------------------------
export function scoringSignals(state) {
  if (isStatementsMode(state)) return { manual: true, statements: true };
  if (!isApi(state)) return { manual: true };
  const { ctx } = state;
  const to = ctx.asOf, from = addDays(to, -(RULES.historyDays - 1));
  const rec = ctx.recurring.filter((r) => state.recurringStatus[r.id] !== 'hidden');
  const confirmed = rec.filter((r) => state.recurringStatus[r.id] === 'confirmed').length;
  let expected = 0, onTime = 0;
  for (const r of rec) {
    for (const mk of monthsBetween(from, to)) {
      const { y, m } = monthParts(mk);
      const e = ymd(y, m, Math.min(r.day, daysInMonth(y, m)));
      if (e < from || e > to || addDays(e, RULES.onTimeAfter) > to) continue;
      expected++;
      const lo = addDays(e, -RULES.onTimeBefore), hi = addDays(e, RULES.onTimeAfter);
      if (r.allDates.some((d) => d >= lo && d <= hi)) onTime++;
    }
  }
  const pays = payouts(ctx, from, to);
  const salaryTx = ctx.transactions.filter((t) => t.category === 'salary' && t.amount > 0);
  let pOnTime = 0;
  const devs = [];
  for (const p of pays) {
    const t = salaryTx.find((x) => x.date === p.date);
    if (!t) continue;
    pOnTime++;
    devs.push(Math.abs(t.amount - p.amount) / p.amount);
  }
  const dev = devs.length ? mean(devs) : 0;
  return {
    manual: false, confirmed, recognized: rec.length, onTime, expected, pct: expected ? Math.round((onTime / expected) * 100) : null,
    pOnTime, pExpected: pays.length, devPct: Math.round(dev * 100), sumOk: dev < 0.01, window: { from, to }, payouts: pays.map((p) => p.date),
  };
}

// ---------------------------------------------------------------------
// Аудит правила «кредит — аккуратно» по журналу событий (метрика H3, docs/analytics/metrics.md, п. 5.6)
// ---------------------------------------------------------------------
/**
 * Параметры события offer_shown (9.13) — одни и те же в интерфейсе и в тестах.
 * basis (v3, И-4): 'bank_statement', если прогноз учитывает выписку другого банка, иначе 'bank'.
 */
export function shownPayload(offer, screen, basis) {
  const p = { offer_id: offer.id, kind: offer.kind, trigger: offer.trigger, screen, group: offer.group, cost_rub: offer.kind === 'credit' ? offer.cost_rub : 0, amount: offer.amount || 0 };
  if (basis || offer.basis) p.basis = offer.basis || basis;
  return p;
}
/**
 * Ожидается пустой массив. Принятый, отклонённый или отменённый кредит снимается с экрана (9.2.3).
 * После forecast_update экран — новое состояние: прежние офферы могли исчезнуть (потребность решена бесплатным
 * вариантом или сдвинулась), поэтому список «на экране» начинается заново, а интерфейс заново пишет offer_shown
 * для видимых кредитных офферов (C-35). Уникальные счётчики по offer_id от этого не меняются.
 */
export function auditCareful(events, opts = {}) {
  const problems = [];
  // v3 (5.2, И-1; metrics.md, H10): без действующего согласия на предложения нет ни кредитных, ни партнёрских показов
  if (opts.requireConsent) {
    // initialConsent — согласие, данное до начала журнала (клиент с согласием прежней версии)
    let consent = opts.initialConsent === true;
    for (const e of events) {
      if (e.name === 'consent_changed' && e.consent === 'offers') consent = e.value === true;
      if (e.name === 'data_deleted' && e.what === 'all') consent = false;
      if (e.name === 'offer_shown' && (e.kind === 'credit' || e.kind === 'partner') && !consent) problems.push([e.offer_id, 'предложение банка без согласия']);
    }
  }
  // Правило data-protection.md, раздел 5 (metrics.md, H10): кредитный показ, посчитанный с выпиской (basis = bank_statement), — только при согласии
  // «Учитывать выписки в предложениях банка»; без него кредит считается по данным банка и пишется с basis = bank
  let stOffers = false;
  for (const e of events) {
    if (e.name === 'consent_changed' && e.consent === 'statement_offers') stOffers = e.value === true;
    if (e.name === 'data_deleted' && (e.what === 'all' || e.what === 'statements')) stOffers = false;
    if (e.name === 'offer_shown' && e.kind === 'credit' && e.basis === 'bank_statement' && !stOffers) problems.push([e.offer_id, 'кредит по выписке без согласия']);
  }
  // v3 (metrics.md, 5.6): после «Персональные предложения банка — выкл.» кредитных показов нет, пока согласие не дано снова;
  // в режиме «Мои выписки» нет ни кредитных, ни партнёрских показов
  let optedOut = false, statements = false;
  for (const e of events) {
    if (e.name === 'offer_optout' && (e.kind === 'credit' || e.kind === 'all')) optedOut = true;
    if (e.name === 'consent_changed' && e.consent === 'offers' && e.value === true) optedOut = false;
    if (e.name === 'data_source_switch') statements = e.source === 'statements';
    if (e.name !== 'offer_shown') continue;
    if (optedOut && e.kind === 'credit') problems.push([e.offer_id, 'кредит после отключения предложений']);
    if (statements && (e.kind === 'credit' || e.kind === 'partner')) problems.push([e.offer_id, 'предложение банка в режиме «Мои выписки»']);
  }
  const shown = events.filter((e) => e.name === 'offer_shown');
  for (const c of shown.filter((e) => e.kind === 'credit')) {
    if (!['gap', 'big_payment'].includes(c.trigger)) problems.push([c.offer_id, 'кредит без нехватки или крупного платежа']);
    const hasFreeAlt = shown.some((a) => a.trigger === c.trigger && (a.kind === 'advice' || a.kind === 'savings') && (!c.group || a.group === c.group));
    if (!hasFreeAlt) problems.push([c.offer_id, 'нет бесплатной альтернативы рядом']);
    // при прогнозе с выпиской стоимость в журнале — корзиной: названная корзина — тоже названная стоимость (B-M17)
    if ('cost_rub' in c && !(typeof c.cost_rub === 'string' ? c.cost_rub !== '' : c.cost_rub > 0)) problems.push([c.offer_id, 'стоимость в рублях не названа']);
  }
  let onScreen = new Set();
  for (const e of events) {
    if (e.name === 'view_open' || e.name === 'month_open' || e.name === 'forecast_update') onScreen = new Set();
    if (['offer_accept', 'offer_decline', 'offer_cancel'].includes(e.name)) onScreen.delete(e.offer_id);
    if (e.name === 'offer_shown' && e.kind === 'credit' && e.screen === 'month') {
      onScreen.add(e.offer_id);
      if (onScreen.size > 1) problems.push([e.offer_id, 'второй кредитный оффер на экране «Месяц»']);
    }
  }
  return problems;
}

// ---------------------------------------------------------------------
// Данные для экранов: события месяца (история + прогноз), день, «Год»
// ---------------------------------------------------------------------
/** Операции из истории (кроме ежедневных трат) за месяц до as_of включительно. */
export function historyEvents(ctx, month) {
  const recByKey = new Map(ctx.recurring.map((r) => [r.key, r]));
  return ctx.transactions.filter((t) => monthKey(t.date) === month && t.date <= ctx.asOf && !SPEND.has(t.category)).map((t) => {
    const e = { id: t.id, date: t.date, amount: t.amount, dir: t.amount > 0 ? 'in' : 'out', hist: true, category: t.category };
    if (t.category === 'salary') e.src = /отпуск/i.test(t.note || '') ? 'vacation_pay' : /аванс/i.test(t.note || '') ? 'advance' : 'salary';
    else {
      const r = recByKey.get(`${t.counterparty}|${t.mcc ?? ''}`);
      if (r) { e.src = 'recurring'; e.recurringId = r.id; }
      else if (CATEGORY_ID[t.category]) { e.src = 'planned'; e.billId = CATEGORY_ID[t.category]; }
      else e.src = 'other';
    }
    return e;
  });
}

/** События месяца для сетки и списка: история до as_of и прогноз после. */
export function monthEvents(state, month, fc = forecast(state)) {
  const { ctx } = state;
  const out = isApi(state) ? historyEvents(ctx, month) : [];
  out.push(...statementHistoryEvents(state, month));
  // решения сценариев «сегодня»: перевод на накопительный счёт, покупка, взнос плана (в днях прогноза их нет)
  out.push(...todayDecisionEvents(state).filter((e) => monthKey(e.date) === month));
  for (const d of fc.days) if (monthKey(d.date) === month) out.push(...d.events);
  return out.sort(byDate);
}

/** Признаки дня для сетки: события, прогноз, характер (с приоритетом подписи). */
export function dayInfo(state, date, fc, events) {
  const { ctx } = state;
  const future = date > ctx.asOf;
  // остаток неизвестен («Мои выписки» без остатка) — прогноза нет: ни остатка дня, ни подписи «не хватит»; выписок мало
  // для прогноза (fc.thin) — остатка будущих дней и «не хватит» тоже нет, остаток на сегодня остаётся
  const balance = fc.noBalance ? null : future ? (fc.thin ? null : balanceOn(fc, date)) : date === ctx.asOf ? fc.opening : null;
  const evs = events.filter((e) => e.date === date);
  // регулярное поступление из выписки (подработка) — тоже «доход» в сетке (4.7.7)
  const stIn = (e) => (e.src === 'st_rec' || e.src === 'st_hist') && e.amount > 0 && !!e.recurringId;
  const incomes = evs.filter((e) => isPayoutEv(e) || stIn(e));
  const payout = incomes[0] || null;
  // «платёж» — обязательный платёж ≥ 5 000 ₽: регулярный, из планов, из выписки или добавленный вручную (не продукты и не разовые покупки)
  const payments = evs.filter((e) => e.dir === 'out' && -e.amount >= RULES.paymentChar &&
    (e.src === 'planned' || e.src === 'manual' || e.src === 'st_rec' || (e.src === 'st_hist' && e.recurringId) || (e.src === 'recurring' && (!e.category || OBLIGATORY.has(e.category)))));
  const payment = payments.reduce((m, e) => (!m || e.amount < m.amount ? e : m), null);
  // выплата и платёж в один день: платежи от 50 000 ₽ или больше поступления — в сетке «платёж», а не «доход»
  const paidOut = payments.reduce((s, e) => s - e.amount, 0);
  const paidIn = incomes.reduce((s, e) => s + e.amount, 0);
  const paymentFirst = !!payout && !!payment && (paidOut >= RULES.bigPayment || paidOut > paidIn);
  const off = isOffDay(date, ctx.cal);
  const history = bankMode(state) ? ctx.history : isStatementsMode(state) ? statementHistory(state) : null;
  const char = dayCharacter(history, date, { future, balance, payout, payment, off, manual: !history, paymentFirst });
  return { date, future, balance, events: evs, payout, payment, off, holiday: isHoliday(date, ctx.cal), char };
}

/** Строки вкладки «Год». */
export function yearRows(state, fc = forecast(state)) {
  const { ctx } = state;
  if (isStatementsMode(state)) {
    // «Мои выписки»: месяцы горизонта (60 дней) с минимумом прогноза, без аванса работодателя
    return monthsBetween(ctx.asOf, ctx.horizonEnd).map((mk) => {
      const list = fc.days.filter((d) => monthKey(d.date) === mk);
      if (mk === monthKey(ctx.asOf)) list.unshift({ date: ctx.asOf, balance: fc.opening });
      const min = list.reduce((a, d) => (!a || d.balance < a.balance ? { date: d.date, balance: d.balance } : a), null);
      return { month: mk, wd: null, advance: null, share: 0, past: false, min, big: [], products: [] };
    });
  }
  const s = settingsOf(state);
  const g = { cal: ctx.cal, gross: s.gross, ndfl: ctx.ndfl };
  const cur = monthKey(ctx.asOf);
  const rows = [];
  for (let m = 1; m <= 12; m++) {
    const mk = `${ctx.cal.year}-${pad2(m)}`;
    const wd = workingDays(mk, ctx.cal);
    const row = { month: mk, wd, advance: advance(mk, g), share: wd.firstHalf / wd.total, past: mk < cur, min: null, big: [], products: [] };
    if (!row.past) {
      const list = fc.days.filter((d) => monthKey(d.date) === mk);
      if (mk === cur) list.unshift({ date: ctx.asOf, balance: fc.opening });
      row.min = list.reduce((a, d) => (!a || d.balance < a.balance ? { date: d.date, balance: d.balance } : a), null);
    }
    if (isApi(state)) {
      for (const t of ctx.transactions) {
        if (monthKey(t.date) !== mk || t.date > ctx.asOf) continue;
        if (t.category === 'education' && -t.amount >= RULES.bigPayment) row.big.push({ kind: 'bill', id: 'education', amount: -t.amount, date: t.date });
        if (t.category === 'salary' && /отпуск/i.test(t.note || '')) row.big.push({ kind: 'vacation_pay', amount: t.amount, date: t.date });
      }
      for (const b of ctx.planned.bills) if (monthKey(b.date) === mk && b.date > ctx.asOf) row.big.push({ kind: 'bill', id: b.id, amount: b.amount, date: b.date });
      for (const inc of ctx.planned.incomes) {
        if (monthKey(inc.date) === mk && inc.date > ctx.asOf) row.big.push({ kind: 'vacation_pay', amount: inc.amount, date: inc.date });
        if (monthKey(inc.from) === mk && inc.from > ctx.asOf) row.big.push({ kind: 'vacation', date: inc.from });
      }
      for (const p of state.products) {
        if (p.type === 'limit' && monthKey(p.date) === mk) row.products.push(p);
        if ((p.type === 'installment' || p.type === 'savings') && monthKey(p.date) === mk) row.products.push(p);
      }
    }
    rows.push(row);
  }
  return rows;
}

// =====================================================================
// v3: режим «Мои выписки», счета из выписок других банков, вывод блока 1, траты по категориям,
// регулярные операции, хранение на устройстве и проверка журнала (docs/ux/mvp-v3-spec.md, разделы 4–7)
// =====================================================================
/** Короткий буквенный код строки (FNV-1a → a–z): идентификаторы без цифр счёта — их нельзя писать в журнал (7.4). */
export function codeOf(str) {
  let h = 0x811c9dc5;
  const s = String(str == null ? '' : str);
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  let out = '';
  for (let i = 0; i < 6; i++) { out += String.fromCharCode(97 + (h % 26)); h = Math.floor(h / 26); }
  return out;
}

/**
 * Контекст режима «Мои выписки» (4.10): «сегодня» — дата устройства, горизонт — 60 дней (Д-3), данных банка нет.
 * Вне года производственного календаря нерабочие — суббота, воскресенье и праздники ст. 112 ТК РФ без переносов (isOffDay).
 */
export function buildStatementsContext(calendarJson, today) {
  const cal = makeCalendar(calendarJson);
  return {
    cal, asOf: today, horizonEnd: addDays(today, RULES.statementsHorizon), statementsMode: true,
    gross: 0, ndfl: calendarJson.example?.ndfl_rate ?? 0.13, advanceDay: null, salaryDay: null, balance: 0,
    saveAccount: { id: null, balance: 0, rate: 0 }, preapproved: {}, transactions: [], txCount: 0, firstTxDate: today,
    recurring: [], history: null, planned: { bills: [], incomes: [] }, travel: null,
  };
}

const DAILY_TYPES = new Set(['card', 'payment', 'transfer', 'cash', 'fee']);
/** Поступления, которые не доход: кешбэк и проценты (подписи модуля разбора). */
const NOT_INCOME = new Set([LABELS.cashback, LABELS.interest].map(foldForMatch));
const isActiveRec = (r) => r.on !== false && r.status !== 'hidden';
/** Регулярные операции выписок, которые учитываются в календаре: включены в отчёте и не скрыты. */
export const activeRecurring = (state, accountId) => (state.stRec || []).filter((r) => isActiveRec(r) && (!accountId || r.accountId === accountId));

/**
 * Даты повторов регулярной операции выписки после after (не включая) по to: тот же день месяца (медиана модуля разбора),
 * без переноса на рабочий день (4.7.7); первый повтор — не раньше чем через 20 дней после последнего, как nextDate модуля.
 */
export function recurringDates(r, after, to) {
  const out = [];
  if (!r || !r.lastDate) return out;
  if (r.period === 'week') {
    let d = r.lastDate;
    for (let i = 0; i < 400; i++) { d = addDays(d, 7); if (d > to) break; if (d > after) out.push(d); }
    return out;
  }
  const day = r.dayOfMonth || +r.lastDate.slice(8, 10);
  for (let k = 1; k < 120; k++) {
    const { y, m } = monthParts(shiftMonth(monthKey(r.lastDate), k));
    const d = ymd(y, m, Math.min(day, daysInMonth(y, m)));
    if (d > to) break;
    if (diffDays(r.lastDate, d) < 20) continue;
    if (d > after) out.push(d);
  }
  return out;
}

/** События счёта из выписки в [from, to]: только после конца выписки; в «Мои выписки» поступления — выплаты (4.10). */
export function accountEvents(state, acc, from, to) {
  const prev = addDays(from, -1);
  const after = prev > acc.periodTo ? prev : acc.periodTo;
  const payout = isStatementsMode(state);
  const out = [];
  for (const r of activeRecurring(state, acc.id)) {
    for (const date of recurringDates(r, after, to)) {
      out.push({
        id: `${r.id}:${date}`, date, amount: r.amount, src: 'st_rec', dir: r.amount > 0 ? 'in' : 'out', recurringId: r.id,
        accountId: acc.id, mask: acc.mask, kind: r.kind, type: r.type, category: r.category, status: r.status, payout: payout && r.amount > 0,
      });
    }
  }
  return out.sort(byDate);
}

/**
 * Обычные траты счёта в день (Д-2): среднее за последние 90 дней выписки — покупки, наличные, переводы людям и комиссии
 * за вычетом возвратов, без регулярных операций, переводов между своими счетами и повторов операций банка.
 * Разовый перевод человеку от paymentChar (5 000 ₽, как подпись «платёж» в сетке; условно) в средний день не входит:
 * в короткой выписке он размазался бы по каждому дню прогноза и дал бы ложную нехватку.
 */
export function accountDaily(state, acc) {
  const to = acc.periodTo;
  const from0 = addDays(to, -(RULES.historyDays - 1));
  const from = acc.periodFrom > from0 ? acc.periodFrom : from0;
  const days = diffDays(from, to) + 1;
  if (!(days > 0)) return 0;
  const rec = new Set(activeRecurring(state, acc.id).flatMap((r) => r.operationIds || []));
  let sum = 0;
  for (const o of state.stOps || []) {
    if (o.accountId !== acc.id || o.date < from || o.date > to || o.ownTransfer || o.duplicateOf || rec.has(o.id)) continue;
    if (o.type === 'transfer' && o.amount <= -RULES.paymentChar) continue;
    if (o.amount < 0 && DAILY_TYPES.has(o.type)) sum -= o.amount;
    else if (o.amount > 0 && o.type === 'refund') sum -= o.amount;
  }
  return Math.max(0, sum) / days;
}

/**
 * Остаток счёта из выписки на дату: конечный остаток выписки; после конца выписки — поток доводится до даты тем же правилом,
 * что и прогноз (estimated: true, «≈» в блоке 1). Без остатка в выписке: в демо — от нуля на «сегодня», в «Мои выписки» — null.
 */
export function accountBalanceAt(state, acc, date) {
  if (acc.closing == null) return { value: isStatementsMode(state) ? null : 0, estimated: false, unknown: true };
  let v = acc.closing;
  if (date <= acc.periodTo) {
    for (const o of state.stOps || []) if (o.accountId === acc.id && o.date > date && o.date <= acc.periodTo) v -= o.amount;
    return { value: Math.round(v * 100) / 100, estimated: false };
  }
  for (const e of accountEvents(state, acc, addDays(acc.periodTo, 1), date)) v += e.amount;
  v -= accountDaily(state, acc) * diffDays(acc.periodTo, date);
  return { value: Math.round(v * 100) / 100, estimated: true };
}

/** Состояние «только данные банка»: без согласия на учёт выписок кредит считается по нему (5.2, И-4). */
export const bankOnly = (state) => ({ ...state, accounts: [], stOps: [], stRec: [], walletUse: 0, limitCut: 0 });
/** Сумма записей «Моих денег» с «Учитывать в прогнозе» (state.walletUse): прибавляется к остатку в начале прогноза клиента. */
export const walletIn = (state) => { const v = Number(state && state.walletUse); return Number.isFinite(v) && v > 0 ? Math.round(v) : 0; };
/** В прогнозе клиента есть данные вне банка — выписки или «Мои деньги»: кредит без согласия считается только по данным банка. */
export const hasOwnData = (state) => (state.accounts || []).length > 0 || walletIn(state) > 0 || Number(state.limitCut) > 0;

/** Средний день трат для лимита трат и листа дня (C-30): карта банка — за 90 дней; «Мои выписки» — по выпискам. */
export function avgDaily(state) {
  if (isStatementsMode(state)) {
    const s = settingsOf(state);
    return s.daily != null ? s.daily : (state.accounts || []).reduce((a, acc) => a + accountDaily(state, acc), 0);
  }
  if (!isApi(state)) return settingsOf(state).manualDaily;
  return state.ctx.history ? state.ctx.history.base : 0;
}

/**
 * События выписок для сетки за месяц (до «сегодня»): регулярные операции, поступления (без кешбэка и процентов)
 * и списания от 5 000 ₽. Переводы между своими счетами и повторы операций банка не показываются (4.5.1).
 */
export function statementHistoryEvents(state, month) {
  const accs = new Map((state.accounts || []).map((a) => [a.id, a]));
  if (!accs.size) return [];
  const recOf = new Map();
  for (const r of activeRecurring(state)) for (const id of r.operationIds || []) recOf.set(id, r.id);
  const out = [];
  for (const o of state.stOps || []) {
    if (monthKey(o.date) !== month || o.date > state.ctx.asOf || o.ownTransfer || o.duplicateOf || !accs.has(o.accountId)) continue;
    const rid = recOf.get(o.id) || null;
    const income = o.amount > 0 && o.type !== 'refund' && !NOT_INCOME.has(foldForMatch(o.counterparty));
    if (!rid && !income && !(o.amount <= -RULES.paymentChar)) continue;
    out.push({ id: o.id, date: o.date, amount: o.amount, dir: o.amount > 0 ? 'in' : 'out', hist: true, src: 'st_hist', recurringId: rid, accountId: o.accountId, mask: accs.get(o.accountId).mask, category: o.category, type: o.type, counterparty: o.counterparty });
  }
  return out;
}

const histMemo = new WeakMap();
/**
 * История трат по выпискам для характера дня в «Мои выписки» (4.10): покупки и наличные по дням за последние 90 дней
 * выписок, медианы по дням недели. История короче 4 недель — null: подписей трат нет (day.char.no_history).
 */
export function statementHistory(state) {
  if (histMemo.has(state)) return histMemo.get(state);
  const accs = state.accounts || [];
  let res = null;
  if (accs.length) {
    const last = accs.reduce((m, a) => (a.periodTo > m ? a.periodTo : m), accs[0].periodTo);
    const first = accs.reduce((m, a) => (a.periodFrom < m ? a.periodFrom : m), accs[0].periodFrom);
    const to = last < state.ctx.asOf ? last : state.ctx.asOf;
    if (diffDays(first, to) + 1 >= RULES.historyMinDays) {
      const from0 = addDays(to, -(RULES.historyDays - 1));
      const from = first > from0 ? first : from0;
      const rec = new Set(activeRecurring(state).flatMap((r) => r.operationIds || []));
      const sums = new Map(datesBetween(from, to).map((d) => [d, 0]));
      for (const o of state.stOps || []) {
        if (!sums.has(o.date) || o.ownTransfer || o.duplicateOf || rec.has(o.id) || !(o.amount < 0) || (o.type !== 'card' && o.type !== 'cash')) continue;
        sums.set(o.date, sums.get(o.date) - o.amount);
      }
      const days = [...sums].map(([date, amount]) => ({ date, amount, wd: weekday(date), half: 'after_salary' }));
      const byWeekday = Array.from({ length: 7 }, (_, w) => median(days.filter((x) => x.wd === w).map((x) => x.amount)));
      // траты меньше чем в половине дней (второй счёт, карта для отдельных покупок): медиана большинства дней недели —
      // ноль, и «тихо» стояло бы почти на каждом дне. Такую историю помечаем sparse: «много трат» остаётся, «тихо» — нет
      const sparse = days.filter((x) => x.amount > 0).length < days.length * RULES.sparseShare;
      // без пар «день недели × половина месяца»: дат аванса и зарплаты в выписках нет — только день недели
      res = { from, to, days, base: mean(days.map((x) => x.amount)), byWeekday, byPair: {}, avgMedian: mean(byWeekday), schedule: { advanceDay: 25, salaryDay: 10 }, statements: true, sparse };
    }
  }
  histMemo.set(state, res);
  return res;
}

/**
 * Вывод блока 1 «хватит ли до зарплаты» (4.1.1, Д-1). P1 — ближайшая выплата после «сегодня», P2 — следующая за ней;
 * окно — с завтрашнего дня до дня перед P2 (без P2 — до конца горизонта). Серия дней с минусом заканчивается выплатой,
 * после которой остаток не меньше нуля (как у потребности gap).
 * → { state: 'short' | 'ok', key: 'short' | 'short_nopay' | 'now_negative' | 'ok' | 'ok_days', date, deficit, payday, payout, days }
 */
/**
 * «Мои выписки»: выписок мало для прогноза — история всех выписок короче forecastMinDays или регулярных поступлений
 * в них не нашлось. Прогноз без выплат тогда показал бы нехватку «а следующей выплаты нет», которой может не быть:
 * вместо такого вывода — нейтральная строка с просьбой добавить выписку подлиннее. null — выписок достаточно.
 * Ответ: { days, short, noIncome }.
 */
export function statementsThin(state) {
  if (!isStatementsMode(state)) return null;
  const accs = state.accounts || [];
  if (!accs.length) return null;
  const first = accs.reduce((m, a) => (a.periodFrom < m ? a.periodFrom : m), accs[0].periodFrom);
  const last = accs.reduce((m, a) => (a.periodTo > m ? a.periodTo : m), accs[0].periodTo);
  const to = last < state.ctx.asOf ? last : state.ctx.asOf;
  const days = Math.max(1, diffDays(first, to) + 1);
  const noIncome = !activeRecurring(state).some((r) => r.amount > 0);
  const short = days < RULES.forecastMinDays;
  return short || noIncome ? { days, short, noIncome } : null;
}

/**
 * Вывод блока 1 с поправкой на «Мои выписки»: история выписок короче 8 недель или регулярных поступлений в ней нет —
 * нехватка «а следующей выплаты нет» была бы ложной. Тогда key 'thin' и thin — сколько дней в выписках и почему мало;
 * интерфейс показывает нейтральную строку и «Запросить выписку». В остальных случаях — как verdict().
 */
export function verdictFor(state, fc) {
  const v = verdict(fc);
  const thin = v.key === 'short_nopay' ? statementsThin(state) : null;
  return thin ? { ...v, state: 'thin', key: 'thin', thin } : v;
}

export function verdict(fc) {
  const pays = [];
  for (const d of fc.days) {
    const p = d.events.filter(isPayoutEv).sort((a, b) => b.amount - a.amount)[0];
    if (p) pays.push({ date: d.date, src: p.src });
  }
  const series = negativeSeries(fc);
  if (fc.opening < 0) {
    const s = series[0] && series[0].start === fc.from ? series[0] : null;
    const after = s ? s.after : fc.days[0] || null;
    const deficit = Math.round(-Math.min(fc.opening, s ? s.min.balance : 0));
    return { state: 'short', key: after ? 'now_negative' : 'short_nopay', date: fc.asOf, deficit, payday: after ? after.date : null, payout: after ? payoutOn(after) : null };
  }
  const p2 = pays[1] || null;
  const end = p2 ? addDays(p2.date, -1) : fc.to;
  const s = series.find((x) => x.start <= end);
  if (s) return { state: 'short', key: s.after ? 'short' : 'short_nopay', date: s.start, end: s.end, deficit: Math.round(-s.min.balance), payday: s.after ? s.after.date : null, payout: s.after ? payoutOn(s.after) : null };
  const p = p2 || pays[0];
  if (!p) return { state: 'ok', key: 'ok_days', days: fc.days.length };
  return { state: 'ok', key: 'ok', payday: p.date, payout: p.src };
}

// ---------------------------------------------------------------------
// v3: траты по категориям (4.1.4, 4.5) — модуль категорий app/src/categories.js, правила клиента — state.rules
// ---------------------------------------------------------------------
const opsMemo = new WeakMap();
/** Операции для «Трат» до «сегодня»: карта банка (демо) и выписки; source — 'bank' | 'statement', у выписки — mask. */
export function spendOps(state) {
  if (opsMemo.has(state)) return opsMemo.get(state);
  const out = [];
  if (bankMode(state)) for (const t of state.ctx.transactions) if (t.date <= state.ctx.asOf) out.push({ ...t, source: 'bank' });
  const accs = new Map((state.accounts || []).map((a) => [a.id, a]));
  for (const o of state.stOps || []) if (accs.has(o.accountId) && o.date <= state.ctx.asOf) out.push({ ...o, source: 'statement', mask: accs.get(o.accountId).mask });
  out.sort(byDate);
  opsMemo.set(state, out);
  return out;
}
/** Первая дата данных для «Трат»: раньше неё сравнивать не с чем (cat.compare.none). */
function dataFrom(state) {
  let d = bankMode(state) && state.ctx.transactions.length ? state.ctx.firstTxDate : null;
  for (const a of state.accounts || []) if (!d || a.periodFrom < d) d = a.periodFrom;
  return d;
}

/**
 * Откуда категория операции для листа операции и события category_changed (4.5.3, 7.2):
 * 'mcc', 'type', 'bank', 'text', 'default', 'rule' (правило «для всех») или 'user' (правка этой операции).
 * У операций выписки категорию модуль разбора определил по описанию: «данные банка» для них — это 'text' (или 'default').
 */
export function categoryInfo(op, rules) {
  const list = Array.isArray(rules) ? rules : [];
  const r = explainCategory(op, list);
  let source = r.source;
  if (source === 'rule') {
    for (let i = list.length - 1; i >= 0; i--) {
      if (explainCategory(op, [list[i]]).source === 'rule') { source = list[i].match && list[i].match.id != null ? 'user' : 'rule'; break; }
    }
  } else if (op.source === 'statement' && source === 'bank') source = r.id === 'other' ? 'default' : 'text';
  return { id: r.id, source };
}
const isSpendOp = (o) => !o.duplicateOf && !isOwnTransfer(o) && (o.amount < 0 || o.type === 'refund');

/**
 * Траты месяца (4.1.4, 4.5.1): текущий месяц — с 1-го по «сегодня» против тех же чисел прошлого месяца
 * (в коротком месяце — по последнее число), прошедший — целиком против предыдущего; первый месяц данных — без сравнения.
 * → { month, future, current, from, to, total, prevTotal, delta, compare: less|more|same|none, cats, refunds, otherDefault, count }
 */
export function spendView(state, month) {
  const asOf = state.ctx.asOf, cur = monthKey(asOf);
  if (month > cur) return { month, future: true, current: false, cats: [], total: 0, count: 0 };
  const rules = state.rules || [];
  const ops = spendOps(state);
  const isCur = month === cur;
  const { y, m } = monthParts(month);
  const from = ymd(y, m, 1), to = isCur ? asOf : ymd(y, m, daysInMonth(y, m));
  const pm = monthParts(shiftMonth(month, -1)), pdim = daysInMonth(pm.y, pm.m);
  const pFrom = ymd(pm.y, pm.m, 1), pTo = isCur ? ymd(pm.y, pm.m, Math.min(+asOf.slice(8, 10), pdim)) : ymd(pm.y, pm.m, pdim);
  const curOps = ops.filter((o) => o.date >= from && o.date <= to);
  const prevOps = ops.filter((o) => o.date >= pFrom && o.date <= pTo);
  const cats = spendingByCategory(curOps, rules);
  const prevCats = new Map(spendingByCategory(prevOps, rules).map((c) => [c.id, c.amount]));
  const total = Math.round(cats.reduce((s, c) => s + c.amount, 0) * 100) / 100;
  const prevTotal = Math.round([...prevCats.values()].reduce((s, v) => s + v, 0) * 100) / 100;
  const df = dataFrom(state);
  const comparable = !!df && df <= pFrom && prevTotal > 0;
  const delta = total - prevTotal;
  const compare = !comparable ? 'none' : Math.abs(delta) < RULES.sameShare * prevTotal ? 'same' : delta < 0 ? 'less' : 'more';
  const list = cats.map((c) => {
    const p = prevCats.get(c.id) || 0;
    const pct = comparable && p > 0 ? Math.round(((c.amount - p) / p) * 100) : null;
    return { ...c, prev: p, deltaPct: pct != null && Math.abs(pct) >= RULES.catDeltaMin ? pct : null };
  });
  const spending = curOps.filter(isSpendOp);
  const otherDefault = spending.filter((o) => o.amount < 0 && categoryInfo(o, rules).source === 'default').length;
  return {
    month, future: false, current: isCur, from, to, prevFrom: pFrom, prevTo: pTo, total, prevTotal, delta, compare,
    cats: list, refunds: refundsTotal(curOps, rules), otherDefault, count: spending.filter((o) => o.amount < 0).length,
  };
}

/** Операции категории за месяц (лист категории, 4.5.3): траты и возвраты, новые сверху. id — код категории или 'default'. */
export function categoryOps(state, month, catId) {
  const v = spendView(state, month);
  if (v.future) return [];
  const rules = state.rules || [];
  return spendOps(state).filter((o) => o.date >= v.from && o.date <= v.to && isSpendOp(o) && (catId === 'default' ? o.amount < 0 && categoryInfo(o, rules).source === 'default' : categorize(o, rules) === catId))
    .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
}

const GENERIC_NAMES = new Set(Object.values(LABELS).map(foldForMatch));
/**
 * Подписи предпринимателей и самозанятых — общие: имя человека в подпись не попадает (правила маскирования, раздел 6),
 * поэтому «ИП» у разных людей одна и та же. Правило «для всех» у такой подписи — только вместе с MCC: «ИП» + 5814 —
 * кафе, «ИП» + 5411 — продукты; без MCC правится одна операция.
 */
const SHARED_LABEL = /^(?:ип|индивидуальн\S* предпринимател\S*|самозанят\S*)(?: |$)/;
export const sharedLabel = (op) => SHARED_LABEL.test(foldForMatch(op && op.counterparty));
const mccOf = (op) => (op && op.mcc != null && op.mcc !== '' && Number.isFinite(Number(op.mcc)) ? Number(op.mcc) : null);
/** Условие правила «для всех»: контрагент, у общей подписи — контрагент и MCC. */
export function ruleMatchFor(op) {
  return sharedLabel(op) ? { counterparty: op.counterparty, mcc: mccOf(op) } : { counterparty: op.counterparty };
}
/** Попадает ли операция o под правило «для всех», заведённое на операции op (тот же ключ, что у ruleMatchFor). */
export function ruleCovers(op, o) {
  if (foldForMatch(o && o.counterparty) !== foldForMatch(op && op.counterparty)) return false;
  return !sharedLabel(op) || (mccOf(op) != null && mccOf(o) === mccOf(op));
}
/** Можно ли запомнить правило «для всех операций» (4.5.3): не для переводов людям, своих счетов, наличных и операций без названия. */
export function ruleAllowed(op) {
  if (!op || !op.counterparty || op.type === 'transfer' || op.type === 'cash' || isOwnTransfer(op)) return false;
  if (sharedLabel(op)) return mccOf(op) != null;
  return !GENERIC_NAMES.has(foldForMatch(op.counterparty));
}
/** Сколько трат перенесёт правило «для всех» (кнопка «Перенести N операций…»): тот же контрагент, у общей подписи — и MCC. */
export function ruleScope(state, op) {
  return spendOps(state).filter((o) => ruleCovers(op, o) && isSpendOp(o)).length;
}
/** Ключ правила для замены прежнего с тем же условием: id операции или контрагент (у общей подписи — с MCC). */
export function ruleKey(r) {
  const m = (r && r.match) || {};
  if (m.id != null) return `id:${m.id}`;
  return `cp:${foldForMatch(m.counterparty)}${m.mcc != null ? `|mcc:${Number(m.mcc)}` : ''}`;
}
/** Правка категории (4.5.3, Д-15): «для всех» — { match: { counterparty } } (у общей подписи — и mcc), одна операция — { match: { id } }. */
export function withCategoryRule(state, op, category, scope) {
  const all = scope === 'all';
  const match = all ? ruleMatchFor(op) : { id: op.id };
  const key = ruleKey({ match });
  const same = (r) => r && r.match && typeof r.match === 'object' && ruleKey(r) === key;
  // откуда операция, на которой сделана правка: правки по выписке удаляются вместе с ней
  const rule = op.accountId ? { match, category, source: 'statement', accountId: op.accountId } : { match, category, source: 'bank' };
  return { ...state, rules: [...(state.rules || []).filter((r) => !same(r)), rule] };
}

// ---------------------------------------------------------------------
// v3: регулярные операции (4.5.4) и лист «Проверьте платежи» (4.5.5)
// ---------------------------------------------------------------------
/** Регулярные операции: поступления и платежи банка и выписок; скрытые — отдельно. */
export function regularView(state) {
  const incomes = [], payments = [], hidden = [];
  const ctx = state.ctx;
  if (bankMode(state)) {
    const s = settingsOf(state);
    const next = payouts(ctx, addDays(ctx.asOf, 1), addDays(ctx.asOf, 62), s);
    for (const kind of ['advance', 'salary']) {
      const p = next.find((x) => x.kind === kind);
      if (p) incomes.push({ id: kind, source: 'bank', kind, day: kind === 'advance' ? s.advanceDay : s.salaryDay, amount: p.amount, status: 'confirmed' });
    }
    for (const r of ctx.recurring) {
      const st = state.recurringStatus[r.id];
      const row = { id: r.id, source: 'bank', kind: 'bill', day: r.day, amount: -r.amount, status: st, confidence: r.confidence, period: r.interval === 'semiannual' ? 'semi' : 'month' };
      (st === 'hidden' ? hidden : payments).push(row);
    }
  }
  const accs = new Map((state.accounts || []).map((a) => [a.id, a]));
  for (const r of state.stRec || []) {
    if (r.on === false || !accs.has(r.accountId)) continue;
    const row = { id: r.id, source: 'statement', kind: r.kind, title: r.name || r.title, day: r.dayOfMonth, period: r.period, amount: r.amount, status: r.status, confidence: r.confidence, mask: accs.get(r.accountId).mask };
    if (r.status === 'hidden') hidden.push(row); else (r.amount > 0 ? incomes : payments).push(row);
  }
  payments.sort((a, b) => (a.day || 0) - (b.day || 0));
  return { incomes, payments, hidden };
}
/** Найденные регулярные платежи, которые клиент ещё не подтвердил и не скрыл (банк и выписки, 4.1.2). */
export function foundList(state) {
  const out = [];
  if (bankMode(state)) for (const r of state.ctx.recurring) if (state.recurringStatus[r.id] === 'found') out.push({ source: 'bank', id: r.id, rec: r });
  const accs = new Map((state.accounts || []).map((a) => [a.id, a]));
  for (const r of activeRecurring(state)) if (r.status === 'found' && accs.has(r.accountId)) out.push({ source: 'statement', id: r.id, rec: r, mask: accs.get(r.accountId).mask });
  return out;
}
/** Подтвердить или скрыть регулярный платёж: банка — recurringStatus, выписки — status в stRec. */
export function setRecurringStatus(state, source, id, status) {
  if (source === 'statement') return { ...state, stRec: (state.stRec || []).map((r) => (r.id === id ? { ...r, status } : r)) };
  return { ...state, recurringStatus: { ...state.recurringStatus, [id]: status } };
}

// ---------------------------------------------------------------------
// v3: добавление и удаление выписок (4.7.5–4.7.9, 4.8)
// ---------------------------------------------------------------------
/** Идентификатор счёта выписки — буквенный код маски (в журнал и интерфейс цифры счёта не попадают). */
export function statementAccountId(statement) {
  const s = statement || {};
  return `st-${codeOf(s.accountMask || `${s.periodFrom}|${s.periodTo}|${s.layout}`)}`;
}
/** Идентификатор регулярной операции выписки в календаре (один и тот же при повторном импорте того же счёта). */
export const recurringIdFor = (accountId, candidate) => `${candidate.id}-${accountId.slice(3)}`;
const opKey = (o) => `${o.date}|${Math.round(o.amount * 100)}|${foldForMatch(o.counterparty)}`;

/**
 * План добавления результата разбора (4.7.9): какие операции новые. Повторный импорт того же счёта добавляет только
 * новые операции; повторы операций банка (duplicateOf) хранятся с отметкой, но в траты и поступления не входят.
 * → { accountId, fresh, idMap, repeated, total, added, dup, already, newOnly }
 */
export function planImport(state, result) {
  const accountId = statementAccountId(result && result.statement);
  const have = new Map();
  for (const o of state.stOps || []) {
    if (o.accountId !== accountId) continue;
    const k = opKey(o);
    if (!have.has(k)) have.set(k, []);
    have.get(k).push(o.id);
  }
  const fresh = [], idMap = {};
  let repeated = 0;
  for (const o of (result && result.operations) || []) {
    const ids = have.get(opKey(o));
    if (ids && ids.length) { idMap[o.id] = ids.shift(); repeated++; continue; }
    idMap[o.id] = o.id;
    fresh.push(o);
  }
  const added = fresh.filter((o) => !o.duplicateOf).length;
  const total = ((result && result.operations) || []).length;
  return { accountId, fresh, idMap, repeated, total, added, dup: total - repeated - added, already: added === 0, newOnly: repeated > 0 && added > 0 };
}

/**
 * Добавить разобранную выписку: счёт, новые операции и регулярные кандидаты (4.7.7). opts.on — { id: true/false }
 * (переключатели «Новое в календаре»; по умолчанию — уверенность от 0,65, Д-14), opts.imported — дата импорта.
 * В состояние попадают только поля результата разбора без персональных данных.
 */
export function addStatement(state, result, opts = {}) {
  const plan = opts.plan || planImport(state, result);
  const st = (result && result.statement) || {};
  const id = plan.accountId;
  const prev = (state.accounts || []).find((a) => a.id === id) || null;
  const later = !prev || (st.periodTo || '') >= prev.periodTo;
  const ops = plan.fresh.map((o) => ({
    id: o.id, accountId: id, date: o.date, amount: o.amount, type: o.type, category: o.category, mcc: o.mcc ?? null,
    counterparty: o.counterparty, confidence: o.confidence, ...(o.ownTransfer ? { ownTransfer: true } : {}), ...(o.duplicateOf ? { duplicateOf: o.duplicateOf } : {}),
  }));
  let closing = st.closingBalance ?? null;
  if (prev && !later) closing = prev.closing;
  else if (prev && closing == null && prev.closing != null) closing = Math.round((prev.closing + ops.filter((o) => o.date > prev.periodTo).reduce((s, o) => s + o.amount, 0)) * 100) / 100;
  const stOps = [...(state.stOps || []), ...ops].sort(byDate);
  const red = (result && result.redaction) || {};
  const ch = (result && result.checks) || {};
  const acc = {
    id, mask: st.accountMask || (prev && prev.mask) || null,
    periodFrom: prev && prev.periodFrom < st.periodFrom ? prev.periodFrom : st.periodFrom,
    periodTo: prev && prev.periodTo > st.periodTo ? prev.periodTo : st.periodTo,
    closing, layout: st.layout || null, imported: opts.imported || state.ctx.asOf, imports: (prev ? prev.imports || 1 : 0) + 1,
    removed: (red.removed || []).map((r) => ({ type: r.type, count: r.count })), removedTotal: red.total || 0,
    checks: { rowsParsed: ch.rowsParsed || 0, rowsSkipped: ch.rowsSkipped || 0, totalsMatch: ch.totalsMatch ?? null, balanceChain: ch.balanceChain ?? null, duplicates: ch.duplicates || 0 },
    ops: stOps.filter((o) => o.accountId === id).length,
  };
  const recs = [...(state.stRec || [])];
  for (const c of (result && result.recurring) || []) {
    const rid = recurringIdFor(id, c);
    const forced = opts.on && Object.prototype.hasOwnProperty.call(opts.on, rid) ? !!opts.on[rid] : null;
    const opIds = (c.operationIds || []).map((x) => plan.idMap[x] || x);
    const fields = {
      id: rid, accountId: id, kind: c.kind, direction: c.direction, title: c.title, category: c.category, type: c.type,
      amount: c.amount, amountMin: c.amountMin, amountMax: c.amountMax, period: c.period, dayOfMonth: c.dayOfMonth,
      occurrences: c.occurrences, dates: c.dates, firstDate: c.firstDate, lastDate: c.lastDate, nextDate: c.nextDate, confidence: c.confidence,
    };
    const i = recs.findIndex((r) => r.id === rid);
    if (i >= 0) {
      const old = recs[i];
      recs[i] = { ...old, ...(c.lastDate >= old.lastDate ? fields : {}), operationIds: [...new Set([...(old.operationIds || []), ...opIds])], on: forced != null ? forced : old.on };
    } else recs.push({ ...fields, operationIds: opIds, on: forced != null ? forced : c.confidence >= RULES.recurringOn, status: 'found' });
  }
  return { ...state, accounts: [...(state.accounts || []).filter((a) => a.id !== id), acc], stOps, stRec: recs };
}

/** Удалить одну выписку (счёт): операции, регулярные события из неё и перенос её платежей (4.8). */
export function removeStatement(state, accountId) {
  const recIds = new Set((state.stRec || []).filter((r) => r.accountId === accountId).map((r) => r.id));
  const opIds = new Set((state.stOps || []).filter((o) => o.accountId === accountId).map((o) => o.id));
  // правки категорий по этой выписке: на её операциях и правила по магазину, созданные на них; правки по данным банка остаются
  const ownRule = (r) => !!r && (r.accountId === accountId || (r.match && r.match.id != null && opIds.has(r.match.id)));
  return {
    ...state,
    rules: (state.rules || []).filter((r) => !ownRule(r)),
    accounts: (state.accounts || []).filter((a) => a.id !== accountId),
    stOps: (state.stOps || []).filter((o) => o.accountId !== accountId),
    stRec: (state.stRec || []).filter((r) => r.accountId !== accountId),
    products: (state.products || []).filter((p) => !(p.recurringId && recIds.has(p.recurringId))),
  };
}
/** Удалить все выписки. */
export const removeAllStatements = (state) => (state.accounts || []).reduce((s, a) => removeStatement(s, a.id), state);
/**
 * Остались ли выписки клиента — не примеры (sample) — хотя бы в одном из состояний (демо и «Мои выписки»).
 * Нет — согласие на разбор выписок отзывается вместе с последней выпиской: оно действует, пока выписки есть
 * (import.consent.legal; data-protection.md, §3, запись fc.consents).
 */
export const hasOwnStatements = (...states) => states.some((st) => ((st && st.accounts) || []).some((a) => a && !a.sample));

// ---------------------------------------------------------------------
// v3: записи на устройстве (docs/analytics/data-protection.md, §3) — только в режиме «Мои выписки»
// ---------------------------------------------------------------------
/** Ключи localStorage. Все начинаются с «fc»: «Удалить всё» удаляет их одним проходом. */
export const STORE_KEYS = Object.freeze({
  settings: 'fc.settings', theme: 'fc-theme', consents: 'fc.consents', statements: 'fc.statements',
  operations: 'fc.operations', rules: 'fc.rules', recurring: 'fc.recurring',
});
const pick = (o, keys) => { const out = {}; for (const k of keys) if (o[k] !== undefined) out[k] = o[k]; return out; };
const ACC_FIELDS = ['id', 'mask', 'periodFrom', 'periodTo', 'closing', 'layout', 'imported', 'imports', 'removed', 'removedTotal', 'checks', 'ops'];
const OP_FIELDS = ['id', 'accountId', 'date', 'amount', 'type', 'category', 'mcc', 'counterparty', 'confidence', 'ownTransfer', 'duplicateOf'];
const REC_FIELDS = ['id', 'accountId', 'kind', 'direction', 'title', 'category', 'type', 'amount', 'amountMin', 'amountMax', 'period', 'dayOfMonth',
  'occurrences', 'dates', 'firstDate', 'lastDate', 'nextDate', 'confidence', 'operationIds', 'on', 'status', 'name'];
/** Правка категории для хранилища: условие, категория, источник операции и выписка, если правка сделана на её операции. */
function ruleRecord(r) {
  const out = { match: r.match, category: r.category };
  if (r.source === 'statement' || r.source === 'bank') out.source = r.source;
  if (typeof r.accountId === 'string') out.accountId = r.accountId;
  return out;
}
/** Записи режима «Мои выписки» для хранилища: { ключ: значение } — только поля белого списка, без файла и шапки выписки. */
export function storedRecords(state) {
  return {
    [STORE_KEYS.statements]: (state.accounts || []).map((a) => pick(a, ACC_FIELDS)),
    [STORE_KEYS.operations]: (state.stOps || []).map((o) => pick(o, OP_FIELDS)),
    [STORE_KEYS.recurring]: (state.stRec || []).map((r) => pick(r, REC_FIELDS)),
    [STORE_KEYS.rules]: (state.rules || []).map(ruleRecord),
  };
}
/**
 * Восстановить «Мои выписки» из хранилища: операции старше 13 месяцев от «сегодня» удаляются (§3);
 * счёт без операций и его регулярные события — тоже. Неверные записи пропускаются.
 */
export function restoreRecords(state, data, today) {
  const arr = (k) => (Array.isArray(data && data[k]) ? data[k] : []);
  const limit = addMonths(today, -13);
  const okDate = (d) => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d);
  const stOps = arr(STORE_KEYS.operations).filter((o) => o && okDate(o.date) && o.date >= limit && typeof o.amount === 'number' && typeof o.accountId === 'string').map((o) => pick(o, OP_FIELDS)).sort(byDate);
  const withOps = new Set(stOps.map((o) => o.accountId));
  const accounts = arr(STORE_KEYS.statements).filter((a) => a && withOps.has(a.id) && okDate(a.periodFrom) && okDate(a.periodTo)).map((a) => {
    const own = stOps.filter((o) => o.accountId === a.id);
    return { ...pick(a, ACC_FIELDS), periodFrom: a.periodFrom < own[0].date ? own[0].date : a.periodFrom, ops: own.length };
  });
  const ids = new Set(accounts.map((a) => a.id));
  const stRec = arr(STORE_KEYS.recurring).filter((r) => r && ids.has(r.accountId) && okDate(r.lastDate)).map((r) => pick(r, REC_FIELDS));
  // правка по выписке, которой больше нет на устройстве, не восстанавливается
  const rules = arr(STORE_KEYS.rules).filter((r) => r && r.match != null && typeof r.category === 'string' && (typeof r.accountId !== 'string' || ids.has(r.accountId))).map(ruleRecord);
  return { ...state, accounts, stOps: stOps.filter((o) => ids.has(o.accountId)), stRec, rules };
}

// ---------------------------------------------------------------------
// v3: параметры журнала событий без данных выписки (docs/analytics/metrics.md, п. 5.1–5.3, B-M17)
// ---------------------------------------------------------------------
/** Корзина размера файла: lt100 — до 100 КБ, 100_500, 500_2000, ge2000 — больше 2 000 КБ; размер неизвестен — null. */
export function sizeBand(bytes) {
  const kb = Number(bytes) / 1024;
  if (!(kb > 0)) return null;
  return kb <= 100 ? 'lt100' : kb <= 500 ? '100_500' : kb <= 2000 ? '500_2000' : 'ge2000';
}
const JOURNAL_SUMS = new Set(['amount', 'deficit', 'min_balance', 'cost_rub']);
const ANY_DATE = /\d{4}-\d{2}-\d{2}/;
const ALL_DATES = /\d{4}-\d{2}-\d{2}/g;
const ONE_DATE = /^\d{4}-\d{2}-\d{2}$/;
/**
 * Параметры события, когда в данных есть выписка другого банка. how: 'statements' — режим «Мои выписки»: суммы — null;
 * 'bank_statement' — демо-клиент с выпиской в прогнозе: суммы — корзиной band(|сумма|), а ноль остаётся числом 0 —
 * у бесплатных вариантов, а у кредита проверка «аккуратно» видит неназванную стоимость (metrics.md, п. 5.3, 5.6);
 * в обоих случаях дата — null, дата внутри кода (offer_id, group) — «d». how = null — данные только банка, параметры как есть.
 */
export function scrubParams(params, how, band = () => null) {
  if (!how) return params;
  const out = {};
  for (const [k, v] of Object.entries(params || {})) {
    if (JOURNAL_SUMS.has(k) && typeof v === 'number') out[k] = how !== 'bank_statement' ? null : v === 0 ? 0 : band(Math.abs(v));
    else if (typeof v === 'string' && ANY_DATE.test(v)) out[k] = ONE_DATE.test(v) ? null : v.replace(ALL_DATES, 'd');
    else out[k] = v;
  }
  return out;
}
const CODE_ONLY = /^[a-z][a-z0-9_]{0,31}$/;
/**
 * Регулярный платёж в журнале (recurring_confirm, recurring_hide): из данных банка — его идентификатор; из выписки —
 * порядковый код сеанса r1, r2… (codes — Map сеанса: один код на платёж, из данных выписки не вычисляется), код
 * категории и вид операции. Тексты, суммы и производные от них идентификаторы в журнал не попадают.
 */
export function recurringEventParams(rec, source, codes) {
  const r = rec || {};
  if (source !== 'statement') return { id: r.id != null ? r.id : null, source: 'bank' };
  const key = r.id != null ? String(r.id) : '';
  if (!codes.has(key)) codes.set(key, `r${codes.size + 1}`);
  const code = (x) => (typeof x === 'string' && CODE_ONLY.test(x) ? x : null);
  return { id: codes.get(key), source: 'statement', category: code(r.category), kind: code(r.kind) };
}

// ---------------------------------------------------------------------
// v3: проверка журнала событий на персональные данные (метрика H9, docs/analytics/metrics.md, п. 5.6)
// ---------------------------------------------------------------------
const EVENT_CODE = /^[a-z0-9_:.,\-]{0,64}$/;
/** Только коды, числа меньше миллиарда, даты и флаги; без 10+ цифр подряд. Ожидается пустой массив [[событие, параметр]]. */
export function auditEvents(events) {
  const problems = [];
  for (const e of events || []) {
    for (const [key, value] of Object.entries(e)) {
      if (key === 'ts') continue;
      for (const v of [].concat(value)) {
        const ok = v == null || typeof v === 'boolean'
          || (typeof v === 'number' && Number.isFinite(v) && Math.abs(v) < 1e9)
          || (typeof v === 'string' && EVENT_CODE.test(v) && !/\d(?:[-.:,_]?\d){9,}/.test(v));
        if (!ok) problems.push([e.name, key]);
      }
    }
  }
  return problems;
}
