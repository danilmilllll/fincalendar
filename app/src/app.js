import {
  buildContext, initialState, settingsOf, offers, monthView, monthEvents, dayInfo, yearRows, forecast,
  scoringSignals, auditCareful, shownPayload, acceptOffer, cancelOffer, hideOffer, restoreOffer,
  balanceOn, minBetween, workingDays, advance, payDate, monthKey, monthParts, monthDays, shiftMonth,
  weekday, daysInMonth, addDays, isOffDay, spendCharacter, RULES,
} from './model.js';

// =====================================================================
// Финкалендарь — рендер и события интерфейса (DOM). Модель — app/src/model.js (чистые функции).
// Сборка app/build.mjs склеивает модули и этот файл в один <script type="module"> в app/index.html.
// Порядок: тексты и форматирование → журнал событий → загрузка «из API» → экраны «Месяц», «Год»,
// «Предложения» → листы (день, оффер, добавление, настройки, «О демо», ответ API) → левая панель → обработчики.
// =====================================================================

const $ = (id) => document.getElementById(id);
const COPY = JSON.parse($('copy-ru').textContent);
const NB = '\u00A0';
const DEBUG = /[?&]debug=1(&|$)/.test(location.search);
const FAIL_API = /[?&]api=fail(&|$)/.test(location.search);
const EV = (window.__fcEvents = window.__fcEvents || []);
window.__fcMissing = [];
const isDesktop = () => matchMedia('(min-width: 861px)').matches;

// ---------------------------------------------------------------------
// Тексты (app/copy.md) и форматирование чисел и дат
// ---------------------------------------------------------------------
function plural(n, one, few, many) {
  n = Math.abs(n) % 100;
  const n1 = n % 10;
  if (n > 10 && n < 20) return many;
  if (n1 > 1 && n1 < 5) return few;
  if (n1 === 1) return one;
  return many;
}
function fill(tpl, p = {}, key = '') {
  return tpl
    .replace(/\{(\w+):([^{}/]+)\/([^{}/]+)\/([^{}]+)\}/g, (_, k, a, b, c) => plural(Number(p[k]) || 0, a, b, c))
    .replace(/\{(\w+)\}/g, (_, k) => {
      if (p[k] == null) { window.__fcMissing.push(`${key}:${k}`); return ''; }
      return String(p[k]);
    })
    .replace(/отпускные придёт/g, 'отпускные придут') // согласование по числу (copy.md, 17.1)
    .replace(/ +—/g, `${NB}—`); // перед тире — неразрывный пробел и в подставленных значениях (copy.md, раздел 0; C-41)
}
/** Текст по ключу copy.md; edit — правка шаблона до подстановки (например, убрать хвост без даты). */
function t(key, p, edit) {
  let s = COPY.t[key];
  if (s == null) { window.__fcMissing.push(key); return ''; }
  if (edit) s = edit(s);
  return fill(s, p, key);
}
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
/** Текст для HTML (с экранированием). */
const te = (key, p, edit) => esc(t(key, p, edit));
/** Варианты текста через « / » (aria-label дня); ненайденный ключ попадает в window.__fcMissing, как у t(). */
const alts = (key) => { if (COPY.t[key] == null) window.__fcMissing.push(key); return (COPY.t[key] || '').split(' / '); };

const NF = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 0 });
const num = (n) => NF.format(Math.abs(Math.round(n))).replace(/[\u202F ]/g, NB);
const sgn = (n) => (Math.round(n) < 0 ? '−' : '') + num(n);
const rub = (n) => `${sgn(n)}${NB}₽`;
const srub = (n) => `${Math.round(n) > 0 ? '+' : Math.round(n) < 0 ? '−' : ''}${num(n)}${NB}₽`;
const pctOf = (rate) => String(Math.round(rate * 100));
const MON = COPY.months, WD = COPY.weekdays, NAMES = COPY.names, PAY = COPY.payouts, CH = COPY.chars;
let YEAR = 2026;
const mon = (date) => MON[+date.slice(5, 7) - 1];
/** «1 ноября»; год — только если он не 2026: «10 января 2027». */
const fdate = (date) => `${+date.slice(8, 10)}${NB}${mon(date).gen}${+date.slice(0, 4) !== YEAR ? ` ${date.slice(0, 4)}` : ''}`;
const cap1 = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const nameOf = (id) => NAMES[id] || { name: id, lc: id, acc: id };
const payw = (kind) => PAY[kind] || { cap: 'Поступление', nom: 'поступление', gen: 'поступления' };
/** Конец окна лимита трат: день выплаты, а если выплаты в горизонте нет — 31 декабря (последний день прогноза). */
const cutTill = (o) => o.payday || o.until;
/** «до зарплаты» / «до 31 декабря» — для текстов лимита трат. */
const cutGen = (o) => (o.payday ? payw(o.payout).gen : fdate(o.until));
/** Лимит трат с завтрашнего дня или с более поздней даты (окно после предыдущего минуса, C-36): тогда текст называет начало. */
const cutKey = (o, key) => (o.fromTomorrow === false ? `${key}_from` : key);
const cutP = (o) => ({ cap: num(o.cap), payday: fdate(cutTill(o)), from: fdate(o.from), until: fdate(o.until), avg: num(o.avg), payout_gen: cutGen(o) });
const cutTitle = (o, key) => t(cutKey(o, key), cutP(o));
function wdList(wds) {
  const parts = wds.map((w, i) => (i ? WD[w].datPl.replace(/^по\s+/, '') : WD[w].datPl));
  return parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(', ')} и ${parts[parts.length - 1]}`;
}
const half = (h) => (h === 'after_salary' ? 'после зарплаты' : 'после аванса'); // {half}, copy.md раздел 0

// ---------------------------------------------------------------------
// Журнал событий для метрик: window.__fcEvents (docs/04-demo-spec.md, 9.13)
// ---------------------------------------------------------------------
let counterTimer = 0;
function track(name, params = {}) {
  const e = { name, ts: new Date().toISOString(), ...params };
  EV.push(e);
  if (DEBUG) console.log('[fc]', name, params);
  if (!counterTimer) counterTimer = setTimeout(() => { counterTimer = 0; updateCounters(); }, 30);
}
// offer_shown — один раз на offer_id за одно открытие экрана (view_open / month_open)
let shownKeys = new Set();
let pendingShown = [];
const gapWarned = new Set();
let pendingGaps = [];
function newScreen() { shownKeys = new Set(); }
function queueShown(o, screen) { if (o && o.status === 'new') pendingShown.push([o, screen]); }
function flushShown() {
  for (const n of pendingGaps) {
    if (gapWarned.has(n.date)) continue;
    gapWarned.add(n.date);
    track('gap_warning_shown', { date: n.date, deficit: n.deficit, cause: n.cause });
  }
  pendingGaps = [];
  const list = pendingShown;
  pendingShown = [];
  for (const [o, screen] of list) {
    const k = `${screen}|${o.id}`;
    if (shownKeys.has(k)) continue;
    shownKeys.add(k);
    track('offer_shown', shownPayload(o, screen));
  }
}
function forgetShown(id) { for (const k of [...shownKeys]) if (k.endsWith(`|${id}`)) shownKeys.delete(k); }

// ---------------------------------------------------------------------
// Состояние: модель (S) и интерфейс (UI). Всё только в памяти.
// ---------------------------------------------------------------------
let ctx = null, S = null, O = null;
const UI = { view: 'month', month: null, filter: 'all', loading: true, failedOnce: false, foundDone: false, terms: {}, apiOpen: false, sheet: null, charForm: {}, pendingFocus: null, scoredPanel: false };
const API_JSON = JSON.parse($('bank-api').textContent); // разбирается сразу, «приходит» после имитации запроса
const CAL_JSON = JSON.parse($('calendar-2026').textContent);
YEAR = CAL_JSON.year;
const asOf = () => (ctx ? ctx.asOf : API_JSON.meta.as_of);
const isManual = () => S && S.mode === 'manual';

function recompute() { O = offers(S); }
function changed(reason) {
  recompute();
  track('forecast_update', { min_balance: Math.round(O.fc.min.balance), min_date: O.fc.min.date, gap_date: O.fc.firstNegative, reason });
  // новый прогноз — новое состояние экрана: видимые кредитные офферы пишутся в журнал заново (аудит «аккуратно», C-35)
  for (const k of [...shownKeys]) if (/\|(limit|installment):/.test(k)) shownKeys.delete(k);
}

// ---------------------------------------------------------------------
// Загрузка: имитация запроса к API банка (600–900 мс) со стеклянным скелетоном
// ---------------------------------------------------------------------
function skeletonHtml() {
  const first = API_JSON.transactions.reduce((m, x) => (x.date < m ? x.date : m), API_JSON.meta.as_of);
  return `<div class="load-h"><h2 role="status">${te('load.title')}</h2><p>${te('load.sub', { first_tx_date: fdate(first) })}</p></div>
<div class="sk sk-hero glass" aria-hidden="true"></div><div class="sk sk-card glass" aria-hidden="true"></div>
<div class="sk sk-grid glass" aria-hidden="true">${'<i></i>'.repeat(35)}</div>
<div class="sk sk-row glass" aria-hidden="true"></div><div class="sk sk-row glass" aria-hidden="true"></div>`;
}
function startLoad(reason) {
  UI.loading = true;
  const sc = $('scroll');
  sc.setAttribute('aria-busy', 'true');
  sc.setAttribute('aria-label', t('aria.loading'));
  sc.innerHTML = skeletonHtml();
  renderHeader();
  renderTabs();
  track('api_request', { source: 'bank_api' });
  const t0 = performance.now();
  setTimeout(() => {
    if (FAIL_API && !UI.failedOnce) { UI.failedOnce = true; showLoadError(); return; }
    if (!ctx) {
      ctx = buildContext(API_JSON, CAL_JSON);
      S = initialState(ctx);
      UI.month = monthKey(ctx.asOf);
      buildPanel();
    }
    S = { ...S, mode: 'api' };
    UI.loading = false;
    recompute();
    render({ flush: false });
    track('api_loaded', { ms: Math.round(performance.now() - t0), transactions: ctx.txCount });
    if (reason === 'load' || reason === 'retry') {
      newScreen();
      track('view_open', { view: UI.view });
      if (UI.view === 'month') track('month_open', { month: UI.month, from: 'load' });
    } else {
      changed('source');
      toast(t('toast.source_api'));
    }
    flushShown();
    renderPanel();
    if (isDesktop() && !UI.scoredPanel) { UI.scoredPanel = true; track('scoring_block_view', { screen: 'panel' }); }
    measureCharForms();
  }, 600 + Math.floor(Math.random() * 301));
}
function showLoadError() {
  track('api_error');
  const sc = $('scroll');
  sc.setAttribute('aria-busy', 'false');
  sc.innerHTML = `<section class="card glass alert err-card" role="alert"><h3>${te('load.error.title')}</h3><p>${te('load.error.text')}</p>
<div class="acts"><button class="btn pri" type="button" data-act="retry">${te('load.error.retry')}</button><button class="btn sec" type="button" data-act="fail-manual">${te('load.error.manual')}</button></div></section>`;
}

// ---------------------------------------------------------------------
// Общий рендер
// ---------------------------------------------------------------------
function render(opts = {}) {
  renderHeader();
  renderTabs();
  if (UI.loading || !S) return;
  const sc = $('scroll');
  const keep = opts.keepScroll ? sc.scrollTop : 0;
  const act = document.activeElement;
  const fk = opts.focus || (act && sc.contains(act) && act.dataset ? act.dataset.fk : null);
  pendingShown = [];
  pendingGaps = [];
  sc.innerHTML = UI.view === 'year' ? yearHtml() : UI.view === 'offers' ? offersHtml() : monthHtml();
  sc.setAttribute('aria-busy', 'false');
  sc.removeAttribute('aria-label');
  sc.scrollTop = keep;
  if (fk) {
    const el = sc.querySelector(`[data-fk="${CSS.escape(fk)}"]`);
    if (el) el.focus({ preventScroll: true });
  }
  if (opts.flush !== false) flushShown();
  renderPanel();
}

function renderHeader() {
  const mk = UI.month || monthKey(asOf());
  const m = +mk.slice(5, 7);
  $('hdr').dataset.view = UI.view;
  let small, title;
  if (UI.view === 'year') { small = t('hdr.year_small_year', { as_of: fdate(asOf()) }); title = t('hdr.year_title'); }
  else if (UI.view === 'offers') { small = t('hdr.offers_small'); title = t('hdr.offers_title'); }
  else { small = t('hdr.year_small'); title = t('hdr.month', { month: MON[m - 1].name }); }
  $('hdrSmall').textContent = small;
  $('hdrTitle').textContent = title;
  document.querySelector('[data-act="prev"]').disabled = UI.loading || UI.view !== 'month' || m === 1;
  document.querySelector('[data-act="next"]').disabled = UI.loading || UI.view !== 'month' || m === 12;
}
function renderTabs(squish) {
  const seg = $('seg');
  seg.dataset.v = UI.view;
  seg.setAttribute('aria-disabled', String(UI.loading));
  for (const b of seg.querySelectorAll('button')) {
    b.setAttribute('aria-pressed', String(b.dataset.v === UI.view));
    b.setAttribute('aria-disabled', String(UI.loading));
  }
  moveBlob(squish);
}
function moveBlob(squish) {
  const seg = $('seg'), blob = $('blob');
  const b = seg.querySelector(`button[data-v="${UI.view}"]`);
  if (!b) return;
  blob.style.width = `${b.offsetWidth}px`;
  blob.style.transform = `translateX(${b.offsetLeft}px)`;
  if (squish) { blob.classList.remove('squish'); void blob.offsetWidth; blob.classList.add('squish'); }
}

// ---------------------------------------------------------------------
// Названия и подписи событий
// ---------------------------------------------------------------------
function evName(e) {
  switch (e.src) {
    case 'advance': case 'salary': case 'vacation_pay': return payw(e.src).cap;
    case 'recurring': return nameOf(e.recurringId).name;
    case 'planned': return nameOf(e.billId).name;
    case 'manual': return e.name;
    case 'limit_in': return t('month.list.row.limit_in');
    case 'limit_out': return t('month.list.row.limit_out');
    case 'save_in': return t('month.list.row.save_in');
    case 'save_pay': return t('month.list.row.save_pay');
    case 'inst_pay': return t('month.list.row.inst_pay', { name: nameOf(e.billId).name });
    case 'income_save': return t('month.list.row.income_save');
    case 'insurance': return t('month.list.row.insurance');
    default: return '';
  }
}
function evNote(e) {
  const mk = monthKey(e.date);
  const shiftNote = (requested) => (requested && requested !== e.date ? ` · ${t('month.list.note.shift')}` : '');
  const req = (day) => { const { y, m } = monthParts(mk); return `${mk}-${String(Math.min(day, daysInMonth(y, m))).padStart(2, '0')}`; };
  if (e.src === 'salary') return t('month.list.note.salary', { prev_month_gen: mon(`${shiftMonth(mk, -1)}-01`).gen }) + shiftNote(e.requested || (e.hist ? req(ctx.salaryDay) : null));
  if (e.src === 'advance') {
    const w = workingDays(mk, ctx.cal);
    return t('month.list.note.advance', { h: w.firstHalf, wd: w.total }) + shiftNote(e.requested || (e.hist ? req(ctx.advanceDay) : null));
  }
  if (e.src === 'vacation_pay') return t('month.list.note.vacation_pay');
  if (e.src === 'recurring') {
    if (e.movedFrom) return t('month.list.note.moved', { old_date: fdate(e.movedFrom) });
    const st = S.recurringStatus[e.recurringId];
    return t(st === 'found' ? 'month.list.note.monthly_found' : 'month.list.note.monthly_confirmed');
  }
  if (e.src === 'planned') return t('month.list.note.semi_planned');
  if (e.src === 'manual') return t(e.freq === 'semi' ? 'month.list.note.manual_semi' : e.freq === 'once' ? 'month.list.note.manual_once' : 'month.list.note.manual_monthly');
  if (e.src === 'save_pay') return `${nameOf(e.billId).lc} · ${rub(e.info)}`;
  if (e.productId) return t('day.event.product');
  return '';
}
const shownEvent = (e) => e.src !== 'other';

// ---------------------------------------------------------------------
// Экран «Месяц»
// ---------------------------------------------------------------------
function monthHtml() {
  const mk = UI.month, cur = monthKey(ctx.asOf), past = mk < cur;
  const events = monthEvents(S, mk, O.fc).filter(shownEvent);
  let html = heroHtml(mk);
  if (isManual()) html += manualBannerHtml();
  if (!past) {
    const mv = monthView(S, mk, O);
    for (const c of mv.cards) html += needHtml(c);
    if (mv.more) html += moreHtml(mv);
    if (mv.ok) html += `<section class="card glass alert ok"><h3>${te('month.ok.title')}</h3><p>${te('month.ok.text')}</p></section>`;
  }
  html += advanceHtml(mk);
  html += calendarHtml(mk, events);
  if (!past) html += foundHtml(mk === cur);
  if (!past) html += incomeHtml(mk);
  html += listHtml(mk, events);
  html += `<section class="card glass foot"><p class="sub">${te('month.footer.text')}</p><div class="acts"><button class="btn sec" type="button" data-act="add-open" data-from="footer" data-fk="footer-add">${te('month.footer.btn')}</button></div></section>`;
  return html;
}

function monthPoints(mk) {
  const pts = O.fc.days.filter((d) => monthKey(d.date) === mk).map((d) => ({ date: d.date, balance: d.balance }));
  if (mk === monthKey(ctx.asOf)) pts.unshift({ date: ctx.asOf, balance: O.fc.opening });
  return pts;
}
function sparkSvg(pts, mk, label) {
  if (pts.length < 2) return '';
  const W = 330, H = 84, n = daysInMonth(+mk.slice(0, 4), +mk.slice(5, 7));
  const lo = Math.min(0, ...pts.map((p) => p.balance)), hi = Math.max(...pts.map((p) => p.balance), 1);
  // ось — от первого дня прогноза (в текущем месяце — от «сегодня») до конца месяца
  const d0 = +pts[0].date.slice(8, 10), span = Math.max(1, n - d0);
  const x = (date) => 4 + ((+date.slice(8, 10) - d0) / span) * (W - 8);
  const y = (b) => 6 + ((hi - b) / (hi - lo || 1)) * (H - 16);
  const line = pts.map((p, i) => `${i ? 'L' : 'M'}${x(p.date).toFixed(1)} ${y(p.balance).toFixed(1)}`).join(' ');
  const area = `${line} L${x(pts[pts.length - 1].date).toFixed(1)} ${H} L${x(pts[0].date).toFixed(1)} ${H} Z`;
  const mn = pts.reduce((a, p) => (p.balance < a.balance ? p : a), pts[0]);
  const zero = lo < 0 ? `<line x1="0" x2="${W}" y1="${y(0).toFixed(1)}" y2="${y(0).toFixed(1)}" stroke="rgba(255,154,168,.75)" stroke-dasharray="4 4"/>` : '';
  return `<svg class="spark" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="${esc(label)}"><defs><linearGradient id="sgr" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="#7FE3FF" stop-opacity=".42"/><stop offset="1" stop-color="#7FE3FF" stop-opacity="0"/></linearGradient></defs>${zero}<path d="${area}" fill="url(#sgr)"/><path d="${line}" fill="none" stroke="#7FE3FF" stroke-width="2.5" stroke-linejoin="round" vector-effect="non-scaling-stroke"/><circle cx="${x(mn.date).toFixed(1)}" cy="${y(mn.balance).toFixed(1)}" r="4.5" fill="${mn.balance < 0 ? '#FF9AA8' : '#fff'}"/></svg>`;
}
function acceptedList() {
  const parts = [];
  for (const p of S.products) {
    if (p.type === 'limit') parts.push(`лимит до ${fdate(p.payday)}`);
    else if (p.type === 'move') parts.push(`перенос: ${nameOf(p.recurringId).lc}${NB}— ${fdate(p.to)}`);
    else if (p.type === 'cut') parts.push(`траты до ${num(p.cap)}${NB}₽ в день`);
    else if (p.type === 'installment') parts.push(`рассрочку на ${nameOf(p.billId).acc}`);
    else if (p.type === 'savings') parts.push(`копилку на ${nameOf(p.billId).acc}`);
    else if (p.type === 'income_savings') parts.push(`${num(p.amount)}${NB}₽ из отпускных на накопительный счёт`);
  }
  return parts.join(', ');
}
function heroHtml(mk) {
  const cur = monthKey(ctx.asOf);
  const src = isManual() ? t('month.hero.source_manual') : t('month.hero.source', { as_of: fdate(ctx.asOf) });
  const srcLine = `<p class="src"><i aria-hidden="true"></i>${esc(src)}</p>`;
  if (mk < cur) return `<section class="card glass hero"><div class="lbl">${te('month.hero.end_label')}</div><div class="big">—</div><p class="sub">${te('month.hero.past', { as_of: fdate(ctx.asOf) })}</p>${srcLine}</section>`;
  const pts = monthPoints(mk);
  const mn = pts.reduce((a, p) => (p.balance < a.balance ? p : a), pts[0]);
  const last = pts[pts.length - 1];
  const top = mk === cur
    ? `<div class="lbl">${te('month.hero.now_label')}</div><div class="big">${rub(O.fc.opening)}</div>`
    : `<div class="lbl">${te('month.hero.end_label')}</div><div class="big ${last.balance < 0 ? 'neg' : ''}">${rub(last.balance)}</div>`;
  const minTxt = t('month.hero.min', { month_prep: mon(`${mk}-01`).prep, min: sgn(mn.balance), min_date: fdate(mn.date) });
  const chart = sparkSvg(pts, mk, t('aria.chart', { month_gen: mon(`${mk}-01`).gen, min: sgn(mn.balance), min_date: fdate(mn.date) }));
  const accList = isManual() ? '' : acceptedList();
  const withList = accList ? `<p class="sub" style="margin-top:6px">${te('month.hero.with', { accepted_list: accList })}</p>` : '';
  return `<section class="card glass hero">${top}<p class="sub ${mn.balance < 0 ? 'neg' : ''}">${esc(minTxt)}</p>${chart}${srcLine}${withList}</section>`;
}
function manualBannerHtml() {
  return `<section class="card glass alert info"><h3>${te('manual.banner.title')}</h3><p>${te('manual.banner.text')}</p><div class="acts"><button class="btn pri" type="button" data-act="add-open" data-from="manual_banner">${te('manual.banner.add')}</button><button class="btn sec" type="button" data-act="source" data-v="api">${te('manual.banner.back')}</button></div></section>`;
}
const gid = (id) => `g-${id.replace(/[^a-z0-9]+/gi, '-')}`;
function btn(cls, act, o, label, extra = '') {
  return `<button class="btn ${cls}" type="button" data-act="${act}" data-id="${esc(o.id)}" data-fk="${act}|${esc(o.id)}"${extra}>${label}</button>`;
}
function whyHtml(o, screen) {
  if (!o) return '';
  const id = `why-${screen}-${o.id.replace(/[^a-z0-9]+/gi, '-')}`;
  return `<button class="lnk" type="button" data-act="why" data-id="${esc(o.id)}" data-screen="${screen}" aria-expanded="false" aria-controls="${id}" aria-label="${esc(t('aria.why', { title: offerTitle(o) }))}" data-fk="why|${screen}|${esc(o.id)}">${te('common.why')}</button><p class="why" id="${id}" hidden>${esc(whyText(o))}</p>`;
}

function needHtml(c) {
  if (!c.need) return statusCardHtml(c);
  if (c.need.trigger === 'big_payment') return bigHtml(c);
  if (c.need.cause === 'savings') return savingsGapHtml(c);
  return gapHtml(c);
}
function acceptedBlocks(list) {
  return list.map((p) => {
    const pw = payw(p.payout);
    let title = '', text = '', b = '';
    if (p.type === 'limit') {
      const m = minBetween(O.fc, p.date, addDays(p.payday, -1));
      title = t('month.gap.accepted.limit.title', { limit: num(p.limit), payday: fdate(p.payday) });
      text = t('month.gap.accepted.limit.text', { payday: fdate(p.payday), payout_gen: pw.gen, limit: num(p.limit), cost: num(p.cost), min_after: sgn(m ? m.balance : 0) });
      b = t('month.gap.accepted.limit.btn');
    } else if (p.type === 'move') {
      title = t('month.gap.accepted.move.title', { name: nameOf(p.recurringId).name, new_date: fdate(p.to) });
      text = t('month.gap.accepted.move.text');
      b = t('month.gap.accepted.move.btn', { old_date: fdate(p.from) });
    } else if (p.type === 'cut') {
      const m = minBetween(O.fc, p.from, p.until);
      title = cutTitle(p, 'month.gap.accepted.cut.title');
      text = t('month.gap.accepted.cut.text', { min_after: sgn(m ? m.balance : 0) });
      b = t('month.gap.accepted.cut.btn');
    } else if (p.type === 'installment') {
      title = t('month.big.accepted.inst.title', { months: p.months, monthly: num(p.monthly) });
      text = t('month.big.accepted.inst.text', { date: fdate(p.date), amount: num(p.amount), first_date: fdate(p.first_date), last_date: fdate(p.last_date), overpay: num(p.overpay) });
      b = t('month.big.accepted.inst.btn');
    } else if (p.type === 'savings') {
      title = t('month.big.accepted.save.title', { name_acc: nameOf(p.billId).acc, per: num(p.per) });
      // взносы не набирают всю сумму (после «Откладывать по …»): сколько оплатит копилка и сколько карта — как в aria-label дня
      const saved = p.per * p.dates.length;
      text = saved < p.amount
        ? t('month.big.accepted.save.text_partial', { per: num(p.per), date: fdate(p.date), saved: num(saved + p.interest), interest: num(p.interest), rest: num(p.amount - saved - p.interest) })
        : t('month.big.accepted.save.text', { date: fdate(p.date), interest: num(p.interest) });
      b = t('month.big.accepted.save.btn');
    } else return '';
    return `<div class="done"><h4>${esc(title)}</h4><p>${esc(text)}</p><div class="acts"><button class="btn sec" type="button" data-act="offer-cancel" data-id="${esc(p.id)}" data-fk="offer-cancel|${esc(p.id)}">${esc(b)}</button></div></div>`;
  }).join('');
}
function statusCardHtml(c) {
  return `<section class="card glass alert ok" id="${gid(c.id)}" data-group="${esc(c.id)}" tabindex="-1"><div class="vars" style="margin-top:0">${acceptedBlocks(c.products)}</div></section>`;
}
function variantHtml(v, need, cls, screen) {
  queueShown(v, screen);
  const pw = payw(v.payout || (need && need.payout));
  if (v.type === 'limit') {
    if (v.status === 'hidden') return `<div class="var"><p>${te('month.gap.limit.hidden')}</p><div class="acts">${btn('sec', 'offer-restore', v, te('month.gap.limit.restore'))}</div></div>`;
    // лимит меньше дефицита минус не закрывает — тогда без «остаток не уйдёт в минус»
    return `<div class="var"><h4>${te('month.gap.limit.title', { limit: num(v.limit), payday: fdate(v.payday) })}</h4>
<p>${te(v.partial ? 'month.gap.limit.text_partial' : 'month.gap.limit.text', { payout_gen: pw.gen, payday: fdate(v.payday), limit: num(v.limit) })}</p>
${v.partial ? `<p>${te(v.partialWhy === 'savings' ? 'month.gap.limit.partial_save' : 'month.gap.limit.partial', { limit: num(v.limit), deficit: num(v.deficit) })}</p>` : ''}
<p class="cost">${te('month.gap.limit.cost', { cost: num(v.cost), days: v.days, rate: pctOf(v.rate) })}</p>
<div class="acts">${btn(cls, 'offer-open', v, te('month.gap.limit.btn', { limit: num(v.limit) }), ` data-screen="${screen}"`)}${btn('sec', 'offer-decline', v, te('common.not_now'), ` data-screen="${screen}"`)}</div></div>`;
  }
  if (v.type === 'move') {
    const r = nameOf(v.recurringId);
    return `<div class="var"><h4>${te('month.gap.move.title', { name_acc: r.acc, new_date: fdate(v.to) })}</h4>
<p>${te('month.gap.move.text', { name: r.name })}</p>${v.partial ? `<p class="eff bad">${te('month.gap.move.partial', { min_after: sgn(v.minAfter) })}</p>` : ''}
<div class="acts">${btn(cls, 'offer-apply', v, te('month.gap.move.btn', { new_date: fdate(v.to) }), ` data-screen="${screen}"`)}</div></div>`;
  }
  if (v.type === 'cut') {
    return `<div class="var"><h4>${esc(cutTitle(v, 'month.gap.cut.title'))}</h4>
<p>${te('month.gap.cut.text', cutP(v))}</p>
<div class="acts">${btn(cls, 'offer-apply', v, te('month.gap.cut.btn', { cap: num(v.cap) }), ` data-screen="${screen}"`)}</div></div>`;
  }
  if (v.type === 'installment') {
    const tm = termsOf(v);
    if (v.status === 'hidden') return `<div class="var"><p>${te('month.big.inst.hidden')}</p><div class="acts">${btn('sec', 'offer-restore', v, te('month.big.inst.restore'))}</div></div>`;
    return `<div class="var"><h4>${te('month.big.inst.title', { months: tm.months, monthly: num(tm.monthly) })}</h4>
<p>${te('month.big.inst.text', { amount: num(v.amount), date: fdate(v.date), first_date: fdate(tm.first_date) })}</p>
<p class="cost">${te('month.big.inst.cost', { overpay: num(tm.overpay), rate: pctOf(v.rate) })}</p>
<div class="acts">${btn(cls, 'offer-open', v, te('month.big.inst.btn', { amount: num(v.amount) }), ` data-screen="${screen}"`)}${btn('sec', 'offer-decline', v, te('common.not_now'), ` data-screen="${screen}"`)}</div></div>`;
  }
  if (v.type === 'savings') {
    return `<div class="var"><h4>${te('month.big.save.title', { per: num(v.per) })}</h4>
<p>${te('month.big.save.text', { n: v.n, date: fdate(v.date), amount: num(v.per * v.n) })}</p>
<p class="eff ${v.effect.ok ? '' : 'bad'}">${esc(saveEffect(v))}</p>
<p class="cost free">${te('month.big.save.cost', { interest: num(v.interest), save_rate: pctOf(v.rate) })}</p>
<div class="acts">${btn(cls, 'offer-open', v, te('month.big.save.btn', { per: num(v.per) }), ` data-screen="${screen}"`)}</div></div>`;
  }
  if (v.type === 'savings_reduce') {
    return `<div class="var"><h4>${te('month.savings_gap.reduce.title', { per_safe: num(v.per_safe) })}</h4>
<p>${esc(reduceText(v))}</p>
<div class="acts">${btn(cls, 'offer-apply', v, te('month.savings_gap.reduce.btn', { per_safe: num(v.per_safe) }), ` data-screen="${screen}"`)}</div></div>`;
  }
  if (v.type === 'savings_cancel') {
    return `<div class="var"><h4>${te('month.savings_gap.cancel.title')}</h4><p>${te('month.savings_gap.cancel.text')}</p>
<div class="acts">${btn(cls, 'offer-apply', v, te('month.savings_gap.cancel.btn'), ` data-screen="${screen}"`)}</div></div>`;
  }
  return '';
}
/** Эффект копилки на прогноз: «в плюсе» — только если минуса нет совсем; если минус есть и без копилки — так и сказано. */
function saveEffect(o) {
  if (!o.effect.ok) return t('savings.effect_bad', { effect_date: fdate(o.effect.date) });
  return o.effect.left ? t('savings.effect_ok_left', { left_date: fdate(o.effect.left) }) : t('savings.effect_ok');
}
/** «Откладывать по {per_safe} ₽»: «минуса не будет» — только если после уменьшения взноса в прогнозе нет дней с минусом (C-18). */
function reduceText(o) {
  const p = { date: fdate(o.billDate), saved: num(o.saved), amount: num(o.billAmount) };
  return o.leftNegative ? t('month.savings_gap.reduce.text_left', { ...p, left_date: fdate(o.leftNegative) }) : t('month.savings_gap.reduce.text', p);
}
function variantsHtml(c, screen = 'month') {
  if (!c.variants.length) return '';
  // основной стиль — у первого бесплатного варианта; кредит не выделяется ярче бесплатных (9.2.4, C-37)
  const pri = c.variants.find((v) => v.status === 'new' && v.kind !== 'credit');
  const items = c.variants.map((v) => variantHtml(v, c.need, v === pri ? 'pri' : 'sec', screen)).join('');
  return `<div class="vars"><h4>${te('month.gap.variants')}</h4>${items}</div>`;
}
function gapHtml(c) {
  const n = c.need;
  pendingGaps.push(n);
  const pw = payw(n.payout);
  const text = n.payday
    ? t('month.gap.text', { gap_date: fdate(n.date), min: sgn(n.min.balance), min_date: fdate(n.min.date), payout: pw.nom, payday: fdate(n.payday) })
    : t('month.gap.text', { gap_date: fdate(n.date), min: sgn(n.min.balance), min_date: fdate(n.min.date) }, (s) => s.replace(/, \{payout\} придёт \{payday\}/, ''));
  let html = `<section class="card glass alert" id="${gid(n.id)}" data-group="${esc(n.id)}" tabindex="-1"><h3>${te('month.gap.title')}</h3><p>${esc(text)}</p>`;
  if (c.accepted.length) html += `<div class="vars">${acceptedBlocks(c.accepted.filter((p) => S.products.some((x) => x.id === p.id)))}</div>`;
  html += variantsHtml(c);
  if (!n.payday) html += `<p class="eff">${te('month.gap.no_payday')}</p>`;
  // если бесплатных вариантов нет совсем, одна строка no_free (в ней и оценка снижения трат), иначе — отдельная строка про траты
  if (n.cutInfo && !n.cutInfo.available && !n.noFree && !isManual()) html += `<p class="eff">${esc(cutUnavailable(n.cutInfo))}</p>`;
  if (n.noFree && !isManual()) html += `<p class="eff">${esc(noFreeText(n))}</p>`;
  if (!c.slot && n.creditOfferId) html += `<div><button class="lnk" type="button" data-act="goto-offers" data-group="${esc(n.id)}">${te('month.all_variants')}</button></div>`;
  html += whyHtml(c.variants.find((v) => v.status === 'new'), 'month');
  return `${html}</section>`;
}
/** «До {выплаты} {даты} не хватит {deficit} ₽» у крупного платежа; если выплаты в горизонте нет — без хвоста про выплату. */
function bigShort(key, n) {
  const p = { payout_gen: payw(n.payout).gen, next_payday: n.payday ? fdate(n.payday) : '', deficit: num(n.deficit) };
  return n.payday ? t(key, p) : t(key, p, (s) => s.replace(/ до \{payout_gen\} \{next_payday\}/, ''));
}
function bigHtml(c) {
  const n = c.need, b = n.bill, nm = nameOf(b.id);
  let html =`<section class="card glass alert soft" id="${gid(n.id)}" data-group="${esc(n.id)}" tabindex="-1"><h3>${te('month.big.title', { date: fdate(b.date), name_lc: nm.lc, amount: num(b.amount) })}</h3>`;
  html += n.deficit > 0 ? `<p>${esc(bigShort('month.big.text_short', n))}</p>` : `<p>${te('month.big.text_ok')}</p>`;
  if (b.prev) html += `<p class="sub">${te('month.big.source', { prev_date: fdate(b.prev.date), prev_amount: num(b.prev.amount) })}</p>`;
  if (c.accepted.length) html += `<div class="vars">${acceptedBlocks(c.accepted.filter((p) => S.products.some((x) => x.id === p.id)))}</div>`;
  html += variantsHtml(c);
  if (n.noSave && !isManual()) html += `<p class="eff">${te('month.big.save.none')}</p>`;
  // у крупного платежа ссылка в «Предложения» есть всегда (9.2.4)
  if (!isManual()) html += `<div><button class="lnk" type="button" data-act="goto-offers" data-group="${esc(n.id)}">${te('month.all_variants')}</button></div>`;
  html += whyHtml(c.variants.find((v) => v.status === 'new'), 'month');
  return `${html}</section>`;
}
/** Снижение трат минус не закрывает: оценка при 300 ₽ в день с начала окна (C-4, C-36). */
const cutUnavailable = (ci) => t('month.gap.cut.unavailable', { min_after: sgn(ci.minAfter), from: fdate(ci.from) });
/** Вариантов без кредита нет — значит, и кредита нет (C-17); оценка снижения трат — в той же строке. Без выплаты в горизонте про кредит уже сказано в no_payday. */
const noFreeText = (n) => (n && n.cutInfo ? t(n.payday ? 'month.gap.no_free' : 'month.gap.no_free_nopay', { min_after: sgn(n.cutInfo.minAfter), from: fdate(n.cutInfo.from) }) : '');
function savingsGapHtml(c) {
  const n = c.need;
  pendingGaps.push(n);
  const sav = S.products.find((p) => p.id === n.savingsId);
  let html = `<section class="card glass alert" id="${gid(n.id)}" data-group="${esc(n.id)}" tabindex="-1"><h3>${te('month.savings_gap.title', { gap_date: fdate(n.date) })}</h3>
<p>${te('month.savings_gap.text', { per: num(sav ? sav.per : 0), gap_date: fdate(n.date) })}</p>`;
  html += variantsHtml(c);
  if (n.cutInfo && !n.cutInfo.available) html += `<p class="eff">${esc(cutUnavailable(n.cutInfo))}</p>`;
  const why = c.variants.find((v) => v.status === 'new');
  html += why ? whyHtml({ ...why, whyKey: 'savings_gap', per: sav ? sav.per : 0 }, 'month') : '';
  return `${html}</section>`;
}
function moreHtml(mv) {
  const byMonth = new Map();
  for (const n of mv.moreNeeds) { const mk = monthKey(n.date); byMonth.set(mk, (byMonth.get(mk) || 0) + 1); }
  // в ручном режиме «Предложений» нет — без ссылки на них (как в листе дня, C-42)
  const manual = isManual();
  return [...byMonth].map(([mk, cnt]) => `<section class="card glass alert soft"><p>${te('month.more_gaps', { n: cnt, month_prep: mon(`${mk}-01`).prep }, manual ? (s) => s.replace(/ Подробности.*$/, '') : undefined)}</p>${manual ? '' : `<div class="acts"><button class="btn sec" type="button" data-act="goto-offers">${te('month.more_gaps.btn')}</button></div>`}</section>`).join('');
}
function advanceHtml(mk) {
  const s = settingsOf(S);
  const g = { cal: ctx.cal, gross: s.gross, ndfl: ctx.ndfl };
  const w = workingDays(mk, ctx.cal);
  const a = advance(mk, g);
  const share = w.firstHalf / w.total;
  const pd = payDate(mk, s.advanceDay, ctx.cal);
  const { y, m } = monthParts(mk);
  const reqDay = Math.min(s.advanceDay, daysInMonth(y, m));
  const R = 24, C = 2 * Math.PI * R;
  const pct = Math.round(share * 100);
  // «50 %» — с неразрывным пробелом, как во всех текстах (copy.md, раздел 0); 12 px помещается во внутренний круг 42 px
  const ring = `<svg class="ring" viewBox="0 0 58 58" role="img" aria-label="${esc(t('aria.ring', { pct }))}"><circle cx="29" cy="29" r="${R}" fill="none" stroke="rgba(255,255,255,.16)" stroke-width="6"/><circle cx="29" cy="29" r="${R}" fill="none" stroke="#7FE3FF" stroke-width="6" stroke-linecap="round" stroke-dasharray="${(C * share).toFixed(1)} ${C.toFixed(1)}" transform="rotate(-90 29 29)"/><text x="29" y="33" text-anchor="middle" font-size="12" font-weight="800" fill="#F4F7FF">${pct}${NB}%</text></svg>`;
  let line = t('month.advance.share', { h: w.firstHalf, wd: w.total });
  if (m > 1) {
    const prev = shiftMonth(mk, -1);
    const diff = a - advance(prev, g);
    if (Math.abs(diff) >= 100) line += ` ${t(diff < 0 ? 'month.advance.less' : 'month.advance.more', { diff: num(Math.abs(diff)), prev_month_prep: mon(`${prev}-01`).prep })}`;
  }
  if (+pd.slice(8, 10) !== reqDay) line += ` ${t('month.advance.shift', { req: reqDay, pd: +pd.slice(8, 10) })}`;
  return `<section class="card glass avans">${ring}<div><h3>${te('month.advance.title', { pd: +pd.slice(8, 10), month_gen: mon(pd).gen, advance: num(a) })}</h3><p>${esc(line)}</p></div></section>`;
}

// --- сетка: характер дня под числом (9.3) ---
function charLines(key) {
  const c = CH[key];
  if (!c) return [];
  return UI.charForm[key] === 'fallback' ? c.fallback : c.grid;
}
/** Легенда подписи (copy.md, раздел 4) — той же формой, что в сетке: при запасной «счёт» легенда пишет «счёт от 5 000 ₽» (C-20). */
function legendOf(key) {
  const c = CH[key];
  if (!c) return '';
  return UI.charForm[key] === 'fallback' ? c.legend.replace(c.grid.join(' '), c.fallback.join(' ')) : c.legend;
}
function charFull(info) {
  const c = CH[info.char.key];
  if (info.char.key === 'payout') return fill(c.full[0], { payout: payw(info.payout.src).nom });
  if (info.char.key === 'off') return info.holiday ? c.full[1] || c.full[0] : c.full[0];
  return c.full[0];
}
/** Оплата крупного платежа из копилки: сам платёж и что вернётся на карту (или сколько доплатить с карты). */
function savePayAria(e) {
  const a = alts('aria.day.save_pay');
  const p = { name_lc: nameOf(e.billId).lc, amount: num(e.info), back: num(e.amount), saved: num(e.saved + e.interest), card: num(e.amount) };
  if (e.amount < 0) return fill(a[2], p, 'aria.day.save_pay');
  return fill(e.saved > e.info ? a[1] : a[0], p, 'aria.day.save_pay');
}
function dayAria(info) {
  const d = info.date, w = WD[weekday(d)];
  const ev = alts('aria.day.events');
  const parts = info.events.filter((e) => e.amount !== 0 || e.src === 'inst_pay').map((e) => {
    if (e.src === 'save_pay') return savePayAria(e);
    if (e.src === 'inst_pay') return t('aria.day.inst_pay', { name_lc: nameOf(e.billId).lc, amount: num(e.info) });
    if (e.dir === 'in' || (e.dir === 'info' && e.amount > 0)) return fill(ev[0], { payout: PAY[e.src] ? payw(e.src).nom : evName(e).toLowerCase(), amount: num(e.amount) });
    if (e.src === 'recurring' && e.status === 'found') return fill(ev[2], { name_lc: nameOf(e.recurringId).lc, amount: num(e.amount) });
    return fill(ev[1], { name_lc: e.src === 'recurring' ? nameOf(e.recurringId).lc : e.src === 'planned' ? nameOf(e.billId).lc : evName(e).toLowerCase(), amount: num(e.amount) });
  });
  const fcs = alts('aria.day.forecast');
  const fcTxt = info.future && info.balance != null ? fill(info.balance < 0 ? fcs[1] : fcs[0], { balance: sgn(info.balance) }) : fcs[2];
  return t('aria.day', { d: +d.slice(8, 10), month_gen: mon(d).gen, weekday: w.name, char_full: charFull(info), events: parts.length ? parts.join('; ') : ev[3], forecast: fcTxt });
}
function calendarHtml(mk, events) {
  const days = monthDays(mk);
  const lead = weekday(days[0]);
  let grid = '<span aria-hidden="true"></span>'.repeat(lead);
  for (const d of days) {
    const info = dayInfo(S, d, O.fc, events);
    const key = info.char.key;
    const cls = ['day'];
    if (info.off) cls.push('off');
    if (d === ctx.asOf) cls.push('today');
    if (key === 'short') cls.push('red');
    const dots = info.events.filter((e) => e.amount !== 0).slice(0, 3).map((e) => `<i class="dot ${e.amount > 0 ? 'in' : e.src === 'recurring' && e.status === 'found' ? 'sg' : 'out'}"></i>`).join('');
    const lines = charLines(key);
    const lab = lines.length ? `<span class="cl c-${key}" aria-hidden="true">${lines.map((l) => `<span>${esc(l)}</span>`).join('')}</span>` : '';
    grid += `<button class="${cls.join(' ')}" type="button" data-act="day" data-date="${d}" data-char="${key}" data-fk="day|${d}" aria-label="${esc(dayAria(info))}"${d === ctx.asOf ? ' aria-current="date"' : ''}><span class="dn" aria-hidden="true">${+d.slice(8, 10)}</span><span class="dots" aria-hidden="true">${dots}</span>${lab}</button>`;
  }
  const wk = (COPY.t['cal.weekdays'] || '').split(' · ').map((w) => `<span>${esc(w)}</span>`).join('');
  const dl = (COPY.t['cal.legend.dots'] || '').split(' · ');
  const order = ['quiet', 'busy', 'payout', 'payment', 'off', 'short'];
  const legend = `<div class="legend"><span><i class="dot in"></i>${esc(dl[0] || '')}</span><span><i class="dot out"></i>${esc(dl[1] || '')}</span><span><i class="dot sg"></i>${esc(dl[2] || '')}</span></div>
<div class="legend">${order.map((k) => `<span class="c-${k}"><b>${esc(legendOf(k))}</b></span>`).join('')}</div><p class="legend-t">${te('cal.legend.title')}</p>`;
  return `<section class="card glass cal" aria-label="${esc(`${MON[+mk.slice(5, 7) - 1].name} ${mk.slice(0, 4)}`)}"><div class="wk" aria-hidden="true">${wk}</div><div class="grid">${grid}</div>${legend}</section>`;
}

// --- «Банк нашёл регулярные платежи» ---
function foundHtml(isCurrent) {
  if (isManual()) return isCurrent ? `<section class="card glass"><p class="sub">${te('manual.found_empty')}</p></section>` : '';
  const found = ctx.recurring.filter((r) => S.recurringStatus[r.id] === 'found');
  if (!found.length) return UI.foundDone ? `<section class="card glass alert ok"><p>${te('found.done')}</p></section>` : '';
  const cards = found.map((r) => {
    const nm = nameOf(r.id);
    const last3 = r.dates.slice(-3).map(fdate);
    return `<section class="card glass sg-card"><div class="sg-ic" aria-hidden="true">${esc(nm.name[0])}</div><div>
<h3>${te('found.card.title', { name: nm.name, day: r.day, amount: num(r.amount) })}</h3>
<span class="chip ${r.confidence === 'regular' ? 'ac' : 'wr'}">${te(r.confidence === 'regular' ? 'found.chip.regular' : 'found.chip.likely')}</span>
<p>${te('found.proof', { count: r.count, d1: last3[0], d2: last3[1], d3: last3[2] })}</p>
<div class="acts"><button class="btn pri" type="button" data-act="rec-confirm" data-id="${r.id}" data-fk="rec-confirm|${r.id}">${te('found.confirm')}</button><button class="btn sec" type="button" data-act="rec-hide" data-id="${r.id}" data-fk="rec-hide|${r.id}">${te('found.hide')}</button></div></div></section>`;
  }).join('');
  return `<h2 class="sect">${te('found.title')}</h2><p class="sect-sub">${te('found.sub')}</p>${cards}`;
}
function incomeHtml(mk) {
  if (isManual()) return '';
  const g = O.groups.find((x) => x.trigger === 'income' && monthKey(x.date) === mk);
  if (!g) return '';
  const n = g.offers.filter((o) => o.status === 'new').length;
  return `<section class="card glass alert info"><h3>${te('month.income.title', { date: fdate(g.date), payout: payw('vacation_pay').nom, amount: num(g.income.amount) })}</h3>
<p>${te('month.income.text', { n })}</p><div class="acts"><button class="btn sec" type="button" data-act="goto-offers" data-group="${esc(g.id)}">${te('month.income.btn')}</button></div></section>`;
}
function rowHtml(e, withDate = true) {
  const amountTxt = e.src === 'inst_pay' ? `<div class="a mut">${rub(e.info)}</div>` : `<div class="a ${e.amount > 0 ? 'pos' : ''}">${srub(e.amount)}</div>`;
  const d = withDate ? `<div class="d"><b>${+e.date.slice(8, 10)}</b><small>${esc(WD[weekday(e.date)].short)}</small></div>` : '';
  const note = evNote(e);
  return `<div class="row">${d}<div class="t"><div>${esc(evName(e))}</div>${note ? `<small>${esc(note)}</small>` : ''}</div>${amountTxt}</div>`;
}
function listHtml(mk, events) {
  const rows = events.filter((e) => e.src && evName(e));
  if (!rows.length) return '';
  return `<h2 class="sect">${te('month.list.title', { month_gen: mon(`${mk}-01`).gen })}</h2><section class="card glass rows">${rows.map((e) => rowHtml(e)).join('')}</section>`;
}

// ---------------------------------------------------------------------
// Вкладка «Год»
// ---------------------------------------------------------------------
function yearHtml() {
  const rows = yearRows(S, O.fc);
  let html = `<section class="card glass"><div class="lbl">${te('year.intro.title')}</div><p class="sub" style="margin-top:4px">${te('year.intro.text')}</p></section><section class="card glass rows">`;
  for (const r of rows) {
    const name = MON[+r.month.slice(5, 7) - 1].name;
    let small = t('year.row.advance', { advance: num(r.advance), h: r.wd.firstHalf, wd: r.wd.total });
    for (const b of r.big) {
      if (b.kind === 'bill') small += ` ${t('year.row.big', { name_lc: nameOf(b.id).lc, amount: num(b.amount) })}`;
      else if (b.kind === 'vacation_pay') small += ` ${t('year.row.vacation_pay', { income: num(b.amount) })}`;
      else if (b.kind === 'vacation') small += ` ${t('year.row.vacation', { vac_from: fdate(b.date) })}`;
    }
    for (const p of r.products) {
      if (p.type === 'limit') small += ` ${t('year.row.limit', { payday: fdate(p.payday) })}`;
      if (p.type === 'installment') small += ` ${t('year.row.inst', { monthly: num(p.monthly), first_month_gen: mon(p.first_date).gen })}`;
      if (p.type === 'savings') small += ` ${t('year.row.save', { per: num(p.per) })}`;
    }
    const chip = r.past ? `<span class="chip na">${te('year.chip.history')}</span>` : `<span class="chip ${r.min.balance < 0 ? 'bad' : 'ok'}">${te('year.chip.min', { min: sgn(r.min.balance) })}</span>`;
    const aria = t('aria.year_row', { month: name, advance: num(r.advance), min: r.min ? sgn(r.min.balance) : '' }, r.past ? (s) => s.replace(/, минимум прогноза \{min\}[^.]*/, '') : undefined);
    html += `<button class="yr" type="button" data-act="year-month" data-month="${r.month}" data-fk="yr|${r.month}" aria-label="${esc(aria)}"><span class="n">${esc(name)}</span><span class="b"><span class="bar"><i style="width:${Math.min(100, r.share * 160).toFixed(0)}%"></i></span><small>${esc(small)}</small></span>${chip}</button>`;
  }
  return `${html}</section><p class="foot-note">${te('year.horizon')}</p>`;
}

// ---------------------------------------------------------------------
// Вкладка «Предложения»
// ---------------------------------------------------------------------
const CHIP = { credit: 'offers.chip.credit', savings: 'offers.chip.savings', partner: 'offers.chip.partner', advice: 'offers.chip.advice' };
function termsOf(o) {
  if (o.type !== 'installment') return o;
  if (o.status === 'accepted') return o;
  const m = UI.terms[o.id] || o.months;
  return { ...o.terms[m], months: m };
}
function offerTitle(o) {
  const tm = termsOf(o);
  switch (o.type) {
    case 'limit': return t('offer.limit.feed.title', { limit: num(o.limit), payday: fdate(o.payday) });
    case 'move': return t('offer.move.feed.title', { name_acc: nameOf(o.recurringId).acc, new_date: fdate(o.to) });
    case 'cut': return cutTitle(o, 'offer.cut.feed.title');
    case 'installment': return t('offer.inst.feed.title', { amount: num(o.amount), months: tm.months, monthly: num(tm.monthly) });
    case 'savings': return t('offer.save.feed.title', { name_acc: nameOf(o.billId).acc, per: num(o.per) });
    case 'savings_reduce': return t('month.savings_gap.reduce.title', { per_safe: num(o.per_safe) });
    case 'savings_cancel': return t('month.savings_gap.cancel.title');
    case 'insurance': return t('offer.insurance.feed.title', { trip_days: o.tripDays });
    case 'travel_cashback': return t('offer.travel.feed.title', { pct: o.pct });
    case 'fx': return t('offer.fx.feed.title');
    case 'income_savings': return t('offer.income_save.feed.title', { amount: num(o.amount) });
    case 'busy_cashback': return t('offer.busy.feed.title', { pct: o.pct, weekday_dat_pl: wdList(o.weekdays) });
    default: return '';
  }
}
function feedText(o) {
  const tm = termsOf(o);
  const pw = payw(o.payout);
  switch (o.type) {
    case 'limit': return [o.partial ? t(o.partialWhy === 'savings' ? 'offer.limit.feed.text_partial_save' : 'offer.limit.feed.text_partial', { limit: num(o.limit), deficit: num(o.deficit) }) : t('offer.limit.feed.text', { payout_gen: pw.gen }), t('offer.limit.feed.cost', { cost: num(o.cost), days: o.days, rate: pctOf(o.rate) })];
    case 'move': return [t('offer.move.feed.text'), t('offer.move.feed.cost')];
    case 'cut': return [t('offer.cut.feed.text', cutP(o)), t('offer.cut.feed.cost')];
    case 'installment': return [t('offer.inst.feed.text', { amount: num(o.amount), date: fdate(o.date), first_date: fdate(tm.first_date) }), t('offer.inst.feed.cost', { overpay: num(tm.overpay), rate: pctOf(o.rate) })];
    case 'savings': return [`${t('offer.save.feed.text', { n: o.n, date: fdate(o.date), amount: num(o.per * o.n) })} ${o.effect ? saveEffect(o) : ''}`.trim(), t('offer.save.feed.cost', { interest: num(o.interest), save_rate: pctOf(o.rate) })];
    case 'savings_reduce': return [reduceText(o), t('common.free')];
    case 'savings_cancel': return [t('month.savings_gap.cancel.text'), t('common.free')];
    case 'insurance': return [t('offer.insurance.feed.text', { vac_from: fdate(o.vacFrom), vac_to: fdate(o.vacTo) }), t('offer.insurance.feed.cost', { price: num(o.price) })];
    case 'travel_cashback': return [t('offer.travel.feed.text', { travel_month_prep: mon(`${o.travelMonth}-01`).prep, cashback: num(o.cashback) }), t('offer.travel.feed.cost', { pct: o.pct })];
    case 'fx': return [t('offer.fx.feed.text'), t('offer.fx.feed.cost')];
    case 'income_savings': return [t('offer.income_save.feed.text', { next_payday: o.nextPayday ? fdate(o.nextPayday) : '' }), t('offer.income_save.feed.cost', { interest: num(o.interest), save_rate: pctOf(ctx.saveAccount.rate) })];
    case 'busy_cashback': return [t('offer.busy.feed.text', { median: num(o.median), cashback: num(o.cashback) }), t('offer.busy.feed.cost', { pct: o.pct })];
    default: return ['', ''];
  }
}
function acceptLabel(o) {
  const tm = termsOf(o);
  switch (o.type) {
    case 'limit': return t('offer.limit.accept', { limit: num(o.limit) });
    case 'move': return t('offer.move.btn', { new_date: fdate(o.to) });
    case 'cut': return t('offer.cut.btn', { cap: num(o.cap) });
    case 'installment': return t('offer.inst.accept', { amount: num(o.amount), months: tm.months });
    case 'savings': return t('offer.save.accept', { per: num(o.per) });
    case 'savings_reduce': return t('month.savings_gap.reduce.btn', { per_safe: num(o.per_safe) });
    case 'savings_cancel': return t('month.savings_gap.cancel.btn');
    case 'insurance': return t('offer.insurance.accept', { price: num(o.price) });
    case 'travel_cashback': return t('offer.travel.accept', { pct: o.pct });
    case 'fx': return t('offer.fx.accept', { remind_date: fdate(o.remindDate) });
    case 'income_savings': return t('offer.income_save.accept', { amount: num(o.amount) });
    case 'busy_cashback': return t('offer.busy.accept', { pct: o.pct });
    default: return '';
  }
}
const isAdvice = (o) => o.kind === 'advice';
function groupHead(g) {
  const n = g.need;
  if (g.trigger === 'income') return [t('offers.group.income', { vac_date: fdate(g.date), income: num(g.income.amount) }), t('offers.group.income.ctx', { vac_from: fdate(g.income.from), vac_to: fdate(g.income.to) })];
  if (g.trigger === 'busy_day') return [t('offers.group.busy', { weekday_dat_pl_cap: cap1(wdList(g.weekdays)) }), t('offers.group.busy.ctx')];
  const p0 = g.offers[0] || {};
  if (g.trigger === 'big_payment') {
    const b = n ? n.bill : { id: p0.billId, date: g.date, amount: p0.amount };
    // дефицит — минимум всей серии дней с минусом, поэтому «до {выплаты}», как на карточке «Месяца», а не «в этот день»
    const ctxTxt = !n ? '' : n.deficit > 0 ? bigShort('offers.group.big.ctx_short', n) : t('offers.group.big.ctx_ok');
    return [t('offers.group.big', { date: fdate(b.date), name_lc: nameOf(b.id).lc, amount: num(b.amount) }), ctxTxt];
  }
  if (n && n.cause === 'savings') return [t('offers.group.savings_gap', { gap_date: fdate(n.date) }), ''];
  const head = t('offers.group.gap', { gap_date: fdate(g.date) });
  if (!n) return [head, ''];
  const ctxTxt = n.payday
    ? t('offers.group.gap.ctx', { min: sgn(n.min.balance), min_date: fdate(n.min.date), payout: payw(n.payout).nom, payday: fdate(n.payday) })
    : `${t('offers.group.gap.ctx', { min: sgn(n.min.balance), min_date: fdate(n.min.date) }, (s) => s.replace(/, \{payout\} придёт \{payday\}/, ''))} ${t('month.gap.no_payday')}`;
  return [head, ctxTxt];
}
function itemHtml(o, screen = 'offers') {
  queueShown(o, screen);
  const [text, cost] = feedText(o);
  const st = o.status;
  let acts = '';
  if (st === 'new') {
    acts = isAdvice(o)
      ? btn('pri', 'offer-apply', o, esc(acceptLabel(o)), ` data-screen="${screen}"`) + btn('sec', 'offer-decline', o, te('common.not_now'), ` data-screen="${screen}"`)
      : btn('pri', 'offer-open', o, esc(acceptLabel(o)), ` data-screen="${screen}"`) + btn('sec', 'offer-decline', o, te('common.not_now'), ` data-screen="${screen}"`);
  } else if (st === 'accepted') acts = btn('sec', 'offer-cancel', o, te('offers.item.cancel'));
  else acts = btn('sec', 'offer-restore', o, te('offers.item.restore'));
  const free = o.kind !== 'credit' && o.kind !== 'partner';
  return `<article class="item ${st}"><div class="tags"><span class="chip ${o.kind === 'credit' ? 'wr' : o.kind === 'partner' ? 'ac' : 'ok'}">${te(CHIP[o.kind])}</span><span class="chip na">${te(`offers.status.${st}`)}</span></div>
<h4>${esc(offerTitle(o))}</h4><p>${esc(text)}</p><p class="cost ${free ? 'free' : ''}">${esc(cost)}</p><div class="acts">${acts}</div></article>`;
}
function feedItems() {
  return O.groups.map((g) => ({ g, items: g.offers.filter((o) => UI.filter === 'all' || o.status === UI.filter) }));
}
/** Почему «Отложить из отпускных» не предлагается: по прогнозу до следующей выплаты (C-10). */
function incomeSaveNone(g) {
  const m = g.incomeMin;
  if (!m) return '';
  const p = { min: sgn(m.balance), min_date: fdate(m.date), payout_gen: payw(g.nextPayout).gen, next_payday: g.nextPayday ? fdate(g.nextPayday) : '' };
  const key = m.balance < 0 ? 'offer.income_save.none' : 'offer.income_save.none_low';
  // выплаты до конца горизонта нет — «до 31 декабря» вместо «до аванса 25 декабря»
  return g.nextPayday ? t(key, p) : t(key, { ...p, payout_gen: '', next_payday: fdate(ctx.horizonEnd) }, (s) => s.replace('{payout_gen} ', ''));
}
function offersHtml() {
  if (isManual()) return `<section class="card glass"><p>${te('offers.empty.manual')}</p></section>`;
  const all = O.groups.flatMap((g) => g.offers);
  const cnt = { all: all.length, new: all.filter((o) => o.status === 'new').length, accepted: all.filter((o) => o.status === 'accepted').length, hidden: all.filter((o) => o.status === 'hidden').length };
  const names = { all: 'offers.filter.all', new: 'offers.filter.new', accepted: 'offers.filter.accepted', hidden: 'offers.filter.hidden' };
  const chips = Object.keys(names).map((f) => {
    const label = t(names[f], { n: cnt[f] });
    return `<button class="fchip" type="button" role="tab" id="tab-${f}" aria-selected="${UI.filter === f}" aria-controls="feed" data-act="filter" data-v="${f}" data-fk="filter|${f}" aria-label="${esc(t('aria.filter', { filter_name: label.split(' · ')[0], n: cnt[f] }))}">${esc(label)}</button>`;
  }).join('');
  let feed = '';
  for (const { g, items } of feedItems()) {
    // разрыв без вариантов (нет бесплатных — нет и кредита, C-17) остаётся в ленте «Все» с честной строкой: на него ссылается «Месяц»
    const bare = !items.length && UI.filter === 'all' && g.need && g.need.noFree;
    if (!items.length && !bare) continue;
    const [head, ctxTxt] = groupHead(g);
    feed += `<section class="card glass group" id="${gid(g.id)}" data-group="${esc(g.id)}" tabindex="-1"><h3>${esc(head)}</h3>${ctxTxt ? `<p class="ctx">${esc(ctxTxt)}</p>` : ''}`;
    feed += items.map((o) => itemHtml(o)).join('');
    if (bare) feed += `<p class="sub" style="margin-top:10px">${esc(noFreeText(g.need))}</p>`;
    if (g.trigger === 'income' && g.noIncomeSave && UI.filter === 'all') feed += `<p class="sub" style="margin-top:10px">${esc(incomeSaveNone(g))}</p>`;
    feed += '</section>';
  }
  if (!feed) {
    const key = !all.length ? 'offers.empty.all' : `offers.empty.${UI.filter}`;
    feed = `<section class="card glass"><p>${te(key)}</p></section>`;
  }
  return `<section class="card glass rule"><p>${te('offers.rule')}</p></section><div class="fchips" role="tablist" aria-label="${esc(t('hdr.offers_title'))}">${chips}</div><div id="feed" role="tabpanel" aria-labelledby="tab-${UI.filter}">${feed}</div>`;
}

// ---------------------------------------------------------------------
// «Почему я это вижу» и тексты листа оффера
// ---------------------------------------------------------------------
function whyText(o) {
  const pw = payw(o.payout);
  const inc = o.income ? { vac_date: fdate(o.date), income: num(o.income), vac_from: fdate(o.vacFrom), vac_to: fdate(o.vacTo) } : {};
  if (o.whyKey === 'savings_gap') return t('why.savings_gap', { per: num(o.per), gap_date: fdate(o.date) });
  switch (o.type) {
    case 'limit': return t(o.partialWhy === 'savings' ? 'why.limit_save' : 'why.limit', { gap_date: fdate(o.date), payout: pw.nom, payday: fdate(o.payday) });
    case 'move': return t('why.move', { name: nameOf(o.recurringId).name });
    case 'cut': return t('why.cut', cutP(o));
    case 'installment': return o.short ? t('why.inst', { amount: num(o.amount), date: fdate(o.date) }) : t('why.inst_ok', { amount: num(o.amount), date: fdate(o.date) });
    case 'savings': return t('why.save', { date: fdate(o.date), n: o.n });
    case 'savings_reduce': case 'savings_cancel': return t('why.savings_gap', { per: num((S.products.find((p) => p.id === o.savingsId) || {}).per || 0), gap_date: fdate(o.date) });
    case 'insurance': return t('why.insurance', { ...inc, travel_month_prep: ctx.travel ? mon(`${ctx.travel.month}-01`).prep : '' });
    case 'travel_cashback': return t('why.travel', { ...inc, travel_month_prep: mon(`${o.travelMonth}-01`).prep, travel_spent: num(o.travelSpent) });
    case 'fx': return t('why.fx', inc);
    case 'income_savings': return t('why.income_save', { ...inc, next_payday: o.nextPayday ? fdate(o.nextPayday) : '' });
    case 'busy_cashback': return t('why.busy', { weekday_dat_pl_cap: cap1(wdList(o.weekdays)), median: num(o.median), pct_more: o.pctMore });
    default: return '';
  }
}
function miniChart(before, after, from, to) {
  const pick = (fc) => fc.days.filter((d) => d.date >= from && d.date <= to);
  const a = pick(before), b = pick(after);
  if (a.length < 2) return '';
  const W = 330, H = 70;
  const all = [...a, ...b].map((d) => d.balance);
  const lo = Math.min(0, ...all), hi = Math.max(...all, 1);
  const x = (i) => 3 + (i / (a.length - 1)) * (W - 6);
  const y = (v) => 5 + ((hi - v) / (hi - lo || 1)) * (H - 10);
  const path = (list) => list.map((d, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)} ${y(d.balance).toFixed(1)}`).join(' ');
  const zero = lo < 0 ? `<line x1="0" x2="${W}" y1="${y(0).toFixed(1)}" y2="${y(0).toFixed(1)}" stroke="rgba(255,154,168,.7)" stroke-dasharray="4 4"/>` : '';
  return `<svg class="mini" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-hidden="true">${zero}<path d="${path(a)}" fill="none" stroke="rgba(188,201,239,.75)" stroke-width="2" stroke-dasharray="5 4" vector-effect="non-scaling-stroke"/><path d="${path(b)}" fill="none" stroke="#7FE3FF" stroke-width="2.5" vector-effect="non-scaling-stroke"/></svg>`;
}
function sheetParts(o) {
  const tm = termsOf(o);
  const pw = payw(o.payout);
  const inc = o.income ? { vac_date: fdate(o.date), income: num(o.income), vac_from: fdate(o.vacFrom), vac_to: fdate(o.vacTo) } : {};
  const after = forecast(acceptOffer(S, o, { months: tm.months }));
  const P = { event: '', title: '', gives: '', effect: '', cost: '', note: '', range: null };
  if (o.type === 'limit') {
    const m = minBetween(after, o.date, addDays(o.payday, -1));
    Object.assign(P, {
      event: t('offer.limit.sheet.event', { gap_date: fdate(o.date) }), title: t('offer.limit.sheet.title', { limit: num(o.limit), payday: fdate(o.payday) }),
      gives: t(!o.partial ? 'offer.limit.sheet.gives' : o.partialWhy === 'savings' ? 'offer.limit.sheet.gives_partial_save' : 'offer.limit.sheet.gives_partial', { days: o.days, payout_gen: pw.gen, payday: fdate(o.payday), limit: num(o.limit), deficit: num(o.deficit) }),
      effect: t('sheet.effect', { min_after: sgn(m ? m.balance : 0), min_before: sgn(o.minBefore) }),
      cost: t('offer.limit.sheet.cost', { cost: num(o.cost) }), note: t('offer.limit.sheet.cost_note', { days: o.days, limit: num(o.limit), rate: pctOf(o.rate) }),
      range: [addDays(o.date, -10), addDays(o.payday, 5)],
    });
  } else if (o.type === 'installment') {
    Object.assign(P, {
      event: t('offer.inst.sheet.event', { date: fdate(o.date), name_lc: nameOf(o.billId).lc, amount: num(o.amount) }), title: t('offer.inst.sheet.title', { amount: num(o.amount) }),
      gives: t('offer.inst.sheet.gives', { amount: num(o.amount), date: fdate(o.date), monthly: num(tm.monthly), first_date: fdate(tm.first_date), last_date: fdate(tm.last_date) }),
      effect: t('offer.inst.sheet.effect', { date: fdate(o.date), min_after: sgn(balanceOn(after, o.date)), min_before: sgn(balanceOn(O.fc, o.date)) }),
      cost: t('offer.inst.sheet.cost', { overpay: num(tm.overpay) }), note: t('offer.inst.sheet.cost_note', { total: num(tm.total), months: tm.months, rate: pctOf(o.rate) }),
      range: [addDays(o.date, -12), addDays(o.date, 12)],
    });
  } else if (o.type === 'savings') {
    Object.assign(P, {
      event: t('offer.save.sheet.event', { date: fdate(o.date), name_lc: nameOf(o.billId).lc, amount: num(o.amount) }), title: t('offer.save.sheet.title', { per: num(o.per) }),
      gives: t('offer.save.sheet.gives', { per: num(o.per), date: fdate(o.date) }),
      effect: saveEffect(o),
      cost: t('offer.save.sheet.cost'), note: t('offer.save.sheet.cost_note', { interest: num(o.interest), save_rate: pctOf(o.rate), date: fdate(o.date) }),
      range: [addDays(ctx.asOf, 1), addDays(o.date, 8)],
    });
  } else if (o.type === 'insurance') {
    // «было → станет» на день оплаты (9.5, п. 3): остаток после страховки вместо остатка без неё.
    // Мини-графика нет: 1 500 ₽ на шкале декабря (≈ 100 000 ₽) — две линии сливаются и читаются как «без изменений».
    Object.assign(P, {
      event: t('offer.insurance.sheet.event', inc), title: t('offer.insurance.sheet.title'), gives: t('offer.insurance.sheet.gives', inc),
      effect: t('offer.insurance.sheet.effect', { ...inc, min_after: sgn(balanceOn(after, o.date)), min_before: sgn(balanceOn(O.fc, o.date)) }),
      cost: t('offer.insurance.sheet.cost', { price: num(o.price) }),
      note: t('offer.insurance.sheet.cost_note', { trip_days: o.tripDays }),
    });
  } else if (o.type === 'travel_cashback') {
    Object.assign(P, {
      event: t('offer.travel.sheet.event', inc), title: t('offer.travel.sheet.title', { pct: o.pct }),
      gives: t('offer.travel.sheet.gives', { travel_month_prep: mon(`${o.travelMonth}-01`).prep, travel_spent: num(o.travelSpent), cashback: num(o.cashback) }),
      effect: t('sheet.effect_same'), cost: t('offer.travel.sheet.cost'), note: t('offer.travel.sheet.cost_note'),
    });
  } else if (o.type === 'fx') {
    Object.assign(P, {
      event: t('offer.fx.sheet.event', inc), title: t('offer.fx.sheet.title'), gives: t('offer.fx.sheet.gives', { remind_date: fdate(o.remindDate) }),
      effect: t('sheet.effect_same'), cost: t('offer.fx.sheet.cost'), note: t('offer.fx.sheet.cost_note'),
    });
  } else if (o.type === 'income_savings') {
    Object.assign(P, {
      event: t('offer.income_save.sheet.event', inc), title: t('offer.income_save.sheet.title', { amount: num(o.amount) }),
      gives: t('offer.income_save.sheet.gives', { ...inc, amount: num(o.amount) }), effect: '',
      cost: t('offer.income_save.sheet.cost'), note: t('offer.income_save.sheet.cost_note', { interest: num(o.interest), save_rate: pctOf(ctx.saveAccount.rate) }),
      range: [addDays(o.date, -5), addDays(o.date, 12)],
    });
  } else if (o.type === 'busy_cashback') {
    const wdTxt = wdList(o.weekdays);
    Object.assign(P, {
      event: t('offer.busy.sheet.event', { weekday_dat_pl_cap: cap1(wdTxt) }), title: t('offer.busy.sheet.title', { pct: o.pct }),
      gives: t('offer.busy.sheet.gives', { weekday_dat_pl_cap: cap1(wdTxt), cashback: num(o.cashback) }),
      effect: t('sheet.effect_same'), cost: t('offer.busy.sheet.cost'), note: t('offer.busy.sheet.cost_note'),
    });
  }
  P.chart = P.range ? miniChart(O.fc, after, P.range[0] < O.fc.from ? O.fc.from : P.range[0], P.range[1] > O.fc.to ? O.fc.to : P.range[1]) : '';
  return P;
}
const DECLINE = { limit: 'offer.limit.decline', installment: 'offer.inst.decline', savings: 'offer.save.decline', insurance: 'offer.insurance.decline', travel_cashback: 'offer.travel.decline', fx: 'offer.fx.decline', income_savings: 'offer.income_save.decline', busy_cashback: 'offer.busy.decline' };
function offerSheetHtml(o, screen) {
  const P = sheetParts(o);
  let html = `<p class="ev">${esc(P.event)}</p><h2 id="shTitle">${esc(P.title)}</h2>`;
  html += `<div class="lbl" style="margin-top:12px">${te('sheet.gives.label')}</div><p class="gives">${esc(P.gives)}</p>`;
  if (P.effect) html += `<p class="eff ${o.type === 'savings' && !o.effect.ok ? 'bad' : ''}">${esc(P.effect)}</p>`;
  html += P.chart;
  if (o.type === 'installment') {
    const cur = termsOf(o).months;
    html += `<div class="lbl" style="margin-top:12px" id="termLbl">${te('offer.inst.sheet.term_label')}</div><div class="terms" role="radiogroup" aria-labelledby="termLbl">${o.options.map((m) => `<button type="button" role="radio" aria-checked="${m === cur}" tabindex="${m === cur ? 0 : -1}" data-act="term" data-id="${esc(o.id)}" data-months="${m}" aria-label="${esc(t('aria.term', { months: m }))}">${te('offer.inst.sheet.term_option', { months: m })}</button>`).join('')}</div>`;
  }
  const free = o.kind !== 'credit';
  html += `<div class="plate"><div class="lbl">${te('sheet.cost.label')}</div><div class="val ${free ? 'pos' : ''}">${esc(P.cost)}</div><p>${esc(P.note)}</p></div>`;
  if (o.kind === 'credit') {
    const g = O.groups.find((x) => x.id === o.group);
    const freeAlts = g ? g.offers.filter((x) => x.status === 'new' && (x.kind === 'advice' || x.kind === 'savings')) : [];
    html += `<div class="alt"><div class="lbl">${te('sheet.alt.label')}</div>`;
    if (freeAlts.length) {
      html += freeAlts.map((a) => {
        const label = a.type === 'move' ? t('month.gap.move.title', { name_acc: nameOf(a.recurringId).acc, new_date: fdate(a.to) }) : a.type === 'cut' ? t('offer.cut.btn', { cap: num(a.cap) }) : a.type === 'savings' ? t('month.big.save.btn', { per: num(a.per) }) : offerTitle(a);
        return `<button class="btn sec" type="button" data-act="${a.kind === 'advice' ? 'offer-apply' : 'offer-open'}" data-id="${esc(a.id)}" data-screen="${screen}">${esc(label)}</button>`;
      }).join('');
    } else if (g && g.offers.some((x) => x.status !== 'new' && (x.kind === 'advice' || x.kind === 'savings'))) {
      // бесплатный вариант этой потребности уже подключён или скрыт — он есть, просто не в списке «новых»
      html += `<p class="sub">${te('sheet.alt.elsewhere')}</p>`;
    } else html += `<p class="sub">${esc(noFreeText(g && g.need))}</p>`;
    html += '</div>';
  }
  html += `<div class="sacts"><button class="btn pri" type="button" data-act="sheet-accept" data-id="${esc(o.id)}" data-screen="${screen}">${esc(acceptLabel(o))}</button><button class="btn sec" type="button" data-act="offer-decline" data-id="${esc(o.id)}" data-screen="${screen}">${te(DECLINE[o.type] || 'common.not_now')}</button></div>`;
  html += `<div style="margin-top:6px">${whyHtml(o, 'sheet')}</div><p class="dnote">${te('sheet.demo_note')}</p>`;
  return html;
}

// ---------------------------------------------------------------------
// Листы (bottom sheets): открыть, закрыть, Esc, фокус
// ---------------------------------------------------------------------
let lastFocus = null;
function openSheet(html, kind, opener) {
  lastFocus = opener || document.activeElement;
  UI.sheet = kind;
  const sheet = $('sheet');
  sheet.innerHTML = `<div class="grab" aria-hidden="true"></div>${html}`;
  sheet.scrollTop = 0;
  const wrap = $('wrap');
  wrap.inert = false;
  wrap.classList.add('open');
  for (const id of ['hdr', 'scroll', 'tabbar']) $(id).inert = true;
  const f = sheet.querySelector('input,select,button:not([data-act="why"])') || sheet.querySelector('h2');
  if (f) { if (f.tagName === 'H2') f.setAttribute('tabindex', '-1'); f.focus({ preventScroll: true }); }
}
function closeSheet() {
  if (!UI.sheet) return;
  UI.sheet = null;
  UI.sheetOffer = null;
  const wrap = $('wrap');
  wrap.classList.remove('open');
  wrap.inert = true;
  for (const id of ['hdr', 'scroll', 'tabbar']) $(id).inert = false;
  setTimeout(() => { if (!UI.sheet) $('sheet').innerHTML = ''; }, 300);
  let target = lastFocus;
  if (target && !document.contains(target) && target.dataset && target.dataset.fk) target = $('scroll').querySelector(`[data-fk="${CSS.escape(target.dataset.fk)}"]`);
  if (target && document.contains(target) && target.focus) target.focus({ preventScroll: true });
}

/** Заголовок карточки потребности на «Месяце»: лист дня «не хватит» называет ту карточку, к которой ведёт его кнопка (C-42). */
function needTitle(n) {
  if (n.trigger === 'big_payment') return t('month.big.title', { date: fdate(n.bill.date), name_lc: nameOf(n.bill.id).lc, amount: num(n.bill.amount) });
  if (n.cause === 'savings') return t('month.savings_gap.title', { gap_date: fdate(n.date) });
  return t('month.gap.title');
}
/** Потребность, в серию дней с минусом которой входит date, и где её карточка: на открытом месяце, на месяце потребности
 *  или на текущем (там — две ближайшие, C-12). card = null — карточки на «Месяце» нет (строка «Ещё N раз…»), она в «Предложениях». */
function shortTarget(date) {
  const n = O.needs.find((x) => x.start <= date && x.end >= date) || null;
  if (!n) return { need: null, month: null, card: null };
  const cur = monthKey(ctx.asOf), own = monthKey(n.date) < cur ? cur : monthKey(n.date);
  for (const mk of [UI.month, own, cur]) {
    if (!mk || mk < cur) continue;
    const card = monthView(S, mk, O).cards.find((c) => c.id === n.id);
    if (card) return { need: n, month: mk, card };
  }
  return { need: n, month: null, card: null };
}

function daySheet(date, opener) {
  const mk = monthKey(date);
  const events = monthEvents(S, mk, O.fc).filter(shownEvent);
  const info = dayInfo(S, date, O.fc, events);
  const key = info.char.key;
  track('day_open', { date, character: key });
  const w = WD[weekday(date)];
  const sub = t(info.holiday ? 'day.sub.holiday' : info.off ? 'day.sub.off' : 'day.sub.work', { weekday: w.name });
  const sp = isManual() ? null : spendCharacter(ctx.history, date);
  const spendLine = () => {
    if (!sp) return t('day.char.manual');
    const p = { weekday_acc: w.acc, half: half(sp.half), median: num(sp.median), pct_more: Math.round((sp.ratio - 1) * 100), pct_less: Math.round((1 - sp.ratio) * 100) };
    return t(sp.key === 'busy' ? 'day.char.busy' : sp.key === 'quiet' ? 'day.char.quiet' : 'day.char.normal', p);
  };
  const lines = [];
  // «не хватит»: текст называет карточку, к которой ведёт кнопка, — или «Предложения», если карточки на «Месяце» нет (C-42)
  const tg = key === 'short' ? shortTarget(date) : null;
  const tgVars = !!(tg && tg.card && tg.card.variants.length);
  if (tg) {
    const p = { balance: sgn(info.balance), card: tg.need ? needTitle(tg.need) : '' };
    lines.push(t(tg.card ? (tgVars ? 'day.char.short' : 'day.char.short_info') : isManual() ? 'day.char.short_plain' : 'day.char.short_offers', p));
  }
  if (key === 'payout') {
    const e = info.payout;
    lines.push(t('day.char.payout', { payout_cap: payw(e.src).cap, amount: num(e.amount) }));
    const req = e.requested || null;
    if (req && req !== date) lines.push(t('day.char.payout_shift', { req: +req.slice(8, 10), d: +date.slice(8, 10) }));
  }
  if (key === 'payment') {
    const e = info.payment;
    const nm = e.src === 'recurring' ? nameOf(e.recurringId).name : e.src === 'planned' ? nameOf(e.billId).name : e.name;
    lines.push(t('day.char.payment', { name: nm, amount: num(-e.amount) }));
  }
  if (key === 'off') lines.push(t(info.holiday ? 'day.char.holiday' : 'day.char.off'));
  lines.push(spendLine());
  if (sp) lines.push(t('day.char.base', { base: num(ctx.history.base) }));
  let html = `<h2 id="shTitle">${te('day.title', { d: +date.slice(8, 10), month_gen: mon(date).gen })}</h2><p class="sub">${esc(sub)}</p>`;
  html += `<section class="card glass"><div class="lbl ${key !== 'normal' ? `c-${key}` : ''}">${esc(charFull(info))}</div>${lines.map((l) => `<p>${esc(l)}</p>`).join('')}</section>`;
  const bal = info.future ? info.balance : date === ctx.asOf ? O.fc.opening : null;
  html += `<section class="card glass"><div class="lbl">${te('day.balance.label')}</div><div class="big ${bal != null && bal < 0 ? 'neg' : ''}">${bal == null ? '—' : rub(bal)}</div>${bal == null ? `<p class="sub">${te('day.balance.none', { as_of: fdate(ctx.asOf) })}</p>` : ''}</section>`;
  if (tg && tg.card) {
    html += `<div class="acts" style="margin:0 0 12px"><button class="btn pri" type="button" data-act="show-gap" data-date="${date}">${te(tgVars ? 'day.short.btn' : 'day.short.btn_more')}</button></div>`;
  } else if (tg && !isManual()) {
    html += `<div class="acts" style="margin:0 0 12px"><button class="btn pri" type="button" data-act="goto-offers"${tg.need ? ` data-group="${esc(tg.need.id)}"` : ''}>${te('day.short.btn_offers')}</button></div>`;
  }
  if (info.events.length) {
    html += `<section class="card glass rows">${info.events.map((e) => {
      const kindTxt = e.src === 'recurring' && e.status === 'found' ? t('day.event.found') : e.src === 'manual' ? t('day.event.manual') : e.productId ? t('day.event.product') : t(e.dir === 'in' ? 'day.event.in' : 'day.event.out');
      const del = e.src === 'manual' ? `<button class="del" type="button" data-act="manual-delete" data-id="${esc(e.manualId)}">${te('day.delete')}</button>` : '';
      const amt = e.src === 'inst_pay' ? `<div class="a mut">${rub(e.info)}</div>` : `<div class="a ${e.amount > 0 ? 'pos' : ''}">${srub(e.amount)}</div>`;
      return `<div class="row"><div class="t"><div>${esc(evName(e))}</div><small>${esc(kindTxt)}</small>${del}</div>${amt}</div>`;
    }).join('')}</section>`;
  } else html += `<p class="empty">${te('day.empty')}</p>`;
  if (key === 'busy' && !isManual()) {
    const busy = O.groups.find((g) => g.trigger === 'busy_day');
    const o = busy && busy.offers[0];
    if (o && o.status !== 'hidden') {
      queueShown(o, 'day');
      html += `<section class="card glass alert info"><h3>${te('offer.busy.day.title', { pct: o.pct, weekday_dat_pl: wdList(o.weekdays) })}</h3><p>${te('offer.busy.day.text')}</p>
<div class="acts">${o.status === 'accepted' ? `<span class="chip ok">${te('offers.status.accepted')}</span>` : `${btn('pri', 'offer-open', o, esc(acceptLabel(o)), ' data-screen="day"')}${btn('sec', 'offer-decline', o, te('common.not_now'), ' data-screen="day"')}`}</div></section>`;
    }
  }
  html += `<div class="acts"><button class="btn sec full" type="button" data-act="add-open" data-from="day" data-day="${+date.slice(8, 10)}">${te('day.add', { d: +date.slice(8, 10) })}</button></div>`;
  openSheet(html, 'day', opener);
  UI.sheetDay = date;
  flushShown();
}

function offerSheet(o, screen, opener) {
  track('offer_open', { offer_id: o.id, kind: o.kind, screen });
  UI.sheetOffer = { id: o.id, screen };
  openSheet(offerSheetHtml(o, screen), 'offer', opener);
}
function refreshOfferSheet() {
  if (UI.sheet !== 'offer' || !UI.sheetOffer) return;
  const o = O.byId[UI.sheetOffer.id];
  if (!o) { closeSheet(); return; }
  const sheet = $('sheet');
  const keep = sheet.scrollTop;
  const focusMonths = document.activeElement && document.activeElement.dataset ? document.activeElement.dataset.months : null;
  sheet.innerHTML = `<div class="grab" aria-hidden="true"></div>${offerSheetHtml(o, UI.sheetOffer.screen)}`;
  sheet.scrollTop = keep;
  if (focusMonths) { const b = sheet.querySelector(`[data-months="${focusMonths}"]`); if (b) b.focus(); }
}

// --- добавление платежа ---
function addSheet(day, from, opener) {
  track('manual_add_open', { from });
  const mk = UI.view === 'month' && UI.month ? UI.month : monthKey(ctx.asOf);
  const prep = mon(`${mk}-01`).prep;
  const html = `<h2 id="shTitle">${te('add.title')}</h2><p class="sub">${te('add.sub')}</p>
<form id="addForm" novalidate>
<div class="fld"><label for="fName">${te('add.name.label')}</label><input id="fName" name="name" autocomplete="off" placeholder="${esc(t('add.name.placeholder'))}" aria-describedby="eName"><div class="ferr" id="eName"></div></div>
<div class="two"><div class="fld"><label for="fAmt">${te('add.amount.label')}</label><input id="fAmt" name="amount" inputmode="numeric" placeholder="${esc(t('add.amount.placeholder'))}" aria-describedby="eAmt"><div class="ferr" id="eAmt"></div></div>
<div class="fld"><label for="fDay">${te('add.day.label')}</label><input id="fDay" name="day" inputmode="numeric" value="${day || ''}" placeholder="${esc(t('add.day.placeholder'))}" aria-describedby="eDay hDay"><div class="ferr" id="eDay"></div></div></div>
<div class="fld"><span class="hint" id="hDay"></span></div>
<div class="fld"><label for="fFreq">${te('add.freq.label')}</label><select id="fFreq" name="freq"><option value="monthly">${te('add.freq.monthly')}</option><option value="semi">${te('add.freq.semi')}</option><option value="once">${te('add.freq.once', { month_prep: prep })}</option></select></div>
<button class="btn pri full" type="submit" id="addBtn" data-month="${mk}">${te('add.btn')}</button></form>`;
  openSheet(html, 'add', opener);
  updateAddForm();
}
const parseNum = (v) => { const s = String(v).replace(/[\s\u00A0₽]/g, '').replace(',', '.').replace('−', '-'); if (!s) return NaN; const n = Number(s); return Number.isFinite(n) ? n : NaN; };
function updateAddForm() {
  const amt = parseNum($('fAmt').value), day = Math.round(parseNum($('fDay').value));
  $('addBtn').textContent = amt > 0 ? t('add.btn_amount', { amount: num(amt) }) : t('add.btn');
  const mk = $('addBtn').dataset.month;
  const { y, m } = monthParts(mk);
  const dim = daysInMonth(y, m);
  $('hDay').textContent = day > dim && day <= 31 ? t('add.hint.short_month', { month_prep: mon(`${mk}-01`).prep, dim }) : '';
}
function setErr(input, errEl, msg) {
  errEl.textContent = msg;
  if (msg) input.setAttribute('aria-invalid', 'true'); else input.removeAttribute('aria-invalid');
}
function saveAdd() {
  const f = { name: $('fName'), amount: $('fAmt'), day: $('fDay') };
  const name = f.name.value.trim(), amtRaw = f.amount.value.trim(), amt = parseNum(amtRaw), day = parseNum(f.day.value);
  const errs = {
    name: !name ? t('err.add.name') : name.length > 40 ? t('err.add.name_long') : '',
    amount: !amtRaw ? t('err.add.amount') : Number.isNaN(amt) ? t('err.add.amount_format') : !(amt > 0) ? t('err.add.amount') : '',
    day: !(Number.isInteger(day) && day >= 1 && day <= 31) ? t('err.add.day') : '',
  };
  setErr(f.name, $('eName'), errs.name); setErr(f.amount, $('eAmt'), errs.amount); setErr(f.day, $('eDay'), errs.day);
  const firstBad = ['name', 'amount', 'day'].find((k) => errs[k]);
  if (firstBad) { track('form_error', { form: 'add', field: firstBad }); f[firstBad].focus(); return; }
  const freq = $('fFreq').value;
  const mk = $('addBtn').dataset.month;
  const id = `m${Date.now().toString(36)}${S.manual.length}`;
  S = { ...S, manual: [...S.manual, { id, name, amount: Math.round(amt), day, freq, month: mk }] };
  track('manual_add_save', { freq, mode: isManual() ? 'manual' : 'api' });
  changed('manual_add');
  closeSheet();
  render({ keepScroll: true });
  toast(t('toast.manual.save', { name }));
}

// --- «Доход и привычки» ---
function scoreHtml(screen) {
  const sc = scoringSignals(S);
  const cap = screen === 'settings' ? 'score.caption_client' : 'score.caption_panel';
  if (sc.manual) return `<h2 class="score-t">${te('score.title')}</h2><p class="sub">${te('score.manual')}</p><p class="cap">${te(cap)}</p>`;
  const inc = `${t('score.income.value', { p_on_time: sc.pOnTime, p_expected: sc.pExpected })}, ${sc.sumOk ? t('score.income.sum_ok') : t('score.income.sum_dev', { dev_pct: sc.devPct })}`;
  const hasFound = ctx.recurring.some((r) => S.recurringStatus[r.id] === 'found');
  return `<h2 class="score-t">${te('score.title')}</h2><dl>
<div><dt>${te('score.obligations.label')}</dt><dd>${te('score.obligations.value', { confirmed: sc.confirmed, recognized: sc.recognized })}</dd></div>
<div><dt>${te('score.on_time.label')}</dt><dd>${sc.expected ? te('score.on_time.value', { on_time: sc.onTime, expected: sc.expected, pct: sc.pct }) : te('score.on_time.none')}</dd></div>
<div><dt>${te('score.income.label')}</dt><dd>${esc(inc)}</dd></div></dl>
<p class="cap">${te(cap)}</p>${hasFound ? `<p class="hint">${te('score.hint')}</p>` : ''}`;
}
function themeSeg(id) {
  const cur = UI.theme || 'system';
  return `<div class="seg2" role="group" aria-label="${esc(t('aria.theme'))}" id="${id}">${['system', 'light', 'dark'].map((v) => `<button type="button" data-act="theme" data-v="${v}" aria-pressed="${cur === v}">${te(`settings.theme.${v}`)}</button>`).join('')}</div>`;
}
function sourceSeg(id) {
  const manual = isManual();
  return `<div class="seg2" role="group" aria-label="${esc(t('aria.source'))}" id="${id}"><button type="button" data-act="source" data-v="api" aria-pressed="${!manual}">${te('panel.source.api')}</button><button type="button" data-act="source" data-v="manual" aria-pressed="${manual}">${te('panel.source.manual')}</button></div>`;
}
function settingsSheet(opener) {
  const s = settingsOf(S);
  const manual = isManual();
  const avg = Math.round(ctx.history.base); // средний день за 90 дней — то же число, что в листе дня (C-30)
  const daily = manual ? s.manualDaily : s.daily != null ? Math.round(s.daily) : avg;
  const html = `<h2 id="shTitle">${te('settings.title')}</h2><p class="sub">${te(manual ? 'settings.sub_manual' : 'settings.sub')}</p>
<form id="setForm" novalidate>
<div class="fld"><label for="sGross">${te('settings.gross.label')}</label><input id="sGross" inputmode="numeric" value="${s.gross}" aria-describedby="esGross"><div class="ferr" id="esGross"></div></div>
<div class="two"><div class="fld"><label for="sBal">${te('settings.balance.label')}</label><input id="sBal" inputmode="numeric" value="${s.balance}" aria-describedby="esBal"><div class="ferr" id="esBal"></div></div>
<div class="fld"><label for="sDaily">${te('settings.daily.label')}</label><input id="sDaily" inputmode="numeric" value="${daily}" aria-describedby="esDaily hsDaily"><div class="ferr" id="esDaily"></div></div></div>
<p class="sub" id="hsDaily" style="margin:-4px 0 12px">${manual ? te('settings.daily.hint_manual') : te('settings.daily.hint', { avg: num(avg) })}</p>
<div class="two"><div class="fld"><label for="sAv">${te('settings.advance_day.label')}</label><input id="sAv" inputmode="numeric" value="${s.advanceDay}" aria-describedby="esDays"></div>
<div class="fld"><label for="sSal">${te('settings.salary_day.label')}</label><input id="sSal" inputmode="numeric" value="${s.salaryDay}" aria-describedby="esDays"></div></div>
<div class="ferr" id="esDays" style="margin:-4px 0 10px"></div>
<button class="btn pri full" type="submit">${te('settings.btn')}</button></form>
<section class="card glass score" style="margin-top:14px">${scoreHtml('settings')}</section>
<div class="lbl" style="margin:4px 0 6px">${te('settings.theme.label')}</div>${themeSeg('thSet')}`;
  openSheet(html, 'settings', opener);
  track('scoring_block_view', { screen: 'settings' });
}
function saveSettings() {
  const s = settingsOf(S);
  const manual = isManual();
  const g = parseNum($('sGross').value), b = parseNum($('sBal').value), d = parseNum($('sDaily').value), av = parseNum($('sAv').value), sl = parseNum($('sSal').value);
  const okDay = (x) => Number.isInteger(x) && x >= 1 && x <= 31;
  const errs = {
    gross: !(g > 0) ? t('err.settings.gross') : '', balance: Number.isNaN(b) ? t('err.settings.balance') : '',
    daily: !(d >= 0) ? t('err.settings.daily') : '',
    days: !okDay(av) || !okDay(sl) ? t('err.settings.days') : av === sl ? t('err.settings.same_day') : '',
  };
  setErr($('sGross'), $('esGross'), errs.gross); setErr($('sBal'), $('esBal'), errs.balance); setErr($('sDaily'), $('esDaily'), errs.daily);
  $('esDays').textContent = errs.days;
  for (const id of ['sAv', 'sSal']) if (errs.days) $(id).setAttribute('aria-invalid', 'true'); else $(id).removeAttribute('aria-invalid');
  const bad = ['gross', 'balance', 'daily', 'days'].find((k) => errs[k]);
  if (bad) { track('form_error', { form: 'settings', field: bad }); $({ gross: 'sGross', balance: 'sBal', daily: 'sDaily', days: 'sAv' }[bad]).focus(); return; }
  const avg = Math.round(ctx.history.base);
  const prevDaily = manual ? s.manualDaily : s.daily != null ? Math.round(s.daily) : avg;
  const next = { ...S.settings, gross: g, balance: b, advanceDay: av, salaryDay: sl };
  // значение «среднего дня» — это прогноз по умолчанию (медианы дней недели, A-7): и нетронутое поле, и возврат к нему (C-30)
  if (manual) next.manualDaily = d; else next.daily = d === avg ? null : d;
  const changedFields = [];
  if (g !== s.gross) changedFields.push('gross');
  if (b !== s.balance) changedFields.push('balance');
  if (d !== prevDaily) changedFields.push('daily');
  if (av !== s.advanceDay) changedFields.push('advance_day');
  if (sl !== s.salaryDay) changedFields.push('salary_day');
  S = { ...S, settings: next };
  track('settings_save', { changed: changedFields });
  changed('settings');
  closeSheet();
  render({ keepScroll: true });
  toast(t('toast.settings'));
}

// --- «О демо» и ответ API на телефоне ---
function tryItems() {
  const items = [];
  items.push(O && O.fc.firstNegative && !isManual() ? t('try.1', { gap_date: fdate(O.fc.firstNegative) }) : t('try.1_nogap'));
  items.push(t('try.2'), t('try.3'));
  const vac = ctx.planned.incomes[0];
  // «и накопления» — только если в группе отпускных сейчас есть «Отложить из отпускных»
  const g = O && vac ? O.groups.find((x) => x.id === `income:${vac.date}`) : null;
  const withSave = !!(g && g.offers.some((x) => x.type === 'income_savings' && x.status !== 'hidden'));
  items.push(t(withSave ? 'try.4' : 'try.4_partners', { vac_date: vac ? fdate(vac.date) : '' }));
  return items;
}
function counterLines() {
  const ev = EV;
  const uniq = (name, key = 'offer_id') => new Set(ev.filter((e) => e.name === name).map((e) => e[key])).size;
  const careful = auditCareful(ev).length;
  return {
    total: ev.length, shown: uniq('offer_shown'), opened: uniq('offer_open'), accepted: uniq('offer_accept'),
    confirmed: uniq('recurring_confirm', 'id'), hidden: uniq('recurring_hide', 'id'), manual: ev.filter((e) => e.name === 'manual_add_save').length, careful,
  };
}
function counterHtml() {
  const c = counterLines();
  return `<p>${te('panel.counter.total', { n: c.total })}</p><p>${te('panel.counter.offers', { shown: c.shown, opened: c.opened, accepted: c.accepted })}</p>
<p>${te('panel.counter.recurring', { confirmed_n: c.confirmed, hidden_n: c.hidden })}</p><p>${te('panel.counter.manual', { n: c.manual })}</p>
<p class="careful ${c.careful ? 'bad' : ''}">${te('panel.counter.careful', { n: c.careful })}</p>`;
}
function journalHtml() {
  const last = EV.slice(-10).reverse();
  if (!last.length) return `<li>${te('panel.counter.empty')}</li>`;
  return last.map((e) => {
    const extra = e.offer_id || e.view || e.month || e.date || e.id || e.source || e.reason || '';
    return `<li>${esc(e.ts.slice(11, 19))} ${esc(e.name)}${extra ? ` · ${esc(String(extra))}` : ''}</li>`;
  }).join('');
}
function aboutSheet(opener) {
  const html = `<h2 id="shTitle">${te('about.title')}</h2><p class="sub">${te('about.text1')}</p><p class="sub" style="margin-top:8px">${te('about.text2', { gross: num(ctx.gross), as_of_full: `${fdate(ctx.asOf)} ${YEAR}` })}</p>
<div class="lbl" style="margin:14px 0 6px">${te('about.source.label')}</div>${sourceSeg('srcAbout')}
<div class="acts"><button class="btn sec" type="button" data-act="api-sheet">${te('about.api_btn')}</button></div>
<section class="card glass score" style="margin-top:14px">${scoreHtml('about')}</section>
<div class="lbl" style="margin:4px 0 6px">${te('about.try.title')}</div><ul class="try">${tryItems().map((x) => `<li class="card glass" style="margin:0">${esc(x)}</li>`).join('')}</ul>
<section class="card glass counter" style="margin-top:12px" id="aboutCounter" aria-label="${esc(t('aria.counter', { n: EV.length }))}"><h2 class="score-t">${te('panel.counter.title')}</h2><div id="aboutCounterIn">${counterHtml()}</div><p class="note">${te('panel.counter.note')}</p></section>
<p class="dnote">${te('about.note')}</p><button class="btn pri full" type="button" data-act="close" style="margin-top:12px">${te('about.ok')}</button>`;
  openSheet(html, 'about', opener);
  track('scoring_block_view', { screen: 'about' });
}
function apiText() { return JSON.stringify(API_JSON, null, 2); }
function apiSub() { return t('api.sub', { tx_count: API_JSON.transactions.length, as_of: fdate(API_JSON.meta.as_of) }); }
function apiSheet(opener) {
  track('api_json_open');
  openSheet(`<h2 id="shTitle">${te('api.title')}</h2><p class="sub">${esc(apiSub())}</p><pre class="json" tabindex="0">${esc(apiText())}</pre><button class="btn pri full" type="button" data-act="close" style="margin-top:12px">${te('api.close')}</button>`, 'api', opener);
}

// ---------------------------------------------------------------------
// Левая панель (десктоп): для жюри — источник данных, ответ API, «Что банк узнаёт», счётчик
// ---------------------------------------------------------------------
function buildPanel() {
  $('panelIn').innerHTML = `<h1>${te('panel.title')}</h1><p>${te('panel.p1')}</p><p id="pP2"></p>
<section class="pblock glass"><h2 id="pSrcT">${te('panel.source.label')}</h2><div id="pSource"></div>
<div class="prow"><button class="btn pri" type="button" id="apiBtn" data-act="api-toggle" aria-expanded="false" aria-controls="apiPanel">${te('panel.api_btn')}</button></div></section>
<section class="pblock glass score" id="pScore"></section>
<h2>${te('panel.try.title')}</h2><ul class="try" id="pTry"></ul>
<section class="pblock glass counter" id="pCounter"><h2>${te('panel.counter.title')}</h2><div id="pCounterIn"></div>
<details id="pJournal"><summary>${te('panel.counter.journal')}</summary><ol id="pJournalList"></ol></details><p class="note">${te('panel.counter.note')}</p></section>
<section class="pblock glass"><h2>${te('panel.theme.label')}</h2><div id="pTheme"></div></section>
<p class="note">${te('panel.note')}</p>`;
  $('apiPanel').innerHTML = `<h2 id="apiPanelT">${te('api.title')}</h2><p>${esc(apiSub())}</p><pre class="json" tabindex="0">${esc(apiText())}</pre><div class="prow"><button class="btn pri" type="button" data-act="api-toggle">${te('api.hide')}</button></div>`;
}
function renderPanel() {
  if (!ctx || !$('pSource')) return;
  $('pP2').textContent = t('panel.p2', { gross: num(ctx.gross), as_of_full: `${fdate(ctx.asOf)} ${YEAR}` });
  $('pSource').innerHTML = sourceSeg('srcPanel');
  $('pScore').innerHTML = scoreHtml('panel');
  $('pTry').innerHTML = tryItems().map((x) => `<li class="glass">${esc(x)}</li>`).join('');
  $('pTheme').innerHTML = themeSeg('thPanel');
  updateCounters();
}
function updateCounters() {
  const cnt = $('pCounterIn');
  if (cnt) { cnt.innerHTML = counterHtml(); $('pCounter').setAttribute('aria-label', t('aria.counter', { n: EV.length })); $('pJournalList').innerHTML = journalHtml(); }
  const ab = $('aboutCounterIn');
  if (ab) ab.innerHTML = counterHtml();
  const bad = auditCareful(EV);
  if (bad.length && !updateCounters.warned) { updateCounters.warned = true; if (DEBUG) console.log('[fc] auditCareful', bad); }
}
function toggleApi(force) {
  const open = force != null ? force : !UI.apiOpen;
  UI.apiOpen = open;
  $('apiPanel').hidden = !open;
  const b = $('apiBtn');
  if (b) { b.setAttribute('aria-expanded', String(open)); b.textContent = t(open ? 'api.hide' : 'panel.api_btn'); }
  if (open) { track('api_json_open'); $('apiPanel').querySelector('pre').focus({ preventScroll: true }); }
  else if (b) b.focus({ preventScroll: true });
}

// ---------------------------------------------------------------------
// Тосты, тема, замер подписей
// ---------------------------------------------------------------------
let toastTimer = 0;
function toast(text) {
  const el = $('toast');
  el.textContent = text;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2800);
}
function applyTheme(theme, persist) {
  UI.theme = theme;
  if (theme === 'system') document.documentElement.removeAttribute('data-theme');
  else document.documentElement.setAttribute('data-theme', theme);
  if (persist) { try { localStorage.setItem('fc-theme', theme); } catch (e) { /* хранилище недоступно — тема только на сеанс */ } }
}
/** Замер коротких подписей при 12 px: если форма шире ячейки — запасная (copy.md, раздел 4; C-15). */
function measureCharForms() {
  const cell = $('scroll').querySelector('.day');
  if (!cell) return;
  const width = cell.clientWidth - 2;
  const probe = document.createElement('span');
  probe.className = 'cl';
  probe.style.cssText = 'position:absolute;visibility:hidden;left:-999px;top:0';
  cell.appendChild(probe);
  let changedForm = false;
  for (const key of Object.keys(CH)) {
    const fits = CH[key].grid.every((line) => { probe.textContent = line; return probe.getBoundingClientRect().width <= width; });
    const form = fits ? 'grid' : 'fallback';
    if (UI.charForm[key] !== form) { if (UI.charForm[key] || form === 'fallback') changedForm = true; UI.charForm[key] = form; }
  }
  probe.remove();
  window.__fcCharForms = { ...UI.charForm, cellWidth: width };
  if (changedForm && UI.view === 'month') render({ keepScroll: true });
}

// ---------------------------------------------------------------------
// Действия
// ---------------------------------------------------------------------
function goMonth(mk, from) {
  UI.month = mk;
  UI.view = 'month';
  newScreen();
  track('month_open', { month: mk, from });
  render();
  $('scroll').scrollTop = 0;
}
function setView(v) {
  if (UI.loading || v === UI.view) return;
  UI.view = v;
  newScreen();
  track('view_open', { view: v });
  render();
  $('scroll').scrollTop = 0;
  renderTabs(true);
}
function findOffer(id) { return O.byId[id] || S.products.find((p) => p.id === id) || null; }
function acceptToast(o, months) {
  const tm = o.type === 'installment' ? (o.terms && o.terms[months]) || o : o;
  switch (o.type) {
    case 'limit': return t('toast.limit.accept', { limit: num(o.limit), payday: fdate(o.payday) });
    case 'move': return t('toast.move.accept', { name: nameOf(o.recurringId).name, new_date: fdate(o.to) });
    case 'cut': return cutTitle(o, 'toast.cut.accept');
    case 'installment': return t('toast.inst.accept', { months, monthly: num(tm.monthly) });
    case 'savings': return t('toast.save.accept', { per: num(o.per), date: fdate(o.date) });
    case 'savings_reduce': return t('toast.save.reduce', { per_safe: num(o.per_safe) });
    case 'savings_cancel': return t('toast.save.cancel');
    case 'insurance': return t('toast.insurance.accept', { price: num(o.price) });
    case 'travel_cashback': return t('toast.travel.accept', { pct: o.pct });
    case 'fx': return t('toast.fx.accept', { remind_date: fdate(o.remindDate) });
    case 'income_savings': return t('toast.income_save.accept', { vac_date: fdate(o.date), amount: num(o.amount) });
    case 'busy_cashback': return t('toast.busy.accept', { pct: o.pct, weekday_dat_pl: wdList(o.weekdays) });
    default: return '';
  }
}
function cancelToast(p) {
  switch (p.type) {
    case 'limit': return t('toast.limit.cancel');
    case 'move': return t('toast.move.cancel', { old_date: fdate(p.from) });
    case 'cut': return t('toast.cut.cancel');
    case 'installment': return t('toast.inst.cancel');
    case 'savings': return t('toast.save.cancel');
    default: return t('toast.partner.cancel', { title: offerTitle(p) });
  }
}
function doAccept(o, screen) {
  const months = o.type === 'installment' ? UI.terms[o.id] || o.months : undefined;
  const tm = months ? o.terms[months] : null;
  const before = S.products;
  S = acceptOffer(S, o, { months });
  forgetShown(o.id);
  const payload = { offer_id: o.id, kind: o.kind, trigger: o.trigger, screen, amount: o.amount || 0, cost_rub: o.kind === 'credit' ? (tm ? tm.overpay : o.cost_rub) : 0 };
  if (months) payload.months = months;
  track('offer_accept', payload);
  // продукты, которые принятие заменило (рассрочка ↔ копилка на один платёж) или отменило («Отменить копилку»)
  for (const p of before) if (!S.products.some((x) => x.id === p.id)) track('offer_cancel', { offer_id: p.id, kind: p.kind });
  changed(o.id);
  const msg = acceptToast(o, months);
  closeSheet();
  render({ keepScroll: true, focus: `offer-cancel|${o.id}` });
  toast(msg);
}
function doDecline(o, screen) {
  S = hideOffer(S, o);
  forgetShown(o.id);
  track('offer_decline', { offer_id: o.id, kind: o.kind, screen });
  recompute();
  closeSheet();
  render({ keepScroll: true, focus: `offer-restore|${o.id}` });
  toast(t('toast.decline'));
}
function doCancel(id) {
  const p = S.products.find((x) => x.id === id);
  if (!p) return;
  S = cancelOffer(S, id);
  forgetShown(id);
  track('offer_cancel', { offer_id: id, kind: p.kind });
  changed(id);
  render({ keepScroll: true, focus: `offer-open|${id}` });
  toast(cancelToast(p));
}
function doRestore(id) {
  const o = findOffer(id);
  S = restoreOffer(S, id);
  forgetShown(id);
  track('offer_restore', { offer_id: id, kind: o ? o.kind : '' });
  recompute();
  render({ keepScroll: true, focus: `offer-open|${id}` });
  toast(t('toast.restore'));
}
function setSource(src) {
  const cur = isManual() ? 'manual' : 'api';
  if (src === cur || UI.loading) return;
  track('data_source_switch', { source: src });
  closeSheet();
  if (src === 'manual') {
    S = { ...S, mode: 'manual' };
    changed('source');
    render();
    toast(t('toast.source_manual'));
  } else startLoad('source');
}
function scrollToGroup(id) {
  const el = id ? $(gid(id)) : null;
  if (el) { el.scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }); el.focus({ preventScroll: true }); }
}

document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-act]');
  if (!b) { if (e.target === $('wrap')) closeSheet(); return; }
  if (b.getAttribute('aria-disabled') === 'true' || b.disabled) return;
  const a = b.dataset.act;
  const id = b.dataset.id;
  const screen = b.dataset.screen || (UI.view === 'offers' ? 'offers' : 'month');
  switch (a) {
    case 'prev': if (UI.view === 'month' && UI.month > `${YEAR}-01`) goMonth(shiftMonth(UI.month, -1), 'arrows'); break;
    case 'next': if (UI.view === 'month' && UI.month < `${YEAR}-12`) goMonth(shiftMonth(UI.month, 1), 'arrows'); break;
    case 'view': setView(b.dataset.v); break;
    case 'year-month': goMonth(b.dataset.month, 'year'); renderTabs(true); break;
    case 'day': daySheet(b.dataset.date, b); break;
    case 'add-open': if (!UI.loading && ctx) { closeSheet(); addSheet(b.dataset.day, b.dataset.from || 'fab', b); } break;
    case 'settings': if (!UI.loading && ctx) settingsSheet(b); break;
    case 'about': if (ctx) aboutSheet(b); break;
    case 'api-sheet': closeSheet(); apiSheet(b); break;
    case 'api-toggle': toggleApi(); break;
    case 'close': closeSheet(); break;
    case 'retry': startLoad('retry'); break;
    case 'fail-manual':
      ctx = ctx || buildContext(API_JSON, CAL_JSON); S = S || initialState(ctx); UI.month = UI.month || monthKey(ctx.asOf);
      if (!$('pSource')) buildPanel();
      S = { ...S, mode: 'manual' }; UI.loading = false; recompute(); render(); track('data_source_switch', { source: 'manual' }); toast(t('toast.source_manual'));
      break;
    case 'source': setSource(b.dataset.v); break;
    case 'theme': applyTheme(b.dataset.v, true); track('theme_change', { theme: b.dataset.v }); toast(t('toast.theme', { theme_name: t(`settings.theme.${b.dataset.v}`).toLowerCase() }));
      for (const g of document.querySelectorAll('[data-act="theme"]')) g.setAttribute('aria-pressed', String(g.dataset.v === b.dataset.v)); break;
    case 'rec-confirm': case 'rec-hide': {
      const r = ctx.recurring.find((x) => x.id === id);
      const confirm = a === 'rec-confirm';
      S = { ...S, recurringStatus: { ...S.recurringStatus, [id]: confirm ? 'confirmed' : 'hidden' } };
      if (confirm) track('recurring_confirm', { id, confidence: r.confidence }); else track('recurring_hide', { id });
      changed(confirm ? 'recurring_confirm' : 'recurring_hide');
      if (!ctx.recurring.some((x) => S.recurringStatus[x.id] === 'found')) UI.foundDone = true;
      render({ keepScroll: true });
      toast(confirm ? t('toast.recurring.confirm', { name_lc: nameOf(id).lc, day: r.day }) : t('toast.recurring.hide', { name: nameOf(id).name }));
      break;
    }
    case 'offer-open': { const o = findOffer(id); if (o) { closeSheet(); offerSheet(o, screen, b); } break; }
    case 'offer-apply': { const o = findOffer(id); if (o) doAccept(o, screen); break; }
    case 'sheet-accept': { const o = findOffer(id); if (o) doAccept(o, screen); break; }
    case 'offer-decline': { const o = findOffer(id); if (o) doDecline(o, screen); break; }
    case 'offer-cancel': doCancel(id); break;
    case 'offer-restore': doRestore(id); break;
    case 'term': {
      const months = +b.dataset.months;
      UI.terms[id] = months;
      track('offer_term_select', { offer_id: id, months });
      refreshOfferSheet();
      break;
    }
    case 'why': {
      const p = document.getElementById(b.getAttribute('aria-controls'));
      const open = b.getAttribute('aria-expanded') !== 'true';
      b.setAttribute('aria-expanded', String(open));
      b.textContent = t(open ? 'common.why_hide' : 'common.why');
      if (p) p.hidden = !open;
      if (open) track('why_open', { offer_id: id, screen: b.dataset.screen });
      break;
    }
    case 'filter': UI.filter = b.dataset.v; track('offers_filter', { status: UI.filter }); render({ keepScroll: true, focus: `filter|${UI.filter}` }); break;
    case 'goto-offers': {
      const grp = b.dataset.group;
      closeSheet();
      UI.filter = 'all';
      setView('offers');
      if (grp) requestAnimationFrame(() => scrollToGroup(grp));
      break;
    }
    case 'show-gap': {
      // тот же расчёт, что в листе дня: карточка на открытом месяце, на месяце потребности или на текущем (C-42)
      const tg = shortTarget(b.dataset.date);
      closeSheet();
      if (tg.need && tg.month) {
        if (tg.month !== UI.month) goMonth(tg.month, 'arrows');
        requestAnimationFrame(() => scrollToGroup(tg.need.id));
      }
      break;
    }
    case 'manual-delete': {
      S = { ...S, manual: S.manual.filter((x) => x.id !== id) };
      changed('manual_add');
      closeSheet();
      render({ keepScroll: true });
      toast(t('toast.manual.delete'));
      break;
    }
    default: break;
  }
});
document.addEventListener('submit', (e) => {
  if (e.target.id === 'addForm') { e.preventDefault(); saveAdd(); }
  if (e.target.id === 'setForm') { e.preventDefault(); saveSettings(); }
});
document.addEventListener('input', (e) => { if (e.target.id === 'fAmt' || e.target.id === 'fDay') updateAddForm(); });
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    if (UI.sheet) { e.preventDefault(); closeSheet(); }
    else if (UI.apiOpen) { e.preventDefault(); toggleApi(false); }
    return;
  }
  // стрелки в радиогруппе срока рассрочки
  const r = e.target.closest && e.target.closest('[role="radio"]');
  if (r && ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) {
    e.preventDefault();
    const list = [...r.parentElement.querySelectorAll('[role="radio"]')];
    const i = list.indexOf(r) + (e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : -1);
    const nb = list[(i + list.length) % list.length];
    nb.focus();
    nb.click();
  }
  // Tab внутри открытого листа не уходит за его пределы (фон — inert, левая панель остаётся доступной)
  if (e.key === 'Tab' && UI.sheet) {
    const f = [...$('sheet').querySelectorAll('button,input,select,pre[tabindex],[tabindex="0"]')].filter((x) => !x.disabled && x.offsetParent !== null);
    if (!f.length) return;
    const first = f[0], last = f[f.length - 1];
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  }
});
// блик на стекле следует за указателем (как в v1)
document.addEventListener('pointermove', (e) => {
  const g = e.target.closest && e.target.closest('.glass');
  if (!g) return;
  const r = g.getBoundingClientRect();
  g.style.setProperty('--mx', `${e.clientX - r.left}px`);
  g.style.setProperty('--my', `${e.clientY - r.top}px`);
}, { passive: true });
window.addEventListener('resize', () => { moveBlob(); });
if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => { moveBlob(); if (!UI.loading) measureCharForms(); });

// ---------------------------------------------------------------------
// Старт
// ---------------------------------------------------------------------
(function init() {
  let theme = 'system';
  try { theme = localStorage.getItem('fc-theme') || 'system'; } catch (e) { /* без хранилища — как в системе */ }
  applyTheme(['system', 'light', 'dark'].includes(theme) ? theme : 'system', false);
  // для QA-скриптов (qa/tools/demo_flows.py): состояние только для чтения и аудит «аккуратно»
  window.__fc = { get state() { return S; }, get offers() { return O; }, ui: UI, rules: RULES, isOffDay: (d) => isOffDay(d, ctx.cal), audit: () => auditCareful(EV), missing: () => window.__fcMissing.slice() };
  startLoad('load');
})();
