// =====================================================================
// Импорт выписок: сверка — итоги поступлений и списаний, цепочка остатков, дубли с операциями банка.
// =====================================================================

import { fromKop, toKop, dayDiff, foldText } from './text.js';

/**
 * Сверка итогов. items — [{ kop, balanceKop, gapBefore? }] в хронологическом порядке; meta — из extractMeta.
 * gapBefore — перед строкой пропущены операции (другая валюта, дата позже сегодняшней): цепочка начинается заново.
 * opts.trailingGap — после последней строки пропущены операции в другой валюте: исходящий остаток не сверяем и не выводим.
 * opts.futureTail — после последней строки только строки с датой позже сегодняшней (и нулевые): напечатанный исходящий
 * остаток (на конец периода) не сверяем, а остаток на сегодня выводим по последней принятой строке.
 * → { incomeTotal, expenseTotal, declaredIncomeTotal?, declaredExpenseTotal?, totalsMatch, balanceChain, chainChecks, chainBreaks,
 *     derivedOpeningKop?, derivedClosingKop? } — входящий и исходящий остатки по колонке остатка, если цепочка сошлась.
 */
export function reconcile(items, meta, opts) {
  let inc = 0;
  let exp = 0;
  for (const it of items) {
    if (it.kop > 0) inc += it.kop;
    else exp += -it.kop;
  }
  const res = { incomeTotal: fromKop(inc), expenseTotal: fromKop(exp) };
  let totalsMatch = null;
  if (meta.declaredIncomeKop != null) {
    res.declaredIncomeTotal = fromKop(meta.declaredIncomeKop);
    totalsMatch = Math.abs(meta.declaredIncomeKop - inc) <= 1;
  }
  if (meta.declaredExpenseKop != null) {
    res.declaredExpenseTotal = fromKop(meta.declaredExpenseKop);
    const ok = Math.abs(meta.declaredExpenseKop - exp) <= 1;
    totalsMatch = totalsMatch == null ? ok : totalsMatch && ok;
  }
  res.totalsMatch = totalsMatch;
  // цепочка: остаток после операции = предыдущий остаток + сумма; плюс входящий/исходящий остаток выписки
  let checks = 0;
  let breaks = 0;
  let prevBal = meta.openingKop != null ? meta.openingKop : null;
  let since = 0;
  const trailingGap = !!(opts && opts.trailingGap);
  const futureTail = !!(opts && opts.futureTail);
  for (const it of items) {
    if (it.gapBefore) { prevBal = null; since = 0; }
    since += it.kop;
    if (it.balanceKop != null) {
      if (prevBal != null) {
        checks++;
        if (Math.abs(prevBal + since - it.balanceKop) > 1) breaks++;
      }
      prevBal = it.balanceKop;
      since = 0;
    }
  }
  if (meta.closingKop != null && prevBal != null && !trailingGap && !futureTail) {
    checks++;
    if (Math.abs(prevBal + since - meta.closingKop) > 1) breaks++;
  }
  res.balanceChain = checks ? breaks === 0 : null;
  res.chainChecks = checks;
  res.chainBreaks = breaks;
  // остатки не напечатаны, но цепочка по колонке остатка сошлась: входящий = остаток после первой операции − её сумма,
  // исходящий = остаток после последней строки с остатком + суммы после неё
  if (checks >= 1 && breaks === 0) {
    const first = items.findIndex((it) => it.balanceKop != null);
    if (first >= 0 && !items.slice(0, first + 1).some((it) => it.gapBefore)) {
      res.derivedOpeningKop = items[first].balanceKop - items.slice(0, first + 1).reduce((s, it) => s + it.kop, 0);
    }
    let last = -1;
    for (let i = items.length - 1; i >= 0; i--) if (items[i].balanceKop != null) { last = i; break; }
    if (last >= 0 && !trailingGap && !items.slice(last + 1).some((it) => it.gapBefore)) {
      res.derivedClosingKop = items[last].balanceKop + items.slice(last + 1).reduce((s, it) => s + it.kop, 0);
    }
  }
  return res;
}

// Перевод между своими счетами: в выписке другого банка и в данных банка он виден с разными знаками
const OWN_RE = /между своими|своими сч|собственн\S* сч|на свой сч|со? своего сч|own account/;

function isOwnLike(op) {
  return !!op && (op.ownTransfer === true || OWN_RE.test(foldText(op.counterparty)));
}

/** Значимые слова названия (от 4 букв): «Такси «Магистраль»» → { такси, магистраль }. */
function nameWords(s) {
  return new Set(foldText(s).replace(/[^a-zа-я0-9]+/g, ' ').split(' ').filter((w) => w.length >= 4));
}

/** Один и тот же получатель: совпадает не меньше половины значимых слов более короткого названия. */
function sameCounterparty(a, b) {
  const x = nameWords(a);
  const y = nameWords(b);
  if (!x.size || !y.size) return false;
  let common = 0;
  for (const w of x) if (y.has(w)) common++;
  return common > 0 && common >= Math.min(x.size, y.size) / 2;
}

/**
 * Дубли: операция выписки уже есть среди известных (операции банка, ранее добавленные выписки).
 * Совпадение — сумма до копейки, дата ±1 день и:
 *  • тот же знак и тот же получатель (по словам названия; разные MCC — не дубль): повторный импорт той же операции;
 *  • противоположный знак, и это перевод между своими счетами: та же сумма ушла из одного банка и пришла в другой.
 * Одинаковая сумма в один день у разных получателей — не дубль (такси за 1100 ₽ в банке и проездной за 1100 ₽ в выписке).
 * Каждая известная операция используется один раз. → Map(индекс операции → id известной).
 */
export function findDuplicates(ops, knownOps) {
  const out = new Map();
  if (!Array.isArray(knownOps) || !knownOps.length) return out;
  const byAbs = new Map();
  knownOps.forEach((k, i) => {
    if (!k || typeof k.date !== 'string' || !Number.isFinite(Number(k.amount))) return;
    const key = Math.abs(toKop(k.amount));
    if (!key) return;
    if (!byAbs.has(key)) byAbs.set(key, []);
    byAbs.get(key).push({ k, i, kop: toKop(k.amount) });
  });
  const used = new Set();
  ops.forEach((op, idx) => {
    const kop = toKop(op.amount);
    const list = byAbs.get(Math.abs(kop));
    if (!list) return;
    let best = null;
    for (const c of list) {
      if (used.has(c.i)) continue;
      const d = Math.abs(dayDiff(op.date, c.k.date.slice(0, 10)));
      if (d > 1) continue;
      let match = false;
      if (c.kop === kop) {
        const mccDiffer = op.mcc != null && c.k.mcc != null && Number(op.mcc) !== Number(c.k.mcc);
        match = !mccDiffer && (sameCounterparty(op.counterparty, c.k.counterparty) || (isOwnLike(op) && isOwnLike(c.k)));
      } else if (c.kop === -kop) {
        match = isOwnLike(op) || isOwnLike(c.k);
      }
      if (match && (!best || d < best.d)) best = { ...c, d };
    }
    if (best) { used.add(best.i); out.set(idx, best.k.id != null ? String(best.k.id) : `known-${best.i}`); }
  });
  return out;
}
