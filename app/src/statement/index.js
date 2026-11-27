// =====================================================================
// Импорт выписки другого банка — единая точка входа (docs/tech/contracts.md, раздел 3).
//
//   importStatement(input, opts) → Promise<ImportResult>
//   input: { bytes: Uint8Array | ArrayBuffer, name?, mime? } — PDF или CSV; { text, name? } — CSV/текст
//   opts:  { pdfjs?, today?: 'YYYY-MM-DD', deviceToday?: 'YYYY-MM-DD', knownOps?: Operation[], password?: string,
//            onProgress?: (stage, info) => void, diagnostics?: boolean }
//   pdfjs — объект pdf.js; если не передан, берётся globalThis.pdfjsLib (так он подключён в app/index.html).
//   deviceToday — дата устройства: операции позже неё (с допуском в день) не добавляются; без неё — более поздняя
//   из today и часов устройства.
//   onProgress — этапы для экрана разбора: 'read', 'table', 'rows' ({ n } — сколько строк разобрано), 'redact', 'check'.
//
// Разбор целиком на устройстве: без сети, без сохранения исходного файла. В результате нет ФИО,
// паспорта, даты рождения, адреса, ИНН, СНИЛС, телефонов, e-mail, полных номеров карт и счетов.
// Имя файла используется только для расширения. Устройство модулей и метрики — docs/tech/statement-parser.md.
// =====================================================================

import { cleanText, foldText, hashLetters, fromKop, pad2, supportsLookbehind, capText, stripMarkup, addDays } from './text.js';
import { StatementError, LIMITS } from './errors.js';
import { looksLikePdf, extractPdfText } from './pdf.js';
import { buildLines } from './lines.js';
import { parseTable, parseLooseLines } from './rows.js';
import { decodeText, looksBinary, parseCsv, csvToRows } from './csv.js';
import { extractMeta } from './meta.js';
import { createRedactor } from './pii.js';
import { resolveDirections, classifyOperation, categoryForStatement, rowConfidence, markForeignRows, LABELS } from './classify.js';
import { reconcile, findDuplicates } from './reconcile.js';
import { findRecurring } from './recurring.js';

// 3.1.0 — остатки из колонки остатка (statement.balanceSource), причины пропуска строк (checks.skippedReasons),
// сообщения в переводах, имена без отчества, короткий адрес, валюта в колонке суммы (docs/tech/statement-parser.md)
export const STATEMENT_PARSER_VERSION = '3.1.0';

/** Порог «неуверенной» строки: ниже него интерфейс ставит чип «проверьте» (docs/ux/mvp-v3-spec.md, Д-4; условно). */
export const LOW_CONFIDENCE = 0.7;

/**
 * Предел длины описания операции (знаков) после очистки от разметки. В выписках описание — десятки, редко
 * сотни знаков; более длинная строка обрезается по границе слова, чтобы разбор не замедлялся (условно).
 */
export const MAX_DESCRIPTION_CHARS = 1000;

/** Описание без разметки HTML и невидимых символов, не длиннее n знаков. */
function cleanDescription(s, n) {
  return capText(cleanText(stripMarkup(capText(String(s ?? ''), 20 * n))), n);
}

function emptyResult() {
  return {
    ok: false,
    statement: { periodFrom: null, periodTo: null, accountMask: null, currency: 'RUB', openingBalance: null, closingBalance: null, balanceSource: null, layout: null, pages: null },
    operations: [],
    checks: { rowsParsed: 0, rowsSkipped: 0, incomeTotal: 0, expenseTotal: 0, totalsMatch: null, balanceChain: null, duplicates: 0 },
    redaction: { removed: [], total: 0 },
    recurring: [],
  };
}

/** Результат с ошибкой: код, уточнение и фиксированный текст — ни одного фрагмента файла. */
function failure(err) {
  const res = emptyResult();
  res.error = { code: err.code, reason: err.reason, message: err.message };
  return res;
}

/** Сообщить интерфейсу этап разбора; ошибка в обработчике интерфейса разбор не прерывает. */
function progress(o, stage, info) {
  if (!o || typeof o.onProgress !== 'function') return;
  try { o.onProgress(stage, info || {}); } catch (_) { /* обработчик интерфейса — не часть разбора */ }
}

/** Отдать управление циклу событий, чтобы экран успел показать этап (в Node и браузере). */
function tick() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function toBytes(input) {
  const b = input && input.bytes;
  if (b instanceof Uint8Array) return b;
  if (b instanceof ArrayBuffer) return new Uint8Array(b);
  if (b && ArrayBuffer.isView(b)) return new Uint8Array(b.buffer, b.byteOffset, b.byteLength);
  return null;
}

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
// Общие подписи предпринимателей и самозанятых: имя человека в подпись не попадает, поэтому «ИП» у разных людей одна
// и та же. В поиске регулярных такие операции с MCC различаются по MCC — как правило «для всех» в приложении
const SHARED_LABEL_RE = /^(?:ип|индивидуальн\S* предпринимател\S*|самозанят\S*)(?: |$)/;

/** Дата устройства 'YYYY-MM-DD' по местному времени. */
function clockToday() {
  const d = new Date();
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

/**
 * Последний день, операции которого добавляем: дата устройства (opts.deviceToday) или более поздняя из opts.today
 * и часов устройства, плюс день допуска — часовой пояс банка и устройства могут различаться (условно).
 */
function lastAllowedDay(o) {
  const base = ISO_DATE_RE.test(String(o.deviceToday || '')) ? o.deviceToday
    : [ISO_DATE_RE.test(String(o.today || '')) ? o.today : null, clockToday()].filter(Boolean).sort().pop();
  return addDays(base, 1);
}

function isStatementLike(lines) {
  const f = foldText(lines.slice(0, 400).map((l) => l.text).join(' '));
  let score = 0;
  for (const w of ['выписк', 'операци', 'остаток', 'период', 'счет', 'карт', 'поступлен', 'списан', 'баланс', 'движени', 'приход', 'расход', 'зачислен']) if (f.includes(w)) score++;
  return score >= 3 && (f.includes('выписк') || f.includes('остаток') || f.includes('движени'));
}

async function readSource(input, opts) {
  if (input && typeof input.text === 'string' && !input.bytes) {
    if (input.text.length > LIMITS.maxTextChars) throw new StatementError('too_large');
    if (!input.text.trim()) throw new StatementError('empty');
    return { source: 'csv', text: input.text };
  }
  const bytes = toBytes(input);
  if (!bytes) throw new StatementError('not_supported');
  if (!bytes.length) throw new StatementError('empty');
  if (bytes.length > LIMITS.maxBytes) throw new StatementError('too_large');
  const name = String((input && input.name) || '').toLowerCase();
  const mime = String((input && input.mime) || '').toLowerCase();
  if (looksLikePdf(bytes)) {
    const pdfjs = opts.pdfjs || globalThis.pdfjsLib;
    const { pages, images, paths } = await extractPdfText(bytes, { pdfjs, password: opts.password, countMarks: true });
    return { source: 'pdf', pages, marks: (images || 0) + (paths >= 10 ? paths : 0) };
  }
  if (name.endsWith('.pdf') || mime.includes('pdf')) throw new StatementError('not_supported', 'damaged');
  if (looksBinary(bytes)) throw new StatementError('not_supported');
  const text = decodeText(bytes);
  if (text.length > LIMITS.maxTextChars) throw new StatementError('too_large');
  if (!text.trim()) throw new StatementError('empty');
  return { source: 'csv', text };
}

/** Разбор → строки таблицы, строки вне таблицы, признаки макета. */
function tableFrom(src) {
  if (src.source === 'pdf') {
    let chars = 0;
    let good = 0;
    for (const p of src.pages) for (const it of p.items) {
      const s = it.str.replace(/\s+/g, '');
      chars += s.length;
      good += (s.match(/[А-Яа-яЁёA-Za-z0-9.,:;()«»"№%+\-−–—/₽]/g) || []).length;
    }
    // текста нет: скан или текст в кривых (на страницах что-то нарисовано) — no_text_layer; пустые страницы — empty
    if (chars < 40) throw new StatementError(src.marks ? 'no_text_layer' : 'empty');
    if (good / chars < 0.6) throw new StatementError('no_text_layer');
    const lines = src.pages.flatMap((p) => buildLines(p));
    const t = parseTable(lines);
    if (t) return { ...t, lines, loose: false, pages: src.pages.length };
    const loose = parseLooseLines(lines);
    if (loose.rows.length >= 3 && isStatementLike(lines)) return { header: null, columns: [], rows: loose.rows.map((r) => ({ ...r, loose: true })), skipped: loose.skipped, totals: [], metaLines: loose.metaLines, trailingLines: [], dateGroups: false, noOps: false, lines, loose: true, pages: src.pages.length };
    throw new StatementError(isStatementLike(lines) ? 'no_table' : 'not_supported');
  }
  const table = parseCsv(src.text);
  const lines = table.rows.map((r, i) => ({ page: 1, y: i, h: 1, text: cleanText(r.join(' ')) }));
  const t = csvToRows(table, { maxRows: LIMITS.maxRows });
  if (t) return { ...t, lines, loose: false, pages: 1, delimiter: table.delimiter };
  throw new StatementError(isStatementLike(lines) ? 'no_table' : 'not_supported');
}

function layoutCode(source, t, mode, newestFirst) {
  const features = [];
  const roles = new Set((t.columns || []).map((c) => c.role));
  if (roles.has('balance')) features.push('balance');
  if (roles.has('postDate')) features.push('post-date');
  if (roles.has('amountOp')) features.push('operation-currency');
  if (roles.has('category')) features.push('bank-category');
  if (roles.has('mcc')) features.push('mcc');
  if (t.dateGroups) features.push('date-groups');
  if (newestFirst) features.push('newest-first');
  if (t.rows.some((r) => r.lines > 1)) features.push('multiline');
  if (t.totals && t.totals.length) features.push('totals-rows');
  if (t.pages > 1) features.push('pages');
  if (t.delimiter) features.push(`delimiter-${t.delimiter === '\t' ? 'tab' : t.delimiter}`);
  const debitCredit = (t.columns || []).some((c) => /дебет|кредит|debit|credit/i.test(c.text || ''));
  const m = mode === 'in-out' && debitCredit ? 'debit-credit' : mode;
  return { layout: `${source}:${t.loose ? 'lines' : 'table'}:${m}`, features };
}

async function run(input, opts) {
  const o = opts || {};
  // шаблоны маскирования используют lookbehind; без него разбор не начинаем (остальное приложение работает)
  if (!supportsLookbehind()) throw new StatementError('not_supported', 'engine');
  progress(o, 'read');
  const src = await readSource(input, o);
  progress(o, 'table');
  if (o.onProgress) await tick();
  const t = tableFrom(src);
  // строки шапки, подвала и итогов — без разметки и не длиннее предела (копии: строки разбора не меняются)
  const plain = (line) => ({ ...line, text: cleanDescription(line.text, MAX_DESCRIPTION_CHARS) });
  const head = [...(t.metaLines || []), ...(t.trailingLines || [])].map(plain);
  const outside = [...head, ...(t.totals || []).map((x) => plain(x.line))];
  const meta = extractMeta(outside, t.totals);
  if (meta.currencyNote) throw new StatementError('not_supported', 'currency');
  // шапка и подвал: из них остаются только поля белого списка (период, маска счёта, остатки, итоги);
  // детекторы проходят по строкам, чтобы посчитать удалённое, затем строки отбрасываются
  const redactor = createRedactor();
  redactor.learn(head);
  for (const line of outside) redactor.redact(line.text, { mode: 'header' });
  if (!t.rows.length) throw new StatementError('empty');
  if (t.rows.length > LIMITS.maxRows) throw new StatementError('too_large');
  // описания — без разметки и не длиннее предела: по ним дальше работают направление, маскирование и категории
  for (const r of t.rows) {
    r.description = cleanDescription(r.description, MAX_DESCRIPTION_CHARS);
    r.extCategory = cleanDescription(r.extCategory, 200);
    if (r.message) r.message = cleanDescription(r.message, MAX_DESCRIPTION_CHARS); // колонка «Комментарий» (D-7)
  }

  // сумма в другой валюте в единственной колонке суммы: в рублях — по разнице остатков или строка не добавляется
  markForeignRows(t.rows, t.columns);
  const resolved = resolveDirections(t.rows, { openingKop: meta.openingKop });
  const { mode, newestFirst } = resolved;
  // не добавляем: нулевую сумму, дату позже сегодняшней (дата устройства), другую валюту без суммы в рублях —
  // каждую такую строку считаем в rowsSkipped с причиной. Нулевая сумма остаток не меняет — цепочка остатков идёт
  // дальше; после строки в другой валюте или с будущей датой цепочка начинается заново. Хвост после последней
  // принятой строки: другая валюта — исходящий остаток не сверяем и не выводим; только будущие и нулевые строки —
  // остаток после последней принятой строки и есть остаток на сегодня
  const limit = lastAllowedDay(o);
  const skippedReasons = {};
  const items = [];
  let gap = false;
  let tail = [];
  for (const it of resolved.items) {
    const why = it.skip || (it.kop === 0 ? 'zero' : it.row.date > limit ? 'future' : null);
    if (why) { skippedReasons[why] = (skippedReasons[why] || 0) + 1; if (why !== 'zero') gap = true; tail.push(why); continue; }
    if (gap) { it.gapBefore = true; gap = false; }
    tail = [];
    items.push(it);
  }
  const skippedTotal = Object.values(skippedReasons).reduce((a, b) => a + b, 0);
  if (!items.length) throw new StatementError('empty');
  const { layout, features } = layoutCode(src.source, t, mode, newestFirst);
  if (src.source === 'pdf' && src.pages.some((p) => p.rotation)) features.push('rotated');
  const ops = [];
  const info = [];
  progress(o, 'rows', { n: 0 });
  for (const it of items) {
    if (o.onProgress && ops.length && ops.length % 50 === 0) { progress(o, 'rows', { n: ops.length }); await tick(); }
    const row = it.row;
    const cls = classifyOperation(row, it.kop, redactor);
    // подсчёт удалённого — по описанию; маска своей кредитной карты остаётся в подписи и не считается.
    // У перевода сообщение отправителя (в кавычках, после «сообщение:») считается отдельно: правило «имя в хвосте
    // перевода» к нему не применяется. Место, найденное контрольным проходом в подписи, тоже в отчёте
    redactor.redact(cls.body, { mode: 'description', transfer: cls.transfer, keepCardMask: cls.kind === 'loan', looseNames: cls.looseNames });
    if (cls.message) redactor.redact(cls.message, { mode: 'description' });
    if (cls.leak) redactor.countPlace(cls.leak);
    if (row.card) redactor.redact(row.card, { mode: 'column' });
    const op = {
      id: '',
      date: row.date,
      amount: fromKop(it.kop),
      currency: 'RUB',
      type: cls.type,
      category: 'other',
      mcc: cls.mcc,
      counterparty: cls.counterparty,
      source: 'statement',
      confidence: 0,
    };
    if (cls.kind === 'own') op.ownTransfer = true; // перевод между своими счетами: не трата и не поступление
    const cat = categoryForStatement(op, cls, row);
    op.category = cat.id;
    op.confidence = rowConfidence(it, row, cat);
    ops.push(op);
    // переводы людям группируем по сумме (имя получателя не используем даже в виде хеша), «ИП» с MCC — по MCC
    const cpKey = foldText(cls.counterparty);
    const groupKey = cls.kind === 'p2p_in' || cls.kind === 'p2p_out' ? `p2p:${Math.round(Math.abs(it.kop) / 100)}`
      : SHARED_LABEL_RE.test(cpKey) && Number.isInteger(cls.mcc) ? `${cpKey}|mcc:${cls.mcc}` : cpKey;
    info.push({ kind: cls.kind, groupKey });
  }
  progress(o, 'rows', { n: ops.length });
  progress(o, 'redact');
  const dates = ops.map((x) => x.date).sort();
  // конец периода — не позже сегодняшнего дня устройства (от него прогноз считает обычные траты) и не раньше
  // последней операции; начало — не позже конца
  const lastOp = dates[dates.length - 1];
  let periodTo = meta.periodTo || lastOp;
  const todayLimit = addDays(limit, -1);
  if (periodTo > todayLimit) periodTo = todayLimit;
  if (periodTo < lastOp) periodTo = lastOp;
  let periodFrom = meta.periodFrom || dates[0];
  if (periodFrom > periodTo) periodFrom = dates[0];
  const accountMask = meta.accountMask || meta.cardMask || null;
  const base = hashLetters(`${periodFrom}|${periodTo}|${accountMask}|${layout}|${ops.length}|${ops.reduce((s, x) => s + Math.round(x.amount * 100), 0)}`);
  ops.forEach((op, i) => { op.id = `st-${base}-${String(i + 1).padStart(4, '0')}`; });
  const dups = findDuplicates(ops, o.knownOps);
  for (const [idx, knownId] of dups) ops[idx].duplicateOf = knownId;
  // контрольный проход: ни одна строка результата не должна нести ПДн (место — в отчёт, подпись — нейтральная)
  for (const op of ops) {
    const leak = redactor.leakType(op.counterparty);
    if (!leak) continue;
    redactor.countPlace(leak);
    op.counterparty = op.type === 'transfer' ? (op.amount > 0 ? LABELS.p2pIn : LABELS.p2pOut) : (op.amount > 0 ? LABELS.income : LABELS.pay);
  }
  progress(o, 'check');
  const futureTail = tail.includes('future') && !tail.includes('currency');
  const checks = reconcile(items, meta, { trailingGap: tail.includes('currency'), futureTail });
  // входящий и исходящий остатки: напечатанные в выписке, иначе — из колонки остатка, если цепочка сошлась.
  // Строки с датой позже сегодняшней в конце: напечатанный остаток — на конец периода, на сегодня — по колонке остатка
  const openingKop = meta.openingKop != null ? meta.openingKop : checks.derivedOpeningKop != null ? checks.derivedOpeningKop : null;
  const closingKop = futureTail && checks.derivedClosingKop != null ? checks.derivedClosingKop
    : meta.closingKop != null ? meta.closingKop : checks.derivedClosingKop != null ? checks.derivedClosingKop : null;
  const fromColumn = (meta.openingKop == null && openingKop != null) || (closingKop != null && closingKop !== meta.closingKop);
  const balanceSource = openingKop == null && closingKop == null ? null : fromColumn ? 'column' : 'printed';
  const today = typeof o.today === 'string' && ISO_DATE_RE.test(o.today) ? o.today : periodTo;
  const recurring = findRecurring(ops, info, { today, periodFrom, periodTo, knownOps: o.knownOps });
  for (const r of recurring) {
    if (redactor.leaks(r.title) || redactor.leaks(r.counterparty)) { r.title = 'Регулярная операция'; r.counterparty = r.direction === 'in' ? LABELS.income : LABELS.pay; }
  }
  const red = redactor.report();
  const result = {
    ok: true,
    statement: {
      periodFrom,
      periodTo,
      accountMask,
      currency: 'RUB',
      openingBalance: openingKop != null ? fromKop(openingKop) : null,
      closingBalance: closingKop != null ? fromKop(closingKop) : null,
      balanceSource,
      layout,
      pages: src.source === 'pdf' ? t.pages : null,
    },
    operations: ops,
    checks: {
      rowsParsed: ops.length,
      rowsSkipped: (t.skipped || 0) + skippedTotal,
      ...(skippedTotal ? { skippedReasons } : {}),
      incomeTotal: checks.incomeTotal,
      expenseTotal: checks.expenseTotal,
      ...(checks.declaredIncomeTotal != null ? { declaredIncomeTotal: checks.declaredIncomeTotal } : {}),
      ...(checks.declaredExpenseTotal != null ? { declaredExpenseTotal: checks.declaredExpenseTotal } : {}),
      totalsMatch: checks.totalsMatch,
      balanceChain: checks.balanceChain,
      duplicates: dups.size,
    },
    redaction: { removed: red.removed, total: red.total },
    recurring,
  };
  // диагностика разбора — только по запросу (командная строка, проверки); в ней нет текста файла
  if (o.diagnostics) result.diagnostics = { source: src.source, pages: t.pages, features, chainChecks: checks.chainChecks, chainBreaks: checks.chainBreaks, parserVersion: STATEMENT_PARSER_VERSION };
  return result;
}

/**
 * Импорт выписки. Никогда не бросает исключение: при ошибке — { ok: false, error: { code, reason, message } }.
 * Код — из контракта (not_supported, encrypted, no_text_layer, no_table, too_large, empty); reason уточняет вариант
 * (encrypted_wrong — неверный пароль, damaged, currency, engine — браузер без нужных возможностей, internal); текст фиксированный.
 */
export async function importStatement(input, opts) {
  try {
    return await run(input, opts);
  } catch (e) {
    if (e instanceof StatementError) return failure(e);
    if (opts && opts.debug) throw e;
    return failure(new StatementError('not_supported', 'internal'));
  }
}

/** Месяцы выписки 'YYYY-MM' — для подписи «Июль–октябрь 2026». */
export function statementMonths(result) {
  const s = result && result.statement;
  if (!s || !s.periodFrom || !s.periodTo) return [];
  const out = [];
  let [y, m] = s.periodFrom.split('-').map(Number);
  const [y2, m2] = s.periodTo.split('-').map(Number);
  while (y < y2 || (y === y2 && m <= m2)) {
    out.push(`${y}-${pad2(m)}`);
    m += 1;
    if (m > 12) { m = 1; y += 1; }
  }
  return out;
}
