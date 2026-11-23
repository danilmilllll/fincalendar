# -*- coding: utf-8 -*-
"""Генератор финансовой модели Финкалендаря.

Одна команда пересобирает всё:
    python -X utf8 tools/finmodel/build_finmodel.py

Пишет docs/analytics/finmodel.xlsx (формулы), finmodel-data.json и finmodel.md,
затем запускает проверку verify_finmodel.py (пересчёт формул книги независимым
вычислителем и сверку с кодом модели, JSON и текстом).
"""
import json
import os
import re
import sys
import zipfile
from xml.sax.saxutils import escape

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)

from openpyxl import Workbook  # noqa: E402
from openpyxl.chart import BarChart, LineChart, Reference  # noqa: E402
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side  # noqa: E402
from openpyxl.utils import get_column_letter  # noqa: E402

import model as M  # noqa: E402
import params as P  # noqa: E402
import report_md  # noqa: E402
import xlsx_eval  # noqa: E402

ROOT = os.path.abspath(os.path.join(HERE, "..", ".."))
OUT_DIR = os.path.join(ROOT, "docs", "analytics")
XLSX = os.path.join(OUT_DIR, "finmodel.xlsx")
JSON_PATH = os.path.join(OUT_DIR, "finmodel-data.json")
MD_PATH = os.path.join(OUT_DIR, "finmodel.md")

SH_README = "Как читать"
SH_ASSUME = "Допущения"
SH_UE = "Юнит-экономика"
SH_SCEN = "Сценарии"
SH_PL = "P&L 3 года"
SH_ROI = "ROI и окупаемость"
SH_SENS = "Чувствительность"
SH_PILOT = "Пилот"
SH_SRC = "Источники"
CALC = {
    "pess": "Расчёт — пессимистичный",
    "base": "Расчёт — базовый",
    "opt": "Расчёт — оптимистичный",
    "leader": "Расчёт — банк-лидер",
}
SCOL = {"pess": "D", "base": "E", "opt": "F"}
CALC_SCEN = {"pess": "pess", "base": "base", "opt": "opt", "leader": "base"}
MONTHS_RU = ["январь", "февраль", "март", "апрель", "май", "июнь", "июль", "август",
             "сентябрь", "октябрь", "ноябрь", "декабрь"]
MONTHS_SHORT = ["янв", "фев", "мар", "апр", "май", "июн", "июл", "авг", "сен", "окт", "ноя", "дек"]

BLUE = Font(color="1F4E9E")
BOLD = Font(bold=True)
TITLE = Font(bold=True, size=14, color="10264F")
HDR_FILL = PatternFill("solid", fgColor="DCE6F2")
GRP_FILL = PatternFill("solid", fgColor="EEF3FA")
TOT_FILL = PatternFill("solid", fgColor="F3F6FA")
WRAP = Alignment(wrap_text=True, vertical="top")
THIN = Side(style="thin", color="B7C4D6")
BOTTOM = Border(bottom=THIN)

FMT_MLN = '#,##0.0;[Red]-#,##0.0'
FMT_RUB = '#,##0;[Red]-#,##0'
FMT_RUB2 = '#,##0.00;[Red]-#,##0.00'
FMT_PCT = '0.0%;[Red]-0.0%'
FMT_INT = '#,##0'


def q(name):
    return "'" + name.replace("'", "''") + "'"


def mcol(t):
    """Столбец месяца t (1..60) на листах расчёта: H..BO."""
    return get_column_letter(7 + t)


def yr_range(y, row):
    a, b = M.YEARS[y]
    return "%s%d:%s%d" % (mcol(a), row, mcol(b), row)


def month_label(t):
    y = 2027 + (t - 1) // 12
    return "%s %d" % (MONTHS_SHORT[(t - 1) % 12], y)


def month_name(t):
    y = 2027 + (t - 1) // 12
    return "%s %d" % (MONTHS_RU[(t - 1) % 12], y)


# --------------------------------------------------------------- «Допущения»
ROW = {}
GROUP_ROW = {}


def layout_assumptions():
    r = 5
    for g, gname in P.GROUPS:
        GROUP_ROW[g] = r
        r += 1
        for p in P.P:
            if p["group"] == g:
                ROW[p["key"]] = r
                r += 1
        r += 0
    return r


def A(key, scen="base", absolute=True):
    col = SCOL[scen]
    if absolute:
        return "%s!$%s$%d" % (q(SH_ASSUME), col, ROW[key])
    return "%s!%s%d" % (q(SH_ASSUME), col, ROW[key])


def write_assumptions(ws):
    ws["A1"] = "Допущения финансовой модели Финкалендаря"
    ws["A1"].font = TITLE
    ws["A2"] = ("Синие числа — входные величины, их можно менять; чёрные — формулы. Столбцы D–F — сценарии. "
                "Внешние данные проверены %s, источники сценарного канала и ключевая ставка — %s; статус "
                "«допущение» или «гипотеза пилота» — оценка команды, которую проверяет пилот."
                % (P.CHECKED, P.CHECKED_NEW))
    ws["A2"].alignment = WRAP
    ws.merge_cells("A2:J2")
    ws.row_dimensions[2].height = 32
    heads = ["Код", "Величина", "Единица", "Пессимистичный", "Базовый", "Оптимистичный", "Статус",
             "Источник или обоснование", "Ссылка", "Как проверяем", "Ключ"]
    for i, h in enumerate(heads, 1):
        c = ws.cell(row=4, column=i, value=h)
        c.font = BOLD
        c.fill = HDR_FILL
        c.alignment = WRAP
    for g, gname in P.GROUPS:
        r = GROUP_ROW[g]
        ws.cell(row=r, column=1, value=g).font = BOLD
        ws.cell(row=r, column=2, value=gname).font = BOLD
        for col in range(1, 12):
            ws.cell(row=r, column=col).fill = GRP_FILL
        for p in P.P:
            if p["group"] != g:
                continue
            r = ROW[p["key"]]
            ws.cell(row=r, column=1, value=p["code"])
            ws.cell(row=r, column=2, value=p["name"]).alignment = WRAP
            ws.cell(row=r, column=3, value=p["unit"])
            for i, scen in enumerate(P.SCEN):
                col = 4 + i
                if p["excel"]:
                    f = p["excel"]
                    for k in sorted(P.BY_KEY, key=len, reverse=True):
                        f = f.replace("{%s}" % k, "%s%d" % (SCOL[scen], ROW[k]))
                    assert "{" not in f, (p["key"], f)
                    c = ws.cell(row=r, column=col, value="=" + f)
                else:
                    c = ws.cell(row=r, column=col, value=p["values"][i])
                    c.font = BLUE
                c.number_format = p["fmt"]
            ws.cell(row=r, column=7, value=p["status"])
            ws.cell(row=r, column=8, value=p["source"]).alignment = WRAP
            if p["url"]:
                c = ws.cell(row=r, column=9, value=P.SRC[p["src"]][0])
                c.hyperlink = p["url"]
                c.font = Font(color="1F4E9E", underline="single")
                c.alignment = WRAP
            ws.cell(row=r, column=10, value=p["check"]).alignment = WRAP
            ws.cell(row=r, column=11, value=p["key"]).font = Font(color="8896AB", size=8)
    widths = [7, 46, 16, 15, 15, 15, 17, 70, 34, 46, 14]
    for i, w in enumerate(widths, 1):
        ws.column_dimensions[get_column_letter(i)].width = w
    ws.freeze_panes = "D5"


# --------------------------------------------------------------- листы расчёта
CALC_ROWS = [
    # (ключ, код, название, единица, вид) — вид: flow (суммы и NPV), stock, rate, flag, head
    ("h_reach", "", "Охват", "", "head"),
    ("df", "", "Коэффициент дисконтирования", "", "rate"),
    ("access", "", "Доля зарплатных MAU, которым доступен календарь", "доля", "rate"),
    ("conn", "", "Подключившие календарь", "чел.", "stock"),
    ("new", "", "Новые подключения за месяц", "чел.", "flow"),
    ("act", "", "Активные пользователи календаря", "чел.", "stock"),
    ("act_credit", "", "Активные, которым показываются кредитные офферы", "чел.", "stock"),
    ("act_partner", "", "Активные, которым показываются партнёрские офферы", "чел.", "stock"),
    ("ret", "", "Удержанные зарплатные клиенты (накопленно)", "чел.", "stock"),
    ("act_scen", "", "Активные пользователи со сценариями (в пилоте — ячейка «сценарии вкл»)", "чел.", "stock"),
    ("act_scen_credit", "", "Активные, которым доступны кредитные варианты расчёта покупки", "чел.", "stock"),
    ("ret_scen", "", "Удержанные сценариями зарплатные клиенты (накопленно)", "чел.", "stock"),
    ("pre_scale", "", "До начала раскатки (1 — да)", "", "flag"),
    ("pre_monet", "", "До решения о монетизации (1 — да)", "", "flag"),
    ("in_pilot", "", "Пилот и наблюдение когорты (1 — да)", "", "flag"),
    ("h_rev", "", "Доход и экономия банка", "", "head"),
] + [(k, k, M.REV_NAMES[k], "₽", "flow") for k in M.REV] + [
    ("Rtot", "R", "Доход и экономия, всего", "₽", "flow"),
    ("el_new", "", "Справочно: ожидаемые потери по новым кредитам календаря и сценариев (база скоринга R14)", "₽", "flow"),
    ("h_cost", "", "Затраты банка", "", "head"),
    ("fte_team", "", "FTE команды продукта", "FTE", "rate"),
    ("fte_it", "", "FTE ИТ банка", "FTE", "rate"),
    ("fte_sup", "", "FTE поддержки", "FTE", "rate"),
    ("fte_scen_t", "", "FTE сценарного канала (до пилота — ИТ банка, с пилота — сопровождение)", "FTE", "rate"),
    ("mkt_fixed", "", "Маркетинг: кампании", "₽", "flow"),
    ("V1", "V1", "Переменные: инфраструктура на подключённого", "₽", "flow"),
    ("V2", "V2", "Переменные: обращения в поддержку", "₽", "flow"),
    ("V3", "V3", "Переменные: коммуникации на новое подключение", "₽", "flow"),
    ("V4", "V4", "Переменные: обращения о сценариях", "₽", "flow"),
] + [(k, k, M.COST_NAMES[k], "₽", "flow") for k in M.COST] + [
    ("Ctot", "C", "Затраты, всего", "₽", "flow"),
    ("Vtot", "V", "из них переменные", "₽", "flow"),
    ("fixed", "", "из них постоянные", "₽", "flow"),
    ("staff", "", "из них персонал (команда, ИТ, поддержка, сценарии)", "₽", "flow"),
    ("h_res", "", "Результат", "", "head"),
    ("profit", "", "Прибыль до налога (денежный поток)", "₽", "flow"),
    ("cum", "", "Накопленный денежный поток", "₽", "stock"),
    ("flag", "", "Месяц выхода накопленного потока в плюс", "мес.", "flag"),
    ("h_bridge", "", "Было → стало: без сценарного канала и как в версии 22.11.2026", "", "head"),
    ("scen_net", "", "Сценарный канал: доход − затраты (R10–R14 − C7)", "₽", "flow"),
    ("profit_noscen", "", "Прибыль без сценарного канала", "₽", "flow"),
    ("cum_noscen", "", "Накопленный поток без сценарного канала", "₽", "stock"),
    ("flag_noscen", "", "Месяц выхода в плюс без сценарного канала", "мес.", "flag"),
    ("profit_v1", "", "Прибыль как в версии 22.11.2026: импорт выписок увеличивал кредитные драйверы", "₽", "flow"),
    ("cum_v1", "", "Накопленный поток как в версии 22.11.2026", "₽", "stock"),
    ("flag_v1", "", "Месяц выхода в плюс как в версии 22.11.2026", "мес.", "flag"),
]
CROW = {}


def layout_calc():
    r = 7
    for key, *_ in CALC_ROWS:
        CROW[key] = r
        r += 1


def calc_formula(key, t, sc):
    C = mcol(t)
    Cp = mcol(t - 1) if t > 1 else None
    T = "%s$5" % C

    def a(k):
        return A(k, sc)

    def c(k):
        return "%s%d" % (C, CROW[k])

    def p(k):
        return "%s%d" % (Cp, CROW[k])
    if key == "df":
        return "=1/(1+%s)^%s" % (a("disc_m"), T)
    if key == "access":
        return ("=IF({T}<{mp},0,IF({T}<{ms},$D$4,MAX($D$4,MIN(1,({T}-{ms}+1)/{ramp}))))"
                .format(T=T, mp=a("m_pilot"), ms=a("m_scale"), ramp=a("ramp")))
    if key == "conn":
        return "=$D$3*%s*%s" % (c("access"), a("conn_share"))
    if key == "new":
        return "=MAX(0,%s)" % c("conn") if t == 1 else "=MAX(0,%s-%s)" % (c("conn"), p("conn"))
    if key == "act":
        return "=%s*%s" % (c("conn"), a("active_share"))
    if key == "act_credit":
        return ("=IF({T}<{mp},0,IF({T}<{mm},MIN({act},{pa}),{act}))"
                .format(T=T, mp=a("m_pilot"), mm=a("m_monet"), act=c("act"), pa=a("pilot_active")))
    if key == "act_partner":
        return "=IF(%s<%s,0,%s)" % (T, a("m_monet"), c("act"))
    if key == "ret":
        if t == 1:
            return "=%s*%s/12" % (c("act"), a("dchurn"))
        return "=%s*(1-%s)+%s*%s/12" % (p("ret"), a("churn_m"), c("act"), a("dchurn"))
    if key == "act_scen":
        return ("=IF({T}<{mp},0,IF({T}<{ms},{act}*{sh},{act}))"
                .format(T=T, mp=a("m_pilot"), ms=a("m_scale"), act=c("act"), sh=a("scen_share")))
    if key == "act_scen_credit":
        return ("=IF({T}<{mp},0,IF({T}<{mm},MIN({x},{pa}*{sh}),{x}))"
                .format(T=T, mp=a("m_pilot"), mm=a("m_monet"), x=c("act_scen"), pa=a("pilot_active"),
                        sh=a("scen_share")))
    if key == "ret_scen":
        if t == 1:
            return "=%s*%s/12" % (c("act_scen"), a("dchurn_scen"))
        return "=%s*(1-%s)+%s*%s/12" % (p("ret_scen"), a("churn_m"), c("act_scen"), a("dchurn_scen"))
    if key == "pre_scale":
        return "=IF(%s<%s,1,0)" % (T, a("m_scale"))
    if key == "pre_monet":
        return "=IF(%s<%s,1,0)" % (T, a("m_monet"))
    if key == "in_pilot":
        return "=IF(AND(%s>=%s,%s<%s),1,0)" % (T, a("m_pilot"), T, a("m_scale"))
    if key == "R1":
        return "=%s*%s*%s*(1-%s)" % (c("act_credit"), a("bridges_pm"), a("bridge_margin"), a("cannib"))
    if key == "R2":
        return "=%s*%s*%s*(1-%s)" % (c("act_credit"), a("inst_pm"), a("inst_margin"), a("cannib"))
    if key == "R3":
        return "=%s*%s*%s*%s/12*%s" % (c("act"), a("goal_stock"), a("goal_bal"), a("goal_margin"), a("imp_mult"))
    if key == "R4":
        return "=%s*%s/12" % (c("ret"), a("client_margin"))
    if key == "R5":
        return "=IF(%s<%s,0,%s*%s*(%s+%s)*%s)" % (T, a("m_scale"), c("act"), a("spend"), a("uplift_cal"),
                                                 a("uplift_mcc"), a("ic_net"))
    if key == "R6":
        return "=%s*%s*%s*%s*%s*%s*%s*%s" % (c("act_partner"), a("offers_pm"), a("ctr"), a("mcc_factor"),
                                             a("conv"), a("cpa"), a("incr"), a("imp_mult"))
    if key == "R7":
        return "=%s*%s*%s/12*%s*%s" % (c("act"), a("share_loan"), a("delinq"), a("delinq_red"), a("case_cost"))
    if key == "R8":
        return "=%s*%s*%s*%s*%s/12" % (c("act"), a("share_loan"), a("card_debt"), a("cor"), a("loss_red"))
    if key == "R9":
        return "=%s*%s/12*%s" % (c("act"), a("calls_saved"), a("call_cost"))
    if key == "R10":
        return "=%s*%s*%s/12" % (c("act_scen"), a("pay_bal"), a("pay_margin"))
    if key == "R11":
        return "=%s*%s/12" % (c("ret_scen"), a("client_margin"))
    if key == "R12":
        return "=%s*%s*%s*%s*(1-%s)" % (c("act_scen_credit"), a("purch_pm"), a("card_share"), a("card_margin"),
                                        a("cannib"))
    if key == "R13":
        return "=%s*%s*(1-%s)*%s*(1-%s)" % (c("act_scen_credit"), a("purch_pm"), a("card_share"),
                                            a("inst_s_margin"), a("cannib"))
    if key == "R14":
        return "=%s*%s" % (a("scoring_red"), c("el_new"))
    if key == "Rtot":
        return "=SUM(%s:%s)" % (c("R1"), c(M.REV[-1]))
    if key == "el_new":
        return ("=IF({T}<{mm},0,({ac}*({bpm}*{bel}+{ipm}*{iel})+{asc}*{ppm}*{sel})*(1-{k}))"
                .format(T=T, mm=a("m_monet"), ac=c("act_credit"), bpm=a("bridges_pm"), bel=a("bridge_el"),
                        ipm=a("inst_pm"), iel=a("inst_el"), asc=c("act_scen_credit"), ppm=a("purch_pm"),
                        sel=a("scen_el"), k=a("cannib")))
    if key == "fte_scen_t":
        return "=IF(%s<%s,%s,%s)" % (T, a("m_pilot"), a("it_scen"), a("fte_scen"))
    if key == "V4":
        return "=%s*%s/12*%s" % (c("act_scen"), a("scen_calls"), a("call_cost"))
    if key == "C7":
        return "=%s*%s+IF(%s<%s,%s/(%s-1),0)+%s" % (c("fte_scen_t"), a("fte_cost"), T, a("m_pilot"),
                                                     a("legal_scen"), a("m_pilot"), c("V4"))
    if key == "scen_net":
        return "=SUM(%s:%s)-%s" % (c("R10"), c("R14"), c("C7"))
    if key == "profit_noscen":
        return "=%s-%s" % (c("profit"), c("scen_net"))
    if key == "profit_v1":
        return "=%s+(%s-1)*(%s+%s)" % (c("profit_noscen"), a("imp_mult"), c("R1"), c("R2"))
    if key in ("cum_noscen", "cum_v1"):
        src = "profit_" + key.split("_")[1]
        return "=%s" % c(src) if t == 1 else "=%s+%s" % (p(key), c(src))
    if key in ("flag_noscen", "flag_v1"):
        cum = "cum_" + key.split("_")[1]
        if t == 1:
            return "=IF(%s>=0,1,0)" % c(cum)
        return "=IF(AND(%s>=0,%s<0),%s,0)" % (c(cum), p(cum), T)
    if key == "fte_team":
        return ("=IF({T}<{ms},{b},IF({T}<{ms}+{ramp},{s},{st}))"
                .format(T=T, ms=a("m_scale"), ramp=a("ramp"), b=a("fte_build"), s=a("fte_scale"), st=a("fte_steady")))
    if key == "fte_it":
        return ("=IF({T}<{mp},{m},IF({T}<{ms},{p},IF({T}<{ms}+{ramp},{s},{st})))"
                .format(T=T, mp=a("m_pilot"), ms=a("m_scale"), ramp=a("ramp"), m=a("it_mvp"), p=a("it_pilot"),
                        s=a("it_scale"), st=a("it_steady")))
    if key == "fte_sup":
        return "=IF(%s>=%s,%s,0)" % (T, a("m_pilot"), a("fte_support"))
    if key == "mkt_fixed":
        return ("=IF({T}<{mp},0,IF({T}<{ms},{p},IF({T}<{ms}+{ramp},{r},{s})))"
                .format(T=T, mp=a("m_pilot"), ms=a("m_scale"), ramp=a("ramp"), p=a("mkt_pilot"),
                        r=a("mkt_ramp"), s=a("mkt_steady")))
    if key == "V1":
        return "=%s*%s/12" % (c("conn"), a("infra_var"))
    if key == "V2":
        return "=%s*(%s+%s*%s)/12*%s" % (c("act"), a("calls_new"), a("imp_share"), a("imp_calls"), a("call_cost"))
    if key == "V3":
        return "=%s*%s" % (c("new"), a("act_cost"))
    if key == "C1":
        return "=%s*%s" % (c("fte_team"), a("fte_cost"))
    if key == "C2":
        return "=%s*%s" % (c("fte_it"), a("fte_cost"))
    if key == "C3":
        return "=IF(%s<%s,%s,%s)/12+%s" % (T, a("m_scale"), a("infra_pilot"), a("infra_scale"), c("V1"))
    if key == "C4":
        return "=%s*%s+%s" % (c("fte_sup"), a("fte_cost"), c("V2"))
    if key == "C5":
        return "=IF(%s<%s,%s/(%s-1),0)+IF(%s>12,%s/12,0)" % (T, a("m_pilot"), a("legal_once"), a("m_pilot"),
                                                            T, a("legal_year"))
    if key == "C6":
        return "=%s+%s" % (c("mkt_fixed"), c("V3"))
    if key == "Ctot":
        return "=SUM(%s:%s)" % (c("C1"), c(M.COST[-1]))
    if key == "Vtot":
        return "=%s+%s+%s+%s" % (c("V1"), c("V2"), c("V3"), c("V4"))
    if key == "fixed":
        return "=%s-%s" % (c("Ctot"), c("Vtot"))
    if key == "staff":
        return "=(%s+%s+%s+%s)*%s" % (c("fte_team"), c("fte_it"), c("fte_sup"), c("fte_scen_t"), a("fte_cost"))
    if key == "profit":
        return "=%s-%s" % (c("Rtot"), c("Ctot"))
    if key == "cum":
        return "=%s" % c("profit") if t == 1 else "=%s+%s" % (p("cum"), c("profit"))
    if key == "flag":
        if t == 1:
            return "=IF(%s>=0,1,0)" % c("cum")
        return "=IF(AND(%s>=0,%s<0),%s,0)" % (c("cum"), p("cum"), T)
    raise KeyError(key)


def write_calc(ws, which):
    sc = CALC_SCEN[which]
    names = {"pess": "пессимистичный сценарий", "base": "базовый сценарий", "opt": "оптимистичный сценарий",
             "leader": "базовый сценарий у банка-лидера (оценка масштаба)"}
    ws["A1"] = "Помесячный расчёт: " + names[which]
    ws["A1"].font = TITLE
    ws["A2"] = ("Входные величины — столбец %s листа «Допущения». Месяц 1 — январь 2027. Суммы — в рублях. "
                "ROI, NPV и P&L считаются за 36 месяцев, окупаемость — на 60 месяцах." % SCOL[sc])
    ws["B3"] = "Зарплатные MAU в расчёте, чел."
    if which == "leader":
        ws["D3"] = "=%s*%s*1000000" % (A("mau_leader", sc), A("salary_share", sc))
    else:
        ws["D3"] = "=%s*1000000" % A("salary_mau", sc)
    ws["D3"].number_format = FMT_INT
    ws["B4"] = "Доля зарплатных MAU в тестовой группе пилота"
    ws["D4"] = "=%s*%s/D3" % (A("pilot_n", sc), A("test_share", sc))
    ws["D4"].number_format = "0.000%"
    heads = ["Код", "Показатель", "Ед.", "Итого 3 года", "NPV 3 года", "Итого 5 лет", "NPV 5 лет"]
    for i, h in enumerate(heads, 1):
        c = ws.cell(row=5, column=i, value=h)
        c.font = BOLD
        c.fill = HDR_FILL
    ws.cell(row=6, column=2, value="Месяц").font = BOLD
    for t in range(1, M.N + 1):
        c = ws.cell(row=5, column=7 + t, value=t)
        c.font = BOLD
        c.fill = HDR_FILL
        ws.cell(row=6, column=7 + t, value=month_label(t)).font = Font(size=8, color="5A6B85")
    for key, code, name, unit, kind in CALC_ROWS:
        r = CROW[key]
        ws.cell(row=r, column=1, value=code)
        ws.cell(row=r, column=2, value=name)
        ws.cell(row=r, column=3, value=unit)
        if kind == "head":
            for col in range(1, 8):
                ws.cell(row=r, column=col).fill = GRP_FILL
            ws.cell(row=r, column=2).font = BOLD
            continue
        if key in ("Rtot", "Ctot", "profit"):
            for col in range(1, 8 + M.N):
                ws.cell(row=r, column=col).font = BOLD
        if kind == "flow":
            dfr = CROW["df"]
            a3, b3 = mcol(1), mcol(M.H)
            a5, b5 = mcol(1), mcol(M.N)
            ws.cell(row=r, column=4, value="=SUM(%s%d:%s%d)" % (a3, r, b3, r))
            ws.cell(row=r, column=5, value="=SUMPRODUCT(%s%d:%s%d,%s%d:%s%d)" % (a3, r, b3, r, a3, dfr, b3, dfr))
            ws.cell(row=r, column=6, value="=SUM(%s%d:%s%d)" % (a5, r, b5, r))
            ws.cell(row=r, column=7, value="=SUMPRODUCT(%s%d:%s%d,%s%d:%s%d)" % (a5, r, b5, r, a5, dfr, b5, dfr))
            for col in range(4, 8):
                ws.cell(row=r, column=col).number_format = FMT_RUB if unit == "₽" else FMT_INT
        for t in range(1, M.N + 1):
            c = ws.cell(row=r, column=7 + t, value=calc_formula(key, t, sc))
            if kind == "rate":
                c.number_format = "0.0000" if key == "df" else ("0.00%" if key == "access" else "0.0")
            elif kind == "flag":
                c.number_format = "0"
            else:
                c.number_format = FMT_RUB if unit == "₽" else FMT_INT
    ws.column_dimensions["A"].width = 5
    ws.column_dimensions["B"].width = 50
    ws.column_dimensions["C"].width = 6
    for col in "DEFG":
        ws.column_dimensions[col].width = 15
    for t in range(1, M.N + 1):
        ws.column_dimensions[mcol(t)].width = 12
    ws.freeze_panes = "H7"


def cref(which, key, col):
    return "%s!$%s$%d" % (q(CALC[which]), col, CROW[key])


def crange(which, key, a=1, b=M.N):
    return "%s!$%s$%d:$%s$%d" % (q(CALC[which]), mcol(a), CROW[key], mcol(b), CROW[key])


def cyear(which, key, y):
    a, b = M.YEARS[y]
    return crange(which, key, a, b)


# --------------------------------------------------------------- сводные листы
REFS = {}   # путь в JSON → адрес ячейки книги


def setc(ws, addr, value, fmt=None, font=None, ref=None, fill=None):
    c = ws[addr]
    c.value = value
    if fmt:
        c.number_format = fmt
    if font:
        c.font = font
    if fill:
        c.fill = fill
    if ref:
        REFS[ref] = "%s!%s" % (q(ws.title), addr)
    return c


def header_row(ws, row, values, start=1):
    for i, v in enumerate(values):
        c = ws.cell(row=row, column=start + i, value=v)
        c.font = BOLD
        c.fill = HDR_FILL
        c.alignment = WRAP


def payback_formula(which):
    last = "%s!$%s$%d" % (q(CALC[which]), mcol(M.N), CROW["cum"])
    return '=IF(%s<0,"более 60",MAX(%s))' % (last, crange(which, "flag"))


def write_scenarios(ws):
    ws["A1"] = "Сценарии: банк из топ-10, 3 года (2027–2029)"
    ws["A1"].font = TITLE
    ws["A2"] = ("Сценарии меняют сразу все входные величины (столбцы D–F «Допущений»). Денежные суммы — млн ₽, "
                "до налога на прибыль, без остаточной стоимости после 3-го года.")
    header_row(ws, 4, ["Код", "Показатель", "Ед.", P.SCEN_RU["pess"], P.SCEN_RU["base"], P.SCEN_RU["opt"]])
    r = 5
    ws.cell(row=r, column=2, value="Ключевые допущения").font = BOLD
    r += 1
    for key, fmt in SCEN_INPUTS:
        p = P.BY_KEY[key]
        ws.cell(row=r, column=1, value=p["code"])
        ws.cell(row=r, column=2, value=p["name"])
        ws.cell(row=r, column=3, value=p["unit"])
        for i, sc in enumerate(P.SCEN):
            setc(ws, "%s%d" % ("DEF"[i], r), "=" + A(key, sc), fmt)
        r += 1
    r += 1
    ws.cell(row=r, column=2, value="Результаты").font = BOLD
    r += 1
    outs = [
        ("act_y3", "Активные пользователи календаря в 2029 году, в среднем", "тыс. чел.", "#,##0.0",
         lambda w: "=AVERAGE(%s)/1000" % cyear(w, "act", 2)),
        ("revenue_3y_mln_rub", "Доход и экономия банка за 3 года", "млн ₽", FMT_MLN,
         lambda w: "=%s/1000000" % cref(w, "Rtot", "D")),
        ("costs_3y_mln_rub", "Затраты банка за 3 года", "млн ₽", FMT_MLN,
         lambda w: "=%s/1000000" % cref(w, "Ctot", "D")),
        ("profit_3y_mln_rub", "Прибыль до налога за 3 года", "млн ₽", FMT_MLN,
         lambda w: "=%s/1000000" % cref(w, "profit", "D")),
        ("roi_3y", "ROI за 3 года", "доля", FMT_PCT,
         lambda w: "=%s/%s" % (cref(w, "profit", "D"), cref(w, "Ctot", "D"))),
        ("npv_3y_mln_rub", "NPV за 3 года", "млн ₽", FMT_MLN,
         lambda w: "=%s/1000000" % cref(w, "profit", "E")),
        ("payback_month", "Срок окупаемости (месяц выхода накопленного потока в плюс)", "мес.", "0",
         payback_formula),
        ("npv_5y_mln_rub", "NPV за 5 лет (справочно: годы 4–5 — продление тех же допущений)", "млн ₽", FMT_MLN,
         lambda w: "=%s/1000000" % cref(w, "profit", "G")),
        ("peak_funding_mln_rub", "Максимальная потребность в финансировании", "млн ₽", FMT_MLN,
         lambda w: "=-MIN(0,MIN(%s))/1000000" % crange(w, "cum")),
        ("loss_stop_gate_mln_rub", "Потери, если остановиться на гейте пилота", "млн ₽", FMT_MLN,
         lambda w: "=-INDEX(%s,1,%s+3)/1000000" % (crange(w, "cum"), A("m_pilot", CALC_SCEN[w]))),
        ("scen_npv_3y_mln_rub", "Вклад сценарного канала в NPV за 3 года (R10–R14 − C7)", "млн ₽", FMT_MLN,
         lambda w: "=%s/1000000" % cref(w, "scen_net", "E")),
        ("scen_npv_5y_mln_rub", "Вклад сценарного канала в NPV за 5 лет (справочно)", "млн ₽", FMT_MLN,
         lambda w: "=%s/1000000" % cref(w, "scen_net", "G")),
        ("npv_noscen_3y_mln_rub", "NPV за 3 года без сценарного канала", "млн ₽", FMT_MLN,
         lambda w: "=%s/1000000" % cref(w, "profit_noscen", "E")),
        ("npv_v1_3y_mln_rub", "NPV за 3 года как в версии 22.11.2026 (без сценариев, до правки И-4)", "млн ₽", FMT_MLN,
         lambda w: "=%s/1000000" % cref(w, "profit_v1", "E")),
        ("scen_issues_y3", "Выдач карт и рассрочек из расчёта покупки в 2029 году", "шт.", FMT_INT,
         lambda w: "=SUM(%s)*%s" % (cyear(w, "act_scen_credit", 2), A("purch_pm", CALC_SCEN[w]))),
        ("scen_transfers_y3", "Переводов на накопительный счёт из сценария выплаты в 2029 году", "шт.", FMT_INT,
         lambda w: "=SUM(%s)*%s*%s*%s" % (cyear(w, "act_scen", 2), A("payouts_pm", CALC_SCEN[w]),
                                          A("pay_cover", CALC_SCEN[w]), A("pay_conv", CALC_SCEN[w]))),
        ("scen_balance_end_y3_mln_rub", "Прирост остатков от сценария выплаты на конец 2029 года", "млн ₽", FMT_MLN,
         lambda w: "=%s!$%s$%d*%s/1000000" % (q(CALC[w]), mcol(M.H), CROW["act_scen"], A("pay_bal", CALC_SCEN[w]))),
    ]
    assert [o[0] for o in outs] == SCEN_OUTS
    for key, name, unit, fmt, fn in outs:
        ws.cell(row=r, column=2, value=name).alignment = WRAP
        ws.cell(row=r, column=3, value=unit)
        for i, sc in enumerate(P.SCEN):
            setc(ws, "%s%d" % ("DEF"[i], r), fn(sc), fmt, ref="scenarios.%s.%s" % (sc, key))
        r += 1
    ws.column_dimensions["A"].width = 6
    ws.column_dimensions["B"].width = 62
    ws.column_dimensions["C"].width = 10
    for col in "DEF":
        ws.column_dimensions[col].width = 17


def write_pl(ws):
    ws["A1"] = "P&L за 3 года (2027–2029), млн ₽, до налога на прибыль"
    ws["A1"].font = TITLE
    ws["A2"] = ("Доход и экономия — инкрементальный эффект календаря для банка: тест против контроля, за вычетом "
                "фондирования, риска и каннибализации. Годы 2030–2031 — справочно, для срока окупаемости.")
    ws["A2"].alignment = WRAP
    ws.merge_cells("A2:I2")
    ws.row_dimensions[2].height = 30
    r = 4
    for sc in ["base", "pess", "opt"]:
        ws.cell(row=r, column=1, value="Сценарий: " + P.SCEN_RU[sc].lower()).font = Font(bold=True, size=12)
        r += 1
        header_row(ws, r, ["Код", "Статья", "2027", "2028", "2029", "Итого 3 года", "", "2030 (справочно)",
                           "2031 (справочно)"])
        r += 1
        lines = [(k, k, M.REV_NAMES[k]) for k in M.REV] + [("Rtot", "", "Доход и экономия, всего")]
        lines += [(k, k, M.COST_NAMES[k]) for k in M.COST] + [("Ctot", "", "Затраты, всего"),
                                                              ("profit", "", "Прибыль до налога"),
                                                              ("scen_net", "", "из неё сценарный канал (R10–R14 − C7)")]
        for key, code, name in lines:
            ws.cell(row=r, column=1, value=code)
            ws.cell(row=r, column=2, value=name)
            bold = key in ("Rtot", "Ctot", "profit")
            for y in range(5):
                col = "CDEHI"[y]
                setc(ws, "%s%d" % (col, r), "=SUM(%s)/1000000" % cyear(sc, key, y), FMT_MLN,
                     font=BOLD if bold else None, fill=TOT_FILL if bold else None,
                     ref="pl.%s.%s.%d" % (sc, key, y + 1))
            setc(ws, "F%d" % r, "=SUM(C%d:E%d)" % (r, r), FMT_MLN, font=BOLD, fill=TOT_FILL,
                 ref="pl.%s.%s.total" % (sc, key))
            if bold:
                ws.cell(row=r, column=2).font = BOLD
            r += 1
        ws.cell(row=r, column=2, value="Накопленный денежный поток на конец года")
        for y in range(5):
            col = "CDEHI"[y]
            a, b = M.YEARS[y]
            setc(ws, "%s%d" % (col, r), "=%s!$%s$%d/1000000" % (q(CALC[sc]), mcol(b), CROW["cum"]), FMT_MLN,
                 ref="pl.%s.cum.%d" % (sc, y + 1))
        r += 1
        ws.cell(row=r, column=2, value="Подключившие календарь на конец года, тыс. чел.")
        for y in range(5):
            col = "CDEHI"[y]
            a, b = M.YEARS[y]
            setc(ws, "%s%d" % (col, r), "=%s!$%s$%d/1000" % (q(CALC[sc]), mcol(b), CROW["conn"]), "#,##0.0",
                 ref="pl.%s.conn.%d" % (sc, y + 1))
        r += 1
        ws.cell(row=r, column=2, value="Активные пользователи, в среднем за год, тыс. чел.")
        for y in range(5):
            col = "CDEHI"[y]
            setc(ws, "%s%d" % (col, r), "=AVERAGE(%s)/1000" % cyear(sc, "act", y), "#,##0.0",
                 ref="pl.%s.act.%d" % (sc, y + 1))
        r += 2
    ws.column_dimensions["A"].width = 6
    ws.column_dimensions["B"].width = 50
    for col in "CDEFHI":
        ws.column_dimensions[col].width = 14
    ws.column_dimensions["G"].width = 3


BA_ROWS = [
    ("npv", "NPV за 3 года", "млн ₽", FMT_MLN),
    ("roi", "ROI за 3 года", "доля", FMT_PCT),
    ("payback", "Срок окупаемости, месяц", "мес.", "0"),
    ("npv_5y", "NPV за 5 лет (справочно)", "млн ₽", FMT_MLN),
    ("loss_stop_gate", "Потери, если остановиться на гейте пилота", "млн ₽", FMT_MLN),
    ("be_conn", "Подключение, при котором NPV за 3 года = 0", "доля", FMT_PCT),
    ("leader_npv", "NPV за 3 года у банка-лидера", "млн ₽", FMT_MLN),
    ("unit_profit", "Прибыль на активного пользователя в 2029 году", "₽", FMT_RUB2),
]
BA_COLS = [("v1", "Версия 22.11.2026"),
           ("noscen", "Без сценарного канала; импорт выписок не увеличивает кредит (И-4)"),
           ("now", "Со сценарным каналом (MVP v3, ноябрь 2026)")]
BA_DELTAS = [("delta_i4", "Правка И-4", "E", "D"), ("delta_scen", "Сценарный канал", "F", "E"),
             ("delta", "Итого к версии 22.11.2026", "F", "D")]
BA_SERIES = {"v1": ("profit_v1", "cum_v1", "flag_v1"), "noscen": ("profit_noscen", "cum_noscen", "flag_noscen"),
             "now": ("profit", "cum", "flag")}


def ba_formula(key, col):
    """Формулы блока «Было → стало» (базовый сценарий; банк-лидер — свой лист расчёта)."""
    b = "base"
    prow, crow, frow = BA_SERIES[col]

    def E(k):
        return cref(b, k, "E")

    def D(k):
        return cref(b, k, "D")
    if key == "npv":
        return "=%s/1000000" % E(prow)
    if key == "npv_5y":
        return "=%s/1000000" % cref(b, prow, "G")
    if key == "roi":
        cost = D("Ctot") if col == "now" else "(%s-%s)" % (D("Ctot"), D("C7"))
        return "=%s/%s" % (D(prow), cost)
    if key == "payback":
        last = "%s!$%s$%d" % (q(CALC[b]), mcol(M.N), CROW[crow])
        return '=IF(%s<0,"более 60",MAX(%s))' % (last, crange(b, frow))
    if key == "loss_stop_gate":
        return "=-INDEX(%s,1,%s+3)/1000000" % (crange(b, crow), A("m_pilot"))
    if key == "be_conn":
        if col == "now":
            return "=%s*%s/(%s-%s)" % (A("conn_share"), E("fixed"), E("Rtot"), E("Vtot"))
        scen_rev = "+".join(E(k) for k in M.SCEN_REV)
        fixed = "(%s-%s+%s)" % (E("fixed"), E("C7"), E("V4"))
        rev = "(%s-(%s))" % (E("Rtot"), scen_rev)
        if col == "v1":
            rev = "(%s+(%s-1)*(%s+%s))" % (rev, A("imp_mult"), E("R1"), E("R2"))
        var = "(%s-%s)" % (E("Vtot"), E("V4"))
        return "=%s*%s/(%s-%s)" % (A("conn_share"), fixed, rev, var)
    if key == "leader_npv":
        return "=%s/1000000" % cref("leader", prow, "E")
    if key == "unit_profit":
        return "=SUM(%s)/AVERAGE(%s)" % (cyear(b, prow, 2), cyear(b, "act", 2))
    raise KeyError(key)


def write_before_after(ws, r):
    ws.cell(row=r, column=2, value="Было → стало: базовый сценарий, банк из топ-10").font = Font(bold=True, size=12)
    r += 1
    ws.cell(row=r, column=2, value=(
        "Версия 22.11.2026 — модель без сценариев, в которой импорт выписок увеличивал и кредитные драйверы. "
        "По правилу MVP v3 (И-4) выписка может только уменьшить или убрать кредитное предложение — множитель у "
        "кредита убран. Затем добавлен сценарный канал: доход R10–R14 и затраты C7.")).alignment = WRAP
    ws.merge_cells(start_row=r, start_column=2, end_row=r, end_column=9)
    ws.row_dimensions[r].height = 44
    r += 1
    header_row(ws, r, ["", "Показатель", "Ед."] + [name for _, name in BA_COLS]
               + [name for _, name, _, _ in BA_DELTAS])
    ws.row_dimensions[r].height = 58
    r += 1
    for key, name, unit, fmt in BA_ROWS:
        ws.cell(row=r, column=2, value=name)
        ws.cell(row=r, column=3, value=unit)
        for j, (col, _) in enumerate(BA_COLS):
            setc(ws, "%s%d" % ("DEF"[j], r), ba_formula(key, col), fmt, ref="before_after.%s.%s" % (col, key),
                 font=BOLD if col == "now" else None)
        for j, (dkey, _, c1, c0) in enumerate(BA_DELTAS):
            setc(ws, "%s%d" % ("GHI"[j], r), '=IFERROR(%s%d-%s%d,"—")' % (c1, r, c0, r), fmt,
                 ref="before_after.%s.%s" % (dkey, key), font=BOLD if dkey == "delta" else None)
        r += 1
    for col in "GHI":
        ws.column_dimensions[col].width = 16
    return r


def write_roi(ws):
    ws["A1"] = "ROI, NPV и окупаемость"
    ws["A1"].font = TITLE
    ws["A2"] = ("ROI = (доход и экономия − затраты) / затраты за 3 года. NPV — денежный поток до налога, "
                "дисконтированный помесячно. Окупаемость — месяц, с которого накопленный поток больше не "
                "уходит в минус (поиск на 60 месяцах).")
    ws["A2"].alignment = WRAP
    ws.merge_cells("A2:G2")
    ws.row_dimensions[2].height = 44
    ws["B4"] = "Ставка дисконтирования, % годовых"
    setc(ws, "D4", "=" + A("disc_rate"), "0.0%", ref="meta.discount_rate")
    ws["E4"] = "Рентабельность капитала банковского сектора, сентябрь 2026 (Банк России)"
    header_row(ws, 6, ["", "Показатель", "Ед.", P.SCEN_RU["pess"], P.SCEN_RU["base"], P.SCEN_RU["opt"],
                       "Банк-лидер (база)"])
    rows = [
        ("roi_3y", "ROI за 3 года", "доля", FMT_PCT,
         lambda w: "=%s/%s" % (cref(w, "profit", "D"), cref(w, "Ctot", "D"))),
        ("npv_3y_mln_rub", "NPV за 3 года", "млн ₽", FMT_MLN, lambda w: "=%s/1000000" % cref(w, "profit", "E")),
        ("payback_month", "Срок окупаемости", "мес.", "0", payback_formula),
        ("npv_5y_mln_rub", "NPV за 5 лет (справочно)", "млн ₽", FMT_MLN,
         lambda w: "=%s/1000000" % cref(w, "profit", "G")),
        ("profit_3y_mln_rub", "Прибыль до налога за 3 года", "млн ₽", FMT_MLN,
         lambda w: "=%s/1000000" % cref(w, "profit", "D")),
        ("peak_funding_mln_rub", "Максимальная потребность в финансировании", "млн ₽", FMT_MLN,
         lambda w: "=-MIN(0,MIN(%s))/1000000" % crange(w, "cum")),
    ]
    r = 7
    for key, name, unit, fmt, fn in rows:
        ws.cell(row=r, column=2, value=name)
        ws.cell(row=r, column=3, value=unit)
        for i, w in enumerate(["pess", "base", "opt", "leader"]):
            path = ("leader.%s" % key) if w == "leader" else ("roi.%s.%s" % (w, key))
            setc(ws, "%s%d" % ("DEFG"[i], r), fn(w), fmt, ref=path)
        r += 1
    r += 1
    r = write_before_after(ws, r)
    r += 1
    ws.cell(row=r, column=2, value="Накопленный денежный поток по месяцам, млн ₽").font = BOLD
    r += 1
    hdr = r
    ws.cell(row=hdr, column=2, value="Месяц").font = BOLD
    for t in range(1, M.N + 1):
        ws.cell(row=hdr, column=3 + t, value=t).font = BOLD
    series = [("pess", P.SCEN_RU["pess"]), ("base", P.SCEN_RU["base"]), ("opt", P.SCEN_RU["opt"]),
              ("leader", "Банк-лидер (база)")]
    for w, name in series:
        r += 1
        ws.cell(row=r, column=3, value=name)
        for t in range(1, M.N + 1):
            c = ws.cell(row=r, column=3 + t, value="=%s!%s%d/1000000" % (q(CALC[w]), mcol(t), CROW["cum"]))
            c.number_format = FMT_MLN
    first, last = hdr + 1, r
    ch = LineChart()
    ch.title = "Накопленный денежный поток, млн ₽"
    ch.y_axis.title = "млн ₽"
    ch.x_axis.title = "Месяц (1 — январь 2027)"
    ch.height = 9
    ch.width = 22
    data = Reference(ws, min_col=3, max_col=3 + M.N, min_row=first, max_row=last)
    ch.add_data(data, from_rows=True, titles_from_data=True)
    ch.set_categories(Reference(ws, min_col=4, max_col=3 + M.N, min_row=hdr, max_row=hdr))
    ws.add_chart(ch, "B%d" % (last + 2))
    ws.column_dimensions["A"].width = 3
    ws.column_dimensions["B"].width = 44
    ws.column_dimensions["C"].width = 18
    for col in "DEFG":
        ws.column_dimensions[col].width = 16


def _code(key):
    return P.BY_KEY[key]["code"]


UE_SCEN = [
    # (ключ, код, название, единица, формат, формула(сценарий, столбец, строка активных))
    ("scen_net", "", "Вклад сценарного канала на активного пользователя в 2029 году (R10–R14 − C7)", "₽", FMT_RUB2,
     lambda sc, col, ar: "=SUM(%s)/%s$%d" % (cyear(sc, "scen_net", 2), col, ar)),
    ("pay_bal", _code("pay_bal"), "Прирост остатков на сберегательных продуктах на активного пользователя", "₽",
     FMT_RUB2, lambda sc, col, ar: "=" + A("pay_bal", sc)),
    ("pay_margin", _code("pay_margin"), "Чистая маржа банка на остаток сценария выплаты", "% годовых", "0.00%",
     lambda sc, col, ar: "=" + A("pay_margin", sc)),
    ("pay_be_new", _code("pay_be_new"), "Доля новых денег, при которой остатки сценария выплаты окупаются", "доля",
     FMT_PCT, lambda sc, col, ar: "=" + A("pay_be_new", sc)),
    ("issues_per_1000", _code("purch_pm"), "Выдач карт и рассрочек из расчёта покупки на 1 000 активных пользователей в год",
     "шт.", "0.00", lambda sc, col, ar: "=%s*12*1000" % A("purch_pm", sc)),
    ("card_margin", _code("card_margin"), "Маржа банка на одну карту из расчёта покупки", "₽", FMT_RUB2,
     lambda sc, col, ar: "=" + A("card_margin", sc)),
    ("inst_s_margin", _code("inst_s_margin"), "Маржа банка на одну рассрочку из расчёта покупки", "₽", FMT_RUB2,
     lambda sc, col, ar: "=" + A("inst_s_margin", sc)),
    ("scen_el", _code("scen_el"), "Ожидаемые потери на одну выдачу из расчёта покупки", "₽", FMT_RUB2,
     lambda sc, col, ar: "=" + A("scen_el", sc)),
]


def write_ue(ws):
    ws["A1"] = "Юнит-экономика: на одного активного пользователя календаря в год (2029)"
    ws["A1"].font = TITLE
    ws["A2"] = ("Активный пользователь — открывал календарь в месяце. 2029 — третий год модели: в базовом "
                "сценарии календарь уже раскатан на всех зарплатных клиентов.")
    ws["A2"].alignment = WRAP
    ws.merge_cells("A2:F2")
    ws.row_dimensions[2].height = 30
    header_row(ws, 4, ["Код", "Показатель", "Ед.", P.SCEN_RU["pess"], P.SCEN_RU["base"], P.SCEN_RU["opt"]])
    r = 5
    act_row = r
    ws.cell(row=r, column=2, value="Активные пользователи в 2029 году, в среднем")
    ws.cell(row=r, column=3, value="чел.")
    for i, sc in enumerate(P.SCEN):
        setc(ws, "%s%d" % ("DEF"[i], r), "=AVERAGE(%s)" % cyear(sc, "act", 2), FMT_INT,
             ref="ue.%s.act" % sc)
    r += 1
    for k in M.REV:
        ws.cell(row=r, column=1, value=k)
        ws.cell(row=r, column=2, value=M.REV_NAMES[k])
        ws.cell(row=r, column=3, value="₽")
        for i, sc in enumerate(P.SCEN):
            col = "DEF"[i]
            setc(ws, "%s%d" % (col, r), "=SUM(%s)/%s$%d" % (cyear(sc, k, 2), col, act_row), FMT_RUB2,
                 ref="ue.%s.%s" % (sc, k))
        r += 1
    lines = [
        ("Rtot", "Доход и экономия на активного", lambda col, sc: "=SUM(%s)/%s$%d" % (cyear(sc, "Rtot", 2), col, act_row)),
        ("Vtot", "Переменные затраты на активного", lambda col, sc: "=SUM(%s)/%s$%d" % (cyear(sc, "Vtot", 2), col, act_row)),
        ("contrib", "Маржинальный доход на активного", None),
        ("fixed", "Постоянные затраты на активного", lambda col, sc: "=SUM(%s)/%s$%d" % (cyear(sc, "fixed", 2), col, act_row)),
        ("profit", "Прибыль на активного", None),
    ]
    rr = {}
    for key, name, fn in lines:
        rr[key] = r
        ws.cell(row=r, column=2, value=name).font = BOLD
        ws.cell(row=r, column=3, value="₽")
        for i, sc in enumerate(P.SCEN):
            col = "DEF"[i]
            if key == "contrib":
                f = "=%s%d-%s%d" % (col, rr["Rtot"], col, rr["Vtot"])
            elif key == "profit":
                f = "=%s%d-%s%d" % (col, rr["contrib"], col, rr["fixed"])
            else:
                f = fn(col, sc)
            setc(ws, "%s%d" % (col, r), f, FMT_RUB2, font=BOLD, fill=TOT_FILL, ref="ue.%s.%s" % (sc, key))
        r += 1
    r += 1
    ws.cell(row=r, column=2, value="Безубыточность в 2029 году: активных пользователей, чтобы покрыть постоянные затраты")
    ws.cell(row=r, column=2).alignment = WRAP
    ws.cell(row=r, column=3, value="чел.")
    be_row = r
    for i, sc in enumerate(P.SCEN):
        col = "DEF"[i]
        setc(ws, "%s%d" % (col, r), '=IF(%s%d>0,SUM(%s)/%s%d,"не достигается")' % (
            col, rr["contrib"], cyear(sc, "fixed", 2), col, rr["contrib"]), FMT_INT, ref="ue.%s.be_active" % sc)
    r += 1
    ws.cell(row=r, column=2, value="То же как доля подключивших среди зарплатных MAU")
    ws.cell(row=r, column=3, value="доля")
    for i, sc in enumerate(P.SCEN):
        col = "DEF"[i]
        setc(ws, "%s%d" % (col, r), '=IFERROR(%s%d/(%s*1000000*%s),"не достигается")' % (
            col, be_row, A("salary_mau", sc), A("active_share", sc)), FMT_PCT, ref="ue.%s.be_conn" % sc)
    r += 2
    ws.cell(row=r, column=2, value="Ценность для клиента, ₽ на активного пользователя в год").font = Font(bold=True, size=12)
    r += 1
    header_row(ws, r, ["", "Составляющая", "Ед.", P.SCEN_RU["pess"], P.SCEN_RU["base"], P.SCEN_RU["opt"]])
    r += 1
    cv = [
        ("mfo", "Не взял заём МФО: нехватку видно заранее",
         lambda sc: "=%s*12*%s*%s*%s" % (A("p_gap", sc), A("mfo_share", sc), A("mfo_red", sc), A("mfo_cost", sc))),
        ("goal_interest", "Проценты на накопительной цели под крупный платёж",
         lambda sc: "=%s*%s*%s*%s" % (A("goal_stock", sc), A("goal_bal", sc), A("dep_rate", sc), A("imp_mult", sc))),
        ("subs", "Отменил ненужную подписку",
         lambda sc: "=%s*%s*%s" % (A("subs_share", sc), A("subs_cost", sc), A("subs_months", sc))),
        ("credit_paid", "Заплатил проценты по «мостику» и рассрочке (со знаком минус)",
         lambda sc: "=-(%s*12*%s*%s*%s/365+%s*12*%s)" % (
             A("bridges_pm", sc), A("bridge_amt", sc), A("loan_rate", sc), A("bridge_days", sc),
             A("inst_pm", sc), A("inst_overpay", sc))),
        ("payday_interest", "Проценты на остатке, отложенном по сценарию выплаты (верхняя граница)",
         lambda sc: "=%s*%s" % (A("pay_bal", sc), A("sav_rate", sc))),
        ("scen_credit_paid", "Заплатил проценты по карте и рассрочке из расчёта покупки (со знаком минус)",
         lambda sc: "=-%s*12*(%s*%s*%s*0.5*%s/12*%s+(1-%s)*%s*%s/%s)" % (
             A("purch_pm", sc), A("card_share", sc), A("card_revolve", sc), A("purch_amt", sc),
             A("card_rev_months", sc), A("card_rate", sc), A("card_share", sc), A("inst_overpay", sc),
             A("purch_amt", sc), A("inst_amt", sc))),
    ]
    cv_first = r
    for key, name, fn in cv:
        ws.cell(row=r, column=2, value=name).alignment = WRAP
        ws.cell(row=r, column=3, value="₽")
        for i, sc in enumerate(P.SCEN):
            setc(ws, "%s%d" % ("DEF"[i], r), fn(sc), FMT_RUB2, ref="cv.%s.%s" % (sc, key))
        r += 1
    ws.cell(row=r, column=2, value="Чистая выгода клиента").font = BOLD
    ws.cell(row=r, column=3, value="₽")
    for i, sc in enumerate(P.SCEN):
        col = "DEF"[i]
        setc(ws, "%s%d" % (col, r), "=SUM(%s%d:%s%d)" % (col, cv_first, col, r - 1), FMT_RUB2, font=BOLD,
             fill=TOT_FILL, ref="cv.%s.net" % sc)
    net_row = r
    r += 1
    ws.cell(row=r, column=2, value="Всего для активных пользователей в 2029 году")
    ws.cell(row=r, column=3, value="млн ₽")
    for i, sc in enumerate(P.SCEN):
        col = "DEF"[i]
        setc(ws, "%s%d" % (col, r), "=%s%d*%s%d/1000000" % (col, net_row, col, act_row), FMT_MLN,
             ref="cv.%s.total_y3_mln_rub" % sc)
    r += 1
    ws.cell(row=r + 1, column=2, value=("Кроме денег клиент получает предсказуемость: видит аванс, зарплату, "
                                        "обязательные платежи и нехватку заранее. Это проверяет метрика V6 пилота. "
                                        "Проценты на отложенном — верхняя граница: часть этих денег клиент держал бы "
                                        "под процент и в другом банке."))
    ws.cell(row=r + 1, column=2).alignment = WRAP
    ws.row_dimensions[r + 1].height = 44
    r += 3
    ws.cell(row=r, column=2, value="Сценарный канал на единицу").font = Font(bold=True, size=12)
    r += 1
    header_row(ws, r, ["Код", "Показатель", "Ед.", P.SCEN_RU["pess"], P.SCEN_RU["base"], P.SCEN_RU["opt"]])
    r += 1
    for key, code, name, unit, fmt, fn in UE_SCEN:
        ws.cell(row=r, column=1, value=code)
        ws.cell(row=r, column=2, value=name).alignment = WRAP
        ws.cell(row=r, column=3, value=unit)
        for i, sc in enumerate(P.SCEN):
            col = "DEF"[i]
            setc(ws, "%s%d" % (col, r), fn(sc, col, act_row), fmt, ref="ue_scen.%s.%s" % (sc, key),
                 font=BOLD if key == "scen_net" else None)
        r += 1
    ws.column_dimensions["A"].width = 5
    ws.column_dimensions["B"].width = 60
    ws.column_dimensions["C"].width = 8
    for col in "DEF":
        ws.column_dimensions[col].width = 17


SENS = {}


def k_pay(which="base"):
    """NPV драйвера R10 за 3 года на единицу маржи Д13: дисконтированные активные со сценариями × Д10 / 12
    (R10 = act_scen × Д10 × Д13 / 12 — линейно по Д13)."""
    return "(SUMPRODUCT(%s,%s)*%s/12)" % (crange(which, "act_scen", 1, M.H), crange(which, "df", 1, M.H),
                                          A("pay_bal", CALC_SCEN[which]))


def write_sens(ws, tornado_order):
    b = "base"
    E = lambda k: cref(b, k, "E")  # noqa: E731
    G = lambda k: cref(b, k, "G")  # noqa: E731
    ws["A1"] = "Чувствительность NPV за 3 года (базовый сценарий)"
    ws["A1"].font = TITLE
    ws["A2"] = ("Одна величина — пессимистичное или оптимистичное значение, остальные — базовые. Модель линейна "
                "по этим величинам, поэтому NPV считается точно из составляющих NPV листа «Расчёт — базовый»; "
                "проверка модели сверяет его с полным пересчётом.")
    ws["A2"].alignment = WRAP
    ws.merge_cells("A2:J2")
    ws.row_dimensions[2].height = 44
    ws["B4"] = "NPV за 3 года, базовый сценарий, млн ₽"
    setc(ws, "F4", "=%s/1000000" % E("profit"), FMT_MLN, font=BOLD, ref="sensitivity.base_npv_3y_mln_rub")
    npv0 = "$F$4"
    header_row(ws, 6, ["№", "Величина", "Пессимистичное", "Базовое", "Оптимистичное", "NPV при пессимистичном",
                       "NPV при оптимистичном", "Размах", "Δ NPV: пессимистичное", "Δ NPV: оптимистичное"])
    r = 7
    first = r
    for i, key in enumerate(tornado_order):
        row = [x for x in M.TORNADO if x[0] == key][0]
        ws.cell(row=r, column=1, value=i + 1)
        ws.cell(row=r, column=2, value=row[1])
        if key == "card_uplift":
            vals = ["=%s+%s" % (A("uplift_cal", sc), A("uplift_mcc", sc)) for sc in P.SCEN]
            fmt = "0.0%"
        else:
            vals = ["=" + A(key, sc) for sc in P.SCEN]
            fmt = P.BY_KEY[key]["fmt"]
        for j, v in enumerate(vals):
            setc(ws, "%s%d" % ("CDE"[j], r), v, fmt)
        cp, cb, co = "C%d" % r, "D%d" % r, "E%d" % r

        def npv_at(x):
            if key == "conn_share":
                return "=(%s/%s*(%s-%s)-%s)/1000000" % (x, cb, E("Rtot"), E("Vtot"), E("fixed"))
            if key == "active_share":
                return "=(%s/%s*(%s-%s-%s)-%s-%s-%s)/1000000" % (x, cb, E("Rtot"), E("V2"), E("V4"), E("V1"),
                                                                  E("V3"), E("fixed"))
            if key == "dchurn":
                return "=(%s+(%s/%s-1)*%s)/1000000" % (E("profit"), x, cb, E("R4"))
            if key == "client_margin":
                return "=(%s+(%s/%s-1)*(%s+%s))/1000000" % (E("profit"), x, cb, E("R4"), E("R11"))
            if key == "pay_conv":
                return "=(%s+(%s/%s-1)*%s)/1000000" % (E("profit"), x, cb, E("R10"))
            if key == "dchurn_scen":
                return "=(%s+(%s/%s-1)*%s)/1000000" % (E("profit"), x, cb, E("R11"))
            if key == "pay_new":
                return "=(%s-%s+%s*(%s*(%s-%s)-(%s-%s)))/1000000" % (
                    E("profit"), E("R10"), k_pay(), x, A("ftp"), A("cur_rate"), A("sav_rate"), A("cur_rate"))
            if key == "scoring_red":
                return "=(%s-%s+%s*%s)/1000000" % (E("profit"), E("R14"), x, E("el_new"))
            if key == "card_uplift":
                return "=(%s+(%s/%s-1)*%s)/1000000" % (E("profit"), x, cb, E("R5"))
            if key == "loss_red":
                return "=(%s+(%s/%s-1)*%s)/1000000" % (E("profit"), x, cb, E("R8"))
            if key == "salary":
                fc = {cp: A("fte_cost", "pess"), co: A("fte_cost", "opt")}[x]
                return "=(%s-(%s/%s-1)*%s)/1000000" % (E("profit"), fc, A("fte_cost", "base"), E("staff"))
            raise KeyError(key)
        setc(ws, "F%d" % r, npv_at(cp), FMT_MLN, ref="sensitivity.tornado.%s.npv_pess" % key)
        setc(ws, "G%d" % r, npv_at(co), FMT_MLN, ref="sensitivity.tornado.%s.npv_opt" % key)
        setc(ws, "H%d" % r, "=ABS(G%d-F%d)" % (r, r), FMT_MLN, ref="sensitivity.tornado.%s.swing" % key)
        setc(ws, "I%d" % r, "=F%d-%s" % (r, npv0), FMT_MLN)
        setc(ws, "J%d" % r, "=G%d-%s" % (r, npv0), FMT_MLN)
        r += 1
    last = r - 1
    ch = BarChart()
    ch.type = "bar"
    ch.grouping = "clustered"
    ch.overlap = 100
    ch.title = "Изменение NPV за 3 года от базового, млн ₽"
    ch.height = 8
    ch.width = 20
    ch.add_data(Reference(ws, min_col=9, max_col=10, min_row=6, max_row=last), titles_from_data=True)
    ch.set_categories(Reference(ws, min_col=2, min_row=first, max_row=last))
    ch.y_axis.title = "млн ₽"
    ws.add_chart(ch, "L4")

    r = last + 3
    ws.cell(row=r, column=2, value="При каких значениях проект перестаёт окупаться (остальное — база)").font = Font(bold=True, size=12)
    r += 1
    header_row(ws, r, ["", "Величина", "Значение", "База", "", "", "", "", "", ""])
    r += 1
    be = [
        ("conn_share", "Доля подключивших, при которой NPV за 3 года = 0", FMT_PCT,
         "=%s*%s/(%s-%s)" % (A("conn_share"), E("fixed"), E("Rtot"), E("Vtot")), "=" + A("conn_share")),
        ("conn_share_5y", "То же для NPV за 5 лет", FMT_PCT,
         "=%s*%s/(%s-%s)" % (A("conn_share"), G("fixed"), G("Rtot"), G("Vtot")), "=" + A("conn_share")),
        ("rev_mult", "Во сколько раз должны быть выше все эффекты для NPV за 3 года = 0", "0.00",
         "=%s/%s" % (E("Ctot"), E("Rtot")), 1),
        ("rev_mult_5y", "То же для NPV за 5 лет", "0.00", "=%s/%s" % (G("Ctot"), G("Rtot")), 1),
        ("effect_per_active", "Доход и экономия на активного в 2029 году для NPV за 3 года = 0, ₽", FMT_RUB2,
         "=C%d*%s!E%d" % (r + 2, q(SH_UE), UE_ROWS["Rtot"]), "=%s!E%d" % (q(SH_UE), UE_ROWS["Rtot"])),
        ("active_share", "Доля активных среди подключивших для NPV за 3 года = 0", FMT_PCT,
         "=%s*(%s+%s+%s)/(%s-%s-%s)" % (A("active_share"), E("V1"), E("V3"), E("fixed"), E("Rtot"), E("V2"),
                                        E("V4")),
         "=" + A("active_share")),
        ("dchurn", "Снижение оттока для NPV за 3 года = 0, п. п. в год", "0.0%",
         "=%s*(1-%s/%s)" % (A("dchurn"), E("profit"), E("R4")), "=" + A("dchurn")),
        ("credit_mult", "Во сколько раз должна вырасти конверсия в «мостик» и рассрочку, чтобы кредит один дал NPV = 0",
         "0.0", "=1-%s/(%s+%s)" % (E("profit"), E("R1"), E("R2")), 1),
        ("be_conn_y3", "Годовая безубыточность 2029 года: доля подключивших", FMT_PCT,
         "=%s!E%d" % (q(SH_UE), UE_ROWS["be_conn"]), "=" + A("conn_share")),
        ("pay_be_new", "Сценарий выплаты: доля новых денег, при которой остатки окупаются сами (%s)" % _code("pay_be_new"),
         FMT_PCT, "=" + A("pay_be_new"), "=" + A("pay_new")),
        ("scen_new", "Доля новых денег, при которой NPV сценарного канала за 3 года = 0", FMT_PCT,
         "=((%s-%s)/%s+(%s-%s))/(%s-%s)" % (E("R10"), E("scen_net"), k_pay(), A("sav_rate"), A("cur_rate"), A("ftp"),
                                            A("cur_rate")), "=" + A("pay_new")),
        ("scen_conv", "Перевод после карточки выплаты, при котором NPV сценарного канала за 3 года = 0", FMT_PCT,
         '=IF(%s<=0,"не достигается",MAX(0,%s*(1-%s/%s)))' % (E("R10"), A("pay_conv"), E("scen_net"), E("R10")),
         "=" + A("pay_conv")),
        ("scen_dchurn", "Снижение оттока от сценариев, при котором NPV сценарного канала за 3 года = 0, п. п. в год",
         "0.00%", "=%s*(1-%s/%s)" % (A("dchurn_scen"), E("scen_net"), E("R11")), "=" + A("dchurn_scen")),
    ]
    for key, name, fmt, f, basev in be:
        ws.cell(row=r, column=2, value=name).alignment = WRAP
        setc(ws, "C%d" % r, f, fmt, font=BOLD, ref="sensitivity.break_even.%s" % key)
        setc(ws, "D%d" % r, basev, fmt)
        SENS[key] = "C%d" % r
        r += 1
    r += 1
    ws.cell(row=r, column=2, value="Стресс: базовый сценарий без отдельных драйверов, NPV за 3 года, млн ₽").font = Font(bold=True, size=12)
    r += 1
    stress = [
        ("npv_no_retention", "Без удержания зарплатных клиентов (R4)", "=(%s-%s)/1000000" % (E("profit"), E("R4"))),
        ("npv_no_interchange", "Без интерчейнджа (R5)", "=(%s-%s)/1000000" % (E("profit"), E("R5"))),
        ("npv_no_loss_savings", "Без экономии на потерях по кредитным картам (R8)", "=(%s-%s)/1000000" % (E("profit"), E("R8"))),
        ("npv_no_scenarios", "Без сценарного канала (R10–R14 и C7)", "=%s/1000000" % E("profit_noscen")),
        ("npv_no_scen_retention", "Без удержания от сценариев (R11)", "=(%s-%s)/1000000" % (E("profit"), E("R11"))),
        ("npv_direct_only", "Только прямые драйверы (без R4, R5, R8, R11)",
         "=(%s-%s-%s-%s-%s)/1000000" % (E("profit"), E("R4"), E("R5"), E("R8"), E("R11"))),
    ]
    for key, name, f in stress:
        ws.cell(row=r, column=2, value=name)
        setc(ws, "C%d" % r, f, FMT_MLN, ref="sensitivity.stress.%s" % key)
        r += 1
    for label, col_key, suffix in (("NPV за 3 года, млн ₽", "E", ""), ("NPV за 5 лет (справочно), млн ₽", "G", "_5y")):
        r += 1
        ws.cell(row=r, column=2, value="Сетка: %s — доля подключивших × множитель всех эффектов" % label).font = Font(bold=True, size=12)
        r += 1
        hr = r
        ws.cell(row=hr, column=2, value="Подключение \\ эффекты").font = BOLD
        for j, m in enumerate(M.GRID_MULT):
            c = ws.cell(row=hr, column=3 + j, value=m)
            c.font = BOLD
            c.number_format = "0.00"
            c.fill = HDR_FILL
        for i, cv in enumerate(M.GRID_CONN):
            rr_ = hr + 1 + i
            c = ws.cell(row=rr_, column=2, value=cv)
            c.number_format = "0%"
            c.font = BOLD
            for j in range(len(M.GRID_MULT)):
                mc = get_column_letter(3 + j)
                f = "=($B%d/%s*(%s$%d*%s-%s)-%s)/1000000" % (
                    rr_, A("conn_share"), mc, hr, cref(b, "Rtot", col_key), cref(b, "Vtot", col_key),
                    cref(b, "fixed", col_key))
                setc(ws, "%s%d" % (mc, rr_), f, FMT_MLN, ref="sensitivity.grid%s.%d.%d" % (suffix, i, j))
        r = hr + len(M.GRID_CONN) + 1
    ws.column_dimensions["A"].width = 4
    ws.column_dimensions["B"].width = 58
    for col in "CDEFGHIJ":
        ws.column_dimensions[col].width = 15


UE_ROWS = {}


def ue_layout():
    # Номера строк листа «Юнит-экономика» (совпадают с write_ue).
    r = 5 + 1 + len(M.REV)
    for key in ["Rtot", "Vtot", "contrib", "fixed", "profit"]:
        UE_ROWS[key] = r
        r += 1
    r += 1
    UE_ROWS["be_active"] = r
    UE_ROWS["be_conn"] = r + 1


PILOT_CELL = [
    # (ключ, название, единица, формат, формула(сценарий)); суммы в млн ₽ — ключи из CELL_MLN
    ("clients", "Клиентов в ячейке «сценарии вкл»", "чел.", FMT_INT,
     lambda sc: "=%s*%s*%s" % (A("pilot_n", sc), A("test_share", sc), A("scen_share", sc))),
    ("active", "Активные пользователи календаря в ячейке", "чел.", FMT_INT,
     lambda sc: "=%s*%s" % (A("pilot_active", sc), A("scen_share", sc))),
    ("payday_shows_3m", "Показов карточки «можно отложить» за 3 месяца", "шт.", FMT_INT,
     lambda sc: "=%s*%s*%s*%s*3" % (A("pilot_active", sc), A("scen_share", sc), A("payouts_pm", sc),
                                    A("pay_cover", sc))),
    ("transfers_3m", "Переводов на накопительный счёт за 3 месяца", "шт.", FMT_INT,
     lambda sc: "=%s*%s*%s*%s*3*%s" % (A("pilot_active", sc), A("scen_share", sc), A("payouts_pm", sc),
                                       A("pay_cover", sc), A("pay_conv", sc))),
    ("balance_per_active", "Прирост остатков на активного пользователя ячейки, установившийся режим (%s)"
     % _code("pay_bal"), "₽", FMT_RUB2, lambda sc: "=" + A("pay_bal", sc)),
    ("balance_cell", "Прирост остатков по ячейке, установившийся режим", "млн ₽", "#,##0.00",
     lambda sc: "=%s*%s*%s/1000000" % (A("pilot_active", sc), A("scen_share", sc), A("pay_bal", sc))),
    ("balance_itt_per_client", "То же на клиента ячейки по ITT (все клиенты ячейки, метрика SC12)", "₽", FMT_RUB2,
     lambda sc: "=%s*%s*%s/(%s*%s*%s)" % (A("pilot_active", sc), A("scen_share", sc), A("pay_bal", sc),
                                         A("pilot_n", sc), A("test_share", sc), A("scen_share", sc))),
    ("client_interest_3m", "Проценты клиентам ячейки на отложенном за 3 месяца, установившийся режим", "₽", FMT_RUB,
     lambda sc: "=%s*%s*%s*%s*3/12" % (A("pilot_active", sc), A("scen_share", sc), A("pay_bal", sc),
                                       A("sav_rate", sc))),
    ("purchase_calcs_3m", "Расчётов «Планирую покупку» за 3 месяца", "шт.", FMT_INT,
     lambda sc: "=%s*%s*%s/12*3" % (A("pilot_active", sc), A("scen_share", sc), A("p_purch", sc))),
    ("credit_issues_3m", "Выдач карт и рассрочек из расчёта покупки за 3 месяца", "шт.", "0.0",
     lambda sc: "=%s*%s*%s*3" % (A("pilot_active", sc), A("scen_share", sc), A("purch_pm", sc))),
    ("cards_before_monet", "Карт из расчёта покупки до решения о монетизации (когорта SC15; вывод — от 50 карт)",
     "шт.", "0.0",
     lambda sc: "=SUMPRODUCT(%s,%s)*%s*%s" % (crange(sc, "act_scen_credit"), crange(sc, "pre_monet"),
                                             A("purch_pm", sc), A("card_share", sc))),
    ("cost_before_scale", "Затраты сценарного канала до начала раскатки (C7)", "млн ₽", FMT_MLN,
     lambda sc: "=SUMPRODUCT(%s,%s)/1000000" % (crange(sc, "C7"), crange(sc, "pre_scale"))),
    ("cost_pilot_phase", "из них с начала пилота до раскатки", "млн ₽", FMT_MLN,
     lambda sc: "=SUMPRODUCT(%s,%s)/1000000" % (crange(sc, "C7"), crange(sc, "in_pilot"))),
    ("rev_pilot_phase", "Доход сценарного канала с начала пилота до раскатки (R10–R14)", "млн ₽", "#,##0.00;[Red]-#,##0.00",
     lambda sc: "=(SUMPRODUCT(%s,%s)+SUMPRODUCT(%s,%s))/1000000" % (crange(sc, "scen_net"), crange(sc, "in_pilot"),
                                                                    crange(sc, "C7"), crange(sc, "in_pilot"))),
]
CELL_MLN = {"balance_cell", "cost_before_scale", "cost_pilot_phase", "rev_pilot_phase"}


def write_pilot(ws):
    b = "base"
    ws["A1"] = "Пилот: сколько стоит, что даёт и при какой конверсии проект окупается"
    ws["A1"].font = TITLE
    ws["A2"] = ("Пилот — 12 недель на зарплатных клиентах банка-партнёра, тест и контроль поровну; внутри теста — "
                "ячейки «сценарии вкл» и «сценарии выкл» поровну. Затем 6 месяцев наблюдения кредитной когорты до "
                "решения о монетизации. Денежные суммы — млн ₽, если не указано иное.")
    ws["A2"].alignment = WRAP
    ws.merge_cells("A2:F2")
    ws.row_dimensions[2].height = 44
    header_row(ws, 4, ["", "Показатель", "Ед.", P.SCEN_RU["pess"], P.SCEN_RU["base"], P.SCEN_RU["opt"]])
    rows = [
        ("clients", "Клиентов в пилоте (тест + контроль)", "чел.", FMT_INT, lambda sc: "=" + A("pilot_n", sc)),
        ("test", "Тестовая группа", "чел.", FMT_INT, lambda sc: "=%s*%s" % (A("pilot_n", sc), A("test_share", sc))),
        ("test_conn", "Подключат календарь в тестовой группе", "чел.", FMT_INT,
         lambda sc: "=%s*%s*%s" % (A("pilot_n", sc), A("test_share", sc), A("conn_share", sc))),
        ("test_active", "Активные пользователи в тестовой группе", "чел.", FMT_INT,
         lambda sc: "=" + A("pilot_active", sc)),
        ("pilot_frac", "Доля зарплатных MAU в тестовой группе", "доля", "0.00%",
         lambda sc: "=" + A("pilot_frac", sc)),
        ("m_pilot", "Месяц начала пилота", "мес.", "0", lambda sc: "=" + A("m_pilot", sc)),
        ("gate_month", "Месяц гейта: конец пилота и итоговый отчёт", "мес.", "0",
         lambda sc: "=%s+3" % A("m_pilot", sc)),
        ("m_scale", "Месяц начала раскатки", "мес.", "0", lambda sc: "=" + A("m_scale", sc)),
        ("m_monet", "Месяц решения о монетизации: кредитные варианты для всех", "мес.", "0",
         lambda sc: "=" + A("m_monet", sc)),
        ("cost_before_scale", "Затраты до начала раскатки (MVP, пилот, наблюдение)", "млн ₽", FMT_MLN,
         lambda sc: "=SUMPRODUCT(%s,%s)/1000000" % (crange(sc, "Ctot"), crange(sc, "pre_scale"))),
        ("cost_pilot_phase", "из них с начала пилота до раскатки", "млн ₽", FMT_MLN,
         lambda sc: "=SUMPRODUCT(%s,%s)/1000000" % (crange(sc, "Ctot"), crange(sc, "in_pilot"))),
        ("rev_pilot_phase", "Доход и экономия с начала пилота до раскатки", "млн ₽", FMT_MLN,
         lambda sc: "=SUMPRODUCT(%s,%s)/1000000" % (crange(sc, "Rtot"), crange(sc, "in_pilot"))),
        ("loss_stop_gate", "Потери, если остановиться на гейте пилота", "млн ₽", FMT_MLN,
         lambda sc: "=-INDEX(%s,1,%s+3)/1000000" % (crange(sc, "cum"), A("m_pilot", sc))),
        ("loss_stop_decision", "Потери, если отказаться от раскатки после наблюдения когорты", "млн ₽", FMT_MLN,
         lambda sc: "=-INDEX(%s,1,%s-1)/1000000" % (crange(sc, "cum"), A("m_scale", sc))),
    ]
    r = 5
    for key, name, unit, fmt, fn in rows:
        ws.cell(row=r, column=2, value=name).alignment = WRAP
        ws.cell(row=r, column=3, value=unit)
        for i, sc in enumerate(P.SCEN):
            setc(ws, "%s%d" % ("DEF"[i], r), fn(sc), fmt, ref="pilot.%s.%s" % (sc, key))
        r += 1
    r += 1
    ws.cell(row=r, column=2, value="Ячейка «сценарии вкл»: 12 недель ≈ 3 месяца, разница «вкл − выкл»").font = Font(
        bold=True, size=12)
    r += 1
    header_row(ws, r, ["", "Показатель", "Ед.", P.SCEN_RU["pess"], P.SCEN_RU["base"], P.SCEN_RU["opt"]])
    r += 1
    for key, name, unit, fmt, fn in PILOT_CELL:
        ws.cell(row=r, column=2, value=name).alignment = WRAP
        ws.cell(row=r, column=3, value=unit)
        for i, sc in enumerate(P.SCEN):
            setc(ws, "%s%d" % ("DEF"[i], r), fn(sc), fmt, ref="pilot_cell.%s.%s" % (sc, key))
        r += 1
    r += 1
    ws.cell(row=r, column=2, value="Безубыточность по конверсии (базовый сценарий)").font = Font(bold=True, size=12)
    r += 1
    be = [
        ("Подключение за первый месяц — гипотеза пилота A1", "=" + A("conn_share"), FMT_PCT),
        ("Подключение, при котором NPV за 3 года = 0", "=%s!%s" % (q(SH_SENS), SENS["conn_share"]), FMT_PCT),
        ("Подключение, при котором NPV за 5 лет = 0", "=%s!%s" % (q(SH_SENS), SENS["conn_share_5y"]), FMT_PCT),
        ("Подключение для годовой безубыточности в 2029 году", "=%s!%s" % (q(SH_SENS), SENS["be_conn_y3"]), FMT_PCT),
        ("Доля активных среди подключивших для NPV за 3 года = 0", "=%s!%s" % (q(SH_SENS), SENS["active_share"]), FMT_PCT),
        ("Во сколько раз должна вырасти конверсия в кредит, чтобы кредит один окупил проект",
         "=%s!%s" % (q(SH_SENS), SENS["credit_mult"]), "0.0"),
        ("Сценарий выплаты: перевод после карточки — гипотеза пилота (%s)" % _code("pay_conv"), "=" + A("pay_conv"),
         FMT_PCT),
        ("Перевод после карточки, при котором NPV сценарного канала за 3 года = 0",
         "=%s!%s" % (q(SH_SENS), SENS["scen_conv"]), FMT_PCT),
        ("Доля новых денег в остатках — допущение (%s)" % _code("pay_new"), "=" + A("pay_new"), FMT_PCT),
        ("Доля новых денег, при которой остатки сценария выплаты окупаются сами (%s)" % _code("pay_be_new"),
         "=%s!%s" % (q(SH_SENS), SENS["pay_be_new"]), FMT_PCT),
        ("Доля новых денег, при которой NPV сценарного канала за 3 года = 0",
         "=%s!%s" % (q(SH_SENS), SENS["scen_new"]), FMT_PCT),
        ("Снижение оттока от сценариев, при котором NPV сценарного канала за 3 года = 0",
         "=%s!%s" % (q(SH_SENS), SENS["scen_dchurn"]), "0.00%"),
    ]
    for name, f, fmt in be:
        ws.cell(row=r, column=2, value=name).alignment = WRAP
        setc(ws, "E%d" % r, f, fmt, font=BOLD)
        r += 1
    r += 1
    ws.cell(row=r, column=2, value=("NPV сценарного канала за 3 года, млн ₽: доля новых денег (строки) × перевод после "
                                    "карточки выплаты (столбцы), остальное — база")).font = Font(bold=True, size=12)
    r += 1
    hr = r
    ws.cell(row=hr, column=2, value="Новые деньги \\ перевод").font = BOLD
    for j, c in enumerate(M.GRID_PCONV):
        cell = ws.cell(row=hr, column=3 + j, value=c)
        cell.font = BOLD
        cell.number_format = "0%"
        cell.fill = HDR_FILL
    for i, n_ in enumerate(M.GRID_NEW):
        rr_ = hr + 1 + i
        cell = ws.cell(row=rr_, column=2, value=n_)
        cell.number_format = "0%"
        cell.font = BOLD
        for j in range(len(M.GRID_PCONV)):
            mc = get_column_letter(3 + j)
            f = "=(%s-%s+%s*($B%d*(%s-%s)-(%s-%s))*%s$%d/%s)/1000000" % (
                cref(b, "scen_net", "E"), cref(b, "R10", "E"), k_pay(), rr_, A("ftp"), A("cur_rate"),
                A("sav_rate"), A("cur_rate"), mc, hr, A("pay_conv"))
            setc(ws, "%s%d" % (mc, rr_), f, FMT_MLN, ref="pilot_grid.%d.%d" % (i, j))
    r = hr + len(M.GRID_NEW) + 2
    ws.cell(row=r, column=2, value="Что проверит пилот").font = Font(bold=True, size=12)
    r += 1
    header_row(ws, r, ["", "Драйвер модели", "Величины", "Метрики пилота", "", ""])
    r += 1
    for name, codes, metrics in PILOT_CHECKS:
        ws.cell(row=r, column=2, value=name).alignment = WRAP
        ws.cell(row=r, column=3, value=codes).alignment = WRAP
        ws.cell(row=r, column=4, value=metrics).alignment = WRAP
        ws.merge_cells(start_row=r, start_column=4, end_row=r, end_column=6)
        ws.row_dimensions[r].height = 44
        r += 1
    ws.column_dimensions["A"].width = 3
    ws.column_dimensions["B"].width = 58
    ws.column_dimensions["C"].width = 14
    for col in "DEF":
        ws.column_dimensions[col].width = 17


def _codes(*keys):
    return ", ".join(_code(k) for k in keys)


PILOT_CHECKS = [
    ("Подключение и активность", "Б4, Б5", "A1 подключение; R1 удержание календаря через 4 и 8 недель"),
    ("Кредит в момент нехватки — с риском и фондированием", "К3, К11, К18",
     "B1, B2 конверсия; B3 риск когорты до MOB 6; B4 «мостик» погашен к выплате; B14, B15 вклад портфеля и каннибализация"),
    ("Накопительные цели", "Н1, Н4", "B8 конверсия в цель; B9 инкрементальные остатки; V8 проценты клиенту"),
    ("Удержание зарплатных клиентов", "У2", "R2 отток теста против контроля через 6 месяцев"),
    ("Траты по карте банка", "Т2, Т3", "B17 карточный оборот; доход учитываем, только если B17 больше нуля"),
    ("Партнёрские офферы", "П2–П6", "B11 CTR, B12 оформления, B13 доход на 1 000 показов"),
    ("Просрочка и обращения", "Э6, Э8, Э9", "V2 срывы и просрочки; B18 раннее взыскание и обращения"),
    ("Импорт выписки другого банка", "В1, В2", "I1 запросы выписки; I5 сквозная конверсия; I8 повторный импорт"),
    ("Ценность для клиента", "Ц2, Ц5", "V3 цена разрыва; V4 внешние займы; V5 отменённые подписки"),
    ("Сценарий выплаты: остатки на накопительных счетах",
     _codes("pay_cover", "pay_conv", "pay_share", "pay_hold", "pay_new"),
     "SC1 показ карточки; SC6 (а) переводы; SC12 остатки на сберегательных продуктах «вкл − выкл»; SC13 возвраты на "
     "карту; SC14 разрывы после перевода; доля новых денег — прирост всех остатков, включая карту, «вкл − выкл»"),
    ("Расчёт покупки: кредитная карта и рассрочка",
     _codes("p_purch", "p_credit_ok", "c_deeplink", "approve", "card_revolve", "card_cor"),
     "SC2 расчёты; SC7 доступность кредитного варианта; SC5 переходы к условиям; SC6 (в) выдачи; SC15 погашение по "
     "плану; SC16 просрочка; SC17 нагрузка; ΔП «вкл − выкл»; B2 по ячейкам (пара 19)"),
    ("Скоринг по признакам календаря", _codes("scoring_red"),
     "B6 покрытие признаками; B7 прирост качества модели при том же риске — ретро-тест риск-подразделения после пилота"),
    ("Удержание от сценариев", _codes("dchurn_scen"),
     "R2 по ячейкам «вкл − выкл» при раскатке с сохранённой ячейкой «выкл»; в пилоте — только направление"),
]


def write_sources(ws):
    ws["A1"] = "Источники"
    ws["A1"].font = TITLE
    ws["A2"] = ("Все ссылки открыты и проверены; дата — в столбце «Проверено»: %s или %s (источники сценарного "
                "канала и решение о ключевой ставке)." % (P.CHECKED, P.CHECKED_NEW))
    header_row(ws, 4, ["№", "Источник", "Сайт (ссылка)", "Где используется", "Проверено"])
    r = 5
    for i, (key, (title, url)) in enumerate(P.SRC.items(), 1):
        used = ", ".join([p["code"] for p in P.P if p["src"] == key] + P.SRC_EXTRA.get(key, []))
        ws.cell(row=r, column=1, value=i)
        ws.cell(row=r, column=2, value=title).alignment = WRAP
        c = ws.cell(row=r, column=3, value=re.sub(r"^https?://(www\.)?", "", url).split("/")[0])
        c.hyperlink = url
        c.font = Font(color="1F4E9E", underline="single")
        ws.cell(row=r, column=4, value=used)
        ws.cell(row=r, column=5, value=P.checked(key))
        r += 1
    ws.column_dimensions["A"].width = 4
    ws.column_dimensions["B"].width = 70
    ws.column_dimensions["C"].width = 22
    ws.column_dimensions["D"].width = 22
    ws.column_dimensions["E"].width = 12


def write_readme(ws):
    ws["A1"] = "Финансовая модель Финкалендаря — как читать"
    ws["A1"].font = TITLE
    lines = [
        "Взгляд банка, в приложении которого работает календарь. База — банк из топ-10: 27 млн MAU, 36 % из них — зарплатные клиенты (оценка рынка, сценарий 2). Банк-лидер — только оценка масштаба.",
        "Месяц 1 — январь 2027. P&L, ROI и NPV — за 3 года (2027–2029); срок окупаемости ищем на 60 месяцах, годы 4–5 — продление тех же допущений. Все суммы — до налога на прибыль, без остаточной стоимости.",
        "Доход и экономия — инкрементальный эффект: тест против контроля, за вычетом фондирования, стоимости риска и каннибализации. Кредит — только при прогнозе нехватки или крупного платежа, рядом с бесплатной альтернативой; данные импортированных выписок в кредитные решения без отдельного согласия не попадают и кредитное предложение не увеличивают (правило И-4).",
        "Сценарии «что будет, если…» — канал продуктов банка: доход R10–R14 и затраты C7 — разница ячеек «сценарии вкл» − «сценарии выкл»; остальные драйверы — эффект календаря без сценариев. Блок «Было → стало» на листе «ROI и окупаемость» сравнивает версию 22.11.2026, модель без сценарного канала и модель со сценарным каналом.",
        "Листы: «Допущения» — все входные величины со статусом и источником (синие можно менять); «Юнит-экономика» — на активного пользователя в год; «Сценарии»; «P&L 3 года»; «ROI и окупаемость»; «Чувствительность» — торнадо, точки безубыточности, сетка NPV; «Пилот» — в том числе ячейка сценариев; «Источники»; «Расчёт — …» — помесячные формулы.",
        "Пересчёт: книга считается формулами при открытии. Числа сверены с независимым пересчётом кода модели, с JSON и с текстом отчёта.",
    ]
    r = 3
    for line in lines:
        ws.cell(row=r, column=1, value=line).alignment = WRAP
        ws.merge_cells(start_row=r, start_column=1, end_row=r, end_column=8)
        ws.row_dimensions[r].height = 46
        r += 1
    r += 1
    ws.cell(row=r, column=1, value="Главное (базовый сценарий, банк из топ-10)").font = Font(bold=True, size=12)
    r += 1
    key = [
        ("NPV за 3 года, млн ₽", "=%s!E%d" % (q(SH_SCEN), SCEN_ROWS["npv_3y_mln_rub"]), FMT_MLN),
        ("ROI за 3 года", "=%s!E%d" % (q(SH_SCEN), SCEN_ROWS["roi_3y"]), FMT_PCT),
        ("Срок окупаемости, месяц", "=%s!E%d" % (q(SH_SCEN), SCEN_ROWS["payback_month"]), "0"),
        ("Потери, если остановиться на гейте пилота, млн ₽", "=%s!E%d" % (q(SH_SCEN), SCEN_ROWS["loss_stop_gate_mln_rub"]), FMT_MLN),
        ("Подключение, при котором NPV за 3 года = 0", "=%s!%s" % (q(SH_SENS), SENS["conn_share"]), FMT_PCT),
        ("Вклад сценарного канала в NPV за 3 года, млн ₽", "=%s!E%d" % (q(SH_SCEN), SCEN_ROWS["scen_npv_3y_mln_rub"]), FMT_MLN),
        ("NPV за 3 года в версии 22.11.2026, млн ₽", "=" + REFS["before_after.v1.npv"], FMT_MLN),
        ("NPV за 3 года у банка-лидера, млн ₽", "=%s!G8" % q(SH_ROI), FMT_MLN),
    ]
    for name, f, fmt in key:
        ws.cell(row=r, column=1, value=name)
        ws.merge_cells(start_row=r, start_column=1, end_row=r, end_column=4)
        c = ws.cell(row=r, column=5, value=f)
        c.number_format = fmt
        c.font = BOLD
        r += 1
    ws.column_dimensions["A"].width = 16
    for col in "BCDEFGH":
        ws.column_dimensions[col].width = 16


SCEN_ROWS = {}
SCEN_INPUTS = [("conn_share", FMT_PCT), ("active_share", FMT_PCT), ("m_scale", "0"), ("ramp", "0"),
               ("dchurn", "0.0%"), ("client_margin", FMT_RUB), ("uplift_cal", "0.0%"), ("uplift_mcc", "0.0%"),
               ("loss_red", "0.0%"), ("cannib", "0.00"), ("salary", FMT_RUB),
               ("pay_conv", "0%"), ("pay_new", "0%"), ("sav_rate", "0.00%"), ("dchurn_scen", "0.00%"),
               ("card_revolve", "0%"), ("scoring_red", "0%")]
SCEN_OUTS = ["act_y3", "revenue_3y_mln_rub", "costs_3y_mln_rub", "profit_3y_mln_rub", "roi_3y",
             "npv_3y_mln_rub", "payback_month", "npv_5y_mln_rub", "peak_funding_mln_rub",
             "loss_stop_gate_mln_rub", "scen_npv_3y_mln_rub", "scen_npv_5y_mln_rub", "npv_noscen_3y_mln_rub",
             "npv_v1_3y_mln_rub", "scen_issues_y3", "scen_transfers_y3", "scen_balance_end_y3_mln_rub"]


def scen_layout():
    # Номера строк листа «Сценарии» (совпадают с write_scenarios).
    r = 6 + len(SCEN_INPUTS) + 1 + 1
    for key in SCEN_OUTS:
        SCEN_ROWS[key] = r
        r += 1


# --------------------------------------------------------------- значения в книгу
def inject_cached_values(path, values):
    """Дописывает в XML листов вычисленные значения формул, чтобы книга показывала
    числа и в программах, которые не пересчитывают формулы при открытии."""
    z = zipfile.ZipFile(path)
    files = {n: z.read(n) for n in z.namelist()}
    z.close()
    wbxml = files["xl/workbook.xml"].decode("utf-8")
    rels = files["xl/_rels/workbook.xml.rels"].decode("utf-8")
    rid_target = dict(re.findall(r'Id="(rId\d+)"[^>]*Target="([^"]+)"', rels))
    rid_target.update({a: b for b, a in re.findall(r'Target="([^"]+)"[^>]*Id="(rId\d+)"', rels)})
    sheet_file = {}
    for name, rid in re.findall(r'<sheet [^>]*name="([^"]+)"[^>]*r:id="(rId\d+)"', wbxml):
        name = name.replace("&amp;", "&").replace("&quot;", '"').replace("&lt;", "<").replace("&gt;", ">")
        target = rid_target[rid]
        target = target.lstrip("/")
        if not target.startswith("xl/"):
            target = "xl/" + target
        sheet_file[name] = target
    from openpyxl.utils import column_index_from_string
    by_sheet = {}
    for (sh, col, row), v in values.items():
        by_sheet.setdefault(sh, {})["%s%d" % (get_column_letter(col), row)] = v
    pat = re.compile(r'<c r="([A-Z]+\d+)"([^>]*)><f>(.*?)</f><v\s*/?>(?:</v>)?</c>', re.S)
    total = 0
    for sh, fname in sheet_file.items():
        vals = by_sheet.get(sh, {})
        xml = files[fname].decode("utf-8")

        def rep(m):
            nonlocal total
            ref, attrs, f = m.group(1), m.group(2), m.group(3)
            v = vals.get(ref)
            attrs = re.sub(r'\s+t="[^"]*"', "", attrs)
            if v is None:
                return '<c r="%s"%s><f>%s</f></c>' % (ref, attrs, f)
            total += 1
            if isinstance(v, xlsx_eval.XlError):
                return '<c r="%s"%s t="e"><f>%s</f><v>%s</v></c>' % (ref, attrs, f, escape(v.code))
            if isinstance(v, bool):
                return '<c r="%s"%s t="b"><f>%s</f><v>%d</v></c>' % (ref, attrs, f, 1 if v else 0)
            if isinstance(v, str):
                return '<c r="%s"%s t="str"><f>%s</f><v>%s</v></c>' % (ref, attrs, f, escape(v))
            return '<c r="%s"%s><f>%s</f><v>%s</v></c>' % (ref, attrs, f, repr(float(v)))
        xml2 = pat.sub(rep, xml)
        files[fname] = xml2.encode("utf-8")
    tmp = path + ".tmp"
    with zipfile.ZipFile(tmp, "w", zipfile.ZIP_DEFLATED) as out:
        for n, data in files.items():
            out.writestr(n, data)
    os.replace(tmp, path)
    _ = column_index_from_string
    return total


# --------------------------------------------------------------- JSON
def mln(x):
    return None if x is None else x / 1e6


BA_JSON = {"npv": "npv_3y_mln_rub", "roi": "roi_3y", "payback": "payback_month", "npv_5y": "npv_5y_mln_rub",
           "loss_stop_gate": "loss_if_stopped_at_gate_mln_rub", "be_conn": "break_even_connection_share_3y",
           "leader_npv": "leader_npv_3y_mln_rub", "unit_profit": "unit_profit_2029_rub"}
BA_MONEY = {"npv", "npv_5y", "loss_stop_gate", "leader_npv"}
CELL_JSON = {k: (k + "_mln_rub" if k in CELL_MLN else k) for k, *_ in PILOT_CELL}
UE_SCEN_KEYS = [k for k, *_ in UE_SCEN]


def build_data(res, sens_rows, be, grid3, grid5, lead, ba, grid_sc):
    data = {
        "meta": {
            "title": "Финансовая модель Финкалендаря",
            "version": "MVP v3, ноябрь 2026",
            "previous_version": "22.11.2026",
            "author": "команда проекта",
            "checked": P.CHECKED,
            "checked_new": P.CHECKED_NEW,
            "perspective": "банк, в приложении которого работает календарь",
            "base_bank": "банк из топ-10: 27 млн MAU, 36 % — зарплатные клиенты (оценка рынка, сценарий 2)",
            "currency": "RUB",
            "money_unit": "млн ₽, до налога на прибыль, если не указано иное",
            "start_month": "2027-01",
            "horizon_months_pl_roi_npv": M.H,
            "horizon_months_payback": M.N,
            "discount_rate": P.BY_KEY["disc_rate"]["values"][1],
            "workbook": "finmodel.xlsx",
            "report": "finmodel.md",
        },
        "summary": {},
        "before_after": {},
        "scenarios": {},
        "sensitivity": {},
        "leader_scale": {},
        "assumptions": [],
        "sources": [],
        "not_included": NOT_INCLUDED,
        "xlsx_refs": {},
    }
    for sc in P.SCEN:
        r = res[sc]
        yrs = r["years"]
        d = r["d"]
        sc_ = r["scen"]
        cell = r["pilot"]["cell"]
        ent = {
            "name": P.SCEN_RU[sc],
            "key_inputs": {k: P.inputs(sc)[k] for k, _ in SCEN_INPUTS},
            "revenue_by_year_mln_rub": {M.REV_KEYS[k]: [mln(x) for x in yrs[k][:3]] for k in M.REV},
            "revenue_total_by_year_mln_rub": [mln(x) for x in yrs["Rtot"][:3]],
            "costs_by_year_mln_rub": {M.COST_KEYS[k]: [mln(x) for x in yrs[k][:3]] for k in M.COST},
            "costs_total_by_year_mln_rub": [mln(x) for x in yrs["Ctot"][:3]],
            "profit_by_year_mln_rub": [mln(x) for x in yrs["profit"][:3]],
            "cumulative_cash_flow_end_of_year_mln_rub": [mln(x) for x in r["cum_end_year"][:3]],
            "extension_2030_2031": {
                "revenue_total_mln_rub": [mln(x) for x in yrs["Rtot"][3:]],
                "costs_total_mln_rub": [mln(x) for x in yrs["Ctot"][3:]],
                "profit_mln_rub": [mln(x) for x in yrs["profit"][3:]],
                "cumulative_cash_flow_end_of_year_mln_rub": [mln(x) for x in r["cum_end_year"][3:]],
            },
            "totals_3y_mln_rub": {"revenue": mln(r["total_rev"]), "costs": mln(r["total_cost"]),
                                  "profit": mln(r["profit_3y"])},
            "roi_3y": r["roi"],
            "npv_3y_mln_rub": mln(r["npv"]),
            "npv_5y_mln_rub": mln(r["npv_5y"]),
            "payback_month": r["payback"],
            "payback_label": payback_label(r["payback"]),
            "peak_funding_mln_rub": mln(r["peak"]),
            "connected_end_of_year": r["conn_end_year"][:3],
            "active_users_avg_by_year": r["act_avg_year"][:3],
            "unit_economics_2029_rub_per_active_user": {
                "active_users_avg": r["ue"]["act"],
                "revenue_by_driver": {M.REV_KEYS[k]: r["ue"][k] for k in M.REV},
                "revenue_total": r["ue"]["Rtot"],
                "variable_costs": r["ue"]["Vtot"],
                "contribution": r["ue"]["contrib"],
                "fixed_costs": r["ue"]["fixed"],
                "profit": r["ue"]["profit"],
                "scenario_channel_net": r["ue"]["scen_net"],
                "break_even_active_users": r["ue"]["be_active"],
                "break_even_connection_share": r["ue"]["be_conn"],
            },
            "client_value_rub_per_active_user_year": {
                "avoided_mfo_loans": r["cv"]["mfo"],
                "interest_on_savings_goals": r["cv"]["goal_interest"],
                "cancelled_subscriptions": r["cv"]["subs"],
                "interest_paid_on_bridge_and_installment": r["cv"]["credit_paid"],
                "interest_on_payday_savings": r["cv"]["payday_interest"],
                "interest_paid_on_purchase_credit": r["cv"]["scen_credit_paid"],
                "net": r["cv"]["net"],
                "total_2029_mln_rub": mln(r["cv"]["total_y3"]),
            },
            "scenario_channel": {
                "npv_3y_mln_rub": mln(sc_["npv"]),
                "npv_5y_mln_rub": mln(sc_["npv_5y"]),
                "npv_3y_by_driver_mln_rub": dict(
                    [(M.REV_KEYS[k], mln(sc_["by"][k])) for k in M.SCEN_REV]
                    + [(M.COST_KEYS["C7"], mln(sc_["by"]["C7"]))]),
                "net_by_year_mln_rub": [mln(x) for x in sc_["years"]["scen_net"]],
                "revenue_3y_mln_rub": mln(sc_["rev_3y"]),
                "costs_3y_mln_rub": mln(sc_["cost_3y"]),
                "credit_issues_2029": sc_["issues_y3"],
                "payday_transfers_2029": sc_["transfers_y3"],
                "balance_end_2029_mln_rub": mln(sc_["balance_end_y3"]),
                "npv_without_channel_3y_mln_rub": mln(r["npv_by"]["profit_noscen"]),
                "npv_previous_version_3y_mln_rub": mln(r["npv_by"]["profit_v1"]),
                "unit": {
                    "scen_net": r["ue"]["scen_net"],
                    "pay_bal": d["pay_bal"],
                    "pay_margin": d["pay_margin"],
                    "pay_be_new": d["pay_be_new"],
                    "issues_per_1000": d["purch_pm"] * 12 * 1000,
                    "card_margin": d["card_margin"],
                    "inst_s_margin": d["inst_s_margin"],
                    "scen_el": d["scen_el"],
                },
            },
            "pilot": {
                "clients": r["pilot"]["clients"],
                "test_group": r["pilot"]["test"],
                "test_connected": r["pilot"]["test_conn"],
                "test_active": r["pilot"]["test_active"],
                "test_share_of_salary_mau": r["pilot"]["pilot_frac"],
                "start_month": r["pilot"]["m_pilot"],
                "gate_month": r["pilot"]["gate_month"],
                "scale_start_month": r["pilot"]["m_scale"],
                "monetization_month": r["pilot"]["m_monet"],
                "costs_before_scale_mln_rub": mln(r["pilot"]["cost_before_scale"]),
                "costs_pilot_to_scale_mln_rub": mln(r["pilot"]["cost_pilot_phase"]),
                "revenue_pilot_to_scale_mln_rub": mln(r["pilot"]["rev_pilot_phase"]),
                "loss_if_stopped_at_gate_mln_rub": mln(r["pilot"]["loss_stop_gate"]),
                "loss_if_not_scaled_after_cohort_mln_rub": mln(r["pilot"]["loss_stop_decision"]),
                "scenario_cell": {CELL_JSON[k]: (mln(cell[k]) if k in CELL_MLN else cell[k]) for k in CELL_JSON},
            },
        }
        data["scenarios"][sc] = ent
    b = data["scenarios"]["base"]
    data["summary"] = {
        "npv_3y_mln_rub": b["npv_3y_mln_rub"],
        "roi_3y": b["roi_3y"],
        "payback_month": b["payback_month"],
        "payback_label": b["payback_label"],
        "npv_5y_mln_rub": b["npv_5y_mln_rub"],
        "loss_if_stopped_at_gate_mln_rub": b["pilot"]["loss_if_stopped_at_gate_mln_rub"],
        "loss_if_not_scaled_after_cohort_mln_rub": b["pilot"]["loss_if_not_scaled_after_cohort_mln_rub"],
        "break_even_connection_share_3y": be["conn_share"],
        "break_even_connection_share_5y": be["conn_share_5y"],
        "break_even_connection_share_2029_annual": be["be_conn_y3"],
        "leader_npv_3y_mln_rub": mln(lead["npv"]),
        "leader_payback_month": lead["payback"],
        "unit_profit_2029_rub_per_active_user": b["unit_economics_2029_rub_per_active_user"]["profit"],
        "credit_conversion_multiplier_to_pay_back_alone": be["credit_mult"],
        "scenario_channel_npv_3y_mln_rub": b["scenario_channel"]["npv_3y_mln_rub"],
        "scenario_channel_npv_3y_mln_rub_pess_opt": [S_["scenario_channel"]["npv_3y_mln_rub"]
                                                     for S_ in (data["scenarios"]["pess"], data["scenarios"]["opt"])],
        "npv_without_scenarios_3y_mln_rub": b["scenario_channel"]["npv_without_channel_3y_mln_rub"],
        "npv_previous_version_3y_mln_rub": mln(ba["v1"]["npv"]),
        "payday_break_even_new_money_share": be["pay_be_new"],
        "scenario_channel_break_even_new_money_share": be["scen_new"],
    }
    data["before_after"] = {
        "labels": {k: name for k, name in BA_COLS},
        "rows": {k: name for k, name, *_ in BA_ROWS},
    }
    for col, _ in BA_COLS:
        data["before_after"][col] = {BA_JSON[k]: (mln(ba[col][k]) if k in BA_MONEY else ba[col][k])
                                     for k, *_ in BA_ROWS}
    data["before_after"]["delta_labels"] = {k: name for k, name, _, _ in BA_DELTAS}
    pairs = {"delta_i4": ("noscen", "v1"), "delta_scen": ("now", "noscen"), "delta": ("now", "v1")}
    for dkey, (c1, c0) in pairs.items():
        delta = {}
        for k, *_ in BA_ROWS:
            a_, b_ = data["before_after"][c0][BA_JSON[k]], data["before_after"][c1][BA_JSON[k]]
            delta[BA_JSON[k]] = None if a_ is None or b_ is None else b_ - a_
        data["before_after"][dkey] = delta
    data["sensitivity"] = {
        "base_npv_3y_mln_rub": b["npv_3y_mln_rub"],
        "tornado": [{
            "parameter": row["key"],
            "name": row["name"],
            "values": {"pess": row["pess"], "base": row["base"], "opt": row["opt"]},
            "npv_3y_mln_rub": {"pess": mln(row["npv_pess"]), "opt": mln(row["npv_opt"])},
            "swing_mln_rub": mln(row["swing"]),
        } for row in sens_rows],
        "break_even": {
            "connection_share_npv3_zero": be["conn_share"],
            "connection_share_npv5_zero": be["conn_share_5y"],
            "effect_multiplier_npv3_zero": be["rev_mult"],
            "effect_multiplier_npv5_zero": be["rev_mult_5y"],
            "effect_per_active_user_2029_rub_npv3_zero": be["effect_per_active"],
            "active_share_npv3_zero": be["active_share"],
            "churn_reduction_pp_npv3_zero": be["dchurn"],
            "credit_conversion_multiplier_npv3_zero": be["credit_mult"],
            "connection_share_annual_break_even_2029": be["be_conn_y3"],
            "payday_new_money_share_break_even": be["pay_be_new"],
            "scenario_channel_new_money_share_npv3_zero": be["scen_new"],
            "scenario_channel_payday_conversion_npv3_zero": be["scen_conv"],
            "scenario_channel_churn_reduction_pp_npv3_zero": be["scen_dchurn"],
        },
        "stress_npv_3y_mln_rub": {
            "without_retention": mln(be["npv_no_retention"]),
            "without_interchange": mln(be["npv_no_interchange"]),
            "without_credit_card_loss_savings": mln(be["npv_no_loss_savings"]),
            "without_scenario_channel": mln(be["npv_no_scenarios"]),
            "without_scenario_retention": mln(be["npv_no_scen_retention"]),
            "direct_drivers_only": mln(be["npv_direct_only"]),
        },
        "grid_npv_3y_mln_rub": {"connection_share": M.GRID_CONN, "effect_multiplier": M.GRID_MULT,
                                "values": [[mln(x) for x in row] for row in grid3]},
        "grid_npv_5y_mln_rub": {"connection_share": M.GRID_CONN, "effect_multiplier": M.GRID_MULT,
                                "values": [[mln(x) for x in row] for row in grid5]},
        "grid_scenario_channel_npv_3y_mln_rub": {"new_money_share": M.GRID_NEW, "payday_conversion": M.GRID_PCONV,
                                                 "values": [[mln(x) for x in row] for row in grid_sc]},
    }
    data["leader_scale"] = {
        "note": "базовые допущения у банка-лидера (84,4 млн MAU, оценка рынка, сценарий 1) — только оценка масштаба",
        "salary_mau": lead["salary_mau"],
        "active_users_avg_2029": lead["act_y3"],
        "roi_3y": lead["roi"],
        "npv_3y_mln_rub": mln(lead["npv"]),
        "npv_5y_mln_rub": mln(lead["npv_5y"]),
        "payback_month": lead["payback"],
        "payback_label": payback_label(lead["payback"]),
        "profit_3y_mln_rub": mln(lead["profit_3y"]),
        "peak_funding_mln_rub": mln(lead["peak"]),
        "scenario_channel_npv_3y_mln_rub": mln(lead["scen_npv"]),
    }
    for p in P.P:
        data["assumptions"].append({
            "code": p["code"], "key": p["key"], "group": dict(P.GROUPS)[p["group"]], "name": p["name"],
            "unit": p["unit"],
            "values": ({"pess": p["values"][0], "base": p["values"][1], "opt": p["values"][2]}
                       if p["values"] is not None else
                       {sc: res[sc]["d"][p["key"]] for sc in P.SCEN}),
            "formula": p["excel"],
            "status": p["status"],
            "basis": "источник" if p["status"].startswith("источник") else (
                "расчёт" if p["status"] == "расчёт" else "допущение"),
            "source": p["source"],
            "src": p["src"],
            "url": p["url"] or None,
            "checked": P.checked(p["src"]) if p["src"] else None,
            "pilot_check": p["check"] or None,
            "excel_format": p["fmt"],
        })
    for key, (title, url) in P.SRC.items():
        used = [p["code"] for p in P.P if p["src"] == key] + P.SRC_EXTRA.get(key, [])
        data["sources"].append({"key": key, "title": title, "url": url, "checked": P.checked(key), "used_in": used})
    data["pilot_checks"] = [{"driver": d_, "codes": c, "metrics": m} for d_, c, m in PILOT_CHECKS]
    return data


def payback_label(m):
    if m is None:
        return "более 60 месяцев"
    return "месяц %d (%s)" % (m, month_name(m))


NOT_INCLUDED = [
    "Скоринг по данным импортированных выписок: без отдельного согласия клиента они не влияют на кредитные решения (правило продукта); выписка может только уменьшить или убрать кредитное предложение (правило И-4).",
    "Скоринг по признакам календаря для всего кредитного портфеля банка и рост одобрений при том же риске: в модели — только снижение ожидаемых потерь по новым кредитам календаря и сценариев (Д34), в базе — ноль до ретро-теста риск-подразделения.",
    "Дальнейшая жизнь кредитной карты из расчёта покупки: траты после первой покупки, повторное использование лимита и проценты сверх плана погашения. Траты по карте банка уже входят в R5, а доход от неплановой задолженности — сигнал к пересмотру условий, а не цель сценария.",
    "Изменение карточных трат из-за сценария выплаты: если клиент откладывает деньги, которые иначе сразу потратил бы картой, интерчейндж банка немного снижается. Пилот увидит это в обороте B17 по ячейкам «вкл − выкл»; в модели не учтено.",
    "Новые клиенты, которые подключат календарь через импорт выписки своего зарплатного банка: по оценке рынка +0,2 млн человек у банка из топ-10 — отдельный сценарий, не база.",
    "Рост подключения после первого года раскатки (ориентир сверху — 43 % зарплатных MAU): в модели подключение остаётся на уровне первого года.",
    "Перевод зарплаты в банк по итогам импорта выписки и дальнейшее использование подключённых лимитов.",
    "Остаточная стоимость после 3-го года и налог на прибыль: NPV и ROI — до налога, без остаточной стоимости.",
]


def fill_refs(data):
    """Пути xlsx_refs → значения из JSON для сверки (в тех же единицах, что ячейки книги)."""
    out = {}
    S = data["scenarios"]
    for path, addr in sorted(REFS.items()):
        parts = path.split(".")
        val = None
        if parts[0] == "scenarios":
            sc, key = parts[1], parts[2]
            e = S[sc]
            val = {"act_y3": e["active_users_avg_by_year"][2] / 1000,
                   "revenue_3y_mln_rub": e["totals_3y_mln_rub"]["revenue"],
                   "costs_3y_mln_rub": e["totals_3y_mln_rub"]["costs"],
                   "profit_3y_mln_rub": e["totals_3y_mln_rub"]["profit"],
                   "roi_3y": e["roi_3y"], "npv_3y_mln_rub": e["npv_3y_mln_rub"],
                   "payback_month": e["payback_month"], "npv_5y_mln_rub": e["npv_5y_mln_rub"],
                   "peak_funding_mln_rub": e["peak_funding_mln_rub"],
                   "loss_stop_gate_mln_rub": e["pilot"]["loss_if_stopped_at_gate_mln_rub"],
                   "scen_npv_3y_mln_rub": e["scenario_channel"]["npv_3y_mln_rub"],
                   "scen_npv_5y_mln_rub": e["scenario_channel"]["npv_5y_mln_rub"],
                   "npv_noscen_3y_mln_rub": e["scenario_channel"]["npv_without_channel_3y_mln_rub"],
                   "npv_v1_3y_mln_rub": e["scenario_channel"]["npv_previous_version_3y_mln_rub"],
                   "scen_issues_y3": e["scenario_channel"]["credit_issues_2029"],
                   "scen_transfers_y3": e["scenario_channel"]["payday_transfers_2029"],
                   "scen_balance_end_y3_mln_rub": e["scenario_channel"]["balance_end_2029_mln_rub"]}[key]
        elif parts[0] == "roi":
            sc, key = parts[1], parts[2]
            e = S[sc]
            val = {"roi_3y": e["roi_3y"], "npv_3y_mln_rub": e["npv_3y_mln_rub"], "payback_month": e["payback_month"],
                   "npv_5y_mln_rub": e["npv_5y_mln_rub"], "profit_3y_mln_rub": e["totals_3y_mln_rub"]["profit"],
                   "peak_funding_mln_rub": e["peak_funding_mln_rub"]}[key]
        elif parts[0] == "leader":
            L = data["leader_scale"]
            val = {"roi_3y": L["roi_3y"], "npv_3y_mln_rub": L["npv_3y_mln_rub"], "payback_month": L["payback_month"],
                   "npv_5y_mln_rub": L["npv_5y_mln_rub"], "profit_3y_mln_rub": L["profit_3y_mln_rub"],
                   "peak_funding_mln_rub": L["peak_funding_mln_rub"]}[parts[1]]
        elif parts[0] == "meta":
            val = data["meta"]["discount_rate"]
        elif parts[0] == "before_after":
            col, key = parts[1], parts[2]
            val = data["before_after"][col][BA_JSON[key]]
            if col.startswith("delta") and val is None:
                val = "—"
        elif parts[0] == "pl":
            sc, key, y = parts[1], parts[2], parts[3]
            e = S[sc]
            if key in M.REV:
                arr = e["revenue_by_year_mln_rub"][M.REV_KEYS[key]]
                ext = None
            elif key in M.COST:
                arr = e["costs_by_year_mln_rub"][M.COST_KEYS[key]]
                ext = None
            elif key == "Rtot":
                arr, ext = e["revenue_total_by_year_mln_rub"], e["extension_2030_2031"]["revenue_total_mln_rub"]
            elif key == "Ctot":
                arr, ext = e["costs_total_by_year_mln_rub"], e["extension_2030_2031"]["costs_total_mln_rub"]
            elif key == "profit":
                arr, ext = e["profit_by_year_mln_rub"], e["extension_2030_2031"]["profit_mln_rub"]
            elif key == "scen_net":
                nb = e["scenario_channel"]["net_by_year_mln_rub"]
                arr, ext = nb[:3], nb[3:]
            elif key == "cum":
                arr, ext = (e["cumulative_cash_flow_end_of_year_mln_rub"],
                            e["extension_2030_2031"]["cumulative_cash_flow_end_of_year_mln_rub"])
            elif key == "conn":
                arr, ext = [x / 1000 for x in e["connected_end_of_year"]], None
            elif key == "act":
                arr, ext = [x / 1000 for x in e["active_users_avg_by_year"]], None
            if y == "total":
                val = sum(arr)
            else:
                yi = int(y)
                if yi <= 3:
                    val = arr[yi - 1]
                else:
                    val = ext[yi - 4] if ext is not None else "skip"
        elif parts[0] == "ue":
            sc, key = parts[1], parts[2]
            u = S[sc]["unit_economics_2029_rub_per_active_user"]
            if key in M.REV:
                val = u["revenue_by_driver"][M.REV_KEYS[key]]
            else:
                val = {"act": u["active_users_avg"], "Rtot": u["revenue_total"], "Vtot": u["variable_costs"],
                       "contrib": u["contribution"], "fixed": u["fixed_costs"], "profit": u["profit"],
                       "be_active": u["break_even_active_users"], "be_conn": u["break_even_connection_share"]}[key]
        elif parts[0] == "ue_scen":
            sc, key = parts[1], parts[2]
            val = S[sc]["scenario_channel"]["unit"][key]
        elif parts[0] == "cv":
            sc, key = parts[1], parts[2]
            c = S[sc]["client_value_rub_per_active_user_year"]
            val = {"mfo": c["avoided_mfo_loans"], "goal_interest": c["interest_on_savings_goals"],
                   "subs": c["cancelled_subscriptions"], "credit_paid": c["interest_paid_on_bridge_and_installment"],
                   "payday_interest": c["interest_on_payday_savings"],
                   "scen_credit_paid": c["interest_paid_on_purchase_credit"],
                   "net": c["net"], "total_y3_mln_rub": c["total_2029_mln_rub"]}[key]
        elif parts[0] == "sensitivity":
            sn = data["sensitivity"]
            if parts[1] == "base_npv_3y_mln_rub":
                val = sn["base_npv_3y_mln_rub"]
            elif parts[1] == "tornado":
                row = [x for x in sn["tornado"] if x["parameter"] == parts[2]][0]
                val = {"npv_pess": row["npv_3y_mln_rub"]["pess"], "npv_opt": row["npv_3y_mln_rub"]["opt"],
                       "swing": row["swing_mln_rub"]}[parts[3]]
            elif parts[1] == "break_even":
                bk = sn["break_even"]
                val = {"conn_share": bk["connection_share_npv3_zero"], "conn_share_5y": bk["connection_share_npv5_zero"],
                       "rev_mult": bk["effect_multiplier_npv3_zero"], "rev_mult_5y": bk["effect_multiplier_npv5_zero"],
                       "effect_per_active": bk["effect_per_active_user_2029_rub_npv3_zero"],
                       "active_share": bk["active_share_npv3_zero"], "dchurn": bk["churn_reduction_pp_npv3_zero"],
                       "credit_mult": bk["credit_conversion_multiplier_npv3_zero"],
                       "be_conn_y3": bk["connection_share_annual_break_even_2029"],
                       "pay_be_new": bk["payday_new_money_share_break_even"],
                       "scen_new": bk["scenario_channel_new_money_share_npv3_zero"],
                       "scen_conv": bk["scenario_channel_payday_conversion_npv3_zero"],
                       "scen_dchurn": bk["scenario_channel_churn_reduction_pp_npv3_zero"]}[parts[2]]
            elif parts[1] == "stress":
                st = sn["stress_npv_3y_mln_rub"]
                val = {"npv_no_retention": st["without_retention"], "npv_no_interchange": st["without_interchange"],
                       "npv_no_loss_savings": st["without_credit_card_loss_savings"],
                       "npv_no_scenarios": st["without_scenario_channel"],
                       "npv_no_scen_retention": st["without_scenario_retention"],
                       "npv_direct_only": st["direct_drivers_only"]}[parts[2]]
            elif parts[1].startswith("grid"):
                g = sn["grid_npv_5y_mln_rub"] if parts[1] == "grid_5y" else sn["grid_npv_3y_mln_rub"]
                val = g["values"][int(parts[2])][int(parts[3])]
        elif parts[0] == "pilot":
            sc, key = parts[1], parts[2]
            pl = S[sc]["pilot"]
            val = {"clients": pl["clients"], "test": pl["test_group"], "test_conn": pl["test_connected"],
                   "test_active": pl["test_active"], "pilot_frac": pl["test_share_of_salary_mau"],
                   "m_pilot": pl["start_month"], "gate_month": pl["gate_month"], "m_scale": pl["scale_start_month"],
                   "m_monet": pl["monetization_month"],
                   "cost_before_scale": pl["costs_before_scale_mln_rub"],
                   "cost_pilot_phase": pl["costs_pilot_to_scale_mln_rub"],
                   "rev_pilot_phase": pl["revenue_pilot_to_scale_mln_rub"],
                   "loss_stop_gate": pl["loss_if_stopped_at_gate_mln_rub"],
                   "loss_stop_decision": pl["loss_if_not_scaled_after_cohort_mln_rub"]}[key]
        elif parts[0] == "pilot_cell":
            sc, key = parts[1], parts[2]
            val = S[sc]["pilot"]["scenario_cell"][CELL_JSON[key]]
        elif parts[0] == "pilot_grid":
            val = data["sensitivity"]["grid_scenario_channel_npv_3y_mln_rub"]["values"][int(parts[1])][int(parts[2])]
        else:
            raise KeyError(path)
        if val == "skip":
            continue
        out[path] = {"cell": addr, "value": val}
    return out


# --------------------------------------------------------------- сборка
def build():
    layout_assumptions()
    layout_calc()
    ue_layout()
    scen_layout()
    vb, vp, vo = (P.inputs(s) for s in ("base", "pess", "opt"))
    res = {sc: M.summarize(P.inputs(sc)) for sc in P.SCEN}
    sens_rows = sorted(M.sensitivity(vb, vp, vo), key=lambda x: -x["swing"])
    be = M.break_even(vb)
    grid3 = M.grid(vb)
    grid5 = M.grid(vb, "npv_5y")
    lead = M.leader(vb)
    ba = M.before_after(vb)
    grid_sc = M.grid_scen(vb)

    wb = Workbook()
    ws_readme = wb.active
    ws_readme.title = SH_README
    ws_a = wb.create_sheet(SH_ASSUME)
    ws_ue = wb.create_sheet(SH_UE)
    ws_sc = wb.create_sheet(SH_SCEN)
    ws_pl = wb.create_sheet(SH_PL)
    ws_roi = wb.create_sheet(SH_ROI)
    ws_se = wb.create_sheet(SH_SENS)
    ws_pi = wb.create_sheet(SH_PILOT)
    ws_src = wb.create_sheet(SH_SRC)
    calc_ws = {w: wb.create_sheet(CALC[w]) for w in ["pess", "base", "opt", "leader"]}

    write_assumptions(ws_a)
    for w, ws in calc_ws.items():
        write_calc(ws, w)
    write_ue(ws_ue)
    write_scenarios(ws_sc)
    write_pl(ws_pl)
    write_roi(ws_roi)
    write_sens(ws_se, [x["key"] for x in sens_rows])
    write_pilot(ws_pi)
    write_sources(ws_src)
    write_readme(ws_readme)
    wb.calculation.fullCalcOnLoad = True
    os.makedirs(OUT_DIR, exist_ok=True)
    wb.save(XLSX)

    # Вычисляем формулы книги и дописываем значения.
    ev = xlsx_eval.Workbook(XLSX)
    values = ev.evaluate_all()
    errors = [(k, v) for k, v in values.items() if isinstance(v, xlsx_eval.XlError)]
    if errors:
        raise SystemExit("ошибки в формулах: %r" % errors[:10])
    n = inject_cached_values(XLSX, values)

    data = build_data(res, sens_rows, be, grid3, grid5, lead, ba, grid_sc)
    data["xlsx_refs"] = fill_refs(data)
    with open(JSON_PATH, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=1)
        f.write("\n")
    md = report_md.render(data)
    with open(MD_PATH, "w", encoding="utf-8", newline="\n") as f:
        f.write(md)
    print("книга: %s (формул: %d, значений записано: %d)" % (XLSX, len(values), n))
    print("JSON: %s" % JSON_PATH)
    print("отчёт: %s" % MD_PATH)
    return values


if __name__ == "__main__":
    build()
    import verify_finmodel
    ok = verify_finmodel.main()
    sys.exit(0 if ok else 1)
