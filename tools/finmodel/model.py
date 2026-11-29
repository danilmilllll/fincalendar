# -*- coding: utf-8 -*-
"""Финансовая модель Финкалендаря кодом на Python.

Независимая реализация того же расчёта, что и формулы в finmodel.xlsx:
генератор берёт из неё числа для отчёта и JSON, проверка сравнивает её
с результатом вычисления формул книги.

Месяц 1 = январь 2027. ROI, NPV и P&L — за 3 года (36 месяцев); срок
окупаемости ищем на 60 месяцах (годы 4–5 — продление тех же допущений).
NPV — денежный поток после налога на прибыль (Ф12, с налоговым щитом),
дисконтированный ставкой после налога (Ф8). ROI и P&L — до налога.

Два гейта. Гейт 1 (С2) — итог пилота: календарь без кредитных предложений
раскатывается на всех (С3). До гейта 2 (С10) кредитные предложения видят
тестовая группа пилота и случайная кредитная доля раскатки (С6); гейт 2 —
по объёму кредитной когорты (С9) и 6-му месяцу жизни её кредитов.
Постоянная контрольная группа (С11) первые С12 месяцев раскатки календаря
не видит.

Сценарный канал (R10–R14, C7) — разница ячеек «сценарии вкл» − «сценарии выкл»;
остальные драйверы — эффект календаря без сценариев («выкл» − контроль).
"""
import math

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
# Где проверяется драйвер: пилот, раскатка с постоянной контрольной группой, гейт 2, данные банка.
CREDIT_REV = ["R1", "R2", "R12", "R13", "R14"]
ROLLOUT_REV = ["R4", "R5", "R8", "R11"]


def derive(v):
    """Расчётные величины — те же формулы, что в листе «Допущения»."""
    d = dict(v)
    d["salary_mau"] = v["mau"] * v["salary_share"]
    d["u_pilot"] = v["conn_share"] / v["conn_bridge"]
    d["act_share_test"] = d["u_pilot"] * v["active_share"]
    d["pilot_active"] = v["pilot_n"] * v["test_share"] * d["u_pilot"] * v["active_share"]
    d["pilot_frac"] = v["pilot_n"] * v["test_share"] / (d["salary_mau"] * 1e6)
    d["leader_infra_mult"] = v["mau_leader"] / v["mau"]
    d["gate_month"] = v["m_pilot"] + 3
    d["m_partner"] = max(v["m_scale"], v["m_pilot"] + 9)
    d["cohort_n"] = v["z_ni"] ** 2 * (1 - v["cohort_p"]) / (v["cohort_margin"] ** 2 * v["cohort_p"])
    d["cell_exposure"] = (v["pilot_main_days"] + v["pilot_ramp_days"] / 2) / (365 / 12)
    d["dec_end"] = min(N, v["m_scale"] + v["dec_months"] - 1)
    d["ftp"] = v["key_rate"]
    d["loan_spread"] = v["loan_rate"] - d["ftp"]
    # Ставка цели = ставка накопительного счёта; для версии 24.11.2026 её можно задать отдельно.
    d["dep_rate"] = v["dep_rate"] if "dep_rate" in v else v["sav_rate"]
    d["ftp_liab"] = d["ftp"] - v["ftp_liab_disc"]
    d["dep_spread"] = d["ftp_liab"] - d["dep_rate"]
    d["disc_m"] = (1 + v["disc_rate"]) ** (1 / 12) - 1
    d["cap_cost"] = v["rw"] * v["car"] * (v["disc_rate"] / (1 - v["tax"]) - d["ftp"])
    # NPV — после налога; в версии 24.11.2026 — до налога (служебный ключ npv_after_tax).
    d["at"] = 1 - v["tax"] if v.get("npv_after_tax", True) else 1.0
    d["bridge_margin"] = (v["bridge_amt"] * (d["loan_spread"] - d["cap_cost"]) * v["bridge_days"] / 365
                          - v["bridge_amt"] * v["bridge_loss"])
    d["bridges_pm"] = v["p_pre_lim"] * v["p_gap"] * v["c_bridge"]
    r = v["loan_rate"] / 12
    n = v["inst_months"]
    a = v["inst_amt"]
    pmt = a * r * (1 + r) ** n / ((1 + r) ** n - 1)
    d["inst_overpay"] = pmt * n - a
    d["inst_margin"] = d["inst_overpay"] * (d["loan_spread"] - v["cor"] - d["cap_cost"]) / v["loan_rate"]
    d["inst_pm"] = v["p_big"] / 12 * v["p_pre_inst"] * v["c_inst"]
    d["bridge_el"] = v["bridge_amt"] * v["bridge_loss"]
    d["inst_el"] = d["inst_overpay"] * v["cor"] / v["loan_rate"]
    d["goal_margin"] = (v["new_money"] * d["dep_spread"]
                        - (1 - v["new_money"]) * (d["dep_rate"] - v["cur_rate"]))
    d["goal_stock"] = v["p_big"] * v["c_goal"] * v["goal_months"] / 12
    d["churn_m"] = 1 - (1 - v["churn"]) ** (1 / 12)
    d["ic_net"] = v["mbv"] - v["cashback_cost"]
    d["imp_mult"] = 1 + v["imp_share"] * v["imp_uplift"]
    # Сценарии.
    d["payout_net"] = v["avg_wage"] * (1 - v["ndfl"]) / v["payouts_pm"]
    d["pay_bal"] = (v["payouts_pm"] * v["pay_cover"] * v["pay_conv"] * d["payout_net"]
                    * v["pay_share"] * v["pay_hold"])
    d["pay_margin"] = v["pay_new"] * (d["ftp_liab"] - v["cur_rate"]) - (v["sav_rate"] - v["cur_rate"])
    d["pay_be_new"] = (v["sav_rate"] - v["cur_rate"]) / (d["ftp_liab"] - v["cur_rate"])
    # Сценарии на раскатке: ячейки «вкл / выкл» на Д38 месяцев, затем — у всех;
    # сценарий выплаты на всех — только при Д12 ≥ Д14 (служебный ключ pay_force — для версии 24.11.2026).
    d["scen_cell_months"] = v["holdout_months"]
    d["pay_on"] = (float(v["pay_force"]) if "pay_force" in v
                   else (1.0 if v["pay_new"] >= d["pay_be_new"] else 0.0))
    d["review1_month"] = v["m_scale"] + v["review1"]
    d["review2_month"] = v["m_scale"] + v["holdout_months"]
    # Сценарий «С нуля» (С24–С36): то же расписание, сдвинутое на С26 месяцев.
    if "mvp_months" in v and "mvp_months_scratch" in v:
        sh = v["mvp_months_scratch"] - v["mvp_months"]
        d["mvp_shift"] = sh
        d["m_pilot_0"] = v["m_pilot"] + sh
        d["gate_month_0"] = d["m_pilot_0"] + 3
        d["m_scale_0"] = v["m_scale"] + sh
        d["m_partner_0"] = max(d["m_scale_0"], d["m_pilot_0"] + 9)
        for k in ("m_monet", "m_monet_inst", "m_monet_card"):
            d[k + "_0"] = v[k] if v[k] > 60 else min(61, v[k] + sh)
        d["dec_end_0"] = min(N, d["m_scale_0"] + v["dec_months"] - 1)
        d["review1_month_0"] = d["m_scale_0"] + v["review1"]
        d["review2_month_0"] = d["m_scale_0"] + v["holdout_months"]
        # ИТ банка в фазе MVP при старте с MVP v3 (З30, З31): тот же объём работ, что при старте с нуля, за С24 месяцев.
        d["it_mvp_v3"] = v["it_mvp"] * v["mvp_months_scratch"] / v["mvp_months"]
        d["it_scen_v3"] = v["it_scen"] * v["mvp_months_scratch"] / v["mvp_months"]
    # Доля удержания от сценариев (Д35), которая приходится на сценарий выплаты (Д40): по касаниям в ячейке пилота.
    # Служебный ключ ret_pay_split=False — версия до уточнения (удержание от сценариев у всех, кто видит сценарии).
    d["ret_pay_share"] = (v["payouts_pm"] * v["pay_cover"] / (v["payouts_pm"] * v["pay_cover"] + v["p_purch"] / 12)
                          if v.get("ret_pay_split", True) else 0.0)
    d["purch_pm"] = v["p_purch"] / 12 * v["p_credit_ok"] * v["c_deeplink"] * v["approve"]
    d["purch_amt"] = v["card_limit"] * v["card_util"]
    rev_bal = v["card_revolve"] * d["purch_amt"] * 0.5 * v["card_rev_months"] / 12
    d["card_margin"] = (d["purch_amt"] * d["ic_net"]
                        - d["purch_amt"] * (d["ftp"] + d["cap_cost"]) * v["card_days"] / 365
                        + rev_bal * (v["card_int_share"] * v["card_rate"] - d["ftp"] - v["card_cor"] - d["cap_cost"])
                        - v["card_issue"])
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


SERIES = (["t", "df", "access", "conn", "new", "act", "cred_pre", "act_credit", "act_credit_inst", "act_partner",
           "ret", "act_scen", "act_pay", "act_scen_credit_inst", "act_scen_credit_card",
           "ret_scen_other", "ret_pay_cells", "ret_pay_after", "ret_scen",
           "cohort_new", "cohort_cum", "cohort_flag", "cohort_i_new", "cohort_i_cum", "cohort_i_flag",
           "cards_new", "cards_cum", "cards_flag",
           "pre_scale", "pre_monet", "pre_monet_inst", "pre_monet_card", "cells", "hold_win", "win12",
           "in_pilot", "fwd", "fwd_dec", "fwd_r1", "fwd_r2", "in_dec"] + REV + ["Rtot", "el_new"] + COST
          + ["Ctot", "fte_team", "fte_it", "fte_sup", "fte_scen_t", "mkt_fixed", "V1", "V2", "V3", "V4", "Vtot",
             "fixed", "staff", "profit", "cum", "flag", "dcum", "dflag", "scen_net", "profit_noscen"])


def _flag(i, m, cum, prev):
    if i == 0:
        return 1.0 if cum >= 0 else 0.0
    return float(m) if (cum >= 0 and prev < 0) else 0.0


def run(v, salary_mau_override=None, rev_mult=1.0, scen=True, legacy=False, leader=False):
    """Помесячный расчёт. v — входные величины сценария (без расчётных).
    salary_mau_override — зарплатные MAU, чел. (оценка масштаба банка-лидера);
    leader=True — затраты банка-лидера: ИТ банка × Б14, постоянная инфраструктура × Б15.
    scen=False — без сценарного канала; legacy=True — как в версии 22.11.2026
    (множитель импорта выписок у кредитных драйверов). Служебный ключ imp_partner=True — множитель импорта
    у партнёрских офферов, как до уточнения (версии 22.11.2026 и 24.11.2026)."""
    assert not (legacy and scen), "версия 22.11.2026 — без сценарного канала"
    d = derive(v)
    salary_mau = d["salary_mau"] * 1e6 if salary_mau_override is None else salary_mau_override
    # Пилот задан числом клиентов: у банка другого масштаба доля зарплатных MAU
    # в тестовой группе другая, а число клиентов то же.
    pilot_level = d["pilot_n"] * d["test_share"] / salary_mau
    pilot_act = d["pilot_active"]
    credit_imp = d["imp_mult"] if legacy else 1.0
    partner_imp = d["imp_mult"] if v.get("imp_partner", False) else 1.0
    sp = d["ret_pay_share"]
    it_mult = d["leader_it_mult"] if leader else 1.0
    infra_mult = d["leader_infra_mult"] if leader else 1.0
    legacy_cell = bool(v.get("scen_credit_cell_only", False))
    at = d["at"]
    mp, ms, mm, mpart = d["m_pilot"], d["m_scale"], d["m_monet"], d["m_partner"]
    mi, mc = d["m_monet_inst"], d["m_monet_card"]
    gate, ramp = d["gate_month"], d["ramp"]
    cells_end = ms + d["scen_cell_months"]
    s = {k: [0.0] * N for k in SERIES}
    prev_conn = 0.0
    ret = 0.0
    ret_other = ret_pay_c = ret_pay_a = 0.0
    cohort = cohort_i = cards = 0.0
    cum = dcum = 0.0
    prev = dprev = 0.0
    for i in range(N):
        m = i + 1
        s["t"][i] = m
        df = 1 / (1 + d["disc_m"]) ** m
        s["df"][i] = df
        cap = 1 - d["holdout"] if m < ms + d["holdout_months"] else 1.0
        if m < mp:
            access = 0.0
        elif m < ms:
            access = pilot_level
        else:
            access = max(pilot_level, min(cap, (m - ms + 1) / ramp))
        conn = salary_mau * access * (d["u_pilot"] if m < ms else d["conn_share"])
        new = max(0.0, conn - prev_conn)
        prev_conn = conn
        act = conn * d["active_share"]
        if m < mp:
            cred_pre = 0.0
        else:
            pa = min(act, pilot_act)
            cred_pre = pa + d["credit_share"] * (act - pa)
        # Гейт 2 — по продуктам: «мостик» (С10), рассрочка (С18), карта из расчёта покупки (С20).
        if m < mp:
            act_credit = act_credit_inst = 0.0
        else:
            act_credit = cred_pre if m < mm else act
            act_credit_inst = cred_pre if m < mi else act
        act_partner = act if m >= mpart else 0.0
        ret = ret * (1 - d["churn_m"]) + act * d["dchurn"] / 12
        # Сценарии: в пилоте — ячейка «вкл» тестовой группы; на раскатке — ячейка «вкл» (Д37) на Д38 месяцев,
        # затем — у всех. Сценарий выплаты после ячеек — у всех, только если Д12 ≥ Д14 (Д39).
        if not scen or m < mp:
            act_scen = 0.0
        elif m < ms:
            act_scen = act * d["scen_share"]
        elif m < cells_end:
            act_scen = act * d["scen_share_roll"]
        else:
            act_scen = act
        if not scen:
            act_pay = 0.0
        elif m < cells_end:
            act_pay = act_scen
        else:
            act_pay = act * d["pay_on"]
        # Кредитные варианты расчёта покупки — та же доля, что у кредитных предложений календаря,
        # до гейта 2 своего продукта.
        cred_ratio = cred_pre / act if act > 0 else 0.0
        if legacy_cell and ms <= m < mi:
            # Версия 24.11.2026: между раскаткой и гейтом 2 кредитные варианты — только ячейка «вкл» пилота.
            act_sc_i = min(act_scen, pilot_act * d["scen_share"])
        else:
            act_sc_i = act_scen * act_credit_inst / act if act > 0 else 0.0
        if legacy_cell and ms <= m < mc:
            act_sc_c = min(act_scen, pilot_act * d["scen_share"])
        else:
            act_sc_c = act_scen * (cred_pre if m < mc else act) / act if act > 0 else 0.0
        # Удержание от сценариев: доля Д40 — от сценария выплаты (приток — по тем, кто его видит), остальное —
        # от остальных сценариев. После ячеек удержание от сценария выплаты — только если Д39 = 1.
        ret_other = ret_other * (1 - d["churn_m"]) + act_scen * (1 - sp) * d["dchurn_scen"] / 12
        ret_pay_c = (ret_pay_c * (1 - d["churn_m"])
                     + (act_scen if m < cells_end else 0.0) * sp * d["dchurn_scen"] / 12)
        ret_pay_a = (ret_pay_a * (1 - d["churn_m"])
                     + (act if (scen and m >= cells_end) else 0.0) * sp * d["dchurn_scen"] / 12)
        ret_scen = ret_other + ret_pay_c + d["pay_on"] * ret_pay_a
        # Когорты гейта 2: выдачи тестовой группы пилота и кредитной доли раскатки.
        cohort_new = cred_pre * d["bridges_pm"]
        cohort += cohort_new
        sc_cred = act_scen * cred_ratio
        cohort_i_new = cred_pre * d["inst_pm"] + sc_cred * d["purch_pm"] * (1 - d["card_share"])
        cohort_i += cohort_i_new
        cards_new = sc_cred * d["purch_pm"] * d["card_share"]
        cards += cards_new
        s["access"][i] = access
        s["conn"][i] = conn
        s["new"][i] = new
        s["act"][i] = act
        s["cred_pre"][i] = cred_pre
        s["act_credit"][i] = act_credit
        s["act_credit_inst"][i] = act_credit_inst
        s["act_partner"][i] = act_partner
        s["ret"][i] = ret
        s["act_scen"][i] = act_scen
        s["act_pay"][i] = act_pay
        s["act_scen_credit_inst"][i] = act_sc_i
        s["act_scen_credit_card"][i] = act_sc_c
        s["ret_scen_other"][i] = ret_other
        s["ret_pay_cells"][i] = ret_pay_c
        s["ret_pay_after"][i] = ret_pay_a
        s["ret_scen"][i] = ret_scen
        s["cohort_new"][i] = cohort_new
        s["cohort_cum"][i] = cohort
        s["cohort_flag"][i] = 1.0 if cohort < d["cohort_n"] else 0.0
        s["cohort_i_new"][i] = cohort_i_new
        s["cohort_i_cum"][i] = cohort_i
        s["cohort_i_flag"][i] = 1.0 if cohort_i < d["cohort_n"] else 0.0
        s["cards_new"][i] = cards_new
        s["cards_cum"][i] = cards
        s["cards_flag"][i] = 1.0 if cards < d["cohort_cards"] else 0.0
        s["pre_scale"][i] = 1.0 if m < ms else 0.0
        s["in_pilot"][i] = 1.0 if mp <= m < ms else 0.0
        s["pre_monet"][i] = 1.0 if m < mm else 0.0
        s["pre_monet_inst"][i] = 1.0 if m < mi else 0.0
        s["pre_monet_card"][i] = 1.0 if m < mc else 0.0
        s["cells"][i] = 1.0 if m < cells_end else 0.0
        s["hold_win"][i] = 1.0 if ms <= m < ms + d["holdout_months"] else 0.0
        s["win12"][i] = 1.0 if ms <= m < ms + d["review1"] else 0.0
        s["fwd"][i] = 1.0 if m > gate else 0.0
        s["fwd_dec"][i] = 1.0 if gate < m <= d["dec_end"] else 0.0
        s["fwd_r1"][i] = 1.0 if m > d["review1_month"] else 0.0
        s["fwd_r2"][i] = 1.0 if m > d["review2_month"] else 0.0
        s["in_dec"][i] = 1.0 if m <= d["dec_end"] else 0.0

        # Ожидаемые потери по новым кредитам календаря и сценариев — база эффекта скоринга,
        # с гейта 2 «мостика» (после ретро-теста риск-подразделения).
        el_new = ((act_credit * d["bridges_pm"] * d["bridge_el"] + act_credit_inst * d["inst_pm"] * d["inst_el"]
                   + d["purch_pm"] * (act_sc_c * d["card_share"] * d["card_el"]
                                      + act_sc_i * (1 - d["card_share"]) * d["inst_el"] * d["purch_amt"]
                                      / d["inst_amt"])) * (1 - d["cannib"])
                  if m >= mm else 0.0)
        s["el_new"][i] = el_new
        rev = {
            "R1": act_credit * d["bridges_pm"] * d["bridge_margin"] * (1 - d["cannib"]) * credit_imp,
            "R2": act_credit_inst * d["inst_pm"] * d["inst_margin"] * (1 - d["cannib"]) * credit_imp,
            "R3": act * d["goal_stock"] * d["goal_bal"] * d["goal_margin"] / 12 * d["imp_mult"],
            "R4": ret * d["client_margin"] / 12,
            # Комиссионный доход — только с раскатки.
            "R5": (act * d["spend"] * (d["uplift_cal"] + d["uplift_mcc"]) * d["ic_net"]
                   if m >= ms else 0.0),
            # Партнёрские офферы от выписок не зависят (правило защиты данных): множителя импорта нет.
            "R6": (act_partner * d["offers_pm"] * d["ctr"] * d["mcc_factor"] * d["conv"]
                   * d["cpa"] * d["incr"] * partner_imp),
            "R7": act * d["share_loan"] * d["delinq"] / 12 * d["delinq_red"] * d["case_cost"],
            "R8": act * d["share_loan"] * d["card_debt"] * d["cor"] * d["loss_red"] / 12,
            "R9": act * d["calls_saved"] / 12 * d["call_cost"],
            "R10": act_pay * d["pay_bal"] * d["pay_margin"] / 12,
            "R11": ret_scen * d["client_margin"] / 12,
            "R12": act_sc_c * d["purch_pm"] * d["card_share"] * d["card_margin"] * (1 - d["cannib"]),
            "R13": (act_sc_i * d["purch_pm"] * (1 - d["card_share"]) * d["inst_s_margin"]
                    * (1 - d["cannib"])),
            "R14": d["scoring_red"] * el_new if scen else 0.0,
        }
        rtot = 0.0
        for k in REV:
            val = rev[k] * rev_mult
            s[k][i] = val
            rtot += val
        s["Rtot"][i] = rtot

        if m < mp and d.get("fte_mvp") is not None:
            fte = d["fte_mvp"]
        elif m < ms:
            fte = d["fte_build"]
        elif m < ms + ramp:
            fte = d["fte_scale"]
        else:
            fte = d["fte_steady"]
        v3 = d.get("fte_mvp") is not None and "it_mvp_v3" in d
        if m < mp:
            it = d["it_mvp_v3"] if v3 else d["it_mvp"]
        elif m < ms:
            it = d["it_pilot"]
        elif m < ms + ramp:
            it = d["it_scale"]
        else:
            it = d["it_steady"]
        it *= it_mult
        if m < mp:
            mk = 0.0
        elif m < ms:
            mk = d["mkt_pilot"]
        elif m < ms + ramp:
            mk = d["mkt_ramp"]
        else:
            mk = d["mkt_steady"]
        sup = d["fte_support"] if m >= mp else 0.0
        fte_scen = ((d["it_scen_v3"] if v3 else d["it_scen"]) * it_mult if m < mp else d["fte_scen"]) if scen else 0.0
        legal_scen = d["legal_scen"] / (mp - 1) if (scen and m < mp) else 0.0
        v1 = conn * d["infra_var"] / 12
        v2 = act * (d["calls_new"] + d["imp_share"] * d["imp_calls"]) / 12 * d["call_cost"]
        v3 = new * d["act_cost"]
        v4 = act_scen * d["scen_calls"] / 12 * d["call_cost"]
        cost = {
            "C1": fte * d["fte_cost"],
            "C2": it * d["fte_cost"],
            "C3": (d["infra_pilot"] if m < ms else d["infra_scale"]) / 12 * infra_mult + v1,
            "C4": sup * d["fte_cost"] + v2,
            "C5": (((d["legal_once"] + (d.get("rights_cost", 0.0) if v3 else 0.0)) / (mp - 1) if m < mp else 0.0)
                   + (d["legal_year"] / 12 if m > 12 else 0.0)),
            "C6": mk + v3,
            "C7": fte_scen * d["fte_cost"] + legal_scen + v4,
        }
        ctot = 0.0
        for k in COST:
            s[k][i] = cost[k]
            ctot += cost[k]
        s["Ctot"][i] = ctot
        s["fte_team"][i] = fte
        s["fte_it"][i] = it
        s["fte_sup"][i] = sup
        s["fte_scen_t"][i] = fte_scen
        s["mkt_fixed"][i] = mk
        s["V1"][i] = v1
        s["V2"][i] = v2
        s["V3"][i] = v3
        s["V4"][i] = v4
        s["Vtot"][i] = v1 + v2 + v3 + v4
        s["fixed"][i] = ctot - (v1 + v2 + v3 + v4)
        s["staff"][i] = (fte + it + sup + fte_scen) * d["fte_cost"]
        profit = rtot - ctot
        s["profit"][i] = profit
        s["scen_net"][i] = sum(s[k][i] for k in SCEN_REV) - cost["C7"]
        s["profit_noscen"][i] = profit - s["scen_net"][i]
        cum += profit
        s["cum"][i] = cum
        s["flag"][i] = _flag(i, m, cum, prev)
        prev = cum
        dcum += profit * at * df
        s["dcum"][i] = dcum
        s["dflag"][i] = _flag(i, m, dcum, dprev)
        dprev = dcum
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


def summarize(v, salary_mau_override=None, rev_mult=1.0, scen=True, legacy=False, leader=False):
    d, s = run(v, salary_mau_override, rev_mult, scen, legacy, leader)
    df = s["df"]
    at = d["at"]
    res = {"d": d, "s": s, "at": at}
    res["total_rev"] = sum(s["Rtot"][:H])
    res["total_cost"] = sum(s["Ctot"][:H])
    res["profit_3y"] = res["total_rev"] - res["total_cost"]
    res["roi"] = res["profit_3y"] / res["total_cost"]
    # NPV и вклады в NPV — после налога; справочно — до налога.
    res["npv_pre"] = npv(s["profit"], df)
    res["npv_pre_5y"] = npv(s["profit"], df, N)
    res["npv"] = at * res["npv_pre"]
    res["npv_5y"] = at * res["npv_pre_5y"]
    res["profit_5y"] = sum(s["profit"])
    comp = {}
    for k in REV + COST + ["Rtot", "Ctot", "Vtot", "V1", "V2", "V3", "V4", "fixed", "staff", "profit", "el_new",
                           "scen_net", "profit_noscen"]:
        comp[k] = at * npv(s[k], df)
        comp[k + "_5y"] = at * npv(s[k], df, N)
    res["npv_by"] = comp
    res["payback"] = payback(s["cum"], s["flag"])
    res["disc_payback"] = payback(s["dcum"], s["dflag"])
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
    # Ценность для клиента, ₽ на активного пользователя в год (2029): кредит и сценарии — с долей
    # активных 2029 года, которым продукт доступен (кредитная доля до гейта 2, ячейки сценариев на раскатке).
    a_y3 = sum(s["act"][24:36])
    w = {k: (sum(s[k][24:36]) / a_y3 if a_y3 > 0 else 0.0)
         for k in ("act_credit", "act_credit_inst", "act_pay", "act_scen_credit_card", "act_scen_credit_inst")}
    res["cv_weights"] = w
    cv = {}
    cv["mfo"] = d["p_gap"] * 12 * d["mfo_share"] * d["mfo_red"] * d["mfo_cost"]
    cv["goal_interest"] = d["goal_stock"] * d["goal_bal"] * d["dep_rate"] * d["imp_mult"]
    cv["subs"] = d["subs_share"] * d["subs_cost"] * d["subs_months"]
    cv["credit_paid"] = -(d["bridges_pm"] * 12 * d["bridge_amt"] * d["loan_rate"] * d["bridge_days"] / 365
                          * w["act_credit"]
                          + d["inst_pm"] * 12 * d["inst_overpay"] * w["act_credit_inst"]) * (
        d["imp_mult"] if legacy else 1.0)
    if scen:
        cv["payday_interest"] = d["pay_bal"] * d["sav_rate"] * w["act_pay"]
        cv["scen_credit_paid"] = -d["purch_pm"] * 12 * (
            d["card_share"] * d["card_revolve"] * d["purch_amt"] * 0.5 * d["card_rev_months"] / 12 * d["card_rate"]
            * w["act_scen_credit_card"]
            + (1 - d["card_share"]) * d["inst_overpay"] * d["purch_amt"] / d["inst_amt"] * w["act_scen_credit_inst"])
    else:
        cv["payday_interest"] = 0.0
        cv["scen_credit_paid"] = 0.0
    cv["net"] = (cv["mfo"] + cv["goal_interest"] + cv["subs"] + cv["credit_paid"] + cv["payday_interest"]
                 + cv["scen_credit_paid"])
    cv["total_y3"] = cv["net"] * a3
    res["cv"] = cv
    # Пилот и гейты.
    ms = int(d["m_scale"])
    mp = int(d["m_pilot"])
    mm = int(d["m_monet"])
    gate = int(d["gate_month"])
    pre = s["pre_scale"]
    in_pilot = [1.0 if mp <= t < ms else 0.0 for t in range(1, N + 1)]
    cohort_month = 1 + int(sum(s["cohort_flag"]))
    cohort_i_month = 1 + int(sum(s["cohort_i_flag"]))
    cards_month = 1 + int(sum(s["cards_flag"]))
    r1m, r2m = int(d["review1_month"]), int(d["review2_month"])
    cum = s["cum"]
    peak_month = min(range(N), key=lambda i: cum[i]) + 1 if min(cum) < 0 else None
    pos_from = None
    for t in range(N, ms - 1, -1):
        if s["profit"][t - 1] > 0:
            pos_from = t
        else:
            break

    def fwd(mask, series=None, h=N):
        ser = s["profit"] if series is None else series
        return at * sum(p * f * w for p, f, w in zip(ser[:h], df[:h], mask[:h]))
    r1_dec = [a * b for a, b in zip(s["fwd_r1"], s["in_dec"])]
    r2_dec = [a * b for a, b in zip(s["fwd_r2"], s["in_dec"])]
    pl = {
        "m_pilot": mp,
        "gate_month": gate,
        "m_scale": ms,
        "m_partner": int(d["m_partner"]),
        "m_monet": mm,
        "m_monet_inst": int(d["m_monet_inst"]),
        "m_monet_card": int(d["m_monet_card"]),
        "cells_end": int(ms + d["scen_cell_months"]),
        "review1_month": r1m,
        "review2_month": r2m,
        "cum_review1": s["cum"][r1m - 1] if r1m <= N else None,
        "cum_review2": s["cum"][r2m - 1] if r2m <= N else None,
        "profit_review1": s["profit"][r1m - 1] if r1m <= N else None,
        "profit_review2": s["profit"][r2m - 1] if r2m <= N else None,
        "clients": d["pilot_n"],
        "test": d["pilot_n"] * d["test_share"],
        "u_pilot": d["u_pilot"],
        "test_conn": d["pilot_n"] * d["test_share"] * d["u_pilot"],
        "test_active": d["pilot_active"],
        "act_share_test": d["act_share_test"],
        "pilot_frac": d["pilot_frac"],
        "cost_to_gate": sum(s["Ctot"][:gate]),
        "cost_pilot_to_gate": sum(s["Ctot"][mp - 1:gate]),
        "cost_before_scale": sum(c * f for c, f in zip(s["Ctot"], pre)),
        "cost_pilot_phase": sum(c * f for c, f in zip(s["Ctot"], in_pilot)),
        "rev_pilot_phase": sum(r * f for r, f in zip(s["Rtot"], in_pilot)),
        "loss_stop_gate": -s["cum"][gate - 1],
        "pv_to_gate": at * sum(p * f for p, f in zip(s["profit"][:gate], df[:gate])),
        "fwd_36": at * sum(p * f * w for p, f, w in zip(s["profit"][:H], df[:H], s["fwd"][:H])),
        "fwd_dec": at * sum(p * f * w for p, f, w in zip(s["profit"], df, s["fwd_dec"])),
        "fwd_60": at * sum(p * f * w for p, f, w in zip(s["profit"], df, s["fwd"])),
        "dec_end": int(d["dec_end"]),
        # NPV вперёд после пересмотров раскатки (после налога, дисконт к месяцу 0): до месяца 60 и до С17.
        "fwd_r1_60": fwd(s["fwd_r1"]),
        "fwd_r1_dec": fwd(r1_dec),
        "fwd_r2_60": fwd(s["fwd_r2"]),
        "fwd_r2_dec": fwd(r2_dec),
        "fwd_r2_by": {k: fwd(s["fwd_r2"], s[k]) for k in REV + ["Ctot"]},
        "peak_loss": -min(min(cum), 0.0),
        "peak_month": peak_month,
        "profit_positive_from_month": pos_from,
        "cum_60": cum[N - 1],
        "cohort_n": d["cohort_n"],
        "cohort_month": cohort_month if cohort_month <= N else None,
        "m_monet_calc": min(N + 1, cohort_month + 7),
        "cohort_before_monet": sum(x * f for x, f in zip(s["cohort_new"], s["pre_monet"])),
        "cohort_i_month": cohort_i_month if cohort_i_month <= N else None,
        "m_monet_inst_calc": min(N + 1, cohort_i_month + 7),
        "cohort_i_before_monet": sum(x * f for x, f in zip(s["cohort_i_new"], s["pre_monet_inst"])),
        "cards_month": cards_month if cards_month <= N else None,
        # Гейт 2 карты: когорта карт готова к выводу (С19 карт, 6 месяцев жизни и месяц на решение), но карту для
        # всех открывают, только если вклад портфеля больше нуля — маржа карты Д30 > 0; иначе — за горизонтом.
        "m_monet_card_cohort": min(N + 1, cards_month + 7),
        "m_monet_card_calc": min(N + 1, cards_month + 7) if d["card_margin"] > 0 else N + 1,
        "cards_before_monet": sum(x * f for x, f in zip(s["cards_new"], s["pre_monet_card"])),
        "credit_actives_avg_y2": sum(s["act_credit"][12:24]) / 12,
    }
    # Ячейка «сценарии вкл»: экспозиция за пилот — С15 месяцев.
    cell_active = d["pilot_active"] * d["scen_share"]
    ex = d["cell_exposure"]
    shows = cell_active * d["payouts_pm"] * d["pay_cover"] * ex
    scen_rev = [sum(s[k][i] for k in SCEN_REV) for i in range(N)]
    pl["cell"] = {
        "clients": d["pilot_n"] * d["test_share"] * d["scen_share"],
        "active": cell_active,
        "exposure_months": ex,
        "payday_shows": shows,
        "transfers": shows * d["pay_conv"],
        "balance_per_active": d["pay_bal"],
        "balance_cell": cell_active * d["pay_bal"],
        "balance_itt_per_client": cell_active * d["pay_bal"] / (d["pilot_n"] * d["test_share"] * d["scen_share"]),
        "client_interest": cell_active * d["pay_bal"] * d["sav_rate"] * ex / 12,
        "purchase_calcs": cell_active * d["p_purch"] / 12 * ex,
        "credit_issues": cell_active * d["purch_pm"] * ex,
        "cards_before_monet": pl["cards_before_monet"],
        "cost_before_scale": sum(c * f for c, f in zip(s["C7"], pre)),
        "cost_pilot_phase": sum(c * f for c, f in zip(s["C7"], in_pilot)),
        "rev_pilot_phase": sum(r * f for r, f in zip(scen_rev, in_pilot)),
    }
    res["pilot"] = pl
    # Сценарий выплаты целиком: остатки (R10) и его часть удержания от сценариев (Д40 в R11); вариант «после ячеек —
    # у всех» при любой доле новых денег и порог доли новых денег, при котором этот вклад до месяца 60 равен нулю.
    cm12 = d["client_margin"] / 12 * rev_mult
    after = [1.0 - x for x in s["cells"]]
    pay_ret = [(s["ret_pay_cells"][i] + d["pay_on"] * s["ret_pay_after"][i]) * cm12 for i in range(N)]
    bal_after = [s["act"][i] * after[i] * d["pay_bal"] / 12 * rev_mult for i in range(N)]
    ret_after = [s["ret_pay_after"][i] * cm12 for i in range(N)]
    k_after, b_after = npv(bal_after, df, N), npv(ret_after, df, N)
    on_after = [x * d["pay_margin"] + y for x, y in zip(bal_after, ret_after)]
    res["payday"] = {
        "share": d["ret_pay_share"], "on": d["pay_on"],
        "r10": comp["R10"], "r10_5y": comp["R10_5y"],
        "ret": at * npv(pay_ret, df), "ret_5y": at * npv(pay_ret, df, N),
        "after_on": at * npv(on_after, df), "after_on_5y": at * npv(on_after, df, N),
        "after_ret_5y": at * b_after,
        "be_new_with_retention": (((d["sav_rate"] - d["cur_rate"]) - b_after / k_after) / (d["ftp_liab"] - d["cur_rate"])
                                  if k_after > 0 else None),
    }
    res["payday"]["total"] = res["payday"]["r10"] + res["payday"]["ret"]
    res["payday"]["total_5y"] = res["payday"]["r10_5y"] + res["payday"]["ret_5y"]
    # Сценарный канал целиком.
    res["scen"] = {
        "npv": comp["scen_net"],
        "npv_5y": comp["scen_net_5y"],
        "by": {k: comp[k] for k in SCEN_REV + ["C7"]},
        "years": {k: res["years"][k] for k in SCEN_REV + ["C7", "scen_net"]},
        "rev_3y": sum(sum(s[k][:H]) for k in SCEN_REV),
        "cost_3y": sum(s["C7"][:H]),
        "issues_y3": d["purch_pm"] * (d["card_share"] * sum(s["act_scen_credit_card"][24:36])
                                      + (1 - d["card_share"]) * sum(s["act_scen_credit_inst"][24:36])),
        "transfers_y3": sum(s["act_pay"][24:36]) * d["payouts_pm"] * d["pay_cover"] * d["pay_conv"],
        "balance_end_y3": s["act_pay"][35] * d["pay_bal"],
        "balance_peak": max(s["act_pay"]) * d["pay_bal"],
    }
    # Доли драйверов в чистом доходе за 3 года (вклад в NPV после налога).
    rtot = comp["Rtot"]
    res["shares"] = {
        "credit": sum(comp[k] for k in CREDIT_REV) / rtot,
        "rollout": sum(comp[k] for k in ROLLOUT_REV) / rtot,
        "by": {k: comp[k] / rtot for k in REV},
    }
    return res


def with_(v, **kw):
    x = dict(v)
    x.update(kw)
    return x


GATE2_KEYS = ("m_monet", "m_monet_inst", "m_monet_card")


def gate2_months(v):
    """Месяцы гейта 2 по объёму когорт продуктов при входных величинах v (С10, С18, С20 не используются)."""
    pl = summarize(v)["pilot"]
    return {"m_monet": pl["m_monet_calc"], "m_monet_inst": pl["m_monet_inst_calc"],
            "m_monet_card": pl["m_monet_card_calc"]}


def common_gate_month(v):
    """Общий гейт 2 «мостика» и рассрочки, как в версии до уточнений: одна когорта выдач тестовой группы
    и кредитной доли раскатки, объём С9, 6 месяцев жизни и месяц на решение (только для истории правок)."""
    d, s = run(v)
    cum, k = 0.0, 0
    for i in range(N):
        cum += s["cred_pre"][i] * (d["bridges_pm"] + d["inst_pm"])
        if cum < d["cohort_n"]:
            k += 1
    return min(N + 1, 1 + k + 7)


def ncdf(x):
    return 0.5 * (1 + math.erf(x / math.sqrt(2)))


def power(v):
    """Мощность проверки: эффект по ITT и минимально детектируемый эффект (MDE) в пилоте
    и на раскатке с постоянной контрольной группой. Те же формулы — на листе «Пилот»."""
    d = derive(v)
    _, s = run(v)
    z2 = d["z_two"]
    n_t = d["pilot_n"] * d["test_share"]
    n_c = d["pilot_n"] * (1 - d["test_share"])
    sm = d["salary_mau"] * 1e6
    n_h = d["holdout"] * sm
    n_r = (1 - d["holdout"]) * sm
    k_p = math.sqrt(1 / n_t + 1 / n_c)
    k_r = math.sqrt(1 / n_h + 1 / n_r)
    a_p = d["act_share_test"]
    a_r = d["conn_share"] * d["active_share"]
    w_p = d["churn_obs"] / 12
    w_r = d["holdout_months"] / 12
    p_p = 1 - (1 - d["churn"]) ** w_p
    p_r = 1 - (1 - d["churn"]) ** w_r
    out = {"n_test": n_t, "n_control": n_c, "n_holdout": n_h, "n_rollout": n_r, "k_pilot": k_p, "k_rollout": k_r,
           "act_share_pilot": a_p, "act_share_rollout": a_r, "churn_p_pilot": p_p, "churn_p_rollout": p_r}
    # Отток (R4): абсолютная доля ушедших за окно; на активного — п. п. в год.
    out["churn_itt_pilot"] = a_p * d["dchurn"] * w_p
    out["churn_mde_pilot"] = z2 * math.sqrt(p_p * (1 - p_p)) * k_p
    out["churn_mde_pilot_active_pa"] = out["churn_mde_pilot"] / a_p / w_p
    out["churn_itt_rollout"] = a_r * d["dchurn"] * w_r
    out["churn_mde_rollout"] = z2 * math.sqrt(p_r * (1 - p_r)) * k_r
    out["churn_mde_rollout_active_pa"] = out["churn_mde_rollout"] / a_r / w_r
    out["churn_mde_default_lo_pa"] = out["churn_mde_pilot"] / d["default_act_lo"] / w_p
    out["churn_mde_default_hi_pa"] = out["churn_mde_pilot"] / d["default_act_hi"] / w_p
    # Траты (R5): относительный эффект к средним тратам клиента.
    up = d["uplift_cal"] + d["uplift_mcc"]
    out["spend_itt_pilot"] = a_p * up
    out["spend_mde_pilot"] = z2 * d["spend_cv"] * k_p
    out["spend_itt_rollout"] = a_r * up
    out["spend_mde_rollout"] = z2 * d["spend_cv"] * k_r
    # Доля новых денег (Д12): эффект на все остатки клиента и разброс остатков, при котором он ловится.
    n_cell = n_t * d["scen_share"]
    pay_bal = d["pay_bal"]
    out["newmoney_effect_cell"] = a_p * pay_bal * d["pay_new"]
    out["newmoney_sigma_cell"] = out["newmoney_effect_cell"] / (z2 * math.sqrt(2 / n_cell))
    out["newmoney_effect_rollout"] = a_r * pay_bal * d["pay_new"]
    out["newmoney_sigma_rollout"] = out["newmoney_effect_rollout"] / (z2 * k_r)
    # Потери по картам (R8): относительный эффект к потерям портфеля группы.
    out["loss_itt_pilot"] = a_p * d["loss_red"]
    out["loss_itt_rollout"] = a_r * d["loss_red"]
    # Волны раскатки: средняя доступность календаря за окно у клиентов вне постоянной контрольной группы.
    hw = sum(a * f for a, f in zip(s["access"], s["hold_win"]))
    nw = sum(s["hold_win"])
    h12 = sum(a * f for a, f in zip(s["access"], s["win12"]))
    n12 = sum(s["win12"])
    f_w = hw / nw / (1 - d["holdout"])
    f_12 = h12 / n12 / (1 - d["holdout"])
    out["wave_factor"] = f_w
    out["wave_factor_12"] = f_12
    za, zl = d["z_a2"], d["z_lb"]

    def pw(itt, mde):
        return ncdf(z2 * itt / mde - za), ncdf(z2 * itt / mde - zl)
    # R4: удержание календаря против постоянной контрольной группы — окно С12 и 12-й месяц раскатки.
    out["churn_itt_rollout_waves"] = out["churn_itt_rollout"] * f_w
    out["churn_mde_rollout_active_pa_waves"] = out["churn_mde_rollout"] / (a_r * f_w) / w_r
    out["power_r4"], out["lb_r4"] = pw(out["churn_itt_rollout_waves"], out["churn_mde_rollout"])
    w12 = d["review1"] / 12
    p12 = 1 - (1 - d["churn"]) ** w12
    out["churn_p_12"] = p12
    out["churn_itt_12"] = a_r * d["dchurn"] * w12 * f_12
    out["churn_mde_12"] = z2 * math.sqrt(p12 * (1 - p12)) * k_r
    out["power_r4_12"], out["lb_r4_12"] = pw(out["churn_itt_12"], out["churn_mde_12"])
    # R11: удержание от сценариев — ячейки «вкл − выкл» внутри раскатки (Д37).
    sh = d["scen_share_roll"]
    if 0 < sh < 1:
        k_c = math.sqrt(1 / (n_r * sh) + 1 / (n_r * (1 - sh)))
        out["k_cells"] = k_c
        out["r11_itt"] = a_r * d["dchurn_scen"] * w_r * f_w
        out["r11_mde"] = z2 * math.sqrt(p_r * (1 - p_r)) * k_c
        out["power_r11"], out["lb_r11"] = pw(out["r11_itt"], out["r11_mde"])
        # Доля новых денег (Д12) на раскатке: ячейки «вкл − выкл» и против постоянной контрольной группы с учётом
        # волн (у клиентов с календарём сценарий выплаты видит только ячейка «вкл»).
        out["newmoney_sigma_rollout_cells"] = out["newmoney_effect_rollout"] * f_w / (z2 * k_c)
    else:
        out["k_cells"] = out["r11_itt"] = out["r11_mde"] = out["power_r11"] = out["lb_r11"] = None
        out["newmoney_sigma_rollout_cells"] = None
    out["newmoney_sigma_rollout_holdout"] = out["newmoney_effect_rollout"] * sh * f_w / (z2 * k_r)
    # R4 + R11: вся раскатка против постоянной контрольной группы.
    out["r4r11_itt"] = a_r * (d["dchurn"] + sh * d["dchurn_scen"]) * w_r * f_w
    out["power_r4r11"], out["lb_r4r11"] = pw(out["r4r11_itt"], out["churn_mde_rollout"])
    # R5: траты по карте с учётом волн.
    out["spend_itt_rollout_waves"] = out["spend_itt_rollout"] * f_w
    out["power_r5"], out["lb_r5"] = pw(out["spend_itt_rollout_waves"], out["spend_mde_rollout"])
    return out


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
    ("sav_rate", _name("Ставка накопительного счёта", "sav_rate"), ["sav_rate"]),
    ("salary", _name("Зарплата команды", "salary"), ["salary"]),
    ("pay_new", _name("Доля новых денег в остатках сценария выплаты", "pay_new"), ["pay_new"]),
    ("ftp_liab_disc", _name("Скидка FTP пассивов к FTP активов", "ftp_liab_disc"), ["ftp_liab_disc"]),
    ("pay_conv", _name("Перевод на накопительный счёт после карточки выплаты", "pay_conv"), ["pay_conv"]),
    ("dchurn_scen", _name("Снижение оттока от сценариев", "dchurn_scen"), ["dchurn_scen"]),
    ("scoring_red", _name("Скоринг по признакам календаря", "scoring_red"), ["scoring_red"]),
    ("mau", "MAU мобильного приложения: доля в MAU онлайн-банка (%s × %s, проверка только вниз)" % (
        P.BY_KEY["mau"]["code"], P.BY_KEY["app_share_lo"]["code"]), ["mau"]),
    ("mvp_months", "Фаза MVP на данных банка при старте с MVP v3, мес. (%s; со сдвигом расписания, ИТ банка — тот же "
                   "объём работ)" % P.BY_KEY["mvp_months"]["code"], ["mvp_months"]),
    ("disc_rate", "Ставка дисконтирования (%s: %s и %s)" % (P.BY_KEY["disc_rate"]["code"],
                                                          P.BY_KEY["sens_disc_hi"]["code"],
                                                          P.BY_KEY["sens_disc_lo"]["code"]), ["disc_rate"]),
]
# Строки торнадо, где значения границ — не пессимистичный и оптимистичный сценарии, а границы проверки (Ч1–Ч3).
TORNADO_CUSTOM = {
    "mau": lambda vb: (vb["mau"] * vb["app_share_lo"], vb["mau"]),
    "disc_rate": lambda vb: (vb["sens_disc_hi"], vb["sens_disc_lo"]),
}
# Строки торнадо, где NPV не линеен по величине: на листе — значения полного пересчёта.
TORNADO_VALUES = ("mau", "disc_rate", "mvp_months")


def sensitivity(vb, vp, vo):
    """Торнадо: одна величина — пессимистичное и оптимистичное значение,
    остальные — базовые. Полный пересчёт модели для каждой точки; месяцы гейта 2 — как в базе."""
    rb = summarize(vb)
    base, base5 = rb["npv"], rb["npv_5y"]
    rows = []
    for key, name, keys in TORNADO:
        if key in TORNADO_CUSTOM:
            lo_v, hi_v = TORNADO_CUSTOM[key](vb)
            plo, phi = {key: lo_v}, {key: hi_v}
            vals = (lo_v, vb[key], hi_v)
        else:
            plo, phi = {k: vp[k] for k in keys}, {k: vo[k] for k in keys}
            if key == "card_uplift":
                vals = tuple(x["uplift_cal"] + x["uplift_mcc"] for x in (vp, vb, vo))
            else:
                vals = (vp[keys[0]], vb[keys[0]], vo[keys[0]])
        if key == "mvp_months":
            # Срок фазы MVP сдвигает всё расписание (С1, С3, гейты 2 в горизонте), как в сценарии «С нуля».
            rlo = summarize(mvp_phase_inputs(vb, vp[key]))
            rhi = summarize(mvp_phase_inputs(vb, vo[key]))
        else:
            rlo = summarize(with_(vb, **plo))
            rhi = summarize(with_(vb, **phi))
        lo, hi = rlo["npv"], rhi["npv"]
        rows.append(dict(key=key, name=name, pess=vals[0], base=vals[1], opt=vals[2],
                         npv_pess=lo, npv_opt=hi, npv_base=base,
                         npv5_pess=rlo["npv_5y"], npv5_opt=rhi["npv_5y"], npv5_base=base5,
                         payback_pess=rlo["payback"], payback_opt=rhi["payback"],
                         delta_pess=lo - base, delta_opt=hi - base, swing=abs(hi - lo)))
    return rows


def solve_linear(fn, x0, x1):
    """Корень функции, линейной по аргументу."""
    y0, y1 = fn(x0), fn(x1)
    if y1 == y0:
        return None
    return x0 - y0 * (x1 - x0) / (y1 - y0)


def solve_kinked(fn, kink, below, above):
    """Корень функции, линейной по обе стороны от излома kink (например, доля новых денег: при Д12 ≥ Д14
    сценарий выплаты после ячеек видят все). below, above — по две точки с каждой стороны излома."""
    r = solve_linear(fn, *below)
    if r is not None and r < kink:
        return r
    return solve_linear(fn, *above)


def solve_root(fn, x0, x1, tol=1e-9, it=60):
    """Корень нелинейной функции методом секущих (для ставки дисконтирования и MAU)."""
    y0, y1 = fn(x0), fn(x1)
    for _ in range(it):
        if y1 == y0:
            break
        x2 = x1 - y1 * (x1 - x0) / (y1 - y0)
        x0, y0 = x1, y1
        x1, y1 = x2, fn(x2)
        if abs(x1 - x0) < tol * max(1.0, abs(x1)):
            break
    return x1


# Эффекты, которые гейт 1 не видит: стресс «подключение как в базе, эффекты — пессимистичные».
WEAK_EFFECTS = ["dchurn", "uplift_cal", "uplift_mcc", "loss_red", "pay_new", "dchurn_scen"]


def weak_effects(vb, vp):
    """Гейт 1 пройден (подключение и активность — как в базе), эффекты раскатки — на пессимистичной границе.
    Что меняют пересмотры раскатки: NPV вперёд после первого и второго пересмотра (до месяца 60 и до С17),
    наибольший накопленный убыток и тот же мир с постоянной контрольной группой 20 %."""
    vw = with_(vb, **{k: vp[k] for k in WEAK_EFFECTS})
    r = summarize(vw)
    pl, s = r["pilot"], r["s"]
    r20 = summarize(with_(vw, holdout=0.2))
    p20 = r20["pilot"]
    return {"npv": r["npv"], "npv_5y": r["npv_5y"], "payback": r["payback"], "fwd_dec": pl["fwd_dec"],
            "review1_month": pl["review1_month"], "review2_month": pl["review2_month"],
            "cum_review1": pl["cum_review1"], "cum_review2": pl["cum_review2"],
            "profit_review1": pl["profit_review1"], "profit_review2": pl["profit_review2"],
            "fwd_r1_60": pl["fwd_r1_60"], "fwd_r1_dec": pl["fwd_r1_dec"],
            "fwd_r2_60": pl["fwd_r2_60"], "fwd_r2_dec": pl["fwd_r2_dec"],
            "peak_loss": pl["peak_loss"], "peak_month": pl["peak_month"], "cum_60": pl["cum_60"],
            "profit_positive_from_month": pl["profit_positive_from_month"], "dec_end": pl["dec_end"],
            "loss_stop_gate": pl["loss_stop_gate"],
            "holdout20": {"npv": r20["npv"], "npv_5y": r20["npv_5y"], "cum_review2": p20["cum_review2"],
                          "peak_loss": p20["peak_loss"], "peak_month": p20["peak_month"]}}


# Наборы драйверов на втором пересмотре: какие входы обнуляют драйвер (остальное — база, месяцы гейта 2 — как в базе).
REVIEW_SETS = [
    ("base", "База модели", {}),
    ("no_r5", "Без трат по карте (R5)", {"uplift_cal": 0.0, "uplift_mcc": 0.0}),
    ("no_r8", "Без экономии на потерях по картам (R8)", {"loss_red": 0.0}),
    ("no_r5_r8", "Без R5 и R8", {"uplift_cal": 0.0, "uplift_mcc": 0.0, "loss_red": 0.0}),
    ("no_r4", "Без удержания календарём (R4)", {"dchurn": 0.0}),
    ("no_r4_r11", "Без удержания: R4 и R11", {"dchurn": 0.0, "dchurn_scen": 0.0}),
    ("no_rollout", "Без всех драйверов раскатки: R4, R5, R8, R11",
     {"dchurn": 0.0, "dchurn_scen": 0.0, "uplift_cal": 0.0, "uplift_mcc": 0.0, "loss_red": 0.0}),
]
# Пример правила «не опровергнут» на удержании (У2): измерение — доля базового значения (условно).
REVIEW_EXAMPLES = [-1.0, 0.0, 0.5, 1.0]


def not_refuted(base, lo, hi, measured, se_m, z_lb):
    """Правило «не опровергнут»: верхняя граница 90-процентного интервала ниже нуля — 0; нижняя выше нуля —
    измеренное; иначе — среднее базы и измерения, взвешенное по точности (обратно квадрату стандартной ошибки),
    не меньше нуля. Неопределённость базы — диапазон пессимистичного и оптимистичного значений как 90-процентный
    интервал (условно)."""
    se_b = (hi - lo) / (2 * z_lb)
    up, low = measured + z_lb * se_m, measured - z_lb * se_m
    if up < 0:
        return 0.0, "опровергнут", up, low, se_b
    if low > 0:
        return measured, "подтверждён", up, low, se_b
    wb, wm = 1 / se_b ** 2, 1 / se_m ** 2
    return max(0.0, (wb * base + wm * measured) / (wb + wm)), "не опровергнут", up, low, se_b


def review_rule(vb, vp, vo):
    """Второй пересмотр раскатки (месяц С23): NPV вперёд с С23 + 1 до месяца 60 (и до С17) при разных наборах
    драйверов; порог удержания (У2), при котором NPV вперёд равен нулю без R5 и R8 (и ещё без R11);
    пример правила «не опровергнут» на У2. Полный пересчёт модели."""
    out = {"sets": []}
    for key, name, kw in REVIEW_SETS:
        pl = summarize(with_(vb, **kw))["pilot"]
        out["sets"].append({"key": key, "name": name, "fwd_60": pl["fwd_r2_60"], "fwd_dec": pl["fwd_r2_dec"],
                            "fwd_r1_60": pl["fwd_r1_60"], "fwd_r1_dec": pl["fwd_r1_dec"]})
    z0 = {"uplift_cal": 0.0, "uplift_mcc": 0.0, "loss_red": 0.0}
    out["dchurn_zero_no_r5_r8"] = solve_linear(
        lambda x: summarize(with_(vb, dchurn=x, **z0))["pilot"]["fwd_r2_60"], 0.005, 0.01)
    out["dchurn_zero_no_r5_r8_r11"] = solve_linear(
        lambda x: summarize(with_(vb, dchurn=x, dchurn_scen=0.0, **z0))["pilot"]["fwd_r2_60"], 0.005, 0.01)
    pw = power(vb)
    se_m = pw["churn_mde_rollout_active_pa_waves"] / vb["z_two"]
    ex = []
    for k in REVIEW_EXAMPLES:
        m = k * vb["dchurn"]
        val, verdict, up, low, se_b = not_refuted(vb["dchurn"], vp["dchurn"], vo["dchurn"], m, se_m, vb["z_lb"])
        ex.append({"k": k, "measured": m, "upper": up, "lower": low, "verdict": verdict, "value": val,
                   "fwd_60": summarize(with_(vb, dchurn=val))["pilot"]["fwd_r2_60"],
                   "fwd_60_no_r5_r8": summarize(with_(vb, dchurn=val, **z0))["pilot"]["fwd_r2_60"]})
    out["examples"] = ex
    out["se_measured"] = se_m
    out["se_base"] = (vo["dchurn"] - vp["dchurn"]) / (2 * vb["z_lb"])
    return out


def scale_checks(vb):
    """MAU мобильного приложения и ставка дисконтирования: полный пересчёт (месяцы гейта 2 — как в базе)."""
    out = {}
    for key, share in (("mau_mid", vb["app_share_mid"]), ("mau_lo", vb["app_share_lo"])):
        r = summarize(with_(vb, mau=vb["mau"] * share))
        out[key] = {"share": share, "mau": vb["mau"] * share, "npv": r["npv"], "npv_5y": r["npv_5y"],
                    "payback": r["payback"]}
    out["mau_npv5_zero"] = solve_root(lambda x: summarize(with_(vb, mau=x))["npv_5y"], vb["mau"] * 0.9,
                                      vb["mau"] * 0.8)
    out["mau_npv5_zero_share"] = out["mau_npv5_zero"] / vb["mau"]
    for key, rate in (("disc_lo", vb["sens_disc_lo"]), ("disc_hi", vb["sens_disc_hi"])):
        r = summarize(with_(vb, disc_rate=rate))
        out[key] = {"rate": rate, "npv": r["npv"], "npv_5y": r["npv_5y"], "payback": r["payback"],
                    "disc_payback": r["disc_payback"]}
    out["disc_npv5_zero"] = solve_root(lambda x: summarize(with_(vb, disc_rate=x))["npv_5y"], vb["sens_disc_hi"],
                                       vb["sens_disc_hi"] + 0.05)
    return out


def break_even(vb, scen=True):
    """Значения, при которых NPV за 3 года (и справочно за 5 лет) равен нулю.
    Остальные величины — базовые."""
    r = summarize(vb, scen=scen)
    out = {}
    for key5, suffix in (("npv", ""), ("npv_5y", "_5y")):
        out["conn_share" + suffix] = solve_linear(
            lambda x: summarize(with_(vb, conn_share=x), scen=scen)[key5], 0.10, 0.20)
        out["rev_mult" + suffix] = solve_linear(
            lambda m: summarize(vb, rev_mult=m, scen=scen)[key5], 1.0, 2.0)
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
    # Сценарный канал: при каком эффекте его вклад в NPV за 3 года равен нулю.
    out["scen_dchurn"] = solve_linear(
        lambda x: summarize(with_(vb, dchurn_scen=x))["scen"]["npv"], 0.0025, 0.005)
    c0 = vb["pay_conv"]
    f0 = summarize(with_(vb, pay_conv=c0))["scen"]["npv"]
    f1 = summarize(with_(vb, pay_conv=2 * c0))["scen"]["npv"]
    slope = (f1 - f0) / c0
    out["scen_conv"] = None if slope <= 0 else max(0.0, c0 - f0 / slope)
    # Доля новых денег: при Д12 ≥ Д14 сценарий выплаты после ячеек видят все (Д39), поэтому вклад канала
    # линеен по Д12 отдельно ниже и выше порога Д14.
    kink = r["d"]["pay_be_new"]
    out["scen_new"] = solve_kinked(lambda x: summarize(with_(vb, pay_new=x))["scen"]["npv"], kink,
                                   (kink * 0.5, kink * 0.9), (kink + 0.05, kink + 0.15))
    out["pay_be_new"] = r["d"]["pay_be_new"]
    # Сценарий выплаты у всех после ячеек вместе с удержанием от него (Д40): доля новых денег, при которой его вклад
    # до месяца 60 равен нулю. Полный пересчёт: NPV за 5 лет при «у всех» минус NPV при «только в ячейках».
    out["payday_all_be_new"] = solve_linear(
        lambda x: summarize(with_(vb, pay_new=x, pay_force=1.0))["npv_5y"]
        - summarize(with_(vb, pay_new=x, pay_force=0.0))["npv_5y"], 0.40, 0.60)
    # Стресс: базовый сценарий без отдельных драйверов (NPV за 3 и 5 лет).
    nb = r["npv_by"]
    for suf, tot in (("", r["npv"]), ("_5y", r["npv_5y"])):
        out["npv_no_retention" + suf] = tot - nb["R4" + suf]
        out["npv_no_interchange" + suf] = tot - nb["R5" + suf]
        out["npv_no_loss_savings" + suf] = tot - nb["R8" + suf]
        out["npv_no_retention_losses" + suf] = tot - nb["R4" + suf] - nb["R8" + suf]
        out["npv_no_scenarios" + suf] = nb["profit_noscen" + suf]
        out["npv_no_scen_retention" + suf] = tot - nb["R11" + suf]
        out["npv_no_interchange_losses" + suf] = tot - nb["R5" + suf] - nb["R8" + suf]
        out["npv_pilot_measured" + suf] = tot - sum(nb[k + suf] for k in ROLLOUT_REV)
    return out


def gate(v, salary_mau_override=None, leader=False, act_low=0.35):
    """Решение на гейте 1: NPV вперёд от гейта (после налога, дисконт к месяцу 0)
    и пороги подключения и активности, при которых он равен нулю (месяц гейта 2 — как во входах).
    act_low — активность для стресс-строки (пессимистичное значение Б5)."""
    r = summarize(v, salary_mau_override=salary_mau_override, leader=leader)
    pl = r["pilot"]
    out = {"fwd_36": pl["fwd_36"], "fwd_dec": pl["fwd_dec"], "fwd_60": pl["fwd_60"], "dec_end": pl["dec_end"],
           "pv_to_gate": pl["pv_to_gate"], "gate_month": pl["gate_month"]}
    if leader or salary_mau_override is not None:
        return out
    for key, suf in (("fwd_dec", "_dec"), ("fwd_60", "_60"), ("fwd_36", "_36")):
        out["conn_share" + suf] = solve_linear(
            lambda x: summarize(with_(v, conn_share=x))["pilot"][key], 0.10, 0.20)
        out["active_share" + suf] = solve_linear(
            lambda x: summarize(with_(v, active_share=x))["pilot"][key], 0.30, 0.60)
        out["u" + suf] = out["conn_share" + suf] / v["conn_bridge"]
        out["act_share_test" + suf] = out["u" + suf] * v["active_share"]
        # Тот же порог произведения u × R1, найденный через активность R1 при базовом u.
        out["act_share_test_via_r1" + suf] = v["conn_share"] / v["conn_bridge"] * out["active_share" + suf]
    out["act_low"] = act_low
    out["fwd_dec_active_low"] = summarize(with_(v, active_share=act_low))["pilot"]["fwd_dec"]
    out["fwd_60_active_low"] = summarize(with_(v, active_share=act_low))["pilot"]["fwd_60"]
    return out


def gate_option(vb, vo):
    """Пилот как опцион: при какой вероятности хорошего исхода затраты до гейта 1 (PV после налога) окупаются.
    Два мира: целиком оптимистичный (гейт видел бы и эффекты) и то, что гейт видит, — оптимистичные
    подключение и активность при базовых эффектах."""
    rb = summarize(vb)
    ro = summarize(vo)
    rv = summarize(with_(vb, conn_share=vo["conn_share"], active_share=vo["active_share"],
                         conn_bridge=vo["conn_bridge"]))
    cost = -rb["pilot"]["pv_to_gate"]
    fo, fv = ro["pilot"]["fwd_dec"], rv["pilot"]["fwd_dec"]
    return {"pv_cost_to_gate": cost, "fwd_dec_opt": fo, "fwd_dec_visible": fv,
            "p_full": cost / fo if fo > 0 else None, "p_visible": cost / fv if fv > 0 else None}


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
    """Вклад сценарного канала в NPV за 3 года: доля новых денег × конверсия в перевод."""
    return [[summarize(with_(vb, pay_new=n, pay_conv=c))["scen"]["npv"] for c in GRID_PCONV] for n in GRID_NEW]


def leader(vb, scen=True, legacy=False, costs=True):
    """Тот же базовый сценарий у банка-лидера (MAU Б10); costs=True — ИТ банка × Б14 и
    постоянная инфраструктура × Б15. Месяц гейта 2 — как в базе (у лидера когорта набирается быстрее)."""
    salary_mau = vb["mau_leader"] * vb["salary_share"] * 1e6
    res = summarize(vb, salary_mau_override=salary_mau, scen=scen, legacy=legacy, leader=costs)
    nb = res["npv_by"]
    return dict(salary_mau=salary_mau, npv=res["npv"], npv_5y=res["npv_5y"], roi=res["roi"],
                payback=res["payback"], disc_payback=res["disc_payback"], total_rev=res["total_rev"],
                total_cost=res["total_cost"], profit_3y=res["profit_3y"], act_y3=res["act_avg_year"][2],
                irr=res["irr"], peak=res["peak"], scen_npv=res["scen"]["npv"],
                cost_margin=res["npv"] / nb["Ctot"], cost_margin_5y=res["npv_5y"] / nb["Ctot_5y"],
                fwd_36=res["pilot"]["fwd_36"], fwd_dec=res["pilot"]["fwd_dec"], fwd_60=res["pilot"]["fwd_60"])


# ---------------------------------------------------------------- было → стало
# Версия 24.11.2026 до уточнений: входные величины, которые изменены после неё.
V24 = {
    "pess": dict(m_pilot=5, m_scale=17, m_monet=17, m_monet_inst=17, m_monet_card=17, fte_steady=6.5),
    "base": dict(m_pilot=5, m_scale=14, m_monet=14, m_monet_inst=14, m_monet_card=14, fte_steady=5.5),
    "opt": dict(m_pilot=5, m_scale=10, m_monet=14, m_monet_inst=14, m_monet_card=14, fte_steady=5.0),
}
V24_COMMON = dict(dep_rate=0.13305, credit_share=0.0, holdout=0.0, ftp_liab_disc=0.0, rw=0.0, card_int_share=1.0,
                  fte_build=8.5, fte_scale=8.5, fte_mvp=None, npv_after_tax=False, scen_credit_cell_only=True,
                  scen_share_roll=1.0, pay_force=1.0, imp_partner=True, ret_pay_split=False)


def _common_gate(v):
    m = common_gate_month(v)
    return {k: m for k in GATE2_KEYS}


def card_exception(v):
    """Исключение из условия гейта 2 карты: карта из расчёта покупки для всех с месяца готовности когорты, хотя
    маржа Д30 не больше нуля. Цена исключения — разница NPV с моделью (полный пересчёт, после налога)."""
    r0 = summarize(v)
    m = r0["pilot"]["m_monet_card_cohort"]
    r1 = summarize(with_(v, m_monet_card=m))
    return {"month": m, "npv": r1["npv"] - r0["npv"], "npv_5y": r1["npv_5y"] - r0["npv_5y"]}


def _card_cohort_gate(v):
    """Гейт 2 карты только по объёму когорты карт — как до правила о марже карты (Д30)."""
    return {"m_monet_card": summarize(v)["pilot"]["m_monet_card_cohort"]}


# Шаги уточнений по порядку: (ключ, название, какие величины возвращаются к текущим, особые значения).
# Шаг «общий гейт 2» ставит один месяц для всех продуктов — по общей когорте, как до гейта по продуктам.
STEPS = [
    ("one_savings_rate", "Одна ставка накопительного счёта для целей и сценария выплаты (Ф5 = Д11)", ["dep_rate"],
     None),
    ("scale_after_gate1", "Раскатка календаря без кредита через 2 месяца после гейта 1 (С3)", ["m_scale"], None),
    ("two_gates", "Два гейта: кредит для всех — по объёму общей кредитной когорты, до этого — кредитная доля "
                  "раскатки (С6)", ["credit_share", "scen_credit_cell_only"], _common_gate),
    ("holdout", "Постоянная контрольная группа на раскатке (С11, С12)", ["holdout"], None),
    ("ftp_liabilities", "FTP пассивов ниже FTP активов (Ф10, Ф11)", ["ftp_liab_disc"], None),
    ("capital_cost", "Стоимость капитала под кредиты (Ф13–Ф15)", ["rw"], None),
    ("card_interest", "Проценты по картам, не погашенным по плану, — не доход (Д36)", ["card_int_share"], None),
    ("second_mobile_dev", "Второй мобильный разработчик (З8–З10)", ["fte_build", "fte_scale", "fte_steady"], None),
    ("scenario_cells", "Сценарии на раскатке — по ячейкам «вкл / выкл»; сценарий выплаты на всех — только при доле "
                       "новых денег не ниже порога (Д37–Д39)", ["scen_share_roll", "pay_force"], None),
    ("gate2_by_product", "Гейт 2 по каждому продукту: «мостик», рассрочка, карта из расчёта покупки (С10, С18–С20)",
     ["m_monet", "m_monet_inst"], _card_cohort_gate),
    ("import_partner", "Выписки не меняют предложения партнёров: множитель импорта В3 — только к накопительным целям",
     ["imp_partner"], None),
    ("payday_retention", "Удержание от сценария выплаты после ячеек — только если сценарий выплаты у всех (Д39, Д40)",
     ["ret_pay_split"], None),
    ("card_gate_margin", "Карта из расчёта покупки для всех — только при марже карты больше нуля (С20, Д30)",
     ["m_monet_card"], None),
    ("after_tax", "Смена базы: поток после налога (× 0,75), не эффект уточнений", ["npv_after_tax"], None),
]
# Шаги, которые меняют базу сравнения, а не экономику: в сумму эффектов не входят.
BASE_CHANGE_STEPS = ("after_tax",)
# Последний шаг — смена точки старта: банк начинает с готового MVP v3 (решение владельца 29.11.2026). Это не уточнение
# допущений прошлой версии, поэтому в сумму эффектов уточнений он не входит; NPV — после налога.
STEP_MVP = ("mvp_v3", "Старт с MVP v3: фаза MVP на данных банка — 3 месяца вместо 4 (гипотеза), команда в ней — 8,5 FTE "
                      "вместо 9,5, ИТ банка — тот же объём работ за 3 месяца; всё расписание — на месяц раньше "
                      "(С1, С3, С10, С18, С24, З29–З31)",
            ["m_pilot", "m_scale", "m_monet", "m_monet_inst", "m_monet_card", "fte_mvp"])


def scratch_inputs(v):
    """Сравнительный сценарий «С нуля» — прежняя версия модели: те же входы, фаза MVP С25 месяцев вместо С24,
    команда в ней — З8 (fte_mvp=None), всё последующее расписание — на С26 месяцев позже; месяцы гейта 2 за
    горизонтом (61) не сдвигаются."""
    sh = v["mvp_months_scratch"] - v["mvp_months"]

    def g(m):
        return m if m > N else min(N + 1, m + sh)
    return with_(v, m_pilot=v["m_pilot"] + sh, m_scale=v["m_scale"] + sh, m_monet=g(v["m_monet"]),
                 m_monet_inst=g(v["m_monet_inst"]), m_monet_card=g(v["m_monet_card"]), fte_mvp=None)


def mvp_phase_inputs(v, months):
    """Фаза MVP при старте с MVP v3 — months месяцев вместо С24: всё последующее расписание (пилот, раскатка, гейты 2
    в горизонте) сдвигается на разницу, команда в фазе — З29, ИТ банка — тот же объём работ (З30, З31)."""
    sh = months - v["mvp_months"]
    if sh == 0:
        return dict(v)

    def g(m):
        return m if m > N else min(N + 1, m + sh)
    return with_(v, mvp_months=months, m_pilot=v["m_pilot"] + sh, m_scale=v["m_scale"] + sh,
                 m_monet=g(v["m_monet"]), m_monet_inst=g(v["m_monet_inst"]), m_monet_card=g(v["m_monet_card"]))


def slow_inputs(v):
    """Проверка гипотезы С24: фаза MVP не сокращается (С24 = С25), команда в ней — З29."""
    return mvp_phase_inputs(v, v["mvp_months_scratch"])


def window_month(v):
    """Месяц раскатки, который при раннем старте попадает в окно NPV 2027–2029: месяц 37 сценария «С нуля»
    (поток после налога, дисконт месяца 36), если расписание сдвинуто; иначе 0."""
    sh = v["mvp_months_scratch"] - v["mvp_months"]
    if sh <= 0:
        return 0.0
    r = summarize(scratch_inputs(v))
    s, at = r["s"], r["at"]
    return sum(at * s["profit"][H + k] * s["df"][H - sh + k] for k in range(sh))


def work_value(v):
    """Ценность сделанной работы: старт с MVP v3 против «С нуля» (полный пересчёт). Работа команды банку не
    оплачивается и затратой не считается: ценность — разница затрат и результата при тех же входах."""
    now, zero = summarize(v), summarize(scratch_inputs(v))

    def pick(r):
        d, s = r["d"], r["s"]
        mp = int(d["m_pilot"])
        pre = [1.0 if t < mp else 0.0 for t in range(1, N + 1)]
        return {"npv": r["npv"], "npv_5y": r["npv_5y"], "payback": r["payback"], "disc_payback": r["disc_payback"],
                "loss_stop_gate": r["pilot"]["loss_stop_gate"], "m_pilot": mp, "gate_month": int(d["gate_month"]),
                "m_scale": int(d["m_scale"]), "roi": r["roi"], "profit_3y": r["profit_3y"],
                "team_fte_months": sum(a * b for a, b in zip(s["fte_team"], pre)),
                "bank_it_fte_months": sum((a + b) * c for a, b, c in zip(s["fte_it"], s["fte_scen_t"], pre)),
                "cost_mvp": sum(a * b for a, b in zip(s["Ctot"], pre)),
                "staff_mvp": sum(a * b for a, b in zip(s["staff"], pre)),
                "cost_to_gate": r["pilot"]["cost_to_gate"]}
    slow = summarize(slow_inputs(v))
    return {"now": pick(now), "zero": pick(zero), "slow": pick(slow), "window": window_month(v)}


def v24_inputs(v, sc):
    """Входные величины сценария sc в версии 24.11.2026 (до уточнений)."""
    x = dict(v)
    x.update(V24_COMMON)
    x.update(V24[sc])
    return x


def _point(v, scen=True, legacy=False):
    r = summarize(v, scen=scen, legacy=legacy)
    return {"npv": r["npv"], "npv_5y": r["npv_5y"], "payback": r["payback"], "roi": r["roi"],
            "loss_stop_gate": r["pilot"]["loss_stop_gate"], "unit_profit": r["ue"]["profit"]}


def cascade(v, sc="base"):
    """Было → стало: версия 22.11.2026, уточнение импорта выписок, сценарный канал (= версия 24.11.2026)
    и уточнения после неё по одному, в порядке STEPS; история версий — от сценария «С нуля» (все прошлые версии
    стартовали с нуля), последний шаг — старт с MVP v3 (STEP_MVP)."""
    v_now = v
    v = scratch_inputs(v)
    old = v24_inputs(v, sc)
    rows = []
    if sc == "base":
        rows.append(dict(key="v1", **_point(old, scen=False, legacy=True)))
        rows.append(dict(key="import_rule", **_point(old, scen=False)))
    rows.append(dict(key="v24", **_point(old)))
    cur = dict(old)
    for key, _, keys, extra in STEPS:
        for k in keys:
            if k in v:
                cur[k] = v[k]
            else:
                cur.pop(k, None)
        if extra is not None:
            cur.update(extra(v))
        rows.append(dict(key=key, **_point(cur)))
    cur = dict(cur)
    for k in STEP_MVP[2]:
        cur[k] = v_now[k]
    rows.append(dict(key=STEP_MVP[0], **_point(cur)))
    return rows


def previous_after_tax(v, sc="base"):
    """Версия 24.11.2026 в базе этой версии: тот же поток, но после налога (Ф12)."""
    return _point(with_(v24_inputs(scratch_inputs(v), sc), npv_after_tax=True))


def history(vb, vp, vo):
    """Сравнение версии 24.11.2026 и текущей по сценариям, банку-лидеру и гейту."""
    out = {}
    for sc, v in (("pess", vp), ("base", vb), ("opt", vo)):
        old = summarize(v24_inputs(v, sc))
        new = summarize(v)
        out[sc] = {"v24_npv": old["npv"], "v24_npv_5y": old["npv_5y"], "v24_payback": old["payback"],
                   "v24_loss_stop_gate": old["pilot"]["loss_stop_gate"],
                   "npv": new["npv"], "npv_5y": new["npv_5y"], "payback": new["payback"],
                   "loss_stop_gate": new["pilot"]["loss_stop_gate"]}
    # Пессимистичный сценарий без сдвига старта пилота (остальные уточнения — на месте):
    # пилот с месяца 5, гейт 1 — 8, раскатка по правилу пессимистичного сценария — гейт 1 + 6 = 14.
    mp0 = vb["m_pilot"]
    nf20 = summarize(with_(vp, m_pilot=mp0))
    out["pess"]["loss_stop_gate_no_shift"] = nf20["pilot"]["loss_stop_gate"]
    nf20_full = summarize(with_(vp, m_pilot=mp0, m_scale=mp0 + 3 + 6))
    out["pess"]["npv_no_shift"] = nf20_full["npv"]
    out["pess"]["npv_5y_no_shift"] = nf20_full["npv_5y"]
    out["pess"]["payback_no_shift"] = nf20_full["payback"]
    # Банк-лидер в версии 24.11.2026, после уточнений базы без масштабирования затрат и с ним.
    lo = v24_inputs(vb, "base")
    sal = vb["mau_leader"] * vb["salary_share"] * 1e6
    l24 = summarize(lo, salary_mau_override=sal)
    lnf = summarize(vb, salary_mau_override=sal)
    lnow = summarize(vb, salary_mau_override=sal, leader=True)
    out["leader"] = {"v24_npv": l24["npv"], "v24_npv_5y": l24["npv_5y"], "v24_payback": l24["payback"],
                     "npv_no_cost_scaling": lnf["npv"], "npv_5y_no_cost_scaling": lnf["npv_5y"], "payback_no_cost_scaling": lnf["payback"],
                     "npv": lnow["npv"], "npv_5y": lnow["npv_5y"], "payback": lnow["payback"]}
    # Объём ячейки за 3 месяца (как раньше) и за экспозицию С15.
    d = derive(vb)
    cell_active = d["pilot_active"] * d["scen_share"]
    shows3 = cell_active * d["payouts_pm"] * d["pay_cover"] * 3
    out["cell"] = {"shows_3m": shows3, "transfers_3m": shows3 * d["pay_conv"]}
    return out


def levers(vb, vp, vo):
    """Рычаги: полный пересчёт модели при изменении одного решения; гейты 2 пересчитываются по когортам."""
    base = summarize(vb)

    def point(v):
        v = with_(v, **gate2_months(v))
        r = summarize(v)
        out_ = {"npv": r["npv"], "npv_5y": r["npv_5y"], "payback": r["payback"]}
        out_.update({k: v[k] for k in GATE2_KEYS})
        return out_
    out = {"base": {"npv": base["npv"], "npv_5y": base["npv_5y"], "payback": base["payback"]}}
    out["base"].update({k: vb[k] for k in GATE2_KEYS})
    out["sav_rate_high"] = point(with_(vb, sav_rate=vp["sav_rate"]))
    out["ftp_no_disc"] = point(with_(vb, ftp_liab_disc=vo["ftp_liab_disc"]))
    out["wait_credit"] = point(with_(vb, m_scale=vb["m_pilot"] + 9))
    out["ramp6"] = point(with_(vb, ramp=6))
    out["holdout20"] = point(with_(vb, holdout=0.2))
    out["credit_share40"] = point(with_(vb, credit_share=0.4))
    out["target_payday"] = point(with_(vb, pay_new=vo["pay_new"]))
    out["scen_all"] = point(with_(vb, scen_share_roll=1.0, pay_force=1.0))
    p20 = power(with_(vb, holdout=0.2))
    out["holdout20_mde"] = p20["churn_mde_rollout_active_pa"]
    out["holdout20_mde_waves"] = p20["churn_mde_rollout_active_pa_waves"]
    out["holdout20_power"] = p20["power_r4"]
    return out
