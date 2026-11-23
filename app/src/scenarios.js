// =====================================================================
// Финкалендарь — сценарии «что будет, если…» на данных клиента (чистые функции: без DOM и глобального состояния).
//   · день выплаты: сколько нужно до следующей выплаты и сколько можно отложить на накопительный счёт;
//   · «Планирую покупку»: свои деньги или перенести покупку, копить к дате, рассрочка, кредитная карта —
//     и как каждый вариант меняет свободный остаток в следующие месяцы;
//   · частота показа и отказы клиента; параметры событий для метрик — коды и корзины, без точных сумм и дат.
// Сценарий — расчёт на данных самого клиента, а не совет и не реклама: не меньше двух вариантов, один из них —
// «Оставить как есть»; ничего не выбрано заранее; сумму и решение выбирает клиент; продукт банка — один из
// равных вариантов, переход — на страницу продукта с полными условиями. Все проверки — на прогнозе остатка
// по дням из app/src/model.js. Типы входа и выхода, пороги и допущения — docs/tech/scenarios.md; правовая
// рамка — docs/security/scenarios-compliance.md; тесты — app/test/scenarios.test.mjs.
// =====================================================================
import { RULES, addDays, diffDays, addMonths, monthKey, shiftMonth, daysInMonth, forecast, payouts, settingsOf, installmentTerms } from './model.js';

/**
 * Пороги сценариев. Источник или пометка «условно» — docs/tech/scenarios.md, раздел 8.
 * Банк может передать свои значения во входе сценария: input.rules (частичный объект поверх этих).
 */
export const SCENARIO_RULES = Object.freeze({
  // день выплаты
  payoutWindowDays: 2,   // карточка — в день выплаты и ещё два дня после, потом исчезает
  bufferMin: 3000,       // запас на карте — не меньше 3 000 ₽,
  bufferShare: 0.1,      // … не меньше 10 % обычных трат за тот же срок
  bufferQuantile: 0.9,   // … и не меньше, чем траты за такой же срок бывали выше прогноза (90-й перцентиль истории)
  saveStep: 1000,        // шаг суммы «можно отложить» и ползунка (как у «Отложить из отпускных»)
  minSaveAmount: 3000,   // можно отложить меньше 3 000 ₽ — «мало свободных денег», карточку не показываем
  minSaveShare: 0.1,     // … или меньше 10 % выплаты
  vacationShare: RULES.incomeShare, // из отпускных — не больше половины: траты в отпуске прогноз по обычным дням не видит
  checkDays: 31,         // окно проверки, если следующей выплаты того же вида в прогнозе нет
  shortfallDays: 45,     // минус в прогнозе на 45 дней вперёд — карточку не показываем, показываем нехватку
  upcomingDays: 92,      // крупные платежи на три месяца вперёд — строкой «Учтите»
  monthDays: 30,         // «в месяц» — для дохода на накопительном счёте
  consentVersion: 2,     // варианты с новыми продуктами банка — при согласии на предложения версии 2 и новее
  // покупка
  creditMinAmount: RULES.bigPayment, // кредит — только к покупке от 50 000 ₽, как к крупному платежу
  maxLoad: 0.5,          // платёжная нагрузка выше 50 % дохода — кредит не показываем
  shortTermMonths: 3,    // «явный короткий срок» возврата долга по кредитной карте — три месяца с покупки
  projectionDays: 365,   // прогноз для покупки — не меньше года вперёд
  maxPurchaseDays: 730,  // желаемая дата покупки — не дальше двух лет
  maxPurchaseAmount: 100000000,
  tailDays: 31,          // после даты покупки прогноз должен продолжаться хотя бы месяц
  planStep: 100,         // шаг взносов и платежей плана
  planMonths: 12,        // план возврата долга по карте — не дальше 12 месяцев
  typicalMonths: 6,      // «обычно свободно» — медиана ближайших 6 полных месяцев прогноза
  chronicMonths: 3,      // хроническая нехватка: в 2 из 3 последних месяцев…
  chronicShort: 2,
  // частота
  cardsPerDay: 1,        // не больше одной карточки сценария в день
  declinesToPause: 2,    // два отказа подряд — пауза
  pauseDays: 30,
});

/**
 * Кредитная карта для демо: в data/mock-bank-api.json её нет. Лимит и ставку берём у предодобренного кредитного
 * лимита из данных банка, остальное — условно: льготный период 50 дней на покупки, без платы за обслуживание,
 * минимальный платёж 5 % долга, не меньше 500 ₽. На пилоте условия приходят из API предодобренных продуктов
 * (client.preapproved.credit_card), и пометка «условно» снимается.
 */
export const DEMO_CARD = Object.freeze({ graceDays: 50, serviceFee: 0, minPaymentPct: 0.05, minPaymentMin: 500, graceOn: 'purchases' });

/** Накопительный счёт демо: ставка — из данных банка (accounts[].rate), правило начисления и снятие — условно. */
export const DEMO_SAVINGS = Object.freeze({ accrual: 'daily', withdrawAnytime: true });

/** Страницы продуктов в приложении банка (адрес внутри приложения; на пилоте банк сопоставляет его со своим диплинком). */
export const SCENARIO_LINKS = Object.freeze({
  savings_account: 'products/savings-account',
  installment: 'products/installment',
  credit_card: 'products/credit-card',
});

/**
 * Закрытый каталог вариантов в фиксированном порядке показа: сначала без долга, затем кредитные (между собой —
 * по возрастанию переплаты в рублях). Других вариантов нет: ни инвестиций, ни страхования, ни займов партнёров.
 */
export const SCENARIO_VARIANTS = Object.freeze(['own', 'move', 'save', 'keep', 'installment', 'credit_card']);
const VARIANT_KIND = Object.freeze({ own: 'free', move: 'free', save: 'savings', keep: 'free', installment: 'credit', credit_card: 'credit' });
/** Признаков «главного» варианта нет: варианты равного веса, ничего не выбрано заранее. */
const FORBIDDEN_FLAGS = Object.freeze(['primary', 'recommended', 'default', 'selected', 'highlight', 'best']);

/** Причины «не показываем» в порядке важности: интерфейс показывает первую. */
export const SCENARIO_REASONS = Object.freeze([
  'invalid_input', 'beyond_forecast', 'outside_window',
  'opted_out', 'paused', 'daily_limit', 'already_decided',                // частота и решения клиента
  'not_bank_data', 'no_bank_forecast', 'no_offers_consent', 'not_available', // данные, режим и согласия
  'costly_debt', 'forecast_shortfall', 'low_free', 'later_need',            // день выплаты
  'subscription', 'small_amount', 'own_enough', 'over_limit', 'overdue', 'chronic_shortfall',
  'high_load', 'long_repayment', 'unaffordable',                            // кредит к покупке
]);

/**
 * Слова, которых нет в текстах сценариев: сценарий показывает расчёт, а не советует и не рекламирует.
 * Объединение стоп-листа текстов интерфейса (app/copy.md, раздел 16) и правил СЦ-5, СЦ-9 правовой рамки.
 * Основы слов («рекоменд», «гарантир») ловят все формы; совпадение — только с начала слова.
 */
export const SCENARIO_STOP_WORDS = Object.freeze([
  'рекоменд', 'советуем', 'советую', 'вам стоит', 'вам следует', 'вам нужно', 'лучше', 'лучш', 'правильно', 'оптимальн',
  'выгодн', 'выгоднее', 'успейте', 'только сегодня', 'спешите', 'не упустите', 'уникальн', 'эксклюзивн',
  'специально для вас', 'мгновенно', 'всего за', 'гарантир', 'одобрен', 'одобрим', 'предодобрен', 'уже ждет',
  'деньги до зарплаты', 'легко и быстро', 'без риска',
]);
const foldText = (s) => String(s == null ? '' : s).toLowerCase().replace(/ё/g, 'е');
const STOP_RES = Object.freeze(SCENARIO_STOP_WORDS.map((w) => new RegExp(`(?:^|[^а-яa-z0-9])${foldText(w).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`)));

/** Стоп-слова в тексте сценария (без учёта регистра, «ё» = «е») и «!». Пустой массив — текст подходит. */
export function wordingIssues(text) {
  const t = foldText(text);
  const out = SCENARIO_STOP_WORDS.filter((w, i) => STOP_RES[i].test(t));
  if (t.includes('!')) out.push('!');
  return out;
}

const PAYOUT_SRC = new Set(['salary', 'advance', 'vacation_pay']);
const PAYOUT_KINDS = Object.freeze(['salary', 'advance', 'vacation_pay']);
const ISO = /^\d{4}-\d{2}-\d{2}$/;
const CODE = /^[a-z0-9_:.,-]{1,64}$/;
const isDate = (s) => typeof s === 'string' && ISO.test(s);
/** Число из значения; null, undefined, пустая строка и не число — dflt. */
const num = (x, dflt = 0) => (x != null && x !== '' && Number.isFinite(+x) ? +x : dflt);
const floorStep = (x, step) => Math.floor(x / step + 1e-9) * step;
const ceilStep = (x, step) => Math.ceil(x / step - 1e-9) * step;
const rulesOf = (input) => ({ ...SCENARIO_RULES, ...((input && input.rules) || {}) });
const byDate = (a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0);
const sortReasons = (list) => [...new Set(list)].sort((a, b) => SCENARIO_REASONS.indexOf(a) - SCENARIO_REASONS.indexOf(b));
const pct = (part, whole) => (whole > 0 ? Math.round((100 * part) / whole) : 0);
const ratio = (x) => Math.round(x * 1000) / 1000;
const pad2 = (n) => String(n).padStart(2, '0');
const monthLen = (mk) => daysInMonth(+mk.slice(0, 4), +mk.slice(5, 7));
const lastDayOf = (mk) => `${mk}-${pad2(monthLen(mk))}`;
const codeOf = (x) => (typeof x === 'string' && CODE.test(x) ? x : null);
/** Режим данных: bank — данные банка; statements — «Мои выписки»; manual — ручной ввод. */
const modeOf = (m) => (m === 'statements' || m === 'manual' ? m : 'bank');
/** Согласие на предложения банка действует для сценариев, если оно дано и его версия не ниже consentVersion. */
const consentOf = (c, R) => !!(c && c.offers === true && num(c.version, 1) >= R.consentVersion);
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

/**
 * Вариант из закрытого каталога. Код вне каталога или признак «главного» варианта — ошибка построения карточки:
 * так ни интерфейс, ни правка модуля не добавят инвестиционный продукт или «рекомендованный» вариант.
 */
export function makeVariant(id, fields = {}) {
  if (!SCENARIO_VARIANTS.includes(id)) throw new Error(`Сценарий: варианта «${String(id)}» нет в каталоге`);
  for (const f of FORBIDDEN_FLAGS) if (Object.prototype.hasOwnProperty.call(fields, f)) throw new Error(`Сценарий: у варианта «${id}» не может быть признака «${f}»`);
  return { ...fields, id, kind: VARIANT_KIND[id] };
}

// ---------------------------------------------------------------------
// Общие расчёты на прогнозе остатка по дням
// ---------------------------------------------------------------------
/**
 * Запас на карте за окно из days дней: наибольшее из bufferMin, bufferShare от прогноза трат за окно и того,
 * насколько траты за такой же срок в прошлом бывали выше прогноза (90-й перцентиль сумм трат за скользящие окна
 * той же длины по истории минус прогноз трат). Вверх до 100 ₽.
 * history — траты по дням за последние 90 дней (₽, по порядку дат), planned — прогноз трат за окно.
 */
export function spendBuffer(history, days, planned, rules = SCENARIO_RULES) {
  const R = { ...SCENARIO_RULES, ...(rules || {}) };
  const xs = Array.isArray(history) ? history.filter((x) => Number.isFinite(x)) : [];
  const plan = Math.max(0, num(planned));
  let extra = 0;
  if (days > 0 && xs.length >= days) {
    const sums = [];
    let s = 0;
    for (let i = 0; i < xs.length; i++) {
      s += xs[i];
      if (i >= days) s -= xs[i - days];
      if (i >= days - 1) sums.push(s);
    }
    extra = quantileOf(sums, R.bufferQuantile) - plan;
  }
  return ceilStep(Math.max(R.bufferMin, R.bufferShare * plan, extra), 100);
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

const isPayoutEvent = (e) => (PAYOUT_SRC.has(e.src) || e.payout === true) && num(e.amount) > 0;
/** Дни выплат в ряду (по событиям прогноза): индексы. */
function payoutIndexes(series) {
  const out = [];
  series.forEach((d, i) => { if ((d.events || []).some(isPayoutEvent)) out.push(i); });
  return out;
}

/**
 * Свободный остаток по месяцам: на сколько вырос (или упал) остаток карты за месяц по прогнозу —
 * поступления минус платежи и обычные траты. Текущий месяц — с сегодняшнего дня; full — в прогнозе весь месяц.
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
// Доход на накопительном счёте
// ---------------------------------------------------------------------
/** Условия счёта: ставка — из данных банка; правило начисления и снятие — из условий продукта или условно. */
function savingsOf(s) {
  const x = s || {};
  const accrual = x.accrual === 'monthly_min' || x.accrual === 'daily' ? x.accrual : DEMO_SAVINGS.accrual;
  return {
    has: !!x.has, balance: Math.max(0, num(x.balance)), rate: Math.max(0, num(x.rate)), accrual,
    withdrawAnytime: x.withdrawAnytime == null ? DEMO_SAVINGS.withdrawAnytime : !!x.withdrawAnytime,
    conditional: x.conditional != null ? !!x.conditional : x.accrual == null,
  };
}

/**
 * Доход без округления. daily — проценты на остаток каждого дня: сумма × ставка × дни / 365.
 * monthly_min — на минимальный остаток месяца: деньги, переведённые в середине месяца, дают доход со следующего
 * календарного месяца; считаются только месяцы, которые целиком закончились к дате to.
 */
function rawInterest(amount, from, to, sav) {
  const a = num(amount);
  const rate = Math.max(0, num(sav && sav.rate));
  if (!(a > 0) || !(rate > 0) || !isDate(from) || !isDate(to) || to <= from) return 0;
  if (sav && sav.accrual === 'monthly_min') {
    let s = 0;
    for (let mk = shiftMonth(monthKey(from), 1); lastDayOf(mk) <= to; mk = shiftMonth(mk, 1)) s += (a * rate * monthLen(mk)) / 365;
    return s;
  }
  return (a * rate * diffDays(from, to)) / 365;
}

/** Доход на накопительном счёте за [from, to] по правилу начисления savings ({ rate, accrual }), до рубля, до НДФЛ. */
export function depositInterest(amount, from, to, savings = {}) {
  return Math.round(rawInterest(amount, from, to, savings));
}

/** Доход «в месяц»: на остаток каждого дня — за monthDays дней; на минимальный остаток — за первый полный месяц после перевода. */
function monthInterest(amount, from, sav, monthDaysN) {
  if (sav && sav.accrual === 'monthly_min') {
    const mk = shiftMonth(monthKey(from), 1);
    return { month: mk, days: monthLen(mk), amount: Math.round(rawInterest(amount, from, lastDayOf(mk), sav)) };
  }
  return { month: null, days: monthDaysN, amount: Math.round(rawInterest(amount, from, addDays(from, monthDaysN), sav)) };
}

// ---------------------------------------------------------------------
// День выплаты: «можно отложить»
// ---------------------------------------------------------------------
/**
 * Сценарий дня выплаты (зарплата, аванс, отпускные): сколько нужно до следующей выплаты и сколько можно отложить.
 *   нужно до следующей выплаты = обязательные платежи + обычные траты + запас;
 *   свободно = остаток после выплаты + другие поступления − нужно;
 *   можно отложить = меньшее из «свободно», «самый низкий остаток до следующей выплаты того же вида − запас»
 *   и самой выплаты (у отпускных — половины), вниз до 1 000 ₽. Доля — от выплаты, справочно.
 * Деньги остаются деньгами клиента: на своём накопительном счёте их можно вернуть на карту в любой момент.
 * Не показываем: мало свободных денег, деньги понадобятся позже в этом цикле, минус в прогнозе на 45 дней,
 * кредит дороже ставки счёта, выплата не из данных банка, вне окна показа, частота и отказы (guard).
 * Свой накопительный счёт — вариант без согласия на предложения; открыть новый — только с согласием версии 2;
 * без счёта и согласия — отложить «не трогать» на карте, без продукта банка.
 * Если прогноз учитывает выписки других банков (basis: 'bank_statement'), тот же расчёт повторяется на прогнозе
 * только по данным банка (bankDays): сумма — меньшая из двух, причины «не показываем» — из обоих расчётов.
 * input — PayoutInput (docs/tech/scenarios.md, 3.1); результат — PaydayScenario (3.2).
 */
export function payoutSavingsScenario(input) {
  const inp = input || {};
  const R = rulesOf(inp);
  const p = inp.payout || {};
  const date = inp.date || p.date;
  const mode = modeOf(inp.mode);
  const basis = inp.basis === 'bank_statement' ? 'bank_statement' : 'bank';
  const kind = PAYOUT_KINDS.includes(p.kind) ? p.kind : null;
  const key = `${kind}:${p.date}`;
  const head = { type: 'payday', key, trigger: kind, date: isDate(date) ? date : null, mode, basis, selected: null, lines: ['scenario.note.calc', 'scenario.why.payday'] };
  if (!isDate(date) || !isDate(p.date) || !kind || !(num(p.amount) > 0) || p.date > date) {
    return { ...head, show: false, reasons: ['invalid_input'], variants: [] };
  }
  const amount = Math.round(num(p.amount));
  // balance — остаток на конец дня перед days[0]; дни раньше даты показа не нужны
  const days = [...(inp.days || [])].filter((d) => d && isDate(d.date) && d.date >= date).sort(byDate);
  const next = inp.nextPayout && isDate(inp.nextPayout.date) && inp.nextPayout.date > date ? inp.nextPayout : null;
  const lastDay = days.length ? days[days.length - 1].date : date;
  const end1 = next ? addDays(next.date, -1) : lastDay;
  const same = inp.nextSame && isDate(inp.nextSame.date) && inp.nextSame.date > date ? inp.nextSame.date : null;
  const end2 = [same || addDays(date, R.checkDays), end1].sort().pop();
  const payoutToday = days.length > 0 && days[0].date === p.date;
  const start = Math.round(num(inp.balance) + (payoutToday ? amount : 0));

  // до следующей выплаты: платежи, обычные траты, другие поступления (сама выплата — уже в start)
  let obligations = 0, spending = 0, inflows = 0, n1 = 0, skipped = false, lowNext = null;
  const items = [];
  for (const d of days) {
    if (d.date > end1) break;
    n1++;
    spending += Math.max(0, num(d.spend));
    for (const e of d.events || []) {
      const a = num(e.amount);
      if (payoutToday && !skipped && d.date === p.date && e.src === p.kind && a > 0) { skipped = true; continue; }
      if (a < 0) {
        obligations += -a;
        items.push({ date: d.date, amount: Math.round(-a), src: codeOf(e.src) || 'other', id: codeOf(e.recurringId || e.billId || e.manualId || e.productId || e.src) || 'other' });
      } else if (a > 0) inflows += a;
    }
    if (!lowNext || num(d.balance) < lowNext.balance) lowNext = { date: d.date, balance: Math.round(num(d.balance)) };
  }
  if (!lowNext) lowNext = { date, balance: start };
  obligations = Math.round(obligations);
  spending = Math.round(spending);
  inflows = Math.round(inflows);
  const buffer = spendBuffer(inp.spendHistory, n1, spending, R);
  const needTotal = obligations + spending + buffer;
  const free = start + inflows - needTotal;

  // окно проверки — до следующей выплаты того же вида включительно: если отложить всё свободное до аванса,
  // деньги на аренду после аванса и платежи в день следующей зарплаты всё равно должны остаться на карте
  let low = null;
  for (const d of days) {
    if (d.date > end2) break;
    if (!low || num(d.balance) < low.balance) low = { date: d.date, balance: Math.round(num(d.balance)) };
  }
  if (!low) low = { date, balance: start };
  const safe = low.balance - buffer;
  const shortfall = firstNegative(days.map((d) => ({ date: d.date, balance: num(d.balance) })), date, addDays(date, R.shortfallDays));

  const cap = kind === 'vacation_pay' ? floorStep(amount * R.vacationShare, R.saveStep) : amount;
  const limits = [['until_next', free], ['later', safe], [kind === 'vacation_pay' ? 'vacation_half' : 'payout', cap]];
  let [limitedBy, raw] = limits.reduce((m, x) => (x[1] < m[1] ? x : m));
  let canSave = Math.max(0, floorStep(raw, R.saveStep));
  const minSave = Math.max(R.minSaveAmount, Math.ceil(R.minSaveShare * amount));
  // выписки других банков могут только уменьшить сумму или убрать карточку, но не создать и не увеличить её
  const bankOnly = basis === 'bank_statement' && Array.isArray(inp.bankDays)
    ? payoutSavingsScenario({ ...inp, basis: 'bank', balance: inp.bankBalance != null ? inp.bankBalance : inp.balance, days: inp.bankDays, bankDays: null, guard: null })
    : null;
  if (bankOnly && bankOnly.canSave < canSave) { canSave = bankOnly.canSave; limitedBy = 'bank_only'; }

  const sav = savingsOf(inp.savings);
  const consentOffers = consentOf(inp.consent, R);
  // кредит дороже ставки счёта: откладывать под ставку счёта, платя проценты по кредиту, — потеря на разнице ставок
  const debts = (inp.debts || []).filter((x) => x && num(x.balance) > 0 && num(x.rateApr) > sav.rate);

  const reasons = [];
  if (inp.guard) reasons.push(...scenarioEligibility(inp.guard, { type: 'payday', key, date, trigger: kind }, R).reasons);
  if (diffDays(p.date, date) > R.payoutWindowDays) reasons.push('outside_window');
  if (mode !== 'bank') reasons.push('not_bank_data');
  if (basis === 'bank_statement' && !Array.isArray(inp.bankDays)) reasons.push('no_bank_forecast');
  if (debts.length) reasons.push('costly_debt');
  if (shortfall) reasons.push('forecast_shortfall');
  if (canSave < minSave) reasons.push(free >= minSave && (limitedBy === 'later' || limitedBy === 'bank_only') ? 'later_need' : 'low_free');
  if (bankOnly) reasons.push(...bankOnly.reasons);

  // свой накопительный счёт — без согласия (деньги клиента по его договору); новый — только с согласием
  const product = mode !== 'bank' ? null
    : sav.has ? productOf('savings_account', { opens: false, rate: sav.rate })
      : consentOffers ? productOf('savings_account', { opens: true, rate: sav.rate }) : null;
  const nextDate = next ? next.date : addDays(date, R.monthDays);
  const interestOf = (x) => ({
    untilNext: { date: nextDate, days: diffDays(date, nextDate), amount: Math.round(rawInterest(x, date, nextDate, sav)) },
    month: monthInterest(x, date, sav, R.monthDays),
  });
  const upcoming = [];
  for (const d of days) {
    if (d.date <= end2 || d.date > addDays(date, R.upcomingDays)) continue;
    for (const e of d.events || []) if (-num(e.amount) >= RULES.bigPayment) upcoming.push({ date: d.date, amount: Math.round(-num(e.amount)), id: codeOf(e.billId || e.recurringId || e.src) || 'other' });
  }
  const sharePct = pct(canSave, amount);
  const saveLines = !product ? ['scenario.save.reserve'] : [
    'scenario.save.rate',
    sav.accrual === 'monthly_min' ? 'scenario.save.accrual.min' : 'scenario.save.accrual.daily',
    ...(sav.withdrawAnytime && sav.accrual === 'daily' ? ['scenario.save.withdraw'] : []),
    ...(product.opens ? ['scenario.save.terms'] : []),
  ];
  const variants = [
    makeVariant('save', {
      product, reserve: !product, amount: canSave,
      slider: { min: Math.min(R.saveStep, canSave), max: canSave, step: R.saveStep, at: canSave },
      interest: product ? interestOf(canSave) : null, leftOnCard: start - canSave,
      low: { date: lowNext.date, balance: lowNext.balance - canSave }, lowLater: { date: low.date, balance: low.balance - canSave },
      lines: saveLines,
    }),
    makeVariant('keep', { amount: 0, leftOnCard: start, low: { ...lowNext }, lowLater: { ...low }, lines: ['scenario.keep', 'scenario.keep.effect'] }),
  ];
  const sorted = sortReasons(reasons);
  return {
    ...head,
    show: sorted.length === 0,
    reasons: sorted,
    payout: { date: p.date, kind, amount },
    nextPayout: next ? { date: next.date, kind: PAYOUT_KINDS.includes(next.kind) ? next.kind : null, amount: next.amount != null ? Math.round(num(next.amount)) : null } : null,
    start,
    need: { until: end1, days: n1, obligations, spending, buffer, total: needTotal, inflows, items: items.sort((a, b) => b.amount - a.amount || (a.date < b.date ? -1 : a.date > b.date ? 1 : 0)) },
    free,
    low: lowNext,
    later: { until: end2, min: low.balance, date: low.date, safe },
    shortfall,
    canSave, minSave, sharePct, keepPct: 100 - sharePct, limitedBy,
    interest: { rate: sav.rate, accrual: sav.accrual, conditional: sav.conditional, ...interestOf(canSave) },
    withdraw: { anytime: sav.withdrawAnytime, keepsInterest: sav.accrual === 'daily' },
    upcoming,
    debts: debts.map((x) => ({ kind: codeOf(x.kind) || 'credit', rateApr: num(x.rateApr) })),
    consentOffers,
    statementsChecked: !!bankOnly,
    why: { trigger: kind, data: ['payouts', 'balance', 'regular_payments', 'daily_spending', ...(product ? ['savings_terms'] : []), ...(basis === 'bank_statement' ? ['statements'] : [])] },
    variants,
  };
}

/** Пересчёт для ползунка: сумма, которую выбрал клиент (в пределах «можно отложить», шагом 1 000 ₽). */
export function payoutSavingsAmount(sc, amount) {
  const s = sc || {};
  const save = (s.variants || []).find((v) => v.id === 'save') || null;
  const step = (save && save.slider && save.slider.step) || SCENARIO_RULES.saveStep;
  const a = Math.max(0, Math.min(num(s.canSave), floorStep(num(amount), step)));
  const total = s.payout ? s.payout.amount : 0;
  const it = s.interest || {};
  const sav = { rate: num(it.rate), accrual: it.accrual };
  const nextDate = it.untilNext ? it.untilNext.date : null;
  const monthDaysN = (it.month && it.month.days) || SCENARIO_RULES.monthDays;
  return {
    amount: a, sharePct: pct(a, total), keepPct: 100 - pct(a, total),
    interest: save && save.product && isDate(s.date) ? { untilNext: nextDate ? Math.round(rawInterest(a, s.date, nextDate, sav)) : 0, month: monthInterest(a, s.date, sav, monthDaysN).amount } : null,
    leftOnCard: num(s.start) - a,
    low: s.low ? { date: s.low.date, balance: s.low.balance - a } : null,
    lowLater: s.later ? { date: s.later.date, balance: s.later.min - a } : null,
  };
}

// ---------------------------------------------------------------------
// «Планирую покупку»
// ---------------------------------------------------------------------
/**
 * План «копить к дате iTarget»: одинаковые взносы (вверх до 100 ₽) с каждой выплаты — после последнего дня, когда
 * прогноз и без взносов ниже запаса (раньше копить не из чего), и до даты покупки включительно.
 * План подходит, если со дня первого взноса остаток карты минус взносы не ниже запаса, а с даты покупки —
 * как «свои деньги» в эту дату: остаток карты − (сумма покупки − уже накопленное) ≥ запас до конца прогноза.
 */
function savePlan(series, pays, iTarget, goal, buffer, R, sav, restart = true) {
  let lastLow = 0;
  if (restart) for (let i = 1; i < iTarget; i++) if (series[i].balance < buffer) lastLow = i;
  let firstFail = null;
  // restart: если взносы упираются в провал прогноза до даты покупки (например, крупный платёж), копить — после него;
  // без restart — ровно с каждой выплаты после сегодняшнего дня (так клиент видит, сколько нужно в месяц)
  for (let attempt = 0; attempt < pays.length + 1; attempt++) {
    const idx = pays.filter((i) => i > lastLow && i <= iTarget);
    if (!idx.length) return { ok: false, per: 0, payouts: 0, dates: [], total: 0, perMonth: 0, interest: 0, from: null, firstShort: firstFail || (lastLow ? series[lastLow].date : null) };
    const per = ceilStep(goal / idx.length, R.planStep);
    let k = 0, paid = 0, fail = -1;
    for (let i = idx[0]; i < series.length; i++) {
      while (k < idx.length && idx[k] <= i) { paid += per; k++; }
      const v = i < iTarget ? series[i].balance - paid : series[i].balance - goal;
      if (v < buffer && fail < 0) fail = i;
    }
    if (fail >= 0 && !firstFail) firstFail = series[fail].date;
    if (restart && fail >= 0 && fail < iTarget) { lastLow = fail; continue; }
    const dates = idx.map((i) => series[i].date);
    const months = new Set(dates.map((d) => d.slice(0, 7))).size;
    const until = series[iTarget].date;
    return {
      ok: fail < 0, per, payouts: idx.length, dates, total: per * idx.length, from: dates[0],
      perMonth: ceilStep((per * idx.length) / Math.max(1, months), R.planStep),
      interest: Math.round(dates.reduce((s, d) => s + rawInterest(per, d, until, sav), 0)),
      firstShort: fail >= 0 ? series[fail].date : null,
    };
  }
  return { ok: false, per: 0, payouts: 0, dates: [], total: 0, perMonth: 0, interest: 0, from: null, firstShort: firstFail };
}

/** Рассрочка: условия по каждому сроку, платёжная нагрузка и проверка остатка после платежей. */
function installmentEval(series, iT, T, amount, inst, buffer, R, risk) {
  const rate = num(inst.rateApr);
  const last = series[series.length - 1].date;
  const psk = inst.pskPct != null ? num(inst.pskPct) : Math.round(rate * 100000) / 1000; // без комиссий ПСК аннуитета = ставка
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
    const load = risk.income > 0 ? (risk.debtPayments + t.monthly) / risk.income : null;
    return {
      months: m, monthly: t.monthly, total: t.total, overpay: t.overpay, firstDate: t.first_date, lastDate: t.last_date,
      pskPct: psk, pskRub: t.overpay,
      load: load == null ? null : ratio(load), loadOk: load != null && load <= R.maxLoad,
      minAfter, affordable: last >= end && !!minAfter && minAfter.balance >= buffer,
    };
  });
}

/**
 * Кредитная карта: план возврата из свободного остатка — с каждой выплаты после покупки столько, сколько не нужно
 * дальше по прогнозу (минимум прогноза до конца − уже возвращённое − запас), шагом 100 ₽, но не больше долга.
 * Покупка по карте остаток карты не меняет, его уменьшают только платежи по плану.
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
  // проценты, если не уложиться в льготный период: на остаток долга с даты покупки (верхняя оценка — при выходе
  // из льготного периода проценты начисляются за весь срок; точный порядок — в условиях продукта)
  let interest = 0;
  if (!withinGrace) {
    let left = amount, from = T, acc = 0;
    for (const x of payments) { acc += (left * rate * diffDays(from, x.date)) / 365; left -= x.amount; from = x.date; }
    if (left > 0) acc += (left * rate * diffDays(from, planEnd)) / 365;
    interest = Math.ceil(acc - 1e-9);
  }
  // помесячно: свободный остаток месяца без карты, платёж по карте, что остаётся, долг на конец месяца,
  // самый низкий остаток месяца без карты и с её погашением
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
    return { month: m.month, freeBefore: m.free, payment: pay, freeAfter: m.free - pay, debtLeft: Math.max(0, left), minBefore: Math.round(minBefore), minAfter: Math.round(minAfter) };
  });
  const paidMonths = monthly.filter((m) => m.payment > 0);
  const fee = Math.max(0, Math.round(num(card.serviceFee)));
  const feeTotal = fee * Math.max(1, monthly.length);
  // платёжная нагрузка: сколько в среднем в месяц нужно вносить, чтобы вернуть долг в разрешённый срок (до конца
  // льготного периода или короткого срока), плюс платежи по другим кредитам — к доходу; досрочный возврат её не повышает
  const deadline = withinGrace ? graceEnd : short ? shortEnd : paidOff || planEnd;
  const spanMonths = Math.max(1, Math.round(diffDays(T, deadline) / R.monthDays));
  const required = Math.ceil(amount / spanMonths);
  const load = risk.income > 0 ? (risk.debtPayments + required) / risk.income : null;
  const minPct = num(card.minPaymentPct, DEMO_CARD.minPaymentPct);
  const minAbs = num(card.minPaymentMin, DEMO_CARD.minPaymentMin);
  const pskRange = Array.isArray(card.pskRange) && card.pskRange.length === 2
    ? [num(card.pskRange[0]), num(card.pskRange[1])]
    : [0, Math.round(rate * 100000) / 1000]; // демо: 0 % — если вернуть в льготный период, верх — ставка (условно)
  return {
    limit: num(card.limit), graceDays, graceEnd, graceOn: card.graceOn === 'all' ? 'all' : 'purchases',
    rateApr: rate, pskRange, pskRub: interest + feeTotal, serviceFee: fee, feeTotal,
    minPayment: Math.min(amount, Math.max(minAbs, Math.ceil(amount * minPct))),
    conditional: !!card.conditional,
    plan: { payments, paidOff, withinGrace, short, debtLeft: Math.max(0, debt) },
    noOverpay: withinGrace && fee === 0,
    overpay: (withinGrace ? 0 : interest) + feeTotal,
    // если не вернуть до конца льготного периода: проценты за льготный период и дальше в месяц
    ifLate: { graceInterest: Math.ceil((amount * rate * Math.max(1, graceDays)) / 365 - 1e-9), perMonth: Math.ceil((amount * rate * R.monthDays) / 365 - 1e-9) },
    monthly,
    nextMonths: { n: paidMonths.length, perMonth: paidMonths.length ? ceilStep(paidMonths.reduce((s, m) => s + m.payment, 0) / paidMonths.length, R.planStep) : 0 },
    required, spanMonths, load: load == null ? null : ratio(load), loadOk: load != null && load <= R.maxLoad,
  };
}

/** Кредитные расчёты на одном ряду прогноза: нехватка, обычный свободный остаток, рассрочка и карта. */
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

/** Помесячно для рассрочки: свободный остаток без неё, платёж и что остаётся. */
function monthlyWith(months, T, o) {
  const first = monthKey(o.firstDate), last = monthKey(o.lastDate);
  return months.filter((m) => m.month >= monthKey(T) && m.month <= last).map((m) => {
    const pay = m.month >= first ? o.monthly : 0;
    return { month: m.month, freeBefore: m.free, payment: pay, freeAfter: m.free - pay };
  });
}

const CREDIT_LINES = Object.freeze(['scenario.credit.psk', 'scenario.credit.rate']);
const CREDIT_TAIL = Object.freeze(['scenario.credit.study', 'scenario.credit.risk', 'scenario.credit.decision']);

/**
 * Сценарий «Планирую покупку»: клиент сам вводит сумму и желаемую дату, что покупает — не спрашиваем.
 * Варианты (каталог SCENARIO_VARIANTS):
 *   own — свои деньги: хватает к дате; move — перенести покупку: своих хватит позже (дата) — один из двух;
 *   save — копить к дате: сколько откладывать с выплаты и в месяц, ближайшая дата, если к желаемой не успеть;
 *   keep — пока не решать: ничего не меняем, остаток в самый низкий день;
 *   installment — рассрочка: платёж, срок, переплата и ПСК в рублях; credit_card — кредитная карта: до какой
 *   даты вернуть без переплаты, переплата, если не вернуть, как изменится свободный остаток по месяцам.
 * Кредит — только если: покупка от 50 000 ₽ и не подписка; своих денег к дате нет; нет просрочек и хронической
 * нехватки; в прогнозе нет минуса до трёх месяцев после покупки; долг по карте закрывается из свободного остатка
 * в льготный период или за три месяца, платежи рассрочки по силам по прогнозу; нагрузка не выше 50 %; продукт есть
 * в данных банка и сумма в его лимите; согласие на предложения версии 2; данные — банка. Если прогноз учитывает
 * выписки, кредит проверяется ещё и по прогнозу только на данных банка: выписка может убрать вариант, но не создать.
 * Недопущенный кредитный вариант в variants не попадает: он в blocked с причинами — это не решение банка по кредиту.
 * input — PurchaseInput (docs/tech/scenarios.md, 4.1); результат — PurchaseScenario (4.2).
 */
export function purchaseScenario(input) {
  const inp = input || {};
  const R = rulesOf(inp);
  const today = inp.today;
  const T = inp.date;
  const amount = Math.round(num(inp.amount));
  const mode = modeOf(inp.mode);
  const basis = inp.basis === 'bank_statement' ? 'bank_statement' : 'bank';
  const purpose = inp.purpose === 'subscription' || inp.purpose === 'regular' ? 'subscription' : 'purchase';
  const consentOffers = consentOf(inp.consent, R);
  const head = {
    type: 'purchase', key: 'purchase', trigger: 'user', today: isDate(today) ? today : null, date: isDate(T) ? T : null,
    amount, purpose, mode, basis, consentOffers, selected: null, lines: ['scenario.note.calc', 'scenario.why.purchase'],
  };
  const stop = (why) => ({ ...head, ok: false, show: false, reasons: [why], variants: [], blocked: [] });
  if (!isDate(today) || !isDate(T) || T < today || !(amount > 0) || amount > R.maxPurchaseAmount) return stop('invalid_input');
  if (diffDays(today, T) > R.maxPurchaseDays) return stop('beyond_forecast');
  const series = seriesOf(today, inp.balance, inp.days);
  const lastOk = addDays(series[series.length - 1].date, -R.tailDays);
  if (T > lastOk) return stop('beyond_forecast');

  const iT = indexFrom(series, T);
  const pays = payoutIndexes(series);
  const planned = series.slice(1, 1 + R.tailDays).reduce((s, d) => s + d.spend, 0);
  const buffer = spendBuffer(inp.spendHistory, R.tailDays, planned, R);
  const sav = savingsOf(inp.savings);
  const S = inp.useSavings && sav.balance > 0 ? sav.balance : 0; // накопленное учитываем только по выбору клиента
  const r0 = inp.risk || {};
  const risk = { overdue: !!(r0.overdue12m || r0.overdue), debtPayments: Math.max(0, num(r0.debtPayments)), income: Math.max(0, num(r0.income)) };

  // самый низкий остаток с дня i0 до дня перед следующей выплатой (shift — сколько вычесть из остатка)
  const lowAfter = (i0, shift = 0) => {
    const j = pays.find((i) => i > i0);
    const end = j != null ? addDays(series[j].date, -1) : addDays(series[i0].date, R.tailDays);
    let m = null;
    for (let i = i0; i < series.length && series[i].date <= end; i++) if (!m || series[i].balance - shift < m.balance) m = { date: series[i].date, balance: Math.round(series[i].balance - shift) };
    return m;
  };

  // свои деньги: первая дата, с которой покупка не уводит прогноз ниже запаса до конца горизонта
  const sm = suffixMins(series, S);
  let iOwn = -1;
  for (let i = 0; i < series.length && series[i].date <= lastOk; i++) if (sm[i].value - amount >= buffer) { iOwn = i; break; }
  const ownByTarget = iOwn >= 0 && iOwn <= iT;
  const fromSavings = Math.min(S, amount);
  const fromCard = amount - fromSavings;
  const keepLow = lowAfter(iT);
  const own = ownByTarget
    ? makeVariant('own', { date: T, amount, fromSavings, low: lowAfter(iT, fromCard), minAfter: { date: sm[iT].date, balance: Math.round(sm[iT].value - amount) }, lines: ['scenario.own'] })
    : makeVariant('move', {
      date: iOwn >= 0 ? series[iOwn].date : null, beyond: iOwn < 0, amount, fromSavings,
      short: Math.max(0, Math.ceil(amount + buffer - sm[iT].value)), // сколько не хватает в желаемую дату
      low: iOwn >= 0 ? lowAfter(iOwn, fromCard) : null, lines: [iOwn >= 0 ? 'scenario.move' : 'scenario.move.beyond'],
    });

  // копить к дате: те же деньги, что «свои», но частями с каждой выплаты и с доходом на счёте; к желаемой дате
  // не получается — ближайшая выплата, к которой получается (не раньше, чем хватит своих денег)
  const goal = Math.max(0, amount - S);
  const before = pays.filter((i) => i > 0 && i <= iT).length;
  // план к желаемой дате: ровно с каждой выплаты; не выдерживает — тот же срок, но копить после провала прогноза
  const naive = goal > 0 && before > 0 ? savePlan(series, pays, iT, goal, buffer, R, sav, false) : null;
  const toTarget = naive && (naive.ok ? naive : savePlan(series, pays, iT, goal, buffer, R, sav, true));
  const asked = toTarget && toTarget.ok ? toTarget : naive; // не получается — показываем ровный план и с какого дня он не выдерживает
  let reach = null;
  if (goal > 0 && !(toTarget && toTarget.ok) && iOwn >= 0 && !ownByTarget) {
    for (const i of pays) {
      if (i <= iT || i < iOwn || series[i].date > lastOk) continue;
      const alt = savePlan(series, pays, i, goal, buffer, R, sav, true);
      if (alt.ok) { reach = { i, plan: alt }; break; }
    }
  }
  // продукт копилки: свой накопительный счёт — без согласия на предложения; открыть новый — только с согласием;
  // без счёта и согласия, в режиме «Мои выписки» и при ручном вводе — план «откладывать» без продукта банка
  const saveProduct = mode !== 'bank' ? null
    : sav.has ? productOf('savings_account', { opens: false, rate: sav.rate })
      : consentOffers ? productOf('savings_account', { opens: true, rate: sav.rate }) : null;
  const planOf = (q) => ({ perPayout: q.per, payouts: q.payouts, perMonth: q.perMonth, total: q.total, from: q.from, interest: saveProduct && q.ok ? q.interest : 0 });
  const byTarget = !!(toTarget && toTarget.ok);
  // «Копить» есть, если план получается к желаемой дате или к ближайшей реальной; иначе это повтор «Перенести покупку»
  const save = goal > 0 && (byTarget || reach) ? makeVariant('save', {
    product: saveProduct, reserve: !saveProduct, amount: goal, target: T, byTarget,
    date: byTarget ? T : series[reach.i].date,
    plan: asked ? { ...planOf(asked), ok: !!asked.ok, firstShort: asked.firstShort || null } : null, // к желаемой дате
    reach: reach ? { date: series[reach.i].date, ...planOf(reach.plan) } : null,                       // к ближайшей реальной
    fromSavings,
    lines: saveProduct ? ['scenario.save.plan', 'scenario.save.rate', sav.accrual === 'monthly_min' ? 'scenario.save.accrual.min' : 'scenario.save.accrual.daily', ...(saveProduct.opens ? ['scenario.save.terms'] : [])] : ['scenario.save.plan', 'scenario.save.reserve'],
  }) : null;
  const keep = makeVariant('keep', { amount: 0, low: keepLow, lines: ['scenario.keep', 'scenario.keep.effect'] });

  // кредит: общие условия, затем проверка на прогнозе — и на прогнозе только по данным банка, если учтены выписки
  const products = inp.products || {};
  const history = (inp.history || []).filter(Boolean).slice(-R.chronicMonths);
  const netShort = history.filter((m) => m.net != null && num(m.net) < 0).length;
  const lowShort = history.filter((m) => m.lowBeforePayout != null && num(m.lowBeforePayout) < buffer).length;
  const view = creditView(series, T, amount, products, R, buffer, risk, today);
  let bankView = null;
  if (basis === 'bank_statement' && Array.isArray(inp.bankDays)) {
    const bs = seriesOf(today, inp.bankBalance != null ? inp.bankBalance : inp.balance, inp.bankDays);
    if (bs[bs.length - 1].date >= addDays(T, R.tailDays)) bankView = creditView(bs, T, amount, products, R, buffer, risk, today);
  }
  const views = bankView ? [view, bankView] : [view];
  const typicalFree = view.typicalFree;
  const typicalBank = bankView ? bankView.typicalFree : typicalFree;
  const chronic = (typicalBank != null && typicalBank <= 0) || netShort >= R.chronicShort || lowShort >= R.chronicShort;

  const gate = [];
  if (mode !== 'bank') gate.push('not_bank_data');
  if (basis === 'bank_statement' && !bankView) gate.push('no_bank_forecast');
  if (!consentOffers) gate.push('no_offers_consent');
  if (purpose === 'subscription') gate.push('subscription');
  if (amount < R.creditMinAmount) gate.push('small_amount');
  if (ownByTarget) gate.push('own_enough');
  if (risk.overdue) gate.push('overdue');
  if (chronic) gate.push('chronic_shortfall');
  if (views.some((v) => v.shortfall)) gate.push('forecast_shortfall');

  const credit = [];
  const blocked = [];
  // рассрочка: срок доступен, если платежи по силам по прогнозу и нагрузка не выше порога — на каждом ряду прогноза
  {
    const inst = products.installment;
    const reasons = [...gate];
    let options = [];
    if (!inst || !view.installment || !view.installment.length) reasons.push('not_available');
    else {
      if (amount > num(inst.maxAmount, Infinity)) reasons.push('over_limit');
      options = view.installment.map((o, k) => {
        const affordable = views.every((v) => v.installment[k].affordable);
        const loadOk = views.every((v) => v.installment[k].loadOk);
        return { ...o, affordable, loadOk, available: affordable && loadOk };
      });
      if (!options.some((o) => o.available)) {
        const fit = options.filter((o) => o.affordable);
        if (!fit.length) reasons.push('unaffordable');
        if ((fit.length ? fit : options).every((o) => !o.loadOk)) reasons.push('high_load');
      }
    }
    const sorted = sortReasons(reasons);
    if (sorted.length) blocked.push({ id: 'installment', reasons: sorted });
    else {
      const avail = options.filter((o) => o.available);
      const cheapest = avail.reduce((m, o) => (o.overpay < m.overpay ? o : m), avail[0]);
      credit.push(makeVariant('installment', {
        product: productOf('installment'), amount, rateApr: num(inst.rateApr), pskPct: cheapest.pskPct,
        maxAmount: num(inst.maxAmount, null), conditional: !!inst.conditional,
        options, months: null, // срок выбирает клиент; ничего не выбрано заранее
        overpay: cheapest.overpay, // наименьшая переплата среди доступных сроков — для порядка вариантов
        monthly: monthlyWith(view.months, T, cheapest),
        lines: [...CREDIT_LINES, 'scenario.inst.terms', 'scenario.inst.next', ...CREDIT_TAIL],
        decision: 'after_application', basis: 'bank',
      }));
    }
  }
  // кредитная карта: долг закрывается в льготный период или за короткий срок, нагрузка не выше порога
  {
    const card = products.card;
    const reasons = [...gate];
    if (!card || !view.card) reasons.push('not_available');
    else {
      if (amount > num(card.limit)) reasons.push('over_limit');
      for (const v of views) {
        if (!(v.card.plan.withinGrace || v.card.plan.short)) reasons.push('long_repayment');
        if (!v.card.loadOk) reasons.push('high_load');
      }
    }
    const sorted = sortReasons(reasons);
    if (sorted.length) blocked.push({ id: 'credit_card', reasons: sorted });
    else {
      const c = view.card;
      credit.push(makeVariant('credit_card', {
        product: productOf('credit_card'), amount, ...c, typicalFree,
        lines: [...CREDIT_LINES, c.noOverpay ? 'scenario.card.free' : c.plan.withinGrace ? 'scenario.card.nointerest' : 'scenario.card.interest',
          'scenario.card.late', 'scenario.card.grace_on', 'scenario.card.min', 'scenario.card.next', ...CREDIT_TAIL],
        decision: 'after_application', basis: 'bank',
      }));
    }
  }
  // порядок: без долга — по каталогу, затем кредитные — по возрастанию переплаты в рублях
  credit.sort((a, b) => a.overpay - b.overpay || SCENARIO_VARIANTS.indexOf(a.id) - SCENARIO_VARIANTS.indexOf(b.id));
  const variants = [own, save, keep, ...credit].filter(Boolean);
  return {
    ...head, ok: true, show: true, reasons: [],
    buffer, typicalFree, freeByMonth: view.months.slice(0, R.planMonths + 1),
    // минус в прогнозе и без покупки: о нём — блок «Что можно сделать», покупка его только углубит
    baselineShort: firstNegative(series, addDays(today, 1), series[series.length - 1].date),
    chronic: { flag: chronic, typicalFree: typicalBank, netShort, lowShort, months: history.length },
    variants,
    blocked,
    credit: { offered: credit.length > 0, gate: sortReasons(gate), statementsChecked: !!bankView },
    why: { trigger: 'user', data: ['balance', 'payouts', 'regular_payments', 'daily_spending', ...(saveProduct ? ['savings_terms'] : []), ...(credit.length ? ['credit_terms'] : []), ...(basis === 'bank_statement' ? ['statements'] : [])] },
  };
}

/**
 * Проверка карточки на правила рамки (ТС-2, ТС-4, ТС-14): не меньше двух вариантов и есть «Оставить как есть»,
 * ничего не выбрано заранее, нет признаков «главного» варианта, коды — из каталога, кредитные варианты — после
 * всех остальных и по возрастанию переплаты, у кредитных — ПСК раньше ставки, обязательные строки, решение банка
 * после заявки, ссылка на условия. Пустой массив — карточка подходит. Карточку, которую не показываем, не проверяем.
 */
export function checkScenario(sc) {
  if (!sc || !Array.isArray(sc.variants)) return ['no_variants'];
  const out = [];
  if (sc.show === false) return out;
  const v = sc.variants;
  if (v.length < 2) out.push('fewer_than_two');
  if (!v.some((x) => x.id === 'keep')) out.push('no_keep');
  if (sc.selected != null) out.push('preselected');
  if (!(sc.lines || []).includes('scenario.note.calc')) out.push('no_note_calc');
  for (const x of v) {
    if (!SCENARIO_VARIANTS.includes(x.id) || VARIANT_KIND[x.id] !== x.kind) out.push(`unknown:${x.id}`);
    for (const f of FORBIDDEN_FLAGS) if (Object.prototype.hasOwnProperty.call(x, f)) out.push(`flag:${x.id}:${f}`);
    if (x.product && !x.product.deeplink) out.push(`link:${x.id}`);
  }
  const firstCredit = v.findIndex((x) => x.kind === 'credit');
  if (firstCredit >= 0 && v.slice(firstCredit).some((x) => x.kind !== 'credit')) out.push('credit_before_free');
  const credit = v.filter((x) => x.kind === 'credit');
  for (let i = 1; i < credit.length; i++) if (credit[i].overpay < credit[i - 1].overpay) out.push('credit_order');
  for (const c of credit) {
    const L = c.lines || [];
    for (const k of [...CREDIT_LINES, ...CREDIT_TAIL]) if (!L.includes(k)) out.push(`line:${c.id}:${k}`);
    if (L.indexOf('scenario.credit.psk') > L.indexOf('scenario.credit.rate')) out.push(`psk_after_rate:${c.id}`);
    if (c.decision !== 'after_application') out.push(`decision:${c.id}`);
    if (!c.product || !c.product.deeplink) out.push(`link:${c.id}`);
    if (!(c.rateApr >= 0) || !Number.isFinite(c.overpay)) out.push(`cost:${c.id}`);
    if (c.id === 'credit_card' && !(Array.isArray(c.pskRange) && c.ifLate && c.ifLate.graceInterest > 0)) out.push('late_cost:credit_card');
    if (c.id === 'installment' && !(c.options || []).every((o) => Number.isFinite(o.pskPct) && Number.isFinite(o.overpay))) out.push('psk:installment');
  }
  return out;
}

/**
 * Параметры перехода на страницу продукта: только код продукта и выбранная сумма — без даты, сценария и прогноза.
 * Для вариантов без продукта банка — null.
 */
export function productLink(sc, variantId, amount) {
  const v = sc && (sc.variants || []).find((x) => x.id === variantId);
  if (!v || !v.product || !v.product.deeplink) return null;
  const a = Math.round(num(amount, num(v.amount, num(sc.amount))));
  return { route: v.product.deeplink, params: { product: v.product.id, amount: a > 0 ? a : null } };
}

// ---------------------------------------------------------------------
// Частота показа и отказы
// ---------------------------------------------------------------------
/**
 * Состояние частоты: что и когда показывали, отказы подряд, пауза, «Не показывать такие сценарии».
 * saved — сохранённое ранее состояние (тот же формат); без сумм и данных покупки — только коды и даты выплат.
 */
export function scenarioGuard(saved = null) {
  const g = { v: 1, day: null, keys: [], types: {} };
  if (!saved || saved.v !== 1) return g;
  return { v: 1, day: isDate(saved.day) ? saved.day : null, keys: Array.isArray(saved.keys) ? saved.keys.filter((k) => typeof k === 'string') : [], types: { ...(saved.types || {}) } };
}
const typeState = (g, type) => ({ declines: 0, pausedUntil: null, off: false, lastKey: null, lastAction: null, ...((g && g.types && g.types[type]) || {}) });
const userTrigger = (t) => t === 'user' || t === 'action';

/**
 * Можно ли показать карточку сценария: не больше одной карточки в день (повтор той же — можно), пауза после двух
 * отказов подряд, «Не показывать такие сценарии», решённый сценарий не повторяется. Сценарий, который клиент
 * открыл сам («Планирую покупку», trigger: 'user'), ограничениям частоты не подчиняется.
 * req: { type, key, date, trigger }. Ответ: { ok, reasons }.
 */
export function scenarioEligibility(guard, req, rules = SCENARIO_RULES) {
  const R = { ...SCENARIO_RULES, ...(rules || {}) };
  if (!req || userTrigger(req.trigger)) return { ok: true, reasons: [] };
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
 * ev: { type, key, date, action, trigger }: shown — показали; accepted — выбрал вариант с продуктом или «Копить»;
 * declined — «Оставить как есть» или «Не сейчас»; dismissed — закрыл без выбора; opt_out — «Не показывать такие
 * сценарии»; opt_in — включил снова в «Мои данные» (снимает и паузу); resume — снял паузу в «Мои данные».
 * Два отказа подряд (declined или dismissed) — пауза pauseDays; выбор варианта обнуляет счётчик.
 * Карточка остаётся той же до решения клиента: показ в другой день окна выплаты — не новая карточка.
 */
export function recordScenario(guard, ev, rules = SCENARIO_RULES) {
  const R = { ...SCENARIO_RULES, ...(rules || {}) };
  const g = guard ? { ...scenarioGuard(guard), keys: [...(guard.keys || [])], types: { ...(guard.types || {}) } } : scenarioGuard();
  if (!ev || !ev.type) return g;
  // сценарий, который клиент открыл сам, не расходует дневной лимит карточек и не копит отказы
  if (userTrigger(ev.trigger) && ev.action !== 'opt_out' && ev.action !== 'opt_in' && ev.action !== 'resume') return g;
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
      if (t.declines >= R.declinesToPause) Object.assign(t, { declines: 0, pausedUntil: addDays(ev.date, R.pauseDays), pausedFrom: ev.date });
      break;
    case 'opt_out':
      t.off = true;
      break;
    case 'opt_in':
      Object.assign(t, { off: false, pausedUntil: null, pausedFrom: null, declines: 0 });
      break;
    case 'resume':
      Object.assign(t, { pausedUntil: null, pausedFrom: null, declines: 0 });
      break;
    default:
      return g;
  }
  g.types[ev.type] = t;
  return g;
}

/** Для «Мои данные»: по каждому виду сценария — выключен ли он, пауза и до какого дня. */
export function scenarioStatus(guard, date) {
  const g = guard || scenarioGuard();
  return Object.keys(g.types || {}).sort().map((type) => {
    const t = typeState(g, type);
    const paused = !!(t.pausedUntil && isDate(date) && date <= t.pausedUntil);
    return { type, off: !!t.off, paused, pausedUntil: paused ? t.pausedUntil : null, reason: paused ? 'declines' : null };
  });
}

// ---------------------------------------------------------------------
// События для метрик: только коды, флаги и корзины сумм (рамка, раздел 5)
// ---------------------------------------------------------------------
const AMOUNT_EDGES = Object.freeze([[5000, 'lt5k'], [15000, '5k_15k'], [50000, '15k_50k'], [150000, '50k_150k'], [500000, '150k_500k']]);
/** Корзины (границы условные): суммы, доли выплаты, срока до желаемой даты покупки. */
export const SCENARIO_BANDS = Object.freeze({
  amount: Object.freeze(['lt5k', '5k_15k', '15k_50k', '50k_150k', '150k_500k', 'ge500k']),
  share: Object.freeze(['lt10', '10_25', '25_50', '50_75', 'ge75']),
  horizon: Object.freeze(['lt1m', '1_3m', '3_6m', '6_12m', 'ge12m']),
});
/** Корзина суммы в рублях: lt5k — до 5 000 ₽, …, ge500k — от 500 000 ₽; 0 и меньше — null. */
export function amountBand(x) {
  const v = num(x, NaN);
  if (!Number.isFinite(v) || v <= 0) return null;
  for (const [edge, code] of AMOUNT_EDGES) if (v < edge) return code;
  return 'ge500k';
}
/** Корзина доли выплаты (0…1): lt10 — меньше 10 %, 10_25, 25_50, 50_75, ge75; 0 и меньше — null. */
export function shareBand(p) {
  const v = num(p, NaN);
  if (!Number.isFinite(v) || v <= 0) return null;
  return v < 0.1 ? 'lt10' : v < 0.25 ? '10_25' : v < 0.5 ? '25_50' : v < 0.75 ? '50_75' : 'ge75';
}
/** Корзина срока от from до желаемой даты to: меньше месяца, 1–3, 3–6, 6–12 месяцев, от года. */
export function horizonBand(from, to) {
  if (!isDate(from) || !isDate(to) || to < from) return null;
  return to < addMonths(from, 1) ? 'lt1m' : to < addMonths(from, 3) ? '1_3m' : to < addMonths(from, 6) ? '3_6m' : to < addMonths(from, 12) ? '6_12m' : 'ge12m';
}

const EVENT_PARAMS = Object.freeze({
  scenario_shown: ['scenario', 'trigger', 'variants', 'amount_band', 'share_band', 'horizon_band', 'basis'],
  scenario_skipped: ['scenario', 'trigger', 'reason', 'basis'],
  scenario_variant: ['scenario', 'variant', 'amount_band'],
  scenario_action: ['scenario', 'variant', 'action'],
  scenario_dismiss: ['scenario', 'how'],
  scenario_optout: ['scenario', 'where'],
  scenario_optin: ['scenario', 'what'],
  scenario_pause: ['scenario', 'days'],
  scenario_card_hidden: ['reason', 'variant'],
});
/** Имена событий сценариев (рамка, раздел 5; scenario_skipped и scenario_optin — предложение в реестр). */
export const SCENARIO_EVENTS = Object.freeze(Object.keys(EVENT_PARAMS));
/** Причина «не показываем» → код события (scenario_skipped, scenario_card_hidden). */
const REASON_EVENT = Object.freeze({
  invalid_input: 'invalid', beyond_forecast: 'invalid', outside_window: 'window',
  opted_out: 'optout', paused: 'paused', daily_limit: 'daily_limit', already_decided: 'decided',
  not_bank_data: 'not_available', no_bank_forecast: 'not_available', no_offers_consent: 'consent', not_available: 'not_available',
  costly_debt: 'debt', forecast_shortfall: 'shortfall', low_free: 'low_free', later_need: 'later_need',
  subscription: 'regular', small_amount: 'small', own_enough: 'own_enough', over_limit: 'not_available', overdue: 'overdue',
  chronic_shortfall: 'chronic', high_load: 'load', long_repayment: 'repay', unaffordable: 'repay',
});
const EVENT_VALUES = Object.freeze({
  scenario: ['payday', 'purchase'],
  trigger: ['advance', 'salary', 'vacation_pay', 'user'],
  variant: ['own', 'save', 'open_savings', 'installment', 'card', 'move', 'keep'],
  variants: ['own', 'save', 'open_savings', 'installment', 'card', 'move', 'keep'],
  action: ['transfer', 'open_terms', 'save_plan', 'keep'],
  how: ['close', 'later'],
  where: ['card', 'data'],
  what: ['optout', 'pause'],
  basis: ['bank', 'bank_statement'],
  reason: [...new Set(Object.values(REASON_EVENT))],
  amount_band: SCENARIO_BANDS.amount,
  share_band: SCENARIO_BANDS.share,
  horizon_band: SCENARIO_BANDS.horizon,
});
/** Код варианта в событиях: кредитная карта — card, открыть новый накопительный счёт — open_savings. */
const eventVariant = (v) => (!v ? null : v.id === 'credit_card' ? 'card' : v.id === 'save' && v.product && v.product.opens ? 'open_savings' : v.id);
const allowed = (k, v) => (v != null && EVENT_VALUES[k] && EVENT_VALUES[k].includes(v) ? v : null);

/**
 * Параметры события сценария для track(name, params): только коды, флаги и корзины — без сумм, дат, введённых
 * значений и текстов; число — только days у scenario_pause. Если расчёт учитывал выписку (basis: bank_statement),
 * корзины — null. sc — результат payoutSavingsScenario или purchaseScenario (или null для событий из «Мои данные»);
 * extra: { scenario, variant (код варианта сценария), amount, action, how, where, what, days, reason }.
 * Ответ: { name, params }; неизвестное имя события — null.
 */
export function scenarioEvent(name, sc = null, extra = {}) {
  const keys = EVENT_PARAMS[name];
  if (!keys) return null;
  const s = sc || {};
  const x = extra || {};
  const scenario = allowed('scenario', s.type) || allowed('scenario', x.scenario);
  const hidden = s.basis === 'bank_statement';
  const variants = s.variants || [];
  const chosen = x.variant ? variants.find((v) => v.id === x.variant) || (SCENARIO_VARIANTS.includes(x.variant) ? { id: x.variant } : null) : null;
  const params = {};
  const put = (k, v) => { if (keys.includes(k)) params[k] = v == null ? null : v; };
  put('scenario', scenario);
  put('trigger', allowed('trigger', s.trigger));
  if (name === 'scenario_shown' || name === 'scenario_skipped') put('basis', allowed('basis', s.basis));
  switch (name) {
    case 'scenario_shown': {
      put('variants', variants.map(eventVariant).filter((c) => allowed('variant', c)).join(',') || null);
      put('amount_band', hidden ? null : amountBand(s.type === 'payday' ? s.canSave : s.amount));
      // доля выплаты — только у дня выплаты, срок до покупки — только у покупки
      if (s.type === 'payday') put('share_band', hidden || !s.payout ? null : shareBand(num(s.canSave) / s.payout.amount));
      if (s.type === 'purchase') put('horizon_band', hidden ? null : horizonBand(s.today, s.date));
      break;
    }
    case 'scenario_skipped':
      put('reason', allowed('reason', REASON_EVENT[(s.reasons || [])[0]]));
      break;
    case 'scenario_variant':
      put('variant', allowed('variant', eventVariant(chosen)));
      put('amount_band', hidden ? null : amountBand(x.amount != null ? x.amount : chosen && chosen.amount != null ? chosen.amount : s.amount));
      break;
    case 'scenario_action':
      put('variant', allowed('variant', eventVariant(chosen)));
      put('action', allowed('action', x.action));
      break;
    case 'scenario_dismiss':
      put('how', allowed('how', x.how));
      break;
    case 'scenario_optout':
      put('where', allowed('where', x.where));
      break;
    case 'scenario_optin':
      put('what', allowed('what', x.what));
      break;
    case 'scenario_pause': {
      const d = Math.round(num(x.days, SCENARIO_RULES.pauseDays));
      put('days', d > 0 && d < 1000 ? d : SCENARIO_RULES.pauseDays);
      break;
    }
    case 'scenario_card_hidden': {
      const b = x.blocked || (s.blocked || []).find((y) => y.id === (x.variant || 'credit_card')) || null;
      put('reason', allowed('reason', REASON_EVENT[x.reason || (b && b.reasons[0])]));
      put('variant', allowed('variant', eventVariant({ id: b ? b.id : x.variant || 'credit_card' })));
      break;
    }
    default:
      break;
  }
  return { name, params };
}

/**
 * События, которые пишет интерфейс, когда сценарий посчитан: показан — scenario_shown и по одному
 * scenario_card_hidden на каждый недопущенный кредитный вариант; не показан (день выплаты) — scenario_skipped.
 */
export function scenarioShownEvents(sc) {
  if (!sc) return [];
  if (!sc.show) return sc.type === 'payday' && !(sc.reasons || []).includes('invalid_input') ? [scenarioEvent('scenario_skipped', sc)] : [];
  return [scenarioEvent('scenario_shown', sc), ...(sc.blocked || []).map((b) => scenarioEvent('scenario_card_hidden', sc, { blocked: b }))];
}

/**
 * Действие клиента в карточке: новое состояние частоты и события для журнала.
 * act: { action: 'transfer' | 'open_terms' | 'save_plan' | 'keep' | 'later' | 'close' | 'opt_out', variant?, amount?, date }.
 * transfer, open_terms, save_plan — выбор варианта (accepted); keep и later — отказ (declined); close — закрыл без
 * выбора (dismissed); opt_out — «Не показывать такие сценарии». Второй отказ подряд добавляет scenario_pause.
 */
export function scenarioAction(guard, sc, act, rules = SCENARIO_RULES) {
  const R = { ...SCENARIO_RULES, ...(rules || {}) };
  const s = sc || {};
  const a = act || {};
  const base = { type: s.type, key: s.key, date: a.date || (s.type === 'purchase' ? s.today : s.date), trigger: s.trigger };
  const events = [];
  let next = guard || scenarioGuard();
  if (a.action === 'opt_out') {
    next = recordScenario(next, { ...base, action: 'opt_out' }, R);
    events.push(scenarioEvent('scenario_optout', s, { where: 'card' }));
    return { guard: next, events };
  }
  const how = { transfer: 'accepted', open_terms: 'accepted', save_plan: 'accepted', keep: 'declined', later: 'declined', close: 'dismissed' }[a.action];
  if (!how) return { guard: next, events };
  if (a.action === 'later' || a.action === 'close') events.push(scenarioEvent('scenario_dismiss', s, { how: a.action }));
  else events.push(scenarioEvent('scenario_action', s, { variant: a.variant || (a.action === 'keep' ? 'keep' : null), action: a.action }));
  const before = typeState(next, s.type);
  next = recordScenario(next, { ...base, action: how }, R);
  const after = typeState(next, s.type);
  if (after.pausedUntil && after.pausedUntil !== before.pausedUntil) events.push(scenarioEvent('scenario_pause', s, { days: R.pauseDays }));
  return { guard: next, events };
}

/**
 * Проверка журнала сценарных событий: только известные события и параметры; значения — коды из списков, флаги
 * и null; число — только days у scenario_pause; корзины — из списков; при basis: bank_statement корзин нет.
 * Принимает события в виде { name, params } и в виде журнала { name, ts, ...параметры }. Пустой массив — порядок.
 */
export function auditScenarioEvents(events) {
  const problems = [];
  for (const e of events || []) {
    if (!e || typeof e.name !== 'string' || !e.name.startsWith('scenario_')) continue;
    const keys = EVENT_PARAMS[e.name];
    if (!keys) { problems.push([e.name, null, 'unknown_event']); continue; }
    const p = e.params && typeof e.params === 'object' ? e.params : Object.fromEntries(Object.entries(e).filter(([k]) => k !== 'name' && k !== 'ts'));
    for (const [k, v] of Object.entries(p)) {
      if (!keys.includes(k)) { problems.push([e.name, k, 'unknown_param']); continue; }
      if (k === 'days') { if (!(Number.isInteger(v) && v > 0 && v < 1000)) problems.push([e.name, k, 'bad_days']); continue; }
      if (v === null || typeof v === 'boolean') continue;
      if (typeof v !== 'string' || !CODE.test(v) || /\d(?:[-.:,_]?\d){9,}/.test(v)) { problems.push([e.name, k, typeof v === 'number' ? 'number' : 'not_code']); continue; }
      const list = EVENT_VALUES[k];
      if (list && (k === 'variants' ? v.split(',') : [v]).some((y) => !list.includes(y))) problems.push([e.name, k, 'not_allowed']);
    }
    if (p.basis === 'bank_statement') for (const k of ['amount_band', 'share_band', 'horizon_band']) if (p[k] != null) problems.push([e.name, k, 'band_with_statement']);
  }
  return problems;
}

// ---------------------------------------------------------------------
// Входы сценариев из состояния модели (данные API банка и прогноз)
// ---------------------------------------------------------------------
const stateMode = (state) => (state.mode === 'statements' ? 'statements' : state.mode === 'manual' ? 'manual' : 'bank');
const stateBasis = (state) => ((state.accounts || []).length ? 'bank_statement' : 'bank');
/** Состояние только с данными банка: без счетов и операций из выписок других банков. */
const bankStateOf = (state) => ({ ...state, accounts: [], stOps: [], stRec: [] });
/** Согласие из состояния: offersConsent и версия текста (без версии — первая). */
const stateConsent = (state) => ({ offers: state.offersConsent === true, version: num(state.offersConsentVersion, 1) });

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
  for (const inc of (ctx.planned && ctx.planned.incomes) || []) if (PAYOUT_SRC.has(inc.kind) && inc.date >= from && inc.date <= to) list.push({ date: inc.date, kind: inc.kind, amount: inc.amount });
  return list.sort(byDate);
}

/** Кредиты клиента в банке, которые действуют в дату date: лимит до выплаты, рассрочка до последнего платежа. */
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
/** Условия накопительного счёта из контекста: ставка — из данных банка; начисление и снятие — из данных или условно. */
function stateSavings(ctx, extra) {
  const a = ctx.saveAccount || {};
  return {
    has: hasSavingsAccount(ctx), balance: num(a.balance), rate: num(a.rate),
    accrual: a.accrual || null, withdrawAnytime: a.withdraw_anytime != null ? !!a.withdraw_anytime : null, ...(extra || {}),
  };
}

/**
 * PayoutInput из состояния модели для дня date (по умолчанию — «сегодня» демо): последняя выплата банка не раньше
 * чем за payoutWindowDays дней. Нет такой выплаты или дата раньше «сегодня» — null.
 * opts: { date, guard, consent, mode, basis, bankState, kinds, debts, savings, rules }; режим, основа прогноза и
 * согласие по умолчанию — из состояния (state.mode, state.accounts, state.offersConsent и offersConsentVersion).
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
  const basis = opts.basis || stateBasis(state);
  const bankState = basis === 'bank_statement' ? opts.bankState || bankStateOf(state) : null;
  const main = seriesFrom(scenarioProjection(state, until), date, ctx.asOf);
  const bank = bankState ? seriesFrom(scenarioProjection(bankState, until), date, ctx.asOf) : null;
  if (!main || (bankState && !bank)) return null;
  const after = list.filter((p) => p.date > date);
  const nextSame = list.find((p) => p.date > payout.date && p.kind === payout.kind && p.kind !== 'vacation_pay') || null;
  return {
    date, payout, nextPayout: after[0] || null, nextSame: nextSame ? { date: nextSame.date, kind: nextSame.kind } : null,
    balance: main.balance, days: main.days,
    bankBalance: bank ? bank.balance : null, bankDays: bank ? bank.days : null,
    spendHistory: ctx.history ? ctx.history.days.map((d) => d.amount) : [],
    savings: stateSavings(ctx, opts.savings),
    debts: opts.debts || activeDebts(state, date),
    consent: opts.consent || stateConsent(state),
    mode: opts.mode || stateMode(state), basis,
    guard: opts.guard || null,
    rules: opts.rules || null,
  };
}

/** Поступления минус списания по месяцам истории операций банка (последние months полных месяцев до today). */
function historyMonths(transactions, today, months) {
  const cur = monthKey(today);
  const sums = new Map();
  for (const t of transactions || []) {
    const mk = monthKey(t.date);
    if (mk >= cur) continue;
    sums.set(mk, (sums.get(mk) || 0) + num(t.amount));
  }
  // остаток перед выплатой из истории остатков банка: в демо его нет (операции демо неполные), на пилоте — из АБС
  return [...sums].sort((a, b) => (a[0] < b[0] ? -1 : 1)).slice(-months).map(([month, net]) => ({ month, net: Math.round(net), lowBeforePayout: null }));
}

/**
 * PurchaseInput из состояния модели: прогноз на год вперёд (и на срок рассрочки или плана по карте после даты
 * покупки плюс месяц), накопительный счёт, предодобренные рассрочка и кредитная карта, доход и платежи по кредитам,
 * история по месяцам. opts: { amount, date, purpose, today, consent, mode, basis, bankState, useSavings, risk, rules };
 * режим, основа прогноза и согласие по умолчанию — из состояния. В режиме «Мои выписки» today передаёт интерфейс
 * (реальная дата устройства), в демо — as_of.
 */
export function purchaseScenarioInput(state, opts = {}) {
  const ctx = state.ctx;
  const R = rulesOf(opts);
  const today = opts.today || ctx.asOf;
  const date = isDate(opts.date) ? opts.date : today;
  const pre = ctx.preapproved || {};
  const ins = pre.installment || null;
  const cl = pre.credit_limit || null;
  const cc = pre.credit_card || null;
  // горизонт: год вперёд и не меньше самого длинного срока рассрочки или плана по карте после покупки плюс месяц
  const term = Math.max(R.planMonths, ...((ins && ins.months) || []).map(Number).filter((m) => m > 0));
  const until = [addDays(today, R.projectionDays), addDays(addMonths(date, term), R.tailDays + 1)].sort().pop();
  const proj = scenarioProjection(state, until);
  const basis = opts.basis || stateBasis(state);
  const bank = basis === 'bank_statement' ? scenarioProjection(opts.bankState || bankStateOf(state), until) : null;
  const s = settingsOf(state);
  const income = Math.round(num(s.gross) * (1 - num(ctx.ndfl, 0.13)));
  const debtPayments = (state.products || []).reduce((sum, p) => {
    if (p.type === 'installment' && p.last_date > today) return sum + num(p.monthly);
    if (p.type === 'limit' && p.date <= today && today < p.payday) return sum + num(p.limit) + num(p.cost);
    return sum;
  }, 0);
  const instRate = ins ? (ins.rate_apr != null ? ins.rate_apr : cl ? cl.rate_apr : null) : null;
  return {
    today, amount: opts.amount, date, purpose: opts.purpose || 'purchase',
    balance: proj.opening, days: proj.days,
    bankBalance: bank ? bank.opening : null, bankDays: bank ? bank.days : null,
    spendHistory: ctx.history ? ctx.history.days.map((d) => d.amount) : [],
    savings: stateSavings(ctx, opts.savings),
    useSavings: !!opts.useSavings,
    products: {
      installment: ins && instRate != null ? { maxAmount: ins.max_amount, months: ins.months, rateApr: instRate, pskPct: ins.psk_pct != null ? ins.psk_pct : null, conditional: ins.rate_apr == null } : null,
      card: cc ? {
        limit: cc.amount != null ? cc.amount : cc.limit, rateApr: cc.rate_apr, graceDays: cc.grace_days, pskRange: cc.psk_range || null,
        serviceFee: cc.service_fee || 0, minPaymentPct: cc.min_payment_pct, minPaymentMin: cc.min_payment_min, graceOn: cc.grace_on, conditional: !!cc.conditional,
      } : cl ? { limit: cl.amount, rateApr: cl.rate_apr, ...DEMO_CARD, pskRange: null, conditional: true } : null,
    },
    risk: { overdue12m: false, debtPayments, income, ...(opts.risk || {}) },
    history: historyMonths(ctx.transactions, today, R.chronicMonths),
    consent: opts.consent || stateConsent(state),
    mode: opts.mode || stateMode(state), basis,
    rules: opts.rules || null,
  };
}
