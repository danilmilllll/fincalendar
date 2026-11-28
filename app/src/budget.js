// =====================================================================
// Лимиты на категории трат: прогресс, остаток и «при таком темпе лимит закончится {дата}».
// Чистые функции без DOM; тесты — app/test/budget-nav.test.mjs. Лимиты хранятся только на устройстве (ключ fc.limits)
// и стираются «Удалить всё» вместе с остальными записями fc.*.
// =====================================================================

export const LIMITS_KEY = 'fc.limits';
const MAX_LIMIT = 10000000;

const pad = (n) => String(n).padStart(2, '0');
const toDate = (s) => new Date(`${s}T00:00:00Z`);
const fromDate = (d) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
const dayDiff = (a, b) => Math.round((toDate(b) - toDate(a)) / 86400000);
const plusDays = (s, n) => { const d = toDate(s); d.setUTCDate(d.getUTCDate() + n); return fromDate(d); };

/** Границы периода лимита на дату asOf: месяц (с 1-го по последнее число) или неделя (с понедельника по воскресенье). */
export function limitPeriod(asOf, period = 'month') {
  if (period === 'week') {
    const wd = (toDate(asOf).getUTCDay() + 6) % 7; // 0 — понедельник
    const from = plusDays(asOf, -wd);
    return { from, to: plusDays(from, 6) };
  }
  const y = +asOf.slice(0, 4), m = +asOf.slice(5, 7);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { from: `${y}-${pad(m)}-01`, to: `${y}-${pad(m)}-${pad(last)}` };
}

/**
 * Состояние лимита: потрачено spent (положительное число) из limit за период from..to на дату asOf.
 * endDate — день, когда при среднем темпе с начала периода лимит закончится (null, если темп укладывается в период
 * или трат ещё нет). Темп — потраченное, делённое на прошедшие дни периода, включая сегодня.
 */
export function limitStatus({ limit, spent, from, to, asOf }) {
  const L = Math.max(0, Number(limit) || 0), sp = Math.max(0, Number(spent) || 0);
  const left = Math.round((L - sp) * 100) / 100;
  const share = L > 0 ? Math.min(1, sp / L) : 0;
  if (!L) return { limit: 0, spent: sp, left, share, over: false, endDate: null, pace: 0 };
  const passed = Math.max(1, Math.min(dayDiff(from, asOf) + 1, dayDiff(from, to) + 1));
  const pace = sp / passed;
  if (sp >= L) return { limit: L, spent: sp, left, share: 1, over: true, endDate: null, pace };
  let endDate = null;
  if (pace > 0) {
    const daysToEnd = Math.ceil((L - sp) / pace);
    const d = plusDays(asOf < from ? from : asOf, daysToEnd);
    if (d <= to) endDate = d;
  }
  return { limit: L, spent: sp, left, share, over: false, endDate, pace };
}

/** Проверка записи лимитов из хранилища: { [категория]: { amount, period } }; лишнее отбрасывается. */
export function cleanLimits(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [k, v] of Object.entries(raw)) {
    if (!/^[a-z0-9_]{1,40}$/.test(k) || !v || typeof v !== 'object') continue;
    const amount = Math.round(Number(v.amount));
    if (!(amount > 0 && amount <= MAX_LIMIT)) continue;
    out[k] = { amount, period: v.period === 'week' ? 'week' : 'month' };
  }
  return out;
}

/** Сумма трат (модуль отрицательных сумм за вычетом возвратов, не меньше 0) по операциям ops за from..to. */
export function spentIn(ops, from, to) {
  let s = 0;
  for (const o of ops) if (o.date >= from && o.date <= to) s -= Number(o.amount) || 0;
  return Math.max(0, Math.round(s * 100) / 100);
}
