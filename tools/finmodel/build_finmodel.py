# -*- coding: utf-8 -*-
"""Генератор финансовой модели Финкалендаря.

Одна команда пересобирает всё:
    python -X utf8 tools/finmodel/build_finmodel.py

Пишет docs/analytics/finmodel.xlsx (формулы), finmodel-data.json, finmodel.md и
finmodel-brief.md, затем запускает проверку verify_finmodel.py (пересчёт формул книги
независимым вычислителем и сверку с кодом модели, JSON и текстом).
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
BRIEF_PATH = os.path.join(OUT_DIR, "finmodel-brief.md")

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
GREY = Font(italic=True, color="5A6B85")
TITLE = Font(bold=True, size=14, color="10264F")
H2 = Font(bold=True, size=12)
HDR_FILL = PatternFill("solid", fgColor="DCE6F2")
GRP_FILL = PatternFill("solid", fgColor="EEF3FA")
TOT_FILL = PatternFill("solid", fgColor="F3F6FA")
VAL_FILL = PatternFill("solid", fgColor="FBF6E9")
WRAP = Alignment(wrap_text=True, vertical="top")
THIN = Side(style="thin", color="B7C4D6")
BOTTOM = Border(bottom=THIN)

FMT_MLN = '#,##0.0;[Red]-#,##0.0'
FMT_RUB = '#,##0;[Red]-#,##0'
FMT_RUB2 = '#,##0.00;[Red]-#,##0.00'
FMT_PCT = '0.0%;[Red]-0.0%'
FMT_PCT2 = '0.00%;[Red]-0.00%'
FMT_INT = '#,##0'

VALUES_NOTE = ("Значения в этом блоке — полный пересчёт модели при изменённых входах (меняется структура расчёта, "
               "поэтому формулами книги их не получить); их сверяет проверка модели, последняя строка — формулы книги.")


def q(name):
    return "'" + name.replace("'", "''") + "'"


def mcol(t):
    """Столбец месяца t (1..60) на листах расчёта: H..BO."""
    return get_column_letter(7 + t)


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
                "Внешние данные проверены %s, источники сценарного канала, налога, ключевая ставка, рентабельность "
                "капитала и обзор финансовой стабильности — %s. Статусы «допущение», «гипотеза пилота» и «гипотеза "
                "раскатки» — оценки команды; их проверяют данные банка, пилот или раскатка с постоянной контрольной "
                "группой (столбец «Как проверяем»)." % (P.CHECKED, P.CHECKED_NEW))
    ws["A2"].alignment = WRAP
    ws.merge_cells("A2:J2")
    ws.row_dimensions[2].height = 46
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
    ("access", "", "Доля зарплатных MAU, которым доступен календарь (без постоянной контрольной группы)", "доля", "rate"),
    ("conn", "", "Подключившие календарь", "чел.", "stock"),
    ("new", "", "Новые подключения за месяц", "чел.", "flow"),
    ("act", "", "Активные пользователи календаря", "чел.", "stock"),
    ("cred_pre", "", "Активные с кредитными предложениями до гейта 2: тестовая группа пилота + кредитная доля раскатки",
     "чел.", "stock"),
    ("act_credit", "", "Активные, которым показываются кредитные предложения", "чел.", "stock"),
    ("act_partner", "", "Активные, которым показываются партнёрские офферы", "чел.", "stock"),
    ("ret", "", "Удержанные зарплатные клиенты (накопленно)", "чел.", "stock"),
    ("act_scen", "", "Активные пользователи со сценариями (в пилоте — ячейка «сценарии вкл»)", "чел.", "stock"),
    ("act_scen_credit", "", "Активные, которым доступны кредитные варианты расчёта покупки", "чел.", "stock"),
    ("ret_scen", "", "Удержанные сценариями зарплатные клиенты (накопленно)", "чел.", "stock"),
    ("cohort_new", "", "Когорта гейта 2: новые «мостики» и рассрочки за месяц", "шт.", "stock"),
    ("cohort_cum", "", "Когорта гейта 2: выдано накопленно", "шт.", "stock"),
    ("cohort_flag", "", "Когорта ещё не набрала объём С9 (1 — да)", "", "flag"),
    ("pre_scale", "", "До начала раскатки (1 — да)", "", "flag"),
    ("pre_monet", "", "До гейта 2 (1 — да)", "", "flag"),
    ("in_pilot", "", "С начала пилота до начала раскатки (1 — да)", "", "flag"),
    ("fwd", "", "После гейта 1 (1 — да)", "", "flag"),
    ("fwd_dec", "", "После гейта 1 и в горизонте решения (1 — да)", "", "flag"),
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
    ("profit", "", "Прибыль до налога (денежный поток); NPV — после налога", "₽", "flow"),
    ("cum", "", "Накопленный денежный поток до налога", "₽", "stock"),
    ("flag", "", "Месяц выхода накопленного потока в плюс (простая окупаемость)", "мес.", "flag"),
    ("dcum", "", "Накопленный дисконтированный поток после налога", "₽", "stock"),
    ("dflag", "", "Месяц выхода дисконтированного потока в плюс (дисконтированная окупаемость)", "мес.", "flag"),
    ("scen_net", "", "Сценарный канал: доход − затраты (R10–R14 − C7)", "₽", "flow"),
    ("profit_noscen", "", "Прибыль без сценарного канала", "₽", "flow"),
]
CROW = {}


def layout_calc():
    r = 7
    for key, *_ in CALC_ROWS:
        CROW[key] = r
        r += 1


def calc_formula(key, t, sc, which="base"):
    leader = which == "leader"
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
        return ("=IF({T}<{mp},0,IF({T}<{ms},$D$4,MAX($D$4,MIN(IF({T}<{ms}+{hm},1-{ho},1),({T}-{ms}+1)/{ramp}))))"
                .format(T=T, mp=a("m_pilot"), ms=a("m_scale"), ramp=a("ramp"), hm=a("holdout_months"),
                        ho=a("holdout")))
    if key == "conn":
        return "=$D$3*%s*IF(%s<%s,%s,%s)" % (c("access"), T, a("m_scale"), a("u_pilot"), a("conn_share"))
    if key == "new":
        return "=MAX(0,%s)" % c("conn") if t == 1 else "=MAX(0,%s-%s)" % (c("conn"), p("conn"))
    if key == "act":
        return "=%s*%s" % (c("conn"), a("active_share"))
    if key == "cred_pre":
        return ("=IF({T}<{mp},0,MIN({act},{pa})+{cs}*({act}-MIN({act},{pa})))"
                .format(T=T, mp=a("m_pilot"), act=c("act"), pa=a("pilot_active"), cs=a("credit_share")))
    if key == "act_credit":
        return ("=IF({T}<{mp},0,IF({T}<{mm},{cp},{act}))"
                .format(T=T, mp=a("m_pilot"), mm=a("m_monet"), cp=c("cred_pre"), act=c("act")))
    if key == "act_partner":
        return "=IF(%s<%s,0,%s)" % (T, a("m_partner"), c("act"))
    if key == "ret":
        if t == 1:
            return "=%s*%s/12" % (c("act"), a("dchurn"))
        return "=%s*(1-%s)+%s*%s/12" % (p("ret"), a("churn_m"), c("act"), a("dchurn"))
    if key == "act_scen":
        return ("=IF({T}<{mp},0,IF({T}<{ms},{act}*{sh},{act}))"
                .format(T=T, mp=a("m_pilot"), ms=a("m_scale"), act=c("act"), sh=a("scen_share")))
    if key == "act_scen_credit":
        return "=IF(%s>0,%s*%s/%s,0)" % (c("act"), c("act_scen"), c("act_credit"), c("act"))
    if key == "ret_scen":
        if t == 1:
            return "=%s*%s/12" % (c("act_scen"), a("dchurn_scen"))
        return "=%s*(1-%s)+%s*%s/12" % (p("ret_scen"), a("churn_m"), c("act_scen"), a("dchurn_scen"))
    if key == "cohort_new":
        return "=%s*(%s+%s)" % (c("cred_pre"), a("bridges_pm"), a("inst_pm"))
    if key == "cohort_cum":
        return "=%s" % c("cohort_new") if t == 1 else "=%s+%s" % (p("cohort_cum"), c("cohort_new"))
    if key == "cohort_flag":
        return "=IF(%s<%s,1,0)" % (c("cohort_cum"), a("cohort_n"))
    if key == "pre_scale":
        return "=IF(%s<%s,1,0)" % (T, a("m_scale"))
    if key == "pre_monet":
        return "=IF(%s<%s,1,0)" % (T, a("m_monet"))
    if key == "in_pilot":
        return "=IF(AND(%s>=%s,%s<%s),1,0)" % (T, a("m_pilot"), T, a("m_scale"))
    if key == "fwd":
        return "=IF(%s>%s,1,0)" % (T, a("gate_month"))
    if key == "fwd_dec":
        return "=IF(AND(%s>%s,%s<=%s),1,0)" % (T, a("gate_month"), T, a("dec_end"))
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
    if key == "fte_team":
        return ("=IF({T}<{ms},{b},IF({T}<{ms}+{ramp},{s},{st}))"
                .format(T=T, ms=a("m_scale"), ramp=a("ramp"), b=a("fte_build"), s=a("fte_scale"), st=a("fte_steady")))
    if key == "fte_it":
        f = ("IF({T}<{mp},{m},IF({T}<{ms},{p},IF({T}<{ms}+{ramp},{s},{st})))"
             .format(T=T, mp=a("m_pilot"), ms=a("m_scale"), ramp=a("ramp"), m=a("it_mvp"), p=a("it_pilot"),
                     s=a("it_scale"), st=a("it_steady")))
        return "=" + f + ("*" + a("leader_it_mult") if leader else "")
    if key == "fte_sup":
        return "=IF(%s>=%s,%s,0)" % (T, a("m_pilot"), a("fte_support"))
    if key == "fte_scen_t":
        it = a("it_scen") + ("*" + a("leader_it_mult") if leader else "")
        return "=IF(%s<%s,%s,%s)" % (T, a("m_pilot"), it, a("fte_scen"))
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
    if key == "V4":
        return "=%s*%s/12*%s" % (c("act_scen"), a("scen_calls"), a("call_cost"))
    if key == "C1":
        return "=%s*%s" % (c("fte_team"), a("fte_cost"))
    if key == "C2":
        return "=%s*%s" % (c("fte_it"), a("fte_cost"))
    if key == "C3":
        mult = "*" + a("leader_infra_mult") if leader else ""
        return "=IF(%s<%s,%s,%s)/12%s+%s" % (T, a("m_scale"), a("infra_pilot"), a("infra_scale"), mult, c("V1"))
    if key == "C4":
        return "=%s*%s+%s" % (c("fte_sup"), a("fte_cost"), c("V2"))
    if key == "C5":
        return "=IF(%s<%s,%s/(%s-1),0)+IF(%s>12,%s/12,0)" % (T, a("m_pilot"), a("legal_once"), a("m_pilot"),
                                                            T, a("legal_year"))
    if key == "C6":
        return "=%s+%s" % (c("mkt_fixed"), c("V3"))
    if key == "C7":
        return "=%s*%s+IF(%s<%s,%s/(%s-1),0)+%s" % (c("fte_scen_t"), a("fte_cost"), T, a("m_pilot"),
                                                     a("legal_scen"), a("m_pilot"), c("V4"))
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
    if key == "dcum":
        x = "%s*(1-%s)*%s" % (c("profit"), a("tax"), c("df"))
        return "=" + x if t == 1 else "=%s+%s" % (p("dcum"), x)
    if key in ("flag", "dflag"):
        cum = "cum" if key == "flag" else "dcum"
        if t == 1:
            return "=IF(%s>=0,1,0)" % c(cum)
        return "=IF(AND(%s>=0,%s<0),%s,0)" % (c(cum), p(cum), T)
    if key == "scen_net":
        return "=SUM(%s:%s)-%s" % (c("R10"), c("R14"), c("C7"))
    if key == "profit_noscen":
        return "=%s-%s" % (c("profit"), c("scen_net"))
    raise KeyError(key)


def write_calc(ws, which):
    sc = CALC_SCEN[which]
    names = {"pess": "пессимистичный сценарий", "base": "базовый сценарий", "opt": "оптимистичный сценарий",
             "leader": "базовый сценарий у банка-лидера (оценка масштаба: ИТ банка × Б14, постоянная инфраструктура × Б15)"}
    ws["A1"] = "Помесячный расчёт: " + names[which]
    ws["A1"].font = TITLE
    ws["A2"] = ("Входные величины — столбец %s листа «Допущения». Месяц 1 — январь 2027. Суммы — в рублях. "
                "«Итого» — до налога; «NPV» — поток после налога на прибыль (Ф12), дисконтированный ставкой Ф8. "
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
    heads = ["Код", "Показатель", "Ед.", "Итого 3 года", "NPV 3 года (после налога)", "Итого 5 лет",
             "NPV 5 лет (после налога)"]
    for i, h in enumerate(heads, 1):
        c = ws.cell(row=5, column=i, value=h)
        c.font = BOLD
        c.fill = HDR_FILL
        c.alignment = WRAP
    ws.row_dimensions[5].height = 30
    ws.cell(row=6, column=2, value="Месяц").font = BOLD
    for t in range(1, M.N + 1):
        c = ws.cell(row=5, column=7 + t, value=t)
        c.font = BOLD
        c.fill = HDR_FILL
        ws.cell(row=6, column=7 + t, value=month_label(t)).font = Font(size=8, color="5A6B85")
    tax = A("tax", sc)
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
            ws.cell(row=r, column=5, value="=SUMPRODUCT(%s%d:%s%d,%s%d:%s%d)*(1-%s)" % (a3, r, b3, r, a3, dfr, b3,
                                                                                       dfr, tax))
            ws.cell(row=r, column=6, value="=SUM(%s%d:%s%d)" % (a5, r, b5, r))
            ws.cell(row=r, column=7, value="=SUMPRODUCT(%s%d:%s%d,%s%d:%s%d)*(1-%s)" % (a5, r, b5, r, a5, dfr, b5,
                                                                                       dfr, tax))
            for col in range(4, 8):
                ws.cell(row=r, column=col).number_format = FMT_RUB if unit == "₽" else FMT_INT
        for t in range(1, M.N + 1):
            c = ws.cell(row=r, column=7 + t, value=calc_formula(key, t, sc, which))
            if kind == "rate":
                c.number_format = "0.0000" if key == "df" else ("0.00%" if key == "access" else "0.0")
            elif kind == "flag":
                c.number_format = "0"
            else:
                c.number_format = FMT_RUB if unit == "₽" else (FMT_INT if unit != "шт." else "#,##0.0")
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


def sp(which, key, mask, h=M.N):
    """Сумма ряда × коэффициент дисконтирования × маска (до налога)."""
    return "SUMPRODUCT(%s,%s,%s)" % (crange(which, key, 1, h), crange(which, "df", 1, h), crange(which, mask, 1, h))


def taxf(which):
    return "(1-%s)" % A("tax", CALC_SCEN[which])


# --------------------------------------------------------------- сводные листы
REFS = {}   # путь в JSON → (адрес ячейки книги, множитель: ячейка = JSON × множитель)


def setc(ws, addr, value, fmt=None, font=None, ref=None, fill=None, scale=1.0):
    c = ws[addr]
    c.value = value
    if fmt:
        c.number_format = fmt
    if font:
        c.font = font
    if fill:
        c.fill = fill
    if ref:
        REFS[ref] = ("%s!%s" % (q(ws.title), addr), scale)
    return c


def header_row(ws, row, values, start=1):
    for i, v in enumerate(values):
        c = ws.cell(row=row, column=start + i, value=v)
        c.font = BOLD
        c.fill = HDR_FILL
        c.alignment = WRAP


def note(ws, row, text, last_col=9, height=44):
    c = ws.cell(row=row, column=2, value=text)
    c.alignment = WRAP
    c.font = GREY
    ws.merge_cells(start_row=row, start_column=2, end_row=row, end_column=last_col)
    ws.row_dimensions[row].height = height


def payback_formula(which, cum="cum", flag="flag"):
    last = "%s!$%s$%d" % (q(CALC[which]), mcol(M.N), CROW[cum])
    return '=IF(%s<0,"более 60",MAX(%s))' % (last, crange(which, flag))


def fwd_formula(which, kind):
    if kind == "to_36":
        return "=%s*%s/1000000" % (sp(which, "profit", "fwd", M.H), taxf(which))
    if kind == "decision":
        return "=%s*%s/1000000" % (sp(which, "profit", "fwd_dec"), taxf(which))
    return "=%s*%s/1000000" % (sp(which, "profit", "fwd"), taxf(which))


SCEN_INPUTS = [("conn_share", FMT_PCT), ("active_share", FMT_PCT), ("m_pilot", "0"), ("m_scale", "0"),
               ("m_monet", "0"), ("ramp", "0"), ("dchurn", "0.0%"), ("client_margin", FMT_RUB),
               ("uplift_cal", "0.0%"), ("uplift_mcc", "0.0%"), ("loss_red", "0.0%"), ("cannib", "0.00"),
               ("salary", FMT_RUB), ("fte_steady", "0.0"), ("pay_conv", "0%"), ("pay_new", "0%"),
               ("sav_rate", "0.00%"), ("ftp_liab_disc", "0.00%"), ("rw", "0.00"), ("dchurn_scen", "0.00%"),
               ("card_revolve", "0%"), ("scoring_red", "0%")]
SCEN_ROWS = {}


def scen_outs():
    def path(k):
        return lambda sc: "scenarios.%s.%s" % (sc, k)
    return [
        ("act_y3", "Активные пользователи календаря в 2029 году, в среднем", "тыс. чел.", "#,##0.0",
         lambda w: "=AVERAGE(%s)/1000" % cyear(w, "act", 2), path("active_users_avg_by_year.2"), 0.001),
        ("revenue_3y", "Доход и экономия банка за 3 года", "млн ₽", FMT_MLN,
         lambda w: "=%s/1000000" % cref(w, "Rtot", "D"), path("totals_3y_mln_rub.revenue"), 1),
        ("costs_3y", "Затраты банка за 3 года", "млн ₽", FMT_MLN,
         lambda w: "=%s/1000000" % cref(w, "Ctot", "D"), path("totals_3y_mln_rub.costs"), 1),
        ("profit_3y", "Прибыль до налога за 3 года", "млн ₽", FMT_MLN,
         lambda w: "=%s/1000000" % cref(w, "profit", "D"), path("totals_3y_mln_rub.profit"), 1),
        ("roi_3y", "ROI за 3 года (прибыль до налога / затраты)", "доля", FMT_PCT,
         lambda w: "=%s/%s" % (cref(w, "profit", "D"), cref(w, "Ctot", "D")), path("roi_3y"), 1),
        ("npv_3y", "NPV за 3 года (после налога)", "млн ₽", FMT_MLN,
         lambda w: "=%s/1000000" % cref(w, "profit", "E"), path("npv_3y_mln_rub"), 1),
        ("npv_5y", "NPV за 5 лет (после налога; годы 4–5 — продление тех же допущений)", "млн ₽", FMT_MLN,
         lambda w: "=%s/1000000" % cref(w, "profit", "G"), path("npv_5y_mln_rub"), 1),
        ("npv_3y_pre", "Справочно: NPV за 3 года до налога", "млн ₽", FMT_MLN,
         lambda w: "=%s/%s/1000000" % (cref(w, "profit", "E"), taxf(w)), path("npv_3y_pre_tax_mln_rub"), 1),
        ("payback", "Простая окупаемость: месяц выхода накопленного потока в плюс", "мес.", "0",
         lambda w: payback_formula(w), path("payback_month"), 1),
        ("disc_payback", "Дисконтированная окупаемость (поток после налога), месяц", "мес.", "0",
         lambda w: payback_formula(w, "dcum", "dflag"), path("discounted_payback_month"), 1),
        ("peak", "Максимальная потребность в финансировании (до налога)", "млн ₽", FMT_MLN,
         lambda w: "=-MIN(0,MIN(%s))/1000000" % crange(w, "cum"), path("peak_funding_mln_rub"), 1),
        ("loss_stop_gate", "Цена пилота: потери, если остановиться на гейте 1 (до налога, без дисконта)", "млн ₽",
         FMT_MLN, lambda w: "=-INDEX(%s,1,%s)/1000000" % (crange(w, "cum"), A("gate_month", CALC_SCEN[w])),
         path("pilot.loss_if_stopped_at_gate_mln_rub"), 1),
        ("fwd_dec", "NPV вперёд от гейта 1 за горизонт решения (3 года от начала раскатки)", "млн ₽", FMT_MLN,
         lambda w: fwd_formula(w, "decision"), path("pilot.forward_npv_decision_mln_rub"), 1),
        ("scen_npv_3y", "Вклад сценарного канала в NPV за 3 года (R10–R14 − C7)", "млн ₽", FMT_MLN,
         lambda w: "=%s/1000000" % cref(w, "scen_net", "E"), path("scenario_channel.npv_3y_mln_rub"), 1),
        ("scen_npv_5y", "Вклад сценарного канала в NPV за 5 лет (справочно)", "млн ₽", FMT_MLN,
         lambda w: "=%s/1000000" % cref(w, "scen_net", "G"), path("scenario_channel.npv_5y_mln_rub"), 1),
        ("npv_noscen", "NPV за 3 года без сценарного канала", "млн ₽", FMT_MLN,
         lambda w: "=%s/1000000" % cref(w, "profit_noscen", "E"),
         path("scenario_channel.npv_without_channel_3y_mln_rub"), 1),
        ("scen_issues_y3", "Выдач карт и рассрочек из расчёта покупки в 2029 году", "шт.", FMT_INT,
         lambda w: "=SUM(%s)*%s" % (cyear(w, "act_scen_credit", 2), A("purch_pm", CALC_SCEN[w])),
         path("scenario_channel.credit_issues_2029"), 1),
        ("scen_transfers_y3", "Переводов на накопительный счёт из сценария выплаты в 2029 году", "шт.", FMT_INT,
         lambda w: "=SUM(%s)*%s*%s*%s" % (cyear(w, "act_scen", 2), A("payouts_pm", CALC_SCEN[w]),
                                          A("pay_cover", CALC_SCEN[w]), A("pay_conv", CALC_SCEN[w])),
         path("scenario_channel.payday_transfers_2029"), 1),
        ("scen_balance_end_y3", "Прирост остатков от сценария выплаты на конец 2029 года", "млн ₽", FMT_MLN,
         lambda w: "=%s!$%s$%d*%s/1000000" % (q(CALC[w]), mcol(M.H), CROW["act_scen"], A("pay_bal", CALC_SCEN[w])),
         path("scenario_channel.balance_end_2029_mln_rub"), 1),
    ]


def write_scenarios(ws):
    ws["A1"] = "Сценарии: банк из топ-10, 3 года (2027–2029)"
    ws["A1"].font = TITLE
    ws["A2"] = ("Сценарии меняют сразу все входные величины (столбцы D–F «Допущений»). Денежные суммы — млн ₽; "
                "NPV — поток после налога на прибыль, ROI и прибыль — до налога; без остаточной стоимости после "
                "3-го года.")
    ws["A2"].alignment = WRAP
    ws.merge_cells("A2:F2")
    ws.row_dimensions[2].height = 30
    header_row(ws, 4, ["Код", "Показатель", "Ед.", P.SCEN_RU["pess"], P.SCEN_RU["base"], P.SCEN_RU["opt"]])
    r = 5
    ws.cell(row=r, column=2, value="Ключевые допущения").font = BOLD
    r += 1
    for key, fmt in SCEN_INPUTS:
        p = P.BY_KEY[key]
        ws.cell(row=r, column=1, value=p["code"])
        ws.cell(row=r, column=2, value=p["name"]).alignment = WRAP
        ws.cell(row=r, column=3, value=p["unit"])
        for i, sc in enumerate(P.SCEN):
            setc(ws, "%s%d" % ("DEF"[i], r), "=" + A(key, sc), fmt)
        r += 1
    r += 1
    ws.cell(row=r, column=2, value="Результаты").font = BOLD
    r += 1
    for key, name, unit, fmt, fn, path, scale in scen_outs():
        SCEN_ROWS[key] = r
        ws.cell(row=r, column=2, value=name).alignment = WRAP
        ws.cell(row=r, column=3, value=unit)
        for i, sc in enumerate(P.SCEN):
            setc(ws, "%s%d" % ("DEF"[i], r), fn(sc), fmt, ref=path(sc), scale=scale,
                 font=BOLD if key in ("npv_3y", "payback") else None)
        r += 1
    ws.column_dimensions["A"].width = 6
    ws.column_dimensions["B"].width = 66
    ws.column_dimensions["C"].width = 10
    for col in "DEF":
        ws.column_dimensions[col].width = 17


PL_KEYS = M.REV + ["Rtot"] + M.COST + ["Ctot", "profit", "tax", "profit_after_tax", "scen_net"]


def write_pl(ws):
    ws["A1"] = "P&L за 3 года (2027–2029), млн ₽"
    ws["A1"].font = TITLE
    ws["A2"] = ("Доход и экономия — инкрементальный эффект календаря для банка: тест против контроля, за вычетом "
                "фондирования, риска, капитала и каннибализации. Прибыль — до налога; ниже — налог на прибыль 25 % "
                "(при убытке проекта — уменьшение налога банка по другим операциям) и прибыль после налога. "
                "Годы 2030–2031 — справочно, для срока окупаемости.")
    ws["A2"].alignment = WRAP
    ws.merge_cells("A2:I2")
    ws.row_dimensions[2].height = 44
    r = 4
    for sc in ["base", "pess", "opt"]:
        ws.cell(row=r, column=1, value="Сценарий: " + P.SCEN_RU[sc].lower()).font = H2
        r += 1
        header_row(ws, r, ["Код", "Статья", "2027", "2028", "2029", "Итого 3 года", "", "2030 (справочно)",
                           "2031 (справочно)"])
        r += 1
        lines = [(k, k, M.REV_NAMES[k]) for k in M.REV] + [("Rtot", "", "Доход и экономия, всего")]
        lines += [(k, k, M.COST_NAMES[k]) for k in M.COST] + [
            ("Ctot", "", "Затраты, всего"), ("profit", "", "Прибыль до налога"),
            ("tax", "", "Налог на прибыль, 25 % (при убытке — уменьшение налога банка)"),
            ("profit_after_tax", "", "Прибыль после налога"),
            ("scen_net", "", "из прибыли до налога — сценарный канал (R10–R14 − C7)")]
        prow = None
        for key, code, name in lines:
            ws.cell(row=r, column=1, value=code)
            ws.cell(row=r, column=2, value=name)
            bold = key in ("Rtot", "Ctot", "profit", "profit_after_tax")
            for y in range(5):
                col = "CDEHI"[y]
                if key == "tax":
                    f = "=%s%d*%s" % (col, prow, A("tax", sc))
                elif key == "profit_after_tax":
                    f = "=%s%d-%s%d" % (col, prow, col, prow + 1)
                else:
                    f = "=SUM(%s)/1000000" % cyear(sc, key, y)
                setc(ws, "%s%d" % (col, r), f, FMT_MLN, font=BOLD if bold else None, fill=TOT_FILL if bold else None,
                     ref="scenarios.%s.pl_mln_rub.%s.years.%d" % (sc, key, y))
            setc(ws, "F%d" % r, "=SUM(C%d:E%d)" % (r, r), FMT_MLN, font=BOLD, fill=TOT_FILL,
                 ref="scenarios.%s.pl_mln_rub.%s.total_3y" % (sc, key))
            if key == "profit":
                prow = r
            if bold:
                ws.cell(row=r, column=2).font = BOLD
            r += 1
        for key, name, fmt, fn in (
                ("cum", "Накопленный денежный поток до налога на конец года", FMT_MLN,
                 lambda b: "=%s!$%s$%d/1000000" % (q(CALC[sc]), mcol(b), CROW["cum"])),
                ("cum_after_tax", "То же после налога", FMT_MLN,
                 lambda b: "=%s!$%s$%d*(1-%s)/1000000" % (q(CALC[sc]), mcol(b), CROW["cum"], A("tax", sc))),
                ("conn_thousand", "Подключившие календарь на конец года, тыс. чел.", "#,##0.0",
                 lambda b: "=%s!$%s$%d/1000" % (q(CALC[sc]), mcol(b), CROW["conn"]))):
            ws.cell(row=r, column=2, value=name)
            for y in range(5):
                col = "CDEHI"[y]
                setc(ws, "%s%d" % (col, r), fn(M.YEARS[y][1]), fmt, ref="scenarios.%s.pl_mln_rub.%s.%d" % (sc, key, y))
            r += 1
        ws.cell(row=r, column=2, value="Активные пользователи, в среднем за год, тыс. чел.")
        for y in range(5):
            col = "CDEHI"[y]
            setc(ws, "%s%d" % (col, r), "=AVERAGE(%s)/1000" % cyear(sc, "act", y), "#,##0.0",
                 ref="scenarios.%s.pl_mln_rub.act_thousand.%d" % (sc, y))
        r += 2
    ws.column_dimensions["A"].width = 6
    ws.column_dimensions["B"].width = 58
    for col in "CDEFHI":
        ws.column_dimensions[col].width = 14
    ws.column_dimensions["G"].width = 3


ROI_ROWS = [
    # (ключ, название, формат, формула(лист расчёта), путь в JSON для сценария, путь для банка-лидера)
    ("roi_3y", "ROI за 3 года (прибыль до налога / затраты)", FMT_PCT,
     lambda w: "=%s/%s" % (cref(w, "profit", "D"), cref(w, "Ctot", "D")), "roi_3y"),
    ("npv_3y", "NPV за 3 года (после налога), млн ₽", FMT_MLN,
     lambda w: "=%s/1000000" % cref(w, "profit", "E"), "npv_3y_mln_rub"),
    ("npv_5y", "NPV за 5 лет (после налога, справочно), млн ₽", FMT_MLN,
     lambda w: "=%s/1000000" % cref(w, "profit", "G"), "npv_5y_mln_rub"),
    ("npv_3y_pre", "Справочно: NPV за 3 года до налога, млн ₽", FMT_MLN,
     lambda w: "=%s/%s/1000000" % (cref(w, "profit", "E"), taxf(w)), "npv_3y_pre_tax_mln_rub"),
    ("payback", "Простая окупаемость, месяц", "0", lambda w: payback_formula(w), "payback_month"),
    ("disc_payback", "Дисконтированная окупаемость (после налога), месяц", "0",
     lambda w: payback_formula(w, "dcum", "dflag"), "discounted_payback_month"),
    ("profit_3y", "Прибыль до налога за 3 года, млн ₽", FMT_MLN,
     lambda w: "=%s/1000000" % cref(w, "profit", "D"), "totals_3y_mln_rub.profit"),
    ("peak", "Максимальная потребность в финансировании (до налога), млн ₽", FMT_MLN,
     lambda w: "=-MIN(0,MIN(%s))/1000000" % crange(w, "cum"), "peak_funding_mln_rub"),
    ("cost_margin_3y", "Запас по затратам: рост всех затрат, при котором NPV за 3 года = 0", FMT_PCT,
     lambda w: "=%s/%s" % (cref(w, "profit", "E"), cref(w, "Ctot", "E")), "cost_margin_3y"),
    ("cost_margin_5y", "То же для NPV за 5 лет", FMT_PCT,
     lambda w: "=%s/%s" % (cref(w, "profit", "G"), cref(w, "Ctot", "G")), "cost_margin_5y"),
    ("fwd_dec", "NPV вперёд от гейта 1 за горизонт решения, млн ₽", FMT_MLN,
     lambda w: fwd_formula(w, "decision"), "pilot.forward_npv_decision_mln_rub"),
]
LEADER_JSON = {"totals_3y_mln_rub.profit": "profit_3y_mln_rub", "pilot.forward_npv_decision_mln_rub": "forward_npv_decision_mln_rub"}
ROI_ROW = {}

BA_STEP_LABELS = {
    "v1": "Версия 22.11.2026",
    "i4": "Правка И-4: импорт выписок не увеличивает кредит",
    "v24": "Сценарный канал — версия 24.11.2026 до финансовой проверки",
}
BA_STEP_LABELS.update({k: name for k, name, _ in M.STEPS})
BA_STEP_IDS = {"v1": "", "i4": "", "v24": "", "f5": "F-5", "f4": "F-4", "f3": "F-3", "f1": "F-1", "f8a": "F-8",
               "f8b": "F-8", "f6": "F-6", "f17": "F-17", "f7": "F-7"}


def write_cascade(ws, r, ba):
    ws.cell(row=r, column=2, value="Было → стало: базовый сценарий, банк из топ-10").font = H2
    r += 1
    note(ws, r, ("Каждая строка — модель с правками до этой строки включительно; остальные входы — текущие. До строки "
                 "F-7 NPV — поток до налога, как в прошлых версиях. " + VALUES_NOTE), 10, 58)
    r += 1
    header_row(ws, r, ["Замечание", "Шаг", "NPV за 3 года, млн ₽", "Δ", "NPV за 5 лет, млн ₽", "Δ",
                       "Простая окупаемость, месяц", "ROI за 3 года", "Цена пилота, млн ₽", "Проверка"])
    ws.row_dimensions[r].height = 44
    r += 1
    first = r
    for i, row in enumerate(ba["steps"]):
        ws.cell(row=r, column=1, value=BA_STEP_IDS[row["key"]])
        ws.cell(row=r, column=2, value=BA_STEP_LABELS[row["key"]]).alignment = WRAP
        base = "before_after.steps.%d." % i
        setc(ws, "C%d" % r, row["npv_3y_mln_rub"], FMT_MLN, ref=base + "npv_3y_mln_rub", fill=VAL_FILL)
        setc(ws, "E%d" % r, row["npv_5y_mln_rub"], FMT_MLN, ref=base + "npv_5y_mln_rub", fill=VAL_FILL)
        setc(ws, "G%d" % r, row["payback_month"] if row["payback_month"] is not None else "более 60", "0",
             ref=base + "payback_month", fill=VAL_FILL)
        setc(ws, "H%d" % r, row["roi_3y"], FMT_PCT, ref=base + "roi_3y", fill=VAL_FILL)
        setc(ws, "I%d" % r, row["loss_if_stopped_at_gate_mln_rub"], FMT_MLN,
             ref=base + "loss_if_stopped_at_gate_mln_rub", fill=VAL_FILL)
        if r > first:
            setc(ws, "D%d" % r, "=C%d-C%d" % (r, r - 1), FMT_MLN, ref=base + "delta_npv_3y_mln_rub")
            setc(ws, "F%d" % r, "=E%d-E%d" % (r, r - 1), FMT_MLN, ref=base + "delta_npv_5y_mln_rub")
        ws.row_dimensions[r].height = 30
        r += 1
    last = r - 1
    b = "base"
    ws.cell(row=r, column=2, value="Текущая модель — формулы книги").font = BOLD
    setc(ws, "C%d" % r, "=%s/1000000" % cref(b, "profit", "E"), FMT_MLN, font=BOLD)
    setc(ws, "E%d" % r, "=%s/1000000" % cref(b, "profit", "G"), FMT_MLN, font=BOLD)
    setc(ws, "G%d" % r, payback_formula(b), "0", font=BOLD)
    setc(ws, "H%d" % r, "=%s/%s" % (cref(b, "profit", "D"), cref(b, "Ctot", "D")), FMT_PCT, font=BOLD)
    setc(ws, "I%d" % r, "=-INDEX(%s,1,%s)/1000000" % (crange(b, "cum"), A("gate_month")), FMT_MLN, font=BOLD)
    setc(ws, "J%d" % r, '=IF(AND(ABS(C%d-C%d)<0.000001,ABS(E%d-E%d)<0.000001,G%d=G%d),"совпадает","расхождение")'
         % (r, last, r, last, r, last))
    r += 2
    # Правки, которые меняют не базовый сценарий.
    ws.cell(row=r, column=2, value="Правки, которые меняют другие сценарии, банк-лидера и пилот").font = H2
    r += 1
    header_row(ws, r, ["Замечание", "Показатель", "Версия 24.11.2026", "Без этой правки", "Сейчас — формулы книги",
                       "Ед."])
    ws.row_dimensions[r].height = 30
    r += 1
    o = ba["other"]
    rows = [
        ("F-20", "Пессимистичный сценарий: цена пилота, если остановиться на гейте 1 (старт пилота — месяц 8)",
         "pess_gate", "=%s!E%d" % (q(SH_SCEN), 0), FMT_MLN, "млн ₽"),
        ("F-12", "Банк-лидер: NPV за 3 года (ИТ банка × Б14, инфраструктура × Б15)", "leader_npv", None, FMT_MLN,
         "млн ₽"),
        ("F-12", "Банк-лидер: NPV за 5 лет", "leader_npv_5y", None, FMT_MLN, "млн ₽"),
        ("F-19", "Ячейка «сценарии вкл»: показов карточки «можно отложить» за пилот", "cell_shows", None, FMT_INT, "шт."),
        ("F-19", "Ячейка «сценарии вкл»: переводов на накопительный счёт за пилот", "cell_transfers", None, FMT_INT,
         "шт."),
    ]
    live = {
        "pess_gate": "=-INDEX(%s,1,%s)/1000000" % (crange("pess", "cum"), A("gate_month", "pess")),
        "leader_npv": "=%s/1000000" % cref("leader", "profit", "E"),
        "leader_npv_5y": "=%s/1000000" % cref("leader", "profit", "G"),
        "cell_shows": "=%s*%s*%s*%s*%s" % (A("pilot_active"), A("scen_share"), A("payouts_pm"), A("pay_cover"),
                                           A("cell_exposure")),
        "cell_transfers": "=%s*%s*%s*%s*%s*%s" % (A("pilot_active"), A("scen_share"), A("payouts_pm"),
                                                  A("pay_cover"), A("cell_exposure"), A("pay_conv")),
    }
    for fid, name, key, _, fmt, unit in rows:
        ws.cell(row=r, column=1, value=fid)
        ws.cell(row=r, column=2, value=name).alignment = WRAP
        setc(ws, "C%d" % r, o[key]["v24"], fmt, ref="before_after.other.%s.v24" % key, fill=VAL_FILL)
        if o[key].get("without") is not None:
            setc(ws, "D%d" % r, o[key]["without"], fmt, ref="before_after.other.%s.without" % key, fill=VAL_FILL)
        else:
            ws.cell(row=r, column=4, value="—")
        setc(ws, "E%d" % r, live[key], fmt, font=BOLD, ref="before_after.other.%s.now" % key)
        ws.cell(row=r, column=6, value=unit)
        ws.row_dimensions[r].height = 30
        r += 1
    return r


def write_roi(ws, ba):
    ws["A1"] = "ROI, NPV и окупаемость"
    ws["A1"].font = TITLE
    ws["A2"] = ("ROI = (доход и экономия − затраты) / затраты за 3 года, до налога. NPV — денежный поток после налога "
                "на прибыль (убыток проекта уменьшает налог банка по другим операциям), дисконтированный помесячно "
                "ставкой после налога. Простая окупаемость — месяц, с которого накопленный поток больше не уходит в "
                "минус; дисконтированная — то же для дисконтированного потока после налога (поиск на 60 месяцах).")
    ws["A2"].alignment = WRAP
    ws.merge_cells("A2:H2")
    ws.row_dimensions[2].height = 58
    ws["B4"] = "Ставка дисконтирования, % годовых (после налога)"
    setc(ws, "D4", "=" + A("disc_rate"), "0.0%", ref="meta.discount_rate")
    ws["E4"] = "Рентабельность капитала банковского сектора, сентябрь 2026 (Банк России)"
    ws["B5"] = "Налог на прибыль"
    setc(ws, "D5", "=" + A("tax"), "0%", ref="meta.tax_rate")
    ws["E5"] = "Ст. 284 НК РФ"
    header_row(ws, 7, ["", "Показатель", "Ед.", P.SCEN_RU["pess"], P.SCEN_RU["base"], P.SCEN_RU["opt"],
                       "Банк-лидер (база)"])
    r = 8
    for key, name, fmt, fn, jkey in ROI_ROWS:
        ROI_ROW[key] = r
        ws.cell(row=r, column=2, value=name).alignment = WRAP
        for i, w in enumerate(["pess", "base", "opt", "leader"]):
            if w == "leader":
                path = "leader_scale." + LEADER_JSON.get(jkey, jkey)
            else:
                path = "scenarios.%s.%s" % (w, jkey)
            setc(ws, "%s%d" % ("DEFG"[i], r), fn(w), fmt, ref=path, font=BOLD if key in ("npv_3y", "payback") else None)
        r += 1
    r += 1
    r = write_cascade(ws, r, ba)
    r += 1
    ws.cell(row=r, column=2, value="Накопленный денежный поток до налога по месяцам, млн ₽").font = BOLD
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
    ch.title = "Накопленный денежный поток до налога, млн ₽"
    ch.y_axis.title = "млн ₽"
    ch.x_axis.title = "Месяц (1 — январь 2027)"
    ch.height = 9
    ch.width = 22
    data = Reference(ws, min_col=3, max_col=3 + M.N, min_row=first, max_row=last)
    ch.add_data(data, from_rows=True, titles_from_data=True)
    ch.set_categories(Reference(ws, min_col=4, max_col=3 + M.N, min_row=hdr, max_row=hdr))
    ws.add_chart(ch, "B%d" % (last + 2))
    ws.column_dimensions["A"].width = 9
    ws.column_dimensions["B"].width = 52
    ws.column_dimensions["C"].width = 16
    for col in "DEFGHIJ":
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
UE_ROWS = {}
UE_JSON = {"act": "active_users_avg", "Rtot": "revenue_total", "Vtot": "variable_costs", "contrib": "contribution",
           "fixed": "fixed_costs", "profit": "profit", "be_active": "break_even_active_users",
           "be_conn": "break_even_connection_share"}
CV_JSON = {"mfo": "avoided_mfo_loans", "goal_interest": "interest_on_savings_goals",
           "subs": "cancelled_subscriptions", "credit_paid": "interest_paid_on_bridge_and_installment",
           "payday_interest": "interest_on_payday_savings", "scen_credit_paid": "interest_paid_on_purchase_credit",
           "net": "net", "total_y3_mln_rub": "total_2029_mln_rub"}


def write_ue(ws):
    ws["A1"] = "Юнит-экономика: на одного активного пользователя календаря в год (2029)"
    ws["A1"].font = TITLE
    ws["A2"] = ("Активный пользователь — открывал календарь в месяце. 2029 — третий год модели: в базовом "
                "сценарии календарь уже раскатан на всех зарплатных клиентов, кроме постоянной контрольной группы. "
                "Суммы — до налога.")
    ws["A2"].alignment = WRAP
    ws.merge_cells("A2:F2")
    ws.row_dimensions[2].height = 30
    header_row(ws, 4, ["Код", "Показатель", "Ед.", P.SCEN_RU["pess"], P.SCEN_RU["base"], P.SCEN_RU["opt"]])
    U = "scenarios.%s.unit_economics_2029_rub_per_active_user.%s"
    r = 5
    act_row = r
    UE_ROWS["act"] = r
    ws.cell(row=r, column=2, value="Активные пользователи в 2029 году, в среднем")
    ws.cell(row=r, column=3, value="чел.")
    for i, sc in enumerate(P.SCEN):
        setc(ws, "%s%d" % ("DEF"[i], r), "=AVERAGE(%s)" % cyear(sc, "act", 2), FMT_INT, ref=U % (sc, "active_users_avg"))
    r += 1
    for k in M.REV:
        ws.cell(row=r, column=1, value=k)
        ws.cell(row=r, column=2, value=M.REV_NAMES[k])
        ws.cell(row=r, column=3, value="₽")
        for i, sc in enumerate(P.SCEN):
            col = "DEF"[i]
            setc(ws, "%s%d" % (col, r), "=SUM(%s)/%s$%d" % (cyear(sc, k, 2), col, act_row), FMT_RUB2,
                 ref=U % (sc, "revenue_by_driver." + M.REV_KEYS[k]))
        r += 1
    lines = [
        ("Rtot", "Доход и экономия на активного", lambda col, sc: "=SUM(%s)/%s$%d" % (cyear(sc, "Rtot", 2), col, act_row)),
        ("Vtot", "Переменные затраты на активного", lambda col, sc: "=SUM(%s)/%s$%d" % (cyear(sc, "Vtot", 2), col, act_row)),
        ("contrib", "Маржинальный доход на активного", None),
        ("fixed", "Постоянные затраты на активного", lambda col, sc: "=SUM(%s)/%s$%d" % (cyear(sc, "fixed", 2), col, act_row)),
        ("profit", "Прибыль на активного (до налога)", None),
    ]
    for key, name, fn in lines:
        UE_ROWS[key] = r
        ws.cell(row=r, column=2, value=name).font = BOLD
        ws.cell(row=r, column=3, value="₽")
        for i, sc in enumerate(P.SCEN):
            col = "DEF"[i]
            if key == "contrib":
                f = "=%s%d-%s%d" % (col, UE_ROWS["Rtot"], col, UE_ROWS["Vtot"])
            elif key == "profit":
                f = "=%s%d-%s%d" % (col, UE_ROWS["contrib"], col, UE_ROWS["fixed"])
            else:
                f = fn(col, sc)
            setc(ws, "%s%d" % (col, r), f, FMT_RUB2, font=BOLD, fill=TOT_FILL, ref=U % (sc, UE_JSON[key]))
        r += 1
    r += 1
    UE_ROWS["be_active"] = r
    ws.cell(row=r, column=2, value="Безубыточность в 2029 году: активных пользователей, чтобы покрыть постоянные затраты")
    ws.cell(row=r, column=2).alignment = WRAP
    ws.cell(row=r, column=3, value="чел.")
    for i, sc in enumerate(P.SCEN):
        col = "DEF"[i]
        setc(ws, "%s%d" % (col, r), '=IF(%s%d>0,SUM(%s)/%s%d,"не достигается")' % (
            col, UE_ROWS["contrib"], cyear(sc, "fixed", 2), col, UE_ROWS["contrib"]), FMT_INT,
            ref=U % (sc, "break_even_active_users"))
    r += 1
    UE_ROWS["be_conn"] = r
    ws.cell(row=r, column=2, value="То же как доля подключивших среди зарплатных MAU")
    ws.cell(row=r, column=3, value="доля")
    for i, sc in enumerate(P.SCEN):
        col = "DEF"[i]
        setc(ws, "%s%d" % (col, r), '=IFERROR(%s%d/(%s*1000000*%s),"не достигается")' % (
            col, UE_ROWS["be_active"], A("salary_mau", sc), A("active_share", sc)), FMT_PCT,
            ref=U % (sc, "break_even_connection_share"))
    r += 2
    ws.cell(row=r, column=2, value="Ценность для клиента, ₽ на активного пользователя в год").font = H2
    r += 1
    header_row(ws, r, ["", "Составляющая", "Ед.", P.SCEN_RU["pess"], P.SCEN_RU["base"], P.SCEN_RU["opt"]])
    r += 1
    CVP = "scenarios.%s.client_value_rub_per_active_user_year.%s"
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
            setc(ws, "%s%d" % ("DEF"[i], r), fn(sc), FMT_RUB2, ref=CVP % (sc, CV_JSON[key]))
        r += 1
    ws.cell(row=r, column=2, value="Чистая выгода клиента").font = BOLD
    ws.cell(row=r, column=3, value="₽")
    for i, sc in enumerate(P.SCEN):
        col = "DEF"[i]
        setc(ws, "%s%d" % (col, r), "=SUM(%s%d:%s%d)" % (col, cv_first, col, r - 1), FMT_RUB2, font=BOLD,
             fill=TOT_FILL, ref=CVP % (sc, "net"))
    net_row = r
    r += 1
    ws.cell(row=r, column=2, value="Всего для активных пользователей в 2029 году")
    ws.cell(row=r, column=3, value="млн ₽")
    for i, sc in enumerate(P.SCEN):
        col = "DEF"[i]
        setc(ws, "%s%d" % (col, r), "=%s%d*%s%d/1000000" % (col, net_row, col, act_row), FMT_MLN,
             ref=CVP % (sc, "total_2029_mln_rub"))
    r += 1
    ws.cell(row=r + 1, column=2, value=("Кроме денег клиент получает предсказуемость: видит аванс, зарплату, "
                                        "обязательные платежи и нехватку заранее. Это проверяет метрика V6 пилота. "
                                        "Проценты на отложенном — верхняя граница: часть этих денег клиент держал бы "
                                        "под процент и в другом банке. Проценты по картам из расчёта покупки клиент "
                                        "платит, даже если банк пока не считает их доходом (Д36)."))
    ws.cell(row=r + 1, column=2).alignment = WRAP
    ws.row_dimensions[r + 1].height = 58
    r += 3
    ws.cell(row=r, column=2, value="Сценарный канал на единицу").font = H2
    r += 1
    header_row(ws, r, ["Код", "Показатель", "Ед.", P.SCEN_RU["pess"], P.SCEN_RU["base"], P.SCEN_RU["opt"]])
    r += 1
    for key, code, name, unit, fmt, fn in UE_SCEN:
        ws.cell(row=r, column=1, value=code)
        ws.cell(row=r, column=2, value=name).alignment = WRAP
        ws.cell(row=r, column=3, value=unit)
        for i, sc in enumerate(P.SCEN):
            col = "DEF"[i]
            setc(ws, "%s%d" % (col, r), fn(sc, col, act_row), fmt,
                 ref="scenarios.%s.scenario_channel.unit.%s" % (sc, key), font=BOLD if key == "scen_net" else None)
        r += 1
    ws.column_dimensions["A"].width = 5
    ws.column_dimensions["B"].width = 60
    ws.column_dimensions["C"].width = 8
    for col in "DEF":
        ws.column_dimensions[col].width = 17


SENS = {}


def k_pay(which="base"):
    """Вклад R10 в NPV за 3 года (после налога) на единицу маржи Д13:
    R10 = act_scen × Д10 × Д13 / 12 — линейно по Д13."""
    return "(SUMPRODUCT(%s,%s)*%s/12*%s)" % (crange(which, "act_scen", 1, M.H), crange(which, "df", 1, M.H),
                                             A("pay_bal", CALC_SCEN[which]), taxf(which))


def k_goal(which="base"):
    """Вклад R3 в NPV за 3 года (после налога) на единицу маржи Н5."""
    sc = CALC_SCEN[which]
    return "(SUMPRODUCT(%s,%s)*%s*%s/12*%s*%s)" % (crange(which, "act", 1, M.H), crange(which, "df", 1, M.H),
                                                   A("goal_stock", sc), A("goal_bal", sc), A("imp_mult", sc),
                                                   taxf(which))


STRESS = [
    ("without_retention", "Без удержания зарплатных клиентов (R4)", ["R4"]),
    ("without_interchange", "Без интерчейнджа (R5)", ["R5"]),
    ("without_credit_card_loss_savings", "Без экономии на потерях по кредитным картам (R8)", ["R8"]),
    ("without_retention_and_losses", "Без R4 и R8: их масштаб задают уровни банка (У1, У3, Э1, Э4, К14)", ["R4", "R8"]),
    ("without_scenario_channel", "Без сценарного канала (R10–R14 и C7)", None),
    ("without_scenario_retention", "Без удержания от сценариев (R11)", ["R11"]),
    ("pilot_measured_only", "Только драйверы, которые измеряет пилот (без R4, R5, R8, R11)", M.ROLLOUT_REV),
]
STRESS_MODEL = {"without_retention": "npv_no_retention", "without_interchange": "npv_no_interchange",
                "without_credit_card_loss_savings": "npv_no_loss_savings",
                "without_retention_and_losses": "npv_no_retention_losses",
                "without_scenario_channel": "npv_no_scenarios", "without_scenario_retention": "npv_no_scen_retention",
                "pilot_measured_only": "npv_pilot_measured"}

LEVERS = [
    # (ключ, что меняем, кто решает)
    ("sav_rate_high", "Ставка накопительного счёта 13,81 % вместо 8,26 %", "казначейство банка"),
    ("ftp_no_disc", "FTP пассивов без скидки к FTP активов", "казначейство банка"),
    ("wait_credit", "Календарь ждёт 6-го месяца жизни кредитов пилота: раскатка с месяца 14", "банк на гейте 1"),
    ("ramp6", "Раскатка за 6 месяцев вместо 12", "ИТ и продукт банка"),
    ("holdout20", "Постоянная контрольная группа 20 % вместо 10 %", "банк"),
    ("credit_share40", "Кредитная доля раскатки до гейта 2 — 40 % вместо 20 %", "риск-подразделение"),
    ("target_payday", "Карточка выплаты — клиентам, которые выводят деньги в другие банки: доля новых денег 70 % "
                      "вместо 50 %", "продукт; проверка подъячейкой"),
]


def write_sens(ws, tornado_order, levers_data):
    b = "base"
    E = lambda k: cref(b, k, "E")  # noqa: E731
    G = lambda k: cref(b, k, "G")  # noqa: E731
    ws["A1"] = "Чувствительность NPV за 3 года (базовый сценарий, после налога)"
    ws["A1"].font = TITLE
    ws["A2"] = ("Одна величина — пессимистичное или оптимистичное значение, остальные — базовые. Модель линейна "
                "по этим величинам, поэтому NPV считается точно из составляющих NPV листа «Расчёт — базовый»; "
                "проверка модели сверяет его с полным пересчётом. Месяц гейта 2 (С10) при этом не меняется.")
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
                    E("profit"), E("R10"), k_pay(), x, A("ftp_liab"), A("cur_rate"), A("sav_rate"), A("cur_rate"))
            if key == "scoring_red":
                return "=(%s-%s+%s*%s)/1000000" % (E("profit"), E("R14"), x, E("el_new"))
            if key == "card_uplift":
                return "=(%s+(%s/%s-1)*%s)/1000000" % (E("profit"), x, cb, E("R5"))
            if key == "loss_red":
                return "=(%s+(%s/%s-1)*%s)/1000000" % (E("profit"), x, cb, E("R8"))
            if key == "salary":
                fc = {cp: A("fte_cost", "pess"), co: A("fte_cost", "opt")}[x]
                return "=(%s-(%s/%s-1)*%s)/1000000" % (E("profit"), fc, A("fte_cost", "base"), E("staff"))
            if key == "sav_rate":
                return "=(%s-(%s-%s)*(%s+%s))/1000000" % (E("profit"), x, cb, k_goal(), k_pay())
            if key == "ftp_liab_disc":
                return "=(%s-(%s-%s)*(%s*%s+%s*%s))/1000000" % (E("profit"), x, cb, A("new_money"), k_goal(),
                                                                A("pay_new"), k_pay())
            raise KeyError(key)
        setc(ws, "F%d" % r, npv_at(cp), FMT_MLN, ref="sensitivity.tornado.%d.npv_3y_mln_rub.pess" % i)
        setc(ws, "G%d" % r, npv_at(co), FMT_MLN, ref="sensitivity.tornado.%d.npv_3y_mln_rub.opt" % i)
        setc(ws, "H%d" % r, "=ABS(G%d-F%d)" % (r, r), FMT_MLN, ref="sensitivity.tornado.%d.swing_mln_rub" % i)
        setc(ws, "I%d" % r, "=F%d-%s" % (r, npv0), FMT_MLN)
        setc(ws, "J%d" % r, "=G%d-%s" % (r, npv0), FMT_MLN)
        r += 1
    last = r - 1
    ch = BarChart()
    ch.type = "bar"
    ch.grouping = "clustered"
    ch.overlap = 100
    ch.title = "Изменение NPV за 3 года от базового, млн ₽"
    ch.height = 9
    ch.width = 20
    ch.add_data(Reference(ws, min_col=9, max_col=10, min_row=6, max_row=last), titles_from_data=True)
    ch.set_categories(Reference(ws, min_col=2, min_row=first, max_row=last))
    ch.y_axis.title = "млн ₽"
    ws.add_chart(ch, "L4")

    r = last + 3
    ws.cell(row=r, column=2, value="При каких значениях проект перестаёт окупаться (остальное — база)").font = H2
    r += 1
    header_row(ws, r, ["", "Величина", "Значение", "База", "", "", "", "", "", ""])
    r += 1
    BE = "sensitivity.break_even."
    be = [
        ("connection_share_npv3_zero", "Доля подключивших за первый год раскатки, при которой NPV за 3 года = 0",
         FMT_PCT, "=%s*%s/(%s-%s)" % (A("conn_share"), E("fixed"), E("Rtot"), E("Vtot")), "=" + A("conn_share")),
        ("connection_share_npv5_zero", "То же для NPV за 5 лет", FMT_PCT,
         "=%s*%s/(%s-%s)" % (A("conn_share"), G("fixed"), G("Rtot"), G("Vtot")), "=" + A("conn_share")),
        ("effect_multiplier_npv3_zero", "Во сколько раз должны быть выше все эффекты для NPV за 3 года = 0", "0.00",
         "=%s/%s" % (E("Ctot"), E("Rtot")), 1),
        ("effect_multiplier_npv5_zero", "То же для NPV за 5 лет", "0.00", "=%s/%s" % (G("Ctot"), G("Rtot")), 1),
        ("effect_per_active_user_2029_rub_npv3_zero", "Доход и экономия на активного в 2029 году для NPV за 3 года = 0, ₽",
         FMT_RUB2, "=C%d*%s!E%d" % (r + 2, q(SH_UE), UE_ROWS["Rtot"]), "=%s!E%d" % (q(SH_UE), UE_ROWS["Rtot"])),
        ("active_share_npv3_zero", "Доля активных среди подключивших для NPV за 3 года = 0", FMT_PCT,
         "=%s*(%s+%s+%s)/(%s-%s-%s)" % (A("active_share"), E("V1"), E("V3"), E("fixed"), E("Rtot"), E("V2"),
                                        E("V4")), "=" + A("active_share")),
        ("churn_reduction_pp_npv3_zero", "Снижение оттока для NPV за 3 года = 0, п. п. в год", "0.0%",
         "=%s*(1-%s/%s)" % (A("dchurn"), E("profit"), E("R4")), "=" + A("dchurn")),
        ("credit_conversion_multiplier_npv3_zero",
         "Во сколько раз должна вырасти конверсия в «мостик» и рассрочку, чтобы кредит один дал NPV = 0",
         "0.0", "=1-%s/(%s+%s)" % (E("profit"), E("R1"), E("R2")), 1),
        ("connection_share_annual_break_even_2029", "Годовая безубыточность 2029 года: доля подключивших", FMT_PCT,
         "=%s!E%d" % (q(SH_UE), UE_ROWS["be_conn"]), "=" + A("conn_share")),
        ("payday_new_money_share_break_even",
         "Сценарий выплаты: доля новых денег, при которой остатки окупаются сами (%s)" % _code("pay_be_new"),
         FMT_PCT, "=" + A("pay_be_new"), "=" + A("pay_new")),
        ("scenario_channel_new_money_share_npv3_zero", "Доля новых денег, при которой вклад сценарного канала за 3 года = 0",
         FMT_PCT, "=((%s-%s)/%s+(%s-%s))/(%s-%s)" % (E("R10"), E("scen_net"), k_pay(), A("sav_rate"), A("cur_rate"),
                                                    A("ftp_liab"), A("cur_rate")), "=" + A("pay_new")),
        ("scenario_channel_payday_conversion_npv3_zero",
         "Перевод после карточки выплаты, при котором вклад сценарного канала за 3 года = 0", FMT_PCT,
         '=IF(%s<=0,"не достигается",MAX(0,%s*(1-%s/%s)))' % (E("R10"), A("pay_conv"), E("scen_net"), E("R10")),
         "=" + A("pay_conv")),
        ("scenario_channel_churn_reduction_pp_npv3_zero",
         "Снижение оттока от сценариев, при котором вклад сценарного канала за 3 года = 0, п. п. в год",
         "0.00%", "=%s*(1-%s/%s)" % (A("dchurn_scen"), E("scen_net"), E("R11")), "=" + A("dchurn_scen")),
    ]
    for key, name, fmt, f, basev in be:
        ws.cell(row=r, column=2, value=name).alignment = WRAP
        setc(ws, "C%d" % r, f, fmt, font=BOLD, ref=BE + key)
        setc(ws, "D%d" % r, basev, fmt)
        SENS[key] = "C%d" % r
        r += 1
    r += 1
    ws.cell(row=r, column=2, value="Стресс: базовый сценарий без отдельных драйверов, NPV после налога, млн ₽").font = H2
    r += 1
    header_row(ws, r, ["", "Вариант", "NPV за 3 года", "NPV за 5 лет"])
    r += 1
    for key, name, revs in STRESS:
        ws.cell(row=r, column=2, value=name).alignment = WRAP
        for col, X in (("C", E), ("D", G)):
            if revs is None:
                f = "=%s/1000000" % X("profit_noscen")
            else:
                f = "=(%s-%s)/1000000" % (X("profit"), "-".join(X(k) for k in revs))
            setc(ws, "%s%d" % (col, r), f, FMT_MLN,
                 ref="sensitivity.stress_npv_mln_rub.%s.%s" % (key, "npv_3y" if col == "C" else "npv_5y"))
        SENS["stress_" + key] = "C%d" % r
        r += 1
    for label, col_key, suffix in (("NPV за 3 года, млн ₽", "E", "3y"), ("NPV за 5 лет (справочно), млн ₽", "G", "5y")):
        r += 1
        ws.cell(row=r, column=2, value="Сетка: %s — доля подключивших × множитель всех эффектов" % label).font = H2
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
                setc(ws, "%s%d" % (mc, rr_), f, FMT_MLN,
                     ref="sensitivity.grid_npv_%s_mln_rub.values.%d.%d" % (suffix, i, j))
        r = hr + len(M.GRID_CONN) + 1
    r += 1
    ws.cell(row=r, column=2, value="Рычаги: что меняет решение банка, базовый сценарий").font = H2
    r += 1
    note(ws, r, VALUES_NOTE + " Гейт 2 в каждом варианте пересчитан по объёму когорты.", 9, 44)
    r += 1
    header_row(ws, r, ["", "Рычаг", "Кто решает", "NPV за 3 года, млн ₽", "Δ к базе", "NPV за 5 лет, млн ₽",
                       "Δ к базе", "Простая окупаемость, месяц", "Гейт 2, месяц"])
    ws.row_dimensions[r].height = 44
    r += 1
    base_row = r
    ws.cell(row=r, column=2, value="Базовый сценарий — формулы книги").font = BOLD
    setc(ws, "D%d" % r, "=%s/1000000" % E("profit"), FMT_MLN, font=BOLD)
    setc(ws, "F%d" % r, "=%s/1000000" % G("profit"), FMT_MLN, font=BOLD)
    setc(ws, "H%d" % r, payback_formula(b), "0", font=BOLD)
    setc(ws, "I%d" % r, "=" + A("m_monet"), "0", font=BOLD)
    r += 1
    for i, lv in enumerate(levers_data):
        ws.cell(row=r, column=2, value=lv["name"]).alignment = WRAP
        ws.cell(row=r, column=3, value=lv["who"]).alignment = WRAP
        base = "levers.%d." % i
        setc(ws, "D%d" % r, lv["npv_3y_mln_rub"], FMT_MLN, ref=base + "npv_3y_mln_rub", fill=VAL_FILL)
        setc(ws, "E%d" % r, "=D%d-D$%d" % (r, base_row), FMT_MLN, ref=base + "delta_npv_3y_mln_rub")
        setc(ws, "F%d" % r, lv["npv_5y_mln_rub"], FMT_MLN, ref=base + "npv_5y_mln_rub", fill=VAL_FILL)
        setc(ws, "G%d" % r, "=F%d-F$%d" % (r, base_row), FMT_MLN, ref=base + "delta_npv_5y_mln_rub")
        setc(ws, "H%d" % r, lv["payback_month"] if lv["payback_month"] is not None else "более 60", "0",
             ref=base + "payback_month", fill=VAL_FILL)
        setc(ws, "I%d" % r, lv["credit_for_all_month"], "0", ref=base + "credit_for_all_month", fill=VAL_FILL)
        ws.row_dimensions[r].height = 30
        r += 1
    ws.column_dimensions["A"].width = 4
    ws.column_dimensions["B"].width = 60
    for col in "CDEFGHIJ":
        ws.column_dimensions[col].width = 15


PILOT_CELL = [
    # (ключ, название, единица, формат, формула(сценарий)); суммы в млн ₽ — ключи из CELL_MLN
    ("clients", "Клиентов в ячейке «сценарии вкл»", "чел.", FMT_INT,
     lambda sc: "=%s*%s*%s" % (A("pilot_n", sc), A("test_share", sc), A("scen_share", sc))),
    ("active", "Активные пользователи календаря в ячейке", "чел.", FMT_INT,
     lambda sc: "=%s*%s" % (A("pilot_active", sc), A("scen_share", sc))),
    ("exposure_months", "Экспозиция за пилот: 70 дней + половина 14 дней разгона (%s)" % _code("cell_exposure"),
     "мес.", "0.00", lambda sc: "=" + A("cell_exposure", sc)),
    ("payday_shows", "Показов карточки «можно отложить» за пилот", "шт.", FMT_INT,
     lambda sc: "=%s*%s*%s*%s*%s" % (A("pilot_active", sc), A("scen_share", sc), A("payouts_pm", sc),
                                     A("pay_cover", sc), A("cell_exposure", sc))),
    ("transfers", "Переводов на накопительный счёт за пилот", "шт.", FMT_INT,
     lambda sc: "=%s*%s*%s*%s*%s*%s" % (A("pilot_active", sc), A("scen_share", sc), A("payouts_pm", sc),
                                        A("pay_cover", sc), A("cell_exposure", sc), A("pay_conv", sc))),
    ("balance_per_active", "Прирост остатков на активного пользователя ячейки, установившийся режим (%s)"
     % _code("pay_bal"), "₽", FMT_RUB2, lambda sc: "=" + A("pay_bal", sc)),
    ("balance_cell", "Прирост остатков по ячейке, установившийся режим", "млн ₽", "#,##0.00",
     lambda sc: "=%s*%s*%s/1000000" % (A("pilot_active", sc), A("scen_share", sc), A("pay_bal", sc))),
    ("balance_itt_per_client", "То же на клиента ячейки по ITT (все клиенты ячейки, метрика SC12)", "₽", FMT_RUB2,
     lambda sc: "=%s*%s*%s/(%s*%s*%s)" % (A("pilot_active", sc), A("scen_share", sc), A("pay_bal", sc),
                                         A("pilot_n", sc), A("test_share", sc), A("scen_share", sc))),
    ("client_interest", "Проценты клиентам ячейки на отложенном за пилот, установившийся режим", "₽", FMT_RUB,
     lambda sc: "=%s*%s*%s*%s*%s/12" % (A("pilot_active", sc), A("scen_share", sc), A("pay_bal", sc),
                                        A("sav_rate", sc), A("cell_exposure", sc))),
    ("purchase_calcs", "Расчётов «Планирую покупку» за пилот", "шт.", FMT_INT,
     lambda sc: "=%s*%s*%s/12*%s" % (A("pilot_active", sc), A("scen_share", sc), A("p_purch", sc),
                                     A("cell_exposure", sc))),
    ("credit_issues", "Выдач карт и рассрочек из расчёта покупки за пилот", "шт.", "0.0",
     lambda sc: "=%s*%s*%s*%s" % (A("pilot_active", sc), A("scen_share", sc), A("purch_pm", sc),
                                  A("cell_exposure", sc))),
    ("cost_before_scale", "Затраты сценарного канала до начала раскатки (C7)", "млн ₽", FMT_MLN,
     lambda sc: "=SUMPRODUCT(%s,%s)/1000000" % (crange(sc, "C7"), crange(sc, "pre_scale"))),
    ("cost_pilot_phase", "из них с начала пилота до раскатки", "млн ₽", FMT_MLN,
     lambda sc: "=SUMPRODUCT(%s,%s)/1000000" % (crange(sc, "C7"), crange(sc, "in_pilot"))),
    ("rev_pilot_phase", "Доход сценарного канала с начала пилота до раскатки (R10–R14)", "млн ₽", "#,##0.00;[Red]-#,##0.00",
     lambda sc: "=(SUMPRODUCT(%s,%s)+SUMPRODUCT(%s,%s))/1000000" % (crange(sc, "scen_net"), crange(sc, "in_pilot"),
                                                                    crange(sc, "C7"), crange(sc, "in_pilot"))),
]
CELL_MLN = {"balance_cell", "cost_before_scale", "cost_pilot_phase", "rev_pilot_phase"}
CELL_JSON = {k: (k + "_mln_rub" if k in CELL_MLN else k) for k, *_ in PILOT_CELL}
CELL_JSON["cards_before_monet"] = "cards_before_monet"

PILOT_ROWS = [
    # (ключ модели, ключ JSON, название, единица, формат, формула(сценарий))
    ("clients", "clients", "Клиентов в пилоте (тест + контроль)", "чел.", FMT_INT, lambda sc: "=" + A("pilot_n", sc)),
    ("test", "test_group", "Тестовая группа", "чел.", FMT_INT,
     lambda sc: "=%s*%s" % (A("pilot_n", sc), A("test_share", sc))),
    ("u_pilot", "u_test_group", "Доля подключивших во всей тестовой группе к концу пилота (u, Б12)", "доля", FMT_PCT,
     lambda sc: "=" + A("u_pilot", sc)),
    ("test_conn", "test_connected", "Подключат календарь в тестовой группе", "чел.", FMT_INT,
     lambda sc: "=%s*%s*%s" % (A("pilot_n", sc), A("test_share", sc), A("u_pilot", sc))),
    ("test_active", "test_active", "Активные пользователи в тестовой группе", "чел.", FMT_INT,
     lambda sc: "=" + A("pilot_active", sc)),
    ("act_share_test", "active_share_of_test_group", "Доля активных во всей тестовой группе (Б13 = u × R1)", "доля",
     FMT_PCT2, lambda sc: "=" + A("act_share_test", sc)),
    ("pilot_frac", "test_share_of_salary_mau", "Доля зарплатных MAU в тестовой группе", "доля", "0.00%",
     lambda sc: "=" + A("pilot_frac", sc)),
    ("m_pilot", "start_month", "Месяц начала пилота", "мес.", "0", lambda sc: "=" + A("m_pilot", sc)),
    ("gate_month", "gate_month", "Гейт 1: итоговый отчёт пилота", "мес.", "0", lambda sc: "=" + A("gate_month", sc)),
    ("m_scale", "scale_start_month", "Начало раскатки календаря без кредита", "мес.", "0",
     lambda sc: "=" + A("m_scale", sc)),
    ("m_partner", "partner_offers_month", "Партнёрские офферы для всех подключивших", "мес.", "0",
     lambda sc: "=" + A("m_partner", sc)),
    ("m_monet", "credit_for_all_month", "Гейт 2: кредитные предложения для всех (С10; 61 — не в горизонте модели)",
     "мес.", "0", lambda sc: "=" + A("m_monet", sc)),
    ("cost_to_gate", "costs_to_gate_mln_rub", "Затраты до гейта 1: MVP и пилот", "млн ₽", FMT_MLN,
     lambda sc: "=(SUM(%s)-SUMPRODUCT(%s,%s))/1000000" % (crange(sc, "Ctot"), crange(sc, "Ctot"), crange(sc, "fwd"))),
    ("cost_pilot_to_gate", "costs_pilot_to_gate_mln_rub", "из них с начала пилота до гейта 1", "млн ₽", FMT_MLN,
     lambda sc: "=(SUM(%s)-SUMPRODUCT(%s,%s)-SUMPRODUCT(%s,%s)+SUMPRODUCT(%s,%s))/1000000" % (
         crange(sc, "Ctot"), crange(sc, "Ctot"), crange(sc, "fwd"), crange(sc, "Ctot"), crange(sc, "pre_scale"),
         crange(sc, "Ctot"), crange(sc, "in_pilot"))),
    ("loss_stop_gate", "loss_if_stopped_at_gate_mln_rub",
     "Цена пилота: потери, если остановиться на гейте 1 (до налога, без дисконта)", "млн ₽", FMT_MLN,
     lambda sc: "=-INDEX(%s,1,%s)/1000000" % (crange(sc, "cum"), A("gate_month", sc))),
    ("pv_to_gate", "pv_to_gate_mln_rub", "То же после налога и с дисконтом к месяцу 0", "млн ₽", FMT_MLN,
     lambda sc: "=(%s-%s)*%s/1000000" % ("SUMPRODUCT(%s,%s)" % (crange(sc, "profit"), crange(sc, "df")),
                                         sp(sc, "profit", "fwd"), taxf(sc))),
    ("cost_before_scale", "costs_before_scale_mln_rub", "Затраты до начала раскатки", "млн ₽", FMT_MLN,
     lambda sc: "=SUMPRODUCT(%s,%s)/1000000" % (crange(sc, "Ctot"), crange(sc, "pre_scale"))),
    ("rev_pilot_phase", "revenue_pilot_to_scale_mln_rub", "Доход и экономия с начала пилота до раскатки", "млн ₽",
     FMT_MLN, lambda sc: "=SUMPRODUCT(%s,%s)/1000000" % (crange(sc, "Rtot"), crange(sc, "in_pilot"))),
]
PILOT_ROW = {}


def _sp_base(key, mask="fwd_dec"):
    return sp("base", key, mask)


def write_pilot(ws, data):
    ws["A1"] = "Пилот: сколько стоит, какое решение на гейте и что измерит"
    ws["A1"].font = TITLE
    ws["A2"] = ("Пилот — 4 недели подготовки, 12 недель на 320 000 зарплатных клиентах банка-партнёра (тест и контроль "
                "поровну; внутри теста — ячейки «сценарии вкл» и «сценарии выкл» по 80 000) и 2 недели на отчёт. "
                "Гейт 1 — календарь без кредита для всех; гейт 2 — кредитные предложения для всех, когда кредитная "
                "когорта набрала объём и прожила 6 месяцев. Денежные суммы — млн ₽, если не указано иное.")
    ws["A2"].alignment = WRAP
    ws.merge_cells("A2:G2")
    ws.row_dimensions[2].height = 58
    header_row(ws, 4, ["", "Показатель", "Ед.", P.SCEN_RU["pess"], P.SCEN_RU["base"], P.SCEN_RU["opt"]])
    r = 5
    for key, jkey, name, unit, fmt, fn in PILOT_ROWS:
        PILOT_ROW[key] = r
        ws.cell(row=r, column=2, value=name).alignment = WRAP
        ws.cell(row=r, column=3, value=unit)
        for i, sc in enumerate(P.SCEN):
            setc(ws, "%s%d" % ("DEF"[i], r), fn(sc), fmt, ref="scenarios.%s.pilot.%s" % (sc, jkey),
                 font=BOLD if key == "loss_stop_gate" else None)
        r += 1
    # ---------------- Решение на гейте 1
    r += 1
    ws.cell(row=r, column=2, value="Решение на гейте 1: NPV вперёд от гейта (после налога, с дисконтом к месяцу 0)").font = H2
    r += 1
    note(ws, r, ("На гейте затраты до него уже понесены, поэтому решение — по NPV вперёд от гейта. Горизонт решения — "
                 "3 года от начала раскатки (С16), 5 лет — справочно. Месяц гейта 2 (С10) — как во входах."), 7, 30)
    r += 1
    header_row(ws, r, ["", "Горизонт", "Ед.", P.SCEN_RU["pess"], P.SCEN_RU["base"], P.SCEN_RU["opt"],
                       "Банк-лидер (база)"])
    r += 1
    FWD = "gate.forward_npv_mln_rub.%s.%s"
    fwd_rows = [("to_36", "NPV вперёд от гейта 1 до месяца 36", "млн ₽", FMT_MLN),
                ("decision", "NPV вперёд от гейта 1 за горизонт решения: 3 года от начала раскатки", "млн ₽", FMT_MLN),
                ("decision_end_month", "Последний месяц горизонта решения (С17)", "мес.", "0"),
                ("to_60", "NPV вперёд от гейта 1 до месяца 60 (справочно)", "млн ₽", FMT_MLN)]
    fwd_row = {}
    for kind, name, unit, fmt in fwd_rows:
        fwd_row[kind] = r
        ws.cell(row=r, column=2, value=name).alignment = WRAP
        ws.cell(row=r, column=3, value=unit)
        for i, w in enumerate(["pess", "base", "opt", "leader"]):
            if kind == "decision_end_month":
                f = "=" + A("dec_end", CALC_SCEN[w])
            else:
                f = fwd_formula(w, kind)
            setc(ws, "%s%d" % ("DEFG"[i], r), f, fmt, ref=FWD % (w, kind), font=BOLD if kind == "decision" else None)
        r += 1
    r += 1
    ws.cell(row=r, column=2, value="Пороги гейта 1 (базовый сценарий): NPV вперёд от гейта = 0").font = H2
    r += 1
    header_row(ws, r, ["", "Величина по итогам пилота", "Ед.", "Горизонт решения", "5 лет (справочно)",
                       "Значение в базе", "Запас базы над порогом"])
    ws.row_dimensions[r].height = 30
    r += 1
    TH = "gate.thresholds.%s.%s"

    def conn_thr(mask):
        return "%s*%s/(%s-%s)" % (A("conn_share"), _sp_base("fixed", mask), _sp_base("Rtot", mask),
                                  _sp_base("Vtot", mask))

    def act_thr(mask):
        return "%s*(%s+%s+%s)/(%s-%s-%s)" % (A("active_share"), _sp_base("V1", mask), _sp_base("V3", mask),
                                             _sp_base("fixed", mask), _sp_base("Rtot", mask), _sp_base("V2", mask),
                                             _sp_base("V4", mask))
    thr = [
        ("u", "Подключение во всей тестовой группе к концу пилота (u) при активности базы", FMT_PCT,
         lambda m: "=%s/%s" % (conn_thr(m), A("conn_bridge")), "=" + A("u_pilot")),
        ("active_share", "Месячная активность подключивших (R1) при подключении базы", FMT_PCT,
         lambda m: "=" + act_thr(m), "=" + A("active_share")),
        ("active_users_share_of_test_group", "Правило гейта 1: доля активных пользователей во всей тестовой группе "
         "(u × R1)", FMT_PCT2, lambda m: "=%s/%s*%s" % (conn_thr(m), A("conn_bridge"), A("active_share")),
         "=" + A("act_share_test")),
    ]
    thr_row = {}
    for key, name, fmt, fn, basev in thr:
        thr_row[key] = r
        ws.cell(row=r, column=2, value=name).alignment = WRAP
        ws.cell(row=r, column=3, value="доля")
        setc(ws, "D%d" % r, fn("fwd_dec"), fmt, ref=TH % ("decision", key), font=BOLD)
        setc(ws, "E%d" % r, fn("fwd"), fmt, ref=TH % ("five_years", key))
        setc(ws, "F%d" % r, basev, fmt)
        setc(ws, "G%d" % r, "=F%d/D%d-1" % (r, r), FMT_PCT, ref="gate.margin_over_threshold.%s" % key)
        ws.row_dimensions[r].height = 30
        r += 1
    ws.cell(row=r, column=2, value=("NPV вперёд за горизонт решения, если активность — как в пессимистичном "
                                    "сценарии (Б5)")).alignment = WRAP
    ws.cell(row=r, column=3, value="млн ₽")
    setc(ws, "D%d" % r, "=(%s/%s*(%s-%s-%s)-%s-%s-%s)*(1-%s)/1000000" % (
        A("active_share", "pess"), A("active_share"), _sp_base("Rtot"), _sp_base("V2"), _sp_base("V4"),
        _sp_base("V1"), _sp_base("V3"), _sp_base("fixed"), A("tax")), FMT_MLN,
        ref="gate.forward_npv_decision_low_activity_mln_rub")
    setc(ws, "E%d" % r, "=(%s/%s*(%s-%s-%s)-%s-%s-%s)*(1-%s)/1000000" % (
        A("active_share", "pess"), A("active_share"), _sp_base("Rtot", "fwd"), _sp_base("V2", "fwd"),
        _sp_base("V4", "fwd"), _sp_base("V1", "fwd"), _sp_base("V3", "fwd"), _sp_base("fixed", "fwd"), A("tax")),
        FMT_MLN, ref="gate.forward_npv_60_low_activity_mln_rub")
    setc(ws, "F%d" % r, "=" + A("active_share", "pess"), FMT_PCT)
    ws.row_dimensions[r].height = 30
    r += 1
    ws.cell(row=r, column=2, value=("Пилот как опцион: при какой вероятности исхода не хуже оптимистичного "
                                    "затраты до гейта окупаются (PV затрат до гейта / NPV вперёд оптимистичного)")
            ).alignment = WRAP
    ws.cell(row=r, column=3, value="доля")
    setc(ws, "D%d" % r, "=-E%d/F%d" % (PILOT_ROW["pv_to_gate"], fwd_row["decision"]), FMT_PCT, font=BOLD,
         ref="gate.option_break_even_probability")
    ws.row_dimensions[r].height = 44
    r += 2
    # ---------------- Гейт 2
    ws.cell(row=r, column=2, value="Гейт 2: кредитные предложения для всех — по объёму когорты").font = H2
    r += 1
    header_row(ws, r, ["", "Показатель", "Ед.", P.SCEN_RU["pess"], P.SCEN_RU["base"], P.SCEN_RU["opt"]])
    r += 1
    G2 = "gate2.%s.%s"
    g2_rows = [
        ("credit_share", "Кредитная доля раскатки до гейта 2 (С6)", "доля", "0%", lambda sc: "=" + A("credit_share", sc)),
        ("dpd30_base", "Просрочка 30+ на 3-м месяце жизни: база когорты «из рассылки» (С7)", "доля", "0.0%",
         lambda sc: "=" + A("cohort_p", sc)),
        ("dpd30_max", "Граница «не хуже»: С7 × (1 + С8)", "доля", "0.00%",
         lambda sc: "=%s*(1+%s)" % (A("cohort_p", sc), A("cohort_margin", sc))),
        ("cohort_needed", "Нужно «мостиков» и рассрочек в когорте (С9)", "шт.", FMT_INT,
         lambda sc: "=" + A("cohort_n", sc)),
        ("cohort_month", "Месяц, когда когорта набрала объём", "мес.", "0",
         lambda sc: '=IF(1+SUM(%s)>60,"не набирается за 60 мес.",1+SUM(%s))' % (crange(sc, "cohort_flag"),
                                                                                crange(sc, "cohort_flag"))),
        ("credit_for_all_month_calc", "Гейт 2 по расчёту: месяц набора + 7 (6 месяцев жизни и месяц на решение)",
         "мес.", "0", lambda sc: "=MIN(61,1+SUM(%s)+7)" % crange(sc, "cohort_flag")),
        ("credit_for_all_month", "Гейт 2 во входах модели (С10)", "мес.", "0", lambda sc: "=" + A("m_monet", sc)),
        ("cohort_issues_before_gate2", "«Мостиков» и рассрочек когорты до гейта 2", "шт.", FMT_INT,
         lambda sc: "=SUMPRODUCT(%s,%s)" % (crange(sc, "cohort_new"), crange(sc, "pre_monet"))),
        ("cards_before_gate2", "Карт из расчёта покупки до гейта 2 (вывод SC15 — от 50 карт)", "шт.", "0.0",
         lambda sc: "=SUMPRODUCT(%s,%s)*%s*%s" % (crange(sc, "act_scen_credit"), crange(sc, "pre_monet"),
                                                 A("purch_pm", sc), A("card_share", sc))),
        ("credit_actives_avg_2028", "Активных с кредитными предложениями в 2028 году, в среднем", "чел.", FMT_INT,
         lambda sc: "=AVERAGE(%s)" % cyear(sc, "act_credit", 1)),
    ]
    g2_row = {}
    for key, name, unit, fmt, fn in g2_rows:
        g2_row[key] = r
        ws.cell(row=r, column=2, value=name).alignment = WRAP
        ws.cell(row=r, column=3, value=unit)
        for i, sc in enumerate(P.SCEN):
            setc(ws, "%s%d" % ("DEF"[i], r), fn(sc), fmt, ref=G2 % (sc, key))
        r += 1
    ws.cell(row=r, column=2, value="Проверка: С10 = расчёт по когорте")
    for i, sc in enumerate(P.SCEN):
        col = "DEF"[i]
        setc(ws, "%s%d" % (col, r), '=IF(%s%d=%s%d,"совпадает","не совпадает")' % (
            col, g2_row["credit_for_all_month_calc"], col, g2_row["credit_for_all_month"]))
    r += 2
    # ---------------- Ячейка сценариев
    ws.cell(row=r, column=2, value="Ячейка «сценарии вкл»: экспозиция ≈ 2,5 месяца, разница «вкл − выкл»").font = H2
    r += 1
    header_row(ws, r, ["", "Показатель", "Ед.", P.SCEN_RU["pess"], P.SCEN_RU["base"], P.SCEN_RU["opt"]])
    r += 1
    for key, name, unit, fmt, fn in PILOT_CELL:
        ws.cell(row=r, column=2, value=name).alignment = WRAP
        ws.cell(row=r, column=3, value=unit)
        for i, sc in enumerate(P.SCEN):
            setc(ws, "%s%d" % ("DEF"[i], r), fn(sc), fmt, ref="scenarios.%s.pilot.scenario_cell.%s" % (sc, CELL_JSON[key]))
        r += 1
    r += 1
    # ---------------- Безубыточность
    ws.cell(row=r, column=2, value="Безубыточность по конверсии (базовый сценарий)").font = H2
    r += 1
    be = [
        ("Б4 — доля подключивших за первый год раскатки (база)", "=" + A("conn_share"), FMT_PCT),
        ("Б4, при которой NPV за 3 года от начала проекта = 0", "=%s!%s" % (q(SH_SENS), SENS["connection_share_npv3_zero"]), FMT_PCT),
        ("Б4, при которой NPV за 5 лет = 0", "=%s!%s" % (q(SH_SENS), SENS["connection_share_npv5_zero"]), FMT_PCT),
        ("Б4 для годовой безубыточности в 2029 году", "=%s!%s" % (q(SH_SENS), SENS["connection_share_annual_break_even_2029"]), FMT_PCT),
        ("Доля активных среди подключивших для NPV за 3 года = 0", "=%s!%s" % (q(SH_SENS), SENS["active_share_npv3_zero"]), FMT_PCT),
        ("Во сколько раз должна вырасти конверсия в кредит, чтобы кредит один окупил проект",
         "=%s!%s" % (q(SH_SENS), SENS["credit_conversion_multiplier_npv3_zero"]), "0.0"),
        ("Сценарий выплаты: перевод после карточки — гипотеза пилота (%s)" % _code("pay_conv"), "=" + A("pay_conv"),
         FMT_PCT),
        ("Перевод после карточки, при котором вклад сценарного канала за 3 года = 0",
         "=%s!%s" % (q(SH_SENS), SENS["scenario_channel_payday_conversion_npv3_zero"]), FMT_PCT),
        ("Доля новых денег в остатках — гипотеза раскатки (%s)" % _code("pay_new"), "=" + A("pay_new"), FMT_PCT),
        ("Доля новых денег, при которой остатки сценария выплаты окупаются сами (%s)" % _code("pay_be_new"),
         "=%s!%s" % (q(SH_SENS), SENS["payday_new_money_share_break_even"]), FMT_PCT),
        ("Доля новых денег, при которой вклад сценарного канала за 3 года = 0",
         "=%s!%s" % (q(SH_SENS), SENS["scenario_channel_new_money_share_npv3_zero"]), FMT_PCT),
        ("Снижение оттока от сценариев, при котором вклад сценарного канала за 3 года = 0",
         "=%s!%s" % (q(SH_SENS), SENS["scenario_channel_churn_reduction_pp_npv3_zero"]), "0.00%"),
    ]
    for name, f, fmt in be:
        ws.cell(row=r, column=2, value=name).alignment = WRAP
        setc(ws, "E%d" % r, f, fmt, font=BOLD)
        r += 1
    r += 1
    ws.cell(row=r, column=2, value=("Вклад сценарного канала в NPV за 3 года, млн ₽: доля новых денег (строки) × "
                                    "перевод после карточки выплаты (столбцы), остальное — база")).font = H2
    r += 1
    hr = r
    ws.cell(row=hr, column=2, value="Новые деньги \\ перевод").font = BOLD
    b = "base"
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
                cref(b, "scen_net", "E"), cref(b, "R10", "E"), k_pay(), rr_, A("ftp_liab"), A("cur_rate"),
                A("sav_rate"), A("cur_rate"), mc, hr, A("pay_conv"))
            setc(ws, "%s%d" % (mc, rr_), f, FMT_MLN,
                 ref="sensitivity.grid_scenario_channel_npv_3y_mln_rub.values.%d.%d" % (i, j))
    r = hr + len(M.GRID_NEW) + 2
    # ---------------- Мощность
    r = write_power(ws, r)
    r += 1
    # ---------------- Что проверит пилот
    ws.cell(row=r, column=2, value="Что проверит пилот, что — раскатка с контрольной группой и данные банка").font = H2
    r += 1
    header_row(ws, r, ["", "Драйвер модели", "Величины", "Где проверяем", "Доля в доходе за 3 года (база)",
                       "Метрики", ""])
    ws.row_dimensions[r].height = 30
    r += 1
    for i, c in enumerate(data["pilot_checks"]):
        ws.cell(row=r, column=2, value=c["driver"]).alignment = WRAP
        ws.cell(row=r, column=3, value=c["codes"]).alignment = WRAP
        ws.cell(row=r, column=4, value=c["where"]).alignment = WRAP
        if c["revenue_share_3y"] is not None:
            revs = PILOT_CHECK_REV[i]
            f = "=(%s)/%s" % ("+".join(cref(b, k, "E") for k in revs), cref(b, "Rtot", "E"))
            setc(ws, "E%d" % r, f, FMT_PCT, ref="pilot_checks.%d.revenue_share_3y" % i)
        else:
            ws.cell(row=r, column=5, value="—")
        ws.cell(row=r, column=6, value=c["metrics"]).alignment = WRAP
        ws.merge_cells(start_row=r, start_column=6, end_row=r, end_column=7)
        ws.row_dimensions[r].height = 58
        r += 1
    r += 1
    ws.cell(row=r, column=2, value="Что нужно от банка до пилота").font = H2
    r += 1
    header_row(ws, r, ["", "Данные", "Величины", "На что влияет"])
    r += 1
    for item in data["bank_data_requests"]:
        ws.cell(row=r, column=2, value=item["data"]).alignment = WRAP
        ws.cell(row=r, column=3, value=item["codes"]).alignment = WRAP
        ws.cell(row=r, column=4, value=item["affects"]).alignment = WRAP
        ws.merge_cells(start_row=r, start_column=4, end_row=r, end_column=6)
        ws.row_dimensions[r].height = 30
        r += 1
    ws.column_dimensions["A"].width = 3
    ws.column_dimensions["B"].width = 60
    ws.column_dimensions["C"].width = 14
    for col in "DEFG":
        ws.column_dimensions[col].width = 18


POWER_ROWS = [
    # (ключ, название, единица, формат, формула(сценарий, ячейки уже записанных строк))
    ("n_test", "Тестовая группа пилота", "чел.", FMT_INT, lambda sc, R: "=%s*%s" % (A("pilot_n", sc), A("test_share", sc))),
    ("n_control", "Контрольная группа пилота", "чел.", FMT_INT,
     lambda sc, R: "=%s*(1-%s)" % (A("pilot_n", sc), A("test_share", sc))),
    ("n_holdout", "Постоянная контрольная группа на раскатке (С11)", "чел.", FMT_INT,
     lambda sc, R: "=%s*%s*1000000" % (A("holdout", sc), A("salary_mau", sc))),
    ("n_rollout", "Зарплатные клиенты с календарём на раскатке", "чел.", FMT_INT,
     lambda sc, R: "=(1-%s)*%s*1000000" % (A("holdout", sc), A("salary_mau", sc))),
    ("act_share_pilot", "Доля активных среди всех клиентов теста (Б13)", "доля", FMT_PCT2,
     lambda sc, R: "=" + A("act_share_test", sc)),
    ("act_share_rollout", "Доля активных среди всех клиентов раскатки (Б4 × Б5)", "доля", FMT_PCT2,
     lambda sc, R: "=%s*%s" % (A("conn_share", sc), A("active_share", sc))),
    ("k_pilot", "√(1/n₁ + 1/n₂): пилот", "", "0.000000",
     lambda sc, R: "=(1/%s+1/%s)^0.5" % (R("n_test"), R("n_control"))),
    ("k_rollout", "√(1/n₁ + 1/n₂): раскатка", "", "0.000000",
     lambda sc, R: "=(1/%s+1/%s)^0.5" % (R("n_holdout"), R("n_rollout"))),
    ("churn_p_pilot", "Отток за окно пилота (М3) без календаря", "доля", FMT_PCT,
     lambda sc, R: "=1-(1-%s)^(%s/12)" % (A("churn", sc), A("churn_obs", sc))),
    ("churn_p_rollout", "Отток за окно контрольной группы (С12) без календаря", "доля", FMT_PCT,
     lambda sc, R: "=1-(1-%s)^(%s/12)" % (A("churn", sc), A("holdout_months", sc))),
    ("churn_itt_pilot", "Отток (R4): эффект в пилоте по ITT за окно М3", "доля", "0.000%",
     lambda sc, R: "=%s*%s*%s/12" % (R("act_share_pilot"), A("dchurn", sc), A("churn_obs", sc))),
    ("churn_mde_pilot", "Отток: MDE пилота за окно М3", "доля", "0.000%",
     lambda sc, R: "=%s*(%s*(1-%s))^0.5*%s" % (A("z_two", sc), R("churn_p_pilot"), R("churn_p_pilot"), R("k_pilot"))),
    ("churn_mde_pilot_active_pa", "Отток: MDE пилота на активного пользователя, п. п. в год (база эффекта — У2)",
     "п. п. в год", "0.00%", lambda sc, R: "=%s/%s/(%s/12)" % (R("churn_mde_pilot"), R("act_share_pilot"),
                                                               A("churn_obs", sc))),
    ("churn_itt_rollout", "Отток: эффект на раскатке по ITT за С12 месяцев", "доля", "0.000%",
     lambda sc, R: "=%s*%s*%s/12" % (R("act_share_rollout"), A("dchurn", sc), A("holdout_months", sc))),
    ("churn_mde_rollout", "Отток: MDE раскатки за С12 месяцев", "доля", "0.000%",
     lambda sc, R: "=%s*(%s*(1-%s))^0.5*%s" % (A("z_two", sc), R("churn_p_rollout"), R("churn_p_rollout"),
                                               R("k_rollout"))),
    ("churn_mde_rollout_active_pa", "Отток: MDE раскатки на активного пользователя, п. п. в год", "п. п. в год",
     "0.00%", lambda sc, R: "=%s/%s/(%s/12)" % (R("churn_mde_rollout"), R("act_share_rollout"),
                                                A("holdout_months", sc))),
    ("churn_mde_default_lo_pa", "Рычаг «календарь по умолчанию»: MDE пилота на активного при доле активных М5",
     "п. п. в год", "0.00%", lambda sc, R: "=%s/%s/(%s/12)" % (R("churn_mde_pilot"), A("default_act_lo", sc),
                                                               A("churn_obs", sc))),
    ("churn_mde_default_hi_pa", "То же при доле активных М6", "п. п. в год", "0.00%",
     lambda sc, R: "=%s/%s/(%s/12)" % (R("churn_mde_pilot"), A("default_act_hi", sc), A("churn_obs", sc))),
    ("spend_itt_pilot", "Траты (R5): эффект в пилоте по ITT, доля трат", "доля", "0.000%",
     lambda sc, R: "=%s*(%s+%s)" % (R("act_share_pilot"), A("uplift_cal", sc), A("uplift_mcc", sc))),
    ("spend_mde_pilot", "Траты: MDE пилота при разбросе трат М4", "доля", "0.000%",
     lambda sc, R: "=%s*%s*%s" % (A("z_two", sc), A("spend_cv", sc), R("k_pilot"))),
    ("spend_itt_rollout", "Траты: эффект на раскатке по ITT", "доля", "0.000%",
     lambda sc, R: "=%s*(%s+%s)" % (R("act_share_rollout"), A("uplift_cal", sc), A("uplift_mcc", sc))),
    ("spend_mde_rollout", "Траты: MDE раскатки", "доля", "0.000%",
     lambda sc, R: "=%s*%s*%s" % (A("z_two", sc), A("spend_cv", sc), R("k_rollout"))),
    ("newmoney_effect_cell", "Доля новых денег (Д12): прирост всех остатков на клиента ячейки по ITT", "₽", FMT_RUB2,
     lambda sc, R: "=%s*%s*%s" % (R("act_share_pilot"), A("pay_bal", sc), A("pay_new", sc))),
    ("newmoney_sigma_cell", "Эффект ячейки ловится, только если разброс остатков клиентов не больше", "₽", FMT_RUB,
     lambda sc, R: "=%s/(%s*(2/(%s*%s))^0.5)" % (R("newmoney_effect_cell"), A("z_two", sc), R("n_test"),
                                                 A("scen_share", sc))),
    ("newmoney_effect_rollout", "То же на раскатке: прирост всех остатков на клиента по ITT", "₽", FMT_RUB2,
     lambda sc, R: "=%s*%s*%s" % (R("act_share_rollout"), A("pay_bal", sc), A("pay_new", sc))),
    ("newmoney_sigma_rollout", "Эффект раскатки ловится, только если разброс остатков не больше", "₽", FMT_RUB,
     lambda sc, R: "=%s/(%s*%s)" % (R("newmoney_effect_rollout"), A("z_two", sc), R("k_rollout"))),
    ("loss_itt_pilot", "Потери по картам (R8): эффект в пилоте по ITT, доля потерь группы", "доля", "0.000%",
     lambda sc, R: "=%s*%s" % (R("act_share_pilot"), A("loss_red", sc))),
    ("loss_itt_rollout", "Потери по картам: эффект на раскатке по ITT", "доля", "0.000%",
     lambda sc, R: "=%s*%s" % (R("act_share_rollout"), A("loss_red", sc))),
]


def write_power(ws, r):
    ws.cell(row=r, column=2, value="Мощность проверки: что измерит пилот, а что — раскатка с контрольной группой").font = H2
    r += 1
    note(ws, r, ("MDE = М1 × σ × √(1/n₁ + 1/n₂): двусторонняя значимость 5 %, мощность 80 %. Эффект по ITT — "
                 "разница на всю группу, в том числе неподключившихся; на активного — делим на долю активных. "
                 "Без поправок на стратификацию и CUPED: с ними MDE ниже, но не в разы."), 7, 44)
    r += 1
    header_row(ws, r, ["", "Показатель", "Ед.", P.SCEN_RU["pess"], P.SCEN_RU["base"], P.SCEN_RU["opt"]])
    r += 1
    rows = {}
    for key, name, unit, fmt, fn in POWER_ROWS:
        rows[key] = r
        ws.cell(row=r, column=2, value=name).alignment = WRAP
        ws.cell(row=r, column=3, value=unit)
        for i, sc in enumerate(P.SCEN):
            col = "DEF"[i]

            def R(k, col=col):
                return "%s%d" % (col, rows[k])
            setc(ws, "%s%d" % (col, r), fn(sc, R), fmt, ref="power.%s.%s" % (sc, key),
                 font=BOLD if key.endswith("_pa") else None)
        r += 1
    return r


def write_sources(ws):
    ws["A1"] = "Источники"
    ws["A1"].font = TITLE
    ws["A2"] = ("Все ссылки открыты и проверены; дата — в столбце «Проверено»: %s или %s (источники сценарного "
                "канала, налога, ключевая ставка, рентабельность капитала и обзор финансовой стабильности)."
                % (P.CHECKED, P.CHECKED_NEW))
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
        "Взгляд банка, в приложении которого работает календарь. База — банк из топ-10: 27 млн MAU, 36 % из них — зарплатные клиенты (оценка рынка, сценарий 2). Банк-лидер — только оценка масштаба; у него ИТ банка и постоянная инфраструктура дороже (Б14, Б15).",
        "Месяц 1 — январь 2027. P&L, ROI и NPV — за 3 года (2027–2029); срок окупаемости ищем на 60 месяцах, годы 4–5 — продление тех же допущений. NPV — поток после налога на прибыль 25 % (убыток проекта уменьшает налог банка по другим операциям), дисконтированный ставкой 22,6 % — доходностью капитала после налога. P&L и ROI — до налога. Окупаемость — простая; дисконтированная — отдельной строкой.",
        "Доход и экономия — инкрементальный эффект: тест против контроля, за вычетом фондирования (FTP активов для кредита, FTP пассивов для остатков), стоимости риска, капитала и каннибализации. Кредит — только при прогнозе нехватки или крупного платежа, рядом с бесплатной альтернативой; данные импортированных выписок в кредитные решения без отдельного согласия не попадают и кредитное предложение не увеличивают (правило И-4).",
        "Два гейта. Гейт 1 — итог пилота: календарь без кредитных предложений раскатывается на всех; правило — лист «Пилот», блок «Решение на гейте 1». До гейта 2 кредитные предложения видят тестовая группа пилота и случайная кредитная доля раскатки; гейт 2 — когда кредитная когорта набрала объём для проверки «не хуже» и прожила 6 месяцев. Постоянная контрольная группа 10 % на 24 месяца раскатки измеряет удержание, которое пилот не измерит.",
        "Сценарии «что будет, если…» — канал продуктов банка: доход R10–R14 и затраты C7 — разница ячеек «сценарии вкл» − «сценарии выкл»; остальные драйверы — эффект календаря без сценариев.",
        "Листы: «Допущения» — все входные величины со статусом и источником (синие можно менять); «Юнит-экономика» — на активного пользователя в год; «Сценарии»; «P&L 3 года»; «ROI и окупаемость» — с блоком «Было → стало»; «Чувствительность» — торнадо, точки безубыточности, стресс, сетки, рычаги; «Пилот» — гейты, ячейка сценариев, мощность проверки, что проверит пилот; «Источники»; «Расчёт — …» — помесячные формулы.",
        "Пересчёт: книга считается формулами при открытии. Числа сверены с независимым пересчётом кода модели, с JSON и с текстом отчёта. Значения на светло-жёлтом фоне (блоки «Было → стало» и «Рычаги») — полный пересчёт модели при изменённых входах; их тоже сверяет проверка.",
    ]
    r = 3
    for line in lines:
        ws.cell(row=r, column=1, value=line).alignment = WRAP
        ws.merge_cells(start_row=r, start_column=1, end_row=r, end_column=8)
        ws.row_dimensions[r].height = 58
        r += 1
    r += 1
    ws.cell(row=r, column=1, value="Главное (базовый сценарий, банк из топ-10)").font = H2
    r += 1
    S = q(SH_SCEN)
    key = [
        ("NPV за 3 года после налога, млн ₽", "=%s!E%d" % (S, SCEN_ROWS["npv_3y"]), FMT_MLN),
        ("NPV за 5 лет после налога, млн ₽", "=%s!E%d" % (S, SCEN_ROWS["npv_5y"]), FMT_MLN),
        ("ROI за 3 года (до налога)", "=%s!E%d" % (S, SCEN_ROWS["roi_3y"]), FMT_PCT),
        ("Простая окупаемость, месяц", "=%s!E%d" % (S, SCEN_ROWS["payback"]), "0"),
        ("Дисконтированная окупаемость, месяц", "=%s!E%d" % (S, SCEN_ROWS["disc_payback"]), "0"),
        ("Цена пилота: потери, если остановиться на гейте 1, млн ₽", "=%s!E%d" % (S, SCEN_ROWS["loss_stop_gate"]), FMT_MLN),
        ("NPV вперёд от гейта 1 за горизонт решения, млн ₽", "=%s!E%d" % (S, SCEN_ROWS["fwd_dec"]), FMT_MLN),
        ("Правило гейта 1: доля активных во всей тестовой группе не ниже", "=" + REFS["gate.thresholds.decision.active_users_share_of_test_group"][0], FMT_PCT2),
        ("Вклад сценарного канала в NPV за 3 года, млн ₽", "=%s!E%d" % (S, SCEN_ROWS["scen_npv_3y"]), FMT_MLN),
        ("NPV за 3 года у банка-лидера, млн ₽", "=%s!G%d" % (q(SH_ROI), ROI_ROW["npv_3y"]), FMT_MLN),
        ("Запас банка-лидера по затратам (NPV за 3 года = 0)", "=%s!G%d" % (q(SH_ROI), ROI_ROW["cost_margin_3y"]), FMT_PCT),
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
    return total


# --------------------------------------------------------------- JSON
def mln(x):
    return None if x is None else x / 1e6


def payback_label(m):
    if m is None:
        return "за пределами 60 месяцев"
    return "месяц %d (%s)" % (m, month_name(m))


PILOT_CHECKS = [
    # (драйвер, величины, где проверяем, метрики, драйверы дохода для доли)
    ("Подключение и активность", "Б4, Б5, Б11–Б13", "пилот: гейт 1",
     "u — доля подключивших во всей тестовой группе к концу пилота; R1 — месячная активность подключивших; "
     "A1 (подключившие среди увидевших приглашение за 30 дней) — диагностика воронки, не порог", None),
    ("Кредит в момент нехватки: конверсии и ранний риск", "К3, К11", "пилот",
     "B1, B2 конверсия — диагностика, не условие успеха; FPD; B4 «мостик» погашен к выплате", ["R1", "R2"]),
    ("Кредит: риск когорты, каннибализация, вклад портфеля", "К6, К18, С6–С10", "гейт 2: когорта кредитной доли раскатки",
     "30+ на MOB 3 и NPL 90+ на MOB 6 не хуже когорты «из рассылки»; B14, B15 вклад портфеля больше нуля, "
     "каннибализация не выше 0,5", None),
    ("Накопительные цели", "Н1, Н4", "пилот — конверсия; раскатка — доля новых денег",
     "B8 конверсия в цель; B9 инкрементальные остатки; V8 проценты клиенту", ["R3"]),
    ("Удержание зарплатных клиентов", "У2, Д35", "раскатка с постоянной контрольной группой",
     "R2 отток активных пользователей против контрольной группы за 12 и 24 месяца раскатки", ["R4", "R11"]),
    ("Траты по карте банка", "Т2, Т3", "раскатка с контрольной группой; при разбросе трат М4 остаётся допущением",
     "B17 карточный оборот; доход признаётся, только если нижняя граница 90-процентного интервала выше нуля", ["R5"]),
    ("Экономия на раннем взыскании", "Э5–Э7", "пилот — срывы и просрочки; раскатка с постоянной контрольной группой",
     "V2 срывы и просрочки; B18 (а) клиенты в раннем взыскании на 1 000 клиентов — в пилоте только направление",
     ["R7"]),
    ("Потери по кредитным картам действующих держателей", "Э8",
     "раскатка с постоянной контрольной группой: опережающие индикаторы — с 6-го месяца, потери — MOB 12 и дальше",
     "B19 ожидаемые и фактические потери по картам, выданным до календаря; опережающие индикаторы — просрочка 1+ "
     "и 30+ дней у держателей", ["R8"]),
    ("Сценарий выплаты: остатки", "Д3, Д4, Д8, Д9, Д12", "пилот — показы, переводы, остатки; доля новых денег — раскатка",
     "SC1, SC6 (а), SC12, SC13, SC14; доля новых денег — прирост всех остатков (карта + сберегательные) к приросту "
     "сберегательных, не ниже Д14 по нижней границе интервала", ["R10"]),
    ("Расчёт покупки: карта и рассрочка", "Д15–Д18, Д25, Д28", "пилот — расчёты и доступность; погашение и риск — когорта кредитной доли",
     "SC2, SC7, SC5, SC6 (в); SC15 от 50 карт, SC16, SC17", ["R12", "R13"]),
    ("Партнёрские офферы", "П2–П6", "раскатка, после договоров с партнёрами", "B11 CTR, B12 оформления, B13 доход на 1 000 показов",
     ["R6"]),
    ("Обращения в контакт-центр", "Э9, Э11", "пилот — направление; раскатка с постоянной контрольной группой",
     "B18 (б) обращения в поддержку на 1 000 клиентов, в том числе по календарю и выпискам", ["R9"]),
    ("Импорт выписки другого банка", "В1, В2", "пилот", "I1 запросы выписки; I5 сквозная конверсия; I8 повторный импорт", None),
    ("Ценность для клиента", "Ц2, Ц5", "пилот", "V3 цена разрыва; V4 внешние займы; V5 отменённые подписки", None),
    ("Скоринг по признакам календаря", "Д34", "ретро-тест риск-подразделения после пилота",
     "B6 покрытие признаками; B7 прирост качества модели при том же риске", ["R14"]),
    ("Уровни банка: отток, маржа клиента, доля и долг держателей карт, стоимость риска", "У1, У3, Э1, Э4, К14",
     "данные банка до пилота", "управленческая отчётность: масштаб R4 и R8", None),
]
PILOT_CHECK_REV = [c[4] for c in PILOT_CHECKS]

BANK_DATA = [
    ("Отток зарплатных клиентов за 12 месяцев по причинам", "У1", "масштаб удержания R4 и R11"),
    ("Операционная маржа зарплатного клиента после FTP, риска и операционных расходов; маржа клиента, сменившего "
     "работодателя и оставшегося в банке", "У3", "масштаб удержания R4 и R11"),
    ("Доля активных клиентов с кредитной картой или лимитом, их средний долг и стоимость риска по картам",
     "Э1, Э4, К14", "масштаб экономии на потерях R8"),
    ("FTP активов и пассивов по срокам; ставка накопительного счёта для клиентов календаря", "Ф2, Ф10, Д11",
     "знак R3 и R10, порог доли новых денег Д14"),
    ("Коэффициент риска по продуктам и целевая достаточность капитала", "Ф13, Ф14", "стоимость капитала Ф15"),
    ("Требуемая доходность проекта", "Ф8", "ставка дисконтирования"),
    ("Разброс месячных трат и остатков клиентов", "М4, Д12", "мощность проверки трат и доли новых денег"),
    ("Доля клиентов с предодобренным лимитом и рассрочкой", "К1, К10", "объём кредитной когорты и месяц гейта 2"),
]

NOT_INCLUDED = [
    "Скоринг по данным импортированных выписок: без отдельного согласия клиента они не влияют на кредитные решения (правило продукта); выписка может только уменьшить или убрать кредитное предложение (правило И-4).",
    "Скоринг по признакам календаря для всего кредитного портфеля банка и рост одобрений при том же риске: в модели — только снижение ожидаемых потерь по новым кредитам календаря и сценариев (Д34), в базе — ноль до ретро-теста риск-подразделения.",
    "Проценты по картам из расчёта покупки, которые клиенты не погасили по плану: пока нет данных когорты, модель не считает их доходом (Д36 = 0), а долг этих клиентов несёт фондирование, риск и капитал. Траты после первой покупки и повторное использование лимита — в R5, к карте не прибавляем.",
    "Изменение карточных трат из-за сценария выплаты: если клиент откладывает деньги, которые иначе сразу потратил бы картой, интерчейндж банка немного снижается. Это видно в обороте B17 по ячейкам «вкл − выкл»; в модели не учтено.",
    "Новые клиенты, которые подключат календарь через импорт выписки своего зарплатного банка: по оценке рынка +0,2 млн человек у банка из топ-10 — отдельный сценарий, не база.",
    "Рост подключения после первого года раскатки (ориентир сверху — 43 % зарплатных MAU): в модели подключение остаётся на уровне первого года (Б11 = 1).",
    "Перевод зарплаты в банк по итогам импорта выписки и дальнейшее использование подключённых лимитов.",
    "Остаточная стоимость после 3-го года: NPV за 3 года — без неё; годы 4–5 — справочно, продление тех же допущений.",
]


def build_data(res, sens_rows, be, grid3, grid5, lead, casc, hist, grid_sc, gates, power, lev, ins):
    vb, vp, vo = ins
    data = {
        "meta": {
            "title": "Финансовая модель Финкалендаря",
            "version": "MVP v3, ноябрь 2026",
            "previous_version": "24.11.2026 до финансовой проверки",
            "author": "команда проекта",
            "checked": P.CHECKED,
            "checked_new": P.CHECKED_NEW,
            "perspective": "банк, в приложении которого работает календарь",
            "base_bank": "банк из топ-10: 27 млн MAU, 36 % — зарплатные клиенты (оценка рынка, сценарий 2)",
            "currency": "RUB",
            "money_unit": "млн ₽; NPV — после налога на прибыль, P&L, ROI и потери на гейте — до налога",
            "npv_basis": "поток после налога на прибыль 25 % с налоговым щитом, ставка 22,6 % после налога",
            "payback_basis": "простая окупаемость — накопленный поток без дисконта; дисконтированная — отдельно",
            "start_month": "2027-01",
            "horizon_months_pl_roi_npv": M.H,
            "horizon_months_payback": M.N,
            "discount_rate": P.BY_KEY["disc_rate"]["values"][1],
            "tax_rate": P.BY_KEY["tax"]["values"][1],
            "workbook": "finmodel.xlsx",
            "report": "finmodel.md",
        },
    }
    scen = {}
    for sc in P.SCEN:
        r = res[sc]
        yrs = r["years"]
        d = r["d"]
        sc_ = r["scen"]
        cell = r["pilot"]["cell"]
        pl = r["pilot"]
        tax = d["tax"]
        plm = {}
        for k in M.REV + M.COST + ["Rtot", "Ctot", "profit", "scen_net"]:
            arr = [mln(x) for x in yrs[k]]
            plm[k] = {"years": arr, "total_3y": sum(arr[:3])}
        prof = plm["profit"]["years"]
        plm["tax"] = {"years": [x * tax for x in prof], "total_3y": sum(x * tax for x in prof[:3])}
        plm["profit_after_tax"] = {"years": [x * (1 - tax) for x in prof], "total_3y": sum(x * (1 - tax) for x in prof[:3])}
        plm["cum"] = [mln(x) for x in r["cum_end_year"]]
        plm["cum_after_tax"] = [mln(x) * (1 - tax) for x in r["cum_end_year"]]
        plm["conn_thousand"] = [x / 1000 for x in r["conn_end_year"]]
        plm["act_thousand"] = [x / 1000 for x in r["act_avg_year"]]
        nb = r["npv_by"]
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
            "pl_mln_rub": plm,
            "totals_3y_mln_rub": {"revenue": mln(r["total_rev"]), "costs": mln(r["total_cost"]),
                                  "profit": mln(r["profit_3y"])},
            "roi_3y": r["roi"],
            "npv_3y_mln_rub": mln(r["npv"]),
            "npv_5y_mln_rub": mln(r["npv_5y"]),
            "npv_3y_pre_tax_mln_rub": mln(r["npv_pre"]),
            "npv_5y_pre_tax_mln_rub": mln(r["npv_pre_5y"]),
            "payback_month": r["payback"],
            "payback_label": payback_label(r["payback"]),
            "discounted_payback_month": r["disc_payback"],
            "discounted_payback_label": payback_label(r["disc_payback"]),
            "peak_funding_mln_rub": mln(r["peak"]),
            "cost_margin_3y": nb["profit"] / nb["Ctot"],
            "cost_margin_5y": nb["profit_5y"] / nb["Ctot_5y"],
            "connected_end_of_year": r["conn_end_year"][:3],
            "active_users_avg_by_year": r["act_avg_year"][:3],
            "revenue_npv_3y_share": {"credit": r["shares"]["credit"], "rollout_measured": r["shares"]["rollout"]},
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
                "npv_without_channel_3y_mln_rub": mln(nb["profit_noscen"]),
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
                "clients": pl["clients"],
                "test_group": pl["test"],
                "u_test_group": pl["u_pilot"],
                "test_connected": pl["test_conn"],
                "test_active": pl["test_active"],
                "active_share_of_test_group": pl["act_share_test"],
                "test_share_of_salary_mau": pl["pilot_frac"],
                "start_month": pl["m_pilot"],
                "gate_month": pl["gate_month"],
                "scale_start_month": pl["m_scale"],
                "partner_offers_month": pl["m_partner"],
                "credit_for_all_month": pl["m_monet"],
                "costs_to_gate_mln_rub": mln(pl["cost_to_gate"]),
                "costs_pilot_to_gate_mln_rub": mln(pl["cost_pilot_to_gate"]),
                "loss_if_stopped_at_gate_mln_rub": mln(pl["loss_stop_gate"]),
                "pv_to_gate_mln_rub": mln(pl["pv_to_gate"]),
                "costs_before_scale_mln_rub": mln(pl["cost_before_scale"]),
                "revenue_pilot_to_scale_mln_rub": mln(pl["rev_pilot_phase"]),
                "forward_npv_to_36_mln_rub": mln(pl["fwd_36"]),
                "forward_npv_decision_mln_rub": mln(pl["fwd_dec"]),
                "forward_npv_to_60_mln_rub": mln(pl["fwd_60"]),
                "decision_end_month": pl["dec_end"],
                "scenario_cell": {CELL_JSON[k]: (mln(cell[k]) if k in CELL_MLN else cell[k]) for k in CELL_JSON},
            },
        }
        scen[sc] = ent
    data["scenarios"] = scen
    b = scen["base"]
    g = gates["base"]
    sens_by = {row["key"]: row for row in sens_rows}
    data["gate"] = {
        "decision_horizon": "3 года от начала раскатки (до месяца %d), 5 лет — справочно" % g["dec_end"],
        "forward_npv_mln_rub": {
            w: {"to_36": mln(gates[w]["fwd_36"]), "decision": mln(gates[w]["fwd_dec"]),
                "decision_end_month": gates[w]["dec_end"], "to_60": mln(gates[w]["fwd_60"])}
            for w in ("pess", "base", "opt", "leader")},
        "thresholds": {
            "decision": {"u": g["u_dec"], "active_share": g["active_share_dec"],
                         "active_users_share_of_test_group": g["act_share_test_dec"],
                         "connection_share_first_year": g["conn_share_dec"]},
            "five_years": {"u": g["u_60"], "active_share": g["active_share_60"],
                           "active_users_share_of_test_group": g["act_share_test_60"],
                           "connection_share_first_year": g["conn_share_60"]},
            "main_horizon_36": {"u": g["u_36"], "active_share": g["active_share_36"],
                                "active_users_share_of_test_group": g["act_share_test_36"]},
        },
        "base_values": {"u": vb["conn_share"] / vb["conn_bridge"], "active_share": vb["active_share"],
                        "active_users_share_of_test_group": b["pilot"]["active_share_of_test_group"]},
        "margin_over_threshold": {
            "u": (vb["conn_share"] / vb["conn_bridge"]) / g["u_dec"] - 1,
            "active_share": vb["active_share"] / g["active_share_dec"] - 1,
            "active_users_share_of_test_group": b["pilot"]["active_share_of_test_group"] / g["act_share_test_dec"] - 1,
        },
        "low_activity": g["act_low"],
        "forward_npv_decision_low_activity_mln_rub": mln(g["fwd_dec_active_low"]),
        "forward_npv_60_low_activity_mln_rub": mln(g["fwd_60_active_low"]),
        "option_break_even_probability": -g["pv_to_gate"] / gates["opt"]["fwd_dec"],
        "pilot_price_mln_rub": b["pilot"]["loss_if_stopped_at_gate_mln_rub"],
        "pilot_price_pess_opt_mln_rub": [scen["pess"]["pilot"]["loss_if_stopped_at_gate_mln_rub"],
                                         scen["opt"]["pilot"]["loss_if_stopped_at_gate_mln_rub"]],
        "pv_to_gate_mln_rub": b["pilot"]["pv_to_gate_mln_rub"],
    }
    data["gate2"] = {}
    for sc in P.SCEN:
        r = res[sc]
        pl = r["pilot"]
        d = r["d"]
        data["gate2"][sc] = {
            "credit_share": d["credit_share"],
            "dpd30_base": d["cohort_p"],
            "dpd30_max": d["cohort_p"] * (1 + d["cohort_margin"]),
            "cohort_needed": d["cohort_n"],
            "cohort_month": pl["cohort_month"],
            "credit_for_all_month_calc": pl["m_monet_calc"],
            "credit_for_all_month": pl["m_monet"],
            "cohort_issues_before_gate2": pl["cohort_before_monet"],
            "cards_before_gate2": pl["cell"]["cards_before_monet"],
            "credit_actives_avg_2028": pl["credit_actives_avg_y2"],
        }
    data["power"] = power
    # Было → стало.
    steps = []
    prev = None
    for row in casc:
        item = {"key": row["key"], "id": BA_STEP_IDS[row["key"]], "label": BA_STEP_LABELS[row["key"]],
                "npv_3y_mln_rub": mln(row["npv"]), "npv_5y_mln_rub": mln(row["npv_5y"]),
                "payback_month": row["payback"], "roi_3y": row["roi"],
                "loss_if_stopped_at_gate_mln_rub": mln(row["loss_stop_gate"]),
                "unit_profit_2029_rub": row["unit_profit"]}
        if prev is not None:
            item["delta_npv_3y_mln_rub"] = item["npv_3y_mln_rub"] - prev["npv_3y_mln_rub"]
            item["delta_npv_5y_mln_rub"] = item["npv_5y_mln_rub"] - prev["npv_5y_mln_rub"]
            item["delta_payback"] = (None if item["payback_month"] is None or prev["payback_month"] is None
                                     else item["payback_month"] - prev["payback_month"])
        steps.append(item)
        prev = item
    v24 = [s for s in steps if s["key"] == "v24"][0]
    now = steps[-1]
    data["before_after"] = {
        "note": "базовый сценарий; до шага F-7 NPV — поток до налога, как в прошлых версиях",
        "steps": steps,
        "round_delta": {"npv_3y_mln_rub": now["npv_3y_mln_rub"] - v24["npv_3y_mln_rub"],
                        "npv_5y_mln_rub": now["npv_5y_mln_rub"] - v24["npv_5y_mln_rub"],
                        "payback_month": now["payback_month"] - v24["payback_month"]},
        "other": {
            "pess_gate": {"v24": mln(hist["pess"]["v24_loss_stop_gate"]), "without": mln(hist["pess"]["loss_stop_gate_no_f20"]),
                          "now": scen["pess"]["pilot"]["loss_if_stopped_at_gate_mln_rub"]},
            "leader_npv": {"v24": mln(hist["leader"]["v24_npv"]), "without": mln(hist["leader"]["npv_no_f12"]),
                           "now": mln(hist["leader"]["npv"])},
            "leader_npv_5y": {"v24": None, "without": mln(hist["leader"]["npv_5y_no_f12"]),
                              "now": mln(hist["leader"]["npv_5y"])},
            "leader_payback": {"v24": hist["leader"]["v24_payback"], "without": hist["leader"]["payback_no_f12"],
                               "now": hist["leader"]["payback"]},
            "pess_npv": {"v24": mln(hist["pess"]["v24_npv"]), "without": mln(hist["pess"]["npv_no_f20"]),
                         "now": scen["pess"]["npv_3y_mln_rub"]},
            "pess_npv_5y": {"v24": mln(hist["pess"]["v24_npv_5y"]), "without": mln(hist["pess"]["npv_5y_no_f20"]),
                            "now": scen["pess"]["npv_5y_mln_rub"]},
            "pess_payback": {"v24": hist["pess"]["v24_payback"], "without": hist["pess"]["payback_no_f20"],
                             "now": scen["pess"]["payback_month"]},
            "cell_shows": {"v24": hist["cell"]["shows_3m"], "without": None,
                           "now": scen["base"]["pilot"]["scenario_cell"]["payday_shows"]},
            "cell_transfers": {"v24": hist["cell"]["transfers_3m"], "without": None,
                               "now": scen["base"]["pilot"]["scenario_cell"]["transfers"]},
        },
        "scenarios_v24": {sc: {"npv_3y_mln_rub": mln(hist[sc]["v24_npv"]), "npv_5y_mln_rub": mln(hist[sc]["v24_npv_5y"]),
                               "payback_month": hist[sc]["v24_payback"]} for sc in P.SCEN},
    }
    # leader_npv_5y в версии 24.11.2026 не публиковался отдельно — берём пересчёт.
    data["before_after"]["other"]["leader_npv_5y"]["v24"] = mln(hist["leader"]["v24_npv_5y"])
    # Прежние ключи блока (их читали слайды прошлой версии): те же числа, что в steps.
    metric_keys = ("npv_3y_mln_rub", "npv_5y_mln_rub", "payback_month", "roi_3y", "loss_if_stopped_at_gate_mln_rub",
                   "unit_profit_2029_rub")
    by_key = {s["key"]: s for s in steps}

    def pick(k):
        return {m: by_key[k][m] for m in metric_keys}

    def diff(a, b_):
        return {m: (None if a[m] is None or b_[m] is None else a[m] - b_[m]) for m in metric_keys}

    ba = data["before_after"]
    ba.update({"v1": pick("v1"), "noscen": pick("i4"), "v24": pick("v24"), "now": pick(now["key"])})
    ba.update({"delta_i4": diff(ba["noscen"], ba["v1"]), "delta_scen": diff(ba["v24"], ba["noscen"]),
               "delta_round": diff(ba["now"], ba["v24"]), "delta": diff(ba["now"], ba["v1"])})
    ba["labels"] = {"v1": BA_STEP_LABELS["v1"], "noscen": BA_STEP_LABELS["i4"], "v24": BA_STEP_LABELS["v24"],
                    "now": "Сейчас: после правок финансовой проверки (MVP v3, ноябрь 2026)",
                    "delta_round": "Итог финансовой проверки к версии 24.11.2026",
                    "delta": "Итого к версии 22.11.2026 (до F-7 — NPV до налога, сейчас — после налога)"}
    data["sensitivity"] = {
        "base_npv_3y_mln_rub": b["npv_3y_mln_rub"],
        "note": "NPV после налога; месяц гейта 2 (С10) при изменении одной величины не меняется",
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
        "stress_npv_mln_rub": {key: {"name": name, "npv_3y": mln(be[STRESS_MODEL[key]]),
                                     "npv_5y": mln(be[STRESS_MODEL[key] + "_5y"])} for key, name, _ in STRESS},
        "grid_npv_3y_mln_rub": {"connection_share": M.GRID_CONN, "effect_multiplier": M.GRID_MULT,
                                "values": [[mln(x) for x in row] for row in grid3]},
        "grid_npv_5y_mln_rub": {"connection_share": M.GRID_CONN, "effect_multiplier": M.GRID_MULT,
                                "values": [[mln(x) for x in row] for row in grid5]},
        "grid_scenario_channel_npv_3y_mln_rub": {"new_money_share": M.GRID_NEW, "payday_conversion": M.GRID_PCONV,
                                                 "values": [[mln(x) for x in row] for row in grid_sc]},
    }
    data["leader_scale"] = {
        "note": ("базовые допущения у банка-лидера (84,4 млн MAU, оценка рынка, сценарий 1) — только оценка масштаба; "
                 "ИТ банка × Б14, постоянная инфраструктура × Б15; гейт 2 — как в базе"),
        "salary_mau": lead["salary_mau"],
        "active_users_avg_2029": lead["act_y3"],
        "roi_3y": lead["roi"],
        "npv_3y_mln_rub": mln(lead["npv"]),
        "npv_5y_mln_rub": mln(lead["npv_5y"]),
        "npv_3y_pre_tax_mln_rub": mln(lead["npv"]) / (1 - P.BY_KEY["tax"]["values"][1]),
        "payback_month": lead["payback"],
        "payback_label": payback_label(lead["payback"]),
        "discounted_payback_month": lead["disc_payback"],
        "profit_3y_mln_rub": mln(lead["profit_3y"]),
        "peak_funding_mln_rub": mln(lead["peak"]),
        "scenario_channel_npv_3y_mln_rub": mln(lead["scen_npv"]),
        "cost_margin_3y": lead["cost_margin"],
        "cost_margin_5y": lead["cost_margin_5y"],
        "forward_npv_decision_mln_rub": mln(lead["fwd_dec"]),
        "npv_3y_without_cost_scaling_mln_rub": mln(hist["leader"]["npv_no_f12"]),
    }
    # Рычаги.
    lv = []
    for key, name, who in LEVERS:
        x = lev[key]
        lv.append({"key": key, "name": name, "who": who, "npv_3y_mln_rub": mln(x["npv"]),
                   "npv_5y_mln_rub": mln(x["npv_5y"]), "payback_month": x["payback"],
                   "credit_for_all_month": x["m_monet"],
                   "delta_npv_3y_mln_rub": mln(x["npv"] - lev["base"]["npv"]),
                   "delta_npv_5y_mln_rub": mln(x["npv_5y"] - lev["base"]["npv_5y"])})
    data["levers"] = lv
    data["levers_measurement"] = {
        "holdout20_churn_mde_active_pa": lev["holdout20_mde"],
        "default_calendar_churn_mde_active_pa": [power["base"]["churn_mde_default_lo_pa"],
                                                 power["base"]["churn_mde_default_hi_pa"]],
        "default_calendar_active_share": [vb["default_act_lo"], vb["default_act_hi"]],
    }
    data["pilot_checks"] = []
    rb = res["base"]
    for driver, codes, where, metrics, revs in PILOT_CHECKS:
        share = None
        if revs:
            share = sum(rb["npv_by"][k] for k in revs) / rb["npv_by"]["Rtot"]
        data["pilot_checks"].append({"driver": driver, "codes": codes, "where": where, "metrics": metrics,
                                     "revenue_share_3y": share})
    data["bank_data_requests"] = [{"data": a, "codes": c, "affects": e} for a, c, e in BANK_DATA]
    # Сводка.
    tor = {row["parameter"]: row for row in data["sensitivity"]["tornado"]}
    data["summary"] = {
        "npv_3y_mln_rub": b["npv_3y_mln_rub"],
        "npv_5y_mln_rub": b["npv_5y_mln_rub"],
        "npv_3y_pre_tax_mln_rub": b["npv_3y_pre_tax_mln_rub"],
        "npv_basis": data["meta"]["npv_basis"],
        "roi_3y": b["roi_3y"],
        "payback_month": b["payback_month"],
        "payback_label": "простая окупаемость — " + b["payback_label"],
        "discounted_payback_month": b["discounted_payback_month"],
        "discounted_payback_label": "дисконтированная окупаемость — " + b["discounted_payback_label"],
        "loss_if_stopped_at_gate_mln_rub": b["pilot"]["loss_if_stopped_at_gate_mln_rub"],
        "forward_npv_decision_mln_rub": b["pilot"]["forward_npv_decision_mln_rub"],
        "gate1_threshold_active_users_share_of_test_group": data["gate"]["thresholds"]["decision"]["active_users_share_of_test_group"],
        "gate1_threshold_u": data["gate"]["thresholds"]["decision"]["u"],
        "gate1_threshold_active_share": data["gate"]["thresholds"]["decision"]["active_share"],
        "break_even_connection_share_3y": be["conn_share"],
        "break_even_connection_share_5y": be["conn_share_5y"],
        "break_even_connection_share_2029_annual": be["be_conn_y3"],
        "leader_npv_3y_mln_rub": mln(lead["npv"]),
        "leader_npv_5y_mln_rub": mln(lead["npv_5y"]),
        "leader_payback_month": lead["payback"],
        "leader_cost_margin_3y": lead["cost_margin"],
        "unit_profit_2029_rub_per_active_user": b["unit_economics_2029_rub_per_active_user"]["profit"],
        "credit_conversion_multiplier_to_pay_back_alone": be["credit_mult"],
        "credit_share_of_revenue_npv_3y": b["revenue_npv_3y_share"]["credit"],
        "rollout_measured_share_of_revenue_npv_3y": b["revenue_npv_3y_share"]["rollout_measured"],
        "npv_pilot_measured_only_3y_mln_rub": data["sensitivity"]["stress_npv_mln_rub"]["pilot_measured_only"]["npv_3y"],
        "npv_pilot_measured_only_5y_mln_rub": data["sensitivity"]["stress_npv_mln_rub"]["pilot_measured_only"]["npv_5y"],
        "scenario_channel_npv_3y_mln_rub": b["scenario_channel"]["npv_3y_mln_rub"],
        "scenario_channel_npv_3y_mln_rub_pess_opt": [scen["pess"]["scenario_channel"]["npv_3y_mln_rub"],
                                                     scen["opt"]["scenario_channel"]["npv_3y_mln_rub"]],
        "npv_without_scenarios_3y_mln_rub": b["scenario_channel"]["npv_without_channel_3y_mln_rub"],
        "npv_previous_version_3y_mln_rub": v24["npv_3y_mln_rub"],
        "npv_previous_version_5y_mln_rub": v24["npv_5y_mln_rub"],
        "payback_previous_version_month": v24["payback_month"],
        "payday_break_even_new_money_share": be["pay_be_new"],
        "scenario_channel_break_even_new_money_share": be["scen_new"],
        "savings_rate_high_npv_3y_mln_rub": tor["sav_rate"]["npv_3y_mln_rub"]["pess"],
        "savings_rate_high_npv_5y_mln_rub": [x for x in lv if x["key"] == "sav_rate_high"][0]["npv_5y_mln_rub"],
        "client_net_benefit_rub_per_active_user_year": b["client_value_rub_per_active_user_year"]["net"],
    }
    data["slide"] = build_slide(data)
    data["metrics_handoff"] = build_metrics_handoff(data, vb)
    data["assumptions"] = []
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
    data["sources"] = []
    for key, (title, url) in P.SRC.items():
        used = [p["code"] for p in P.P if p["src"] == key] + P.SRC_EXTRA.get(key, [])
        data["sources"].append({"key": key, "title": title, "url": url, "checked": P.checked(key), "used_in": used})
    data["not_included"] = NOT_INCLUDED
    return data


def build_slide(data):
    """Блок для слайда «Оценка ценности» и сводного PDF: только готовые числа и подписи."""
    S = data["scenarios"]
    b = S["base"]
    U = b["unit_economics_2029_rub_per_active_user"]
    g = data["gate"]
    L = data["leader_scale"]
    tor = data["sensitivity"]["tornado"]
    scen_rows = []
    for sc in P.SCEN:
        e = S[sc]
        scen_rows.append({"scenario": sc, "name": e["name"], "npv_3y_mln_rub": e["npv_3y_mln_rub"],
                          "npv_5y_mln_rub": e["npv_5y_mln_rub"], "payback_month": e["payback_month"],
                          "payback_label": "простая окупаемость — " + e["payback_label"],
                          "forward_npv_decision_mln_rub": e["pilot"]["forward_npv_decision_mln_rub"],
                          "loss_if_stopped_at_gate_mln_rub": e["pilot"]["loss_if_stopped_at_gate_mln_rub"]})
    checks = [{"driver": c["driver"], "where": c["where"], "revenue_share_3y": c["revenue_share_3y"]}
              for c in data["pilot_checks"]]
    return {
        "labels": {"npv": "NPV после налога, ставка 22,6 %", "payback": "простая окупаемость",
                   "money": "млн ₽", "source_note": "расчёт на допущениях; источники проверены 22–24 ноября 2026"},
        "unit_economics_2029": {
            "revenue_rub": U["revenue_total"], "contribution_rub": U["contribution"], "profit_rub": U["profit"],
            "break_even_active_users": U["break_even_active_users"],
            "break_even_connection_share": U["break_even_connection_share"],
            "client_net_benefit_rub": b["client_value_rub_per_active_user_year"]["net"],
        },
        "scenarios": scen_rows,
        "leader": {"npv_3y_mln_rub": L["npv_3y_mln_rub"], "npv_5y_mln_rub": L["npv_5y_mln_rub"],
                   "payback_month": L["payback_month"], "cost_margin_3y": L["cost_margin_3y"],
                   "caption": "только вместе с запасом по затратам: NPV за 3 года = 0 при росте всех затрат на %.0f %%"
                              % (L["cost_margin_3y"] * 100)},
        "gate": {
            "rule": ("гейт 1: идём в раскатку календаря без кредита, если доля активных пользователей во всей "
                     "тестовой группе к концу пилота не ниже порога; разрывов не больше, чем в контроле; стоп-правила "
                     "не сработали"),
            "threshold_active_users_share_of_test_group": g["thresholds"]["decision"]["active_users_share_of_test_group"],
            "threshold_u_at_base_activity": g["thresholds"]["decision"]["u"],
            "threshold_activity_at_base_u": g["thresholds"]["decision"]["active_share"],
            "base_active_users_share_of_test_group": g["base_values"]["active_users_share_of_test_group"],
            "pilot_price_mln_rub": g["pilot_price_mln_rub"],
            "pilot_price_pess_opt_mln_rub": g["pilot_price_pess_opt_mln_rub"],
            "forward_npv_decision_mln_rub": {w: g["forward_npv_mln_rub"][w]["decision"] for w in ("pess", "base", "opt")},
            "option_break_even_probability": g["option_break_even_probability"],
        },
        "pilot_vs_rollout": checks,
        "credit": {"share_of_revenue_npv_3y": b["revenue_npv_3y_share"]["credit"],
                   "conversion_multiplier_to_pay_back_alone": data["summary"]["credit_conversion_multiplier_to_pay_back_alone"],
                   "card_margin_rub": b["scenario_channel"]["unit"]["card_margin"]},
        "levers": [{"name": x["name"], "who": x["who"], "delta_npv_3y_mln_rub": x["delta_npv_3y_mln_rub"],
                    "delta_npv_5y_mln_rub": x["delta_npv_5y_mln_rub"]} for x in data["levers"]],
        "tornado_top7": [{"name": t["name"], "npv_pess": t["npv_3y_mln_rub"]["pess"], "npv_opt": t["npv_3y_mln_rub"]["opt"]}
                         for t in tor[:7]],
        "do_not": ["NPV без подписи горизонта", "окупаемость без слова «простая»", "банк-лидер без запаса по затратам",
                   "оптимистичный сценарий как ожидаемый", "обещание, что пилот докажет удержание"],
    }


def build_metrics_handoff(data, vb):
    """Числа для паспорта пилота и плана метрик."""
    g = data["gate"]
    pw = data["power"]["base"]
    g2 = data["gate2"]["base"]
    return {
        "gate1": {"month": data["scenarios"]["base"]["pilot"]["gate_month"],
                  "threshold_active_users_share_of_test_group": g["thresholds"]["decision"]["active_users_share_of_test_group"],
                  "threshold_u_at_base_activity": g["thresholds"]["decision"]["u"],
                  "threshold_activity_at_base_u": g["thresholds"]["decision"]["active_share"],
                  "five_year_reference": g["thresholds"]["five_years"],
                  "note": "u — подключившие во всей тестовой группе к концу пилота; A1 — диагностика, не порог"},
        "gate2": {"credit_share": g2["credit_share"], "cohort_needed": g2["cohort_needed"],
                  "dpd30_base": g2["dpd30_base"], "dpd30_max": g2["dpd30_max"],
                  "credit_for_all_month": g2["credit_for_all_month"],
                  "cannibalization_max": 0.5,
                  "note": "рост кредитных выдач — диагностика, не условие успеха; условия: риск не хуже, вклад портфеля больше нуля, K ≤ 0,5"},
        "holdout": {"share": vb["holdout"], "months": vb["holdout_months"],
                    "churn_mde_active_pa": pw["churn_mde_rollout_active_pa"],
                    "churn_mde_active_pa_at_20pct": data["levers_measurement"]["holdout20_churn_mde_active_pa"]},
        "pilot_mde": {"churn_active_pa": pw["churn_mde_pilot_active_pa"], "spend_itt": pw["spend_mde_pilot"],
                      "spend_effect_itt": pw["spend_itt_pilot"],
                      "new_money_sigma_max_rub_cell": pw["newmoney_sigma_cell"],
                      "default_calendar_churn_active_pa": data["levers_measurement"]["default_calendar_churn_mde_active_pa"],
                      "default_calendar_active_share": data["levers_measurement"]["default_calendar_active_share"]},
        "rollout_mde": {"churn_active_pa": pw["churn_mde_rollout_active_pa"], "spend_itt": pw["spend_mde_rollout"],
                        "spend_effect_itt": pw["spend_itt_rollout"],
                        "new_money_sigma_max_rub": pw["newmoney_sigma_rollout"]},
        "timeline_base": {k: data["scenarios"]["base"]["pilot"][k] for k in
                          ("start_month", "gate_month", "scale_start_month", "partner_offers_month",
                           "credit_for_all_month", "decision_end_month")},
        "payday_new_money_break_even": data["sensitivity"]["break_even"]["payday_new_money_share_break_even"],
        "scenario_channel_new_money_share_npv3_zero":
            data["sensitivity"]["break_even"]["scenario_channel_new_money_share_npv3_zero"],
        "card_revenue_rule": "интерчейндж — с первой покупки; последующие траты — в B17 / R5, к карте не прибавляем",
    }


def resolve(data, path):
    cur = data
    for part in path.split("."):
        if isinstance(cur, list):
            cur = cur[int(part)]
        else:
            cur = cur[part]
    return cur


def fill_refs(data):
    """Пути JSON → адрес ячейки книги и значение в единицах ячейки (для сверки)."""
    out = {}
    for path, (addr, scale) in sorted(REFS.items()):
        val = resolve(data, path)
        if isinstance(val, (int, float)) and not isinstance(val, bool) and scale != 1:
            val = val * scale
        out[path] = {"cell": addr, "value": val}
    return out


# --------------------------------------------------------------- сборка
def compute():
    vb, vp, vo = (P.inputs(s) for s in ("base", "pess", "opt"))
    res = {sc: M.summarize(P.inputs(sc)) for sc in P.SCEN}
    sens_rows = sorted(M.sensitivity(vb, vp, vo), key=lambda x: -x["swing"])
    be = M.break_even(vb)
    grid3 = M.grid(vb)
    grid5 = M.grid(vb, "npv_5y")
    lead = M.leader(vb)
    casc = M.cascade(vb)
    hist = M.history(vb, vp, vo)
    grid_sc = M.grid_scen(vb)
    sal = vb["mau_leader"] * vb["salary_share"] * 1e6
    gates = {"pess": M.gate(vp, act_low=vp["active_share"]), "base": M.gate(vb, act_low=vp["active_share"]),
             "opt": M.gate(vo, act_low=vp["active_share"]),
             "leader": M.gate(vb, salary_mau_override=sal, leader=True)}
    power = {sc: M.power(P.inputs(sc)) for sc in P.SCEN}
    lev = M.levers(vb, vp, vo)
    return (res, sens_rows, be, grid3, grid5, lead, casc, hist, grid_sc, gates, power, lev, (vb, vp, vo))


def build():
    layout_assumptions()
    layout_calc()
    REFS.clear()
    comp = compute()
    (res, sens_rows, be, grid3, grid5, lead, casc, hist, grid_sc, gates, power, lev, ins) = comp
    data = build_data(*comp)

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
    write_roi(ws_roi, data["before_after"])
    write_sens(ws_se, [x["key"] for x in sens_rows], data["levers"])
    write_pilot(ws_pi, data)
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

    data["xlsx_refs"] = fill_refs(data)
    with open(JSON_PATH, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=1)
        f.write("\n")
    md = report_md.render(data)
    with open(MD_PATH, "w", encoding="utf-8", newline="\n") as f:
        f.write(md)
    brief = report_md.render_brief(data)
    with open(BRIEF_PATH, "w", encoding="utf-8", newline="\n") as f:
        f.write(brief)
    print("книга: %s (формул: %d, значений записано: %d)" % (XLSX, len(values), n))
    print("JSON: %s" % JSON_PATH)
    print("отчёт: %s" % MD_PATH)
    print("кратко: %s" % BRIEF_PATH)
    return values


if __name__ == "__main__":
    build()
    import verify_finmodel
    ok = verify_finmodel.main()
    sys.exit(0 if ok else 1)
