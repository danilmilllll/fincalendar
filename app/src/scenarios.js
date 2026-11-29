// =====================================================================
// Финкалендарь — сценарии «что будет, если…» на данных клиента. Чистые функции: без DOM, даты устройства,
// случайных чисел и глобального состояния — одинаковый вход всегда даёт одинаковый результат.
//   · День выплаты (payday): сколько нужно до следующей выплаты и сколько из выплаты можно отложить
//     на накопительный счёт. Доля — из прогноза клиента, а не фиксированная.
//   · «Планирую покупку» (purchase): свои деньги — к желаемой дате или с даты, когда их хватит, копить к дате,
//     пока не решать, кредит на покупку, кредитная карта — и как каждый вариант меняет остаток и свободные деньги
//     в следующие месяцы.
//   · Частота показа и решения клиента; события для метрик — коды и корзины, без точных сумм и дат.
// Сценарий — расчёт, а не совет и не реклама: не меньше двух вариантов, один из них ничего не меняет (keep);
// ничего не выбрано заранее; сумму и решение выбирает клиент; продукт банка — один из равных вариантов, ссылка
// ведёт на страницу продукта с полными условиями.
// Входы и выходы, пороги и допущения — docs/tech/scenarios.md; правила (СЦ) и тесты (ТС) —
// docs/security/scenarios-compliance.md; тексты строк — docs/analytics/data-protection.md, 9.4–9.5;
// тесты — app/test/scenarios.test.mjs.
// =====================================================================
import { RULES, addDays, diffDays, addMonths, monthKey, shiftMonth, daysInMonth, forecast, payouts, settingsOf, installmentTerms, basisOf, bankOnly, savingsBalance, walletIn } from './model.js';

/**
 * Пороги сценариев (все условные, банк задаёт свои на пилоте — docs/tech/scenarios.md, раздел 8).
 * Свои значения можно передать во входе сценария: input.rules — частичный объект поверх этих.
 */
export const SCENARIO_RULES = Object.freeze({
  // день выплаты (СЦ-15, СЦ-19 – СЦ-22, СЦ-38)
  payoutWindowDays: 2,    // карточка — в день выплаты и ещё два дня, потом исчезает
  bufferMin: 3000,        // запас на карте — не меньше 3 000 ₽…
  bufferQuantile: 0.9,    // …и не меньше, чем траты за такой же срок бывали выше прогноза (90-й перцентиль истории)
  bufferStep: 100,        // запас — вверх до 100 ₽
  saveStep: 1000,         // шаг суммы «можно отложить» и ползунка (как у «Отложить из отпускных»)
  minSaveAmount: 3000,    // можно отложить меньше 3 000 ₽…
  minSaveShare: 0.1,      // …или меньше 10 % выплаты — карточки нет
  vacationShare: RULES.incomeShare, // из отпускных — не больше половины: траты в отпуске прогноз по обычным дням не видит
  checkDays: 31,          // окно, если следующей выплаты того же вида в прогнозе нет (отпускные)
  shortfallDays: 45,      // минус в прогнозе на 45 дней — карточки нет, клиент видит нехватку
  upcomingDays: 92,       // крупные платежи дальше окна расчёта — на 92 дня от дня выплаты
  upcomingMin: RULES.bigPayment, // «крупный платёж» — от 50 000 ₽, как в правилах предложений
  monthDays: 30,          // «в месяц» для дохода на счёте с начислением на остаток каждого дня
  consentVersion: 2,      // продукты банка в сценариях — при согласии на предложения версии 2
  // покупка (СЦ-25 – СЦ-29, СЦ-37)
  creditMinAmount: RULES.bigPayment, // кредит — к покупке от 50 000 ₽, как к крупному платежу
  maxLoad: 0.5,           // оценка нагрузки календаря выше 50 % дохода — кредитного варианта нет
  shortTermMonths: 3,     // короткий срок возврата по карте и окно нехватки — три месяца с даты покупки
  overdueMonths: 12,      // просрочки по кредитам банка — за 12 месяцев (признак приходит из данных банка)
  projectionDays: 365,    // прогноз для покупки — не меньше года вперёд
  maxPurchaseDays: 730,   // желаемая дата — не дальше двух лет
  maxPurchaseAmount: 100000000,
  tailDays: 31,           // после даты покупки прогноз продолжается хотя бы месяц; запас покупки — за 31 день
  planStep: 100,          // шаг взносов «копить» и платежей плана по карте
  planMonths: 12,         // план возврата по карте — не дальше 12 месяцев
  typicalMonths: 6,       // «обычно свободно» — медиана ближайших шести полных месяцев прогноза
  chronicMonths: 3,       // хроническая нехватка: списаний больше поступлений в двух из трёх последних месяцев
  chronicShort: 2,
  waitMin: 50000,         // меньше 50 000 ₽ срока ожидания нет (правовая рамка, 2.5); у карты к покупке лимит не меньше creditMinAmount
  waitLimit: 200000,      // от waitMin до 200 000 ₽ включительно — через 4 часа, больше — через 48 (СЦ-37, creditWaitHours)
  waitHoursSmall: 4,
  waitHoursLarge: 48,
  // частота (СЦ-14 – СЦ-17)
  cardsPerDay: 1,         // по событию — не больше одной карточки сценария в день
  declinesToPause: 2,     // два отказа подряд — пауза
  pauseDays: 30,
  decidedDays: 62,        // решённые выплаты хранятся два месяца: дольше они не нужны
});

/**
 * Кредитная карта, если её условий нет в данных банка (client.preapproved.credit_card): лимит и ставку берём у
 * предодобренного кредитного лимита, остальное условно: льготный период 50 дней на покупки, без платы за
 * обслуживание, минимальный платёж 5 % долга, не меньше 500 ₽; диапазон ПСК — равен ставке. В демо-данных условия
 * карты те же и помечены conditional: true; на пилоте их передаёт банк, и пометка «условно» снимается.
 */
export const DEMO_CARD = Object.freeze({ graceDays: 50, serviceFee: 0, minPaymentPct: 0.05, minPaymentMin: 500, graceOn: 'purchases' });

/** Накопительный счёт без правил начисления и снятия в данных банка: ставка — accounts[].rate, начисление и снятие — условно. */
export const DEMO_SAVINGS = Object.freeze({ accrual: 'daily', withdrawAnytime: true });

/** Страницы продуктов внутри приложения банка: ссылка открывает условия, а не заявку (СЦ-6). */
export const SCENARIO_LINKS = Object.freeze({
  savings_account: 'products/savings-account',
  installment: 'products/installment',
  credit_card: 'products/credit-card',
});

/** Виды сценариев: день выплаты и «Планирую покупку». */
export const SCENARIO_TYPES = Object.freeze(['payday', 'purchase']);

/**
 * Закрытый каталог вариантов (СЦ-10): keep — оставить как есть, пока не решать; own — свои деньги; move — перенести
 * покупку на дату, когда своих денег хватит; save — отложить или копить (на свой или новый накопительный счёт, без
 * продукта банка — на карте); installment — кредит банка на покупку с переплатой (код продукта; в текстах — «кредит»); credit_card — кредитная карта банка.
 */
export const SCENARIO_VARIANTS = Object.freeze(['keep', 'own', 'move', 'save', 'installment', 'credit_card']);
const VARIANT_KIND = Object.freeze({ keep: 'free', own: 'free', move: 'free', save: 'savings', installment: 'credit', credit_card: 'credit' });
const CREDIT_IDS = Object.freeze(['installment', 'credit_card']);
/** Порядок показа вариантов без долга (СЦ-3); кредитные — после них, по возрастанию переплаты. */
const PAYDAY_ORDER = Object.freeze(['save', 'keep']);
const PURCHASE_FREE_ORDER = Object.freeze(['own', 'move', 'save', 'keep']);
/** Признаков «главного» варианта нет: варианты равного веса, ничего не выбрано заранее (СЦ-3, СЦ-4). */
const FORBIDDEN_FLAGS = Object.freeze(['primary', 'recommended', 'default', 'selected', 'highlight', 'best']);

/**
 * Коды причин «не показываем». Порядок — порядок показа (docs/analytics/data-protection.md, 9.5): у кредитных
 * вариантов строка scenario.credit.none называет первую причину — сначала данные, режим и согласие, потом сама
 * покупка и продукт, потом прогноз и нагрузка.
 */
export const SCENARIO_REASONS = Object.freeze([
  'invalid_input', 'outside_window', 'beyond_forecast',                     // вход
  'opted_out', 'paused', 'daily_limit', 'already_decided',                  // частота и решения клиента
  'not_bank_data', 'statement_basis', 'no_bank_forecast', 'no_offers_consent', // данные, режим, согласие
  'subscription', 'small_amount', 'own_enough', 'not_available', 'over_limit', // сама покупка и продукт
  'costly_debt', 'forecast_shortfall', 'low_free', 'later_need',            // прогноз (день выплаты и покупка)
  'chronic_shortfall', 'long_repayment', 'unaffordable', 'high_load', 'overdue', // нагрузка и история
]);
/**
 * Без данных банка, без прогноза только по данным банка и без согласия на предложения других причин не называем
 * и в журнал не пишем (СЦ-39): такая причина всегда единственная, кредитные условия не считаются.
 */
const EXCLUSIVE_REASONS = Object.freeze(['not_bank_data', 'statement_basis', 'no_bank_forecast', 'no_offers_consent']);

/** Причина, по которой кредита на покупку или карты в расчёте нет → ключ текста {reason} строки scenario.credit.none. */
export const CREDIT_NONE_LINES = Object.freeze({
  not_bank_data: 'scenario.credit.none.bank_data',
  statement_basis: 'scenario.credit.none.statement',
  no_bank_forecast: 'scenario.credit.none.bank_forecast',
  subscription: 'scenario.credit.none.subscription',
  small_amount: 'scenario.credit.none.small',
  own_enough: 'scenario.credit.none.own',
  not_available: 'scenario.credit.none.na',
  over_limit: 'scenario.credit.none.limit',
  forecast_shortfall: 'scenario.credit.none.shortfall',
  chronic_shortfall: 'scenario.credit.none.chronic',
  long_repayment: 'scenario.credit.none.repay',
  unaffordable: 'scenario.credit.none.unaffordable',
  high_load: 'scenario.credit.none.load',
  overdue: 'scenario.credit.none.overdue',
});

/**
 * Строки, тексты которых задаёт дизайн сценариев (data-protection.md, 9.5: варианты на свои деньги, кнопки):
 * own, move, move.beyond, save.plan, save.reserve; «Пока не решать» у покупки; кнопка «Открыть накопительный счёт»;
 * «Почему я это вижу» расчёта покупки в «Мои выписки», где прогноз не по данным банка.
 */
export const SCENARIO_DESIGN_LINES = Object.freeze([
  'scenario.own', 'scenario.move', 'scenario.move.beyond', 'scenario.save.plan', 'scenario.save.reserve',
  'scenario.keep.purchase', 'scenario.keep.effect_low', 'scenario.save.open', 'scenario.why.purchase.statements',
]);

/** Все ключи строк, которые может вернуть модуль (lines у сценария и вариантов, none у скрытых вариантов). */
export const SCENARIO_LINE_KEYS = Object.freeze([
  'scenario.note.calc', 'scenario.keep', 'scenario.keep.effect', 'scenario.later', 'scenario.optout',
  'scenario.why.title', 'scenario.why.payday', 'scenario.why.purchase', 'scenario.why.statement', 'scenario.why.statement_on',
  'scenario.save.share', 'scenario.save.rate', 'scenario.save.accrual.daily', 'scenario.save.accrual.min',
  'scenario.save.withdraw', 'scenario.save.upcoming', 'scenario.save.action', 'scenario.save.terms', 'purchase.privacy',
  'scenario.credit.psk', 'scenario.credit.rate', 'scenario.credit.study', 'scenario.credit.risk',
  'scenario.credit.decision', 'scenario.credit.terms', 'scenario.inst.terms', 'scenario.inst.next',
  'scenario.card.free', 'scenario.card.nointerest', 'scenario.card.interest', 'scenario.card.late',
  'scenario.card.grace_on', 'scenario.card.grace_break', 'scenario.card.min', 'scenario.card.typical',
  'scenario.card.next', 'scenario.card.wait', 'scenario.credit.none', ...Object.values(CREDIT_NONE_LINES),
  'consent.offers.off_hint', 'consent.offers.update', 'consent.offers.update_btn',
  ...SCENARIO_DESIGN_LINES,
]);

const CREDIT_REQUIRED = Object.freeze(['scenario.credit.psk', 'scenario.credit.rate', 'scenario.credit.study', 'scenario.credit.risk', 'scenario.credit.decision', 'scenario.credit.terms']);
const CARD_REQUIRED = Object.freeze(['scenario.card.min', 'scenario.card.typical', 'scenario.card.next', 'scenario.card.wait']);
/** У кредитной карты ровно одна строка стоимости (9.5). */
const CARD_COST_LINES = Object.freeze(['scenario.card.free', 'scenario.card.nointerest', 'scenario.card.interest']);
const INSTALLMENT_REQUIRED = Object.freeze(['scenario.inst.terms', 'scenario.inst.next']);
const INSTALLMENT_LINES = Object.freeze(['scenario.credit.psk', 'scenario.credit.rate', 'scenario.inst.terms', 'scenario.inst.next',
  'scenario.credit.study', 'scenario.credit.risk', 'scenario.credit.decision', 'scenario.credit.terms']);

/**
 * Слова, которых нет в текстах сценариев: сценарий показывает расчёт, а не советует и не продаёт (СЦ-5, СЦ-9,
 * СЦ-12; стоп-лист app/copy.md, раздел 16). Основы слов («рекоменд», «гарантир») ловят все формы; совпадение —
 * с начала слова, без учёта регистра, «ё» = «е».
 */
export const SCENARIO_STOP_WORDS = Object.freeze([
  'рекоменд', 'советуем', 'советую', 'вам стоит', 'вам следует', 'вам нужно', 'стоит взять', 'лучш', 'оптимальн',
  'правильн', 'выгодн', 'успейте', 'только сегодня', 'спешите', 'не упустите', 'уникальн', 'эксклюзивн',
  'специально для вас', 'мгновенно', 'всего за', 'гарантир', 'без риска', 'одобрен', 'одобрим', 'предодобрен',
  'уже ждет', 'деньги до зарплаты', 'легко и быстро',
]);
/** Рядом с кредитом нет слов «сейчас», «сегодня же», «сразу» (СЦ-37). */
export const CREDIT_STOP_WORDS = Object.freeze(['сейчас', 'сегодня же', 'сразу']);
const foldText = (s) => String(s == null ? '' : s).toLowerCase().replace(/ё/g, 'е');
const wordRe = (w) => new RegExp(`(?:^|[^а-яa-z0-9])${foldText(w).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`);
const STOP_RES = Object.freeze(SCENARIO_STOP_WORDS.map(wordRe));
const CREDIT_RES = Object.freeze(CREDIT_STOP_WORDS.map(wordRe));

/**
 * Стоп-слова и «!» в тексте сценария. opts.credit — текст кредитного варианта: проверяются и CREDIT_STOP_WORDS.
 * Пустой массив — текст подходит (ТС-3).
 */
export function wordingIssues(text, opts = {}) {
  const t = foldText(text);
  const out = SCENARIO_STOP_WORDS.filter((w, i) => STOP_RES[i].test(t));
  if (opts && opts.credit) out.push(...CREDIT_STOP_WORDS.filter((w, i) => CREDIT_RES[i].test(t)));
  if (t.includes('!')) out.push('!');
  return out;
}

// ---------------------------------------------------------------------
// Общие помощники
// ---------------------------------------------------------------------
const PAYOUT_KINDS = Object.freeze(['salary', 'advance', 'vacation_pay']);
const PAYOUT_SRC = new Set(PAYOUT_KINDS);
const ISO = /^\d{4}-\d{2}-\d{2}$/;
const CODE = /^[a-z0-9_:.,-]{1,64}$/;
const isDate = (s) => typeof s === 'string' && ISO.test(s);
/** Число из значения; null, undefined, пустая строка и не число — dflt. */
const num = (x, dflt = 0) => (x != null && x !== '' && Number.isFinite(+x) ? +x : dflt);
const floorStep = (x, step) => Math.floor(x / step + 1e-9) * step;
const ceilStep = (x, step) => Math.ceil(x / step - 1e-9) * step;
const rulesOf = (input) => ({ ...SCENARIO_RULES, ...((input && input.rules) || {}) });
const byDate = (a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0);
const pct = (part, whole) => (whole > 0 ? Math.round((100 * part) / whole) : 0);
const ratio = (x) => Math.round(x * 1000) / 1000;
const pctOf = (rate) => Math.round(num(rate) * 100000) / 1000;
const pad2 = (n) => String(n).padStart(2, '0');
const monthLen = (mk) => daysInMonth(+mk.slice(0, 4), +mk.slice(5, 7));
const lastDayOf = (mk) => `${mk}-${pad2(monthLen(mk))}`;
const codeOf = (x) => (typeof x === 'string' && CODE.test(x) ? x : null);
const hasOwn = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
/** Режим данных: bank — данные банка; statements — «Мои выписки»; manual — ручной ввод. */
const modeOf = (m) => (m === 'statements' || m === 'manual' ? m : 'bank');
const basisCode = (b) => (b === 'bank_statement' ? 'bank_statement' : 'bank');
/** Согласие на предложения действует для сценариев, если оно дано и его версия не ниже consentVersion (2.2). */
const consentOf = (c, R) => !!(c && c.offers === true && num(c.version, 1) >= R.consentVersion);
/** Строка вместо кредитных вариантов без согласия: у согласия версии 1 — предложение обновить его (9.4). */
const consentHintOf = (c, R) => (c && c.offers === true && num(c.version, 1) < R.consentVersion ? 'consent.offers.update' : 'consent.offers.off_hint');
/** Продукт варианта: код и адрес страницы с полными условиями. */
const productOf = (id, extra = {}) => ({ id, deeplink: SCENARIO_LINKS[id], ...extra });
/** Диапазон ПСК из условий продукта: [от, до] в % годовых; неверный — null. */
function validRange(r) {
  if (!Array.isArray(r) || r.length !== 2) return null;
  const a = num(r[0], NaN), b = num(r[1], NaN);
  return Number.isFinite(a) && Number.isFinite(b) && a >= 0 && a <= b ? [a, b] : null;
}

/** Причины без повторов в порядке показа; причина из EXCLUSIVE_REASONS остаётся единственной (СЦ-39). */
function sortReasons(list) {
  const uniq = [...new Set((list || []).filter((r) => SCENARIO_REASONS.includes(r)))];
  const ex = EXCLUSIVE_REASONS.find((r) => uniq.includes(r));
  if (ex) return [ex];
  return uniq.sort((a, b) => SCENARIO_REASONS.indexOf(a) - SCENARIO_REASONS.indexOf(b));
}

function medianOf(xs) {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const h = s.length >> 1;
  return s.length % 2 ? s[h] : (s[h - 1] + s[h]) / 2;
}
/** q-квантиль без интерполяции: наименьшее значение, не меньше которого доля q выборки. */
function quantileOf(xs, q) {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.ceil(q * s.length) - 1))];
}

/**
 * Вариант из закрытого каталога. Код вне каталога или признак «главного» варианта — ошибка построения карточки
 * (ТС-14): так ни интерфейс, ни правка модуля не добавят инвестиционный продукт или «рекомендованный» вариант.
 * available — вариант можно выбрать (по умолчанию да); недоступный кредитный вариант остаётся в списке с причинами.
 */
export function makeVariant(id, fields = {}) {
  if (!SCENARIO_VARIANTS.includes(id)) throw new Error(`Сценарий: варианта «${String(id)}» нет в каталоге`);
  for (const f of FORBIDDEN_FLAGS) if (hasOwn(fields, f)) throw new Error(`Сценарий: у варианта «${id}» не может быть признака «${f}»`);
  return { ...fields, id, kind: VARIANT_KIND[id], available: fields.available !== false };
}

/**
 * Срок, раньше которого деньги по кредитному лимиту или новой карте не будут доступны (ст. 7 ч. 9.3–9.4 закона
 * о потребительском кредите; правовая рамка, 2.5; СЦ-37): лимит меньше 50 000 ₽ — срока нет (0, строки нет);
 * от 50 000 до 200 000 ₽ включительно — 4 часа; больше 200 000 ₽ — 48 часов. Считается по итоговому лимиту.
 */
export function creditWaitHours(limit, rules = SCENARIO_RULES) {
  const R = { ...SCENARIO_RULES, ...(rules || {}) };
  const v = num(limit, NaN);
  if (!(v >= R.waitMin)) return 0;
  return v <= R.waitLimit ? R.waitHoursSmall : R.waitHoursLarge;
}

// ---------------------------------------------------------------------
// Расчёты на прогнозе остатка по дням
// ---------------------------------------------------------------------
/**
 * Запас на карте за окно из days дней (СД-1): насколько траты за такой же срок бывали выше прогноза —
 * 90-й перцентиль сумм трат за скользящие окна той же длины по истории минус прогноз трат за окно, —
 * но не меньше bufferMin; вверх до 100 ₽. history — траты по дням за 90 дней (₽), planned — прогноз трат за окно.
 */
export function spendBuffer(history, days, planned, rules = SCENARIO_RULES) {
  const R = { ...SCENARIO_RULES, ...(rules || {}) };
  const xs = Array.isArray(history) ? history.map((x) => num(x, NaN)).filter((x) => Number.isFinite(x)) : [];
  const plan = Math.max(0, num(planned));
  const n = Math.round(num(days));
  let extra = 0;
  if (n > 0 && xs.length >= n) {
    const sums = [];
    let s = 0;
    for (let i = 0; i < xs.length; i++) {
      s += xs[i];
      if (i >= n) s -= xs[i - n];
      if (i >= n - 1) sums.push(s);
    }
    extra = quantileOf(sums, R.bufferQuantile) - plan;
  }
  return ceilStep(Math.max(R.bufferMin, extra), R.bufferStep);
}

/** Ряд остатков: сегодня (конец дня — balance) и дни прогноза после сегодняшнего. */
function seriesOf(today, balance, days) {
  const out = [{ date: today, balance: num(balance), spend: 0, events: [] }];
  for (const d of days || []) if (d && isDate(d.date) && d.date > today) out.push({ date: d.date, balance: num(d.balance), spend: num(d.spend), events: d.events || [] });
  return out.sort(byDate);
}

/** Минимум ряда от каждого дня до конца прогноза: [{ value, date }]; shift прибавляется к остатку. */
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
/** Дни выплат в ряду (зарплата, аванс, отпускные; в «Мои выписки» — регулярные поступления): индексы. */
function payoutIndexes(series) {
  const out = [];
  series.forEach((d, i) => { if ((d.events || []).some(isPayoutEvent)) out.push(i); });
  return out;
}

/**
 * Свободные деньги по месяцам: на сколько вырос или упал остаток карты за месяц по прогнозу (поступления минус
 * платежи и обычные траты). Текущий месяц — с сегодняшнего дня; full — в прогнозе весь месяц.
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
// Доход на накопительном счёте (СЦ-8, СЦ-22, СЦ-23)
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
 * monthly_min — на минимальный остаток месяца: деньги, переведённые в середине месяца, приносят доход со
 * следующего календарного месяца; считаются только месяцы, которые целиком закончились к дате to.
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

/** Доход на счёте за [from, to] по правилу начисления savings ({ rate, accrual }) — до рубля, до НДФЛ (ТС-5). */
export function depositInterest(amount, from, to, savings = {}) {
  return Math.round(rawInterest(amount, from, to, savings));
}

/** Доход «в месяц»: на остаток каждого дня — за monthDays дней; на минимальный остаток — за первый полный месяц. */
function monthInterest(amount, from, sav, monthDaysN) {
  if (sav && sav.accrual === 'monthly_min') {
    const mk = shiftMonth(monthKey(from), 1);
    return { month: mk, amount: Math.round(rawInterest(amount, from, lastDayOf(mk), sav)) };
  }
  return { month: null, amount: Math.round(rawInterest(amount, from, addDays(from, monthDaysN), sav)) };
}

/** Доход на сумме amount с даты from до следующей выплаты того же вида (until) и в месяц. */
function interestOf(amount, from, until, sav, R) {
  const m = monthInterest(amount, from, sav, R.monthDays);
  return {
    rate: sav.rate, accrual: sav.accrual, conditional: sav.conditional, until, days: diffDays(from, until),
    amount: depositInterest(amount, from, until, sav), perMonth: m.amount, month: m.month,
  };
}

/**
 * Строки варианта «отложить» (СЦ-8, СЦ-22 – СЦ-24): на счёте — ставка, правило начисления, снятие; у нового счёта —
 * ссылка на условия; без продукта банка — scenario.save.reserve, без ставки и ссылки.
 */
function saveLines(sav, product, payday) {
  if (!product) return payday ? ['scenario.save.reserve', 'scenario.save.share'] : ['scenario.save.plan', 'scenario.save.reserve'];
  return [
    payday ? 'scenario.save.share' : 'scenario.save.plan',
    'scenario.save.rate',
    sav.accrual === 'monthly_min' ? 'scenario.save.accrual.min' : 'scenario.save.accrual.daily',
    ...(sav.withdrawAnytime && sav.accrual === 'daily' ? ['scenario.save.withdraw'] : []),
    ...(product.opens ? ['scenario.save.terms'] : []),
    ...(payday ? [product.opens ? 'scenario.save.open' : 'scenario.save.action'] : []),
  ];
}

// ---------------------------------------------------------------------
// День выплаты: «можно отложить» (СЦ-19 – СЦ-24, СЦ-35, СЦ-38)
// ---------------------------------------------------------------------
/** Расчёт дня выплаты на одном ряду прогноза (общем или только по данным банка). */
function payoutCore(inp, R, balance, rawDays) {
  const p = inp.payout;
  const date = isDate(inp.date) ? inp.date : p.date;
  const kind = p.kind;
  const amount = Math.round(num(p.amount));
  const days = (rawDays || []).filter((d) => d && isDate(d.date) && d.date >= date)
    .map((d) => ({ date: d.date, balance: num(d.balance), spend: num(d.spend), events: d.events || [] })).sort(byDate);
  const next = inp.nextPayout && isDate(inp.nextPayout.date) && inp.nextPayout.date > date ? inp.nextPayout : null;
  const end1 = next ? addDays(next.date, -1) : addDays(date, R.checkDays);
  const same = inp.nextSame && isDate(inp.nextSame.date) && inp.nextSame.date > date ? inp.nextSame.date : null;
  const end2 = [same || addDays(date, R.checkDays), end1].sort().pop();
  // выплата сегодня — она в событиях первого дня ряда; остаток на начало ряда — до неё
  const payoutToday = days.length > 0 && days[0].date === p.date;
  const start = Math.round(num(balance) + (payoutToday ? amount : 0));
  // день показа в ряду — его конец дня уже в ряду; иначе (сегодня демо) start — это и есть конец сегодняшнего дня
  const first = !days.length || days[0].date > date ? { date, balance: start } : null;
  let obligations = 0, spending = 0, inflows = 0, n1 = 0, skipped = false, lowNext = first, low = first;
  const items = [];
  for (const d of days) {
    if (d.date > end2) break;
    if (!low || d.balance < low.balance) low = { date: d.date, balance: Math.round(d.balance) };
    if (d.date > end1) continue;
    n1++;
    spending += Math.max(0, d.spend);
    for (const e of d.events) {
      const a = num(e.amount);
      if (payoutToday && !skipped && d.date === p.date && e.src === kind && a > 0) { skipped = true; continue; }
      if (a < 0) {
        obligations += -a;
        items.push({ date: d.date, amount: Math.round(-a), src: codeOf(e.src) || 'other', id: codeOf(e.recurringId || e.billId || e.manualId || e.productId) });
      } else if (a > 0) inflows += a;
    }
    if (!lowNext || d.balance < lowNext.balance) lowNext = { date: d.date, balance: Math.round(d.balance) };
  }
  if (!lowNext) lowNext = { date, balance: start };
  if (!low) low = lowNext;
  obligations = Math.round(obligations);
  spending = Math.round(spending);
  inflows = Math.round(inflows);
  const buffer = spendBuffer(inp.spendHistory, n1, spending, R);
  const needTotal = obligations + spending + buffer;
  const free = start + inflows - needTotal;
  const safe = low.balance - buffer;
  const shortfall = firstNegative(days, date, addDays(date, R.shortfallDays));
  const cap = kind === 'vacation_pay' ? floorStep(amount * R.vacationShare, R.saveStep) : amount;
  const limits = [['until_next', free], ['later', safe], [kind === 'vacation_pay' ? 'vacation_half' : 'payout', cap]];
  const [limitedBy, raw] = limits.reduce((m, x) => (x[1] < m[1] ? x : m));
  const canSave = Math.max(0, floorStep(raw, R.saveStep));
  // крупные платежи после следующей выплаты того же вида, но в ближайшие 92 дня от дня выплаты (СЦ-38)
  const upcoming = [];
  const upTo = addDays(p.date, R.upcomingDays);
  for (const d of days) {
    if (d.date <= end2) continue;
    if (d.date > upTo) break;
    for (const e of d.events) {
      const a = -num(e.amount);
      if (a >= R.upcomingMin) upcoming.push({ date: d.date, amount: Math.round(a), src: codeOf(e.src) || 'other', id: codeOf(e.billId || e.recurringId || e.productId) });
    }
  }
  // окно 3 (дизайн сценариев, 4.2): до дня перед первой выплатой после последнего платежа от 50 000 ₽ в те же 92 дня.
  // Если оно длиннее окна 2, «по прогнозу свободно» оставляет на карте деньги и на этот платёж (suggested)
  let big = null;
  for (const d of days) {
    if (d.date > upTo) break;
    for (const e of d.events) if (-num(e.amount) >= R.upcomingMin) big = { date: d.date, amount: Math.round(-num(e.amount)) };
  }
  let end3 = null, lowUp = null;
  if (big && days.length) {
    const after = days.find((d) => d.date > big.date && d.events.some(isPayoutEvent));
    const e3 = after ? addDays(after.date, -1) : days[days.length - 1].date;
    if (e3 > end2) {
      end3 = e3;
      lowUp = first;
      for (const d of days) {
        if (d.date > end3) break;
        if (!lowUp || d.balance < lowUp.balance) lowUp = { date: d.date, balance: Math.round(d.balance) };
      }
    }
  }
  const suggested = lowUp ? Math.max(0, Math.min(canSave, floorStep(lowUp.balance - buffer, R.saveStep))) : canSave;
  return { next, same, end1, end2, end3, start, n1, obligations, spending, inflows, items, buffer, needTotal, free, lowNext, low, lowUp, big: lowUp ? big : null, safe, shortfall, limitedBy, canSave, suggested, upcoming };
}

/**
 * Сценарий дня выплаты (зарплата, аванс, отпускные — по данным банка):
 *   нужно до следующей выплаты = обязательные платежи + обычные траты + запас — до дня перед ближайшей выплатой;
 *   свободно = остаток после выплаты + другие поступления до этого дня − нужно;
 *   можно отложить (canSave, верх ползунка) = меньшее из «свободно», «самый низкий остаток до следующей выплаты того же
 *   вида − запас» и самой выплаты (у отпускных — половины), вниз до 1 000 ₽;
 *   по прогнозу свободно (suggested — заголовок и начальная позиция ползунка) = меньшее из canSave и «самый низкий
 *   остаток окна 3 − запас»: если в 92 дня есть платёж от 50 000 ₽, после которого окно 2 кончается раньше следующей
 *   выплаты, деньги на него остаются на карте. Доля от выплаты — справочно, от suggested.
 * Варианты — save, keep (СЦ-3). save — на свой накопительный счёт (без согласия), на новый (только с согласием
 * версии 2) или, без счёта и согласия, без продукта банка: сколько можно не трогать до следующей выплаты
 * (scenario.save.reserve — ни счёта, ни ставки, ни ссылки; СЦ-24).
 * Не показываем (reasons): выплата вне окна показа; частота и решения клиента (guard); режим не «данные банка»; нет
 * прогноза только по данным банка при выписке; долг в банке дороже ставки счёта; минус в прогнозе на 45 дней; можно
 * отложить или по прогнозу свободно меньше 3 000 ₽ или 10 % выплаты (low_free — мало свободных денег, later_need —
 * они понадобятся позже). Если прогноз учитывает выписки (basis: 'bank_statement'), расчёт повторяется на прогнозе
 * только по данным банка (bankDays): суммы — меньшие из двух, нехватка — из обоих (СЦ-30).
 * input — PayoutInput (docs/tech/scenarios.md, 3.1); результат — PayoutScenario (3.2).
 */
export function payoutSavingsScenario(input) {
  const inp = input || {};
  const R = rulesOf(inp);
  const p = inp.payout || {};
  const date = isDate(inp.date) ? inp.date : p.date;
  const mode = modeOf(inp.mode);
  const basis = basisCode(inp.basis);
  const kind = PAYOUT_KINDS.includes(p.kind) ? p.kind : null;
  const consentOffers = consentOf(inp.consent, R);
  const head = { type: 'payday', key: `${kind}:${p.date}`, trigger: kind, date: isDate(date) ? date : null, mode, basis, consentOffers, selected: null };
  const stop = (reasons, extra = {}) => ({ ...head, show: false, reasons: sortReasons(reasons), ...extra, variants: [], lines: [] });
  if (!isDate(date) || !isDate(p.date) || !kind || !(num(p.amount) > 0)) return stop(['invalid_input']);
  const payout = { date: p.date, kind, amount: Math.round(num(p.amount)) };
  // в день выплаты и ещё два дня (СЦ-15)
  if (p.date > date || diffDays(p.date, date) > R.payoutWindowDays) return stop(['outside_window'], { payout });
  if (inp.guard) {
    const el = scenarioEligibility(inp.guard, { type: head.type, key: head.key, date, trigger: kind }, R);
    if (!el.ok) return stop(el.reasons, { payout });
  }
  if (mode !== 'bank') return stop(['not_bank_data'], { payout });
  // выписка или «Мои деньги» в прогнозе: суммы — меньшие из двух прогнозов, второй — только по данным банка
  const extra = basis === 'bank_statement' || inp.ownExtra === true;
  if (extra && !Array.isArray(inp.bankDays)) return stop(['no_bank_forecast'], { payout });
  const sav = savingsOf(inp.savings);
  // свой накопительный счёт — без согласия (деньги клиента по его договору); новый — только с согласием версии 2
  const product = sav.has ? productOf('savings_account', { opens: false, rate: sav.rate, conditional: sav.conditional })
    : consentOffers && sav.rate > 0 ? productOf('savings_account', { opens: true, rate: sav.rate, conditional: sav.conditional }) : null;

  const main = payoutCore(inp, R, inp.balance, inp.days);
  const bank = extra ? payoutCore(inp, R, inp.bankBalance != null ? inp.bankBalance : inp.balance, inp.bankDays) : null;
  let canSave = main.canSave, limitedBy = main.limitedBy, binding = main;
  if (bank && bank.canSave < canSave) { canSave = bank.canSave; limitedBy = 'bank_only'; binding = bank; }
  const suggested = Math.min(canSave, main.suggested, bank ? bank.suggested : Infinity);
  const minSave = Math.max(R.minSaveAmount, Math.ceil(R.minSaveShare * payout.amount));
  // долг в банке дороже счёта: откладывать под ставку счёта, платя проценты по долгу, — потеря на разнице (СЦ-35);
  // без продукта банка отложенное ничего не приносит, и дороже — любой долг с процентами
  const saveRate = product ? sav.rate : 0;
  const debts = (inp.debts || []).filter((x) => x && num(x.balance) > 0 && num(x.rateApr) > saveRate);
  const reasons = [];
  if (debts.length) reasons.push('costly_debt');
  if (main.shortfall || (bank && bank.shortfall)) reasons.push('forecast_shortfall');
  if (canSave < minSave) reasons.push(binding.free >= minSave && binding.limitedBy === 'later' ? 'later_need' : 'low_free');
  else if (suggested < minSave) reasons.push('later_need'); // деньги понадобятся на крупный платёж окна 3
  const sorted = sortReasons(reasons);
  const show = sorted.length === 0;

  const sharePct = pct(suggested, payout.amount);
  const interest = product ? interestOf(suggested, date, main.end2, sav, R) : null;
  // самый низкий день для строк последствия: по окну 3, если оно есть, иначе по окну 2 (дизайн сценариев, 4.4)
  const upcomingLow = main.lowUp ? { until: addDays(main.end3, 1), date: main.lowUp.date, min: main.lowUp.balance, payment: { ...main.big } } : null;
  const lowest = upcomingLow ? { window: 'upcoming', until: upcomingLow.until, date: upcomingLow.date, min: upcomingLow.min }
    : { window: 'later', until: main.end2, date: main.low.date, min: main.low.balance };
  // без продукта банка деньги остаются на карте: остаток не меняется, клиент видит, сколько можно не трогать
  const moved = product ? suggested : 0;
  const variants = show ? [
    makeVariant('save', {
      product, amount: suggested, min: Math.min(R.saveStep, canSave), max: canSave, step: R.saveStep, initial: suggested, suggested, sharePct,
      until: main.end2, interest, leftOnCard: main.start - moved,
      low: { date: main.lowNext.date, balance: main.lowNext.balance - moved },
      lowLater: { date: main.low.date, balance: main.low.balance - moved },
      lowest: { until: lowest.until, date: lowest.date, balance: lowest.min - moved },
      lines: saveLines(sav, product, true),
    }),
    makeVariant('keep', {
      amount: 0, leftOnCard: main.start, until: lowest.until, low: { ...main.lowNext }, lowLater: { ...main.low },
      lowest: { until: lowest.until, date: lowest.date, balance: lowest.min },
      lines: ['scenario.keep', 'scenario.keep.effect'],
    }),
  ] : [];
  const lines = show ? [
    'scenario.note.calc', 'scenario.why.title', 'scenario.why.payday', ...(basis === 'bank_statement' ? ['scenario.why.statement'] : []),
    // «Учтите: {date} — платёж {amount} ₽» — крупный платёж после окна 2 (upcoming, СЦ-38) или тот, что задал окно 3
    ...(main.upcoming.length || upcomingLow ? ['scenario.save.upcoming'] : []), 'scenario.later', 'scenario.optout',
  ] : [];
  return {
    ...head, show, reasons: sorted, payout,
    nextPayout: main.next ? { date: main.next.date, kind: PAYOUT_KINDS.includes(main.next.kind) ? main.next.kind : null, amount: main.next.amount != null ? Math.round(num(main.next.amount)) : null } : null,
    nextSame: main.same ? { date: main.same, kind } : null,
    start: main.start,
    need: { until: main.end1, days: main.n1, obligations: main.obligations, spending: main.spending, buffer: main.buffer, total: main.needTotal, inflows: main.inflows, items: main.items },
    free: main.free,
    low: main.lowNext,
    later: { until: main.end2, date: main.low.date, min: main.low.balance, safe: main.safe },
    upcomingLow, lowest,
    shortfall: main.shortfall || (bank && bank.shortfall) || null,
    canSave, suggested, suggestedBy: suggested < canSave ? 'upcoming' : null, minSave, sharePct, limitedBy,
    product: product ? product.id : null, opens: !!(product && product.opens),
    interest, returnAnytime: product ? sav.withdrawAnytime && sav.accrual === 'daily' : null,
    upcoming: main.upcoming,
    debts: debts.map((x) => ({ kind: codeOf(x.kind) || 'credit', rateApr: num(x.rateApr) })),
    statementsChecked: !!bank,
    why: { trigger: kind, data: ['payouts', 'balance', 'regular_payments', 'daily_spending', ...(product ? ['savings_terms'] : []), ...(basis === 'bank_statement' ? ['statements'] : [])] },
    variants, lines,
  };
}

/**
 * Пересчёт для ползунка: сумма, которую выбрал клиент (от 0 до «можно отложить», шагом 1 000 ₽). aboveSuggested —
 * сумма больше «по прогнозу свободно»: строка последствия предупреждает о минусе, кнопка остаётся (решает клиент).
 */
export function payoutSavingsAmount(sc, amount) {
  const s = sc || {};
  const save = (s.variants || []).find((v) => v.id === 'save') || null;
  const step = (save && save.step) || SCENARIO_RULES.saveStep;
  const a = Math.max(0, Math.min(num(s.canSave), floorStep(num(amount), step)));
  const total = s.payout ? s.payout.amount : 0;
  const it = s.interest || {};
  const sav = { rate: num(it.rate), accrual: it.accrual };
  const moved = save && save.product ? a : 0;
  return {
    amount: a, sharePct: pct(a, total), aboveSuggested: a > num(s.suggested, num(s.canSave)),
    interest: save && save.product && isDate(s.date) && isDate(it.until)
      ? { amount: depositInterest(a, s.date, it.until, sav), perMonth: monthInterest(a, s.date, sav, SCENARIO_RULES.monthDays).amount }
      : null,
    leftOnCard: num(s.start) - moved,
    low: s.low ? { date: s.low.date, balance: s.low.balance - moved } : null,
    lowLater: s.later ? { date: s.later.date, balance: s.later.min - moved } : null,
    lowest: s.lowest ? { until: s.lowest.until, date: s.lowest.date, balance: s.lowest.min - moved } : null,
  };
}

// ---------------------------------------------------------------------
// «Планирую покупку» (СЦ-25 – СЦ-29, СЦ-37)
// ---------------------------------------------------------------------
/**
 * План «копить к дате iTarget»: одинаковые взносы (вверх до 100 ₽) с каждой выплаты до даты покупки включительно.
 * restart — если взносы упираются в провал прогноза до даты (например, крупный платёж), копить после него.
 * План подходит, если со дня первого взноса остаток карты минус взносы не ниже запаса, а с даты покупки —
 * остаток карты − (сумма покупки − уже накопленное) не ниже запаса до конца прогноза.
 */
function savePlan(series, pays, iTarget, goal, buffer, R, sav, restart) {
  let lastLow = 0;
  if (restart) for (let i = 1; i < iTarget; i++) if (series[i].balance < buffer) lastLow = i;
  let firstFail = null;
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

/** Кредит на покупку по каждому сроку: платёж, переплата, ПСК, остаток после платежей и оценка нагрузки. */
function installmentEval(series, iT, T, amount, inst, buffer, R, risk) {
  const rate = Math.max(0, num(inst.rateApr));
  const last = series[series.length - 1].date;
  const given = validRange(inst.pskRange);
  // без комиссий ПСК аннуитета с ежемесячными платежами равна ставке (СД-10, условно)
  const pskRange = given || [pctOf(rate), pctOf(rate)];
  return [...new Set((inst.months || []).map(Number).filter((m) => Number.isInteger(m) && m > 0))].sort((a, b) => a - b).map((m) => {
    const t = installmentTerms(amount, rate, m, T);
    const pay = Array.from({ length: m }, (_, k) => addMonths(T, k + 1));
    const end = addDays(pay[pay.length - 1], R.tailDays);
    let k = 0, paid = 0, minAfter = null;
    for (let i = iT; i < series.length && series[i].date <= end; i++) {
      while (k < pay.length && pay[k] <= series[i].date) { paid += t.monthly; k++; }
      if (!paid) continue; // до первого платежа кредит остаток карты не меняет
      const v = series[i].balance - paid;
      if (!minAfter || v < minAfter.balance) minAfter = { date: series[i].date, balance: Math.round(v) };
    }
    const load = risk.income > 0 ? (risk.debtPayments + t.monthly) / risk.income : null;
    return {
      months: m, monthly: t.monthly, total: t.total, overpay: t.overpay, firstDate: t.first_date, lastDate: t.last_date,
      pskRange, pskConditional: !given, pskRub: t.overpay,
      load: load == null ? null : ratio(load), loadOk: load != null && load <= R.maxLoad,
      minAfter, affordable: last >= end && !!minAfter && minAfter.balance >= buffer,
    };
  });
}

/**
 * Кредитная карта: план возврата из свободного остатка — с каждой выплаты после покупки столько, сколько не нужно
 * дальше по прогнозу (минимум прогноза до конца − уже возвращённое − запас), шагом 100 ₽, но не больше долга.
 * Покупка по карте остаток дебетовой карты не меняет, его уменьшают только платежи по плану.
 */
function cardEval(series, pays, iT, T, amount, card, buffer, R, risk) {
  const rate = Math.max(0, num(card.rateApr));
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
  const minPct = num(card.minPaymentPct, DEMO_CARD.minPaymentPct);
  const minAbs = num(card.minPaymentMin, DEMO_CARD.minPaymentMin);
  const minPayment = Math.min(amount, Math.max(minAbs, Math.ceil(amount * minPct)));
  // минимальный платёж: к каждому сроку платежа (конец льготного периода и дальше раз в месяц, пока есть долг)
  // план вносит не меньше суммы минимальных платежей к этому сроку (docs/tech/scenarios.md, допущение Д-1; условно)
  let minOk = true;
  if (!withinGrace) {
    for (let k = 0; k < R.planMonths; k++) {
      const due = addMonths(graceEnd, k);
      const paidBy = payments.filter((x) => x.date <= due).reduce((s, x) => s + x.amount, 0);
      if (paidBy >= amount) break;
      if (paidBy < Math.min(amount, minPayment * (k + 1))) { minOk = false; break; }
    }
  }
  // проценты, если долг не закрыт в льготный период: на остаток долга по плану с даты покупки (верхняя оценка —
  // льготный период теряется и проценты начисляются с первого дня; точный порядок — в условиях продукта)
  let planInterest = 0;
  if (!withinGrace) {
    let left = amount, from = T, acc = 0;
    for (const x of payments) { acc += (left * rate * diffDays(from, x.date)) / 365; left -= x.amount; from = x.date; }
    if (left > 0) acc += (left * rate * diffDays(from, planEnd)) / 365;
    planInterest = Math.ceil(acc - 1e-9);
  }
  const graceInterest = Math.ceil((amount * rate * Math.max(1, graceDays)) / 365 - 1e-9);
  const interestPerMonth = Math.ceil((amount * rate * R.monthDays) / 365 - 1e-9);
  // помесячно: свободные деньги месяца без карты, платёж по плану, что остаётся, долг на конец месяца,
  // самый низкий остаток месяца без карты и с её погашением
  const rows = monthlyFree(series).filter((m) => m.month >= monthKey(T) && m.month <= monthKey(paidOff || planEnd));
  let left = amount;
  const monthly = rows.map((m) => {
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
  // оценка нагрузки календаря: средний платёж, нужный, чтобы вернуть долг в разрешённый срок (до конца льготного
  // периода или за три месяца), плюс платежи по другим кредитам банка — к доходу (СЦ-27, условие 10; это не ПДН)
  const deadline = withinGrace ? graceEnd : short ? shortEnd : paidOff || planEnd;
  const spanMonths = Math.max(1, Math.round(diffDays(T, deadline) / R.monthDays));
  const required = Math.ceil(amount / spanMonths);
  const load = risk.income > 0 ? (risk.debtPayments + required) / risk.income : null;
  const given = validRange(card.pskRange);
  return {
    limit: num(card.limit), graceDays, graceEnd, graceOn: card.graceOn === 'all' ? 'all' : 'purchases',
    graceBreak: typeof card.graceBreak === 'string' && card.graceBreak ? card.graceBreak : null,
    rateApr: rate, pskRange: given || [pctOf(rate), pctOf(rate)], pskConditional: !given,
    serviceFee: fee, feeTotal, minPayment, conditional: !!card.conditional,
    plan: { payments, paidOff, withinGrace, short, minOk, debtLeft: Math.max(0, debt) },
    noOverpay: withinGrace && fee === 0,
    // переплата в рублях: проценты по плану (если долг не закрыт в льготный период) и плата за обслуживание
    overpay: (withinGrace ? 0 : planInterest) + feeTotal,
    pskRub: (withinGrace ? 0 : planInterest) + feeTotal,
    // строка scenario.card.late — «если не вернуть до {grace_end}»: проценты за льготный период на всю сумму, дальше —
    // около perMonth в месяц; если долг по плану закрывается позже, её роль берёт scenario.card.interest
    late: withinGrace ? { overpay: graceInterest, perMonth: interestPerMonth } : null,
    interest: withinGrace ? null : { date: paidOff, overpay: planInterest },
    monthly,
    nextMonths: { n: paidMonths.length, perMonth: paidMonths.length ? ceilStep(paidMonths.reduce((s, m) => s + m.payment, 0) / paidMonths.length, R.planStep) : 0 },
    required, spanMonths, load: load == null ? null : ratio(load), loadOk: load != null && load <= R.maxLoad,
  };
}

/** Кредитные расчёты на одном ряду прогноза: нехватка, обычные свободные деньги, кредит на покупку и карта. */
function creditView(series, T, amount, products, R, buffer, risk, today) {
  const iT = indexFrom(series, T);
  const pays = payoutIndexes(series);
  const months = monthlyFree(series);
  return {
    shortfall: firstNegative(series, today, addMonths(T, R.shortTermMonths)),
    typicalFree: typicalFreeOf(months, R), months,
    installment: products.installment ? installmentEval(series, iT, T, amount, products.installment, buffer, R, risk) : null,
    card: products.card ? cardEval(series, pays, iT, T, amount, products.card, buffer, R, risk) : null,
  };
}

/** Помесячно для кредита на покупку: свободные деньги без него, платёж и что остаётся. */
function monthlyWith(months, T, o) {
  const first = monthKey(o.firstDate), last = monthKey(o.lastDate);
  return months.filter((m) => m.month >= monthKey(T) && m.month <= last).map((m) => {
    const pay = m.month >= first ? o.monthly : 0;
    return { month: m.month, freeBefore: m.free, payment: pay, freeAfter: m.free - pay };
  });
}

/**
 * Скрытый кредитный вариант: только код, причины и строка «почему нет» — без условий продукта (СЦ-27). Без согласия
 * на предложения строки «почему нет» нет: вместо неё — строка о согласии (СЦ-39). params — значения {threshold}, {n}.
 */
function hiddenVariant(id, reasons, R) {
  if (!CREDIT_IDS.includes(id)) throw new Error(`Сценарий: скрытым может быть только кредитный вариант, а не «${String(id)}»`);
  const r = reasons[0];
  const params = r === 'small_amount' ? { threshold: R.creditMinAmount } : r === 'long_repayment' ? { n: R.shortTermMonths } : {};
  return {
    id, kind: VARIANT_KIND[id], reasons,
    none: r === 'no_offers_consent' ? null : { line: 'scenario.credit.none', product: id, reason: r, reasonLine: CREDIT_NONE_LINES[r] || null, params },
  };
}

/** Кредит на покупку: сроки списком, ничего не выбрано заранее; у каждого — платёж, переплата, ПСК и свободные деньги по месяцам. */
function installmentVariant(view, views, T, amount, inst, gate, R) {
  const reasons = [...gate];
  const evals = inst && view.installment && view.installment.length ? view.installment : null;
  if (!evals) reasons.push('not_available');
  else if (!(amount <= num(inst.maxAmount, Infinity))) reasons.push('over_limit');
  let options = [];
  if (evals) {
    options = evals.map((o, k) => {
      const affordable = views.every((v) => !!(v.installment && v.installment[k] && v.installment[k].affordable));
      const loadOk = views.every((v) => !!(v.installment && v.installment[k] && v.installment[k].loadOk));
      return {
        months: o.months, monthly: o.monthly, total: o.total, overpay: o.overpay, firstDate: o.firstDate, lastDate: o.lastDate,
        pskRange: o.pskRange, pskConditional: o.pskConditional, pskRub: o.pskRub, load: o.load, minAfter: o.minAfter,
        affordable, loadOk, ok: affordable && loadOk,
        freeByMonth: monthlyWith(view.months, T, o), nextMonths: { n: o.months, perMonth: o.monthly },
      };
    });
    if (!options.some((o) => o.ok)) {
      const fit = options.filter((o) => o.affordable);
      if (!fit.length) reasons.push('unaffordable');
      if ((fit.length ? fit : options).every((o) => !o.loadOk)) reasons.push('high_load');
    }
  }
  const sorted = sortReasons(reasons);
  if (sorted.length) return { hidden: hiddenVariant('installment', sorted, R) };
  const ok = options.filter((o) => o.ok);
  return { variant: makeVariant('installment', {
    product: productOf('installment'), amount, rateApr: Math.max(0, num(inst.rateApr)),
    pskRange: [Math.min(...ok.map((o) => o.pskRange[0])), Math.max(...ok.map((o) => o.pskRange[1]))],
    pskConditional: ok.some((o) => o.pskConditional), conditional: !!inst.conditional,
    maxAmount: inst.maxAmount != null ? num(inst.maxAmount) : null,
    // сроки, на которых остаток ниже запаса или нагрузка выше порога, — с ok: false; их не предлагаем
    options,
    // для порядка вариантов — меньшая переплата из доступных сроков («от …»)
    overpay: Math.min(...ok.map((o) => o.overpay)),
    decision: 'after_application', lines: [...INSTALLMENT_LINES],
  }) };
}

/**
 * Строки кредитной карты (СЦ-28, 9.5): одна строка стоимости — free (льготный период, без обязательных плат),
 * nointerest (льготный период, есть плата за обслуживание) или interest (долг по плану закрывается позже: проценты
 * по плану — главная строка стоимости, СЦ-27, условие 9); late — при плане в льготный период.
 */
function cardLines(c) {
  const cost = !c.plan.withinGrace ? 'scenario.card.interest' : c.serviceFee > 0 ? 'scenario.card.nointerest' : 'scenario.card.free';
  return [
    'scenario.credit.psk', 'scenario.credit.rate', cost,
    ...(c.plan.withinGrace ? ['scenario.card.late'] : []),
    ...(c.graceOn === 'purchases' ? ['scenario.card.grace_on'] : []),
    ...(c.graceBreak ? ['scenario.card.grace_break'] : []),
    'scenario.card.min', 'scenario.card.typical', 'scenario.card.next', 'scenario.card.wait',
    'scenario.credit.study', 'scenario.credit.risk', 'scenario.credit.decision', 'scenario.credit.terms',
  ];
}

function cardVariant(view, views, amount, card, gate, R, typicalFree) {
  const reasons = [...gate];
  if (!card || !view.card || !(num(card.limit) > 0)) reasons.push('not_available');
  else if (!(amount <= num(card.limit))) reasons.push('over_limit');
  if (card && view.card) {
    for (const v of views) {
      if (!v.card) continue;
      const pl = v.card.plan;
      if (!(pl.withinGrace || pl.short) || !pl.minOk) reasons.push('long_repayment');
      if (!v.card.loadOk) reasons.push('high_load');
    }
  }
  const sorted = sortReasons(reasons);
  if (sorted.length) return { hidden: hiddenVariant('credit_card', sorted, R) };
  const c = view.card;
  return { variant: makeVariant('credit_card', {
    product: productOf('credit_card'), amount, ...c, typicalFree,
    // срок передачи денег — по лимиту карты из условий продукта, а не по сумме покупки (СЦ-37)
    wait: { hours: creditWaitHours(c.limit, R) },
    decision: 'after_application', lines: cardLines(c),
  }) };
}

/**
 * Сценарий «Планирую покупку»: клиент сам вводит сумму и желаемую дату; что он покупает, не спрашиваем.
 * Варианты (СЦ-26) — только те, что показываем, в порядке СЦ-3: сначала без долга — own или move, save, keep, —
 * затем кредитные по возрастанию переплаты в рублях (при равной — кредит на покупку раньше карты):
 *   own — свои деньги к желаемой дате: покупка по прогнозу не уводит остаток ниже запаса до конца горизонта;
 *     остаток в самый низкий день после покупки; сколько взять с накопительного счёта, если клиент его учитывает;
 *   move — вместо own, если к дате своих денег не хватает: сколько не хватает, с какой даты хватит (в пределах
 *     прогноза не хватает — beyond) и что будет, если купить в желаемую дату (atTarget);
 *   save — копить к дате: сколько откладывать с каждой выплаты и в месяц — если план выходит к желаемой дате; иначе
 *     варианта нет: к выплате после даты план выходит, только когда хватает и своих денег, — он повторял бы move;
 *     свой счёт — без согласия, новый — с согласием, без продукта банка — «откладывать» на карте (scenario.save.reserve);
 *   keep — пока не решать: самый низкий остаток с желаемой даты до конца прогноза — на том же отрезке, что own и move;
 *   installment — кредит на покупку: сроки списком, ничего не выбрано заранее; credit_card — кредитная карта: до какой даты
 *     вернуть без переплаты, переплата, если не вернуть, как изменятся свободные деньги по месяцам.
 * Кредитный вариант показываем только при всех условиях СЦ-27; иначе он в hidden — с причинами в порядке показа.
 * Без данных банка, без прогноза только по данным банка и без согласия версии 2 причина одна, кредитные условия не
 * считаются (СЦ-36, СЦ-39). input — PurchaseInput (docs/tech/scenarios.md, 4.1); результат — PurchaseScenario (4.2).
 */
export function purchaseScenario(input) {
  const inp = input || {};
  const R = rulesOf(inp);
  const today = inp.today;
  const T = inp.date;
  const amount = Math.round(num(inp.amount));
  const mode = modeOf(inp.mode);
  const basis = basisCode(inp.basis);
  const purpose = inp.purpose === 'subscription' || inp.purpose === 'regular' ? 'subscription' : 'purchase';
  const consentOffers = consentOf(inp.consent, R);
  const head = {
    type: 'purchase', key: 'purchase', trigger: 'user', today: isDate(today) ? today : null, date: isDate(T) ? T : null,
    amount, purpose, mode, basis, consentOffers, selected: null,
  };
  const stop = (why) => ({
    ...head, ok: false, show: false, reasons: [why], variants: [], hidden: [], lines: [],
    credit: { offered: false, hidden: [], reasons: [], gate: [], statementsChecked: false, hint: null },
  });
  if (!isDate(today) || !isDate(T) || T < today || !(amount > 0) || amount > R.maxPurchaseAmount) return stop('invalid_input');
  if (diffDays(today, T) > R.maxPurchaseDays) return stop('beyond_forecast');
  const series = seriesOf(today, inp.balance, inp.days);
  const lastDay = series[series.length - 1].date;
  const lastOk = addDays(lastDay, -R.tailDays);
  if (T > lastOk) return stop('beyond_forecast');

  // своими деньгами — в пределах прогноза календаря (horizonEnd: 31 декабря в демо, 60 дней в «Мои выписки»): дату
  // переноса, самый низкий день и минус без покупки называем только в этих днях — запланировать покупку позже
  // календаря было бы некуда. Длинный ряд остаётся для проверки «после покупки не ниже запаса» и для сроков кредита
  // и кредитной карты. Желаемую дату позже календаря клиент выбрал сам — тогда отрезок до конца ряда
  const H = isDate(inp.horizonEnd) && T <= inp.horizonEnd && inp.horizonEnd < lastDay ? inp.horizonEnd : lastDay;
  const inCal = H === lastDay ? series : series.filter((d) => d.date <= H);
  const moveLast = H < lastOk ? H : lastOk;
  const iT = indexFrom(series, T);
  const pays = payoutIndexes(series);
  const planned = series.slice(1, 1 + R.tailDays).reduce((s, d) => s + d.spend, 0);
  const buffer = spendBuffer(inp.spendHistory, R.tailDays, planned, R);
  const sav = savingsOf(inp.savings);
  const S = inp.useSavings && sav.balance > 0 ? sav.balance : 0; // накопленное учитываем только по выбору клиента
  const fromSavings = Math.min(S, amount);

  // own или move — свои деньги: первая дата, с которой покупка не уводит прогноз ниже запаса до конца горизонта
  const sm = suffixMins(series, S);
  const smCal = inCal === series ? sm : suffixMins(inCal, S);
  let iOwn = -1;
  for (let i = 0; i < series.length && series[i].date <= moveLast; i++) if (sm[i].value - amount >= buffer) { iOwn = i; break; }
  const byTarget = iOwn >= 0 && iOwn <= iT;
  // если купить в желаемую дату: самый низкий остаток с этой даты до конца календаря после покупки и его дата
  const atTarget = { date: smCal[iT].date, balance: Math.round(smCal[iT].value - amount) };
  const own = byTarget
    ? makeVariant('own', { amount, fromSavings, date: T, ifBought: { ...atTarget }, lines: ['scenario.own'] })
    : makeVariant('move', {
      amount, fromSavings, date: iOwn >= 0 ? series[iOwn].date : null, beyond: iOwn < 0, until: moveLast,
      // сколько не хватает в желаемую дату, чтобы после покупки на карте оставался запас
      short: Math.max(0, Math.ceil(amount + buffer - sm[iT].value)),
      atTarget,
      ifBought: iOwn >= 0 ? { date: smCal[iOwn].date, balance: Math.round(smCal[iOwn].value - amount) } : null,
      lines: [iOwn >= 0 ? 'scenario.move' : 'scenario.move.beyond'],
    });

  // save — копить к дате: свой счёт — без согласия; новый — с согласием; иначе и в «Мои выписки» — без продукта банка
  const saveProduct = mode !== 'bank' ? null
    : sav.has ? productOf('savings_account', { opens: false, rate: sav.rate, conditional: sav.conditional })
      : consentOffers && sav.rate > 0 ? productOf('savings_account', { opens: true, rate: sav.rate, conditional: sav.conditional }) : null;
  const savRate = saveProduct ? sav : { ...sav, rate: 0 };
  const goal = Math.max(0, amount - S);
  const before = pays.filter((i) => i > 0 && i <= iT).length;
  const naive = goal > 0 && before > 0 ? savePlan(series, pays, iT, goal, buffer, R, savRate, false) : null;
  const toTarget = naive ? (naive.ok ? naive : savePlan(series, pays, iT, goal, buffer, R, savRate, true)) : null;
  const okTarget = !!(toTarget && toTarget.ok);
  // План годится, только если после покупки остаток не ниже запаса до конца прогноза — то же условие, что у своих денег
  // в этот день. Поэтому к выплате после желаемой даты план выходит, только если к ней хватает своих денег и без плана:
  // это move с той же датой, и «копить» его повторял бы (СЦ-26; дизайн сценариев, Р-6) — тогда варианта нет.
  const save = okTarget ? makeVariant('save', {
    product: saveProduct, amount: goal, fromSavings, date: T,
    perPayout: toTarget.per, payouts: toTarget.payouts, perMonth: toTarget.perMonth, total: toTarget.total, from: toTarget.from, dates: [...toTarget.dates],
    interest: saveProduct ? toTarget.interest : 0,
    lines: saveLines(sav, saveProduct, false),
  }) : null;

  // keep — пока не решать: ничего не меняем; самый низкий остаток на том же отрезке, что у своих денег и переноса, —
  // с желаемой даты до конца календаря, без накопленного: варианты сравниваются на одном отрезке, разница — сама
  // покупка. Строка называет дату самого низкого дня (scenario.keep.effect_low), а не конец отрезка
  const low = suffixMins(inCal)[iT];
  const keep = makeVariant('keep', {
    amount: 0, until: H,
    low: { date: low.date, balance: Math.round(low.value) },
    lines: ['scenario.keep.purchase', 'scenario.keep.effect_low'],
  });

  // кредит: без данных банка, без прогноза только по данным банка и без согласия — без расчёта условий (СЦ-36, СЦ-39)
  const products = inp.products || {};
  const months = monthlyFree(series);
  const typicalFree = typicalFreeOf(months, R);
  // прогноз с выпиской другого банка: с согласием «Учитывать выписки и мои планы» кредит под покупку считается по прогнозу
  // с выписками — расчёт предварительный, условия после проверки дохода банком. Без этого согласия кредит считается
  // только по данным банка — по прогнозу без выписок (bankDays); если по нему своих денег к дате хватает, кредита нет
  // (statement_basis). Свои деньги, перенос и «копить» — по прогнозу клиента со всеми данными
  // «Мои деньги» с «Учитывать в прогнозе» — те же правила, что у выписки: без согласия кредит — по данным банка
  const extra = basis === 'bank_statement' || inp.ownExtra === true;
  const stUse = extra && inp.statementOffers === true;
  const bankCredit = extra && !stUse;
  const bankSeries = bankCredit && Array.isArray(inp.bankDays) && inp.bankDays.length
    ? seriesOf(today, inp.bankBalance != null ? inp.bankBalance : inp.balance, inp.bankDays) : null;
  let bankEnough = false;
  if (bankSeries && T <= bankSeries[bankSeries.length - 1].date) {
    const smB = suffixMins(bankSeries, S);
    const iTB = indexFrom(bankSeries, T);
    for (let i = 0; i <= iTB; i++) if (smB[i].value - amount >= buffer) { bankEnough = true; break; }
  }
  const exclusive = mode !== 'bank' ? 'not_bank_data'
    : bankCredit && !bankSeries ? 'no_bank_forecast'
      : bankCredit && bankEnough ? 'statement_basis'
        : !consentOffers ? 'no_offers_consent' : null;
  let credits, gate = [], chronic = null;
  if (exclusive) {
    credits = [{ hidden: hiddenVariant('installment', [exclusive], R) }, { hidden: hiddenVariant('credit_card', [exclusive], R) }];
  } else {
    const r0 = inp.risk || {};
    const risk = { overdue: !!(r0.overdue12m || r0.overdue), debtPayments: Math.max(0, num(r0.debtPayments)), income: Math.max(0, num(r0.income)) };
    // сюда расчёт доходит на данных банка: без выписки — по прогнозу календаря, с выпиской без согласия на её учёт —
    // по прогнозу без выписок; с согласием — по прогнозу с выписками (предварительно)
    const view = creditView(bankSeries || series, T, amount, products, R, buffer, risk, today);
    const views = [view];
    const history = (inp.history || []).filter(Boolean).slice(-R.chronicMonths);
    const netShort = history.filter((m) => m.net != null && num(m.net) < 0).length;
    const typicalLow = views.some((v) => v.typicalFree != null && v.typicalFree <= 0);
    chronic = { flag: netShort >= R.chronicShort || typicalLow, netShort, months: history.length, typicalFree: view.typicalFree, typicalBank: null };
    if (purpose === 'subscription') gate.push('subscription');
    if (amount < R.creditMinAmount) gate.push('small_amount');
    if (byTarget) gate.push('own_enough');
    if (views.some((v) => v.shortfall)) gate.push('forecast_shortfall');
    if (chronic.flag) gate.push('chronic_shortfall');
    if (risk.overdue) gate.push('overdue');
    gate = sortReasons(gate);
    credits = [installmentVariant(view, views, T, amount, products.installment, gate, R), cardVariant(view, views, amount, products.card, gate, R, bankSeries ? view.typicalFree : typicalFree)];
  }
  const shownCredit = credits.filter((x) => x.variant).map((x) => x.variant).sort(byOverpay);
  const hidden = credits.filter((x) => x.hidden).map((x) => x.hidden);
  const credit = {
    offered: shownCredit.length > 0,
    hidden: hidden.map((v) => v.id),
    reasons: exclusive ? [exclusive] : sortReasons(hidden.flatMap((v) => v.reasons)),
    gate: exclusive ? [exclusive] : gate,
    statementsChecked: false,
    preliminary: stUse && shownCredit.length > 0,
    // кредит посчитан только по данным банка, хотя в календаре есть выписка: под ним — пометка и ссылка в «Мои данные»
    bankOnly: !!bankSeries && shownCredit.length > 0,
    hint: exclusive === 'no_offers_consent' ? consentHintOf(inp.consent, R) : null,
  };
  const lines = [
    'scenario.note.calc', 'scenario.why.title',
    // с выпиской: без согласия на её учёт — «кредит посчитан только по данным банка», с согласием — расчёт предварительный
    ...(mode === 'bank' ? ['scenario.why.purchase', ...(basis === 'bank_statement' ? [stUse ? 'scenario.why.statement_on' : 'scenario.why.statement'] : [])] : ['scenario.why.purchase.statements']),
    'purchase.privacy',
    ...(credit.hint === 'consent.offers.update' ? ['consent.offers.update', 'consent.offers.update_btn'] : credit.hint ? [credit.hint] : hidden.length ? ['scenario.credit.none'] : []),
  ];
  return {
    ...head, ok: true, show: true, reasons: [],
    buffer, typicalFree, freeByMonth: months.slice(0, R.planMonths + 1),
    // минус в прогнозе и без покупки: о нём — блок нехватки календаря, покупка его только углубит
    baselineShort: firstNegative(series, addDays(today, 1), H),
    chronic,
    variants: [own, ...(save ? [save] : []), keep, ...shownCredit],
    hidden,
    credit,
    why: { trigger: 'user', data: mode === 'bank'
      ? ['balance', 'payouts', 'regular_payments', 'daily_spending', ...(saveProduct ? ['savings_terms'] : []), ...(credit.offered ? ['credit_terms'] : []), ...(basis === 'bank_statement' ? ['statements'] : [])]
      : ['statements'] },
    lines,
  };
}

// ---------------------------------------------------------------------
// Проверка карточки и ссылка на продукт
// ---------------------------------------------------------------------
/** Порядок кредитных вариантов: по возрастанию переплаты в рублях, при равной — кредит на покупку раньше карты (СЦ-3). */
const byOverpay = (a, b) => num(a.overpay) - num(b.overpay) || CREDIT_IDS.indexOf(a.id) - CREDIT_IDS.indexOf(b.id);
const ALLOWED_HIDDEN = Object.freeze(['id', 'kind', 'reasons', 'none']);

/**
 * Проверка карточки на правила рамки (ТС-2, ТС-4, ТС-8, ТС-10, ТС-14, ТС-18, ТС-20, ТС-22): не меньше двух
 * вариантов, есть keep (у покупки — и own или move), ничего не выбрано заранее, нет признаков «главного» варианта,
 * коды из каталога; порядок — варианты без долга по каталогу вида сценария, затем кредитные по возрастанию
 * переплаты; у кредитных — согласие и данные банка, ПСК раньше ставки, обязательные строки, решение после заявки,
 * ссылка на условия, переплата при невозврате, одна строка стоимости карты, срок передачи денег по лимиту; у скрытых —
 * только причины и строка «почему нет», без согласия — одна причина. Пустой массив — порядок.
 * Карточку, которую не показываем, не проверяем.
 */
export function checkScenario(sc, rules = SCENARIO_RULES) {
  const R = { ...SCENARIO_RULES, ...(rules || {}) };
  if (!sc || !Array.isArray(sc.variants)) return ['no_variants'];
  if (sc.show === false) return [];
  const out = [];
  const v = sc.variants;
  const purchase = sc.type === 'purchase';
  if (v.length < 2) out.push('fewer_than_two');
  if (!v.some((x) => x.id === 'keep')) out.push('no_keep');
  if (purchase && !v.some((x) => x.id === 'own' || x.id === 'move')) out.push('no_own');
  if (v.some((x) => x.id === 'own') && v.some((x) => x.id === 'move')) out.push('own_and_move');
  if (new Set(v.map((x) => x.id)).size !== v.length) out.push('duplicate');
  if (sc.selected != null) out.push('preselected');
  const L0 = sc.lines || [];
  if (!L0.includes('scenario.note.calc')) out.push('no_note_calc');
  if (!L0.includes('scenario.why.title')) out.push('no_why');
  const order = purchase ? PURCHASE_FREE_ORDER : PAYDAY_ORDER;
  const free = v.filter((x) => VARIANT_KIND[x.id] !== 'credit');
  const cred = v.slice(free.length);
  const freeOk = free.every((x, i) => order.includes(x.id) && (i === 0 || order.indexOf(free[i - 1].id) < order.indexOf(x.id)));
  const credOk = cred.every((x, i) => VARIANT_KIND[x.id] === 'credit' && (i === 0 || byOverpay(cred[i - 1], x) < 0));
  if (!freeOk || !credOk) out.push('order');
  for (const x of v) {
    if (!SCENARIO_VARIANTS.includes(x.id) || VARIANT_KIND[x.id] !== x.kind) out.push(`unknown:${x.id}`);
    for (const f of FORBIDDEN_FLAGS) if (hasOwn(x, f)) out.push(`flag:${x.id}:${f}`);
    if (x.available === false) out.push(`unavailable:${x.id}`);
    if (x.product && !x.product.deeplink) out.push(`link:${x.id}`);
    const L = x.lines || [];
    if (x.id === 'keep' && !(L.includes(purchase ? 'scenario.keep.purchase' : 'scenario.keep') && L.includes(purchase ? 'scenario.keep.effect_low' : 'scenario.keep.effect'))) out.push('line:keep');
    if (x.id === 'save') {
      if (x.product) {
        if (!L.includes('scenario.save.rate') || !(L.includes('scenario.save.accrual.daily') || L.includes('scenario.save.accrual.min'))) out.push('line:save:terms');
        if (x.product.opens && !sc.consentOffers) out.push('save:new_account_without_consent');
        if (x.product.opens && !L.includes('scenario.save.terms')) out.push('line:save:scenario.save.terms');
        if (sc.mode !== 'bank') out.push('save:product_without_bank_data');
      } else if (!L.includes('scenario.save.reserve') || L.includes('scenario.save.rate')) out.push('line:save:reserve');
    }
    if (x.kind !== 'credit') continue;
    if (!purchase) out.push(`credit_in:${sc.type}`);
    if (!sc.consentOffers) out.push(`credit_without_consent:${x.id}`);
    if (sc.mode !== 'bank') out.push(`credit_without_bank_data:${x.id}`);
    const need = [...CREDIT_REQUIRED, ...(x.id === 'credit_card' ? CARD_REQUIRED : INSTALLMENT_REQUIRED)];
    for (const k of need) if (!L.includes(k)) out.push(`line:${x.id}:${k}`);
    if (L.indexOf('scenario.credit.psk') > L.indexOf('scenario.credit.rate')) out.push(`psk_after_rate:${x.id}`);
    if (x.decision !== 'after_application') out.push(`decision:${x.id}`);
    if (!x.product || !x.product.deeplink) out.push(`link:${x.id}`);
    if (!validRange(x.pskRange) || !(x.rateApr >= 0)) out.push(`psk:${x.id}`);
    if (!(num(sc.amount) >= R.creditMinAmount)) out.push(`small:${x.id}`);
    if (x.id === 'credit_card') {
      const within = !!(x.plan && x.plan.withinGrace);
      const cost = !within ? 'scenario.card.interest' : x.serviceFee > 0 ? 'scenario.card.nointerest' : 'scenario.card.free';
      const costs = CARD_COST_LINES.filter((k) => L.includes(k));
      if (costs.length !== 1 || costs[0] !== cost) out.push('cost_line:credit_card');
      if (within ? !(x.late && x.late.overpay > 0 && L.includes('scenario.card.late')) : !(x.interest && x.interest.overpay > 0)) out.push('late_cost:credit_card');
      const hours = creditWaitHours(x.limit, R);
      if (!(hours > 0 && x.wait && x.wait.hours === hours)) out.push('wait:credit_card');
    } else {
      const opts = x.options || [];
      if (!opts.some((o) => o.ok) || !opts.every((o) => validRange(o.pskRange) && Number.isFinite(o.overpay) && o.monthly > 0)) out.push('cost:installment');
      if (hasOwn(x, 'months')) out.push('preselected:installment');
    }
  }
  for (const h of sc.hidden || []) {
    if (!CREDIT_IDS.includes(h.id)) out.push(`unknown:${h.id}`);
    for (const k of Object.keys(h)) if (!ALLOWED_HIDDEN.includes(k)) out.push(`hidden_detail:${h.id}:${k}`);
    const rs = Array.isArray(h.reasons) ? h.reasons : [];
    if (!rs.length || rs.some((r) => !SCENARIO_REASONS.includes(r))) out.push(`hidden_reason:${h.id}`);
    if (rs.length > 1 && rs.some((r) => EXCLUSIVE_REASONS.includes(r))) out.push(`reasons_not_exclusive:${h.id}`);
    if (rs[0] === 'no_offers_consent' ? h.none !== null : !(h.none && h.none.reasonLine === CREDIT_NONE_LINES[rs[0]])) out.push(`none:${h.id}`);
    if (!sc.consentOffers && !EXCLUSIVE_REASONS.includes(rs[0])) out.push(`reasons_without_consent:${h.id}`);
  }
  return out;
}

/**
 * Параметры перехода на страницу продукта: только код продукта и выбранная сумма — без даты, сценария и прогноза
 * (СЦ-31, ТС-15). Для вариантов без продукта банка и скрытых — null.
 */
export function productLink(sc, variantId, amount) {
  const v = sc && (sc.variants || []).find((x) => x.id === variantId && x.available !== false);
  if (!v || !v.product || !v.product.deeplink) return null;
  const a = Math.round(num(amount, num(v.amount, num(sc.amount))));
  return { route: v.product.deeplink, params: { product: v.product.id, amount: a > 0 ? a : null } };
}

// ---------------------------------------------------------------------
// Частота показа и решения клиента (СЦ-14 – СЦ-17)
// ---------------------------------------------------------------------
const DECIDED_KEY = /^[a-z_]{1,24}:\d{4}-\d{2}-\d{2}$/;
const keyDate = (k) => k.slice(k.indexOf(':') + 1);
const typeState = (g, type) => ({ declines: 0, pausedUntil: null, off: false, ...((g && g.types && g.types[type]) || {}) });
const userTrigger = (t) => t === 'action' || t === 'user';

/**
 * Состояние частоты. Сохраняемая часть (scenarioGuardStore → запись fc.scenarios) — решённые выплаты (вид и дата),
 * отказы подряд, конец паузы и «Не показывать» по видам сценариев, без сумм. Какие карточки показаны сегодня
 * (day, shown) — только в памяти страницы. saved — сохранённое ранее состояние; неверные поля отбрасываются.
 */
export function scenarioGuard(saved = null) {
  const g = { v: 1, day: null, shown: [], decided: [], types: {} };
  if (!saved || typeof saved !== 'object' || saved.v !== 1) return g;
  if (isDate(saved.day)) g.day = saved.day;
  if (Array.isArray(saved.shown)) g.shown = saved.shown.filter((k) => typeof k === 'string' && k.length <= 64);
  if (Array.isArray(saved.decided)) g.decided = [...new Set(saved.decided.filter((k) => typeof k === 'string' && DECIDED_KEY.test(k)))];
  for (const type of SCENARIO_TYPES) {
    const t = saved.types && saved.types[type];
    if (t && typeof t === 'object') g.types[type] = { declines: Math.max(0, Math.min(99, Math.round(num(t.declines)))), pausedUntil: isDate(t.pausedUntil) ? t.pausedUntil : null, off: t.off === true };
  }
  return g;
}

/** Что сохранить в fc.scenarios (docs/analytics/data-protection.md, раздел 3): без показов дня и без сумм. */
export function scenarioGuardStore(guard) {
  const g = scenarioGuard(guard);
  const types = {};
  for (const [type, t] of Object.entries(g.types)) types[type] = { declines: t.declines, pausedUntil: t.pausedUntil, off: t.off };
  return { v: 1, decided: [...g.decided], types };
}

const guardOf = (guard) => (guard && guard.v === 1 && Array.isArray(guard.decided) && Array.isArray(guard.shown) ? guard : scenarioGuard(guard));

/**
 * Можно ли показать карточку сценария по событию: не больше одной карточки в день (повтор той же — можно), пауза
 * после двух отказов подряд, «Не показывать такие сценарии», решённая выплата не повторяется. Расчёт, который клиент
 * открыл сам (trigger: 'user', «Планирую покупку»), ограничениям частоты не подчиняется.
 * req: { type, key, date, trigger }. Ответ: { ok, reasons }.
 */
export function scenarioEligibility(guard, req, rules = SCENARIO_RULES) {
  const R = { ...SCENARIO_RULES, ...(rules || {}) };
  if (!req || userTrigger(req.trigger)) return { ok: true, reasons: [] };
  const g = guardOf(guard);
  const t = typeState(g, req.type);
  const id = `${req.type}|${req.key}`;
  const reasons = [];
  if (t.off) reasons.push('opted_out');
  if (t.pausedUntil && isDate(req.date) && req.date <= t.pausedUntil) reasons.push('paused');
  if (g.day === req.date && g.shown.length >= R.cardsPerDay && !g.shown.includes(id)) reasons.push('daily_limit');
  if (g.decided.includes(req.key)) reasons.push('already_decided');
  const sorted = sortReasons(reasons);
  return { ok: sorted.length === 0, reasons: sorted };
}

/**
 * Новое состояние частоты после действия (исходное не меняется). ev: { type, key, date, action, trigger }:
 *   shown — карточку показали; accepted — клиент выбрал вариант с действием (перевод, план, условия продукта);
 *   declined — «Оставить как есть» или «Не сейчас»; dismissed — закрыл без выбора; opt_out — «Не показывать
 *   такие сценарии»; opt_in — включил снова в «Мои данные» (снимает и паузу); resume — снял паузу в «Мои данные».
 * Решение по выплате (accepted, declined, dismissed) закрывает её: она больше не вызывает карточку. Два отказа подряд —
 * пауза pauseDays; выбор варианта обнуляет счётчик. Расчёт, открытый клиентом, частоту не меняет (кроме opt_*).
 */
export function recordScenario(guard, ev, rules = SCENARIO_RULES) {
  const R = { ...SCENARIO_RULES, ...(rules || {}) };
  const src = guardOf(guard);
  const g = { v: 1, day: src.day, shown: [...src.shown], decided: [...src.decided], types: { ...src.types } };
  if (!ev || !SCENARIO_TYPES.includes(ev.type)) return g;
  if (userTrigger(ev.trigger) && !['opt_out', 'opt_in', 'resume'].includes(ev.action)) return g;
  const t = typeState(g, ev.type);
  const id = `${ev.type}|${ev.key}`;
  const decide = () => {
    if (typeof ev.key !== 'string' || !DECIDED_KEY.test(ev.key)) return;
    const keep = isDate(ev.date) ? addDays(ev.date, -R.decidedDays) : '';
    g.decided = [...g.decided.filter((k) => k !== ev.key && keyDate(k) >= keep), ev.key];
  };
  switch (ev.action) {
    case 'shown':
      if (!isDate(ev.date)) return g;
      if (g.day !== ev.date) { g.day = ev.date; g.shown = [id]; } else if (!g.shown.includes(id)) g.shown.push(id);
      return g;
    case 'accepted':
      t.declines = 0;
      decide();
      break;
    case 'declined':
    case 'dismissed':
      t.declines += 1;
      decide();
      if (t.declines >= R.declinesToPause && isDate(ev.date)) { t.declines = 0; t.pausedUntil = addDays(ev.date, R.pauseDays); }
      break;
    case 'opt_out':
      t.off = true;
      break;
    case 'opt_in':
      Object.assign(t, { off: false, pausedUntil: null, declines: 0 });
      break;
    case 'resume':
      Object.assign(t, { pausedUntil: null, declines: 0 });
      break;
    default:
      return g;
  }
  g.types[ev.type] = t;
  return g;
}

/** Для «Мои данные»: по каждому виду сценария — выключен ли он и пауза до какого дня (на дату date). */
export function scenarioStatus(guard, date) {
  const g = guardOf(guard);
  return Object.keys(g.types).sort().map((type) => {
    const t = typeState(g, type);
    const paused = !!(t.pausedUntil && isDate(date) && date <= t.pausedUntil);
    return { type, off: !!t.off, paused, pausedUntil: paused ? t.pausedUntil : null };
  });
}

// ---------------------------------------------------------------------
// События для метрик: только коды из закрытых списков и корзины (рамка, раздел 5; СЦ-34)
// ---------------------------------------------------------------------
const AMOUNT_EDGES = Object.freeze([[5000, 'lt5k'], [15000, '5k_15k'], [50000, '15k_50k'], [150000, '50k_150k'], [500000, '150k_500k']]);
/** Корзины журнала (границы условные, СД-8). */
export const SCENARIO_BANDS = Object.freeze({
  amount: Object.freeze([...AMOUNT_EDGES.map((x) => x[1]), 'ge500k']),
  share: Object.freeze(['lt10', '10_25', '25_50', '50_75', 'ge75']),
  horizon: Object.freeze(['lt1m', '1_3m', '3_6m', '6_12m', 'ge12m']),
});
/** Корзина суммы в рублях: lt5k — меньше 5 000 ₽, …, ge500k — от 500 000 ₽; не число — null. */
export function amountBand(x) {
  const v = num(x, NaN);
  if (!Number.isFinite(v)) return null;
  for (const [edge, code] of AMOUNT_EDGES) if (v < edge) return code;
  return 'ge500k';
}
/** Корзина доли выплаты (0…1). */
export function shareBand(p) {
  const v = num(p, NaN);
  if (!Number.isFinite(v)) return null;
  return v < 0.1 ? 'lt10' : v < 0.25 ? '10_25' : v < 0.5 ? '25_50' : v < 0.75 ? '50_75' : 'ge75';
}
/** Корзина срока от сегодняшнего дня до желаемой даты покупки, в днях. */
export function horizonBand(days) {
  const v = num(days, NaN);
  if (!Number.isFinite(v)) return null;
  return v < 31 ? 'lt1m' : v < 92 ? '1_3m' : v < 183 ? '3_6m' : v < 366 ? '6_12m' : 'ge12m';
}

const EVENT_PARAMS = Object.freeze({
  scenario_shown: ['scenario', 'trigger', 'basis', 'variants', 'amount_band', 'share_band', 'horizon_band'],
  scenario_card_hidden: ['variant', 'reason'],
  scenario_skipped: ['scenario', 'trigger', 'basis', 'reason'],
  scenario_variant: ['scenario', 'variant', 'amount_band'],
  scenario_action: ['scenario', 'variant', 'action'],
  scenario_dismiss: ['scenario', 'how'],
  scenario_pause: ['scenario', 'days'],
  scenario_optout: ['scenario', 'where'],
  scenario_optin: ['scenario', 'what'],
  // интерфейс (docs/analytics/metrics.md, 5.7): «Планирую покупку», «Сравнить с…», «Как посчитали» и «Почему я это вижу»
  purchase_open: ['from'],
  scenario_compare: ['scenario', 'variant'],
  scenario_explain: ['scenario', 'trigger', 'sheet'],
});
/** Имена событий сценариев (рамка, раздел 5); реестр событий — docs/analytics/metrics.md. */
export const SCENARIO_EVENTS = Object.freeze(Object.keys(EVENT_PARAMS));
/** Коды вариантов в журнале: credit_card → card, «отложить» на новый накопительный счёт → open_savings. */
const EVENT_VARIANTS = Object.freeze(['own', 'move', 'save', 'open_savings', 'keep', 'installment', 'card']);
const EVENT_CREDIT = Object.freeze(['installment', 'card']);
/**
 * Причина расчёта → укрупнённый код журнала: одна, первая по порядку (рамка, раздел 5). Без согласия на предложения —
 * только consent, в «Мои выписки» — только not_available (СЦ-39).
 */
export const EVENT_REASON = Object.freeze({
  invalid_input: 'invalid', outside_window: 'window', beyond_forecast: 'invalid',
  opted_out: 'optout', paused: 'paused', daily_limit: 'daily_limit', already_decided: 'decided',
  not_bank_data: 'not_available', statement_basis: 'statement', no_bank_forecast: 'not_available', no_offers_consent: 'consent',
  subscription: 'regular', small_amount: 'small', own_enough: 'own_enough', not_available: 'not_available', over_limit: 'not_available',
  costly_debt: 'debt', forecast_shortfall: 'shortfall', low_free: 'low_free', later_need: 'later_need',
  chronic_shortfall: 'chronic', long_repayment: 'repay', unaffordable: 'repay', high_load: 'load', overdue: 'overdue',
});
const EVENT_VALUES = Object.freeze({
  scenario: SCENARIO_TYPES,
  trigger: Object.freeze([...PAYOUT_KINDS, 'user']),
  basis: Object.freeze(['bank', 'bank_statement']),
  variants: EVENT_VARIANTS,
  variant: EVENT_VARIANTS,
  reason: Object.freeze([...new Set(Object.values(EVENT_REASON))]),
  action: Object.freeze(['transfer', 'open_terms', 'save_plan', 'keep']),
  how: Object.freeze(['later', 'close']),
  where: Object.freeze(['card', 'data']),
  what: Object.freeze(['optout', 'pause']),
  from: Object.freeze(['home', 'day']),     // purchase_open: под прогнозом остатка или в листе будущего дня
  sheet: Object.freeze(['calc', 'why']),    // scenario_explain: «Как посчитали» или «Почему я это вижу»
  amount_band: SCENARIO_BANDS.amount,
  share_band: SCENARIO_BANDS.share,
  horizon_band: SCENARIO_BANDS.horizon,
});
const BAND_PARAMS = Object.freeze(['amount_band', 'share_band', 'horizon_band']);
const allowed = (k, v) => (v != null && EVENT_VALUES[k].includes(v) ? v : null);
const MAX_PAUSE_DAYS = 366;

/** Код варианта для журнала: credit_card → card; save с новым счётом → open_savings. */
function eventVariant(sc, id) {
  if (id === 'credit_card' || id === 'card') return 'card';
  if (id === 'save') {
    const v = sc && (sc.variants || []).find((x) => x.id === 'save');
    return v && v.product && v.product.opens ? 'open_savings' : 'save';
  }
  return allowed('variant', id);
}

/**
 * Параметры события сценария для track(name, params). sc — результат payoutSavingsScenario или purchaseScenario
 * (null — для событий из «Мои данные»); extra: { scenario, variant, amount (выбранная клиентом сумма), reason, action,
 * how, days, where, what, from, sheet }. Только коды из закрытых списков и корзины; единственное число — days у scenario_pause.
 * Нет дат, точных сумм, введённых значений, текстов и условий продукта. Если прогноз учитывал выписку
 * (basis: 'bank_statement'), корзин нет вовсе (СЦ-34). Ответ: { name, params }; неизвестное имя — null.
 */
export function scenarioEvent(name, sc = null, extra = {}) {
  const keys = EVENT_PARAMS[name];
  if (!keys) return null;
  const s = sc || {};
  const x = extra || {};
  const params = {};
  const put = (k, v) => { if (keys.includes(k) && v != null) params[k] = v; };
  const type = SCENARIO_TYPES.includes(s.type) ? s.type : SCENARIO_TYPES.includes(x.scenario) ? x.scenario : null;
  const purchase = type === 'purchase';
  put('scenario', type);
  put('trigger', allowed('trigger', s.trigger));
  put('basis', allowed('basis', s.basis));
  if (name === 'scenario_shown') put('variants', (s.variants || []).map((v) => eventVariant(s, v.id)).filter(Boolean));
  // корзины — только у расчёта на данных банка; с выпиской их нет ни у одного события (СЦ-34)
  const bands = SCENARIO_TYPES.includes(s.type) && s.basis !== 'bank_statement';
  const amount = num(x.amount != null ? x.amount : purchase ? s.amount : s.suggested != null ? s.suggested : s.canSave, NaN);
  if (bands && Number.isFinite(amount)) {
    put('amount_band', amountBand(amount));
    if (!purchase && s.payout && s.payout.amount > 0) put('share_band', shareBand(amount / s.payout.amount));
  }
  if (bands && purchase && isDate(s.today) && isDate(s.date)) put('horizon_band', horizonBand(diffDays(s.today, s.date)));
  if (x.variant != null) put('variant', name === 'scenario_card_hidden' ? (x.variant === 'installment' ? 'installment' : x.variant === 'credit_card' || x.variant === 'card' ? 'card' : null) : eventVariant(s, x.variant));
  const r = x.reason != null ? x.reason : Array.isArray(s.reasons) && s.reasons.length ? sortReasons(s.reasons)[0] : null;
  put('reason', r == null ? null : EVENT_REASON[r] || allowed('reason', r));
  put('action', allowed('action', x.action));
  put('how', allowed('how', x.how));
  put('days', Number.isInteger(x.days) && x.days > 0 && x.days <= MAX_PAUSE_DAYS ? x.days : null);
  put('where', allowed('where', x.where));
  put('what', allowed('what', x.what));
  put('from', allowed('from', x.from));
  put('sheet', allowed('sheet', x.sheet));
  return { name, params };
}

/**
 * Расчёт покупки в том виде, в каком он на экране: варианты без долга и один кредитный — credit (installment или
 * credit_card), если он есть среди вариантов, иначе первый по порядку (меньшая переплата). Второй кредитный вариант
 * открывается ссылкой «Сравнить» и меняет ту же строку (дизайн сценариев, 3.1). Этот сценарий передают в
 * scenarioShownEvents: в scenario_shown.variants не больше одного кредитного кода. Остальное — как в sc.
 */
export function scenarioOnScreen(sc, credit = null) {
  if (!sc || sc.type !== 'purchase' || !Array.isArray(sc.variants)) return sc;
  const credits = sc.variants.filter((v) => CREDIT_IDS.includes(v.id));
  if (credits.length < 2) return sc;
  const keep = credits.find((v) => v.id === credit) || credits[0];
  return { ...sc, variants: sc.variants.filter((v) => !CREDIT_IDS.includes(v.id) || v === keep) };
}

/**
 * События, когда сценарий посчитан: день выплаты показан — scenario_shown, не показан — scenario_skipped с одной
 * причиной; расчёт покупки — scenario_shown и по scenario_card_hidden на каждый скрытый кредитный вариант.
 * Интерфейс пишет их один раз на карточку в день (день выплаты) или на расчёт (покупка).
 */
export function scenarioShownEvents(sc) {
  if (!sc || !SCENARIO_TYPES.includes(sc.type)) return [];
  if (sc.type === 'purchase') {
    if (!sc.ok) return [];
    return [scenarioEvent('scenario_shown', sc), ...(sc.hidden || []).map((h) => scenarioEvent('scenario_card_hidden', sc, { variant: h.id, reason: h.reasons[0] }))];
  }
  return [scenarioEvent(sc.show ? 'scenario_shown' : 'scenario_skipped', sc)];
}

/**
 * Действие клиента → события журнала и действие для частоты. Решение (перевод, план, «Оставить как есть») пишет
 * и выбор варианта; choose — выбор без действия (раскрыл вариант, посмотрел сроки кредита).
 */
const ACTIONS = Object.freeze({
  choose: { events: ['variant'], guard: null },
  transfer: { events: ['variant', 'transfer'], guard: 'accepted' },   // «Перевести {amount} ₽ на накопительный счёт»
  link: { events: ['open_terms'], guard: 'accepted' },                // открыл страницу продукта с условиями
  save_plan: { events: ['variant', 'save_plan'], guard: 'accepted' }, // сохранил план «Копить к дате»
  keep: { events: ['variant', 'keep'], guard: 'declined' },           // «Оставить как есть», «Пока не решать»
  later: { events: ['later'], guard: 'declined' },                    // «Не сейчас»
  close: { events: ['close'], guard: 'dismissed' },                   // закрыл без выбора
  opt_out: { events: ['optout'], guard: 'opt_out' },                  // «Не показывать такие сценарии»
  opt_in: { events: ['optin'], guard: 'opt_in' },                     // включил снова в «Мои данные»
  resume: { events: ['resume'], guard: 'resume' },                    // снял паузу в «Мои данные»
});

/**
 * Действие клиента: новое состояние частоты и события для журнала.
 * act: { action, variant?, amount?, where?, date?, scenario? } — action из ACTIONS; amount — сумма, которую выбрал
 * клиент (в журнал — только корзина); where — где выключил сценарии: card (по умолчанию) или data; date — день
 * действия (по умолчанию — день карточки); scenario — вид сценария для действий из «Мои данные» (sc = null).
 * Если отказ включил паузу, добавляется scenario_pause.
 */
export function scenarioAction(guard, sc, act, rules = SCENARIO_RULES) {
  const R = { ...SCENARIO_RULES, ...(rules || {}) };
  const s = sc || {};
  const a = act || {};
  let g = guardOf(guard);
  const spec = hasOwn(ACTIONS, a.action) ? ACTIONS[a.action] : null;
  if (!spec) return { guard: g, events: [] };
  const type = SCENARIO_TYPES.includes(s.type) ? s.type : SCENARIO_TYPES.includes(a.scenario) ? a.scenario : null;
  if (!type) return { guard: g, events: [] };
  const date = isDate(a.date) ? a.date : type === 'purchase' ? s.today : s.date;
  const variant = a.variant || (a.action === 'transfer' || a.action === 'save_plan' ? 'save' : a.action === 'keep' ? 'keep' : null);
  const base = sc && sc.type ? sc : null;
  const ev = (name, extra) => scenarioEvent(name, base, { scenario: type, ...extra });
  const events = [];
  for (const e of spec.events) {
    if (e === 'variant') events.push(ev('scenario_variant', { variant, amount: a.amount }));
    else if (e === 'later' || e === 'close') events.push(ev('scenario_dismiss', { how: e }));
    else if (e === 'optout') events.push(ev('scenario_optout', { where: a.where === 'data' ? 'data' : 'card' }));
    else if (e === 'optin') events.push(ev('scenario_optin', { what: 'optout' }));
    else if (e === 'resume') events.push(ev('scenario_optin', { what: 'pause' }));
    else events.push(ev('scenario_action', { variant, action: e }));
  }
  if (spec.guard) {
    const before = typeState(g, type).pausedUntil;
    g = recordScenario(g, { type, key: s.key, date, trigger: s.trigger, action: spec.guard }, R);
    const after = typeState(g, type).pausedUntil;
    if (after && after !== before) events.push(ev('scenario_pause', { days: R.pauseDays }));
  }
  return { guard: g, events };
}

const bandRank = (b) => SCENARIO_BANDS.amount.indexOf(b);

/**
 * Проверка журнала событий сценариев (ТС-13, ТС-16, ТС-22): только известные события и параметры; значения — коды
 * из закрытых списков и корзины; единственное число — days у scenario_pause; если прогноз учитывал выписку — корзин
 * нет (и у событий после такого показа); кредитные варианты — только в scenario_shown расчёта покупки, рядом с keep
 * и own или move, при данных банка — от корзины 50k_150k; без согласия у скрытых вариантов одна причина consent и
 * доступного кредита нет. Принимает события { name, params } и записи журнала { name, ts, ...параметры }.
 * Ответ — [[событие, параметр, код]]; пустой массив — порядок.
 */
export function auditScenarioEvents(events) {
  const problems = [];
  const lastBasis = {};
  let calc = null; // последний расчёт покупки: был ли доступный кредит и причины скрытых вариантов
  for (const e of events || []) {
    if (!e || typeof e.name !== 'string' || !(e.name.startsWith('scenario_') || e.name.startsWith('purchase_'))) continue;
    const keys = EVENT_PARAMS[e.name];
    if (!keys) { problems.push([e.name, null, 'unknown_event']); continue; }
    const p = e.params && typeof e.params === 'object' ? e.params : Object.fromEntries(Object.entries(e).filter(([k]) => k !== 'name' && k !== 'ts' && k !== 'stream'));
    for (const [k, v] of Object.entries(p)) {
      if (!keys.includes(k)) { problems.push([e.name, k, 'unknown_param']); continue; }
      if (v == null) continue;
      if (k === 'days') { if (!(Number.isInteger(v) && v > 0 && v <= MAX_PAUSE_DAYS)) problems.push([e.name, k, 'bad_days']); continue; }
      if (Array.isArray(v) !== (k === 'variants')) { problems.push([e.name, k, 'shape']); continue; }
      for (const y of Array.isArray(v) ? v : [v]) {
        if (typeof y !== 'string' || !CODE.test(y)) { problems.push([e.name, k, typeof y === 'number' ? 'number' : typeof y === 'boolean' ? 'flag' : 'not_code']); break; }
        if (!EVENT_VALUES[k].includes(y)) { problems.push([e.name, k, 'not_allowed']); break; }
      }
    }
    const sc = p.scenario;
    if ((e.name === 'scenario_shown' || e.name === 'scenario_skipped') && sc) lastBasis[sc] = p.basis || null;
    const basis = p.basis || (sc ? lastBasis[sc] : null);
    if (basis === 'bank_statement') for (const k of BAND_PARAMS) if (p[k] != null) problems.push([e.name, k, 'band_with_statement']);
    if (p.share_band != null && sc !== 'payday') problems.push([e.name, 'share_band', 'share_outside_payday']);
    if (p.horizon_band != null && sc !== 'purchase') problems.push([e.name, 'horizon_band', 'horizon_outside_purchase']);
    const vs = Array.isArray(p.variants) ? p.variants : [];
    const credits = vs.filter((y) => EVENT_CREDIT.includes(y));
    if (credits.length && (e.name !== 'scenario_shown' || sc !== 'purchase')) problems.push([e.name, 'variants', 'credit_outside_purchase']);
    // на экране расчёта одна кредитная строка, вторая открывается «Сравнить» (дизайн сценариев, 3.1)
    if (credits.length > 1) problems.push([e.name, 'variants', 'credit_more_than_one']);
    if (e.name === 'scenario_compare' && !EVENT_CREDIT.includes(p.variant)) problems.push([e.name, 'variant', 'not_credit']);
    if (EVENT_CREDIT.includes(p.variant) && e.name !== 'scenario_card_hidden' && sc !== 'purchase') problems.push([e.name, 'variant', 'credit_outside_purchase']);
    if (credits.length) {
      if (basis !== 'bank_statement' && !(bandRank(p.amount_band) >= bandRank('50k_150k'))) problems.push([e.name, 'amount_band', 'credit_small_amount']);
      if (!(vs.includes('keep') && (vs.includes('own') || vs.includes('move')))) problems.push([e.name, 'variants', 'credit_without_free']);
    }
    if (e.name === 'scenario_shown' && sc === 'purchase') calc = { credit: credits.length > 0, reasons: [] };
    if (e.name === 'scenario_card_hidden') {
      if (!EVENT_CREDIT.includes(p.variant)) problems.push([e.name, 'variant', 'not_credit']);
      if (calc && p.reason != null) {
        calc.reasons.push(p.reason);
        if (calc.reasons.includes('consent') && calc.reasons.some((y) => y !== 'consent')) problems.push([e.name, 'reason', 'reasons_not_exclusive']);
        if (p.reason === 'consent' && calc.credit) problems.push([e.name, 'reason', 'credit_without_consent']);
      }
    }
  }
  return problems;
}

// ---------------------------------------------------------------------
// Входы сценариев из состояния модели (данные API банка и прогноз)
// ---------------------------------------------------------------------
const stateMode = (state) => (state.mode === 'statements' ? 'statements' : state.mode === 'manual' ? 'manual' : 'bank');
/** Согласие из состояния: offersConsent и версия текста из fc.consents (без версии — первая). */
const stateConsent = (state) => ({ offers: state.offersConsent === true, version: num(state.offersConsentVersion, 1) });

/**
 * Прогноз до даты until: прогноз модели с продлённым горизонтом и ежемесячными платежами принятых рассрочек
 * (в прогнозе модели их нет: до 31 декабря они не начинаются). Ответ: { asOf, opening, days }.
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
 * Ряд прогноза с дня date: остаток на начало ряда и дни с date включительно. Сегодня демо — конец дня as_of и дни
 * после него; будущий день — конец предыдущего дня и дни с date. Дня нет в прогнозе — null.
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

/** Долги клиента в банке на дату date: использованный кредитный лимит до выплаты, кредит на покупку до последнего платежа. */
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

/**
 * Накопительный счёт из состояния: свой счёт (ставка и остаток — из данных банка, остаток — с переводами клиента
 * из сценариев) или условия нового счёта (client.preapproved.savings_account, если банк их передаёт); начисление,
 * снятие и пометка «условно» — из данных, без них — условия демо (DEMO_SAVINGS). В контексте модели запасной счёт
 * создаётся всегда, поэтому свой счёт — со ставкой или остатком больше нуля.
 */
function stateSavings(state, extra) {
  const ctx = state.ctx;
  const a = ctx.saveAccount || {};
  const has = !!(num(a.rate) > 0 || num(a.balance) > 0);
  const offer = (ctx.preapproved && ctx.preapproved.savings_account) || null;
  const rate = has ? num(a.rate) : offer ? num(offer.rate != null ? offer.rate : offer.rate_apr) : 0;
  const terms = has ? a : offer || {};
  const out = {
    has, balance: has ? Math.round(num(savingsBalance(state))) : 0, rate,
    accrual: terms.accrual || null, withdrawAnytime: terms.withdraw_anytime != null ? !!terms.withdraw_anytime : null,
    ...(terms.conditional != null ? { conditional: !!terms.conditional } : {}),
  };
  // правило начисления передали во входе — пометка «условно» данных к нему не относится
  if (extra && extra.accrual != null && extra.conditional == null) delete out.conditional;
  return { ...out, ...(extra || {}) };
}

/** Поступления минус списания по месяцам операций банка: последние months полных месяцев до today. */
function historyMonths(transactions, today, months) {
  const cur = monthKey(today);
  const sums = new Map();
  for (const t of transactions || []) {
    if (!t || !isDate(t.date)) continue;
    const mk = monthKey(t.date);
    if (mk >= cur) continue;
    sums.set(mk, (sums.get(mk) || 0) + num(t.amount));
  }
  return [...sums].sort((a, b) => (a[0] < b[0] ? -1 : 1)).slice(-months).map(([month, net]) => ({ month, net: Math.round(net) }));
}

/**
 * PayoutInput из состояния модели для дня date (по умолчанию — «сегодня» демо): последняя выплата банка не раньше
 * чем за payoutWindowDays дней до date. Нет такой выплаты, дата раньше «сегодня» или данные не банка («Мои выписки»:
 * выплат банка нет, сценарий не строится — СЦ-36) — null.
 * opts: { date, guard, consent, basis, bankState, kinds, debts, savings, rules }; режим, основа прогноза и согласие
 * по умолчанию — из состояния (state.mode, state.accounts, state.offersConsent и state.offersConsentVersion).
 */
export function payoutScenarioInput(state, opts = {}) {
  const ctx = state.ctx;
  const R = rulesOf(opts);
  const date = isDate(opts.date) ? opts.date : ctx.asOf;
  if (date < ctx.asOf || stateMode(state) !== 'bank') return null;
  const kinds = opts.kinds || PAYOUT_KINDS;
  const until = addDays(date, Math.max(R.upcomingDays, R.shortfallDays, R.checkDays + 31) + R.payoutWindowDays);
  const list = bankPayouts(state, addDays(date, -R.payoutWindowDays - 1), until);
  const payout = list.filter((p) => kinds.includes(p.kind) && p.date <= date && diffDays(p.date, date) <= R.payoutWindowDays).pop();
  if (!payout) return null;
  const basis = basisCode(opts.basis || basisOf(state));
  const ownExtra = walletIn(state) > 0 || Number(state.limitCut) > 0;
  const bankState = basis === 'bank_statement' || ownExtra ? opts.bankState || bankOnly(state) : null;
  const main = seriesFrom(scenarioProjection(state, until), date, ctx.asOf);
  // прогноза только по данным банка нет — расчёт вернёт no_bank_forecast (СЦ-30)
  const bank = bankState ? seriesFrom(scenarioProjection(bankState, until), date, ctx.asOf) : null;
  if (!main) return null;
  const next = list.find((p) => p.date > date) || null;
  const nextSame = payout.kind === 'vacation_pay' ? null : list.find((p) => p.date > payout.date && p.kind === payout.kind) || null;
  return {
    date, payout: { date: payout.date, kind: payout.kind, amount: payout.amount },
    nextPayout: next ? { date: next.date, kind: next.kind, amount: next.amount } : null,
    nextSame: nextSame ? { date: nextSame.date, kind: nextSame.kind } : null,
    balance: main.balance, days: main.days, ownExtra,
    bankBalance: bank ? bank.balance : null, bankDays: bank ? bank.days : null,
    spendHistory: ctx.history ? ctx.history.days.map((d) => d.amount) : [],
    savings: stateSavings(state, opts.savings),
    debts: opts.debts || activeDebts(state, date),
    consent: opts.consent || stateConsent(state),
    mode: 'bank', basis,
    guard: opts.guard || null,
    rules: opts.rules || null,
  };
}

/**
 * PurchaseInput из состояния модели: прогноз на год вперёд (и на срок кредита на покупку или плана по карте после даты покупки
 * плюс месяц), накопительный счёт, предодобренные кредит на покупку и кредитная карта, доход и платежи по кредитам банка,
 * поступления и списания по месяцам. «Сегодня» — as_of контекста (в «Мои выписки» — дата устройства).
 * opts: { amount, date, purpose, consent, basis, bankState, useSavings, savings, risk, rules }.
 */
export function purchaseScenarioInput(state, opts = {}) {
  const ctx = state.ctx;
  const R = rulesOf(opts);
  const today = ctx.asOf;
  const date = isDate(opts.date) ? opts.date : today;
  const mode = stateMode(state);
  const bankData = mode === 'bank';
  const pre = (bankData && ctx.preapproved) || {};
  const ins = pre.installment || null;
  const cl = pre.credit_limit || null;
  const cc = pre.credit_card || null;
  const term = Math.max(R.planMonths, ...((ins && ins.months) || []).map(Number).filter((m) => m > 0));
  const until = [addDays(today, R.projectionDays), addDays(addMonths(date > today ? date : today, term), R.tailDays + 1)].sort().pop();
  const proj = scenarioProjection(state, until);
  const basis = basisCode(opts.basis || basisOf(state));
  const ownExtra = bankData && (walletIn(state) > 0 || Number(state.limitCut) > 0);
  const bank = bankData && (basis === 'bank_statement' || ownExtra) ? scenarioProjection(opts.bankState || bankOnly(state), until) : null;
  const s = settingsOf(state);
  const income = bankData ? Math.round(num(s.gross) * (1 - num(ctx.ndfl, 0.13))) : 0;
  const debtPayments = bankData ? (state.products || []).reduce((sum, p) => {
    if (p.type === 'installment' && isDate(p.last_date) && p.last_date > today) return sum + num(p.monthly);
    if (p.type === 'limit' && p.date <= today && today < p.payday) return sum + num(p.limit) + num(p.cost);
    return sum;
  }, 0) : 0;
  // ставка кредита на покупку — из его условий; в демо её нет — ставка предодобренного лимита (условно)
  const instRate = ins ? (ins.rate_apr != null ? ins.rate_apr : cl ? cl.rate_apr : null) : null;
  return {
    today, amount: opts.amount, date, purpose: opts.purpose || 'purchase',
    balance: proj.opening, days: proj.days, horizonEnd: ctx.horizonEnd, ownExtra,
    bankBalance: bank ? bank.opening : null, bankDays: bank ? bank.days : null,
    spendHistory: ctx.history ? ctx.history.days.map((d) => d.amount) : [],
    savings: stateSavings(state, opts.savings),
    useSavings: !!opts.useSavings,
    products: {
      installment: ins && instRate != null ? { maxAmount: ins.max_amount, months: ins.months, rateApr: instRate, pskRange: ins.psk_range || null, conditional: ins.rate_apr == null } : null,
      card: cc ? {
        limit: cc.amount != null ? cc.amount : cc.limit, rateApr: cc.rate_apr, graceDays: cc.grace_days, pskRange: cc.psk_range || null,
        serviceFee: cc.service_fee || 0, minPaymentPct: cc.min_payment_pct, minPaymentMin: cc.min_payment_min, graceOn: cc.grace_on,
        graceBreak: cc.grace_break || null, conditional: !!cc.conditional,
      } : cl ? { limit: cl.amount, rateApr: cl.rate_apr, ...DEMO_CARD, pskRange: null, conditional: true } : null,
    },
    risk: { overdue12m: false, debtPayments, income, ...(opts.risk || {}) },
    history: bankData ? historyMonths(ctx.transactions, today, R.chronicMonths) : [],
    consent: opts.consent || stateConsent(state),
    mode, basis,
    statementOffers: state.statementOffers === true,
    rules: opts.rules || null,
  };
}
