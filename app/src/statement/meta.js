// =====================================================================
// Импорт выписок: сведения о выписке из шапки и подвала — период, счёт (последние 4 цифры),
// входящий и исходящий остаток, итоги поступлений и списаний, напечатанные банком.
// =====================================================================

import { cleanText, foldText, findDates, amountInText, digitsOf, toKop } from './text.js';

const OPENING_RE = /(входящ\S*\s+(остаток|сальдо|баланс)|остат\S*\s+(на\s+начало|входящ)|сальдо\s+(на\s+начало|входящ)|баланс\s+на\s+начало|начальн\S*\s+(остаток|баланс|сальдо)|остаток\s+средств\s+на\s+начало|opening\s+balance)/;
const CLOSING_RE = /(исходящ\S*\s+(остаток|сальдо|баланс)|остат\S*\s+(на\s+конец|исходящ)|сальдо\s+(на\s+конец|исходящ)|баланс\s+на\s+конец|конечн\S*\s+(остаток|баланс|сальдо)|остаток\s+средств\s+на\s+конец|closing\s+balance)/;
const BALANCE_ON_RE = /(остаток|баланс|сальдо)\s+(средств\s+)?на\s+(\d{1,2}[./]\d{1,2}[./]\d{2,4}|\d{1,2}\s+[а-яё]+\s+\d{4})/;
const INCOME_RE = /(всего\s+поступил\S*|всего\s+зачислен\S*|итого\s+(поступлени\S*|зачислени\S*|приход\S*|пополнени\S*)|сумма\s+(поступлений|зачислений|пополнений)|поступлени\S*|зачислени\S*|пополнени\S*|приход\S*|кредитов\S*\s+оборот\S*|оборот\S*\s+по\s+кредиту|доход\S*|получено|deposits|credits)/g;
const EXPENSE_RE = /(всего\s+списан\S*|итого\s+(списани\S*|расход\S*|трат\S*)|сумма\s+(списаний|расходов|трат)|списани\S*|расход\S*|траты|потрачено|дебетов\S*\s+оборот\S*|оборот\S*\s+по\s+дебету|withdrawals|debits)/g;
const PERIOD_KW = /период|выписк|за\s+время|^\s*с\s+\d|statement period/;
const ACCOUNT_RE = /(сч[её]т[ау]?|счета|№\s*сч\S*|номер\s+сч\S*|расч[её]тн\S*\s+сч\S*|account)\D{0,30}?((?:\d[ .\-]?){19}\d)(?!\d)/i;
// маска счёта без полного номера: «Счёт ••1234», «по счёту ****1234», «Счёт № 40817 810 *** 1234»
const ACCOUNT_MASK_RE = /(сч[её]т[ау]?|счета|account)\s*(?:№\s*)?[:№]?\s*(?:[*xхX•·]{1,8}\s?|(?:\d[ .\-]?){4,8}[*xхX•·]{2,}[ \-*xхX•·]*)(\d{4})(?!\d)/i;
const CARD_RE = /(карт[аеыу]|card)\D{0,20}?((?:\d{4}[ \-]?){3}\d{4}|(?:\d[ \-]?){4,6}[*xхX•·]{2,}[ \-*xхX•·]*\d{4}|[*xхX•·]{2,}\s?\d{4}|••\d{4})/i;
const CURRENCY_RE = /валют\S*(\s+сч[её]т\S*)?\s*[:\-]?\s*(rub|rur|руб\S*|российск\S* рубл\S*|usd|eur|cny|доллар\S*|евро|юан\S*)/i;
const MONTH_WORDS = 'январ[ья]|феврал[ья]|марта?|апрел[ья]|ма[йя]|июн[ья]|июл[ья]|августа?|сентябр[ья]|октябр[ья]|ноябр[ья]|декабр[ья]';
// Подытоги внутри таблицы — за страницу, месяц, день, «перенос»: это не итоги и не остатки периода
const SUBTOTAL_RE = /страниц|перенос|на\s+(начало|конец)\s+(дня|месяца)|^(итого|всего|обороты)\s+(за\s+)?(день|сутки|месяц|январ|феврал|март|апрел|ма[йя]|июн|июл|август|сентябр|октябр|ноябр|декабр|\d{1,2}[./]\d{1,2})/;
const PERIOD_TOTAL_RE = /за\s+(весь\s+)?период|по\s+выписке|итого\s+по\s+сч[её]ту/;
/** Строка — подытог (страница, месяц, день), а не итог периода. */
function isSubtotal(f) {
  return SUBTOTAL_RE.test(f) && !PERIOD_TOTAL_RE.test(f);
}
/** Предел длины строки шапки для разбора (знаков): длинная строка — не подпись поля. */
const MAX_META_CHARS = 1000;

function labelAmount(f, re) {
  re.lastIndex = 0;
  for (const m of f.matchAll(re)) {
    const a = amountInText(f, m.index + m[0].length);
    if (!a) continue;
    // сумма должна идти сразу за меткой: между ними — только знаки, даты, «за период», «руб.»
    const between = f.slice(m.index + m[0].length, a.index);
    if (/[а-яa-z]{3,}/.test(between.replace(/за\s+период|на\s+\d{1,2}[./]\d{1,2}[./]\d{2,4}|руб\S*|rub|₽|итого|всего|сумма|за\s+[а-я]+\s*(\d{4})?|с\s+\d{1,2}[./]\d{1,2}[./]\d{2,4}\s+по\s+\d{1,2}[./]\d{1,2}[./]\d{2,4}|по\s+\d{1,2}[./]\d{1,2}[./]\d{2,4}/g, ''))) continue;
    return a;
  }
  return null;
}

function periodFromText(text) {
  const f = foldText(text);
  if (!PERIOD_KW.test(f)) return null;
  const ds = findDates(f);
  if (ds.length >= 2 && ds[0].iso <= ds[1].iso) return { from: ds[0].iso, to: ds[1].iso };
  // «с 1 по 30 сентября 2026», «с 1 июля по 10 октября 2026»
  let m = f.match(new RegExp(`с\\s+(\\d{1,2})\\s+по\\s+(\\d{1,2})\\s+(${MONTH_WORDS})\\s+(\\d{4})`));
  if (m) {
    const a = findDates(`${m[1]} ${m[3]} ${m[4]}`)[0];
    const b = findDates(`${m[2]} ${m[3]} ${m[4]}`)[0];
    if (a && b) return { from: a.iso, to: b.iso };
  }
  m = f.match(new RegExp(`(\\d{1,2})\\s+(${MONTH_WORDS})\\s*(\\d{4})?\\s*(?:г\\.?)?\\s*(?:по|-|—|–)\\s*(\\d{1,2})\\s+(${MONTH_WORDS})\\s+(\\d{4})`));
  if (m) {
    const a = findDates(`${m[1]} ${m[2]} ${m[3] || m[6]}`)[0];
    const b = findDates(`${m[4]} ${m[5]} ${m[6]}`)[0];
    if (a && b) return { from: a.iso, to: b.iso };
  }
  return null;
}

/**
 * Сведения о выписке из строк вне таблицы и строк итогов.
 * → { periodFrom, periodTo, accountMask, currency, openingBalance, closingBalance, declaredIncome, declaredExpense, statementWords }
 */
export function extractMeta(lines, totals) {
  const res = {
    periodFrom: null, periodTo: null, accountMask: null, cardMask: null, currency: 'RUB', currencyNote: null,
    openingKop: null, closingKop: null, declaredIncomeKop: null, declaredExpenseKop: null, statementWords: 0,
  };
  const words = new Set();
  const onDates = [];
  for (const line of lines) {
    const text = cleanText(line.text).slice(0, MAX_META_CHARS);
    if (!text) continue;
    const f = foldText(text);
    for (const w of ['выписк', 'операци', 'остаток', 'период', 'сч', 'карт', 'поступлен', 'списан', 'баланс', 'движени', 'приход', 'расход', 'дебет', 'кредит', 'зачислен', 'оборот']) if (f.includes(w)) words.add(w);
    // остаток на начало или конец страницы, итог за месяц или день — не остатки и не итоги периода
    const sub = isSubtotal(f);
    if (!res.periodFrom) { const p = periodFromText(text); if (p) { res.periodFrom = p.from; res.periodTo = p.to; } }
    if (!res.accountMask) { const m = text.match(ACCOUNT_RE); if (m && digitsOf(m[2]).length === 20) res.accountMask = `••${digitsOf(m[2]).slice(-4)}`; }
    if (!res.accountMask) { const m = text.match(ACCOUNT_MASK_RE); if (m) res.accountMask = `••${m[2]}`; }
    if (!res.cardMask) { const m = text.match(CARD_RE); if (m) res.cardMask = `••${digitsOf(m[2]).slice(-4)}`; }
    const cur = f.match(CURRENCY_RE);
    if (cur && !/rub|rur|руб/.test(cur[2])) res.currencyNote = cur[2];
    if (!sub && res.openingKop == null && OPENING_RE.test(f)) { const a = amountInText(f, f.search(OPENING_RE)); if (a) res.openingKop = (a.sign < 0 ? -1 : 1) * toKop(a.value); }
    // исходящий остаток — последний напечатанный (в шапке и в конце таблицы он один и тот же)
    if (!sub && CLOSING_RE.test(f)) { const a = amountInText(f, f.search(CLOSING_RE)); if (a) res.closingKop = (a.sign < 0 ? -1 : 1) * toKop(a.value); }
    if (!sub && !OPENING_RE.test(f) && !CLOSING_RE.test(f) && BALANCE_ON_RE.test(f)) {
      const m = f.match(BALANCE_ON_RE);
      const d = findDates(m[3])[0];
      const a = amountInText(f, m.index + m[0].length);
      if (d && a) onDates.push({ iso: d.iso, kop: (a.sign < 0 ? -1 : 1) * toKop(a.value) });
    }
    const looksLikeOborot = /оборот/.test(f);
    if (looksLikeOborot && !sub) {
      const deb = f.match(/дебет\S*\s*[:\-]?\s*/);
      const cred = f.match(/кредит\S*\s*[:\-]?\s*/);
      if (deb && res.declaredExpenseKop == null) { const a = amountInText(f, deb.index + deb[0].length); if (a) res.declaredExpenseKop = toKop(a.value); }
      if (cred && res.declaredIncomeKop == null) { const a = amountInText(f, cred.index + cred[0].length); if (a) res.declaredIncomeKop = toKop(a.value); }
    }
    if (!sub && res.declaredIncomeKop == null && !OPENING_RE.test(f) && !CLOSING_RE.test(f)) { const a = labelAmount(f, INCOME_RE); if (a) res.declaredIncomeKop = toKop(a.value); }
    if (!sub && res.declaredExpenseKop == null && !OPENING_RE.test(f) && !CLOSING_RE.test(f)) { const a = labelAmount(f, EXPENSE_RE); if (a) res.declaredExpenseKop = toKop(a.value); }
  }
  // строки «Итого» в таблице: суммы под колонками «приход» и «расход». Итог за период важнее подытогов
  // за месяц и страницу; из нескольких итогов берём последний (нарастающий итог к концу таблицы — итог периода)
  const scoped = (totals || []).map((t) => ({ t, f: foldText(t.line && t.line.text) }));
  const period = scoped.filter((x) => PERIOD_TOTAL_RE.test(x.f));
  const pool = (period.length ? period : scoped.filter((x) => !isSubtotal(x.f))).reverse();
  for (const { t } of pool) {
    const am = t.a && t.a.amounts ? t.a.amounts : {};
    if (res.declaredIncomeKop == null && am.income && am.income[0]) res.declaredIncomeKop = toKop(am.income[0].value);
    if (res.declaredExpenseKop == null && am.expense && am.expense[0]) res.declaredExpenseKop = toKop(am.expense[0].value);
  }
  // «Остаток на 01.07.2026» без слов «входящий/исходящий» — по датам периода
  for (const o of onDates) {
    if (res.openingKop == null && res.periodFrom && o.iso <= res.periodFrom) res.openingKop = o.kop;
    else if (res.closingKop == null && res.periodTo && o.iso >= res.periodTo) res.closingKop = o.kop;
  }
  res.statementWords = words.size;
  return res;
}
