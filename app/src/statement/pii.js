// =====================================================================
// Импорт выписок: маскирование персональных данных (docs/security/pii-redaction-spec.md).
// Маскирование — функция, а не запрет: удаляем ФИО клиента и других людей, паспорт, дату рождения,
// адрес, ИНН физлица, СНИЛС, телефоны, e-mail, полные номера карт и счетов (остаются последние 4 цифры).
// Названия организаций и магазинов остаются — по ним работают категории и регулярные платежи.
// Отчёт — только типы и количество мест, без самих значений.
// =====================================================================

import { cleanText, foldText, digitsOf, capText } from './text.js';
import { isFirstName, latinToCyrillic } from './names.js';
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
    body: cleanText(body.replace(/\s+([,.;:])/g, '$1').replace(/^[\s,.;:\-–—]+|[\s,.;:\-–—]+$/g, '')),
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
const NOT_A_NAME = new RegExp(`^(?:${[...SERVICE_WORDS, ...FILLER_WORDS].join('|')})$`, 'i');
// без учёта регистра, но без флага i: шаблоны имён различают «Слово» и «СЛОВО»
const SVC = `(?!(?:${SERVICE_WORDS.map(ci).join('|')})${NA})`;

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
]);
/** Вид шаблона имени по индексу в NAME_SRC: полная форма, «Фамилия И.О.», «И.О. Фамилия», «Фамилия И.», «И. Фамилия». */
const NAME_KIND = Object.freeze(['full', 'full', 'full', 'full', 'full', 'full', 'surInit', 'surInit', 'surInit', 'surInit', 'initSur', 'initSur',
  'surInit1', 'surInit1', 'initSur1', 'initSur1']);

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
// Короткий адрес без «д.»: «Примерная ул., 7-15», «ул. Примерная, 7 кв 15», «пр-т Мира 12/3». Номер дома — до 4 цифр,
// за ним не сумма («ул. Мира 1 200,00» не адрес). Квартира («7-15», «кв 15») — признак домашнего адреса
const STREET_SHORT = '(?:ул\\.?|улица|пр-т|пр-кт|просп\\.?|проспект|пер\\.|переулок|ш\\.|шоссе|наб\\.|набережная|б-р|бульвар)';
const STREET_NAME = `${SVC}[${UP}][а-яё]+(?:-[${UP}]?[а-яё]+)?`;
const HOUSE_TAIL = '\\s*,?\\s*(?:д\\.?\\s*)?\\d{1,4}[а-яА-Я]?(?:\\s*[-/]\\s*\\d{1,4}|,?\\s*(?:кв\\.?|квартира)\\s*\\d{1,4})?(?![\\d.,]?\\d|[ \\u00a0\\u202f]\\d{3}(?!\\d))';
const ADDRESS_SHORT_SRC = `(?:${STREET_NAME}(?:\\s+${STREET_NAME})?\\s+${STREET_SHORT}|${STREET_SHORT}\\s*${STREET_NAME}(?:\\s+${STREET_NAME})?)${HOUSE_TAIL}`;
// граница слева — без lookbehind: знак перед адресом входит в совпадение, адрес — группа 1
const ADDRESS_SHORT_RE = new RegExp(`(?:^|[\\s,.;:(])(${ADDRESS_SHORT_SRC})`, 'g');
/** Есть ли в адресе квартира: «7-15», «кв 15», «кв. 15». */
const APARTMENT_RE = /\d\s*-\s*\d|кв\.?\s*\d|квартира/i;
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
// Имя без отчества (раздел 5.3, форма «Имя Фамилия»): имя из словаря (names.js) рядом со словом
// с окончанием фамилии — в любом порядке и падеже: «Анне Смирновой», «Смирнов Андрей», «Кузнецову Петру»,
// «Анна С.». Одно имя («Пекарня Анна») и имена внутри кавычек («Кафе «Анна Пицца»») не трогаем.
// ---------------------------------------------------------------------

const NAME_CASE_RE = new RegExp(`^(?:[${UP}][${LO}]+(?:-[${UP}][${LO}]+)?|[${UP}]{2,}(?:-[${UP}]{2,})?)$`);
// названия заведений с «фамильным» окончанием: «Кондитерская Анна», «Мастерская Ольга» — не фамилии
const SHOP_WORD_RE = /^(?:кондитерск|парикмахерск|мастерск|пекарн|кофейн|булочн|магазин|аптек|салон|студи|ателье|химчистк|книжн|детск|школ|клиник|лавк|маркет|супермаркет|гипермаркет|столов|закусочн|пельменн|чебуречн|шашлычн|рюмочн|бургерн|пиццери)/i;

// Слово с заглавной (или ЗАГЛАВНЫМИ) сразу после места и сразу перед ним — для имени и отчества рядом с фамилией владельца
const NEXT_WORD_RE = new RegExp(`^(\\s+)([${UP}][${LO}]+(?:-[${UP}][${LO}]+)?|[${UP}]{2,}(?:-[${UP}]{2,})?)(?![${L}0-9.\\-])`);
const PREV_WORD_RE = new RegExp(`(^|[^${L}0-9.\\-])([${UP}][${LO}]+(?:-[${UP}][${LO}]+)?|[${UP}]{2,}(?:-[${UP}]{2,})?)(\\s+)$`);

/** Слово похоже на фамилию: с заглавной (или ЗАГЛАВНЫМИ), окончание фамилии, не служебное, не имя, не название заведения. */
function surnameWord(w) {
  return NAME_CASE_RE.test(w) && SUR_END_RE.test(w) && !NOT_A_NAME.test(w) && !SHOP_WORD_RE.test(w) && !isFirstName(w);
}

function firstNameWord(w) {
  return NAME_CASE_RE.test(w) && isFirstName(w) && !NOT_A_NAME.test(w);
}

const WORD_TOKEN_RE = /[А-Яа-яЁё]+(?:-[А-Яа-яЁё]+)*\.?/g;

/** Места «Имя Фамилия» / «Фамилия Имя» / «Имя И.» в строке: [{ start, end }] (вне кавычек). */
function namePairSpans(s) {
  const out = [];
  const quotes = quoteRanges(s);
  const inQuotes = (i) => quotes.some(([a, b]) => i > a && i < b);
  const toks = [];
  for (const m of s.matchAll(WORD_TOKEN_RE)) {
    const prev = s[m.index - 1];
    if (prev && /[A-Za-z0-9]/.test(prev)) continue;
    const dot = m[0].endsWith('.');
    toks.push({ w: dot ? m[0].slice(0, -1) : m[0], dot, start: m.index, end: m.index + m[0].length });
  }
  for (let k = 0; k + 1 < toks.length; k++) {
    const a = toks[k];
    const b = toks[k + 1];
    if (!/^\s+$/.test(s.slice(a.end, b.start)) || inQuotes(a.start) || inQuotes(b.start)) continue;
    const aw = a.dot ? '' : a.w; // слово с точкой в конце — не имя («ул. Мира»), кроме инициала
    let end = -1;
    if (firstNameWord(aw) && b.dot && /^[А-ЯЁ]$/.test(b.w)) end = b.end;                        // Анна С.
    else if (firstNameWord(aw) && surnameWord(b.w)) end = b.dot ? b.end - 1 : b.end;          // Анне Смирновой
    else if (surnameWord(aw) && firstNameWord(b.w)) end = b.dot ? b.end - 1 : b.end;          // Смирнов Андрей
    if (end < 0) continue;
    out.push({ start: a.start, end });
    k++;
  }
  return out;
}

// ---------------------------------------------------------------------
// Индивидуальный предприниматель — человек (раздел 5.3): после «ИП» до трёх слов с заглавной и инициалы — имя;
// слово о товаре («Цветы», «Ремонт», «Пекарня» — есть в словаре категорий) имя заканчивает и остаётся.
// Пометка в скобках остаётся, только если она про товар или услугу: «ИП Анна (уроки)» → «ИП (уроки)».
// ---------------------------------------------------------------------

const IP_TOKEN_RE = new RegExp(`([${UP}][${LO}]+(?:-[${UP}][${LO}]+)?|[${UP}]{2,}(?:-[${UP}]{2,})?|[${UP}]\\.\\s?[${UP}]\\.?|[${UP}]\\.?)(?![${L}0-9])\\s*`, 'y');

/** Слово о товаре или услуге: по нему есть категория и оно не похоже на фамилию. */
function productWord(w) {
  if (!/\s/.test(w.trim()) && SUR_END_RE.test(w.trim())) return false;
  const c = categoryByText(w);
  return c.confidence > 0 && c.id !== 'transfers';
}

function ipNameSpans(s, re) {
  const out = [];
  re.lastIndex = 0;
  for (const m of s.matchAll(re)) {
    const start = m.index + m[0].length;
    let pos = start;
    let end = -1;
    let words = 0;
    let inits = 0;
    for (;;) {
      IP_TOKEN_RE.lastIndex = pos;
      const t = IP_TOKEN_RE.exec(s);
      if (!t) break;
      const w = t[1];
      const ini = /^[А-ЯЁ]\.\s?[А-ЯЁ]\.?$/.test(w) ? 2 : /^[А-ЯЁ]\.?$/.test(w) ? 1 : 0;
      if (ini) { inits += ini; if (inits > 2) break; } else if (words >= 3 || NOT_A_NAME.test(w) || productWord(w)) break; else words++;
      end = pos + w.length;
      pos = IP_TOKEN_RE.lastIndex;
    }
    if (end <= start || !words) continue;
    const br = s.slice(end).match(/^\s*\(([^()]{1,40})\)/);
    if (br && !productWord(br[1])) end += br[0].length;
    out.push({ start, end });
  }
  return out;
}

const LAZY_SRC = Object.freeze({
  /** Организация с названием: «ООО «Студия Вектор»», АО "Связь", ООО Ромашка. */
  ORG_RE: [`${NB}${ORG_FORMS}\\s*(?:[«"“]([^»"”]{1,80})[»"”]|((?:[А-ЯЁA-Z0-9][^\\s,;.()]*)(?:\\s+[А-ЯЁA-Z0-9][^\\s,;.()]*){0,2}))`, 'g'],
  // Индивидуальный предприниматель — это человек: имя после «ИП» удаляем, «ИП» и слова о товаре оставляем (ipNameSpans)
  IP_START_RE: [`${NB}(?:ИП|Индивидуальн\\S*\\s+предпринимател\\S*)\\s+`, 'g'],
  NAME_CONTEXT_RE: [`${NB}(${CONTEXT_WORDS}|ФИО)\\s*[:\\-–]?\\s*`
    + `((?:[${UP}][${LO}]+(?:-[${UP}][${LO}]+)?|${W_C}|[${UP}]\\.)(?:\\s*(?:[${UP}][${LO}]+|${W_C}|[${UP}]\\.)){0,3})`, 'g'],
  // Служебные слова переводов: после них в описании остаётся только получатель или отправитель
  // слова — целиком (SERVICE_WORDS, FILLER_WORDS): фамилия «Быстрова» или «Карташова» в хвосте перевода не теряется
  TRANSFER_WORDS_RE: [`(?<![А-Яа-яЁёA-Za-z])(?:${[...SERVICE_WORDS, ...FILLER_WORDS].join('|')})(?![А-Яа-яЁёA-Za-z])`, 'gi'],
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
  TRANSFER_KW_RE: [String.raw`(?<![А-Яа-яЁёA-Za-z])(?:перевод\S*|сбп|по номеру телефона|с карты на карту|p2p|c2c|card2card)(?![А-Яа-яЁёA-Za-z])`, 'i'],
  NOISE6_RE: [String.raw`(?<!\d)\d{6,}(?!\d)`, 'g'],
  // Подпись, оставшаяся без значения («тел.:», «получатель», «ИНН»), в конце строки — одна за проход (см. cleanTail).
  // Слева — граница слова: «Кот» не превращается в «К». Вложенное повторение подписей здесь не используется:
  // на строке из десятков подписей подряд оно разбиралось экспоненциально долго
  LABEL_TAIL_RE: [String.raw`[,;:.\s\-–]*(?<![А-Яа-яЁёA-Za-z0-9])(?:тел(?:ефон)?\.?|моб\.?|e-?mail|эл\.\s?почта|почта|ИНН|СНИЛС|паспорт[а-яё]*|серия|номер|№|получател[а-яё]*|отправител[а-яё]*|кому|от|для|ФИО|владел[а-яё]*|абонент[а-яё]*|адрес[а-яё]*|дата рождения|по номеру|на имя|карт[аеуы]?|(?<!лицев[а-яё]*\s)сч[её]т[ау]?)\s*[:№]?\s*$`, 'i'],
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
export function createRedactor() {
  const {
    IP_START_RE, NAME_CONTEXT_RE, NAME_PATTERNS, TRANSFER_WORDS_RE, CARD_FULL_RE, CARD_MASKED_RE, CARD_SHORT_RE, ACCOUNT_RE,
    SNILS_RE, INN12_RE, PASSPORT_BARE_RE, PHONE_RE, PHONE_MASKED_RE, PHONE_9_RE, BIRTH_YEAR_RE, POSTCODE_CITY_RE,
    CATCH_ALL_RE, TRANSFER_KW_RE, NOISE6_RE, LABEL_TAIL_RE,
  } = rx();
  const counts = Object.fromEntries(PII_TYPES.map((t) => [t, 0]));
  // firstInitial — первая буква имени владельца из шапки с инициалами («Иванова-Петрова М.С.» → «м»)
  const id = { surnames: [], firsts: [], patronymics: [], latin: [], firstInitial: null };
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
    const lat = id.latin.map(escapeRe);
    if (lat.length) parts.push(`(?:${lat.join('|')})(?:\\s+(?:${lat.join('|')}))*`);
    identityRe = parts.length ? new RegExp(`(?<![а-яёa-z0-9])(?:${parts.join('|')})(?![а-яёa-z0-9])`, 'gi') : null;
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
      });
      for (const w of cyr) for (const part of w.split('-')) for (const f of latinForms(part)) pushUnique(id.latin, f);
    }
    // латинская шапка («MARIIA IVANOVA-PETROVA»): основы кириллицей (обратная транслитерация) и оба латинских написания
    for (const w of lat) {
      for (const part of w.split('-')) {
        pushUnique(id.latin, part.toLowerCase());
        if (cyr.length) continue;
        const vars = latinToCyrillic(part);
        if (!vars.length) continue;
        const first = vars.find((v) => isFirstName(v));
        const pat = first ? null : vars.find((v) => isPatronymic(v));
        const pick = first || pat || vars[0];
        if (first) pushUnique(id.firsts, stemOf(first));
        else if (pat) pushUnique(id.patronymics, stemOf(pat, 'patronymic'));
        else pushUnique(id.surnames, stemOf(pick));
        for (const f of latinForms(pick)) pushUnique(id.latin, f);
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

  /**
   * Место ФИО владельца, найденное по фамилии, захватывает соседние имя из словаря и отчество (до двух слов
   * с каждой стороны, вне кавычек): при шапке «Иванова-Петрова М.С.» описание «Мария Иванова абонемент»
   * даёт «абонемент», а не «Мария абонемент». Соседнее имя, которое не совпадает с именем владельца
   * (или с его первым инициалом), — другой человек с той же фамилией: место person_name, а перевод ему —
   * перевод физлицу, а не «между своими счетами».
   */
  function extendOwnerSpans(raw, spans) {
    if (!spans.some((s) => s.type === 'fio')) return;
    const quotes = quoteRanges(raw);
    const inQuotes = (i) => quotes.some(([a, b]) => i > a && i < b);
    const free = (a, b) => !spans.some((x) => a < x.end && b > x.start);
    const given = (w) => isFirstName(w) || isPatronymic(w);
    // фамилия — только рядом с именем или отчеством: «ИП Гаврилова Юлия Глебовна» при отчестве владельца «Глебовна»
    // удаляется целиком, а у одной фамилии владельца соседнее слово с «фамильным» окончанием не захватывается
    const nameish = (w, anchored) => NAME_CASE_RE.test(w) && !NOT_A_NAME.test(w) && (given(w) || (anchored && surnameWord(w)));
    for (const s of spans) {
      if (s.type !== 'fio') continue;
      let other = false;
      let anchored = raw.slice(s.start, s.end).split(/\s+/).some((w) => given(w.replace(/[.,;:]+$/, '')));
      const take = (w) => {
        if (isFirstName(w) && !isPatronymic(w) && !ownerFirstName(w)) other = true;
        if (given(w)) anchored = true;
      };
      for (let k = 0; k < 2; k++) {
        const m = raw.slice(s.end).match(NEXT_WORD_RE);
        if (!m || !nameish(m[2], anchored)) break;
        const a = s.end + m[1].length;
        const b = a + m[2].length;
        if (inQuotes(a) || !free(a, b)) break;
        take(m[2]);
        s.end = b;
      }
      for (let k = 0; k < 2; k++) {
        const m = raw.slice(0, s.start).match(PREV_WORD_RE);
        if (!m || !nameish(m[2], anchored)) break;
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

  /** Места из готового списка [{ start, end }]; пересечения с уже найденным пропускаются (раньше найденное главнее). */
  function addSpans(spans, list, type) {
    for (const { start, end } of list) {
      if (end <= start || spans.some((s) => start < s.end && end > s.start)) continue;
      spans.push({ start, end, type, repl: ' ' });
    }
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
   */
  function redact(input, opts) {
    const o = opts || {};
    const mode = o.mode || 'description';
    const header = mode === 'header';
    const raw = capText(cleanText(input).replace(DIGIT_DASH_RE, '$1-'), MAX_REDACT_CHARS);
    const spans = [];
    const mask = (v) => ` ${maskLast4(v) || ''} `;
    const al = raw.match(ADDRESS_LABEL_RE);
    if (al && header) spans.push({ start: al.index, end: raw.length, type: 'address', repl: ' ' });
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
    // «Оплата П.И. КУЗНЕЦОВ»: «Оплата П.И.» — не «Фамилия И.О.» (слово операции), имя — «П.И. КУЗНЕЦОВ».
    // «Иванов И.И. Петров»: обе формы пересекаются, второе слово тоже похоже на фамилию — удаляем объединение;
    // «Сорокин А.В. Шиномонтаж»: «Шиномонтаж» не похоже на фамилию — остаётся
    // «Иванов И.», «П. Кузнецов» (одна буква имени) — только слово с окончанием фамилии: «Магазин С.» и «Кафе Т.» остаются
    NAME_PATTERNS.forEach((re, k) => {
      const kind = NAME_KIND[k];
      if (kind === 'surInit') collect(raw, re, 'person_name', spans, { test: (v) => !NOT_A_NAME.test(v.split(/\s+/)[0]) });
      else if (kind === 'initSur') collect(raw, re, 'person_name', spans, { merge: (v) => SUR_END_RE.test(v.split(/\s+/).pop()) });
      else if (kind === 'surInit1' || kind === 'initSur1') collect(raw, re, 'person_name', spans, { test: (v) => weakNameOk(kind, v) });
      else collect(raw, re, 'person_name', spans);
    });
    // «Анне Смирновой», «Смирнов Андрей», «Анна С.» — имя из словаря рядом с фамилией или инициалом (вне кавычек)
    addSpans(spans, namePairSpans(raw), 'person_name');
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
    text = cleanText(text.replace(/\(\s*\)|«\s*»|„\s*“/g, ' ').replace(/(^|[\s(])"\s*"(?=$|[\s),.;:])/g, '$1 ').replace(/\s+([,.;:])/g, '$1'));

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
        if (ini && !id.firstInitial && !id.firsts.length) id.firstInitial = foldText(ini[1]);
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
    if (!s) return null;
    if (/@/.test(s) || hits(EMAIL_OBF_RE, s)) return 'email';
    if (/⟦|⟧/.test(s)) return 'account';
    if (/\d{6,}/.test(s.replace(/••\d{4}/g, ' ').replace(LEAK_SAFE_DIGITS_RE, '$1 ').replace(DIGIT_DASH_RE, '$1-').replace(/(\d)[\s\-–]+(?=\d)/g, '$1'))) return 'account';
    if (identityRe && hits(identityRe, s)) return 'fio';
    for (let k = 0; k < NAME_PATTERNS.length; k++) {
      const re = NAME_PATTERNS[k];
      const kind = NAME_KIND[k];
      if (kind === 'surInit1' || kind === 'initSur1') {
        for (const m of s.matchAll(re)) if (weakNameOk(kind, m[0])) return 'person_name';
        continue;
      }
      if (hits(re, s)) return 'person_name';
    }
    if (namePairSpans(s).length || ipNameSpans(s, IP_START_RE).length) return 'person_name'; // «Имя Фамилия» вне кавычек, имя после «ИП»
    for (const re of [PHONE_RE, PHONE_9_RE, PHONE_MASKED_RE]) if (hits(re, s)) return 'phone';
    if (hits(ADDRESS_SHORT_RE, s) || /(?:^|[^А-Яа-яЁё])адрес|(?:^|[^А-Яа-яЁё])кв\.?\s*\d/i.test(s)) return 'address';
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
