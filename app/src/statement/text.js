// =====================================================================
// Импорт выписок: нормализация текста, суммы, даты, хеш.
// Без DOM и сети; работает в браузере, Android WebView и Node 18.
// =====================================================================

const SPACE_RE = /[\u00a0\u2000-\u200a\u202f\u205f\u3000\t\r\n\f\v]/g;
// мягкий перенос, символы нулевой ширины, управляющие символы и символы направления текста
const INVISIBLE_RE = /[\u0000-\u0008\u000E-\u001F\u007F-\u009F\u00ad\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g;

/** Unicode NFC, пробелы всех видов → обычный, невидимые и управляющие символы удалены, пробелы схлопнуты, края обрезаны. */
export function cleanText(s) {
  const t = String(s ?? '');
  return (typeof t.normalize === 'function' ? t.normalize('NFC') : t).replace(INVISIBLE_RE, '').replace(SPACE_RE, ' ').replace(/ {2,}/g, ' ').trim();
}

/** Для сопоставления: cleanText + строчные + ё → е + единые кавычки и тире. */
export function foldText(s) {
  return cleanText(s).toLowerCase().replace(/ё/g, 'е').replace(/[«»„“”"]/g, '"').replace(/[‐‑‒–—―−]/g, '-');
}

/** Только цифры строки. */
export function digitsOf(s) {
  return String(s ?? '').replace(/\D+/g, '');
}

/** Строка не длиннее n знаков: обрезка по последнему пробелу, недорезанное слово отбрасывается. */
export function capText(s, n) {
  const t = String(s ?? '');
  if (t.length <= n) return t;
  const cut = t.lastIndexOf(' ', n);
  return t.slice(0, cut > n * 0.8 ? cut : n);
}

// ---------------------------------------------------------------------
// Разметка HTML в описаниях (выгрузки, собранные из веб-страниц). Разбор линейный: без вложенных
// повторений, поэтому длинная строка из «<» или незакрытых тегов не замедляет импорт.
// ---------------------------------------------------------------------

const TAG_RE = /<(\/?)([A-Za-z][A-Za-z0-9-]{0,30})(?:[\s/][^<>]{0,500})?>/y;
const ENTITY_RE = /&(?:#(\d{1,7})|#[xX]([0-9A-Fa-f]{1,6})|([A-Za-z]{2,8}));/g;
const CLOSE_SCRIPT_RE = /<\/script[^>]{0,40}>/gi;
const CLOSE_STYLE_RE = /<\/style[^>]{0,40}>/gi;
const NAMED_ENTITIES = Object.freeze({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', laquo: '«', raquo: '»', ndash: '–', mdash: '—', hellip: '…', numero: '№', shy: '', bull: '•', middot: '·' });

function decodeEntity(m, dec, hex, name) {
  if (name) { const v = NAMED_ENTITIES[name.toLowerCase()]; return v != null ? v : m; }
  const code = dec ? Number(dec) : parseInt(hex, 16);
  if (!(code > 31 && code <= 0x10ffff) || (code >= 0xd800 && code <= 0xdfff) || (code >= 0x7f && code <= 0x9f)) return ' ';
  return String.fromCodePoint(code);
}

/** Теги → пробел; содержимое <script> и <style> и комментарии удаляются. */
function stripTags(t) {
  let out = '';
  let i = 0;
  while (i < t.length) {
    const lt = t.indexOf('<', i);
    if (lt < 0) { out += t.slice(i); break; }
    out += t.slice(i, lt);
    if (t.startsWith('<!--', lt)) {
      const end = t.indexOf('-->', lt + 4);
      i = end < 0 ? t.length : end + 3;
      out += ' ';
      continue;
    }
    TAG_RE.lastIndex = lt;
    const m = TAG_RE.exec(t);
    if (!m) { out += '<'; i = lt + 1; continue; }
    i = lt + m[0].length;
    const name = m[2].toLowerCase();
    if (!m[1] && (name === 'script' || name === 'style')) {
      // содержимое скрипта и стиля — до закрывающего тега (или до конца строки, если его нет)
      const close = name === 'script' ? CLOSE_SCRIPT_RE : CLOSE_STYLE_RE;
      close.lastIndex = i;
      const c = close.exec(t);
      i = c ? c.index + c[0].length : t.length;
    }
    out += ' ';
  }
  return out;
}

/**
 * Текст без разметки: содержимое <script> и <style> и комментарии удаляются, теги заменяются пробелом,
 * сущности (&amp;, &quot;, &#171;) — символами. Строка без «<» и «&» возвращается как есть.
 * Защита интерфейса от разметки не на этом шаге — строки вставляются только через textContent;
 * здесь разметка убирается, чтобы по описанию работали категории и маскирование.
 */
export function stripMarkup(s) {
  let t = String(s ?? '');
  if (t.indexOf('<') >= 0) t = stripTags(t);
  if (t.indexOf('&') >= 0) {
    t = t.replace(ENTITY_RE, decodeEntity);
    // экранированная разметка («&lt;b&gt;») после расшифровки — тоже разметка
    if (t.indexOf('<') >= 0) t = stripTags(t);
  }
  return t;
}

// ---------------------------------------------------------------------
// Суммы
// ---------------------------------------------------------------------

const CUR_SUFFIX_RE = /\s*(₽|руб\.?|рублей|рубля|рубль|р\.|rub|rur|usd|eur|cny|kzt|byn|gbp|chf|try|aed|amd|gel|uzs|\$|€|£|¥)\s*$/i;
const CUR_PREFIX_RE = /^\s*(₽|rub|usd|eur|cny|\$|€|£|¥)\s*/i;
const MINUS_CHARS = '-−–—‒﹣－';
const RUB_CODES = new Set(['₽', 'руб', 'руб.', 'рублей', 'рубля', 'рубль', 'р.', 'rub', 'rur']);

function currencyCode(token) {
  const t = token.toLowerCase();
  if (RUB_CODES.has(t)) return 'RUB';
  if (t === '$') return 'USD';
  if (t === '€') return 'EUR';
  if (t === '£') return 'GBP';
  if (t === '¥') return 'CNY';
  return t.toUpperCase();
}

function numberPart(s) {
  // «1 250,00», «1250.5», «1,250.00», «1.250,00», «1'250», «0,99», «1250»
  let m;
  if ((m = s.match(/^(\d{1,3}(?:[ '’]\d{3})+)(?:[.,](\d{1,2}))?$/))) return Number(`${m[1].replace(/[ '’]/g, '')}.${m[2] || '0'}`);
  if ((m = s.match(/^(\d{1,12})(?:[.,](\d{1,2}))?$/))) return Number(`${m[1]}.${m[2] || '0'}`);
  if ((m = s.match(/^(\d{1,3}(?:,\d{3})+)(?:\.(\d{1,2}))?$/))) return Number(`${m[1].replace(/,/g, '')}.${m[2] || '0'}`);
  if ((m = s.match(/^(\d{1,3}(?:\.\d{3})+)(?:,(\d{1,2}))?$/))) return Number(`${m[1].replace(/\./g, '')}.${m[2] || '0'}`);
  return null;
}

/**
 * Строка суммы → { value (≥ 0, рубли с копейками), sign: −1 | 0 | 1 (явный знак), currency: 'RUB' | код | null } или null.
 * Понимает пробелы, неразрывные и узкие пробелы, запятую и точку, «-», «−», «–», «+», скобки, «₽», «RUB», «руб.».
 */
export function parseAmount(raw) {
  let s = cleanText(raw);
  if (!s || s.length > 40) return null;
  let currency = null;
  let sign = 0;
  let m = s.match(CUR_SUFFIX_RE);
  if (m) { currency = currencyCode(m[1]); s = s.slice(0, m.index).trim(); }
  m = s.match(CUR_PREFIX_RE);
  if (m) { currency = currency || currencyCode(m[1]); s = s.slice(m[0].length).trim(); }
  if (/^\(.*\)$/.test(s)) { sign = -1; s = s.slice(1, -1).trim(); }
  if (s[0] === '+') { sign = 1; s = s.slice(1).trim(); } else if (MINUS_CHARS.includes(s[0])) { sign = -1; s = s.slice(1).trim(); } else if (s.length > 1 && MINUS_CHARS.includes(s[s.length - 1])) { sign = -1; s = s.slice(0, -1).trim(); }
  m = s.match(CUR_SUFFIX_RE);
  if (m && !currency) { currency = currencyCode(m[1]); s = s.slice(0, m.index).trim(); }
  m = s.match(CUR_PREFIX_RE);
  if (m && !currency) { currency = currencyCode(m[1]); s = s.slice(m[0].length).trim(); }
  if (!/^\d[\d '’.,]*$/.test(s)) return null;
  const v = numberPart(s);
  // до триллиона рублей: в копейках это точное целое (меньше 2^53); больше — почти наверняка номер, а не сумма
  if (v == null || !Number.isFinite(v) || v >= 1e12) return null;
  return { value: Math.round(v * 100) / 100, sign, currency };
}

/** Число со знаком из parseAmount: явный минус → отрицательное, иначе положительное. */
export function signedValue(a) {
  return a ? (a.sign < 0 ? -a.value : a.value) : null;
}

/** Рубли → копейки (целое). */
export function toKop(rub) {
  return Math.round(Number(rub) * 100);
}

/** Копейки → рубли (число с двумя знаками). */
export function fromKop(kop) {
  return Math.round(kop) / 100;
}

// ---------------------------------------------------------------------
// Отложенные шаблоны. Шаблоны с lookbehind ((?<!…)) создаются через new RegExp при первом обращении,
// а не литералами: литерал с синтаксисом, которого движок не знает, ломает разбор всего встроенного
// скрипта приложения, а отложенный шаблон — только импорт выписки (pii-redaction-spec.md, раздел 5.1).
// ---------------------------------------------------------------------

/** Шаблон, который компилируется при первом вызове и дальше переиспользуется. */
export function lazyRe(source, flags) {
  let re = null;
  return () => re || (re = new RegExp(source, flags));
}

/** Понимает ли движок lookbehind (Chromium 62+, Safari 16.4+, Node 10+). Без него импорт вернёт not_supported. */
export function supportsLookbehind() {
  try {
    return new RegExp('(?<!a)b').test('cb') && !new RegExp('(?<!a)b').test('ab');
  } catch (_) {
    return false;
  }
}

// Суммы внутри произвольного текста (метки итогов: «Поступления: 45 000,00 ₽»)
const AMOUNT_IN_TEXT_SRC = String.raw`(?<![\d.,])[+\-−–]?\s?(?:\d{1,3}(?:[ \u00a0\u202f\u2009]\d{3})+(?:[.,]\d{1,2})?|\d{1,12}[.,]\d{2})(?![\d.,]*\d)`;

/** Все суммы в тексте — совпадения RegExp (m.index, m[0]) по порядку. */
export function amountMatches(text) {
  return [...String(text ?? '').matchAll(new RegExp(AMOUNT_IN_TEXT_SRC, 'g'))];
}

/** Первая сумма в тексте после позиции from → { value, sign, index, end } или null. */
export function amountInText(text, from = 0) {
  const s = String(text ?? '');
  const re = new RegExp(AMOUNT_IN_TEXT_SRC, 'g');
  re.lastIndex = from;
  const m = re.exec(s);
  if (!m) return null;
  const a = parseAmount(m[0]);
  return a ? { ...a, index: m.index, end: m.index + m[0].length } : null;
}

// ---------------------------------------------------------------------
// Даты
// ---------------------------------------------------------------------

const MONTHS = Object.freeze([
  ['январ', 1], ['янв', 1], ['феврал', 2], ['фев', 2], ['март', 3], ['мар', 3], ['апрел', 4], ['апр', 4],
  ['мая', 5], ['май', 5], ['июн', 6], ['июл', 7], ['август', 8], ['авг', 8], ['сентябр', 9], ['сент', 9], ['сен', 9],
  ['октябр', 10], ['окт', 10], ['ноябр', 11], ['нояб', 11], ['ноя', 11], ['декабр', 12], ['дек', 12],
]);
const MONTH_WORD = '(январ[ья]|феврал[ья]|марта?|апрел[ья]|ма[йя]|июн[ья]|июл[ья]|августа?|сентябр[ья]|октябр[ья]|ноябр[ья]|декабр[ья]|янв|фев|мар|апр|июн|июл|авг|сент|сен|окт|нояб|ноя|дек)';
const TIME_PART = '(?:\\s*,?\\s*(?:в\\s*)?(\\d{1,2}):(\\d{2})(?::(\\d{2}))?)?';

/** Шаблоны дат: 11.10.2026, 11.10.26, 11/10/2026, 2026-10-11, «11 октября 2026» (со временем и без). */
const DATE_PATTERNS = Object.freeze([
  { kind: 'dmy', re: lazyRe(`(?<![\\d.])(\\d{1,2})([./])(\\d{1,2})\\2(\\d{4}|\\d{2})(?![\\d])(?:\\s*г\\.)?${TIME_PART}`, 'gi') },
  { kind: 'iso', re: lazyRe(String.raw`(?<!\d)(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?)?(?!\d)`, 'g') },
  { kind: 'text', re: lazyRe(`(?<!\\d)(\\d{1,2})\\s+${MONTH_WORD}\\.?\\s+(\\d{4})(?:\\s*(?:г\\.|года|г(?![а-яё])))?${TIME_PART}`, 'gi') },
]);

export function pad2(n) {
  return String(n).padStart(2, '0');
}

export function daysInMonth(y, m) {
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

function monthByWord(w) {
  const f = w.toLowerCase();
  for (const [stem, n] of MONTHS) if (f.startsWith(stem)) return n;
  return 0;
}

function makeDate(y, m, d) {
  if (y < 100) y += y < 70 ? 2000 : 1900;
  if (!(m >= 1 && m <= 12) || !(d >= 1 && d <= daysInMonth(y, m)) || y < 1990 || y > 2100) return null;
  return `${y}-${pad2(m)}-${pad2(d)}`;
}

function timeOf(h, mi) {
  if (h == null || mi == null) return null;
  const hh = Number(h);
  const mm = Number(mi);
  return hh < 24 && mm < 60 ? `${pad2(hh)}:${pad2(mm)}` : null;
}

/** Все даты в тексте: [{ iso, time, index, end }] по порядку. */
export function findDates(text) {
  const s = String(text ?? '').replace(/[\u00a0\u202f\u2009]/g, ' ');
  const out = [];
  for (const { kind, re: get } of DATE_PATTERNS) {
    const re = get();
    re.lastIndex = 0;
    for (const m of s.matchAll(re)) {
      let iso = null;
      let time = null;
      if (kind === 'dmy') { iso = makeDate(Number(m[4]), Number(m[3]), Number(m[1])); time = timeOf(m[5], m[6]); }
      if (kind === 'iso') { iso = makeDate(Number(m[1]), Number(m[2]), Number(m[3])); time = timeOf(m[4], m[5]); }
      if (kind === 'text') { iso = makeDate(Number(m[3]), monthByWord(m[2]), Number(m[1])); time = timeOf(m[4], m[5]); }
      if (iso) out.push({ iso, time, index: m.index, end: m.index + m[0].length });
    }
  }
  out.sort((a, b) => a.index - b.index || b.end - a.end);
  const res = [];
  for (const d of out) if (!res.length || d.index >= res[res.length - 1].end) res.push(d);
  return res;
}

const WEEKDAY_RE = /^(понедельник|вторник|среда|четверг|пятница|суббота|воскресенье|пн|вт|ср|чт|пт|сб|вс|сегодня|вчера)\.?$/i;

/**
 * Ячейка целиком — дата (с временем, днём недели, «г.»)? → { iso, time } или null.
 * «11.10.2026 14:35», «11 октября 2026, воскресенье», «2026-10-11T14:35:00».
 */
export function parseDateCell(text) {
  const s = cleanText(text);
  if (!s || s.length > 48) return null;
  const ds = findDates(s);
  if (!ds.length || ds[0].index !== 0) return null;
  const rest = s.slice(ds[0].end).replace(/^[\s,.;]+/, '').trim();
  if (rest && !rest.split(/[\s,]+/).every((w) => WEEKDAY_RE.test(w) || /^\d{1,2}:\d{2}(:\d{2})?$/.test(w) || /^(мск|msk|utc)$/i.test(w))) return null;
  const t = ds[0].time || (rest.match(/(\d{1,2}):(\d{2})/) ? timeOf(...rest.match(/(\d{1,2}):(\d{2})/).slice(1)) : null);
  return { iso: ds[0].iso, time: t };
}

/** Ячейка — только время «14:35» / «14:35:12» → 'HH:MM' или null. */
export function parseTimeCell(text) {
  const m = cleanText(text).match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
  return m ? timeOf(m[1], m[2]) : null;
}

/** 'YYYY-MM-DD' + n дней. */
export function addDays(iso, n) {
  const [y, m, d] = iso.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return `${t.getUTCFullYear()}-${pad2(t.getUTCMonth() + 1)}-${pad2(t.getUTCDate())}`;
}

/** Разница в днях b − a. */
export function dayDiff(a, b) {
  const pa = a.split('-').map(Number);
  const pb = b.split('-').map(Number);
  return Math.round((Date.UTC(pb[0], pb[1] - 1, pb[2]) - Date.UTC(pa[0], pa[1] - 1, pa[2])) / 86400000);
}

// ---------------------------------------------------------------------
// Хеш (FNV-1a, 32 бита) — для устойчивых id без персональных данных
// ---------------------------------------------------------------------

export function hash32(str) {
  let h = 0x811c9dc5;
  const s = String(str);
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(36).padStart(7, '0');
}

/** Тот же хеш буквами a–z (7 букв): идентификаторы без цифр — в результате не бывает длинных чисел. */
export function hashLetters(str) {
  let h = parseInt(hash32(str), 36);
  let out = '';
  for (let i = 0; i < 7; i++) {
    out += String.fromCharCode(97 + (h % 26));
    h = Math.floor(h / 26);
  }
  return out;
}
