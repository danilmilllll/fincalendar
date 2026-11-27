// =====================================================================
// Импорт выписок: маскирование персональных данных (docs/security/pii-redaction-spec.md).
// Маскирование — функция, а не запрет: удаляем ФИО клиента и других людей, паспорт, дату рождения,
// адрес, ИНН физлица, СНИЛС, телефоны, e-mail, полные номера карт и счетов (остаются последние 4 цифры).
// Названия организаций и магазинов остаются — по ним работают категории и регулярные платежи.
// Отчёт — только типы и количество мест, без самих значений.
// =====================================================================

import { cleanText, foldText, digitsOf, capText } from './text.js';
import { isFirstName, isFirstNameOblique, isFirstNameLatin, latinToCyrillic, toLatin } from './names.js';
import { categoryByText } from '../categories.js';

/** Типы в отчёте «Что мы удалили» — в этом порядке. */
export const PII_TYPES = Object.freeze(['fio', 'person_name', 'passport', 'birth_date', 'address', 'inn', 'snils', 'phone', 'email', 'card', 'account']);

/** Подписи типов для отчёта (интерфейс может взять свои из app/copy.md). В результат импорта не входят. */
export const PII_LABELS = Object.freeze({
  fio: 'ФИО владельца счёта', person_name: 'Имена других людей', passport: 'Паспортные данные', birth_date: 'Дата рождения',
  address: 'Адрес', inn: 'ИНН', snils: 'СНИЛС', phone: 'Телефоны', email: 'E-mail', card: 'Номера карт', account: 'Номера счетов и договоров',
});

// Границы слова для кириллицы: \b в JavaScript понимает только латиницу и цифры
const L = 'А-Яа-яЁёA-Za-z';
const NB = `(?<![${L}0-9])`;
const NA = `(?![${L}0-9])`;
const UP = 'А-ЯЁ';
const LO = 'а-яё';
const W_T = `[${UP}][${LO}]+`;
const W_C = `[${UP}]{2,}`;
const SUR_T = `${W_T}(?:-${W_T})?`;
const SUR_C = `${W_C}(?:-${W_C})?`;
const PAT_T = `(?:[${UP}][${LO}]+(?:ович|евич|ьич|ич)(?:а|у|ем|е)?|[${UP}][${LO}]+(?:овн|евн|ичн)(?:а|ы|е|у|ой))`;
const PAT_C = `(?:[${UP}]+(?:ОВИЧ|ЕВИЧ|ЬИЧ|ИЧ)(?:А|У|ЕМ|Е)?|[${UP}]+(?:ОВН|ЕВН|ИЧН)(?:А|Ы|Е|У|ОЙ))`;
const INI2 = `[${UP}]\\.\\s?[${UP}]\\.?`;
// Латиница: имя постороннего человека в названии терминала («IP SMIRNOVA A.S.», «Smirnova Anna Sergeevna»)
const W_LT = '[A-Z][a-z]+';
const W_LC = '[A-Z]{2,}';
const SUR_LT = `${W_LT}(?:-${W_LT})?`;
const SUR_LC = `${W_LC}(?:-${W_LC})?`;
// отчество латиницей — тот же признак D-1, что и кириллицей: -ovich, -evich, -ich, -ovna, -evna, -ichna, -inichna
const PAT_LT = '(?:[A-Z][a-z]+(?:ovich|evich|ich)(?:a|u|em|e)?|[A-Z][a-z]+(?:ovn|evn|ichn)(?:a|y|e|u|oy|oi))';
const PAT_LC = '(?:[A-Z]+(?:OVICH|EVICH|ICH)(?:A|U|EM|E)?|[A-Z]+(?:OVN|EVN|ICHN)(?:A|Y|E|U|OY|OI))';
const SEP = '[\\s\\-‑–]{0,2}'; // перенос строки внутри номера даёт «000-12- 34»
const SEP_P = '[\\s.\\-‑–]{0,2}'; // в телефоне группы разделяют и точками: «8.999.000.12.34»

/**
 * Предел длины строки для детекторов (знаков). Описание операции в выписке — десятки, редко сотни знаков;
 * строка длиннее обрезается по границе слова: отброшенный хвост в результат не попадает, а время разбора
 * не растёт с длиной строки (часть шаблонов на длинной строке без пробелов работает за квадратичное время).
 */
export const MAX_REDACT_CHARS = 2000;

// Дефисы и тире между цифрами — разделитель групп номера (раздел 5.1 правил): «8‒999−000–12‑34» → «8-999-000-12-34»
const DIGIT_DASH_RE = /(\d)[\u2010-\u2015\u2212\ufe58\ufe63\uff0d](?=\d)/g;

const ORG_FORMS = '(?:ООО|ОАО|ЗАО|ПАО|НАО|АО|НКО|АНО|ФГУП|ГУП|МУП|ГБУ|МБУ|ФГБУ|ГАУ|МАУ|ТСЖ|ЖСК|СНТ|МФК|КПК|ЧУ|НОЧУ|ФГАОУ|ФГБОУ|ГБОУ|МБОУ|LLC|LTD|INC)';
/** Признак организации (раздел 5.3 правил): правовая форма или название в кавычках. Без lookbehind: создаётся сразу. */
const ORG_SIGN_RE = new RegExp(`(?:(?:^|[^${L}0-9])(?:ООО|АО|ПАО|НАО|ЗАО|ОАО|АНО|НКО|ГУП|МУП|ФГУП|ГБУ|МБУ|ГАУ|ФГБУ|ТСЖ|ЖСК|СНТ|УК|ЕИРЦ|LLC|LTD|INC)${NA}|«[^»]{2,}»|"[^"]{2,}")`);

/** Есть ли в тексте признак организации. */
export function hasOrganization(text) {
  return ORG_SIGN_RE.test(String(text ?? ''));
}

// Правовая форма без кавычек: в переводах текст в кавычках — чаще сообщение отправителя («подарок», «аренда»),
// а не название, поэтому признак организации в переводе — только правовая форма (или MCC магазина, см. classify.js)
const LEGAL_FORMS = 'ООО|АО|ПАО|НАО|ЗАО|ОАО|АНО|НКО|ГУП|МУП|ФГУП|ГБУ|МБУ|ГАУ|МАУ|ФГБУ|ТСЖ|ЖСК|СНТ|УК|ЕИРЦ|МФК|КПК|LLC|LTD|INC';
const LEGAL_FORM_RE = new RegExp(`(?:^|[^${L}0-9])(?:${LEGAL_FORMS})${NA}`);
// перед кавычками правовая форма или «ИП» — значит в кавычках название: ООО «Ромашка», ТСЖ «Наш дом», ИП «Цветочный»
const ORG_BEFORE_QUOTE_RE = new RegExp(`(?:^|[^${L}0-9])(?:${LEGAL_FORMS}|ИП)\\s*$`);

/** Есть ли в тексте правовая форма организации (ООО, АО, ТСЖ…), без учёта кавычек. */
export function hasLegalForm(text) {
  return LEGAL_FORM_RE.test(String(text ?? ''));
}

const QUOTE_CLOSE = Object.freeze({ '«': '»', '"': '"', '“': '”', '„': '“' });

/** Пары кавычек строки: [начало, конец) — для правил, которые не смотрят внутрь названий в кавычках. */
function quoteRanges(s) {
  const out = [];
  for (let i = 0; i < s.length; i++) {
    const close = QUOTE_CLOSE[s[i]];
    if (!close) continue;
    const j = s.indexOf(close, i + 1);
    if (j < 0) continue;
    out.push([i, j + 1]);
    i = j;
  }
  return out;
}

// Подпись сообщения отправителя: всё после неё — текст сообщения («…, сообщение: С днём рождения»)
const MESSAGE_LABEL_RE = /(?:^|[\s,.;:(])(?:текст\s+)?(?:сообщени[еяю]|комментари[йяю]|коммент\.?|назначени[еяю](?:\s+(?:платежа|перевода))?|примечани[еяю]|цель\s+перевода)(?:\s+(?:получателю|для\s+получателя|отправителя))?\s*[:\-–—]?\s*/i;

/** Знаки препинания по краям строки; точка после инициала в конце («Перевод Иванову-Петрову О.») остаётся. */
function trimEdges(s) {
  const t = cleanText(s).replace(/^[\s,.;:\-–—]+/, '').replace(/[\s,;:\-–—]+$/, '');
  return /(?:^|[^А-Яа-яЁёA-Za-z])[А-ЯЁA-Z]\.$/.test(t) ? t : t.replace(/[\s,.;:\-–—]+$/, '');
}

/**
 * Описание перевода → { body, message }: текст в кавычках и после «сообщение:», «комментарий:» — сообщение
 * отправителя. Оно не сохраняется и в контрагента не попадает; по нему только подсказка категории (messageHint).
 * Кавычки после правовой формы («ООО «Ромашка»», «ТСЖ «Наш дом»») — название, их не трогаем.
 */
export function splitTransferMessage(text) {
  let s = cleanText(String(text ?? ''));
  const parts = [];
  const lm = s.match(MESSAGE_LABEL_RE);
  if (lm) {
    parts.push(s.slice(lm.index + lm[0].length));
    s = s.slice(0, lm.index);
  }
  let body = '';
  let last = 0;
  for (const [a, b] of quoteRanges(s)) {
    const before = body + s.slice(last, a);
    if (ORG_BEFORE_QUOTE_RE.test(before)) { body = before + s.slice(a, b); last = b; continue; }
    parts.push(s.slice(a + 1, b - 1));
    body = `${before} `;
    last = b;
  }
  body += s.slice(last);
  return {
    body: trimEdges(body.replace(/\s+([,.;:])/g, '$1')),
    message: cleanText(parts.join(' ')),
  };
}

// Слова сообщения, по которым перевод получает категорию (белый список; остальной текст сообщения не используется)
const MESSAGE_HINTS = Object.freeze([
  [/аренд|(?:^|[^а-яё])(?:найм|наем(?![а-яё]))|съ[её]м\S*\s+(?:квартир|комнат|жиль)/, 'аренда жилья'],
  [/квартплат|коммунал|(?:^|[^а-яё])жку(?![а-яё])/, 'квартплата'],
  [/квартир|(?:^|[^а-яё])комнат/, 'аренда жилья'],
  [/обучени|учеб|репетитор|урок|заняти|(?:^|[^а-яё])курс|кружок|секци|(?:^|[^а-яё])школ|детск\S*\s+сад/, 'обучение'],
  [/(?:^|[^а-яё])долг|подар|рождени/, ''],
]);

/** Подсказка категории по сообщению отправителя: «аренда» → «аренда жилья», «уроки» → «обучение»; иначе ''. */
export function messageHint(message) {
  const f = foldText(message);
  if (!f) return '';
  for (const [re, hint] of MESSAGE_HINTS) if (re.test(f)) return hint;
  return '';
}

// Слова, после которых идёт имя человека (если это не организация).
// Слово контекста — без учёта регистра («от», «ОТ»), имя — с заглавной буквы; классы [ьяю] расширяются заглавными.
const ci = (w) => w.replace(/\[([^\]]+)\]|([а-яё])/g, (m, cls, c) => (cls ? `[${cls}${cls.toUpperCase()}]` : `[${c}${c.toUpperCase()}]`));
const CONTEXT_WORDS = ['от', 'для', 'кому', 'клиенту', 'получател[ьяю]м?', 'отправител[ьяю]м?', 'плательщик[ау]?', 'на имя', 'владел[еь]ц[ау]?', 'абонент[ау]?'].map(ci).join('|');

// Служебные слова операций и подписи. С них не начинается ФИО: «Оплата Пётр Ильич Кузнецов» — это «Имя Отчество
// Фамилия» после слова «Оплата», а не «Фамилия Имя Отчество» с фамилией «Оплата» (иначе фамилия осталась бы в подписи).
// Слова — целиком и с перечисленными окончаниями, а не основы: «Быстрова», «Карташова», «Юрьева», «Вашкевич» — фамилии
const SERVICE_WORDS = Object.freeze([
  'перевод(?:а|ы|у|ом|ов)?', 'оплат(?:а|ы|у|ой|е)', 'покупк(?:а|и|у|ой|е)', 'возврат(?:а|у|ом|ы)?', 'плат[её]ж(?:а|у|ом|и|ей)?', 'платежн(?:ый|ого|ое|ая|ой)',
  'зачислени[еяю]', 'списани[еяю]', 'поступлени[еяю]', 'пополнени[еяю]', 'сняти[еяю]', 'выдач[аиуе]', 'комисси[яиюей]',
  'получен(?:о|ие|ия)?', 'отправлен(?:о|ие|ия)?', 'входящ(?:ий|ая|ее|его|ему)', 'исходящ(?:ий|ая|ее|его|ему)', 'выплат(?:а|ы|у|е)',
  'погашени[еяю]', 'начислени[еяю]', 'клиент(?:а|у|ом|ы)?', 'получател(?:ь|я|ю|ем)', 'отправител(?:ь|я|ю|ем)', 'плательщик(?:а|у|ом)?',
  'владел(?:ец|ьца|ьцу|ьцем)', 'абонент(?:а|у|ом)?', 'банк(?:а|у|ом|е|и)?', 'сч[её]т(?:а|у|ом|е)?', 'карт(?:а|ы|у|ой|е)',
  'заказ(?:а|у|ом|ы)?', 'магазин(?:а|у|ом|е|ы)?', 'сервис(?:а|у|ом|е|ы)?', 'компани[яиюей]', 'систем(?:а|ы|у|ой|е)',
  'быстр(?:ых|ый|ого|ой|ая|ые|ому)', 'операци[яиюей]', 'услуг(?:а|и|у)?', 'аванс(?:а|у|ом)?', 'заработн(?:ая|ой|ую)', 'зарплат(?:а|ы|у|ой|е)',
  'преми[яиюей]', 'к[эе]шб[эе]к(?:а|у|ом)?', 'бонус(?:а|ы|ов)?', 'процент(?:ы|ов|а)?', 'возмещени[еяю]', 'вознаграждени[еяю]',
  'пенси[яиюей]', 'пособи[еяю]', 'стипенди[яиюей]', 'налог(?:а|у|и)?', 'штраф(?:а|у|ы)?', 'договор(?:а|у|ом)?', 'номер(?:а|у|ом)?',
  'телефон(?:а|у|ом)?', 'организаци[яиюей]', 'друг(?:а|у|ом|ой|ому|ого)?',
]);
// Предлоги и слова переводов «себе», «физлицу», «между своими» — тоже не имена
const FILLER_WORDS = Object.freeze([
  'по', 'от', 'для', 'кому', 'с', 'на', 'в', 'из', 'за', 'и', 'через', 'себе', 'между', 'иного', 'сбп', 'qr', 'p2p', 'c2c', 'card2card', 'исполнено', 'выполнено',
  'сво(?:й|я|ё|е|его|ему|ей|и|ими|их|ю|ем)', 'собственн(?:ых|ые|ого|ому|ый|ая|ой|ую|ом|ыми)', 'ваш(?:его|ему|ей|а|у|и|е)?',
  'физ(?:\\.|ическ(?:ому|ого|ое|ий|им)|лиц(?:о|а|у|ом)?)?', 'юр(?:\\.|идическ(?:ому|ого|ое|ий|им)|лиц(?:о|а|у|ом)?)', 'лиц(?:о|а|у|ом|ам)',
  'ип', 'ооо', 'ао', 'пао', 'зао', 'оао', 'руб', 'rub',
]);
// Слово о роли человека, которому платят: после него слова с заглавной — имя («Оплата. Няня Марта Белова» → «Оплата. Няня»);
// само слово — не имя и не фамилия («Учителю Марине Петровне» → «Учителю»)
const ROLE_WORDS = Object.freeze(['репетитор(?:у|а|ом|ы|ам)?', 'нян(?:я|е|и|ю|ей)', 'мастер(?:у|а|ом)?', 'тренер(?:у|а|ом)?', 'логопед(?:у|а|ом)?',
  'дефектолог(?:у|а|ом)?', 'учител(?:ь|ю|я|ем)', 'учительниц(?:а|е|ы|у|ей)', 'преподавател(?:ь|ю|я|ем)', 'педагог(?:у|а|ом)?', 'сиделк(?:а|е|и|у|ой)',
  'водител(?:ь|ю|я|ем)', 'психолог(?:у|а|ом)?', 'массажист(?:у|а|ом|ке|ка)?', 'парикмахер(?:у|а|ом)?', 'гувернантк(?:а|е|и|у|ой)', 'домработниц(?:а|е|ы|у|ей)']);
const ROLE_WORD_RE = new RegExp(`^(?:${ROLE_WORDS.join('|')})$`, 'i');
// Служебные слова латиницей (названия терминалов, переводы «SBP Perevod …»): не имена и не фамилии
const LATIN_SERVICE_WORDS = Object.freeze([
  'perevod(?:a|u|y|om)?', 'sbp', 'oplata', 'oplaty', 'pokupka', 'platezh', 'platezhi', 'ip', 'ie', 'ooo', 'oao', 'zao', 'pao', 'ao', 'llc', 'ltd', 'inc',
  'mcc', 'rus', 'ru', 'rf', 'russia', 'moscow', 'moskva', 'card', 'karta', 'karty', 'kartu', 'payment', 'transfer', 'from', 'to', 'ot', 'dlya', 'na', 'po',
  'nomer(?:a|u)?', 'telefon(?:a|u)?', 'qr', 'p2p', 'c2c', 'pos', 'retail', 'shop', 'store', 'market', 'online',
]);
const NOT_A_NAME = new RegExp(`^(?:${[...SERVICE_WORDS, ...FILLER_WORDS, ...LATIN_SERVICE_WORDS, ...ROLE_WORDS].join('|')})$`, 'i');
// без учёта регистра, но без флага i: шаблоны имён различают «Слово» и «СЛОВО»
const SVC = `(?!(?:${[...SERVICE_WORDS, ...ROLE_WORDS].map(ci).join('|')})${NA})`;
const cil = (w) => w.replace(/[a-z]/g, (c) => `[${c}${c.toUpperCase()}]`);
const SVC_L = `(?!(?:${LATIN_SERVICE_WORDS.map(cil).join('|')})${NA})`;

// Шаблоны имён (раздел 5.3): от длинных форм к коротким
const NAME_SRC = Object.freeze([
  `${NB}${SVC}${SUR_T}\\s+${W_T}\\s+${PAT_T}${NA}`,                       // Фамилия Имя Отчество
  `${NB}${SVC}${W_T}\\s+${PAT_T}\\s+${SUR_T}${NA}`,                       // Имя Отчество Фамилия
  `${NB}${SVC}${SUR_C}\\s+${W_C}\\s+${PAT_C}${NA}`,                       // ФАМИЛИЯ ИМЯ ОТЧЕСТВО
  `${NB}${SVC}${W_C}\\s+${PAT_C}\\s+${SUR_C}${NA}`,                       // ИМЯ ОТЧЕСТВО ФАМИЛИЯ
  `${NB}${SVC}${W_T}\\s+${PAT_T}(?:\\s+[${UP}]\\.)?${NA}`,                // Имя Отчество (Ф.)
  `${NB}${SVC}${W_C}\\s+${PAT_C}(?:\\s+[${UP}]\\.)?${NA}`,
  `${NB}${SUR_T}\\s+${INI2}${NA}`, `${NB}${SUR_C}\\s+${INI2}${NA}`, // Фамилия И.О.
  `${NB}${SUR_T}\\s+[${UP}]\\s[${UP}]${NA}`, `${NB}${SUR_C}\\s+[${UP}]\\s[${UP}]${NA}`, // Фамилия И О
  `${NB}[${UP}]\\.\\s?[${UP}]\\.\\s?${SUR_T}${NA}`, `${NB}[${UP}]\\.\\s?[${UP}]\\.\\s?${SUR_C}${NA}`, // И.О. Фамилия
  // одна буква имени: «Иванов И.», «П. Кузнецов» — только если слово похоже на фамилию по окончанию (проверка в redact)
  `${NB}${SUR_T}\\s+[${UP}]\\.(?!\\s?[${UP}]\\.)(?![${L}0-9])`, `${NB}${SUR_C}\\s+[${UP}]\\.(?!\\s?[${UP}]\\.)(?![${L}0-9])`,
  `${NB}[${UP}]\\.\\s?${SUR_T}${NA}`, `${NB}[${UP}]\\.\\s?${SUR_C}${NA}`,
  // латиница: отчество — достаточный признак (D-1), «Фамилия И.О.» и «И.О. Фамилия» — с проверкой слова (latinNameOk)
  `${NB}${SVC_L}${SUR_LT}\\s+${W_LT}\\s+${PAT_LT}${NA}`, `${NB}${SVC_L}${W_LT}\\s+${PAT_LT}\\s+${SUR_LT}${NA}`,
  `${NB}${SVC_L}${SUR_LC}\\s+${W_LC}\\s+${PAT_LC}${NA}`, `${NB}${SVC_L}${W_LC}\\s+${PAT_LC}\\s+${SUR_LC}${NA}`,
  `${NB}${SVC_L}${W_LT}\\s+${PAT_LT}(?:\\s+[A-Z]\\.)?${NA}`, `${NB}${SVC_L}${W_LC}\\s+${PAT_LC}(?:\\s+[A-Z]\\.)?${NA}`,
  `${NB}(?:${SUR_LT}|${SUR_LC})\\s+[A-Z]\\.\\s?[A-Z]\\.?${NA}`, `${NB}[A-Z]\\.\\s?[A-Z]\\.\\s?(?:${SUR_LT}|${SUR_LC})${NA}`,
  `${NB}(?:${SUR_LT}|${SUR_LC})\\s+[A-Z]\\.(?!\\s?[A-Z]\\.)(?![${L}0-9])`, `${NB}[A-Z]\\.\\s?(?:${SUR_LT}|${SUR_LC})${NA}`,
]);
/** Вид шаблона имени по индексу в NAME_SRC: полная форма, «Фамилия И.О.», «И.О. Фамилия», «Фамилия И.», «И. Фамилия»; латиница. */
const NAME_KIND = Object.freeze(['full', 'full', 'full', 'full', 'full', 'full', 'surInit', 'surInit', 'surInit', 'surInit', 'initSur', 'initSur',
  'surInit1', 'surInit1', 'initSur1', 'initSur1',
  'latFull', 'latFull', 'latFull', 'latFull', 'latFull', 'latFull', 'latSurInit', 'latInitSur', 'latSurInit1', 'latInitSur1']);

// Номера и реквизиты без lookbehind — создаются сразу
const EMAIL_RE = /[A-Za-z0-9._%+\-А-Яа-яЁё]+@[A-Za-z0-9\-А-Яа-яЁё]+(?:\.[A-Za-z0-9\-А-Яа-яЁё]+)*\.(?:[A-Za-z]{2,}|рф|РФ)/g;
// e-mail, записанный словами: ivan.petrov(at)example.org, ivan [at] example [dot] org, ivan собака example точка ru;
// «at» без скобок — только вместе с «dot» словом («SHOP AT MARKET.COM» — не адрес)
const EMAIL_AT = String.raw`\s*(?:\(\s*(?:at|собака)\s*\)|\[\s*(?:at|собака)\s*\]|\{\s*(?:at|собака)\s*\}|\s(?:собака)\s)\s*`;
const EMAIL_DOT = String.raw`\s*(?:\.|\(\s*(?:dot|точка)\s*\)|\[\s*(?:dot|точка)\s*\]|\{\s*(?:dot|точка)\s*\}|\s(?:dot|точка)\s)\s*`;
const EMAIL_OBF_RE = new RegExp(String.raw`[A-Za-z0-9._%+\-]{1,64}(?:${EMAIL_AT}[A-Za-z0-9\-]{1,63}(?:${EMAIL_DOT}[A-Za-z0-9\-]{1,63}){1,4}`
  + String.raw`|\s+at\s+[A-Za-z0-9\-]{1,63}(?:\s+(?:dot|точка)\s+[A-Za-z0-9\-]{1,63}){1,4})(?![A-Za-z0-9])`, 'gi');
const BANK_REQ_RE = /(КПП|ОГРН(?:ИП)?|БИК|ОКПО|ОКТМО|ОКВЭД|к\/с|кор\.?\s*сч[её]т|корреспондентск\S*\s+сч[её]т)\s*[:№]?\s*(?:\d[ \-]?){8,19}\d/gi;
const LABELLED_ACCOUNT_RE = /(лицев\S*\s+сч[её]т\S*|л\/сч?\.?|р\/сч?\.?|номер\s+договора|договор\S*|дог\.|абонентск\S*\s+номер|номер\s+абонента|сч[её]т\S*)\s*(?:№|N|#)?\s*[:№]?\s*([0-9A-Za-zА-Яа-я][0-9A-Za-zА-Яа-я\-\/]{3,24})/gi;
// длинный номер сразу после «договор №», «лицевой счёт», «счёт» — номер договора или счёта, даже если 12 цифр случайно
// сошлись по контрольной сумме ИНН или 10 цифр начинаются с 9, как мобильный номер (абонентский номер — телефон)
const LABELLED_CONTRACT_RE = /(лицев\S*\s+сч[её]т\S*|л\/сч?\.?|р\/сч?\.?|номер\s+договора|договор\S*|дог\.|сч[её]т\S*)\s*(?:№|N|#)?\s*[:№]?\s*(\d[\d\-\/]{9,24})(?!\d|[,.]\d)/gi;
const INN_LABEL_RE = /ИНН(?:\s+физ\S*\s+лица)?\s*[:№N]?\s*(\d{12}|\d{10})(?!\d)/gi;
// серия и номер: «паспорт 45 99 000123», «серия 4599 номер 000123», «серия: 4599, № 000123», «паспорт серии 4599 № 000123»
const PASSPORT_RE = /(паспорт\S*(?:\s+(?:гражданина\s+)?(?:РФ|России|Российской Федерации))?(?:\s*[:,]?\s*сери[яи](?:\s+и\s+номер)?)?|сери[яи](?:\s+и\s+номер)?)\s*[:№]?\s*\d{2}\s?\d{2}[\s,;]*(?:(?:№|N|номер|#)[\s:]*)?\d{6}(?!\d)/gi;
const PASSPORT_ISSUED_RE = /(?:кем\s+)?выдан[ао]?\s*[:\-]?\s*[^;]{3,160}?(?=(?:,\s*|\s+)?(?:дата выдачи|код подразделения|к\/п)|;|$)/gi;
const PASSPORT_DATE_RE = /дата\s+выдачи\s*[:\-]?\s*\d{1,2}[./]\d{1,2}[./]\d{2,4}(?:\s*г\.?)?/gi;
const DIVISION_RE = /(?:код\s+подразделения|к\/п)\s*[:№\-]?\s*\d{3}[\-‑– ]?\d{3}/gi;
const BIRTH_RE = /(?:дата\s+рождения|день\s+рождения|д\.\s?р\.|г\.\s?р\.|родил(?:ся|ась)|рожд\.)\s*[:\-]?\s*(?:\d{1,2}[./\-]\d{1,2}[./\-]\d{2,4}|\d{1,2}\s+[а-яё]+\s+\d{4}|\d{4})(?:\s*(?:года|г\.?)(?![а-яё]))?/gi;
const ADDRESS_LABEL_RE = /(?:адрес\S*(?:\s+(?:регистрации|проживания|места\s+жительства|фактического\s+проживания|для\s+корреспонденции|по\s+прописке))?|место\s+(?:жительства|регистрации|проживания)|прописка|зарегистрирован\S*(?:\s+по\s+адресу)?|проживает(?:\s+по\s+адресу)?)\s*[:\-]?\s*\S.*$/i;
const ADDRESS_CONT_RE = /^(?:ул\.|улица|пр-т|пр-кт|просп\.|пер\.|д\.|дом(?![а-яё])|кв\.|корп\.|стр\.|обл\.|р-н|г\.|\d{6})/i;
const STREET = '(?:ул\\.|улица|пр-т|пр-кт|просп\\.|проспект|пер\\.|переулок|б-р|бульвар|ш\\.|шоссе|наб\\.|набережная|пл\\.|площадь|мкр\\.?|микрорайон|проезд|туп\\.|тупик|аллея|квартал)';
const ADDRESS_FULL_RE = new RegExp(`(?:\\d{6},?\\s*)?(?:(?:г\\.|город|пос\\.|п\\.|с\\.|дер\\.)\\s*[${UP}][а-яё\\-]+,?\\s*)?${STREET}\\s*[^,;]{2,40}?,?\\s*(?:д\\.|дом)\\s*\\d+[а-яА-Я]?(?:\\s*\\/\\s*\\d+)?(?:,?\\s*(?:корп\\.|корпус|к\\.|стр\\.|строение)\\s*\\d+[а-яА-Я]?)?(?:,?\\s*(?:кв\\.?|квартира|оф\\.|офис|ком\\.)\\s*\\d+)?`, 'gi');
// Короткий адрес: «Примерная ул., 7-15», «ул. Примерная, 7 кв 15», «пр-т Мира 12/3», «Примерная улица, дом 7, квартира 15»,
// «проезд Тихий 3-4». Номер дома — до 4 цифр, за ним не сумма («ул. Мира 1 200,00» не адрес). Квартира — признак домашнего адреса
// «пр.» — только перед запятой, цифрой или названием («Примерный пр., 7-15», «пр. Мира 12»); слова без точки — целиком
const STREET_SHORT = '(?:ул\\.?|улица|пр-т|пр-кт|просп\\.?|проспект|пр\\.(?=\\s*[,\\d]|\\s*[А-ЯЁ])|проезд(?![а-яё])|пр-д|пер\\.|переулок|ш\\.|шоссе'
  + '|наб\\.|набережная|б-р|бульвар|мкр\\.?(?![а-яё])|микрорайон(?![а-яё])|площадь(?![а-яё])|пл\\.)';
const STREET_NAME = `${SVC}[${UP}][а-яё]+(?:-[${UP}]?[а-яё]+)?`;
// номер дома: «7», «д. 7», «дом 7»; корпус или строение («корп. 2», «к2», «стр. 1»); квартира («7-15», «кв 15», «квартира 15»)
const HOUSE_TAIL = '\\s*,?\\s*(?:(?:д\\.?|дом)\\s*)?\\d{1,4}[а-яА-Я]?(?:,?\\s*(?:корп\\.?|корпус|к\\.?|стр\\.?|строение)\\s*\\d{1,4}[а-яА-Я]?)?'
  + '(?:\\s*[-/]\\s*\\d{1,4}|,?\\s*(?:кв\\.?|квартира)\\s*\\d{1,4})?(?![\\d.,]?\\d|[ \\u00a0\\u202f]\\d{3}(?!\\d))';
const ADDRESS_SHORT_SRC = `(?:${STREET_NAME}(?:\\s+${STREET_NAME})?\\s+${STREET_SHORT}|${STREET_SHORT}\\s*${STREET_NAME}(?:\\s+${STREET_NAME})?)${HOUSE_TAIL}`;
// граница слева — без lookbehind: знак перед адресом входит в совпадение, адрес — группа 1
const ADDRESS_SHORT_RE = new RegExp(`(?:^|[\\s,.;:(])(${ADDRESS_SHORT_SRC})`, 'g');
/** Есть ли в адресе квартира: «7-15», «кв 15», «кв. 15». */
const APARTMENT_RE = /\d\s*-\s*\d|кв\.?\s*\d|квартира/i;
// контрольный проход: подпись «адрес», квартира с номером в любом падеже («кв. 15», «квартира 15», «квартиры 15»),
// «дом 7,», корпус и микрорайон с номером
const ADDRESS_LEAK_RE = /(?:^|[^А-Яа-яЁё])(?:адрес|(?:кв\.?|квартир[а-яё]*)\s*№?\s*\d|дом\s+\d{1,4}[а-яА-Я]?\s*,|корп(?:ус|\.)?\s*\d|мкр\.?\s*\d)/i;
// платёж за жильё: адрес в его описании — адрес клиента, даже без квартиры («Квартплата Примерная ул. 7/15»)
const HOUSING_BILL_RE = /(?:^|[^а-яё])(?:жку|жкх)(?![а-яё])|квартплат|коммунальн|капремонт|домофон|электроэнерг|водоснабж|теплоснаб|газоснабж|аренд\S*\s+(?:квартир|жиль)/i;
// первое из двух слов перед «ул.» — часть адреса («Большая Садовая ул.»), если это не слово о товаре или услуге
const ADDRESS_LEAD_RE = new RegExp(`^([${UP}][а-яё]+(?:-[${UP}]?[а-яё]+)?)\\s+(?=[${UP}])`);
const ADDRESS_SHORT_WHOLE_RE = new RegExp(`^${ADDRESS_SHORT_SRC}$`);

// Шаблоны с lookbehind ((?<!…)) создаются при первом импорте (rx), а не при загрузке модуля:
// на движке без lookbehind приложение загружается и работает, а импорт отвечает «не поддерживается» (раздел 11 правил).
// Окончания фамилий: по ним слово рядом с именем или инициалом считается фамилией («Сорокин А.», «Анне Смирновой»)
const SUR_ENDINGS = 'ов|ев|ёв|ин|ын|ский|цкий|ской|цкой|ова|ева|ёва|ина|ына|ская|цкая|енко|ко|ук|юк|чук|ян|дзе|швили|ых|их|ец|ман|ер|ич';
/** Слово похоже на фамилию по окончанию (Петров, КУЗНЕЦОВА, Шевченко); без lookbehind — создаётся сразу. */
const SUR_END_RE = new RegExp(`^[${UP}${LO}-]*(?:${SUR_ENDINGS})(?:а|у|ым|ой|ом|е)?$`, 'i');

/** Короткая форма имени с одной буквой («Иванов И.», «П. Кузнецов»): слово — фамилия по окончанию и не служебное слово. */
function weakNameOk(kind, value) {
  const w = kind === 'surInit1' ? value.split(/\s+/)[0] : value.replace(/^[А-ЯЁ]\.\s?/, '');
  return SUR_END_RE.test(w) && !NOT_A_NAME.test(w);
}

// ---------------------------------------------------------------------
// Имя без отчества (раздел 5.3, форма 7): имя из словаря (names.js) рядом с фамилией — в любом порядке и падеже.
// Фамилия — слово с окончанием фамилии («Анне Смирновой», «Смирнов Андрей») или инициал («Анна С.»); короткое слово
// из 2–4 букв без окончания («Анна Ким», «Ким Зарина», «Ивану Цою»); любое слово с заглавной рядом с именем
// в косвенном падеже («Ольге Бондарь» — так пишут, кому платят), а в оплате без MCC и правовой формы — и рядом
// с именем в именительном («Ирина Мельник»), если перед парой нет слова о заведении («Кофейня Лев Толстой»).
// Два слова в одном дательном падеже, второе — с окончанием фамилии, — тоже имя, даже если имени нет в словаре
// («Чингизу Айтматову», «Аглае Смирновой»). Одно имя («Пекарня Анна») не трогаем; в кавычках пара удаляется, только
// если занимает их целиком, можно вместе со словом о роли («Оплата по QR СБП «Смирнова Анна»»); «Кафе «Анна Пицца»» остаётся.
// ---------------------------------------------------------------------

const NAME_CASE_RE = new RegExp(`^(?:[${UP}][${LO}]+(?:-[${UP}][${LO}]+)?|[${UP}]{2,}(?:-[${UP}]{2,})?)$`);
// названия заведений с «фамильным» окончанием: «Кондитерская Анна», «Мастерская Ольга» — не фамилии
const SHOP_WORD_RE = /^(?:кондитерск|парикмахерск|мастерск|пекарн|кофейн|булочн|магазин|аптек|салон|студи|ателье|химчистк|книжн|детск|школ|клиник|лавк|маркет|супермаркет|гипермаркет|столов|закусочн|пельменн|чебуречн|шашлычн|рюмочн|бургерн|пиццери)/i;
// слово о заведении перед парой: «Кофейня Лев Толстой», «Ресторан Пётр Великий» — название, а не имя человека
const PLACE_WORD_RE = /^(?:ресторан|кафе|бар|паб|бистро|трактир|таверн|чайхан|кофейн|пекарн|кондитерск|булочн|пиццери|бургерн|шаурм|столов|отел|гостиниц|хостел|салон|студи|клуб|центр|галере|театр|кинотеатр|музей|магазин|бутик|лавк|аптек|клиник|ателье|мастерск|парикмахерск|барбершоп|школ|книжн|цвет|супермаркет|гипермаркет|маркет)/i;
// короткие слова из названий заведений рядом с именем («Ника Тур», «Вера Арт»): не фамилии
const SHORT_NOT_SURNAME = new Set(['бар', 'паб', 'тур', 'арт', 'шоп', 'дом', 'мир', 'сад', 'лес', 'хаус', 'плюс', 'лайт', 'тайм', 'клаб', 'клуб', 'фуд',
  'спа', 'нейл', 'стиль', 'гриль', 'кафе', 'шик', 'бум', 'тв', 'фм', 'ру', 'рф', 'нет', 'вин', 'бук', 'кидс', 'дент', 'мед', 'вет', 'авто', 'фото',
  'гранд', 'сити', 'хит', 'люкс', 'про', 'лаб', 'жк', 'тц', 'тк', 'бц', 'мфц', 'жку', 'жкх', 'еирц', 'смс', 'сбп', 'атм']);

// Дательный падеж пары: мужской (Чингизу Айтматову) и женский (Аглае Смирновой); фамилия — с окончанием фамилии
const DAT_SUR_M_RE = new RegExp(`^(?:[${UP}][${LO}]+(?:ову|еву|ёву|ину|ыну|скому|цкому)|[${UP}]+(?:ОВУ|ЕВУ|ЁВУ|ИНУ|ЫНУ|СКОМУ|ЦКОМУ))$`);
const DAT_SUR_F_RE = new RegExp(`^(?:[${UP}][${LO}]+(?:овой|евой|ёвой|иной|ыной|ской|цкой)|[${UP}]+(?:ОВОЙ|ЕВОЙ|ЁВОЙ|ИНОЙ|ЫНОЙ|СКОЙ|ЦКОЙ))$`);
const DAT_FIRST_M_RE = /[уюУЮ]$/;
const DAT_FIRST_F_RE = /[еиЕИ]$/;

// Слово с заглавной (или ЗАГЛАВНЫМИ) сразу после места и сразу перед ним — для имени и отчества рядом с фамилией владельца
const NEXT_WORD_RE = new RegExp(`^(\\s+)([${UP}][${LO}]+(?:-[${UP}][${LO}]+)?|[${UP}]{2,}(?:-[${UP}]{2,})?)(?![${L}0-9.\\-])`);
const PREV_WORD_RE = new RegExp(`(^|[^${L}0-9.\\-])([${UP}][${LO}]+(?:-[${UP}][${LO}]+)?|[${UP}]{2,}(?:-[${UP}]{2,})?)(\\s+)$`);
// то же латиницей: «IP NOSKOV MATVEY DENISOVICH», «SBP Perevod PROKHOR ROMANOVICH» при отчестве владельца в шапке
const LAT_NEXT_WORD_RE = /^(\s+)([A-Z][a-z]+(?:-[A-Z][a-z]+)?|[A-Z]{2,}(?:-[A-Z]{2,})?)(?![A-Za-zА-Яа-яЁё0-9.\-])/;
const LAT_PREV_WORD_RE = /(^|[^A-Za-zА-Яа-яЁё0-9.\-])([A-Z][a-z]+(?:-[A-Z][a-z]+)?|[A-Z]{2,}(?:-[A-Z]{2,})?)(\s+)$/;

/** Слово похоже на фамилию: с заглавной (или ЗАГЛАВНЫМИ), окончание фамилии, не служебное, не имя, не название заведения. */
function surnameWord(w) {
  return NAME_CASE_RE.test(w) && SUR_END_RE.test(w) && !NOT_A_NAME.test(w) && !SHOP_WORD_RE.test(w) && !isFirstName(w);
}

function firstNameWord(w) {
  return NAME_CASE_RE.test(w) && isFirstName(w) && !NOT_A_NAME.test(w);
}

/** Слово о товаре или услуге: по нему есть категория и оно не похоже на фамилию. */
function productWord(w) {
  if (!/\s/.test(w.trim()) && SUR_END_RE.test(w.trim())) return false;
  const c = categoryByText(w);
  return c.confidence > 0 && c.id !== 'transfers';
}

/** Слово с заглавной, которое может быть фамилией рядом с именем: не служебное, не имя, не заведение, не товар, не роль. */
function otherCapWord(w) {
  return NAME_CASE_RE.test(w) && !NOT_A_NAME.test(w) && !SHOP_WORD_RE.test(w) && !PLACE_WORD_RE.test(w) && !ROLE_WORD_RE.test(w)
    && !isFirstName(w) && !SHORT_NOT_SURNAME.has(foldText(w)) && !productWord(w);
}

/** Короткая фамилия без окончания: «Ким», «Ли», «Цой», «Кац», «Пак» (2–4 буквы). */
function shortSurname(w) {
  return /^(?:[А-ЯЁ][а-яё]{1,3}|[А-ЯЁ]{2,4})$/.test(w) && otherCapWord(w);
}

/** Два слова в одном дательном падеже, второе — с окончанием фамилии: «Чингизу Айтматову», «Аглае Смирновой» (и наоборот). */
function dativePair(x, y) {
  const ok = (first, sur) => first.length >= 3 && NAME_CASE_RE.test(first) && !NOT_A_NAME.test(first) && !SHOP_WORD_RE.test(first)
    && !PLACE_WORD_RE.test(first) && !ROLE_WORD_RE.test(first) && !productWord(first)
    && ((DAT_SUR_M_RE.test(sur) && DAT_FIRST_M_RE.test(first)) || (DAT_SUR_F_RE.test(sur) && DAT_FIRST_F_RE.test(first)));
  return ok(x, y) || ok(y, x);
}

/** Кавычки заняты только парой — или парой и словом о роли («Смирнова Анна», «Репетитор Ким Зарина»). */
function quoteHoldsOnly(s, q, a, b) {
  const rest = `${s.slice(q[0] + 1, a.start)} ${s.slice(b.end, q[1] - 1)}`.replace(/[\s,.;:\-–—]+/g, ' ').trim();
  return !rest || ROLE_WORD_RE.test(rest);
}

const WORD_TOKEN_RE = /[А-Яа-яЁё]+(?:-[А-Яа-яЁё]+)*\.?/g;
const LATIN_TOKEN_RE = /[A-Za-z]+(?:['’-][A-Za-z]+)*\.?/g;

/** Слова строки: [{ w, dot, start, end }]; слово, приклеенное к цифре или к букве другого алфавита, пропускается. */
function tokensOf(s, re, foreign) {
  const toks = [];
  for (const m of s.matchAll(re)) {
    const prev = s[m.index - 1];
    if (prev && foreign.test(prev)) continue;
    const dot = m[0].endsWith('.');
    toks.push({ w: dot ? m[0].slice(0, -1) : m[0], dot, start: m.index, end: m.index + m[0].length });
  }
  return toks;
}

/**
 * Пары соседних слов → места [{ start, end }]. kindOf(a, b, k, toks) → 'strict' | 'loose' | null: 'strict' — пара
 * узнаётся и в кавычках, если занимает их целиком; 'loose' — только вне кавычек.
 */
function pairSpans(s, toks, kindOf) {
  const out = [];
  const quotes = quoteRanges(s);
  const quoteOf = (i) => quotes.find(([x, y]) => i > x && i < y) || null;
  for (let k = 0; k + 1 < toks.length; k++) {
    const a = toks[k];
    const b = toks[k + 1];
    if (!/^\s+$/.test(s.slice(a.end, b.start))) continue;
    const qa = quoteOf(a.start);
    if (qa !== quoteOf(b.start)) continue;
    const kind = kindOf(a, b, k, toks);
    if (!kind || (qa && (kind !== 'strict' || !quoteHoldsOnly(s, qa, a, b)))) continue;
    // точка после фамилии — конец предложения, а не часть имени; точка инициала остаётся в месте
    out.push({ start: a.start, end: b.dot && b.w.length > 1 ? b.end - 1 : b.end });
    k++;
  }
  return out;
}

/** Места «Имя Фамилия» / «Фамилия Имя» / «Имя И.» кириллицей. opts.loose — оплата без MCC и правовой формы. */
function namePairSpans(s, opts) {
  const loose = !!(opts && opts.loose);
  const toks = tokensOf(s, WORD_TOKEN_RE, /[A-Za-z0-9]/);
  return pairSpans(s, toks, (a, b, k) => {
    const aw = a.dot ? '' : a.w; // слово с точкой в конце — не имя («ул. Мира»), кроме инициала
    const bw = b.w; // точка после второго слова — конец предложения («… Смирновой.»)
    if (firstNameWord(aw) && b.dot && /^[А-ЯЁ]$/.test(b.w)) return 'strict'; // Анна С.
    if ((firstNameWord(aw) && surnameWord(b.w)) || (surnameWord(aw) && firstNameWord(bw))) return 'strict'; // Анне Смирновой, Смирнов Андрей
    if ((firstNameWord(aw) && shortSurname(bw)) || (shortSurname(aw) && firstNameWord(bw))) return 'strict'; // Анна Ким, Ким Зарина
    const oblique = (w) => NAME_CASE_RE.test(w) && isFirstNameOblique(w);
    if ((oblique(aw) && otherCapWord(bw)) || (otherCapWord(aw) && oblique(bw))) return 'strict'; // Ольге Бондарь
    if (aw && bw && dativePair(aw, bw)) return 'strict'; // Чингизу Айтматову
    if (!loose) return null;
    const before = k > 0 ? toks[k - 1] : null;
    if (before && PLACE_WORD_RE.test(before.w) && /^\s+$/.test(s.slice(before.end, a.start))) return null; // Кофейня Лев Толстой
    if ((firstNameWord(aw) && otherCapWord(bw)) || (otherCapWord(aw) && firstNameWord(bw))) return 'loose'; // Ирина Мельник
    return null;
  });
}

// Латиница: имя из словаря (обе схемы транслитерации) рядом со словом с окончанием фамилии, коротким словом или инициалом
const LAT_CASE_RE = /^(?:[A-Z][a-z]+(?:-[A-Z][a-z]+)?|[A-Z]{2,}(?:-[A-Z]{2,})?)$/;
const LAT_SUR_END_RE = /^[A-Za-z]{2,}(?:ov|ev|yov|iov|in|yn|skiy|skii|skij|sky|ski|tskiy|tskii|tsky|ckiy|cky|skoy|skoi|ova|eva|yova|iova|ina|yna|skaya|skaia|skaja|tskaya|tskaia|ckaya|enko|uk|yuk|iuk|chuk|yan|ian|dze|shvili|ykh|ikh|ets|ovich|evich)(?:a|u|ym|om|e|oy|oi|y)?$/i;
const LAT_SHORT_NOT_SURNAME = new Set(['bar', 'pub', 'cafe', 'shop', 'city', 'club', 'spa', 'art', 'tour', 'home', 'line', 'plus', 'pro', 'net', 'web', 'app', 'tv',
  'fm', 'gym', 'fit', 'expo', 'mall', 'park', 'hub', 'lab', 'box', 'food', 'wine', 'beer', 'tea', 'nail', 'hair', 'bike', 'taxi', 'auto', 'car', 'oil', 'gas',
  'pay', 'bank', 'eda', 'dom', 'mir', 'sad', 'les', 'lux', 'top', 'new', 'old', 'big', 'the', 'and', 'kids', 'pet', 'pets', 'vet', 'med', 'dent', 'zoo']);

function latinSurnameWord(w) {
  return LAT_CASE_RE.test(w) && w.length >= 4 && LAT_SUR_END_RE.test(w) && !NOT_A_NAME.test(w) && !isFirstNameLatin(w);
}
function latinFirstWord(w) {
  return LAT_CASE_RE.test(w) && isFirstNameLatin(w) && !NOT_A_NAME.test(w);
}
function latinShortSurname(w) {
  return /^(?:[A-Z][a-z]{1,3}|[A-Z]{2,4})$/.test(w) && !NOT_A_NAME.test(w) && !isFirstNameLatin(w) && !LAT_SHORT_NOT_SURNAME.has(w.toLowerCase()) && !productWord(w);
}

/** Места «IVAN PETROV», «Smirnova Anna», «ANNA S.», «ANNA KIM» латиницей. */
function latinPairSpans(s) {
  const toks = tokensOf(s, LATIN_TOKEN_RE, /[А-Яа-яЁё0-9]/);
  return pairSpans(s, toks, (a, b) => {
    const aw = a.dot ? '' : a.w;
    const bw = b.w;
    if (latinFirstWord(aw) && b.dot && /^[A-Z]$/.test(b.w)) return 'strict';
    if ((latinFirstWord(aw) && latinSurnameWord(bw)) || (latinSurnameWord(aw) && latinFirstWord(bw))) return 'strict';
    if ((latinFirstWord(aw) && latinShortSurname(bw)) || (latinShortSurname(aw) && latinFirstWord(bw))) return 'strict';
    return null;
  });
}

// Инициалы латиницей, которые чаще значат правовую форму или страну, чем имя: «S.A.», «U.S.», «D.C.»
const LAT_NOT_INITIALS = new Set(['SA', 'NV', 'BV', 'AG', 'US', 'DC', 'SL', 'LP', 'PC', 'UK', 'EU', 'RF']);

/** Латинская форма «Фамилия И.О.», «И.О. Фамилия», «Фамилия И.», «И. Фамилия»: слово похоже на фамилию, инициалы — не правовая форма. */
function latinNameOk(kind, value) {
  const words = value.split(/\s+/);
  if (kind === 'latSurInit') {
    const initials = (value.slice(words[0].length).match(/[A-Z](?=\.)|[A-Z]$/g) || []).join('');
    return !NOT_A_NAME.test(words[0]) && !isFirstNameLatin(words[0]) && !LAT_NOT_INITIALS.has(initials);
  }
  const word = kind === 'latSurInit1' ? words[0] : value.replace(/^(?:[A-Z]\.\s?){1,2}/, '');
  return latinSurnameWord(word);
}

// Отчество латиницей: -ovich, -evich, -ovna, -evna, -ichna, -inichna — признак сам по себе; -ich («Ilich», «Kuzmich»)
// встречается и в английских словах («SANDWICH»), поэтому — только сразу после имени из словаря
const LAT_PAT_STRONG_RE = /(?:ovich|evich)(?:a|u|em|e)?$|(?:ovn|evn|ichn)(?:a|y|e|u|oy|oi)$/i;
const LAT_PAT_ANY_RE = /ich(?:a|u|em|e)?$|(?:ovn|evn|ichn)(?:a|y|e|u|oy|oi)$/i;
function latinFullOk(value) {
  const words = value.split(/\s+/).map((w) => w.replace(/\.$/, ''));
  const p = words.findIndex((w) => LAT_PAT_ANY_RE.test(w));
  if (p < 0) return false;
  return LAT_PAT_STRONG_RE.test(words[p]) || (p > 0 && isFirstNameLatin(words[p - 1]));
}

// ---------------------------------------------------------------------
// Индивидуальный предприниматель — человек (раздел 5.3): после «ИП» до трёх слов с заглавной и инициалы — имя;
// слово о товаре («Цветы», «Ремонт», «Пекарня» — есть в словаре категорий) имя заканчивает и остаётся.
// Пометка в скобках остаётся, только если она про товар или услугу: «ИП Анна (уроки)» → «ИП (уроки)».
// Латиницей — «IP», «I.P.», «IE», «INDIVIDUALNYY PREDPRINIMATEL»: имя и хвост с городом и страной («MOSCOW RUS»)
// удаляются, «IP» становится «ИП» («IP SMIRNOVA A.S. MOSCOW RUS» → «ИП»).
// ---------------------------------------------------------------------

const IP_TOKEN_RE = new RegExp(`([${UP}][${LO}]+(?:-[${UP}][${LO}]+)?|[${UP}]{2,}(?:-[${UP}]{2,})?|[${UP}]\\.\\s?[${UP}]\\.?|[${UP}]\\.?)(?![${L}0-9])\\s*`, 'y');
const IP_LAT_TOKEN_RE = /([A-Z][A-Za-z'’]*(?:-[A-Z][A-Za-z'’]*)*[A-Za-z]|[A-Z]\.\s?[A-Z]\.?|[A-Z]\.?)(?![A-Za-zА-Яа-яЁё0-9])\s*/y;
// хвост названия терминала: город и страна («MOSCOW RUS», «KAZAN RU»)
const LAT_COUNTRY_TAIL_RE = /^[\s,.]*(?:[A-Z][A-Z'’-]+\s+){0,2}(?:RUS|RU|RF|RUSSIA)\.?\s*$/;

function ipNameSpans(s, re, latin) {
  const out = [];
  const tokenRe = latin ? IP_LAT_TOKEN_RE : IP_TOKEN_RE;
  const initOf = latin ? (w) => (/^[A-Z]\.\s?[A-Z]\.?$/.test(w) ? 2 : /^[A-Z]\.?$/.test(w) ? 1 : 0)
    : (w) => (/^[А-ЯЁ]\.\s?[А-ЯЁ]\.?$/.test(w) ? 2 : /^[А-ЯЁ]\.?$/.test(w) ? 1 : 0);
  re.lastIndex = 0;
  for (const m of s.matchAll(re)) {
    const start = m.index + m[0].length;
    let pos = start;
    let end = -1;
    let words = 0;
    let inits = 0;
    for (;;) {
      tokenRe.lastIndex = pos;
      const t = tokenRe.exec(s);
      if (!t) break;
      const w = t[1];
      const ini = initOf(w);
      if (ini) { inits += ini; if (inits > 2) break; } else if (words >= 3 || NOT_A_NAME.test(w) || productWord(w)) break; else words++;
      end = pos + w.length;
      pos = tokenRe.lastIndex;
    }
    if (end <= start || !(words || (latin && inits))) continue;
    if (latin && LAT_COUNTRY_TAIL_RE.test(s.slice(end))) end = s.length;
    const br = s.slice(end).match(/^\s*\(([^()]{1,40})\)/);
    if (br && !productWord(br[1])) end += br[0].length;
    // латиница: место начинается с «IP» и заменяется на «ИП» (подпись и правила категорий — как у кириллицы)
    out.push(latin ? { start: m.index + (m[0].length - m[0].trimStart().length), end, repl: ' ИП ', nameStart: start } : { start, end });
  }
  return out;
}

// Слова с заглавной после слова о роли: «репетитору Элеоноре Кац», «Тренер: Цой Виктор», «логопеду Смирновой»
const ROLE_TOKEN_RE = new RegExp(`([${UP}][${LO}]+(?:-[${UP}][${LO}]+)?|[${UP}]{2,}(?:-[${UP}]{2,})?|[A-Z][a-z]+|[A-Z]{2,}|[${UP}A-Z]\\.\\s?[${UP}A-Z]\\.?|[${UP}A-Z]\\.)(?![${L}0-9\\-])\\s*`, 'y');

/** Слово похоже на имя или фамилию: имя из словаря (в любом падеже, кириллицей или латиницей), окончание фамилии, короткая фамилия. */
function personWord(w) {
  return isFirstName(w) || isFirstNameOblique(w) || isFirstNameLatin(w) || (SUR_END_RE.test(w) && !SHOP_WORD_RE.test(w))
    || LAT_SUR_END_RE.test(w) || shortSurname(w) || latinShortSurname(w);
}

function roleNameSpans(s, re) {
  const out = [];
  const quotes = quoteRanges(s);
  const inQuotes = (i) => quotes.some(([x, y]) => i > x && i < y);
  re.lastIndex = 0;
  for (const m of s.matchAll(re)) {
    const start = m.index + m[0].length;
    if (inQuotes(start)) continue;
    let pos = start;
    let end = -1;
    let words = 0;
    let inits = 0;
    let person = false;
    for (;;) {
      ROLE_TOKEN_RE.lastIndex = pos;
      const t = ROLE_TOKEN_RE.exec(s);
      if (!t) break;
      const w = t[1];
      const ini = /^[А-ЯЁA-Z]\.\s?[А-ЯЁA-Z]\.?$/.test(w) ? 2 : /^[А-ЯЁA-Z]\.$/.test(w) ? 1 : 0;
      if (ini) { inits += ini; if (inits > 2) break; } else if (words >= 3 || NOT_A_NAME.test(w) || ROLE_WORD_RE.test(w) || SHOP_WORD_RE.test(w)
        || PLACE_WORD_RE.test(w) || productWord(w)) break; else { words++; person = person || personWord(w); }
      end = pos + w.length;
      pos = ROLE_TOKEN_RE.lastIndex;
    }
    // хотя бы одно слово похоже на имя или фамилию (или есть инициал): «Мастер Чистоты», «Сиделка Плюс» — названия
    if (end > start && words && (person || inits)) out.push({ start, end });
  }
  return out;
}

const LAZY_SRC = Object.freeze({
  /** Организация с названием: «ООО «Студия Вектор»», АО "Связь", ООО Ромашка. */
  ORG_RE: [`${NB}${ORG_FORMS}\\s*(?:[«"“]([^»"”]{1,80})[»"”]|((?:[А-ЯЁA-Z0-9][^\\s,;.()]*)(?:\\s+[А-ЯЁA-Z0-9][^\\s,;.()]*){0,2}))`, 'g'],
  // Индивидуальный предприниматель — это человек: имя после «ИП» удаляем, «ИП» и слова о товаре оставляем (ipNameSpans)
  IP_START_RE: [`${NB}(?:ИП|Индивидуальн\\S*\\s+предпринимател\\S*)\\s+`, 'g'],
  // латиницей: «IP», «I.P.», «IE», «INDIVIDUALNYY PREDPRINIMATEL» перед словом с заглавной (название терминала)
  IP_LAT_START_RE: [`(?<![A-Za-z0-9.])(?:IP|Ip|I\\.\\s?P\\.|IE|I\\.\\s?E\\.|${cil('individual')}['’]?${cil('n')}[A-Za-z]{0,3}\\s+${cil('predprinimatel')}['’]?)\\s+(?=[A-Z])`, 'g'],
  // слово о роли человека: «репетитору», «Няня», «Тренер:» — после него слова с заглавной (roleNameSpans)
  ROLE_START_RE: [`(?<![${L}0-9\\-])(?:${ROLE_WORDS.map(ci).join('|')})(?![${L}0-9\\-])\\s*[:\\-–—]?\\s*`, 'g'],
  // «по адресу …» в описании операции: хвост — адрес клиента, слова до него остаются («Оплата ЖКУ по адресу …» → «Оплата ЖКУ»)
  ADDRESS_TAIL_LABEL_RE: [`(?<![${L}])(?:по\\s+)?адрес[уа]?(?:\\s+(?:регистрации|проживания|доставки|объекта))?(?![${L}])\\s*[:\\-–]?\\s*(?=\\S).*$`, 'i'],
  NAME_CONTEXT_RE: [`${NB}(${CONTEXT_WORDS}|ФИО)\\s*[:\\-–]?\\s*`
    + `((?:[${UP}][${LO}]+(?:-[${UP}][${LO}]+)?|${W_C}|[${UP}]\\.)(?:\\s*(?:[${UP}][${LO}]+|${W_C}|[${UP}]\\.)){0,3})`, 'g'],
  // Служебные слова переводов: после них в описании остаётся только получатель или отправитель
  // слова — целиком (SERVICE_WORDS, FILLER_WORDS): фамилия «Быстрова» или «Карташова» в хвосте перевода не теряется
  TRANSFER_WORDS_RE: [`(?<![А-Яа-яЁёA-Za-z])(?:${[...SERVICE_WORDS, ...FILLER_WORDS, ...LATIN_SERVICE_WORDS].join('|')})(?![А-Яа-яЁёA-Za-z])`, 'gi'],
  CARD_FULL_RE: [String.raw`(?<!\d[ \-]?)(?:\d[ \-]?){15,18}\d(?![ \-]?\d)`, 'g'],
  // маска с первыми цифрами (2200 **** **** 4410, 5536 91** **** 7788) и маска из одних последних цифр (****9921, ••7731, *1234)
  CARD_MASKED_RE: [String.raw`(?<![\d*•·])(?:\d[ \-]?){4,6}[*•·xXхХ]{2}(?:[*•·xXхХ]|[ \-](?=[*•·xXхХ])){0,14}[ \-]?\d{4}(?!\d)`, 'g'],
  // маска из одних звёздочек, точек или «х» перед последними 4 цифрами: «*1234», «•• 7731», «**** **** **** 1234», «хххх 1234».
  // Каждый знак маски разбирается одним способом (разделитель — только перед следующим знаком маски), поэтому
  // время поиска линейно и на длинной строке звёздочек (раньше «*» × 1000 разбиралась минутами)
  CARD_SHORT_RE: [String.raw`(?<![\d*•·A-Za-zА-Яа-яЁё])(?:[*•·](?:[*•·xXхХ]|[ \-](?=[*•·xXхХ])){0,40}|[xXхХ](?:[*•·xXхХ]|[ \-](?=[*•·xXхХ])){1,40})[ \-]?\d{4}(?!\d)`, 'g'],
  ACCOUNT_RE: [String.raw`(?<!\d[ .\-]?)(?:\d{5}[ .\-]?\d{3}[ .\-]?\d[ .\-]?\d{4}[ .\-]?\d{7}|(?:\d[ ]?){19}\d)(?![ .\-]?\d)`, 'g'],
  // подпись удаляется вместе с номером: «СНИЛС 112-233-445 95», «СНИЛС № 11223344595»; без подписи — 3-3-3 и 2 цифры
  SNILS_RE: [String.raw`СНИЛС\s*[:№N]?\s*(?:\d{11}|\d{3}[\- ]\d{3}[\- ]\d{3}[\- ]\d{2})(?!\d)|(?<!\d)\d{3}[\- ]\d{3}[\- ]\d{3}[\- ]\d{2}(?!\d)`, 'gi'],
  INN12_RE: [String.raw`(?<!\d)\d{12}(?!\d)`, 'g'],
  PASSPORT_BARE_RE: [String.raw`(?<!\d)(?:\d{2}\s\d{2}\s№?\s?\d{6}|\d{4}\s?№\s?\d{6})(?!\d)`, 'g'],
  // +7 (999) 000-12-34, 8 999 000 12 34, 89990001234, 8.999.000.12.34, 7-999-000-12-34
  PHONE_RE: [`(?<![\\d+])(?:\\+\\s?7|8|7)${SEP_P}\\(?\\d{3}\\)?${SEP_P}\\d{3}${SEP_P}\\d{2}${SEP_P}\\d{2}(?!\\d)`, 'g'],
  // частично скрытый: +7 999 ***-**-34, +7 (***) ***-12-34, 8 9** *** ** 34, +7 999 000-**-**
  PHONE_MASKED_RE: [`(?<![\\d+*•])(?:\\+\\s?7|8)${SEP_P}\\(?[\\d*•xXхХ]{3}\\)?${SEP_P}[\\d*•xXхХ]{3}${SEP_P}[\\d*•xXхХ]{2}${SEP_P}[\\d*•xXхХ]{2}(?![\\d*•])`, 'g'],
  PHONE_9_RE: [`(?<![\\d+])\\(?9\\d{2}\\)?${SEP_P}\\d{3}${SEP_P}\\d{2}${SEP_P}\\d{2}(?!\\d)`, 'g'],
  BIRTH_YEAR_RE: [String.raw`(?<!\d)(?:19|20)\d{2}\s*г\.\s?р\.`, 'gi'],
  POSTCODE_CITY_RE: [`(?<!\\d)\\d{6},\\s*(?:г\\.|город)\\s*[${UP}][а-яё\\-]+`, 'g'],
  CATCH_ALL_RE: [String.raw`(?<!\d)(?:\d[ \-‑–]{0,2}){9,}\d(?!\d)`, 'g'],
  TRANSFER_KW_RE: [String.raw`(?<![А-Яа-яЁёA-Za-z])(?:перевод\S*|perevod\S*|сбп|sbp|по номеру телефона|с карты на карту|p2p|c2c|card2card)(?![А-Яа-яЁёA-Za-z])`, 'i'],
  NOISE6_RE: [String.raw`(?<!\d)\d{6,}(?!\d)`, 'g'],
  // Подпись, оставшаяся без значения («тел.:», «получатель», «ИНН»), в конце строки — одна за проход (см. cleanTail).
  // Слева — граница слова: «Кот» не превращается в «К». Вложенное повторение подписей здесь не используется:
  // на строке из десятков подписей подряд оно разбиралось экспоненциально долго
  LABEL_TAIL_RE: [String.raw`[,;:.\s\-–]*(?<![А-Яа-яЁёA-Za-z0-9])(?:тел(?:ефон)?\.?|моб\.?|e-?mail|эл\.\s?почта|почта|ИНН|СНИЛС|паспорт[а-яё]*|серия|номер|№|получател[а-яё]*|отправител[а-яё]*|кому|от|для|ФИО|владел[а-яё]*|абонент[а-яё]*|адрес[а-яё]*|дата рождения|по номеру|на имя|карт[аеуы]?|(?<!лицев[а-яё]*\s)сч[её]т[ау]?|корп(?:ус)?\.?|мкр\.?|микрорайон[а-яё]*|кв\.?|квартир[а-яё]*)\s*[:№]?\s*$`, 'i'],
});

let compiled = null;
/** Скомпилированные шаблоны (один раз за сеанс). Бросает SyntaxError на движке без lookbehind — импорт проверяет движок заранее. */
function rx() {
  if (compiled) return compiled;
  const out = {};
  for (const [name, [src, flags]] of Object.entries(LAZY_SRC)) out[name] = new RegExp(src, flags);
  out.NAME_PATTERNS = Object.freeze(NAME_SRC.map((s) => new RegExp(s, 'g')));
  compiled = Object.freeze(out);
  return compiled;
}

/** Шаблон организации с названием (группы 1 — название в кавычках, 2 — без кавычек). Глобальный: перед exec сбросьте lastIndex. */
export function orgRe() {
  return rx().ORG_RE;
}
const GAP_RE = /^[\s.,;:()\-–—/\\|]*$/;
// целая часть суммы в конце цепочки цифр: разряды («109 000») или до 9 цифр подряд («109000»)
const AMOUNT_TAIL_RE = /(?:^|[^\d])(\d{1,3}(?: \d{3})+|\d{1,9})$/;
/**
 * Цепочка цифр перед «,00» — сумма, а не номер, если без целой части суммы в ней меньше 10 цифр:
 * «2 400 000 000,00» в строке итогов, «Итого за декабрь 2026 109 000,00» (год и сумма в соседних ячейках).
 */
function amountRun(v, after) {
  if (!/^[.,]\d{2}(?!\d)/.test(after)) return false;
  const m = v.match(AMOUNT_TAIL_RE);
  return !!m && digitsOf(v.slice(0, v.length - m[1].length)).length < 10;
}
// контрольный проход: даты, время и суммы с копейками — не номера, их цифры не склеиваем с соседними
const LEAK_SAFE_DIGITS_RE = /(^|[^\d.,:])(?:\d{1,2}[./]\d{1,2}[./](?:\d{4}|\d{2})|\d{1,2}:\d{2}(?::\d{2})?|\d{1,3}(?:[ \xa0\u202f]\d{3})+[.,]\d{2}|\d{1,9}[.,]\d{2})(?![\d.,:]?\d)/g;

/** Последние 4 цифры в маске '••1234' или null. */
export function maskLast4(text) {
  const d = digitsOf(text);
  return d.length >= 4 ? `••${d.slice(-4)}` : null;
}

/** Проверка Луна для номера карты. */
export function luhnOk(digits) {
  const d = digitsOf(digits);
  if (d.length < 12) return false;
  let sum = 0;
  for (let i = 0; i < d.length; i++) {
    let x = Number(d[d.length - 1 - i]);
    if (i % 2) { x *= 2; if (x > 9) x -= 9; }
    sum += x;
  }
  return sum % 10 === 0;
}

/** Контрольная сумма ИНН физлица (12 цифр). */
export function inn12Ok(value) {
  const d = digitsOf(value);
  if (d.length !== 12) return false;
  const n = (w) => (w.reduce((s, k, i) => s + k * Number(d[i]), 0) % 11) % 10;
  return n([7, 2, 4, 10, 3, 5, 9, 4, 6, 8]) === Number(d[10]) && n([3, 7, 2, 4, 10, 3, 5, 9, 4, 6, 8]) === Number(d[11]);
}

// Транслитерация: как в загранпаспорте (ж → zh, х → kh, ц → ts, ю → iu, я → ia) и упрощённая (х → h, ю → yu)
function translit(word, scheme) {
  const A = scheme === 1
    ? { а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ж: 'zh', з: 'z', и: 'i', й: 'i', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'kh', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'shch', ъ: 'ie', ы: 'y', ь: '', э: 'e', ю: 'iu', я: 'ia' }
    : { а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ж: 'zh', з: 'z', и: 'i', й: 'y', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'h', ц: 'c', ч: 'ch', ш: 'sh', щ: 'sch', ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya' };
  return [...word].map((c) => (c in A ? A[c] : c)).join('');
}

/** Латинские написания слова: обе схемы, «ё» — как e (паспорт), yo и io. */
function latinForms(word) {
  const low = String(word).toLowerCase();
  const out = new Set();
  for (const sch of [1, 2]) out.add(translit(foldText(low), sch));
  if (low.includes('ё')) {
    out.add(translit(low.replace(/ё/g, 'yo'), 2));
    out.add(translit(low.replace(/ё/g, 'io'), 1));
  }
  return [...out].map((s) => s.replace(/[^a-z]/g, '')).filter(Boolean);
}

/**
 * Убирает подписи без значения в конце строки («Перевод для тел.:» → «Перевод»), по одной за проход.
 * Подпись ищется только в последних словах строки: время не зависит от длины описания.
 */
function cleanTail(s, re) {
  let t = cleanText(String(s ?? ''));
  for (let k = 0; k < 24 && t; k++) {
    // хвост начинается с пробела: граница слова слева не теряется на месте среза
    const from = t.length > 160 ? t.indexOf(' ', t.length - 160) : -1;
    const head = from > 0 ? from : Math.max(0, t.length - 160);
    const m = t.slice(head).match(re);
    if (!m) break;
    t = cleanText(t.slice(0, head + m.index));
  }
  return t;
}

function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Основа слова: фамилия и имя — без окончания (Зорина → зорин, Вера → вер), отчество — без -на/-ич. */
function stemOf(token, kind) {
  const t = foldText(token).replace(/[^а-яa-z]/g, '');
  if (t.length <= 3) return t;
  if (kind === 'patronymic') return t.replace(/(на|ич)$/, '');
  return t.replace(/(ая|ий|ый|ой|а|я|й|ь|о|е|ы|и|у|ю)$/, (m) => (t.length - m.length >= 3 ? '' : m));
}

function isPatronymic(word) {
  return /(ович|евич|ьич|ич|овна|евна|ична|инична)$/i.test(word.replace(/[.,]+$/, ''));
}

/** Слово-токен похоже на имя: заглавная буква или инициал, не служебное слово. */
function nameLike(w) {
  const x = w.replace(/[.,:;]+$/, '');
  return /^[А-ЯЁA-Z]/.test(x) && !NOT_A_NAME.test(x);
}

/**
 * Маскировщик одного документа. Запоминает ФИО владельца из шапки, чтобы находить его и в описаниях
 * операций — в любом падеже, заглавными, с инициалами, латиницей; считает места удалённого по типам.
 */
// Сколько разных строк маскировщик помнит за один документ (условно): выписка до 20 000 строк повторяет описания
const MEMO_LIMIT = 5000;

export function createRedactor() {
  const {
    IP_START_RE, IP_LAT_START_RE, ROLE_START_RE, ADDRESS_TAIL_LABEL_RE,
    NAME_CONTEXT_RE, NAME_PATTERNS, TRANSFER_WORDS_RE, CARD_FULL_RE, CARD_MASKED_RE, CARD_SHORT_RE, ACCOUNT_RE,
    SNILS_RE, INN12_RE, PASSPORT_BARE_RE, PHONE_RE, PHONE_MASKED_RE, PHONE_9_RE, BIRTH_YEAR_RE, POSTCODE_CITY_RE,
    CATCH_ALL_RE, TRANSFER_KW_RE, NOISE6_RE, LABEL_TAIL_RE,
  } = rx();
  const counts = Object.fromEntries(PII_TYPES.map((t) => [t, 0]));
  // запомненные результаты очистки и контрольного прохода; сбрасываются, когда меняются данные о владельце
  const memo = { redact: new Map(), leak: new Map() };
  const resetMemo = () => { memo.redact.clear(); memo.leak.clear(); };
  // firstInitial — первая буква имени владельца из шапки с инициалами («Иванова-Петрова М.С.» → «м»)
  // lat — латинские написания по ролям слов (фамилия, имя, отчество): одно имя латиницей («SAVVA») — не признак владельца
  const id = { surnames: [], firsts: [], patronymics: [], latin: [], lat: { sur: [], first: [], pat: [] }, firstInitial: null };
  let identityRe = null;
  let lastHeaderAddress = false;

  function buildIdentityRe() {
    const yo = (s) => escapeRe(s).replace(/е/g, '[её]');
    const alt = (list, tail) => (list.length ? `(?:${list.map((s) => `${yo(s)}${typeof tail === 'function' ? tail(s) : tail}`).join('|')})` : null);
    // короткая основа (Ким, Вер-а) — только падежные окончания: иначе «Ким» находится в «Кимчи», а «Вер-а» — в «Верба»
    const ending = (s) => (s.length <= 3 ? '(?:а|у|ы|е|и|я|ю|ом|ем|ой|ей|ым|им)?' : '[а-яё]{0,3}');
    const S = alt(id.surnames, ending);
    const N = alt(id.firsts, ending);
    const P = alt(id.patronymics, '[а-яё]{0,4}');
    const I = '[а-яё]\\.\\s?(?:[а-яё]\\.?)?';
    const parts = [];
    if (S) {
      const after = [N, P, I].filter(Boolean).join('|');
      parts.push(`${S}(?:\\s+(?:${after}))?(?:\\s+(?:${after}))?`);   // Фамилия [Имя|И.] [Отчество|О.]
      parts.push(`[а-яё]\\.\\s?(?:[а-яё]\\.\\s?)?${S}`);              // И.О. Фамилия
    }
    if (N && P) parts.push(`${N}\\s+${P}(?:\\s+(?:${S ? `${S}|` : ''}[а-яё]\\.))?`); // Имя Отчество [Фамилия|Ф.]
    if (N && S) parts.push(`${N}\\s+${S}`);                           // Имя Фамилия
    if (P) parts.push(P);                                               // отчество в любом падеже
    if (N) parts.push(`${N}(?=\\s+[а-яё]\\.)`);                          // Имя рядом с инициалом
    // латиница — те же формы: фамилия [имя|И.] [отчество|О.], И.О. фамилия, имя + отчество, имя + фамилия, отчество
    const latAlt = (list) => (list.length ? `(?:${list.map(escapeRe).join('|')})` : null);
    const LS = latAlt(id.lat.sur);
    const LN = latAlt(id.lat.first);
    const LP = latAlt(id.lat.pat);
    const LI = '[a-z]\\.\\s?(?:[a-z]\\.?)?';
    if (LS) {
      const after = [LN, LP, LI].filter(Boolean).join('|');
      parts.push(`${LS}(?:\\s+(?:${after}))?(?:\\s+(?:${after}))?`);
      parts.push(`[a-z]\\.\\s?(?:[a-z]\\.\\s?)?${LS}`);
    }
    if (LN && LP) parts.push(`${LN}\\s+${LP}(?:\\s+(?:${LS ? `${LS}|` : ''}[a-z]\\.))?`);
    if (LN && LS) parts.push(`${LN}\\s+${LS}`);
    if (LP) parts.push(LP);
    if (LN) parts.push(`${LN}(?=\\s+[a-z]\\.)`);
    identityRe = parts.length ? new RegExp(`(?<![а-яёa-z0-9])(?:${parts.join('|')})(?![а-яёa-z0-9])`, 'gi') : null;
    resetMemo();
  }

  function pushUnique(list, v) {
    if (v && v.length >= 3 && !list.includes(v)) list.push(v);
  }

  /** Добавить ФИО владельца (кириллица и/или латиница). */
  function addIdentity(nameText) {
    const words = cleanText(nameText).split(/\s+/).map((w) => w.replace(/[.,;:]+$/, '')).filter((w) => w.length > 1);
    const cyr = words.filter((w) => /[А-ЯЁа-яё]/.test(w));
    const lat = words.filter((w) => /^[A-Za-z\-]+$/.test(w));
    if (cyr.length) {
      // роли слов: отчество — по окончанию, имя — по словарю («Анна Смирнова», «Вера Тихоновна Зорина» — имя впереди)
      let roles = cyr.map((w) => (isPatronymic(w) ? 'pat' : isFirstName(w) ? 'first' : 'sur'));
      if (roles.filter((r) => r === 'sur').length !== 1) {
        // словарь не помог (редкое имя, фамилия совпадает с именем): фамилия первой, кроме «Имя Отчество Фамилия»
        roles = cyr.map((w, i) => (isPatronymic(w) ? 'pat' : i === 0 ? 'sur' : 'first'));
        if (cyr.length === 3 && isPatronymic(cyr[1])) roles = ['first', 'pat', 'sur'];
      }
      cyr.forEach((w, i) => {
        if (roles[i] === 'pat') pushUnique(id.patronymics, stemOf(w, 'patronymic'));
        else for (const part of w.split('-')) pushUnique(roles[i] === 'sur' ? id.surnames : id.firsts, stemOf(part));
        for (const part of w.split('-')) {
          for (const f of latinForms(part)) { pushUnique(id.latin, f); pushUnique(id.lat[roles[i]], f); }
        }
      });
    }
    // латинская шапка («MARIIA IVANOVA-PETROVA»): основы кириллицей (обратная транслитерация) и оба латинских написания
    for (const w of lat) {
      for (const part of w.split('-')) {
        const vars = latinToCyrillic(part);
        const first = vars.find((v) => isFirstName(v));
        const pat = first ? null : vars.find((v) => isPatronymic(v)) || (LAT_PAT_ANY_RE.test(part) ? part : null);
        const role = first ? 'first' : pat ? 'pat' : 'sur';
        pushUnique(id.latin, part.toLowerCase());
        pushUnique(id.lat[role], part.toLowerCase());
        if (cyr.length || !vars.length) continue;
        const pick = first || (pat && pat !== part ? pat : null) || vars[0];
        if (first) pushUnique(id.firsts, stemOf(first));
        else if (pat) pushUnique(id.patronymics, stemOf(pick, 'patronymic'));
        else pushUnique(id.surnames, stemOf(pick));
        for (const f of latinForms(pick)) { pushUnique(id.latin, f); pushUnique(id.lat[role], f); }
      }
    }
    buildIdentityRe();
  }

  /** Имя рядом с фамилией владельца — его имя: совпадает с известным именем или с первым инициалом из шапки. */
  function ownerFirstName(w) {
    const f = foldText(w);
    if (id.firsts.length) return id.firsts.some((st) => f.startsWith(st));
    if (id.firstInitial) return f[0] === id.firstInitial;
    return true;
  }

  /** Инициал рядом с фамилией владельца — его: совпадает с первой буквой известного имени или с первым инициалом из шапки. */
  function ownerInitial(letter) {
    const f = foldText(letter);
    if (id.firsts.length) return id.firsts.some((st) => st[0] === f);
    if (id.firstInitial) return f === id.firstInitial;
    return true;
  }

  /** То же для латинского инициала: первая буква латинского написания имени владельца («Savva» → «s»). */
  function ownerInitialLat(letter) {
    const f = String(letter).toLowerCase();
    if (id.lat.first.length) return id.lat.first.some((x) => x[0] === f);
    if (id.firstInitial) return latinForms(id.firstInitial).some((x) => x[0] === f);
    return true;
  }

  /**
   * Место ФИО владельца, найденное по фамилии, захватывает соседние имя из словаря и отчество (до двух слов
   * с каждой стороны, вне кавычек): при шапке «Иванова-Петрова М.С.» описание «Мария Иванова абонемент»
   * даёт «абонемент», а не «Мария абонемент». Соседнее имя, которое не совпадает с именем владельца
   * (или с его первым инициалом), — другой человек с той же фамилией: место person_name, а перевод ему —
   * перевод физлицу, а не «между своими счетами».
   */
  function extendOwnerSpans(raw, spans) {
    if (!spans.some((s) => s.type === 'fio')) return;
    // двойная фамилия («Иванову-Петрову») находится двумя местами — это одно место: имя рядом относится к ней целиком
    spans.sort((x, y) => x.start - y.start);
    for (let i = 0; i + 1 < spans.length; i++) {
      const x = spans[i];
      const y = spans[i + 1];
      if (x.type === 'fio' && y.type === 'fio' && /^[-‑–]$/.test(raw.slice(x.end, y.start))) { x.end = y.end; spans.splice(i + 1, 1); i--; }
    }
    const quotes = quoteRanges(raw);
    const inQuotes = (i) => quotes.some(([a, b]) => i > a && i < b);
    const free = (a, b) => !spans.some((x) => a < x.end && b > x.start);
    const given = (w) => isFirstName(w) || isPatronymic(w);
    // фамилия — только рядом с именем или отчеством: «ИП Гаврилова Юлия Глебовна» при отчестве владельца «Глебовна»
    // удаляется целиком, а у одной фамилии владельца соседнее слово с «фамильным» окончанием не захватывается
    const nameish = (w, anchored) => NAME_CASE_RE.test(w) && !NOT_A_NAME.test(w) && (given(w) || (anchored && surnameWord(w)));
    // латиница: имя из словаря и отчество (-OVICH, -EVNA) — всегда, фамилия — только рядом с ними
    const latGiven = (w) => latinFirstWord(w) || LAT_PAT_STRONG_RE.test(w);
    const latNameish = (w, anchored) => LAT_CASE_RE.test(w) && !NOT_A_NAME.test(w) && !productWord(w)
      && (latGiven(w) || (anchored && (latinSurnameWord(w) || latinShortSurname(w))));
    const ownerLatFirst = (w) => (id.lat.first.length ? id.lat.first.includes(w.toLowerCase()) : ownerInitialLat(w[0]));
    for (const s of spans) {
      if (s.type !== 'fio') continue;
      const body = raw.slice(s.start, s.end);
      const latin = /^[A-Za-z][A-Za-z\s.'’-]*$/.test(body);
      const isGiven = latin ? latGiven : given;
      const ish = latin ? latNameish : nameish;
      // инициал имени в месте («Иванову-Петрову О.», «О. Иванову») не совпадает с именем владельца — другой человек
      const ini = body.match(latin ? /(?:^|\s)([A-Z])\./ : /(?:^|\s)([А-ЯЁ])\./);
      let other = !!ini && !(latin ? ownerInitialLat(ini[1]) : ownerInitial(ini[1]));
      let anchored = body.split(/\s+/).some((w) => isGiven(w.replace(/[.,;:]+$/, '')));
      const take = (w) => {
        if (latin ? latinFirstWord(w) && !LAT_PAT_ANY_RE.test(w) && !ownerLatFirst(w) : isFirstName(w) && !isPatronymic(w) && !ownerFirstName(w)) other = true;
        if (isGiven(w)) anchored = true;
      };
      for (let k = 0; k < 2; k++) {
        const m = raw.slice(s.end).match(latin ? LAT_NEXT_WORD_RE : NEXT_WORD_RE);
        if (!m || !ish(m[2], anchored)) break;
        const a = s.end + m[1].length;
        const b = a + m[2].length;
        if (inQuotes(a) || !free(a, b)) break;
        take(m[2]);
        s.end = b;
      }
      for (let k = 0; k < 2; k++) {
        const m = raw.slice(0, s.start).match(latin ? LAT_PREV_WORD_RE : PREV_WORD_RE);
        if (!m || !ish(m[2], anchored)) break;
        const a = m.index + m[1].length;
        const b = a + m[2].length;
        if (inQuotes(a) || !free(a, b)) break;
        take(m[2]);
        s.start = a;
      }
      if (other) s.type = 'person_name';
    }
  }

  /**
   * Короткий адрес без «д.» («Примерная ул., 7-15», «ул. Мира 7 кв 15», «пр-т Мира, 12/3»). Первое из двух слов перед
   * «ул.» остаётся в описании, если это слово о товаре или услуге: «Квартплата Примерная ул. 7/15» → «Квартплата»,
   * «Аптека Ленинский пр-т, 12» → «Аптека» — по нему работает категория.
   */
  function addressShortSpans(raw, spans, isHome) {
    ADDRESS_SHORT_RE.lastIndex = 0;
    for (const m of raw.matchAll(ADDRESS_SHORT_RE)) {
      let value = m[1];
      let start = m.index + m[0].length - value.length;
      const lead = value.match(ADDRESS_LEAD_RE);
      const notStreet = (w) => NOT_A_NAME.test(w) || SHOP_WORD_RE.test(w) || categoryByText(w).confidence > 0;
      if (lead && notStreet(lead[1]) && ADDRESS_SHORT_WHOLE_RE.test(value.slice(lead[0].length))) {
        start += lead[0].length;
        value = value.slice(lead[0].length);
      }
      const end = start + value.length;
      if (spans.some((s) => start < s.end && end > s.start)) continue;
      spans.push({ start, end, type: isHome(value) ? 'address' : 'noise', repl: ' ' });
    }
  }

  /** Места из готового списка [{ start, end, repl? }]; пересечения с уже найденным пропускаются (раньше найденное главнее). */
  function addSpans(spans, list, type) {
    for (const { start, end, repl } of list) {
      if (end <= start || spans.some((s) => start < s.end && end > s.start)) continue;
      spans.push({ start, end, type, repl: repl || ' ' });
    }
  }

  /** Подходит ли совпадение шаблона имени NAME_PATTERNS[k] (проверки слов для коротких и латинских форм). */
  function nameKindOk(kind, value) {
    if (kind === 'surInit') return !NOT_A_NAME.test(value.split(/\s+/)[0]);
    if (kind === 'surInit1' || kind === 'initSur1') return weakNameOk(kind, value);
    if (kind === 'latFull') return latinFullOk(value);
    if (kind.startsWith('lat')) return latinNameOk(kind, value);
    return true;
  }

  function collect(text, re, type, spans, opts) {
    re.lastIndex = 0;
    for (const m of text.matchAll(re)) {
      const value = opts && opts.group ? m[opts.group] : m[0];
      if (value == null) continue;
      const start = m.index + (opts && opts.group ? m[0].lastIndexOf(value) : 0);
      const end = start + value.length;
      if (opts && opts.test && !opts.test(value, m)) continue;
      const over = spans.filter((s) => start < s.end && end > s.start);
      if (over.length) {
        // имена: «Оплата П.И.» (как «Фамилия И.О.») и «П.И. КУЗНЕЦОВ» (как «И.О. Фамилия») пересекаются —
        // удаляем объединение, иначе фамилия после инициалов осталась бы в описании
        if (opts && opts.merge && opts.merge(value) && over.every((s) => s.type === type)) {
          over[0].start = Math.min(start, ...over.map((s) => s.start));
          over[0].end = Math.max(end, ...over.map((s) => s.end));
          for (const s of over.slice(1)) spans.splice(spans.indexOf(s), 1);
        }
        continue;
      }
      spans.push({ start, end, type, repl: opts && opts.repl ? opts.repl(value, m) : ' ' });
    }
  }

  /**
   * Маскирует строку. opts.mode: 'header' — строка шапки или подвала; 'description' — описание операции;
   * 'column' — служебная колонка (маски карт там не считаются). opts.transfer — описание перевода;
   * opts.keepCardMask — маска своей карты показывается клиенту (погашение кредитной карты), её не считаем;
   * opts.count === false — только очистка, без подсчёта.
   * → { text (очищенная строка), found: [тип места…] }
   * Описания и колонки повторяются (тот же магазин, та же подписка): результат очистки запоминается до конца разбора
   * документа или до новых данных о владельце; счётчики отчёта при повторе увеличиваются так же, как при первом разе.
   * Строки шапки не запоминаются — адрес в две строки зависит от предыдущей строки.
   */
  function redact(input, opts) {
    const o = opts || {};
    const mode = o.mode || 'description';
    if (mode === 'header') return redactNow(input, o, mode);
    const key = `${mode}|${o.transfer ? 1 : 0}|${o.keepCardMask ? 1 : 0}|${o.looseNames ? 1 : 0}|${String(input ?? '')}`;
    let r = memo.redact.get(key);
    if (!r) {
      r = redactNow(input, { ...o, count: false }, mode);
      if (memo.redact.size >= MEMO_LIMIT) memo.redact.clear();
      memo.redact.set(key, r);
    }
    if (o.count !== false) for (const t of r.found) counts[t]++;
    return { text: r.text, found: [...r.found] };
  }

  function redactNow(input, o, mode) {
    const header = mode === 'header';
    const raw = capText(cleanText(input).replace(DIGIT_DASH_RE, '$1-'), MAX_REDACT_CHARS);
    const spans = [];
    const mask = (v) => ` ${maskLast4(v) || ''} `;
    const al = raw.match(ADDRESS_LABEL_RE);
    if (al && header) spans.push({ start: al.index, end: raw.length, type: 'address', repl: ' ' });
    // «Оплата ЖКУ по адресу Примерная улица, дом 7…» — удаляется хвост с «по адресу», «Оплата ЖКУ» и категория остаются
    const tl = header ? null : raw.match(ADDRESS_TAIL_LABEL_RE);
    if (tl && /\d/.test(tl[0])) spans.push({ start: tl.index, end: raw.length, type: 'address', repl: ' ' });
    collect(raw, EMAIL_RE, 'email', spans);
    collect(raw, EMAIL_OBF_RE, 'email', spans);
    collect(raw, BANK_REQ_RE, 'noise', spans);
    collect(raw, ACCOUNT_RE, 'account', spans, { repl: mask });
    collect(raw, CARD_FULL_RE, 'card', spans, { repl: mask, test: (v) => luhnOk(v) });
    collect(raw, CARD_MASKED_RE, mode === 'column' ? 'noise' : 'card', spans, { repl: mask });
    collect(raw, CARD_SHORT_RE, mode !== 'description' || o.keepCardMask ? 'noise' : 'card', spans, { repl: mask }); // ••1234 в шапке — маска счёта
    collect(raw, SNILS_RE, 'snils', spans);
    collect(raw, INN_LABEL_RE, 'inn', spans, { test: (v, m) => m[1].length === 12 });
    collect(raw, INN_LABEL_RE, 'noise', spans);
    collect(raw, LABELLED_CONTRACT_RE, 'account', spans, { group: 2, test: (v) => /\d{10,}/.test(v) });
    collect(raw, INN12_RE, 'inn', spans, { test: (v) => inn12Ok(v) });
    collect(raw, PASSPORT_RE, 'passport', spans);
    if (header) collect(raw, PASSPORT_BARE_RE, 'passport', spans);
    collect(raw, PASSPORT_DATE_RE, 'passport', spans);
    collect(raw, DIVISION_RE, 'passport', spans);
    if (header || /паспорт|выдан/i.test(raw)) collect(raw, PASSPORT_ISSUED_RE, 'passport', spans, { test: (v) => /выдан/i.test(v) && /[А-ЯЁ]{2,}|отдел|мвд|уфмс|овд|фмс/i.test(v) });
    collect(raw, PHONE_RE, 'phone', spans);
    collect(raw, PHONE_MASKED_RE, 'phone', spans);
    collect(raw, PHONE_9_RE, 'phone', spans);
    collect(raw, BIRTH_RE, 'birth_date', spans);
    collect(raw, BIRTH_YEAR_RE, 'birth_date', spans);
    // в описании покупки адрес магазина — шум (удаляем без счёта); с квартирой («кв. 15», «7-15») и в платеже
    // за жильё — адрес клиента
    const homeAddress = (v) => header || APARTMENT_RE.test(v) || HOUSING_BILL_RE.test(raw);
    collect(raw, ADDRESS_FULL_RE, 'address', spans, { test: homeAddress });
    collect(raw, ADDRESS_FULL_RE, 'noise', spans);
    addressShortSpans(raw, spans, homeAddress);
    collect(raw, POSTCODE_CITY_RE, header ? 'address' : 'noise', spans);
    if (header && lastHeaderAddress && ADDRESS_CONT_RE.test(raw) && !spans.some((s) => s.type === 'address')) spans.push({ start: 0, end: raw.length, type: 'address', repl: ' ' });
    if (identityRe) { collect(raw, identityRe, 'fio', spans); extendOwnerSpans(raw, spans); }
    addSpans(spans, ipNameSpans(raw, IP_START_RE), 'person_name');
    // «IP SMIRNOVA A.S. MOSCOW RUS» → «ИП». Отчество или имя владельца внутри имени предпринимателя («IP NOSKOV MATVEY
    // DENISOVICH» при отчестве владельца «Денисович») найдено раньше как его место — место целиком становится именем
    // предпринимателя и «IP» → «ИП»; если все слова имени — владельца, это его место (fio)
    for (const ip of ipNameSpans(raw, IP_LAT_START_RE, true)) {
      const over = spans.filter((x) => ip.start < x.end && ip.end > x.start);
      if (!over.length) { spans.push({ start: ip.start, end: ip.end, type: 'person_name', repl: ip.repl }); continue; }
      if (!over.every((x) => x.type === 'fio' || x.type === 'person_name')) continue;
      const words = [...raw.slice(ip.nameStart, ip.end).matchAll(/[A-Za-z][A-Za-z'’-]*/g)].map((w) => [ip.nameStart + w.index, ip.nameStart + w.index + w[0].length]);
      const ownerOnly = words.length > 0 && words.every(([a, b]) => over.some((x) => x.type === 'fio' && a >= x.start && b <= x.end));
      over[0].start = Math.min(ip.start, ...over.map((x) => x.start));
      over[0].end = Math.max(ip.end, ...over.map((x) => x.end));
      over[0].type = ownerOnly ? 'fio' : 'person_name';
      over[0].repl = ip.repl;
      for (const x of over.slice(1)) spans.splice(spans.indexOf(x), 1);
    }
    // «Оплата П.И. КУЗНЕЦОВ»: «Оплата П.И.» — не «Фамилия И.О.» (слово операции), имя — «П.И. КУЗНЕЦОВ».
    // «Иванов И.И. Петров»: обе формы пересекаются, второе слово тоже похоже на фамилию — удаляем объединение;
    // «Сорокин А.В. Шиномонтаж»: «Шиномонтаж» не похоже на фамилию — остаётся
    // «Иванов И.», «П. Кузнецов» (одна буква имени) — только слово с окончанием фамилии: «Магазин С.» и «Кафе Т.» остаются.
    // Латиница — с проверкой слов: отчество (D-1), окончание фамилии, инициалы не правовая форма («S.A.»)
    NAME_PATTERNS.forEach((re, k) => {
      const kind = NAME_KIND[k];
      if (kind === 'initSur') collect(raw, re, 'person_name', spans, { merge: (v) => SUR_END_RE.test(v.split(/\s+/).pop()) });
      else if (kind === 'full') collect(raw, re, 'person_name', spans);
      else collect(raw, re, 'person_name', spans, { test: (v) => nameKindOk(kind, v) });
    });
    // после слова о роли — слова с заглавной: «репетитору Элеоноре Кац», «Тренер: Цой Виктор» (роль остаётся). Место целиком —
    // имя другого человека, даже если часть его уже найдена как фамилия владельца («Тренер: Чингиз Миронов» при владельце Мироновой)
    for (const rs of roleNameSpans(raw, ROLE_START_RE)) {
      const over = spans.filter((x) => rs.start < x.end && rs.end > x.start);
      if (!over.length) { spans.push({ start: rs.start, end: rs.end, type: 'person_name', repl: ' ' }); continue; }
      if (!over.every((x) => x.type === 'fio' || x.type === 'person_name')) continue;
      over[0].start = Math.min(rs.start, ...over.map((x) => x.start));
      over[0].end = Math.max(rs.end, ...over.map((x) => x.end));
      over[0].type = 'person_name';
      over[0].repl = ' ';
      for (const x of over.slice(1)) spans.splice(spans.indexOf(x), 1);
    }
    // «Анне Смирновой», «Смирнов Андрей», «Анна Ким», «Анна С.» — имя из словаря рядом с фамилией или инициалом;
    // в оплате без MCC и правовой формы (o.looseNames) — рядом с любым словом с заглавной («Ирина Мельник»)
    addSpans(spans, namePairSpans(raw, { loose: o.looseNames }), 'person_name');
    addSpans(spans, latinPairSpans(raw), 'person_name'); // «SBP Perevod IVANOV IVAN», «Smirnova Anna»
    NAME_CONTEXT_RE.lastIndex = 0;
    for (const m of raw.matchAll(NAME_CONTEXT_RE)) {
      const nameWords = [];
      for (const w of m[2].split(/\s+/)) { if (nameLike(w)) nameWords.push(w); else break; }
      if (!nameWords.length) continue;
      const value = nameWords.join(' ');
      if (hasOrganization(value)) continue;
      const one = nameWords.length === 1 && !/\./.test(value);
      if (one && !header && !o.transfer) continue; // одно слово после «от» — имя только в переводах
      const start = m.index + m[0].length - m[2].length;
      const end = start + value.length;
      if (spans.some((s) => start < s.end && end > s.start)) continue;
      spans.push({ start, end, type: 'person_name', repl: ' ' });
    }
    // сначала длинный номер целиком (16 цифр без проверки Луна — номер договора), потом подписанные номера
    // сумма с копейками («2 400 000 000,00» в строке итогов, «2026 109 000,00» — год и сумма рядом) — не номер: удаляем без счёта
    collect(raw, CATCH_ALL_RE, 'noise', spans, { test: (v, m) => amountRun(v, raw.slice(m.index + v.length, m.index + v.length + 4)) });
    collect(raw, CATCH_ALL_RE, 'account', spans);
    collect(raw, LABELLED_ACCOUNT_RE, 'account', spans, { group: 2, test: (v) => /\d{4,}/.test(v) || /\d.*[\/\-]/.test(v) });
    collect(raw, NOISE6_RE, 'noise', spans);

    // места: соседние находки одного типа через пробелы и знаки препинания — одно место
    spans.sort((a, b) => a.start - b.start || b.end - a.end);
    const kept = [];
    for (const s of spans) if (!kept.length || s.start >= kept[kept.length - 1].end) kept.push(s);
    const places = [];
    let prev = null;
    for (const s of kept) {
      if (s.type === 'noise') { prev = null; continue; }
      if (prev && prev.type === s.type && GAP_RE.test(raw.slice(prev.end, s.start))) { prev.end = s.end; continue; }
      prev = { type: s.type, start: s.start, end: s.end };
      places.push(prev);
    }
    // адрес в две строки шапки — одно место
    const lineHasAddress = places.some((p) => p.type === 'address');
    if (header && lastHeaderAddress && lineHasAddress && !al && ADDRESS_CONT_RE.test(raw)) {
      const i = places.findIndex((p) => p.type === 'address');
      places.splice(i, 1);
    }
    if (header) lastHeaderAddress = lineHasAddress;

    let text = raw;
    for (let i = kept.length - 1; i >= 0; i--) text = text.slice(0, kept[i].start) + kept[i].repl + text.slice(kept[i].end);
    // пустые скобки и кавычки на месте удалённого имени: «Магазин «Иван Иванович»» → «Магазин»
    text = cleanText(text.replace(/\(\s*\)|«\s*»|„\s*“/g, ' ').replace(/(^|[\s(])"\s*"(?=$|[\s),.;:])/g, '$1 ').replace(/\s+([,.;:])/g, '$1')
      .replace(/«\s+/g, '«').replace(/\s+»/g, '»')); // «Репетитор Ким Зарина» → «Репетитор»

    // перевод человеку: хвост после служебных слов отбрасывается; имя в хвосте — одно место person_name.
    // Признак организации в переводе — только правовая форма: текст в кавычках здесь — сообщение отправителя
    if (o.transfer && !places.some((p) => p.type === 'person_name' || p.type === 'fio') && !hasLegalForm(text)) {
      const kw = text.match(TRANSFER_KW_RE);
      const tail = kw ? text.slice(kw.index + kw[0].length) : text; // хвост после служебных слов перевода
      const rest = tail.replace(/••\d{4}/g, ' ').replace(TRANSFER_WORDS_RE, ' ').replace(/[^А-Яа-яЁёA-Za-z.\s]/g, ' ');
      if (rest.split(/\s+/).some((w) => w && (nameLike(w) || /^[А-ЯЁ]\.$/.test(w)))) places.push({ type: 'person_name', start: raw.length, end: raw.length });
    }
    const found = places.map((p) => p.type);
    if (o.count !== false) for (const t of found) counts[t]++;
    return { text, found };
  }

  /** Выучить ФИО владельца из строк шапки: «Клиент: …», «ФИО: …», «Владелец счёта: …», «Держатель карты: …». */
  function learn(lines) {
    const LABEL = /(ф\.?\s?и\.?\s?о\.?(\s+клиента)?|клиент|владел\S*(\s+(сч[её]та|карты))?|держател\S*(\s+карты)?|вкладчик|за[её]мщик|получатель|на имя|cardholder|card holder|customer|name on card|имя держателя)\s*[:\-–]?\s*(.+)$/i;
    // после подписи: «Фамилия Имя Отчество», «Имя Отчество Фамилия» (и с двойной фамилией в конце), те же заглавными,
    // «Фамилия И.О.», «И.О. Фамилия», латиница
    const NAME_AT_START = new RegExp(`^(${SUR_T}(?:\\s+${SUR_T}){1,2}|${SUR_C}(?:\\s+${SUR_C}){1,2}|${SUR_T}\\s+${INI2}|${SUR_C}\\s+${INI2}`
      + `|[${UP}]\\.\\s?[${UP}]\\.\\s?(?:${SUR_T}|${SUR_C})|[A-Z][A-Za-z\\-]+(?:\\s+[A-Z][A-Za-z\\-]+){1,2})`);
    let learned = false;
    for (const line of lines) {
      const text = cleanText(line && line.text != null ? line.text : line).slice(0, 1000);
      const m = text.match(LABEL);
      if (!m) continue;
      const nm = cleanText(m[m.length - 1]).match(NAME_AT_START);
      if (nm) {
        // первый инициал — буква имени владельца: по ней имя рядом с фамилией в описаниях отличается от имени родственника
        const ini = nm[1].match(/(?:^|\s)([А-ЯЁ])\./);
        if (ini && !id.firstInitial && !id.firsts.length) { id.firstInitial = foldText(ini[1]); resetMemo(); }
        addIdentity(nm[1].replace(/([А-ЯЁ])\.\s?/g, ''));
        learned = true;
      }
    }
    if (!learned) {
      // подписи нет — ищем ФИО общими шаблонами в первых строках (формы 1–3 раздела 5.3: с отчеством, в обоих порядках)
      const re = new RegExp(`${NB}(${SUR_T}\\s+${W_T}\\s+${PAT_T}|${SUR_C}\\s+${W_C}\\s+${PAT_C}|${W_T}\\s+${PAT_T}\\s+${SUR_T}|${W_C}\\s+${PAT_C}\\s+${SUR_C})${NA}`);
      for (const line of lines.slice(0, 40)) {
        const m = cleanText(line && line.text != null ? line.text : line).slice(0, 1000).match(re);
        if (m) { addIdentity(m[1]); break; }
      }
    }
  }

  const hits = (re, s) => { re.lastIndex = 0; const hit = re.test(s); re.lastIndex = 0; return hit; };

  /**
   * Контрольная проверка строки результата: какие ПДн в ней остались (ФИО владельца, имена, номера, телефоны,
   * e-mail, адрес) → вид данных из PII_TYPES или null. Подписи полей («паспорт», «ИНН») — по виду поля.
   */
  function leakType(str) {
    const s = String(str ?? '');
    if (memo.leak.has(s)) return memo.leak.get(s);
    const t = leakTypeNow(s);
    if (memo.leak.size >= MEMO_LIMIT) memo.leak.clear();
    memo.leak.set(s, t);
    return t;
  }

  function leakTypeNow(s) {
    if (!s) return null;
    if (/@/.test(s) || hits(EMAIL_OBF_RE, s)) return 'email';
    if (/⟦|⟧/.test(s)) return 'account';
    if (/\d{6,}/.test(s.replace(/••\d{4}/g, ' ').replace(LEAK_SAFE_DIGITS_RE, '$1 ').replace(DIGIT_DASH_RE, '$1-').replace(/(\d)[\s\-–]+(?=\d)/g, '$1'))) return 'account';
    if (identityRe && hits(identityRe, s)) return 'fio';
    for (let k = 0; k < NAME_PATTERNS.length; k++) {
      const re = NAME_PATTERNS[k];
      const kind = NAME_KIND[k];
      if (kind === 'surInit1' || kind === 'initSur1' || kind.startsWith('lat')) {
        for (const m of s.matchAll(re)) if (nameKindOk(kind, m[0])) return 'person_name';
        continue;
      }
      if (hits(re, s)) return 'person_name';
    }
    // «Имя Фамилия» (кириллицей и латиницей), имя после «ИП» / «IP» и после слова о роли
    if (namePairSpans(s).length || latinPairSpans(s).length || ipNameSpans(s, IP_START_RE).length
      || ipNameSpans(s, IP_LAT_START_RE, true).length || roleNameSpans(s, ROLE_START_RE).length) return 'person_name';
    for (const re of [PHONE_RE, PHONE_9_RE, PHONE_MASKED_RE]) if (hits(re, s)) return 'phone';
    if (hits(ADDRESS_SHORT_RE, s) || ADDRESS_LEAK_RE.test(s)) return 'address';
    if (/паспорт/i.test(s)) return 'passport';
    if (/снилс/i.test(s)) return 'snils';
    if (/(?:^|[^А-Яа-яЁё])инн(?![А-Яа-яЁё])/i.test(s)) return 'inn';
    if (/дата рождения/i.test(s)) return 'birth_date';
    return null;
  }

  /** Контрольная проверка строки результата: есть ли в ней ПДн. */
  function leaks(str) {
    return leakType(str) != null;
  }

  /** Учесть в отчёте место, найденное контрольным проходом (подпись заменили на нейтральную). */
  function countPlace(type) {
    if (Object.prototype.hasOwnProperty.call(counts, type)) counts[type]++;
  }

  function report() {
    const removed = PII_TYPES.filter((t) => counts[t] > 0).map((t) => ({ type: t, count: counts[t] }));
    return { removed, total: removed.reduce((s, r) => s + r.count, 0) };
  }

  return {
    learn, redact, leaks, leakType, countPlace, report, addIdentity,
    hasIdentity: () => !!identityRe,
    cleanTail: (s) => cleanTail(s, LABEL_TAIL_RE),
  };
}
