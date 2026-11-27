// =====================================================================
// Импорт выписок: строки таблицы → операции-кандидаты.
// Строки группируются в «блоки» по вертикальным промежуткам (между операциями отступ больше, чем
// между строками одной ячейки), в блоке ищутся «якоря» — строки с датой операции. Многострочные описания,
// дата и сумма на разных строках (выравнивание по центру), повторные шапки на страницах, подвалы,
// итоги и группы «дата заголовком — операции со временем» разбираются здесь.
// =====================================================================

import { cleanText, foldText, findDates, amountInText, amountMatches, parseAmount } from './text.js';
import { findHeader, isRepeatedHeader, assignLine, hasMoney } from './columns.js';

// номер страницы внутри строки колонтитула: «Иванова И. И. · счёт ••1234 · стр. 2 из 3»
const PAGE_NO_RE = /(?:^|[\s·|,;])(?:стр\.?|страница|page)\s*\d+(?:\s*(?:из|\/|of)\s*\d+)?(?:[\s·|,;]|$)/i;
const FOOTER_RE = /^(стр(аница)?\.?\s*\d+(\s*(из|\/|of)\s*\d+)?|\d+\s*(из|\/)\s*\d+|[-–—]\s*\d+\s*[-–—]|page\s*\d+(\s*of\s*\d+)?)$/i;
export const TOTAL_LINE_RE = /^(итого|всего|обороты|сальдо|перенос|остаток на (конец|начало)|исходящ\S* (остаток|сальдо)|входящ\S* (остаток|сальдо)|сумма (поступлений|зачислений|списаний|расходов)|поступления за период|списания за период|расходы за период)/;
const END_RE = /^(выписка сформирована|документ сформирован|дата формирования|сформирован[оа]?|подпись|м\.\s?п\.|ответственн|уполномоченн|настоящ\S* (выписк|документ|справк)|справка выдана|исполнитель|электронн\S* подпис|документ подписан)/;
export const DATED_TOTAL_RE = /^(итого|всего|остаток на (конец|начало)|перенос)/;
export const NO_OPS_RE = /операци\S* (за (указанный|выбранный )?период )?(не было|нет|не производил|не совершал|отсутству)|нет операций|движени\S* (средств )?(не было|нет|отсутств)|за период операций нет/;
const WEEKDAY_ONLY = /^(понедельник|вторник|среда|четверг|пятница|суббота|воскресенье|пн|вт|ср|чт|пт|сб|вс|сегодня|вчера)\.?$/i;
// строка «Подпись поля: значение» в разборе без шапки таблицы — поле шапки или подвала, а не продолжение описания
const FIELD_LINE_RE = /^[А-ЯЁ][а-яё ]{2,30}:\s/;
// подписи, после которых идёт продолжение описания операции: их строки склеиваются с операцией, как раньше
const DESCRIPTION_FIELD_RE = /^(?:назначение|описание|комментарий|сообщение|примечание|получатель|отправитель|плательщик|детали|место|категория|основание)(?: [а-яё]+)?:\s/i;

function median(values, fallback) {
  if (!values.length) return fallback;
  const s = [...values].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
}

function textsOf(a, role) {
  return (a.texts[role] || []).join(' ');
}

function firstOf(list) {
  return list && list.length ? list[0] : null;
}

function rowFromRecords(recs, groupDate) {
  const anchor = recs.find((r) => r.date) || recs[0];
  const row = {
    page: anchor.line.page,
    y: anchor.line.y,
    date: anchor.date ? anchor.date.iso : groupDate,
    time: null,
    postDate: null,
    description: '',
    message: '',
    extCategory: '',
    card: '',
    mcc: null,
    status: '',
    currency: null,
    amount: null,
    income: null,
    expense: null,
    balance: null,
    amountOp: null,
    fee: null,
    lines: recs.length,
  };
  const desc = [];
  const msg = [];
  const cat = [];
  for (const r of recs) {
    const a = r.a;
    if (!row.time) row.time = (r.date && r.date.time) || a.time || null;
    if (!row.postDate && a.dates.postDate) row.postDate = a.dates.postDate.iso;
    if (r !== anchor && r.date && !row.postDate) row.postDate = r.date.iso;
    if (a.texts.description) desc.push(...a.texts.description);
    if (a.texts.message) msg.push(...a.texts.message);
    if (a.texts.category) cat.push(...a.texts.category);
    if (a.texts.card && !row.card) row.card = a.texts.card.join(' ');
    if (a.texts.status && !row.status) row.status = a.texts.status.join(' ');
    if (a.texts.currency && !row.currency) row.currency = a.texts.currency.join(' ');
    if (a.texts.mcc && row.mcc == null) { const n = Number(a.texts.mcc[0]); if (Number.isInteger(n)) row.mcc = n; }
    for (const role of ['amount', 'income', 'expense', 'balance', 'amountOp', 'fee']) {
      if (row[role] == null && a.amounts[role] && a.amounts[role].length) row[role] = a.amounts[role][0];
    }
    if (!row.currency) {
      const cur = a.currencies.amount || a.currencies.expense || a.currencies.income;
      if (cur) row.currency = cur;
    }
  }
  row.description = cleanText(desc.join(' '));
  row.message = cleanText(msg.join(' '));
  row.extCategory = cleanText(cat.join(' '));
  return row;
}

/**
 * Строки документа (все страницы по порядку) → разбор таблицы:
 * { header, columns, rows, skipped, totals: [{ line, a }], metaLines, trailingLines, dateGroups, noOps } или null (шапки нет).
 */
export function parseTable(lines) {
  const header = findHeader(lines);
  if (!header) return null;
  let columns = header.columns;
  const signature = header.signature;
  const metaLines = lines.slice(0, header.first);
  const totals = [];
  const trailingLines = [];
  const records = [];
  let barrier = false;
  let page = lines[header.index].page;
  let pageHasHeader = true;
  for (let i = header.last + 1; i < lines.length; i++) {
    const line = lines[i];
    if (line.page !== page) {
      page = line.page;
      pageHasHeader = false;
      // повтор шапки в верхней части новой страницы
      const top = lines.slice(i, i + 12).findIndex((l, k) => l.page === page && isRepeatedHeader(l, signature) && k < 12);
      if (top >= 0) {
        const h = findHeader(lines, i, Math.min(lines.length, i + top + 3));
        if (h && h.signature === signature) {
          for (let k = i; k < h.first; k++) metaLines.push(lines[k]);
          columns = h.columns;
          i = h.last;
          pageHasHeader = true;
          records.push({ barrier: 'page' });
          continue;
        }
      }
      records.push({ barrier: 'page', noHeader: true });
    }
    const f = foldText(line.text);
    if (FOOTER_RE.test(f)) { trailingLines.push(line); continue; }
    if (isRepeatedHeader(line, signature)) { metaLines.push(line); continue; }
    const startsWithDate = findDates(line.text).some((d) => d.index === 0);
    if (TOTAL_LINE_RE.test(f) && !startsWithDate) {
      totals.push({ line, a: assignLine(line, columns) });
      records.push({ barrier: 'total' });
      barrier = true;
      continue;
    }
    if (END_RE.test(f) || NO_OPS_RE.test(f)) {
      trailingLines.push(line);
      records.push({ barrier: 'end' });
      barrier = true;
      continue;
    }
    const a = assignLine(line, columns);
    const date = a.dates.date || null;
    const money = hasMoney(a);
    const descText = textsOf(a, 'description');
    // «05.10.2026 Итого за день …» — подытог с датой в колонке даты: не операция
    if (startsWithDate && DATED_TOTAL_RE.test(foldText(descText))) {
      totals.push({ line, a });
      records.push({ barrier: 'total' });
      barrier = true;
      continue;
    }
    // дата заголовком группы может стоять в любой колонке («12 сентября 2026, суббота» над колонкой времени)
    const head = !money && !date ? findDates(line.text).find((d) => d.index === 0) : null;
    const headDate = head && line.text.slice(head.end).split(/[\s,]+/).filter(Boolean).every((w) => WEEKDAY_ONLY.test(w)) ? head.iso : null;
    records.push({ line, a, date, time: a.time, money, descText, headDate, afterBarrier: barrier, pageHasHeader });
    if (date && money) barrier = false;
  }
  // режим «дата — заголовком группы, у операций только время»
  const data = records.filter((r) => r.line);
  const timeRows = data.filter((r) => !r.date && r.time && r.money).length;
  const dateRows = data.filter((r) => r.date && r.money).length;
  const dateGroups = timeRows > dateRows && timeRows >= 2;
  if (dateGroups) {
    for (const r of data) {
      if (r.headDate) r.groupDate = r.headDate;
      else if (r.date && !r.money) {
        const rest = Object.values(r.a.texts).flat().join(' ').split(/[\s,]+/).filter(Boolean);
        if (rest.every((w) => WEEKDAY_ONLY.test(w))) r.groupDate = r.date.iso;
      }
    }
  }
  // шаг строк внутри ячейки и порог разрыва между операциями
  const hMed = median(data.map((r) => r.line.h), 9);
  const steps = [];
  for (let k = 1; k < records.length; k++) {
    const p = records[k - 1];
    const c = records[k];
    if (p.line && c.line && p.line.page === c.line.page && p.descText && c.descText) {
      const d = c.line.y - p.line.y;
      if (d > 0.5 * hMed && d < 2.2 * hMed) steps.push(d);
    }
  }
  const pitch = Math.min(median(steps, 1.2 * hMed), 1.6 * hMed);
  const gapLimit = Math.max(pitch * 1.3, pitch + 0.3 * hMed);
  // блоки
  const blocks = [];
  let cur = null;
  let prevLine = null;
  let groupDate = null;
  for (const r of records) {
    if (r.barrier) {
      if (cur) blocks.push(cur);
      cur = null;
      prevLine = null;
      if (r.barrier === 'page') blocks.push({ pageBreak: true, noHeader: !!r.noHeader });
      continue;
    }
    if (r.groupDate) {
      if (cur) blocks.push(cur);
      cur = null;
      prevLine = null;
      groupDate = r.groupDate;
      continue;
    }
    r.group = groupDate;
    if (!cur || !prevLine || r.line.y - prevLine.y > gapLimit) {
      if (cur) blocks.push(cur);
      cur = { recs: [] };
    }
    cur.recs.push(r);
    prevLine = r.line;
  }
  if (cur) blocks.push(cur);

  const rows = [];
  let skipped = 0;
  let pageTop = false;
  let rowsOnPage = 0;
  const isAnchor = (r) => (dateGroups ? !!(r.time && r.money && r.group) || !!(r.date && r.money) : !!r.date);
  for (const b of blocks) {
    if (b.pageBreak) { pageTop = b.noHeader; rowsOnPage = 0; continue; }
    const anchors = b.recs.filter(isAnchor);
    if (!anchors.length) {
      const money = b.recs.some((r) => r.money);
      const last = rows[rows.length - 1];
      if (money) {
        if (last && last.amount == null && last.income == null && last.expense == null && rowsOnPage > 0) {
          const extra = rowFromRecords(b.recs, last.date);
          for (const role of ['amount', 'income', 'expense', 'balance']) if (last[role] == null) last[role] = extra[role];
          if (extra.description) last.description = cleanText(`${last.description} ${extra.description}`);
        } else {
          skipped++;
        }
        continue;
      }
      // только текст: продолжение описания предыдущей операции (если это не шапка страницы и не текст после итогов)
      const furniture = b.recs.some((r) => PAGE_NO_RE.test(r.line.text) || (r.line.ph && (r.line.y > 0.95 * r.line.ph || r.line.y < 0.04 * r.line.ph)));
      if (!furniture && last && !(pageTop && rowsOnPage === 0) && !b.recs.some((r) => r.afterBarrier)) {
        const t = cleanText(b.recs.map((r) => r.descText).join(' '));
        const m = cleanText(b.recs.map((r) => (r.a.texts.message || []).join(' ')).join(' '));
        const othersOnly = b.recs.every((r) => !Object.keys(r.a.texts).some((k) => k !== 'description' && k !== 'category' && k !== 'message'));
        if ((t || m) && othersOnly && b.recs[0].line.page === last.page && b.recs[0].line.y - last.y < 4 * pitch + gapLimit) {
          if (t) last.description = cleanText(`${last.description} ${t}`);
          if (m) last.message = cleanText(`${last.message || ''} ${m}`); // продолжение сообщения отправителя (колонка «Комментарий»)
          continue;
        }
      }
      // колонтитулы и подписи внутри таблицы: в операции не попадают, но проходят подсчёт удалённого как шапка
      for (const r of b.recs) trailingLines.push(r.line);
      continue;
    }
    // делим блок по якорям: строки до первого якоря — к первому (выравнивание по центру)
    const segs = [];
    let seg = [];
    let seenAnchor = false;
    for (const r of b.recs) {
      if (isAnchor(r) && seenAnchor) { segs.push(seg); seg = []; }
      if (isAnchor(r)) seenAnchor = true;
      seg.push(r);
    }
    if (seg.length) segs.push(seg);
    const merged = [];
    for (const s of segs) {
      const m = s.some((r) => r.money);
      const prev = merged[merged.length - 1];
      if (!m && prev && prev.some((r) => r.money)) prev.push(...s.map((r) => (r.date ? { ...r, date: null, a: { ...r.a, dates: { postDate: r.date } } } : r)));
      else merged.push(s);
    }
    for (const s of merged) {
      const row = rowFromRecords(s, s[0].group || null);
      if (!row.date || (row.amount == null && row.income == null && row.expense == null)) { skipped++; continue; }
      rows.push(row);
      rowsOnPage++;
    }
  }
  const noOps = lines.some((l) => NO_OPS_RE.test(foldText(l.text)));
  return { header, columns: header.columns, rows, skipped, totals, metaLines, trailingLines, dateGroups, noOps, pitch };
}

/**
 * Запасной разбор без шапки: строки «дата … описание … сумма [остаток]».
 * → { rows, skipped, metaLines } — строки без дат в начале становятся продолжением описания.
 */
export function parseLooseLines(lines) {
  const rows = [];
  const metaLines = [];
  let skipped = 0;
  let last = null;
  for (const line of lines) {
    const text = line.text;
    const ds = findDates(text);
    const f = foldText(text);
    if (ds.length && ds[0].index === 0 && !TOTAL_LINE_RE.test(f)) {
      const all = amountMatches(text).filter((m) => m.index >= ds[0].end);
      if (!all.length) { metaLines.push(line); last = null; continue; }
      const tail = text.slice(all[all.length - 1].index + all[all.length - 1][0].length).trim();
      if (tail && !/^(₽|руб\.?|rub|rur)$/i.test(tail)) { metaLines.push(line); last = null; continue; }
      let amountM = all[all.length - 1];
      let balanceM = null;
      if (all.length >= 2) {
        const between = text.slice(all[all.length - 2].index + all[all.length - 2][0].length, all[all.length - 1].index).trim();
        if (!between || /^(₽|руб\.?|rub|rur)$/i.test(between)) { amountM = all[all.length - 2]; balanceM = all[all.length - 1]; }
      }
      let start = ds[0].end;
      const second = ds[1] && ds[1].index - start < 3 ? ds[1] : null;
      if (second) start = second.end;
      const description = cleanText(text.slice(start, amountM.index));
      const amount = parseAmount(amountM[0]);
      if (!amount) { skipped++; continue; }
      last = {
        page: line.page, y: line.y, date: ds[0].iso, time: ds[0].time, postDate: second ? second.iso : null,
        description, extCategory: '', card: '', mcc: null, status: '', currency: null,
        amount, income: null, expense: null, balance: balanceM ? parseAmount(balanceM[0]) : null, amountOp: null, fee: null, lines: 1,
      };
      rows.push(last);
      continue;
    }
    // строка подвала или шапки с подписью поля («Исполнитель: …», «Подпись: …», «Клиент: …», «Сформировано: …», «Стр. 2»)
    // — не продолжение описания: иначе имя исполнителя попало бы в описание последней операции
    if ((FIELD_LINE_RE.test(text) && !DESCRIPTION_FIELD_RE.test(text)) || END_RE.test(f) || FOOTER_RE.test(text) || PAGE_NO_RE.test(text)) {
      metaLines.push(line);
      last = null;
      continue;
    }
    if (last && !ds.length && !amountInText(text) && line.page === last.page && line.y - last.y < 3 * line.h) {
      last.description = cleanText(`${last.description} ${text}`);
      continue;
    }
    metaLines.push(line);
    last = null;
  }
  return { rows, skipped, metaLines };
}
