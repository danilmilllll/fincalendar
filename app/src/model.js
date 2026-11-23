import { spendingByCategory, refundsTotal, categorize, explainCategory, isOwnTransfer, foldForMatch } from './categories.js';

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
  sameShare: 0.01,          // «столько же», если траты отличаются меньше чем на 1 % (3.17, условно)
  catDeltaMin: 10,          // чип изменения категории — от 10 % (условно)
});

/** Условные параметры партнёрских офферов (A-10, C-7). */
export const PARTNER = Object.freeze({ insurancePrice: 1500, travelPct: 5, busyPct: 3 });

/** Платежи, которые клиент подтвердил раньше (§3): аренда и ЖКУ. */
export const PRECONFIRMED = Object.freeze(['rent', 'utilities']);

/** Порядок вариантов внутри группы (9.6). */
export const TYPE_ORDER = Object.freeze(['limit', 'move', 'savings_reduce', 'cut', 'savings_cancel',
  'installment', 'savings', 'insurance', 'travel_cashback', 'fx', 'income_savings', 'busy_cashback']);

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
/** Готовит календарь из data/production-calendar-2026.json. */
export function makeCalendar(json) {
  return { year: json.year, holidays: new Set(json.holidays_on_weekdays || []), months: json.months || [], source: json.source || '' };
}
export const isHoliday = (date, cal) => cal.holidays.has(date);
/** Нерабочий день: суббота, воскресенье или праздник из списка (для дат вне года календаря — только выходные). */
export const isOffDay = (date, cal) => weekday(date) >= 5 || cal.holidays.has(date);
export const inCalendar = (month, cal) => +month.slice(0, 4) === cal.year;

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
// Регулярные платежи — распознаются по операциям (§3), без ИИ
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
 * ctx: {future, balance, payout, payment, off, manual}. Без ctx — только характер трат по истории.
 */
export function dayCharacter(history, date, ctx = {}) {
  const spend = history && !ctx.manual ? spendCharacter(history, date) : null;
  let key = 'normal';
  if (ctx.future && ctx.balance != null && ctx.balance < 0) key = 'short';
  else if (ctx.payout) key = 'payout';
  else if (ctx.payment) key = 'payment';
  else if (spend && spend.key !== 'normal') key = spend.key;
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
    balance: main.balance, saveAccount: { id: save.id, balance: save.balance, rate: save.rate || 0 },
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
  return { ctx, mode: ctx.statementsMode ? 'statements' : 'api', settings: {}, recurringStatus, manual: [], products: [], status: {}, creditPause: null, accounts: [], stOps: [], stRec: [], rules: [], ...extra };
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
      if (inst) ev.push({ id: `inst_pay:${b.date}`, date: b.date, amount: 0, info: b.amount, src: 'inst_pay', dir: 'info', billId: b.id, productId: inst.id });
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
  const opening = stMode ? (userBalance != null ? userBalance : accSum) : s.balance + accSum;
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
  return {
    from, to, asOf: ctx.asOf, opening: Math.round(opening * 100) / 100, days, index, min, firstNegative,
    // v3: карта отдельно от счетов из выписок (блок 1), остаток неизвестен («Указать остаток»), оценка до «сегодня» («≈»)
    card: stMode ? null : s.balance, accounts, noBalance: stMode && userBalance == null && (noBalance || !accounts.length),
    estimated: userBalance == null && estimated, basis: basisOf(state),
  };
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
/** Платёж закрыт рассрочкой или копилкой, в которой к дате платежа набирается вся сумма. */
const billCovered = (prods, b) => prods.some((p) => p.billId === b.id && p.date === b.date &&
  (p.type === 'installment' || (p.type === 'savings' && p.per * p.dates.length >= b.amount)));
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
    needs.push({
      id: `big_payment:${b.date}`, trigger: 'big_payment', date: b.date, bill: b, cause: 'spending',
      deficit: s ? Math.round(-s.min.balance) : 0, min: s ? s.min : { date: b.date, balance: balanceOn(fc, b.date) },
      start: s ? s.start : b.date, end: s ? s.end : b.date, payday: next ? next.date : null, payout: next ? next.kind : null,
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
/** Условия рассрочки: платёж до рубля, всего = платёж × срок, переплата; первый платёж — через месяц (C-5). */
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
 * другого банка: выписка может только уменьшить или убрать лимит (5.2, И-4). Лимит есть, только если нехватку
 * в эти дни видит и прогноз банка, а серия заканчивается выплатой нашего банка; сумма — меньшая из двух нехваток.
 */
function limitOption(state, need, aux = {}) {
  const cl = state.ctx.preapproved.credit_limit;
  if (!cl || !need.payday) return null;
  const days = diffDays(need.date, need.payday);
  // лимит — на минус от трат и платежей; взносы в копилку в его сумму не входят (9.4.3, C-39)
  const want0 = ceilTo(need.spendDeficit ?? need.deficit, RULES.limitStep);
  let want = want0;
  let importOn = false;
  if (aux.bank) {
    if (!PAYOUT_SRC.has(need.payout)) return null;
    const bs = aux.bank.series.find((x) => x.start <= need.end && x.end >= need.start);
    if (!bs) return null;
    want = ceilTo(Math.min(need.spendDeficit ?? need.deficit, Math.round(-bs.min.balance)), RULES.limitStep);
    importOn = true;
  }
  const limit = Math.min(want, cl.amount);
  const cost = limitCost(limit, cl.rate_apr, days);
  const partial = limit < need.deficit;
  // partialWhy: 'cap' — больше банк не предлагает (preapproved или правило И-4), 'savings' — остаток минуса создают взносы в копилку
  const partialWhy = !partial ? null : limit < want0 ? 'cap' : 'savings';
  const p = base(need, 'limit', 'credit', { payday: need.payday, payout: need.payout, days, limit, amount: limit, cost, cost_rub: cost, rate: cl.rate_apr, deficit: need.deficit, partial, partialWhy, importOn, basis: importOn ? 'bank_statement' : 'bank' });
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
  }
  need.noSave = !savings;
  const inst = ctx.preapproved.installment;
  const rate = ctx.preapproved.credit_limit ? ctx.preapproved.credit_limit.rate_apr : 0;
  // рассрочка — только на сумму до max_amount и только рядом с копилкой (бесплатная альтернатива)
  if (inst && savings && b.amount <= inst.max_amount && rate > 0 && bankOffersAllowed(state)) {
    const options = [...inst.months].sort((x, y) => x - y);
    const months = options.includes(6) ? 6 : options[Math.floor(options.length / 2)];
    const terms = Object.fromEntries(options.map((n) => [n, installmentTerms(b.amount, rate, n, b.date)]));
    const p = base(need, 'installment', 'credit', { billId: b.id, amount: b.amount, rate, options, months, terms, ...terms[months], cost_rub: terms[months].overpay, short: need.deficit > 0 });
    const fc2 = forecast(withProduct(state, p));
    out.push({ ...p, minBefore: balanceOn(fc, b.date), minAfter: balanceOn(fc2, b.date) });
  }
  if (savings) out.push(savings);
  return out;
}

/** События дохода из планов (отпускные): партнёрские офферы и «отложить», без кредита (9.4.4). */
function incomeGroups(state, fc) {
  if (!isApi(state)) return [];
  const { ctx } = state;
  return ctx.planned.incomes.filter((inc) => inc.date > ctx.asOf && inc.date <= ctx.horizonEnd).map((inc) => {
    const group = `income:${inc.date}`;
    const mk = (type, kind, extra) => ({ id: `${type}:${inc.date}`, type, kind, trigger: 'income', group, groupDate: inc.date, date: inc.date, cost_rub: 0, income: inc.amount, vacFrom: inc.from, vacTo: inc.to, ...extra });
    const list = [];
    const tripDays = diffDays(inc.from, inc.to) + 1;
    // партнёры — только с согласием на предложения банка (И-1, И-5); «отложить из отпускных» — бесплатная подсказка (И-2)
    if (bankOffersAllowed(state)) {
      list.push(mk('insurance', 'partner', { price: PARTNER.insurancePrice, amount: PARTNER.insurancePrice, tripDays }));
      if (ctx.travel) list.push(mk('travel_cashback', 'partner', { pct: PARTNER.travelPct, travelSpent: ctx.travel.spent, travelMonth: ctx.travel.month, cashback: Math.round((ctx.travel.spent * PARTNER.travelPct) / 100), amount: 0 }));
      list.push(mk('fx', 'partner', { remindDate: inc.date, amount: 0 }));
    }
    const next = nextPayoutAfter(fc, inc.date);
    const until = next ? addDays(next.date, -1) : ctx.horizonEnd;
    const m = minBetween(fc, inc.date, until);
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
  const needs = findNeeds(state, fc);
  const groups = [];
  // прогноз только по данным банка — для правила «выписка только уменьшает лимит» (И-4)
  let aux = {};
  if (bankOffersAllowed(state) && (state.accounts || []).length) {
    const fb = forecast(bankOnly(state));
    aux = { bank: { fc: fb, series: negativeSeries(fb) } };
  }
  if (isApi(state)) {
    for (const need of needs) {
      const list = need.trigger === 'big_payment' ? bigOffers(state, fc, need) : need.cause === 'savings' ? savingsGapOffers(state, fc, need) : gapOffers(state, fc, need, aux);
      const credit = list.find((o) => o.kind === 'credit');
      need.creditOfferId = credit ? credit.id : null;
      groups.push({ id: need.id, trigger: need.trigger, date: need.date, need, offers: list });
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
  // рассрочка и копилка на один платёж взаимоисключают друг друга: новая заменяет прежнюю (C-34)
  if (p.type === 'installment' || p.type === 'savings') {
    for (const x of state.products || []) {
      if (x.id !== p.id && x.billId === p.billId && x.date === p.date && (x.type === 'installment' || x.type === 'savings')) st = cancelOffer(st, x.id);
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
  const cands = entries.filter((e) => e.need && e.need.creditOfferId && !e.products.some((p) => p.kind === 'credit'));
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
    const variants = list.filter((v) => v.status !== 'accepted' && (v.kind !== 'credit' || e.id === slot) && (v.kind === 'credit' || v.status === 'new'));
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
/** Параметры события offer_shown (9.13) — одни и те же в интерфейсе и в тестах. */
export function shownPayload(offer, screen) {
  return { offer_id: offer.id, kind: offer.kind, trigger: offer.trigger, screen, group: offer.group, cost_rub: offer.kind === 'credit' ? offer.cost_rub : 0, amount: offer.amount || 0 };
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
    let consent = false;
    for (const e of events) {
      if (e.name === 'consent_changed' && e.consent === 'offers') consent = e.value === true;
      if (e.name === 'data_deleted' && e.what === 'all') consent = false;
      if (e.name === 'offer_shown' && (e.kind === 'credit' || e.kind === 'partner') && !consent) problems.push([e.offer_id, 'предложение банка без согласия']);
    }
  }
  const shown = events.filter((e) => e.name === 'offer_shown');
  for (const c of shown.filter((e) => e.kind === 'credit')) {
    if (!['gap', 'big_payment'].includes(c.trigger)) problems.push([c.offer_id, 'кредит без нехватки или крупного платежа']);
    const hasFreeAlt = shown.some((a) => a.trigger === c.trigger && (a.kind === 'advice' || a.kind === 'savings') && (!c.group || a.group === c.group));
    if (!hasFreeAlt) problems.push([c.offer_id, 'нет бесплатной альтернативы рядом']);
    if ('cost_rub' in c && !(c.cost_rub > 0)) problems.push([c.offer_id, 'стоимость в рублях не названа']);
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
  for (const d of fc.days) if (monthKey(d.date) === month) out.push(...d.events);
  return out.sort(byDate);
}

/** Признаки дня для сетки: события, прогноз, характер (с приоритетом подписи). */
export function dayInfo(state, date, fc, events) {
  const { ctx } = state;
  const future = date > ctx.asOf;
  const balance = future ? balanceOn(fc, date) : date === ctx.asOf ? fc.opening : null;
  const evs = events.filter((e) => e.date === date);
  // регулярное поступление из выписки (подработка) — тоже «доход» в сетке (4.7.7)
  const stIn = (e) => (e.src === 'st_rec' || e.src === 'st_hist') && e.amount > 0 && !!e.recurringId;
  const payout = evs.find((e) => isPayoutEv(e) || stIn(e)) || null;
  // «платёж» — обязательный платёж ≥ 5 000 ₽: регулярный, из планов, из выписки или добавленный вручную (не продукты и не разовые покупки)
  const payment = evs.find((e) => e.dir === 'out' && -e.amount >= RULES.paymentChar &&
    (e.src === 'planned' || e.src === 'manual' || e.src === 'st_rec' || (e.src === 'st_hist' && e.recurringId) || (e.src === 'recurring' && (!e.category || OBLIGATORY.has(e.category))))) || null;
  const off = isOffDay(date, ctx.cal);
  const history = bankMode(state) ? ctx.history : isStatementsMode(state) ? statementHistory(state) : null;
  const char = dayCharacter(history, date, { future, balance, payout, payment, off, manual: !history });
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
