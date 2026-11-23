// =====================================================================
// Импорт выписок: CSV и текстовые выгрузки.
// Кодировка: UTF-8 (с BOM и без), UTF-16 с BOM, Windows-1251. Разделитель: «;», табуляция, «,», «|».
// Кавычки — по RFC 4180 (двойные кавычки внутри поля, переводы строк внутри кавычек).
// =====================================================================

import { cleanText, foldText, parseAmount, parseDateCell, parseTimeCell } from './text.js';
import { headerRole, columnsFromCells } from './columns.js';
import { TOTAL_LINE_RE, DATED_TOTAL_RE, NO_OPS_RE } from './rows.js';

// Windows-1251, байты 0x80–0xBF; 0xC0–0xFF — «А»…«я» подряд
const CP1251_HIGH = 'ЂЃ‚ѓ„…†‡€‰Љ‹ЊЌЋЏђ‘’“”•–—\u0098™љ›њќћџ\u00a0ЎўЈ¤Ґ¦§Ё©Є«¬\u00ad®Ї°±Ііґµ¶·ё№є»јЅѕї';

function decodeCp1251(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i];
    if (b < 0x80) s += String.fromCharCode(b);
    else if (b < 0xc0) s += CP1251_HIGH[b - 0x80];
    else s += String.fromCharCode(0x0410 + (b - 0xc0));
  }
  return s;
}

function decodeUtf16(bytes, le) {
  let s = '';
  for (let i = 2; i + 1 < bytes.length; i += 2) s += String.fromCharCode(le ? bytes[i] | (bytes[i + 1] << 8) : (bytes[i] << 8) | bytes[i + 1]);
  return s;
}

/** Байты текстового файла → строка (кодировка определяется автоматически). */
export function decodeText(bytes) {
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return new TextDecoder('utf-8').decode(bytes.subarray(3));
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) return decodeUtf16(bytes, true);
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) return decodeUtf16(bytes, false);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch (_) {
    return decodeCp1251(bytes);
  }
}

/** Похоже ли на двоичный файл (нули, управляющие символы) — тогда это не CSV. */
export function looksBinary(bytes) {
  const n = Math.min(bytes.length, 4096);
  let bad = 0;
  for (let i = 0; i < n; i++) {
    const b = bytes[i];
    if (b === 0 || (b < 9) || (b > 13 && b < 32 && b !== 27)) bad++;
  }
  return n > 0 && bad / n > 0.02;
}

function parseWith(text, delim, maxRows) {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  let i = 0;
  const n = text.length;
  while (i < n) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') { field += '"'; i += 2; continue; }
        quoted = false; i++; continue;
      }
      field += ch; i++; continue;
    }
    if (ch === '"' && field.trim() === '') { quoted = true; field = ''; i++; continue; }
    if (ch === delim) { row.push(field); field = ''; i++; continue; }
    if (ch === '\n' || ch === '\r') {
      row.push(field); field = '';
      rows.push(row); row = [];
      if (ch === '\r' && text[i + 1] === '\n') i++;
      i++;
      if (maxRows && rows.length >= maxRows) return rows;
      continue;
    }
    field += ch; i++;
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  return rows;
}

/** Текст CSV → { delimiter, rows: string[][] } (пустые строки удалены, ячейки очищены). */
export function parseCsv(text) {
  const src = String(text ?? '').replace(/^\ufeff/, '');
  let best = { delim: ';', score: -1 };
  // разделитель — по первым 64 КБ: этого хватает на 60 строк, а огромный файл без переводов строк не читается четыре раза
  const head = src.length > 65536 ? src.slice(0, 65536) : src;
  for (const delim of [';', '\t', ',', '|']) {
    const sample = parseWith(head, delim, 60).filter((r) => r.some((c) => c.trim()));
    const counts = new Map();
    for (const r of sample) if (r.length >= 2) counts.set(r.length, (counts.get(r.length) || 0) + 1);
    let mode = 0;
    let freq = 0;
    for (const [k, v] of counts) if (v > freq || (v === freq && k > mode)) { mode = k; freq = v; }
    const score = freq * Math.min(mode, 12);
    if (score > best.score) best = { delim, score };
  }
  const rows = parseWith(src, best.delim, 0).map((r) => r.map((c) => cleanText(c))).filter((r) => r.some((c) => c));
  return { delimiter: best.delim, rows };
}

const FAILED_STATUS = /^(failed|declined|rejected|error|canceled|cancelled|отклонен\S*|отменен\S*|ошибка|не выполнен\S*|неуспешн\S*)$/i;

/**
 * Таблица CSV → { header, columns, rows, skipped, totals, metaLines, noOps } или null (шапки нет).
 * Формат строк — как у PDF-разбора (rows.js), чтобы дальше всё шло одним путём.
 * opts.maxRows — разбор останавливается, когда операций стало больше предела (импорт ответит too_large).
 */
export function csvToRows(table, opts) {
  const maxRows = (opts && opts.maxRows) || Infinity;
  const rows = table.rows;
  let hIdx = -1;
  let cols = null;
  for (let i = 0; i < Math.min(rows.length, 60); i++) {
    const r = rows[i];
    const roles = r.map((c) => headerRole(c));
    const known = roles.filter(Boolean).length;
    const hasDate = roles.some((x) => x === 'date' || x === 'postDate');
    const hasMoney = roles.some((x) => x === 'amount' || x === 'income' || x === 'expense' || x === 'amountOp');
    const dataLike = r.some((c) => c && (parseAmount(c) != null || parseDateCell(c) != null));
    if (known >= 2 && hasDate && hasMoney && !dataLike) {
      hIdx = i;
      cols = columnsFromCells(r.map((c, k) => ({ text: c, x0: k * 10, x1: k * 10 + 9 })));
      break;
    }
  }
  if (hIdx < 0) return null;
  const roleAt = new Map(cols.map((c) => [Math.round(c.x0 / 10), c.role]));
  const metaLines = rows.slice(0, hIdx).map((r, k) => ({ page: 1, y: k, h: 1, text: cleanText(r.join(' ')) }));
  const out = [];
  const totals = [];
  let skipped = 0;
  for (let i = hIdx + 1; i < rows.length; i++) {
    const r = rows[i];
    const text = cleanText(r.join(' '));
    const firstCell = foldText(r.find((c) => c) || '');
    const cells = {};
    r.forEach((c, k) => { const role = roleAt.get(k); if (role && c) (cells[role] = cells[role] || []).push(c); });
    const one = (role) => (cells[role] ? cells[role][0] : '');
    // «Итого» в первой ячейке или «05.10.2026;Итого за день;…» — строка итогов, не операция
    if ((TOTAL_LINE_RE.test(firstCell) && !parseDateCell(one('date'))) || DATED_TOTAL_RE.test(foldText(one('description')))) {
      const amounts = {};
      for (const role of ['amount', 'income', 'expense', 'balance']) if (cells[role]) amounts[role] = cells[role].map(parseAmount).filter(Boolean);
      totals.push({ line: { page: 1, y: i, h: 1, text }, a: { amounts, texts: {}, dates: {} } });
      continue;
    }
    if (NO_OPS_RE.test(foldText(text))) { metaLines.push({ page: 1, y: i, h: 1, text }); continue; }
    const d = parseDateCell(one('date')) || parseDateCell(one('postDate'));
    const row = {
      page: 1, y: i, date: d ? d.iso : null, time: (d && d.time) || parseTimeCell(one('time')) || null,
      postDate: one('postDate') && parseDateCell(one('postDate')) ? parseDateCell(one('postDate')).iso : null,
      description: cleanText((cells.description || []).join(' ')), extCategory: cleanText((cells.category || []).join(' ')),
      card: one('card'), mcc: /^\d{1,4}$/.test(one('mcc')) ? Number(one('mcc')) : null, status: one('status'), currency: one('currency') || null,
      amount: one('amount') ? parseAmount(one('amount')) : null, income: one('income') ? parseAmount(one('income')) : null,
      expense: one('expense') ? parseAmount(one('expense')) : null, balance: one('balance') ? parseAmount(one('balance')) : null,
      amountOp: one('amountOp') ? parseAmount(one('amountOp')) : null, fee: one('fee') ? parseAmount(one('fee')) : null, lines: 1,
    };
    if (row.amount == null && row.income == null && row.expense == null && row.amountOp) { row.amount = row.amountOp; row.amountOp = null; }
    if (row.income && row.income.value === 0) row.income = null;
    if (row.expense && row.expense.value === 0) row.expense = null;
    if (row.status && FAILED_STATUS.test(row.status.trim())) { skipped++; continue; }
    if (!row.date || (row.amount == null && row.income == null && row.expense == null)) {
      if (r.filter((c) => c).length >= 2) skipped++;
      else metaLines.push({ page: 1, y: i, h: 1, text });
      continue;
    }
    out.push(row);
    if (out.length > maxRows) break;
  }
  const noOps = out.length ? false : rows.some((r) => NO_OPS_RE.test(foldText(r.join(' '))));
  return { header: { index: hIdx, columns: cols }, columns: cols, rows: out, skipped, totals, metaLines, trailingLines: [], noOps, dateGroups: false };
}
