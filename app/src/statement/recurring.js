// =====================================================================
// Импорт выписок: регулярные поступления и платежи — кандидаты в события календаря.
// Группа — один контрагент и одно направление; регулярна, если интервалы ≈ месяц (25–37 дней,
// пропуск одного месяца допустим) или ≈ неделя, суммы устойчивы, повторов ≥ 3 (≥ 2 в короткой выписке).
// Следующая дата — тот же день месяца после «сегодня» (перенос с выходных делает модель календаря).
// =====================================================================

import { daysInMonth, pad2, fromKop, hashLetters, foldText, dayDiff } from './text.js';

const SKIP_KINDS = new Set(['cashback', 'interest', 'refund', 'cash', 'own']);

function median(values) {
  const s = [...values].sort((a, b) => a - b);
  const n = s.length;
  return n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2;
}

function nextMonthly(lastDate, day, after) {
  let [y, m] = lastDate.split('-').map(Number);
  for (let k = 0; k < 48; k++) {
    m += 1;
    if (m > 12) { m = 1; y += 1; }
    const iso = `${y}-${pad2(m)}-${pad2(Math.min(day, daysInMonth(y, m)))}`;
    if (iso > after && dayDiff(lastDate, iso) >= 20) return iso;
  }
  return null;
}

function nextWeekly(lastDate, after) {
  const [y, m, d] = lastDate.split('-').map(Number);
  let t = Date.UTC(y, m - 1, d);
  for (let k = 0; k < 120; k++) {
    t += 7 * 86400000;
    const dt = new Date(t);
    const iso = `${dt.getUTCFullYear()}-${pad2(dt.getUTCMonth() + 1)}-${pad2(dt.getUTCDate())}`;
    if (iso > after) return iso;
  }
  return null;
}

function kindOf(op, info, salaryNames) {
  if (info.kind === 'loan') return 'loan';
  if (info.kind === 'fee') return 'fee';
  if (info.kind === 'p2p_in' || info.kind === 'p2p_out') return 'transfer';
  if (op.amount > 0) {
    if (info.kind === 'salary' || salaryNames.has(foldText(op.counterparty))) return 'salary';
    if (info.kind === 'org') return 'side_income';
    return 'income';
  }
  if (op.category === 'subscriptions') return 'subscription';
  if (op.type === 'payment' || op.category === 'utilities' || op.category === 'education') return 'bill';
  return 'payment';
}

function titleOf(kind, op) {
  if (kind === 'transfer') return op.amount > 0 ? 'Регулярный перевод от физлица' : 'Регулярный перевод физлицу';
  return op.counterparty;
}

/**
 * ops — операции выписки (хронологически), info — параллельный массив { kind, groupKey };
 * opts: { today, periodFrom, periodTo, knownOps }.
 * → RecurringCandidate[]: { id, kind, direction, title, counterparty, category, type, amount, amountMin, amountMax,
 *    period: 'month' | 'week', dayOfMonth, occurrences, firstDate, lastDate, nextDate, confidence, operationIds }
 */
export function findRecurring(ops, info, opts) {
  const o = opts || {};
  const spanDays = o.periodFrom && o.periodTo ? dayDiff(o.periodFrom, o.periodTo) : 0;
  const minCount = spanDays && spanDays < 75 ? 2 : 3;
  const after = o.today || o.periodTo || (ops.length ? ops[ops.length - 1].date : '1970-01-01');
  const salaryNames = new Set((o.knownOps || []).filter((k) => k && k.amount > 0 && (k.category === 'salary' || k.category === 'income')).map((k) => foldText(k.counterparty)));
  const groups = new Map();
  ops.forEach((op, i) => {
    const inf = info[i] || {};
    if (SKIP_KINDS.has(inf.kind) || op.duplicateOf) return;
    const key = `${op.amount > 0 ? 'in' : 'out'}|${inf.groupKey || foldText(op.counterparty)}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(i);
  });
  const out = [];
  for (const [key, idx] of groups) {
    if (idx.length < minCount) continue;
    // в один день — одна операция группы (дробные оплаты складываем)
    const byDate = new Map();
    for (const i of idx) byDate.set(ops[i].date, (byDate.get(ops[i].date) || 0) + Math.round(ops[i].amount * 100));
    const dates = [...byDate.keys()].sort();
    if (dates.length < minCount) continue;
    const gaps = dates.slice(1).map((d, k) => dayDiff(dates[k], d));
    let period = null;
    const monthly = gaps.every((g) => (g >= 25 && g <= 37) || (g >= 55 && g <= 68));
    const missed = gaps.filter((g) => g >= 55).length;
    if (monthly && missed <= 1 && gaps.some((g) => g <= 37)) period = 'month';
    else if (gaps.every((g) => g >= 6 && g <= 8) && dates.length >= 4) period = 'week';
    if (!period) continue;
    const kops = dates.map((d) => byDate.get(d));
    const absK = kops.map(Math.abs);
    const med = median(absK);
    const spread = med ? (Math.max(...absK) - Math.min(...absK)) / med : 1;
    const first = ops[idx[0]];
    const inf = info[idx[0]] || {};
    const kind = kindOf(first, inf, salaryNames);
    const limit = first.amount > 0 ? 0.4 : (first.category === 'utilities' ? 0.35 : 0.25);
    if (spread > limit) continue;
    const days = dates.map((d) => Number(d.slice(8, 10)));
    const dayOfMonth = Math.round(median(days));
    const lastDate = dates[dates.length - 1];
    const nextDate = period === 'month' ? nextMonthly(lastDate, dayOfMonth, after) : nextWeekly(lastDate, after);
    const sign = kops[0] < 0 ? -1 : 1;
    let confidence = dates.length >= 4 ? 0.9 : dates.length === 3 ? 0.8 : 0.6;
    confidence -= Math.min(0.3, spread * 0.5);
    if (missed) confidence -= 0.1;
    const dayJitter = Math.max(...days) - Math.min(...days);
    if (period === 'month' && dayJitter > 4) confidence -= 0.1;
    out.push({
      id: `rec-${hashLetters(key)}`,
      kind,
      direction: sign > 0 ? 'in' : 'out',
      title: titleOf(kind, first),
      counterparty: first.counterparty,
      category: first.category,
      type: first.type,
      amount: fromKop(sign * Math.round(med)),
      amountMin: fromKop(sign * Math.min(...absK)),
      amountMax: fromKop(sign * Math.max(...absK)),
      period,
      dayOfMonth: period === 'month' ? dayOfMonth : null,
      occurrences: dates.length,
      firstDate: dates[0],
      lastDate,
      nextDate,
      confidence: Math.max(0.3, Math.round(confidence * 100) / 100),
      operationIds: idx.map((i) => ops[i].id),
    });
  }
  return out.sort((a, b) => (a.nextDate || '').localeCompare(b.nextDate || '') || Math.abs(b.amount) - Math.abs(a.amount));
}
