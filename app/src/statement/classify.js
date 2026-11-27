// =====================================================================
// Импорт выписок: направление (поступление / списание), тип операции, контрагент, категория.
// Направление: колонки «приход/расход» → знак суммы → режим документа (знак только у одной стороны)
// → цепочка остатков → ключевые слова → по умолчанию списание (с низкой уверенностью).
// Контрагент — без персональных данных (docs/security/pii-redaction-spec.md, раздел 6): переводы людям —
// «Перевод физлицу» / «Перевод от физлица», организации и магазины — по названию.
// =====================================================================

import { cleanText, foldText, toKop, findDates, lazyRe } from './text.js';
import { orgRe, hasLegalForm, maskLast4, splitTransferMessage, messageHint } from './pii.js';
import { explainCategory } from '../categories.js';

// граница слова слева без lookbehind: шаблоны ниже только проверяют наличие слова (.test)
const NW = '(?:^|[^а-яёa-z0-9])';
const NWA = '(?![а-яёa-z0-9])';
const INCOME_KW = /зачислени|поступлени|пополнени|возврат|перевод от|(?:сбп|sbp) от|от отправител|отпускн|входящ\S* перевод|заработн|зарплат|аванс|кешб[эе]к|кэшб[эе]к|cashback|бонус|начислени\S* процент|проценты на|выплат|пособи|пенси|стипенди|refund|внесени\S* налич|получен\S* перевод/;
// «плата за» — отдельным словом: «зарплата за октябрь» — поступление, а не плата за что-то
const EXPENSE_KW = /оплата|покупка|списани|сняти|выдач\S* налич|перевод (для|на|в|клиенту|физ|по номеру|с карты)|исходящ\S* перевод|комисси|(?:^|[^а-яё])плата за|квартплат|погашени|платеж|оплачено|абонентск/;
const CASH_OUT = /сняти\S* (наличн|в банкомат|со сч)|выдач\S* наличн|наличн\S* в банкомат|\batm\b|cash ?withdrawal/;
const CASH_IN = /внесени\S* наличн|взнос наличн|пополнени\S* (через|в) банкомат|cash ?deposit/;
const FEE = /комисси|плата за (обслуживание|уведомлени|смс|sms|пакет|выпуск|перевыпуск|информировани)|обслуживани\S* (карт|счет)|смс-информ|sms-информ|абонентск\S* плат\S* (за|банк)/;
const REFUND = /возврат|отмена (покупки|операции|оплаты)|refund|chargeback|возмещени/;
const CASHBACK = /кешб[эе]к|кэшб[эе]к|cashback|бонус|баллы|вознагражд/;
const INTEREST = /процент\S* (на остаток|по вкладу|по счету|за пользование остатком)|начислени\S* процент|выплата процент|капитализац/;
const OWN = /между (своими|собственными) счет|на свой счет|со своего|своего счета|своей карты|на свою карту|собственн\S* средств|перевод себе|между счетами клиента/;
const LOAN = /погашени|кредитн\S* карт|по кредит|кредит\S* договор|задолженност|ипотек|рассрочк|микрозайм|займ|заём|минимальн\S* платеж/;
// латиницей — «SBP Perevod IVANOV IVAN» (названия операций в выписках с латинскими терминалами)
const TRANSFER = new RegExp(`перевод|perevod|p2p|card2card|c2c|с карты на карту|по номеру телефона|${NW}сбп${NWA}|${NW}sbp${NWA}|система быстрых платежей|отправител|получател|${NW}кому${NWA}|${NW}от кого${NWA}`);
const SALARY = /заработн|зарплат|аванс|оплата труда|оклад|премия|отпускн/;
/** Категория банка, по которой операция — счёт за услуги (а не покупка): ЖКУ, связь, налоги и штрафы. */
const BILL_CATEGORY = /жку|жкх|коммунал|квартплат|связь|интернет|телевидени|налог|штраф|госпошлин/;
const BILL = new RegExp(`${NW}жку${NWA}|${NW}жкх${NWA}|коммунальн|квартплат|управляющ|еирц|электроэнерг|энергосбыт|водоканал|теплоснаб|газоснабж|капремонт|домофон|услуг\\S* связи|оператор связи|мобильн\\S* связ|интернет|телевидени|налог|штраф|госпошлин|обучени|образовани|детск\\S* сад|страхов|оплата услуг|по счету №|по квитанци`);
const TELECOM = /услуг\S*\s+(?:мобильной\s+|сотовой\s+)?связи|оператор\S*\s+связи|мобильн\S*\s+связ|сотов\S*\s+связ/;
const SHOP_WORDS = /кафе|ресторан|магазин|аптек|супермаркет/;
const SERVICE_ONLY_IN = /^(?:зачислени[ея]|поступлени[ея]|пополнени[ея])(?:\s+(?:денежных\s+)?средств)?$/i;
// Оплата магазину по QR-коду или через СБП — покупка (C2B), а не перевод человеку: название в кавычках — магазин
const C2B = new RegExp(`${NW}qr${NWA}|qr-?код|(?:оплат|покупк)\\S*\\s+(?:товаров\\s+и\\s+услуг\\s+)?(?:по|через)\\s+(?:сбп|sbp|системе быстрых платежей)`);
// MCC переводов и финансовых операций: такой MCC в переводе не говорит, что получатель — магазин
const TRANSFER_MCC = new Set([4829, 6010, 6011, 6012, 6050, 6051, 6211, 6529, 6530, 6531, 6532, 6533, 6534, 6535, 6536, 6537, 6538, 6540]);
// «ИП» кириллицей и латиницей: «IP SMIRNOVA A.S.», «I.P. SIDOROV», «INDIVIDUALNYY PREDPRINIMATEL IVANOV»
const IP_RE = /(?:^|[^А-Яа-яЁёA-Za-z])(ип|индивидуальн\S* предпринимател\S*|ip|i\.\s?p\.|ie|individual\S*\s+predprinimatel\S*)(?![А-Яа-яЁёA-Za-z])/i;
// Хвост с улицей и номером дома в контрагенте («ЖКУ Примерная ул., 7-15» → «ЖКУ»): адрес не показываем
const ADDRESS_TAIL_RE = /[\s,;]+(?:(?:[А-ЯЁ][а-яё]+\s+){0,2}(?:ул\.?|улица|пр-т|пр-кт|просп\.?|проспект|пр\.|проезд|пр-д|пер\.|переулок|ш\.|шоссе|наб\.|набережная|б-р|бульвар|мкр\.?|микрорайон|площадь|пл\.)(?:\s*[А-ЯЁ][а-яё]+){0,2})\s*,?\s*(?:(?:д\.?|дом)\s*)?\d.*$/;

const PREFIX_RE = /^(оплата товаров(\s+и|\/)?\s*услуг|оплата услуг(?=\s*$)|оплата (?:по |через )?(?:qr-?коду?|qr|сбп)(?:\s+(?:сбп|qr))?|оплата qr|безналичная оплата|безналичн\S* покупк\S*|покупка товаров|оплата покупки|оплата|покупка|списание( средств)?|операция по карте|операция|retail|pos|card|платеж|платёж|возврат покупки|возврат|отмена покупки|в магазине)\s*[.:,\-–—]?\s*/i;
const LETTER = 'A-Za-zА-Яа-яЁё';
// шум в описании покупки: MCC, коды авторизации, маски, суммы в валюте, город и страна, время, длинные номера
const NOISE_RES = Object.freeze([
  lazyRe(String.raw`(?<![A-Za-z])mcc\s*[:№]?\s*\d{4}(?!\d)`, 'gi'),
  lazyRe(String.raw`(код авторизации|авт\.?\s*код|код авт\.?|rrn|arn|референс|ref)\s*[:№]?\s*[\dA-Za-z]{4,}`, 'gi'),
  lazyRe(String.raw`(по\s+)?карт[аеыу]?\s*(№\s*)?••\d{4}`, 'gi'),
  lazyRe(String.raw`(по\s+)?сч[её]т[ау]?\s*(№\s*)?••\d{4}`, 'gi'),
  lazyRe('••\\d{4}', 'g'),
  lazyRe(String.raw`(?<![\d.,])\d{1,3}(?:[ \xa0]\d{3})*(?:[.,]\d{2})\s*(?:RUB|USD|EUR|CNY|KZT|BYN|GBP|TRY|AED|₽|руб\.?)(?![${LETTER}])`, 'gi'),
  // сумма с копейками без валюты: «Возврат 8 999,00 Кофейня «Ветка»» → «Возврат: Кофейня «Ветка»»; даты и время не задевает
  lazyRe(String.raw`(?<![\d.,:])\d{1,3}(?:[ \xa0]\d{3})*[.,]\d{2}(?![\d.,:]?\d)`, 'g'),
  lazyRe(String.raw`(?<![А-Яа-яЁё])(г\.|город)\s*[А-ЯЁ][а-яё\-]+(?:[ \-][А-ЯЁ][а-яё\-]+)?`, 'g'),
  lazyRe(`(?<![${LETTER}])(?:RUS|RU|РФ|Россия|Российская Федерация|MOSCOW|MOSKVA|SANKT[- ]PETERBURG|ST[- ]PETERSBURG|МОСКВА|САНКТ-ПЕТЕРБУРГ)(?![${LETTER}])`, 'gi'),
  lazyRe(String.raw`(?<![\d.])\d{1,2}:\d{2}(:\d{2})?(?!\d)`, 'g'),
  lazyRe(String.raw`(?<!\d)\d{6,}(?!\d)`, 'g'),
]);

/** Подписи контрагента без персональных данных (раздел 6 правил маскирования). */
export const LABELS = Object.freeze({
  pay: 'Оплата', income: 'Поступление', p2pIn: 'Перевод от физлица', p2pOut: 'Перевод физлицу', own: 'Перевод между своими счетами',
  cashOut: 'Снятие наличных', cashIn: 'Внесение наличных', fee: 'Комиссия банка', refund: 'Возврат покупки', cashback: 'Кешбэк',
  interest: 'Проценты на остаток', creditCard: 'Погашение кредитной карты', loan: 'Платёж по кредиту', telecom: 'Оплата услуг связи', salary: 'Зарплата',
});

/** Строка контрагента для интерфейса: без «<», «>», меток и управляющих символов, не длиннее 64 знаков. */
export function safeCounterparty(s, fallback) {
  let t = cleanText(String(s ?? '').replace(/[<>⟦⟧]/g, ' '));
  // непарная кавычка в начале или в конце (CSV с незакрытой кавычкой): «"Аптека» → «Аптека»
  if ((t.match(/"/g) || []).length === 1) t = cleanText(t.replace(/^"|"$/g, ''));
  if (t.length > 64) {
    t = t.slice(0, 64);
    const cut = t.lastIndexOf(' ');
    if (cut > 40) t = t.slice(0, cut);
    t = t.replace(/[\s,.;:\-–—«]+$/, '');
    if ((t.match(/«/g) || []).length > (t.match(/»/g) || []).length) t = `${t.slice(0, 63)}»`;
  }
  return t || fallback || LABELS.pay;
}

/** Первая организация в тексте: «ООО «Студия Вектор»», «ООО Ромашка». */
export function firstOrganization(text) {
  const re = orgRe();
  re.lastIndex = 0;
  const m = re.exec(String(text ?? ''));
  re.lastIndex = 0;
  if (!m) return null;
  const form = m[0].match(/^\S+/)[0];
  if (m[1] != null) return cleanText(`${form} «${cleanText(m[1])}»`);
  const name = stripNoise(m[2] || '');
  return name ? cleanText(`${form} ${name}`) : null;
}

function stripNoise(s) {
  let t = s;
  for (const re of NOISE_RES) t = t.replace(re(), ' ');
  for (const d of findDates(t).reverse()) t = t.slice(0, d.index) + ' ' + t.slice(d.end);
  return cleanText(t);
}

/** Описание покупки → название магазина (персональные данные redactor уже убрал). */
function merchantName(desc) {
  let s = stripNoise(desc);
  for (let k = 0; k < 4; k++) {
    const next = s.replace(PREFIX_RE, '');
    if (next === s) break;
    s = next;
  }
  const segs = s.split(/(?:\.\s+|;\s*|\s+\|\s+|\s+\/\s+|,\s+(?=[А-ЯЁA-Z]))/).map((x) => cleanText(x.replace(/^[\s.,:;\-–—]+|[\s.,:;\-–—]+$/g, ''))).filter((x) => /[А-Яа-яЁёA-Za-z]{2,}/.test(x));
  const quoted = segs.find((x) => /[«"]/.test(x));
  let pick = quoted || segs[0] || '';
  // после названия в кавычках часто идут город и страна заглавными — отрезаем
  pick = pick.replace(/»[\s\dA-ZА-ЯЁ.,\-]*$/, '»');
  return cleanText(pick).replace(/[\s,.;:\-–—]+$/, '');
}

/** Разрывы цепочки остатков при таком порядке строк (знак без явного источника может быть любым). */
function chainBreakCount(list) {
  let prevBal = null;
  let since = 0;
  let breaks = 0;
  for (const it of list) {
    if (!it.row.foreign && it.balanceKop != null && prevBal != null) {
      const diff = it.balanceKop - prevBal - since;
      const free = it.dirSource !== 'columns' && it.dirSource !== 'sign';
      if (diff !== it.kop && !(free && Math.abs(diff) === Math.abs(it.kop))) breaks++;
    }
    if (it.balanceKop != null) { prevBal = it.balanceKop; since = 0; } else if (it.row.foreign) { prevBal = null; since = 0; } else since += it.kop;
  }
  return breaks;
}

/** Строки каждого дня — в обратном порядке (дни остаются на своих местах). */
function reverseWithinDays(list) {
  const out = [];
  for (let i = 0; i < list.length;) {
    let j = i;
    while (j < list.length && list[j].row.date === list[i].row.date) j++;
    out.push(...list.slice(i, j).reverse());
    i = j;
  }
  return out;
}

/** Порядок строк с наименьшим числом разрывов цепочки: по дате и времени (если время есть у всех), исходный, обратный внутри дня. */
function bestOrder(items) {
  if (items.length < 2) return items;
  const cands = [];
  if (items.every((it) => it.row.time)) {
    const timed = items.map((it, i) => ({ it, i })).sort((a, b) => (a.it.row.date < b.it.row.date ? -1 : a.it.row.date > b.it.row.date ? 1
      : a.it.row.time < b.it.row.time ? -1 : a.it.row.time > b.it.row.time ? 1 : a.i - b.i)).map((x) => x.it);
    cands.push(timed);
  }
  cands.push(items);
  const base = chainBreakCount(items);
  if (base > 0 && items.some((it, i) => i > 0 && items[i - 1].row.date === it.row.date)) cands.push(reverseWithinDays(items));
  let best = cands[0];
  let bestBreaks = best === items ? base : chainBreakCount(best);
  for (const c of cands.slice(1)) {
    const n = c === items ? base : chainBreakCount(c);
    if (n < bestBreaks) { best = c; bestBreaks = n; }
  }
  return best;
}

/**
 * Строки таблицы → суммы со знаком. Возвращает { items: [{ row, kop, balanceKop, dirSource, skip? }], mode, newestFirst }.
 * mode: 'in-out' | 'signed' | 'plus' | 'both' | 'unsigned'. hint.openingKop — входящий остаток из шапки (для первой строки).
 * Строка с суммой в другой валюте (row.foreign) и остатком в рублях получает сумму по разнице остатков, если знак
 * сходится; иначе — skip: 'currency' (сумму в рублях не знаем, операцию не добавляем).
 */
export function resolveDirections(rows, hint) {
  const inOut = rows.some((r) => (r.income && r.income.value > 0) || (r.expense && r.expense.value > 0));
  const single = rows.filter((r) => r.amount && !(r.income && r.income.value > 0) && !(r.expense && r.expense.value > 0));
  const neg = single.filter((r) => r.amount.sign < 0).length;
  const pos = single.filter((r) => r.amount.sign > 0).length;
  let mode = inOut ? 'in-out' : neg && pos ? 'both' : neg ? 'signed' : pos ? 'plus' : 'unsigned';
  if (inOut && hint && hint.debitCredit) mode = 'in-out';
  const items = rows.map((row) => {
    let kop = null;
    let dirSource = 'default';
    const inc = row.income && row.income.value > 0 ? row.income : null;
    const exp = row.expense && row.expense.value > 0 ? row.expense : null;
    if (inc || exp) {
      kop = (inc ? toKop(inc.value) : 0) - (exp ? toKop(exp.value) : 0);
      dirSource = 'columns';
    } else if (row.amount) {
      const v = toKop(row.amount.value);
      if (row.amount.sign < 0) { kop = -v; dirSource = 'sign'; } else if (row.amount.sign > 0) { kop = v; dirSource = 'sign'; } else if (mode === 'signed') { kop = v; dirSource = 'mode'; } else if (mode === 'plus') { kop = -v; dirSource = 'mode'; } else {
        const f = foldText(`${row.description} ${row.extCategory}`);
        const inK = INCOME_KW.test(f);
        const exK = EXPENSE_KW.test(f);
        if (inK && !exK) { kop = v; dirSource = 'keyword'; } else if (exK && !inK) { kop = -v; dirSource = 'keyword'; } else { kop = -v; dirSource = 'default'; }
      }
    }
    const balanceKop = row.balance ? (row.balance.sign < 0 ? -toKop(row.balance.value) : toKop(row.balance.value)) : null;
    return { row, kop, balanceKop, dirSource };
  }).filter((x) => x.kop != null);
  // порядок документа: новые сверху → разворачиваем в хронологический
  let newestFirst = false;
  if (items.length >= 2) {
    const first = items[0].row.date;
    const last = items[items.length - 1].row.date;
    if (first > last) newestFirst = true;
  }
  if (newestFirst) items.reverse();
  // порядок внутри дня бывает обратным порядку дней (дни — новые сверху, внутри дня — по времени): если у всех строк
  // есть время — устойчивая сортировка по дате и времени; иначе, если цепочка остатков рвётся, — строки каждого дня
  // в обратном порядке. Остаётся порядок с меньшим числом разрывов цепочки (при равенстве — по времени, затем исходный)
  const order = bestOrder(items);
  if (order !== items) { items.length = 0; items.push(...order); }
  // цепочка остатков уточняет знак там, где он не задан явно
  let prevBal = null;
  let sinceKop = 0;
  const opening = hint && Number.isInteger(hint.openingKop) ? hint.openingKop : null;
  items.forEach((it, i) => {
    if (!it.row.foreign) return;
    it.fxSign = it.dirSource === 'sign' || it.dirSource === 'mode' || it.dirSource === 'columns' ? Math.sign(it.kop) : 0;
    if (i === 0 && opening != null) it.fxPrev = opening;
  });
  for (const it of items) {
    if (it.row.foreign) {
      // сумма в валюте операции: в рублях — разница остатков (знак должен совпасть с явным знаком суммы)
      const base = prevBal != null ? prevBal : it.fxPrev != null ? it.fxPrev : null;
      const diff = it.balanceKop != null && base != null ? it.balanceKop - base - sinceKop : 0;
      if (diff !== 0 && (!it.fxSign || Math.sign(diff) === it.fxSign)) { it.kop = diff; it.dirSource = 'fx'; } else it.skip = 'currency';
      if (it.balanceKop != null) { prevBal = it.balanceKop; sinceKop = 0; } else if (it.skip) { prevBal = null; sinceKop = 0; } else sinceKop += it.kop;
      continue;
    }
    if (it.balanceKop != null && prevBal != null) {
      const diff = it.balanceKop - prevBal - sinceKop;
      if (Math.abs(diff) === Math.abs(it.kop) && diff !== it.kop && it.dirSource !== 'columns' && it.dirSource !== 'sign') { it.kop = diff; it.dirSource = 'chain'; } else if (diff === it.kop) it.chainOk = true;
    }
    if (it.balanceKop != null) { prevBal = it.balanceKop; sinceKop = 0; } else sinceKop += it.kop;
  }
  return { items, mode, newestFirst };
}

const CURRENCY_WORDS = Object.freeze([
  [/^(?:rub|rur|руб\S*|₽|р\.?|810|643|российск\S* рубл\S*|рубл\S*)$/, 'RUB'], [/^(?:usd|840|\$|доллар\S*(?: сша)?)$/, 'USD'],
  [/^(?:eur|978|€|евро)$/, 'EUR'], [/^(?:cny|156|¥|юан\S*)$/, 'CNY'], [/^(?:kzt|398|тенге)$/, 'KZT'], [/^(?:byn|933|белорусск\S* рубл\S*)$/, 'BYN'],
  [/^(?:gbp|826|£|фунт\S*)$/, 'GBP'], [/^(?:try|949|лир\S*)$/, 'TRY'], [/^(?:aed|784|дирхам\S*)$/, 'AED'],
]);

/** Ячейка «Валюта» → код: «RUB», «руб.», «810», «₽» → 'RUB'; «USD», «доллар США» → 'USD'; непонятное → null. */
export function currencyOf(text) {
  const t = foldText(text).replace(/[.,]+$/, '');
  if (!t) return null;
  for (const [re, code] of CURRENCY_WORDS) if (re.test(t)) return code;
  return /^[a-z]{3}$/.test(t) ? t.toUpperCase() : null;
}

/**
 * Помечает строки с суммой в другой валюте (row.foreign = код): единственная колонка суммы, а валюта в соседней
 * колонке или у самой суммы — не рубли. Если есть колонка суммы в валюте счёта (или приход и расход), строку не трогаем.
 */
export function markForeignRows(rows, columns) {
  const cols = columns || [];
  const roles = new Set(cols.map((c) => c.role));
  const amountCol = cols.find((c) => c.role === 'amount');
  const inAccount = (roles.has('amount') && roles.has('amountOp')) || (amountCol && /сч[её]т|руб|₽|rub|rur/i.test(amountCol.text || ''));
  let n = 0;
  for (const r of rows) {
    if (inAccount || !r.amount || (r.income && r.income.value > 0) || (r.expense && r.expense.value > 0)) continue;
    const cur = currencyOf(r.currency) || r.amount.currency;
    if (cur && cur !== 'RUB') { r.foreign = cur; n++; }
  }
  return n;
}

/** «ИП» и слова о товаре из очищенного описания: «Оплата по QR СБП ИП» → «ИП», «Перевод ИП Цветы» → «ИП Цветы». */
function ipLabel(cleaned) {
  const m = cleaned.match(/(?:^|[^А-Яа-яЁё])((?:ИП|Индивидуальн\S*\s+предпринимател\S*)(?:\s.*)?)$/i);
  return m ? cleanText(m[1]) : null;
}

/**
 * Тип, контрагент и служебные признаки операции. redactor — из pii.js (описание уже без ПДн на выходе).
 * → { type, counterparty, kind, transfer, looseNames, note, hint, body, message, leak, mcc }; kind — для регулярных операций
 * и подсчёта (own, loan, p2p_in, org, salary…); body и message — части описания для подсчёта удалённого (сообщение отправителя
 * в результат не попадает); looseNames — оплата без MCC и правовой формы (правило пары имён шире, раздел 5.3 правил);
 * leak — вид данных, найденных контрольным проходом в подписи (её заменили на нейтральную).
 */
export function classifyOperation(row, kop, redactor) {
  const raw = cleanText(`${row.description}`);
  const f = foldText(`${row.description} ${row.extCategory}`);
  const income = kop > 0;
  const mccM = raw.match(/(?:^|[^A-Za-z])mcc\s*[:№]?\s*(\d{4})(?!\d)/i);
  const mcc = row.mcc != null ? row.mcc : mccM ? Number(mccM[1]) : null;
  // оплата по QR-коду или через СБП — покупка в магазине; перевод — только человеку или организации
  const transfer = !C2B.test(f) && (TRANSFER.test(f) || /^переводы?$/.test(foldText(row.extCategory)));
  // перевод: текст в кавычках и после «сообщение:» — сообщение отправителя; отрезаем до разбора, по нему только подсказка категории
  let body = raw;
  // колонка «Комментарий», «Сообщение» рядом с описанием (columns.js) — сообщение отправителя и в оплате (D-7)
  let message = cleanText(row.message || '');
  if (transfer) {
    const sp = splitTransferMessage(raw);
    body = sp.body;
    message = cleanText(`${sp.message} ${message}`);
  }
  const hint = messageHint(message);
  // зарплата, аванс, отпускные — в описании или в сообщении отправителя (слова о назначении выплаты, не имена)
  const salaryWord = SALARY.test(f) || SALARY.test(foldText(message));
  // в переводе признак организации — правовая форма, «ИП» или MCC магазина (не MCC переводов)
  const orgSign = transfer && (hasLegalForm(body) || IP_RE.test(body) || (Number.isInteger(mcc) && !TRANSFER_MCC.has(mcc)));
  // оплата без MCC и без правовой формы: имя из словаря рядом с любым словом с заглавной — имя человека, а не название
  const looseNames = !transfer && !income && !Number.isInteger(mcc) && !hasLegalForm(body) && !IP_RE.test(body);
  const red = redactor.redact(body, { count: false, transfer: transfer && !orgSign, looseNames });
  const cleaned = redactor.cleanTail(red.text);
  const ownByName = red.found.includes('fio');
  const org = firstOrganization(cleaned);
  const card = (raw.match(/(?:кредитн\S*\s+карт\S*|карт\S*)\s*(?:№\s*)?((?:\d{4}[ \-]?){3}\d{4}|\d{4,6}[*xхX•·]+\d{4}|[*xхX•·]{1,}\s?\d{4}|••\d{4})/i) || [])[1];
  const clean = (s) => redactor.cleanTail(redactor.redact(s, { count: false, transfer, looseNames }).text);
  let type;
  let counterparty;
  let kind = income ? 'income' : 'spend';
  if (CASH_OUT.test(f) && !income) { type = 'cash'; counterparty = LABELS.cashOut; kind = 'cash'; } else if (CASH_IN.test(f) && income) { type = 'cash'; counterparty = LABELS.cashIn; kind = 'cash'; } else if (FEE.test(f) && !income && !LOAN.test(f)) {
    type = 'fee';
    kind = 'fee';
    counterparty = LABELS.fee;
  } else if (income && REFUND.test(f)) {
    type = 'refund';
    kind = 'refund';
    const name = merchantName(clean(raw.replace(/возврат\S*(\s+(покупки|средств|оплаты|по операции))?\s*[:.\-–]?\s*/i, '')));
    counterparty = name ? `Возврат: ${name}` : LABELS.refund;
  } else if (income && CASHBACK.test(f)) { type = 'income'; counterparty = LABELS.cashback; kind = 'cashback'; } else if (income && INTEREST.test(f)) { type = 'income'; counterparty = LABELS.interest; kind = 'interest'; } else if (OWN.test(f) || (transfer && ownByName)) {
    type = 'transfer';
    counterparty = LABELS.own;
    kind = 'own';
  } else if (!income && LOAN.test(f)) {
    type = 'payment';
    kind = 'loan';
    const mask = card ? maskLast4(card) : null;
    counterparty = /карт/.test(f) ? `${LABELS.creditCard}${mask ? ` ${mask}` : ''}` : (org || LABELS.loan);
  } else if (transfer) {
    if (orgSign) {
      // ИП — человек, но платёж ему — оплата товара или услуги: «ИП» остаётся, имя удалено, категория — по MCC
      type = income ? 'income' : 'payment';
      counterparty = org || (IP_RE.test(body) ? ipLabel(cleaned) : null) || merchantName(cleaned);
      kind = income ? (salaryWord ? 'salary' : 'org') : 'org';
    } else if (income && salaryWord) {
      // зарплата, аванс, отпускные переводом: подпись «Зарплата»; название в кавычках не храним (D-6)
      type = 'income';
      counterparty = LABELS.salary;
      kind = 'salary';
    } else {
      type = 'transfer';
      counterparty = income ? LABELS.p2pIn : LABELS.p2pOut;
      kind = income ? 'p2p_in' : 'p2p_out';
    }
  } else if (income) {
    type = 'income';
    if (org) { counterparty = org; kind = salaryWord ? 'salary' : 'org'; } else if (salaryWord) { counterparty = LABELS.salary; kind = 'salary'; } else {
      // после очистки осталось только служебное слово («Зачисление», «Поступление средств») — нейтральная подпись
      const name = merchantName(cleaned);
      counterparty = name && !SERVICE_ONLY_IN.test(name) ? name : LABELS.income;
      kind = 'other_in';
    }
  } else if ((BILL.test(foldText(row.description)) || BILL_CATEGORY.test(foldText(row.extCategory))) && !SHOP_WORDS.test(f) && !(mcc >= 5000 && mcc <= 5999)) {
    // счёт за услуги — по описанию; категория банка «Образование» у книжного или MCC розницы — это покупка картой
    type = 'payment';
    kind = 'bill';
    counterparty = org || (TELECOM.test(f) ? LABELS.telecom : merchantName(cleaned)) || LABELS.pay;
  } else {
    type = 'card';
    counterparty = org || merchantName(cleaned) || LABELS.pay;
  }
  const fallback = type === 'transfer' && kind !== 'own' ? (income ? LABELS.p2pIn : LABELS.p2pOut) : (income ? LABELS.income : LABELS.pay);
  counterparty = safeCounterparty(counterparty, fallback);
  // улица и номер дома в подписи («ЖКУ Примерная ул., 7-15») — адрес: отрезаем, категория остаётся по описанию
  let leak = null;
  const noAddress = counterparty.replace(ADDRESS_TAIL_RE, '');
  if (noAddress !== counterparty && noAddress.trim()) { counterparty = cleanText(noAddress); leak = 'address'; }
  // контрольный проход: имя, номер или адрес в подписи — подпись нейтральная, место считается в отчёте
  const found = redactor.leakType(counterparty);
  if (found) { counterparty = fallback; leak = found; }
  // note — очищенное описание: по нему категория «по описанию»; в результат импорта оно не попадает
  return {
    type, counterparty, kind, transfer: transfer && !orgSign, looseNames, note: cleaned, hint, body, message, leak,
    mcc: Number.isInteger(mcc) && mcc >= 0 && mcc <= 9999 ? mcc : null,
  };
}

/**
 * Категория операции выписки (правил клиента здесь нет — они применяются в интерфейсе через categorize).
 * Перевод человеку с подсказкой из сообщения («аренда», «уроки») — категория по подсказке, а не «Переводы».
 */
export function categoryForStatement(op, cls, row) {
  if (op.type === 'transfer' && cls.hint) {
    const byHint = explainCategory({ amount: op.amount, type: op.type, counterparty: '', mcc: op.mcc, note: cls.hint }, []);
    if (byHint.id !== 'transfers') return byHint;
  }
  return explainCategory({ amount: op.amount, type: op.type, counterparty: op.counterparty, mcc: op.mcc, note: `${cls.note || ''} ${cls.hint || ''} ${row.extCategory || ''}` }, []);
}

/** Уверенность разбора строки 0…1. */
export function rowConfidence(item, row, cat) {
  let c = 0.95;
  if (item.dirSource === 'mode') c = 0.9;
  if (item.dirSource === 'keyword') c = 0.75;
  if (item.dirSource === 'default') c = 0.5;
  if (item.dirSource === 'fx') c = 0.8; // сумма в рублях — по разнице остатков, курс и комиссия банка в ней (условно)
  if (item.chainOk || item.dirSource === 'chain') c = Math.min(1, c + 0.05);
  if (!row.description) c -= 0.1;
  if (row.loose) c -= 0.1;
  if (cat && cat.source === 'default') c -= 0.05;
  return Math.max(0, Math.min(1, Math.round(c * 100) / 100));
}
