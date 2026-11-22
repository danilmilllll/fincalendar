// =====================================================================
// Импорт выписок: сверка — итоги поступлений и списаний, цепочка остатков, дубли с операциями банка.
// =====================================================================

import { fromKop, toKop, dayDiff } from './text.js';

/**
 * Сверка итогов. items — [{ kop, balanceKop }] в хронологическом порядке; meta — из extractMeta.
 * → { incomeTotal, expenseTotal, declaredIncomeTotal?, declaredExpenseTotal?, totalsMatch, balanceChain, chainChecks, chainBreaks }
 */
export function reconcile(items, meta) {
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
  for (const it of items) {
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
  if (meta.closingKop != null && prevBal != null) {
    checks++;
    if (Math.abs(prevBal + since - meta.closingKop) > 1) breaks++;
  }
  res.balanceChain = checks ? breaks === 0 : null;
  res.chainChecks = checks;
  res.chainBreaks = breaks;
  return res;
}

/**
 * Дубли: операция выписки совпадает с известной (та же сумма до копейки, тот же знак, дата ±1 день).
 * Каждая известная операция используется один раз. → Map(индекс операции → id известной).
 */
export function findDuplicates(ops, knownOps) {
  const out = new Map();
  if (!Array.isArray(knownOps) || !knownOps.length) return out;
  const byKop = new Map();
  knownOps.forEach((k, i) => {
    if (!k || typeof k.date !== 'string' || !Number.isFinite(Number(k.amount))) return;
    const key = toKop(k.amount);
    if (!byKop.has(key)) byKop.set(key, []);
    byKop.get(key).push({ k, i });
  });
  const used = new Set();
  ops.forEach((op, idx) => {
    const list = byKop.get(toKop(op.amount));
    if (!list) return;
    let best = null;
    for (const c of list) {
      if (used.has(c.i)) continue;
      const d = Math.abs(dayDiff(op.date, c.k.date.slice(0, 10)));
      if (d <= 1 && (!best || d < best.d)) best = { ...c, d };
    }
    if (best) { used.add(best.i); out.set(idx, best.k.id != null ? String(best.k.id) : `known-${best.i}`); }
  });
  return out;
}
