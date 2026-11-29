# -*- coding: utf-8 -*-
"""Проверка финансовой модели Финкалендаря.

    python -X utf8 tools/finmodel/verify_finmodel.py

1. Входные величины книги (лист «Допущения») совпадают с params.py.
2. Все формулы книги вычисляются независимым вычислителем (xlsx_eval) без ошибок,
   и каждая ячейка помесячного расчёта (4 листа) совпадает с кодом модели (model.py).
3. JSON совпадает с полным пересчётом модели: сценарии, гейты, мощность, торнадо,
   безубыточность, сетки, банк-лидер, «было → стало», рычаги, пересмотры раскатки
   (наборы драйверов, порог удержания, правило «не опровергнут»), сценарий выплаты целиком,
   цена исключения для карты из расчёта покупки.
4. Версии 22.11.2026 и 24.11.2026 воспроизводятся (регрессия).
5. Сводные листы книги (формулы) совпадают с JSON; значения, записанные в книгу
   для программ без пересчёта, совпадают с вычисленными.
6. finmodel.md и finmodel-brief.md построены из JSON; нет служебных слов, локальных
   путей, обычных пробелов перед ₽ и %; ссылки — только https.
7. Инварианты продукта: правило «аккуратно», импорт выписок не увеличивает кредит и не меняет предложения
   партнёров, гейты по продуктам, ячейки сценариев на раскатке, удержание от сценария выплаты, контрольная группа.
"""
import json
import os
import re
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)

from openpyxl import load_workbook  # noqa: E402
from openpyxl.utils import column_index_from_string  # noqa: E402

import build_finmodel as B  # noqa: E402
import model as M
import new_data  # noqa: E402
import params as P  # noqa: E402
import report_md  # noqa: E402
import xlsx_eval  # noqa: E402

TOL_REL = 1e-9
TOL_ABS = 1e-6
TEXT_NONE = ("более 60", "не достигается", "не набирается за 60 мес.")

# Версия 24.11.2026 до уточнений (из finmodel-data.json той версии).
REF_V24 = {
    "pess": {"npv": -178.64872557886918, "npv_5y": -229.34512474499596, "payback": None},
    "base": {"npv": -87.7698459533731, "npv_5y": -10.709948064130936, "payback": 51},
    "opt": {"npv": 412.02999089975333, "npv_5y": 1040.512515210176, "payback": 18},
}
REF_V24_LEADER = 42.90347924867566
# Версия 28.11.2026 (старт с нуля): сценарий «С нуля» обязан её воспроизводить — NPV за 3 и 5 лет (млн ₽),
# простая окупаемость, цена пилота (млн ₽).
REF_V28 = {
    "pess": {"npv": -142.60792203963032, "npv_5y": -181.34305816899783, "payback": None,
             "loss_stop_gate": 76.53486810553008},
    "base": {"npv": -47.7731010102264, "npv_5y": 15.625003307088063, "payback": 45,
             "loss_stop_gate": 52.639013516899524},
    "opt": {"npv": 285.44913711964693, "npv_5y": 769.4320883442831, "payback": 18,
            "loss_stop_gate": 47.40970333461369},
}
# Версия 22.11.2026 (базовый сценарий).
REF_V1 = {"npv": -77.2238, "roi": -0.39512, "payback": 50, "npv_5y": -5.5537, "loss_stop_gate": 46.355,
          "unit_profit": 54.408}


def close(a, b, rel=TOL_REL, ab=TOL_ABS):
    if a is None or b is None:
        return a is None and b is None
    if isinstance(a, str) or isinstance(b, str):
        return a == b
    return abs(float(a) - float(b)) <= max(ab, rel * max(abs(float(a)), abs(float(b))))


class Report:
    def __init__(self):
        self.lines = []
        self.ok = True

    def check(self, name, passed, detail=""):
        self.lines.append(("OK  " if passed else "FAIL") + " " + name + (" — " + detail if detail else ""))
        if not passed:
            self.ok = False

    def show(self):
        for line in self.lines:
            print(line)
        print("ИТОГ: " + ("все проверки пройдены" if self.ok else "есть ошибки"))


def main():
    rep = Report()
    B.layout_assumptions()
    B.layout_calc()

    # 1. Входные величины книги = params.py
    wb = load_workbook(B.XLSX, data_only=False)
    ws = wb[B.SH_ASSUME]
    book_inputs = {sc: {} for sc in P.SCEN}
    for row in range(5, ws.max_row + 1):
        key = ws.cell(row=row, column=11).value
        if not key:
            continue
        for i, sc in enumerate(P.SCEN):
            v = ws.cell(row=row, column=4 + i).value
            if not (isinstance(v, str) and v.startswith("=")):
                book_inputs[sc][key] = v
    diffs = []
    for sc in P.SCEN:
        ref = P.raw_inputs(sc)
        if set(ref) != set(book_inputs[sc]):
            diffs.append((sc, "набор ключей", sorted(set(ref) ^ set(book_inputs[sc]))))
        for k, v in ref.items():
            if k in book_inputs[sc] and not close(book_inputs[sc][k], v, 0, 0):
                diffs.append((sc, k, book_inputs[sc][k], v))
    rep.check("входные величины книги совпадают с params.py", not diffs,
              "%d величин × 3 сценария" % len(P.raw_inputs("base")) if not diffs else repr(diffs[:5]))
    # С1 и С3 в книге — формулы от С24, С37 и С38; модель получает их тем же расчётом (params.schedule).
    for sc in P.SCEN:
        book_inputs[sc] = P.schedule(book_inputs[sc])

    vb, vp, vo = book_inputs["base"], book_inputs["pess"], book_inputs["opt"]
    res = {sc: M.summarize(book_inputs[sc]) for sc in P.SCEN}
    lead_salary = vb["mau_leader"] * vb["salary_share"] * 1e6
    lead_d, lead_s = M.run(vb, salary_mau_override=lead_salary, leader=True)

    # 2. Вычисление всех формул книги.
    ev = xlsx_eval.Workbook(B.XLSX)
    values = ev.evaluate_all()
    errs = [(k, v) for k, v in values.items() if isinstance(v, xlsx_eval.XlError)]
    rep.check("все формулы книги вычисляются без ошибок", not errs,
              "%d формул" % len(values) if not errs else repr(errs[:5]))

    n_cells = 0
    bad = []
    for which in ["pess", "base", "opt", "leader"]:
        if which == "leader":
            d, s = lead_d, lead_s
        else:
            d, s = res[which]["d"], res[which]["s"]
        at = d["at"]
        sheet = B.CALC[which]
        for key, code, name, unit, kind in B.CALC_ROWS:
            if kind == "head":
                continue
            ser = s[key]
            for t in range(1, M.N + 1):
                v = values.get((sheet, 7 + t, B.CROW[key]))
                n_cells += 1
                if not close(v, ser[t - 1]):
                    bad.append((sheet, key, t, v, ser[t - 1]))
            if kind == "flow":
                for col, val in ((4, sum(ser[:M.H])), (5, at * M.npv(ser, s["df"])), (6, sum(ser)),
                                 (7, at * M.npv(ser, s["df"], M.N))):
                    v = values.get((sheet, col, B.CROW[key]))
                    n_cells += 1
                    if not close(v, val):
                        bad.append((sheet, key, "col%d" % col, v, val))
    rep.check("помесячный расчёт книги = код модели (ячейка в ячейку, 4 листа)", not bad,
              "%d ячеек" % n_cells if not bad else repr(bad[:5]))

    bad = []
    for p in P.P:
        if not p["excel"]:
            continue
        for i, sc in enumerate(P.SCEN):
            v = values.get((B.SH_ASSUME, 4 + i, B.ROW[p["key"]]))
            if not close(v, res[sc]["d"][p["key"]]):
                bad.append((p["code"], sc, v, res[sc]["d"][p["key"]]))
    rep.check("расчётные допущения книги = код модели", not bad,
              "%d величин × 3 сценария" % sum(1 for p in P.P if p["excel"]) if not bad else repr(bad[:5]))

    # 3. JSON = пересчёт модели.
    with open(B.JSON_PATH, encoding="utf-8") as f:
        data = json.load(f)
    bad = []
    ncmp = [0]

    def cmp(name, a, b_):
        ncmp[0] += 1
        if not close(a, b_):
            bad.append((name, a, b_))
    for sc in P.SCEN:
        r = res[sc]
        e = data["scenarios"][sc]
        cmp(sc + ".npv", e["npv_3y_mln_rub"], r["npv"] / 1e6)
        cmp(sc + ".npv5", e["npv_5y_mln_rub"], r["npv_5y"] / 1e6)
        # NPV до налога не публикуется; NPV после налога = (1 − налог) × NPV потока до налога.
        cmp(sc + ".npv_tax", e["npv_3y_mln_rub"], (1 - book_inputs[sc]["tax"]) * r["npv_pre"] / 1e6)
        if "npv_3y_pre_tax_mln_rub" in e or "npv_5y_pre_tax_mln_rub" in e:
            bad.append((sc + ".npv_pre_published", True, False))
        cmp(sc + ".roi", e["roi_3y"], r["roi"])
        cmp(sc + ".payback", e["payback_month"], r["payback"])
        cmp(sc + ".disc_payback", e["discounted_payback_month"], r["disc_payback"])
        cmp(sc + ".peak", e["peak_funding_mln_rub"], r["peak"] / 1e6)
        for y in range(3):
            cmp(sc + ".rev%d" % y, e["revenue_total_by_year_mln_rub"][y], r["years"]["Rtot"][y] / 1e6)
            cmp(sc + ".cost%d" % y, e["costs_total_by_year_mln_rub"][y], r["years"]["Ctot"][y] / 1e6)
            for k in M.REV:
                cmp(sc + "." + k + str(y), e["revenue_by_year_mln_rub"][M.REV_KEYS[k]][y], r["years"][k][y] / 1e6)
            for k in M.COST:
                cmp(sc + "." + k + str(y), e["costs_by_year_mln_rub"][M.COST_KEYS[k]][y], r["years"][k][y] / 1e6)
        for y in range(5):
            cmp(sc + ".pl.profit%d" % y, e["pl_mln_rub"]["profit"]["years"][y], r["years"]["profit"][y] / 1e6)
            cmp(sc + ".pl.tax%d" % y, e["pl_mln_rub"]["tax"]["years"][y],
                r["years"]["profit"][y] * book_inputs[sc]["tax"] / 1e6)
        u = e["unit_economics_2029_rub_per_active_user"]
        cmp(sc + ".ue.profit", u["profit"], r["ue"]["profit"])
        cmp(sc + ".ue.rev", u["revenue_total"], r["ue"]["Rtot"])
        cmp(sc + ".ue.contrib", u["contribution"], r["ue"]["contrib"])
        cmp(sc + ".cv.net", e["client_value_rub_per_active_user_year"]["net"], r["cv"]["net"])
        pl = e["pilot"]
        cmp(sc + ".pilot.gate", pl["loss_if_stopped_at_gate_mln_rub"], r["pilot"]["loss_stop_gate"] / 1e6)
        cmp(sc + ".pilot.pv", pl["pv_to_gate_mln_rub"], r["pilot"]["pv_to_gate"] / 1e6)
        cmp(sc + ".pilot.fwd36", pl["forward_npv_to_36_mln_rub"], r["pilot"]["fwd_36"] / 1e6)
        cmp(sc + ".pilot.fwd_dec", pl["forward_npv_decision_mln_rub"], r["pilot"]["fwd_dec"] / 1e6)
        cmp(sc + ".pilot.fwd60", pl["forward_npv_to_60_mln_rub"], r["pilot"]["fwd_60"] / 1e6)
        # NPV = PV до гейта + NPV вперёд (проверка разложения).
        cmp(sc + ".pilot.split", (r["pilot"]["pv_to_gate"] + r["pilot"]["fwd_36"]) / 1e6, r["npv"] / 1e6)
        ch = e["scenario_channel"]
        cmp(sc + ".scen.npv", ch["npv_3y_mln_rub"], r["scen"]["npv"] / 1e6)
        cmp(sc + ".scen.npv5", ch["npv_5y_mln_rub"], r["scen"]["npv_5y"] / 1e6)
        for k in M.SCEN_REV:
            cmp(sc + ".scen." + k, ch["npv_3y_by_driver_mln_rub"][M.REV_KEYS[k]], r["scen"]["by"][k] / 1e6)
        cmp(sc + ".scen.C7", ch["npv_3y_by_driver_mln_rub"][M.COST_KEYS["C7"]], r["scen"]["by"]["C7"] / 1e6)
        noscen = M.summarize(book_inputs[sc], scen=False)
        cmp(sc + ".noscen", ch["npv_without_channel_3y_mln_rub"], noscen["npv"] / 1e6)
        cell = pl["scenario_cell"]
        for k, v in r["pilot"]["cell"].items():
            cmp(sc + ".cell." + k, cell[B.CELL_JSON[k]], v / 1e6 if k in B.CELL_MLN else v)
        g2 = data["gate2"][sc]
        rp = r["pilot"]
        cmp(sc + ".gate2.month", g2["cohort_month"], rp["cohort_month"])
        cmp(sc + ".gate2.calc", g2["credit_for_all_month_calc"], rp["m_monet_calc"])
        # Гейт 2 по каждому продукту: «мостик», рассрочка (с рассрочкой из расчёта покупки), карта.
        cmp(sc + ".gate2.bridge.cohort", g2["bridge"]["cohort_month"], rp["cohort_month"])
        cmp(sc + ".gate2.bridge.calc", g2["bridge"]["gate_month_calc"], rp["m_monet_calc"])
        cmp(sc + ".gate2.bridge.month", g2["bridge"]["gate_month"], rp["m_monet"])
        cmp(sc + ".gate2.inst.cohort", g2["installment"]["cohort_month"], rp["cohort_i_month"])
        cmp(sc + ".gate2.inst.calc", g2["installment"]["gate_month_calc"], rp["m_monet_inst_calc"])
        cmp(sc + ".gate2.inst.month", g2["installment"]["gate_month"], rp["m_monet_inst"])
        cmp(sc + ".gate2.card.month", g2["purchase_card"]["cards_month"], rp["cards_month"])
        cmp(sc + ".gate2.card.cohort_ready", g2["purchase_card"]["cohort_ready_month"], rp["m_monet_card_cohort"])
        cmp(sc + ".gate2.card.margin", g2["purchase_card"]["card_margin_rub"], r["d"]["card_margin"])
        cmp(sc + ".gate2.card.calc", g2["purchase_card"]["gate_month_calc"], rp["m_monet_card_calc"])
        # Гейт 2 карты открывается, только если маржа карты Д30 больше нуля; иначе — за горизонтом (null в JSON).
        cmp(sc + ".gate2.card.calc_rule", g2["purchase_card"]["gate_month_calc"],
            rp["m_monet_card_cohort"] if r["d"]["card_margin"] > 0 else M.N + 1)
        cmp(sc + ".gate2.card.input", g2["purchase_card"]["gate_month_input"], rp["m_monet_card"])
        cmp(sc + ".gate2.card.gate", g2["purchase_card"]["gate_month"],
            rp["m_monet_card"] if rp["m_monet_card"] <= M.N else None)
        cmp(sc + ".gate2.card.n", g2["purchase_card"]["cards_before_gate2"], rp["cards_before_monet"])
        cmp(sc + ".gate2.bridge_for_all", g2["bridge_for_all_month"], rp["m_monet"])
        # Цена исключения «карта всем при Д30 ≤ 0» — полный пересчёт с С20 = месяц готовности когорты.
        ex_c = M.summarize(M.with_(book_inputs[sc], m_monet_card=rp["m_monet_card_cohort"]))
        exj = g2["purchase_card"]["exception_for_all"]
        cmp(sc + ".gate2.card.exc.month", exj["month"], rp["m_monet_card_cohort"])
        cmp(sc + ".gate2.card.exc.npv", exj["npv_3y_delta_mln_rub"], (ex_c["npv"] - r["npv"]) / 1e6)
        cmp(sc + ".gate2.card.exc.npv5", exj["npv_5y_delta_mln_rub"], (ex_c["npv_5y"] - r["npv_5y"]) / 1e6)
        cmp(sc + ".timeline.inst", e["pilot"]["installment_for_all_month"], rp["m_monet_inst"])
        cmp(sc + ".timeline.card", e["pilot"]["purchase_card_for_all_month"], rp["m_monet_card"])
        cmp(sc + ".timeline.review1", e["pilot"]["review1_month"], rp["review1_month"])
        cmp(sc + ".timeline.review2", e["pilot"]["review2_month"], rp["review2_month"])
        cmp(sc + ".timeline.bridge", e["pilot"]["bridge_for_all_month"], rp["m_monet"])
        # Последний месяц ячеек «вкл / выкл» = начало раскатки + Д38 − 1; первый месяц без ячеек — на месяц позже.
        cmp(sc + ".timeline.cells_last", e["pilot"]["scenario_cells_last_month"],
            int(r["d"]["m_scale"] + r["d"]["scen_cell_months"]) - 1)
        cmp(sc + ".timeline.cells_end", e["pilot"]["scenario_cells_end_month"],
            e["pilot"]["scenario_cells_last_month"] + 1)
        cmp(sc + ".pilot.fwd_r1_60", e["pilot"]["forward_npv_after_review1_to_60_mln_rub"], rp["fwd_r1_60"] / 1e6)
        cmp(sc + ".pilot.fwd_r2_60", e["pilot"]["forward_npv_after_review2_to_60_mln_rub"], rp["fwd_r2_60"] / 1e6)
        pw = M.power(book_inputs[sc])
        for k, v in pw.items():
            cmp(sc + ".power." + k, data["power"][sc][k], v)
    # Гейт 1: NPV вперёд и пороги — отдельным решением модели.
    g = M.gate(vb, act_low=vp["active_share"])
    gj = data["gate"]
    for kind, key in (("u", "u"), ("active_share", "active_share"), ("act_share_test", "active_users_share_of_test_group")):
        cmp("gate.dec." + key, gj["thresholds"]["decision"][key], g[kind + "_dec"])
        cmp("gate.60." + key, gj["thresholds"]["five_years"][key], g[kind + "_60"])
    cmp("gate.low", gj["forward_npv_decision_low_activity_mln_rub"], g["fwd_dec_active_low"] / 1e6)
    go = M.gate(vo, act_low=vp["active_share"])
    cmp("gate.option.full", gj["option_break_even_probability_full_world"], -g["pv_to_gate"] / go["fwd_dec"])
    gopt = M.gate_option(vb, vo)
    cmp("gate.option.full2", gj["option_break_even_probability_full_world"], gopt["p_full"])
    cmp("gate.option.visible", gj["option_break_even_probability_gate_visible"], gopt["p_visible"])
    cmp("gate.option.fwd_visible", gj["forward_npv_decision_gate_visible_mln_rub"], gopt["fwd_dec_visible"] / 1e6)
    cmp("gate.price", gj["pilot_price_mln_rub"], res["base"]["pilot"]["loss_stop_gate"] / 1e6)
    # Мир слабых эффектов: подключение и активность — база, эффекты — пессимистичные (полный пересчёт).
    we = M.weak_effects(vb, vp)
    fw = data["sensitivity"]["full_recalc"]["weak_effects"]
    cmp("weak.npv", fw["npv_3y_mln_rub"], we["npv"] / 1e6)
    cmp("weak.npv5", fw["npv_5y_mln_rub"], we["npv_5y"] / 1e6)
    cmp("weak.fwd", fw["forward_npv_decision_mln_rub"], we["fwd_dec"] / 1e6)
    cmp("weak.cum1", fw["cum_pre_tax_review1_mln_rub"], we["cum_review1"] / 1e6)
    cmp("weak.cum2", fw["cum_pre_tax_review2_mln_rub"], we["cum_review2"] / 1e6)
    cmp("weak.loss1", gj["weak_effects_loss_to_review1_mln_rub"], -we["cum_review1"] / 1e6)
    cmp("weak.loss2", gj["weak_effects_loss_to_review2_mln_rub"], -we["cum_review2"] / 1e6)
    # Пересмотры раскатки в мире слабых эффектов: NPV вперёд после пересмотров, наибольший убыток, контроль 20 %.
    rw = data["reviews"]["weak_effects"]
    for key, mk in (("forward_npv_after_review1_to_60_mln_rub", "fwd_r1_60"),
                    ("forward_npv_after_review1_to_dec_mln_rub", "fwd_r1_dec"),
                    ("forward_npv_after_review2_to_60_mln_rub", "fwd_r2_60"),
                    ("forward_npv_after_review2_to_dec_mln_rub", "fwd_r2_dec"),
                    ("max_loss_pre_tax_mln_rub", "peak_loss"), ("cum_60_pre_tax_mln_rub", "cum_60"),
                    ("npv_3y_mln_rub", "npv"), ("npv_5y_mln_rub", "npv_5y")):
        cmp("reviews.weak." + key, rw[key], we[mk] / 1e6)
    cmp("reviews.weak.stop1", rw["stop_at_review1_saves_to_60_mln_rub"], -we["fwd_r1_60"] / 1e6)
    cmp("reviews.weak.max_month", rw["max_loss_month"], we["peak_month"])
    cmp("reviews.weak.pos_from", rw["profit_positive_from_month"], we["profit_positive_from_month"])
    cmp("reviews.weak.h20.npv5", rw["holdout20"]["npv_5y_mln_rub"], we["holdout20"]["npv_5y"] / 1e6)
    cmp("reviews.weak.h20.loss2", rw["holdout20"]["loss_to_review2_mln_rub"], -we["holdout20"]["cum_review2"] / 1e6)
    cmp("reviews.weak.h20.max", rw["holdout20"]["max_loss_pre_tax_mln_rub"], we["holdout20"]["peak_loss"] / 1e6)
    # Независимо от weak_effects: тот же мир полным пересчётом, наибольший убыток — по накопленной прибыли до налога.
    vw = M.with_(vb, **{k: vp[k] for k in M.WEAK_EFFECTS})
    sw = M.summarize(vw)["s"]
    cum_w, run_w = [], 0.0
    for x in sw["profit"]:
        run_w += x
        cum_w.append(run_w)
    cmp("reviews.weak.max_full", rw["max_loss_pre_tax_mln_rub"], -min(cum_w) / 1e6)
    cmp("reviews.weak.max_month_full", rw["max_loss_month"], cum_w.index(min(cum_w)) + 1)
    # Второй пересмотр: наборы драйверов — полный пересчёт и линейное разложение NPV вперёд по драйверам.
    rr = M.review_rule(vb, vp, vo)
    r2 = data["reviews"]["review2"]
    sets_m = {x["key"]: x for x in rr["sets"]}
    by2 = res["base"]["pilot"]["fwd_r2_by"]
    for x in r2["sets"]:
        if x["key"] == "weak_effects":
            cmp("reviews.r2.weak", x["forward_npv_to_60_mln_rub"], we["fwd_r2_60"] / 1e6)
            continue
        cmp("reviews.r2.%s.60" % x["key"], x["forward_npv_to_60_mln_rub"], sets_m[x["key"]]["fwd_60"] / 1e6)
        cmp("reviews.r2.%s.dec" % x["key"], x["forward_npv_to_dec_mln_rub"], sets_m[x["key"]]["fwd_dec"] / 1e6)
        cmp("reviews.r2.%s.split" % x["key"], x["forward_npv_to_60_mln_rub"],
            (res["base"]["pilot"]["fwd_r2_60"] - sum(by2[k] for k in x["removed"])) / 1e6)
    for key, kw in (("threshold_dchurn_no_r5_r8", {}), ("threshold_dchurn_no_r5_r8_r11", {"dchurn_scen": 0.0})):
        cmp("reviews.r2." + key, r2[key], rr[key.replace("threshold_dchurn", "dchurn_zero")])
        z = M.summarize(M.with_(vb, dchurn=r2[key], uplift_cal=0.0, uplift_mcc=0.0, loss_red=0.0, **kw))
        cmp("reviews.r2.%s.zero" % key, z["pilot"]["fwd_r2_60"] / 1e6, 0.0)
    ex = r2["not_refuted_example"]
    cmp("reviews.r2.se_base", ex["se_base"], rr["se_base"])
    cmp("reviews.r2.se_measured", ex["se_measured"], rr["se_measured"])
    for row, mrow in zip(ex["rows"], rr["examples"]):
        val, verdict, up, low, _ = M.not_refuted(vb["dchurn"], vp["dchurn"], vo["dchurn"], row["measured"],
                                                 ex["se_measured"], vb["z_lb"])
        cmp("reviews.r2.ex%s.value" % row["k"], row["value"], val)
        cmp("reviews.r2.ex%s.verdict" % row["k"], row["verdict"], verdict)
        cmp("reviews.r2.ex%s.fwd" % row["k"], row["forward_npv_to_60_mln_rub"], mrow["fwd_60"] / 1e6)
        # Правило: опровергнут — 0; подтверждён — измеренное; иначе — между измерением и базой, не меньше нуля.
        lo_v, hi_v = min(row["measured"], vb["dchurn"]), max(row["measured"], vb["dchurn"])
        okr = ((row["upper"] < 0 and row["value"] == 0) or (row["lower"] > 0 and close(row["value"], row["measured"]))
               or (row["upper"] >= 0 >= row["lower"] and max(0.0, lo_v) - 1e-12 <= row["value"] <= hi_v + 1e-12))
        cmp("reviews.r2.ex%s.rule" % row["k"], okr, True)
    # Сценарий выплаты целиком: R10 и удержание от него; NPV при «у всех» и «только в ячейках» — полный пересчёт.
    pdj, pdm = data["payday_scenario"], res["base"]["payday"]
    cmp("payday.share", pdj["ret_pay_share"], res["base"]["d"]["ret_pay_share"])
    for suf, key, nk in (("", "npv_3y_mln_rub", "npv"), ("_5y", "npv_5y_mln_rub", "npv_5y")):
        cmp("payday.r10" + suf, pdj[key]["r10"], res["base"]["npv_by"]["R10" + suf] / 1e6)
        cmp("payday.ret" + suf, pdj[key]["retention"], pdm["ret" + suf] / 1e6)
        cmp("payday.total" + suf, pdj[key]["total"], (res["base"]["npv_by"]["R10" + suf] + pdm["ret" + suf]) / 1e6)
        off = M.summarize(M.with_(vb, pay_force=0.0))[nk] / 1e6
        on_all = M.summarize(M.with_(vb, pay_force=1.0))[nk] / 1e6
        cmp("payday.off" + suf, pdj[key]["npv_payday_off_after_cells"], off)
        cmp("payday.all" + suf, pdj[key]["npv_payday_all_after_cells"], on_all)
        cmp("payday.after" + suf, pdj[key]["after_cells_if_all"], on_all - off)
    cmp("payday.be_analytic", pdj["new_money_break_even_with_retention_to_60"], pdm["be_new_with_retention"])
    # MAU приложения и ставка дисконтирования: полный пересчёт и пороги, которые обнуляют NPV за 5 лет.
    scl = M.scale_checks(vb)
    frj = data["sensitivity"]["full_recalc"]
    for key in ("mau_mid", "mau_lo", "disc_lo", "disc_hi"):
        cmp("scale.%s.npv" % key, frj[key]["npv_3y_mln_rub"], scl[key]["npv"] / 1e6)
        cmp("scale.%s.npv5" % key, frj[key]["npv_5y_mln_rub"], scl[key]["npv_5y"] / 1e6)
        cmp("scale.%s.pb" % key, frj[key]["payback_month"], scl[key]["payback"])
    cmp("scale.mau_zero", frj["mau_npv5_zero_mln"], scl["mau_npv5_zero"])
    cmp("scale.disc_zero", frj["discount_rate_npv5_zero"], scl["disc_npv5_zero"])
    cmp("scale.mau_zero_full", M.summarize(M.with_(vb, mau=scl["mau_npv5_zero"]))["npv_5y"] / 1e6, 0.0)
    cmp("scale.disc_zero_full", M.summarize(M.with_(vb, disc_rate=scl["disc_npv5_zero"]))["npv_5y"] / 1e6, 0.0)
    gl = M.gate(vb, salary_mau_override=lead_salary, leader=True)
    cmp("gate.leader.dec", gj["forward_npv_mln_rub"]["leader"]["decision"], gl["fwd_dec"] / 1e6)
    # Порог на горизонте решения действительно обнуляет NPV вперёд (полный пересчёт).
    zero = M.summarize(M.with_(vb, conn_share=g["conn_share_dec"]))["pilot"]["fwd_dec"]
    cmp("gate.zero_conn", zero / 1e6, 0.0)
    zero = M.summarize(M.with_(vb, active_share=g["active_share_dec"]))["pilot"]["fwd_dec"]
    cmp("gate.zero_act", zero / 1e6, 0.0)
    sens = M.sensitivity(vb, vp, vo)
    for row in sens:
        j = [x for x in data["sensitivity"]["tornado"] if x["parameter"] == row["key"]][0]
        cmp("tornado." + row["key"] + ".pess", j["npv_3y_mln_rub"]["pess"], row["npv_pess"] / 1e6)
        cmp("tornado." + row["key"] + ".opt", j["npv_3y_mln_rub"]["opt"], row["npv_opt"] / 1e6)
    be = M.break_even(vb)
    bj = data["sensitivity"]["break_even"]
    for key, jk in (("conn_share", "connection_share_npv3_zero"), ("conn_share_5y", "connection_share_npv5_zero"),
                    ("rev_mult", "effect_multiplier_npv3_zero"), ("rev_mult_5y", "effect_multiplier_npv5_zero"),
                    ("credit_mult", "credit_conversion_multiplier_npv3_zero"),
                    ("scen_new", "scenario_channel_new_money_share_npv3_zero"),
                    ("scen_conv", "scenario_channel_payday_conversion_npv3_zero"),
                    ("scen_dchurn", "scenario_channel_churn_reduction_pp_npv3_zero"),
                    ("pay_be_new", "payday_new_money_share_break_even"),
                    ("payday_all_be_new", "payday_for_all_new_money_share_with_retention_to_60"),
                    ("active_share", "active_share_npv3_zero"), ("dchurn", "churn_reduction_pp_npv3_zero"),
                    ("be_conn_y3", "connection_share_annual_break_even_2029")):
        cmp("be." + key, bj[jk], be[key])
    # Порог сценария выплаты «у всех» с удержанием: аналитическая формула = полный пересчёт; при пороге вклад = 0.
    cmp("be.payday_all.analytic", be["payday_all_be_new"], res["base"]["payday"]["be_new_with_retention"])
    zpd = (M.summarize(M.with_(vb, pay_new=be["payday_all_be_new"], pay_force=1.0))["npv_5y"]
           - M.summarize(M.with_(vb, pay_new=be["payday_all_be_new"], pay_force=0.0))["npv_5y"])
    cmp("be.payday_all.zero", zpd / 1e6, 0.0)
    for key, mk in B.STRESS_MODEL.items():
        cmp("stress." + key, data["sensitivity"]["stress_npv_mln_rub"][key]["npv_3y"], be[mk] / 1e6)
        cmp("stress5." + key, data["sensitivity"]["stress_npv_mln_rub"][key]["npv_5y"], be[mk + "_5y"] / 1e6)
    for key, gk in (("npv", "grid_npv_3y_mln_rub"), ("npv_5y", "grid_npv_5y_mln_rub")):
        gr = M.grid(vb, key)
        for i in range(len(M.GRID_CONN)):
            for k in range(len(M.GRID_MULT)):
                cmp("%s.%d.%d" % (gk, i, k), data["sensitivity"][gk]["values"][i][k], gr[i][k] / 1e6)
    gs = M.grid_scen(vb)
    for i in range(len(M.GRID_NEW)):
        for k in range(len(M.GRID_PCONV)):
            cmp("grid_scen.%d.%d" % (i, k), data["sensitivity"]["grid_scenario_channel_npv_3y_mln_rub"]["values"][i][k],
                gs[i][k] / 1e6)
    lead = M.leader(vb)
    L = data["leader_scale"]
    cmp("leader.npv", L["npv_3y_mln_rub"], lead["npv"] / 1e6)
    cmp("leader.npv5", L["npv_5y_mln_rub"], lead["npv_5y"] / 1e6)
    cmp("leader.payback", L["payback_month"], lead["payback"])
    cmp("leader.margin", L["cost_margin_3y"], lead["cost_margin"])
    cmp("leader.scen", L["scenario_channel_npv_3y_mln_rub"], lead["scen_npv"] / 1e6)
    # Запас по затратам действительно обнуляет NPV лидера: затраты × (1 + запас).
    d_l, s_l = M.run(vb, salary_mau_override=lead_salary, leader=True)
    npv_c = d_l["at"] * sum((rv - cv * (1 + lead["cost_margin"])) * df for rv, cv, df in
                            zip(s_l["Rtot"][:M.H], s_l["Ctot"][:M.H], s_l["df"][:M.H]))
    cmp("leader.margin_zero", npv_c / 1e6, 0.0)
    casc = M.cascade(vb)
    for i, row in enumerate(casc):
        j = data["before_after"]["steps"][i]
        cmp("casc.%s.key" % row["key"], j["key"], row["key"])
        cmp("casc.%s.npv" % row["key"], j["npv_3y_mln_rub"], row["npv"] / 1e6)
        cmp("casc.%s.npv5" % row["key"], j["npv_5y_mln_rub"], row["npv_5y"] / 1e6)
        cmp("casc.%s.pb" % row["key"], j["payback_month"], row["payback"])
        cmp("casc.%s.gate" % row["key"], j["loss_if_stopped_at_gate_mln_rub"], row["loss_stop_gate"] / 1e6)
    hist = M.history(vb, vp, vo)
    o = data["before_after"]["other"]
    cmp("other.pess_gate.without", o["pess_gate"]["without"], hist["pess"]["loss_stop_gate_no_shift"] / 1e6)
    cmp("other.leader.without", o["leader_npv"]["without"], hist["leader"]["npv_no_cost_scaling"] / 1e6)
    cmp("other.cell.v24", o["cell_shows"]["v24"], hist["cell"]["shows_3m"])
    lev = M.levers(vb, vp, vo)
    for i, x in enumerate(data["levers"]):
        cmp("lever.%s.npv" % x["key"], x["npv_3y_mln_rub"], lev[x["key"]]["npv"] / 1e6)
        cmp("lever.%s.npv5" % x["key"], x["npv_5y_mln_rub"], lev[x["key"]]["npv_5y"] / 1e6)
        cmp("lever.%s.pb" % x["key"], x["payback_month"], lev[x["key"]]["payback"])
        cmp("lever.%s.gate2" % x["key"], x["credit_for_all_month"], lev[x["key"]]["m_monet"])
    rep.check("JSON = пересчёт модели (сценарии, гейты, мощность, торнадо полным пересчётом, безубыточность, "
              "стресс, сетки, банк-лидер, «было → стало», рычаги, пересмотры раскатки, сценарий выплаты целиком)",
              not bad,
              "%d сравнений" % ncmp[0] if not bad else repr(bad[:5]))

    # 4. Регрессия.
    reg = []
    v1 = casc[0]
    for k, ref in REF_V1.items():
        got = v1[k] / (1e6 if k in ("npv", "npv_5y", "loss_stop_gate") else 1)
        dec = len(repr(ref).split(".")[1]) if "." in repr(ref) else 0
        if abs(got - ref) > 0.5 * 10 ** (-dec) + 1e-12:
            reg.append(("v1", k, got, ref))
    rep.check("версия 22.11.2026 воспроизводится: NPV, ROI, окупаемость, NPV за 5 лет, гейт, прибыль на активного",
              not reg, repr(reg) if reg else "NPV за 3 года %.4f млн ₽" % (v1["npv"] / 1e6))
    reg = []
    for sc, ref in REF_V24.items():
        r = M.summarize(M.v24_inputs(book_inputs[sc], sc))
        for k in ("npv", "npv_5y"):
            if not close(r[k] / 1e6, ref[k], 1e-9, 1e-7):
                reg.append((sc, k, r[k] / 1e6, ref[k]))
        if r["payback"] != ref["payback"]:
            reg.append((sc, "payback", r["payback"], ref["payback"]))
    rl = M.summarize(M.v24_inputs(vb, "base"), salary_mau_override=lead_salary)
    if not close(rl["npv"] / 1e6, REF_V24_LEADER, 1e-9, 1e-7):
        reg.append(("leader", "npv", rl["npv"] / 1e6, REF_V24_LEADER))
    rep.check("версия 24.11.2026 воспроизводится: NPV за 3 и 5 лет и окупаемость трёх сценариев, банк-лидер", not reg,
              repr(reg) if reg else "база %.4f млн ₽" % REF_V24["base"]["npv"])
    last = casc[-1]
    rb = res["base"]
    rep.check("последний шаг «было → стало» = текущая модель",
              close(last["npv"], rb["npv"]) and close(last["npv_5y"], rb["npv_5y"]) and last["payback"] == rb["payback"])
    gate2 = [(sc, book_inputs[sc]["m_monet"], res[sc]["pilot"]["m_monet_calc"]) for sc in P.SCEN]
    rep.check("гейт 2 во входах (С10) = расчёт по объёму когорты, все сценарии",
              all(a == b_ for _, a, b_ in gate2), repr(gate2))
    gate2p = [(sc, k, book_inputs[sc][k], M.gate2_months(book_inputs[sc])[k]) for sc in P.SCEN for k in M.GATE2_KEYS]
    rep.check("гейт 2 по каждому продукту: С10, С18, С20 во входах = расчёт по когортам «мостика», рассрочки и карт",
              all(a == b_ for _, _, a, b_ in gate2p), repr([x for x in gate2p if x[2] != x[3]]))

    # 4а. Сценарий «С нуля» и ценность сделанной работы.
    reg = []
    for sc, ref in REF_V28.items():
        z = M.summarize(M.scratch_inputs(book_inputs[sc]))
        for k in ("npv", "npv_5y"):
            if not close(z[k] / 1e6, ref[k], 1e-9, 1e-7):
                reg.append((sc, k, z[k] / 1e6, ref[k]))
        if z["payback"] != ref["payback"]:
            reg.append((sc, "payback", z["payback"], ref["payback"]))
        if not close(z["pilot"]["loss_stop_gate"] / 1e6, ref["loss_stop_gate"], 1e-9, 1e-7):
            reg.append((sc, "loss_stop_gate", z["pilot"]["loss_stop_gate"] / 1e6, ref["loss_stop_gate"]))
    rep.check("сценарий «С нуля» = прежняя версия модели (28.11.2026): NPV за 3 и 5 лет, окупаемость, цена пилота — "
              "три сценария", not reg, repr(reg) if reg else "база %.4f млн ₽" % REF_V28["base"]["npv"])
    g0 = []
    for sc in P.SCEN:
        zi = M.scratch_inputs(book_inputs[sc])
        calc = M.gate2_months(zi)
        dd = M.derive(book_inputs[sc])
        for k in M.GATE2_KEYS:
            if calc[k] != zi[k] or calc[k] != dd[k + "_0"]:
                g0.append((sc, k, calc[k], zi[k], dd[k + "_0"]))
    rep.check("«С нуля»: месяцы гейта 2 (С31–С33) = расчёт по когортам при сдвинутом расписании", not g0, repr(g0))
    zd, zs = M.run(M.scratch_inputs(vb))
    bad = []
    n_cells = 0
    sheet = B.CALC["scratch"]
    for key, code, name, unit, kind in B.CALC_ROWS:
        if kind == "head":
            continue
        for t in range(1, M.N + 1):
            v = values.get((sheet, 7 + t, B.CROW[key]))
            n_cells += 1
            if not close(v, zs[key][t - 1]):
                bad.append((sheet, key, t, v, zs[key][t - 1]))
    rep.check("лист «Расчёт — с нуля» = код модели (сценарий «С нуля», ячейка в ячейку)", not bad,
              "%d ячеек" % n_cells if not bad else repr(bad[:5]))
    bad = []
    for sc in P.SCEN:
        wv = M.work_value(book_inputs[sc])
        e = data["work_value"]["by_scenario"][sc]
        for side, x in (("mvp_v3", wv["now"]), ("from_scratch", wv["zero"])):
            j = e[side]
            for jk, mk, sc_ in (("npv_3y_mln_rub", "npv", 1e6), ("npv_5y_mln_rub", "npv_5y", 1e6),
                                ("pilot_price_mln_rub", "loss_stop_gate", 1e6), ("cost_mvp_phase_mln_rub", "cost_mvp", 1e6),
                                ("team_fte_months_mvp", "team_fte_months", 1), ("bank_it_fte_months_mvp",
                                                                                  "bank_it_fte_months", 1)):
                if not close(j[jk], x[mk] / sc_):
                    bad.append((sc, side, jk, j[jk], x[mk] / sc_))
            for jk, mk in (("payback_month", "payback"), ("discounted_payback_month", "disc_payback"),
                           ("start_month", "m_pilot"), ("gate_month", "gate_month"), ("scale_start_month", "m_scale")):
                if j[jk] != x[mk]:
                    bad.append((sc, side, jk, j[jk], x[mk]))
    wb_ = data["work_value"]["base"]
    if not (close(wb_["mvp_v3"]["npv_3y_mln_rub"], data["scenarios"]["base"]["npv_3y_mln_rub"])
            and wb_["mvp_v3"]["payback_month"] == data["scenarios"]["base"]["payback_month"]):
        bad.append(("base", "mvp_v3 = базовый сценарий"))
    pt = data["work_value"]["packages_total"]
    vb_ = book_inputs["base"]
    db_ = M.derive(vb_)
    exp = {"team_fte_months_mvp_v3": vb_["fte_mvp"] * vb_["mvp_months"],
           "bank_it_fte_months_mvp_v3": (db_["it_mvp_v3"] + db_["it_scen_v3"]) * vb_["mvp_months"],
           "team_fte_months_from_scratch": vb_["fte_build"] * vb_["mvp_months_scratch"],
           "bank_it_fte_months_from_scratch": (vb_["it_mvp"] + vb_["it_scen"]) * vb_["mvp_months_scratch"]}
    for k, v in exp.items():
        if not close(pt[k], v):
            bad.append(("packages", k, pt[k], v))
    if not (close(pt["team_fte_months_mvp_v3"], wb_["mvp_v3"]["team_fte_months_mvp"])
            and close(pt["team_fte_months_from_scratch"], wb_["from_scratch"]["team_fte_months_mvp"])):
        bad.append(("packages", "FTE-месяцы команды = помесячный расчёт"))
    rep.check("ценность сделанной работы: JSON = полный пересчёт (три сценария); пакеты работ = З29 × С24 и З8 × С25",
              not bad, repr(bad[:5]))
    # С1 = С24 + С37 + 1 и С3 = С2 + С38: формулы книги и расчёт модели, три сценария; ИТ банка в фазе MVP
    # при старте с MVP v3 — тот же объём работ, что «С нуля» (З30 × С24 = З11 × С25).
    bad = []
    for sc in P.SCEN:
        row_ = {}
        wsa = wb[B.SH_ASSUME]
        for row in range(5, wsa.max_row + 1):
            k_ = wsa.cell(row=row, column=11).value
            if k_ in ("m_pilot", "m_scale", "it_mvp_v3", "it_scen_v3"):
                row_[k_] = values.get((B.SH_ASSUME, 4 + P.SCEN.index(sc), row))
        bi = book_inputs[sc]
        if not (row_.get("m_pilot") == bi["mvp_months"] + bi["access_delay"] + 1 == bi["m_pilot"]):
            bad.append((sc, "С1", row_.get("m_pilot"), bi["m_pilot"]))
        if not (row_.get("m_scale") == bi["m_pilot"] + 3 + bi["scale_lag"] == bi["m_scale"]):
            bad.append((sc, "С3", row_.get("m_scale"), bi["m_scale"]))
        if not close(row_.get("it_mvp_v3", 0) * bi["mvp_months"], bi["it_mvp"] * bi["mvp_months_scratch"]):
            bad.append((sc, "З30", row_.get("it_mvp_v3")))
        if not close(row_.get("it_scen_v3", 0) * bi["mvp_months"], bi["it_scen"] * bi["mvp_months_scratch"]):
            bad.append((sc, "З31", row_.get("it_scen_v3")))
    rep.check("С1 = С24 + С37 + 1 и С3 = С2 + С38 (книга = модель); ИТ банка в фазе MVP — тот же объём, что «С нуля»",
              not bad, repr(bad))
    # Пессимистичный сценарий: MVP v3 срок не сокращает (С26 = 0), «С нуля» — то же расписание.
    zp = M.scratch_inputs(book_inputs["pess"])
    rep.check("пессимистичный сценарий: С24 = С25, расписание «С нуля» = MVP v3 (выигрыш только в составе команды)",
              zp["m_pilot"] == book_inputs["pess"]["m_pilot"] and zp["m_scale"] == book_inputs["pess"]["m_scale"],
              "пилот — месяц %d, раскатка — %d" % (book_inputs["pess"]["m_pilot"], book_inputs["pess"]["m_scale"]))
    # Нижняя граница ценности: фаза MVP не сократилась — полный пересчёт = JSON.
    sl = M.summarize(M.slow_inputs(book_inputs["base"]))
    js = data["work_value"]["if_phase_not_shortened"]["mvp_v3"]
    ok_ = (close(js["npv_3y_mln_rub"], sl["npv"] / 1e6) and close(js["npv_5y_mln_rub"], sl["npv_5y"] / 1e6)
           and close(js["pilot_price_mln_rub"], sl["pilot"]["loss_stop_gate"] / 1e6) and js["payback_month"] == sl["payback"])
    rep.check("«Если фаза MVP не сократится»: JSON = полный пересчёт модели", ok_,
              "NPV за 3 года %.2f млн ₽, цена пилота %.2f млн ₽" % (sl["npv"] / 1e6, sl["pilot"]["loss_stop_gate"] / 1e6))
    tl = data["metrics_handoff"]["timeline_base"]
    rp_ = res["base"]["pilot"]
    rep.check("расписание для плана и презентации (metrics_handoff.timeline_base) = базовый сценарий модели",
              tl["start_month"] == rp_["m_pilot"] and tl["gate_month"] == rp_["gate_month"]
              and tl["scale_start_month"] == rp_["m_scale"], repr({k: tl[k] for k in ("start_month", "gate_month",
                                                                                         "scale_start_month")}))
    # Потенциал новых данных: независимый пересчёт листа кодом.
    nd = data["new_data_potential"]
    rb_ = res["base"]
    dB = rb_["d"]
    x = new_data.recompute(
        nd, ue_r6=rb_["ue"]["R6"], act_k=[a / 1000 for a in rb_["act_avg_year"][:3]], tax=dB["tax"],
        disc=dB["disc_rate"], legal=nd["inputs"]["НД25"]["value"], p_big=dB["p_big"], pre_inst=dB["p_pre_inst"],
        c_inst=dB["c_inst"], inst_margin=dB["inst_margin"], cannib=dB["cannib"], credit_share=dB["credit_share"],
        ic_net=dB["ic_net"], inst_amt=dB["inst_amt"], call_cost=dB["call_cost"], ftp_liab=dB["ftp_liab"],
        sav_rate=dB["sav_rate"], imp_share=dB["imp_share"], m_partner=dB["m_partner"],
        base_profit_3y=rb_["profit_3y"] / 1e6, base_npv_3y=rb_["npv"] / 1e6)
    chk = [("margin", nd["unit_rub_per_covered_client_year"]["margin"], x["margin"]),
           ("profit_3y", nd["profit_before_tax_uplift_mln_rub"]["total_3y"], x["profit_3y"]),
           ("npv_3y", nd["npv_3y_uplift_mln_rub"], x["npv_3y"]),
           ("share_2028", nd["inputs"]["НД28"]["value"], x["share_2028"]),
           ("with_profit", nd["with_uplift_profit_before_tax_3y_mln_rub"], x["with_uplift_profit"]),
           ("with_npv", nd["with_uplift_npv_3y_mln_rub"], x["with_uplift_npv"]),
           ("legal", nd["inputs"]["НД25"]["value"], dB["legal_scen"]),
           ("month", nd["partner_offers_month"], dB["m_partner"])]
    badn = [c for c in chk if not close(c[1], c[2])]
    rep.check("потенциал новых данных: лист книги = независимый пересчёт кодом (маржа, надбавка к прибыли и NPV)",
              not badn, repr(badn))

    # 5. Сводные листы = JSON; записанные значения = вычисленные.
    bad = []
    n = 0
    for path, item in data["xlsx_refs"].items():
        sheet, addr = item["cell"].rsplit("!", 1)
        sheet = sheet[1:-1].replace("''", "'")
        m = re.fullmatch(r"([A-Z]+)(\d+)", addr)
        v = values.get((sheet, column_index_from_string(m.group(1)), int(m.group(2))))
        if v is None:
            v = wb[sheet][addr].value
        if v in TEXT_NONE:
            v = None
        j = item["value"]
        n += 1
        if not close(v, j):
            bad.append((path, item["cell"], v, j))
    rep.check("сводные листы книги = JSON (формулы книги, в том числе торнадо, пороги гейта и мощность)", not bad,
              "%d ячеек" % n if not bad else repr(bad[:5]))
    wbv = load_workbook(B.XLSX, data_only=True)
    bad = []
    for (sheet, col, row), v in values.items():
        cached = wbv[sheet].cell(row=row, column=col).value
        if isinstance(v, bool):
            ok = cached == v
        elif isinstance(v, (int, float)):
            ok = isinstance(cached, (int, float)) and close(cached, v, 1e-12, 1e-9)
        else:
            ok = cached == v
        if not ok:
            bad.append((sheet, col, row, cached, v))
    rep.check("значения в книге для программ без пересчёта = вычисленные", not bad,
              "%d ячеек" % len(values) if not bad else repr(bad[:5]))
    checks = [v for (sh, col, row), v in values.items() if isinstance(v, str) and v in ("совпадает", "расхождение",
                                                                                        "не совпадает")]
    rep.check("строки-проверки книги («совпадает»)", checks and all(v == "совпадает" for v in checks),
              "%d строк" % len(checks))

    # 6. Тексты.
    with open(B.MD_PATH, encoding="utf-8") as f:
        md = f.read()
    with open(B.BRIEF_PATH, encoding="utf-8") as f:
        brief = f.read()
    rep.check("finmodel.md построен из finmodel-data.json без расхождений", md == report_md.render(data))
    rep.check("finmodel-brief.md построен из finmodel-data.json без расхождений", brief == report_md.render_brief(data))
    texts = {"finmodel.md": md, "finmodel-brief.md": brief, "finmodel-data.json": json.dumps(data, ensure_ascii=False)}
    strings = []
    for wsx in wb.worksheets:
        for row in wsx.iter_rows():
            for c in row:
                if isinstance(c.value, str) and not c.value.startswith("="):
                    strings.append(c.value)
    texts["finmodel.xlsx"] = "\n".join(strings) + "\n" + "\n".join(wb.sheetnames)
    # Заглушки и локальные пути — не для внешнего читателя.
    forbidden = [r"\bTBD\b", r"\bTODO\b", r"заглушк", r"заполняется", r"\[даты\]", r"[A-Za-z]:\\", r"/Users/",
                 r"tools/finmodel"]
    found = []
    for name, text in texts.items():
        for pat in forbidden:
            if re.search(pat, text, re.I):
                found.append((name, pat))
    rep.check("нет заглушек и локальных путей (md, brief, json, xlsx)", not found,
              repr(found) if found else "")
    # Служебные обозначения и прежние имена блоков — не для внешнего читателя.
    internal = [r"\b[FEJ]-\d", r"\bИ-\d", r"финансов\w* проверк", r"\bЗамечани", r"metrics_handoff",
                r"\bправк[аиу]\b"]
    found = []
    for name, text in texts.items():
        for pat in internal:
            if name == "finmodel-data.json" and "handoff" in pat:
                continue  # прежнее имя блока оставлено ключом-синонимом для ссылок паспорта метрик
            if re.search(pat, text, re.I):
                found.append((name, pat, re.search(pat, text, re.I).group(0)))
    rep.check("нет служебных обозначений и прежних имён блоков (md, brief, json, xlsx)", not found,
              repr(found[:5]) if found else "")
    rep.check("metrics_inputs и прежнее имя блока совпадают",
              data.get("metrics_inputs") is not None and data.get("metrics_inputs") == data.get("metrics_handoff"))
    typo_bad = []
    for name in ("finmodel.md", "finmodel-brief.md"):
        t = texts[name]
        typo_bad += [(name, x) for x in re.findall(r".{0,20}\d(?: | )(?:%|₽).{0,5}", t)]
        typo_bad += [(name, x) for x in re.findall(r".{0,20}(?:млн|тыс\.|млрд|трлн) ₽", t)]
        typo_bad += [(name, x) for x in re.findall(r".{0,20}\d(?:%|₽)", t)]
    for name in ("finmodel.md", "finmodel-brief.md"):
        t = texts[name]
        typo_bad += [(name, "U+00A0") for _ in re.findall("\u00a0", t)][:1]
        typo_bad += [(name, x) for x in re.findall(r".{0,20}№ \d", t)]
    rep.check("типографика md: неразрывный пробел (&nbsp;) перед ₽ и %, после №; без символа U+00A0", not typo_bad,
              repr(typo_bad[:5]) if typo_bad else "")
    props = wb.properties
    rep.check("свойства книги: автор и название — команда проекта",
              props.creator == "Команда Kaizen" and props.title == "Финансовая модель Финкалендаря",
              "%s / %s" % (props.creator, props.title))
    links = re.findall(r"\]\(([^)]+)\)", md + brief)
    rep.check("ссылки в md — только на страницы в интернете", all(x.startswith("https://") for x in links),
              "%d ссылок" % len(links))
    brands = re.findall(r"(?<![/\w.-])(?:Сбер\w*|ВТБ|Т-Банк\w*|Альфа-Банк\w*|Газпромбанк\w*|ОТП\w*|Тинькофф\w*)",
                        re.sub(r"\(https://[^)]+\)", "", md + brief))
    rep.check("нет названий банков в тексте (только внутри адресов источников)", not brands, repr(brands[:5]))

    # 7. Инварианты продукта.
    rep.check("скоринг по данным выписок в модели не учитывается (В5 = 0 во всех сценариях)",
              all(book_inputs[sc]["scoring"] == 0 for sc in P.SCEN))
    ok = True
    for sc in P.SCEN:
        d, s = res[sc]["d"], res[sc]["s"]
        mm = int(d["m_monet"])
        for t in range(1, min(mm, M.N + 1)):
            i = t - 1
            lim = d["pilot_active"] + d["credit_share"] * s["act"][i] + 1e-6
            ok &= s["act_credit"][i] <= lim and close(s["act_credit"][i], s["cred_pre"][i])
    rep.check("до гейта 2 кредитные предложения — только тестовая группа пилота и кредитная доля раскатки", ok)
    ok = True
    for sc in P.SCEN:
        d, s = res[sc]["d"], res[sc]["s"]
        mc = int(d["m_monet_card"])
        for i in range(M.N):
            a, a_s = s["act"][i], s["act_scen"][i]
            ok &= close(s["act_scen_credit_inst"][i] * a, s["act_credit_inst"][i] * a_s)
            card_base = s["cred_pre"][i] if i + 1 < mc else a
            ok &= close(s["act_scen_credit_card"][i] * a, card_base * a_s)
    rep.check("кредитные варианты расчёта покупки — та же доля, что у кредитных предложений календаря, "
              "до гейта 2 своего продукта", ok)
    ok = True
    for sc in P.SCEN:
        d, s = res[sc]["d"], res[sc]["s"]
        mi = int(d["m_monet_inst"])
        for t in range(1, min(mi, M.N + 1)):
            i = t - 1
            lim = d["pilot_active"] + d["credit_share"] * s["act"][i] + 1e-6
            ok &= s["act_credit_inst"][i] <= lim and close(s["act_credit_inst"][i], s["cred_pre"][i])
    rep.check("до гейта 2 рассрочки (С18) рассрочку видят только тестовая группа пилота и кредитная доля раскатки", ok)
    ok = True
    for sc in P.SCEN:
        d, s = res[sc]["d"], res[sc]["s"]
        ms, ce = int(d["m_scale"]), int(d["m_scale"] + d["scen_cell_months"])
        on = 1.0 if book_inputs[sc]["pay_new"] >= d["pay_be_new"] else 0.0
        ok &= d["pay_on"] == on
        for t in range(ms, M.N + 1):
            i = t - 1
            if t < ce:
                ok &= close(s["act_scen"][i], s["act"][i] * d["scen_share_roll"]) and close(s["act_pay"][i],
                                                                                               s["act_scen"][i])
            else:
                ok &= close(s["act_scen"][i], s["act"][i]) and close(s["act_pay"][i], s["act"][i] * on)
    rep.check("сценарии на раскатке — ячейка «вкл» (Д37) на Д38 месяцев, затем у всех; сценарий выплаты после "
              "ячеек — только при Д12 ≥ Д14 (Д39)", ok)
    rep.check("интерчейндж до начала раскатки не учитывается",
              all(max(res[sc]["s"]["R5"][:int(res[sc]["d"]["m_scale"]) - 1]) == 0 for sc in P.SCEN))
    rep.check("гейт 1 раньше раскатки, раскатка не раньше гейта 1 + 1 месяц",
              all(res[sc]["d"]["gate_month"] < res[sc]["d"]["m_scale"] for sc in P.SCEN))
    ok = True
    for sc in P.SCEN:
        d, s = res[sc]["d"], res[sc]["s"]
        ms, hm = int(d["m_scale"]), int(d["holdout_months"])
        for t in range(ms, min(ms + hm, M.N + 1)):
            ok &= s["access"][t - 1] <= 1 - d["holdout"] + 1e-12
    rep.check("постоянная контрольная группа: первые С12 месяцев раскатки календарь видят не больше 1 − С11", ok)
    i4 = True
    for sc in P.SCEN:
        v = book_inputs[sc]
        _, lo = M.run(M.with_(v, imp_share=0.0))
        _, hi = M.run(M.with_(v, imp_share=max(book_inputs["opt"]["imp_share"], 0.5)))
        for k in ("R1", "R2", "R6", "R10", "R11", "R12", "R13", "R14"):
            i4 &= all(close(a, b_) for a, b_ in zip(lo[k], hi[k]))
    rep.check("импорт выписок не меняет кредитные, сценарные и партнёрские драйверы (R1, R2, R6, R10–R14): выписка "
              "может только уменьшить или убрать кредитное предложение, предложения партнёров от неё не зависят",
              i4)
    # Удержание от сценариев: остальные сценарии + сценарий выплаты в ячейках + после ячеек × Д39;
    # после ячеек приток в «ячейковую» часть прекращается, «послеячеечная» до конца ячеек равна нулю.
    ok = True
    for sc in P.SCEN:
        d, s = res[sc]["d"], res[sc]["s"]
        ce = int(d["m_scale"] + d["scen_cell_months"])
        for t in range(1, M.N + 1):
            i = t - 1
            ok &= close(s["ret_scen"][i], s["ret_scen_other"][i] + s["ret_pay_cells"][i]
                        + d["pay_on"] * s["ret_pay_after"][i])
            if t < ce:
                ok &= s["ret_pay_after"][i] == 0
            elif i > 0:
                ok &= close(s["ret_pay_cells"][i], s["ret_pay_cells"][i - 1] * (1 - d["churn_m"]))
        sp = d["ret_pay_share"]
        ok &= close(sp, book_inputs[sc]["payouts_pm"] * book_inputs[sc]["pay_cover"]
                    / (book_inputs[sc]["payouts_pm"] * book_inputs[sc]["pay_cover"] + book_inputs[sc]["p_purch"] / 12))
    rep.check("удержание от сценариев (R11): доля Д40 — от сценария выплаты; после ячеек она сохраняется, только если "
              "сценарий выплаты получают все (Д39)", ok)
    rep.check("сценарии до пилота не работают, в пилоте — только ячейка «вкл»",
              all(max(res[sc]["s"]["act_scen"][:int(res[sc]["d"]["m_pilot"]) - 1]) == 0
                  and all(res[sc]["s"]["act_scen"][t - 1] <= res[sc]["s"]["act"][t - 1] * res[sc]["d"]["scen_share"] + 1e-9
                          for t in range(int(res[sc]["d"]["m_pilot"]), int(res[sc]["d"]["m_scale"])))
                  for sc in P.SCEN))
    rep.check("скоринг по признакам календаря в базе не учитывается (Д34 = 0, R14 = 0)",
              book_inputs["base"]["scoring_red"] == 0 and max(abs(x) for x in res["base"]["s"]["R14"]) == 0)
    rep.check("проценты по картам, не погашенным по плану, — не доход (Д36 = 0 во всех сценариях)",
              all(book_inputs[sc]["card_int_share"] == 0 for sc in P.SCEN))
    rep.check("одна ставка накопительного счёта для целей и сценария выплаты (Ф5 = Д11)",
              all(close(res[sc]["d"]["dep_rate"], book_inputs[sc]["sav_rate"]) for sc in P.SCEN))
    statuses = {p["status"] for p in P.P}
    rep.check("у каждого допущения статус из списка, у источников — ссылка и дата проверки",
              statuses <= set(P.STATUSES) and all(p["url"] and P.checked(p["src"]) for p in P.P
                                                  if p["status"].startswith("источник")),
              ", ".join(sorted(statuses)))
    rep.check("у гипотез пилота и раскатки — способ проверки", all(
        p["check"] for p in P.P if p["status"] in ("гипотеза пилота", "гипотеза раскатки")))
    rep.check("расчётные величины — формулы, входные — числа",
              all(bool(p["excel"]) == (p["values"] is None) for p in P.P)
              and all(p["excel"] for p in P.P if p["status"] == "расчёт"))
    rep.show()
    return rep.ok


if __name__ == "__main__":
    sys.exit(0 if main() else 1)
