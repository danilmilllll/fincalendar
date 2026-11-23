# -*- coding: utf-8 -*-
"""Финансовая модель Финкалендаря кодом на Python.

Независимая реализация того же расчёта, что и формулы в finmodel.xlsx:
генератор берёт из неё числа для отчёта и JSON, проверка сравнивает её
с результатом вычисления формул книги.

Месяц 1 = январь 2027. ROI, NPV и P&L — за 3 года (36 месяцев); срок
окупаемости ищем на 60 месяцах (годы 4–5 — продление тех же допущений).

Сценарный канал (R10–R14, C7) — разница ячеек «сценарии вкл» − «сценарии выкл»;
остальные драйверы — эффект календаря без сценариев («выкл» − контроль).
run(scen=False) считает модель без сценарного канала, run(scen=False, legacy=True) —
версию 22.11.2026 (до правки: импорт выписок увеличивал кредитные драйверы).
"""
import params as P

N = 60          # месяцев в расчёте
H = 36          # горизонт ROI, NPV и P&L
YEARS = [(1, 12), (13, 24), (25, 36), (37, 48), (49, 60)]
CAL_YEARS = [2027, 2028, 2029, 2030, 2031]

REV = ["R1", "R2", "R3", "R4", "R5", "R6", "R7", "R8", "R9", "R10", "R11", "R12", "R13", "R14"]
SCEN_REV = ["R10", "R11", "R12", "R13", "R14"]
COST = ["C1", "C2", "C3", "C4", "C5", "C6", "C7"]

REV_NAMES = {
    "R1": "Кредит: «мостик» до выплаты",
    "R2": "Кредит: рассрочка крупного платежа",
    "R3": "Накопительные цели (маржа на остатки)",
    "R4": "Удержание зарплатных клиентов",
    "R5": "Траты по карте банка (интерчейндж)",
    "R6": "Партнёрские офферы",
    "R7": "Экономия: раннее взыскание",
    "R8": "Экономия: потери по кредитным картам",
    "R9": "Экономия: обращения в контакт-центр",
    "R10": "Сценарий выплаты: остатки на накопительных счетах",
    "R11": "Сценарии: удержание зарплатных клиентов",
    "R12": "Расчёт покупки: кредитная карта",
    "R13": "Расчёт покупки: рассрочка",
    "R14": "Скоринг по признакам календаря",
}
COST_NAMES = {
    "C1": "Команда продукта",
    "C2": "ИТ банка: интеграции",
    "C3": "Инфраструктура в контуре банка",
    "C4": "Поддержка",
    "C5": "Юридическая и ИБ-проверка",
    "C6": "Маркетинг в приложении",
    "C7": "Сценарии: интеграции, сопровождение, юридическая проверка, обращения",
}
REV_KEYS = {
    "R1": "credit_bridge", "R2": "credit_installment", "R3": "savings_goals", "R4": "salary_retention",
    "R5": "card_interchange", "R6": "partner_offers", "R7": "early_collection", "R8": "credit_card_losses",
    "R9": "contact_center", "R10": "scenario_payday_savings", "R11": "scenario_retention",
    "R12": "scenario_purchase_credit_card", "R13": "scenario_purchase_installment", "R14": "scoring_calendar_features",
}
COST_KEYS = {
    "C1": "product_team", "C2": "bank_it_integration", "C3": "infrastructure", "C4": "support",
    "C5": "legal_and_security_review", "C6": "in_app_marketing", "C7": "scenarios",
}


def derive(v):
    """Расчётные величины — те же формулы, что в листе «Допущения»."""
    d = dict(v)
    d["salary_mau"] = v["mau"] * v["salary_share"]
    d["pilot_active"] = v["pilot_n"] * v["test_share"] * v["conn_share"] * v["active_share"]
    d["pilot_frac"] = v["pilot_n"] * v["test_share"] / (d["salary_mau"] * 1e6)
    d["m_monet"] = max(v["m_scale"], v["m_pilot"] + 9)
    d["ftp"] = v["key_rate"]
    d["loan_spread"] = v["loan_rate"] - d["ftp"]
    d["dep_spread"] = d["ftp"] - v["dep_rate"]
    d["disc_m"] = (1 + v["disc_rate"]) ** (1 / 12) - 1
    d["bridge_margin"] = (v["bridge_amt"] * d["loan_spread"] * v["bridge_days"] / 365
                          - v["bridge_amt"] * v["bridge_loss"])
    d["bridges_pm"] = v["p_pre_lim"] * v["p_gap"] * v["c_bridge"]
    r = v["loan_rate"] / 12
    n = v["inst_months"]
    a = v["inst_amt"]
    pmt = a * r * (1 + r) ** n / ((1 + r) ** n - 1)
    d["inst_overpay"] = pmt * n - a
    d["inst_margin"] = d["inst_overpay"] * (d["loan_spread"] - v["cor"]) / v["loan_rate"]
    d["inst_pm"] = v["p_big"] / 12 * v["p_pre_inst"] * v["c_inst"]
    d["bridge_el"] = v["bridge_amt"] * v["bridge_loss"]
    d["inst_el"] = d["inst_overpay"] * v["cor"] / v["loan_rate"]
    d["goal_margin"] = (v["new_money"] * d["dep_spread"]
                        - (1 - v["new_money"]) * (v["dep_rate"] - v["cur_rate"]))
    d["goal_stock"] = v["p_big"] * v["c_goal"] * v["goal_months"] / 12
    d["churn_m"] = 1 - (1 - v["churn"]) ** (1 / 12)
    d["ic_net"] = v["mbv"] - v["cashback_cost"]
    d["imp_mult"] = 1 + v["imp_share"] * v["imp_uplift"]
    # Сценарии.
    d["payout_net"] = v["avg_wage"] * (1 - v["ndfl"]) / v["payouts_pm"]
    d["pay_bal"] = (v["payouts_pm"] * v["pay_cover"] * v["pay_conv"] * d["payout_net"]
                    * v["pay_share"] * v["pay_hold"])
    d["pay_margin"] = v["pay_new"] * (d["ftp"] - v["cur_rate"]) - (v["sav_rate"] - v["cur_rate"])
    d["pay_be_new"] = (v["sav_rate"] - v["cur_rate"]) / (d["ftp"] - v["cur_rate"])
    d["purch_pm"] = v["p_purch"] / 12 * v["p_credit_ok"] * v["c_deeplink"] * v["approve"]
    d["purch_amt"] = v["card_limit"] * v["card_util"]
    rev_bal = v["card_revolve"] * d["purch_amt"] * 0.5 * v["card_rev_months"] / 12
    d["card_margin"] = (d["purch_amt"] * d["ic_net"] - d["purch_amt"] * d["ftp"] * v["card_days"] / 365
                        + rev_bal * (v["card_rate"] - d["ftp"] - v["card_cor"]) - v["card_issue"])
    d["card_el"] = rev_bal * v["card_cor"]
    d["inst_s_margin"] = d["inst_margin"] * d["purch_amt"] / v["inst_amt"]
    d["scen_el"] = (v["card_share"] * d["card_el"]
                    + (1 - v["card_share"]) * d["inst_el"] * d["purch_amt"] / v["inst_amt"])
    d["card_debt"] = v["card_portfolio"] * 1e6 / v["card_clients"]
    s12 = 12 * v["salary"]
    d["ins_eff"] = (min(s12, v["ins_base"]) * v["ins_rate"]
                    + max(s12 - v["ins_base"], 0) * v["ins_rate_over"]) / s12
    d["fte_cost"] = v["salary"] * (1 + d["ins_eff"]) * (1 + v["overhead"])
    d["mfo_cost"] = v["bridge_amt"] * v["mfo_psk"] * v["bridge_days"] / 365
    d["portfolio_per_client"] = (v["retail_portfolio"] * 1e6 * v["salary_credit_share"]
                                 / v["salary_clients"])
    d["margin_share"] = v["client_margin"] / d["portfolio_per_client"]
    return d


SERIES = (["t", "df", "access", "conn", "new", "act", "act_credit", "act_partner", "ret",
           "act_scen", "act_scen_credit", "ret_scen", "pre_scale", "pre_monet"] + REV + ["Rtot", "el_new"] + COST
          + ["Ctot", "fte_scen_t", "V1", "V2", "V3", "V4", "Vtot", "fixed", "staff", "profit", "cum", "flag",
             "scen_net", "profit_noscen", "cum_noscen", "flag_noscen", "profit_v1", "cum_v1", "flag_v1"])


def _flag(i, m, cum, prev):
    if i == 0:
        return 1.0 if cum >= 0 else 0.0
    return float(m) if (cum >= 0 and prev < 0) else 0.0


def run(v, salary_mau_override=None, rev_mult=1.0, scen=True, legacy=False):
    """Помесячный расчёт. v — входные величины сценария (без расчётных).
    salary_mau_override — зарплатные MAU, чел. (для оценки масштаба банка-лидера).
    scen=False — без сценарного канала; legacy=True — как в версии 22.11.2026
    (множитель импорта выписок у кредитных драйверов)."""
    assert not (legacy and scen), "версия 22.11.2026 — без сценарного канала"
    d = derive(v)
    salary_mau = d["salary_mau"] * 1e6 if salary_mau_override is None else salary_mau_override
    # Пилот задан числом клиентов: у банка другого масштаба доля зарплатных MAU
    # в тестовой группе другая, а число клиентов то же.
    pilot_level = d["pilot_n"] * d["test_share"] / salary_mau
    pilot_act = d["pilot_active"]
    credit_imp = d["imp_mult"] if legacy else 1.0
    s = {k: [0.0] * N for k in SERIES}
    prev_conn = 0.0
    ret = 0.0
    ret_scen = 0.0
    cums = {"cum": 0.0, "cum_noscen": 0.0, "cum_v1": 0.0}
    prevs = {"cum": 0.0, "cum_noscen": 0.0, "cum_v1": 0.0}
    for i in range(N):
        m = i + 1
        s["t"][i] = m
        df = 1 / (1 + d["disc_m"]) ** m
        s["df"][i] = df
        if m < d["m_pilot"]:
            access = 0.0
        elif m < d["m_scale"]:
            access = pilot_level
        else:
            access = max(pilot_level, min(1.0, (m - d["m_scale"] + 1) / d["ramp"]))
        conn = salary_mau * access * d["conn_share"]
        new = max(0.0, conn - prev_conn)
        prev_conn = conn
        act = conn * d["active_share"]
        if m < d["m_pilot"]:
            act_credit = 0.0
        elif m < d["m_monet"]:
            act_credit = min(act, pilot_act)
        else:
            act_credit = act
        act_partner = act if m >= d["m_monet"] else 0.0
        ret = ret * (1 - d["churn_m"]) + act * d["dchurn"] / 12
        # Сценарии: в пилоте — только ячейка «вкл», с раскатки — все активные;
        # кредитные варианты всем — не раньше решения о монетизации.
        if not scen or m < d["m_pilot"]:
            act_scen = 0.0
        elif m < d["m_scale"]:
            act_scen = act * d["scen_share"]
        else:
            act_scen = act
        if not scen or m < d["m_pilot"]:
            act_scen_credit = 0.0
        elif m < d["m_monet"]:
            act_scen_credit = min(act_scen, pilot_act * d["scen_share"])
        else:
            act_scen_credit = act_scen
        ret_scen = ret_scen * (1 - d["churn_m"]) + act_scen * d["dchurn_scen"] / 12
        s["access"][i] = access
        s["conn"][i] = conn
        s["new"][i] = new
        s["act"][i] = act
        s["act_credit"][i] = act_credit
        s["act_partner"][i] = act_partner
        s["ret"][i] = ret
        s["act_scen"][i] = act_scen
        s["act_scen_credit"][i] = act_scen_credit
        s["ret_scen"][i] = ret_scen
        s["pre_scale"][i] = 1.0 if m < d["m_scale"] else 0.0
        s["pre_monet"][i] = 1.0 if m < d["m_monet"] else 0.0

        # Ожидаемые потери по новым кредитам календаря и сценариев — база эффекта скоринга,
        # с месяца решения о монетизации (после ретро-теста риск-подразделения).
        el_new = ((act_credit * (d["bridges_pm"] * d["bridge_el"] + d["inst_pm"] * d["inst_el"])
                   + act_scen_credit * d["purch_pm"] * d["scen_el"]) * (1 - d["cannib"])
                  if m >= d["m_monet"] else 0.0)
        s["el_new"][i] = el_new
        rev = {
            "R1": act_credit * d["bridges_pm"] * d["bridge_margin"] * (1 - d["cannib"]) * credit_imp,
            "R2": act_credit * d["inst_pm"] * d["inst_margin"] * (1 - d["cannib"]) * credit_imp,
            "R3": act * d["goal_stock"] * d["goal_bal"] * d["goal_margin"] / 12 * d["imp_mult"],
            "R4": ret * d["client_margin"] / 12,
            # Комиссионный доход — только после пилота: пока прирост оборота
            # не подтверждён (B17 > 0), доход в модели не растёт.
            "R5": (act * d["spend"] * (d["uplift_cal"] + d["uplift_mcc"]) * d["ic_net"]
                   if m >= d["m_scale"] else 0.0),
            "R6": (act_partner * d["offers_pm"] * d["ctr"] * d["mcc_factor"] * d["conv"]
                   * d["cpa"] * d["incr"] * d["imp_mult"]),
            "R7": act * d["share_loan"] * d["delinq"] / 12 * d["delinq_red"] * d["case_cost"],
            "R8": act * d["share_loan"] * d["card_debt"] * d["cor"] * d["loss_red"] / 12,
            "R9": act * d["calls_saved"] / 12 * d["call_cost"],
            "R10": act_scen * d["pay_bal"] * d["pay_margin"] / 12,
            "R11": ret_scen * d["client_margin"] / 12,
            "R12": act_scen_credit * d["purch_pm"] * d["card_share"] * d["card_margin"] * (1 - d["cannib"]),
            "R13": (act_scen_credit * d["purch_pm"] * (1 - d["card_share"]) * d["inst_s_margin"]
                    * (1 - d["cannib"])),
            "R14": d["scoring_red"] * el_new if scen else 0.0,
        }
        rtot = 0.0
        for k in REV:
            val = rev[k] * rev_mult
            s[k][i] = val
            rtot += val
        s["Rtot"][i] = rtot

        if m < d["m_scale"]:
            fte = d["fte_build"]
        elif m < d["m_scale"] + d["ramp"]:
            fte = d["fte_scale"]
        else:
            fte = d["fte_steady"]
        if m < d["m_pilot"]:
            it = d["it_mvp"]
        elif m < d["m_scale"]:
            it = d["it_pilot"]
        elif m < d["m_scale"] + d["ramp"]:
            it = d["it_scale"]
        else:
            it = d["it_steady"]
        if m < d["m_pilot"]:
            mk = 0.0
        elif m < d["m_scale"]:
            mk = d["mkt_pilot"]
        elif m < d["m_scale"] + d["ramp"]:
            mk = d["mkt_ramp"]
        else:
            mk = d["mkt_steady"]
        sup_fixed = d["fte_support"] * d["fte_cost"] if m >= d["m_pilot"] else 0.0
        fte_scen = (d["it_scen"] if m < d["m_pilot"] else d["fte_scen"]) if scen else 0.0
        legal_scen = d["legal_scen"] / (d["m_pilot"] - 1) if (scen and m < d["m_pilot"]) else 0.0
        v1 = conn * d["infra_var"] / 12
        v2 = act * (d["calls_new"] + d["imp_share"] * d["imp_calls"]) / 12 * d["call_cost"]
        v3 = new * d["act_cost"]
        v4 = act_scen * d["scen_calls"] / 12 * d["call_cost"]
        cost = {
            "C1": fte * d["fte_cost"],
            "C2": it * d["fte_cost"],
            "C3": (d["infra_pilot"] if m < d["m_scale"] else d["infra_scale"]) / 12 + v1,
            "C4": sup_fixed + v2,
            "C5": ((d["legal_once"] / (d["m_pilot"] - 1) if m < d["m_pilot"] else 0.0)
                   + (d["legal_year"] / 12 if m > 12 else 0.0)),
            "C6": mk + v3,
            "C7": fte_scen * d["fte_cost"] + legal_scen + v4,
        }
        ctot = 0.0
        for k in COST:
            s[k][i] = cost[k]
            ctot += cost[k]
        s["Ctot"][i] = ctot
        s["fte_scen_t"][i] = fte_scen
        s["V1"][i] = v1
        s["V2"][i] = v2
        s["V3"][i] = v3
        s["V4"][i] = v4
        s["Vtot"][i] = v1 + v2 + v3 + v4
        s["fixed"][i] = ctot - (v1 + v2 + v3 + v4)
        s["staff"][i] = cost["C1"] + cost["C2"] + sup_fixed + fte_scen * d["fte_cost"]
        profit = rtot - ctot
        s["profit"][i] = profit
        scen_net = sum(s[k][i] for k in SCEN_REV) - cost["C7"]
        s["scen_net"][i] = scen_net
        s["profit_noscen"][i] = profit - scen_net
        s["profit_v1"][i] = profit - scen_net + (d["imp_mult"] - 1) * (s["R1"][i] + s["R2"][i])
        for ck, pk, fk in (("cum", "profit", "flag"), ("cum_noscen", "profit_noscen", "flag_noscen"),
                           ("cum_v1", "profit_v1", "flag_v1")):
            cums[ck] += s[pk][i]
            s[ck][i] = cums[ck]
            s[fk][i] = _flag(i, m, cums[ck], prevs[ck])
            prevs[ck] = cums[ck]
    return d, s


def npv(series, df, h=H):
    return sum(a * b for a, b in zip(series[:h], df[:h]))


def year_sums(series):
    return [sum(series[a - 1:b]) for a, b in YEARS]


def irr_monthly(cfs):
    """Внутренняя норма доходности ряда (как IRR в Excel: ставка одинакова при сдвиге ряда)."""
    if not (any(c < 0 for c in cfs) and any(c > 0 for c in cfs)):
        return None

    def f(r):
        return sum(c / (1 + r) ** k for k, c in enumerate(cfs))
    lo, hi = -0.99, 1.0
    flo = f(lo)
    if flo * f(hi) > 0:
        return None
    for _ in range(400):
        mid = (lo + hi) / 2
        fm = f(mid)
        if flo * fm <= 0:
            hi = mid
        else:
            lo, flo = mid, fm
    return (lo + hi) / 2


def payback(cum, flags):
    """Месяц, с которого накопленный денежный поток больше не уходит в минус (на 60 мес.)."""
    if cum[-1] < 0:
        return None
    return int(max(flags))


def summarize(v, salary_mau_override=None, rev_mult=1.0, scen=True, legacy=False):
    d, s = run(v, salary_mau_override, rev_mult, scen, legacy)
    df = s["df"]
    res = {"d": d, "s": s}
    res["total_rev"] = sum(s["Rtot"][:H])
    res["total_cost"] = sum(s["Ctot"][:H])
    res["profit_3y"] = res["total_rev"] - res["total_cost"]
    res["roi"] = res["profit_3y"] / res["total_cost"]
    res["npv"] = npv(s["profit"], df)
    res["npv_5y"] = npv(s["profit"], df, N)
    res["profit_5y"] = sum(s["profit"])
    comp = {}
    for k in REV + COST + ["Rtot", "Ctot", "Vtot", "V1", "V2", "V3", "V4", "fixed", "staff", "profit", "el_new",
                           "scen_net", "profit_noscen", "profit_v1"]:
        comp[k] = npv(s[k], df)
        comp[k + "_5y"] = npv(s[k], df, N)
    res["npv_by"] = comp
    res["payback"] = payback(s["cum"], s["flag"])
    res["peak"] = -min(min(s["cum"]), 0.0)
    irr = irr_monthly(s["profit"][:H])
    res["irr"] = None if irr is None else (1 + irr) ** 12 - 1
    res["years"] = {k: year_sums(s[k]) for k in REV + COST + ["Rtot", "Ctot", "profit", "Vtot", "fixed",
                                                              "scen_net"]}
    res["cum_end_year"] = [s["cum"][b - 1] for _, b in YEARS]
    res["act_avg_year"] = [sum(s["act"][a - 1:b]) / 12 for a, b in YEARS]
    res["conn_end_year"] = [s["conn"][b - 1] for _, b in YEARS]
    # Юнит-экономика: 3-й год (2029), на активного пользователя календаря в год.
    a3 = res["act_avg_year"][2]
    ue = {k: res["years"][k][2] / a3 for k in REV}
    ue["Rtot"] = res["years"]["Rtot"][2] / a3
    ue["Vtot"] = res["years"]["Vtot"][2] / a3
    ue["contrib"] = ue["Rtot"] - ue["Vtot"]
    ue["fixed"] = res["years"]["fixed"][2] / a3
    ue["profit"] = ue["contrib"] - ue["fixed"]
    ue["act"] = a3
    ue["be_active"] = res["years"]["fixed"][2] / ue["contrib"] if ue["contrib"] > 0 else None
    ue["be_conn"] = (ue["be_active"] / (d["salary_mau"] * 1e6 * d["active_share"])
                     if ue["be_active"] is not None else None)
    ue["scen_net"] = res["years"]["scen_net"][2] / a3
    res["ue"] = ue
    # Ценность для клиента, ₽ на активного пользователя в год.
    cv = {}
    cv["mfo"] = d["p_gap"] * 12 * d["mfo_share"] * d["mfo_red"] * d["mfo_cost"]
    cv["goal_interest"] = d["goal_stock"] * d["goal_bal"] * d["dep_rate"] * d["imp_mult"]
    cv["subs"] = d["subs_share"] * d["subs_cost"] * d["subs_months"]
    cv["credit_paid"] = -(d["bridges_pm"] * 12 * d["bridge_amt"] * d["loan_rate"] * d["bridge_days"] / 365
                          + d["inst_pm"] * 12 * d["inst_overpay"]) * (d["imp_mult"] if legacy else 1.0)
    if scen:
        cv["payday_interest"] = d["pay_bal"] * d["sav_rate"]
        cv["scen_credit_paid"] = -d["purch_pm"] * 12 * (
            d["card_share"] * d["card_revolve"] * d["purch_amt"] * 0.5 * d["card_rev_months"] / 12 * d["card_rate"]
            + (1 - d["card_share"]) * d["inst_overpay"] * d["purch_amt"] / d["inst_amt"])
    else:
        cv["payday_interest"] = 0.0
        cv["scen_credit_paid"] = 0.0
    cv["net"] = (cv["mfo"] + cv["goal_interest"] + cv["subs"] + cv["credit_paid"] + cv["payday_interest"]
                 + cv["scen_credit_paid"])
    cv["total_y3"] = cv["net"] * a3
    res["cv"] = cv
    # Пилот.
    ms = int(d["m_scale"])
    mp = int(d["m_pilot"])
    mm = int(d["m_monet"])
    gate = mp + 3
    pre = s["pre_scale"]
    in_pilot = [1.0 if mp <= t < ms else 0.0 for t in range(1, N + 1)]
    pl = {
        "m_pilot": mp,
        "gate_month": gate,
        "m_scale": ms,
        "m_monet": mm,
        "clients": d["pilot_n"],
        "test": d["pilot_n"] * d["test_share"],
        "test_conn": d["pilot_n"] * d["test_share"] * d["conn_share"],
        "test_active": d["pilot_active"],
        "pilot_frac": d["pilot_frac"],
        "cost_before_scale": sum(c * f for c, f in zip(s["Ctot"], pre)),
        "cost_pilot_phase": sum(c * f for c, f in zip(s["Ctot"], in_pilot)),
        "rev_pilot_phase": sum(r * f for r, f in zip(s["Rtot"], in_pilot)),
        "loss_stop_gate": -s["cum"][gate - 1],
        "loss_stop_decision": -s["cum"][ms - 2],
    }
    # Ячейка «сценарии вкл»: 12 недель пилота ≈ 3 месяца.
    cell_active = d["pilot_active"] * d["scen_share"]
    shows = cell_active * d["payouts_pm"] * d["pay_cover"] * 3
    scen_rev = [sum(s[k][i] for k in SCEN_REV) for i in range(N)]
    pl["cell"] = {
        "clients": d["pilot_n"] * d["test_share"] * d["scen_share"],
        "active": cell_active,
        "payday_shows_3m": shows,
        "transfers_3m": shows * d["pay_conv"],
        "balance_per_active": d["pay_bal"],
        "balance_cell": cell_active * d["pay_bal"],
        "balance_itt_per_client": cell_active * d["pay_bal"] / (d["pilot_n"] * d["test_share"] * d["scen_share"]),
        "client_interest_3m": cell_active * d["pay_bal"] * d["sav_rate"] * 3 / 12,
        "purchase_calcs_3m": cell_active * d["p_purch"] / 12 * 3,
        "credit_issues_3m": cell_active * d["purch_pm"] * 3,
        "cards_before_monet": sum(a * f for a, f in zip(s["act_scen_credit"], s["pre_monet"])) * d["purch_pm"]
        * d["card_share"],
        "cost_before_scale": sum(c * f for c, f in zip(s["C7"], pre)),
        "cost_pilot_phase": sum(c * f for c, f in zip(s["C7"], in_pilot)),
        "rev_pilot_phase": sum(r * f for r, f in zip(scen_rev, in_pilot)),
    }
    res["pilot"] = pl
    # Сценарный канал целиком.
    res["scen"] = {
        "npv": comp["scen_net"],
        "npv_5y": comp["scen_net_5y"],
        "by": {k: comp[k] for k in SCEN_REV + ["C7"]},
        "years": {k: res["years"][k] for k in SCEN_REV + ["C7", "scen_net"]},
        "rev_3y": sum(sum(s[k][:H]) for k in SCEN_REV),
        "cost_3y": sum(s["C7"][:H]),
        "issues_y3": sum(s["act_scen_credit"][24:36]) * d["purch_pm"],
        "transfers_y3": sum(s["act_scen"][24:36]) * d["payouts_pm"] * d["pay_cover"] * d["pay_conv"],
        "balance_end_y3": s["act_scen"][35] * d["pay_bal"],
    }
    return res


def with_(v, **kw):
    x = dict(v)
    x.update(kw)
    return x


def _name(text, key):
    return "%s (%s)" % (text, P.BY_KEY[key]["code"])


TORNADO = [
    # (ключ, название, ключи величин, которые меняются вместе)
    ("conn_share", _name("Доля подключивших календарь", "conn_share"), ["conn_share"]),
    ("active_share", _name("Доля активных среди подключивших", "active_share"), ["active_share"]),
    ("dchurn", _name("Снижение оттока зарплатных клиентов", "dchurn"), ["dchurn"]),
    ("client_margin", _name("Маржа зарплатного клиента", "client_margin"), ["client_margin"]),
    ("card_uplift", "Прирост трат по карте банка (%s + %s)" % (P.BY_KEY["uplift_cal"]["code"],
                                                             P.BY_KEY["uplift_mcc"]["code"]),
     ["uplift_cal", "uplift_mcc"]),
    ("loss_red", _name("Снижение потерь по кредитным картам", "loss_red"), ["loss_red"]),
    ("salary", _name("Зарплата команды", "salary"), ["salary"]),
    ("pay_new", _name("Доля новых денег в остатках сценария выплаты", "pay_new"), ["pay_new"]),
    ("pay_conv", _name("Перевод на накопительный счёт после карточки выплаты", "pay_conv"), ["pay_conv"]),
    ("dchurn_scen", _name("Снижение оттока от сценариев", "dchurn_scen"), ["dchurn_scen"]),
    ("scoring_red", _name("Скоринг по признакам календаря", "scoring_red"), ["scoring_red"]),
]


def sensitivity(vb, vp, vo):
    """Торнадо: одна величина — пессимистичное и оптимистичное значение,
    остальные — базовые. Полный пересчёт модели для каждой точки."""
    base = summarize(vb)["npv"]
    rows = []
    for key, name, keys in TORNADO:
        lo = summarize(with_(vb, **{k: vp[k] for k in keys}))["npv"]
        hi = summarize(with_(vb, **{k: vo[k] for k in keys}))["npv"]
        if key == "card_uplift":
            vals = tuple(x["uplift_cal"] + x["uplift_mcc"] for x in (vp, vb, vo))
        else:
            vals = (vp[keys[0]], vb[keys[0]], vo[keys[0]])
        rows.append(dict(key=key, name=name, pess=vals[0], base=vals[1], opt=vals[2],
                         npv_pess=lo, npv_opt=hi, npv_base=base,
                         delta_pess=lo - base, delta_opt=hi - base, swing=abs(hi - lo)))
    return rows


def solve_linear(fn, x0, x1):
    """Корень функции, линейной по аргументу."""
    y0, y1 = fn(x0), fn(x1)
    if y1 == y0:
        return None
    return x0 - y0 * (x1 - x0) / (y1 - y0)


def break_even(vb, scen=True, legacy=False):
    """Значения, при которых NPV за 3 года (и справочно за 5 лет) равен нулю.
    Остальные величины — базовые."""
    r = summarize(vb, scen=scen, legacy=legacy)
    out = {}
    for key5, suffix in (("npv", ""), ("npv_5y", "_5y")):
        out["conn_share" + suffix] = solve_linear(
            lambda x: summarize(with_(vb, conn_share=x), scen=scen, legacy=legacy)[key5], 0.10, 0.20)
        out["rev_mult" + suffix] = solve_linear(
            lambda m: summarize(vb, rev_mult=m, scen=scen, legacy=legacy)[key5], 1.0, 2.0)
    if not scen:
        return out
    out["active_share"] = solve_linear(lambda x: summarize(with_(vb, active_share=x))["npv"], 0.30, 0.60)
    out["dchurn"] = solve_linear(lambda x: summarize(with_(vb, dchurn=x))["npv"], 0.005, 0.02)
    # Во сколько раз должна вырасти конверсия в кредит, чтобы кредит один окупил проект.
    out["credit_mult"] = solve_linear(
        lambda m: summarize(with_(vb, c_bridge=vb["c_bridge"] * m, c_inst=vb["c_inst"] * m))["npv"], 1.0, 2.0)
    out["effect_per_active"] = out["rev_mult"] * r["ue"]["Rtot"]
    out["be_active_y3"] = r["ue"]["be_active"]
    out["be_conn_y3"] = r["ue"]["be_conn"]
    # Сценарный канал: при каком эффекте его NPV за 3 года равен нулю.
    out["scen_dchurn"] = solve_linear(
        lambda x: summarize(with_(vb, dchurn_scen=x))["scen"]["npv"], 0.0025, 0.005)
    c0 = vb["pay_conv"]
    f0 = summarize(with_(vb, pay_conv=c0))["scen"]["npv"]
    f1 = summarize(with_(vb, pay_conv=2 * c0))["scen"]["npv"]
    slope = (f1 - f0) / c0
    out["scen_conv"] = None if slope <= 0 else max(0.0, c0 - f0 / slope)
    out["scen_new"] = solve_linear(lambda x: summarize(with_(vb, pay_new=x))["scen"]["npv"], 0.3, 0.7)
    out["pay_be_new"] = r["d"]["pay_be_new"]
    # Стресс: базовый сценарий без отдельных драйверов.
    nb = r["npv_by"]
    out["npv_no_retention"] = r["npv"] - nb["R4"]
    out["npv_no_interchange"] = r["npv"] - nb["R5"]
    out["npv_no_loss_savings"] = r["npv"] - nb["R8"]
    out["npv_no_scenarios"] = nb["profit_noscen"]
    out["npv_no_scen_retention"] = r["npv"] - nb["R11"]
    out["npv_direct_only"] = r["npv"] - nb["R4"] - nb["R5"] - nb["R8"] - nb["R11"]
    return out


GRID_CONN = [0.05, 0.10, 0.15, 0.20, 0.25]
GRID_MULT = [0.5, 0.75, 1.0, 1.25, 1.5]
GRID_NEW = [0.3, 0.4, 0.5, 0.6, 0.7, 0.8]
GRID_PCONV = [0.04, 0.08, 0.12, 0.16]


def grid(vb, key="npv"):
    out = []
    for c in GRID_CONN:
        out.append([summarize(with_(vb, conn_share=c), rev_mult=m)[key] for m in GRID_MULT])
    return out


def grid_scen(vb):
    """NPV сценарного канала за 3 года: доля новых денег × конверсия в перевод."""
    return [[summarize(with_(vb, pay_new=n, pay_conv=c))["scen"]["npv"] for c in GRID_PCONV] for n in GRID_NEW]


def leader(vb, scen=True, legacy=False):
    """Тот же базовый сценарий у банка-лидера (MAU Б10)."""
    salary_mau = vb["mau_leader"] * vb["salary_share"] * 1e6
    res = summarize(vb, salary_mau_override=salary_mau, scen=scen, legacy=legacy)
    return dict(salary_mau=salary_mau, npv=res["npv"], npv_5y=res["npv_5y"], roi=res["roi"],
                payback=res["payback"], total_rev=res["total_rev"], total_cost=res["total_cost"],
                profit_3y=res["profit_3y"], act_y3=res["act_avg_year"][2], irr=res["irr"],
                peak=res["peak"], scen_npv=res["scen"]["npv"])


def before_after(vb):
    """Было → стало для базового сценария: версия 22.11.2026, без сценарного канала
    (с правкой импорта выписок) и со сценарным каналом."""
    out = {}
    for name, scen, legacy in (("v1", False, True), ("noscen", False, False), ("now", True, False)):
        r = summarize(vb, scen=scen, legacy=legacy)
        be = break_even(vb, scen=scen, legacy=legacy)
        ld = leader(vb, scen=scen, legacy=legacy)
        out[name] = {
            "npv": r["npv"], "roi": r["roi"], "payback": r["payback"], "npv_5y": r["npv_5y"],
            "loss_stop_gate": r["pilot"]["loss_stop_gate"], "be_conn": be["conn_share"],
            "leader_npv": ld["npv"], "unit_profit": r["ue"]["profit"],
        }
    return out
