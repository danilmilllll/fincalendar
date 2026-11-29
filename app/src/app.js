import {
  RULES, buildContext, buildStatementsContext, initialState, settingsOf, offers, monthView, monthEvents, dayInfo, yearRows,
  scoringSignals, auditCareful, auditEvents, shownPayload, acceptOffer, cancelOffer, hideOffer, restoreOffer, forecast,
  balanceOn, minBetween, workingDays, advance, monthKey, monthParts, monthDays, shiftMonth, addDays, diffDays,
  weekday, daysInMonth, isOffDay, inCalendar, spendCharacter, verdict, spendView, spendOps, categoryOps, categoryInfo,
  ruleAllowed, ruleScope, ruleCovers, ruleKey, sharedLabel, withCategoryRule, regularView, foundList, setRecurringStatus, planImport, addStatement,
  removeStatement, removeAllStatements, hasOwnStatements, storedRecords, restoreRecords, STORE_KEYS, bankOffersAllowed, basisOf, bankOnly, avgDaily, statementHistory, statementsThin, verdictFor,
  recurringIdFor, BANK_NAME_ID, ymd, sizeBand, scrubParams, recurringEventParams,
  cardBalance, savingsBalance, withTransfer, withoutTransfer, withPurchase, withoutPurchase, withSavePlan, withoutSavePlan,
  transfersOf, purchasesOf, savePlansOf,
} from './model.js';
import {
  SCENARIO_RULES, payoutScenarioInput, payoutSavingsScenario, payoutSavingsAmount, purchaseScenarioInput, purchaseScenario,
  scenarioGuard, scenarioGuardStore, recordScenario, scenarioStatus, scenarioShownEvents, scenarioOnScreen, scenarioAction,
  scenarioEvent, productLink, auditScenarioEvents, depositInterest, DEMO_SAVINGS, amountBand, creditWaitHours,
} from './scenarios.js';
import { CATEGORIES, categoryById, categorize, foldForMatch, isOwnTransfer, spendingByCategory } from './categories.js';
import { importStatement, LOW_CONFIDENCE } from './statement/index.js';
import { platform, hasNative, openBankApps, readPickedFile, installBridge, launchParams, FILE_ACCEPT, SHELL_ORIGIN } from './bridge.js';
import { createNav } from './nav.js';
import { MAX_AMOUNT, LIMITS_KEY, limitPeriod, limitStatus, cleanLimits, spentIn, CATS_KEY, SUB_NAME_MAX, cleanCats, catsEmpty, subsOf, addSub, renameSub, removeSub, subOf, similarCount, setOpSub, subTotals, setTag, tagTotals, setCatMode, reviewQueue, markReviewed, pruneCats, resetSubs, spendRange } from './budget.js';

// =====================================================================
// Финкалендарь — интерфейс MVP v3 (DOM). Модель — app/src/model.js и app/src/categories.js (чистые функции),
// разбор выписок — app/src/statement/, сценарии «что будет, если…» — app/src/scenarios.js (чистые функции),
// связь с Android-оболочкой — app/src/bridge.js.
// Экраны и правила — docs/ux/mvp-v3-spec.md и docs/ux/scenarios.md, тексты — app/copy.md,
// хранение — docs/analytics/data-protection.md, §3.
// Порядок: тексты и форматирование → журнал событий → состояние и хранение → загрузка → шапка и вкладки →
// «Календарь» (блоки 1–6) → сценарии → «Траты» → «Предложения» → «Счета» → листы → импорт выписки →
// «Мои данные» → первый запуск → левая панель → действия и старт.
// Все строки из выписок и данных попадают в разметку только через esc().
// =====================================================================

const $ = (id) => document.getElementById(id);
const COPY = JSON.parse($('copy-ru').textContent);
const NB = ' ';
// Параметры адреса (bridge.js, launchParams). Проверочные — ?debug=1, ?api=fail, ?today=, ?offers=v1 — действуют только
// с диска и с локального адреса, где работают сценарии проверки и CI; в Android-оболочке и на других адресах их нет.
// ?hints=0 — сессия юзабилити-теста: «Что посмотреть за 3 минуты» и «Ещё что попробовать» скрыты, чтобы подсказки
// не решали задачи за участника
const LP = launchParams(location);
const DEBUG = LP.debug;
const FAIL_API = LP.failApi;
const NO_HINTS = LP.noHints;
const EV = (window.__fcEvents = window.__fcEvents || []);
window.__fcMissing = [];
const isDesktop = () => matchMedia('(min-width: 861px)').matches;
const reduceMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const PLATFORM = platform();
const NATIVE = hasNative();

// ---------------------------------------------------------------------
// Тексты (app/copy.md) и форматирование чисел и дат
// ---------------------------------------------------------------------
function plural(n, one, few, many) {
  n = Math.abs(n) % 100;
  const n1 = n % 10;
  if (n > 10 && n < 20) return many;
  if (n1 > 1 && n1 < 5) return few;
  if (n1 === 1) return one;
  return many;
}
/** Число для выбора формы слова: значение может прийти уже отформатированным («3 526», «−7 474»). */
const plNum = (v) => Number(String(v == null ? '' : v).replace(/\s/g, '').replace('−', '-').replace(',', '.')) || 0;
function fill(tpl, p = {}, key = '') {
  return tpl
    .replace(/\{(\w+):([^{}/]+)\/([^{}/]+)\/([^{}]+)\}/g, (_, k, a, b, c) => plural(plNum(p[k]), a, b, c))
    .replace(/\{(\w+)\}/g, (_, k) => {
      if (p[k] == null) { window.__fcMissing.push(`${key}:${k}`); return ''; }
      return String(p[k]);
    })
    .replace(/отпускные придёт/g, 'отпускные придут') // согласование по числу (copy.md, 17.1)
    .replace(/ +—/g, `${NB}—`); // перед тире — неразрывный пробел и в подставленных значениях (copy.md, раздел 0)
}
/** Текст по ключу copy.md; edit — правка шаблона до подстановки (например, убрать хвост без даты). */
function t(key, p, edit) {
  let s = COPY.t[key];
  if (s == null) { window.__fcMissing.push(key); return ''; }
  if (edit) s = edit(s);
  return fill(s, p, key);
}
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
/** Текст для HTML (с экранированием). */
const te = (key, p, edit) => esc(t(key, p, edit));
/** Варианты текста через « / » (aria-label дня); ненайденный ключ попадает в window.__fcMissing, как у t(). */
const alts = (key) => { if (COPY.t[key] == null) window.__fcMissing.push(key); return (COPY.t[key] || '').split(' / '); };
/**
 * Текст с выделенными значениями: параметры из marks подставляются в <b> (сумма нехватки красным в выводе, 4.1.1).
 * Знак ₽ после значения входит в выделение. Всё остальное экранируется.
 */
function teMark(key, p, marks, edit) {
  const tok = {};
  const q = { ...p };
  marks.forEach((k, i) => { tok[k] = `\u0001${i}\u0001`; q[k] = tok[k]; });
  let html = te(key, q, edit);
  marks.forEach((k) => { html = html.replace(new RegExp(`${tok[k]}(${NB}₽)?`), (_, r) => `<b>${esc(p[k])}${r || ''}</b>`); });
  return html;
}

const NF = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 0 });
const num = (n) => NF.format(Math.abs(Math.round(n))).replace(/[  ]/g, NB);
const sgn = (n) => (Math.round(n) < 0 ? '−' : '') + num(n);
const rub = (n) => `${sgn(n)}${NB}₽`;
const srub = (n) => `${Math.round(n) > 0 ? '+' : Math.round(n) < 0 ? '−' : ''}${num(n)}${NB}₽`;
/** Ставка в процентах: число до сотых (0.0826 → 8.26) и текст с запятой (0.0826 → «8,26», 0.31 → «31»). */
const pctNum = (rate) => Math.round(Number(rate) * 10000) / 100;
const pctOf = (rate) => String(pctNum(rate)).replace('.', ',');
const MON = COPY.months, WD = COPY.weekdays, NAMES = COPY.names, PAY = COPY.payouts, CH = COPY.chars;
const API_JSON = JSON.parse($('bank-api').textContent);
const CAL_JSON = JSON.parse($('calendar-2026').textContent);
const YEAR = CAL_JSON.year;
const mon = (date) => MON[+date.slice(5, 7) - 1];
const monOf = (mk) => mon(`${mk}-01`);
/** «1 ноября»; год — только если он не 2026: «10 января 2027». */
const fdate = (date) => `${+date.slice(8, 10)}${NB}${mon(date).gen}${+date.slice(0, 4) !== YEAR ? ` ${date.slice(0, 4)}` : ''}`;
const fullDate = (date) => `${+date.slice(8, 10)}${NB}${mon(date).gen} ${date.slice(0, 4)}`;
const cap1 = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const nameOf = (id) => NAMES[id] || { name: id, lc: id, acc: id };
const payw = (kind) => PAY[kind] || { cap: 'Поступление', nom: 'поступление', gen: 'поступления' };
/** Конец окна лимита трат: день выплаты, а если выплаты в горизонте нет — последний день прогноза. */
const cutTill = (o) => o.payday || o.until;
const cutGen = (o) => (o.payday ? payw(o.payout).gen : fdate(o.until));
/** Лимит трат с завтрашнего дня или с более поздней даты (окно после предыдущего минуса, C-36): тогда текст называет начало. */
const cutKey = (o, key) => (o.fromTomorrow === false ? `${key}_from` : key);
const cutP = (o) => ({ cap: num(o.cap), payday: fdate(cutTill(o)), from: fdate(o.from), until: fdate(o.until), avg: num(o.avg), payout_gen: cutGen(o) });
const cutTitle = (o, key) => t(cutKey(o, key), cutP(o));
function wdList(wds) {
  const parts = wds.map((w, i) => (i ? WD[w].datPl.replace(/^по\s+/, '') : WD[w].datPl));
  return parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(', ')} и ${parts[parts.length - 1]}`;
}
const half = (h) => (h === 'after_salary' ? 'после зарплаты' : 'после аванса'); // {half}, copy.md раздел 0
/** Размер файла для плашки «Файл PDF, 240 КБ»: имя файла не показываем нигде (П-2). */
function fsize(bytes) {
  if (bytes >= 1048576) return `${(bytes / 1048576).toFixed(1).replace('.', ',')}${NB}МБ`;
  return `${num(Math.max(1, Math.round(bytes / 1024)))}${NB}КБ`;
}
const kindName = (kind) => (kind === 'pdf' ? 'PDF' : kind === 'csv' ? 'CSV' : '');
const catName = (id) => (COPY.t[`cat.name.${id}`] != null ? COPY.t[`cat.name.${id}`] : (categoryById(id) || { name: id }).name);
const catColor = (id) => (categoryById(id) || { color: '#9AA8D6' }).color;
const ICON = {
  chev: '<svg class="chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 5l7 7-7 7"/></svg>',
  down: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>',
  x: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>',
  shield: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3l7.5 3v5.5c0 4.6-3.1 8.4-7.5 9.5-4.4-1.1-7.5-4.9-7.5-9.5V6z"/><path d="M8.8 12.2l2.2 2.2 4.4-4.6"/></svg>',
  file: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5M9 13h6M9 17h4"/></svg>',
  warn: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 4l9 16H3z"/><path d="M12 10v4.5M12 17.5v.5"/></svg>',
  cal: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="5" width="16" height="15" rx="2.5"/><path d="M4 10h16M9 3v4M15 3v4"/></svg>',
  back: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 5l-7 7 7 7"/></svg>',
};

// ---------------------------------------------------------------------
// Журнал событий для метрик: window.__fcEvents (docs/ux/mvp-v3-spec.md, раздел 7).
// Только коды, счётчики, флаги и даты прогноза демо-клиента; без текстов операций и имён файлов (7.4).
// ---------------------------------------------------------------------
let counterTimer = 0;
/**
 * «Мои выписки»: в журнале нет дат и сумм календаря клиента — только коды и счётчики (7.4, П-9). Демо-клиент
 * с выпиской в прогнозе: даты — null, суммы — корзинами шкалы amount_band (metrics.md, B-M17): по журналу нельзя восстановить операции выписки.
 */
function scrub(params) {
  const how = MODE === 'statements' ? 'statements' : basisOf(S) === 'bank_statement' ? 'bank_statement' : null;
  return scrubParams(params, how, amountBand);
}
/** Порядковые коды регулярных платежей из выписок за сеанс (r1, r2…): только в памяти, из данных выписки не вычисляются. */
const REC_CODES = new Map();
const recEvt = (id, source) => recurringEventParams(source === 'statement' ? (S.stRec || []).find((x) => x.id === id) || { id } : { id }, source, REC_CODES);
// события сценария покупки на пилоте идут в обезличенный поток anon (без псевдонима клиента): корзины суммы и срока
// плана нужны проверке «кредит аккуратно» и метрике, но не связываются с клиентом
const SCN_EVENTS = new Set(['scenario_shown', 'scenario_skipped', 'scenario_card_hidden', 'scenario_variant', 'scenario_action', 'scenario_dismiss', 'scenario_compare', 'scenario_explain']);
function track(name, params = {}) {
  const e = { name, ts: new Date().toISOString(), ...scrub(params) };
  if (name === 'purchase_open' || (SCN_EVENTS.has(name) && e.scenario === 'purchase')) e.stream = 'anon';
  EV.push(e);
  if (DEBUG) console.log('[fc]', name, params);
  if (!counterTimer) counterTimer = setTimeout(() => { counterTimer = 0; updateCounters(); }, 30);
}
// offer_shown — один раз на offer_id за одно открытие экрана (view_open / month_open)
let shownKeys = new Set();
let pendingShown = [];
const gapWarned = new Set();
let pendingGaps = [];
function newScreen() { shownKeys = new Set(); }
function queueShown(o, screen) { if (o && o.status === 'new') pendingShown.push([o, screen]); }
/** gap_warning_shown — один раз на дату разрыва; при выписке в прогнозе суммы не пишутся (5.2, И-7). */
function queueGap(n) { if (n) pendingGaps.push(n); }
function flushShown() {
  const basis = basisOf(S);
  for (const n of pendingGaps) {
    if (gapWarned.has(n.date)) continue;
    gapWarned.add(n.date);
    track('gap_warning_shown', { date: n.date, deficit: basis === 'bank_statement' ? null : n.deficit, cause: n.cause || 'spending', basis });
  }
  pendingGaps = [];
  const list = pendingShown;
  pendingShown = [];
  for (const [o, screen] of list) {
    const k = `${screen}|${o.id}`;
    if (shownKeys.has(k)) continue;
    shownKeys.add(k);
    track('offer_shown', shownPayload(o, screen, basis));
  }
}
function forgetShown(id) { for (const k of [...shownKeys]) if (k.endsWith(`|${id}`)) shownKeys.delete(k); }

// ---------------------------------------------------------------------
// Хранение на устройстве (docs/analytics/data-protection.md, §3). Все записи начинаются с «fc»:
// «Удалить всё» удаляет их одним проходом. Демо-клиент хранит на устройстве режим (fc.settings), тему (fc-theme),
// fc.scenarios, «Мои деньги» (fc.wallet), лимиты (fc.limits), подкатегории и метки (fc.cats); выписка, согласия,
// переводы, покупки и планы из сценариев и «клиент с запасом» живут только в памяти. «Мои выписки» — выписки,
// правила, решения по регулярным событиям, согласие на разбор выписок и fc.plan (планы «Копить к дате» и покупки).
// ---------------------------------------------------------------------
const store = {
  get(k) { try { const v = localStorage.getItem(k); return v == null ? null : JSON.parse(v); } catch (e) { return null; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* хранилище недоступно или заполнено — данные только на сеанс */ } },
  del(k) { try { localStorage.removeItem(k); } catch (e) { /* нечего удалять */ } },
  wipe() {
    try {
      const keys = [];
      for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (k && k.startsWith('fc')) keys.push(k); }
      for (const k of keys) localStorage.removeItem(k);
    } catch (e) { /* хранилище недоступно — в нём и нет записей */ }
  },
  keys() {
    const out = [];
    try { for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (k && k.startsWith('fc')) out.push(k); } } catch (e) { /* нет хранилища */ }
    return out;
  },
};
const PLAN_KEY = 'fc.plan';
// «Мои деньги»: записи клиента (наличные, карты и вклады других банков) — только на устройстве, fc.wallet.
// use — «Учитывать в прогнозе»: сумма таких записей прибавляется к началу прогноза клиента, не к данным банка
const WALLET_KEY = 'fc.wallet';
const WALLET_KINDS = ['cash', 'card', 'deposit', 'other'];
const WALLET_KIND_KEY = { cash: 'wallet.kind.cash', card: 'wallet.kind.card', deposit: 'wallet.kind.deposit', other: 'wallet.kind.other' };
const cleanWallet = (v) => (Array.isArray(v) ? v : []).filter((w) => w && WALLET_KINDS.includes(w.kind) && Number.isFinite(w.amount) && w.amount > 0 && w.amount <= MAX_AMOUNT)
  .slice(0, 50).map((w) => ({ id: String(w.id || '').slice(0, 40), kind: w.kind, name: String(w.name || '').slice(0, 40), amount: Math.round(w.amount), use: w.use === true, updated: String(w.updated || '').slice(0, 10) }));
let WALLET = cleanWallet(store.get(WALLET_KEY));
const walletUseSum = () => WALLET.reduce((a, w) => a + (w.use ? w.amount : 0), 0);
/** Есть что учитывать в предложениях банка с согласием 9.6: выписки демо, «Мои деньги» или планы покупок. */
const stOffersBasis = () => (MS.api.accounts || []).length > 0 || WALLET.length > 0 || savePlansOf(MS.api).length > 0 || purchasesOf(MS.api).some((x) => x.plan);
/** «Всего денег»: карта и накопительный счёт банка (в демо) и записи клиента. */
function walletTotal() {
  const demo = !isStatements();
  const bank = demo ? Math.max(0, Math.round(cardBalance(S))) + Math.max(0, Math.round(savingsBalance(S))) : 0;
  return bank + WALLET.reduce((a, w) => a + w.amount, 0);
}
const SETTINGS_KEY = STORE_KEYS.settings;
const THEME_KEY = STORE_KEYS.theme;
const CONSENT_VERSION = 1; // версия текстов согласий (docs/analytics/data-protection.md, §9)
// согласие на предложения — версия 2: в тексте есть сценарии «что будет, если…» (9.4); продукты банка в сценариях — с ней
const OFFERS_CONSENT_VERSION = SCENARIO_RULES.consentVersion;
const SCN_KEY = 'fc.scenarios';

/** «Сегодня» в «Мои выписки» — дата устройства (4.10); ?today=ГГГГ-ММ-ДД — только для проверок, с диска и локального адреса. */
function deviceToday() {
  if (LP.today) return LP.today;
  const d = new Date();
  return ymd(d.getFullYear(), d.getMonth() + 1, d.getDate());
}
const TODAY = deviceToday();

function readSettings() {
  const s = store.get(SETTINGS_KEY);
  return { mode: s && s.mode === 'statements' ? 'statements' : 'demo', onboarded: !!(s && s.onboarded === true) };
}
const SETTINGS = readSettings();
function saveSettings() { store.set(SETTINGS_KEY, { mode: MODE === 'statements' ? 'statements' : 'demo', onboarded: SETTINGS.onboarded }); }

/** Согласия: вид, значение, версия текста, дата (без ФИО). offers — только у демо-клиента и только в памяти. */
const CONSENT = { statement_processing: null, offers: null, statement_offers: null };
/** Версия текста согласия «Учитывать выписки и мои планы в предложениях банка» (data-protection.md, 9.6) — 2. */
const STATEMENT_OFFERS_VERSION = 2;
(function readConsents() {
  const list = store.get(STORE_KEYS.consents);
  if (!Array.isArray(list)) return;
  for (const c of list) {
    if (c && c.kind === 'statement_processing' && c.value === true && typeof c.date === 'string') {
      CONSENT.statement_processing = { value: true, version: Number(c.version) || CONSENT_VERSION, date: c.date, stored: true };
    }
  }
})();
const hasStatementConsent = () => !!(CONSENT.statement_processing && CONSENT.statement_processing.value);

const okDate = (d) => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d);
const okManual = (m) => m && typeof m.id === 'string' && typeof m.name === 'string' && m.name.length <= 40 && Number(m.amount) > 0 && Number(m.amount) <= MAX_AMOUNT
  && Number.isInteger(m.day) && m.day >= 1 && m.day <= 31 && ['monthly', 'semi', 'once'].includes(m.freq) && /^\d{4}-\d{2}$/.test(m.month);
/** План «Копить к дате» из записи на устройстве: сумма, дата покупки, взнос и даты взносов — без назначения покупки. */
const okPlan = (p) => p && typeof p.id === 'string' && p.id.length <= 40 && okDate(p.date) && Number(p.amount) > 0 && Number(p.per) > 0
  && Array.isArray(p.dates) && p.dates.length <= 120 && p.dates.every(okDate);
/** Покупка из «Планирую покупку» в «Мои выписки»: дата, сумма и название (до 40 символов) — только на устройстве. */
const okPurchase = (p) => p && typeof p.id === 'string' && p.id.length <= 40 && okDate(p.date) && Number(p.amount) > 0 && Number(p.amount) <= MAX_AMOUNT;
const cleanPurchase = (p) => ({ id: p.id, date: p.date, amount: Math.round(Number(p.amount)), ...(p.plan ? { plan: true } : {}), ...(typeof p.title === 'string' && p.title ? { title: p.title.slice(0, 40) } : {}) });
/** Принятые варианты, платежи вручную, указанный остаток, планы «Копить к дате» и покупки режима «Мои выписки» (fc.plan). */
function planRecord(st) {
  const products = (st.products || []).filter((p) => p.type === 'move' || p.type === 'cut');
  const status = {};
  for (const [k, v] of Object.entries(st.status || {})) if (v === 'accepted' || v === 'hidden') status[k] = v;
  const balance = st.settings && Number.isFinite(st.settings.balance) ? st.settings.balance : null;
  // покупка без сохранённого плана на устройстве не хранится (docs/analytics/data-protection.md, §3)
  const savePlans = savePlansOf(st).filter(okPlan).map((p) => ({ id: p.id, date: p.date, amount: p.amount, per: p.per, dates: [...p.dates], product: !!p.product, interest: Math.round(Number(p.interest) || 0) }));
  const purchases = (st.purchases || []).filter(okPurchase).map(cleanPurchase);
  if (!products.length && !Object.keys(status).length && !(st.manual || []).length && balance == null && !savePlans.length && !purchases.length) return null;
  return { products, status, manual: st.manual || [], balance, ...(savePlans.length ? { savePlans } : {}), ...(purchases.length ? { purchases } : {}) };
}

// ---------------------------------------------------------------------
// Состояние: модели двух режимов (MS), активная (S), предложения (O) и интерфейс (UI)
// ---------------------------------------------------------------------
const ctx = buildContext(API_JSON, CAL_JSON);
function statementsState() {
  let st = initialState(buildStatementsContext(CAL_JSON, TODAY));
  const data = {};
  for (const k of [STORE_KEYS.statements, STORE_KEYS.operations, STORE_KEYS.recurring, STORE_KEYS.rules]) data[k] = store.get(k);
  st = restoreRecords(st, data, TODAY);
  const plan = store.get(PLAN_KEY);
  if (plan && typeof plan === 'object') {
    const status = {};
    if (plan.status && typeof plan.status === 'object') for (const [k, v] of Object.entries(plan.status)) if (v === 'accepted' || v === 'hidden') status[k] = v;
    st = {
      ...st,
      products: Array.isArray(plan.products) ? plan.products.filter((p) => p && typeof p.id === 'string' && (p.type === 'move' || p.type === 'cut') && okDate(p.date || p.from)) : [],
      status,
      manual: Array.isArray(plan.manual) ? plan.manual.filter(okManual) : [],
      settings: Number.isFinite(plan.balance) ? { balance: plan.balance } : {},
      savePlans: Array.isArray(plan.savePlans) ? plan.savePlans.filter(okPlan).map((p) => ({ ...p, product: false })) : [],
      purchases: Array.isArray(plan.purchases) ? plan.purchases.filter(okPurchase).map(cleanPurchase) : [],
    };
  }
  return st;
}
// ?offers=v1 — только для проверок (с диска и локального адреса): демо-клиент с согласием на предложения первой версии,
// без сценариев в тексте
const OFFERS_V1 = LP.offersV1;
const MS = { api: initialState(ctx, OFFERS_V1 ? { offersConsent: true, offersConsentVersion: 1 } : { offersConsent: null }), statements: statementsState() };
if (OFFERS_V1) CONSENT.offers = { value: true, version: 1, date: ctx.asOf };
// проверка «кредит аккуратно»: согласие версии 1 дано до начала сеанса, поэтому в журнале его события нет
const CAREFUL = { requireConsent: true, initialConsent: OFFERS_V1 };
let MODE = SETTINGS.mode === 'statements' ? 'statements' : 'api';
let S = MS[MODE];
let O = null;
const UI = {
  view: 'month', month: monthKey(S.ctx.asOf), sel: null, loading: false, failedOnce: false, terms: {}, apiOpen: false,
  charForm: {}, theme: 'system', afterLoad: null, catUndo: null, scoredPanel: false, consentAsked: false, regOpen: false, installEvt: null, loadTimer: 0, tryOpen: false,
  // сценарии: «клиент с запасом» (только демо), сумма на ползунке дня выплаты, «Не трогаем … до …», последняя ссылка на продукт
  reserve: false, scnAmount: null, scnKey: null, pin: null, lastLink: null,
};
/** Частота сценариев и решения клиента (fc.scenarios). Решённые выплаты демо — только в памяти: «сегодня» демо не меняется. */
let G = scenarioGuard(store.get(SCN_KEY));
let PD = null; // сценарий дня выплаты на «сегодня» (payoutSavingsScenario)
let BUY = null; // экран «Планирую покупку»: поля формы, расчёт, выбранный кредитный вариант и срок
const scnLogged = new Set(); // показы и пропуски карточки дня выплаты, уже записанные в журнал: ключ выплаты и день
const isStatements = () => MODE === 'statements';
const modeCode = () => (isStatements() ? 'statements' : 'demo');
const asOf = () => S.ctx.asOf;
const curMonth = () => monthKey(S.ctx.asOf);
function setS(next) { S = next; MS[MODE] = next; }

/** Записать «Мои выписки» и согласие на разбор выписок; пустые записи удаляются (минимум данных на устройстве). */
function persist() {
  const st = MS.statements;
  const recs = storedRecords(st);
  for (const k of [STORE_KEYS.statements, STORE_KEYS.operations, STORE_KEYS.recurring, STORE_KEYS.rules]) {
    if (recs[k] && recs[k].length) store.set(k, recs[k]); else store.del(k);
  }
  const plan = planRecord(st);
  if (plan) store.set(PLAN_KEY, plan); else store.del(PLAN_KEY);
  const c = CONSENT.statement_processing;
  if (c && c.value && (c.stored || isStatements() || (st.accounts || []).length)) {
    c.stored = true;
    store.set(STORE_KEYS.consents, [{ kind: 'statement_processing', value: true, version: c.version, date: c.date }]);
  } else store.del(STORE_KEYS.consents);
}

function recompute() {
  // «Мои деньги» с «Учитывать в прогнозе» — общие для обоих режимов: сумма входит в начало прогноза клиента;
  // лимиты категорий — траты сверх лимита в прогнозе не повторяются
  const wu = walletUseSum();
  const lc = limitCutSum();
  if ((S.walletUse || 0) !== wu || (S.limitCut || 0) !== lc) setS({ ...S, walletUse: wu, limitCut: lc });
  O = offers(S);
  recomputeScenario();
}
/** Прогноз изменился: событие forecast_update; при выписке в прогнозе суммы не пишутся (И-7). */
function changed(reason) {
  recompute();
  const basis = basisOf(S);
  const min = O.fc.min;
  track('forecast_update', { min_balance: basis === 'bank_statement' || !min ? null : Math.round(min.balance), min_date: min ? min.date : null, gap_date: O.fc.firstNegative, reason, basis });
  // новый прогноз — новое состояние экрана: видимые кредитные офферы пишутся в журнал заново (аудит «аккуратно», C-35)
  for (const k of [...shownKeys]) if (/\|(limit|installment):/.test(k)) shownKeys.delete(k);
}
/** Границы листания месяцев: демо — 2026 год; «Мои выписки» — от первой выписки до конца горизонта (60 дней). */
function monthRange() {
  if (!isStatements()) return [`${YEAR}-01`, `${YEAR}-12`];
  let lo = curMonth();
  for (const a of S.accounts || []) if (monthKey(a.periodFrom) < lo) lo = monthKey(a.periodFrom);
  return [lo, monthKey(S.ctx.horizonEnd)];
}

// ---------------------------------------------------------------------
// Загрузка демо-клиента: имитация запроса к API банка (600–900 мс) со стеклянным скелетоном (4.1.7)
// ---------------------------------------------------------------------
function skeletonHtml() {
  return `<div class="load-h"><h2 role="status">${te('load.title')}</h2><p>${te('load.sub', { first_tx_date: fdate(ctx.firstTxDate) })}</p></div>
<div class="sk sk-hero glass" aria-hidden="true"></div><div class="sk sk-grid glass" aria-hidden="true">${'<i></i>'.repeat(35)}</div>`;
}
function startLoad(reason) {
  UI.loading = true;
  const sc = $('scroll');
  sc.setAttribute('aria-busy', 'true');
  sc.setAttribute('aria-label', t('aria.loading'));
  sc.innerHTML = skeletonHtml();
  renderHeader();
  renderTabs();
  track('api_request', { source: 'bank_api' });
  const t0 = performance.now();
  clearTimeout(UI.loadTimer);
  UI.loadTimer = setTimeout(() => {
    if (MODE !== 'api') return;
    if (FAIL_API && !UI.failedOnce) { UI.failedOnce = true; showLoadError(); return; }
    UI.loading = false;
    track('api_loaded', { ms: Math.round(performance.now() - t0), transactions: ctx.txCount });
    if (reason === 'switch') {
      changed('mode_switch');
      newScreen();
      track('view_open', { view: UI.view });
      toast(t('toast.mode.demo'));
    } else {
      recompute();
      newScreen();
      track('view_open', { view: UI.view });
      if (UI.view === 'month') track('month_open', { month: UI.month, from: 'load' });
    }
    render();
    afterData();
    // экран из «Что посмотреть за 3 минуты», заказанный из «Мои выписки», — после загрузки демо-клиента
    const after = UI.afterLoad;
    UI.afterLoad = null;
    if (after) after();
  }, 600 + Math.floor(Math.random() * 301));
}
function showLoadError() {
  UI.afterLoad = null;
  track('api_error');
  const sc = $('scroll');
  sc.setAttribute('aria-busy', 'false');
  sc.removeAttribute('aria-label');
  sc.innerHTML = `<section class="card glass err-card" role="alert"><h3>${te('load.error.title')}</h3><p>${te('load.error.text_statements')}</p>
<div class="acts"><button class="btn pri" type="button" data-act="retry">${te('load.error.retry')}</button><button class="btn sec" type="button" data-act="fail-statements">${te('load.error.statements')}</button></div></section>`;
}
/** «Мои выписки»: данные читаются с устройства сразу, без загрузки из API (4.1.7). */
function showStatements(reason) {
  clearTimeout(UI.loadTimer);
  UI.loading = false;
  UI.afterLoad = null;
  if (reason === 'switch') changed('mode_switch'); else recompute();
  newScreen();
  track('view_open', { view: UI.view });
  if (UI.view === 'month' && reason !== 'switch') track('month_open', { month: UI.month, from: 'load' });
  render();
  afterData();
}

// ---------------------------------------------------------------------
// Общий рендер, шапка и вкладки
// ---------------------------------------------------------------------
function render(opts = {}) {
  renderHeader();
  renderTabs();
  if (UI.loading) return;
  const sc = $('scroll');
  const keep = opts.keepScroll ? sc.scrollTop : 0;
  const act = document.activeElement;
  const fk = opts.focus || (act && sc.contains(act) && act.dataset ? act.dataset.fk : null);
  pendingShown = [];
  pendingGaps = [];
  const v = UI.view;
  sc.innerHTML = v === 'spend' ? spendHtml() : v === 'offers' ? offersHtml() : v === 'accounts' ? accountsHtml() : monthHtml();
  sc.setAttribute('aria-busy', 'false');
  sc.removeAttribute('aria-label');
  sc.scrollTop = keep;
  if (fk) {
    const el = sc.querySelector(`[data-fk="${CSS.escape(fk)}"]`);
    if (el) el.focus({ preventScroll: true });
  }
  if (opts.flush !== false) flushShown();
  if (v === 'month') { flushScenario(); observeScenario(); }
  renderPanel();
}

function renderHeader() {
  const v = UI.view, mk = UI.month || curMonth();
  $('hdr').dataset.view = v;
  const name = monOf(mk).name;
  let html;
  if (v === 'month') {
    html = `<button class="ttl" type="button" data-act="year" data-fk="hdr-year" aria-label="${esc(t('aria.month_btn', { month: `${name} ${mk.slice(0, 4)}` }))}"${UI.loading ? ' disabled' : ''}><small>${esc(mk.slice(0, 4))}</small><strong><span class="tt">${te('hdr.month', { month: name })}</span>${ICON.down}</strong></button>`;
  } else if (v === 'spend') {
    html = `<div class="ttl"><small>${te('hdr.spend_small')}</small><strong><span class="tt">${te('hdr.month', { month: name })}${+mk.slice(0, 4) !== YEAR ? ` ${esc(mk.slice(0, 4))}` : ''}</span></strong></div>`;
  } else if (v === 'offers') {
    // надзаголовка нет: «к событиям календаря» уже сказано строкой под шапкой (offers.sub)
    html = `<div class="ttl"><strong><span class="tt">${te('hdr.offers_title')}</span></strong></div>`;
  } else {
    html = `<div class="ttl"><small>${te('hdr.accounts_small')}</small><strong><span class="tt">${te('hdr.accounts_title')}</span></strong></div>`;
  }
  const keepFocus = document.activeElement && document.activeElement.dataset && document.activeElement.dataset.fk === 'hdr-year';
  $('hdrTtl').innerHTML = html;
  if (keepFocus) { const b = $('hdrTtl').querySelector('button'); if (b) b.focus({ preventScroll: true }); }
  const [lo, hi] = monthRange();
  const nav = v === 'month' || v === 'spend';
  const prev = $('hdrPrev'), next = $('hdrNext');
  prev.classList.toggle('hide', !nav);
  next.classList.toggle('hide', !nav);
  prev.disabled = UI.loading || !nav || mk <= lo;
  next.disabled = UI.loading || !nav || mk >= hi;
  // «Клиент с запасом · условно» — метка в шапке, пока включён переключатель демо (docs/ux/scenarios.md, 11.6)
  const wf = $('whatif');
  const on = UI.reserve && MODE === 'api';
  if (wf && wf.hidden === on) {
    wf.hidden = !on;
    wf.innerHTML = on ? `<span>${te('scn.demo.badge')}</span><button class="lnk" type="button" data-act="whatif-off" data-fk="whatif-off">${te('scn.demo.whatif_off')}</button>` : '';
  }
}
function renderTabs(squish) {
  const seg = $('seg');
  seg.dataset.v = UI.view;
  seg.setAttribute('aria-disabled', String(UI.loading));
  for (const b of seg.querySelectorAll('button')) {
    if (b.dataset.v === UI.view) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
    b.setAttribute('aria-disabled', String(UI.loading));
  }
  moveBlob(squish);
}
function moveBlob(squish) {
  const seg = $('seg'), blob = $('blob');
  const b = seg.querySelector(`button[data-v="${UI.view}"]`);
  if (!b) return;
  blob.style.width = `${b.offsetWidth}px`;
  blob.style.transform = `translateX(${b.offsetLeft}px)`;
  if (squish) { blob.classList.remove('squish'); void blob.offsetWidth; blob.classList.add('squish'); }
}

// ---------------------------------------------------------------------
// Названия и подписи событий
// ---------------------------------------------------------------------
const recOf = (id) => (S.stRec || []).find((x) => x.id === id) || null;
const recTitle = (id) => { const r = recOf(id); return r ? r.name || r.title : ''; };
const isFoundEv = (e) => (e.src === 'recurring' || e.src === 'st_rec') && e.status === 'found';
function evName(e) {
  switch (e.src) {
    case 'advance': case 'salary': case 'vacation_pay': return payw(e.src).cap;
    case 'recurring': return nameOf(e.recurringId).name;
    case 'planned': return nameOf(e.billId).name;
    case 'manual': return e.name;
    case 'st_rec': return recTitle(e.recurringId);
    case 'st_hist': return e.recurringId ? recTitle(e.recurringId) : e.counterparty || '';
    case 'limit_in': return t('month.list.row.limit_in');
    case 'limit_out': return t('month.list.row.limit_out');
    case 'save_in': return t('month.list.row.save_in');
    case 'save_pay': return t('month.list.row.save_pay');
    case 'inst_pay': return t('month.list.row.inst_pay', { name: nameOf(e.billId).name });
    case 'income_save': return t('month.list.row.income_save');
    case 'insurance': return t('month.list.row.insurance');
    // решения сценариев: перевод на накопительный счёт, покупка клиента, взнос плана и возврат накопленного к покупке
    case 'save_transfer': return t('scn.transfer.event');
    case 'purchase': { const p = e.purchaseId && purchasesOf(S).find((x) => x.id === e.purchaseId); return p && p.title ? t('scn.plan.mine', { what: p.title }) : t('scn.purchase.event'); }
    case 'plan_save': return t('scn.plan.event');
    case 'plan_back': return t('scn.plan.back');
    default: return '';
  }
}
function evNote(e) {
  // месяц выплаты — по графику, а не по дате зачисления: зарплату 10 января 2027 перед праздниками платят 30 декабря
  const mk = e.month || monthKey(e.date);
  const shiftNote = (requested) => {
    if (!requested || requested === e.date) return '';
    return ` · ${monthKey(requested) !== monthKey(e.date) ? t('month.list.note.shift_month', { req_date: fdate(requested) }) : t('month.list.note.shift')}`;
  };
  const req = (day) => { const { y, m } = monthParts(mk); return ymd(y, m, Math.min(day, daysInMonth(y, m))); };
  if (e.src === 'salary') return t('month.list.note.salary', { prev_month_gen: monOf(shiftMonth(mk, -1)).gen }) + shiftNote(e.requested || (e.hist ? req(ctx.salaryDay) : null));
  if (e.src === 'advance') {
    const w = workingDays(mk, ctx.cal);
    return t('month.list.note.advance', { h: w.firstHalf, wd: w.total }) + shiftNote(e.requested || (e.hist ? req(ctx.advanceDay) : null));
  }
  if (e.src === 'vacation_pay') return t('month.list.note.vacation_pay');
  if (e.src === 'recurring') {
    if (e.movedFrom) return t('month.list.note.moved', { old_date: fdate(e.movedFrom) });
    return t(S.recurringStatus[e.recurringId] === 'found' ? 'month.list.note.monthly_found' : 'month.list.note.monthly_confirmed');
  }
  if (e.src === 'st_rec' || e.src === 'st_hist') {
    if (e.movedFrom) return t('month.list.note.moved', { old_date: fdate(e.movedFrom) });
    return t(e.status === 'found' && !e.hist ? 'day.event.statement_found' : 'day.event.statement', { mask: e.mask || '' });
  }
  // оплата в два срока: первая часть — в срок, вторая — в день выплаты; перенос целиком — «перенесено с …»
  const split = e.src === 'planned' && e.productId ? (S.products || []).find((x) => x.id === e.productId) : null;
  if (split && e.part === 1) return t('month.list.note.split_now', { to: fdate(split.to) });
  if (e.src === 'planned' && e.movedFrom) return t(e.part === 2 ? 'month.list.note.split_rest' : 'month.list.note.moved', { old_date: fdate(e.movedFrom) });
  if (e.src === 'planned') return t('month.list.note.semi_planned');
  if (e.src === 'manual') return t(e.freq === 'semi' ? 'month.list.note.manual_semi' : e.freq === 'once' ? 'month.list.note.manual_once' : 'month.list.note.manual_monthly');
  if (e.src === 'save_pay') return `${nameOf(e.billId).lc} · ${rub(e.info)}`;
  if (e.productId) return t('day.event.product');
  return '';
}
const shownEvent = (e) => e.src !== 'other';

// --- характер дня (9.3) ---
function charLines(key) {
  const c = CH[key];
  if (!c) return [];
  return UI.charForm[key] === 'fallback' ? c.fallback : c.grid;
}
/** Легенда подписи (copy.md, раздел 4) — той же формой, что в сетке. */
function legendOf(key) {
  const c = CH[key];
  if (!c) return '';
  return UI.charForm[key] === 'fallback' ? c.legend.replace(c.grid.join(' '), c.fallback.join(' ')) : c.legend;
}
function charFull(info) {
  const c = CH[info.char.key];
  if (info.char.key === 'payout') {
    // выплата работодателя — «Выплата: аванс»; поступление из выписки — «Поступление: ООО „Студия Пиксель“»
    if (info.payout && PAY[info.payout.src]) return fill(c.full[0], { payout: payw(info.payout.src).nom });
    const name = info.payout ? evName(info.payout) : '';
    return name ? t('day.char.income', { name }) : t('day.char.income_plain');
  }
  if (info.char.key === 'off') return info.holiday ? c.full[1] || c.full[0] : c.full[0];
  return c.full[0];
}
/** Источники, у которых название — текст интерфейса: в середине фразы его пишем со строчной буквы. */
const UI_NAMED = new Set(['limit_in', 'limit_out', 'save_in', 'save_pay', 'inst_pay', 'income_save', 'insurance', 'save_transfer', 'purchase', 'plan_save', 'plan_back']);
/** Первая буква строчная — для названия в середине фразы; аббревиатура в начале («ООО …», «ЖКУ», «ИП …») — как в данных. */
function lcFirst(n) {
  const s = String(n || '');
  return /^\p{Lu}\p{Lu}/u.test(s) ? s : s.charAt(0).toLowerCase() + s.slice(1);
}
/**
 * Название события в середине фразы (aria-label дня, полоса дня): словарная форма из copy.md (17.1) или исходный
 * регистр названия из данных — «ЖКУ» и «ООО „Студия Пиксель“» диктор не читает как «жку».
 */
function evNameIn(e) {
  if (e.src === 'recurring') return nameOf(e.recurringId).lc;
  if (e.src === 'planned') return nameOf(e.billId).lc;
  if (PAY[e.src]) return payw(e.src).nom;
  const n = evName(e);
  return UI_NAMED.has(e.src) ? lcFirst(n) : n;
}
function savePayAria(e) {
  const a = alts('aria.day.save_pay');
  const p = { name_lc: nameOf(e.billId).lc, amount: num(e.info), back: num(e.amount), saved: num(e.saved + e.interest), card: num(e.amount) };
  if (e.amount < 0) return fill(a[2], p, 'aria.day.save_pay');
  return fill(e.saved > e.info ? a[1] : a[0], p, 'aria.day.save_pay');
}
function dayAria(info) {
  const d = info.date, w = WD[weekday(d)];
  const ev = alts('aria.day.events');
  const parts = info.events.filter((e) => e.amount !== 0 || infoEv(e)).map((e) => {
    if (e.src === 'save_pay') return savePayAria(e);
    if (e.src === 'inst_pay') return t('aria.day.inst_pay', { name_lc: nameOf(e.billId).lc, amount: num(e.info) });
    if (infoEv(e)) return fill(ev[1], { name_lc: evNameIn(e), amount: num(e.info) });
    if (e.dir === 'in' || e.amount > 0) return fill(ev[0], { payout: evNameIn(e), amount: num(e.amount) });
    if (isFoundEv(e)) return fill(ev[2], { name_lc: evNameIn(e), amount: num(e.amount) });
    return fill(ev[1], { name_lc: evNameIn(e), amount: num(e.amount) });
  });
  const fcs = alts('aria.day.forecast');
  const fcTxt = info.future && info.balance != null && !O.fc.noBalance ? fill(info.balance < 0 ? fcs[1] : fcs[0], { balance: sgn(info.balance) }) : fcs[2];
  return t('aria.day', { d: +d.slice(8, 10), month_gen: mon(d).gen, weekday: w.name, char_full: charFull(info), events: parts.length ? parts.join('; ') : ev[3], forecast: fcTxt });
}

// ---------------------------------------------------------------------
// «Календарь»: блок 1 — «На карте сейчас» и вывод (4.1.1)
// ---------------------------------------------------------------------
const VERDICT_KEY = { short: 'month.verdict.short', short_nopay: 'month.verdict.short_nopay', now_negative: 'month.verdict.now_negative', ok: 'month.verdict.ok', ok_days: 'month.verdict.ok_days' };
const ICON_OK = '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';
function splitLine(fc) {
  const accs = (fc.accounts || []).filter((a) => a.balance != null);
  if (!accs.length || (isStatements() && S.settings && S.settings.balance != null)) return '';
  const [cardT, accT] = (COPY.t['month.hero.split'] || '').split(' · ');
  const accE = (COPY.t['month.hero.split_est'] || '').split(' · ')[1] || accT || '';
  const parts = [];
  if (fc.card != null && cardT) parts.push(fill(cardT, { card_balance: sgn(fc.card) }, 'month.hero.split'));
  for (const a of accs) parts.push(fill(a.estimated ? accE : accT || '', { mask: a.mask || '', acc_balance: sgn(a.balance) }, 'month.hero.split'));
  // при одном счёте разбивка повторяет сумму над ней — не показываем
  return parts.length > 1 ? parts.join(' · ').replace(/ {2,}/g, ' ') : '';
}
function lastAccount() {
  return (S.accounts || []).reduce((m, a) => (!m || a.periodTo > m.periodTo ? a : m), null);
}
/** Текст с маской счёта; без номера счёта — шаблон без маски (cut убирает « {mask}» и соседние слова). */
const maskOr = (mask, key, p, cut) => (mask ? t(key, { ...p, mask }) : t(key, { ...p, mask: '' }, cut));
/** «Выписка {mask} — по…» без номера счёта — «Выписка — по…»: без двойного пробела перед тире. */
const noMask = (s) => s.replace(' {mask}', '');
/** Вход в импорт: на Android — «Запросить выписку» (открывает приложение банка), на ПК и в браузере — «Загрузить выписку». */
const impBtn = (key) => te(NATIVE ? key : 'acc.add_pc');
/** Часы и минуты устройства в момент открытия приложения — для режима «Мои выписки». */
const DEVICE_TIME = (() => { const d = new Date(); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; })();
/**
 * Время выгрузки данных банка: в демо — из данных демо (meta.as_of_time рядом с датой as_of), чтобы дата демо
 * не смешивалась со временем устройства; если времени в данных нет — строка показывает только дату.
 */
const BANK_TIME = (() => { const v = API_JSON.meta && API_JSON.meta.as_of_time; return typeof v === 'string' && /^\d{2}:\d{2}$/.test(v) ? v : ''; })();
/** «Обновлено {дата}» без времени, если времени выгрузки нет. */
const noTime = (s) => s.replace(', {time}', '');
function sourceLine() {
  const last = lastAccount();
  // «Мои выписки»: «сегодня» — дата устройства, время — тоже устройства
  if (isStatements()) return last ? t('month.hero.source_statements', { as_of: fdate(asOf()), time: DEVICE_TIME, until: fdate(last.periodTo) }) : '';
  const cut = BANK_TIME ? (x) => x : noTime;
  const p = { as_of: fdate(asOf()), time: BANK_TIME };
  if (last) return t('month.hero.source_import', { ...p, mask: last.mask || '', until: fdate(last.periodTo) }, (x) => (last.mask ? cut(x) : noMask(cut(x))));
  return t('month.hero.source', p, cut);
}
/** Выписка устарела, если конец её периода раньше «сегодня» больше чем на 14 дней (Д-5). */
const isStale = (a) => diffDays(a.periodTo, asOf()) > RULES.staleDays;
const staleAccount = () => (S.accounts || []).find(isStale) || null;
function verdictHtml(fc) {
  if (fc.noBalance) {
    return `<div class="verdict none"><span class="vi" aria-hidden="true">?</span><span class="vt">${te('month.verdict.no_balance')}</span></div>
<div class="acts"><button class="btn pri" type="button" data-act="balance" data-fk="set-balance">${te('month.hero.set_balance')}</button></div>`;
  }
  const v = verdictFor(S, fc);
  UI.verdict = v;
  // «Мои выписки»: выписка короткая или регулярных поступлений в ней нет — нехватка «а следующей выплаты нет» была бы
  // ложной: вместо неё нейтральная строка и кнопка «Запросить выписку» (остаток на сегодня — как есть)
  if (v.thin) {
    const text = thinText(v.thin, 'month.verdict.thin_short', 'month.verdict.thin_income');
    return `<div class="verdict thin"><span class="vi" aria-hidden="true">i</span><span class="vt">${esc(text)}</span></div>
<div class="acts"><button class="btn sec" type="button" data-act="import-open" data-entry="update" data-fk="thin-import">${te('month.verdict.thin_btn')}</button></div>`;
  }
  const key = VERDICT_KEY[v.key];
  const p = { gap_date: v.date ? fdate(v.date) : '', deficit: num(v.deficit || 0), payout_gen: payw(v.payout).gen, payday: v.payday ? fdate(v.payday) : '', days: v.days || 0 };
  const text = t(key, p);
  const short = v.state === 'short';
  if (short) {
    const n = O.needs.find((x) => x.start <= v.date && x.end >= v.date) || null;
    queueGap({ date: n ? n.date : v.date, deficit: v.deficit, cause: n ? n.cause : 'spending' });
  }
  const go = t(short ? 'month.verdict.go_short' : 'month.verdict.go_ok');
  // день выплаты: к выводу — «свободно {сумма}», нажатие ведёт к карточке дня выплаты
  const free = !short && payCardOn() ? ` · ${t('month.verdict.free', { amount: num(PD.suggested) })}` : '';
  return `<button class="verdict ${v.state}" type="button" data-act="verdict" data-state="${v.state}" data-fk="verdict" aria-label="${esc(t('aria.verdict', { verdict: text + free, go }))}"><span class="vi" aria-hidden="true">${short ? '!' : ICON_OK}</span><span class="vt">${short ? teMark(key, p, ['deficit']) : esc(text + free)}</span>${ICON.chev}</button>`;
}
/** Почему выписок мало для прогноза: короткая история или нет регулярных поступлений (statementsThin). */
const thinText = (thin, shortKey, incomeKey) => (thin.short ? t(shortKey, { days: thin.days }) : t(incomeKey));
/** Ближайшая выплата после «сегодня» по прогнозу — вид, дата и сумма: ответ на «когда придут деньги и сколько». */
function nextPayLine() {
  if (O.fc.noBalance || O.fc.thin) return '';
  const today = asOf();
  for (const d of O.fc.days || []) {
    if (d.date <= today) continue;
    const e = (d.events || []).find((x) => (x.src === 'salary' || x.src === 'advance' || x.src === 'vacation_pay') && x.amount > 0);
    if (e) return t('cal.next_pay', { payout_cap: payw(e.src).cap, date: fdate(d.date), amount: num(e.amount) });
  }
  return '';
}
function heroHtml() {
  const fc = O.fc;
  const accs = S.accounts || [];
  if (isStatements() && !accs.length && fc.noBalance) {
    return `<section class="card glass hero empty-hero" id="b-hero"><div class="big">${te('month.hero.no_data')}</div><p class="sub">${te('mode.empty.text')}</p>
<div class="acts"><button class="btn pri full" type="button" data-act="import-open" data-entry="empty" data-fk="empty-add">${impBtn('mode.empty.btn')}</button></div>
<div class="links"><button class="lnk" type="button" data-act="mode" data-v="api" data-fk="empty-demo">${te('mode.empty.demo_link')}</button><button class="lnk" type="button" data-act="add-open" data-from="empty" data-fk="empty-manual">${te('mode.empty.manual')}</button></div></section>`;
  }
  // сумма включает остаток счёта, досчитанный по прогнозу после конца выписки, а разбивки с «≈» под ней нет (один счёт
  // в «Мои выписки»): знак «≈» — у самой суммы, подпись — «по прогнозу», диктор читает «примерно»
  const split = fc.noBalance ? '' : splitLine(fc);
  const own = isStatements() && S.settings && S.settings.balance != null;
  const est = !fc.noBalance && !split && !own && (fc.accounts || []).some((a) => a.estimated && a.balance != null);
  const label = est ? 'month.hero.now_label_est' : accs.length ? 'month.hero.now_label_all' : 'month.hero.now_label';
  // блок 1 — не выше 140 px на 390×844 (3.4): источник данных — в строке подписи, вход в импорт — тихой ссылкой
  // в строке суммы; главное действие экрана остаётся одно — строка-вывод
  const stale = staleAccount();
  // «Мои выписки», последняя выписка устарела: одна строка о дате и ссылка «Запросить свежую» вместо двух строк
  const staleOwn = isStatements() && stale && stale === lastAccount();
  const src = staleOwn ? maskOr(stale.mask, 'month.hero.stale_short', { until: fdate(stale.periodTo) }, noMask) : sourceLine();
  let html = `<section class="card glass hero" id="b-hero"><div class="h-top"><span class="lbl">${te(label)}</span>${src ? `<span class="src"><i aria-hidden="true"></i><span>${esc(src)}</span></span>` : ''}</div>`;
  // «На карте сейчас» — остаток с учётом перевода на накопительный счёт; покупка «сегодня» — в прогнозе на конец дня
  const link = staleOwn
    ? `<button class="lnk src-l" type="button" data-act="import-open" data-entry="update" data-fk="hero-import">${te('month.hero.stale_link')}</button>`
    : `<button class="lnk src-l" type="button" data-act="import-open" data-entry="home" data-fk="hero-import">${impBtn(isStatements() ? 'acc.add_statements' : 'acc.add')}</button>`;
  const amount = fc.noBalance ? '—' : est ? `<span aria-hidden="true">≈${NB}</span><span class="vh">${te('aria.hero_est')} </span>${rub(fc.now)}` : rub(fc.now);
  const big = `<div class="big${!fc.noBalance && fc.now < 0 ? ' neg' : ''}">${amount}</div>`;
  // сумма — вход в «Мои деньги» (кроме «Мои выписки» без остатка: там главное действие — указать остаток)
  const bigBtn = fc.noBalance ? big : `<button class="big-btn" type="button" data-act="settings" data-fk="hero-wallet" aria-label="${esc(t('wallet.entry_label', { sum: num(walletTotal()) }))}">${big}</button>`;
  html += `<div class="h-mid">${bigBtn}${src ? link : ''}</div>`;
  if (split) html += `<p class="split">${esc(split)}</p>`;
  if (fc.wallet > 0) html += `<p class="split">${te('wallet.hero_plus', { sum: num(fc.wallet) })}</p>`;
  html += verdictHtml(fc);
  if (UI.pin && !isStatements()) {
    const pin = t('scn.reserve.pinned', { amount: num(UI.pin.amount), date: fdate(UI.pin.until) });
    html += `<div class="pin"><p>${esc(pin)}</p><button class="x" type="button" data-act="scn-unpin" data-fk="scn-unpin" aria-label="${esc(`${t('scn.reserve.unpin')}: ${pin}`)}">${ICON.x}</button></div>`;
  }
  if (stale && !staleOwn) html += `<div class="stale"><p>${esc(maskOr(stale.mask, 'month.hero.stale', { until: fdate(stale.periodTo) }, noMask))}</p><button class="lnk" type="button" data-act="import-open" data-entry="update" data-fk="stale">${te('month.hero.stale_btn')}</button></div>`;
  return `${html}</section>`;
}

// ---------------------------------------------------------------------
// Блок 2 — календарь месяца (4.1.2)
// ---------------------------------------------------------------------
/**
 * Подпись дня в сетке: у прошедших дней подписей нет; серия дней с минусом — одна подпись на первом дне;
 * «доход» и «платёж» — как были; «много трат» — оранжевой чертой без текста, «тихо» и «отдых» — без подписи.
 * Полный текст — в aria-label и листе дня.
 */
const GRID_TEXT = new Set(['short', 'payout', 'payment']);
function dayCell(info, opts = {}) {
  const d = info.date, key = info.char.key, today = asOf();
  const past = d < today;
  const cls = ['day'];
  if (past) cls.push('past');
  if (info.off) cls.push('off');
  if (d === today) cls.push('today');
  if (d === UI.sel) cls.push('sel');
  if (info.future && info.balance != null && info.balance < 0 && !O.fc.noBalance) cls.push('minus');
  const dots = info.events.filter((e) => e.amount !== 0).slice(0, 3).map((e) => `<i class="dot ${e.amount > 0 ? 'in' : isFoundEv(e) ? 'sg' : 'out'}"></i>`).join('');
  const text = !past && GRID_TEXT.has(key) && (key !== 'short' || opts.runStart);
  const lines = text ? charLines(key) : [];
  const lab = lines.length ? `<span class="cl c-${key}" aria-hidden="true">${lines.map((l) => `<span>${esc(l)}</span>`).join('')}</span>` : '';
  const busy = !past && key === 'busy' ? '<i class="ib" aria-hidden="true"></i>' : '';
  // сетка по образцу grid: одна остановка Tab — выбранный, сегодняшний или первый день месяца
  return `<button class="${cls.join(' ')}" type="button" role="gridcell" data-act="day" data-date="${d}" data-fk="day|${d}" tabindex="${d === opts.tabDate ? 0 : -1}" aria-selected="${d === UI.sel}" aria-label="${esc(dayAria(info))}"${d === today ? ' aria-current="date"' : ''}><span class="dn" aria-hidden="true">${+d.slice(8, 10)}</span><span class="dots" aria-hidden="true">${dots}</span>${lab}${busy}</button>`;
}
function calendarHtml(mk, events) {
  const days = monthDays(mk);
  const tabDate = days.includes(UI.sel) ? UI.sel : days.includes(asOf()) ? asOf() : days[0];
  const blank = '<span class="blank" role="gridcell"></span>';
  // недели — строками role="row" (display: contents — раскладка сетки не меняется)
  let grid = `<div class="wrow" role="row">${blank.repeat(weekday(days[0]))}`;
  let prevShort = false;
  for (const d of days) {
    if (d !== days[0] && weekday(d) === 0) grid += '</div><div class="wrow" role="row">';
    const info = dayInfo(S, d, O.fc, events);
    const isShort = info.char.key === 'short' && d >= asOf();
    grid += dayCell(info, { runStart: isShort && !prevShort, tabDate });
    prevShort = isShort;
  }
  grid += `${blank.repeat(6 - weekday(days[days.length - 1]))}</div>`;
  const wk = (COPY.t['cal.weekdays'] || '').split(' · ').map((w) => `<span>${esc(w)}</span>`).join('');
  let foot = '';
  const found = foundList(S);
  if (found.length) foot += `<button class="found-row" type="button" data-act="found" data-from="calendar" data-fk="found-cal"><i class="dot sg" aria-hidden="true"></i><span>${te('cal.found_row', { n: found.length })}</span><span class="go" aria-hidden="true">${te('cal.found_btn')}</span></button>`;
  // под сеткой — только полоса дня и найденные платежи: «Все события месяца» и «Как читать календарь» — в листе дня,
  // который открывает полоса выбранного дня (одинаковых ссылок подряд на главном нет)
  if (!inCalendar(mk, S.ctx.cal)) foot += `<p class="nocal">${te('cal.no_prodcal', { year: mk.slice(0, 4) })}</p>`;
  // выбранный день — полосой под сеткой, в той же карточке: результат нажатия виден сразу
  const strip = `<div id="dayStrip" aria-live="polite">${dayStripHtml(UI.sel, events)}</div>`;
  const title = `${monOf(mk).name} ${mk.slice(0, 4)}`;
  const next = mk === curMonth() ? nextPayLine() : '';
  return `<section class="card glass cal" id="b-cal" aria-label="${esc(title)}">${next ? `<p class="nextpay">${esc(next)}</p>` : ''}<div class="wk" aria-hidden="true">${wk}</div><div class="grid" role="grid" aria-label="${esc(t('aria.cal_grid', { month: title }))}" aria-describedby="calKeys">${grid}</div><p class="vh" id="calKeys">${te('cal.keys_hint')}</p>${strip}<div class="cal-foot">${foot}</div></section>`;
}
/**
 * Клавиатура в сетке календаря: стрелки — по дням и неделям, Home и End — начало и конец недели,
 * Page Up и Page Down — тот же день соседнего месяца. Фокус двигается, день выбирают Enter или пробел.
 */
const GRID_STEP = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 };
function gridKey(e, cell) {
  const d = cell.dataset.date;
  let to;
  if (GRID_STEP[e.key]) to = addDays(d, GRID_STEP[e.key]);
  else if (e.key === 'Home') to = addDays(d, -weekday(d));
  else if (e.key === 'End') to = addDays(d, 6 - weekday(d));
  else if (e.key === 'PageUp' || e.key === 'PageDown') {
    const { y, m } = monthParts(shiftMonth(monthKey(d), e.key === 'PageUp' ? -1 : 1));
    to = ymd(y, m, Math.min(+d.slice(8, 10), daysInMonth(y, m)));
  } else return false;
  e.preventDefault();
  focusDay(to);
  return true;
}
function focusDay(date) {
  const mk = monthKey(date);
  if (mk !== UI.month) {
    const [lo, hi] = monthRange();
    if (mk < lo || mk > hi) return;
    goMonth(mk, 'arrows');
  }
  const grid = $('scroll').querySelector('#b-cal [role="grid"]');
  const cell = grid && grid.querySelector(`.day[data-date="${date}"]`);
  if (!cell) return;
  for (const c of grid.querySelectorAll('.day[tabindex="0"]')) c.tabIndex = -1;
  cell.tabIndex = 0;
  cell.focus({ preventScroll: false });
}

// ---------------------------------------------------------------------
// Полоса выбранного дня (4.1.3) — в карточке календаря: нажатие на день меняет полосу, лист не открывается
// ---------------------------------------------------------------------
/** Событие-напоминание без движения денег: платёж за счёт кредита (сумма — справочно) и взнос плана, который держит деньги на карте. */
const infoEv = (e) => e.src === 'inst_pay' || (e.src === 'plan_save' && e.amount === 0);
const dayEvs = (info) => info.events.filter((e) => (e.amount !== 0 || infoEv(e)) && evName(e));
function evRowHtml(e) {
  const chip = e.mask ? ` <span class="chip na">${te('day.event.statement', { mask: e.mask })}</span>` : '';
  const amt = infoEv(e) ? `<span class="a mut">${rub(e.info)}</span>` : `<span class="a${e.amount > 0 ? ' pos' : ''}">${srub(e.amount)}</span>`;
  return `<div class="ev-r"><span class="t">${esc(evName(e))}${chip}</span>${amt}</div>`;
}
/** Карточка дня выплаты с продуктом банка на главном экране: тогда вывод называет свободную сумму. */
const payCardOn = () => !!(PD && PD.show && !isStatements() && UI.month === curMonth() && !payTransfer() && (PD.variants.find((v) => v.id === 'save') || {}).product);
/** Тихая ссылка «Сколько можно отложить» в дне выплаты, пока карточка дня выплаты на главном (дизайн сценариев, 3.4). */
const payLinkOn = (date) => !!(PD && PD.show && !isStatements() && date === PD.payout.date);
const payLinkHtml = (fk) => `<button class="lnk" type="button" data-act="scn-goto" data-fk="${fk}">${te('scn.payday.day_link')}</button>`;
/**
 * Полоса выбранного дня под сеткой: «Пт, 23 октября · аванс +58 725 ₽ · на конец дня ≈ 59 512 ₽ ›».
 * Вся полоса — кнопка, она открывает лист дня; там — все события, «Что можно сделать» и ссылки сценариев.
 */
function dayStripHtml(date, events) {
  if (!date) return '';
  const info = dayInfo(S, date, O.fc, events);
  const today = asOf();
  const d = +date.slice(8, 10);
  const wd = (COPY.t['cal.weekdays'] || '').split(' · ')[(weekday(date) + 7) % 7] || '';
  const parts = [date === today ? t('day.inline.today', { d, month_gen: mon(date).gen }) : t('day.strip.date', { wd: cap1(wd), d, month_gen: mon(date).gen })];
  const evs = dayEvs(info);
  if (evs.length) {
    const e = evs[0];
    const amt = infoEv(e) ? rub(e.info) : srub(e.amount);
    parts.push(`${evNameIn(e)} ${amt}${evs.length > 1 ? ` ${t('day.strip.more', { n: evs.length - 1 })}` : ''}`);
  } else parts.push(t('day.strip.none'));
  let neg = false;
  if (date < today) parts.push(t('day.strip.past'));
  else if (info.balance != null && !O.fc.noBalance) { neg = info.balance < 0; parts.push(t('day.strip.balance', { balance: sgn(info.balance) })); }
  const text = parts.join(' · ');
  return `<button class="day-strip${neg ? ' neg' : ''}" type="button" data-act="day-sheet" data-date="${date}" data-fk="day-strip" aria-label="${esc(t('aria.day_strip', { text }))}"><span>${esc(text)}</span>${ICON.chev}</button>`;
}
function selectDay(date, btn) {
  UI.sel = date;
  const mk = monthKey(date);
  const events = monthEvents(S, mk, O.fc).filter(shownEvent);
  const info = dayInfo(S, date, O.fc, events);
  track('day_open', { date, character: info.char.key, surface: 'inline' });
  for (const b of $('scroll').querySelectorAll('.day.sel')) { b.classList.remove('sel'); b.setAttribute('aria-selected', 'false'); }
  if (btn) {
    btn.classList.add('sel');
    btn.setAttribute('aria-selected', 'true');
    for (const b of $('scroll').querySelectorAll('#b-cal .day[tabindex="0"]')) if (b !== btn) b.tabIndex = -1;
    btn.tabIndex = 0;
  }
  const box = $('dayStrip');
  if (box) {
    box.innerHTML = dayStripHtml(date, events);
    // полоса не должна уйти под таб-бар на коротком экране
    const el = box.firstElementChild;
    if (el && el.scrollIntoView) el.scrollIntoView({ block: 'nearest', behavior: reduceMotion() ? 'auto' : 'smooth' });
  }
}

// ---------------------------------------------------------------------
// Блок 4 — траты месяца (4.1.4) и общие части «Трат»
// ---------------------------------------------------------------------
function compareText(v, where) {
  if (v.compare === 'none') return t(where === 'month' ? 'month.cats.none' : 'cat.compare.none');
  const pm = shiftMonth(v.month, -1);
  const p = { delta: num(Math.abs(v.delta)), d: +v.prevTo.slice(8, 10), prev_month_gen: monOf(pm).gen, prev_month_prep: monOf(pm).prep };
  const keys = where === 'month'
    ? (v.current ? { less: 'month.cats.less', more: 'month.cats.more', same: 'month.cats.same' } : { less: 'month.cats.less_past', more: 'month.cats.more_past', same: 'month.cats.same_past' })
    : (v.current ? { less: 'cat.compare.less_cur', more: 'cat.compare.more_cur', same: 'cat.compare.same_cur' } : { less: 'cat.compare.less', more: 'cat.compare.more', same: 'cat.compare.same' });
  return t(keys[v.compare], p);
}
const barHtml = (cats) => `<div class="cbar" aria-hidden="true">${cats.map((c) => `<i style="width:${(c.share * 100).toFixed(2)}%;background:${esc(c.color)}"></i>`).join('')}</div>`;
/** С чем сравнивают значки изменения: текущий месяц — с теми же числами прошлого (по {d}), прошедший — с прошлым целиком. */
function deltaBase(v) {
  const pm = monOf(shiftMonth(v.month, -1));
  return { d: +v.prevTo.slice(8, 10), prev_month_gen: pm.gen, prev_month_prep: pm.prep, prev_month_dat: pm.dat };
}
/** Подпись к значкам под заголовком «Категории»: «Значок — изменение к 1–11 сентября» или «…к августу». */
function deltaCaption(v) {
  const p = deltaBase(v);
  if (!v.current) return t('cat.delta.caption', p);
  return t('cat.delta.caption_cur', p, p.d === 1 ? (s) => s.replace('1–{d}', '{d}') : undefined);
}
const DELTA_WORDS = { more: { cur: 'cat.delta.more_cur', past: 'cat.delta.more' }, less: { cur: 'cat.delta.less_cur', past: 'cat.delta.less' } };
/** Изменение категории словами — для экранного диктора: «на 30 % меньше, чем с 1 по 11 сентября». */
function deltaWords(c, v) {
  const p = { ...deltaBase(v), pct: Math.abs(c.deltaPct) };
  const key = DELTA_WORDS[c.deltaPct > 0 ? 'more' : 'less'][v.current ? 'cur' : 'past'];
  return t(key, p, v.current && p.d === 1 ? (s) => s.replace('с 1 по {d}', '{d}') : undefined);
}
/** Строка категории; v — траты месяца (spendView): у полной строки «Трат» значок изменения и его чтение диктором. */
function catRowHtml(c, from, full, v) {
  const pct = Math.round(c.share * 100);
  // доля меньше половины процента — «меньше 1 %», а не «0 %»
  const lt1 = pct === 0 && c.amount > 0;
  const delta = full && v && c.deltaPct != null;
  const chip = delta ? `<span class="dchip ${c.deltaPct > 0 ? 'up' : 'down'}">${te(c.deltaPct > 0 ? 'cat.delta.up' : 'cat.delta.down', { pct: Math.abs(c.deltaPct) })}</span>` : '';
  const ap = { category: catName(c.id), amount: num(c.amount), pct };
  const aria = delta
    ? t(lt1 ? 'aria.cat_row_lt1_delta' : 'aria.cat_row_delta', { ...ap, change: deltaWords(c, v) })
    : t(lt1 ? 'aria.cat_row_lt1' : 'aria.cat_row', ap);
  return `<button class="crow" type="button" data-act="cat" data-cat="${esc(c.id)}" data-from="${from}" data-fk="cat|${from}|${esc(c.id)}" aria-label="${esc(aria)}"><i class="cd" style="background:${esc(c.color)}" aria-hidden="true"></i><span class="cn">${esc(catName(c.id))}${full ? limitRowHtml(c.id) : ''}</span>${chip}<span class="ca">${rub(c.amount)}${full ? `<small>${lt1 ? te('cat.pct_lt1') : `${pct}${NB}%`}</small>` : ''}</span></button>`;
}
function catsHtml(mk) {
  const cur = curMonth();
  if (mk > cur) return '';
  const v = spendView(S, mk);
  const head = `<h3>${te('month.cats.title', { month_prep: monOf(mk).prep })}</h3>`;
  if (!v.cats.length) return mk === cur ? `<section class="card glass" id="b-cats">${head}<p class="sub">${te('month.cats.empty', { month_prep: monOf(mk).prep })}</p></section>` : '';
  return `<section class="card glass" id="b-cats">${head}<p class="sub">${esc(t('month.cats.total', { spent: num(v.total), compare: compareText(v, 'month') }))}</p>${barHtml(v.cats)}
${v.cats.slice(0, 3).map((c) => catRowHtml(c, 'month', false)).join('')}<button class="lnk" type="button" data-act="view" data-v="spend" data-fk="cats-all">${te('month.cats.all')}</button></section>`;
}

// ---------------------------------------------------------------------
// Блок 5 — прогноз остатка (4.1.5)
// ---------------------------------------------------------------------
function monthPoints(mk) {
  const pts = O.fc.days.filter((d) => monthKey(d.date) === mk).map((d) => ({ date: d.date, balance: d.balance }));
  if (mk === curMonth()) pts.unshift({ date: asOf(), balance: O.fc.opening });
  return pts;
}
function sparkSvg(pts, mk, label) {
  if (pts.length < 2) return '';
  const W = 330, H = 84, n = daysInMonth(+mk.slice(0, 4), +mk.slice(5, 7));
  const lo = Math.min(0, ...pts.map((p) => p.balance)), hi = Math.max(...pts.map((p) => p.balance), 1);
  const d0 = +pts[0].date.slice(8, 10), span = Math.max(1, n - d0);
  const x = (date) => 4 + ((+date.slice(8, 10) - d0) / span) * (W - 8);
  const y = (b) => 6 + ((hi - b) / (hi - lo || 1)) * (H - 16);
  const line = pts.map((p, i) => `${i ? 'L' : 'M'}${x(p.date).toFixed(1)} ${y(p.balance).toFixed(1)}`).join(' ');
  const area = `${line} L${x(pts[pts.length - 1].date).toFixed(1)} ${H} L${x(pts[0].date).toFixed(1)} ${H} Z`;
  const mn = pts.reduce((a, p) => (p.balance < a.balance ? p : a), pts[0]);
  const zero = lo < 0 ? `<line x1="0" x2="${W}" y1="${y(0).toFixed(1)}" y2="${y(0).toFixed(1)}" stroke="rgba(255,154,168,.75)" stroke-dasharray="4 4"/>` : '';
  return `<svg class="spark" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="${esc(label)}"><defs><linearGradient id="sgr" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="#7FE3FF" stop-opacity=".42"/><stop offset="1" stop-color="#7FE3FF" stop-opacity="0"/></linearGradient></defs>${zero}<path d="${area}" fill="url(#sgr)"/><path d="${line}" fill="none" stroke="#7FE3FF" stroke-width="2.5" stroke-linejoin="round" vector-effect="non-scaling-stroke"/><circle cx="${x(mn.date).toFixed(1)}" cy="${y(mn.balance).toFixed(1)}" r="4.5" fill="${mn.balance < 0 ? '#FF9AA8' : '#fff'}"/></svg>`;
}
function acceptedList() {
  const parts = [];
  for (const p of S.products) {
    const recName = (id) => (recOf(id) ? recTitle(id) : nameOf(id).lc);
    if (p.type === 'limit') parts.push(`лимит до ${fdate(p.payday)}`);
    else if (p.type === 'move') parts.push(`перенос: ${recName(p.recurringId)}${NB}— ${fdate(p.to)}`);
    else if (p.type === 'cut') parts.push(`траты до ${num(p.cap)}${NB}₽ в день`);
    else if (p.type === 'installment') parts.push(`кредит на ${nameOf(p.billId).acc}`);
    else if (p.type === 'savings') parts.push(`копилку на ${nameOf(p.billId).acc}`);
    else if (p.type === 'bill_move') parts.push(`${nameOf(p.billId).acc} ${p.now > 0 ? 'в два срока' : `${fdate(p.to)}`}`);
    else if (p.type === 'income_savings') parts.push(`${num(p.amount)}${NB}₽ из отпускных на накопительный счёт`);
  }
  return parts.join(', ');
}
function forecastHtml(mk) {
  const head = `<h3 id="b-fc-t" tabindex="-1">${te('month.forecast.title')}</h3>`;
  if (mk < curMonth()) return `<section class="card glass" id="b-fc"><p class="sub">${te('month.hero.past', { as_of: fdate(asOf()) })}</p></section>`;
  const pts = monthPoints(mk);
  if (!pts.length) return '';
  const mn = pts.reduce((a, p) => (p.balance < a.balance ? p : a), pts[0]);
  const last = pts[pts.length - 1];
  const minTxt = t('month.hero.min', { month_prep: monOf(mk).prep, min: sgn(mn.balance), min_date: fdate(mn.date) });
  const chart = sparkSvg(pts, mk, t('aria.chart', { month_gen: monOf(mk).gen, min: sgn(mn.balance), min_date: fdate(mn.date) }));
  const acc = acceptedList();
  const endKnown = last.date === ymd(+mk.slice(0, 4), +mk.slice(5, 7), daysInMonth(+mk.slice(0, 4), +mk.slice(5, 7)));
  let html = `<section class="card glass" id="b-fc">${head}<p class="sub${mn.balance < 0 ? ' neg' : ''}">${esc(minTxt)}</p>${chart}`;
  if (endKnown) html += `<p class="fc-end${last.balance < 0 ? ' neg' : ''}">${te('month.forecast.end', { month_gen: monOf(mk).gen, balance: sgn(last.balance) })}</p>`;
  if (acc) html += `<p class="sub" style="margin-top:6px">${te('month.hero.with', { accepted_list: acc })}</p>`;
  html += `<div class="links"><button class="lnk" type="button" data-act="how" data-fk="fc-how">${te('month.forecast.how')}</button><button class="lnk" type="button" data-act="year" data-fk="fc-year">${te('month.forecast.year')}</button></div>`;
  // «Планирую покупку» — нейтральная кнопка под прогнозом остатка, без подсказок про кредит (дизайн сценариев, 6.1)
  html += `<div class="acts"><button class="btn sec full" type="button" data-act="buy-open" data-from="home" data-fk="buy-home">${te('purchase.open')}</button></div></section>`;
  return html;
}

// ---------------------------------------------------------------------
// Блок 6 — «Что можно сделать» (4.1.6): разделы потребностей и строки вариантов
// ---------------------------------------------------------------------
const gid = (id) => `g-${id.replace(/[^a-z0-9]+/gi, '-')}`;
/** Название регулярного платежа: банк — общее название из словаря (17.1), выписка — название из разбора. */
function recName(id) {
  const r = recOf(id);
  if (!r) return nameOf(id);
  const n = r.name || r.title || '';
  const lc = lcFirst(n);
  return { name: n, lc, acc: lc };
}
function btn(cls, act, o, label, extra = '') {
  return `<button class="btn ${cls}" type="button" data-act="${act}" data-id="${esc(o.id)}" data-fk="${act}|${esc(o.id)}"${extra}>${label}</button>`;
}
/**
 * Одна главная кнопка на экран (4.1.6, п. 11): `btn pri` — у первого бесплатного варианта, который не уводит остаток
 * в минус; кредит, предложения партнёров и копилка с новым минусом главными не бывают. Сброс — в начале блока 6 и вкладки.
 */
let PRI_USED = false;
/** «Почему я это вижу» на главном уже есть — второе в блоке вариантов не выводим. */
let WHY_USED = false;
/**
 * Копилка к крупному платежу (docs/ux/scenarios.md, 7): не успевает собрать заметную часть платежа (useful: false) —
 * строка без кнопки; собирает меньше половины — свой заголовок и не главная кнопка экрана.
 */
const saveTiny = (v) => !!v && v.type === 'savings' && v.status === 'new' && v.useful === false;
const saveSmall = (v) => !!v && v.type === 'savings' && v.status !== 'accepted' && v.share != null && v.share < RULES.saveMain;
const saveTinyLine = (v) => `<p class="mline">${te('month.big.save.tiny', { date: fdate(v.date), saved: num(v.saved), amount: num(v.amount) })}</p>`;
const priOk = (v) => !!v && v.status === 'new' && v.kind !== 'credit' && v.kind !== 'partner' && !(v.effect && !v.effect.ok) && !saveSmall(v) && !saveTiny(v);
function priOf(list) {
  if (PRI_USED) return null;
  const v = list.find(priOk) || null;
  if (v) PRI_USED = true;
  return v;
}
/** Крупный платёж, а своих денег хватает: самый низкий день прогноза с даты платежа до конца горизонта не ниже нуля. */
const ownEnoughLow = (n) => (n && n.trigger === 'big_payment' && n.ownLow) || null;
const ownEnoughRow = (m) => `<div class="vrow st"><p class="vd strong">${te('month.big.own_enough', { low: sgn(m.balance) })}</p></div>`;
/** Своих денег на крупный платёж не хватает — тот же статус первой строкой, с теми же числами, что в «Предложениях». */
function ownShortRow(n) {
  const p = { payout_gen: payw(n.payout).gen, next_payday: n.payday ? fdate(n.payday) : '', min: sgn(n.min.balance) };
  const text = n.payday ? t('month.big.own_short', p) : t('month.big.own_short', p, (x) => x.replace(/ до \{payout_gen\} \{next_payday\}/, ''));
  return `<div class="vrow st short"><p class="vd strong">${esc(text)}</p></div>`;
}
/** Оплата крупного платежа в два срока или перенос на день выплаты (бесплатный совет). */
const splitP = (o) => ({ name: nameOf(o.billId).name, name_acc: nameOf(o.billId).acc, now: num(o.now), rest: num(o.rest), date: fdate(o.from), to: fdate(o.to), payout_gen: payw(o.payout).gen });
const splitTitle = (o, pre = 'month.big.split.title') => t(o.now > 0 ? pre : `${pre}_move`, splitP(o));
const splitBtn = (o) => t(o.now > 0 ? 'month.big.split.btn' : 'month.big.split.btn_move', splitP(o));
const CHIP = { credit: 'offers.chip.credit', savings: 'offers.chip.savings', partner: 'offers.chip.partner', advice: 'offers.chip.advice' };
const chipHtml = (o) => `<span class="chip ${o.kind === 'credit' ? 'wr' : o.kind === 'partner' ? 'ac' : 'ok'}">${te(CHIP[o.kind])}</span>`;
function termsOf(o) {
  if (o.type !== 'installment' || o.status === 'accepted') return o;
  const m = UI.terms[o.id] || o.months;
  return { ...o.terms[m], months: m };
}
/** Эффект копилки на прогноз: «в плюсе» — только если минуса нет совсем; если минус есть и без копилки — так и сказано. */
function saveEffect(o) {
  if (!o.effect) return '';
  if (!o.effect.ok) return t('savings.effect_bad', { effect_date: fdate(o.effect.date) });
  return o.effect.left ? t('savings.effect_ok_left', { left_date: fdate(o.effect.left) }) : t('savings.effect_ok');
}
/** «Откладывать по {per_safe} ₽»: «минуса не будет» — только если после уменьшения взноса в прогнозе нет дней с минусом (C-18). */
function reduceText(o) {
  const p = { date: fdate(o.billDate), saved: num(o.saved), amount: num(o.billAmount) };
  return o.leftNegative ? t('month.savings_gap.reduce.text_left', { ...p, left_date: fdate(o.leftNegative) }) : t('month.savings_gap.reduce.text', p);
}
const cutUnavailable = (ci) => t('month.gap.cut.unavailable', { min_after: sgn(ci.minAfter), from: fdate(ci.from) });
/** Вариантов без кредита нет — значит, и кредита нет (C-17). */
const noFreeText = (n) => (n && n.cutInfo ? t(n.payday ? 'month.gap.no_free' : 'month.gap.no_free_nopay', { min_after: sgn(n.cutInfo.minAfter), from: fdate(n.cutInfo.from) }) : '');
/** Горизонт прогноза в тексте «следующая выплата — за горизонтом»: в «Мои выписки» он — 60 дней, а не 31 декабря. */
const noPaydayText = () => (isStatements() ? t('month.gap.no_payday', null, (s) => s.replace(/: он строится до 31.декабря/, '').replace(/ Кредит без.*$/, '')) : t('month.gap.no_payday'));

/** {psk_range} строки «Полная стоимость кредита»: одно число или «от … до …» (copy.md, 24.12). */
const pctTxt = (x) => String(Math.round(Number(x) * 10) / 10).replace('.', ',');
function pskText(range) {
  const [a, b] = Array.isArray(range) && range.length === 2 ? range : [0, 0];
  return a === b ? t('scn.credit.psk_one', { pct: pctTxt(a) }) : t('scn.credit.psk_range', { from: pctTxt(a), to: pctTxt(b) });
}
/** ПСК — раньше ставки и шрифтом не мельче (дизайн сценариев, 6.5, 7, 8). Без комиссий ПСК равна ставке — условно. */
const pskLine = (range, tag = 'p', cls = 'vd cost') => `<${tag} class="${cls}">${te('scenario.credit.psk', { psk_range: pskText(range) })}</${tag}>`;
const rateLine = (rateApr, cls = 'vd cost') => `<p class="${cls}">${te('scenario.credit.rate', { rate: pctOf(rateApr) })}</p>`;
/** Ставка — только если она отличается от полной стоимости кредита: иначе это то же число дважды подряд. */
const rateDiff = (v, cls) => {
  const r = Array.isArray(v.pskRange) && v.pskRange.length === 2 ? v.pskRange : [];
  const same = r.length && r[0] === r[1] && pctTxt(r[0]) === pctTxt(pctNum(v.rateApr));
  return same ? '' : rateLine(v.rateApr, cls);
};
/**
 * Срок получения денег по лимиту (правовая рамка, 2.5): меньше 50 000 ₽ — срока нет и строки нет (0),
 * от 50 000 до 200 000 ₽ включительно — 4 часа, больше — 48; по итоговому лимиту (creditWaitHours в scenarios.js).
 */
const waitHours = (limit) => creditWaitHours(limit);
/**
 * Строки кредитного варианта после стоимости: срок получения денег (у лимита и карты), решение банка после заявки
 * и предупреждения закона «О рекламе» — дословно, шрифтом не мельче текста строки (data-protection.md, 9.5).
 */
function creditLegal(o = {}, cls = 'vd') {
  let h = '';
  if (o.hours) h += `<p class="${cls}">${te('scenario.card.wait', { hours: o.hours })}</p>`;
  h += `<p class="${cls}">${te('scenario.credit.decision')}</p>`;
  h += `<p class="${cls} lg">${te('scenario.credit.study', { site_section: t('scn.credit.site_section') })}</p><p class="${cls} lg">${te('scenario.credit.risk')}</p>`;
  return h;
}
/**
 * В строке варианта те же обязательные фразы — одним абзацем одним кеглем, не мельче текста строки. У лимита,
 * посчитанного без согласия «Учитывать выписки», подпись «Посчитано по данным банка…» — первое предложение того же
 * абзаца, ссылка в «Мои данные» — в его конце (o.note — сам лимит, o.where — место для ключа фокуса).
 */
function creditLegalRow(o = {}) {
  const dot = (x) => (/[.!?]$/.test(x) ? x : `${x}.`);
  const parts = [];
  if (o.note && o.note.bankOnly) parts.push(dot(t('offer.limit.bank_only')));
  if (o.hours) parts.push(t('scenario.card.wait', { hours: o.hours }));
  parts.push(t('scenario.credit.decision'), dot(t('scenario.credit.study', { site_section: t('scn.credit.site_section') })), dot(t('scenario.credit.risk')));
  const link = o.note && o.note.bankOnly
    ? ` <button class="lnk inl" type="button" data-act="mydata" data-fk="bank-only|${o.where || 'row'}|${esc(o.note.id)}">${te('offer.limit.bank_only_link')}</button>`
    : '';
  return `<p class="vd lg${link ? ' bank-note' : ''}">${esc(parts.join(' '))}${link}</p>`;
}
/** Одна строка цены кредита: стоимость в рублях и полная стоимость кредита; ставка отдельно — только если она другая. */
function creditPrice(o) {
  const psk = pskText([pctNum(o.rate), pctNum(o.rate)]);
  if (o.type === 'limit') return `<p class="vd cost">${te('month.gap.limit.price', { cost: num(o.cost), days: o.days, psk_range: psk })}</p>`;
  const tm = termsOf(o);
  return `<p class="vd cost">${te('month.big.inst.price', { overpay: num(tm.overpay), psk_range: psk })}</p>`;
}
/**
 * Лимит закрывает не весь минус: больше лимита банк не предлагает ('cap'), взносы в копилку в лимит не входят
 * ('savings') или сумму банк посчитал только по своим данным, а календарь учитывает выписку ('bank'). У 'bank' минус
 * может остаться и при лимите не меньше нехватки (другие дни) — тогда текст называет минимум после лимита.
 * where — место: row (блок 6), feed («Предложения»), sheet (лист лимита: ключи таблицы — для его строки «Что даёт»).
 */
const LIMIT_PARTIAL = {
  row: { cap: 'month.gap.limit.partial', savings: 'month.gap.limit.partial_save', bank: 'month.gap.limit.partial_bank', bank_min: 'month.gap.limit.partial_bank_min' },
  feed: { cap: 'offer.limit.feed.text_partial', savings: 'offer.limit.feed.text_partial_save', bank: 'offer.limit.feed.text_partial_bank', bank_min: 'offer.limit.feed.text_partial_bank_min' },
  sheet: { cap: 'offer.limit.sheet.gives_partial', savings: 'offer.limit.sheet.gives_partial_save', bank: 'offer.limit.sheet.gives_partial_bank', bank_min: 'offer.limit.sheet.gives_partial_bank_min' },
};
const partialKind = (o) => (o.partialWhy === 'savings' ? 'savings' : o.partialWhy === 'bank' ? (o.limit < o.deficit ? 'bank' : 'bank_min') : 'cap');
function limitPartial(o, where) {
  return t(LIMIT_PARTIAL[where][partialKind(o)], { limit: num(o.limit), deficit: num(o.deficit), min_after: sgn(o.minAfter) });
}
/** Лимит без согласия «Учитывать выписки»: посчитан только по данным банка — подпись и ссылка на переключатель в листе лимита. */
const bankOnlyNote = (o, where = 'row') => (o && o.bankOnly ? `<div class="row-link bank-note"><p class="vd sm" style="margin:0">${te('offer.limit.bank_only')}</p><button class="lnk" type="button" data-act="mydata" data-fk="bank-only|${where}|${esc(o.id)}">${te('offer.limit.bank_only_link')}</button></div>` : '');

/** Выгода переноса в рублях: если перенос закрывает минус целиком и рядом посчитан лимит — его стоимость; иначе — без суммы. */
function moveBenefit(v, need) {
  if (!need || need.trigger !== 'gap' || !need.date) return '';
  const g = O.groups.find((x) => x.id === need.id);
  const lim = g ? g.offers.find((x) => x.type === 'limit' && x.cost > 0 && !x.partial) : null;
  return lim
    ? `<p class="vd free">${te('month.gap.move.benefit', { date: fdate(need.date), cost: num(lim.cost) })}</p>`
    : `<p class="vd free">${te('month.gap.move.benefit_free', { date: fdate(need.date) })}</p>`;
}
function variantRow(v, need, cls, screen) {
  // копилка, которая не успевает, — строка без кнопки: это не вариант, offer_shown не пишется
  if (saveTiny(v)) return saveTinyLine(v);
  queueShown(v, screen);
  const pw = payw(v.payout || (need && need.payout));
  const head = `<div class="tags">${chipHtml(v)}</div>`;
  const sc = ` data-screen="${screen}"`;
  if (v.type === 'limit') {
    if (v.status === 'hidden') return `<div class="vrow off"><p class="vd">${te('month.gap.limit.hidden')}</p><div class="acts">${btn('sec', 'offer-restore', v, te('month.gap.limit.restore'))}</div></div>`;
    const partial = v.partial ? `<p class="vd">${esc(limitPartial(v, 'row'))}</p>` : '';
    return `<div class="vrow credit">${head}<h4>${te('month.gap.limit.title', { limit: num(v.limit), payday: fdate(v.payday) })}</h4>
${creditPrice(v)}${partial}${creditLegalRow({ hours: waitHours(v.limit), note: v, where: 'row' })}
<div class="acts pair">${btn('sec', 'offer-open', v, te('month.gap.limit.btn', { limit: num(v.limit) }), sc)}${btn('sec', 'offer-decline', v, te('offer.limit.decline'), sc)}</div></div>`;
  }
  if (v.type === 'move') {
    const r = recName(v.recurringId);
    return `<div class="vrow">${head}<h4>${te('month.gap.move.title', { name_acc: r.acc, new_date: fdate(v.to) })}</h4>
<p class="vd free">${te('month.gap.move.short')}</p>${v.partial ? `<p class="vd bad">${te('month.gap.move.partial', { deficit: num(v.minAfter) })}</p>` : moveBenefit(v, need)}
<div class="acts">${btn(cls, 'offer-apply', v, te('month.gap.move.btn', { new_date: fdate(v.to) }), sc)}</div></div>`;
  }
  if (v.type === 'bill_move') {
    return `<div class="vrow">${head}<h4>${esc(splitTitle(v))}</h4>
<p class="vd free">${te('month.big.split.short')}</p>${v.partial ? `<p class="vd bad">${te('month.big.split.partial', { deficit: num(v.minAfter) })}</p>` : ''}
<div class="acts">${btn(cls, 'offer-apply', v, esc(splitBtn(v)), sc)}</div></div>`;
  }
  if (v.type === 'cut') {
    return `<div class="vrow">${head}<h4>${esc(cutTitle(v, 'month.gap.cut.title'))}</h4><p class="vd free">${te('month.gap.cut.short', cutP(v))}</p>
<div class="acts">${btn(cls, 'offer-apply', v, te('month.gap.cut.btn', { cap: num(v.cap) }), sc)}</div></div>`;
  }
  if (v.type === 'installment') {
    if (v.status === 'hidden') return `<div class="vrow off"><p class="vd">${te('month.big.inst.hidden')}</p><div class="acts">${btn('sec', 'offer-restore', v, te('month.big.inst.restore'))}</div></div>`;
    const tm = termsOf(v);
    return `<div class="vrow credit">${head}<h4>${te('month.big.inst.title', { months: tm.months, monthly: num(tm.monthly) })}</h4>
${creditPrice(v)}${creditLegalRow()}
<div class="acts pair">${btn('sec', 'offer-open', v, te('month.big.inst.btn', { amount: num(v.amount) }), sc)}${btn('sec', 'offer-decline', v, te('offer.inst.decline'), sc)}</div></div>`;
  }
  if (v.type === 'savings') {
    // выполнимая копилка: взнос меньше полного, к платежу накопится только часть — так и сказано; меньше половины
    // платежа — заголовок говорит, что больше откладывать без нового минуса нельзя
    const part = v.partial ? `<p class="vd">${te('month.big.save.partial', { date: fdate(v.date), saved: num(v.saved), amount: num(v.amount) })}</p>` : '';
    return `<div class="vrow">${head}<h4>${te(saveSmall(v) ? 'month.big.save.title_small' : 'month.big.save.title', { per: num(v.per) })}</h4>
${part}<p class="vd free">${te('month.big.save.cost', { interest: num(v.interest), save_rate: pctOf(v.rate) })}</p><p class="vd${v.effect && !v.effect.ok ? ' bad' : ''}">${esc(saveEffect(v))}</p>
<div class="acts">${btn(cls, 'offer-open', v, te('month.big.save.btn', { per: num(v.per) }), sc)}</div></div>`;
  }
  if (v.type === 'savings_reduce') {
    return `<div class="vrow">${head}<h4>${te('month.savings_gap.reduce.title', { per_safe: num(v.per_safe) })}</h4>
<p class="vd free">${te('month.savings_gap.reduce.short', { date: fdate(v.billDate), saved: num(v.saved), amount: num(v.billAmount) })}</p>
<div class="acts">${btn(cls, 'offer-apply', v, te('month.savings_gap.reduce.btn', { per_safe: num(v.per_safe) }), sc)}</div></div>`;
  }
  if (v.type === 'savings_cancel') {
    return `<div class="vrow">${head}<h4>${te('month.savings_gap.cancel.title')}</h4><p class="vd">${te('month.savings_gap.cancel.text')}</p>
<div class="acts">${btn(cls, 'offer-apply', v, te('month.savings_gap.cancel.btn'), sc)}</div></div>`;
  }
  return '';
}
/** Принятые варианты — строки-статусы с кнопкой отмены (4.1.6, «Вариант принят»). */
function acceptedRows(list) {
  return list.filter((p) => S.products.some((x) => x.id === p.id)).map((p) => {
    const pw = payw(p.payout);
    let title = '', text = '', b = '';
    if (p.type === 'limit') {
      const m = minBetween(O.fc, p.date, addDays(p.payday, -1));
      title = t('month.gap.accepted.limit.title', { limit: num(p.limit), payday: fdate(p.payday) });
      text = t('month.gap.accepted.limit.text', { payday: fdate(p.payday), payout_gen: pw.gen, limit: num(p.limit), cost: num(p.cost), min_after: sgn(m ? m.balance : 0) });
      b = t('month.gap.accepted.limit.btn');
    } else if (p.type === 'move') {
      title = t('month.gap.accepted.move.title', { name: recName(p.recurringId).name, new_date: fdate(p.to) });
      text = t('month.gap.accepted.move.text');
      b = t('month.gap.accepted.move.btn', { old_date: fdate(p.from) });
    } else if (p.type === 'cut') {
      const m = minBetween(O.fc, p.from, p.until);
      title = cutTitle(p, 'month.gap.accepted.cut.title');
      text = t('month.gap.accepted.cut.text', { min_after: sgn(m ? m.balance : 0) });
      b = t('month.gap.accepted.cut.btn');
    } else if (p.type === 'installment') {
      title = t('month.big.accepted.inst.title', { months: p.months, monthly: num(p.monthly) });
      text = t('month.big.accepted.inst.text', { date: fdate(p.date), amount: num(p.amount), first_date: fdate(p.first_date), last_date: fdate(p.last_date), overpay: num(p.overpay) });
      b = t('month.big.accepted.inst.btn');
    } else if (p.type === 'bill_move') {
      title = splitTitle(p, 'month.big.accepted.split.title');
      text = t('month.big.accepted.split.text');
      b = t('month.big.accepted.split.btn', splitP(p));
    } else if (p.type === 'savings') {
      title = t('month.big.accepted.save.title', { name_acc: nameOf(p.billId).acc, per: num(p.per) });
      const saved = p.per * p.dates.length;
      text = saved < p.amount
        ? t('month.big.accepted.save.text_partial', { per: num(p.per), date: fdate(p.date), saved: num(saved + p.interest), interest: num(p.interest), rest: num(p.amount - saved - p.interest) })
        : t('month.big.accepted.save.text', { date: fdate(p.date), interest: num(p.interest) });
      b = t('month.big.accepted.save.btn');
    } else return '';
    return `<div class="vrow done"><h4>${esc(title)}</h4><p class="vd">${esc(text)}</p><div class="acts"><button class="btn sec" type="button" data-act="offer-cancel" data-id="${esc(p.id)}" data-fk="offer-cancel|${esc(p.id)}">${esc(b)}</button></div></div>`;
  }).join('');
}
function whyLink(o, screen) {
  if (!o) return '';
  const id = `why-${screen}-${o.id.replace(/[^a-z0-9]+/gi, '-')}`;
  return `<button class="lnk" type="button" data-act="why" data-id="${esc(o.id)}" data-screen="${screen}" aria-expanded="false" aria-controls="${id}" aria-label="${esc(t('aria.why', { title: offerTitle(o) }))}" data-fk="why|${screen}|${esc(o.id)}">${te('common.why')}</button><p class="why" id="${id}" hidden>${esc(whyText(o))}</p>`;
}
/** Заголовки раздела: строка события и заголовок (4.1.6). */
function needHeads(n) {
  if (n.trigger === 'big_payment') {
    return [t('offers.group.big', { date: fdate(n.bill.date), name_lc: nameOf(n.bill.id).lc, amount: num(n.bill.amount) }), t('month.need.big_title')];
  }
  if (n.cause === 'savings') return [t('month.need.savings_head', { gap_date: fdate(n.date) }), t('month.savings_gap.title', { gap_date: fdate(n.date) })];
  const p = { gap_date: fdate(n.date), deficit: num(n.deficit), payout_gen: payw(n.payout).gen };
  return [n.payday ? t('month.need.gap_head', p) : t('month.need.gap_head', p, (s) => s.replace(/ до \{payout_gen\}/, '')), t('month.gap.variants')];
}
/** Раздел без вариантов (бесплатных нет — нет и кредита, C-17): на главном — одна строка, как тупики «Предложений». */
const deadEnd = (c) => !!(c.need && c.need.trigger === 'gap' && c.need.noFree && !c.variants.length && !c.accepted.length);
/** У потребности есть варианты в «Предложениях», которых нет на главном (кредит вне слота, копилка при «своих хватит»). */
function offersElsewhere(c) {
  const n = c.need;
  if (isStatements() || !n) return false;
  if (n.creditOfferId && !c.slot) return true;
  const g = O.groups.find((x) => x.id === n.id);
  const allowed = bankOffersAllowed(S);
  return !!(n.ownLow && g && g.offers.some((o) => o.status === 'new' && (allowed || (o.kind !== 'credit' && o.kind !== 'partner'))));
}
/**
 * Раздел блока 6. opts.pri — раздел первый в блоке и карточки дня выплаты над ним нет: только здесь может стоять
 * главная (залитая) кнопка экрана (4.1.6, п. 11). opts.noAll — переход в «Предложения» уже есть в строке «Ещё N раз…»
 * внизу блока: второй такой ссылки в разделе нет.
 */
/** Устойчивая сортировка: кредитные варианты — после бесплатных, порядок внутри групп не меняется. */
const freeFirst = (list) => (list || []).map((v, i) => [v, i]).sort((a, b) => ((a[0].kind === 'credit') - (b[0].kind === 'credit')) || a[1] - b[1]).map((x) => x[0]);
function needSection(c, opts = {}) {
  const n = c.need;
  if (!n) {
    const p0 = c.products[0] || {};
    const head = p0.trigger === 'big_payment' ? t('offers.group.big', { date: fdate(p0.date), name_lc: nameOf(p0.billId).lc, amount: num(p0.amount) }) : t('offers.group.gap', { gap_date: fdate(c.date) });
    return `<div class="need" id="${gid(c.id)}" data-group="${esc(c.id)}" tabindex="-1"><p class="nhead">${esc(head)}</p>${acceptedRows(c.products)}</div>`;
  }
  if (n.trigger === 'gap' && n.cause !== 'savings') queueGap(n);
  // нехватка без вариантов: заголовок «Что можно сделать» над тупиком не ставим — даты, минимум и что будет дальше одной строкой
  if (deadEnd(c)) return `<div class="need dead" id="${gid(n.id)}" data-group="${esc(n.id)}" data-trigger="${n.trigger}" tabindex="-1"><p class="mline">${esc(deadEndsText([n]))}</p></div>`;
  const [head, title] = needHeads(n);
  let html = `<div class="need" id="${gid(n.id)}" data-group="${esc(n.id)}" data-trigger="${n.trigger}" tabindex="-1"><p class="nhead">${esc(head)}</p><h3 id="${gid(n.id)}-t">${esc(title)}</h3>`;
  html += acceptedRows(c.accepted);
  // крупный платёж: первой строкой — хватит ли своих денег (без кнопки), варианты после неё (scenarios.md, 7).
  // «Своих хватит» — копилка и кредит на платёж только в «Предложениях», на главном их нет
  const own = ownEnoughLow(n);
  if (own) html += ownEnoughRow(own);
  else if (n.trigger === 'big_payment' && n.deficit > 0) html += ownShortRow(n);
  // главная кнопка — одна на экран и только в первом разделе блока; кредит не выделяется ярче бесплатных
  // сначала бесплатное (cjm.md: «сначала бесплатное»): кредитные варианты — после бесплатных, порядок внутри сохраняется
  const variants = freeFirst(c.variants);
  const pri = opts.pri ? priOf(variants) : null;
  // без ответа на согласие строка «Банк может предложить…» стоит после вариантов — у нехватки и у платежа одинаково
  const teaser = own ? '' : offersTeaser(n, 'need');
  html += variants.map((v) => variantRow(v, n, v === pri ? 'pri' : 'sec', 'month')).join('');
  if (teaser) html += teaser;
  // рядом с кредитом — «это расчёт, а не совет» (дизайн сценариев, 7–8)
  if (c.variants.some((v) => v.kind === 'credit' && v.status === 'new')) html += `<p class="mline">${te('scenario.note.calc')}</p>`;
  if (n.trigger === 'gap' && !n.payday) html += `<p class="mline">${esc(noPaydayText())}</p>`;
  if (n.trigger === 'gap' && n.cutInfo && !n.cutInfo.available && !n.noFree) html += `<p class="mline">${esc(cutUnavailable(n.cutInfo))}</p>`;
  if (n.trigger === 'gap' && n.noFree) html += `<p class="mline">${esc(noFreeText(n))}</p>`;
  if (n.trigger === 'big_payment' && n.noSave && !own) html += `<p class="mline">${te('month.big.save.none')}</p>`;
  const links = [];
  const first = c.variants.find((v) => v.status === 'new' && !saveTiny(v));
  // на главном — одно «Почему я это вижу» на весь блок вариантов: у первого раздела, где есть вариант
  if (first && !(opts.oneWhy && WHY_USED)) {
    if (opts.oneWhy) WHY_USED = true;
    links.push(whyLink(n.cause === 'savings' ? { ...first, whyKey: 'savings_gap' } : first, 'month'));
  }
  if (!opts.noAll && offersElsewhere(c)) links.push(`<button class="lnk" type="button" data-act="goto-offers" data-group="${esc(n.id)}" data-fk="all|${esc(n.id)}">${te('month.all_variants')}</button>`);
  if (links.length) html += `<div>${links.join('')}</div>`;
  return `${html}</div>`;
}
function needsHtml(mk) {
  if (O.fc.noBalance || O.fc.thin) return '';
  const mv = monthView(S, mk, O);
  if (mv.past) return '';
  PRI_USED = false;
  TEASER_USED = false;
  WHY_USED = false;
  // день выплаты — первый раздел блока; разделов не больше двух: вторым — крупный платёж, если он есть (3.4)
  const pay = mk === curMonth() ? paydayHtml() : '';
  let cards = mv.cards;
  if (pay) { const big = cards.find((c) => c.need && c.need.trigger === 'big_payment'); cards = big ? [big] : cards.slice(0, 1); }
  // потребности сверх двух разделов — строкой «Ещё N раз…» с одной кнопкой в «Предложения»; ссылка «Все варианты»
  // из раздела переезжает в эту строку, чтобы два перехода в одну вкладку не стояли подряд
  const byMonth = new Map();
  for (const n of mv.moreNeeds) { const k = monthKey(n.date); if (!byMonth.has(k)) byMonth.set(k, []); byMonth.get(k).push(n); }
  const merged = !isStatements() && byMonth.size > 0;
  // карточка дня выплаты — две равные кнопки, ничего не выбрано заранее: залитой кнопки на главном тогда нет (4.1.6)
  let html = pay + cards.map((c, i) => needSection(c, { pri: !pay && i === 0, noAll: merged, oneWhy: true })).join('');
  const hasCreditNeed = cards.some((c) => c.need && !deadEnd(c) && !c.need.ownLow && (c.need.trigger === 'big_payment' || c.need.cause !== 'savings'));
  // причина, по которой кредитной строки нет: сначала режим, потом согласие (4.1.6)
  if (hasCreditNeed && isStatements()) html += `<p class="mline">${te('month.need.credit_off_mode')}</p>`;
  else if (hasCreditNeed && S.offersConsent === false) html += `<div class="row-link"><p class="mline" style="margin:0!important">${te('consent.offers.off_hint')}</p><button class="lnk" type="button" data-act="mydata" data-fk="need-data">${te('month.need.offers_link')}</button></div>`;
  for (const [k, list] of byMonth) {
    const line = t('month.more_gaps.short', { n: list.length, month_prep: monOf(k).prep });
    const target = list.find((n) => !n.noFree);
    html += `<div class="row-link"><p class="mline" style="margin:0!important">${esc(line)}</p>${isStatements() ? '' : `<button class="lnk" type="button" data-act="goto-offers"${target ? ` data-group="${esc(target.id)}"` : ''} data-fk="more|${k}">${te('month.all_variants')}</button>`}</div>`;
  }
  if (!isStatements()) {
    // в день отпускных карточка дня выплаты заменяет подсказку «Отложить из отпускных», а не дублирует её (5)
    for (const g of O.groups.filter((x) => x.trigger === 'income' && monthKey(x.date) === mk && !vacationCardOn(x.date))) {
      const n = g.offers.filter((o) => o.status !== 'hidden').length;
      if (!n) continue;
      html += `<div class="row-link"><p class="mline" style="margin:0!important">${te('month.need.income_row', { vac_date: fdate(g.date), income: num(g.income.amount), n })}</p><button class="lnk" type="button" data-act="goto-offers" data-group="${esc(g.id)}" data-fk="inc|${esc(g.id)}">${te('month.need.income_btn')}</button></div>`;
    }
  }
  return html ? `<section class="card glass" id="b-need">${html}</section>` : '';
}

/** Главный экран: «На карте сейчас» → календарь с полосой выбранного дня → траты → прогноз → «Что можно сделать» (3.4). */
function monthHtml() {
  const mk = UI.month;
  const events = monthEvents(S, mk, O.fc).filter(shownEvent);
  if (!UI.sel || monthKey(UI.sel) !== mk) UI.sel = mk === curMonth() ? asOf() : `${mk}-01`;
  const empty = isStatements() && !(S.accounts || []).length;
  let html = heroHtml();
  html += calendarHtml(mk, events);
  if (!empty) html += catsHtml(mk);
  // выписок мало для прогноза (fc.thin) — блока прогноза нет, как и без остатка: вывод блока 1 просит выписку подлиннее
  if (!O.fc.noBalance && !O.fc.thin) html += forecastHtml(mk);
  html += needsHtml(mk);
  return html;
}

// ---------------------------------------------------------------------
// Сценарии «что будет, если…» (docs/ux/scenarios.md; расчёт — app/src/scenarios.js, docs/tech/scenarios.md, раздел 11):
// карточка дня выплаты — первый раздел блока 6, «Планирую покупку» — отдельный экран, лист «Условия продукта».
// Варианты равного веса, ничего не выбрано заранее, сумму выбирает клиент; в журнал — только коды и корзины модуля.
// ---------------------------------------------------------------------
const RESERVE_BALANCE = 120000; // «клиент с запасом» — условно, только демо (docs/ux/scenarios.md, 11.6)
const CREDIT_IDS = ['installment', 'credit_card'];
const scnTrack = (list) => { for (const e of list || []) if (e && e.name) track(e.name, e.params); };
/** На устройстве — отказы подряд, пауза и «Не показывать» (без сумм); решённые выплаты демо — только в памяти. */
function saveGuard() {
  const rec = scenarioGuardStore(G);
  rec.decided = [];
  const used = Object.values(rec.types).some((x) => x.off || x.pausedUntil || x.declines);
  if (used) store.set(SCN_KEY, rec); else store.del(SCN_KEY);
}
/** Действие клиента → новое состояние частоты и события журнала (scenarioAction модуля, metrics.md, 5.7). */
function scnAct(sc, act) {
  const r = scenarioAction(G, sc, act);
  G = r.guard;
  scnTrack(r.events);
  saveGuard();
  return r.events;
}
/** Сценарий дня выплаты на «сегодня» — только по данным банка: в «Мои выписки» выплат банка нет (СЦ-36). */
function recomputeScenario() {
  PD = null;
  if (isStatements()) return;
  const inp = payoutScenarioInput(S, { guard: G });
  PD = inp ? payoutSavingsScenario(inp) : null;
  const save = PD && PD.show ? PD.variants.find((v) => v.id === 'save') : null;
  if (save && UI.scnKey !== PD.key) { UI.scnKey = PD.key; UI.scnAmount = save.initial; }
}
const vacationCardOn = (date) => !!(PD && PD.show && PD.payout.kind === 'vacation_pay' && PD.payout.date === date);
const scnDayKey = () => `${PD.key}|${PD.date}`;
/** Карточки нет: scenario_skipped с одной причиной — один раз в день, при открытии календаря. */
function flushScenario() {
  if (!PD || PD.show || UI.loading || isStatements() || scnLogged.has(scnDayKey())) return;
  scnLogged.add(scnDayKey());
  scnTrack(scenarioShownEvents(PD));
}
/** Карточка впервые за день на экране: scenario_shown и отметка показа для частоты (лимит — одна карточка в день). */
function scnShown() {
  if (!PD || !PD.show || scnLogged.has(scnDayKey())) return;
  scnLogged.add(scnDayKey());
  scnTrack(scenarioShownEvents(PD));
  G = recordScenario(G, { type: PD.type, key: PD.key, date: PD.date, trigger: PD.trigger, action: 'shown' });
}
let scnObserver = null;
function observeScenario() {
  if (scnObserver) { scnObserver.disconnect(); scnObserver = null; }
  const el = $('scn-pay');
  if (!el || !PD || !PD.show || scnLogged.has(scnDayKey())) return;
  if (typeof IntersectionObserver !== 'function') { scnShown(); return; }
  scnObserver = new IntersectionObserver((entries) => {
    if (entries.some((e) => e.isIntersecting && e.intersectionRatio >= 0.25)) { scnObserver.disconnect(); scnObserver = null; scnShown(); }
  }, { root: $('scroll'), threshold: [0.25] });
  scnObserver.observe(el);
}
const payTransfer = () => transfersOf(S).find((x) => x.scn === 'payday' && x.date === asOf()) || null;
const chipNa = (key) => `<div class="tags"><span class="chip na">${te(key)}</span></div>`;
const statementMask = () => { const a = lastAccount(); return a && a.mask ? a.mask : ''; };
/** «Почему я это вижу»: повод, какие данные взяли; при выписке — что она осталась на устройстве; без согласия «Учитывать выписки и мои планы» кредит посчитан только по данным банка. */
function whyScenario(sc) {
  const parts = [];
  if (sc.type === 'payday') parts.push(t('scenario.why.payday', { payout: payw(sc.payout.kind).cap, date: fdate(sc.payout.date), amount: num(sc.payout.amount) }));
  else parts.push(sc.mode === 'bank' ? t('scenario.why.purchase') : t('scenario.why.purchase.statements', { mask: statementMask() }));
  // покупка с выпиской и согласием «Учитывать выписки и мои планы» — условия по всем данным, расчёт предварительный
  const stOn = sc.type === 'purchase' && Array.isArray(sc.lines) && sc.lines.includes('scenario.why.statement_on');
  if (sc.mode === 'bank' && sc.basis === 'bank_statement') parts.push(t(stOn ? 'scenario.why.statement_on' : 'scenario.why.statement', { mask: statementMask() }));
  return parts.join(' ');
}
/** Без согласия версии 2 продуктов банка в расчёте нет; причин не называем — только строка о согласии (СЦ-39). */
function consentHint(where) {
  if (S.offersConsent === true && Number(S.offersConsentVersion || 1) < OFFERS_CONSENT_VERSION) {
    return `<div class="row-link"><p class="mline" style="margin:0!important">${te('consent.offers.update')}</p><button class="lnk" type="button" data-act="scn-consent" data-fk="${where}-consent">${te('consent.offers.update_btn')}</button></div>`;
  }
  return `<div class="row-link"><p class="mline" style="margin:0!important">${te('consent.offers.off_hint')}</p><button class="lnk" type="button" data-act="mydata" data-fk="${where}-data">${te('month.need.offers_link')}</button></div>`;
}
/** Строки условий счёта из ответа модуля: ставка «до НДФЛ», правило начисления, снятие (СЦ-8). */
function saveTermsLines(lines, rate, cls = 'vd') {
  const keys = ['scenario.save.rate', 'scenario.save.accrual.daily', 'scenario.save.accrual.min', 'scenario.save.withdraw'];
  return keys.filter((k) => (lines || []).includes(k)).map((k) => `<p${cls ? ` class="${cls}"` : ''}>${te(k, { rate: pctOf(rate) })}</p>`).join('');
}
/**
 * Доход на накопительном счёте в листах копилки и «Отложить из отпускных» — с теми же оговорками, что в сценариях
 * (СЦ-8; дизайн сценариев, 7): ставка до НДФЛ и может измениться, правило начисления, снятие. Правило и снятие —
 * из условий счёта в данных банка, иначе — условия демо (DEMO_SAVINGS, условно).
 */
function savingsLegalHtml() {
  const a = S.ctx.saveAccount || {};
  const accrual = a.accrual === 'monthly_min' || a.accrual === 'daily' ? a.accrual : DEMO_SAVINGS.accrual;
  const anytime = a.withdraw_anytime != null ? !!a.withdraw_anytime : DEMO_SAVINGS.withdrawAnytime;
  const lines = ['scenario.save.rate', accrual === 'monthly_min' ? 'scenario.save.accrual.min' : 'scenario.save.accrual.daily'];
  if (anytime && accrual === 'daily') lines.push('scenario.save.withdraw');
  return `<div class="legal-b">${saveTermsLines(lines, a.rate || 0, 'tl')}</div>`;
}

// --- день выплаты (4.4–4.7) ---
function payBarHtml(a) {
  const share = Math.max(0, Math.min(100, a.sharePct)), rest = 100 - share;
  return `<div class="paybar" id="scnBar" role="img" aria-label="${esc(t('scn.aria.bar', { share, rest_share: rest }))}"><i id="scnBarSave" style="width:${share}%"></i></div>
<div class="paybar-l" aria-hidden="true"><span id="scnBarL1">${te('scn.payday.bar_save', { share })}</span><span id="scnBarL2">${te('scn.payday.bar_left', { rest_share: rest })}</span></div>`;
}
const sliderText = (a) => t('scn.aria.slider_value', { amount: num(a.amount), date: fdate(a.lowest.until), low: sgn(a.lowest.balance) });
const goLabel = (v, amount) => t(v.product && v.product.opens ? 'scn.save.btn_new' : 'scenario.save.action', { amount: num(amount) });
/** Последствие суммы: на карте останется и самый низкий день; сумма больше «по прогнозу свободно» — предупреждение (4.4). */
function saveEffectHtml(a) {
  const lw = a.lowest;
  const warn = (txt) => `<p class="vd warn ic" id="scnEff">${ICON.warn}<span><span class="vh">${te('scn.aria.warn')}. </span>${txt}</span></p>`;
  if (lw.balance < 0) return warn(te('scn.save.effect_minus', { low_date: fdate(lw.date), low: sgn(lw.balance) }));
  const txt = te('scn.save.effect', { left: num(a.leftOnCard), date: fdate(lw.until), low: sgn(lw.balance) });
  return a.aboveSuggested ? warn(txt) : `<p class="vd" id="scnEff">${txt}</p>`;
}
/** Доход одной строкой: проценты в месяц, ставка, «до НДФЛ», «условно» и «ставку банк может изменить». */
const incomeLine = (a, rate) => (a && a.interest ? `<p class="vd" id="scnInc">${te('scn.save.income_one', { income: num(a.interest.perMonth), rate: pctOf(rate) })}</p>` : '');
/** Остальные оговорки счёта (правило начисления, снятие) — без строки ставки: она уже в строке дохода. */
const saveTermsRest = (lines, rate) => saveTermsLines((lines || []).filter((k) => k !== 'scenario.save.rate'), rate);
/** Лист «Выбрать сумму»: ползунок, поле, последствие, доход, «Как посчитали» и кнопка перевода. */
function chooseSheetHtml() {
  const sc = PD;
  const v = sc && sc.show ? sc.variants.find((x) => x.id === 'save') : null;
  if (!v || !v.product) return sheetHead('');
  const a = payoutSavingsAmount(sc, UI.scnAmount != null ? UI.scnAmount : v.initial);
  const opens = !!v.product.opens;
  const rate = sc.interest ? sc.interest.rate : 0;
  const mark = Math.max(0, Math.min(1, (v.suggested - v.min) / Math.max(1, v.max - v.min)));
  const mp = (mark * 100).toFixed(2);
  let h = sheetHead(te('scn.payday.choose'));
  if (opens) h += `<p class="vd">${te('scenario.save.open')}</p>`;
  h += `<div class="rng"><label class="lbl" for="scnRange">${te('scn.save.slider_label')}</label>
<input type="range" id="scnRange" min="${v.min}" max="${v.max}" step="${v.step}" value="${a.amount}" data-fk="scn-range" aria-label="${esc(t('scn.aria.slider', { slider_min: num(v.min), slider_max: num(v.max) }))}" aria-valuetext="${esc(sliderText(a))}">
<div class="rng-mark" aria-hidden="true"><i style="left:calc(11px + (100% - 22px) * ${mark.toFixed(4)})"></i><span style="left:${mp}%;transform:translateX(-${mp}%)">${te('scn.save.slider_hint')}</span></div></div>`;
  h += `<div class="fld rub-f"><label for="scnAmt">${te('scn.save.field_label')}</label><input id="scnAmt" inputmode="numeric" autocomplete="off" value="${num(a.amount)}" data-fk="scn-amt"></div>`;
  h += saveEffectHtml(a);
  h += incomeLine(a, rate);
  h += saveTermsRest(v.lines, rate);
  const up = sc.upcomingLow ? sc.upcomingLow.payment : (sc.upcoming || [])[0];
  if (up) h += `<p class="mline ic">${ICON.cal}<span>${te('scenario.save.upcoming', { date: fdate(up.date), amount: num(up.amount) })}${sc.upcomingLow ? ` ${te('scn.payday.upcoming_counted')}` : ''}</span></p>`;
  h += `<p class="mline">${te('scenario.note.calc')}</p>`;
  h += `<div class="links"><button class="lnk" type="button" data-act="scn-calc" data-v="payday" data-fk="scn-calc">${te('scn.calc.link')}</button><button class="lnk" type="button" data-act="scn-why" data-v="payday" aria-expanded="false" aria-controls="scnWhyPay" data-fk="scn-why">${te('scenario.why.title')}</button></div>`;
  h += `<p class="why" id="scnWhyPay" hidden>${esc(whyScenario(sc))}</p>`;
  if (opens) h += `<div><button class="lnk" type="button" data-act="scn-terms" data-v="save" data-fk="scn-save-terms">${te('scenario.save.terms')}</button></div>`;
  h += `<div class="sacts col"><button class="btn sec" type="button" id="scnGo" data-act="scn-transfer" data-fk="scn-go">${esc(goLabel(v, a.amount))}</button></div>`;
  return h;
}
function chooseSheet(opener) {
  const v = PD && PD.show ? PD.variants.find((x) => x.id === 'save') : null;
  if (!v || !v.product) return;
  if (UI.scnAmount == null) UI.scnAmount = v.initial;
  openSheet('scn-choose', chooseSheetHtml, opener);
}
/**
 * Карточка дня выплаты — первый раздел блока 6: выплата, «По прогнозу свободно», полоса «отложить · остаётся
 * на карте», две равные кнопки и ссылка «Выбрать сумму»; ползунок и оговорки — в листе. После перевода — строка-статус.
 */
function paydayHtml() {
  if (isStatements()) return '';
  const tr = payTransfer();
  if (tr) {
    return `<div class="need scn" id="scn-pay" tabindex="-1"><div class="vrow done"><p class="vd strong">${te('scn.payday.done', { amount: num(tr.amount), left: num(cardBalance(S)) })}</p>
<div class="acts"><button class="btn sec" type="button" data-act="scn-undo" data-id="${esc(tr.id)}" data-fk="scn-undo">${te('scn.payday.undo')}</button></div></div></div>`;
  }
  if (!PD || !PD.show) return '';
  const sc = PD;
  const save = sc.variants.find((v) => v.id === 'save');
  const keep = sc.variants.find((v) => v.id === 'keep');
  const a = payoutSavingsAmount(sc, sc.suggested);
  const title = t('scn.payday.title', { amount: num(sc.suggested) });
  let h = `<div class="need scn" id="scn-pay" role="region" tabindex="-1" aria-label="${esc(t('scn.aria.card', { title }))}">`;
  h += `<p class="nhead">${te('scn.payday.head', { payout: payw(sc.payout.kind).cap, date: fdate(sc.payout.date), amount: num(sc.payout.amount) })}</p><h3>${esc(title)}</h3>`;
  // «свободно» уже оставляет на карте деньги на крупный платёж окна 3 — так и сказано, чтобы сумма карточки
  // и раздел этого платежа ниже не выглядели двумя ответами на один вопрос
  const big = sc.upcomingLow && sc.upcomingLow.payment;
  if (big) {
    const bill = ((S.ctx.planned && S.ctx.planned.bills) || []).find((b) => b.date === big.date);
    h += `<p class="sub">${bill ? te('scn.payday.after_big', { name_acc: nameOf(bill.id).acc, date: fdate(big.date) }) : te('scn.payday.after_big_pay', { amount: num(big.amount), date: fdate(big.date) })}</p>`;
  }
  if (sc.payout.kind === 'vacation_pay') h += `<p class="sub">${te('scn.vacation.cap')}</p>`;
  // «Не сейчас» и «Не предлагать» — общие для обоих видов карточки; «Не сейчас» есть только здесь: кредита в карточке нет
  const laterLinks = `<button class="lnk" type="button" data-act="scn-later" data-fk="scn-later">${te('scenario.later')}</button><button class="lnk" type="button" data-act="scn-optout" data-fk="scn-optout">${te('scenario.optout')}</button>`;
  if (save.product) {
    h += payBarHtml(a);
    const opens = !!save.product.opens;
    const saveLbl = opens ? t('scn.save.btn_new', { amount: num(sc.suggested) }) : t('scn.payday.save_btn', { amount: num(sc.suggested) });
    h += `<div class="acts pair"><button class="btn sec" type="button" data-act="scn-save-now" data-fk="scn-save-now">${esc(saveLbl)}</button><button class="btn sec" type="button" data-act="scn-keep" data-fk="scn-keep" aria-label="${esc(`${t('scn.keep.btn')}: ${t('scenario.keep.effect', { date: fdate(keep.lowest.until), amount: sgn(keep.lowest.balance) })}`)}">${te('scn.keep.btn')}</button></div>`;
    h += `<div class="links"><button class="lnk" type="button" data-act="scn-choose" data-fk="scn-choose">${te('scn.payday.choose')}</button>${laterLinks}</div>`;
  } else {
    // счёта нет и согласия нет: расчёт без продукта банка — сумму можно не трогать до конца окна (4.6)
    h += `<p class="vd">${te('scenario.save.reserve', { amount: num(sc.suggested), date: fdate(sc.lowest.until) })}</p>${consentHint('pay')}`;
    h += `<div class="acts pair"><button class="btn sec" type="button" data-act="scn-pin" data-fk="scn-pin">${te('scn.reserve.btn')}</button><button class="btn sec" type="button" data-act="scn-keep" data-fk="scn-keep">${te('scn.keep.btn')}</button></div>`;
    h += `<div class="links"><button class="lnk" type="button" data-act="scn-calc" data-v="payday" data-fk="scn-calc">${te('scn.calc.link')}</button>${laterLinks}</div>`;
  }
  return `${h}</div>`;
}
/** Ползунок и поле суммы: последствие, доход, полоса и сумма на кнопке пересчитываются сразу; в журнал — ничего. */
function scnSlide(value, from) {
  const save = PD && PD.show ? PD.variants.find((v) => v.id === 'save') : null;
  if (!save || !save.product) return;
  const a = payoutSavingsAmount(PD, Math.max(save.min, Math.min(save.max, Math.round(value) || 0)));
  UI.scnAmount = a.amount;
  const r = $('scnRange');
  if (r) { if (from !== 'range') r.value = String(a.amount); r.setAttribute('aria-valuetext', sliderText(a)); }
  const f = $('scnAmt');
  if (f && from !== 'field') f.value = num(a.amount);
  const eff = $('scnEff');
  if (eff) eff.outerHTML = saveEffectHtml(a);
  const inc = $('scnInc');
  if (inc && a.interest) inc.textContent = t('scn.save.income_one', { income: num(a.interest.perMonth), rate: pctOf(PD.interest ? PD.interest.rate : 0) });
  const share = Math.max(0, Math.min(100, a.sharePct));
  if ($('scnBar')) {
    $('scnBar').setAttribute('aria-label', t('scn.aria.bar', { share, rest_share: 100 - share }));
    $('scnBarSave').style.width = `${share}%`;
    $('scnBarL1').textContent = t('scn.payday.bar_save', { share });
    $('scnBarL2').textContent = t('scn.payday.bar_left', { rest_share: 100 - share });
  }
  const go = $('scnGo');
  if (go) go.textContent = goLabel(save, a.amount);
}
function transferSheet(opener) {
  const save = PD && PD.show ? PD.variants.find((v) => v.id === 'save') : null;
  const amount = UI.scnAmount;
  if (!save || !save.product || !(amount > 0)) return;
  // откуда, куда и сколько; кнопки одного размера; в демо деньги не переводятся (4.6)
  openSheet('scn-transfer', () => `${sheetHead(te('scn.transfer.title', { amount: num(amount) }))}<p>${te('scn.transfer.text')}</p><p class="dnote">${te('scn.transfer.demo')}</p>
<div class="sacts"><button class="btn sec" type="button" data-act="scn-transfer-ok" data-fk="scn-ok">${te('scn.transfer.confirm')}</button><button class="btn sec" type="button" data-act="sheet-close">${te('scn.transfer.cancel')}</button></div>`, opener, { data: { amount } });
}
/** Перевод подтверждён: списание с карты на накопительный счёт «сегодня» — правка состояния модели (раздел 11, п. 5). */
function doTransfer() {
  const top = sheetTop();
  const amount = top && top.kind === 'scn-transfer' && top.data ? top.data.amount : 0;
  const sc = PD;
  if (!sc || !sc.show || !(amount > 0)) { popSheet('close'); return; }
  setS(withTransfer(S, { id: `pay:${sc.key}`, date: asOf(), amount, scn: 'payday' }));
  scnAct(sc, { action: 'transfer', amount });
  popSheet('done');
  if (sheetOpen('scn-choose')) closeSheets('done');
  changed('scenario_transfer');
  render({ keepScroll: true, focus: 'scn-undo' });
  toast(t('scn.toast.saved', { amount: num(amount) }));
}
function undoTransfer(id) {
  const tr = transfersOf(S).find((x) => x.id === id);
  if (!tr) return;
  setS(withoutTransfer(S, id));
  changed('scenario_transfer');
  render({ keepScroll: true });
  toast(t('scn.toast.returned', { amount: num(tr.amount) }));
  requestAnimationFrame(() => focusHeading($('b-need') || $('b-fc')));
}
/** «Оставить на карте», «Не сейчас», «Не показывать такие сценарии»: карточка уходит; второй отказ подряд — пауза. */
function scnDecline(action) {
  const sc = PD;
  if (!sc || !sc.show) return;
  const evs = scnAct(sc, { action });
  recomputeScenario();
  render({ keepScroll: true });
  const paused = evs.some((e) => e.name === 'scenario_pause');
  toast(action === 'opt_out' ? t('toast.scenario.optout') : paused ? t('scn.toast.paused', { days: SCENARIO_RULES.pauseDays }) : t(action === 'keep' ? 'scn.toast.kept' : 'scn.toast.hidden'));
  requestAnimationFrame(() => focusHeading($('b-need') || $('b-fc')));
}
/** «Запомнить сумму» без продукта банка: строка «Не трогаем … до …» в блоке 1 — только в памяти демо (4.6). */
function scnPin() {
  const sc = PD;
  if (!sc || !sc.show) return;
  UI.pin = { amount: sc.suggested, until: sc.lowest.until };
  scnAct(sc, { action: 'save_plan', amount: sc.suggested });
  recomputeScenario();
  render({ keepScroll: true });
  toast(t('scn.toast.pinned', { amount: num(UI.pin.amount), date: fdate(UI.pin.until) }));
}
function scnUnpin() {
  if (!UI.pin) return;
  UI.pin = null;
  render({ keepScroll: true, focus: 'verdict' });
}
/** «Сколько можно отложить» в дне выплаты: к карточке — первому разделу блока 6. */
function scnGoto() {
  closeSheets();
  if (UI.view !== 'month') setView('month');
  if (UI.month !== curMonth()) goMonth(curMonth(), 'arrows');
  requestAnimationFrame(() => {
    const el = $('scn-pay');
    if (!el) return;
    el.scrollIntoView({ block: 'start', behavior: reduceMotion() ? 'auto' : 'smooth' });
    focusHeading(el);
  });
}
/** После правки плана или покупки из листа дня: прогноз, вывод блока 1 и сам лист — заново. */
function decisionChanged(reason, msg) {
  changed(reason);
  persist();
  render({ keepScroll: true });
  if (SHEETS.length) refreshSheet();
  toast(msg);
}
/** Взнос плана «Копить к дате» в день выплаты: перевод делает клиент сам, автопереводов нет (СЦ-4). Только данные банка. */
function planTransfer(planId, date) {
  const p = savePlansOf(S).find((x) => x.id === planId);
  if (!p || !p.product || isStatements() || date !== asOf()) return;
  if (transfersOf(S).some((x) => x.planId === p.id && x.date === date)) return;
  setS(withTransfer(S, { id: `plan:${p.id}:${date}`, date, amount: p.per, planId: p.id }));
  decisionChanged('scenario_plan', t('scn.toast.saved', { amount: num(p.per) }));
}
function planDelete(planId) {
  if (!savePlansOf(S).some((x) => x.id === planId)) return;
  setS(withoutSavePlan(S, planId));
  decisionChanged('scenario_plan', t('scn.toast.plan_deleted'));
}
function purchaseDelete(id) {
  if (!purchasesOf(S).some((x) => x.id === id)) return;
  setS(withoutPurchase(S, id));
  decisionChanged('scenario_purchase', t('scn.toast.purchase_deleted'));
}

// --- «Как посчитали» (4.5) и «Почему я это вижу» ---
function calcSheet(kind, opener) {
  const sc = kind === 'purchase' ? BUY && BUY.sc : PD;
  if (!sc || (kind !== 'purchase' && !sc.show)) return;
  scnTrack([scenarioEvent('scenario_explain', sc, { sheet: 'calc' })]);
  openSheet('scn-calc', () => {
    let h = sheetHead(te('scn.calc.title'));
    if (sc.type === 'payday') {
      const n = sc.need;
      h += `<p class="tl">${te('scn.calc.start', { amount: num(sc.start) })}</p>`;
      h += `<p class="tl">${te('scn.calc.need', { date: fdate(n.until), obligations: num(n.obligations), spending: num(n.spending), buffer: num(n.buffer), total: num(n.total) })}</p>`;
      h += `<p class="tl">${te('scn.calc.later', { date: fdate(sc.later.until), low_date: fdate(sc.later.date), low: sgn(sc.later.min) })}</p>`;
      if (sc.upcomingLow) h += `<p class="tl">${te('scn.calc.big', { date: fdate(sc.upcomingLow.payment.date), amount: num(sc.upcomingLow.payment.amount), low_date: fdate(sc.upcomingLow.date), low: sgn(sc.upcomingLow.min) })}</p>`;
      h += `<p class="tl">${te('scn.calc.rule', { date: fdate(n.until) })}</p>`;
      if (sc.payout.kind === 'vacation_pay') h += `<p class="tl">${te('scn.calc.rule_vacation')}</p>`;
    } else h += `<p class="tl">${te('scn.calc.buy_rule', { buffer: num(sc.buffer) })}</p>`;
    h += `<p class="sub">${te('scn.calc.buffer', { buffer_min: num(SCENARIO_RULES.bufferMin) })}</p>`;
    return `${h}<div class="sacts"><button class="btn sec" type="button" data-act="sheet-close">${te('scn.calc.close')}</button></div>`;
  }, opener, { full: kind === 'purchase' });
}
function scnWhy(b) {
  const p = document.getElementById(b.getAttribute('aria-controls'));
  const open = b.getAttribute('aria-expanded') !== 'true';
  b.setAttribute('aria-expanded', String(open));
  if (p) p.hidden = !open;
  const sc = b.dataset.v === 'purchase' ? BUY && BUY.sc : PD;
  if (BUY && b.dataset.v === 'purchase') BUY.why = open;
  if (open && sc) scnTrack([scenarioEvent('scenario_explain', sc, { sheet: 'why' })]);
}

// --- «Планирую покупку» (6.1–6.7): отдельный экран — форма, потом результат на том же экране ---
const firstCredit = (sc) => { const v = sc.variants.find((x) => CREDIT_IDS.includes(x.id)); return v ? v.id : null; };
function buyOpen(from, date, opener) {
  if (UI.loading || O.fc.noBalance || O.fc.thin || sheetOpen('buy')) return;
  scnTrack([scenarioEvent('purchase_open', null, { from })]);
  BUY = { from, what: '', amount: '', amt: 0, date: okDate(date) && date >= asOf() ? date : '', regular: false, useSavings: false, err: {}, sc: null, inp: null, credit: null, term: null, decided: false, why: false };
  openSheet('buy', buyHtml, opener, { full: true, onClose: buyClosed });
}
/** «Назад» с экрана расчёта без выбора: scenario_dismiss{close}; ничего не сохраняется — ни сумма, ни дата. */
function buyClosed() {
  const B = BUY;
  BUY = null;
  if (B && B.sc && !B.decided) scnAct(B.sc, { action: 'close' });
}
const buyReady = (B) => String(B.what || '').trim() !== '' && parseNum(B.amount) > 0 && okDate(B.date);
/** Название покупки — текст клиента: в лист попадает только через textContent и value, не через разметку. */
function buyFillText(root) {
  if (!BUY || !root) return;
  const w = String(BUY.what || '').trim();
  root.querySelectorAll('[data-buy-what]').forEach((el) => { el.textContent = w; });
  const inp = root.querySelector('#bWhat');
  if (inp && inp.value !== BUY.what) inp.value = BUY.what;
}
function buyHtml() {
  const B = BUY;
  if (!B) return sheetHead('');
  let h = `<div class="sh-head back"><button class="x" type="button" data-act="sheet-close" aria-label="${esc(t('scn.aria.close'))}">${ICON.back}</button><h2 id="shTitle" tabindex="-1">${te('scn.buy.title')}</h2></div>`;
  if (!B.sc) h += `<p class="sub">${te(isStatements() ? 'purchase.privacy_own' : MS.api.statementOffers === true ? 'purchase.privacy_on' : 'purchase.privacy')}</p>`;
  return h + (B.sc ? buyResultHtml(B) : buyFormHtml(B));
}
function buyFormHtml(B) {
  const today = asOf();
  const sv = isStatements() ? 0 : Math.round(savingsBalance(S));
  const sw = (act, on, fk, label, small) => `<button class="switch" type="button" role="switch" aria-checked="${on}" data-act="${act}" data-fk="${fk}"><span class="st">${label}${small ? `<small>${small}</small>` : ''}</span><span class="knob" aria-hidden="true"></span></button>`;
  return `<form id="buyForm" class="buy-form" novalidate>
<div class="fld"><label for="bWhat">${te('scn.buy.what')}</label><input id="bWhat" type="text" maxlength="60" autocomplete="off" placeholder="${esc(t('scn.buy.what_ph'))}" aria-describedby="ebWhat" aria-required="true" data-autofocus data-fk="b-what"${B.err.what ? ' aria-invalid="true"' : ''}><div class="ferr" id="ebWhat">${esc(B.err.what || '')}</div></div>
<div class="fld"><label for="bAmt">${te('scn.buy.amount')}</label><div class="rub-in"><input id="bAmt" inputmode="numeric" autocomplete="off" value="${esc(B.amount)}" aria-describedby="hbAmt ebAmt" data-fk="b-amt"${B.err.amount ? ' aria-invalid="true"' : ''}><span aria-hidden="true">₽</span></div><span class="hint" id="hbAmt">${te('scn.buy.amount_hint')}</span><div class="ferr" id="ebAmt">${esc(B.err.amount || '')}</div></div>
<div class="fld"><label for="bDate">${te('scn.buy.date')}</label><input id="bDate" type="date" min="${today}" max="${addDays(today, SCENARIO_RULES.maxPurchaseDays)}" value="${esc(B.date)}" aria-describedby="ebDate" data-fk="b-date"${B.err.date ? ' aria-invalid="true"' : ''}><div class="ferr" id="ebDate">${esc(B.err.date || '')}</div></div>
${sw('buy-regular', B.regular, 'b-reg', te('scn.buy.regular'), te('scn.buy.regular_hint'))}
${sv > 0 ? sw('buy-savings', B.useSavings, 'b-sav', te('scn.buy.use_savings', { amount: num(sv) }), '') : ''}
<button class="btn pri full" type="submit" id="bGo" data-fk="b-go"${buyReady(B) ? '' : ' disabled'}>${te('scn.buy.calc')}</button></form>`;
}
/** «Изменить»: снова форма с теми же суммой, датой и переключателями; расчёт — заново по «Посчитать». */
function buyEdit() {
  const B = BUY;
  if (!B || !B.sc) return;
  Object.assign(B, { sc: null, inp: null, credit: null, term: null, why: false, err: {} });
  paintSheet({ focus: true });
}
function buyInput() {
  if (!BUY) return;
  const w = $('bWhat'), a = $('bAmt'), d = $('bDate');
  if (w) BUY.what = w.value.slice(0, 60);
  if (a) BUY.amount = a.value;
  if (d) BUY.date = d.value;
  const go = $('bGo');
  if (go) go.disabled = !buyReady(BUY);
}
function buyRun(B) {
  const inp = purchaseScenarioInput(S, { amount: B.amt, date: B.date, purpose: B.regular ? 'subscription' : 'purchase', useSavings: B.useSavings && !isStatements() && savingsBalance(S) > 0 });
  return { inp, sc: purchaseScenario(inp) };
}
/** «Посчитать»: проверка полей, расчёт модуля; scenario_shown — один раз на расчёт, с теми вариантами, что на экране. */
function buyCalc() {
  const B = BUY;
  if (!B) return;
  buyInput();
  const today = asOf();
  const amt = parseNum(B.amount);
  const err = {};
  if (!String(B.what || '').trim()) err.what = t('scn.buy.err.what');
  if (!(amt > 0)) err.amount = t('scn.buy.err.amount');
  else if (amt > SCENARIO_RULES.maxPurchaseAmount) err.amount = t('scn.buy.err.amount_max', { amount_max: num(SCENARIO_RULES.maxPurchaseAmount) });
  if (!okDate(B.date) || B.date < today) err.date = t('scn.buy.err.date_past');
  else if (diffDays(today, B.date) > SCENARIO_RULES.maxPurchaseDays) err.date = t('scn.buy.err.date_far');
  B.err = err;
  if (!err.what && !err.amount && !err.date) {
    B.amt = Math.round(amt);
    const r = buyRun(B);
    if (r.sc.ok) Object.assign(B, { sc: r.sc, inp: r.inp, term: null, decided: false, why: false, credit: firstCredit(r.sc) });
    else B.err = { date: t('scn.buy.err.no_data') };
  }
  if (!B.sc) {
    const field = B.err.what ? 'what' : B.err.amount ? 'amount' : 'date';
    track('form_error', { form: 'purchase', field });
    refreshSheet();
    const el = $(field === 'what' ? 'bWhat' : field === 'amount' ? 'bAmt' : 'bDate');
    if (el) el.focus();
    return;
  }
  scnTrack(scenarioShownEvents(scenarioOnScreen(B.sc, B.credit)));
  paintSheet();
  const ans = $('bAns');
  if (ans) ans.focus({ preventScroll: true });
}
/** Согласие изменилось, пока открыт расчёт: тот же расчёт заново — продукты банка появились или ушли. */
function buyRefresh() {
  const B = BUY;
  if (!B || !B.sc) return;
  const r = buyRun(B);
  if (!r.sc.ok) { B.sc = null; return; }
  Object.assign(B, { sc: r.sc, inp: r.inp, term: null, credit: firstCredit(r.sc) });
  scnTrack(scenarioShownEvents(scenarioOnScreen(B.sc, B.credit)));
}
/** Последний день, до которого расчёт ищет свои деньги: конец прогноза минус запасной месяц (СЦ-26). */
function buyLastDay(B) {
  const days = (B.inp && B.inp.days) || [];
  return days.length ? addDays(days[days.length - 1].date, -SCENARIO_RULES.tailDays) : B.sc.date;
}
function buyRowHtml(B, v) {
  const sc = B.sc;
  if (v.id === 'own') {
    return `<div class="vrow">${chipNa('offers.chip.advice')}<h4>${te('scn.own.title')}</h4><p class="vd">${te('scenario.own', { date: fdate(v.date), low_date: fdate(v.ifBought.date), low: sgn(v.ifBought.balance) })}</p>${v.fromSavings > 0 ? `<p class="vd">${te('scn.own.from_savings', { amount: num(v.fromSavings) })}</p>` : ''}
<div class="acts"><button class="btn sec full" type="button" data-act="buy-add" data-v="own" data-fk="b-own">${te('scn.own.btn')}</button></div></div>`;
  }
  if (v.id === 'move') {
    if (v.beyond) return '';
    const p = { date: v.date ? fdate(v.date) : '', wish_date: fdate(sc.date), low_date: fdate(v.atTarget.date), low: sgn(v.atTarget.balance), until: fdate(v.until || buyLastDay(B)) };
    return `<div class="vrow">${chipNa('offers.chip.advice')}<h4>${te('scn.move.title')}</h4><p class="vd">${te('scenario.move', p)}</p>
<div class="acts"><button class="btn sec full" type="button" data-act="buy-add" data-v="move" data-fk="b-move">${te('scn.move.btn', { date: fdate(v.date) })}</button></div></div>`;
  }
  if (v.id === 'save') {
    const rate = ((B.inp && B.inp.savings) || {}).rate || 0;
    let lines = `<p class="vd">${te('scenario.save.plan', { per: num(v.perPayout), n: v.payouts, date: fdate(v.date), total: num(v.total), per_month: num(v.perMonth) })}</p>`;
    if (v.product) {
      if (v.product.opens) lines += `<p class="vd">${te('scenario.save.open')}</p>`;
      lines += saveTermsLines(v.lines, rate);
      if (v.interest > 0) lines += `<p class="vd">${te('scn.saveplan.income', { interest: num(v.interest) })}</p>`;
      if (v.product.opens) lines += `<div><button class="lnk" type="button" data-act="scn-terms" data-v="save" data-fk="b-save-terms">${te('scenario.save.terms')}</button></div>`;
    } else lines += `<p class="vd">${te('scn.saveplan.on_card')}</p>`;
    return `<div class="vrow">${chipNa(v.product ? 'offers.chip.savings' : 'offers.chip.advice')}<h4>${te('scn.saveplan.title')}</h4>${lines}
<div class="acts"><button class="btn sec full" type="button" data-act="buy-plan" data-fk="b-plan">${te('scn.saveplan.btn')}</button></div></div>`;
  }
  if (v.id === 'keep') {
    // «Пока не решать» — не способ оплаты: без чипа; последствие — с датой самого низкого дня, как у своих денег
    return `<div class="vrow"><h4>${te('scenario.keep.purchase')}</h4><p class="vd">${te('scenario.keep.effect_low', { date: fdate(v.low.date), amount: sgn(v.low.balance) })}</p>
<div class="acts"><button class="btn sec full" type="button" data-act="buy-keep" data-fk="b-keep">${te('scn.buy.keep.btn')}</button></div></div>`;
  }
  return '';
}
const monthLabel = (mk) => `${monOf(mk).name}${+mk.slice(0, 4) !== YEAR ? ` ${mk.slice(0, 4)}` : ''}`;
/** Мини-таблица «без кредита → с кредитом» по месяцам: свободные деньги и, у карты, самый низкий день. */
function effectTable(rows, withLow) {
  if (!rows || !rows.length) return '';
  let body = rows.map((m) => `<tr><th scope="row">${esc(monthLabel(m.month))}</th><td>${esc(rub(m.freeBefore))}</td><td>${esc(rub(m.freeAfter))}</td></tr>`).join('');
  if (withLow && rows.every((m) => m.minBefore != null && m.minAfter != null)) {
    const lo = (k) => Math.min(...rows.map((m) => m[k]));
    body += `<tr class="low"><th scope="row">${te('scn.credit.table.low')}</th><td>${esc(rub(lo('minBefore')))}</td><td>${esc(rub(lo('minAfter')))}</td></tr>`;
  }
  return `<table class="mtab"><thead><tr><th scope="col">${te('scn.credit.table.month')}</th><th scope="col">${te('scn.credit.table.before')}</th><th scope="col">${te('scn.credit.table.after')}</th></tr></thead><tbody>${body}</tbody></table>`;
}
function planTable(pays) {
  return `<table class="mtab"><thead><tr><th scope="col">${te('scn.terms.col_date')}</th><th scope="col">${te('scn.terms.col_amount')}</th></tr></thead><tbody>${(pays || []).map((p) => `<tr><th scope="row">${esc(fdate(p.date))}</th><td>${esc(rub(p.amount))}</td></tr>`).join('')}</tbody></table>`;
}
/** «17 декабря — 50 000 ₽ из отпускных»: план возврата карты по прогнозу — в строке карты. */
const cardPlanText = (B, v) => v.plan.payments.map((p) => t('scn.card.plan_item', { date: fdate(p.date), amount: num(p.amount), payout_gen: payoutGenOn(B, p.date) })).join(', ');
/** «Следующие 2 месяца свободных денег будет меньше…»; если месяц один — «В декабре…». */
function cardNextText(v) {
  const paid = v.monthly.filter((m) => m.payment > 0);
  return v.nextMonths.n === 1 && paid.length ? te('scn.card.next_one', { month_prep: monOf(paid[0].month).prep, per_month: num(v.nextMonths.perMonth) }) : te('scenario.card.next', { n: v.nextMonths.n, per_month: num(v.nextMonths.perMonth) });
}
/** Из какой выплаты платёж плана возврата карты: выплата банка в этот день по ряду прогноза расчёта. */
function payoutGenOn(B, date) {
  const d = ((B.inp && B.inp.days) || []).find((x) => x.date === date);
  const e = d && (d.events || []).find((x) => x.src === 'salary' || x.src === 'advance' || x.src === 'vacation_pay');
  return payw(e ? e.src : '').gen;
}
/**
 * Одна кредитная строка (6.5): порядок строк обязательный — ПСК раньше ставки, предупреждения дословно, кнопка — к условиям.
 * В строке — только то, что нужно для сравнения: цена, план возврата и обязательные фразы; таблица по месяцам, «обычно
 * остаётся», минимальный платёж и правила льготного периода — в листе «Условия продукта», куда ведёт кнопка строки.
 */
function creditRowHtml(B, v) {
  let h = `<div class="vrow credit" id="bCredit" tabindex="-1">${chipNa('offers.chip.credit')}`;
  if (v.id === 'credit_card') {
    h += `<h4>${te('scn.card.title', { amount: num(v.amount) })}</h4>${pskLine(v.pskRange)}${rateDiff(v)}`;
    const cost = !v.plan.withinGrace ? te('scenario.card.interest', { date: fdate(v.interest.date), overpay: num(v.interest.overpay) })
      : v.serviceFee > 0 ? te('scenario.card.nointerest', { amount: num(v.amount), grace_end: fdate(v.graceEnd), fee: num(v.serviceFee) })
        : te('scenario.card.free', { amount: num(v.amount), grace_end: fdate(v.graceEnd) });
    // две строки цены одним абзацем: сколько стоит по плану и сколько — если не вернуть в льготный период
    const late = v.late ? ` ${te('scenario.card.late', { grace_end: fdate(v.graceEnd), overpay: num(v.late.overpay) })} ${te('scn.card.late_month', { interest: num(v.late.perMonth) })}` : '';
    h += `<p class="vd">${cost}${late}</p>`;
    h += `<p class="vd">${te('scn.card.plan', { plan: cardPlanText(B, v) })}</p>`;
    // условие, при котором льготный период кончается раньше, уточняет строку цены — оно остаётся рядом с ней
    if (v.graceBreak) h += `<p class="vd">${te('scenario.card.grace_break', { condition: v.graceBreak })}</p>`;
    h += creditLegalRow({ hours: v.wait.hours });
    h += `<div class="acts"><button class="btn sec full" type="button" data-act="scn-terms" data-v="credit_card" data-fk="b-card">${te('scn.card.btn')}</button></div>`;
  } else {
    h += `<h4>${te('scn.inst.title', { amount: num(v.amount) })}</h4>${pskLine(v.pskRange)}${rateDiff(v)}`;
    // сроки списком, ничего не выбрано заранее; непрошедшие — приглушены и не выбираются (6.5)
    const okOpts = v.options.filter((o) => o.ok);
    const focusM = okOpts.some((o) => o.months === B.term) ? B.term : okOpts.length ? okOpts[0].months : null;
    h += `<div class="iterms" role="radiogroup" aria-label="${esc(t('scn.inst.choose'))}">${v.options.map((o) => `<button type="button" role="radio" class="${o.ok ? '' : 'off'}" aria-checked="${B.term === o.months}" tabindex="${o.months === focusM ? 0 : -1}" data-act="buy-term" data-months="${o.months}" data-fk="b-term|${o.months}"${o.ok ? '' : ' aria-disabled="true"'}><span>${te('scenario.inst.terms', { months: o.months, monthly: num(o.monthly), overpay: num(o.overpay) })}</span>${o.ok ? '' : `<small>${te('scn.inst.term_off')}</small>`}</button>`).join('')}</div>`;
    const o = okOpts.find((x) => x.months === B.term);
    if (o) h += `<p class="vd">${te('scenario.inst.next', { n: o.nextMonths.n, monthly: num(o.monthly) })}</p>`;
    h += creditLegalRow();
    h += o ? `<div class="acts"><button class="btn sec full" type="button" data-act="scn-terms" data-v="installment" data-fk="b-inst">${te('scn.inst.btn', { months: o.months })}</button></div>` : `<p class="vd">${te('scn.inst.choose')}</p>`;
  }
  return `${h}</div>`;
}
/** Строка «… здесь не показываем: {reason}. Это не решение банка по кредиту» — первая причина по порядку (9.5). */
function noneLine(hid, both) {
  const n = hid.none;
  const product = t(both ? 'scn.credit.product.both' : n.product === 'installment' ? 'scn.credit.product.inst' : 'scn.credit.product.card');
  const p = n.params || {};
  const reason = n.reasonLine ? t(n.reasonLine, { threshold: p.threshold != null ? num(p.threshold) : '', n: p.n != null ? p.n : '' }) : '';
  return t('scenario.credit.none', { product, reason });
}
function creditFootHtml(B, credit, other) {
  const sc = B.sc;
  if (sc.credit.hint) return consentHint('buy');
  if (credit && other) return `<div><button class="lnk" type="button" data-act="buy-compare" data-fk="b-compare">${te(other.id === 'installment' ? 'scn.credit.compare_inst' : 'scn.credit.compare_card')}</button></div>`;
  if (credit) {
    const hid = sc.hidden.find((x) => x.id !== credit.id && x.none);
    return hid ? `<p class="mline">${esc(noneLine(hid))}</p>` : '';
  }
  const list = sc.hidden.filter((x) => x.none);
  if (!list.length) return '';
  // у каждого продукта — своя причина: «Кредит на покупку: …», «Кредитная карта: …»
  const line = (x) => {
    const p = x.none.params || {};
    const reason = x.none.reasonLine ? t(x.none.reasonLine, { threshold: p.threshold != null ? num(p.threshold) : '', n: p.n != null ? p.n : '' }) : '';
    return t(x.none.product === 'installment' ? 'scn.credit.refuse.inst' : 'scn.credit.refuse.card', { reason });
  };
  return `<div class="refuse">${list.map((x) => `<p class="mline">${esc(line(x))}</p>`).join('')}<p class="mline">${te('scn.credit.refuse.note')}</p></div>`;
}
function buyResultHtml(B) {
  const sc = B.sc;
  const free = sc.variants.filter((v) => !CREDIT_IDS.includes(v.id));
  const own = free.find((v) => v.id === 'own' || v.id === 'move');
  const credit = sc.variants.find((v) => v.id === B.credit) || null;
  const other = sc.variants.find((v) => CREDIT_IDS.includes(v.id) && v.id !== B.credit) || null;
  let h = `<div class="buy-sum"><p>${String(B.what || '').trim() ? te('scn.buy.summary', { what: '{{buy_what}}', amount: num(sc.amount), date: fdate(sc.date) }).replace('{{buy_what}}', '<span data-buy-what></span>') : te('scn.buy.summary_plain', { amount: num(sc.amount), date: fdate(sc.date) })}</p><button class="lnk" type="button" data-act="buy-edit" data-fk="b-edit">${te('scn.buy.edit')}</button></div>`;
  const ans = own.id === 'own' ? ['scn.buy.sum_own', 'good', {}] : own.beyond ? ['scn.buy.sum_beyond', 'bad', {}] : ['scn.buy.sum_move', 'warn', { date: fdate(own.date) }];
  h += `<p class="ans" id="bAns" tabindex="-1"><i class="adot ${ans[1]}" aria-hidden="true"></i><span>${te(ans[0], ans[2])}</span></p>`;
  // «обычно остаётся» — одной строкой под ответом; в кредитной строке этого числа нет, оно — в листе условий (6.4, п. 3)
  h += `<p class="sub">${sc.typicalFree != null ? te('scn.buy.typical', { typical: num(sc.typicalFree) }) : te('scn.buy.typical_none')}</p>`;
  // своих денег в пределах прогноза не хватает: это факт под итогом, а не вариант с кнопкой
  if (own.id === 'move' && own.beyond) h += `<p class="mline">${te('scenario.move.beyond', { wish_date: fdate(sc.date), low_date: fdate(own.atTarget.date), low: sgn(own.atTarget.balance), until: fdate(own.until || buyLastDay(B)) })}</p>`;
  // «Пока не решать» — только если выше есть вариант с кнопкой; иначе — крестик и «Сохранить как план»
  const acted = free.some((v) => v.id === 'own' || v.id === 'save' || (v.id === 'move' && !v.beyond)) || !!credit;
  const rows = free.filter((v) => v.id !== 'keep' || acted).map((v) => buyRowHtml(B, v)).join('');
  h += `<div class="vgroup" role="group" aria-label="${esc(t('scn.aria.variants'))}">${rows}${credit ? creditRowHtml(B, credit) : ''}</div>`;
  h += creditFootHtml(B, credit, other);
  // в календаре есть выписка, а согласия «Учитывать выписки и мои планы» нет: кредит под покупку посчитан только по
  // данным банка — пометка и ссылка в «Мои данные»; с согласием расчёт по вашим данным предварительный
  if (credit && sc.credit.bankOnly) h += `<div class="row-link bank-note"><p class="vd sm" style="margin:0">${te('scn.buy.offers.credit_bank')}</p><button class="lnk" type="button" data-act="mydata" data-fk="bank-only|buy|purchase">${te('offer.limit.bank_only_link')}</button></div>`;
  else if (credit && sc.credit.preliminary) h += `<p class="mline">${te('offer.prelim')}</p>`;
  // план покупки на дату — событие «{название} · ваш план» в календаре; у «своих денег» эта кнопка уже есть.
  // Стоит после строк кредита: пометки к кредиту остаются рядом с ним
  if (own.id !== 'own') h += `<div class="acts"><button class="btn sec full" type="button" data-act="buy-add" data-v="plan" data-fk="b-plan-save">${te('scn.plan.btn')}</button></div>`;
  h += `<p class="mline">${te('scenario.note.calc')}</p>`;
  h += `<div class="links"><button class="lnk" type="button" data-act="scn-calc" data-v="purchase" data-fk="b-calc">${te('scn.calc.link')}</button><button class="lnk" type="button" data-act="scn-why" data-v="purchase" aria-expanded="${B.why}" aria-controls="scnWhyBuy" data-fk="b-why">${te('scenario.why.title')}</button></div>`;
  h += `<p class="why" id="scnWhyBuy"${B.why ? '' : ' hidden'}>${esc(whyScenario(sc))}</p>`;
  return h;
}
/** Выбор закрывает экран: прогноз и вывод блока 1 пересчитаны; в «Мои выписки» план — на устройстве (fc.plan). */
function buyLeave(reason, msg) {
  changed(reason);
  persist();
  popSheet('decided');
  render({ keepScroll: true });
  if (SHEETS.length) refreshSheet();
  toast(msg);
}
/** «Добавить покупку в календарь», «Запланировать на…»: покупка — событие клиента; хранится только в памяти (§3). */
function buyAdd(kind) {
  const B = BUY;
  const v = B && B.sc && (kind === 'plan' ? { date: B.sc.date } : B.sc.variants.find((x) => x.id === kind));
  if (!v || !v.date) return;
  const title = String(B.what || '').trim().slice(0, 40);
  setS(withPurchase(S, { id: `buy${Date.now().toString(36)}`, date: v.date, amount: B.sc.amount, plan: true, ...(title ? { title } : {}) }));
  scnAct(B.sc, { action: 'choose', variant: kind === 'plan' ? 'keep' : kind });
  if (kind === 'plan') { B.decided = true; buyLeave('scenario_purchase', t('toast.plan.saved', { date: fdate(v.date) })); return; }
  B.decided = true;
  buyLeave('scenario_purchase', t('scn.toast.added', { date: fdate(v.date), amount: num(B.sc.amount) }));
}
/** «Сохранить план»: взносы — плановые события в дни выплат; перевод — кнопкой в листе дня, автопереводов нет (СЦ-4). */
function buyPlan() {
  const B = BUY;
  const v = B && B.sc && B.sc.variants.find((x) => x.id === 'save');
  if (!v) return;
  setS(withSavePlan(S, { id: `plan${Date.now().toString(36)}`, date: v.date, amount: B.sc.amount, per: v.perPayout, dates: [...v.dates], product: !!v.product, interest: v.interest || 0 }));
  scnAct(B.sc, { action: 'save_plan' });
  B.decided = true;
  buyLeave('scenario_plan', t('scn.toast.plan', { per: num(v.perPayout), n: v.payouts }));
}
function buyKeep() {
  const B = BUY;
  if (!B || !B.sc) return;
  scnAct(B.sc, { action: 'keep' });
  B.decided = true;
  popSheet('decided');
  toast(t('scn.toast.kept'));
}
/** «Сравнить с…»: второй кредитный вариант меняет содержимое той же строки — второй строки не появляется (3.1). */
function buyCompare() {
  const B = BUY;
  const other = B && B.sc && B.sc.variants.find((x) => CREDIT_IDS.includes(x.id) && x.id !== B.credit);
  if (!other) return;
  B.credit = other.id;
  B.term = null;
  scnTrack([scenarioEvent('scenario_compare', B.sc, { variant: other.id })]);
  refreshSheet();
  requestAnimationFrame(() => { const el = $('bCredit'); if (el) { el.scrollIntoView({ block: 'nearest' }); el.focus({ preventScroll: true }); } });
}
function buyTerm(months) {
  const B = BUY;
  const v = B && B.sc && B.credit === 'installment' ? B.sc.variants.find((x) => x.id === 'installment') : null;
  if (!v || !v.options.some((o) => o.months === months && o.ok)) return;
  B.term = months;
  scnAct(B.sc, { action: 'choose', variant: 'installment' });
  refreshSheet();
}

// --- лист «Условия продукта» (9): в демо — вместо страницы продукта банка; это не заявка и не подписание ---
function termsSheet(variant, opener) {
  const fromBuy = !!(BUY && BUY.sc && sheetOpen('buy'));
  const sc = fromBuy ? BUY.sc : PD;
  const v = sc && sc.variants.find((x) => x.id === variant);
  if (!v || !v.product || (variant === 'installment' && !(BUY && BUY.term))) return;
  const amount = !fromBuy && variant === 'save' ? UI.scnAmount : v.amount;
  scnAct(sc, { action: 'link', variant, amount });
  // на пилоте — страница продукта в приложении банка: уходят только код продукта и сумма (СЦ-31)
  UI.lastLink = productLink(sc, variant, amount);
  openSheet('scn-terms', () => termsHtml(sc, v, amount), opener, { full: fromBuy });
  if (!fromBuy) { recomputeScenario(); render({ keepScroll: true }); }
}
function termsHtml(sc, v, amount) {
  const B = BUY;
  const foot = (note) => `<p class="dnote">${te('scn.terms.go_demo')}</p><div class="sacts"><button class="btn sec" type="button" data-act="sheet-close" data-fk="t-back">${te('scn.terms.back')}</button></div>${note ? `<p class="dnote">${esc(note)}</p>` : ''}`;
  if (v.id === 'credit_card') {
    const card = (B && B.inp && B.inp.products && B.inp.products.card) || {};
    let h = `${sheetHead(te('scn.terms.title.card'))}<p class="sub">${te('scn.terms.for', { amount: num(amount) })}</p>`;
    h += `<div class="plate">${pskLine(v.pskRange, 'p', 'tl-b')}${rateDiff(v, 'tl-b')}<p>${te('scn.terms.psk_rub', { overpay: num(v.pskRub) })}</p>${v.serviceFee > 0 ? `<p>${te('scn.terms.fee', { fee: num(v.serviceFee) })}</p>` : ''}</div>`;
    h += `<p class="tl">${te('scn.terms.grace', { days: v.graceDays })}</p>`;
    if (v.graceOn === 'purchases') h += `<p class="tl">${te('scenario.card.grace_on')}</p>`;
    if (v.graceBreak) h += `<p class="tl">${te('scenario.card.grace_break', { condition: v.graceBreak })}</p>`;
    h += `<p class="tl">${te('scenario.card.min', { min_pay: num(v.minPayment) })}</p>`;
    if (v.late) h += `<p class="tl">${te('scenario.card.late', { grace_end: fdate(v.graceEnd), overpay: num(v.late.overpay) })} ${te('scn.card.late_month', { interest: num(v.late.perMonth) })}</p>`;
    // свободные деньги по месяцам: «обычно остаётся», насколько меньше в месяцы возврата и таблица (6.5)
    h += `<h3 class="sect">${te('scn.terms.plan')}</h3>${planTable(v.plan.payments)}<h3 class="sect">${te('scn.terms.effect')}</h3>`;
    if (v.typicalFree != null) h += `<p class="tl">${te('scenario.card.typical', { typical: num(v.typicalFree) })}</p>`;
    h += `<p class="tl">${cardNextText(v)}</p>${effectTable(v.monthly, true)}`;
    h += creditLegal({ hours: v.wait.hours }, 'tl');
    return h + foot(v.conditional ? t('scn.terms.demo_note', { days: v.graceDays, pct: Math.round((Number(card.minPaymentPct) || 0.05) * 100) }) : '');
  }
  if (v.id === 'installment') {
    const o = v.options.find((x) => x.months === (B && B.term)) || v.options.find((x) => x.ok);
    let h = `${sheetHead(te('scn.terms.title.inst'))}<p class="sub">${te('scn.terms.for_term', { amount: num(amount), months: o.months })}</p>`;
    h += `<div class="plate">${pskLine(o.pskRange, 'p', 'tl-b')}${rateDiff({ pskRange: o.pskRange, rateApr: v.rateApr }, 'tl-b')}<p>${te('scn.terms.psk_rub', { overpay: num(o.pskRub) })}</p><p>${te('scenario.inst.terms', { months: o.months, monthly: num(o.monthly), overpay: num(o.overpay) })}</p></div>`;
    h += `<p class="tl">${te('scn.terms.schedule', { first_date: fdate(o.firstDate), last_date: fdate(o.lastDate) })}</p>`;
    h += `<h3 class="sect">${te('scn.terms.effect')}</h3>`;
    if (sc.typicalFree != null) h += `<p class="tl">${te('scenario.card.typical', { typical: num(sc.typicalFree) })}</p>`;
    h += `${effectTable(o.freeByMonth.filter((m) => m.payment > 0), false)}`;
    h += creditLegal({}, 'tl');
    return h + foot(v.conditional || o.pskConditional ? t('scn.terms.demo_note_rate') : '');
  }
  // накопительный счёт: ставка до НДФЛ, правило начисления, снятие, доход в месяц на выбранную сумму
  const sav = sc.type === 'payday' ? sc.interest || {} : (B && B.inp && B.inp.savings) || {};
  const rate = Number(sav.rate) || 0;
  const perMonth = depositInterest(amount, asOf(), addDays(asOf(), 30), { rate, accrual: sav.accrual || 'daily' });
  let h = `${sheetHead(te('scn.terms.title.save'))}<p class="sub">${te('scn.terms.for', { amount: num(amount) })}</p>`;
  h += `<div class="plate"><p class="tl-b">${te('scn.terms.save.rate', { rate: pctOf(rate) })}</p>${saveTermsLines((v.lines || []).filter((k) => k !== 'scenario.save.rate'), rate, '')}</div>`;
  h += `<p class="tl">${te('scn.terms.save.income', { amount: num(amount), interest: num(perMonth) })}</p>`;
  return h + foot(v.product && v.product.conditional ? t('scn.terms.demo_note_rate') : '');
}

// --- «Мои данные»: блок «Сценарии» и раздел «Демо»; переключатель «Показать клиента с запасом» (11.6) ---
const whatifSwitch = (where) => `<button class="switch" type="button" role="switch" aria-checked="${UI.reserve}" data-act="whatif" data-fk="whatif-${where}"><span class="st">${te('scn.demo.whatif')}<small>${te('scn.demo.whatif_text', { amount: num(RESERVE_BALANCE), base: num(ctx.balance) })}</small></span><span class="knob" aria-hidden="true"></span></button>`;
function scnToggle() {
  const st = scenarioStatus(G, asOf()).find((x) => x.type === 'payday');
  const off = !!(st && st.off);
  scnAct(null, { action: off ? 'opt_in' : 'opt_out', where: 'data', scenario: 'payday', date: asOf() });
  recomputeScenario();
  render({ keepScroll: true });
  refreshSheet();
  toast(t(off ? 'scn.toast.on' : 'toast.scenario.optout'));
}
function scnResume() {
  scnAct(null, { action: 'resume', scenario: 'payday', date: asOf() });
  recomputeScenario();
  render({ keepScroll: true });
  refreshSheet();
  toast(t('scn.toast.on'));
}
/** «Удалить планы покупок»: планы «Копить к дате», покупки в календаре и взносы, переведённые по планам. */
function plansDelete() {
  setS({ ...S, savePlans: [], purchases: [], transfers: (S.transfers || []).filter((x) => !x.planId) });
  changed('scenario_plan');
  persist();
  render({ keepScroll: true });
  refreshSheet();
  toast(t('scn.toast.plans_deleted'));
}
/**
 * «Показать клиента с запасом» (только демо): остаток карты в памяти страницы — 120 000 ₽ вместо данных демо.
 * Другой клиент — его решения в сценариях и принятые варианты заново; отказы подряд, пауза и «Не показывать» остаются.
 * Файл данных не меняется, события переключателя в журнал не пишутся.
 */
function setReserve(on) {
  if (MODE !== 'api' || UI.loading || on === UI.reserve) return;
  UI.reserve = on;
  const b = MS.api;
  const settings = { ...(b.settings || {}) };
  delete settings.balance;
  MS.api = { ...b, ctx: { ...b.ctx, balance: on ? RESERVE_BALANCE : ctx.balance }, settings, products: [], status: {}, creditPause: null, transfers: [], purchases: [], savePlans: [] };
  S = MS.api;
  G = scenarioGuard({ ...scenarioGuardStore(G), decided: [] });
  scnLogged.clear();
  Object.assign(UI, { pin: null, scnKey: null, scnAmount: null, terms: {} });
  newScreen();
  recompute();
  if (BUY && BUY.sc) buyRefresh();
  render({ keepScroll: true });
  if (SHEETS.length) refreshSheet();
}

// ---------------------------------------------------------------------
// «Траты» (4.5): итог, категории, регулярные операции
// ---------------------------------------------------------------------
function regRow(r, hidden) {
  const nm = r.source === 'bank' ? (r.kind === 'advance' || r.kind === 'salary' ? payw(r.kind).cap : nameOf(r.id).name) : r.title || '';
  const bits = [];
  if (r.day) bits.push(t('cat.regular.day', { d: r.day }));
  if (r.source === 'bank' && r.period === 'semi') bits.push(t('month.list.note.semi_planned').split(' · ')[0]);
  if (!hidden) bits.push(t(r.status === 'found' ? 'cat.regular.found' : 'cat.regular.confirmed'));
  const chip = r.source === 'statement' ? ` <span class="chip na">${te('cat.regular.src_statement', { mask: r.mask || '' })}</span>` : '';
  // кнопок в строке нет: нажатие на строку открывает лист платежа — там «Не учитывать в прогнозе» или «Учитывать»
  return `<button class="rrow" type="button" data-act="rec-open" data-src="${r.source}" data-id="${esc(r.id)}" data-fk="rec|${esc(r.id)}" aria-label="${esc(`${nm}, ${srub(r.amount)}. ${bits.join(', ')}`)}"><span class="t">${esc(nm)}${chip}<small>${esc(bits.join(' · '))}</small></span><span class="a${r.amount > 0 ? ' pos' : ''}">${srub(r.amount)}</span>${ICON.chev}</button>`;
}
/** Лист регулярного платежа: сумма, дни, источник; «Не учитывать в прогнозе» — вторичная кнопка, не красная. */
function recSheet(id, source, opener) {
  openSheet('rec', () => {
    const r = regRowOf(id, source);
    if (!r) return sheetHead('');
    const nm = regName(r).name;
    const hidden = regularView(S).hidden.some((x) => x.id === id && x.source === source);
    const canHide = r.kind !== 'advance' && r.kind !== 'salary';
    const rows = [[t('cat.rec.sheet.amount'), srub(r.amount)]];
    if (r.day) rows.push([t('cat.rec.sheet.days'), t('cat.regular.day', { d: r.day })]);
    rows.push([t('cat.rec.sheet.source'), r.source === 'statement' ? t('cat.regular.src_statement', { mask: r.mask || '' }) : t('cat.rec.sheet.source_bank')]);
    rows.push([t('cat.rec.sheet.status'), t(hidden ? 'cat.rec.sheet.hidden' : r.status === 'found' ? 'cat.regular.found' : 'cat.regular.confirmed')]);
    let h = `${sheetHead(esc(nm))}<dl class="kv">${rows.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl>`;
    if (hidden) h += `<p class="sub">${te('cat.rec.sheet.hidden_text')}</p><div class="sacts col"><button class="btn sec" type="button" data-act="rec-restore" data-src="${r.source}" data-id="${esc(r.id)}">${te('cat.rec.sheet.restore')}</button></div>`;
    else if (canHide) h += `<p class="sub">${te('cat.rec.sheet.hide_text')}</p><div class="sacts col"><button class="btn sec" type="button" data-act="rec-ask-hide" data-src="${r.source}" data-id="${esc(r.id)}">${te('cat.rec.sheet.hide')}</button></div>`;
    else h += `<p class="sub">${te('cat.rec.sheet.payout_text')}</p>`;
    return h;
  }, opener, { data: { id, source } });
}
/** Подтверждённый платёж или платёж от 5 000 ₽ — «Не учитывать» только после подтверждения. */
function recAskHide(id, source, opener) {
  const r = regRowOf(id, source);
  if (!r) return;
  if (r.status !== 'confirmed' && Math.abs(r.amount) < RULES.paymentChar) { recurringToggle(id, source, true); return; }
  openSheet('confirm', () => `${sheetHead(te('cat.rec.confirm.title', { name: regName(r).name, amount: num(r.amount) }))}<p>${te('cat.rec.confirm.text')}</p>
<div class="sacts col"><button class="btn sec" type="button" data-act="rec-hide" data-src="${r.source}" data-id="${esc(r.id)}">${te('cat.rec.confirm.ok')}</button><button class="btn sec" type="button" data-act="sheet-close" data-autofocus>${te('cat.rec.confirm.keep')}</button></div>`, opener, { data: { what: 'rec', id } });
}
function regularHtml() {
  const rv = regularView(S);
  const found = foundList(S);
  let html = `<section class="card glass reg" id="b-reg"><h3>${te('cat.regular.title')}</h3>`;
  if (!rv.incomes.length && !rv.payments.length && !rv.hidden.length) return `${html}<p class="sub">${te('cat.regular.empty')}</p></section>`;
  if (rv.incomes.length) html += `<h4>${te('cat.regular.in')}</h4>${rv.incomes.map((r) => regRow(r, false)).join('')}`;
  if (rv.payments.length) html += `<h4>${te('cat.regular.out')}</h4>${rv.payments.map((r) => regRow(r, false)).join('')}`;
  if (found.length) html += `<button class="found-row" type="button" data-act="found" data-from="spend" data-fk="found-spend"><i class="dot sg" aria-hidden="true"></i><span>${te('cal.found_row', { n: found.length })}</span><span class="go" aria-hidden="true">${te('cal.found_btn')}</span></button>`;
  if (rv.hidden.length) {
    html += `<button class="hint-row" type="button" data-act="reg-toggle" aria-expanded="${UI.regOpen}" data-fk="reg-toggle"><span>${te('cat.regular.hidden', { n: rv.hidden.length })}</span><span>${te('cat.regular.show')}</span></button>`;
    if (UI.regOpen) html += rv.hidden.map((r) => regRow(r, true)).join('');
  }
  return `${html}</section>`;
}
function spendHtml() {
  const mk = UI.month;
  if (isStatements() && !(S.accounts || []).length) {
    return `<section class="card glass empty-hero"><p>${te('cat.empty_statements')}</p><div class="acts"><button class="btn pri full" type="button" data-act="import-open" data-entry="empty" data-fk="spend-add">${impBtn('cat.empty_statements_btn')}</button></div></section>`;
  }
  const v = spendView(S, mk);
  if (v.future) return `<section class="card glass"><p>${te('cat.future', { month: monOf(mk).name })}</p></section>${regularHtml()}`;
  const top = v.current ? spendPeriodHtml() + sortCardHtml() : '';
  if (v.current && UI.spendPeriod === 'week') return top + spendWeekHtml() + regularHtml();
  const label = v.current ? t('cat.total.label_cur', { d: +asOf().slice(8, 10), month_gen: monOf(mk).gen }) : t('cat.total.label', { month_prep: monOf(mk).prep });
  let html = `${top}<section class="card glass spend-top"><div class="lbl">${esc(label)}</div><div class="big">${rub(v.total)}</div><p class="cmp">${esc(compareText(v, 'spend'))}</p>`;
  if (v.refunds > 0) html += `<p class="sub" style="margin-top:4px">${te('cat.refunds', { refunds: num(v.refunds) })}</p>`;
  html += '</section>';
  if (!v.cats.length) html += `<section class="card glass"><p>${te('cat.empty', { month_prep: monOf(mk).prep })}</p></section>`;
  else {
    // подпись к значкам «−30 %» — к какому периоду изменение; без значков подписи нет
    const cap = v.cats.some((c) => c.deltaPct != null) ? `<p class="sub dcap">${esc(deltaCaption(v))}</p>` : '';
    html += `<section class="card glass" id="b-cats-all"><h3>${te('cat.list.title')}</h3>${cap}${barHtml(v.cats)}${v.cats.map((c) => catRowHtml(c, 'spend', true, v)).join('')}`;
    if (v.otherDefault > 0) html += `<button class="hint-row" type="button" data-act="cat" data-cat="default" data-from="spend" data-fk="cat-default"><span>${te('cat.other_hint', { n: v.otherDefault })}</span>${ICON.chev}</button>`;
    html += `<p class="sub" style="margin-top:8px">${te('cat.source')}</p></section>`;
  }
  if (v.current) html += tagsHtml(periodOps('month'));
  return html + regularHtml();
}

// ---------------------------------------------------------------------
// «Предложения» (4.4): группы по событиям, статусы на строке, без фильтров
// ---------------------------------------------------------------------
function offerTitle(o) {
  const tm = termsOf(o);
  switch (o.type) {
    case 'limit': return t('offer.limit.feed.title', { limit: num(o.limit), payday: fdate(o.payday) });
    case 'move': return t('offer.move.feed.title', { name_acc: recName(o.recurringId).acc, new_date: fdate(o.to) });
    case 'cut': return cutTitle(o, 'offer.cut.feed.title');
    case 'installment': return t('offer.inst.feed.title', { amount: num(o.amount), months: tm.months, monthly: num(tm.monthly) });
    case 'savings': return saveSmall(o) ? t('month.big.save.title_small', { per: num(o.per) }) : t('offer.save.feed.title', { name_acc: nameOf(o.billId).acc, per: num(o.per) });
    case 'bill_move': return splitTitle(o);
    case 'savings_reduce': return t('month.savings_gap.reduce.title', { per_safe: num(o.per_safe) });
    case 'savings_cancel': return t('month.savings_gap.cancel.title');
    case 'insurance': return t('offer.insurance.feed.title', { trip_days: o.tripDays });
    case 'travel_cashback': return t('offer.travel.feed.title', { pct: o.pct });
    case 'fx': return t('offer.fx.feed.title');
    case 'income_savings': return t('offer.income_save.feed.title', { amount: num(o.amount) });
    case 'busy_cashback': return t('offer.busy.feed.title', { pct: o.pct, weekday_dat_pl: wdList(o.weekdays) });
    default: return '';
  }
}
function feedText(o) {
  const tm = termsOf(o);
  const pw = payw(o.payout);
  switch (o.type) {
    case 'limit': return [o.partial ? limitPartial(o, 'feed') : t('offer.limit.feed.text', { payout_gen: pw.gen }), t('offer.limit.feed.cost', { cost: num(o.cost), days: o.days, rate: pctOf(o.rate) })];
    case 'move': return [t('offer.move.feed.text'), t('offer.move.feed.cost')];
    case 'cut': return [t('offer.cut.feed.text', cutP(o)), t('offer.cut.feed.cost')];
    case 'installment': return [t('offer.inst.feed.text', { amount: num(o.amount), date: fdate(o.date), first_date: fdate(tm.first_date) }), t('offer.inst.feed.cost', { overpay: num(tm.overpay), rate: pctOf(o.rate) })];
    // сколько накопится — взносы и доход, то же число, что на главном экране
    case 'savings': return [`${o.partial ? t('month.big.save.partial', { date: fdate(o.date), saved: num(o.saved), amount: num(o.amount) }) : t('offer.save.feed.text', { n: o.n, date: fdate(o.date), amount: num(o.saved != null ? o.saved : o.per * o.n + o.interest) })} ${saveEffect(o)}`.trim(), t('offer.save.feed.cost', { interest: num(o.interest), save_rate: pctOf(o.rate) })];
    case 'bill_move': return [o.partial ? `${t('offer.split.feed.text')} ${t('month.big.split.partial', { deficit: num(o.minAfter) })}` : t('offer.split.feed.text'), t('offer.split.feed.cost')];
    case 'savings_reduce': return [reduceText(o), t('common.free')];
    case 'savings_cancel': return [t('month.savings_gap.cancel.text'), t('common.free')];
    case 'insurance': return [t('offer.insurance.feed.text', { vac_from: fdate(o.vacFrom), vac_to: fdate(o.vacTo) }), t('offer.insurance.feed.cost', { price: num(o.price) })];
    case 'travel_cashback': return [t('offer.travel.feed.text', { travel_month_prep: monOf(o.travelMonth).prep, cashback: num(o.cashback) }), t('offer.travel.feed.cost', { pct: o.pct })];
    case 'fx': return [t('offer.fx.feed.text'), t('offer.fx.feed.cost')];
    case 'income_savings': return [t('offer.income_save.feed.text', { next_payday: o.nextPayday ? fdate(o.nextPayday) : '' }), t('offer.income_save.feed.cost', { interest: num(o.interest), save_rate: pctOf(S.ctx.saveAccount.rate) })];
    case 'busy_cashback': return [t('offer.busy.feed.text', { median: num(o.median), cashback: num(o.cashback) }), t('offer.busy.feed.cost', { pct: o.pct })];
    default: return ['', ''];
  }
}
function acceptLabel(o) {
  const tm = termsOf(o);
  switch (o.type) {
    case 'limit': return t('offer.limit.accept', { limit: num(o.limit) });
    case 'move': return t('offer.move.btn', { new_date: fdate(o.to) });
    case 'cut': return t('offer.cut.btn', { cap: num(o.cap) });
    case 'installment': return t('offer.inst.accept', { amount: num(o.amount), months: tm.months });
    case 'savings': return t('offer.save.accept', { per: num(o.per) });
    case 'bill_move': return splitBtn(o);
    case 'savings_reduce': return t('month.savings_gap.reduce.btn', { per_safe: num(o.per_safe) });
    case 'savings_cancel': return t('month.savings_gap.cancel.btn');
    case 'insurance': return t('offer.insurance.accept', { price: num(o.price) });
    case 'travel_cashback': return t('offer.travel.accept', { pct: o.pct });
    case 'fx': return t('offer.fx.accept', { remind_date: fdate(o.remindDate) });
    case 'income_savings': return t('offer.income_save.accept', { amount: num(o.amount) });
    case 'busy_cashback': return t('offer.busy.accept', { pct: o.pct });
    default: return '';
  }
}
const isAdvice = (o) => o.kind === 'advice';
/** «До {выплаты} {даты} не хватит {deficit} ₽» у крупного платежа; если выплаты в горизонте нет — без хвоста про выплату. */
function bigShort(key, n) {
  const p = { payout_gen: payw(n.payout).gen, next_payday: n.payday ? fdate(n.payday) : '', deficit: num(n.deficit) };
  return n.payday ? t(key, p) : t(key, p, (s) => s.replace(/ до \{payout_gen\} \{next_payday\}/, ''));
}
function groupHead(g) {
  const n = g.need;
  if (g.trigger === 'income') return [t('offers.group.income', { vac_date: fdate(g.date), income: num(g.income.amount) }), t('offers.group.income.ctx', { vac_from: fdate(g.income.from), vac_to: fdate(g.income.to) })];
  if (g.trigger === 'busy_day') return [t('offers.group.busy', { weekday_dat_pl_cap: cap1(wdList(g.weekdays)) }), t('offers.group.busy.ctx')];
  const p0 = g.offers[0] || {};
  if (g.trigger === 'big_payment') {
    const b = n ? n.bill : { id: p0.billId, date: g.date, amount: p0.amount };
    const ctxTxt = !n ? '' : n.deficit > 0 ? bigShort('offers.group.big.ctx_short', n) : t('offers.group.big.ctx_ok');
    return [t('offers.group.big', { date: fdate(b.date), name_lc: nameOf(b.id).lc, amount: num(b.amount) }), ctxTxt];
  }
  if (n && n.cause === 'savings') return [t('offers.group.savings_gap', { gap_date: fdate(n.date) }), ''];
  const head = t('offers.group.gap', { gap_date: fdate(g.date) });
  if (!n) return [head, ''];
  // группа «по данным банка» (DP-12): лимит без согласия «Учитывать выписки» — как без выписки, даже если с выпиской
  // денег хватает; нехватку видит прогноз только по данным банка — так и подписано
  if (n.bankOnly) return [head, t('offers.group.gap.bank_ctx', { min: sgn(n.min.balance), min_date: fdate(n.min.date), payout: payw(n.payout).nom, payday: fdate(n.payday) })];
  const ctxTxt = n.payday
    ? t('offers.group.gap.ctx', { min: sgn(n.min.balance), min_date: fdate(n.min.date), payout: payw(n.payout).nom, payday: fdate(n.payday) })
    : `${t('offers.group.gap.ctx', { min: sgn(n.min.balance), min_date: fdate(n.min.date) }, (s) => s.replace(/, \{payout\} придёт \{payday\}/, ''))} ${noPaydayText()}`;
  return [head, ctxTxt];
}
function itemHtml(o, cls, screen = 'offers') {
  const st = o.status;
  if (st === 'hidden') {
    const title = offerTitle(o);
    return `<div class="hid-row"><p class="sub">${te('offers.hidden_row', { title: lcFirst(title) })}</p>${btn('sec', 'offer-restore', o, te('offers.item.restore'))}</div>`;
  }
  // копилка, которая не успевает к платежу, — строка без кнопки, как на главном экране
  if (saveTiny(o)) return saveTinyLine(o);
  const [text, cost] = feedText(o);
  const free = o.kind !== 'credit' && o.kind !== 'partner';
  if (st === 'accepted') {
    const chip = `<span class="chip ok">${te(isAdvice(o) ? 'offers.status.applied' : 'offers.status.connected')}</span>`;
    return `<div class="vrow done"><div class="tags">${chipHtml(o)}${chip}</div><h4>${esc(offerTitle(o))}</h4><p class="vd">${esc(text)}</p><div class="acts">${btn('sec', 'offer-cancel', o, te('offers.item.cancel'))}</div></div>`;
  }
  queueShown(o, screen);
  const sc = ` data-screen="${screen}"`;
  const credit = o.kind === 'credit';
  // рядом с кредитом — «Пока не решать», а не «Не сейчас» (дизайн сценариев, Р-17)
  const acts = isAdvice(o)
    ? btn(cls, 'offer-apply', o, esc(acceptLabel(o)), sc)
    : btn(credit || o.kind === 'partner' ? 'sec' : cls, 'offer-open', o, esc(acceptLabel(o)), sc) + (free ? '' : btn('sec', 'offer-decline', o, te(credit ? DECLINE[o.type] : 'common.not_now'), sc));
  // кредит: ПСК раньше ставки, срок получения денег по лимиту, решение после заявки и предупреждения (Р-14)
  const costHtml = credit
    ? `${creditPrice(o)}${creditLegalRow(o.type === 'limit' ? { hours: waitHours(o.limit), note: o, where: 'row' } : {})}`
    // «Бесплатно» уже сказано чипом над названием: одной и той же строки второй раз не ставим
    : free && String(cost).trim() === t('common.free') ? '' : `<p class="vd ${free ? 'free' : 'cost'}">${esc(cost)}</p>`;
  return `<div class="vrow${credit ? ' credit' : ''}"><div class="tags">${chipHtml(o)}</div><h4>${esc(offerTitle(o))}</h4><p class="vd">${esc(text)}</p>${costHtml}<div class="acts${free ? '' : ' pair'}">${acts}</div></div>`;
}
/** Почему «Отложить из отпускных» не предлагается: по прогнозу до следующей выплаты (C-10). */
function incomeSaveNone(g) {
  const m = g.incomeMin;
  if (!m) return '';
  // «уйдёт в минус — до 3 000 ₽»: после слова «минус» сумма без второго знака «−» ({deficit}); «опустится до» — остаток со знаком ({min})
  const p = { min: sgn(m.balance), deficit: num(m.balance), min_date: fdate(m.date), payout_gen: payw(g.nextPayout).gen, next_payday: g.nextPayday ? fdate(g.nextPayday) : '' };
  const key = m.balance < 0 ? 'offer.income_save.none' : 'offer.income_save.none_low';
  return g.nextPayday ? t(key, p) : t(key, { ...p, payout_gen: '', next_payday: fdate(S.ctx.horizonEnd) }, (s) => s.replace('{payout_gen} ', ''));
}
function offersHtml() {
  let top = `<div class="offers-top"><p>${te('offers.sub')}</p><button class="lnk" type="button" data-act="rule" data-fk="rule">${te('offers.rule_link')}</button></div>`;
  if (isStatements()) return `${top}<section class="card glass"><p>${te('offers.empty.statements')}</p></section>`;
  const allowed = bankOffersAllowed(S);
  if (S.offersConsent === false) top += `<section class="card glass"><p>${te('consent.offers.off_hint')}</p><button class="lnk" type="button" data-act="mydata" data-fk="off-data">${te('month.need.offers_link')}</button></section>`;
  let feed = '';
  PRI_USED = false;
  TEASER_USED = false;
  const dead = [];
  let calc = false;
  for (const g of O.groups) {
    const items = freeFirst(g.offers.filter((o) => allowed || o.status === 'accepted' || (o.kind !== 'credit' && o.kind !== 'partner')));
    // разрыв без вариантов — не отдельный раздел-тупик, а одна общая строка внизу вкладки
    if (!items.length) { if (g.need && g.need.noFree) dead.push(g.need); continue; }
    const [head, ctxTxt] = groupHead(g);
    const pri = priOf(items);
    const teaser = g.need ? offersTeaser(g.need, 'offers') : '';
    feed += `<section class="card glass group" id="${gid(g.id)}" data-group="${esc(g.id)}" data-trigger="${g.trigger}" tabindex="-1"><h3>${esc(head)}</h3>${ctxTxt ? `<p class="ctx">${esc(ctxTxt)}</p>` : ''}`;
    const own = g.need ? ownEnoughLow(g.need) : null;
    if (own) feed += ownEnoughRow(own);
    feed += items.map((o) => itemHtml(o, o === pri ? 'pri' : 'sec')).join('');
    if (teaser) feed += teaser;
    if (items.some((o) => o.kind === 'credit' && o.status === 'new')) calc = true;
    if (g.trigger === 'income' && g.noIncomeSave) feed += `<p class="mline">${esc(incomeSaveNone(g))}</p>`;
    const why = items.find((o) => o.status === 'new');
    if (why) feed += whyLink(g.need && g.need.cause === 'savings' ? { ...why, whyKey: 'savings_gap' } : why, 'offers');
    feed += '</section>';
  }
  if (dead.length) feed += `<p class="mline" id="offersDead">${esc(deadEndsText(dead))}</p>`;
  // «это расчёт, а не совет» — один раз, внизу вкладки, если в ней есть кредит
  if (calc) feed += `<p class="mline">${te('scenario.note.calc')}</p>`;
  if (!feed) feed = `<section class="card glass"><p>${te(S.offersConsent === false && O.groups.length ? 'offers.empty.off' : 'offers.empty.all')}</p></section>`;
  return top + feed;
}
/** «20–24 декабря возможен минус до 14 137 ₽. Бесплатных вариантов пока нет…» — все тупики одной строкой; после «минус» — сумма без знака. */
function deadEndsText(needs) {
  const from = needs.reduce((m, n) => (n.start < m ? n.start : m), needs[0].start);
  const to = needs.reduce((m, n) => (n.end > m ? n.end : m), needs[0].end);
  const low = needs.reduce((m, n) => Math.min(m, n.min.balance), 0);
  const range = monthKey(from) === monthKey(to) ? `${+from.slice(8, 10)}–${fdate(to)}` : `${fdate(from)}${NB}— ${fdate(to)}`;
  return t('offers.dead_ends', { range, deficit: num(low) });
}

// ---------------------------------------------------------------------
// «Счета» (4.6): чьи данные, наш банк, другие банки, главная кнопка
// ---------------------------------------------------------------------
function modeSegHtml(where) {
  const b = (v, key) => `<button type="button" data-act="mode" data-v="${v}" aria-pressed="${(v === 'statements') === isStatements()}" data-fk="mode|${where}|${v}">${te(key)}</button>`;
  return `<div class="mode-seg" role="group" aria-label="${esc(t('aria.mode'))}">${b('api', 'mode.demo')}${b('statements', 'mode.statements')}</div>`;
}
const modeHint = () => (isStatements() ? t('mode.statements_hint', { today: fullDate(TODAY) }) : t('mode.demo_hint', { as_of_full: fullDate(ctx.asOf) }));
function accountRows() {
  const accs = [...(S.accounts || [])].sort((a, b) => (a.periodTo < b.periodTo ? 1 : -1));
  // «Мои выписки»: клиент добавляет выписку своего банка — «других банков» здесь сбивает с толку
  if (!accs.length) return `<p class="sub">${te(isStatements() ? 'acc.other.empty_statements' : 'acc.other.empty')}</p>`;
  const fc = O.fc;
  return accs.map((a) => {
    const name = a.mask ? t('acc.other.row', { mask: a.mask }) : t('acc.other.row_nomask');
    const bal = a.closing != null ? `<small>${te('acc.other.balance', { balance: sgn(a.closing) })}</small>` : '';
    const now = (fc.accounts || []).find((x) => x.id === a.id);
    // вторая сумма подписана: конец выписки — факт, «сейчас» — досчитано по прогнозу
    const est = now && now.balance != null && now.estimated ? `<small>${te('acc.other.now', { balance: sgn(now.balance) })}</small>` : '';
    const amt = now && now.balance != null && !now.estimated && a.closing == null ? `<span class="a">${rub(now.balance)}</span>` : '';
    // «Запросить свежую» — только у устаревшей выписки (то же правило, что в блоке 1): у свежей под строкой не два
    // похожих действия подряд с главной кнопкой «Запросить выписку», а одно «Удалить»
    const upd = isStale(a) ? `<button class="lnk" type="button" data-act="import-open" data-entry="update" data-fk="upd|${esc(a.id)}">${te('acc.other.update')}</button>` : '';
    return `<div class="arow"><span class="t">${esc(name)}<small>${te('acc.other.period', { from: fdate(a.periodFrom), until: fdate(a.periodTo), ops: a.ops })}</small>${bal}${est}</span>${amt}</div>
<div class="acc-acts">${upd}<button class="lnk" type="button" data-act="delete-one" data-id="${esc(a.id)}" data-fk="del|${esc(a.id)}" style="color:var(--bad)">${te('acc.other.delete')}</button></div>`;
  }).join('');
}
function accountsHtml() {
  // первым — «Наш банк», за ним — другие банки и вход в импорт; переключатель режима — в «О приложении» и на панели ПК
  let html = `<section class="card glass" style="padding:4px 16px"><button class="line-btn" type="button" data-act="settings" data-fk="acc-wallet" aria-label="${esc(t('wallet.entry_label', { sum: num(walletTotal()) }))}">${te('wallet.entry', { sum: num(walletTotal()) })}${ICON.chev}</button></section>`;
  if (!isStatements()) {
    // остатки с учётом переводов на накопительный счёт из сценариев (docs/ux/scenarios.md, 4.7)
    html += `<section class="card glass"><h3>${te('acc.bank.title')}</h3>
<div class="arow"><span class="t">${te('acc.bank.card')}</span><span class="a">${te('acc.bank.balance', { balance: sgn(cardBalance(S)) })}</span></div>
<div class="arow"><span class="t">${te('acc.bank.savings')}<small>${te('acc.bank.rate', { save_rate: pctOf(ctx.saveAccount.rate) })}</small></span><span class="a">${te('acc.bank.balance', { balance: sgn(savingsBalance(S)) })}</span></div>
<p class="src"><i aria-hidden="true"></i>${te('acc.bank.source', { as_of: fdate(ctx.asOf), time: BANK_TIME }, (x) => (BANK_TIME ? x : x.replace(/, \{time\}/, '')))}</p></section>`;
  }
  html += `<section class="card glass"><h3>${te(isStatements() ? 'acc.other.title_statements' : 'acc.other.title')}</h3>${accountRows()}</section>`;
  // «Запросить выписку» и подпись по платформе: на Android откроется приложение банка, на ПК — выбор файла (вход «Запросить выписку» — mvp-v3-spec, Д-19)
  html += `<div class="add-block"><button class="btn pri full" type="button" data-act="import-open" data-entry="accounts" data-fk="acc-add">${impBtn(isStatements() ? 'acc.add_statements' : 'acc.add')}</button><p class="sub">${te(NATIVE ? 'acc.add_hint' : 'acc.add_hint_pc')}</p></div>`;
  html += `<section class="card glass" style="margin-top:12px;padding:4px 16px"><button class="line-btn" type="button" data-act="add-open" data-from="accounts" data-fk="acc-manual">${te('acc.manual')}${ICON.chev}</button><button class="line-btn" type="button" data-act="mydata" data-fk="acc-data">${te('acc.data')}${ICON.chev}</button></section>`;
  return html;
}

// ---------------------------------------------------------------------
// Листы снизу: стек (категория → операция, «Мои данные» → подтверждение). Esc, «Назад» на Android и нажатие
// на фон закрывают верхний лист; фокус возвращается на кнопку, которая его открыла.
// ---------------------------------------------------------------------
const SHEETS = [];
const sheetTop = () => SHEETS[SHEETS.length - 1] || null;
const sheetOpen = (kind) => SHEETS.some((s) => s.kind === kind);
function sheetHead(titleHtml, closeLabel) {
  return `<div class="sh-head"><h2 id="shTitle" tabindex="-1">${titleHtml}</h2><button class="x" type="button" data-act="sheet-close" aria-label="${esc(closeLabel || t('aria.sheet_close'))}">${ICON.x}</button></div>`;
}
/** Открыть лист поверх экрана (или поверх другого листа). render() — разметка листа, вызывается при каждой перерисовке. */
function openSheet(kind, render, opener, opts = {}) {
  const entry = { kind, render, opener: opener || document.activeElement, full: !!opts.full, onClose: opts.onClose || null, onBack: opts.onBack || null, data: opts.data || null };
  SHEETS.push(entry);
  paintSheet({ focus: true });
  return entry;
}
function paintSheet({ focus = false, keepScroll = false } = {}) {
  const top = sheetTop();
  if (!top) return;
  const sheet = $('sheet'), wrap = $('wrap');
  const sc = keepScroll ? sheet.scrollTop : 0;
  const act = document.activeElement;
  const fk = keepScroll && act && sheet.contains(act) && act.dataset ? act.dataset.fk : null;
  sheet.innerHTML = `<div class="grab" aria-hidden="true"></div>${top.render()}`;
  if (top.kind === 'buy') buyFillText(sheet);
  if (top.kind === 'settings') walletFillText(sheet);
  sheet.scrollTop = sc;
  wrap.classList.toggle('full', top.full);
  wrap.inert = false;
  wrap.classList.add('open');
  for (const id of ['hdr', 'whatif', 'scroll', 'tabbar']) $(id).inert = true;
  navSync();
  if (fk) {
    const el = sheet.querySelector(`[data-fk="${CSS.escape(fk)}"]`);
    if (el) { el.focus({ preventScroll: true }); return; }
  }
  if (focus || (keepScroll && !sheet.contains(document.activeElement))) {
    const f = sheet.querySelector('[data-autofocus]') || sheet.querySelector('h2');
    if (f) f.focus({ preventScroll: true });
  }
}
/** Перерисовать верхний лист на месте (прокрутка и фокус сохраняются). */
const refreshSheet = () => { if (SHEETS.length) paintSheet({ keepScroll: true }); };
function hideSheetLayer() {
  const wrap = $('wrap');
  wrap.classList.remove('open', 'full');
  wrap.inert = true;
  for (const id of ['hdr', 'whatif', 'scroll', 'tabbar']) $(id).inert = false;
  setTimeout(() => { if (!SHEETS.length) $('sheet').innerHTML = ''; }, 300);
  navSync();
}
// История: лист и экран, кроме «Календаря», — шаг «назад» (app/src/nav.js); NAV создаётся при старте
let NAV = null;
// уход с месяца «сегодня» — тоже шаг истории: «Назад» после «›» возвращает к нему, а не закрывает приложение.
// Первый уход добавляет запись, следующие смены месяца её не множат (глубина та же)
const monthAway = () => !UI.loading && UI.month !== curMonth();
const navDepth = () => SHEETS.length + (UI.view !== 'month' && !UI.loading ? 1 : 0) + (monthAway() ? 1 : 0);
function navSync() { if (NAV) NAV.sync(); }
/** Вернуть фокус: на ту же кнопку, а если её перерисовали — на кнопку с тем же data-fk; иначе — на заголовок листа или экрана. */
function restoreFocus(target) {
  let el = target;
  if (el && !document.contains(el) && el.dataset && el.dataset.fk) el = document.querySelector(`[data-fk="${CSS.escape(el.dataset.fk)}"]`);
  if (el && document.contains(el) && el.focus && !el.closest('[inert]')) { el.focus({ preventScroll: true }); return; }
  const f = SHEETS.length ? $('sheet').querySelector('h2') : $('scroll');
  if (f) f.focus({ preventScroll: true });
}
/** Закрыть верхний лист; под ним снова виден предыдущий. */
function popSheet(reason = 'close') {
  const top = SHEETS.pop();
  if (!top) return;
  if (top.onClose) top.onClose(reason);
  if (SHEETS.length) paintSheet();
  else hideSheetLayer();
  restoreFocus(top.opener);
}
/** Закрыть все листы (переход на другой экран). */
function closeSheets(reason = 'close') {
  if (!SHEETS.length) return;
  const first = SHEETS[0];
  while (SHEETS.length) { const s = SHEETS.pop(); if (s.onClose) s.onClose(reason); }
  hideSheetLayer();
  restoreFocus(first.opener);
}
/** Esc и «Назад»: лист может сам обработать шаг назад (импорт), иначе закрывается. */
function sheetBack() {
  const top = sheetTop();
  if (!top) return false;
  if (top.onBack && top.onBack()) return true;
  popSheet('back');
  return true;
}

// ---------------------------------------------------------------------
// «Почему я это вижу» и лист оффера (4.3)
// ---------------------------------------------------------------------
function whyText(o) {
  const pw = payw(o.payout);
  const inc = o.income ? { vac_date: fdate(o.date), income: num(o.income), vac_from: fdate(o.vacFrom), vac_to: fdate(o.vacTo) } : {};
  if (o.whyKey === 'savings_gap' || o.type === 'savings_reduce' || o.type === 'savings_cancel') {
    const sav = S.products.find((p) => p.id === o.savingsId);
    return t('why.savings_gap', { per: num(sav ? sav.per : 0), gap_date: fdate(o.date) });
  }
  switch (o.type) {
    case 'limit': {
      const base = t(o.partialWhy === 'savings' ? 'why.limit_save' : 'why.limit', { gap_date: fdate(o.groupDate || o.date), payout: pw.nom, payday: fdate(o.payday) });
      // прогноз учитывает выписку (согласие «Учитывать выписки и мои планы»): лимит посчитан по всем данным, расчёт предварительный
      const acc = o.importOn ? (S.accounts || []).find((a) => a.mask) || (S.accounts || [])[0] : null;
      return acc ? `${base} ${t('why.import_on', { mask: acc.mask || '' })}` : base;
    }
    case 'move': return t('why.move', { name: recName(o.recurringId).name });
    case 'cut': return t('why.cut', cutP(o));
    case 'installment': return t(o.short ? 'why.inst' : 'why.inst_ok', { amount: num(o.amount), date: fdate(o.date) });
    case 'savings': return t('why.save', { date: fdate(o.date), n: o.n });
    case 'bill_move': return t('why.split', splitP(o));
    case 'insurance': return t('why.insurance', { ...inc, travel_month_prep: S.ctx.travel ? monOf(S.ctx.travel.month).prep : '' });
    case 'travel_cashback': return t('why.travel', { ...inc, travel_month_prep: monOf(o.travelMonth).prep, travel_spent: num(o.travelSpent) });
    case 'fx': return t('why.fx', inc);
    case 'income_savings': return t('why.income_save', { ...inc, next_payday: o.nextPayday ? fdate(o.nextPayday) : '' });
    case 'busy_cashback': return t('why.busy', { weekday_dat_pl_cap: cap1(wdList(o.weekdays)), median: num(o.median), pct_more: o.pctMore });
    default: return '';
  }
}
function miniChart(before, after, from, to) {
  const pick = (fc) => fc.days.filter((d) => d.date >= from && d.date <= to);
  const a = pick(before), b = pick(after);
  if (a.length < 2) return '';
  const W = 330, H = 70;
  const all = [...a, ...b].map((d) => d.balance);
  const lo = Math.min(0, ...all), hi = Math.max(...all, 1);
  const x = (i) => 3 + (i / (a.length - 1)) * (W - 6);
  const y = (v) => 5 + ((hi - v) / (hi - lo || 1)) * (H - 10);
  const path = (list) => list.map((d, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)} ${y(d.balance).toFixed(1)}`).join(' ');
  const zero = lo < 0 ? `<line x1="0" x2="${W}" y1="${y(0).toFixed(1)}" y2="${y(0).toFixed(1)}" stroke="rgba(255,154,168,.7)" stroke-dasharray="4 4"/>` : '';
  return `<svg class="mini" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-hidden="true">${zero}<path d="${path(a)}" fill="none" stroke="rgba(188,201,239,.75)" stroke-width="2" stroke-dasharray="5 4" vector-effect="non-scaling-stroke"/><path d="${path(b)}" fill="none" stroke="#7FE3FF" stroke-width="2.5" vector-effect="non-scaling-stroke"/></svg>`;
}
function sheetParts(o) {
  const tm = termsOf(o);
  const pw = payw(o.payout);
  const c = S.ctx;
  const inc = o.income ? { vac_date: fdate(o.date), income: num(o.income), vac_from: fdate(o.vacFrom), vac_to: fdate(o.vacTo) } : {};
  // лимит группы «по данным банка» (DP-12): «было» и «станет» — по тому же прогнозу только данных банка, что и сам лимит
  const base = o.bankGap ? bankOnly(S) : S;
  const before = o.bankGap ? forecast(base) : O.fc;
  const after = forecast(acceptOffer(base, o, { months: tm.months }));
  const P = { event: '', title: '', gives: '', effect: '', cost: '', note: '', range: null };
  if (o.type === 'limit') {
    const m = minBetween(after, o.date, addDays(o.payday, -1));
    // лимит по данным банка в календаре с выпиской: дата листа — дата раздела (нехватки календаря), а не нехватки банка
    const gk = o.partial ? LIMIT_PARTIAL.sheet[partialKind(o)] : 'offer.limit.sheet.gives';
    Object.assign(P, {
      event: t('offer.limit.sheet.event', { gap_date: fdate(o.groupDate || o.date) }), title: t('offer.limit.sheet.title', { limit: num(o.limit), payday: fdate(o.payday) }),
      gives: t(gk, { days: o.days, payout_gen: pw.gen, payday: fdate(o.payday), limit: num(o.limit), deficit: num(o.deficit), min_after: sgn(o.minAfter) }),
      effect: t('sheet.effect', { min_after: sgn(m ? m.balance : 0), min_before: sgn(o.minBefore) }),
      cost: t('offer.limit.sheet.cost', { cost: num(o.cost) }), note: t('offer.limit.sheet.cost_note', { days: o.days, limit: num(o.limit), rate: pctOf(o.rate) }),
      range: [addDays(o.date, -10), addDays(o.payday, 5)],
    });
  } else if (o.type === 'installment') {
    Object.assign(P, {
      event: t('offer.inst.sheet.event', { date: fdate(o.date), name_lc: nameOf(o.billId).lc, amount: num(o.amount) }), title: t('offer.inst.sheet.title', { amount: num(o.amount) }),
      gives: t('offer.inst.sheet.gives', { amount: num(o.amount), date: fdate(o.date), monthly: num(tm.monthly), first_date: fdate(tm.first_date), last_date: fdate(tm.last_date) }),
      effect: t('offer.inst.sheet.effect', { date: fdate(o.date), min_after: sgn(balanceOn(after, o.date)), min_before: sgn(balanceOn(O.fc, o.date)) }),
      cost: t('offer.inst.sheet.cost', { overpay: num(tm.overpay) }), note: t('offer.inst.sheet.cost_note', { total: num(tm.total), months: tm.months, rate: pctOf(o.rate) }),
      range: [addDays(o.date, -12), addDays(o.date, 12)],
    });
  } else if (o.type === 'savings') {
    Object.assign(P, {
      event: t('offer.save.sheet.event', { date: fdate(o.date), name_lc: nameOf(o.billId).lc, amount: num(o.amount) }), title: t('offer.save.sheet.title', { per: num(o.per) }),
      gives: o.partial
        ? t('offer.save.sheet.gives_partial', { per: num(o.per), date: fdate(o.date), saved: num(o.saved), amount: num(o.amount), rest: num(Math.max(0, o.amount - o.saved)) })
        : t('offer.save.sheet.gives', { per: num(o.per), date: fdate(o.date) }),
      how: t('offer.save.sheet.how', { per: num(o.per) }),
      effect: saveEffect(o),
      cost: t('offer.save.sheet.cost'), note: t('offer.save.sheet.cost_note', { interest: num(o.interest), save_rate: pctOf(o.rate), date: fdate(o.date) }),
      range: [addDays(c.asOf, 1), addDays(o.date, 8)],
    });
  } else if (o.type === 'insurance') {
    Object.assign(P, {
      event: t('offer.insurance.sheet.event', inc), title: t('offer.insurance.sheet.title'), gives: t('offer.insurance.sheet.gives', inc),
      effect: t('offer.insurance.sheet.effect', { ...inc, min_after: sgn(balanceOn(after, o.date)), min_before: sgn(balanceOn(O.fc, o.date)) }),
      cost: t('offer.insurance.sheet.cost', { price: num(o.price) }), note: t('offer.insurance.sheet.cost_note', { trip_days: o.tripDays }),
    });
  } else if (o.type === 'travel_cashback') {
    Object.assign(P, {
      event: t('offer.travel.sheet.event', inc), title: t('offer.travel.sheet.title', { pct: o.pct }),
      gives: t('offer.travel.sheet.gives', { travel_month_prep: monOf(o.travelMonth).prep, travel_spent: num(o.travelSpent), cashback: num(o.cashback) }),
      effect: t('sheet.effect_same'), cost: t('offer.travel.sheet.cost'), note: t('offer.travel.sheet.cost_note'),
    });
  } else if (o.type === 'fx') {
    Object.assign(P, {
      event: t('offer.fx.sheet.event', inc), title: t('offer.fx.sheet.title'), gives: t('offer.fx.sheet.gives', { remind_date: fdate(o.remindDate) }),
      effect: t('sheet.effect_same'), cost: t('offer.fx.sheet.cost'), note: t('offer.fx.sheet.cost_note'),
    });
  } else if (o.type === 'income_savings') {
    Object.assign(P, {
      event: t('offer.income_save.sheet.event', inc), title: t('offer.income_save.sheet.title', { amount: num(o.amount) }),
      gives: t('offer.income_save.sheet.gives', { ...inc, amount: num(o.amount) }), effect: '',
      cost: t('offer.income_save.sheet.cost'), note: t('offer.income_save.sheet.cost_note', { interest: num(o.interest), save_rate: pctOf(c.saveAccount.rate) }),
      range: [addDays(o.date, -5), addDays(o.date, 12)],
    });
  } else if (o.type === 'busy_cashback') {
    const wdTxt = wdList(o.weekdays);
    Object.assign(P, {
      event: t('offer.busy.sheet.event', { weekday_dat_pl_cap: cap1(wdTxt) }), title: t('offer.busy.sheet.title', { pct: o.pct }),
      gives: t('offer.busy.sheet.gives', { weekday_dat_pl_cap: cap1(wdTxt), cashback: num(o.cashback) }),
      effect: t('sheet.effect_same'), cost: t('offer.busy.sheet.cost'), note: t('offer.busy.sheet.cost_note'),
    });
  }
  P.chart = P.range ? miniChart(before, after, P.range[0] < O.fc.from ? O.fc.from : P.range[0], P.range[1] > O.fc.to ? O.fc.to : P.range[1]) : '';
  return P;
}
const DECLINE = { limit: 'offer.limit.decline', installment: 'offer.inst.decline', savings: 'offer.save.decline', insurance: 'offer.insurance.decline', travel_cashback: 'offer.travel.decline', fx: 'offer.fx.decline', income_savings: 'offer.income_save.decline', busy_cashback: 'offer.busy.decline' };
function offerSheetHtml(o, screen) {
  const P = sheetParts(o);
  let html = `<p class="ev">${esc(P.event)}</p>${sheetHead(esc(P.title))}`;
  html += `<div class="lbl" style="margin-top:8px">${te('sheet.gives.label')}</div><p class="gives">${esc(P.gives)}</p>`;
  if (P.how) html += `<p class="sub">${esc(P.how)}</p>`;
  if (P.effect) html += `<p class="eff${o.type === 'savings' && o.effect && !o.effect.ok ? ' bad' : ''}">${esc(P.effect)}</p>`;
  html += P.chart;
  if (o.type === 'installment') {
    const cur = termsOf(o).months;
    html += `<div class="lbl" style="margin-top:12px" id="termLbl">${te('offer.inst.sheet.term_label')}</div><div class="terms" role="radiogroup" aria-labelledby="termLbl">${o.options.map((m) => `<button type="button" role="radio" aria-checked="${m === cur}" tabindex="${m === cur ? 0 : -1}" data-act="term" data-id="${esc(o.id)}" data-months="${m}" data-fk="term|${m}" aria-label="${esc(t('aria.term', { months: m }))}">${te('offer.inst.sheet.term_option', { months: m })}</button>`).join('')}</div>`;
  }
  const free = o.kind !== 'credit';
  // у кредита ПСК — раньше ставки (она в пояснении к стоимости) и шрифтом не мельче; дальше — срок, решение, предупреждения
  const psk = free ? '' : pskLine([pctNum(o.rate), pctNum(o.rate)], 'p', 'psk');
  html += `<div class="plate"><div class="lbl">${te('sheet.cost.label')}</div><div class="val${free ? ' pos' : ''}">${esc(P.cost)}</div>${psk}<p>${esc(P.note)}</p></div>`;
  // лимит без согласия «Учитывать выписки» при выписке в календаре — та же подпись, что под строкой лимита (9.6)
  if (o.type === 'limit') html += bankOnlyNote(o, 'sheet');
  if (!free) html += `<div class="legal-b">${creditLegal(o.type === 'limit' ? { hours: waitHours(o.limit) } : {}, 'tl')}</div>`;
  if ((o.type === 'savings' || o.type === 'income_savings') && S.ctx.saveAccount && S.ctx.saveAccount.rate > 0) html += savingsLegalHtml();
  if (o.kind === 'credit') {
    // «Без кредита» — бесплатные варианты той же потребности, посчитанные по тому же прогнозу (4.3)
    const g = O.groups.find((x) => x.id === o.group);
    const alts = g ? g.offers.filter((x) => x.status === 'new' && (x.kind === 'advice' || x.kind === 'savings') && !saveTiny(x)) : [];
    html += `<div class="alt"><div class="lbl">${te('sheet.alt.label')}</div>`;
    if (alts.length) {
      html += alts.map((a) => {
        const label = a.type === 'move' ? t('month.gap.move.title', { name_acc: recName(a.recurringId).acc, new_date: fdate(a.to) }) : a.type === 'cut' ? t('offer.cut.btn', { cap: num(a.cap) }) : a.type === 'savings' ? t('month.big.save.btn', { per: num(a.per) }) : offerTitle(a);
        return `<button class="btn sec" type="button" data-act="${a.kind === 'advice' ? 'offer-apply' : 'offer-open'}" data-id="${esc(a.id)}" data-screen="${screen}" data-fk="alt|${esc(a.id)}">${esc(label)}</button>`;
      }).join('');
    } else if (g && g.offers.some((x) => x.status !== 'new' && (x.kind === 'advice' || x.kind === 'savings'))) html += `<p class="sub">${te('sheet.alt.elsewhere')}</p>`;
    else html += `<p class="sub">${esc(noFreeText(g && g.need))}</p>`;
    html += '</div>';
  }
  html += `<div class="sacts"><button class="btn pri" type="button" data-act="sheet-accept" data-id="${esc(o.id)}" data-screen="${screen}">${esc(acceptLabel(o))}</button><button class="btn sec" type="button" data-act="offer-decline" data-id="${esc(o.id)}" data-screen="${screen}">${te(DECLINE[o.type] || 'common.not_now')}</button></div>`;
  html += `<div style="margin-top:6px">${whyLink(o, 'sheet')}</div><p class="dnote">${te('sheet.demo_note')}</p>`;
  return html;
}
function offerSheet(o, screen, opener) {
  // кредит и предложения партнёров — только демо-клиенту с согласием (4.3, 5.2)
  if ((o.kind === 'credit' || o.kind === 'partner') && !bankOffersAllowed(S)) return;
  track('offer_open', { offer_id: o.id, kind: o.kind, screen });
  openSheet('offer', () => {
    const cur = O.byId[o.id];
    return cur ? offerSheetHtml(cur, screen) : sheetHead('');
  }, opener, { data: { id: o.id } });
}

// ---------------------------------------------------------------------
// Согласие на персональные предложения банка (5.2, И-1): один раз, в момент нехватки или крупного платежа
// ---------------------------------------------------------------------
/**
 * Согласие на предложения банка. «Показывать предложения» записывает версию текста 2 — в нём есть сценарии (9.4):
 * клиенту с согласием версии 1 продукты банка в сценариях появятся только после нового согласия.
 */
function setOffersConsent(value, where) {
  const prev = MS.api.offersConsent;
  const prevVersion = Number(MS.api.offersConsentVersion || 1);
  const version = value ? OFFERS_CONSENT_VERSION : prevVersion;
  MS.api = { ...MS.api, offersConsent: value, offersConsentVersion: version };
  if (MODE === 'api') S = MS.api;
  CONSENT.offers = { value, version, date: ctx.asOf };
  if (prev !== value || (value && prevVersion < version)) track('consent_changed', { consent: 'offers', value, where });
  if (prev === true && value === false) track('offer_optout', { kind: 'all' });
  recompute();
  // открыт расчёт покупки — тот же расчёт заново: продукты банка в нём появились или ушли
  if (BUY && BUY.sc) buyRefresh();
}
function consentOffersSheet(where, opener) {
  if (MODE !== 'api' || sheetOpen('consent')) return;
  UI.consentAsked = true;
  track('consent_prompt_shown', { consent: 'offers', where });
  let answered = false;
  openSheet('consent', () => `${sheetHead(te('consent.offers.title'))}<p>${te('consent.offers.text')}</p><p>${te('consent.offers.scenarios')}</p>
<div class="shield"><div class="sh-t">${ICON.shield}<span>${te('consent.offers.data')}</span></div></div>
<p class="sub">${te('consent.offers.optional')}</p><p class="sub">${te('consent.offers.revoke')}</p>
<div class="sacts"><button class="btn sec" type="button" data-act="offers-consent" data-v="1" data-where="${where}">${te('consent.offers.accept')}</button><button class="btn sec" type="button" data-act="offers-consent" data-v="0" data-where="${where}">${te('consent.offers.decline')}</button></div>`, opener, {
    data: { where, answer: (v) => { answered = true; return v; } },
    // закрыть лист без ответа — это не ответ: согласие не записано, строка «Банк может предложить…» остаётся, тоста нет
    onClose: () => { if (!answered) render({ keepScroll: true }); },
  });
}
function answerOffersConsent(value, where) {
  const top = sheetTop();
  if (top && top.kind === 'consent' && top.data) top.data.answer(value);
  setOffersConsent(value, where);
  popSheet('answered');
  render({ keepScroll: true });
  if (sheetOpen('mydata')) refreshSheet();
  toast(t(value ? 'toast.consent.offers_on' : 'toast.consent.offers_off'));
}
/**
 * Согласие на предложения банка сам лист не спрашивает: там, где была бы кредитная строка, — строка
 * «Банк может предложить…» и кнопка, которая открывает тот же лист согласия. Одна на экран.
 */
let TEASER_USED = false;
function offersTeaser(n, where) {
  if (TEASER_USED || MODE !== 'api' || S.offersConsent !== null || !n) return '';
  const pre = S.ctx.preapproved || {};
  const gap = n.trigger === 'gap' && n.cause !== 'savings' && !n.noFree && n.payday && pre.credit_limit;
  const big = n.trigger === 'big_payment' && n.freeAlt && !(where === 'need' && n.ownLow) && pre.installment && n.bill && n.bill.amount <= pre.installment.max_amount;
  if (!gap && !big) return '';
  TEASER_USED = true;
  return `<div class="vrow teaser"><p class="vd">${te(gap ? 'consent.offers.teaser_gap' : 'consent.offers.teaser_big')}</p><div class="acts"><button class="btn sec" type="button" data-act="offers-ask" data-where="${where}" data-fk="offers-ask|${where}">${te('consent.offers.teaser_btn')}</button></div></div>`;
}

// ---------------------------------------------------------------------
// Лист дня (4.2)
// ---------------------------------------------------------------------
/** Потребность, в серию дней с минусом которой входит date, и где её раздел в блоке 6 (C-42). */
function shortTarget(date) {
  const n = O.needs.find((x) => x.start <= date && x.end >= date) || null;
  if (!n) return { need: null, month: null, card: null };
  const cur = curMonth(), own = monthKey(n.date) < cur ? cur : monthKey(n.date);
  for (const mk of [UI.month, own, cur]) {
    if (!mk || mk < cur) continue;
    const card = monthView(S, mk, O).cards.find((c) => c.id === n.id);
    if (card) return { need: n, month: mk, card };
  }
  return { need: n, month: null, card: null };
}
/** «Почему такая сумма ›» в листе дня аванса: расчёт по рабочим дням — под ссылкой, а не на первом плане. */
function advanceWhy(e) {
  const mk = e.month || monthKey(e.date), c = S.ctx;
  const s = settingsOf(S);
  const g = { cal: c.cal, gross: s.gross, ndfl: c.ndfl };
  const w = workingDays(mk, c.cal);
  const { m } = monthParts(mk);
  let line = t('month.advance.share', { h: w.firstHalf, wd: w.total });
  if (m > 1) {
    const prev = shiftMonth(mk, -1);
    const diff = advance(mk, g) - advance(prev, g);
    if (Math.abs(diff) >= 100) line += ` ${t(diff < 0 ? 'month.advance.less' : 'month.advance.more', { diff: num(Math.abs(diff)), prev_month_prep: monOf(prev).prep })}`;
  }
  return `<details class="why"><summary class="lnk" data-fk="day-why">${te('day.payout.why')}${ICON.chev}</summary><p>${esc(line)}</p></details>`;
}
/** Строка выплаты в листе дня: «Аванс +58 725 ₽ · 25-е — выходной, выплата сдвинута на 23-е.». */
function payoutLine(e, date) {
  const cap = PAY[e.src] ? payw(e.src).cap : evName(e) || t('day.char.income_plain');
  const line = t('day.payout.line', { payout_cap: cap, amount: num(e.amount) });
  if (!e.requested || e.requested === date) return line;
  // перенос через границу месяца — с датами: «10 января 2027 — нерабочий день, выплата сдвинута на 30 декабря»
  const shift = monthKey(e.requested) !== monthKey(date)
    ? t('day.char.payout_shift_month', { req_date: fdate(e.requested), date: fdate(date) })
    : t('day.char.payout_shift', { req: +e.requested.slice(8, 10), d: +date.slice(8, 10) });
  return `${line} · ${shift}`;
}
function spendLine(date) {
  const w = WD[weekday(date)];
  const hist = isStatements() ? statementHistory(S) : S.ctx.history;
  if (!hist) return [t('day.char.no_history')];
  const sp = spendCharacter(hist, date);
  const p = { weekday_acc: w.acc, half: half(sp.half), median: num(sp.median), pct_more: Math.round((sp.ratio - 1) * 100), pct_less: Math.round((1 - sp.ratio) * 100) };
  // в выписках дат аванса и зарплаты нет — без половины месяца
  const edit = hist.statements ? (s) => s.replace(' {half}', '') : undefined;
  const base = hist.statements ? t('day.char.base_statements', { base: num(hist.base), n: hist.days.length }) : t('day.char.base', { base: num(hist.base) });
  // редкие траты (sparse): «тихо» не подписываем — честно говорим, что покупки бывают не каждый день
  if (hist.sparse && sp.key === 'quiet') return [t(sp.median > 0 ? 'day.char.sparse' : 'day.char.sparse_none', p), base];
  return [t(sp.key === 'busy' ? 'day.char.busy' : sp.key === 'quiet' ? 'day.char.quiet' : 'day.char.normal', p, edit), base];
}
function evKind(e) {
  if (e.src === 'st_rec' && e.status === 'found') return t('day.event.statement_found', { mask: e.mask || '' });
  if (e.src === 'st_rec' || e.src === 'st_hist') return t('day.event.statement', { mask: e.mask || '' });
  if (e.src === 'recurring' && e.status === 'found') return t('day.event.found');
  if (e.src === 'manual') return t('day.event.manual');
  if (e.productId) return t('day.event.product');
  return t(e.dir === 'in' || e.amount > 0 ? 'day.event.in' : 'day.event.out');
}
function daySheetHtml(date) {
  const mk = monthKey(date);
  const events = monthEvents(S, mk, O.fc).filter(shownEvent);
  const info = dayInfo(S, date, O.fc, events);
  const key = info.char.key;
  const w = WD[weekday(date)];
  const sub = t(info.holiday ? 'day.sub.holiday' : info.off ? 'day.sub.off' : 'day.sub.work', { weekday: w.name });
  // две карточки: что за день и остаток на его конец, затем операции дня
  const lines = [];
  const tg = key === 'short' ? shortTarget(date) : null;
  if (tg) lines.push(t(tg.card ? 'day.char.short_block' : isStatements() ? 'day.char.short_plain' : 'day.char.short_offers', { balance: sgn(info.balance) }));
  // платёж от 50 000 ₽ в день выплаты — первым: так день подписан в сетке
  if (key === 'payment' && info.payment) lines.push(t('day.char.payment', { name: evName(info.payment), amount: num(-info.payment.amount) }));
  let why = '';
  const pay = info.payout;
  if (pay) {
    lines.push(payoutLine(pay, date));
    if (pay.src === 'advance' && !isStatements()) why = advanceWhy(pay);
  }
  if (key === 'off') lines.push(t(info.holiday ? 'day.char.holiday' : 'day.char.off'));
  // «Обычно в пятницу вы тратите…» — только в дни без выплат: в день аванса это не про выплату
  if (!pay) lines.push(...spendLine(date));
  const bal = info.future ? info.balance : date === asOf() ? O.fc.opening : null;
  const known = bal != null && !O.fc.noBalance;
  const balRow = `<div class="dbal"><span>${te('day.balance.label')}</span><b class="${known && bal < 0 ? 'neg' : ''}">${known ? rub(bal) : '—'}</b></div>${!known && date < asOf() ? `<p class="sub">${te('day.balance.none', { as_of: fdate(asOf()) })}</p>` : ''}`;
  let html = `${sheetHead(te('day.title', { d: +date.slice(8, 10), month_gen: mon(date).gen }))}<p class="sub">${esc(sub)}</p>`;
  html += `<section class="card glass" id="dayMain"><div class="lbl${key !== 'normal' ? ` c-${key}` : ''}">${esc(charFull(info))}</div>${lines.map((l) => `<p>${esc(l)}</p>`).join('')}${balRow}${why}</section>`;
  if (tg && tg.card) html += `<div class="acts" style="margin:0 0 12px"><button class="btn pri" type="button" data-act="show-gap" data-date="${date}" data-fk="sh-gap">${te(tg.card.variants.length ? 'day.short.btn' : 'day.short.btn_more')}</button></div>`;
  else if (tg && !isStatements()) html += `<div class="acts" style="margin:0 0 12px"><button class="btn pri" type="button" data-act="goto-offers"${tg.need ? ` data-group="${esc(tg.need.id)}"` : ''}>${te('day.short.btn_offers')}</button></div>`;
  const evs = dayEvs(info);
  const planDel = new Set(); // «Удалить план» — один раз на план в листе дня
  if (evs.length) {
    html += `<section class="card glass rows">${evs.map((e) => {
      let del = '';
      if (e.src === 'manual') del = `<button class="del" type="button" data-act="manual-delete" data-id="${esc(e.manualId)}">${te('day.delete')}</button>`;
      // решения сценариев: покупку и план клиент удаляет здесь же; взнос плана в день выплаты — перевод кнопкой (6.6, 6.7)
      else if (e.purchaseId) del = `<button class="del" type="button" data-act="purchase-delete" data-id="${esc(e.purchaseId)}" data-fk="pdel|${esc(e.purchaseId)}">${te('scn.purchase.delete')}</button>`;
      else if (e.planId && e.src !== 'save_transfer' && !planDel.has(e.planId)) {
        planDel.add(e.planId);
        del = `<button class="del" type="button" data-act="plan-delete" data-plan="${esc(e.planId)}" data-fk="pldel|${esc(e.planId)}">${te('scn.plan.delete')}</button>`;
      }
      const go = e.src === 'plan_save' && e.due && date === asOf() ? `<div class="acts"><button class="btn sec full" type="button" data-act="plan-transfer" data-plan="${esc(e.planId)}" data-date="${date}" data-fk="pltr|${esc(e.planId)}">${te('scn.plan.transfer', { per: num(e.info) })}</button></div>` : '';
      const amt = infoEv(e) ? `<div class="a mut">${rub(e.info)}</div>` : `<div class="a${e.amount > 0 ? ' pos' : ''}">${srub(e.amount)}</div>`;
      return `<div class="row"><div class="t"><div>${esc(evName(e))}</div><small>${esc(evKind(e))}</small>${del}</div>${amt}</div>${go}`;
    }).join('')}</section>`;
  } else html += `<p class="empty">${te('day.empty')}</p>`;
  if (payLinkOn(date)) html += `<div style="margin:-4px 0 12px">${payLinkHtml('sh-pay')}</div>`;
  // день «много трат»: мягкий кешбэк партнёра, без кредита — только демо-клиенту с согласием (4.2, 5.2)
  if (key === 'busy' && bankOffersAllowed(S)) {
    const busy = O.groups.find((g) => g.trigger === 'busy_day');
    const o = busy && busy.offers[0];
    if (o && o.status !== 'hidden') {
      queueShown(o, 'day');
      html += `<section class="card glass"><h3>${te('offer.busy.day.title', { pct: o.pct, weekday_dat_pl: wdList(o.weekdays) })}</h3><p>${te('offer.busy.day.text')}</p>
<div class="acts${o.status === 'accepted' ? '' : ' pair'}">${o.status === 'accepted' ? `<span class="chip ok">${te('offers.status.accepted')}</span>` : `${btn('sec', 'offer-open', o, esc(acceptLabel(o)), ' data-screen="day"')}${btn('sec', 'offer-decline', o, te('common.not_now'), ' data-screen="day"')}`}</div></section>`;
    }
  }
  // «Планирую покупку» в листе будущего дня: дата подставляется сама (дизайн сценариев, 6.1)
  const buy = date > asOf() && !O.fc.noBalance && !O.fc.thin ? `<button class="btn sec full" type="button" data-act="buy-open" data-from="day" data-date="${date}" data-fk="day-buy">${te('purchase.open')}</button>` : '';
  html += `<div class="acts col">${buy}<button class="btn sec full" type="button" data-act="add-open" data-from="day" data-day="${+date.slice(8, 10)}" data-fk="day-add">${te('day.add', { d: +date.slice(8, 10) })}</button></div>`;
  html += `<div class="links"><button class="lnk" type="button" data-act="events" data-fk="day-events">${te('cal.events_btn', { month_gen: monOf(monthKey(date)).gen })}</button><button class="lnk" type="button" data-act="legend" data-fk="day-legend">${te('cal.legend.open')}</button></div>`;
  return html;
}
function daySheet(date, opener) {
  const events = monthEvents(S, monthKey(date), O.fc).filter(shownEvent);
  track('day_open', { date, character: dayInfo(S, date, O.fc, events).char.key, surface: 'sheet' });
  openSheet('day', () => daySheetHtml(date), opener, { data: { date } });
  flushShown();
}

// ---------------------------------------------------------------------
// «Прогноз по месяцам», «Как читать календарь», «Все события месяца»
// ---------------------------------------------------------------------
function yearSheetHtml() {
  const rows = yearRows(S, O.fc);
  let html = sheetHead(te('year.sheet.title'));
  if (!isStatements()) html += `<p class="sub">${te('year.intro.text')}</p>`;
  html += '<section class="card glass rows">';
  for (const r of rows) {
    const name = `${monOf(r.month).name}${+r.month.slice(0, 4) !== YEAR ? ` ${r.month.slice(0, 4)}` : ''}`;
    let small = '';
    if (r.advance != null) {
      small = t('year.row.advance', { advance: num(r.advance), h: r.wd.firstHalf, wd: r.wd.total });
      for (const b of r.big) {
        if (b.kind === 'bill') small += ` ${t('year.row.big', { name_lc: nameOf(b.id).lc, amount: num(b.amount) })}`;
        else if (b.kind === 'vacation_pay') small += ` ${t('year.row.vacation_pay', { income: num(b.amount) })}`;
        else if (b.kind === 'vacation') small += ` ${t('year.row.vacation', { vac_from: fdate(b.date) })}`;
      }
      for (const p of r.products) {
        if (p.type === 'limit') small += ` ${t('year.row.limit', { payday: fdate(p.payday) })}`;
        if (p.type === 'installment') small += ` ${t('year.row.inst', { monthly: num(p.monthly), first_month_gen: mon(p.first_date).gen })}`;
        if (p.type === 'savings') small += ` ${t('year.row.save', { per: num(p.per) })}`;
      }
    }
    const known = r.min && !O.fc.noBalance && !O.fc.thin;
    const chip = r.past ? `<span class="chip na">${te('year.chip.history')}</span>` : known ? `<span class="chip ${r.min.balance < 0 ? 'bad' : 'ok'}">${te('year.chip.min', { min: sgn(r.min.balance) })}</span>` : '';
    const aria = r.advance != null
      ? t('aria.year_row', { month: name, advance: num(r.advance), min: known ? sgn(r.min.balance) : '' }, !known ? (s) => s.replace(/, минимум прогноза \{min\}[^.]*/, '') : undefined)
      : `${name}${known ? `: ${t('year.chip.min', { min: sgn(r.min.balance) })}` : ''}`;
    html += `<button class="row" type="button" data-act="year-month" data-month="${r.month}" data-fk="yr|${r.month}" aria-label="${esc(aria)}"><span class="t"><div>${esc(name)}</div>${small ? `<small>${esc(small)}</small>` : ''}</span>${chip}</button>`;
  }
  html += '</section>';
  if (!isStatements()) html += `<p class="dnote">${te('year.horizon')}</p>`;
  return html;
}
function yearSheet(opener) {
  if (UI.loading) return;
  newScreen();
  track('view_open', { view: 'year' });
  openSheet('year', yearSheetHtml, opener);
}
function legendSheet(opener) {
  track('legend_open');
  openSheet('legend', () => {
    const li = (box, text) => `<li>${box}<span>${text}</span></li>`;
    // в сетке — три подписи; «много трат» — оранжевая черта; минус — заливка и одна подпись на первом дне серии
    // запасная форма «—»: на узком экране подписи нет, день отмечает только точка события
    const chars = ['short', 'payout', 'payment'].map((k) => {
      const dotOnly = UI.charForm[k] === 'fallback' && !(CH[k].fallback || []).length;
      const text = dotOnly ? t('cal.legend.dot_only', { legend: CH[k].legend }) : legendOf(k);
      return li(`<span class="sw-box"><i class="dot ${k === 'payout' ? 'in' : 'out'}"${dotOnly ? '' : ' style="opacity:0"'}></i></span>`, `<b class="c-${k}">${esc(text)}</b>`);
    }).join('')
      + li('<span class="sw-box"><i class="ib"></i></span>', te('cal.legend.busy'));
    return `${sheetHead(te('cal.legend.open'))}<ul class="legend-l">
${li('<span class="sw-box"><i class="dot in"></i></span>', te('cal.legend.in'))}${li('<span class="sw-box"><i class="dot out"></i></span>', te('cal.legend.out'))}${li('<span class="sw-box"><i class="dot sg"></i></span>', te('cal.legend.found'))}
${li('<span class="sw-box minus">17</span>', te('cal.legend.minus_run'))}${li('<span class="sw-box today">11</span>', te('cal.legend.today'))}${li('<span class="sw-box past">3</span>', te('cal.legend.past_v3'))}</ul>
<h3>${te('cal.legend.chars')}</h3><p class="sub">${te('cal.legend.title')}</p><ul class="legend-l">${chars}</ul><p class="sub" style="margin-top:10px">${te('cal.legend.source')}</p>
<div class="acts"><button class="btn pri full" type="button" data-act="sheet-close">${te('common.ok')}</button></div>`;
  }, opener);
}
function eventsSheet(opener) {
  const mk = UI.month;
  openSheet('events', () => {
    const rows = monthEvents(S, mk, O.fc).filter(shownEvent).filter((e) => (e.amount !== 0 || infoEv(e)) && evName(e));
    let html = sheetHead(te('month.list.title', { month_gen: monOf(mk).gen }));
    if (!rows.length) return `${html}<p class="empty">${te('day.inline.empty')}</p>`;
    return `${html}<section class="card glass rows">${rows.map((e) => {
      const amt = infoEv(e) ? `<div class="a mut">${rub(e.info)}</div>` : `<div class="a${e.amount > 0 ? ' pos' : ''}">${srub(e.amount)}</div>`;
      const note = evNote(e);
      return `<div class="row"><div class="d"><b>${+e.date.slice(8, 10)}</b><small>${esc(WD[weekday(e.date)].short)}</small></div><div class="t"><div>${esc(evName(e))}</div>${note ? `<small>${esc(note)}</small>` : ''}</div>${amt}</div>`;
    }).join('')}</section>`;
  }, opener);
}

// ---------------------------------------------------------------------
// «Проверьте платежи» — по одному (4.5.5)
// ---------------------------------------------------------------------
function foundItem(it) {
  if (it.source === 'bank') {
    const r = S.ctx.recurring.find((x) => x.id === it.id);
    if (!r) return null;
    const last3 = r.dates.slice(-3).map(fdate);
    return {
      title: t('found.card.title', { name: nameOf(r.id).name, day: r.day, amount: num(r.amount) }), regular: r.confidence === 'regular',
      proof: t('found.proof', { count: r.count, d1: last3[0] || '', d2: last3[1] || '', d3: last3[2] || '' }), src: t('found.src.bank'),
      confidence: r.confidence, name: nameOf(r.id), day: r.day,
    };
  }
  const r = recOf(it.id);
  if (!r) return null;
  const acc = (S.accounts || []).find((a) => a.id === r.accountId);
  const dates = (r.dates || []).slice(-3).map(fdate).join(', ');
  return {
    title: t('found.card.title', { name: recTitle(r.id), day: r.dayOfMonth || +r.lastDate.slice(8, 10), amount: num(Math.abs(r.amount)) }), regular: r.confidence >= RULES.recurringOn,
    proof: t('import.report.new.proof', { count: r.occurrences || (r.dates || []).length, dates }), src: t('found.src.statement', { mask: acc && acc.mask ? acc.mask : '' }),
    confidence: Math.round(r.confidence * 100) / 100, name: recName(r.id), day: r.dayOfMonth,
  };
}
function foundSheetHtml(F) {
  let html = sheetHead(te('found.sheet.title'));
  if (F.done) return `${html}<p>${te('found.done')}</p><div class="acts"><button class="btn pri full" type="button" data-act="sheet-close" data-autofocus>${te('found.sheet.done_btn')}</button></div>`;
  const it = F.items[F.i];
  const x = foundItem(it);
  if (!x) return html;
  html += `<p class="sub">${te('found.sheet.sub')}</p><p class="step" aria-label="${esc(t('aria.found_step', { step: F.i + 1, steps: F.items.length }))}">${te('found.sheet.step', { step: F.i + 1, steps: F.items.length })}</p>`;
  html += `<section class="card glass found-card"><span class="chip ${x.regular ? 'ac' : 'wr'}">${te(x.regular ? 'found.chip.regular' : 'found.chip.likely')}</span><h3>${esc(x.title)}</h3><p>${esc(x.proof)}</p><p>${esc(x.src)}</p></section>`;
  html += `<div class="sacts"><button class="btn pri" type="button" data-act="found-confirm" data-autofocus>${te('found.confirm')}</button><button class="btn sec" type="button" data-act="found-hide">${te('found.hide')}</button></div>`;
  return html;
}
function foundSheet(from, opener) {
  const list = foundList(S);
  if (!list.length) return;
  track('found_open', { count: list.length, from });
  const F = { items: list.map((x) => ({ source: x.source, id: x.id })), i: 0, done: false, timer: 0 };
  openSheet('found', () => foundSheetHtml(F), opener, { data: F, onClose: () => clearTimeout(F.timer) });
}
function foundAnswer(confirm) {
  const top = sheetTop();
  if (!top || top.kind !== 'found') return;
  const F = top.data;
  const it = F.items[F.i];
  const x = foundItem(it);
  if (!x) return;
  setS(setRecurringStatus(S, it.source, it.id, confirm ? 'confirmed' : 'hidden'));
  if (confirm) track('recurring_confirm', { ...recEvt(it.id, it.source), confidence: x.confidence });
  else track('recurring_hide', recEvt(it.id, it.source));
  changed(confirm ? 'recurring_confirm' : 'recurring_hide');
  persist();
  render({ keepScroll: true });
  toast(confirm ? t('toast.recurring.confirm', { name_lc: x.name.lc, day: x.day || '' }) : t('toast.recurring.hide', { name: x.name.name }));
  if (F.i + 1 < F.items.length) F.i += 1;
  else {
    F.done = true;
    F.timer = setTimeout(() => { if (sheetTop() === top) popSheet('done'); }, 1000);
  }
  paintSheet({ focus: true });
}

// ---------------------------------------------------------------------
// «Как считается прогноз», «Доход и привычки», «Остаток на счёте»
// ---------------------------------------------------------------------
function howSheet(opener) {
  openSheet('how', () => {
    let html = sheetHead(te('month.forecast.how'));
    html += `<p>${esc(isStatements() ? t('month.forecast.how_statements') : t('month.forecast.how_text', { as_of: fdate(asOf()) }))}</p>`;
    for (const a of S.accounts || []) {
      html += `<p>${esc(a.closing == null && !isStatements() ? t('month.forecast.how_no_balance', { mask: a.mask || '', as_of: fdate(asOf()) }) : t('month.forecast.how_import', { mask: a.mask || '' }))}</p>`;
    }
    const whatIf = isStatements() ? '' : `<button class="btn sec full" type="button" data-act="whatif-sheet" data-fk="how-whatif">${te('whatif.btn')}</button>`;
    return `${html}<div class="acts col">${whatIf}<button class="btn sec full" type="button" data-act="settings" data-fk="how-edit">${te('month.forecast.edit')}</button></div>`;
  }, opener);
}
const parseNum = (v) => { const s = String(v).replace(/[\s  ₽]/g, '').replace(',', '.').replace('−', '-'); if (!s) return NaN; if (!/^-?\d+(\.\d+)?$/.test(s)) return NaN; const n = Number(s); return Number.isFinite(n) ? n : NaN; };
function setErr(input, errEl, msg) {
  errEl.textContent = msg;
  if (msg) input.setAttribute('aria-invalid', 'true'); else input.removeAttribute('aria-invalid');
}
/** «Средний день» без правки клиента: то же число, что в листе дня и в лимите трат (C-30). */
const defaultDaily = () => Math.round(isStatements() ? avgDaily({ ...S, settings: { ...S.settings, daily: null } }) : S.ctx.history.base);
function walletHtml() {
  const demo = !isStatements();
  const card = demo ? Math.max(0, Math.round(cardBalance(S))) : 0;
  const save = demo ? Math.max(0, Math.round(savingsBalance(S))) : 0;
  const own = WALLET.reduce((a, w) => a + w.amount, 0);
  const sum = card + save + own;
  const inSum = card + walletUseSum();
  let h = `<section class="md-sec wallet"><p class="wallet-total">${te('wallet.total', { sum: num(sum) })}</p><p class="sub" id="walletIn">${te('wallet.in_forecast', { sum: num(inSum) })}</p>`;
  if (demo) {
    // данные банка — только чтение: остатки карты и накопительного счёта, дата выгрузки
    h += `<h3>${te('acc.bank.title')}</h3><p class="src"><i aria-hidden="true"></i>${te('wallet.bank_source', { as_of: fdate(asOf()) })}</p>`;
    h += `<div class="md-row"><div><p>${te('wallet.bank_card')}</p><p class="mut">${te('wallet.bank_card_note')}</p></div><p class="amt">${num(card)}&nbsp;₽</p></div>`;
    if (save > 0 || (ctx.saveAccount && ctx.saveAccount.balance != null)) h += `<div class="md-row"><div><p>${te('wallet.bank_save')}</p><p class="mut">${te('wallet.bank_save_note')}</p></div><p class="amt">${num(save)}&nbsp;₽</p></div>`;
  }
  h += `<h3>${te('wallet.own_title')}</h3><p class="sub">${te('wallet.own_note')}</p>`;
  h += WALLET.map((w) => `<div class="md-row wrow"><div><p data-wallet-name="${esc(w.id)}"></p><p class="mut">${te(WALLET_KIND_KEY[w.kind])}</p></div><p class="amt">${num(w.amount)}&nbsp;₽</p><button class="wdel" type="button" data-act="wallet-del" data-id="${esc(w.id)}" aria-label="${esc(t('wallet.del', { kind: t(WALLET_KIND_KEY[w.kind]) }))}">${ICON.x}</button>
<button class="switch wuse" type="button" role="switch" aria-checked="${w.use}" data-act="wallet-use" data-id="${esc(w.id)}" data-fk="wuse|${esc(w.id)}"><span class="st">${te('wallet.use')}</span><span class="knob" aria-hidden="true"></span></button></div>`).join('');
  if (WALLET.length) h += `<p class="sub">${te('wallet.use_note')}</p>`;
  h += `<form id="walletForm" class="wallet-form" novalidate><div class="fld"><label for="wKind">${te('wallet.kind.label')}</label><select id="wKind">${WALLET_KINDS.map((k) => `<option value="${k}">${te(WALLET_KIND_KEY[k])}</option>`).join('')}</select></div>
<div class="two"><div class="fld"><label for="wName">${te('wallet.name.label')}</label><input id="wName" type="text" maxlength="40" autocomplete="off" placeholder="${esc(t('wallet.name.ph'))}"></div>
<div class="fld"><label for="wAmt">${te('wallet.amount.label')}</label><input id="wAmt" inputmode="numeric" maxlength="13" autocomplete="off" aria-describedby="ewAmt"><div class="ferr" id="ewAmt"></div></div></div>
<button class="btn sec full" type="submit">${te('wallet.add')}</button></form></section>`;
  return h;
}
/** Названия записей — текст клиента: только textContent. */
function walletFillText(root) {
  for (const w of WALLET) {
    const el = root.querySelector(`[data-wallet-name="${CSS.escape(w.id)}"]`);
    if (el) el.textContent = w.name || t(WALLET_KIND_KEY[w.kind]);
  }
}
function walletSaved() {
  if (WALLET.length) store.set(WALLET_KEY, WALLET); else store.del(WALLET_KEY);
  changed('wallet');
  render({ keepScroll: true });
  refreshSheet();
}
function walletAdd() {
  const amt = parseNum($('wAmt').value);
  if (!(amt > 0)) { setErr($('wAmt'), $('ewAmt'), t('wallet.err.amount')); $('wAmt').focus(); return; }
  if (amt > MAX_AMOUNT) { setErr($('wAmt'), $('ewAmt'), t('wallet.err.amount_max', { max: num(MAX_AMOUNT) })); $('wAmt').focus(); return; }
  const kind = WALLET_KINDS.includes($('wKind').value) ? $('wKind').value : 'other';
  // наличные, карта и «другое» — сразу в прогнозе; вклад — нет (снять его деньги к дате платежа обычно нельзя)
  WALLET.push({ id: 'w' + Date.now().toString(36) + WALLET.length, kind, name: $('wName').value.trim().slice(0, 40), amount: Math.round(amt), use: kind !== 'deposit', updated: asOf() });
  WALLET = cleanWallet(WALLET);
  walletSaved();
  toast(t('toast.wallet.added'));
}
function walletUse(id) {
  const w = WALLET.find((x) => x.id === id);
  if (!w) return;
  w.use = !w.use;
  walletSaved();
  toast(t(w.use ? 'toast.wallet.use_on' : 'toast.wallet.use_off'));
}
function walletDel(id) {
  WALLET = WALLET.filter((w) => w.id !== id);
  // учитывать больше нечего (нет выписок, «Моих денег» и планов) — согласие «Учитывать выписки и мои планы» снимается
  if (!stOffersBasis() && MS.api.statementOffers != null) setStatementOffers(null, 'data');
  walletSaved();
  toast(t('toast.wallet.deleted'));
}
function settingsSheet(opener) {
  openSheet('settings', () => {
    // демо-клиент банка: остаток, выплаты и траты в день приходят из банка и здесь не правятся;
    // «что если» — отдельной кнопкой в «Как считается прогноз»
    if (!isStatements()) return `${sheetHead(te('settings.title'))}${walletHtml()}`;
    const s = settingsOf(S);
    const avg = defaultDaily();
    const daily = s.daily != null ? Math.round(s.daily) : avg;
    const bal = S.settings && S.settings.balance != null ? S.settings.balance : O.fc.noBalance ? '' : Math.round(O.fc.opening);
    return `${sheetHead(te('settings.title'))}${walletHtml()}<h3>${te('settings.form.title')}</h3><p class="sub">${te('settings.sub_statements')}</p><form id="setForm" novalidate>
<div class="two"><div class="fld"><label for="sBal">${te('settings.balance_sheet.label')}</label><input id="sBal" inputmode="numeric" value="${esc(bal)}" aria-describedby="esBal" data-autofocus><div class="ferr" id="esBal"></div></div>
<div class="fld"><label for="sDaily">${te('settings.daily.label')}</label><input id="sDaily" inputmode="numeric" value="${daily}" aria-describedby="esDaily hsDaily"><div class="ferr" id="esDaily"></div></div></div>
<p class="sub" id="hsDaily" style="margin:-4px 0 12px">${te('settings.daily.hint', { avg: num(avg) }, (x) => x.replace(/, по выходным больше\. .*$/, '.'))}</p>
<button class="btn pri full" type="submit">${te('settings.btn')}</button></form>`;
  }, opener);
}
/** «Мои выписки»: остаток и траты в день указывает клиент (у демо-клиента их даёт банк — формы нет). */
function saveSettingsForm() {
  if (!isStatements() || !$('sBal')) return;
  const s = settingsOf(S);
  const avg = defaultDaily();
  const prevDaily = s.daily != null ? Math.round(s.daily) : avg;
  const b = parseNum($('sBal').value), d = parseNum($('sDaily').value);
  const changedFields = [];
  const errs = { balance: Number.isNaN(b) ? t('err.settings.balance') : '', daily: !(d >= 0) ? t('err.settings.daily') : '' };
  setErr($('sBal'), $('esBal'), errs.balance); setErr($('sDaily'), $('esDaily'), errs.daily);
  const bad = ['balance', 'daily'].find((k) => errs[k]);
  if (bad) { track('form_error', { form: 'settings', field: bad }); $(bad === 'balance' ? 'sBal' : 'sDaily').focus(); return; }
  const shown = S.settings && S.settings.balance != null ? S.settings.balance : O.fc.noBalance ? null : Math.round(O.fc.opening);
  const next = { ...S.settings, daily: d === avg ? null : d };
  if (b !== shown) { next.balance = b; changedFields.push('balance'); }
  if (d !== prevDaily) changedFields.push('daily');
  setS({ ...S, settings: next });
  track('settings_save', { changed: changedFields });
  changed('settings');
  persist();
  closeSheets();
  render({ keepScroll: true });
  toast(t('toast.settings'));
}
/**
 * «Что если тратить меньше» (4.13): ползунок трат в день и прогноз до конца горизонта — только в этом листе.
 * Ничего не сохраняется: данные банка и настройки не меняются, закрыть лист — вернуть как было.
 */
let WHATIF = null;
function whatIfHtml() {
  const avg = defaultDaily();
  const W = WHATIF || { daily: avg };
  const min = Math.max(0, Math.floor(avg * 0.3 / 50) * 50);
  const max = Math.max(min + 50, Math.ceil(avg / 50) * 50);
  const fc = forecast({ ...S, settings: { ...S.settings, daily: W.daily } });
  const neg = fc.firstNegative;
  const low = fc.min || { date: asOf(), balance: fc.opening };
  const res = neg ? t('whatif.result_gap', { daily: num(W.daily), gap_date: fdate(neg), low: sgn(low.balance) })
    : t('whatif.result_ok', { daily: num(W.daily), date: fdate(fc.to), low_date: fdate(low.date), low: sgn(low.balance) });
  return `${sheetHead(te('whatif.title'))}<p class="sub">${te('whatif.text')}</p>
<div class="fld"><label for="wiRange" id="wiLbl">${te('whatif.label', { daily: num(W.daily) })}</label><input id="wiRange" type="range" min="${min}" max="${max}" step="50" value="${W.daily}" data-fk="wi-range" aria-describedby="wiNow wiRes"></div>
<p class="sub" id="wiNow">${te('whatif.now', { avg: num(avg) })}</p>
<p class="ans" id="wiRes" aria-live="polite"><i class="adot ${neg ? 'bad' : 'good'}" aria-hidden="true"></i><span>${esc(res)}</span></p>
<div class="acts"><button class="btn sec full" type="button" data-act="sheet-close" data-fk="wi-close">${te('whatif.close')}</button></div>`;
}
function whatIfSheet(opener) {
  WHATIF = { daily: defaultDaily() };
  openSheet('whatif', whatIfHtml, opener, { onClose: () => { WHATIF = null; } });
}
function whatIfInput(el) {
  if (!WHATIF) return;
  WHATIF.daily = Math.max(0, Math.round(Number(el.value) || 0));
  const sh = sheetTop();
  if (!sh) return;
  const tmp = document.createElement('div');
  tmp.innerHTML = whatIfHtml();
  for (const id of ['wiLbl', 'wiRes']) {
    const a = document.getElementById(id), b = tmp.querySelector(`#${id}`);
    if (a && b) a.innerHTML = b.innerHTML;
    if (a && b && id === 'wiRes') a.className = b.className;
  }
}
function balanceSheet(opener) {
  openSheet('balance', () => `${sheetHead(te('settings.balance_sheet.title'))}<p>${te('settings.balance_sheet.text')}</p><form id="balForm" novalidate>
<div class="fld"><label for="bVal">${te('settings.balance_sheet.label')}</label><input id="bVal" inputmode="numeric" autocomplete="off" aria-describedby="ebVal" data-autofocus><div class="ferr" id="ebVal"></div></div>
<button class="btn pri full" type="submit">${te('settings.balance_sheet.btn')}</button></form>`, opener);
}
function saveBalance() {
  const input = $('bVal');
  const b = parseNum(input.value);
  if (Number.isNaN(b)) { setErr(input, $('ebVal'), t('err.balance')); track('form_error', { form: 'balance', field: 'balance' }); input.focus(); return; }
  setS({ ...S, settings: { ...S.settings, balance: b } });
  track('settings_save', { changed: ['balance'] });
  changed('balance_set');
  persist();
  closeSheets();
  render();
  toast(t('toast.balance', { balance: sgn(b) }));
}

// ---------------------------------------------------------------------
// «Новый платёж» (4.11): входы — лист дня, «Счета», пустое состояние «Мои выписки»
// ---------------------------------------------------------------------
function addSheet(day, from, opener) {
  track('manual_add_open', { from });
  const mk = (UI.view === 'month' || UI.view === 'spend') && UI.month && UI.month >= curMonth() ? UI.month : curMonth();
  const prep = monOf(mk).prep;
  openSheet('add', () => `${sheetHead(te('add.title'))}<p class="sub">${te('add.sub')}</p>
<form id="addForm" novalidate>
<div class="fld"><label for="fName">${te('add.name.label')}</label><input id="fName" name="name" autocomplete="off" maxlength="60" placeholder="${esc(t('add.name.placeholder'))}" aria-describedby="eName" data-autofocus><div class="ferr" id="eName"></div></div>
<div class="two"><div class="fld"><label for="fAmt">${te('add.amount.label')}</label><input id="fAmt" name="amount" inputmode="numeric" maxlength="13" autocomplete="off" placeholder="${esc(t('add.amount.placeholder'))}" aria-describedby="eAmt"><div class="ferr" id="eAmt"></div></div>
<div class="fld"><label for="fDay">${te('add.day.label')}</label><input id="fDay" name="day" inputmode="numeric" autocomplete="off" value="${esc(day || '')}" placeholder="${esc(t('add.day.placeholder'))}" aria-describedby="eDay hDay"><div class="ferr" id="eDay"></div></div></div>
<div class="fld"><span class="hint" id="hDay" aria-live="polite"></span></div>
<div class="fld"><label for="fFreq">${te('add.freq.label')}</label><select id="fFreq" name="freq"><option value="monthly">${te('add.freq.monthly')}</option><option value="semi">${te('add.freq.semi')}</option><option value="once">${te('add.freq.once', { month_prep: prep })}</option></select></div>
<button class="btn pri full" type="submit" id="addBtn" data-month="${mk}">${te('add.btn')}</button></form>`, opener);
  updateAddForm();
}
function updateAddForm() {
  if (!$('addBtn')) return;
  const amt = parseNum($('fAmt').value), day = Math.round(parseNum($('fDay').value));
  $('addBtn').textContent = amt > 0 ? t('add.btn_amount', { amount: num(amt) }) : t('add.btn');
  const mk = $('addBtn').dataset.month;
  const { y, m } = monthParts(mk);
  const dim = daysInMonth(y, m);
  $('hDay').textContent = day > dim && day <= 31 ? t('add.hint.short_month', { month_prep: monOf(mk).prep, dim }) : '';
}
function saveAdd() {
  const f = { name: $('fName'), amount: $('fAmt'), day: $('fDay') };
  const name = f.name.value.trim(), amtRaw = f.amount.value.trim(), amt = parseNum(amtRaw), day = parseNum(f.day.value);
  const errs = {
    name: !name ? t('err.add.name') : name.length > 40 ? t('err.add.name_long') : '',
    amount: !amtRaw ? t('err.add.amount') : Number.isNaN(amt) ? t('err.add.amount_format') : !(amt > 0) ? t('err.add.amount') : amt > MAX_AMOUNT ? t('err.add.amount_max', { max: num(MAX_AMOUNT) }) : '',
    day: !(Number.isInteger(day) && day >= 1 && day <= 31) ? t('err.add.day') : '',
  };
  setErr(f.name, $('eName'), errs.name); setErr(f.amount, $('eAmt'), errs.amount); setErr(f.day, $('eDay'), errs.day);
  const firstBad = ['name', 'amount', 'day'].find((k) => errs[k]);
  if (firstBad) { track('form_error', { form: 'add', field: firstBad }); f[firstBad].focus(); return; }
  const freq = $('fFreq').value;
  const mk = $('addBtn').dataset.month;
  const id = `m${Date.now().toString(36)}${S.manual.length}`;
  setS({ ...S, manual: [...S.manual, { id, name, amount: Math.round(amt), day, freq, month: mk }] });
  track('manual_add_save', { freq, mode: modeCode() });
  changed('manual_add');
  persist();
  closeSheets();
  render({ keepScroll: true });
  toast(t('toast.manual.save', { name }));
}

// ---------------------------------------------------------------------
// Лист категории, лист операции и правка категории (4.5.3)
// ---------------------------------------------------------------------
/** Название операции: у регулярных платежей демо-клиента — общее название (17.1), у остальных — из данных (через esc). */
function opTitle(op) {
  if (op.source === 'bank' && BANK_NAME_ID[op.category]) return nameOf(BANK_NAME_ID[op.category]).name;
  return op.counterparty || '';
}
const opSrcText = (op) => (op.source === 'statement' ? t('cat.op.src_statement', { mask: op.mask || '' }) : t('cat.op.src_bank'));
/** Операции календаря: правила клиента — в состоянии режима, «Мои выписки» сохраняются на устройстве. */
const CAL_OPS = {
  rules: () => S.rules || [],
  find: (id) => spendOps(S).find((o) => o.id === id) || null,
  scope: (op) => ruleScope(S, op),
  save: (op, cat, scope) => { setS(withCategoryRule(S, op, cat, scope)); persist(); },
  after: () => render({ keepScroll: true }),
  // «Вернуть» в тосте: прежние правила целиком — и перенос, и запомненное правило
  snapshot: () => S.rules || [],
  restore: (rules) => { setS({ ...S, rules }); persist(); render({ keepScroll: true }); if (SHEETS.length) refreshSheet(); },
};
function opRowHtml(op, kind) {
  const chip = op.source === 'statement' ? ` <span class="chip na">${te('day.event.statement', { mask: op.mask || '' })}</span>` : '';
  return `<button class="row" type="button" data-act="op" data-id="${esc(op.id)}" data-kind="${kind}" data-fk="op|${esc(op.id)}"><div class="d"><b>${+op.date.slice(8, 10)}</b><small>${esc(monOf(monthKey(op.date)).gen.slice(0, 3))}</small></div><div class="t"><div>${esc(opTitle(op))}${chip}</div></div><div class="a${op.amount > 0 ? ' pos' : ''}">${srub(op.amount)}</div></button>`;
}
function categorySheet(catId, from, opener) {
  const mk = UI.month;
  track('category_open', { category: catId === 'default' ? 'other' : catId, from });
  openSheet('category', () => {
    const ops = categoryOps(S, mk, catId);
    const name = catName(catId === 'default' ? 'other' : catId);
    let html = sheetHead(te('cat.sheet.title', { category: name, month_prep: monOf(mk).prep }));
    if (!ops.length) return `${html}<p class="empty">${te('cat.sheet.empty', { month_prep: monOf(mk).prep })}</p>`;
    const total = ops.reduce((s, o) => s - o.amount, 0);
    html += `<p class="sub">${te('cat.sheet.total', { amount: num(total), n: ops.filter((o) => o.amount < 0).length })}</p>`;
    html += limitHtml(catId);
    html += subsHtml(catId, ops);
    return `${html}<section class="card glass rows">${ops.map((o) => opRowHtml(o, 'cal')).join('')}</section>`;
  }, opener, { data: { catId } });
}
// Лимит на категорию («Траты»): только для текущего периода; хранится в fc.limits
let LIMITS = cleanLimits(store.get(LIMITS_KEY));
function limitOf(catId) {
  const lim = LIMITS[catId];
  if (!lim) return null;
  const cur = curMonth();
  const { from, to } = limitPeriod(asOf(), lim.period);
  const ops = [...categoryOps(S, cur, catId), ...categoryOps(S, shiftMonth(cur, -1), catId)];
  return { ...lim, ...limitStatus({ limit: lim.amount, spent: spentIn(ops, from, to), from, to, asOf: asOf() }) };
}
/** Обычные траты категории в день — большее из среднего прошлого месяца и темпа текущего (категория без операций — 0). */
function catDailyAvg(catId) {
  const cur = curMonth(), pm = shiftMonth(cur, -1);
  const out = (ops) => ops.reduce((a, o) => a + (o.amount < 0 ? -o.amount : 0), 0);
  const prev = out(categoryOps(S, pm, catId)) / daysInMonth(+pm.slice(0, 4), +pm.slice(5, 7));
  const now = out(categoryOps(S, cur, catId)) / Math.max(1, +asOf().slice(8, 10));
  return Math.max(prev, now);
}
/** На сколько ₽ в день лимит уменьшает обычные траты категории (0 — лимит выше обычных трат). */
function limitCutOf(catId) {
  const lim = LIMITS[catId];
  if (!lim || !CATEGORIES.some((c) => c.id === catId)) return 0;
  const per = lim.amount / (lim.period === 'week' ? 7 : 30);
  return Math.max(0, catDailyAvg(catId) - per);
}
function limitCutSum() {
  try { return Math.round(Object.keys(LIMITS).reduce((a, k) => a + limitCutOf(k), 0)); } catch (e) { return 0; }
}
/** Ближайшая выплата после «сегодня» по прогнозу (для строки «С лимитом к …»). */
function nextPayDate() {
  for (const d of (O && O.fc && O.fc.days) || []) if ((d.events || []).some((x) => (x.src === 'salary' || x.src === 'advance' || x.src === 'vacation_pay') && x.amount > 0)) return d.date;
  return null;
}
/** Вторая строка категории в «Тратах»: потрачено из лимита и полоса. */
function limitRowHtml(catId) {
  if (UI.month !== curMonth()) return '';
  const st = limitOf(catId);
  if (!st) return '';
  const pct = Math.min(100, Math.round(st.share * 100));
  const per = te(st.period === 'week' ? 'cat.limit.per_week' : 'cat.limit.per_month');
  const line = st.over ? te('cat.limit.row_over', { spent: num(st.spent), limit: num(st.limit), period: per })
    : te('cat.limit.row_left', { left: num(Math.max(0, st.left)), date: fdate(limitPeriod(asOf(), st.period).to) });
  return `<span class="lim-row"><small class="${st.over ? 'over' : ''}">${line}</small><span class="lim-bar thin${st.over ? ' over' : ''}" aria-hidden="true"><i style="width:${pct}%"></i></span></span>`;
}
function limitHtml(catId) {
  if (catId === 'default' || UI.month !== curMonth()) return '';
  const edit = UI.limitEdit && UI.limitEdit.cat === catId ? UI.limitEdit : null;
  const st = limitOf(catId);
  let html = `<section class="card glass cat-limit" aria-labelledby="limT"><h3 id="limT">${te('cat.limit.title')}</h3>`;
  if (edit) {
    const seg = ['week', 'month'].map((p) => `<button type="button" role="radio" aria-checked="${edit.period === p}" tabindex="${edit.period === p ? 0 : -1}" data-act="limit-period" data-p="${p}" data-fk="lim|${p}">${te(`cat.limit.${p}`)}</button>`).join('');
    html += `<div class="fld rub-f"><label for="limAmt">${te('cat.limit.amount')}</label><input id="limAmt" inputmode="numeric" autocomplete="off" value="${esc(edit.amount || '')}" data-autofocus data-fk="lim-amt"${edit.bad ? ' aria-invalid="true" aria-describedby="eLim"' : ''}><div class="ferr" id="eLim">${edit.bad ? te('cat.limit.bad') : ''}</div></div>`;
    html += `<div class="terms" role="radiogroup" aria-label="${esc(t('cat.limit.title'))}">${seg}</div>`;
    html += `<div class="acts"><button class="btn pri full" type="button" data-act="limit-save">${te('cat.limit.save')}</button></div>`;
  } else if (st) {
    const pct = Math.round(st.share * 100);
    html += `<div class="lim-bar${st.over ? ' over' : ''}" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pct}" aria-label="${esc(t('cat.limit.title'))}"><i style="width:${pct}%"></i></div>`;
    html += `<p class="sub">${te('cat.limit.progress', { spent: num(st.spent), limit: num(st.limit), left: num(Math.max(0, st.left)) })} · ${te(`cat.limit.${st.period}`).toLowerCase()}</p>`;
    html += `<p class="lim-pace">${st.over ? te('cat.limit.over', { over: num(-st.left) }) : st.endDate ? te('cat.limit.end', { date: fdate(st.endDate) }) : te('cat.limit.ok')}</p>`;
    // что лимит даёт прогнозу: траты сверх лимита в прогнозе не повторяются
    const cut = limitCutOf(catId);
    const pay = nextPayDate();
    html += `<p class="sub lim-fc">${cut > 0 && pay ? te('cat.limit.fc_more', { date: fdate(pay), x: num(Math.round(cut * Math.max(1, diffDays(asOf(), pay)) / 10) * 10) }) : te('cat.limit.fc_same')}</p>`;
    html += `<div class="acts"><button class="btn sec" type="button" data-act="limit-edit">${te('cat.limit.edit')}</button><button class="lnk" type="button" data-act="limit-remove">${te('cat.limit.remove')}</button></div>`;
  } else {
    html += `<div class="acts"><button class="btn sec full" type="button" data-act="limit-edit">${te('cat.limit.set')}</button></div>`;
  }
  return `${html}<p class="note">${te('cat.limit.note')}</p></section>`;
}
function limitAction(act, b) {
  const top = sheetTop();
  const catId = top && top.data ? top.data.catId : null;
  if (!catId) return;
  if (act === 'limit-edit') {
    const cur = LIMITS[catId];
    UI.limitEdit = { cat: catId, amount: cur ? String(cur.amount) : '', period: cur ? cur.period : 'month', bad: false };
  } else if (act === 'limit-period' && UI.limitEdit) {
    UI.limitEdit.amount = ($('limAmt') || {}).value || '';
    UI.limitEdit.period = b.dataset.p === 'week' ? 'week' : 'month';
  } else if (act === 'limit-save' && UI.limitEdit) {
    const v = parseNum(($('limAmt') || {}).value || '');
    if (!(v > 0)) { UI.limitEdit.bad = true; UI.limitEdit.amount = ($('limAmt') || {}).value || ''; refreshSheet(); return; }
    LIMITS = cleanLimits({ ...LIMITS, [catId]: { amount: v, period: UI.limitEdit.period } });
    store.set(LIMITS_KEY, LIMITS);
    track('category_limit_set', { category: catId, period: UI.limitEdit.period });
    UI.limitEdit = null;
    toast(t('toast.catlimit.saved'));
  } else if (act === 'limit-remove') {
    const next = { ...LIMITS };
    delete next[catId];
    LIMITS = next;
    if (Object.keys(LIMITS).length) store.set(LIMITS_KEY, LIMITS); else store.del(LIMITS_KEY);
    track('category_limit_remove', { category: catId });
    toast(t('toast.catlimit.removed'));
  }
  // лимит участвует в прогнозе: прогноз и строка категории — заново
  if (act === 'limit-save' || act === 'limit-remove') { changed('limit'); render({ keepScroll: true }); }
  refreshSheet();
}
// ---------------------------------------------------------------------
// Траты: период «Неделя / Месяц», подкатегории клиента, режим «Спрашивать меня» с очередью «Разобрать»,
// метки «Нужно / Хочется». Всё — в fc.cats (budget.js); названия подкатегорий — текст клиента, только через esc.
// ---------------------------------------------------------------------
let CATS = cleanCats(store.get(CATS_KEY));
function saveCats(next) {
  CATS = cleanCats(next);
  if (catsEmpty(CATS)) store.del(CATS_KEY); else store.set(CATS_KEY, CATS);
}
/** После удаления выписки — записи по её операциям удаляются вместе с ней. */
function catsPrune() {
  const live = new Set([...spendOps(MS.api), ...spendOps(MS.statements)].map((o) => o.id));
  saveCats(pruneCats(CATS, live));
}
const SPEND_IDS = new Set(CATEGORIES.map((c) => c.id));
/** Траты периода экрана «Траты» (с понедельника или с 1-го по сегодня): списания и возвраты, без своих переводов и повторов. */
function periodOps(period) {
  const { from, to } = spendRange(asOf(), period);
  const rules = S.rules || [];
  return spendOps(S).filter((o) => o.date >= from && o.date <= to && !o.duplicateOf && !isOwnTransfer(o) && (o.amount < 0 || o.type === 'refund') && SPEND_IDS.has(categorize(o, rules)));
}
function spendPeriodHtml() {
  const p = UI.spendPeriod === 'week' ? 'week' : 'month';
  const seg = ['week', 'month'].map((x) => `<button type="button" role="radio" aria-checked="${p === x}" tabindex="${p === x ? 0 : -1}" data-act="spend-period" data-p="${x}" data-fk="sp|${x}">${te(`spend.period.${x}`)}</button>`).join('');
  return `<div class="terms spend-period" role="radiogroup" aria-label="${esc(t('spend.period.label'))}">${seg}</div>`;
}
function setSpendPeriod(p) {
  const next = p === 'week' ? 'week' : 'month';
  if (next === UI.spendPeriod) return;
  UI.spendPeriod = next;
  track('spend_period', { period: next });
  render({ keepScroll: true });
}
function spendWeekHtml() {
  const { from, to } = spendRange(asOf(), 'week');
  const ops = periodOps('week');
  const cats = spendingByCategory(ops, S.rules || []);
  const total = Math.round(cats.reduce((s, c) => s + c.amount, 0) * 100) / 100;
  let html = `<section class="card glass spend-top"><div class="lbl">${te('spend.week.label', { from: fdate(from), to: fdate(to) })}</div><div class="big">${rub(total)}</div><p class="cmp">${te('spend.week.note')}</p></section>`;
  if (!cats.length) html += `<section class="card glass"><p>${te('spend.week.empty')}</p></section>`;
  else html += `<section class="card glass" id="b-cats-all"><h3>${te('cat.list.title')}</h3>${barHtml(cats)}${cats.map((c) => catRowHtml(c, 'spend', true, null)).join('')}</section>`;
  return html + tagsHtml(ops);
}
/** Суммы по меткам «Нужно / Хочется» за период; без меток — подсказка, где их поставить. */
function tagsHtml(ops) {
  const s = tagTotals(CATS, ops);
  let html = `<section class="card glass tags-sum" id="b-tags"><h3>${te('tags.title')}</h3>`;
  if (!s.need && !s.want) return `${html}<p class="sub">${te('tags.hint')}</p></section>`;
  for (const k of ['need', 'want', 'none']) html += `<div class="md-row"><p>${te(`tags.${k}`)}</p><p class="amt">${num(s[k])}&nbsp;₽</p></div>`;
  return `${html}</section>`;
}
function sortCardHtml() {
  const q = reviewQueue(CATS, spendOps(S));
  if (!q.length) return '';
  return `<section class="card glass review-card"><p>${te('review.card', { n: q.length })}</p><div class="acts"><button class="btn pri full" type="button" data-act="sort-open" data-fk="sort-open">${te('review.card.btn')}</button></div></section>`;
}
function sortSheet(opener) {
  track('review_open', { count: reviewQueue(CATS, spendOps(S)).length });
  openSheet('sort', () => {
    const q = reviewQueue(CATS, spendOps(S));
    let html = sheetHead(te('review.title'));
    if (!q.length) return `${html}<p>${te('review.done')}</p><div class="acts"><button class="btn pri full" type="button" data-act="sheet-close" data-autofocus>${te('review.done_btn')}</button></div>`;
    const op = q[0];
    const cat = categoryInfo(op, S.rules || []).id;
    html += `<p class="sub">${te('review.sub')}</p><p class="step">${te('review.step', { n: q.length })}</p>`;
    html += `<section class="card glass found-card"><h3>${esc(opTitle(op))}</h3><p>${srub(op.amount)} · ${esc(fdate(op.date))}</p><p><i class="cd" style="display:inline-block;width:10px;height:10px;border-radius:50%;margin-right:6px;background:${esc(catColor(cat))}" aria-hidden="true"></i>${esc(catName(cat))}</p></section>`;
    return `${html}<div class="sacts"><button class="btn pri" type="button" data-act="sort-ok" data-autofocus>${te('review.ok')}</button><button class="btn sec" type="button" data-act="sort-other">${te('review.other')}</button></div>`;
  }, opener);
}
function sortAnswer(ok) {
  const top = sheetTop();
  if (!top || top.kind !== 'sort') return;
  const op = reviewQueue(CATS, spendOps(S))[0];
  if (!op) return;
  saveCats(markReviewed(CATS, op.id));
  track('review_answer', { answer: ok ? 'confirm' : 'change', source: op.source });
  paintSheet({ focus: ok });
  render({ keepScroll: true });
  if (ok) return;
  opSheet(op.id, CAL_OPS, null);
  const e = sheetTop();
  if (e && e.kind === 'op') { e.data.editing = true; paintSheet({ focus: true }); }
}
/** Подкатегории в листе категории: суммы за месяц, переименование, удаление и новая подкатегория. */
function subsHtml(catId, ops) {
  if (catId === 'default') return '';
  const { subs, rest } = subTotals(CATS, ops, catId);
  const ed = UI.subEdit && UI.subEdit.cat === catId ? UI.subEdit : null;
  let html = `<section class="card glass cat-subs" aria-labelledby="subT"><h3 id="subT">${te('sub.title')}</h3>`;
  if (!subs.length) html += `<p class="sub">${te('sub.hint')}</p>`;
  for (const s of subs) {
    if (ed && ed.id === s.id) {
      html += `<div class="fld"><label for="subRen">${te('sub.rename.label')}</label><input id="subRen" type="text" maxlength="${SUB_NAME_MAX}" autocomplete="off" value="${esc(ed.value != null ? ed.value : s.name)}" data-autofocus${ed.err ? ' aria-invalid="true" aria-describedby="eSubRen"' : ''}><div class="ferr" id="eSubRen">${ed.err ? te(`sub.err.${ed.err}`) : ''}</div></div>`;
      html += `<div class="acts"><button class="btn pri" type="button" data-act="sub-rename-save" data-id="${esc(s.id)}">${te('sub.save')}</button><button class="btn sec" type="button" data-act="sub-rename-cancel">${te('sub.cancel')}</button></div>`;
      continue;
    }
    html += `<div class="md-row"><div><p>${esc(s.name)}</p><p class="mut">${num(s.amount)}&nbsp;₽</p></div><button class="btn sec" type="button" data-act="sub-rename" data-id="${esc(s.id)}" data-fk="subr|${esc(s.id)}" aria-label="${esc(t('sub.rename.aria', { name: s.name }))}">${te('sub.rename')}</button><button class="wdel" type="button" data-act="sub-del" data-id="${esc(s.id)}" data-fk="subd|${esc(s.id)}" aria-label="${esc(t('sub.del.aria', { name: s.name }))}">${ICON.x}</button></div>`;
  }
  if (subs.length) html += `<div class="md-row"><p class="mut">${te('sub.rest')}</p><p class="amt">${num(rest.amount)}&nbsp;₽</p></div>`;
  const addErr = ed && ed.id == null ? ed.err : '';
  html += `<div class="fld"><label for="subName">${te('sub.name.label')}</label><input id="subName" type="text" maxlength="${SUB_NAME_MAX}" autocomplete="off" placeholder="${esc(t('sub.name.ph'))}" value="${esc(addErr && ed.value ? ed.value : '')}"${addErr ? ' aria-invalid="true" aria-describedby="eSub"' : ''}><div class="ferr" id="eSub">${addErr ? te(`sub.err.${addErr}`) : ''}</div></div>`;
  return `${html}<div class="acts"><button class="btn sec full" type="button" data-act="sub-add" data-fk="sub-add">${te('sub.add')}</button></div></section>`;
}
function subAction(act, b) {
  const top = sheetTop();
  const catId = top && top.data ? top.data.catId : null;
  if (!catId) return;
  const id = b.dataset.id;
  if (act === 'sub-add') {
    const value = ($('subName') || {}).value || '';
    const r = addSub(CATS, catId, value, 's' + Date.now().toString(36) + CATS.subs.length);
    if (r.error) { UI.subEdit = { cat: catId, id: null, err: r.error, value }; refreshSheet(); return; }
    saveCats(r.data);
    UI.subEdit = null;
    track('subcategory_add', { category: catId });
    toast(t('toast.sub.added'));
  } else if (act === 'sub-rename') {
    UI.subEdit = { cat: catId, id, err: '', value: null };
  } else if (act === 'sub-rename-cancel') {
    UI.subEdit = null;
  } else if (act === 'sub-rename-save') {
    const value = ($('subRen') || {}).value || '';
    const r = renameSub(CATS, id, value);
    if (r.error) { UI.subEdit = { cat: catId, id, err: r.error === 'missing' ? 'empty' : r.error, value }; refreshSheet(); return; }
    saveCats(r.data);
    UI.subEdit = null;
    track('subcategory_rename', { category: catId });
    toast(t('toast.sub.renamed'));
  } else if (act === 'sub-del') {
    saveCats(removeSub(CATS, id));
    UI.subEdit = null;
    track('subcategory_delete', { category: catId });
    toast(t('toast.sub.deleted'));
  }
  refreshSheet();
}
/** В листе операции (трата): подкатегория и метка «Нужно / Хочется». */
function opExtraHtml(op, cat) {
  let html = '';
  if (SPEND_IDS.has(cat) && subsOf(CATS, cat).length) {
    const sid = subOf(CATS, op, cat);
    const s = sid ? CATS.subs.find((x) => x.id === sid) : null;
    html += `<div class="md-row op-sub"><p><span class="mut">${te('sub.op.label')}</span><br>${s ? esc(s.name) : te('sub.op.none')}</p><button class="btn sec" type="button" data-act="op-sub-edit" data-fk="op-sub-edit">${te('sub.op.change')}</button></div>`;
  }
  const tag = CATS.tags[op.id] || null;
  const btn = (k) => `<button class="btn sec${tag === k ? ' on' : ''}" type="button" aria-pressed="${tag === k}" data-act="op-tag" data-tag="${k}" data-fk="tag|${k}">${te(`tags.${k}`)}</button>`;
  return `${html}<div class="op-tags" role="group" aria-labelledby="tagL"><p class="sub" id="tagL">${te('tag.op.label')}</p><div class="acts">${btn('need')}${btn('want')}</div></div>`;
}
function opSubHtml(op, cat, E) {
  const subs = subsOf(CATS, cat);
  const cur = E.sub !== undefined ? E.sub : subOf(CATS, op, cat);
  const radio = (id, name) => `<button type="button" role="radio" aria-checked="${cur === id}" tabindex="${cur === id ? 0 : -1}" data-act="op-sub-pick" data-sub="${esc(id || '')}" data-fk="ops|${esc(id || 'none')}"><span>${name}</span><span class="rb" aria-hidden="true"></span></button>`;
  const radios = subs.map((s) => radio(s.id, esc(s.name))).join('') + radio(null, te('sub.op.none'));
  const can = !!op.counterparty && ruleAllowed(op);
  const n = can ? similarCount(spendOps(S).filter((o) => o.amount < 0 && categorize(o, S.rules || []) === cat), op) : 1;
  const remember = can ? `<button class="check" type="button" role="checkbox" aria-checked="${E.subRemember}" data-act="op-sub-remember" data-fk="op-sub-remember"><span class="bx" aria-hidden="true"></span><span>${te('sub.op.remember', { shop: opTitle(op) })}<small style="display:block;font-size:12px;color:var(--muted);font-weight:600;margin-top:2px">${te('sub.op.remember_hint', { n })}</small></span></button>` : '';
  const s = cur ? subs.find((x) => x.id === cur) : null;
  const label = s ? t('sub.op.save', { sub: s.name }) : t('sub.op.save_none');
  return `${sheetHead(te('sub.op.title', { category: catName(cat) }))}<p class="sub">${esc(opTitle(op))} · ${srub(op.amount)}</p>
<div class="cats-r" role="radiogroup" aria-labelledby="shTitle">${radios}</div><div class="op-foot">${remember}
<div class="sacts col"><button class="btn pri" type="button" data-act="op-sub-save">${esc(label)}</button><button class="btn sec" type="button" data-act="op-sub-cancel">${te('sub.cancel')}</button></div></div>`;
}
function opSubAction(act, b) {
  const top = sheetTop();
  if (!top || top.kind !== 'op') return;
  const E = top.data;
  const op = E.src.find(E.id);
  if (!op) return;
  const cat = categoryInfo(op, E.src.rules()).id;
  if (act === 'op-sub-edit') { E.subEditing = true; E.sub = undefined; E.subRemember = true; paintSheet({ focus: true }); return; }
  if (act === 'op-sub-cancel') { E.subEditing = false; paintSheet({ focus: true }); return; }
  if (act === 'op-sub-pick') { E.sub = b.dataset.sub || null; refreshSheet(); return; }
  if (act === 'op-sub-remember') { E.subRemember = !E.subRemember; refreshSheet(); return; }
  const sub = E.sub !== undefined ? E.sub : subOf(CATS, op, cat);
  const remember = E.subRemember && !!op.counterparty && ruleAllowed(op);
  saveCats(setOpSub(CATS, op, cat, sub, remember));
  track('subcategory_move', { category: cat, remember, to_none: !sub });
  E.subEditing = false;
  const s = sub ? CATS.subs.find((x) => x.id === sub) : null;
  toast(s ? t('toast.sub.moved', { sub: s.name }) : t('toast.sub.moved_none'));
  paintSheet({ focus: true });
  render({ keepScroll: true });
}
function opTag(tag) {
  const top = sheetTop();
  if (!top || top.kind !== 'op') return;
  const k = tag === 'want' ? 'want' : 'need';
  const was = CATS.tags[top.data.id] || null;
  saveCats(setTag(CATS, top.data.id, k));
  const now = CATS.tags[top.data.id] || null;
  track('operation_tag', { tag: now || 'none', had: !!was });
  toast(t(now ? `toast.tag.${now}` : 'toast.tag.off'));
  refreshSheet();
  render({ keepScroll: true });
}
/** «Мои данные»: режим категорий. */
function catModeHtml() {
  const m = CATS.mode;
  const seg = ['auto', 'ask'].map((x) => `<button type="button" role="radio" aria-checked="${m === x}" tabindex="${m === x ? 0 : -1}" data-act="cat-mode" data-v="${x}" data-fk="cm|${x}">${te(`catmode.${x}`)}</button>`).join('');
  return `<div class="md-item cat-mode"><p><b id="cmT">${te('catmode.title')}</b></p><div class="terms" role="radiogroup" aria-labelledby="cmT">${seg}</div><p class="mut">${te(m === 'ask' ? 'catmode.ask_note' : 'catmode.auto_note')}</p></div>`;
}
function setCatsMode(v) {
  const mode = v === 'ask' ? 'ask' : 'auto';
  if (mode === CATS.mode) return;
  saveCats(setCatMode(CATS, mode, asOf()));
  track('category_mode', { mode });
  toast(t(`toast.catmode.${mode}`));
  refreshSheet();
  render({ keepScroll: true });
}
function opSheetHtml(E) {
  const op = E.src.find(E.id);
  if (!op) return sheetHead('');
  const info = categoryInfo(op, E.src.rules());
  const w = WD[weekday(op.date)];
  const canEdit = op.amount < 0 || op.type === 'refund';
  if (E.subEditing && !E.editing) return opSubHtml(op, info.id, E);
  if (!E.editing) {
    // «По типу магазина: продукты», без кода MCC
    const how = { mcc: t('cat.op.by_mcc', { category_lc: catName(info.id).toLowerCase() }), type: t('cat.op.by_type'), bank: t('cat.op.by_bank'), text: t('cat.op.by_text'), rule: t('cat.op.by_rule'), user: t('cat.op.by_user'), default: t('cat.op.by_default') }[info.source] || '';
    const catTxt = op.amount > 0 && op.type !== 'refund' ? catName('income') : catName(info.id);
    return `${sheetHead(esc(opTitle(op)))}<div class="op-big${op.amount > 0 ? ' pos' : ''}">${srub(op.amount)}</div>
<dl class="op-kv"><div><dt>${te('cat.op.date', { d: +op.date.slice(8, 10), month_gen: mon(op.date).gen, weekday: w.name })}</dt><dd>${esc(opSrcText(op))}</dd></div>
<div><dt>${te('cat.op.category')}</dt><dd><i class="cd" style="display:inline-block;width:10px;height:10px;border-radius:50%;margin-right:6px;background:${esc(catColor(info.id))}" aria-hidden="true"></i>${esc(catTxt)}</dd></div></dl>
<p class="sub">${esc(how)}</p>${canEdit ? `<div class="acts"><button class="btn sec full" type="button" data-act="op-edit" data-fk="op-edit">${te('cat.op.change')}</button></div>` : ''}${op.amount < 0 ? opExtraHtml(op, info.id, E) : ''}`;
  }
  const cur = E.cat || info.id;
  const allowed = ruleAllowed(op);
  const n = allowed ? E.src.scope(op) : 1;
  const radios = CATEGORIES.map((c) => `<button type="button" role="radio" aria-checked="${c.id === cur}" tabindex="${c.id === cur ? 0 : -1}" data-act="op-cat" data-cat="${c.id}" data-fk="opc|${c.id}"><i class="cd" style="background:${esc(c.color)}" aria-hidden="true"></i><span>${esc(catName(c.id))}</span><span class="rb" aria-hidden="true"></span></button>`).join('');
  // «ИП», «Самозанятый» — подпись общая для разных людей: правило — вместе с типом магазина, без него — одна операция
  const shared = sharedLabel(op);
  const remember = allowed
    ? `<button class="check" type="button" role="checkbox" aria-checked="${E.remember}" data-act="op-remember" data-fk="op-remember"><span class="bx" aria-hidden="true"></span><span>${te(shared ? 'cat.edit.remember_mcc' : 'cat.edit.remember', { shop: opTitle(op) })}<small style="display:block;font-size:12px;color:var(--muted);font-weight:600;margin-top:2px">${te('cat.edit.remember_hint', { n })}</small></span></button>`
    : `<p class="sub">${te(shared ? 'cat.edit.no_rule_shared' : 'cat.edit.no_rule', { shop: opTitle(op) })}</p>`;
  const changedCat = cur !== info.id;
  // пока выбрана текущая категория, переносить некуда: кнопка неактивна и говорит, что сделать
  const label = !changedCat ? t('cat.edit.pick_other') : allowed && E.remember && n > 1 ? t('cat.edit.save_all', { n, category: catName(cur) }) : t('cat.edit.save', { category: catName(cur) });
  return `${sheetHead(te('cat.edit.title'))}<p class="sub">${esc(opTitle(op))} · ${srub(op.amount)}</p>
<div class="cats-r" role="radiogroup" aria-labelledby="shTitle">${radios}</div><div class="op-foot">${remember}
<div class="sacts col"><button class="btn pri" type="button" data-act="op-save"${changedCat ? '' : ' disabled'}>${esc(label)}</button><button class="btn sec" type="button" data-act="op-cancel">${te('cat.edit.cancel')}</button></div></div>`;
}
function opSheet(id, src, opener) {
  const op = src.find(id);
  if (!op) return;
  track('operation_open', { source: op.source });
  const E = { id, src, editing: false, cat: null, remember: true };
  openSheet('op', () => opSheetHtml(E), opener, { data: E, onBack: () => { if (E.editing) { E.editing = false; E.cat = null; paintSheet({ focus: true }); return true; } return false; } });
}
function saveCategory() {
  const top = sheetTop();
  if (!top || top.kind !== 'op') return;
  const E = top.data;
  const op = E.src.find(E.id);
  if (!op || !E.cat) return;
  const info = categoryInfo(op, E.src.rules());
  if (E.cat === info.id) return;
  const scope = ruleAllowed(op) && E.remember ? 'all' : 'one';
  const n = scope === 'all' ? E.src.scope(op) : 1;
  const snap = E.src.snapshot ? E.src.snapshot() : null;
  E.src.save(op, E.cat, scope);
  track('category_changed', { from_cat: info.id, to_cat: E.cat, source: op.source, auto: info.source || 'default', scope });
  const to = E.cat;
  popSheet('saved');
  if (E.src.after) E.src.after();
  UI.catUndo = snap ? { src: E.src, snap, scope, n, source: op.source, mode: MODE } : null;
  toast(scope === 'all' && n > 1 ? t('toast.cat.all', { n, category: catName(to) }) : t('toast.cat.one', { category: catName(to) }), snap ? { label: t('common.restore'), act: 'cat-undo' } : null);
}
/** «Вернуть» из тоста: категории и правило — как до правки; после смены режима отменять нечего. */
function undoCategory() {
  const u = UI.catUndo;
  UI.catUndo = null;
  if (!u || u.mode !== MODE) return;
  u.src.restore(u.snap);
  track('category_undo', { source: u.source, scope: u.scope });
  toast(t(u.scope === 'all' && u.n > 1 ? 'toast.cat.undone_all' : 'toast.cat.undone'));
}

// ---------------------------------------------------------------------
// «Что видит банк и зачем», тема, «О приложении», «Ответ API», «Как банк выбирает предложения»
// ---------------------------------------------------------------------
function scoreHtml(screen) {
  const title = `<h2 class="score-t">${te('score.title')}</h2>`;
  if (isStatements()) return `${title}<p class="sub">${te('score.mode_off')}</p>`;
  const sc = scoringSignals(S);
  const cap = screen === 'panel' ? 'score.caption_panel' : 'score.caption_client';
  const inc = `${t('score.income.value', { p_on_time: sc.pOnTime, p_expected: sc.pExpected })}, ${sc.sumOk ? t('score.income.sum_ok') : t('score.income.sum_dev', { dev_pct: sc.devPct })}`;
  return `${title}<dl>
<div><dt>${te('score.obligations.label')}</dt><dd>${te('score.obligations.value', { confirmed: sc.confirmed, recognized: sc.recognized })}</dd></div>
<div><dt>${te('score.on_time.label')}</dt><dd>${sc.expected ? te('score.on_time.value', { on_time: sc.onTime, expected: sc.expected, pct: sc.pct }) : te('score.on_time.none')}</dd></div>
<div><dt>${te('score.income.label')}</dt><dd>${esc(inc)}</dd></div>
<div><dt>${te('score.cats.label')}</dt><dd>${te('score.cats.value')}</dd></div>
<div><dt>${te('score.ext.label')}</dt><dd>${te('score.ext.value')}</dd></div>
<div><dt>${te('score.st.label')}</dt><dd>${MS.api.statementOffers === true ? te('score.statements_on') : `${te('score.statements_off')} <button class="lnk" type="button" data-act="mydata" data-fk="score-data|${esc(screen)}">${te('score.statements_on_link')}</button>`}</dd></div></dl>
<p class="cap">${te(cap)}</p>`;
}
function themeSeg(where) {
  const cur = UI.theme || 'system';
  // «Яркая» и «Тёмная»: обе темы — в сине-голубой палитре, подпись под переключателем это говорит
  return `<div class="seg2" role="group" aria-label="${esc(t('aria.theme'))}" aria-describedby="themeHint-${where}">${['system', 'light', 'dark'].map((v) => `<button type="button" data-act="theme" data-v="${v}" aria-pressed="${cur === v}" data-fk="theme|${where}|${v}">${te(`settings.theme.${v}`)}</button>`).join('')}</div><p class="theme-h" id="themeHint-${where}">${te('settings.theme.hint')}</p>`;
}
/**
 * «Ещё что попробовать»: только то, чего нет в «Что посмотреть за 3 минуты» (нехватка, выписка, клиент с запасом
 * и «Мои данные» — там): найденные платежи, пока они есть, и правка категории «для всех».
 */
function tryItems() {
  if (NO_HINTS) return [];
  const items = [];
  if (S && O && foundList(S).length) items.push(t('try.found'));
  items.push(t('try.category'));
  return items;
}
/** Одна раскрывающаяся строка «Ещё что попробовать» — в панели ПК и в «О приложении»; свёрнута, пока её не открыли. */
function tryMoreHtml(where) {
  const items = tryItems();
  if (!items.length) return '';
  const id = `tryL-${where}`;
  const open = !!UI.tryOpen;
  return `<div class="try-more${where === 'panel' ? ' pblock glass' : ''}"><button class="try-t" type="button" data-act="try-toggle" aria-expanded="${open}" aria-controls="${id}" data-fk="try|${where}"><span>${te('try.more')}</span>${ICON.chev}</button><ul class="try" id="${id}"${open ? '' : ' hidden'}>${items.map((x) => `<li>${esc(x)}</li>`).join('')}</ul></div>`;
}

// ---------------------------------------------------------------------
// «Что посмотреть за 3 минуты»: четыре экрана демо-клиента, каждый открывается внутри приложения, без сети.
// На сессиях юзабилити-теста блок скрывает параметр адреса ?hints=0.
// ---------------------------------------------------------------------
const TOUR = ['gap', 'buy', 'statement', 'reserve', 'data'];
function tourHtml(where) {
  if (NO_HINTS) return '';
  const items = TOUR.map((k, i) => `<li><button class="tour-b" type="button" data-act="tour" data-v="${k}" data-fk="tour|${where}|${k}"><span class="tn" aria-hidden="true">${i + 1}</span><span class="tt">${te(`tour.${k}`)}</span>${ICON.chev}</button></li>`).join('');
  return `<section class="tour${where === 'panel' ? ' pblock glass' : ''}" aria-labelledby="tourT-${where}"><h2 id="tourT-${where}">${te('tour.title')}</h2><ol class="tour-l">${items}</ol></section>`;
}
function tourGo(k, opener) {
  if (UI.loading || !TOUR.includes(k)) return;
  track('tour_open', { item: k });
  // все четыре экрана — у демо-клиента: из «Мои выписки» сначала возвращаемся к нему, экран — после загрузки
  if (MODE !== 'api') { UI.afterLoad = () => tourRun(k, null); setMode('api', { quiet: true }); return; }
  tourRun(k, opener);
}
function tourRun(k, opener) {
  closeSheets('tour');
  if (k === 'data') {
    mydataSheet(opener);
    // «Удалить всё» — внизу листа: прокручиваем к нему, фокус остаётся на заголовке листа
    requestAnimationFrame(() => { const el = $('sheet').querySelector('.md-del'); if (el) el.scrollIntoView({ block: 'nearest', behavior: reduceMotion() ? 'auto' : 'smooth' }); });
    return;
  }
  if (k === 'statement') {
    // пример уже в календаре — показываем его в «Счетах»; иначе — разбор примера и отчёт «Что мы удалили»
    if ((S.accounts || []).some((a) => a.sample)) { setView('accounts'); return; }
    openImport('tour', opener);
    useSample();
    return;
  }
  if (k === 'reserve') { setReserve(true); scnGoto(); return; }
  if (k === 'buy') {
    // план покупки у клиента с запасом: коляска 50 000 ₽ к 10 декабря — сначала бесплатное, затем, с согласием на
    // предложения, кредит под план с суммой, сроком и переплатой в рублях
    setReserve(true);
    if (UI.view !== 'month') setView('month');
    buyOpen('home', '', opener);
    if (!BUY) return;
    Object.assign(BUY, { what: t('tour.buy.what'), amount: '50000', date: `${YEAR}-12-10` });
    // поля формы — те же значения: «Посчитать» читает их из формы
    for (const [id, v] of [['bWhat', BUY.what], ['bAmt', BUY.amount], ['bDate', BUY.date]]) { const el = $(id); if (el) el.value = v; }
    buyCalc();
    return;
  }
  // нехватка до зарплаты — у клиента без запаса: к разделу первой нехватки в «Что можно сделать»
  setReserve(false);
  if (UI.view !== 'month') setView('month');
  if (UI.month !== curMonth()) goMonth(curMonth(), 'arrows');
  goGap(UI.verdict);
}
function aboutSheet(opener) {
  if (!isStatements()) track('scoring_block_view', { screen: 'about' });
  openSheet('about', () => {
    const demo = !isStatements();
    let html = `${sheetHead(te('about.title'))}<p class="sub">${te('about.text1')}</p>`;
    html += `<p class="sub" style="margin-top:8px">${demo ? te('about.text2', { gross: num(ctx.gross), as_of_full: fullDate(ctx.asOf) }) : te('about.text_statements', { today: fullDate(TODAY) })}</p>`;
    html += tourHtml('about');
    // переключатель режима — здесь и в левой панели ПК, а не в «Счетах»
    html += `<div class="lbl" style="margin:14px 0 2px">${te('about.mode.label')}</div>${modeSegHtml('about')}<p class="sub" style="margin-top:6px">${esc(modeHint())}</p>`;
    html += `<div class="acts">${demo ? `<button class="btn sec" type="button" data-act="api-sheet" data-fk="about-api">${te('about.api_btn')}</button>` : ''}<button class="btn sec" type="button" data-act="mydata" data-fk="about-data">${te('about.data')}</button></div>`;
    if (demo) html += `<section class="md-sec"><h3>${te('scn.demo.section')}</h3>${whatifSwitch('about')}</section>`;
    if (demo) html += `<section class="card glass score" style="margin-top:14px">${scoreHtml('about')}</section>`;
    html += tryMoreHtml('about');
    html += `<section class="card glass counter" style="margin-top:12px" aria-label="${esc(t('aria.counter', { n: EV.length }))}"><h2 class="score-t">${te('panel.counter.title')}</h2><div id="aboutCounterIn">${counterHtml()}</div><details class="cjournal"><summary>${te('panel.counter.journal')}</summary><div id="aboutTechIn">${techHtml()}</div></details><p class="note">${te('panel.counter.note')}</p></section>`;
    html += `<div class="lbl" style="margin:6px 0 6px">${te('settings.theme.label')}</div>${themeSeg('about')}`;
    html += `<h3>${te('about.install')}</h3><p class="sub">${te('about.install.android')}</p><p class="sub" style="margin-top:6px">${te('about.install.pc')}</p>`;
    if (UI.installEvt) html += `<div class="acts"><button class="btn sec" type="button" data-act="pwa-install">${te('about.install_pwa')}</button></div>`;
    html += `<div class="acts"><button class="lnk" type="button" data-act="onb-again">${te('onb.again')}</button><button class="lnk" type="button" data-act="licenses" data-fk="about-licenses">${te('about.licenses')}</button></div>`;
    html += `<p class="dnote">${te('about.note')}</p><button class="btn pri full" type="button" data-act="sheet-close" style="margin-top:12px">${te('about.ok')}</button>`;
    return html;
  }, opener);
}
/** Подписи библиотек в «Лицензиях открытого ПО»: код из <template id="licenses"> → ключи copy.md (раздел 8.4). */
const LICENSE_KEYS = { pdfjs: ['about.licenses.pdfjs', 'about.licenses.pdfjs_text'], manrope: ['about.licenses.manrope', 'about.licenses.manrope_text'] };
/**
 * «Лицензии открытого ПО» (Apache-2.0 у pdf.js, SIL OFL 1.1 у Manrope): тексты встроены сборкой в <template id="licenses">,
 * поэтому лист работает без сети и в APK. Текст лицензии вставляется только через esc().
 */
function licensesSheet(opener) {
  const tpl = $('licenses');
  const items = tpl && tpl.content ? [...tpl.content.querySelectorAll('pre[data-lib]')].filter((p) => LICENSE_KEYS[p.dataset.lib]) : [];
  openSheet('licenses', () => {
    let html = `${sheetHead(te('about.licenses.title'))}<p class="sub">${te('about.licenses.sub')}</p>`;
    for (const pre of items) {
      const [name, text] = LICENSE_KEYS[pre.dataset.lib];
      html += `<section class="md-sec lic" data-lib="${esc(pre.dataset.lib)}"><h3>${te(name, { version: pre.dataset.version || '' })}</h3><p>${te(text)}</p>`
        + `<details><summary>${te('about.licenses.full')}${ICON.chev}</summary><pre class="lic-text">${esc(pre.textContent)}</pre></details></section>`;
    }
    return `${html}<button class="btn pri full" type="button" data-act="sheet-close" style="margin-top:12px">${te('common.ok')}</button>`;
  }, opener);
}
const apiText = () => JSON.stringify(API_JSON, null, 2);
const apiSub = () => t('api.sub', { tx_count: API_JSON.transactions.length, as_of: fdate(API_JSON.meta.as_of) });
function apiSheet(opener) {
  track('api_json_open');
  openSheet('api', () => `${sheetHead(te('api.title'))}<p class="sub">${esc(apiSub())}</p><pre class="json" tabindex="0">${esc(apiText())}</pre><button class="btn pri full" type="button" data-act="sheet-close" style="margin-top:12px">${te('api.close')}</button>`, opener);
}
function ruleSheet(opener) {
  openSheet('rule', () => `${sheetHead(te('offers.rule_link'))}<p>${te('offers.rule')}</p><p>${te('offers.rule_no_free')}</p><p>${te('offers.rule_more')}</p>
<div class="acts"><button class="btn sec" type="button" data-act="mydata" data-fk="rule-data">${te('about.data')}</button><button class="btn pri" type="button" data-act="sheet-close">${te('common.ok')}</button></div>`, opener);
}

// ---------------------------------------------------------------------
// Импорт выписки другого банка (4.7): один лист с шагами
// А — согласие, Б — получить файл, В — пароль, Г — разбор, Д — отчёт, Е — «Операции из выписки» (лист поверх).
// Пока клиент не нажал «Добавить в календарь», ничего не сохраняется: байты файла и результат — только в IMP.
// Имя файла не показывается и не хранится (П-2): от него берётся только тип.
// ---------------------------------------------------------------------
let IMP = null;
const STAGES = ['read', 'table', 'rows', 'redact', 'check'];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function fileKind(mime, name) {
  const m = String(mime || '').toLowerCase().split(';')[0].trim();
  const ext = String(name || '').toLowerCase().split('.').pop();
  if (m === 'application/pdf' || ext === 'pdf') return 'pdf';
  if (['text/csv', 'text/plain', 'application/csv', 'text/comma-separated-values', 'application/vnd.ms-excel'].includes(m) || ext === 'csv') return 'csv';
  return 'other';
}
const viaPlatform = () => (PLATFORM === 'android' ? 'android' : PLATFORM === 'pwa' ? 'pwa' : 'web');
/** Операции, с которыми модуль разбора сверяет повторы: банк демо-клиента и уже добавленные выписки (4.7.9). */
function knownOpsFor() {
  const out = [];
  if (!isStatements()) for (const t0 of S.ctx.transactions) out.push({ id: t0.id, date: t0.date, amount: t0.amount, counterparty: t0.counterparty, mcc: t0.mcc ?? null, type: t0.type });
  for (const o of S.stOps || []) out.push({ id: o.id, date: o.date, amount: o.amount, counterparty: o.counterparty, mcc: o.mcc ?? null, type: o.type, ownTransfer: o.ownTransfer });
  return out;
}

function openImport(entry, opener) {
  if (UI.loading) return;
  if (sheetOpen('import')) return;
  closeSheets();
  IMP = { entry, step: hasStatementConsent() ? 'get' : 'consent', file: null, how: false, waiting: false, noShell: !NATIVE, reminder: hasStatementConsent(), run: 0, rules: [], on: {}, more: false, filter: 'all' };
  track('statement_import_open', { entry, mode: modeCode(), platform: PLATFORM });
  openSheet('import', importHtml, opener, { onClose: importClosed, onBack: importBack });
}
function paintImport(focus = true) { if (sheetTop() && sheetTop().kind === 'import') paintSheet({ focus }); }
function setStep(step, focus = true) { if (!IMP) return; IMP.step = step; paintImport(focus); }
/** Закрытие листа импорта: что не добавлено — не сохраняется; событие отмены — по шагу (4.7.1–4.7.8). */
function importClosed(reason) {
  const I = IMP;
  IMP = null;
  flushQueuedShared();
  if (!I || reason === 'added') { onbAfterImport(); return; }
  const via = I.file ? I.file.via : null;
  if (I.step === 'consent' || I.step === 'get') {
    track('statement_import_cancel', { stage: 'request' });
    if (I.file) toast(t('toast.import.discarded'));
  } else if (I.step === 'password') {
    track('statement_import_password', { result: 'cancel' });
    track('statement_import_error', { code: 'encrypted', via });
    track('statement_import_cancel', { stage: 'password' });
    toast(t('toast.import.discarded'));
  } else if (I.step === 'progress') {
    I.cancelled = true;
    track('statement_import_cancel', { stage: 'file' });
    toast(t('toast.import.discarded'));
  } else if (I.step === 'report') {
    track('statement_import_cancel', { stage: 'report' });
    toast(t('toast.import.discarded'));
  } else if (I.step === 'error') track('statement_import_cancel', { stage: 'error' });
  if (I.file) I.file.bytes = null;
  onbAfterImport();
}
/** «Назад» (Esc, кнопка Android): шаг назад; true — обработано, false — закрыть лист. */
function importBack() {
  if (!IMP) return false;
  if (IMP.step === 'password') {
    track('statement_import_password', { result: 'cancel' });
    track('statement_import_error', { code: 'encrypted', via: IMP.file ? IMP.file.via : null });
    IMP.file = null;
    setStep('get');
    return true;
  }
  if (IMP.step === 'progress') {
    IMP.cancelled = true;
    IMP.run += 1;
    track('statement_import_cancel', { stage: 'file' });
    IMP.file = null;
    setStep('get');
    return true;
  }
  if (IMP.step === 'error') { IMP.file = null; setStep(hasStatementConsent() ? 'get' : 'consent'); return true; }
  return false;
}

// --- шаги А и Б ---
function fileBox(f) {
  return `<div class="filebox">${ICON.file}<span>${te('import.file.received', { kind: kindName(f.kind) || f.kind.toUpperCase(), size: fsize(f.size) })}</span></div>`;
}
function stepsList() {
  return `<ol class="steps-l"><li>${te('import.pc.step1')}</li><li>${te('import.pc.step2')}</li><li>${te('import.pc.step3')}</li></ol>`;
}
const sampleLink = () => (isStatements() ? '' : `<div><button class="lnk" type="button" data-act="imp-sample" data-fk="imp-sample">${te('import.btn.sample')}</button></div><p class="legal" style="margin:0">${te('import.sample_note')}</p>`);
function consentHtml() {
  const f = IMP.file;
  const accept = f ? 'import.consent.accept_shared' : NATIVE ? 'import.consent.accept_bank' : 'import.consent.accept_pick';
  // «Мои выписки»: данных банка нет — клиент добавляет выписку своего банка, а не «другого»
  const own = isStatements() ? '_own' : '';
  // текст согласия — сразу под лидом: на первом экране листа его не закрывает полоса кнопок
  let html = `${sheetHead(te(`import.consent.title${own}`), t('aria.import_close'))}<p>${te(`import.consent.lead${own}`)}</p>
<p class="legal legal-c">${te('import.consent.legal')}</p>
<div class="shield"><div class="sh-t">${ICON.shield}<span>${te('mydata.where.title')}</span></div><ul>
<li>${te('import.consent.local')}</li><li>${te('import.consent.remove')}</li><li>${te('import.consent.keep')}</li><li>${te(isStatements() ? 'import.consent.bank_own' : 'import.consent.bank')}</li><li>${te('import.consent.delete_one')}</li></ul></div>
<p class="own">${te('import.consent.own')}</p>`;
  if (f) html += fileBox(f);
  html += `<div class="links" style="padding:0"><button class="lnk" type="button" data-act="mydata" data-fk="imp-more">${te('import.consent.more')}</button>${!NATIVE && !f ? `<button class="lnk" type="button" data-act="imp-how" aria-expanded="${IMP.how}" data-fk="imp-how">${te('import.btn.how')}</button>` : ''}</div>`;
  if (IMP.how && !f) html += stepsList();
  // кнопки согласия и «Попробовать на примере» — закреплённой полосой внизу листа: видны без прокрутки
  html += `<div class="op-foot"><div class="sacts col"><button class="btn pri" type="button" data-act="imp-consent" data-fk="imp-consent">${te(accept)}</button><button class="btn sec" type="button" data-act="imp-decline">${te('import.consent.decline')}</button></div>${f ? '' : sampleLink()}</div>`;
  return html;
}
function getHtml() {
  const reminder = IMP.reminder ? `<p class="sub">${te('import.reminder')}</p>` : '';
  if (NATIVE && !IMP.noShell) {
    // Android: системный выбор приложения банка открыт или будет открыт кнопкой (4.7.2)
    let html = `${sheetHead(te(IMP.waiting ? 'import.wait.title' : 'import.title'), t('aria.import_close'))}`;
    if (IMP.waiting) html += `<p>${te('import.wait.text')}</p>${reminder}<div class="sacts col"><button class="btn sec" type="button" data-act="imp-pick" data-fk="imp-pick">${te('import.btn.pick')}</button></div><div><button class="lnk" type="button" data-act="imp-bank" data-fk="imp-bank">${te('import.btn.open_again')}</button></div>`;
    else html += `${reminder}<div class="sacts col"><button class="btn pri" type="button" data-act="imp-bank" data-fk="imp-bank">${te('import.btn.open_bank')}</button><button class="btn sec" type="button" data-act="imp-pick" data-fk="imp-pick">${te('import.btn.pick')}</button></div>`;
    return html + `<p class="legal">${te('import.formats')}</p>${sampleLink()}`;
  }
  let html = `${sheetHead(te('import.title'), t('aria.import_close'))}${reminder}`;
  html += `<button class="drop" type="button" data-act="imp-pick" id="impDrop" aria-label="${esc(t('aria.drop'))}">${te('import.drop')}</button>`;
  html += `<div class="sacts col"><button class="btn pri" type="button" data-act="imp-pick" data-fk="imp-pick">${te('import.btn.pick')}</button></div><p class="legal" style="text-align:center;margin-top:6px">${te('import.formats')}</p>`;
  html += `<div><button class="lnk" type="button" data-act="imp-how" aria-expanded="${IMP.how || NATIVE}" data-fk="imp-how">${te('import.btn.how')}</button></div>`;
  if (IMP.how || NATIVE) html += stepsList();
  return html + sampleLink();
}
function acceptImportConsent() {
  CONSENT.statement_processing = { value: true, version: CONSENT_VERSION, date: TODAY, stored: false };
  track('consent_changed', { consent: 'statement_processing', value: true, where: 'import' });
  persist();
  IMP.reminder = false;
  if (IMP.file) { startParse(); return; }
  if (NATIVE && !IMP.noShell) { requestBank(); return; }
  setStep('get');
  openPicker();
}
function requestBank() {
  const ok = openBankApps();
  if (ok) track('statement_import_request', { platform: 'android' });
  IMP.waiting = ok;
  IMP.noShell = !ok;
  setStep('get');
}
function openPicker() {
  const inp = $('fileIn');
  inp.accept = FILE_ACCEPT;
  inp.value = '';
  try { inp.click(); } catch (e) { /* окно выбора файла недоступно — кнопка остаётся на экране */ }
}
function toggleHow() {
  IMP.how = !IMP.how;
  if (IMP.how) track('statement_import_request', { platform: viaPlatform() });
  refreshSheet();
}

// --- файл пришёл: выбор, перетаскивание, «Поделиться», пример ---
function gotFile(f, via) {
  if (!IMP) return;
  const kind = fileKind(f.mime, f.name);
  const size = f.size || (f.bytes ? f.bytes.length : 0);
  track('statement_import_file', { via, kind, size_kb: sizeBand(size) });
  if (kind === 'other') { importError('type', null, via); return; }
  IMP.file = { bytes: f.bytes, mime: f.mime, size, kind, via };
  if (via !== 'sample' && !hasStatementConsent()) { setStep('consent'); return; }
  startParse();
}
function bridgeError(err, via) {
  const code = err && err.code === 'too_large' ? 'too_large' : 'read';
  if (!IMP) return;
  track('statement_import_file', { via, kind: 'other', size_kb: null });
  importError(code, null, via);
}
function pickedFile(file, via) {
  if (!file) return;
  if (!IMP) openImport(via === 'drop' ? 'drop' : 'accounts', null);
  if (!IMP || ['progress', 'report'].includes(IMP.step)) return;
  readPickedFile(file).then((f) => gotFile(f, via), (err) => bridgeError(err, via));
}
/** Встроенный пример сюжета (только демо-клиент): тот же путь, что у настоящего файла. */
function sampleFile() {
  const el = $('statement-samples');
  if (!el) return null;
  let list = [];
  try { list = JSON.parse(el.textContent); } catch (e) { return null; }
  const s = list.find((x) => x.mime === 'application/pdf') || list[0];
  if (!s || !s.b64) return null;
  const bin = atob(s.b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return { bytes, mime: s.mime, size: bytes.length, name: s.file };
}
function useSample() {
  if (!IMP || isStatements()) return;
  const f = sampleFile();
  if (!f) { importError('read', null, 'sample'); return; }
  gotFile(f, 'sample');
}

// --- шаг Г: разбор с этапами ---
function stagesHtml() {
  const S0 = IMP.stages || {};
  if (!Object.keys(S0).length) return `<div class="pbar" aria-hidden="true"><i></i></div><ul class="stages">${STAGES.map((s) => `<li><span class="si" aria-hidden="true"></span>${esc(stageText(s))}</li>`).join('')}</ul>`;
  return `<ul class="stages">${STAGES.map((s) => {
    const st = S0[s] || 'wait';
    return `<li class="${st === 'wait' ? '' : st}" aria-label="${esc(t('aria.import_step', { stage: stageText(s), state: t(`aria.state_${st}`) }))}"><span class="si" aria-hidden="true"></span>${esc(stageText(s))}</li>`;
  }).join('')}</ul>`;
}
const stageText = (s) => (s === 'rows' ? t('import.progress.rows', { n: IMP.rowsN || 0 }) : t(`import.progress.${s}`));
function progressHtml() {
  const f = IMP.file;
  return `${sheetHead(te('import.progress.title'), t('aria.import_close'))}<div class="filebox">${ICON.file}<span>${te('import.progress.file', { kind: kindName(f.kind), size: fsize(f.size) })}</span></div>
<div id="impStages" aria-live="polite">${stagesHtml()}</div><p class="sub">${te('import.progress.note')}</p>
<div class="sacts col"><button class="btn sec" type="button" data-act="imp-cancel">${te('import.progress.cancel')}</button></div>`;
}
function onStage(run, stage, info) {
  if (!IMP || IMP.run !== run) return;
  const i = STAGES.indexOf(stage);
  if (i < 0) return;
  IMP.stages = IMP.stages || {};
  STAGES.forEach((s, k) => { IMP.stages[s] = k < i ? 'done' : k === i ? 'run' : IMP.stages[s] === 'done' ? 'done' : 'wait'; });
  if (stage === 'rows' && info && Number.isFinite(info.n)) IMP.rowsN = info.n;
  const box = $('impStages');
  if (box) box.innerHTML = stagesHtml();
}
async function startParse(password) {
  if (!IMP || !IMP.file || !IMP.file.bytes) return;
  const run = ++IMP.run;
  IMP.cancelled = false;
  IMP.stages = {};
  IMP.rowsN = 0;
  setStep('progress');
  const t0 = performance.now();
  const f = IMP.file;
  // «Мои выписки»: операции позже даты устройства не добавляются (deviceToday, контракт разбора 3.1.0); у демо-клиента
  // «сегодня» — дата данных, а граница будущего — более поздняя из неё и часов устройства
  const when = isStatements() ? { today: asOf(), deviceToday: TODAY } : { today: asOf() };
  const res = await importStatement({ bytes: f.bytes, mime: f.mime, name: `statement.${f.kind}` }, { ...when, knownOps: knownOpsFor(), password: password || undefined, onProgress: (s, i) => onStage(run, s, i) });
  const ms = Math.round(performance.now() - t0);
  // минимальное время показа этапов — 500 мс, чтобы экран не мигал (4.7.4)
  if (ms < 500) await sleep(500 - ms);
  if (!IMP || IMP.run !== run || IMP.cancelled) return;
  if (!res || !res.ok) { parseFailed((res && res.error) || { code: 'not_supported', reason: 'internal' }, password); return; }
  if (password) track('statement_import_password', { result: 'ok' });
  for (const s of STAGES) IMP.stages[s] = 'done';
  IMP.result = res;
  IMP.ms = ms;
  // байты больше не нужны: результат разбора — без файла и без шапки выписки
  f.bytes = null;
  showReport();
}
function parseFailed(err, password) {
  const code = err.code;
  if (code === 'encrypted') {
    IMP.pwWrong = err.reason === 'encrypted_wrong' || !!password;
    if (IMP.pwWrong) track('statement_import_password', { result: 'wrong' });
    setStep('password');
    return;
  }
  importError(code, err.reason || null, IMP.file ? IMP.file.via : null);
}
/** Ошибка импорта (4.7.8): байты сразу удаляются из памяти; коды интерфейса и моста — тем же событием. */
function importError(code, reason, via) {
  if (!IMP) return;
  const p = { code, via: via || null };
  if (reason) p.reason = reason;
  track('statement_import_error', p);
  if (IMP.file) IMP.file.bytes = null;
  IMP.file = null;
  IMP.err = { code, reason };
  setStep('error');
}
const ERR_KEYS = { not_supported: 1, no_text_layer: 1, no_table: 1, too_large: 1, empty: 1, type: 1, read: 1, already: 1 };
function errorHtml() {
  const { code, reason } = IMP.err;
  const key = code === 'not_supported' && ['damaged', 'currency', 'engine', 'internal'].includes(reason) ? reason : ERR_KEYS[code] ? code : 'internal';
  let html = `<div class="ico-big" aria-hidden="true">${ICON.warn}</div>${sheetHead(te(`import.err.${key}.title`), t('aria.import_close'))}<p>${te(`import.err.${key}.text`)}</p>`;
  const b = [];
  if (code === 'already') b.push(`<button class="btn pri" type="button" data-act="sheet-close" data-autofocus>${te('common.close')}</button>`);
  else if (code === 'read') b.push(`<button class="btn pri" type="button" data-act="imp-pick" data-autofocus>${te('import.btn.pick')}</button>`, `<button class="btn sec" type="button" data-act="sheet-close">${te('common.close')}</button>`);
  else {
    b.push(`<button class="btn pri" type="button" data-act="imp-other" data-autofocus>${te('import.btn.other')}</button>`);
    if (code === 'no_text_layer' || code === 'no_table') b.push(`<button class="btn sec" type="button" data-act="imp-how-err">${te('import.btn.how')}</button>`);
    if (code === 'not_supported' && !reason && !isStatements()) b.push(`<button class="btn sec" type="button" data-act="imp-sample">${te('import.btn.sample')}</button>`);
  }
  return `${html}<div class="sacts col">${b.join('')}</div>`;
}

// --- шаг В: пароль ---
function passwordHtml() {
  return `${sheetHead(te('import.password.title'), t('aria.import_close'))}<p>${te('import.password.text')}</p><form id="pwForm" novalidate autocomplete="off">
<div class="fld"><label for="pwIn">${te('import.password.label')}</label><div class="pw"><input id="pwIn" type="password" autocomplete="off" autocapitalize="off" spellcheck="false" aria-describedby="pwErr"${IMP.pwWrong ? ' aria-invalid="true"' : ''} data-autofocus><button class="show" type="button" data-act="pw-show" aria-pressed="false" aria-label="${esc(t('aria.password_show'))}">${te('import.password.show')}</button></div>
<div class="ferr" id="pwErr" role="alert">${IMP.pwWrong ? te('err.import.password') : ''}</div></div>
<button class="btn pri full" type="submit">${te('import.password.btn')}</button></form><div><button class="lnk" type="button" data-act="imp-other">${te('import.btn.other')}</button></div>`;
}
function submitPassword() {
  const inp = $('pwIn');
  const v = inp.value;
  // пароль не сохраняется: поле очищается сразу, значение живёт только до вызова разбора (П-7)
  inp.value = '';
  if (!v) { $('pwErr').textContent = t('err.import.password_empty'); inp.setAttribute('aria-invalid', 'true'); track('form_error', { form: 'password', field: 'password' }); inp.focus(); return; }
  startParse(v);
}

// --- шаг Д: отчёт «Выписка разобрана» ---
function showReport() {
  const r = IMP.result;
  const plan = planImport(S, r);
  if (plan.already) { importError('already', null, IMP.file ? IMP.file.via : null); return; }
  IMP.plan = plan;
  const mask = r.statement.accountMask || null;
  IMP.ops = r.operations.map((o) => ({ ...o, source: 'statement', mask }));
  IMP.on = {};
  for (const c of r.recurring || []) IMP.on[recurringIdFor(plan.accountId, c)] = c.confidence >= RULES.recurringOn;
  IMP.more = false;
  const ch = r.checks;
  track('statement_import_parsed', {
    layout: r.statement.layout || null, pages: r.statement.pages ?? null, rows_parsed: ch.rowsParsed, rows_skipped: ch.rowsSkipped,
    totals_match: ch.totalsMatch ?? null, balance_chain: ch.balanceChain ?? null, duplicates: ch.duplicates || 0,
    redacted: (r.redaction && r.redaction.total) || 0, recurring: (r.recurring || []).length, ms: IMP.ms || 0,
  });
  setStep('report');
}
function recCandidates() {
  const r = IMP.result;
  const list = [...(r.recurring || [])];
  list.sort((a, b) => (a.amount > 0) !== (b.amount > 0) ? (a.amount > 0 ? -1 : 1) : Math.abs(b.amount) - Math.abs(a.amount));
  return list;
}
function recSwitch(c) {
  const rid = recurringIdFor(IMP.plan.accountId, c);
  const on = !!IMP.on[rid];
  const name = c.title || c.counterparty || '';
  const d = c.dayOfMonth || +String(c.lastDate || '').slice(8, 10) || '';
  const line = c.amount > 0 ? t('import.report.new.income', { name, d, amount: num(Math.abs(c.amount)) }) : t('import.report.new.payment', { name, d, amount: num(Math.abs(c.amount)) });
  const dates = (c.dates || []).slice(-3).map(fdate).join(', ');
  const proof = t('import.report.new.proof', { count: c.occurrences || (c.dates || []).length, dates });
  const likely = c.confidence < RULES.recurringOn ? ` <span class="chip wr">${te('import.report.new.likely')}</span>` : '';
  return `<button class="switch" type="button" role="switch" aria-checked="${on}" data-act="imp-rec" data-id="${esc(rid)}" data-fk="rec|${esc(rid)}" aria-label="${esc(t('aria.recurring_toggle', { name }))}"><span class="st">${esc(line)}<small><span class="chip na">${te(`import.kind.${c.kind}`)}</span>${likely} ${esc(proof)}</small></span><span class="knob" aria-hidden="true"></span></button>`;
}
const SKIP_REASONS = ['future', 'currency', 'zero'];
function reportHtml() {
  const r = IMP.result, st = r.statement, ch = r.checks, plan = IMP.plan;
  const mask = st.accountMask;
  const incomeN = r.operations.filter((o) => o.amount > 0).length, expenseN = r.operations.filter((o) => o.amount < 0).length;
  let html = `${sheetHead(te('import.report.title'), t('aria.import_close'))}<p class="sub">${esc(mask ? t('import.report.account', { mask }) : t('import.report.account_nomask'))}</p>`;
  html += `<p>${te('import.report.summary', { ops: r.operations.length, from: fdate(st.periodFrom), until: fdate(st.periodTo), income_n: incomeN, expense_n: expenseN })}</p>`;
  html += `<div class="tiles"><div class="tile"><div class="lbl">${te('import.report.income_label')}</div><b class="pos">${te('import.report.income_sum', { amount: num(ch.incomeTotal) })}</b></div><div class="tile"><div class="lbl">${te('import.report.expense_label')}</div><b>${te('import.report.expense_sum', { amount: num(ch.expenseTotal) })}</b></div></div>`;
  // сверка с итогами выписки
  if (ch.totalsMatch === true) html += `<div class="chk"><span class="ci" aria-hidden="true">✓</span><p>${te('import.report.check.ok')}</p></div>`;
  else if (ch.totalsMatch === false) {
    const diff = Math.abs((ch.declaredIncomeTotal ?? ch.incomeTotal) - ch.incomeTotal) + Math.abs((ch.declaredExpenseTotal ?? ch.expenseTotal) - ch.expenseTotal);
    html += `<div class="chk warn" role="alert"><span class="ci" aria-hidden="true">!</span><p>${te('import.report.check.diff', { amount: num(diff) })}</p></div>`;
  } else if (ch.balanceChain === true) html += `<div class="chk"><span class="ci" aria-hidden="true">✓</span><p>${te('import.report.check.chain')}</p></div>`;
  // итогов нет, а остатки на начало и конец периода с операциями не сходятся — то же предупреждение, что у итогов
  else if (ch.balanceChain === false) html += `<div class="chk warn" role="alert"><span class="ci" aria-hidden="true">!</span><p>${te('import.report.check.chain_diff')}</p></div>`;
  else html += `<div class="chk none"><span class="ci" aria-hidden="true">–</span><p>${te('import.report.check.none')}</p></div>`;
  // пропущенные строки — по причинам из разбора (checks.skippedReasons): дата позже сегодняшней, другая валюта, нулевая
  // сумма; остальные — «не удалось разобрать»
  const why = ch.skippedReasons || {};
  let skippedOther = ch.rowsSkipped || 0;
  for (const k of SKIP_REASONS) {
    if (!(why[k] > 0)) continue;
    skippedOther -= why[k];
    html += `<p class="sub">${te(`import.report.skipped_${k}`, { n: why[k] })}</p>`;
  }
  if (skippedOther > 0) html += `<p class="sub">${te('import.report.skipped', { n: skippedOther })}</p>`;
  // «Что мы удалили»: виды и количество, без значений (П-6)
  const removed = ((r.redaction && r.redaction.removed) || []).filter((x) => x.count > 0);
  html += `<div class="shield"><div class="sh-t">${ICON.shield}<span>${te('import.report.removed.title')}</span></div>`;
  if (removed.length) {
    // компактный список в два столбца «что — сколько»: тот же текст строки, разделённый по тире
    const cell = (x) => {
      const row = t('import.report.removed.row', { label: t(`import.removed.${x.type}`), n: x.count });
      const i = row.indexOf(' — ');
      return i > 0 ? `<li><span>${esc(row.slice(0, i))}</span><span class="n" aria-hidden="true">—</span><span class="c">${esc(row.slice(i + 3))}</span></li>` : `<li><span>${esc(row)}</span></li>`;
    };
    html += `<p class="sub" style="margin:0">${te('import.report.removed.lead')}</p><ul class="removed two">${removed.map(cell).join('')}</ul><p class="sub" style="margin:0">${te('import.report.removed.rest')}</p>`;
  } else html += `<p class="sub" style="margin:0">${te('import.report.removed.none')}</p>`;
  html += `<p class="sub" style="margin:0">${te('import.report.kept', { mask: mask || '' }, mask ? undefined : (s) => s.replace(/ и последние 4 цифры счёта \{mask\}/, ''))}</p></div>`;
  // «Новое в календаре»: регулярные поступления и платежи с переключателями
  html += `<h3>${te('import.report.new.title')}</h3>`;
  const cands = recCandidates();
  if (!cands.length) html += `<p class="sub">${te('import.report.new.none')}</p>`;
  else {
    const shown = IMP.more ? cands : cands.slice(0, 3);
    html += `<div class="newl">${shown.map(recSwitch).join('')}</div>`;
    if (!IMP.more && cands.length > 3) html += `<button class="lnk" type="button" data-act="imp-more" data-fk="imp-more-rec">${te('import.report.new.more', { n: cands.length - 3 })}</button>`;
  }
  const low = r.operations.filter((o) => o.confidence < LOW_CONFIDENCE).length;
  if (plan.dup > 0) html += `<p class="sub">${te('import.report.dup', { n: plan.dup })}</p>`;
  if (low > 0) html += `<p class="sub">${te('import.report.low', { n: low })}</p>`;
  if (plan.newOnly) html += `<p class="sub">${te('import.report.new_only', { n: plan.added, all_n: plan.total })}</p>`;
  // «Мои выписки»: по этой выписке (вместе с прежними) прогноз без выплат — та же подсказка, что в блоке 1, до кнопки «Добавить»
  const thin = isStatements() ? statementsThin(addStatement(S, r, { plan, on: IMP.on, imported: asOf() })) : null;
  if (thin) html += `<div class="chk none"><span class="ci" aria-hidden="true">i</span><p>${esc(thinText(thin, 'import.report.thin_short', 'import.report.thin_income'))}</p></div>`;
  if (!isStatements()) {
    html += `<p class="legal">${te('import.report.demo_note')}</p>`;
    if (IMP.file && IMP.file.via !== 'sample') html += `<button class="lnk" type="button" data-act="imp-to-statements">${te('import.report.to_statements')}</button>`;
  }
  // кнопки — закреплённой полосой внизу листа, как в правке категории; итоги или остатки не сошлись —
  // главная «Посмотреть операции» (4.7.5)
  const diffWarn = ch.totalsMatch === false || (ch.totalsMatch == null && ch.balanceChain === false);
  if (diffWarn) {
    html += `<div style="text-align:center"><button class="lnk" type="button" data-act="imp-discard" data-fk="imp-discard">${te('import.report.discard')}</button></div>`;
    html += `<div class="op-foot"><div class="sacts"><button class="btn pri" type="button" data-act="imp-review" data-fk="imp-review">${te('import.report.review')}</button><button class="btn sec" type="button" data-act="imp-add" data-fk="imp-add">${te('import.report.add_anyway')}</button></div></div>`;
  } else {
    html += `<div style="text-align:center"><button class="lnk" type="button" data-act="imp-review" data-fk="imp-review">${te('import.report.review')}</button></div>`;
    html += `<div class="op-foot"><div class="sacts"><button class="btn pri" type="button" data-act="imp-add" data-fk="imp-add">${te('import.report.add')}</button><button class="btn sec" type="button" data-act="imp-discard" data-fk="imp-discard">${te('import.report.discard')}</button></div></div>`;
  }
  return html;
}
function importHtml() {
  if (!IMP) return sheetHead('');
  switch (IMP.step) {
    case 'consent': return consentHtml();
    case 'get': return getHtml();
    case 'password': return passwordHtml();
    case 'progress': return progressHtml();
    case 'report': return reportHtml();
    case 'error': return errorHtml();
    default: return sheetHead('');
  }
}
/** Правила из «Операции из выписки» поверх правил календаря: прежнее правило с тем же условием заменяется. */
function mergeRules(base, extra) {
  const keys = new Set(extra.map(ruleKey));
  return [...(base || []).filter((r) => !keys.has(ruleKey(r))), ...extra];
}
function addImport() {
  if (!IMP || !IMP.result) return;
  const r = IMP.result, plan = IMP.plan;
  let st = addStatement(S, r, { plan, on: IMP.on, imported: asOf() });
  // правки категорий в отчёте — по операциям этой выписки: удаляются вместе с ней
  if (IMP.rules.length) st = { ...st, rules: mergeRules(st.rules, IMP.rules.map((x) => ({ ...x, source: 'statement', accountId: plan.accountId }))) };
  // пример выписки помечается только в памяти: в «Мои данные» — «согласие не нужно, данные вымышленные»
  if (IMP.file && IMP.file.via === 'sample') st = { ...st, accounts: (st.accounts || []).map((a) => (a.id === plan.accountId ? { ...a, sample: true } : a)) };
  setS(st);
  UI.stDeleted = false;
  const recAdded = (r.recurring || []).filter((c) => IMP.on[recurringIdFor(plan.accountId, c)]).length;
  const spend = plan.fresh.filter((o) => !o.duplicateOf && !isOwnTransfer(o) && o.amount < 0);
  // доля операций с категорией не «Прочее» (7.2): без правил клиента — то, что календарь определил сам
  const auto = spend.filter((o) => categoryInfo({ ...o, source: 'statement' }, []).id !== 'other').length;
  track('statement_import_added', { ops_added: plan.added, recurring_added: recAdded, auto_cat_share: spend.length ? Math.round((auto / spend.length) * 100) / 100 : 0 });
  changed('statement_added');
  persist();
  IMP.step = 'added';
  closeSheets('added');
  UI.view = 'month';
  UI.month = curMonth();
  UI.sel = asOf();
  newScreen();
  track('view_open', { view: 'month' });
  render();
  $('scroll').scrollTop = 0;
  toast(t('toast.import.added'));
}
function discardImport() {
  popSheet('discard');
}
/** «Перейти в „Мои выписки“» из отчёта демо-клиента: тот же разбор, план — по записям «Мои выписки». */
function importToStatements() {
  if (!IMP || !IMP.result || isStatements()) return;
  const I = IMP;
  setMode('statements', { quiet: true, keepSheets: true });
  // отметки «уже есть в данных банка» относятся к демо-клиенту — в «Мои выписки» их нет
  const known = new Set((S.stOps || []).map((o) => o.id));
  I.result = { ...I.result, operations: I.result.operations.map((o) => { if (o.duplicateOf && !known.has(o.duplicateOf)) { const { duplicateOf, ...rest } = o; return rest; } return o; }) };
  IMP = I;
  const plan = planImport(S, I.result);
  if (plan.already) { importError('already', null, I.file ? I.file.via : null); return; }
  I.plan = plan;
  I.ops = I.result.operations.map((o) => ({ ...o, source: 'statement', mask: I.result.statement.accountMask || null }));
  paintImport();
}

// --- шаг Е: «Операции из выписки» ---
const REVIEW_OPS = {
  rules: () => [...(S.rules || []), ...(IMP ? IMP.rules : [])],
  find: (id) => (IMP && IMP.ops ? IMP.ops.find((o) => o.id === id) || null : null),
  scope: (op) => {
    const own = IMP && IMP.ops ? IMP.ops.filter((o) => ruleCovers(op, o) && !o.duplicateOf && !isOwnTransfer(o) && (o.amount < 0 || o.type === 'refund')).length : 0;
    return own + ruleScope(S, op);
  },
  save: (op, cat, scope) => { if (IMP) IMP.rules = withCategoryRule({ rules: IMP.rules }, op, cat, scope).rules; },
  after: () => {},
  snapshot: () => (IMP ? IMP.rules : []),
  restore: (rules) => { if (IMP) { IMP.rules = rules; refreshSheet(); } },
};
function reviewHtml() {
  if (!IMP || !IMP.ops) return sheetHead('');
  const ops = IMP.ops;
  const rules = REVIEW_OPS.rules();
  const cnt = { all: ops.length, in: ops.filter((o) => o.amount > 0).length, out: ops.filter((o) => o.amount < 0).length, low: ops.filter((o) => o.confidence < LOW_CONFIDENCE).length };
  const f = IMP.filter || 'all';
  const list = ops.filter((o) => f === 'all' || (f === 'in' ? o.amount > 0 : f === 'out' ? o.amount < 0 : o.confidence < LOW_CONFIDENCE));
  const seg = ['all', 'in', 'out', 'low'].filter((k) => k !== 'low' || cnt.low).map((k) => `<button type="button" data-act="rv-filter" data-v="${k}" aria-pressed="${f === k}" data-fk="rv|${k}">${te(`import.review.${k}`, { n: cnt[k] })}</button>`).join('');
  const rows = list.map((o) => {
    const chips = [];
    if (o.confidence < LOW_CONFIDENCE) chips.push(`<span class="chip wr">${te('import.review.chip_low')}</span>`);
    if (isOwnTransfer(o)) chips.push(`<span class="chip na">${te('import.review.chip_own')}</span>`);
    else if (o.duplicateOf) chips.push(`<span class="chip na">${te('import.review.chip_dup')}</span>`);
    else chips.push(`<span class="chip ac">${esc(o.amount > 0 && o.type !== 'refund' ? catName('income') : catName(categoryInfo(o, rules).id))}</span>`);
    const editable = (o.amount < 0 || o.type === 'refund') && !isOwnTransfer(o) && !o.duplicateOf;
    const inner = `<div class="d"><b>${+o.date.slice(8, 10)}</b><small>${esc(monOf(monthKey(o.date)).gen.slice(0, 3))}</small></div><div class="t"><div>${esc(o.counterparty || '')}</div><small class="tags">${chips.join('')}</small></div><div class="a${o.amount > 0 ? ' pos' : ''}">${srub(o.amount)}</div>`;
    return editable ? `<button class="row" type="button" data-act="op" data-kind="review" data-id="${esc(o.id)}" data-fk="rop|${esc(o.id)}">${inner}</button>` : `<div class="row">${inner}</div>`;
  }).join('');
  return `${sheetHead(te('import.review.title'))}<div class="rv-seg" role="group" aria-label="${esc(t('import.review.title'))}">${seg}</div>
<section class="card glass rows">${rows || `<p class="empty">${te('day.inline.empty')}</p>`}</section><p class="sub" style="margin-top:8px">${te('import.review.note')}</p>
<div class="acts"><button class="btn pri full" type="button" data-act="sheet-close">${te('import.review.done')}</button></div>`;
}
function reviewSheet(opener) {
  if (!IMP || !IMP.ops) return;
  IMP.filter = 'all';
  track('statement_import_review');
  openSheet('review', reviewHtml, opener, { full: true });
}

// ---------------------------------------------------------------------
// Перетаскивание файла на рамку телефона (ПК) и связь с Android-оболочкой
// ---------------------------------------------------------------------
const hasFiles = (e) => !!(e.dataTransfer && [...(e.dataTransfer.types || [])].includes('Files'));
let dragDepth = 0;
function showDrop(on) {
  const z = $('dropzone');
  z.hidden = !on;
  const d = $('impDrop');
  if (d) d.classList.toggle('over', on);
}
function dropAllowed() { return !UI.loading && !ONB.active && (!IMP || !['progress', 'report'].includes(IMP.step)) && !sheetOpen('review'); }
function installDrop() {
  const dev = $('device');
  dev.addEventListener('dragenter', (e) => { if (!hasFiles(e) || !dropAllowed()) return; e.preventDefault(); dragDepth += 1; showDrop(true); });
  dev.addEventListener('dragover', (e) => { if (!hasFiles(e)) return; e.preventDefault(); e.dataTransfer.dropEffect = dropAllowed() ? 'copy' : 'none'; });
  dev.addEventListener('dragleave', (e) => { if (!hasFiles(e)) return; dragDepth = Math.max(0, dragDepth - 1); if (!dragDepth) showDrop(false); });
  dev.addEventListener('drop', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    dragDepth = 0;
    showDrop(false);
    if (!dropAllowed()) return;
    const files = e.dataTransfer.files;
    if (!files || !files.length) return;
    if (files.length > 1) toast(t('err.import.many'));
    if (!IMP) openImport('drop', document.activeElement);
    pickedFile(files[0], 'drop');
  });
  // вне рамки браузер не должен открывать файл вместо приложения
  window.addEventListener('dragover', (e) => { if (hasFiles(e)) e.preventDefault(); });
  window.addEventListener('drop', (e) => { if (hasFiles(e)) e.preventDefault(); });
  $('fileIn').addEventListener('change', (e) => {
    const f = e.target.files && e.target.files[0];
    if (f) pickedFile(f, 'picker');
  });
}
/** Файл, которым поделились на Android: лист открыт — сразу разбор; закрыт — лист открывается (4.7.2). */
function onSharedFile(f) {
  if (UI.loading || ONB.active) { UI.pendingShared = f; return; }
  if (!IMP) openImport('share', document.activeElement);
  if (!IMP) { UI.pendingShared = f; return; }
  // идёт разбор другой выписки: новый файл ждёт, пока клиент закроет лист импорта, и не теряется (copy.md, 24)
  if (IMP.step === 'progress' || UI.queuedShared) { UI.queuedShared = f; toast(t('toast.share.queued')); return; }
  if (IMP.step === 'report') { track('statement_import_cancel', { stage: 'report' }); IMP.result = null; }
  gotFile(f, 'share');
}
/** Лист импорта закрыт: файл из «Поделиться», пришедший во время разбора, — в новый лист импорта. */
function flushQueuedShared() {
  const f = UI.queuedShared;
  if (!f) return;
  UI.queuedShared = null;
  setTimeout(() => { if (!IMP && !UI.loading) onSharedFile(f); else UI.queuedShared = f; }, 0);
}
function onSharedError(code) {
  if (UI.loading) return;
  if (!IMP) openImport('share', document.activeElement);
  if (!IMP) return;
  track('statement_import_file', { via: 'share', kind: 'other', size_kb: null });
  importError(code, null, 'share');
}
function installNative() {
  const br = installBridge();
  br.onError((err) => onSharedError(err && err.code === 'too_large' ? 'too_large' : 'read'));
  br.onFile((f) => onSharedFile(f));
  const app = window.FinApp || {};
  app.onSharedFileError = (info) => {
    const code = info && info.code;
    onSharedError(code === 'too_large' ? 'too_large' : code === 'not_supported' ? 'type' : 'read');
  };
  app.onBack = () => handleBack();
  window.FinApp = app;
  // файлы, которые оболочка получила до запуска интерфейса
  const q = window.__finSharedQueue;
  if (Array.isArray(q)) while (q.length) app.onSharedFile(q.shift());
}

// ---------------------------------------------------------------------
// «Мои данные» (4.8): что использует календарь, где хранится, согласия и удаление в один шаг
// ---------------------------------------------------------------------
const allStatements = () => {
  const accs = [...(MS.api.accounts || []), ...(MS.statements.accounts || [])];
  return { n: accs.length, ops: (MS.api.stOps || []).length + (MS.statements.stOps || []).length };
};
const editsCount = () => (S.rules || []).length + (S.stRec || []).filter((r) => r.name).length;
/** Переключатель «Мои данные»: подпись, состояние и действие; без выключенных кнопок. */
const mdSwitch = (on, act, fk, label, small, aria, extra = '') => `<button class="switch" type="button" role="switch" aria-checked="${on}" data-act="${act}" data-fk="${fk}"${extra}${aria ? ` aria-label="${esc(aria)}"` : ''}><span class="st">${label}<small>${small}</small></span><span class="knob" aria-hidden="true"></span></button>`;
/**
 * «Мои данные» — три группы: «Что хранится» (у каждой записи своё удаление, нулей нет), «Согласия»
 * (переключатели) и «Удалить всё». «Где хранится» — подзаголовок, «Что видит банк и зачем» — отдельный лист.
 */
function mydataHtml() {
  const demo = !isStatements();
  const accs = S.accounts || [];
  const ops = (S.stOps || []).length;
  let html = `${sheetHead(te('mydata.title'))}<p class="sub">${te(demo ? 'mydata.where.text_bank' : 'mydata.where.text')}</p>`;
  // 1. Что хранится
  html += `<section class="md-sec"><h3>${te('mydata.group.stored')}</h3>`;
  html += `<div class="md-item"><p><b>${te('mydata.bank.title')}</b><br>${te('mydata.bank.text')} <span class="mut">${te(demo ? 'mydata.bank.demo' : 'mydata.bank.off')}</span></p></div>`;
  // после удаления — «Выписки удалены. Новые можно добавить в „Счетах“», а не «Вы ещё не добавляли выписки»
  const stNone = UI.stDeleted ? `${te('toast.deleted.statements')}. ${te('toast.deleted.statements_hint')}.` : te('mydata.statements.none');
  html += `<div class="md-item"><p><b>${te(isStatements() ? 'mydata.statements.title_own' : 'mydata.statements.title')}</b><br>${accs.length ? `${te('mydata.statements.text', { n: accs.length, ops })} <span class="mut">${te('mydata.statements.expire')}</span>` : stNone}</p></div>`;
  html += accs.map((a) => {
    const row = maskOr(a.mask, 'mydata.statements.row', { from: fdate(a.periodFrom), until: fdate(a.periodTo), ops: a.ops || 0 }, (x) => x.replace('Счёт {mask}', t('acc.other.row_nomask')));
    const label = `${t('mydata.statements.delete_one')}: ${a.mask ? t('acc.other.row', { mask: a.mask }) : t('acc.other.row_nomask')}`;
    return `<div class="md-row"><p>${esc(row)}</p><button class="btn sec" type="button" data-act="delete-one" data-id="${esc(a.id)}" data-fk="mdel|${esc(a.id)}" aria-label="${esc(label)}">${te('mydata.statements.delete_one')}</button></div>`;
  }).join('');
  if (accs.length > 1) html += `<div class="md-row"><p>${te('mydata.statements.all_row')}</p><button class="btn sec" type="button" data-act="md-del" data-what="statements" data-fk="md-st">${te('mydata.delete.statements')}</button></div>`;
  const rules = (S.rules || []).length;
  const edits = editsCount();
  if (edits) {
    html += `<div class="md-row"><p><b>${te('mydata.edits.title')}</b><br>${te('mydata.edits.count', { n: edits })}</p>${rules ? `<button class="btn sec" type="button" data-act="md-del" data-what="rules" data-fk="md-rules" aria-label="${esc(t('mydata.rules.reset'))}">${te('mydata.rules.confirm')}</button>` : ''}</div>`;
  }
  if (WALLET.length) html += `<div class="md-row"><p><b>${te('mydata.wallet.title')}</b><br>${te('mydata.wallet.text', { n: WALLET.length })}</p><button class="btn sec" type="button" data-act="settings" data-fk="md-wallet">${te('mydata.wallet.open')}</button></div>`;
  const nc = (CATS.subs || []).length + Object.keys(LIMITS || {}).length + Object.keys(CATS.tags || {}).length;
  if (nc) html += `<div class="md-item"><p>${te('mydata.cats.text', { n: nc })}</p></div>`;
  // планы покупок, сохранённые из «Планирую покупку»: название — текст клиента, только через экранирование
  const mine = purchasesOf(S).filter((x) => x.plan);
  if (mine.length) {
    html += `<div class="md-item"><p><b>${te('mydata.plans.title')}</b></p></div>`;
    html += mine.map((x) => {
      const what = x.title || t('scn.purchase.event');
      return `<div class="md-row"><p>${esc(`${what} · ${fdate(x.date)} · ${num(x.amount)}`)}&nbsp;₽</p><button class="btn sec" type="button" data-act="purchase-delete" data-id="${esc(x.id)}" data-fk="mdp|${esc(x.id)}" aria-label="${esc(t('mydata.plans.del', { what }))}">${te('mydata.statements.delete_one')}</button></div>`;
    }).join('');
  }
  const plans = savePlansOf(S).length;
  const buys = purchasesOf(S).length;
  if (plans || buys) html += `<div class="md-row"><p>${plans ? te('scn.mydata.plans', { n: plans }) : te('mydata.purchases.row', { n: buys })}</p><button class="btn sec" type="button" data-act="scn-plans-del" data-fk="scn-plans-del" aria-label="${esc(t('scn.mydata.plans_delete'))}">${te('mydata.statements.delete_one')}</button></div>`;
  html += catModeHtml();
  html += '</section>';
  // 2. Согласия: обработка выписок, предложения банка, учёт выписок в предложениях, сценарии в день выплаты
  const c = CONSENT.statement_processing;
  const stOn = !!(c && c.value);
  const sampleOnly = accs.length > 0 && accs.every((a) => a.sample) && !stOn;
  html += `<section class="md-sec"><h3>${te('mydata.consents.title')}</h3>`;
  // выключить согласие на разбор выписок — значит удалить выписки: открывается то же подтверждение, что у «Удалить выписки»
  html += mdSwitch(stOn, stOn ? 'md-del' : 'import-open', 'md-consent-import', te('mydata.consent.import.label'),
    sampleOnly ? te('mydata.consent.import.sample') : stOn ? te('mydata.consent.import.on', { date: fullDate(c.date) }) : te('mydata.consent.import.off'),
    '', stOn ? ' data-what="statements"' : ' data-entry="data"');
  if (demo) {
    const on = MS.api.offersConsent === true;
    html += mdSwitch(on, 'offers-toggle', 'offers-toggle', te('mydata.consent.offers.label'), te(on ? 'mydata.consent.offers.on' : 'mydata.consent.offers.off'), t('aria.offers_toggle'));
    // согласие версии 1 — без сценариев в тексте: продукты банка в расчётах появятся после нового согласия (9.4)
    if (on && Number(MS.api.offersConsentVersion || 1) < OFFERS_CONSENT_VERSION) html += `<div class="md-row"><p class="mut">${te('consent.offers.update')}</p><button class="btn sec" type="button" data-act="scn-consent" data-fk="md-consent-upd">${te('consent.offers.update_btn')}</button></div>`;
    // «Учитывать выписки в предложениях банка» — сразу под предложениями банка, если они включены и выписка есть (9.5)
    if (on && stOffersBasis()) {
      const so = MS.api.statementOffers === true;
      html += mdSwitch(so, 'st-offers-toggle', 'st-offers-toggle', te('mydata.consent.st_offers.label'), te(so ? 'mydata.consent.st_offers.on' : 'mydata.consent.st_offers.off'));
    }
    const st = scenarioStatus(G, asOf()).find((x) => x.type === 'payday') || { off: false, paused: false };
    html += mdSwitch(!st.off, 'scn-toggle', 'scn-toggle', te('mydata.scenarios.payout.label'), te(st.off ? 'mydata.scenarios.payout.off' : 'mydata.scenarios.payout.on'));
    if (st.paused && !st.off) html += `<div class="md-row"><p>${te('mydata.scenarios.paused', { date: fdate(st.pausedUntil) })}</p><button class="btn sec" type="button" data-act="scn-resume" data-fk="scn-resume">${te('mydata.scenarios.resume')}</button></div>`;
  }
  // расчёт кредита по данным клиента — только у демо-клиента банка: в «Мои выписки» кредитов нет
  if (demo) html += `<p class="mut">${te('mydata.consent.credit')}</p>`;
  if (demo) html += `<button class="line-btn" type="button" data-act="score-sheet" data-fk="md-score">${te('score.title')}${ICON.chev}</button>`;
  html += '</section>';
  // 3. Удалить всё
  html += `<div class="md-del"><button class="btn danger" type="button" data-act="md-del" data-what="all" data-fk="md-all">${te('mydata.delete.all')}</button></div>`;
  return html;
}
/** «Что видит банк и зачем» — отдельный лист из «Мои данные». */
function scoreSheet(opener) {
  track('scoring_block_view', { screen: 'data' });
  openSheet('score', () => `${sheetHead(te('score.title'))}<section class="md-sec score">${scoreHtml('data')}</section>`, opener);
}
/**
 * Согласие «Учитывать выписки и мои планы в предложениях банка»: по умолчанию выключено; с ним расчёт по выпискам — предварительный (offer.prelim), без него кредит считается по данным банка (data-protection.md, 5, 14). Выписки демо-клиента живут
 * только в памяти — и это согласие тоже: запись того же вида, что в fc.consents, удаляется вместе с выписками.
 */
function setStatementOffers(value, where) {
  const prev = MS.api.statementOffers === true;
  const next = value === true;
  MS.api = { ...MS.api, statementOffers: value == null ? null : next };
  if (MODE === 'api') S = MS.api;
  CONSENT.statement_offers = value == null ? null : { kind: 'statement_offers', value: next, version: STATEMENT_OFFERS_VERSION, date: ctx.asOf };
  if (prev !== next) track('consent_changed', { consent: 'statement_offers', value: next, where });
}
/** Включение — через лист согласия 9.6; выключение — сразу, с тостом. */
function toggleStatementOffers(opener) {
  if (MS.api.statementOffers === true) { applyStatementOffers(false); return; }
  stOffersSheet(opener);
}
function applyStatementOffers(value) {
  setStatementOffers(value, 'data');
  if (MODE === 'api') changed('consent');
  // расчёт «Планирую покупку» зависит от согласия: пересчитать до перерисовки, чтобы не остался старый вывод
  if (BUY && BUY.sc) buyRefresh();
  render({ keepScroll: true });
  if (SHEETS.length) refreshSheet();
  toast(t(value ? 'toast.st_offers.on' : 'toast.st_offers.off'));
}
/** Лист согласия «Учитывать выписки в предложениях банка» (data-protection.md, 9.6): кнопки одного размера, закрыть — «Не учитывать». */
function stOffersSheet(opener) {
  if (sheetOpen('st-consent')) return;
  track('consent_prompt_shown', { consent: 'statement_offers', where: 'data' });
  openSheet('st-consent', () => `${sheetHead(te('consent.st_offers.title'))}<p>${te('consent.st_offers.text')}</p>
<div class="shield"><div class="sh-t">${ICON.shield}<span>${te('consent.st_offers.data')}</span></div></div>
<p class="sub">${te('consent.st_offers.scope')}</p><p class="sub">${te('consent.st_offers.optional')}</p><p class="sub">${te('consent.st_offers.revoke')}</p>
<div class="sacts"><button class="btn sec" type="button" data-act="st-offers-answer" data-v="1">${te('consent.st_offers.accept')}</button><button class="btn sec" type="button" data-act="st-offers-answer" data-v="0">${te('consent.st_offers.decline')}</button></div>`, opener);
}
function answerStatementOffers(value) {
  popSheet('answered');
  if (value) applyStatementOffers(true);
  else if (MS.api.statementOffers == null) setStatementOffers(false, 'data');
}
function mydataSheet(opener) {
  if (sheetOpen('mydata')) return;
  track('view_open', { view: 'data' });
  openSheet('mydata', mydataHtml, opener, { full: true });
}
/** Лист подтверждения: что удалится, что пересчитается, что вернуть нельзя; по умолчанию фокус на «Отменить». */
function confirmSheet(what, id, opener) {
  openSheet('confirm', () => {
    let title, text, ok;
    if (what === 'one') {
      const a = (S.accounts || []).find((x) => x.id === id);
      if (!a) return sheetHead('');
      title = maskOr(a.mask, 'mydata.delete.one.confirm_title', {}, (s) => s.replace(' {mask}', ''));
      text = t(revokesConsent(id) ? 'mydata.delete.one.confirm_text_last' : 'mydata.delete.one.confirm_text', { ops: a.ops || 0 });
      ok = t('mydata.delete.one.confirm');
    } else if (what === 'statements') {
      const all = allStatements();
      title = t('mydata.delete.statements.confirm_title');
      text = t('mydata.delete.statements.confirm_text', all);
      ok = t('mydata.delete.statements.confirm');
    } else if (what === 'rules') {
      title = t('mydata.rules.confirm_title');
      text = t('mydata.rules.confirm_text', { n: (S.rules || []).length });
      ok = t('mydata.rules.confirm');
    } else {
      title = t('mydata.delete.all.confirm_title');
      text = t('mydata.delete.all.confirm_text');
      ok = t('mydata.delete.all.confirm');
    }
    return `${sheetHead(esc(title))}<p>${esc(text)}</p><div class="sacts col"><button class="btn danger" type="button" data-act="md-confirm" data-what="${what}" data-id="${esc(id || '')}">${esc(ok)}</button><button class="btn sec" type="button" data-act="sheet-close" data-autofocus>${te('mydata.delete.cancel')}</button></div>`;
  }, opener, { data: { what, id } });
}
function clampMonth() {
  const [lo, hi] = monthRange();
  if (UI.month < lo) UI.month = lo;
  if (UI.month > hi) UI.month = hi;
  UI.sel = null;
}
function afterDelete(msg) {
  clampMonth();
  if (sheetTop() && sheetTop().kind === 'confirm') popSheet('deleted');
  render({ keepScroll: true });
  if (sheetOpen('mydata')) refreshSheet();
  toast(msg);
}
/** Удаление выписки отзовёт и согласие на разбор: других выписок клиента (не примеров) ни в одном режиме нет. */
function revokesConsent(id) {
  if (!hasStatementConsent()) return false;
  const other = MODE === 'api' ? MS.statements : MS.api;
  return !hasOwnStatements({ accounts: (S.accounts || []).filter((a) => a.id !== id) }, other);
}
function deleteOne(id) {
  const a = (S.accounts || []).find((x) => x.id === id);
  if (!a) { popSheet('close'); return; }
  const revoke = revokesConsent(id);
  setS(removeStatement(S, id));
  if (!(S.accounts || []).length) UI.stDeleted = true;
  // последняя выписка демо удалена и учитывать больше нечего — согласие «Учитывать выписки и мои планы» удаляется
  if (!stOffersBasis() && MS.api.statementOffers != null) setStatementOffers(null, 'data');
  // последняя выписка клиента — и согласие на разбор выписок: оно действует, пока выписки есть (как «Удалить выписки»)
  if (revoke) {
    CONSENT.statement_processing = null;
    track('consent_changed', { consent: 'statement_processing', value: false, where: 'data' });
  }
  track('data_deleted', { what: 'statement' });
  catsPrune();
  changed('statement_deleted');
  persist();
  afterDelete(maskOr(a.mask, 'toast.deleted.one', {}, (s) => s.replace(' {mask}', '')));
}
/** «Удалить выписки»: все выписки обоих режимов и согласие на их обработку — без согласия выписки не храним. */
function deleteStatements() {
  const had = hasStatementConsent();
  for (const m of ['api', 'statements']) MS[m] = removeAllStatements(MS[m]);
  S = MS[MODE];
  UI.stDeleted = true;
  if (MS.api.statementOffers != null) setStatementOffers(null, 'data');
  CONSENT.statement_processing = null;
  if (had) track('consent_changed', { consent: 'statement_processing', value: false, where: 'data' });
  track('data_deleted', { what: 'statements' });
  catsPrune();
  changed('statement_deleted');
  persist();
  afterDelete(`${t('toast.deleted.statements')}. ${t('toast.deleted.statements_hint')}`);
}
function resetRules() {
  setS({ ...S, rules: [] });
  saveCats(resetSubs(CATS)); // подкатегории и правила «для похожих» — вместе с правилами категорий
  track('data_deleted', { what: 'rules' });
  recompute();
  persist();
  afterDelete(t('toast.deleted.rules'));
}
/** «Удалить всё»: все записи «fc*» на устройстве; приложение открывается как при первом запуске (в обоих режимах). */
function deleteAll() {
  UI.queuedShared = null;
  UI.pendingShared = null;
  closeSheets('deleted');
  store.wipe();
  track('data_deleted', { what: 'all' });
  CONSENT.statement_processing = null;
  CONSENT.offers = null;
  CONSENT.statement_offers = null;
  SETTINGS.mode = 'demo';
  SETTINGS.onboarded = false;
  MS.api = initialState(ctx, { offersConsent: null });
  MS.statements = statementsState();
  MODE = 'api';
  S = MS.api;
  // сценарии: решения, паузы, «Не показывать», планы, покупки и переводы — заново; «клиент с запасом» выключен
  G = scenarioGuard(null);
  BUY = null;
  WALLET = []; // «Мои деньги» (fc.wallet) стёрты вместе с остальными записями
  LIMITS = {}; // лимиты категорий (fc.limits) стёрты вместе с остальными записями
  CATS = cleanCats(null); // подкатегории, режим, очередь «Разобрать» и метки (fc.cats) стёрты
  scnLogged.clear();
  recompute();
  Object.assign(UI, { limitEdit: null, subEdit: null, spendPeriod: 'month', scrollOf: {}, view: 'month', month: curMonth(), sel: null, terms: {}, consentAsked: false, regOpen: false, reserve: false, scnAmount: null, scnKey: null, pin: null, lastLink: null, stDeleted: false });
  gapWarned.clear();
  applyTheme('system', false);
  toast(t('toast.deleted.all'));
  onbStart();
  startLoad('reset');
}
function doDelete(what, id) {
  if (what === 'one') deleteOne(id);
  else if (what === 'statements') deleteStatements();
  else if (what === 'rules') resetRules();
  else deleteAll();
}
function toggleOffers(btn) {
  if (isStatements()) return;
  if (MS.api.offersConsent === true) {
    setOffersConsent(false, 'data');
    render({ keepScroll: true });
    refreshSheet();
    // «Вернуть» снова открывает лист согласия: молча согласие не восстанавливаем
    toast(t('toast.consent.offers_off'), { label: t('common.restore'), act: 'offers-back' });
  } else consentOffersSheet('data', btn);
}

// ---------------------------------------------------------------------
// Первый запуск (4.9): приветствие и две подсказки; отметка «подсказки показаны» — в fc.settings
// ---------------------------------------------------------------------
const ONB = { active: false, step: 0, afterImport: false, pendingTip: 0, done: null };
function onbInert(on) { for (const id of ['hdr', 'whatif', 'scroll', 'tabbar']) $(id).inert = on || SHEETS.length > 0; }
// три экрана знакомства: что это → что можно сделать → откуда данные и выбор; простые SVG без персонажей
const ONB_ART = [
  '<svg viewBox="0 0 120 72" width="120" height="72" aria-hidden="true"><rect x="14" y="8" width="92" height="58" rx="12" fill="none" stroke="currentColor" stroke-width="3"/><path d="M14 24h92" stroke="currentColor" stroke-width="3"/><g fill="var(--accent)"><circle cx="34" cy="38" r="5"/><circle cx="60" cy="38" r="5" opacity=".35"/><circle cx="86" cy="38" r="5" opacity=".35"/><circle cx="34" cy="54" r="5" opacity=".35"/><circle cx="60" cy="54" r="5"/></g></svg>',
  '<svg viewBox="0 0 120 72" width="120" height="72" aria-hidden="true"><path d="M12 56 L36 40 L58 48 L84 22 L108 30" fill="none" stroke="var(--accent)" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/><path d="M12 64h96" stroke="currentColor" stroke-width="3" stroke-linecap="round" opacity=".5"/><circle cx="84" cy="22" r="6" fill="var(--accent)"/></svg>',
  '<svg viewBox="0 0 120 72" width="120" height="72" aria-hidden="true"><rect x="38" y="6" width="44" height="62" rx="9" fill="none" stroke="currentColor" stroke-width="3"/><path d="M60 22 l14 6 v10 c0 9 -6 14 -14 17 c-8 -3 -14 -8 -14 -17 v-10 z" fill="none" stroke="var(--accent)" stroke-width="3.5" stroke-linejoin="round"/><path d="M54 37 l5 5 l8 -9" fill="none" stroke="var(--accent)" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round"/></svg>',
];
function onbScreenHtml(n) {
  const dots = `<p class="onb-dots" aria-hidden="true">${[1, 2, 3].map((i) => `<i${i === n ? ' class="on"' : ''}></i>`).join('')}</p>`;
  const head = `<div class="onb-art">${ONB_ART[n - 1]}</div><p class="step">${te('onb.screen', { n })}</p>`;
  if (n === 1) {
    return `${head}<h2 id="onbT" tabindex="-1">${te('onb.1.title')}</h2><p id="onbD">${te('onb.1.text')}</p>${dots}
<div class="acts"><button class="btn pri" type="button" data-act="onb-screen" data-n="2" data-autofocus>${te('onb.next')}</button></div>`;
  }
  if (n === 2) {
    return `${head}<h2 id="onbT" tabindex="-1">${te('onb.can.title')}</h2><ul id="onbD" class="onb-list"><li>${te('onb.can.1')}</li><li>${te('onb.can.2')}</li><li>${te('onb.can.3')}</li></ul>${dots}
<div class="acts"><button class="btn pri" type="button" data-act="onb-screen" data-n="3" data-autofocus>${te('onb.next')}</button></div>`;
  }
  return `${head}<h2 id="onbT" tabindex="-1">${te('onb.data.title')}</h2><p id="onbD">${te('onb.data.text')}</p><p class="data">${ICON.shield}<span>${te('onb.1.data')}</span></p>${dots}
<div class="acts"><button class="btn pri" type="button" data-act="onb-demo" data-autofocus>${te('onb.1.demo')}</button><button class="btn sec" type="button" data-act="onb-statements">${te('onb.1.statements')}</button></div>`;
}
function onbScreen(n) {
  ONB.screen = n;
  const el = $('onb');
  el.hidden = false;
  el.innerHTML = `<div class="shade"></div><div class="welcome glass" role="dialog" aria-modal="true" aria-labelledby="onbT" aria-describedby="onbD">${onbScreenHtml(n)}
<div style="text-align:center;margin-top:4px"><button class="lnk" type="button" data-act="onb-skip">${te('onb.skip')}</button></div></div>`;
  onbInert(true);
  el.querySelector('[data-autofocus]').focus({ preventScroll: true });
}
function onbStart() {
  closeSheets();
  ONB.active = true;
  ONB.step = 1;
  ONB.done = null;
  onbScreen(1);
  track('onboarding_shown', { step: 1 });
}
function onbHide() {
  const el = $('onb');
  el.hidden = true;
  el.innerHTML = '';
  ONB.active = false;
  onbInert(false);
}
const dataVisible = () => !UI.loading && (MODE === 'api' || (S.accounts || []).length > 0);
/** onboarding_done — когда клиент видит календарь с данными (банка, своей выписки или примера). */
function flushOnbDone() {
  if (ONB.done && dataVisible()) { track('onboarding_done', ONB.done); ONB.done = null; }
}
function onbFinish(result, step) {
  onbHide();
  ONB.step = 0;
  ONB.pendingTip = 0;
  SETTINGS.onboarded = true;
  saveSettings();
  ONB.done = { result, step };
  flushOnbDone();
  restoreFocus($('scroll'));
  if (UI.pendingShared) { const f = UI.pendingShared; UI.pendingShared = null; onSharedFile(f); }
}
function onbSkip() { onbFinish('skipped', ONB.step || 1); }
/** Подсказка со стрелкой и затемнением вокруг цели; кнопка подсказки получает фокус. */
function showTip(step) {
  if (SHEETS.length || UI.loading) { ONB.pendingTip = step; return; }
  if (step === 2 && UI.view !== 'month') { UI.view = 'month'; newScreen(); track('view_open', { view: 'month' }); render(); }
  if (step === 2) $('scroll').scrollTop = 0;
  const targets = step === 2 ? [$('b-hero'), $('b-cal')] : [$('seg').querySelector('[data-v="accounts"]')];
  const rects = targets.filter(Boolean).map((el) => el.getBoundingClientRect());
  if (!rects.length) { onbFinish('done', step); return; }
  ONB.active = true;
  ONB.step = step;
  const box = $('app').getBoundingClientRect();
  const pad = 6;
  const top = Math.max(4, Math.min(...rects.map((r) => r.top)) - box.top - pad);
  const bottom = Math.min(box.height - 4, Math.max(...rects.map((r) => r.bottom)) - box.top + pad);
  const left = Math.max(4, Math.min(...rects.map((r) => r.left)) - box.left - pad);
  const right = Math.min(box.width - 4, Math.max(...rects.map((r) => r.right)) - box.left + pad);
  const el = $('onb');
  el.hidden = false;
  // «Мои выписки»: «На счетах сейчас» и «Выписки — в „Счетах“» вместо «На карте» и «Другой банк»
  const own = isStatements() ? '_own' : '';
  const title = step === 2 ? te('onb.2.title') : te(`onb.3.title${own}`);
  const text = step === 2 ? te(`onb.2.text${own}`) : te(`onb.3.text${own}`);
  const foot = step === 2
    ? `<button class="lnk" type="button" data-act="onb-skip">${te('onb.skip')}</button><button class="btn pri" type="button" data-act="onb-next" data-autofocus>${te('onb.next')}</button>`
    : `<span></span><button class="btn pri" type="button" data-act="onb-done" data-autofocus>${te('onb.done')}</button>`;
  el.innerHTML = `<div class="hole" style="top:${top}px;left:${left}px;width:${right - left}px;height:${bottom - top}px"></div>
<div class="tip glass" role="dialog" aria-modal="true" aria-label="${esc(t('aria.onb', { step }))}" aria-describedby="onbD"><span class="arrow" aria-hidden="true"></span>
<h2 id="onbT">${title}</h2><p id="onbD">${text}</p><div class="foot">${foot}</div></div>`;
  const tip = el.querySelector('.tip');
  const h = tip.offsetHeight;
  const below = box.height - bottom - 14 >= h;
  const above = top - 14 >= h;
  let y;
  if (step === 3 || (!below && above)) { tip.classList.add('above'); y = Math.max(8, top - h - 14); }
  else if (below) { tip.classList.add('below'); y = bottom + 14; }
  else { tip.classList.add('above'); y = Math.max(8, box.height - h - 12); }
  tip.style.top = `${y}px`;
  const arrowX = Math.min(Math.max((left + right) / 2 - 14, 24), box.width - 14 - 28 - 24);
  tip.querySelector('.arrow').style.left = `${arrowX}px`;
  onbInert(true);
  tip.querySelector('[data-autofocus]').focus({ preventScroll: true });
  track('onboarding_shown', { step });
}
function onbChoose(mode) {
  track('onboarding_choice', { mode });
  onbHide();
  if (mode === 'demo') {
    if (MODE !== 'api') setMode('api');
    if (UI.loading) ONB.pendingTip = 2; else showTip(2);
    return;
  }
  // «Начать со своей выписки»: «Мои выписки» и шаг А импорта; подсказки 2–3 — после импорта или его закрытия
  if (MODE !== 'statements') setMode('statements', { quiet: true });
  ONB.afterImport = true;
  openImport('onboarding', null);
  if (UI.pendingShared && IMP) { const f = UI.pendingShared; UI.pendingShared = null; gotFile(f, 'share'); }
}
function onbAfterImport() {
  if (!ONB.afterImport) { flushOnbDone(); return; }
  ONB.afterImport = false;
  setTimeout(() => showTip(2), reduceMotion() ? 0 : 320);
}

// ---------------------------------------------------------------------
// Левая панель на ПК (4.11): режим, ответ API, «Что видит банк и зачем», «Ещё что попробовать», счётчик сеанса
// ---------------------------------------------------------------------
function buildPanel() {
  $('panelIn').innerHTML = `<h1>${te('panel.title')}</h1><p>${te('panel.p1')}</p><p id="pP2"></p><div id="pTour"></div>
<section class="pblock glass"><h2>${te('panel.mode.label')}</h2><div id="pMode"></div>
<div class="prow" id="pApiRow"><button class="btn sec" type="button" id="apiBtn" data-act="api-toggle" aria-expanded="false" aria-controls="apiPanel">${te('panel.api_btn')}</button></div><div id="pWhatif"></div></section>
<section class="pblock glass score" id="pScore"></section>
<div id="pTry"></div>
<section class="pblock glass counter" id="pCounter"><h2>${te('panel.counter.title')}</h2><div id="pCounterIn"></div>
<details id="pJournal"><summary>${te('panel.counter.journal')}</summary><div id="pTechIn"></div><ol id="pJournalList"></ol></details><p class="note">${te('panel.counter.note')}</p></section>
<section class="pblock glass"><h2>${te('panel.theme.label')}</h2><div id="pTheme"></div></section>
<p class="note">${te('panel.note')}</p><div class="prow"><button class="lnk" type="button" data-act="licenses" data-fk="p-licenses">${te('about.licenses')}</button></div>`;
  $('apiPanel').innerHTML = `<h2 id="apiPanelT">${te('api.title')}</h2><p>${esc(apiSub())}</p><pre class="json" tabindex="0">${esc(apiText())}</pre><div class="prow"><button class="btn sec" type="button" data-act="api-toggle">${te('api.hide')}</button></div>`;
}
function renderPanel() {
  if (!$('pMode')) return;
  const act = document.activeElement;
  const fk = act && $('panel').contains(act) && act.dataset ? act.dataset.fk : null;
  const demo = !isStatements();
  $('pP2').textContent = demo ? t('panel.p2', { gross: num(ctx.gross), as_of_full: fullDate(ctx.asOf) }) : t('about.text_statements', { today: fullDate(TODAY) });
  $('pTour').innerHTML = tourHtml('panel');
  $('pMode').innerHTML = modeSegHtml('panel');
  $('pApiRow').hidden = !demo;
  // «Показать клиента с запасом» — только демо-клиент (docs/ux/scenarios.md, 11.6)
  $('pWhatif').innerHTML = demo ? whatifSwitch('panel') : '';
  if (!demo && UI.apiOpen) toggleApi(false);
  $('pScore').innerHTML = scoreHtml('panel');
  $('pTry').innerHTML = tryMoreHtml('panel');
  $('pTheme').innerHTML = themeSeg('panel');
  updateCounters();
  if (fk) { const el = $('panel').querySelector(`[data-fk="${CSS.escape(fk)}"]`); if (el) el.focus({ preventScroll: true }); }
}
const autoMemo = new WeakMap();
/** Доля трат с категорией не «Прочее» без правок клиента — то, что календарь определил сам. */
function autoPct(st) {
  if (autoMemo.has(st)) return autoMemo.get(st);
  const ops = spendOps(st).filter((o) => o.amount < 0);
  const auto = ops.filter((o) => categoryInfo(o, []).id !== 'other').length;
  const v = ops.length ? Math.round((auto / ops.length) * 100) : 0;
  autoMemo.set(st, v);
  return v;
}
function counterLines() {
  const ev = EV;
  const cnt = (name) => ev.filter((e) => e.name === name).length;
  const uniq = (name, key = 'offer_id') => new Set(ev.filter((e) => e.name === name).map((e) => e[key])).size;
  const parsed = ev.filter((e) => e.name === 'statement_import_parsed');
  const ok = parsed.reduce((s, e) => s + (e.rows_parsed || 0), 0);
  const all = ok + parsed.reduce((s, e) => s + (e.rows_skipped || 0), 0);
  return {
    total: ev.length, shown: uniq('offer_shown'), opened: uniq('offer_open'), accepted: uniq('offer_accept'),
    confirmed: uniq('recurring_confirm', 'id'), hidden: uniq('recurring_hide', 'id'), manual: cnt('manual_add_save'),
    requested: cnt('statement_import_open'), received: cnt('statement_import_file'), parsed: parsed.length, added: cnt('statement_import_added'),
    rowsPct: all ? Math.round((ok / all) * 100) : 0, matchN: parsed.filter((e) => e.totals_match === true).length, checkedN: parsed.filter((e) => e.totals_match != null).length,
    redacted: parsed.reduce((s, e) => s + (e.redacted || 0), 0), edits: cnt('category_changed'),
    audit: auditEvents(ev).length, careful: auditCareful(ev, CAREFUL).length,
    // сценарии (copy.md, 24): выбрано — перевод, план, «Оставить как есть» и покупка на свои; к условиям; отказы
    scnShown: cnt('scenario_shown'),
    scnChosen: ev.filter((e) => (e.name === 'scenario_action' && ['transfer', 'save_plan', 'keep'].includes(e.action)) || (e.name === 'scenario_variant' && ['own', 'move'].includes(e.variant))).length,
    scnTerms: ev.filter((e) => e.name === 'scenario_action' && e.action === 'open_terms').length,
    scnDismissed: cnt('scenario_dismiss'), scnOptout: cnt('scenario_optout'), scnPaused: cnt('scenario_pause'),
    scnAudit: auditScenarioEvents(ev).length,
  };
}
/** «Показатели демо»: пять продуктовых метрик, у каждой — строка «зачем банку»; технические счётчики — в «Журнал событий». */
function counterHtml() {
  const c = counterLines();
  const m = (line, why, bad) => `<div class="metric"><p class="${bad ? 'careful bad' : ''}">${line}</p><p class="note">${why}</p></div>`;
  const reached = EV.some((e) => e.name === 'forecast_update');
  return m(te('panel.counter.m.forecast', { state: t(reached ? 'panel.counter.yes' : 'panel.counter.no') }), te('panel.counter.m.forecast_why'))
    + m(te('panel.counter.m.import', { requested: c.requested, received: c.received, added: c.added }), te('panel.counter.m.import_why'))
    + m(te('panel.counter.m.cats', { auto_pct: autoPct(S) }), te('panel.counter.m.cats_why'))
    + m(te('panel.counter.m.offers', { shown: c.shown, accepted: c.accepted }), te('panel.counter.m.offers_why'))
    + m(te('panel.counter.careful', { n: c.careful }), te('panel.counter.m.careful_why'), c.careful > 0);
}
function techHtml() {
  const c = counterLines();
  const st = (v) => t(v ? 'panel.counter.state_on' : 'panel.counter.state_off');
  let html = `<p>${te('panel.counter.total', { n: c.total })}</p><p>${te('panel.counter.offers', { shown: c.shown, opened: c.opened, accepted: c.accepted })}</p>
<p>${te('panel.counter.recurring', { confirmed_n: c.confirmed, hidden_n: c.hidden })}</p><p>${te('panel.counter.manual', { n: c.manual })}</p>
<p>${te('panel.counter.import', { requested: c.requested, received: c.received, parsed: c.parsed, added: c.added })}</p>`;
  if (c.parsed) html += `<p>${te('panel.counter.rows', { rows_pct: c.rowsPct, match_n: c.matchN, checked_n: c.checkedN })}</p><p>${te('panel.counter.redacted', { n: c.redacted })}</p>`;
  html += `<p>${te('panel.counter.cats', { auto_pct: autoPct(S), edits: c.edits })}</p>
<p>${te('panel.counter.consents', { statements_state: st(hasStatementConsent()), offers_state: st(MS.api.offersConsent === true) })}</p>
<p class="careful${c.audit ? ' bad' : ''}">${te('panel.counter.audit', { n: c.audit })}</p><p class="careful${c.careful ? ' bad' : ''}">${te('panel.counter.careful', { n: c.careful })}</p>`;
  if (!isStatements() || c.scnShown) {
    html += `<p>${te('panel.counter.scn', { shown: c.scnShown, chosen: c.scnChosen, terms: c.scnTerms, dismissed: c.scnDismissed })}</p><p>${te('panel.counter.scn_off', { optout: c.scnOptout, paused: c.scnPaused })}</p>
<p class="careful${c.scnAudit ? ' bad' : ''}">${te('panel.counter.scn_audit', { n: c.scnAudit })}</p>`;
  }
  return html;
}
function journalHtml() {
  const last = EV.slice(-10).reverse();
  if (!last.length) return `<li>${te('panel.counter.empty')}</li>`;
  return last.map((e) => {
    const extra = ['offer_id', 'view', 'month', 'date', 'id', 'source', 'reason', 'code', 'entry', 'what', 'consent', 'step', 'via', 'stage', 'scenario', 'from'].map((k) => e[k]).find((v) => v != null && v !== '');
    // у событий сценариев — ещё вариант, действие или отказ: коды, без сумм
    const more = e.name.startsWith('scenario_') ? ['action', 'variant', 'how', 'sheet'].map((k) => e[k]).find((v) => v != null) : null;
    return `<li>${esc(e.ts.slice(11, 19))} ${esc(e.name)}${extra != null ? ` · ${esc(String(extra))}` : ''}${more != null ? ` · ${esc(String(more))}` : ''}</li>`;
  }).join('');
}
function updateCounters() {
  const cnt = $('pCounterIn');
  if (cnt) {
    cnt.innerHTML = counterHtml();
    $('pCounter').setAttribute('aria-label', t('aria.counter', { n: EV.length }));
    $('pJournalList').innerHTML = journalHtml();
    const tch = $('pTechIn');
    if (tch) tch.innerHTML = techHtml();
  }
  const ab = $('aboutCounterIn');
  if (ab) ab.innerHTML = counterHtml();
  const abt = $('aboutTechIn');
  if (abt) abt.innerHTML = techHtml();
  if (DEBUG) {
    const bad = auditCareful(EV, CAREFUL);
    if (bad.length && !updateCounters.warned) { updateCounters.warned = true; console.log('[fc] auditCareful', bad); }
  }
}
function toggleApi(force) {
  const open = force != null ? force : !UI.apiOpen;
  UI.apiOpen = open;
  $('apiPanel').hidden = !open;
  const b = $('apiBtn');
  if (b) { b.setAttribute('aria-expanded', String(open)); b.textContent = t(open ? 'api.hide' : 'panel.api_btn'); }
  if (open) { track('api_json_open'); $('apiPanel').querySelector('pre').focus({ preventScroll: true }); }
  else if (b && force == null) b.focus({ preventScroll: true });
}

// ---------------------------------------------------------------------
// Тосты, тема, замер подписей характера дня
// ---------------------------------------------------------------------
let toastTimer = 0;
/** Тост; action — кнопка в тосте ({ label, act, id, src }), например «Вернуть» после «Не учитывать». */
function hideToast() { clearTimeout(toastTimer); $('toast').classList.remove('show', 'act'); }
/**
 * Тост — внизу, над таб-баром: шапка с месяцем и стрелками остаётся видна. У обратимых действий — кнопка
 * «Вернуть» или «Отменить» 44 px; такой тост держится дольше. Фокус не переносится, текст читает aria-live.
 */
function toast(text, action = null) {
  if (!text) return;
  const el = $('toast');
  if (action) {
    el.innerHTML = `<span>${esc(text)}</span><button class="t-act" type="button" data-act="${esc(action.act)}" data-id="${esc(action.id || '')}" data-src="${esc(action.src || '')}">${esc(action.label)}</button>`;
    el.classList.add('act');
  } else {
    el.textContent = text;
    el.classList.remove('act');
  }
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), action ? 8000 : Math.min(6000, 2600 + text.length * 25));
}
function applyTheme(theme, save) {
  UI.theme = theme;
  if (theme === 'system') document.documentElement.removeAttribute('data-theme');
  else document.documentElement.setAttribute('data-theme', theme);
  if (save) { try { if (theme === 'system') localStorage.removeItem(THEME_KEY); else localStorage.setItem(THEME_KEY, theme); } catch (e) { /* хранилище недоступно — тема только на сеанс */ } }
}
/** Замер коротких подписей при 12 px: если форма шире ячейки — запасная (copy.md, раздел 4). */
function measureCharForms() {
  const cell = $('scroll').querySelector('.day');
  if (!cell) return;
  const width = cell.clientWidth - 2;
  const probe = document.createElement('span');
  probe.className = 'cl';
  probe.style.cssText = 'position:absolute;visibility:hidden;left:-999px;top:0';
  cell.appendChild(probe);
  let changedForm = false;
  for (const key of Object.keys(CH)) {
    const fits = CH[key].grid.every((line) => { probe.textContent = line; return probe.getBoundingClientRect().width <= width; });
    const form = fits ? 'grid' : 'fallback';
    if (UI.charForm[key] !== form) { if (UI.charForm[key] || form === 'fallback') changedForm = true; UI.charForm[key] = form; }
  }
  probe.remove();
  window.__fcCharForms = { ...UI.charForm, cellWidth: width };
  if (changedForm && UI.view === 'month') render({ keepScroll: true });
}

// ---------------------------------------------------------------------
// Действия: месяцы, вкладки, предложения, режим
// ---------------------------------------------------------------------
function goMonth(mk, from) {
  const [lo, hi] = monthRange();
  if (UI.month === curMonth()) UI.homeSel = UI.sel;
  UI.month = mk < lo ? lo : mk > hi ? hi : mk;
  UI.view = 'month';
  UI.sel = null;
  newScreen();
  track('month_open', { month: UI.month, from });
  render();
  $('scroll').scrollTop = 0;
  navSync();
}
function setView(v) {
  if (UI.loading || v === UI.view) return;
  // прокрутка каждой вкладки запоминается: «Назад» возвращает на то же место
  UI.scrollOf = { ...(UI.scrollOf || {}), [UI.view]: $('scroll').scrollTop };
  const back = v === 'month';
  UI.view = v;
  if (v === 'spend') UI.sel = null;
  newScreen();
  track('view_open', { view: v });
  render();
  $('scroll').scrollTop = back ? (UI.scrollOf.month || 0) : 0;
  renderTabs(true);
  navSync();
}
const findOffer = (id) => O.byId[id] || S.products.find((p) => p.id === id) || null;
function acceptToast(o, months) {
  const tm = o.type === 'installment' ? (o.terms && o.terms[months]) || o : o;
  switch (o.type) {
    case 'limit': return t('toast.limit.accept', { limit: num(o.limit), payday: fdate(o.payday) });
    case 'move': return t('toast.move.accept', { name: recName(o.recurringId).name, new_date: fdate(o.to) });
    case 'cut': return cutTitle(o, 'toast.cut.accept');
    case 'installment': return t('toast.inst.accept', { months, monthly: num(tm.monthly) });
    case 'savings': return t('toast.save.accept', { per: num(o.per), date: fdate(o.date) });
    case 'bill_move': return t(o.now > 0 ? 'toast.split.accept' : 'toast.split.accept_move', splitP(o));
    case 'savings_reduce': return t('toast.save.reduce', { per_safe: num(o.per_safe) });
    case 'savings_cancel': return t('toast.save.cancel');
    case 'insurance': return t('toast.insurance.accept', { price: num(o.price) });
    case 'travel_cashback': return t('toast.travel.accept', { pct: o.pct });
    case 'fx': return t('toast.fx.accept', { remind_date: fdate(o.remindDate) });
    case 'income_savings': return t('toast.income_save.accept', { vac_date: fdate(o.date), amount: num(o.amount) });
    case 'busy_cashback': return t('toast.busy.accept', { pct: o.pct, weekday_dat_pl: wdList(o.weekdays) });
    default: return '';
  }
}
function cancelToast(p) {
  switch (p.type) {
    case 'limit': return t('toast.limit.cancel');
    case 'move': return t('toast.move.cancel', { old_date: fdate(p.from) });
    case 'cut': return t('toast.cut.cancel');
    case 'installment': return t('toast.inst.cancel');
    case 'savings': return t('toast.save.cancel');
    case 'bill_move': return t('toast.split.cancel', splitP(p));
    default: return t('toast.partner.cancel', { title: offerTitle(p) });
  }
}
function doAccept(o, screen) {
  // кредит и предложения партнёров — только при согласии и только демо-клиенту (5.1, правило 8; 5.2, И-6)
  if ((o.kind === 'credit' || o.kind === 'partner') && !bankOffersAllowed(S)) return;
  const months = o.type === 'installment' ? UI.terms[o.id] || o.months : undefined;
  const tm = months ? o.terms[months] : null;
  const before = S.products;
  const basis = o.basis || basisOf(S);
  setS(acceptOffer(S, o, { months }));
  forgetShown(o.id);
  const payload = { offer_id: o.id, kind: o.kind, trigger: o.trigger, screen, amount: o.amount || 0, cost_rub: o.kind === 'credit' ? (tm ? tm.overpay : o.cost_rub) : 0, basis };
  if (months) payload.months = months;
  track('offer_accept', payload);
  // продукты, которые принятие заменило (кредит на платёж ↔ копилка на один платёж) или отменило («Отменить копилку»)
  for (const p of before) if (!S.products.some((x) => x.id === p.id)) track('offer_cancel', { offer_id: p.id, kind: p.kind });
  changed(o.id);
  persist();
  const msg = acceptToast(o, months);
  closeSheets('accepted');
  render({ keepScroll: true, focus: `offer-cancel|${o.id}` });
  // подключённое можно отменить прямо из тоста — тем же «Отменить», что в карточке
  toast(msg, S.products.some((p) => p.id === o.id) ? { label: t('offers.item.cancel'), act: 'offer-cancel', id: o.id } : null);
}
function doDecline(o, screen) {
  setS(hideOffer(S, o));
  forgetShown(o.id);
  track('offer_decline', { offer_id: o.id, kind: o.kind, screen });
  recompute();
  persist();
  closeSheets('declined');
  render({ keepScroll: true, focus: `offer-restore|${o.id}` });
  toast(t('toast.decline'), { label: t('common.restore'), act: 'offer-restore', id: o.id });
}
function doCancel(id) {
  const p = S.products.find((x) => x.id === id);
  if (!p) return;
  setS(cancelOffer(S, id));
  forgetShown(id);
  track('offer_cancel', { offer_id: id, kind: p.kind });
  changed(id);
  persist();
  render({ keepScroll: true, focus: `offer-open|${id}` });
  toast(cancelToast(p));
}
function doRestore(id) {
  const o = findOffer(id);
  setS(restoreOffer(S, id));
  forgetShown(id);
  track('offer_restore', { offer_id: id, kind: o ? o.kind : '' });
  recompute();
  persist();
  render({ keepScroll: true, focus: `offer-open|${id}` });
  toast(t('toast.restore'));
}
/**
 * Режим «Демо-клиент банка» / «Мои выписки» (4.10): данные режимов не смешиваются.
 * «Мои выписки» открываются сразу (данные на устройстве), демо — через загрузку из API.
 */
function setMode(mode, opts = {}) {
  const want = mode === 'statements' ? 'statements' : 'api';
  if (want === MODE) return;
  track('data_source_switch', { source: want });
  if (!opts.keepSheets) closeSheets('mode');
  MODE = want;
  S = MS[MODE];
  SETTINGS.mode = want === 'statements' ? 'statements' : 'demo';
  saveSettings();
  UI.month = curMonth();
  UI.sel = null;
  UI.terms = {};
  persist();
  if (want === 'statements') {
    showStatements('switch');
    if (!opts.quiet) toast(t('toast.mode.statements'));
  } else startLoad('switch');
}
function focusHeading(el) {
  if (!el) return;
  const h = el.querySelector('h3') || el;
  if (!h.hasAttribute('tabindex')) h.setAttribute('tabindex', '-1');
  h.focus({ preventScroll: true });
}
function scrollToNeed(id) {
  const el = id ? $(gid(id)) : null;
  if (!el) return;
  el.scrollIntoView({ block: 'start', behavior: reduceMotion() ? 'auto' : 'smooth' });
  focusHeading(el);
}
/** Вывод «не хватит» → раздел этой нехватки в «Что можно сделать» (варианты и цена). */
function goGap(v) {
  if (!v || v.state !== 'short') return false;
  const tg = shortTarget(v.date);
  if (!tg.need || !tg.month) return false;
  if (tg.month !== UI.month) goMonth(tg.month, 'arrows');
  requestAnimationFrame(() => scrollToNeed(tg.need.id));
  return true;
}
/** Андроид «Назад» и Esc без открытых листов: подсказки → лист → панель API → вкладка «Календарь». */
function handleBack() {
  if (ONB.active) { onbSkip(); return true; }
  if (SHEETS.length) { sheetBack(); return true; }
  if (UI.apiOpen) { toggleApi(false); return true; }
  if (UI.view !== 'month' && !UI.loading) { setView('month'); return true; }
  // другой месяц — к месяцу «сегодня» с тем днём, что был выбран до ухода
  if (monthAway()) { const sel = UI.homeSel || null; goMonth(curMonth(), 'back'); UI.sel = sel; if (sel) render({ keepScroll: true }); return true; }
  return false;
}
function regRowOf(id, source) { const rv = regularView(S); return [...rv.incomes, ...rv.payments, ...rv.hidden].find((r) => r.id === id && r.source === source) || null; }
function regName(r) {
  const n = r.source === 'bank' ? (r.kind === 'advance' || r.kind === 'salary' ? payw(r.kind).cap : nameOf(r.id).name) : r.title || '';
  return { name: n, lc: lcFirst(n) };
}
function recurringToggle(id, source, hide) {
  const r = regRowOf(id, source);
  const before = verdictLine();
  setS(setRecurringStatus(S, source, id, hide ? 'hidden' : 'confirmed'));
  if (hide) track('recurring_hide', recEvt(id, source));
  else track('recurring_confirm', { ...recEvt(id, source), confidence: r ? r.confidence : null });
  changed(hide ? 'recurring_hide' : 'recurring_confirm');
  persist();
  if (SHEETS.length) closeSheets(hide ? 'hidden' : 'restored');
  render({ keepScroll: true, focus: `rec|${id}` });
  const nm = r ? regName(r) : { name: '', lc: '' };
  let msg = hide ? t('toast.recurring.hide', { name: nm.name }) : t('toast.recurring.confirm', { name_lc: nm.lc, day: r && r.day ? r.day : '' });
  // вывод на главном изменился — тост говорит, как именно
  const after = verdictLine();
  if (after && after !== before) msg += `${/[.!?…]$/.test(msg) ? '' : '.'} ${t('toast.recurring.verdict', { verdict: lcFirst(after) })}`;
  toast(msg, hide ? { label: t('common.restore'), act: 'rec-restore', id, src: source } : null);
}
/** Текст строки-вывода по текущему прогнозу (без разметки): для тоста «Прогноз изменился: …». */
function verdictLine() {
  if (!O || O.fc.noBalance) return '';
  const v = verdictFor(S, O.fc);
  if (v.thin) return thinText(v.thin, 'month.verdict.thin_short', 'month.verdict.thin_income');
  const p = { gap_date: v.date ? fdate(v.date) : '', deficit: num(v.deficit || 0), payout_gen: payw(v.payout).gen, payday: v.payday ? fdate(v.payday) : '', days: v.days || 0 };
  return t(VERDICT_KEY[v.key], p);
}

// ---------------------------------------------------------------------
// Обработчики: нажатия, формы, клавиатура
// ---------------------------------------------------------------------
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-act]');
  if (!b) { if (e.target === $('wrap') && SHEETS.length) popSheet('close'); return; }
  if (b.getAttribute('aria-disabled') === 'true' || b.disabled) return;
  const a = b.dataset.act;
  const id = b.dataset.id;
  const screen = b.dataset.screen || (UI.view === 'offers' ? 'offers' : 'month');
  switch (a) {
    case 'prev': case 'next': {
      if (UI.loading) break;
      const [lo, hi] = monthRange();
      const mk = shiftMonth(UI.month, a === 'prev' ? -1 : 1);
      if (mk < lo || mk > hi) break;
      if (UI.view === 'month') goMonth(mk, 'arrows');
      else if (UI.view === 'spend') { UI.month = mk; newScreen(); track('month_open', { month: mk, from: 'spend' }); render(); $('scroll').scrollTop = 0; navSync(); }
      if (b.disabled) { const other = $(a === 'prev' ? 'hdrNext' : 'hdrPrev'); if (other && !other.disabled) other.focus({ preventScroll: true }); }
      break;
    }
    case 'view': if (b.closest('#scroll') || b.closest('#tabbar')) setView(b.dataset.v); break;
    case 'year': yearSheet(b); break;
    case 'year-month': closeSheets(); goMonth(b.dataset.month, 'year'); renderTabs(true); break;
    case 'day': selectDay(b.dataset.date, b); break;
    case 'day-sheet': daySheet(b.dataset.date, b); break;
    case 'show-gap': {
      const tg = shortTarget(b.dataset.date);
      closeSheets();
      if (tg.need && tg.month) {
        if (tg.month !== UI.month || UI.view !== 'month') goMonth(tg.month, 'arrows');
        requestAnimationFrame(() => scrollToNeed(tg.need.id));
      }
      break;
    }
    case 'verdict': {
      const v = UI.verdict;
      if (!v) break;
      const st = v.state === 'short' ? 'short' : 'ok';
      track('verdict_tap', { state: st });
      if (st === 'short') goGap(v);
      else {
        const toPay = payCardOn();
        if (UI.month !== curMonth()) goMonth(curMonth(), 'arrows');
        requestAnimationFrame(() => {
          const el = (toPay && $('scn-pay')) || $('b-fc');
          if (!el) return;
          el.scrollIntoView({ block: 'start', behavior: reduceMotion() ? 'auto' : 'smooth' });
          focusHeading(el);
        });
      }
      break;
    }
    case 'balance': balanceSheet(b); break;
    case 'found': foundSheet(b.dataset.from || 'calendar', b); break;
    case 'found-confirm': foundAnswer(true); break;
    case 'found-hide': foundAnswer(false); break;
    case 'events': eventsSheet(b); break;
    case 'legend': legendSheet(b); break;
    case 'how': howSheet(b); break;
    case 'settings': settingsSheet(b); break;
    case 'wallet-del': walletDel(b.dataset.id); break;
    case 'wallet-use': walletUse(b.dataset.id); break;
    case 'whatif-sheet': whatIfSheet(b); break;
    case 'add-open': if (!UI.loading) addSheet(b.dataset.day, b.dataset.from || 'day', b); break;
    case 'manual-delete': {
      setS({ ...S, manual: S.manual.filter((x) => x.id !== id) });
      changed('manual_add');
      persist();
      closeSheets();
      render({ keepScroll: true });
      toast(t('toast.manual.delete'));
      break;
    }
    case 'about': if (!sheetOpen('about')) { track('view_open', { view: 'about' }); aboutSheet(b); } break;
    case 'tour': tourGo(b.dataset.v, b); break;
    case 'try-toggle': {
      UI.tryOpen = !UI.tryOpen;
      renderPanel();
      const top = sheetTop();
      if (top && top.kind === 'about') refreshSheet();
      break;
    }
    case 'api-sheet': apiSheet(b); break;
    case 'licenses': if (!sheetOpen('licenses')) licensesSheet(b); break;
    case 'api-toggle': toggleApi(); break;
    case 'sheet-close': popSheet('close'); break;
    case 'retry': startLoad('retry'); break;
    case 'fail-statements': setMode('statements'); break;
    case 'mode': setMode(b.dataset.v === 'statements' ? 'statements' : 'api'); break;
    case 'theme': {
      const v = ['system', 'light', 'dark'].includes(b.dataset.v) ? b.dataset.v : 'system';
      applyTheme(v, true);
      track('theme_change', { theme: v });
      for (const g of document.querySelectorAll('[data-act="theme"]')) g.setAttribute('aria-pressed', String(g.dataset.v === v));
      toast(t('toast.theme', { theme_name: t(`settings.theme.${v}`).toLowerCase() }));
      break;
    }
    case 'cat': UI.limitEdit = null; categorySheet(b.dataset.cat, b.dataset.from || 'month', b); break;
    case 'limit-edit': case 'limit-period': case 'limit-save': case 'limit-remove': limitAction(b.dataset.act, b); break;
    case 'spend-period': setSpendPeriod(b.dataset.p); break;
    case 'sub-add': case 'sub-rename': case 'sub-rename-save': case 'sub-rename-cancel': case 'sub-del': subAction(a, b); break;
    case 'op-sub-edit': case 'op-sub-pick': case 'op-sub-remember': case 'op-sub-save': case 'op-sub-cancel': opSubAction(a, b); break;
    case 'op-tag': opTag(b.dataset.tag); break;
    case 'cat-mode': setCatsMode(b.dataset.v); break;
    case 'sort-open': sortSheet(b); break;
    case 'sort-ok': case 'sort-other': sortAnswer(a === 'sort-ok'); break;
    case 'op': opSheet(id, b.dataset.kind === 'review' ? REVIEW_OPS : CAL_OPS, b); break;
    case 'op-edit': case 'op-cancel': {
      const top = sheetTop();
      if (!top || top.kind !== 'op') break;
      top.data.editing = a === 'op-edit';
      top.data.cat = null;
      top.data.remember = true;
      paintSheet({ focus: true });
      break;
    }
    case 'op-cat': { const top = sheetTop(); if (top && top.kind === 'op') { top.data.cat = b.dataset.cat; refreshSheet(); } break; }
    case 'op-remember': { const top = sheetTop(); if (top && top.kind === 'op') { top.data.remember = !top.data.remember; refreshSheet(); } break; }
    case 'op-save': saveCategory(); break;
    case 'rec-hide': case 'rec-restore': recurringToggle(id, b.dataset.src === 'statement' ? 'statement' : 'bank', a === 'rec-hide'); break;
    case 'rec-open': recSheet(id, b.dataset.src === 'statement' ? 'statement' : 'bank', b); break;
    case 'rec-ask-hide': recAskHide(id, b.dataset.src === 'statement' ? 'statement' : 'bank', b); break;
    case 'reg-toggle': UI.regOpen = !UI.regOpen; render({ keepScroll: true }); break;
    case 'offer-open': { const o = findOffer(id); if (o) offerSheet(o, screen, b); break; }
    case 'offer-apply': case 'sheet-accept': { const o = findOffer(id); if (o) doAccept(o, screen); break; }
    case 'offer-decline': { const o = findOffer(id); if (o) doDecline(o, screen); break; }
    case 'offer-cancel': doCancel(id); break;
    case 'offer-restore': doRestore(id); break;
    case 'term': {
      const months = +b.dataset.months;
      UI.terms[id] = months;
      track('offer_term_select', { offer_id: id, months });
      refreshSheet();
      break;
    }
    case 'why': {
      const p = document.getElementById(b.getAttribute('aria-controls'));
      const open = b.getAttribute('aria-expanded') !== 'true';
      b.setAttribute('aria-expanded', String(open));
      b.textContent = t(open ? 'common.why_hide' : 'common.why');
      if (p) p.hidden = !open;
      if (open) track('why_open', { offer_id: id, screen: b.dataset.screen });
      break;
    }
    case 'goto-offers': {
      const grp = b.dataset.group;
      closeSheets();
      setView('offers');
      if (grp) requestAnimationFrame(() => { const el = $(gid(grp)); if (el) { el.scrollIntoView({ block: 'start', behavior: reduceMotion() ? 'auto' : 'smooth' }); focusHeading(el); } });
      break;
    }
    case 'rule': ruleSheet(b); break;
    case 'mydata': mydataSheet(b); break;
    case 'offers-consent': answerOffersConsent(b.dataset.v === '1', b.dataset.where || 'need'); break;
    case 'offers-ask': consentOffersSheet(b.dataset.where === 'offers' ? 'offers' : 'need', b); break;
    case 'offers-toggle': toggleOffers(b); break;
    case 'offers-back': hideToast(); consentOffersSheet('data', null); break;
    case 'cat-undo': undoCategory(); break;
    case 'st-offers-toggle': toggleStatementOffers(b); break;
    case 'st-offers-answer': answerStatementOffers(b.dataset.v === '1'); break;
    case 'score-sheet': scoreSheet(b); break;
    case 'delete-one': confirmSheet('one', id, b); break;
    case 'md-del': confirmSheet(b.dataset.what, null, b); break;
    case 'md-confirm': doDelete(b.dataset.what, b.dataset.id); break;
    case 'import-open': openImport(b.dataset.entry || 'accounts', b); break;
    case 'imp-consent': acceptImportConsent(); break;
    case 'imp-decline': popSheet('decline'); break;
    case 'imp-how': toggleHow(); break;
    case 'imp-how-err':
      if (!IMP) break;
      IMP.how = true;
      IMP.err = null;
      track('statement_import_request', { platform: viaPlatform() });
      setStep(hasStatementConsent() ? 'get' : 'consent');
      break;
    case 'imp-sample': useSample(); break;
    case 'imp-bank': requestBank(); break;
    case 'imp-pick': openPicker(); break;
    case 'imp-cancel': importBack(); break;
    case 'imp-other': {
      if (!IMP) break;
      if (IMP.step === 'password') {
        track('statement_import_password', { result: 'cancel' });
        track('statement_import_error', { code: 'encrypted', via: IMP.file ? IMP.file.via : null });
      }
      if (IMP.file) IMP.file.bytes = null;
      IMP.file = null;
      IMP.err = null;
      setStep(hasStatementConsent() ? 'get' : 'consent');
      if (hasStatementConsent()) openPicker();
      break;
    }
    case 'imp-rec': if (IMP) { IMP.on[id] = !IMP.on[id]; refreshSheet(); } break;
    case 'imp-more': if (IMP) { IMP.more = true; refreshSheet(); } break;
    case 'imp-review': reviewSheet(b); break;
    case 'imp-add': addImport(); break;
    case 'imp-discard': discardImport(); break;
    case 'imp-to-statements': importToStatements(); break;
    case 'rv-filter': if (IMP) { IMP.filter = b.dataset.v; refreshSheet(); } break;
    case 'pw-show': {
      const inp = $('pwIn');
      if (!inp) break;
      const show = inp.type === 'password';
      inp.type = show ? 'text' : 'password';
      b.setAttribute('aria-pressed', String(show));
      b.textContent = t(show ? 'import.password.hide' : 'import.password.show');
      break;
    }
    case 'pwa-install': {
      const ev = UI.installEvt;
      if (!ev) break;
      UI.installEvt = null;
      ev.prompt();
      ev.userChoice.then((c) => { track('pwa_install', { result: c && c.outcome === 'accepted' ? 'accepted' : 'dismissed' }); if (sheetOpen('about')) refreshSheet(); }, () => {});
      break;
    }
    case 'onb-again':
      SETTINGS.onboarded = false;
      saveSettings();
      toast(t('toast.onb.again'));
      onbStart();
      break;
    case 'onb-demo': onbChoose('demo'); break;
    case 'onb-statements': onbChoose('statements'); break;
    case 'onb-skip': onbSkip(); break;
    case 'onb-screen': onbScreen(Math.min(3, Math.max(1, +b.dataset.n || 1))); break;
    case 'onb-next': showTip(3); break;
    case 'onb-done': onbFinish('done', 3); break;
    // сценарии «что будет, если…»: день выплаты, «Планирую покупку», лист условий, «Мои данные» и переключатель демо
    case 'buy-open': buyOpen(b.dataset.from === 'day' ? 'day' : 'home', b.dataset.date, b); break;
    case 'buy-edit': buyEdit(); break;
    case 'buy-regular': if (BUY && !BUY.sc) { buyInput(); BUY.regular = !BUY.regular; refreshSheet(); } break;
    case 'buy-savings': if (BUY && !BUY.sc) { buyInput(); BUY.useSavings = !BUY.useSavings; refreshSheet(); } break;
    case 'buy-add': buyAdd(b.dataset.v === 'move' ? 'move' : b.dataset.v === 'plan' ? 'plan' : 'own'); break;
    case 'buy-plan': buyPlan(); break;
    case 'buy-keep': buyKeep(); break;
    case 'buy-compare': buyCompare(); break;
    case 'buy-term': buyTerm(+b.dataset.months); break;
    case 'scn-terms': termsSheet(b.dataset.v, b); break;
    case 'scn-calc': calcSheet(b.dataset.v === 'purchase' ? 'purchase' : 'payday', b); break;
    case 'scn-why': scnWhy(b); break;
    case 'scn-transfer': transferSheet(b); break;
    case 'scn-choose': chooseSheet(b); break;
    case 'scn-save-now': if (PD && PD.show) { UI.scnAmount = PD.suggested; transferSheet(b); } break;
    case 'scn-transfer-ok': doTransfer(); break;
    case 'scn-undo': undoTransfer(id); break;
    case 'scn-keep': scnDecline('keep'); break;
    case 'scn-later': scnDecline('later'); break;
    case 'scn-optout': scnDecline('opt_out'); break;
    case 'scn-pin': scnPin(); break;
    case 'scn-unpin': scnUnpin(); break;
    case 'scn-goto': scnGoto(); break;
    case 'scn-consent': consentOffersSheet('scenario', b); break;
    case 'scn-toggle': scnToggle(); break;
    case 'scn-resume': scnResume(); break;
    case 'scn-plans-del': plansDelete(); break;
    case 'plan-transfer': planTransfer(b.dataset.plan, b.dataset.date); break;
    case 'plan-delete': planDelete(b.dataset.plan); break;
    case 'purchase-delete': purchaseDelete(id); break;
    case 'whatif': setReserve(!UI.reserve); break;
    case 'whatif-off': setReserve(false); break;
    default: break;
  }
});
document.addEventListener('submit', (e) => {
  const id = e.target.id;
  if (id === 'addForm') { e.preventDefault(); saveAdd(); }
  else if (id === 'setForm') { e.preventDefault(); saveSettingsForm(); }
  else if (id === 'walletForm') { e.preventDefault(); walletAdd(); }
  else if (id === 'balForm') { e.preventDefault(); saveBalance(); }
  else if (id === 'pwForm') { e.preventDefault(); submitPassword(); }
  else if (id === 'buyForm') { e.preventDefault(); buyCalc(); }
});
document.addEventListener('input', (e) => {
  const id = e.target.id;
  if (id === 'fAmt' || id === 'fDay') updateAddForm();
  else if (id === 'bWhat' || id === 'bAmt' || id === 'bDate') buyInput();
  else if (id === 'scnRange') scnSlide(+e.target.value, 'range');
  else if (id === 'wiRange') whatIfInput(e.target);
  else if (id === 'scnAmt') { const v = parseNum(e.target.value); if (v > 0) scnSlide(v, 'field'); }
});
// поле суммы дня выплаты: после ввода — сумма в пределах ползунка и с его шагом
document.addEventListener('change', (e) => {
  if (e.target.id !== 'scnAmt') return;
  const save = PD && PD.show ? PD.variants.find((v) => v.id === 'save') : null;
  if (!save) return;
  const v = parseNum(e.target.value);
  const step = save.step || 1000;
  scnSlide(Number.isFinite(v) && v > 0 ? Math.round(v / step) * step : UI.scnAmount, 'change');
});
const focusables = (root) => [...root.querySelectorAll('button,input,select,textarea,a[href],pre[tabindex],[tabindex="0"]')].filter((x) => !x.disabled && x.offsetParent !== null);
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    if (ONB.active) { e.preventDefault(); onbSkip(); return; }
    if (SHEETS.length) { e.preventDefault(); sheetBack(); return; }
    if (UI.apiOpen) { e.preventDefault(); toggleApi(false); }
    return;
  }
  // ползунок суммы дня выплаты: стрелки — шаг 1 000 ₽ (сам ползунок), Page Up и Page Down — 10 000 ₽ (дизайн сценариев, 3.7)
  if (e.target.id === 'scnRange' && (e.key === 'PageUp' || e.key === 'PageDown')) {
    e.preventDefault();
    scnSlide(+e.target.value + (e.key === 'PageUp' ? 10000 : -10000), 'key');
    return;
  }
  // сетка календаря: одна остановка Tab, по дням — стрелками
  const cell = e.target.closest && e.target.closest('#b-cal .day[role="gridcell"]');
  if (cell && !e.altKey && !e.ctrlKey && !e.metaKey && gridKey(e, cell)) return;
  // стрелки в радиогруппах: срок кредита и категории
  const r = e.target.closest && e.target.closest('[role="radio"]');
  if (r && ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) {
    e.preventDefault();
    const list = [...r.parentElement.querySelectorAll('[role="radio"]')];
    const i = list.indexOf(r) + (e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : -1);
    const nb = list[(i + list.length) % list.length];
    nb.click();
    const again = nb.dataset.fk ? document.querySelector(`[data-fk="${CSS.escape(nb.dataset.fk)}"]`) : nb;
    if (again) again.focus();
    return;
  }
  // Tab внутри листа или подсказки не уходит за их пределы (фон — inert, левая панель остаётся доступной)
  if (e.key === 'Tab' && (SHEETS.length || ONB.active)) {
    const root = ONB.active ? $('onb') : $('sheet');
    const f = focusables(root);
    if (!f.length) return;
    const first = f[0], last = f[f.length - 1];
    if (!root.contains(document.activeElement) && !$('panel').contains(document.activeElement)) { e.preventDefault(); first.focus(); return; }
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  }
});
// блик на стекле следует за указателем
document.addEventListener('pointermove', (e) => {
  const g = e.target.closest && e.target.closest('.glass');
  if (!g) return;
  const rc = g.getBoundingClientRect();
  g.style.setProperty('--mx', `${e.clientX - rc.left}px`);
  g.style.setProperty('--my', `${e.clientY - rc.top}px`);
}, { passive: true });
let resizeTimer = 0;
window.addEventListener('resize', () => {
  moveBlob();
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => { if (ONB.active && ONB.step > 1) showTip(ONB.step); }, 150);
});
if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => { moveBlob(); if (!UI.loading) measureCharForms(); });

// ---------------------------------------------------------------------
// Установка на ПК (PWA): только по http(s) и не в Android-оболочке; с диска (file://) приложение работает без неё
// ---------------------------------------------------------------------
function setupPwa() {
  if (!/^https?:$/.test(location.protocol) || location.origin === SHELL_ORIGIN) return;
  const link = document.createElement('link');
  link.rel = 'manifest';
  link.href = 'manifest.webmanifest';
  document.head.appendChild(link);
  // значок вкладки — из папки приложения, иначе браузер запросит несуществующий /favicon.ico
  const icon = document.createElement('link');
  icon.rel = 'icon';
  icon.type = 'image/svg+xml';
  icon.href = 'icons/icon.svg';
  document.head.appendChild(icon);
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => { /* без офлайн-кэша приложение работает так же */ });
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    UI.installEvt = e;
    if (sheetOpen('about')) refreshSheet();
  });
  window.addEventListener('appinstalled', () => { UI.installEvt = null; });
}

/** После загрузки данных: замер подписей, подсказки первого запуска, отложенный файл из «Поделиться». */
function afterData() {
  measureCharForms();
  if (ONB.pendingTip && !ONB.active) { const s = ONB.pendingTip; ONB.pendingTip = 0; setTimeout(() => showTip(s), 60); }
  flushOnbDone();
  if (UI.pendingShared && !ONB.active && !ONB.pendingTip) { const f = UI.pendingShared; UI.pendingShared = null; onSharedFile(f); }
  if (isDesktop() && !isStatements() && !UI.scoredPanel) { UI.scoredPanel = true; track('scoring_block_view', { screen: 'panel' }); }
}

// ---------------------------------------------------------------------
// window.__fc — для сценариев проверки (qa/tools/app_flows.py, tools/android/emulate_shell.py): только копии.
// Живых ссылок на состояние и интерфейс снаружи нет: изменить через __fc ничего нельзя (docs/tech/app.md, 12.3).
// ---------------------------------------------------------------------
/**
 * Глубокая копия, замороженная на всех уровнях (как structuredClone, но без ошибок на функциях): функции
 * не копируются, байты файлов наружу не отдаются (null), события, элементы страницы и другие объекты среды
 * заменяются признаком true.
 */
function frozenCopy(v, seen = new Map()) {
  if (v === null || typeof v !== 'object') return typeof v === 'function' ? undefined : v;
  if (seen.has(v)) return seen.get(v);
  if (v instanceof Date) return Object.freeze(new Date(v.getTime()));
  if (ArrayBuffer.isView(v) || v instanceof ArrayBuffer || (typeof Blob !== 'undefined' && v instanceof Blob)) return null;
  let out;
  if (Array.isArray(v)) {
    out = [];
    seen.set(v, out);
    for (const x of v) { const c = frozenCopy(x, seen); out.push(c === undefined ? null : c); }
  } else if (v instanceof Map) {
    out = new Map();
    seen.set(v, out);
    for (const [k, x] of v) out.set(k, frozenCopy(x, seen));
  } else if (v instanceof Set) {
    out = new Set();
    seen.set(v, out);
    for (const x of v) out.add(frozenCopy(x, seen));
  } else {
    const proto = Object.getPrototypeOf(v);
    if (proto !== Object.prototype && proto !== null) return true;
    out = {};
    seen.set(v, out);
    for (const k of Object.keys(v)) { const c = frozenCopy(v[k], seen); if (c !== undefined) out[k] = c; }
  }
  return Object.freeze(out);
}
/** Поля UI с данными, которые копируются целиком; остальные объекты (файл из «Поделиться» с его именем, событие установки, отложенные действия) — только признак true. */
const UI_DATA = new Set(['terms', 'charForm', 'pin', 'verdict', 'lastLink']);
function uiCopy() {
  const out = {};
  for (const [k, v] of Object.entries(UI)) out[k] = v !== null && (typeof v === 'object' || typeof v === 'function') ? (UI_DATA.has(k) ? frozenCopy(v) : true) : v;
  return Object.freeze(out);
}
const FC_API = Object.freeze({
  get state() { return frozenCopy(S); }, get offers() { return frozenCopy(O); }, get mode() { return MODE; }, get importStep() { return IMP ? IMP.step : null; },
  get ui() { return uiCopy(); }, rules: frozenCopy(RULES),
  audit: () => frozenCopy(auditCareful(EV, CAREFUL)), auditEvents: () => frozenCopy(auditEvents(EV)),
  missing: () => window.__fcMissing.slice(), storageKeys: () => store.keys(),
  get scenario() { return frozenCopy(PD); }, get purchase() { return frozenCopy(BUY); },
  auditScenario: () => frozenCopy(auditScenarioEvents(EV)), lastLink: () => frozenCopy(UI.lastLink),
});

// ---------------------------------------------------------------------
// Старт
// ---------------------------------------------------------------------
(function init() {
  let theme = 'system';
  try { theme = localStorage.getItem(THEME_KEY) || 'system'; } catch (e) { /* без хранилища — как в системе */ }
  applyTheme(['system', 'light', 'dark'].includes(theme) ? theme : 'system', false);
  // для проверок: копии состояния, аудит журнала и ключи записей на устройстве; сам объект заменить нельзя
  Object.defineProperty(window, '__fc', { value: FC_API, writable: false, configurable: false, enumerable: false });
  buildPanel();
  installDrop();
  installNative();
  NAV = createNav({ history: window.history, target: window, getDepth: navDepth, onBack: () => handleBack() });
  setupPwa();
  track('app_start', { platform: PLATFORM, mode: modeCode(), first: !SETTINGS.onboarded });
  if (!SETTINGS.onboarded) onbStart();
  if (isStatements()) showStatements('load'); else startLoad('load');
})();
