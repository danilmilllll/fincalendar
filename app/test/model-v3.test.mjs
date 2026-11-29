// Тесты модели MVP v3: вывод блока 1, траты по категориям, выписки других банков в прогнозе, правило И-4,
// хранение на устройстве и проверка журнала. npm test (tools/ci/run-tests.mjs) или node --test app/test/model-v3.test.mjs. Node 18+, без зависимостей.
// Ожидания — docs/ux/mvp-v3-spec.md (разделы 4–8) и синтетический пример app/samples/statements/story-other-bank.*.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as M from '../src/model.js';
import { importStatement } from '../src/statement/index.js';
import { loadPdfjs } from '../../tools/statement-cli.mjs';
import { amountBand } from '../src/scenarios.js';
import { hash32, hashLetters } from '../src/statement/text.js';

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

test('С согласием «Учитывать выписки и мои планы» лимит считается по прогнозу с выпиской — в пределах предодобренного и предварительно; без согласия выписка на кредит не влияет', () => {
  const before = M.offers(demo());
  const limBefore = Object.values(before.byId).find((o) => o.type === 'limit');
  const s = M.addStatement({ ...demo(), statementOffers: true }, story);
  const after = M.offers(s);
  const limAfter = Object.values(after.byId).find((o) => o.type === 'limit');
  assert.ok(limBefore, 'до импорта лимит есть');
  if (limAfter) {
    assert.ok(limAfter.limit <= ctx.preapproved.credit_limit.amount, `лимит ${limAfter.limit} в пределах предодобренного`);
    assert.equal(limAfter.basis, 'bank_statement');
    assert.equal(limAfter.importOn, true);
    assert.equal(limAfter.preliminary, true, 'расчёт по выписке — предварительный');
  }
  // без этого согласия (по умолчанию) выписка на кредит не влияет: лимит — тот же, что без выписки, с basis bank
  for (const so of [undefined, null, false]) {
    const plain = Object.values(M.offers(M.addStatement({ ...demo(), statementOffers: so }, story)).byId).find((o) => o.type === 'limit');
    assert.ok(plain, `${String(so)}: лимит есть и с выпиской`);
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

/** Кредитные и партнёрские предложения — повод, сумма, срок и стоимость, без идентификаторов (DP-12). */
const creditSig = (res) => Object.values(res.byId).filter((o) => (o.kind === 'credit' || o.kind === 'partner') && o.status !== 'accepted')
  .map((o) => [o.type, o.trigger, o.limit ?? o.amount ?? 0, o.cost_rub ?? 0, o.days ?? '', o.payday ?? '', o.rate ?? '', o.months ?? '', o.overpay ?? ''].join('|')).sort();
const csvSample = (name) => importStatement({ bytes: sample(name), name }, { today: ctx.asOf, knownOps: ctx.transactions });

test('DP-12: без согласия «Учитывать выписки» предложения банка — как без выписки, даже если с выпиской денег хватает', async () => {
  const before = M.offers(demo());
  const sigBefore = creditSig(before);
  assert.ok(sigBefore.filter((x) => x.startsWith('limit|')).length >= 2, 'у демо-клиента два лимита к нехватке');
  // выписка с остатком: с ней денег хватает в день нехватки по данным банка (export-currency-column.csv — 1 ноября)
  // или нехватка календаря другая (export-comma-overdraft.csv — 7 ноября и 26 декабря вместо 1 ноября и 26 декабря)
  const rich = await csvSample('export-comma-overdraft.csv');
  const fx = await csvSample('export-currency-column.csv');
  for (const [name, res] of [['story-other-bank.pdf', story], ['story-other-bank.csv', storyCsv], ['export-comma-overdraft.csv', rich], ['export-currency-column.csv', fx]]) {
    assert.ok(res.ok, name);
    for (const so of [undefined, null, false]) {
      const s = M.addStatement({ ...demo(), statementOffers: so }, res);
      const after = M.offers(s);
      assert.deepEqual(creditSig(after), sigBefore, `${name}, ${String(so)}: кредитные и партнёрские предложения — как без выписки`);
      for (const g of after.groups) {
        const credit = g.offers.filter((o) => o.kind === 'credit' && o.status === 'new');
        if (!credit.length) continue;
        // кредит — только рядом с бесплатным вариантом той же группы (C-17), лимит подписан «по данным банка»
        assert.ok(g.offers.some((o) => (o.kind === 'advice' || o.kind === 'savings') && o.status === 'new'), `${name}: ${g.id} — бесплатный вариант рядом`);
        for (const o of credit.filter((x) => x.type === 'limit')) { assert.equal(o.bankOnly, true, `${name}: ${o.id}`); assert.equal(o.basis, 'bank'); }
      }
      // группа «по данным банка» — не потребность календаря: на главном экране её нет
      const extra = after.groups.filter((g) => g.bankOnly);
      for (const g of extra) {
        assert.ok(!after.needs.some((n) => n.id === g.id), `${name}: ${g.id} не в потребностях`);
        assert.ok(g.offers.every((o) => o.group === g.id && o.bankGap === true && o.basis === 'bank'));
        assert.ok(!M.monthView(s, '2026-10', after).cards.some((c) => c.id === g.id));
      }
      if (name === 'export-currency-column.csv') assert.deepEqual(extra.map((g) => g.id), ['bank_gap:2026-11-01'], 'лимит к 1 ноября — в группе «по данным банка»');
      // нехватка календаря с выпиской есть, но другая: лимит стоит у неё, сумма и стоимость — по данным банка
      if (name === 'export-comma-overdraft.csv') {
        const lim = Object.values(after.byId).filter((o) => o.type === 'limit' && o.status === 'new');
        assert.equal(lim.length, 2, 'оба лимита на месте');
        for (const o of lim) assert.ok(after.needs.some((n) => n.id === o.group) && o.bankOnly === true && o.basis === 'bank', `${o.id}: у нехватки календаря, по данным банка`);
      }
    }
  }
  // с согласием лимиты считаются по календарю с выпиской: в пределах предодобренного, предварительно
  const withConsent = M.offers(M.addStatement({ ...demo(), statementOffers: true }, fx));
  const lims = Object.values(withConsent.byId).filter((o) => o.type === 'limit');
  for (const l of lims) assert.ok(l.limit <= ctx.preapproved.credit_limit.amount && l.preliminary === true && l.basis === 'bank_statement');
  assert.ok(!withConsent.groups.some((g) => g.bankOnly), 'с согласием групп «по данным банка» нет');
  // принятый лимит группы «по данным банка» — подключённый продукт: группа уходит, лимит — в принятых
  const s1 = M.addStatement(demo(), fx);
  const bankLimit = M.offers(s1).groups.find((g) => g.bankOnly).offers.find((o) => o.type === 'limit');
  const s2 = M.acceptOffer(s1, bankLimit);
  const o2 = M.offers(s2);
  assert.equal(o2.byId[bankLimit.id].status, 'accepted');
  assert.ok(!o2.groups.some((g) => g.bankOnly && g.offers.some((o) => o.type === 'limit' && o.status === 'new' && o.payday === bankLimit.payday)), 'тот же лимит второй раз не предлагается');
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

test('Удаление выписки: правки категорий по выписке удаляются вместе с ней, правки по данным банка остаются; хранение — с источником', () => {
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
  // вне года производственного календаря — праздники ст. 112 ТК РФ без переносов
  assert.equal(M.isOffDay('2027-01-04', sctx.cal), true, '4 января 2027 — новогодние каникулы');
  assert.equal(M.inCalendar('2027-01', sctx.cal), false);
});

test('Стык 2026 и 2027 годов: праздники ст. 112 ТК РФ без переносов, выплата с праздников — накануне', () => {
  const cal = M.makeCalendar(calJson);
  // январь 2027: 1–8 — праздники, 9–10 — выходные, 11-е — первый рабочий день
  const jan = M.monthDays('2027-01').slice(0, 12).map((d) => M.isOffDay(d, cal));
  assert.deepEqual(jan, [true, true, true, true, true, true, true, true, true, true, false, false]);
  for (const d of ['2027-02-23', '2027-03-08', '2027-05-01', '2027-05-09', '2027-06-12', '2027-11-04']) assert.equal(M.isHoliday(d, cal), true, d);
  // без переносов: понедельники после праздников на выходных — рабочие, пока календаря 2027 нет в данных
  for (const d of ['2027-05-03', '2027-05-10', '2027-06-14']) assert.equal(M.isOffDay(d, cal), false, d);
  // в 2026 году — только календарь из данных: 31 декабря — нерабочий по постановлению, 9 мая (суббота) — не в списке будней
  assert.equal(M.isOffDay('2026-12-31', cal), true);
  assert.equal(M.isOffDay('2026-12-30', cal), false);
  assert.deepEqual([M.isHoliday('2026-03-08', cal), M.isHoliday('2026-03-09', cal)], [true, true], '8 марта 2026 — воскресенье, выходной перенесён на 9 марта');
  // 10 января 2027 — воскресенье после каникул: выплата накануне, 30 декабря 2026
  assert.equal(M.payDate('2027-01', 10, cal), '2026-12-30');
  assert.equal(M.payDate('2027-01', 25, cal), '2027-01-25');
  // «Мои выписки» 20 декабря: горизонт 60 дней заходит в 2027 год, январские каникулы — нерабочие
  const sctx = M.buildStatementsContext(calJson, '2026-12-20');
  const st = M.initialState(sctx);
  const fc = M.forecast(st);
  const info = M.dayInfo(st, '2027-01-05', fc, M.monthEvents(st, '2027-01', fc));
  assert.deepEqual([info.off, info.holiday], [true, true]);
});

test('Подпись дня: выплата и платёж от 50 000 ₽ или больше поступления в один день — «платёж», иначе «доход»', () => {
  // клиент с запасом: 10 декабря зарплата 64 598 ₽ и оплата обучения 120 000 ₽, остаток в плюсе
  const reserve = M.initialState({ ...ctx, balance: 120000 });
  const fc = M.forecast(reserve);
  const ev = M.monthEvents(reserve, '2026-12', fc);
  const dec10 = M.dayInfo(reserve, '2026-12-10', fc, ev);
  assert.ok(dec10.balance > 0 && dec10.payout && dec10.payment);
  assert.equal(dec10.char.key, 'payment');
  assert.equal(-dec10.payment.amount, 120000, 'в листе дня — самый крупный платёж');
  // в день аванса без крупных платежей — «доход»
  assert.equal(M.dayInfo(reserve, '2026-10-23', fc, M.monthEvents(reserve, '2026-10', fc)).char.key, 'payout');
  const h = ctx.history;
  const inc = { amount: 58725 }, small = { amount: -9000 }, big = { amount: -60000 }, more = { amount: -59000 };
  assert.equal(M.dayCharacter(h, '2026-12-08', { payout: inc, payment: small, paymentFirst: false }).key, 'payout');
  assert.equal(M.dayCharacter(h, '2026-12-08', { payout: inc, payment: big, paymentFirst: true }).key, 'payment');
  assert.equal(M.dayCharacter(h, '2026-12-08', { payout: inc, payment: more, paymentFirst: true }).key, 'payment');
  assert.equal(M.dayCharacter(h, '2026-12-08', { future: true, balance: -1, payout: inc, payment: big, paymentFirst: true }).key, 'short', '«не хватит» важнее всего');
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

test('Журнал при выписке: коды сеанса r1, r2…, корзины сумм и размера файла, без дат и значений из данных выписки', () => {
  const s = M.addStatement(demo(), story);
  assert.ok(s.stRec.length >= 2, 'в примере есть регулярные операции выписки');
  // всё, что вычислено из данных выписки: идентификаторы, маска, описания, контрагенты, суммы
  const secret = new Set();
  const add = (v) => { if (v != null && v !== '') secret.add(String(v)); };
  for (const r of s.stRec) { add(r.id); add(r.name); add(r.title); add(r.counterparty); add(r.amount); add(Math.abs(r.amount)); }
  for (const o of s.stOps) { add(o.id); add(o.description); add(o.counterparty); add(o.amount); add(Math.abs(o.amount)); }
  for (const a of s.accounts) { add(a.id); add(a.mask); add(String(a.mask || '').replace(/\D/g, '')); }
  const codes = new Map();
  const params = s.stRec.map((r) => M.recurringEventParams(r, 'statement', codes));
  params.forEach((p, i) => {
    assert.equal(p.id, `r${i + 1}`, 'порядковый код сеанса, а не идентификатор из выписки');
    assert.equal(p.source, 'statement');
    for (const [k, v] of Object.entries(p)) if (v != null) assert.ok(!secret.has(String(v)), `${k}=${v} совпадает с данными выписки`);
  });
  // тот же платёж — тот же код; другой сеанс — коды заново, из данных выписки не вычисляются
  assert.equal(M.recurringEventParams(s.stRec[1], 'statement', codes).id, 'r2');
  assert.equal(M.recurringEventParams(s.stRec[1], 'statement', new Map()).id, 'r1');
  assert.deepEqual(M.recurringEventParams({ id: 'rec-rent' }, 'bank', codes), { id: 'rec-rent', source: 'bank' });
  assert.deepEqual(M.auditEvents(params.map((p) => ({ name: 'recurring_confirm', ts: '2026-10-11T10:00:00.000Z', ...p }))), []);
  // демо-клиент с выпиской в прогнозе: суммы — корзинами, отдельные даты — null; «Мои выписки» — суммы тоже null
  const raw = { offer_id: 'limit:2026-11-01', amount: 13000, cost_rub: 120, deficit: 5000, min_balance: -300, date: '2026-11-01', kind: 'credit', basis: 'bank_statement' };
  const bs = M.scrubParams(raw, 'bank_statement', amountBand);
  assert.equal(bs.amount, amountBand(13000));
  assert.equal(bs.cost_rub, amountBand(120));
  assert.equal(bs.min_balance, amountBand(300));
  assert.equal(bs.date, null);
  assert.equal(bs.offer_id, 'limit:d', 'дата внутри кода заменена');
  assert.equal(bs.kind, 'credit');
  const st = M.scrubParams(raw, 'statements', amountBand);
  for (const k of ['amount', 'cost_rub', 'deficit', 'min_balance', 'date']) assert.equal(st[k], null, k);
  assert.equal(M.scrubParams(raw, null, amountBand), raw, 'без выписки журнал не меняется');
  // ноль в корзину не переводится и остаётся числом 0 (metrics.md, п. 5.3): у бесплатного варианта стоимость 0, а у
  // кредита с нулевой стоимостью проверка «аккуратно» видит неназванную цену; в «Мои выписки» суммы — null всегда
  const zero = { offer_id: 'cut:2026-11-01', group: 'gap:2026-11-01', amount: 0, cost_rub: 0, deficit: 0, min_balance: 0, gap_date: '2026-11-01', min_date: '2026-11-09' };
  const z = M.scrubParams(zero, 'bank_statement', amountBand);
  assert.deepEqual([z.amount, z.cost_rub, z.deficit, z.min_balance], [0, 0, 0, 0]);
  assert.deepEqual([z.offer_id, z.group, z.gap_date, z.min_date], ['cut:d', 'gap:d', null, null]);
  assert.equal(M.scrubParams({ offer_id: 'limit:2026-11-01:2026-11-10' }, 'bank_statement', amountBand).offer_id, 'limit:d:d', 'все даты внутри кода');
  const zs = M.scrubParams(zero, 'statements', amountBand);
  assert.deepEqual([zs.amount, zs.cost_rub, zs.deficit, zs.min_balance, zs.gap_date, zs.min_date, zs.offer_id], [null, null, null, null, null, null, 'cut:d']);
  // корзины — коды шкалы amount_band, а не рубли: 120 ₽ и 13 000 ₽ — разные корзины, точной суммы нет
  const scale = new Set(['lt5k', '5k_15k', '15k_50k', '50k_150k', '150k_500k', 'ge500k']);
  for (const v of [1, 120, 4999, 5000, 13000, 49999, 150000, 499999, 500000, 2e6]) assert.ok(scale.has(M.scrubParams({ amount: v }, 'bank_statement', amountBand).amount), String(v));
  assert.equal(M.scrubParams({ amount: -13000 }, 'bank_statement', amountBand).amount, amountBand(13000), 'знак не раскрывается');
  // размер файла — корзинами: до 100, до 500, до 2000 и больше 2000 КБ; неизвестен — null
  assert.deepEqual([1, 102400, 102401, 512000, 512001, 2048000, 2048001].map(M.sizeBand), ['lt100', 'lt100', '100_500', '100_500', '500_2000', '500_2000', 'ge2000']);
  assert.deepEqual([0, -1, null, undefined, NaN, 'x'].map(M.sizeBand), [null, null, null, null, null, null]);
  // регулярные платежи выписки в журнале: category и kind — только коды; текст вместо кода — null
  const rp = M.recurringEventParams({ id: 'rec-abcdefg', category: 'Кафе', kind: 'subscription' }, 'statement', new Map());
  assert.deepEqual(rp, { id: 'r1', source: 'statement', category: null, kind: 'subscription' });
});

test('Журнал при выписке: ни одно значение не совпадает с данными выписки и с хешами от них', () => {
  const s = M.addStatement(demo(), story);
  // хеши, из которых модуль разбора строит идентификаторы, — и от полей выписки, и части самих идентификаторов
  const secret = new Set();
  const add = (v) => { if (v == null || v === '') return; const x = String(v); secret.add(x); secret.add(hash32(x)); secret.add(hashLetters(x)); };
  for (const r of s.stRec) { add(r.id); add(r.title); add(r.counterparty); add(r.amount); add(Math.abs(r.amount)); add(r.lastDate); add(r.dayOfMonth); }
  for (const o of s.stOps) { add(o.id); add(o.counterparty); add(o.amount); add(Math.abs(o.amount)); }
  for (const a of s.accounts) { add(a.id); add(a.mask); add(String(a.mask || '').replace(/\D/g, '')); add(a.periodFrom); add(a.periodTo); add(a.closing); }
  for (const id of [...s.stRec.map((r) => r.id), ...s.stOps.map((o) => o.id), ...s.accounts.map((a) => a.id)]) for (const part of String(id).split(/[-:]/)) if (part.length >= 6) secret.add(part);
  // журнал, который интерфейс пишет при этой выписке: регулярные платежи, показы и принятие предложений, файл, разбор
  const codes = new Map();
  const res = M.offers(s);
  const journal = [
    ...s.stRec.map((r) => ({ name: 'recurring_confirm', ...M.recurringEventParams(r, 'statement', codes), confidence: r.confidence })),
    ...Object.values(res.byId).map((o) => ({ name: 'offer_shown', ...M.scrubParams(M.shownPayload(o, 'offers', 'bank_statement'), 'bank_statement', amountBand) })),
    ...res.needs.map((n) => ({ name: 'gap_warning_shown', ...M.scrubParams({ date: n.date, deficit: null, cause: n.cause, basis: 'bank_statement' }, 'bank_statement', amountBand) })),
    { name: 'forecast_update', ...M.scrubParams({ min_balance: null, min_date: res.fc.min.date, gap_date: res.fc.firstNegative, reason: 'statement_added', basis: 'bank_statement' }, 'bank_statement', amountBand) },
    { name: 'day_open', ...M.scrubParams({ date: '2026-10-20', character: 'income', surface: 'sheet' }, 'bank_statement', amountBand) },
    { name: 'statement_import_file', via: 'picker', kind: 'pdf', size_kb: M.sizeBand(sample('story-other-bank.pdf').length) },
    { name: 'statement_import_parsed', layout: story.statement.layout, rows_parsed: story.checks.rowsParsed, redacted: story.redaction.total, recurring: story.recurring.length },
  ];
  assert.ok(journal.length > 20);
  const dateRe = /\d{4}-\d{2}-\d{2}/;
  for (const e of journal) {
    for (const [k, v] of Object.entries(e)) {
      if (v == null || typeof v === 'boolean' || k === 'name') continue;
      const x = String(v);
      assert.ok(!secret.has(x), `${e.name}.${k}=${x} совпадает с данными выписки или хешем от них`);
      for (const h of secret) if (h.length >= 6 && /[a-z]/.test(h) && x.length >= h.length) assert.ok(!x.includes(h), `${e.name}.${k}=${x} содержит ${h}`);
      if (typeof v === 'string') assert.ok(!dateRe.test(x), `${e.name}.${k}=${x}: даты при выписке не пишутся`);
    }
    if (e.name === 'offer_shown') for (const k of ['amount', 'cost_rub']) assert.ok(e[k] === 0 || /^(lt5k|5k_15k|15k_50k|50k_150k|150k_500k|ge500k)$/.test(e[k]), `${e.offer_id}.${k}=${e[k]}`);
  }
  assert.deepEqual(M.auditEvents(journal.map((e) => ({ ts: '2026-10-11T10:00:00.000Z', ...e }))), []);
});

test('auditCareful v3: кредит после отключения предложений и предложения банка в «Мои выписки» — нарушения', () => {
  const shown = { name: 'offer_shown', kind: 'credit', trigger: 'gap', offer_id: 'limit:2026-11-01', group: 'gap:2026-11-01', screen: 'month', cost_rub: 80 };
  const alt = { name: 'offer_shown', kind: 'advice', trigger: 'gap', offer_id: 'cut:2026-11-01', group: 'gap:2026-11-01', screen: 'month', cost_rub: 0 };
  assert.deepEqual(M.auditCareful([alt, shown]), []);
  assert.ok(M.auditCareful([{ name: 'offer_optout', kind: 'all' }, alt, shown]).length > 0);
  assert.ok(M.auditCareful([{ name: 'data_source_switch', source: 'statements' }, alt, shown]).length > 0);
  assert.ok(M.auditCareful([alt, shown], { requireConsent: true }).length > 0, 'без согласия на предложения');
  assert.deepEqual(M.auditCareful([{ name: 'consent_changed', consent: 'offers', value: true }, alt, shown], { requireConsent: true }), []);
  // прогноз с выпиской (basis = bank_statement): стоимость — корзиной, и корзина — названная стоимость; ноль остаётся 0,
  // и кредит без названной цены — замечание и в этом режиме (metrics.md, п. 5.6)
  const scrub = (e) => ({ ...e, ...M.scrubParams(e, 'bank_statement', amountBand) });
  const so = { name: 'consent_changed', consent: 'statement_offers', value: true };
  const banded = [so, alt, { ...shown, basis: 'bank_statement' }].map(scrub);
  assert.equal(banded[2].cost_rub, 'lt5k');
  assert.deepEqual(M.auditCareful(banded), []);
  const free = [so, alt, { ...shown, basis: 'bank_statement', cost_rub: 0 }].map(scrub);
  assert.equal(free[2].cost_rub, 0);
  assert.deepEqual(M.auditCareful(free).map((p) => p[1]), ['стоимость в рублях не названа']);
  // кредитный показ по выписке без согласия «Учитывать выписки» — замечание (H10)
  assert.deepEqual(M.auditCareful([alt, { ...shown, basis: 'bank_statement' }].map(scrub)).map((p) => p[1]), ['кредит по выписке без согласия']);
});

test('Регулярная операция выписки: даты повторов — тот же день месяца после конца выписки, без переноса на рабочий день', () => {
  const r = { period: 'month', dayOfMonth: 31, lastDate: '2026-10-31' };
  assert.deepEqual(M.recurringDates(r, '2026-10-31', '2027-01-31'), ['2026-11-30', '2026-12-31', '2027-01-31']);
  const w = { period: 'week', lastDate: '2026-10-05' };
  assert.deepEqual(M.recurringDates(w, '2026-10-10', '2026-10-27'), ['2026-10-12', '2026-10-19', '2026-10-26']);
});

test('Лимит по данным банка в календаре с выпиской: закрывает только часть минуса — так и сказано, «не уйдёт в минус» не обещаем (DP-12, 25.4)', () => {
  const s = M.addStatement(demo(), storyCsv);
  const o = M.offers(s);
  const lim = Object.values(o.byId).filter((x) => x.type === 'limit' && x.status === 'new');
  assert.ok(lim.length >= 1, 'лимит к нехватке календаря есть');
  const sigBefore = Object.values(M.offers(demo()).byId).filter((x) => x.type === 'limit').map((x) => [x.limit, x.payday, x.cost].join('|'));
  for (const l of lim) {
    const n = o.needs.find((x) => x.id === l.group);
    assert.ok(n, `${l.id}: у нехватки календаря`);
    assert.equal(l.bankOnly, true);
    assert.equal(l.basis, 'bank');
    assert.equal(l.partialWhy, 'bank');
    assert.equal(l.deficit, n.deficit, 'нехватка — по календарю с выпиской');
    assert.equal(l.groupDate, n.date, 'дата в заголовке листа — дата нехватки календаря');
    assert.ok(l.partial && l.minAfter < 0, `${l.id}: после лимита минус остаётся (${l.minAfter})`);
    assert.ok(sigBefore.includes([l.limit, l.payday, l.cost].join('|')), `${l.id}: сумма, срок и цена — как без выписки`);
  }
  const first = lim.find((l) => l.group === 'gap:2026-10-31');
  assert.deepEqual([first.limit, first.deficit, Math.round(first.minAfter)], [13000, 23698, -10698]);
});

test('Своя выписка на устройстве: пример выписки не считается; после удаления последней своей выписки — false', () => {
  const s = M.addStatement(demo(), storyCsv);
  assert.equal(M.hasOwnStatements(s), true);
  assert.equal(M.hasOwnStatements({ ...s, accounts: s.accounts.map((a) => ({ ...a, sample: true })) }), false, 'пример — не выписка клиента');
  const after = M.removeStatement(s, s.accounts[0].id);
  assert.equal(M.hasOwnStatements(after), false);
  assert.equal(M.hasOwnStatements(demo()), false);
});

test('Крупный платёж, своих денег не хватает: рядом с рассрочкой — бесплатная оплата в два срока; копилка меньше 10 % суммы — не вариант', () => {
  const s = demo();
  const o = M.offers(s);
  const g = o.groups.find((x) => x.id === 'big_payment:2026-12-10');
  const n = o.needs.find((x) => x.id === g.id);
  assert.ok(n.deficit > 0 && !n.ownLow, 'в дни платежа остаток уходит в минус');
  const bm = g.offers.find((x) => x.type === 'bill_move');
  assert.ok(bm && bm.kind === 'advice' && bm.status === 'new', 'бесплатный совет');
  assert.deepEqual([bm.now, bm.rest, bm.from, bm.to, bm.partial], [56000, 64000, '2026-12-10', '2026-12-17', false]);
  assert.ok(bm.minAfter >= 0, 'в два срока минуса нет');
  const sv = g.offers.find((x) => x.type === 'savings');
  assert.ok(sv && sv.saved < sv.amount * M.RULES.saveUseful && sv.useful === false, 'копилка к 10 декабря собирает меньше 10 % — строка без кнопки');
  assert.ok(g.offers.some((x) => x.type === 'installment'), 'рассрочка — рядом с бесплатной альтернативой');
  assert.equal(n.freeAlt, true);
  // «Учесть в прогнозе»: первая часть в срок, вторая — в день выплаты; между ними остаток не ниже нуля
  const fc = M.forecast(M.acceptOffer(s, bm));
  const day = (d) => fc.days.find((x) => x.date === d);
  assert.ok(day('2026-12-10').events.some((e) => e.part === 1 && e.amount === -56000));
  assert.ok(day('2026-12-17').events.some((e) => e.part === 2 && e.amount === -64000 && e.movedFrom === '2026-12-10'));
  assert.ok(fc.days.filter((d) => d.date >= '2026-12-10' && d.date <= '2026-12-17').every((d) => d.balance >= 0));
});

test('Крупный платёж, своих денег хватает: на главном — статус без вариантов, кредитный слот не занят; копилка и рассрочка — в «Предложениях»', () => {
  const s = { ...demo(), settings: { balance: 120000 } };
  const o = M.offers(s);
  const n = o.needs.find((x) => x.trigger === 'big_payment');
  assert.equal(n.deficit, 0);
  assert.deepEqual(n.ownLow, { date: '2026-12-16', balance: 32526 });
  const card = M.monthView(s, '2026-12', o).cards.find((c) => c.id === n.id);
  assert.ok(card && !card.slot && card.variants.length === 0, 'на главном вариантов нет');
  const g = o.groups.find((x) => x.id === n.id);
  assert.ok(g.offers.some((x) => x.type === 'savings') && g.offers.some((x) => x.type === 'installment'));
});

test('«Мои выписки», выписка за 30 дней: вместо «не хватит…, а следующей выплаты нет» — «выписок мало»; нехватки нет ни в сетке, ни в «Что можно сделать»; разовый перевод человеку не растягивается на каждый день', async () => {
  const lines = ['"Дата и время","Описание","Сумма","Валюта","Остаток"'];
  let bal = 30000;
  const add = (d, text, a) => { bal = Math.round((bal + a) * 100) / 100; lines.push(`"${d}T12:00:00","${text}","${a.toFixed(2)}","RUB","${bal.toFixed(2)}"`); };
  for (let i = 0; i < 30; i++) {
    const d = new Date(Date.UTC(2026, 8, 26 + i)).toISOString().slice(0, 10);
    if (d === '2026-10-05') add(d, 'Поступление заработной платы, ООО «Вектор Плюс»', 60000);
    if (d === '2026-10-20') add(d, 'Аванс по заработной плате, ООО «Вектор Плюс»', 40000);
    if (d === '2026-10-07') add(d, 'Перевод физлицу по номеру телефона', -30000);
    add(d, 'Оплата. Продукты «Северный двор»', -(500 + ((i * 677) % 2001)));
  }
  const res = await importStatement({ bytes: new TextEncoder().encode(lines.join('\n')), name: 'month.csv' }, { today: '2026-10-26' });
  assert.ok(res.ok, res.error && res.error.code);
  const s = M.addStatement(M.initialState(M.buildStatementsContext(calJson, '2026-10-26')), res);
  const fc = M.forecast(s);
  assert.equal(M.verdict(fc).key, 'short_nopay', 'по одной выплате регулярное поступление не найти');
  const v = M.verdictFor(s, fc);
  assert.equal(v.key, 'thin');
  assert.deepEqual(v.thin, { days: 30, short: true, noIncome: true });
  // такой прогноз не показываем нигде: thin — в самом прогнозе, потребностей «не хватит» нет, у будущих дней нет
  // остатка и подписи «не хватит»; остаток на сегодня — как есть
  assert.deepEqual(fc.thin, v.thin);
  assert.deepEqual(M.offers(s, fc).needs, []);
  const neg = fc.days.find((d) => d.balance < 0);
  assert.ok(neg, 'прогноз без выплат уходит в минус');
  const di = M.dayInfo(s, neg.date, fc, []);
  assert.equal(di.balance, null);
  assert.notEqual(di.char.key, 'short');
  assert.equal(M.dayInfo(s, s.ctx.asOf, fc, []).balance, fc.opening);
  // разовый перевод 30 000 ₽ в средний день не входит: траты — только покупки
  const acc = s.accounts[0];
  const buys = s.stOps.filter((x) => x.amount < 0 && x.type !== 'transfer').reduce((a, x) => a - x.amount, 0);
  assert.equal(Math.round(M.accountDaily(s, acc)), Math.round(buys / 30));
  // в демо и при длинной истории вывод прежний
  assert.equal(M.verdictFor(demo(), M.forecast(demo())).key, M.verdict(M.forecast(demo())).key);
  assert.equal(M.forecast(demo()).thin, undefined, 'в демо прогноз показывается целиком');
  const long = M.addStatement(M.initialState(M.buildStatementsContext(calJson, '2026-10-11')), story);
  assert.equal(M.statementsThin(long), null, 'выписка за 3 месяца с зарплатой — прогноз как есть');
  assert.equal(M.forecast(long).thin, undefined);
});

test('Правило «для всех» у подписи «ИП»: по подписи и MCC — кафе у одного предпринимателя не делает кафе аптеку у другого; без MCC — одна операция', () => {
  const acc = { id: 'acc-ip', mask: '••1111', periodFrom: '2026-10-01', periodTo: '2026-10-10', closing: 1000 };
  const op = (id, mcc, day) => ({ id, accountId: acc.id, date: `2026-10-0${day}`, amount: -700, counterparty: 'ИП', mcc, type: 'purchase' });
  const s = { ...demo(), accounts: [acc], stOps: [op('ip1', 5814, 2), op('ip2', 5411, 3), op('ip3', 7230, 4), op('ip4', 5912, 5), op('ip5', null, 6)] };
  const ips = () => M.spendOps(s).filter((x) => x.accountId === acc.id);
  const before = Object.fromEntries(ips().map((x) => [x.id, M.categoryInfo(x, []).id]));
  assert.deepEqual(before, { ip1: 'cafe', ip2: 'groceries', ip3: 'health', ip4: 'health', ip5: 'other' });
  const [ip1, , , , ip5] = ips();
  assert.equal(M.ruleAllowed(ip1), true);
  assert.equal(M.ruleScope(s, ip1), 1, 'правка затронет одну операцию: другие ИП — с другим MCC');
  const r = M.withCategoryRule(s, ip1, 'groceries', 'all');
  assert.deepEqual(r.rules.at(-1).match, { counterparty: 'ИП', mcc: 5814 });
  const after = Object.fromEntries(M.spendOps(r).filter((x) => x.accountId === acc.id).map((x) => [x.id, M.categoryInfo(x, r.rules).id]));
  assert.deepEqual(after, { ...before, ip1: 'groceries' });
  // правило для «ИП» с другим MCC не заменяет первое
  const r2 = M.withCategoryRule(r, ips()[1], 'home', 'all');
  assert.equal(r2.rules.filter((x) => x.match.counterparty === 'ИП').length, 2);
  // без MCC и у других общих подписей
  assert.equal(M.ruleAllowed(ip5), false, 'без MCC — только правка одной операции');
  assert.equal(M.ruleAllowed({ counterparty: 'Самозанятый', mcc: 7230, amount: -1 }), true);
  assert.equal(M.ruleAllowed({ counterparty: 'ИП Цветы', amount: -1 }), false);
  assert.equal(M.ruleAllowed({ counterparty: 'Кофейня «Утро»', amount: -1 }), true, 'у обычного магазина — по названию, как раньше');
});

test('«Что банк узнаёт» от выписок не зависит: до и после импорта, после подтверждения платежа из выписки и с согласием «Учитывать выписки»', () => {
  const s0 = demo();
  const sig0 = M.scoringSignals(s0);
  const s1 = M.addStatement(s0, storyCsv);
  assert.deepEqual(M.scoringSignals(s1), sig0, 'после импорта');
  const s2 = M.setRecurringStatus(s1, 'statement', s1.stRec[0].id, 'confirmed');
  assert.equal(s2.stRec.find((r) => r.id === s1.stRec[0].id).status, 'confirmed');
  assert.deepEqual(M.scoringSignals(s2), sig0, 'после подтверждения регулярного платежа из выписки');
  assert.deepEqual(M.scoringSignals({ ...s2, statementOffers: true }), sig0, 'с согласием «Учитывать выписки в предложениях банка»');
});

test('«Мои деньги» с «Учитывать в прогнозе»: прибавляются к началу прогноза клиента; кредит без согласия — по данным банка', () => {
  const base = demo();
  const fc0 = M.forecast(base);
  const st = { ...base, walletUse: 15000 };
  const fc1 = M.forecast(st);
  // «На карте сейчас» не меняется, начало прогноза — на сумму записей больше
  assert.equal(fc1.now, fc0.now);
  assert.equal(fc1.opening, fc0.opening + 15000);
  assert.equal(fc1.wallet, 15000);
  assert.equal(M.walletIn({ walletUse: -5 }), 0);
  assert.equal(M.walletIn({ walletUse: 'x' }), 0);
  // прогноз только по данным банка эти записи не видит
  const fb = M.forecast(M.bankOnly(st));
  assert.equal(fb.opening, fc0.opening);
  assert.ok(M.hasOwnData(st) && !M.hasOwnData(base));
  // без согласия «Учитывать выписки и мои планы» кредитный лимит — тот же, что без записей (сумма и стоимость)
  const lim = (o) => o.groups.flatMap((g) => g.offers).filter((x) => x.type === 'limit').map((x) => [x.limit, x.cost]);
  assert.deepEqual(lim(M.offers(st)), lim(M.offers(base)));
});

test('Лимит категории в прогнозе: траты сверх лимита в прогнозе не повторяются, данные банка — без него', () => {
  const base = demo();
  const st = { ...base, limitCut: 100 };
  const d = M.forecast(base).days[3].date;
  assert.equal(M.spendFor(st, d), Math.max(0, M.spendFor(base, d) - 100));
  assert.ok(M.forecast(st).days.at(-1).balance > M.forecast(base).days.at(-1).balance);
  assert.equal(M.forecast(M.bankOnly(st)).days.at(-1).balance, M.forecast(base).days.at(-1).balance);
});
