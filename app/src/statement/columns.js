// =====================================================================
// Импорт выписок: шапка таблицы операций и колонки.
// Шапка — строка (или две) со словами «дата», «описание», «сумма», «приход/расход», «остаток»…
// Колонка получает роль; фрагменты строк данных раскладываются по зонам колонок с учётом вида
// (дата, время, сумма, текст): сумма в зоне описания остаётся текстом, текст в зоне суммы — уходит в описание.
// =====================================================================

import { foldText, cleanText, parseAmount, parseDateCell, parseTimeCell } from './text.js';

export const AMOUNT_ROLES = Object.freeze(['amount', 'income', 'expense', 'balance', 'amountOp', 'fee']);
export const DATE_ROLES = Object.freeze(['date', 'postDate', 'time']);
export const TEXT_ROLES = Object.freeze(['description', 'message', 'category', 'card', 'currency', 'status', 'docNo', 'mcc', 'num']);

const isAmountRole = (r) => AMOUNT_ROLES.includes(r);
const isDateRole = (r) => DATE_ROLES.includes(r);
const isTextRole = (r) => TEXT_ROLES.includes(r);

/** Текст заголовка колонки → роль или null. */
export function headerRole(text) {
  const t = foldText(text).replace(/[.:]+$/, '');
  if (!t || t.length > 60 || /\d{3,}/.test(t)) return null;
  if (/^(№|n|#|no)\.?\s*(п\/п|пп)?$/.test(t)) return 'num';
  if (/остат|баланс|сальдо|balance/.test(t)) return 'balance';
  // «Дата списания», «Дата зачисления» — это даты, а не колонки денег: дату проверяем раньше прихода и расхода
  const isDate = /(^|[^а-яё])дата([^а-яё]|$)|^date\b|\bdate$/.test(t) && !/сумм|amount/.test(t);
  if (isDate) {
    if (/списани|проведени|обработк|исполнени|отражени|расчет|платеж|по сч|зачислени|поступлени|posting|processing|value/.test(t)) return 'postDate';
    return 'date';
  }
  if (/(^|[\s(/])(приход|поступлени\S*|зачислени\S*|пополнени\S*|кредит|credit|income|deposits?)([\s,)/]|$)/.test(t) && !/кредитн/.test(t)) return 'income';
  if (/(^|[\s(/])(расход|списани\S*|дебет|debit|withdrawals?|expenses?)([\s,)/]|$)/.test(t)) return 'expense';
  if (/^(время|time)( операции)?$/.test(t)) return 'time';
  if (/\bmcc\b|(?:^|[^а-яёa-z0-9])мсс(?![а-яёa-z0-9])|код категории|код тсп/.test(t)) return 'mcc';
  if (/сумм|amount|итого/.test(t)) {
    if (/валют\S* (операции|транзакции)|в валюте опер|оригинал|original/.test(t)) return 'amountOp';
    return 'amount';
  }
  if (/комисси|^fee$/.test(t)) return 'fee';
  if (/категори|category/.test(t)) return 'category';
  if (/^(валюта|currency|вал\.?)( операции| счета)?$/.test(t)) return 'currency';
  if (/статус|status|состояние/.test(t)) return 'status';
  if (/номер карты|^карта$|^card|карта\/счет|^по карте$/.test(t)) return 'card';
  if (/описани|назначени|наименовани|содержани|детал|операци|контрагент|получател|плательщик|корреспондент|место|торгов|details|description|merchant|payee|комментари|примечани|сообщени|message|comment/.test(t)) return 'description';
  if (/номер|№|код авторизац|документ|reference|ref\b|rrn/.test(t)) return 'docNo';
  return null;
}

const isDataLike = (text) => parseAmount(text) != null || parseDateCell(text) != null || parseTimeCell(text) != null;

/** Оценка строки как шапки: { score, roles } или null. */
function scoreHeaderLine(line) {
  const cells = line.cells;
  if (!cells.length || cells.length > 16) return null;
  let known = 0;
  const roles = new Set();
  for (const c of cells) {
    if (isDataLike(c.text)) return null;
    const r = headerRole(c.text);
    if (r) { known++; roles.add(r); }
  }
  const hasDate = roles.has('date') || roles.has('postDate') || roles.has('time');
  const hasMoney = roles.has('amount') || roles.has('income') || roles.has('expense');
  if (!hasDate || !hasMoney || known < 2 || known / cells.length < 0.5) return null;
  return { score: roles.size + known / cells.length };
}

function overlap(a, b) {
  return Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0);
}

function headerLikeLine(line) {
  return line.cells.length > 0 && line.cells.every((c) => !isDataLike(c.text) && c.text.length <= 40 && !/[:;]$/.test(c.text));
}

// Сообщение отправителя (D-7): «Комментарий», «Сообщение», «Примечание» рядом с другой колонкой описания, «Назначение» —
// рядом с колонкой «Описание» или «Детали». Из него — только подсказка категории, в описание и контрагента оно не попадает.
// «Назначение платежа» рядом только с «Получателем» — основное описание операции и остаётся описанием
const MESSAGE_HEADER_RE = /комментари|сообщени|примечани|message|comment/;
const PURPOSE_HEADER_RE = /назначени/;
const MAIN_DESCRIPTION_RE = /описани|детал|операци|details|description/;

/** Ячейки шапки → колонки [{ role, x0, x1, text }] слева направо, повторы ролей разведены. */
export function columnsFromCells(cells) {
  const cols = cells.map((c) => ({ role: headerRole(c.text), x0: c.x0, x1: c.x1, text: cleanText(c.text) })).sort((a, b) => a.x0 - b.x0);
  let seenDate = false;
  for (const c of cols) {
    if (c.role === 'date') { if (seenDate) c.role = 'postDate'; seenDate = true; }
  }
  if (!seenDate) {
    const pd = cols.find((c) => c.role === 'postDate');
    if (pd) pd.role = 'date';
  }
  const amounts = cols.filter((c) => c.role === 'amount');
  if (amounts.length > 1) {
    const acc = amounts.find((c) => /сч[её]т|рубл|руб(?![а-яёa-z0-9])|₽|платеж|платёж|rub/i.test(c.text)) || amounts[amounts.length - 1];
    for (const c of amounts) if (c !== acc) c.role = 'amountOp';
  }
  if (!cols.some((c) => c.role === 'amount' || c.role === 'income' || c.role === 'expense')) {
    const op = cols.find((c) => c.role === 'amountOp');
    if (op) op.role = 'amount';
  }
  const descs = cols.filter((c) => c.role === 'description');
  const msgOf = (c) => MESSAGE_HEADER_RE.test(foldText(c.text)) || PURPOSE_HEADER_RE.test(foldText(c.text));
  const main = descs.filter((c) => !msgOf(c));
  if (main.length) {
    const withMain = main.some((c) => MAIN_DESCRIPTION_RE.test(foldText(c.text)));
    for (const c of descs) {
      const t = foldText(c.text);
      if (MESSAGE_HEADER_RE.test(t) || (PURPOSE_HEADER_RE.test(t) && withMain)) c.role = 'message';
    }
  }
  return cols.filter((c) => c.role);
}

/** Подпись набора колонок — чтобы узнать повтор шапки на следующих страницах. */
export function columnsSignature(cols) {
  return cols.map((c) => c.role).join('|');
}

/**
 * Поиск шапки таблицы в строках [from, to): лучшая по оценке строка + соседние строки многострочной шапки.
 * → { index, first, last, columns, signature } или null.
 */
export function findHeader(lines, from = 0, to = lines.length) {
  let best = null;
  for (let i = from; i < to; i++) {
    const s = scoreHeaderLine(lines[i]);
    if (s && (!best || s.score > best.score + 0.01)) best = { index: i, score: s.score };
  }
  if (!best) return null;
  const main = lines[best.index];
  const cells = main.cells.map((c) => ({ ...c }));
  let first = best.index;
  let last = best.index;
  const absorb = (line, above) => {
    for (const c of line.cells) {
      let target = null;
      let bestOv = 0;
      for (const h of cells) {
        const ov = overlap(h, c);
        if (ov > bestOv) { bestOv = ov; target = h; }
      }
      if (!target) {
        const cx = (c.x0 + c.x1) / 2;
        for (const h of cells) if (Math.abs((h.x0 + h.x1) / 2 - cx) < Math.max(h.x1 - h.x0, c.x1 - c.x0) * 0.6) target = h;
      }
      if (target) {
        target.text = above ? `${c.text} ${target.text}` : `${target.text} ${c.text}`;
        target.x0 = Math.min(target.x0, c.x0);
        target.x1 = Math.max(target.x1, c.x1);
      } else {
        cells.push({ ...c });
      }
    }
  };
  for (let k = best.index - 1; k >= Math.max(from, best.index - 2); k--) {
    if (lines[k].page !== main.page || main.y - lines[k].y > 1.8 * main.h * (best.index - k) || !headerLikeLine(lines[k])) break;
    absorb(lines[k], true);
    first = k;
  }
  for (let k = best.index + 1; k < Math.min(to, best.index + 3); k++) {
    if (lines[k].page !== main.page || lines[k].y - main.y > 1.8 * main.h * (k - best.index) || !headerLikeLine(lines[k])) break;
    absorb(lines[k], false);
    last = k;
  }
  const columns = columnsFromCells(cells);
  if (!columns.some((c) => isDateRole(c.role)) || !columns.some((c) => c.role === 'amount' || c.role === 'income' || c.role === 'expense')) return null;
  return { index: best.index, first, last, columns, signature: columnsSignature(columns) };
}

/** Похожа ли строка на повтор шапки с теми же ролями. */
export function isRepeatedHeader(line, signature) {
  if (!scoreHeaderLine(line)) return false;
  const cols = columnsFromCells(line.cells);
  const sig = columnsSignature(cols);
  return sig === signature || (signature && signature.startsWith(sig)) || (sig.split('|').length >= 2 && signature.includes(sig));
}

function zoneBounds(columns) {
  const cols = [...columns].sort((a, b) => a.x0 - b.x0);
  const bounds = [];
  for (let i = 0; i < cols.length; i++) {
    const left = i === 0 ? -Infinity : (cols[i - 1].x1 <= cols[i].x0 ? (cols[i - 1].x1 + cols[i].x0) / 2 : ((cols[i - 1].x0 + cols[i - 1].x1) / 2 + (cols[i].x0 + cols[i].x1) / 2) / 2);
    bounds.push(left);
  }
  return { cols, bounds };
}

function zoneOf(zones, x) {
  const { cols, bounds } = zones;
  let idx = 0;
  for (let i = 0; i < cols.length; i++) if (x >= bounds[i]) idx = i;
  return cols[idx];
}

function nearestTextColumn(zones, unit) {
  const cx = (unit.x0 + unit.x1) / 2;
  let best = null;
  let bestD = Infinity;
  for (const c of zones.cols) {
    if (c.role !== 'description' && c.role !== 'category') continue;
    const d = cx < c.x0 ? c.x0 - cx : cx > c.x1 ? cx - c.x1 : 0;
    if (d < bestD) { bestD = d; best = c; }
  }
  return best;
}

const CURRENCY_WORD = /^(₽|руб\.?|rub|rur|usd|eur|cny|kzt|byn|gbp|chf|try|aed|\$|€)$/i;
// похоже на деньги: копейки, группы разрядов или знак валюты («1 340,00», «−905,5», «2 000 ₽», «12.99 USD»)
const MONEY_LIKE = /[.,]\d{1,2}(?:\s*(?:₽|руб\.?|rub|rur|[a-z]{3}))?\)?$|\d{1,3}(?:[   ']\d{3})+|₽|руб|rub|rur|usd|eur|\$|€/i;

function unitKind(text) {
  const d = parseDateCell(text);
  if (d) return { kind: 'date', date: d };
  const t = parseTimeCell(text);
  if (t) return { kind: 'time', time: t };
  const a = parseAmount(text);
  if (a) return { kind: 'amount', amount: a };
  return { kind: 'text' };
}

/**
 * Строка данных → разложение по колонкам:
 * { dates: { date, postDate }, time, amounts: { role: [amount…] }, texts: { role: [text…] }, raw }.
 */
export function assignLine(line, columns) {
  const zones = zoneBounds(columns);
  const res = { dates: {}, time: null, amounts: {}, texts: {}, currencies: {} };
  const units = [];
  line.cells.forEach((cell, cellId) => {
    const k = unitKind(cell.text);
    if (k.kind !== 'text') { units.push({ ...cell, ...k, cellId }); return; }
    const inside = line.pieces.filter((p) => p.x0 >= cell.x0 - 0.01 && p.x1 <= cell.x1 + 0.01);
    if (inside.length <= 1) { units.push({ ...cell, kind: 'text', cellId }); return; }
    for (const p of inside) {
      const k2 = unitKind(p.text);
      // число внутри текстовой ячейки — сумма, только если записано как деньги (копейки, разряды, знак валюты):
      // «MCC 4121», «+7 (921) …», «№ 12» остаются текстом описания
      if (k2.kind === 'amount' && !MONEY_LIKE.test(p.text.trim())) { units.push({ ...p, kind: 'text', cellId }); continue; }
      units.push({ ...p, ...k2, cellId });
    }
  });
  const pushText = (role, text) => { (res.texts[role] = res.texts[role] || []).push(text); };
  // слова одной ячейки (PDF, где каждое слово или буква — отдельный фрагмент) остаются в колонке первого слова,
  // пока между ними не начинается другая колонка шапки
  const reach = 2 * (line.h || 8);
  let prev = null;
  const continues = (u) => prev && prev.cellId === u.cellId
    && !zones.cols.some((c) => c !== prev.col && c.x0 > prev.x1 - 0.5 && c.x0 <= u.x0 + reach);
  for (const u of units) {
    if (u.kind === 'text' && continues(u)) {
      pushText(prev.role, u.text);
      prev = { ...prev, x1: u.x1 };
      continue;
    }
    const cx = (u.x0 + u.x1) / 2;
    let col = zoneOf(zones, cx);
    // текст и номера внутри текста выровнены влево и переносятся вправо: шапка колонки часто уже самой колонки,
    // поэтому хвост длинного описания («… договору ГПХ № 1400000123») не должен уходить в соседнюю колонку
    // по центру фрагмента — решает его левый край, если он стоит в текстовой колонке
    if (u.kind === 'text' || (u.kind === 'amount' && col && isTextRole(col.role))) {
      const left = zoneOf(zones, u.x0 + 0.5);
      if (left && isTextRole(left.role)) col = left;
    }
    const role = col ? col.role : 'description';
    if (u.kind === 'date') {
      if (isDateRole(role) && role !== 'time') {
        if (!res.dates[role]) res.dates[role] = u.date;
        else if (role === 'date' && !res.dates.postDate) res.dates.postDate = u.date;
        continue;
      }
      if (role === 'time' && !res.dates.date) { res.dates.date = u.date; continue; }
      pushText(nearestTextColumn(zones, u)?.role || 'description', u.text);
      continue;
    }
    if (u.kind === 'time') {
      if (isDateRole(role)) { res.time = res.time || u.time; continue; }
      pushText(nearestTextColumn(zones, u)?.role || 'description', u.text);
      continue;
    }
    if (u.kind === 'amount') {
      if (isAmountRole(role)) { (res.amounts[role] = res.amounts[role] || []).push(u.amount); continue; }
      if (role === 'mcc' && /^\d{4}$/.test(u.text.trim())) { pushText('mcc', u.text.trim()); continue; }
      if (role === 'num' || role === 'docNo') continue;
      pushText(isTextRole(role) ? role : (nearestTextColumn(zones, u)?.role || 'description'), u.text);
      continue;
    }
    // текст
    if (isAmountRole(role) && CURRENCY_WORD.test(u.text.trim())) { res.currencies[role] = u.text.trim(); prev = null; continue; }
    const target = isAmountRole(role) || isDateRole(role) ? (nearestTextColumn(zones, u)?.role || 'description') : role;
    pushText(target, u.text);
    prev = { cellId: u.cellId, col, role: target, x1: u.x1 };
  }
  return res;
}

/** Есть ли в разложении сумма в колонках денег (кроме остатка). */
export function hasMoney(assigned) {
  return ['amount', 'income', 'expense'].some((r) => assigned.amounts[r] && assigned.amounts[r].length);
}
