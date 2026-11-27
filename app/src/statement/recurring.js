// =====================================================================
// Импорт выписок: регулярные поступления и платежи — кандидаты в события календаря.
// Группа — один контрагент и одно направление; регулярна, если интервалы ≈ месяц (25–37 дней,
// пропуск одного месяца допустим) или ≈ неделя, суммы устойчивы, повторов ≥ 3 (≥ 2 в короткой выписке).
// Следующая дата — тот же день месяца после «сегодня» (перенос с выходных делает модель календаря).
// Серия, которая прервалась внутри периода выписки (два ожидаемых повтора не пришли), — не кандидат.
// =====================================================================

import { daysInMonth, pad2, fromKop, hashLetters, foldText, dayDiff } from './text.js';

const SKIP_KINDS = new Set(['cashback', 'interest', 'refund', 'cash', 'own']);
// магазин по названию, когда MCC в выписке нет («Книжный «Абзац»», «Канцтовары «Скрепка»»): покупка, а не счёт
const SHOP_NAME_RE = /(?:^|[^а-яё])(?:книжн|канцеляр|канцтовар|магазин|супермаркет|гипермаркет|маркетплейс|бутик|лавк)/i;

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

/**
 * Две группы чисел месяца (аванс около 25-го и зарплата около 10-го): разрез по двум самым большим промежуткам
 * между числами по кругу месяца. → [{ tag, idx }] — пусто, если группы не разделяются или они малы.
 */
function splitByDay(pairs, minCount) {
  if (pairs.length < minCount + 1) return [];
  const days = [...new Set(pairs.map((p) => p[1]))].sort((x, y) => x - y);
  if (days.length < 2) return [];
  const gaps = days.map((d, k) => ({ k, size: k + 1 < days.length ? days[k + 1] - d : days[0] + 31 - d }));
  const [g1, g2] = [...gaps].sort((x, y) => y.size - x.size);
  if (!g2 || g2.size < 6) return [];
  const p = Math.min(g1.k, g2.k);
  const q = Math.max(g1.k, g2.k);
  const inner = new Set(days.slice(p + 1, q + 1));
  const a = pairs.filter((x) => inner.has(x[1])).map((x) => x[0]);
  const b = pairs.filter((x) => !inner.has(x[1])).map((x) => x[0]);
  return a.length && b.length ? [{ tag: 'a', idx: a }, { tag: 'b', idx: b }] : [];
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
  // покупка с MCC розницы (5000–5999: книжный, канцтовары) или в магазине по названию (MCC нет) — обычная покупка,
  // а не счёт, даже в категории «Образование»: два похода в книжный за месяц с небольшим — не расписание
  const retail = (Number.isInteger(op.mcc) && op.mcc >= 5000 && op.mcc <= 5999) || SHOP_NAME_RE.test(op.counterparty || '');
  if (op.type === 'payment' || ((op.category === 'utilities' || op.category === 'education') && !retail)) return 'bill';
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
 *    period: 'month' | 'week', dayOfMonth, occurrences, dates, firstDate, lastDate, nextDate, confidence, operationIds }
 * dates — даты повторов (доказательство «3 раза: 20 июля, 20 августа, 18 сентября»).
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
  // одна серия: ежемесячно или еженедельно, устойчивая сумма → кандидат, иначе null
  const series = (key, idx) => {
    if (idx.length < minCount) return null;
    // в один день — одна операция группы (дробные оплаты складываем)
    const byDate = new Map();
    for (const i of idx) byDate.set(ops[i].date, (byDate.get(ops[i].date) || 0) + Math.round(ops[i].amount * 100));
    const dates = [...byDate.keys()].sort();
    if (dates.length < minCount) return null;
    const gaps = dates.slice(1).map((d, k) => dayDiff(dates[k], d));
    let period = null;
    const monthly = gaps.every((g) => (g >= 25 && g <= 37) || (g >= 55 && g <= 68));
    const missed = gaps.filter((g) => g >= 55).length;
    if (monthly && missed <= 1 && gaps.some((g) => g <= 37)) period = 'month';
    else if (gaps.every((g) => g >= 6 && g <= 8) && dates.length >= 4) period = 'week';
    if (!period) return null;
    const kops = dates.map((d) => byDate.get(d));
    const absK = kops.map(Math.abs);
    const med = median(absK);
    const spread = med ? (Math.max(...absK) - Math.min(...absK)) / med : 1;
    const first = ops[idx[0]];
    const inf = info[idx[0]] || {};
    const kind = kindOf(first, inf, salaryNames);
    // обычные покупки (кафе, магазин) — только от 3 повторов даже в короткой выписке: два похода в кафе — не расписание
    if (kind === 'payment' && dates.length < 3) return null;
    const limit = first.amount > 0 ? 0.4 : (first.category === 'utilities' ? 0.35 : 0.25);
    if (spread > limit) return null;
    const days = dates.map((d) => Number(d.slice(8, 10)));
    // списание в конце одного месяца и в начале следующего (28-е и 2-е): считаем дни по кругу
    const plainJitter = Math.max(...days) - Math.min(...days);
    const shifted = days.map((d) => (d <= 15 ? d + 31 : d));
    const wrap = period === 'month' && plainJitter > 15 && Math.max(...shifted) - Math.min(...shifted) <= 15;
    const lastDate = dates[dates.length - 1];
    const dayOfMonth = wrap ? Number(lastDate.slice(8, 10)) : Math.round(median(days));
    const dayJitter = wrap ? Math.max(...shifted) - Math.min(...shifted) : plainJitter;
    // серия прервалась: после последнего повтора в периоде выписки прошло больше двух интервалов
    const periodEnd = o.periodTo || lastDate;
    const silence = dayDiff(lastDate, periodEnd);
    const step = period === 'month' ? 31 : 7;
    if (silence > step * 2 + (period === 'month' ? 6 : 1)) return null;
    const overdue = silence > step + (period === 'month' ? 6 : 1);
    // обычные покупки регулярны, только если сумма почти та же и число месяца устойчиво (проездной, абонемент),
    // а не три похода в аптеку на похожие суммы
    if (kind === 'payment' && (spread > 0.1 || (period === 'month' && dayJitter > 4))) return null;
    const nextDate = period === 'month' ? nextMonthly(lastDate, dayOfMonth, after) : nextWeekly(lastDate, after);
    const sign = kops[0] < 0 ? -1 : 1;
    let confidence = dates.length >= 4 ? 0.9 : dates.length === 3 ? 0.8 : 0.6;
    confidence -= Math.min(0.3, spread * 0.5);
    if (missed) confidence -= 0.1;
    if (overdue) confidence -= 0.2; // очередной повтор уже должен был прийти, но его нет
    if (period === 'month' && dayJitter > 4) confidence -= 0.1;
    return {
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
      dates,
      firstDate: dates[0],
      lastDate,
      nextDate,
      confidence: Math.max(0.3, Math.round(confidence * 100) / 100),
      operationIds: idx.map((i) => ops[i].id),
    };
  };
  for (const [key, idx] of groups) {
    const one = series(key, idx);
    if (one) { out.push(one); continue; }
    // аванс и зарплата от одного работодателя: две ежемесячные серии в разные числа месяца
    // (только поступления от организаций: покупки в одном магазине так не делятся — это не расписание)
    const inf = info[idx[0]] || {};
    if (!(ops[idx[0]].amount > 0 && (inf.kind === 'salary' || inf.kind === 'org'))) continue;
    for (const part of splitByDay(idx.map((i) => [i, Number(ops[i].date.slice(8, 10))]), minCount)) {
      const c = series(`${key}|${part.tag}`, part.idx);
      if (c) out.push(c);
    }
  }
  return out.sort((a, b) => (a.nextDate || '').localeCompare(b.nextDate || '') || Math.abs(b.amount) - Math.abs(a.amount));
}
