// Тесты встраивания сценариев «что будет, если…» в интерфейс: тексты app/copy.md, раздел 24, без стоп-слов,
// дословные строки защиты данных, решения клиента в прогнозе (перевод, покупка, план «Копить к дате»).
// Расчёт сценариев проверяет app/test/scenarios.test.mjs; экраны — qa/tools/app_flows.py, поток scenarios.
// npm test (tools/ci/run-tests.mjs) или node --test app/test/scenarios-ui.test.mjs. Node 18+, без зависимостей.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as M from '../src/model.js';
import * as S from '../src/scenarios.js';
import { parseCopy } from '../build.mjs';

const readText = (rel) => readFileSync(new URL(rel, import.meta.url), 'utf8');
const readJson = (rel) => JSON.parse(readText(rel));
const ctx = M.buildContext(readJson('../../data/mock-bank-api.json'), readJson('../../data/production-calendar-2026.json'));
const demo = (extra = {}) => M.initialState(ctx, { offersConsent: true, offersConsentVersion: 2, ...extra });
const copyMd = readText('../copy.md');
const COPY = parseCopy(copyMd).copy.t;
const appSrc = readText('../src/app.js');
/** Пробелы для сравнения: &nbsp;, U+00A0 и обычный пробел — одно и то же. */
const norm = (s) => String(s).replace(/&nbsp;/g, ' ').replace(/ /g, ' ').replace(/\s+/g, ' ').trim();

/** Раздел Markdown от заголовка `## {n}.` до следующего заголовка второго уровня. */
function section(md, n) {
  const i = md.indexOf(`\n## ${n}.`);
  assert.ok(i >= 0, `в app/copy.md нет раздела ${n}`);
  const j = md.indexOf('\n## ', i + 4);
  return md.slice(i, j < 0 ? undefined : j);
}
/** Тело функции интерфейса: от `function name(` до следующей функции верхнего уровня. */
function fnSource(name) {
  const i = appSrc.indexOf(`\nfunction ${name}(`);
  assert.ok(i >= 0, `в app.js нет функции ${name}`);
  const j = appSrc.indexOf('\nfunction ', i + 10);
  return appSrc.slice(i, j < 0 ? undefined : j);
}

// ---------------------------------------------------------------------
// Тексты
// ---------------------------------------------------------------------
test('тексты сценариев (copy.md, 24) — без стоп-слов и «!»; рядом с кредитом нет «сейчас», «сразу»', () => {
  const texts = parseCopy(section(copyMd, 24)).copy.t;
  const keys = Object.keys(texts);
  assert.ok(keys.length >= 200, `в разделе 24 мало строк: ${keys.length}`);
  for (const key of keys) {
    // «Не сейчас» — отказ только в карточке дня выплаты, где кредита нет (у покупки и кредита — «Пока не решать»)
    const credit = key !== 'scenario.later';
    assert.deepEqual(S.wordingIssues(texts[key], { credit }), [], key);
  }
  assert.deepEqual(S.wordingIssues(texts['scenario.later']), []);
  const later = [...appSrc.matchAll(/'scenario\.later'/g)].length;
  assert.equal(later, 1, '«Не сейчас» — одна кнопка интерфейса');
  assert.match(fnSource('paydayHtml'), /'scenario\.later'/, '«Не сейчас» — только в карточке дня выплаты');
  for (const fn of ['buyResultHtml', 'creditRowHtml', 'itemHtml', 'offerSheetHtml']) assert.doesNotMatch(fnSource(fn), /'scenario\.later'/, fn);
});

test('отказ рядом с кредитом — «Пока не решать»: лента предложений, лист предложения, расчёт покупки', () => {
  for (const key of ['offer.limit.decline', 'offer.inst.decline', 'scenario.keep.purchase', 'scn.buy.keep.title']) assert.equal(COPY[key], 'Пока не решать', key);
  for (const key of Object.keys(COPY).filter((k) => /^offer\.(limit|inst)\./.test(k))) {
    assert.deepEqual(S.wordingIssues(COPY[key], { credit: true }).filter((w) => S.CREDIT_STOP_WORDS.includes(w)), [], key);
  }
});

test('стоп-лист copy.md (раздел 16) — ни в одном тексте; рядом с кредитом и скорингом нет «точнее» и «выгоднее»', () => {
  const fold = (s) => norm(s).toLowerCase().replace(/ё/g, 'е');
  const word = (w) => (w === '!' ? /!/ : new RegExp(`(?:^|[^а-яa-z0-9])${fold(w)}`));
  const stop = ['выгодно', 'выгоднее всего', 'лучшее предложение', 'успейте', 'только сегодня', 'спешите', 'не упустите', 'уникальн',
    'эксклюзивн', 'специально для вас', 'мгновенно', 'всего за', 'гарантир', 'одобрено', 'одобрим', 'деньги до зарплаты', 'легко и быстро', '!',
    'кассовый разрыв', 'дефицит', 'транзакц', 'баланс'];
  for (const [key, text] of Object.entries(COPY)) for (const w of stop) assert.doesNotMatch(fold(text), word(w), `${key}: «${w}»`);
  // рядом с кредитом «точнее» и «выгоднее» — обещание выгоды, которого модель не подтверждает (эффект скоринга в базе — 0)
  const near = Object.keys(COPY).filter((k) => /^(?:score\.|offer\.(?:limit|inst)\.|month\.gap\.limit|month\.big\.inst|why\.limit|scenario\.(?:credit|card|inst)\.|scn\.terms\.)/.test(k));
  assert.ok(near.length >= 100, `текстов рядом с кредитом: ${near.length}`);
  for (const key of near) for (const w of ['точнее', 'выгоднее', 'выгодн']) assert.doesNotMatch(fold(COPY[key]), word(w), `${key}: «${w}»`);
  assert.equal(COPY['score.caption_client'], 'Банк учитывает эти признаки в вашем прогнозе и подбирает по ним предложения под вашу ситуацию. Кредит выдаётся после стандартной проверки дохода.');
  assert.equal(COPY['score.caption_panel'], 'Банк учитывает эти признаки в прогнозе клиента и подбирает по ним предложения под его ситуацию. Кредит выдаётся после стандартной проверки дохода.');
});

test('тексты для клиента (data-protection.md, раздел 9: 9.1–9.6) перенесены в copy.md дословно', () => {
  const dp = readText('../../docs/analytics/data-protection.md');
  const part = dp.slice(dp.indexOf('\n## 9.'), dp.indexOf('\n## 10.'));
  const rows = [];
  for (const line of part.split('\n')) {
    if (!line.startsWith('|')) continue;
    const cells = line.split('|').slice(1, -1).map((c) => c.trim());
    const key = cells.map((c) => (c.match(/^`([a-z0-9_]+\.[a-z0-9_.]+)`$/) || [])[1]).filter(Boolean).pop();
    if (key) rows.push([key, cells[cells.length - 1]]);
  }
  // согласие на импорт (9.1), «Что мы удалили» и подписи типов (9.2), «Мои данные» (9.3), согласие на предложения (9.4),
  // сценарии (9.5), учёт выписок в предложениях (9.6)
  assert.ok(rows.length >= 170, `строк в разделе 9: ${rows.length}`);
  for (const key of ['import.consent.legal', 'import.report.removed.title', 'import.removed.fio', 'mydata.where.text_bank', 'consent.offers.text', 'scenario.card.wait', 'offer.limit.bank_only']) {
    assert.ok(rows.some(([k]) => k === key), `в разделе 9 нет ${key}`);
  }
  const differs = rows.filter(([key, text]) => norm(COPY[key] ?? '') !== norm(text));
  assert.deepEqual(differs.map(([key]) => key), []);
  assert.equal(norm(COPY['scenario.credit.none.na']), 'этот продукт пока недоступен в расчёте');
  assert.equal(norm(COPY['mydata.delete.all.confirm_text']), 'Удалим выписки, «Мои деньги», планы покупок, подкатегории, лимиты и метки, ваши правки, согласия и настройки. Данные банка останутся в банке.');
});

test('Журнал: каждое событие таблицы журнала (data-protection.md, §3) пишет интерфейс или модуль сценариев', () => {
  const dp = readText('../../docs/analytics/data-protection.md');
  const i = dp.indexOf('**Журнал событий для метрик**');
  const j = dp.indexOf('\n## 4.', i);
  assert.ok(i >= 0 && j > i, 'в §3 нет таблицы журнала событий');
  const names = [];
  for (const line of dp.slice(i, j).split('\n')) {
    if (!line.startsWith('|') || /^\|\s*-+/.test(line)) continue;
    for (const m of line.split('|')[1].matchAll(/`([a-z0-9_]+)`/g)) names.push(m[1]);
  }
  assert.ok(names.length >= 29, `событий в таблице: ${names.length}`);
  const tracked = new Set([...appSrc.matchAll(/track\('([a-z0-9_]+)'/g)].map((m) => m[1]));
  assert.deepEqual(names.filter((n) => !tracked.has(n) && !S.SCENARIO_EVENTS.includes(n)), [], 'события из §3, которых нет в журнале');
});

test('ТС-20 в интерфейсе: срок получения денег по лимиту — creditWaitHours по итоговому лимиту; у 13 000 ₽ строки нет', () => {
  assert.match(appSrc, /const waitHours = \(limit\) => creditWaitHours\(limit\);/);
  // строка лимита на главном, в «Предложениях» и в листе — со сроком по сумме самого лимита
  assert.match(fnSource('variantRow'), /creditLegalRow\(\{ hours: waitHours\(v\.limit\)[ ,]/);
  assert.match(fnSource('itemHtml'), /hours: waitHours\(o\.limit\)/);
  assert.match(fnSource('offerSheetHtml'), /hours: waitHours\(o\.limit\)/);
  // строка срока — только при hours > 0: creditWaitHours(13 000) = 0
  assert.match(fnSource('creditLegalRow'), /if \(o\.hours\) parts\.push\(t\('scenario\.card\.wait'/);
  assert.match(fnSource('creditLegal'), /if \(o\.hours\) h \+= /);
  assert.deepEqual([13000, 60000, 300000].map((x) => S.creditWaitHours(x)), [0, 4, 48]);
  const lim = M.offers(demo()).groups.flatMap((g) => g.offers).filter((o) => o.type === 'limit');
  assert.ok(lim.length >= 1 && lim.every((o) => S.creditWaitHours(o.limit) === 0), 'у лимитов демо-клиента срока нет');
});

// ---------------------------------------------------------------------
// Решения клиента в прогнозе (docs/tech/scenarios.md, 11)
// ---------------------------------------------------------------------
const diffs = (a, b) => a.days.map((d, i) => Math.round(b.days[i].balance - d.balance));

test('перевод на накопительный счёт — списание с карты: остаток карты, счёта и прогноз; отмена возвращает всё', () => {
  const s0 = demo();
  const f0 = M.forecast(s0);
  const s1 = M.withTransfer(s0, { id: 'pay:t', date: ctx.asOf, amount: 29000, scn: 'payday' });
  const f1 = M.forecast(s1);
  assert.equal(M.cardBalance(s1), M.cardBalance(s0) - 29000);
  assert.equal(M.savingsBalance(s1), M.savingsBalance(s0) + 29000);
  assert.equal(f1.card, f0.card - 29000);
  assert.equal(f1.now, f0.now - 29000);
  assert.ok(diffs(f0, f1).every((d) => d === -29000), 'каждый день прогноза ниже на сумму перевода');
  const today = M.todayDecisionEvents(s1);
  assert.deepEqual(today.map((e) => [e.src, e.amount]), [['save_transfer', -29000]], 'в листе «сегодня» — строка перевода');
  const s2 = M.withoutTransfer(s1, 'pay:t');
  assert.deepEqual(M.forecast(s2).days.map((d) => d.balance), f0.days.map((d) => d.balance));
  assert.equal(M.cardBalance(s2), M.cardBalance(s0));
  // «Мои выписки»: переводов на счёт банка нет
  const st = { ...s1, mode: 'statements' };
  assert.deepEqual(M.transfersOf(st), []);
});

test('покупка в календаре — списание в свой день; удаление покупки возвращает прогноз', () => {
  const s0 = demo();
  const f0 = M.forecast(s0);
  const s1 = M.withPurchase(s0, { id: 'buy1', date: '2026-12-17', amount: 50000 });
  const f1 = M.forecast(s1);
  const d = diffs(f0, f1);
  f0.days.forEach((day, i) => assert.equal(d[i], day.date < '2026-12-17' ? 0 : -50000, day.date));
  const ev = f1.days[f1.index['2026-12-17']].events.filter((e) => e.src === 'purchase');
  assert.deepEqual(ev.map((e) => [e.amount, e.purchaseId]), [[-50000, 'buy1']]);
  assert.deepEqual(M.forecast(M.withoutPurchase(s1, 'buy1')).days.map((x) => x.balance), f0.days.map((x) => x.balance));
});

test('план «Копить к дате»: со счётом — взносы и возврат накопленного; без счёта — напоминания на карте', () => {
  const s0 = demo();
  const f0 = M.forecast(s0);
  const dates = ['2026-10-23', '2026-11-10', '2026-11-25'];
  const plan = { id: 'p1', date: '2026-12-10', amount: 30000, per: 10000, dates, product: true, interest: 120 };
  const f1 = M.forecast(M.withSavePlan(s0, plan));
  const at = (fc, date) => fc.days[fc.index[date]];
  for (const date of dates) assert.deepEqual(at(f1, date).events.filter((e) => e.src === 'plan_save').map((e) => e.amount), [-10000], date);
  const back = at(f1, '2026-12-10').events.filter((e) => e.planId === 'p1').map((e) => [e.src, e.amount]);
  assert.deepEqual(back.sort(), [['plan_back', 30120], ['purchase', -30000]]);
  assert.equal(diffs(f0, f1).pop(), -30000 + 120, 'после покупки: минус покупка, плюс доход по счёту');
  // без накопительного счёта деньги остаются на карте: взносы — напоминания с суммой, списание — в день покупки
  const f2 = M.forecast(M.withSavePlan(s0, { ...plan, product: false, interest: 0 }));
  for (const date of dates) assert.deepEqual(at(f2, date).events.filter((e) => e.src === 'plan_save').map((e) => [e.amount, e.info, e.dir]), [[0, 10000, 'info']], date);
  const d2 = diffs(f0, f2);
  f0.days.forEach((day, i) => assert.equal(d2[i], day.date < '2026-12-10' ? 0 : -30000, day.date));
  // взнос «сегодня» — строка с кнопкой «Перевести» в листе дня, в прогноз он входит только после перевода
  const s3 = M.withSavePlan(s0, { ...plan, dates: [ctx.asOf, ...dates] });
  const due = M.todayDecisionEvents(s3).filter((e) => e.src === 'plan_save');
  assert.deepEqual(due.map((e) => [e.amount, e.info, e.due]), [[0, 10000, true]]);
  const s4 = M.withTransfer(s3, { id: `plan:p1:${ctx.asOf}`, date: ctx.asOf, amount: 10000, planId: 'p1' });
  assert.equal(M.todayDecisionEvents(s4).filter((e) => e.src === 'plan_save').length, 0, 'после перевода взнос не просится снова');
  assert.equal(M.cardBalance(s4), M.cardBalance(s0) - 10000);
  // удаление плана убирает и его переводы
  const s5 = M.withoutSavePlan(s4, 'p1');
  assert.deepEqual([s5.savePlans.length, s5.transfers.length], [0, 0]);
});

test('согласие версии 1 до начала журнала: проверка «кредит аккуратно» учитывает его, без него — замечание', () => {
  const ev = [{ name: 'offer_shown', offer_id: 'limit:x', kind: 'credit', trigger: 'gap', screen: 'month', cost_rub: 100, group: 'g' },
    { name: 'offer_shown', offer_id: 'adv:x', kind: 'advice', trigger: 'gap', screen: 'month', cost_rub: 0, group: 'g' }];
  assert.deepEqual(M.auditCareful(ev, { requireConsent: true }).map((p) => p[1]), ['предложение банка без согласия']);
  assert.deepEqual(M.auditCareful(ev, { requireConsent: true, initialConsent: true }), []);
  const revoked = [{ name: 'consent_changed', consent: 'offers', value: false }, ...ev];
  assert.deepEqual(M.auditCareful(revoked, { requireConsent: true, initialConsent: true }).map((p) => p[1]), ['предложение банка без согласия']);
});

test('кредит с процентами и переплатой в текстах интерфейса — «кредит», не «рассрочка»; в интерфейсе нет «Выписки других банков сюда не входят»', () => {
  // строки дословных разделов документа о защите данных (9.5, 9.6), которые меняются только вместе с ним
  const verbatim = new Set([]);
  const left = Object.entries(COPY).filter(([key, text]) => /рассрочк/i.test(text) && !verbatim.has(key)).map(([key]) => key);
  assert.deepEqual(left, []);
  for (const key of ['month.big.inst.btn', 'offer.inst.accept']) assert.match(norm(COPY[key]), /^Оформить кредит на \{amount\} ₽$/, key);
  assert.equal(norm(COPY['scn.credit.compare_inst']), 'Сравнить с кредитом');
  assert.equal(norm(COPY['scn.terms.title.inst']), 'Условия кредита на покупку');
  assert.doesNotMatch(appSrc, /рассрочку на \$\{/, 'строка принятых вариантов');
  assert.equal(COPY['score.statements_note'], undefined);
  assert.ok(!Object.values(COPY).some((x) => /сюда не входят/.test(x)));
});

test('Версия согласия «Учитывать выписки и мои планы» в коде совпадает с версией текста 9.6', () => {
  const dp = readText('../../docs/analytics/data-protection.md');
  const head = dp.split('\n').find((l) => l.startsWith('### 9.6.')) || '';
  const m = head.match(/версия (\d+)/);
  assert.ok(m, head);
  assert.match(appSrc, new RegExp(`const STATEMENT_OFFERS_VERSION = ${m[1]};`));
});
