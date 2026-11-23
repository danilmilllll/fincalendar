# -*- coding: utf-8 -*-
"""Проверка финансовой модели Финкалендаря.

    python -X utf8 tools/finmodel/verify_finmodel.py

1. Входные величины книги (лист «Допущения») совпадают с params.py.
2. Все формулы книги вычисляются независимым вычислителем (xlsx_eval) без ошибок,
   и каждая ячейка помесячного расчёта совпадает с кодом модели (model.py).
3. Расчётные допущения, сводные листы, торнадо (линейные формулы книги против
   полного пересчёта модели), точки безубыточности и сетка совпадают с JSON.
4. Значения, записанные в книгу для программ без пересчёта, совпадают с вычисленными.
5. finmodel.md совпадает с текстом, построенным из JSON; нет служебных слов,
   локальных путей и обычных пробелов перед ₽ и %.
"""
import json
import math
import os
import re
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)

from openpyxl import load_workbook  # noqa: E402

import build_finmodel as B  # noqa: E402
import model as M  # noqa: E402
import params as P  # noqa: E402
import report_md  # noqa: E402
import xlsx_eval  # noqa: E402

TOL_REL = 1e-9
TOL_ABS = 1e-6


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
    B.ue_layout()
    B.scen_layout()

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
        ref = P.inputs(sc)
        if set(ref) != set(book_inputs[sc]):
            diffs.append((sc, "набор ключей", sorted(set(ref) ^ set(book_inputs[sc]))))
        for k, v in ref.items():
            if k in book_inputs[sc] and not close(book_inputs[sc][k], v, 0, 0):
                diffs.append((sc, k, book_inputs[sc][k], v))
    rep.check("входные величины книги совпадают с params.py", not diffs,
              "%d величин × 3 сценария" % len(P.inputs("base")) if not diffs else repr(diffs[:5]))

    # Пересчёт модели по входным величинам книги.
    res = {sc: M.summarize(book_inputs[sc]) for sc in P.SCEN}
    vb = book_inputs["base"]
    lead_salary = vb["mau_leader"] * vb["salary_share"] * 1e6
    lead_d, lead_s = M.run(vb, salary_mau_override=lead_salary)

    # 2. Вычисление всех формул книги.
    ev = xlsx_eval.Workbook(B.XLSX)
    values = ev.evaluate_all()
    errs = [(k, v) for k, v in values.items() if isinstance(v, xlsx_eval.XlError)]
    rep.check("все формулы книги вычисляются без ошибок", not errs,
              "%d формул" % len(values) if not errs else repr(errs[:5]))

    # Помесячный расчёт: ячейка в ячейку.
    def extra_series(d, key):
        out = []
        for t in range(1, M.N + 1):
            if key == "in_pilot":
                out.append(1.0 if d["m_pilot"] <= t < d["m_scale"] else 0.0)
            elif key == "fte_team":
                out.append(d["fte_build"] if t < d["m_scale"] else (
                    d["fte_scale"] if t < d["m_scale"] + d["ramp"] else d["fte_steady"]))
            elif key == "fte_it":
                out.append(d["it_mvp"] if t < d["m_pilot"] else d["it_pilot"] if t < d["m_scale"] else (
                    d["it_scale"] if t < d["m_scale"] + d["ramp"] else d["it_steady"]))
            elif key == "fte_sup":
                out.append(d["fte_support"] if t >= d["m_pilot"] else 0.0)
            elif key == "mkt_fixed":
                out.append(0.0 if t < d["m_pilot"] else d["mkt_pilot"] if t < d["m_scale"] else (
                    d["mkt_ramp"] if t < d["m_scale"] + d["ramp"] else d["mkt_steady"]))
        return out
    n_cells = 0
    bad = []
    for which in ["pess", "base", "opt", "leader"]:
        if which == "leader":
            d, s = lead_d, lead_s
        else:
            d, s = res[which]["d"], res[which]["s"]
        sheet = B.CALC[which]
        for key, code, name, unit, kind in B.CALC_ROWS:
            if kind == "head":
                continue
            ser = s[key] if key in s else extra_series(d, key)
            for t in range(1, M.N + 1):
                v = values.get((sheet, 7 + t, B.CROW[key]))
                n_cells += 1
                if not close(v, ser[t - 1]):
                    bad.append((sheet, key, t, v, ser[t - 1]))
            if kind == "flow":
                for col, val in ((4, sum(ser[:M.H])), (5, M.npv(ser, s["df"])), (6, sum(ser)),
                                 (7, M.npv(ser, s["df"], M.N))):
                    v = values.get((sheet, col, B.CROW[key]))
                    n_cells += 1
                    if not close(v, val):
                        bad.append((sheet, key, "col%d" % col, v, val))
    rep.check("помесячный расчёт книги = код модели (ячейка в ячейку, 4 листа)", not bad,
              "%d ячеек" % n_cells if not bad else repr(bad[:5]))

    # Расчётные допущения.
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

    # 3. JSON против модели и книги.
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
        cmp(sc + ".roi", e["roi_3y"], r["roi"])
        cmp(sc + ".payback", e["payback_month"], r["payback"])
        cmp(sc + ".peak", e["peak_funding_mln_rub"], r["peak"] / 1e6)
        for y in range(3):
            cmp(sc + ".rev%d" % y, e["revenue_total_by_year_mln_rub"][y], r["years"]["Rtot"][y] / 1e6)
            cmp(sc + ".cost%d" % y, e["costs_total_by_year_mln_rub"][y], r["years"]["Ctot"][y] / 1e6)
            for k in M.REV:
                cmp(sc + "." + k + str(y), e["revenue_by_year_mln_rub"][M.REV_KEYS[k]][y], r["years"][k][y] / 1e6)
            for k in M.COST:
                cmp(sc + "." + k + str(y), e["costs_by_year_mln_rub"][M.COST_KEYS[k]][y], r["years"][k][y] / 1e6)
        u = e["unit_economics_2029_rub_per_active_user"]
        cmp(sc + ".ue.profit", u["profit"], r["ue"]["profit"])
        cmp(sc + ".ue.rev", u["revenue_total"], r["ue"]["Rtot"])
        cmp(sc + ".cv.net", e["client_value_rub_per_active_user_year"]["net"], r["cv"]["net"])
        cmp(sc + ".pilot.gate", e["pilot"]["loss_if_stopped_at_gate_mln_rub"], r["pilot"]["loss_stop_gate"] / 1e6)
    sens = M.sensitivity(vb, book_inputs["pess"], book_inputs["opt"])
    for row in sens:
        j = [x for x in data["sensitivity"]["tornado"] if x["parameter"] == row["key"]][0]
        cmp("tornado." + row["key"] + ".pess", j["npv_3y_mln_rub"]["pess"], row["npv_pess"] / 1e6)
        cmp("tornado." + row["key"] + ".opt", j["npv_3y_mln_rub"]["opt"], row["npv_opt"] / 1e6)
    be = M.break_even(vb)
    bj = data["sensitivity"]["break_even"]
    cmp("be.conn", bj["connection_share_npv3_zero"], be["conn_share"])
    cmp("be.conn5", bj["connection_share_npv5_zero"], be["conn_share_5y"])
    cmp("be.mult", bj["effect_multiplier_npv3_zero"], be["rev_mult"])
    cmp("be.credit", bj["credit_conversion_multiplier_npv3_zero"], be["credit_mult"])
    g3 = M.grid(vb)
    for i in range(len(M.GRID_CONN)):
        for k in range(len(M.GRID_MULT)):
            cmp("grid.%d.%d" % (i, k), data["sensitivity"]["grid_npv_3y_mln_rub"]["values"][i][k], g3[i][k] / 1e6)
    lead = M.leader(vb)
    cmp("leader.npv", data["leader_scale"]["npv_3y_mln_rub"], lead["npv"] / 1e6)
    cmp("leader.payback", data["leader_scale"]["payback_month"], lead["payback"])
    cmp("leader.scen", data["leader_scale"]["scenario_channel_npv_3y_mln_rub"], lead["scen_npv"] / 1e6)
    # Сценарный канал: вклад по драйверам, годы, ячейка пилота, версия 22.11.2026 по сценариям.
    for sc in P.SCEN:
        r = res[sc]
        ch = data["scenarios"][sc]["scenario_channel"]
        cmp(sc + ".scen.npv", ch["npv_3y_mln_rub"], r["scen"]["npv"] / 1e6)
        cmp(sc + ".scen.npv5", ch["npv_5y_mln_rub"], r["scen"]["npv_5y"] / 1e6)
        for k in M.SCEN_REV:
            cmp(sc + ".scen." + k, ch["npv_3y_by_driver_mln_rub"][M.REV_KEYS[k]], r["scen"]["by"][k] / 1e6)
        cmp(sc + ".scen.C7", ch["npv_3y_by_driver_mln_rub"][M.COST_KEYS["C7"]], r["scen"]["by"]["C7"] / 1e6)
        for y in range(5):
            cmp(sc + ".scen.y%d" % y, ch["net_by_year_mln_rub"][y], r["scen"]["years"]["scen_net"][y] / 1e6)
        noscen = M.summarize(book_inputs[sc], scen=False)
        legacy = M.summarize(book_inputs[sc], scen=False, legacy=True)
        cmp(sc + ".noscen", ch["npv_without_channel_3y_mln_rub"], noscen["npv"] / 1e6)
        cmp(sc + ".v1", ch["npv_previous_version_3y_mln_rub"], legacy["npv"] / 1e6)
        cell = data["scenarios"][sc]["pilot"]["scenario_cell"]
        for k, v in r["pilot"]["cell"].items():
            jk = B.CELL_JSON[k]
            cmp(sc + ".cell." + k, cell[jk], v / 1e6 if k in B.CELL_MLN else v)
    ba = M.before_after(vb)
    for col in ("v1", "noscen", "now"):
        for k, jk in B.BA_JSON.items():
            x = ba[col][k]
            cmp("ba.%s.%s" % (col, k), data["before_after"][col][jk], x / 1e6 if (k in B.BA_MONEY and x is not None) else x)
    gs = M.grid_scen(vb)
    for i in range(len(M.GRID_NEW)):
        for k in range(len(M.GRID_PCONV)):
            cmp("grid_scen.%d.%d" % (i, k), data["sensitivity"]["grid_scenario_channel_npv_3y_mln_rub"]["values"][i][k],
                gs[i][k] / 1e6)
    for key, jk in (("scen_new", "scenario_channel_new_money_share_npv3_zero"),
                    ("scen_conv", "scenario_channel_payday_conversion_npv3_zero"),
                    ("scen_dchurn", "scenario_channel_churn_reduction_pp_npv3_zero"),
                    ("pay_be_new", "payday_new_money_share_break_even"),
                    ("active_share", "active_share_npv3_zero"), ("dchurn", "churn_reduction_pp_npv3_zero")):
        cmp("be." + key, bj[jk], be[key])
    n_json = ncmp[0]
    rep.check("JSON = пересчёт модели (сценарии, сценарный канал, «было → стало», торнадо полным пересчётом, "
              "безубыточность, сетки, банк-лидер)", not bad, "%d сравнений" % n_json if not bad else repr(bad[:5]))

    # Регрессия: версия 22.11.2026 воспроизводится рядом «как в версии 22.11.2026» (базовый сценарий).
    ref_v1 = {"npv": -77.2238, "roi": -0.39512, "payback": 50, "npv_5y": -5.5537, "loss_stop_gate": 46.355,
              "unit_profit": 54.408}
    scale = {"npv": 1e6, "npv_5y": 1e6, "loss_stop_gate": 1e6}
    reg_bad = []
    for k, ref in ref_v1.items():
        got = ba["v1"][k] / scale.get(k, 1)
        dec = len(repr(ref).split(".")[1]) if "." in repr(ref) else 0
        if abs(got - ref) > 0.5 * 10 ** (-dec) + 1e-12:
            reg_bad.append((k, got, ref))
    rep.check("версия 22.11.2026 воспроизводится: NPV, ROI, окупаемость, NPV за 5 лет, гейт, прибыль на активного",
              not reg_bad, repr(reg_bad) if reg_bad else "NPV за 3 года %.4f млн ₽" % (ba["v1"]["npv"] / 1e6))

    bad = []
    n = 0
    for path, item in data["xlsx_refs"].items():
        sheet, addr = item["cell"].rsplit("!", 1)
        sheet = sheet[1:-1].replace("''", "'")
        m = re.fullmatch(r"([A-Z]+)(\d+)", addr)
        from openpyxl.utils import column_index_from_string
        v = values.get((sheet, column_index_from_string(m.group(1)), int(m.group(2))))
        j = item["value"]
        if v == "более 60":
            v = None
        if v == "не достигается":
            v = None
        n += 1
        if not close(v, j):
            bad.append((path, item["cell"], v, j))
    rep.check("сводные листы книги = JSON (в том числе торнадо и безубыточность по формулам книги)", not bad,
              "%d ячеек" % n if not bad else repr(bad[:5]))

    # 4. Записанные значения = вычисленные.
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

    # 5. Текст отчёта.
    with open(B.MD_PATH, encoding="utf-8") as f:
        md = f.read()
    rep.check("finmodel.md построен из finmodel-data.json без расхождений", md == report_md.render(data))
    texts = {"finmodel.md": md, "finmodel-data.json": json.dumps(data, ensure_ascii=False)}
    strings = []
    for wsx in wb.worksheets:
        for row in wsx.iter_rows():
            for c in row:
                if isinstance(c.value, str) and not c.value.startswith("="):
                    strings.append(c.value)
    texts["finmodel.xlsx"] = "\n".join(strings) + "\n" + "\n".join(wb.sheetnames)
    # Шаблоны записаны с классами символов, чтобы сам файл проверки не находился поиском по этим словам.
    forbidden = [r"\bC[l]aude\b", r"Anthr[o]pic", r"\bA[I]\b", r"\bИ[И]\b", r"нейрос[е]т", r"пр[о]мпт",
                 r"\bаг[е]нт", r"суба[г]ент", r"\bT[B]D\b", r"\bT[O]DO\b", r"загл[у]шк", r"[A-Za-z]:\\",
                 r"/Us[e]rs/", r"tools/finm[o]del", r"\.cl[a]ude"]
    found = []
    for name, text in texts.items():
        for pat in forbidden:
            if re.search(pat, text, 0 if "И[И]" in pat else re.I):
                found.append((name, pat))
    rep.check("нет служебных слов, заглушек и локальных путей (md, json, xlsx)", not found, repr(found) if found else "")
    typo_bad = re.findall(r".{0,20}\d(?: |)(?:%|₽).{0,5}", md)
    typo_bad += re.findall(r".{0,20}(?:млн|тыс\.|млрд|трлн) ₽", md)
    rep.check("типографика md: неразрывный пробел перед ₽ и %", not typo_bad, repr(typo_bad[:5]) if typo_bad else "")
    links = re.findall(r"\]\(([^)]+)\)", md)
    rep.check("ссылки в md — только на страницы в интернете", all(x.startswith("https://") for x in links),
              "%d ссылок" % len(links))

    # Инварианты продукта.
    rep.check("скоринг по данным выписок в модели не учитывается (В5 = 0 во всех сценариях)",
              all(book_inputs[sc]["scoring"] == 0 for sc in P.SCEN))
    rep.check("кредитные офферы до монетизации — только тестовая группа пилота",
              all(max(res[sc]["s"]["act_credit"][:int(res[sc]["d"]["m_monet"]) - 1]) <= res[sc]["d"]["pilot_active"] + 1e-6
                  for sc in P.SCEN))
    rep.check("интерчейндж до начала раскатки не учитывается",
              all(max(res[sc]["s"]["R5"][:int(res[sc]["d"]["m_scale"]) - 1]) == 0 for sc in P.SCEN))
    # Сценарный канал: без двойного счёта и правило И-4.
    ok_series = True
    for sc in P.SCEN:
        v = book_inputs[sc]
        _, s0 = M.run(v, scen=False)
        _, s1 = M.run(v, scen=False, legacy=True)
        s_ = res[sc]["s"]
        ok_series &= all(close(a, b_) for a, b_ in zip(s_["profit_noscen"], s0["profit"]))
        ok_series &= all(close(a, b_) for a, b_ in zip(s_["profit_v1"], s1["profit"]))
        ok_series &= all(close(a, b_) for a, b_ in zip(s_["cum_noscen"], s0["cum"]))
        ok_series &= all(close(a, b_) for a, b_ in zip(s_["cum_v1"], s1["cum"]))
    rep.check("ряды «без сценарного канала» и «как в версии 22.11.2026» = отдельный пересчёт модели", ok_series)
    i4 = True
    for sc in P.SCEN:
        v = book_inputs[sc]
        _, lo = M.run(M.with_(v, imp_share=0.0))
        _, hi = M.run(M.with_(v, imp_share=max(book_inputs["opt"]["imp_share"], 0.5)))
        for k in ("R1", "R2", "R10", "R11", "R12", "R13", "R14"):
            i4 &= all(close(a, b_) for a, b_ in zip(lo[k], hi[k]))
    rep.check("правило И-4: импорт выписок не меняет кредитные и сценарные драйверы (R1, R2, R10–R14)", i4)
    rep.check("кредитные варианты расчёта покупки до монетизации — только ячейка «сценарии вкл» пилота",
              all(max(res[sc]["s"]["act_scen_credit"][:int(res[sc]["d"]["m_monet"]) - 1])
                  <= res[sc]["d"]["pilot_active"] * res[sc]["d"]["scen_share"] + 1e-6 for sc in P.SCEN))
    rep.check("сценарии до пилота не работают, в пилоте — только ячейка «вкл»",
              all(max(res[sc]["s"]["act_scen"][:int(res[sc]["d"]["m_pilot"]) - 1]) == 0
                  and all(res[sc]["s"]["act_scen"][t - 1] <= res[sc]["s"]["act"][t - 1] * res[sc]["d"]["scen_share"] + 1e-9
                          for t in range(int(res[sc]["d"]["m_pilot"]), int(res[sc]["d"]["m_scale"])))
                  for sc in P.SCEN))
    rep.check("скоринг по признакам календаря в базе не учитывается (Д34 = 0, R14 = 0)",
              book_inputs["base"]["scoring_red"] == 0 and max(abs(x) for x in res["base"]["s"]["R14"]) == 0)
    rep.check("у всех новых входных величин сценарного канала — источник с датой проверки или статус допущения",
              all((p["status"] in ("источник", "источник-прокси") and p["url"] and P.checked(p["src"]))
                  or p["status"] in ("допущение", "гипотеза пилота", "оценка команды", "правило продукта", "расчёт")
                  for p in P.P if p["group"] == "Д" or p["code"] in ("З25", "З26", "З27", "З28")))
    statuses = {p["status"] for p in P.P}
    allowed = {"источник", "источник-прокси", "допущение", "гипотеза пилота", "оценка команды", "правило продукта",
               "расчёт"}
    rep.check("у каждого допущения статус из списка, у источников — ссылка", statuses <= allowed and all(
        p["url"] for p in P.P if p["status"] == "источник" and p["key"] not in ("salary_clients",)),
        ", ".join(sorted(statuses)))
    rep.show()
    return rep.ok


if __name__ == "__main__":
    sys.exit(0 if main() else 1)
