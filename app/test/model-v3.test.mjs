// Тесты модели MVP v3: вывод блока 1, траты по категориям, выписки других банков в прогнозе, правило И-4,
// хранение на устройстве и проверка журнала. npm test (node --test app/test/). Node 18+, без зависимостей.
// Ожидания — docs/ux/mvp-v3-spec.md (разделы 4–8) и синтетический пример app/samples/statements/story-other-bank.*.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as M from '../src/model.js';
import { importStatement } from '../src/statement/index.js';
import { loadPdfjs } from '../../tools/statement-cli.mjs';

const readJson = (rel) => JSON.parse(readFileSync(new URL(rel, import.meta.url), 'utf8'));
const api = readJson('../../data/mock-bank-api.json');
const calJson = readJson('../../data/production-calendar-2026.json');
const ctx = M.buildContext(api, calJson);
const sample = (name) => new Uint8Array(readFileSync(new URL(`../samples/statements/${name}`, import.meta.url)));
const story = await importStatement({ bytes: sample('story-other-bank.pdf'), name: 'a.pdf' }, { pdfjs: loadPdfjs(), today: ctx.asOf, knownOps: ctx.transactions });
const storyCsv = await importStatement({ bytes: sample('story-other-bank.csv'), name: 'a.csv' }, { today: ctx.asOf, knownOps: ctx.transactions });
const demo = (extra = {}) => M.initialState(ctx, { offersConsent: true, ...extra });

test('Вывод демо-клиента 11 октября: с 1 ноября не хватит 12 887 ₽ до зарплаты 10 ноября (4.1.1, Д-1)', () => {
  const v = M.verdict(M.forecast(demo()));
  assert.equal(v.state, 'short');
  assert.equal(v.key, 'short');
  assert.equal(v.date, '2026-11-01');
  assert.equal(v.deficit, 12887);
  assert.equal(v.payday, '2026-11-10');
  assert.equal(v.payout, 'salary');
});

test('Вывод: «хватит», если в окне до второй выплаты минуса нет; без выплат — «минуса в ближайшие N дней нет»', () => {
  const rich = { ...demo(), settings: { balance: 200000 } };
  const v = M.verdict(M.forecast(rich));
  assert.equal(v.state, 'ok');
  assert.equal(v.key, 'ok');
  assert.ok(v.payday > ctx.asOf);
  const sctx = M.buildStatementsContext(calJson, '2026-11-23');
  const v2 = M.verdict(M.forecast(M.initialState(sctx)));
  assert.equal(v2.key, 'ok_days');
  assert.equal(v2.days, 60, 'горизонт «Мои выписки» — 60 дней (Д-3)');
});

test('Вывод: остаток уже ниже нуля — now_negative с выплатой, после которой остаток снова в плюсе', () => {
  const v = M.verdict(M.forecast({ ...demo(), settings: { balance: -5000 } }));
  assert.equal(v.state, 'short');
  assert.equal(v.key, 'now_negative');
  assert.ok(v.deficit >= 5000);
  assert.ok(v.payday);
});

test('Траты октября: текущий месяц сравнивается с теми же числами сентября; доли и чипы изменения (4.5.1)', () => {
  const v = M.spendView(demo(), '2026-10');
  assert.equal(v.current, true);
  assert.equal(v.from, '2026-10-01');
  assert.equal(v.to, '2026-10-11');
  assert.equal(v.prevFrom, '2026-09-01');
  assert.equal(v.prevTo, '2026-09-11');
  assert.ok(v.cats.length >= 5, `категорий: ${v.cats.length}`);
  const sum = v.cats.reduce((s, c) => s + c.amount, 0);
  assert.ok(Math.abs(sum - v.total) < 0.01);
  assert.ok(Math.abs(v.cats.reduce((s, c) => s + c.share, 0) - 1) < 1e-9);
  assert.ok(['less', 'more', 'same'].includes(v.compare));
  for (const c of v.cats) if (c.deltaPct != null) assert.ok(Math.abs(c.deltaPct) >= M.RULES.catDeltaMin);
  assert.equal(M.spendView(demo(), '2026-11').future, true);
  assert.equal(M.spendView(demo(), '2026-01').compare, 'none', 'первый месяц истории — сравнить не с чем');
});

test('Пример выписки: итоги сошлись, 11 видов удалённых данных, подработка и платёж по кредитной карте найдены', () => {
  assert.equal(story.ok, true);
  assert.equal(story.checks.totalsMatch, true);
  assert.equal(story.statement.accountMask, '••4417');
  assert.equal(story.redaction.removed.length, 11);
  const kinds = story.recurring.map((r) => r.kind);
  assert.ok(kinds.includes('side_income') && kinds.includes('loan'));
  for (const r of story.recurring.filter((x) => x.kind === 'side_income' || x.kind === 'loan')) assert.ok(r.confidence >= M.RULES.recurringOn, `${r.kind} включён по умолчанию (Д-14)`);
});

test('Добавление выписки к демо-клиенту: счёт в остатке «≈», события подработки и кредитной карты, basis bank_statement (4.7.7)', () => {
  const s = M.addStatement(demo(), story);
  assert.equal(s.accounts.length, 1);
  const acc = s.accounts[0];
  assert.ok(!/\d/.test(acc.id), 'в идентификаторе счёта нет цифр маски (7.4)');
  assert.equal(acc.mask, '••4417');
  const fc = M.forecast(s);
  assert.equal(fc.basis, 'bank_statement');
  assert.equal(fc.card, ctx.balance);
  assert.equal(fc.accounts.length, 1);
  assert.equal(fc.accounts[0].estimated, true, 'выписка по 10 октября, «сегодня» — 11-е: поток доведён до сегодня');
  const nov = M.monthEvents(s, '2026-11', fc).filter((e) => e.src === 'st_rec');
  assert.ok(nov.some((e) => e.kind === 'side_income' && e.amount > 0 && e.date === '2026-11-20'));
  assert.ok(nov.some((e) => e.kind === 'loan' && e.amount < 0 && e.date === '2026-11-15'));
  // в демо поступления выписки — не выплаты работодателя: вывод по-прежнему считает до зарплаты
  assert.equal(M.verdict(fc).payout, 'salary');
});

test('И-4: выписка может только уменьшить или убрать кредитный лимит — не больше, чем до импорта, и только если нехватку видит прогноз банка', () => {
  const before = M.offers(demo());
  const limBefore = Object.values(before.byId).find((o) => o.type === 'limit');
  // согласие «Учитывать выписки в предложениях банка» (решение 1): выписка может только уменьшить или убрать лимит
  const s = M.addStatement({ ...demo(), statementOffers: true }, story);
  const after = M.offers(s);
  const limAfter = Object.values(after.byId).find((o) => o.type === 'limit');
  assert.ok(limBefore, 'до импорта лимит есть');
  if (limAfter) {
    assert.ok(limAfter.limit <= limBefore.limit, `лимит ${limAfter.limit} ≤ ${limBefore.limit}`);
    assert.equal(limAfter.basis, 'bank_statement');
    assert.equal(limAfter.importOn, true);
  }
  // без этого согласия (по умолчанию) выписка на кредит не влияет: лимит — тот же, что без выписки, с basis bank
  for (const so of [undefined, null, false]) {
    const plain = Object.values(M.offers(M.addStatement({ ...demo(), statementOffers: so }, story)).byId).find((o) => o.type === 'limit');
    if (!plain) continue;
    for (const k of ['limit', 'cost', 'days', 'payday', 'rate']) assert.equal(plain[k], limBefore[k], `${String(so)}: ${k}`);
    assert.equal(plain.basis, 'bank');
    assert.equal(plain.bankOnly, true);
    assert.equal(plain.importOn, false);
  }
  // рассрочка от выписки не зависит ни с согласием, ни без него
  const inst = (o) => Object.values(o.byId).find((x) => x.type === 'installment');
  for (const st of [s, M.addStatement(demo(), story)]) {
    const a = inst(M.offers(st)), b = inst(before);
    assert.equal(!!a, !!b);
    if (a) { assert.equal(a.overpay, b.overpay); assert.equal(a.basis, 'bank'); }
  }
  // без согласия на предложения кредита нет вовсе (И-1)
  const noConsent = M.offers(M.addStatement(M.initialState(ctx, { offersConsent: null }), story));
  assert.equal(Object.values(noConsent.byId).filter((o) => o.kind === 'credit' || o.kind === 'partner').length, 0);
  // «Мои выписки»: ни кредитных, ни партнёрских предложений
  const sctx = M.buildStatementsContext(calJson, '2026-10-11');
  const st = M.offers(M.addStatement(M.initialState(sctx, { offersConsent: true }), story));
  assert.equal(Object.values(st.byId).filter((o) => o.kind === 'credit' || o.kind === 'partner').length, 0);
});

test('Переводы между своими счетами — не траты и не регулярные операции; повторный импорт не дублирует операции (4.5.1, 4.7.9)', () => {
  const s = M.addStatement(demo(), story);
  const own = s.stOps.filter((o) => o.ownTransfer);
  assert.ok(own.length >= 1, 'в примере есть переводы между своими счетами');
  for (const m of ['2026-07', '2026-08', '2026-09', '2026-10']) {
    for (const c of M.spendView(s, m).cats) {
      const ops = M.categoryOps(s, m, c.id);
      assert.ok(ops.every((o) => !o.ownTransfer), `${m}/${c.id}: без своих переводов`);
    }
  }
  const ownIds = new Set(own.map((o) => o.id));
  assert.ok(s.stRec.every((r) => (r.operationIds || []).every((id) => !ownIds.has(id))));
  const again = M.planImport(s, story);
  assert.equal(again.added, 0);
  assert.equal(again.already, true);
  const s2 = M.addStatement(s, story);
  assert.equal(s2.stOps.length, s.stOps.length);
  assert.equal(s2.stRec.length, s.stRec.length, 'регулярные операции не дублируются');
});

test('Возврат покупки уменьшает траты своей категории; refunds — сумма возвратов (4.5.1)', () => {
  const s = M.addStatement(demo(), story);
  const months = ['2026-07', '2026-08', '2026-09', '2026-10'];
  const withRefund = months.map((m) => M.spendView(s, m)).find((v) => v.refunds > 0);
  assert.ok(withRefund, 'в примере есть возврат покупки');
  const refund = M.spendOps(s).find((o) => o.type === 'refund' && o.date >= withRefund.from && o.date <= withRefund.to);
  const cat = M.categoryInfo(refund, s.rules).id;
  const ops = M.categoryOps(s, withRefund.month, cat);
  const sum = ops.reduce((a, o) => a - o.amount, 0);
  const row = withRefund.cats.find((c) => c.id === cat);
  assert.ok(row && Math.abs(row.amount - sum) < 0.01, 'сумма категории = покупки минус возврат');
});

test('Правка категории: «для всех» — по контрагенту, одна операция — по id; число переносимых операций (4.5.3, Д-15, Д-20)', () => {
  const s = demo();
  const op = M.spendOps(s).find((o) => o.counterparty === 'Кофейня «Утро»');
  assert.ok(op);
  const n = M.ruleScope(s, op);
  assert.ok(n > 1);
  const all = M.withCategoryRule(s, op, 'groceries', 'all');
  assert.deepEqual(all.rules[all.rules.length - 1], { match: { counterparty: 'Кофейня «Утро»' }, category: 'groceries', source: 'bank' });
  const moved = M.spendOps(all).filter((o) => o.counterparty === 'Кофейня «Утро»').every((o) => M.categoryInfo(o, all.rules).id === 'groceries');
  assert.ok(moved, 'правило переносит все операции этого магазина');
  assert.equal(M.categoryInfo(op, all.rules).source, 'rule');
  const one = M.withCategoryRule(s, op, 'other', 'one');
  assert.equal(M.categoryInfo(op, one.rules).source, 'user');
  assert.equal(M.categoryInfo(M.spendOps(s).find((o) => o.counterparty === 'Кофейня «Утро»' && o.id !== op.id), one.rules).source === 'user', false);
  // у переводов людям и наличных правило «для всех» не предлагается
  assert.equal(M.ruleAllowed({ counterparty: 'Перевод физлицу', type: 'transfer', amount: -100 }), false);
  assert.equal(M.ruleAllowed({ counterparty: 'Снятие наличных', type: 'cash', amount: -100 }), false);
  assert.equal(M.ruleAllowed(op), true);
});

test('P-9: правки категорий по выписке удаляются вместе с ней, правки по данным банка остаются; хранение — с источником', () => {
  let s = M.addStatement(demo(), story);
  const acc = s.accounts[0];
  const stOp = M.spendOps(s).find((o) => o.accountId === acc.id && o.counterparty);
  const bankOp = M.spendOps(s).find((o) => !o.accountId && o.counterparty === 'Кофейня «Утро»');
  assert.ok(stOp && bankOp);
  s = M.withCategoryRule(s, stOp, 'other', 'one');
  s = M.withCategoryRule(s, stOp, 'groceries', 'all');
  s = M.withCategoryRule(s, bankOp, 'cafe', 'one');
  assert.deepEqual(s.rules.map((r) => [r.source, r.accountId || null]), [['statement', acc.id], ['statement', acc.id], ['bank', null]]);
  // хранение и восстановление сохраняют источник и выписку
  const rec = M.storedRecords(s);
  const back = M.restoreRecords(M.initialState(ctx, { offersConsent: null }), rec, '2026-10-11');
  assert.deepEqual(back.rules.map((r) => r.source), ['statement', 'statement', 'bank']);
  // удаление выписки: её правки уходят, правка по операции банка остаётся
  const after = M.removeStatement(s, acc.id);
  assert.deepEqual(after.rules, [{ match: { id: bankOp.id }, category: 'cafe', source: 'bank' }]);
  // правка по выписке, которой больше нет на устройстве, не восстанавливается
  const orphan = { ...rec, [M.STORE_KEYS.statements]: [], [M.STORE_KEYS.operations]: [] };
  assert.deepEqual(M.restoreRecords(M.initialState(ctx, { offersConsent: null }), orphan, '2026-10-11').rules.map((r) => r.source), ['bank']);
});

test('Проверьте платежи: найденные банком и регулярные операции выписки; подтверждение и скрытие (4.5.5)', () => {
  let s = M.addStatement(demo(), story);
  const list = M.foundList(s);
  assert.ok(list.some((x) => x.source === 'bank') && list.some((x) => x.source === 'statement'));
  const st = list.find((x) => x.source === 'statement');
  s = M.setRecurringStatus(s, 'statement', st.id, 'hidden');
  assert.ok(!M.foundList(s).some((x) => x.id === st.id));
  assert.ok(M.regularView(s).hidden.some((r) => r.id === st.id));
  const fc = M.forecast(s);
  assert.ok(!fc.days.some((d) => d.events.some((e) => e.recurringId === st.id)), 'скрытая операция не в прогнозе');
});

test('Удаление выписки: операции, регулярные события и прогноз — как до импорта (4.8)', () => {
  const s0 = demo();
  const s = M.removeStatement(M.addStatement(s0, story), M.statementAccountId(story.statement));
  assert.equal(s.accounts.length + s.stOps.length + s.stRec.length, 0);
  assert.equal(M.forecast(s).opening, M.forecast(s0).opening);
  assert.equal(M.removeAllStatements(M.addStatement(s0, storyCsv)).stOps.length, 0);
});

test('«Мои выписки»: «сегодня» — дата устройства, без остатка в выписке — «Указать остаток», с остатком — прогноз (4.1.1, 4.10)', () => {
  const sctx = M.buildStatementsContext(calJson, '2026-11-23');
  assert.equal(sctx.asOf, '2026-11-23');
  assert.equal(sctx.horizonEnd, '2027-01-22');
  const empty = M.initialState(sctx);
  assert.equal(empty.mode, 'statements');
  assert.equal(M.forecast(empty).noBalance, true);
  const csv = M.addStatement(M.initialState(sctx), storyCsv);
  assert.equal(M.forecast(csv).noBalance, true, 'в CSV примера нет остатка');
  const fcCsv = M.forecast(csv);
  const evCsv = M.monthEvents(csv, '2026-11', fcCsv);
  const daysCsv = fcCsv.days.filter((d) => d.date.startsWith('2026-11')).map((d) => M.dayInfo(csv, d.date, fcCsv, evCsv));
  assert.ok(daysCsv.length && daysCsv.every((d) => d.balance === null && d.char.key !== 'short'), 'без остатка нет ни остатка дня, ни «не хватит»');
  const withBal = { ...csv, settings: { balance: 30000 } };
  const fc = M.forecast(withBal);
  assert.equal(fc.noBalance, false);
  assert.equal(fc.opening, 30000);
  const pdf = M.addStatement(M.initialState(sctx), story);
  const fc2 = M.forecast(pdf);
  assert.equal(fc2.noBalance, false);
  assert.equal(fc2.estimated, true);
  assert.ok(fc2.days.some((d) => d.events.some((e) => e.payout === true)), 'регулярные поступления выписки — выплаты');
  assert.ok(M.statementHistory(pdf), 'история выписки длиннее 4 недель');
  assert.equal(M.isOffDay('2027-01-04', sctx.cal), false, 'вне производственного календаря праздники не учитываются');
});

test('Редкие траты по выпискам: подписи «тихо» нет, «много трат» остаётся; плотная история — как раньше (4.10)', () => {
  const sctx = M.buildStatementsContext(calJson, '2026-11-23');
  const h = M.statementHistory(M.addStatement(M.initialState(sctx), story));
  const spendDays = h.days.filter((x) => x.amount > 0).length;
  assert.ok(spendDays < h.days.length / 2, `в примере траты в ${spendDays} днях из ${h.days.length}`);
  assert.equal(h.sparse, true);
  const dates = M.datesBetween(h.from, h.to);
  const keys = dates.map((d) => M.dayCharacter(h, d).key);
  assert.ok(!keys.includes('quiet'), 'при редких тратах «тихо» не ставится');
  assert.ok(keys.includes('busy'), '«много трат» остаётся');
  assert.equal(M.dayCharacter(h, dates[0], { off: true }).key === 'quiet', false);
  const dense = { ...h, sparse: false };
  assert.ok(dates.some((d) => M.dayCharacter(dense, d).key === 'quiet'), 'без флага sparse «тихо» снова возможно');
  assert.equal(ctx.history.sparse, undefined, 'история банка (демо) флага не имеет');
});

test('Хранение «Мои выписки»: только поля белого списка, операции старше 13 месяцев удаляются (data-protection.md, §3)', () => {
  const sctx = M.buildStatementsContext(calJson, '2026-11-23');
  const s = M.addStatement(M.initialState(sctx), story);
  const rec = M.storedRecords(s);
  assert.deepEqual(Object.keys(rec).sort(), ['fc.operations', 'fc.recurring', 'fc.rules', 'fc.statements']);
  for (const k of Object.keys(rec)) assert.ok(k.startsWith('fc'));
  const json = JSON.stringify(rec);
  for (const bad of ['"name":', 'file', 'password', 'header']) assert.ok(!json.includes(bad), `в записях нет «${bad}»`);
  const back = M.restoreRecords(M.initialState(sctx), JSON.parse(json), '2026-11-23');
  assert.equal(back.stOps.length, s.stOps.length);
  assert.equal(back.accounts.length, 1);
  const later = M.restoreRecords(M.initialState(sctx), JSON.parse(json), '2027-09-01');
  assert.ok(later.stOps.every((o) => o.date >= '2026-08-01'), 'старше 13 месяцев — удалены');
  const never = M.restoreRecords(M.initialState(sctx), JSON.parse(json), '2028-01-01');
  assert.equal(never.accounts.length, 0);
  assert.equal(never.stRec.length, 0);
});

test('auditEvents: коды, числа, даты и флаги проходят; кириллица, длинные номера и вложенные объекты — нет (H9)', () => {
  const ok = [{ name: 'offer_shown', ts: '2026-10-11T10:00:00.000Z', offer_id: 'limit:2026-11-01', amount: 13000, basis: 'bank_statement', changed: ['balance'], first: true, deficit: null }];
  assert.deepEqual(M.auditEvents(ok), []);
  const bad = [{ name: 'x', a: 'Кофейня' }, { name: 'y', b: '4276123456789012' }, { name: 'z', c: { n: 1 } }, { name: 'w', d: 'acc 4417' }, { name: 'v', e: 1e9 }];
  assert.equal(M.auditEvents(bad).length, 5);
});

test('auditCareful v3: кредит после отключения предложений и предложения банка в «Мои выписки» — нарушения', () => {
  const shown = { name: 'offer_shown', kind: 'credit', trigger: 'gap', offer_id: 'limit:2026-11-01', group: 'gap:2026-11-01', screen: 'month', cost_rub: 80 };
  const alt = { name: 'offer_shown', kind: 'advice', trigger: 'gap', offer_id: 'cut:2026-11-01', group: 'gap:2026-11-01', screen: 'month', cost_rub: 0 };
  assert.deepEqual(M.auditCareful([alt, shown]), []);
  assert.ok(M.auditCareful([{ name: 'offer_optout', kind: 'all' }, alt, shown]).length > 0);
  assert.ok(M.auditCareful([{ name: 'data_source_switch', source: 'statements' }, alt, shown]).length > 0);
  assert.ok(M.auditCareful([alt, shown], { requireConsent: true }).length > 0, 'без согласия на предложения');
  assert.deepEqual(M.auditCareful([{ name: 'consent_changed', consent: 'offers', value: true }, alt, shown], { requireConsent: true }), []);
});

test('Регулярная операция выписки: даты повторов — тот же день месяца после конца выписки, без переноса на рабочий день', () => {
  const r = { period: 'month', dayOfMonth: 31, lastDate: '2026-10-31' };
  assert.deepEqual(M.recurringDates(r, '2026-10-31', '2027-01-31'), ['2026-11-30', '2026-12-31', '2027-01-31']);
  const w = { period: 'week', lastDate: '2026-10-05' };
  assert.deepEqual(M.recurringDates(w, '2026-10-10', '2026-10-27'), ['2026-10-12', '2026-10-19', '2026-10-26']);
});
