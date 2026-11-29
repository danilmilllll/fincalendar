// =====================================================================
// Лимиты на категории трат: прогресс, остаток и «при таком темпе лимит закончится {дата}».
// Чистые функции без DOM; тесты — app/test/budget-nav.test.mjs. Лимиты хранятся только на устройстве (ключ fc.limits)
// и стираются «Удалить всё» вместе с остальными записями fc.*.
// =====================================================================

export const LIMITS_KEY = 'fc.limits';
const MAX_LIMIT = 10000000;
/** Верхняя граница суммы, которую вводит клиент («Мои деньги», платёж вручную): 1 млрд ₽, условно. */
export const MAX_AMOUNT = 1000000000;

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

// =====================================================================
// Подкатегории клиента, режим категорий «Автоматически / Спрашивать меня», очередь «Разобрать»
// и метки «Нужно / Хочется». Одна запись на устройстве — fc.cats; стирается «Удалить всё»,
// подкатегории и их правила — также «Сбросить правила категорий», записи по операциям выписки — вместе с выпиской.
// Названия подкатегорий — текст клиента: в разметку попадают только через экранирование.
// =====================================================================

export const CATS_KEY = 'fc.cats';
export const SUB_NAME_MAX = 30;
const SUBS_PER_CAT = 12;
const ASK_DAYS = 7; // «новые» операции для очереди — за последние 7 дней на момент включения режима
const CAT_RE = /^[a-z0-9_]{1,40}$/;
const ID_RE = /^[A-Za-z0-9_.:-]{1,80}$/;
const foldCp = (s) => String(s || '').toLowerCase().replace(/ё/g, 'е').replace(/[^0-9a-zа-я]+/g, ' ').trim();

/** Название подкатегории: без управляющих символов, угловых скобок и лишних пробелов, не длиннее SUB_NAME_MAX. */
export function cleanSubName(s) {
  return String(s == null ? '' : s).replace(/[\u0000-\u001f\u007f<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, SUB_NAME_MAX).trim();
}

/** Пустая запись fc.cats. */
export const emptyCats = () => ({ mode: 'auto', askFrom: null, subs: [], opSub: {}, subRules: [], tags: {}, reviewed: {} });
const objOf = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});

/** Проверка записи из хранилища: всё лишнее и неверное отбрасывается. */
export function cleanCats(raw) {
  const out = emptyCats();
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  out.mode = raw.mode === 'ask' ? 'ask' : 'auto';
  out.askFrom = out.mode === 'ask' && /^\d{4}-\d{2}-\d{2}$/.test(String(raw.askFrom)) ? raw.askFrom : null;
  const perCat = {};
  for (const s of Array.isArray(raw.subs) ? raw.subs : []) {
    if (!s || !ID_RE.test(String(s.id)) || !CAT_RE.test(String(s.cat))) continue;
    const name = cleanSubName(s.name);
    if (!name || out.subs.some((x) => x.id === s.id)) continue;
    perCat[s.cat] = (perCat[s.cat] || 0) + 1;
    if (perCat[s.cat] > SUBS_PER_CAT) continue;
    out.subs.push({ id: String(s.id), cat: s.cat, name });
  }
  const subIds = new Set(out.subs.map((s) => s.id));
  for (const [k, v] of Object.entries(objOf(raw.opSub))) if (ID_RE.test(k) && subIds.has(v)) out.opSub[k] = v;
  for (const r of Array.isArray(raw.subRules) ? raw.subRules : []) {
    if (!r || !subIds.has(r.sub) || !CAT_RE.test(String(r.cat))) continue;
    const cp = foldCp(r.cp).slice(0, 80);
    if (cp) out.subRules.push({ cp, cat: r.cat, sub: r.sub });
  }
  for (const [k, v] of Object.entries(objOf(raw.tags))) if (ID_RE.test(k) && (v === 'need' || v === 'want')) out.tags[k] = v;
  for (const k of Object.keys(objOf(raw.reviewed))) if (ID_RE.test(k)) out.reviewed[k] = 1;
  return out;
}
/** Пустая ли запись (тогда её не храним). */
export const catsEmpty = (d) => d.mode === 'auto' && !d.subs.length && !Object.keys(d.tags).length && !Object.keys(d.reviewed).length;

export const subsOf = (d, cat) => d.subs.filter((s) => s.cat === cat);

/** Новая подкатегория в категории cat → { data, id } или { data, error: 'empty' | 'dup' | 'many' }. */
export function addSub(d, cat, name, id) {
  const n = cleanSubName(name);
  if (!n) return { data: d, error: 'empty' };
  const list = subsOf(d, cat);
  if (list.some((s) => s.name.toLowerCase() === n.toLowerCase())) return { data: d, error: 'dup' };
  if (list.length >= SUBS_PER_CAT) return { data: d, error: 'many' };
  return { data: { ...d, subs: [...d.subs, { id, cat, name: n }] }, id };
}
export function renameSub(d, id, name) {
  const n = cleanSubName(name);
  const s = d.subs.find((x) => x.id === id);
  if (!s) return { data: d, error: 'missing' };
  if (!n) return { data: d, error: 'empty' };
  if (subsOf(d, s.cat).some((x) => x.id !== id && x.name.toLowerCase() === n.toLowerCase())) return { data: d, error: 'dup' };
  return { data: { ...d, subs: d.subs.map((x) => (x.id === id ? { ...x, name: n } : x)) } };
}
/** Удаление подкатегории: операции остаются в своей категории, правила «для похожих» к ней удаляются. */
export function removeSub(d, id) {
  const opSub = {};
  for (const [k, v] of Object.entries(d.opSub)) if (v !== id) opSub[k] = v;
  return { ...d, subs: d.subs.filter((s) => s.id !== id), opSub, subRules: d.subRules.filter((r) => r.sub !== id) };
}

/** Подкатегория операции op категории cat: выбор для этой операции, затем правило «для похожих»; иначе null. */
export function subOf(d, op, cat) {
  const own = d.opSub[op.id];
  if (own) { const s = d.subs.find((x) => x.id === own); if (s && s.cat === cat) return s.id; }
  const cp = foldCp(op.counterparty);
  if (cp) for (let i = d.subRules.length - 1; i >= 0; i--) { const r = d.subRules[i]; if (r.cp === cp && r.cat === cat) return r.sub; }
  return null;
}
/** Сколько операций ops с тем же названием, что у op, попадут под «Запомнить для похожих». */
export const similarCount = (ops, op) => { const cp = foldCp(op.counterparty); return cp ? ops.filter((o) => foldCp(o.counterparty) === cp).length : 1; };

/**
 * Перенос операции в подкатегорию subId (null — «Без подкатегории») категории cat.
 * remember — «Запомнить для похожих»: правило по названию операции (контрагенту без имён людей).
 */
export function setOpSub(d, op, cat, subId, remember) {
  const cp = foldCp(op.counterparty);
  const opSub = { ...d.opSub };
  if (subId) opSub[op.id] = subId; else delete opSub[op.id];
  let subRules = d.subRules;
  if (remember && cp) {
    subRules = subRules.filter((r) => !(r.cp === cp && r.cat === cat));
    if (subId) subRules = [...subRules, { cp, cat, sub: subId }];
  }
  return { ...d, opSub, subRules };
}

/** Суммы по подкатегориям для операций одной категории: { subs: [{ id, name, amount, count }], rest }. */
export function subTotals(d, ops, cat) {
  const list = subsOf(d, cat).map((s) => ({ id: s.id, name: s.name, amount: 0, count: 0 }));
  const rest = { amount: 0, count: 0 };
  for (const o of ops) {
    const a = -(Number(o.amount) || 0);
    const sid = subOf(d, o, cat);
    const row = (sid && list.find((x) => x.id === sid)) || rest;
    row.amount += a;
    if (a > 0) row.count += 1;
  }
  for (const x of [...list, rest]) x.amount = Math.max(0, Math.round(x.amount * 100) / 100);
  return { subs: list, rest };
}

/** Метка операции: 'need', 'want' или null — повторное нажатие той же метки снимает её. */
export function setTag(d, opId, tag) {
  const tags = { ...d.tags };
  if (!tag || tags[opId] === tag) delete tags[opId]; else tags[opId] = tag;
  return { ...d, tags };
}
/** Суммы трат по меткам за период: { need, want, none } в рублях; возвраты уменьшают свою метку. */
export function tagTotals(d, ops) {
  const s = { need: 0, want: 0, none: 0 };
  for (const o of ops) s[d.tags[o.id] || 'none'] -= Number(o.amount) || 0;
  for (const k of Object.keys(s)) s[k] = Math.max(0, Math.round(s[k] * 100) / 100);
  return s;
}

/** Режим категорий. «Спрашивать меня» ставит в очередь траты за последние ASK_DAYS дней и все новые. */
export function setCatMode(d, mode, asOf) {
  if (mode === 'ask') return { ...d, mode: 'ask', askFrom: d.mode === 'ask' && d.askFrom ? d.askFrom : plusDays(asOf, -(ASK_DAYS - 1)) };
  return { ...d, mode: 'auto', askFrom: null, reviewed: {} };
}
/** Очередь «Разобрать»: траты (amount < 0) с askFrom, ещё не разобранные; новые сверху. */
export function reviewQueue(d, ops) {
  if (d.mode !== 'ask' || !d.askFrom) return [];
  return ops.filter((o) => o.date >= d.askFrom && Number(o.amount) < 0 && !d.reviewed[o.id])
    .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
}
export const markReviewed = (d, opId) => ({ ...d, reviewed: { ...d.reviewed, [opId]: 1 } });

/** Остаются только записи по живым операциям (после удаления выписки). */
export function pruneCats(d, liveIds) {
  const keep = (o) => Object.fromEntries(Object.entries(o).filter(([k]) => liveIds.has(k)));
  return { ...d, opSub: keep(d.opSub), tags: keep(d.tags), reviewed: keep(d.reviewed) };
}
/** «Сбросить правила категорий»: подкатегории и правила к ним удаляются, метки и режим остаются. */
export const resetSubs = (d) => ({ ...d, subs: [], opSub: {}, subRules: [] });

/** Период экрана «Траты»: неделя — с понедельника по сегодня, месяц — с 1-го по сегодня. */
export function spendRange(asOf, period) {
  const { from } = limitPeriod(asOf, period === 'week' ? 'week' : 'month');
  return { from, to: asOf };
}
